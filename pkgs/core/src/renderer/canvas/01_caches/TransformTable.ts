import {
	type AnyArtObject,
	type BoundingBox,
	type ElementTransform,
	getContainerChildIds,
	isBlend,
	isGroup,
	isMesh,
	isRepeat,
} from "../../../schema";
import {
	calculateLocalElementBounds,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import {
	GPU_TRANSFORM_VALUES,
	type GPUTransformAffine,
	IDENTITY_GPU_TRANSFORM,
	MASK_ATLAS_BIT,
	MASK_INVERT_BIT,
	NO_MASK_INDEX,
	placeElement,
	transformLinearMatrix,
	writeGPUTransform,
} from "../../../utils/geometry/space/coordinates";
import type { ChangedElements } from "../../types";

export interface GPUMaskInfo {
	readonly layerIndex: number;
	readonly bounds: BoundingBox;
	readonly atlasRect?: {
		readonly x: number;
		readonly y: number;
		readonly width: number;
		readonly height: number;
	};
	readonly inverted?: boolean;
}

export interface AuxiliaryMaskSlotRequest {
	readonly id: string;
	readonly inheritFromId?: string;
	readonly inheritFromSlot?: number;
}

const NO_IDS: readonly string[] = [];
const STRIDE_BYTES = GPU_TRANSFORM_VALUES * 4;

/**
 * Per-target element transform storage buffer + hierarchy/local-bounds cache.
 *
 * Element slot numbers (`1..maxElementSlot`, with slot `0` reserved for identity)
 * come from `DocumentCaches` via `assignSlot` so all `TransformTable`s and
 * offscreen `scratchTransforms` agree on identical `transformIndex` values.
 */
export class TransformTable {
	public readonly localBounds: LocalBoundsCache = new Map();

	private readonly device: GPUDevice;
	private readonly transformsLayout: GPUBindGroupLayout;
	private assignSlotFn: (elementId: string) => number;

	private readonly parents = new Map<string, string>();
	private parentsKnown = false;

	private readonly slotByElementId = new Map<string, number>();
	private readonly auxiliarySlotById = new Map<string, number>();
	private readonly composedByElementId = new Map<string, ElementTransform>();

	private dirtyMode: "none" | "partial" | "full" = "full";
	private readonly partialDirtyIds = new Set<string>();
	private partialKeepsShapes = true;

	private readonly maskedSlots = new Set<number>();

	/** Ids of the elements that may be built from each element or clipped by it.
	 *  An owner that no longer refers to the element stays until the next full
	 *  sync, so look the reference up before using one. */
	private readonly ownersBySource = new Map<string, Set<string>>();

	private highestElementSlot = 0;
	private requiredEntryCapacity = 1;

	private cpuF32: Float32Array | null = null;
	private cpuU32: Uint32Array | null = null;

	private gpuBuffer: GPUBuffer | null = null;
	private gpuBindGroup: GPUBindGroup | null = null;
	private gpuBufferByteLength = 0;
	private readonly retiredBuffers: GPUBuffer[] = [];

	public constructor(
		device: GPUDevice,
		transformsLayout: GPUBindGroupLayout,
		assignSlot: (elementId: string) => number,
	) {
		this.device = device;
		this.transformsLayout = transformsLayout;
		this.assignSlotFn = assignSlot;
	}

	public get parentMap(): ReadonlyMap<string, string> {
		return this.parents;
	}

	public get composedTransforms(): ReadonlyMap<string, ElementTransform> {
		return this.composedByElementId;
	}

	public get transformsBuffer(): GPUBuffer | null {
		return this.gpuBuffer;
	}

	public get transformsBindGroup(): GPUBindGroup | null {
		return this.gpuBindGroup;
	}

	public get residentGpuBytes(): number {
		return this.gpuBufferByteLength;
	}

	public setSlotResolver(assignSlot: (elementId: string) => number): void {
		this.assignSlotFn = assignSlot;
	}

	public getSlot(id: string): number {
		return this.auxiliarySlotById.get(id) ?? this.slotByElementId.get(id) ?? 0;
	}

	public getGpuTransform(slot: number): GPUTransformAffine {
		const f32 = this.cpuF32;
		const offset = slot * GPU_TRANSFORM_VALUES;
		if (!f32 || offset + 6 > f32.length) return IDENTITY_GPU_TRANSFORM;
		return {
			tx: f32[offset],
			ty: f32[offset + 1],
			m00: f32[offset + 2],
			m01: f32[offset + 3],
			m10: f32[offset + 4],
			m11: f32[offset + 5],
		};
	}

	public getComposedTransform(elementId: string): ElementTransform | undefined {
		return this.composedByElementId.get(elementId);
	}

	public getAncestorTransform(elementId: string): ElementTransform | null {
		const parentId = this.parents.get(elementId);
		return parentId ? (this.composedByElementId.get(parentId) ?? null) : null;
	}

	public ensureParents(
		elementsMap: ReadonlyMap<string, AnyArtObject>,
	): boolean {
		if (this.parentsKnown) return false;
		for (const element of elementsMap.values()) {
			const children = collectParentedChildIds(element);
			if (!children) continue;
			for (const childId of children) {
				this.parents.set(childId, element.id);
			}
		}
		this.parentsKnown = true;
		return true;
	}

	public invalidateBounds(ids: Iterable<string>): ReadonlySet<string> {
		const evicted = new Set<string>();
		for (const id of ids) {
			let current: string | undefined = id;
			while (current !== undefined && !evicted.has(current)) {
				evicted.add(current);
				this.localBounds.delete(current);
				current = this.parents.get(current);
			}
		}
		if (!this.parentsKnown) {
			this.localBounds.clear();
		}
		return evicted;
	}

	public invalidateAncestorBounds(
		ids: ReadonlySet<string>,
		resolveElement: (id: string) => AnyArtObject | undefined,
	): void {
		const stale: string[] = [];
		for (const id of ids) {
			const element = resolveElement(id);
			const holdsAnother =
				element != null &&
				[collectParentedChildIds(element), getContainerChildIds(element)].some(
					(childIds) => childIds?.some((childId) => ids.has(childId)),
				);
			if (!element || holdsAnother) {
				stale.push(id);
			}
			const parentId = this.parents.get(id);
			if (parentId !== undefined) {
				stale.push(parentId);
			}
		}
		this.invalidateBounds(stale);
	}

	public markDirtyAll(): void {
		this.dirtyMode = "full";
		this.partialDirtyIds.clear();
		this.composedByElementId.clear();
		this.localBounds.clear();
		this.parents.clear();
		this.parentsKnown = false;
	}

	public markDirtyElements(
		changed: ChangedElements,
		keepShapes: boolean,
	): void {
		if (this.dirtyMode === "full") return;
		if (changed.upserted.size === 0 && changed.deleted.size === 0) return;
		if (this.dirtyMode === "none") {
			this.partialKeepsShapes = true;
		}
		this.partialKeepsShapes &&= keepShapes;
		this.dirtyMode = "partial";
		for (const id of changed.upserted) this.partialDirtyIds.add(id);
		for (const id of changed.deleted) this.partialDirtyIds.add(id);
	}

	public syncToGPU(
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		maxElementSlot?: number,
		masksBySlot?: ReadonlyMap<number, GPUMaskInfo>,
	): void {
		if (
			this.dirtyMode === "none" &&
			this.gpuBuffer &&
			(maxElementSlot === undefined ||
				maxElementSlot <= this.highestElementSlot)
		) {
			return;
		}

		this.auxiliarySlotById.clear();

		if (
			this.dirtyMode === "partial" &&
			this.gpuBuffer &&
			this.cpuF32 &&
			!masksBySlot
		) {
			if (this.tryPartialSync(elementsMap, maxElementSlot)) {
				this.dirtyMode = "none";
				this.partialDirtyIds.clear();
				return;
			}
			this.localBounds.clear();
			this.parents.clear();
			this.parentsKnown = false;
			this.composedByElementId.clear();
		}

		this.dirtyMode = "none";
		this.partialDirtyIds.clear();

		this.ensureParents(elementsMap);
		this.ownersBySource.clear();

		for (const existingId of this.slotByElementId.keys()) {
			if (!elementsMap.has(existingId)) {
				this.slotByElementId.delete(existingId);
			}
		}

		let resolvedMaxSlot = maxElementSlot ?? 0;
		for (const [id, element] of elementsMap) {
			this.noteOwnedSources(element);
			const slot = this.assignSlotFn(id);
			this.slotByElementId.set(id, slot);
			if (slot > resolvedMaxSlot) resolvedMaxSlot = slot;
		}
		this.highestElementSlot = resolvedMaxSlot;

		const entryCount = Math.max(
			resolvedMaxSlot + 1,
			this.requiredEntryCapacity,
		);
		const { f32, u32 } = this.ensureCpuCapacity(entryCount, true);
		writeGPUTransform(f32, 0, IDENTITY_GPU_TRANSFORM, u32);

		this.composedByElementId.clear();
		for (const [id, element] of elementsMap) {
			if (!this.localBounds.has(id)) {
				this.localBounds.set(
					id,
					calculateLocalElementBounds(element, elementsMap, this.localBounds),
				);
			}
			const composed = this.resolveComposedTransform(element, elementsMap);
			const slot = this.slotByElementId.get(id);
			if (slot !== undefined) {
				this.writeSlotEntry(f32, u32, slot, composed, masksBySlot?.get(slot));
			}
		}

		const uploadBytes = (resolvedMaxSlot + 1) * STRIDE_BYTES;
		const requiredGpuBytes = entryCount * STRIDE_BYTES;
		if (!this.gpuBuffer || this.gpuBufferByteLength < requiredGpuBytes) {
			if (this.gpuBuffer) {
				this.retiredBuffers.push(this.gpuBuffer);
			}
			const capacityBytes = f32.length * 4;
			this.gpuBuffer = this.device.createBuffer({
				label: "Element Transforms Storage Buffer",
				size: capacityBytes,
				usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			});
			this.gpuBufferByteLength = capacityBytes;
			this.gpuBindGroup = this.device.createBindGroup({
				label: "Element Transforms BindGroup",
				layout: this.transformsLayout,
				entries: [{ binding: 0, resource: { buffer: this.gpuBuffer } }],
			});
		}

		this.device.queue.writeBuffer(
			this.gpuBuffer,
			0,
			f32.buffer,
			0,
			uploadBytes,
		);
	}

	/**
	 * Assign per-target auxiliary transform slots strictly after `maxElementSlot`
	 * (`highestElementSlot + 1 .. highestElementSlot + entries.length`) so inline
	 * mask slots for the clip groups inside a mesh and their members never collide
	 * with `DocumentCaches` element slots.
	 */
	public assignAuxiliaryMaskSlots(
		entries: ReadonlyArray<AuxiliaryMaskSlotRequest>,
	): ReadonlyMap<string, number> {
		this.auxiliarySlotById.clear();
		if (entries.length === 0) {
			return this.auxiliarySlotById;
		}

		const baseSlot = this.highestElementSlot + 1;
		for (let i = 0; i < entries.length; i++) {
			this.auxiliarySlotById.set(entries[i].id, baseSlot + i);
		}

		if (!this.cpuF32 || !this.cpuU32) {
			return this.auxiliarySlotById;
		}

		const totalNeededEntries = baseSlot + entries.length;
		const { f32, u32 } = this.ensureCpuCapacity(totalNeededEntries, false);

		if (totalNeededEntries * STRIDE_BYTES > this.gpuBufferByteLength) {
			this.requiredEntryCapacity = Math.max(
				this.requiredEntryCapacity,
				totalNeededEntries,
			);
			this.dirtyMode = "full";
		}

		let minSlot = Number.MAX_SAFE_INTEGER;
		let maxSlot = -1;

		for (const request of entries) {
			const slot = this.auxiliarySlotById.get(request.id);
			if (slot === undefined) continue;
			if (slot < minSlot) minSlot = slot;
			if (slot > maxSlot) maxSlot = slot;

			const dstOffset = slot * GPU_TRANSFORM_VALUES;
			writeGPUTransform(f32, dstOffset, IDENTITY_GPU_TRANSFORM, u32);

			const sourceSlot =
				request.inheritFromSlot ??
				(request.inheritFromId !== undefined
					? this.slotByElementId.get(request.inheritFromId)
					: undefined);
			if (
				sourceSlot !== undefined &&
				(sourceSlot + 1) * GPU_TRANSFORM_VALUES <= f32.length
			) {
				const srcOffset = sourceSlot * GPU_TRANSFORM_VALUES;
				for (let i = 0; i < 6; i++) {
					f32[dstOffset + i] = f32[srcOffset + i];
				}
			}
		}

		this.uploadSlotRange(minSlot, maxSlot);
		return this.auxiliarySlotById;
	}

	public writeMaskInfo(slot: number, maskInfo: GPUMaskInfo | null): void {
		if (!this.gpuBuffer || !this.cpuF32 || !this.cpuU32 || slot <= 0) return;
		if ((slot + 1) * GPU_TRANSFORM_VALUES > this.cpuF32.length) return;
		this.writeMaskFields(this.cpuF32, this.cpuU32, slot, maskInfo);
		this.uploadSlotRange(slot, slot);
	}

	/**
	 * Give the slots in `entries` their mask and take the mask away from every
	 * other slot that got one here before.
	 */
	public replaceMasks(entries: ReadonlyMap<number, GPUMaskInfo>): void {
		if (entries.size === 0 && this.maskedSlots.size === 0) return;
		const writes = new Map<number, GPUMaskInfo | null>(entries);
		for (const slot of this.maskedSlots) {
			if (!entries.has(slot)) writes.set(slot, null);
		}
		this.writeMaskBatch(writes);
		this.maskedSlots.clear();
		for (const slot of entries.keys()) this.maskedSlots.add(slot);
	}

	public writeMaskBatch(
		entries: Iterable<readonly [number, GPUMaskInfo | null]>,
	): void {
		if (!this.gpuBuffer || !this.cpuF32 || !this.cpuU32) return;

		let minSlot = Number.MAX_SAFE_INTEGER;
		let maxSlot = -1;
		for (const [slot, maskInfo] of entries) {
			if (slot <= 0) continue;
			if ((slot + 1) * GPU_TRANSFORM_VALUES > this.cpuF32.length) continue;
			this.writeMaskFields(this.cpuF32, this.cpuU32, slot, maskInfo);
			if (slot < minSlot) minSlot = slot;
			if (slot > maxSlot) maxSlot = slot;
		}
		if (maxSlot >= minSlot) {
			this.uploadSlotRange(minSlot, maxSlot);
		}
	}

	public reset(nextAssignSlot?: (elementId: string) => number): void {
		if (nextAssignSlot) {
			this.assignSlotFn = nextAssignSlot;
		}
		this.localBounds.clear();
		this.parents.clear();
		this.parentsKnown = false;
		this.slotByElementId.clear();
		this.auxiliarySlotById.clear();
		this.composedByElementId.clear();
		this.partialDirtyIds.clear();
		this.partialKeepsShapes = true;
		this.ownersBySource.clear();
		this.highestElementSlot = 0;
		this.requiredEntryCapacity = 1;
		this.dirtyMode = "full";
	}

	public flushDeferredDestroys(): void {
		for (const retired of this.retiredBuffers) {
			retired.destroy();
		}
		this.retiredBuffers.length = 0;
	}

	public destroy(): void {
		this.flushDeferredDestroys();
		this.gpuBuffer?.destroy();
		this.gpuBuffer = null;
		this.gpuBindGroup = null;
		this.gpuBufferByteLength = 0;
		this.cpuF32 = null;
		this.cpuU32 = null;
		this.reset();
	}

	private tryPartialSync(
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		maxElementSlot: number | undefined,
	): boolean {
		const f32 = this.cpuF32;
		const u32 = this.cpuU32;
		if (!f32 || !u32) return false;
		const dirty = this.partialDirtyIds;
		if (dirty.size === 0) {
			if (
				maxElementSlot !== undefined &&
				maxElementSlot > this.highestElementSlot
			) {
				return false;
			}
			return true;
		}

		for (const id of dirty) {
			const element = elementsMap.get(id);
			if (element) this.noteOwnedSources(element);
		}
		const affected = new Set<string>(dirty);
		const clipOwners: string[] = [];
		for (const id of dirty) {
			for (const ownerId of this.ownersBySource.get(id) ?? []) {
				const owner = elementsMap.get(ownerId);
				if (!owner) continue;
				if (listShapeSourceIds(owner).includes(id)) return false;
				if (getClipPathId(owner) !== id) continue;
				clipOwners.push(ownerId);
				affected.add(ownerId);
			}
		}

		const reparented = this.syncParentEdgesForIds(dirty, elementsMap);
		for (const childId of reparented) affected.add(childId);

		const stack = [...affected];
		for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
			const element = elementsMap.get(id);
			const children =
				element != null ? collectParentedChildIds(element) : null;
			if (!children) continue;
			for (const childId of children) {
				if (affected.has(childId)) continue;
				affected.add(childId);
				stack.push(childId);
			}
		}

		for (const id of [...affected]) {
			let parentId = this.parents.get(id);
			while (parentId !== undefined && !affected.has(parentId)) {
				affected.add(parentId);
				parentId = this.parents.get(parentId);
			}
		}

		const capacityEntries = Math.min(
			Math.floor(f32.length / GPU_TRANSFORM_VALUES),
			Math.floor(this.gpuBufferByteLength / STRIDE_BYTES),
		);

		let nextMaxElementSlot = Math.max(
			this.highestElementSlot,
			maxElementSlot ?? 0,
		);
		const assignedSlots = new Map<string, number>();
		for (const id of affected) {
			if (!elementsMap.has(id)) continue;
			const slot = this.slotByElementId.get(id) ?? this.assignSlotFn(id);
			if (slot >= capacityEntries) {
				return false;
			}
			assignedSlots.set(id, slot);
			if (slot > nextMaxElementSlot) nextMaxElementSlot = slot;
		}
		if (nextMaxElementSlot >= capacityEntries) {
			return false;
		}

		this.highestElementSlot = nextMaxElementSlot;

		for (const id of affected) {
			this.composedByElementId.delete(id);
		}
		if (this.partialKeepsShapes) {
			this.invalidateAncestorBounds(new Set([...dirty, ...reparented]), (id) =>
				elementsMap.get(id),
			);
			this.invalidateBounds(clipOwners);
		} else {
			for (const id of affected) {
				this.localBounds.delete(id);
			}
		}

		let minSlot = Number.MAX_SAFE_INTEGER;
		let maxSlot = -1;
		for (const id of affected) {
			const element = elementsMap.get(id);
			if (element == null) {
				this.slotByElementId.delete(id);
				this.parents.delete(id);
				continue;
			}
			const slot = assignedSlots.get(id);
			if (slot === undefined) continue;
			this.slotByElementId.set(id, slot);

			if (!this.localBounds.has(id)) {
				this.localBounds.set(
					id,
					calculateLocalElementBounds(element, elementsMap, this.localBounds),
				);
			}

			const composed = this.resolveComposedTransform(element, elementsMap);
			this.writeSlotEntry(f32, u32, slot, composed, undefined);
			if (slot < minSlot) minSlot = slot;
			if (slot > maxSlot) maxSlot = slot;
		}

		if (maxSlot >= minSlot) {
			this.uploadSlotRange(minSlot, maxSlot);
		}
		return true;
	}

	private noteOwnedSources(element: AnyArtObject): void {
		const clipPathId = getClipPathId(element);
		const sourceIds = listShapeSourceIds(element);
		for (const id of clipPathId ? [...sourceIds, clipPathId] : sourceIds) {
			const owners = this.ownersBySource.get(id);
			if (owners) owners.add(element.id);
			else this.ownersBySource.set(id, new Set([element.id]));
		}
	}

	private syncParentEdgesForIds(
		ids: Iterable<string>,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
	): Set<string> {
		const reparented = new Set<string>();
		for (const id of ids) {
			const element = elementsMap.get(id);
			const currentChildren =
				element != null ? collectParentedChildIds(element) : null;
			if (element != null && !currentChildren) continue;
			const currentChildSet = currentChildren ? new Set(currentChildren) : null;
			for (const [childId, parentId] of this.parents) {
				if (parentId !== id) continue;
				if (currentChildSet?.has(childId)) continue;
				this.parents.delete(childId);
				reparented.add(childId);
			}
			if (!currentChildren) continue;
			for (const childId of currentChildren) {
				if (this.parents.get(childId) !== id) {
					this.parents.set(childId, id);
					reparented.add(childId);
				}
			}
		}
		return reparented;
	}

	private resolveComposedTransform(
		element: AnyArtObject,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
	): ElementTransform {
		const cached = this.composedByElementId.get(element.id);
		if (cached) return cached;
		const parentId = this.parents.get(element.id);
		const parent =
			parentId !== undefined ? elementsMap.get(parentId) : undefined;
		const composed = placeElement(
			parent ? this.resolveComposedTransform(parent, elementsMap) : null,
			element,
		);
		this.composedByElementId.set(element.id, composed);
		return composed;
	}

	private ensureCpuCapacity(
		entryCount: number,
		withSlack: boolean,
	): { f32: Float32Array; u32: Uint32Array } {
		const valueCount = entryCount * GPU_TRANSFORM_VALUES;
		if (this.cpuF32 && this.cpuU32 && this.cpuF32.length >= valueCount) {
			return { f32: this.cpuF32, u32: this.cpuU32 };
		}
		const targetEntries = withSlack
			? Math.ceil((entryCount * 5) / 4)
			: entryCount;
		const nextBuffer = new ArrayBuffer(targetEntries * STRIDE_BYTES);
		const nextF32 = new Float32Array(nextBuffer);
		if (this.cpuF32) {
			nextF32.set(this.cpuF32);
		}
		const nextU32 = new Uint32Array(nextBuffer);
		this.cpuF32 = nextF32;
		this.cpuU32 = nextU32;
		return { f32: nextF32, u32: nextU32 };
	}

	private writeSlotEntry(
		f32: Float32Array,
		u32: Uint32Array,
		slot: number,
		transform: ElementTransform,
		maskInfo: GPUMaskInfo | undefined,
	): void {
		const offset = slot * GPU_TRANSFORM_VALUES;

		f32[offset] = transform.x;
		f32[offset + 1] = transform.y;
		const linear = transformLinearMatrix(transform);
		f32[offset + 2] = linear.m00;
		f32[offset + 3] = linear.m01;
		f32[offset + 4] = linear.m10;
		f32[offset + 5] = linear.m11;

		this.writeMaskFields(f32, u32, slot, maskInfo ?? null);
	}

	private writeMaskFields(
		f32: Float32Array,
		u32: Uint32Array,
		slot: number,
		maskInfo: GPUMaskInfo | null,
	): void {
		const offset = slot * GPU_TRANSFORM_VALUES;

		if (maskInfo) {
			u32[offset + 6] = encodeMaskIndexWord(maskInfo);
			u32[offset + 7] = 0;
			f32[offset + 8] = maskInfo.bounds.minX;
			f32[offset + 9] = maskInfo.bounds.minY;
			f32[offset + 10] = maskInfo.bounds.maxX;
			f32[offset + 11] = maskInfo.bounds.maxY;
		} else {
			u32[offset + 6] = NO_MASK_INDEX;
			u32[offset + 7] = 0;
			f32[offset + 8] = 0;
			f32[offset + 9] = 0;
			f32[offset + 10] = 0;
			f32[offset + 11] = 0;
		}
	}

	private uploadSlotRange(minSlot: number, maxSlot: number): void {
		if (!this.gpuBuffer || !this.cpuF32 || maxSlot < minSlot) return;
		const byteOffset = minSlot * STRIDE_BYTES;
		const byteEnd = Math.min(
			(maxSlot + 1) * STRIDE_BYTES,
			this.gpuBufferByteLength,
		);
		if (byteEnd <= byteOffset) return;
		this.device.queue.writeBuffer(
			this.gpuBuffer,
			byteOffset,
			this.cpuF32.buffer,
			byteOffset,
			byteEnd - byteOffset,
		);
	}
}

// Helpers

/** The parent id of every element that another element places. */
export function mapChildrenToParents(
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Map<string, string> {
	const parentById = new Map<string, string>();
	for (const element of elementsMap.values()) {
		for (const childId of collectParentedChildIds(element) ?? []) {
			parentById.set(childId, element.id);
		}
	}
	return parentById;
}

/** Ids of the elements whose transform is composed with that of `element`. */
export function collectParentedChildIds(
	element: AnyArtObject,
): readonly string[] | null {
	const maskIds = element.mask?.elementIds;
	const childIds =
		isGroup(element) || isMesh(element) ? element.childIds : undefined;
	if (!childIds) return maskIds?.length ? maskIds : null;
	return maskIds?.length ? [...childIds, ...maskIds] : childIds;
}

function encodeMaskIndexWord(mask: GPUMaskInfo): number {
	const index = mask.atlasRect
		? (MASK_ATLAS_BIT | mask.layerIndex) >>> 0
		: mask.layerIndex;
	return mask.inverted ? (index | MASK_INVERT_BIT) >>> 0 : index;
}

function listShapeSourceIds(element: AnyArtObject): readonly string[] {
	if (isBlend(element)) {
		return element.spineSourceId == null
			? element.objectIds
			: [...element.objectIds, element.spineSourceId];
	}
	if (element.type === "compound-path") {
		return element.sources.map(({ id }) => id);
	}
	return isRepeat(element) ? element.sourceIds : NO_IDS;
}

function getClipPathId(element: AnyArtObject): string | null {
	return element.type === "group" || element.type === "text"
		? (element.clipPathId ?? null)
		: null;
}

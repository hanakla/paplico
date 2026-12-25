import {
	type AnyArtObject,
	type Document,
	getContainerChildIds,
} from "../../../schema";
import type { ChangedElements } from "../../types";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { parseKeyOwnerId } from "./cacheKeys";
import {
	FilteredElementCache,
	type FilteredElementCacheEntry,
} from "./FilteredElementCache";
import {
	abortFilterTextures,
	closeFilterTextures,
	countFilterTextureBytes,
	createFilterTextures,
	pruneFilterTextures,
	settleFilterTextures,
} from "./filterTextures";
import { GradientCache } from "./GradientCache";
import { MaskAtlas } from "./MaskAtlas";
import {
	abortMixStrokeResults,
	clearMixStrokeResults,
	commitMixStrokeResults,
	createMixStrokeResults,
	flushMixStrokeResults,
	pruneMixStrokeResults,
} from "./mixStrokeResults";
import { Scene3DTextureCache } from "./Scene3DTextureCache";
import { StripCache } from "./StripCache";
import { TransformTable } from "./TransformTable";

export interface CanvasTargetCachesOptions {
	readonly device: GPUDevice;
	readonly sharedLayouts: SharedBindLayouts;
	readonly canvasFormat: GPUTextureFormat;
	readonly assignElementSlot?: (elementId: string) => number;
	readonly filteredElementMaxBytes?: number;
	readonly initialDocumentId?: string | null;
}

export interface TargetChangeApplyOptions {
	readonly keepShapes?: boolean;
	/** Grows whenever a def changes. Omit it when the revisions are unknown. */
	readonly defRevision?: number;
}

/**
 * What depends on the zoom or the view of one canvas.
 */
export class CanvasTargetCaches {
	public readonly transforms: TransformTable;
	public readonly strip: StripCache;
	public readonly filteredElement: FilteredElementCache;
	public readonly gradient: GradientCache;
	public readonly masks: MaskAtlas;
	public readonly scene3d: Scene3DTextureCache;
	/** Pictures of the strokes that mix with what lies beneath them. */
	public readonly mixStrokes = createMixStrokeResults();

	private currentDocumentId: string | null;
	private drawModeScratch = new Uint8Array(0);
	private readonly stagedFiltered = new Map<
		string,
		FilteredElementCacheEntry
	>();
	private readonly committedFilteredBytes = new Map<string, number>();
	private lastDefRevision: number | undefined;
	/** Raised whenever every kept bake is dropped, because something changed that
	 *  no element tells. */
	public bakeEpoch = 0;
	/** What filters keep for the elements shown here. */
	public filterTextures = createFilterTextures();
	private lastPresetsRevision: number | undefined;
	private readonly deferredTextures: GPUTexture[] = [];

	public constructor(options: CanvasTargetCachesOptions) {
		this.currentDocumentId = options.initialDocumentId ?? null;
		this.transforms = new TransformTable(
			options.device,
			options.sharedLayouts.transforms,
			options.assignElementSlot ?? (() => 0),
		);
		this.strip = new StripCache();
		this.filteredElement = new FilteredElementCache(
			options.filteredElementMaxBytes,
		);
		this.gradient = new GradientCache();
		this.masks = new MaskAtlas(
			options.device,
			options.sharedLayouts,
			options.canvasFormat,
		);
		this.scene3d = new Scene3DTextureCache(options.device);
	}

	public get boundDocumentId(): string | null {
		return this.currentDocumentId;
	}

	public get residentGpuBytes(): number {
		let total =
			this.transforms.residentGpuBytes +
			this.masks.residentGpuBytes +
			this.scene3d.residentGpuBytes +
			this.mixStrokes.bytes +
			countFilterTextureBytes(this.filterTextures);

		const liveFilteredKeys = new Set<string>();
		for (const key of this.filteredElement.keys()) {
			liveFilteredKeys.add(key);
			total += this.committedFilteredBytes.get(key) ?? 0;
		}
		for (const trackedKey of this.committedFilteredBytes.keys()) {
			if (!liveFilteredKeys.has(trackedKey)) {
				this.committedFilteredBytes.delete(trackedKey);
			}
		}

		for (const staged of this.stagedFiltered.values()) {
			total += staged.byteSize;
		}

		for (const key of this.gradient.keys()) {
			const entry = this.gradient.get(key);
			if (!entry) continue;
			total += (entry.uniformBuffer.size ?? 0) + (entry.stopsBuffer.size ?? 0);
		}

		return total;
	}

	/**
	 * A zero-filled buffer for at least `nodeCount` nodes. The next call returns
	 * the same buffer, so a plan that uses it lasts until then.
	 */
	public acquireDrawModeBuffer(nodeCount: number): Uint8Array {
		const required = Math.max(0, nodeCount);
		if (this.drawModeScratch.length < required) {
			const nextCapacity = Math.max(required, this.drawModeScratch.length * 2);
			this.drawModeScratch = new Uint8Array(nextCapacity);
			return this.drawModeScratch;
		}
		this.drawModeScratch.fill(0);
		return this.drawModeScratch;
	}

	/**
	 * Bind this target cache bundle to `documentId`. When switching away from a
	 * previously bound document, all target caches reset. The GPU resources that
	 * they give up are destroyed after the next submit, never mid-frame. The shared
	 * atlas of the masks stays allocated.
	 */
	public bindDocument(
		documentId: string,
		assignElementSlot?: (elementId: string) => number,
	): boolean {
		if (this.currentDocumentId === null) {
			this.currentDocumentId = documentId;
			if (assignElementSlot) {
				this.transforms.setSlotResolver(assignElementSlot);
			}
			return false;
		}

		if (this.currentDocumentId === documentId) {
			if (assignElementSlot) {
				this.transforms.setSlotResolver(assignElementSlot);
			}
			return false;
		}

		this.currentDocumentId = documentId;
		this.transforms.reset(assignElementSlot);
		this.strip.clear();

		this.abortStaged(true);
		this.masks.clear();
		this.scene3d.clear();
		clearMixStrokeResults(this.mixStrokes);
		this.filteredElement.clear();
		this.committedFilteredBytes.clear();
		closeFilterTextures(this.filterTextures);
		this.filterTextures = createFilterTextures();

		// Use `deleteMany` rather than `gradient.clear()` because
		// `GradientCache.clear()` flushes pending buffer destroys synchronously,
		// whereas `deleteMany` queues them onto `pendingDestroy` until post-submit.
		const gradientKeys = [...this.gradient.keys()];
		if (gradientKeys.length > 0) {
			this.gradient.deleteMany(gradientKeys);
		}

		return true;
	}

	public stageFilteredElement(
		elementId: string,
		entry: FilteredElementCacheEntry,
	): boolean {
		if (entry.byteSize > this.filteredElement.maxEntryBytes) {
			this.deferredTextures.push(entry.texture);
			return false;
		}
		const previousStaged = this.stagedFiltered.get(elementId);
		if (previousStaged && previousStaged.texture !== entry.texture) {
			this.deferredTextures.push(previousStaged.texture);
		}
		this.stagedFiltered.set(elementId, entry);
		return true;
	}

	public getFilteredElement(
		elementId: string,
	): FilteredElementCacheEntry | undefined {
		return (
			this.stagedFiltered.get(elementId) ?? this.filteredElement.get(elementId)
		);
	}

	/** Drop what was made with other appearance presets. Call it before anything
	 *  is measured for the frame. */
	public bindAppearancePresets(revision: number): void {
		if (revision === this.lastPresetsRevision) return;
		this.lastPresetsRevision = revision;
		this.transforms.localBounds.clear();
		this.masks.clear();
		this.clearFilteredElements();
	}

	public applyDocumentChanges(
		document: Pick<Document, "id" | "objects">,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		changedElements: ChangedElements | null | undefined,
		options: TargetChangeApplyOptions = {},
	): void {
		if (this.currentDocumentId === null) {
			this.currentDocumentId = document.id;
		} else if (this.currentDocumentId !== document.id) {
			this.bindDocument(document.id);
		}

		const liveObjects = document.objects;
		// A changed def, such as the tip of a brush, is not reported as a change
		// of the elements that use it.
		const hasChangedDefs = options.defRevision !== this.lastDefRevision;
		this.lastDefRevision = options.defRevision;
		if (hasChangedDefs) clearMixStrokeResults(this.mixStrokes);

		if (!changedElements) {
			this.transforms.markDirtyAll();
			this.masks.clear();
			// Nothing tells which elements changed, and the key of a filtered bake
			// does not hold the shape.
			this.clearFilteredElements();
			pruneTargetCacheByOwner(this.strip, liveObjects);
			pruneTargetCacheByOwner(this.gradient, liveObjects);
			this.scene3d.pruneOwners(liveObjects);
			pruneMixStrokeResults(this.mixStrokes, liveObjects);
			return;
		}

		if (hasChangedDefs) this.clearFilteredElements();

		this.transforms.markDirtyElements(
			changedElements,
			options.keepShapes ?? false,
		);

		const changedIds = new Set<string>([
			...changedElements.upserted,
			...changedElements.deleted,
		]);
		if (changedIds.size > 0) {
			const changedClosure = expandChangedDescendantClosure(
				changedIds,
				elementsMap,
			);
			this.masks.invalidate(changedIds);
			this.filteredElement.evictChanged(changedIds, changedClosure);
			this.evictChangedStagedFiltered(changedIds, changedClosure);
		}

		if (changedElements.deleted.size > 0) {
			pruneTargetCacheByOwner(this.strip, liveObjects);
			pruneTargetCacheByOwner(this.filteredElement, liveObjects);
			pruneTargetCacheByOwner(this.gradient, liveObjects);
			this.scene3d.pruneOwners(liveObjects);
			this.pruneStagedFilteredByOwner(liveObjects);
			pruneFilterTextures(this.filterTextures, liveObjects);
			pruneMixStrokeResults(this.mixStrokes, liveObjects);
		}
	}

	private clearFilteredElements(): void {
		this.bakeEpoch++;
		this.filteredElement.clear();
		this.committedFilteredBytes.clear();
		for (const { texture } of this.stagedFiltered.values()) {
			this.deferredTextures.push(texture);
		}
		this.stagedFiltered.clear();
	}

	public commitStaged(): void {
		this.masks.commitStaged();
		commitMixStrokeResults(this.mixStrokes);
		if (this.stagedFiltered.size === 0) return;
		for (const [elementId, entry] of this.stagedFiltered) {
			const retained = this.filteredElement.set(elementId, entry);
			if (retained) {
				this.committedFilteredBytes.set(elementId, entry.byteSize);
			} else {
				this.committedFilteredBytes.delete(elementId);
			}
		}
		this.stagedFiltered.clear();
	}

	public abortStaged(deferDestroy = false): void {
		abortFilterTextures(this.filterTextures);
		abortMixStrokeResults(this.mixStrokes);
		this.masks.abortStaged(deferDestroy);
		if (this.stagedFiltered.size === 0) return;
		for (const entry of this.stagedFiltered.values()) {
			if (deferDestroy) {
				this.deferredTextures.push(entry.texture);
			} else {
				entry.texture.destroy();
			}
		}
		this.stagedFiltered.clear();
	}

	public flushDeferredDestroys(): void {
		this.transforms.flushDeferredDestroys();
		this.filteredElement.flushPendingDestroy();
		this.gradient.flushPendingDestroy();
		this.masks.flushDeferredDestroys();
		this.scene3d.flushDeferredDestroys();
		settleFilterTextures(this.filterTextures);
		flushMixStrokeResults(this.mixStrokes);
		for (const texture of this.deferredTextures) {
			texture.destroy();
		}
		this.deferredTextures.length = 0;
	}

	public destroy(): void {
		this.abortStaged(false);
		closeFilterTextures(this.filterTextures);
		clearMixStrokeResults(this.mixStrokes);
		this.transforms.destroy();
		this.strip.clear();
		this.filteredElement.clear();
		this.committedFilteredBytes.clear();
		this.gradient.clear();
		this.masks.destroy();
		this.scene3d.destroy();
		this.flushDeferredDestroys();
		this.drawModeScratch = new Uint8Array(0);
	}

	private evictChangedStagedFiltered(
		changedIds: ReadonlySet<string>,
		changedClosure: ReadonlySet<string>,
	): void {
		for (const [key, entry] of this.stagedFiltered) {
			let stale = changedClosure.has(key);
			if (!stale) {
				for (const dep of entry.dependencyIds) {
					if (changedIds.has(dep)) {
						stale = true;
						break;
					}
				}
			}
			if (stale) {
				this.deferredTextures.push(entry.texture);
				this.stagedFiltered.delete(key);
			}
		}
	}

	private pruneStagedFilteredByOwner(
		liveObjects: Readonly<Record<string, unknown>>,
	): void {
		for (const [key, entry] of this.stagedFiltered) {
			if (!Object.hasOwn(liveObjects, parseKeyOwnerId(key))) {
				this.deferredTextures.push(entry.texture);
				this.stagedFiltered.delete(key);
			}
		}
	}
}

// Helpers

/** `seedIds` with everything inside them and the sources of their masks. */
export function expandChangedDescendantClosure(
	seedIds: ReadonlySet<string>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Set<string> {
	const closure = new Set<string>(seedIds);
	const stack = [...seedIds];
	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		const element = elementsMap.get(id);
		if (!element) continue;
		const childIds = getContainerChildIds(element);
		if (childIds) {
			for (const childId of childIds) {
				if (closure.has(childId)) continue;
				closure.add(childId);
				stack.push(childId);
			}
		}
		if (element.mask) {
			for (const maskId of element.mask.elementIds) {
				if (closure.has(maskId)) continue;
				closure.add(maskId);
				stack.push(maskId);
			}
		}
	}
	return closure;
}

function pruneTargetCacheByOwner(
	cache: {
		keys(): Iterable<string>;
		deleteMany(keys: readonly string[]): void;
	},
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	const staleKeys: string[] = [];
	for (const key of cache.keys()) {
		if (!Object.hasOwn(liveObjects, parseKeyOwnerId(key))) {
			staleKeys.push(key);
		}
	}
	if (staleKeys.length > 0) {
		cache.deleteMany(staleKeys);
	}
}

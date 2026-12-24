import type { BoundingBox } from "../../../schema";
import {
	MaskAtlasAllocator,
	type MaskAtlasRect,
} from "../00_gpu/MaskAtlasAllocator";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { getBytesPerTexel } from "../00_gpu/TexturePool";
import { parseKeyOwnerId } from "./cacheKeys";
import type { GPUMaskInfo } from "./TransformTable";

export interface MaskAtlasEntry {
	readonly maskKey: string;
	/** Unique to each `stage` call, so a mask that is drawn again reads as new
	 *  content even when its planned fingerprint is the same. */
	readonly fingerprint: string;
	readonly texture: GPUTexture;
	readonly textureView: GPUTextureView;
	/** Binds the texture to the `@group(3)` mask layout. */
	readonly bindGroup: GPUBindGroup;
	/** What an element slot needs to sample this mask, not inverted. */
	readonly info: GPUMaskInfo;
	/** Region inside the shared atlas. Null for a standalone texture. */
	readonly atlasRect: TexelRect | null;
}

interface StageMaskParams {
	readonly maskKey: string;
	readonly fingerprint: string;
	/** World region that the mask's texels cover. */
	readonly bounds: BoundingBox;
	readonly width: number;
	readonly height: number;
	/** Elements whose change makes the mask stale. */
	readonly dependencyIds: ReadonlySet<string>;
}

interface MaskRecord {
	readonly entry: MaskAtlasEntry;
	readonly plannedFingerprint: string;
	readonly dependencyIds: ReadonlySet<string>;
	readonly slot: AtlasSlot | null;
	readonly byteSize: number;
}

interface AtlasSlot {
	readonly rect: MaskAtlasRect;
	/** Row of the rect in the `maskRects` storage buffer. */
	readonly rectIndex: number;
}

interface SharedAtlasTexture {
	readonly texture: GPUTexture;
	readonly textureView: GPUTextureView;
	readonly bindGroup: GPUBindGroup;
}

/** Largest side of a mask that is placed in the shared atlas. */
export const MAX_ATLASED_MASK_DIM = 256;

const MASK_ATLAS_SIZE = 4_096;
const MAX_ATLAS_RECTS = 16_384;
const RECT_U32_COUNT = 4;
const RECT_BYTES = RECT_U32_COUNT * Uint32Array.BYTES_PER_ELEMENT;

const _rectScratch = new Uint32Array(RECT_U32_COUNT);

/** Number of `stage` calls so far. It is shared by every atlas because caches
 *  keyed on `MaskAtlasEntry.fingerprint` can outlive one atlas. */
let stagedMaskCount = 0;

/**
 * Atlas slots, textures, and bind groups of baked clip and object masks.
 *
 * `stage` reserves the destination of a mask and draws nothing. The entry is
 * readable at once, and the committed entry with the same key keeps its own
 * texels and its own `maskRects` row until `commitStaged`, so `abortStaged`
 * can fall back to it.
 *
 * What a dropped entry held is freed in `flushDeferredDestroys`, which runs right
 * after `queue.submit()`. Until then no new mask can take its place, because
 * commands that are already recorded may still read it. Only `abortStaged` can
 * free at once, for commands that never run.
 */
export class MaskAtlas {
	private readonly committed = new Map<string, MaskRecord>();
	private readonly staged = new Map<string, MaskRecord>();
	private readonly retired: MaskRecord[] = [];
	private readonly atlasSize: number;
	private allocator: MaskAtlasAllocator;
	private sharedAtlas: SharedAtlasTexture | null = null;
	private rectsBuffer: GPUBuffer | null = null;
	private readonly freeRectIndices: number[] = [];
	private nextRectIndex = 0;

	public constructor(
		private readonly device: GPUDevice,
		private readonly sharedLayouts: SharedBindLayouts,
		private readonly canvasFormat: GPUTextureFormat,
	) {
		this.atlasSize = Math.min(
			MASK_ATLAS_SIZE,
			device.limits.maxTextureDimension2D,
		);
		this.allocator = new MaskAtlasAllocator(this.atlasSize, this.atlasSize);
	}

	/** Bytes held by the shared atlas, its rect buffer, and standalone masks. */
	public get residentGpuBytes(): number {
		let total = this.rectsBuffer ? MAX_ATLAS_RECTS * RECT_BYTES : 0;
		if (this.sharedAtlas) {
			total += this.computeTextureBytes(this.atlasSize, this.atlasSize);
		}
		for (const records of [this.committed, this.staged]) {
			for (const record of records.values()) total += record.byteSize;
		}
		return total;
	}

	public get(maskKey: string): MaskAtlasEntry | undefined {
		return this.findRecord(maskKey)?.entry;
	}

	/** The current entry of `maskKey` when it was staged with `fingerprint`. */
	public findReusable(
		maskKey: string,
		fingerprint: string,
	): MaskAtlasEntry | undefined {
		const record = this.findRecord(maskKey);
		return record?.plannedFingerprint === fingerprint
			? record.entry
			: undefined;
	}

	/**
	 * Reserve the texels of a mask. The caller must copy the mask into the
	 * entry before the submit that `commitStaged` follows.
	 */
	public stage(params: StageMaskParams): MaskAtlasEntry {
		const slot = this.allocateSlot(params.width, params.height);
		const entry = slot
			? this.createAtlasEntry(params, slot)
			: this.createStandaloneEntry(params);

		const previous = this.staged.get(params.maskKey);
		if (previous) this.retired.push(previous);
		this.staged.set(params.maskKey, {
			entry,
			plannedFingerprint: params.fingerprint,
			dependencyIds: params.dependencyIds,
			slot,
			byteSize: slot
				? 0
				: this.computeTextureBytes(params.width, params.height),
		});
		return entry;
	}

	public invalidate(changedIds: ReadonlySet<string>): void {
		if (changedIds.size === 0) return;
		for (const records of [this.staged, this.committed]) {
			for (const [maskKey, record] of records) {
				if (record.dependencyIds.isDisjointFrom(changedIds)) continue;
				records.delete(maskKey);
				this.retired.push(record);
			}
		}
	}

	public pruneOwners(liveObjects: Readonly<Record<string, unknown>>): void {
		for (const records of [this.staged, this.committed]) {
			for (const [maskKey, record] of records) {
				if (Object.hasOwn(liveObjects, parseKeyOwnerId(maskKey))) continue;
				records.delete(maskKey);
				this.retired.push(record);
			}
		}
	}

	public commitStaged(): void {
		for (const [maskKey, record] of this.staged) {
			const previous = this.committed.get(maskKey);
			if (previous) this.retired.push(previous);
			this.committed.set(maskKey, record);
		}
		this.staged.clear();
	}

	/**
	 * Drop the staged masks and return to the committed ones. Pass
	 * `deferDestroy` when recorded commands that use them may still be submitted.
	 */
	public abortStaged(deferDestroy = false): void {
		for (const record of this.staged.values()) {
			if (deferDestroy) {
				this.retired.push(record);
			} else {
				this.freeRecord(record);
			}
		}
		this.staged.clear();
	}

	public releaseStaleEntries(liveKeys: ReadonlySet<string>): void {
		for (const records of [this.staged, this.committed]) {
			for (const [maskKey, record] of records) {
				if (liveKeys.has(maskKey)) continue;
				records.delete(maskKey);
				this.retired.push(record);
			}
		}
	}

	/** Drop every mask. The shared atlas texture stays allocated for reuse. */
	public clear(): void {
		this.retired.push(...this.staged.values(), ...this.committed.values());
		this.staged.clear();
		this.committed.clear();
	}

	/** Free what dropped masks held. Call right after `queue.submit()`. */
	public flushDeferredDestroys(): void {
		for (const record of this.retired) this.freeRecord(record);
		this.retired.length = 0;

		if (this.committed.size > 0 || this.staged.size > 0) return;
		// An empty atlas starts over as one free rect, which undoes fragmentation.
		this.allocator = new MaskAtlasAllocator(this.atlasSize, this.atlasSize);
		this.freeRectIndices.length = 0;
		this.nextRectIndex = 0;
	}

	/** Free every GPU resource. A later `stage` allocates them again. */
	public destroy(): void {
		this.clear();
		this.flushDeferredDestroys();
		this.sharedAtlas?.texture.destroy();
		this.sharedAtlas = null;
		this.rectsBuffer?.destroy();
		this.rectsBuffer = null;
	}

	private findRecord(maskKey: string): MaskRecord | undefined {
		return this.staged.get(maskKey) ?? this.committed.get(maskKey);
	}

	private allocateSlot(width: number, height: number): AtlasSlot | null {
		if (width > MAX_ATLASED_MASK_DIM || height > MAX_ATLASED_MASK_DIM) {
			return null;
		}
		if (
			this.freeRectIndices.length === 0 &&
			this.nextRectIndex >= MAX_ATLAS_RECTS
		) {
			return null;
		}
		const rect = this.allocator.allocate(width, height);
		if (!rect) return null;
		return {
			rect,
			rectIndex: this.freeRectIndices.pop() ?? this.nextRectIndex++,
		};
	}

	private createAtlasEntry(
		params: StageMaskParams,
		{ rect, rectIndex }: AtlasSlot,
	): MaskAtlasEntry {
		const atlas = this.ensureSharedAtlas();
		_rectScratch[0] = rect.x;
		_rectScratch[1] = rect.y;
		_rectScratch[2] = rect.width;
		_rectScratch[3] = rect.height;
		this.device.queue.writeBuffer(
			this.ensureRectsBuffer(),
			rectIndex * RECT_BYTES,
			_rectScratch,
		);
		return {
			maskKey: params.maskKey,
			fingerprint: createEntryFingerprint(params.fingerprint),
			texture: atlas.texture,
			textureView: atlas.textureView,
			bindGroup: atlas.bindGroup,
			info: { layerIndex: rectIndex, bounds: params.bounds, atlasRect: rect },
			atlasRect: rect,
		};
	}

	private createStandaloneEntry(params: StageMaskParams): MaskAtlasEntry {
		const texture = this.device.createTexture({
			label: `Standalone Mask - ${params.maskKey}`,
			size: { width: params.width, height: params.height },
			format: this.canvasFormat,
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		const textureView = texture.createView();
		return {
			maskKey: params.maskKey,
			fingerprint: createEntryFingerprint(params.fingerprint),
			texture,
			textureView,
			bindGroup: this.createMaskBindGroup(
				"Standalone Mask BindGroup",
				textureView,
			),
			info: { layerIndex: 0, bounds: params.bounds },
			atlasRect: null,
		};
	}

	private ensureSharedAtlas(): SharedAtlasTexture {
		if (this.sharedAtlas) return this.sharedAtlas;
		const texture = this.device.createTexture({
			label: "Shared Mask Atlas",
			size: { width: this.atlasSize, height: this.atlasSize },
			format: this.canvasFormat,
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		const textureView = texture.createView();
		this.sharedAtlas = {
			texture,
			textureView,
			bindGroup: this.createMaskBindGroup(
				"Shared Mask Atlas BindGroup",
				textureView,
			),
		};
		return this.sharedAtlas;
	}

	private ensureRectsBuffer(): GPUBuffer {
		this.rectsBuffer ??= this.device.createBuffer({
			label: "Mask Atlas Rects",
			size: MAX_ATLAS_RECTS * RECT_BYTES,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		return this.rectsBuffer;
	}

	private createMaskBindGroup(
		label: string,
		textureView: GPUTextureView,
	): GPUBindGroup {
		return this.device.createBindGroup({
			label,
			layout: this.sharedLayouts.mask,
			entries: [
				{ binding: 0, resource: textureView },
				{ binding: 1, resource: this.sharedLayouts.linearSampler },
				{ binding: 2, resource: { buffer: this.ensureRectsBuffer() } },
			],
		});
	}

	private freeRecord({ entry, slot }: MaskRecord): void {
		if (!slot) {
			entry.texture.destroy();
			return;
		}
		this.allocator.release(slot.rect);
		this.freeRectIndices.push(slot.rectIndex);
	}

	private computeTextureBytes(width: number, height: number): number {
		return width * height * getBytesPerTexel(this.canvasFormat);
	}
}

function createEntryFingerprint(plannedFingerprint: string): string {
	return `${plannedFingerprint}#${++stagedMaskCount}`;
}

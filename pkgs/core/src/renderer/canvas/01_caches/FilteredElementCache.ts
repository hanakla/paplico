import type { BoundingBox } from "../../../schema";
import type { WorldBBox } from "../../../utils/geometry/primitives/box";
import { DEFAULT_CACHE_SHARES } from "../00_gpu/gpuCacheBudget";
import type { BlitUVRect } from "../00_gpu/RenderSurface";

/**
 * One cached post-filter bake: the element's textureBounds, or the part of
 * it a view needed, rendered through its filter chain at a bucketed density.
 * The texture is cache-owned; destruction is deferred to the frame boundary
 * (flushPendingDestroy) like AppearanceCache entries, because an evicted
 * texture may still be referenced by in-flight command buffers.
 */
export interface FilteredElementCacheEntry {
	/** Content hash (chain fingerprint + paint hash + density bucket + size).
	 *  Compared by the caller each frame — the cache itself never validates. */
	hash: string;
	/** Hash of everything except raster density. */
	contentHash: string;
	/** Density bucket used to create the texture. */
	density: number;
	texture: GPUTexture;
	/** World rect the texture covers. */
	bounds: WorldBBox;
	/** Part of `bounds` whose pixels match a bake of the whole element. A
	 *  frame may reuse the entry only where it needs nothing outside it. */
	validBounds: BoundingBox;
	/** Crop rect for pool-padding, from the bake's placement. */
	uvRect: BlitUVRect;
	byteSize: number;
	/** Every element this bake rendered (the element itself, group children,
	 *  mask / compound-path / blend sources, …) — a change to any of them
	 *  must evict the entry. */
	dependencyIds: ReadonlySet<string>;
}

/**
 * Byte-budgeted LRU over per-element filter results, letting pans and other
 * viewport-only frames reuse a filtered bake instead of re-running the whole
 * filter chain. Keys are plain element ids.
 */
export class FilteredElementCache {
	private cache = new Map<string, FilteredElementCacheEntry>();
	private pendingDestroy: GPUTexture[] = [];
	/** Entries touched (hit or stored) since the last beginFrame. Budget
	 *  eviction never removes them: when the visible working set exceeds the
	 *  budget, evicting an entry the current frame just used would make every
	 *  later store thrash the earlier hits. The budget may transiently
	 *  overshoot instead; unpinned (older) entries still evict. */
	private framePinned = new Set<string>();
	private evictionLimitBytes = Number.POSITIVE_INFINITY;
	/** Bytes evicted since the last beginFrame. */
	private evictedBytes = 0;

	public constructor(
		private maxBytes = DEFAULT_CACHE_SHARES.filteredElements,
	) {}

	/** Change the budget, evicting down to it as far as the frame allows. */
	public setMaxBytes(bytes: number): void {
		this.maxBytes = bytes;
		this.evictOverBudget();
	}

	/** Entries above this are rejected by set(). Callers must pre-check a
	 *  bake's byte estimate against it and keep larger bakes frame-local —
	 *  otherwise every frame pays a full bake + copy just to be rejected. */
	public get maxEntryBytes(): number {
		return this.maxBytes / 4;
	}

	/** Start a new frame: entries pinned by the previous frame become
	 *  evictable again. */
	public beginFrame(): void {
		this.framePinned.clear();
		this.evictedBytes = 0;
	}

	/** Let each frame evict at most `bytes`, or one entry that is larger. The
	 *  frames after it evict the rest. With 0, nothing is evicted. */
	public setEvictionLimit(bytes: number): void {
		this.evictionLimitBytes = bytes;
	}

	public get(elementId: string): FilteredElementCacheEntry | undefined {
		const entry = this.cache.get(elementId);
		if (!entry) return undefined;
		// Map iteration order doubles as the LRU order — re-insert to touch.
		this.cache.delete(elementId);
		this.cache.set(elementId, entry);
		this.framePinned.add(elementId);
		return entry;
	}

	/** Insert an entry, evicting over-budget LRU entries — possibly the
	 *  inserted entry itself. Returns whether the entry was retained; a
	 *  non-retained entry's texture is already scheduled for deferred destroy,
	 *  so the caller must not keep using it past the frame. */
	public set(elementId: string, entry: FilteredElementCacheEntry): boolean {
		// An entry that alone dwarfs the budget would immediately evict the
		// whole working set for a single element — reject it outright.
		if (entry.byteSize > this.maxEntryBytes) {
			this.pendingDestroy.push(entry.texture);
			return false;
		}
		this.delete(elementId);
		this.cache.set(elementId, entry);
		this.framePinned.add(elementId);
		this.evictOverBudget();
		return this.cache.has(elementId);
	}

	public get residentBytes(): number {
		return this.cache
			.values()
			.reduce((bytes, { byteSize }) => bytes + byteSize, 0);
	}

	/** Bytes of the entries that must go before `addedBytes` more fit. */
	public countEvictedBytes(addedBytes: number): number {
		let bytes = 0;
		for (const [, { byteSize }] of this.listOverBudget(addedBytes)) {
			bytes += byteSize;
		}
		return bytes;
	}

	public deleteMany(ids: readonly string[]): void {
		for (const id of ids) this.delete(id);
	}

	/** Evict entries invalidated by a document change set. Two directions:
	 *  an entry whose id sits inside the changed elements' render closure was
	 *  relocated by an edited ancestor container, and an entry whose own
	 *  dependency closure contains a changed id composites the edited
	 *  element (group child, blend/compound source, …). */
	public evictChanged(
		changedIds: ReadonlySet<string>,
		changedClosure: ReadonlySet<string>,
	): void {
		const stale: string[] = [];
		for (const [key, entry] of this.cache) {
			if (changedClosure.has(key)) {
				stale.push(key);
				continue;
			}
			for (const dep of entry.dependencyIds) {
				if (changedIds.has(dep)) {
					stale.push(key);
					break;
				}
			}
		}
		this.deleteMany(stale);
	}

	public keys(): MapIterator<string> {
		return this.cache.keys();
	}

	public clear(): void {
		for (const entry of this.cache.values()) {
			this.pendingDestroy.push(entry.texture);
		}
		this.cache.clear();
	}

	/** Destroy evicted textures. Call once per frame after queue.submit(),
	 *  mirroring the AppearanceCache contract. */
	public flushPendingDestroy(): void {
		for (const texture of this.pendingDestroy) texture.destroy();
		this.pendingDestroy.length = 0;
	}

	private delete(id: string): void {
		const entry = this.cache.get(id);
		if (!entry) return;
		this.pendingDestroy.push(entry.texture);
		this.cache.delete(id);
	}

	private evictOverBudget(): void {
		for (const [key, { byteSize }] of this.listOverBudget(0)) {
			const evictedBytes = this.evictedBytes + byteSize;
			if (
				this.evictionLimitBytes <= 0 ||
				(this.evictedBytes > 0 && evictedBytes > this.evictionLimitBytes)
			) {
				return;
			}
			this.evictedBytes = evictedBytes;
			this.delete(key);
		}
	}

	/** The entries to evict, so that `addedBytes` more fit the budget. */
	private listOverBudget(
		addedBytes: number,
	): [string, FilteredElementCacheEntry][] {
		let totalBytes = addedBytes + this.residentBytes;
		const evicted: [string, FilteredElementCacheEntry][] = [];
		for (const [key, entry] of this.cache) {
			if (totalBytes <= this.maxBytes) break;
			if (this.framePinned.has(key)) continue;
			totalBytes -= entry.byteSize;
			evicted.push([key, entry]);
		}
		return evicted;
	}
}

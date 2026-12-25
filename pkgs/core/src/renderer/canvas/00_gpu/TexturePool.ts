/**
 * Per-frame GPU texture pool.
 *
 * Offscreen render passes create and destroy many transient colour textures
 * every frame. TexturePool recycles them across frames so the GPU memory
 * allocator is only hit on the first few frames.
 *
 * Pool keys use SIZE_QUANTUM-quantized dimensions so that textures of
 * similar (but not identical) sizes share the same bucket, improving reuse.
 *
 * Pooled textures leave in least-recently-released order: at frame start
 * when they sat unused long enough (IdleClock.isExpired) or the pool is over
 * its memory budget, when a new allocation would push the pool past that
 * budget, and on trimIdle() when they sat out recent frames.
 *
 * Usage:
 *   pool.resetFrame()            // start of a document frame — evict idle textures
 *   const t = pool.acquire(...)  // borrow a texture
 *   pool.release(t)              // return it (actual destroy is deferred)
 *   pool.trimIdle(n)             // between frames — free what sat out n frames
 *   const kept = pool.snapshot() // before a one-off render
 *   pool.trimToSnapshot(kept)    // after it — free what it left idle
 *   pool.destroy()               // teardown — destroy everything
 */

import { DEFAULT_CACHE_SHARES } from "./gpuCacheBudget";
import {
	IDLE_FRAMES_BEFORE_BUDGET_EVICTION,
	IdleClock,
	type UseStamp,
} from "./IdleClock";

/**
 * Size quantum for texture pool allocations.
 * Requests are rounded up to the nearest multiple so that small per-frame
 * size variations (e.g. 1-2 px during zoom) hit the same bucket and reuse
 * existing textures instead of allocating new ones every frame.
 */
const SIZE_QUANTUM = 128;

/** Round up to the nearest SIZE_QUANTUM multiple. */
export function quantizeSize(v: number): number {
	return Math.ceil(v / SIZE_QUANTUM) * SIZE_QUANTUM;
}

/** Bytes of one texel in an uncompressed format. */
export function getBytesPerTexel(format: GPUTextureFormat): number {
	switch (format) {
		case "r8unorm":
		case "r8snorm":
		case "r8uint":
		case "r8sint":
		case "stencil8":
			return 1;
		case "rg8unorm":
		case "rg8snorm":
		case "rg8uint":
		case "rg8sint":
		case "r16uint":
		case "r16sint":
		case "r16float":
		case "depth16unorm":
			return 2;
		case "rgba16uint":
		case "rgba16sint":
		case "rgba16float":
		case "rg32uint":
		case "rg32sint":
		case "rg32float":
		case "depth32float-stencil8":
			return 8;
		case "rgba32uint":
		case "rgba32sint":
		case "rgba32float":
			return 16;
		default:
			return 4;
	}
}

/** GPU memory of `resource`, by what it was really made with. */
export function measureGpuBytes(resource: GPUTexture | GPUBuffer): number {
	if (resource instanceof GPUBuffer) return resource.size;
	const { width, height, depthOrArrayLayers, dimension, format } = resource;
	let texels = 0;
	for (let level = 0; level < resource.mipLevelCount; level++) {
		const depth =
			dimension === "3d"
				? Math.max(depthOrArrayLayers >> level, 1)
				: depthOrArrayLayers;
		texels +=
			Math.max(width >> level, 1) * Math.max(height >> level, 1) * depth;
	}
	return texels * resource.sampleCount * getBytesPerTexel(format);
}

/** Estimate GPU memory for a texture based on format, dimensions, and sample count. */
function textureBytes(
	width: number,
	height: number,
	format: GPUTextureFormat,
	sampleCount: number,
): number {
	return width * height * sampleCount * getBytesPerTexel(format);
}

/** After a zoom the offscreen sizes differ, so the last frame's textures will
 *  not be asked for again and only hold memory the new sizes need. */
const IDLE_FRAMES_BEFORE_BUDGET_EVICTION_AFTER_ZOOM = 1;

export class TexturePool {
	/** Textures available for reuse, keyed by quantized spec string. */
	private readonly available = new Map<string, GPUTexture[]>();

	/** When each available texture was released. Map order is release order,
	 *  so iteration runs least recently used first. */
	private readonly releasedAt = new Map<
		GPUTexture,
		{ key: string; stamp: UseStamp }
	>();

	private readonly clock = new IdleClock();

	/** Textures currently lent out (for bookkeeping / destroy). */
	private readonly inUse = new Set<GPUTexture>();

	/** Total bytes of all textures currently sitting in the available pool. */
	private totalPooledBytes = 0;

	/** Budget for pooled (idle) textures; re-evaluated per canvas size. */
	private budgetBytes = DEFAULT_CACHE_SHARES.texturePool;

	/** Zoom of the last frame, null before the first one. */
	private lastZoom: number | null = null;

	private budgetEvictionIdleFrames = IDLE_FRAMES_BEFORE_BUDGET_EVICTION;

	public constructor(private readonly device: GPUDevice) {}

	/** Bytes of the idle textures the pool holds now. */
	public get residentBytes(): number {
		return this.totalPooledBytes;
	}

	public getBudgetBytes(): number {
		return this.budgetBytes;
	}

	/** Update the pooled-bytes budget (eviction applies on the next resetFrame). */
	public setBudgetBytes(bytes: number): void {
		this.budgetBytes = bytes;
	}

	/**
	 * Acquire a texture matching the given spec.  Returns a pooled texture
	 * when one with matching quantized dimensions / format / sampleCount exists,
	 * otherwise allocates a new one.
	 *
	 * Width and height are rounded up to a multiple of `SIZE_QUANTUM` for the
	 * pool key, so that requests of nearby sizes share a bucket.  The actual
	 * texture is allocated at the quantized size so it can satisfy any request
	 * within the bucket.
	 *
	 * `usage` is only used for **new** allocations.  Pooled textures were
	 * created with the *union* of all usages requested so far for that spec
	 * -- callers should ensure they always request the same usage set for the
	 * same spec key.
	 */
	public acquire(
		width: number,
		height: number,
		format: GPUTextureFormat,
		sampleCount: number,
		usage: GPUTextureUsageFlags,
		label: string,
	): GPUTexture {
		// Snap dimensions to SIZE_QUANTUM so near-identical requests (e.g.
		// during zoom) share the same bucket and achieve exact-match reuse.
		const qw = Math.ceil(width / SIZE_QUANTUM) * SIZE_QUANTUM;
		const qh = Math.ceil(height / SIZE_QUANTUM) * SIZE_QUANTUM;
		const key = `${qw}x${qh}x${format}x${sampleCount}x${usage}`;
		const bucket = this.available.get(key);

		if (bucket && bucket.length > 0) {
			const tex = bucket.pop()!;
			this.releasedAt.delete(tex);
			this.totalPooledBytes -= textureBytes(
				tex.width,
				tex.height,
				tex.format,
				tex.sampleCount,
			);
			this.inUse.add(tex);
			return tex;
		}

		this.makeRoomFor(textureBytes(qw, qh, format, sampleCount));
		// Allocate at the quantized size.  All textures in the same bucket
		// share identical dimensions, so render-pass attachments (MSAA +
		// resolve target) always match.
		const tex = this.device.createTexture({
			label,
			size: { width: qw, height: qh },
			format,
			sampleCount,
			usage,
		});
		this.inUse.add(tex);
		return tex;
	}

	/**
	 * Acquire a texture at the exact requested size (no quantization).
	 * For consumers whose UV math assumes texture size == content size
	 * (backdrop region captures). `release()` keys by the texture's actual
	 * dimensions, so exact-size textures pool across frames like any other
	 * instead of being re-allocated every frame.
	 */
	public acquireExact(
		width: number,
		height: number,
		format: GPUTextureFormat,
		sampleCount: number,
		usage: GPUTextureUsageFlags,
		label: string,
	): GPUTexture {
		const key = `${width}x${height}x${format}x${sampleCount}x${usage}`;
		const bucket = this.available.get(key);
		if (bucket && bucket.length > 0) {
			const tex = bucket.pop()!;
			this.releasedAt.delete(tex);
			this.totalPooledBytes -= textureBytes(
				tex.width,
				tex.height,
				tex.format,
				tex.sampleCount,
			);
			this.inUse.add(tex);
			return tex;
		}
		this.makeRoomFor(textureBytes(width, height, format, sampleCount));
		const tex = this.device.createTexture({
			label,
			size: { width, height },
			format,
			sampleCount,
			usage,
		});
		this.inUse.add(tex);
		return tex;
	}

	/**
	 * Return a texture to the pool for reuse in future frames.
	 * Returns `true` if the texture belonged to this pool, `false` otherwise.
	 *
	 * Eviction is NOT performed here — textures released during a frame may
	 * still be referenced by in-flight command buffers. Call `resetFrame()`
	 * after queue.submit() to run budget eviction safely.
	 */
	public release(texture: GPUTexture | null | undefined): boolean {
		if (!texture) return false;
		if (!this.inUse.delete(texture)) return false; // not ours

		const { width, height, format, sampleCount, usage } = texture;
		// Textures are allocated at quantized size, so width/height are
		// already multiples of SIZE_QUANTUM. Use them directly as the key.
		const key = `${width}x${height}x${format}x${sampleCount}x${usage}`;

		let bucket = this.available.get(key);
		if (!bucket) {
			bucket = [];
			this.available.set(key, bucket);
		}
		bucket.push(texture);
		this.releasedAt.set(texture, { key, stamp: this.clock.stamp() });
		this.totalPooledBytes += textureBytes(width, height, format, sampleCount);

		return true;
	}

	/** Give a borrowed texture away for good. The caller owns it from then on. */
	public detach(texture: GPUTexture): void {
		this.inUse.delete(texture);
	}

	/** Take a detached texture back for reuse. */
	public adopt(texture: GPUTexture): void {
		this.inUse.add(texture);
		this.release(texture);
	}

	/**
	 * Start a document frame: evict the textures that expired unused, then
	 * the least recently released ones while over budget. Call before the
	 * frame encodes anything, so no evicted texture is referenced by an
	 * unsubmitted command buffer.
	 *
	 * @param zoom Zoom that the frame draws at. Omit it to keep that of the last
	 *  frame.
	 */
	public resetFrame(zoom = this.lastZoom): void {
		this.budgetEvictionIdleFrames =
			zoom !== this.lastZoom
				? IDLE_FRAMES_BEFORE_BUDGET_EVICTION_AFTER_ZOOM
				: IDLE_FRAMES_BEFORE_BUDGET_EVICTION;
		this.lastZoom = zoom;
		this.clock.tick();
		const now = performance.now();
		for (const [texture, { key, stamp }] of this.releasedAt) {
			const overBudget =
				this.totalPooledBytes > this.budgetBytes &&
				this.clock.isIdleFor(stamp, this.budgetEvictionIdleFrames);
			if (!this.clock.isExpired(stamp, now) && !overBudget) break;
			this.evict(texture, key);
		}
	}

	/** The textures that are lent out now. */
	public listInUse(): ReadonlySet<GPUTexture> {
		return new Set(this.inUse);
	}

	/**
	 * Take back every lent texture that is not in `kept`. For a frame that
	 * failed before it could release what it had acquired.
	 */
	public releaseAllExcept(kept: ReadonlySet<GPUTexture>): void {
		for (const texture of [...this.inUse]) {
			if (!kept.has(texture)) this.release(texture);
		}
	}

	/** Every texture the pool holds now, idle or lent out. */
	public snapshot(): ReadonlySet<GPUTexture> {
		return new Set([...this.releasedAt.keys(), ...this.inUse]);
	}

	/**
	 * Free the idle textures that were not in the pool when `snapshot` was
	 * taken. Call between frames only.
	 */
	public trimToSnapshot(snapshot: ReadonlySet<GPUTexture>): void {
		for (const [texture, { key }] of this.releasedAt) {
			if (!snapshot.has(texture)) this.evict(texture, key);
		}
	}

	/**
	 * Free the pooled textures that sat out the last `minIdleFrames` document
	 * frames; 0 frees every pooled texture. Call between frames only.
	 */
	public trimIdle(minIdleFrames: number): void {
		for (const [texture, { key, stamp }] of this.releasedAt) {
			if (!this.clock.isIdleFor(stamp, minIdleFrames)) break;
			this.evict(texture, key);
		}
	}

	/** Destroy all pooled textures and release GPU memory. */
	public destroy(): void {
		for (const bucket of this.available.values()) {
			for (const tex of bucket) tex.destroy();
		}
		this.available.clear();
		this.releasedAt.clear();

		for (const tex of this.inUse) tex.destroy();
		this.inUse.clear();

		this.totalPooledBytes = 0;
	}

	/**
	 * Free the least recently released textures so a new allocation of `bytes`
	 * fits the budget. During a pan every element's size changes, so a frame
	 * misses its buckets and would otherwise allocate on top of everything the
	 * earlier frames left idle.
	 */
	private makeRoomFor(bytes: number): void {
		let heldBytes = this.totalPooledBytes + bytes;
		for (const { width, height, format, sampleCount } of this.inUse) {
			heldBytes += textureBytes(width, height, format, sampleCount);
		}
		for (const [texture, { key, stamp }] of this.releasedAt) {
			if (
				heldBytes <= this.budgetBytes ||
				!this.clock.isIdleFor(stamp, this.budgetEvictionIdleFrames)
			) {
				return;
			}
			heldBytes -= textureBytes(
				texture.width,
				texture.height,
				texture.format,
				texture.sampleCount,
			);
			this.evict(texture, key);
		}
	}

	private evict(texture: GPUTexture, key: string): void {
		const bucket = this.available.get(key)!;
		bucket.splice(bucket.indexOf(texture), 1);
		if (bucket.length === 0) this.available.delete(key);
		this.releasedAt.delete(texture);
		this.totalPooledBytes -= textureBytes(
			texture.width,
			texture.height,
			texture.format,
			texture.sampleCount,
		);
		texture.destroy();
	}
}

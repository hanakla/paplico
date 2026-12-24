/** Total cache budget when the host passes none. */
export const DEFAULT_GPU_CACHE_BUDGET_BYTES = 1600 * 1024 * 1024;

/** What each cache may hold until the host sets a budget. */
export const DEFAULT_CACHE_SHARES = splitGpuCacheBudget(
	DEFAULT_GPU_CACHE_BUDGET_BYTES,
);

/** Ceiling of `texturePoolBudgetBytes`. */
export const MAX_POOL_BYTES_CEILING = 1024 * 1024 * 1024;

/** Bytes of the pages that small surfaces share. */
export const COLOR_ATLAS_BUDGET_BYTES = 160 * 1024 * 1024;

/** Bytes that the finished pictures of `ScenePlan.bakeQueue` may hold while they
 *  wait to be drawn. Past it, a picture is made just before it is drawn, and the pass that shows it stops. */
export const MAX_WAITING_BYTES = 64 * 1024 * 1024;

/** Bytes of temp textures that the filter chains may keep between frames. A zoom
 *  leaves some of a new size at every step. */
export const MAX_IDLE_TEMP_PAIR_BYTES = 256 * 1024 * 1024;

/** Bytes of the textures that filters keep for one canvas, and for the renders of
 *  one document without a canvas. What the last render asked for stays, however much it is. */
export const MAX_KEPT_FILTER_TEXTURE_BYTES = 64 * 1024 * 1024;

/**
 * Bytes of filter bakes that one frame may replace.
 *
 * Why Safari needs it: WebKit keeps a destroyed `GPUTexture` in memory until a
 * full GC collects every `GPUBindGroup` that refers to it, and the GC can only
 * be provoked in tasks between frames. Replacing hundreds of MB of filter
 * textures in one frame ends the tab before a GC runs.
 *
 * Without the Safari issue: `destroy()` frees the memory at once, so every
 * visible stale bake should be replaced in a single frame. This constant and
 * the deferred pictures of the store can then be deleted.
 */
export const PROGRESSIVE_BAKE_BYTES_PER_FRAME = 32 * 1024 * 1024;

/** Texels that lower the density of a filter bake on screen when it would hold
 *  more. A bake at its lowest density can still exceed them. Every filter runs a
 *  fullscreen pass over them. */
export const INTERACTIVE_BAKE_TEXEL_BUDGET = 16 * 1024 * 1024;

/** Texels that a kept filter bake may hold, as a multiple of the target's. */
export const KEPT_BAKE_TARGET_FACTOR = 4;

/**
 * Split one canvas's GPU cache budget among the caches that hold results or
 * idle allocations across frames. What a frame is still drawing with
 * is never evicted, but counts against the share of the texture pool.
 */
export function splitGpuCacheBudget(totalBytes: number) {
	const share = (ratio: number) => Math.floor(totalBytes * ratio);
	return {
		/** Floor of the idle offscreen textures kept for reuse. */
		texturePool: share(0.24),
		mixStrokeResults: share(0.24),
		filteredElements: share(0.16),
		residentDabs: share(0.08),
		stripPages: share(0.04),
	};
}

/**
 * Bytes the image textures may hold. Every canvas shares them, so they get
 * an amount of their own on top of the budget the canvases split.
 */
export function imageTextureBudgetBytes(totalBytes: number): number {
	return Math.floor(totalBytes * 0.5);
}

/**
 * Bytes the filtered-element cache may hold: its own share, or whatever of
 * the whole budget the other caches leave while they hold `otherCachesBytes`,
 * whichever is larger.
 */
export function filteredElementBudgetBytes(
	totalBytes: number,
	otherCachesBytes: number,
): number {
	return Math.max(
		splitGpuCacheBudget(totalBytes).filteredElements,
		totalBytes - otherCachesBytes,
	);
}

/**
 * Pool budget for a given canvas size, never below `floorBytes`. A frame's
 * transient working set (offscreen colours, glass composites, backdrop
 * captures) scales with the canvas surface; a fixed budget below that
 * working set makes resetFrame evict canvas-sized textures every frame just
 * to re-allocate them the next one.
 */
export function texturePoolBudgetBytes(
	width: number,
	height: number,
	floorBytes: number,
): number {
	const canvasBytes = width * height * 4;
	return Math.max(
		floorBytes,
		Math.min(MAX_POOL_BYTES_CEILING, canvasBytes * 16),
	);
}

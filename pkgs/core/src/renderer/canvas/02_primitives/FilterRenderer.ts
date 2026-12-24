import {
	type FilterCapabilities,
	sumExpansionMargins,
} from "../../../document/elementGeometry/filterCapabilities";
import {
	type BoundingBox,
	type Color,
	type Filter,
	isFilterEnabled,
} from "../../../schema";
import type { QuadCorners } from "../../../utils/geometry/space/quadProjection";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import { MAX_IDLE_TEMP_PAIR_BYTES } from "../00_gpu/gpuCacheBudget";
import {
	evictIdleOverBudget,
	IdleClock,
	type UseStamp,
} from "../00_gpu/IdleClock";
import type { BlitUVRect, TextureRef } from "../00_gpu/RenderSurface";
import { getBytesPerTexel } from "../00_gpu/TexturePool";
import type {
	AppearanceCache,
	AppearanceCacheEntry,
} from "../01_caches/AppearanceCache";
import type { BackdropBlurLevels } from "./BackdropSnapshot";

export interface FilterSceneInfo {
	/** Size of `sourceTexture` in texels. It equals
	 *  `Math.ceil(contentBounds * dpiScale)` when the pool padding was stripped,
	 *  and the size of the raw texture otherwise. A chain keeps the
	 *  padding, and so gets the raw size, when all of its filters declare
	 *  `cropSafe` and its caller passes a `coordinateSpace`. */
	textureSize: { width: number; height: number };
	/** Texels of `sourceTexture` per world unit. A filter scales its spatial
	 *  parameters by this value. */
	dpiScale: number;
}

/**
 * Unclipped region that anchors a spatial effect when `sourceTexture` holds
 * only a part of it. A texel lies at
 * `(texel - sourceContentOffset) / sceneInfo.dpiScale + sourceOffset`.
 */
export interface FilterCoordinateSpace {
	/** Size of the whole region in world units. */
	worldSize: { width: number; height: number };
	/** Top-left corner of the part inside the region, in world units with Y
	 *  increasing downwards. */
	sourceOffset: { x: number; y: number };
	/** The element's own bounds inside the region, in world units with Y
	 *  increasing downwards. Present on backdrop passes, where the region
	 *  reaches past the element by the filters' expansion margin. */
	elementRect?: { x: number; y: number; width: number; height: number };
}

/** What a filter needs from the renderer. A handler decides it per filter,
 *  because it can depend on the parameters. */
export interface FilterRenderRequirements {
	/** `sourceTexture` has to hold what lies behind the element. */
	needsBackdrop: boolean;
	/** On a backdrop pass the filter reads `maskTexture`, so the shape of the
	 *  element is drawn before the chain runs. */
	needsMask: boolean;
	/** The filter reads `sourceTexture`. False for a filter that builds its
	 *  output from the element's geometry. */
	needsSourceTexture: boolean;
	/** The input of the chain is copied before its first pass, for
	 *  `sourceGraphicTexture`. */
	needsSourceGraphic: boolean;
	/**
	 * The output at a point depends only on the input within
	 * `getBackdropFootprint` of it, and every position the filter reads goes
	 * through `coordinateSpace`. Only then may the renderer bake just the part
	 * of the element that the view needs. A filter that places anything by the
	 * texture's UVs, centre, size, or edges must leave this false, or its output
	 * moves while the view pans and zooms.
	 *
	 * A chain whose filters all declare it, and whose caller passes a
	 * `coordinateSpace`, also runs on the pool texture without stripping its
	 * padding.
	 */
	cropSafe: boolean;
}

/** Everything one filter pass reads and writes. */
export interface Filter2DPassBindings {
	device: GPUDevice;
	sourceTexture: GPUTexture;
	targetTexture: GPUTexture;
	commandEncoder: GPUCommandEncoder;
	profiler?: GPUTimingProfiler | null;
	timingLabel?: string;
	sceneInfo: FilterSceneInfo;
	/** The document's appearance cache, bound to the element being filtered. A
	 *  handler reaches only the entries of that element. */
	appearanceCache?: {
		get(appearanceUid: string): AppearanceCacheEntry | undefined;
		set(appearanceUid: string, entry: AppearanceCacheEntry): void;
		/** Drop the entries of per-instance appearances beyond `liveCount`. */
		pruneInstances(baseUid: string, liveCount: number): void;
	};
	/**
	 * Exact world size that UV [0,1] maps to. Unlike
	 * `textureSize / dpiScale` it does not inherit the rounding of the texture
	 * size. A chain that keeps the pool padding gets the size of the whole
	 * texture here; the size of the element is `coordinateSpace.worldSize`.
	 */
	sourceWorldSize?: { width: number; height: number };
	/**
	 * Texel position of the content's top-left corner inside `sourceTexture`.
	 * It has a fraction, because content is centred in its texture while the
	 * padding is stripped at whole texels.
	 */
	sourceContentOffset?: { x: number; y: number };
	coordinateSpace?: FilterCoordinateSpace;
	/** Blur levels of the backdrop that bracket `sigma` texels, or null when
	 *  there are none and the filter has to blur on its own. Present on backdrop
	 *  passes only. */
	backdropBlur?: (sigma: number) => BackdropBlurLevels | null;
	/** The chain's input as it was before the first pass. Present when a handler
	 *  in the chain declares `needsSourceGraphic`. */
	sourceGraphicTexture?: GPUTexture;
	/** The element's shape on the texels of `sourceTexture`, alpha = coverage.
	 *  Present on backdrop passes only. */
	maskTexture?: GPUTexture;
}

/** The silhouette that an underlay filter draws from. */
export interface FilterCoverage {
	/** The alpha channel holds the coverage. */
	texture: GPUTexture;
	/** Part of `texture` in use. */
	uvRect: BlitUVRect;
	/** World corners that `uvRect` maps onto, clockwise from the top left. */
	quad: QuadCorners;
}

/**
 * Everything a filter reads when it builds its output from the silhouette of
 * an element alone. The result is cached across frames, so no field may depend
 * on the position of the view or on what lies behind the element. `rasterScale`
 * can follow the zoom, and is a part of the cache hash.
 */
export interface FilterUnderlayPassBindings {
	device: GPUDevice;
	commandEncoder: GPUCommandEncoder;
	coverage: FilterCoverage;
	/** Texels per world unit to draw the underlay at. */
	rasterScale: number;
	/** Appearance cache bound to the element. An entry owns its texture. Without
	 *  the cache the returned texture belongs to the caller. */
	appearanceCache?: {
		get(appearanceUid: string): AppearanceCacheEntry | undefined;
		set(appearanceUid: string, entry: AppearanceCacheEntry): void;
	};
	/** Identifies the content of `coverage`, for the handler's cache hash. */
	coverageHash: string;
	profiler?: GPUTimingProfiler | null;
	timingLabel?: string;
}

/** What a filter adds beneath the element, at its own world bounds. */
export interface FilterUnderlay {
	texture: TextureRef;
	bounds: BoundingBox;
	uvRect: BlitUVRect;
}

/**
 * Implementation of one filter processor. It deforms geometry before
 * rasterization, processes the rasterized texture, or does neither, as for the
 * appearances that the renderer draws itself.
 */
export interface Filter2DHandler extends FilterCapabilities {
	initialize(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<void>;

	/** Scale the filter's spatial fields when its element is resized. */
	onScaleFilter(params: Filter, scale: [number, number]): Filter;

	/** World margin that the filter's output needs around the element. */
	getExpansionMargin(
		filter: Filter,
		bounds?: { width: number; height: number },
	): number;

	destroy?(): void;

	/** Called before the first pass of a render. */
	startFrame?(): void;

	/** Called after the last pass of a render. Hand every texture of that render
	 *  to `release`. */
	releaseFrame?(release: (texture: GPUTexture) => void): void;

	/** Destroy the textures that earlier renders retired. Called after submit. */
	flushPendingDestroy?(): void;

	/** Destroy the intermediates kept for reuse. Called after submit. */
	trimUnusedTextures?(): void;

	getRenderConfigure?(filter: Filter): Partial<FilterRenderRequirements>;

	/** Backdrop blur, in capture texels, that the filter wants prepared. */
	getBackdropBlurSigma?(filter: Filter, rasterScale: number): number;

	/** Texels per world unit past which the output cannot show more detail.
	 *  `Number.POSITIVE_INFINITY` when it keeps the detail of the input. */
	getDetailDensity(filter: Filter): number;

	/** World distance that the read behind one output pixel reaches. A filter
	 *  that declares `cropSafe` must count every sampling offset. */
	getBackdropFootprint(
		filter: Filter,
		bounds: { width: number; height: number },
	): number;

	collectReferencedDefIds?(filter: Filter): string[];

	/** Draw the filtered `sourceTexture` into `targetTexture`. */
	postProcess?(bindings: Filter2DPassBindings, filter: Filter): void;

	/** Build what the filter adds beneath the element from its silhouette alone,
	 *  or null when it cannot. A handler without this needs real colors. */
	postProcessUnderlay?(
		bindings: FilterUnderlayPassBindings,
		filter: Filter,
	): FilterUnderlay | null;

	/** Interpolate the parameters of two blend keys. */
	onInterpolate?(paramsA: unknown, paramsB: unknown, t: number): unknown;

	/** Return the parameters with every color passed through `adjustColor`. */
	onAdjustColor?(
		params: unknown,
		adjustColor: (color: Color) => Color,
	): unknown;
}

/** Deforms the path before rasterization (zigzag, path-offset, …). */
type GeometryFilterHandler = Filter2DHandler &
	(
		| { preProcess: NonNullable<Filter2DHandler["preProcess"]> }
		| {
				preProcessAppearance: NonNullable<
					Filter2DHandler["preProcessAppearance"]
				>;
		  }
	) & { postProcess?: never };

/** Post-processes the rasterized texture (blur, drop-shadow, …). */
type RasterFilterHandler = Filter2DHandler & {
	preProcess?: never;
	preProcessAppearance?: never;
	postProcess: NonNullable<Filter2DHandler["postProcess"]>;
};

/** Neither — the appearance processors (fill / stroke / content). */
type PassiveFilterHandler = Filter2DHandler & {
	preProcess?: never;
	preProcessAppearance?: never;
	postProcess?: never;
};

/**
 * What a handler can do. None both deforms geometry and post-processes: the two
 * run in different stages, and every consumer classifies a handler by the first
 * capability that it finds.
 */
export type RegisterableFilterHandler =
	| GeometryFilterHandler
	| RasterFilterHandler
	| PassiveFilterHandler;

/** What a filter chain is told of its input besides the texture. */
export interface FilterChainOptions {
	/** Texels per world unit of the texture. */
	readonly dpiScale: number;
	/**
	 * World size of the content. The texture around it is pool padding, which
	 * is stripped unless all filters can run over it. `texelOffset` is the texel where the content
	 * starts; without it the content is centred. Leave this out when the content
	 * fills the texture.
	 */
	readonly contentBounds?: {
		readonly width: number;
		readonly height: number;
		readonly texelOffset?: { readonly x: number; readonly y: number };
	};
	readonly coordinateSpace?: FilterCoordinateSpace;
	/** Shape of the element, for a chain that runs on a backdrop. */
	readonly maskTexture?: GPUTexture;
	readonly backdropBlur?: Filter2DPassBindings["backdropBlur"];
	readonly appearanceScope?: {
		readonly elementId: string;
		readonly cache: AppearanceCache;
	};
	readonly profiler?: GPUTimingProfiler | null;
	readonly timingLabel?: string;
}

/** Textures of one size that a chain alternates between. */
interface TempPair {
	readonly t1: GPUTexture;
	/** Second side, for a chain that cannot write back into its source. */
	t2?: GPUTexture;
	/** Copy of the chain's input. */
	src?: GPUTexture;
	lastUsed: UseStamp;
}

const DEFAULT_RENDER_REQUIREMENTS: FilterRenderRequirements = {
	needsBackdrop: false,
	needsMask: false,
	needsSourceTexture: true,
	needsSourceGraphic: false,
	cropSafe: false,
};

/** Number of sizes past which the oldest one that the frame does not use is
 *  dropped. Chains cropped to the view need a few dozen sizes in one frame of a
 *  pan. */
const MAX_TEMP_PAIRS = 48;

/** Keeps rounding error from moving a whole texel offset to the texel before. */
const TEXEL_EPSILON = 1e-6;

/** Processors whose missing handler is no mistake: the renderer draws them. */
const PAINT_PROCESSORS: ReadonlySet<string> = new Set([
	"fill",
	"stroke",
	"content",
]);

/**
 * Registry of filter handlers, and runner of 2D filter chains.
 *
 * It keeps the intermediate textures across renders, because chains of
 * different sizes alternate within a frame and creating a pair on every switch
 * saturates the GPU process with allocations.
 */
export class FilterRenderer {
	private readonly handlers = new Map<string, Filter2DHandler>();
	/** Intermediate textures by size and format. */
	private readonly tempPairs = new Map<string, TempPair>();
	/** Pairs evicted while commands were recorded. */
	private readonly retiredPairs: TempPair[] = [];
	private readonly clock = new IdleClock();

	public constructor(private readonly device: GPUDevice) {}

	/** Register the handler of a processor. The handler stays with its creator,
	 *  which also destroys it. */
	public registerHandler(processor: string, handler: Filter2DHandler): void {
		this.handlers.set(processor, handler);
	}

	public getHandler(processor: string): Filter2DHandler | undefined {
		return this.handlers.get(processor);
	}

	public getHandlers(): ReadonlyMap<string, Filter2DHandler> {
		return this.handlers;
	}

	/** Whether `Appearance.applyToBackdrop` changes anything for this filter. */
	public canApplyToBackdrop(filter: Filter): boolean {
		const handler = this.handlers.get(filter.processor);
		if (!handler?.postProcess) return false;
		if (handler.replacesElementRender?.(filter)) return false;
		return !resolveRenderConfigure(handler, {
			...filter,
			applyToBackdrop: false,
		}).needsBackdrop;
	}

	public scaleFilter(filter: Filter, scaleX: number, scaleY: number): Filter {
		return (
			this.handlers
				.get(filter.processor)
				?.onScaleFilter(filter, [scaleX, scaleY]) ?? filter
		);
	}

	/** Largest world margin that one of the enabled `filters` needs. */
	public calculateExpansion(
		filters: readonly Filter[],
		bounds?: { width: number; height: number },
	): number {
		return sumExpansionMargins(filters, "raster", this, bounds);
	}

	/** Start a render: free the pairs that went unused for long, and reset the
	 *  handlers. Call before the first pass is recorded. */
	public beginFrame(): void {
		this.clock.tick();
		const now = performance.now();
		this.destroyPairs(([, pair]) => this.clock.isExpired(pair.lastUsed, now));
		evictIdleOverBudget(
			this.tempPairs,
			MAX_IDLE_TEMP_PAIR_BYTES,
			this.clock.frame,
			{
				bytesOf: computeTempPairBytes,
				lastUsedFrameOf: (pair) => pair.lastUsed.frame,
				destroy: destroyTempPair,
			},
		);
		for (const handler of this.handlers.values()) handler.startFrame?.();
	}

	/** End a render: hand the textures that the handlers leased to `release`. */
	public endFrame(release: (texture: GPUTexture) => void): void {
		for (const handler of this.handlers.values()) {
			handler.releaseFrame?.(release);
		}
	}

	/** Destroy what the last render retired. Call right after submit. */
	public flushPendingDestroy(): void {
		for (const pair of this.retiredPairs) destroyTempPair(pair);
		this.retiredPairs.length = 0;
		for (const handler of this.handlers.values()) {
			handler.flushPendingDestroy?.();
		}
	}

	/** Destroy the pairs that sat out the last `minIdleFrames` renders. 0 destroys
	 *  them all. Call between renders only. */
	public trimIdle(minIdleFrames: number): void {
		this.destroyPairs(([, pair]) =>
			this.clock.isIdleFor(pair.lastUsed, minIdleFrames),
		);
	}

	/** Keys of the pairs held now, for `releaseIsolatedRenderTextures`. */
	public getTempPairKeys(): Set<string> {
		return new Set(this.tempPairs.keys());
	}

	/**
	 * Destroy what an export left behind: the pairs that are not in `keep`, and
	 * the idle intermediates of every handler. An export's pairs run to hundreds
	 * of megabytes, and nothing asks for their sizes again. Call after submit.
	 */
	public releaseIsolatedRenderTextures(keep: ReadonlySet<string>): void {
		this.destroyPairs(([key]) => !keep.has(key));
		for (const handler of this.handlers.values()) {
			handler.trimUnusedTextures?.();
		}
	}

	/**
	 * Run the 2D filters of `filters` in order over `texture`, which holds the
	 * result once the commands ran. Its former content is overwritten, so
	 * `texture` must not be shared, and it needs `TEXTURE_BINDING`,
	 * `RENDER_ATTACHMENT`, `COPY_SRC`, and `COPY_DST` usage.
	 *
	 * Disabled filters, geometry filters, and filters that replace the element's
	 * render are left out.
	 */
	public applyFilters(
		encoder: GPUCommandEncoder,
		texture: GPUTexture,
		filters: readonly Filter[],
		options: FilterChainOptions,
	): void {
		const passes = this.collectPasses(filters);
		if (passes.length === 0) return;

		const { dpiScale, contentBounds, maskTexture, backdropBlur } = options;
		const { width: textureWidth, height: textureHeight, format } = texture;

		// A chain of crop-safe filters reads only near each pixel, so transparent
		// padding cannot reach the content. It runs on the texture as it is, and
		// its intermediates share the sizes of the pool.
		const keepsPadding =
			!contentBounds ||
			(options.coordinateSpace !== undefined &&
				passes.every(
					({ filter, handler }) =>
						resolveRenderConfigure(handler, filter).cropSafe,
				));
		const width = keepsPadding
			? textureWidth
			: Math.ceil(contentBounds.width * dpiScale);
		const height = keepsPadding
			? textureHeight
			: Math.ceil(contentBounds.height * dpiScale);
		const isPadded = width !== textureWidth || height !== textureHeight;

		const contentOffset = contentBounds
			? (contentBounds.texelOffset ?? {
					x: (textureWidth - contentBounds.width * dpiScale) / 2,
					y: (textureHeight - contentBounds.height * dpiScale) / 2,
				})
			: undefined;
		const stripOrigin =
			isPadded && contentOffset
				? {
						x: Math.min(
							Math.floor(contentOffset.x + TEXEL_EPSILON),
							textureWidth - width,
						),
						y: Math.min(
							Math.floor(contentOffset.y + TEXEL_EPSILON),
							textureHeight - height,
						),
					}
				: { x: 0, y: 0 };

		const pair = this.acquireTempPair(width, height, format);
		let source = texture;
		let target = pair.t1;
		if (isPadded) {
			encoder.copyTextureToTexture(
				{ texture, origin: stripOrigin },
				{ texture: pair.t1 },
				{ width, height },
			);
			source = pair.t1;
			target = this.getSecondTexture(pair);
		}

		// Handlers may write into their source, so SourceGraphic needs a copy.
		let sourceGraphicTexture: GPUTexture | undefined;
		if (
			passes.some(
				({ filter, handler }) =>
					resolveRenderConfigure(handler, filter).needsSourceGraphic,
			)
		) {
			sourceGraphicTexture = this.getSourceGraphicTexture(pair);
			encoder.copyTextureToTexture(
				{ texture: source },
				{ texture: sourceGraphicTexture },
				{ width, height },
			);
		}

		const bindings = {
			device: this.device,
			commandEncoder: encoder,
			profiler: options.profiler,
			timingLabel: options.timingLabel,
			sceneInfo: { textureSize: { width, height }, dpiScale },
			appearanceCache: createScopedAppearanceCache(options.appearanceScope),
			sourceWorldSize:
				contentBounds &&
				(keepsPadding
					? { width: textureWidth / dpiScale, height: textureHeight / dpiScale }
					: { width: contentBounds.width, height: contentBounds.height }),
			sourceContentOffset: contentOffset && {
				x: contentOffset.x - stripOrigin.x,
				y: contentOffset.y - stripOrigin.y,
			},
			coordinateSpace: options.coordinateSpace,
			backdropBlur,
			sourceGraphicTexture,
		};
		// The first pass has consumed an unpadded texture, so later passes write
		// back into it. A backdrop chain cannot: `texture` is also the sharp level
		// that `backdropBlur` hands out.
		const canReuseInput = !isPadded && !maskTexture && !backdropBlur;

		passes.forEach(({ filter, handler }, index) => {
			if (index > 0) {
				source = target;
				target =
					target !== pair.t1
						? pair.t1
						: canReuseInput
							? texture
							: this.getSecondTexture(pair);
			}
			handler.postProcess?.(
				{
					...bindings,
					sourceTexture: source,
					targetTexture: target,
					...(maskTexture &&
					resolveRenderConfigure(handler, filter).needsBackdrop
						? { maskTexture }
						: {}),
				},
				filter,
			);
		});

		if (target === texture) return;
		encoder.copyTextureToTexture(
			{ texture: target },
			{ texture, origin: stripOrigin },
			{ width, height },
		);
	}

	/** Destroy the intermediate textures and forget the handlers. */
	public destroy(): void {
		this.flushPendingDestroy();
		this.destroyPairs(() => true);
		this.handlers.clear();
	}

	private collectPasses(
		filters: readonly Filter[],
	): { filter: Filter; handler: Filter2DHandler }[] {
		return filters.flatMap((filter) => {
			if (!isFilterEnabled(filter)) return [];
			const handler = this.handlers.get(filter.processor);
			if (!handler && !PAINT_PROCESSORS.has(filter.processor)) {
				console.warn(
					`No handler registered for filter type: ${filter.processor}`,
				);
			}
			return handler?.postProcess && !handler.replacesElementRender?.(filter)
				? [{ filter, handler }]
				: [];
		});
	}

	private acquireTempPair(
		width: number,
		height: number,
		format: GPUTextureFormat,
	): TempPair {
		const key = `${width}x${height}:${format}`;
		const existing = this.tempPairs.get(key);
		if (existing) {
			existing.lastUsed = this.clock.stamp();
			return existing;
		}
		if (this.tempPairs.size >= MAX_TEMP_PAIRS) this.retireOldestPair();
		const pair: TempPair = {
			t1: this.createTempTexture(width, height, format),
			lastUsed: this.clock.stamp(),
		};
		this.tempPairs.set(key, pair);
		return pair;
	}

	/** Make room for a pair. The pairs of this render stay: it would ask for them
	 *  again moments later. */
	private retireOldestPair(): void {
		let oldest: { key: string; pair: TempPair } | null = null;
		for (const [key, pair] of this.tempPairs) {
			if (pair.lastUsed.frame === this.clock.frame) continue;
			if (!oldest || pair.lastUsed.frame < oldest.pair.lastUsed.frame) {
				oldest = { key, pair };
			}
		}
		if (!oldest) return;
		this.tempPairs.delete(oldest.key);
		this.retiredPairs.push(oldest.pair);
	}

	private getSecondTexture(pair: TempPair): GPUTexture {
		const { width, height, format } = pair.t1;
		pair.t2 ??= this.createTempTexture(width, height, format);
		return pair.t2;
	}

	private getSourceGraphicTexture(pair: TempPair): GPUTexture {
		const { width, height, format } = pair.t1;
		pair.src ??= this.device.createTexture({
			label: `Filter SourceGraphic ${width}x${height}`,
			size: { width, height },
			format,
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		return pair.src;
	}

	private createTempTexture(
		width: number,
		height: number,
		format: GPUTextureFormat,
	): GPUTexture {
		return this.device.createTexture({
			label: `Filter Temp ${width}x${height}`,
			size: { width, height },
			format,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
		});
	}

	private destroyPairs(
		shouldDestroy: (entry: readonly [string, TempPair]) => boolean,
	): void {
		for (const entry of this.tempPairs) {
			if (!shouldDestroy(entry)) continue;
			destroyTempPair(entry[1]);
			this.tempPairs.delete(entry[0]);
		}
	}
}

/** What `filter` needs from the renderer. `applyToBackdrop` sends any 2D filter
 *  to the backdrop, except one that replaces the element's render. */
export function resolveRenderConfigure(
	handler:
		| Pick<
				Filter2DHandler,
				"getRenderConfigure" | "postProcess" | "replacesElementRender"
		  >
		| undefined,
	filter: Filter,
): FilterRenderRequirements {
	const resolved = {
		...DEFAULT_RENDER_REQUIREMENTS,
		...handler?.getRenderConfigure?.(filter),
	};
	if (
		filter.applyToBackdrop &&
		handler?.postProcess &&
		!handler.replacesElementRender?.(filter)
	) {
		resolved.needsBackdrop = true;
	}
	return resolved;
}

/**
 * World distance that the output of `filters` reads its input from, or null
 * when one of them forbids baking only a part of the element. `bounds` is the
 * element's whole bake.
 */
export function croppedBakeReach(
	filterRenderer: Pick<FilterRenderer, "getHandler">,
	filters: readonly Filter[],
	bounds: { width: number; height: number },
): number | null {
	let reach = 0;
	for (const filter of filters) {
		const handler = filterRenderer.getHandler(filter.processor);
		if (!handler || !resolveRenderConfigure(handler, filter).cropSafe) {
			return null;
		}
		reach += handler.getBackdropFootprint(filter, bounds);
	}
	return reach;
}

/** Bind the cache to one element, so a handler can address only its own
 *  appearances. */
function createScopedAppearanceCache(
	scope: FilterChainOptions["appearanceScope"],
): Filter2DPassBindings["appearanceCache"] {
	if (!scope) return undefined;
	const { elementId, cache } = scope;
	return {
		get: (appearanceUid) => cache.get(elementId, appearanceUid),
		set: (appearanceUid, entry) => cache.set(elementId, appearanceUid, entry),
		pruneInstances: (baseUid, liveCount) =>
			cache.pruneInstances(elementId, baseUid, liveCount),
	};
}

function computeTempPairBytes(pair: TempPair): number {
	return [pair.t1, pair.t2, pair.src].reduce(
		(bytes, texture) =>
			texture
				? bytes +
					texture.width * texture.height * getBytesPerTexel(texture.format)
				: bytes,
		0,
	);
}

function destroyTempPair(pair: TempPair): void {
	pair.t1.destroy();
	pair.t2?.destroy();
	pair.src?.destroy();
}

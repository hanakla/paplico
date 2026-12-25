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
import type { BufferArena } from "../00_gpu/BufferArena";
import { MAX_IDLE_TEMP_PAIR_BYTES } from "../00_gpu/gpuCacheBudget";
import {
	evictIdleOverBudget,
	IdleClock,
	type UseStamp,
} from "../00_gpu/IdleClock";
import type { BlitUVRect, TextureRef } from "../00_gpu/RenderSurface";
import { getBytesPerTexel, type TexturePool } from "../00_gpu/TexturePool";
import type { AppearanceCacheEntry } from "../01_caches/AppearanceCache";
import { scopedKey } from "../01_caches/cacheKeys";
import type { FilterTextures } from "../01_caches/filterTextures";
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
	/** The picture depends on the number of texels, so the filter runs at the
	 *  raster scale of the document whatever the view shows, as long as the
	 *  element is not too large for that. */
	usesDocumentResolution: boolean;
}

export interface FilterRegistry {
	getHandler(processor: string): Filter2DHandler | undefined;
}

/** What one run of a filter keeps. */
export interface KeptTextureScope {
	readonly textures: FilterTextures;
	/** Start of the keys of the run. */
	readonly owner: string;
}

/** Where a filter puts the work that it does after a render. */
export interface DeferredTaskQueue {
	/** `run` starts once the commands were submitted, and resolves to whether the
	 *  image changed. `discard` is called instead when they never were. */
	readonly enqueue: (run: () => Promise<boolean>, discard: () => void) => void;
	/** Call when a filter shows a result that can arrive after the render. */
	readonly noteDispatch: () => void;
}

/** Everything one filter pass reads and writes. */
export interface Filter2DPassBindings {
	device: GPUDevice;
	sourceTexture: GPUTexture;
	targetTexture: GPUTexture;
	commandEncoder: GPUCommandEncoder;
	/** Holds the uniforms of the passes until the commands were submitted. */
	bufferArena: BufferArena;
	/** Lends the textures that a pass needs only while it is recorded. */
	texturePool: TexturePool;
	profiler?: GPUTimingProfiler | null;
	timingLabel?: string;
	sceneInfo: FilterSceneInfo;
	/** Where the filter keeps results for later renders. Without it, it makes
	 *  them in every render. */
	keptTextures?: KeptTextureScope;
	/** Identifies the pixels of `sourceTexture`. Null while they cannot be told
	 *  apart from others. */
	getSourceKey?: () => string | null;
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
	/** Texels of the content without the padding of `sourceTexture`. */
	sourceContentSize?: { width: number; height: number };
	coordinateSpace?: FilterCoordinateSpace;
	/** Takes what the filter runs after this render. */
	deferredTasks?: DeferredTaskQueue;
	/** Finds the filters that a filter runs as a part of itself. */
	filterRegistry?: FilterRegistry;
	/** Textures that such a filter reads by name. */
	namedInputs?: ReadonlyMap<string, GPUTexture>;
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
	/** Holds the uniforms of the passes until the commands were submitted. */
	bufferArena: BufferArena;
	/** Lends the textures that a pass needs only while it is recorded. */
	texturePool: TexturePool;
	coverage: FilterCoverage;
	/** Texels per world unit to draw the underlay at. */
	rasterScale: number;
	/** Appearance cache bound to the element. An entry owns its texture. Without
	 *  the cache the texture comes from the pool, and its owner releases it. */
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
	/** Version of the parameters that the filter works with. Default 1. */
	readonly paramsVersion?: number;

	initialize(device: GPUDevice, canvasFormat: GPUTextureFormat): Promise<void>;

	/** Scale the filter's spatial fields when its element is resized. */
	onScaleFilter(params: Filter, scale: [number, number]): Filter;

	/** World margin that the filter's output needs around the element. */
	getExpansionMargin(
		filter: Filter,
		bounds?: { width: number; height: number },
	): number;

	destroy?(): void;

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

	/** `from` with the parameters mixed with those of the same filter `to`. */
	onInterpolate?(from: Filter, to: Filter, t: number): Filter;

	/** The filter with every color passed through `adjustColor`. */
	onAdjustColor?(filter: Filter, adjustColor: (color: Color) => Color): Filter;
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
	/** Where the filters keep results for the element. */
	readonly keptFor?: {
		readonly elementId: string;
		readonly textures: FilterTextures;
	};
	/** Identifies the input of the chain, for filters that keep what they make of
	 *  it. Null while it cannot be told apart from another one. */
	readonly getSourceKey?: () => string | null;
	/** Shape of the element, for a chain that runs on a backdrop. */
	readonly maskTexture?: GPUTexture;
	readonly backdropBlur?: Filter2DPassBindings["backdropBlur"];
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
	usesDocumentResolution: false,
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

	/** Tasks that start once the commands of this render are submitted. */
	private readonly deferredRuns: {
		filterUid: string;
		run: () => Promise<boolean>;
		discard: () => void;
	}[] = [];
	private readonly pendingResults = new Set<Promise<boolean>>();
	/** How often the image of a filter changed without an edit. */
	private readonly resultRevisions = new Map<string, number>();

	public constructor(
		private readonly device: GPUDevice,
		/** Called when a deferred result changed an image, so that canvases draw
		 *  again. */
		private readonly onResultArrived: () => void = () => {},
	) {}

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

	/** Number that grows when a deferred result changes the image of a filter. A
	 *  cached picture of the filter is outdated when it does. */
	public getResultRevision(filterUid: string): number {
		return this.resultRevisions.get(filterUid) ?? 0;
	}

	public get hasPendingResults(): boolean {
		return this.pendingResults.size > 0;
	}

	/** Wait for the deferred results of the renders so far. Returns whether one
	 *  changed an image, which another render then has to draw. */
	public async settleDeferredResults(): Promise<boolean> {
		const results = await Promise.all(this.pendingResults);
		return results.includes(true);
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

	/** Start a render: free the pairs that went unused for long, and idle ones past
	 *  `MAX_IDLE_TEMP_PAIR_BYTES`. Call before the first pass is recorded. */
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
		this.discardDeferredRuns();
	}

	/** Destroy what the last render retired, and start the runs that read its
	 *  results. Call right after submit. */
	public afterSubmit(): void {
		this.destroyRetiredPairs();
		for (const { filterUid, run } of this.deferredRuns.splice(0)) {
			const result = run().then((hasChanged) => {
				this.pendingResults.delete(result);
				if (!hasChanged) return false;
				this.resultRevisions.set(
					filterUid,
					this.getResultRevision(filterUid) + 1,
				);
				this.onResultArrived();
				return true;
			});
			this.pendingResults.add(result);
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
	 * Destroy the pairs that an export left behind, which are not in `keep`. They
	 * run to hundreds of megabytes, and nothing asks for their sizes again. Call
	 * after submit.
	 */
	public releaseIsolatedRenderTextures(keep: ReadonlySet<string>): void {
		this.destroyPairs(([key]) => !keep.has(key));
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
		bufferArena: BufferArena,
		texturePool: TexturePool,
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
			bufferArena,
			texturePool,
			profiler: options.profiler,
			timingLabel: options.timingLabel,
			sceneInfo: { textureSize: { width, height }, dpiScale },
			sourceWorldSize:
				contentBounds &&
				(keepsPadding
					? { width: textureWidth / dpiScale, height: textureHeight / dpiScale }
					: { width: contentBounds.width, height: contentBounds.height }),
			sourceContentOffset: contentOffset && {
				x: contentOffset.x - stripOrigin.x,
				y: contentOffset.y - stripOrigin.y,
			},
			sourceContentSize: contentBounds && {
				width: contentBounds.width * dpiScale,
				height: contentBounds.height * dpiScale,
			},
			coordinateSpace: options.coordinateSpace,
			backdropBlur,
			filterRegistry: this,
			sourceGraphicTexture,
		};
		// The first pass has consumed an unpadded texture, so later passes write
		// back into it. A backdrop chain cannot: `texture` is also the sharp level
		// that `backdropBlur` hands out.
		const canReuseInput = !isPadded && !maskTexture && !backdropBlur;
		const { keptFor } = options;
		let hasDeferredResult = false;
		let chainSourceKey: string | null | undefined;

		passes.forEach(({ filter, handler }, index) => {
			const isInputDeferred = hasDeferredResult;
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
					getSourceKey: () => {
						if (isInputDeferred) return null;
						chainSourceKey ??= options.getSourceKey?.() ?? null;
						return (
							chainSourceKey &&
							JSON.stringify([
								chainSourceKey,
								passes.slice(0, index).map((pass) => pass.filter),
							])
						);
					},
					keptTextures: keptFor && {
						textures: keptFor.textures,
						owner: scopedKey(
							keptFor.elementId,
							"filter",
							filter.processor,
							filter.uid,
						),
					},
					deferredTasks: {
						enqueue: (run, discard) => {
							this.deferredRuns.push({ filterUid: filter.uid, run, discard });
						},
						noteDispatch: () => {
							hasDeferredResult = true;
						},
					},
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
		this.discardDeferredRuns();
		this.destroyRetiredPairs();
		this.destroyPairs(() => true);
		this.handlers.clear();
	}

	private destroyRetiredPairs(): void {
		for (const pair of this.retiredPairs) destroyTempPair(pair);
		this.retiredPairs.length = 0;
	}

	/** Give up the runs of a render that never submitted the copies they read. */
	private discardDeferredRuns(): void {
		for (const { discard } of this.deferredRuns.splice(0)) discard();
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

import {
	readStoredBrushSize,
	resolveBrushRenderRequirements,
} from "../../../brush/access";
import { localAppearances } from "../../../document/appearancePresets";
import {
	classifyFilterHandler,
	type FilterCapabilityLookup,
	findLargestExpansionMargin,
	sumExpansionMargins,
} from "../../../document/elementGeometry/filterCapabilities";
import { geometryFilters } from "../../../document/elementGeometry/preFilters";
import {
	type AnyArtObject,
	type BlendMode,
	type BoundingBox,
	type BrushSettings,
	type Filter,
	getContainerChildIds,
	isFilterEnabled,
	isGroup,
	type StrokeAppearance,
	type StrokeColor,
	type Viewport,
	type WetEdgeConfig,
} from "../../../schema";
import {
	boundsContain,
	boundsIntersectionBox,
	brandWorldBBox,
	expandBounds,
	snapBoundsToRasterGrid,
} from "../../../utils/geometry/primitives/box";
import { quadOfBounds } from "../../../utils/geometry/space/quadProjection";
import type { BufferArena } from "../00_gpu/BufferArena";
import {
	INTERACTIVE_BAKE_TEXEL_BUDGET,
	KEPT_BAKE_TARGET_FACTOR,
} from "../00_gpu/gpuCacheBudget";
import {
	type BlitUVRect,
	type ColorRenderSurface,
	createBorrowedTextureRef,
	createFrameTextureRef,
	createRenderSurface,
	FULL_BLIT_UV_RECT,
	type RasterizedRenderSurface,
	type RenderSurface,
} from "../00_gpu/RenderSurface";
import {
	getBytesPerTexel,
	quantizeSize,
	type TexturePool,
} from "../00_gpu/TexturePool";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import {
	buildFilteredElementKey,
	buildIsolatedAppearancesKey,
	buildWashResultKey,
	computeElementPaintHash,
	type ElementPaintHashLookups,
} from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { FilteredElementCacheEntry } from "../01_caches/FilteredElementCache";
import { resolveTransientWashDomain } from "../02_primitives/brush/rasterizationDomain";
import type { FilterChainOptions } from "../02_primitives/FilterRenderer";
import {
	croppedBakeReach,
	type Filter2DHandler,
	type FilterRenderer,
	resolveRenderConfigure,
} from "../02_primitives/FilterRenderer";
import type { BakeTarget } from "./ongoingSceneRender";

type FilterHandlerLookup = Pick<FilterRenderer, "getHandler">;

/** One fill, stroke, or content entry that is drawn on its own. */
export interface IsolatedAppearance {
	/** The element with this appearance alone. */
	readonly element: AnyArtObject;
	/** 2D filters of the appearance, for `applyFiltersToSurface`. */
	readonly postFilters: readonly Filter[];
	/** Opacity to composite the drawn appearance with. */
	readonly opacity: number;
	readonly blendMode: BlendMode;
	/** Watercolor rim, for `WetEdgePass` after the filters. */
	readonly wetEdge: { config: WetEdgeConfig; brushSize: number } | null;
	/** Present when the wet simulation draws the stroke instead of `element`. */
	readonly wetStroke: {
		settings: BrushSettings;
		strokeColor: StrokeColor;
	} | null;
	/** Whether the stroke collects its flow here and takes its opacity once. */
	readonly isWash: boolean;
}

/** One step of drawing a filtered element. Each step reads the picture that the
 *  step before it made. */
export type FilterRun =
	/** Draw the element the plain way. */
	| { readonly kind: "draw" }
	/** Draw the appearances one by one and composite them in order. */
	| {
			readonly kind: "isolated-appearances";
			readonly appearances: readonly IsolatedAppearance[];
	  }
	/** Run 2D filters over the picture. After `solids`, only over its last one. */
	| { readonly kind: "filter-chain"; readonly filters: readonly Filter[] }
	/** Render opaque 3D solids. They read no picture of the element. */
	| { readonly kind: "solids"; readonly filters: readonly Filter[] };

/** How the filters of an element are drawn. */
export type ElementFilterPlan =
	/** The filters read what lies behind the element. */
	| {
			readonly kind: "backdrop";
			readonly element: AnyArtObject;
			readonly bounds: BoundingBox;
			readonly backdropFilters: readonly Filter[];
			readonly regularFilters: readonly Filter[];
	  }
	| {
			readonly kind: "bake";
			readonly element: AnyArtObject;
			/** World bounds of the element without its filters. */
			readonly bounds: BoundingBox;
			/** `bounds` grown by what the filters need around it. */
			readonly textureBounds: BoundingBox;
			/** Region that the filters place their patterns in. */
			readonly patternBounds: BoundingBox;
			/** Empty when only `glassFilters` draw the element. */
			readonly runs: readonly FilterRun[];
			/** 3D solids that refract the backdrop. Their own route also applies the
			 *  filters after them, which `runs` leaves out. */
			readonly glassFilters: readonly Filter[];
			/** The chain yields only what goes beneath the element, which then draws
			 *  as if it had no filter. */
			readonly isUnderlay: boolean;
	  };

export type ElementBakePlan = Extract<ElementFilterPlan, { kind: "bake" }>;

/** The render that bakes are planned for. */
export interface FilterBakeView {
	/** `rasterizationDpi / 72`. */
	readonly rasterScale: number;
	/** Texels of the target per world unit. */
	readonly zoom: number;
	readonly isExport: boolean;
	/** World region that the render draws, or null when it draws everything. */
	readonly drawRegion: BoundingBox | null;
	/** World region that the whole target shows, which a kept bake has to serve.
	 *  `drawRegion` is smaller when the render redraws only a part of it. */
	readonly keptRegion: BoundingBox | null;
	readonly targetWidth: number;
	readonly targetHeight: number;
	/** Density of the texture that the bake goes into, when that is coarser than
	 *  `zoom`. `Number.POSITIVE_INFINITY` otherwise and for exports. */
	readonly targetDensityLimit: number;
	readonly maxTextureDimension: number;
	readonly format: GPUTextureFormat;
}

/** What a bake needs to be kept for later renders. */
export interface BakeCaching {
	readonly maxEntryBytes: number;
	readonly paintHashLookups: ElementPaintHashLookups;
	/** Elements that a preview draws differently from the document. A bake that
	 *  draws one of them is not kept. */
	readonly overriddenIds: ReadonlySet<string>;
}

/**
 * How long a bake should last. `keep`: for later renders, over the kept region.
 * `render-only`: for this render, over what it draws.
 */
export type BakeRetention = "keep" | "render-only";

/** World area and texel size of a bake. */
export interface BakeArea {
	readonly bounds: BoundingBox;
	/** Texels per world unit, before the texture limit lowers it. */
	readonly density: number;
	readonly width: number;
	readonly height: number;
	/** Whether the area lies on the world grid of `density`, so its content has
	 *  to start at a whole texel. */
	readonly onRasterGrid: boolean;
}

/** Where the content of a bake lies in the texture it got. */
export interface BakePlacement {
	readonly viewport: Viewport;
	readonly uvRect: BlitUVRect;
	readonly effectiveZoom: number;
}

/** Identity of a bake that later renders may reuse. */
export interface KeptBake {
	readonly hash: string;
	/** `hash` without the density, where the density follows the zoom. */
	readonly contentHash: string;
	readonly density: number;
	/** Part of the bake whose pixels match a bake of the whole element. */
	readonly validBounds: BoundingBox;
	/** What the bake has to hold for this render to use it. */
	readonly neededBounds: BoundingBox;
	readonly dependencyIds: ReadonlySet<string>;
}

/** What to draw before a filter chain can run. */
export interface FilterBakePlan {
	readonly area: BakeArea;
	/** Region to cull the drawn content against. Null draws all of it. */
	readonly contentRegion: BoundingBox | null;
	/** Whether the area leaves out a part of the element. */
	readonly isCropped: boolean;
	/** Null when the bake must not outlive the render. */
	readonly kept: KeptBake | null;
}

/** What to draw to composite the appearances of an element. */
export interface IsolatedBakePlan {
	/** Area of the texture that each appearance is drawn into. */
	readonly appearanceArea: BakeArea;
	/** Area of the texture that they are composited in. */
	readonly accumulatorArea: BakeArea;
	/** Null when the bake must not outlive the render. */
	readonly kept: KeptBake | null;
}

/** How far the zoom goes past a density bucket before bakes take the next one.
 *  A two-finger pan wobbles the zoom across a boundary that it sits on. */
const BAKE_BUCKET_ZOOM_TOLERANCE = 1.125;

/**
 * Density buckets of a live bake per doubling of the zoom.
 *
 * Safari (WebKit) & mobile VRAM invariant:
 * 1. Why Safari needs it: a zoom replaces every cached bake whose density
 *    changed, and WebKit keeps the destroyed textures resident until a full GC
 *    collects the `GPUBindGroup`s that reference them. Steps of the square root
 *    of two replace them rarely and keep each at most two times too large.
 * 2. Without the Safari issue: keep the steps. The caches key on the density
 *    and would miss on every frame of a zoom, and smaller bakes bound the live
 *    memory on 8 GB devices.
 */
const LIVE_BAKE_BUCKETS_PER_OCTAVE = 2;

/** Texels of the grid that a cropped bake is cut on. A pan inside one tile keeps
 *  the crop. */
const CROPPED_BAKE_TILE_TEXELS = 512;

/** Texels added to a chain's reach for the bilinear taps at its edge. */
const CROPPED_BAKE_PAD_TEXELS = 2;

/** Longest side of a wash accumulator, which keeps most of them small enough for
 *  the cache. */
const MAX_WASH_DIMENSION = 4_096;

const SURFACE_CONTENT = {
	role: "color",
	alphaMode: "premultiplied",
	opacityState: "intrinsic",
} as const;

/**
 * Decide how the filters of `element` are drawn, or return null when it draws
 * inline: geometry filters deform the outline while it is drawn.
 *
 * `element` already carries the geometry filters that its groups hand down.
 * `bounds` is its world box from `planBoundsOf`, without any filter margin.
 * `ignoresBackdropFilters` is set where nothing lies behind the element, as in
 * mask content and the sources of a repeat.
 */
export function planElementFilters(
	element: AnyArtObject,
	bounds: BoundingBox,
	filterRenderer: FilterHandlerLookup,
	inKnockoutGroup = false,
	ignoresBackdropFilters = false,
): ElementFilterPlan | null {
	const enabledFilters = localAppearances(element.filters).filter(
		isFilterEnabled,
	);
	if (enabledFilters.length === 0) return null;

	const getHandler = (filter: Filter) =>
		filterRenderer.getHandler(filter.processor);
	const replacesRender = (filter: Filter) =>
		getHandler(filter)?.replacesElementRender?.(filter) === true;
	const needsBackdrop = (filter: Filter) =>
		resolveRenderConfigure(getHandler(filter), filter).needsBackdrop;

	// A solid that refracts the backdrop has a route of its own.
	const isBackdropFilter = (filter: Filter) =>
		needsBackdrop(filter) && !replacesRender(filter);
	const backdropFilters = enabledFilters.filter(isBackdropFilter);
	const regularFilters = enabledFilters.filter(
		(filter) => !isBackdropFilter(filter),
	);
	if (backdropFilters.length > 0 && !ignoresBackdropFilters) {
		return {
			kind: "backdrop",
			element,
			bounds,
			backdropFilters,
			regularFilters,
		};
	}

	const isGlass = (filter: Filter) =>
		replacesRender(filter) && needsBackdrop(filter);
	const glassFilters = regularFilters.filter(isGlass);
	const firstGlassIndex = regularFilters.findIndex(isGlass);
	const postFilters = regularFilters.filter((filter, index) => {
		if (replacesRender(filter)) return !needsBackdrop(filter);
		const handler = getHandler(filter);
		if (
			firstGlassIndex >= 0 &&
			index > firstGlassIndex &&
			handler?.postProcess
		) {
			return false;
		}
		return classifyFilterHandler(handler) === "raster";
	});

	const isRenderReplaced = regularFilters.some(replacesRender);
	const paints = isRenderReplaced
		? []
		: enabledFilters.filter(
				(filter) => classifyFilterHandler(getHandler(filter)) === null,
			);
	const appearances = paints.map((appearance) =>
		isolateAppearance(element, appearance, filterRenderer),
	);
	const hasWash = !isGroup(element) && appearances.some(({ isWash }) => isWash);
	const needsIsolation =
		hasIsolatedSubFilter(element, paints, filterRenderer) ||
		(!isGroup(element) && paints.some(hasBlendingPaint));

	// A knocked out shape composites each appearance against the live target.
	const compositionMode = element.compositionMode ?? "normal";
	const isKnockedOutShape =
		(element.type === "path" || element.type === "compound-path") &&
		(compositionMode === "knockout" ||
			(compositionMode === "normal" && inKnockoutGroup));
	const isIsolated = hasWash || needsIsolation;
	if (
		postFilters.length === 0 &&
		glassFilters.length === 0 &&
		!hasWash &&
		(isKnockedOutShape || !needsIsolation)
	) {
		return null;
	}

	return {
		kind: "bake",
		element,
		bounds,
		textureBounds: expandByFilters(bounds, element, filterRenderer),
		patternBounds: computePatternBounds(
			bounds,
			element,
			regularFilters,
			isIsolated ? paints : [],
			isRenderReplaced,
			filterRenderer,
		),
		runs: buildRuns(
			postFilters,
			replacesRender,
			isRenderReplaced,
			isIsolated ? appearances : null,
		),
		glassFilters,
		isUnderlay:
			!isIsolated && drawsFilterBeneath(element, postFilters, filterRenderer),
	};
}

/**
 * Plan the picture that the filter chain of `plan` reads, or return null when
 * none of it is drawn.
 *
 * A live bake follows the zoom in steps, and never holds more texels than its
 * budget unless the raster scale asks for them. A render without a
 * draw region bakes at the raster scale. An export does as well, unless it is
 * drawn at a smaller scale than that. So does a filter whose picture depends
 * on the number of texels, which also gets the whole element.
 *
 * Pass `caching` only for a bake that later renders may read: not for an
 * element with a backdrop reader inside, and not for mask content.
 */
export function planFilterBake(
	plan: ElementBakePlan,
	view: FilterBakeView,
	filterRenderer: FilterHandlerLookup,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	caching: BakeCaching | null,
	retention: BakeRetention,
): FilterBakePlan | null {
	const { textureBounds, bounds, isUnderlay } = plan;
	const { rasterScale, zoom, isExport, drawRegion } = view;
	const filters = collectChainFilters(plan);

	const neededBounds = drawRegion
		? boundsIntersectionBox(textureBounds, drawRegion)
		: textureBounds;
	if (!neededBounds) return null;

	// A shadow blurs away detail finer than its filter can show.
	const detailDensity =
		isUnderlay && !isExport
			? (filterRenderer
					.getHandler(filters[0].processor)
					?.getDetailDensity(filters[0]) ?? Number.POSITIVE_INFINITY)
			: Number.POSITIVE_INFINITY;
	const zoomBucket = interactiveBakeDensity(rasterScale, zoom, textureBounds, {
		isExport,
	});
	const usesDocumentResolution = canKeepDocumentResolution(
		filterRenderer,
		filters,
		textureBounds,
		rasterScale,
	);
	const keptDensity = usesDocumentResolution
		? rasterScale
		: Math.min(
				isExport ? Math.min(rasterScale, zoomBucket) : zoomBucket,
				detailDensity,
			);

	if (caching && retention === "keep") {
		const keptNeededBounds =
			(view.keptRegion &&
				boundsIntersectionBox(textureBounds, view.keptRegion)) ??
			neededBounds;
		const reach = isUnderlay
			? null
			: croppedBakeReach(filterRenderer, filters, textureBounds);
		const crop =
			reach === null
				? { bake: textureBounds, valid: textureBounds }
				: cropFilterBake(textureBounds, keptNeededBounds, reach, keptDensity);
		const area = createBakeArea(
			crop.bake,
			keptDensity,
			view.maxTextureDimension,
			true,
		);
		const dependencyIds = collectDrawnElementIds(
			[plan.element.id],
			elementsMap,
		);
		if (
			!hasSharedId(dependencyIds, caching.overriddenIds) &&
			!filters.some((filter) => readsBackdrop(filter, filterRenderer)) &&
			area &&
			fitsKeptBudget(area, view, caching.maxEntryBytes)
		) {
			const keyParams = {
				textureBounds,
				postFilters: filters,
				paintHash: computeElementPaintHash(
					plan.element,
					elementsMap,
					caching.paintHashLookups,
				),
				underlay: isUnderlay,
			};
			return {
				area,
				// The content of a cropped bake is cut for what the bake covers. That
				// of a whole one may not be cut, or later renders would miss it.
				contentRegion: reach === null ? null : area.bounds,
				isCropped: !boundsContain(area.bounds, textureBounds),
				kept: {
					hash: buildFilteredElementKey(plan.element.id, {
						...keyParams,
						density: keptDensity,
					}),
					contentHash: buildFilteredElementKey(plan.element.id, keyParams),
					density: keptDensity,
					validBounds: crop.valid,
					neededBounds,
					dependencyIds,
				},
			};
		}
	}

	// The filters read the element that far past what the render draws.
	const margin = (textureBounds.width - bounds.width) / 2;
	const cutRegion = usesDocumentResolution ? null : drawRegion;
	const drawnBounds = cutRegion
		? boundsIntersectionBox(textureBounds, expandBounds(cutRegion, margin))
		: textureBounds;
	if (!drawnBounds) return null;
	const area = createBakeArea(
		drawnBounds,
		usesDocumentResolution
			? rasterScale
			: resolveRenderOnlyDensity(drawnBounds, view, keptDensity, detailDensity),
		view.maxTextureDimension,
		usesDocumentResolution || drawRegion !== null,
	);
	return (
		area && {
			area,
			contentRegion: cutRegion && area.bounds,
			isCropped: !boundsContain(area.bounds, textureBounds),
			kept: null,
		}
	);
}

/**
 * Plan the textures that the isolated appearances of `plan` are drawn into and
 * composited in, or return null when nothing of them is drawn.
 *
 * The whole element is baked at the raster scale, so the result holds nothing
 * of the view. Only the preview of a wash follows the view: it runs on every
 * frame.
 */
export function planIsolatedBake(
	plan: ElementBakePlan,
	appearances: readonly IsolatedAppearance[],
	view: FilterBakeView,
	filterRenderer: FilterHandlerLookup,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	docCaches: Pick<DocumentCaches, "washKeys">,
	isTransient: boolean,
	caching: BakeCaching | null,
): IsolatedBakePlan | null {
	const { element, textureBounds } = plan;
	const { drawRegion, maxTextureDimension } = view;
	if (drawRegion && !boundsIntersectionBox(textureBounds, drawRegion)) {
		return null;
	}

	const hasWash = appearances.some(({ isWash }) => isWash);
	const domain =
		hasWash && isTransient
			? resolveTransientWashDomain({
					textureBounds,
					viewportBounds: view.keptRegion,
					viewportPixelWidth: view.targetWidth,
					rasterScale: view.rasterScale,
					padWorld: computeWetEdgeReach(appearances),
				})
			: { bounds: textureBounds, scale: view.rasterScale };
	if (!domain) return null;

	const washKey =
		hasWash && !isTransient
			? computeWashKey(element, view.rasterScale, textureBounds, docCaches)
			: null;
	const appearanceArea = createBakeArea(
		domain.bounds,
		Math.min(domain.scale, view.targetDensityLimit),
		maxTextureDimension,
		false,
	);
	const accumulatorArea = createBakeArea(
		domain.bounds,
		domain.scale,
		washKey === null
			? maxTextureDimension
			: Math.min(maxTextureDimension, MAX_WASH_DIMENSION),
		false,
	);
	if (!appearanceArea || !accumulatorArea) return null;

	return {
		appearanceArea,
		accumulatorArea,
		kept:
			!caching || isTransient
				? null
				: hasWash
					? planKeptWash(
							element,
							washKey,
							view.rasterScale,
							textureBounds,
							accumulatorArea,
							view.format,
							elementsMap,
							caching,
						)
					: planKeptIsolatedBake(
							plan,
							appearances,
							accumulatorArea,
							view,
							filterRenderer,
							elementsMap,
							caching,
						),
	};
}

/** Size and view of the texture that the content of a bake is drawn into. */
export function createAreaTarget(
	area: BakeArea,
	contentRegion: BoundingBox | null,
): BakeTarget {
	const width = quantizeSize(area.width);
	const height = quantizeSize(area.height);
	return {
		texture: { width, height },
		viewport: computeBakePlacement(area, width, height).viewport,
		scissor: null,
		contentRegion,
	};
}

/**
 * Place the content of `area` in a pool texture of the given size, which can be
 * larger than the area. The content is centred, on whole texels when the area
 * lies on the raster grid.
 */
export function computeBakePlacement(
	area: BakeArea,
	textureWidth: number,
	textureHeight: number,
): BakePlacement {
	const { bounds, density, onRasterGrid } = area;
	const effectiveZoom = Math.min(
		textureWidth / bounds.width,
		textureHeight / bounds.height,
		density,
	);
	const usedWidth = bounds.width * effectiveZoom;
	const usedHeight = bounds.height * effectiveZoom;
	const computeMargin = (margin: number) =>
		onRasterGrid ? Math.floor(margin) : margin;
	const marginX = computeMargin((textureWidth - usedWidth) / 2);
	const marginY = computeMargin((textureHeight - usedHeight) / 2);
	return {
		viewport: {
			x: bounds.minX + (textureWidth / 2 - marginX) / effectiveZoom,
			y: bounds.maxY - (textureHeight / 2 - marginY) / effectiveZoom,
			zoom: effectiveZoom,
			rotation: 0,
		},
		uvRect:
			usedWidth >= textureWidth && usedHeight >= textureHeight
				? FULL_BLIT_UV_RECT
				: {
						minU: marginX / textureWidth,
						minV: marginY / textureHeight,
						maxU: (marginX + usedWidth) / textureWidth,
						maxV: (marginY + usedHeight) / textureHeight,
					},
		effectiveZoom,
	};
}

/** The kept bake of the element if it still shows what `kept` describes. */
export function findReusableBake(
	canvasTargetCaches: CanvasTargetCaches,
	elementId: string,
	kept: KeptBake,
): ColorRenderSurface | null {
	const entry = canvasTargetCaches.getFilteredElement(elementId);
	return entry?.hash === kept.hash ? createKeptSurface(entry, kept) : null;
}

/** The kept bake of the same content at another density than `kept` has. */
export function findStaleBake(
	canvasTargetCaches: CanvasTargetCaches,
	elementId: string,
	kept: KeptBake,
): ColorRenderSurface | null {
	const entry = canvasTargetCaches.getFilteredElement(elementId);
	return entry?.contentHash === kept.contentHash
		? createKeptSurface(entry, kept)
		: null;
}

/** Copy a finished bake into a texture of its own and stage it for later
 *  renders. The caller keeps `surface`. */
export function stageKeptBake(
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	canvasTargetCaches: CanvasTargetCaches,
	elementId: string,
	kept: KeptBake,
	surface: RenderSurface,
): void {
	const { texture } = surface.texture;
	const { width, height, format } = texture;
	const copy = device.createTexture({
		label: "Kept Filter Bake",
		size: { width, height },
		format,
		usage:
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_DST |
			GPUTextureUsage.COPY_SRC,
	});
	encoder.copyTextureToTexture(
		{ texture },
		{ texture: copy },
		{ width, height },
	);
	canvasTargetCaches.stageFilteredElement(elementId, {
		hash: kept.hash,
		contentHash: kept.contentHash,
		density: kept.density,
		texture: copy,
		bounds: brandWorldBBox(surface.placement.bounds),
		validBounds: kept.validBounds,
		uvRect: surface.placement.uvRect,
		byteSize: width * height * getBytesPerTexel(format),
		dependencyIds: kept.dependencyIds,
	});
}

/**
 * Run the 2D filters of `filters` over a drawn surface and return it with the
 * result. The texture is overwritten, so the surface must own it.
 *
 * `patternBounds` anchors the filters that place a pattern. The surface can hold
 * a part of it, or more than it.
 */
export function applyFiltersToSurface(
	filterRenderer: FilterRenderer,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	texturePool: TexturePool,
	surface: RasterizedRenderSurface,
	filters: readonly Filter[],
	patternBounds: BoundingBox,
	keptFor: FilterChainOptions["keptFor"],
	getSourceKey: FilterChainOptions["getSourceKey"],
): RasterizedRenderSurface {
	const { texture } = surface.texture;
	const { bounds, uvRect } = surface.placement;
	filterRenderer.applyFilters(
		encoder,
		bufferArena,
		texturePool,
		texture,
		filters,
		{
			keptFor,
			getSourceKey,
			dpiScale: surface.effectiveZoom,
			contentBounds: {
				width: bounds.width,
				height: bounds.height,
				texelOffset: {
					x: uvRect.minU * texture.width,
					y: uvRect.minV * texture.height,
				},
			},
			coordinateSpace: {
				worldSize: {
					width: patternBounds.width,
					height: patternBounds.height,
				},
				sourceOffset: {
					x: bounds.minX - patternBounds.minX,
					y: patternBounds.maxY - bounds.maxY,
				},
			},
		},
	);
	return surface;
}

/**
 * Run the 2D filters that follow a 3D solid over a copy of its picture, in which
 * the solid left the margins of all of them. The caller keeps `solid`, whose
 * texture can belong to a cache.
 */
export function bakeFilteredSolid(
	filterRenderer: FilterRenderer,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	texturePool: TexturePool,
	solid: RenderSurface,
	filters: readonly Filter[],
	rasterScale: number,
	keptFor: FilterChainOptions["keptFor"],
): ColorRenderSurface {
	const source = solid.texture.texture;
	const { width, height, format } = source;
	const { minU, minV, maxU, maxV } = solid.placement.uvRect;
	const marginPastPattern =
		sumExpansionMargins(filters, "raster", filterRenderer) -
		findLargestExpansionMargin(filters, filterRenderer);
	// The patterns lie in the texture that the largest margin alone would need.
	const measurePatternSide = (contentTexels: number) =>
		quantizeSize(
			Math.round(contentTexels - 2 * marginPastPattern * rasterScale),
		) / rasterScale;
	const copy = texturePool.acquireExact(
		width,
		height,
		format,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Filtered Solid",
	);
	encoder.copyTextureToTexture(
		{ texture: source },
		{ texture: copy },
		{ width, height },
	);
	filterRenderer.applyFilters(
		encoder,
		bufferArena,
		texturePool,
		copy,
		filters,
		{
			keptFor,
			dpiScale: rasterScale,
			coordinateSpace: {
				worldSize: {
					width: measurePatternSide((maxU - minU) * width),
					height: measurePatternSide((maxV - minV) * height),
				},
				sourceOffset: { x: -marginPastPattern, y: -marginPastPattern },
			},
		},
	);
	return createRenderSurface(
		createFrameTextureRef(copy, (released) => texturePool.release(released)),
		solid.placement,
		SURFACE_CONTENT,
	);
}

/**
 * Build what `filter` adds beneath an element from its drawn silhouette, or
 * return null when the filter cannot. Then run the filter over the silhouette
 * with `applyFiltersToSurface` instead, and do not keep the result.
 *
 * `coverageHash` is the content hash of the bake.
 */
export function buildFilterUnderlay(
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	texturePool: TexturePool,
	filterRenderer: FilterHandlerLookup,
	filter: Filter,
	silhouette: RasterizedRenderSurface,
	coverageHash: string,
): ColorRenderSurface | null {
	const { bounds, uvRect } = silhouette.placement;
	const underlay = filterRenderer
		.getHandler(filter.processor)
		?.postProcessUnderlay?.(
			{
				device,
				commandEncoder: encoder,
				bufferArena,
				texturePool,
				coverage: {
					texture: silhouette.texture.texture,
					uvRect,
					quad: quadOfBounds(bounds),
				},
				rasterScale: silhouette.effectiveZoom,
				coverageHash,
			},
			filter,
		);
	if (!underlay) return null;
	return createRenderSurface(
		underlay.texture,
		{ kind: "world-aabb", bounds: underlay.bounds, uvRect: underlay.uvRect },
		SURFACE_CONTENT,
	);
}

/** Whether a bake runs at `density`, apart from rounding. */
function matchesDensity(effectiveZoom: number, density: number): boolean {
	return Math.abs(effectiveZoom - density) <= density * 1e-6;
}

/**
 * Density of a bake that follows the display, in texels per world unit. An
 * export takes the power of two at or above the zoom. A live bake has
 * `LIVE_BAKE_BUCKETS_PER_OCTAVE` steps per doubling, and takes one below the
 * zoom as well when it is within `BAKE_BUCKET_ZOOM_TOLERANCE` of it.
 *
 * With `bakeBounds` the density is capped at the power of two that keeps them
 * under the texel budget, but not below `minDensity`. The cap follows the bounds
 * and not the view, so it holds still during a pan.
 */
export function interactiveBakeDensity(
	rasterScale: number,
	zoom: number,
	bakeBounds?: { width: number; height: number },
	{
		minDensity = rasterScale,
		isExport = false,
	}: { minDensity?: number; isExport?: boolean } = {},
): number {
	if (!Number.isFinite(zoom) || zoom <= 0) return rasterScale;
	const tolerance = isExport ? 1 : BAKE_BUCKET_ZOOM_TOLERANCE;
	const bucketsPerOctave = isExport ? 1 : LIVE_BAKE_BUCKETS_PER_OCTAVE;
	const bucket =
		2 **
		(Math.ceil(Math.log2(zoom / tolerance) * bucketsPerOctave) /
			bucketsPerOctave);
	if (!bakeBounds) return bucket;
	const area = Math.max(1, bakeBounds.width * bakeBounds.height);
	const budgetDensity =
		2 ** Math.floor(Math.log2(Math.sqrt(INTERACTIVE_BAKE_TEXEL_BUDGET / area)));
	return Math.min(bucket, Math.max(minDensity, budgetDensity));
}

// Helpers

/** Null when the entry does not cover what the render needs. */
function createKeptSurface(
	entry: FilteredElementCacheEntry,
	kept: KeptBake,
): ColorRenderSurface | null {
	if (!boundsContain(entry.validBounds, kept.neededBounds)) return null;
	return createRenderSurface(
		createBorrowedTextureRef(entry.texture, "appearance-cache"),
		{ kind: "world-aabb", bounds: entry.bounds, uvRect: entry.uvRect },
		SURFACE_CONTENT,
	);
}

/** The element with `appearance` alone. Geometry sub-filters move up to the
 *  element: left in both places they would deform the outline twice. */
function isolateAppearance(
	element: AnyArtObject,
	appearance: Filter,
	filterRenderer: FilterHandlerLookup,
): IsolatedAppearance {
	const selectSubFilters = (kind: "geometry" | "raster") =>
		(appearance.subFilters ?? []).filter(
			(filter) =>
				isFilterEnabled(filter) &&
				classifyFilterHandler(filterRenderer.getHandler(filter.processor)) ===
					kind,
		);
	const postFilters = selectSubFilters("raster");
	const stroke = resolveBrushStroke(appearance);
	const isWash = stroke?.requirements.requiresIsolation === true;
	const wetEdge = isWash ? stroke.requirements.wetEdge : undefined;
	return {
		element: {
			...element,
			filters: [
				...geometryFilters(element, filterRenderer),
				...selectSubFilters("geometry"),
				{
					...appearance,
					subFilters: postFilters,
					opacity: 1,
				},
			],
		} as AnyArtObject,
		postFilters,
		opacity:
			appearance.opacity * (isWash ? stroke.requirements.strokeOpacity : 1),
		blendMode: appearance.blendMode,
		wetEdge:
			stroke && wetEdge
				? { config: wetEdge, brushSize: stroke.brushSize }
				: null,
		wetStroke:
			stroke?.requirements.wetEnabled && stroke.strokeColor != null
				? { settings: stroke.settings, strokeColor: stroke.strokeColor }
				: null,
		isWash,
	};
}

function resolveBrushStroke(appearance: Filter): {
	settings: BrushSettings;
	strokeColor: StrokeColor;
	requirements: ReturnType<typeof resolveBrushRenderRequirements>;
	brushSize: number;
} | null {
	if (appearance.processor !== "stroke") return null;
	const { brushSettings, strokeColor } = (appearance as StrokeAppearance)
		.paramData.params;
	if (brushSettings == null) return null;
	return {
		settings: brushSettings,
		strokeColor,
		requirements: resolveBrushRenderRequirements(brushSettings),
		brushSize: readStoredBrushSize(brushSettings) ?? 0,
	};
}

/** Whether a sub-filter of `paints` needs the appearance in a texture. Paths,
 *  text, and groups deform a single appearance while it is drawn; the other
 *  types cannot. */
function hasIsolatedSubFilter(
	element: AnyArtObject,
	paints: readonly Filter[],
	filterRenderer: FilterHandlerLookup,
): boolean {
	const deformsInline =
		isGroup(element) || element.type === "path" || element.type === "text";
	return paints.some(({ subFilters }) =>
		subFilters?.some((filter) => {
			if (!isFilterEnabled(filter)) return false;
			const kind = classifyFilterHandler(
				filterRenderer.getHandler(filter.processor),
			);
			return kind === "raster" || (kind === "geometry" && !deformsInline);
		}),
	);
}

function hasBlendingPaint({ processor, blendMode }: Filter): boolean {
	return (
		blendMode !== "normal" &&
		(processor === "fill" || processor === "stroke" || processor === "content")
	);
}

/**
 * Grow the bounds of an element by the distance that its filters, its sub-filters
 * and its wet strokes paint past them. Some filters turn or scale the picture, so
 * that the distance depends on the size of the bounds.
 *
 * `bounds` come from `planBoundsOf`. What geometry filters did is in them already,
 * except for the ones beneath an appearance of another shape than a path or a text.
 */
export function expandByFilters(
	bounds: BoundingBox,
	element: AnyArtObject | undefined,
	lookup: Pick<FilterCapabilityLookup, "getHandler">,
): BoundingBox {
	const filters = localAppearances(element?.filters).filter(isFilterEnabled);
	let margin = sumExpansionMargins(filters, "raster", lookup, bounds);
	const holdsSubGeometry =
		element?.type === "path" ||
		element?.type === "compound-path" ||
		element?.type === "text";
	const isRenderReplaced = filters.some((filter) =>
		lookup.getHandler(filter.processor)?.replacesElementRender?.(filter),
	);
	if (!isRenderReplaced) {
		const reaches = filters.map(
			({ subFilters = [] }) =>
				(holdsSubGeometry
					? 0
					: sumExpansionMargins(subFilters, "geometry", lookup, bounds)) +
				sumExpansionMargins(subFilters, "raster", lookup, bounds),
		);
		margin +=
			Math.max(0, ...reaches) + Math.max(0, ...filters.map(computeWetReach));
	}
	return margin > 0 ? expandBounds(bounds, margin) : bounds;
}

/** `isolatedPaints` are the appearances that are drawn one by one. */
function computePatternBounds(
	bounds: BoundingBox,
	element: AnyArtObject,
	filters: readonly Filter[],
	isolatedPaints: readonly Filter[],
	isRenderReplaced: boolean,
	lookup: Pick<FilterCapabilityLookup, "getHandler">,
): BoundingBox {
	const margin = findLargestExpansionMargin(filters, lookup, bounds);
	const subFilterMargin = findLargestExpansionMargin(
		isolatedPaints.flatMap(({ subFilters = [] }) => subFilters),
		lookup,
		bounds,
	);
	if (subFilterMargin > 0) {
		return expandBounds(bounds, Math.max(margin, subFilterMargin));
	}
	const wetReach =
		isRenderReplaced || isGroup(element)
			? 0
			: Math.max(0, ...filters.map(computeWetReach));
	return expandBounds(bounds, margin + wetReach);
}

/** World distance that the pigment of a wet stroke bleeds past its path. */
function computeWetReach(filter: Filter): number {
	const stroke = resolveBrushStroke(filter);
	const wet = stroke?.requirements.wetEnabled ? stroke.settings.wet : undefined;
	return stroke && wet
		? stroke.brushSize * (0.5 + Math.max(wet.bleedRadius, 0))
		: 0;
}

/**
 * Order the steps of one element. A solid replaces everything before it, so
 * only the filters after the last solid remain.
 */
function buildRuns(
	postFilters: readonly Filter[],
	replacesRender: (filter: Filter) => boolean,
	isRenderReplaced: boolean,
	appearances: readonly IsolatedAppearance[] | null,
): FilterRun[] {
	const solids = postFilters.filter(replacesRender);
	// Glass alone: its own route draws the element.
	if (isRenderReplaced && solids.length === 0) return [];
	const chain = postFilters.slice(
		postFilters.findLastIndex(replacesRender) + 1,
	);
	const picture: FilterRun =
		solids.length > 0
			? { kind: "solids", filters: solids }
			: appearances
				? { kind: "isolated-appearances", appearances }
				: { kind: "draw" };
	return chain.length > 0
		? [picture, { kind: "filter-chain", filters: chain }]
		: [picture];
}

/**
 * Whether the only filter of a group can be drawn beneath it. Anything that
 * composites the group as one picture needs a bake of the group anyway.
 */
function drawsFilterBeneath(
	element: AnyArtObject,
	postFilters: readonly Filter[],
	filterRenderer: FilterHandlerLookup,
): boolean {
	if (!isGroup(element) || postFilters.length !== 1) return false;
	const handler: Filter2DHandler | undefined = filterRenderer.getHandler(
		postFilters[0].processor,
	);
	if (!handler?.postProcessUnderlay) return false;
	const hasMask =
		element.mask != null &&
		element.mask.enabled !== false &&
		element.mask.elementIds.length > 0;
	return (
		(element.blendMode ?? "normal") === "normal" &&
		(element.compositionMode ?? "normal") === "normal" &&
		(element.opacity ?? 1) === 1 &&
		element.clipPathId == null &&
		!hasMask
	);
}

function collectChainFilters({ runs }: ElementBakePlan): readonly Filter[] {
	return runs.flatMap((run) =>
		run.kind === "filter-chain" ? run.filters : [],
	);
}

function readsBackdrop(
	filter: Filter,
	filterRenderer: FilterHandlerLookup,
): boolean {
	return resolveRenderConfigure(
		filterRenderer.getHandler(filter.processor),
		filter,
	).needsBackdrop;
}

function resolveRenderOnlyDensity(
	drawnBounds: BoundingBox,
	view: FilterBakeView,
	keptDensity: number,
	detailDensity: number,
): number {
	if (keptDensity === detailDensity) return keptDensity;
	const { rasterScale, zoom, isExport, drawRegion, targetDensityLimit } = view;
	if (!drawRegion) return Math.min(rasterScale, targetDensityLimit);
	// The draw region bounds these texels, so a large element need not bake its
	// visible part at the raster scale.
	const bucket = interactiveBakeDensity(rasterScale, zoom, drawnBounds, {
		minDensity: 0,
		isExport,
	});
	return Math.min(
		isExport ? Math.min(rasterScale, bucket) : bucket,
		targetDensityLimit,
	);
}

/** Lay out a bake of `bounds`, or return null when it holds no texel. */
export function createBakeArea(
	bounds: BoundingBox,
	density: number,
	maxTextureDimension: number,
	onRasterGrid: boolean,
): BakeArea | null {
	const covered = onRasterGrid
		? snapBoundsToRasterGrid(bounds, density)
		: bounds;
	const width = Math.min(
		Math.ceil(covered.width * density),
		maxTextureDimension,
	);
	const height = Math.min(
		Math.ceil(covered.height * density),
		maxTextureDimension,
	);
	if (width <= 0 || height <= 0) return null;
	return { bounds: covered, density, width, height, onRasterGrid };
}

/**
 * The part of a bake that the region `needed` requires, when the output at a
 * point reads the input up to `reach` world units away. It is cut on a grid laid
 * from the top-left corner of the whole bake. `valid` is where the result
 * matches the whole bake.
 */
function cropFilterBake(
	textureBounds: BoundingBox,
	needed: BoundingBox,
	reach: number,
	density: number,
): { bake: BoundingBox; valid: BoundingBox } {
	const tile = CROPPED_BAKE_TILE_TEXELS / density;
	const read = reach + CROPPED_BAKE_PAD_TEXELS / density;
	const { minX: left, maxY: top, maxX: right, minY: bottom } = textureBounds;
	const minX = Math.max(
		left,
		left + Math.floor((needed.minX - read - left) / tile) * tile,
	);
	const maxX = Math.min(
		right,
		left + Math.ceil((needed.maxX + read - left) / tile) * tile,
	);
	const maxY = Math.min(
		top,
		top - Math.floor((top - needed.maxY - read) / tile) * tile,
	);
	const minY = Math.max(
		bottom,
		top - Math.ceil((top - needed.minY + read) / tile) * tile,
	);
	return {
		bake: createBox(minX, minY, maxX, maxY),
		valid: createBox(
			minX > left ? minX + read : minX,
			minY > bottom ? minY + read : minY,
			maxX < right ? maxX - read : maxX,
			maxY < top ? maxY - read : maxY,
		),
	};
}

/** Whether a bake of `area` can be kept: it stays in proportion to the target,
 *  the cache takes it, and no texture limit makes it coarser than planned. */
function fitsKeptBudget(
	area: BakeArea,
	{ targetWidth, targetHeight, format }: FilterBakeView,
	maxEntryBytes: number,
): boolean {
	const { width, height, density } = area;
	return (
		width * height <= targetWidth * targetHeight * KEPT_BAKE_TARGET_FACTOR &&
		countKeptBytes(area, format) <= maxEntryBytes &&
		matchesDensity(
			computeBakePlacement(area, quantizeSize(width), quantizeSize(height))
				.effectiveZoom,
			density,
		)
	);
}

/** Bytes of the texture that a bake of `area` gets. The pool rounds its sides
 *  up, and the kept copy has the size of the pool texture. */
export function countKeptBytes(
	{ width, height }: Pick<BakeArea, "width" | "height">,
	format: GPUTextureFormat,
): number {
	return quantizeSize(width) * quantizeSize(height) * getBytesPerTexel(format);
}

function planKeptIsolatedBake(
	plan: ElementBakePlan,
	appearances: readonly IsolatedAppearance[],
	area: BakeArea,
	view: FilterBakeView,
	filterRenderer: FilterHandlerLookup,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	caching: BakeCaching,
): KeptBake | null {
	const { element, textureBounds } = plan;
	const { rasterScale } = view;
	const postFilters = collectChainFilters(plan);
	const dependencyIds = collectDrawnElementIds([element.id], elementsMap);
	if (
		hasSharedId(dependencyIds, caching.overriddenIds) ||
		// The simulation of a wet stroke has a result of its own to keep.
		appearances.some(({ wetStroke }) => wetStroke !== null) ||
		[
			...postFilters,
			...appearances.flatMap((appearance) => appearance.postFilters),
		].some((filter) => readsBackdrop(filter, filterRenderer)) ||
		view.targetDensityLimit < rasterScale ||
		!fitsKeptBudget(area, view, caching.maxEntryBytes)
	) {
		return null;
	}
	const hash = buildIsolatedAppearancesKey(element.id, {
		textureBounds,
		postFilters,
		// The paint hash reads fills and strokes only.
		appearances: localAppearances(element.filters),
		paintHash: computeElementPaintHash(
			element,
			elementsMap,
			caching.paintHashLookups,
		),
		rasterScale,
	});
	return {
		hash,
		contentHash: hash,
		density: rasterScale,
		validBounds: textureBounds,
		neededBounds: textureBounds,
		dependencyIds,
	};
}

/** A wash is kept at any size that the cache takes: its isolation costs more
 *  than the memory, and a texture limit always lowers it the same way. */
function planKeptWash(
	element: AnyArtObject,
	washKey: string | null,
	rasterScale: number,
	textureBounds: BoundingBox,
	area: BakeArea,
	format: GPUTextureFormat,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	caching: BakeCaching,
): KeptBake | null {
	const dependencyIds = collectDrawnElementIds([element.id], elementsMap);
	if (
		washKey === null ||
		countKeptBytes(area, format) > caching.maxEntryBytes ||
		hasSharedId(dependencyIds, caching.overriddenIds)
	) {
		return null;
	}
	return {
		hash: washKey,
		contentHash: washKey,
		density: rasterScale,
		validBounds: textureBounds,
		neededBounds: textureBounds,
		dependencyIds,
	};
}

/** World distance that erosion and blur of the wet edges read. */
function computeWetEdgeReach(
	appearances: readonly IsolatedAppearance[],
): number {
	return Math.max(
		0,
		...appearances.map(({ wetEdge }) =>
			wetEdge
				? Math.min(wetEdge.config.width, wetEdge.brushSize) +
					wetEdge.config.blur
				: 0,
		),
	);
}

function computeWashKey(
	element: AnyArtObject,
	rasterScale: number,
	textureBounds: BoundingBox,
	{ washKeys }: Pick<DocumentCaches, "washKeys">,
): string | null {
	if (element.type !== "path") return null;
	const known = washKeys.get(element);
	if (
		known?.rasterScale === rasterScale &&
		boundsContain(known.textureBounds, textureBounds) &&
		boundsContain(textureBounds, known.textureBounds)
	) {
		return known.key;
	}
	const key = buildWashResultKey(element.id, {
		segments: element.segments,
		filtersFingerprint: JSON.stringify(localAppearances(element.filters)),
		opacity: element.opacity,
		transform: element.transform,
		rasterScale,
		textureBounds,
	});
	washKeys.set(element, { rasterScale, textureBounds, key });
	return key;
}

/** Whether one of `filters` has to run at the resolution of the document, and
 *  the texels of `bounds` at that resolution are few enough for the screen. */
export function canKeepDocumentResolution(
	filterRenderer: FilterHandlerLookup,
	filters: readonly Filter[],
	bounds: { readonly width: number; readonly height: number },
	rasterScale: number,
): boolean {
	return (
		bounds.width * bounds.height * rasterScale ** 2 <=
			INTERACTIVE_BAKE_TEXEL_BUDGET &&
		filters.some(
			(filter) =>
				resolveRenderConfigure(
					filterRenderer.getHandler(filter.processor),
					filter,
				).usesDocumentResolution,
		)
	);
}

/** Every element that a picture of `elementIds` draws or reads. */
export function collectDrawnElementIds(
	elementIds: readonly string[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Set<string> {
	const ids = new Set<string>();
	const stack = [...elementIds];
	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		const element = ids.has(id) ? undefined : elementsMap.get(id);
		if (!element) continue;
		ids.add(id);
		stack.push(...(getContainerChildIds(element) ?? []));
		stack.push(...(element.mask?.elementIds ?? []));
		if (element.type !== "group" && element.type !== "text") continue;
		if (element.clipPathId) stack.push(element.clipPathId);
		if (element.type === "text" && element.axisBinding) {
			stack.push(element.axisBinding.pathObjectId);
		}
		if (element.type === "text") {
			// The texts of a chain share one content, whose layout runs from the
			// first of them on.
			if (element.flow?.nextTextElementId) {
				stack.push(element.flow.nextTextElementId);
			}
			// Only the first text of a chain holds content.
			const isFirst = element.content.paragraphs.some(({ runs }) =>
				runs.some(({ text }) => text !== ""),
			);
			for (const other of isFirst ? [] : elementsMap.values()) {
				if (other.type === "text" && other.flow?.nextTextElementId === id) {
					stack.push(other.id);
				}
			}
		}
	}
	return ids;
}

function hasSharedId(
	ids: ReadonlySet<string>,
	otherIds: ReadonlySet<string>,
): boolean {
	return [...ids].some((id) => otherIds.has(id));
}

function createBox(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

import { localAppearances } from "../../../document/appearancePresets";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { sumExpansionMargins } from "../../../document/elementGeometry/filterCapabilities";
import { createIdentityTransform } from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type Filter,
	isFilterEnabled,
	type Path,
	type Solid3DBaseParams,
} from "../../../schema";
import { expandBounds } from "../../../utils/geometry/primitives/box";
import type {
	ExtrudeFrameEntry,
	PlannedSolid,
	SolidAlbedoSource,
	SolidPattern,
} from "../../filters/shared/ExtrudeMeshBaker";
import type { Solid3DPasses } from "../../filters/shared/Solid3DPasses";
import {
	acquireGlassTextures,
	composeSolidRefraction,
	computeDownstreamExpansion,
	createSolidSurface,
	createViewSurface,
	getSolidWorldBounds,
	type Solid3DFilterLookup,
	splitFiltersAfterGlass,
	unionSolidWorldBounds,
} from "../../filters/shared/solidCompositing";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import {
	buildSolidOutline,
	collectBlendExtrudeInstances,
	type SolidOutline,
	type SolidTextOutline,
} from "../../geometry/solidOutline";
import {
	createFrameTextureRef,
	type RenderSurface,
} from "../00_gpu/RenderSurface";
import type { TexturePool } from "../00_gpu/TexturePool";
import {
	type AppearanceCache,
	instanceAppearanceUid,
} from "../01_caches/AppearanceCache";
import {
	buildExtrudeBakeKey,
	buildExtrudeMeshKey,
	computeElementPaintHash,
	type ElementPaintHashLookups,
	scopedKey,
} from "../01_caches/cacheKeys";
import type {
	BackdropEffectLayer,
	BackdropRequest,
	BackdropSample,
	BackdropTarget,
} from "../02_primitives/BackdropSnapshot";
import { resolveRenderConfigure } from "../02_primitives/FilterRenderer";

/** Resolved values that the solids of a scene are built from. */
export interface SolidResources {
	/** Elements of the plan, whose blends carry the solid filters of their keys. */
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	readonly parentGroupMap: ReadonlyMap<string, string>;
	readonly compoundPaths: CompoundPathCache;
	readonly filterCapabilities: Solid3DFilterLookup;
	/** Cached glyph outlines by text id. Pass the cached objects themselves. */
	readonly textOutlines: ReadonlyMap<string, SolidTextOutline>;
	/** Tiles of the defs that `collectSolidPatternDefIds` returns. */
	readonly patterns: ReadonlyMap<string, SolidPattern>;
	readonly paintHashLookups: ElementPaintHashLookups;
	/** Texels per world unit of the bakes. */
	readonly rasterScale: number;
}

/** The flat look of one solid's surface, to be drawn before `bakeSolids`. */
export interface SolidAlbedoBake extends SolidAlbedoSource {
	/** Key under which `bakeSolids` looks up the finished surface. */
	readonly surfaceKey: string;
	readonly rasterScale: number;
}

/** The solids of one element and one 3D filter, in paint order. */
export interface SolidPlan {
	readonly element: AnyArtObject;
	readonly filter: Filter;
	/** Glass is composed over the picture beneath it, with the functions below
	 *  that take a backdrop. Other solids become layers of `createSolidLayers`. */
	readonly isGlass: boolean;
	readonly solids: readonly PlannedSolid[];
	readonly albedoBakes: readonly SolidAlbedoBake[];
	/** Texts that add nothing yet, because their outline is not resolved. */
	readonly pendingTextIds: ReadonlySet<string>;
	/** World bounds of the projected solids, or null without any solid. */
	readonly bounds: BoundingBox | null;
	/** Filters after the glass that build a layer beneath it from its shape. */
	readonly underlayFilters: readonly Filter[];
	/** Filters after the glass that process its composed picture. */
	readonly chainedFilters: readonly Filter[];
	readonly rasterScale: number;
}

/** Layers beneath glass, such as its drop shadow. */
export type SolidUnderlays = ReturnType<Solid3DPasses["bakeUnderlays"]>;

/** Glass that is composed apart from its target. */
export interface OpenGlassLayer {
	/** The picture that the solids have to sample. It differs from the target of
	 *  the scene when later solids refract earlier ones. */
	readonly backdropTarget: BackdropTarget;
	readonly virtualBackdrop: GPUTexture | null;
	readonly color: GPUTexture;
	readonly coverage: GPUTexture;
	hasSolids: boolean;
}

/**
 * The 3D filters of an element to plan, in stack order. All glass filters of one
 * processor and opacity share the plan of the first one, because their solids
 * refract together.
 */
export function listSolidFilters(
	passes: Solid3DPasses,
	element: AnyArtObject,
): Filter[] {
	const plannedGlass: Filter[] = [];
	return localAppearances(element.filters).filter((filter) => {
		if (!passes.drawsFilter(filter)) return false;
		if (!isGlassFilter(passes, filter)) return true;
		if (plannedGlass.some((other) => sharesGlassPlan(filter, other)))
			return false;
		plannedGlass.push(filter);
		return true;
	});
}

/** Pattern defs that the materials of an element's solids sample. */
export function collectSolidPatternDefIds(
	passes: Solid3DPasses,
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Set<string> {
	const painted = [
		element,
		...(element.type === "blend"
			? element.objectIds.map((id) => elementsMap.get(id))
			: []),
	];
	const defIds = new Set<string>();
	for (const filter of painted.flatMap((item) =>
		localAppearances(item?.filters),
	)) {
		if (!passes.drawsFilter(filter)) continue;
		const defId = (filter.paramData.params as Solid3DBaseParams).material
			.pattern?.defId;
		if (defId) defIds.add(defId);
	}
	return defIds;
}

/**
 * Plan the solids of `filter`, one of `listSolidFilters`. Meshes are built or
 * reused, and no commands are recorded. Bake the plan in the same recording.
 */
export function planSolids(
	passes: Solid3DPasses,
	cache: AppearanceCache,
	element: AnyArtObject,
	filter: Filter,
	resources: SolidResources,
): SolidPlan {
	const { rasterScale } = resources;
	const filters = localAppearances(element.filters);
	const isGlass = isGlassFilter(passes, filter);
	const downstream = isGlass
		? splitFiltersAfterGlass(filters, filter.processor, passes.filterLookup)
		: null;
	const outputMargin = isGlass
		? 0
		: computeDownstreamExpansion(filters, filter.uid, passes.filterLookup);

	const { shapes, pendingTextIds } = collectSolidShapes(
		passes,
		cache,
		element,
		filter,
		resources,
	);
	const solids: PlannedSolid[] = [];
	for (const shape of shapes) {
		const solid = planSolidShape(
			passes,
			cache,
			element.id,
			shape,
			isGlass,
			outputMargin,
			resources,
		);
		if (solid) solids.push(solid);
	}

	return {
		element,
		filter,
		isGlass,
		solids,
		albedoBakes: solids.flatMap(({ app, albedo }) =>
			albedo
				? [
						{
							...albedo,
							surfaceKey: buildAlbedoKey(element.id, app.uid, rasterScale),
							rasterScale,
						},
					]
				: [],
		),
		pendingTextIds,
		bounds: solids.length > 0 ? unionSolidWorldBounds(solids) : null,
		underlayFilters: downstream?.underlay ?? [],
		chainedFilters: downstream?.chained ?? [],
		rasterScale,
	};
}

/**
 * Render the planned solids, or reuse their cached bakes. `albedoSurfaces` holds
 * the drawn `albedoBakes`. The textures of the result belong to the cache and
 * must not be written. Replaced ones are pushed to `replacedTextures`, which
 * the caller destroys after the submit.
 */
export function bakeSolids(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	cache: AppearanceCache,
	plan: SolidPlan,
	albedoSurfaces: ReadonlyMap<string, RenderSurface>,
	replacedTextures: GPUTexture[],
	profiler?: GPUTimingProfiler | null,
): ExtrudeFrameEntry[] {
	return plan.solids.map((solid) =>
		passes.bakeSolid(
			encoder,
			texturePool,
			cache,
			plan.element.id,
			solid,
			albedoSurfaces.get(
				buildAlbedoKey(plan.element.id, solid.app.uid, plan.rasterScale),
			) ?? null,
			replacedTextures,
			profiler,
		),
	);
}

/** Baked solids as layers to blit in order. Glass is drawn without refraction
 *  this way, for a mask, which has no picture beneath it. */
export function createSolidLayers(
	plan: SolidPlan,
	solids: readonly ExtrudeFrameEntry[],
): BackdropEffectLayer[] {
	return createLayers(solids, plan.filter.opacity);
}

/**
 * Build the layers that go beneath glass, and drop the ones the element no
 * longer has. Glass that is drawn without a backdrop needs none.
 */
export function bakeSolidUnderlays(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	cache: AppearanceCache,
	plan: SolidPlan,
	solids: readonly ExtrudeFrameEntry[],
	profiler?: GPUTimingProfiler | null,
): SolidUnderlays {
	return passes.bakeUnderlays(
		encoder,
		texturePool,
		cache,
		plan.element.id,
		plan.filter.processor,
		plan.underlayFilters,
		solids,
		plan.rasterScale,
		profiler,
	);
}

/**
 * The picture that the glass of `plan` reads, at the texels of the target. All
 * solids of the plan share it. Null when the plan has no solid.
 */
export function computeGlassBackdropRequest(
	passes: Solid3DPasses,
	plan: SolidPlan,
	targetZoom: number,
): BackdropRequest | null {
	const { bounds, chainedFilters, solids } = plan;
	if (!bounds) return null;
	const expansion = sumExpansionMargins(
		chainedFilters,
		"raster",
		passes.filterLookup,
		bounds,
	);
	const blurs = solids.map(
		({ app }) => (app.paramData.params as Solid3DBaseParams).material.blur ?? 0,
	);
	return {
		bounds: expandBounds(bounds, expansion),
		blurSigma: Math.max(...blurs) * targetZoom,
	};
}

/** Whether glass needs a layer of its own instead of going onto the target. */
export function needsGlassLayer(
	plan: SolidPlan,
	underlays: SolidUnderlays,
): boolean {
	return (
		plan.chainedFilters.length > 0 ||
		underlays.layers.length > 0 ||
		underlays.fallbackFilters.length > 0
	);
}

/**
 * Draw one glass solid straight onto the target. The caller has closed its
 * render pass. Returns the world region that was drawn.
 */
export function composeGlassOntoTarget(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	target: BackdropTarget,
	solid: ExtrudeFrameEntry,
	backdrop: BackdropSample,
	profiler?: GPUTimingProfiler | null,
): BoundingBox {
	encodeGlass(
		passes,
		encoder,
		target.texture,
		true,
		target,
		solid,
		backdrop,
		undefined,
		profiler,
	);
	return getSolidWorldBounds(solid);
}

/**
 * Open a layer for the glass solids of one plan. With several solids the layer
 * works on a copy of the target, so that a later one refracts the earlier ones.
 */
export function openGlassLayer(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	target: BackdropTarget,
	solidCount: number,
): OpenGlassLayer {
	const { width, height, format } = target.texture;
	const textures = acquireGlassTextures(texturePool, width, height, format);
	if (solidCount <= 1) {
		return {
			...textures,
			backdropTarget: target,
			virtualBackdrop: null,
			hasSolids: false,
		};
	}

	// The backdrop is sampled in uv of the whole target, so the copy must have
	// exactly its size.
	const virtualBackdrop = texturePool.acquireExact(
		width,
		height,
		format,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Glass Virtual Backdrop",
	);
	passes.refraction.copyRegion(
		encoder,
		target.texture,
		virtualBackdrop.createView(),
		width,
		height,
	);
	return {
		...textures,
		backdropTarget: { texture: virtualBackdrop, viewport: target.viewport },
		virtualBackdrop,
		hasSolids: false,
	};
}

/**
 * Draw one glass solid into its layer. `backdrop` is sampled from
 * `layer.backdropTarget`. Returns the world region of it that was drawn.
 */
export function composeGlassIntoLayer(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	layer: OpenGlassLayer,
	solid: ExtrudeFrameEntry,
	backdrop: BackdropSample,
	profiler?: GPUTimingProfiler | null,
): BoundingBox {
	encodeGlass(
		passes,
		encoder,
		layer.virtualBackdrop ?? layer.color,
		layer.virtualBackdrop !== null || layer.hasSolids,
		layer.backdropTarget,
		solid,
		backdrop,
		{ view: layer.coverage.createView(), load: layer.hasSolids },
		profiler,
	);
	layer.hasSolids = true;
	return getSolidWorldBounds(solid);
}

/**
 * Finish a glass layer and put the underlays beneath the glass. The filters
 * after the glass may write into the texture of the result. Releasing its
 * surface returns the coverage too. Null when no solid was composed.
 */
export function closeGlassLayer(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	layer: OpenGlassLayer,
	underlays: SolidUnderlays,
	opacity: number,
): BackdropEffectLayer | null {
	const { color, coverage, virtualBackdrop, backdropTarget } = layer;
	const { viewport } = backdropTarget;
	const { width, height } = backdropTarget.texture;
	// Only a composed solid clears the textures, so without one they still hold
	// what another element left in them.
	if (!layer.hasSolids) {
		texturePool.release(color);
		texturePool.release(coverage);
		texturePool.release(virtualBackdrop);
		return null;
	}

	const colorView = color.createView();
	if (virtualBackdrop) {
		passes.refraction.cutOutCoverage(
			encoder,
			virtualBackdrop,
			coverage,
			colorView,
			width,
			height,
		);
		texturePool.release(virtualBackdrop);
	}
	for (const underlay of underlays.layers) {
		passes.refraction.blitUnderlay(
			encoder,
			colorView,
			width,
			height,
			underlay,
			viewport,
		);
	}
	return {
		surface: createViewSurface(
			createFrameTextureRef(color, (texture) => {
				texturePool.release(texture);
				texturePool.release(coverage);
			}),
			viewport,
			width,
			height,
		),
		opacity,
		coverage,
	};
}

/** One solid before its mesh is built. */
interface SolidShape {
	readonly app: Filter;
	readonly element: AnyArtObject;
	readonly outline: SolidOutline;
}

function collectSolidShapes(
	passes: Solid3DPasses,
	cache: AppearanceCache,
	element: AnyArtObject,
	filter: Filter,
	{
		elementsMap,
		parentGroupMap,
		textOutlines,
		compoundPaths,
		filterCapabilities,
	}: SolidResources,
): { shapes: SolidShape[]; pendingTextIds: ReadonlySet<string> } {
	if (element.type === "blend") {
		const shapes = collectBlendInstanceShapes(
			passes,
			cache,
			element,
			filter,
			elementsMap,
			filterCapabilities,
		);
		// Glass without any instance falls back to one solid of the whole blend.
		if (shapes.length > 0 || !isGlassFilter(passes, filter)) {
			return { shapes, pendingTextIds: new Set() };
		}
	}

	const { outline, pendingTextIds } = buildSolidOutline(
		element,
		elementsMap,
		parentGroupMap,
		compoundPaths,
		textOutlines,
		filterCapabilities,
	);
	if (!outline) return { shapes: [], pendingTextIds };
	const apps = isGlassFilter(passes, filter)
		? localAppearances(element.filters).filter(
				(candidate) =>
					sharesGlassPlan(candidate, filter) &&
					isFilterEnabled(candidate) &&
					isGlassFilter(passes, candidate),
			)
		: [filter];
	return {
		shapes: apps.map((app) => ({ app, element, outline })),
		pendingTextIds,
	};
}

/** One solid per key and per interpolated step, each with its own params. */
function collectBlendInstanceShapes(
	passes: Solid3DPasses,
	cache: AppearanceCache,
	blend: BlendObject,
	filter: Filter,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: Solid3DFilterLookup,
): SolidShape[] {
	const instances = collectBlendExtrudeInstances(
		blend,
		elementsMap,
		filterCapabilities,
		filter.processor,
	);
	if (instances.length === 0) return [];
	// Nothing asks again for the bakes of the steps that a blend lost.
	cache.pruneInstances(blend.id, filter.uid, instances.length);

	return instances.map((instance, index) => {
		const path: Path = {
			type: "path",
			id: `${blend.id}:instance-${index}`,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: instance.flatSegments,
			filters: instance.filters,
		};
		return {
			app: {
				...filter,
				uid: instanceAppearanceUid(filter.uid, index),
				paramData: { ...filter.paramData, params: instance.params },
			},
			element: path,
			outline: {
				segments: instance.segments,
				flatSegments: instance.flatSegments,
				worldSpace: true,
			},
		};
	});
}

function planSolidShape(
	passes: Solid3DPasses,
	cache: AppearanceCache,
	ownerId: string,
	{ app, element, outline }: SolidShape,
	needsNormal: boolean,
	outputMargin: number,
	resources: SolidResources,
): PlannedSolid | null {
	const { elementsMap, parentGroupMap, patterns, rasterScale } = resources;
	const params = app.paramData.params as Solid3DBaseParams;
	const patternDefId = params.material.pattern?.defId;
	const pattern = (patternDefId && patterns.get(patternDefId)) || null;
	return passes.planSolid(cache, ownerId, {
		app,
		element,
		outline,
		elementsMap,
		parentGroupMap,
		pattern,
		meshKey: buildExtrudeMeshKey(ownerId, app.uid, {
			segments: outline.segments,
			...passes.getMeshSettings(app, rasterScale),
		}),
		bakeKey: buildExtrudeBakeKey(ownerId, app.uid, {
			solidParams: params,
			dpiScale: rasterScale,
			patternRevision: pattern?.revision,
			outputMargin,
			paintHash: computeElementPaintHash(
				element,
				elementsMap,
				resources.paintHashLookups,
			),
		}),
		rasterScale,
		outputMargin,
		needsNormal,
	});
}

function encodeGlass(
	passes: Solid3DPasses,
	encoder: GPUCommandEncoder,
	destination: GPUTexture,
	load: boolean,
	/** Its size and view place the solid in the top left of `destination`,
	 *  which the texture pool may have made larger. */
	view: BackdropTarget,
	solid: ExtrudeFrameEntry,
	backdrop: BackdropSample,
	coverage: { view: GPUTextureView; load: boolean } | undefined,
	profiler?: GPUTimingProfiler | null,
): void {
	composeSolidRefraction(
		passes.refraction,
		encoder,
		destination.createView(),
		load,
		view.viewport,
		view.texture.width,
		view.texture.height,
		solid,
		backdrop,
		coverage,
		profiler,
	);
}

function createLayers(
	solids: readonly ExtrudeFrameEntry[],
	opacity: number,
): BackdropEffectLayer[] {
	return solids.map((solid) => ({
		surface: createSolidSurface(solid, solid.texture, solid.uvRect),
		opacity,
		coverage: null,
	}));
}

function isGlassFilter(passes: Solid3DPasses, filter: Filter): boolean {
	return resolveRenderConfigure(
		passes.filterLookup.getHandler(filter.processor),
		filter,
	).needsBackdrop;
}

function sharesGlassPlan(a: Filter, b: Filter): boolean {
	return a.processor === b.processor && a.opacity === b.opacity;
}

function buildAlbedoKey(
	elementId: string,
	appearanceUid: string,
	rasterScale: number,
): string {
	return scopedKey(elementId, "solid-albedo", appearanceUid, rasterScale);
}

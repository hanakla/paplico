import { localAppearances } from "../../../document/appearancePresets";
import { sumExpansionMargins } from "../../../document/elementGeometry/filterCapabilities";
import type {
	AnyArtObject,
	BoundingBox,
	Filter,
	Solid3DBaseParams,
	Viewport,
} from "../../../schema";
import { expandBounds } from "../../../utils/geometry/primitives/box";
import { quadOfBounds } from "../../../utils/geometry/space/quadProjection";
import {
	type ColorRenderSurface,
	createFrameTextureRef,
	createRenderSurface,
	type RenderSurface,
} from "../00_gpu/RenderSurface";
import type { TexturePool } from "../00_gpu/TexturePool";
import {
	type AppearanceCache,
	instanceAppearanceUid,
} from "../01_caches/AppearanceCache";
import type {
	BackdropEffectLayer,
	BackdropRequest,
	BackdropSample,
	BackdropTarget,
} from "../02_primitives/BackdropSnapshot";
import {
	type BakedSolid,
	bakeSolidMesh,
	hasCurrentBake,
} from "../02_primitives/bakeSolidMesh";
import type {
	FilterCoverage,
	FilterUnderlay,
} from "../02_primitives/FilterRenderer";
import {
	cutOutGlass,
	drawGlassUnderlay,
	encodeGlassSolid,
} from "../02_primitives/glass";
import type { SceneResources } from "./ongoingSceneRender";
import {
	getSolidWorldBounds,
	type PlannedSolid,
	type SolidFilterLookup,
	type SolidPlan,
	splitFiltersAfterGlass,
} from "./planSolid3D";

/** What the functions of this module draw with. */
export type SolidBakeResources = Pick<
	SceneResources,
	| "device"
	| "bufferArena"
	| "texturePool"
	| "filterRenderer"
	| "meshLitPass"
	| "glassPipelines"
	| "deferredTextures"
>;

/** Layers beneath glass, such as its drop shadow. */
export interface SolidUnderlays {
	readonly layers: readonly FilterUnderlay[];
	/** Filters that declined, to run over the composed picture instead. */
	readonly fallbackFilters: readonly Filter[];
}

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

/** Stands before the processor of the glass in the group of its underlays. */
const UNDERLAY_GROUP_PREFIX = "underlays::";
const NO_UIDS: ReadonlySet<string> = new Set();

/**
 * Render a solid of `plan`, or reuse its cached bake. `albedo` is the drawn
 * `solid.albedo`. The textures of the result belong to the cache and must not be
 * written.
 */
export function bakeSolid(
	{ device, meshLitPass, texturePool, deferredTextures }: SolidBakeResources,
	encoder: GPUCommandEncoder,
	cache: AppearanceCache,
	{ element }: Pick<SolidPlan, "element">,
	solid: PlannedSolid,
	albedo: RenderSurface | null,
): BakedSolid {
	if (!hasCurrentBake(solid.mesh, solid.bakeKey, solid.needsNormal)) {
		cache.markRecorded(element.id, solid.app.uid);
	}
	return bakeSolidMesh(
		meshLitPass,
		device,
		encoder,
		texturePool,
		solid,
		albedo,
		deferredTextures,
	);
}

/** Baked solids as layers to blit in order. Glass is drawn without refraction
 *  this way, for a mask, which has no picture beneath it. */
export function createSolidLayers(
	{ filter }: Pick<SolidPlan, "filter">,
	solids: readonly BakedSolid[],
): BackdropEffectLayer[] {
	return solids.map(({ texture, uvRect, bounds, quad }) => ({
		surface: createRenderSurface(
			texture,
			quad
				? { kind: "world-quad", bounds: { ...bounds }, uvRect, quad }
				: { kind: "world-aabb", bounds: { ...bounds }, uvRect },
			{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
		),
		opacity: filter.opacity,
		coverage: null,
	}));
}

/**
 * Build the layers that go beneath glass, and drop the ones the element no
 * longer has. Their textures belong to the cache. Glass that is drawn without a
 * backdrop needs none.
 */
export function bakeSolidUnderlays(
	{ device, bufferArena, texturePool, filterRenderer }: SolidBakeResources,
	encoder: GPUCommandEncoder,
	cache: AppearanceCache,
	{ element, filter: glass, underlayFilters, rasterScale }: SolidPlan,
	solids: readonly BakedSolid[],
): SolidUnderlays {
	const layers: FilterUnderlay[] = [];
	const writtenUids = new Set<string>();
	const declined = new Set<Filter>();
	for (const [index, solid] of solids.entries()) {
		if (!solid.refraction) continue;
		const coverage: FilterCoverage = {
			// The alpha of the normals is the coverage of the solid, and does not
			// depend on what is behind the glass.
			texture: solid.refraction.normalTexture.texture,
			uvRect: solid.uvRect,
			quad: solid.quad ?? quadOfBounds(solid.bounds),
		};
		for (const filter of underlayFilters) {
			// The solids of a blend need an entry each, or they would replace one
			// another in every frame.
			const instanceFilter =
				index === 0
					? filter
					: { ...filter, uid: instanceAppearanceUid(filter.uid, index) };
			const layer = filterRenderer
				.getHandler(filter.processor)
				?.postProcessUnderlay?.(
					{
						device,
						commandEncoder: encoder,
						bufferArena,
						texturePool,
						coverage,
						rasterScale,
						appearanceCache: {
							get: (uid) => cache.get(element.id, uid),
							set: (uid, entry) => {
								cache.set(element.id, uid, entry);
								cache.markRecorded(element.id, uid);
							},
						},
						coverageHash: solid.contentHash,
					},
					instanceFilter,
				);
			if (layer) {
				layers.push(layer);
				writtenUids.add(instanceFilter.uid);
			} else {
				declined.add(filter);
			}
		}
	}
	cache.keepOnly(
		element.id,
		`${UNDERLAY_GROUP_PREFIX}${glass.processor}`,
		writtenUids,
	);
	return {
		layers,
		fallbackFilters: underlayFilters.filter((filter) => declined.has(filter)),
	};
}

/**
 * Drop the underlays of elements that are gone, or whose filters no longer put
 * one beneath a glass solid. An element that is only out of view keeps them.
 */
export function releaseStaleUnderlays(
	cache: AppearanceCache,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: SolidFilterLookup,
): void {
	for (const { elementId, group } of cache.listKeptGroups()) {
		if (!group.startsWith(UNDERLAY_GROUP_PREFIX)) continue;
		const { underlay } = splitFiltersAfterGlass(
			localAppearances(elementsMap.get(elementId)?.filters),
			group.slice(UNDERLAY_GROUP_PREFIX.length),
			filterLookup,
		);
		if (underlay.length === 0) cache.keepOnly(elementId, group, NO_UIDS);
	}
}

/**
 * The picture that the glass of `plan` reads, at the texels of the target. All
 * solids of the plan share it. Null when the plan has no solid.
 */
export function computeGlassBackdropRequest(
	filterLookup: SolidFilterLookup,
	plan: SolidPlan,
	targetZoom: number,
): BackdropRequest | null {
	const { bounds, chainedFilters, solids } = plan;
	if (!bounds) return null;
	const expansion = sumExpansionMargins(
		chainedFilters,
		"raster",
		filterLookup,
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
	{ glassPipelines, bufferArena }: SolidBakeResources,
	encoder: GPUCommandEncoder,
	target: BackdropTarget,
	solid: BakedSolid,
	backdrop: BackdropSample,
): BoundingBox {
	encodeGlassSolid(
		glassPipelines,
		encoder,
		bufferArena,
		target.texture.createView(),
		true,
		target,
		solid,
		backdrop,
	);
	return getSolidWorldBounds(solid);
}

/**
 * Open a layer for the glass solids of one plan. With several solids the layer
 * works on a copy of the target, so that a later one refracts the earlier ones.
 */
export function openGlassLayer(
	{ texturePool }: SolidBakeResources,
	encoder: GPUCommandEncoder,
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
		getGlassTextureUsage(),
		"Glass Virtual Backdrop",
	);
	encoder.copyTextureToTexture(
		{ texture: target.texture },
		{ texture: virtualBackdrop },
		{ width, height },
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
	{ glassPipelines, bufferArena }: SolidBakeResources,
	encoder: GPUCommandEncoder,
	layer: OpenGlassLayer,
	solid: BakedSolid,
	backdrop: BackdropSample,
): BoundingBox {
	encodeGlassSolid(
		glassPipelines,
		encoder,
		bufferArena,
		(layer.virtualBackdrop ?? layer.color).createView(),
		layer.virtualBackdrop !== null || layer.hasSolids,
		layer.backdropTarget,
		solid,
		backdrop,
		{ view: layer.coverage.createView(), load: layer.hasSolids },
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
	{ glassPipelines, bufferArena, texturePool }: SolidBakeResources,
	encoder: GPUCommandEncoder,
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
		cutOutGlass(
			glassPipelines,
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
		drawGlassUnderlay(
			glassPipelines,
			encoder,
			bufferArena,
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

/**
 * Textures for glass that is composed apart from its target. `coverage` holds
 * where the glass replaced the backdrop. Downstream filters redistribute the
 * glass light but not that region, so it stays untouched by them, and the final
 * composite punches the target by it instead of keying on the filtered alpha.
 */
function acquireGlassTextures(
	texturePool: TexturePool,
	width: number,
	height: number,
	format: GPUTextureFormat,
): { color: GPUTexture; coverage: GPUTexture } {
	return {
		color: texturePool.acquire(
			width,
			height,
			format,
			1,
			getGlassTextureUsage(),
			"Filtered Glass Composite",
		),
		coverage: texturePool.acquire(
			width,
			height,
			format,
			1,
			getGlassTextureUsage(),
			"Glass Coverage",
		),
	};
}

/** The surface of a texture whose top-left `width` x `height` is the view. */
function createViewSurface(
	texture: ReturnType<typeof createFrameTextureRef>,
	viewport: Viewport,
	width: number,
	height: number,
): ColorRenderSurface {
	const worldWidth = width / viewport.zoom;
	const worldHeight = height / viewport.zoom;
	return createRenderSurface(
		texture,
		{
			kind: "world-aabb",
			bounds: {
				minX: viewport.x - worldWidth / 2,
				minY: viewport.y - worldHeight / 2,
				maxX: viewport.x + worldWidth / 2,
				maxY: viewport.y + worldHeight / 2,
				width: worldWidth,
				height: worldHeight,
			},
			uvRect: {
				minU: 0,
				minV: 0,
				maxU: width / texture.texture.width,
				maxV: height / texture.texture.height,
			},
		},
		{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
	);
}

function getGlassTextureUsage(): GPUTextureUsageFlags {
	return (
		GPUTextureUsage.RENDER_ATTACHMENT |
		GPUTextureUsage.TEXTURE_BINDING |
		GPUTextureUsage.COPY_SRC |
		GPUTextureUsage.COPY_DST
	);
}

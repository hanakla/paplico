import { sumExpansionMargins } from "../../../document/elementGeometry/filterCapabilities";
import {
	type BoundingBox,
	type Filter,
	isFilterEnabled,
	type Viewport,
} from "../../../schema";
import {
	computeQuadProjectiveWeights,
	quadOfBounds,
} from "../../../utils/geometry/space/quadProjection";
import type { BufferArena } from "../../canvas/00_gpu/BufferArena";
import {
	type BlitUVRect,
	type ColorRenderSurface,
	computeQuadBounds,
	createRenderSurface,
	type TextureRef,
} from "../../canvas/00_gpu/RenderSurface";
import type { TexturePool } from "../../canvas/00_gpu/TexturePool";
import {
	type AppearanceCacheEntry,
	instanceAppearanceUid,
} from "../../canvas/01_caches/AppearanceCache";
import type {
	FilterCoverage,
	FilterRenderer,
	FilterUnderlay,
} from "../../canvas/02_primitives/FilterRenderer";
import { resolveRenderConfigure } from "../../canvas/02_primitives/FilterRenderer";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import type { ExtrudeFrameEntry } from "./ExtrudeMeshBaker";
import type {
	RefractionBackdrop,
	RefractionCompositor,
} from "./RefractionCompositor";

/** Looks up the handlers of every filter, the 3D solids included. */
export type Solid3DFilterLookup = Pick<FilterRenderer, "getHandler">;

type PlacedSolid = Pick<ExtrudeFrameEntry, "bounds" | "quad">;

/** World bounds of a projected solid with the element's transform applied. */
export function getSolidWorldBounds({
	bounds,
	quad,
}: PlacedSolid): BoundingBox {
	return quad ? computeQuadBounds(quad) : bounds;
}

export function unionSolidWorldBounds(
	solids: readonly PlacedSolid[],
): BoundingBox {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const solid of solids) {
		const bounds = getSolidWorldBounds(solid);
		minX = Math.min(minX, bounds.minX);
		minY = Math.min(minY, bounds.minY);
		maxX = Math.max(maxX, bounds.maxX);
		maxY = Math.max(maxY, bounds.maxY);
	}
	return {
		minX,
		minY,
		maxX,
		maxY,
		width: maxX - minX,
		height: maxY - minY,
	};
}

/** A baked solid as a surface to blit. `texture` holds its pixels in `uvRect`. */
export function createSolidSurface(
	{ bounds, quad }: PlacedSolid,
	texture: TextureRef,
	uvRect: BlitUVRect,
): ColorRenderSurface {
	return createRenderSurface(
		texture,
		quad
			? { kind: "world-quad", bounds: { ...bounds }, uvRect, quad }
			: { kind: "world-aabb", bounds: { ...bounds }, uvRect },
		{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
	);
}

/** The surface of a texture whose top-left `width` x `height` is the view. */
export function createViewSurface(
	texture: TextureRef,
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

/**
 * Textures for glass that is composed apart from its target. `coverage` holds
 * where the glass replaced the backdrop. Downstream filters redistribute the
 * glass light but not that region, so it stays untouched by them, and the final
 * composite punches the target by it instead of keying on the filtered alpha.
 */
export function acquireGlassTextures(
	texturePool: TexturePool,
	width: number,
	height: number,
	format: GPUTextureFormat,
): { color: GPUTexture; coverage: GPUTexture } {
	const usage =
		GPUTextureUsage.RENDER_ATTACHMENT |
		GPUTextureUsage.TEXTURE_BINDING |
		GPUTextureUsage.COPY_SRC |
		GPUTextureUsage.COPY_DST;
	return {
		color: texturePool.acquire(
			width,
			height,
			format,
			1,
			usage,
			"Filtered Glass Composite",
		),
		coverage: texturePool.acquire(
			width,
			height,
			format,
			1,
			usage,
			"Glass Coverage",
		),
	};
}

/**
 * The filters stacked after the first enabled glass appearance of `processor`,
 * split by how they can be evaluated. Those that process no picture, or that read
 * the backdrop, are in neither part.
 *
 * `underlay` holds AT MOST the FIRST filter, and only when it can build itself
 * from the solid's coverage alone (drop shadow). Every later one of the rest stays in
 * `chained`, because the chain is sequential: a second drop shadow is cast by
 * the alpha of "solid over the first shadow", not by the solid again. By the
 * time `chained` runs, the first shadow is already composited into the glass
 * texture it reads, so that stacking still holds.
 */
export function splitFiltersAfterGlass(
	filters: readonly Filter[],
	processor: string,
	filterLookup: Solid3DFilterLookup,
): { underlay: Filter[]; chained: Filter[] } {
	const glassIndex = filters.findIndex(
		(filter) =>
			filter.processor === processor &&
			isFilterEnabled(filter) &&
			resolveRenderConfigure(filterLookup.getHandler(filter.processor), filter)
				.needsBackdrop,
	);
	if (glassIndex < 0) return { underlay: [], chained: [] };

	const downstream = filters.slice(glassIndex + 1).filter((filter) => {
		if (!isFilterEnabled(filter)) return false;
		const handler = filterLookup.getHandler(filter.processor);
		return (
			!!handler?.postProcess &&
			!resolveRenderConfigure(handler, filter).needsBackdrop
		);
	});
	const leadsWithUnderlay =
		downstream.length > 0 &&
		!!filterLookup.getHandler(downstream[0].processor)?.postProcessUnderlay;
	return {
		underlay: leadsWithUnderlay ? downstream.slice(0, 1) : [],
		chained: leadsWithUnderlay ? downstream.slice(1) : downstream,
	};
}

/** Margin that the raster filters after `filterUid` add together. */
export function computeDownstreamExpansion(
	filters: readonly Filter[],
	filterUid: string,
	filterLookup: Solid3DFilterLookup,
): number {
	const filterIndex = filters.findIndex(({ uid }) => uid === filterUid);
	if (filterIndex < 0) return 0;

	const downstream = filters
		.slice(filterIndex + 1)
		.filter(({ processor }) => filterLookup.getHandler(processor)?.postProcess);
	return sumExpansionMargins(downstream, "raster", filterLookup);
}

/**
 * Build what `underlayFilters` add beneath each glass solid. The textures belong
 * to `appearanceCache`, and `writtenUids` are the entries they live under. A
 * filter that declines is returned in `fallbackFilters`, to run in the ordinary
 * chain over the composite instead.
 */
export function buildGlassUnderlays(
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	texturePool: TexturePool,
	filterLookup: Solid3DFilterLookup,
	underlayFilters: readonly Filter[],
	solids: readonly ExtrudeFrameEntry[],
	appearanceCache: {
		get(appearanceUid: string): AppearanceCacheEntry | undefined;
		set(appearanceUid: string, entry: AppearanceCacheEntry): void;
	},
	rasterScale: number,
	profiler?: GPUTimingProfiler | null,
): {
	layers: FilterUnderlay[];
	fallbackFilters: Filter[];
	writtenUids: Set<string>;
} {
	const layers: FilterUnderlay[] = [];
	const writtenUids = new Set<string>();
	const declined = new Set<Filter>();
	solids.forEach((solid, index) => {
		if (!solid.refraction) return;
		const coverage: FilterCoverage = {
			// The normal MRT's alpha IS the solid's coverage, and unlike the
			// composite's alpha it does not depend on what is behind the glass.
			texture: solid.refraction.normalTexture.texture,
			uvRect: solid.uvRect,
			quad: solid.quad ?? quadOfBounds(solid.bounds),
		};
		for (const filter of underlayFilters) {
			// A blend contributes one solid per instance; give each its own
			// cache slot so they don't evict one another every frame.
			const instanceFilter =
				index === 0
					? filter
					: { ...filter, uid: instanceAppearanceUid(filter.uid, index) };
			const result = filterLookup
				.getHandler(filter.processor)
				?.postProcessUnderlay?.(
					{
						device,
						commandEncoder: encoder,
						bufferArena,
						texturePool,
						coverage,
						rasterScale,
						appearanceCache,
						coverageHash: solid.contentHash,
						profiler,
					},
					instanceFilter,
				);
			if (result) {
				layers.push(result);
				writtenUids.add(instanceFilter.uid);
			} else {
				declined.add(filter);
			}
		}
	});
	return {
		layers,
		fallbackFilters: underlayFilters.filter((filter) => declined.has(filter)),
		writtenUids,
	};
}

/**
 * Draw one glass solid refracting `backdrop` into a target that shows
 * `viewport` in `width` x `height` texels. Opens its own render passes. A
 * solid without refraction data draws nothing.
 *
 * The render viewport is the backdrop's rect, which ends at the target's edges.
 * The mesh is drawn as its own quad in that viewport's NDC, so a partly
 * off-screen solid keeps its true shape and size (the rasterizer and the
 * scissor drop what falls outside) instead of being remapped into the visible
 * box.
 */
export function composeSolidRefraction(
	refractionCompositor: RefractionCompositor,
	encoder: GPUCommandEncoder,
	targetView: GPUTextureView,
	load: boolean,
	viewport: Viewport,
	width: number,
	height: number,
	solid: ExtrudeFrameEntry,
	backdrop: RefractionBackdrop,
	coverage?: { view: GPUTextureView; load: boolean },
	profiler?: GPUTimingProfiler | null,
): void {
	const { refraction, uvRect } = solid;
	if (!refraction) return;
	const { rect } = backdrop;
	const z = viewport.zoom;
	const toNdc = (point: { x: number; y: number }): [number, number] => {
		const screenX = (point.x - viewport.x) * z + width / 2;
		const screenY = height / 2 - (point.y - viewport.y) * z;
		return [
			((screenX - rect.x) / rect.width) * 2 - 1,
			1 - ((screenY - rect.y) / rect.height) * 2,
		];
	};
	const quad = solid.quad ?? quadOfBounds(solid.bounds);
	const ndc = quad.map(toNdc);

	refractionCompositor.compose(
		encoder,
		targetView,
		load,
		solid.texture.texture,
		refraction.normalTexture.texture,
		backdrop,
		{
			refractScale: refraction.refractScale,
			aberration: refraction.aberration,
			meshUvRect: [uvRect.minU, uvRect.minV, uvRect.maxU, uvRect.maxV],
			quadNdc: [
				[...ndc[0], ...ndc[1]],
				[...ndc[2], ...ndc[3]],
			],
			quadQ: computeQuadProjectiveWeights(quad),
		},
		profiler,
		undefined,
		coverage,
	);
}

import { type Appearance, colorToRawRGBA } from "../../../schema";
import { TEXELS_PER_BLUR_SIGMA } from "../shared/blurDetailDensity";
import {
	defineFilter,
	type FilterInvocation,
	type InferFilterParams,
} from "../shared/defineFilter";
import { computeDistanceField } from "../shared/distanceField";
import type {
	CompiledFilterPass,
	FilterFrame,
	FilterIO,
} from "../shared/FilterHost";
import { type FilterParamValues, p } from "../shared/filterParams";
import {
	FROST_GLASS_PYRAMID_SHADER,
	FROST_GLASS_RIM_SHADER,
	FROST_GLASS_SHADER,
} from "./frostGlass.wgsl";

/**
 * World px kept around the element when it has a rim. The rim finds the edge
 * from the pixels outside the shape, so the raster must hold some of them on
 * every side; 2 px keeps at least one texel down to a raster scale of 0.5.
 */
const RIM_EDGE_MARGIN = 2;

const PARAMS = {
	/** Blur radius in world px. The blur's sigma is half of it. */
	radius: p.number({ default: 10, min: 0, space: "world" }),
	tint: p.optional(
		p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
	),
	/** How much the tint shows (0~1). */
	tintOpacity: p.number({ default: 0.1, missing: 0 }),
	/** 1 = normal, <1 = desaturated, >1 = saturated. */
	saturation: p.number({ default: 1.2, missing: 1 }),
	/** World px that each read of the picture is moved by at random (frosted
	 *  grain). */
	scatter: p.number({ default: 0, min: 0, missing: 0, space: "world" }),
	/** World px block size of the scatter pattern. */
	scatterGrain: p.number({ default: 1, missing: 1, space: "world" }),
	/** World px the backdrop shifts inward at the edge. */
	refraction: p.number({ default: 0, missing: 0, space: "world" }),
	/** World px width of the rounded rim that refracts. */
	bevel: p.number({ default: 0, min: 0, missing: 0, space: "world" }),
	/** Per-channel spread of the refraction (0~1). */
	aberration: p.number({ default: 0, missing: 0 }),
	/** Rim highlight strength (0~1). */
	highlight: p.number({ default: 0, missing: 0 }),
	/** World px the pane sits above the backdrop. Only a backdrop shows it. */
	distance: p.number({ default: 0, min: 0, missing: 0, space: "world" }),
};

type Params = FilterParamValues<typeof PARAMS>;

/**
 * Frost glass runs on the element's own raster by default and rides the common
 * Appearance.applyToBackdrop flag to blur what's behind the element instead.
 * The rim pass needs the element's outline: on a backdrop the source holds the
 * backdrop, so the shape comes in as the coverage mask; otherwise the source's
 * own alpha is the shape.
 */
export const frostGlassFilter = defineFilter({
	abi: 1,
	id: "frost-glass",
	params: PARAMS,
	attributes: {
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({
		coverageMask: hasRim(params),
		backdropBlurWorldSigma: getSharedBlurSigma(params),
	}),
	/** On a backdrop the effect fills the element shape, so the region needs no
	 *  headroom beyond the rim's until the pane sits above the backdrop: then its
	 *  edge reads `distance` world px outside, and the blur around that read
	 *  reaches further still. Otherwise the blur and the scatter spread the
	 *  content outward. */
	getExpansionWorldMargin(params, { appliesToBackdrop }) {
		const { radius, scatter, distance } = params;
		const rimMargin = hasRim(params) ? RIM_EDGE_MARGIN : 0;
		if (!appliesToBackdrop) return Math.max(radius + scatter, rimMargin);
		return distance > 0
			? Math.max(rimMargin, distance + getReadDistance(params))
			: rimMargin;
	},
	getMaxSampleWorldDistance: (params) => getReadDistance(params),
	/** The output is the blurred input, whose sigma is half the radius. */
	getDetailDensity: ({ radius }) =>
		radius > 0
			? TEXELS_PER_BLUR_SIGMA / (radius / 2)
			: Number.POSITIVE_INFINITY,
	setup() {
		let pyramidPass: CompiledFilterPass | null = null;
		let blurPass: CompiledFilterPass | null = null;
		let rimPass: CompiledFilterPass | null = null;

		/** Blur the input into `output`, saturate it, and tint it. */
		const drawFrost = (
			io: FilterIO,
			params: Params,
			invocation: FilterInvocation,
			output: GPUTexture,
		) => {
			const tint = params.tint ? colorToRawRGBA(params.tint) : null;
			const common = {
				saturation: params.saturation,
				tintR: tint?.r ?? 1,
				tintG: tint?.g ?? 1,
				tintB: tint?.b ?? 1,
				tintOpacity: params.tintOpacity,
			};
			const { zoomCenter, zoom } = resolvePaneZoom(
				io.frame,
				params.distance,
				invocation.appliesToBackdrop,
			);

			// The backdrop is already blurred for every filter that reads it, so one
			// pass lerps the two levels that bracket this filter's sigma.
			const blurred = io.getBackdropBlur(getSharedBlurSigma(params));
			if (blurred) {
				pyramidPass?.draw(io, {
					output,
					uniforms: {
						...common,
						remap: blurred.remap,
						loCtl: blurred.blurLoCtl,
						hiCtl: blurred.blurHiCtl,
						blurMix: blurred.blurMix,
						zoomCenter,
						zoom,
					},
					textures: [blurred.blurLo, blurred.blurHi],
				});
				return;
			}

			const kernel = {
				...common,
				radius: params.radius * io.frame.texelsPerWorld,
				scatter: params.scatter,
				scatterGrain: Math.max(params.scatterGrain, 1),
				zoomCenter,
			};
			const horizontal = io.acquireScratchTexture("FrostGlass Horizontal");
			blurPass?.draw(io, {
				input: io.source,
				output: horizontal,
				uniforms: {
					...kernel,
					direction: [1, 0],
					applyEffects: 0,
					applyScatter: 1,
					zoom,
				},
			});
			blurPass?.draw(io, {
				input: horizontal,
				output,
				uniforms: {
					...kernel,
					direction: [0, 1],
					applyEffects: 1,
					applyScatter: 0,
					zoom: 1,
				},
			});
		};

		return {
			initialize(host) {
				pyramidPass = host.compileFullscreenPass({
					label: "FrostGlass Pyramid",
					wgsl: FROST_GLASS_PYRAMID_SHADER,
					textures: ["float", "float"],
				});
				blurPass = host.compileFullscreenPass({
					label: "FrostGlass Filter",
					wgsl: FROST_GLASS_SHADER,
				});
				rimPass = host.compileFullscreenPass({
					label: "FrostGlass Rim",
					wgsl: FROST_GLASS_RIM_SHADER,
					textures: ["unfilterable-float"],
				});
			},
			postProcess(io, params, invocation) {
				if (!hasRim(params)) {
					drawFrost(io, params, invocation, io.target);
					return;
				}
				const { texelsPerWorld } = io.frame;
				const bevel = params.bevel * texelsPerWorld;
				const frosted = io.acquireScratchTexture("FrostGlass Blurred");
				drawFrost(io, params, invocation, frosted);
				rimPass?.draw(io, {
					input: frosted,
					output: io.target,
					uniforms: {
						refraction: params.refraction * texelsPerWorld,
						bevel,
						aberration: params.aberration,
						highlight: params.highlight,
					},
					// Seeded on the pixels outside the shape, so every pixel inside gets
					// its distance and direction to the edge.
					textures: [
						computeDistanceField(
							io,
							io.coverageMask ?? io.source,
							bevel,
							"uncovered",
						),
					],
				});
			},
		};
	},
});

export type FrostGlassParams = InferFilterParams<typeof frostGlassFilter>;
export interface FrostGlassFilter extends Appearance<FrostGlassParams> {
	processor: "frost-glass";
}

/** The rim pass runs only when it has a band to work in and something to do
 *  there. */
function hasRim({ bevel, refraction, highlight }: Params): boolean {
	return bevel > 0 && (refraction > 0 || highlight > 0);
}

/** World sigma that the shared blur of the backdrop can stand in for. Zero when
 *  scattering: the grain has to be displaced before the blur softens it. */
function getSharedBlurSigma({ radius, scatter }: Params): number {
	return scatter > 0 ? 0 : radius / 2;
}

/** The blur (sigma = radius / 2) reads up to 3.5 sigmas: the shared pyramid
 *  blends two levels, the upper one up to twice the sigma. The scatter
 *  displaces the read by its block offset plus its per-pixel offset, up to 1.3
 *  * `scatter` world px, before it, and the pane's distance moves the read up
 *  to `distance` world px outward. */
function getReadDistance({ radius, scatter, distance }: Params): number {
	return radius * 1.75 + 1.3 * scatter + distance;
}

/**
 * How the pane shrinks the backdrop it shows. A pane above the backdrop sees a
 * wider patch of it: the read moves outward from the pane's centre so that the
 * ends of its longer side read `distance` world px past the edge. Without a
 * backdrop nothing lies around the element, so it reads in place.
 */
function resolvePaneZoom(
	{
		elementRect,
		contentOrigin,
		contentOffset,
		sourceSize,
		texelsPerWorld,
	}: FilterFrame,
	distance: number,
	appliesToBackdrop: boolean,
): { zoomCenter: [number, number]; zoom: number } {
	if (!appliesToBackdrop || distance <= 0) {
		return { zoomCenter: [0.5, 0.5], zoom: 1 };
	}
	const { x, y, width, height } = elementRect;
	const centerX =
		(x + width / 2 - contentOrigin.x) * texelsPerWorld + contentOffset.x;
	const centerY =
		(y + height / 2 - contentOrigin.y) * texelsPerWorld + contentOffset.y;
	return {
		zoomCenter: [centerX / sourceSize.width, centerY / sourceSize.height],
		zoom: 1 + distance / (Math.max(width, height) / 2),
	};
}

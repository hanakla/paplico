import { type Appearance, colorToRawRGBA } from "../../../schema";
import { pyramidLevelVariance } from "../../canvas/00_gpu/BlurPyramid";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import {
	HK_KIRAKIRA_HORIZONTAL_SHADER,
	HK_KIRAKIRA_VERTICAL_SHADER,
} from "./hk-kirakira.wgsl";

/** Sigma (texels) the glow keeps on the pyramid level it is blurred at.
 *  The pyramid's own blur stays about 2% of the glow's variance, so the
 *  glow keeps its Gaussian shape, and each pass reads about 24 texels. */
const GLOW_LEVEL_SIGMA_TEXELS = 8;

export const hkKirakiraFilter = defineFilter({
	abi: 1,
	id: "hk:kirakira",
	params: {
		radius: p.number({ default: 50, min: 0, space: "world" }),
		strength: p.number({ default: 0.5 }),
		sparkle: p.number({ default: 0.5 }),
		sparkleAlpha: p.boolean({ default: false }),
		blendOpacity: p.number({ default: 1 }),
		makeOriginalTransparent: p.boolean({ default: false }),
		useCustomColor: p.boolean({ default: false }),
		customColor: p.color({ default: { type: "rgb", r: 1, g: 1, b: 1, a: 1 } }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	/** The glow spreads as far as the separable kernel reads on each axis. */
	getExpansionWorldMargin: ({ radius, strength }) =>
		Math.min(radius, 3 * radius * 0.33 * strength),
	/** The separable glow reads its kernel on each axis, plus the reduced
	 *  pyramid level's own reach when the glow is wide. */
	getMaxSampleWorldDistance({ radius, strength }) {
		const sigma = radius * 0.33 * strength;
		return Math.SQRT2 * (Math.min(radius, 3 * sigma) + 1.25 * sigma);
	},
	/** Blends in saved documents rely on the whole radius: without it
	 *  their steps would look different. */
	onInterpolateParams(_from, _to, _t, fallback) {
		const mixed = fallback();
		return { ...mixed, radius: Math.round(mixed.radius) };
	},
	/** The color shows only when it is enabled. */
	onAdjustColors: (params, _adjustColor, fallback) =>
		params.useCustomColor ? fallback() : params,
	setup() {
		let verticalPass: CompiledFilterPass | null = null;
		let horizontalPass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				verticalPass = host.compileFullscreenPass({
					label: "HK Kirakira Vertical",
					wgsl: HK_KIRAKIRA_VERTICAL_SHADER,
				});
				horizontalPass = host.compileFullscreenPass({
					label: "HK Kirakira Horizontal",
					wgsl: HK_KIRAKIRA_HORIZONTAL_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const { sourceSize, regionSize, texelsPerWorld } = io.frame;
				// A wide glow is blurred on a reduced pyramid level: the pyramid takes
				// a small part of the blur, and the two passes blur the rest at that
				// level's texels, where they read a fixed number of texels per pixel.
				const sigma = params.radius * texelsPerWorld * 0.33 * params.strength;
				// The depth follows the element's whole bake, so a bake cut to the view
				// blurs at the level the whole one does.
				const level = glowPyramidLevel(sigma, {
					width: regionSize.width * texelsPerWorld,
					height: regionSize.height * texelsPerWorld,
				});
				const reduced =
					level > 0
						? io
								.buildBlurPyramid(
									io.source,
									sourceSize,
									level,
									"HK Kirakira Filter",
								)
								.at(-1)
						: undefined;
				const glowSize = reduced
					? { width: reduced.usedWidth, height: reduced.usedHeight }
					: sourceSize;
				// The shader derives its sigma from dpiScale; scale it so the passes
				// add what the pyramid left, in the level's texels.
				const levelSigma =
					Math.sqrt(Math.max(sigma ** 2 - pyramidLevelVariance(level), 0)) /
					2 ** level;
				const color = colorToRawRGBA(params.customColor);
				const uniforms = {
					resolution: [glowSize.width, glowSize.height],
					dpiScale: reduced
						? (texelsPerWorld * levelSigma) / sigma
						: texelsPerWorld,
					radius: params.radius,
					strength: params.strength,
					sparkle: params.sparkle,
					sparkleAlpha: params.sparkleAlpha ? 1 : 0,
					blendOpacity: params.blendOpacity,
					makeOriginalTransparent: params.makeOriginalTransparent ? 1 : 0,
					useCustomColor: params.useCustomColor ? 1 : 0,
					customColor: [color.r, color.g, color.b, color.a],
				};
				const vertical = io.acquireScratchTexture(
					"HK Kirakira Vertical Texture",
					glowSize,
				);
				verticalPass?.draw(io, {
					input: reduced?.texture ?? io.source,
					output: vertical,
					uniforms,
				});
				horizontalPass?.draw(io, {
					input: vertical,
					output: io.target,
					uniforms,
					textures: [io.source],
				});
			},
		};
	},
});

export type HKKirakiraParams = InferFilterParams<typeof hkKirakiraFilter>;
export interface HKKirakiraFilter extends Appearance<HKKirakiraParams> {
	processor: "hk:kirakira";
}

/**
 * The pyramid level a glow of `sigma` texels is blurred at: the deepest one
 * that leaves it GLOW_LEVEL_SIGMA_TEXELS of its own texels, or 0 to blur at
 * full resolution. No level goes below one texel.
 */
function glowPyramidLevel(
	sigma: number,
	{ width, height }: { width: number; height: number },
): number {
	if (!(sigma > GLOW_LEVEL_SIGMA_TEXELS * 2)) return 0;
	return Math.min(
		Math.floor(Math.log2(sigma / GLOW_LEVEL_SIGMA_TEXELS)),
		Math.floor(Math.log2(Math.max(width, height))),
	);
}

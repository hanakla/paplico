import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import {
	HK_HUSKY_BLEED_SHADER,
	HK_HUSKY_BLUR_SHADER,
	HK_HUSKY_MELT_SHADER,
} from "./hk-husky.wgsl";

export const hkHuskyFilter = defineFilter({
	abi: 1,
	id: "hk:husky",
	params: {
		angle: p.number({ default: 0 }),
		horizontalEnabled: p.boolean({ default: true }),
		verticalEnabled: p.boolean({ default: true }),
		blurIntensity: p.number({ default: 5, min: 0 }),
		bleedIntensity: p.number({ default: 0.3 }),
		/** White breath veil dissolving boundaries (0-1). */
		breathiness: p.number({ default: 0.3, missing: 0 }),
		/** Boundary melt-out into connected wisps (0-1). */
		melt: p.number({ default: 0.25, missing: 0 }),
		maxOffset: p.number({ default: 20, min: 0, space: "world" }),
		randomSeed: p.number({ default: 42 }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	/** Melt wisps reach up to 40px beyond the flat bounds at melt = 1. */
	getExpansionWorldMargin: ({ maxOffset, melt }) => maxOffset + melt * 40,
	/** The melt, blur and bleed passes run one after another, so their reaches
	 *  add up. */
	getMaxSampleWorldDistance: (params) =>
		(params.melt > 0 ? Math.max(3, params.melt * 40 * Math.SQRT2) : 0) +
		(params.blurIntensity > 0 ? params.maxOffset : 0) +
		params.bleedIntensity * params.maxOffset * 0.4,
	setup() {
		let meltPass: CompiledFilterPass | null = null;
		let blurPass: CompiledFilterPass | null = null;
		let bleedPass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				meltPass = host.compileFullscreenPass({
					label: "HK Husky Melt",
					wgsl: HK_HUSKY_MELT_SHADER,
				});
				blurPass = host.compileFullscreenPass({
					label: "HK Husky Blur",
					wgsl: HK_HUSKY_BLUR_SHADER,
				});
				bleedPass = host.compileFullscreenPass({
					label: "HK Husky Bleed",
					wgsl: HK_HUSKY_BLEED_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const uniforms = {
					...params,
					horizontalEnabled: params.horizontalEnabled ? 1 : 0,
					verticalEnabled: params.verticalEnabled ? 1 : 0,
				};
				// Each stage reads the one before it, and one of zero strength is
				// skipped. The bleed and veil stage always runs, so the chain ends in
				// the target.
				let input = io.source;
				if (params.melt > 0) {
					const melted = io.acquireScratchTexture("HK Husky Melt Texture");
					meltPass?.draw(io, { input, output: melted, uniforms });
					input = melted;
				}
				if (params.blurIntensity > 0) {
					const blurred = io.acquireScratchTexture("HK Husky Blur Texture");
					blurPass?.draw(io, { input, output: blurred, uniforms });
					input = blurred;
				}
				bleedPass?.draw(io, {
					input,
					output: io.target,
					uniforms,
					textures: [io.source],
				});
			},
		};
	},
});

export type HKHuskyParams = InferFilterParams<typeof hkHuskyFilter>;
export interface HKHuskyFilter extends Appearance<HKHuskyParams> {
	processor: "hk:husky";
}

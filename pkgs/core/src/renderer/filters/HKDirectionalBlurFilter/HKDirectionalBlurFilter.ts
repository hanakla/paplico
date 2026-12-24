import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_DIRECTIONAL_BLUR_SHADER } from "./hk-directional-blur.wgsl";

/** The shader knows a mode by its index. */
const BLUR_MODES = ["both", "behind", "front"] as const;

export const hkDirectionalBlurFilter = defineFilter({
	abi: 1,
	id: "hk:directional-blur",
	params: {
		strength: p.number({ default: 10, space: "world" }),
		angle: p.number({ default: 0 }),
		opacity: p.number({ default: 1 }),
		blurMode: p.choice({ options: BLUR_MODES, default: "both" }),
		originalEmphasis: p.number({ default: 0 }),
		fadeOut: p.number({ default: 0 }),
		fadeDirection: p.number({ default: 0.5, missing: 0 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** The streak reads up to 1.5 times its strength along its direction. */
	getExpansionWorldMargin: ({ strength }) => Math.abs(strength) * 1.5,
	/** The streak reads along its direction. A fade-out also zooms about the
	 *  centre, which may reach anywhere it captured. */
	getMaxSampleWorldDistance: ({ strength, fadeOut }, bounds) =>
		fadeOut > 0
			? Math.hypot(bounds.width, bounds.height)
			: Math.abs(strength) * 1.5,
	/** Blends in saved documents rely on the mode of the second key: without it
	 *  their steps would look different. */
	onInterpolateParams: (_from, { blurMode }, _t, fallback) => ({
		...fallback(),
		blurMode,
	}),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK DirectionalBlur Filter",
					wgsl: HK_DIRECTIONAL_BLUR_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						blurMode: choiceIndex(BLUR_MODES, params.blurMode),
					},
				});
			},
		};
	},
});

export type HKDirectionalBlurParams = InferFilterParams<
	typeof hkDirectionalBlurFilter
>;
export interface HKDirectionalBlurFilter
	extends Appearance<HKDirectionalBlurParams> {
	processor: "hk:directional-blur";
}

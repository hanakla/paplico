import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_GLITCH_SHADER } from "./hk-glitch.wgsl";

export const hkGlitchFilter = defineFilter({
	abi: 1,
	id: "hk:glitch",
	params: {
		intensity: p.number({ default: 0.3 }),
		slices: p.number({ default: 10, min: 1, integer: true }),
		colorShift: p.number({ default: 0.01 }),
		angle: p.number({ default: 0 }),
		bias: p.number({ default: 0 }),
		seed: p.seed({ default: 42 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** Slices shift by a fraction of the captured region's size. */
	getMaxSampleWorldDistance({ bias, intensity, colorShift }, bounds) {
		const reach =
			(0.5 + 0.5 * Math.abs(bias)) *
				intensity *
				Math.max(bounds.width, bounds.height) +
			(colorShift / 100) * bounds.width;
		return Math.min(reach, Math.hypot(bounds.width, bounds.height));
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Glitch Filter",
					wgsl: HK_GLITCH_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						colorShift: params.colorShift / 100,
						slices: Math.max(1, params.slices),
					},
				});
			},
		};
	},
});

export type HKGlitchParams = InferFilterParams<typeof hkGlitchFilter>;
export interface HKGlitchFilter extends Appearance<HKGlitchParams> {
	processor: "hk:glitch";
}

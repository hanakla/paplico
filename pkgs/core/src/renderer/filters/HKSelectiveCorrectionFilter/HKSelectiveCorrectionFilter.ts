import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_SELECTIVE_CORRECTION_SHADER } from "./hk-selective-correction.wgsl";

/** Condition that matches every pixel. */
const MATCH_ALL = {
	targetHue: 0,
	hueRange: 180,
	saturationMin: 0,
	saturationMax: 1,
	brightnessMin: 0,
	brightnessMax: 1,
};

export const hkSelectiveCorrectionFilter = defineFilter({
	abi: 1,
	id: "hk:selective-correction",
	params: {
		blendMode: p.choice({
			options: ["normal", "multiply"],
			default: "normal",
		}),
		mix: p.number({ default: 1 }),
		featherEdges: p.number({ default: 0.05 }),
		previewMask: p.boolean({ default: false }),
		useCondition: p.boolean({ default: false }),
		targetHue: p.number({ default: 0 }),
		hueRange: p.number({ default: 30 }),
		saturationMin: p.number({ default: 0 }),
		saturationMax: p.number({ default: 1 }),
		brightnessMin: p.number({ default: 0 }),
		brightnessMax: p.number({ default: 1 }),
		hueShift: p.number({ default: 0 }),
		saturationScale: p.number({ default: 1 }),
		vibrance: p.number({ default: 0 }),
		brightnessScale: p.number({ default: 1 }),
		/** -1..1, neutral at 0. */
		contrast: p.number({ default: 0 }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK SelectiveCorrection Filter",
					wgsl: HK_SELECTIVE_CORRECTION_SHADER,
				});
			},
			postProcess(io, params) {
				const condition = params.useCondition ? params : MATCH_ALL;
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						blendMode: params.blendMode === "multiply" ? 1 : 0,
						featherEdges: params.featherEdges,
						previewMask: params.previewMask ? 1 : 0,
						mix_amount: params.mix,
						useCondition: params.useCondition ? 1 : 0,
						targetHue: condition.targetHue,
						hueRange: condition.hueRange,
						saturationMin: condition.saturationMin,
						saturationMax: condition.saturationMax,
						brightnessMin: condition.brightnessMin,
						brightnessMax: condition.brightnessMax,
						hueShift: params.hueShift,
						saturationScale: params.saturationScale,
						vibrance: params.vibrance,
						brightnessScale: params.brightnessScale,
						// The shader is neutral at 1
						contrast: params.contrast + 1,
					},
				});
			},
		};
	},
});

export type HKSelectiveCorrectionParams = InferFilterParams<
	typeof hkSelectiveCorrectionFilter
>;
export interface HKSelectiveCorrectionFilter
	extends Appearance<HKSelectiveCorrectionParams> {
	processor: "hk:selective-correction";
}

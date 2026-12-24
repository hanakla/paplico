import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_COLOR_REPLACEMENT_SHADER } from "./hk-color-replacement.wgsl";

export const hkColorReplacementFilter = defineFilter({
	abi: 1,
	id: "hk:color-replacement",
	params: {
		sourceColor: p.color({ default: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } }),
		replacementColor: p.color({
			default: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
		}),
		/** Where the match ends: 0 to 1 stands for an OKLab distance from
		 *  sourceColor of 0 to 0.5 */
		tolerance: p.number({ default: 0.45 }),
		preserveLuminance: p.boolean({ default: true }),
		mix: p.number({ default: 1 }),
		featherEdges: p.number({ default: 0.2 }),
		previewMask: p.boolean({ default: false }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK ColorReplacement Filter",
					wgsl: HK_COLOR_REPLACEMENT_SHADER,
				});
			},
			postProcess(io, params) {
				const source = colorToRawRGBA(params.sourceColor);
				const replacement = colorToRawRGBA(params.replacementColor);
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						preserveLuminance: params.preserveLuminance ? 1 : 0,
						sourceR: source.r,
						sourceG: source.g,
						sourceB: source.b,
						sourceA: source.a,
						replacementR: replacement.r,
						replacementG: replacement.g,
						replacementB: replacement.b,
						replacementA: replacement.a,
						featherEdges: params.featherEdges,
						previewMask: params.previewMask ? 1 : 0,
						mix_amount: params.mix,
						tolerance: params.tolerance,
					},
				});
			},
		};
	},
});

export type HKColorReplacementParams = InferFilterParams<
	typeof hkColorReplacementFilter
>;
export interface HKColorReplacementFilter
	extends Appearance<HKColorReplacementParams> {
	processor: "hk:color-replacement";
}

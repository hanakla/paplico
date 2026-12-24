import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_POSTERIZATION_SHADER } from "./hk-posterization.wgsl";

export const hkPosterizationFilter = defineFilter({
	abi: 1,
	id: "hk:posterization",
	params: {
		levels: p.number({ default: 4, min: 2, integer: true }),
		strength: p.number({ default: 1 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Posterization Filter",
					wgsl: HK_POSTERIZATION_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: { ...params },
				});
			},
		};
	},
});

export type HKPosterizationParams = InferFilterParams<
	typeof hkPosterizationFilter
>;
export interface HKPosterizationFilter
	extends Appearance<HKPosterizationParams> {
	processor: "hk:posterization";
}

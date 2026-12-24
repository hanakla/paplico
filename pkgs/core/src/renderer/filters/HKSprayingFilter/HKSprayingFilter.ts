import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_SPRAYING_SHADER } from "./hk-spraying.wgsl";

/** The shader divides by the size of a block. */
const MIN_BLOCK_SIZE = 0.01;

export const hkSprayingFilter = defineFilter({
	abi: 1,
	id: "hk:spraying",
	params: {
		strength: p.number({ default: 10, space: "world" }),
		seed: p.number({ default: 42, integer: true }),
		blockSize: p.number({ default: 4, min: MIN_BLOCK_SIZE, space: "world" }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** The shader sums the block offset (max strength) and the per-pixel offset
	 *  (max strength * 0.3), so the scatter reaches 1.3 * strength. */
	getExpansionWorldMargin: ({ strength }) => Math.abs(strength) * 1.3,
	getMaxSampleWorldDistance: ({ strength }) => Math.abs(strength) * 1.3,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Spraying Filter",
					wgsl: HK_SPRAYING_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						blockSize: Math.max(MIN_BLOCK_SIZE, params.blockSize),
					},
				});
			},
		};
	},
});

export type HKSprayingParams = InferFilterParams<typeof hkSprayingFilter>;
export interface HKSprayingFilter extends Appearance<HKSprayingParams> {
	processor: "hk:spraying";
}

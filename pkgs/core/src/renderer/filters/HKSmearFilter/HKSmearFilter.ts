import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_SMEAR_SHADER } from "./hk-smear.wgsl";

export const hkSmearFilter = defineFilter({
	abi: 1,
	id: "hk:smear",
	params: {
		angle: p.number({ default: 0 }),
		/** Dry-brush coverage erosion threshold (0-1). */
		intensity: p.number({ default: 0.5 }),
		/** Streak wavelength along the streak direction, in world px. */
		streakLength: p.number({ default: 90, space: "world" }),
		/** Streak wavelength across the streak direction, in world px. */
		streakWidth: p.number({ default: 7, space: "world" }),
		/** Threshold smoothing half-width (0-0.5). */
		softness: p.number({ default: 0.15 }),
		randomSeed: p.number({ default: 42 }),
	},
	attributes: {
		// Smear erodes the coverage from the input pixel under each output pixel, so
		// it neither draws outside the source nor reads beside the pixel.
		sourceRenderArea: "full-element",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Smear Filter",
					wgsl: HK_SMEAR_SHADER,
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

export type HKSmearParams = InferFilterParams<typeof hkSmearFilter>;
export interface HKSmearFilter extends Appearance<HKSmearParams> {
	processor: "hk:smear";
}

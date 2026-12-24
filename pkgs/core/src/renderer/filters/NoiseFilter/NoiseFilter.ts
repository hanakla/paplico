/**
 * Noise Filter Processor
 * Mixes per-cell random noise into the element. The pattern is decided on a
 * 1 world px (72 dpi) grid, and a higher rasterization DPI only subdivides
 * those cells into finer grain.
 */

import type { Appearance } from "../../../schema";
import { clamp } from "../../../utils/math";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { NOISE_SHADER } from "./noise.wgsl";

/** Keeps the finest cell index inside i32 for any practical world coordinate. */
const MAX_SUBDIVISION_LEVELS = 8;

export const noiseFilter = defineFilter({
	abi: 1,
	id: "noise",
	params: {
		/** 0 keeps the source, 1 replaces its color with the noise. */
		mixRate: p.number({ default: 1 }),
		seed: p.number({ default: 42, interpolate: "step" }),
		colorMode: p.choice({
			options: ["monochrome", "color"],
			default: "monochrome",
		}),
	},
	attributes: {
		// The grain is a fixed 1 world px grid, so scaling the element leaves it as
		// is.
		sourceRenderArea: "full-element",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "Noise Filter",
					wgsl: NOISE_SHADER,
				});
			},
			postProcess(io, { mixRate, seed, colorMode }) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						mixRate,
						seed,
						// Only levels whose cells span at least one texel are added, so
						// a subdivision never aliases below the texture resolution.
						levels: clamp(
							Math.floor(Math.log2(io.frame.texelsPerWorld)),
							0,
							MAX_SUBDIVISION_LEVELS,
						),
						colorMode: colorMode === "color" ? 1 : 0,
					},
				});
			},
		};
	},
});

export type NoiseParams = InferFilterParams<typeof noiseFilter>;
export interface NoiseFilter extends Appearance<NoiseParams> {
	processor: "noise";
}

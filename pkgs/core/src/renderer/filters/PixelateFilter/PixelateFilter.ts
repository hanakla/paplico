/**
 * Pixelate Filter Processor
 * Downsamples onto a blocksX x blocksY grid. Runs on the element raster,
 * or with applyToBackdrop on the captured backdrop masked to the element
 * shape by the backdrop pipeline.
 */

import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { PIXELATE_SHADER } from "./pixelate.wgsl";

export const pixelateFilter = defineFilter({
	abi: 1,
	id: "pixelate",
	params: {
		blockWidth: p.number({ default: 8, min: 0.1, space: "world" }),
		blockHeight: p.number({ default: 8, min: 0.1, space: "world" }),
		linkAxes: p.boolean({ default: true }),
		mode: p.choice({ options: ["bilinear", "bicubic"], default: "bilinear" }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** Documents that do not hold the field keep the axes apart. */
	paramsVersion: 2,
	upgradeParams: (saved) => ({ linkAxes: false, ...saved }),
	/** Each pixel reads the centre of its block. */
	getMaxSampleWorldDistance: ({ blockWidth, blockHeight }) =>
		0.5 * Math.hypot(blockWidth, blockHeight),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "Pixelate Filter",
					wgsl: PIXELATE_SHADER,
				});
			},
			postProcess(io, { blockWidth, blockHeight, mode }) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						blockWidth,
						blockHeight,
						mode: mode === "bicubic" ? 1 : 0,
					},
				});
			},
		};
	},
});

export type PixelateParams = InferFilterParams<typeof pixelateFilter>;
export interface PixelateFilter extends Appearance<PixelateParams> {
	processor: "pixelate";
}

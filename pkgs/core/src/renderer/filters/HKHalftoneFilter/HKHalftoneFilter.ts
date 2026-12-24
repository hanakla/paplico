import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_HALFTONE_SHADER } from "./hk-halftone.wgsl";

export const hkHalftoneFilter = defineFilter({
	abi: 1,
	id: "hk:halftone",
	params: {
		size: p.number({ default: 4, min: 0.1, space: "world" }),
		angle: p.number({ default: 45 }),
		placementPattern: p.choice({
			options: ["grid", "staggered"],
			default: "grid",
		}),
		invertDotSize: p.boolean({ default: false }),
		opaqueOnly: p.boolean({ default: false }),
		color: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** Each pixel reads the centre of its cell, at most a cell diagonal away. */
	getMaxSampleWorldDistance: ({ size }) => size * Math.SQRT2,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Halftone Filter",
					wgsl: HK_HALFTONE_SHADER,
				});
			},
			postProcess(io, params) {
				const color = colorToRawRGBA(params.color);
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						size: params.size,
						angle: params.angle,
						placementPattern: params.placementPattern === "staggered" ? 1 : 0,
						invertDotSize: params.invertDotSize ? 1 : 0,
						opaqueOnly: params.opaqueOnly ? 1 : 0,
						colorR: color.r,
						colorG: color.g,
						colorB: color.b,
						colorA: color.a,
					},
				});
			},
		};
	},
});

export type HKHalftoneParams = InferFilterParams<typeof hkHalftoneFilter>;
export interface HKHalftoneFilter extends Appearance<HKHalftoneParams> {
	processor: "hk:halftone";
}

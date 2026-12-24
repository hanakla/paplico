import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_FLUID_SHADER } from "./hk-fluid.wgsl";

export const hkFluidFilter = defineFilter({
	abi: 1,
	id: "hk:fluid",
	params: {
		intensity: p.number({ default: 20, space: "world" }),
		speed: p.number({ default: 1 }),
		scale: p.number({ default: 1, space: "world" }),
		turbulence: p.number({ default: 1 }),
		colorShift: p.number({ default: 0 }),
		padding: p.number({ default: 0, integer: true }),
		timeSeed: p.number({ default: 0 }),
	},
	attributes: {
		/** Every read is placed on the element's whole bake, and a read past the
		 *  bake's edge counts as transparent, so padding changes nothing. */
		sourceRenderArea: "visible-part",
	},
	getExpansionWorldMargin: ({ padding }) => padding,
	/** The flow displaces by a fraction of the captured region's size. */
	getMaxSampleWorldDistance: ({ intensity, colorShift }, bounds) =>
		intensity || colorShift ? Math.hypot(bounds.width, bounds.height) : 0,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Fluid Filter",
					wgsl: HK_FLUID_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						intensity: params.intensity,
						speed: params.speed,
						scale: params.scale,
						turbulence: params.turbulence,
						colorShift: params.colorShift,
						timeSeed: params.timeSeed,
					},
				});
			},
		};
	},
});

export type HKFluidParams = InferFilterParams<typeof hkFluidFilter>;
export interface HKFluidFilter extends Appearance<HKFluidParams> {
	processor: "hk:fluid";
}

import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { computeDistanceField } from "../shared/distanceField";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_OUTLINE_RESOLVE_SHADER } from "./hk-outline.wgsl";

export const hkOutlineFilter = defineFilter({
	abi: 1,
	id: "hk:outline",
	params: {
		thickness: p.number({ default: 2, min: 0, space: "world" }),
		color: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
		opacity: p.number({ default: 1 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ thickness }) => thickness,
	/** The jump flood that finds the edge steps up to twice the outline
	 *  thickness on each axis. */
	getMaxSampleWorldDistance: ({ thickness }) => 2 * Math.SQRT2 * thickness,
	/** Blends in saved documents rely on the rounded opacity: without it
	 *  their steps would look different. */
	onInterpolateParams(_from, _to, _t, fallback) {
		const mixed = fallback();
		return { ...mixed, opacity: Math.round(mixed.opacity) };
	},
	setup() {
		let resolvePass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				resolvePass = host.compileFullscreenPass({
					label: "HK Outline Resolve",
					wgsl: HK_OUTLINE_RESOLVE_SHADER,
					textures: ["unfilterable-float"],
				});
			},
			postProcess(io, params) {
				const radius = params.thickness * io.frame.texelsPerWorld;
				if (radius <= 0) {
					io.copySourceToTarget();
					return;
				}
				const color = colorToRawRGBA(params.color);
				resolvePass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						radius,
						colorR: color.r,
						colorG: color.g,
						colorB: color.b,
						colorA: color.a,
						opacity: params.opacity,
					},
					textures: [computeDistanceField(io, io.source, radius, "covered")],
				});
			},
		};
	},
});

export type HKOutlineParams = InferFilterParams<typeof hkOutlineFilter>;
export interface HKOutlineFilter extends Appearance<HKOutlineParams> {
	processor: "hk:outline";
}

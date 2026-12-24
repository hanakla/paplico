import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { computeDistanceField } from "../shared/distanceField";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_INNER_GLOW_RESOLVE_SHADER } from "./hk-inner-glow.wgsl";

export const hkInnerGlowFilter = defineFilter({
	abi: 1,
	id: "hk:inner-glow",
	params: {
		glowType: p.choice({ options: ["inner", "outer"], default: "inner" }),
		weight: p.number({ default: 5, min: 0, space: "world" }),
		glowColor: p.color({ default: { type: "rgb", r: 1, g: 1, b: 1, a: 1 } }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ glowType, weight }) =>
		glowType === "outer" ? weight : 2,
	/** The jump flood that finds the edge steps up to twice the glow weight on
	 *  each axis. */
	getMaxSampleWorldDistance: ({ weight }) => 2 * Math.SQRT2 * weight,
	setup() {
		let resolvePass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				resolvePass = host.compileFullscreenPass({
					label: "HK Inner Glow Resolve",
					wgsl: HK_INNER_GLOW_RESOLVE_SHADER,
					textures: ["unfilterable-float"],
				});
			},
			postProcess(io, { glowType, weight, glowColor }) {
				const radius = weight * io.frame.texelsPerWorld;
				if (radius <= 0) {
					io.copySourceToTarget();
					return;
				}
				const isInner = glowType === "inner";
				const color = colorToRawRGBA(glowColor);
				resolvePass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						radius,
						glowType: isInner ? 0 : 1,
						colorR: color.r,
						colorG: color.g,
						colorB: color.b,
						colorA: color.a,
					},
					textures: [
						computeDistanceField(
							io,
							io.source,
							radius,
							isInner ? "uncovered" : "covered",
						),
					],
				});
			},
		};
	},
});

export type HKInnerGlowParams = InferFilterParams<typeof hkInnerGlowFilter>;
export interface HKInnerGlowFilter extends Appearance<HKInnerGlowParams> {
	processor: "hk:inner-glow";
}

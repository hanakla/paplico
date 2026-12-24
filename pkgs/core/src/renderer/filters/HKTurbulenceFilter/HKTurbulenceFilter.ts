import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_TURBULENCE_SHADER } from "./hk-turbulence.wgsl";

/** The shader knows a mode by its index. */
const DISPLACEMENT_MODES = ["cartesian", "radial", "twist"] as const;
const EDGE_MODES = ["clamp", "wrap", "mirror"] as const;

export const hkTurbulenceFilter = defineFilter({
	abi: 1,
	id: "hk:turbulence",
	params: {
		scale: p.number({ default: 100, space: "world" }),
		octaves: p.number({ default: 4, min: 1, integer: true }),
		seed: p.number({ default: 42 }),
		displacementX: p.number({ default: 30, space: "world" }),
		displacementY: p.number({ default: 30, space: "world" }),
		displacementMode: p.choice({
			options: DISPLACEMENT_MODES,
			default: "cartesian",
		}),
		edgeMode: p.choice({ options: EDGE_MODES, default: "clamp" }),
		opacity: p.number({ default: 1 }),
	},
	attributes: {
		/** Clamped reads stay within their distance and are placed on the element's
		 *  whole bake. Wrapped and mirrored reads come from the bake's opposite edge,
		 *  which a bake cut to the view moves. */
		sourceRenderArea: ({ edgeMode }) =>
			edgeMode === "clamp" ? "visible-part" : "full-element",
	},
	/** A cartesian warp moves each axis by up to its full displacement. */
	getExpansionWorldMargin: ({ displacementX, displacementY }) =>
		Math.max(Math.abs(displacementX), Math.abs(displacementY)),
	/** A clamped cartesian warp reads its displacement away. Radial and twist
	 *  warps scale with the element, and wrap and mirror read across it, so those
	 *  may reach anywhere it captured. */
	getMaxSampleWorldDistance: (params, bounds) =>
		params.edgeMode === "clamp" && params.displacementMode === "cartesian"
			? Math.hypot(params.displacementX, params.displacementY)
			: Math.hypot(bounds.width, bounds.height),
	/** Blends in saved documents rely on the rounded opacity: without it
	 *  their steps would look different. */
	onInterpolateParams(_from, _to, _t, fallback) {
		const mixed = fallback();
		return { ...mixed, opacity: Math.round(mixed.opacity) };
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Turbulence Filter",
					wgsl: HK_TURBULENCE_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						displacementMode: choiceIndex(
							DISPLACEMENT_MODES,
							params.displacementMode,
						),
						edgeMode: choiceIndex(EDGE_MODES, params.edgeMode),
					},
				});
			},
		};
	},
});

export type HKTurbulenceParams = InferFilterParams<typeof hkTurbulenceFilter>;
export interface HKTurbulenceFilter extends Appearance<HKTurbulenceParams> {
	processor: "hk:turbulence";
}

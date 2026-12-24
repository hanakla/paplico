import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_CHROMATIC_ABERRATION_SHADER } from "./hk-chromatic-aberration.wgsl";

/** The shader knows a mode by its index. */
const COLOR_MODES = ["rgb", "cmyk", "pastel", "rc"] as const;

export const hkChromaticAberrationFilter = defineFilter({
	abi: 1,
	id: "hk:chromatic-aberration",
	params: {
		colorMode: p.choice({ options: COLOR_MODES, default: "rgb" }),
		shiftType: p.choice({ options: ["move", "zoom"], default: "move" }),
		strength: p.number({ default: 5, space: "world" }),
		angle: p.number({ default: 0 }),
		opacity: p.number({ default: 1 }),
		blendMode: p.choice({ options: ["over", "under"], default: "over" }),
		useFocusPoint: p.boolean({ default: false }),
		focusPointX: p.number({ default: 0.5 }),
		focusPointY: p.number({ default: 0.5 }),
		focusGradient: p.number({ default: 1 }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	getExpansionWorldMargin: ({ strength }) => Math.abs(strength),
	/** A shift grows with the distance from the focus point, raised to the focus
	 *  gradient. A negative gradient may reach anywhere it captured. */
	getMaxSampleWorldDistance(params, bounds) {
		const { shiftType, focusPointX, focusPointY, focusGradient } = params;
		const strength = Math.abs(params.strength);
		if (!params.useFocusPoint) {
			return shiftType === "zoom" ? strength * Math.SQRT1_2 : strength;
		}
		if (focusGradient < 0) return Math.hypot(bounds.width, bounds.height);
		const farthest = Math.hypot(
			Math.max(focusPointX, 1 - focusPointX),
			Math.max(focusPointY, 1 - focusPointY),
		);
		const exponent = shiftType === "zoom" ? 1 + focusGradient : focusGradient;
		return strength * farthest ** exponent;
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK ChromaticAberration Filter",
					wgsl: HK_CHROMATIC_ABERRATION_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						colorMode: choiceIndex(COLOR_MODES, params.colorMode),
						blendMode: params.blendMode === "over" ? 0 : 1,
						useFocusPoint: params.useFocusPoint ? 1 : 0,
						shiftType: params.shiftType === "move" ? 0 : 1,
					},
				});
			},
		};
	},
});

export type HKChromaticAberrationParams = InferFilterParams<
	typeof hkChromaticAberrationFilter
>;
export interface HKChromaticAberrationFilter
	extends Appearance<HKChromaticAberrationParams> {
	processor: "hk:chromatic-aberration";
}

import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_VHS_INTERLACE_SHADER } from "./hk-vhs-interlace.wgsl";

export const hkVhsInterlaceFilter = defineFilter({
	abi: 1,
	id: "hk:vhs-interlace",
	params: {
		intensity: p.number({ default: 0.5 }),
		/** Dub generation (1-5); >1 piles baseline degradation on the signal */
		generation: p.number({ default: 1 }),
		// Signal
		chromaBleed: p.number({ default: 0.3, missing: 0 }),
		colorShift: p.number({ default: 0.01, space: "world" }),
		lumaSoftness: p.number({ default: 0.15, missing: 0 }),
		ringing: p.number({ default: 0.15, missing: 0 }),
		// Transport
		lineJitter: p.number({ default: 0.1, missing: 0 }),
		verticalJitter: p.number({ default: 0.01 }),
		trackingError: p.number({ default: 0.05, space: "world" }),
		headSwitching: p.number({ default: 0.25, missing: 0 }),
		headSwitchingHeight: p.number({ default: 8 }),
		// Tape wear
		noise: p.number({ default: 0.15 }),
		noiseDistortion: p.number({ default: 0.2 }),
		chromaNoise: p.number({ default: 0.15, missing: 0 }),
		dropouts: p.number({ default: 0.05, missing: 0 }),
		dropoutLength: p.number({ default: 0.25 }),
		brightnessJitter: p.number({ default: 0.03 }),
		// Display
		scanlines: p.number({ default: 0.3 }),
		interlaceGap: p.number({ default: 2, space: "world", integer: true }),
		combing: p.number({ default: 0.1, missing: 0 }),
		tilt: p.number({ default: 0 }),
		blackLift: p.number({ default: 0.12, missing: 0 }),
		desaturation: p.number({ default: 0.1, missing: 0 }),
		randomSeed: p.number({ default: 42 }),
		enableVHSColor: p.boolean({ default: false }),
		vhsColor: p.color({ default: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } }),
		applyToTransparent: p.boolean({ default: false }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ colorShift, verticalJitter }) =>
		Math.max(colorShift * 5, 100 * verticalJitter, 1),
	/** Tracking error shifts by a fraction of the element's width, and the other
	 *  distortions add to it, so the read may reach anywhere it captured. */
	getMaxSampleWorldDistance: ({ intensity }, bounds) =>
		intensity > 0 ? Math.hypot(bounds.width, bounds.height) : 0,
	/** A gap of no lines would leave nothing to interlace. */
	onScaleParams(_params, _scale, fallback) {
		const scaled = fallback();
		return { ...scaled, interlaceGap: Math.max(1, scaled.interlaceGap) };
	},
	/** The color shows only when it is enabled. */
	onAdjustColors: (params, _adjustColor, fallback) =>
		params.enableVHSColor ? fallback() : params,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK VHS Interlace Filter",
					wgsl: HK_VHS_INTERLACE_SHADER,
				});
			},
			postProcess(io, params) {
				const { contentSize, texelsPerWorld } = io.frame;
				const color = colorToRawRGBA(params.vhsColor);
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						...params,
						sourceWorldSize: [
							contentSize.width / texelsPerWorld,
							contentSize.height / texelsPerWorld,
						],
						randomSeed: params.randomSeed * 10000,
						enableVHSColor: params.enableVHSColor ? 1 : 0,
						vhsColorR: color.r,
						vhsColorG: color.g,
						vhsColorB: color.b,
						vhsColorA: color.a,
						applyToTransparent: params.applyToTransparent ? 1 : 0,
					},
				});
			},
		};
	},
});

export type HKVhsInterlaceParams = InferFilterParams<
	typeof hkVhsInterlaceFilter
>;
export interface HKVhsInterlaceFilter extends Appearance<HKVhsInterlaceParams> {
	processor: "hk:vhs-interlace";
}

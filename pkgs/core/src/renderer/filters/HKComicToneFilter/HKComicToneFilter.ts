import { type Appearance, colorToRawRGBA } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_COMIC_TONE_SHADER } from "./hk-comic-tone.wgsl";

/** The shader knows a type or a mode by its index. */
const TONE_TYPES = ["dot", "line", "crosshatch"] as const;
const COLOR_MODES = ["original", "monochrome"] as const;

export const hkComicToneFilter = defineFilter({
	abi: 1,
	id: "hk:comic-tone",
	params: {
		toneType: p.choice({ options: TONE_TYPES, default: "dot" }),
		colorMode: p.choice({ options: COLOR_MODES, default: "original" }),
		size: p.number({ default: 4, space: "world" }),
		spacing: p.number({ default: 1, min: 0.1, space: "world" }),
		angle: p.number({ default: 45 }),
		threshold: p.number({ default: 0.5 }),
		reversePattern: p.boolean({ default: false }),
		showOriginalUnderDots: p.boolean({ default: false }),
		useLuminance: p.boolean({ default: true }),
		luminanceStrength: p.number({ default: 1 }),
		invertDotSize: p.boolean({ default: false }),
		toneColor: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	/** A dot reads the centre of its cell; lines read their own pixel. */
	getMaxSampleWorldDistance: ({ toneType, spacing }) =>
		toneType === "dot" ? spacing * Math.SQRT1_2 : 0,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK ComicTone Filter",
					wgsl: HK_COMIC_TONE_SHADER,
				});
			},
			postProcess(io, params) {
				const tone = colorToRawRGBA(params.toneColor);
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						toneType: choiceIndex(TONE_TYPES, params.toneType),
						colorMode: choiceIndex(COLOR_MODES, params.colorMode),
						size: params.size,
						spacing: params.spacing,
						angle: params.angle,
						threshold: params.threshold,
						reversePattern: params.reversePattern ? 1 : 0,
						showOriginalUnderDots: params.showOriginalUnderDots ? 1 : 0,
						useLuminance: params.useLuminance ? 1 : 0,
						luminanceStrength: params.luminanceStrength,
						invertDotSize: params.invertDotSize ? 1 : 0,
						toneColorR: tone.r,
						toneColorG: tone.g,
						toneColorB: tone.b,
						toneColorA: tone.a,
					},
				});
			},
		};
	},
});

export type HKComicToneParams = InferFilterParams<typeof hkComicToneFilter>;
export interface HKComicToneFilter extends Appearance<HKComicToneParams> {
	processor: "hk:comic-tone";
}

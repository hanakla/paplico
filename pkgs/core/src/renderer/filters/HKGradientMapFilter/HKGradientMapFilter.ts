import {
	type Appearance,
	type ColorStop,
	colorToRawRGBA,
} from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_GRADIENT_MAP_SHADER } from "./hk-gradient-map.wgsl";

/** The shader knows a preset by its index. */
const PRESETS = [
	"blackAndWhite",
	"sepia",
	"duotone",
	"rainbow",
	"custom",
] as const;

/** Must match the WGSL uniform array size. */
const MAX_CUSTOM_STOPS = 16;

/**
 * Preset gradients mirrored from the WGSL builtin presets. The UI writes
 * these into colorStops when a preset is picked. A filter without stops, as one
 * that was just added, is drawn with the WGSL builtins.
 */
export const GRADIENT_MAP_PRESET_STOPS: Record<
	Exclude<(typeof PRESETS)[number], "custom">,
	ColorStop[]
> = {
	blackAndWhite: [
		{
			offset: 0,
			color: { type: "hsv", h: 0, s: 0, v: 0, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 1,
			color: { type: "hsv", h: 0, s: 0, v: 1, a: 1 },
			midpoint: 0.5,
		},
	],
	sepia: [
		{
			offset: 0,
			color: { type: "hsv", h: 1 / 24, s: 1, v: 0.2, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 1,
			color: { type: "hsv", h: 1 / 9, s: 0.3, v: 1, a: 1 },
			midpoint: 0.5,
		},
	],
	duotone: [
		{
			offset: 0,
			color: { type: "hsv", h: 41 / 66, s: 11 / 12, v: 0.6, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 1,
			color: { type: "hsv", h: 0.125, s: 0.8, v: 1, a: 1 },
			midpoint: 0.5,
		},
	],
	rainbow: [
		{
			offset: 0,
			color: { type: "hsv", h: 0, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 0.2,
			color: { type: "hsv", h: 1 / 6, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 0.4,
			color: { type: "hsv", h: 2 / 6, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 0.6,
			color: { type: "hsv", h: 3 / 6, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 0.8,
			color: { type: "hsv", h: 4 / 6, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
		{
			offset: 1,
			color: { type: "hsv", h: 5 / 6, s: 1, v: 1, a: 1 },
			midpoint: 0.5,
		},
	],
};

export const hkGradientMapFilter = defineFilter({
	abi: 1,
	id: "hk:gradient-map",
	params: {
		preset: p.choice({ options: PRESETS, default: "blackAndWhite" }),
		/** `ColorStop[]` as JSON. */
		colorStops: p.custom<string>({ createDefault: () => "[]" }),
		strength: p.number({ default: 1 }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	/** Two different presets have no gradient between them. */
	onInterpolateParams: (from, to, t, fallback) => {
		if (from.preset === to.preset) return fallback();
		return t < 0.5 ? from : to;
	},
	onAdjustColors: (params, adjustColor) => {
		const stops = parseColorStops(params.colorStops);
		if (stops.length === 0) return params;
		return {
			...params,
			colorStops: JSON.stringify(
				stops.map((stop) => ({ ...stop, color: adjustColor(stop.color) })),
			),
		};
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK GradientMap Filter",
					wgsl: HK_GRADIENT_MAP_SHADER,
				});
			},
			postProcess(io, { preset, colorStops, strength }) {
				// Valid stops take precedence over the preset.
				const customStops = parseCustomStops(colorStops);
				const usedPreset =
					customStops.length >= 2
						? "custom"
						: preset === "custom"
							? "blackAndWhite"
							: preset;
				const stops = new Float32Array(MAX_CUSTOM_STOPS * 4);
				customStops.forEach((stop, i) => {
					stops.set(stop, i * 4);
				});
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						preset: choiceIndex(PRESETS, usedPreset),
						strength,
						stopCount: customStops.length,
						stops,
					},
				});
			},
		};
	},
});

export type HKGradientMapParams = InferFilterParams<typeof hkGradientMapFilter>;
export interface HKGradientMapFilter extends Appearance<HKGradientMapParams> {
	processor: "hk:gradient-map";
}

/**
 * Parse the colorStops JSON into offset-sorted vec4 entries (rgb + offset),
 * capped at MAX_CUSTOM_STOPS. Returns [] for invalid JSON.
 */
function parseColorStops(json: string): ColorStop[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return [];
	}
	return Array.isArray(parsed) ? parsed.filter(isColorStopLike) : [];
}

function parseCustomStops(json: string): [number, number, number, number][] {
	return parseColorStops(json)
		.sort((a, b) => a.offset - b.offset)
		.slice(0, MAX_CUSTOM_STOPS)
		.map((stop) => {
			const c = colorToRawRGBA(stop.color);
			return [c.r, c.g, c.b, stop.offset];
		});
}

function isColorStopLike(value: unknown): value is ColorStop {
	if (typeof value !== "object" || value === null) return false;
	const stop = value as Partial<ColorStop>;
	return typeof stop.offset === "number" && stop.color != null;
}

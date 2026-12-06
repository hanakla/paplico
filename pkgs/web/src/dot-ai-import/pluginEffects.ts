import type { Filter } from "@paplico/core/schema";
import { createDefaultFilter } from "@/organisms/FilterPanel/createDefaultFilter";

/** A live effect of Illustrator or of a plugin, as an art style writes it. */
export interface AiPluginEffect {
	/** The name Illustrator or the plugin gives the effect. */
	id: string;
	/** The effect's settings, by the names Illustrator or the plugin gives them. */
	params: Settings;
}

type Settings = Record<string, unknown>;

/** How the settings of a plugin effect become those of a filter. */
interface Conversion {
	/** The filter that does what the effect does. */
	processor: string;
	/** What the plugin takes a setting to be when the file leaves it out. */
	defaults: Settings;
	/**
	 * The filter settings that are not the effect's setting of the same name,
	 * given the effect's settings with the plugin's defaults filled in.
	 */
	convert?(settings: Settings): Settings;
	/** The filter's opacity, when the effect sets one. */
	opacity?(settings: Settings): number;
}

/** The points in an inch, which a resolution in pixels per inch is measured against. */
const POINTS_PER_INCH = 72;

const BLACK = { r: 0, g: 0, b: 0, a: 1 };
const WHITE = { r: 1, g: 1, b: 1, a: 1 };

/** How a stop of a gradient map falls back to the plugin's black-to-white ramp. */
const BLACK_TO_WHITE: [color: string, position: number][] = [
	["hsv(0, 0%, 0%)", 0],
	["hsv(0, 0%, 100%)", 1],
];

const KIRAKIRA: Conversion = {
	processor: "hk:kirakira",
	defaults: {
		radius: 10,
		strength: 1,
		sparkle: 0.5,
		sparkleAlpha: true,
		blendOpacity: 1,
		makeOriginalTransparent: false,
		useCustomColor: false,
		customColor: WHITE,
	},
};

const PAPER_DEFAULTS: Settings = {
	paperType: "woodfree",
	beatingDegree: 0.7,
	fiberAmount: 1,
	fiberDarkness: 0.2,
	seed: 0,
	invert: false,
	lightingEnabled: true,
	lightIntensity: 0.5,
	lightAngle: 45,
	depthEffect: 0.5,
	surfaceRoughness: 0.3,
	maxFiberLength: 100,
};

/** The plugin's paper is plain: none of what the filter adds to it shows. */
const PLAIN_PAPER: Settings = {
	formationStrength: 0,
	laidLineStrength: 0,
	sheerness: 1,
};

/** The transform origins by the index of the effect's reference point, row by row. */
const TRANSFORM_ORIGINS = [
	"top-left",
	"top",
	"top-right",
	"left",
	"center",
	"right",
	"bottom-left",
	"bottom",
	"bottom-right",
];

/**
 * How many edges a path is taken to have when an effect counts per edge
 * what a filter counts over the whole path.
 */
const EDGES_PER_PATH = 4;

/** How a glow effect becomes the glow filter, glowing `glowType`. */
function glow(glowType: "inner" | "outer"): Conversion {
	return {
		processor: "hk:inner-glow",
		defaults: { blur: 5, opac: 1 },
		convert: (settings) => ({
			glowType,
			weight: number(settings.blur),
			glowColor: settings.color,
		}),
		opacity: (settings) => number(settings.opac),
	};
}

/**
 * Filters for Illustrator's own effects, by the name an art style files
 * the effect under. Each does about what the effect does, in its own terms.
 */
const NATIVE_CONVERSIONS: Record<string, Conversion> = {
	"Adobe PSL Gaussian Blur": {
		processor: "blur",
		defaults: { blur: 0, PrevDres: POINTS_PER_INCH },
		// The effect's radius is how far the blur spreads, in pixels of the
		// resolution its effects are drawn at. The filter's radius is twice
		// how far it spreads, in points.
		convert: ({ blur, PrevDres }) => ({
			radius:
				(2 * number(blur) * POINTS_PER_INCH) /
				(number(PrevDres) || POINTS_PER_INCH),
		}),
	},
	"Adobe Punk and Bloat": {
		processor: "pucker-bloat",
		defaults: { d_factor: 0 },
		// The effect sets a percentage, negative to pucker.
		convert: (settings) => ({ amount: number(settings.d_factor) / 100 }),
	},
	"Adobe Transform": {
		processor: "transform",
		defaults: {
			scaleH_Factor: 1,
			scaleV_Factor: 1,
			moveH_Pts: 0,
			moveV_Pts: 0,
			rotate_Degrees: 0,
			reflectX: 0,
			reflectY: 0,
			numCopies: 0,
			pinPoint: 4,
			randomize: 0,
			transformPatterns: 1,
			scaleLines: 1,
		},
		convert: (settings) => ({
			scaleX: number(settings.scaleH_Factor),
			scaleY: number(settings.scaleV_Factor),
			moveX: number(settings.moveH_Pts),
			moveY: number(settings.moveV_Pts),
			angle: number(settings.rotate_Degrees),
			reflectX: settings.reflectX === 1,
			reflectY: settings.reflectY === 1,
			copies: number(settings.numCopies),
			origin: TRANSFORM_ORIGINS[number(settings.pinPoint)] ?? "center",
			random: settings.randomize === 1,
			transformPatterns: settings.transformPatterns === 1,
			scaleStrokes: settings.scaleLines === 1,
		}),
	},
	"Adobe Zigzag": {
		processor: "zigzag",
		defaults: { amount: 0, ridges: 4, roundness: 0 },
		// The effect counts its ridges per edge, the filter over the path.
		convert: (settings) => ({
			amplitude: number(settings.amount),
			frequency: Math.max(1, number(settings.ridges)) * EDGES_PER_PATH,
			roundCorners: number(settings.roundness),
		}),
	},
	"Adobe Scribble Fill": {
		processor: "scribble",
		defaults: {
			Angle: 30,
			EdgeOverlap: 0,
			EdgeOverlapVariation: 0.5,
			StrokeWidth: 3,
			Scribbliness: 0.05,
			ScribbleVariation: 0,
			Spacing: 5,
			SpacingVariation: 0.5,
		},
		// The effect sets its curviness as a fraction, the filter as a percent.
		convert: (settings) => ({
			angle: number(settings.Angle),
			overlap: number(settings.EdgeOverlap),
			overlapVariation: number(settings.EdgeOverlapVariation),
			strokeWidth: number(settings.StrokeWidth),
			curviness: number(settings.Scribbliness) * 100,
			curvinessVariation: number(settings.ScribbleVariation) * 100,
			spacing: number(settings.Spacing),
			spacingVariation: number(settings.SpacingVariation),
		}),
	},
	"Adobe Roughen": {
		processor: "rough",
		defaults: { size: 0, dtal: 10, roundness: 0 },
		convert: (settings) => ({
			size: number(settings.size),
			detail: number(settings.dtal),
			roundCorners: number(settings.roundness),
		}),
	},
	"Adobe Inner Glow": glow("inner"),
	"Adobe Outer Glow": glow("outer"),
};

const CONVERSIONS: Record<string, Conversion> = {
	...NATIVE_CONVERSIONS,
	"bloom-v1": {
		processor: "hk:bloom",
		defaults: {
			threshold: 0.8,
			intensity: 1,
			radius: 10,
			blurStrength: 1,
			blendMode: "normal",
		},
	},
	"directional-blur-v1": {
		processor: "hk:directional-blur",
		defaults: {
			strength: 5,
			angle: 0,
			opacity: 100,
			blurMode: "both",
			originalEmphasis: 0,
			fadeOut: 0,
			fadeDirection: 0,
		},
		convert: ({ opacity }) => ({ opacity: number(opacity) / 100 }),
	},
	"gaussian-blur-v1": {
		processor: "blur",
		defaults: { radius: 10, sigma: 0.33 },
		// The plugin spreads by `radius * sigma`; the filter by half its radius.
		convert: ({ radius, sigma }) => ({
			radius: 2 * number(radius) * number(sigma),
		}),
	},
	"kirakira-blur-v1": KIRAKIRA,
	"kirakira-blur-v1.1": KIRAKIRA,
	"radial-rotation-directional-blur-v1": {
		processor: "hk:radial-rot-dir",
		defaults: {
			radialRate: 1,
			rotateAngle: 0,
			strength: 100,
			relativePos: 0,
			directionX: 0,
			directionY: 0,
			centerX: 0,
			centerY: 0,
			quality: 512,
		},
		// The plugin's center is an offset from the middle of the object in
		// points, which only the object's size turns into the filter's
		// fraction of it; the filter stays at the middle.
		convert: ({ radialRate, directionX, directionY }) => ({
			radialRate: 1 - number(radialRate),
			directionX: number(directionX) / 100,
			directionY: number(directionY) / 100,
			centerX: 0.5,
			centerY: 0.5,
		}),
	},
	"gradient-map": {
		processor: "hk:gradient-map",
		defaults: {
			preset: "custom",
			colorStops: JSON.stringify(BLACK_TO_WHITE),
			strength: 100,
		},
		convert: ({ colorStops, strength }) => ({
			colorStops: gradientMapStops(colorStops),
			strength: number(strength) / 100,
		}),
	},
	"posterization-v1": {
		processor: "hk:posterization",
		defaults: { levels: 8, strength: 1 },
	},
	// The plugin picks colors by a window of hue, saturation and brightness;
	// the filter by a distance from the source color, which stays the
	// filter's own.
	"color-replacement-v1": {
		processor: "hk:color-replacement",
		defaults: {
			sourceColor: { r: 0, g: 0, b: 1, a: 1 },
			replacementColor: { r: 1, g: 0, b: 0, a: 1 },
			preserveLuminance: true,
			mix: 1,
			featherEdges: 0.2,
			previewMask: false,
		},
	},
	"color-correction-v1": {
		processor: "hk:selective-correction",
		defaults: {
			blendMode: "normal",
			mix: 1,
			featherEdges: 0.2,
			previewMask: false,
			useCondition: false,
			targetHue: 0,
			hueRange: 180,
			saturationMin: 0,
			saturationMax: 1,
			brightnessMin: 0,
			brightnessMax: 1,
			hueShift: 0,
			saturationScale: 0,
			brightnessScale: 0,
			contrast: 0,
		},
		// The plugin counts both scales from 0; the filter from 1.
		convert: ({ saturationScale, brightnessScale }) => ({
			saturationScale: number(saturationScale) + 1,
			brightnessScale: number(brightnessScale) + 1,
			vibrance: 0,
		}),
	},
	"fluid-distortion-v1": {
		processor: "hk:fluid",
		defaults: {
			intensity: 20,
			speed: 0.5,
			scale: 3,
			turbulence: 0.3,
			colorShift: 0,
			padding: 0,
			timeSeed: 0,
		},
		// The plugin pads by what the distortion can reach on top of its
		// padding, and the pattern is laid over the padded area.
		convert: ({ intensity, scale, turbulence, colorShift, padding }) => ({
			padding: Math.max(
				5,
				number(padding) +
					(number(intensity) / 10) *
						(5 / Math.max(0.5, number(scale))) *
						(1 + 1.5 * number(turbulence)) +
					(number(colorShift) * number(intensity)) / 10,
			),
		}),
	},
	"glitch-effect-v1": {
		processor: "hk:glitch",
		defaults: {
			intensity: 0.5,
			slices: 20,
			colorShift: 1,
			angle: 0,
			bias: 0,
			seed: 0,
		},
		// The plugin's angle is in half turns.
		convert: ({ angle }) => ({ angle: degrees(number(angle) * 180) }),
	},
	"spraying-filter-v1": {
		processor: "hk:spraying",
		defaults: { strength: 5, seed: 12_345, blockSize: 1 },
	},
	"turbulence-displacement-v1": {
		processor: "hk:turbulence",
		defaults: {
			scale: 30,
			octaves: 4,
			seed: 0,
			displacementX: 50,
			displacementY: 50,
			displacementMode: "cartesian",
			edgeMode: "clamp",
			opacity: 100,
		},
		// The plugin divides its percentage by 100 twice before mixing.
		convert: ({ opacity }) => ({ opacity: number(opacity) / 10_000 }),
	},
	"wave-distortion-v1": {
		processor: "hk:wave",
		defaults: {
			amplitude: 50,
			frequency: 5,
			angleValue: 0,
			crossWave: false,
			time: 0,
		},
	},
	"husky-effect-v1": {
		processor: "hk:husky",
		defaults: {
			angle: 0,
			horizontalEnabled: true,
			verticalEnabled: true,
			blurIntensity: 0.5,
			bleedIntensity: 0.5,
			randomSeed: 0.5,
		},
		// The plugin never hands its largest offset to its shader, so nothing
		// is offset.
		convert: () => ({ maxOffset: 0, breathiness: 0, melt: 0 }),
	},
	kaleidoscope: {
		processor: "hk:kaleidoscope",
		defaults: {
			pattern: "triangular",
			segments: 6,
			rotation: 0,
			centerX: 0.5,
			centerY: 0.5,
			zoom: 1,
			distortion: 0,
			complexity: 0.5,
			colorShift: 0,
			cellEffect: 0,
			cellSize: 0.2,
			blendMode: "normal",
			padding: 0,
		},
	},
	// The plugin only compares each pixel with its neighbor once, which is
	// the first stage of the filter's sort.
	"bitonic-pixel-sort": {
		processor: "hk:pixel-sort",
		defaults: { direction: "horizontal", strength: 0.5, invertLight: false },
		convert: ({ direction, strength, invertLight }) => ({
			angle: direction === "vertical" ? 90 : 0,
			strength: number(strength) === 0 ? 0 : 0.01,
			ascending: invertLight !== true,
			thresholdMin: 0,
			thresholdMax: 1,
		}),
	},
	"brush-stroke-v1": {
		processor: "hk:blush-stroke",
		defaults: {
			angle: 45,
			brushSize: 10,
			strokeLength: 25,
			strokeDensity: 1,
			randomStrength: 0.5,
			randomSeed: 12_345,
			blendWithOriginal: 0,
		},
		convert: ({ blendWithOriginal }) => ({
			blendWithOriginal: number(blendWithOriginal) / 100,
		}),
	},
	"chromatic-aberration-v1": {
		processor: "hk:chromatic-aberration",
		defaults: {
			colorMode: "rgb",
			shiftType: "move",
			strength: 1,
			angle: 0,
			opacity: 100,
			blendMode: "under",
			useFocusPoint: false,
			focusPointX: 0.5,
			focusPointY: 0.5,
			focusGradient: 0.5,
		},
		// The filter shifts red the other way along an axis that runs the
		// other way up.
		convert: ({ angle, opacity }) => ({
			angle: degrees(180 - number(angle)),
			opacity: number(opacity) / 100,
		}),
	},
	"comic-tone-v1": {
		processor: "hk:comic-tone",
		defaults: {
			toneType: "dot",
			colorMode: "original",
			size: 3,
			spacing: 10,
			angle: 45,
			threshold: 1,
			reversePattern: false,
			showOriginalUnderDots: true,
			useLuminance: true,
			luminanceStrength: 0.5,
			invertDotSize: false,
			toneColor: BLACK,
		},
	},
	"halftone-effect-v1": {
		processor: "hk:halftone",
		defaults: { size: 4, angle: 0, placementPattern: "grid", color: BLACK },
		convert: () => ({ invertDotSize: false, opaqueOnly: false }),
	},
	"inner-glow-effect-v1": {
		processor: "hk:inner-glow",
		defaults: { glowType: "outer", glowColor: { r: 1, g: 0, b: 0, a: 1 } },
		// The plugin's weight never reaches its shader, so it draws no glow.
		// Its "inner" is the side the filter calls outer.
		convert: ({ glowType }) => ({
			glowType: glowType === "inner" ? "outer" : "inner",
			weight: 0,
		}),
	},
	"outline-effect-morphology-v1": {
		processor: "hk:outline",
		defaults: { thickness: 5, color: BLACK, opacity: 100 },
		// The plugin's outline is a blur cut off at a threshold, which reaches
		// about three quarters of its thickness, and it leaves the color's
		// alpha out.
		convert: ({ thickness, color, opacity }) => ({
			thickness: number(thickness) * 0.76,
			color: { ...(isChannels(color) ? color : BLACK), a: 1 },
			opacity: number(opacity) / 100,
		}),
	},
	"vhs-interlace-effect-v1": {
		processor: "hk:vhs-interlace",
		defaults: {
			intensity: 1,
			noise: 0.2,
			noiseDistortion: 0,
			colorShift: 2,
			scanlines: 0.5,
			interlaceGap: 2,
			brightnessJitter: 0.1,
			trackingError: 0.5,
			verticalJitter: 0.05,
			tilt: 0,
			randomSeed: 0.5,
			enableVHSColor: true,
			vhsColor: { r: 0.9, g: 0.7, b: 0.8, a: 0.3 },
			applyToTransparent: true,
		},
		// The plugin shifts red by five points for each unit; the filter
		// delays color by 300. What the filter adds to the plugin's effect is
		// turned off.
		convert: ({ colorShift }) => ({
			colorShift: (number(colorShift) * 5) / 300,
			generation: 1,
			chromaBleed: 0,
			lumaSoftness: 0,
			ringing: 0,
			lineJitter: 0,
			headSwitching: 0,
			chromaNoise: 0,
			dropouts: 0,
			combing: 0,
			blackLift: 0,
			desaturation: 0,
		}),
	},
	"paper-texture-generator-v1": {
		processor: "hk:paper-v2",
		defaults: PAPER_DEFAULTS,
		convert: () => PLAIN_PAPER,
	},
	"paper-texture-generator-v2": {
		processor: "hk:paper-v2",
		defaults: PAPER_DEFAULTS,
		convert: () => PLAIN_PAPER,
	},
};

/** Whether a filter does what the plugin effect named `id` does. */
export function isConvertiblePluginEffect(id: string): boolean {
	return id in CONVERSIONS;
}

/**
 * The filter that does what `effect` does, or undefined when there is none.
 * The filter keeps its own default for a setting the effect does not have.
 */
export function pluginEffectFilter({
	id,
	params,
}: AiPluginEffect): Filter | undefined {
	const conversion = CONVERSIONS[id];
	const filter = conversion && createDefaultFilter(conversion.processor);
	if (!filter) return undefined;
	const settings = { ...conversion.defaults, ...params };
	const converted = { ...settings, ...conversion.convert?.(settings) };
	return {
		...filter,
		opacity: conversion.opacity?.(settings) ?? 1,
		blendMode: "normal",
		paramData: {
			...filter.paramData,
			params: Object.fromEntries(
				Object.entries(filter.paramData.params).map(([key, fallback]) => [
					key,
					settingOf(converted[key], fallback),
				]),
			),
		},
	};
}

/** `value` in the form of `fallback`, or `fallback` when it has another form. */
function settingOf(value: unknown, fallback: unknown): unknown {
	if (typeof value === typeof fallback && typeof value !== "object") {
		return value;
	}
	// The plugin writes a color as its channels alone.
	if (isChannels(value) && isChannels(fallback)) {
		return { ...fallback, r: value.r, g: value.g, b: value.b, a: value.a };
	}
	return fallback;
}

function isChannels(
	value: unknown,
): value is { r: number; g: number; b: number; a: number } {
	return (
		typeof value === "object" &&
		value !== null &&
		["r", "g", "b", "a"].every(
			(channel) =>
				typeof (value as Record<string, unknown>)[channel] === "number",
		)
	);
}

function number(value: unknown): number {
	return typeof value === "number" ? value : 0;
}

/** `angle` within one turn, in degrees. */
function degrees(angle: number): number {
	return ((angle % 360) + 360) % 360;
}

/**
 * The stops of a gradient map in the form the filter keeps them. The plugin
 * keeps them as JSON pairs of an `hsv(h, s%, v%)` color and a position.
 */
function gradientMapStops(json: unknown): string {
	const stops = pluginStops(json)
		.map(([color, offset]) => ({
			offset,
			color: { type: "rgb", ...hsvToRgb(color), a: 1 },
			midpoint: 0.5,
		}))
		.toSorted((a, b) => a.offset - b.offset);
	// The filter needs two stops; the plugin fills everything with its one.
	const [only] = stops;
	return JSON.stringify(
		stops.length === 1
			? [
					{ ...only, offset: 0 },
					{ ...only, offset: 1 },
				]
			: stops,
	);
}

function pluginStops(json: unknown): typeof BLACK_TO_WHITE {
	try {
		const stops: unknown = JSON.parse(typeof json === "string" ? json : "");
		const isStops =
			Array.isArray(stops) &&
			stops.every(
				(stop) =>
					Array.isArray(stop) &&
					typeof stop[0] === "string" &&
					typeof stop[1] === "number",
			);
		return isStops && stops.length > 0 ? stops : BLACK_TO_WHITE;
	} catch {
		return BLACK_TO_WHITE;
	}
}

/** The color an `hsv(h, s%, v%)` names; black when it is written otherwise. */
function hsvToRgb(color: string): { r: number; g: number; b: number } {
	const match = /^hsv\((\d+),\s*(\d+)%,\s*(\d+)%\)$/.exec(color);
	if (!match) return { r: 0, g: 0, b: 0 };
	const [hue, saturation, value] = match.slice(1).map(Number);
	const channel = (n: number) => {
		const k = (n + hue / 60) % 6;
		return (
			(value / 100) *
			(1 - (saturation / 100) * Math.max(0, Math.min(k, 4 - k, 1)))
		);
	};
	return { r: channel(5), g: channel(3), b: channel(1) };
}

import type { ConvertToShapeParams } from "@paplico/core/filters";
import type {
	RGBColor,
	StrokeAlign,
	StrokeWidthPoint,
} from "@paplico/core/schema";
import type { AiColors } from "./color";
import {
	numbersOf,
	type Operand,
	type Operation,
	stringOf,
} from "./parse/operators";
import type { AiStyleDefinition, AiStyleFilter } from "./parse/setup";
import {
	type AiPluginEffect,
	isConvertiblePluginEffect,
} from "./pluginEffects";

/**
 * One entry in the stack an art style paints its object with: a fill, a
 * stroke, or the object's own contents, which for text are its characters.
 */
export interface AiStylePaint {
	strokeWidths?: StrokeWidthPoint[];
	kind: "fill" | "stroke" | "contents";
	/** The operators that set the paint, as the art would write them. */
	operations: Operation[];
	opacity: number;
	/** The blend mode's number, as the `Xy` operator carries it. */
	blendMode: number;
	/** Geometry effects applied before this paint. */
	geometryEffects?: AiGeometryEffect[];
	/** Effects applied to the rendered paint. */
	pluginEffects?: AiPluginEffect[];
	/** Where a stroke sits on closed sub-paths; centered when absent. */
	align?: StrokeAlign;
}

export type AiGeometryEffect =
	| { kind: "path-offset"; params: AiPathOffset }
	| { kind: "convert-to-shape"; params: ConvertToShapeParams };

/** A path offset effect: how far the outline moves outward, and its corners. */
export interface AiPathOffset {
	distance: number;
	join: "round" | "bevel" | "miter";
	miterLimit: number;
}

/** A drop shadow effect an art style casts from its whole object. */
export interface AiDropShadow {
	/** Where the shadow lies from the object, with y running up. */
	offsetX: number;
	offsetY: number;
	blur: number;
	opacity: number;
	color: RGBColor;
	/** The blend mode's number, as the `Xy` operator carries it. */
	blendMode: number;
}

/** A named art style, as the paints and filters that draw it. */
export interface AiStyle {
	/** Its front fill, when that is a color. */
	fill?: RGBColor;
	/** Its front fill, when that is a gradient laid across the object. */
	gradient?: { name: string; angle: number };
	/** What it paints, from the front entry to the back one. */
	paints: AiStylePaint[];
	/** The drop shadows it casts from the whole object. */
	dropShadows: AiDropShadow[];
	/** The 3D rotation it turns the whole object by. */
	rotation3d?: AiRotation3D;
	/** The plugin effects it puts on the whole object that a filter can do. */
	pluginEffects: AiPluginEffect[];
	/** The transparency it gives the whole object. */
	blend?: AiStyleFilter["blend"];
}

/** A 3D rotate effect: the turn around each axis, and the camera's field of view. */
export interface AiRotation3D {
	/** Degrees around the axis across the page, the one down the page and the one out of it. */
	x: number;
	y: number;
	z: number;
	/** The field of view in degrees; 0 looks without perspective. */
	perspective: number;
}

const STYLE_CONTAINERS = ["Chain Style Filter", "Stack Style Filter"];
const STROKE_STYLE = "Stroke Style Filter";
/** A stroke moved fully inside or outside its path, as `StrokeOffsetInside` says. */
const STROKE_OFFSET = "Adobe Stroke Offset";
/**
 * Brushes, which draw a stroke along the path in a way no filter can. Each
 * holds the stroke's paint, which draws it as a plain stroke.
 */
const STYLE_BRUSHES = [
	"Adobe Calligraphic Brush Tool",
	"Adobe ArtOnPath Brush Tool",
	"Adobe Scatter Brush Tool",
	"Adobe dBrush Brush Tool",
];
const STYLE_PAINTERS = [
	"Fill Style Filter",
	STROKE_STYLE,
	STROKE_OFFSET,
	...STYLE_BRUSHES,
];
const STYLE_CONTENTS = "Conduit Filter";
const STYLE_BLEND = "Blend Style Filter";
const PLUGIN_EFFECT_ID = "AiDeno.effectId";
const PLUGIN_EFFECT_PARAMS = "AiDeno.params";
const STYLE_PATH_OFFSET = "Adobe Offset Path";
const STYLE_SHAPE = "Adobe Shape Effects";
const STYLE_DROP_SHADOW = "Adobe Drop Shadow";
const STYLE_3D = "Adobe 3D Effect";

/** `effectStyle` of a 3D effect that only rotates, as opposed to extruding or revolving. */
const ROTATE_3D = 2;

const BLACK: RGBColor = { type: "rgb", r: 0, g: 0, b: 0, a: 1 };

/** Joins by the number a path offset effect gives them. */
const OFFSET_JOINS = ["round", "bevel", "miter"] as const;

/** Operators that set the fill color. */
const COLOR_OPERATORS = ["g", "k", "x", "Xa", "Xx"];

/** Operators of a style's fill or stroke that choose what it paints with. */
const STYLE_PAINT_SOURCES = {
	fill: [...COLOR_OPERATORS, "p", "Bg"],
	stroke: ["G", "K", "X", "XA", "XX", "P", "Bg"],
};

/** Operators that lay out a gradient after its `Bg`, for the paint `Bb` selects. */
const GRADIENT_OPERATORS = new Set(["Bg", "Bh", "Xm", "Bm", "Bc"]);

/** Operators that set how a stroke is drawn. */
const STROKE_SETTINGS = new Set(["w", "J", "j", "M", "d"]);

/** The paints and filters that draw the art style `definition` describes. */
export function styleOf(
	definition: AiStyleDefinition,
	colors: AiColors,
): AiStyle {
	const style: AiStyle =
		definition.kind === "simple"
			? {
					paints: simplePaintsOf(definition.operations),
					dropShadows: [],
					pluginEffects: [],
				}
			: {
					paints: paintsOf(definition.filter, colors, true),
					dropShadows: dropShadowsOf(definition.filter, colors),
					rotation3d: rotation3dOf(definition.filter),
					pluginEffects: definition.filter.children.flatMap((child) =>
						child.isVisible ? (pluginEffectOf(child, colors) ?? []) : [],
					),
					blend: blendOf(definition.filter),
				};
	// A simple style's fill color is its first, whether `Xd` paints with it or not.
	const front =
		definition.kind === "simple"
			? definition.operations
			: (style.paints.find(({ kind }) => kind === "fill")?.operations ?? []);
	const color = front.find(({ operator }) =>
		COLOR_OPERATORS.includes(operator),
	);
	const gradient = front.find(({ operator }) => operator === "Bg");
	style.fill = color && colors.fromOperands(color.operands);
	style.gradient = gradient && gradientOf(gradient.operands);
	return style;
}

/** The gradient a `Bg` names, with the angle it lays the gradient at. */
function gradientOf(operands: Operand[]): AiStyle["gradient"] {
	const name = stringOf(operands);
	return name === undefined
		? undefined
		: { name, angle: numbersOf(operands)[3] ?? 0 };
}

/**
 * What a simple style paints, from the front entry to the back one: its
 * stroke over its fill, each when `Xd` turns it on and it names a paint. A
 * gradient between `Bb` and `BB` goes to the paint `Bb` selects.
 */
function simplePaintsOf(operations: Operation[]): AiStylePaint[] {
	const paints = { fill: [] as Operation[], stroke: [] as Operation[] };
	let target: "fill" | "stroke" = "fill";
	let strokes = false;
	let fills = false;
	for (const operation of operations) {
		const { operator, operands } = operation;
		const [first, second] = numbersOf(operands);
		if (operator === "Bb") target = first === 1 ? "stroke" : "fill";
		else if (operator === "BB") target = "fill";
		else if (operator === "Xd") {
			strokes = first === 1;
			fills = second === 1;
		} else if (GRADIENT_OPERATORS.has(operator)) paints[target].push(operation);
		else if (
			STYLE_PAINT_SOURCES.stroke.includes(operator) ||
			STROKE_SETTINGS.has(operator)
		) {
			paints.stroke.push(operation);
		} else if (STYLE_PAINT_SOURCES.fill.includes(operator))
			paints.fill.push(operation);
	}
	return (["stroke", "fill"] as const)
		.filter((kind) => (kind === "stroke" ? strokes : fills))
		.filter((kind) =>
			paints[kind].some(({ operator }) =>
				STYLE_PAINT_SOURCES[kind].includes(operator),
			),
		)
		.map((kind) => ({
			kind,
			operations: paints[kind],
			opacity: 1,
			blendMode: 0,
		}));
}

/** What a style filter paints, from the front entry to the back one. */
function paintsOf(
	filter: AiStyleFilter,
	colors: AiColors,
	isOutermost = false,
): AiStylePaint[] {
	if (!filter.isVisible) return [];

	if (filter.name === STYLE_CONTENTS) {
		return [{ kind: "contents", operations: [], opacity: 1, blendMode: 0 }];
	}
	if (filter.name !== undefined && STYLE_PAINTERS.includes(filter.name)) {
		const { paint } = filter;
		if (!paint) return [];
		const sources = STYLE_PAINT_SOURCES[paint.kind];
		const align: StrokeAlign | undefined =
			filter.name === STROKE_OFFSET
				? filter.settings.get("StrokeOffsetInside") === 1
					? "inside"
					: "outside"
				: undefined;
		// A fill or stroke set to none names nothing to paint with.
		const strokeWidths =
			paint.kind === "stroke" ? strokeWidthsOf(filter) : undefined;
		return paint.operations.some(({ operator }) => sources.includes(operator))
			? [
					{
						...paint,
						opacity: 1,
						blendMode: 0,
						...(align && { align }),
						...(strokeWidths && { strokeWidths }),
					},
				]
			: [];
	}
	if (filter.name === undefined || !STYLE_CONTAINERS.includes(filter.name)) {
		return [];
	}

	const isChain = filter.name === "Chain Style Filter";
	const pathOffset = isChain ? pathOffsetOf(filter) : undefined;
	const shapeConversion = isChain ? shapeConversionOf(filter) : undefined;
	const effects = filter.children.flatMap<AiGeometryEffect>((child) => {
		if (!child.isVisible) return [];
		if (child.name === STYLE_PATH_OFFSET && pathOffset)
			return [{ kind: "path-offset" as const, params: pathOffset }];
		if (child.name === STYLE_SHAPE && shapeConversion)
			return [{ kind: "convert-to-shape" as const, params: shapeConversion }];
		return [];
	});
	const pluginEffects =
		isChain && !isOutermost
			? filter.children.flatMap((child) =>
					child.isVisible ? (pluginEffectOf(child, colors) ?? []) : [],
				)
			: [];
	const paints = filter.children
		.flatMap((child) => paintsOf(child, colors))
		.map((paint) =>
			paint.kind !== "contents" && (effects.length || pluginEffects.length)
				? {
						...paint,
						geometryEffects: [...(paint.geometryEffects ?? []), ...effects],
						pluginEffects: [...(paint.pluginEffects ?? []), ...pluginEffects],
					}
				: paint,
		);
	// A chain ends in the transparency of what it holds. The outermost
	// chain's is the object's own.
	const blend = isChain && !isOutermost ? blendOf(filter) : undefined;
	if (!blend) return paints;
	return paints.map((paint) => ({
		...paint,
		opacity: paint.opacity * blend.opacity,
		blendMode: paint.blendMode || blend.blendMode,
	}));
}

/** The transparency a chain ends in. */
function blendOf(chain: AiStyleFilter): AiStyleFilter["blend"] {
	return chain.children.find(({ name }) => name === STYLE_BLEND)?.blend;
}

/**
 * The effect `filter` is, when a filter can do what it does: one of
 * Illustrator's own, filed under its name with its settings, or a plugin's,
 * whose plugin files the effect's name and its settings, as JSON, with the
 * filter.
 */
function pluginEffectOf(
	filter: AiStyleFilter,
	colors: AiColors,
): AiPluginEffect | undefined {
	// Illustrator's own effects file their settings by name.
	if (filter.name && isConvertiblePluginEffect(filter.name)) {
		return {
			id: filter.name,
			params: {
				...Object.fromEntries(filter.settings),
				color:
					filter.colorOperands && colors.fromOperands(filter.colorOperands),
			},
		};
	}
	const id = filter.texts.get(PLUGIN_EFFECT_ID);
	const json = filter.texts.get(PLUGIN_EFFECT_PARAMS);
	if (id === undefined || json === undefined) return undefined;
	if (!isConvertiblePluginEffect(id)) return undefined;
	try {
		const params: unknown = JSON.parse(json);
		return typeof params === "object" && params !== null
			? { id, params: params as AiPluginEffect["params"] }
			: undefined;
	} catch {
		return undefined;
	}
}

/** The drop shadows the outermost filter of a style casts from its object. */
function dropShadowsOf(
	outermost: AiStyleFilter,
	colors: AiColors,
): AiDropShadow[] {
	return outermost.children
		.filter(({ name, isVisible }) => isVisible && name === STYLE_DROP_SHADOW)
		.map(({ settings, colorOperands }) => ({
			offsetX: settings.get("horz") ?? 0,
			// The effect counts down the page; the art's y runs up.
			offsetY: -(settings.get("vert") ?? 0),
			blur: settings.get("blur") ?? 0,
			opacity: settings.get("opac") ?? 1,
			// The effect paints with its color, or darkens what is under it.
			color:
				(settings.get("csrc") ?? 0) === 0 && colorOperands
					? colors.fromOperands(colorOperands)
					: BLACK,
			blendMode: settings.get("blnd") ?? 0,
		}));
}

/** The 3D rotate effect the outermost filter of a style turns its object by. */
function rotation3dOf(outermost: AiStyleFilter): AiRotation3D | undefined {
	const effect = outermost.children.find(
		(child) => child.isVisible && isRotate3d(child),
	);
	if (!effect) return undefined;
	const { settings } = effect;
	return {
		x: settings.get("rotX") ?? 0,
		y: settings.get("rotY") ?? 0,
		z: settings.get("rotZ") ?? 0,
		perspective: settings.get("cameraPerspective") ?? 0,
	};
}

function isRotate3d({ name, settings }: AiStyleFilter): boolean {
	return name === STYLE_3D && settings.get("effectStyle") === ROTATE_3D;
}

function shapeConversionOf(
	chain: AiStyleFilter,
): ConvertToShapeParams | undefined {
	const effects = chain.children.filter(
		({ name, isVisible }) => isVisible && name === STYLE_SHAPE,
	);
	if (effects.length !== 1) return undefined;
	const settings = effects[0].settings;
	const shape = settings.get("Shape") ?? 0;
	if (shape < 0 || shape > 2 || !Number.isInteger(shape)) return undefined;
	const absolute = settings.get("Absolute") === 1;
	return {
		shape: shape === 2 ? "ellipse" : "rectangle",
		sizeMode: absolute ? "absolute" : "relative",
		width: absolute
			? (settings.get("AbsWidth") ?? 36)
			: (settings.get("RelWidth") ?? 18) * 2,
		height: absolute
			? (settings.get("AbsHeight") ?? 36)
			: (settings.get("RelHeight") ?? 18) * 2,
		cornerRadius: shape === 1 ? (settings.get("CornerRadius") ?? 9) : 0,
	};
}

/** The one path offset effect of a chain, which moves what the chain paints. */
function pathOffsetOf(chain: AiStyleFilter): AiPathOffset | undefined {
	const effects = chain.children.filter(
		({ name, isVisible }) => isVisible && name === STYLE_PATH_OFFSET,
	);
	const distance = effects[0]?.settings.get("ofst");
	if (effects.length !== 1 || !distance) return undefined;
	return {
		distance,
		join: OFFSET_JOINS[effects[0].settings.get("jntp") ?? 2] ?? "miter",
		miterLimit: effects[0].settings.get("mlim") ?? 4,
	};
}

function strokeWidthsOf(filter: AiStyleFilter): AiStylePaint["strokeWidths"] {
	const positions = filter.arrays?.get("BSVariableWidthTValuesArray");
	const centered = filter.arrays?.get("BSCenteredWidthsArray");
	const left = filter.arrays?.get("BSLeftWidthsArray");
	const right = filter.arrays?.get("BSRightWidthsArray");
	if (
		!positions?.length ||
		!positions.every(
			(t, index) =>
				Number.isFinite(t) &&
				t >= 0 &&
				t <= 1 &&
				(index === 0 || t > positions[index - 1]),
		)
	)
		return undefined;
	if (
		centered?.length === positions.length &&
		centered.every(Number.isFinite)
	) {
		return positions.map((t, index) => ({
			t,
			side1: centered[index],
			side2: centered[index],
		}));
	}
	if (
		left?.length !== positions.length ||
		right?.length !== positions.length ||
		!left.every(Number.isFinite) ||
		!right.every(Number.isFinite)
	)
		return undefined;
	return positions.map((t, index) => ({
		t,
		side1: 2 * left[index],
		side2: 2 * right[index],
	}));
}

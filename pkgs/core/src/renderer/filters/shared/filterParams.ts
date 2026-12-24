import { type Color, colorToRawRGBA, toRGBColor } from "../../../schema";
import { lerpOptionalRGBColor } from "../../../utils/color";
import { lerp } from "../../../utils/math";

/**
 * How the values of a number change when the element is resized. `world` takes
 * the geometric mean of both axes; `world-x` and `world-y` follow one axis.
 */
export type ParamSpace = "world" | "world-x" | "world-y";

/** What a field becomes between two blend keys. `step` switches halfway, and
 *  `keep` holds the value of the first key. */
type DiscreteInterpolation = "step" | "keep";

export interface NumberParam {
	readonly kind: "number";
	/** Value of a filter that was just added. */
	readonly default: number;
	/** Value for documents saved before the field existed. Declare it when
	 *  `default` would change how those look. */
	readonly missing?: number;
	/** Range of the slider thumb. A number input accepts values beyond it. */
	readonly slider?: readonly [min: number, max: number];
	/** Bounds of the values that the filter can accept. Declare one only when
	 *  the filter forbids what lies past it. An update of the parameters stops
	 *  at them; a value that is only read stays as it was saved. */
	readonly min?: number;
	readonly max?: number;
	/** Unset for a number without a length, such as a ratio or an angle. */
	readonly space?: ParamSpace;
	/** Round the number whenever it is updated, scaled, or interpolated. */
	readonly integer?: boolean;
	readonly interpolate?: "linear" | DiscreteInterpolation;
}

/** A field that documents may lack. A new filter starts without it. */
export interface OptionalParam<
	F extends NumberParam | ColorParam | CustomParam<unknown>,
> {
	readonly kind: "optional";
	/** Its value for a missing field stands in while two keys blend. */
	readonly field: F;
}

export interface ColorParam {
	readonly kind: "color";
	readonly default: Color;
}

export interface BooleanParam {
	readonly kind: "boolean";
	readonly default: boolean;
	readonly interpolate?: DiscreteInterpolation;
}

export interface ChoiceParam<T extends string> {
	readonly kind: "choice";
	readonly options: readonly T[];
	readonly default: T;
	/** Value for documents saved before the field existed. */
	readonly missing?: T;
	readonly interpolate?: DiscreteInterpolation;
}

/** Structured data that only the filter understands. */
export interface CustomParam<T> {
	readonly kind: "custom";
	readonly createDefault: () => T;
	readonly interpolate?: DiscreteInterpolation;
}

export type FilterParamField =
	| NumberParam
	| ColorParam
	| BooleanParam
	| ChoiceParam<string>
	| CustomParam<unknown>
	| OptionalParam<NumberParam | ColorParam | CustomParam<unknown>>;

export type FilterParamSchema = Readonly<Record<string, FilterParamField>>;

type FieldValue<F> =
	F extends OptionalParam<infer Inner>
		? FieldValue<Inner>
		: F extends NumberParam
			? number
			: F extends ColorParam
				? Color
				: F extends BooleanParam
					? boolean
					: F extends ChoiceParam<infer T>
						? T
						: F extends CustomParam<infer T>
							? T
							: never;

type OptionalKeys<S> = {
	[K in keyof S]: S[K] extends { readonly kind: "optional" } ? K : never;
}[keyof S];

/** The parameters that a filter works with. */
export type FilterParamValues<S extends FilterParamSchema> = {
	-readonly [K in Exclude<keyof S, OptionalKeys<S>>]: FieldValue<S[K]>;
} & {
	-readonly [K in OptionalKeys<S>]?: FieldValue<S[K]>;
};

type MissableKeys<S> = {
	[K in keyof S]: S[K] extends { readonly missing: number | string }
		? K
		: never;
}[keyof S];

/** The parameters as documents hold them: fields that declare `missing` may be
 *  absent. */
export type SavedFilterParams<S extends FilterParamSchema> = Omit<
	FilterParamValues<S>,
	MissableKeys<S>
> &
	Partial<
		Pick<FilterParamValues<S>, MissableKeys<S> & keyof FilterParamValues<S>>
	>;

/** Builders of the fields of a filter's parameters. */
export const p = {
	number: <const O extends Omit<NumberParam, "kind">>(
		options: O,
	): O & { readonly kind: "number" } => ({ kind: "number", ...options }),
	/** Seed of a random sequence. A blended seed would reshuffle every
	 *  intermediate shape, so it is never mixed. */
	seed: <const O extends Pick<NumberParam, "default" | "missing">>(
		options: O,
	): O & {
		readonly kind: "number";
		readonly integer: true;
		readonly interpolate: "keep";
	} => ({ kind: "number", integer: true, interpolate: "keep", ...options }),
	color: (options: Omit<ColorParam, "kind">): ColorParam => ({
		kind: "color",
		...options,
	}),
	boolean: (options: Omit<BooleanParam, "kind">): BooleanParam => ({
		kind: "boolean",
		...options,
	}),
	choice: <
		const T extends string,
		const O extends { readonly missing?: NoInfer<T> } = object,
	>(
		options: Omit<ChoiceParam<T>, "kind" | "missing"> & O,
	): ChoiceParam<T> & O => ({ kind: "choice", ...options }),
	custom: <T>(options: Omit<CustomParam<T>, "kind">): CustomParam<T> => ({
		kind: "custom",
		...options,
	}),
	optional: <F extends NumberParam | ColorParam | CustomParam<unknown>>(
		field: F,
	): OptionalParam<F> => ({ kind: "optional", field }),
};

/** The parameters of a filter that was just added. */
export function createDefaultParams<S extends FilterParamSchema>(
	schema: S,
): FilterParamValues<S> {
	return mapFields(schema, getDefaultValue) as FilterParamValues<S>;
}

/** What a field of a filter that was just added holds. */
export function getDefaultValue(field: FilterParamField): unknown {
	switch (field.kind) {
		case "optional":
			return undefined;
		case "custom":
			return field.createDefault();
		default:
			return field.default;
	}
}

/** What stands in for a field that a document lacks. */
export function getFallbackValue(field: FilterParamField): unknown {
	return field.kind === "number" || field.kind === "choice"
		? (field.missing ?? field.default)
		: getDefaultValue(field);
}

/**
 * Bring updated parameters to what the filter accepts: fill the missing
 * fields, round whole numbers, and stop at the bounds the filter declares. The
 * slider range is no bound. Keys that the schema does not know stay.
 */
export function normalizeParams<P extends object>(
	schema: FilterParamSchema,
	params: P,
): P {
	const normalized: Record<string, unknown> = {};
	for (const [key, declared] of Object.entries(schema)) {
		const field = unwrapOptional(declared);
		const value = readParam(params, key) ?? getFallbackValue(declared);
		if (value === undefined) continue;
		normalized[key] =
			field.kind === "number" ? normalizeNumber(field, value as number) : value;
	}
	return { ...params, ...normalized };
}

/** Index of `value` for a shader, or 0 for a value that `options` lacks. */
export function choiceIndex<T extends string>(
	options: readonly T[],
	value: T,
): number {
	return Math.max(0, options.indexOf(value));
}

/** Scale the lengths in `params` by how much their element was resized. Keys
 *  that the schema does not know stay as they are. */
export function scaleParams<P extends object>(
	schema: FilterParamSchema,
	params: P,
	[scaleX, scaleY]: readonly [number, number],
): P {
	const factors: Record<ParamSpace, number> = {
		world: Math.sqrt(Math.abs(scaleX * scaleY)),
		"world-x": scaleX,
		"world-y": scaleY,
	};
	const scaled: Record<string, unknown> = {};
	for (const [key, declared] of Object.entries(schema)) {
		const field = unwrapOptional(declared);
		const value = readParam(params, key);
		if (field.kind !== "number" || !field.space) continue;
		if (typeof value !== "number") continue;
		scaled[key] = roundIfInteger(field, value * factors[field.space]);
	}
	return { ...params, ...scaled };
}

export function interpolateParams<S extends FilterParamSchema>(
	schema: S,
	from: object,
	to: object,
	t: number,
): FilterParamValues<S> {
	return mapFields(schema, (field, key) =>
		interpolateField(field, readParam(from, key), readParam(to, key), t),
	) as FilterParamValues<S>;
}

export function adjustParamColors<P extends object>(
	schema: FilterParamSchema,
	params: P,
	adjustColor: (color: Color) => Color,
): P {
	const adjusted: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(schema)) {
		const value = readParam(params, key);
		if (unwrapOptional(field).kind !== "color" || !value) continue;
		adjusted[key] = adjustColor(value as Color);
	}
	return { ...params, ...adjusted };
}

function interpolateField(
	declared: FilterParamField,
	from: unknown,
	to: unknown,
	t: number,
): unknown {
	const field = unwrapOptional(declared);
	if (field.kind === "color") {
		if (!from && !to) return undefined;
		return lerpOptionalRGBColor(
			toRGBColor(colorToRawRGBA((from as Color | undefined) ?? field.default)),
			toRGBColor(colorToRawRGBA((to as Color | undefined) ?? field.default)),
			t,
		);
	}
	if (declared.kind === "optional" && from == null && to == null) {
		return undefined;
	}
	const interpolation =
		field.interpolate ?? (field.kind === "number" ? "linear" : "step");
	if (interpolation === "keep") return from;
	if (interpolation === "step" || field.kind !== "number") {
		return t < 0.5 ? from : to;
	}
	return roundIfInteger(
		field,
		lerp(
			(from as number | undefined) ?? getMissingNumber(field),
			(to as number | undefined) ?? getMissingNumber(field),
			t,
		),
	);
}

/** Build an object from the fields, without the keys whose value is
 *  undefined. */
function mapFields(
	schema: FilterParamSchema,
	getValue: (field: FilterParamField, key: string) => unknown,
): Record<string, unknown> {
	const values: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(schema)) {
		const value = getValue(field, key);
		if (value !== undefined) values[key] = value;
	}
	return values;
}

function normalizeNumber(field: NumberParam, value: number): number {
	const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } =
		field;
	const accepted = Number.isFinite(value) ? value : getMissingNumber(field);
	return Math.min(max, Math.max(min, roundIfInteger(field, accepted)));
}

function getMissingNumber(field: NumberParam): number {
	return field.missing ?? field.default;
}

function unwrapOptional(
	field: FilterParamField,
): Exclude<FilterParamField, { kind: "optional" }> {
	return field.kind === "optional" ? field.field : field;
}

function readParam(params: object, key: string): unknown {
	return (params as Record<string, unknown>)[key];
}

function roundIfInteger(field: NumberParam, value: number): number {
	return field.integer ? Math.round(value) : value;
}

import type { Color } from "../../../schema";
import {
	adjustParamColors,
	createDefaultParams,
	type FilterParamValues,
	interpolateParams,
	normalizeParams,
	p,
	scaleParams,
} from "./filterParams";

const BLACK: Color = { type: "rgb", r: 0, g: 0, b: 0, a: 1 };
const WHITE: Color = { type: "rgb", r: 1, g: 1, b: 1, a: 1 };

const SCHEMA = {
	radius: p.number({ default: 5, slider: [0, 100], min: 0, space: "world" }),
	offsetX: p.number({ default: 4, space: "world-x" }),
	offsetY: p.number({ default: -4, space: "world-y" }),
	padding: p.number({ default: 0, space: "world", integer: true }),
	opacity: p.number({ default: 1, slider: [0, 1] }),
	seed: p.seed({ default: 42 }),
	mode: p.choice({ options: ["dot", "line"], default: "dot" }),
	invert: p.boolean({ default: false }),
	color: p.color({ default: BLACK }),
	tint: p.optional(p.color({ default: BLACK })),
	spread: p.optional(p.number({ default: 1, space: "world" })),
	stops: p.custom<number[]>({ createDefault: () => [0, 1] }),
};

type Params = FilterParamValues<typeof SCHEMA>;

describe("filter parameter schema", () => {
	const params: Params = createDefaultParams(SCHEMA);

	it("should fill, round, and stop at the declared bounds of an update", () => {
		expect(
			normalizeParams(SCHEMA, {
				radius: -3,
				padding: 2.6,
				opacity: Number.NaN,
				unknown: "kept",
			}),
		).toEqual({ ...params, radius: 0, padding: 3, unknown: "kept" });
	});

	it("should accept an update beyond the slider range", () => {
		expect(
			normalizeParams(SCHEMA, { ...params, radius: 900, opacity: 4 }),
		).toEqual({ ...params, radius: 900, opacity: 4 });
	});

	it("should create the defaults and leave out the optional fields", () => {
		expect(params).toEqual({
			radius: 5,
			offsetX: 4,
			offsetY: -4,
			padding: 0,
			opacity: 1,
			seed: 42,
			mode: "dot",
			invert: false,
			color: BLACK,
			stops: [0, 1],
		});
	});

	it("should not share structured defaults between filters", () => {
		expect(createDefaultParams(SCHEMA).stops).not.toBe(params.stops);
	});

	describe("scaling", () => {
		it("should scale lengths by their axis and leave other numbers alone", () => {
			expect(scaleParams(SCHEMA, { ...params, spread: 2 }, [4, 9])).toEqual({
				...params,
				radius: 30,
				offsetX: 16,
				offsetY: -36,
				spread: 12,
			});
		});

		it("should pass the slider range and keep missing fields missing", () => {
			const scaled = scaleParams(SCHEMA, { ...params, radius: 90 }, [10, 10]);

			expect(scaled.radius).toBe(900);
			expect(scaled).not.toHaveProperty("spread");
		});

		it("should round whole numbers", () => {
			const scaled = scaleParams(SCHEMA, { ...params, padding: 3 }, [1.5, 1.5]);

			expect(scaled.padding).toBe(5);
		});

		it("should keep the size of a mirrored element", () => {
			expect(scaleParams(SCHEMA, params, [-2, 2]).radius).toBe(10);
		});
	});

	describe("interpolation", () => {
		const other: Params = {
			...params,
			radius: 15,
			padding: 5,
			seed: 7,
			mode: "line",
			invert: true,
			color: WHITE,
			stops: [0.5],
		};

		it("should mix numbers and colors", () => {
			const mixed = interpolateParams(SCHEMA, params, other, 0.25);

			expect(mixed.radius).toBe(7.5);
			expect(mixed.padding).toBe(1);
			expect(mixed.color).toEqual({
				type: "rgb",
				r: 0.25,
				g: 0.25,
				b: 0.25,
				a: 1,
			});
		});

		it("should switch discrete fields halfway and never mix a seed", () => {
			const before = interpolateParams(SCHEMA, params, other, 0.4);
			const after = interpolateParams(SCHEMA, params, other, 0.5);

			expect(before).toMatchObject({ mode: "dot", invert: false, seed: 42 });
			expect(after).toMatchObject({ mode: "line", invert: true, seed: 42 });
			expect(after.stops).toEqual([0.5]);
		});

		it("should stand in the default for a field that one key lacks", () => {
			const mixed = interpolateParams(
				SCHEMA,
				params,
				{ ...other, spread: 3, tint: WHITE },
				0.5,
			);

			expect(mixed.spread).toBe(2);
			expect(mixed.tint).toMatchObject({ r: 0.5, g: 0.5, b: 0.5 });
		});

		it("should leave out an optional number that both keys lack", () => {
			const optional = { glow: p.optional(p.number({ default: 5 })) };
			expect(interpolateParams(optional, {}, {}, 0.5)).toEqual({});
			expect(interpolateParams(optional, { glow: 1 }, {}, 0.5)).toEqual({
				glow: 3,
			});
		});

		it("should leave out a color that both keys lack", () => {
			expect(interpolateParams(SCHEMA, params, other, 0.5)).not.toHaveProperty(
				"tint",
			);
		});
	});

	it("should adjust the colors that are present", () => {
		const adjusted = adjustParamColors(SCHEMA, params, () => WHITE);

		expect(adjusted).toEqual({ ...params, color: WHITE });
	});
});

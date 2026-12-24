import type { Color, Filter } from "../../../schema";
import { FILTER_DEFINITIONS } from "../filterDefinitions";
import { createFilterHandler, defineFilter } from "./defineFilter";
import { p } from "./filterParams";

const RED: Color = { type: "rgb", r: 1, g: 0, b: 0, a: 1 };
const BLUE: Color = { type: "rgb", r: 0, g: 0, b: 1, a: 1 };

const definition = defineFilter({
	abi: 1,
	id: "test:glow",
	params: {
		radius: p.number({ default: 10, slider: [0, 100], space: "world" }),
		strength: p.number({ default: 0.5 }),
		color: p.color({ default: RED }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	getExpansionWorldMargin: ({ radius }) => radius,
	getMaxSampleWorldDistance: ({ radius }, { width }) => radius + width,
	setup: () => ({ initialize: () => {}, postProcess: () => {} }),
});

describe("defineFilter", () => {
	const handler = createFilterHandler(definition);

	it("should refuse a version of the contract that the engine does not know", () => {
		expect(() => defineFilter({ ...definition, abi: 2 as 1 })).toThrow(
			/"test:glow" needs ABI version 2/,
		);
	});

	it("should declare the reach and the render area of the filter", () => {
		const filter = createFilter({ radius: 30, strength: 1, color: RED });

		expect(handler.getExpansionMargin(filter)).toBe(30);
		expect(handler.getBackdropFootprint(filter, { width: 5, height: 5 })).toBe(
			35,
		);
		expect(handler.getRenderConfigure(filter)).toMatchObject({
			cropSafe: true,
		});
		expect(handler.getDetailDensity(filter)).toBe(Number.POSITIVE_INFINITY);
	});

	it("should fall back to the default of a field that a document lacks", () => {
		expect(handler.getExpansionMargin(createFilter({ strength: 1 }))).toBe(10);
	});

	it("should fall back to the default of a number that was saved as null", () => {
		expect(handler.getExpansionMargin(createFilter({ radius: null }))).toBe(10);
	});

	it("should fall back to the default of a number that is not finite", () => {
		for (const radius of [Number.POSITIVE_INFINITY, Number.NaN]) {
			expect(handler.getExpansionMargin(createFilter({ radius }))).toBe(10);
		}
	});

	it("should hand its hooks the parameters that a document lacks", () => {
		const seen = vi.fn();
		const hooked = createFilterHandler(
			defineFilter({
				...definition,
				onScaleParams: (params, _scale, fallback) => {
					seen(params.radius);
					return fallback();
				},
			}),
		);

		const scaled = hooked.onScaleFilter(createFilter({ strength: 1 }), [2, 2]);

		expect(seen).toHaveBeenCalledWith(10);
		expect(scaled.paramData.params).toMatchObject({ radius: 20 });
	});

	it("should scale, blend, and recolor the parameters by their schema", () => {
		const filter = createFilter({ radius: 90, strength: 1, color: RED });

		expect(handler.onScaleFilter(filter, [4, 4])).toEqual(
			createFilter({ radius: 360, strength: 1, color: RED }),
		);
		expect(
			handler.onInterpolate(
				filter,
				createFilter({ radius: 10, strength: 0, color: BLUE }),
				0.5,
			).paramData.params,
		).toEqual({
			radius: 50,
			strength: 0.5,
			color: { type: "rgb", r: 0.5, g: 0, b: 0.5, a: 1 },
		});
		expect(handler.onAdjustColor(filter, () => BLUE).paramData.params).toEqual({
			radius: 90,
			strength: 1,
			color: BLUE,
		});
	});

	describe("a newer version of the parameters", () => {
		const upgradeParams = vi.fn(
			({ size, ...rest }: Record<string, unknown>, savedVersion: number) =>
				savedVersion < 2 ? { ...rest, radius: size } : rest,
		);
		const renamed = createFilterHandler(
			defineFilter({ ...definition, paramsVersion: 3, upgradeParams }),
		);
		const saved = createFilter({ size: 20, strength: 1, color: RED });
		const params = { radius: 20, strength: 1, color: RED };
		const current = createFilter(params, "3");

		beforeEach(() => {
			upgradeParams.mockClear();
		});

		it("should update, scale, blend, and recolor saved parameters in their new form", () => {
			expect(renamed.onNormalizeFilter(saved)).toEqual(current);
			expect(renamed.onScaleFilter(saved, [2, 2])).toEqual(
				createFilter({ ...params, radius: 40 }, "3"),
			);
			expect(renamed.onInterpolate(saved, current, 0.5)).toEqual(current);
			expect(renamed.onAdjustColor(saved, () => BLUE)).toEqual(
				createFilter({ ...params, color: BLUE }, "3"),
			);
			expect(renamed.getExpansionMargin(saved)).toBe(20);
		});

		it("should tell the version that the parameters were saved with", () => {
			renamed.onNormalizeFilter(saved);
			renamed.onNormalizeFilter(createFilter(params, "2"));
			renamed.onNormalizeFilter({
				...saved,
				paramData: { params } as Filter["paramData"],
			});

			expect(upgradeParams.mock.calls.map(([, version]) => version)).toEqual([
				1, 2, 1,
			]);
		});

		it("should leave current parameters and those of a newer app alone", () => {
			const newer = createFilter(params, "4");

			expect(renamed.onNormalizeFilter(current)).toEqual(current);
			expect(renamed.onNormalizeFilter(newer)).toEqual(newer);
			expect(upgradeParams).not.toHaveBeenCalled();
		});
	});

	it("should refuse a version that cannot be compared or upgraded to", () => {
		for (const paramsVersion of [0, 1.5]) {
			expect(() => defineFilter({ ...definition, paramsVersion })).toThrow(
				/needs a whole paramsVersion/,
			);
		}
		expect(() =>
			defineFilter({ ...definition, upgradeParams: (saved) => saved }),
		).toThrow(/nothing to upgrade from/);
	});

	it("should fill a new filter with the defaults and a saved one with what stood in", () => {
		const grown = createFilterHandler(
			defineFilter({
				abi: 1,
				id: "test:grown",
				params: { tint: p.number({ default: 0.5, missing: 0 }) },
				setup: () => ({ postProcess: () => {} }),
			}),
		);

		expect(
			grown.onNormalizeFilter(createFilter({}), true).paramData.params,
		).toEqual({ tint: 0.5 });
		expect(grown.onNormalizeFilter(createFilter({})).paramData.params).toEqual({
			tint: 0,
		});
	});
});

describe("parameters of the builtin filters", () => {
	const getHandler = (id: string) => {
		const builtin = FILTER_DEFINITIONS.find((entry) => entry.id === id);
		if (!builtin) throw new Error(`No filter "${id}"`);
		return createFilterHandler(builtin);
	};

	it.each([
		["hk:chromatic-aberration", { strength: -20 }, 20],
		["hk:wave", { amplitude: -20 }, 10],
		["hk:spraying", { strength: -20 }, 26],
		["hk:turbulence", { displacementX: -20, displacementY: 5 }, 20],
		["hk:blush-stroke", { strokeLength: -30 }, 10],
		["hk:directional-blur", { strength: -20 }, 30],
		["rough", { size: -20 }, 20],
		["zigzag", { amplitude: -20 }, 20],
	])("should leave room for the negative values of %s", (id, params, margin) => {
		expect(getHandler(id).getExpansionMargin(createFilter(params))).toBeCloseTo(
			margin,
		);
	});

	it.each([
		["pixelate", { blockWidth: 0, blockHeight: 0 }],
		["hk:halftone", { size: 0 }],
		["hk:comic-tone", { spacing: 0 }],
		["hk:kaleidoscope", { zoom: 0, cellSize: 0 }],
		["hk:blush-stroke", { brushSize: 0, strokeDensity: 0 }],
		["hk:spraying", { blockSize: 0 }],
	])("should stop an update of %s before a division by zero", (id, params) => {
		const updated = getHandler(id).onNormalizeFilter(createFilter(params))
			.paramData.params as Record<string, number>;
		for (const key of Object.keys(params)) {
			expect(updated[key]).toBeGreaterThan(0);
		}
	});

	it.each([
		"zigzag",
		"rough",
	])("should round the corners of %s by 1 at most", (id) => {
		expect(
			getHandler(id).onNormalizeFilter(createFilter({ roundCorners: 1.5 }))
				.paramData.params,
		).toMatchObject({ roundCorners: 1 });
	});

	it("should not link the axes of a pixelate that was saved without the field", () => {
		expect(
			getHandler("pixelate").onNormalizeFilter(
				createFilter({ blockWidth: 4, blockHeight: 8 }),
			).paramData.params,
		).toMatchObject({ blockWidth: 4, blockHeight: 8, linkAxes: false });
	});

	it("should not give back a gap of the interlace that is no number", () => {
		const handler = getHandler("hk:vhs-interlace");
		const scaled = handler.onScaleFilter(createFilter({}), [2, 2]);
		expect(scaled.paramData.params).toMatchObject({ interlaceGap: 4 });
	});

	it("should reach outwards for a color shift to the other side", () => {
		const handler = getHandler("hk:chromatic-aberration");
		for (const useFocusPoint of [true, false]) {
			const reach = handler.getBackdropFootprint(
				createFilter({ strength: -10, useFocusPoint }),
				{ width: 100, height: 100 },
			);
			expect(reach).toBeGreaterThan(0);
		}
	});

	it("should recolor the stops of a gradient map", () => {
		const stops = [
			{ offset: 0, color: RED, midpoint: 0.5 },
			{ offset: 1, color: RED, midpoint: 0.5 },
		];
		const adjusted = getHandler("hk:gradient-map").onAdjustColor(
			createFilter({
				preset: "custom",
				colorStops: JSON.stringify(stops),
				strength: 1,
			}),
			() => BLUE,
		).paramData.params as { colorStops: string };
		expect(JSON.parse(adjusted.colorStops)).toEqual(
			stops.map((stop) => ({ ...stop, color: BLUE })),
		);
	});

	it("should keep a turbulence without octaves", () => {
		expect(
			getHandler("svg:turbulence").onNormalizeFilter(
				createFilter({ numOctaves: 0 }),
			).paramData.params,
		).toMatchObject({ numOctaves: 0 });
	});
});

function createFilter(params: object, version = "1"): Filter {
	return {
		uid: "glow",
		processor: "test:glow",
		opacity: 1,
		blendMode: "normal",
		paramData: { version, params },
	};
}

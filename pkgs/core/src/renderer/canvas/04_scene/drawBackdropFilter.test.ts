import { describe, expect, it } from "vitest";
import type { BoundingBox, Filter, Path } from "../../../schema";
import { mockPath } from "../../../testUtils/mockElements";
import {
	type Filter2DHandler,
	FilterRenderer,
} from "../02_primitives/FilterRenderer";
import { planBackdropFilter } from "./drawBackdropFilter";

const BOUNDS: BoundingBox = {
	minX: 0,
	minY: 0,
	maxX: 100,
	maxY: 50,
	width: 100,
	height: 50,
};

describe("planBackdropFilter", () => {
	it("should plan nothing for an element whose filters read only itself", () => {
		const element = createElement(["shadow"]);

		expect(
			planBackdropFilter(createFilterRenderer(), element, BOUNDS, 2, null, 1),
		).toBeNull();
	});

	it("should run a regular filter on the backdrop when it is applied there", () => {
		const element = createElement(["shadow"]);
		element.filters = [createFilter("shadow", { applyToBackdrop: true })];

		const plan = planBackdropFilter(
			createFilterRenderer(),
			element,
			BOUNDS,
			2,
			null,
			1,
		);

		expect(plan?.backdropFilters.map(({ processor }) => processor)).toEqual([
			"shadow",
		]);
		expect(plan?.regularFilters).toEqual([]);
	});

	it("should capture as far as the widest filter reaches", () => {
		const plan = planBackdropFilter(
			createFilterRenderer(),
			createElement(["glass", "shadow"]),
			BOUNDS,
			2,
			null,
			1,
		);

		expect(plan?.request.bounds).toEqual({
			minX: -30,
			minY: -30,
			maxX: 130,
			maxY: 80,
			width: 160,
			height: 110,
		});
	});

	it("should ask for the shape on the capture only when a filter follows", () => {
		const filterRenderer = createFilterRenderer();
		const planShapes = (processors: string[]) => {
			const plan = planBackdropFilter(
				filterRenderer,
				createElement(processors),
				BOUNDS,
				2,
				null,
				1,
			);
			return [plan?.needsCaptureShape, plan?.needsTargetShape];
		};

		expect(planShapes(["glass"])).toEqual([false, true]);
		expect(planShapes(["rimGlass"])).toEqual([true, true]);
		expect(planShapes(["glass", "shadow"])).toEqual([true, false]);
	});

	it("should follow the zoom on screen and the document in an export", () => {
		const filterRenderer = createFilterRenderer();
		const element = createElement(["glass"]);

		const live = planBackdropFilter(filterRenderer, element, BOUNDS, 4, 1, 1);
		const exported = planBackdropFilter(
			filterRenderer,
			element,
			BOUNDS,
			4,
			null,
			1,
		);

		expect(live?.request).toMatchObject({ rasterScale: 1, blurSigma: 5 });
		expect(exported?.request).toMatchObject({ rasterScale: 4, blurSigma: 20 });
	});

	it("should capture a color adjustment on screen at the zoom of the source", () => {
		const filterRenderer = createFilterRenderer();
		const element = createElement(["invert"]);

		const live = planBackdropFilter(
			filterRenderer,
			element,
			BOUNDS,
			4,
			2,
			0.25,
		);
		const exported = planBackdropFilter(
			filterRenderer,
			element,
			BOUNDS,
			4,
			null,
			0.25,
		);

		expect(live?.request.rasterScale).toBe(0.25);
		expect(live?.sharesCapture).toBe(false);
		expect(exported?.request.rasterScale).toBe(4);
		expect(exported?.sharesCapture).toBe(true);
	});

	describe("with a filter that runs at the resolution of the document", () => {
		it("should capture the element alone at that resolution on screen", () => {
			for (const processors of [
				["sort"],
				["glass", "sort"],
				["invert", "sort"],
			]) {
				const element = createElement(processors);
				element.filters = processors.map((processor) =>
					createFilter(processor, { applyToBackdrop: processors.length === 1 }),
				);

				const live = planBackdropFilter(
					createFilterRenderer(),
					element,
					BOUNDS,
					4,
					0.25,
					0.1,
				);

				expect(live?.request.rasterScale).toBe(4);
				expect(live?.sharesCapture).toBe(false);
			}
		});

		it("should follow the zoom when the element would need too many texels", () => {
			const size = 20_000;
			const live = planBackdropFilter(
				createFilterRenderer(),
				createElement(["glass", "sort"]),
				{ minX: 0, minY: 0, maxX: size, maxY: size, width: size, height: size },
				1,
				0.125,
				0.1,
			);

			expect(live?.request.rasterScale).toBe(0.125);
			expect(live?.sharesCapture).toBe(true);
		});
	});
});

function createFilterRenderer(): FilterRenderer {
	// Planning never reaches the device.
	const filterRenderer = new FilterRenderer({} as GPUDevice);
	filterRenderer.registerHandler("shadow", createHandler({ margin: 30 }));
	filterRenderer.registerHandler(
		"glass",
		createHandler({ margin: 10, sigma: 5, needsBackdrop: true }),
	);
	filterRenderer.registerHandler(
		"rimGlass",
		createHandler({ margin: 10, needsBackdrop: true, needsMask: true }),
	);
	filterRenderer.registerHandler(
		"invert",
		createHandler({ margin: 0, needsBackdrop: true, cropSafe: true }),
	);
	filterRenderer.registerHandler(
		"sort",
		createHandler({ margin: 0, usesDocumentResolution: true }),
	);
	return filterRenderer;
}

function createHandler({
	margin,
	sigma = 0,
	...requirements
}: {
	margin: number;
	sigma?: number;
	needsBackdrop?: boolean;
	needsMask?: boolean;
	cropSafe?: boolean;
	usesDocumentResolution?: boolean;
}): Filter2DHandler {
	return {
		initialize: async () => {},
		onScaleFilter: (filter) => filter,
		getExpansionMargin: () => margin,
		getRenderConfigure: () => requirements,
		getBackdropBlurSigma: (...[, rasterScale]) => sigma * rasterScale,
		getDetailDensity: () => Number.POSITIVE_INFINITY,
		getBackdropFootprint: () => 0,
		postProcess: () => {},
	};
}

function createElement(processors: string[]): Path {
	return {
		...mockPath("path-1"),
		filters: processors.map((processor) => createFilter(processor)),
	};
}

function createFilter(
	processor: string,
	overrides: Partial<Filter> = {},
): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
		...overrides,
	} as unknown as Filter;
}

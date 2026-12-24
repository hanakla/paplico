import { beforeEach, describe, expect, it } from "vitest";
import { createDefaultBrushSettings } from "../../../document/factory";
import type {
	AnyArtObject,
	Appearance,
	BoundingBox,
	Filter,
} from "../../../schema";
import { mockGroup, mockPath } from "../../../testUtils/mockElements";
import {
	type Filter2DHandler,
	FilterRenderer,
	type FilterRenderRequirements,
} from "../02_primitives/FilterRenderer";
import {
	type BakeCaching,
	computeBakePlacement,
	type ElementFilterPlan,
	expandByFilters,
	type FilterBakeView,
	interactiveBakeDensity,
	planElementFilters,
	planFilterBake,
	planIsolatedBake,
} from "./bakeFilters";

const BOUNDS = createBox(0, 0, 100, 100);

const VIEW: FilterBakeView = {
	rasterScale: 2,
	zoom: 1,
	isExport: false,
	drawRegion: createBox(-400, -300, 400, 300),
	keptRegion: createBox(-400, -300, 400, 300),
	targetWidth: 800,
	targetHeight: 600,
	targetDensityLimit: Number.POSITIVE_INFINITY,
	maxTextureDimension: 8_192,
	format: "rgba8unorm",
};

let renderer: FilterRenderer;
let caching: BakeCaching;

beforeEach(() => {
	renderer = new FilterRenderer({} as GPUDevice);
	renderer.registerHandler("blur", createRasterHandler(10, { cropSafe: true }));
	renderer.registerHandler("noise", createRasterHandler(0));
	renderer.registerHandler(
		"frost",
		createRasterHandler(0, { needsBackdrop: true }),
	);
	renderer.registerHandler("extrude", {
		...createRasterHandler(30),
		replacesElementRender: () => true,
	});
	renderer.registerHandler("glass", {
		...createRasterHandler(30, { needsBackdrop: true }),
		replacesElementRender: () => true,
	});
	renderer.registerHandler("zigzag", {
		...createRasterHandler(5),
		postProcess: undefined,
		preProcess: (segments) => segments,
	});
	caching = {
		maxEntryBytes: 64 * 1024 * 1024,
		paintHashLookups: { filterCapabilities: renderer },
		overriddenIds: new Set(),
	};
});

describe("planElementFilters", () => {
	it("should draw inline when only geometry filters deform the element", () => {
		expect(plan([createFilter("fill"), createFilter("zigzag")])).toBeNull();
	});

	it("should draw the element and then run its 2D filters", () => {
		const blur = createFilter("blur");

		expect(plan([createFilter("fill"), blur])).toMatchObject({
			kind: "bake",
			textureBounds: createBox(-10, -10, 110, 110),
			runs: [{ kind: "draw" }, { kind: "filter-chain", filters: [blur] }],
		});
	});

	it("should run only the 2D filters after the last solid", () => {
		const solid = createFilter("extrude");
		const noise = createFilter("noise");

		const { runs } = planBake([
			createFilter("fill"),
			createFilter("blur"),
			solid,
			noise,
		]);

		expect(runs).toEqual([
			{ kind: "solids", filters: [solid] },
			{ kind: "filter-chain", filters: [noise] },
		]);
	});

	it("should leave the filters after a glass solid to its own route", () => {
		const glass = createFilter("glass");

		expect(planBake([glass, createFilter("blur")])).toMatchObject({
			glassFilters: [glass],
			runs: [],
		});
	});

	it("should isolate every appearance when one has a 2D sub-filter", () => {
		const blur = createFilter("blur");
		const zigzag = createFilter("zigzag");
		const fill = { ...createFilter("fill"), subFilters: [zigzag, blur] };
		const content = { ...createFilter("content"), opacity: 0.5 };

		const [run] = planBake([fill, content]).runs;

		if (run.kind !== "isolated-appearances") throw new Error(run.kind);
		expect(run.appearances).toMatchObject([
			{
				element: { filters: [zigzag, { ...fill, subFilters: [blur] }] },
				postFilters: [blur],
				opacity: 1,
			},
			{ postFilters: [], opacity: 0.5 },
		]);
	});

	it("should take the opacity of a wash stroke once, when it composites", () => {
		const [run] = planBake([createWashStroke(0.5, 0.4)]).runs;

		if (run.kind !== "isolated-appearances") throw new Error(run.kind);
		expect(run.appearances[0]).toMatchObject({
			isWash: true,
			element: { filters: [{ opacity: 1 }] },
		});
		expect(run.appearances[0].opacity).toBeCloseTo(0.2);
	});

	it("should send a backdrop filter to the backdrop unless nothing lies behind", () => {
		const frost = createFilter("frost");
		const element = createPath([createFilter("fill"), frost]);

		expect(planElementFilters(element, BOUNDS, renderer)).toMatchObject({
			kind: "backdrop",
			backdropFilters: [frost],
		});
		expect(
			planElementFilters(element, BOUNDS, renderer, false, true),
		).toBeNull();
	});

	it("should draw the filter of a plain group beneath it", () => {
		renderer.registerHandler("shadow", {
			...createRasterHandler(10),
			postProcessUnderlay: () => null,
		});
		const group = {
			...mockGroup("group", []),
			filters: [createFilter("shadow")],
		};

		expect(planElementFilters(group, BOUNDS, renderer)).toMatchObject({
			isUnderlay: true,
		});
		expect(
			planElementFilters({ ...group, opacity: 0.5 }, BOUNDS, renderer),
		).toMatchObject({ isUnderlay: false });
	});
});

describe("expandByFilters", () => {
	const lookup = {
		getHandler: (processor: string) =>
			processor === "offset"
				? { preProcess: () => [], getExpansionMargin: () => 20 }
				: processor === "blur"
					? { postProcess: () => {}, getExpansionMargin: () => 6 }
					: undefined,
	};
	const bounds = createBox(0, 0, 100, 100);
	const measureMargin = (...filters: Filter[]) =>
		-expandByFilters(bounds, createPath(filters), lookup).minX;

	it("should add up the margins of a chain", () => {
		expect(measureMargin(createFilter("blur"), createFilter("blur"))).toBe(12);
	});

	it("should not count again what geometry filters did to a path", () => {
		const paint = {
			...createFilter("fill"),
			subFilters: [createFilter("offset"), createFilter("blur")],
		};
		expect(measureMargin(createFilter("offset"), paint)).toBe(6);
	});
});

describe("planFilterBake", () => {
	it("should keep a bake of the whole element at the density step of the zoom", () => {
		const bake = bakeChain(["noise"], { zoom: 1.5 });

		expect(bake?.area.density).toBeCloseTo(Math.SQRT2);
		expect(bake?.kept?.density).toBe(bake?.area.density);
		expect(bake).toMatchObject({ isCropped: false, contentRegion: null });
	});

	it("should bake an export at the raster scale at most", () => {
		expect(bakeChain(["noise"], { zoom: 8, isExport: true })).toMatchObject({
			area: { density: 2 },
		});
	});

	it("should crop a crop-safe chain and stay valid for the needed region", () => {
		const region = createBox(0, 0, 800, 600);
		const bake = bakeChain(
			["blur"],
			{ drawRegion: region, keptRegion: region },
			createBox(0, 0, 4_000, 400),
		);

		expect(bake?.isCropped).toBe(true);
		expect(bake?.area.bounds.maxX).toBeLessThan(4_000);
		expect(bake?.kept?.validBounds.maxX).toBeGreaterThanOrEqual(800);
		expect(bake?.contentRegion).toBe(bake?.area.bounds);
	});

	it("should bake only what is drawn when the whole exceeds the budget", () => {
		const bake = bakeChain(["noise"], {}, createBox(0, 0, 4_000, 4_000));

		expect(bake).toMatchObject({
			kept: null,
			isCropped: true,
			area: { bounds: createBox(0, 0, 400, 300) },
		});
	});

	it("should not keep a bake that draws a previewed element", () => {
		caching = { ...caching, overriddenIds: new Set(["path"]) };

		expect(bakeChain(["noise"])?.kept).toBeNull();
	});

	it("should not keep a bake whose pool texture is too large for the cache", () => {
		const area = bakeChain(["noise"], { zoom: 1 })?.area;
		if (!area) throw new Error("Expected a bake");
		const texelBytes = area.width * area.height * 4;
		expect(area.width % 128).toBeGreaterThan(0);
		caching = { ...caching, maxEntryBytes: texelBytes };

		expect(bakeChain(["noise"], { zoom: 1 })?.kept).toBeNull();
	});

	it("should skip an element outside the drawn region", () => {
		expect(
			bakeChain(["noise"], {}, createBox(1_000, 0, 1_100, 100)),
		).toBeNull();
	});
});

describe("planIsolatedBake", () => {
	it("should bake at the raster scale whatever the zoom", () => {
		const fill = {
			...createFilter("fill"),
			subFilters: [createFilter("blur")],
		};

		expect(isolate([fill], { zoom: 8 })).toMatchObject({
			accumulatorArea: { density: 2, width: 240, height: 240 },
			kept: { density: 2 },
		});
	});

	it("should keep a wash, and never its preview", () => {
		const stroke = createWashStroke(1, 1);

		expect(isolate([stroke])?.kept).not.toBeNull();
		expect(isolate([stroke], {}, true)).toMatchObject({
			kept: null,
			accumulatorArea: { density: 1 },
		});
	});
});

describe("interactiveBakeDensity", () => {
	it("should follow the display density when zooming in, past the raster scale", () => {
		expect(interactiveBakeDensity(1, 1)).toBe(1);
		// zoom 2.5 → bucket 2√2: bakes sharpen with the zoom instead of pinning
		// to the document raster scale.
		expect(interactiveBakeDensity(1, 2.5)).toBeCloseTo(2 * Math.SQRT2);
		expect(interactiveBakeDensity(4, 8)).toBe(8);
	});

	it("should coarsen a zoomed-out bake to the half-octave bucket around the zoom", () => {
		// zoom 0.19 → bucket 0.25/√2; raster density 1 would be 5x the display
		expect(interactiveBakeDensity(1, 0.19)).toBeCloseTo(0.25 * Math.SQRT1_2);
		expect(interactiveBakeDensity(4, 0.6)).toBeCloseTo(Math.SQRT1_2);
	});

	it("should keep the lower bucket while the zoom is just past a bucket", () => {
		expect(interactiveBakeDensity(1, 2.02)).toBe(2);
		expect(interactiveBakeDensity(1, 2.3)).toBeCloseTo(2 * Math.SQRT2);
	});

	it("should bake a zoom between two powers of two at less than the upper one", () => {
		expect(interactiveBakeDensity(1, 1.2)).toBeCloseTo(Math.SQRT2);
	});

	it("should take the power-of-two bucket at or above the zoom itself for an export", () => {
		expect(interactiveBakeDensity(1, 2.02, undefined, { isExport: true })).toBe(
			4,
		);
	});

	it("should cap the bucket by the element's bake budget, never below the raster scale", () => {
		// 500x500 world px at 16 texels/px is 64M texels; 8 texels/px fits.
		expect(interactiveBakeDensity(4, 10, { width: 500, height: 500 })).toBe(8);
		// A small element keeps the full bucket.
		expect(
			interactiveBakeDensity(4, 10, { width: 50, height: 50 }),
		).toBeCloseTo(8 * Math.SQRT2);
		expect(interactiveBakeDensity(4, 10, { width: 8000, height: 8000 })).toBe(
			4,
		);
	});

	it("should never go below the display density for an export", () => {
		for (const zoom of [0.13, 0.3, 0.77, 1.9, 3.2]) {
			expect(
				interactiveBakeDensity(4, zoom, undefined, { isExport: true }),
			).toBeGreaterThanOrEqual(zoom);
		}
	});

	it("should return a stable value across a zoom bucket so cache keys stay stable", () => {
		expect(interactiveBakeDensity(2, 0.3)).toBe(
			interactiveBakeDensity(2, 0.39),
		);
		expect(interactiveBakeDensity(2, 0.26)).not.toBe(
			interactiveBakeDensity(2, 0.51),
		);
	});

	it("should fall back to the rasterization scale for degenerate zoom values", () => {
		expect(interactiveBakeDensity(2, 0)).toBe(2);
		expect(interactiveBakeDensity(2, -1)).toBe(2);
		expect(interactiveBakeDensity(2, Number.NaN)).toBe(2);
	});
});

describe("computeBakePlacement", () => {
	it("should start content on a whole texel when it lies on the raster grid", () => {
		const area = {
			bounds: createBox(0, 0, 10, 10),
			density: 1,
			width: 10,
			height: 10,
			onRasterGrid: true,
		};

		const { uvRect, viewport, effectiveZoom } = computeBakePlacement(
			area,
			15,
			16,
		);

		expect(uvRect.minU * 15).toBeCloseTo(2);
		expect(uvRect.minV * 16).toBeCloseTo(3);
		expect(viewport).toMatchObject({ x: 5.5, y: 5 });
		expect(effectiveZoom).toBe(1);
	});
});

function plan(
	filters: Filter[],
	bounds: BoundingBox = BOUNDS,
): ElementFilterPlan | null {
	return planElementFilters(createPath(filters), bounds, renderer);
}

function planBake(
	filters: Filter[],
	bounds?: BoundingBox,
): Extract<ElementFilterPlan, { kind: "bake" }> {
	const planned = plan(filters, bounds);
	if (planned?.kind !== "bake") throw new Error("Expected a bake");
	return planned;
}

function bakeChain(
	processors: string[],
	view: Partial<FilterBakeView> = {},
	bounds?: BoundingBox,
) {
	const planned = planBake(processors.map(createFilter), bounds);
	return planFilterBake(
		planned,
		{ ...VIEW, ...view },
		renderer,
		new Map([[planned.element.id, planned.element]]),
		caching,
		"keep",
	);
}

function isolate(
	filters: Filter[],
	view: Partial<FilterBakeView> = {},
	isTransient = false,
) {
	const planned = planBake(filters);
	const [run] = planned.runs;
	if (run.kind !== "isolated-appearances") throw new Error(run.kind);
	return planIsolatedBake(
		planned,
		run.appearances,
		{ ...VIEW, ...view },
		renderer,
		new Map([[planned.element.id, planned.element]]),
		{ washKeys: new WeakMap() },
		isTransient,
		caching,
	);
}

function createPath(filters: Filter[]): AnyArtObject {
	return { ...mockPath("path"), filters };
}

function createFilter(processor: string): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

function createWashStroke(opacity: number, strokeOpacity: number): Appearance {
	return {
		...createFilter("stroke"),
		opacity,
		paramData: {
			version: "1",
			params: {
				strokeColor: null,
				brushSettings: {
					...createDefaultBrushSettings(),
					engine: "dab",
					paintMode: "wash",
					strokeOpacity,
				},
			},
		},
	};
}

function createRasterHandler(
	margin: number,
	requirements: Partial<FilterRenderRequirements> = {},
): Filter2DHandler {
	return {
		initialize: async () => {},
		onScaleFilter: (filter) => filter,
		getExpansionMargin: () => margin,
		getDetailDensity: () => Number.POSITIVE_INFINITY,
		getBackdropFootprint: () => margin,
		getRenderConfigure: () => requirements,
		postProcess: () => {},
	};
}

function createBox(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

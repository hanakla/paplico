import { describe, expect, it, vi } from "vitest";
import { FingerprintMemo } from "../../renderer/canvas/01_caches/FingerprintMemo";
import { FILTER_DEFINITIONS } from "../../renderer/filters/filterDefinitions";
import { createFilterHandler } from "../../renderer/filters/shared/defineFilter";
import type { CubicBezierSegment, Filter } from "../../schema";
import { rectPath, solidFillAppearance } from "../../testUtils/svgFixtures";
import type {
	AppearanceGeometry,
	FilterCapabilityLookup,
} from "./filterCapabilities";
import { applyPreFilters, resolveAppearanceGeometries } from "./preFilters";

describe("applyPreFilters", () => {
	it("should run a filter once for the same shape and parameters", () => {
		const { lookup, preProcess } = createLookup();

		const first = applyPreFilters(square(10), [shift(1)], lookup);
		const second = applyPreFilters(square(10), [shift(1)], lookup);

		expect(preProcess).toHaveBeenCalledTimes(1);
		expect(second).toEqual(first);
	});

	it("should run a filter again for another shape or other parameters", () => {
		const { lookup, preProcess } = createLookup();
		applyPreFilters(square(10), [shift(1)], lookup);

		applyPreFilters(square(20), [shift(1)], lookup);
		const moved = applyPreFilters(square(20), [shift(5)], lookup);

		expect(preProcess).toHaveBeenCalledTimes(3);
		expect(moved[0].end.x - square(20)[0].end.x).toBe(5);
	});

	it("should run a filter again when the same outline is closed", () => {
		const { lookup, preProcess } = createLookup();
		const open = square(10).map((segment) => ({ ...segment, isClosed: false }));
		const closed = open.map((segment, index) =>
			index === open.length - 1 ? { ...segment, isClosed: true } : segment,
		);
		applyPreFilters(open, [shift(1)], lookup);

		applyPreFilters(closed, [shift(1)], lookup);

		expect(preProcess).toHaveBeenCalledTimes(2);
	});

	it("should share the result between bounds and each appearance", () => {
		const { lookup, preProcess } = createLookup();
		applyPreFilters(square(10), [shift(1)], lookup);

		resolveAppearanceGeometries(
			[
				{ ...solidFillAppearance(1, 0, 0), uid: "one" },
				{ ...solidFillAppearance(0, 0, 1), uid: "two" },
			],
			{ segments: square(10) },
			[shift(1)],
			lookup,
		);

		expect(preProcess).toHaveBeenCalledTimes(1);
	});

	it("should run a filter at every call without a memo", () => {
		const { lookup, preProcess } = createLookup();
		const { getHandler } = lookup;

		applyPreFilters(square(10), [shift(1)], { getHandler });
		applyPreFilters(square(10), [shift(1)], { getHandler });

		expect(preProcess).toHaveBeenCalledTimes(2);
	});
});

describe("geometry filters", () => {
	const geometryFilters = FILTER_DEFINITIONS.filter((definition) => {
		const handler = createFilterHandler(definition);
		return handler.preProcess || handler.preProcessAppearance;
	});

	it.each(
		geometryFilters.map((definition) => [definition.id, definition] as const),
	)("should leave the shape that %s is given unchanged", (id, definition) => {
		const handler = createFilterHandler(definition);
		const { segments } = rectPath("a", { x: 0, y: 0 }, 40, 30, []);
		deepFreeze(segments);

		resolveAppearanceGeometries(
			[solidFillAppearance(1, 0, 0)],
			{ segments },
			[
				createFilter("shift", {}),
				handler.onNormalizeFilter(createFilter(id, {}), true),
			],
			{
				getHandler: (processor) =>
					processor === id
						? handler
						: { preProcess: () => segments as CubicBezierSegment[] },
			},
		);
	});
});

function createLookup() {
	const preProcess = vi.fn((segments: CubicBezierSegment[], filter: Filter) =>
		segments.map((segment) => ({
			...segment,
			end: {
				x: segment.end.x + (filter.paramData.params as { x: number }).x,
				y: segment.end.y,
			},
		})),
	);
	const lookup: FilterCapabilityLookup = {
		getHandler: () => ({ preProcess }),
		geometryResults: new FingerprintMemo<AppearanceGeometry[]>(),
	};
	return { lookup, preProcess };
}

function square(size: number): CubicBezierSegment[] {
	return rectPath("a", { x: 0, y: 0 }, size, size, []).segments;
}

function shift(x: number): Filter {
	return createFilter("shift", { x });
}

function createFilter(processor: string, params: unknown): Filter {
	return {
		uid: `filter-${processor}`,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

function deepFreeze(value: unknown): void {
	if (typeof value !== "object" || value === null) return;
	Object.freeze(value);
	for (const item of Object.values(value)) deepFreeze(item);
}

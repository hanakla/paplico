import { describe, expect, it } from "vitest";
import type { AnyArtObject, Filter } from "../../schema";
import { mockGroup, mockTextElement } from "../../testUtils/mockElements";
import type { FilterCapabilityLookup } from "./filterCapabilities";
import { planBoundsOf } from "./filteredBounds";

const OFFSET = 30;

describe("planBoundsOf", () => {
	const lookup: FilterCapabilityLookup = {
		getHandler: (processor) =>
			processor === "offset"
				? {
						preProcess: (segments) => segments,
						getExpansionMargin: () => OFFSET,
					}
				: { postProcess: () => {}, getExpansionMargin: () => 500 },
	};
	const measure = (element: AnyArtObject, ...others: AnyArtObject[]) =>
		planBoundsOf(
			element,
			new Map([element, ...others].map((item) => [item.id, item])),
			lookup,
		);

	it("should leave room for what geometry filters do to the glyphs of a text", () => {
		const text = mockTextElement("text");
		const flat = measure(text);
		const sub = {
			...createFilter("fill"),
			subFilters: [createFilter("offset")],
		};

		for (const filter of [createFilter("offset"), sub]) {
			expect(measure({ ...text, filters: [filter] }).width).toBe(
				flat.width + OFFSET * 2,
			);
		}
	});

	it("should leave the reach of raster filters to the caller", () => {
		const text = mockTextElement("text");
		expect(measure({ ...text, filters: [createFilter("blur")] })).toEqual(
			measure(text),
		);
	});

	it("should count the geometry filters of a group for the texts inside it", () => {
		const text = mockTextElement("text");
		const group = mockGroup("group", ["text"]);

		const bounds = measure(
			{ ...group, filters: [createFilter("offset")] },
			text,
		);

		expect(bounds.width).toBe(measure(group, text).width + OFFSET * 2);
	});
});

function createFilter(processor: string): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

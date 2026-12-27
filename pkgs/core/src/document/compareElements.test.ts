import { describe, expect, it } from "vitest";
import { mockGroup, mockPath } from "../testUtils/mockElements";
import {
	hasSameContent,
	replaceEqualPropertiesWithPrevious,
} from "./compareElements";

describe("hasSameContent", () => {
	it("should take equal data in different objects as the same", () => {
		const read = () => ({ a: [1, { b: "x" }], c: null });

		expect(hasSameContent(read(), read())).toBe(true);
	});

	it.each([
		["a longer array", [1, 2], [1, 2, 3]],
		["a nested value", { a: [{ b: 1 }] }, { a: [{ b: 2 }] }],
		["a property that only the first has", { a: 1, b: 2 }, { a: 1 }],
		["a property that only the second has", { a: 1 }, { a: 1, b: 2 }],
		["an array and an object", [], {}],
		["null and an object", null, {}],
		["a number and a string", 1, "1"],
	])("should tell %s apart", (_, a, b) => {
		expect(hasSameContent(a, b)).toBe(false);
	});

	it("should take an undefined property as absent", () => {
		expect(hasSameContent({ a: 1, b: undefined }, { a: 1 })).toBe(true);
		expect(hasSameContent({ a: 1 }, { a: 1, b: undefined })).toBe(true);
	});
});

describe("replaceEqualPropertiesWithPrevious", () => {
	it("should keep the previous objects of the properties that did not change", () => {
		const previous = { ...mockPath("p"), filters: [] };
		const next = {
			...structuredClone(previous),
			transform: { ...previous.transform, x: 10 },
		};

		const result = replaceEqualPropertiesWithPrevious(previous, next);

		expect(result.segments).toBe(previous.segments);
		expect(result.filters).toBe(previous.filters);
		expect(result.transform).toBe(next.transform);
		expect(result).toEqual(next);
	});

	it("should return the next element when its type differs", () => {
		const next = mockPath("p");

		expect(replaceEqualPropertiesWithPrevious(mockGroup("p", []), next)).toBe(
			next,
		);
	});
});

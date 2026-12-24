import { describe, expect, it } from "vitest";
import {
	UNIFIED_VERTEX_BYTES,
	UNIFIED_VERTEX_COMPONENT_FLOATS,
	UNIFIED_VERTEX_FLOATS,
	UNIFIED_VERTEX_OFFSETS,
} from "./unifiedVertexLayout";

const COMPONENT_ORDER = [
	"position",
	"color",
	"offset",
	"elementIndex",
] as const;

describe("unifiedVertexLayout", () => {
	it("should tile the vertex stride exactly with contiguous components", () => {
		expect(Object.keys(UNIFIED_VERTEX_OFFSETS)).toEqual([...COMPONENT_ORDER]);

		let expectedOffset = 0;
		for (const component of COMPONENT_ORDER) {
			expect(UNIFIED_VERTEX_OFFSETS[component]).toBe(expectedOffset);
			expectedOffset += UNIFIED_VERTEX_COMPONENT_FLOATS[component];
		}
		expect(expectedOffset).toBe(UNIFIED_VERTEX_FLOATS);
	});

	it("should derive the byte stride from the float stride", () => {
		expect(UNIFIED_VERTEX_BYTES).toBe(UNIFIED_VERTEX_FLOATS * 4);
	});
});

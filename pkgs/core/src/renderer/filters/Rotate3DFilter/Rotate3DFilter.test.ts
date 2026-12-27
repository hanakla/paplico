import { describe, expect, it } from "vitest";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import { resolveSegment } from "../../../utils/geometry/primitives/segment";
import { createFilterHandler } from "../shared/defineFilter";
import { type Rotate3DFilter, rotate3DFilter } from "./Rotate3DFilter";

describe("rotate3DFilter", () => {
	describe("preProcess", () => {
		it("should keep projected points finite when perspective would cross the near plane", () => {
			const handler = createFilterHandler(rotate3DFilter);
			const input = closedRectSegments(-50, -50, 50, 50);

			const result = handler.preProcess!(
				input,
				makeFilter({
					rotateX: 0,
					rotateY: 89,
					rotateZ: 0,
					perspective: 179,
				}),
			);

			expect(result).not.toBe(input);
			for (let i = 0; i < result.length; i++) {
				const resolved = resolveSegment(
					result[i],
					i > 0 ? result[i - 1].end : undefined,
				);
				for (const point of [
					resolved.start,
					resolved.cp1,
					resolved.cp2,
					resolved.end,
				]) {
					expect(Number.isFinite(point.x)).toBe(true);
					expect(Number.isFinite(point.y)).toBe(true);
				}
			}
		});
	});
});

function makeFilter(
	params: Rotate3DFilter["paramData"]["params"],
): Rotate3DFilter {
	return {
		uid: "rotate-3d",
		processor: "3d-rotate",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

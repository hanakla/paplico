import { describe, expect, it } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type { BoundingBox } from "../../../schema";
import type { RectPrimitive } from "../primitives";
import { UI_THEME } from "../theme";
import { buildSkewBarsOverlay } from "./skewBars";

// A 100×60 box centred on the origin.
const BOUNDS: BoundingBox = {
	minX: -50,
	minY: -30,
	maxX: 50,
	maxY: 30,
	width: 100,
	height: 60,
};

describe("buildSkewBarsOverlay", () => {
	it("should place the bars above the top edge and left of the left edge of a world frame", () => {
		const [skewX, skewY] = bars(0);

		expect(skewX.cx).toBeCloseTo(0, 6);
		expect(skewX.cy).toBeCloseTo(30 + 14, 6);
		expect(skewX.rotation).toBeCloseTo(0, 6);
		expect(skewY.cx).toBeCloseTo(-50 - 14, 6);
		expect(skewY.cy).toBeCloseTo(0, 6);
	});

	it("should tilt the bars with a rotated frame", () => {
		// A quarter turn CCW: the top edge faces -x, the left edge faces -y.
		const [skewX, skewY] = bars(Math.PI / 2);

		expect(skewX.cx).toBeCloseTo(-30 - 14, 6);
		expect(skewX.cy).toBeCloseTo(0, 6);
		expect(skewX.rotation).toBeCloseTo(Math.PI / 2, 6);
		expect(skewY.cx).toBeCloseTo(0, 6);
		expect(skewY.cy).toBeCloseTo(-50 - 14, 6);
		expect(skewY.rotation).toBeCloseTo(Math.PI, 6);
	});
});

// Helpers

function bars(rotation: number): RectPrimitive[] {
	return buildSkewBarsOverlay(
		{
			bounds: BOUNDS,
			matrix: { ...createIdentityTransform(), rotation },
			elementId: rotation === 0 ? null : "el",
		},
		1,
		{ x: 0, y: 0 },
		UI_THEME,
	) as RectPrimitive[];
}

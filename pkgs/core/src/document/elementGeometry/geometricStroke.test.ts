import { describe, expect, it } from "vitest";
import type { LineCap, StrokeWidthPoint } from "../../schema";
import { closedRectSegments, lineSeg } from "../../testUtils/segmentFactory";
import { coversPoint } from "../../testUtils/triangleSoup";
import {
	type GeometricStrokeShape,
	tessellateGeometricStroke,
} from "./geometricStroke";

describe("tessellateGeometricStroke with zero-length dashes", () => {
	it("should draw a round dot at every pattern repeat along an open path", () => {
		const { triangles } = tessellateGeometricStroke(
			[lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } })],
			dotted("round"),
			0,
			false,
		);

		for (const x of [0, 3, 6, 9]) {
			expect(coversPoint(triangles, x, 0)).toBe(true);
			expect(coversPoint(triangles, x + 1.5, 0)).toBe(false);
		}
	});

	it("should draw square dots that extend half the width along the path", () => {
		const { triangles } = tessellateGeometricStroke(
			[lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } })],
			dotted("square"),
			0,
			false,
		);

		expect(coversPoint(triangles, 3.4, 0.4)).toBe(true);
		expect(coversPoint(triangles, 3.6, 0)).toBe(false);
	});

	it("should draw nothing with a butt cap", () => {
		const { triangles } = tessellateGeometricStroke(
			[lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } })],
			dotted("butt"),
			0,
			false,
		);

		expect(triangles).toHaveLength(0);
	});

	it("should draw one dot per repeat around a closed path without doubling the seam", () => {
		// Perimeter 12 with a 3-unit repeat: one dot on each corner.
		const closed = tessellateGeometricStroke(
			closedRectSegments(0, 0, 3, 3),
			dotted("round"),
			0,
			false,
		).triangles;
		const single = tessellateGeometricStroke(
			[lineSeg({ x: 1, y: 0 }, { start: { x: 0, y: 0 } })],
			dotted("round"),
			0,
			false,
		).triangles;

		expect(closed).toHaveLength(single.length * 4);
		for (const [x, y] of [
			[0, 0],
			[3, 0],
			[3, 3],
			[0, 3],
		]) {
			expect(coversPoint(closed, x, y)).toBe(true);
		}
		expect(coversPoint(closed, 1.5, 0)).toBe(false);
	});

	it("should place each dot's gradient t at its position along the path", () => {
		const { triangles, params } = tessellateGeometricStroke(
			[lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } })],
			dotted("round"),
			0,
			true,
		);

		expect(params).toHaveLength(triangles.length);
		const ts = new Set<number>();
		for (let i = 0; i < params.length; i += 2) {
			ts.add(Number(params[i].toFixed(6)));
		}
		expect([...ts]).toEqual([0, 0.3, 0.6, 0.9]);
	});
});

describe("tessellateGeometricStroke gradient t", () => {
	it("should count t over every subpath of the path", () => {
		// Two 10-unit subpaths: the first spans t 0..0.5, the second 0.5..1.
		const { triangles, params } = tessellateGeometricStroke(
			[
				lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } }),
				lineSeg({ x: 30, y: 0 }, { start: { x: 20, y: 0 }, isMoved: true }),
			],
			profiled(),
			0,
			true,
		);

		const tsAt = (fromX: number, toX: number) =>
			params.filter(
				(_, i) => i % 2 === 0 && triangles[i] >= fromX && triangles[i] <= toX,
			);
		expect(Math.min(...tsAt(0, 10))).toBeCloseTo(0);
		expect(Math.max(...tsAt(0, 10))).toBeCloseTo(0.5);
		expect(Math.min(...tsAt(20, 30))).toBeCloseTo(0.5);
		expect(Math.max(...tsAt(20, 30))).toBeCloseTo(1);
	});
});

describe("tessellateGeometricStroke with a width profile", () => {
	it.each([
		false,
		true,
	])("should stretch the profile once over every subpath of the path (arc params: %s)", (wantArcParams) => {
		// Two 10-unit subpaths: t = 0.25 of the whole path is x = 5.
		const { triangles } = tessellateGeometricStroke(
			[
				lineSeg({ x: 10, y: 0 }, { start: { x: 0, y: 0 } }),
				lineSeg({ x: 30, y: 0 }, { start: { x: 20, y: 0 }, isMoved: true }),
			],
			profiled(PEAK_AT_QUARTER),
			0,
			wantArcParams,
		);

		expect(widestX(triangles, [0, 10, 20, 30])).toBeCloseTo(5, 0);
		expect(halfWidthAt(triangles, 25)).toBeLessThan(
			halfWidthAt(triangles, 5) / 2,
		);
	});

	it("should read the profile at each dash's place along the whole path", () => {
		// Dashes cover 0..5 and 10..15; t = 0.625 of the path is x = 12.5.
		const { triangles } = tessellateGeometricStroke(
			[lineSeg({ x: 20, y: 0 }, { start: { x: 0, y: 0 } })],
			{
				...profiled([
					{ t: 0, side1: 0.2, side2: 0.2 },
					{ t: 0.625, side1: 1, side2: 1 },
					{ t: 1, side1: 0.2, side2: 0.2 },
				]),
				dashArray: [5, 5],
			},
			0,
			false,
		);

		expect(widestX(triangles, [0, 5, 10, 15])).toBeCloseTo(12.5, 0);
		expect(halfWidthAt(triangles, 3)).toBeLessThan(
			halfWidthAt(triangles, 12.5) / 2,
		);
	});
});

/** A 1-unit-wide stroke dashed as a dot every 3 units. */
function dotted(lineCap: LineCap): GeometricStrokeShape {
	return {
		width: 1,
		sizeByPressure: 0,
		lineCap,
		lineJoin: "round",
		miterLimit: 4,
		dashArray: [0, 3],
	};
}

const PEAK_AT_QUARTER: StrokeWidthPoint[] = [
	{ t: 0, side1: 0.2, side2: 0.2 },
	{ t: 0.25, side1: 1, side2: 1 },
	{ t: 0.5, side1: 0.2, side2: 0.2 },
	{ t: 1, side1: 0.2, side2: 0.2 },
];

/** A 4-unit-wide butt-capped stroke, resized by `strokeWidths` when given. */
function profiled(strokeWidths?: StrokeWidthPoint[]): GeometricStrokeShape {
	return {
		width: 4,
		sizeByPressure: 0,
		lineCap: "butt",
		lineJoin: "round",
		miterLimit: 4,
		strokeWidths,
	};
}

/** The x, sampled every 0.5 inside the drawn ranges, where the band is widest. */
function widestX(triangles: number[], ranges: number[]): number {
	let best = { x: Number.NaN, halfWidth: -1 };
	for (let i = 0; i < ranges.length; i += 2) {
		for (let x = ranges[i] + 0.25; x < ranges[i + 1]; x += 0.5) {
			const halfWidth = halfWidthAt(triangles, x);
			if (halfWidth > best.halfWidth) best = { x, halfWidth };
		}
	}
	return best.x;
}

/** How far the band reaches above a horizontal path at `x`. */
function halfWidthAt(triangles: number[], x: number): number {
	let covered = 0;
	let uncovered = 10;
	while (uncovered - covered > 1e-3) {
		const y = (covered + uncovered) / 2;
		if (coversPoint(triangles, x, y)) covered = y;
		else uncovered = y;
	}
	return covered;
}

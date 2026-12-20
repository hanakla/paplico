import { describe, expect, it } from "vitest";
import { lineSeg } from "../../../testUtils/segmentFactory";
import { coversPoint } from "../../../testUtils/triangleSoup";
import { flattenBezierPathWithPressure } from "./bezierFlatten";
import {
	applyDashPattern,
	interpolateStrokeWidths,
	type StrokeTessellateInput,
	tessellateStroke,
} from "./strokeTessellator";

function makeInput(
	overrides: Partial<StrokeTessellateInput>,
): StrokeTessellateInput {
	return {
		points: [],
		pressures: [],
		baseWidth: 10,
		sizeByPressure: 0,
		lineCap: "butt",
		lineJoin: "miter",
		miterLimit: 4,
		isClosed: false,
		...overrides,
	};
}

describe("tessellateStroke", () => {
	it.each([
		"round",
		"bevel",
		"miter",
	] as const)("should cover the interior of an SVG curve with %s joins", (lineJoin) => {
		const { points, pressures } = flattenBezierPathWithPressure(
			[
				lineSeg({ x: 0, y: 0 }, { start: { x: 0, y: -24 } }),
				lineSeg(
					{ x: -8.7, y: 8.7 },
					{
						cp1: { x: 0, y: 4.81 },
						cp2: { x: 4.8, y: 0 },
					},
				),
				lineSeg({ x: -32, y: 8.7 }),
			],
			{ curveTolerance: 0.0625 },
		);
		for (const direction of [1, -1]) {
			const mirrored = points.map((value, index) =>
				index % 2 === 0 ? value * direction : value,
			);
			const { vertices } = tessellateStroke(
				makeInput({ points: mirrored, pressures, baseWidth: 2.66, lineJoin }),
			);
			for (let i = 2; i < mirrored.length - 2; i += 2) {
				for (const dx of [-0.5, 0, 0.5]) {
					for (const dy of [-0.5, 0, 0.5]) {
						expect(
							coversPoint(vertices, mirrored[i] + dx, mirrored[i + 1] + dy),
						).toBe(true);
					}
				}
			}
		}
	});
	it("should return empty result for fewer than 2 points", () => {
		const single = tessellateStroke(
			makeInput({ points: [0, 0], pressures: [1] }),
		);
		expect(single.vertices).toHaveLength(0);
		expect(single.count).toBe(0);

		const empty = tessellateStroke(makeInput({ points: [], pressures: [] }));
		expect(empty.count).toBe(0);
	});

	it("should produce a rectangle (2 triangles) for a horizontal line with butt cap", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 10,
				lineCap: "butt",
			}),
		);

		// 2 triangles for the body segment, no caps
		expect(result.count).toBe(6); // 2 triangles × 3 vertices
		expect(result.vertices).toHaveLength(12); // 6 vertices × 2 floats
	});

	it("should produce additional geometry for round caps", () => {
		const butt = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				lineCap: "butt",
			}),
		);

		const round = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				lineCap: "round",
			}),
		);

		// Round caps add half-circle fan triangles at each end
		expect(round.count).toBeGreaterThan(butt.count);
	});

	it("round cap vertices should extend beyond the stroke endpoint (outward)", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 20,
				lineCap: "round",
			}),
		);

		const butt = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 20,
				lineCap: "butt",
			}),
		);

		const xValues = result.vertices.filter((_, i) => i % 2 === 0);
		const buttXValues = butt.vertices.filter((_, i) => i % 2 === 0);

		// Butt cap: x stays within [0, 100]
		expect(Math.min(...buttXValues)).toBeCloseTo(0, 5);
		expect(Math.max(...buttXValues)).toBeCloseTo(100, 5);

		// Round cap: x extends beyond [0, 100] by ~halfWidth (10)
		expect(Math.min(...xValues)).toBeLessThan(-1);
		expect(Math.max(...xValues)).toBeGreaterThan(101);
	});

	it("should produce additional geometry for square caps", () => {
		const butt = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				lineCap: "butt",
			}),
		);

		const square = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				lineCap: "square",
			}),
		);

		// Square caps add 2 triangles at each end (4 total)
		expect(square.count).toBe(butt.count + 12); // 4 triangles × 3 vertices
	});

	it("should produce join geometry for a right-angle path", () => {
		const result = tessellateStroke(
			makeInput({
				// L-shaped path: right then up
				points: [0, 0, 100, 0, 100, 100],
				pressures: [1, 1, 1],
				lineJoin: "bevel",
				lineCap: "butt",
			}),
		);

		expect(coversPoint(result.vertices, 99, 1)).toBe(true);
		expect(coversPoint(result.vertices, 101, -1)).toBe(true);
	});

	describe("join side", () => {
		// L-shaped path turning left: the outer corner extension is (110, -10).
		const leftTurn = { points: [0, 0, 100, 0, 100, 100], pressures: [1, 1, 1] };
		// Mirrored path turning right: the outer corner extension is (110, 10).
		const rightTurn = {
			points: [0, 0, 100, 0, 100, -100],
			pressures: [1, 1, 1],
		};

		it("should emit the miter tip on the outer side of the corner", () => {
			const left = tessellateStroke(
				makeInput({ ...leftTurn, baseWidth: 20, lineJoin: "miter" }),
			);
			expect(hasBodyVertexNear(left, 110, -10)).toBe(true);

			const right = tessellateStroke(
				makeInput({ ...rightTurn, baseWidth: 20, lineJoin: "miter" }),
			);
			expect(hasBodyVertexNear(right, 110, 10)).toBe(true);
		});

		it("should meet the body quads at the inner offset intersection", () => {
			const left = tessellateStroke(
				makeInput({ ...leftTurn, baseWidth: 20, lineJoin: "bevel" }),
			);
			expect(hasBodyVertexNear(left, 90, 10)).toBe(true);
			expect(hasBodyVertexNear(left, 100, 10)).toBe(false);
			expect(hasBodyVertexNear(left, 90, 0)).toBe(false);

			const right = tessellateStroke(
				makeInput({ ...rightTurn, baseWidth: 20, lineJoin: "bevel" }),
			);
			expect(hasBodyVertexNear(right, 90, -10)).toBe(true);
			expect(hasBodyVertexNear(right, 100, -10)).toBe(false);
			expect(hasBodyVertexNear(right, 90, 0)).toBe(false);
		});

		it("should leave the bodies untrimmed when the inner intersection lies beyond a segment", () => {
			// The second segment is shorter than the inner offset reach.
			const result = tessellateStroke(
				makeInput({
					points: [0, 0, 100, 0, 100, 5],
					pressures: [1, 1, 1],
					baseWidth: 20,
					lineJoin: "bevel",
					lineCap: "butt",
				}),
			);
			expect(hasBodyVertexNear(result, 100, 10)).toBe(true);
			expect(hasBodyVertexNear(result, 90, 0)).toBe(true);
		});

		it("should emit the round fan on the outer side of the corner", () => {
			const result = tessellateStroke(
				makeInput({ ...leftTurn, baseWidth: 20, lineJoin: "round" }),
			);
			// Fan vertices lie on the outer quadrant of the hw=10 circle around
			// the corner: x > 100 and y < 0.
			const fan: Array<[number, number]> = [];
			for (let i = 0; i < result.count; i++) {
				const x = result.vertices[i * 2];
				const y = result.vertices[i * 2 + 1];
				if (x > 100 + 1e-6 && y < -1e-6) fan.push([x, y]);
			}
			expect(fan.length).toBeGreaterThan(0);
			for (const [x, y] of fan) {
				expect(Math.hypot(x - 100, y)).toBeCloseTo(10, 5);
			}
		});

		it("should keep the bevel corner chamfered between the strip edges", () => {
			const result = tessellateStroke(
				makeInput({ ...leftTurn, baseWidth: 20, lineJoin: "bevel" }),
			);
			expect(hasBodyVertexNear(result, 100, -10)).toBe(true);
			expect(hasBodyVertexNear(result, 110, 0)).toBe(true);
			expect(hasBodyVertexNear(result, 110, -10)).toBe(false);
		});
	});

	describe("adaptive arc subdivision", () => {
		const leftTurn = { points: [0, 0, 100, 0, 100, 100], pressures: [1, 1, 1] };

		it("should subdivide round joins finer as zoom increases", () => {
			expect(roundJoinFanVertexCount(8)).toBeGreaterThan(
				roundJoinFanVertexCount(1),
			);
		});

		it("should subdivide round joins finer for wider strokes", () => {
			expect(roundJoinFanVertexCount(1, 80)).toBeGreaterThan(
				roundJoinFanVertexCount(1, 8),
			);
		});

		it("should keep round join chords within the device-space error budget", () => {
			for (const zoom of [1, 4]) {
				const result = tessellateStroke(
					makeInput({ ...leftTurn, baseWidth: 20, lineJoin: "round", zoom }),
				);
				// Angular positions of the outer fan vertices (radius-10 circle
				// around the corner, outer quadrant including both arc ends).
				const angles: number[] = [];
				for (let i = 0; i < result.count; i++) {
					const dx = result.vertices[i * 2] - 100;
					const dy = result.vertices[i * 2 + 1];
					if (
						Math.abs(Math.hypot(dx, dy) - 10) < 1e-6 &&
						dx > -1e-6 &&
						dy < 1e-6
					) {
						angles.push(Math.atan2(dy, dx));
					}
				}
				const sorted = [
					...new Set(angles.map((a) => Number(a.toFixed(9)))),
				].toSorted((a, b) => a - b);
				expect(sorted.length).toBeGreaterThan(2);
				let maxGap = 0;
				for (let i = 1; i < sorted.length; i++) {
					maxGap = Math.max(maxGap, sorted[i] - sorted[i - 1]);
				}
				const sagitta = 10 * (1 - Math.cos(maxGap / 2));
				expect(sagitta).toBeLessThanOrEqual(0.25 / zoom + 1e-6);
			}
		});

		function roundJoinFanVertexCount(zoom: number, baseWidth = 20): number {
			const result = tessellateStroke(
				makeInput({ ...leftTurn, baseWidth, lineJoin: "round", zoom }),
			);
			let fan = 0;
			for (let i = 0; i < result.count; i++) {
				const x = result.vertices[i * 2];
				const y = result.vertices[i * 2 + 1];
				if (x > 100 + 1e-6 && y < -1e-6) fan++;
			}
			return fan;
		}
	});

	it("should produce more geometry for round joins than bevel joins", () => {
		const points = [0, 0, 100, 0, 100, 100];
		const pressures = [1, 1, 1];

		const bevel = tessellateStroke(
			makeInput({ points, pressures, lineJoin: "bevel", lineCap: "butt" }),
		);

		const round = tessellateStroke(
			makeInput({ points, pressures, lineJoin: "round", lineCap: "butt" }),
		);

		expect(round.count).toBeGreaterThan(bevel.count);
	});

	it("should fall back to bevel when miter limit is exceeded", () => {
		// Very sharp angle that exceeds miter limit
		const sharp = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0, 99, 1],
				pressures: [1, 1, 1],
				lineJoin: "miter",
				miterLimit: 1,
				lineCap: "butt",
			}),
		);

		const bevel = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0, 99, 1],
				pressures: [1, 1, 1],
				lineJoin: "bevel",
				lineCap: "butt",
			}),
		);

		// With miterLimit=1 on a sharp angle, miter should fall back to bevel
		expect(sharp.count).toBe(bevel.count);
	});

	it("should produce variable width segments with pressure", () => {
		const uniform = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 20,
				sizeByPressure: 0,
			}),
		);

		const variable = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 0.5],
				baseWidth: 20,
				sizeByPressure: 1,
			}),
		);

		// Both should produce 2 triangles (same topology)
		expect(uniform.count).toBe(variable.count);

		// But the vertex positions differ: variable width tapers
		// Uniform half-width at both ends = 10
		// Variable: start hw = 20*0.5*(1 - 1*(1-1)) = 10
		//           end hw = 20*0.5*(1 - 1*(1-0.5)) = 5
		expect(uniform.vertices).not.toEqual(variable.vertices);
	});

	it("should produce no caps for closed paths", () => {
		// Triangle path
		const open = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0, 50, 100],
				pressures: [1, 1, 1],
				isClosed: false,
				lineCap: "round",
				lineJoin: "bevel",
			}),
		);

		const closed = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0, 50, 100],
				pressures: [1, 1, 1],
				isClosed: true,
				lineCap: "round",
				lineJoin: "bevel",
			}),
		);

		// Closed path: no caps but extra closing join
		// Open: 2 body segments (4 tri) + 1 join (1 tri) + 2 round caps (many tri)
		// Closed: 2 body segments (4 tri) + 2 joins (2 tri, closing the path) + 0 caps
		// Closed should have fewer vertices than open with round caps
		expect(closed.count).toBeLessThan(open.count);
	});

	it("should skip zero-length segments", () => {
		const result = tessellateStroke(
			makeInput({
				// Three points but second and third are the same
				points: [0, 0, 100, 0, 100, 0],
				pressures: [1, 1, 1],
				lineCap: "butt",
			}),
		);

		// Only one valid segment (0,0 → 100,0), zero-length (100,0 → 100,0) skipped
		expect(result.count).toBe(6); // 2 triangles × 3 vertices
	});

	it("should produce valid winding order (all CCW triangles)", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0, 100, 100, 0, 100],
				pressures: [1, 1, 1, 1],
				lineJoin: "miter",
				lineCap: "butt",
			}),
		);

		const verts = result.vertices;
		for (let i = 0; i < verts.length; i += 6) {
			const ax = verts[i];
			const ay = verts[i + 1];
			const bx = verts[i + 2];
			const by = verts[i + 3];
			const cx = verts[i + 4];
			const cy = verts[i + 5];
			const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
			expect(cross).toBeGreaterThanOrEqual(0);
		}
	});

	it("should render signed asymmetric widths around their shifted center", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 20,
				strokeWidths: [
					{ t: 0, side1: 1, side2: -0.5 },
					{ t: 1, side1: 1, side2: -0.5 },
				],
			}),
		);

		const yValues = result.vertices.filter((_, index) => index % 2 === 1);
		expect(Math.min(...yValues)).toBeCloseTo(5, 5);
		expect(Math.max(...yValues)).toBeCloseTo(10, 5);
		expect(result.vertices.every(Number.isFinite)).toBe(true);
	});

	it("should take the earlier point's pressure where a profiled stroke repeats a point", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 50, 0, 50, 0, 100, 0],
				pressures: [1, 1, 0.2, 0.2],
				baseWidth: 20,
				sizeByPressure: 1,
				strokeWidths: [
					{ t: 0, side1: 1, side2: 1 },
					{ t: 1, side1: 1, side2: 1 },
				],
			}),
		);

		const halfWidthsAtRepeat = result.vertices
			.filter((_, index) => index % 2 === 0)
			.flatMap((x, vertex) =>
				Math.abs(x - 50) < 1e-6
					? [Math.abs(result.vertices[vertex * 2 + 1])]
					: [],
			);
		expect(Math.max(...halfWidthsAtRepeat)).toBeCloseTo(10, 5);
	});

	it("should erase across the band the width profile resized", () => {
		// The width moves the band to y=[0, 10]; erasing side1 to 0 leaves the
		// band's lower half, y=[0, 5].
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				baseWidth: 20,
				strokeWidths: [
					{ t: 0, side1: 1, side2: 0 },
					{ t: 1, side1: 1, side2: 0 },
				],
				strokeErasure: [
					{ t: 0, side1: 0, side2: 1 },
					{ t: 1, side1: 0, side2: 1 },
				],
			}),
		);

		const yValues = result.vertices.filter((_, index) => index % 2 === 1);
		expect(Math.min(...yValues)).toBeCloseTo(0, 5);
		expect(Math.max(...yValues)).toBeCloseTo(5, 5);
	});

	it("should omit a stroke erased down to a non-positive half width", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				strokeErasure: [
					{ t: 0, side1: 1, side2: -1 },
					{ t: 1, side1: 1, side2: -1 },
				],
			}),
		);

		expect(result.count).toBe(0);
	});

	it("should split erased regions at interpolated zero crossings", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				lineCap: "round",
				strokeErasure: [{ t: 0.5, side1: -1, side2: -1 }],
			}),
		);

		expect(result.count).toBeGreaterThan(0);
		expectTrianglesDoNotCrossXGap(result.vertices, 25, 75);
	});

	it("should split a curved polyline without bridging its erased region", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 50, 50, 100, 0],
				pressures: [1, 1, 1],
				lineJoin: "round",
				strokeErasure: [{ t: 0.5, side1: -1, side2: -1 }],
			}),
		);

		expect(result.vertices.every(Number.isFinite)).toBe(true);
		expectTrianglesDoNotCrossXGap(result.vertices, 25, 75);
	});

	it("should keep joins and caps finite when one signed side is negative", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 50, 0, 50, 50],
				pressures: [1, 1, 1],
				lineCap: "round",
				lineJoin: "round",
				strokeWidths: [
					{ t: 0, side1: 1, side2: -0.5 },
					{ t: 1, side1: 1, side2: -0.5 },
				],
			}),
		);

		expect(result.count).toBeGreaterThan(12);
		expect(result.vertices.every(Number.isFinite)).toBe(true);
	});

	it("should keep a signed asymmetric closed-path seam continuous", () => {
		const input = makeInput({
			points: [0, 0, 100, 0, 100, 100, 0, 100, 0, 0],
			pressures: [1, 1, 1, 1, 1],
			baseWidth: 20,
			isClosed: true,
			lineCap: "round",
			lineJoin: "round",
			strokeWidths: [
				{ t: 0, side1: 1, side2: -0.5 },
				{ t: 1, side1: 1, side2: -0.5 },
			],
		});
		const result = tessellateStroke(input);
		const buttResult = tessellateStroke({ ...input, lineCap: "butt" });

		// The closing body's end and the first body's start meet at the inner
		// offset intersection, so the seam has no gap.
		const firstStart = getBodySegmentEndpoints(result.vertices, 0, 0, 0);
		const closingEnd = getBodySegmentEndpoints(result.vertices, 3, 0, 0);
		const shared = firstStart.filter((a) =>
			closingEnd.some((b) => a.x === b.x && a.y === b.y),
		);

		expect(shared).toHaveLength(1);
		expect(result.count).toBeGreaterThan(0);
		expect(result.vertices.every(Number.isFinite)).toBe(true);
		expect(result).toEqual(buttResult);
	});
});

describe("tessellateStroke alignment", () => {
	// Counter-clockwise square (positive signed area), so the left-of-travel
	// normal points inward and a negative alignShift is the outward one.
	const ccwSquare = [0, 0, 10, 0, 10, 10, 0, 10, 0, 0];
	const pressures = [1, 1, 1, 1, 1];

	function alignedBounds(overrides: Partial<StrokeTessellateInput>) {
		const { vertices } = tessellateStroke(
			makeInput({
				points: ccwSquare,
				pressures,
				baseWidth: 4,
				isClosed: true,
				...overrides,
			}),
		);
		return verticesBounds(vertices);
	}

	it("should straddle the path when alignShift is 0", () => {
		expect(alignedBounds({ alignShift: 0 })).toEqual([-2, -2, 12, 12]);
	});

	it("should put the whole band outside a counter-clockwise ring", () => {
		expect(alignedBounds({ alignShift: -1 })).toEqual([-4, -4, 14, 14]);
	});

	it("should put the whole band inside a counter-clockwise ring", () => {
		expect(alignedBounds({ alignShift: 1 })).toEqual([0, 0, 10, 10]);
	});

	it("should put the band outside a clockwise ring with the opposite sign", () => {
		const clockwise = [0, 0, 0, 10, 10, 10, 10, 0, 0, 0];

		expect(alignedBounds({ points: clockwise, alignShift: 1 })).toEqual([
			-4, -4, 14, 14,
		]);
	});

	it("should shift by the visible half width when strokeWidths narrow the band", () => {
		// Half the width on both sides: the band is 2 wide, and its inner edge
		// must land on the path rather than overshooting by the base half width.
		expect(
			alignedBounds({
				alignShift: -1,
				strokeWidths: [
					{ t: 0, side1: 0.5, side2: 0.5 },
					{ t: 1, side1: 0.5, side2: 0.5 },
				],
			}),
		).toEqual([-2, -2, 12, 12]);
	});

	it("should keep a wide outside band on a sharp corner of a dense ring", () => {
		// An equilateral triangle sampled every unit: the stroke is far wider
		// than any segment, and each corner turns 120 degrees. The band must
		// reach every path point, and its miter tip must still reach the
		// intersection of the outer edges, 2 widths out along the bisector.
		const corners = [
			[0, 0],
			[100, 0],
			[50, 86.6],
		];
		const points: number[] = [];
		for (let side = 0; side < 3; side++) {
			const [ax, ay] = corners[side];
			const [bx, by] = corners[(side + 1) % 3];
			for (let step = 0; step < 100; step++) {
				points.push(
					ax + ((bx - ax) * step) / 100,
					ay + ((by - ay) * step) / 100,
				);
			}
		}
		points.push(0, 0);
		const pressures = new Array(points.length / 2).fill(1);

		const { vertices } = tessellateStroke(
			makeInput({
				points,
				pressures,
				baseWidth: 20,
				lineJoin: "miter",
				miterLimit: 4,
				isClosed: true,
				alignShift: -1,
			}),
		);

		for (let index = 0; index < points.length; index += 2) {
			expect(coversPoint(vertices, points[index], points[index + 1])).toBe(
				true,
			);
		}
		expect(verticesBounds(vertices)[2]).toBeCloseTo(
			100 + 40 * Math.cos(Math.PI / 6),
			2,
		);
	});

	it("should leave an open polyline untouched when alignShift is 0", () => {
		const points = [0, 0, 10, 0, 10, 10];
		const baseline = tessellateStroke(
			makeInput({ points, pressures: [1, 1, 1] }),
		);
		const explicitZero = tessellateStroke(
			makeInput({ points, pressures: [1, 1, 1], alignShift: 0 }),
		);

		expect(explicitZero).toEqual(baseline);
	});
});

describe("applyDashPattern", () => {
	it("should return input as-is for empty dashArray", () => {
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		const result = applyDashPattern(points, pressures, [], 0);

		expect(result).toHaveLength(1);
		expect(result[0].points).toEqual(points);
		expect(result[0].pressures).toEqual(pressures);
	});

	it("should return input as-is for all-zero dashArray", () => {
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		const result = applyDashPattern(points, pressures, [0, 0], 0);

		expect(result).toHaveLength(1);
		expect(result[0].points).toEqual(points);
	});

	it("should split a horizontal line into equal dashes", () => {
		// 100-unit line with [10, 10] pattern → 5 dashes of 10 units each
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		const result = applyDashPattern(points, pressures, [10, 10], 0);

		expect(result).toHaveLength(5);

		for (const sub of result) {
			const startX = sub.points[0];
			const endX = sub.points[sub.points.length - 2];
			expect(endX - startX).toBeCloseTo(10, 5);
		}
	});

	it("should double odd-length dashArray per SVG spec", () => {
		// [10] → [10, 10] → same as above
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		const result = applyDashPattern(points, pressures, [10], 0);

		expect(result).toHaveLength(5);
	});

	it("should apply dashOffset correctly", () => {
		// 100-unit line, [20, 10] pattern, offset 5
		// First dash starts at 0, offset=5 means 15 units of first dash remain
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		const result = applyDashPattern(points, pressures, [20, 10], 5);

		// First dash: 15 units (20-5), then gap 10, dash 20, gap 10, dash 20, gap 10, dash 15 (partial)
		expect(result.length).toBeGreaterThanOrEqual(3);

		// First dash should start at x=0 and end at x=15
		expect(result[0].points[0]).toBeCloseTo(0);
		expect(result[0].points[result[0].points.length - 2]).toBeCloseTo(15, 5);
	});

	it("should interpolate pressure at dash boundaries", () => {
		// 100-unit line, pressure goes from 0 at start to 1 at end
		const points = [0, 0, 100, 0];
		const pressures = [0, 1];
		const result = applyDashPattern(points, pressures, [50, 50], 0);

		// One dash from 0 to 50
		expect(result).toHaveLength(1);

		// End pressure should be ~0.5 (interpolated at 50% of 100)
		const endPressure = result[0].pressures[result[0].pressures.length - 1];
		expect(endPressure).toBeCloseTo(0.5, 5);
	});

	it("should keep the line unbroken across zero-length gaps", () => {
		const result = applyDashPattern([0, 0, 100, 0], [1, 1], [10, 0], 0);

		expect(result.map(({ points }) => [points[0], points.at(-2)])).toEqual(
			Array.from({ length: 10 }, (_, index) => [index * 10, index * 10 + 10]),
		);
	});

	it("should keep the dash that follows a zero-length gap", () => {
		const result = applyDashPattern([0, 0, 30, 0], [1, 1], [5, 0, 5, 10], 0);

		expect(result.map(({ points }) => [points[0], points.at(-2)])).toEqual([
			[0, 5],
			[5, 10],
			[20, 25],
			[25, 30],
		]);
	});

	it("should emit a zero-length dash at every pattern repeat", () => {
		const result = applyDashPattern([0, 0, 10, 0], [1, 1], [0, 3], 0);

		expect(result.map(({ arcOffset }) => arcOffset)).toEqual([0, 3, 6, 9]);
		for (const [index, dot] of result.entries()) {
			expect(dot.points).toEqual([index * 3, 0, index * 3, 0]);
			expect(dot.direction).toEqual([1, 0]);
		}
	});

	it("should move zero-length dashes with dashOffset", () => {
		const result = applyDashPattern([0, 0, 10, 0], [1, 1], [0, 3], 1);

		expect(result.map(({ points }) => points[0])).toEqual([2, 5, 8]);
	});

	it("should give a zero-length dash the direction of the segment it sits on", () => {
		const result = applyDashPattern(
			[0, 0, 10, 0, 10, 10],
			[1, 1, 1],
			[0, 15],
			0,
		);

		expect(result).toHaveLength(2);
		expect(result[0].direction).toEqual([1, 0]);
		expect(result[1].points).toEqual([10, 5, 10, 5]);
		expect(result[1].direction).toEqual([0, 1]);
	});

	it("should leave direction unset on a dash that has length", () => {
		const result = applyDashPattern([0, 0, 100, 0], [1, 1], [10, 10], 0);

		expect(result.every(({ direction }) => direction === undefined)).toBe(true);
	});

	it("should handle multi-segment polylines", () => {
		// L-shaped path: 100 right, then 100 up, total length 200
		const points = [0, 0, 100, 0, 100, 100];
		const pressures = [1, 1, 1];
		const result = applyDashPattern(points, pressures, [30, 20], 0);

		// Total length 200, pattern length 50 → 4 complete cycles → 4 dashes
		expect(result).toHaveLength(4);
	});

	it("should handle negative dashOffset", () => {
		const points = [0, 0, 100, 0];
		const pressures = [1, 1];
		// dashOffset -5 with pattern [20, 10] (total 30)
		// Normalized: -5 mod 30 = 25
		const result = applyDashPattern(points, pressures, [20, 10], -5);
		const resultPositive = applyDashPattern(points, pressures, [20, 10], 25);

		// Should produce the same result as offset 25
		expect(result.length).toBe(resultPositive.length);
	});

	it("should produce more total vertices with dash than without when tessellated", () => {
		const points = [0, 0, 200, 0];
		const pressures = [1, 1];

		const solidResult = tessellateStroke(
			makeInput({ points, pressures, lineCap: "round" }),
		);

		const dashes = applyDashPattern(points, pressures, [20, 10], 0);
		let dashVertexCount = 0;
		for (const dash of dashes) {
			const r = tessellateStroke(
				makeInput({
					points: dash.points,
					pressures: dash.pressures,
					lineCap: "round",
				}),
			);
			dashVertexCount += r.count;
		}

		// Dashed stroke has many more caps → more vertices
		expect(dashVertexCount).toBeGreaterThan(solidResult.count);
	});
});

function hasBodyVertexNear(
	result: { vertices: number[]; count: number },
	x: number,
	y: number,
): boolean {
	for (let i = 0; i < result.count; i++) {
		if (
			Math.hypot(result.vertices[i * 2] - x, result.vertices[i * 2 + 1] - y) <
			1e-6
		) {
			return true;
		}
	}
	return false;
}

function expectTrianglesDoNotCrossXGap(
	vertices: number[],
	gapStart: number,
	gapEnd: number,
): void {
	for (let index = 0; index < vertices.length; index += 6) {
		const xs = [vertices[index], vertices[index + 2], vertices[index + 4]];
		expect(Math.min(...xs) < gapStart && Math.max(...xs) > gapEnd).toBe(false);
	}
}

/** The two body corners of a segment nearest to a target point. */
function getBodySegmentEndpoints(
	vertices: number[],
	segmentIndex: number,
	targetX: number,
	targetY: number,
): { x: number; y: number }[] {
	const offset = segmentIndex * 12;
	const uniqueVertices = new Map<string, { x: number; y: number }>();
	for (let index = offset; index < offset + 12; index += 2) {
		const point = { x: vertices[index], y: vertices[index + 1] };
		uniqueVertices.set(`${point.x},${point.y}`, point);
	}
	return [...uniqueVertices.values()]
		.toSorted(
			(a, b) =>
				Math.hypot(a.x - targetX, a.y - targetY) -
				Math.hypot(b.x - targetX, b.y - targetY),
		)
		.slice(0, 2);
}

describe("tessellateStroke zero-length dash", () => {
	const dot = (
		lineCap: StrokeTessellateInput["lineCap"],
		dotDirection: [number, number],
	) =>
		tessellateStroke(
			makeInput({
				points: [50, 50, 50, 50],
				pressures: [1, 1],
				lineCap,
				dotDirection,
			}),
		);

	it("should draw a round cap as a full circle of the stroke width", () => {
		const [minX, minY, maxX, maxY] = verticesBounds(
			dot("round", [1, 0]).vertices,
		);

		expect(minX).toBeCloseTo(45, 5);
		expect(maxX).toBeCloseTo(55, 5);
		expect(minY).toBeCloseTo(45, 1);
		expect(maxY).toBeCloseTo(55, 1);
		expect(coversPoint(dot("round", [1, 0]).vertices, 53, 53)).toBe(true);
		expect(coversPoint(dot("round", [1, 0]).vertices, 54.5, 54.5)).toBe(false);
	});

	it("should draw a square cap as a square aligned with the path direction", () => {
		const { vertices } = dot("square", [Math.SQRT1_2, Math.SQRT1_2]);

		// A 10-unit square turned 45 degrees reaches 5 * sqrt(2) along the axes
		// and leaves the axis-aligned corners empty.
		expect(coversPoint(vertices, 50, 56.5)).toBe(true);
		expect(coversPoint(vertices, 56.5, 50)).toBe(true);
		expect(coversPoint(vertices, 54.5, 54.5)).toBe(false);
	});

	it("should draw nothing with a butt cap", () => {
		expect(dot("butt", [1, 0]).count).toBe(0);
	});

	it("should draw nothing for coincident points without a direction", () => {
		const result = tessellateStroke(
			makeInput({
				points: [50, 50, 50, 50],
				pressures: [1, 1],
				lineCap: "round",
			}),
		);

		expect(result.count).toBe(0);
	});

	it("should give every dot vertex the dash's t along the whole stroke", () => {
		const result = tessellateStroke(
			makeInput({
				points: [30, 0, 30, 0],
				pressures: [1, 1],
				lineCap: "round",
				dotDirection: [1, 0],
				emitArcParams: true,
				pathArc: { arcOffset: 30, totalArcLength: 100 },
			}),
		);

		expect(result.vertexParams).toHaveLength(result.vertices.length);
		for (let i = 0; i < result.vertexParams.length; i += 2) {
			expect(result.vertexParams[i]).toBeCloseTo(0.3, 5);
		}
	});
});

describe("applyDashPattern arc offsets", () => {
	it("should report each dash's start arc length within the polyline", () => {
		const result = applyDashPattern([0, 0, 100, 0], [1, 1], [30, 20], 0);

		expect(result.map(({ arcOffset }) => arcOffset)).toEqual([0, 50]);
	});

	it("should offset the first dash start when dashOffset shifts the pattern", () => {
		const result = applyDashPattern([0, 0, 100, 0], [1, 1], [30, 20], 10);

		expect(result.map(({ arcOffset }) => arcOffset)).toEqual([0, 40, 90]);
	});
});

describe("tessellateStroke gradient params", () => {
	it("should not emit params unless emitArcParams is set", () => {
		const result = tessellateStroke(
			makeInput({ points: [0, 0, 100, 0], pressures: [1, 1] }),
		);

		expect(result.vertexParams).toEqual([]);
	});

	it("should emit one (t, u) pair per vertex when emitArcParams is set", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				emitArcParams: true,
				pathArc: { arcOffset: 0, totalArcLength: 100 },
			}),
		);

		expect(result.count).toBeGreaterThan(0);
		expect(result.vertexParams.length).toBe(result.count * 2);
	});

	it("should map t from the arc ratio and u from the stroke side", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				emitArcParams: true,
				pathArc: { arcOffset: 0, totalArcLength: 100 },
			}),
		);

		for (let i = 0; i < result.vertices.length; i += 2) {
			const x = result.vertices[i];
			const y = result.vertices[i + 1];
			const pi = i;
			expect(result.vertexParams[pi]).toBeCloseTo(x / 100, 5);
			expect(result.vertexParams[pi + 1]).toBeCloseTo(y > 0 ? 1 : 0, 5);
		}
	});

	it("should keep dash sub-polylines' t continuous with the whole stroke", () => {
		const dashes = applyDashPattern([0, 0, 100, 0], [1, 1], [30, 20], 0);
		const second = dashes[1];
		const result = tessellateStroke(
			makeInput({
				points: second.points,
				pressures: second.pressures,
				emitArcParams: true,
				pathArc: { arcOffset: second.arcOffset, totalArcLength: 100 },
			}),
		);

		const ts: number[] = [];
		for (let i = 0; i < result.vertexParams.length; i += 2) {
			ts.push(result.vertexParams[i]);
		}
		expect(Math.min(...ts)).toBeCloseTo(0.5, 5);
		expect(Math.max(...ts)).toBeCloseTo(0.8, 5);
	});

	it("should remap t into the range the path covers of the stroke it was cut from", () => {
		const result = tessellateStroke(
			makeInput({
				points: [0, 0, 100, 0],
				pressures: [1, 1],
				distanceStart: 50,
				distanceEnd: 50,
				emitArcParams: true,
				pathArc: { arcOffset: 0, totalArcLength: 100 },
			}),
		);

		const ts: number[] = [];
		for (let i = 0; i < result.vertexParams.length; i += 2) {
			ts.push(result.vertexParams[i]);
		}
		expect(Math.min(...ts)).toBeCloseTo(0.25, 5);
		expect(Math.max(...ts)).toBeCloseTo(0.75, 5);
	});
});

describe("interpolateStrokeWidths", () => {
	// A plateau that tapers to zero at the end of the path.
	const taper = [
		{ t: 0, side1: 0.07, side2: 0.07 },
		{ t: 0.433, side1: 0.9, side2: 0.9 },
		{ t: 0.834, side1: 0.88, side2: 0.88 },
		{ t: 1, side1: 0, side2: 0 },
	];

	it("should pass through every width point", () => {
		for (const point of taper) {
			expect(interpolateStrokeWidths(taper, point.t).side1).toBeCloseTo(
				point.side1,
				10,
			);
		}
	});

	it("should keep the same slope on both sides of an interior point", () => {
		const epsilon = 1e-6;
		for (const { t } of taper.slice(1, -1)) {
			const at = interpolateStrokeWidths(taper, t).side1;
			const slopeBefore =
				(at - interpolateStrokeWidths(taper, t - epsilon).side1) / epsilon;
			const slopeAfter =
				(interpolateStrokeWidths(taper, t + epsilon).side1 - at) / epsilon;
			expect(slopeAfter).toBeCloseTo(slopeBefore, 3);
		}
	});

	it("should stay between the neighboring point widths", () => {
		for (let i = 1; i < taper.length; i++) {
			const low = Math.min(taper[i - 1].side1, taper[i].side1);
			const high = Math.max(taper[i - 1].side1, taper[i].side1);
			for (let step = 1; step < 20; step++) {
				const t = taper[i - 1].t + ((taper[i].t - taper[i - 1].t) * step) / 20;
				const { side1 } = interpolateStrokeWidths(taper, t);
				expect(side1).toBeGreaterThanOrEqual(low - 1e-12);
				expect(side1).toBeLessThanOrEqual(high + 1e-12);
			}
		}
	});

	it("should assume full width at the path ends the points do not reach", () => {
		const widths = [{ t: 0.5, side1: 0, side2: 0 }];

		expect(interpolateStrokeWidths(widths, 0).side1).toBe(1);
		expect(interpolateStrokeWidths(widths, 1).side1).toBe(1);
	});
});

/** [minX, minY, maxX, maxY] of a triangle soup, rounded to hide FP noise. */
function verticesBounds(vertices: number[]): number[] {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < vertices.length; i += 2) {
		minX = Math.min(minX, vertices[i]);
		maxX = Math.max(maxX, vertices[i]);
		minY = Math.min(minY, vertices[i + 1]);
		maxY = Math.max(maxY, vertices[i + 1]);
	}
	return [minX, minY, maxX, maxY].map((value) =>
		Math.abs(value) < 1e-9 ? 0 : Number(value.toFixed(6)),
	);
}

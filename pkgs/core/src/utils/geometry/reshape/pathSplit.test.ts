import {
	describe,
	expect,
	it,
} from "../../../../../../node_modules/vitest/dist/index";
import { readStoredBrushSize } from "../../../brush/access";
import { localAppearances } from "../../../document/appearancePresets";
import { createIdentityTransform } from "../../../document/factory";
import type {
	BezierPoint,
	CubicBezierSegment,
	FillAppearance,
	Path,
	StrokeAppearance,
} from "../../../schema";
import {
	createFilledRect,
	KAPPA,
	threeSegmentPath,
} from "../../../testUtils/segmentFactory";
import { createPathsFromRuns } from "../generate/pathOps";
import { evalCubicBezier } from "../primitives/bezier";
import { resolveSegment } from "../primitives/segment";
import { measureSegmentsLength } from "../primitives/strokeRange";
import {
	closePathAtEndpoints,
	mergePathsAtEndpoints,
	splitPathAtAnchor,
	splitPathByEraser,
	splitPathByNormalizedRanges,
	subtractEraserFromFilledPath,
} from "./pathSplit";

// ============================================================================
// splitPathByEraser
// ============================================================================

/** Straight-line path: world(0,0) → world(100,0) */
function straightPath(overrides?: Partial<Path>): Path {
	return {
		id: "p1",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [
			{
				processor: "stroke",
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						},
						brushSettings: { type: "line", size: 2, opacity: 1 },
					},
				},
			} as unknown as StrokeAppearance,
		],
		segments: [
			{
				start: { x: 0, y: 0 },
				cp1: { x: 33, y: 0 },
				cp2: { x: -33, y: 0 },
				end: { x: 100, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
		],
		...overrides,
	};
}

/** Two-segment path: world(0,0) → world(100,0) → world(200,0) */
function twoSegmentPath(): Path {
	return {
		id: "p2",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [
			{
				processor: "stroke",
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						},
						brushSettings: { type: "line", size: 2, opacity: 1 },
					},
				},
			} as unknown as StrokeAppearance,
		],
		segments: [
			{
				start: { x: 0, y: 0 },
				cp1: { x: 33, y: 0 },
				cp2: { x: -33, y: 0 },
				end: { x: 100, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
			{
				// start is implicitly prev.end = (100, 0)
				cp1: { x: 33, y: 0 },
				cp2: { x: -33, y: 0 },
				end: { x: 200, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
		],
	};
}

/** Square filled path: (0,0) → (100,0) → (100,100) → (0,100) → closed */
function squarePath(): Path {
	return {
		id: "pf",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [
			{
				processor: "fill",
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
						},
					},
				},
			} as FillAppearance,
		],
		segments: [
			{
				start: { x: 0, y: 0 },
				cp1: { x: 33, y: 0 },
				cp2: { x: -33, y: 0 },
				end: { x: 100, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
			{
				cp1: { x: 0, y: 33 },
				cp2: { x: 0, y: -33 },
				end: { x: 100, y: 100 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
			{
				cp1: { x: -33, y: 0 },
				cp2: { x: 33, y: 0 },
				end: { x: 0, y: 100 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
			{
				cp1: { x: 0, y: -33 },
				cp2: { x: 0, y: 33 },
				end: { x: 0, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
				isClosed: true,
			},
		],
	};
}

/** Get start and end X coordinates of a path */
function getPathExtents(path: Path): { startX: number; endX: number } {
	const firstSeg = path.segments[0];
	const lastSeg = path.segments[path.segments.length - 1];
	const prevEnd =
		path.segments.length > 1
			? path.segments[path.segments.length - 2].end
			: undefined;

	const resolvedFirst = resolveSegment(firstSeg);
	const resolvedLast = resolveSegment(lastSeg, prevEnd);

	return {
		startX: resolvedFirst.start.x,
		endX: resolvedLast.end.x,
	};
}

/** Verify all segment start/end Y coordinates are approximately 0 */
function expectPathOnXAxis(path: Path) {
	for (let i = 0; i < path.segments.length; i++) {
		const prevEnd = i > 0 ? path.segments[i - 1].end : undefined;
		const resolved = resolveSegment(path.segments[i], prevEnd);
		expect(Math.abs(resolved.start.y)).toBeLessThan(1);
		expect(Math.abs(resolved.end.y)).toBeLessThan(1);
	}
}

// ============================================================================
// Test helpers — after all test cases
// ============================================================================

/**
 * Figure-8 path: two lobes meeting at (0,0).
 * Left lobe centered at (-50,0), right lobe centered at (50,0).
 * Constructed from 4 bezier segments forming a self-intersecting closed path.
 */
function figure8Path(): Path {
	const R = 50;
	const K = R * KAPPA;
	return {
		id: "fig8",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [
			{
				processor: "fill",
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
						},
					},
				},
			} as FillAppearance,
		],
		segments: [
			// Start at origin, go to left lobe top
			{
				start: { x: 0, y: 0 },
				cp1: { x: -K, y: K },
				cp2: { x: K, y: 0 },
				end: { x: -R, y: R },
				isMoved: true,
			} as CubicBezierSegment,
			// Left lobe top to left lobe bottom (via left side)
			{
				cp1: { x: -K, y: 0 },
				cp2: { x: -K, y: 0 },
				end: { x: -R, y: -R },
			} as CubicBezierSegment,
			// Left lobe bottom back to origin, cross over to right lobe top
			{
				cp1: { x: K, y: 0 },
				cp2: { x: -K, y: -K },
				end: { x: 0, y: 0 },
			} as CubicBezierSegment,
			// Origin to right lobe top
			{
				cp1: { x: K, y: -K },
				cp2: { x: -K, y: 0 },
				end: { x: R, y: -R },
			} as CubicBezierSegment,
			// Right lobe top to right lobe bottom
			{
				cp1: { x: K, y: 0 },
				cp2: { x: K, y: 0 },
				end: { x: R, y: R },
			} as CubicBezierSegment,
			// Right lobe bottom back to origin (close)
			{
				cp1: { x: -K, y: 0 },
				cp2: { x: K, y: K },
				end: { x: 0, y: 0 },
				isClosed: true,
			} as CubicBezierSegment,
		],
	};
}

function approximateArcFractionAtPoint(
	segment: CubicBezierSegment,
	point: BezierPoint,
): number {
	const { start, cp1, cp2, end } = resolveSegment(segment);
	const samples = 10_000;
	let nearestIndex = 0;
	let nearestDistance = Number.POSITIVE_INFINITY;

	for (let i = 0; i <= samples; i++) {
		const sample = evalCubicBezier(start, cp1, cp2, end, i / samples);
		const distance = Math.hypot(sample.x - point.x, sample.y - point.y);
		if (distance < nearestDistance) {
			nearestIndex = i;
			nearestDistance = distance;
		}
	}

	let totalLength = 0;
	let targetLength = 0;
	let previous = start;
	for (let i = 1; i <= samples; i++) {
		const sample = evalCubicBezier(start, cp1, cp2, end, i / samples);
		const length = Math.hypot(sample.x - previous.x, sample.y - previous.y);
		totalLength += length;
		if (i <= nearestIndex) targetLength += length;
		previous = sample;
	}

	return targetLength / totalLength;
}

/** The profile point nearest to `t`, when one lies within 0.01 of it. */
function pointAt(
	profile: Path["strokeWidths"],
	t: number,
): NonNullable<Path["strokeWidths"]>[number] | undefined {
	return profile?.find((point) => Math.abs(point.t - t) < 0.01);
}

describe("splitPathByEraser", () => {
	it("should return the original path reference for an empty eraser stroke", () => {
		const path = straightPath();
		const result = splitPathByEraser(path, [], 20);

		expect(result).toHaveLength(1);
		expect(result[0]).toBe(path);
	});

	it("should return one path with the original extent when the eraser stroke is far from the path", () => {
		const path = straightPath();
		// The path lies on y=0. The eraser runs along y=500 with radius 20, so it never reaches the path
		const eraserStroke = [
			{ x: 0, y: 500 },
			{ x: 100, y: 500 },
		];
		const result = splitPathByEraser(path, eraserStroke, 20);

		expect(result).toHaveLength(1);
		const ext = getPathExtents(result[0]);
		expect(ext.startX).toBeCloseTo(0, 0);
		expect(ext.endX).toBeCloseTo(100, 0);
	});

	it("should split into two paths around 0-40 and 60-100 when the eraser crosses the middle vertically", () => {
		const path = straightPath();
		// The eraser crosses vertically at x=50. With radius 10 it erases about x=40-60
		const eraserStroke = [
			{ x: 50, y: -30 },
			{ x: 50, y: 30 },
		];
		const result = splitPathByEraser(path, eraserStroke, 10);

		expect(result).toHaveLength(2);

		const [first, second] = result;
		const extFirst = getPathExtents(first);
		const extSecond = getPathExtents(second);

		// First half: starts near 0 and ends near 40
		expect(extFirst.startX).toBeCloseTo(0, -1);
		expect(extFirst.endX).toBeLessThan(50);
		expect(extFirst.endX).toBeGreaterThan(20);

		// Second half: starts near 60 and ends near 100
		expect(extSecond.startX).toBeGreaterThan(50);
		expect(extSecond.startX).toBeLessThan(80);
		expect(extSecond.endX).toBeCloseTo(100, -1);

		// Both lie on the line y≈0
		expectPathOnXAxis(first);
		expectPathOnXAxis(second);

		// The first segment of each piece has a start point and isMoved=true
		for (const p of result) {
			expect(p.segments.length).toBeGreaterThan(0);
			expect(p.segments[0].start).toBeDefined();
			expect(p.segments[0].isMoved).toBe(true);
		}
	});

	it("should return only the rest of the path, with startX > 0, when the start near x=0 is erased", () => {
		const path = straightPath();
		// Erasing x=0 with radius 25 removes about x=0-25
		const eraserStroke = [{ x: 0, y: 0 }];
		const result = splitPathByEraser(path, eraserStroke, 25);

		expect(result).toHaveLength(1);

		const ext = getPathExtents(result[0]);
		// The start is erased, so the remaining startX is beyond about 25
		expect(ext.startX).toBeGreaterThan(10);
		// The end is unchanged
		expect(ext.endX).toBeCloseTo(100, -1);
	});

	it("should return only the first part, with endX < 100, when the end near x=100 is erased", () => {
		const path = straightPath();
		// Erasing x=100 with radius 25 removes about x=75-100
		const eraserStroke = [{ x: 100, y: 0 }];
		const result = splitPathByEraser(path, eraserStroke, 25);

		expect(result).toHaveLength(1);

		const ext = getPathExtents(result[0]);
		// The start is unchanged
		expect(ext.startX).toBeCloseTo(0, -1);
		// The end is erased, so the remaining endX is below about 90
		expect(ext.endX).toBeLessThan(90);
	});

	it("should return an empty array when the eraser stroke covers the whole path", () => {
		const path = straightPath();
		const eraserStroke = [
			{ x: 0, y: 0 },
			{ x: 50, y: 0 },
			{ x: 100, y: 0 },
		];
		const result = splitPathByEraser(path, eraserStroke, 60);

		expect(result).toHaveLength(0);
	});

	it("should split the path in two around a single-point eraser at x=50 with radius 15", () => {
		const path = straightPath();
		const eraserStroke = [{ x: 50, y: 0 }];
		const result = splitPathByEraser(path, eraserStroke, 15);

		expect(result).toHaveLength(2);

		const [first, second] = result;
		const extFirst = getPathExtents(first);
		const extSecond = getPathExtents(second);

		// The first piece ends before 50 and the second starts after 50
		expect(extFirst.endX).toBeLessThan(50);
		expect(extSecond.startX).toBeGreaterThan(50);
	});

	it("should split a two-segment path into x<50 and x>50-200 pieces when the middle of the first segment is erased", () => {
		const path = twoSegmentPath();
		const eraserStroke = [
			{ x: 50, y: -20 },
			{ x: 50, y: 20 },
		];
		const result = splitPathByEraser(path, eraserStroke, 10);

		expect(result.length).toBeGreaterThanOrEqual(2);

		// Sort the results by startX
		const sorted = [...result].sort(
			(a, b) => getPathExtents(a).startX - getPathExtents(b).startX,
		);

		const extFirst = getPathExtents(sorted[0]);
		const extLast = getPathExtents(sorted[sorted.length - 1]);

		// The first piece starts near 0 and ends before 50
		expect(extFirst.startX).toBeCloseTo(0, -1);
		expect(extFirst.endX).toBeLessThan(50);

		// The last piece ends near 200, the end of the second segment
		expect(extLast.endX).toBeCloseTo(200, -1);
	});

	it("should carry the filters, strokeColor and brushSettings, over to the split paths", () => {
		const path = straightPath({
			filters: [
				{
					uid: "stroke-1",
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
							},
							brushSettings: {
								version: 2,
								engine: "dab",
								strokeOpacity: 0.8,
								paintMode: "buildup",
								properties: {
									size: { base: 10 },
									spacing: { base: 0.08 },
									flow: { base: 0.8 },
								},
								tip: {
									kind: "image",
									sources: [
										{ kind: "file", resourceUid: "builtin-brush-pencil" },
									],
									selection: "random",
									angleMode: "fixed",
								},
								randomSeed: 42,
							},
						},
					},
				} satisfies StrokeAppearance,
			],
		});
		const eraserStroke = [
			{ x: 50, y: -20 },
			{ x: 50, y: 20 },
		];
		const result = splitPathByEraser(path, eraserStroke, 10);

		expect(result.length).toBeGreaterThanOrEqual(2);
		for (const p of result) {
			expect(p.filters).toEqual(path.filters);
		}
	});
});

// ============================================================================
// splitPathByEraser — distanceStart/distanceEnd
// ============================================================================

describe("splitPathByEraser — distanceStart/distanceEnd", () => {
	// straightPath runs 100 units along y=0.
	it("should store the length left after the first fragment and before the second when the middle is erased", () => {
		const path = straightPath();
		const eraserStroke = [
			{ x: 50, y: -30 },
			{ x: 50, y: 30 },
		];
		const result = splitPathByEraser(path, eraserStroke, 10);

		expect(result).toHaveLength(2);
		const [frag1, frag2] = result;

		expect(frag1.distanceStart).toBeUndefined();
		expect(frag1.distanceEnd!).toBeCloseTo(
			100 - frag1.segments.at(-1)!.end.x,
			1,
		);
		expect(frag2.distanceStart!).toBeCloseTo(frag2.segments[0].start!.x, 1);
		expect(frag2.distanceEnd).toBeUndefined();
	});

	it("should store the erased length as distanceStart when the head is erased", () => {
		const path = straightPath();
		const eraserStroke = [{ x: 0, y: 0 }];
		const result = splitPathByEraser(path, eraserStroke, 25);

		expect(result).toHaveLength(1);
		expect(result[0].distanceStart!).toBeCloseTo(
			result[0].segments[0].start!.x,
			1,
		);
	});

	it("should store the erased length as distanceEnd when the tail is erased", () => {
		const path = straightPath();
		const eraserStroke = [{ x: 100, y: 0 }];
		const result = splitPathByEraser(path, eraserStroke, 25);

		expect(result).toHaveLength(1);
		expect(result[0].distanceEnd!).toBeCloseTo(
			100 - result[0].segments.at(-1)!.end.x,
			1,
		);
	});

	it("should leave both distances undefined when nothing is erased", () => {
		const path = straightPath();
		const eraserStroke = [
			{ x: 0, y: 500 },
			{ x: 100, y: 500 },
		];
		const result = splitPathByEraser(path, eraserStroke, 20);

		expect(result).toHaveLength(1);
		expect(result[0].distanceStart).toBeUndefined();
		expect(result[0].distanceEnd).toBeUndefined();
	});

	it("should add to the distances a fragment already carries when it is split again", () => {
		const eraserStroke = [
			{ x: 50, y: -30 },
			{ x: 50, y: 30 },
		];
		const localResult = splitPathByEraser(straightPath(), eraserStroke, 10);
		const result = splitPathByEraser(
			{ ...straightPath(), distanceStart: 40, distanceEnd: 70 },
			eraserStroke,
			10,
		);

		expect(result).toHaveLength(2);
		expect(result[0].distanceStart).toBeCloseTo(40);
		expect(result[0].distanceEnd).toBeCloseTo(70 + localResult[0].distanceEnd!);
		expect(result[1].distanceStart).toBeCloseTo(
			40 + localResult[1].distanceStart!,
		);
		expect(result[1].distanceEnd).toBeCloseTo(70);
	});

	it("uses arc-length positions for curved fragment ranges", () => {
		const path = straightPath();
		path.segments = [
			{
				...path.segments[0],
				cp1: { x: 160, y: 180 },
				cp2: { x: -80, y: 60 },
			},
		];
		const resolved = resolveSegment(path.segments[0]);
		const eraserPoint = evalCubicBezier(
			resolved.start,
			resolved.cp1,
			resolved.cp2,
			resolved.end,
			0.55,
		);
		const result = splitPathByEraser(path, [eraserPoint], 3);

		expect(result).toHaveLength(2);
		const firstEnd = result[0].segments.at(-1)!.end;
		const secondStart = result[1].segments[0].start!;
		const length = measureSegmentsLength(path.segments);
		expect(result[0].distanceEnd! / length).toBeCloseTo(
			1 - approximateArcFractionAtPoint(path.segments[0], firstEnd),
			2,
		);
		expect(result[1].distanceStart! / length).toBeCloseTo(
			approximateArcFractionAtPoint(path.segments[0], secondStart),
			2,
		);
	});
});

// ============================================================================
// splitPathByEraser — pressure preservation
// ============================================================================

describe("splitPathByEraser — pressure preservation", () => {
	it("split fragments retain interpolated startPressure/endPressure", () => {
		const path = pressurePath();
		// Erase near the middle
		const eraserStroke = [
			{ x: 50, y: -30 },
			{ x: 50, y: 30 },
		];
		const result = splitPathByEraser(path, eraserStroke, 10);

		expect(result).toHaveLength(2);
		const [frag1, frag2] = result;

		// Fragment 1: starts at ~0.2, ends somewhere below 0.5
		const seg1 = frag1.segments[0];
		expect(seg1.startPressure).toBeCloseTo(0.2, 1);
		expect(seg1.endPressure).toBeDefined();
		expect(seg1.endPressure!).toBeLessThan(0.6);
		expect(seg1.endPressure!).toBeGreaterThan(0.2);

		// Fragment 2: starts somewhere above 0.4, ends at ~0.8
		const seg2 = frag2.segments[0];
		expect(seg2.startPressure).toBeDefined();
		expect(seg2.startPressure!).toBeGreaterThan(0.4);
		expect(seg2.endPressure).toBeCloseTo(0.8, 1);
	});

	it("unsplit path retains original pressure unchanged", () => {
		const path = pressurePath();
		// Miss the path entirely
		const eraserStroke = [{ x: 0, y: 500 }];
		const result = splitPathByEraser(path, eraserStroke, 20);

		expect(result).toHaveLength(1);
		const seg = result[0].segments[0];
		expect(seg.startPressure).toBe(0.2);
		expect(seg.endPressure).toBe(0.8);
	});

	/** Straight path with pressure ramp from 0.2 to 0.8. */
	function pressurePath(): Path {
		return straightPath({
			segments: [
				{
					start: { x: 0, y: 0 },
					cp1: { x: 33, y: 0 },
					cp2: { x: -33, y: 0 },
					end: { x: 100, y: 0 },
					isMoved: true,
					startPressure: 0.2,
					endPressure: 0.8,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
				},
			],
		});
	}
});

describe("splitPathByNormalizedRanges", () => {
	it("should preserve subpath boundaries and closure only for untouched subpaths", () => {
		const path: Path = {
			id: "multiple-subpaths",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: [
				{
					start: { x: 0, y: 0 },
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: 100, y: 0 },
					isMoved: true,
					isClosed: true,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
				},
				{
					start: { x: 300, y: 0 },
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: 400, y: 0 },
					isMoved: true,
					isClosed: true,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
				},
			],
		};

		const result = splitPathByNormalizedRanges(path, [
			{ start: 0.2, end: 0.3 },
		]);

		expect(result).toHaveLength(2);
		expect(result[0].segments[0].isClosed).toBeUndefined();
		expect(result[1].segments).toHaveLength(2);
		expect(result[1].segments[0].isClosed).toBeUndefined();
		expect(result[1].segments[1]).toMatchObject({
			start: { x: 300, y: 0 },
			isMoved: true,
			isClosed: true,
		});
	});
});

// ============================================================================
// subtractEraserFromFilledPath
// ============================================================================

describe("subtractEraserFromFilledPath", () => {
	it("should return the original path reference for an empty eraser stroke", () => {
		const path = squarePath();
		const result = subtractEraserFromFilledPath(path, [], 20);

		expect(result).toHaveLength(1);
		expect(result[0]).toBe(path);
	});

	it("should keep about the same segment count when the eraser is far from the filled path", () => {
		const path = squarePath();
		// The path is the square (0,0)-(100,100). The eraser at (500,500) is far away
		const eraserStroke = [{ x: 500, y: 500 }];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 20);

		expect(result).toHaveLength(1);
		// polygon-clipping may change the exact segment count,
		// but the vertices of the original four sides are kept
		expect(result[0].segments.length).toBeGreaterThanOrEqual(3);
	});

	it("should split the filled path into top and bottom pieces of three or more segments when the eraser crosses its middle", () => {
		const path = squarePath();
		// Cross the middle of the square, y=50, from left to right
		const eraserStroke = [
			{ x: -20, y: 50 },
			{ x: 120, y: 50 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 15);

		expect(result.length).toBeGreaterThanOrEqual(2);

		// Each piece is a closed polygon, so it has at least three segments
		for (const p of result) {
			expect(p.segments.length).toBeGreaterThanOrEqual(3);
			expect(p.type).toBe("path");
		}
	});

	it("should return an empty array when the eraser covers the whole filled path", () => {
		const path = squarePath();
		const eraserStroke = [
			{ x: 50, y: -50 },
			{ x: 50, y: 150 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 200);

		expect(result).toHaveLength(0);
	});

	it("should carry the fill filter, opacity and blendMode over to the split paths", () => {
		const path = squarePath();
		const eraserStroke = [
			{ x: -20, y: 50 },
			{ x: 120, y: 50 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 15);

		expect(result).toHaveLength(2);
		for (const p of result) {
			expect(p.filters).toEqual(path.filters);
			expect(p.opacity).toBe(path.opacity);
			expect(p.blendMode).toBe(path.blendMode);
		}
	});

	it("should reduce the filled area with a single-point eraser of radius 20 at the center", () => {
		const path = squarePath();
		const eraserStroke = [{ x: 50, y: 50 }];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 20);

		// A hole opens, so the path remains but gains segments beyond the original 4 for the hole outline
		const totalSegments = result.reduce((sum, p) => sum + p.segments.length, 0);
		expect(totalSegments).toBeGreaterThan(path.segments.length);
	});

	it("should keep the untouched lobe when only one lobe of a self-intersecting path is erased", () => {
		// Figure-8: the left lobe centered at (-50,0) and the right lobe at (50,0) cross at (0,0)
		const path = figure8Path();
		// Erase only around the right lobe at (50,0)
		const eraserStroke = [
			{ x: 40, y: 0 },
			{ x: 60, y: 0 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 60);

		// The left lobe remains as at least one path
		expect(result.length).toBeGreaterThanOrEqual(1);

		// One remaining path has segments in the left lobe, x < 0
		const hasLeftLobe = result.some((p) =>
			p.segments.some((s) => {
				const resolved = resolveSegment(s, undefined);
				if (!resolved.start) return false;
				return resolved.start.x < -10 || resolved.end.x < -10;
			}),
		);
		expect(hasLeftLobe).toBe(true);
	});

	it("horizontal cut through square produces 2 closed paths within original bounds", () => {
		const path = squarePath();
		const eraserStroke = [
			{ x: -20, y: 50 },
			{ x: 120, y: 50 },
		];
		const eraserRadius = 15;
		const result = subtractEraserFromFilledPath(
			path,
			eraserStroke,
			eraserRadius,
		);

		// Exactly 2 paths: top half and bottom half
		expect(result).toHaveLength(2);

		// Both paths must be closed
		for (const p of result) {
			const last = p.segments[p.segments.length - 1];
			expect(last.isClosed).toBe(true);
		}

		// Resolve all endpoints and verify they stay within original path bounds + tolerance
		const TOLERANCE = 1;
		for (const p of result) {
			for (const seg of p.segments) {
				expect(seg.end.x).toBeGreaterThanOrEqual(-TOLERANCE);
				expect(seg.end.x).toBeLessThanOrEqual(100 + TOLERANCE);
				expect(seg.end.y).toBeGreaterThanOrEqual(-TOLERANCE);
				expect(seg.end.y).toBeLessThanOrEqual(100 + TOLERANCE);
				if (seg.start) {
					expect(seg.start.x).toBeGreaterThanOrEqual(-TOLERANCE);
					expect(seg.start.x).toBeLessThanOrEqual(100 + TOLERANCE);
					expect(seg.start.y).toBeGreaterThanOrEqual(-TOLERANCE);
					expect(seg.start.y).toBeLessThanOrEqual(100 + TOLERANCE);
				}
			}
		}

		// The split boundary should be at y ≈ 35 (50 - 15) and y ≈ 65 (50 + 15)
		const splitY = 50 - eraserRadius; // 35
		const splitYBottom = 50 + eraserRadius; // 65
		const SPLIT_TOL = 1;

		// One path covers the top region (y from 0 to ~35)
		// Another covers the bottom region (y from ~65 to 100)
		const pathsByMinY = result.toSorted((a, b) => {
			const minYA = Math.min(...a.segments.map((s) => s.end.y));
			const minYB = Math.min(...b.segments.map((s) => s.end.y));
			return minYA - minYB;
		});

		const topPath = pathsByMinY[0];
		const bottomPath = pathsByMinY[1];

		// Top path endpoints should all be below y ≈ 35 + tolerance
		for (const seg of topPath.segments) {
			expect(seg.end.y).toBeLessThanOrEqual(splitY + SPLIT_TOL);
		}

		// Bottom path endpoints should all be above y ≈ 65 - tolerance
		for (const seg of bottomPath.segments) {
			expect(seg.end.y).toBeGreaterThanOrEqual(splitYBottom - SPLIT_TOL);
		}
	});

	it("should restore cornerRadius on untouched corners after polygon boolean", () => {
		// Rectangle with cornerRadius on segment 2
		const path = createFilledRect(-100, -50, 200, 100);
		path.segments[2].cornerRadius = 5;
		path.segments[2].cornerSuperellipseN = 3;

		// Eraser touches only the right edge (segment 1): a vertical stroke at x=100
		const eraserStroke = [
			{ x: 100, y: -60 },
			{ x: 100, y: 60 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 15);

		expect(result.length).toBeGreaterThanOrEqual(1);

		const allSegments = result.flatMap((p) => p.segments);

		// The corner at segment 2's end (-100, 50) should have cornerRadius restored
		const cornerEnd = path.segments[2].end; // (-100, 50)
		const match = allSegments.find(
			(s) =>
				Math.abs(s.end.x - cornerEnd.x) < 2 &&
				Math.abs(s.end.y - cornerEnd.y) < 2,
		);
		expect(match).toBeDefined();
		expect((match as { cornerRadius?: number })?.cornerRadius).toBe(5);
		expect(
			(match as { cornerSuperellipseN?: number })?.cornerSuperellipseN,
		).toBe(3);
	});

	it("should handle self-intersecting paths: self-union splits lobes, eraser removes from one lobe", () => {
		const path = figure8Path();

		// Large eraser covering the entire right lobe (center=50,0, radius=60)
		const eraserStroke = [
			{ x: 40, y: 0 },
			{ x: 60, y: 0 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 60);

		// Self-union resolves the 8-shape into two lobes. Eraser covers the right lobe.
		// Left lobe must survive.
		expect(result.length).toBeGreaterThanOrEqual(1);

		const allSegments = result.flatMap((p) => p.segments);

		// Left lobe must survive: segments with endpoints in the left region
		const hasLeftLobe = allSegments.some((s) => s.end.x < -10);
		expect(hasLeftLobe).toBe(true);

		// No segments should be far in the right lobe (eraser removed it)
		const rightLobeOnly = allSegments.filter((s) => s.end.x > 30);
		expect(rightLobeOnly.length).toBe(0);
	});

	it("should create a hole contour when eraser is completely inside the fill", () => {
		// Large rectangle covering -200,-200 to 200,200
		const path = createFilledRect(-200, -200, 400, 400);
		const eraserRadius = 30;

		// Eraser completely inside the rectangle (single point at center, radius 30)
		const eraserStroke = [{ x: 0, y: 0 }];
		const result = subtractEraserFromFilledPath(
			path,
			eraserStroke,
			eraserRadius,
		);

		// Ring concatenation: both outer and hole rings become one Path with 2 subpaths
		expect(result).toHaveLength(1);

		const segs = result[0].segments;

		// Outer contour corners should be present (approximately, after polygon round-trip)
		const outerCorners = [
			{ x: 200, y: -200 },
			{ x: 200, y: 200 },
			{ x: -200, y: 200 },
			{ x: -200, y: -200 },
		];
		for (const corner of outerCorners) {
			const match = segs.find(
				(s) =>
					Math.abs(s.end.x - corner.x) < 2 && Math.abs(s.end.y - corner.y) < 2,
			);
			expect(match).toBeDefined();
		}

		// Two subpaths: outer + hole (each has isMoved start and isClosed end)
		const movedSegments = segs.filter((s) => s.isMoved === true);
		expect(movedSegments).toHaveLength(2);

		const closedSegments = segs.filter((s) => s.isClosed === true);
		expect(closedSegments).toHaveLength(2);

		// Hole contour endpoints should be approximately on a circle of eraserRadius around (0,0)
		// Find where the second subpath starts
		let holeStartIdx = -1;
		let foundFirst = false;
		for (let i = 0; i < segs.length; i++) {
			if (segs[i].isMoved) {
				if (foundFirst) {
					holeStartIdx = i;
					break;
				}
				foundFirst = true;
			}
		}
		expect(holeStartIdx).toBeGreaterThan(0);

		const holeSegs = segs.slice(holeStartIdx);
		expect(holeSegs.length).toBeGreaterThanOrEqual(2);
		for (const hs of holeSegs) {
			const dist = Math.hypot(hs.end.x, hs.end.y);
			expect(dist).toBeGreaterThanOrEqual(eraserRadius - 5);
			expect(dist).toBeLessThanOrEqual(eraserRadius + 5);
		}
	});

	it("should return empty array when entire path is erased", () => {
		// Small rectangle 20x20
		const path = createFilledRect(-10, -10, 20, 20);

		// Large eraser covering the entire path
		const eraserStroke = [
			{ x: -20, y: 0 },
			{ x: 20, y: 0 },
		];
		const result = subtractEraserFromFilledPath(path, eraserStroke, 50);

		expect(result).toEqual([]);
	});
});

// ============================================================================
// splitPathAtAnchor
// ============================================================================

describe("closePathAtEndpoints", () => {
	it("should close the path with a straight segment from end to start and keep both end vertices", () => {
		const path = twoSegmentPath();
		const first = path.segments[0];
		const last = path.segments.at(-1)!;

		const closed = closePathAtEndpoints(path.segments);

		expect(closed).not.toBeNull();
		expect(closed).toHaveLength(path.segments.length + 1);
		expect(closed![0].start).toEqual(first.start);
		const bridge = closed!.at(-1)!;
		expect(bridge.start).toEqual(last.end);
		expect(bridge.end).toEqual(first.start);
		expect(bridge.isClosed).toBe(true);
		expect(bridge.isMoved).toBe(false);
	});

	it("should return null for a path that is already closed", () => {
		const closed = closePathAtEndpoints(twoSegmentPath().segments)!;
		expect(closePathAtEndpoints(closed)).toBeNull();
	});
});

describe("mergePathsAtEndpoints", () => {
	it("should join the two endpoints with a straight segment and keep both end vertices", () => {
		const pathA = straightPath({ id: "a" });
		const pathB = straightPath({
			id: "b",
			segments: [
				{
					...straightPath().segments[0],
					start: { x: 100, y: 40 },
					end: { x: 200, y: 40 },
				},
			],
		});
		const endA = pathA.segments.at(-1)!.end;
		const startB = pathB.segments[0].start!;

		const merged = mergePathsAtEndpoints(pathA, "end", pathB, "start");

		expect(merged.segments).toHaveLength(3);
		expect(merged.segments[0].end).toEqual(endA);
		expect(merged.segments[1].start).toEqual(endA);
		expect(merged.segments[1].end).toEqual(startB);
		expect(merged.segments[2].start).toBeUndefined();
		expect(merged.segments[2].end).toEqual(pathB.segments[0].end);
		expect(merged.segments[2].isMoved).toBe(false);
	});

	describe("distances of the stroke the sources were cut from", () => {
		const pathA = straightPath({ id: "a", distanceStart: 10, distanceEnd: 20 });
		const pathB = straightPath({
			id: "b",
			distanceStart: 30,
			distanceEnd: 40,
			segments: [
				{
					...straightPath().segments[0],
					start: { x: 100, y: 40 },
					end: { x: 200, y: 40 },
				},
			],
		});

		it("should keep the first source's start and the second source's end when neither runs backwards", () => {
			const merged = mergePathsAtEndpoints(pathA, "end", pathB, "start");

			expect(merged.distanceStart).toBe(10);
			expect(merged.distanceEnd).toBe(40);
		});

		it("should end with the second source's start distance when it runs backwards", () => {
			const merged = mergePathsAtEndpoints(pathA, "end", pathB, "end");

			expect(merged.distanceStart).toBe(10);
			expect(merged.distanceEnd).toBe(30);
		});

		it("should start with the first source's end distance when it runs backwards", () => {
			const merged = mergePathsAtEndpoints(pathA, "start", pathB, "start");

			expect(merged.distanceStart).toBe(20);
			expect(merged.distanceEnd).toBe(40);
		});
	});

	describe("side profiles of a reversed source", () => {
		// Erased on side1 only, at the middle of each source.
		const erasure = [{ t: 0.5, side1: 0.2, side2: 1 }];
		const pathA = straightPath({ id: "a", strokeErasure: erasure });
		const pathB = straightPath({
			id: "b",
			strokeErasure: erasure,
			segments: [
				{
					...straightPath().segments[0],
					start: { x: 100, y: 40 },
					end: { x: 200, y: 40 },
				},
			],
		});

		it("should move the erased side to the other side when the second source runs backwards", () => {
			const merged = mergePathsAtEndpoints(pathA, "end", pathB, "end");

			const [first, second] = merged.strokeErasure!;
			expect(first).toMatchObject({ side1: 0.2, side2: 1 });
			expect(second).toMatchObject({ side1: 1, side2: 0.2 });
		});

		it("should move the erased side to the other side when the first source runs backwards", () => {
			const merged = mergePathsAtEndpoints(pathA, "start", pathB, "start");

			const [first, second] = merged.strokeErasure!;
			expect(first).toMatchObject({ side1: 1, side2: 0.2 });
			expect(second).toMatchObject({ side1: 0.2, side2: 1 });
		});
	});
});

describe("splitPathAtAnchor", () => {
	it("should return null for a single-segment path at either its start or its end", () => {
		const path = straightPath();

		expect(splitPathAtAnchor(path, 0, "start")).toBeNull();
		expect(splitPathAtAnchor(path, 0, "end")).toBeNull();
	});

	it("should return two one-segment paths when a two-segment path is split at its middle anchor", () => {
		const path = twoSegmentPath();

		const result = splitPathAtAnchor(path, 0, "end");
		expect(result).not.toBeNull();
		const [first, second] = result!;

		expect(first.segments).toHaveLength(1);
		expect(second.segments).toHaveLength(1);
	});

	it("should treat segment[0].end and segment[1].start as the same split point", () => {
		const path = twoSegmentPath();

		const resultA = splitPathAtAnchor(path, 0, "end");
		const resultB = splitPathAtAnchor(path, 1, "start");

		expect(resultA).not.toBeNull();
		expect(resultB).not.toBeNull();

		expect(resultA?.[0].segments).toHaveLength(resultB![0].segments.length);
		expect(resultA?.[1].segments).toHaveLength(resultB![1].segments.length);
	});

	it("should split a three-segment path at segment[0].end into one and two segments", () => {
		const path = threeSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		expect(first.segments).toHaveLength(1);
		expect(second.segments).toHaveLength(2);
	});

	it("should split a three-segment path at segment[1].end into two and one segments", () => {
		const path = threeSegmentPath();
		const result = splitPathAtAnchor(path, 1, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		expect(first.segments).toHaveLength(2);
		expect(second.segments).toHaveLength(1);
	});

	it("should start the second path at the end of the first path", () => {
		const path = twoSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		const lastEndOfFirst = first.segments[first.segments.length - 1].end;
		const startOfSecond = second.segments[0].start;

		expect(startOfSecond).toBeDefined();
		expect(startOfSecond?.x).toBe(lastEndOfFirst.x);
		expect(startOfSecond?.y).toBe(lastEndOfFirst.y);
	});

	it("should give each split path an ID different from the original and from each other", () => {
		const path = twoSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		expect(first.id).not.toBe(path.id);
		expect(second.id).not.toBe(path.id);
		expect(first.id).not.toBe(second.id);
	});

	it("should carry the filters, opacity and blendMode over to the split paths", () => {
		const path = twoSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		const srcStroke = (
			localAppearances(path.filters).find(
				(f) => f.processor === "stroke",
			) as StrokeAppearance
		).paramData.params;

		for (const p of [first, second]) {
			expect(p.opacity).toBe(path.opacity);
			expect(p.blendMode).toBe(path.blendMode);

			const stroke = (
				localAppearances(p.filters).find(
					(f) => f.processor === "stroke",
				) as StrokeAppearance
			).paramData.params;
			expect(readStoredBrushSize(stroke.brushSettings)).toBe(
				readStoredBrushSize(srcStroke.brushSettings),
			);
		}
	});

	it("should return null for an out-of-range segmentIndex", () => {
		const path = twoSegmentPath();

		// segment[2] does not exist
		expect(splitPathAtAnchor(path, 2, "end")).toBeNull();
		// Negative index
		expect(splitPathAtAnchor(path, -1, "start")).toBeNull();
	});

	it("should mark the first segment of the second path with isMoved=true", () => {
		const path = twoSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [, second] = result!;

		expect(second.segments[0].isMoved).toBe(true);
	});

	it("should give each piece the other piece's length when a two-segment path is split in the middle", () => {
		const path = twoSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;
		const half = measureSegmentsLength(path.segments) / 2;

		expect(first.distanceStart).toBeUndefined();
		expect(first.distanceEnd!).toBeCloseTo(half, 1);
		expect(second.distanceStart!).toBeCloseTo(half, 1);
		expect(second.distanceEnd).toBeUndefined();
	});

	it("should measure the distances along the path when a three-segment path is split after its first segment", () => {
		const path = threeSegmentPath();
		const result = splitPathAtAnchor(path, 0, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;
		const length = measureSegmentsLength(path.segments);

		expect(first.distanceEnd!).toBeCloseTo((length * 2) / 3, 1);
		expect(second.distanceStart!).toBeCloseTo(length / 3, 1);
	});

	it("should make the two pieces' distances add up to the path's length", () => {
		const path = threeSegmentPath();
		const result = splitPathAtAnchor(path, 1, "end");

		expect(result).not.toBeNull();
		const [first, second] = result!;

		expect(first.distanceEnd! + second.distanceStart!).toBeCloseTo(
			measureSegmentsLength(path.segments),
			6,
		);
	});
});

describe("side profiles on split pieces", () => {
	// Points at the middle of the 300-long threeSegmentPath.
	const widths = [{ t: 0.5, side1: 0.4, side2: 0.4 }];
	const erasure = [{ t: 0.5, side1: 0.2, side2: 1 }];
	const profiledPath = (): Path => ({
		...threeSegmentPath(),
		strokeWidths: widths,
		strokeWidthsBaked: true,
		strokeErasure: erasure,
	});

	it("should give each splitPathAtAnchor piece the profiles of its own range", () => {
		const [first, second] = splitPathAtAnchor(profiledPath(), 0, "end")!;

		// The piece from 1/3 to 1 holds the middle point at (0.5 - 1/3) / (2/3).
		expect(pointAt(second.strokeWidths, 0.25)).toEqual({
			t: expect.closeTo(0.25, 1),
			side1: 0.4,
			side2: 0.4,
		});
		expect(pointAt(second.strokeErasure, 0.25)?.side1).toBe(0.2);
		expect(pointAt(first.strokeWidths, 0.25)).toBeUndefined();
	});

	it("should keep strokeWidthsBaked on every splitPathAtAnchor piece", () => {
		const pieces = splitPathAtAnchor(profiledPath(), 0, "end")!;

		expect(pieces.map((piece) => piece.strokeWidthsBaked)).toEqual([
			true,
			true,
		]);
	});

	it("should cut the profiles to each run's range in createPathsFromRuns", () => {
		const path = profiledPath();
		const [, second] = createPathsFromRuns(path, [
			{ segments: path.segments.slice(0, 1), start: 0, end: 1 / 3 },
			{ segments: path.segments.slice(1), start: 1 / 3, end: 1 },
		]);

		expect(pointAt(second.strokeWidths, 0.25)?.side1).toBe(0.4);
		expect(pointAt(second.strokeErasure, 0.25)?.side1).toBe(0.2);
	});

	it("should join the end and the start of the profiles for a run wrapping past the start", () => {
		const path: Path = {
			...threeSegmentPath(),
			strokeWidths: [
				{ t: 0.1, side1: 0.3, side2: 0.3 },
				{ t: 0.9, side1: 0.7, side2: 0.7 },
			],
		};

		const [piece] = createPathsFromRuns(path, [
			{ segments: path.segments, start: 0.5, end: 1.5 },
		]);

		// Half of the run lies before the seam: t=0.9 lands at 0.4, t=0.1 at 0.6.
		expect(pointAt(piece.strokeWidths, 0.4)?.side1).toBe(0.7);
		expect(pointAt(piece.strokeWidths, 0.6)?.side1).toBe(0.3);
		expect(piece.distanceStart).toBeUndefined();
		expect(piece.distanceEnd).toBeUndefined();
	});

	it("should keep the whole profiles on every subtractEraserFromFilledPath piece", () => {
		const path: Path = { ...squarePath(), strokeWidths: widths };

		const pieces = subtractEraserFromFilledPath(
			path,
			[
				{ x: -20, y: 50 },
				{ x: 120, y: 50 },
			],
			15,
		);

		expect(pieces.length).toBeGreaterThanOrEqual(2);
		for (const piece of pieces) {
			expect(piece.strokeWidths).toEqual(expect.arrayContaining(widths));
		}
	});
});

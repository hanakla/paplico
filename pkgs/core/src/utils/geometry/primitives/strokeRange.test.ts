import type { CubicBezierSegment } from "../../../schema";
import {
	measureSegmentsLength,
	scaledDistanceRange,
	strokeSpan,
} from "./strokeRange";

describe("strokeSpan", () => {
	it("should give the share of the stroke a path covers", () => {
		expect(strokeSpan(100, 100, 200)).toEqual({ start: 0.25, end: 0.5 });
	});

	it("should cover the whole stroke when the stroke has no length", () => {
		expect(strokeSpan(0, 0, 0)).toEqual({ start: 0, end: 1 });
	});
});

describe("scaledDistanceRange", () => {
	const curve: CubicBezierSegment[] = [
		{
			start: { x: 0, y: 0 },
			cp1: { x: 30, y: 40 },
			cp2: { x: -30, y: 40 },
			end: { x: 100, y: 0 },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 100,
			isMoved: true,
		},
	];
	const scaled = (scaleX: number, scaleY: number): CubicBezierSegment[] =>
		curve.map((segment) => ({
			...segment,
			start: segment.start && {
				x: segment.start.x * scaleX,
				y: segment.start.y * scaleY,
			},
			cp1: { x: segment.cp1.x * scaleX, y: segment.cp1.y * scaleY },
			cp2: { x: segment.cp2.x * scaleX, y: segment.cp2.y * scaleY },
			end: { x: segment.end.x * scaleX, y: segment.end.y * scaleY },
		}));

	it("should scale both distances with a uniformly scaled shape", () => {
		const range = scaledDistanceRange(
			{ segments: curve, distanceStart: 40, distanceEnd: 10 },
			scaled(2, 2),
		);

		expect(range.distanceStart).toBeCloseTo(80, 6);
		expect(range.distanceEnd).toBeCloseTo(20, 6);
	});

	it("should keep the path's span on its stroke when the shape is stretched one way", () => {
		const path = { segments: curve, distanceStart: 40, distanceEnd: 10 };
		const stretched = scaled(3, 1);

		const range = scaledDistanceRange(path, stretched);

		const before = strokeSpan(40, measureSegmentsLength(curve), 10);
		const after = strokeSpan(
			range.distanceStart ?? 0,
			measureSegmentsLength(stretched),
			range.distanceEnd ?? 0,
		);
		expect(after.start).toBeCloseTo(before.start, 9);
		expect(after.end).toBeCloseTo(before.end, 9);
	});

	it("should return only the distances the path has", () => {
		expect(scaledDistanceRange({ segments: curve }, scaled(2, 2))).toEqual({});
		expect(
			scaledDistanceRange({ segments: curve, distanceEnd: 10 }, scaled(2, 2)),
		).toEqual({ distanceEnd: expect.closeTo(20, 6) });
	});
});

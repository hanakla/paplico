import { describe, expect, it } from "vitest";
import { GeometryEpsilon, type Vec2 } from "../primitives/bezier";
import {
	SegmentCurve,
	SegmentLine,
	segmentsIntersect,
} from "../query/segmentIntersection";
import { booleanOp } from "./booleanOp";

describe("booleanOp", () => {
	it("should union lines so short and close that they pass for overlapping while parting at an angle", () => {
		// Two lines of a scribble's outline leave the same point at nearly the
		// same angle, and a third crosses both a hair away from it.
		const contour = lines([
			[
				[-4.746, 57.003],
				[-5.127, 56.336],
			],
			[
				[-5.13, 56.338],
				[-0.198, 53.459],
			],
			[
				[-4.936, 56.669],
				[-5.127, 56.336],
			],
		]);

		expect(() => booleanOp([contour], [], "union")).not.toThrow();
	});

	it("should union a line that crosses another a hair before its own end", () => {
		// The crossing lies just inside the end by distance, but a nearly
		// vertical line sorts it past the end.
		const a = lines([
			[
				[204.986, -7.332],
				[210.409, -6.988],
			],
		]);
		const b = lines([
			[
				[210.411, -7.033],
				[210.123, -0.87],
			],
			[
				[207.698, -7.16],
				[210.409, -6.988],
			],
		]);

		expect(() => booleanOp([a], [b], "union")).not.toThrow();
	});

	it("should collapse shared-endpoint tangent curve grazing to the shared endpoint without splitting loops", () => {
		const geo = new GeometryEpsilon();
		const segA = new SegmentCurve(
			[585.3359375000246, 1045.274414062488],
			[587.109604855445, 1044.4147283544926],
			[588.2898520787518, 1042.6740491808434],
			[588.4320360891147, 1040.7081552082668],
			geo,
		);
		const segB = new SegmentCurve(
			[585.3359375000001, 1045.2744140625],
			[585.5341796875003, 1045.1782226562498],
			[585.7499999999998, 1045.12939453125],
			[585.978515625, 1045.12939453125],
			geo,
		);

		const hit = segmentsIntersect(segA, segB, false);
		expect(hit).toEqual({ kind: "tValuePairs", tValuePairs: [[0, 0]] });

		const contourA = [
			segA,
			new SegmentLine(segA.p3, [585, 1040], geo),
			new SegmentLine([585, 1040], segA.p0, geo),
		];
		const contourB = [
			segB,
			new SegmentLine(segB.p3, [586, 1043], geo),
			new SegmentLine([586, 1043], segB.p0, geo),
		];
		expect(booleanOp([contourA], [contourB], "union").length).toBeGreaterThan(
			0,
		);
	});
});

function lines(ends: [Vec2, Vec2][]): SegmentLine[] {
	const geo = new GeometryEpsilon();
	return ends.map(([p0, p1]) => new SegmentLine(p0, p1, geo));
}

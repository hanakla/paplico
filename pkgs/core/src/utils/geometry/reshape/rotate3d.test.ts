import type { CubicBezierSegment } from "../../../schema";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import { resolveSegment } from "../primitives/segment";
import {
	applyRotate3DToSegments,
	createRotate3DProjectionContext,
} from "./rotate3d";

describe("applyRotate3DToSegments", () => {
	it("should use the provided bounds as the shared rotation frame", () => {
		const glyph = closedRectSegments(-50, -10, -30, 10);
		const params = {
			rotateX: 0,
			rotateY: 45,
			rotateZ: 0,
			perspective: 60,
		};

		const ownFrame = applyRotate3DToSegments(glyph, params);
		const sharedFrame = applyRotate3DToSegments(glyph, params, {
			minX: -50,
			minY: -10,
			maxX: 50,
			maxY: 10,
		});

		expect(sharedFrame).not.toEqual(ownFrame);
		expect(computeBounds(sharedFrame).maxX).toBeGreaterThan(
			computeBounds(ownFrame).maxX,
		);
	});

	it("should interpolate segment metadata on subdivision boundaries", () => {
		const curve = makeCurveWithPressure();

		const result = applyRotate3DToSegments(curve, {
			rotateX: 0,
			rotateY: 70,
			rotateZ: 0,
			perspective: 150,
		});

		expect(result.length).toBeGreaterThan(1);
		expect(result[0].startPressure).toBeCloseTo(0.2);
		expect(result[0].endPressure).toBeGreaterThan(0.2);
		expect(result[0].endPressure).toBeLessThan(0.8);
		expect(result[0].end.pressure).toBeGreaterThan(0.2);
		expect(result[0].end.pressure).toBeLessThan(0.8);
		expect(result.at(-1)?.endPressure).toBeCloseTo(0.8);
	});
});

describe("createRotate3DProjectionContext", () => {
	it("should derive perspective distance from the full half diagonal", () => {
		const input = closedRectSegments(-50, -50, 50, 50);
		const context = createRotate3DProjectionContext(
			{
				rotateX: 0,
				rotateY: 0,
				rotateZ: 1,
				perspective: 90,
			},
			input,
		);

		expect(context?.d).toBeCloseTo(Math.sqrt(100 * 100 + 100 * 100) / 2);
	});
});

function makeCurveWithPressure(): CubicBezierSegment[] {
	return [
		{
			start: { x: -50, y: 0, pressure: 0.2 },
			cp1: { x: 0, y: 100 },
			cp2: { x: 0, y: -100 },
			end: { x: 50, y: 0, pressure: 0.8 },
			startPressure: 0.2,
			endPressure: 0.8,
			startTiltX: 10,
			startTiltY: 20,
			endTiltX: 30,
			endTiltY: 40,
			startDeltaTime: 100,
			endDeltaTime: 200,
			isMoved: true,
		},
	];
}

function computeBounds(segments: CubicBezierSegment[]): {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
} {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (let i = 0; i < segments.length; i++) {
		const resolved = resolveSegment(
			segments[i],
			i > 0 ? segments[i - 1].end : undefined,
		);
		for (const point of [
			resolved.start,
			resolved.cp1,
			resolved.cp2,
			resolved.end,
		]) {
			minX = Math.min(minX, point.x);
			minY = Math.min(minY, point.y);
			maxX = Math.max(maxX, point.x);
			maxY = Math.max(maxY, point.y);
		}
	}

	return { minX, minY, maxX, maxY };
}

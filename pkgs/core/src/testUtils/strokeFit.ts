import type { BezierPoint, CubicBezierSegment } from "../schema";
import {
	IncrementalStrokeFitter,
	type SmoothingMethod,
} from "../utils/geometry/generate/strokeFitting";

/** Fits a whole stroke the way a committed brush stroke is fitted. */
export function fitStroke(
	points: readonly BezierPoint[],
	stabilization: number,
	smoothingMethod: SmoothingMethod = "smooth",
): CubicBezierSegment[] {
	const fitter = new IncrementalStrokeFitter({
		stabilization,
		zoom: 1,
		smoothingMethod,
	});
	for (const point of points) fitter.push(point);
	return fitter.getPlainSegments();
}

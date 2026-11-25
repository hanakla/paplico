import type { CubicBezierSegment, Path } from "../../../schema";

/** Where a path sits on the stroke it was cut from, as ratios of that stroke's length. */
export interface StrokeSpan {
	start: number;
	end: number;
}

/** The end a preceding run of segments left off at, for a run that continues it. */
interface SegmentRunEnd {
	prevEndX: number;
	prevEndY: number;
	hasPrevEnd: boolean;
}

/**
 * The span a path of `length` covers on its stroke, given the lengths of the
 * stroke before and after it. A stroke with no length at all is covered
 * whole.
 */
export function strokeSpan(
	distanceStart: number,
	length: number,
	distanceEnd: number,
): StrokeSpan {
	const wholeLength = distanceStart + length + distanceEnd;
	if (wholeLength <= 0) return { start: 0, end: 1 };
	return {
		start: distanceStart / wholeLength,
		end: (distanceStart + length) / wholeLength,
	};
}

/**
 * Length of a segment run in the measure Path.distanceStart and
 * Path.distanceEnd are stored in, which is the one the dab walk advances by.
 * `resume` continues the run a preceding one left off.
 */
export function measureSegmentsLength(
	segments: readonly CubicBezierSegment[],
	resume?: SegmentRunEnd,
): number {
	let prevEndX = resume?.hasPrevEnd ? resume.prevEndX : 0;
	let prevEndY = resume?.hasPrevEnd ? resume.prevEndY : 0;
	let total = 0;
	for (const segment of segments) {
		const sx = segment.start ? segment.start.x : prevEndX;
		const sy = segment.start ? segment.start.y : prevEndY;
		total += approximateCubicLength(
			sx,
			sy,
			sx + segment.cp1.x,
			sy + segment.cp1.y,
			segment.end.x + segment.cp2.x,
			segment.end.y + segment.cp2.y,
			segment.end.x,
			segment.end.y,
		);
		prevEndX = segment.end.x;
		prevEndY = segment.end.y;
	}
	return total;
}

/**
 * The distanceStart and distanceEnd a path takes when its shape becomes
 * `segments`: both stretch with the path's length, so the path keeps its
 * span on the stroke and the dab walk lays the same dabs on it. Only the
 * distances the path has are returned.
 */
export function scaledDistanceRange(
	path: Pick<Path, "segments" | "distanceStart" | "distanceEnd">,
	segments: readonly CubicBezierSegment[],
): Pick<Path, "distanceStart" | "distanceEnd"> {
	if (path.distanceStart === undefined && path.distanceEnd === undefined) {
		return {};
	}
	const lengthBefore = measureSegmentsLength(path.segments);
	if (lengthBefore <= 0) return {};

	const scale = measureSegmentsLength(segments) / lengthBefore;
	return {
		...(path.distanceStart !== undefined && {
			distanceStart: path.distanceStart * scale,
		}),
		...(path.distanceEnd !== undefined && {
			distanceEnd: path.distanceEnd * scale,
		}),
	};
}

/** Length of one cubic, as the sum of ten chords. */
export function approximateCubicLength(
	sx: number,
	sy: number,
	c1x: number,
	c1y: number,
	c2x: number,
	c2y: number,
	ex: number,
	ey: number,
): number {
	const STEPS = 10;
	let length = 0;
	let px = sx;
	let py = sy;
	for (let i = 1; i <= STEPS; i++) {
		const t = i / STEPS;
		const omt = 1 - t;
		const x =
			omt * omt * omt * sx +
			3 * omt * omt * t * c1x +
			3 * omt * t * t * c2x +
			t * t * t * ex;
		const y =
			omt * omt * omt * sy +
			3 * omt * omt * t * c1y +
			3 * omt * t * t * c2y +
			t * t * t * ey;
		length += Math.hypot(x - px, y - py);
		px = x;
		py = y;
	}
	return length;
}

/**
 * Path Union Pre-Filter Processor
 * Applies bezier-native boolean operations (union/intersection/difference/xor)
 * on overlapping closed subpaths.
 *
 * Uses a sweep-line algorithm ported from polybool that operates directly
 * on cubic bezier curves, preserving curve geometry instead of polygon
 * approximation.
 */

import type {
	Appearance,
	CubicBezierSegment,
	PathUnionMode,
} from "../../../schema";
import {
	type BooleanOp,
	booleanOp,
	contourToCubicSegments,
	cubicSegmentsToContour,
	signedContourArea,
} from "../../../utils/geometry/generate/booleanOp";
import { applyCornerRadius } from "../../../utils/geometry/generate/cornerRadius";
import { GeometryEpsilon } from "../../../utils/geometry/primitives/bezier";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import type { Segment } from "../../../utils/geometry/query/segmentIntersection";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { p } from "../shared/filterParams";

export type { PathUnionMode };

export const pathUnionFilter = defineFilter({
	abi: 1,
	id: "path-union",
	params: {
		mode: p.choice<PathUnionMode, { missing: "union" }>({
			options: ["union", "intersection", "difference", "minus-back", "xor"],
			default: "union",
			missing: "union",
		}),
	},
	setup: () => ({
		preProcess: (segments, { mode }) =>
			applyPathBoolFilter(applyCornerRadius(segments), mode),
	}),
});

export type PathUnionParams = InferFilterParams<typeof pathUnionFilter>;
export interface PathUnionFilter extends Appearance<PathUnionParams> {
	processor: "path-union";
}

function applyPathBoolFilter(
	segments: CubicBezierSegment[],
	mode: PathUnionMode,
): CubicBezierSegment[] {
	if (segments.length === 0) return segments;

	const subPaths = splitIntoSubPaths(segments);
	if (subPaths.length <= 1) return segments;

	// Boolean ops need closed regions; open subpaths are implicitly closed
	// (Illustrator's pathfinder does the same) instead of being passed through
	const closedContours: Segment[][] = [];
	for (const sub of subPaths) {
		const contour = cubicSegmentsToContour(sub, defaultGeo);
		if (contour.length > 0) {
			closedContours.push(contour);
		}
	}

	if (mode === "difference" || mode === "minus-back") {
		if (closedContours.length < 2) return segments;
	} else {
		if (closedContours.length <= 1) return segments;
	}

	let resultContours: Segment[][];
	try {
		if (mode === "union") {
			resultContours = uniteSubPaths(closedContours);
		} else if (mode === "minus-back") {
			resultContours = [closedContours[closedContours.length - 1]];
			for (let i = 0; i < closedContours.length - 1; i++) {
				resultContours = booleanOp(
					resultContours,
					[closedContours[i]],
					"difference",
				);
				if (resultContours.length === 0) break;
			}
		} else {
			// The other modes are operations BETWEEN sub-paths (first minus the
			// rest, the common area, the exclusive area), so each contour stays its
			// own operand and folds into the running result.
			const opMap: Record<string, BooleanOp> = {
				intersection: "intersect",
				difference: "difference",
				xor: "xor",
			};
			const op = opMap[mode] ?? "union";
			resultContours = [closedContours[0]];
			for (let i = 1; i < closedContours.length; i++) {
				resultContours = booleanOp(resultContours, [closedContours[i]], op);
				if (resultContours.length === 0) break;
			}
		}
	} catch {
		return segments;
	}

	// Valid empty result (e.g. intersection of disjoint subpaths)
	if (resultContours.length === 0) {
		return [];
	}

	const output: CubicBezierSegment[] = [];

	// Convert result contours back to CubicBezierSegments
	for (const contour of resultContours) {
		const segs = contourToCubicSegments(contour);
		if (segs.length > 0) {
			output.push(...segs);
		}
	}

	return output;
}

/**
 * Unite a path's sub-paths into one shape.
 *
 * The sub-paths of a single path already describe one region under the
 * non-zero rule the renderer fills with: a sub-path wound with the majority
 * adds area, one wound against it removes area. So union merges the former and
 * subtracts the latter. Treating every sub-path as another shape to absorb
 * fills a glyph's counters shut, which is the bug this shape exists to avoid.
 *
 * Winding decides it, not geometric containment — the same rule buildExtrudeMesh
 * applies downstream, so the flat render and the 3D solid agree. Containment
 * would have to be decided from a polygon approximation of a curved outline,
 * and any approximation drops counters that hug their outline.
 */
function uniteSubPaths(contours: Segment[][]): Segment[][] {
	const areas = contours.map(signedContourArea);
	const total = areas.reduce((sum, area) => sum + area, 0);
	const dominant = total >= 0 ? 1 : -1;
	const solids = contours.filter((_, i) => areas[i] * dominant > 0);
	const holes = contours.filter((_, i) => areas[i] * dominant <= 0);
	if (solids.length === 0) return contours;

	let result = [solids[0]];
	for (let i = 1; i < solids.length; i++) {
		result = booleanOp(result, [solids[i]], "union");
		if (result.length === 0) return result;
	}
	for (const hole of holes) {
		result = booleanOp(result, [hole], "difference");
		if (result.length === 0) return result;
	}
	return result;
}

const defaultGeo = new GeometryEpsilon();

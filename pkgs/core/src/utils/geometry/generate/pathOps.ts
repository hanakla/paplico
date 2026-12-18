import {
	type BezierPoint,
	type CompoundPathSource,
	type CubicBezierSegment,
	generateUid,
	type Path,
	type PathUnionMode,
	type StrokeWidthPoint,
} from "../../../schema";
import { hashSegments } from "../measure/segmentHash";
import { GeometryEpsilon } from "../primitives/bezier";
import { splitIntoSubPaths } from "../primitives/segment";
import { measureSegmentsLength } from "../primitives/strokeRange";
import type { Segment } from "../query/segmentIntersection";
import {
	type BooleanOp,
	booleanOp,
	contourToCubicSegments,
	cubicSegmentsToContour,
} from "./booleanOp";
import { applyCornerRadius } from "./cornerRadius";
import { type FittedCubic, fitCubicBeziers } from "./strokeFitting";
import { sliceStrokeWidths } from "./strokeTessellator";

// ============================================================================
// Boolean Operations
// ============================================================================

export type Coord = [number, number];
export type Ring = Coord[];

const BOOLEAN_OP_BY_SOURCE_OP: Record<CompoundPathSource["op"], BooleanOp> = {
	union: "union",
	subtract: "difference",
	intersect: "intersect",
	exclude: "xor",
};

/**
 * Compute boolean operations on multiple paths using per-source operations.
 * Each source (except the first) specifies its own boolean operation against
 * the accumulated result. The result keeps the sources' curves.
 * Only the outline of each source takes part, so an open sub-path is closed
 * with a straight line and stroke width plays no role.
 * A source missing from `pathMap` or hidden takes no part, and the first
 * remaining source becomes the base.
 */
export function computeBooleanOperation(
	sources: CompoundPathSource[],
	pathMap: Map<string, Path>,
): CubicBezierSegment[] {
	const operands = sources.flatMap(({ id, op }) => {
		const path = pathMap.get(id);
		return path && path.visible !== false ? [{ op, path }] : [];
	});
	if (operands.length === 0) return [];
	if (operands.length === 1) return operands[0].path.segments ?? [];

	const geo = new GeometryEpsilon();
	let result = pathToContours(operands[0].path, geo);
	if (result.length === 0) return [];

	try {
		for (const { op, path } of operands.slice(1)) {
			const contours = pathToContours(path, geo);
			if (contours.length === 0) continue;

			result = booleanOp(result, contours, BOOLEAN_OP_BY_SOURCE_OP[op]);
		}
	} catch {
		return [];
	}

	return result.flatMap(contourToCubicSegments);
}

function pathToContours(path: Path, geo: GeometryEpsilon): Segment[][] {
	return segmentsToContours(path.segments, geo);
}

function segmentsToContours(
	segments: CubicBezierSegment[],
	geo: GeometryEpsilon,
): Segment[][] {
	return splitIntoSubPaths(applyCornerRadius(segments))
		.map((subPath) => cubicSegmentsToContour(subPath, geo))
		.filter((contour) => contour.length > 0);
}

/**
 * Combine multiple multi-subpath operand regions under one PathUnionMode.
 * Each region keeps its own internal holes under nonzero winding before
 * combining with sibling regions.
 */
const REGION_BOOL_CACHE_LIMIT = 32;
const regionBoolCache = new Map<string, CubicBezierSegment[]>();

function hashRegionsKey(
	regions: readonly CubicBezierSegment[][],
	mode: PathUnionMode,
): string {
	let h = regions.length | 0;
	for (const region of regions) {
		h = (h * 31 + hashSegments(region)) | 0;
		h = (h * 31 + region.length) | 0;
	}
	return `${h}:${regions.length}:${mode}`;
}

export function combineRegionsByPathUnionMode(
	regions: readonly CubicBezierSegment[][],
	mode: PathUnionMode,
): CubicBezierSegment[] {
	const nonEmpty = regions.filter((region) => region.length > 0);
	if (nonEmpty.length === 0) return [];
	const roundedRegions = nonEmpty.map((region) => applyCornerRadius(region));
	if (roundedRegions.length === 1) return [...roundedRegions[0]];

	const cacheKey = hashRegionsKey(roundedRegions, mode);
	const cached = regionBoolCache.get(cacheKey);
	if (cached) {
		regionBoolCache.delete(cacheKey);
		regionBoolCache.set(cacheKey, cached);
		return [...cached];
	}

	const geo = new GeometryEpsilon();
	const operands = roundedRegions
		.map((region) => segmentsToContours(region, geo))
		.filter((contours) => contours.length > 0);
	if (operands.length === 0) return [];
	if (operands.length === 1) return operands[0].flatMap(contourToCubicSegments);

	try {
		let result: Segment[][];
		if (mode === "minus-back") {
			result = operands[operands.length - 1];
			for (let i = 0; i < operands.length - 1; i++) {
				result = booleanOp(result, operands[i], "difference");
				if (result.length === 0) break;
			}
		} else {
			const opMap: Record<Exclude<PathUnionMode, "minus-back">, BooleanOp> = {
				union: "union",
				intersection: "intersect",
				difference: "difference",
				xor: "xor",
			};
			const op = opMap[mode];
			result = operands[0];
			for (let i = 1; i < operands.length; i++) {
				result = booleanOp(result, operands[i], op);
				if (result.length === 0) break;
			}
		}
		const combined =
			result.length === 0 ? [] : result.flatMap(contourToCubicSegments);
		regionBoolCache.set(cacheKey, combined);
		if (regionBoolCache.size > REGION_BOOL_CACHE_LIMIT) {
			const oldest = regionBoolCache.keys().next().value;
			if (oldest !== undefined) regionBoolCache.delete(oldest);
		}
		return [...combined];
	} catch {
		return roundedRegions.flat();
	}
}

/** A straight segment continuing the current subpath from `from` to `to`. */
export function straightSegment(
	from: BezierPoint,
	to: BezierPoint,
): CubicBezierSegment {
	return {
		start: { ...from },
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { ...to },
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: false,
	};
}

/** Signed area of a polygon ring (shoelace formula). */
export function ringArea(ring: Ring): number {
	let area = 0;
	for (let i = 0; i < ring.length - 1; i++) {
		area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
	}
	return area / 2;
}

/**
 * Outline the area a triangle soup covers under the nonzero rule ([x, y, ...]
 * with 3 vertices per triangle) as closed cubic Bézier subpaths that stay
 * within `tolerance` of it. Overlapping triangles merge; enclosed gaps become
 * hole subpaths.
 *
 * Triangles that share edges (a stroke body's quads, a cap's fan) are joined
 * by cancelling the shared edges first, so the boolean union only sees the
 * boundary rings left over. Fed the sliver triangles themselves, the sweep
 * line loses segments.
 */
export function triangleSoupOutline(
	triangles: readonly number[],
	tolerance: number,
): CubicBezierSegment[] {
	const rings = meshBoundaryRings(triangles, tolerance / 100);
	if (rings.length === 0) return [];

	const geo = new GeometryEpsilon();
	const contours = rings.map((ring) =>
		cubicSegmentsToContour(
			ring
				.slice(1)
				.map((coord, i) =>
					straightSegment(
						{ x: ring[i][0], y: ring[i][1] },
						{ x: coord[0], y: coord[1] },
					),
				),
			geo,
		),
	);
	// The rings of overlapping strips cross and chain into one another, so
	// which ring encloses which says nothing about the covered area. One
	// sweep over all of them reads it from their summed winding instead.
	return booleanOp(contours, [], "union").flatMap((contour) => {
		const ring: Ring = contour.map((seg) => seg.start());
		ring.push(ring[0]);
		// The union leaves slivers where shapes touched along an edge; a region
		// thinner than the tolerance is invisible either way.
		if ((2 * Math.abs(ringArea(ring))) / ringPerimeter(ring) < tolerance) {
			return [];
		}
		// The fitter measures its error only at the vertices, so a long edge
		// left with its two ends alone lets the fitted curve bulge away from it.
		return ringToSegments(densifyRing(ring, tolerance * 10), tolerance);
	});
}

/**
 * The boundary of a triangle mesh as closed rings. Every triangle is wound
 * counter-clockwise, so an edge two triangles share appears once in each
 * direction and cancels; the directed edges left chain into rings, an outer
 * boundary running counter-clockwise and an enclosed gap clockwise.
 * Shared edges only cancel when their vertices are exact, so vertices snap to
 * a `grid` well below the tolerance.
 */
function meshBoundaryRings(triangles: readonly number[], grid: number): Ring[] {
	const snap = (v: number) => Math.round(v / grid) * grid;
	const key = (c: Coord) => `${c[0]},${c[1]}`;
	// Overlapping triangles can leave the same directed edge twice, so each
	// key holds every copy and one reverse edge cancels one copy.
	const edges = new Map<string, BoundaryEdge[]>();
	const add = (from: Coord, to: Coord) => {
		const reverse = edges.get(`${key(to)}|${key(from)}`);
		if (reverse?.length) {
			reverse.pop();
			return;
		}
		const k = `${key(from)}|${key(to)}`;
		edges.set(k, [...(edges.get(k) ?? []), { from, to }]);
	};
	for (let i = 0; i + 5 < triangles.length; i += 6) {
		const ring: Coord[] = [];
		for (let k = i; k < i + 6; k += 2) {
			ring.push([snap(triangles[k]), snap(triangles[k + 1])]);
		}
		const [a, b, c] = ring;
		const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
		if (area2 === 0) continue;
		const wound = area2 > 0 ? ring : ring.reverse();
		for (let k = 0; k < 3; k++) add(wound[k], wound[(k + 1) % 3]);
	}
	// A triangle whose corner lies on another's edge, like a join fan centred
	// on the end edge of a body quad, leaves that edge and its own edge along
	// it uncancelled. The two make a slit of no width, which the union cannot
	// tell from an overlap. Cut at such corners so the halves cancel.
	const uncancelled = [...edges.values()].flat();
	edges.clear();
	for (const edge of splitAtCorners(uncancelled, grid)) {
		add(edge.from, edge.to);
	}
	const boundary = [...edges.values()].flat();

	const outgoing = new Map<string, BoundaryEdge[]>();
	for (const edge of boundary) {
		const k = key(edge.from);
		outgoing.set(k, [...(outgoing.get(k) ?? []), edge]);
	}
	const rings: Ring[] = [];
	const used = new Set<BoundaryEdge>();
	for (const start of boundary) {
		if (used.has(start)) continue;
		const ring: Ring = [start.from];
		let edge = start;
		for (;;) {
			used.add(edge);
			ring.push(edge.to);
			const next = outgoing.get(key(edge.to))?.find((e) => !used.has(e));
			if (!next) break;
			edge = next;
		}
		if (ring.length >= 4) rings.push(ring);
	}
	return rings;
}

interface BoundaryEdge {
	from: Coord;
	to: Coord;
}

/**
 * `edges` with each one cut at the ends of the others that lie on it: within
 * `grid` of its line and more than `grid` from its own ends.
 */
function splitAtCorners(edges: BoundaryEdge[], grid: number): BoundaryEdge[] {
	const lengthOf = (e: BoundaryEdge) =>
		Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1]);
	// Cells as large as the average edge keep each lookup to a few cells.
	const cell = Math.max(
		grid,
		edges.reduce((sum, e) => sum + lengthOf(e), 0) / Math.max(edges.length, 1),
	);
	const cellOf = (v: number) => Math.floor(v / cell);
	const corners = new Map<string, Coord[]>();
	for (const corner of edges.flatMap((e) => [e.from, e.to])) {
		const k = `${cellOf(corner[0])},${cellOf(corner[1])}`;
		corners.set(k, [...(corners.get(k) ?? []), corner]);
	}
	return edges.flatMap((edge) => {
		const [x0, y0] = edge.from;
		const [x1, y1] = edge.to;
		const length = lengthOf(edge);
		if (length <= grid) return [edge];
		const cuts = new Map<string, { along: number; at: Coord }>();
		for (
			let cx = cellOf(Math.min(x0, x1));
			cx <= cellOf(Math.max(x0, x1));
			cx++
		) {
			for (
				let cy = cellOf(Math.min(y0, y1));
				cy <= cellOf(Math.max(y0, y1));
				cy++
			) {
				for (const at of corners.get(`${cx},${cy}`) ?? []) {
					const along =
						((at[0] - x0) * (x1 - x0) + (at[1] - y0) * (y1 - y0)) / length;
					const off =
						Math.abs((at[0] - x0) * (y1 - y0) - (at[1] - y0) * (x1 - x0)) /
						length;
					if (along > grid && along < length - grid && off <= grid) {
						cuts.set(`${at[0]},${at[1]}`, { along, at });
					}
				}
			}
		}
		if (cuts.size === 0) return [edge];
		const points = [
			edge.from,
			...[...cuts.values()].sort((a, b) => a.along - b.along).map((c) => c.at),
			edge.to,
		];
		return points.slice(1).map((to, i) => ({ from: points[i], to }));
	});
}

/** Length of a polygon ring's edges. */
export function ringPerimeter(ring: Ring): number {
	let length = 0;
	for (let i = 1; i < ring.length; i++) {
		length += Math.hypot(
			ring[i][0] - ring[i - 1][0],
			ring[i][1] - ring[i - 1][1],
		);
	}
	return length;
}

/** Split ring edges so consecutive vertices are at most `maxGap` apart. */
function densifyRing(ring: Ring, maxGap: number): Ring {
	const dense: Ring = [ring[0]];
	for (let i = 1; i < ring.length; i++) {
		const [x0, y0] = ring[i - 1];
		const [x1, y1] = ring[i];
		const pieces = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / maxGap);
		for (let piece = 1; piece < pieces; piece++) {
			const t = piece / pieces;
			dense.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
		}
		dense.push(ring[i]);
	}
	return dense;
}

/**
 * Convert a polygon ring (from polygon-clipping) back to bezier segments.
 *
 * Uses Raph Levien's Bézier path simplification: detects corners via
 * tangent cross-product, splits the ring at sharp vertices, and fits
 * optimal cubic Béziers to each smooth sub-polyline.
 */
export function ringToSegments(
	ring: Ring,
	tolerance = 0.5,
): CubicBezierSegment[] {
	const n = ring.length - 1; // last point === first point (closed ring)
	if (n < 2) return [];

	// -- Corner detection (Levien-style tangent cross/dot product) --
	// A vertex is a corner if |sin(angle)| > CORNER_RATIO * |cos(angle)|
	// i.e. |tan(angle)| > CORNER_RATIO, approximately angle > atan(CORNER_RATIO).
	const CORNER_RATIO = 0.5; // ~26.5° threshold
	const corners: number[] = [];

	for (let i = 0; i < n; i++) {
		const prev = ring[(i - 1 + n) % n];
		const curr = ring[i];
		const next = ring[(i + 1) % n];

		const dx1 = curr[0] - prev[0];
		const dy1 = curr[1] - prev[1];
		const dx2 = next[0] - curr[0];
		const dy2 = next[1] - curr[1];

		const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
		const dot = dx1 * dx2 + dy1 * dy2;

		if (cross > Math.abs(dot) * CORNER_RATIO) {
			corners.push(i);
		}
	}

	// -- Split ring at corners into smooth sub-polylines --
	type Vec2 = { x: number; y: number };
	const toVec = (c: Coord): Vec2 => ({ x: c[0], y: c[1] });

	const subPolylines: Vec2[][] = [];

	if (corners.length === 0) {
		// No corners: whole ring is smooth. Treat as open path from ring[0] around to ring[0].
		const pts: Vec2[] = [];
		for (let i = 0; i <= n; i++) pts.push(toVec(ring[i % n]));
		subPolylines.push(pts);
	} else {
		for (let ci = 0; ci < corners.length; ci++) {
			const startIdx = corners[ci];
			const endIdx = corners[(ci + 1) % corners.length];
			const pts: Vec2[] = [];

			let idx = startIdx;
			let first = true;
			for (;;) {
				pts.push(toVec(ring[idx % n]));
				// Skip break check on first iteration so that when
				// startIdx === endIdx (single corner), we traverse the full ring.
				if (!first && idx % n === endIdx % n) break;
				first = false;
				idx++;
			}
			subPolylines.push(pts);
		}
	}

	// -- Fit cubic Béziers to each smooth sub-polyline --
	const allFitted: FittedCubic[] = [];
	for (const sub of subPolylines) {
		if (sub.length < 2) continue;
		allFitted.push(...fitCubicBeziers(sub, tolerance));
	}

	// -- Convert FittedCubic[] to CubicBezierSegment[] --
	const segments: CubicBezierSegment[] = [];
	for (let i = 0; i < allFitted.length; i++) {
		const f = allFitted[i];
		// cp1 is relative to p0, cp2 is relative to p3
		segments.push({
			start: i === 0 ? { x: f.p0.x, y: f.p0.y } : undefined,
			cp1: { x: f.p1.x - f.p0.x, y: f.p1.y - f.p0.y },
			cp2: { x: f.p2.x - f.p3.x, y: f.p2.y - f.p3.y },
			end: { x: f.p3.x, y: f.p3.y },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: i === 0,
			isClosed: i === allFitted.length - 1 ? true : undefined,
		});
	}

	return segments;
}

/**
 * A run of segments taken out of one path, with where it sat on that path:
 * `start` and `end` are ratios of the original's arc length. On a closed path
 * a run that wraps past the start has `end` above 1.
 */
export interface PathRun {
	segments: CubicBezierSegment[];
	start: number;
	end: number;
}

/**
 * Build path elements for several segment runs extracted from one source
 * path, preserving its style and the part of its width and erasure profiles
 * each run covers.
 */
export function createPathsFromRuns(
	originalPath: Path,
	runs: PathRun[],
): Path[] {
	const originalLength = measureSegmentsLength(originalPath.segments);
	return runs.map(({ segments, start, end }) =>
		createPathFromSegments(originalPath, segments, start, end, originalLength),
	);
}

/**
 * Create a new path from segments, preserving original path properties.
 * `start` and `end` say where this fragment sits on the original path, as
 * ratios of its arc length (`end` above 1 for a run wrapping past the start
 * of a closed path). The width and erasure profiles are cut to that range,
 * and the lengths of the original left before and after the fragment are
 * added to its distanceStart and distanceEnd. `originalLength` is
 * measureSegmentsLength of the original, for callers that cut it more than
 * once.
 */
export function createPathFromSegments(
	originalPath: Path,
	segments: CubicBezierSegment[],
	start: number = 0,
	end: number = 1,
	originalLength: number = measureSegmentsLength(originalPath.segments),
): Path {
	// A wrapping run covers the whole original, split at the seam, so
	// nothing of it is left before or after.
	const leftBefore = end > 1 ? 0 : start * originalLength;
	const leftAfter = end > 1 ? 0 : (1 - end) * originalLength;
	const distanceStart = (originalPath.distanceStart ?? 0) + leftBefore;
	const distanceEnd = (originalPath.distanceEnd ?? 0) + leftAfter;

	return {
		type: "path",
		id: generateUid("obj"),
		name: originalPath.name,
		opacity: originalPath.opacity,
		blendMode: originalPath.blendMode,
		compositionMode: originalPath.compositionMode,
		visible: originalPath.visible,
		locked: originalPath.locked,
		isGuide: originalPath.isGuide,
		segments,
		filters: originalPath.filters,
		transform: { ...originalPath.transform },
		distanceStart: distanceStart > 0 ? distanceStart : undefined,
		distanceEnd: distanceEnd > 0 ? distanceEnd : undefined,
		strokeWidths: sliceSideProfile(originalPath.strokeWidths, start, end),
		strokeWidthsBaked: originalPath.strokeWidthsBaked,
		strokeErasure: sliceSideProfile(originalPath.strokeErasure, start, end),
	};
}

/**
 * sliceStrokeWidths that also takes a run wrapping past the start of a closed
 * path (end above 1): the part from `start` to the end is joined to the part
 * from the start to `end - 1`.
 */
function sliceSideProfile(
	profile: StrokeWidthPoint[] | undefined,
	start: number,
	end: number,
): StrokeWidthPoint[] | undefined {
	if (end <= 1) return sliceStrokeWidths(profile, start, end);

	const head = sliceStrokeWidths(profile, start, 1);
	const tail = sliceStrokeWidths(profile, 0, end - 1);
	if (!head || !tail) return head ?? tail;

	const seam = (1 - start) / (end - start);
	return [
		...head.map((point) => ({ ...point, t: point.t * seam })),
		...tail.map((point) => ({ ...point, t: seam + point.t * (1 - seam) })),
	];
}

import type { LineCap, LineJoin, StrokeWidthPoint } from "../../../schema";
import { strokeSpan } from "../primitives/strokeRange";

export interface StrokeTessellateInput {
	points: number[];
	pressures: number[];
	baseWidth: number;
	sizeByPressure: number;
	lineCap: LineCap;
	lineJoin: LineJoin;
	miterLimit: number;
	isClosed: boolean;
	strokeWidths?: StrokeWidthPoint[];
	/** Path.strokeErasure: cuts the stroke after strokeWidths resized it. */
	strokeErasure?: StrokeWidthPoint[];
	/** Path.distanceStart */
	distanceStart?: number;
	/** Path.distanceEnd */
	distanceEnd?: number;
	/**
	 * Request per-vertex gradient params (t, u). Maps this polyline's local arc
	 * length into the whole stroke's range: dash sub-polylines pass their start
	 * offset and the undashed polyline's total; undashed strokes pass 0 and
	 * their own total.
	 */
	arcParams?: { arcOffset: number; totalArcLength: number };
	/**
	 * Where this polyline sits on the whole path that `strokeWidths` and
	 * `strokeErasure` span: the arc length before its start and the path's
	 * total. A path is cut into several polylines by its subpaths and dashes,
	 * yet its profile is stretched once over all of them. Defaults to the
	 * polyline alone.
	 */
	profileArc?: { arcOffset: number; totalArcLength: number };
	/**
	 * Viewport zoom that sizes round join/cap arc subdivision to a
	 * device-space error budget. Defaults to 1 (world units = screen px).
	 */
	zoom?: number;
	/**
	 * Where the band sits across the path, as a signed fraction of its half
	 * width: 0 straddles the path, 1 puts the whole width on the left of
	 * travel, -1 on the right. Stroke alignment is resolved into this scalar
	 * by the caller: dash fragments and zero-width fragments no longer carry
	 * their ring's closedness, so only the caller can read the winding it
	 * comes from.
	 */
	alignShift?: number;
	/**
	 * Unit direction of travel for a polyline whose points all coincide, as a
	 * zero-length dash yields. Such a polyline draws as a dot made of two
	 * opposite caps, and the caps take their orientation from this.
	 */
	dotDirection?: [number, number];
}

interface StrokeTessellateResult {
	/**
	 * Body triangles as [x, y, ...] (2 floats per vertex, 3 vertices per
	 * triangle). Triangles overlap at joins and self-crossings; the stroke is
	 * their nonzero union.
	 */
	vertices: number[];
	count: number;
	/**
	 * Per-vertex gradient params [t, u, ...] (2 floats per vertex), aligned
	 * with `vertices`. t = whole-stroke arc ratio (remapped by
	 * distanceStart/distanceEnd), u = cross-stroke position 0..1. Join/cap vertices
	 * carry their sample's t. Empty unless `arcParams` was requested.
	 */
	vertexParams: number[];
}

export function tessellateStroke(
	input: StrokeTessellateInput,
): StrokeTessellateResult {
	const {
		points,
		pressures,
		baseWidth,
		sizeByPressure,
		lineCap,
		lineJoin,
		miterLimit,
		isClosed,
		strokeWidths,
		strokeErasure,
		distanceStart = 0,
		distanceEnd = 0,
		arcParams,
		profileArc,
		zoom = 1,
		alignShift = 0,
		dotDirection,
	} = input;

	const pointCount = points.length / 2;

	if (pointCount < 2) {
		return { vertices: [], count: 0, vertexParams: [] };
	}

	// Compute base half-widths from pressure
	const halfWidths = new Float64Array(pointCount);
	for (let i = 0; i < pointCount; i++) {
		const pressure = pressures[i] ?? 1;
		halfWidths[i] = baseWidth * 0.5 * (1 - sizeByPressure * (1 - pressure));
	}

	const hasSideProfile = !!strokeWidths?.length || !!strokeErasure?.length;

	// Arc-length parameterization (matches StampGenerator's pathT = cumulativeDist / totalLength)
	let arcLengths: Float64Array | null = null;
	let totalArcLength = 0;
	if (hasSideProfile || arcParams) {
		arcLengths = new Float64Array(pointCount);
		for (let i = 1; i < pointCount; i++) {
			const dx = points[i * 2] - points[(i - 1) * 2];
			const dy = points[i * 2 + 1] - points[(i - 1) * 2 + 1];
			arcLengths[i] = arcLengths[i - 1] + Math.sqrt(dx * dx + dy * dy);
		}
		totalArcLength = arcLengths[pointCount - 1];
	}

	const samples = buildStrokeSamples(
		points,
		halfWidths,
		strokeWidths ?? [],
		strokeErasure ?? [],
		arcLengths,
		totalArcLength,
		profileArc ?? { arcOffset: 0, totalArcLength },
	);
	const visibleSubpaths = splitVisibleSubpaths(samples, isClosed);
	const result: StrokeTessellateResult = {
		vertices: [],
		count: 0,
		vertexParams: [],
	};

	// Maps a sample's local arc ratio into the whole stroke's t range.
	const globalArcTotal = arcParams
		? arcParams.totalArcLength || totalArcLength || 1
		: 1;
	const span = strokeSpan(distanceStart, globalArcTotal, distanceEnd);
	const toGlobalT = (localT: number): number =>
		span.start +
		((span.end - span.start) *
			((arcParams?.arcOffset ?? 0) + localT * totalArcLength)) /
			globalArcTotal;

	for (const subpath of visibleSubpaths) {
		const subpathResult = tessellateVisibleSubpath(
			centerStrokeSamples(subpath.samples, subpath.isClosed, alignShift),
			subpath.isClosed,
			lineCap,
			lineJoin,
			miterLimit,
			zoom,
			arcParams
				? subpath.samples.map(({ pathT }) => toGlobalT(pathT))
				: undefined,
			dotDirection,
		);
		appendNumbers(result.vertices, subpathResult.vertices);
		appendNumbers(result.vertexParams, subpathResult.vertexParams);
	}

	result.count = result.vertices.length / 2;
	return result;
}

interface StrokeSample {
	x: number;
	y: number;
	baseHalfWidth: number;
	centerRatio: number;
	halfRatio: number;
	/**
	 * Arc ratio 0..1 within the input polyline (0 when arc data is absent),
	 * not the whole-path t the profile is read at.
	 */
	pathT: number;
}

interface VisibleSubpath {
	samples: StrokeSample[];
	isClosed: boolean;
}

interface CenteredStrokeSamples {
	points: number[];
	/** Band width on the left of travel, per point. */
	leftHalfWidths: Float64Array;
	/** Band width on the right of travel, per point. */
	rightHalfWidths: Float64Array;
}

function buildStrokeSamples(
	points: number[],
	halfWidths: Float64Array,
	strokeWidths: StrokeWidthPoint[],
	strokeErasure: StrokeWidthPoint[],
	arcLengths: Float64Array | null,
	totalArcLength: number,
	profileArc: { arcOffset: number; totalArcLength: number },
): StrokeSample[] {
	const hasProfile =
		(strokeWidths.length > 0 || strokeErasure.length > 0) &&
		profileArc.totalArcLength > 0;
	// The whole-path t the profile is read at, from a local arc ratio.
	const profileT = (pathT: number): number =>
		(profileArc.arcOffset + pathT * totalArcLength) / profileArc.totalArcLength;

	if (!hasProfile || !arcLengths || totalArcLength <= 0) {
		// A zero-length polyline still takes the profile at its place.
		const { centerRatio, halfRatio } = hasProfile
			? profileRatios(strokeWidths, strokeErasure, profileT(0))
			: { centerRatio: 0, halfRatio: 1 };
		return Array.from({ length: points.length / 2 }, (_, index) => ({
			x: points[index * 2],
			y: points[index * 2 + 1],
			baseHalfWidth: halfWidths[index],
			centerRatio,
			halfRatio,
			pathT:
				arcLengths && totalArcLength > 0
					? arcLengths[index] / totalArcLength
					: 0,
		}));
	}

	const pathTs = [
		...Array.from(arcLengths, (length) => length / totalArcLength),
		...[
			...strokeWidthSamplePathTs(strokeWidths),
			...strokeWidthSamplePathTs(strokeErasure),
		].map((t) =>
			Math.min(
				1,
				Math.max(
					0,
					(t * profileArc.totalArcLength - profileArc.arcOffset) /
						totalArcLength,
				),
			),
		),
	].sort((a, b) => a - b);
	const uniquePathTs = pathTs.filter(
		(pathT, index) => index === 0 || pathT - pathTs[index - 1] > 1e-10,
	);

	return uniquePathTs.map((pathT) => ({
		...samplePolyline(points, halfWidths, arcLengths, totalArcLength, pathT),
		...profileRatios(strokeWidths, strokeErasure, profileT(pathT)),
		pathT,
	}));
}

/** The band's center offset and half width, as ratios, at whole-path `t`. */
function profileRatios(
	strokeWidths: StrokeWidthPoint[],
	strokeErasure: StrokeWidthPoint[],
	t: number,
): { centerRatio: number; halfRatio: number } {
	const { side1, side2 } = composeStrokeErasure(
		interpolateStrokeWidths(strokeWidths, t),
		interpolateStrokeWidths(strokeErasure, t),
	);
	return { centerRatio: (side1 - side2) / 2, halfRatio: (side1 + side2) / 2 };
}

function samplePolyline(
	points: number[],
	halfWidths: Float64Array,
	arcLengths: Float64Array,
	totalArcLength: number,
	pathT: number,
): { x: number; y: number; baseHalfWidth: number } {
	const targetLength = pathT * totalArcLength;
	let index = 0;
	while (
		index < arcLengths.length - 2 &&
		arcLengths[index + 1] < targetLength
	) {
		index++;
	}

	while (
		index < arcLengths.length - 2 &&
		arcLengths[index + 1] - arcLengths[index] <= 1e-10
	) {
		index++;
	}

	const segmentLength = arcLengths[index + 1] - arcLengths[index];
	const t =
		segmentLength > 0
			? Math.min(
					1,
					Math.max(0, (targetLength - arcLengths[index]) / segmentLength),
				)
			: 0;
	return {
		x: points[index * 2] + (points[(index + 1) * 2] - points[index * 2]) * t,
		y:
			points[index * 2 + 1] +
			(points[(index + 1) * 2 + 1] - points[index * 2 + 1]) * t,
		baseHalfWidth:
			halfWidths[index] + (halfWidths[index + 1] - halfWidths[index]) * t,
	};
}

function splitVisibleSubpaths(
	samples: StrokeSample[],
	isClosed: boolean,
): VisibleSubpath[] {
	if (samples.length < 2) return [];
	if (samples.every(({ halfRatio }) => halfRatio > 0)) {
		return [{ samples, isClosed }];
	}

	const result: VisibleSubpath[] = [];
	let current: StrokeSample[] = [];

	for (let index = 0; index < samples.length - 1; index++) {
		const start = samples[index];
		const end = samples[index + 1];
		const startVisible = start.halfRatio > 0;
		const endVisible = end.halfRatio > 0;

		if (startVisible && current.length === 0) current.push(start);

		if (startVisible && endVisible) {
			current.push(end);
			continue;
		}

		if (startVisible) {
			current.push(interpolateZeroCrossing(start, end));
			if (current.length >= 2)
				result.push({ samples: current, isClosed: false });
			current = [];
			continue;
		}

		if (endVisible) {
			current = [interpolateZeroCrossing(start, end), end];
		}
	}

	if (current.length >= 2) result.push({ samples: current, isClosed: false });
	return result;
}

function interpolateZeroCrossing(
	start: StrokeSample,
	end: StrokeSample,
): StrokeSample {
	const range = start.halfRatio - end.halfRatio;
	const t = range !== 0 ? start.halfRatio / range : 0;
	return {
		x: start.x + (end.x - start.x) * t,
		y: start.y + (end.y - start.y) * t,
		baseHalfWidth:
			start.baseHalfWidth + (end.baseHalfWidth - start.baseHalfWidth) * t,
		centerRatio: start.centerRatio + (end.centerRatio - start.centerRatio) * t,
		halfRatio: 0,
		pathT: start.pathT + (end.pathT - start.pathT) * t,
	};
}

function centerStrokeSamples(
	samples: StrokeSample[],
	isClosed: boolean,
	alignShift: number,
): CenteredStrokeSamples {
	const points = samples.flatMap(({ x, y }) => [x, y]);
	const normals = computePointNormals(points, isClosed);
	const centeredPoints: number[] = [];
	const leftHalfWidths = new Float64Array(samples.length);
	const rightHalfWidths = new Float64Array(samples.length);

	for (let index = 0; index < samples.length; index++) {
		const sample = samples[index];
		// The centerRatio term shifts the centerline along the bisector: it
		// shapes dense brush polylines, where that agrees with the segment
		// normals. Alignment must not shift the centerline. Moving a corner
		// point out to the offset intersection stretches the two segments
		// meeting there, and their bands then stop short of the corner on
		// the path side. The band is asymmetric instead: each segment keeps
		// its inner edge on the path, and the join at the original corner
		// takes the full outer width, so a miter tip still reaches the
		// intersection of the outer edges.
		const centerOffset = sample.baseHalfWidth * sample.centerRatio;
		centeredPoints.push(
			sample.x + normals[index * 2] * centerOffset,
			sample.y + normals[index * 2 + 1] * centerOffset,
		);
		const halfVisible = Math.max(0, sample.baseHalfWidth * sample.halfRatio);
		leftHalfWidths[index] = halfVisible * (1 + alignShift);
		rightHalfWidths[index] = halfVisible * (1 - alignShift);
	}

	return { points: centeredPoints, leftHalfWidths, rightHalfWidths };
}

/** Per-point bisector normals of a polyline. */
function computePointNormals(
	points: number[],
	isClosed: boolean,
): Float64Array {
	const pointCount = points.length / 2;
	const hasDuplicateClosure =
		isClosed &&
		pointCount > 1 &&
		Math.hypot(
			points[0] - points[(pointCount - 1) * 2],
			points[1] - points[(pointCount - 1) * 2 + 1],
		) <= 1e-10;
	const uniquePointCount = hasDuplicateClosure ? pointCount - 1 : pointCount;
	const segmentCount = isClosed
		? uniquePointCount
		: Math.max(0, uniquePointCount - 1);
	const segmentNormals = new Float64Array(segmentCount * 2);

	for (let index = 0; index < segmentCount; index++) {
		const nextIndex = isClosed ? (index + 1) % uniquePointCount : index + 1;
		const dx = points[nextIndex * 2] - points[index * 2];
		const dy = points[nextIndex * 2 + 1] - points[index * 2 + 1];
		const length = Math.hypot(dx, dy);
		if (length <= 1e-10) continue;
		segmentNormals[index * 2] = -dy / length;
		segmentNormals[index * 2 + 1] = dx / length;
	}

	const normals = new Float64Array(pointCount * 2);
	for (let index = 0; index < uniquePointCount; index++) {
		const previous = isClosed
			? (index - 1 + segmentCount) % segmentCount
			: Math.max(0, index - 1);
		const next = isClosed
			? index % segmentCount
			: Math.min(segmentCount - 1, index);
		let nx = segmentNormals[previous * 2] + segmentNormals[next * 2];
		let ny = segmentNormals[previous * 2 + 1] + segmentNormals[next * 2 + 1];
		const length = Math.hypot(nx, ny);
		if (length > 1e-10) {
			nx /= length;
			ny /= length;
		} else {
			nx = segmentNormals[next * 2];
			ny = segmentNormals[next * 2 + 1];
		}
		normals[index * 2] = nx;
		normals[index * 2 + 1] = ny;
	}
	if (hasDuplicateClosure) {
		normals[(pointCount - 1) * 2] = normals[0];
		normals[(pointCount - 1) * 2 + 1] = normals[1];
	}
	return normals;
}

function tessellateVisibleSubpath(
	centered: CenteredStrokeSamples,
	isClosed: boolean,
	lineCap: LineCap,
	lineJoin: LineJoin,
	miterLimit: number,
	zoom: number,
	/** Whole-stroke t per sample; enables vertexParams emission. */
	globalTs?: number[],
	dotDirection?: [number, number],
): StrokeTessellateResult {
	const { points, leftHalfWidths: left, rightHalfWidths: right } = centered;
	const segments = buildSegments(points, points.length / 2);
	const vertices: number[] = [];
	const vertexParams: number[] = [];
	if (segments.length === 0) {
		if (!dotDirection) return { vertices, count: 0, vertexParams };
		const [dx, dy] = dotDirection;
		for (const sign of [1, -1]) {
			emitCap(
				vertices,
				lineCap,
				points[0],
				points[1],
				dx * sign,
				dy * sign,
				-dy,
				dx,
				left[0],
				right[0],
				zoom,
			);
		}
		if (globalTs) {
			appendGroupParams(
				vertices,
				0,
				vertexParams,
				globalTs[0],
				points[0],
				points[1],
				-dy,
				dx,
				left[0],
				right[0],
			);
		}
		return { vertices, count: vertices.length / 2, vertexParams };
	}

	const corners = segments.map((seg) =>
		bodyCorners(seg, left[seg.i0], right[seg.i0], left[seg.i1], right[seg.i1]),
	);

	// Adjacent bodies overlap on the inside of a turn. Coverage accumulates
	// area, so an overlap would double the partial pixels along the inner
	// edge; meeting the bodies at the inner offset intersection instead keeps
	// the union exact wherever both segments reach that point.
	const joinCount = isClosed ? segments.length : segments.length - 1;
	const innerCorners: ReturnType<typeof trimInnerCorner>[] = [];
	for (let index = 0; index < joinCount; index++) {
		const next = (index + 1) % segments.length;
		innerCorners.push(
			trimInnerCorner(
				segments[index],
				segments[next],
				corners[index],
				corners[next],
			),
		);
	}

	for (let index = 0; index < segments.length; index++) {
		const seg = segments[index];
		const [lx0, ly0, rx0, ry0, lx1, ly1, rx1, ry1] = corners[index];
		pushTriangle(vertices, lx0, ly0, rx0, ry0, lx1, ly1);
		pushTriangle(vertices, rx0, ry0, rx1, ry1, lx1, ly1);
		if (globalTs) {
			const t0 = globalTs[seg.i0];
			const t1 = globalTs[seg.i1];
			vertexParams.push(t0, 1, t0, 0, t1, 1, t0, 0, t1, 0, t1, 1);
		}
	}

	for (let index = 0; index < joinCount; index++) {
		const segA = segments[index];
		const segB = segments[(index + 1) % segments.length];
		const joinIndex = segA.i1;
		const groupStart = vertices.length;
		const cx = points[joinIndex * 2];
		const cy = points[joinIndex * 2 + 1];
		const inner = innerCorners[index];
		if (inner !== null) {
			// Trimming moves the body ends away from the join's center fan.
			// Bridge both ends without overlapping the trimmed inner edge.
			const outer = inner === 4 ? 6 : 4;
			const a = corners[index];
			const b = corners[(index + 1) % segments.length];
			pushTriangle(
				vertices,
				a[inner],
				a[inner + 1],
				a[outer],
				a[outer + 1],
				cx,
				cy,
			);
			pushTriangle(
				vertices,
				a[inner],
				a[inner + 1],
				cx,
				cy,
				b[outer - 4],
				b[outer - 3],
			);
		}
		emitJoin(
			vertices,
			lineJoin,
			miterLimit,
			segA,
			segB,
			cx,
			cy,
			left[joinIndex],
			right[joinIndex],
			zoom,
			inner === null,
		);
		if (globalTs) {
			appendJoinGroupParams(
				vertices,
				groupStart,
				vertexParams,
				globalTs[joinIndex],
				cx,
				cy,
				segA,
				segB,
				left[joinIndex],
				right[joinIndex],
			);
		}
	}

	if (!isClosed) {
		const first = segments[0];
		let groupStart = vertices.length;
		emitCap(
			vertices,
			lineCap,
			first.x0,
			first.y0,
			-first.dx,
			-first.dy,
			first.nx,
			first.ny,
			left[first.i0],
			right[first.i0],
			zoom,
		);
		if (globalTs) {
			appendGroupParams(
				vertices,
				groupStart,
				vertexParams,
				globalTs[first.i0],
				first.x0,
				first.y0,
				first.nx,
				first.ny,
				left[first.i0],
				right[first.i0],
			);
		}
		const last = segments.at(-1)!;
		groupStart = vertices.length;
		emitCap(
			vertices,
			lineCap,
			last.x1,
			last.y1,
			last.dx,
			last.dy,
			last.nx,
			last.ny,
			left[last.i1],
			right[last.i1],
			zoom,
		);
		if (globalTs) {
			appendGroupParams(
				vertices,
				groupStart,
				vertexParams,
				globalTs[last.i1],
				last.x1,
				last.y1,
				last.nx,
				last.ny,
				left[last.i1],
				right[last.i1],
			);
		}
	}

	return { vertices, count: vertices.length / 2, vertexParams };
}

/** Total arc length of a flat [x, y, ...] polyline. */
export function polylineArcLength(points: number[]): number {
	let total = 0;
	for (let i = 2; i < points.length; i += 2) {
		total += Math.hypot(
			points[i] - points[i - 2],
			points[i + 1] - points[i - 1],
		);
	}
	return total;
}

/**
 * Splits a polyline into dash sub-polylines according to an SVG-style dash pattern.
 * Each returned sub-polyline contains interpolated points and pressures
 * at exact dash/gap boundaries, plus its start arc length within the input
 * polyline (`arcOffset`). A zero-length dash comes out as two coincident
 * points with the polyline's unit `direction` at that position.
 */
export function applyDashPattern(
	points: number[],
	pressures: number[],
	dashArray: readonly number[],
	dashOffset: number,
): {
	points: number[];
	pressures: number[];
	arcOffset: number;
	direction?: [number, number];
}[] {
	const pointCount = points.length / 2;
	if (pointCount < 2) return [{ points, pressures, arcOffset: 0 }];

	// No-op when dashArray is empty or all zeros
	if (dashArray.length === 0) return [{ points, pressures, arcOffset: 0 }];

	let pattern = dashArray;

	// SVG spec: odd-length pattern is doubled
	if (pattern.length % 2 !== 0) {
		pattern = [...pattern, ...pattern];
	}

	const totalPatternLength = pattern.reduce((sum, v) => sum + v, 0);
	if (totalPatternLength <= 0) return [{ points, pressures, arcOffset: 0 }];

	// Normalize phase into [0, totalPatternLength) — matching Skia's CalcDashParameters
	let phase = dashOffset;
	if (phase < 0) {
		phase = -phase;
		if (phase > totalPatternLength) {
			phase = phase % totalPatternLength;
		}
		phase = totalPatternLength - phase;
		if (phase === totalPatternLength) phase = 0;
	} else if (phase >= totalPatternLength) {
		phase = phase % totalPatternLength;
	}

	// find_first_interval — matching Skia's condition:
	// advance past interval when phase > gap, or phase == gap && gap != 0
	let phaseIndex = 0;
	let phaseRemaining = pattern[0];

	for (let i = 0; i < pattern.length; i++) {
		const gap = pattern[i];
		if (phase > gap || (phase === gap && gap !== 0)) {
			phase -= gap;
		} else {
			phaseIndex = i;
			phaseRemaining = gap - phase;
			break;
		}
		// Fallback for floating-point accumulation errors (matches Skia)
		if (i === pattern.length - 1) {
			phaseIndex = 0;
			phaseRemaining = pattern[0];
		}
	}

	const isDash = () => phaseIndex % 2 === 0;

	const result: ReturnType<typeof applyDashPattern> = [];

	// Current dash accumulator
	let curPoints: number[] = [];
	let curPressures: number[] = [];
	// Arc length walked before the current segment / at the current dash's start
	let walked = 0;
	let curArcOffset = 0;

	// Start first dash if we begin in a dash phase
	if (isDash()) {
		curPoints.push(points[0], points[1]);
		curPressures.push(pressures[0]);
	}

	for (let i = 0; i < pointCount - 1; i++) {
		const x0 = points[i * 2];
		const y0 = points[i * 2 + 1];
		const p0 = pressures[i];
		const x1 = points[(i + 1) * 2];
		const y1 = points[(i + 1) * 2 + 1];
		const p1 = pressures[i + 1];

		const dx = x1 - x0;
		const dy = y1 - y0;
		const segLen = Math.sqrt(dx * dx + dy * dy);

		if (segLen < 1e-10) {
			// Zero-length segment: just carry the point forward if in dash
			if (isDash() && curPoints.length >= 2) {
				curPoints.push(x1, y1);
				curPressures.push(p1);
			}
			continue;
		}

		let consumed = 0;

		while (consumed < segLen) {
			const remaining = segLen - consumed;

			if (phaseRemaining > remaining) {
				// Current phase extends beyond this segment
				phaseRemaining -= remaining;

				if (isDash()) {
					curPoints.push(x1, y1);
					curPressures.push(p1);
				}
				break;
			}

			// Phase ends within this segment
			const t = (consumed + phaseRemaining) / segLen;
			const ix = x0 + t * dx;
			const iy = y0 + t * dy;
			const ip = p0 + t * (p1 - p0);

			consumed += phaseRemaining;

			if (isDash()) {
				// End current dash
				curPoints.push(ix, iy);
				curPressures.push(ip);

				if (pattern[phaseIndex] <= 0) {
					result.push({
						points: [ix, iy, ix, iy],
						pressures: [ip, ip],
						arcOffset: walked + consumed,
						direction: [dx / segLen, dy / segLen],
					});
				} else if (curPoints.length >= 4) {
					// At least 2 points (4 floats in flat array)
					result.push({
						points: curPoints,
						pressures: curPressures,
						arcOffset: curArcOffset,
					});
				}
				curPoints = [];
				curPressures = [];
			} else {
				// End gap, start new dash
				curPoints = [ix, iy];
				curPressures = [ip];
				curArcOffset = walked + consumed;
			}

			// Advance to next phase
			phaseIndex = (phaseIndex + 1) % pattern.length;
			// A negative entry must not walk the segment backwards.
			phaseRemaining = Math.max(0, pattern[phaseIndex]);
		}

		walked += segLen;
	}

	// Flush remaining dash
	if (isDash() && curPoints.length >= 4) {
		result.push({
			points: curPoints,
			pressures: curPressures,
			arcOffset: curArcOffset,
		});
	}

	return result;
}

// --- Gradient param (t, u) helpers ---

/**
 * Cross-stroke position from a signed offset along the sample normal: 0 on
 * the right edge, 1 on the left edge.
 */
function crossStrokeU(
	dx: number,
	dy: number,
	nx: number,
	ny: number,
	leftHw: number,
	rightHw: number,
): number {
	const width = leftHw + rightHw;
	if (width <= 0) return 0.5;
	const u = (dx * nx + dy * ny + rightHw) / width;
	return u < 0 ? 0 : u > 1 ? 1 : u;
}

/**
 * Append (t, u) for every vertex emitted after `startLength` (cap/join
 * groups): t is the group's sample t, u is classified from the vertex's
 * signed distance to the sample center along `nx/ny`.
 */
function appendGroupParams(
	out: number[],
	startLength: number,
	params: number[],
	t: number,
	cx: number,
	cy: number,
	nx: number,
	ny: number,
	leftHw: number,
	rightHw: number,
): void {
	for (let i = startLength; i < out.length; i += 2) {
		params.push(
			t,
			crossStrokeU(out[i] - cx, out[i + 1] - cy, nx, ny, leftHw, rightHw),
		);
	}
}

/** appendGroupParams with the join's averaged segment normal. */
function appendJoinGroupParams(
	out: number[],
	startLength: number,
	params: number[],
	t: number,
	cx: number,
	cy: number,
	segA: Segment,
	segB: Segment,
	leftHw: number,
	rightHw: number,
): void {
	let nx = segA.nx + segB.nx;
	let ny = segA.ny + segB.ny;
	const length = Math.hypot(nx, ny);
	if (length > 1e-10) {
		nx /= length;
		ny /= length;
	} else {
		nx = segA.nx;
		ny = segA.ny;
	}
	appendGroupParams(
		out,
		startLength,
		params,
		t,
		cx,
		cy,
		nx,
		ny,
		leftHw,
		rightHw,
	);
}

// --- Helper types ---

interface Segment {
	i0: number;
	i1: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	dx: number;
	dy: number;
	nx: number;
	ny: number;
}

/** Body quad corners: left start, right start, left end, right end. */
type BodyCorners = [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
];

function bodyCorners(
	seg: Segment,
	left0: number,
	right0: number,
	left1: number,
	right1: number,
): BodyCorners {
	return [
		seg.x0 + seg.nx * left0,
		seg.y0 + seg.ny * left0,
		seg.x0 - seg.nx * right0,
		seg.y0 - seg.ny * right0,
		seg.x1 + seg.nx * left1,
		seg.y1 + seg.ny * left1,
		seg.x1 - seg.nx * right1,
		seg.y1 - seg.ny * right1,
	];
}

/**
 * Move the inner end corner of `a` and the inner start corner of `b` to the
 * intersection of their inner offset edges. Returns the inner end index of
 * `a`, or null without changing either body when no intersection lies
 * within both segments.
 */
function trimInnerCorner(
	segA: Segment,
	segB: Segment,
	a: BodyCorners,
	b: BodyCorners,
): 4 | 6 | null {
	const cross = segA.dx * segB.dy - segA.dy * segB.dx;
	if (Math.abs(cross) < 1e-10) return null;

	// Left-hand normals: on a left (CCW) turn the left side is the inside.
	const start = cross > 0 ? 0 : 2;
	const end = cross > 0 ? 4 : 6;
	const adx = a[end] - a[start];
	const ady = a[end + 1] - a[start + 1];
	const bdx = b[end] - b[start];
	const bdy = b[end + 1] - b[start + 1];
	const hit = lineLineIntersect(
		a[start],
		a[start + 1],
		adx,
		ady,
		b[start],
		b[start + 1],
		bdx,
		bdy,
	);
	if (hit === null) return null;

	const [px, py] = hit;
	const alongA =
		((px - a[start]) * adx + (py - a[start + 1]) * ady) /
		(adx * adx + ady * ady);
	const alongB =
		((px - b[start]) * bdx + (py - b[start + 1]) * bdy) /
		(bdx * bdx + bdy * bdy);
	if (!(alongA >= 0 && alongA <= 1 && alongB >= 0 && alongB <= 1)) {
		return null;
	}

	a[end] = px;
	a[end + 1] = py;
	b[start] = px;
	b[start + 1] = py;
	return end;
}

// --- Segment construction ---

function buildSegments(points: number[], pointCount: number): Segment[] {
	const segments: Segment[] = [];

	for (let i = 0; i < pointCount - 1; i++) {
		const x0 = points[i * 2];
		const y0 = points[i * 2 + 1];
		const x1 = points[(i + 1) * 2];
		const y1 = points[(i + 1) * 2 + 1];

		const ex = x1 - x0;
		const ey = y1 - y0;
		const len = Math.sqrt(ex * ex + ey * ey);

		if (len < 1e-10) continue;

		const dx = ex / len;
		const dy = ey / len;

		segments.push({
			i0: i,
			i1: i + 1,
			x0,
			y0,
			x1,
			y1,
			dx,
			dy,
			nx: -dy,
			ny: dx,
		});
	}

	return segments;
}

// --- Join emitters ---

/** Device-space error budget for round join/cap arc subdivision (px). */
const ARC_TOLERANCE_PX = 0.25;

/**
 * Angular step whose chord deviates from the arc by at most ARC_TOLERANCE_PX
 * on screen (NanoVG's curve-divs formula: the sagitta is r·tol/(r+tol) < tol),
 * so subdivision follows the on-screen radius instead of a fixed step.
 */
function arcAngleStep(radius: number, zoom: number): number {
	return 2 * Math.acos(radius / (radius + ARC_TOLERANCE_PX / zoom));
}

/** Semicircle subdivision for round caps. */
function roundCapSteps(side1Hw: number, side2Hw: number, zoom: number): number {
	return Math.max(
		2,
		Math.ceil(Math.PI / arcAngleStep(Math.max(side1Hw, side2Hw), zoom)),
	);
}

function emitJoin(
	out: number[],
	joinType: LineJoin,
	miterLimit: number,
	segA: Segment,
	segB: Segment,
	cx: number,
	cy: number,
	side1Hw: number,
	side2Hw: number,
	zoom: number,
	/** Bridge the inner-side gap between untrimmed bodies. */
	fillInnerGap: boolean,
): void {
	const cross = segA.dx * segB.dy - segA.dy * segB.dx;

	if (Math.abs(cross) < 1e-10) return;

	const isLeftTurn = cross > 0;

	// Normals are left-hand ((nx,ny) = (-dy,dx)). On a left (CCW) turn the
	// left side is the inside of the corner, so inner = +normal (side1) and
	// outer = -normal (side2); mirrored on a right turn.
	const innerHw = isLeftTurn ? side1Hw : side2Hw;
	const outerHw = isLeftTurn ? side2Hw : side1Hw;
	const innerSign = isLeftTurn ? 1 : -1;

	if (fillInnerGap) {
		pushTriangle(
			out,
			cx,
			cy,
			cx + segA.nx * innerHw * innerSign,
			cy + segA.ny * innerHw * innerSign,
			cx + segB.nx * innerHw * innerSign,
			cy + segB.ny * innerHw * innerSign,
		);
	}

	if (joinType === "miter") {
		emitMiterJoin(out, miterLimit, segA, segB, cx, cy, outerHw, isLeftTurn);
	} else if (joinType === "round") {
		emitRoundJoin(out, segA, segB, cx, cy, outerHw, isLeftTurn, zoom);
	} else {
		emitBevelJoin(out, segA, segB, cx, cy, outerHw, isLeftTurn);
	}
}

function emitMiterJoin(
	out: number[],
	miterLimit: number,
	segA: Segment,
	segB: Segment,
	cx: number,
	cy: number,
	hw: number,
	isLeftTurn: boolean,
): void {
	const sign = isLeftTurn ? -1 : 1;

	const outerA_x = cx + segA.nx * hw * sign;
	const outerA_y = cy + segA.ny * hw * sign;
	const outerB_x = cx + segB.nx * hw * sign;
	const outerB_y = cy + segB.ny * hw * sign;

	const ix = lineLineIntersect(
		outerA_x,
		outerA_y,
		segA.dx,
		segA.dy,
		outerB_x,
		outerB_y,
		segB.dx,
		segB.dy,
	);

	if (ix === null) {
		emitBevelJoin(out, segA, segB, cx, cy, hw, isLeftTurn);
		return;
	}

	const miterDx = ix[0] - cx;
	const miterDy = ix[1] - cy;
	const miterLen = Math.sqrt(miterDx * miterDx + miterDy * miterDy);

	if (miterLen / hw > miterLimit) {
		emitBevelJoin(out, segA, segB, cx, cy, hw, isLeftTurn);
		return;
	}

	pushTriangle(out, cx, cy, outerA_x, outerA_y, ix[0], ix[1]);
	pushTriangle(out, cx, cy, ix[0], ix[1], outerB_x, outerB_y);
}

function emitRoundJoin(
	out: number[],
	segA: Segment,
	segB: Segment,
	cx: number,
	cy: number,
	hw: number,
	isLeftTurn: boolean,
	zoom: number,
): void {
	const sign = isLeftTurn ? -1 : 1;

	const nAx = segA.nx * sign;
	const nAy = segA.ny * sign;
	const nBx = segB.nx * sign;
	const nBy = segB.ny * sign;

	const angleA = Math.atan2(nAy, nAx);
	const angleB = Math.atan2(nBy, nBx);

	let angleDiff = angleB - angleA;
	if (isLeftTurn) {
		if (angleDiff < 0) angleDiff += Math.PI * 2;
	} else {
		if (angleDiff > 0) angleDiff -= Math.PI * 2;
	}

	const steps = Math.max(
		2,
		Math.ceil(Math.abs(angleDiff) / arcAngleStep(hw, zoom)),
	);
	const angleStep = angleDiff / steps;

	for (let s = 0; s < steps; s++) {
		const a0 = angleA + angleStep * s;
		const a1 = angleA + angleStep * (s + 1);

		const cos0 = Math.cos(a0);
		const sin0 = Math.sin(a0);
		const cos1 = Math.cos(a1);
		const sin1 = Math.sin(a1);

		pushTriangle(
			out,
			cx,
			cy,
			cx + cos0 * hw,
			cy + sin0 * hw,
			cx + cos1 * hw,
			cy + sin1 * hw,
		);
	}
}

function emitBevelJoin(
	out: number[],
	segA: Segment,
	segB: Segment,
	cx: number,
	cy: number,
	hw: number,
	isLeftTurn: boolean,
): void {
	const sign = isLeftTurn ? -1 : 1;

	const outerA_x = cx + segA.nx * hw * sign;
	const outerA_y = cy + segA.ny * hw * sign;
	const outerB_x = cx + segB.nx * hw * sign;
	const outerB_y = cy + segB.ny * hw * sign;

	pushTriangle(out, cx, cy, outerA_x, outerA_y, outerB_x, outerB_y);
}

// --- Cap emitters ---

function emitCap(
	out: number[],
	capType: LineCap,
	px: number,
	py: number,
	dx: number,
	dy: number,
	nx: number,
	ny: number,
	side1Hw: number,
	side2Hw: number,
	zoom: number,
): void {
	if (capType === "butt") return;

	if (capType === "square") {
		emitSquareCap(out, px, py, dx, dy, nx, ny, side1Hw, side2Hw);
	} else {
		emitRoundCap(out, px, py, dx, dy, nx, ny, side1Hw, side2Hw, zoom);
	}
}

function emitSquareCap(
	out: number[],
	px: number,
	py: number,
	dx: number,
	dy: number,
	nx: number,
	ny: number,
	side1Hw: number,
	side2Hw: number,
): void {
	// side1 = +normal (left), side2 = -normal (right)
	const lx = px + nx * side1Hw;
	const ly = py + ny * side1Hw;
	const rx = px - nx * side2Hw;
	const ry = py - ny * side2Hw;
	const extHw = Math.max(side1Hw, side2Hw);
	const elx = lx + dx * extHw;
	const ely = ly + dy * extHw;
	const erx = rx + dx * extHw;
	const ery = ry + dy * extHw;

	pushTriangle(out, lx, ly, rx, ry, elx, ely);
	pushTriangle(out, rx, ry, erx, ery, elx, ely);
}

function emitRoundCap(
	out: number[],
	px: number,
	py: number,
	dx: number,
	dy: number,
	_nx: number,
	_ny: number,
	side1Hw: number,
	side2Hw: number,
	zoom: number,
): void {
	const steps = roundCapSteps(side1Hw, side2Hw, zoom);
	const startAngle = Math.atan2(dx, -dy);
	// Sweep clockwise so the semicircle extends outward (through the cap
	// direction) rather than inward through the stroke body.
	const angleStep = -Math.PI / steps;

	for (let s = 0; s < steps; s++) {
		const a0 = startAngle + angleStep * s;
		const a1 = startAngle + angleStep * (s + 1);

		// Interpolate radius from side1Hw to side2Hw across the half-circle
		const t0 = s / steps;
		const t1 = (s + 1) / steps;
		const r0 = side1Hw + (side2Hw - side1Hw) * t0;
		const r1 = side1Hw + (side2Hw - side1Hw) * t1;

		const cos0 = Math.cos(a0);
		const sin0 = Math.sin(a0);
		const cos1 = Math.cos(a1);
		const sin1 = Math.sin(a1);

		pushTriangle(
			out,
			px,
			py,
			px + cos0 * r0,
			py + sin0 * r0,
			px + cos1 * r1,
			py + sin1 * r1,
		);
	}
}

// --- Geometry utilities ---

/** Push a triangle as [x, y] per vertex with a consistent winding. */
function pushTriangle(
	out: number[],
	ax: number,
	ay: number,
	bx: number,
	by: number,
	cx: number,
	cy: number,
): void {
	const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

	if (cross >= 0) {
		out.push(ax, ay, bx, by, cx, cy);
	} else {
		out.push(ax, ay, cx, cy, bx, by);
	}
}

function lineLineIntersect(
	ax: number,
	ay: number,
	adx: number,
	ady: number,
	bx: number,
	by: number,
	bdx: number,
	bdy: number,
): [number, number] | null {
	const denom = adx * bdy - ady * bdx;
	if (Math.abs(denom) < 1e-10) return null;

	const t = ((bx - ax) * bdy - (by - ay) * bdx) / denom;
	return [ax + adx * t, ay + ady * t];
}

/**
 * Interpolate side1/side2 width ratios from a StrokeWidthPoint array at a given pathT.
 *
 * Each side follows a monotone cubic through the points (Steffen's method),
 * so the width changes its rate smoothly across a point instead of bending
 * there, and never overshoots its neighbors. Implicit endpoints at t=0 and
 * t=1 with side1=1, side2=1 (full width) are assumed when not explicitly
 * present.
 */
export function interpolateStrokeWidths(
	strokeWidths: StrokeWidthPoint[],
	pathT: number,
): { side1: number; side2: number } {
	if (strokeWidths.length === 0) return { side1: 1, side2: 1 };

	const knots = strokeWidthKnots(strokeWidths);
	const first = knots[0];
	if (pathT <= first.t) return { side1: first.side1, side2: first.side2 };
	const last = knots[knots.length - 1];
	if (pathT >= last.t) return { side1: last.side1, side2: last.side2 };

	// Binary search for the interval containing pathT
	let lo = 0;
	let hi = knots.length - 1;
	while (lo < hi - 1) {
		const mid = (lo + hi) >> 1;
		if (knots[mid].t <= pathT) lo = mid;
		else hi = mid;
	}

	return {
		side1: evaluateWidthSpan(knots, lo, "side1", pathT),
		side2: evaluateWidthSpan(knots, lo, "side2", pathT),
	};
}

/**
 * Path ratios at which a piecewise-linear consumer must sample the width
 * profile: every point, plus enough evenly spaced samples inside each span
 * that the chords stay within WIDTH_CHORD_TOLERANCE of the curve.
 */
export function strokeWidthSamplePathTs(
	strokeWidths: StrokeWidthPoint[],
): number[] {
	if (strokeWidths.length === 0) return [];

	const knots = strokeWidthKnots(strokeWidths);
	const pathTs = [knots[0].t];
	for (let i = 1; i < knots.length; i++) {
		const start = knots[i - 1].t;
		const span = knots[i].t - start;
		const deviation = Math.max(
			widthSpanChordDeviation(knots, i - 1, "side1"),
			widthSpanChordDeviation(knots, i - 1, "side2"),
		);
		// A chord's error against a cubic falls with the square of the pieces.
		const pieces = Math.min(
			MAX_WIDTH_SPAN_PIECES,
			Math.max(1, Math.ceil(Math.sqrt(deviation / WIDTH_CHORD_TOLERANCE))),
		);
		for (let piece = 1; piece <= pieces; piece++) {
			pathTs.push(start + (span * piece) / pieces);
		}
	}
	return pathTs;
}

/**
 * Side boundaries left after `erasure` cuts a stroke resized by `width`,
 * both in the width profile's units (half of the brush-drawn width). The
 * erasure is measured across the resized stroke, whose center sits at
 * (side1 - side2) / 2 with half width (side1 + side2) / 2.
 */
export function composeStrokeErasure(
	width: { side1: number; side2: number },
	erasure: { side1: number; side2: number },
): { side1: number; side2: number } {
	const center = (width.side1 - width.side2) / 2;
	const half = (width.side1 + width.side2) / 2;
	return {
		side1: center + half * erasure.side1,
		side2: half * erasure.side2 - center,
	};
}

/**
 * Inverse of composeStrokeErasure for one side: the erasure value that puts
 * that side's boundary at `boundary` (width profile units). Null where the
 * resized stroke has no width to measure an erasure across.
 */
export function erasureForBoundary(
	width: { side1: number; side2: number },
	side: "side1" | "side2",
	boundary: number,
): number | null {
	const center = (width.side1 - width.side2) / 2;
	const half = (width.side1 + width.side2) / 2;
	if (half <= 1e-6) return null;
	return side === "side1"
		? (boundary - center) / half
		: (boundary + center) / half;
}

/**
 * The part of a per-side profile between the path ratios `startT` and `endT`,
 * re-normalized to 0..1, for a path piece cut out of the original.
 */
export function sliceStrokeWidths(
	strokeWidths: StrokeWidthPoint[] | undefined,
	startT: number,
	endT: number,
): StrokeWidthPoint[] | undefined {
	if (!strokeWidths?.length) return undefined;

	const span = endT - startT;
	if (span <= 0) return undefined;

	const startWidth = interpolateStrokeWidths(strokeWidths, startT);
	const endWidth = interpolateStrokeWidths(strokeWidths, endT);

	return [
		{ t: 0, ...startWidth },
		...strokeWidths
			.filter(({ t }) => t > startT && t < endT)
			.map(({ t, side1, side2 }) => ({
				t: (t - startT) / span,
				side1,
				side2,
			})),
		{ t: 1, ...endWidth },
	];
}

/** Largest width-ratio error a sampled chord may leave against the profile. */
const WIDTH_CHORD_TOLERANCE = 0.01;
const MAX_WIDTH_SPAN_PIECES = 16;
const FULL_WIDTH_START: StrokeWidthPoint = { t: 0, side1: 1, side2: 1 };
const FULL_WIDTH_END: StrokeWidthPoint = { t: 1, side1: 1, side2: 1 };

type WidthSide = "side1" | "side2";

/** The profile's points with the implicit full-width ends it does not reach. */
function strokeWidthKnots(
	strokeWidths: StrokeWidthPoint[],
): StrokeWidthPoint[] {
	const leading = strokeWidths[0].t > 0;
	const trailing = strokeWidths[strokeWidths.length - 1].t < 1;
	if (!leading && !trailing) return strokeWidths;
	return [
		...(leading ? [FULL_WIDTH_START] : []),
		...strokeWidths,
		...(trailing ? [FULL_WIDTH_END] : []),
	];
}

/** Cubic Hermite value of the span starting at knots[index], at pathT inside it. */
function evaluateWidthSpan(
	knots: StrokeWidthPoint[],
	index: number,
	side: WidthSide,
	pathT: number,
): number {
	const a = knots[index];
	const b = knots[index + 1];
	const span = b.t - a.t;
	const u = (pathT - a.t) / span;
	const u2 = u * u;
	const u3 = u2 * u;
	return (
		(2 * u3 - 3 * u2 + 1) * a[side] +
		(u3 - 2 * u2 + u) * span * widthKnotSlope(knots, index, side) +
		(-2 * u3 + 3 * u2) * b[side] +
		(u3 - u2) * span * widthKnotSlope(knots, index + 1, side)
	);
}

/**
 * Upper bound of how far the span's cubic strays from its straight chord:
 * the Hermite-minus-chord term u(1-u)((1-u)d0 - u·d1) peaks below a quarter
 * of the larger endpoint slope excess.
 */
function widthSpanChordDeviation(
	knots: StrokeWidthPoint[],
	index: number,
	side: WidthSide,
): number {
	const span = knots[index + 1].t - knots[index].t;
	if (span <= 0) return 0;
	const secant = widthSecant(knots[index], knots[index + 1], side);
	return (
		(span *
			Math.max(
				Math.abs(widthKnotSlope(knots, index, side) - secant),
				Math.abs(widthKnotSlope(knots, index + 1, side) - secant),
			)) /
		4
	);
}

/**
 * Steffen's slope at knots[index]: zero at a local extremum, and limited so
 * neither adjacent span overshoots. End knots take their span's secant.
 */
function widthKnotSlope(
	knots: StrokeWidthPoint[],
	index: number,
	side: WidthSide,
): number {
	const knot = knots[index];
	const prev = knots[index - 1];
	const next = knots[index + 1];
	if (!prev) return widthSecant(knot, next, side);
	if (!next) return widthSecant(prev, knot, side);

	const before = widthSecant(prev, knot, side);
	const after = widthSecant(knot, next, side);
	if (before * after <= 0) return 0;
	const spanBefore = knot.t - prev.t;
	const spanAfter = next.t - knot.t;
	const parabola =
		(before * spanAfter + after * spanBefore) / (spanBefore + spanAfter);
	return (
		Math.sign(before) *
		Math.min(2 * Math.abs(before), 2 * Math.abs(after), Math.abs(parabola))
	);
}

/** Slope between two knots; a zero-length span (a width step) counts as flat. */
function widthSecant(
	a: StrokeWidthPoint,
	b: StrokeWidthPoint,
	side: WidthSide,
): number {
	const span = b.t - a.t;
	return span > 0 ? (b[side] - a[side]) / span : 0;
}

/**
 * Appends every element of `src` to `dst`.
 *
 * `dst.push(...src)` passes one argument per element, so a dense subpath
 * (tens of thousands of vertices) overflows the engine's argument limit and
 * throws RangeError: Maximum call stack size exceeded.
 */
function appendNumbers(dst: number[], src: number[]): void {
	for (let i = 0; i < src.length; i++) {
		dst.push(src[i]);
	}
}

import { resolveGeometricSizeByPressure } from "../../brush/access";
import {
	type BrushSettings,
	type CubicBezierSegment,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	generateUid,
	isFilterEnabled,
	isVisibleStroke,
	type LineCap,
	type LineJoin,
	type PathGeometry,
	type SolidColor,
	type StrokeAlign,
	type StrokeAppearance,
	type StrokeWidthPoint,
} from "../../schema";
import { flattenBezierPathWithPressure } from "../../utils/geometry/generate/bezierFlatten";
import { triangleSoupOutline } from "../../utils/geometry/generate/pathOps";
import {
	applyDashPattern,
	polylineArcLength,
	tessellateStroke,
} from "../../utils/geometry/generate/strokeTessellator";
import { computePolylineSignedArea } from "../../utils/geometry/measure/area";
import {
	deviceScaleBucket,
	localCurveTolerance,
} from "../../utils/geometry/measure/curveTolerance";
import { splitIntoSubPaths } from "../../utils/geometry/primitives/segment";
import { transformLinearMatrix } from "../../utils/geometry/space/coordinates";

/** Largest distance, in device pixels, an outlined stroke strays from its band. */
const OUTLINE_FIT_TOLERANCE_PX = 0.1;

/** A stroke whose band outlining can reproduce as a filled shape. */
export type OutlinableStroke = StrokeAppearance & {
	paramData: { params: { strokeColor: SolidColor } };
};

/**
 * Whether outlining can reproduce the stroke as a filled shape: a visible
 * solid-color stroke drawn by the geometric engine.
 */
export function isOutlinableStroke(filter: Filter): filter is OutlinableStroke {
	if (filter.processor !== "stroke" || !isFilterEnabled(filter)) return false;
	const stroke = filter as StrokeAppearance;
	const params = stroke.paramData.params;
	return (
		params.strokeColor.type === "solid" &&
		(params.brushSettings?.engine ?? "geometric") === "geometric" &&
		isVisibleStroke(stroke)
	);
}

/**
 * The fill that paints a stroke's outline: the stroke's color, opacity and
 * blend in its place, carrying the sub-filters the caller keeps on it.
 */
export function strokeToFill(
	stroke: OutlinableStroke,
	subFilters?: Filter[],
): FillAppearance {
	return {
		uid: generateUid("app"),
		processor: "fill",
		enabled: stroke.enabled,
		opacity: stroke.opacity,
		blendMode: stroke.blendMode,
		applyToBackdrop: stroke.applyToBackdrop,
		...(subFilters?.length ? { subFilters } : {}),
		paramData: {
			version: "1",
			params: { fill: stroke.paramData.params.strokeColor },
		},
	};
}

/** Everything that shapes the painted band of a geometric-engine stroke. */
export interface GeometricStrokeShape {
	width: number;
	sizeByPressure: number;
	lineCap: LineCap;
	lineJoin: LineJoin;
	miterLimit: number;
	dashArray?: readonly number[];
	dashOffset?: number;
	strokeWidths?: StrokeWidthPoint[];
	strokeErasure?: StrokeWidthPoint[];
	distanceStart?: number;
	distanceEnd?: number;
	align?: StrokeAlign;
}

/**
 * Read the band a geometric-engine stroke paints along `path`, so the
 * renderer and the exporters derive the same shape from the same inputs.
 */
export function resolveGeometricStrokeShape(
	path: Omit<PathGeometry, "segments">,
	settings: BrushSettings,
): GeometricStrokeShape {
	const stroking = settings.stroking;
	return {
		width: settings.properties.size?.base ?? 1,
		// Baked paths carry the width in strokeWidths; the live pressure term
		// would apply it twice.
		sizeByPressure: path.strokeWidthsBaked
			? 0
			: resolveGeometricSizeByPressure(settings),
		lineCap: stroking?.lineCap ?? "round",
		lineJoin: stroking?.lineJoin ?? "round",
		miterLimit: stroking?.miterLimit ?? 4,
		dashArray: stroking?.dashArray,
		dashOffset: stroking?.dashOffset,
		strokeWidths: path.strokeWidths,
		strokeErasure: path.strokeErasure,
		distanceStart: path.distanceStart,
		distanceEnd: path.distanceEnd,
		align: stroking?.align,
	};
}

/** Whether the band's width changes along the path. */
export function hasVariableStrokeWidth(shape: GeometricStrokeShape): boolean {
	return (
		!!shape.strokeWidths?.length ||
		!!shape.strokeErasure?.length ||
		shape.sizeByPressure !== 0
	);
}

/**
 * The band a geometric stroke paints along each of `geometries`, as one set
 * of closed cubic subpaths in the geometries' space. The fit stays within
 * {@link OUTLINE_FIT_TOLERANCE_PX} once drawn through `transform`.
 */
export function outlineGeometricStroke(
	geometries: readonly CubicBezierSegment[][],
	shape: GeometricStrokeShape,
	transform: ElementTransform,
): CubicBezierSegment[] {
	const m = transformLinearMatrix(transform);
	const scaleBucket = deviceScaleBucket({
		a: m.m00,
		b: m.m10,
		c: m.m01,
		d: m.m11,
	});
	return triangleSoupOutline(
		geometries.flatMap(
			(segments) =>
				tessellateGeometricStroke(segments, shape, scaleBucket, false)
					.triangles,
		),
		OUTLINE_FIT_TOLERANCE_PX / 2 ** scaleBucket,
	);
}

/**
 * Tessellate a geometric stroke into body triangles at the scale bucket's
 * local tolerance. The triangles overlap; the stroke is their nonzero union.
 */
export function tessellateGeometricStroke(
	segments: CubicBezierSegment[],
	shape: GeometricStrokeShape,
	scaleBucket: number,
	wantArcParams: boolean,
): { triangles: number[]; params: number[] } {
	const curveTolerance = localCurveTolerance(scaleBucket);
	const triangles: number[] = [];
	const params: number[] = [];
	const hasDash = !!shape.dashArray?.length;

	// The polyline each subpath is tessellated along. A closed one with a dash
	// is closed explicitly before splitting.
	const flattened = splitIntoSubPaths(segments).flatMap((subPath) => {
		const { points, pressures } = flattenBezierPathWithPressure(subPath, {
			curveTolerance,
		});
		if (points.length < 4) return [];

		const isClosed = subPath.at(-1)!.isClosed === true;
		const lastX = points[points.length - 2];
		const lastY = points[points.length - 1];
		const closesOpenEnd =
			hasDash &&
			isClosed &&
			(Math.abs(points[0] - lastX) > 1e-6 ||
				Math.abs(points[1] - lastY) > 1e-6);
		const dashPoints = closesOpenEnd
			? [...points, points[0], points[1]]
			: points;
		return [
			{
				flatPoints: points,
				isClosed,
				dashPoints,
				dashPressures: closesOpenEnd ? [...pressures, pressures[0]] : pressures,
				arcLength: polylineArcLength(dashPoints),
			},
		];
	});
	// strokeWidths and strokeErasure span the whole path, across subpaths.
	const pathArcTotal = flattened.reduce(
		(total, { arcLength }) => total + arcLength,
		0,
	);

	let pathArcOffset = 0;
	for (const {
		flatPoints,
		isClosed,
		dashPoints,
		dashPressures,
		arcLength,
	} of flattened) {
		// Resolved on the whole ring: the open fragments a dash split yields
		// carry no winding for the sign to come from.
		const alignShift = resolveAlignShift(shape.align, isClosed, flatPoints);

		const subPolylines = hasDash
			? applyDashPattern(
					dashPoints,
					dashPressures,
					shape.dashArray!,
					shape.dashOffset ?? 0,
				)
			: [
					{
						points: dashPoints,
						pressures: dashPressures,
						arcOffset: 0,
						direction: undefined,
					},
				];

		for (const { points, pressures, arcOffset, direction } of subPolylines) {
			if (points.length < 4) continue;
			const result = tessellateStroke({
				points,
				pressures,
				baseWidth: shape.width,
				sizeByPressure: shape.sizeByPressure,
				lineCap: shape.lineCap,
				lineJoin: shape.lineJoin,
				miterLimit: shape.miterLimit,
				isClosed: hasDash ? false : isClosed,
				strokeWidths: shape.strokeWidths,
				strokeErasure: shape.strokeErasure,
				distanceStart: shape.distanceStart,
				distanceEnd: shape.distanceEnd,
				alignShift,
				dotDirection: direction,
				arcParams: wantArcParams
					? { arcOffset, totalArcLength: arcLength }
					: undefined,
				profileArc: {
					arcOffset: pathArcOffset + arcOffset,
					totalArcLength: pathArcTotal,
				},
				zoom: 2 ** scaleBucket,
			});
			for (const v of result.vertices) triangles.push(v);
			if (wantArcParams) {
				for (const v of result.vertexParams) params.push(v);
			}
		}
		pathArcOffset += arcLength;
	}

	return { triangles, params };
}

/**
 * Turn a stroke alignment into the tessellator's signed centerline shift.
 * Only closed subpaths move: an open one has no inside to align to.
 */
function resolveAlignShift(
	align: StrokeAlign | undefined,
	isClosed: boolean,
	flatPoints: number[],
): number {
	if (!isClosed || !align || align === "center") return 0;
	// A positive area (CCW) leaves the left-of-travel normal pointing inward,
	// so the outward shift is the negative one.
	const outward = computePolylineSignedArea(flatPoints) >= 0 ? -1 : 1;
	return align === "outside" ? outward : -outward;
}

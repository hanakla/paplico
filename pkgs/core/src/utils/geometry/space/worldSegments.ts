import { createIdentityTransform } from "../../../document/factory";
import {
	type BezierPoint,
	type CubicBezierSegment,
	type ElementTransform,
	isIdentityTransform,
	type Path,
	type PathSegment,
	type StrokeWidthPoint,
} from "../../../schema";
import {
	resolveSegment,
	toRelativeCP1,
	toRelativeCP2,
} from "../primitives/segment";
import { scaledDistanceRange } from "../primitives/strokeRange";
import {
	applyTransformToPoint,
	isMirrorTransform,
	placeElement,
	toWorld,
	type WorldBezierSegment,
} from "./coordinates";

/**
 * Translate path segments in local coordinates.
 * start/end are anchors and must be translated.
 * cp1/cp2 are relative offsets from anchors and must be preserved.
 */
export function translateSegments(
	segments: CubicBezierSegment[],
	deltaX: number,
	deltaY: number,
): CubicBezierSegment[] {
	return segments.map((segment) => ({
		...segment,
		start: segment.start
			? {
					...segment.start,
					x: segment.start.x + deltaX,
					y: segment.start.y + deltaY,
				}
			: undefined,
		cp1: { ...segment.cp1 },
		cp2: { ...segment.cp2 },
		end: {
			...segment.end,
			x: segment.end.x + deltaX,
			y: segment.end.y + deltaY,
		},
	}));
}

/** Placeholder origin for identity transforms (origin is unused in that path). */

/**
 * Convert element segments to world-space coordinates.
 * Segment-level equivalent of calculateElementBounds().
 * Skips SRT computation when transform is identity.
 *
 * `geometry` stands in for the element's segments when the drawn outline is
 * a deformed one.
 */
export function getWorldSegments(
	element: Path,
	ancestorTransform?: ElementTransform,
	geometry: readonly PathSegment[] = element.segments,
): WorldBezierSegment[] {
	return transformSegmentsToWorld(
		geometry,
		placeElement(ancestorTransform ?? null, element),
	);
}

/**
 * Resolve relative segments and project them to world space through
 * `transform`.
 */
export function transformSegmentsToWorld(
	segments: readonly PathSegment[],
	transform: ElementTransform,
): WorldBezierSegment[] {
	if (isIdentityTransform(transform)) {
		return segments.map((seg, i) => {
			const resolved = resolveSegment(
				seg,
				i > 0 ? segments[i - 1].end : undefined,
			);
			return {
				start: resolved.start
					? toWorld(resolved.start.x, resolved.start.y)
					: undefined,
				cp1: toWorld(resolved.cp1.x, resolved.cp1.y),
				cp2: toWorld(resolved.cp2.x, resolved.cp2.y),
				end: toWorld(resolved.end.x, resolved.end.y),
			};
		});
	}

	return segments.map((seg, i) => {
		const resolved = resolveSegment(
			seg,
			i > 0 ? segments[i - 1].end : undefined,
		);
		const tp = (p: { x: number; y: number }) => {
			const w = applyTransformToPoint(p.x, p.y, transform);
			return toWorld(w.x, w.y);
		};
		return {
			start: resolved.start ? tp(resolved.start) : undefined,
			cp1: tp(resolved.cp1),
			cp2: tp(resolved.cp2),
			end: tp(resolved.end),
		};
	});
}

/** World segments carried through `transform`, which maps world to world. */
export function transformWorldSegments(
	segments: readonly WorldBezierSegment[],
	transform: ElementTransform,
): WorldBezierSegment[] {
	const tp = (p: WorldBezierSegment["end"]) => {
		const w = applyTransformToPoint(p.x, p.y, transform);
		return toWorld(w.x, w.y);
	};
	return segments.map((seg) => ({
		start: seg.start ? tp(seg.start) : undefined,
		cp1: tp(seg.cp1),
		cp2: tp(seg.cp2),
		end: tp(seg.end),
	}));
}

/**
 * Convert a path to world-space geometry while preserving segment metadata.
 * Returned path always has identity transform.
 */
export function toWorldPath(
	path: Path,
	ancestorTransform?: ElementTransform,
	geometry: readonly PathSegment[] = path.segments,
): Path {
	const worldT = placeElement(ancestorTransform ?? null, path);
	const segments = reconstructSegmentsFromWorld(
		transformSegmentsToWorld(geometry, worldT),
		geometry,
	);

	return {
		...path,
		segments,
		...scaledDistanceRange(path, segments),
		...strokeSidesThrough(path, worldT),
		transform: createIdentityTransform(),
	};
}

/**
 * A path's width profile and erasure once `transform` is baked into its
 * points. The sides are named by the travel direction, which a mirror keeps,
 * while a mirror turns the path's left into its right; swapping them keeps
 * the wide side on the part of the shape it belonged to.
 */
export function strokeSidesThrough(
	path: Pick<Path, "strokeWidths" | "strokeErasure">,
	transform: ElementTransform,
): Pick<Path, "strokeWidths" | "strokeErasure"> {
	const mirrored = isMirrorTransform(transform);
	const through = (points: StrokeWidthPoint[]) =>
		mirrored
			? points.map((point) => ({
					...point,
					side1: point.side2,
					side2: point.side1,
				}))
			: points;
	return {
		...(path.strokeWidths && { strokeWidths: through(path.strokeWidths) }),
		...(path.strokeErasure && { strokeErasure: through(path.strokeErasure) }),
	};
}

/**
 * Rebuild PathSegment metadata (isMoved, isClosed, cornerRadius, pressure,
 * tilt, deltaTime) onto world-transformed points, using `originalSegments`
 * (index-aligned) as the metadata source. `transformSegmentsToWorld` only
 * returns bare geometry (start/cp1/cp2/end world points) — this is the
 * companion step `toWorldPath` uses internally, exposed for callers that
 * transform segments around a shared/external origin instead of the path's
 * own bbox center (e.g. a blend's own bbox center for all its keys/
 * intermediates, matching `blendKeyOutlines`).
 */
export function reconstructSegmentsFromWorld(
	worldSegments: readonly WorldBezierSegment[],
	originalSegments: readonly PathSegment[],
): PathSegment[] {
	return worldSegments.map((worldSegment, index) => {
		const originalSegment = originalSegments[index];
		const end = fromWorldPoint(worldSegment.end);
		const startAnchor =
			originalSegment?.start !== undefined
				? fromWorldPoint(worldSegment.start ?? worldSegment.end)
				: undefined;
		const resolvedStart =
			startAnchor ??
			(index > 0 ? fromWorldPoint(worldSegments[index - 1].end) : end);

		return {
			start: startAnchor,
			cp1: toRelativeCP1(fromWorldPoint(worldSegment.cp1), resolvedStart),
			cp2: toRelativeCP2(fromWorldPoint(worldSegment.cp2), end),
			end,
			startPressure: originalSegment?.startPressure,
			endPressure: originalSegment?.endPressure,
			startTiltX: originalSegment?.startTiltX ?? 0,
			startTiltY: originalSegment?.startTiltY ?? 0,
			endTiltX: originalSegment?.endTiltX ?? 0,
			endTiltY: originalSegment?.endTiltY ?? 0,
			startDeltaTime: originalSegment?.startDeltaTime ?? 0,
			endDeltaTime: originalSegment?.endDeltaTime ?? 0,
			isMoved: originalSegment?.isMoved ?? index === 0,
			isClosed: originalSegment?.isClosed,
			cornerRadius: (originalSegment as PathSegment)?.cornerRadius,
			cornerSuperellipseN: (originalSegment as PathSegment)
				?.cornerSuperellipseN,
		};
	});
}

function fromWorldPoint(point: { x: number; y: number }): BezierPoint {
	return { x: point.x, y: point.y };
}

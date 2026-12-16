import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import {
	type AnyArtObject,
	type CompoundPath as CompoundPathType,
	type CubicBezierSegment,
	type ElementTransform,
	type Group,
	isCompoundPath,
	isGroup,
	isIdentityTransform,
	isPath,
	isText,
	type Path,
	type TextElement,
} from "../../../schema";
import { computeSubPathSignedArea } from "../../../utils/geometry/measure/area";
import { reverseSubPath } from "../../../utils/geometry/reshape/segment";
import { placeElement } from "../../../utils/geometry/space/coordinates";
import {
	reconstructSegmentsFromWorld,
	toWorldPath,
	transformSegmentsToWorld,
} from "../../../utils/geometry/space/worldSegments";

export type TextGlyphPathsResolver = (
	element: TextElement,
) => readonly Pick<Path, "segments">[] | null;

/**
 * Recursively collect all path segments from a group's children
 * as a single multi-subpath path in world space.
 * Each child is turned so its outer contour winds CCW, so that overlapping
 * children add (rather than cancel) under nonzero winding.
 * CompoundPaths are resolved via cache; TextElements contribute one outline
 * per glyph when `getTextGlyphPaths` is supplied. ImageObjects and hidden
 * children are skipped. A nested clip group adds the shape of its clip path.
 */
export function collectGroupSegments(
	group: Group,
	elementsMap: Map<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	getTextGlyphPaths?: TextGlyphPathsResolver,
): CubicBezierSegment[] {
	const result: CubicBezierSegment[] = [];
	collectRecursive(
		group,
		elementsMap,
		compoundPathCache,
		result,
		getTextGlyphPaths,
	);
	return result;
}

function collectRecursive(
	group: Group,
	elementsMap: Map<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	result: CubicBezierSegment[],
	getTextGlyphPaths?: TextGlyphPathsResolver,
	/** The chain the nested groups between the outer group and `group`'s
	 *  children place them under (see childrenMatrixOf). */
	matrix?: ElementTransform,
): void {
	for (const childId of group.childIds) {
		if (childId === group.clipPathId) continue;

		const child = elementsMap.get(childId);
		if (!child || child.visible === false) continue;

		if (isPath(child)) {
			const worldPath = toWorldPath(child, matrix);
			const segments = worldPath.segments;
			if (segments.length === 0) continue;

			appendNormalized(segments, result);
		} else if (isCompoundPath(child)) {
			const compoundPath = child as CompoundPathType;
			if (compoundPath.sources.length === 0) continue;

			const pathMap = new Map<string, Path>();
			for (const source of compoundPath.sources) {
				const el = elementsMap.get(source.id);
				if (!el || !isPath(el)) continue;
				pathMap.set(source.id, toWorldPath(el, matrix));
			}

			const segments = compoundPathCache.resolve(compoundPath, pathMap);
			if (segments.length === 0) continue;

			appendNormalized(segments, result);
		} else if (isText(child)) {
			const glyphPaths = getTextGlyphPaths?.(child);
			if (!glyphPaths || glyphPaths.length === 0) continue;

			const worldTransform = placeElement(matrix ?? null, child);
			const isIdentity = isIdentityTransform(worldTransform);
			for (const glyph of glyphPaths) {
				if (glyph.segments.length === 0) continue;
				const segments = isIdentity
					? glyph.segments
					: reconstructSegmentsFromWorld(
							transformSegmentsToWorld(glyph.segments, worldTransform),
							glyph.segments,
						);
				appendNormalized(segments, result);
			}
		} else if (isGroup(child)) {
			const childrenMatrix = placeElement(matrix ?? null, child);
			const childMatrix = isIdentityTransform(childrenMatrix)
				? undefined
				: childrenMatrix;
			const clipPath =
				child.clipPathId == null
					? undefined
					: elementsMap.get(child.clipPathId);
			// The clip path stands in for what it shows. Cutting the children by
			// it would cost a boolean operation over every curve they hold.
			if (clipPath && isPath(clipPath)) {
				appendNormalized(toWorldPath(clipPath, childMatrix).segments, result);
				continue;
			}
			collectRecursive(
				child,
				elementsMap,
				compoundPathCache,
				result,
				getTextGlyphPaths,
				childMatrix,
			);
		}
		// ImageObject, Blend, Repeat, Mesh, Scene3DElement — skip
	}
}

/**
 * Append one child's segments to result, turned so its largest closed subpath
 * winds CCW. Every closed subpath of the child is reversed together, which
 * keeps the child's holes as holes while overlapping children add instead of
 * cancelling under nonzero winding.
 */
function appendNormalized(
	segments: CubicBezierSegment[],
	result: CubicBezierSegment[],
): void {
	const subPaths: CubicBezierSegment[][] = [];
	let current: CubicBezierSegment[] = [];

	for (const seg of segments) {
		if (seg.isMoved && current.length > 0) {
			subPaths.push(current);
			current = [];
		}
		current.push(seg);
	}
	if (current.length > 0) subPaths.push(current);

	const isClosed = (sub: CubicBezierSegment[]) =>
		sub.at(-1)?.isClosed === true && sub.length >= 2;
	let outerArea = 0;
	for (const sub of subPaths) {
		if (!isClosed(sub)) continue;
		const area = computeSubPathSignedArea(sub);
		if (Math.abs(area) > Math.abs(outerArea)) outerArea = area;
	}

	for (const sub of subPaths) {
		const oriented = outerArea < 0 && isClosed(sub) ? reverseSubPath(sub) : sub;
		result.push({ ...oriented[0], isMoved: true });
		for (let i = 1; i < oriented.length; i++) result.push(oriented[i]);
	}
}

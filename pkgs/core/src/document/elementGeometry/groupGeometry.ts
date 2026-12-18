import {
	type AnyArtObject,
	type CubicBezierSegment,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	type Group,
	getTransform,
	hasGroupAppearances,
	isCompoundPath,
	isFilterEnabled,
	isGroup,
	isIdentityTransform,
	isPath,
	isText,
	type Path,
	type PathUnionMode,
	type StrokeAppearance,
	type TextElement,
} from "../../schema";
import {
	bakeCompoundPathSegments,
	collectCompoundSources,
	createCompoundPathFingerprint,
} from "../../utils/geometry/generate/compoundBake";
import { applyCornerRadius } from "../../utils/geometry/generate/cornerRadius";
import { combineRegionsByPathUnionMode } from "../../utils/geometry/generate/pathOps";
import { computeSubPathSignedArea } from "../../utils/geometry/measure/area";
import { reverseSubPath } from "../../utils/geometry/reshape/segment";
import { placeElement } from "../../utils/geometry/space/coordinates";
import {
	reconstructSegmentsFromWorld,
	toWorldPath,
	transformSegmentsToWorld,
} from "../../utils/geometry/space/worldSegments";
import { localAppearances } from "../appearancePresets";
import { createIdentityTransform } from "../factory";
import type { CompoundPathCache } from "./CompoundPathCache";
import type { FilterCapabilityLookup } from "./filterCapabilities";
import { isGeometryFilter } from "./filterCapabilities";
import {
	applyPreFilters,
	childPreFilters,
	geometryFilters,
	resolveElementGeometry,
} from "./preFilters";

export type TextGlyphPathsResolver = (
	element: TextElement,
) => readonly Pick<Path, "segments">[] | null;

export interface ResolvedGroupPathUnion {
	segments: CubicBezierSegment[];
	afterPreFilters: Filter[];
	paintAppearances: Array<FillAppearance | StrokeAppearance>;
	usesGroupOwnAppearances: boolean;
}

export function hasGroupPathUnion(group: Pick<Group, "filters">): boolean {
	return localAppearances(group.filters).some(
		(f) => f.processor === "path-union" && isFilterEnabled(f),
	);
}

/**
 * Whether `element` is pure vector geometry absorbed by an enclosing group's
 * `path-union` filter rather than drawn separately as pass-through content.
 */
function isGroupVectorContributor(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	visited?: ReadonlySet<string>,
): boolean {
	if (isPath(element) || isCompoundPath(element) || isText(element)) {
		return true;
	}
	if (!isGroup(element)) return false;
	if (visited?.has(element.id)) return false;
	const nextVisited = new Set(visited);
	nextVisited.add(element.id);

	let hasVisibleVector = false;
	for (const childId of element.childIds) {
		if (childId === element.clipPathId) continue;
		const child = elementsMap.get(childId);
		if (!child || child.visible === false) continue;
		if (!isGroupVectorContributor(child, elementsMap, nextVisited)) {
			return false;
		}
		hasVisibleVector = true;
	}
	return hasVisibleVector;
}

/**
 * Children that still draw individually when a group renders: all children for
 * an ordinary group, or only non-vector children when `path-union` replaces
 * the vector children with one combined boolean shape.
 */
export function filterGroupPassThroughChildren(
	group: Pick<Group, "filters">,
	children: AnyArtObject[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): AnyArtObject[] {
	if (!hasGroupPathUnion(group)) return children;
	return children.filter(
		(child) => !isGroupVectorContributor(child, elementsMap),
	);
}

export function groupPassThroughPreFilters(
	group: Pick<Group, "filters">,
	inheritedPreFilters: readonly Filter[] | undefined,
	filterRenderer: FilterCapabilityLookup,
): Filter[] | undefined {
	if (!hasGroupPathUnion(group)) {
		return childPreFilters(group, inheritedPreFilters, filterRenderer);
	}
	const ownFilters = localAppearances(group.filters);
	const unionIndex = ownFilters.findIndex(
		(f) => f.processor === "path-union" && isFilterEnabled(f),
	);
	const after =
		unionIndex === -1
			? []
			: ownFilters
					.slice(unionIndex + 1)
					.filter((f) => isGeometryFilter(f, filterRenderer));
	const combined = [...after, ...(inheritedPreFilters ?? [])];
	return combined.length > 0 ? combined : undefined;
}

export function groupContainsText(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	visited?: ReadonlySet<string>,
): boolean {
	if (visited?.has(group.id)) return false;
	const nextVisited = new Set(visited);
	nextVisited.add(group.id);
	for (const childId of group.childIds) {
		if (childId === group.clipPathId) continue;
		const child = elementsMap.get(childId);
		if (!child || child.visible === false) continue;
		if (isText(child)) return true;
		if (isGroup(child) && groupContainsText(child, elementsMap, nextVisited)) {
			return true;
		}
	}
	return false;
}

/**
 * Recursively collect all path segments from a group's children
 * as a single multi-subpath path in the group's local space.
 * Each child is turned so its outer contour winds CCW, so that overlapping
 * children add (rather than cancel) under nonzero winding.
 */
export function collectGroupSegments(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	getTextGlyphPaths?: TextGlyphPathsResolver,
	filterRenderer?: FilterCapabilityLookup,
): CubicBezierSegment[] {
	const result: CubicBezierSegment[] = [];
	collectRecursive(
		group,
		elementsMap,
		compoundPathCache,
		result,
		getTextGlyphPaths,
		filterRenderer,
	);
	return result;
}

/**
 * Resolve a group's combined boolean geometry and effective paint appearances
 * when the group carries an enabled `path-union` filter. Returns null when the
 * group has no enabled `path-union` filter.
 */
export function resolveGroupPathUnion(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	filterRenderer: FilterCapabilityLookup,
	getTextGlyphPaths?: TextGlyphPathsResolver,
): ResolvedGroupPathUnion | null {
	const ownFilters = localAppearances(group.filters);
	const unionIndex = ownFilters.findIndex(
		(f) => f.processor === "path-union" && isFilterEnabled(f),
	);
	if (unionIndex === -1) return null;

	const unionFilter = ownFilters[unionIndex];
	const mode =
		(unionFilter.paramData.params as { mode?: PathUnionMode })?.mode ?? "union";
	const beforePreFilters = ownFilters
		.slice(0, unionIndex)
		.filter((f) => isGeometryFilter(f, filterRenderer));
	const afterPreFilters = ownFilters
		.slice(unionIndex + 1)
		.filter((f) => isGeometryFilter(f, filterRenderer));

	const regions: CubicBezierSegment[][] = [];
	const vectorChildren: AnyArtObject[] = [];
	for (const childId of group.childIds) {
		if (childId === group.clipPathId) continue;
		const child = elementsMap.get(childId);
		if (!child || child.visible === false) continue;
		if (!isGroupVectorContributor(child, elementsMap)) continue;

		vectorChildren.push(child);
		const childSegments = collectSingleChildSegments(
			child,
			elementsMap,
			compoundPathCache,
			getTextGlyphPaths,
			filterRenderer,
		);
		if (childSegments.length === 0) continue;
		regions.push(
			beforePreFilters.length > 0
				? applyPreFilters(childSegments, beforePreFilters, filterRenderer)
				: childSegments,
		);
	}

	const segments = combineRegionsByPathUnionMode(regions, mode);
	const ownPaint = ownFilters.filter(
		(f): f is FillAppearance | StrokeAppearance =>
			(f.processor === "fill" || f.processor === "stroke") &&
			isFilterEnabled(f),
	);
	if (ownPaint.length > 0 || hasGroupAppearances(group)) {
		return {
			segments,
			afterPreFilters,
			paintAppearances: ownPaint,
			usesGroupOwnAppearances: true,
		};
	}

	const donor =
		mode === "difference" ? vectorChildren[0] : vectorChildren.at(-1);
	return {
		segments,
		afterPreFilters,
		paintAppearances: resolveDonorPaintAppearances(donor, mode, elementsMap),
		usesGroupOwnAppearances: false,
	};
}

export function createGroupContentFingerprint(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	getTextGlyphPaths: TextGlyphPathsResolver | undefined,
	stampSegments: (segments: readonly CubicBezierSegment[]) => number,
): string {
	return JSON.stringify({
		id: group.id,
		children: buildChildFingerprints(
			group,
			elementsMap,
			getTextGlyphPaths,
			stampSegments,
		),
	});
}

function collectRecursive(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	result: CubicBezierSegment[],
	getTextGlyphPaths?: TextGlyphPathsResolver,
	filterRenderer?: FilterCapabilityLookup,
	matrix?: ElementTransform,
	visited?: ReadonlySet<string>,
): void {
	if (visited?.has(group.id)) return;
	const nextVisited = new Set(visited);
	nextVisited.add(group.id);

	for (const childId of group.childIds) {
		if (childId === group.clipPathId) continue;

		const child = elementsMap.get(childId);
		if (!child || child.visible === false) continue;

		const childSegments = collectSingleChildSegments(
			child,
			elementsMap,
			compoundPathCache,
			getTextGlyphPaths,
			filterRenderer,
			matrix,
			nextVisited,
		);
		if (childSegments.length > 0) {
			for (const seg of childSegments) result.push(seg);
		}
	}
}

function collectSingleChildSegments(
	child: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	getTextGlyphPaths?: TextGlyphPathsResolver,
	filterRenderer?: FilterCapabilityLookup,
	matrix?: ElementTransform,
	visited?: ReadonlySet<string>,
): CubicBezierSegment[] {
	const out: CubicBezierSegment[] = [];

	if (isPath(child)) {
		const ownPreFilters = filterRenderer
			? geometryFilters(child, filterRenderer)
			: [];
		const localSegments =
			filterRenderer && ownPreFilters.length > 0
				? resolveElementGeometry(child.segments, ownPreFilters, filterRenderer)
				: applyCornerRadius(child.segments);
		const worldPath = toWorldPath(child, matrix, localSegments);
		if (worldPath.segments.length > 0) {
			appendNormalized(worldPath.segments, out);
		}
		return out;
	}

	if (isCompoundPath(child)) {
		if (child.sources.length === 0) return out;
		const rawSegments = filterRenderer
			? compoundPathCache.resolveDrawn(
					child,
					(id) => elementsMap.get(id),
					filterRenderer,
				)
			: bakeCompoundPathSegments(
					child,
					(id) => elementsMap.get(id),
					(path) => toWorldPath(path),
				);
		if (rawSegments.length === 0) return out;
		const ownPreFilters = filterRenderer
			? geometryFilters(child, filterRenderer)
			: [];
		const localSegments =
			filterRenderer && ownPreFilters.length > 0
				? resolveElementGeometry(rawSegments, ownPreFilters, filterRenderer)
				: applyCornerRadius(rawSegments);
		const placed = toWorldPath(
			{
				type: "path",
				id: child.id,
				opacity: child.opacity,
				blendMode: child.blendMode,
				segments: localSegments,
				transform: child.transform,
			},
			matrix,
		);
		if (placed.segments.length > 0) {
			appendNormalized(placed.segments, out);
		}
		return out;
	}

	if (isText(child)) {
		const glyphPaths = getTextGlyphPaths?.(child);
		if (!glyphPaths || glyphPaths.length === 0) return out;

		const worldTransform = placeElement(matrix ?? null, child);
		const isIdentity = isIdentityTransform(worldTransform);
		const ownPreFilters = filterRenderer
			? geometryFilters(child, filterRenderer)
			: [];

		if (filterRenderer && ownPreFilters.length > 0) {
			const normalizedLocal: CubicBezierSegment[] = [];
			for (const glyph of glyphPaths) {
				if (glyph.segments.length === 0) continue;
				appendNormalized(glyph.segments, normalizedLocal);
			}
			const deformed = resolveElementGeometry(
				normalizedLocal,
				ownPreFilters,
				filterRenderer,
			);
			if (deformed.length === 0) return out;
			const placed = isIdentity
				? deformed
				: reconstructSegmentsFromWorld(
						transformSegmentsToWorld(deformed, worldTransform),
						deformed,
					);
			appendNormalized(placed, out);
			return out;
		}

		for (const glyph of glyphPaths) {
			if (glyph.segments.length === 0) continue;
			const segments = isIdentity
				? glyph.segments
				: reconstructSegmentsFromWorld(
						transformSegmentsToWorld(glyph.segments, worldTransform),
						glyph.segments,
					);
			appendNormalized(segments, out);
		}
		return out;
	}

	if (isGroup(child)) {
		if (visited?.has(child.id)) return out;
		const childrenMatrix = placeElement(matrix ?? null, child);
		const childMatrix = isIdentityTransform(childrenMatrix)
			? undefined
			: childrenMatrix;
		const clipPath =
			child.clipPathId == null ? undefined : elementsMap.get(child.clipPathId);
		if (clipPath && (isPath(clipPath) || isCompoundPath(clipPath))) {
			return collectSingleChildSegments(
				clipPath,
				elementsMap,
				compoundPathCache,
				getTextGlyphPaths,
				filterRenderer,
				childMatrix,
				visited,
			);
		}

		if (filterRenderer && hasGroupPathUnion(child)) {
			const resolved = resolveGroupPathUnion(
				child,
				elementsMap,
				compoundPathCache,
				filterRenderer,
				getTextGlyphPaths,
			);
			if (!resolved || resolved.segments.length === 0) return out;
			const localSegments =
				resolved.afterPreFilters.length > 0
					? applyPreFilters(
							resolved.segments,
							resolved.afterPreFilters,
							filterRenderer,
						)
					: resolved.segments;
			const placed = toWorldPath(
				{
					type: "path",
					id: child.id,
					opacity: child.opacity,
					blendMode: child.blendMode,
					segments: localSegments,
					transform: createIdentityTransform(),
				},
				childMatrix,
			);
			if (placed.segments.length > 0) {
				appendNormalized(placed.segments, out);
			}
			return out;
		}

		const ownPreFilters = filterRenderer
			? geometryFilters(child, filterRenderer)
			: [];
		if (filterRenderer && ownPreFilters.length > 0) {
			const localResult: CubicBezierSegment[] = [];
			collectRecursive(
				child,
				elementsMap,
				compoundPathCache,
				localResult,
				getTextGlyphPaths,
				filterRenderer,
				undefined,
				visited,
			);
			if (localResult.length === 0) return out;
			const deformed = applyPreFilters(
				localResult,
				ownPreFilters,
				filterRenderer,
			);
			const placed = toWorldPath(
				{
					type: "path",
					id: child.id,
					opacity: child.opacity,
					blendMode: child.blendMode,
					segments: deformed,
					transform: createIdentityTransform(),
				},
				childMatrix,
			);
			if (placed.segments.length > 0) {
				appendNormalized(placed.segments, out);
			}
			return out;
		}

		collectRecursive(
			child,
			elementsMap,
			compoundPathCache,
			out,
			getTextGlyphPaths,
			filterRenderer,
			childMatrix,
			visited,
		);
	}

	return out;
}

function resolveDonorPaintAppearances(
	donor: AnyArtObject | undefined,
	mode: PathUnionMode,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	visited?: ReadonlySet<string>,
): Array<FillAppearance | StrokeAppearance> {
	if (!donor) return [];
	if (visited?.has(donor.id)) return [];

	const ownPaint = localAppearances(donor.filters).filter(
		(f): f is FillAppearance | StrokeAppearance =>
			(f.processor === "fill" || f.processor === "stroke") &&
			isFilterEnabled(f),
	);
	if (ownPaint.length > 0) return ownPaint;

	if (isText(donor)) {
		const fill =
			donor.content.paragraphs[0]?.runs[0]?.style.fill ??
			donor.defaultStyle.fill;
		if (!fill) return [];
		return [
			{
				uid: `${donor.id}:text-fill`,
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { fill } },
			},
		];
	}

	if (isGroup(donor)) {
		const nextVisited = new Set(visited);
		nextVisited.add(donor.id);
		const children = donor.childIds
			.filter((id) => id !== donor.clipPathId)
			.map((id) => elementsMap.get(id))
			.filter(
				(el): el is AnyArtObject =>
					el !== undefined &&
					el.visible !== false &&
					isGroupVectorContributor(el, elementsMap),
			);
		const innerDonor = mode === "difference" ? children[0] : children.at(-1);
		return resolveDonorPaintAppearances(
			innerDonor,
			mode,
			elementsMap,
			nextVisited,
		);
	}

	return [];
}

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

function buildChildFingerprints(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	getTextGlyphPaths: TextGlyphPathsResolver | undefined,
	stampSegments: (segments: readonly CubicBezierSegment[]) => number,
	visited?: ReadonlySet<string>,
): unknown[] {
	if (visited?.has(group.id)) return [];
	const nextVisited = new Set(visited);
	nextVisited.add(group.id);

	return group.childIds.map((childId) => {
		const child = elementsMap.get(childId);
		if (!child) return { id: childId, missing: true };

		if (isPath(child)) {
			return {
				id: child.id,
				type: "path",
				visible: child.visible,
				filters: child.filters,
				segments: child.segments,
				transform: getTransform(child),
			};
		}

		if (isCompoundPath(child)) {
			const { pathMap } = collectCompoundSources(
				child,
				(id) => elementsMap.get(id),
				(path) => path,
			);
			return {
				id: child.id,
				type: "compound-path",
				visible: child.visible,
				filters: child.filters,
				sources: createCompoundPathFingerprint(child, pathMap),
				transform: getTransform(child),
			};
		}

		if (isText(child)) {
			if (child.visible === false) {
				return { id: child.id, type: "text", visible: false };
			}
			const glyphPaths = getTextGlyphPaths?.(child) ?? null;
			return {
				id: child.id,
				type: "text",
				visible: child.visible,
				filters: child.filters,
				transform: getTransform(child),
				glyphs: glyphPaths
					? glyphPaths.map((g) => [
							stampSegments(g.segments),
							g.segments.length,
						])
					: null,
			};
		}

		if (isGroup(child)) {
			return {
				id: child.id,
				type: "group",
				visible: child.visible,
				clipPathId: child.clipPathId,
				filters: child.filters,
				transform: getTransform(child),
				children: buildChildFingerprints(
					child,
					elementsMap,
					getTextGlyphPaths,
					stampSegments,
					nextVisited,
				),
			};
		}

		return { id: child.id, type: child.type, skipped: true };
	});
}

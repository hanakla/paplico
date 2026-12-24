import {
	type AnyArtObject,
	type BoundingBox,
	type CubicBezierSegment,
	type ElementTransform,
	type Filter,
	getContainerChildIds,
	isCompoundPath,
	isFilterEnabled,
	isGroup,
	isIdentityTransform,
} from "../../schema";
import {
	calculateLocalElementBounds,
	calculatePlacedBounds,
	type LocalBoundsCache,
} from "../../utils/geometry/elementBounds";
import {
	brandWorldBBox,
	expandBounds,
	type WorldBBox,
} from "../../utils/geometry/primitives/box";
import {
	applyTransformToPoint,
	placeElement,
} from "../../utils/geometry/space/coordinates";
import { localAppearances } from "../appearancePresets";
import { createIdentityTransform } from "../factory";
import { CompoundPathCache } from "./CompoundPathCache";
import {
	type FilterCapabilityLookup,
	sumExpansionMargins,
} from "./filterCapabilities";
import {
	filterGroupPassThroughChildren,
	groupContainsText,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
	resolveGroupPathUnion,
} from "./groupGeometry";
import { resolveImageGeometry } from "./imageGeometry";
import {
	bakeDrawnCompoundPathSegments,
	geometryFilters,
	resolveCompoundDrawnShape,
	resolvePathGeometryVariants,
	subtreeHasPreFilter,
	withInheritedPreFilters,
} from "./preFilters";

const boundsCompoundPathCache = new CompoundPathCache();

/**
 * Collect filter plans and backdrop entries for all elements in a layer.
 * Recursion into groups mirrors the original collectFilteredElements logic.
 * Pure function — no GPU operations.
 */
/** Cached pre-filter-deformed local bounds. Keyed by element object identity — document
 *  mutations produce new element objects, so entries self-invalidate and the
 *  WeakMap never outlives the element. */
const preFilteredLocalBoundsCache = new WeakMap<AnyArtObject, BoundingBox>();

/** The same bounds for elements built from other objects, valid while every
 *  object in `parts` is still the current one. */
const containerBoundsCache = new WeakMap<
	AnyArtObject,
	{ readonly bounds: BoundingBox; readonly parts: readonly AnyArtObject[] }
>();

/**
 * Element bounds for filter planning. Pre-filters (3d-rotate, zigzag, …)
 * deform the geometry at render time, so plan bounds — which size the
 * offscreen texture for any post-filter chain — must come from the deformed
 * segments, or the deformed render clips at the flat outline's bbox.
 * For groups, group-level pre-filters propagate to every child at render
 * time, so the deformed bounds are the union of each child's deformed bounds
 * with the group's pre-filters appended (matching the renderers' child-first
 * merge order).
 */
export function calculatePreFilteredElementBounds(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: FilterCapabilityLookup,
	localBoundsCache?: LocalBoundsCache,
): WorldBBox {
	return planBoundsOf(element, elementsMap, filterRenderer, localBoundsCache);
}

/**
 * World-space bounds a filter plan is sized from: the pre-filter-deformed
 * local bounds carried through the element's placement under its enclosing
 * containers. That is the single application the GPU transform buffer
 * performs, so the plan lands where the element is drawn even under a
 * rotated or scaled group.
 */
export function planBoundsOf(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: FilterCapabilityLookup | null,
	localBoundsCache?: LocalBoundsCache,
	/** The chain the enclosing containers place the element under, or null at top
	 *  level. */
	parentMatrix: ElementTransform | null = null,
	/** Pre-filter answers shared by one walk over `elementsMap` — see
	 *  subtreeHasPreFilter. */
	preFilterAnswers?: Map<AnyArtObject, boolean>,
): WorldBBox {
	const placement = placeElement(parentMatrix, element);
	// A repeat bakes its own transform into its instances, so its extent is
	// not its local box placed.
	if (element.type === "repeat") {
		return calculatePlacedBounds(
			element,
			placement,
			elementsMap,
			localBoundsCache,
		);
	}
	return transformDeformedLocalBounds(
		calculatePreFilteredLocalBounds(
			element,
			elementsMap,
			filterRenderer,
			localBoundsCache,
			preFilterAnswers,
		),
		placement,
	);
}

/** Pre-filter-deformed bounds in the element's own local space. */

function calculatePreFilteredLocalBounds(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: FilterCapabilityLookup | null,
	localBoundsCache?: LocalBoundsCache,
	preFilterAnswers?: Map<AnyArtObject, boolean>,
): BoundingBox {
	const flat = calculateLocalElementBounds(
		element,
		elementsMap,
		localBoundsCache,
	);
	if (!filterRenderer) return flat;

	if (isGroup(element)) {
		if (
			!subtreeHasPreFilter(
				element,
				elementsMap,
				filterRenderer,
				preFilterAnswers,
			)
		) {
			return flat;
		}
		const parts = collectDescendants(element, elementsMap);
		const cached = containerBoundsCache.get(element);
		if (cached && haveSameItems(cached.parts, parts)) return cached.bounds;

		if (
			hasGroupPathUnion(element) &&
			!groupContainsText(element, elementsMap)
		) {
			const resolved = resolveGroupPathUnion(
				element,
				elementsMap,
				boundsCompoundPathCache,
				filterRenderer,
			);
			const nonEmptyBoxes: BoundingBox[] = [];
			if (resolved && resolved.segments.length > 0) {
				const syntheticPath = {
					type: "path" as const,
					id: element.id,
					opacity: element.opacity,
					blendMode: element.blendMode,
					segments: resolved.segments,
					filters: [...resolved.afterPreFilters, ...resolved.paintAppearances],
					transform: createIdentityTransform(),
				};
				const variants = resolvePathGeometryVariants(
					syntheticPath,
					filterRenderer,
				) ?? [resolved.segments];
				for (const segments of variants) {
					nonEmptyBoxes.push(
						calculateLocalElementBounds(
							{ ...syntheticPath, segments },
							elementsMap,
						),
					);
				}
			}
			const passThroughPreFilters = groupPassThroughPreFilters(
				element,
				undefined,
				filterRenderer,
			);
			const childCandidates = element.childIds
				.filter((id) => id !== element.clipPathId)
				.map((id) => elementsMap.get(id))
				.filter((c): c is AnyArtObject => c !== undefined);
			for (const child of filterGroupPassThroughChildren(
				element,
				childCandidates,
				elementsMap,
			)) {
				nonEmptyBoxes.push(
					planBoundsOf(
						withInheritedPreFilters(child, passThroughPreFilters),
						elementsMap,
						filterRenderer,
						localBoundsCache,
						null,
						preFilterAnswers,
					),
				);
			}
			const deformed =
				nonEmptyBoxes.length > 0 ? nonEmptyBoxes.reduce(unionBoxes) : flat;
			containerBoundsCache.set(element, { bounds: deformed, parts });
			return deformed;
		}

		const groupPreFilters = geometryFilters(element, filterRenderer);
		// Children live in group-local space (own transforms applied, the
		// group's own transform not yet), so union the deformed bounds there.
		let deformed: BoundingBox = flat;
		for (const id of element.childIds) {
			const child = elementsMap.get(id);
			if (!child) continue;
			deformed = unionBoxes(
				deformed,
				planBoundsOf(
					withInheritedPreFilters(child, groupPreFilters),
					elementsMap,
					filterRenderer,
					localBoundsCache,
					null,
					preFilterAnswers,
				),
			);
		}
		containerBoundsCache.set(element, { bounds: deformed, parts });
		return deformed;
	}

	if (isCompoundPath(element)) {
		if (
			!subtreeHasPreFilter(
				element,
				elementsMap,
				filterRenderer,
				preFilterAnswers,
			)
		) {
			return flat;
		}
		const parts = collectDescendants(element, elementsMap);
		const cached = containerBoundsCache.get(element);
		if (cached && haveSameItems(cached.parts, parts)) return cached.bounds;

		const { path, geometries } = resolveCompoundDrawnShape(
			element,
			bakeDrawnCompoundPathSegments(
				element,
				(id) => elementsMap.get(id),
				filterRenderer,
			),
			filterRenderer,
			false,
		);
		let deformed: BoundingBox = flat;
		for (const segments of geometries) {
			deformed = unionBoxes(
				deformed,
				calculateLocalElementBounds({ ...path, segments }, elementsMap),
			);
		}
		containerBoundsCache.set(element, { bounds: deformed, parts });
		return deformed;
	}

	// The outlines of the glyphs are not at hand here, so their filters tell how far
	// they can go.
	if (element.type === "text") {
		return expandByGeometryFilters(flat, element, filterRenderer);
	}
	if (element.type !== "path" && element.type !== "image") {
		return flat;
	}
	const cached = preFilteredLocalBoundsCache.get(element);
	if (cached) return cached;

	let deformed: BoundingBox;
	if (element.type === "path") {
		const variants = resolvePathGeometryVariants(element, filterRenderer);
		if (!variants) return flat;
		// Appearance-level pre sub-filters deform per appearance on top of the
		// element-level pre-filters, so union every variant's local extent.
		deformed = flat;
		for (const segments of variants) {
			deformed = unionBoxes(
				deformed,
				calculateLocalElementBounds({ ...element, segments }, elementsMap),
			);
		}
	} else {
		const geometry = resolveImageGeometry(element, filterRenderer);
		if (geometry.deformed === geometry.quad) return flat;
		deformed = unionBoxes(flat, segmentControlBounds(geometry.deformed));
	}
	// The union with the flat bounds keeps strokes and effects anchored to the
	// original outline inside the plan bounds.
	preFilteredLocalBoundsCache.set(element, deformed);
	return deformed;
}

function expandByGeometryFilters(
	bounds: BoundingBox,
	{ filters }: AnyArtObject,
	filterRenderer: FilterCapabilityLookup,
): BoundingBox {
	const appearances = localAppearances(filters).filter(isFilterEnabled);
	const sumMargins = (chain: readonly Filter[]) =>
		sumExpansionMargins(chain, "geometry", filterRenderer, bounds);
	const margin =
		sumMargins(appearances) +
		Math.max(
			0,
			...appearances.map(({ subFilters = [] }) => sumMargins(subFilters)),
		);
	return margin > 0 ? expandBounds(bounds, margin) : bounds;
}

/** Every object `element` is built from, at any depth. */
function collectDescendants(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): readonly AnyArtObject[] {
	const found = new Set<AnyArtObject>();
	const collect = (parent: AnyArtObject): void => {
		for (const id of getContainerChildIds(parent) ?? []) {
			const child = elementsMap.get(id);
			if (!child || found.has(child)) continue;
			found.add(child);
			collect(child);
		}
	};
	collect(element);
	return [...found];
}

function haveSameItems<T>(a: readonly T[], b: readonly T[]): boolean {
	return a.length === b.length && a.every((item, index) => item === b[index]);
}

function unionBoxes(a: BoundingBox, b: BoundingBox): BoundingBox {
	const minX = Math.min(a.minX, b.minX);
	const minY = Math.min(a.minY, b.minY);
	const maxX = Math.max(a.maxX, b.maxX);
	const maxY = Math.max(a.maxY, b.maxY);
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Apply an element's transform to deformed local bounds, so the deformed
 *  extent lands where the renderer actually draws it. */
function transformDeformedLocalBounds(
	bounds: { minX: number; minY: number; maxX: number; maxY: number },
	t: ElementTransform,
): WorldBBox {
	if (isIdentityTransform(t)) {
		return brandWorldBBox({
			...bounds,
			width: bounds.maxX - bounds.minX,
			height: bounds.maxY - bounds.minY,
		});
	}
	const corners = [
		[bounds.minX, bounds.minY],
		[bounds.maxX, bounds.minY],
		[bounds.maxX, bounds.maxY],
		[bounds.minX, bounds.maxY],
	] as const;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const [px, py] of corners) {
		const p = applyTransformToPoint(px, py, t);
		minX = Math.min(minX, p.x);
		minY = Math.min(minY, p.y);
		maxX = Math.max(maxX, p.x);
		maxY = Math.max(maxY, p.y);
	}
	return brandWorldBBox({
		minX,
		minY,
		maxX,
		maxY,
		width: maxX - minX,
		height: maxY - minY,
	});
}

/** Local extent of deformed image segments, control points included —
 *  mirroring drawImage, which draws the image rect as a 4-sided
 *  quad path. */
function segmentControlBounds(segments: CubicBezierSegment[]): BoundingBox {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	const include = (x: number, y: number) => {
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	};
	let prevEnd: CubicBezierSegment["end"] | undefined;
	for (const segment of segments) {
		const start = segment.start ?? prevEnd;
		if (start) {
			include(start.x, start.y);
			include(start.x + segment.cp1.x, start.y + segment.cp1.y);
		}
		include(segment.end.x, segment.end.y);
		include(segment.end.x + segment.cp2.x, segment.end.y + segment.cp2.y);
		prevEnd = segment.end;
	}
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

import {
	type AnyArtObject,
	type CompoundPath,
	type CubicBezierSegment,
	type ElementTransform,
	type Filter,
	isCompoundPath,
	isFilterEnabled,
	isGroup,
	type Path,
	type PathGeometry,
} from "../../schema";
import { bakeCompoundPathSegments } from "../../utils/geometry/generate/compoundBake";
import { applyCornerRadius } from "../../utils/geometry/generate/cornerRadius";
import { hashSegmentsWithMetadata } from "../../utils/geometry/measure/segmentHash";
import { scaledDistanceRange } from "../../utils/geometry/primitives/strokeRange";
import { toWorldPath } from "../../utils/geometry/space/worldSegments";
import { deepClone } from "../../utils/lang";
import { localAppearances } from "../appearancePresets";
import { createCompoundPathRenderPath } from "./compoundPath";
import type {
	FilterCapabilities,
	FilterCapabilityLookup,
} from "./filterCapabilities";
import {
	type AppearanceGeometry,
	isGeometryFilter,
} from "./filterCapabilities";

/**
 * Every pre-rasterization step an element's geometry goes through, in order:
 * corner radius is realized into fillet geometry, then the element's geometry
 * filters deform the result.
 *
 * This is the single definition of that pipeline. The flat render and the 3D
 * solid outline both resolve geometry here, so they cannot disagree on what an
 * element's shape is.
 */
export function resolveElementGeometry(
	segments: CubicBezierSegment[],
	filters: Filter[] | undefined,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[] {
	return applyPreFilters(applyCornerRadius(segments), filters, filterRenderer);
}

/**
 * A compound path source as it takes part in the boolean operation: the
 * outline it is drawn with, in world space.
 */
function toCompoundSourceWorldPath(
	path: Path,
	filterRenderer: FilterCapabilityLookup,
	ancestorTransform?: ElementTransform,
): Path {
	return toWorldPath(
		path,
		ancestorTransform,
		resolveElementGeometry(
			path.segments,
			geometryFilters(path, filterRenderer),
			filterRenderer,
		),
	);
}

function toNestedCompoundSourceWorldPath(
	compound: CompoundPath,
	segments: CubicBezierSegment[],
	filterRenderer: FilterCapabilityLookup,
	ancestorTransform?: ElementTransform,
): Path {
	return toWorldPath(
		{
			type: "path",
			id: compound.id,
			opacity: compound.opacity,
			blendMode: compound.blendMode,
			visible: compound.visible,
			filters: compound.filters,
			segments,
			transform: compound.transform,
		},
		ancestorTransform,
		resolveElementGeometry(
			segments,
			geometryFilters(compound, filterRenderer),
			filterRenderer,
		),
	);
}

export function bakeDrawnCompoundPathSegments(
	compound: CompoundPath,
	resolveElement: (id: string) => AnyArtObject | undefined,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[] {
	return bakeCompoundPathSegments(
		compound,
		resolveElement,
		(path) => toCompoundSourceWorldPath(path, filterRenderer),
		(nested, segments) =>
			toNestedCompoundSourceWorldPath(nested, segments, filterRenderer),
	);
}

/** The enabled geometry filters among an element's own concrete filters. */
export function geometryFilters(
	element: Pick<AnyArtObject, "filters">,
	filterRenderer: FilterCapabilityLookup,
): Filter[] {
	return localAppearances(element.filters).filter((f) =>
		isGeometryFilter(f, filterRenderer),
	);
}

/**
 * The geometry filters a group hands down to its children: its own first,
 * then the ones it inherited, so nested groups deform innermost first.
 * Undefined when there is nothing to hand down.
 */
export function childPreFilters(
	group: Pick<AnyArtObject, "filters">,
	inheritedPreFilters: readonly Filter[] | undefined,
	filterRenderer: FilterCapabilityLookup,
): Filter[] | undefined {
	const own = geometryFilters(group, filterRenderer);
	if (own.length === 0) {
		return inheritedPreFilters?.length ? [...inheritedPreFilters] : undefined;
	}
	return [...own, ...(inheritedPreFilters ?? [])];
}

/**
 * `element` with the geometry filters inherited from its ancestor groups
 * appended to its own, the way the renderer sees it. Same reference when
 * there is nothing to inherit.
 */
export function withInheritedPreFilters<T extends AnyArtObject>(
	element: T,
	inheritedPreFilters: readonly Filter[] | undefined,
): T {
	if (!inheritedPreFilters?.length) return element;
	return {
		...element,
		filters: [...localAppearances(element.filters), ...inheritedPreFilters],
	};
}

/**
 * Every outline one path is drawn with: the element geometry, plus one
 * further deformation per fill/stroke appearance carrying geometry
 * sub-filters. Bounds and hit testing read this list so they cover exactly
 * the shapes the renderer draws. Null when no geometry filter deforms the
 * path, so callers keep using the stored segments.
 */
export function resolvePathGeometryVariants(
	path: Path,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[][] | null {
	const own = geometryFilters(path, filterRenderer);
	const subFilters = collectAppearancePreSubFilters(path, filterRenderer);
	if (own.length === 0 && subFilters.length === 0) return null;
	const segments = resolveElementGeometry(path.segments, own, filterRenderer);
	return [
		segments,
		...subFilters.map((subs) =>
			applyPreFilters(segments, subs, filterRenderer),
		),
	];
}

/**
 * A compound path as it is drawn, in its local space: `segments` (its boolean
 * result) carrying the compound's fill and stroke, plus every outline those
 * are drawn with once geometry filters deform the result. A clip path is
 * drawn as a flat mask, so it gets no geometry filters.
 */
export function resolveCompoundDrawnShape(
	compound: CompoundPath,
	segments: CubicBezierSegment[],
	filterRenderer: FilterCapabilityLookup,
	isClipPath: boolean,
): { path: Path; geometries: CubicBezierSegment[][] } {
	const path = createCompoundPathRenderPath(
		compound,
		segments,
		isClipPath ? [] : geometryFilters(compound, filterRenderer),
	);
	return {
		path,
		geometries: resolvePathGeometryVariants(path, filterRenderer) ?? [segments],
	};
}

/**
 * True when the element, any group descendant or any compound path source
 * carries an enabled geometry filter, including appearance sub-filters — the
 * gate for deformed-bounds and deformed-hit-test work.
 *
 * `knownAnswers` holds the answers already found for elements of
 * `elementsMap`, so a walk that asks about every container visits each
 * element once. An answer covers the descendants as they are now: pass a map
 * that lives no longer than one walk over an unchanged `elementsMap`.
 */
export function subtreeHasPreFilter(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: FilterCapabilityLookup,
	knownAnswers?: Map<AnyArtObject, boolean>,
): boolean {
	const known = knownAnswers?.get(element);
	if (known !== undefined) return known;

	const answer =
		geometryFilters(element, filterRenderer).length > 0 ||
		collectAppearancePreSubFilters(element, filterRenderer).length > 0 ||
		containedElementIds(element).some((id) => {
			const child = elementsMap.get(id);
			return child
				? subtreeHasPreFilter(child, elementsMap, filterRenderer, knownAnswers)
				: false;
		});
	knownAnswers?.set(element, answer);
	return answer;
}

/** Enabled geometry sub-filters of each enabled fill/stroke appearance —
 *  `resolveAppearancePasses` deforms the geometry of each appearance with them. */
function collectAppearancePreSubFilters(
	element: AnyArtObject,
	filterRenderer: FilterCapabilityLookup,
): Filter[][] {
	const result: Filter[][] = [];
	for (const filter of localAppearances(element.filters)) {
		if (!isFilterEnabled(filter)) continue;
		if (filter.processor !== "fill" && filter.processor !== "stroke") continue;
		const subs = (filter.subFilters ?? []).filter((sf) =>
			isGeometryFilter(sf, filterRenderer),
		);
		if (subs.length > 0) result.push(subs);
	}
	return result;
}

/**
 * `resolveElementGeometry` for the appearances drawing one path: the same
 * pipeline, resolved once and shared until a filter draws differently per
 * appearance (`preProcessAppearance`), which may hand each appearance several
 * geometries — copies with their own stroke width or pattern transform —
 * that every later filter then runs on. Returns one list per appearance.
 */
export function resolveAppearanceGeometries(
	appearances: readonly NonNullable<AppearanceGeometry["appearance"]>[],
	path: PathGeometry,
	filters: Filter[] | undefined,
	filterRenderer: FilterCapabilityLookup,
): AppearanceGeometry[][] {
	const preFilters = (filters ?? []).filter((f) =>
		isGeometryFilter(f, filterRenderer),
	);
	// Untouched input stays shared by reference; only a deforming chain
	// works on a copy.
	const flat = applyCornerRadius(path.segments);
	const start: PathGeometry = {
		...path,
		segments: preFilters.length === 0 ? flat : deepClone(flat),
	};
	let geometries: AppearanceGeometry[][] = appearances.map((appearance) => [
		{ appearance, path: start },
	]);
	for (const filter of preFilters) {
		const handler = filterRenderer.getHandler(filter.processor)!;
		const plainFilter = deepClone(filter);
		if (handler.preProcessAppearance) {
			geometries = geometries.map((own) =>
				own.flatMap((geometry) =>
					runPreFilter(filterRenderer, handler, geometry, plainFilter),
				),
			);
			continue;
		}
		// Appearances still sharing one segment list share its deformation.
		const deformed = new Map<CubicBezierSegment[], AppearanceGeometry[]>();
		geometries = geometries.map((own) =>
			own.flatMap((geometry) => {
				let result = deformed.get(geometry.path.segments);
				if (!result) {
					result = runPreFilter(filterRenderer, handler, geometry, plainFilter);
					deformed.set(geometry.path.segments, result);
				}
				// A plain deformation leaves the paint alone, so the requesting
				// geometry keeps its own appearance and pattern transform.
				return result.map((g) => ({
					...g,
					appearance: geometry.appearance,
					patternTransform: geometry.patternTransform,
				}));
			}),
		);
	}
	return geometries;
}

export function applyPreFilters(
	segments: CubicBezierSegment[],
	filters: Filter[] | undefined,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[] {
	if (!filters || filters.length === 0) return segments;
	const geometries = applyPreFiltersToGeometry(
		{ path: { segments } },
		filters,
		filterRenderer,
	);
	return geometries.length === 1
		? geometries[0].path.segments
		: geometries.flatMap((geometry) => geometry.path.segments);
}

/**
 * Run the geometry filters among `filters` over one geometry, keeping its
 * appearance so a filter can split it or rewrite the paint. Used for the
 * sub-filters an appearance carries below itself.
 */
export function applyPreFiltersToGeometry(
	geometry: AppearanceGeometry,
	filters: readonly Filter[],
	filterRenderer: FilterCapabilityLookup,
): AppearanceGeometry[] {
	const preFilters = filters.filter((f) => isGeometryFilter(f, filterRenderer));
	if (preFilters.length === 0) return [geometry];
	let geometries: AppearanceGeometry[] = [
		{
			...geometry,
			path: { ...geometry.path, segments: deepClone(geometry.path.segments) },
		},
	];
	for (const filter of preFilters) {
		const handler = filterRenderer.getHandler(filter.processor)!;
		const plainFilter = deepClone(filter);
		geometries = geometries.flatMap((g) =>
			runPreFilter(filterRenderer, handler, g, plainFilter),
		);
	}
	return geometries;
}

/** One geometry filter over one geometry, through whichever hook it has. */
function runPreFilter(
	{ geometryResults }: FilterCapabilityLookup,
	handler: FilterCapabilities,
	geometry: AppearanceGeometry,
	plainFilter: Filter,
): AppearanceGeometry[] {
	const { path, appearance, patternTransform } = geometry;
	const { segments, ...band } = path;
	const { preProcess } = handler;
	const compute = (): AppearanceGeometry[] =>
		handler.preProcessAppearance
			? handler.preProcessAppearance(geometry, plainFilter)
			: [
					{
						path: { segments: preProcess?.(segments, plainFilter) ?? segments },
					},
				];
	// A blend runs one filter over the segments of each instance in turn, so the
	// segments are part of the key. A filter that gets no appearance gives bounds
	// and drawing the same result.
	const appearanceUid = handler.preProcessAppearance
		? (appearance?.uid ?? "")
		: "";
	const results = geometryResults
		? geometryResults.getOrCompute(
				`${plainFilter.uid}:${appearanceUid}:${hashSegmentsWithMetadata(segments)}:${segments.length}`,
				JSON.stringify([
					plainFilter.processor,
					plainFilter.paramData,
					handler.preProcessAppearance && [appearance, band, patternTransform],
				]),
				compute,
			)
		: compute();
	if (handler.preProcessAppearance) return results;
	// A plain deformation moves the segments; the band's profile stays with
	// the shape it was drawn along, and so does its span on the stroke.
	return results.map(({ path: { segments: deformed } }) => ({
		...geometry,
		path: {
			...path,
			segments: deformed,
			...scaledDistanceRange(path, deformed),
		},
	}));
}

/** Ids of the group children or compound path sources of `element`. */
function containedElementIds(element: AnyArtObject): string[] {
	if (isGroup(element)) return element.childIds;
	if (isCompoundPath(element)) {
		return element.sources.map((source) => source.id);
	}
	return [];
}

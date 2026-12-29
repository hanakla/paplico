import polygonClipping, {
	type MultiPolygon,
	type Polygon,
	type Ring,
} from "polygon-clipping";
import {
	readStoredBrushSize,
	readStoredBrushStroking,
} from "../../brush/access";
import { localAppearances } from "../../document/appearancePresets";
import type { CompoundPathCache } from "../../document/elementGeometry/CompoundPathCache";
import {
	type FilterCapabilities,
	type FilterCapabilityLookup,
	isGeometryFilter,
} from "../../document/elementGeometry/filterCapabilities";
import {
	collectGroupSegments,
	hasGroupPathUnion,
	resolveGroupPathUnion,
} from "../../document/elementGeometry/groupGeometry";
import {
	buildImageRoundedOutline,
	hasImageCornerRadius,
} from "../../document/elementGeometry/imageGeometry";
import {
	applyPreFilters,
	geometryFilters,
	resolveElementGeometry,
} from "../../document/elementGeometry/preFilters";
import { buildTextGeometry } from "../../document/elementGeometry/textGeometry";
import { createIdentityTransform } from "../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type Color,
	type CubicBezierSegment,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	type FilterEntry,
	type Group,
	getTransform,
	hasGroupAppearances,
	type ImageObject,
	isFilterEnabled,
	isPath,
	type Path,
	type PathSegment,
	type Solid3DBaseParams,
	type StrokeAppearance,
	type TextElement,
} from "../../schema";
import { flattenBezierPath } from "../../utils/geometry/generate/bezierFlatten";
import {
	computeBlendIntermediates,
	type FilterInterpolator,
	resolveBlendSourcePath,
	resolveBlendSpinePath,
} from "../../utils/geometry/generate/blendInterpolation";
import { applyCornerRadius } from "../../utils/geometry/generate/cornerRadius";
import { generateRectangleSegments } from "../../utils/geometry/generate/shapeSegments";
import { splitIntoSubPaths } from "../../utils/geometry/primitives/segment";
import { groupRingsByContainment } from "../../utils/geometry/query/ringContainment";
import { toWorldPathWithGradients } from "../../utils/geometry/reshape/resize";
import { appendSubpath } from "../../utils/geometry/reshape/segment";
import {
	composeAncestorMatrix,
	placeElement,
} from "../../utils/geometry/space/coordinates";
import {
	reconstructSegmentsFromWorld,
	toWorldPath,
	transformSegmentsToWorld,
	translateSegments,
} from "../../utils/geometry/space/worldSegments";
import { neverReached } from "../../utils/lang";

/** The outline of a solid, in the space that its mesh lies in. */
export interface SolidOutline {
	segments: CubicBezierSegment[];
	/** Flat geometry without the stroke sweep, for the picture of the surface. */
	flatSegments: CubicBezierSegment[];
	/** Whether the segments are in world space instead of that of the element. */
	worldSpace: boolean;
}

/** Glyph outlines of a text element, as the text path cache holds them. */
export interface SolidTextOutline {
	readonly paths: Path[];
	readonly localBounds: BoundingBox;
}

/** Looks up the filters, whose parameters the steps of a blend mix. */
interface SolidFilterLookup extends FilterCapabilityLookup {
	getHandler(
		processor: string,
	):
		| (FilterCapabilities & { readonly onInterpolate?: FilterInterpolator })
		| undefined;
}

/** Outlines of the texts by id, and the ids that were asked for in vain. */
interface TextOutlines {
	readonly resolved: ReadonlyMap<string, SolidTextOutline>;
	readonly pendingIds: Set<string>;
}

/**
 * Build the outline that `element` becomes a solid from, or null when there is
 * nothing to make a solid of. A text that `textOutlines` lacks adds nothing, and
 * its id is returned as pending. Pass the cached outline objects themselves:
 * their identity is what keeps the stroke sweep of an unchanged text from
 * running again.
 */
export function buildSolidOutline(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	parentGroupMap: ReadonlyMap<string, string>,
	compoundPathCache: CompoundPathCache,
	textOutlines: ReadonlyMap<string, SolidTextOutline>,
	filterLookup: FilterCapabilityLookup,
): { outline: SolidOutline | null; pendingTextIds: ReadonlySet<string> } {
	const texts = { resolved: textOutlines, pendingIds: new Set<string>() };
	const outline = buildElementOutline(
		element,
		elementsMap,
		parentGroupMap,
		compoundPathCache,
		texts,
		filterLookup,
	);
	return {
		outline: outline && outline.segments.length > 0 ? outline : null,
		pendingTextIds: texts.pendingIds,
	};
}

/** The switch covers every element type, so that a new one cannot be left out
 *  without a type error. */
function buildElementOutline(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	parentGroupMap: ReadonlyMap<string, string>,
	compoundPathCache: CompoundPathCache,
	texts: TextOutlines,
	filterLookup: FilterCapabilityLookup,
): SolidOutline | null {
	const filters = localAppearances(element.filters);
	// The stroke is swept into the shape, so that a path without a fill, such as
	// an open one, becomes a solid of what it paints.
	const sweep = (
		flatSegments: CubicBezierSegment[],
		worldSpace: boolean,
	): SolidOutline => ({
		segments: buildExtrudeOutline(filters, flatSegments),
		flatSegments,
		worldSpace,
	});
	switch (element.type) {
		case "path":
			return sweep(
				resolveElementGeometry(element.segments, filters, filterLookup),
				false,
			);
		case "image":
			return sweep(buildImageRectOutline(element), false);
		case "compound-path":
			// Its own transform is ignored, because the sources define the position.
			return sweep(
				compoundPathCache.resolveDrawn(
					element,
					(id) => elementsMap.get(id),
					filterLookup,
				),
				true,
			);
		case "text": {
			const cached = findTextOutline(texts, element);
			return (
				cached && {
					...buildTextGlyphOutline(cached, element, filterLookup),
					worldSpace: false,
				}
			);
		}
		case "group": {
			const segments = collectGroupExtrudeOutline(
				element,
				elementsMap,
				compoundPathCache,
				placeElement(
					composeAncestorMatrix(element, elementsMap, parentGroupMap),
					element,
				),
				filterLookup,
				texts,
			);
			return { segments, flatSegments: segments, worldSpace: true };
		}
		case "blend": {
			const segments = collectBlendExtrudeOutline(
				element,
				elementsMap,
				null,
				filterLookup,
			);
			return { segments, flatSegments: segments, worldSpace: true };
		}
		case "mesh":
		case "scene3d":
		case "custom":
		case "repeat":
			return null;
		default:
			return neverReached(element);
	}
}

function findTextOutline(
	{ resolved, pendingIds }: TextOutlines,
	{ id }: TextElement,
): SolidTextOutline | null {
	const outline = resolved.get(id);
	if (!outline) pendingIds.add(id);
	return outline ?? null;
}

/**
 * The color of the element's own fill: the solid fill color, or the first stop
 * of a gradient fill. Null when the element has no usable fill color.
 */
export function resolveFillBaseColor(
	filters: readonly Filter[] | undefined,
): Color | null {
	for (const filter of filters ?? []) {
		if (filter.processor !== "fill" || !isFilterEnabled(filter)) continue;
		const fill = (filter as FillAppearance).paramData.params.fill;
		if (!fill) continue;
		if (fill.type === "solid") return fill.color;
		if ("stops" in fill && fill.stops.length > 0) {
			const stop = fill.stops[0];
			if ("color" in stop) return stop.color;
		}
	}
	return null;
}

/**
 * The element's first enabled fill appearance carrying an actual fill. Used to
 * bake a non-solid fill (gradient/pattern) into a texture for the extruded
 * surface; null when there is no usable fill.
 */
export function resolveFillAppearance(
	filters: readonly Filter[] | undefined,
): FillAppearance | null {
	for (const filter of filters ?? []) {
		if (filter.processor !== "fill" || !isFilterEnabled(filter)) continue;
		const fillApp = filter as FillAppearance;
		if (fillApp.paramData.params.fill) return fillApp;
	}
	return null;
}

/**
 * The outline the extrusion sweeps for a path: its fill geometry plus, when
 * an enabled stroke appearance is present, the stroke's swept outline —
 * sub-paths offset by half the stroke width (open sub-paths become capped
 * slabs; closed ones gain an outer expansion, plus an inner counter-wound
 * hole when no fill covers the middle). Solids are normalized to CCW and
 * holes to CW so buildExtrudeMesh's dominant-winding rule unions/cuts them
 * deterministically. Without a stroke the input is returned as-is.
 */
function buildExtrudeOutline(
	filters: readonly Filter[] | undefined,
	segments: CubicBezierSegment[],
): CubicBezierSegment[] {
	const strokeApp = resolveStrokeAppearance(filters);
	if (!strokeApp || segments.length === 0) return segments;
	const brush = strokeApp.paramData.params.brushSettings;
	const halfWidth = (readStoredBrushSize(brush) ?? 1) / 2;
	if (!(halfWidth > 0)) return segments;

	const hasFill = resolveFillAppearance(filters) !== null;
	// Stroking geometry exists only on the geometric stroke pen; stamp
	// brushes fall back to the renderer's round join/cap defaults.
	const stroking = readStoredBrushStroking(brush);
	const roundJoin = (stroking?.lineJoin ?? "round") === "round";
	const roundCap = (stroking?.lineCap ?? "round") === "round";

	// Build the painted region as flat polygons and union them with
	// polygon-clipping, which resolves self-intersection and normalizes
	// winding (outer CCW, holes CW). A fill's own area is unioned in too,
	// so a filled+stroked shape has no interior hole; a stroke-only shape keeps
	// its middle empty (a frame), because the swept quads never cover it.
	const operands: Polygon[] = [];
	const fillRings: Ring[] = [];
	for (const sub of splitIntoSubPaths(segments)) {
		const points = flattenSubPathPoints(sub);
		if (points.length < 2) continue;
		const isClosed = sub.at(-1)?.isClosed === true;
		if (hasFill && isClosed && points.length >= 3) {
			fillRings.push(toPolygonRing(points));
		}
		appendStrokePolygons(
			points,
			isClosed,
			halfWidth,
			roundJoin,
			roundCap,
			operands,
		);
	}
	// The fill's closed sub-paths describe ONE region with holes, not a pile of
	// separate shapes. As two operands, the outline of a glyph and its counter
	// would be united into a solid, so the holes go into the outline around them.
	for (const group of groupRingsByContainment(fillRings)) {
		operands.push(group.map((index) => fillRings[index]));
	}
	if (operands.length === 0) return segments;

	// Snap to a fine grid: polygon-clipping's sweep line is not fully robust
	// to near-coincident vertices (round joins/caps overlapping the segment
	// quads throw "segment not in SweepLine tree"). Snapping turns near-misses
	// into exact coincidences the library handles.
	const snap = (poly: Polygon): Polygon =>
		poly.map((ring) =>
			ring.map(
				([x, y]) =>
					[Math.round(x * 1e3) / 1e3, Math.round(y * 1e3) / 1e3] as [
						number,
						number,
					],
			),
		);
	const snapped = operands.map(snap);

	let union: MultiPolygon;
	try {
		union = polygonClipping.union(snapped[0], ...snapped.slice(1));
	} catch {
		return segments;
	}
	return multiPolygonToSegments(union);
}

/**
 * A group's world-space extrusion outline: every descendant path's
 * fill+stroke outline (open/stroke-only children become swept slabs, so a
 * group of lines extrudes as a frame), converted to world space via
 * toWorldPath and concatenated as one multi-subpath. buildExtrudeMesh's
 * dominant-winding normalization then unions the solids and cuts the holes.
 * Each descendant path runs the same corner-radius + pre-filter pipeline a
 * top-level path extrude does (in its own local space, before the transform
 * to world), so its 3D outline matches the flat look baked as its albedo —
 * otherwise a filleted/deformed child's mesh silhouette would mismatch the
 * baked texture's, leaving a gap at the difference (e.g. a rounded corner).
 * Blend children contribute their keys' + interpolated intermediates'
 * outlines (see collectBlendExtrudeOutline); Text children contribute the
 * outlines of all their glyphs as one, from the paths that `drawText` draws (see collectTextExtrudeOutline). Image children contribute the outline
 * of their rect.
 */
function collectGroupExtrudeOutline(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	compoundPathCache: CompoundPathCache,
	/** The chain the group's children are placed under. */
	childrenMatrix: ElementTransform,
	filterRenderer: FilterCapabilityLookup,
	texts: TextOutlines,
): CubicBezierSegment[] {
	const result: CubicBezierSegment[] = [];
	const append = (segments: CubicBezierSegment[]): void =>
		appendSubpath(result, segments);
	const groupPreFilters = geometryFilters(group, filterRenderer);
	const shouldUseCombinedGroupShape =
		hasGroupAppearances(group) || groupPreFilters.length > 0;

	// A group with its own fill/stroke appearances or group-level pre-filters
	// paints a COMBINED shape: children are merged into one path, then the
	// group's path-union/path-offset-style geometry filters and fill/stroke
	// apply to that combined geometry. Extrude that rendered shape instead of
	// raw child outlines.
	if (shouldUseCombinedGroupShape) {
		const textGlyphResolver = (text: TextElement) => {
			const cached = findTextOutline(texts, text);
			return cached && resolveOffsetTextGlyphs(cached, text);
		};
		let flat: CubicBezierSegment[];
		let outlineFilters = localAppearances(group.filters);
		if (hasGroupPathUnion(group)) {
			const resolved = resolveGroupPathUnion(
				group,
				elementsMap,
				compoundPathCache,
				filterRenderer,
				textGlyphResolver,
			);
			if (!resolved || resolved.segments.length === 0) return [];
			flat = applyPreFilters(
				resolved.segments,
				resolved.afterPreFilters,
				filterRenderer,
			);
			if (!resolved.usesGroupOwnAppearances) {
				outlineFilters = resolved.paintAppearances;
			}
		} else {
			const combined = collectGroupSegments(
				group,
				elementsMap,
				compoundPathCache,
				textGlyphResolver,
				filterRenderer,
			);
			if (combined.length === 0) return [];
			flat = applyPreFilters(combined, groupPreFilters, filterRenderer);
		}
		// `flat` already has each child's own transform folded in (group-local
		// space), which is the space `childrenMatrix` maps to world.
		const combinedPath: Path = {
			type: "path",
			id: group.id,
			opacity: 1,
			blendMode: "normal",
			segments: flat,
			transform: createIdentityTransform(),
		};
		const world = toWorldPath(combinedPath, childrenMatrix);
		append(buildExtrudeOutline(outlineFilters, world.segments));
		return result;
	}

	// Apply the path's own corner-radius fillet + pre-filters (zigzag, etc.)
	// in its local space, before transforming to world.
	const toFlatWorldPath = (
		path: Path,
		ancestorTransform: ElementTransform | undefined,
	): Path => {
		const flatSegments = resolveElementGeometry(
			path.segments,
			localAppearances(path.filters),
			filterRenderer,
		);
		return toWorldPath({ ...path, segments: flatSegments }, ancestorTransform);
	};

	const recurse = (node: Group, nodeMatrix: ElementTransform): void => {
		for (const childId of node.childIds) {
			if (childId === node.clipPathId) continue;
			const child = elementsMap.get(childId);
			if (!child) continue;

			switch (child.type) {
				case "path": {
					const world = toFlatWorldPath(child, nodeMatrix);
					append(
						buildExtrudeOutline(
							localAppearances(child.filters),
							world.segments,
						),
					);
					break;
				}
				case "compound-path": {
					const pathMap = new Map<string, Path>();
					for (const source of child.sources) {
						const el = elementsMap.get(source.id);
						if (el && isPath(el)) {
							pathMap.set(source.id, toFlatWorldPath(el, nodeMatrix));
						}
					}
					append(compoundPathCache.resolve(child, pathMap));
					break;
				}
				case "blend":
					append(
						collectBlendExtrudeOutline(
							child,
							elementsMap,
							nodeMatrix,
							filterRenderer,
						),
					);
					break;
				case "text":
					append(
						collectTextExtrudeOutline(child, nodeMatrix, texts, filterRenderer),
					);
					break;
				case "group":
					recurse(child, placeElement(nodeMatrix, child));
					break;
				case "image": {
					const world = toWorldPath(
						{
							...child,
							segments: buildImageRectOutline(child),
						} as unknown as Path,
						nodeMatrix,
					);
					append(
						buildExtrudeOutline(
							localAppearances(child.filters),
							world.segments,
						),
					);
					break;
				}
				case "mesh":
				case "scene3d":
				case "custom":
				case "repeat":
					// Not extrudable — no outline.
					break;
				default:
					neverReached(child);
			}
		}
	};

	recurse(group, childrenMatrix);
	return result;
}

/** Resolved, world-folded blend items (keys + interpolated intermediates)
 *  shared by collectBlendExtrudeOutline and collectBlendExtrudeInstances. */
interface ResolvedBlendItems {
	worldKeys: Path[];
	intermediatePairs: Path[][];
}

/**
 * Resolve a blend's keys + interpolated intermediates exactly as
 * `drawBlend` draws them (pre-filters baked; corner-radius
 * left as a numeric field so computeBlendIntermediates can interpolate it
 * smoothly), all world-baked (toWorldPathWithGradients) so keys and
 * intermediates share one coordinate space. When `interpolateOtherFilter` is
 * given, non-fill/stroke filters (e.g. an extrude3d appearance's
 * depth/rotation) interpolate between adjacent keys too, instead of each
 * intermediate keeping the source key's filter unchanged. Null when fewer
 * than two keys resolve.
 */
function resolveBlendItems(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: FilterCapabilityLookup,
	interpolateOtherFilter?: FilterInterpolator,
): ResolvedBlendItems | null {
	if (blend.objectIds.length < 2) return null;

	const keys: Path[] = [];
	for (const id of blend.objectIds) {
		const el = elementsMap.get(id);
		if (!el) continue;
		const resolved = resolveBlendSourcePath(el, (cid) => elementsMap.get(cid));
		if (resolved) keys.push(resolved);
	}
	if (keys.length < 2) return null;

	const deformedKeys = keys.map((key) => {
		const filters = localAppearances(key.filters);
		const hasEnabledPreFilter = filters.some((f) =>
			isGeometryFilter(f, filterRenderer),
		);
		if (!hasEnabledPreFilter) return key;
		return {
			...key,
			segments: applyPreFilters(key.segments, filters, filterRenderer),
			filters: filters.filter((f) => !isGeometryFilter(f, filterRenderer)),
		};
	});

	const spineSource = resolveBlendSpinePath(blend, (id) => elementsMap.get(id));
	// Bake the keys once so keys and intermediates share one coordinate space
	// before the shared blend-bbox fold below, and the intermediates inherit
	// the keys' gradients as drawn.
	const worldKeys = deformedKeys.map(toWorldPathWithGradients);
	const intermediatePairs = computeBlendIntermediates(
		blend,
		worldKeys,
		spineSource,
		interpolateOtherFilter,
	);
	return { worldKeys, intermediatePairs };
}

/**
 * A blend's world-space extrusion outline: every key and interpolated
 * intermediate's outline, concatenated into one multi-subpath, folded into
 * world space around the blend's own bbox center. corner-radius is realized
 * into fillet geometry per item after that fold, as `drawPath` does. Used when the whole blend extrudes as ONE solid (e.g. a
 * group ancestor's own extrude3d, which has a single depth for all its
 * children) — see collectBlendExtrudeInstances for the blend's own
 * per-instance extrude, where each item keeps its own (possibly
 * interpolated) depth. Returns an empty array when fewer than two keys
 * resolve.
 */
function collectBlendExtrudeOutline(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	/** The chain the blend's ancestors place it under, or null. */
	parentMatrix: ElementTransform | null,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[] {
	const resolved = resolveBlendItems(blend, elementsMap, filterRenderer);
	if (!resolved) return [];
	const { worldKeys, intermediatePairs } = resolved;
	const worldT = placeElement(parentMatrix, blend);

	const result: CubicBezierSegment[] = [];
	const appendItem = (
		filters: Filter[] | undefined,
		segments: PathSegment[],
	): void => {
		const worldSegments = transformSegmentsToWorld(segments, worldT);
		const flat = applyCornerRadius(
			reconstructSegmentsFromWorld(worldSegments, segments),
		);
		const outline = buildExtrudeOutline(filters, flat);
		appendSubpath(result, outline);
	};

	for (const key of worldKeys)
		appendItem(localAppearances(key.filters), key.segments);
	for (const pair of intermediatePairs) {
		for (const inter of pair)
			appendItem(localAppearances(inter.filters), inter.segments);
	}
	return result;
}

/** One blend instance's (a key or an interpolated intermediate) own solid
 *  outline, flat (pre-sweep) fill/stroke source, and 3D-solid params. */
interface BlendExtrudeInstance {
	/** Stroke-swept outline (mesh silhouette). */
	segments: CubicBezierSegment[];
	/** Flat geometry without the stroke sweep, paired with `filters` to bake
	 *  this instance's own surface (e.g. its own solid/gradient fill). */
	flatSegments: CubicBezierSegment[];
	/** This instance's own fill/stroke filters (the 3D appearance excluded). */
	filters: Filter[];
	params: Solid3DBaseParams;
}

/**
 * A standalone blend's per-instance extrusion: every key and interpolated
 * intermediate extrudes as its OWN solid, at its OWN depth/rotation/
 * perspective/bevel — interpolated between adjacent keys via the
 * `onInterpolate` of the handler of `processor`, not a single depth applied uniformly. Each
 * instance's outline is folded into world space around the blend's own bbox
 * center (see collectBlendExtrudeOutline). Skips an item without a filter
 * of `processor` (should not happen — the blend only reaches this path because a key
 * has one, hoisted onto the blend — but a partially-stripped filters array
 * is handled gracefully). Returns an empty array when fewer than two keys
 * resolve.
 */
export function collectBlendExtrudeInstances(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterRenderer: SolidFilterLookup,
	/** The 3D solid processor whose per-key appearances shape the instances
	 *  ("extrude3d" / "revolve3d"). */
	processor: string,
): BlendExtrudeInstance[] {
	const interpolateOtherFilter: FilterInterpolator = (a, b, t) =>
		filterRenderer.getHandler(a.processor)?.onInterpolate?.(a, b, t) ?? a;
	const resolved = resolveBlendItems(
		blend,
		elementsMap,
		filterRenderer,
		interpolateOtherFilter,
	);
	if (!resolved) return [];
	const { worldKeys, intermediatePairs } = resolved;
	// The transforms of the groups around the blend are left to the caller.
	const worldT = getTransform(blend);

	const instances: BlendExtrudeInstance[] = [];
	const addItem = (
		filters: Filter[] | undefined,
		segments: PathSegment[],
	): void => {
		const solidFilter = (filters ?? []).find(
			(f) => f.processor === processor && isFilterEnabled(f),
		);
		if (!solidFilter) return;
		const worldSegments = transformSegmentsToWorld(segments, worldT);
		const flat = applyCornerRadius(
			reconstructSegmentsFromWorld(worldSegments, segments),
		);
		const outline = buildExtrudeOutline(filters, flat);
		if (outline.length === 0) return;
		instances.push({
			segments: outline,
			flatSegments: flat,
			filters: (filters ?? []).filter(
				(f) => f.processor === "fill" || f.processor === "stroke",
			),
			params: solidFilter.paramData.params as Solid3DBaseParams,
		});
	};

	// Match the paint order of `drawBlend`: iterate cells
	// in renderOrder (falling back to objectIds), and within each cell emit the
	// key followed by its trailing intermediates. The per-instance blit z-order
	// (later = on top) then equals the flat blend's, instead of "all keys, then
	// all intermediates" in objectIds order. A defensive tail emits any cell
	// missing from renderOrder so nothing is dropped if the two drift.
	const indexById = new Map(blend.objectIds.map((id, i) => [id, i]));
	const emitted = new Set<number>();
	const addCell = (i: number): void => {
		if (emitted.has(i)) return;
		emitted.add(i);
		const key = worldKeys[i];
		if (!key) return;
		addItem(localAppearances(key.filters), key.segments);
		for (const inter of intermediatePairs[i] ?? []) {
			addItem(localAppearances(inter.filters), inter.segments);
		}
	};
	for (const id of blend.renderOrder ?? blend.objectIds) {
		const i = indexById.get(id);
		if (i != null) addCell(i);
	}
	for (let i = 0; i < worldKeys.length; i++) addCell(i);
	return instances;
}

/**
 * Combine a Text element's cached glyph outlines (one Path per non-empty
 * glyph) into one multi-subpath outline in the element's own LOCAL space,
 * running the SAME pipeline a path runs — corner radius,
 * then the element's geometry pre-filters, then the stroke sweep — over the
 * glyphs as a single shape. The order is the point: `buildExtrudeOutline`
 * normalizes winding (solids CCW, holes CW) through polygon-clipping, so a
 * boolean pre-filter has to run BEFORE it, or its unnormalized output reaches
 * buildExtrudeMesh and glyphs wound against the majority get cut away as
 * holes.
 *
 * Returns the pre-sweep fill outline as `flatSegments` (the albedo bake's
 * source) alongside the swept `segments` (the mesh silhouette), mirroring the
 * path branch's two values.
 *
 * Pure geometry — no transform composition. A caller needing world space must
 * still fold the element's own transform afterward, and should do so ONCE
 * around the combined outline (not per glyph), so a rotated/scaled text block
 * moves as one rigid shape instead of each glyph spinning around its own
 * center.
 */
function buildTextGlyphOutline(
	cached: { paths: Path[] },
	element: { x: number; y: number; filters?: FilterEntry[] },
	filterRenderer: FilterCapabilityLookup,
): TextGlyphOutline {
	// The stroke sweep polygon-clips every sub-path of the whole text at once,
	// which costs tens of milliseconds on a line of CJK glyphs — far too much to
	// repeat while panning, where nothing it depends on changes. Glyph cache
	// entries and filter arrays are both replaced rather than mutated, so that
	// their identity stands for their content.
	const memo = textOutlineMemo.get(cached);
	if (
		memo &&
		memo.filters === element.filters &&
		memo.x === element.x &&
		memo.y === element.y
	) {
		return memo.outline;
	}

	const outline = computeTextGlyphOutline(cached, element, filterRenderer);
	textOutlineMemo.set(cached, {
		filters: element.filters,
		x: element.x,
		y: element.y,
		outline,
	});
	return outline;
}

interface TextGlyphOutline {
	segments: CubicBezierSegment[];
	flatSegments: CubicBezierSegment[];
}

const textGroupOutlineMemo = new WeakMap<
	object,
	{ x: number; y: number; glyphs: { segments: CubicBezierSegment[] }[] }
>();

function resolveOffsetTextGlyphs(
	cached: { paths: Path[] },
	text: { x: number; y: number },
): { segments: CubicBezierSegment[] }[] {
	const hit = textGroupOutlineMemo.get(cached);
	if (hit && Object.is(hit.x, text.x) && Object.is(hit.y, text.y)) {
		return hit.glyphs;
	}
	const glyphs = cached.paths.map((glyph) => ({
		segments: translateSegments(glyph.segments, text.x, text.y),
	}));
	textGroupOutlineMemo.set(cached, { x: text.x, y: text.y, glyphs });
	return glyphs;
}

const textOutlineMemo = new WeakMap<
	object,
	{
		filters: FilterEntry[] | undefined;
		x: number;
		y: number;
		outline: TextGlyphOutline;
	}
>();

function computeTextGlyphOutline(
	cached: { paths: Path[] },
	element: { x: number; y: number; filters?: FilterEntry[] },
	filterRenderer: FilterCapabilityLookup,
): TextGlyphOutline {
	// Corner radius and the geometry filters both run inside buildTextGeometry,
	// over the concatenated text — the same resolution the flat render uses.
	const glyphFills = resolveOffsetTextGlyphs(cached, element).map(
		({ segments }) => segments,
	);
	const flatSegments = buildTextGeometry(
		glyphFills,
		localAppearances(element.filters),
		filterRenderer,
	);
	return {
		segments: buildExtrudeOutline(
			localAppearances(element.filters),
			flatSegments,
		),
		flatSegments,
	};
}

/**
 * An Image element's extrusion outline, in the element's own local space: the
 * rectangle around its (center) x/y that its texture is painted onto, with the
 * rounded corners of the image when it has them.
 */
function buildImageRectOutline(
	element: Pick<
		ImageObject,
		| "x"
		| "y"
		| "width"
		| "height"
		| "corners"
		| "cornerRadius"
		| "cornerSuperellipseN"
	>,
): CubicBezierSegment[] {
	if (hasImageCornerRadius(element)) {
		return buildImageRoundedOutline(element);
	}
	const halfW = element.width / 2;
	const halfH = element.height / 2;
	return generateRectangleSegments(
		{ x: element.x - halfW, y: element.y - halfH },
		{ x: element.x + halfW, y: element.y + halfH },
	);
}

/**
 * A Text element's world-space extrusion outline: its combined glyph outline
 * (buildTextGlyphOutline) folded to world ONCE via the element's own
 * transform composed with the ancestor chain, around the combined outline's
 * own bbox center — so a rotated/scaled text block stays rigid. Empty while the
 * font is still loading.
 */
function collectTextExtrudeOutline(
	element: TextElement,
	ancestorTransform: ElementTransform | undefined,
	texts: TextOutlines,
	filterRenderer: FilterCapabilityLookup,
): CubicBezierSegment[] {
	const cached = findTextOutline(texts, element);
	if (!cached) return [];
	const local = buildTextGlyphOutline(cached, element, filterRenderer).segments;
	if (local.length === 0) return [];
	const world = toWorldPath(
		{ ...element, segments: local } as unknown as Path,
		ancestorTransform,
	);
	return world.segments;
}

/** The element's first enabled stroke appearance carrying a stroke color. */
function resolveStrokeAppearance(
	filters: readonly Filter[] | undefined,
): StrokeAppearance | null {
	for (const filter of filters ?? []) {
		if (filter.processor !== "stroke" || !isFilterEnabled(filter)) continue;
		const strokeApp = filter as StrokeAppearance;
		if (strokeApp.paramData.params.strokeColor) return strokeApp;
	}
	return null;
}

/**
 * Fallback surface color from the stroke when the element has no fill: the
 * solid stroke color, or the first stop of a stroke gradient.
 */
export function resolveStrokeBaseColor(
	filters: readonly Filter[] | undefined,
): Color | null {
	const strokeColor =
		resolveStrokeAppearance(filters)?.paramData.params.strokeColor;
	if (!strokeColor) return null;
	if (strokeColor.type === "solid") return strokeColor.color;
	if (strokeColor.type === "stroke-gradient") {
		return strokeColor.gradient.stops[0]?.color ?? null;
	}
	return null;
}

/** Stroke tessellation: N-gon segments for a round join/cap circle. */
const STROKE_CIRCLE_SEGMENTS = 16;

/** Flatten a sub-path to absolute points (closing duplicate dropped). */
function flattenSubPathPoints(sub: CubicBezierSegment[]): [number, number][] {
	const flat = flattenBezierPath(sub, { curveTolerance: 0.25 });
	const points: [number, number][] = [];
	for (let i = 0; i + 1 < flat.length; i += 2) {
		points.push([flat[i], flat[i + 1]]);
	}
	if (
		points.length > 1 &&
		points[0][0] === points.at(-1)![0] &&
		points[0][1] === points.at(-1)![1]
	) {
		points.pop();
	}
	return points;
}

/** A closed polygon-clipping ring from flattened points (ring auto-closes). */
function toPolygonRing(points: [number, number][]): Ring {
	return points.map(([x, y]) => [x, y] as [number, number]);
}

/**
 * Stroke a flattened polyline into filled polygons: one quad per segment plus
 * a join wedge (round = circle, otherwise a bevel triangle pair) at every
 * interior vertex, and caps at the ends of an open path. The union of these
 * is the swept region, for any width and any join. A circle is a polygon of
 * `STROKE_CIRCLE_SEGMENTS` sides.
 */
function appendStrokePolygons(
	points: [number, number][],
	isClosed: boolean,
	halfWidth: number,
	roundJoin: boolean,
	roundCap: boolean,
	out: Polygon[],
): void {
	const count = points.length;
	const last = isClosed ? count : count - 1;
	for (let i = 0; i < last; i++) {
		const a = points[i];
		const b = points[(i + 1) % count];
		const dx = b[0] - a[0];
		const dy = b[1] - a[1];
		const len = Math.hypot(dx, dy);
		if (len < 1e-9) continue;
		const nx = (-dy / len) * halfWidth;
		const ny = (dx / len) * halfWidth;
		out.push([
			[
				[a[0] + nx, a[1] + ny],
				[b[0] + nx, b[1] + ny],
				[b[0] - nx, b[1] - ny],
				[a[0] - nx, a[1] - ny],
			],
		]);
	}

	// Joins at shared vertices (interior of an open path, all of a closed one).
	const firstJoin = isClosed ? 0 : 1;
	for (let i = firstJoin; i < (isClosed ? count : count - 1); i++) {
		const v = points[i];
		if (roundJoin) {
			out.push([circleRing(v[0], v[1], halfWidth)]);
		} else {
			const prev = points[(i - 1 + count) % count];
			const next = points[(i + 1) % count];
			appendBevelWedge(v, prev, next, halfWidth, out);
		}
	}

	if (!isClosed && count >= 2) {
		if (roundCap) {
			out.push([circleRing(points[0][0], points[0][1], halfWidth)]);
			out.push([
				circleRing(points[count - 1][0], points[count - 1][1], halfWidth),
			]);
		}
		// flat cap: the end quads already stop squarely at the endpoints.
	}
}

/** Bevel/miter join approximated by two triangles filling the outer gaps. */
function appendBevelWedge(
	v: [number, number],
	prev: [number, number],
	next: [number, number],
	halfWidth: number,
	out: Polygon[],
): void {
	const inNormal = perpUnit(v[0] - prev[0], v[1] - prev[1], halfWidth);
	const outNormal = perpUnit(next[0] - v[0], next[1] - v[1], halfWidth);
	if (!inNormal || !outNormal) return;
	out.push([
		[
			[v[0], v[1]],
			[v[0] + inNormal[0], v[1] + inNormal[1]],
			[v[0] + outNormal[0], v[1] + outNormal[1]],
		],
	]);
	out.push([
		[
			[v[0], v[1]],
			[v[0] - inNormal[0], v[1] - inNormal[1]],
			[v[0] - outNormal[0], v[1] - outNormal[1]],
		],
	]);
}

function perpUnit(
	dx: number,
	dy: number,
	scale: number,
): [number, number] | null {
	const len = Math.hypot(dx, dy);
	if (len < 1e-9) return null;
	return [(-dy / len) * scale, (dx / len) * scale];
}

function circleRing(cx: number, cy: number, r: number): Ring {
	const ring: Ring = [];
	for (let i = 0; i < STROKE_CIRCLE_SEGMENTS; i++) {
		const t = (i / STROKE_CIRCLE_SEGMENTS) * Math.PI * 2;
		ring.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
	}
	return ring;
}

/**
 * Convert a polygon-clipping result (outer CCW rings + CW hole rings) into
 * straight-line bezier sub-paths for buildExtrudeMesh. Winding is preserved,
 * so the mesh builder's dominant-winding rule unions solids and cuts holes.
 */
function multiPolygonToSegments(mp: MultiPolygon): CubicBezierSegment[] {
	const result: CubicBezierSegment[] = [];
	for (const polygon of mp) {
		for (const ring of polygon) {
			// polygon-clipping closes rings (last point repeats the first).
			const open =
				ring.length > 1 &&
				ring[0][0] === ring.at(-1)![0] &&
				ring[0][1] === ring.at(-1)![1]
					? ring.slice(0, -1)
					: ring;
			if (open.length < 3) continue;
			for (let i = 0; i < open.length; i++) {
				const end = open[(i + 1) % open.length];
				result.push({
					start: i === 0 ? { x: open[0][0], y: open[0][1] } : undefined,
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: end[0], y: end[1] },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: i === 0,
					isClosed: i === open.length - 1,
				});
			}
		}
	}
	return result;
}

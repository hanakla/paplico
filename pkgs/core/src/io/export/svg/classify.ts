import {
	createAppearancePresetsMap,
	localAppearances,
	resolveElementAppearance,
} from "../../../document/appearancePresets";
import { buildClipPathStrokeElement } from "../../../document/clipPathStroke";
import {
	type GeometricStrokeShape,
	hasVariableStrokeWidth,
	resolveGeometricStrokeShape,
} from "../../../document/elementGeometry/geometricStroke";
import { createStrokeBrushSettings } from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendMode,
	type Document,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	hasGroupAppearances,
	isFilterEnabled,
	isVisibleFill,
	isVisibleStroke,
	type StrokeAppearance,
	type TextElement,
	type TextStyle,
} from "../../../schema";
import { calculateElementBounds } from "../../../utils/geometry/elementBounds";
import { boundsIntersect } from "../../../utils/geometry/query/hitTest";
import { composeTransforms } from "../../../utils/geometry/space/coordinates";
import { isPaintAppearance, splitAppearanceCopies } from "./appearanceCopies";
import { uniformTransformScale } from "./pathData";
import { isSvgNativeFilter } from "./svgFilterPrimitives";

/**
 * How an element travels into the SVG output:
 * - "pure": serialized as-is into SVG markup
 * - "bake": vectorizable after geometry baking (text outline, boolean result,
 *   geometry filters, corner radius, variable-width stroke outline)
 * - "raster": must be rendered to a PNG chunk
 * - "skip": excluded from export entirely
 */
type SvgElementClass = "pure" | "bake" | "raster" | "skip";

/** Renderer-derived predicates injected so this module stays a pure function. */
export interface ClassifyOptions {
	document: Document;
	/**
	 * Paths referenced as text axis bindings — the renderer never paints them
	 * in their own z-slot (their appearances render as an underlay of the
	 * bound text instead). Collect with {@link collectTextAxisPathIds}.
	 */
	textAxisPathIds: ReadonlySet<string>;
	/** classifyFilterHandler result for the filter's processor. */
	filterKind(filter: Filter): "geometry" | "raster" | null;
	/** True when the appearance replaces the element's own render (e.g. extrude3d). */
	filterReplacesElementRender(filter: Filter): boolean;
	/** True when the filter samples the backdrop (glass solids etc.). */
	filterNeedsBackdrop(filter: Filter): boolean;
}

/** Mirror of the renderer's per-frame text-axis-path collection. */
export function collectTextAxisPathIds(document: Document): Set<string> {
	const ids = new Set<string>();
	for (const obj of Object.values(document.objects)) {
		if (obj.type === "text" && obj.axisBinding) {
			ids.add(obj.axisBinding.pathObjectId);
		}
	}
	return ids;
}

interface VectorItem {
	kind: "vector";
	elementId: string;
	class: "pure" | "bake";
}

/** A z-consecutive chunk of raster-only elements rendered into one PNG. */
interface RasterRun {
	kind: "raster";
	/** Element ids in z order (bottom to top). */
	elementIds: string[];
	/**
	 * Items below an alpha-locked element that feed its backdrop, in z
	 * order. They are rendered only to derive the element's own contribution
	 * and stay vector in the output.
	 */
	backdropIds?: string[];
	/** Non-normal blend of a singleton run, carried onto its <image>. */
	blendMode?: BlendMode;
}

type LayerPlanItem = VectorItem | RasterRun;

/** Recursion guards threaded through nested classification walks. */
interface ClassifyVisitState {
	defs: Set<string>;
	masks: Set<string>;
}

export function classifyElement(
	element: AnyArtObject,
	opts: ClassifyOptions,
	ancestorTransform?: ElementTransform,
): SvgElementClass {
	return classifyElementInner(
		element,
		opts,
		{ defs: new Set(), masks: new Set() },
		ancestorTransform,
	);
}

function classifyElementInner(
	element: AnyArtObject,
	opts: ClassifyOptions,
	visited: ClassifyVisitState,
	ancestorTransform?: ElementTransform,
): SvgElementClass {
	if (element.visible === false) return "skip";
	if (element.type === "path" && opts.textAxisPathIds.has(element.id)) {
		// The renderer never paints an axis path in its own z-slot; its
		// appearances render as an underlay of the bound text (which the
		// text's classification accounts for).
		return "skip";
	}
	if (element.isGuide) return "skip";
	if (element.type === "scene3d") {
		return element.includeInExport === true ? "raster" : "skip";
	}
	if (element.type === "custom") {
		return element.excludeFromExport ? "skip" : "raster";
	}

	const isKnockoutGroup =
		element.type === "group" && element.compositionMode === "knockout";
	if (!isKnockoutGroup && (element.compositionMode ?? "normal") !== "normal") {
		return "raster";
	}
	if (element.opacity <= 0) return "skip";

	const composed = ancestorTransform
		? composeTransforms(ancestorTransform, element.transform)
		: element.transform;

	// Mask content lives outside layers, so a raster-only mask element cannot
	// be chunk-rendered on its own — the masked owner falls back instead.
	// The visited set stops broken cyclic mask references from recursing.
	if (
		element.mask &&
		element.mask.enabled !== false &&
		!visited.masks.has(element.id)
	) {
		const nextVisited: ClassifyVisitState = {
			defs: visited.defs,
			masks: new Set(visited.masks).add(element.id),
		};
		for (const maskElementId of element.mask.elementIds) {
			const maskElement = opts.document.objects[maskElementId];
			if (!maskElement) continue;
			// Mask element transforms are owner-local.
			if (
				classifyElementInner(maskElement, opts, nextVisited, composed) ===
				"raster"
			) {
				return "raster";
			}
		}
	}

	const resolvedElement = opts.document.appearancePresets?.length
		? resolveElementAppearance(
				element,
				createAppearancePresetsMap(opts.document),
			)
		: element;
	const copies = splitAppearanceCopies(resolvedElement);
	let needsBake = false;
	for (const filter of localAppearances(resolvedElement.filters)) {
		if (!isFilterEnabled(filter)) continue;

		if (filter.processor === "fill") {
			// An invisible fill contributes nothing — it must not drag the
			// element into rasterization (e.g. a leftover transparent free
			// gradient beside a clean solid fill).
			if (!isVisibleFill(filter as FillAppearance)) continue;
		} else if (filter.processor === "stroke") {
			if (!isVisibleStroke(filter as StrokeAppearance)) continue;
		}

		if (filter.applyToBackdrop) return "raster";
		if (opts.filterReplacesElementRender(filter)) return "raster";
		// A split fill/stroke takes its sub-filters and blend onto its own copy,
		// which is classified below. Any other appearance has no SVG
		// equivalent for them below the element level.
		if (!copies || !isPaintAppearance(filter)) {
			if (filter.subFilters?.some(isFilterEnabled)) return "raster";
			// ?? guards documents that predate the blendMode backfill.
			if ((filter.blendMode ?? "normal") !== "normal") return "raster";
		}

		// Native SVG filter primitives are emitted as <filter> defs by the
		// serializer, so they never force rasterization on their own.
		if (isSvgNativeFilter(filter.processor)) continue;

		const kind = opts.filterKind(filter);
		if (kind === "raster") return "raster";
		if (kind === "geometry") {
			needsBake = true;
			continue;
		}

		if (filter.processor === "fill") {
			const fill = (filter as FillAppearance).paramData.params.fill;
			if (fill.type === "free" || fill.type === "mesh") return "raster";
			// A pattern tile whose content itself needs rasterization cannot be
			// chunk-rendered (def elements are unreachable from layer walkers),
			// so the pattern-filled element falls back to raster as a whole.
			if (
				fill.type === "pattern" &&
				!isPatternTileVectorizable(fill.defId, opts, visited)
			) {
				return "raster";
			}
		} else if (filter.processor === "stroke") {
			const params = (filter as StrokeAppearance).paramData.params;
			if (params.strokeColor.type !== "solid") return "raster";
			if (params.brushSettings && params.brushSettings.engine !== "geometric") {
				return "raster";
			}
			// An SVG stroke has one width, so a band whose width varies along the
			// path is exported as its filled outline.
			if (resolveStrokeOutlineShape(element, filter as StrokeAppearance)) {
				needsBake = true;
				continue;
			}
			// A constant-width stroke scales with the transform in the renderer;
			// SVG strokes only take one width, so non-uniform/skewed transforms
			// cannot be represented.
			if (uniformTransformScale(composed) === null) return "raster";
		}
	}

	if (copies) {
		return copies.some(
			(copy) =>
				classifyElementInner(copy, opts, visited, ancestorTransform) ===
				"raster",
		)
			? "raster"
			: "bake";
	}

	switch (element.type) {
		case "path": {
			const hasCorners = element.segments.some(
				(seg) => (seg.cornerRadius ?? 0) > 0,
			);
			return needsBake || hasCorners ? "bake" : "pure";
		}
		case "image": {
			// Geometry filters deform the image quad into a perspective blit,
			// which SVG cannot express — same as explicit corner warps. External
			// resources have no static byte payload to inline directly and render
			// through the GPU raster chunk path instead.
			const resource = opts.document.resources?.[element.resourceUid];
			return element.corners || needsBake || resource?.type === "external"
				? "raster"
				: "pure";
		}
		case "text": {
			// Geometry filters apply to the laid-out glyph outlines inside the
			// renderer; the outline exporter does not reproduce that yet.
			if (needsBake) return "raster";
			// The renderer composites fill/stroke APPEARANCES onto glyph paint
			// (`resolveTextDrawPaths` of drawText); the outline exporter
			// only reads run styles, so appearance-painted text must rasterize.
			if (hasVisiblePaintAppearances(element)) return "raster";
			// An axis path carrying appearances renders as an underlay of THIS
			// text (renderAxisAppearanceUnderlay) — even at axis opacity 0.
			// The serializer has no underlay path, so the pair rasterizes.
			if (element.axisBinding) {
				const axisPath =
					opts.document.objects[element.axisBinding.pathObjectId];
				if (
					localAppearances(axisPath?.filters).some(
						(f) =>
							isFilterEnabled(f) &&
							(f.processor === "fill" || f.processor === "stroke"),
					)
				) {
					return "raster";
				}
			}
			const paint = textPaintProfile(element);
			if (!paint.vectorizable) return "raster";
			// Glyph stroke widths cannot follow a non-uniform/skewed transform.
			if (paint.hasStroke && uniformTransformScale(composed) === null) {
				return "raster";
			}
			return "bake";
		}
		case "compound-path":
			return "bake";
		case "group": {
			if (hasGroupAppearances(element)) return "raster";
			// A geometry filter on a group deforms the children inside the
			// renderer; the serializer walks children untouched, so bake is
			// not possible here yet.
			if (needsBake) return "raster";
			// SVG <mask> implicitly isolates what it masks, so a non-isolated
			// knockout group whose descendants blend against what lies beneath
			// the group must fall back to raster.
			if (
				element.compositionMode === "knockout" &&
				!element.isolated &&
				hasBlendedDescendant(element, opts.document.objects)
			) {
				return "raster";
			}
			if (element.clipPathId) {
				const clipSource = opts.document.objects[element.clipPathId];
				if (
					clipSource &&
					clipSource.type !== "path" &&
					clipSource.type !== "compound-path" &&
					clipSource.type !== "text"
				) {
					return "raster";
				}
				// The serializer writes the clip path stroke beside the group,
				// so a stroke it cannot write takes the group to raster.
				const stroke = buildClipPathStrokeElement(
					element,
					(id) => opts.document.objects[id],
				);
				if (
					stroke &&
					classifyElementInner(stroke, opts, visited, composed) === "raster"
				) {
					return "raster";
				}
			}
			return "pure";
		}
		default:
			// mesh / blend / repeat and any future kind: raster is the safe
			// fallback — a chunk render always reproduces the on-canvas look.
			return "raster";
	}
}

/**
 * Plan how one z-ordered id list (a layer's elementIds or a group's childIds)
 * maps to SVG output items. Consecutive raster elements merge into one
 * {@link RasterRun}; a non-normal-blend raster element becomes a singleton run
 * so its blend applies against real siblings instead of a transparent chunk.
 * An alpha-locked element becomes a singleton run whose backdropIds are the
 * items below it in the same list that its bounds overlap — only those can
 * feed its backdrop — and those items keep their own plan items. An element
 * with a backdrop filter swallows those items instead, plus every item that
 * overlaps a swallowed item beneath it, so the run never covers what was
 * stacked above its content. Cross-layer backdrop references are a known
 * limitation.
 */
export function planLayerItems(
	elementIds: readonly string[],
	opts: ClassifyOptions,
	ancestorTransform?: ElementTransform,
): LayerPlanItem[] {
	let items: LayerPlanItem[] = [];
	let openRun: RasterRun | null = null;
	let elementsMap: Map<string, AnyArtObject> | null = null;

	const flush = () => {
		if (openRun) {
			items.push(openRun);
			openRun = null;
		}
	};

	for (const elementId of elementIds) {
		const element = opts.document.objects[elementId];
		if (!element) continue;
		const cls = classifyElement(element, opts, ancestorTransform);
		if (cls === "skip") continue;

		if (cls === "raster") {
			if (isBackdropDependent(element, opts)) {
				flush();
				elementsMap ??= new Map(Object.entries(opts.document.objects));
				const map = elementsMap;
				const backdropBounds = calculateElementBounds(element, map);
				// Alpha lock keeps the backdrop's alpha, so an image laid over the
				// vector backdrop can reproduce it. A backdrop filter may erase
				// the backdrop (glass blurs it away), which nothing drawn over it
				// can undo, so that backdrop is swallowed into the chunk.
				if (!samplesBackdrop(element, opts)) {
					const backdropIds = items
						.flatMap((item) =>
							item.kind === "vector" ? [item.elementId] : item.elementIds,
						)
						.filter((id) =>
							boundsIntersect(
								calculateElementBounds(opts.document.objects[id], map),
								backdropBounds,
							),
						);
					// The chunk holds the element's blend already composited over
					// its backdrop; without one it blends against the real siblings.
					items.push({
						kind: "raster",
						elementIds: [elementId],
						...(backdropIds.length > 0
							? { backdropIds }
							: element.blendMode !== "normal"
								? { blendMode: element.blendMode }
								: {}),
					});
					continue;
				}
				const swallowed: string[] = [];
				const kept: LayerPlanItem[] = [];
				// Kept items end up below the run, so an item that overlaps
				// something swallowed beneath it must join the run too, or the
				// chunk would cover it.
				const swallowedBounds = [backdropBounds];
				for (const item of items) {
					const ids =
						item.kind === "vector" ? [item.elementId] : item.elementIds;
					const itemBounds = ids.flatMap((id) => {
						const el = opts.document.objects[id];
						return el ? [calculateElementBounds(el, map)] : [];
					});
					const overlaps = itemBounds.some((bounds) =>
						swallowedBounds.some((s) => boundsIntersect(bounds, s)),
					);
					if (overlaps) {
						swallowed.push(...ids);
						swallowedBounds.push(...itemBounds);
					} else {
						kept.push(item);
					}
				}
				items = kept;
				// The chunk already composites the element's blend over what it
				// swallowed; blending the chunk again would re-blend that backdrop
				// against the items below it.
				openRun = {
					kind: "raster",
					elementIds: [...swallowed, elementId],
					...(swallowed.length === 0 && element.blendMode !== "normal"
						? { blendMode: element.blendMode }
						: {}),
				};
				continue;
			}
			if (element.blendMode !== "normal") {
				flush();
				items.push({
					kind: "raster",
					elementIds: [elementId],
					blendMode: element.blendMode,
				});
				continue;
			}
			// A blended run (from a backdrop swallow) must not absorb elements
			// stacked above it — start a fresh run instead.
			if (openRun?.blendMode) flush();
			openRun ??= { kind: "raster", elementIds: [] };
			openRun.elementIds.push(elementId);
			continue;
		}

		flush();
		items.push({ kind: "vector", elementId, class: cls });
	}

	flush();
	return items;
}

/**
 * The band of a geometric stroke whose width varies along the path, or null
 * when the stroke is a native constant-width SVG stroke. Shared with the
 * serializer so classification and output agree on which strokes to outline.
 */
export function resolveStrokeOutlineShape(
	element: AnyArtObject,
	appearance: StrokeAppearance,
): GeometricStrokeShape | null {
	const settings =
		appearance.paramData.params.brushSettings ?? createStrokeBrushSettings(1);
	if (settings.engine !== "geometric") return null;
	// Only a plain path carries a width profile or a trimmed range.
	const shape = resolveGeometricStrokeShape(
		element.type === "path" ? element : {},
		settings,
	);
	return hasVariableStrokeWidth(shape) ? shape : null;
}

/** True when element-level fill/stroke appearances would paint the glyphs. */
function hasVisiblePaintAppearances(element: TextElement): boolean {
	return localAppearances(element.filters).some(
		(f) =>
			isFilterEnabled(f) &&
			((f.processor === "fill" && isVisibleFill(f as FillAppearance)) ||
				(f.processor === "stroke" && isVisibleStroke(f as StrokeAppearance))),
	);
}

function textPaintProfile(element: TextElement): {
	vectorizable: boolean;
	hasStroke: boolean;
} {
	const styles: TextStyle[] = [element.defaultStyle];
	for (const paragraph of element.content.paragraphs) {
		for (const run of paragraph.runs) {
			if (run.style) styles.push(run.style);
		}
	}
	let hasStroke = false;
	const vectorizable = styles.every((style) => {
		const fillOk =
			!style.fill ||
			style.fill.type === "solid" ||
			style.fill.type === "linear" ||
			style.fill.type === "radial";
		if (style.stroke) hasStroke = true;
		const strokeOk = !style.stroke || style.stroke.type === "solid";
		return fillOk && strokeOk;
	});
	return { vectorizable, hasStroke };
}

function isPatternTileVectorizable(
	defId: string | null,
	opts: ClassifyOptions,
	visited: ClassifyVisitState,
): boolean {
	if (!defId) return true;
	// Cyclic def references are broken data; stop instead of recursing.
	if (visited.defs.has(defId)) return true;
	const def = opts.document.defs?.[defId];
	if (!def) return true;

	const nextVisited: ClassifyVisitState = {
		defs: new Set(visited.defs).add(defId),
		masks: visited.masks,
	};
	const visitedElements = new Set<string>();
	const isTreeVectorizable = (
		id: string,
		ancestorTransform?: ElementTransform,
	): boolean => {
		if (visitedElements.has(id)) return true;
		visitedElements.add(id);
		const element = opts.document.objects[id];
		if (!element) return true;
		const cls = classifyElementInner(
			element,
			opts,
			nextVisited,
			ancestorTransform,
		);
		if (cls === "raster") return false;
		if (cls === "skip") return true;
		if (element.type === "group") {
			const composed = ancestorTransform
				? composeTransforms(ancestorTransform, element.transform)
				: element.transform;
			return element.childIds.every(
				(childId) =>
					childId === element.clipPathId ||
					isTreeVectorizable(childId, composed),
			);
		}
		return true;
	};
	return def.rootElementIds.every((id) => isTreeVectorizable(id));
}

function isBackdropDependent(
	element: AnyArtObject,
	opts: ClassifyOptions,
): boolean {
	return (
		(element.compositionMode ?? "normal") !== "normal" ||
		samplesBackdrop(element, opts)
	);
}

function samplesBackdrop(
	element: AnyArtObject,
	opts: ClassifyOptions,
): boolean {
	return (
		localAppearances(element.filters).some(
			(f) =>
				isFilterEnabled(f) &&
				(f.applyToBackdrop === true || opts.filterNeedsBackdrop(f)),
		) ?? false
	);
}

function hasBlendedDescendant(
	group: Extract<AnyArtObject, { type: "group" }>,
	objects: Readonly<Record<string, AnyArtObject>>,
): boolean {
	const stack = [...group.childIds];
	while (stack.length > 0) {
		const id = stack.pop();
		if (!id || id === group.clipPathId) continue;
		const el = objects[id];
		if (!el || el.visible === false) continue;
		if ((el.blendMode ?? "normal") !== "normal") return true;
		if (
			localAppearances(el.filters).some(
				(f) => isFilterEnabled(f) && (f.blendMode ?? "normal") !== "normal",
			)
		) {
			return true;
		}
		if (el.type === "group") {
			for (const cid of el.childIds) {
				if (cid !== el.clipPathId) stack.push(cid);
			}
		}
	}
	return false;
}

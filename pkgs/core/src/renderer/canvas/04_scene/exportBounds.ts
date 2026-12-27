import { resolveElementsMapAppearance } from "../../../document/appearancePresets";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import { planBoundsOf } from "../../../document/elementGeometry/filteredBounds";
import { collectLayersInDrawOrder } from "../../../document/layerTree";
import {
	type AnyArtObject,
	type BoundingBox,
	type Document,
	type ElementTransform,
	getArtboardBounds,
	isGroup,
} from "../../../schema";
import { unionBounds } from "../../../utils/geometry/primitives/box";
import { composeAncestorMatrix } from "../../../utils/geometry/space/coordinates";
import { expandRenderFilter } from "../../helpers";
import { mapChildrenToParents } from "../01_caches/TransformTable";
import type { FilterRenderer } from "../02_primitives/FilterRenderer";
import { collectUsedDefIds } from "./bakeDefs";
import { expandByFilters } from "./bakeFilters";

/** A rectangle in world space. */
export interface ExportBounds {
	readonly centerX: number;
	readonly centerY: number;
	readonly width: number;
	readonly height: number;
}

/**
 * Union of the renderable document content bounds: every layer's top-level
 * elements with the reach of their filters, plus artboard rectangles. Layer
 * element lists are used instead of document.objects so off-canvas defs
 * (pattern sources, …) don't inflate the result. Null when the document has no
 * renderable content.
 */
export function computeDocumentContentBounds(
	document: Document,
	filterLookup: FilterCapabilityLookup | null,
): ExportBounds | null {
	const topLevelIds = collectLayersInDrawOrder(document).flatMap(
		(l) => l.elementIds,
	);
	const content = measureElementsExport(topLevelIds, document, filterLookup);
	const bounds = unionBounds([
		...(content ? [{ bounds: content }] : []),
		...document.artboards.map((artboard) => ({
			bounds: getArtboardBounds(artboard),
		})),
	]);
	return bounds && describeByCenter(bounds);
}

/**
 * World-space bounds of an element-subtree export, with the reach of the
 * filters of every element in the subtree, so that no halo is clipped. Without
 * `filterLookup`, they are those of the geometry. Null when nothing is
 * renderable.
 */
export function computeElementsExportBounds(
	elementIds: readonly string[],
	document: Document,
	filterLookup: FilterCapabilityLookup | null,
): ExportBounds | null {
	const bounds = measureElementsExport(elementIds, document, filterLookup);
	return bounds && describeByCenter(bounds);
}

/** Everything that an export of `elementIds` shows: what is inside them, the
 *  groups around them with their masks and clips, and the defs they all use. */
export function collectExportedIds(
	document: Document,
	elementIds: ReadonlySet<string>,
	filterRenderer: FilterRenderer | null,
): ReadonlySet<string> {
	const elementsMap = new Map(Object.entries(document.objects));
	resolveElementsMapAppearance(elementsMap, document);
	const ids = expandRenderFilter(elementIds, elementsMap);
	const parentById = mapChildrenToParents(elementsMap);
	for (const elementId of elementIds) {
		for (
			let id = parentById.get(elementId);
			id !== undefined;
			id = parentById.get(id)
		) {
			const group = elementsMap.get(id);
			if (!group) break;
			ids.add(id);
			const maskIds = new Set(group.mask?.elementIds);
			if (isGroup(group) && group.clipPathId) maskIds.add(group.clipPathId);
			for (const maskId of expandRenderFilter(maskIds, elementsMap)) {
				ids.add(maskId);
			}
		}
	}
	if (!filterRenderer || !document.defs) return ids;
	const visitedDefIds = new Set<string>();
	// The content of a def can be painted with other defs.
	for (let addsDefs = true; addsDefs; ) {
		const drawn = new Map(
			[...ids].flatMap((id) => {
				const element = elementsMap.get(id);
				return element ? [[id, element] as const] : [];
			}),
		);
		const { patternIds, brushIds } = collectUsedDefIds(drawn, filterRenderer);
		const newDefIds = patternIds.union(brushIds).difference(visitedDefIds);
		addsDefs = newDefIds.size > 0;
		for (const defId of newDefIds) {
			visitedDefIds.add(defId);
			const rootIds = new Set(document.defs[defId]?.rootElementIds);
			for (const id of expandRenderFilter(rootIds, elementsMap)) ids.add(id);
		}
	}
	return ids;
}

function measureElementsExport(
	elementIds: readonly string[],
	document: Document,
	filterLookup: FilterCapabilityLookup | null,
): BoundingBox | null {
	const elementsMap = new Map(Object.entries(document.objects));
	resolveElementsMapAppearance(elementsMap, document);
	const ids = expandRenderFilter(new Set(elementIds), elementsMap);

	const elements = [...ids]
		.map((id) => elementsMap.get(id))
		.filter((el): el is AnyArtObject => el != null);

	// Element bounds come out in the parent's space; the export draws the
	// subtree through every ancestor's transform, so compose them in.
	const parentById = mapChildrenToParents(elementsMap);
	const parentMatrixOf = (id: string): ElementTransform | null => {
		const element = elementsMap.get(id);
		return element
			? composeAncestorMatrix(element, elementsMap, parentById)
			: null;
	};

	const measured = elements.map((el) => {
		const base = planBoundsOf(
			el,
			elementsMap,
			filterLookup,
			undefined,
			parentMatrixOf(el.id),
		);
		return {
			bounds: filterLookup ? expandByFilters(base, el, filterLookup) : base,
		};
	});
	// An element that draws nothing, like an empty group, has no finite bounds.
	const union = unionBounds(
		measured.filter(({ bounds }) => Number.isFinite(bounds.width)),
	);
	return union && union.width > 0 && union.height > 0 ? union : null;
}

function describeByCenter({
	minX,
	minY,
	maxX,
	maxY,
}: BoundingBox): ExportBounds {
	return {
		centerX: (minX + maxX) / 2,
		centerY: (minY + maxY) / 2,
		width: maxX - minX,
		height: maxY - minY,
	};
}

import { readStoredBrushSize, readStoredBrushStroking } from "../brush/access";
import { localAppearances } from "../document/appearancePresets";
import {
	isLayerNodeLocked,
	type LayerListView,
	type LayerNodesView,
	listLayers,
} from "../document/layerTree";
import {
	type AnyArtObject,
	type BlendMode,
	type FillAppearance,
	type FillColor,
	type Filter,
	type FilterEntry,
	getContainerChildIds,
	isAppearancePresetRef,
	type Layer,
	type SolidColor,
	type StrokeAlign,
	type StrokeAppearance,
	type TextStyle,
} from "../schema";

/**
 * The StrokeAppearance painted last, which the appearance panel lists topmost
 * among the strokes, or undefined. The color palette edits this one.
 * Preset refs are ignored; callers resolve them beforehand when needed.
 */
export function getTopStroke(
	filters: readonly FilterEntry[] | undefined,
): StrokeAppearance | undefined {
	return localAppearances(filters).findLast((f) => f.processor === "stroke") as
		| StrokeAppearance
		| undefined;
}

/**
 * The FillAppearance painted last, which the appearance panel lists topmost
 * among the fills, or undefined. The color palette edits this one.
 */
export function getTopFill(
	filters: readonly FilterEntry[] | undefined,
): FillAppearance | undefined {
	return localAppearances(filters).findLast((f) => f.processor === "fill") as
		| FillAppearance
		| undefined;
}

/** Fill appearances of a filters array that paint a gradient, in stack order. */
export function getGradientFills(
	filters: readonly FilterEntry[] | undefined,
): FillAppearance[] {
	return localAppearances(filters)
		.filter((f): f is FillAppearance => f.processor === "fill")
		.filter(
			({ paramData }) =>
				paramData.params.fill.type !== "solid" &&
				paramData.params.fill.type !== "pattern",
		);
}

/**
 * The fill appearance the gradient tool edits: the gradient fill carrying
 * `targetUid`, or the first gradient fill when none carries it.
 */
export function getGradientTargetFill(
	filters: readonly FilterEntry[] | undefined,
	targetUid: string | null,
): FillAppearance | undefined {
	const fills = getGradientFills(filters);
	return fills.find((f) => f.uid === targetUid) ?? fills[0];
}

/** A copy of a filters array with the fill of the appearance `uid` replaced. */
export function replaceFillOf(
	filters: readonly FilterEntry[] | undefined,
	uid: string,
	fill: FillColor,
): FilterEntry[] {
	return (filters ?? []).map((f) =>
		!isAppearancePresetRef(f) && f.processor === "fill" && f.uid === uid
			? { ...f, paramData: { ...f.paramData, params: { fill } } }
			: f,
	);
}

export interface ExtractedAppearance {
	strokeAppearance: StrokeAppearance | null;
	fillAppearance: FillAppearance | null;
	/** All filters except "content" processor (includes stroke, fill, effects) */
	allFilters: Filter[];
	opacity: number;
	blendMode: BlendMode;
	textStyle: TextStyle | null;
	/** Solid color picked from empty area (artboard bg or black) */
	pickedColor?: SolidColor;
	/** Whether this pick was triggered by PenTool long-press */
	isLongPress?: boolean;
}

/** Extract appearance properties from an element for eyedropper copying */
export function extractAppearance(element: AnyArtObject): ExtractedAppearance {
	const strokeAppearance = getTopStroke(element.filters) ?? null;
	const fillAppearance = getTopFill(element.filters) ?? null;
	const allFilters = localAppearances(element.filters).filter(
		(f) => f.processor !== "content",
	);
	return {
		strokeAppearance,
		fillAppearance,
		allFilters,
		opacity: element.opacity,
		blendMode: element.blendMode,
		textStyle: element.type === "text" ? element.defaultStyle : null,
	};
}

/** Get the stroke width from the first enabled StrokeAppearance's brushSettings.size */
export function getStrokeWidth(
	filters: readonly FilterEntry[] | undefined,
	fallback = 1,
): number {
	const stroke = localAppearances(filters).find(
		(f) => f.processor === "stroke" && f.enabled !== false,
	) as StrokeAppearance | undefined;
	return (
		readStoredBrushSize(stroke?.paramData.params.brushSettings) ?? fallback
	);
}

/** Get the stroke placement from the first enabled StrokeAppearance's brushSettings.stroking */
export function getStrokeAlign(
	filters: readonly FilterEntry[] | undefined,
	fallback: StrokeAlign = "center",
): StrokeAlign {
	const stroke = localAppearances(filters).find(
		(f) => f.processor === "stroke" && f.enabled !== false,
	) as StrokeAppearance | undefined;
	return (
		readStoredBrushStroking(stroke?.paramData.params.brushSettings)?.align ??
		fallback
	);
}

/**
 * How far a stroke reaches from the path on its widest side. An outside-aligned
 * stroke puts the whole width on one side; inside keeps the half-width budget
 * because open subpaths in the same element still render centered.
 */
export function strokeOuterReach(width: number, align: StrokeAlign): number {
	return align === "outside" ? width : width / 2;
}

/**
 * Drop ids that are descendants of other selected containers — a container's
 * transform reaches its children, so keeping both would double-apply the change.
 */
export function filterOutContainerDescendants(
	elementIds: string[],
	objects: Record<string, AnyArtObject>,
): string[] {
	const descendantIds = new Set<string>();
	const collectDescendants = (containerId: string) => {
		const el = objects[containerId];
		for (const childId of (el && getContainerChildIds(el)) ?? []) {
			descendantIds.add(childId);
			collectDescendants(childId);
		}
	};
	for (const id of elementIds) {
		collectDescendants(id);
	}
	return elementIds.filter((id) => !descendantIds.has(id));
}

/**
 * Check if an element is effectively locked by checking:
 * 1. The element's own `locked` property
 * 2. Any ancestor group's `locked` property (walking up parentGroupMap)
 * 3. The containing layer's `locked` property, or that of a folder it sits in
 *
 * This answers whether the element may be the target of an operation. Ask it
 * once, about the target; a write the operation makes to the target's content
 * is not asked again, so a locked child follows what is done to its parent.
 */
export function isEffectivelyLocked(
	elementId: string,
	objects: Record<string, AnyArtObject>,
	layerList: LayerListView,
	parentGroupMap: Map<string, string>,
): boolean {
	const element = objects[elementId];
	if (!element) return false;
	if (element.locked) return true;

	// Walk up ancestor groups
	let parentId = parentGroupMap.get(elementId);
	while (parentId != null) {
		if (objects[parentId]?.locked) return true;
		parentId = parentGroupMap.get(parentId);
	}

	// Check the containing layer and the folders it sits in
	const layer = findLayerForElement(
		elementId,
		layerList.layerNodes,
		parentGroupMap,
	);
	return layer != null && isLayerNodeLocked(layerList, layer.id);
}

/**
 * Find the layer that contains the given element.
 * First walks up the parentGroupMap to find the top-level ancestor,
 * then finds which layer contains that ancestor in its elementIds.
 */
export function findLayerForElement(
	elementId: string,
	layerNodes: LayerNodesView,
	parentGroupMap: Map<string, string>,
): Layer | null {
	let current = elementId;
	let parentId = parentGroupMap.get(current);

	while (parentId != null) {
		current = parentId;
		parentId = parentGroupMap.get(current);
	}

	// current is now the top-level ancestor (or the element itself)
	return (
		listLayers(layerNodes).find((l) => l.elementIds.includes(current)) ?? null
	);
}

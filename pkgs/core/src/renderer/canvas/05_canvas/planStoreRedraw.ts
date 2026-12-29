import { resolveBrushRenderRequirements } from "../../../brush/access";
import { localAppearances } from "../../../document/appearancePresets";
import { hasSameContent } from "../../../document/compareElements";
import {
	type AnyArtObject,
	type BoundingBox,
	type Document,
	getContainerChildIds,
	isFilterEnabled,
	isGroup,
	isText,
	type StrokeAppearance,
	type Viewport,
} from "../../../schema";
import { expandBounds } from "../../../utils/geometry/primitives/box";
import { getVisibleWorldBounds } from "../../../utils/geometry/space/coordinates";
import type { FrameRequest } from "../../types";
import { PROGRESSIVE_BAKE_BYTES_PER_FRAME } from "../00_gpu/gpuCacheBudget";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { DeferredPicture } from "../04_scene/planKeptPictures";
import {
	type DocumentPlanStructure,
	DrawNodeMode,
	type DrawNodeTable,
	readBoundsSlot,
	type StaticDrawNode,
	type TransientPlan,
} from "../04_scene/planScene";

/**
 * Where a store texture lies on the world texel grid. World x of the left edge
 * of texel `tx` is `(originX + tx) / density`, and world y of the top edge of
 * texel `ty` is `-(originY + ty) / density`. The origin is a whole number, so
 * two placements of one density differ by whole texels.
 */
export interface StorePlacement {
	readonly originX: number;
	readonly originY: number;
	readonly width: number;
	readonly height: number;
	/** Texels per world unit. */
	readonly density: number;
}

/** What the store texture shows. The presenter keeps it between frames. */
export interface DrawnStore {
	readonly placement: StorePlacement;
	readonly documentId: string;
	readonly drawSettingsKey: string;
	readonly rasterScale: number;
	readonly defRevision: number | undefined;
	readonly artboards: Document["artboards"];
	readonly appearancePresets: Document["appearancePresets"];
	readonly customElementSharedData: Document["customElementSharedData"];
	readonly nodes: DrawnDocumentNodes;
	readonly transientNodes: DrawnNodes;
	/** Layers that a transient element made draw into a surface of their own. */
	readonly isolatedLayerIds: ReadonlySet<string>;
	/** Previews and other elements that the next frame may draw differently or
	 *  not at all without reporting a change. */
	readonly liveElementIds: ReadonlySet<string>;
	/** Whether nothing in the store waits for an image, a font, or a texture. */
	readonly isFinal: boolean;
	/** What was drawn from a picture of another density or view. */
	readonly deferredPictures: readonly DeferredPicture[];
	/** Changes reported since the store was drawn that it does not show. */
	readonly undrawnChanges: UndrawnChanges;
}

export interface UndrawnChanges {
	readonly elementIds: ReadonlySet<string>;
	/** Whether any element may have changed. */
	readonly trackingLost: boolean;
}

/** A drawn table of nodes, with the bounds they were drawn at. */
export interface DrawnNodes
	extends Pick<
		DrawNodeTable,
		| "baseNodeIndex"
		| "nodesByIndex"
		| "nodeIndexById"
		| "subtreeEndByNode"
		| "parentNodeByNode"
	> {
	/** How many of the nodes, from the first one on, are layer content. */
	readonly layerContentCount: number;
	/** A copy, because the plan structure updates its bounds in place. */
	readonly expandedWorldBoundsByNode: Float32Array;
}

export interface DrawnDocumentNodes
	extends DrawnNodes,
		Pick<DocumentPlanStructure, "rootNodes" | "layers"> {}

export interface StoreRedrawRequest {
	readonly frame: Pick<
		FrameRequest,
		| "document"
		| "strategy"
		| "changedElements"
		| "defRevision"
		| "transientElements"
		| "volatileElementIds"
		| "blitStaleComposite"
	>;
	/** The view, with its zoom in document pixels per world unit. */
	readonly viewport: Viewport;
	readonly canvasWidth: number;
	readonly canvasHeight: number;
	/** Texels kept around the view on each side. */
	readonly marginPx: number;
	readonly maxTextureDimension: number;
	/** Texels per world unit that filters and backdrop captures are made at. */
	readonly rasterScale: number;
	/** Differs whenever a setting outside the document changes the store's
	 *  pixels. */
	readonly drawSettingsKey: string;
	/** Mixing strokes whose picture is held. While a pan exposes new texels and
	 *  nothing else changed, they are drawn from it and read no backdrop. */
	readonly keptMixStrokes?: Pick<ReadonlySet<string>, "has">;
	/** Whether something that a canvas can wait for, such as a font, arrived
	 *  since the store was drawn. */
	readonly hasNewLoads?: boolean;
	/** Whether images that a canvas lacked, or drew from their previews, arrived
	 *  since the store was drawn. */
	readonly hasNewImages?: boolean;
	/** Texels per world unit of the store. Omit it to match the view. */
	readonly density?: number;
	/** Set it when what the store shows reaches past the bounds of the nodes,
	 *  as outlines of a constant width do. */
	readonly drawsPastNodeBounds?: boolean;
	/** Whether a pan shows the store as it is, even where it lacks a part of the
	 *  view, because a redraw would stall the gesture. */
	readonly holdsPanRedraw?: boolean;
}

/** A texel block to copy from the previous store into the new one. */
export interface StoreCopy {
	readonly sourceX: number;
	readonly sourceY: number;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface StoreBlitPlan {
	readonly kind: "viewport-blit";
	/** State to keep once the plan is made, whether or not the blit succeeds. */
	readonly nextStore: DrawnStore;
	readonly coversView: boolean;
}

export interface StoreDrawPlan {
	readonly kind: "redraw";
	readonly placement: StorePlacement;
	/** View to draw the store with. It is never rotated. */
	readonly storeViewport: Viewport;
	/** World rect of the texels to draw. */
	readonly cullBounds: BoundingBox;
	/** Texels to draw, null for the whole store. */
	readonly scissor: TexelRect | null;
	/** Everything outside `scissor`, held by the previous store. */
	readonly copies: readonly StoreCopy[];
	/** Texels of the new placement that the previous store did not hold. They
	 *  lie inside `scissor`. */
	readonly exposedBands: readonly TexelRect[];
	/** Mixing strokes that were planned to show their kept picture. The region
	 *  to draw does not hold the backdrop that they would read without it. */
	readonly expectedMixStrokes: ReadonlySet<string>;
	/** Elements whose filter bakes this frame must not replace, because a later
	 *  one does and draws all of their region. */
	readonly postponedRebakeIds: ReadonlySet<string>;
	/** Pass it to `buildDrawnStore` after the frame was submitted. */
	readonly drawnStore: DrawnStore;
	/** State to keep when the frame fails. */
	readonly storeIfFailed: DrawnStore | null;
}

export type StoreRedrawPlan = StoreBlitPlan | StoreDrawPlan;

/** Store sizes are rounded up to this many texels, so that a continuous zoom
 *  does not allocate a store texture every frame. */
const STORE_SIZE_QUANTUM = 128;
/** Part of the margin that the view may drift on an axis before a moved store
 *  follows it on that axis as well. Below it, the exposed part is one strip. */
const KEPT_AXIS_DRIFT_FRACTION = 0.5;
/** Snapping the store to the texel grid moves it by up to half a texel. */
const COVERAGE_TOLERANCE_TEXELS = 0.51;
/** Texels added around drawn bounds: one of antialiasing, and one for the
 *  rounding of the 32-bit bounds. */
const EDGE_TEXELS = 2;
/** Texels of the coarser raster that resampling a bake or a backdrop reaches. */
const RESAMPLE_REACH_TEXELS = 2;

type OwnersById = ReadonlyMap<string, readonly string[]>;

const NO_IDS: ReadonlySet<string> = new Set();
const NO_UNDRAWN_CHANGES: UndrawnChanges = {
	elementIds: NO_IDS,
	trackingLost: false,
};

/**
 * Decide how one live frame brings the store up to date: not at all, in one
 * rect, or as a whole. A partial redraw leaves the same pixels as a whole one
 * at the same placement: its rect holds everything that the pixels inside it
 * read, and pixels outside it do not depend on what changed.
 */
export function planStoreRedraw(
	store: DrawnStore | null,
	structure: DocumentPlanStructure,
	transient: TransientPlan,
	docCaches: Pick<DocumentCaches, "elementOwners">,
	request: StoreRedrawRequest,
): StoreRedrawPlan {
	const { frame, viewport } = request;
	const pendingStore =
		store &&
		recordUndrawnChanges(
			recordChangedSharedData(
				store,
				frame.document.customElementSharedData,
				structure,
			),
			frame.changedElements,
		);
	const isSameDocument = pendingStore?.documentId === frame.document.id;
	const liveElementIds = collectLiveElementIds(frame);
	const isCurrent =
		pendingStore !== null &&
		isSameDocument &&
		hasSameDrawSettings(pendingStore, [structure, transient], request);
	const hasContentChange =
		pendingStore !== null &&
		(pendingStore.undrawnChanges.trackingLost ||
			pendingStore.undrawnChanges.elementIds.size > 0 ||
			pendingStore.liveElementIds.size > 0 ||
			liveElementIds.size > 0);

	const ideal = computeStorePlacement(request);
	const hasSameDensity = pendingStore?.placement.density === ideal.density;
	const coversView =
		pendingStore !== null &&
		placementCoversView(pendingStore.placement, request);
	const isExact =
		isCurrent &&
		!hasContentChange &&
		hasSameDensity &&
		coversView &&
		pendingStore.isFinal &&
		pendingStore.deferredPictures.length === 0;

	const isViewportFrame =
		frame.strategy === "viewportBlit" || frame.strategy === "viewportSettle";
	if (pendingStore && isSameDocument && isViewportFrame) {
		const isHeld =
			frame.blitStaleComposite === true ||
			(request.holdsPanRedraw === true && frame.strategy === "viewportBlit");
		// While the view zooms, the store is stretched until the gesture ends.
		const isGestureBlit =
			frame.strategy === "viewportBlit" &&
			isCurrent &&
			!hasContentChange &&
			(!hasSameDensity || coversView);
		const isSettled = isExact && viewport.rotation === 0;
		if (isHeld || isGestureBlit || isSettled) {
			return {
				kind: "viewport-blit",
				nextStore: pendingStore,
				coversView,
			};
		}
	}

	const nodes: DrawnDocumentNodes = {
		...copyDrawnNodes(structure),
		rootNodes: structure.rootNodes,
		layers: structure.layers,
	};
	const transientNodes = copyDrawnNodes(transient);
	const { isolatedLayerIds, elementsMap } = transient;
	const buildPlannedStore = (
		placement: StorePlacement,
		kept: DrawnStore | null,
	): DrawnStore => ({
		placement,
		documentId: frame.document.id,
		drawSettingsKey: request.drawSettingsKey,
		rasterScale: request.rasterScale,
		defRevision: frame.defRevision,
		artboards: frame.document.artboards,
		appearancePresets: frame.document.appearancePresets,
		customElementSharedData: frame.document.customElementSharedData,
		nodes,
		transientNodes,
		isolatedLayerIds,
		liveElementIds,
		isFinal: kept?.isFinal ?? true,
		deferredPictures: kept?.deferredPictures ?? [],
		undrawnChanges: NO_UNDRAWN_CHANGES,
	});
	const planWholeRedraw = (): StoreDrawPlan => ({
		kind: "redraw",
		placement: ideal,
		storeViewport: computeStoreViewport(ideal),
		cullBounds: computeTexelWorldBounds(getWholeRect(ideal), ideal),
		scissor: null,
		copies: [],
		exposedBands: [],
		expectedMixStrokes: NO_IDS,
		postponedRebakeIds: NO_IDS,
		drawnStore: buildPlannedStore(ideal, null),
		storeIfFailed: pendingStore,
	});

	if (
		!pendingStore ||
		!isCurrent ||
		pendingStore.undrawnChanges.trackingLost ||
		// What arrived can lie anywhere in the store.
		(request.hasNewLoads && !pendingStore.isFinal) ||
		// A picture drawn from the preview of an image waits for nothing.
		request.hasNewImages ||
		!hasSameDensity ||
		viewport.rotation !== 0 ||
		request.drawsPastNodeBounds ||
		isolatedLayerIds.symmetricDifference(pendingStore.isolatedLayerIds).size >
			0 ||
		!canRedrawPartially(
			frame.strategy,
			pendingStore.isFinal,
			hasContentChange,
			pendingStore.deferredPictures.length > 0,
		)
	) {
		return planWholeRedraw();
	}

	const previous = pendingStore.placement;
	const moved =
		coversView &&
		previous.width === ideal.width &&
		previous.height === ideal.height
			? previous
			: movePlacementTowards(previous, ideal, request.marginPx);
	// A store that lies inside the previous one has nothing to add.
	const keepsPlacement =
		previous.originX <= moved.originX &&
		previous.originY <= moved.originY &&
		previous.originX + previous.width >= moved.originX + moved.width &&
		previous.originY + previous.height >= moved.originY + moved.height;
	const placement = keepsPlacement ? previous : moved;

	const changedBounds = collectChangedBounds(
		pendingStore,
		{ nodes, transientNodes },
		docCaches,
		frame.document,
		elementsMap,
		frame.transientElements?.values().map(({ element }) => element) ?? [],
		new Set([
			...pendingStore.undrawnChanges.elementIds,
			...pendingStore.liveElementIds,
			...liveElementIds,
		]),
	);
	if (!changedBounds) return planWholeRedraw();

	const wholeRect = getWholeRect(placement);
	const heldRect = intersectRects(wholeRect, {
		x: previous.originX - placement.originX,
		y: previous.originY - placement.originY,
		width: previous.width,
		height: previous.height,
	});
	if (!heldRect) return planWholeRedraw();
	const exposedBands = subtractRect(wholeRect, heldRect);

	const deferredPictures = pendingStore.deferredPictures.filter(({ bounds }) =>
		intersectRects(wholeRect, computeTexelRect(bounds, placement)),
	);
	const { selected, postponed } = selectRebakes(deferredPictures);
	const resampleReach =
		RESAMPLE_REACH_TEXELS / Math.min(request.rasterScale, placement.density);
	let dirty: TexelRect | null = exposedBands.reduce<TexelRect | null>(
		uniteRects,
		null,
	);
	for (const bounds of [
		...changedBounds,
		...selected.map((picture) => picture.bounds),
	]) {
		const rect = intersectRects(
			wholeRect,
			computeTexelRect(expandBounds(bounds, resampleReach), placement),
		);
		if (rect) dirty = uniteRects(dirty, rect);
	}
	const expectedMixStrokes = new Set<string>();
	const readRects = [structure, transient].flatMap((table) =>
		collectBackdropReadRects(
			table,
			elementsMap,
			placement,
			resampleReach,
			frame.strategy === "viewportBlit" && !hasContentChange
				? request.keptMixStrokes
				: undefined,
			expectedMixStrokes,
		),
	);
	if (!keepsPlacement) {
		// A backdrop read finds nothing past an edge of the store, so its pixels
		// depend on where the edges are.
		for (const read of readRects) {
			const visible = intersectRects(wholeRect, read);
			if (visible && !containsRect(heldRect, read)) {
				dirty = uniteRects(dirty, visible);
			}
		}
	}
	const plannedStore = buildPlannedStore(placement, {
		...pendingStore,
		deferredPictures,
	});
	if (!dirty) {
		return {
			kind: "viewport-blit",
			nextStore: plannedStore,
			coversView: true,
		};
	}

	const drawn = growToWholeBackdropReads(dirty, readRects, wholeRect);
	if (containsRect(drawn, wholeRect)) {
		return {
			...planWholeRedraw(),
			placement,
			storeViewport: computeStoreViewport(placement),
			cullBounds: computeTexelWorldBounds(wholeRect, placement),
			exposedBands,
			drawnStore: buildPlannedStore(placement, null),
		};
	}
	return {
		kind: "redraw",
		placement,
		storeViewport: computeStoreViewport(placement),
		cullBounds: computeTexelWorldBounds(drawn, placement),
		scissor: drawn,
		copies: subtractRect(wholeRect, drawn).map((rect) => ({
			...rect,
			sourceX: rect.x + placement.originX - previous.originX,
			sourceY: rect.y + placement.originY - previous.originY,
		})),
		exposedBands,
		expectedMixStrokes,
		postponedRebakeIds: new Set(postponed.map(({ elementId }) => elementId)),
		drawnStore: {
			...plannedStore,
			deferredPictures: deferredPictures.filter(({ bounds }) => {
				const rect = intersectRects(
					wholeRect,
					computeTexelRect(expandBounds(bounds, resampleReach), placement),
				);
				return rect && !containsRect(drawn, rect);
			}),
		},
		storeIfFailed: pendingStore,
	};
}

/**
 * State of the store after the frame of `plan` was submitted.
 * `deferredPictures` are those that the frame drew and left for a later one.
 */
export function buildDrawnStore(
	{ drawnStore }: StoreDrawPlan,
	result: {
		readonly isFinal: boolean;
		readonly deferredPictures: readonly DeferredPicture[];
	},
): DrawnStore {
	const { placement } = drawnStore;
	const wholeRect = getWholeRect(placement);
	const drawnIds = new Set(
		result.deferredPictures.map(({ elementId }) => elementId),
	);
	return {
		...drawnStore,
		isFinal: drawnStore.isFinal && result.isFinal,
		deferredPictures: [
			...drawnStore.deferredPictures.filter(
				({ elementId }) => !drawnIds.has(elementId),
			),
			...result.deferredPictures.filter(({ bounds }) =>
				intersectRects(wholeRect, computeTexelRect(bounds, placement)),
			),
		],
	};
}

export function computeStoreWorldBounds(
	placement: StorePlacement,
): BoundingBox {
	return computeTexelWorldBounds(getWholeRect(placement), placement);
}

/** Split what waits into the pictures that the next frame replaces within its
 *  budget and the rest. The order is kept, so that a picture never comes before
 *  one that it is made from. The first is always selected. */
function selectRebakes(deferredPictures: readonly DeferredPicture[]): {
	readonly selected: readonly DeferredPicture[];
	readonly postponed: readonly DeferredPicture[];
} {
	let bytes = 0;
	const end = deferredPictures.findIndex(({ replacedBytes }) => {
		const isPastBudget =
			bytes > 0 && bytes + replacedBytes > PROGRESSIVE_BAKE_BYTES_PER_FRAME;
		bytes += replacedBytes;
		return isPastBudget;
	});
	return end === -1
		? { selected: deferredPictures, postponed: [] }
		: {
				selected: deferredPictures.slice(0, end),
				postponed: deferredPictures.slice(end),
			};
}

function recordUndrawnChanges(
	store: DrawnStore,
	changedElements: FrameRequest["changedElements"],
): DrawnStore {
	const { elementIds, trackingLost } = store.undrawnChanges;
	if (!changedElements) {
		return trackingLost
			? store
			: { ...store, undrawnChanges: { elementIds, trackingLost: true } };
	}
	const { upserted, deleted } = changedElements;
	if (upserted.size === 0 && deleted.size === 0) return store;
	return {
		...store,
		undrawnChanges: {
			elementIds: new Set([...elementIds, ...upserted, ...deleted]),
			trackingLost,
		},
	};
}

/** Record the elements that show shared data which is not the drawn one. The
 *  data changes without its elements, as while a tool previews it. */
function recordChangedSharedData(
	store: DrawnStore,
	customElementSharedData: Document["customElementSharedData"],
	{ elementsMap }: DocumentPlanStructure,
): DrawnStore {
	if (store.customElementSharedData === customElementSharedData) return store;
	const changedIds = new Set(
		Object.keys({
			...store.customElementSharedData,
			...customElementSharedData,
		}).filter(
			(id) =>
				!hasSameContent(
					store.customElementSharedData?.[id],
					customElementSharedData?.[id],
				),
		),
	);
	if (changedIds.size === 0) return store;
	const elementIds = new Set<string>();
	for (const element of elementsMap.values()) {
		if (
			element.type === "custom" &&
			element.sharedDataId !== undefined &&
			changedIds.has(element.sharedDataId)
		) {
			elementIds.add(element.id);
		}
	}
	return recordUndrawnChanges(store, {
		upserted: elementIds,
		deleted: new Set(),
	});
}

function collectLiveElementIds({
	transientElements,
	volatileElementIds,
}: StoreRedrawRequest["frame"]): ReadonlySet<string> {
	if (!transientElements?.size) {
		return volatileElementIds?.size ? new Set(volatileElementIds) : NO_IDS;
	}
	const ids = new Set(volatileElementIds);
	for (const { element } of transientElements.values()) ids.add(element.id);
	return ids;
}

function hasSameDrawSettings(
	store: DrawnStore,
	tables: readonly DrawNodeTable[],
	{ frame, drawSettingsKey, rasterScale }: StoreRedrawRequest,
): boolean {
	const usesDefs = tables.some(
		({ usedDefIds }) =>
			usedDefIds.patternIds.size > 0 || usedDefIds.brushIds.size > 0,
	);
	return (
		store.drawSettingsKey === drawSettingsKey &&
		store.rasterScale === rasterScale &&
		hasSameContent(store.artboards, frame.document.artboards) &&
		hasSameContent(store.appearancePresets, frame.document.appearancePresets) &&
		(!usesDefs || store.defRevision === frame.defRevision)
	);
}

/** Whether the frame's reason to draw is one whose region is known. */
function canRedrawPartially(
	strategy: FrameRequest["strategy"],
	isFinal: boolean,
	hasContentChange: boolean,
	hasDeferredPictures: boolean,
): boolean {
	switch (strategy) {
		case "viewportBlit":
			return true;
		// What an unfinished store waits for can lie anywhere in it.
		case "viewportSettle":
			return isFinal;
		case "overlayOnly":
			return hasContentChange || (isFinal && hasDeferredPictures);
		case "full":
		case "fullTransformOnly":
			return hasContentChange;
	}
}

/** Placement of a store that is centered on the view. */
function computeStorePlacement({
	viewport,
	canvasWidth,
	canvasHeight,
	marginPx,
	maxTextureDimension,
	density: requestedDensity = viewport.zoom,
}: StoreRedrawRequest): StorePlacement {
	const visible = getVisibleWorldBounds(viewport, canvasWidth, canvasHeight);
	const density = Math.min(
		requestedDensity,
		maxTextureDimension / visible.width,
		maxTextureDimension / visible.height,
	);
	const computeSize = (worldSize: number): number => {
		const viewTexels = Math.max(1, Math.ceil(worldSize * density - 1e-6));
		const padded =
			marginPx > 0
				? Math.ceil((viewTexels + marginPx * 2) / STORE_SIZE_QUANTUM) *
					STORE_SIZE_QUANTUM
				: viewTexels;
		// One more texel covers what the snap to the grid moves away.
		return Math.min(padded + 1, maxTextureDimension);
	};
	const width = computeSize(visible.width);
	const height = computeSize(visible.height);
	return {
		originX: Math.round(viewport.x * density - width / 2),
		originY: Math.round(-viewport.y * density - height / 2),
		width,
		height,
		density,
	};
}

/** `ideal`, kept at `previous` on each axis that has not drifted far. */
function movePlacementTowards(
	previous: StorePlacement,
	ideal: StorePlacement,
	marginPx: number,
): StorePlacement {
	const maxDrift = marginPx * KEPT_AXIS_DRIFT_FRACTION;
	const keepsX =
		previous.width === ideal.width &&
		Math.abs(ideal.originX - previous.originX) < maxDrift;
	const keepsY =
		previous.height === ideal.height &&
		Math.abs(ideal.originY - previous.originY) < maxDrift;
	return {
		...ideal,
		originX: keepsX ? previous.originX : ideal.originX,
		originY: keepsY ? previous.originY : ideal.originY,
	};
}

function placementCoversView(
	{ originX, originY, width, height, density }: StorePlacement,
	{ viewport, canvasWidth, canvasHeight }: StoreRedrawRequest,
): boolean {
	const visible = getVisibleWorldBounds(viewport, canvasWidth, canvasHeight);
	const slack = COVERAGE_TOLERANCE_TEXELS;
	return (
		visible.left * density >= originX - slack &&
		visible.right * density <= originX + width + slack &&
		-visible.top * density >= originY - slack &&
		-visible.bottom * density <= originY + height + slack
	);
}

function computeStoreViewport({
	originX,
	originY,
	width,
	height,
	density,
}: StorePlacement): Viewport {
	return {
		x: (originX + width / 2) / density,
		y: -(originY + height / 2) / density,
		zoom: density,
		rotation: 0,
	};
}

function copyDrawnNodes(table: DrawNodeTable): DrawnNodes {
	return {
		baseNodeIndex: table.baseNodeIndex,
		nodesByIndex: table.nodesByIndex,
		nodeIndexById: table.nodeIndexById,
		subtreeEndByNode: table.subtreeEndByNode,
		parentNodeByNode: table.parentNodeByNode,
		layerContentCount: table.maskContentStartIndex - table.baseNodeIndex,
		expandedWorldBoundsByNode: table.expandedWorldBoundsByNode,
	};
}

/**
 * World bounds, before and after, of everything whose pixels differ between
 * the two node lists. Null when the region of a change is not known.
 */
function collectChangedBounds(
	drawn: Pick<DrawnStore, "nodes" | "transientNodes">,
	current: Pick<DrawnStore, "nodes" | "transientNodes">,
	docCaches: Pick<DocumentCaches, "elementOwners">,
	document: Pick<Document, "objects">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	transientElements: Iterable<AnyArtObject>,
	changedIds: ReadonlySet<string>,
): BoundingBox[] | null {
	const movedIds = collectMovedNodeIds(drawn.nodes, current.nodes, elementsMap);
	if (!movedIds) return null;

	const bounds: BoundingBox[] = [];
	const affectedIds = new Set([...changedIds, ...movedIds]);
	if (affectedIds.size === 0) return bounds;
	const ownerMaps = [
		getDocumentOwners(docCaches, document, current.nodes),
		collectOwnersById(current.transientNodes.nodesByIndex, transientElements),
	].filter(({ size }) => size > 0);
	const addOwners = (id: string): boolean => {
		let hasOwners = false;
		for (const ownersById of ownerMaps) {
			const owners = ownersById.get(id);
			for (const owner of owners ?? []) affectedIds.add(owner);
			hasOwners ||= owners !== undefined;
		}
		return hasOwners;
	};
	const tables = [drawn, current].flatMap(({ nodes, transientNodes }) => [
		nodes,
		transientNodes,
	]);

	// The set grows while it is walked, and each id is visited once.
	for (const id of affectedIds) {
		let isLocated = addOwners(id);
		for (const table of tables) {
			const nodeIndex = table.nodeIndexById.get(id);
			if (nodeIndex === undefined) continue;
			const { baseNodeIndex, nodesByIndex, parentNodeByNode } = table;
			const row = nodeIndex - baseNodeIndex;
			if (row < table.layerContentCount) {
				isLocated = true;
				const nodeBounds = readBoundsSlot(table.expandedWorldBoundsByNode, row);
				if (nodeBounds) bounds.push(nodeBounds);
			}
			for (
				let ancestor = parentNodeByNode[row];
				ancestor >= 0;
				ancestor = parentNodeByNode[ancestor - baseNodeIndex]
			) {
				const node = nodesByIndex[ancestor - baseNodeIndex];
				const ancestorId = getNodeId(node);
				if (drawsChildrenAsOnePicture(node, elementsMap)) {
					affectedIds.add(ancestorId);
					isLocated = true;
				}
				if (addOwners(ancestorId)) isLocated = true;
			}
			if (ownerMaps.length === 0) continue;
			const lastRow = table.subtreeEndByNode[row] - baseNodeIndex;
			for (let child = row + 1; child <= lastRow; child++) {
				addOwners(getNodeId(nodesByIndex[child]));
			}
		}
		if (!isLocated) return null;
	}
	return bounds;
}

/**
 * Layer content that was added, removed, or drawn at other bounds, whatever
 * the reported changes say. Null when the draw order or a layer changed.
 */
function collectMovedNodeIds(
	drawn: DrawnDocumentNodes,
	current: DrawnDocumentNodes,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): string[] | null {
	const moved: string[] = [];
	// Children report their own move, unless the container makes one picture
	// of them.
	const addMoved = (node: StaticDrawNode): void => {
		if (
			node.kind === "element" ||
			drawsChildrenAsOnePicture(node, elementsMap)
		) {
			moved.push(getNodeId(node));
		}
	};
	if (drawn.layers !== current.layers && !hasSameLayers(drawn, current)) {
		return null;
	}
	if (drawn.nodesByIndex === current.nodesByIndex) {
		if (drawn.expandedWorldBoundsByNode === current.expandedWorldBoundsByNode)
			return moved;
		for (let index = 0; index < current.layerContentCount; index++) {
			if (!hasSameBounds(drawn, index, current, index)) {
				addMoved(current.nodesByIndex[index]);
			}
		}
		return moved;
	}

	let lastDrawnIndex = -1;
	for (let index = 0; index < current.layerContentCount; index++) {
		const node = current.nodesByIndex[index];
		const drawnIndex = drawn.nodeIndexById.get(getNodeId(node));
		if (drawnIndex === undefined || drawnIndex >= drawn.layerContentCount) {
			addMoved(node);
			continue;
		}
		if (drawnIndex < lastDrawnIndex) return null;
		lastDrawnIndex = drawnIndex;
		if (!hasSameBounds(drawn, drawnIndex, current, index)) addMoved(node);
	}
	for (let index = 0; index < drawn.layerContentCount; index++) {
		const id = getNodeId(drawn.nodesByIndex[index]);
		const currentIndex = current.nodeIndexById.get(id);
		if (
			currentIndex === undefined ||
			currentIndex >= current.layerContentCount
		) {
			moved.push(id);
		}
	}
	return moved;
}

/** Whether both draw the same layers, with no element moved between them. */
function hasSameLayers(
	drawn: DrawnDocumentNodes,
	current: DrawnDocumentNodes,
): boolean {
	if (drawn.layers.length !== current.layers.length) return false;
	const drawnLayerByRootId = new Map<string, string>();
	for (const [index, layer] of drawn.layers.entries()) {
		const other = current.layers[index];
		if (
			layer.layerId !== other.layerId ||
			layer.opacity !== other.opacity ||
			layer.blendMode !== other.blendMode ||
			layer.requiresLayerIsolation !== other.requiresLayerIsolation
		) {
			return false;
		}
		for (let i = layer.rootStartIndex; i < layer.rootEndIndex; i++) {
			drawnLayerByRootId.set(getNodeId(drawn.rootNodes[i]), layer.layerId);
		}
	}
	for (const { layerId, rootStartIndex, rootEndIndex } of current.layers) {
		for (let i = rootStartIndex; i < rootEndIndex; i++) {
			const drawnLayerId = drawnLayerByRootId.get(
				getNodeId(current.rootNodes[i]),
			);
			if (drawnLayerId !== undefined && drawnLayerId !== layerId) return false;
		}
	}
	return true;
}

/** Owners in the document. They are collected once until it changes. */
function getDocumentOwners(
	{ elementOwners }: Pick<DocumentCaches, "elementOwners">,
	{ objects }: Pick<Document, "objects">,
	{ nodesByIndex }: DrawnNodes,
): OwnersById {
	const known = elementOwners.get(objects);
	if (known?.nodesByIndex === nodesByIndex) return known.ownersById;
	const ownersById = collectOwnersById(nodesByIndex, Object.values(objects));
	elementOwners.set(objects, { nodesByIndex, ownersById });
	return ownersById;
}

/** The elements drawn from each element other than as a plain group child. */
function collectOwnersById(
	nodes: readonly StaticDrawNode[],
	elements: Iterable<AnyArtObject>,
): OwnersById {
	const ownersById = new Map<string, string[]>();
	const addOwner = (sourceId: string, ownerId: string): void => {
		const owners = ownersById.get(sourceId);
		if (owners) owners.push(ownerId);
		else ownersById.set(sourceId, [ownerId]);
	};
	for (const node of nodes) {
		for (const id of node.dependencyIds) addOwner(id, getNodeId(node));
	}
	for (const element of elements) {
		if (element.type === "path" || isGroup(element)) continue;
		for (const id of getContainerChildIds(element) ?? []) {
			addOwner(id, element.id);
		}
		if (!isText(element)) continue;
		if (element.clipPathId) addOwner(element.clipPathId, element.id);
		if (element.axisBinding) {
			addOwner(element.axisBinding.pathObjectId, element.id);
		}
		const nextTextId = element.flow?.nextTextElementId;
		if (nextTextId) {
			addOwner(element.id, nextTextId);
			addOwner(nextTextId, element.id);
		}
	}
	return ownersById;
}

/** Whether a change of one child can alter pixels anywhere in the container. */
function drawsChildrenAsOnePicture(
	node: StaticDrawNode,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	return (
		node.kind === "container" &&
		(node.requiresIsolation ||
			node.knockout ||
			node.hasBackdropDependency ||
			(elementsMap.get(node.groupId)?.filters?.length ?? 0) > 0)
	);
}

/**
 * Texel rects that hold a node reading the picture beneath it together with
 * all it reads. They can reach past the store.
 */
function collectBackdropReadRects(
	table: DrawNodeTable,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	placement: StorePlacement,
	resampleReach: number,
	keptMixStrokes: Pick<ReadonlySet<string>, "has"> | undefined,
	/** Receives the strokes that are left out for their kept picture. */
	expectedMixStrokes: Set<string>,
): TexelRect[] {
	const rects: TexelRect[] = [];
	const { baseNodeIndex, maskContentStartIndex, nodesByIndex } = table;
	const layerContentCount = maskContentStartIndex - baseNodeIndex;
	for (let index = 0; index < layerContentCount; index++) {
		// A node that only blends reads no texel but the one it draws.
		if (table.unculledDrawModeByNode[index] !== DrawNodeMode.BackdropBreak)
			continue;
		const node = nodesByIndex[index];
		const bounds = readBoundsSlot(table.expandedWorldBoundsByNode, index);
		if (!bounds) continue;
		const element = elementsMap.get(getNodeId(node));
		if (
			element &&
			keptMixStrokes?.has(element.id) &&
			readsBackdropOnlyByMixing(element)
		) {
			expectedMixStrokes.add(element.id);
			continue;
		}
		const reach = computeBackdropReach(node, element, bounds);
		if (reach === null) continue;
		rects.push(
			computeTexelRect(expandBounds(bounds, reach + resampleReach), placement),
		);
	}
	return rects;
}

/** Whether a mixing brush is all that makes the element read its backdrop. */
function readsBackdropOnlyByMixing(element: AnyArtObject): boolean {
	return localAppearances(element.filters).every((filter) => {
		if (!isFilterEnabled(filter)) return true;
		if (filter.processor === "fill" || filter.processor === "content") {
			return true;
		}
		if (filter.processor !== "stroke") return false;
		const brush = (filter as StrokeAppearance).paramData.params.brushSettings;
		return !brush || !resolveBrushRenderRequirements(brush).backdropBlurEnabled;
	});
}

/**
 * How far past its own bounds a node reads the picture beneath it, null when
 * each pixel reads only the one beneath, as a blend mode does.
 */
function computeBackdropReach(
	{ backdropSampleDistance }: StaticDrawNode,
	element: AnyArtObject | undefined,
	{ width, height }: BoundingBox,
): number | null {
	let filterCount = 0;
	let hasReadingBrush = false;
	for (const filter of localAppearances(element?.filters)) {
		if (!isFilterEnabled(filter)) continue;
		if (filter.processor === "fill" || filter.processor === "content") continue;
		if (filter.processor !== "stroke") {
			filterCount++;
			continue;
		}
		const brush = (filter as StrokeAppearance).paramData.params.brushSettings;
		if (!brush) continue;
		const { mixingEnabled, backdropBlurEnabled } =
			resolveBrushRenderRequirements(brush);
		hasReadingBrush ||= mixingEnabled || backdropBlurEnabled;
	}
	if (filterCount === 0 && !hasReadingBrush && backdropSampleDistance === 0) {
		return null;
	}
	if (
		filterCount === 1 &&
		!hasReadingBrush &&
		backdropSampleDistance > 0 &&
		Number.isFinite(backdropSampleDistance)
	) {
		return backdropSampleDistance;
	}
	// The planned distance is the longest of the filters, measured without the
	// size of the element. A filter that reads across the whole element plans
	// none.
	const plannedReach = Number.isFinite(backdropSampleDistance)
		? backdropSampleDistance * filterCount
		: 0;
	return plannedReach + Math.hypot(width, height);
}

/** `dirty`, grown until it holds every backdrop read that it touches. */
function growToWholeBackdropReads(
	dirty: TexelRect,
	readRects: readonly TexelRect[],
	wholeRect: TexelRect,
): TexelRect {
	let grown = dirty;
	let pending = readRects.flatMap((rect) => {
		const visible = intersectRects(rect, wholeRect);
		return visible ? [visible] : [];
	});
	while (true) {
		const untouched: TexelRect[] = [];
		for (const rect of pending) {
			if (intersectRects(grown, rect)) grown = uniteRects(grown, rect);
			else untouched.push(rect);
		}
		if (untouched.length === pending.length) return grown;
		pending = untouched;
	}
}

function getNodeId(node: StaticDrawNode): string {
	return node.kind === "container" ? node.groupId : node.elementId;
}

function hasSameBounds(
	a: DrawnNodes,
	aIndex: number,
	b: DrawnNodes,
	bIndex: number,
): boolean {
	for (let i = 0; i < 4; i++) {
		if (
			!Object.is(
				a.expandedWorldBoundsByNode[aIndex * 4 + i],
				b.expandedWorldBoundsByNode[bIndex * 4 + i],
			)
		) {
			return false;
		}
	}
	return true;
}

function getWholeRect({ width, height }: StorePlacement): TexelRect {
	return { x: 0, y: 0, width, height };
}

/** Texels that something drawn in `bounds` can touch, not cut at the store. */
function computeTexelRect(
	{ minX, minY, maxX, maxY }: BoundingBox,
	{ originX, originY, density }: StorePlacement,
): TexelRect {
	const x = Math.floor(minX * density) - originX - EDGE_TEXELS;
	const y = Math.floor(-maxY * density) - originY - EDGE_TEXELS;
	return {
		x,
		y,
		width: Math.ceil(maxX * density) - originX + EDGE_TEXELS - x,
		height: Math.ceil(-minY * density) - originY + EDGE_TEXELS - y,
	};
}

function computeTexelWorldBounds(
	{ x, y, width, height }: TexelRect,
	{ originX, originY, density }: StorePlacement,
): BoundingBox {
	return {
		minX: (originX + x) / density,
		minY: -(originY + y + height) / density,
		maxX: (originX + x + width) / density,
		maxY: -(originY + y) / density,
		width: width / density,
		height: height / density,
	};
}

function intersectRects(a: TexelRect, b: TexelRect): TexelRect | null {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);
	if (right <= x || bottom <= y) return null;
	return { x, y, width: right - x, height: bottom - y };
}

function uniteRects(a: TexelRect | null, b: TexelRect): TexelRect {
	if (!a) return b;
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(a.x + a.width, b.x + b.width) - x,
		height: Math.max(a.y + a.height, b.y + b.height) - y,
	};
}

function containsRect(outer: TexelRect, inner: TexelRect): boolean {
	return (
		outer.x <= inner.x &&
		outer.y <= inner.y &&
		outer.x + outer.width >= inner.x + inner.width &&
		outer.y + outer.height >= inner.y + inner.height
	);
}

/** The parts of `rect` outside `hole`, which lies inside it. */
function subtractRect(rect: TexelRect, hole: TexelRect): TexelRect[] {
	const right = rect.x + rect.width;
	const bottom = rect.y + rect.height;
	const holeRight = hole.x + hole.width;
	const holeBottom = hole.y + hole.height;
	return [
		{ x: rect.x, y: rect.y, width: rect.width, height: hole.y - rect.y },
		{
			x: rect.x,
			y: holeBottom,
			width: rect.width,
			height: bottom - holeBottom,
		},
		{ x: rect.x, y: hole.y, width: hole.x - rect.x, height: hole.height },
		{
			x: holeRight,
			y: hole.y,
			width: right - holeRight,
			height: hole.height,
		},
	].filter(({ width, height }) => width > 0 && height > 0);
}

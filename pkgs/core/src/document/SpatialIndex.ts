import { subscribeKey } from "valtio/vanilla/utils";
import {
	type AnyArtObject,
	type Artboard,
	type BlendObject,
	type BoundingBox,
	type CompoundPath,
	type CubicBezierSegment,
	type Document,
	type ElementTransform,
	expandArtboardToBleed,
	type Filter,
	getArtboardBounds,
	getContainerChildIds,
	getTransform,
	IDENTITY_TRANSFORM,
	type ImageObject,
	isAppearancePresetRef,
	isBlend,
	isCompoundPath,
	isContainer,
	isGroup,
	isIdentityTransform,
	isMesh,
	isPath,
	isRepeat,
	type Layer,
	type MeshArtObject,
	type Path,
	type RepeatObject,
	type TextElement,
} from "../schema";
import {
	findLayerForElement,
	isEffectivelyLocked,
} from "../utils/elementQuery";
import {
	calculateElementBounds,
	calculateLocalElementBounds,
	calculatePlacedBounds,
	calculateRepeatSourceUnion,
	type LocalBoundsCache,
	type WorldBoundsCache,
} from "../utils/geometry/elementBounds";
import {
	computeBlendIntermediates,
	resolveBlendSourcePath,
	resolveBlendSpinePath,
} from "../utils/geometry/generate/blendInterpolation";
import { bakeCompoundPathSegments } from "../utils/geometry/generate/compoundBake";
import {
	computeRepeatInstances,
	repeatGridRegion,
} from "../utils/geometry/generate/repeatInstances";
import { calculateSegmentListTightBounds } from "../utils/geometry/measure/pathBounds";
import {
	boundsArea,
	boundsIntersectionArea,
	boundsIntersectionBox,
	brandLocalBBox,
	brandWorldBBox,
	expandBounds,
	type LocalBBox,
	unionBounds,
	type WorldBBox,
} from "../utils/geometry/primitives/box";
import {
	doesPathIntersectRect,
	isPointInPath,
	isPointNearSegments,
	isPointOnPath,
} from "../utils/geometry/query/hitTest";
import { Quadtree } from "../utils/geometry/query/Quadtree";
import { createMeshWarpInverse } from "../utils/geometry/reshape/meshWarp";
import {
	type Affine2D,
	affineToElementTransform,
	composeAffine,
	elementTransformToAffine,
} from "../utils/geometry/space/affine";
import {
	asLocalCoord,
	composeAncestorMatrix,
	composeTransforms,
	inverseTransformPoint,
	type LocalCoord,
	placeElement,
	transformBounds,
	transformLinearMatrix,
	type WorldBezierSegment,
} from "../utils/geometry/space/coordinates";
import {
	resolveSelectionFrame,
	type SelectionFrame,
} from "../utils/geometry/space/selectionFrame";
import {
	getWorldSegments,
	toWorldPath,
	transformSegmentsToWorld,
} from "../utils/geometry/space/worldSegments";
import {
	type AppearancePresetMap,
	createAppearancePresetsMap,
	resolveElementAppearance,
} from "./appearancePresets";
import { ClipPathStrokeCache } from "./clipPathStroke";
import type { EditingScope } from "./editingScope";
import { resolveAppearancePasses } from "./elementGeometry/appearancePasses";
import { CompoundPathCache } from "./elementGeometry/CompoundPathCache";
import type { FilterCapabilityLookup } from "./elementGeometry/filterCapabilities";
import { calculatePreFilteredElementBounds } from "./elementGeometry/filteredBounds";
import {
	filterGroupPassThroughChildren,
	groupContainsText,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
	resolveGroupPathUnion,
} from "./elementGeometry/groupGeometry";
import {
	findGuideOwner,
	guideLocalOutlines,
} from "./elementGeometry/guideOutlines";
import {
	buildImageRoundedOutline,
	hasImageCornerRadius,
	resolveImageGeometry,
} from "./elementGeometry/imageGeometry";
import {
	childPreFilters,
	geometryFilters,
	resolveCompoundDrawnShape,
	resolvePathGeometryVariants,
	subtreeHasPreFilter,
	withInheritedPreFilters,
} from "./elementGeometry/preFilters";
import { collectLayersInDrawOrder, findLayer, listLayers } from "./layerTree";
import type { ObjectsChangeDelta } from "./objectsChangeDelta";

/** Map a point through the inverse of an affine, or null when non-invertible. */
function inverseAffinePoint(
	m: Affine2D,
	x: number,
	y: number,
): { x: number; y: number } | null {
	const det = m.a * m.d - m.b * m.c;
	if (Math.abs(det) < 1e-12) return null;
	const dx = x - m.e;
	const dy = y - m.f;
	return {
		x: (m.d * dx - m.c * dy) / det,
		y: (-m.b * dx + m.a * dy) / det,
	};
}

export interface SnapLine {
	/** "horizontal" = horizontal line at aligned Y, "vertical" = vertical line at aligned X */
	axis: "horizontal" | "vertical";
	/** Snap position (world coordinates) */
	position: number;
	/** Line drawing extent start (perpendicular axis) */
	extentMin: number;
	/** Line drawing extent end */
	extentMax: number;
}

export interface SnapResult {
	deltaX: number;
	deltaY: number;
	snapLines: SnapLine[];
}

/** An element found at a point, with `depth` counting the listed containers above it. */
export interface ElementHit {
	element: AnyArtObject;
	depth: number;
}

/** Which elements a point query lists besides leaves. */
interface HitListingRule {
	/** Whether a container is listed ahead of its children. */
	listsContainer: (container: AnyArtObject) => boolean;
	listsGuides: boolean;
	/**
	 * Whether the shape a clip group clips with is listed where only its fill
	 * is, which is never painted. Where its stroke is, it is always listed.
	 */
	listsClipShapes: boolean;
}

const WORLD_BOUNDS: BoundingBox = {
	minX: -1_000_000,
	minY: -1_000_000,
	maxX: 1_000_000,
	maxY: 1_000_000,
	width: 2_000_000,
	height: 2_000_000,
};

export class SpatialIndex {
	private static readonly SNAP_THRESHOLD_PX = 6;

	private layerQuadtrees = new Map<string, Quadtree<AnyArtObject>>();
	private artboardQuadtree = new Quadtree<Artboard>(WORLD_BOUNDS);
	private boundsCache: WorldBoundsCache = new Map();

	/**
	 * Companion to boundsCache holding local (pre-own-transform) bounds.
	 * Text entries hold the precise layout bounds pushed via setTextBounds;
	 * the synchronous text estimate is too rough for bbox/hit-test consumers.
	 * Entries MUST be dropped wherever the matching boundsCache entry is
	 * dropped so both caches share one invalidation discipline.
	 */
	private localBoundsCache: LocalBoundsCache = new Map();
	private readonly clipPathStrokeCache = new ClipPathStrokeCache();

	/** Memoized inverse warp per mesh; see getMeshWarpInverse. */
	private meshInverseCache = new Map<
		string,
		{ fingerprint: string; inverse: ReturnType<typeof createMeshWarpInverse> }
	>();

	/** Reverse index: childId → parentGroupId for O(1) parent lookup. */
	/**
	 * Injected precise hit test for axis-bound texts (path + glyph ink instead
	 * of the AABB). Lives in the typography layer; wired by the engine facade.
	 * Returns null to fall back to the bounds test.
	 */
	private textHitTester:
		| ((
				element: TextElement,
				x: number,
				y: number,
				tolerance: number,
		  ) => boolean | null)
		| null = null;

	public setTextHitTester(fn: SpatialIndex["textHitTester"]): void {
		this.textHitTester = fn;
	}

	/**
	 * Injected filter handlers, so hit tests see paths and images the way
	 * geometry filters deform them at render time. Wired by the engine facade;
	 * without it hit tests use the stored geometry.
	 */
	private filterHandlers: FilterCapabilityLookup | null = null;

	/** Deformed outlines per element; see resolveDeformedGeometries. */
	private compoundPathCache = new CompoundPathCache();

	private deformedGeometryCache = new WeakMap<
		AnyArtObject,
		{
			inheritedPreFilters: readonly Filter[];
			presets: Document["appearancePresets"];
			geometries: CubicBezierSegment[][] | null;
		}
	>();

	public setFilterLookup(lookup: FilterCapabilityLookup): void {
		this.filterHandlers = lookup;
	}

	/**
	 * Whether every guide counts as locked. This is a view preference of the
	 * local user, so it lives here instead of in the document.
	 */
	private guidesLocked = false;

	public setGuidesLocked(locked: boolean): void {
		this.guidesLocked = locked;
	}

	public isGuidesLocked(): boolean {
		return this.guidesLocked;
	}

	private parentGroupMap = new Map<string, string>();

	/** Cached elementsMap (preset refs resolved); rebuilt when document.objects or appearancePresets change. */
	private cachedElementsMap: Map<string, AnyArtObject> | null = null;
	private cachedObjectsRef: Record<string, AnyArtObject> | null = null;
	private cachedPresetsRef: Document["appearancePresets"] | null = null;
	private cachedPresets: AppearancePresetMap = new Map();

	private unsubscribes: Array<() => void> = [];

	public constructor(
		private store: { document: Document; editingScopeStack: EditingScope[] },
	) {}

	/**
	 * Subscribe to store.document reference changes and auto-rebuild all indices.
	 * Uses notifyInSync so the rebuild fires synchronously during the assignment,
	 * before control returns to the caller.
	 */
	public start(): void {
		if (this.unsubscribes.length > 0) return;
		this.unsubscribes.push(
			subscribeKey(
				this.store,
				"document",
				() => {
					this.rebuildAllIndices();
				},
				true,
			),
		);
	}

	public stop(): void {
		for (const unsub of this.unsubscribes) unsub();
		this.unsubscribes = [];
	}

	// ===== Bounds Cache =====

	/**
	 * Returns cached bounds if available; otherwise calculates, caches, and returns them.
	 * If element is not provided, it is looked up from the store.
	 */
	public getBounds(
		elementId: string,
		element?: AnyArtObject,
	): WorldBBox | null {
		const cached = this.boundsCache.get(elementId);
		if (cached) return cached;

		const el = element ?? this.findElement(elementId);
		if (!el) return null;

		const elementsMap = this.getElementsMapCached();
		const bounds = calculateElementBounds(
			this.resolveAppearance(el),
			elementsMap,
			this.localBoundsCache,
		);
		this.boundsCache.set(elementId, bounds);
		return bounds;
	}

	/** Local bounds of an element: the measured layout for a text that has one. */
	public getLocalBounds(elementId: string): LocalBBox | null {
		const element = this.findElement(elementId);
		if (!element) return null;
		return calculateLocalElementBounds(
			this.resolveAppearance(element),
			this.getElementsMapCached(),
			this.localBoundsCache,
		);
	}

	/**
	 * Returns element bounds in world space, composing the full ancestor group transform chain.
	 * For top-level elements (no parent group), identical to getBounds().
	 */
	public getWorldBounds(elementId: string): WorldBBox | null {
		const ancestorT = this.resolveWorldTransform(elementId);
		if (isIdentityTransform(ancestorT)) return this.getBounds(elementId);

		const el = this.findElement(elementId);
		if (!el) return null;

		return calculatePlacedBounds(
			el,
			composeTransforms(ancestorT, getTransform(el)),
			this.getElementsMapCached(),
			this.localBoundsCache,
		);
	}

	/**
	 * World-space outline segments of a path element as actually drawn, for
	 * selection overlays. Ancestor transforms are applied (see
	 * resolveWorldTransform), so the outline tracks the rendered shape. Returns
	 * null for non-path/empty geometry.
	 */
	public getElementWorldSegments(
		elementId: string,
	): WorldBezierSegment[] | null {
		const el = this.findElement(elementId);
		if (!el || !isPath(el) || el.segments.length === 0) return null;
		return getWorldSegments(
			el,
			this.getAncestorTransform(elementId) ?? undefined,
		);
	}

	/**
	 * World-space extent of an element's own shape, which the selection frame
	 * encloses (see geometryBoundsUnder). Returns null when nothing has a shape.
	 */
	public getWorldGeometryBounds(elementId: string): WorldBBox | null {
		const el = this.findElement(elementId);
		if (!el) return null;
		const bounds = this.geometryBoundsUnder(
			el,
			composeTransforms(
				this.resolveWorldTransform(elementId),
				getTransform(el),
			),
		);
		return bounds ? brandWorldBBox(bounds) : null;
	}

	/**
	 * The same extent in the element's own space: the box its frame encloses.
	 * Returns null when nothing has a shape.
	 */
	public getLocalGeometryBounds(elementId: string): LocalBBox | null {
		const el = this.findElement(elementId);
		if (!el) return null;
		const bounds = this.geometryBoundsUnder(el, IDENTITY_TRANSFORM);
		return bounds ? brandLocalBBox(bounds) : null;
	}

	/**
	 * The box a fill appearance spans in the element's own space: what it
	 * paints once geometry filters have reshaped it, without the stroke. Fills
	 * that draw no outline of their own span the element's shape.
	 */
	public getFillBounds(elementId: string, fillUid: string): LocalBBox | null {
		const el = this.findElement(elementId);
		if (!el) return null;
		const inherited = this.collectInheritedPreFilters(elementId);
		let drawn: Path | undefined;
		if (isPath(el)) {
			drawn = withInheritedPreFilters(this.resolveAppearance(el), inherited);
		} else if (isCompoundPath(el)) {
			drawn = this.resolveCompoundDrawnShape(el, inherited)?.path;
		}
		const pass =
			drawn &&
			resolveAppearancePasses(
				drawn,
				this.filterHandlers ?? NO_FILTER_HANDLERS,
			).find(({ appearance }) => appearance.uid === fillUid);
		const bounds =
			pass &&
			calculateSegmentListTightBounds(
				transformSegmentsToWorld(pass.path.segments, IDENTITY_TRANSFORM),
			);
		return bounds
			? brandLocalBBox(bounds)
			: this.getLocalGeometryBounds(elementId);
	}

	/** The transform that places an element's own space in the world. */
	public getElementWorldMatrix(elementId: string): ElementTransform | null {
		const el = this.findElement(elementId);
		if (!el) return null;
		return composeTransforms(
			this.resolveWorldTransform(elementId),
			getTransform(el),
		);
	}

	/**
	 * The frame a single selected element is handled through: the box around
	 * its own shape, placed by its world matrix. Null when nothing has a shape.
	 */
	public getElementFrame(elementId: string): SelectionFrame | null {
		const bounds = this.getLocalGeometryBounds(elementId);
		const matrix = this.getElementWorldMatrix(elementId);
		return bounds && matrix ? { bounds, matrix, elementId } : null;
	}

	/** The frame a selection of these elements is handled through. */
	public getSelectionFrame(
		elementIds: readonly string[],
	): SelectionFrame | null {
		return resolveSelectionFrame(
			elementIds,
			(id) => this.getElementFrame(id),
			(id) => this.getWorldGeometryBounds(id),
		);
	}

	/**
	 * World-space path of a path element with segment metadata preserved
	 * (isMoved/isClosed — required by text axis binding to classify and walk
	 * subpaths). Returns null for non-path/empty geometry.
	 */
	public getElementWorldPath(elementId: string): Path | null {
		const el = this.findElement(elementId);
		if (!el || !isPath(el) || el.segments.length === 0) return null;
		return toWorldPath(el, this.getAncestorTransform(elementId) ?? undefined);
	}

	/**
	 * The chain a container's children are placed under, or null when the container is not in the document.
	 */
	public getChildrenMatrix(containerId: string): ElementTransform | null {
		const elementsMap = this.getElementsMapCached();
		const container = elementsMap.get(containerId);
		if (!container) return null;
		return placeElement(
			composeAncestorMatrix(container, elementsMap, this.parentGroupMap),
			container,
		);
	}

	/**
	 * Returns the composed ancestor transform chain for the given element.
	 * Returns null if the element has no parent group or the transform is identity.
	 */
	public getAncestorTransform(elementId: string): ElementTransform | null {
		const t = this.resolveWorldTransform(elementId);
		return isIdentityTransform(t) ? null : t;
	}

	/** Explicitly set bounds, e.g. after applying a move/resize delta. */
	public setBounds(elementId: string, bounds: WorldBBox): void {
		this.boundsCache.set(elementId, bounds);

		// Sync quadtree entry so hit-testing uses the same bounds as the cache
		const element = this.findElement(elementId);
		if (!element) return;

		for (const [, quadtree] of this.layerQuadtrees) {
			if (quadtree.remove(elementId)) {
				this.insertIntoQuadtree(quadtree, element, bounds);
				break;
			}
		}
	}

	/**
	 * Store precise text bounds computed asynchronously by the text layout
	 * engine. `worldBounds` has the element's own transform applied;
	 * `localBounds` is the pre-transform box in the same space as
	 * calculateLocalElementBounds. Ancestor container bounds were computed
	 * from the rough synchronous text estimate, so recalculate them here.
	 */
	public setTextBounds(
		elementId: string,
		worldBounds: WorldBBox,
		localBounds: LocalBBox,
	): void {
		this.setMultipleTextBounds(
			new Map([[elementId, { worldBounds, localBounds }]]),
		);
	}

	/** `setTextBounds` for many texts. A container that holds several of them is
	 *  measured once. */
	public setMultipleTextBounds(
		boundsById: ReadonlyMap<
			string,
			{ readonly worldBounds: WorldBBox; readonly localBounds: LocalBBox }
		>,
	): void {
		const ancestorIds = new Set<string>();
		for (const [elementId, { worldBounds, localBounds }] of boundsById) {
			this.localBoundsCache.set(elementId, localBounds);
			this.setBounds(elementId, worldBounds);
			let ancestorId = this.parentGroupMap.get(elementId);
			while (ancestorId && !ancestorIds.has(ancestorId)) {
				ancestorIds.add(ancestorId);
				ancestorId = this.parentGroupMap.get(ancestorId);
			}
		}
		// An outer container reads the bounds of the inner ones from the cache.
		for (const id of ancestorIds) this.localBoundsCache.delete(id);
		for (const id of ancestorIds) this.invalidateBounds(id);
	}

	/**
	 * setTextBounds for a measured pre-transform box: applies the text's own
	 * transform, so a moved or turned text is not indexed (and culled) at its
	 * untransformed spot. Returns the world bounds it stored.
	 */
	public setMeasuredTextBounds(
		text: TextElement,
		localBounds: LocalBBox,
	): WorldBBox {
		const worldBounds = brandWorldBBox(
			transformBounds(localBounds, getTransform(text)),
		);
		this.setTextBounds(text.id, worldBounds, localBounds);
		return worldBounds;
	}

	/** Incrementally update the cached elementsMap from a delta (avoids full O(N) rebuild). */
	public applyObjectsDelta(delta: ObjectsChangeDelta): void {
		if (!this.cachedElementsMap) return;
		for (const [id, obj] of delta.added) {
			this.cachedElementsMap.set(id, this.resolveAppearance(obj));
		}
		for (const [id, obj] of delta.updated) {
			this.cachedElementsMap.set(id, this.resolveAppearance(obj));
		}
		for (const id of delta.deleted) this.cachedElementsMap.delete(id);
	}

	/**
	 * Keep the cached elementsMap when `document.objects` is replaced by a
	 * record holding the same entries as `previous`. The map is otherwise
	 * rebuilt from every object on the next lookup.
	 */
	public adoptObjectsRecord(
		previous: Record<string, AnyArtObject>,
		next: Record<string, AnyArtObject>,
	): void {
		if (this.cachedObjectsRef === previous) this.cachedObjectsRef = next;
	}

	/** Clear a single element's bounds cache entry without touching the quadtree. */
	private clearBoundsCache(elementId: string): void {
		this.boundsCache.delete(elementId);
		this.localBoundsCache.delete(elementId);
	}

	/**
	 * Clear the cached bounds of an element and of every container above it.
	 * A container's bounds are derived from its children's cached bounds, so a
	 * change deep inside a nested group has to drop the whole chain or the
	 * containers in between keep reporting the pre-change extent.
	 *
	 * `keepOwnLocalBounds` keeps the element's own local bounds, for a change
	 * that only moved it: they are in its own space, before its transform.
	 */
	public clearBoundsCacheWithAncestors(
		elementId: string,
		keepOwnLocalBounds = false,
	): void {
		this.boundsCache.delete(elementId);
		if (!keepOwnLocalBounds) this.localBoundsCache.delete(elementId);
		for (
			let id = this.parentGroupMap.get(elementId);
			id;
			id = this.parentGroupMap.get(id)
		) {
			this.clearBoundsCache(id);
		}
	}

	/** Recalculate bounds and sync the Quadtree entry. Falls back to cache-only deletion if element is not found. */
	public invalidateBounds(elementId: string): void {
		this.localBoundsCache.delete(elementId);
		this.meshInverseCache.delete(elementId);
		const element = this.findElement(elementId);
		if (!element) {
			this.boundsCache.delete(elementId);
			return;
		}

		const elementsMap = this.getElementsMapCached();
		const bounds = calculateElementBounds(
			this.resolveAppearance(element),
			elementsMap,
			this.localBoundsCache,
		);
		this.boundsCache.set(elementId, bounds);

		for (const [, quadtree] of this.layerQuadtrees) {
			if (quadtree.remove(elementId)) {
				this.insertIntoQuadtree(quadtree, element, bounds);
				break;
			}
		}
	}

	// ===== Mutation =====

	public insertElement(
		layerId: string,
		element: AnyArtObject,
		parentGroupId?: string,
	): void {
		const quadtree = this.getOrCreateLayerQuadtree(layerId);
		const elementsMap = this.getElementsMapCached();
		const bounds = calculateElementBounds(
			this.resolveAppearance(element),
			elementsMap,
			this.localBoundsCache,
		);
		this.boundsCache.set(element.id, bounds);
		this.insertIntoQuadtree(quadtree, element, bounds);

		// Register children of container elements in the reverse index.
		const insertedChildIds = getContainerChildIds(element);
		if (insertedChildIds) {
			for (const childId of insertedChildIds) {
				this.parentGroupMap.set(childId, element.id);
			}
		}

		if (parentGroupId) {
			this.parentGroupMap.set(element.id, parentGroupId);
		}
	}

	public removeElement(layerId: string, elementId: string): void {
		this.layerQuadtrees.get(layerId)?.remove(elementId);
		this.boundsCache.delete(elementId);
		this.localBoundsCache.delete(elementId);

		const element = this.findElement(elementId);
		if (element) {
			const removedChildIds = getContainerChildIds(element);
			if (removedChildIds) {
				for (const childId of removedChildIds) {
					this.parentGroupMap.delete(childId);
				}
			}
		}
		this.parentGroupMap.delete(elementId);
	}

	/**
	 * Update an element's Quadtree entry: recalculate bounds and re-insert.
	 * Used for incremental sync after partial document updates.
	 * `keepLocalBounds` reuses the cached local bounds of an element that only
	 * moved.
	 */
	public updateElement(
		layerId: string,
		element: AnyArtObject,
		keepLocalBounds = false,
	): void {
		const quadtree = this.layerQuadtrees.get(layerId);
		if (!quadtree) return;

		quadtree.remove(element.id);
		this.boundsCache.delete(element.id);
		if (!keepLocalBounds) this.localBoundsCache.delete(element.id);

		const elementsMap = this.getElementsMapCached();
		const bounds = calculateElementBounds(
			this.resolveAppearance(element),
			elementsMap,
			this.localBoundsCache,
		);
		this.boundsCache.set(element.id, bounds);
		this.insertIntoQuadtree(quadtree, element, bounds);

		const updatedChildIds = getContainerChildIds(element);
		if (updatedChildIds) {
			// Remove stale child entries that point to this element as their parent.
			for (const [childId, parentId] of this.parentGroupMap) {
				if (parentId === element.id) {
					this.parentGroupMap.delete(childId);
				}
			}
			for (const childId of updatedChildIds) {
				this.parentGroupMap.set(childId, element.id);
			}
		}
	}

	/**
	 * Drop an element from a layer's top-level quadtree when it leaves that
	 * layer's direct members while staying in the document, e.g. it was
	 * grouped or moved to another layer. Unlike removeElement, this keeps the
	 * element's cached bounds and the parent mapping of it and its children:
	 * a group's bounds are derived from its children's cached bounds, a text
	 * child's cached bounds are the precise ones measured asynchronously, and
	 * a grouped container still owns its children.
	 */
	public removeFromLayerQuadtreeKeepingBounds(
		layerId: string,
		elementId: string,
	): void {
		this.layerQuadtrees.get(layerId)?.remove(elementId);
	}

	/**
	 * Add an element that is already in the document to a layer's top-level
	 * quadtree when it enters that layer's direct members, e.g. it was
	 * ungrouped or moved from another layer. Unlike insertElement, this reuses
	 * the cached bounds so a text child keeps its precise asynchronously
	 * measured bounds. A change to the element itself clears that cache
	 * through the object delta, so a reused value is never stale.
	 */
	public addToLayerQuadtreeWithCachedBounds(
		layerId: string,
		element: AnyArtObject,
	): void {
		this.insertIntoQuadtree(
			this.getOrCreateLayerQuadtree(layerId),
			element,
			this.resolveCachedBounds(element),
		);
	}

	public rebuildAllIndices(): void {
		this.layerQuadtrees.clear();

		// Clear bounds cache to prevent stale values after undo/redo,
		// but preserve text element bounds. Text bounds are computed
		// asynchronously by TextRenderer and the synchronous fallback
		// (calculateTextBounds) is too rough for reliable hit-testing.
		// Preserved bounds are reused by rebuildLayerIndex below.
		const preservedTextBounds = new Map<string, WorldBBox>();
		for (const [id, bounds] of this.boundsCache) {
			if (this.store.document.objects[id]?.type === "text") {
				preservedTextBounds.set(id, bounds);
			}
		}
		const preservedTextLocalBounds = new Map<string, LocalBBox>();
		for (const [id, bounds] of this.localBoundsCache) {
			if (this.store.document.objects[id]?.type === "text") {
				preservedTextLocalBounds.set(id, bounds);
			}
		}
		this.boundsCache.clear();
		this.localBoundsCache.clear();
		for (const [id, bounds] of preservedTextBounds) {
			this.boundsCache.set(id, bounds);
		}
		for (const [id, bounds] of preservedTextLocalBounds) {
			this.localBoundsCache.set(id, bounds);
		}

		this.cachedElementsMap = null;
		this.cachedObjectsRef = null;

		// Rebuild parent group reverse index.
		this.parentGroupMap.clear();

		const activeIds = new Set<string>();

		for (const layer of listLayers(this.store.document.layerNodes)) {
			this.rebuildLayerIndex(layer, activeIds);
		}

		for (const obj of Object.values(this.store.document.objects)) {
			const childIds = getContainerChildIds(obj);
			if (childIds) {
				for (const childId of childIds) {
					this.parentGroupMap.set(childId, obj.id);
				}
			}
		}

		for (const id of this.boundsCache.keys()) {
			if (!activeIds.has(id)) {
				this.boundsCache.delete(id);
			}
		}
		for (const id of this.localBoundsCache.keys()) {
			if (!activeIds.has(id)) {
				this.localBoundsCache.delete(id);
			}
		}

		this.rebuildArtboardIndex();
	}

	/** Look up the parent Group ID for a given child element ID. O(1). */
	public getParentGroupId(elementId: string): string | null {
		return this.parentGroupMap.get(elementId) ?? null;
	}

	/**
	 * Check if an element is effectively locked by checking the element itself,
	 * its ancestor groups, and its containing layer. While guides are locked,
	 * a guide and everything inside one count as locked too.
	 */
	public isElementLocked(elementId: string): boolean {
		if (this.guidesLocked && this.findGuideOwnerId(elementId) !== null)
			return true;
		return isEffectivelyLocked(
			elementId,
			this.store.document.objects,
			this.store.document,
			this.parentGroupMap,
		);
	}

	/** Returns the bounds cache map; used to avoid recomputation in the render loop. */
	public getBoundsCache(): WorldBoundsCache {
		return this.boundsCache;
	}

	// ===== Artboard Index =====

	/** Rebuild the artboard spatial index from the document's artboards. */
	public rebuildArtboardIndex(): void {
		this.artboardQuadtree = new Quadtree<Artboard>(WORLD_BOUNDS);
		for (const artboard of this.store.document.artboards) {
			this.insertArtboard(artboard);
		}
	}

	private insertArtboard(artboard: Artboard): void {
		const bounds = getArtboardBounds(artboard);
		this.artboardQuadtree.insert({ id: artboard.id, data: artboard, bounds });
	}

	/** Bounds of an artboard together with its bleed area. */
	private getArtboardBoundsWithBleed(artboard: Artboard): BoundingBox {
		return getArtboardBounds(
			expandArtboardToBleed(artboard, this.store.document.bleed),
		);
	}

	/** Bounds of the bleed area of every artboard that has one. */
	private getArtboardBleedBounds(): BoundingBox[] {
		return this.artboardQuadtree.getAll().flatMap((item) => {
			const bleedArea = expandArtboardToBleed(
				item.data,
				this.store.document.bleed,
			);
			return bleedArea === item.data ? [] : [getArtboardBounds(bleedArea)];
		});
	}

	public updateArtboard(artboard: Artboard): void {
		this.artboardQuadtree.remove(artboard.id);
		this.insertArtboard(artboard);
	}

	/**
	 * Calculate the snapped position for an artboard being moved.
	 * Compares the edges and center lines of all artboards; a full scan is
	 * required because edge alignment is independent of spatial proximity.
	 *
	 * @param excludeArtboardId The artboard that is not a snap target, or null
	 *   when every artboard is one (a copy that does not exist yet).
	 */
	public snapArtboard(
		excludeArtboardId: string | null,
		originalBounds: BoundingBox,
		proposedDeltaX: number,
		proposedDeltaY: number,
		zoom: number,
	): SnapResult {
		const threshold = SpatialIndex.SNAP_THRESHOLD_PX / zoom;

		const candidate = {
			minX: originalBounds.minX + proposedDeltaX,
			maxX: originalBounds.maxX + proposedDeltaX,
			minY: originalBounds.minY + proposedDeltaY,
			maxY: originalBounds.maxY + proposedDeltaY,
		};
		const candidateCenterX = (candidate.minX + candidate.maxX) / 2;
		const candidateCenterY = (candidate.minY + candidate.maxY) / 2;

		// Full scan: edge alignment is independent of spatial proximity, and artboard count stays small.
		const others = this.artboardQuadtree
			.getAll()
			.filter((item) => item.id !== excludeArtboardId);

		let bestCorrectionX = 0;
		let bestDistX = threshold;
		let snapLineX: SnapLine | null = null;

		for (const other of others) {
			const ob = other.bounds;
			const targetCenterX = (ob.minX + ob.maxX) / 2;
			for (const movingEdge of [
				candidate.minX,
				candidate.maxX,
				candidateCenterX,
			]) {
				for (const targetEdge of [ob.minX, ob.maxX, targetCenterX]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistX) {
						bestDistX = dist;
						bestCorrectionX = targetEdge - movingEdge;
						snapLineX = {
							axis: "vertical",
							position: targetEdge,
							extentMin: Math.min(candidate.minY, ob.minY),
							extentMax: Math.max(candidate.maxY, ob.maxY),
						};
					}
				}
			}
		}

		let bestCorrectionY = 0;
		let bestDistY = threshold;
		let snapLineY: SnapLine | null = null;

		for (const other of others) {
			const ob = other.bounds;
			const targetCenterY = (ob.minY + ob.maxY) / 2;
			for (const movingEdge of [
				candidate.minY,
				candidate.maxY,
				candidateCenterY,
			]) {
				for (const targetEdge of [ob.minY, ob.maxY, targetCenterY]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistY) {
						bestDistY = dist;
						bestCorrectionY = targetEdge - movingEdge;
						snapLineY = {
							axis: "horizontal",
							position: targetEdge,
							extentMin: Math.min(candidate.minX + bestCorrectionX, ob.minX),
							extentMax: Math.max(candidate.maxX + bestCorrectionX, ob.maxX),
						};
					}
				}
			}
		}

		const snapLines: SnapLine[] = [];
		if (snapLineX) snapLines.push(snapLineX);
		if (snapLineY) snapLines.push(snapLineY);

		return {
			deltaX: proposedDeltaX + bestCorrectionX,
			deltaY: proposedDeltaY + bestCorrectionY,
			snapLines,
		};
	}

	/**
	 * Calculate the snapped position for elements being moved.
	 * Snaps to edges and centers of all layer elements and artboards.
	 * In group edit mode, also includes children of the active container.
	 */
	public snapElements(
		movingElementIds: string[],
		originalBounds: BoundingBox,
		proposedDeltaX: number,
		proposedDeltaY: number,
		zoom: number,
	): SnapResult {
		const threshold = SpatialIndex.SNAP_THRESHOLD_PX / zoom;
		const movingSet = new Set(movingElementIds);

		const candidate = {
			minX: originalBounds.minX + proposedDeltaX,
			maxX: originalBounds.maxX + proposedDeltaX,
			minY: originalBounds.minY + proposedDeltaY,
			maxY: originalBounds.maxY + proposedDeltaY,
		};
		const candidateCenterX = (candidate.minX + candidate.maxX) / 2;
		const candidateCenterY = (candidate.minY + candidate.maxY) / 2;

		const targets: Array<{
			minX: number;
			maxX: number;
			minY: number;
			maxY: number;
			edgesOnly?: boolean;
		}> = [];

		// Full scan: collect all non-moving elements as snap targets; edge alignment is independent of spatial proximity.
		for (const [, quadtree] of this.layerQuadtrees) {
			for (const item of quadtree.getAll()) {
				if (movingSet.has(item.id)) continue;
				targets.push(item.bounds);
			}
		}

		// In an editing scope, also include children of the active container.
		const editingScopeIdForSnap = this.store.editingScopeStack.at(-1)?.id;
		if (editingScopeIdForSnap) {
			const container = this.store.document.objects[editingScopeIdForSnap];
			const snapChildIds = container ? getContainerChildIds(container) : null;
			if (snapChildIds) {
				for (const childId of snapChildIds) {
					if (movingSet.has(childId)) continue;
					const childBounds = this.getWorldBounds(childId);
					if (childBounds) targets.push(childBounds);
				}
			}
		}

		// Include artboard bounds as snap targets.
		for (const item of this.artboardQuadtree.getAll()) {
			targets.push(item.bounds);
		}
		// A bleed area is centred on its artboard only when its margins match, so its centre line is left out.
		for (const bounds of this.getArtboardBleedBounds()) {
			targets.push({ ...bounds, edgesOnly: true });
		}

		let bestCorrectionX = 0;
		let bestDistX = threshold;
		let snapLineX: SnapLine | null = null;

		for (const tb of targets) {
			const targetCenterX = (tb.minX + tb.maxX) / 2;
			for (const movingEdge of [
				candidate.minX,
				candidate.maxX,
				candidateCenterX,
			]) {
				for (const targetEdge of tb.edgesOnly
					? [tb.minX, tb.maxX]
					: [tb.minX, tb.maxX, targetCenterX]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistX) {
						bestDistX = dist;
						bestCorrectionX = targetEdge - movingEdge;
						snapLineX = {
							axis: "vertical",
							position: targetEdge,
							extentMin: Math.min(candidate.minY, tb.minY),
							extentMax: Math.max(candidate.maxY, tb.maxY),
						};
					}
				}
			}
		}

		let bestCorrectionY = 0;
		let bestDistY = threshold;
		let snapLineY: SnapLine | null = null;

		for (const tb of targets) {
			const targetCenterY = (tb.minY + tb.maxY) / 2;
			for (const movingEdge of [
				candidate.minY,
				candidate.maxY,
				candidateCenterY,
			]) {
				for (const targetEdge of tb.edgesOnly
					? [tb.minY, tb.maxY]
					: [tb.minY, tb.maxY, targetCenterY]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistY) {
						bestDistY = dist;
						bestCorrectionY = targetEdge - movingEdge;
						snapLineY = {
							axis: "horizontal",
							position: targetEdge,
							extentMin: Math.min(candidate.minX + bestCorrectionX, tb.minX),
							extentMax: Math.max(candidate.maxX + bestCorrectionX, tb.maxX),
						};
					}
				}
			}
		}

		const snapLines: SnapLine[] = [];
		if (snapLineX) snapLines.push(snapLineX);
		if (snapLineY) snapLines.push(snapLineY);

		return {
			deltaX: proposedDeltaX + bestCorrectionX,
			deltaY: proposedDeltaY + bestCorrectionY,
			snapLines,
		};
	}

	// ===== Artboard Element Overlap =====

	/**
	 * Find all top-level elements across all layers whose effective bounding box
	 * overlaps the artboard and its bleed area by more than 50% of the element's area.
	 *
	 * For ClipGroups (Groups with clipPathId), the "effective BB" is the intersection
	 * of the clipPath's BB and the group children's union BB.
	 * Group children are NOT returned individually — only the parent group.
	 */
	public findElementsOverlappingArtboard(
		artboard: Artboard,
	): Array<{ layerId: string; elementId: string }> {
		const artboardBounds = this.getArtboardBoundsWithBleed(artboard);
		const results: Array<{ layerId: string; elementId: string }> = [];
		const elementsMap = this.getElementsMapCached();

		for (const layer of collectLayersInDrawOrder(this.store.document)) {
			const quadtree = this.layerQuadtrees.get(layer.id);
			if (!quadtree) continue;

			for (const item of quadtree.query(artboardBounds)) {
				const effectiveBB = this.getEffectiveBounds(item.data, elementsMap);
				if (effectiveBB && ridesOnArtboard(effectiveBB, artboardBounds)) {
					results.push({ layerId: layer.id, elementId: item.id });
				}
			}
		}

		return results;
	}

	/**
	 * The topmost artboard the element rides on, judged by the same rule as
	 * {@link findElementsOverlappingArtboard}. Null when it rides on none.
	 */
	public findArtboardOfElement(elementId: string): Artboard | null {
		const element = this.store.document.objects[elementId];
		if (!element) return null;

		const effectiveBB = this.getEffectiveBounds(
			element,
			this.getElementsMapCached(),
		);
		if (!effectiveBB) return null;

		const { artboards } = this.store.document;
		for (let i = artboards.length - 1; i >= 0; i--) {
			if (
				ridesOnArtboard(
					effectiveBB,
					this.getArtboardBoundsWithBleed(artboards[i]),
				)
			) {
				return artboards[i];
			}
		}
		return null;
	}

	/**
	 * Get the "effective bounding box" of an element for artboard overlap testing.
	 *
	 * For ClipGroups (Group with clipPathId): returns the intersection of the
	 * clipPath element's BB and the group's union BB.
	 * For all other elements: returns the normal BB.
	 */
	private getEffectiveBounds(
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): BoundingBox | null {
		if (isGroup(element) && element.clipPathId) {
			const clipEl = elementsMap.get(element.clipPathId);
			if (!clipEl) return this.getBounds(element.id, element);

			const clipBounds =
				this.getBounds(clipEl.id, clipEl) ??
				calculateElementBounds(
					this.resolveAppearance(clipEl),
					elementsMap,
					this.localBoundsCache,
				);
			const groupBounds =
				this.getBounds(element.id, element) ??
				calculateElementBounds(
					this.resolveAppearance(element),
					elementsMap,
					this.localBoundsCache,
				);

			return boundsIntersectionBox(clipBounds, groupBounds);
		}

		return (
			this.getBounds(element.id, element) ??
			calculateElementBounds(
				this.resolveAppearance(element),
				elementsMap,
				this.localBoundsCache,
			)
		);
	}

	/**
	 * Snap a bounding box to element and artboard edges across all layers.
	 * Used when creating or resizing artboards to snap to nearby boundaries.
	 */
	public snapBoundsToElements(
		candidateBounds: BoundingBox,
		zoom: number,
	): SnapResult {
		const threshold = SpatialIndex.SNAP_THRESHOLD_PX / zoom;

		let bestCorrectionX = 0;
		let bestDistX = threshold;
		let snapLineX: SnapLine | null = null;

		let bestCorrectionY = 0;
		let bestDistY = threshold;
		let snapLineY: SnapLine | null = null;

		for (const [, quadtree] of this.layerQuadtrees) {
			for (const item of quadtree.getAll()) {
				const ob = item.bounds;

				for (const movingEdge of [candidateBounds.minX, candidateBounds.maxX]) {
					for (const targetEdge of [ob.minX, ob.maxX]) {
						const dist = Math.abs(movingEdge - targetEdge);
						if (dist < bestDistX) {
							bestDistX = dist;
							bestCorrectionX = targetEdge - movingEdge;
							snapLineX = {
								axis: "vertical",
								position: targetEdge,
								extentMin: Math.min(candidateBounds.minY, ob.minY),
								extentMax: Math.max(candidateBounds.maxY, ob.maxY),
							};
						}
					}
				}

				for (const movingEdge of [candidateBounds.minY, candidateBounds.maxY]) {
					for (const targetEdge of [ob.minY, ob.maxY]) {
						const dist = Math.abs(movingEdge - targetEdge);
						if (dist < bestDistY) {
							bestDistY = dist;
							bestCorrectionY = targetEdge - movingEdge;
							snapLineY = {
								axis: "horizontal",
								position: targetEdge,
								extentMin: Math.min(
									candidateBounds.minX + bestCorrectionX,
									ob.minX,
								),
								extentMax: Math.max(
									candidateBounds.maxX + bestCorrectionX,
									ob.maxX,
								),
							};
						}
					}
				}
			}
		}

		for (const item of this.artboardQuadtree.getAll()) {
			const ob = item.bounds;

			for (const movingEdge of [candidateBounds.minX, candidateBounds.maxX]) {
				for (const targetEdge of [ob.minX, ob.maxX]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistX) {
						bestDistX = dist;
						bestCorrectionX = targetEdge - movingEdge;
						snapLineX = {
							axis: "vertical",
							position: targetEdge,
							extentMin: Math.min(candidateBounds.minY, ob.minY),
							extentMax: Math.max(candidateBounds.maxY, ob.maxY),
						};
					}
				}
			}

			for (const movingEdge of [candidateBounds.minY, candidateBounds.maxY]) {
				for (const targetEdge of [ob.minY, ob.maxY]) {
					const dist = Math.abs(movingEdge - targetEdge);
					if (dist < bestDistY) {
						bestDistY = dist;
						bestCorrectionY = targetEdge - movingEdge;
						snapLineY = {
							axis: "horizontal",
							position: targetEdge,
							extentMin: Math.min(
								candidateBounds.minX + bestCorrectionX,
								ob.minX,
							),
							extentMax: Math.max(
								candidateBounds.maxX + bestCorrectionX,
								ob.maxX,
							),
						};
					}
				}
			}
		}

		const snapLines: SnapLine[] = [];
		if (snapLineX) snapLines.push(snapLineX);
		if (snapLineY) snapLines.push(snapLineY);

		return {
			deltaX: bestCorrectionX,
			deltaY: bestCorrectionY,
			snapLines,
		};
	}

	// ===== Query =====

	public queryElements(
		layerId: string,
		bounds: WorldBBox,
		editingScopeId?: string,
	): AnyArtObject[] {
		if (editingScopeId) {
			const scopedLayer = findLayer(
				this.store.document.layerNodes,
				editingScopeId,
			);
			if (scopedLayer) {
				if (scopedLayer.id !== layerId) return [];
				return scopedLayer.elementIds
					.map((id) => this.store.document.objects[id])
					.filter((el): el is AnyArtObject => {
						if (!el) return false;
						const elBounds = this.getHitCandidateBounds(el.id, el);
						if (!elBounds) return false;
						return (
							elBounds.minX <= bounds.maxX &&
							elBounds.maxX >= bounds.minX &&
							elBounds.minY <= bounds.maxY &&
							elBounds.maxY >= bounds.minY
						);
					});
			}

			const scopeElement = this.store.document.objects[editingScopeId];
			if (!scopeElement) return [];
			// Callers walk the layers top-down and adopt the first layer that
			// hits as the current layer, so only the scope's own layer may answer.
			const scopeLayer = findLayerForElement(
				editingScopeId,
				this.store.document.layerNodes,
				this.parentGroupMap,
			);
			if (scopeLayer?.id !== layerId) return [];
			const containerChildIds = getContainerChildIds(scopeElement);

			// Single-element scope: the scope element itself is the only candidate.
			if (!containerChildIds) {
				const elBounds = this.getHitCandidateBounds(
					editingScopeId,
					scopeElement,
				);
				if (!elBounds) return [];
				const intersects =
					elBounds.minX <= bounds.maxX &&
					elBounds.maxX >= bounds.minX &&
					elBounds.minY <= bounds.maxY &&
					elBounds.maxY >= bounds.minY;
				return intersects ? [scopeElement] : [];
			}

			// getWorldBounds composes the full ancestor chain around each child's
			// own origin — matching how the renderer places the child (see
			// TransformTable) and the per-candidate hit test
			// in findElementAtPoint.
			return containerChildIds
				.map((id) => this.store.document.objects[id])
				.filter((el): el is AnyArtObject => {
					if (!el) return false;
					const elBounds = this.getHitCandidateBounds(el.id, el);
					if (!elBounds) return false;
					return (
						elBounds.minX <= bounds.maxX &&
						elBounds.maxX >= bounds.minX &&
						elBounds.minY <= bounds.maxY &&
						elBounds.maxY >= bounds.minY
					);
				});
		}

		const quadtree = this.layerQuadtrees.get(layerId);
		if (!quadtree) return [];

		return quadtree.query(bounds).map((item) => item.data);
	}

	public findElementAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance = 5,
	): AnyArtObject | null {
		const bounds = brandWorldBBox({
			minX: x - tolerance,
			minY: y - tolerance,
			maxX: x + tolerance,
			maxY: y + tolerance,
			width: tolerance * 2,
			height: tolerance * 2,
		});

		const editingScopeId = this.store.editingScopeStack.at(-1)?.id;
		const candidates = this.queryElements(
			layerId,
			bounds,
			editingScopeId ?? undefined,
		);
		const visibleCandidates = candidates.filter(
			(el) => isElementVisible(el) && !this.isElementLocked(el.id),
		);
		if (visibleCandidates.length === 0) return null;

		// Editing scope: candidates are the scope element's children (or the
		// scope element itself for single-element scopes). Hit-test each
		// candidate under its ancestor chain, the way the renderer places it
		// (see TransformTable) and the getWorldBounds
		// boxes used by queryElements to pick the candidates.
		if (editingScopeId) {
			// Reverse order for front-to-back priority.
			for (let i = visibleCandidates.length - 1; i >= 0; i--) {
				const candidate = visibleCandidates[i];
				if (
					this.isPointOnElement(
						candidate,
						asLocalCoord(x),
						asLocalCoord(y),
						tolerance,
						this.collectInheritedPreFilters(candidate.id),
						this.resolveElementWorldTransform(candidate.id, candidate),
					)
				) {
					// The scope element itself must never be promoted to an
					// ancestor clip group, or it would become unselectable
					// inside its own scope.
					if (candidate.id === editingScopeId) {
						return candidate;
					}
					return this.resolveClipGroupAncestor(candidate, editingScopeId);
				}
			}
			return null;
		}

		// Not in an editing scope. Candidates are top-level elements whose parent
		// space IS world space, so the world point doubles as the parent-local
		// point isPointOnElement expects.
		const hitElements = visibleCandidates.filter((el) =>
			this.isPointOnElement(
				el,
				asLocalCoord(x),
				asLocalCoord(y),
				tolerance,
				[],
			),
		);
		if (hitElements.length === 0) return null;

		// Resolve each hit element to its top-level selectable target
		// Walk the full ancestor chain so deeply nested children resolve
		// to their top-level container.
		const resolvedTargets = new Map<string, AnyArtObject>();
		for (const element of hitElements) {
			let targetId = element.id;
			let targetElement: AnyArtObject = element;
			let parentId = this.parentGroupMap.get(targetId);
			while (parentId) {
				const parent = this.store.document.objects[parentId];
				if (!parent || !isContainer(parent) || !isElementVisible(parent)) break;
				targetId = parentId;
				targetElement = parent;
				parentId = this.parentGroupMap.get(targetId);
			}
			resolvedTargets.set(targetElement.id, targetElement);
		}

		// Return the frontmost element according to layer Z-order
		// (layer.elementIds: index 0 = backmost, last = frontmost)
		const layer = findLayer(this.store.document.layerNodes, layerId);
		if (layer) {
			for (let i = layer.elementIds.length - 1; i >= 0; i--) {
				const el = resolvedTargets.get(layer.elementIds[i]);
				if (el) return el;
			}
		}

		return resolvedTargets.values().next().value ?? null;
	}

	/**
	 * If the element is a descendant of a clip group (Group with clipPathId)
	 * that the user hasn't entered via editingScopeStack, promote to the clip group.
	 */
	private resolveClipGroupAncestor(
		element: AnyArtObject,
		editingScopeId: string | undefined,
	): AnyArtObject {
		let currentId = element.id;
		let parentId = this.parentGroupMap.get(currentId);
		while (parentId) {
			if (parentId === editingScopeId) break;
			const parent = this.store.document.objects[parentId];
			if (!parent) break;
			if (isGroup(parent) && parent.clipPathId) return parent;
			currentId = parentId;
			parentId = this.parentGroupMap.get(currentId);
		}
		return element;
	}

	/**
	 * Find a path element at a point, resolving through groups.
	 * Unlike findElementAtPoint which returns parent groups,
	 * this returns the actual child path inside a group.
	 */
	public findPathAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance = 5,
		deepSearch = false,
	): Path | null {
		const element = this.findElementAtPoint(layerId, x, y, tolerance);
		if (!element) return null;

		if (element.type === "path" && isPath(element)) return element;

		const pathSearchChildIds = getContainerChildIds(element);
		if (pathSearchChildIds) {
			// A mesh warp container renders its children warped, so their stored
			// (unwarped) geometry is only reachable after entering the mesh's own
			// editing scope — even a deep search must not leak through it.
			if (
				isMesh(element) &&
				!this.store.editingScopeStack.some((scope) => scope.id === element.id)
			) {
				return null;
			}
			if (!deepSearch) {
				// Only dig into container children if we are editing inside this container
				// or if this container is a direct child of the current editing scope.
				const editingScopeId = this.store.editingScopeStack.at(-1)?.id;
				const canDigInto =
					editingScopeId === element.id ||
					(editingScopeId != null &&
						this.parentGroupMap.get(element.id) === editingScopeId);
				if (!canDigInto) return null;
			}

			const local = this.toElementLocal(
				element,
				asLocalCoord(x),
				asLocalCoord(y),
				this.resolveElementWorldTransform(element.id, element),
			);

			return this.findPathInContainer(
				element,
				local.x,
				local.y,
				tolerance,
				this.collectInheritedPreFilters(element.id),
			);
		}

		return null;
	}

	/**
	 * Whether a world point on an element stays visible through every clip
	 * group above it. A clip path is not masked by its own group.
	 */
	public isPointInsideAncestorClips(
		elementId: string,
		x: number,
		y: number,
	): boolean {
		let currentId = elementId;
		let parentId = this.parentGroupMap.get(currentId);
		while (parentId) {
			const parent = this.store.document.objects[parentId];
			if (!parent) return true;
			if (
				isGroup(parent) &&
				parent.clipPathId &&
				parent.clipPathId !== currentId
			) {
				const local = this.toElementLocal(
					parent,
					asLocalCoord(x),
					asLocalCoord(y),
					this.resolveElementWorldTransform(parent.id, parent),
				);
				if (!this.isInsideClipPath(parent.clipPathId, local.x, local.y))
					return false;
			}
			currentId = parentId;
			parentId = this.parentGroupMap.get(currentId);
		}
		return true;
	}

	/**
	 * Find the frontmost element actually painted at a point, digging through
	 * every container. Unlike findElementAtPoint, which promotes hits to their
	 * selectable container, this reaches the child whose appearance is seen.
	 */
	public findLeafElementAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance = 5,
	): AnyArtObject | null {
		const element = this.findElementAtPoint(layerId, x, y, tolerance);
		if (!element) return null;

		const local = this.toElementLocal(
			element,
			asLocalCoord(x),
			asLocalCoord(y),
			this.resolveElementWorldTransform(element.id, element),
		);
		const leaf = this.findLeafInContainer(
			element,
			local.x,
			local.y,
			tolerance,
			this.collectInheritedPreFilters(element.id),
		);
		if (!leaf || !this.isGuide(leaf)) return leaf;
		// A guide shows no paint, so what is painted under it is the hit.
		return (
			this.findPaintedElementsAtPoint(layerId, x, y, tolerance).at(0)
				?.element ?? null
		);
	}

	/**
	 * List every element painted at a point, front to back. Leaves are always
	 * listed; a container is listed only when it carries its own appearance,
	 * ahead of its children. `depth` counts the listed containers above a hit.
	 */
	public findPaintedElementsAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance = 5,
	): ElementHit[] {
		return this.collectHitsAtPoint(layerId, x, y, tolerance, {
			listsContainer: (container) =>
				container.filters?.some(
					(e) => isAppearancePresetRef(e) || e.processor !== "content",
				) ?? false,
			listsGuides: false,
			listsClipShapes: false,
		});
	}

	/**
	 * List every element the select tool can pick at a point, front to back.
	 * Every container is listed ahead of its children, and a guide is listed
	 * like artwork. `depth` counts the containers above a hit. While an
	 * editing session holds a layer scope, only that layer is listed.
	 */
	public findSelectableElementsAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance = 5,
	): ElementHit[] {
		const sessionLayerId = this.store.editingScopeStack.findLast(
			(scope) => scope.kind === "layer",
		)?.id;
		if (sessionLayerId && sessionLayerId !== layerId) return [];
		return this.collectHitsAtPoint(layerId, x, y, tolerance, {
			listsContainer: () => true,
			listsGuides: true,
			listsClipShapes: true,
		}).filter((hit) => !this.isElementLocked(hit.element.id));
	}

	private collectHitsAtPoint(
		layerId: string,
		x: number,
		y: number,
		tolerance: number,
		rule: HitListingRule,
	): ElementHit[] {
		const layer = findLayer(this.store.document.layerNodes, layerId);
		if (!layer) return [];

		const hits: ElementHit[] = [];
		for (let i = layer.elementIds.length - 1; i >= 0; i--) {
			const element = this.store.document.objects[layer.elementIds[i]];
			if (
				!element ||
				!isElementVisible(element) ||
				this.isElementLocked(element.id) ||
				(!rule.listsGuides && this.isGuide(element))
			)
				continue;
			if (
				!this.isPointOnElement(
					element,
					asLocalCoord(x),
					asLocalCoord(y),
					tolerance,
					[],
				)
			)
				continue;

			const local = this.toElementLocal(
				element,
				asLocalCoord(x),
				asLocalCoord(y),
			);
			this.collectHits(
				element,
				local.x,
				local.y,
				tolerance,
				this.collectInheritedPreFilters(element.id),
				0,
				rule,
				hits,
			);
		}
		return hits;
	}

	public findElementsInRect(
		layerId: string,
		minX: number,
		minY: number,
		maxX: number,
		maxY: number,
	): AnyArtObject[] {
		const editingScopeId = this.store.editingScopeStack.at(-1)?.id;
		const candidates = this.queryElements(
			layerId,
			brandWorldBBox({
				minX,
				minY,
				maxX,
				maxY,
				width: maxX - minX,
				height: maxY - minY,
			}),
			editingScopeId ?? undefined,
		).filter((el) => isElementVisible(el) && !this.isElementLocked(el.id));

		return candidates.filter((el) =>
			this.isElementInRect(
				el,
				this.resolveElementWorldTransform(el.id, el),
				minX,
				minY,
				maxX,
				maxY,
				this.collectInheritedPreFilters(el.id),
			),
		);
	}

	// ===== Internal =====

	/**
	 * Index an element under its bounds widened to where geometry filters draw
	 * it, so a click on a deformed outline reaches the hit test while
	 * boundsCache keeps the flat box for selection frames and snapping.
	 */
	private insertIntoQuadtree(
		quadtree: Quadtree<AnyArtObject>,
		element: AnyArtObject,
		bounds: WorldBBox,
	): void {
		const margin = this.getDeformationMargin(element, []);
		quadtree.insert({
			id: element.id,
			data: element,
			bounds: margin > 0 ? expandBounds(bounds, margin) : bounds,
		});
	}

	/**
	 * World bounds for picking hit-test candidates: the flat world bounds
	 * widened by the geometry filter deformation. The widening is measured in
	 * the parent space and grown by the ancestor transform's reach, so the box
	 * stays conservative under rotation and scale.
	 */
	private getHitCandidateBounds(
		elementId: string,
		element: AnyArtObject,
	): WorldBBox | null {
		const flat = this.getWorldBounds(elementId);
		if (!flat) return null;
		const margin = this.getDeformationMargin(
			element,
			this.collectInheritedPreFilters(elementId),
		);
		if (margin === 0) return flat;
		const m = transformLinearMatrix(this.resolveWorldTransform(elementId));
		const reach = Math.max(
			Math.abs(m.m00) + Math.abs(m.m01),
			Math.abs(m.m10) + Math.abs(m.m11),
		);
		return expandBounds(flat, margin * reach);
	}

	/**
	 * How far geometry filters push an element past its flat bounds, in its
	 * parent space. `inheritedPreFilters` are the ancestor groups' geometry
	 * filters the renderer appends to the element's own.
	 */
	private getDeformationMargin(
		element: AnyArtObject,
		inheritedPreFilters: readonly Filter[],
	): number {
		if (!this.filterHandlers) return 0;
		const effective = withInheritedPreFilters(
			this.resolveAppearance(element),
			inheritedPreFilters,
		);
		const elementsMap = this.getElementsMapCached();
		// Index rebuilds run this for every element on each document change,
		// so elements nothing deforms must not pay for two bounds passes.
		if (!subtreeHasPreFilter(effective, elementsMap, this.filterHandlers)) {
			return 0;
		}
		const flat = calculateElementBounds(
			effective,
			elementsMap,
			this.localBoundsCache,
		);
		const deformed = calculatePreFilteredElementBounds(
			effective,
			elementsMap,
			this.filterHandlers,
			this.localBoundsCache,
		);
		return Math.max(
			0,
			flat.minX - deformed.minX,
			flat.minY - deformed.minY,
			deformed.maxX - flat.maxX,
			deformed.maxY - flat.maxY,
		);
	}

	private isClipPath(elementId: string): boolean {
		const parentId = this.parentGroupMap.get(elementId);
		const parent = parentId ? this.store.document.objects[parentId] : null;
		return parent != null && isGroup(parent) && parent.clipPathId === elementId;
	}

	/**
	 * Geometry filters an element inherits from its ancestor groups, innermost
	 * group first — the order the renderer appends them in. Propagation stops
	 * at the first non-group container, as it does when rendering.
	 */
	private collectInheritedPreFilters(elementId: string): Filter[] {
		const inherited: Filter[] = [];
		for (
			let ancestorId = this.parentGroupMap.get(elementId);
			ancestorId;
			ancestorId = this.parentGroupMap.get(ancestorId)
		) {
			const ancestor = this.store.document.objects[ancestorId];
			if (!ancestor || !isGroup(ancestor)) break;
			inherited.push(...this.getOwnPreFilters(ancestor));
		}
		return inherited;
	}

	/**
	 * Geometry filters a container hands down to its children: a group
	 * prepends its own to what it inherited; other containers hand down none.
	 */
	private getChildPreFilters(
		container: AnyArtObject,
		inheritedPreFilters: readonly Filter[],
	): readonly Filter[] {
		if (!isGroup(container) || !this.filterHandlers) return [];
		return (
			childPreFilters(
				this.resolveAppearance(container),
				inheritedPreFilters,
				this.filterHandlers,
			) ?? []
		);
	}

	/** Geometry filters the element carries itself, presets expanded. */
	private getOwnPreFilters(element: AnyArtObject): Filter[] {
		if (!this.filterHandlers) return [];
		return geometryFilters(
			this.resolveAppearance(element),
			this.filterHandlers,
		);
	}

	/**
	 * Outlines a path or image is drawn with once geometry filters (its own
	 * and the inherited ones) deform it, in the element's local space: one per
	 * path appearance variant, or the image's deformed quad. Null when nothing
	 * deforms the element, so callers keep testing the stored geometry.
	 */
	private resolveDeformedGeometries(
		element: Path | ImageObject,
		inheritedPreFilters: readonly Filter[],
	): CubicBezierSegment[][] | null {
		const filterHandlers = this.filterHandlers;
		if (!filterHandlers) return null;
		// A clip path is drawn as a flat mask: the renderer drops its own
		// filters and hands it no group filters.
		if (this.isClipPath(element.id)) return null;

		const presets = this.store.document.appearancePresets;
		const cached = this.deformedGeometryCache.get(element);
		if (
			cached &&
			cached.presets === presets &&
			cached.inheritedPreFilters.length === inheritedPreFilters.length &&
			cached.inheritedPreFilters.every((f, i) => f === inheritedPreFilters[i])
		) {
			return cached.geometries;
		}

		const effective = withInheritedPreFilters(
			this.resolveAppearance(element),
			inheritedPreFilters,
		);
		let geometries: CubicBezierSegment[][] | null;
		if (isPath(effective)) {
			geometries = resolvePathGeometryVariants(effective, filterHandlers);
		} else {
			const { quad, deformed } = resolveImageGeometry(
				effective,
				filterHandlers,
			);
			geometries = deformed === quad ? null : [deformed];
		}
		this.deformedGeometryCache.set(element, {
			inheritedPreFilters,
			presets,
			geometries,
		});
		return geometries;
	}

	/**
	 * Curve extent of a compound path's boolean result in world space, pivoted
	 * the way getWorldBounds pivots it. Null when the result has no segments.
	 */
	/**
	 * Extent of an element's own shape placed through `placement`. Paths and
	 * compound paths span only their curves, without stroke width or off-curve
	 * control points. A group spans its children the same way, and a clip
	 * group spans its clip path. Other kinds span their local bounds. Null
	 * when nothing has a shape.
	 */
	private geometryBoundsUnder(
		el: AnyArtObject,
		placement: ElementTransform,
	): BoundingBox | null {
		const elementsMap = this.getElementsMapCached();
		if (isPath(el)) {
			if (el.segments.length === 0) return null;
			return calculateSegmentListTightBounds(
				transformSegmentsToWorld(el.segments, placement),
			);
		}
		if (isCompoundPath(el)) {
			const segments = bakeCompoundPathSegments(
				el,
				(id) => elementsMap.get(id),
				toWorldPath,
			);
			if (segments.length > 0) {
				return calculateSegmentListTightBounds(
					transformSegmentsToWorld(segments, placement),
				);
			}
		}
		if (isGroup(el)) {
			const clip = el.clipPathId ? elementsMap.get(el.clipPathId) : undefined;
			if (clip) {
				return this.geometryBoundsUnder(clip, placeElement(placement, clip));
			}
			if (el.clipPathId) return null;
			return unionBounds(
				el.childIds.flatMap((id) => {
					const child = elementsMap.get(id);
					const bounds =
						child &&
						this.geometryBoundsUnder(child, placeElement(placement, child));
					return bounds ? [{ id, bounds }] : [];
				}),
			);
		}
		return transformBounds(
			calculateLocalElementBounds(
				this.resolveAppearance(el),
				elementsMap,
				this.localBoundsCache,
			),
			placement,
		);
	}

	/** Null when no source resolves to a path. */
	private resolveCompoundDrawnShape(
		compound: CompoundPath,
		inheritedPreFilters: readonly Filter[],
	): { path: Path; geometries: CubicBezierSegment[][] } | null {
		const filterHandlers = this.filterHandlers ?? NO_FILTER_HANDLERS;
		const segments = this.compoundPathCache.resolveDrawn(
			compound,
			(id) => this.store.document.objects[id],
			filterHandlers,
		);
		if (segments.length === 0) return null;

		return resolveCompoundDrawnShape(
			withInheritedPreFilters(
				this.resolveAppearance(compound),
				inheritedPreFilters,
			),
			segments,
			filterHandlers,
			this.isClipPath(compound.id),
		);
	}

	/**
	 * The chain an element's ancestors place it under, so that
	 * composeTransforms(result, own) is its world transform.
	 */
	private resolveWorldTransform(elementId: string): ElementTransform {
		const elementsMap = this.getElementsMapCached();
		const element = elementsMap.get(elementId);
		if (!element) return IDENTITY_TRANSFORM;
		return (
			composeAncestorMatrix(
				element,
				elementsMap,
				this.parentGroupMap,
				(container) => this.resolveEditedCopyPlacement(container),
			) ?? IDENTITY_TRANSFORM
		);
	}

	/**
	 * Where the repeat copy the user is editing on places the repeat's
	 * sources, or null for any other container. Editing tools read every
	 * source position through this, so they work on that copy.
	 */
	private resolveEditedCopyPlacement(
		container: AnyArtObject,
	): ElementTransform | null {
		if (!isRepeat(container)) return null;
		const scope = this.store.editingScopeStack.find(
			(s) => s.kind === "repeatInstance" && s.id === container.id,
		);
		if (scope?.kind !== "repeatInstance") return null;
		const instances = this.resolveRepeatLayout(container)?.instances ?? [];
		const instance = instances[scope.instanceIndex] ?? instances[0];
		return instance ? affineToElementTransform(instance) : null;
	}

	/**
	 * Index of the frontmost copy of a repeat drawn at a world point, or null
	 * when no copy is there.
	 */
	public findRepeatInstanceAtPoint(
		repeatId: string,
		x: number,
		y: number,
		tolerance = 5,
	): number | null {
		const repeat = this.store.document.objects[repeatId];
		if (!repeat || !isRepeat(repeat)) return null;
		return this.findRepeatInstanceAt(
			repeat,
			asLocalCoord(x),
			asLocalCoord(y),
			tolerance,
			this.resolveElementWorldTransform(repeatId, repeat),
		);
	}

	/**
	 * The transform that maps an element's local space to world space: the
	 * ancestor chain composed with the element's own transform, applied around
	 * the element's own origin as the renderer places it.
	 */
	public resolveElementWorldTransform(
		elementId: string,
		element: AnyArtObject,
	): ElementTransform {
		return composeTransforms(
			this.resolveWorldTransform(elementId),
			getTransform(element),
		);
	}

	/**
	 * Recursively search container children for a Path element at the given point.
	 * Handles nested containers, coordinate transforms, and clip path rejection at each level.
	 */
	private findPathInChildren(
		childIds: string[],
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): Path | null {
		// childIds[0] draws backmost, so walk from the end to hit the frontmost
		// path first, matching the layer-level Z-order resolution.
		for (let i = childIds.length - 1; i >= 0; i--) {
			const childId = childIds[i];
			const child = this.store.document.objects[childId];
			if (!child || !isElementVisible(child) || this.isElementLocked(childId))
				continue;

			if (isPath(child)) {
				// Inverse-apply the child's own transform before the hit test: x/y are
				// in the container's local space, but isPointOnPath expects the path's
				// local space. Blend sources keep their own transforms (the positional
				// offset is the whole point of a blend), so without this a body click on
				// a blend's inner object never hits.
				if (this.isPointOnElement(child, x, y, tolerance, inheritedPreFilters))
					return child;
				continue;
			}

			if (!isContainer(child)) continue;
			// Nested mesh warp containers keep the same scope barrier as the
			// top-level path search: children stay unreachable until the mesh's
			// own editing scope is entered.
			if (
				isMesh(child) &&
				!this.store.editingScopeStack.some((scope) => scope.id === child.id)
			)
				continue;
			const local = this.toElementLocal(child, x, y);
			const found = this.findPathInContainer(
				child,
				local.x,
				local.y,
				tolerance,
				inheritedPreFilters,
			);
			if (found) return found;
		}
		return null;
	}

	/**
	 * Find the frontmost path inside a container at a point in the container's
	 * local space. Outside a clip group's clip, only the stroke of its clip
	 * path is seen.
	 */
	private findPathInContainer(
		container: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): Path | null {
		const childIds = getContainerChildIds(container);
		if (!childIds) return null;
		if (
			isGroup(container) &&
			container.clipPathId &&
			!this.isInsideClipPath(container.clipPathId, x, y)
		) {
			const clipPath = this.findClipPathByStrokeAt(
				container,
				x,
				y,
				tolerance,
				inheritedPreFilters,
			);
			return clipPath && isPath(clipPath) && !this.isElementLocked(clipPath.id)
				? clipPath
				: null;
		}
		return this.findPathInChildren(
			childIds,
			x,
			y,
			tolerance,
			this.getChildPreFilters(container, inheritedPreFilters),
		);
	}

	/**
	 * Descend from an element already known to be hit to the frontmost child
	 * hit at the point, given in the element's own local space. Falls back to
	 * the element itself when no child is hit, e.g. on a blend intermediate.
	 */
	private findLeafInContainer(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): AnyArtObject {
		// Mesh and repeat children are drawn away from their stored geometry,
		// so a stored-space hit would not match what is seen.
		if (isMesh(element) || isRepeat(element)) return element;
		const childIds = getContainerChildIds(element);
		if (!childIds) return element;

		// The clip path stroke is drawn over the whole group.
		const clipPath = this.findClipPathByStrokeAt(
			element,
			x,
			y,
			tolerance,
			inheritedPreFilters,
		);
		if (clipPath) return clipPath;
		const clipPathId = isGroup(element) ? element.clipPathId : null;
		if (clipPathId && !this.isInsideClipPath(clipPathId, x, y)) return element;

		const childPreFilters = this.getChildPreFilters(
			element,
			inheritedPreFilters,
		);
		for (let i = childIds.length - 1; i >= 0; i--) {
			const child = this.store.document.objects[childIds[i]];
			// The clip shape only masks its siblings; its fill is never painted. Locked
			// children stay reachable because a lock guards editing, not looks.
			if (!child || child.id === clipPathId || !isElementVisible(child))
				continue;
			if (!this.isPointOnElement(child, x, y, tolerance, childPreFilters))
				continue;

			const local = this.toElementLocal(child, x, y);
			return this.findLeafInContainer(
				child,
				local.x,
				local.y,
				tolerance,
				childPreFilters,
			);
		}
		return element;
	}

	/**
	 * Append an element already known to be hit and every descendant hit at
	 * the point (given in the element's own local space) to `hits`, front to
	 * back. Descends into containers the same way findLeafInContainer does.
	 */
	private collectHits(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
		depth: number,
		rule: HitListingRule,
		hits: ElementHit[],
	): void {
		const childIds =
			isMesh(element) || isRepeat(element)
				? null
				: getContainerChildIds(element);
		if (!childIds) {
			hits.push({ element, depth });
			return;
		}

		const listed = rule.listsContainer(element);
		const hitCountBefore = hits.length;
		if (listed) hits.push({ element, depth });
		const childDepth = listed ? depth + 1 : depth;

		// The clip path stroke is drawn over the whole group, so it is listed
		// ahead of the children. Outside the clip, nothing else is seen.
		const clipPath = this.findClipPathByStrokeAt(
			element,
			x,
			y,
			tolerance,
			inheritedPreFilters,
		);
		if (clipPath) hits.push({ element: clipPath, depth: childDepth });
		const clipPathId = isGroup(element) ? element.clipPathId : null;
		const insideClip = !clipPathId || this.isInsideClipPath(clipPathId, x, y);

		const childPreFilters = this.getChildPreFilters(
			element,
			inheritedPreFilters,
		);
		for (let i = childIds.length - 1; i >= 0; i--) {
			const child = this.store.document.objects[childIds[i]];
			if (
				!child ||
				(child.id === clipPathId
					? clipPath != null || !rule.listsClipShapes
					: !insideClip) ||
				!isElementVisible(child) ||
				(!rule.listsGuides && child.isGuide)
			)
				continue;
			if (!this.isPointOnElement(child, x, y, tolerance, childPreFilters))
				continue;

			const local = this.toElementLocal(child, x, y);
			this.collectHits(
				child,
				local.x,
				local.y,
				tolerance,
				childPreFilters,
				childDepth,
				rule,
				hits,
			);
		}

		// No child hit, e.g. on a blend intermediate: the container itself is
		// what is painted there.
		if (hits.length === hitCountBefore) hits.push({ element, depth });
	}

	/**
	 * Move a point into the element's own local space by undoing `placement`.
	 * `placement` is the element's own transform for a point in its parent's
	 * space.
	 */
	private toElementLocal(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		placement: ElementTransform = getTransform(element),
	): { x: LocalCoord; y: LocalCoord } {
		return isIdentityTransform(placement)
			? { x, y }
			: inverseTransformPoint(x, y, placement);
	}

	/**
	 * Check if a point (in the clip group's local space — the space the clip
	 * path's geometry lives in, since clipPathId refers to one of the group's
	 * children) is inside the clip path shape.
	 */
	private isInsideClipPath(
		clipPathId: string,
		x: LocalCoord,
		y: LocalCoord,
	): boolean {
		const clipPath = this.store.document.objects[clipPathId];
		if (!clipPath) return true;
		if (isPath(clipPath)) return this.isPointInsidePathShape(clipPath, x, y);
		if (isCompoundPath(clipPath)) {
			// The mask is the boolean result drawn flat, so test the resolved
			// faces rather than the sources. An unresolvable compound masks
			// everything out.
			const drawn = this.resolveCompoundDrawnShape(clipPath, []);
			if (!drawn) return false;
			const local = this.toElementLocal(clipPath, x, y);
			return drawn.geometries.some((segments) =>
				isPointInPath(local.x, local.y, { segments }),
			);
		}
		return true;
	}

	/**
	 * The clip path of a clip group when a point in the group's local space is
	 * on the clip path's stroke, which is drawn over the group uncut by its
	 * clip. Null otherwise. The stroke is drawn beside the group, so it takes
	 * the pre-filters the group inherits.
	 */
	private findClipPathByStrokeAt(
		group: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): AnyArtObject | null {
		if (!isGroup(group) || !group.clipPathId) return null;
		const elementsMap = this.getElementsMapCached();
		const resolvedGroup = elementsMap.get(group.id);
		const stroke =
			resolvedGroup &&
			this.clipPathStrokeCache.getStrokeElement(resolvedGroup, (id) =>
				elementsMap.get(id),
			);
		if (
			!stroke ||
			!isElementVisible(stroke) ||
			!this.isPointOnElement(stroke, x, y, tolerance, inheritedPreFilters)
		)
			return null;
		return this.store.document.objects[group.clipPathId] ?? null;
	}

	/**
	 * Point-in-fill test for a path, given a point in the path's *parent* space.
	 * Only the path's own transform is left to invert — callers have already
	 * removed the container's and every ancestor's.
	 */
	private isPointInsidePathShape(
		path: Path,
		x: LocalCoord,
		y: LocalCoord,
	): boolean {
		const local = this.toElementLocal(path, x, y);
		return isPointInPath(local.x, local.y, path);
	}

	private findElement(elementId: string): AnyArtObject | null {
		return this.store.document.objects[elementId] ?? null;
	}

	/**
	 * Copy of `element` with appearance preset refs expanded (same reference
	 * when it has none), so bounds and hit tests see preset-provided strokes
	 * and fills.
	 */
	public resolveAppearance<T extends AnyArtObject>(element: T): T {
		return resolveElementAppearance(element, this.getPresetsMapCached());
	}

	private getPresetsMapCached(): AppearancePresetMap {
		const presets = this.store.document.appearancePresets;
		if (this.cachedPresetsRef !== presets) {
			this.cachedPresets = createAppearancePresetsMap(this.store.document);
			this.cachedPresetsRef = presets;
		}
		return this.cachedPresets;
	}

	/** Returns a cached Map of document.objects with preset refs resolved; rebuilt when objects or presets change. */
	private getElementsMapCached(): Map<string, AnyArtObject> {
		const objects = this.store.document.objects;
		const presets = this.getPresetsMapCached();
		if (
			this.cachedObjectsRef !== objects ||
			this.cachedPresetsRef !== this.store.document.appearancePresets ||
			!this.cachedElementsMap
		) {
			this.cachedElementsMap = new Map(
				Object.entries(objects).map(([id, el]) => [
					id,
					resolveElementAppearance(el, presets),
				]),
			);
			this.cachedObjectsRef = objects;
		}
		return this.cachedElementsMap;
	}

	private getOrCreateLayerQuadtree(layerId: string): Quadtree<AnyArtObject> {
		let quadtree = this.layerQuadtrees.get(layerId);
		if (!quadtree) {
			quadtree = new Quadtree<AnyArtObject>(WORLD_BOUNDS);
			this.layerQuadtrees.set(layerId, quadtree);
		}
		return quadtree;
	}

	private rebuildLayerIndex(layer: Layer, activeIds?: Set<string>): void {
		const quadtree = new Quadtree<AnyArtObject>(WORLD_BOUNDS);

		for (const elementId of layer.elementIds) {
			const element = this.store.document.objects[elementId];
			if (!element) continue;

			// Container descendants are not in the quadtree (only top-level
			// elements are), but their cached bounds must survive the
			// active-id sweep in rebuildAllIndices — otherwise grouped text
			// loses its preserved precise bounds on every rebuild.
			if (activeIds) {
				activeIds.add(element.id);
				addDescendantIds(element, this.store.document.objects, activeIds);
			}

			this.insertIntoQuadtree(
				quadtree,
				element,
				this.resolveCachedBounds(element),
			);
		}
		this.layerQuadtrees.set(layer.id, quadtree);
	}

	/**
	 * Return the cached bounds, or calculate and cache them. Reusing the cache
	 * keeps the asynchronously measured bounds of text elements.
	 */
	private resolveCachedBounds(element: AnyArtObject): WorldBBox {
		const bounds =
			this.boundsCache.get(element.id) ??
			calculateElementBounds(
				this.resolveAppearance(element),
				this.getElementsMapCached(),
				this.localBoundsCache,
			);
		this.boundsCache.set(element.id, bounds);
		return bounds;
	}

	/**
	 * Rebuild parent group map for all elements in all layers.
	 * Use this after modifying container childIds to ensure hit-testing returns parent containers.
	 */
	public rebuildParentGroupMap(): void {
		this.parentGroupMap.clear();
		for (const element of Object.values(this.store.document.objects)) {
			const childIds = getContainerChildIds(element);
			if (!childIds) continue;
			for (const childId of childIds) {
				this.parentGroupMap.set(childId, element.id);
			}
		}
	}

	/** Update parentGroupMap entries for a specific container (clear old → add new). */
	public refreshContainerMappings(container: AnyArtObject): void {
		for (const [childId, parentId] of this.parentGroupMap) {
			if (parentId === container.id) this.parentGroupMap.delete(childId);
		}
		const childIds = getContainerChildIds(container);
		if (childIds) {
			for (const cid of childIds) this.parentGroupMap.set(cid, container.id);
		}
	}

	/** Remove all parentGroupMap entries for a deleted container. */
	public clearContainerMappings(container: AnyArtObject): void {
		const childIds = getContainerChildIds(container);
		if (childIds) {
			for (const cid of childIds) {
				// A child that another container took over keeps its new parent.
				if (this.parentGroupMap.get(cid) === container.id) {
					this.parentGroupMap.delete(cid);
				}
			}
		}
		this.parentGroupMap.delete(container.id);
	}

	/** Reconcile layer quadtrees with the given active layer IDs. */
	public syncLayerIndices(activeLayerIds: Set<string>): void {
		for (const id of activeLayerIds) {
			this.getOrCreateLayerQuadtree(id);
		}
		for (const id of this.layerQuadtrees.keys()) {
			if (!activeLayerIds.has(id)) this.layerQuadtrees.delete(id);
		}
	}

	/**
	 * Hit-test a path at a point, inverse-applying `placement` first so the
	 * point is mapped into the path's local segment space before testing.
	 * `placement` is the path's own transform for a point in its parent's space.
	 */
	private isPointOnPathLocal(
		path: Path,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
		placement: ElementTransform = getTransform(path),
	): boolean {
		const t = placement;
		if (isIdentityTransform(t))
			return this.isPointOnPathGeometry(
				path,
				x,
				y,
				tolerance,
				inheritedPreFilters,
			);

		const local = inverseTransformPoint(x, y, t);
		return this.isPointOnPathGeometry(
			path,
			local.x,
			local.y,
			tolerance,
			inheritedPreFilters,
		);
	}

	/**
	 * Hit-test a path in its local segment space against every outline it is
	 * drawn with, so geometry filters move the hit area along with the ink.
	 */
	private isPointOnPathGeometry(
		path: Path,
		x: number,
		y: number,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): boolean {
		const resolved = this.resolveAppearance(path);
		const geometries = this.resolveDeformedGeometries(
			path,
			inheritedPreFilters,
		) ?? [resolved.segments];
		return geometries.some((segments) =>
			isPointOnPath(x, y, { ...resolved, segments }, tolerance),
		);
	}

	/**
	 * `x`/`y` are in the element's parent space (world for top-level elements).
	 * `placement` is the element's own transform there, or its full world
	 * transform for a world-space point.
	 */
	private isPointOnElement(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
		placement: ElementTransform = getTransform(element),
	): boolean {
		if (element.type !== "text" && this.isGuide(element)) {
			return this.isPointOnGuide(element, x, y, tolerance, placement);
		}

		if (isPath(element)) {
			return this.isPointOnPathLocal(
				element,
				x,
				y,
				tolerance,
				inheritedPreFilters,
				placement,
			);
		}

		// A repeat's instances are synthetic (only the sources live in
		// document.objects). Map the point back through every instance's placement
		// and test the source geometry, instead of the generic own-transform
		// inverse (which pivots around the local-bounds center, not the source
		// union center the repeat transform actually pivots around).
		if (isRepeat(element)) {
			return (
				this.findRepeatInstanceAt(element, x, y, tolerance, placement) !== null
			);
		}

		const local = this.toElementLocal(element, x, y, placement);
		return this.isPointOnElementLocal(
			element,
			local.x,
			local.y,
			tolerance,
			inheritedPreFilters,
		);
	}

	/**
	 * Whether an element is a guide: marked isGuide itself, or inside a
	 * container that is.
	 */
	private isGuide(element: AnyArtObject): boolean {
		return this.findGuideOwnerOf(element) !== undefined;
	}

	private isLockedGuide(element: AnyArtObject): boolean {
		return this.guidesLocked && this.isGuide(element);
	}

	/**
	 * The id of the element that makes this one a guide: its own when it is
	 * marked isGuide, otherwise that of the nearest container that is. Null
	 * for artwork.
	 */
	public findGuideOwnerId(elementId: string): string | null {
		const element = this.store.document.objects[elementId];
		return (element && this.findGuideOwnerOf(element)?.id) ?? null;
	}

	private findGuideOwnerOf(element: AnyArtObject): AnyArtObject | undefined {
		return findGuideOwner(
			element,
			(id) => this.store.document.objects[id],
			(id) => this.parentGroupMap.get(id),
		);
	}

	/**
	 * Hit-test a guide near the outline the guide overlay draws for it, never
	 * on its paint, so a click inside a filled guide passes through. A
	 * container other than a compound path hits through its children, placed
	 * the way the overlay places them. `x`/`y` and `placement` are as in
	 * isPointOnElement.
	 */
	private isPointOnGuide(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		placement: ElementTransform,
	): boolean {
		const local = this.toElementLocal(element, x, y, placement);
		if (
			guideLocalOutlines(element, (id) => this.store.document.objects[id]).some(
				(segments) =>
					isPointNearSegments(local.x, local.y, segments, tolerance),
			)
		) {
			return true;
		}
		if (isCompoundPath(element)) return false;
		return (getContainerChildIds(element) ?? []).some((id) => {
			const child = this.store.document.objects[id];
			return (
				child != null &&
				isElementVisible(child) &&
				this.isPointOnElement(child, local.x, local.y, tolerance, [])
			);
		});
	}

	/**
	 * Whether a rect, in the space `transform` maps the guide into, touches
	 * the outline the guide overlay draws for it. A rect lying inside a filled
	 * guide does not.
	 */
	private isGuideInRect(
		element: AnyArtObject,
		transform: ElementTransform,
		minX: number,
		minY: number,
		maxX: number,
		maxY: number,
	): boolean {
		const rect = this.toElementLocalRect(transform, minX, minY, maxX, maxY);
		if (
			guideLocalOutlines(element, (id) => this.store.document.objects[id]).some(
				(segments) =>
					doesPathIntersectRect(
						{ segments, filters: [] },
						rect.minX,
						rect.minY,
						rect.maxX,
						rect.maxY,
					),
			)
		) {
			return true;
		}
		if (isCompoundPath(element)) return false;
		return (getContainerChildIds(element) ?? []).some((id) => {
			const child = this.store.document.objects[id];
			return (
				child != null &&
				isElementVisible(child) &&
				this.isElementInRect(
					child,
					getTransform(child),
					rect.minX,
					rect.minY,
					rect.maxX,
					rect.maxY,
					[],
				)
			);
		});
	}

	/**
	 * Mesh warp container hit test: invert the Coons warp to recover the
	 * source-space point (null when the point is outside every deformed face),
	 * then recurse into the children exactly like a group — so hits land only
	 * where warped child content actually is.
	 */
	private isPointOnMeshLocal(
		element: MeshArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
	): boolean {
		// A folded cage maps several source points onto (x, y); accept the first
		// one that lands on a child.
		const hit = this.getMeshWarpInverse(element)({ x, y }, (src) =>
			element.childIds.some((id) => {
				const child = this.store.document.objects[id];
				return (
					child != null &&
					isElementVisible(child) &&
					this.isPointOnElement(
						child,
						src.x as LocalCoord,
						src.y as LocalCoord,
						tolerance,
						[],
					)
				);
			}),
		);
		return hit !== null;
	}

	/**
	 * Inverse warp per mesh, memoized on the cage geometry. Hit testing runs
	 * on every hover, and rebuilding the sampler each time re-resolves every
	 * face's effective boundary curves — the render side fingerprints its
	 * warp cache the same way.
	 */
	private getMeshWarpInverse(
		element: MeshArtObject,
	): ReturnType<typeof createMeshWarpInverse> {
		const fingerprint = JSON.stringify({
			vertices: element.vertices,
			faces: element.faces,
		});
		const cached = this.meshInverseCache.get(element.id);
		if (cached?.fingerprint === fingerprint) return cached.inverse;
		const inverse = createMeshWarpInverse(element.vertices, element.faces);
		this.meshInverseCache.set(element.id, { fingerprint, inverse });
		return inverse;
	}

	/** `x`/`y` are in the element's own local (pre-own-transform) space. */
	private isPointOnElementLocal(
		element: AnyArtObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		inheritedPreFilters: readonly Filter[],
	): boolean {
		if (isPath(element)) {
			return this.isPointOnPathGeometry(
				element,
				x,
				y,
				tolerance,
				inheritedPreFilters,
			);
		}

		if (element.type === "image") {
			const outline = this.resolveImageHitOutline(element, inheritedPreFilters);
			// Interior plus the same forgiveness a stroke gets, so a deformed or
			// rounded image is no harder to click at its edge than a flat one.
			if (outline) {
				return (
					isPointInPath(x, y, { segments: outline }) ||
					isPointNearSegments(x, y, outline, tolerance)
				);
			}
		}

		if (isMesh(element)) {
			return this.isPointOnMeshLocal(element, x, y, tolerance);
		}

		if (isCompoundPath(element)) {
			const drawn = this.resolveCompoundDrawnShape(
				element,
				inheritedPreFilters,
			);
			return (
				drawn?.geometries.some((segments) =>
					isPointOnPath(x, y, { ...drawn.path, segments }, tolerance),
				) ?? false
			);
		}

		// Axis-bound texts hit on their path + glyph ink, not the whole AABB
		if (element.type === "text" && element.axisBinding && this.textHitTester) {
			const hit = this.textHitTester(element, x, y, tolerance);
			if (hit !== null) return hit;
		}

		if (isContainer(element)) {
			const childIds = getContainerChildIds(element);
			if (!childIds || childIds.length === 0) return false;

			// Outside the clip, only the stroke of the clip path is seen.
			if (
				isGroup(element) &&
				element.clipPathId &&
				!this.isInsideClipPath(element.clipPathId, x, y)
			) {
				return (
					this.findClipPathByStrokeAt(
						element,
						x,
						y,
						tolerance,
						inheritedPreFilters,
					) != null
				);
			}

			if (isGroup(element)) {
				const resolvedGroup = this.resolveAppearance(element);
				const elementsMap = this.getElementsMapCached();
				if (
					hasGroupPathUnion(resolvedGroup) &&
					!groupContainsText(resolvedGroup, elementsMap)
				) {
					const filterHandlers = this.filterHandlers ?? NO_FILTER_HANDLERS;
					const resolved = resolveGroupPathUnion(
						resolvedGroup,
						elementsMap,
						this.compoundPathCache,
						filterHandlers,
					);
					if (resolved && resolved.segments.length > 0) {
						const syntheticPath: Path = {
							type: "path",
							id: resolvedGroup.id,
							opacity: resolvedGroup.opacity,
							blendMode: resolvedGroup.blendMode,
							segments: resolved.segments,
							filters: [
								...resolved.afterPreFilters,
								...inheritedPreFilters,
								...resolved.paintAppearances,
							],
							transform: IDENTITY_TRANSFORM,
						};
						const geometries = resolvePathGeometryVariants(
							syntheticPath,
							filterHandlers,
						) ?? [resolved.segments];
						if (
							geometries.some((segments) =>
								isPointOnPath(x, y, { ...syntheticPath, segments }, tolerance),
							)
						) {
							return true;
						}
					}
					const candidates = childIds
						.filter((id) => id !== resolvedGroup.clipPathId)
						.map((id) => this.store.document.objects[id])
						.filter((c): c is AnyArtObject => c !== undefined);
					const passThroughPreFilters =
						groupPassThroughPreFilters(
							resolvedGroup,
							inheritedPreFilters,
							filterHandlers,
						) ?? [];
					return filterGroupPassThroughChildren(
						resolvedGroup,
						candidates,
						elementsMap,
					).some(
						(child) =>
							isElementVisible(child) &&
							!this.isLockedGuide(child) &&
							this.isPointOnElement(
								child,
								x,
								y,
								tolerance,
								passThroughPreFilters,
							),
					);
				}
			}

			const hitChild = childIds.some((id) => {
				const child = this.store.document.objects[id];
				return (
					child != null &&
					isElementVisible(child) &&
					!this.isLockedGuide(child) &&
					this.isPointOnElement(
						child,
						x,
						y,
						tolerance,
						this.getChildPreFilters(element, inheritedPreFilters),
					)
				);
			});
			if (hitChild) return true;

			// A blend's keys/spine are baked at their stored positions (tested as
			// children above); its intermediates are synthetic (not in
			// document.objects), so test their geometry too.
			if (isBlend(element)) {
				return this.isPointOnBlendIntermediates(element, x, y, tolerance);
			}
			return false;
		}

		// Other non-path elements (ImageObject, TextElement, etc.): AABB test in
		// the element's local space — the box the renderer maps to the screen.
		// For identity transforms the parent-space cache equals the local box
		// and is the freshest source (setBounds writes only boundsCache).
		const bounds =
			(isIdentityTransform(getTransform(element))
				? this.boundsCache.get(element.id)
				: undefined) ??
			this.localBoundsCache.get(element.id) ??
			calculateLocalElementBounds(
				element,
				this.getElementsMapCached(),
				this.localBoundsCache,
			);
		return (
			x >= bounds.minX - tolerance &&
			x <= bounds.maxX + tolerance &&
			y >= bounds.minY - tolerance &&
			y <= bounds.maxY + tolerance
		);
	}

	/**
	 * Test the blend's synthetic intermediate shapes (same computation as the
	 * renderer). `lx`/`ly` are already in the blend's local space; the computed
	 * paths carry identity transforms with baked local-space segments. Keys/spine
	 * are tested separately as children (they are baked at their stored positions).
	 */
	private isPointOnBlendIntermediates(
		blend: BlendObject,
		lx: LocalCoord,
		ly: LocalCoord,
		tolerance: number,
	): boolean {
		const sources: Path[] = [];
		for (const id of blend.objectIds) {
			const el = this.store.document.objects[id];
			if (!el) continue;
			const resolved = resolveBlendSourcePath(
				el,
				(cid) => this.store.document.objects[cid],
			);
			if (resolved) sources.push(resolved);
		}
		if (sources.length < 2) return false;

		const spineSource = resolveBlendSpinePath(
			blend,
			(cid) => this.store.document.objects[cid],
		);

		for (const pair of computeBlendIntermediates(blend, sources, spineSource)) {
			for (const inter of pair) {
				if (isPointOnPath(lx, ly, inter, tolerance)) return true;
			}
		}
		return false;
	}

	/**
	 * The box a repeat's sources span in their authored space, and the
	 * placement of every copy, which pivots on that box's center. Null when no
	 * source resolves.
	 */
	private resolveRepeatLayout(
		repeat: RepeatObject,
	): { sourceUnion: BoundingBox; instances: Affine2D[] } | null {
		const sourceUnion = calculateRepeatSourceUnion(
			repeat,
			this.getElementsMapCached(),
			this.localBoundsCache,
		);
		if (!sourceUnion) return null;
		const center = {
			x: (sourceUnion.minX + sourceUnion.maxX) / 2,
			y: (sourceUnion.minY + sourceUnion.maxY) / 2,
		};
		return {
			sourceUnion,
			instances: computeRepeatInstances(repeat, center),
		};
	}

	/**
	 * Index of the frontmost repeat copy drawn at the point, or null. `x`/`y`
	 * are in the repeat's parent space (world for a top-level repeat), where
	 * `placement` is the repeat's transform. For each copy the point is mapped
	 * back through `placement` composed with the copy's placement into the
	 * sources' authored space, then hit-tested against the source geometry
	 * (isPointOnElement handles each source's own transform/fill).
	 */
	private findRepeatInstanceAt(
		repeat: RepeatObject,
		x: LocalCoord,
		y: LocalCoord,
		tolerance: number,
		placement: ElementTransform,
	): number | null {
		const layout = this.resolveRepeatLayout(repeat);
		if (!layout) return null;
		const outer = elementTransformToAffine(placement);

		// Grid copies are clipped to the fill region, so a point outside it never
		// hits — even where an unclipped tile would still extend.
		if (repeat.mode === "grid") {
			const authored = inverseAffinePoint(outer, x, y);
			if (!authored) return null;
			const region = repeatGridRegion(repeat, layout.sourceUnion);
			if (
				authored.x < region.minX ||
				authored.x > region.maxX ||
				authored.y < region.minY ||
				authored.y > region.maxY
			) {
				return null;
			}
		}

		// Later copies draw over earlier ones.
		for (let i = layout.instances.length - 1; i >= 0; i--) {
			const local = inverseAffinePoint(
				composeAffine(outer, layout.instances[i]),
				x,
				y,
			);
			if (!local) continue;
			const lx = asLocalCoord(local.x);
			const ly = asLocalCoord(local.y);
			for (const id of repeat.sourceIds) {
				const source = this.store.document.objects[id];
				if (!source || !isElementVisible(source) || this.isLockedGuide(source))
					continue;
				if (this.isPointOnElement(source, lx, ly, tolerance, [])) return i;
			}
		}
		return null;
	}

	/**
	 * Whether an element's drawn shape touches a rect given in the space
	 * `transform` maps the element into.
	 */
	private isElementInRect(
		element: AnyArtObject,
		transform: ElementTransform,
		minX: number,
		minY: number,
		maxX: number,
		maxY: number,
		inheritedPreFilters: readonly Filter[],
	): boolean {
		if (element.type !== "text" && this.isGuide(element)) {
			return this.isGuideInRect(element, transform, minX, minY, maxX, maxY);
		}

		if (isPath(element)) {
			const path = this.resolveAppearance(element);
			const rect = this.toElementLocalRect(transform, minX, minY, maxX, maxY);
			const geometries = this.resolveDeformedGeometries(
				element,
				inheritedPreFilters,
			) ?? [path.segments];
			return geometries.some((segments) =>
				doesPathIntersectRect(
					{ ...path, segments },
					rect.minX,
					rect.minY,
					rect.maxX,
					rect.maxY,
				),
			);
		}

		if (isCompoundPath(element)) {
			const drawn = this.resolveCompoundDrawnShape(
				element,
				inheritedPreFilters,
			);
			if (!drawn) return false;
			const rect = this.toElementLocalRect(transform, minX, minY, maxX, maxY);
			return drawn.geometries.some((segments) =>
				doesPathIntersectRect(
					{ ...drawn.path, segments },
					rect.minX,
					rect.minY,
					rect.maxX,
					rect.maxY,
				),
			);
		}

		if (isContainer(element)) {
			const childIds = getContainerChildIds(element);
			if (!childIds || childIds.length === 0) return false;

			const rect = this.toElementLocalRect(transform, minX, minY, maxX, maxY);
			const childPreFilters = this.getChildPreFilters(
				element,
				inheritedPreFilters,
			);
			return childIds.some((id) => {
				const child = this.store.document.objects[id];
				return (
					child != null &&
					isElementVisible(child) &&
					!this.isLockedGuide(child) &&
					this.isElementInRect(
						child,
						getTransform(child),
						rect.minX,
						rect.minY,
						rect.maxX,
						rect.maxY,
						childPreFilters,
					)
				);
			});
		}

		// A deformed or rounded image intersects where its outline does: an edge
		// inside the rect, or the rect lying inside the outline.
		if (element.type === "image") {
			const outline = this.resolveImageHitOutline(element, inheritedPreFilters);
			if (outline) {
				const rect = this.toElementLocalRect(transform, minX, minY, maxX, maxY);
				return (
					doesPathIntersectRect(
						{ segments: outline, filters: [] },
						rect.minX,
						rect.minY,
						rect.maxX,
						rect.maxY,
					) || isPointInPath(rect.minX, rect.minY, { segments: outline })
				);
			}
		}

		// Other elements (ImageObject, TextElement): AABB is accurate
		return true;
	}

	private resolveImageHitOutline(
		element: ImageObject,
		inheritedPreFilters: readonly Filter[],
	): CubicBezierSegment[] | null {
		return (
			this.resolveDeformedGeometries(element, inheritedPreFilters)?.[0] ??
			(hasImageCornerRadius(element) ? buildImageRoundedOutline(element) : null)
		);
	}

	/**
	 * Map a rect into an element's local space by undoing `t`, and re-box the
	 * result.
	 */
	private toElementLocalRect(
		t: ElementTransform,
		minX: number,
		minY: number,
		maxX: number,
		maxY: number,
	): { minX: number; minY: number; maxX: number; maxY: number } {
		if (isIdentityTransform(t)) return { minX, minY, maxX, maxY };

		const tl = inverseTransformPoint(minX, minY, t);
		const br = inverseTransformPoint(maxX, maxY, t);
		const tr = inverseTransformPoint(maxX, minY, t);
		const bl = inverseTransformPoint(minX, maxY, t);
		return {
			minX: Math.min(tl.x, br.x, tr.x, bl.x),
			minY: Math.min(tl.y, br.y, tr.y, bl.y),
			maxX: Math.max(tl.x, br.x, tr.x, bl.x),
			maxY: Math.max(tl.y, br.y, tr.y, bl.y),
		};
	}
}

function addDescendantIds(
	element: AnyArtObject,
	objects: Record<string, AnyArtObject>,
	out: Set<string>,
): void {
	const childIds = getContainerChildIds(element);
	if (!childIds) return;
	for (const childId of childIds) {
		const child = objects[childId];
		if (!child || out.has(childId)) continue;
		out.add(childId);
		addDescendantIds(child, objects, out);
	}
}

/** Stands in until the renderer registers its handlers: no filter deforms anything. */
const NO_FILTER_HANDLERS: FilterCapabilityLookup = {
	getHandler: () => undefined,
};

function isElementVisible(element: AnyArtObject): boolean {
	return element.visible !== false;
}

/** An element rides on an artboard when more than half of its area lies inside the given bounds. */
function ridesOnArtboard(
	elementBounds: BoundingBox,
	artboardBounds: BoundingBox,
): boolean {
	const area = boundsArea(elementBounds);
	if (area <= 0) return false;
	return boundsIntersectionArea(artboardBounds, elementBounds) / area > 0.5;
}

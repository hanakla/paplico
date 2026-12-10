import type { EditingScope } from "./document/editingScope";
import {
	collectLayersInDrawOrder,
	findLayer,
	listLayers,
} from "./document/layerTree";
import type { SpatialIndex } from "./document/SpatialIndex";
import type { RendererState } from "./renderer/types";
import {
	setArtboardSelectionOverlay,
	setSelectionOverlay,
} from "./renderer/ui/overlaySink";
import type { ArtboardSelectionUIData } from "./renderer/ui/types";
import {
	type BoundingBox,
	getArtboardBounds,
	getContainerChildIds,
	isContainer,
	isRepeat,
} from "./schema";
import { filterOutContainerDescendants } from "./utils/elementQuery";
import { frameSize } from "./utils/geometry/space/selectionFrame";

/**
 * Public API facade for local UI state operations.
 *
 * Aggregates element selection, editing scope, artboard management,
 * layer switching, and selection-UI computation into a single entry point.
 * Exposed as `paplico.selection` and consumed by both core internals
 * (Paplico, ToolContext) and UI components (LayerPanel, EditingScopeBreadcrumb).
 *
 * All state managed here is local-only (NOT synced via Yjs) and operates
 * directly on the Valtio RendererState proxy.
 */
export class PaplicoSelection {
	public constructor(
		private store: RendererState,
		private spatial: SpatialIndex,
		/**
		 * Close the editing session that owns this scope entry, if one does, and
		 * report whether it closed. A session lends the tools a working layer and
		 * pushes it onto the scope stack; popping that entry from underneath
		 * leaves the session believing it is still open, with its layer stranded
		 * in the document. Every route out of a scope goes through the three
		 * methods below, so asking here is what makes it impossible to miss one.
		 */
		private closeSessionOwning?: (scopeId: string) => boolean,
	) {}

	/**
	 * The side lengths of the frame the selection is handled through, in world
	 * lengths: one tilted element's own box, the world-axis box otherwise.
	 */
	public getFrameSize(): Pick<BoundingBox, "width" | "height"> | null {
		const frame = this.spatial.getSelectionFrame(
			filterOutContainerDescendants(
				this.store.selectedElementIds,
				this.store.document.objects,
			),
		);
		return frame && frameSize(frame);
	}

	/**
	 * Let sessions close themselves off the top of the stack until it is down to
	 * `targetLength`. A session pops its own entry as it closes, so the stack is
	 * re-read each turn; the walk stops at the first entry no session owns and
	 * leaves the rest to the caller.
	 */
	private releaseSessionsDownTo(targetLength: number): void {
		while (this.store.editingScopeStack.length > targetLength) {
			const top = this.store.editingScopeStack.at(-1)?.id;
			if (!top) return;
			if (!this.closeSessionOwning?.(top)) return;
		}
	}

	// --- Element Selection ---

	/**
	 * Select an element (replaces current selection). `bounds` overrides the
	 * element's world bounds, e.g. with precise text layout bounds.
	 */
	public selectElement(elementId: string, bounds?: BoundingBox): void {
		this.pruneDeletedElements();
		if (!this.store.document.objects[elementId]) return;
		this.store.selectedElementIds = [elementId];
		this.store.selectionBounds =
			bounds ?? this.spatial.getWorldGeometryBounds(elementId);
		this.store.keyObjectId = null;
		this.followLayerOf([elementId]);
	}

	/**
	 * Select an element at any depth. The editing scope moves onto the
	 * containers holding it, so the select tool treats it as the editable
	 * level, as if the user had double-clicked down to it. A layer scope an
	 * editing session opened stays open.
	 */
	public selectElementInScope(elementId: string): void {
		if (!this.store.document.objects[elementId]) return;
		// Entering a scope works on the current layer, so it has to be the
		// element's layer first.
		this.followLayerOf([elementId]);
		const stack = this.store.editingScopeStack;
		const sessionLength =
			stack.findLastIndex((scope) => scope.kind === "layer") + 1;
		const scopeIds = [
			...stack.slice(0, sessionLength).map((scope) => scope.id),
			...this.getAncestorIds(elementId).toReversed(),
		];
		const mismatchAt = stack.findIndex((scope, i) => scope.id !== scopeIds[i]);
		const keptLength = mismatchAt < 0 ? stack.length : mismatchAt;
		if (keptLength === 0) this.exitEditingScope();
		else this.navigateToScopeLevel(stack[keptLength - 1].id);
		for (const scopeId of scopeIds.slice(keptLength)) {
			this.enterEditingScope(scopeId);
		}
		this.selectElement(elementId);
	}

	/**
	 * Mark one member of the current multi-selection as the key object (the
	 * alignment reference). Ignored unless the id is part of the selection.
	 * Pass null to clear.
	 */
	public setKeyObject(elementId: string | null): void {
		if (elementId === null) {
			this.store.keyObjectId = null;
			return;
		}
		if (!this.store.selectedElementIds.includes(elementId)) return;
		this.store.keyObjectId = elementId;
	}

	/**
	 * Toggle element selection (for Shift+click multi-select)
	 */
	public toggleElement(elementId: string, _bounds: BoundingBox): void {
		this.pruneDeletedElements();
		const idx = this.store.selectedElementIds.indexOf(elementId);
		if (idx >= 0) {
			this.store.selectedElementIds.splice(idx, 1);
		} else {
			if (!this.store.document.objects[elementId]) return;
			this.store.selectedElementIds.push(elementId);
			this.followLayerOf([elementId]);
		}
		this.ensureKeyObjectValid();
		this.updateSelectionBounds();
	}

	/**
	 * Select multiple elements at once (used by marquee selection)
	 */
	public selectMultiple(elementIds: string[]): void {
		const existing = elementIds.filter((id) => this.store.document.objects[id]);
		if (existing.length === 0) return;

		this.followLayerOf(existing);
		const layer = findLayer(
			this.store.document.layerNodes,
			this.store.currentLayerId,
		);
		if (!layer) return;

		this.store.selectedElementIds = existing;
		this.store.keyObjectId = null;

		let combinedBounds: BoundingBox | null = null;
		for (const id of elementIds) {
			const elBounds = this.spatial.getWorldGeometryBounds(id);
			if (elBounds) {
				if (!combinedBounds) {
					combinedBounds = { ...elBounds };
				} else {
					combinedBounds.minX = Math.min(combinedBounds.minX, elBounds.minX);
					combinedBounds.minY = Math.min(combinedBounds.minY, elBounds.minY);
					combinedBounds.maxX = Math.max(combinedBounds.maxX, elBounds.maxX);
					combinedBounds.maxY = Math.max(combinedBounds.maxY, elBounds.maxY);
				}
			}
		}

		if (combinedBounds) {
			combinedBounds.width = combinedBounds.maxX - combinedBounds.minX;
			combinedBounds.height = combinedBounds.maxY - combinedBounds.minY;
			this.store.selectionBounds = combinedBounds;
		}
	}

	/**
	 * Select the objects an undo/redo step changed so the user can see what it
	 * affected. A container whose descendant also changed yields to that
	 * descendant, and the current layer follows the frontmost layer involved.
	 * Clears the selection when nothing selectable remains.
	 */
	public selectChangedByHistory(objectIds: ReadonlySet<string>): void {
		const { objects } = this.store.document;
		const ancestorsById = new Map(
			[...objectIds]
				.filter((id) => {
					const obj = objects[id];
					return (
						obj && obj.visible !== false && !this.spatial.isElementLocked(id)
					);
				})
				.map((id) => [id, this.getAncestorIds(id)]),
		);
		const changedAncestorIds = new Set([...ancestorsById.values()].flat());

		const targetIds = [...ancestorsById.keys()].filter(
			(id) => !changedAncestorIds.has(id) && this.isHeldByLayer(id),
		);

		if (targetIds.length === 0) {
			this.clear();
			return;
		}

		this.selectMultiple(targetIds);
	}

	/**
	 * Select all elements in current context (shallow).
	 * In group edit mode: selects only direct children of the editing group.
	 * Otherwise: selects all top-level elements in all layers.
	 */
	public selectAll(): void {
		const editingScopeId = this.store.editingScopeStack.at(-1)?.id;

		let targetIds: string[];
		if (editingScopeId) {
			// Layer-id scope: pattern-edit pushes a transient layer id onto
			// the stack so its elementIds become the editable set without a
			// wrapping group container.
			const scopedLayer = findLayer(
				this.store.document.layerNodes,
				editingScopeId,
			);
			if (scopedLayer) {
				targetIds = scopedLayer.elementIds;
			} else {
				const scopeElement = this.store.document.objects[editingScopeId];
				if (!scopeElement) return;
				if (isContainer(scopeElement)) {
					const childIds = getContainerChildIds(scopeElement);
					if (!childIds) return;
					targetIds = childIds;
				} else {
					// Single-element scope: only the element itself is selectable.
					targetIds = [editingScopeId];
				}
			}
		} else {
			// Collect all elements from all layers
			targetIds = collectLayersInDrawOrder(this.store.document).flatMap(
				(l) => l.elementIds,
			);
		}

		// Filter out locked/invisible elements
		// visible defaults to true (undefined = visible), locked defaults to false (undefined = unlocked)
		const selectableIds = targetIds.filter((id) => {
			const obj = this.store.document.objects[id];
			return obj && obj.visible !== false && !this.spatial.isElementLocked(id);
		});

		if (selectableIds.length === 0) return;

		this.selectMultiple(selectableIds);
	}

	/**
	 * Clear selection
	 */
	public clear(): void {
		this.store.selectedElementIds = [];
		this.store.selectionBounds = null;
		this.store.keyObjectId = null;
		setSelectionOverlay(this.store.uiOverlayState, null);
	}

	// --- Editing Scope ---

	/**
	 * Enter an editing scope (push the element onto the stack).
	 * For containers only their children can be selected; for a single
	 * (non-container) element only the element itself stays editable.
	 * A repeat is edited on its `instanceIndex`-th copy. Entering the repeat
	 * already on top again moves editing to another copy.
	 */
	public enterEditingScope(elementId: string, instanceIndex = 0): void {
		const layerId = this.store.currentLayerId;
		if (!layerId) return;

		const layer = findLayer(this.store.document.layerNodes, layerId);
		if (!layer) return;

		const element = this.store.document.objects[elementId];
		if (!element) return;

		const scope: EditingScope = isRepeat(element)
			? { kind: "repeatInstance", id: elementId, instanceIndex }
			: { kind: "element", id: elementId };
		const stack = this.store.editingScopeStack;
		const top = stack.at(-1);
		if (top?.id === elementId) {
			if (
				top.kind !== "repeatInstance" ||
				scope.kind !== "repeatInstance" ||
				top.instanceIndex === scope.instanceIndex
			) {
				return;
			}
			this.store.editingScopeStack = [...stack.slice(0, -1), scope];
		} else {
			this.store.editingScopeStack = [...stack, scope];
		}
		this.clear();
	}

	/**
	 * Exit one level of the editing scope (pop from stack).
	 * Used by Escape key.
	 */
	public exitEditingScopeOneLevel(): void {
		const before = this.store.editingScopeStack.length;
		if (before === 0) return;
		this.releaseSessionsDownTo(before - 1);
		// A session that closed already popped its own entry and cleared up
		// after itself.
		if (this.store.editingScopeStack.length < before) return;
		this.store.editingScopeStack = this.store.editingScopeStack.slice(0, -1);
		this.clear();
	}

	/**
	 * Exit all levels of the editing scope (clear stack).
	 * Used by Shift+Escape or breadcrumb root click.
	 */
	public exitEditingScope(): void {
		if (this.store.editingScopeStack.length === 0) return;
		this.releaseSessionsDownTo(0);
		if (this.store.editingScopeStack.length === 0) return;
		this.store.editingScopeStack = [];
		this.clear();
	}

	/**
	 * Navigate to a specific scope level in the stack (truncate stack to that element).
	 * Used by breadcrumb item click.
	 */
	public navigateToScopeLevel(elementId: string): void {
		const idx = this.store.editingScopeStack.findIndex(
			(scope) => scope.id === elementId,
		);
		if (idx < 0) return;
		this.releaseSessionsDownTo(idx + 1);
		if (this.store.editingScopeStack.length <= idx + 1) return;
		this.store.editingScopeStack = this.store.editingScopeStack.slice(
			0,
			idx + 1,
		);
		this.clear();
	}

	/**
	 * The id of the element that makes this one a guide: its own when it is
	 * marked as a guide, otherwise that of the nearest container that is. Null
	 * for artwork.
	 */
	public findGuideOwnerId(elementId: string): string | null {
		return this.spatial.findGuideOwnerId(elementId);
	}

	/**
	 * Check if an element is editable (considering the editing scope).
	 * An element is editable if it's a child of the current scope (last in stack).
	 */
	public isElementEditable(elementId: string): boolean {
		if (this.spatial.isElementLocked(elementId)) return false;

		const currentScopeId = this.store.editingScopeStack.at(-1)?.id;
		if (!currentScopeId) return true;

		// Layer-id scope: every element directly held by the scoped layer is
		// editable (pattern-edit transient layer case).
		const scopedLayer = findLayer(
			this.store.document.layerNodes,
			currentScopeId,
		);
		if (scopedLayer) {
			return scopedLayer.elementIds.includes(elementId);
		}

		const layerId = this.store.currentLayerId;
		if (!layerId) return false;

		const layer = findLayer(this.store.document.layerNodes, layerId);
		if (!layer) return false;

		const scopeElement = this.store.document.objects[currentScopeId];
		if (!scopeElement) return false;
		// Single-element scope: only the scope element itself is editable.
		if (!isContainer(scopeElement)) return elementId === currentScopeId;

		const childIds = getContainerChildIds(scopeElement);
		if (!childIds) return false;
		return childIds.includes(elementId);
	}

	// --- Artboard ---

	/**
	 * Select an artboard
	 */
	public selectArtboard(id: string | null): void {
		this.store.selectedArtboardId = id;

		if (!id) {
			setArtboardSelectionOverlay(this.store.uiOverlayState, null);
			return;
		}

		const artboard = this.store.document.artboards.find((a) => a.id === id);
		if (artboard) {
			const bounds = getArtboardBounds(artboard);
			setArtboardSelectionOverlay(this.store.uiOverlayState, {
				bounds,
				handles: createArtboardHandles(bounds),
			});
		}
	}

	// --- Layer ---

	/**
	 * Set current layer
	 */
	public setCurrentLayer(layerId: string): void {
		const layer = findLayer(this.store.document.layerNodes, layerId);
		if (layer) {
			this.store.currentLayerId = layerId;
		}
	}

	/**
	 * Make the frontmost layer holding any of these elements the current layer,
	 * so the commands that act on the current layer reach the selection.
	 */
	public followLayerOf(elementIds: readonly string[]): void {
		const rootIds = new Set(
			elementIds.map((id) => this.getAncestorIds(id).at(-1) ?? id),
		);
		const frontmost = collectLayersInDrawOrder(this.store.document).findLast(
			(layer) => layer.elementIds.some((id) => rootIds.has(id)),
		);
		if (frontmost) this.store.currentLayerId = frontmost.id;
	}

	// --- Private Helpers ---

	private pruneDeletedElements(): void {
		const before = this.store.selectedElementIds.length;
		this.store.selectedElementIds = this.store.selectedElementIds.filter(
			(id) => this.store.document.objects[id],
		);
		this.ensureKeyObjectValid();
		if (this.store.selectedElementIds.length === 0 && before > 0) {
			this.store.selectionBounds = null;
			setSelectionOverlay(this.store.uiOverlayState, null);
		}
	}

	/** Whether a layer holds the element's top-level container. */
	private isHeldByLayer(elementId: string): boolean {
		const rootId = this.getAncestorIds(elementId).at(-1) ?? elementId;
		return listLayers(this.store.document.layerNodes).some((l) =>
			l.elementIds.includes(rootId),
		);
	}

	/** Containers enclosing the element, nearest first. */
	private getAncestorIds(elementId: string): string[] {
		const ancestorIds: string[] = [];
		for (
			let parentId = this.spatial.getParentGroupId(elementId);
			parentId;
			parentId = this.spatial.getParentGroupId(parentId)
		) {
			ancestorIds.push(parentId);
		}
		return ancestorIds;
	}

	/** Drop the key object when it is no longer part of the selection. */
	private ensureKeyObjectValid(): void {
		if (
			this.store.keyObjectId &&
			!this.store.selectedElementIds.includes(this.store.keyObjectId)
		) {
			this.store.keyObjectId = null;
		}
	}

	public updateSelectionBounds(): void {
		this.pruneDeletedElements();

		if (this.store.selectedElementIds.length === 0) {
			this.store.selectionBounds = null;
			setSelectionOverlay(this.store.uiOverlayState, null);
			return;
		}

		let combinedBounds: BoundingBox | null = null;
		for (const id of this.store.selectedElementIds) {
			const elBounds = this.spatial.getWorldGeometryBounds(id);
			if (elBounds) {
				if (!combinedBounds) {
					combinedBounds = { ...elBounds };
				} else {
					combinedBounds.minX = Math.min(combinedBounds.minX, elBounds.minX);
					combinedBounds.minY = Math.min(combinedBounds.minY, elBounds.minY);
					combinedBounds.maxX = Math.max(combinedBounds.maxX, elBounds.maxX);
					combinedBounds.maxY = Math.max(combinedBounds.maxY, elBounds.maxY);
				}
			}
		}
		if (combinedBounds) {
			combinedBounds.width = combinedBounds.maxX - combinedBounds.minX;
			combinedBounds.height = combinedBounds.maxY - combinedBounds.minY;
		}
		this.store.selectionBounds = combinedBounds;
	}
}

// --- Helper ---

function createArtboardHandles(
	bounds: BoundingBox,
): ArtboardSelectionUIData["handles"] {
	const { minX, maxX, minY, maxY } = bounds;
	const midX = (minX + maxX) / 2;
	const midY = (minY + maxY) / 2;

	return [
		{ x: minX, y: maxY, position: "nw" },
		{ x: midX, y: maxY, position: "n" },
		{ x: maxX, y: maxY, position: "ne" },
		{ x: maxX, y: midY, position: "e" },
		{ x: maxX, y: minY, position: "se" },
		{ x: midX, y: minY, position: "s" },
		{ x: minX, y: minY, position: "sw" },
		{ x: minX, y: midY, position: "w" },
	];
}

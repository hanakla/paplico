import { deepClone } from "valtio/vanilla/utils";
import { buildSkewBarsOverlay } from "../renderer/ui/builders/skewBars";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import { OVERLAY_Z, UI_THEME } from "../renderer/ui/theme";
import type { AnyArtObject, ElementTransform, Viewport } from "../schema";
import { filterOutContainerDescendants } from "../utils/elementQuery";
import { calculateLocalElementBounds } from "../utils/geometry/elementBounds";
import {
	applyWorldAffineToTransform,
	inverseTransformPoint,
	inverseTransformVector,
	keepPointInPlace,
	screenToWorld,
} from "../utils/geometry/space/coordinates";
import {
	frameCenter,
	resolveSelectionFrame,
	type SelectionFrame,
} from "../utils/geometry/space/selectionFrame";
import type { PointerEventData, Tool } from "./Tool";
import type { ToolContext } from "./ToolContext";

/** Screen-space pick radius for click-to-select, converted to world by zoom. */
const PICK_TOLERANCE_SCREEN_PX = 6;

/**
 * Where the skew tool shears around: each element's own centre, or the centre
 * of the whole selection's bounds so the elements shear together as one.
 */
export type SkewPivot = "each" | "selection";

interface SkewToolOptions {
	pivot: SkewPivot;
}

interface SkewTarget {
	elementId: string;
	/** The element's transform at tool start (immutable baseline). */
	transform: ElementTransform;
	/** The centre of the element's local bounds, which the shear keeps in place. */
	center: { x: number; y: number };
	/** The transform its ancestors place it under, null when there is none. */
	ancestorTransform: ElementTransform | null;
}

/**
 * Skew (shear) transform tool. Drag on the selected element(s): the drag's
 * horizontal component shears horizontally (`skewX`), the vertical component
 * shears vertically (`skewY`). It writes `transform.skewX` / `transform.skewY`
 * (radians) directly on each selected element — a selected group shears its
 * children as one — with no geometry rewrite, since skew already flows through
 * the transform math and the renderer. With the "selection" pivot a
 * multi-element selection is sheared in world space around its bounds centre,
 * so the elements also shift as one sheared whole. A single element always
 * shears in its own space, like SelectTool handles a single element.
 */
export class SkewTool implements Tool {
	public readonly name = "skew";

	private context: ToolContext;
	private pivot: SkewPivot;
	private targets: SkewTarget[] = [];
	/** The frame the bars sit on and drags are read in, like the selection frame. */
	private frame: SelectionFrame | null = null;
	private initialized = false;

	// Session-accumulated skew (radians), folded in on each pointer up so
	// successive drags compound.
	private accumSkewX = 0;
	private accumSkewY = 0;

	// Active drag start in world space; null when not dragging.
	private dragStart: { x: number; y: number } | null = null;
	private dragSkewX = 0;
	private dragSkewY = 0;
	/** Which shear axis the active drag controls: a bar restricts to one. */
	private dragAxis: "x" | "y" | "free" = "free";

	public constructor(context: ToolContext, options: SkewToolOptions) {
		this.context = context;
		this.pivot = options.pivot;

		// Stay active even with no selection so the user can click an object
		// (Shift to multi-select) and skew it without pre-selecting.
		this.rebuildTargets();
		this.initialized = true;
	}

	/**
	 * Snapshot the current selection into skew targets + combined bounds and
	 * reset the accumulated skew (a fresh selection is a fresh baseline). Called
	 * on construction and whenever the selection changes while the tool is active.
	 */
	private rebuildTargets(): void {
		const selectedIds = this.selectedTargetIds();
		this.targets = [];
		// Skew operates on the selected elements' transforms directly (not
		// flattened leaves): shearing a group's transform shears its children
		// together.
		const elementsMap = new Map(Object.entries(this.context.getObjects()));
		for (const id of selectedIds) {
			const element = this.context.getElement(id);
			if (!element || !this.context.getBounds(id)) continue;
			const local = calculateLocalElementBounds(element, elementsMap);
			this.targets.push({
				elementId: id,
				transform: deepClone(element.transform),
				center: {
					x: (local.minX + local.maxX) / 2,
					y: (local.minY + local.maxY) / 2,
				},
				ancestorTransform: this.context.getAncestorTransform(id),
			});
		}
		this.frame = resolveSelectionFrame(
			this.targets.map((t) => t.elementId),
			(id) => this.context.getElementFrame(id),
			(id) => this.context.getWorldGeometryBounds(id),
		);
		this.accumSkewX = 0;
		this.accumSkewY = 0;
		this.dragSkewX = 0;
		this.dragSkewY = 0;
		this.dragStart = null;
		this.dragAxis = "free";
		this.emitGizmo();
	}

	/**
	 * Keep targets in sync when the selection changes from outside the tool.
	 * Called by many engine events (renders, zoom, document changes), so it must
	 * never disturb an in-progress skew: rebuilding resets dragStart/accumulated
	 * skew, which would wipe a live drag (text previews trigger these refreshes
	 * mid-drag). Rebuild only when idle and the selection set actually changed.
	 */
	public refreshUI(): void {
		if (!this.initialized || this.dragStart) return;
		const current = this.selectedTargetIds();
		const unchanged =
			current.length === this.targets.length &&
			current.every((id, index) => this.targets[index]?.elementId === id);
		if (unchanged) {
			this.emitGizmo();
			return;
		}
		this.rebuildTargets();
	}

	/** Switching the pivot re-previews an uncommitted skew around the new one. */
	public setOptions(options: Partial<SkewToolOptions>): void {
		if (options.pivot == null || options.pivot === this.pivot) return;
		this.pivot = options.pivot;
		if (
			this.accumSkewX + this.dragSkewX !== 0 ||
			this.accumSkewY + this.dragSkewY !== 0
		) {
			this.preview();
		}
	}

	public onPointerDown(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (!this.initialized) return;
		if (event.button !== undefined && event.button !== 0) return;
		if (this.context.isReadonly()) return;

		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		// A press on a shear bar starts an axis-restricted drag.
		const barHit = this.context.uiHitTest({ x: event.x, y: event.y });
		if (barHit?.overlayKey === OVERLAY_KEYS.skewHandles && this.frame) {
			if (
				!this.targets.some((t) => this.context.isElementLocked(t.elementId))
			) {
				this.dragAxis = barHit.hitId === "skew-x" ? "x" : "y";
				this.dragStart = world;
				this.dragSkewX = 0;
				this.dragSkewY = 0;
			}
			return;
		}

		const tolerance = PICK_TOLERANCE_SCREEN_PX / viewport.zoom;
		const hit = this.context.findElementAtPoint(world.x, world.y, tolerance);
		const selectedIds = this.context.getSelectedElementIds();

		// Shift+click toggles the hit element in/out of the selection (no skew).
		if (event.shiftKey) {
			if (hit && this.context.isElementEditable(hit.id)) {
				const bounds = this.context.getBounds(hit.id);
				if (bounds) {
					this.commitPendingSkew();
					this.context.elementToggleSelect(hit.id, bounds);
					this.rebuildTargets();
					this.context.uiRefreshSelectionUI(false);
				}
			}
			return;
		}

		// Click on an unselected element replaces the selection with it.
		if (
			hit &&
			this.context.isElementEditable(hit.id) &&
			!selectedIds.includes(hit.id)
		) {
			const bounds = this.context.getBounds(hit.id);
			if (bounds) {
				this.commitPendingSkew();
				this.context.elementSelect(hit.id, bounds);
				this.rebuildTargets();
				this.context.uiRefreshSelectionUI(false);
				// Continue the same gesture into a skew drag on the new selection.
				this.dragStart = world;
				this.dragSkewX = 0;
				this.dragSkewY = 0;
			}
			return;
		}

		// Click on the current selection begins a skew drag (unless it is locked).
		if (this.frame && isInsideFrame(this.frame, world)) {
			if (
				!this.targets.some((t) => this.context.isElementLocked(t.elementId))
			) {
				this.dragStart = world;
				this.dragSkewX = 0;
				this.dragSkewY = 0;
			}
			return;
		}

		// Empty-space click clears the selection.
		this.commitPendingSkew();
		this.context.selectionClear();
		this.rebuildTargets();
		this.context.uiRefreshSelectionUI(false);
	}

	/** Commit any previewed-but-uncommitted skew so a selection change keeps it. */
	private commitPendingSkew(): void {
		const totalX = this.accumSkewX + this.dragSkewX;
		const totalY = this.accumSkewY + this.dragSkewY;
		if (totalX === 0 && totalY === 0) return;
		const updates = this.buildUpdates(totalX, totalY);
		if (updates) this.context.applyDeformation(updates);
	}

	public onPointerMove(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (!this.initialized || !this.dragStart || !this.frame) return;

		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		// The drag is read along the frame's own axes, so a tilted frame shears
		// along its tilted edges.
		let { x: dx, y: dy } = inverseTransformVector(
			world.x - this.dragStart.x,
			world.y - this.dragStart.y,
			this.frame.matrix,
		);
		// A bar drag restricts the shear to its own axis; otherwise Shift locks
		// the shear to the dominant drag axis (skewX- or skewY-only).
		if (this.dragAxis === "x") {
			dy = 0;
		} else if (this.dragAxis === "y") {
			dx = 0;
		} else if (event.shiftKey) {
			if (Math.abs(dx) >= Math.abs(dy)) {
				dy = 0;
			} else {
				dx = 0;
			}
		}
		// Horizontal drag shears against the frame's half-height, vertical drag
		// against its half-width; atan yields the shear angle skew* expects.
		const refX = Math.max(this.frame.bounds.height / 2, 1e-3);
		const refY = Math.max(this.frame.bounds.width / 2, 1e-3);
		this.dragSkewX = Math.atan(dx / refX);
		// The vertical bar sits on the left edge, so that edge follows the
		// pointer; a positive skewY raises the right edge instead.
		this.dragSkewY = Math.atan(-dy / refY);
		this.preview();
		// Slide the dragged bar along its axis so it follows the pointer.
		this.emitGizmo({
			x: this.dragAxis === "x" ? dx : 0,
			y: this.dragAxis === "y" ? dy : 0,
		});
	}

	public onPointerUp(): void {
		if (!this.initialized || !this.dragStart) return;
		// Fold this drag into the session total so the next drag compounds.
		this.accumSkewX += this.dragSkewX;
		this.accumSkewY += this.dragSkewY;
		this.dragSkewX = 0;
		this.dragSkewY = 0;
		this.dragStart = null;
		this.dragAxis = "free";
		this.emitGizmo();
	}

	public onKeyDown(event: KeyboardEvent): boolean {
		if (!this.initialized) return false;
		if (event.code === "Enter") {
			this.applyDeformation();
			return true;
		}
		// Escape falls through to onCancel.
		return false;
	}

	public onCancel(): void {
		if (!this.initialized) return;
		this.initialized = false;
		this.context.uiSetOverlay(OVERLAY_KEYS.skewHandles, null);
		this.context.clearDeformationPreview(this.targets.map((t) => t.elementId));
		this.restoreOriginal();
		this.context.complete();
	}

	public dispose(): void {
		this.context.uiSetOverlay(OVERLAY_KEYS.skewHandles, null);
	}

	public getCursor(): string {
		return this.dragStart ? "grabbing" : "grab";
	}

	/**
	 * Commit the accumulated skew to the document. Also called by Paplico when
	 * switching away from the tool (mirrors MeshDeformTool).
	 */
	public applyDeformation(options: { complete?: boolean } = {}): void {
		const shouldComplete = options.complete ?? true;
		if (!this.initialized) {
			if (shouldComplete) this.context.complete();
			return;
		}
		this.initialized = false;

		const totalX = this.accumSkewX + this.dragSkewX;
		const totalY = this.accumSkewY + this.dragSkewY;
		if (totalX === 0 && totalY === 0) {
			this.context.clearDeformationPreview(
				this.targets.map((t) => t.elementId),
			);
			if (shouldComplete) this.context.complete();
			return;
		}

		const updates = this.buildUpdates(totalX, totalY);
		if (updates) this.context.applyDeformation(updates);
		if (shouldComplete) this.context.complete();
	}

	private preview(): void {
		const updates = this.buildUpdates(
			this.accumSkewX + this.dragSkewX,
			this.accumSkewY + this.dragSkewY,
		);
		if (!updates) return;
		this.context.previewDeformation(updates);
		this.context.uiRefreshSelectionUI(false);
	}

	private restoreOriginal(): void {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return;
		this.context.restoreOriginal(
			this.targets.map((t) => ({
				elementId: t.elementId,
				layerId,
				updates: { transform: { ...t.transform } },
			})),
		);
	}

	/** Publish the two capsule shear bars (or clear them with no selection). */
	private emitGizmo(offset: { x: number; y: number } = { x: 0, y: 0 }): void {
		if (!this.frame) {
			this.context.uiSetOverlay(OVERLAY_KEYS.skewHandles, null);
			return;
		}
		const zoom = this.context.getViewport()?.viewport.zoom ?? 1;
		this.context.uiSetOverlay(OVERLAY_KEYS.skewHandles, {
			zIndex: OVERLAY_Z.selection,
			primitives: buildSkewBarsOverlay(this.frame, zoom, offset, UI_THEME),
		});
	}

	/** A selected container already shears its descendants, so they are not targets of their own. */
	private selectedTargetIds(): string[] {
		return filterOutContainerDescendants(
			this.context.getSelectedElementIds(),
			this.context.getObjects(),
		);
	}

	private buildUpdates(
		skewX: number,
		skewY: number,
	): Array<{
		elementId: string;
		layerId: string;
		updates: Partial<AnyArtObject>;
	}> | null {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return null;
		const frame = this.targets.length > 1 ? this.frame : null;
		if (this.pivot === "selection" && frame) {
			// World shear around the selection's centre: p' = L·(p − c) + c.
			const tanX = Math.tan(skewX);
			const tanY = Math.tan(skewY);
			const { x: cx, y: cy } = frameCenter(frame);
			const shear = { m00: 1, m01: tanX, m10: tanY, m11: 1 };
			return this.targets.map((t) => ({
				elementId: t.elementId,
				layerId,
				updates: {
					transform: applyWorldAffineToTransform(
						t.transform,
						t.ancestorTransform,
						shear,
						-tanX * cy,
						-tanY * cx,
					),
				} as Partial<AnyArtObject>,
			}));
		}
		return this.targets.map((t) => ({
			elementId: t.elementId,
			layerId,
			updates: {
				transform: keepPointInPlace(
					t.transform,
					{
						...t.transform,
						skewX: (t.transform.skewX ?? 0) + skewX,
						skewY: (t.transform.skewY ?? 0) + skewY,
					},
					t.center,
				),
			} as Partial<AnyArtObject>,
		}));
	}
}

/** Whether a world point falls inside the frame's box. */
function isInsideFrame(
	frame: SelectionFrame,
	world: { x: number; y: number },
): boolean {
	const p = inverseTransformPoint(world.x, world.y, frame.matrix);
	const { minX, minY, maxX, maxY } = frame.bounds;
	return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
}

import { buildReflectAxisOverlay } from "../renderer/ui/builders/reflectAxis";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import { OVERLAY_Z, UI_THEME } from "../renderer/ui/theme";
import type { AnyArtObject, Point, Viewport } from "../schema";
import { filterOutContainerDescendants } from "../utils/elementQuery";
import { reflectionAffine } from "../utils/geometry/space/affine";
import {
	applyWorldAffineToTransform,
	screenToWorld,
} from "../utils/geometry/space/coordinates";
import {
	frameCenter,
	worldSelectionFrame,
} from "../utils/geometry/space/selectionFrame";
import { constrainAxis } from "./SelectTool";
import {
	dragStartThresholdScreenPx,
	type PointerEventData,
	type Tool,
} from "./Tool";
import type { ToolContext } from "./ToolContext";

/** Screen-space pick radius for click-to-select, converted to world by zoom. */
const PICK_TOLERANCE_SCREEN_PX = 6;
/**
 * Screen-space radius around the reference point inside which the pointer
 * aims no axis, since a pixel of travel there swings the axis widely.
 */
const AIM_DEAD_ZONE_SCREEN_PX = 4;

interface Press {
	screen: Point;
	world: Point;
	/** Screen-space travel below which the press counts as a click. */
	clickSlop: number;
	/**
	 * The reference point the drag aims from, fixed when the drag begins since
	 * the previewed bounds move the selection centre. Null while still a click.
	 */
	dragOrigin: Point | null;
}

/**
 * Reflect tool, after Illustrator's. The mirror axis runs through a reference
 * point, which starts at the centre of the selection; a click moves it. A drag
 * aims the axis from the reference point at the pointer and previews the
 * mirrored selection, Shift holding the axis to 45° steps; releasing bakes the
 * mirror into the selection.
 */
export class ReflectTool implements Tool {
	public readonly name = "reflect";

	private context: ToolContext;
	/**
	 * The selection without descendants of selected containers, since a
	 * container's mirror already reaches them.
	 */
	private selectedIds: string[] = [];
	/** The reference point a click placed; null keeps it at the selection centre. */
	private placedOrigin: Point | null = null;
	private press: Press | null = null;
	/** The axis angle the drag previews, null until the drag aims one. */
	private axisAngle: number | null = null;

	public constructor(context: ToolContext) {
		this.context = context;
		this.selectedIds = this.selectedTargetIds();
		this.emitOverlay();
	}

	/**
	 * Follow a selection changed from outside the tool. A new selection puts the
	 * reference point back at its centre. A live drag is left alone, since
	 * engine events call this mid-drag too.
	 */
	public refreshUI(): void {
		if (this.press) return;
		const current = this.selectedTargetIds();
		const changed =
			current.length !== this.selectedIds.length ||
			current.some((id, index) => this.selectedIds[index] !== id);
		if (changed) {
			this.selectedIds = current;
			this.placedOrigin = null;
		}
		this.emitOverlay();
	}

	public onPointerDown(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (event.button !== undefined && event.button !== 0) return;
		if (this.context.isReadonly()) return;

		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		// With nothing selected, a click picks the object to reflect.
		if (this.selectedIds.length === 0) {
			const tolerance = PICK_TOLERANCE_SCREEN_PX / viewport.zoom;
			const hit = this.context.findElementAtPoint(world.x, world.y, tolerance);
			const bounds = hit && this.context.getBounds(hit.id);
			if (!hit || !bounds || !this.context.isElementEditable(hit.id)) return;
			this.context.elementSelect(hit.id, bounds);
			this.context.uiRefreshSelectionUI(false);
			this.refreshUI();
			return;
		}

		if (this.selectedIds.some((id) => this.context.isElementLocked(id))) {
			return;
		}
		this.press = {
			screen: { x: event.x, y: event.y },
			world,
			clickSlop: dragStartThresholdScreenPx(event.pointerType),
			dragOrigin: null,
		};
	}

	public onPointerMove(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const press = this.press;
		if (!press) return;
		if (
			!press.dragOrigin &&
			Math.hypot(event.x - press.screen.x, event.y - press.screen.y) <
				press.clickSlop
		) {
			return;
		}
		press.dragOrigin ??= this.origin();
		const origin = press.dragOrigin;
		if (!origin) return;
		const world = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		const offset: [number, number] = [world.x - origin.x, world.y - origin.y];
		if (Math.hypot(...offset) * viewport.zoom < AIM_DEAD_ZONE_SCREEN_PX) return;
		const [dx, dy] = event.shiftKey ? constrainAxis(...offset) : offset;
		this.axisAngle = Math.atan2(dy, dx);
		this.preview(origin, this.axisAngle);
		this.emitOverlay();
	}

	public onPointerUp(event?: PointerEventData): void {
		const press = this.press;
		if (!press) return;
		this.press = null;

		if (!press.dragOrigin) {
			this.placedOrigin = press.world;
			this.emitOverlay();
			return;
		}

		const dragOrigin = press.dragOrigin;
		const angle = this.axisAngle;
		this.axisAngle = null;
		this.context.clearDeformationPreview(this.selectedIds);
		if (angle !== null) {
			const explicitOrigin = this.placedOrigin !== null;
			if (event?.altKey) {
				this.context.transformCopies(this.selectedIds, (copyIds) =>
					this.context.elementsReflect(copyIds, dragOrigin, angle, {
						copy: true,
						explicitOrigin,
					}),
				);
				this.selectedIds = this.selectedTargetIds();
			} else {
				this.context.elementsReflect(this.selectedIds, dragOrigin, angle, {
					explicitOrigin,
				});
			}
		}
		this.context.uiRefreshSelectionUI(false);
		this.emitOverlay();
	}

	/** Escape drops a live press, so releasing afterwards mirrors nothing. */
	public onKeyDown(event: KeyboardEvent): boolean {
		if (event.code !== "Escape" || !this.press) return false;
		this.onCancel();
		return true;
	}

	public onCancel(): void {
		if (this.axisAngle !== null) {
			this.context.clearDeformationPreview(this.selectedIds);
			this.context.uiRefreshSelectionUI(false);
		}
		this.press = null;
		this.axisAngle = null;
		this.emitOverlay();
	}

	public dispose(): void {
		this.context.uiSetOverlay(OVERLAY_KEYS.reflectAxis, null);
	}

	public getCursor(): string {
		return "crosshair";
	}

	private selectedTargetIds(): string[] {
		return filterOutContainerDescendants(
			this.context.getSelectedElementIds(),
			this.context.getObjects(),
		);
	}

	/**
	 * The reference point: where a click placed it, else the centre of the
	 * selection frame, the same centre the flip buttons mirror across.
	 */
	private origin(): Point | null {
		if (this.placedOrigin) return this.placedOrigin;
		const frame = worldSelectionFrame(this.selectedIds, (id) =>
			this.context.getWorldGeometryBounds(id),
		);
		return frame && frameCenter(frame);
	}

	/** Show the selection mirrored across the axis without writing the document. */
	private preview(origin: Point, angle: number): void {
		const layerId = this.context.getCurrentLayerId();
		if (!layerId) return;
		const map = reflectionAffine(origin, angle);
		const linear = { m00: map.a, m01: map.c, m10: map.b, m11: map.d };
		this.context.previewDeformation(
			this.selectedIds.flatMap((elementId) => {
				const element = this.context.getElement(elementId);
				if (!element) return [];
				return [
					{
						elementId,
						layerId,
						updates: {
							transform: applyWorldAffineToTransform(
								element.transform,
								this.context.getAncestorTransform(elementId),
								linear,
								map.e,
								map.f,
							),
						} as Partial<AnyArtObject>,
					},
				];
			}),
		);
		this.context.uiRefreshSelectionUI(false);
	}

	private emitOverlay(): void {
		const origin =
			this.press?.dragOrigin ??
			(this.selectedIds.length > 0 ? this.origin() : null);
		if (!origin) {
			this.context.uiSetOverlay(OVERLAY_KEYS.reflectAxis, null);
			return;
		}
		const zoom = this.context.getViewport()?.viewport.zoom ?? 1;
		this.context.uiSetOverlay(OVERLAY_KEYS.reflectAxis, {
			zIndex: OVERLAY_Z.selection,
			primitives: buildReflectAxisOverlay(
				origin,
				this.axisAngle,
				zoom,
				UI_THEME,
			),
		});
	}
}

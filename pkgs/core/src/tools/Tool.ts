import type { ElementHit } from "../document/SpatialIndex";
import type { ToolSession } from "../renderer/types";
import type { CustomElement, Viewport } from "../schema";

/**
 * Screen-px the pointer must travel past before a press becomes a drag.
 * A pen or finger contact wobbles more than a mouse, so it gets more room.
 */
export function dragStartThresholdScreenPx(
	pointerType: PointerEventData["pointerType"],
): number {
	return pointerType === "mouse" ? 3 : 8;
}

/** How long a press must be held before a tool treats it as a long press. */
export const LONG_PRESS_MS = 400;

/** The tool session that lists the elements under a long press for the user to choose one. */
export function elementCandidatesSession(
	point: { x: number; y: number },
	hits: readonly ElementHit[],
): ToolSession {
	return {
		type: "element-candidates",
		point,
		candidates: hits.map((hit) => ({
			elementId: hit.element.id,
			depth: hit.depth,
		})),
	};
}

/** Every field of a coalesced sample; a new field must be listed here to be compared. */
const COALESCED_SAMPLE_KEYS = Object.keys({
	x: true,
	y: true,
	pressure: true,
	tiltX: true,
	tiltY: true,
	twist: true,
	timeStamp: true,
} satisfies Record<
	keyof CoalescedPointerSample,
	true
>) as (keyof CoalescedPointerSample)[];

/**
 * Whether a pointermove carries the same coalesced batch as the one before,
 * which some input stacks deliver twice: appending it again would step the
 * stroke back and forth.
 */
export function areCoalescedBatchesEqual(
	previous: PointerEventData["coalesced"],
	current: NonNullable<PointerEventData["coalesced"]>,
): boolean {
	if (!previous || previous.length !== current.length) return false;
	return previous.every((sample, index) =>
		COALESCED_SAMPLE_KEYS.every((key) => sample[key] === current[index][key]),
	);
}

export interface PointerEventData {
	x: number; // screen coordinates
	y: number;
	pressure: number; // 0.0~1.0
	tiltX: number; // -90~90 degrees
	tiltY: number;
	/** Pen barrel rotation (PointerEvent.twist, 0-359 degrees; 0 without hardware support). */
	twist: number;
	pointerType: "mouse" | "pen" | "touch";
	button: number;
	contactWidth: number; // PointerEvent.width (contact geometry in CSS pixels)
	contactHeight: number; // PointerEvent.height (contact geometry in CSS pixels)
	shiftKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	/** DOMHighResTimeStamp of the event, on the performance.now() clock. */
	timeStamp: number;
	/**
	 * getCoalescedEvents() samples for this pointermove, oldest first (the
	 * last one matches the dispatched event). Drawing tools append every
	 * sample so fast strokes lose no input between frames.
	 */
	coalesced?: readonly CoalescedPointerSample[];
	/**
	 * The input never reached a canvas, as with Paplico.dispatchDocumentPointer.
	 * Its screen position is not on any canvas, so tools skip whatever reads
	 * canvas pixels, such as the pen's long-press color pick.
	 */
	offCanvas?: boolean;
	/** Development-only identity and timing for diagnosing duplicate input delivery. */
	diagnostics?: {
		eventId: number;
		sourceId: number;
		type: string;
		pointerId: number;
		buttons: number;
		isTrusted: boolean;
		receivedAt: number;
	};
}

/** One raw input sample from PointerEvent.getCoalescedEvents(). */
export interface CoalescedPointerSample {
	x: number; // screen coordinates
	y: number;
	pressure: number;
	tiltX: number;
	tiltY: number;
	twist: number;
	/** DOMHighResTimeStamp of the sample (performance.now() clock). */
	timeStamp: number;
}

export interface WheelEventData {
	x: number; // screen coordinates
	y: number;
	deltaY: number;
	ctrlKey: boolean;
}

export interface TouchGestureEventData {
	phase: "start" | "update" | "end";
	/** Two-finger centroid (screen px, canvas-relative). */
	centerX: number;
	centerY: number;
	/** Centroid movement since the gesture start (screen px). */
	deltaX: number;
	deltaY: number;
	/** Finger-distance ratio since the gesture start (pinch scale). */
	scale: number;
}

export interface Tool {
	readonly name: string;

	/**
	 * Called when pointer is pressed down
	 */
	onPointerDown(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void;

	/**
	 * Called when pointer moves (only while pressed)
	 */
	onPointerMove(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void;

	/**
	 * Called when pointer is released
	 */
	onPointerUp(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void;

	/**
	 * Called when pointer is double-clicked
	 */
	onDoubleClick?(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void;

	/**
	 * Called when the pointer leaves the canvas, so the tool drops what it
	 * marked under the pointer. A drag cut short by the leave has already
	 * ended through onPointerUp.
	 */
	onPointerLeave?(): void;

	/**
	 * Called when the tool operation should be cancelled (e.g., Escape key)
	 */
	onCancel(): void;

	/**
	 * Asked after each move of a pressed mouse. While it returns true, the
	 * cursor is hidden and the drag goes on past the edge of the screen. The
	 * positions in the events then leave the canvas.
	 */
	shouldLockPointer?(): boolean;

	/**
	 * Returns the CSS cursor string for this tool
	 */
	getCursor(): string;

	/**
	 * Called when a key is pressed.
	 * Returns true if the tool handled the event (prevents default behavior).
	 */
	onKeyDown?(
		event: KeyboardEvent,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean;

	/**
	 * Called on wheel input before the default canvas zoom / pan handling.
	 * Returns true if the tool consumed the event (e.g. 3D camera dolly).
	 */
	onWheel?(
		event: WheelEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean;

	/**
	 * Called when a two-finger touch gesture is promoted, before the default
	 * canvas pan/zoom handling. Returning true from the "start" phase claims
	 * the gesture (e.g. 3D camera pan/dolly); "update"/"end" phases follow
	 * only for a claimed gesture.
	 */
	onTouchGesture?(
		event: TouchGestureEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): boolean;

	/**
	 * Save tool-internal state that should be restored if the current
	 * pointer-down operation is interrupted by a multi-finger gesture.
	 */
	saveInterruptibleState?(): unknown;

	/**
	 * Restore state previously saved by saveInterruptibleState.
	 */
	restoreFromInterrupt?(state: unknown): void;

	/**
	 * Called externally when UI overlay should be refreshed from current state.
	 */
	refreshUI?(): void;

	/**
	 * Called when a selection made outside the tool is handed over to it: the
	 * selection carried over on tool switch, or the elements a paste selected.
	 */
	onSelectionHandedOver?(): void;

	/**
	 * Called after `onSelectionHandedOver` when a double click on a custom
	 * element switched to its tool.
	 */
	onElementOpened?(element: CustomElement): void;

	/**
	 * Called by Deselect All after the element selection is cleared, so a tool
	 * drops the selection it keeps on its own, such as path-edit's vertices.
	 */
	onDeselectAll?(): void;

	/**
	 * Called when a tool is disposed.
	 * TODO: Requiring
	 */
	dispose?(): void;
}

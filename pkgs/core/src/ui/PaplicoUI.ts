import {
	PAPLICO_MAX_ZOOM_SCALE,
	PAPLICO_MIN_ZOOM_SCALE,
} from "../document/constants";
import { Clipboard } from "../infra/Clipboard";
import {
	type ClipboardElements,
	readClipboardElements,
} from "../io/clipboardPayload";
import type { DocumentMigrator } from "../io/documentMigration";
import {
	defaultShortcutCommands as Cmds,
	type PaplicoShortcuts,
} from "../PaplicoShortcuts";
import { UI_THEME } from "../renderer/ui/theme";
import type { EraserToolUIData, ToolCursorUIData } from "../renderer/ui/types";
import type { AnyArtObject, BoundingBox, RawRGBA, Viewport } from "../schema";
import { PenTool } from "../tools/PenTool";
import type { PointerEventData, Tool } from "../tools/Tool";
import { Emitter } from "../utils/emitter";
import {
	clientToWorld,
	screenToWorld,
} from "../utils/geometry/space/coordinates";
import { matchKey } from "../utils/keyboard";

interface PaplicoUICallbacks {
	/** Reads clipboard elements an older version of Paplico copied. */
	migrator?: DocumentMigrator;
	getViewport: () => Viewport;
	setViewport: (viewport: Partial<Viewport>) => void;
	getCanvasSize: () => { width: number; height: number };
	getTool: () => Tool | null;
	isDrawing: () => boolean;
	setDrawing: (drawing: boolean) => void;
	isActiveTarget: () => boolean;
	activateTarget: () => void;
	requestRender: () => void;

	// Tool-specific
	getCurrentTool: () => string;
	getToolWidth: () => number;
	setToolWidth: (width: number) => void;
	getToolColor: () => RawRGBA;
	/** Optional pressure remap applied to pen/touch input (mouse is kept raw) */
	transformPressure?: (pressure: number) => number;
	/**
	 * Multiplier on the touch contact width by which finger input is lifted
	 * above the contact point while drawing (0 = draw at the contact point).
	 */
	getTouchDrawOffsetScale?: () => number;
	/** User-configured zoom ceiling; falls back to PAPLICO_MAX_ZOOM_SCALE when absent. */
	getMaxZoomScale?: () => number;

	// Yjs
	updateCursor?: (x: number, y: number) => void;
	clearCursor?: () => void;

	// Shortcut filter
	filterShortcutEvents?: (event: KeyboardEvent) => false | undefined;

	// Snapshotted before tooling so a gesture interrupt can restore the selection
	getSelectedElementIds?: () => string[];
	getSelectionBounds?: () => BoundingBox | null;

	// Restore element selection after gesture interrupt
	restoreSelection?: (ids: string[], bounds: BoundingBox | null) => void;

	// For multi-finger tap undo/redo
	getCommands?: () => { undo: () => void; redo: () => void };

	getShortcuts?: () => PaplicoShortcuts | null;

	// When true, the active tool manages its own focus target (e.g. text
	// editing textarea). Canvas.focus() is suppressed in pointerdown.
	isToolManagingFocus?: () => boolean;

	/** World position of a press handed to the tool. */
	onToolPress?: (worldX: number, worldY: number) => void;
}

type PaplicoUIEvents = {
	toolCursorUpdate: ToolCursorUIData | null;
	eraserToolUpdate: EraserToolUIData | null;
	fileDrop: Array<{
		file: File;
		worldX: number;
		worldY: number;
	}>;
	doubleClick: { event: PointerEventData; rect: DOMRect };
	paste: {
		worldX: number;
		worldY: number;
		data:
			| { type: "text"; text: string }
			| { type: "imagefile"; file: File }
			| { type: "svg"; svg: string; fallbackImageFile?: File }
			| ({
					type: "artobject";
					elements: AnyArtObject[];
			  } & Pick<
					ClipboardElements,
					"externalResources" | "customElementSharedData" | "documentId"
			  >);
	};
};

// --- Gesture State (discriminated union) ---

type Point = { x: number; y: number };

type GestureIdle = { type: "idle" };

type GestureTooling = {
	type: "tooling";
	pointerId: number;
	/** The last move that reached the tool. */
	lastMove: PointerEvent | null;
	isPointerLockRequested: boolean;
};

type GesturePan = {
	type: "pan";
	start: Point;
	startViewport: { x: number; y: number; zoom: number; rotation: number };
};

type GestureToolSize = {
	type: "tool-size";
	pointerId: number;
	start: Point;
	startWidth: number;
};

/**
 * First finger held back from the tool until it is clear that no second
 * finger follows, so a multi-finger tap never reaches the tool as a click.
 */
type GesturePendingTouch = {
	type: "pending-touch";
	pointerId: number;
	event: PointerEvent;
	start: Point;
	timer: ReturnType<typeof setTimeout>;
};

type GesturePendingTap = {
	type: "pending-tap";
	startTime: number;
	fingerCount: number;
	startPositions: Map<number, Point>;
};

type GestureViewport = {
	type: "viewport";
	intent: "pan-zoom" | "rotation" | null;
	startAngle: number;
	startDistance: number;
	startZoom: number;
	startRotation: number;
	startViewport: Viewport;
	centerWorld: Point;
	centerScreen: Point;
	// Intent detection sampling
	sampleCount: number;
	sampleAngleSum: number;
	sampleCenterSum: number;
	sampleZoomSum: number;
	prevAngle: number;
	prevCenter: Point;
	prevDistance: number;
};

/** Two-finger gesture claimed by the active tool (Tool.onTouchGesture). */
type GestureToolGesture = {
	type: "tool-gesture";
	startDistance: number;
	startCenter: Point;
};

type GestureSafariTrackpad = {
	type: "safari-trackpad";
	startRotation: number;
	startZoom: number;
	cursorWorld: Point;
	cursorScreen: Point;
};

type GestureState =
	| GestureIdle
	| GestureTooling
	| GesturePan
	| GestureToolSize
	| GesturePendingTouch
	| GesturePendingTap
	| GestureViewport
	| GestureToolGesture
	| GestureSafariTrackpad;

const MULTI_FINGER_TAP_THRESHOLD = 300; // ms
const TAP_MOVE_THRESHOLD = 10; // px
const TOUCH_SETTLE_MS = 100; // wait for a possible second finger before tooling
const MAX_CONTACT_SIZE_PX = 100; // palm rejection threshold (CSS pixels)
const TOUCH_DRAW_OFFSET_BASE_PX = 60; // touch draw offset at scale 1 (CSS pixels)

/**
 * PaplicoUI - Handles all canvas input events
 * Manages pointer, keyboard, wheel, and drag & drop interactions
 */
export class PaplicoUI extends Emitter<PaplicoUIEvents> {
	private static readonly inputEventIds = new WeakMap<PointerEvent, number>();
	private static nextInputEventId = 0;
	private static nextInputSourceId = 0;
	private readonly inputSourceId = ++PaplicoUI.nextInputSourceId;

	private canvas: HTMLCanvasElement;
	private callbacks: PaplicoUICallbacks;

	private unlistenAbortController: AbortController | null = null;

	private isSpaceKeyDown = false;
	private canvasFocused = false;

	// Virtual modifier keys (for touch device overlay buttons)
	private _virtualShiftKey = false;

	// Pointer tracking
	private activePointers = new Map<number, Point>();
	private activePenPointerId: number | null = null;
	private rejectedPointers = new Set<number>();

	// Snapshot of selection state taken before tool.onPointerDown,
	// used to restore selection when a multi-finger gesture interrupts tooling.
	private preToolingSnapshot: {
		selectedIds: string[];
		selectionBounds: BoundingBox | null;
		toolState: unknown;
	} | null = null;

	/**
	 * Client position of the locked pointer, summed up from its movement: a
	 * locked pointer keeps reporting the place where it was locked.
	 */
	private lockedPointer: Point | null = null;

	// Gesture state (single object replaces all gesture-related properties)
	private gesture: GestureState = { type: "idle" };

	// Double-click detection
	private lastClickTime = 0;
	private lastClickX = 0;
	private lastClickY = 0;
	private lastCursorWorldPos: Point | null = null;
	private readonly DOUBLE_CLICK_THRESHOLD = 300; // ms
	private readonly DOUBLE_CLICK_DISTANCE = 5; // px

	// Bound event handlers (for cleanup)
	private boundHandlers: {
		pointerDown: (e: PointerEvent) => void;
		pointerMove: (e: PointerEvent) => void;
		pointerUp: (e: PointerEvent) => void;
		pointerCancel: (e: PointerEvent) => void;
		pointerLeave: (e: PointerEvent) => void;
		wheel: (e: WheelEvent) => void;
		keyDown: (e: KeyboardEvent) => void;
		keyUp: (e: KeyboardEvent) => void;
		dragOver: (e: DragEvent) => void;
		drop: (e: DragEvent) => void;
		paste: (e: ClipboardEvent) => void;
		gestureStart: ((e: Event) => void) | null;
		gestureChange: ((e: Event) => void) | null;
		gestureEnd: ((e: Event) => void) | null;
	};

	public constructor(canvas: HTMLCanvasElement, callbacks: PaplicoUICallbacks) {
		super();
		this.canvas = canvas;
		this.callbacks = callbacks;

		// Bind handlers
		// GestureEvent is only used for macOS trackpad (where PointerEvent gives 1 pointer).
		// On touch devices (iPad), PointerEvent gives 2 pointers so we use that instead.
		// Registering both causes them to compete and corrupt the viewport.
		const supportsGestureEvent =
			typeof globalThis !== "undefined" &&
			"GestureEvent" in globalThis &&
			!("ontouchstart" in globalThis);

		this.boundHandlers = {
			pointerDown: this.handlePointerDown.bind(this),
			pointerMove: this.handlePointerMove.bind(this),
			pointerUp: this.handlePointerUp.bind(this),
			pointerCancel: this.handlePointerCancel.bind(this),
			pointerLeave: this.handlePointerLeave.bind(this),
			wheel: this.handleWheel.bind(this),
			keyDown: this.handleKeyDown.bind(this),
			keyUp: this.handleKeyUp.bind(this),
			dragOver: this.handleDragOver.bind(this),
			drop: this.handleDrop.bind(this),
			paste: this.handlePaste.bind(this),
			gestureStart: supportsGestureEvent
				? this.handleGestureStart.bind(this)
				: null,
			gestureChange: supportsGestureEvent
				? this.handleGestureChange.bind(this)
				: null,
			gestureEnd: supportsGestureEvent
				? this.handleGestureEnd.bind(this)
				: null,
		};

		this.setupEventListeners();
	}

	/**
	 * Setup all event listeners
	 */
	private setupEventListeners(): void {
		this.unlistenAbortController = new AbortController();
		const signal = this.unlistenAbortController.signal;

		// Canvas touch behavior and focus model
		this.canvas.style.touchAction = "none";
		this.canvas.style.outline = "none";
		this.canvas.tabIndex = 0;

		// Track canvas focus via browser native focus events
		this.canvas.addEventListener("focus", () => this.setCanvasFocused(true), {
			signal,
		});
		this.canvas.addEventListener("blur", () => this.setCanvasFocused(false), {
			signal,
		});

		// Pointer events
		this.canvas.addEventListener(
			"pointerdown",
			this.boundHandlers.pointerDown,
			{ signal },
		);
		this.canvas.addEventListener(
			"pointermove",
			this.boundHandlers.pointerMove,
			{ signal },
		);
		this.canvas.addEventListener("pointerup", this.boundHandlers.pointerUp, {
			signal,
		});
		this.canvas.addEventListener(
			"pointercancel",
			this.boundHandlers.pointerCancel,
			{ signal },
		);
		this.canvas.addEventListener(
			"pointerleave",
			this.boundHandlers.pointerLeave,
			{ signal },
		);

		// Wheel event (passive: false for Safari)
		this.canvas.addEventListener("wheel", this.boundHandlers.wheel, {
			passive: false,
			signal,
		});

		document.addEventListener(
			"pointerlockchange",
			() => this.handlePointerLockChange(),
			{ signal },
		);

		// Keyboard events (on window)
		window.addEventListener("keydown", this.boundHandlers.keyDown, { signal });
		window.addEventListener("keyup", this.boundHandlers.keyUp, { signal });

		// Drag & drop
		this.canvas.addEventListener("dragover", this.boundHandlers.dragOver, {
			signal,
		});
		this.canvas.addEventListener("drop", this.boundHandlers.drop, { signal });

		// Clipboard paste
		window.addEventListener("paste", this.boundHandlers.paste, { signal });

		// Safari GestureEvent (macOS trackpad rotation)
		if (this.boundHandlers.gestureStart) {
			this.canvas.addEventListener(
				"gesturestart",
				this.boundHandlers.gestureStart,
				{ signal },
			);
			if (this.boundHandlers.gestureChange) {
				this.canvas.addEventListener(
					"gesturechange",
					this.boundHandlers.gestureChange,
					{ signal },
				);
			}
			if (this.boundHandlers.gestureEnd) {
				this.canvas.addEventListener(
					"gestureend",
					this.boundHandlers.gestureEnd,
					{ signal },
				);
			}
		}
	}

	public setVirtualShiftKey(pressed: boolean): void {
		this._virtualShiftKey = pressed;
	}

	/** Re-emit toolCursorUpdate with the last known cursor position */
	/**
	 * Hand keyboard focus back to the canvas.
	 *
	 * Tool key handlers require canvas focus.
	 */
	public focusCanvas(): void {
		this.canvas.focus({ preventScroll: true });
	}

	public refreshToolCursor(): void {
		if (this.lastCursorWorldPos) {
			this.updateToolCursor(this.lastCursorWorldPos);
		}
	}

	/**
	 * Cleanup all event listeners
	 */
	public destroy(): void {
		this.unlistenAbortController?.abort();
		this.dropPendingTouch();
		this.releasePointerLock();
	}

	// --- Pointer Events ---

	private handlePointerDown(e: PointerEvent): void {
		// The tool is already drawing a stroke this canvas did not start, such
		// as one from Paplico.dispatchDocumentPointer or on another canvas. The
		// press must not activate this canvas either: the stroke's canvas then
		// stops receiving its moves and release.
		if (this.gesture.type === "idle" && this.callbacks.isDrawing()) {
			e.preventDefault();
			return;
		}

		// Skip canvas focus when an overlay element owns focus (e.g. text
		// editing textarea), so iOS does not dismiss/re-show the keyboard.
		if (!this.callbacks.isToolManagingFocus?.()) {
			this.canvas.focus({ preventScroll: true });
		}

		// Activate before the tool sees the press: tools read the active view's
		// viewport.
		if (!this.callbacks.isActiveTarget()) this.callbacks.activateTarget();

		const tool = this.callbacks.getTool();
		if (!tool) return;

		const rect = this.canvas.getBoundingClientRect();
		const viewport = this.callbacks.getViewport();

		// --- Palm rejection ---
		if (e.pointerType === "pen") {
			this.activePenPointerId = e.pointerId;
		}

		if (
			e.pointerType === "touch" &&
			(this.activePenPointerId !== null ||
				e.width > MAX_CONTACT_SIZE_PX ||
				e.height > MAX_CONTACT_SIZE_PX)
		) {
			this.rejectedPointers.add(e.pointerId);
			e.preventDefault();
			return;
		}

		// Pen arrived while touch-based tooling is active → cancel touch, switch to pen
		if (
			e.pointerType === "pen" &&
			this.gesture.type === "tooling" &&
			this.gesture.pointerId !== e.pointerId
		) {
			tool.onCancel();
			this.callbacks.setDrawing(false);
			this.restorePreToolingSnapshot(tool);
			this.rejectedPointers.add(this.gesture.pointerId);
			this.activePointers.delete(this.gesture.pointerId);
			this.gesture = { type: "idle" };
		}
		if (e.pointerType === "pen" && this.gesture.type === "pending-touch") {
			this.rejectedPointers.add(this.gesture.pointerId);
			this.activePointers.delete(this.gesture.pointerId);
			this.dropPendingTouch();
		}

		// Track active pointers for multi-touch gesture detection
		this.activePointers.set(e.pointerId, {
			x: e.clientX - rect.left,
			y: e.clientY - rect.top,
		});

		// Two-finger detected: enter pending-tap state (defer gesture until movement)
		if (
			this.activePointers.size === 2 &&
			(this.gesture.type === "idle" ||
				this.gesture.type === "tooling" ||
				this.gesture.type === "pending-touch")
		) {
			// Cancel any in-progress tool operation from the first finger
			// and restore selection that onPointerDown may have cleared.
			if (this.gesture.type === "tooling") {
				tool.onCancel();
				this.callbacks.setDrawing(false);
				this.restorePreToolingSnapshot(tool);
			}
			if (this.gesture.type === "pending-touch") {
				clearTimeout(this.gesture.timer);
			}

			this.gesture = {
				type: "pending-tap",
				startTime: Date.now(),
				fingerCount: 2,
				startPositions: new Map(this.activePointers),
			};
			e.preventDefault();
			return;
		}

		// Three+ fingers during pending-tap: update finger count
		if (this.activePointers.size > 2 && this.gesture.type === "pending-tap") {
			this.gesture.fingerCount = this.activePointers.size;
			e.preventDefault();
			return;
		}

		// If already in active gesture, ignore additional pointers
		if (
			this.gesture.type === "viewport" ||
			this.gesture.type === "tool-gesture"
		) {
			e.preventDefault();
			return;
		}

		// Check if panning (middle button or space key)
		const shouldPan = e.button === 1 || this.isSpaceKeyDown;

		if (shouldPan) {
			this.gesture = {
				type: "pan",
				start: { x: e.clientX - rect.left, y: e.clientY - rect.top },
				startViewport: {
					x: viewport.x,
					y: viewport.y,
					zoom: viewport.zoom,
					rotation: viewport.rotation ?? 0,
				},
			};
			this.canvas.style.cursor = "grabbing";
			e.preventDefault();
			return;
		}

		if (
			e.button === 0 &&
			e.altKey &&
			(tool.name === "pen" || tool.name === "eraser")
		) {
			this.gesture = {
				type: "tool-size",
				pointerId: e.pointerId,
				start: { x: e.clientX - rect.left, y: e.clientY - rect.top },
				startWidth: this.callbacks.getToolWidth(),
			};
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				// Ignore pointer capture errors
			}
			e.preventDefault();
			return;
		}

		// Touch sends no hover moves before the press, so without this the
		// cursor would only appear once the finger has started moving.
		const pressed = this.createPointerEventData(e, rect);
		this.updateToolCursor(
			screenToWorld(pressed.x, pressed.y, viewport, rect.width, rect.height),
		);

		if (e.pointerType === "touch") {
			this.gesture = {
				type: "pending-touch",
				pointerId: e.pointerId,
				event: e,
				start: { x: e.clientX - rect.left, y: e.clientY - rect.top },
				timer: setTimeout(() => this.commitPendingTouch(), TOUCH_SETTLE_MS),
			};
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				// Ignore pointer capture errors
			}
			return;
		}

		this.startTooling(e, tool, rect, viewport);
	}

	/** Hand the press to the tool and enter the tooling gesture. */
	private startTooling(
		e: PointerEvent,
		tool: Tool,
		rect: DOMRect,
		viewport: Viewport,
	): void {
		// A stroke from another source began while this press was held back,
		// as a touch waiting to settle.
		if (this.callbacks.isDrawing()) return;

		// Double-click detection
		const now = Date.now();
		const x = e.clientX - rect.left;
		const y = e.clientY - rect.top;
		const timeDiff = now - this.lastClickTime;
		const distSq = (x - this.lastClickX) ** 2 + (y - this.lastClickY) ** 2;

		if (
			timeDiff < this.DOUBLE_CLICK_THRESHOLD &&
			distSq < this.DOUBLE_CLICK_DISTANCE ** 2
		) {
			// Double-click detected
			const eventData = this.createPointerEventData(e, rect);
			if (tool.onDoubleClick) {
				tool.onDoubleClick(eventData, viewport, rect.width, rect.height);
			}
			this.emit("doubleClick", { event: eventData, rect });
			this.lastClickTime = 0; // Reset to prevent triple-click
			// Fall through to the normal pointer-down flow: the second press must
			// still be able to start a drag (e.g. pulling a handle out of an
			// anchor right after double-clicking it).
		} else {
			this.lastClickTime = now;
		}
		this.lastClickX = x;
		this.lastClickY = y;

		// Save selection state before tool processes the pointer-down.
		// If a second finger arrives (gesture interrupt), we restore this snapshot.
		this.preToolingSnapshot = {
			selectedIds: [...(this.callbacks.getSelectedElementIds?.() ?? [])],
			selectionBounds: this.callbacks.getSelectionBounds?.() ?? null,
			toolState: tool.saveInterruptibleState?.(),
		};

		this.gesture = {
			type: "tooling",
			pointerId: e.pointerId,
			lastMove: null,
			isPointerLockRequested: false,
		};
		this.callbacks.setDrawing(true);
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			// Ignore pointer capture errors
		}

		const pressed = this.createPointerEventData(e, rect);
		const world = screenToWorld(
			pressed.x,
			pressed.y,
			viewport,
			rect.width,
			rect.height,
		);
		this.callbacks.onToolPress?.(world.x, world.y);

		tool.onPointerDown(pressed, viewport, rect.width, rect.height);
	}

	/** Deliver the held-back touch press once it is known to be a single finger. */
	private commitPendingTouch(): void {
		if (this.gesture.type !== "pending-touch") return;
		const { event } = this.gesture;
		this.dropPendingTouch();

		const tool = this.callbacks.getTool();
		if (!tool) return;
		this.startTooling(
			event,
			tool,
			this.canvas.getBoundingClientRect(),
			this.callbacks.getViewport(),
		);
	}

	/** Forget the held-back touch press without telling the tool. */
	private dropPendingTouch(): void {
		if (this.gesture.type !== "pending-touch") return;
		clearTimeout(this.gesture.timer);
		this.gesture = { type: "idle" };
	}

	private handlePointerMove(e: PointerEvent): void {
		if (this.rejectedPointers.has(e.pointerId)) {
			e.preventDefault();
			return;
		}

		// Tools read the active view's viewport, so hovering another view
		// would move their overlays to the wrong place.
		if (!this.callbacks.isActiveTarget()) return;

		const tool = this.callbacks.getTool();
		if (!tool) return;

		const rect = this.canvas.getBoundingClientRect();
		const viewport = this.callbacks.getViewport();

		// Update active pointer position (also register missed pointerdown as fallback)
		if (this.activePointers.has(e.pointerId) || e.pressure > 0) {
			this.activePointers.set(e.pointerId, {
				x: e.clientX - rect.left,
				y: e.clientY - rect.top,
			});
		}

		if (this.gesture.type === "pending-touch") {
			if (this.gesture.pointerId !== e.pointerId) return;
			const moved =
				Math.hypot(
					e.clientX - rect.left - this.gesture.start.x,
					e.clientY - rect.top - this.gesture.start.y,
				) > TAP_MOVE_THRESHOLD;
			if (!moved) return;
			this.commitPendingTouch();
		}

		// Fallback: cancel tooling if multiple pointers detected in move
		// (covers cases where second pointerdown event was missed)
		if (this.gesture.type === "tooling" && this.activePointers.size >= 2) {
			tool.onCancel();
			this.callbacks.setDrawing(false);
			this.restorePreToolingSnapshot(tool);
			this.gesture = {
				type: "pending-tap",
				startTime: Date.now(),
				fingerCount: this.activePointers.size,
				startPositions: new Map(this.activePointers),
			};
		}

		// pending-tap → check if fingers moved enough to promote to gesture
		if (this.gesture.type === "pending-tap" && this.activePointers.size >= 2) {
			let moved = false;
			for (const [id, startPos] of this.gesture.startPositions) {
				const current = this.activePointers.get(id);
				if (
					current &&
					Math.hypot(current.x - startPos.x, current.y - startPos.y) >
						TAP_MOVE_THRESHOLD
				) {
					moved = true;
					break;
				}
			}

			if (moved) {
				this.promoteToActiveGesture(viewport, rect);
			}
		}

		// Handle active gestures
		if (this.gesture.type === "tool-gesture" && this.activePointers.size >= 2) {
			this.updateToolGesture(rect, viewport);
			return;
		}
		if (this.gesture.type === "viewport" && this.activePointers.size >= 2) {
			this.updateViewportGesture(rect);
			return;
		}
		// Handle panning (rotation-aware)
		if (this.gesture.type === "pan") {
			const g = this.gesture;
			const canvasX = e.clientX - rect.left;
			const canvasY = e.clientY - rect.top;

			// Update cursor position during pan
			const cursorWorld = screenToWorld(
				canvasX,
				canvasY,
				viewport,
				rect.width,
				rect.height,
			);
			this.callbacks.updateCursor?.(cursorWorld.x, cursorWorld.y);

			const worldStart = screenToWorld(
				g.start.x,
				g.start.y,
				g.startViewport,
				rect.width,
				rect.height,
			);
			const worldCurrent = screenToWorld(
				canvasX,
				canvasY,
				g.startViewport,
				rect.width,
				rect.height,
			);

			this.callbacks.setViewport({
				x: g.startViewport.x - (worldCurrent.x - worldStart.x),
				y: g.startViewport.y - (worldCurrent.y - worldStart.y),
			});
			return;
		}

		if (this.gesture.type === "tool-size") {
			if (this.gesture.pointerId !== e.pointerId) return;
			const delta =
				e.clientX -
				rect.left -
				this.gesture.start.x +
				(e.clientY - rect.top - this.gesture.start.y);
			this.callbacks.setToolWidth(
				this.gesture.startWidth + delta / this.callbacks.getViewport().zoom,
			);
		}

		if (this.lockedPointer) {
			this.lockedPointer.x += e.movementX;
			this.lockedPointer.y += e.movementY;
		}

		const eventData = this.createPointerEventData(e, rect);

		// Calculate world position for cursor tracking
		const worldPos = screenToWorld(
			eventData.x,
			eventData.y,
			viewport,
			rect.width,
			rect.height,
		);

		// Update cursor position in awareness. A locked pointer stays in place.
		if (!this.lockedPointer) {
			this.callbacks.updateCursor?.(worldPos.x, worldPos.y);
		}

		// Update tool cursor UI
		const toolCursorWorldPos =
			this.gesture.type === "tool-size"
				? screenToWorld(
						this.gesture.start.x,
						this.gesture.start.y,
						viewport,
						rect.width,
						rect.height,
					)
				: worldPos;
		this.updateToolCursor(toolCursorWorldPos);

		// Allow onPointerMove for drawing tools AND interactive tools (select, path-edit, text)
		const isInteractiveTool =
			tool.name === "select" ||
			tool.name === "path-edit" ||
			tool.name === "path" ||
			tool.name === "text" ||
			tool.name === "gradient" ||
			tool.name.includes("/") ||
			tool.name === "artboard" ||
			tool.name === "shape";

		if (this.gesture.type === "tooling" || isInteractiveTool) {
			tool.onPointerMove(eventData, viewport, rect.width, rect.height);
			this.callbacks.requestRender();
			this.updatePointerLock(e, tool);
		}

		// Update cursor from tool (e.g., rotation zone, resize handle hover)
		if (!this.isSpaceKeyDown) {
			this.canvas.style.cursor = tool.getCursor();
		}
	}

	private handlePointerUp(e: PointerEvent): void {
		if (this.rejectedPointers.has(e.pointerId)) {
			this.rejectedPointers.delete(e.pointerId);
			return;
		}
		if (e.pointerType === "pen") {
			this.activePenPointerId = null;
		}

		if (!this.callbacks.isActiveTarget()) return;

		// Remove from active pointer tracking
		this.activePointers.delete(e.pointerId);

		// A single finger lifted before the settle timer: deliver the press now
		// so the tool sees the tap as a normal down/up pair.
		this.commitPendingTouch();

		// pending-tap: fingers of a multi-finger tap never reach the tool
		if (this.gesture.type === "pending-tap") {
			if (this.activePointers.size > 0) return;
			const elapsed = Date.now() - this.gesture.startTime;
			if (elapsed < MULTI_FINGER_TAP_THRESHOLD) {
				this.handleMultiFingerTap(this.gesture.fingerCount);
			}
			this.gesture = { type: "idle" };
			return;
		}

		// End active gesture when fewer than 2 pointers remain
		if (
			(this.gesture.type === "viewport" ||
				this.gesture.type === "tool-gesture") &&
			this.activePointers.size < 2
		) {
			if (this.gesture.type === "tool-gesture") {
				this.endToolGesture();
			}

			this.gesture = { type: "idle" };
			this.canvas.style.cursor = this.isSpaceKeyDown ? "grab" : "default";
			return;
		}

		// End panning
		if (this.gesture.type === "pan") {
			this.gesture = { type: "idle" };
			this.canvas.style.cursor = this.isSpaceKeyDown ? "grab" : "default";
			return;
		}

		if (this.gesture.type === "tool-size") {
			this.endToolSizeGesture(e.pointerId);
			return;
		}

		const tool = this.callbacks.getTool();
		if (!tool) return;

		// For select and path-edit tools, always call onPointerUp
		// These tools have internal state tracking (e.g., draggedHandle)
		const isSelectOrPathEdit =
			tool.name === "select" ||
			tool.name === "path-edit" ||
			tool.name === "gradient";

		if (this.gesture.type !== "tooling" && !isSelectOrPathEdit) return;

		if (this.gesture.type === "tooling") {
			this.callbacks.setDrawing(false);
			this.preToolingSnapshot = null;
			try {
				this.canvas.releasePointerCapture(this.gesture.pointerId);
			} catch {
				// Ignore pointer capture errors
			}
			this.gesture = { type: "idle" };
		}

		const rect = this.canvas.getBoundingClientRect();
		const viewport = this.callbacks.getViewport();
		const eventData = this.createPointerEventData(e, rect);

		tool.onPointerUp(eventData, viewport, rect.width, rect.height);
		this.releasePointerLock();
	}

	/** Lock or release the pointer as the tool asks for after a move. */
	private updatePointerLock(e: PointerEvent, tool: Tool): void {
		if (this.gesture.type !== "tooling" || e.pointerType !== "mouse") return;
		this.gesture.lastMove = e;
		if (!tool.shouldLockPointer?.()) {
			this.releasePointerLock();
			return;
		}
		if (this.gesture.isPointerLockRequested) return;
		this.gesture.isPointerLockRequested = true;
		// A refused lock leaves the drag following the pointer.
		Promise.resolve(this.canvas.requestPointerLock?.()).catch(() => {});
	}

	private releasePointerLock(): void {
		this.lockedPointer = null;
		if (document.pointerLockElement === this.canvas) {
			document.exitPointerLock();
		}
	}

	private handlePointerLockChange(): void {
		const lastMove =
			this.gesture.type === "tooling" ? this.gesture.lastMove : null;
		if (document.pointerLockElement === this.canvas) {
			// The lock is granted some time after the request, by when the drag
			// may already be over.
			if (!lastMove || !this.callbacks.getTool()?.shouldLockPointer?.()) {
				this.releasePointerLock();
				return;
			}
			this.lockedPointer = { x: lastMove.clientX, y: lastMove.clientY };
			return;
		}
		// The browser can end the lock on its own, as on Escape. The drag ends
		// there like on a release, since the pointer jumps back.
		if (!this.lockedPointer) return;
		if (lastMove) this.endTooling(lastMove);
		this.lockedPointer = null;
	}

	/** End the drag of the tool without a release of the pointer. */
	private endTooling(e: PointerEvent): void {
		this.callbacks.setDrawing(false);
		this.gesture = { type: "idle" };

		const rect = this.canvas.getBoundingClientRect();
		this.callbacks
			.getTool()
			?.onPointerUp(
				this.createPointerEventData(e, rect),
				this.callbacks.getViewport(),
				rect.width,
				rect.height,
			);
	}

	private handlePointerCancel(e: PointerEvent): void {
		if (this.rejectedPointers.has(e.pointerId)) {
			this.rejectedPointers.delete(e.pointerId);
			return;
		}
		if (e.pointerType === "pen") {
			this.activePenPointerId = null;
		}

		this.activePointers.delete(e.pointerId);
		this.dropPendingTouch();

		if (this.gesture.type === "tool-size") {
			this.endToolSizeGesture(e.pointerId);
		}

		if (this.gesture.type === "tooling") {
			this.callbacks.setDrawing(false);
			this.gesture = { type: "idle" };

			const tool = this.callbacks.getTool();
			tool?.onCancel();
			this.releasePointerLock();
		}

		if (this.gesture.type === "tool-gesture") {
			this.endToolGesture();
			this.gesture = { type: "idle" };
			this.canvas.style.cursor = "default";
		}

		if (
			this.gesture.type === "viewport" ||
			this.gesture.type === "pending-tap"
		) {
			this.gesture = { type: "idle" };
			this.canvas.style.cursor = "default";
		}

		this.callbacks.clearCursor?.();
		this.emit("toolCursorUpdate", null);
		this.emit("eraserToolUpdate", null);
	}

	private endToolSizeGesture(pointerId: number): void {
		if (
			this.gesture.type !== "tool-size" ||
			this.gesture.pointerId !== pointerId
		)
			return;

		try {
			this.canvas.releasePointerCapture(pointerId);
		} catch {
			// Ignore pointer capture errors
		}
		this.gesture = { type: "idle" };
	}

	private setCanvasFocused(value: boolean): void {
		if (this.canvasFocused === value) return;
		this.canvasFocused = value;
		this.callbacks.getShortcuts?.()?.setContext("canvasFocused", value);
	}

	private handlePointerLeave(e: PointerEvent): void {
		// Locking drops the pointer capture, which can report a leave.
		if (document.pointerLockElement === this.canvas) return;

		this.activePointers.delete(e.pointerId);

		if (e.pointerType === "pen" && this.activePenPointerId === e.pointerId) {
			this.activePenPointerId = null;
		}

		this.rejectedPointers.delete(e.pointerId);
		this.dropPendingTouch();

		if (this.gesture.type === "tool-size") {
			this.endToolSizeGesture(e.pointerId);
		}

		// If pointerleave fires during tooling, it means pointer capture is not
		// active (capture keeps the pointer logically inside the element).
		// End the stroke via onPointerUp as a fallback so the tool doesn't get stuck.
		// Another pointer leaves on its own: an idle mouse cursor does when an
		// element appears under it, while a finger or pen is still pressing.
		if (
			this.gesture.type === "tooling" &&
			this.gesture.pointerId === e.pointerId
		) {
			this.endTooling(e);
		}

		if (
			(this.gesture.type === "viewport" ||
				this.gesture.type === "tool-gesture") &&
			this.activePointers.size < 2
		) {
			if (this.gesture.type === "tool-gesture") {
				this.endToolGesture();
			}
			this.gesture = { type: "idle" };
			this.canvas.style.cursor = "default";
		}

		if (this.gesture.type === "pending-tap" && this.activePointers.size === 0) {
			this.gesture = { type: "idle" };
		}

		// Clear cursor
		this.callbacks.clearCursor?.();
		this.emit("toolCursorUpdate", null);
		this.emit("eraserToolUpdate", null);
		this.callbacks.getTool()?.onPointerLeave?.();
	}

	private createPointerEventData(
		e: PointerEvent,
		rect: DOMRect,
	): PointerEventData {
		// Mouse reports a constant pressure (0.5 while pressed), so the pressure
		// curve applies to pen/touch input only.
		const transformPressure = (raw: number): number =>
			e.pointerType !== "mouse" && this.callbacks.transformPressure
				? this.callbacks.transformPressure(raw)
				: raw;
		const touchOffsetY = this.touchDrawOffsetY(e);
		const position = this.lockedPointer ?? { x: e.clientX, y: e.clientY };

		const data: PointerEventData = {
			x: position.x - rect.left,
			y: position.y - rect.top - touchOffsetY,
			pressure: transformPressure(e.pressure),
			tiltX: e.tiltX,
			tiltY: e.tiltY,
			twist: e.twist ?? 0,
			pointerType: e.pointerType as "mouse" | "pen" | "touch",
			button: e.button,
			contactWidth: e.width,
			contactHeight: e.height,
			shiftKey: e.shiftKey || this._virtualShiftKey,
			ctrlKey: e.ctrlKey,
			altKey: e.altKey,
			metaKey: e.metaKey,
			timeStamp: e.timeStamp,
		};

		if (process.env.NODE_ENV !== "production") {
			let eventId = PaplicoUI.inputEventIds.get(e);
			if (eventId === undefined) {
				eventId = ++PaplicoUI.nextInputEventId;
				PaplicoUI.inputEventIds.set(e, eventId);
			}
			data.diagnostics = {
				eventId,
				sourceId: this.inputSourceId,
				type: e.type,
				pointerId: e.pointerId,
				buttons: e.buttons,
				isTrusted: e.isTrusted,
				receivedAt: performance.now(),
			};
		}

		// Raw input samples between frames (drawing tools append them all).
		if (
			e.type === "pointermove" &&
			!this.lockedPointer &&
			typeof e.getCoalescedEvents === "function"
		) {
			const events = e.getCoalescedEvents();
			if (events.length > 0) {
				data.coalesced = events.map((ce) => ({
					x: ce.clientX - rect.left,
					y: ce.clientY - rect.top - touchOffsetY,
					pressure: transformPressure(ce.pressure),
					tiltX: ce.tiltX,
					tiltY: ce.tiltY,
					twist: ce.twist ?? 0,
					timeStamp: ce.timeStamp,
				}));
			}
		}

		return data;
	}

	/**
	 * Distance (CSS px) by which finger input is lifted above the contact point.
	 * A fingertip hides what it touches, so the drawing tools apply the stroke
	 * (and show their cursor) above the finger. The lift is a fixed base scaled
	 * by the user setting — never derived from the live contact ellipse, whose
	 * measurement settles only after the stroke has started and would make the
	 * stroke head drift upward.
	 */
	private touchDrawOffsetY(e: PointerEvent): number {
		if (e.pointerType !== "touch") return 0;

		const currentTool = this.callbacks.getCurrentTool();
		if (currentTool !== "pen" && currentTool !== "eraser") return 0;

		return (
			TOUCH_DRAW_OFFSET_BASE_PX *
			(this.callbacks.getTouchDrawOffsetScale?.() ?? 0)
		);
	}

	private maxZoomScale(): number {
		return this.callbacks.getMaxZoomScale?.() ?? PAPLICO_MAX_ZOOM_SCALE;
	}

	// --- Gesture Logic ---

	/** Promote pending-tap to a two-finger viewport gesture */
	private promoteToActiveGesture(viewport: Viewport, rect: DOMRect): void {
		const pointers = [...this.activePointers.values()];
		const [p0, p1] = pointers;

		const dx = p1.x - p0.x;
		const dy = p1.y - p0.y;
		const distance = Math.hypot(dx, dy);
		const centerScreenX = (p0.x + p1.x) / 2;
		const centerScreenY = (p0.y + p1.y) / 2;
		const centerWorld = screenToWorld(
			centerScreenX,
			centerScreenY,
			viewport,
			rect.width,
			rect.height,
		);

		// Tools get first shot at the two-finger gesture (e.g. a camera
		// pan/dolly inside the edited scene) — mirrors the onWheel priority.
		const tool = this.callbacks.getTool();
		if (
			tool?.onTouchGesture?.(
				{
					phase: "start",
					centerX: centerScreenX,
					centerY: centerScreenY,
					deltaX: 0,
					deltaY: 0,
					scale: 1,
				},
				viewport,
				rect.width,
				rect.height,
			)
		) {
			this.gesture = {
				type: "tool-gesture",
				startDistance: distance,
				startCenter: { x: centerScreenX, y: centerScreenY },
			};
			return;
		}

		this.gesture = {
			type: "viewport",
			intent: null,
			startAngle: Math.atan2(dy, dx),
			startDistance: distance,
			startZoom: viewport.zoom,
			startRotation: viewport.rotation ?? 0,
			startViewport: {
				x: viewport.x,
				y: viewport.y,
				zoom: viewport.zoom,
				rotation: viewport.rotation ?? 0,
			},
			centerWorld,
			centerScreen: { x: centerScreenX, y: centerScreenY },
			sampleCount: 0,
			sampleAngleSum: 0,
			sampleCenterSum: 0,
			sampleZoomSum: 0,
			prevAngle: Math.atan2(dy, dx),
			prevCenter: { x: centerScreenX, y: centerScreenY },
			prevDistance: distance,
		};

		this.canvas.style.cursor = "grabbing";
	}

	private handleMultiFingerTap(fingerCount: number): void {
		if (fingerCount === 2) {
			this.callbacks.getCommands?.().undo();
		} else if (fingerCount === 3) {
			this.callbacks.getCommands?.().redo();
		}
	}

	/** Restore selection state that was saved before tool.onPointerDown. */
	private restorePreToolingSnapshot(tool: Tool): void {
		this.releasePointerLock();
		if (!this.preToolingSnapshot) return;
		const snap = this.preToolingSnapshot;
		this.preToolingSnapshot = null;
		if (snap.selectedIds.length > 0) {
			this.callbacks.restoreSelection?.(snap.selectedIds, snap.selectionBounds);
		}
		tool.restoreFromInterrupt?.(snap.toolState);
	}

	private updateToolCursor(worldPos: Point): void {
		this.lastCursorWorldPos = worldPos;
		const currentTool = this.callbacks.getCurrentTool();

		if (currentTool === "pen") {
			const color = this.callbacks.getToolColor();
			const tool = this.callbacks.getTool();
			const isLongPicking = tool instanceof PenTool && tool.isLongPicking;

			const picked = isLongPicking ? (tool as PenTool).pickedColor : null;
			this.emit("toolCursorUpdate", {
				worldX: worldPos.x,
				worldY: worldPos.y,
				radius: isLongPicking ? 0 : this.callbacks.getToolWidth() / 2,
				color: [color.r, color.g, color.b, isLongPicking ? 0 : 0.8],
				pickedColor: picked ? [picked.r, picked.g, picked.b, 1.0] : undefined,
			});
			this.callbacks.requestRender();
		} else if (currentTool === "eraser") {
			const eraserRadius = this.callbacks.getToolWidth() / 2;
			this.emit("toolCursorUpdate", null);
			this.emit("eraserToolUpdate", {
				worldX: worldPos.x,
				worldY: worldPos.y,
				radius: eraserRadius,
				color: UI_THEME.colors.eraserCursor,
			});
			this.callbacks.requestRender();
		} else {
			this.emit("toolCursorUpdate", null);
			this.emit("eraserToolUpdate", null);
		}
	}

	// --- Wheel Events ---

	private handleWheel(e: WheelEvent): void {
		e.preventDefault();

		const rect = this.canvas.getBoundingClientRect();
		const canvasWidth = rect.width;
		const canvasHeight = rect.height;

		const screenX = e.clientX - rect.left;
		const screenY = e.clientY - rect.top;

		const viewport = this.callbacks.getViewport();

		// Tools may consume wheel input first (e.g. a camera dolly),
		// but only in the active view; elsewhere the wheel only moves the view.
		const tool = this.callbacks.getTool();
		if (
			this.callbacks.isActiveTarget() &&
			tool?.onWheel?.(
				{ x: screenX, y: screenY, deltaY: e.deltaY, ctrlKey: e.ctrlKey },
				viewport,
				canvasWidth,
				canvasHeight,
			)
		) {
			return;
		}

		// macOS: ctrlKey is true for pinch zoom, false for 2-finger scroll
		if (e.ctrlKey) {
			// Zoom (pinch gesture on macOS) — rotation-aware
			const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
			const newZoom = Math.max(
				PAPLICO_MIN_ZOOM_SCALE,
				Math.min(this.maxZoomScale(), viewport.zoom * zoomFactor),
			);

			// Use screenToWorld (rotation-aware) to find world position under cursor
			const worldPos = screenToWorld(
				screenX,
				screenY,
				viewport,
				canvasWidth,
				canvasHeight,
			);

			// Solve for new viewport center so that worldPos stays under cursor
			const relX = screenX - canvasWidth / 2;
			const relY = screenY - canvasHeight / 2;
			const cos = Math.cos(-viewport.rotation);
			const sin = Math.sin(-viewport.rotation);
			const unrotX = relX * cos - relY * sin;
			const unrotY = relX * sin + relY * cos;

			this.callbacks.setViewport({
				x: worldPos.x - unrotX / newZoom,
				y: worldPos.y + unrotY / newZoom,
				zoom: newZoom,
			});
		} else {
			// Pan (2-finger scroll on macOS) — rotation-aware
			const cos = Math.cos(-viewport.rotation);
			const sin = Math.sin(-viewport.rotation);
			const dx = e.deltaX;
			const dy = e.deltaY;

			this.callbacks.setViewport({
				x: viewport.x + (dx * cos - dy * sin) / viewport.zoom,
				y: viewport.y - (dx * sin + dy * cos) / viewport.zoom,
			});
		}
	}

	// --- Keyboard Events ---

	private handleKeyDown(e: KeyboardEvent): void {
		if (
			e.target instanceof HTMLElement &&
			(e.target.matches('input[type="text"], input:not([type]), textarea') ||
				e.target.isContentEditable)
		) {
			return;
		}
		if (
			(e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLSelectElement) &&
			(e.code === "Space" || e.code === "Enter" || e.code === "NumpadEnter")
		) {
			return;
		}

		// Apply external shortcut filter
		if (this.callbacks.filterShortcutEvents?.(e) === false) {
			return;
		}

		// Tool key handlers require canvas focus (they operate on canvas state directly)
		if (this.canvasFocused) {
			const tool = this.callbacks.getTool();
			if (tool?.onKeyDown) {
				const rect = this.canvas.getBoundingClientRect();
				const viewport = this.callbacks.getViewport();
				const handled = tool.onKeyDown(e, viewport, rect.width, rect.height);
				if (handled) {
					e.preventDefault();
					this.callbacks.requestRender();
					return;
				}
			}
		}

		if (this.callbacks.isToolManagingFocus?.()) {
			const shortcuts = this.callbacks.getShortcuts?.();
			if (
				!shortcuts?.matchesCommands(e, [
					Cmds["paplico.undo"],
					Cmds["paplico.redo"],
				])
			) {
				return;
			}
		}

		// Delegate to PaplicoShortcuts (individual bindings use `when` clauses for gating).
		// Every view listens on window and shares one PaplicoShortcuts, so only
		// the active one dispatches.
		const shortcuts = this.callbacks.getShortcuts?.();
		if (this.callbacks.isActiveTarget() && shortcuts?.handleKeyEvent(e)) {
			e.preventDefault();
			return;
		}

		// Space: pan mode
		if (matchKey(e, "Space") && !e.repeat) {
			this.isSpaceKeyDown = true;
			this.canvas.style.cursor =
				this.gesture.type === "pan" ? "grabbing" : "grab";
		}
	}

	private handleKeyUp(e: KeyboardEvent): void {
		if (e.code === "Space") {
			this.isSpaceKeyDown = false;
			if (this.gesture.type === "pan") {
				this.gesture = { type: "idle" };
			}
			this.canvas.style.cursor = "default";
		}
	}

	// --- Drag & Drop Events ---

	private handleDragOver(e: DragEvent): void {
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = "copy";
		}
	}

	private async handleDrop(e: DragEvent): Promise<void> {
		e.preventDefault();

		if (!e.dataTransfer) return;

		const world = clientToWorld(
			e.clientX,
			e.clientY,
			this.canvas.getBoundingClientRect(),
			this.callbacks.getViewport(),
		);

		// Include image/svg+xml: handleFileDrop imports SVG as vector (and falls
		// back to rasterizing it if nothing could be parsed).
		const files = Array.from(e.dataTransfer.items).flatMap((item) => {
			if (item.kind !== "file" || !item.type.startsWith("image/")) return [];
			return item.getAsFile() ?? [];
		});
		if (files.length === 0) return;

		this.emit(
			"fileDrop",
			files.map((file) => ({ file, worldX: world.x, worldY: world.y })),
		);
	}

	// --- Clipboard Paste Events ---

	private async handlePaste(e: ClipboardEvent): Promise<void> {
		// Every view listens on window, so only the active one may paste.
		if (!this.callbacks.isActiveTarget()) return;

		const clipboardData = e.clipboardData;
		if (!clipboardData) return;

		// Ignore if typing in input or textarea
		if (
			e.target instanceof HTMLInputElement ||
			e.target instanceof HTMLTextAreaElement
		) {
			return;
		}

		// Ignore if TextTool is in edit mode (handled by TextEditOverlay)
		const tool = this.callbacks.getTool();
		if (tool?.name === "text") {
			return;
		}

		const rect = this.canvas.getBoundingClientRect();
		const viewport = this.callbacks.getViewport();
		const worldPos = screenToWorld(
			rect.width / 2,
			rect.height / 2,
			viewport,
			rect.width,
			rect.height,
		);

		const data = await this.classifyClipboard(clipboardData);
		if (!data) return;

		this.emit("paste", {
			worldX: worldPos.x,
			worldY: worldPos.y,
			data,
		});
	}

	/**
	 * Resolve the clipboard contents into a single discriminated payload.
	 * Priority: PAPLICO elements → SVG → raster image → plain text.
	 */
	private async classifyClipboard(
		clipboardData: DataTransfer,
	): Promise<PaplicoUIEvents["paste"]["data"] | null> {
		// 1. Paplico elements from synchronous paste event DataTransfer (avoids
		// navigator.clipboard.read() IPC and pasteboard image sanitization).
		const inlineElements = await readClipboardElements(
			Clipboard.fromDataTransfer(clipboardData),
			this.callbacks.migrator,
		);
		if (inlineElements) {
			return {
				type: "artobject",
				elements: inlineElements.objects,
				externalResources: inlineElements.externalResources,
				customElementSharedData: inlineElements.customElementSharedData,
				documentId: inlineElements.documentId,
			};
		}

		// 2. Paplico elements / SVG via Async Clipboard API (single read)
		try {
			const items = await Clipboard.read();
			const elements = await readClipboardElements(
				items,
				this.callbacks.migrator,
			);
			if (elements) {
				return {
					type: "artobject",
					elements: elements.objects,
					externalResources: elements.externalResources,
					customElementSharedData: elements.customElementSharedData,
					documentId: elements.documentId,
				};
			}

			for (const item of items) {
				if (item.types.includes("image/svg+xml")) {
					const blob = await item.getType("image/svg+xml");
					const svg = await blob.text();
					if (svg) return { type: "svg", svg };
				}
			}
		} catch {
			// Async Clipboard API not available or permission denied
		}

		// 3. Image file / text from DataTransfer
		const items = Array.from(clipboardData.items);
		const imgItem = items.find(
			(i) =>
				i.kind === "file" &&
				i.type !== "image/svg+xml" &&
				i.type.startsWith("image/"),
		);
		if (imgItem) {
			const file = imgItem.getAsFile();
			if (file) return { type: "imagefile", file };
		}

		const textItem = items.find(
			(i) => i.kind === "string" && i.type === "text/plain",
		);
		if (textItem) {
			const text = await new Promise<string>((r) => textItem.getAsString(r));
			if (text) return { type: "text", text };
		}

		return null;
	}

	// --- Multi-pointer Gesture ---

	/** Update viewport during two-finger gesture (pan+zoom or rotation) */
	/** Feed two-finger centroid / pinch updates to the gesture-owning tool. */
	private updateToolGesture(rect: DOMRect, viewport: Viewport): void {
		if (this.gesture.type !== "tool-gesture") return;
		const tool = this.callbacks.getTool();
		if (!tool?.onTouchGesture) return;

		const [p0, p1] = [...this.activePointers.values()];
		const centerX = (p0.x + p1.x) / 2;
		const centerY = (p0.y + p1.y) / 2;
		const distance = Math.max(Math.hypot(p1.x - p0.x, p1.y - p0.y), 1e-6);
		tool.onTouchGesture(
			{
				phase: "update",
				centerX,
				centerY,
				deltaX: centerX - this.gesture.startCenter.x,
				deltaY: centerY - this.gesture.startCenter.y,
				scale: distance / Math.max(this.gesture.startDistance, 1e-6),
			},
			viewport,
			rect.width,
			rect.height,
		);
		this.callbacks.requestRender();
	}

	/** Deliver the "end" phase of a claimed two-finger gesture. */
	private endToolGesture(): void {
		const tool = this.callbacks.getTool();
		if (!tool?.onTouchGesture) return;
		const rect = this.canvas.getBoundingClientRect();
		tool.onTouchGesture(
			{ phase: "end", centerX: 0, centerY: 0, deltaX: 0, deltaY: 0, scale: 1 },
			this.callbacks.getViewport(),
			rect.width,
			rect.height,
		);
	}

	private updateViewportGesture(rect: DOMRect): void {
		if (this.gesture.type !== "viewport") return;

		const pointers = [...this.activePointers.values()];
		if (pointers.length < 2) return;
		const [p0, p1] = pointers;

		const dx = p1.x - p0.x;
		const dy = p1.y - p0.y;
		const currentAngle = Math.atan2(dy, dx);
		const currentDistance = Math.hypot(dx, dy);
		const centerScreenX = (p0.x + p1.x) / 2;
		const centerScreenY = (p0.y + p1.y) / 2;

		const g = this.gesture;

		const angleDelta = currentAngle - g.startAngle;
		const distanceRatio =
			g.startDistance > 0 ? currentDistance / g.startDistance : 1;

		// Intent detection: accumulate per-frame deltas over several samples,
		// then decide based on which component dominates.
		if (g.intent === null) {
			const frameCenterDelta = Math.hypot(
				centerScreenX - g.prevCenter.x,
				centerScreenY - g.prevCenter.y,
			);
			const frameAngleDelta = Math.abs(currentAngle - g.prevAngle);
			const frameZoomDelta =
				g.prevDistance > 0 ? Math.abs(currentDistance / g.prevDistance - 1) : 0;

			g.sampleAngleSum += frameAngleDelta;
			g.sampleCenterSum += frameCenterDelta;
			g.sampleZoomSum += frameZoomDelta;
			g.sampleCount++;
			g.prevAngle = currentAngle;
			g.prevCenter = { x: centerScreenX, y: centerScreenY };
			g.prevDistance = currentDistance;

			const SAMPLES_NEEDED = 5;
			if (g.sampleCount >= SAMPLES_NEEDED) {
				// Compare accumulated per-frame angle change (radians)
				// vs accumulated per-frame zoom change (ratio).
				// On touch, rotating fingers inevitably changes distance,
				// so use a generous ratio: if angle dominates zoom by 3x, it's rotation.
				if (
					g.sampleAngleSum > (2 * Math.PI) / 180 &&
					g.sampleAngleSum > g.sampleZoomSum * 3
				) {
					g.intent = "rotation";
				} else {
					g.intent = "pan-zoom";
				}
			}
		}

		if (g.intent === null) return;

		if (g.intent === "pan-zoom") {
			const newZoom = Math.max(
				PAPLICO_MIN_ZOOM_SCALE,
				Math.min(this.maxZoomScale(), g.startZoom * distanceRatio),
			);

			const cos = Math.cos(-g.startRotation);
			const sin = Math.sin(-g.startRotation);
			const relX = centerScreenX - rect.width / 2;
			const relY = centerScreenY - rect.height / 2;
			const unrotX = relX * cos - relY * sin;
			const unrotY = relX * sin + relY * cos;

			this.callbacks.setViewport({
				x: g.centerWorld.x - unrotX / newZoom,
				y: g.centerWorld.y + unrotY / newZoom,
				zoom: newZoom,
			});
		} else {
			// Rotation — gestureCenterWorld stays fixed at initial screen position
			const newRotation = g.startRotation + angleDelta;

			const cos = Math.cos(-newRotation);
			const sin = Math.sin(-newRotation);
			const relX = g.centerScreen.x - rect.width / 2;
			const relY = g.centerScreen.y - rect.height / 2;
			const unrotX = relX * cos - relY * sin;
			const unrotY = relX * sin + relY * cos;

			const viewport = this.callbacks.getViewport();
			this.callbacks.setViewport({
				x: g.centerWorld.x - unrotX / viewport.zoom,
				y: g.centerWorld.y + unrotY / viewport.zoom,
				rotation: newRotation,
			});
		}
	}

	// --- Safari GestureEvent (macOS trackpad rotation) ---

	private handleGestureStart(e: Event): void {
		e.preventDefault();
		const viewport = this.callbacks.getViewport();
		const rect = this.canvas.getBoundingClientRect();
		const ge = e as unknown as { clientX: number; clientY: number };
		const screenX = ge.clientX - rect.left;
		const screenY = ge.clientY - rect.top;

		this.gesture = {
			type: "safari-trackpad",
			startRotation: viewport.rotation ?? 0,
			startZoom: viewport.zoom,
			cursorWorld: screenToWorld(
				screenX,
				screenY,
				viewport,
				rect.width,
				rect.height,
			),
			cursorScreen: { x: screenX, y: screenY },
		};
	}

	private handleGestureChange(e: Event): void {
		e.preventDefault();

		if (this.gesture.type !== "safari-trackpad") return;

		const ge = e as unknown as { rotation: number; scale: number };
		const g = this.gesture;
		const rect = this.canvas.getBoundingClientRect();

		const newRotation = g.startRotation + (ge.rotation * Math.PI) / 180;
		const newZoom = Math.max(
			PAPLICO_MIN_ZOOM_SCALE,
			Math.min(this.maxZoomScale(), g.startZoom * ge.scale),
		);

		// Solve for viewport center so that cursorWorld stays at cursorScreen
		const relX = g.cursorScreen.x - rect.width / 2;
		const relY = g.cursorScreen.y - rect.height / 2;
		const cos = Math.cos(-newRotation);
		const sin = Math.sin(-newRotation);
		const unrotX = relX * cos - relY * sin;
		const unrotY = relX * sin + relY * cos;

		this.callbacks.setViewport({
			x: g.cursorWorld.x - unrotX / newZoom,
			y: g.cursorWorld.y + unrotY / newZoom,
			zoom: newZoom,
			rotation: newRotation,
		});
	}

	private handleGestureEnd(e: Event): void {
		e.preventDefault();
		if (this.gesture.type === "safari-trackpad") {
			this.gesture = { type: "idle" };
		}
	}
}

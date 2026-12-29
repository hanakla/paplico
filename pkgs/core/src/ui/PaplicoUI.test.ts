import { afterEach, describe, expect, it, vi } from "vitest";
import { PAPLICO_MAX_ZOOM_SCALE } from "../document/constants";
import { PaplicoShortcuts } from "../PaplicoShortcuts";
import type { RawRGBA, Viewport } from "../schema";
import type { Tool } from "../tools/Tool";
import { PaplicoUI } from "./PaplicoUI";

const mountedUis: PaplicoUI[] = [];

afterEach(() => {
	for (const ui of mountedUis) ui.destroy();
	mountedUis.length = 0;
});

describe("PaplicoUI tool size adjustment", () => {
	it.each([
		["pen", "left", 90, 100, 40],
		["pen", "up", 100, 90, 40],
		["pen", "right", 110, 100, 60],
		["pen", "down", 100, 110, 60],
		["eraser", "left", 90, 100, 40],
		["eraser", "up", 100, 90, 40],
		["eraser", "right", 110, 100, 60],
		["eraser", "down", 100, 110, 60],
	] as const)("should adjust the %s size when dragging %s with Alt", (toolName, _direction, x, y, expectedWidth) => {
		const harness = createHarness(toolName, 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: x,
			clientY: y,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: x,
			clientY: y,
			altKey: true,
		});

		expect(harness.setToolWidth.mock.calls.at(-1)?.[0]).toBe(expectedWidth);
		expect(harness.tool.onPointerDown).not.toHaveBeenCalled();
		expect(harness.tool.onPointerMove).not.toHaveBeenCalled();
		expect(harness.tool.onPointerUp).not.toHaveBeenCalled();
		expect(harness.setDrawing).not.toHaveBeenCalledWith(true);
	});

	it.each([
		[0.5, 70],
		[2, 55],
	] as const)("should match the screen drag distance at %sx zoom", (zoom, expectedWidth) => {
		const harness = createHarness("pen", 50, zoom);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 110,
			clientY: 100,
			altKey: true,
		});

		expect(harness.setToolWidth.mock.calls.at(-1)?.[0]).toBe(expectedWidth);
	});

	it.each([
		["pen", "toolCursorUpdate"],
		["eraser", "eraserToolUpdate"],
	] as const)("should keep the %s preview centered at the drag start", (toolName, eventName) => {
		const harness = createHarness(toolName, 50);
		const cursorUpdate = vi.fn();
		harness.ui.on(eventName, cursorUpdate);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 110,
			clientY: 120,
			altKey: true,
		});

		expect(cursorUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
			worldX: -300,
			worldY: 200,
		});
	});

	it("should delegate a drag without Alt to the pen tool", () => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 110,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 110,
			clientY: 100,
		});

		expect(harness.setToolWidth).not.toHaveBeenCalled();
		expect(harness.tool.onPointerDown).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerMove).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerUp).toHaveBeenCalledOnce();
	});

	it("should delegate an Alt drag to tools other than pen and eraser", () => {
		const harness = createHarness("select", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 110,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 110,
			clientY: 100,
			altKey: true,
		});

		expect(harness.setToolWidth).not.toHaveBeenCalled();
		expect(harness.tool.onPointerDown).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerMove).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerUp).toHaveBeenCalledOnce();
	});

	it("should prioritize middle-button panning over Alt size adjustment", () => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			button: 1,
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			button: 1,
			clientX: 110,
			clientY: 100,
			altKey: true,
		});

		expect(harness.setViewport).toHaveBeenCalledOnce();
		expect(harness.setToolWidth).not.toHaveBeenCalled();
		expect(harness.tool.onPointerDown).not.toHaveBeenCalled();
	});

	it.each([
		"pointerup",
		"pointercancel",
		"pointerleave",
	] as const)("should clear size adjustment after %s", (endEvent) => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, endEvent, {
			clientX: 100,
			clientY: 100,
			altKey: true,
		});
		dispatchPointer(harness.canvas, "pointerdown", {
			pointerId: 2,
			clientX: 120,
			clientY: 100,
		});

		expect(harness.tool.onPointerDown).toHaveBeenCalledOnce();
	});
});

describe("PaplicoUI pointer leave", () => {
	it("should tell the tool when a hovering pointer leaves the canvas", () => {
		const harness = createHarness("select", 50);

		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerleave", {
			clientX: 0,
			clientY: 100,
		});

		expect(harness.tool.onPointerLeave).toHaveBeenCalledOnce();
	});

	it("should keep a touch drag going when the idle mouse cursor leaves the canvas", () => {
		const harness = createHarness("select", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerId: 2,
			pointerType: "touch",
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			pointerId: 2,
			pointerType: "touch",
			clientX: 200,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerleave", {
			pointerId: 1,
			clientX: 300,
			clientY: 300,
		});

		expect(harness.tool.onPointerUp).not.toHaveBeenCalled();
	});

	it("should end the drag when the pressing pointer leaves the canvas", () => {
		const harness = createHarness("select", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerleave", {
			clientX: 0,
			clientY: 100,
		});

		expect(harness.tool.onPointerUp).toHaveBeenCalledOnce();
	});
});

describe("PaplicoUI pointer lock", () => {
	afterEach(() => {
		Reflect.deleteProperty(Element.prototype, "requestPointerLock");
		Reflect.deleteProperty(document, "pointerLockElement");
		Reflect.deleteProperty(document, "exitPointerLock");
	});

	/** Press and drag to (110, 100) with a tool that asks for the lock. */
	function startLockingDrag(pointerType = "mouse") {
		const lock = mockPointerLock();
		const harness = createHarness("host/orbit", 50);
		const tool: Tool = harness.tool;
		tool.shouldLockPointer = () => true;
		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			pointerType,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 110,
			clientY: 100,
			pointerType,
		});
		return { lock, harness };
	}

	it("should carry the drag on past the edge of the screen", () => {
		const { lock, harness } = startLockingDrag();
		lock.grant();

		for (let i = 0; i < 2; i++) {
			dispatchPointer(harness.canvas, "pointermove", {
				clientX: 110,
				clientY: 100,
				movementX: -500,
				movementY: 20,
			});
		}
		expect(harness.tool.onPointerMove.mock.lastCall?.[0]).toMatchObject({
			x: -890,
			y: 140,
		});

		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 110,
			clientY: 100,
		});
		expect(harness.tool.onPointerUp.mock.lastCall?.[0]).toMatchObject({
			x: -890,
			y: 140,
		});
		expect(lock.exit).toHaveBeenCalledOnce();
	});

	it("should follow the pointer while the lock is not granted", () => {
		const { harness } = startLockingDrag();

		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 130,
			clientY: 100,
			movementX: 20,
		});

		expect(harness.tool.onPointerMove.mock.lastCall?.[0].x).toBe(130);
	});

	it("should give back a lock granted after the release", () => {
		const { lock, harness } = startLockingDrag();
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 110,
			clientY: 100,
		});

		lock.grant();

		expect(lock.exit).toHaveBeenCalledOnce();
	});

	it("should end the drag once when the browser ends the lock", () => {
		const { lock, harness } = startLockingDrag();
		lock.grant();

		lock.revoke();
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 110,
			clientY: 100,
		});

		expect(harness.tool.onPointerUp).toHaveBeenCalledOnce();
		expect(harness.setDrawing.mock.lastCall?.[0]).toBe(false);
	});

	it("should not lock a pen, or for a tool that does not ask", () => {
		expect(startLockingDrag("pen").lock.request).not.toHaveBeenCalled();

		const lock = mockPointerLock();
		const { canvas } = createHarness("select", 50);
		dispatchPointer(canvas, "pointerdown", { clientX: 100, clientY: 100 });
		dispatchPointer(canvas, "pointermove", { clientX: 200, clientY: 100 });
		expect(lock.request).not.toHaveBeenCalled();
	});
});

describe("PaplicoUI tool cursor", () => {
	it.each([
		["pen", "toolCursorUpdate"],
		["eraser", "eraserToolUpdate"],
	] as const)("should show the %s cursor as soon as the pointer presses", (toolName, eventName) => {
		const harness = createHarness(toolName, 50);
		const cursorUpdate = vi.fn();
		harness.ui.on(eventName, cursorUpdate);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 400,
			clientY: 300,
			width: 40,
			height: 40,
		});

		// canvas 800x600 with an identity viewport: screen(400,300) -> world(0,0)
		expect(cursorUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
			worldX: 0,
			worldY: 0,
		});
	});
});

describe("PaplicoUI touch draw offset", () => {
	it.each([
		"pen",
		"eraser",
	] as const)("should lift %s input above the fingertip from the very first point", (toolName) => {
		const harness = createHarness(toolName, 50, 1, 1);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
			width: 40,
			height: 40,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			pointerType: "touch",
			clientX: 120,
			clientY: 300,
			width: 40,
			height: 40,
		});

		// The full 60px lift applies from the press itself — no drift afterwards.
		expect(harness.tool.onPointerDown.mock.calls[0][0]).toMatchObject({
			x: 100,
			y: 240,
		});
		expect(harness.tool.onPointerMove.mock.calls.at(-1)?.[0]).toMatchObject({
			x: 120,
			y: 240,
		});
	});

	it("should scale the offset by the configured multiplier", () => {
		const harness = createHarness("pen", 50, 1, 0.5);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
			width: 40,
			height: 40,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
		});

		expect(harness.tool.onPointerDown.mock.calls[0][0]).toMatchObject({
			x: 100,
			y: 270,
		});
	});

	it("should not move when the reported contact width settles on the first move", () => {
		const harness = createHarness("pen", 50, 1, 1);

		// Browsers often report a placeholder width=1 at pointerdown and the
		// real contact ellipse only on the first move. The lift must not react.
		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
			width: 1,
			height: 1,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			pointerType: "touch",
			clientX: 120,
			clientY: 300,
			width: 40,
			height: 40,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			pointerType: "touch",
			clientX: 140,
			clientY: 300,
			width: 60,
			height: 60,
		});

		const downY = harness.tool.onPointerDown.mock.calls[0][0].y;
		expect(downY).toBe(240);
		for (const call of harness.tool.onPointerMove.mock.calls) {
			expect(call[0].y).toBe(downY);
		}
	});

	it("should draw at the contact point for pen (stylus) input", () => {
		const harness = createHarness("pen", 50, 1, 1);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "pen",
			clientX: 100,
			clientY: 300,
			width: 40,
			height: 40,
		});

		expect(harness.tool.onPointerDown.mock.calls[0][0]).toMatchObject({
			x: 100,
			y: 300,
		});
	});

	it("should keep touch input at the contact point for other tools", () => {
		const harness = createHarness("select", 50, 1, 1);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
			width: 40,
			height: 40,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
		});

		expect(harness.tool.onPointerDown.mock.calls[0][0]).toMatchObject({
			x: 100,
			y: 300,
		});
	});

	it("should lift the tool cursor together with the applied point", () => {
		const harness = createHarness("pen", 50, 1, 1);
		const cursorUpdate = vi.fn();
		harness.ui.on("toolCursorUpdate", cursorUpdate);

		dispatchPointer(harness.canvas, "pointermove", {
			pointerType: "touch",
			clientX: 400,
			clientY: 300,
			width: 40,
			height: 40,
		});

		// canvas 800x600 with an identity viewport: screen(400,240) -> world(0,60)
		expect(cursorUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
			worldX: 0,
			worldY: 60,
		});
	});
});

describe("PaplicoUI multi-finger tap", () => {
	it.each([
		["select", 2],
		["select", 3],
		["pen", 2],
		["path-edit", 3],
	] as const)("should keep a %s-finger tap away from the %s tool", (toolName, fingers) => {
		const harness = createHarness(toolName, 50);

		for (let id = 1; id <= fingers; id++) {
			dispatchPointer(harness.canvas, "pointerdown", {
				pointerType: "touch",
				pointerId: id,
				clientX: 100 + id * 40,
				clientY: 300,
			});
		}
		for (let id = 1; id <= fingers; id++) {
			dispatchPointer(harness.canvas, "pointerup", {
				pointerType: "touch",
				pointerId: id,
				clientX: 100 + id * 40,
				clientY: 300,
			});
		}

		expect(harness.tool.onPointerDown).not.toHaveBeenCalled();
		expect(harness.tool.onPointerUp).not.toHaveBeenCalled();
		expect(harness.tool.onCancel).not.toHaveBeenCalled();
	});

	it("should deliver a single-finger tap as a down/up pair", () => {
		const harness = createHarness("select", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
		});
		expect(harness.tool.onPointerDown).not.toHaveBeenCalled();

		dispatchPointer(harness.canvas, "pointerup", {
			pointerType: "touch",
			clientX: 100,
			clientY: 300,
		});

		expect(harness.tool.onPointerDown).toHaveBeenCalledTimes(1);
		expect(harness.tool.onPointerUp).toHaveBeenCalledTimes(1);
	});

	it("should deliver the press once the finger is held still long enough", () => {
		vi.useFakeTimers();
		try {
			const harness = createHarness("pen", 50);

			dispatchPointer(harness.canvas, "pointerdown", {
				pointerType: "touch",
				clientX: 100,
				clientY: 300,
			});
			vi.advanceTimersByTime(150);

			expect(harness.tool.onPointerDown).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("PaplicoUI pen input passthrough", () => {
	it("should distinguish repeated DOM events from separate input sources", () => {
		const first = createHarness("pen", 50);
		const second = createHarness("pen", 50);
		for (const harness of [first, second]) {
			dispatchPointer(harness.canvas, "pointerdown", {
				clientX: 100,
				clientY: 100,
				pointerType: "pen",
			});
		}
		const move = new PointerEvent("pointermove", {
			bubbles: true,
			pointerId: 1,
			pointerType: "pen",
			buttons: 1,
			clientX: 120,
			clientY: 100,
			pressure: 0.5,
		});
		Object.defineProperty(move, "isTrusted", { value: true });
		first.canvas.dispatchEvent(move);
		first.canvas.dispatchEvent(move);
		second.canvas.dispatchEvent(move);
		const original = first.tool.onPointerMove.mock.calls[0][0].diagnostics;
		const repeated = first.tool.onPointerMove.mock.calls[1][0].diagnostics;
		const otherSource = second.tool.onPointerMove.mock.calls[0][0].diagnostics;
		expect(first.tool.onPointerMove.mock.calls[0][0].timeStamp).toBe(
			move.timeStamp,
		);
		expect(original).toMatchObject({
			type: "pointermove",
			pointerId: 1,
			buttons: 1,
			isTrusted: true,
		});
		expect(repeated.eventId).toBe(original.eventId);
		expect(repeated.sourceId).toBe(original.sourceId);
		expect(otherSource.eventId).toBe(original.eventId);
		expect(otherSource.sourceId).not.toBe(original.sourceId);
		expect(repeated.receivedAt).toBeGreaterThanOrEqual(original.receivedAt);
		dispatchPointer(first.canvas, "pointermove", {
			clientX: 120,
			clientY: 100,
			pointerType: "pen",
		});
		expect(
			first.tool.onPointerMove.mock.calls[2][0].diagnostics.eventId,
		).not.toBe(original.eventId);
	});

	it("should forward PointerEvent.twist to the tool event data", () => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			pointerType: "pen",
			twist: 90,
		});

		expect(harness.tool.onPointerDown).toHaveBeenCalledTimes(1);
		const eventData = harness.tool.onPointerDown.mock.calls[0][0];
		expect(eventData.twist).toBe(90);
	});

	it("should default twist to 0 when the event does not carry it", () => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			pointerType: "pen",
		});

		const eventData = harness.tool.onPointerDown.mock.calls[0][0];
		expect(eventData.twist).toBe(0);
	});

	it("should forward getCoalescedEvents samples on pointermove", () => {
		const harness = createHarness("pen", 50);

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
			pointerType: "pen",
		});

		const move = new PointerEvent("pointermove", {
			bubbles: true,
			pointerId: 1,
			pointerType: "pen",
			button: 0,
			pressure: 0.6,
			clientX: 112,
			clientY: 100,
			width: 1,
			height: 1,
		});
		const samples = [
			{
				clientX: 104,
				clientY: 100,
				pressure: 0.4,
				tiltX: 5,
				tiltY: 0,
				twist: 10,
				timeStamp: 1010,
			},
			{
				clientX: 108,
				clientY: 100,
				pressure: 0.5,
				tiltX: 6,
				tiltY: 0,
				twist: 20,
				timeStamp: 1020,
			},
			{
				clientX: 112,
				clientY: 100,
				pressure: 0.6,
				tiltX: 7,
				tiltY: 0,
				twist: 30,
				timeStamp: 1030,
			},
		];
		Object.defineProperty(move, "getCoalescedEvents", {
			value: () => samples,
		});
		harness.canvas.dispatchEvent(move);

		const eventData = harness.tool.onPointerMove.mock.calls.at(-1)?.[0];
		expect(eventData.coalesced).toHaveLength(3);
		expect(eventData.coalesced[0]).toMatchObject({
			x: 104,
			y: 100,
			twist: 10,
			timeStamp: 1010,
		});
		expect(eventData.coalesced[2]).toMatchObject({ x: 112, twist: 30 });
	});
});

describe("PaplicoUI stroke from another source", () => {
	it("should ignore a press while the tool draws a stroke the canvas did not start", () => {
		const harness = createHarness("pen", 10);
		harness.startStrokeElsewhere();

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 120,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 120,
			clientY: 100,
		});

		expect(harness.tool.onPointerDown).not.toHaveBeenCalled();
		expect(harness.tool.onPointerMove).not.toHaveBeenCalled();
		expect(harness.tool.onPointerUp).not.toHaveBeenCalled();
	});

	it("should not activate the view on a press it ignores", () => {
		const harness = createHarness("pen", 10);
		harness.deactivate();
		harness.startStrokeElsewhere();

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});

		expect(harness.activateTarget).not.toHaveBeenCalled();
	});

	it("should drop a held-back touch press when the stroke began meanwhile", () => {
		vi.useFakeTimers();
		try {
			const harness = createHarness("pen", 10);

			dispatchPointer(harness.canvas, "pointerdown", {
				pointerType: "touch",
				clientX: 100,
				clientY: 300,
			});
			harness.startStrokeElsewhere();
			vi.advanceTimersByTime(150);

			expect(harness.tool.onPointerDown).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("PaplicoUI double click", () => {
	it("should still deliver pointerdown so the second press can start a drag", () => {
		const harness = createHarness("path-edit", 10);

		// First click
		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 100,
			clientY: 100,
		});
		harness.tool.onPointerDown.mockClear();

		// Second press at the same spot: recognized as a double click
		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});

		expect(harness.tool.onDoubleClick).toHaveBeenCalledTimes(1);
		expect(harness.tool.onPointerDown).toHaveBeenCalledTimes(1);

		// The drag that follows the second press reaches the tool
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 100,
			clientY: 140,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 100,
			clientY: 140,
		});

		expect(harness.tool.onPointerMove).toHaveBeenCalled();
		expect(harness.tool.onPointerUp).toHaveBeenCalled();
	});

	it("should not report a triple click as a second double click", () => {
		const harness = createHarness("path-edit", 10);

		for (let i = 0; i < 3; i++) {
			dispatchPointer(harness.canvas, "pointerdown", {
				clientX: 100,
				clientY: 100,
			});
			dispatchPointer(harness.canvas, "pointerup", {
				clientX: 100,
				clientY: 100,
			});
		}

		expect(harness.tool.onDoubleClick).toHaveBeenCalledTimes(1);
	});
});

describe("PaplicoUI zoom clamp", () => {
	function dispatchCtrlWheelZoomIn(canvas: HTMLCanvasElement) {
		// happy-dom's WheelEvent constructor does not wire up `ctrlKey` from
		// the init dict, so it has to be forced on afterward.
		const event = new WheelEvent("wheel", {
			bubbles: true,
			cancelable: true,
			deltaY: -1,
			clientX: 400,
			clientY: 300,
		});
		Object.defineProperty(event, "ctrlKey", { value: true });
		canvas.dispatchEvent(event);
	}

	it("should clamp Ctrl+wheel zoom-in to the configured max instead of PAPLICO_MAX_ZOOM_SCALE", () => {
		const harness = createHarness("pen", 50, 1, 0, 10);

		for (let i = 0; i < 100; i++) {
			dispatchCtrlWheelZoomIn(harness.canvas);
		}

		const zooms = harness.setViewport.mock.calls
			.map((call) => call[0]?.zoom)
			.filter((z): z is number => typeof z === "number");
		expect(zooms.length).toBeGreaterThan(0);
		expect(Math.max(...zooms)).toBeLessThanOrEqual(10);
	});

	it("should fall back to PAPLICO_MAX_ZOOM_SCALE when getMaxZoomScale is omitted", () => {
		const harness = createHarness("pen", 50, PAPLICO_MAX_ZOOM_SCALE - 1);

		dispatchCtrlWheelZoomIn(harness.canvas);

		const zoom = harness.setViewport.mock.calls.at(-1)?.[0]?.zoom;
		expect(zoom).toBeLessThanOrEqual(PAPLICO_MAX_ZOOM_SCALE);
	});
});

describe("PaplicoUI inactive view", () => {
	it("should not pass hover moves to the tool", () => {
		const harness = createHarness("select", 50);
		harness.deactivate();

		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 100,
			clientY: 100,
			pressure: 0,
		});

		expect(harness.tool.onPointerMove).not.toHaveBeenCalled();
		expect(harness.activateTarget).not.toHaveBeenCalled();
	});

	it("should activate the view and pass the same click to the tool", () => {
		const harness = createHarness("pen", 50);
		harness.deactivate();

		dispatchPointer(harness.canvas, "pointerdown", {
			clientX: 100,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointermove", {
			clientX: 120,
			clientY: 100,
		});
		dispatchPointer(harness.canvas, "pointerup", {
			clientX: 120,
			clientY: 100,
		});

		expect(harness.activateTarget).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerDown).toHaveBeenCalledOnce();
		expect(harness.tool.onPointerMove).toHaveBeenCalled();
		expect(harness.tool.onPointerUp).toHaveBeenCalledOnce();
	});

	it("should paste only once when another view is active", async () => {
		const active = createHarness("select", 50);
		const inactive = createHarness("select", 50);
		inactive.deactivate();
		const onPaste = vi.fn();
		active.ui.on("paste", onPaste);
		inactive.ui.on("paste", onPaste);

		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", "hello");
		window.dispatchEvent(new ClipboardEvent("paste", { clipboardData }));

		await vi.waitFor(() => expect(onPaste).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onPaste).toHaveBeenCalledOnce();
	});

	it("should run a shortcut only once when another view is active", () => {
		const shortcuts = new PaplicoShortcuts();
		const handler = vi.fn(() => true);
		shortcuts.registerCommand("test.command", "Edit", handler);
		shortcuts.registerDefaultKeybinding("test.command", { code: "KeyD" });
		createHarness("select", 50, 1, 0, undefined, shortcuts);
		createHarness("select", 50, 1, 0, undefined, shortcuts).deactivate();

		window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD" }));

		expect(handler).toHaveBeenCalledOnce();
	});

	it("runs activation key shortcuts outside input controls", () => {
		const shortcuts = new PaplicoShortcuts();
		const handler = vi.fn(() => true);
		shortcuts.registerCommand("test.command", "Edit", handler);
		for (const code of ["KeyD", "Space", "Enter", "NumpadEnter"]) {
			shortcuts.registerDefaultKeybinding("test.command", { code });
		}
		createHarness("select", 50, 1, 0, undefined, shortcuts);

		const button = document.createElement("button");
		const input = document.createElement("input");
		const number = document.createElement("input");
		number.type = "number";
		const select = document.createElement("select");
		const textarea = document.createElement("textarea");
		const editable = document.createElement("div");
		editable.contentEditable = "true";
		const child = document.createElement("span");
		editable.append(child);
		document.body.append(button, input, number, select, textarea, editable);

		for (const target of [input, textarea, editable, child]) {
			target.dispatchEvent(
				new KeyboardEvent("keydown", { code: "KeyD", bubbles: true }),
			);
		}
		expect(handler).not.toHaveBeenCalled();

		for (const target of [input, number, select, textarea, editable, child]) {
			for (const code of ["Space", "Enter", "NumpadEnter"]) {
				target.dispatchEvent(
					new KeyboardEvent("keydown", { code, bubbles: true }),
				);
			}
		}
		expect(handler).not.toHaveBeenCalled();

		for (const target of [number, select]) {
			target.dispatchEvent(
				new KeyboardEvent("keydown", { code: "KeyD", bubbles: true }),
			);
		}
		expect(handler).toHaveBeenCalledTimes(2);
		handler.mockClear();

		for (const code of ["Space", "Enter", "NumpadEnter", "KeyD"]) {
			button.dispatchEvent(
				new KeyboardEvent("keydown", { code, bubbles: true }),
			);
		}
		expect(handler).toHaveBeenCalledTimes(4);
		button.remove();
		input.remove();
		number.remove();
		select.remove();
		textarea.remove();
		editable.remove();
	});

	it("does not switch tools while text editing is taking focus", () => {
		const shortcuts = new PaplicoShortcuts();
		const handler = vi.fn(() => true);
		shortcuts.registerCommand("test.command", "Tools", handler);
		shortcuts.registerDefaultKeybinding("test.command", { code: "KeyD" });
		createHarness("text", 50, 1, 0, undefined, shortcuts, () => true);

		const event = new KeyboardEvent("keydown", {
			code: "KeyD",
			cancelable: true,
		});
		window.dispatchEvent(event);

		expect(handler).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
	});
});

function createHarness(
	toolName: string,
	initialWidth: number,
	zoom = 1,
	touchDrawOffsetScale = 0,
	maxZoomScale?: number,
	shortcuts = new PaplicoShortcuts(),
	isToolManagingFocus?: () => boolean,
) {
	const canvas = document.createElement("canvas");
	canvas.getBoundingClientRect = () =>
		({
			left: 0,
			top: 0,
			width: 800,
			height: 600,
			right: 800,
			bottom: 600,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) satisfies DOMRect;

	const tool = {
		name: toolName,
		onPointerDown: vi.fn(),
		onPointerMove: vi.fn(),
		onPointerUp: vi.fn(),
		onDoubleClick: vi.fn(),
		onPointerLeave: vi.fn(),
		onCancel: vi.fn(),
		getCursor: vi.fn(() => "crosshair"),
	} satisfies Tool;
	const setToolWidth = vi.fn();
	const setDrawing = vi.fn();
	const setViewport = vi.fn();
	const viewport: Viewport = { x: 0, y: 0, zoom, rotation: 0 };
	const color: RawRGBA = { r: 0, g: 0, b: 0, a: 1 };
	let isActive = true;
	let drawing = false;
	const activateTarget = vi.fn(() => {
		isActive = true;
	});

	const ui = new PaplicoUI(canvas, {
		getViewport: () => viewport,
		setViewport,
		getCanvasSize: () => ({ width: 800, height: 600 }),
		getTool: () => tool,
		isDrawing: () => drawing,
		setDrawing,
		isActiveTarget: () => isActive,
		activateTarget,
		requestRender: vi.fn(),
		getCurrentTool: () => toolName,
		getToolWidth: () => initialWidth,
		setToolWidth,
		getToolColor: () => color,
		getTouchDrawOffsetScale: () => touchDrawOffsetScale,
		getShortcuts: () => shortcuts,
		isToolManagingFocus,
		...(maxZoomScale !== undefined
			? { getMaxZoomScale: () => maxZoomScale }
			: {}),
	});
	mountedUis.push(ui);

	return {
		canvas,
		tool,
		ui,
		setDrawing,
		setToolWidth,
		setViewport,
		activateTarget,
		deactivate: () => {
			isActive = false;
		},
		startStrokeElsewhere: () => {
			drawing = true;
		},
	};
}

/** A pointer lock that the test grants by hand, as the browser does later. */
function mockPointerLock() {
	let requester: Element | null = null;
	let held: Element | null = null;
	const request = vi.fn(function (this: Element) {
		requester = this;
	});
	const exit = vi.fn(() => {
		held = null;
		document.dispatchEvent(new Event("pointerlockchange"));
	});
	Object.defineProperty(Element.prototype, "requestPointerLock", {
		configurable: true,
		value: request,
	});
	Object.defineProperty(document, "pointerLockElement", {
		configurable: true,
		get: () => held,
	});
	Object.defineProperty(document, "exitPointerLock", {
		configurable: true,
		value: exit,
	});
	return {
		request,
		exit,
		grant() {
			held = requester;
			document.dispatchEvent(new Event("pointerlockchange"));
		},
		revoke() {
			held = null;
			document.dispatchEvent(new Event("pointerlockchange"));
		},
	};
}

function dispatchPointer(
	canvas: HTMLCanvasElement,
	type:
		| "pointerdown"
		| "pointermove"
		| "pointerup"
		| "pointercancel"
		| "pointerleave",
	init: PointerEventInit,
): void {
	canvas.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			pointerId: 1,
			pointerType: "mouse",
			button: 0,
			pressure: 0.5,
			width: 1,
			height: 1,
			...init,
		}),
	);
}

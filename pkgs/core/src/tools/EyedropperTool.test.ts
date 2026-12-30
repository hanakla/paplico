import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../document/factory";
import { SpatialIndex } from "../document/SpatialIndex";
import type { RendererState } from "../renderer/types";
import type { AnyArtObject, Filter, Layer } from "../schema";
import { flatLayerList } from "../testUtils/mockElements";
import { createMockToolContext } from "../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
	toolClick,
} from "../testUtils/pointerEvent";
import { EyedropperTool } from "./EyedropperTool";
import { LONG_PRESS_MS } from "./Tool";

// Default viewport (0,0,zoom=1), canvas 800x600: screen(400,300) → world(0,0)

describe("EyedropperTool", () => {
	const front = makeFilledElement("front", 1);
	const back = makeFilledElement("back", 0.5);

	let ctx: ReturnType<typeof createMockToolContext>;
	let callbacks: ReturnType<typeof createMockCallbacks>;
	let tool: EyedropperTool;

	beforeEach(() => {
		vi.useFakeTimers();
		ctx = createMockToolContext({
			findLeafElementAtPoint: vi.fn(() => front),
			findPaintedElementsAtPoint: vi.fn(() => [
				{ element: front, depth: 0 },
				{ element: back, depth: 0 },
			]),
			getElement: vi.fn((id: string) => ({ front, back })[id] ?? null),
		});
		callbacks = createMockCallbacks();
		tool = new EyedropperTool(ctx, callbacks);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe("click", () => {
		it("should pick the frontmost element on release", () => {
			toolClick(tool, 400, 300);

			expect(callbacks.onPick).toHaveBeenCalledOnce();
			expect(pickedFillRed(callbacks)).toBe(1);
			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
		});

		it("should apply to the selection when elements are selected", () => {
			ctx.getSelectedElementIds.mockReturnValue(["selected-1"]);

			toolClick(tool, 400, 300);

			const [target, selectedIds] = callbacks.onPickForSelection.mock.calls[0];
			expect(target.id).toBe("front");
			expect(selectedIds).toEqual(["selected-1"]);
		});
	});

	describe("on a child of a painted group", () => {
		it("should pick the group when its fill lies over the children", () => {
			ctx.findPaintedElementsAtPoint.mockReturnValue([
				{ element: makeFilledGroup("group", "fill"), depth: 0 },
				{ element: front, depth: 1 },
			]);

			toolClick(tool, 400, 300);

			expect(pickedFillRed(callbacks)).toBe(0.25);
		});

		it("should pick the child when the group only strokes over it", () => {
			ctx.findPaintedElementsAtPoint.mockReturnValue([
				{ element: makeFilledGroup("group", "stroke"), depth: 0 },
				{ element: front, depth: 1 },
			]);

			toolClick(tool, 400, 300);

			expect(pickedFillRed(callbacks)).toBe(1);
		});
	});

	describe("long press", () => {
		it("should list the candidates without picking anything", () => {
			press(tool, 400, 300);
			vi.advanceTimersByTime(LONG_PRESS_MS);
			release(tool, 400, 300);

			const session = ctx.uiSetToolSession.mock.calls.at(-1)?.[0];
			expect(session).toMatchObject({
				type: "element-candidates",
				point: { x: 0, y: 0 },
				candidates: [
					{ elementId: "front", depth: 0 },
					{ elementId: "back", depth: 0 },
				],
			});
			expect(callbacks.onPick).not.toHaveBeenCalled();
		});

		it("should list a lone candidate too", () => {
			ctx.findPaintedElementsAtPoint.mockReturnValue([
				{ element: front, depth: 0 },
			]);

			press(tool, 400, 300);
			vi.advanceTimersByTime(LONG_PRESS_MS);

			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toMatchObject({
				type: "element-candidates",
				candidates: [{ elementId: "front", depth: 0 }],
			});
			expect(callbacks.onPick).not.toHaveBeenCalled();
		});

		it("should stay a click when the pointer moves away before the delay", () => {
			press(tool, 400, 300);
			tool.onPointerMove(
				ev(420, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			vi.advanceTimersByTime(LONG_PRESS_MS);
			release(tool, 420, 300);

			expect(callbacks.onPick).toHaveBeenCalledOnce();
			expect(ctx.findLeafElementAtPoint.mock.calls[0]).toEqual([0, 0]);
		});
	});

	describe("right click", () => {
		it("should list the candidates immediately", () => {
			press(tool, 400, 300, 2);

			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toMatchObject({
				type: "element-candidates",
			});
			expect(callbacks.onPick).not.toHaveBeenCalled();
		});

		it("should list a lone candidate too", () => {
			ctx.findPaintedElementsAtPoint.mockReturnValue([
				{ element: front, depth: 0 },
			]);

			press(tool, 400, 300, 2);

			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toMatchObject({
				type: "element-candidates",
				candidates: [{ elementId: "front", depth: 0 }],
			});
			expect(callbacks.onPick).not.toHaveBeenCalled();
		});

		it("should pick the backdrop when nothing is painted there", () => {
			ctx.findPaintedElementsAtPoint.mockReturnValue([]);
			ctx.findLeafElementAtPoint.mockReturnValue(null);

			press(tool, 400, 300, 2);

			expect(callbacks.onPick.mock.calls[0][0].pickedColor).toBeDefined();
			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
		});
	});

	describe("pickCandidate", () => {
		it("should pick the chosen candidate and close the list", () => {
			press(tool, 400, 300, 2);

			tool.pickCandidate("back");

			expect(pickedFillRed(callbacks)).toBe(0.5);
			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
		});
	});

	describe("Escape", () => {
		it("should close the list", () => {
			press(tool, 400, 300, 2);

			const handled = tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "Escape" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
		});

		it("should leave Escape to others while no list is open", () => {
			const handled = tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "Escape" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(false);
		});
	});

	describe("onCancel", () => {
		it("should close the list and drop a pending long press", () => {
			press(tool, 400, 300);

			tool.onCancel();
			vi.advanceTimersByTime(LONG_PRESS_MS);

			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
			expect(ctx.findPaintedElementsAtPoint).not.toHaveBeenCalled();
		});
	});

	describe("on the stroke of a clip group's clip path", () => {
		// The clip square spans ±50 and its 20px stroke lies outside it. The
		// child spans ±200, reaching under the stroke.
		beforeEach(() => {
			const index = createClipGroupIndex();
			ctx = createMockToolContext({
				findLeafElementAtPoint: vi.fn((x: number, y: number) =>
					index.findLeafElementAtPoint("layer-1", x, y),
				),
				findPaintedElementsAtPoint: vi.fn((x: number, y: number) =>
					index.findPaintedElementsAtPoint("layer-1", x, y),
				),
				getElement: vi.fn((id: string) => clipGroupObjects()[id] ?? null),
			});
			tool = new EyedropperTool(ctx, callbacks);
		});

		it("should pick the stroke color of the clip path outside the clip", () => {
			// screen(460,300) → world(60,0), on the stroke.
			toolClick(tool, 460, 300);

			const stroke =
				callbacks.onPick.mock.calls[0][0].strokeAppearance?.paramData.params
					.strokeColor;
			expect(stroke?.color.b).toBe(1);
		});

		it("should offer the clip path as the only candidate outside the clip", () => {
			press(tool, 460, 300, 2);

			expect(ctx.uiSetToolSession.mock.calls.at(-1)?.[0]).toMatchObject({
				type: "element-candidates",
				candidates: [{ elementId: "clip-shape", depth: 0 }],
			});
		});
	});
});

function createMockCallbacks() {
	return {
		onPickForSelection: vi.fn(),
		onPick: vi.fn(),
	};
}

function press(tool: EyedropperTool, x: number, y: number, button = 0): void {
	tool.onPointerDown(
		ev(x, y, { button }),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function release(tool: EyedropperTool, x: number, y: number): void {
	tool.onPointerUp(ev(x, y), testViewport, testCanvasWidth, testCanvasHeight);
}

/** Red channel of the fill handed to onPick, which tells the fixtures apart. */
function pickedFillRed(
	callbacks: ReturnType<typeof createMockCallbacks>,
): number | undefined {
	const fill =
		callbacks.onPick.mock.calls.at(-1)?.[0].fillAppearance?.paramData.params
			.fill;
	return fill?.type === "solid" && fill.color.type === "rgb"
		? fill.color.r
		: undefined;
}

function makeFilledElement(id: string, red: number): AnyArtObject {
	const fill = {
		uid: `${id}-fill`,
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "solid",
					color: { type: "rgb", r: red, g: 0, b: 0, a: 1 },
				},
			},
		},
	} as Filter;
	return {
		type: "path",
		id,
		segments: [],
		opacity: 1,
		blendMode: "normal",
		filters: [fill],
	} as unknown as AnyArtObject;
}

function makeFilledGroup(id: string, processor: string): AnyArtObject {
	return {
		...makeFilledElement(id, 0.25),
		type: "group",
		childIds: ["front"],
		filters: makeFilledElement(id, 0.25).filters?.map((f) => ({
			...f,
			processor,
		})),
	} as unknown as AnyArtObject;
}

/** A clip group whose 100×100 clip square has a blue 20px outside stroke. */
function clipGroupObjects(): Record<string, AnyArtObject> {
	const transform = createIdentityTransform();
	const corner = (x: number, y: number) => ({
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x, y },
		isMoved: false,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
	});
	return {
		"clip-1": {
			type: "group",
			id: "clip-1",
			childIds: ["child-1", "clip-shape"],
			clipPathId: "clip-shape",
			opacity: 1,
			blendMode: "normal",
			transform,
		},
		"clip-shape": {
			type: "path",
			id: "clip-shape",
			segments: [
				{ ...corner(50, -50), start: { x: -50, y: -50 } },
				corner(50, 50),
				corner(-50, 50),
				{ ...corner(-50, -50), isClosed: true },
			],
			opacity: 1,
			blendMode: "normal",
			transform,
			filters: [
				{
					uid: "clip-stroke",
					processor: "stroke",
					enabled: true,
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
							},
							brushSettings: {
								version: 2,
								engine: "dab",
								strokeOpacity: 1,
								paintMode: "buildup",
								properties: { size: { base: 20 } },
								randomSeed: 0,
								stroking: { align: "outside" },
							},
						},
					},
				} as unknown as Filter,
			],
		},
		"child-1": {
			...makeFilledElement("child-1", 1),
			segments: [
				{ ...corner(200, -200), start: { x: -200, y: -200 } },
				corner(200, 200),
				corner(-200, 200),
				{ ...corner(-200, -200), isClosed: true },
			],
			transform,
		} as unknown as AnyArtObject,
	} as unknown as Record<string, AnyArtObject>;
}

function createClipGroupIndex(): SpatialIndex {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "layer-1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["clip-1"],
	};
	const index = new SpatialIndex({
		editingScopeStack: [],
		document: {
			...flatLayerList([layer]),
			objects: clipGroupObjects(),
			artboards: [],
		},
	} as unknown as RendererState);
	index.rebuildAllIndices();
	return index;
}

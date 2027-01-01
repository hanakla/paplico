import { describe, expect, it, vi } from "vitest";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import type { UIOverlay } from "../renderer/ui/primitives";
import type { AnyArtObject, ElementTransform } from "../schema";
import {
	createMockToolContext,
	type MockToolContext,
} from "../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
	toolClick,
	toolDrag,
} from "../testUtils/pointerEvent";
import { rectPath } from "../testUtils/svgFixtures";
import type { WorldBBox } from "../utils/geometry/primitives/box";
import { applyTransformToPoint } from "../utils/geometry/space/coordinates";
import { ReflectTool } from "./ReflectTool";

const ELEMENT_ID = "el-1";
const GROUP_ID = "group-1";

// A 100×100 element centred on the world origin: screen(400,300) → world(0,0).
const BOUNDS: WorldBBox = {
	minX: -50,
	minY: -50,
	maxX: 50,
	maxY: 50,
	width: 100,
	height: 100,
} as WorldBBox;

describe("ReflectTool", () => {
	it("should mirror left and right across a vertical axis dragged up from the selection centre", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		toolDrag(tool, 400, 300, 400, 200);

		const [ids, origin, angle] = ctx.elementsReflect.mock.calls[0];
		expect(ids).toEqual([ELEMENT_ID]);
		expect(origin).toEqual({ x: 0, y: 0 });
		expect(angle).toBeCloseTo(Math.PI / 2);
	});

	it("should preview the mirrored selection while dragging", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);

		const p = applyTransformToPoint(10, 5, lastPreviewTransform(ctx));
		expect(p.x).toBeCloseTo(-10);
		expect(p.y).toBeCloseTo(5);
		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should hold the axis to 45 degree steps while Shift is held", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		// world(50, 10) is about 11° off the X axis.
		press(tool, [400, 300]);
		move(tool, [450, 290], { shiftKey: true });
		tool.onPointerUp();

		expect(ctx.elementsReflect.mock.calls[0][2]).toBeCloseTo(0);
	});

	it("should move the reference point to where a click lands", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		toolClick(tool, 500, 300);
		expect(ctx.elementsReflect).not.toHaveBeenCalled();

		toolDrag(tool, 450, 300, 500, 200);

		const [, origin, angle] = ctx.elementsReflect.mock.calls[0];
		expect(origin).toEqual({ x: 100, y: 0 });
		expect(angle).toBeCloseTo(Math.PI / 2);
	});

	it("should treat a press that barely moves as a click", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		toolDrag(tool, 400, 300, 401, 301);

		expect(ctx.elementsReflect).not.toHaveBeenCalled();
		expect(ctx.previewDeformation).not.toHaveBeenCalled();
	});

	it("should give a pen press more room to wobble before it becomes a drag", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300], { pointerType: "pen" });
		move(tool, [405, 300], { pointerType: "pen" });
		tool.onPointerUp();

		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should hold the axis while the pointer passes over the reference point", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);
		move(tool, [401, 299]);
		tool.onPointerUp();

		expect(ctx.elementsReflect.mock.calls[0][2]).toBeCloseTo(Math.PI / 2);
	});

	it("should preview only the group when a group and its child are both selected", () => {
		const ctx = makeContext({
			getSelectedElementIds: vi.fn(() => [GROUP_ID, ELEMENT_ID]),
			getObjects: vi.fn(() => ({
				[GROUP_ID]: {
					id: GROUP_ID,
					type: "group",
					childIds: [ELEMENT_ID],
				} as unknown as AnyArtObject,
				[ELEMENT_ID]: rectPath(ELEMENT_ID, { x: 0, y: 0 }, 100, 100, []),
			})),
		});
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);

		expect(previewedIds(ctx)).toEqual([GROUP_ID]);
	});

	it("should put the reference point back at the centre of a new selection", () => {
		let selected = [ELEMENT_ID];
		const ctx = makeContext({
			getSelectedElementIds: vi.fn(() => selected),
		});
		const tool = new ReflectTool(ctx);

		toolClick(tool, 500, 300);
		selected = ["el-2"];
		tool.refreshUI();
		toolDrag(tool, 400, 300, 400, 200);

		expect(ctx.elementsReflect.mock.calls[0][1]).toEqual({ x: 0, y: 0 });
	});

	it("should leave the document alone when the drag is cancelled", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);
		tool.onCancel();
		tool.onPointerUp();

		expect(ctx.clearDeformationPreview).toHaveBeenCalledWith([ELEMENT_ID]);
		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should leave the document alone when Escape cancels the drag", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);
		const handled = tool.onKeyDown(
			new KeyboardEvent("keydown", { code: "Escape" }),
		);
		tool.onPointerUp();

		expect(handled).toBe(true);
		expect(ctx.clearDeformationPreview).toHaveBeenCalledWith([ELEMENT_ID]);
		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should not reflect a locked selection", () => {
		const ctx = makeContext({ isElementLocked: vi.fn(() => true) });
		const tool = new ReflectTool(ctx);

		toolDrag(tool, 400, 300, 400, 200);

		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should show the reference point at the selection centre before a drag", () => {
		const ctx = makeContext();
		new ReflectTool(ctx);

		const primitives = lastOverlay(ctx)?.primitives ?? [];
		expect(primitives.map((p) => p.kind)).not.toContain("polyline");
		expect(primitives.find((p) => p.kind === "circle")).toMatchObject({
			cx: 0,
			cy: 0,
		});
	});

	it("should show the axis only while dragging", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		press(tool, [400, 300]);
		move(tool, [400, 200]);
		const dragging = lastOverlay(ctx)?.primitives.map((p) => p.kind);
		tool.onPointerUp();
		const released = lastOverlay(ctx)?.primitives.map((p) => p.kind);

		expect(dragging).toContain("polyline");
		expect(released).not.toContain("polyline");
	});

	it("should remove its overlay when the tool is put away", () => {
		const ctx = makeContext();
		const tool = new ReflectTool(ctx);

		tool.dispose();

		expect(lastOverlay(ctx)).toBeNull();
	});

	it("should select the clicked object when nothing is selected", () => {
		const ctx = makeContext({
			getSelectedElementIds: vi.fn(() => []),
			findElementAtPoint: vi.fn(
				() => ({ id: ELEMENT_ID }) as unknown as AnyArtObject,
			),
		});
		const tool = new ReflectTool(ctx);

		toolDrag(tool, 400, 300, 400, 200);

		expect(ctx.elementSelect.mock.calls[0][0]).toBe(ELEMENT_ID);
		expect(ctx.elementsReflect).not.toHaveBeenCalled();
	});

	it("should duplicate and mirror the copy when Alt is held on release", () => {
		const ctx = makeContext({
			duplicateElementsByIds: vi.fn(() => ["el-copy"]),
		});
		const tool = new ReflectTool(ctx);

		toolClick(tool, 500, 300);
		press(tool, [450, 300], { altKey: true });
		move(tool, [500, 200], { altKey: true });
		tool.onPointerUp(ev(500, 200, { altKey: true }));

		expect(ctx.duplicateElementsByIds).toHaveBeenCalledTimes(1);
		const [ids, origin, angle, opts] = ctx.elementsReflect.mock.calls[0];
		expect(ids).toEqual(["el-copy"]);
		expect(origin).toEqual({ x: 100, y: 0 });
		expect(angle).toBeCloseTo(Math.PI / 2);
		expect(opts).toEqual({ copy: true, explicitOrigin: true });
	});
});

function makeContext(
	overrides: Parameters<typeof createMockToolContext>[0] = {},
): MockToolContext {
	return createMockToolContext({
		getSelectedElementIds: vi.fn(() => [ELEMENT_ID]),
		getElement: vi.fn((id: string) =>
			rectPath(id, { x: 0, y: 0 }, 100, 100, []),
		),
		getBounds: vi.fn(() => BOUNDS),
		getWorldGeometryBounds: vi.fn(() => BOUNDS),
		getCurrentLayerId: vi.fn(() => "layer-1"),
		isElementEditable: vi.fn(() => true),
		...overrides,
	});
}

function press(
	tool: ReflectTool,
	[x, y]: [number, number],
	overrides: Parameters<typeof ev>[2] = {},
): void {
	tool.onPointerDown(
		ev(x, y, overrides),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function move(
	tool: ReflectTool,
	[x, y]: [number, number],
	overrides: Parameters<typeof ev>[2] = {},
): void {
	tool.onPointerMove(
		ev(x, y, overrides),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function lastOverlay(ctx: MockToolContext): UIOverlay | null | undefined {
	return ctx.uiSetOverlay.mock.calls
		.filter(([key]) => key === OVERLAY_KEYS.reflectAxis)
		.at(-1)?.[1];
}

function lastPreviewTransform(ctx: MockToolContext): ElementTransform {
	const transform = lastPreviewUpdates(ctx).find(
		(u) => u.elementId === ELEMENT_ID,
	)?.updates.transform;
	if (!transform) throw new Error("no previewed transform");
	return transform;
}

function previewedIds(ctx: MockToolContext): string[] {
	return lastPreviewUpdates(ctx).map((u) => u.elementId);
}

function lastPreviewUpdates(ctx: MockToolContext): Array<{
	elementId: string;
	updates: { transform?: ElementTransform };
}> {
	return ctx.previewDeformation.mock.calls.at(-1)?.[0] ?? [];
}

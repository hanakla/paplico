import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createCustomElement,
	createIdentityTransform,
	createRepeatObject,
} from "../document/factory";
import { SpatialIndex } from "../document/SpatialIndex";
import type { RendererState } from "../renderer/types";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import type { UIPrimitive } from "../renderer/ui/primitives";
import type { SelectionUIData } from "../renderer/ui/types";
import {
	type AnyArtObject,
	type CompoundPath,
	type CubicBezierSegment,
	type ElementTransform,
	type Extrude3DAppearance,
	type Extrude3DParams,
	type FilterEntry,
	type Group,
	getTransform,
	type ImageObject,
	type Layer,
	type Path,
	type Revolve3DAppearance,
	type Revolve3DParams,
	type TextElement,
	type Vec3,
} from "../schema";
import { MIRRORED_PLACEMENTS } from "../testUtils/mirroredPlacements";
import { flatLayerList, mockGroup, mockPath } from "../testUtils/mockElements";
import { createMockToolContext } from "../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../testUtils/pointerEvent";
import {
	calculateElementBounds,
	calculateLocalElementBounds,
} from "../utils/geometry/elementBounds";
import {
	brandLocalBBox,
	brandWorldBBox,
} from "../utils/geometry/primitives/box";
import {
	applyTransformToPoint,
	applyWorldAffineToTransform,
	inverseTransformPoint,
	placeElement,
	toWorld,
	type WorldBezierSegment,
} from "../utils/geometry/space/coordinates";
import {
	frameWorldBounds,
	type SelectionFrame,
} from "../utils/geometry/space/selectionFrame";
import { getWorldSegments } from "../utils/geometry/space/worldSegments";
import { SelectTool } from "./SelectTool";
import { createDefaultTextStyle } from "./TextTool";
import { LONG_PRESS_MS } from "./Tool";
import type { ToolContextOptions } from "./ToolContext";

describe("SelectTool", () => {
	it("commits the last preview delta even when pointerup coordinates are stale", () => {
		const { context, tool, elementId } = setupSelectedElementDrag();

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(500, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// Simulate stale pointerup coordinates from drag start.
		tool.onPointerUp(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsMove).toHaveBeenCalledTimes(1);
		const [movedIds, deltaX, deltaY] = context.elementsMove.mock.calls[0];
		expect(movedIds).toEqual([elementId]);
		expect(deltaX).toBe(100);
		expect(deltaY).toBe(0);
	});

	it("does not move the element when a mouse travels 3px or less on screen", () => {
		const { context, tool } = setupSelectedElementDrag();

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(403, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(403, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsMove).not.toHaveBeenCalled();
	});

	it("moves the alt+drag duplicate by the whole drag from the press point", () => {
		const { context, tool } = setupSelectedElementDrag();
		context.duplicateElementsByIds.mockReturnValue(["path-copy"]);

		tool.onPointerDown(
			ev(400, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(410, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(500, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(500, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const [, offset] = context.duplicateElementsByIds.mock.calls[0];
		expect(offset).toEqual({ x: 0, y: 0 });
		const [, deltaX, deltaY, moveOpts] = context.elementsMove.mock.calls[0];
		expect(deltaX).toBe(100);
		expect(deltaY).toBe(0);
		expect(moveOpts).toEqual({ copy: true });
	});

	it("does not leave an orphan duplicate when an alt+drag move is cancelled", () => {
		const { context, tool } = setupSelectedElementDrag();

		tool.onPointerDown(
			ev(400, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(500, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onCancel();

		expect(context.duplicateElementsByIds).not.toHaveBeenCalled();
		expect(context.elementsMove).not.toHaveBeenCalled();
	});

	it("moves without duplicating when Alt is released before pointerup", () => {
		const { context, tool } = setupSelectedElementDrag();

		tool.onPointerDown(
			ev(400, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(500, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(500, 300, { altKey: false }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.duplicateElementsByIds).not.toHaveBeenCalled();
		expect(context.elementsMove).toHaveBeenCalledTimes(1);
		expect(context.elementsMove.mock.calls[0][3]).toBeUndefined();
	});

	it("duplicates and rotates when Alt is held on rotation release", () => {
		const { context, tool } = setupSelectedElementDrag();
		context.duplicateElementsByIds.mockReturnValue(["path-copy"]);

		// Outside top-right corner (100, 100) → world(110, 110) = screen(510, 190)
		tool.onPointerDown(
			ev(510, 190, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(290, 190, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(290, 190, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.duplicateElementsByIds).toHaveBeenCalledTimes(1);
		expect(context.elementsRotate).toHaveBeenCalledTimes(1);
		const [rotIds, angleDeg, , , rotOpts] =
			context.elementsRotate.mock.calls[0];
		expect(rotIds).toEqual(["path-copy"]);
		expect(angleDeg).toBeCloseTo(90, 1);
		expect(rotOpts).toEqual({ copy: true });
	});
});

/** A selected 200×200 path centered on the origin, ready to be dragged. */
function setupSelectedElementDrag(
	snapElements: ToolContextOptions["snapElements"] = (
		_ids,
		_originalBounds,
		proposedDeltaX,
		proposedDeltaY,
	) => ({ deltaX: proposedDeltaX, deltaY: proposedDeltaY, snapLines: [] }),
) {
	const elementId = "path-1";
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: [elementId],
	};
	const bounds = brandWorldBBox({
		minX: -100,
		minY: -100,
		maxX: 100,
		maxY: 100,
		width: 200,
		height: 200,
	});
	const element: AnyArtObject = {
		id: elementId,
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};

	const context = createMockToolContext({
		getCurrentLayer: () => layer,
		getSelectedElementIds: () => [elementId],
		findElementAtPoint: () => element,
		getBounds: () => bounds,
		getWorldGeometryBounds: () => bounds,
		snapElements,
	});
	const tool = new SelectTool(context);
	tool.refreshUI();
	return { context, tool, elementId };
}

describe("SelectTool resize flipping", () => {
	it("mirrors the element when a handle is dragged past the opposite edge", () => {
		const elementId = "path-1";
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: [elementId],
		};
		const bounds = brandWorldBBox({
			minX: -100,
			minY: -100,
			maxX: 100,
			maxY: 100,
			width: 200,
			height: 200,
		});
		const element: AnyArtObject = {
			id: elementId,
			type: "path",
			segments: [],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => [elementId],
			findElementAtPoint: () => element,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			snapElements: (_ids, _bounds, proposedDeltaX, proposedDeltaY) => ({
				deltaX: proposedDeltaX,
				deltaY: proposedDeltaY,
				snapLines: [],
			}),
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// Grab the west handle at world (-100, 0) and drag it to world (200, 0),
		// past the east edge.
		tool.onPointerDown(
			ev(300, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(600, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(600, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsResize).toHaveBeenCalledTimes(1);
		const [ids, , newBounds, flip] = context.elementsResize.mock.calls[0];
		expect(ids).toEqual([elementId]);
		expect(newBounds.minX).toBe(100);
		expect(newBounds.maxX).toBe(200);
		expect(flip).toEqual({ x: true, y: false });
	});
});

describe("SelectTool resize snapping", () => {
	it("keeps the Shift aspect lock when the dragged x edge snaps", () => {
		const { context, tool } = setupResizeSnap({ x: 150 });

		// Shift-drag the ne handle at world(100,100) to world(140,110)
		drag(tool, [500, 200], [540, 190], { shiftKey: true });

		const [, , newBounds] = context.elementsResize.mock.calls[0];
		expect(newBounds).toMatchObject({ minX: -100, minY: -100 });
		expect(newBounds.maxX).toBeCloseTo(150);
		expect(newBounds.maxY).toBeCloseTo(150);
	});

	it("lets the snapped axis drive the Shift aspect lock", () => {
		const { context, tool } = setupResizeSnap({ y: 160 });

		// The pointer travels further along x, but only the y edge snaps
		drag(tool, [500, 200], [540, 190], { shiftKey: true });

		const [, , newBounds] = context.elementsResize.mock.calls[0];
		expect(newBounds.maxX).toBeCloseTo(160);
		expect(newBounds.maxY).toBeCloseTo(160);
	});

	it("keeps the Alt centre anchor when the dragged edge snaps", () => {
		const { context, tool } = setupResizeSnap({ x: 150 });

		// Alt-drag the e handle at world(100,0) to world(140,0)
		drag(tool, [500, 300], [540, 300], { altKey: true });

		const [, , newBounds] = context.elementsResize.mock.calls[0];
		expect(newBounds.minX).toBeCloseTo(-150);
		expect(newBounds.maxX).toBeCloseTo(150);
	});
});

describe("SelectTool tilted frame", () => {
	it("resizes a lone turned element along its own axes without snapping", () => {
		const elementId = "path-1";
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: [elementId],
		};
		// A 100×60 box turned a quarter about the origin: its local x axis
		// runs along world y.
		const frame: SelectionFrame = {
			bounds: {
				minX: -50,
				minY: -30,
				maxX: 50,
				maxY: 30,
				width: 100,
				height: 60,
			},
			matrix: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			elementId,
		};
		const element: AnyArtObject = {
			id: elementId,
			type: "path",
			segments: [],
			opacity: 1,
			blendMode: "normal",
			transform: frame.matrix,
		};
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => [elementId],
			findElementAtPoint: () => element,
			getElementFrame: () => frame,
			getWorldGeometryBounds: () => brandWorldBBox(frameWorldBounds(frame)),
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// The "e" handle sits at local (50, 0) → world (0, 50) → screen (400, 250).
		// Dragging it 30 world units along the frame's x axis, world +y.
		tool.onPointerDown(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(400, 220),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 220),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsResize).toHaveBeenCalledTimes(1);
		const [ids, usedFrame, newBounds, flip] =
			context.elementsResize.mock.calls[0];
		expect(ids).toEqual([elementId]);
		expect(usedFrame).toBe(frame);
		expect(newBounds.maxX).toBeCloseTo(80);
		expect(newBounds.minX).toBeCloseTo(-50);
		expect(newBounds.minY).toBeCloseTo(-30);
		expect(newBounds.maxY).toBeCloseTo(30);
		expect(flip).toEqual({ x: false, y: false });
		expect(context.snapElements).not.toHaveBeenCalled();
	});

	it("resizes a turned group selected with its child through the group's frame", () => {
		const groupId = "group-1";
		const childId = "path-1";
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: [groupId],
		};
		// The group's 100×60 box turned a quarter about the origin.
		const frame: SelectionFrame = {
			bounds: {
				minX: -50,
				minY: -30,
				maxX: 50,
				maxY: 30,
				width: 100,
				height: 60,
			},
			matrix: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			elementId: groupId,
		};
		const group = mockGroup(groupId, [childId], frame.matrix);
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => [groupId, childId],
			getObjects: () => ({ [groupId]: group, [childId]: mockPath(childId) }),
			findElementAtPoint: () => group,
			getElementFrame: (id) => (id === groupId ? frame : null),
			getWorldGeometryBounds: () => brandWorldBBox(frameWorldBounds(frame)),
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// The "e" handle of the group's frame sits at world (0, 50).
		tool.onPointerDown(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(400, 220),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 220),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsResize).toHaveBeenCalledTimes(1);
		expect(context.elementsResize.mock.calls[0][1]).toBe(frame);
	});

	it("shows the resize cursor along the frame's axis", () => {
		const elementId = "path-1";
		const frame: SelectionFrame = {
			bounds: {
				minX: -50,
				minY: -30,
				maxX: 50,
				maxY: 30,
				width: 100,
				height: 60,
			},
			matrix: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			elementId,
		};
		const context = createMockToolContext({
			getSelectedElementIds: () => [elementId],
			getElementFrame: () => frame,
			getWorldGeometryBounds: () => brandWorldBBox(frameWorldBounds(frame)),
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// Hovering the "e" handle, which moves along world y.
		tool.onPointerMove(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(tool.getCursor()).toBe("ns-resize");
	});
});

describe("SelectTool extrude gizmo", () => {
	const EXTRUDE_KEY = "select/extrude-gizmo";

	function makeExtrudeElement(params?: Partial<Extrude3DParams>): Path {
		return {
			id: "path-ex",
			type: "path",
			segments: [
				seg(
					{ x: -50, y: -50 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 50, y: 50 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			filters: [
				{
					uid: "app-ex",
					processor: "extrude3d",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							depth: 40,
							rotationDeg: [0, 0, 0] as Vec3,
							perspective: 0,
							material: { shading: "lambert", lightDir: [-0.5, 0.7, 1] },
							...params,
						},
					},
				} as Extrude3DAppearance,
			],
		};
	}

	function createGizmoHarness(element: Path) {
		const bounds = calculateElementBounds(element);
		const context = createMockToolContext({
			getSelectedElementIds: () => [element.id],
			getElement: () => element,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
		});
		const tool = new SelectTool(context);
		tool.refreshUI();
		return { tool, context };
	}

	function lastExtrudeOverlay(
		context: ReturnType<typeof createMockToolContext>,
	): { primitives: readonly UIPrimitive[] } | null {
		const calls = context.uiSetOverlay.mock.calls.filter(
			([key]) => key === EXTRUDE_KEY,
		);
		return (
			(calls.at(-1)?.[1] as { primitives: readonly UIPrimitive[] } | null) ??
			null
		);
	}

	/** Canvas world → screen for the fixed test viewport (zoom 1, 800×600). */
	function screenOf(p: { x: number; y: number }): { x: number; y: number } {
		return { x: testCanvasWidth / 2 + p.x, y: testCanvasHeight / 2 - p.y };
	}

	it("should show rotation rings and a depth handle for a path with an extrude appearance", () => {
		const { context } = createGizmoHarness(makeExtrudeElement());

		const overlay = lastExtrudeOverlay(context);
		expect(overlay).not.toBeNull();
		const hitIds = overlay!.primitives.map((p) => p.hitId);
		expect(hitIds).toContain("extrude-rotate-x");
		expect(hitIds).toContain("extrude-rotate-y");
		expect(hitIds).toContain("extrude-rotate-z");
		expect(hitIds).toContain("extrude-depth");
	});

	it("should not show the gizmo without an extrude appearance", () => {
		const element = makeExtrudeElement();
		element.filters = [];
		const { context } = createGizmoHarness(element);

		expect(lastExtrudeOverlay(context)).toBeNull();
	});

	it("should show the gizmo for a group with an extrude appearance", () => {
		const path = makeExtrudeElement();
		const group: Group = {
			id: "group-ex",
			type: "group",
			childIds: [path.id],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			filters: path.filters,
		};
		// A group extrudes its world-space outline, so the gizmo reads its world
		// bounds (context.getBounds) rather than element-local bounds.
		const bounds = calculateElementBounds(path);
		const context = createMockToolContext({
			getSelectedElementIds: () => [group.id],
			getElement: () => group,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
		});
		new SelectTool(context).refreshUI();

		const overlay = lastExtrudeOverlay(context);
		expect(overlay).not.toBeNull();
		const hitIds = overlay!.primitives.map((p) => p.hitId);
		expect(hitIds).toContain("extrude-rotate-z");
		expect(hitIds).toContain("extrude-depth");
	});

	it("should rotate around Z by dragging along the Z ring", () => {
		const { tool, context } = createGizmoHarness(makeExtrudeElement());
		const ring = lastExtrudeOverlay(context)!.primitives.find(
			(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
				p.hitId === "extrude-rotate-z",
		)!;
		// A quarter of the ring parametrization = +90° around the axis.
		const start = screenOf(ring.points[0]);
		const quarter = screenOf(ring.points[8]);

		tool.onPointerDown(
			ev(start.x, start.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(quarter.x, quarter.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(quarter.x, quarter.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.updateSelectedElementFilter).toHaveBeenCalled();
		const [index, patch] =
			context.updateSelectedElementFilter.mock.calls.at(-1)!;
		expect(index).toBe(0);
		const rotationDeg = (patch as { rotationDeg: Vec3 }).rotationDeg;
		expect(rotationDeg[0]).toBeCloseTo(0, 4);
		expect(rotationDeg[1]).toBeCloseTo(0, 4);
		expect(rotationDeg[2]).toBeCloseTo(90, 4);
		// The drag stayed a gizmo interaction — no element move happened.
		expect(context.elementsMove).not.toHaveBeenCalled();
	});

	it("should grow the depth by dragging the depth handle outward", () => {
		const { tool, context } = createGizmoHarness(makeExtrudeElement());
		const arrow = lastExtrudeOverlay(context)!.primitives.find(
			(p): p is Extract<UIPrimitive, { kind: "arrow" }> =>
				p.hitId === "extrude-depth",
		)!;
		const grab = screenOf({ x: arrow.x2, y: arrow.y2 });
		// Head-on fallback mapping: 1 canvas unit along the screen diagonal
		// = +1 depth, so +30 units along the diagonal = depth 40 → 70.
		const d = 30 * Math.SQRT1_2;
		const drop = screenOf({ x: arrow.x2 + d, y: arrow.y2 + d });

		tool.onPointerDown(
			ev(grab.x, grab.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(drop.x, drop.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(drop.x, drop.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const [index, patch] =
			context.updateSelectedElementFilter.mock.calls.at(-1)!;
		expect(index).toBe(0);
		expect((patch as { depth: number }).depth).toBeCloseTo(70, 4);
	});

	describe("revolve3d", () => {
		function makeRevolveElement(params?: Partial<Revolve3DParams>): Path {
			const element = makeExtrudeElement();
			element.filters = [
				{
					uid: "app-rv",
					processor: "revolve3d",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							angleDeg: 360,
							offset: 0,
							axis: "left",
							cap: true,
							rotationDeg: [0, 0, 0] as Vec3,
							perspective: 0,
							material: { shading: "lambert", lightDir: [-0.5, 0.7, 1] },
							...params,
						},
					},
				} as Revolve3DAppearance,
			];
			return element;
		}

		it("should show rotation rings without a depth handle", () => {
			const { context } = createGizmoHarness(makeRevolveElement());

			const overlay = lastExtrudeOverlay(context);
			expect(overlay).not.toBeNull();
			const hitIds = overlay!.primitives.map((p) => p.hitId);
			expect(hitIds).toContain("extrude-rotate-x");
			expect(hitIds).toContain("extrude-rotate-y");
			expect(hitIds).toContain("extrude-rotate-z");
			expect(hitIds).not.toContain("extrude-depth");
		});

		it("should hide the gizmo when the sweep angle is zero", () => {
			const { context } = createGizmoHarness(
				makeRevolveElement({ angleDeg: 0 }),
			);
			expect(lastExtrudeOverlay(context)).toBeNull();
		});

		it("should rotate the revolved solid around Z by dragging the Z ring", () => {
			const { tool, context } = createGizmoHarness(makeRevolveElement());
			const ring = lastExtrudeOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "extrude-rotate-z",
			)!;
			// A quarter of the ring parametrization = +90° around the axis.
			const start = screenOf(ring.points[0]);
			const quarter = screenOf(ring.points[8]);

			tool.onPointerDown(
				ev(start.x, start.y),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(quarter.x, quarter.y),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(quarter.x, quarter.y),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(context.updateSelectedElementFilter).toHaveBeenCalled();
			const [index, patch] =
				context.updateSelectedElementFilter.mock.calls.at(-1)!;
			expect(index).toBe(0);
			const rotationDeg = (patch as { rotationDeg: Vec3 }).rotationDeg;
			expect(rotationDeg[2]).toBeCloseTo(90, 4);
			expect(context.elementsMove).not.toHaveBeenCalled();
		});

		it("should center the rings on the revolve axis, not the profile", () => {
			// Profile x ∈ [-50, 50], axis "left" → axisX = -50: the full sweep
			// spans x ∈ [-150, 50], so the ring centers sit at x = -50 (the solid's
			// 3D box center), not the profile center x = 0.
			const { context } = createGizmoHarness(makeRevolveElement());
			const ring = lastExtrudeOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "extrude-rotate-z",
			)!;
			const cx =
				ring.points.reduce((sum, p) => sum + p.x, 0) / ring.points.length;
			expect(cx).toBeCloseTo(-50, 1);
		});
	});
});

// -- Helpers for rotation tests --

function seg(
	start: { x: number; y: number } | undefined,
	cp1Offset: { x: number; y: number },
	cp2Offset: { x: number; y: number },
	end: { x: number; y: number },
): CubicBezierSegment {
	return {
		start: start ? { x: start.x, y: start.y } : undefined,
		cp1: { x: cp1Offset.x, y: cp1Offset.y },
		cp2: { x: cp2Offset.x, y: cp2Offset.y },
		end: { x: end.x, y: end.y },
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: false,
	};
}

/** Replicate handleRotateDrag's preview: rotate world-space points around center. */
function computePreview(
	worldSegs: WorldBezierSegment[],
	angleDelta: number,
	cx: number,
	cy: number,
): WorldBezierSegment[] {
	const cos = Math.cos(angleDelta);
	const sin = Math.sin(angleDelta);
	const rp = (p: { x: number; y: number }) =>
		toWorld(
			cx + (p.x - cx) * cos - (p.y - cy) * sin,
			cy + (p.x - cx) * sin + (p.y - cy) * cos,
		);
	return worldSegs.map((ws) => ({
		start: ws.start ? rp(ws.start) : undefined,
		cp1: rp(ws.cp1),
		cp2: rp(ws.cp2),
		end: rp(ws.end),
	}));
}

/** Assert two WorldBezierSegment arrays are numerically equal. */
function assertSegmentsClose(
	actual: WorldBezierSegment[],
	expected: WorldBezierSegment[],
	precision = 6,
) {
	expect(actual.length).toBe(expected.length);
	for (let i = 0; i < actual.length; i++) {
		const a = actual[i];
		const e = expected[i];
		if (a.start && e.start) {
			expect(a.start.x).toBeCloseTo(e.start.x, precision);
			expect(a.start.y).toBeCloseTo(e.start.y, precision);
		}
		expect(a.cp1.x).toBeCloseTo(e.cp1.x, precision);
		expect(a.cp1.y).toBeCloseTo(e.cp1.y, precision);
		expect(a.cp2.x).toBeCloseTo(e.cp2.x, precision);
		expect(a.cp2.y).toBeCloseTo(e.cp2.y, precision);
		expect(a.end.x).toBeCloseTo(e.end.x, precision);
		expect(a.end.y).toBeCloseTo(e.end.y, precision);
	}
}

describe("rotation: preview vs finalized coordinate consistency", () => {
	it("single element, identity transform, 45° rotation", () => {
		// Segments: start(-40,-30), cp1(-40,-30), cp2(40,30), end(40,30)
		// localBounds center = (0,0), identity → rotation center = (0,0)
		// 45° rotation of (-40,-30) around (0,0):
		//   x = -40·cos45 + 30·sin45 = (-40+30)·√2/2 = -10·0.70711 ≈ -7.0711
		//   y = -40·sin45 - 30·cos45 = (-40-30)·√2/2 = -70·0.70711 ≈ -49.4975
		const element: Path = {
			id: "p1",
			type: "path",
			segments: [
				seg(
					{ x: -40, y: -30 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 40, y: 30 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const angleDelta = Math.PI / 4;
		const bounds = calculateElementBounds(element);
		const cx = (bounds.minX + bounds.maxX) / 2;
		const cy = (bounds.minY + bounds.maxY) / 2;
		expect(cx).toBeCloseTo(0, 10);
		expect(cy).toBeCloseTo(0, 10);

		const preview = computePreview(
			getWorldSegments(element),
			angleDelta,
			cx,
			cy,
		);

		const t = getTransform(element);
		const updated: Path = {
			...element,
			transform: { ...t, rotation: t.rotation + angleDelta },
		};
		const finalized = getWorldSegments(updated);

		// Absolute value check (hand-computed)
		const S = Math.SQRT2 / 2; // ≈ 0.70711
		expect(finalized[0].start!.x).toBeCloseTo(-10 * S, 4);
		expect(finalized[0].start!.y).toBeCloseTo(-70 * S, 4);
		expect(finalized[0].end.x).toBeCloseTo(10 * S, 4);
		expect(finalized[0].end.y).toBeCloseTo(70 * S, 4);

		// Relative check (preview ≈ finalized)
		assertSegmentsClose(finalized, preview);
	});

	it("single element, existing rotation + translation, 60° rotation", () => {
		// Initial transform: rotation=π/6, translation=(15,-10)
		// localBounds center=(0,0), origin=(0,0)
		// Total rotation after adding 60° = π/6+π/3 = π/2 (90°)
		// For start(-40,-30) with total rot=π/2:
		//   sx=-40, sy=-30, cos(π/2)=0, sin(π/2)=1
		//   x = -40·0 - (-30)·1 + 0 + 15 = 30 + 15 = 45
		//   y = -40·1 + (-30)·0 + 0 + (-10) = -40 - 10 = -50
		const element: Path = {
			id: "p1",
			type: "path",
			segments: [
				seg(
					{ x: -40, y: -30 },
					{ x: 5, y: 3 },
					{ x: -5, y: -3 },
					{ x: 40, y: 30 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: { x: 15, y: -10, rotation: Math.PI / 6, scaleX: 1, scaleY: 1 },
		};

		const angleDelta = Math.PI / 3;
		const bounds = calculateElementBounds(element);
		const cx = (bounds.minX + bounds.maxX) / 2;
		const cy = (bounds.minY + bounds.maxY) / 2;

		const preview = computePreview(
			getWorldSegments(element),
			angleDelta,
			cx,
			cy,
		);

		const t = getTransform(element);
		const updated: Path = {
			...element,
			transform: { ...t, rotation: t.rotation + angleDelta },
		};
		const finalized = getWorldSegments(updated);

		// Absolute value check — total rotation = π/2, so cos=0, sin=1
		expect(finalized[0].start!.x).toBeCloseTo(45, 4);
		expect(finalized[0].start!.y).toBeCloseTo(-50, 4);
		expect(finalized[0].end.x).toBeCloseTo(-15, 4);
		expect(finalized[0].end.y).toBeCloseTo(30, 4);
		// cp1 resolved = (-40+5, -30+3) = (-35, -27)
		// With rot=π/2: x = -35·0-(-27)·1+15 = 27+15 = 42, y = -35·1+(-27)·0-10 = -45
		expect(finalized[0].cp1.x).toBeCloseTo(42, 4);
		expect(finalized[0].cp1.y).toBeCloseTo(-45, 4);

		assertSegmentsClose(finalized, preview);
	});

	it("single element, non-uniform scale, 90° rotation", () => {
		// transform: {x:5, y:-3, rotation:π/6, scaleX:2, scaleY:0.5}
		// localBounds center=(0,0), origin=(0,0)
		// After adding π/2: total rotation = π/6 + π/2 = 2π/3
		// cos(2π/3)=-0.5, sin(2π/3)=√3/2
		// For start(-40,-30): sx=-40·2=-80, sy=-30·0.5=-15
		//   x = -80·(-0.5) - (-15)·(√3/2) + 0 + 5 = 40 + 15·√3/2 + 5 ≈ 57.990
		//   y = -80·(√3/2) + (-15)·(-0.5) + 0 + (-3) = -80·√3/2 + 7.5 - 3 ≈ -64.782
		const element: Path = {
			id: "p1",
			type: "path",
			segments: [
				seg(
					{ x: -40, y: -30 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 40, y: 30 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: { x: 5, y: -3, rotation: Math.PI / 6, scaleX: 2, scaleY: 0.5 },
		};

		const angleDelta = Math.PI / 2;
		const bounds = calculateElementBounds(element);
		const cx = (bounds.minX + bounds.maxX) / 2;
		const cy = (bounds.minY + bounds.maxY) / 2;

		const preview = computePreview(
			getWorldSegments(element),
			angleDelta,
			cx,
			cy,
		);

		const t = getTransform(element);
		const updated: Path = {
			...element,
			transform: { ...t, rotation: t.rotation + angleDelta },
		};
		const finalized = getWorldSegments(updated);

		// Absolute value check
		const S3h = Math.sqrt(3) / 2; // √3/2 ≈ 0.86603
		expect(finalized[0].start!.x).toBeCloseTo(40 + 15 * S3h + 5, 3);
		expect(finalized[0].start!.y).toBeCloseTo(-80 * S3h + 7.5 - 3, 3);
		expect(finalized[0].end.x).toBeCloseTo(-40 - 15 * S3h + 5, 3);
		expect(finalized[0].end.y).toBeCloseTo(80 * S3h - 7.5 - 3, 3);

		assertSegmentsClose(finalized, preview);
	});

	it("two elements, identity transforms, 45° rotation around group center", () => {
		// el1: start(-40,-30), end(-20,-10). localBoundsCenter=(-30,-20)
		// el2: start(20,10), end(40,30). localBoundsCenter=(30,20)
		// Group bounds: min(-40,-30), max(40,30) → group center=(0,0)
		// 45° rotation of el1.start(-40,-30) around (0,0):
		//   x = (-40+30)·√2/2 = -10·0.70711 ≈ -7.0711
		//   y = (-40-30)·√2/2 = -70·0.70711 ≈ -49.4975
		const el1: Path = {
			id: "p1",
			type: "path",
			segments: [
				seg(
					{ x: -40, y: -30 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: -20, y: -10 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const el2: Path = {
			id: "p2",
			type: "path",
			segments: [
				seg({ x: 20, y: 10 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 40, y: 30 }),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const angleDelta = Math.PI / 4;

		const b1 = calculateElementBounds(el1);
		const b2 = calculateElementBounds(el2);
		const cx = (Math.min(b1.minX, b2.minX) + Math.max(b1.maxX, b2.maxX)) / 2;
		const cy = (Math.min(b1.minY, b2.minY) + Math.max(b1.maxY, b2.maxY)) / 2;
		expect(cx).toBeCloseTo(0, 10);
		expect(cy).toBeCloseTo(0, 10);

		const preview1 = computePreview(getWorldSegments(el1), angleDelta, cx, cy);
		const preview2 = computePreview(getWorldSegments(el2), angleDelta, cx, cy);

		const cos = Math.cos(angleDelta);
		const sin = Math.sin(angleDelta);

		// The same world turn rotateElements folds into each transform.
		function applyMultiRotation(el: Path): Path {
			return {
				...el,
				transform: applyWorldAffineToTransform(
					getTransform(el),
					null,
					{ m00: cos, m01: -sin, m10: sin, m11: cos },
					cx - (cos * cx - sin * cy),
					cy - (sin * cx + cos * cy),
				),
			};
		}

		const finalized1 = getWorldSegments(applyMultiRotation(el1));
		const finalized2 = getWorldSegments(applyMultiRotation(el2));

		// Absolute value check for el1.start
		const S = Math.SQRT2 / 2;
		expect(finalized1[0].start!.x).toBeCloseTo(-10 * S, 4);
		expect(finalized1[0].start!.y).toBeCloseTo(-70 * S, 4);
		// el1.end(-20,-10): x = (-20+10)·S = -10·S, y = (-20-10)·S = -30·S
		expect(finalized1[0].end.x).toBeCloseTo(-10 * S, 4);
		expect(finalized1[0].end.y).toBeCloseTo(-30 * S, 4);
		// el2.start(20,10): x = (20-10)·S = 10·S, y = (20+10)·S = 30·S
		expect(finalized2[0].start!.x).toBeCloseTo(10 * S, 4);
		expect(finalized2[0].start!.y).toBeCloseTo(30 * S, 4);
		// el2.end(40,30): x = (40-30)·S = 10·S, y = (40+30)·S = 70·S
		expect(finalized2[0].end.x).toBeCloseTo(10 * S, 4);
		expect(finalized2[0].end.y).toBeCloseTo(70 * S, 4);

		assertSegmentsClose(finalized1, preview1);
		assertSegmentsClose(finalized2, preview2);
	});

	it("two elements with offsets, 30° rotation around group center", () => {
		const el1: Path = {
			id: "p1",
			type: "path",
			segments: [
				seg(
					{ x: -40, y: -30 },
					{ x: 3, y: 2 },
					{ x: -3, y: -2 },
					{ x: -20, y: -10 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: { x: -50, y: 20, rotation: Math.PI / 8, scaleX: 1, scaleY: 1 },
		};
		const el2: Path = {
			id: "p2",
			type: "path",
			segments: [
				seg(
					{ x: 20, y: 10 },
					{ x: -2, y: 4 },
					{ x: 2, y: -4 },
					{ x: 40, y: 30 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: {
				x: 30,
				y: -15,
				rotation: -Math.PI / 4,
				scaleX: 1.5,
				scaleY: 0.8,
			},
		};

		const angleDelta = Math.PI / 6;

		const b1 = calculateElementBounds(el1);
		const b2 = calculateElementBounds(el2);
		const cx = (Math.min(b1.minX, b2.minX) + Math.max(b1.maxX, b2.maxX)) / 2;
		const cy = (Math.min(b1.minY, b2.minY) + Math.max(b1.maxY, b2.maxY)) / 2;

		const preview1 = computePreview(getWorldSegments(el1), angleDelta, cx, cy);
		const preview2 = computePreview(getWorldSegments(el2), angleDelta, cx, cy);

		const cos = Math.cos(angleDelta);
		const sin = Math.sin(angleDelta);

		// The same world turn rotateElements folds into each transform.
		function applyMultiRotation(el: Path): Path {
			return {
				...el,
				transform: applyWorldAffineToTransform(
					getTransform(el),
					null,
					{ m00: cos, m01: -sin, m10: sin, m11: cos },
					cx - (cos * cx - sin * cy),
					cy - (sin * cx + cos * cy),
				),
			};
		}

		const finalized1 = getWorldSegments(applyMultiRotation(el1));
		const finalized2 = getWorldSegments(applyMultiRotation(el2));

		// Absolute: verify finalized values are not all-zero or identity
		// (guards against getWorldSegments silently returning raw coords)
		const el1OrigWorld = getWorldSegments(el1);
		expect(finalized1[0].start!.x).not.toBeCloseTo(el1OrigWorld[0].start!.x, 2);
		expect(finalized2[0].start!.x).not.toBeCloseTo(
			getWorldSegments(el2)[0].start!.x,
			2,
		);

		assertSegmentsClose(finalized1, preview1);
		assertSegmentsClose(finalized2, preview2);
	});
});

describe("SelectTool rotation integration", () => {
	it("rotation drag: pathSegments preview matches getWorldSegments after commit", () => {
		const elementId = "path-1";
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: [elementId],
		};

		const element: Path = {
			id: elementId,
			type: "path",
			segments: [
				seg(
					{ x: -50, y: -50 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 50, y: 50 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const bounds = calculateElementBounds(element);

		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => [elementId],
			findElementAtPoint: () => element,
			getElement: () => element,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getElementWorldSegments: () => getWorldSegments(element),
			getAncestorTransform: () => null,
		});

		const tool = new SelectTool(context);
		tool.refreshUI();

		// Rotation handle is at (midX, maxY + 24/zoom).
		// bounds center = (0, 0), maxY = 50, so handle at world (0, 74).
		// screen coords: (400, 300 - 74) = (400, 226)
		const handleScreenX = 400;
		const handleScreenY = 226;

		tool.onPointerDown(
			ev(handleScreenX, handleScreenY),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		// Move to create rotation. The rotation center is (0, 0).
		// Start angle = atan2(74, 0) = π/2
		// Move to world(-74, 0) → screen(400-74, 300) = (326, 300)
		// Current angle = atan2(0, -74) = π
		// angleDelta = π - π/2 = π/2 (90°)
		tool.onPointerMove(
			ev(326, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		// Capture preview pathSegments from the last uiUpdateSelectionUI call
		const uiCalls = context.uiUpdateSelectionUI.mock.calls;
		expect(uiCalls.length).toBeGreaterThan(0);
		const lastUI = uiCalls.at(-1)![0] as SelectionUIData;
		expect("pathSegments" in lastUI).toBe(true);
		const previewSegments = lastUI.pathSegments;
		expect(previewSegments).toBeDefined();
		expect(previewSegments!.length).toBe(1);

		// Now release → finalizeRotateDrag should call elementRotate
		tool.onPointerUp(
			ev(326, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsRotate).toHaveBeenCalledTimes(1);
		const [rotIds, angleDeg] = context.elementsRotate.mock.calls[0];
		expect(rotIds).toEqual([elementId]);
		// angleDelta should be ≈ 90°
		expect(angleDeg).toBeCloseTo(90, 1);

		// Apply the committed rotation to the element
		const angleRad = (angleDeg * Math.PI) / 180;
		const t = getTransform(element);
		const updatedElement: Path = {
			...element,
			transform: { ...t, rotation: t.rotation + angleRad },
		};

		const finalizedSegs = getWorldSegments(updatedElement);

		// Absolute value check: 90° rotation of (-50,-50) around (0,0)
		// cos(π/2)=0, sin(π/2)=1
		// x = -50·0 - (-50)·1 = 50,  y = -50·1 + (-50)·0 = -50
		expect(finalizedSegs[0].start!.x).toBeCloseTo(50, 3);
		expect(finalizedSegs[0].start!.y).toBeCloseTo(-50, 3);
		// end(50,50) → x = 50·0 - 50·1 = -50,  y = 50·1 + 50·0 = 50
		expect(finalizedSegs[0].end.x).toBeCloseTo(-50, 3);
		expect(finalizedSegs[0].end.y).toBeCloseTo(50, 3);

		// Preview from handleRotateDrag should also match these absolute values
		expect(previewSegments![0][0].start!.x).toBeCloseTo(50, 3);
		expect(previewSegments![0][0].start!.y).toBeCloseTo(-50, 3);
		expect(previewSegments![0][0].end.x).toBeCloseTo(-50, 3);
		expect(previewSegments![0][0].end.y).toBeCloseTo(50, 3);

		// And preview ≈ finalized
		assertSegmentsClose(finalizedSegs, previewSegments![0]);
	});

	it("shows the corner rotation arc only while hovering a corner rotation zone", () => {
		const elementId = "path-1";
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: [elementId],
		};
		const element: Path = {
			id: elementId,
			type: "path",
			segments: [
				seg(
					{ x: -50, y: -50 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 50, y: 50 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const bounds = calculateElementBounds(element);
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => [elementId],
			findElementAtPoint: () => element,
			getElement: () => element,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getElementWorldSegments: () => getWorldSegments(element),
			getAncestorTransform: () => null,
		});

		const tool = new SelectTool(context);
		tool.refreshUI();
		context.uiUpdateSelectionUI.mockClear();

		// Hover outside ne corner (world (50, 50) -> screen (450, 250)): +10px out = (460, 240).
		tool.onPointerMove(
			ev(460, 240),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		expect(context.uiUpdateSelectionUI).toHaveBeenLastCalledWith(
			expect.objectContaining({
				hoveredRotateCorner: { index: 1, radius: 14 },
			}),
		);

		// Hover the top rotation handle (screen 400, 226) -> arc clears.
		tool.onPointerMove(
			ev(400, 226),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		expect(context.uiUpdateSelectionUI).toHaveBeenLastCalledWith(
			expect.objectContaining({
				hoveredRotateCorner: undefined,
			}),
		);

		// Hover ne corner again, then press to start rotation -> arc clears on drag start.
		tool.onPointerMove(
			ev(460, 240),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		context.uiUpdateSelectionUI.mockClear();
		tool.onPointerDown(
			ev(460, 240),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		expect(context.uiUpdateSelectionUI).toHaveBeenLastCalledWith(
			expect.objectContaining({
				hoveredRotateCorner: undefined,
			}),
		);
	});
});

describe("SelectTool selection outline", () => {
	it("shows the clip path outline (not the clipped children) while dragging a clip group", () => {
		const clipPath: Path = {
			id: "clip-path",
			type: "path",
			segments: [
				seg(
					{ x: -50, y: -50 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 50, y: 50 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const content: Path = {
			id: "content",
			type: "path",
			segments: [
				seg(
					{ x: -10, y: -10 },
					{ x: 0, y: 0 },
					{ x: 0, y: 0 },
					{ x: 10, y: 10 },
				),
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const clipGroup: Group = {
			id: "clip-group",
			type: "group",
			childIds: ["clip-path", "content"],
			clipPathId: "clip-path",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const objects: Record<string, AnyArtObject> = {
			"clip-group": clipGroup,
			"clip-path": clipPath,
			content,
		};
		const layer: Layer = {
			type: "layer",
			id: "layer-1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			blendMode: "normal",
			elementIds: ["clip-group"],
		};
		const bounds = brandWorldBBox({
			minX: -50,
			minY: -50,
			maxX: 50,
			maxY: 50,
			width: 100,
			height: 100,
		});

		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => ["clip-group"],
			findElementAtPoint: () => clipGroup,
			getElement: (id) => objects[id] ?? null,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getElementWorldSegments: (id) =>
				id === "clip-path" ? getWorldSegments(clipPath) : null,
			getAncestorTransform: () => null,
			snapElements: (
				_ids,
				_originalBounds,
				proposedDeltaX,
				proposedDeltaY,
			) => ({
				deltaX: proposedDeltaX,
				deltaY: proposedDeltaY,
				snapLines: [],
			}),
		});

		const tool = new SelectTool(context);
		tool.refreshUI();

		// Start a move drag on the already-selected clip group.
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(430, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const uiCalls = context.uiUpdateSelectionUI.mock.calls;
		expect(uiCalls.length).toBeGreaterThan(0);
		const lastUI = uiCalls.at(-1)![0] as SelectionUIData;
		const outlines = lastUI.pathSegments;
		expect(outlines).toBeDefined();
		// Only the clip path shape is outlined — the clipped children are not.
		expect(outlines!.length).toBe(1);
		expect(outlines![0][0].start!.x).toBeCloseTo(-50, 3);
		expect(outlines![0][0].start!.y).toBeCloseTo(-50, 3);
		expect(outlines![0][0].end.x).toBeCloseTo(50, 3);
		expect(outlines![0][0].end.y).toBeCloseTo(50, 3);
	});
});

describe("SelectTool onDoubleClick (editing scope)", () => {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["path-1"],
	};

	function makePath(id: string): Path {
		return {
			id,
			type: "path",
			segments: [],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
	}

	function doubleClick(tool: SelectTool) {
		tool.onDoubleClick(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
	}

	it("should enter an editing scope when double-clicking a single path", () => {
		const element = makePath("path-1");
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			findElementAtPoint: () => element,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.enterEditingScope.mock.calls[0][0]).toBe("path-1");
	});

	it.each([
		{ hasTool: true, scopes: 0 },
		{ hasTool: false, scopes: 1 },
	])("should open the tool of a double-clicked custom element, or its scope when it has none ($hasTool)", ({
		hasTool,
		scopes,
	}) => {
		const element = createCustomElement({
			customType: "example/chart",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			data: {},
		});
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			findElementAtPoint: () => element,
			openCustomElementTool: vi.fn(() => hasTool),
		});

		doubleClick(new SelectTool(context));

		expect(context.openCustomElementTool.mock.calls[0][0]).toBe(element);
		expect(context.enterEditingScope).toHaveBeenCalledTimes(scopes);
	});

	it("should open the text editor instead of a scope when double-clicking a text element", () => {
		const style = createDefaultTextStyle();
		const element: TextElement = {
			id: "text-1",
			type: "text",
			x: 0,
			y: 0,
			content: {
				paragraphs: [
					{
						runs: [{ text: "hello", style: { ...style } }],
						alignment: "left",
						lineHeight: 1.2,
						indent: 0,
						spacing: { before: 0, after: 0 },
					},
				],
			},
			defaultStyle: { ...style },
			layout: {
				writingMode: "horizontal-tb",
				boxWidth: "auto",
				boxHeight: "auto",
				overflow: "visible",
				wordWrap: false,
			},
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			findElementAtPoint: () => element,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.textEdit).toHaveBeenCalledTimes(1);
		expect(context.enterEditingScope).not.toHaveBeenCalled();
	});

	it("should nest into an editable single child inside a container scope", () => {
		const child = makePath("child-path");
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getEditingScopeId: () => "group-1",
			isElementEditable: () => true,
			findElementAtPoint: () => child,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.enterEditingScope.mock.calls[0][0]).toBe("child-path");
	});

	it("should do nothing when double-clicking the scope element itself", () => {
		const element = makePath("path-1");
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getEditingScopeId: () => "path-1",
			isElementEditable: (id: string) => id === "path-1",
			findElementAtPoint: () => element,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.enterEditingScope).not.toHaveBeenCalled();
		expect(context.exitEditingScopeOneLevel).not.toHaveBeenCalled();
	});

	it("should exit one level when double-clicking outside any editable element in a scope", () => {
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getEditingScopeId: () => "path-1",
			findElementAtPoint: () => null,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.exitEditingScopeOneLevel).toHaveBeenCalledTimes(1);
		expect(context.enterEditingScope).not.toHaveBeenCalled();
	});

	it("should enter a repeat on the copy that was double-clicked", () => {
		const repeat = {
			...makePath("repeat-1"),
			type: "repeat",
		} as unknown as AnyArtObject;
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			findElementAtPoint: () => repeat,
			findRepeatInstanceAtPoint: () => 2,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.enterEditingScope.mock.calls[0]).toEqual(["repeat-1", 2]);
	});

	it("should move editing onto another copy when double-clicking it inside a repeat", () => {
		const context = createMockToolContext({
			getCurrentLayer: () => layer,
			getEditingScopeId: () => "repeat-1",
			findElementAtPoint: () => null,
			findRepeatInstanceAtPoint: () => 3,
		});
		const tool = new SelectTool(context);

		doubleClick(tool);

		expect(context.enterEditingScope.mock.calls[0]).toEqual(["repeat-1", 3]);
		expect(context.exitEditingScopeOneLevel).not.toHaveBeenCalled();
	});
});

describe("SelectTool hover outline", () => {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["el-1"],
	};
	const hovered: AnyArtObject = {
		id: "el-1",
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};

	function contextWith(selectedIds: string[]) {
		return createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => selectedIds,
			findElementAtPoint: () => hovered,
		});
	}

	it("should outline the unselected element a click would select", () => {
		const context = contextWith([]);
		const tool = new SelectTool(context);

		tool.onPointerMove(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBe("el-1");
	});

	it("should not outline an element that is already selected", () => {
		const context = contextWith(["el-1"]);
		const tool = new SelectTool(context);

		tool.onPointerMove(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBeNull();
	});

	it("should drop the outline when the pointer leaves the canvas", () => {
		const context = contextWith([]);
		const tool = new SelectTool(context);

		tool.onPointerMove(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerLeave();

		expect(context.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBeNull();
	});

	it("should drop the outline when the element is pressed", () => {
		const context = contextWith([]);
		const tool = new SelectTool(context);

		tool.onPointerMove(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBeNull();
	});
});

describe("SelectTool long press candidates", () => {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["front", "back"],
	};
	const element = (id: string): AnyArtObject => ({
		id,
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	});
	const front = element("front");
	const back = element("back");

	let context: ReturnType<typeof createMockToolContext>;
	let tool: SelectTool;

	beforeEach(() => {
		vi.useFakeTimers();
		context = createMockToolContext({
			getCurrentLayer: () => layer,
			findElementAtPoint: () => front,
			findSelectableElementsAtPoint: vi.fn(() => [
				{ element: front, depth: 0 },
				{ element: back, depth: 1 },
			]),
		});
		tool = new SelectTool(context);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("should list the elements under a press that stays put", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);

		expect(context.uiSetToolSession.mock.calls.at(-1)?.[0]).toEqual({
			type: "element-candidates",
			point: { x: 0, y: 0 },
			candidates: [
				{ elementId: "front", depth: 0 },
				{ elementId: "back", depth: 1 },
			],
		});
	});

	it("should not move the selection while the press slides onto the list", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);
		tool.onPointerMove(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.elementsMove).not.toHaveBeenCalled();
		expect(context.elementSelectInScope).not.toHaveBeenCalled();
	});

	it("should stay a drag when the press moves before the delay", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(420, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);

		expect(context.findSelectableElementsAtPoint).not.toHaveBeenCalled();
	});

	it("should list nothing when no element is under the press", () => {
		context.findSelectableElementsAtPoint.mockReturnValue([]);

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);

		expect(
			context.uiSetToolSession.mock.calls.some((call) => call[0] !== null),
		).toBe(false);
	});

	it("should select the chosen candidate and close the list", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);
		tool.onPointerUp(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		tool.pickCandidate("back");

		expect(context.elementSelectInScope.mock.calls[0][0]).toBe("back");
		expect(context.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
	});

	it("should not list anything for a press that adds with Shift", () => {
		tool.onPointerDown(
			ev(400, 300, { shiftKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);

		expect(context.findSelectableElementsAtPoint).not.toHaveBeenCalled();
	});

	it("should close the list on Escape", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		vi.advanceTimersByTime(LONG_PRESS_MS);
		tool.onPointerUp(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const handled = tool.onKeyDown(
			new KeyboardEvent("keydown", { code: "Escape" }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(handled).toBe(true);
		expect(context.uiSetToolSession.mock.calls.at(-1)?.[0]).toBeNull();
	});

	it("should drop a pending long press on cancel", () => {
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onCancel();
		vi.advanceTimersByTime(LONG_PRESS_MS);

		expect(context.findSelectableElementsAtPoint).not.toHaveBeenCalled();
	});
});

describe("SelectTool key object selection", () => {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["el-1", "el-2"],
	};
	const clicked: AnyArtObject = {
		id: "el-1",
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
	const clickedBounds = brandWorldBBox({
		minX: -50,
		minY: -50,
		maxX: 50,
		maxY: 50,
		width: 100,
		height: 100,
	});

	function contextWith(selectedIds: string[]) {
		return createMockToolContext({
			getCurrentLayer: () => layer,
			getSelectedElementIds: () => selectedIds,
			findElementAtPoint: () => clicked,
			getBounds: () => clickedBounds,
			getWorldGeometryBounds: () => clickedBounds,
		});
	}

	it("makes an already-selected element the key object on a plain click within a multi-selection", () => {
		const context = contextWith(["el-1", "el-2"]);
		const tool = new SelectTool(context);

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.setKeyObject).toHaveBeenCalledWith("el-1");
		// Selection must not collapse to the single clicked element.
		expect(context.elementSelect).not.toHaveBeenCalled();
	});

	it("collapses to a single selection (no key object) with a single element selected", () => {
		const context = contextWith(["el-1"]);
		const tool = new SelectTool(context);

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.setKeyObject).not.toHaveBeenCalled();
		expect(context.elementSelect).toHaveBeenCalledWith("el-1", clickedBounds);
	});

	it("does not set a key object when a modifier key is held", () => {
		const context = contextWith(["el-1", "el-2"]);
		const tool = new SelectTool(context);

		tool.onPointerDown(
			ev(400, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp(
			ev(400, 300, { altKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(context.setKeyObject).not.toHaveBeenCalled();
		expect(context.elementSelect).toHaveBeenCalledWith("el-1", clickedBounds);
	});
});

describe("SelectTool repeat grid gizmo", () => {
	function imageSource(): ImageObject {
		return {
			id: "src-1",
			type: "image",
			resourceUid: "file-1",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
	}

	function makeRepeatHarness(
		own = createIdentityTransform(),
		ancestor: ElementTransform | null = null,
	) {
		const source = imageSource();
		// A 2x2 fill region so bounds are (-50,-170)..(170,50).
		const repeat: AnyArtObject = {
			...createRepeatObject([source.id]),
			transform: own,
			grid: { width: 120, height: 120, spacingX: 120, spacingY: 120 },
		};
		const objects: Record<string, AnyArtObject> = {
			[repeat.id]: repeat,
			[source.id]: source,
		};
		const bounds = calculateElementBounds(
			repeat,
			new Map(Object.entries(objects)),
		);
		const context = createMockToolContext({
			getSelectedElementIds: () => [repeat.id],
			getElement: (id) => objects[id] ?? null,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getLocalBounds: () =>
				calculateLocalElementBounds(repeat, new Map(Object.entries(objects))),
			getAncestorTransform: (id) => (id === repeat.id ? ancestor : null),
			getObjects: () => objects,
		});
		const tool = new SelectTool(context);
		tool.refreshUI();
		return { tool, context, repeat };
	}

	/** Grabs the handle `hitId` at its center and drags it by a world offset. */
	function dragGridHandle(
		{ tool, context }: ReturnType<typeof makeRepeatHarness>,
		hitId: string,
		offset: { x: number; y: number },
	) {
		const overlay = context.uiSetOverlay.mock.calls
			.filter(([key]) => key === OVERLAY_KEYS.repeatHandles)
			.at(-1)?.[1];
		const handle = overlay?.primitives.find((p) => p.hitId === hitId);
		if (handle?.kind !== "rect" && handle?.kind !== "circle") {
			throw new Error(`no handle ${hitId}`);
		}
		const start = [400 + handle.cx, 300 - handle.cy] as const;
		tool.onPointerDown(
			ev(...start),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(start[0] + offset.x, start[1] - offset.y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		return context.mockCommands.updateRepeatGrid.mock.calls.at(-1)?.[1];
	}

	describe.each(MIRRORED_PLACEMENTS)("on $placement", ({ own, ancestor }) => {
		const world = placeElement(ancestor, { transform: own } as AnyArtObject);
		const origin = applyTransformToPoint(0, 0, world);
		/** A world offset along the repeat's own axes. */
		const along = (x: number, y: number) => {
			const p = applyTransformToPoint(x, y, world);
			return { x: p.x - origin.x, y: p.y - origin.y };
		};

		it("should grow the fill region by pulling its handle outward", () => {
			const harness = makeRepeatHarness(own, ancestor);
			const grid = dragGridHandle(harness, "grid-region", along(30, -20));
			expect(grid.width).toBeCloseTo(150);
			expect(grid.height).toBeCloseTo(140);
		});

		it("should widen the gaps by pulling their handles toward the copies", () => {
			const columns = dragGridHandle(
				makeRepeatHarness(own, ancestor),
				"grid-spacing-x",
				along(30, 0),
			);
			const rows = dragGridHandle(
				makeRepeatHarness(own, ancestor),
				"grid-spacing-y",
				along(0, -30),
			);
			expect(columns.spacingX).toBeCloseTo(150);
			expect(rows.spacingY).toBeCloseTo(150);
		});

		it("should put the region handle outside the corner the copies fill toward", () => {
			const { context } = makeRepeatHarness(own, ancestor);
			const overlay = context.uiSetOverlay.mock.calls
				.filter(([key]) => key === OVERLAY_KEYS.repeatHandles)
				.at(-1)?.[1];
			const handle = overlay?.primitives.find((p) => p.hitId === "grid-region");
			if (handle?.kind !== "rect") throw new Error("no region handle");
			// The region spans (-50,-70)..(70,50) in the repeat's own space.
			const local = inverseTransformPoint(handle.cx, handle.cy, world);
			expect(local.x).toBeCloseTo(92);
			expect(local.y).toBeCloseTo(-92);
		});
	});

	it("should set the fill region when dragging the region-resize handle", () => {
		const { tool, context, repeat } = makeRepeatHarness();

		// Grid bounds == the fill region (-50,-70)..(70,50). The region handle sits
		// ~22px past the bottom-right corner (70,-70) → world (92,-92) = screen
		// (492,392). The drag is delta-based: moving +40,+40 in world (to screen
		// 532,432) grows width/height from 120 to 160.
		tool.onPointerDown(
			ev(492, 392),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(532, 432),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const call = context.mockCommands.updateRepeatGrid.mock.calls.at(-1);
		expect(call?.[0]).toBe(repeat.id);
		expect(call?.[1]).toEqual({ width: 160, height: 160 });
	});

	it("should change column spacing when dragging the spacing-x handle", () => {
		const { tool, context, repeat } = makeRepeatHarness();

		// Grid bounds == the fill region (-50,-70)..(70,50), width 120. The column
		// spacing handle sits ON the top edge a quarter-span in from the left
		// corner: world (-20,50) = screen (380,250). Dragging +40 right widens the
		// column gap: 120 → 160.
		tool.onPointerDown(
			ev(380, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(420, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const call = context.mockCommands.updateRepeatGrid.mock.calls.at(-1);
		expect(call?.[0]).toBe(repeat.id);
		expect(call?.[1]).toEqual({ spacingX: 160 });
	});
});

describe("SelectTool repeat grid gizmo", () => {
	it("should widen the column gap by the drag measured in the repeat's own scale", () => {
		const source: ImageObject = {
			id: "src-1",
			type: "image",
			resourceUid: "file-1",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const repeat: AnyArtObject = {
			...createRepeatObject([source.id]),
			transform: { ...createIdentityTransform(), scaleX: 2 },
		};
		const objects: Record<string, AnyArtObject> = {
			[repeat.id]: repeat,
			[source.id]: source,
		};
		const bounds = brandWorldBBox({
			minX: -100,
			minY: -100,
			maxX: 100,
			maxY: 100,
			width: 200,
			height: 200,
		});
		const context = createMockToolContext({
			getSelectedElementIds: () => [repeat.id],
			getElement: (id) => objects[id] ?? null,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			// What the repeat's scale maps onto the world bounds above.
			getLocalBounds: () =>
				brandLocalBBox({ ...bounds, minX: -50, maxX: 50, width: 100 }),
			getObjects: () => objects,
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// The column-gap handle sits a quarter along the top edge: world
		// (-50,100) = screen (350,200). Drag it 40 world units right.
		tool.onPointerDown(
			ev(350, 200),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(390, 200),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const call = context.mockCommands.updateRepeatGrid.mock.calls.at(-1);
		expect(call?.[1].spacingX).toBeCloseTo(120 + 20, 4);
	});
});

describe("SelectTool repeat radial gizmo", () => {
	function imageSource(): ImageObject {
		return {
			id: "src-1",
			type: "image",
			resourceUid: "file-1",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
	}

	it("should set radius and start angle when dragging the radius handle", () => {
		const source = imageSource();
		const repeat: AnyArtObject = {
			...createRepeatObject([source.id]),
			mode: "radial",
			radial: {
				count: 6,
				radius: 160,
				startAngle: 0,
				sweep: Math.PI * 2,
				rotateInstances: true,
			},
		};
		const objects: Record<string, AnyArtObject> = {
			[repeat.id]: repeat,
			[source.id]: source,
		};
		const bounds = calculateElementBounds(
			repeat,
			new Map(Object.entries(objects)),
		);
		const context = createMockToolContext({
			getSelectedElementIds: () => [repeat.id],
			getElement: (id) => objects[id] ?? null,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getObjects: () => objects,
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// Source center (0,0); the first-copy (radius) handle sits one radius up at
		// world (0,-160) = screen (400,460). Dragging to world (0,-200) = screen
		// (400,500) sets radius 200, start angle 0.
		tool.onPointerDown(
			ev(400, 460),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(400, 500),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const call = context.mockCommands.updateRepeatRadial.mock.calls.at(-1);
		expect(call?.[0]).toBe(repeat.id);
		expect(call?.[1].radius).toBeCloseTo(200, 4);
		expect(call?.[1].startAngle).toBeCloseTo(0, 4);
	});

	it("should place the radius handle where a moved parent group draws the repeat", () => {
		const source = imageSource();
		const repeat: AnyArtObject = {
			...createRepeatObject([source.id]),
			mode: "radial",
			radial: {
				count: 6,
				radius: 160,
				startAngle: 0,
				sweep: Math.PI * 2,
				rotateInstances: true,
			},
		};
		const objects: Record<string, AnyArtObject> = {
			[repeat.id]: repeat,
			[source.id]: source,
		};
		const parentT = { ...createIdentityTransform(), x: 300 };
		const bounds = calculateElementBounds(
			{ ...repeat, transform: parentT },
			new Map(Object.entries(objects)),
		);
		const context = createMockToolContext({
			getSelectedElementIds: () => [repeat.id],
			getElement: (id) => objects[id] ?? null,
			getBounds: () => bounds,
			getWorldGeometryBounds: () => bounds,
			getObjects: () => objects,
			getAncestorTransform: (id) => (id === repeat.id ? parentT : null),
		});
		const tool = new SelectTool(context);
		tool.refreshUI();

		// The parent shifts the source center to world (300,0), so the radius
		// handle sits at world (300,-160) = screen (700,460).
		tool.onPointerDown(
			ev(700, 460),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(700, 500),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const call = context.mockCommands.updateRepeatRadial.mock.calls.at(-1);
		expect(call?.[1].radius).toBeCloseTo(200, 4);
		expect(call?.[1].startAngle).toBeCloseTo(0, 4);
	});
});

describe("SelectTool guides", () => {
	it("does not select a filled guide when clicking inside it", () => {
		const { context, tool } = setupGuideScene([filledSquare("guide")]);

		drag(tool, [400, 300], [400, 300]);

		expect(context.elementSelect).not.toHaveBeenCalled();
	});

	it("selects a filled guide when clicking on its outline", () => {
		const { context, tool } = setupGuideScene([filledSquare("guide")]);

		drag(tool, [450, 300], [450, 300]);

		expect(context.elementSelect.mock.calls[0][0]).toBe("guide");
	});

	it("selects a guide image only on its rectangle", () => {
		const image: ImageObject = {
			id: "guide",
			type: "image",
			resourceUid: "file-1",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
			isGuide: true,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const { context, tool } = setupGuideScene([image]);

		drag(tool, [400, 300], [400, 300]);
		expect(context.elementSelect).not.toHaveBeenCalled();

		drag(tool, [400, 250], [400, 250]);
		expect(context.elementSelect.mock.calls[0][0]).toBe("guide");
	});

	it("selects a guide group only on the outline of an element inside it", () => {
		const group: Group = {
			id: "guide-group",
			type: "group",
			childIds: ["square"],
			isGuide: true,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const square = { ...filledSquare("square"), isGuide: undefined };
		const { context, tool } = setupGuideScene([group], [square]);

		drag(tool, [400, 300], [400, 300]);
		expect(context.elementSelect).not.toHaveBeenCalled();

		drag(tool, [350, 300], [350, 300]);
		expect(context.elementSelect.mock.calls[0][0]).toBe("guide-group");
	});

	it("selects a guide compound path only on the outline of its boolean result", () => {
		const compound: CompoundPath = {
			id: "guide",
			type: "compound-path",
			sources: [
				{ id: "outer", op: "union" },
				{ id: "inner", op: "union" },
			],
			filters: fillFilters(),
			isGuide: true,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const outer = { ...filledSquare("outer"), isGuide: undefined };
		const inner = { ...filledSquare("inner", 20), isGuide: undefined };
		const { context, tool } = setupGuideScene([compound], [outer, inner]);

		drag(tool, [400, 300], [400, 300]);
		drag(tool, [420, 300], [420, 300]);
		expect(context.elementSelect).not.toHaveBeenCalled();

		drag(tool, [450, 300], [450, 300]);

		expect(context.elementSelect.mock.calls[0][0]).toBe("guide");
	});

	it("does not select a filled guide with a marquee drawn inside it", () => {
		const { context, tool } = setupGuideScene([filledSquare("guide")]);

		drag(tool, [380, 280], [420, 320]);

		expect(context.elementSelect).not.toHaveBeenCalled();
		expect(context.selectionSelectMultiple).not.toHaveBeenCalled();
	});

	it("selects a filled guide with a marquee crossing its outline", () => {
		const { context, tool } = setupGuideScene([filledSquare("guide")]);

		drag(tool, [420, 280], [470, 320]);

		expect(context.selectionSelectMultiple.mock.calls[0][0]).toEqual(["guide"]);
	});

	describe("while guides are locked", () => {
		it("does not select a guide when clicking on its outline", () => {
			const { context, tool, index } = setupGuideScene([filledSquare("guide")]);
			index.setGuidesLocked(true);

			drag(tool, [450, 300], [450, 300]);

			expect(context.elementSelect).not.toHaveBeenCalled();
		});

		it("does not select a guide with a marquee crossing its outline", () => {
			const { context, tool, index } = setupGuideScene([filledSquare("guide")]);
			index.setGuidesLocked(true);

			drag(tool, [420, 280], [470, 320]);

			expect(context.selectionSelectMultiple).not.toHaveBeenCalled();
		});

		it("selects a guide on its outline again once guides are unlocked", () => {
			const { context, tool, index } = setupGuideScene([filledSquare("guide")]);
			index.setGuidesLocked(true);
			index.setGuidesLocked(false);

			drag(tool, [450, 300], [450, 300]);

			expect(context.elementSelect.mock.calls[0][0]).toBe("guide");
		});
	});
});

describe("SelectTool Shift region selection", () => {
	it("should drop already-selected elements and add the others on a Shift marquee", () => {
		const { context, tool, selection } = setupRegionScene("rectangle", [
			"a",
			"b",
		]);

		drag(tool, [300, 200], [500, 400], { shiftKey: true });

		expect(selection()).toEqual(["a", "c"]);
		expect(context.selectionClear).not.toHaveBeenCalled();
	});

	it("should replace the selection on a marquee without Shift", () => {
		const { tool, selection } = setupRegionScene("rectangle", ["a"]);

		drag(tool, [300, 200], [500, 400]);

		expect(selection()).toEqual(["b", "c"]);
	});

	it("should clear the selection when a Shift marquee covers only selected elements", () => {
		const { context, tool, selection } = setupRegionScene(
			"rectangle",
			["b", "c"],
			["b", "c"],
		);

		drag(tool, [300, 200], [500, 400], { shiftKey: true });

		expect(selection()).toEqual([]);
		expect(context.selectionClear).toHaveBeenCalled();
	});

	it("should toggle against the selection from before the drag on a Shift lasso", () => {
		const { tool, selection } = setupRegionScene("lasso", ["a", "b"]);

		lassoDrag(
			tool,
			[
				[300, 200],
				[500, 200],
				[500, 400],
				[300, 400],
				[310, 210],
			],
			{ shiftKey: true },
		);

		expect(selection()).toEqual(["a", "c"]);
	});
});

/**
 * A selected 200×200 path centered on the origin whose resize edges snap to
 * the given world lines: `x` is a vertical line, `y` a horizontal one.
 */
function setupResizeSnap(lines: { x?: number; y?: number }) {
	return setupSelectedElementDrag((_ids, edgeBox) => {
		if (edgeBox.width === 0 && lines.x !== undefined) {
			return {
				deltaX: lines.x - edgeBox.minX,
				deltaY: 0,
				snapLines: [
					{ axis: "vertical", position: lines.x, extentMin: 0, extentMax: 0 },
				],
			};
		}
		if (edgeBox.height === 0 && lines.y !== undefined) {
			return {
				deltaX: 0,
				deltaY: lines.y - edgeBox.minY,
				snapLines: [
					{
						axis: "horizontal",
						position: lines.y,
						extentMin: 0,
						extentMax: 0,
					},
				],
			};
		}
		return { deltaX: 0, deltaY: 0, snapLines: [] };
	});
}

function drag(
	tool: SelectTool,
	from: [number, number],
	to: [number, number],
	modifiers: { shiftKey?: boolean; altKey?: boolean } = {},
) {
	tool.onPointerDown(
		ev(...from, modifiers),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	tool.onPointerMove(
		ev(...to, modifiers),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	tool.onPointerUp(
		ev(...to, modifiers),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

/**
 * A select tool whose marquee and lasso cover the elements `covered`
 * (b and c by default), starting from the selection `selected`. The
 * returned `selection` reads the selection the tool left behind.
 */
function setupRegionScene(
	mode: "lasso" | "rectangle",
	selected: string[],
	covered = ["b", "c"],
) {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: ["a", "b", "c"],
	};
	let current = [...selected];
	const context = createMockToolContext({
		getCurrentLayer: () => layer,
		getSelectedElementIds: () => current,
		selectionSelectMultiple: vi.fn((ids: string[]) => {
			current = [...ids];
		}),
		selectionClear: vi.fn(() => {
			current = [];
		}),
		findElementsInRect: () => covered.map(mockPath),
		getBounds: () =>
			brandWorldBBox({
				minX: -10,
				minY: -10,
				maxX: 10,
				maxY: 10,
				width: 20,
				height: 20,
			}),
		selectGetSelectionMode: () => mode,
	});
	return { context, tool: new SelectTool(context), selection: () => current };
}

/** Press at the first point, move through the rest, release at the last. */
function lassoDrag(
	tool: SelectTool,
	points: Array<[number, number]>,
	modifiers: { shiftKey?: boolean } = {},
) {
	const [first, ...rest] = points;
	tool.onPointerDown(
		ev(...first, modifiers),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	for (const point of rest) {
		tool.onPointerMove(
			ev(...point, modifiers),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
	}
	tool.onPointerUp(
		ev(...(rest.at(-1) ?? first), modifiers),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

/**
 * A select tool over one layer holding `elements`, hit-tested by a real
 * SpatialIndex. `children` are the elements inside them.
 */
function setupGuideScene(
	elements: AnyArtObject[],
	children: AnyArtObject[] = [],
) {
	const layer: Layer = {
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds: elements.map((element) => element.id),
	};
	const objects = Object.fromEntries(
		[...elements, ...children].map((element) => [element.id, element]),
	);
	const index = new SpatialIndex({
		document: {
			id: "doc",
			...flatLayerList([layer]),
			objects,
			viewport: testViewport,
			resources: {},
			artboards: [],
			brushPresets: [],
		},
		editingScopeStack: [],
	} as unknown as RendererState);
	index.rebuildAllIndices();

	const context = createMockToolContext({
		getCurrentLayer: () => layer,
		findElementAtPoint: (x, y, tolerance) =>
			index.findElementAtPoint(layer.id, x, y, tolerance),
		findElementsInRect: (minX, minY, maxX, maxY) =>
			index.findElementsInRect(layer.id, minX, minY, maxX, maxY),
		getWorldGeometryBounds: (id) => index.getWorldGeometryBounds(id),
		selectGetSelectionMode: () => "rectangle",
	});
	return { context, index, tool: new SelectTool(context) };
}

/** A filled guide square centered on the origin, 100×100 by default. */
function filledSquare(id: string, halfSize = 50): Path {
	const corners = [
		{ x: halfSize, y: -halfSize },
		{ x: halfSize, y: halfSize },
		{ x: -halfSize, y: halfSize },
		{ x: -halfSize, y: -halfSize },
	];
	return {
		id,
		type: "path",
		segments: corners.map((corner, i) =>
			seg(
				i === 0 ? { x: -halfSize, y: -halfSize } : undefined,
				{ x: 0, y: 0 },
				{ x: 0, y: 0 },
				corner,
			),
		),
		filters: fillFilters(),
		isGuide: true,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

function fillFilters(): FilterEntry[] {
	return [
		{
			uid: "fill-1",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: {} },
		} as unknown as FilterEntry,
	];
}

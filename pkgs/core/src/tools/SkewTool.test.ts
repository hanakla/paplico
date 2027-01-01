import { describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../document/factory";
import { OVERLAY_KEYS } from "../renderer/ui/overlayKeys";
import type { AnyArtObject } from "../schema";
import { MIRRORED_PLACEMENTS } from "../testUtils/mirroredPlacements";
import { mockGroup } from "../testUtils/mockElements";
import {
	createMockToolContext,
	type MockToolContext,
} from "../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../testUtils/pointerEvent";
import { rectPath } from "../testUtils/svgFixtures";
import {
	brandWorldBBox,
	type WorldBBox,
} from "../utils/geometry/primitives/box";
import {
	applyTransformToPoint,
	inverseTransformPoint,
	placeElement,
} from "../utils/geometry/space/coordinates";
import { frameWorldBounds } from "../utils/geometry/space/selectionFrame";
import { SkewTool } from "./SkewTool";

const ELEMENT_ID = "el-1";

// Two 40×40 rects stacked on the y axis: together they span y ∈ [-50, 50].
const UPPER_ID = "upper";
const LOWER_ID = "lower";
const GROUP_ID = "group";
const CENTERS: Record<string, { x: number; y: number }> = {
	[UPPER_ID]: { x: 0, y: 30 },
	[LOWER_ID]: { x: 0, y: -30 },
};

// A 100×100 element centred on the world origin: screen(400,300) → world(0,0)
// is inside it, screen(700,300) → world(300,0) is outside.
const BOUNDS: WorldBBox = {
	minX: -50,
	minY: -50,
	maxX: 50,
	maxY: 50,
	width: 100,
	height: 100,
} as WorldBBox;

describe("SkewTool", () => {
	it("should stay active with no selection so an object can be picked", () => {
		const ctx = makeContext({
			getSelectedElementIds: vi.fn(() => []),
			findElementAtPoint: vi.fn(
				() => ({ id: ELEMENT_ID }) as unknown as AnyArtObject,
			),
		});
		const tool = new SkewTool(ctx, { pivot: "each" });
		expect(ctx.complete).not.toHaveBeenCalled();

		// Clicking an object selects it even though nothing was selected on entry.
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		expect(ctx.elementSelect).toHaveBeenCalled();
	});

	it("should shear along skewX when dragging horizontally on the element", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		// pointer down inside the selection, drag right across half the height
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		// dx = 50 world px over half-height (50) → atan(1) = π/4
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(transform.skewY).toBeCloseTo(0, 5);
	});

	it("should shear along skewY when dragging vertically on the element", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// screen y up → world +y; drag up across half the width, so the left edge rises
		tool.onPointerMove(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.skewY).toBeCloseTo(-Math.PI / 4, 2);
		expect(transform.skewX).toBeCloseTo(0, 5);
	});

	it("should lock the shear to the dominant axis when Shift is held", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// Diagonal drag, horizontal-dominant (dx = 50, dy = -40 world px) with Shift
		tool.onPointerMove(
			ev(450, 340, { shiftKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		// Horizontal drag dominates → skewX only, skewY locked to 0
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(transform.skewY).toBeCloseTo(0, 5);
	});

	it("should redraw the selection outline after the skew preview changes", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp();

		// The outline is redrawn after the last preview, so the released skew
		// stays outlined while the tool is still active.
		const lastPreview = ctx.previewDeformation.mock.invocationCallOrder.at(-1);
		const lastRedraw = ctx.uiRefreshSelectionUI.mock.invocationCallOrder.at(-1);
		expect(lastPreview).toBeDefined();
		expect(lastRedraw).toBeGreaterThan(lastPreview ?? Infinity);
		expect(ctx.uiRefreshSelectionUI.mock.calls.at(-1)?.[0]).toBe(false);
		expect(ctx.applyDeformation).not.toHaveBeenCalled();
	});

	it("should not wipe an in-progress skew when refreshUI fires mid-drag", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(425, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// An engine refresh (render / zoom / text re-layout) fires mid-drag.
		tool.refreshUI();
		// The drag must continue: this move should still update the skew.
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		// dx = 50 world px over half-height (50) → atan(1) = π/4 (not the earlier 25px)
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
	});

	it("should commit the skew via applyDeformation on Enter", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onKeyDown(new KeyboardEvent("keydown", { code: "Enter" }));

		expect(ctx.applyDeformation).toHaveBeenCalled();
		const updates = ctx.applyDeformation.mock.calls.at(-1)?.[0] as PreviewArgs;
		expect(updates[0].updates.transform?.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(ctx.complete).toHaveBeenCalled();
	});

	it("should not skew when the drag begins outside the selection", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		// world(300,0) is outside the 100×100 box
		tool.onPointerDown(
			ev(700, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(750, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(ctx.previewDeformation).not.toHaveBeenCalled();
	});

	it("should select an unselected element on click", () => {
		const ctx = makeContext({
			findElementAtPoint: vi.fn(
				() => ({ id: "el-2" }) as unknown as AnyArtObject,
			),
		});
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(ctx.elementSelect).toHaveBeenCalled();
		expect(ctx.elementSelect.mock.calls.at(-1)?.[0]).toBe("el-2");
	});

	it("should begin a skew drag on the same gesture after selecting", () => {
		const ctx = makeContext({
			findElementAtPoint: vi.fn(
				() => ({ id: "el-2" }) as unknown as AnyArtObject,
			),
		});
		const tool = new SkewTool(ctx, { pivot: "each" });

		// Down selects the hit element; the continuing move should skew it.
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		expect(ctx.elementSelect).toHaveBeenCalled();
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
	});

	it("should toggle selection on Shift+click without skewing", () => {
		const ctx = makeContext({
			findElementAtPoint: vi.fn(
				() => ({ id: "el-2" }) as unknown as AnyArtObject,
			),
		});
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300, { shiftKey: true }),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(ctx.elementToggleSelect).toHaveBeenCalled();
		expect(ctx.elementToggleSelect.mock.calls.at(-1)?.[0]).toBe("el-2");
		expect(ctx.previewDeformation).not.toHaveBeenCalled();
	});

	it("should clear the selection when clicking empty space", () => {
		const ctx = makeContext(); // findElementAtPoint defaults to null (a miss)
		const tool = new SkewTool(ctx, { pivot: "each" });

		// world(300,0) is outside the 100×100 selection AABB
		tool.onPointerDown(
			ev(700, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		expect(ctx.selectionClear).toHaveBeenCalled();
	});

	it("should shear only skewX when dragging the horizontal bar diagonally", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		// The horizontal bar sits above the top edge: world(0, 64) → screen(400, 236).
		tool.onPointerDown(
			ev(400, 236),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// Diagonal drag: only the horizontal component may shear.
		tool.onPointerMove(
			ev(450, 216),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(transform.skewY).toBeCloseTo(0, 5);
	});

	it("should shear only skewY when dragging the vertical bar diagonally", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		// The vertical bar sits past the left edge: world(-64, 0) → screen(336, 300).
		tool.onPointerDown(
			ev(336, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		// Diagonal drag: only the vertical component may shear.
		tool.onPointerMove(
			ev(376, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.skewY).toBeCloseTo(-Math.PI / 4, 2);
		expect(transform.skewX).toBeCloseTo(0, 5);
	});

	it("should restore the original and complete on cancel", () => {
		const ctx = makeContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onCancel();

		expect(ctx.clearDeformationPreview).toHaveBeenCalled();
		expect(ctx.restoreOriginal).toHaveBeenCalled();
		expect(ctx.complete).toHaveBeenCalled();
	});

	it("should shear the whole selection as one around its bounds centre", () => {
		const ctx = makeTwoElementContext();
		const tool = new SkewTool(ctx, { pivot: "selection" });

		// Selection spans y ∈ [-50, 50]; dx = 50 over half-height 50 → tan = 1.
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		// The upper element shifts right and the lower one left, as one shape.
		const upper = previewedCenter(ctx, UPPER_ID);
		const lower = previewedCenter(ctx, LOWER_ID);
		expect(upper.x).toBeCloseTo(30, 6);
		expect(upper.y).toBeCloseTo(30, 6);
		expect(lower.x).toBeCloseTo(-30, 6);
		expect(lower.y).toBeCloseTo(-30, 6);
	});

	it("should not shear a selected group's descendant a second time", () => {
		const objects: Record<string, AnyArtObject> = {
			[GROUP_ID]: mockGroup(GROUP_ID, [UPPER_ID, LOWER_ID]),
			[UPPER_ID]: rectPath(UPPER_ID, CENTERS[UPPER_ID], 40, 40, []),
			[LOWER_ID]: rectPath(LOWER_ID, CENTERS[LOWER_ID], 40, 40, []),
		};
		const ctx = makeContext({
			getSelectedElementIds: vi.fn(() => [GROUP_ID, UPPER_ID]),
			getObjects: vi.fn(() => objects),
			getElement: vi.fn((id: string) => objects[id]),
		});
		const tool = new SkewTool(ctx, { pivot: "selection" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const updates = ctx.previewDeformation.mock.calls.at(
			-1,
		)?.[0] as PreviewArgs;
		expect(updates.map((u) => u.elementId)).toEqual([GROUP_ID]);
	});

	it("should shear a single rotated element along its own axes with the selection pivot", () => {
		const ctx = makeContext({
			getElement: vi.fn(() => ({
				...rectPath(ELEMENT_ID, { x: 0, y: 0 }, 100, 100, []),
				transform: { ...createIdentityTransform(), rotation: Math.PI / 6 },
			})),
		});
		const tool = new SkewTool(ctx, { pivot: "selection" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.rotation).toBeCloseTo(Math.PI / 6, 6);
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(transform.skewY).toBeCloseTo(0, 6);
	});

	it("should read the drag along a rotated element's own axes", () => {
		// Turned a quarter turn CCW: the element's x axis points up the screen.
		const rotation = Math.PI / 2;
		const ctx = makeContext({
			getElement: vi.fn(() => ({
				...rectPath(ELEMENT_ID, { x: 0, y: 0 }, 100, 100, []),
				transform: { ...createIdentityTransform(), rotation },
			})),
			getElementFrame: vi.fn(() => ({
				bounds: BOUNDS,
				matrix: { ...createIdentityTransform(), rotation },
				elementId: ELEMENT_ID,
			})),
		});
		const tool = new SkewTool(ctx, { pivot: "selection" });

		// Drag up the screen, along the element's own x axis.
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(400, 250),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);

		const transform = lastPreviewTransform(ctx);
		expect(transform.skewX).toBeCloseTo(Math.PI / 4, 2);
		expect(transform.skewY).toBeCloseTo(0, 6);
	});

	describe.each(MIRRORED_PLACEMENTS)("on $placement", ({ own, ancestor }) => {
		it.each([
			{ bar: "skew-x", side: "top" },
			{ bar: "skew-y", side: "left" },
		])("should keep the $side edge under the pointer while its bar is dragged", ({
			bar,
			side,
		}) => {
			const element = {
				...rectPath(ELEMENT_ID, { x: 0, y: 0 }, 100, 100, []),
				transform: own,
			};
			const matrix = placeElement(ancestor, element);
			const frame = { bounds: BOUNDS, matrix, elementId: ELEMENT_ID };
			const ctx = makeContext({
				getElement: vi.fn(() => element),
				getAncestorTransform: vi.fn(() => ancestor),
				getElementFrame: vi.fn(() => frame),
				getWorldGeometryBounds: vi.fn(() =>
					brandWorldBBox(frameWorldBounds(frame)),
				),
			});
			const tool = new SkewTool(ctx, { pivot: "each" });
			const handle = ctx.uiSetOverlay.mock.calls
				.filter(([key]) => key === OVERLAY_KEYS.skewHandles)
				.at(-1)?.[1]
				?.primitives.find((p) => p.hitId === bar);
			if (handle?.kind !== "rect") throw new Error(`no ${bar} bar`);
			expect(side === "top" ? handle.cy : -handle.cx).toBeGreaterThan(50);

			// 20 along the bar, which runs along the edge it sits on.
			const drag = {
				x: 20 * Math.cos(handle.rotation ?? 0),
				y: 20 * Math.sin(handle.rotation ?? 0),
			};
			tool.onPointerDown(
				ev(400 + handle.cx, 300 - handle.cy),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(400 + handle.cx + drag.x, 300 - handle.cy - drag.y),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// The middle of the edge under the bar, in the element's own space.
			const distance = Math.hypot(handle.cx, handle.cy);
			const edge = inverseTransformPoint(
				(handle.cx * 50) / distance,
				(handle.cy * 50) / distance,
				matrix,
			);
			const before = applyTransformToPoint(edge.x, edge.y, matrix);
			const after = applyTransformToPoint(
				edge.x,
				edge.y,
				placeElement(ancestor, {
					...element,
					transform: lastPreviewTransform(ctx),
				}),
			);
			expect(after.x - before.x).toBeCloseTo(drag.x);
			expect(after.y - before.y).toBeCloseTo(drag.y);
		});
	});

	it("should re-preview an uncommitted skew when the pivot is switched", () => {
		const ctx = makeTwoElementContext();
		const tool = new SkewTool(ctx, { pivot: "each" });

		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(450, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp();
		// Each element shears around its own centre, which therefore stays put.
		expect(previewedCenter(ctx, UPPER_ID).x).toBeCloseTo(0, 6);

		tool.setOptions({ pivot: "selection" });

		expect(previewedCenter(ctx, UPPER_ID).x).toBeCloseTo(30, 6);
		expect(ctx.applyDeformation).not.toHaveBeenCalled();
	});
});

// Helpers

type PreviewArgs = Array<{
	elementId: string;
	layerId: string;
	updates: Partial<AnyArtObject>;
}>;

function makeContext(
	overrides: Parameters<typeof createMockToolContext>[0] = {},
): MockToolContext {
	return createMockToolContext({
		getSelectedElementIds: vi.fn(() => [ELEMENT_ID]),
		// SkewTool reads the element's transform and the centre of its bounds.
		getElement: vi.fn(() => ({
			...rectPath(ELEMENT_ID, { x: 0, y: 0 }, 100, 100, []),
			transform: {
				x: 0,
				y: 0,
				rotation: 0,
				scaleX: 1,
				scaleY: 1,
				skewX: 0,
				skewY: 0,
			},
		})),
		getBounds: vi.fn(() => BOUNDS),
		getWorldGeometryBounds: vi.fn(() => BOUNDS),
		getCurrentLayerId: vi.fn(() => "layer-1"),
		...overrides,
	});
}

function lastPreviewTransform(ctx: MockToolContext, elementId = ELEMENT_ID) {
	const updates = ctx.previewDeformation.mock.calls.at(-1)?.[0] as PreviewArgs;
	if (!updates) throw new Error("previewDeformation was not called");
	const transform = updates.find((u) => u.elementId === elementId)?.updates
		.transform;
	if (!transform) throw new Error(`no previewed transform for ${elementId}`);
	return transform;
}

/** UPPER_ID and LOWER_ID, both selected. */
function makeTwoElementContext(): MockToolContext {
	return makeContext({
		getSelectedElementIds: vi.fn(() => [UPPER_ID, LOWER_ID]),
		getElement: vi.fn((id: string) => rectPath(id, CENTERS[id], 40, 40, [])),
		getBounds: vi.fn(stackedBounds),
		getWorldGeometryBounds: vi.fn(stackedBounds),
	});
}

/** The world bounds of UPPER_ID or LOWER_ID. */
function stackedBounds(id: string): WorldBBox {
	const c = CENTERS[id];
	return {
		minX: c.x - 20,
		minY: c.y - 20,
		maxX: c.x + 20,
		maxY: c.y + 20,
		width: 40,
		height: 40,
	} as WorldBBox;
}

/** Where the last preview places the element's local bounds centre. */
function previewedCenter(ctx: MockToolContext, elementId: string) {
	const center = CENTERS[elementId];
	return applyTransformToPoint(
		center.x,
		center.y,
		lastPreviewTransform(ctx, elementId),
	);
}

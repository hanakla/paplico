import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../document/factory";
import type { UIPrimitive } from "../renderer/ui/primitives";
import { UI_THEME } from "../renderer/ui/theme";
import type {
	ImageObject,
	MeshArtObject,
	Path,
	PathSegment,
	TextElement,
} from "../schema";
import {
	createMockToolContext,
	type MockToolContext,
} from "../testUtils/mockToolContext";
import {
	getControlPoints,
	lastOverlayCall,
} from "../testUtils/pathEditOverlay";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
	toolDrag,
} from "../testUtils/pointerEvent";
import { createFilledRect } from "../testUtils/segmentFactory";
import {
	getEffectiveMeshEdgeCurve,
	getVertexNeighbors,
} from "../utils/geometry/measure/meshTopology";
import { evalCubicBezier } from "../utils/geometry/primitives/bezier";
import { brandWorldBBox } from "../utils/geometry/primitives/box";
import { isPointInPath } from "../utils/geometry/query/hitTest";
import { syncDerivedVertices } from "../utils/geometry/reshape/meshTopology";
import {
	createMeshWarpSampler,
	promoteWarpVertexToExplicit,
	subdivideWarpFace,
} from "../utils/geometry/reshape/meshWarp";
import {
	applyTransformToPoint,
	composeTransforms,
} from "../utils/geometry/space/coordinates";
import { getWorldSegments } from "../utils/geometry/space/worldSegments";
import { PathEditTool } from "./PathEditTool";

const HANDLES_KEY = "path-edit/handles";

/**
 * 2-segment straight path (world coords): (0,0) -> (100,0) -> (200,0)
 *
 * cp1/cp2 are RELATIVE OFFSETS:
 *   cp1 = offset from start anchor (segment.start ?? prevSegment.end)
 *   cp2 = offset from end anchor (segment.end)
 *
 * Absolute world positions (for reference):
 *   start(0,0)           -> screen(400,300)
 *   seg0.cp1 abs(33,0)   -> screen(433,300)  [relative: (33,0) from start(0,0)]
 *   seg0.cp2 abs(66,0)   -> screen(466,300)  [relative: (-34,0) from end(100,0)]
 *   end0/anchor(100,0)   -> screen(500,300)
 *   seg1.cp1 abs(133,0)  -> screen(533,300)  [relative: (33,0) from anchor(100,0)]
 *   seg1.cp2 abs(166,0)  -> screen(566,300)  [relative: (-34,0) from end(200,0)]
 *   end1(200,0)          -> screen(600,300)
 *
 * seg0.cp2 abs(66,0) and seg1.cp1 abs(133,0) are symmetric around anchor(100,0):
 *   distance from anchor: 34 and 33 (within 10% tolerance)
 *   angle: cp2 at ~180deg, cp1 at ~0deg (difference ~180deg)
 */
const testPath: Path = {
	id: "path-1",
	type: "path",
	opacity: 1,
	blendMode: "normal",
	segments: [
		{
			start: { x: 0, y: 0 },
			cp1: { x: 33, y: 0 }, // relative from start(0,0) -> abs(33,0)
			cp2: { x: -34, y: 0 }, // relative from end(100,0) -> abs(66,0)
			end: { x: 100, y: 0 },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: false,
		},
		{
			cp1: { x: 33, y: 0 }, // relative from anchor(100,0) -> abs(133,0)
			cp2: { x: -34, y: 0 }, // relative from end(200,0) -> abs(166,0)
			end: { x: 200, y: 0 },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: false,
		},
	],
	transform: createIdentityTransform(),
};

/** Deep clone testPath to avoid cross-test mutation */
function cloneTestPath(): Path {
	return {
		...testPath,
		segments: testPath.segments.map((seg) => ({
			...seg,
			start: seg.start ? { ...seg.start } : undefined,
			cp1: { ...seg.cp1 },
			cp2: { ...seg.cp2 },
			end: { ...seg.end },
		})),
	};
}

/** Straight open path along y=0 through the given x coordinates. */
function makeStraightPath(id: string, xs: number[]): Path {
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		segments: xs.slice(1).map((x, i) => ({
			start: i === 0 ? { x: xs[0], y: 0 } : undefined,
			cp1: { x: 0, y: 0 },
			cp2: { x: 0, y: 0 },
			end: { x, y: 0 },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: i === 0,
		})),
		transform: createIdentityTransform(),
	};
}

/** Closed triangle (0,0) -> (100,0) -> (0,100) -> back to (0,0). */
function makeClosedTriangle(id: string): Path {
	const ends = [
		{ x: 100, y: 0 },
		{ x: 0, y: 100 },
		{ x: 0, y: 0 },
	];
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		segments: ends.map((end, i) => ({
			start: i === 0 ? { x: 0, y: 0 } : undefined,
			cp1: { x: 0, y: 0 },
			cp2: { x: 0, y: 0 },
			end,
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: i === 0,
			isClosed: i === ends.length - 1 ? true : undefined,
		})),
		transform: createIdentityTransform(),
	};
}

/** Extract committed segments for a pathId from batchPathUpdate mock calls */
function getCommittedSegments(
	ctx: MockToolContext,
	pathId: string,
	callIndex = -1,
): PathSegment[] | undefined {
	const calls = ctx.batchPathUpdate.mock.calls;
	const idx = callIndex < 0 ? calls.length + callIndex : callIndex;
	const batch = calls[idx]?.[0] as Array<[string, PathSegment[]]> | undefined;
	return batch?.find(([id]) => id === pathId)?.[1];
}

describe("PathEditTool", () => {
	let tool: PathEditTool;
	let ctx: MockToolContext;

	beforeEach(() => {
		ctx = createMockToolContext();
		tool = new PathEditTool(ctx);
	});

	it("should have name 'path-edit'", () => {
		expect(tool.name).toBe("path-edit");
	});

	describe("Path selection", () => {
		it("should select path on click and show UI", () => {
			const path = cloneTestPath();
			ctx.findPathAtPoint.mockReturnValue(path);

			// Click at screen(400,300) -> world(0,0), on the start point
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

			expect(ctx.pathSelect).toHaveBeenCalledWith("path-1");

			const cps = getControlPoints(ctx, HANDLES_KEY);
			expect(cps.length).toBeGreaterThan(0);
			expect(cps[0].pathId).toBe("path-1");
		});

		it("should drop the frame of a whole element picked before selecting a clicked path", () => {
			const textElement = {
				id: "text-1",
				type: "text",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as TextElement;
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.findLeafElementAtPoint.mockReturnValue(textElement);
			ctx.getBounds.mockReturnValue(
				brandWorldBBox({
					minX: -50,
					minY: -50,
					maxX: 50,
					maxY: 50,
					width: 100,
					height: 100,
				}),
			);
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
			expect(ctx.uiUpdateSelectionUI).not.toHaveBeenCalled();

			ctx.findPathAtPoint.mockReturnValue(cloneTestPath());
			ctx.findLeafElementAtPoint.mockReturnValue(cloneTestPath());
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

			expect(ctx.uiUpdateSelectionUI.mock.calls.at(-1)?.[0]).toBeNull();
			expect(ctx.uiUpdateSelectionUI.mock.invocationCallOrder[0]).toBeLessThan(
				ctx.pathSelect.mock.invocationCallOrder[0],
			);
		});

		it("should pick an image inside a group alone, not the whole group", () => {
			const image: ImageObject = {
				id: "image-in-group",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			const bounds = brandWorldBBox({
				minX: -50,
				minY: -50,
				maxX: 50,
				maxY: 50,
				width: 100,
				height: 100,
			});
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			// The container-promoting lookup would answer with the group.
			ctx.findElementAtPoint.mockReturnValue({
				id: "group-1",
				type: "group",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				childIds: ["image-in-group"],
			});
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(bounds);

			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.elementSelect).toHaveBeenCalledWith("image-in-group", bounds);
			expect(ctx.elementSelect).not.toHaveBeenCalledWith(
				"group-1",
				expect.anything(),
			);
		});

		it("should pick an image painted over a path of the same group instead of the path behind it", () => {
			const image: ImageObject = {
				id: "image-over-path",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			const bounds = brandWorldBBox({
				minX: -50,
				minY: -50,
				maxX: 50,
				maxY: 50,
				width: 100,
				height: 100,
			});
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			// The deep path search reaches through the image to the path behind.
			ctx.findPathAtPoint.mockReturnValue(cloneTestPath());
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(bounds);

			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.elementSelect).toHaveBeenCalledWith("image-over-path", bounds);
			expect(ctx.pathSelect).not.toHaveBeenCalled();
		});

		it("should reach the path behind a locked image", () => {
			const image: ImageObject = {
				id: "locked-image",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			ctx.findPathAtPoint.mockReturnValue(cloneTestPath());
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.isElementLocked.mockImplementation(
				(id: string) => id === "locked-image",
			);

			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathSelect).toHaveBeenCalledWith("path-1");
			expect(ctx.elementSelect).not.toHaveBeenCalled();
		});

		it("should drop the default selection frame before taking handed-over paths as the selection", () => {
			const path = cloneTestPath();
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			ctx.getSelectedElementIds.mockReturnValue([path.id]);
			ctx.getElement.mockReturnValue(path);

			tool.onSelectionHandedOver();

			expect(ctx.uiUpdateSelectionUI.mock.calls.at(-1)?.[0]).toBeNull();
			expect(ctx.pathSelect.mock.calls.at(-1)?.[0]).toBe(path.id);
		});

		it("should not take the axis path of a selected bound text when the axis path is locked", () => {
			const axisPath = cloneTestPath();
			const text = {
				id: "text-1",
				type: "text",
				axisBinding: { mode: "onPath", pathObjectId: axisPath.id },
			} as unknown as TextElement;
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			ctx.getSelectedElementIds.mockReturnValue([text.id]);
			ctx.getElement.mockReturnValue(text);
			ctx.getPathById.mockReturnValue(axisPath);
			ctx.isElementLocked.mockImplementation((id) => id === axisPath.id);

			tool.onSelectionHandedOver();

			expect(ctx.pathSelect).not.toHaveBeenCalled();
		});

		it("should clear all selection on empty click", () => {
			// First, select the path
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.uiSetOverlay.mockClear();

			// Click end0 to select it first
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.uiSetOverlay.mockClear();

			// Click on empty area (findPathAtPoint returns null)
			ctx.findPathAtPoint.mockReturnValue(null);
			tool.onPointerDown(
				ev(100, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(100, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Empty click clears selectedPaths -> handles overlay cleared
			expect(lastOverlayCall(ctx, HANDLES_KEY)).toBeNull();
		});

		it("should make the path owning the clicked vertex the element selection", () => {
			const pathA = makeStraightPath("path-a", [0, 100]);
			const pathB = makeStraightPath("path-b", [0, 200]);
			ctx.getSelectedElementIds.mockReturnValue(["path-b"]);
			tool.initWithSelectedPaths(
				[pathA, pathB],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.selectionSelectMultiple.mockClear();

			// Click path-a's end anchor at world(100,0) -> screen(500,300)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.selectionSelectMultiple.mock.calls.at(-1)?.[0]).toEqual([
				"path-a",
			]);
		});

		it("should initialize with initWithSelectedPaths", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathSelect).toHaveBeenCalledWith("path-1");

			const overlay = lastOverlayCall(ctx, HANDLES_KEY);
			expect(overlay).toBeDefined();
			expect(overlay).not.toBeNull();
			expect(getControlPoints(ctx, HANDLES_KEY).length).toBeGreaterThan(0);
		});
	});

	describe("Anchor movement", () => {
		it("should move anchor and commit via pathUpdate", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on end0 anchor at screen(500,300) -> world(100,0)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(500,280) -> world(100,20)
			tool.onPointerMove(
				ev(500, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();

			const updatedSegments = getCommittedSegments(ctx, "path-1")!;
			// end0 moved from y=0 to y=20
			expect(updatedSegments[0].end.y).toBeCloseTo(20);
		});

		it("should not move the anchor when a mouse travels 3px or less on screen", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(503, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(503, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		it("should keep cp1/cp2 relative offsets unchanged when anchor moves", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on end0 anchor at screen(500,300) -> world(100,0)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(500,280) -> world(100,20), delta = (0, +20)
			tool.onPointerMove(
				ev(500, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedSegments = getCommittedSegments(ctx, "path-1")!;

			// seg0.cp2 was relative (-34,0) from end. End moved but offset is unchanged.
			expect(updatedSegments[0].cp2.x).toBeCloseTo(-34);
			expect(updatedSegments[0].cp2.y).toBeCloseTo(0);

			// seg1.cp1 was relative (33,0) from anchor(=seg0.end). Anchor moved but offset is unchanged.
			expect(updatedSegments[1].cp1.x).toBeCloseTo(33);
			expect(updatedSegments[1].cp1.y).toBeCloseTo(0);
		});
	});

	describe("Control point movement", () => {
		it("should mirror opposite handle when symmetric (no Alt key)", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on seg0.cp2 at screen(466,300) -> world(66,0)
			tool.onPointerDown(
				ev(466, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(466,280) -> world(66,20), moving cp2 up by 20
			tool.onPointerMove(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const updatedSegments = getCommittedSegments(ctx, "path-1")!;

			// seg0.cp2 should have moved to y=20
			expect(updatedSegments[0].cp2.y).toBeCloseTo(20);

			// seg1.cp1 should also have changed (angle/distance mirrored around anchor(100,0))
			// because cp2(66,0) and cp1(133,0) were symmetric at pointerDown time
			expect(updatedSegments[1].cp1.y).not.toBeCloseTo(0);
		});

		it("should move only the long-pressed CP of a symmetric pair", () => {
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1000);
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Press seg0.cp2 at screen(466,300) and hold past LONG_PRESS_MS
			tool.onPointerDown(
				ev(466, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockReturnValue(1500);
			// Drag it up by 20
			tool.onPointerMove(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockRestore();

			const updatedSegments = getCommittedSegments(ctx, "path-1")!;

			// seg0.cp2 moved to y=20
			expect(updatedSegments[0].cp2.y).toBeCloseTo(20);
			// Its symmetric partner seg1.cp1 stays put
			expect(updatedSegments[1].cp1.y).toBeCloseTo(0);
		});

		it("should mirror again on a plain drag after the long-press drag ended", () => {
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1000);
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Long-press seg0.cp2, then release without dragging
			tool.onPointerDown(
				ev(466, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockReturnValue(1500);
			tool.onPointerUp(
				ev(466, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// A later plain drag of the still-symmetric pair mirrors as before
			nowSpy.mockReturnValue(2000);
			tool.onPointerDown(
				ev(466, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockReturnValue(2050);
			tool.onPointerMove(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(466, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockRestore();

			const updatedSegments = getCommittedSegments(ctx, "path-1")!;
			expect(updatedSegments[0].cp2.y).toBeCloseTo(20);
			expect(updatedSegments[1].cp1.y).not.toBeCloseTo(0);
		});

		it("should mirror opposite handle in world space when path has rotation transform", () => {
			// Path turned 90° about its local origin and moved so that local
			// (0,0)→(100,0)→(200,0) lands at world (100,-100)→(100,0)→(100,100):
			// anchor world=(100,0), cp2(seg0) world=(100,-34), cp1(seg1) world=(100,33)
			const rotatedPath: Path = {
				...testPath,
				id: "path-rot",
				segments: testPath.segments.map((seg) => ({
					...seg,
					start: seg.start ? { ...seg.start } : undefined,
					cp1: { ...seg.cp1 },
					cp2: { ...seg.cp2 },
					end: { ...seg.end },
				})),
				transform: {
					x: 100,
					y: -100,
					rotation: Math.PI / 2,
					scaleX: 1,
					scaleY: 1,
				},
			};

			tool.initWithSelectedPaths(
				[rotatedPath],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// cp2(seg0) world=(100,-34) → screen(500, 334)
			tool.onPointerDown(
				ev(500, 334),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag cp2 to world=(120,-34) → screen(520, 334): moved +20 in world-X
			tool.onPointerMove(
				ev(520, 334),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(520, 334),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const segs = getCommittedSegments(ctx, "path-rot")!;

			// In world space, cp1(seg1) should have moved symmetrically.
			// Old cp1 world=(100,33). New cp1 world should have y≈33 and x<100 (mirrored leftward).
			// Verify via getWorldSegments on the returned segments with same rotation.
			// Easier: just check that cp1 relative y changed from 0 (it was (33,0)) toward a negative value,
			// because in local space the world-x delta maps to a y delta under 90° rotation.
			expect(segs[1].cp1.y).not.toBeCloseTo(0, 0);
		});

		it("should keep the other anchors of a rotated path in place while one is dragged", () => {
			// Path turned 90° about its local origin and moved so that local
			// (0,0)→(100,0)→(200,0) lands at world (100,-100)→(100,0)→(100,100).
			const rotatedPath: Path = {
				...cloneTestPath(),
				id: "path-rot-anchor",
				transform: {
					x: 100,
					y: -100,
					rotation: Math.PI / 2,
					scaleX: 1,
					scaleY: 1,
				},
			};
			tool.initWithSelectedPaths(
				[rotatedPath],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag the last anchor, world (100,100) = screen (500,200), 50 right
			// in two steps: the second one starts from already-edited bounds.
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			for (const x of [520, 550]) {
				tool.onPointerMove(
					ev(x, 200),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			tool.onPointerUp(
				ev(550, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// The commit rewrites the segments alone; the transform stays put.
			const segs = getCommittedSegments(ctx, "path-rot-anchor")!;
			const place = (p: { x: number; y: number }) =>
				applyTransformToPoint(p.x, p.y, rotatedPath.transform);
			expect(place(segs[0].start!).x).toBeCloseTo(100, 5);
			expect(place(segs[0].start!).y).toBeCloseTo(-100, 5);
			expect(place(segs[1].end).x).toBeCloseTo(150, 5);
			expect(place(segs[1].end).y).toBeCloseTo(100, 5);
		});

		it("should break tangent through anchor with Alt key", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on seg0.cp2 at screen(466,300) -> world(66,0) with Alt held
			tool.onPointerDown(
				ev(466, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(466,280) -> world(66,20) with Alt held
			tool.onPointerMove(
				ev(466, 280, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(466, 280, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const updatedSegments = getCommittedSegments(ctx, "path-1")!;

			// seg0.cp2 (relative to end) moved
			expect(updatedSegments[0].cp2.y).toBeCloseTo(20);

			// Alt+drag keeps opposite CP unchanged.
			expect(updatedSegments[1].cp1.x).toBeCloseTo(33);
			expect(updatedSegments[1].cp1.y).toBeCloseTo(0);
		});
	});

	describe("Shape integrity", () => {
		it("face drag translates all anchors by same delta and preserves cp relative offsets", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-1")!,
			);

			// Drag face: screen(450,300)→screen(480,260) = world delta (+30,+40)
			tool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(480, 260),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(480, 260),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const segs = getCommittedSegments(ctx, "path-1")!;

			// All anchors translated by (+30,+40)
			expect(segs[0].start?.x).toBeCloseTo(30);
			expect(segs[0].start?.y).toBeCloseTo(40);
			expect(segs[0].end.x).toBeCloseTo(130);
			expect(segs[0].end.y).toBeCloseTo(40);
			expect(segs[1].end.x).toBeCloseTo(230);
			expect(segs[1].end.y).toBeCloseTo(40);

			// Shape preserved: cp1/cp2 relative offsets are unchanged
			expect(segs[0].cp1.x).toBeCloseTo(33);
			expect(segs[0].cp1.y).toBeCloseTo(0);
			expect(segs[0].cp2.x).toBeCloseTo(-34);
			expect(segs[0].cp2.y).toBeCloseTo(0);
			expect(segs[1].cp1.x).toBeCloseTo(33);
			expect(segs[1].cp1.y).toBeCloseTo(0);
			expect(segs[1].cp2.x).toBeCloseTo(-34);
			expect(segs[1].cp2.y).toBeCloseTo(0);
		});

		it("single-anchor drag moves only that anchor, leaves other anchors unchanged", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click end0 at screen(500,300)→world(100,0) to select only it (no prior selection)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag end0 to screen(500,250)→world(100,50): delta y=+50
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const segs = getCommittedSegments(ctx, "path-1")!;

			// end0 moved
			expect(segs[0].end.x).toBeCloseTo(100);
			expect(segs[0].end.y).toBeCloseTo(50);

			// start0 unchanged
			expect(segs[0].start?.x).toBeCloseTo(0);
			expect(segs[0].start?.y).toBeCloseTo(0);

			// end1 unchanged
			expect(segs[1].end.x).toBeCloseTo(200);
			expect(segs[1].end.y).toBeCloseTo(0);
		});

		it("corner radius drag changes cornerRadius value but does not move anchor positions", () => {
			function makeRectPath(): Path {
				const corners = [
					{ x: -100, y: 100 },
					{ x: 100, y: 100 },
					{ x: 100, y: -100 },
					{ x: -100, y: -100 },
				];
				const segments = corners.map((p1, i) => {
					const p2 = corners[(i + 1) % corners.length];
					return {
						start: i === 0 ? p1 : undefined,
						cp1: { x: (p2.x - p1.x) * 0.33, y: (p2.y - p1.y) * 0.33 },
						cp2: { x: -(p2.x - p1.x) * 0.33, y: -(p2.y - p1.y) * 0.33 },
						end: p2,
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 0,
						isMoved: i === 0,
						isClosed: i === corners.length - 1 || undefined,
					};
				});
				return {
					id: "rect-integrity",
					type: "path",
					opacity: 1,
					blendMode: "normal",
					segments,
					transform: createIdentityTransform(),
				} as Path;
			}

			const rect = makeRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			const crHandle = crHandles.find((h) => h.segmentIndex === 0)!;

			tool.onPointerDown(
				ev(crHandle.screenX, crHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(crHandle.screenX - 20, crHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(crHandle.screenX - 20, crHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const segs = getCommittedSegments(
				ctx,
				"rect-integrity",
			)! as PathSegment[];

			// cornerRadius changed
			expect(segs[0].cornerRadius).toBeGreaterThan(0);

			// Anchor positions unchanged: end0 was world(100,100), end1 was world(100,-100)
			expect(segs[0].end.x).toBeCloseTo(100);
			expect(segs[0].end.y).toBeCloseTo(100);
			expect(segs[1].end.x).toBeCloseTo(100);
			expect(segs[1].end.y).toBeCloseTo(-100);
		});
	});

	describe("Face drag", () => {
		it("should translate all segments when dragging face of selected path", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on face of selected path at screen(450,300) -> world(50,0)
			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-1")!,
			);

			tool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(480,280) -> world(80,20), delta = (30, 20)
			tool.onPointerMove(
				ev(480, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(480, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();

			const updatedSegments = getCommittedSegments(ctx, "path-1")!;

			// seg0.start was (0,0), should move by delta (30,20) -> (30,20)
			expect(updatedSegments[0].start?.x).toBeCloseTo(30);
			expect(updatedSegments[0].start?.y).toBeCloseTo(20);

			// seg0.end was (100,0), should move to (130,20)
			expect(updatedSegments[0].end.x).toBeCloseTo(130);
			expect(updatedSegments[0].end.y).toBeCloseTo(20);

			// seg1.end was (200,0), should move to (230,20)
			expect(updatedSegments[1].end.x).toBeCloseTo(230);
			expect(updatedSegments[1].end.y).toBeCloseTo(20);
		});

		it("should not translate the path when a mouse travels 3px or less on screen", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-1")!,
			);

			tool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(453, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(453, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		it("should translate a rotated path straight along a multi-step world-space drag", () => {
			// Path turned 90° about its local origin and moved so that local
			// (0,0)→(100,0)→(200,0) lands at world (100,-100)→(100,0)→(100,100).
			const rotatedPath: Path = {
				...testPath,
				id: "path-rot-face",
				segments: testPath.segments.map((seg) => ({
					...seg,
					start: seg.start ? { ...seg.start } : undefined,
					cp1: { ...seg.cp1 },
					cp2: { ...seg.cp2 },
					end: { ...seg.end },
				})),
				transform: {
					x: 100,
					y: -100,
					rotation: Math.PI / 2,
					scaleX: 1,
					scaleY: 1,
				},
			};

			tool.initWithSelectedPaths(
				[rotatedPath],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-rot-face")!,
			);

			// Click on face at world(100,15) -> screen(500,285). Deliberately
			// away from every handle (anchors at world y=-100/0/100, CPs at
			// y=-67/-34/33/66) so this registers as a face click, not a
			// vertex/CP handle click.
			tool.onPointerDown(
				ev(500, 285),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag straight up in world space across several small steps,
			// mimicking real mouse movement (many pointermove events per drag).
			const worldYSteps = [10, 20, 30, 50, 80, 120, 200];
			for (const worldY of worldYSteps) {
				tool.onPointerMove(
					ev(500, 285 - worldY),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			tool.onPointerUp(
				ev(500, 285 - 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const segs = getCommittedSegments(ctx, "path-rot-face")!;

			// World drag was (0, +200): every anchor lands 200 higher.
			const place = (p: { x: number; y: number }) =>
				applyTransformToPoint(p.x, p.y, rotatedPath.transform);
			expect(place(segs[0].start!).x).toBeCloseTo(100, 5);
			expect(place(segs[0].start!).y).toBeCloseTo(100, 5);
			expect(place(segs[1].end).x).toBeCloseTo(100, 5);
			expect(place(segs[1].end).y).toBeCloseTo(300, 5);
		});
	});

	describe("Alt+drag duplicate", () => {
		/** Wire duplicateElements() so it returns `copyId` pointing at `copy`. */
		function stubDuplicate(ctx: MockToolContext, copyId: string, copy: Path) {
			ctx.duplicateElementsByIds.mockReturnValue([copyId]);
			ctx.getPathById.mockImplementation((id: string) =>
				id === copyId ? copy : null,
			);
		}

		it("duplicates the whole path on alt+drag over the face and drags the copy", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const copy = { ...cloneTestPath(), id: "path-copy" };
			stubDuplicate(ctx, "path-copy", copy);
			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-1")!,
			);

			// Alt+press on the face at screen(450,300) -> world(50,0)
			tool.onPointerDown(
				ev(450, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// First move promotes to faceDrag and duplicates in place
			tool.onPointerMove(
				ev(480, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// The copy follows the pointer from the press point: world (50,0)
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

			expect(ctx.duplicateElementsByIds).toHaveBeenCalledWith(["path-1"], {
				x: 0,
				y: 0,
			});
			// The copy is committed, moved by the whole drag delta.
			const copySegs = getCommittedSegments(ctx, "path-copy")!;
			expect(copySegs).toBeDefined();
			expect(copySegs[0].start?.x).toBeCloseTo(50);
			expect(copySegs[1].end.x).toBeCloseTo(250);
			// The original path is never mutated.
			expect(getCommittedSegments(ctx, "path-1")).toBeUndefined();
		});

		it("does not duplicate on alt+drag over an already-selected vertex (reverts to anchor CP editing)", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Select the end0 anchor first (plain click, no alt).
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const copy = { ...cloneTestPath(), id: "path-copy" };
			stubDuplicate(ctx, "path-copy", copy);

			// Alt+drag the selected vertex: must NOT duplicate — it stays anchor
			// CP editing, same as an unselected anchor.
			tool.onPointerDown(
				ev(500, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(520, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(520, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.duplicateElementsByIds).not.toHaveBeenCalled();
			expect(getCommittedSegments(ctx, "path-copy")).toBeUndefined();
		});

		it("does not duplicate on alt+drag over an unselected anchor (keeps tangent creation)", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// No handle selected yet: alt+drag on the anchor must create a tangent,
			// not duplicate.
			tool.onPointerDown(
				ev(500, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 260, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 260, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.duplicateElementsByIds).not.toHaveBeenCalled();
		});
	});

	describe("Alt+drag tangent creation on a transformed path", () => {
		const flipped = { ...createIdentityTransform(), scaleX: -1 };
		const turned = { ...createIdentityTransform(), rotation: Math.PI / 2 };

		it.each([
			{ placement: "a flipped path", own: flipped, ancestor: null },
			{ placement: "a turned path", own: turned, ancestor: null },
			{
				placement: "a path in a flipped group",
				own: createIdentityTransform(),
				ancestor: flipped,
			},
		])("should pull the handle to the pointer on $placement", ({
			own,
			ancestor,
		}) => {
			const path: Path = { ...cloneTestPath(), transform: own };
			ctx.getAncestorTransform.mockReturnValue(ancestor);
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const anchor = getWorldSegments(path, ancestor ?? undefined)[0].end;
			const screenX = 400 + anchor.x;
			const screenY = 300 - anchor.y;
			tool.onPointerDown(
				ev(screenX, screenY, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// World delta (40, 20)
			tool.onPointerMove(
				ev(screenX + 40, screenY - 20, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(screenX + 40, screenY - 20, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const [first, second] = getWorldSegments(
				{ ...path, segments: getCommittedSegments(ctx, path.id)! },
				ancestor ?? undefined,
			);
			expect(second.cp1.x).toBeCloseTo(anchor.x + 40);
			expect(second.cp1.y).toBeCloseTo(anchor.y + 20);
			expect(first.cp2.x).toBeCloseTo(anchor.x - 40);
			expect(first.cp2.y).toBeCloseTo(anchor.y - 20);
		});
	});

	describe("Shift selection", () => {
		it("should toggle handle selection with Shift+click", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on end0 anchor at screen(500,300) without Shift -> selects it
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selectedAfterFirst = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.selected,
			);
			expect(selectedAfterFirst.length).toBe(1);

			// Shift+click on start at screen(400,300) -> adds to selection
			tool.onPointerDown(
				ev(400, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(400, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selectedAfterSecond = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.selected,
			);
			expect(selectedAfterSecond.length).toBe(2);
		});
	});

	describe("Shift axis lock", () => {
		/** Press without modifiers, then move and release with Shift held. */
		function shiftDrag(
			from: [number, number],
			...moves: Array<[number, number, boolean]>
		) {
			tool.onPointerDown(
				ev(...from),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			for (const [x, y, shiftKey] of moves) {
				tool.onPointerMove(
					ev(x, y, { shiftKey }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			const [x, y, shiftKey] = moves.at(-1)!;
			tool.onPointerUp(
				ev(x, y, { shiftKey }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		it("should lock an anchor drag to the nearest 45° direction", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// end0 world(100,0) dragged by world(40,10) -> locked to (≈41.2, 0)
			shiftDrag([500, 300], [540, 290, true]);

			const segs = getCommittedSegments(ctx, "path-1")!;
			expect(segs[0].end.x).toBeCloseTo(100 + Math.hypot(40, 10));
			expect(segs[0].end.y).toBeCloseTo(0);
		});

		it("should snap a control point to 45° steps around its anchor", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// seg0.cp2 world(66,0) dragged to world(72,26): its arm from the
			// end0 anchor (100,0) becomes (-28,26), which snaps to 135°.
			shiftDrag([466, 300], [472, 274, true]);

			const segs = getCommittedSegments(ctx, "path-1")!;
			const armLength = Math.hypot(28, 26);
			expect(segs[0].cp2.x).toBeCloseTo(-armLength * Math.SQRT1_2);
			expect(segs[0].cp2.y).toBeCloseTo(armLength * Math.SQRT1_2);
		});

		it("should lock a face drag from the press point when Shift is pressed mid-drag", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("path-1")!,
			);

			// Free move by world(30,10), then Shift locks the same total delta
			shiftDrag([450, 300], [480, 290, false], [480, 290, true]);

			const segs = getCommittedSegments(ctx, "path-1")!;
			expect(segs[0].start?.x).toBeCloseTo(Math.hypot(30, 10));
			expect(segs[0].start?.y).toBeCloseTo(0);
		});

		it("should lock a whole-element drag", () => {
			const image: ImageObject = {
				id: "image-1",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(
				brandWorldBBox({
					minX: -50,
					minY: -50,
					maxX: 50,
					maxY: 50,
					width: 100,
					height: 100,
				}),
			);
			ctx.getElement.mockReturnValue(image);

			// world(10,40) is locked to the vertical axis
			shiftDrag([400, 300], [410, 260, true]);

			const [, deltaX, deltaY] = ctx.elementsMove.mock.calls[0];
			expect(deltaX).toBeCloseTo(0);
			expect(deltaY).toBeCloseTo(Math.hypot(10, 40));
		});
	});

	describe("Anchor deletion", () => {
		it("should erase the path when break-deleting leaves no drawable run", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on the middle anchor at screen(500,300) to select it
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Delete breaks the path apart; both leftover runs are single
			// isolated anchors, so nothing drawable remains.
			const handled = tool.onKeyDown(
				{ code: "Delete" } as KeyboardEvent,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			expect(ctx.eraseElement.mock.calls[0][0]).toBe("path-1");
		});

		it("should trim the path when break-deleting an end anchor", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on the start anchor at screen(400,300) to select it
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

			const handled = tool.onKeyDown(
				{ code: "Delete" } as KeyboardEvent,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			const [pathId, segments] = ctx.pathUpdate.mock.calls[0];
			expect(pathId).toBe("path-1");
			expect(segments).toHaveLength(1);
			expect(segments[0].start).toEqual({ x: 100, y: 0 });
			expect(segments[0].end).toEqual({ x: 200, y: 0 });
		});

		it("should cut the path into two paths when break-deleting a middle anchor", () => {
			// 5 anchors at x = 0, 100, 200, 300, 400
			const path = makeStraightPath("path-5", [0, 100, 200, 300, 400]);
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on the center anchor world(200,0) = screen(600,300)
			tool.onPointerDown(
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

			const handled = tool.onKeyDown(
				{ code: "Delete" } as KeyboardEvent,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			const [pathId, runs] = ctx.replacePathWithPaths.mock.calls[0];
			expect(pathId).toBe("path-5");
			expect(runs).toHaveLength(2);
			expect(runs[0].segments).toHaveLength(1);
			expect(runs[0].segments[0].start).toEqual({ x: 0, y: 0 });
			expect(runs[0].segments[0].end).toEqual({ x: 100, y: 0 });
			expect(runs[1].segments).toHaveLength(1);
			expect(runs[1].segments[0].start).toEqual({ x: 300, y: 0 });
			expect(runs[1].segments[0].end).toEqual({ x: 400, y: 0 });
			// Each run keeps where it sat on the 400-long original.
			expect(runs[0].start).toBe(0);
			expect(runs[0].end).toBeCloseTo(0.25);
			expect(runs[1].start).toBeCloseTo(0.75);
			expect(runs[1].end).toBe(1);
		});

		it("should stash the doomed selection for undo restore when deleting", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on the middle anchor at screen(500,300) to select it
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			tool.onKeyDown(
				{ code: "Delete" } as KeyboardEvent,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const [stashedKeys] = ctx.stashPathEditUndoSelection.mock.calls[0];
			expect(stashedKeys).toContain("path-1:0:end");
		});

		it("should re-select restored anchors via restoreAnchorSelectionAfterUndo", () => {
			ctx.getPathById.mockReturnValue(cloneTestPath());

			tool.restoreAnchorSelectionAfterUndo(
				["path-1:0:end"],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selected = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.selected,
			);
			expect(selected.length).toBeGreaterThan(0);
		});

		it("should rejoin neighbors on Shift+Delete like long-press deletion", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on the middle anchor at screen(500,300) to select it
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const handled = tool.onKeyDown(
				{ code: "Delete", shiftKey: true } as KeyboardEvent,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			expect(ctx.replacePathWithPaths).not.toHaveBeenCalled();
			const [pathId, segments] = ctx.pathUpdate.mock.calls[0];
			expect(pathId).toBe("path-1");
			expect(segments).toHaveLength(1);
			expect(segments[0].start).toEqual({ x: 0, y: 0 });
			expect(segments[0].end).toEqual({ x: 200, y: 0 });
		});
	});

	describe("Cancel", () => {
		it("should reset state and clear UI", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.uiSetOverlay.mockClear();

			tool.onCancel();

			expect(tool.getCursor()).toBe("crosshair");
			expect(lastOverlayCall(ctx, HANDLES_KEY)).toBeNull();
		});
	});

	describe("Deselect All", () => {
		it("should clear the vertex selection", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.uiSetOverlay.mockClear();
			ctx.pathEditUpdateSelectedAnchors.mockClear();

			tool.onDeselectAll();

			expect(lastOverlayCall(ctx, HANDLES_KEY)).toBeNull();
			expect(ctx.pathEditUpdateSelectedAnchors.mock.calls.at(-1)?.[0]).toEqual(
				[],
			);
		});
	});

	describe("Corner radius drag", () => {
		/**
		 * Rectangle path (world coords, Y-up):
		 *   seg0: (-100,-100) → (100,-100)  bottom edge
		 *   seg1: (100,-100)  → (100,100)   right edge
		 *   seg2: (100,100)   → (-100,100)  top edge
		 *   seg3: (-100,100)  → (-100,-100) left edge (isClosed)
		 *
		 * All segments are straight lines (cp1=cp2=endpoints).
		 * Each vertex has a 90° angle → corner-radius handles should appear.
		 *
		 * Screen coordinates (viewport=0,0, zoom=1, canvas=800x600):
		 *   world(-100,-100) → screen(300, 400)
		 *   world(100,-100)  → screen(500, 400)
		 *   world(100,100)   → screen(500, 200)
		 *   world(-100,100)  → screen(300, 200)
		 */
		/**
		 * Rectangle using the same structure as ShapeTool's createClosedPolygonSegments:
		 *   corners: 左上(-100,100) → 右上(100,100) → 右下(100,-100) → 左下(-100,-100)
		 *   cp1/cp2 are RELATIVE OFFSETS (1/3 of edge delta from respective anchors)
		 *   seg[0].isMoved = true (subpath start marker)
		 */
		function createRectPath(id = "rect-1", offsetX = 0): Path {
			const corners = [
				{ x: -100 + offsetX, y: 100 }, // 左上
				{ x: 100 + offsetX, y: 100 }, // 右上
				{ x: 100 + offsetX, y: -100 }, // 右下
				{ x: -100 + offsetX, y: -100 }, // 左下
			];
			const segments = corners.map((p1, i) => {
				const p2 = corners[(i + 1) % corners.length];
				return {
					start: i === 0 ? p1 : undefined,
					// cp1 relative = (p2-p1)*0.33 (offset from start anchor)
					cp1: {
						x: (p2.x - p1.x) * 0.33,
						y: (p2.y - p1.y) * 0.33,
					},
					// cp2 relative = -(p2-p1)*0.33 (offset from end anchor)
					cp2: {
						x: -(p2.x - p1.x) * 0.33,
						y: -(p2.y - p1.y) * 0.33,
					},
					end: p2,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: i === 0,
					isClosed: i === corners.length - 1 || undefined,
				};
			});
			return {
				id,
				type: "path",
				opacity: 1,
				blendMode: "normal",
				segments,
				transform: createIdentityTransform(),
			} as Path;
		}

		it("should generate corner-radius handles for 90° vertices", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);

			// All 4 corners of closed rectangle should have corner-radius handles
			expect(crHandles.length).toBe(4);
		});

		it("should place corner-radius handles on inner side of vertex", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);

			// seg0.end = top-right corner at world(100,100)
			// Inner side = toward center (0,0)
			const topRight = crHandles.find((h) => h.segmentIndex === 0)!;
			expect(topRight).toBeDefined();
			// Handle should be toward center from vertex:
			// vertex is at (100,100), inner direction is toward (0,0)
			// So handleX < 100 and handleY < 100
			expect(topRight.worldX).toBeLessThan(100);
			expect(topRight.worldY).toBeLessThan(100);

			// seg1.end = bottom-right corner at world(100,-100)
			const bottomRight = crHandles.find((h) => h.segmentIndex === 1)!;
			expect(bottomRight).toBeDefined();
			expect(bottomRight.worldX).toBeLessThan(100);
			expect(bottomRight.worldY).toBeGreaterThan(-100);
		});

		it("should place a corner-radius handle on the midpoint of the rounding arc", () => {
			const rect = createRectPath();
			(rect.segments[0] as PathSegment).cornerRadius = 60;
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const topRight = getControlPoints(ctx, HANDLES_KEY).find(
				(cp) => cp.type === "corner-radius" && cp.segmentIndex === 0,
			)!;

			// The arc centred at (40,40) with radius 60 crosses the bisector 60 from its centre
			const arcMid = 40 + 60 / Math.SQRT2;
			expect(topRight.worldX).toBeCloseTo(arcMid, 4);
			expect(topRight.worldY).toBeCloseTo(arcMid, 4);
		});

		it("should update cornerRadius on single handle drag", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Get bottom-right corner-radius handle position
			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			const brHandle = crHandles.find((h) => h.segmentIndex === 0)!;

			// Click on the corner-radius handle (seg0.end = top-right at world(100,100))
			tool.onPointerDown(
				ev(brHandle.screenX, brHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag toward center (inner direction for top-right = toward bottom-left)
			// In screen coords: left = -x, down = +y (because world Y is flipped)
			tool.onPointerMove(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const updatedSegments = getCommittedSegments(
				ctx,
				"rect-1",
			)! as PathSegment[];

			// seg0 should have cornerRadius > 0
			expect(updatedSegments[0].cornerRadius).toBeGreaterThan(0);
			// Other segments should not have cornerRadius (only dragged one)
			expect(updatedSegments[1].cornerRadius ?? 0).toBe(0);
		});

		it("should apply same delta to all selected handles on multi-select drag", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Get corner-radius handles
			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			const brHandle = crHandles.find((h) => h.segmentIndex === 0)!;
			const trHandle = crHandles.find((h) => h.segmentIndex === 1)!;

			// Select first corner-radius handle
			tool.onPointerDown(
				ev(brHandle.screenX, brHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(brHandle.screenX, brHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Shift+click second corner-radius handle
			tool.onPointerDown(
				ev(trHandle.screenX, trHandle.screenY, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(trHandle.screenX, trHandle.screenY, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Now both should be selected. Drag the first one toward center.
			tool.onPointerDown(
				ev(brHandle.screenX, brHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const updatedSegments = getCommittedSegments(
				ctx,
				"rect-1",
			)! as PathSegment[];

			// Both seg0 and seg1 should have cornerRadius > 0
			expect(updatedSegments[0].cornerRadius).toBeGreaterThan(0);
			expect(updatedSegments[1].cornerRadius).toBeGreaterThan(0);

			// They should have the same delta applied (starting from 0)
			expect(updatedSegments[0].cornerRadius).toBeCloseTo(
				updatedSegments[1].cornerRadius!,
			);
		});

		it("should select all corner-radius handles on fill click and drag all", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click on fill area (findPathAtPoint returns selected path)
			ctx.findPathAtPoint.mockReturnValue(
				(tool as any).selectedPaths.get("rect-1")!,
			);

			// PointerDown on fill → faceDragMode
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// PointerUp without move → selects all corner-radius handles
			tool.onPointerUp(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selectedCR = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);
			expect(selectedCR.length).toBe(4); // All 4 corners of closed rectangle

			// Now drag one of the selected handles
			const firstCR = selectedCR[0];
			tool.onPointerDown(
				ev(firstCR.screenX, firstCR.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag toward center
			tool.onPointerMove(
				ev(firstCR.screenX - 15, firstCR.screenY + 15),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(firstCR.screenX - 15, firstCR.screenY + 15),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
			const updatedSegments = getCommittedSegments(
				ctx,
				"rect-1",
			)! as PathSegment[];

			// All 4 corners should have cornerRadius > 0
			expect(updatedSegments[0].cornerRadius).toBeGreaterThan(0);
			expect(updatedSegments[1].cornerRadius).toBeGreaterThan(0);
			expect(updatedSegments[2].cornerRadius).toBeGreaterThan(0);
			expect(updatedSegments[3].cornerRadius).toBeGreaterThan(0);

			// None should be at max (chord length / 2 ≈ 100 for this rect)
			expect(updatedSegments[0].cornerRadius).toBeLessThan(100);
			expect(updatedSegments[1].cornerRadius).toBeLessThan(100);
			expect(updatedSegments[2].cornerRadius).toBeLessThan(100);
			expect(updatedSegments[3].cornerRadius).toBeLessThan(100);
		});

		it("should keep the corner handles of the other vertices selected after long-press deleting a vertex", () => {
			let rect = createRectPath();
			ctx.getPathById.mockImplementation(() => rect);
			ctx.pathUpdate.mockImplementation((_id, segments) => {
				rect = { ...rect, segments };
			});
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "KeyA", ctrlKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Long-press the vertex at world (100,100).
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000);
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockReturnValue(1_500);
			tool.onPointerUp(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			nowSpy.mockRestore();

			expect(rect.segments).toHaveLength(3);
			expect(
				getControlPoints(ctx, HANDLES_KEY)
					.filter((cp) => cp.type === "corner-radius" && cp.selected)
					.map((cp) => cp.segmentIndex),
			).toEqual([0, 1, 2]);
		});

		it("should update cornerRadius during drag (not stuck at max)", () => {
			const rect = createRectPath();
			tool.initWithSelectedPaths(
				[rect],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			const brHandle = crHandles.find((h) => h.segmentIndex === 0)!;

			// Click on the handle
			tool.onPointerDown(
				ev(brHandle.screenX, brHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag a small amount toward inner (for top-right vertex, inner = screen left+down)
			tool.onPointerMove(
				ev(brHandle.screenX - 10, brHandle.screenY + 10),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Check intermediate cornerRadius via the refreshed handles overlay
			const updatedCR1 = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.segmentIndex === 0,
			)[0];
			const radius1WorldX = updatedCR1.worldX;

			// Drag further toward inner
			tool.onPointerMove(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedCR2 = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.segmentIndex === 0,
			)[0];
			const radius2WorldX = updatedCR2.worldX;

			// Handle should have moved further from vertex (worldX decreased more)
			expect(radius2WorldX).toBeLessThan(radius1WorldX);

			tool.onPointerUp(
				ev(brHandle.screenX - 20, brHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedSegments = getCommittedSegments(
				ctx,
				"rect-1",
			)! as PathSegment[];

			// Should NOT be at maxRadius
			expect(updatedSegments[0].cornerRadius).toBeGreaterThan(0);
			expect(updatedSegments[0].cornerRadius).toBeLessThan(100);
		});

		it("should apply the clicked handle's radius delta to handles on other paths", () => {
			const rect2 = createRectPath("rect-2", 300);
			(rect2.segments[2] as PathSegment).cornerRadius = 10;
			const clicked = selectCornerHandlesAcrossPaths("corner-radius", [
				createRectPath("rect-1"),
				rect2,
			]);

			// Toward rect-1's center: screen left and down
			toolDrag(
				tool,
				clicked.screenX,
				clicked.screenY,
				clicked.screenX - 10,
				clicked.screenY + 10,
			);

			const radius1 = getCommittedSegments(ctx, "rect-1")![0].cornerRadius!;
			const radius2 = getCommittedSegments(ctx, "rect-2")![2].cornerRadius!;
			expect(radius1).toBeGreaterThan(0);
			expect(radius2 - 10).toBeCloseTo(radius1);
		});

		it("should apply the clicked handle's k delta to handles on other paths", () => {
			const rect1 = createRectPath("rect-1");
			const rect2 = createRectPath("rect-2", 300);
			(rect1.segments[0] as PathSegment).cornerRadius = 80;
			(rect2.segments[2] as PathSegment).cornerRadius = 80;
			(rect2.segments[2] as PathSegment).cornerSuperellipseN = 4;
			const clicked = selectCornerHandlesAcrossPaths("corner-superellipse-k", [
				rect1,
				rect2,
			]);

			// Toward rect-1's vertex: screen right and up
			toolDrag(
				tool,
				clicked.screenX,
				clicked.screenY,
				clicked.screenX + 5,
				clicked.screenY - 5,
			);

			const k1 = getCommittedSegments(ctx, "rect-1")![0].cornerSuperellipseN!;
			const k2 = getCommittedSegments(ctx, "rect-2")![2].cornerSuperellipseN!;
			expect(k1).toBeGreaterThan(2);
			expect(k1).toBeLessThan(10);
			expect(k2 - 4).toBeCloseTo(k1 - 2);
		});

		it("should leave corners unchanged when the drag starts by deselecting the pressed handle", () => {
			const rect2 = createRectPath("rect-2", 300);
			(rect2.segments[2] as PathSegment).cornerRadius = 10;
			const clicked = selectCornerHandlesAcrossPaths("corner-radius", [
				createRectPath("rect-1"),
				rect2,
			]);

			// Shift+press deselects the pressed handle; rect-2's corner stays selected
			tool.onPointerDown(
				ev(clicked.screenX, clicked.screenY, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(clicked.screenX - 10, clicked.screenY + 10, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(clicked.screenX - 10, clicked.screenY + 10, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const segments = getCommittedSegments(ctx, "rect-2") ?? rect2.segments;
			expect((segments[2] as PathSegment).cornerRadius).toBe(10);
		});

		/**
		 * rect-1 is centered at world(0,0), rect-2 at world(300,0).
		 * The clicked handle is rect-1's top-right corner (seg0.end). The other
		 * selected handle is rect-2's bottom-left corner (seg2.end), whose inner
		 * side points the opposite way.
		 */
		function selectCornerHandlesAcrossPaths(
			type: "corner-radius" | "corner-superellipse-k",
			rects: Path[],
		) {
			tool.initWithSelectedPaths(
				rects,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const handles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === type,
			);
			const clicked = handles.find(
				(h) => h.pathId === "rect-1" && h.segmentIndex === 0,
			)!;
			const other = handles.find(
				(h) => h.pathId === "rect-2" && h.segmentIndex === 2,
			)!;
			for (const [h, shiftKey] of [
				[clicked, false],
				[other, true],
			] as const) {
				tool.onPointerDown(
					ev(h.screenX, h.screenY, { shiftKey }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				tool.onPointerUp(
					ev(h.screenX, h.screenY, { shiftKey }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			return clicked;
		}
	});

	describe("Face selection selects all vertices", () => {
		function createRectPath(): Path {
			const corners = [
				{ x: -100, y: 100 },
				{ x: 100, y: 100 },
				{ x: 100, y: -100 },
				{ x: -100, y: -100 },
			];
			const segments = corners.map((p1, i) => {
				const p2 = corners[(i + 1) % corners.length];
				return {
					start: i === 0 ? p1 : undefined,
					// cp1 relative = (p2-p1)*0.33 (offset from start anchor)
					cp1: {
						x: (p2.x - p1.x) * 0.33,
						y: (p2.y - p1.y) * 0.33,
					},
					// cp2 relative = -(p2-p1)*0.33 (offset from end anchor)
					cp2: {
						x: -(p2.x - p1.x) * 0.33,
						y: -(p2.y - p1.y) * 0.33,
					},
					end: p2,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: i === 0,
					isClosed: i === corners.length - 1 || undefined,
				};
			});
			return {
				id: "rect-sel",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				segments,
				transform: createIdentityTransform(),
			} as Path;
		}

		it("should select all anchor vertices when clicking on a path face", () => {
			const rect = createRectPath();
			// findPathAtPoint returns the rect when clicking its face
			ctx.findPathAtPoint.mockReturnValue(rect);

			// Click on the face area to select the path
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

			const controlPoints = getControlPoints(ctx, HANDLES_KEY);
			const selectedAnchors = controlPoints.filter(
				(cp) => cp.type === "anchor" && cp.pointType === "end" && cp.selected,
			);
			const selectedCR = controlPoints.filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);

			// All 4 end-anchors and 4 corner-radius handles should be selected
			expect(selectedAnchors.length).toBe(4);
			expect(selectedCR.length).toBe(4);
		});

		it("should select all anchor vertices when Shift+clicking to add a path", () => {
			const rect = createRectPath();
			ctx.findPathAtPoint.mockReturnValue(rect);

			// Shift+click to add the path
			tool.onPointerDown(
				ev(400, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(400, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const controlPoints = getControlPoints(ctx, HANDLES_KEY);
			const selectedAnchors = controlPoints.filter(
				(cp) => cp.type === "anchor" && cp.pointType === "end" && cp.selected,
			);
			const selectedCR = controlPoints.filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);

			expect(selectedAnchors.length).toBe(4);
			expect(selectedCR.length).toBe(4);
		});

		it("should not select an anchor that a clip group hides", () => {
			const line = makeStraightPath("line", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: line, ancestorTransform: null },
			]);
			ctx.isPointInsideAncestorClips.mockReturnValue(false);

			// Click the line's middle anchor (100,0)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selectedAnchors = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "anchor" && cp.selected,
			);
			expect(selectedAnchors).toHaveLength(0);
		});

		it("should keep the other path's vertex selection when Shift+clicking to add a path", () => {
			const line = makeStraightPath("line", [0, 100, 200]);
			const rect = createRectPath();
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: line, ancestorTransform: null },
			]);
			ctx.getPathById.mockImplementation((id: string) =>
				id === line.id ? line : null,
			);

			// Select the line's middle anchor (100,0)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Shift+click the rect's face at world (0,-50), away from any anchor
			ctx.findPathAtPoint.mockReturnValue(rect);
			tool.onPointerDown(
				ev(400, 350, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(400, 350, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selectedAnchors = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "anchor" && cp.selected,
			);
			expect(
				selectedAnchors
					.filter((cp) => cp.pathId === line.id)
					.map((cp) => `${cp.segmentIndex}:${cp.pointType}`),
			).toEqual(["0:end"]);
			expect(
				selectedAnchors.filter((cp) => cp.pathId === rect.id),
			).toHaveLength(4);
		});

		describe("when the face of an already-selected path is clicked", () => {
			let line: Path;
			let rect: Path;

			beforeEach(() => {
				line = makeStraightPath("line", [200, 300, 400]);
				rect = createRectPath();
				tool.initWithSelectedPaths(
					[line, rect],
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				// Select the line's middle anchor (300,0)
				click(700, 300);
				ctx.findPathAtPoint.mockReturnValue(rect);
			});

			it("should select only that path and all its vertices", () => {
				// The rect's face at world (-50,-50), away from any anchor or edge
				click(350, 350);

				const controlPoints = getControlPoints(ctx, HANDLES_KEY);
				expect(new Set(controlPoints.map((cp) => cp.pathId))).toEqual(
					new Set([rect.id]),
				);
				expect(
					controlPoints.filter((cp) => cp.type === "anchor" && cp.selected),
				).toHaveLength(4);
			});

			it("should take that path out of the selection on Shift+click", () => {
				click(350, 350, { shiftKey: true });

				const controlPoints = getControlPoints(ctx, HANDLES_KEY);
				expect(new Set(controlPoints.map((cp) => cp.pathId))).toEqual(
					new Set([line.id]),
				);
				expect(
					controlPoints
						.filter((cp) => cp.type === "anchor" && cp.selected)
						.map((cp) => `${cp.segmentIndex}:${cp.pointType}`),
				).toEqual(["0:end"]);
			});
		});

		function click(
			x: number,
			y: number,
			overrides: Parameters<typeof ev>[2] = {},
		) {
			tool.onPointerDown(
				ev(x, y, overrides),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(x, y, overrides),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}
	});

	describe("Cursor", () => {
		it("should return appropriate cursor for each state", () => {
			// Initial state: no selection
			expect(tool.getCursor()).toBe("crosshair");

			// After selecting a path
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			expect(tool.getCursor()).toBe("grab");

			// During handle drag (pointerDown on a handle)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// After pointerDown, draggedHandles is populated -> "grabbing"
			expect(tool.getCursor()).toBe("grabbing");
		});
	});

	describe("Hover", () => {
		it("should outline an unselected path under the pointer", () => {
			ctx.findPathAtPoint.mockReturnValue(cloneTestPath());

			tool.onPointerMove(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBe("path-1");
		});

		it("should show the vertices of an unselected path under the pointer", () => {
			const path = cloneTestPath();
			ctx.findPathAtPoint.mockReturnValue(path);
			ctx.getPathById.mockReturnValue(path);

			tool.onPointerMove(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(hoverVertexPositions(ctx)).toEqual([
				[0, 0],
				[100, 0],
				[200, 0],
			]);
		});

		it("should ring the vertex of an unselected path under the pointer", () => {
			const path = cloneTestPath();
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);
			ctx.getPathById.mockReturnValue(path);

			tool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(hoverRingsAt(ctx, 100, 0)).toHaveLength(1);
			expect(ctx.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBe("path-1");
		});

		it("should not outline a path that is already selected", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.findPathAtPoint.mockReturnValue(path);

			// world(50,0): on the curve, away from every handle
			tool.onPointerMove(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBeNull();
		});

		it("should ring an unselected anchor of a selected path", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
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

			expect(hoverRingsAt(ctx, 100, 0)).toHaveLength(1);
		});

		it("should drop the ring and the outline when the pointer leaves the canvas", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			tool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			tool.onPointerLeave();

			expect(hoverRingsAt(ctx, 100, 0)).toHaveLength(0);
			expect(ctx.uiSetHoveredElement.mock.calls.at(-1)?.[0]).toBeNull();
		});

		it("should not ring an anchor that is already selected", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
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

			expect(hoverRingsAt(ctx, 100, 0)).toHaveLength(0);
		});
	});

	describe("Long-press operations", () => {
		let nowSpy: ReturnType<typeof vi.spyOn>;
		let currentTime: number;

		beforeEach(() => {
			currentTime = 1000;
			nowSpy = vi.spyOn(Date, "now").mockImplementation(() => currentTime);
		});

		afterEach(() => {
			nowSpy.mockRestore();
		});

		it("deletes anchor on long-press without drag", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// pointerDown on the middle anchor at screen(500,300) → world(100,0)
			currentTime = 1000;
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Advance time past LONG_PRESS_MS
			currentTime = 1500;
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Anchor at (100,0) was deleted → path should be updated with 1 segment
			expect(ctx.pathUpdate).toHaveBeenCalled();
			const updatedSegments = ctx.pathUpdate.mock.calls[0][1];
			// After deleting middle anchor, the path goes from 2 anchors remaining
			// Original: 3 anchors (0,0)→(100,0)→(200,0), delete middle → (0,0)→(200,0) = 1 segment
			expect(updatedSegments).toHaveLength(1);
		});

		it("does not delete on short click", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// pointerDown on end anchor at screen(600,300) → world(200,0)
			currentTime = 1000;
			tool.onPointerDown(
				ev(600, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Release quickly (< 400ms)
			currentTime = 1100;
			tool.onPointerUp(
				ev(600, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Should NOT delete - just select the handle
			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
			expect(ctx.eraseElement).not.toHaveBeenCalled();
		});

		it("triggers CP creation on long-press + drag (Alt+drag equivalent)", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// pointerDown on end anchor at screen(600,300) → world(200,0)
			currentTime = 1000;
			tool.onPointerDown(
				ev(600, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Advance time past LONG_PRESS_MS, then drag
			currentTime = 1500;
			tool.onPointerMove(
				ev(620, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// The cp2 of the last segment should have been reset to (0,0) and then
			// the CP creation drag should set it to the drag direction
			expect(lastOverlayCall(ctx, HANDLES_KEY)).not.toBeNull();

			// Verify CP was modified (the drag creates a new tangent)
			// Release to complete
			tool.onPointerUp(
				ev(620, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.batchPathUpdate).toHaveBeenCalled();
		});

		it("erases element when deleting leaves fewer than 2 anchors", () => {
			// Create a simple 1-segment path with only 2 anchors
			const simplePath: Path = {
				id: "simple-1",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				segments: [
					{
						start: { x: 0, y: 0 },
						cp1: { x: 0, y: 0 },
						cp2: { x: 0, y: 0 },
						end: { x: 100, y: 0 },
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 0,
						isMoved: true,
					},
				],
				transform: createIdentityTransform(),
			};

			tool.initWithSelectedPaths(
				[simplePath],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Long-press on end anchor at screen(500,300) → world(100,0)
			currentTime = 1000;
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			currentTime = 1500;
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// With only 1 anchor remaining, the element should be erased
			expect(ctx.eraseElement).toHaveBeenCalledWith("simple-1");
		});
	});

	describe("Merge endpoint selection", () => {
		/**
		 * Path B: 2-segment open path at world(300,0) → (400,0) → (500,0)
		 * screen positions (viewport 0,0 zoom=1, canvas 800x600):
		 *   start(300,0) → screen(700,300)
		 *   end0(400,0)  → screen(800,300)
		 *   end1(500,0)  → screen(900,300) — off-canvas but still world-valid
		 */
		const pathB: Path = {
			id: "path-2",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			segments: [
				{
					start: { x: 300, y: 0 },
					cp1: { x: 33, y: 0 },
					cp2: { x: -34, y: 0 },
					end: { x: 400, y: 0 },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: false,
				},
				{
					cp1: { x: 33, y: 0 },
					cp2: { x: -34, y: 0 },
					end: { x: 500, y: 0 },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: false,
				},
			],
			transform: createIdentityTransform(),
		};

		function clonePathB(): Path {
			return {
				...pathB,
				segments: pathB.segments.map((seg) => ({
					...seg,
					start: seg.start ? { ...seg.start } : undefined,
					cp1: { ...seg.cp1 },
					cp2: { ...seg.cp2 },
					end: { ...seg.end },
				})),
			};
		}

		it("should publish 2 endpoints from 2 paths after shift+click on both path endpoints", () => {
			const pathA = cloneTestPath();
			const pB = clonePathB();

			// Init with pathA selected
			tool.initWithSelectedPaths(
				[pathA],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Configure: getAllEditablePaths returns both, getPathById returns pathB
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: pathA, ancestorTransform: null },
				{ path: pB, ancestorTransform: null },
			]);
			ctx.getPathById.mockImplementation((id: string) => {
				if (id === pathA.id) return pathA;
				if (id === pB.id) return pB;
				return null;
			});

			// Click end of pathA (last segment end): world(200,0) → screen(600,300)
			tool.onPointerDown(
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

			ctx.pathEditUpdateSelectedAnchors.mockClear();

			// Shift+click start of pathB: world(300,0) → screen(700,300)
			tool.onPointerDown(
				ev(700, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(700, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Verify updatePathEditSelectedAnchors was called
			const calls = ctx.pathEditUpdateSelectedAnchors.mock.calls;
			expect(calls.length).toBeGreaterThan(0);

			const lastAnchors = calls[calls.length - 1][0];
			const endpoints = lastAnchors.filter(
				(a: { isEndpoint: boolean }) => a.isEndpoint,
			);
			const uniquePathIds = new Set(
				endpoints.map((a: { pathId: string }) => a.pathId),
			);

			expect(endpoints.length).toBe(2);
			expect(uniquePathIds.size).toBe(2);
		});
	});

	describe("Multi-object vertex drag commit", () => {
		const testPath2: Path = {
			id: "path-2",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			segments: [
				{
					start: { x: 0, y: 100 },
					cp1: { x: 33, y: 0 },
					cp2: { x: -34, y: 0 },
					end: { x: 100, y: 100 },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: false,
				},
			],
			transform: createIdentityTransform(),
		};

		function clonePath(p: Path): Path {
			return {
				...p,
				segments: p.segments.map((seg) => ({
					...seg,
					start: seg.start ? { ...seg.start } : undefined,
					cp1: { ...seg.cp1 },
					cp2: { ...seg.cp2 },
					end: { ...seg.end },
				})),
			};
		}

		it("should commit all dragged paths via batchPathUpdate", () => {
			const path1 = clonePath(testPath);
			const path2 = clonePath(testPath2);

			// Setup: both paths editable
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: path1, ancestorTransform: null },
				{ path: path2, ancestorTransform: null },
			]);
			ctx.getPathById.mockImplementation((id: string) => {
				if (id === "path-1") return path1;
				if (id === "path-2") return path2;
				return null;
			});
			ctx.pathEditGetSelectionMode.mockReturnValue("rectangle");

			// Init with both paths
			tool.initWithSelectedPaths(
				[path1, path2],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Select start anchors of both paths via marquee
			// path1 start at screen(400,300), path2 start at screen(400,200)
			// Marquee from screen(390,190) to screen(410,310)
			ctx.findPathAtPoint.mockReturnValue(null);
			tool.onPointerDown(
				ev(390, 190),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(410, 310),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(410, 310),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			ctx.batchPathUpdate.mockClear();

			// Now drag from one of the selected anchors
			// Click on path1's start at screen(400,300)
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag to screen(420,280) = delta(+20, +20 world because Y is flipped)
			tool.onPointerMove(
				ev(420, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(420, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// batchPathUpdate should have been called once with entries for dragged paths
			expect(ctx.batchPathUpdate).toHaveBeenCalledTimes(1);
			const batchArgs = ctx.batchPathUpdate.mock.calls[0][0] as Array<
				[string, unknown]
			>;

			// At least one path should be committed
			expect(batchArgs.length).toBeGreaterThan(0);

			// All committed entries should have path IDs from our test paths
			const committedIds = batchArgs.map(([id]) => id);
			for (const id of committedIds) {
				expect(["path-1", "path-2"]).toContain(id);
			}
		});
	});

	describe("Vertex frame", () => {
		const FRAME_KEY = "path-edit/vertex-frame";

		beforeEach(() => {
			ctx.getPathById.mockImplementation(() => null);
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		});

		it("should not show a frame without a selected anchor", () => {
			expect(lastOverlayCall(ctx, FRAME_KEY)).toBeNull();
		});

		it("should show a frame around a single selected anchor", () => {
			click(500, 300);

			expect(lastOverlayCall(ctx, FRAME_KEY)).not.toBeNull();
		});

		it("should turn a single anchor's control points around it when the frame is rotated", () => {
			click(500, 300);
			ctx.batchPathUpdate.mockClear();

			// The frame spans x 88..112, y -12..12 around the anchor (100,0).
			// world (122,22) sits just outside its "ne" corner; turning it a
			// quarter round anticlockwise lands on (78,22) = screen (478,278).
			drag([522, 278], [478, 278]);

			const segments = getCommittedSegments(ctx, "path-1");
			expect(segments?.[0].end.x).toBeCloseTo(100);
			expect(segments?.[0].end.y).toBeCloseTo(0);
			expect(segments?.[0].cp2.x).toBeCloseTo(0);
			expect(segments?.[0].cp2.y).toBeCloseTo(-34);
			expect(segments?.[1].cp1.x).toBeCloseTo(0);
			expect(segments?.[1].cp1.y).toBeCloseTo(33);
		});

		it("should scale only the selected anchors and their control points when a frame handle is dragged", () => {
			// Anchors (100,0) and (200,0) are selected, so the frame spans x 88..212
			// with 12px of padding. Its "e" handle sits at world (212,0).
			click(600, 300);
			click(500, 300, { shiftKey: true });
			ctx.batchPathUpdate.mockClear();

			drag([612, 300], [712, 300]);

			// The anchors' box 100..200 grows to 100..300.
			expect(ctx.batchPathUpdate).toHaveBeenCalledTimes(1);
			const segments = getCommittedSegments(ctx, "path-1");
			expect(segments?.[0].start).toMatchObject({ x: 0, y: 0 });
			expect(segments?.[0].cp1).toMatchObject({ x: 33, y: 0 });
			expect(segments?.[0].cp2.x).toBeCloseTo(-68);
			expect(segments?.[0].end.x).toBeCloseTo(100);
			expect(segments?.[1].cp1.x).toBeCloseTo(66);
			expect(segments?.[1].end.x).toBeCloseTo(300);
		});

		it("should let a frame handle win over an unselected path's anchor under it", () => {
			const selected = cloneTestPath();
			const other = makeStraightPath("other", [212, 300]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: selected, ancestorTransform: null },
				{ path: other, ancestorTransform: null },
			]);
			click(600, 300);
			click(500, 300, { shiftKey: true });
			ctx.batchPathUpdate.mockClear();

			// "other" starts right on the frame's "e" handle at world (212,0).
			drag([612, 300], [712, 300]);

			expect(getCommittedSegments(ctx, "path-1")?.[1].end.x).toBeCloseTo(300);
			expect(getCommittedSegments(ctx, "other")).toBeUndefined();
		});

		it("should turn the selected anchors around the frame's centre when the frame is rotated", () => {
			selectAllAnchors();
			ctx.batchPathUpdate.mockClear();

			// The frame spans x -12..212 around centre (100,0). The rotation zone
			// starts just outside its "ne" corner at world (212,12).
			// world (222,22) is (122,22) from the centre; turning it a quarter
			// round anticlockwise lands on (78,122) = screen (478,178).
			drag([622, 278], [478, 178]);

			const segments = getCommittedSegments(ctx, "path-1");
			expect(segments?.[0].start?.x).toBeCloseTo(100);
			expect(segments?.[0].start?.y).toBeCloseTo(-100);
			expect(segments?.[0].end.x).toBeCloseTo(100);
			expect(segments?.[0].end.y).toBeCloseTo(0);
			expect(segments?.[1].end.x).toBeCloseTo(100);
			expect(segments?.[1].end.y).toBeCloseTo(100);
			expect(segments?.[1].cp1.x).toBeCloseTo(0);
			expect(segments?.[1].cp1.y).toBeCloseTo(33);
		});

		it("should show a resize cursor while hovering a frame handle", () => {
			selectAllAnchors();

			tool.onPointerMove(
				ev(612, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getCursor()).toBe("ew-resize");
		});

		it("should show the corner rotation arc only while hovering a vertex frame corner zone", () => {
			selectAllAnchors();

			// ne corner is at world (212, 12) = screen (612, 288); +10px out = (622, 278).
			tool.onPointerMove(
				ev(622, 278),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const hoverCall = ctx.uiSetOverlay.mock.calls
				.filter(([key]) => key === "path-edit/vertex-frame")
				.at(-1);
			expect(
				hoverCall?.[1]?.primitives.some(
					(p) => p.kind === "polyline" && !p.closed,
				),
			).toBe(true);

			// Pressing to rotate clears the hover arc.
			tool.onPointerDown(
				ev(622, 278),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const downCall = ctx.uiSetOverlay.mock.calls
				.filter(([key]) => key === "path-edit/vertex-frame")
				.at(-1);
			expect(
				downCall?.[1]?.primitives.some(
					(p) => p.kind === "polyline" && !p.closed,
				),
			).toBe(false);
		});

		it("should resize surviving selected anchors after long-press deleting an earlier anchor", () => {
			let current = makeStraightPath("path-4", [0, 100, 200, 300]);
			ctx.getPathById.mockImplementation((id) =>
				id === "path-4" ? current : null,
			);
			ctx.pathUpdate.mockImplementation((id, segments) => {
				if (id === "path-4") current = { ...current, segments };
			});
			tool.initWithSelectedPaths(
				[current],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Select (100,0) and (300,0), leaving (0,0) and (200,0) unselected.
			click(500, 300);
			click(700, 300, { shiftKey: true });

			// Long-press (100,0) to delete it; (300,0) shifts from 2:end to 1:end.
			let now = 1_000;
			const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
			try {
				tool.onPointerDown(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				now = 1_500;
				tool.onPointerUp(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			} finally {
				nowSpy.mockRestore();
			}

			expect(ctx.pathEditUpdateSelectedAnchors.mock.calls.at(-1)?.[0]).toEqual([
				{
					pathId: "path-4",
					segmentIndex: 1,
					pointType: "end",
					isEndpoint: true,
				},
			]);

			// Also add (0,0) to the selection and resize the frame's "e" handle
			// at world (312,0) = screen (712,300) -> screen (862,300) (box 0..450).
			click(400, 300, { shiftKey: true });
			ctx.batchPathUpdate.mockClear();
			drag([712, 300], [862, 300]);

			const committed = getCommittedSegments(ctx, "path-4");
			expect(committed?.[0].start).toMatchObject({ x: 0, y: 0 });
			expect(committed?.[0].end.x).toBeCloseTo(200);
			expect(committed?.[1].end.x).toBeCloseTo(450);
		});

		it("should drop stale handles of a path whose segment count shrank on refreshUI so dragging the vertex frame does not throw", () => {
			let pathA = makeStraightPath("path-a", [0, 100, 200, 300]);
			const pathB = makeStraightPath("path-b", [0, 50]);
			ctx.getPathById.mockImplementation((id) => {
				if (id === "path-a") return pathA;
				if (id === "path-b") return pathB;
				return null;
			});
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			tool.initWithSelectedPaths(
				[pathA, pathB],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			selectAllAnchors();

			// Undo / external sync shrinks path-a from 3 segments to 1 segment.
			pathA = makeStraightPath("path-a", [0, 100]);
			tool.refreshUI();

			// The frame now wraps only path-b (0..50, padded to -12..62 -> "e" at 462,300).
			ctx.batchPathUpdate.mockClear();
			drag([462, 300], [512, 300]);

			expect(getCommittedSegments(ctx, "path-a")).toBeUndefined();
			expect(getCommittedSegments(ctx, "path-b")?.[0].end.x).toBeCloseTo(100);
		});

		function click(
			x: number,
			y: number,
			overrides: Parameters<typeof ev>[2] = {},
		) {
			tool.onPointerDown(
				ev(x, y, overrides),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(x, y, overrides),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		function drag(from: [number, number], to: [number, number]) {
			tool.onPointerDown(
				ev(...from),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(...to),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(...to),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		function selectAllAnchors() {
			tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "KeyA", ctrlKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}
	});

	describe("Vertex selection handover to SelectTool", () => {
		const testPath2: Path = {
			id: "path-2",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			segments: [
				{
					start: { x: 0, y: 100 },
					cp1: { x: 33, y: 0 },
					cp2: { x: -34, y: 0 },
					end: { x: 100, y: 100 },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: false,
				},
			],
			transform: createIdentityTransform(),
		};

		it("should return no element ids while nothing is selected", () => {
			expect(tool.getVertexSelectedElementIds()).toEqual([]);
		});

		it("should return only the clicked path when one of its anchors is selected", () => {
			tool.initWithSelectedPaths(
				[cloneTestPath()],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Click end0 anchor at screen(500,300)
			tool.onPointerDown(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getVertexSelectedElementIds()).toEqual(["path-1"]);
		});

		it("should return every path a marquee touched", () => {
			const path1 = cloneTestPath();
			const path2 = clonePath(testPath2);

			ctx.getAllEditablePaths.mockReturnValue([
				{ path: path1, ancestorTransform: null },
				{ path: path2, ancestorTransform: null },
			]);
			ctx.pathEditGetSelectionMode.mockReturnValue("rectangle");
			ctx.findPathAtPoint.mockReturnValue(null);

			tool.initWithSelectedPaths(
				[path1, path2],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Marquee over path1 start at screen(400,300) and path2 start at screen(400,200)
			tool.onPointerDown(
				ev(390, 190),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(410, 310),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(410, 310),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getVertexSelectedElementIds().sort()).toEqual([
				"path-1",
				"path-2",
			]);
		});

		function clonePath(p: Path): Path {
			return {
				...p,
				segments: p.segments.map((seg) => ({
					...seg,
					start: seg.start ? { ...seg.start } : undefined,
					cp1: { ...seg.cp1 },
					cp2: { ...seg.cp2 },
					end: { ...seg.end },
				})),
			};
		}
	});

	describe("Mesh cage editing", () => {
		function makeMesh(id = "mesh-1"): MeshArtObject {
			return {
				id,
				type: "mesh",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				childIds: ["child-1"],
				vertices: [
					{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
					{ x: 100, y: 0, src: { x: 100, y: 0 }, handles: {} },
					{ x: 100, y: 100, src: { x: 100, y: 100 }, handles: {} },
					{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
				],
				faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
			};
		}

		/**
		 * A cage as it comes out of real editing: the face was cut, then cut
		 * again inside, and vertices were dragged around. Taken from the mesh in
		 * `testUtils/fixtures/test-document.papf`, moved to the origin.
		 */
		function makeEditedCage(): MeshArtObject {
			return {
				...makeMesh(),
				vertices: [
					{
						x: -124.35,
						y: -69.94,
						src: {
							x: -124.35,
							y: -69.94,
						},
						handles: {
							"1": {
								x: -66.06,
								y: -121.33,
							},
							"3": {
								x: -142.85,
								y: -17.36,
							},
							"4": {
								x: -61.57,
								y: -69.94,
							},
							"7": {
								x: -124.35,
								y: -34.14,
							},
							"9": {
								x: -89.83,
								y: -69.94,
							},
						},
					},
					{
						x: 125.4,
						y: -70.45,
						src: {
							x: 125.65,
							y: -69.94,
						},
						handles: {
							"0": {
								x: 28.31,
								y: -134.18,
							},
							"2": {
								x: 144.92,
								y: -28.47,
							},
							"4": {
								x: 104.84,
								y: -70.45,
							},
							"6": {
								x: 125.4,
								y: -34.65,
							},
						},
					},
					{
						x: 125.65,
						y: 70.06,
						src: {
							x: 125.65,
							y: 70.06,
						},
						handles: {
							"1": {
								x: 144.94,
								y: 19.31,
							},
							"3": {
								x: 79.87,
								y: 112.14,
							},
							"5": {
								x: 105.09,
								y: 70.06,
							},
							"6": {
								x: 125.65,
								y: 59.19,
							},
						},
					},
					{
						x: -124.35,
						y: 70.06,
						src: {
							x: -124.35,
							y: 70.06,
						},
						handles: {
							"0": {
								x: -135.32,
								y: 34.96,
							},
							"2": {
								x: -41.25,
								y: 116.5,
							},
							"5": {
								x: -61.57,
								y: 70.06,
							},
							"7": {
								x: -124.35,
								y: 59.19,
							},
							"11": {
								x: -89.83,
								y: 70.06,
							},
						},
					},
					{
						x: 54.53,
						y: -104.21,
						src: {
							x: 63.97,
							y: -69.94,
						},
						positionSource: {
							edgeVerts: [0, 1],
							t: 0.753264,
						},
						meshSource: {
							edgeVerts: [0, 1],
							t: 0.753264,
						},
						splitLineId: 1,
						subdivisionId: 1,
						handles: {
							"0": {
								x: -8.24,
								y: -104.21,
							},
							"1": {
								x: 75.09,
								y: -104.21,
							},
							"9": {
								x: 26.27,
								y: -104.21,
							},
						},
					},
					{
						x: 46.82,
						y: 101,
						src: {
							x: 63.97,
							y: 70.06,
						},
						positionSource: {
							edgeVerts: [2, 3],
							t: 0.380859,
						},
						meshSource: {
							edgeVerts: [2, 3],
							t: 0.246736,
						},
						splitLineId: 1,
						subdivisionId: 1,
						handles: {
							"2": {
								x: 67.38,
								y: 101,
							},
							"3": {
								x: -15.95,
								y: 101,
							},
							"11": {
								x: 18.56,
								y: 101,
							},
						},
					},
					{
						x: 138.1,
						y: -28.82,
						src: {
							x: 125.65,
							y: 37.46,
						},
						positionSource: {
							edgeVerts: [1, 2],
							t: 0.317383,
						},
						meshSource: {
							edgeVerts: [1, 2],
							t: 0.767197,
						},
						splitLineId: 2,
						subdivisionId: 1,
						handles: {
							"1": {
								x: 138.1,
								y: -64.62,
							},
							"2": {
								x: 138.1,
								y: -17.95,
							},
							"8": {
								x: 122.9,
								y: 0.01,
							},
						},
					},
					{
						x: -134.88,
						y: 15.52,
						src: {
							x: -124.35,
							y: 37.46,
						},
						positionSource: {
							edgeVerts: [3, 0],
							t: 0.4375,
						},
						meshSource: {
							edgeVerts: [3, 0],
							t: 0.232803,
						},
						splitLineId: 2,
						subdivisionId: 1,
						handles: {
							"0": {
								x: -134.88,
								y: -20.28,
							},
							"3": {
								x: -134.88,
								y: 26.39,
							},
							"8": {
								x: -109.14,
								y: -44.87,
							},
							"10": {
								x: -120.73,
								y: -17.68,
							},
						},
					},
					{
						x: 52.89,
						y: -16.79,
						src: {
							x: 63.97,
							y: 37.46,
						},
						splitLineId: 1,
						subdivisionId: 1,
						subdivisionSource: {
							id: 1,
							vertexCount: 4,
							faces: [
								{
									type: "quad",
									verts: [0, 1, 2, 3],
								},
							],
						},
						handles: {
							"6": {
								x: 80.49,
								y: -9.86,
							},
							"7": {
								x: -23.3,
								y: -37.35,
							},
							"10": {
								x: 18.59,
								y: -26.05,
							},
						},
					},
					{
						x: -35.73,
						y: -111.26,
						src: {
							x: -20.81,
							y: -69.94,
						},
						positionSource: {
							edgeVerts: [0, 4],
							t: 0.549805,
						},
						meshSource: {
							edgeVerts: [0, 4],
							t: 0.549805,
						},
						splitLineId: 3,
						subdivisionId: 2,
						handles: {
							"0": {
								x: -67.68,
								y: -101.93,
							},
							"4": {
								x: -9.58,
								y: -118.89,
							},
							"10": {
								x: -45.28,
								y: -82.45,
							},
						},
					},
					{
						x: -55.88,
						y: -31.31,
						src: {
							x: -20.81,
							y: 37.46,
						},
						positionSource: {
							edgeVerts: [8, 7],
							t: 0.480469,
						},
						meshSource: {
							edgeVerts: [8, 7],
							t: 0.450195,
						},
						splitLineId: 3,
						subdivisionId: 2,
						handles: {
							"7": {
								x: -91.17,
								y: -23.72,
							},
							"8": {
								x: -26.98,
								y: -37.52,
							},
							"9": {
								x: -52.07,
								y: -63.38,
							},
							"11": {
								x: -58.11,
								y: 19.8,
							},
						},
					},
					{
						x: -3.73,
						y: 102.9,
						src: {
							x: -20.81,
							y: 70.06,
						},
						positionSource: {
							edgeVerts: [5, 3],
							t: 0.297852,
						},
						meshSource: {
							edgeVerts: [5, 3],
							t: 0.450195,
						},
						splitLineId: 3,
						subdivisionId: 2,
						handles: {
							"3": {
								x: -33.57,
								y: 94.48,
							},
							"5": {
								x: 20.71,
								y: 109.79,
							},
							"10": {
								x: -32.6,
								y: 72.83,
							},
						},
					},
				] as MeshArtObject["vertices"],
				faces: [
					{
						type: "quad",
						verts: [0, 9, 10, 7],
					},
					{
						type: "quad",
						verts: [9, 4, 8, 10],
					},
					{
						type: "quad",
						verts: [4, 1, 6, 8],
					},
					{
						type: "quad",
						verts: [8, 6, 2, 5],
					},
					{
						type: "quad",
						verts: [7, 10, 11, 3],
					},
					{
						type: "quad",
						verts: [10, 8, 5, 11],
					},
				] as MeshArtObject["faces"],
			};
		}

		function initMesh(mesh: MeshArtObject): void {
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[mesh],
			);
		}

		/** Collect hitIds of cage handle proxies from the latest handles overlay. */
		function getMeshHandleHitIds(): string[] {
			const overlay = lastOverlayCall(ctx, HANDLES_KEY);
			if (!overlay) return [];
			return overlay.primitives
				.map((prim) => ("hitId" in prim ? prim.hitId : undefined))
				.filter(
					(id): id is string =>
						typeof id === "string" &&
						(id.startsWith("meshv:") || id.startsWith("meshcp:")),
				);
		}

		it("should show cage vertex handles when a mesh selection is carried over", () => {
			initMesh(makeMesh());

			const hitIds = getMeshHandleHitIds();
			expect(hitIds).toContain("meshv:mesh-1:0");
			expect(hitIds).toContain("meshv:mesh-1:2");
		});

		it("should preview a vertex drag and commit once on pointer-up without touching src", () => {
			initMesh(makeMesh());

			// Vertex 2 sits at world(100,100) -> screen(500,200).
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(540, 150),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(540, 150),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.previewDeformation.mock.calls.length).toBeGreaterThan(0);
			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			expect(update.elementId).toBe("mesh-1");
			const vertices = (update.updates as MeshArtObject).vertices;
			// screen(540,150) -> world(140,150)
			expect(vertices[2].x).toBeCloseTo(140, 6);
			expect(vertices[2].y).toBeCloseTo(150, 6);
			// The source parametrization must survive every cage edit.
			expect(vertices[2].src).toEqual({ x: 100, y: 100 });
		});

		it("should subdivide a face on double-click with new src on the source grid", () => {
			initMesh(makeMesh());

			// world(25,50) -> screen(425,250), inside the single quad face.
			tool.onDoubleClick(
				ev(425, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const updated = update.updates as MeshArtObject;
			expect(updated.faces).toHaveLength(4);
			const newSrcs = updated.vertices
				.slice(4)
				.map((v) => `${v.src.x},${v.src.y}`)
				.sort();
			expect(newSrcs).toEqual(
				["25,0", "25,100", "100,50", "0,50", "25,50"].sort(),
			);
		});

		it("should promote a derived vertex to explicit on double-click without changing shape", () => {
			const base = makeMesh();
			const subdivided = subdivideWarpFace(
				base.vertices,
				base.faces,
				0,
				0.5,
				0.5,
			);
			expect(subdivided).not.toBeNull();
			if (!subdivided) return;
			const mesh: MeshArtObject = {
				...base,
				vertices: subdivided.vertices,
				faces: subdivided.faces,
			};
			const derivedIdx = mesh.vertices.findIndex(
				(v) => v.positionSource != null,
			);
			expect(derivedIdx).toBeGreaterThanOrEqual(0);
			initMesh(mesh);

			// Every derived vertex of the (0.5, 0.5) split sits on a cage edge or the
			// centre; double-click the one we found via its screen position.
			const vertex = mesh.vertices[derivedIdx];
			tool.onDoubleClick(
				ev(400 + vertex.x, 300 - vertex.y),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const updated = update.updates as MeshArtObject;
			// Promotion, not a face subdivision.
			expect(updated.faces).toBeUndefined();
			expect(updated.vertices[derivedIdx].positionSource).toBeUndefined();
			expect(updated.vertices[derivedIdx].meshSource).toBeUndefined();
			// Position is unchanged — only the derived linkage is removed.
			expect(updated.vertices[derivedIdx].x).toBeCloseTo(vertex.x, 6);
			expect(updated.vertices[derivedIdx].y).toBeCloseTo(vertex.y, 6);
		});

		it("should not move a cage vertex on a click with pointer jitter", () => {
			initMesh(makeMesh());

			// Press on vertex 2 (screen 500,200) and release after 1px of jitter.
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(501, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(501, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.previewDeformation).not.toHaveBeenCalled();
			expect(ctx.applyDeformation).not.toHaveBeenCalled();
		});

		it("should keep the grab offset instead of snapping the vertex to the cursor", () => {
			initMesh(makeMesh());

			// Grab 5px to the right of vertex 2 (still within the hit tolerance):
			// screen(505,200) -> world(105,100). Drag 20px right.
			tool.onPointerDown(
				ev(505, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(525, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(525, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			// Moved by the pointer delta (+20), not onto the cursor (125).
			expect(vertices[2].x).toBeCloseTo(120, 6);
			expect(vertices[2].y).toBeCloseTo(100, 6);
		});

		it("should insert a vertex on an edge when double-clicking near it", () => {
			initMesh(makeMesh());

			// world(40,2) -> screen(440,298): 2px from the bottom edge (y=0),
			// far from every vertex and well inside the 8px edge tolerance.
			tool.onDoubleClick(
				ev(440, 298),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const updated = update.updates as MeshArtObject;
			// A single cut line: two faces, no explicit face-center vertex.
			expect(updated.faces).toHaveLength(2);
			expect(updated.vertices).toHaveLength(6);
			// The new vertex sits on the clicked edge at the click parameter and
			// is the user's own: explicit, holding that position.
			const onEdge = updated.vertices.find(
				(v, i) => i >= 4 && Math.abs(v.y) < 1e-6,
			);
			expect(onEdge).toBeDefined();
			if (!onEdge) return;
			expect(onEdge.positionSource).toBeUndefined();
			// findClosestCurveT projects by sampling, so allow sub-pixel slack.
			expect(onEdge.x).toBeCloseTo(40, 1);
			// Identity cage: the source position matches the inserted position.
			expect(onEdge.src.x).toBeCloseTo(onEdge.x, 6);
			expect(onEdge.src.y).toBeCloseTo(0, 6);
			// The vertex the cut left on the far side still rides its edge.
			const opposite = updated.vertices.find(
				(v, i) => i >= 4 && Math.abs(v.y - 100) < 1e-6,
			);
			expect(opposite?.positionSource).toBeDefined();
		});

		it("should keep a bent cage's shape when inserting on one of its edges", () => {
			const base = makeMesh();
			// Bow the bottom edge downwards and pull a corner out.
			base.vertices[0].handles[1] = { x: 30, y: -25 };
			base.vertices[1].handles[0] = { x: 70, y: -25 };
			base.vertices[2] = { ...base.vertices[2], x: 130, y: 120 };
			initMesh(base);
			const warpBefore = createMeshWarpSampler(base.vertices, base.faces);

			// world(40,-22) -> screen(440,322): right on the bowed bottom edge.
			tool.onDoubleClick(
				ev(440, 322),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const updated = update.updates as MeshArtObject;
			const warpAfter = createMeshWarpSampler(updated.vertices, updated.faces);
			// The cage still maps every source point where it did before.
			for (let x = 0; x <= 100; x += 20) {
				for (let y = 0; y <= 100; y += 20) {
					const a = warpBefore({ x, y });
					const b = warpAfter({ x, y });
					expect(b.x).toBeCloseTo(a.x, 6);
					expect(b.y).toBeCloseTo(a.y, 6);
				}
			}
		});

		it("should run a new cut straight across when double-clicking a root edge of a cut cage", () => {
			const base = makeMesh();
			const grid = subdivideWarpFace(base.vertices, base.faces, 0, 0.5, 0.5);
			expect(grid).not.toBeNull();
			if (!grid) return;
			initMesh({ ...base, vertices: grid.vertices, faces: grid.faces });

			// world(25,2) -> screen(425,298): 2px above the bottom root edge, on
			// the half left of the existing cut at x=50.
			tool.onDoubleClick(
				ev(425, 298),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const updated = update.updates as MeshArtObject;
			// A cut line the full height of the cage: three new vertices, six faces.
			expect(updated.vertices).toHaveLength(grid.vertices.length + 3);
			expect(updated.faces).toHaveLength(6);
			for (const face of updated.faces) expect(face.type).toBe("quad");

			const inserted = updated.vertices.findIndex(
				(v) => Math.abs(v.y) < 1e-6 && Math.abs(v.x - 25) < 1,
			);
			expect(inserted).toBeGreaterThanOrEqual(0);
			const above = updated.vertices.findIndex(
				(v) => Math.abs(v.x - 25) < 1 && Math.abs(v.y - 50) < 1e-6,
			);
			expect(above).toBeGreaterThanOrEqual(0);
			// It joins the bottom edge's corner, the existing cut vertex at x=50
			// and the new one directly above it — nothing across the cage.
			expect([...getVertexNeighbors(updated.faces, inserted)].sort()).toEqual(
				[0, 4, above].sort(),
			);
		});

		it("should insert on the clicked spot of every root edge of a cut cage", () => {
			// world(x,y) -> screen(400+x, 300-y). Each case clicks 2px inside the
			// named root edge, a quarter of the way along it.
			const cases = [
				{ edge: "bottom", screen: { x: 425, y: 298 }, at: { x: 25, y: 0 } },
				{ edge: "top", screen: { x: 425, y: 202 }, at: { x: 25, y: 100 } },
				{ edge: "left", screen: { x: 402, y: 275 }, at: { x: 0, y: 25 } },
				{ edge: "right", screen: { x: 498, y: 275 }, at: { x: 100, y: 25 } },
			];

			for (const { edge, screen, at } of cases) {
				const base = makeMesh();
				const grid = subdivideWarpFace(base.vertices, base.faces, 0, 0.5, 0.5);
				expect(grid).not.toBeNull();
				if (!grid) return;
				ctx.applyDeformation.mockClear();
				tool = new PathEditTool(ctx);
				initMesh({ ...base, vertices: grid.vertices, faces: grid.faces });

				tool.onDoubleClick(
					ev(screen.x, screen.y),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(ctx.applyDeformation, edge).toHaveBeenCalledTimes(1);
				const [update] = ctx.applyDeformation.mock.calls[0][0];
				const updated = update.updates as MeshArtObject;
				const added = updated.vertices.slice(grid.vertices.length);
				// The vertex lands where it was clicked, not mirrored along the edge.
				const inserted = added.find((v) =>
					Math.abs(v.x - at.x) < 1e-6 || Math.abs(v.y - at.y) < 1e-6
						? Math.hypot(v.x - at.x, v.y - at.y) < 2
						: false,
				);
				expect(
					inserted,
					`${edge}: ${JSON.stringify(added.map((v) => v.src))}`,
				).toBeDefined();
			}
		});

		it("should translate a derived vertex's handles while sliding it along its edge", () => {
			const base = makeMesh();
			const subdivided = subdivideWarpFace(
				base.vertices,
				base.faces,
				0,
				0.5,
				0.5,
			);
			expect(subdivided).not.toBeNull();
			if (!subdivided) return;
			const derivedIdx = subdivided.vertices.findIndex(
				(v) =>
					v.positionSource?.edgeVerts[0] === 0 &&
					v.positionSource.edgeVerts[1] === 1,
			);
			expect(derivedIdx).toBeGreaterThanOrEqual(0);
			// Cross-edge handle owned by the derived vertex at (50,0).
			subdivided.vertices[derivedIdx].handles = { 99: { x: 55, y: 15 } };
			initMesh({
				...base,
				vertices: subdivided.vertices,
				faces: subdivided.faces,
			});

			// Drag the derived vertex from world(50,0) to world(70,0) along the
			// bottom edge: screen(450,300) -> screen(470,300).
			tool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(470, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(470, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			// findClosestCurveT projects by sampling, so allow sub-pixel slack.
			expect(vertices[derivedIdx].x).toBeCloseTo(70, 1);
			expect(vertices[derivedIdx].y).toBeCloseTo(0, 6);
			// The handle followed the slide, keeping its (+5, +15) offset.
			expect(
				vertices[derivedIdx].handles[99].x - vertices[derivedIdx].x,
			).toBeCloseTo(5, 6);
			expect(vertices[derivedIdx].handles[99].y).toBeCloseTo(15, 6);
		});

		it("should keep an explicit vertex's handles on their neighbors on Alt+drag", () => {
			initMesh(makeMesh());

			// Alt+drag corner vertex 2 (world(100,100) -> screen(500,200)).
			tool.onPointerDown(
				ev(500, 200, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// First move gets the pointer clear of the vertex (world(160,100)).
			tool.onPointerMove(
				ev(560, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Second move: 80px out from the vertex, still at angle 0.
			tool.onPointerMove(
				ev(580, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(580, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			// The vertex itself never moves during a fan drag.
			expect(vertices[2].x).toBeCloseTo(100, 6);
			expect(vertices[2].y).toBeCloseTo(100, 6);
			// Each handle keeps its own neighbor's direction and takes the
			// pointer's distance (80). The fan turns only by how far the pointer
			// swung from where it first cleared the vertex — here, not at all.
			expect(vertices[2].handles[1].x).toBeCloseTo(100, 6);
			expect(vertices[2].handles[1].y).toBeCloseTo(20, 6);
			expect(vertices[2].handles[3].x).toBeCloseTo(20, 6);
			expect(vertices[2].handles[3].y).toBeCloseTo(100, 6);
		});

		it("should line a derived vertex's handles up with the pointer on Alt+drag", () => {
			const base = makeMesh();
			const subdivided = subdivideWarpFace(
				base.vertices,
				base.faces,
				0,
				0.5,
				0.5,
			);
			expect(subdivided).not.toBeNull();
			if (!subdivided) return;
			const derivedIdx = subdivided.vertices.findIndex(
				(v) =>
					v.positionSource?.edgeVerts[0] === 0 &&
					v.positionSource.edgeVerts[1] === 1,
			);
			expect(derivedIdx).toBeGreaterThanOrEqual(0);
			const before = { ...subdivided.vertices[derivedIdx].handles };
			initMesh({
				...base,
				vertices: subdivided.vertices,
				faces: subdivided.faces,
			});

			// Alt+drag diagonally from the derived vertex at world(50,0) =
			// screen(450,300). Its cross-edge handle starts straight up, so a 45°
			// pointer tells the two rules apart: turning the fan by how far the
			// pointer swung would leave the handle upright.
			const diag = 80 * Math.SQRT1_2;
			tool.onPointerDown(
				ev(450, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// First move gets the pointer clear of the vertex, already at 45°.
			tool.onPointerMove(
				ev(460, 290),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Second move: 80 out from the vertex, still at 45°.
			tool.onPointerMove(
				ev(450 + diag, 300 - diag),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(450 + diag, 300 - diag),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const after = (update.updates as MeshArtObject).vertices[derivedIdx]
				.handles;
			const rebuilt = Object.entries(after).filter(
				([slot, handle]) =>
					before[Number(slot)]?.x !== handle.x ||
					before[Number(slot)]?.y !== handle.y,
			);
			// The handles running along the edge are owned by its root curve; the
			// fan rebuilds the ones that leave the edge.
			expect(rebuilt.length).toBeGreaterThanOrEqual(1);
			for (const [, handle] of rebuilt) {
				expect(handle.x).toBeCloseTo(50 + diag, 6);
				expect(Math.abs(handle.y)).toBeCloseTo(diag, 6);
			}
		});

		it("should drag every Shift+clicked cage vertex by one shared delta", () => {
			initMesh(makeMesh());

			// Select vertex 0 (world(0,0) -> screen(400,300)), then add vertex 2
			// (world(100,100) -> screen(500,200)) with Shift.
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
			tool.onPointerDown(
				ev(500, 200, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 200, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Drag vertex 2 by (+30, 0) in world: screen(500,200) -> (530,200).
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(530, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(530, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			// Both selected vertices moved by the same delta; the rest stayed.
			expect(vertices[2].x).toBeCloseTo(130, 6);
			expect(vertices[2].y).toBeCloseTo(100, 6);
			expect(vertices[0].x).toBeCloseTo(30, 6);
			expect(vertices[0].y).toBeCloseTo(0, 6);
			expect(vertices[1].x).toBeCloseTo(100, 6);
			expect(vertices[3].x).toBeCloseTo(0, 6);
		});

		it("should select the cage vertices inside a marquee", () => {
			ctx.pathEditGetSelectionMode.mockReturnValue("rectangle");
			initMesh(makeMesh());

			// Marquee over the right half of the cage: world(50,-10)-(150,110)
			// -> screen(450,310) to (550,190). Catches vertices 1 and 2.
			tool.onPointerDown(
				ev(450, 310),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(550, 190),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(550, 190),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			// Dragging one of them moves the other: screen(500,200) -> (500,180)
			// is world(100,100) -> (100,120).
			tool.onPointerDown(
				ev(500, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 180),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 180),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			expect(vertices[1].y).toBeCloseTo(20, 6);
			expect(vertices[2].y).toBeCloseTo(120, 6);
			expect(vertices[0].y).toBeCloseTo(0, 6);
			expect(vertices[3].y).toBeCloseTo(100, 6);
		});

		it("should select and move an image object clicked in the vertex tool", () => {
			const image: ImageObject = {
				id: "image-1",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			const imageBounds = brandWorldBBox({
				minX: -50,
				minY: -50,
				maxX: 50,
				maxY: 50,
				width: 100,
				height: 100,
			});
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(imageBounds);
			ctx.getElement.mockReturnValue(image);

			// Click the image at world(0,0) -> screen(400,300), then drag by
			// (+40, +20) in world: screen(440,280).
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			expect(ctx.elementSelect).toHaveBeenCalledWith("image-1", imageBounds);

			tool.onPointerMove(
				ev(440, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const preview = ctx.previewDeformation.mock.calls.at(-1)?.[0][0];
			expect(preview?.elementId).toBe("image-1");
			expect(preview?.updates.transform).toMatchObject({ x: 40, y: 20 });

			tool.onPointerUp(
				ev(440, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			expect(ctx.clearDeformationPreview).toHaveBeenCalledWith(["image-1"]);
			expect(ctx.elementsMove).toHaveBeenCalledWith(["image-1"], 40, 20);
		});

		it("should show 4 corner-radius handles for a selected image and edit a single corner on drag", () => {
			const image: ImageObject = {
				id: "image-cr",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 200,
				height: 200,
			};
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.getElement.mockReturnValue(image);
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[image],
			);

			const crHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			expect(crHandles).toHaveLength(4);

			// Corner 0 = TL (-100, 100); inner bisector points down-right (+screenX, +screenY)
			const tlHandle = crHandles.find((h) => h.segmentIndex === 0)!;
			tool.onPointerDown(
				ev(tlHandle.screenX, tlHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(tlHandle.screenX + 20, tlHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(tlHandle.screenX + 20, tlHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledOnce();
			const commit = ctx.applyDeformation.mock.calls[0][0][0];
			expect(commit.elementId).toBe("image-cr");
			const updatedRadii = (commit.updates as Partial<ImageObject>)
				.cornerRadius!;
			expect(updatedRadii[0]).toBeGreaterThan(0);
			expect(updatedRadii[1]).toBe(0);
			expect(updatedRadii[2]).toBe(0);
			expect(updatedRadii[3]).toBe(0);
		});

		it("should select all 4 image corner-radius handles on body click and drag all 4 together", () => {
			const image: ImageObject = {
				id: "image-cr-all",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 200,
				height: 200,
			};
			const imageBounds = brandWorldBBox({
				minX: -100,
				minY: -100,
				maxX: 100,
				maxY: 100,
				width: 200,
				height: 200,
			});
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(imageBounds);
			ctx.getElement.mockReturnValue(image);

			// Click image body without moving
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

			const selectedCR = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);
			expect(selectedCR).toHaveLength(4);

			// Drag TL handle inward (+screenX, +screenY)
			const tlHandle = selectedCR.find((h) => h.segmentIndex === 0)!;
			tool.onPointerDown(
				ev(tlHandle.screenX, tlHandle.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(tlHandle.screenX + 20, tlHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const previewRadii = (
				ctx.previewDeformation.mock.calls.at(-1)?.[0][0]
					.updates as Partial<ImageObject>
			).cornerRadius!;
			expect(previewRadii[0]).toBeGreaterThan(0);
			expect(previewRadii[1]).toBeCloseTo(previewRadii[0], 5);
			expect(previewRadii[2]).toBeCloseTo(previewRadii[0], 5);
			expect(previewRadii[3]).toBeCloseTo(previewRadii[0], 5);

			tool.onPointerUp(
				ev(tlHandle.screenX + 20, tlHandle.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const committedRadii = (
				ctx.applyDeformation.mock.calls[0][0][0].updates as Partial<ImageObject>
			).cornerRadius!;
			expect(committedRadii[0]).toBeGreaterThan(0);
			expect(committedRadii[1]).toBeCloseTo(committedRadii[0], 5);
			expect(committedRadii[2]).toBeCloseTo(committedRadii[0], 5);
			expect(committedRadii[3]).toBeCloseTo(committedRadii[0], 5);
		});

		it("should update all 4 image corners when all 4 corner handles are selected via Shift+click, Cmd+A, or marquee", () => {
			const makeImage = (id: string): ImageObject => ({
				id,
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 200,
				height: 200,
			});

			// 1. Shift+click all 4 handles
			const img1 = makeImage("image-shift-all");
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.getElement.mockReturnValue(img1);
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[img1],
			);
			const handles1 = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius",
			);
			for (let i = 0; i < handles1.length; i++) {
				const h = handles1[i];
				tool.onPointerDown(
					ev(h.screenX, h.screenY, { shiftKey: i > 0 }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				tool.onPointerUp(
					ev(h.screenX, h.screenY, { shiftKey: i > 0 }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			const tl1 = handles1.find((h) => h.segmentIndex === 0)!;
			tool.onPointerDown(
				ev(tl1.screenX, tl1.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(tl1.screenX + 20, tl1.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(tl1.screenX + 20, tl1.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const shiftRadii = (
				ctx.applyDeformation.mock.calls.at(-1)?.[0][0]
					.updates as Partial<ImageObject>
			).cornerRadius!;
			expect(shiftRadii[0]).toBeGreaterThan(0);
			expect(shiftRadii[1]).toBeCloseTo(shiftRadii[0], 5);
			expect(shiftRadii[2]).toBeCloseTo(shiftRadii[0], 5);
			expect(shiftRadii[3]).toBeCloseTo(shiftRadii[0], 5);

			// 2. Marquee over the 4 inner corner-radius handles (not enclosing outer corners at ±100)
			const img2 = makeImage("image-marquee-all");
			ctx.getElement.mockReturnValue(img2);
			ctx.pathEditGetSelectionMode.mockReturnValue("rectangle");
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[img2],
			);
			// Handles are at ±(100 - 20/sqrt(2)) ≈ ±85.9; start at ±98 so we stay outside
			// the 8px handle hit radius while still strictly inside the outer corners (±100).
			tool.onPointerDown(
				ev(400 - 98, 300 - 98),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(400 + 98, 300 + 98),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(400 + 98, 300 + 98),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const marqueeSelected = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);
			expect(marqueeSelected).toHaveLength(4);
			const tl2 = marqueeSelected.find((h) => h.segmentIndex === 0)!;
			tool.onPointerDown(
				ev(tl2.screenX, tl2.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(tl2.screenX + 20, tl2.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(tl2.screenX + 20, tl2.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const marqueeRadii = (
				ctx.applyDeformation.mock.calls.at(-1)?.[0][0]
					.updates as Partial<ImageObject>
			).cornerRadius!;
			expect(marqueeRadii[0]).toBeGreaterThan(0);
			expect(marqueeRadii[1]).toBeCloseTo(marqueeRadii[0], 5);
			expect(marqueeRadii[2]).toBeCloseTo(marqueeRadii[0], 5);
			expect(marqueeRadii[3]).toBeCloseTo(marqueeRadii[0], 5);

			// 3. Cmd+A selects all 4 corner-radius handles and drags all 4 together
			const img3 = makeImage("image-cmda-all");
			ctx.getElement.mockReturnValue(img3);
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[img3],
			);
			tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "KeyA", ctrlKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const cmdASelected = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-radius" && cp.selected,
			);
			expect(cmdASelected).toHaveLength(4);
			const tl3 = cmdASelected.find((h) => h.segmentIndex === 0)!;
			tool.onPointerDown(
				ev(tl3.screenX, tl3.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(tl3.screenX + 20, tl3.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(tl3.screenX + 20, tl3.screenY + 20),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const cmdARadii = (
				ctx.applyDeformation.mock.calls.at(-1)?.[0][0]
					.updates as Partial<ImageObject>
			).cornerRadius!;
			expect(cmdARadii[0]).toBeGreaterThan(0);
			expect(cmdARadii[1]).toBeCloseTo(cmdARadii[0], 5);
			expect(cmdARadii[2]).toBeCloseTo(cmdARadii[0], 5);
			expect(cmdARadii[3]).toBeCloseTo(cmdARadii[0], 5);
		});

		it("should expose and drag a superellipse-k handle on a rounded image corner", () => {
			const image: ImageObject = {
				id: "image-k",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 200,
				height: 200,
				cornerRadius: [40, 0, 0, 0],
			};
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.getElement.mockReturnValue(image);
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[image],
			);

			const kHandles = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.type === "corner-superellipse-k",
			);
			expect(kHandles).toHaveLength(1);
			const tlK = kHandles[0];

			tool.onPointerDown(
				ev(tlK.screenX, tlK.screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			// Drag outward toward TL vertex (-screenX, -screenY) to increase k toward squircle
			tool.onPointerMove(
				ev(tlK.screenX - 15, tlK.screenY - 15),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(tlK.screenX - 15, tlK.screenY - 15),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.applyDeformation).toHaveBeenCalledOnce();
			const commit = ctx.applyDeformation.mock.calls[0][0][0];
			const updatedNs = (commit.updates as Partial<ImageObject>)
				.cornerSuperellipseN!;
			expect(updatedNs[0]).toBeGreaterThan(2);
			expect(updatedNs[1]).toBe(2);
		});

		it("should deselect a selected image when clicking empty space", () => {
			const image: ImageObject = {
				id: "image-deselect",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[image],
			);
			expect(
				getControlPoints(ctx, HANDLES_KEY).filter(
					(cp) => cp.type === "corner-radius",
				),
			).toHaveLength(4);

			// Click empty space away from the image
			tool.onPointerDown(
				ev(50, 50),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(50, 50),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.selectionClear).toHaveBeenCalled();
			expect(getControlPoints(ctx, HANDLES_KEY)).toHaveLength(0);
		});

		it("should preserve selected image corner handles across interrupt/restore", () => {
			const image: ImageObject = {
				id: "image-interrupt",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			tool.initWithSelectedPaths(
				[],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
				[],
				[image],
			);

			const saved = tool.saveInterruptibleState();
			tool.onCancel();
			tool.restoreFromInterrupt(saved);
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			ctx.getElement.mockReturnValue(image);
			tool.refreshUI();

			expect(
				getControlPoints(ctx, HANDLES_KEY).filter(
					(cp) => cp.type === "corner-radius",
				),
			).toHaveLength(4);
		});

		it("should preview an image in a rotated container moving with the pointer", () => {
			const image: ImageObject = {
				id: "image-1",
				type: "image",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			};
			const ancestorT = { ...createIdentityTransform(), rotation: Math.PI / 2 };
			ctx.getCurrentLayerId.mockReturnValue("layer-1");
			ctx.findLeafElementAtPoint.mockReturnValue(image);
			ctx.getBounds.mockReturnValue(
				brandWorldBBox({
					minX: -50,
					minY: -50,
					maxX: 50,
					maxY: 50,
					width: 100,
					height: 100,
				}),
			);
			ctx.getElement.mockReturnValue(image);
			ctx.getAncestorTransform.mockReturnValue(ancestorT);

			// Drag by (+40, +20) in world.
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(440, 280),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const preview = ctx.previewDeformation.mock.calls.at(-1)?.[0][0];
			const moved = composeTransforms(ancestorT, preview!.updates.transform!);
			expect(moved.x).toBeCloseTo(40);
			expect(moved.y).toBeCloseTo(20);
		});

		it("should return a promoted cage vertex to derived on Delete", () => {
			const base = makeMesh();
			const cut = subdivideWarpFace(base.vertices, base.faces, 0, 0.4, 0, {
				u: true,
			});
			expect(cut).not.toBeNull();
			if (!cut) return;
			const promoted = promoteWarpVertexToExplicit(
				cut.vertices,
				cut.faces,
				cut.centerIdx,
			);
			expect(promoted).not.toBeNull();
			if (!promoted) return;
			initMesh({ ...base, vertices: promoted, faces: cut.faces });

			// Select the promoted vertex at world(40,0) -> screen(440,300).
			tool.onPointerDown(
				ev(440, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(440, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const handled = tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "Delete" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			expect(ctx.applyDeformation).toHaveBeenCalledTimes(1);
			const [update] = ctx.applyDeformation.mock.calls[0][0];
			const vertices = (update.updates as MeshArtObject).vertices;
			// The vertex stays on the cage, bound to the bottom edge again.
			expect(vertices).toHaveLength(promoted.length);
			expect(vertices[cut.centerIdx].positionSource?.edgeVerts).toEqual([0, 1]);
			expect(vertices[cut.centerIdx].y).toBeCloseTo(0, 6);
		});

		it("should not stir the cage when a second vertex joins the same root edge", () => {
			let mesh = makeEditedCage();
			initMesh(mesh);

			// Two double-clicks on the bottom root edge, at 30% and 60% along it.
			for (const t of [0.3, 0.6]) {
				const curve = getEffectiveMeshEdgeCurve(
					mesh.vertices,
					mesh.faces,
					0,
					1,
				);
				const at = evalCubicBezier(curve[0], curve[1], curve[2], curve[3], t);
				const before = mesh.vertices.map((v) => ({ ...v }));
				ctx.applyDeformation.mockClear();
				tool.onDoubleClick(
					ev(400 + at.x, 300 - at.y),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(ctx.applyDeformation, `insert at ${t}`).toHaveBeenCalledTimes(1);
				const [update] = ctx.applyDeformation.mock.calls[0][0];
				mesh = { ...mesh, ...(update.updates as MeshArtObject) };
				// Every vertex that was already there keeps its place. The cage
				// is stored to two decimals, so settling it moves things by that
				// much and no more.
				for (let vi = 0; vi < before.length; vi++) {
					expect(
						mesh.vertices[vi].x,
						`insert at ${t}, vertex ${vi}`,
					).toBeCloseTo(before[vi].x, 2);
					expect(
						mesh.vertices[vi].y,
						`insert at ${t}, vertex ${vi}`,
					).toBeCloseTo(before[vi].y, 2);
				}
			}
		});

		it("should refuse deleting one of the four protected corner vertices", () => {
			initMesh(makeMesh());

			// Click vertex 0 (world(0,0) -> screen(400,300)) to select it.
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

			const handled = tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "Delete" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(false);
			expect(ctx.applyDeformation).not.toHaveBeenCalled();
		});

		describe("inserting on every cage edge", () => {
			it("should keep a quad grid over an axis-aligned source grid", () => {
				for (const cage of casesToInsertOn()) {
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						expect(updated, edge.label).toBeDefined();
						if (!updated) continue;
						expect(cageProblems(updated), edge.label).toEqual([]);
					}
				}
			});

			it("should leave the cage's outline untouched", () => {
				for (const cage of casesToInsertOn()) {
					const warpBefore = createMeshWarpSampler(cage.vertices, cage.faces);
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						if (!updated) continue;
						const warpAfter = createMeshWarpSampler(
							updated.vertices,
							updated.faces,
						);
						for (let t = 0; t <= 100; t += 10) {
							for (const p of [
								{ x: t, y: 0 },
								{ x: t, y: 100 },
								{ x: 0, y: t },
								{ x: 100, y: t },
							]) {
								const a = warpBefore(p);
								const b = warpAfter(p);
								expect(b.x, `${edge.label} (${p.x},${p.y})`).toBeCloseTo(
									a.x,
									6,
								);
								expect(b.y, `${edge.label} (${p.x},${p.y})`).toBeCloseTo(
									a.y,
									6,
								);
							}
						}
					}
				}
			});

			it("should move the interior no further than a straight cut line forces", () => {
				// A cut line is created straight (the implicit 1/3 handles), so
				// where the patch it splits was curved, the surface shifts by up to
				// this much. Everything else about the cage is preserved exactly.
				const CUT_INTERIOR_TOLERANCE = 2.4;
				let worst = 0;
				for (const cage of casesToInsertOn()) {
					const warpBefore = createMeshWarpSampler(cage.vertices, cage.faces);
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						if (!updated) continue;
						const warpAfter = createMeshWarpSampler(
							updated.vertices,
							updated.faces,
						);
						for (let x = 5; x < 100; x += 5) {
							for (let y = 5; y < 100; y += 5) {
								const a = warpBefore({ x, y });
								const b = warpAfter({ x, y });
								worst = Math.max(worst, Math.hypot(a.x - b.x, a.y - b.y));
							}
						}
					}
				}
				expect(worst).toBeLessThanOrEqual(CUT_INTERIOR_TOLERANCE);
			});

			it("should place the clicked vertex where it was clicked, as an explicit one", () => {
				for (const cage of casesToInsertOn()) {
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						if (!updated) continue;
						const added = updated.vertices.slice(cage.vertices.length);
						const placed = added.filter((v) => v.positionSource == null);
						// Exactly one vertex is the user's; the rest ride their edges.
						expect(placed, edge.label).toHaveLength(1);
						expect(
							Math.hypot(placed[0].x - edge.at.x, placed[0].y - edge.at.y),
							edge.label,
						).toBeLessThan(1);
					}
				}
			});

			it("should run the new cut clean across the cage in source space", () => {
				for (const cage of casesToInsertOn()) {
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						if (!updated) continue;
						const added = updated.vertices.slice(cage.vertices.length);
						// The cut is one straight source-space line: every vertex it
						// created shares the coordinate the line runs at.
						const sameX = added.every(
							(v) => Math.abs(v.src.x - added[0].src.x) < 1e-6,
						);
						const sameY = added.every(
							(v) => Math.abs(v.src.y - added[0].src.y) < 1e-6,
						);
						expect(
							sameX || sameY,
							`${edge.label}: ${JSON.stringify(added.map((v) => v.src))}`,
						).toBe(true);
					}
				}
			});

			it("should let the cut's derived vertices follow a corner while the clicked one stays", () => {
				for (const cage of casesToInsertOn()) {
					for (const edge of edgesOf(cage)) {
						const updated = insertOnEdge(cage, edge);
						if (!updated) continue;
						const added = updated.vertices.slice(cage.vertices.length);
						const placedIdx = updated.vertices.findIndex(
							(v, i) => i >= cage.vertices.length && v.positionSource == null,
						);
						const placedBefore = { ...updated.vertices[placedIdx] };
						const derivedBefore = added
							.filter((v) => v.positionSource != null)
							.map((v) => ({ ...v }));

						// Pull a corner out and settle the cage.
						updated.vertices[2] = {
							...updated.vertices[2],
							x: updated.vertices[2].x + 60,
							y: updated.vertices[2].y + 40,
						};
						syncDerivedVertices(updated.vertices, updated.faces);

						const placedAfter = updated.vertices[placedIdx];
						expect(placedAfter.x, edge.label).toBeCloseTo(placedBefore.x, 6);
						expect(placedAfter.y, edge.label).toBeCloseTo(placedBefore.y, 6);
						// Every derived vertex the cut created is bound to an edge, so
						// it must still sit on the curve that edge now traces.
						for (const vertex of updated.vertices) {
							const source = vertex.positionSource;
							if (!source) continue;
							const curve = getEffectiveMeshEdgeCurve(
								updated.vertices,
								updated.faces,
								source.edgeVerts[0],
								source.edgeVerts[1],
							);
							const onCurve = evalCubicBezier(
								curve[0],
								curve[1],
								curve[2],
								curve[3],
								source.t,
							);
							expect(
								Math.hypot(vertex.x - onCurve.x, vertex.y - onCurve.y),
								edge.label,
							).toBeLessThan(1e-6);
						}
						// The corner move actually did something to them.
						expect(derivedBefore.length, edge.label).toBeGreaterThan(0);
					}
				}
			});

			/** A plain cage and a bent, already-cut one. */
			function casesToInsertOn(): MeshArtObject[] {
				const plain = makeMesh();

				const bentBase = makeMesh();
				bentBase.vertices[0].handles[1] = { x: 30, y: -25 };
				bentBase.vertices[1].handles[0] = { x: 70, y: -25 };
				bentBase.vertices[2] = { ...bentBase.vertices[2], x: 130, y: 120 };
				const grid = subdivideWarpFace(
					bentBase.vertices,
					bentBase.faces,
					0,
					0.5,
					0.5,
				);
				if (!grid) throw new Error("failed to build the cut cage");
				const bent = {
					...bentBase,
					vertices: grid.vertices,
					faces: grid.faces,
				};

				return [plain, bent];
			}

			/** Every distinct cage edge, with the world point at its middle. */
			function edgesOf(
				mesh: MeshArtObject,
			): Array<{ label: string; at: { x: number; y: number } }> {
				const edges: Array<{ label: string; at: { x: number; y: number } }> =
					[];
				const seen = new Set<string>();
				for (const face of mesh.faces) {
					for (let e = 0; e < face.verts.length; e++) {
						const i = face.verts[e];
						const j = face.verts[(e + 1) % face.verts.length];
						const key = [i, j].sort((a, b) => a - b).join(":");
						if (seen.has(key)) continue;
						seen.add(key);
						const curve = getEffectiveMeshEdgeCurve(
							mesh.vertices,
							mesh.faces,
							i,
							j,
						);
						edges.push({
							label: `${mesh.vertices.length}-vertex cage, edge ${i}->${j}`,
							at: evalCubicBezier(curve[0], curve[1], curve[2], curve[3], 0.5),
						});
					}
				}
				return edges;
			}

			/** Double-click the middle of an edge and return the cage it produced. */
			function insertOnEdge(
				mesh: MeshArtObject,
				edge: { at: { x: number; y: number } },
			): MeshArtObject | undefined {
				ctx.applyDeformation.mockClear();
				tool = new PathEditTool(ctx);
				initMesh(structuredClone(mesh));
				// world(x,y) -> screen(400+x, 300-y) at testViewport.
				tool.onDoubleClick(
					ev(400 + edge.at.x, 300 - edge.at.y),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				if (ctx.applyDeformation.mock.calls.length !== 1) return undefined;
				const [update] = ctx.applyDeformation.mock.calls[0][0];
				return update.updates as MeshArtObject;
			}

			/** Everything the cage promises about itself, as a list of breakages. */
			function cageProblems(mesh: MeshArtObject): string[] {
				const problems: string[] = [];
				for (const face of mesh.faces) {
					if (face.type !== "quad") {
						problems.push(`face ${JSON.stringify(face.verts)} is not a quad`);
					}
					const xs = new Set(
						face.verts.map((vi) => Math.round(mesh.vertices[vi].src.x * 1e6)),
					);
					const ys = new Set(
						face.verts.map((vi) => Math.round(mesh.vertices[vi].src.y * 1e6)),
					);
					if (xs.size !== 2 || ys.size !== 2) {
						problems.push(
							`face ${JSON.stringify(face.verts)} is not a source-space rectangle`,
						);
					}
				}
				for (let vi = 0; vi < mesh.vertices.length; vi++) {
					for (const ni of getVertexNeighbors(mesh.faces, vi)) {
						const a = mesh.vertices[vi].src;
						const b = mesh.vertices[ni].src;
						if (Math.abs(a.x - b.x) > 1e-6 && Math.abs(a.y - b.y) > 1e-6) {
							problems.push(`${vi} and ${ni} join across the source grid`);
						}
					}
					const source = mesh.vertices[vi].positionSource;
					if (source && !mesh.vertices[source.edgeVerts[1]]) {
						problems.push(`${vi} is bound to a vertex that is gone`);
					}
				}
				return problems;
			}
		});
	});

	describe("Segment bend drag", () => {
		function drag(from: [number, number], to: [number, number]) {
			tool.onPointerDown(
				ev(...from),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(...to),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(...to),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		it("should bend the grabbed segment so its curve passes through the pointer", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// Grab the middle of the first segment at world(50,0), pull to (50,20)
			drag([450, 300], [450, 280]);

			const segments = getCommittedSegments(ctx, "path-1")!;
			expect(segments).toHaveLength(2);
			const [seg0, seg1] = segments;
			expect(seg0.start).toEqual({ x: 0, y: 0 });
			expect(seg0.end).toEqual({ x: 100, y: 0 });
			// At t=0.5 both control points carry the same weight (3/8), so the
			// pull is shared evenly: cp.y = 20 * 0.375 / (2 * 0.375^2)
			expect(seg0.cp1.y).toBeCloseTo(26.667, 2);
			expect(seg0.cp2.y).toBeCloseTo(26.667, 2);
			// The curve point at t=0.5 lands on the pointer
			expect(0.375 * seg0.cp1.y + 0.375 * seg0.cp2.y).toBeCloseTo(20, 5);
			expect(seg1.cp1).toEqual({ x: 0, y: 0 });
			expect(seg1.cp2).toEqual({ x: 0, y: 0 });
			expect(seg1.end).toEqual({ x: 200, y: 0 });
		});

		it("should keep the anchor between two curved segments smooth", () => {
			const path = cloneTestPath();
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// Grab the first segment near world(50,0), pull to (50,20)
			drag([450, 300], [450, 280]);

			const [seg0, seg1] = getCommittedSegments(ctx, "path-1")!;
			// seg1.cp1 sits 33 away from anchor (100,0): it turns to keep pointing
			// opposite to seg0.cp2, and stays 33 away
			expect(seg0.cp2.y).toBeGreaterThan(0);
			const bentLength = Math.hypot(seg0.cp2.x, seg0.cp2.y);
			expect(seg1.cp1.x).toBeCloseTo((-seg0.cp2.x * 33) / bentLength, 5);
			expect(seg1.cp1.y).toBeCloseTo((-seg0.cp2.y * 33) / bentLength, 5);
			expect(seg1.cp2).toEqual({ x: -34, y: 0 });
		});

		it("should bend the closing segment of a closed path", () => {
			const path = makeClosedTriangle("path-c");
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// The closing segment runs (0,100) -> (0,0); grab world(0,50), pull to (-20,50)
			drag([400, 250], [380, 250]);

			const segments = getCommittedSegments(ctx, "path-c")!;
			expect(segments).toHaveLength(3);
			expect(segments[2].cp1.x).toBeCloseTo(-26.667, 2);
			expect(segments[2].cp2.x).toBeCloseTo(-26.667, 2);
			expect(segments[2].end).toEqual({ x: 0, y: 0 });
			expect(segments[2].isClosed).toBe(true);
			expect(segments[0].start).toEqual({ x: 0, y: 0 });
		});

		it("should still move the whole path when dragging its face away from the edges", () => {
			const path = makeClosedTriangle("path-c");
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);
			ctx.findPathAtPoint.mockReturnValue(path);

			// world(20,20) is inside the triangle, 20 units from every edge
			drag([420, 280], [430, 270]);

			const segments = getCommittedSegments(ctx, "path-c")!;
			expect(segments[0].start).toEqual({ x: 10, y: 10 });
			expect(segments[0].end).toEqual({ x: 110, y: 10 });
			expect(segments[0].cp1).toEqual({ x: 0, y: 0 });
		});

		it("should not commit anything when the pointer is released without moving", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			drag([450, 300], [450, 300]);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});
	});

	describe("Inserting an anchor by double-click", () => {
		function doubleClick(screenX: number, screenY: number) {
			tool.onDoubleClick(
				ev(screenX, screenY),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		it("should split the segment under the cursor into two at that point", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(50,0) is the middle of the first segment
			doubleClick(450, 300);

			expect(ctx.pathUpdate).toHaveBeenCalledTimes(1);
			const [pathId, segments] = ctx.pathUpdate.mock.calls[0];
			expect(pathId).toBe("path-1");
			expect(segments).toHaveLength(3);
			expect(segments[0].end).toEqual({ x: 50, y: 0 });
			expect(segments[1].end).toEqual({ x: 100, y: 0 });
			expect(segments[2].end).toEqual({ x: 200, y: 0 });
		});

		it("should keep the curve shape by splitting the control points", () => {
			const path = cloneTestPath();
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// seg0 runs (0,0)-(33,0)-(66,0)-(100,0); its midpoint sits near x=50
			doubleClick(450, 300);

			const [, segments] = ctx.pathUpdate.mock.calls[0];
			expect(segments).toHaveLength(3);
			// De Casteljau at t≈0.5: left cp1 = 33*t, right cp2 = 66+34*t - 100
			expect(Math.abs(segments[0].end.x - 50)).toBeLessThan(1);
			expect(Math.abs(segments[0].cp1.x - 16.5)).toBeLessThan(1);
			expect(Math.abs(segments[1].cp2.x - -17)).toBeLessThan(1);
			expect(segments[1].cp1.x).toBeGreaterThan(0);
			expect(segments[0].cp2.x).toBeLessThan(0);
		});

		it("should keep the path closed when inserting on its closing segment", () => {
			const path = makeClosedTriangle("path-c");
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// The closing segment runs (0,100) -> (0,0); world(0,50) is its middle
			doubleClick(400, 250);

			const [, segments] = ctx.pathUpdate.mock.calls[0];
			expect(segments).toHaveLength(4);
			expect(segments[2].end).toEqual({ x: 0, y: 50 });
			expect(segments[2].isClosed).toBeUndefined();
			expect(segments[3].end).toEqual({ x: 0, y: 0 });
			expect(segments[3].isClosed).toBe(true);
		});

		it("should select only the inserted anchor", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);
			ctx.getPathById.mockImplementation(() => ({
				...path,
				segments: ctx.pathUpdate.mock.calls[0][1],
			}));

			doubleClick(450, 300);

			const selected = getControlPoints(ctx, HANDLES_KEY).filter(
				(cp) => cp.selected,
			);
			expect(selected).toHaveLength(1);
			expect(selected[0].segmentIndex).toBe(0);
			expect(selected[0].pointType).toBe("end");
			expect(selected[0].worldX).toBe(50);
		});

		it("should not insert an anchor when double-clicking an existing anchor", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(100,0) is the middle anchor
			doubleClick(500, 300);

			expect(ctx.pathUpdate).not.toHaveBeenCalled();
		});

		it("should not insert an anchor when double-clicking away from any path", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			doubleClick(450, 400);

			expect(ctx.pathUpdate).not.toHaveBeenCalled();
		});
	});

	describe("cutting a path", () => {
		/** alt+shift-click at a screen point, the cut shortcut. */
		function cutClick(screenX: number, screenY: number) {
			tool.onPointerDown(
				ev(screenX, screenY, { altKey: true, shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		it("should split an open path into two elements when cutting inside a segment", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(50,0) is the middle of the first segment
			cutClick(450, 300);

			expect(ctx.replacePathWithPaths).toHaveBeenCalledTimes(1);
			const [pathId, runs] = ctx.replacePathWithPaths.mock.calls[0];
			expect(pathId).toBe("path-1");
			expect(runs).toHaveLength(2);
			expect(runs[0].segments.at(-1)?.end).toEqual({ x: 50, y: 0 });
			expect(runs[1].segments[0].start).toEqual({ x: 50, y: 0 });
			expect(runs[1].segments.at(-1)?.end).toEqual({ x: 200, y: 0 });
			expect(runs[0].end).toBeCloseTo(0.25);
			expect(runs[1].start).toBeCloseTo(0.25);
		});

		it("should split an open path into two elements when cutting at an anchor", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(100,0) is the middle anchor
			cutClick(500, 300);

			expect(ctx.replacePathWithPaths).toHaveBeenCalledTimes(1);
			const [, runs] = ctx.replacePathWithPaths.mock.calls[0];
			expect(runs).toHaveLength(2);
			expect(runs[0].segments.at(-1)?.end).toEqual({ x: 100, y: 0 });
			expect(runs[1].segments[0].start).toEqual({ x: 100, y: 0 });
		});

		it("should leave a closed path as one open element ending where it was cut", () => {
			const path = makeClosedTriangle("path-c");
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(50,0) is the middle of the bottom edge
			cutClick(450, 300);

			expect(ctx.replacePathWithPaths).not.toHaveBeenCalled();
			expect(ctx.pathUpdate).toHaveBeenCalledTimes(1);
			const [pathId, segments] = ctx.pathUpdate.mock.calls[0];
			expect(pathId).toBe("path-c");
			expect(segments[0].start).toEqual({ x: 50, y: 0 });
			expect(segments.at(-1)?.end).toEqual({ x: 50, y: 0 });
			expect(segments.some((s: PathSegment) => s.isClosed)).toBe(false);
		});

		it("should not cut at the endpoint of an open path", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);

			// world(0,0) is the first anchor, with nothing before it to separate
			cutClick(400, 300);

			expect(ctx.replacePathWithPaths).not.toHaveBeenCalled();
			expect(ctx.pathUpdate).not.toHaveBeenCalled();
		});

		it("should cut on a plain click while cut mode is on, then leave the mode", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);
			ctx.pathEditGetMode.mockReturnValue("cut");

			tool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.replacePathWithPaths).toHaveBeenCalledTimes(1);
			expect(ctx.pathEditSetMode.mock.calls.at(-1)?.[0]).toBe("edit");
		});

		it("should keep alt-click on an anchor building a tangent instead of cutting", () => {
			const path = makeStraightPath("path-1", [0, 100, 200]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path, ancestorTransform: null },
			]);
			ctx.getPathById.mockReturnValue(path);
			tool.initWithSelectedPaths(
				[path],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			tool.onPointerDown(
				ev(500, 300, { altKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.replacePathWithPaths).not.toHaveBeenCalled();
		});
	});

	describe("sculpting a path", () => {
		// world x/y -50..50 -> screen x 350..450, y 250..350
		const square = (): Path => createFilledRect(-50, -50, 100, 100);

		beforeEach(() => {
			ctx.pathEditGetMode.mockReturnValue("sculpt");
		});

		it("should grow the path by a stroke that starts inside it", () => {
			initPaths([square()]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const segments = sculptedSegments("test-filled-rect");
			// screen(480,300) -> world(80,0), outside the square before the stroke
			expect(isPointInPath(80, 0, { segments })).toBe(true);
			expect(isPointInPath(0, 0, { segments })).toBe(true);
		});

		it("should carve the path by a stroke that starts outside it", () => {
			initPaths([square()]);

			drawStroke([
				[500, 280],
				[420, 295],
				[420, 305],
				[500, 320],
			]);

			const segments = sculptedSegments("test-filled-rect");
			// screen(440,300) -> world(40,0), inside the square before the stroke
			expect(isPointInPath(40, 0, { segments })).toBe(false);
			expect(isPointInPath(-30, 0, { segments })).toBe(true);
		});

		it("should draw the stroke instead of moving an anchor it starts on", () => {
			initPaths([square()]);

			// screen(449,251) is within reach of the corner anchor at screen(450,250)
			drawStroke([
				[449, 251],
				[500, 230],
				[500, 290],
				[440, 290],
			]);

			expect(ctx.batchPathUpdate).toHaveBeenCalledTimes(1);
			const segments = sculptedSegments("test-filled-rect");
			// screen(480,270) -> world(80,30)
			expect(isPointInPath(80, 30, { segments })).toBe(true);
		});

		it("should reshape a moved path where the stroke crosses it on screen", () => {
			// Shifted 100 to the right: world x 50..150 -> screen x 450..550
			initPaths([
				{
					...square(),
					transform: { ...createIdentityTransform(), x: 100 },
				},
			]);

			drawStroke([
				[500, 300],
				[600, 280],
				[600, 320],
				[510, 310],
			]);

			const segments = sculptedSegments("test-filled-rect");
			// screen(580,300) -> world(180,0) -> the path's own (80,0)
			expect(isPointInPath(80, 0, { segments })).toBe(true);
			expect(isPointInPath(180, 0, { segments })).toBe(false);
		});

		it("should grow only the path the stroke starts in when several are selected", () => {
			// world x 60..160 -> screen x 460..560
			const neighbour = { ...createFilledRect(60, -50, 100, 100), id: "b" };
			initPaths([square(), neighbour]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const batch = ctx.batchPathUpdate.mock.calls[0][0];
			expect(batch.map(([id]) => id)).toEqual(["test-filled-rect"]);
		});

		it("should leave the path as it is when the stroke never crosses its outline", () => {
			initPaths([square()]);

			drawStroke([
				[390, 290],
				[410, 290],
				[410, 310],
			]);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
			expect(ctx.eraseElement).not.toHaveBeenCalled();
		});

		it("should reshape a filled open path as the region its joined ends enclose, and close it", () => {
			// Three sides of the square: the fourth is the line joining its ends
			const openSquare = {
				...square(),
				segments: square().segments.slice(0, 3),
			};
			initPaths([openSquare]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const segments = sculptedSegments("test-filled-rect");
			expect(isPointInPath(80, 0, { segments })).toBe(true);
			expect(isPointInPath(0, 0, { segments })).toBe(true);
			expect(segments.at(-1)?.isClosed).toBe(true);
		});

		it("should keep an open path without a fill open", () => {
			initPaths([
				{ ...square(), filters: [], segments: square().segments.slice(0, 3) },
			]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const segments = sculptedSegments("test-filled-rect");
			expect(segments.length).toBeGreaterThan(3);
			expect(segments.some((segment) => segment.isClosed)).toBe(false);
		});

		it("should keep an open path open when its fill is turned off", () => {
			const filled = square();
			initPaths([
				{
					...filled,
					filters: filled.filters?.map((filter) => ({
						...filter,
						enabled: false,
					})),
					segments: filled.segments.slice(0, 3),
				},
			]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const segments = sculptedSegments("test-filled-rect");
			expect(segments.some((segment) => segment.isClosed)).toBe(false);
		});

		it("should move the width profile along with the reshaped path", () => {
			initPaths([
				{
					...square(),
					filters: [],
					segments: square().segments.slice(0, 3),
					strokeWidths: [{ t: 0.5, side1: 0.5, side2: 0.5 }],
				},
			]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			const [pathId, profiles] = ctx.updateElement.mock.calls[0];
			expect(pathId).toBe("test-filled-rect");
			expect(profiles).toMatchObject({
				strokeWidths: [{ side1: 0.5, side2: 0.5 }],
			});
		});

		it("should show the stroke smoothed as the pen tool smooths it while dragging", () => {
			ctx.getStrokeSmoothing.mockReturnValue({
				stabilization: 1,
				smoothingMethod: "pulled-string",
			});
			initPaths([square()]);
			// A zigzag 10 px either side of screen y=300 (world y=0)
			const zigzag = Array.from(
				{ length: 30 },
				(_, index): [number, number] => [
					400 + index * 5,
					300 + (index % 2 === 0 ? -10 : 10),
				],
			);

			const [first, ...rest] = zigzag;
			tool.onPointerDown(
				ev(first[0], first[1]),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			for (const [x, y] of rest) {
				tool.onPointerMove(
					ev(x, y),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}

			const stroke = lastOverlayCall(ctx, HANDLES_KEY)?.primitives.find(
				(primitive) => primitive.kind === "polyline",
			);
			const points = stroke?.kind === "polyline" ? stroke.points : [];
			expect(points.length).toBeGreaterThan(1);
			const middle = points.slice(2, -2);
			expect(Math.max(...middle.map(({ y }) => Math.abs(y)))).toBeLessThan(10);
		});

		it("should select another path clicked without moving", () => {
			initPaths([square()]);
			const other = { ...createFilledRect(100, -50, 100, 100), id: "other" };
			ctx.findPathAtPoint.mockReturnValue(other);
			ctx.pathSelect.mockClear();

			// screen(550,300) -> world(150,0), inside the other path
			tool.onPointerDown(
				ev(550, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(550, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathSelect.mock.calls.at(-1)?.[0]).toBe("other");
			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
			// The next drag sculpts the newly selected path
			ctx.findPathAtPoint.mockReturnValue(null);
			drawStroke([
				[550, 300],
				[650, 280],
				[650, 320],
				[560, 310],
			]);
			expect(ctx.batchPathUpdate.mock.calls[0][0].map(([id]) => id)).toEqual([
				"other",
			]);
		});

		it("should add another path to the selection on a shift+click", () => {
			initPaths([square()]);
			const other = { ...createFilledRect(100, -50, 100, 100), id: "other" };
			ctx.findPathAtPoint.mockReturnValue(other);

			tool.onPointerDown(
				ev(550, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(550, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const ids = getControlPoints(ctx, HANDLES_KEY).map(
				({ pathId }) => pathId,
			);
			expect(new Set(ids)).toEqual(new Set(["test-filled-rect", "other"]));
		});

		it("should select an unfilled path clicked inside its outline", () => {
			initPaths([square()]);
			const outline = {
				...createFilledRect(100, -50, 100, 100),
				id: "outline",
				filters: [],
			};
			ctx.findPathAtPoint.mockReturnValue(null);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: square(), ancestorTransform: null },
				{ path: outline, ancestorTransform: null },
			]);
			ctx.pathSelect.mockClear();

			// screen(550,300) -> world(150,0), inside the outline only
			tool.onPointerDown(
				ev(550, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(550, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathSelect.mock.calls.at(-1)?.[0]).toBe("outline");
			const ids = getControlPoints(ctx, HANDLES_KEY).map(
				({ pathId }) => pathId,
			);
			expect(new Set(ids)).toEqual(new Set(["outline"]));
		});

		it("should take a selected path out of the selection on a shift+click on its edge", () => {
			const other = { ...createFilledRect(100, -50, 100, 100), id: "other" };
			initPaths([square(), other]);
			ctx.findPathAtPoint.mockReturnValue(square());

			// screen(450,300) -> world(50,0), on the square's right edge
			tool.onPointerDown(
				ev(450, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(450, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const ids = getControlPoints(ctx, HANDLES_KEY).map(
				({ pathId }) => pathId,
			);
			expect(new Set(ids)).toEqual(new Set(["other"]));
			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		it("should not add an anchor on a double-click", () => {
			initPaths([square()]);
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: square(), ancestorTransform: null },
			]);

			// screen(450,300) -> world(50,0), on the square's right edge
			tool.onDoubleClick(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathUpdate).not.toHaveBeenCalled();
			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		it("should drop a deselected path's anchors and keep the others selected", () => {
			const other = { ...createFilledRect(100, -50, 100, 100), id: "other" };
			initPaths([square(), other]);
			ctx.findPathAtPoint.mockReturnValue(other);
			ctx.pathSelect.mockClear();

			tool.onPointerDown(
				ev(550, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(550, 300, { shiftKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.pathSelect).not.toHaveBeenCalled();
			expect(tool.getVertexSelectedElementIds()).not.toContain("other");
		});

		it("should not append a coalesced batch delivered twice", () => {
			initPaths([square()]);
			const batch = [450, 480, 500].map((x, index) => ({
				x,
				y: 280 + index * 10,
				pressure: 0.5,
				tiltX: 0,
				tiltY: 0,
				twist: 0,
				timeStamp: 10 + index,
			}));
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 300, { coalesced: batch }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const once = lastOverlayCall(ctx, HANDLES_KEY)?.primitives.find(
				(primitive) => primitive.kind === "polyline",
			);

			tool.onPointerMove(
				ev(500, 300, { coalesced: batch }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const twice = lastOverlayCall(ctx, HANDLES_KEY)?.primitives.find(
				(primitive) => primitive.kind === "polyline",
			);

			expect(twice).toEqual(once);
		});

		it("should sculpt instead of selecting when a drag starts on another path", () => {
			initPaths([square()]);
			const other = { ...createFilledRect(100, -50, 100, 100), id: "other" };
			ctx.findPathAtPoint.mockReturnValue(other);
			ctx.pathSelect.mockClear();

			// Starts on the other path, carves into the selected one
			drawStroke([
				[520, 280],
				[420, 295],
				[420, 305],
				[520, 320],
			]);

			expect(ctx.pathSelect).not.toHaveBeenCalled();
			expect(ctx.batchPathUpdate.mock.calls[0][0].map(([id]) => id)).toEqual([
				"test-filled-rect",
			]);
		});

		it("should leave the outline of an unfilled path alone when the stroke grows another", () => {
			const unfilled = { ...square(), filters: [] };
			// world x 60..160 -> screen x 460..560
			const away = {
				...createFilledRect(60, -50, 100, 100),
				id: "away",
				filters: [],
			};
			initPaths([unfilled, away]);

			// Starts inside the square, runs right of both paths' shared gap
			drawStroke([
				[420, 280],
				[440, 200],
				[380, 200],
				[380, 280],
			]);

			const ids = ctx.batchPathUpdate.mock.calls[0]?.[0].map(([id]) => id);
			expect(ids).toEqual(["test-filled-rect"]);
		});

		it("should keep the usual drags when only a locked path is selected", () => {
			ctx.isElementLocked.mockReturnValue(true);
			initPaths([square()]);

			// The press lands on empty space and starts a marquee.
			drawStroke([
				[600, 250],
				[650, 250],
				[650, 350],
			]);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
			expect(ctx.selectionClear).toHaveBeenCalled();
		});

		it("should stay in sculpt mode when a drag is cancelled", () => {
			initPaths([square()]);

			tool.onCancel();

			expect(ctx.pathEditSetMode).not.toHaveBeenCalled();
		});

		it("should leave a locked path as it is", () => {
			ctx.isElementLocked.mockReturnValue(true);
			initPaths([square()]);

			drawStroke([
				[400, 300],
				[500, 280],
				[500, 320],
				[410, 310],
			]);

			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		it("should offer the crosshair cursor only while a path it can reshape is selected", () => {
			initPaths([square()]);

			expect(tool.getCursor()).toBe("crosshair");

			ctx.isElementLocked.mockReturnValue(true);

			expect(tool.getCursor()).toBe("grab");
		});

		it("should delete the path when the stroke carves all of it away", () => {
			initPaths([square()]);

			drawStroke([
				[300, 200],
				[500, 200],
				[500, 400],
				[300, 400],
			]);

			expect(ctx.eraseElement.mock.calls[0][0]).toBe("test-filled-rect");
			expect(ctx.batchPathUpdate).not.toHaveBeenCalled();
		});

		function initPaths(paths: Path[]): void {
			tool.initWithSelectedPaths(
				paths,
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		/** Press at the first screen point, drag through the rest, release at the last. */
		function drawStroke(points: Array<[x: number, y: number]>): void {
			const [first, ...rest] = points;
			tool.onPointerDown(
				ev(first[0], first[1]),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			for (const [x, y] of rest) {
				tool.onPointerMove(
					ev(x, y),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			}
			const last = points.at(-1) ?? first;
			tool.onPointerUp(
				ev(last[0], last[1]),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		function sculptedSegments(pathId: string): PathSegment[] {
			const batch = ctx.batchPathUpdate.mock.calls[0][0];
			return batch.find(([id]) => id === pathId)?.[1] ?? [];
		}
	});

	describe("locked path exclusion", () => {
		const lockedGuide: Path = {
			...cloneTestPath(),
			id: "locked-guide",
			isGuide: true,
		};
		const unlockedPath: Path = {
			...cloneTestPath(),
			id: "unlocked-path",
			segments: [
				{
					...cloneTestPath().segments[0],
					start: { x: 100, y: 0 },
					end: { x: 200, y: 0 },
					cp1: { x: 30, y: 0 },
					cp2: { x: -30, y: 0 },
					isClosed: false,
				},
			],
		};

		it("should skip locked paths during marquee selection", () => {
			ctx.pathEditGetSelectionMode.mockReturnValue("rectangle");
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: lockedGuide, ancestorTransform: null },
				{ path: unlockedPath, ancestorTransform: null },
			]);
			ctx.isElementLocked.mockImplementation((id) => id === lockedGuide.id);

			// Drag a marquee covering both paths' anchors (world x=-10..210, y=-50..50)
			tool.onPointerDown(
				ev(350, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(650, 350),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(650, 350),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getVertexSelectedElementIds()).toEqual([unlockedPath.id]);
		});

		it("should skip locked paths during lasso selection", () => {
			ctx.pathEditGetSelectionMode.mockReturnValue("lasso");
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: lockedGuide, ancestorTransform: null },
				{ path: unlockedPath, ancestorTransform: null },
			]);
			ctx.isElementLocked.mockImplementation((id) => id === lockedGuide.id);

			tool.onPointerDown(
				ev(350, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(650, 250),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(650, 350),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(350, 350),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(350, 350),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const selected = ctx.pathEditUpdateSelectedAnchors.mock.calls.at(-1)?.[0];
			expect(selected?.map((a) => a.pathId)).not.toContain(lockedGuide.id);
			expect(selected?.map((a) => a.pathId)).toContain(unlockedPath.id);
		});

		it("should skip locked paths on Cmd+A select all", () => {
			ctx.getAllEditablePaths.mockReturnValue([
				{ path: lockedGuide, ancestorTransform: null },
				{ path: unlockedPath, ancestorTransform: null },
			]);
			ctx.isElementLocked.mockImplementation((id) => id === lockedGuide.id);

			tool.onKeyDown(
				new KeyboardEvent("keydown", { code: "KeyA", ctrlKey: true }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getVertexSelectedElementIds()).toEqual([unlockedPath.id]);
		});

		it("should drop a selected path from PathEditTool when it becomes locked and refreshUI runs", () => {
			ctx.getViewport.mockReturnValue({
				viewport: testViewport,
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			ctx.getPathById.mockImplementation((id) =>
				id === lockedGuide.id ? lockedGuide : null,
			);
			tool.initWithSelectedPaths(
				[lockedGuide],
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			ctx.isElementLocked.mockImplementation((id) => id === lockedGuide.id);
			tool.refreshUI();

			const selected = ctx.pathEditUpdateSelectedAnchors.mock.calls.at(-1)?.[0];
			expect(selected).toEqual([]);
			expect(lastOverlayCall(ctx, HANDLES_KEY)).toBeNull();
		});
	});
});

/** Hover rings drawn at a world point in the last path-edit handles overlay. */
function hoverRingsAt(
	ctx: MockToolContext,
	worldX: number,
	worldY: number,
): UIPrimitive[] {
	return (lastOverlayCall(ctx, HANDLES_KEY)?.primitives ?? []).filter(
		(p) =>
			p.kind === "circle" &&
			p.cx === worldX &&
			p.cy === worldY &&
			p.stroke?.color === UI_THEME.colors.hover,
	);
}

/** World positions of the hovered path's vertex outlines in the last overlay. */
function hoverVertexPositions(ctx: MockToolContext): number[][] {
	return (lastOverlayCall(ctx, HANDLES_KEY)?.primitives ?? []).flatMap((p) =>
		p.kind === "rect" && p.stroke?.color === UI_THEME.colors.hover
			? [[p.cx, p.cy]]
			: [],
	);
}

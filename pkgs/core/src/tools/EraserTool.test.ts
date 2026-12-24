import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../document/factory";
import { evaluateDabs } from "../renderer/canvas/02_primitives/brush/DabEvaluator";
import { readDabField } from "../renderer/canvas/02_primitives/brush/DabInstanceLayout";
import type {
	AnyArtObject,
	FillAppearance,
	Group,
	Layer,
	Path,
	StrokeAppearance,
} from "../schema";
import { flatLayerList } from "../testUtils/mockElements";
import { createMockToolContext } from "../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../testUtils/pointerEvent";
import { interpolateStrokeWidths } from "../utils/geometry/generate/strokeTessellator";
import {
	measureSegmentsLength,
	type StrokeSpan,
	strokeSpan,
} from "../utils/geometry/primitives/strokeRange";
import { EraserTool } from "./EraserTool";

// Default viewport (0,0,zoom=1), canvas 800×600:
//   screen(400,300) → world(0,0)
//   screen(500,300) → world(100,0)
//   screen(400,100) → world(0,200)

/** Straight-line path from world(0,0) to world(100,0) */
const testPath: Path = {
	id: "path-1",
	type: "path",
	opacity: 1,
	blendMode: "normal",
	filters: [
		{
			processor: "stroke",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "solid",
						color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						version: 2,
						engine: "dab",
						strokeOpacity: 1,
						paintMode: "buildup",
						properties: { size: { base: 2 } },
						randomSeed: 0,
					},
				},
			},
		} as unknown as StrokeAppearance,
	],
	segments: [
		{
			start: { x: 0, y: 0 },
			cp1: { x: 33, y: 0 },
			cp2: { x: -34, y: 0 },
			end: { x: 100, y: 0 },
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

const testLayer: Layer = {
	type: "layer",
	id: "l1",
	name: "Layer 1",
	visible: true,
	locked: false,
	opacity: 1,
	elementIds: ["path-1"],
};

function createMockOptions() {
	return {
		width: 2,
		getCurrentLayer: vi.fn<() => Layer | null>(() => null),
		getObjects: vi.fn<() => Record<string, AnyArtObject>>(() => ({})),
	};
}

describe("EraserTool", () => {
	let tool: EraserTool;
	let opts: ReturnType<typeof createMockOptions>;
	let ctx: ReturnType<typeof createMockToolContext>;

	beforeEach(() => {
		opts = createMockOptions();
		ctx = createMockToolContext({
			getCurrentLayer: opts.getCurrentLayer,
			getObjects: opts.getObjects,
		});
		tool = new EraserTool(ctx, { width: opts.width, mode: "slice" as const });
	});

	it("should have name 'eraser'", () => {
		expect(tool.name).toBe("eraser");
	});

	describe("Stroke lifecycle", () => {
		it("should start stroke on pointer down", () => {
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const stroke = tool.getCurrentStroke();
			expect(stroke).not.toBeNull();
			expect(stroke).toHaveLength(1);
			expect(stroke?.[0].x).toBeCloseTo(0);
			expect(stroke?.[0].y).toBeCloseTo(0);
		});

		it("should add points on pointer move", () => {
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
			tool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getCurrentStroke()).toHaveLength(3);
		});

		it("should follow every sample of a coalesced move in order", () => {
			tool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 300, {
					coalesced: [ev(450, 250), ev(500, 300)],
				}),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(tool.getCurrentStroke()?.map(({ x, y }) => ({ x, y }))).toEqual([
				{ x: 0, y: 0 },
				{ x: 50, y: 50 },
				{ x: 100, y: 0 },
			]);
		});

		it("should clear stroke on pointer up", () => {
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

			expect(tool.getCurrentStroke()).toBeNull();
		});

		it("should reset stroke on cancel", () => {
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

			expect(tool.getCurrentStroke()).toBeNull();
		});
	});

	describe("Erasing paths", () => {
		it("should collapse a matching-width path without cutting it", () => {
			// Setup: layer with testPath
			opts.getCurrentLayer.mockReturnValue(testLayer);
			opts.getObjects.mockReturnValue({ "path-1": testPath });

			// Stroke directly over the path: world(0,0) → world(100,0)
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
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(ctx.mockCommands.updateElement).toHaveBeenCalled();
		});

		it("should leave a guide path as it is", () => {
			opts.getCurrentLayer.mockReturnValue(testLayer);
			opts.getObjects.mockReturnValue({ "path-1": testPath });
			ctx.isElementGuide.mockReturnValue(true);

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
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(ctx.mockCommands.updateElement).not.toHaveBeenCalled();
		});

		it("should not erase and should report the attempt when the current layer is locked", () => {
			const lockedLayer: Layer = { ...testLayer, locked: true };
			const lockedCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => lockedLayer),
				getLayerList: vi.fn(() => flatLayerList([lockedLayer])),
				getObjects: vi.fn(() => ({ "path-1": testPath })),
				isCurrentLayerLocked: vi.fn(() => true),
			});
			const lockedTool = new EraserTool(lockedCtx, {
				width: opts.width,
				mode: "slice" as const,
			});

			lockedTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(lockedTool.getCurrentStroke()).toBeNull();
			expect(lockedCtx.onLayerLockedDrawAttempt).toHaveBeenCalledTimes(1);
		});

		it("should not report a locked current layer when pierce mode still has unlocked layers to erase", () => {
			const lockedLayer: Layer = { ...testLayer, locked: true };
			const unlockedLayer: Layer = { ...testLayer, id: "l2", name: "Layer 2" };
			const pierceCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => lockedLayer),
				getLayerList: vi.fn(() => flatLayerList([lockedLayer, unlockedLayer])),
				getObjects: vi.fn(() => ({ "path-1": testPath })),
				isCurrentLayerLocked: vi.fn(() => true),
			});
			const pierceTool = new EraserTool(pierceCtx, {
				width: opts.width,
				mode: "slice" as const,
				pierceAllLayers: true,
			});

			pierceTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(pierceTool.getCurrentStroke()).not.toBeNull();
			expect(pierceCtx.onLayerLockedDrawAttempt).not.toHaveBeenCalled();
		});

		it("should report the attempt when pierce mode is on and every layer is locked", () => {
			const lockedLayer1: Layer = { ...testLayer, locked: true };
			const lockedLayer2: Layer = {
				...testLayer,
				id: "l2",
				name: "Layer 2",
				locked: true,
			};
			const pierceCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => lockedLayer1),
				getLayerList: vi.fn(() => flatLayerList([lockedLayer1, lockedLayer2])),
				getObjects: vi.fn(() => ({ "path-1": testPath })),
				isCurrentLayerLocked: vi.fn(() => true),
			});
			const pierceTool = new EraserTool(pierceCtx, {
				width: opts.width,
				mode: "slice" as const,
				pierceAllLayers: true,
			});

			pierceTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(pierceTool.getCurrentStroke()).toBeNull();
			expect(pierceCtx.onLayerLockedDrawAttempt).toHaveBeenCalledTimes(1);
		});

		it("should report the attempt when inside a locked editing scope on an unlocked layer", () => {
			const scopeCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => testLayer),
				getLayerList: vi.fn(() => flatLayerList([testLayer])),
				getObjects: vi.fn(() => ({ "path-1": testPath })),
				getEditingScopeId: vi.fn(() => "group-1"),
				isCurrentLayerLocked: vi.fn(() => true),
			});
			const scopeTool = new EraserTool(scopeCtx, {
				width: opts.width,
				mode: "slice" as const,
			});

			scopeTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(scopeTool.getCurrentStroke()).toBeNull();
			expect(scopeCtx.onLayerLockedDrawAttempt).toHaveBeenCalledTimes(1);
		});

		it("should erase paths on every layer when pierce mode is on", () => {
			// Two layers, each holding a path over the stroke line (world y=0).
			const secondPath = { ...testPath, id: "path-2" };
			const secondLayer: Layer = {
				...testLayer,
				id: "l2",
				name: "Layer 2",
				elementIds: ["path-2"],
			};
			const pierceCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => testLayer),
				getLayerList: vi.fn(() => flatLayerList([testLayer, secondLayer])),
				getObjects: vi.fn(() => ({
					"path-1": testPath,
					"path-2": secondPath,
				})),
			});
			const pierceTool = new EraserTool(pierceCtx, {
				width: opts.width,
				mode: "slice" as const,
				pierceAllLayers: true,
			});

			// Stroke over both paths: world(0,0) → world(100,0)
			pierceTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			pierceTool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			pierceTool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedIds = pierceCtx.mockCommands.updateElement.mock.calls.map(
				(call) => call[1],
			);
			expect(updatedIds).toEqual(expect.arrayContaining(["path-1", "path-2"]));
		});

		it("should erase only elements inside the editing scope", () => {
			// Group scope "g1" holds path-in; path-out is a sibling on the layer.
			const insidePath = { ...testPath, id: "path-in" };
			const outsidePath = { ...testPath, id: "path-out" };
			const scopeGroup: Group = {
				id: "g1",
				type: "group",
				opacity: 1,
				blendMode: "normal",
				childIds: ["path-in"],
				transform: createIdentityTransform(),
			};
			const scopedLayer: Layer = {
				...testLayer,
				elementIds: ["g1", "path-out"],
			};
			const scopedCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => scopedLayer),
				getEditingScopeId: vi.fn(() => "g1"),
				getObjects: vi.fn(() => ({
					g1: scopeGroup,
					"path-in": insidePath,
					"path-out": outsidePath,
				})),
			});
			const scopedTool = new EraserTool(scopedCtx, {
				width: 2,
				mode: "slice" as const,
			});

			// Stroke over both paths: world(0,0) → world(100,0)
			scopedTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			scopedTool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			scopedTool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedIds = scopedCtx.mockCommands.updateElement.mock.calls.map(
				(call) => call[1],
			);
			expect(updatedIds).toContain("path-in");
			expect(updatedIds).not.toContain("path-out");
		});

		it("should erase the selected scope child when a selection exists inside the scope", () => {
			// Selecting a group child used to fall through the top-level filter
			// (layer.elementIds does not contain grandchildren) and erase nothing.
			const selectedChild = { ...testPath, id: "path-in" };
			const otherChild = { ...testPath, id: "path-in2" };
			const scopeGroup: Group = {
				id: "g1",
				type: "group",
				opacity: 1,
				blendMode: "normal",
				childIds: ["path-in", "path-in2"],
				transform: createIdentityTransform(),
			};
			const scopedLayer: Layer = { ...testLayer, elementIds: ["g1"] };
			const scopedCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => scopedLayer),
				getEditingScopeId: vi.fn(() => "g1"),
				getSelectedElementIds: vi.fn(() => ["path-in"]),
				getObjects: vi.fn(() => ({
					g1: scopeGroup,
					"path-in": selectedChild,
					"path-in2": otherChild,
				})),
			});
			const scopedTool = new EraserTool(scopedCtx, {
				width: 2,
				mode: "slice" as const,
			});

			scopedTool.onPointerDown(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			scopedTool.onPointerMove(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			scopedTool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const updatedIds = scopedCtx.mockCommands.updateElement.mock.calls.map(
				(call) => call[1],
			);
			expect(updatedIds).toContain("path-in");
			expect(updatedIds).not.toContain("path-in2");
		});

		it("should not erase path when stroke is far away", () => {
			opts.getCurrentLayer.mockReturnValue(testLayer);
			opts.getObjects.mockReturnValue({ "path-1": testPath });

			// Stroke far from path: world(0,200) → world(100,200), 200 units away
			// eraserRadius = width = 2, so 200 >> 2
			tool.onPointerDown(
				ev(400, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(500, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(500, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
		});

		it("should retain a zero-width interval without creating path fragments", () => {
			opts.getCurrentLayer.mockReturnValue(testLayer);
			opts.getObjects.mockReturnValue({ "path-1": testPath });

			// Stroke over the middle of the path: world(40,0) → world(60,0)
			// Equal eraser and stroke half-widths collapse the overlap without crossing it.
			tool.onPointerDown(
				ev(440, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerMove(
				ev(460, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			tool.onPointerUp(
				ev(460, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(ctx.mockCommands.addPaths).not.toHaveBeenCalled();
			expect(ctx.mockCommands.updateElement).toHaveBeenCalled();
		});

		it("should not erase when layer is null", () => {
			// getCurrentLayer returns null (default)
			opts.getObjects.mockReturnValue({ "path-1": testPath });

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
			tool.onPointerUp(
				ev(500, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
		});

		it("should process a single-point stroke without cutting at zero width", () => {
			opts.getCurrentLayer.mockReturnValue(testLayer);
			opts.getObjects.mockReturnValue({ "path-1": testPath });

			// PointerDown directly on path, but no move → single-point stroke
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

			// Single-point stroke still checks intersection.
			// The point world(0,0) is at the path start, within eraserRadius=20.
			// EraserTool processes single-point strokes and retains the collapsed endpoint.
			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(ctx.mockCommands.updateElement).toHaveBeenCalled();
		});
	});

	describe("Split placement", () => {
		it("should put every split piece back into the parent group", () => {
			const scopeGroup: Group = {
				id: "g1",
				type: "group",
				opacity: 1,
				blendMode: "normal",
				childIds: ["path-1"],
				transform: createIdentityTransform(),
			};
			const splitCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => ({ ...testLayer, elementIds: ["g1"] })),
				getEditingScopeId: vi.fn(() => "g1"),
				getObjects: vi.fn(() => ({ g1: scopeGroup, "path-1": testPath })),
			});

			eraseMiddleOfTestPath(splitCtx);

			expect(splitCtx.mockCommands.deleteElements.mock.calls[0][0]).toEqual([
				"path-1",
			]);
			expect(splitCtx.mockCommands.addPaths).not.toHaveBeenCalled();
			const [pieces, containerId] =
				splitCtx.mockCommands.addPathsToContainer.mock.calls[0];
			expect(pieces).toHaveLength(2);
			expect(containerId).toBe("g1");
		});

		it("should put split pieces back into the compound path with the source's operation", () => {
			const base = {
				...testPath,
				id: "base",
				transform: { ...createIdentityTransform(), y: 500 },
			};
			const compound = {
				id: "cp1",
				type: "compound-path",
				opacity: 1,
				blendMode: "normal",
				sources: [
					{ id: "base", op: "union" },
					{ id: "path-1", op: "subtract" },
				],
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const splitCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => ({ ...testLayer, elementIds: ["cp1"] })),
				getEditingScopeId: vi.fn(() => "cp1"),
				getObjects: vi.fn(() => ({ cp1: compound, base, "path-1": testPath })),
			});

			eraseMiddleOfTestPath(splitCtx);

			expect(splitCtx.mockCommands.deleteElements.mock.calls[0][0]).toEqual([
				"path-1",
			]);
			const [pieces, containerId, insertIndex, , sourceOp] =
				splitCtx.mockCommands.addPathsToContainer.mock.calls[0];
			expect(pieces).toHaveLength(2);
			expect(containerId).toBe("cp1");
			expect(insertIndex).toBe(1);
			expect(sourceOp).toBe("subtract");
		});

		it("should put every split piece back into the mesh", () => {
			const mesh = {
				id: "m1",
				type: "mesh",
				opacity: 1,
				blendMode: "normal",
				childIds: ["path-1"],
				vertices: [],
				faces: [],
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const splitCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => ({ ...testLayer, elementIds: ["m1"] })),
				getEditingScopeId: vi.fn(() => "m1"),
				getObjects: vi.fn(() => ({ m1: mesh, "path-1": testPath })),
			});

			eraseMiddleOfTestPath(splitCtx);

			expect(splitCtx.mockCommands.deleteElements.mock.calls[0][0]).toEqual([
				"path-1",
			]);
			const [pieces, containerId] =
				splitCtx.mockCommands.addPathsToContainer.mock.calls[0];
			expect(pieces).toHaveLength(2);
			expect(containerId).toBe("m1");
		});
	});

	describe("Fill visibility", () => {
		/** Erase inside the square's area, far from its outline stroke:
		 *  a visible fill face-cuts, an invisible fill leaves it untouched. */
		function eraseInsideSquare(fillAlpha: number, fillEnabled?: boolean) {
			const squarePath: Path = {
				...testPath,
				id: "square",
				filters: [
					...(testPath.filters ?? []),
					fillFilter(fillAlpha, fillEnabled),
				],
				segments: [
					lineSeg(-50, -50, 50, -50),
					lineSeg(50, -50, 50, 50),
					lineSeg(50, 50, -50, 50),
					lineSeg(-50, 50, -50, -50),
				],
			};
			const squareLayer: Layer = { ...testLayer, elementIds: ["square"] };
			const squareCtx = createMockToolContext({
				getCurrentLayer: vi.fn(() => squareLayer),
				getObjects: vi.fn(() => ({ square: squarePath })),
			});
			const squareTool = new EraserTool(squareCtx, {
				width: 2,
				mode: "slice" as const,
			});

			// Stroke inside the area: world(-10,0) → world(10,0)
			squareTool.onPointerDown(
				ev(390, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			squareTool.onPointerMove(
				ev(410, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			squareTool.onPointerUp(
				ev(410, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			return squareCtx;
		}

		it("should face-cut a path with a visible fill", () => {
			const squareCtx = eraseInsideSquare(1);
			expect(squareCtx.mockCommands.deleteElements).toHaveBeenCalled();
		});

		it("should not face-cut when the fill is fully transparent", () => {
			const squareCtx = eraseInsideSquare(0);
			expect(squareCtx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(squareCtx.mockCommands.updateElement).not.toHaveBeenCalled();
		});

		it("should not face-cut when the fill is disabled", () => {
			const squareCtx = eraseInsideSquare(1, false);
			expect(squareCtx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(squareCtx.mockCommands.updateElement).not.toHaveBeenCalled();
		});
	});

	describe("Stroke erasure", () => {
		let widthTool: EraserTool;
		let widthCtx: ReturnType<typeof createMockToolContext>;

		// Thick path (brushSize=80, brushHalfSize=40) avoids triggering slice
		// when eraser is positioned at the stroke edge (distance > eraserRadius)
		const thickStrokeFilter = {
			processor: "stroke",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "solid",
						color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						version: 2,
						engine: "dab",
						strokeOpacity: 1,
						paintMode: "buildup",
						properties: { size: { base: 80 } },
						randomSeed: 0,
					},
				},
			},
		} as unknown as StrokeAppearance;

		const thickTestPath: Path = {
			...testPath,
			filters: [thickStrokeFilter],
		};

		const thickTestLayer: Layer = {
			...testLayer,
		};

		beforeEach(() => {
			widthCtx = createMockToolContext({
				getCurrentLayer: opts.getCurrentLayer,
				getObjects: opts.getObjects,
			});
			// eraserRadius=20, coarseHitRadius=20+40=60
			widthTool = new EraserTool(widthCtx, {
				width: 40,
				mode: "width-adjust" as const,
			});
			opts.getCurrentLayer.mockReturnValue(thickTestLayer);
			opts.getObjects.mockReturnValue({ "path-1": thickTestPath });
		});

		it("should ignore the empty space between separate subpaths", () => {
			const multiSubpath: Path = {
				...thickTestPath,
				id: "path-multi-subpath",
				segments: [
					thickTestPath.segments[0],
					{
						start: { x: 300, y: 0 },
						cp1: { x: 33, y: 0 },
						cp2: { x: -34, y: 0 },
						end: { x: 400, y: 0 },
						isMoved: true,
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 0,
					},
				],
			};
			opts.getCurrentLayer.mockReturnValue({
				...thickTestLayer,
				elementIds: [multiSubpath.id],
			});
			opts.getObjects.mockReturnValue({ [multiSubpath.id]: multiSubpath });

			widthTool.onPointerDown(
				ev(600, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(600, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).not.toHaveBeenCalled();
			expect(widthCtx.mockCommands.deleteElements).not.toHaveBeenCalled();
			expect(widthCtx.mockCommands.addPaths).not.toHaveBeenCalled();
		});

		/**
		 * Thick path with existing strokeErasure at t=0.2 and t=0.8. Its dabs
		 * sit 0.8 apart, so a profile rebuilt from them follows the original
		 * between its points.
		 */
		const pathWithWidths: Path = {
			...thickTestPath,
			filters: [
				{
					...thickStrokeFilter,
					paramData: {
						...thickStrokeFilter.paramData,
						params: {
							...thickStrokeFilter.paramData.params,
							brushSettings: {
								...thickStrokeFilter.paramData.params.brushSettings,
								properties: { size: { base: 80 }, spacing: { base: 0.01 } },
							},
						},
					},
				} as unknown as StrokeAppearance,
			],
			strokeErasure: [
				{ t: 0.2, side1: 0.5, side2: 1 },
				{ t: 0.8, side1: 1, side2: 0.5 },
			],
		};

		/** Thick path translated to world(200, 100) */
		const translatedPath: Path = {
			...thickTestPath,
			id: "path-translated",
			transform: { x: 200, y: 100, rotation: 0, scaleX: 1, scaleY: 1 },
		};

		const translatedLayer: Layer = {
			type: "layer",
			id: "l1",
			name: "Layer 1",
			visible: true,
			locked: false,
			opacity: 1,
			elementIds: ["path-translated"],
		};

		it("should create strokeErasure when erasing near the edge of a thick path", () => {
			// Thick path at y=0 (brushHalfSize=40, stroke extends y=[-40,40])
			// Eraser at y=30: distance=30 > eraserRadius=20 → no slice
			// coarseHitRadius=60 > 30 → hit. nearEdge=10, side1Ratio=10/40=0.25
			// screen(450,270) → world(50,30), screen(450,260) → world(50,40)
			widthTool.onPointerDown(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(450, 260),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 260),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.transact).toHaveBeenCalled();
			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();

			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			expect(widths.length).toBeGreaterThanOrEqual(1);
			const midPoint = interpolateStrokeWidths(widths, 0.5);
			expect(midPoint).toBeDefined();
		});

		it("should not modify strokeErasure when erasing far from the path", () => {
			// Stroke far from path: world(50,200) area, well beyond coarseHitRadius=60
			widthTool.onPointerDown(
				ev(450, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(460, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(460, 100),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).not.toHaveBeenCalled();
		});

		it("should reduce side1 when erasing from above (positive normal)", () => {
			// Path is horizontal (0,0)→(100,0). Normal = (0,1) = upward.
			// Erase from above: world(50,30) → screen(450,270). Single point.
			// distance=30 > eraserRadius=20 → no slice. nearEdge=10.
			// side1Ratio = 10/40 = 0.25. side2 preserved (eraser doesn't cross center).
			widthTool.onPointerDown(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			expect(widths.length).toBeGreaterThanOrEqual(1);
			const pt = interpolateStrokeWidths(widths, 0.5);
			expect(pt).toBeDefined();
			expect(pt.side1).toBeLessThan(1);
			// Eraser doesn't cross center → opposite side preserved
			expect(pt.side2).toBe(1);
		});

		it("should reduce side2 when erasing from below (negative normal)", () => {
			// Erase from below: world(50,-30) → screen(450,330)
			// distance=30 > eraserRadius=20 → no slice. side2 reduced, side1 preserved.
			widthTool.onPointerDown(
				ev(450, 330),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 330),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			const pt = interpolateStrokeWidths(widths, 0.5);
			expect(pt).toBeDefined();
			expect(pt.side1).toBe(1);
			expect(pt.side2).toBeLessThan(1);
		});

		it("should create new control points between existing strokeErasure with correct values", () => {
			// Path has existing widths at t=0.2(side1=0.5) and t=0.8(side1=1)
			// Erase from above at t≈0.5 with thick path (distance > eraserRadius → no slice)
			opts.getObjects.mockReturnValue({ "path-1": pathWithWidths });

			// world(50,30) → screen(450,270)
			widthTool.onPointerDown(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			// Should have more than original 2 points
			expect(widths.length).toBeGreaterThan(2);
			// New point between existing ones
			const midPt = interpolateStrokeWidths(widths, 0.5);
			expect(midPt).toBeDefined();
			// side1 reduced (erasing from above), side2 preserved
			expect(midPt.side1).toBeLessThan(1);
		});

		it("should preserve the width profile outside the erased range", () => {
			opts.getObjects.mockReturnValue({ "path-1": pathWithWidths });
			const beforeLeft = interpolateStrokeWidths(
				pathWithWidths.strokeErasure!,
				0.1,
			);
			const beforeRight = interpolateStrokeWidths(
				pathWithWidths.strokeErasure!,
				0.9,
			);
			// eraserRadius=5 at world(50,25) reaches the dabs within 45 of it,
			// which sit between t=0.13 and t=0.87.
			const smallTool = new EraserTool(widthCtx, {
				width: 10,
				mode: "width-adjust",
			});

			smallTool.onPointerDown(
				ev(450, 275),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			smallTool.onPointerUp(
				ev(450, 275),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure!;
			const afterLeft = interpolateStrokeWidths(widths, 0.1);
			const afterRight = interpolateStrokeWidths(widths, 0.9);

			expect(interpolateStrokeWidths(widths, 0.5).side1).toBeLessThan(
				interpolateStrokeWidths(pathWithWidths.strokeErasure!, 0.5).side1,
			);
			// The points added at the range edges bend the adjacent cubic spans
			// a little, so the profile outside is compared at a coarser precision.
			expect(afterLeft.side1).toBeCloseTo(beforeLeft.side1, 1);
			expect(afterLeft.side2).toBeCloseTo(beforeLeft.side2, 1);
			expect(afterRight.side1).toBeCloseTo(beforeRight.side1, 1);
			expect(afterRight.side2).toBeCloseTo(beforeRight.side2, 1);
		});

		it("should work on paths with non-identity transform (translation)", () => {
			// Thick path translated to world(200,100), runs world(200,100)→(300,100)
			// Erase from above at world(250,130) → screen(650,170)
			// distance=30 > eraserRadius=20 → no slice
			opts.getCurrentLayer.mockReturnValue(translatedLayer);
			opts.getObjects.mockReturnValue({ "path-translated": translatedPath });

			widthTool.onPointerDown(
				ev(650, 170),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(650, 160),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(650, 160),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const args = widthCtx.mockCommands.updateElement.mock.calls.at(-1)!;
			expect(args[1]).toBe("path-translated");
			const widths = (args[2] as Partial<Path>).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			expect(widths.length).toBeGreaterThanOrEqual(1);
			const midPoint = interpolateStrokeWidths(widths, 0.5);
			expect(midPoint).toBeDefined();
			expect(midPoint!.side1).toBeLessThan(1);
		});

		it("should work on paths with non-identity transform (rotation)", () => {
			// Thick path turned 90° and moved so that local(0,0)→(100,0) lands
			// at world(50,-50)→(50,50). Path is vertical at x=50.
			// brushHalfSize=40, stroke extends x=[10,90]
			const rotatedPath: Path = {
				...thickTestPath,
				id: "path-rotated",
				transform: {
					x: 50,
					y: -50,
					rotation: Math.PI / 2,
					scaleX: 1,
					scaleY: 1,
				},
			};
			const rotatedLayer: Layer = {
				...testLayer,
				elementIds: ["path-rotated"],
			};
			opts.getCurrentLayer.mockReturnValue(rotatedLayer);
			opts.getObjects.mockReturnValue({ "path-rotated": rotatedPath });

			// Erase at world(80,0) → screen(480,300). Distance from path (x=50) = 30 > 20 → no slice
			widthTool.onPointerDown(
				ev(480, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(490, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(490, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const args = widthCtx.mockCommands.updateElement.mock.calls.at(-1)!;
			expect(args[1]).toBe("path-rotated");
			const widths = (args[2] as Partial<Path>).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			expect(widths.length).toBeGreaterThanOrEqual(1);
			const midPoint = interpolateStrokeWidths(widths, 0.5);
			expect(midPoint).toBeDefined();
			expect(Math.min(midPoint!.side1, midPoint!.side2)).toBeLessThan(1);
		});

		it("should correctly interpolate when multiple eraser points create unsorted t values", () => {
			// 3+ eraser points at different t positions along thick path, all from same side
			// world(20,30)→(80,30)→(50,30): all at distance=30 > eraserRadius=20 → no slice
			// screen: (420,270)→(480,270)→(450,270)
			widthTool.onPointerDown(
				ev(420, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(480, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			// Result should be sorted by t
			for (let i = 1; i < widths.length; i++) {
				expect(widths[i].t).toBeGreaterThanOrEqual(widths[i - 1].t);
			}
			// Peak points should have reduced widths on the erased side (side1)
			const peaks = widths.filter((w) => w.side1 < 1);
			expect(peaks.length).toBeGreaterThanOrEqual(1);
		});

		it("should merge near-identical t values using per-side minimum", () => {
			// Two eraser points at nearly the same t from the same side
			// world(49,30) and world(51,30): both near t≈0.5, both from above
			// screen(449,270) and screen(451,270)
			widthTool.onPointerDown(
				ev(449, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(451, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(451, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			const midPt = interpolateStrokeWidths(widths, 0.5);
			expect(midPt).toBeDefined();
			// Hit from above → side1 reduced
			expect(midPt.side1).toBeLessThan(1);
		});

		it("should hit thick strokes when erasing near the edge", () => {
			// Thick stroke: brushSettings.size = 40, so brushHalfSize = 20
			const thickPath: Path = {
				...testPath,
				id: "path-thick",
				filters: [
					{
						processor: "stroke",
						paramData: {
							version: "1",
							params: {
								strokeColor: {
									type: "solid",
									color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
								},
								brushSettings: {
									version: 2,
									engine: "dab",
									strokeOpacity: 1,
									paintMode: "buildup",
									properties: { size: { base: 40 } },
									randomSeed: 0,
								},
							},
						},
					} as unknown as StrokeAppearance,
				],
			};
			const thickLayer: Layer = {
				...testLayer,
				elementIds: ["path-thick"],
			};
			opts.getCurrentLayer.mockReturnValue(thickLayer);
			opts.getObjects.mockReturnValue({ "path-thick": thickPath });

			// Path center at y=0. brushHalfSize=20, eraserRadius=20.
			// hitRadius = 20+20 = 40. Erase at world(50,30) → 30 units from center.
			// 30 < 40 → should hit. Without brushHalfSize: 30 > 20 → would miss.
			// screen(450, 270) → world(50, 30)
			widthTool.onPointerDown(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 270),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const widths = (
				widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>
			).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			const pt = interpolateStrokeWidths(widths, 0.5);
			expect(pt).toBeDefined();
			// Erased from above (+normal) → side1 reduced
			expect(pt.side1).toBeLessThan(1);
		});

		describe("Geometric overlap reduction", () => {
			// Uses thickPath (brushSize=40, brushHalfSize=20) and eraserRadius=20
			const thickPath: Path = {
				...testPath,
				id: "path-thick",
				filters: [
					{
						processor: "stroke",
						paramData: {
							version: "1",
							params: {
								strokeColor: {
									type: "solid",
									color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
								},
								brushSettings: {
									version: 2,
									engine: "dab",
									strokeOpacity: 1,
									paintMode: "buildup",
									properties: { size: { base: 40 } },
									randomSeed: 0,
								},
							},
						},
					} as unknown as StrokeAppearance,
				],
			};
			const thickLayer: Layer = {
				...testLayer,
				elementIds: ["path-thick"],
			};

			beforeEach(() => {
				opts.getCurrentLayer.mockReturnValue(thickLayer);
				opts.getObjects.mockReturnValue({ "path-thick": thickPath });
			});

			it("should barely reduce width when eraser edge just touches stroke edge", () => {
				// Path at y=0, brushHalfSize=20, stroke extends y=[-20,20]
				// Eraser at world(50,39), eraserRadius=20 → near edge at 39-20=19
				// closestSideRatio = min(1, 19/20) = 0.95
				// screen(450, 261) → world(50, 39)
				widthTool.onPointerDown(
					ev(450, 261),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				widthTool.onPointerUp(
					ev(450, 261),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure as Array<{
					t: number;
					side1: number;
					side2: number;
				}>;
				const pt = interpolateStrokeWidths(widths, 0.5);
				expect(pt).toBeDefined();
				// Barely touched → side1 close to 1 (0.95)
				expect(pt.side1).toBeGreaterThan(0.9);
				expect(pt.side1).toBeLessThan(1);
				// side2 unchanged
				expect(pt.side2).toBe(1);
			});

			it("should reduce width by half when eraser covers half the stroke", () => {
				// Eraser at world(50,30), eraserRadius=20 → near edge at 30-20=10
				// closestSideRatio = min(1, 10/20) = 0.5
				// screen(450, 270) → world(50, 30)
				widthTool.onPointerDown(
					ev(450, 270),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				widthTool.onPointerUp(
					ev(450, 270),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure as Array<{
					t: number;
					side1: number;
					side2: number;
				}>;
				const pt = interpolateStrokeWidths(widths, 0.5);
				expect(pt).toBeDefined();
				// Half covered → side1 = 0.5
				expect(pt.side1).toBeCloseTo(0.5, 1);
				// side2 unchanged
				expect(pt.side2).toBe(1);
			});

			it("should erase across the band a baked width drew without touching the width", () => {
				// The width halves the band to y=[-10,10]. Eraser at world(50,25),
				// eraserRadius=20 → near edge at 5, which is half of the band's side1.
				opts.getObjects.mockReturnValue({
					"path-thick": {
						...thickPath,
						strokeWidths: [
							{ t: 0, side1: 0.5, side2: 0.5 },
							{ t: 1, side1: 0.5, side2: 0.5 },
						],
						strokeWidthsBaked: true,
					},
				});
				// screen(450, 275) → world(50, 25)
				widthTool.onPointerDown(
					ev(450, 275),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				widthTool.onPointerUp(
					ev(450, 275),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const patch = widthCtx.mockCommands.updateElement.mock.calls.at(
					-1,
				)![2] as Partial<Path>;
				const pt = interpolateStrokeWidths(patch.strokeErasure!, 0.5);
				expect(pt.side1).toBeCloseTo(0.5, 1);
				expect(pt.side2).toBe(1);
				expect(patch).not.toHaveProperty("strokeWidths");
			});

			it("should preserve a zero-width point when erasing exactly through the opposite boundary", () => {
				// Eraser at world(50,0), eraserRadius=20 and brushHalfSize=20.
				// side1 becomes -1 while side2 remains 1, so the total width is exactly 0.
				// screen(450, 300) → world(50, 0)
				widthTool.onPointerDown(
					ev(450, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				widthTool.onPointerUp(
					ev(450, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(widthCtx.mockCommands.deleteElements).not.toHaveBeenCalled();
				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				const point = interpolateStrokeWidths(widths, 0.5);
				expect(point.side1).toBeCloseTo(-1);
				expect(point.side2).toBe(1);
				expect(point.side1 + point.side2).toBeCloseTo(0);
			});

			it("should preserve existing stroke widths when slicing a path", () => {
				const longPathWithWidths: Path = {
					...pathWithWidths,
					strokeErasure: [
						{ t: 0.1, side1: 0.5, side2: 1 },
						{ t: 0.9, side1: 1, side2: 0.5 },
					],
					segments: [
						{
							...pathWithWidths.segments[0],
							cp1: { x: 66, y: 0 },
							cp2: { x: -67, y: 0 },
							end: { x: 200, y: 0 },
						},
					],
				};
				opts.getCurrentLayer.mockReturnValue(thickTestLayer);
				opts.getObjects.mockReturnValue({ "path-1": longPathWithWidths });
				const cutTool = new EraserTool(widthCtx, {
					width: 80,
					mode: "width-adjust",
				});

				cutTool.onPointerDown(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				cutTool.onPointerUp(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const splitPaths = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];
				expect(splitPaths).toHaveLength(2);

				const [firstPath, secondPath] = splitPaths.toSorted(
					(a, b) => (a.distanceStart ?? 0) - (b.distanceStart ?? 0),
				);
				// The eraser reaches the dabs between t=0.1 and t=0.9, so each
				// piece keeps the original erasure outside that range.
				const original = longPathWithWidths.strokeErasure!;
				const firstRange = strokeRange(firstPath);
				const secondRange = strokeRange(secondPath);
				const first = interpolateStrokeWidths(
					firstPath.strokeErasure!,
					0.05 / (firstRange.end - firstRange.start),
				);
				const second = interpolateStrokeWidths(
					secondPath.strokeErasure!,
					(0.95 - secondRange.start) / (secondRange.end - secondRange.start),
				);
				expect(first.side1).toBeCloseTo(
					interpolateStrokeWidths(original, 0.05).side1,
					1,
				);
				expect(first.side2).toBe(1);
				expect(second.side1).toBe(1);
				expect(second.side2).toBeCloseTo(
					interpolateStrokeWidths(original, 0.95).side2,
					1,
				);
			});

			it("should slice the width profile onto every piece", () => {
				const longPath: Path = {
					...pathWithWidths,
					strokeErasure: undefined,
					strokeWidths: [{ t: 0.9, side1: 0.9, side2: 0.9 }],
					segments: [
						{
							...pathWithWidths.segments[0],
							cp1: { x: 66, y: 0 },
							cp2: { x: -67, y: 0 },
							end: { x: 200, y: 0 },
						},
					],
				};
				opts.getCurrentLayer.mockReturnValue(thickTestLayer);
				opts.getObjects.mockReturnValue({ "path-1": longPath });
				const cutTool = new EraserTool(widthCtx, {
					width: 80,
					mode: "width-adjust",
				});

				cutTool.onPointerDown(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				cutTool.onPointerUp(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const splitPaths = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];
				const secondPath = splitPaths.toSorted(
					(a, b) => (a.distanceStart ?? 0) - (b.distanceStart ?? 0),
				)[1];
				const secondRange = strokeRange(secondPath);
				const width = secondPath.strokeWidths?.find(
					({ side1 }) => side1 === 0.9,
				);

				expect(width?.t).toBeCloseTo(
					(0.9 - secondRange.start) / (secondRange.end - secondRange.start),
				);
			});

			it("should preserve one-sided width at split endpoints", () => {
				// Only side1 of the 200-long path shows: y=[0,40]. eraserRadius=50
				// at world(100,0) covers that whole side around the middle and
				// reaches no dab within 10 of either end.
				const oneSidedPath: Path = {
					...thickTestPath,
					strokeErasure: [
						{ t: 0, side1: 1, side2: 0 },
						{ t: 1, side1: 1, side2: 0 },
					],
					segments: [
						{
							...thickTestPath.segments[0],
							cp1: { x: 66, y: 0 },
							cp2: { x: -67, y: 0 },
							end: { x: 200, y: 0 },
						},
					],
				};
				opts.getCurrentLayer.mockReturnValue(thickTestLayer);
				opts.getObjects.mockReturnValue({ "path-1": oneSidedPath });
				const cutTool = new EraserTool(widthCtx, {
					width: 100,
					mode: "width-adjust",
				});

				cutTool.onPointerDown(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				cutTool.onPointerUp(
					ev(500, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const splitPaths = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];
				expect(splitPaths).toHaveLength(2);
				const [firstPath, secondPath] = splitPaths.toSorted(
					(a, b) => (a.distanceStart ?? 0) - (b.distanceStart ?? 0),
				);
				expect(firstPath.strokeErasure?.[0]).toEqual({
					t: 0,
					side1: 1,
					side2: 0,
				});
				const firstEnd = firstPath.strokeErasure!.at(-1)!;
				const secondStart = secondPath.strokeErasure![0];
				// Each piece ends on its last dab's erasure, which is the dab
				// next to where the width crosses zero.
				for (const cutEnd of [firstEnd, secondStart]) {
					expect(cutEnd.side1 + cutEnd.side2).toBeGreaterThanOrEqual(0);
					expect(cutEnd.side1 + cutEnd.side2).toBeLessThan(0.05);
				}
				expect(secondPath.strokeErasure?.at(-1)).toEqual({
					t: 1,
					side1: 1,
					side2: 0,
				});
			});
			it("should persist a negative side without changing the opposite side", () => {
				// Eraser at world(50,10), eraserRadius=20 → side1=-0.5, side2=1.
				// The signed total remains positive, so the path must stay connected.
				// screen(450, 290) → world(50, 10)
				widthTool.onPointerDown(
					ev(450, 290),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				widthTool.onPointerUp(
					ev(450, 290),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(widthCtx.mockCommands.deleteElements).not.toHaveBeenCalled();
				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				const point = interpolateStrokeWidths(widths, 0.5);
				expect(point.side1).toBeCloseTo(-0.5, 1);
				expect(point.side2).toBe(1);
			});

			it("should split only the interval whose signed total width is negative", () => {
				opts.getCurrentLayer.mockReturnValue({
					...thickTestLayer,
					elementIds: ["before", "path-thick", "after"],
				});
				const cutTool = new EraserTool(widthCtx, {
					width: 60,
					mode: "width-adjust",
				});

				cutTool.onPointerDown(
					ev(450, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				cutTool.onPointerUp(
					ev(450, 300),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				expect(widthCtx.mockCommands.deleteElements).toHaveBeenCalledWith([
					"path-thick",
				]);
				const splitPaths = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];
				expect(splitPaths).toHaveLength(2);
				expect(widthCtx.mockCommands.addPaths).toHaveBeenLastCalledWith(
					splitPaths,
					1,
					thickTestLayer.id,
				);
				const [first, second] = splitPaths.toSorted(
					(a, b) => (a.distanceStart ?? 0) - (b.distanceStart ?? 0),
				);
				expect(strokeRange(first).end).toBeLessThan(strokeRange(second).start);
				for (const path of splitPaths) {
					for (const width of path.strokeErasure ?? []) {
						expect(width.side1 + width.side2).toBeGreaterThanOrEqual(-1e-6);
					}
				}
			});
		});

		describe("Long and folded strokes", () => {
			const strokeFilter = (size: number) =>
				({
					...thickStrokeFilter,
					paramData: {
						...thickStrokeFilter.paramData,
						params: {
							...thickStrokeFilter.paramData.params,
							brushSettings: {
								...thickStrokeFilter.paramData.params.brushSettings,
								properties: { size: { base: size } },
							},
						},
					},
				}) as unknown as StrokeAppearance;
			const line = (length: number): Path["segments"] => [
				{
					...testPath.segments[0],
					cp1: { x: length / 3, y: 0 },
					cp2: { x: -length / 3, y: 0 },
					end: { x: length, y: 0 },
				},
			];
			const erase = (
				eraser: EraserTool,
				points: Array<[x: number, y: number]>,
			) => {
				const [first, ...rest] = points.map(([x, y]) => ev(400 + x, 300 - y));
				eraser.onPointerDown(
					first,
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				for (const point of rest) {
					eraser.onPointerMove(
						point,
						testViewport,
						testCanvasWidth,
						testCanvasHeight,
					);
				}
				eraser.onPointerUp(
					rest.at(-1) ?? first,
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
			};

			it("should leave a long stroke's erasure untouched away from the eraser", () => {
				// 2000-long stroke with y=[-20,20]. eraserRadius=5 at world(1000,17)
				// reaches the dabs within 25 of x=1000 only.
				opts.getObjects.mockReturnValue({
					"path-1": {
						...thickTestPath,
						filters: [strokeFilter(40)],
						segments: line(2000),
					},
				});
				erase(new EraserTool(widthCtx, { width: 10, mode: "width-adjust" }), [
					[1000, 17],
				]);

				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				expect(interpolateStrokeWidths(widths, 0.5).side1).toBeLessThan(1);
				for (const t of [0, 0.25, 0.48, 0.52, 0.75, 1]) {
					expect(interpolateStrokeWidths(widths, t)).toEqual({
						side1: 1,
						side2: 1,
					});
				}
			});

			it("should keep each dab's erasure when a later cut splits the stroke", () => {
				// The stroke runs right along y=0, turns at x=100 and runs back
				// along y=20. Erasing past the turn cuts neighbouring dabs from
				// opposite sides. The curve before it makes the distances the
				// split measures drift from the ones the dab walk measures.
				const folded: Path = {
					...thickTestPath,
					filters: [strokeFilter(40)],
					segments: [
						{
							...testPath.segments[0],
							start: { x: -300, y: -200 },
							cp1: { x: 400, y: 0 },
							cp2: { x: -400, y: 0 },
							end: { x: 0, y: 0 },
						},
						{ ...line(100)[0], start: undefined },
						{
							...testPath.segments[0],
							start: undefined,
							cp1: { x: 14, y: 0 },
							cp2: { x: 14, y: 0 },
							end: { x: 100, y: 20 },
						},
						{
							...testPath.segments[0],
							start: undefined,
							cp1: { x: -33, y: 0 },
							cp2: { x: 34, y: 0 },
							end: { x: 0, y: 20 },
						},
					],
				};
				const dabErasures = (path: Path) => {
					const settings = (path.filters![0] as StrokeAppearance).paramData
						.params.brushSettings!;
					const dabs = evaluateDabs(path.segments, settings, {
						distanceStart: path.distanceStart,
						distanceEnd: path.distanceEnd,
						strokeWidths: path.strokeWidths,
						strokeWidthsBaked: path.strokeWidthsBaked,
						strokeErasure: path.strokeErasure,
					});
					return Array.from({ length: dabs.count }, (_, index) => ({
						x: readDabField(dabs.data, index, "positionX"),
						y: readDabField(dabs.data, index, "positionY"),
						side1: readDabField(dabs.data, index, "side1Width"),
						side2: readDabField(dabs.data, index, "side2Width"),
					}));
				};

				opts.getObjects.mockReturnValue({ "path-1": folded });
				erase(new EraserTool(widthCtx, { width: 10, mode: "width-adjust" }), [
					[122, -5],
					[114, 5],
					[122, 15],
					[114, 25],
				]);
				const erased: Path = {
					...folded,
					strokeErasure: (
						widthCtx.mockCommands.updateElement.mock.calls.at(
							-1,
						)![2] as Partial<Path>
					).strokeErasure,
				};
				const expected = dabErasures(erased);

				opts.getObjects.mockReturnValue({ "path-1": erased });
				erase(new EraserTool(widthCtx, { width: 10, mode: "width-adjust" }), [
					[40, -30],
					[40, 50],
				]);
				const pieces = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];

				// The piece that holds the turn.
				const turnPiece = pieces.find((piece) =>
					piece.segments.some((segment) => segment.end.x > 99),
				)!;
				const turnDabs = dabErasures(turnPiece);
				expect(
					turnDabs.some((dab) => dab.side1 < 1) &&
						turnDabs.some((dab) => dab.side2 < 1),
				).toBe(true);
				for (const dab of turnDabs) {
					if (dab.x < 90) continue;
					const source = expected.find(
						(candidate) =>
							Math.hypot(candidate.x - dab.x, candidate.y - dab.y) < 0.05,
					)!;
					expect(dab.side1).toBeCloseTo(source.side1, 4);
					expect(dab.side2).toBeCloseTo(source.side2, 4);
				}
			});

			it("should erase every pass of a folded stroke under the eraser", () => {
				// The stroke runs right along y=0, turns at x=100 and runs back
				// along y=20, with y=[-20,20] and y=[0,40] drawn. eraserRadius=5
				// along y=17 next to the turn overlaps both passes.
				opts.getObjects.mockReturnValue({
					"path-1": {
						...thickTestPath,
						filters: [strokeFilter(40)],
						segments: [
							...line(100),
							{
								...testPath.segments[0],
								start: undefined,
								cp1: { x: 14, y: 0 },
								cp2: { x: 14, y: 0 },
								end: { x: 100, y: 20 },
							},
							{
								...testPath.segments[0],
								start: undefined,
								cp1: { x: -33, y: 0 },
								cp2: { x: 34, y: 0 },
								end: { x: 0, y: 20 },
							},
						],
					},
				});
				erase(new EraserTool(widthCtx, { width: 10, mode: "width-adjust" }), [
					[80, 17],
					[85, 17],
					[90, 17],
					[95, 17],
				]);

				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				// x=87 on the way out and on the way back.
				const outward = interpolateStrokeWidths(widths, 0.38);
				const returning = interpolateStrokeWidths(widths, 0.62);
				expect(Math.min(outward.side1, outward.side2)).toBeLessThan(1);
				expect(Math.min(returning.side1, returning.side2)).toBeLessThan(1);
			});

			it("should keep the dabs of the pieces where the stroke had them", () => {
				// eraserRadius=20 across the middle of a 300-long stroke with
				// y=[-5,5] cuts it in two.
				const filter = strokeFilter(10);
				const stroke: Path = {
					...thickTestPath,
					filters: [filter],
					segments: line(300),
				};
				opts.getObjects.mockReturnValue({ "path-1": stroke });
				erase(new EraserTool(widthCtx, { width: 40, mode: "width-adjust" }), [
					[151, 0],
				]);

				const dabCenters = (path: Path) => {
					const dabs = evaluateDabs(
						path.segments,
						filter.paramData.params.brushSettings!,
						{
							distanceStart: path.distanceStart,
							distanceEnd: path.distanceEnd,
						},
					);
					return Array.from({ length: dabs.count }, (_, i) =>
						readDabField(dabs.data, i, "positionX"),
					);
				};
				const before = dabCenters(stroke);
				const pieces = widthCtx.mockCommands.addPaths.mock.calls.at(
					-1,
				)![0] as Path[];
				expect(pieces).toHaveLength(2);
				for (const piece of pieces) {
					const centers = dabCenters(piece);
					expect(centers.length).toBeGreaterThan(0);
					for (const center of centers) {
						const nearest = Math.min(
							...before.map((x) => Math.abs(x - center)),
						);
						expect(nearest).toBeLessThan(0.01);
					}
				}
			});
		});

		describe("Strokes without dabs", () => {
			// Geometric stroke along y=0 from x=0 to x=100, drawn over y=[-20,20].
			const bandPath: Path = {
				...thickTestPath,
				filters: [
					{
						...thickStrokeFilter,
						paramData: {
							...thickStrokeFilter.paramData,
							params: {
								...thickStrokeFilter.paramData.params,
								brushSettings: {
									...thickStrokeFilter.paramData.params.brushSettings,
									engine: "geometric",
									properties: { size: { base: 40 } },
								},
							},
						},
					} as unknown as StrokeAppearance,
				],
			};

			beforeEach(() => {
				opts.getObjects.mockReturnValue({ "path-1": bandPath });
			});

			it("should cut a band drawn across its path only on the cross-sections the eraser covers", () => {
				const stroke = bandPath.filters![0] as StrokeAppearance;
				opts.getObjects.mockReturnValue({
					"path-1": {
						...bandPath,
						filters: [
							{
								...stroke,
								paramData: {
									...stroke.paramData,
									params: {
										...stroke.paramData.params,
										brushSettings: {
											...stroke.paramData.params.brushSettings,
											engine: "ribbon",
										},
									},
								},
							} as unknown as StrokeAppearance,
						],
					},
				});
				// eraserRadius=5 at world(50,17) covers y=[12,22] at x=50 and
				// nothing outside x=[45,55].
				const eraser = new EraserTool(widthCtx, {
					width: 10,
					mode: "width-adjust",
				});
				eraser.onPointerDown(
					ev(450, 283),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				eraser.onPointerUp(
					ev(450, 283),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				const middle = interpolateStrokeWidths(widths, 0.5);
				expect(middle.side1).toBeCloseTo(0.6, 1);
				expect(middle.side2).toBe(1);
				for (const t of [0.4, 0.6]) {
					expect(interpolateStrokeWidths(widths, t)).toEqual({
						side1: 1,
						side2: 1,
					});
				}
			});

			it("should split the band where the eraser crosses it", () => {
				// eraserRadius=10 drawn across the band at x=50 removes x=[40,60].
				const eraser = new EraserTool(widthCtx, {
					width: 20,
					mode: "width-adjust",
				});
				eraser.onPointerDown(
					ev(450, 350),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				eraser.onPointerMove(
					ev(450, 250),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				eraser.onPointerUp(
					ev(450, 250),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const pieces = (
					widthCtx.mockCommands.addPaths.mock.calls.at(-1)![0] as Path[]
				).toSorted((a, b) => (a.distanceStart ?? 0) - (b.distanceStart ?? 0));
				expect(pieces).toHaveLength(2);
				expect(strokeRange(pieces[0]).end).toBeCloseTo(0.4, 1);
				expect(strokeRange(pieces[1]).start).toBeCloseTo(0.6, 1);
			});

			/** Tap an eraser of radius 5 at a world position and return the erasure it wrote. */
			const tapErasure = (
				worldX: number,
				worldY: number,
			): Path["strokeErasure"] => {
				const eraser = new EraserTool(widthCtx, {
					width: 10,
					mode: "width-adjust",
				});
				const tap = ev(400 + worldX, 300 - worldY);
				eraser.onPointerDown(
					tap,
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				eraser.onPointerUp(
					tap,
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				return (
					widthCtx.mockCommands.updateElement.mock.calls.at(-1)?.[2] as
						| Partial<Path>
						| undefined
				)?.strokeErasure;
			};

			it("should cut the band's end when the eraser touches only its cap", () => {
				// The round cap reaches x=120. The eraser covers x=[107,117].
				const widths = tapErasure(112, 0)!;
				const end = interpolateStrokeWidths(widths, 1);
				expect(Math.min(end.side1, end.side2)).toBeLessThan(1);
				expect(interpolateStrokeWidths(widths, 0.8)).toEqual({
					side1: 1,
					side2: 1,
				});
			});

			it("should shrink every disc of the band that reaches the eraser", () => {
				// The band is drawn as discs of radius 20 along y=0. The eraser
				// covers y=[12,22] at x=50, and the disc at x=40 reaches it too.
				const widths = tapErasure(50, 17)!;
				const under = interpolateStrokeWidths(widths, 0.5);
				const beside = interpolateStrokeWidths(widths, 0.4);
				expect(under.side1).toBeCloseTo(0.6, 1);
				expect(beside.side1).toBeGreaterThan(under.side1);
				expect(beside.side1).toBeLessThan(1);
				expect(beside.side2).toBe(1);
				expect(interpolateStrokeWidths(widths, 0.2)).toEqual({
					side1: 1,
					side2: 1,
				});
			});

			it("should cut a folded band at the fold when the eraser touches only its join", () => {
				// Out along y=0 to x=100 and back along the same line. The
				// round join reaches x=120.
				opts.getObjects.mockReturnValue({
					"path-1": {
						...bandPath,
						segments: [
							bandPath.segments[0],
							{
								...bandPath.segments[0],
								start: undefined,
								cp1: { x: -33, y: 0 },
								cp2: { x: 34, y: 0 },
								end: { x: 0, y: 0 },
							},
						],
					},
				});

				const widths = tapErasure(112, 0)!;
				const fold = interpolateStrokeWidths(widths, 0.5);
				expect(Math.min(fold.side1, fold.side2)).toBeLessThan(1);
			});

			it("should erase up to where the pointer is released", () => {
				// The eraser goes down clear of the band and is released with
				// its rim at y=17, without a move event in between.
				const eraser = new EraserTool(widthCtx, {
					width: 10,
					mode: "width-adjust",
				});
				eraser.onPointerDown(
					ev(450, 270),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);
				eraser.onPointerUp(
					ev(450, 278),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				);

				const widths = (
					widthCtx.mockCommands.updateElement.mock.calls.at(
						-1,
					)![2] as Partial<Path>
				).strokeErasure!;
				expect(interpolateStrokeWidths(widths, 0.5).side1).toBeCloseTo(0.85, 1);
			});
		});

		it("should work on scaled paths", () => {
			// Thick path (brushSize=80) scaled 2x and moved so that
			// local(0,0)→(100,0) lands at world(-50,0)→(150,0)
			const scaledPath: Path = {
				...thickTestPath,
				id: "path-scaled",
				transform: { x: -50, y: 0, rotation: 0, scaleX: 2, scaleY: 2 },
			};
			const scaledLayer: Layer = {
				...testLayer,
				elementIds: ["path-scaled"],
			};
			opts.getCurrentLayer.mockReturnValue(scaledLayer);
			opts.getObjects.mockReturnValue({ "path-scaled": scaledPath });

			// localEraserRadius = 20/2 = 10. Erase at world(50,25):
			// local(50,12.5), distance=12.5 > 10 → no slice
			// coarseHitRadius = 10+40 = 50 > 12.5 → hit
			// screen(450,275) → world(50,25), screen(450,265) → world(50,35)
			widthTool.onPointerDown(
				ev(450, 275),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(450, 265),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(450, 265),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(widthCtx.mockCommands.updateElement).toHaveBeenCalled();
			const args = widthCtx.mockCommands.updateElement.mock.calls.at(-1)!;
			expect(args[1]).toBe("path-scaled");
			const widths = (args[2] as Partial<Path>).strokeErasure as Array<{
				t: number;
				side1: number;
				side2: number;
			}>;
			expect(widths.length).toBeGreaterThanOrEqual(1);
			expect(interpolateStrokeWidths(widths, 0.5).side1).toBeLessThan(1);
		});
	});

	describe("Ancestor transform resolution", () => {
		it("should erase path inside a translated group (slice mode)", () => {
			// Path at local(0,0)→(100,0) inside a group translated by (200,100)
			// World position: (200,100)→(300,100)
			const groupedPath: Path = {
				...testPath,
				id: "path-in-group",
			};
			const groupLayer: Layer = {
				...testLayer,
				elementIds: ["path-in-group"],
			};
			const ctx = createMockToolContext({
				getCurrentLayer: vi.fn(() => groupLayer),
				getObjects: vi.fn(() => ({
					"path-in-group": groupedPath,
				})),
				getAncestorTransform: vi.fn(() => ({
					x: 200,
					y: 100,
					rotation: 0,
					scaleX: 1,
					scaleY: 1,
				})),
			});
			const sliceTool = new EraserTool(ctx, { width: 40, mode: "slice" });

			// Stroke at world(250,100) — middle of the group-translated path
			// screen(650,200) → world(250,100)
			sliceTool.onPointerDown(
				ev(650, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			sliceTool.onPointerMove(
				ev(700, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			sliceTool.onPointerUp(
				ev(700, 200),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).toHaveBeenCalledWith([
				"path-in-group",
			]);
		});

		it("should NOT erase path when stroke is at local position but wrong world position", () => {
			// Path inside group at (200,100). Stroke at world(50,0) would hit
			// local(50,0) but misses in world space.
			const groupedPath: Path = {
				...testPath,
				id: "path-in-group",
			};
			const groupLayer: Layer = {
				...testLayer,
				elementIds: ["path-in-group"],
			};
			const ctx = createMockToolContext({
				getCurrentLayer: vi.fn(() => groupLayer),
				getObjects: vi.fn(() => ({
					"path-in-group": groupedPath,
				})),
				getAncestorTransform: vi.fn(() => ({
					x: 200,
					y: 100,
					rotation: 0,
					scaleX: 1,
					scaleY: 1,
				})),
			});
			const sliceTool = new EraserTool(ctx, { width: 2, mode: "slice" });

			// Stroke at world(50,0) — would hit if no group transform
			sliceTool.onPointerDown(
				ev(450, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			sliceTool.onPointerMove(
				ev(460, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			sliceTool.onPointerUp(
				ev(460, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.deleteElements).not.toHaveBeenCalled();
		});

		it("should width-adjust path inside a rotated group", () => {
			// Thick path local(0,0)→(100,0) inside a group rotated 90°
			// After rotation: path vertical at world x=50, from world(50,-50) to world(50,50)
			// brushHalfSize=40, stroke extends x=[10,90]
			const groupedPath: Path = {
				id: "path-in-rotated-group",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				filters: [
					{
						processor: "stroke",
						paramData: {
							version: "1",
							params: {
								strokeColor: {
									type: "solid",
									color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
								},
								brushSettings: {
									version: 2,
									engine: "dab",
									strokeOpacity: 1,
									paintMode: "buildup",
									properties: { size: { base: 80 } },
									randomSeed: 0,
								},
							},
						},
					} as unknown as StrokeAppearance,
				],
				segments: testPath.segments,
				transform: createIdentityTransform(),
			};
			const groupLayer: Layer = {
				...testLayer,
				elementIds: ["path-in-rotated-group"],
			};
			const ctx = createMockToolContext({
				getCurrentLayer: vi.fn(() => groupLayer),
				getObjects: vi.fn(() => ({
					"path-in-rotated-group": groupedPath,
				})),
				// The group turns 90° and is moved so that local(0,0)→(100,0)
				// lands at world(50,-50)→(50,50).
				getAncestorTransform: vi.fn(() => ({
					x: 50,
					y: -50,
					rotation: Math.PI / 2,
					scaleX: 1,
					scaleY: 1,
				})),
			});
			const widthTool = new EraserTool(ctx, {
				width: 40,
				mode: "width-adjust",
			});

			// Erase at world(80,0) → screen(480,300). Distance from path (x=50) = 30.
			// In local: (50,-30), distance=30 > eraserRadius=20 → no slice
			// coarseHitRadius=20+40=60 > 30 → hit
			widthTool.onPointerDown(
				ev(480, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerMove(
				ev(490, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			widthTool.onPointerUp(
				ev(490, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(ctx.mockCommands.updateElement).toHaveBeenCalled();
		});
	});

	describe("Cursor", () => {
		it("should return SVG circle cursor", () => {
			const cursor = tool.getCursor();
			expect(cursor).toContain("none");
		});
	});
});

/** Straight-line segment in the shape EraserTool consumes. */
function lineSeg(sx: number, sy: number, ex: number, ey: number) {
	return {
		start: { x: sx, y: sy },
		cp1: { x: sx + (ex - sx) / 3, y: sy + (ey - sy) / 3 },
		cp2: { x: sx + ((ex - sx) * 2) / 3, y: sy + ((ey - sy) * 2) / 3 },
		end: { x: ex, y: ey },
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: false,
	};
}

/** Solid fill appearance with the given alpha and enabled flag. */
function fillFilter(alpha: number, enabled?: boolean): FillAppearance {
	return {
		processor: "fill",
		enabled,
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "solid",
					color: { type: "rgb", r: 1, g: 0, b: 0, a: alpha },
				},
			},
		},
	} as unknown as FillAppearance;
}

/** Drag a width-10 slice eraser across world(45,0)→(55,0), the middle of testPath. */
function eraseMiddleOfTestPath(ctx: ReturnType<typeof createMockToolContext>) {
	const eraser = new EraserTool(ctx, { width: 10, mode: "slice" });
	eraser.onPointerDown(
		ev(445, 300),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	eraser.onPointerMove(
		ev(455, 300),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	eraser.onPointerUp(
		ev(455, 300),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

/** Where a path sits on the stroke it was cut from, as ratios of that stroke's length. */
function strokeRange(path: Path): StrokeSpan {
	return strokeSpan(
		path.distanceStart ?? 0,
		measureSegmentsLength(path.segments),
		path.distanceEnd ?? 0,
	);
}

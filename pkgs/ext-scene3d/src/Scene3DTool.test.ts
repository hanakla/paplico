import {
	type CustomElement,
	createEmbeddedFileFromBytes,
	UI_THEME,
	type UIOverlay,
	type UIPrimitive,
} from "@paplico/core/custom-element";
import type { Vec3 } from "@paplico/core/schema";
import {
	createMockToolContext,
	ev,
	type MockToolContext,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "@paplico/core/testUtils";
import { proxy } from "valtio/vanilla";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifyEditorViewLanded } from "./editorView";
import { add3, cameraBasis, projectToNdc } from "./perspective/projection";
import { getCameraOrbitAngles, Scene3DTool } from "./Scene3DTool";
import type {
	Quat,
	Scene3DCamera,
	Scene3DDef,
	Scene3DElement,
	Scene3DNode,
} from "./schema";
import type { Scene3DServiceApi } from "./types";
import { type IKRigData, quatToAxisAngle } from "./vrm/ikSolver";

const GIZMO_KEY = "ext:paplico/scene3d/gizmo";
const CAMERA_CONTROLS_KEY = "ext:paplico/scene3d/camera-controls";

const service = vi.hoisted(() => ({
	raycastNode: vi.fn<Scene3DServiceApi["raycastNode"]>(),
	getNodeBounds: vi.fn<Scene3DServiceApi["getNodeBounds"]>(),
	getFigureRig: vi.fn<Scene3DServiceApi["getFigureRig"]>(),
}));
vi.mock("./loadScene3DService", () => ({
	loadScene3DService: async () => service,
	getScene3DServiceSync: () => service,
}));

interface Harness {
	tool: Scene3DTool;
	context: MockToolContext;
	commands: ReturnType<typeof createCommands>;
	element: Scene3DElement;
	def: Scene3DDef;
}

describe("Scene3DTool", () => {
	let tool: Scene3DTool;
	let context: MockToolContext;
	let commands: Harness["commands"];
	let element: Scene3DElement;
	let def: Scene3DDef;

	beforeEach(() => {
		service.raycastNode.mockReset().mockReturnValue(null);
		service.getNodeBounds.mockReset().mockReturnValue(null);
		service.getFigureRig.mockReset().mockReturnValue(null);
		({ tool, context, commands, element, def } = createHarness());
	});

	function down(x: number, y: number, overrides = {}): void {
		pointerDown(tool, x, y, overrides);
	}
	function move(x: number, y: number): void {
		pointerMove(tool, x, y);
	}
	function up(x: number, y: number): void {
		pointerUp(tool, x, y);
	}
	function doubleClick(x: number, y: number): void {
		down(x, y);
		up(x, y);
		tool.onDoubleClick(
			ev(x, y),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
	}
	function selectScene(): void {
		context.selectionSelectMultiple([element.id]);
		tool.refreshUI();
	}
	function isEditing(): boolean {
		return context.getIsolatedEdit() !== null;
	}
	function pressEscape(): boolean {
		return (
			tool.onKeyDown?.(
				new KeyboardEvent("keydown", { code: "Escape" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			) ?? false
		);
	}

	describe("selecting a scene", () => {
		it("should refuse creating a new scene and report the attempt when the current layer is locked", () => {
			vi.mocked(context.isCurrentLayerLocked).mockReturnValue(true);

			down(400, 300);
			up(400, 300);

			expect(context.onLayerLockedDrawAttempt).toHaveBeenCalledTimes(1);
			expect(commands.addCustomElement).not.toHaveBeenCalled();
		});

		it("should create a new scene and select it when clicking empty canvas", () => {
			down(100, 100);
			up(100, 100);

			// screen(100,100) → world(-300,200)
			expect(commands.addCustomElement.mock.calls[0][0]).toMatchObject({
				x: -300,
				y: 200,
				width: 400,
				height: 300,
				excludeFromExport: true,
			});
			expect(context.getSelectedElementIds()).toEqual([element.id]);
			expect(isEditing()).toBe(false);
		});

		it("should size the new element by the drag rectangle", () => {
			down(100, 100);
			move(300, 200);
			up(300, 200);

			// screen(100,100) → world(-300,200), screen(300,200) → world(-100,100):
			// center (-200,150), size 200×100
			expect(commands.addCustomElement.mock.calls[0][0]).toMatchObject({
				x: -200,
				y: 150,
				width: 200,
				height: 100,
			});
		});

		it("should select the scene under the pointer and show its camera controls", () => {
			context.findElementAtPoint.mockReturnValue(element);

			down(400, 300);
			up(400, 300);

			expect(commands.addCustomElement).not.toHaveBeenCalled();
			expect(context.getSelectedElementIds()).toEqual([element.id]);
			expect(isEditing()).toBe(false);
			expect(lastCameraControls(context)).not.toBeNull();
		});

		it("should show the camera controls of a scene that was selected before the tool", () => {
			context.selectionSelectMultiple([element.id]);

			tool.onSelectionHandedOver();

			expect(lastCameraControls(context)).not.toBeNull();
		});

		it("should drop the selection by a click on empty canvas without creating a scene", () => {
			selectScene();

			down(50, 50);
			up(50, 50);
			tool.refreshUI();

			expect(context.getSelectedElementIds()).toEqual([]);
			expect(commands.addCustomElement).not.toHaveBeenCalled();
			expect(lastCameraControls(context)).toBeNull();
		});

		it("should not pick a node by a click on the selected scene", () => {
			selectScene();
			service.raycastNode.mockReturnValue("node-box");

			down(400, 300);
			up(400, 300);

			expect(tool.state.selectedNodeId).toBeNull();
		});

		it("should turn the camera of the scene through a drawing that lies over it", () => {
			selectScene();
			context.findElementAtPoint.mockReturnValue({
				...element,
				id: "drawing",
				customType: "other/type",
			});

			down(400, 300);
			move(450, 310);
			up(450, 310);

			expect(commands.updateCustomElement).toHaveBeenCalledOnce();
			expect(commands.addCustomElement).not.toHaveBeenCalled();
		});

		it("should do nothing while the document is readonly", () => {
			context.isReadonly.mockReturnValue(true);
			selectScene();

			down(400, 300);

			expect(commands.addCustomElement).not.toHaveBeenCalled();
			expect(lastCameraControls(context)).toBeNull();
		});
	});

	describe("opening a scene", () => {
		it("should open the editor by a double click on the scene", () => {
			context.findElementAtPoint.mockReturnValue(element);

			doubleClick(400, 300);

			expect(context.getIsolatedEdit()?.elementId).toBe(element.id);
			expect(tool.state.editorCamera).toEqual(element.data.camera);
			expect(context.getSelectedElementIds()).toEqual([]);
		});

		it("should not open the editor by a double click on a camera control", () => {
			selectScene();
			context.uiHitTest.mockReturnValue({
				overlayKey: CAMERA_CONTROLS_KEY,
				hitId: "view-x+",
			});

			doubleClick(548, 202);

			expect(isEditing()).toBe(false);
		});

		it("should add nodes only while the scene is open", async () => {
			selectScene();

			tool.addPrimitive("cone");
			const added = await tool.addModel(new Uint8Array([1]), "a.glb");

			expect(added).toBe(false);
			expect(commands.setCustomElementSharedData).not.toHaveBeenCalled();
		});
	});

	describe("tool switching", () => {
		it("should close the editor when the tool is disposed", () => {
			tool.enterEditorForElement(element);

			tool.onCancel();
			tool.dispose();

			expect(isEditing()).toBe(false);
		});
	});

	describe("camera orbit", () => {
		beforeEach(() => {
			selectScene();
		});

		it("should preview the orbited camera during drag without touching Yjs", () => {
			down(400, 300);
			move(450, 300);

			expect(commands.updateCustomElement).not.toHaveBeenCalled();
			const camera = lastPreviewedCamera(context);
			expect(camera).not.toBeNull();
			const preview = camera as Scene3DCamera;
			// Orbit keeps the target and the distance to it; the position moves.
			expect(preview.target).toEqual(element.data.camera.target);
			expect(preview.position).not.toEqual(element.data.camera.position);
			expect(distance(preview.position, preview.target)).toBeCloseTo(
				distance(element.data.camera.position, element.data.camera.target),
				6,
			);
		});

		it("should lock the pointer for as long as the camera drag lasts", () => {
			down(400, 300);
			move(450, 330);
			expect(tool.shouldLockPointer()).toBe(true);

			up(450, 330);
			expect(tool.shouldLockPointer()).toBe(false);
		});

		it("should turn the scene with the pointer", () => {
			// The corner of the scene that faces the camera, off its target.
			const near: Vec3 = [0.4, 1.2, 0.6];
			const before = projectToNdc(near, element.data.camera, 4 / 3)!;

			down(400, 300);
			move(450, 330);

			const after = projectToNdc(near, lastPreviewedCamera(context)!, 4 / 3)!;
			// Right and down, where the pointer went.
			expect(after.x).toBeGreaterThan(before.x);
			expect(after.y).toBeLessThan(before.y);
		});

		it("should not take a click with a trembling hand for a drag", () => {
			down(400, 300);
			move(401, 301);
			expect(tool.shouldLockPointer()).toBe(false);
			up(401, 301);

			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should commit the camera once on pointer-up and clear the preview", () => {
			down(400, 300);
			move(450, 310);
			up(450, 310);

			expect(commands.updateCustomElement).toHaveBeenCalledOnce();
			const [committedId, updates] = commands.updateCustomElement.mock.calls[0];
			expect(committedId).toBe(element.id);
			const committed = (updates as CameraUpdate).data.camera;
			expect(committed.position).not.toEqual(element.data.camera.position);
			// Preview cleared after the commit.
			expect(context.previewCustomElement.mock.calls.at(-1)).toEqual([
				element.id,
				null,
			]);
		});

		it("should not commit anything for a click without movement", () => {
			down(400, 300);
			up(400, 300);

			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should cancel the drag on Escape without committing", () => {
			down(400, 300);
			move(500, 300);

			expect(pressEscape()).toBe(true);
			expect(context.previewCustomElement.mock.calls.at(-1)).toEqual([
				element.id,
				null,
			]);

			up(500, 300);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});
	});

	describe("camera pan (shift+drag)", () => {
		beforeEach(() => {
			selectScene();
		});

		it("should move position and target together, keeping their offset", () => {
			down(400, 300, { shiftKey: true });
			move(430, 320);

			const camera = lastPreviewedCamera(context) as Scene3DCamera;
			expect(camera.target).not.toEqual(element.data.camera.target);
			const positionDelta = sub(camera.position, element.data.camera.position);
			const targetDelta = sub(camera.target, element.data.camera.target);
			for (let i = 0; i < 3; i++) {
				expect(positionDelta[i]).toBeCloseTo(targetDelta[i], 6);
			}
		});
	});

	describe("camera pan (right-click drag)", () => {
		beforeEach(() => {
			selectScene();
		});

		it("should move position and target together, keeping their offset", () => {
			down(400, 300, { button: 2 });
			move(430, 320);

			const camera = lastPreviewedCamera(context) as Scene3DCamera;
			expect(camera.target).not.toEqual(element.data.camera.target);
			const positionDelta = sub(camera.position, element.data.camera.position);
			const targetDelta = sub(camera.target, element.data.camera.target);
			for (let i = 0; i < 3; i++) {
				expect(positionDelta[i]).toBeCloseTo(targetDelta[i], 6);
			}
		});
	});

	describe("camera numbers", () => {
		beforeEach(() => {
			selectScene();
		});

		function committedCamera(): Scene3DCamera {
			return (
				commands.updateCustomElement.mock.calls.at(-1)![1] as CameraUpdate
			).data.camera;
		}

		it("should place the camera at a point and keep the direction it looks in", () => {
			tool.setCameraPosition([1, 1.5, 2]);

			const camera = committedCamera();
			expect(camera.position).toEqual([1, 1.5, 2]);
			const { position, target } = element.data.camera;
			for (const i of [0, 1, 2]) {
				expect(camera.target[i] - camera.position[i]).toBeCloseTo(
					target[i] - position[i],
					6,
				);
			}
		});

		it("should keep the size of what is at the target when the field of view changes", () => {
			const { camera: before } = element.data;
			const point: Vec3 = [0, 2, 0];
			// A point in the plane of the target that faces the camera.
			const offset = cameraBasis(before).up;
			const atTarget = add3(before.target, offset);

			tool.setCameraFov(20);

			const camera = committedCamera();
			expect(camera.fovDeg).toBe(20);
			expect(projectToNdc(atTarget, camera, 4 / 3)!.y).toBeCloseTo(
				projectToNdc(atTarget, before, 4 / 3)!.y,
				6,
			);
			// The perspective of the rest does change.
			expect(projectToNdc(point, camera, 4 / 3)!.y).not.toBeCloseTo(
				projectToNdc(point, before, 4 / 3)!.y,
				3,
			);
		});

		it("should turn around the selected node like a drag", () => {
			tool.state.selectedNodeId = "node-box";
			const pivot = def.nodes[0].transform.position;

			tool.setCameraOrbit(120, 10);

			const camera = committedCamera();
			expect(getCameraOrbitAngles(camera).yawDeg).toBeCloseTo(120, 6);
			expect(getCameraOrbitAngles(camera).pitchDeg).toBeCloseTo(10, 6);
			expect(distance(camera.position, pivot)).toBeCloseTo(
				distance(element.data.camera.position, pivot),
				6,
			);
		});
	});

	describe("camera controls on the canvas", () => {
		beforeEach(() => {
			selectScene();
		});

		function committedCamera(): Scene3DCamera {
			return (
				commands.updateCustomElement.mock.calls.at(-1)![1] as CameraUpdate
			).data.camera;
		}

		/** Press the control, move the pointer by the offset and release it. */
		function dragControl(hitId: string, dx = 0, dy = 0): void {
			context.uiHitTest.mockReturnValue({
				overlayKey: CAMERA_CONTROLS_KEY,
				hitId,
			});
			down(548, 202);
			if (dx || dy) move(548 + dx, 202 + dy);
			up(548 + dx, 202 + dy);
		}

		it("should turn the camera by a drag of the view ball", () => {
			dragControl("ball", 40, 0);

			expect(getCameraOrbitAngles(committedCamera()).yawDeg).toBeLessThan(
				getCameraOrbitAngles(element.data.camera).yawDeg,
			);
		});

		it("should look along an axis by a click on its end", () => {
			dragControl("view-x+");

			const { yawDeg, pitchDeg } = getCameraOrbitAngles(committedCamera());
			expect(yawDeg).toBeCloseTo(90, 6);
			expect(pitchDeg).toBeCloseTo(0, 6);
		});

		it("should keep the horizontal angle when it looks from above", () => {
			dragControl("view-y+");

			const { yawDeg, pitchDeg } = getCameraOrbitAngles(committedCamera());
			expect(yawDeg).toBeCloseTo(
				getCameraOrbitAngles(element.data.camera).yawDeg,
				4,
			);
			expect(pitchDeg).toBeGreaterThan(85);
		});

		it("should pan and dolly by a drag of their buttons", () => {
			const before = element.data.camera;

			dragControl("pan", 30, 0);
			expect(committedCamera().target).not.toEqual(before.target);

			dragControl("dolly", 0, -50);
			expect(committedCamera().target).toEqual(before.target);
			expect(
				distance(committedCamera().position, committedCamera().target),
			).toBeLessThan(distance(before.position, before.target));
		});

		it("should frame the whole scene, or the selected node, by a click", () => {
			service.getNodeBounds.mockReturnValue({
				min: [-1, 0, -1],
				max: [1, 2, 1],
			});

			dragControl("frame");
			expect(service.getNodeBounds.mock.lastCall![0].nodeId).toBe(undefined);

			tool.state.selectedNodeId = "node-box";
			dragControl("frame");
			expect(service.getNodeBounds.mock.lastCall![0].nodeId).toBe("node-box");
		});

		it("should keep the selection through a click on the controls", () => {
			tool.state.selectedNodeId = "node-box";

			dragControl("ball");

			expect(tool.state.selectedNodeId).toBe("node-box");
		});
	});

	describe("scene editor", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
		});

		function wheel(x: number, y: number, deltaY: number) {
			return (
				tool.onWheel?.(
					{ x, y, deltaY, ctrlKey: false },
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				) ?? false
			);
		}

		it("should start from the element's camera", () => {
			expect(tool.state.editorCamera).toEqual(element.data.camera);
		});

		it("should orbit its own camera and leave the element's camera alone", () => {
			down(400, 300);
			move(450, 310);
			up(450, 310);

			const camera = tool.state.editorCamera!;
			expect(camera.target).toEqual(element.data.camera.target);
			expect(camera.position).not.toEqual(element.data.camera.position);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
			expect(context.previewCustomElement).not.toHaveBeenCalled();
		});

		it("should dolly on a wheel anywhere on the canvas without writing the element", () => {
			// screen(50,50) lies outside the element's 400×300 rect.
			expect(wheel(50, 50, -120)).toBe(true);

			const camera = tool.state.editorCamera!;
			expect(distance(camera.position, camera.target)).toBeLessThan(
				distance(element.data.camera.position, element.data.camera.target),
			);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should move only its own camera from the panel's camera controls", () => {
			tool.setCameraZoom(3);
			tool.setCameraOrbit(30, 10);
			tool.setCameraFov(30);
			tool.setCameraPosition([1, 2, 3]);

			expect(tool.state.editorCamera).not.toEqual(element.data.camera);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should put the camera back where the drag started on Escape", () => {
			const before = tool.state.editorCamera;
			down(400, 300);
			move(450, 310);

			expect(pressEscape()).toBe(true);

			expect(tool.state.editorCamera).toEqual(before);
		});

		it("should pick nodes outside the element's frame, in the frame's view extended", () => {
			service.raycastNode.mockReturnValue("node-box");

			// screen(50,50) → world(-350,250) → NDC (-1.75, 1.667) of the
			// 400×300 frame: outside it, on the same projection.
			down(50, 50);
			up(50, 50);

			const request = service.raycastNode.mock.calls[0][0];
			expect(request.ndcX).toBeCloseTo(-1.75, 6);
			expect(request.ndcY).toBeCloseTo(250 / 150, 6);
			expect(request.aspect).toBeCloseTo(400 / 300, 6);
			expect(request.camera).toEqual(tool.state.editorCamera);
			expect(tool.state.selectedNodeId).toBe("node-box");
		});

		it("should snap an orbit to the nearest axis view while Shift is held", () => {
			down(400, 300);
			pointerMove(tool, 420, 290, { shiftKey: true });

			const camera = tool.state.editorCamera!;
			const [x, y, z] = [0, 1, 2].map(
				(i) => camera.position[i] - camera.target[i],
			);
			// Start [4,2,6] off the target: the nearest axis view is the front.
			expect(x).toBeCloseTo(0, 6);
			expect(y).toBeCloseTo(0, 6);
			expect(z).toBeGreaterThan(0);
			expect(distance(camera.position, camera.target)).toBeCloseTo(
				distance(element.data.camera.position, element.data.camera.target),
				6,
			);
		});

		it("should not snap an orbit of the selected scene", () => {
			pressEscape();
			down(400, 300);
			pointerMove(tool, 420, 290, { shiftKey: true });

			const camera = lastPreviewedCamera(context);
			const preview = camera as Scene3DCamera;
			expect(preview.position[0] - preview.target[0]).not.toBeCloseTo(0, 3);
		});

		it("should close and select the scene on Escape", () => {
			pressEscape();

			expect(context.getSelectedElementIds()).toEqual([element.id]);
			expect(context.complete).not.toHaveBeenCalled();
			expect(tool.state.editorCamera).toBeNull();
			expect(context.getIsolatedEdit()).toBeNull();
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should close and select the scene by a double click beside every node", () => {
			// Outside the frame of the element, where a click on the canvas drops
			// the selection.
			doubleClick(50, 50);
			down(50, 50);
			up(50, 50);

			expect(isEditing()).toBe(false);
			expect(context.getSelectedElementIds()).toEqual([element.id]);
			expect(commands.addCustomElement).not.toHaveBeenCalled();
		});

		it("should stay open for a double click on a node or on a handle", () => {
			service.raycastNode.mockReturnValue("node-box");
			doubleClick(400, 300);
			down(400, 300);
			up(400, 300);
			expect(isEditing()).toBe(true);

			service.raycastNode.mockReturnValue(null);
			context.uiHitTest.mockReturnValue({
				overlayKey: "ext:paplico/scene3d/gizmo",
				hitId: "axis-x",
			});
			doubleClick(460, 300);
			down(460, 300);
			up(460, 300);
			expect(isEditing()).toBe(true);
		});

		it("should turn the camera when the second press of a double click is dragged", () => {
			doubleClick(50, 50);
			down(50, 50);
			move(120, 50);
			up(120, 50);

			expect(isEditing()).toBe(true);
			expect(tool.state.editorCamera).not.toEqual(element.data.camera);
		});

		it("should move the view to the area of a picture once it has landed", () => {
			const shown = context.getIsolatedEdit()?.editorView as CustomElement;
			// The canvas is 800×600 at zoom 1 with its centre on the element.
			expect(shown).toMatchObject({ x: 0, y: 0, width: 800, height: 600 });

			context.getViewport.mockReturnValue({
				viewport: { ...testViewport, zoom: 2 },
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			notifyEditorViewLanded(shown);
			const zoomed = context.getIsolatedEdit()?.editorView as CustomElement;
			expect(zoomed).toMatchObject({ width: 800, height: 600 });

			notifyEditorViewLanded(zoomed);
			expect(context.getIsolatedEdit()?.editorView).toMatchObject({
				width: 400,
				height: 300,
			});
		});
	});

	describe("framing the camera", () => {
		const BOUNDS = { min: [9, 0, -1], max: [11, 2, 1] } satisfies {
			min: Vec3;
			max: Vec3;
		};

		beforeEach(() => {
			selectScene();
			service.getNodeBounds.mockReturnValue(BOUNDS);
		});

		function committedCamera(): Scene3DCamera {
			return (
				commands.updateCustomElement.mock.calls.at(-1)![1] as CameraUpdate
			).data.camera;
		}

		it("should aim at the scene's centre, keeping the view direction, at the distance it fits", () => {
			tool.frameSelectionOrScene();

			expect(service.getNodeBounds.mock.calls[0][0].nodeId).toBe(undefined);
			const camera = committedCamera();
			expect(camera.target).toEqual([10, 1, 0]);
			const before = distance(
				element.data.camera.position,
				element.data.camera.target,
			);
			const after = distance(camera.position, camera.target);
			for (const i of [0, 1, 2]) {
				expect((camera.position[i] - camera.target[i]) / after).toBeCloseTo(
					(element.data.camera.position[i] - element.data.camera.target[i]) /
						before,
					6,
				);
			}
			// Bounding sphere √3 m in a 50° view: √3 / sin(25°).
			expect(after).toBeCloseTo(
				Math.sqrt(3) / Math.sin((25 * Math.PI) / 180),
				6,
			);
		});

		it("should measure the selected node alone", () => {
			tool.state.selectedNodeId = "node-box";

			tool.frameSelectionOrScene();

			expect(service.getNodeBounds.mock.calls[0][0].nodeId).toBe("node-box");
			expect(committedCamera().target).toEqual([10, 1, 0]);
		});

		it("should leave the camera alone while the nodes have no geometry yet", () => {
			service.getNodeBounds.mockReturnValue(null);

			tool.frameSelectionOrScene();

			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});
	});

	describe("nodes of the edited scene", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
		});

		it("should copy the selected node beside it and select the copy", () => {
			tool.state.selectedNodeId = "node-box";
			commands.setCustomElementSharedData.mockImplementation(
				(_id, { data }) => {
					def.nodes = data?.nodes as Scene3DNode[];
				},
			);
			const [original] = def.nodes;
			tool.duplicateSelectedNode();

			const [box, copy] = committedNodes(commands);
			expect(box).toEqual(original);
			expect(copy.transform.position).toEqual([0.3, 0.5, 0.3]);
			expect(tool.state.selectedNodeId).toBe(copy.id);
		});

		it("should delete the selected node", () => {
			tool.state.selectedNodeId = "node-box";
			tool.deleteSelectedNode();

			expect(committedNodes(commands)).toEqual([]);
			expect(tool.state.selectedNodeId).toBeNull();
		});

		it("should store a model file and name it as a resource of the scene", async () => {
			commands.addEmbeddedFile.mockReturnValue("stored-vrm");

			expect(await tool.addModel(new Uint8Array([1, 2]), "Hero.VRM")).toBe(
				true,
			);

			const file = await createEmbeddedFileFromBytes(
				new Uint8Array([1, 2]),
				"Hero.VRM",
				"model/gltf-binary",
			);
			expect(commands.addEmbeddedFile.mock.calls[0][0].hash).toBe(file.hash);
			expect(committedNodes(commands).at(-1)).toMatchObject({
				kind: "figure",
				resourceUid: "stored-vrm",
			});
			expect(
				commands.setCustomElementSharedData.mock.lastCall?.[1].resourceUids,
			).toEqual(["stored-vrm"]);
		});

		it("should keep nodes it cannot read when it writes the others", () => {
			const unknown = { id: "future", kind: "particles" };
			def.nodes.push(unknown as unknown as Scene3DNode);

			tool.addPrimitive("cone");

			expect(committedNodes(commands)).toContainEqual(unknown);
		});
	});

	describe("camera touch gesture (two-finger pan + pinch dolly)", () => {
		beforeEach(() => {
			selectScene();
		});

		function gesture(
			phase: "start" | "update" | "end",
			centerX: number,
			centerY: number,
			scale: number,
		) {
			return (
				tool.onTouchGesture?.(
					{
						phase,
						centerX,
						centerY,
						deltaX: 0,
						deltaY: 0,
						scale,
					},
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				) ?? false
			);
		}

		it("should not claim a gesture starting outside the element rect", () => {
			expect(gesture("start", 50, 50, 1)).toBe(false);
			expect(context.previewCustomElement).not.toHaveBeenCalled();
		});

		it("should dolly in on pinch-out and commit once on end", () => {
			expect(gesture("start", 400, 300, 1)).toBe(true);
			expect(gesture("update", 400, 300, 2)).toBe(true);

			const preview = lastPreviewedCamera(context);
			const camera = preview as Scene3DCamera;
			// Pinching out to 2x halves the camera-to-target distance.
			expect(distance(camera.position, camera.target)).toBeCloseTo(
				distance(element.data.camera.position, element.data.camera.target) / 2,
				6,
			);

			expect(gesture("end", 0, 0, 1)).toBe(true);
			expect(commands.updateCustomElement).toHaveBeenCalledOnce();
			// Preview cleared after the commit.
			expect(context.previewCustomElement.mock.calls.at(-1)).toEqual([
				element.id,
				null,
			]);
		});

		it("should pan the camera with the centroid, keeping the view offset", () => {
			expect(gesture("start", 400, 300, 1)).toBe(true);
			expect(gesture("update", 450, 300, 1)).toBe(true);

			const preview = lastPreviewedCamera(context);
			const camera = preview as Scene3DCamera;
			// Pan moves position and target together (same offset, same distance).
			expect(camera.target).not.toEqual(element.data.camera.target);
			const movedOffset = [
				camera.position[0] - camera.target[0],
				camera.position[1] - camera.target[1],
				camera.position[2] - camera.target[2],
			];
			const startOffset = [
				element.data.camera.position[0] - element.data.camera.target[0],
				element.data.camera.position[1] - element.data.camera.target[1],
				element.data.camera.position[2] - element.data.camera.target[2],
			];
			expect(movedOffset[0]).toBeCloseTo(startOffset[0], 6);
			expect(movedOffset[1]).toBeCloseTo(startOffset[1], 6);
			expect(movedOffset[2]).toBeCloseTo(startOffset[2], 6);
		});

		it("should not commit anything for a gesture without updates", () => {
			expect(gesture("start", 400, 300, 1)).toBe(true);
			expect(gesture("end", 0, 0, 1)).toBe(true);

			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});
	});

	describe("camera dolly (wheel)", () => {
		beforeEach(() => {
			selectScene();
		});

		function wheel(x: number, y: number, deltaY: number, ctrlKey = false) {
			return (
				tool.onWheel?.(
					{ x, y, deltaY, ctrlKey },
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				) ?? false
			);
		}

		it("should dolly toward the target on wheel-up over the element", () => {
			expect(wheel(400, 300, -120)).toBe(true);

			const camera = (
				commands.updateCustomElement.mock.calls[0][1] as CameraUpdate
			).data.camera;
			expect(distance(camera.position, camera.target)).toBeLessThan(
				distance(element.data.camera.position, element.data.camera.target),
			);
			expect(camera.target).toEqual(element.data.camera.target);
		});

		it("should ignore wheel outside the element rect", () => {
			expect(wheel(50, 50, -120)).toBe(false);
			expect(wheel(50, 50, -5, true)).toBe(false);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should dolly with trackpad pinch (ctrl+wheel) over the element", () => {
			expect(wheel(400, 300, -5, true)).toBe(true);

			const camera = (
				commands.updateCustomElement.mock.calls[0][1] as CameraUpdate
			).data.camera;
			expect(distance(camera.position, camera.target)).toBeLessThan(
				distance(element.data.camera.position, element.data.camera.target),
			);
		});

		it("should accumulate distance across repeated wheel ticks", () => {
			expect(wheel(400, 300, 120)).toBe(true);
			const first = (
				commands.updateCustomElement.mock.calls[0][1] as CameraUpdate
			).data.camera;

			// Reflect the committed camera as the real document update would.
			context.getElement.mockReturnValue({
				...element,
				data: { ...element.data, camera: first },
			});
			expect(wheel(400, 300, 120)).toBe(true);

			const second = (
				commands.updateCustomElement.mock.calls[1][1] as CameraUpdate
			).data.camera;
			expect(distance(second.position, second.target)).toBeGreaterThan(
				distance(first.position, first.target),
			);
		});
	});

	describe("primitive insertion", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
		});

		it("should add a primitive via the public addPrimitive entry point and select it", () => {
			tool.addPrimitive("cone");

			const node = committedNodes(commands).at(-1)!;
			expect(committedNodes(commands)).toHaveLength(2);
			expect(node).toMatchObject({ kind: "primitive", shape: "cone" });
			expect(tool.state.selectedNodeId).toBe(node.id);
		});

		it("should not add primitives from number keys (moved to the panel)", () => {
			const handled = tool.onKeyDown?.(
				new KeyboardEvent("keydown", { code: "Digit2" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(false);
			expect(commands.setCustomElementSharedData).not.toHaveBeenCalled();
		});
	});

	describe("node selection and move gizmo", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
			service.raycastNode.mockReturnValue("node-box");
		});

		it("should raycast with element-local NDC and select the hit node", () => {
			// screen(500,225) → world(100,75) → NDC (0.5, 0.5) in the 400×300 rect
			down(500, 225);
			up(500, 225);

			const request = service.raycastNode.mock.calls[0][0];
			expect(request.sceneId).toBe("scene-1");
			expect(request.ndcX).toBeCloseTo(0.5, 6);
			expect(request.ndcY).toBeCloseTo(0.5, 6);
			expect(request.aspect).toBeCloseTo(400 / 300, 6);
			expect(tool.state.selectedNodeId).toBe("node-box");

			const overlay = lastGizmoOverlay(context);
			expect(overlay).not.toBeNull();
			const hitIds = overlay!.primitives.map((p) => p.hitId);
			expect(hitIds).toEqual(
				expect.arrayContaining(["axis-x", "axis-y", "axis-z", "plane"]),
			);
		});

		it("should deselect the node when clicking empty space (raycast miss)", () => {
			down(400, 300);
			up(400, 300);
			expect(tool.state.selectedNodeId).toBe("node-box");

			service.raycastNode.mockReturnValue(null);
			down(250, 180);
			up(250, 180);

			expect(tool.state.selectedNodeId).toBeNull();
			expect(lastGizmoOverlay(context)).toBeNull();
		});

		it("should keep the node selected through a camera drag on empty space", () => {
			down(400, 300);
			up(400, 300);
			service.raycastNode.mockReturnValue(null);

			down(250, 180);
			move(300, 200);
			up(300, 200);

			expect(tool.state.selectedNodeId).toBe("node-box");
		});

		it("should turn the camera by a drag that starts on a node, without selecting it", () => {
			down(400, 300);
			move(460, 300);
			up(460, 300);

			expect(tool.state.editorCamera).not.toEqual(element.data.camera);
			expect(tool.state.selectedNodeId).toBeNull();
		});

		it("should orbit around the selected node instead of the camera target", () => {
			down(400, 300);
			up(400, 300);
			service.raycastNode.mockReturnValue(null);
			const node = def.nodes.find((n) => n.id === "node-box")!;
			const pivot = node.transform.position;

			down(250, 180);
			move(330, 200);

			const preview = tool.state.editorCamera!;
			// The camera and its target swing together around the node.
			expect(preview.target).not.toEqual(element.data.camera.target);
			expect(distance(preview.position, pivot)).toBeCloseTo(
				distance(element.data.camera.position, pivot),
				6,
			);
			expect(distance(preview.target, pivot)).toBeCloseTo(
				distance(element.data.camera.target, pivot),
				6,
			);
			expect(distance(preview.position, preview.target)).toBeCloseTo(
				distance(element.data.camera.position, element.data.camera.target),
				6,
			);
		});

		it("should move the node along the world X axis via the axis arrow and commit once", () => {
			down(400, 300);
			up(400, 300);

			const committed = dragAlongAxisXArrow({
				tool,
				context,
				commands,
				element,
				def: makeDef(),
			});

			// Preview carried the node moved along world X only.
			const [previewSceneId, previewNodes] =
				context.previewCustomElementSharedData.mock.calls.findLast(
					([, data]) => data,
				)!;
			expect(previewSceneId).toBe("scene-1");
			const previewBox = (previewNodes?.nodes as Scene3DDef["nodes"]).find(
				(n) => n.id === "node-box",
			)!;
			expect(previewBox.kind).toBe("primitive");
			const previewPos = (previewBox as { transform: { position: Vec3 } })
				.transform.position;
			expect(previewPos[0]).toBeGreaterThan(0);
			expect(previewPos[1]).toBe(0.5);
			expect(previewPos[2]).toBe(0);

			expect(commands.setCustomElementSharedData).toHaveBeenCalledOnce();
			expect(committed[0]).toBeGreaterThan(0);
			expect(committed[1]).toBe(0.5);
			expect(committed[2]).toBe(0);
			// Node preview cleared after the commit.
			expect(context.previewCustomElementSharedData.mock.calls.at(-1)).toEqual([
				"scene-1",
				null,
			]);
			// The whole gesture wrote Yjs exactly once (via setCustomElementSharedData).
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});
	});

	describe("alt-drag duplicate", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
			service.raycastNode.mockReturnValue("node-box");
			down(400, 300);
			up(400, 300);
		});

		it("should add a moved copy instead of moving the original", () => {
			const arrow = lastGizmoOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "arrow" }> =>
					p.hitId === "axis-x",
			)!;
			const grab = worldToScreenPoint({
				x: (arrow.x1 + arrow.x2) / 2,
				y: (arrow.y1 + arrow.y2) / 2,
			});
			const drop = worldToScreenPoint({
				x: (arrow.x1 + arrow.x2) / 2 + (arrow.x2 - arrow.x1),
				y: (arrow.y1 + arrow.y2) / 2 + (arrow.y2 - arrow.y1),
			});

			down(grab.x, grab.y, { altKey: true });
			move(drop.x, drop.y);
			up(drop.x, drop.y);

			// The original stays untouched; a single new node is added at the
			// drop position and gets selected.
			expect(committedNodes(commands)[0]).toEqual(def.nodes[0]);
			expect(commands.setCustomElementSharedData).toHaveBeenCalledOnce();
			const added = committedNodes(commands).at(-1)!;
			expect(committedNodes(commands)).toHaveLength(2);
			expect(added.id).not.toBe("node-box");
			expect(added).toMatchObject({ kind: "primitive", shape: "box" });
			expect(added.transform.position[0]).toBeGreaterThan(0);
			expect(tool.state.selectedNodeId).toBe(added.id);
		});
	});

	describe("rotation gizmo", () => {
		beforeEach(() => {
			tool.enterEditorForElement(element);
			service.raycastNode.mockReturnValue("node-box");
			down(400, 300);
			up(400, 300);
		});

		it("should show rotation rings alongside the move handles", () => {
			const hitIds = lastGizmoOverlay(context)!.primitives.map((p) => p.hitId);
			expect(hitIds).toEqual(
				expect.arrayContaining(["rotate-x", "rotate-y", "rotate-z"]),
			);
		});

		it("should highlight the hovered handle in the shared hover color", () => {
			const ring = lastGizmoOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "rotate-y",
			)!;
			const point = worldToScreenPoint(ring.points[0]);

			// Hover (no button): the ring re-renders in the highlight color.
			move(point.x, point.y);
			const hovered = lastGizmoOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "rotate-y",
			)!;
			expect(hovered.stroke?.color).toEqual(UI_THEME.colors.gizmoHandleHover);

			// Leaving the handle restores the base color.
			move(10, 10);
			const rested = lastGizmoOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "rotate-y",
			)!;
			expect(rested.stroke?.color).not.toEqual(
				UI_THEME.colors.gizmoHandleHover,
			);
		});

		it("should scale one component by dragging an axis scale box", () => {
			const overlay = lastGizmoOverlay(context)!;
			const box = overlay.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "rect" }> =>
					p.hitId === "scale-x",
			)!;
			const center = planeHandleOf(overlay);
			const start = worldToScreenPoint({ x: box.cx, y: box.cy });
			// Doubling the projection along the axis doubles only that component.
			const end = worldToScreenPoint({
				x: center.cx + (box.cx - center.cx) * 2,
				y: center.cy + (box.cy - center.cy) * 2,
			});

			down(start.x, start.y);
			move(end.x, end.y);
			up(end.x, end.y);

			expect(commands.setCustomElementSharedData).toHaveBeenCalledOnce();
			const patch = committedNodes(commands)[0] as {
				transform: { scale: Vec3 };
			};
			expect(patch.transform.scale[0]).toBeCloseTo(2, 6);
			expect(patch.transform.scale[1]).toBeCloseTo(1, 6);
			expect(patch.transform.scale[2]).toBeCloseTo(1, 6);
		});

		it("should scale the node uniformly by dragging the scale handle and commit once", () => {
			const overlay = lastGizmoOverlay(context)!;
			const handle = overlay.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "diamond" }> =>
					p.hitId === "scale",
			)!;
			// The plane rect sits on the node's projected center (ratio pivot).
			const center = planeHandleOf(overlay);
			const start = worldToScreenPoint({ x: handle.cx, y: handle.cy });
			// Doubling the distance from the center doubles the scale.
			const end = worldToScreenPoint({
				x: center.cx + (handle.cx - center.cx) * 2,
				y: center.cy + (handle.cy - center.cy) * 2,
			});

			down(start.x, start.y);
			move(end.x, end.y);
			up(end.x, end.y);

			expect(commands.setCustomElementSharedData).toHaveBeenCalledOnce();
			const patch = committedNodes(commands)[0] as {
				transform: { scale: Vec3 };
			};
			expect(patch.transform.scale[0]).toBeCloseTo(2, 6);
			expect(patch.transform.scale[1]).toBeCloseTo(2, 6);
			expect(patch.transform.scale[2]).toBeCloseTo(2, 6);
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
		});

		it("should keep the ring at a fixed on-screen size across zoom in/out", () => {
			const radiusAtZoom1 = ringWorldRadius(lastGizmoOverlay(context)!);

			// Zoom in 2x: the canvas-world radius halves exactly (the ring is
			// built from the projection linearized at the node center).
			context.getViewport.mockReturnValue({
				viewport: { ...testViewport, zoom: 2 },
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			tool.refreshUI();
			expect(ringWorldRadius(lastGizmoOverlay(context)!)).toBeCloseTo(
				radiusAtZoom1 / 2,
				6,
			);

			// Zoom out to 0.25x: the radius grows 4x without perspective warping
			// (the regression case — huge 3D rings distorted or vanished).
			context.getViewport.mockReturnValue({
				viewport: { ...testViewport, zoom: 0.25 },
				canvasWidth: testCanvasWidth,
				canvasHeight: testCanvasHeight,
			});
			tool.refreshUI();
			expect(ringWorldRadius(lastGizmoOverlay(context)!)).toBeCloseTo(
				radiusAtZoom1 * 4,
				6,
			);
		});

		it("should rotate the node around world Y by dragging its ring and commit once", () => {
			const ring = lastGizmoOverlay(context)!.primitives.find(
				(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
					p.hitId === "rotate-y",
			)!;
			const start = worldToScreenPoint(ring.points[0]);
			// A quarter of the ring's samples ahead — stays on the ring path.
			const end = worldToScreenPoint(ring.points[8]);

			down(start.x, start.y);
			move(end.x, end.y);
			up(end.x, end.y);

			expect(commands.setCustomElementSharedData).toHaveBeenCalledOnce();
			const patch = committedNodes(commands)[0] as {
				transform: { rotation: Quat };
			};
			const { axis, angle } = quatToAxisAngle(patch.transform.rotation);
			expect(Math.abs(angle)).toBeGreaterThan(0.5);
			expect(Math.abs(axis[1])).toBeCloseTo(1, 3);
			expect(Math.abs(axis[0])).toBeLessThan(1e-3);
			expect(Math.abs(axis[2])).toBeLessThan(1e-3);
			// Position untouched; the whole gesture wrote once via commit.
			expect(commands.updateCustomElement).not.toHaveBeenCalled();
			// Node preview cleared after the commit.
			expect(context.previewCustomElementSharedData.mock.calls.at(-1)).toEqual([
				"scene-1",
				null,
			]);
		});
	});

	describe("rotated element (45°)", () => {
		const ROTATION = Math.PI / 4;

		it("should place the gizmo on the rotated pixels (rotated image of the local origin)", () => {
			// Baseline: identity transform — gizmo origin in local coordinates.
			const base = createHarness();
			service.raycastNode.mockReturnValue("node-box");
			base.tool.enterEditorForElement(base.element);
			pointerDown(base.tool, 400, 300);
			pointerUp(base.tool, 400, 300);
			const basePlane = planeHandleOf(lastGizmoOverlay(base.context)!);

			// Rotated element: the same handle must land on the rotated image
			// of that local point (transform pivots at the rect center (0,0)).
			const rotated = createHarness({ rotation: ROTATION });
			service.raycastNode.mockReturnValue("node-box");
			rotated.tool.enterEditorForElement(rotated.element);
			pointerDown(rotated.tool, 400, 300);
			pointerUp(rotated.tool, 400, 300);
			const rotatedPlane = planeHandleOf(lastGizmoOverlay(rotated.context)!);

			const expected = rotatePoint(
				{ x: basePlane.cx, y: basePlane.cy },
				ROTATION,
			);
			expect(rotatedPlane.cx).toBeCloseTo(expected.x, 6);
			expect(rotatedPlane.cy).toBeCloseTo(expected.y, 6);
		});

		it("should raycast the same NDC when the pointer follows the rotated pixels", () => {
			const rotated = createHarness({ rotation: ROTATION });
			service.raycastNode.mockReturnValue("node-box");
			rotated.tool.enterEditorForElement(rotated.element);

			// Local (100,75) = NDC (0.5, 0.5); its pixels moved to the rotated spot.
			const canvasPoint = rotatePoint({ x: 100, y: 75 }, ROTATION);
			const screen = worldToScreenPoint(canvasPoint);
			pointerDown(rotated.tool, screen.x, screen.y);
			pointerUp(rotated.tool, screen.x, screen.y);

			const request = service.raycastNode.mock.calls[0][0];
			expect(request.ndcX).toBeCloseTo(0.5, 6);
			expect(request.ndcY).toBeCloseTo(0.5, 6);
			expect(rotated.tool.state.selectedNodeId).toBe("node-box");
		});

		it("should commit the same axis-drag amount regardless of element rotation", () => {
			const committedAt = (rotation: number): Vec3 => {
				const harness = createHarness({ rotation });
				service.raycastNode.mockReturnValue("node-box");
				harness.tool.enterEditorForElement(harness.element);
				pointerDown(harness.tool, 400, 300);
				pointerUp(harness.tool, 400, 300);
				return dragAlongAxisXArrow(harness);
			};

			const straight = committedAt(0);
			const rotated = committedAt(ROTATION);

			expect(straight[0]).toBeGreaterThan(0);
			for (let i = 0; i < 3; i++) {
				expect(rotated[i]).toBeCloseTo(straight[i], 6);
			}
		});
	});

	describe("Escape ladder", () => {
		it("should deselect the node, close the editor and leave the tool one by one", () => {
			tool.enterEditorForElement(element);
			service.raycastNode.mockReturnValue("node-box");
			down(400, 300);
			up(400, 300);

			expect(pressEscape()).toBe(true);
			expect(tool.state.selectedNodeId).toBeNull();
			expect(isEditing()).toBe(true);
			expect(context.complete).not.toHaveBeenCalled();

			expect(pressEscape()).toBe(true);
			expect(isEditing()).toBe(false);
			expect(context.complete).not.toHaveBeenCalled();

			expect(pressEscape()).toBe(true);
			expect(context.complete).toHaveBeenCalledOnce();
		});
	});

	describe("pose mode (VRM figures)", () => {
		function createPoseHarness(): Harness {
			const harness = createHarness();
			harness.def.nodes.push(makeFigureNode());
			service.getFigureRig.mockReturnValue(makeTestRig());
			service.raycastNode.mockReturnValue("node-fig");
			harness.tool.enterEditorForElement(harness.element);
			return harness;
		}

		function enterPoseMode(harness: Harness): void {
			harness.tool.onDoubleClick?.(
				ev(400, 300),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
		}

		function lastPoseOverlay(
			harnessContext: MockToolContext,
		): UIOverlay | null {
			const calls = harnessContext.uiSetOverlay.mock.calls.filter(
				([key]) => key === "ext:paplico/scene3d/pose",
			);
			return (calls.at(-1)?.[1] as UIOverlay | null) ?? null;
		}

		function boneHandleScreen(
			harnessContext: MockToolContext,
			bone: string,
		): { x: number; y: number } {
			const overlay = lastPoseOverlay(harnessContext)!;
			const handle = overlay.primitives.find(
				(p) => p.hitId === `bone/${bone}`,
			) as Extract<UIPrimitive, { kind: "circle" }>;
			return worldToScreenPoint({ x: handle.cx, y: handle.cy });
		}

		function dragBoneHandle(
			harness: Harness,
			bone: string,
			dxScreen: number,
			dyScreen: number,
		): void {
			const grab = boneHandleScreen(harness.context, bone);
			pointerDown(harness.tool, grab.x, grab.y);
			pointerMove(harness.tool, grab.x + dxScreen, grab.y + dyScreen);
			pointerUp(harness.tool, grab.x + dxScreen, grab.y + dyScreen);
		}

		function committedPose({ commands: poseCommands }: Harness): {
			bones: Record<string, [number, number, number, number]>;
			hipsPosition?: [number, number, number];
		} {
			const node = committedNodes(poseCommands).find(
				({ id }) => id === "node-fig",
			);
			if (node?.kind !== "figure") throw new Error("expected a figure");
			return node.pose;
		}

		it("should enter pose mode on double-clicking a figure and show bone handles", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			const overlay = lastPoseOverlay(harness.context)!;
			const hitIds = overlay.primitives.map((p) => p.hitId);
			expect(hitIds).toEqual(
				expect.arrayContaining([
					"bone/hips",
					"bone/head",
					"bone/leftHand",
					"bone/leftLowerArm",
				]),
			);
		});

		it("should translate the figure via the hips handle (preview → single commit)", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			dragBoneHandle(harness, "hips", 30, 20);

			expect(harness.context.previewCustomElementSharedData).toHaveBeenCalled();
			expect(
				harness.commands.setCustomElementSharedData,
			).toHaveBeenCalledOnce();
			const pose = committedPose(harness);
			expect(pose.hipsPosition).toBeDefined();
			const magnitude = Math.hypot(...(pose.hipsPosition as number[]));
			expect(magnitude).toBeGreaterThan(0.01);
			// Pure translation: no bone rotations introduced.
			expect(Object.keys(pose.bones)).toEqual([]);
			// Preview cleared after the commit.
			expect(
				harness.context.previewCustomElementSharedData.mock.calls.at(-1),
			).toEqual(["scene-1", null]);
		});

		it("should solve arm IK when dragging the hand handle", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			dragBoneHandle(harness, "leftHand", -40, 40);

			const pose = committedPose(harness);
			// The IK chain rotated the shoulder and/or elbow away from rest.
			expect(
				Object.keys(pose.bones).some(
					(bone) => bone === "leftUpperArm" || bone === "leftLowerArm",
				),
			).toBe(true);
		});

		it("should rotate the parent bone (FK) when dragging the elbow handle", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			dragBoneHandle(harness, "leftLowerArm", 0, 40);

			const pose = committedPose(harness);
			expect(pose.bones.leftUpperArm).toBeDefined();
			expect(pose.bones.leftLowerArm).toBeUndefined();
		});

		it("should apply a preset pose with the number keys", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			const handled = harness.tool.onKeyDown?.(
				new KeyboardEvent("keydown", { code: "Digit4" }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);

			expect(handled).toBe(true);
			const pose = committedPose(harness);
			// Sit preset: bent legs + lowered hips survive sparsification.
			expect(pose.bones.leftUpperLeg).toBeDefined();
			expect(pose.hipsPosition).toEqual([0, -0.4, 0]);
		});

		it("should step pose → object → deselect → selected scene on Escape", () => {
			const harness = createPoseHarness();
			enterPoseMode(harness);

			const esc = () =>
				harness.tool.onKeyDown?.(
					new KeyboardEvent("keydown", { code: "Escape" }),
					testViewport,
					testCanvasWidth,
					testCanvasHeight,
				) ?? false;

			expect(esc()).toBe(true);
			expect(harness.context.getIsolatedEdit() !== null).toBe(true);
			expect(lastPoseOverlay(harness.context)).toBeNull();

			expect(esc()).toBe(true);
			expect(harness.tool.state.selectedNodeId).toBeNull();

			expect(esc()).toBe(true);
			expect(harness.context.getIsolatedEdit() !== null).toBe(false);
			expect(harness.context.getSelectedElementIds()).toEqual([
				harness.element.id,
			]);
		});
	});
});

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

function createHarness(options: { rotation?: number } = {}): Harness {
	const element = makeElement(options.rotation ?? 0);
	const def = makeDef();
	const commands = createCommands(element);
	let selectedIds: string[] = [];
	const context = createMockToolContext({
		getSelectedElementIds: vi.fn(() => selectedIds),
		selectionSelectMultiple: vi.fn((ids) => {
			selectedIds = ids;
		}),
		selectionClear: vi.fn(() => {
			selectedIds = [];
		}),
		getElement: vi.fn(() => element),
		getCustomElementSharedData: vi.fn(() => ({
			id: def.id,
			customType: "paplico/scene3d",
			// The document hands out live proxies, which `structuredClone` rejects.
			data: proxy({ nodes: def.nodes }),
		})),
		transact: vi.fn((run) => run(commands as never)),
		getViewport: vi.fn(() => ({
			viewport: testViewport,
			canvasWidth: testCanvasWidth,
			canvasHeight: testCanvasHeight,
		})),
	});
	return { tool: new Scene3DTool(context), context, commands, element, def };
}

function createCommands(element: Scene3DElement) {
	return {
		addCustomElement: vi.fn(
			(_params: Partial<CustomElement>): CustomElement => element,
		),
		updateCustomElement: vi.fn(
			(_id: string, _updates: Partial<CustomElement>): void => {},
		),
		setCustomElementSharedData: vi.fn(
			(
				_id: string,
				_updates: { data?: { nodes?: unknown }; resourceUids?: string[] },
			): void => {},
		),
		addEmbeddedFile: vi.fn((file: { hash: string }): string => file.hash),
	};
}

/** The updates that a camera change writes to the element. */
type CameraUpdate = { data: { camera: Scene3DCamera } };

function lastPreviewedCamera(context: MockToolContext): Scene3DCamera | null {
	const updates = context.previewCustomElement.mock.lastCall?.[1];
	return updates ? (updates as CameraUpdate).data.camera : null;
}

/** The nodes of the scene after the last write. */
function committedNodes(commands: Harness["commands"]): Scene3DNode[] {
	return commands.setCustomElementSharedData.mock.lastCall?.[1].data
		?.nodes as Scene3DNode[];
}

function makeElement(rotation = 0): Scene3DElement {
	return {
		id: "scene3d-el",
		type: "custom",
		customType: "paplico/scene3d",
		opacity: 1,
		blendMode: "normal",
		transform: { x: 0, y: 0, rotation, scaleX: 1, scaleY: 1 },
		sharedDataId: "scene-1",
		data: {
			camera: {
				projection: "perspective",
				position: [4, 3, 6],
				target: [0, 1, 0],
				fovDeg: 50,
			},
			displayMode: "lineart",
		},
		x: 0,
		y: 0,
		width: 400,
		height: 300,
	};
}

function makeDef(): Scene3DDef {
	return {
		id: "scene-1",
		nodes: [
			{
				id: "node-box",
				kind: "primitive",
				shape: "box",
				transform: {
					position: [0, 0.5, 0],
					rotation: [0, 0, 0, 1],
					scale: [1, 1, 1],
				},
			},
		],
	};
}

function makeFigureNode(): Scene3DNode {
	return {
		id: "node-fig",
		kind: "figure",
		resourceUid: "vrm-1",
		transform: {
			position: [0, 0, 0],
			rotation: [0, 0, 0, 1],
			scale: [1, 1, 1],
		},
		pose: { bones: {} },
	};
}

/** Simplified humanoid rest rig (subset of the VRM normalized bones). */
function makeTestRig(): IKRigData {
	return {
		bones: [
			{ name: "hips", parent: null, restPosition: [0, 1, 0] },
			{ name: "spine", parent: "hips", restPosition: [0, 0.2, 0] },
			{ name: "head", parent: "spine", restPosition: [0, 0.5, 0] },
			{ name: "leftUpperArm", parent: "spine", restPosition: [0.2, 0.35, 0] },
			{
				name: "leftLowerArm",
				parent: "leftUpperArm",
				restPosition: [0.25, 0, 0],
			},
			{ name: "leftHand", parent: "leftLowerArm", restPosition: [0.25, 0, 0] },
			{
				name: "rightUpperArm",
				parent: "spine",
				restPosition: [-0.2, 0.35, 0],
			},
			{
				name: "rightLowerArm",
				parent: "rightUpperArm",
				restPosition: [-0.25, 0, 0],
			},
			{
				name: "rightHand",
				parent: "rightLowerArm",
				restPosition: [-0.25, 0, 0],
			},
			{ name: "leftUpperLeg", parent: "hips", restPosition: [0.1, -0.05, 0] },
			{
				name: "leftLowerLeg",
				parent: "leftUpperLeg",
				restPosition: [0, -0.45, 0],
			},
			{ name: "leftFoot", parent: "leftLowerLeg", restPosition: [0, -0.45, 0] },
			{
				name: "rightUpperLeg",
				parent: "hips",
				restPosition: [-0.1, -0.05, 0],
			},
			{
				name: "rightLowerLeg",
				parent: "rightUpperLeg",
				restPosition: [0, -0.45, 0],
			},
			{
				name: "rightFoot",
				parent: "rightLowerLeg",
				restPosition: [0, -0.45, 0],
			},
		],
	};
}

function pointerDown(
	tool: Scene3DTool,
	x: number,
	y: number,
	overrides = {},
): void {
	tool.onPointerDown(
		ev(x, y, overrides),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function pointerMove(
	tool: Scene3DTool,
	x: number,
	y: number,
	overrides = {},
): void {
	tool.onPointerMove(
		ev(x, y, overrides),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function pointerUp(tool: Scene3DTool, x: number, y: number): void {
	tool.onPointerUp(ev(x, y), testViewport, testCanvasWidth, testCanvasHeight);
}

function lastGizmoOverlay(context: MockToolContext): UIOverlay | null {
	const calls = context.uiSetOverlay.mock.calls.filter(
		([key]) => key === GIZMO_KEY,
	);
	return (calls.at(-1)?.[1] as UIOverlay | null) ?? null;
}

function lastCameraControls(context: MockToolContext): UIOverlay | null {
	const calls = context.uiSetOverlay.mock.calls.filter(
		([key]) => key === CAMERA_CONTROLS_KEY,
	);
	return (calls.at(-1)?.[1] as UIOverlay | null) ?? null;
}

/** Mean canvas-world distance of the rotate-y ring's points from their centroid. */
function ringWorldRadius(overlay: UIOverlay): number {
	const ring = overlay.primitives.find(
		(p): p is Extract<UIPrimitive, { kind: "polyline" }> =>
			p.hitId === "rotate-y",
	)!;
	const cx = ring.points.reduce((sum, p) => sum + p.x, 0) / ring.points.length;
	const cy = ring.points.reduce((sum, p) => sum + p.y, 0) / ring.points.length;
	return (
		ring.points.reduce((sum, p) => sum + Math.hypot(p.x - cx, p.y - cy), 0) /
		ring.points.length
	);
}

function planeHandleOf(overlay: UIOverlay): { cx: number; cy: number } {
	const plane = overlay.primitives.find((p) => p.hitId === "plane") as Extract<
		UIPrimitive,
		{ kind: "rect" }
	>;
	return { cx: plane.cx, cy: plane.cy };
}

/**
 * With the node already selected, grab the X-axis arrow at its shaft midpoint
 * and drag by one arrow-vector along its direction. Returns the committed
 * node position from scene3dCommitNode.
 */
function dragAlongAxisXArrow(harness: Harness): Vec3 {
	const arrow = lastGizmoOverlay(harness.context)!.primitives.find(
		(p) => p.hitId === "axis-x",
	) as Extract<UIPrimitive, { kind: "arrow" }>;

	// Grab the shaft midpoint (clear of the plane handle at the origin).
	const grabWorld = {
		x: (arrow.x1 + arrow.x2) / 2,
		y: (arrow.y1 + arrow.y2) / 2,
	};
	const grabScreen = worldToScreenPoint(grabWorld);
	pointerDown(harness.tool, grabScreen.x, grabScreen.y);

	const dragScreen = worldToScreenPoint({
		x: grabWorld.x + (arrow.x2 - arrow.x1),
		y: grabWorld.y + (arrow.y2 - arrow.y1),
	});
	pointerMove(harness.tool, dragScreen.x, dragScreen.y);
	pointerUp(harness.tool, dragScreen.x, dragScreen.y);

	return committedNodes(harness.commands)[0].transform.position;
}

/** Canvas world (zoom=1, canvas 800×600) → screen coordinates. */
function worldToScreenPoint(point: { x: number; y: number }): {
	x: number;
	y: number;
} {
	return {
		x: testCanvasWidth / 2 + point.x,
		y: testCanvasHeight / 2 - point.y,
	};
}

/** Rotate a canvas point CCW around the origin (element center at (0,0)). */
function rotatePoint(
	point: { x: number; y: number },
	angle: number,
): { x: number; y: number } {
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	return {
		x: point.x * cos - point.y * sin,
		y: point.x * sin + point.y * cos,
	};
}

function sub(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function distance(a: Vec3, b: Vec3): number {
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

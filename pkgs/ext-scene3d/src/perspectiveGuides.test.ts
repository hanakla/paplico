import type { Paplico } from "@paplico/core";
import type { IsolatedEdit } from "@paplico/core/custom-element";
import { proxy } from "valtio/vanilla";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectScene3DPerspectiveGuides } from "./perspectiveGuides";
import { SCENE3D_TYPE, type Scene3DElement } from "./schema";

describe("connectScene3DPerspectiveGuides", () => {
	let host: ReturnType<typeof createHost>;
	let disconnect: () => void;

	beforeEach(() => {
		host = createHost();
		disconnect = connectScene3DPerspectiveGuides(host as unknown as Paplico);
	});

	/** The element whose guides are shown, or null. */
	const getShownElementId = () =>
		host.setPerspectiveGuides.mock.lastCall?.[0]?.elementId ?? null;

	it("should show the guides of a selected scene and hide them with the selection", () => {
		host.uiState.selectedElementIds = ["scene"];
		expect(getShownElementId()).toBe("scene");

		host.uiState.selectedElementIds = [];
		expect(getShownElementId()).toBeNull();
	});

	it("should keep the guides when another tool ends the edit", () => {
		host.uiState.isolatedEdit = { elementId: "scene" };
		host.tools.state.currentTool = "pen";
		host.uiState.isolatedEdit = null;

		expect(getShownElementId()).toBe("scene");
	});

	it("should hide the guides when the edit ends within the 3D tool", () => {
		host.uiState.isolatedEdit = { elementId: "scene" };
		host.uiState.isolatedEdit = null;

		expect(getShownElementId()).toBeNull();
	});

	it("should hide the guides when the scene is deleted", async () => {
		host.uiState.selectedElementIds = ["scene"];
		host.uiState.document.objects = {};
		await Promise.resolve();

		expect(getShownElementId()).toBeNull();
	});

	it("should stop following once disconnected", () => {
		disconnect();
		host.uiState.selectedElementIds = ["scene"];

		expect(host.setPerspectiveGuides).not.toHaveBeenCalled();
	});
});

function createHost() {
	const scene: Scene3DElement = {
		id: "scene",
		type: "custom",
		customType: SCENE3D_TYPE,
		sharedDataId: "shared",
		data: {
			camera: {
				projection: "perspective",
				position: [3, 3, 3],
				target: [0, 0, 0],
				fovDeg: 45,
			},
			displayMode: "flat",
		},
		x: 0,
		y: 0,
		width: 200,
		height: 100,
		opacity: 1,
		blendMode: "normal",
		transform: {
			x: 0,
			y: 0,
			rotation: 0,
			scaleX: 1,
			scaleY: 1,
			skewX: 0,
			skewY: 0,
		},
	};
	return {
		uiState: proxy({
			document: { objects: { scene } as Record<string, Scene3DElement> },
			selectedElementIds: [] as string[],
			isolatedEdit: null as IsolatedEdit | null,
		}),
		tools: { state: { currentTool: SCENE3D_TYPE as string } },
		spatialIndex: { getAncestorTransform: () => null },
		setPerspectiveGuides:
			vi.fn<(guides: { elementId: string } | null) => void>(),
	};
}

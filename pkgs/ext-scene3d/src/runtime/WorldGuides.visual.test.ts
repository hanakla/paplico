import { describe, expect, it } from "vitest";
import {
	captureTextureToBuffer,
	ensureWebGPUGlobals,
	expectPngBufferMatch,
} from "../../../core/src/testUtils/visualRegression";
import { Scene3DService } from "../Scene3DService";
import type { Scene3DCamera } from "../schema";
import type { Scene3DRenderRequest } from "../types";

const WIDTH = 640;
const HEIGHT = 480;

describe("WorldGuides", () => {
	it.each([
		["flat", "perspective"],
		["flat", "orthographic"],
	] as const)("should draw fading axes and a floor grid behind the objects of a %s view with a %s camera", async (displayMode, projection) => {
		const { draw } = await createView();

		const picture = await draw({
			displayMode,
			camera: { ...CAMERA, projection },
			showsWorldGuides: true,
		});

		expectPngBufferMatch(
			picture,
			`scene3d-world-guides-${displayMode}-${projection}`,
			{ threshold: 0.1, maxDiffPercentage: 0.1 },
		);
	});

	it("should leave nothing in the pictures drawn without them", async () => {
		const { draw } = await createView();
		const before = await draw({ showsWorldGuides: false });
		await draw({ showsWorldGuides: true });

		expect((await draw({ showsWorldGuides: false })).equals(before)).toBe(true);
	});
});

const CAMERA: Scene3DCamera = {
	projection: "perspective",
	position: [4, 3, 6],
	target: [0, 1, 0],
	fovDeg: 50,
	orthoHeight: 6,
};

async function createView() {
	const gpu = await ensureWebGPUGlobals();
	const device = await (await gpu.requestAdapter())!.requestDevice();
	const service = new Scene3DService();
	return {
		async draw(request: Partial<Scene3DRenderRequest>): Promise<Buffer> {
			const texture = await service.renderScene({
				device,
				sceneId: "scene",
				nodes: [
					{
						id: "box",
						kind: "primitive",
						shape: "box",
						transform: {
							position: [1.5, 0.5, 0],
							rotation: [0, 0, 0, 1],
							scale: [1, 1, 1],
						},
					},
				],
				camera: CAMERA,
				displayMode: "flat",
				width: WIDTH,
				height: HEIGHT,
				rasterScale: 1,
				showsWorldGuides: false,
				...request,
			});
			return captureTextureToBuffer(device, texture, WIDTH, HEIGHT);
		},
	};
}

import { describe, expect, it } from "vitest";
import {
	captureTextureToBuffer,
	ensureWebGPUGlobals,
	expectPngBufferMatch,
} from "../../../core/src/testUtils/visualRegression";
import { Scene3DService } from "../Scene3DService";
import type { Scene3DCamera, Scene3DNode } from "../schema";

describe("LineartPipeline", () => {
	it("should draw round, folded and overlapping objects with even lines", async () => {
		const { draw } = await createLineartView();

		expectPngBufferMatch(await draw(640, 1), "scene3d-lineart-primitives", {
			threshold: 0.1,
			maxDiffPercentage: 0.1,
		});
	});

	it("should draw the first picture of a size like the next one", async () => {
		const { draw } = await createLineartView();
		await draw(320, 1);

		const first = await draw(640, 2);

		expect(first.equals(await draw(640, 2))).toBe(true);
	});
});

const CAMERA: Scene3DCamera = {
	projection: "perspective",
	position: [1.8, 1.6, 4],
	target: [0.2, 0.6, 0],
	fovDeg: 45,
};

const NODES: Scene3DNode[] = [
	primitive("tilted-box", "box", [-1, 1.4, 0], [0.2, 0.1, 0.1, 0.97]),
	primitive("cylinder", "cylinder", [0.6, 0.5, 0.4]),
	primitive("sphere", "sphere", [1.3, 0.5, -0.8]),
	primitive("cone", "cone", [-0.4, 0.5, 0.7]),
	primitive("box", "box", [0, 0.5, -1.2]),
];

function primitive(
	id: string,
	shape: "box" | "cylinder" | "sphere" | "cone",
	position: [number, number, number],
	rotation: [number, number, number, number] = [0, 0, 0, 1],
): Scene3DNode {
	return {
		id,
		kind: "primitive",
		shape,
		transform: { position, rotation, scale: [1, 1, 1] },
	};
}

async function createLineartView() {
	const gpu = await ensureWebGPUGlobals();
	const device = await (await gpu.requestAdapter())!.requestDevice();
	const service = new Scene3DService();
	return {
		/** Draws the scene into a 4:3 picture. */
		async draw(width: number, rasterScale: number): Promise<Buffer> {
			const height = (width * 3) / 4;
			const texture = await service.renderScene({
				device,
				sceneId: "scene",
				nodes: NODES,
				camera: CAMERA,
				displayMode: "lineart",
				width,
				height,
				rasterScale,
				showsWorldGuides: false,
			});
			return captureTextureToBuffer(device, texture, width, height);
		},
	};
}

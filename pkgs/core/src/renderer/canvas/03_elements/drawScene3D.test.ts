import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type { ElementTransform, Scene3DElement } from "../../../schema";
import type { Scene3DTextureCache } from "../01_caches/Scene3DTextureCache";
import { blitQuad, blitTexture } from "../02_primitives/blit";
import { drawScene3D, drawScene3DEditorView } from "./drawScene3D";

// The test setup loads the renderer before the mocks below exist.
vi.hoisted(() => vi.resetModules());
vi.mock("../02_primitives/blit", () => ({
	blitTexture: vi.fn(),
	blitQuad: vi.fn(),
}));

const SCENES = { scene: { id: "scene", nodes: [] } };
const unused = {} as never;

describe("drawScene3D", () => {
	beforeEach(() => {
		vi.mocked(blitTexture).mockClear();
		vi.mocked(blitQuad).mockClear();
	});

	it("should draw the picture in the element's rect", () => {
		expect(draw(createIdentityTransform())).toBe(true);
		expect(vi.mocked(blitTexture).mock.calls[0][5]).toMatchObject({
			minX: -20,
			minY: -15,
			maxX: 20,
			maxY: 15,
		});
	});

	it("should turn the corners of the rect with the element", () => {
		draw({ ...createIdentityTransform(), rotation: Math.PI / 2 });
		const [topLeft, topRight] = vi.mocked(blitQuad).mock.calls[0][5];
		expect(topLeft.x).toBeCloseTo(-15);
		expect(topLeft.y).toBeCloseTo(-20);
		expect(topRight.x).toBeCloseTo(-15);
		expect(topRight.y).toBeCloseTo(20);
	});
});

describe("drawScene3DEditorView", () => {
	it("should ask for the part of the camera's view that covers the canvas", () => {
		const requestTexture = vi.fn<Scene3DTextureCache["requestTexture"]>(
			() => true,
		);
		const element = createElement(createIdentityTransform());
		drawScene3DEditorView(
			unused,
			unused,
			unused,
			{
				requestTexture,
				get: () => undefined,
			} as unknown as Scene3DTextureCache,
			createTransforms(element.transform),
			SCENES,
			{},
			unused,
			element,
			element.camera,
			[
				{ x: -40, y: 15 },
				{ x: 40, y: 15 },
				{ x: 40, y: -45 },
				{ x: -40, y: -45 },
			],
			2,
		);
		const view = requestTexture.mock.calls[0][2];
		expect(view.window).toEqual({
			minX: -2,
			maxX: 2,
			minY: -3,
			maxY: 1,
			aspect: 40 / 30,
		});
		expect(view).toMatchObject({ width: 160, height: 120, rasterScale: 2 });
	});
});

function draw(transform: ElementTransform): boolean {
	return drawScene3D(
		unused,
		unused,
		unused,
		null,
		{
			requestTexture: () => true,
			get: () => ({ texture: {}, key: "", quad: null }),
		} as unknown as Scene3DTextureCache,
		createTransforms(transform),
		SCENES,
		72,
		{},
		unused,
		createElement(transform),
	);
}

function createTransforms(
	transform: ElementTransform,
): Parameters<typeof drawScene3D>[5] {
	return {
		getComposedTransform: () => transform,
	} as unknown as Parameters<typeof drawScene3D>[5];
}

function createElement(transform: ElementTransform): Scene3DElement {
	return {
		type: "scene3d",
		id: "element",
		opacity: 1,
		blendMode: "normal",
		transform,
		sceneId: "scene",
		camera: {
			projection: "perspective",
			position: [4, 3, 6],
			target: [0, 1, 0],
			fovDeg: 50,
		},
		x: 0,
		y: 0,
		width: 40,
		height: 30,
		displayMode: "lineart",
	};
}

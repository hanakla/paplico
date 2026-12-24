import { beforeAll, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type {
	Scene3DPixels,
	Scene3DRenderRequest,
	Scene3DServiceApi,
} from "../../../scene3d/types";
import type { Scene3DDef, Scene3DElement } from "../../../schema";
import {
	buildScene3DElementView,
	computeScene3DTextureSize,
	Scene3DTextureCache,
} from "./Scene3DTextureCache";

const DEF: Scene3DDef = { id: "scene", nodes: [] };

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUTextureUsage ??= {
		COPY_SRC: 1,
		COPY_DST: 2,
		TEXTURE_BINDING: 4,
		STORAGE_BINDING: 8,
		RENDER_ATTACHMENT: 16,
	};
});

describe("Scene3DTextureCache", () => {
	it("should render a view once and serve it until the scene changes", async () => {
		const { cache, renderScene, request } = createHarness();
		expect(request()).toBe(true);
		expect(request()).toBe(true);
		await flushAsync();
		expect(renderScene).toHaveBeenCalledTimes(1);
		expect(request()).toBe(false);

		const first = cache.get("element")?.texture;
		const moved = createElement({
			camera: { ...createElement().camera, fovDeg: 20 },
		});
		expect(request(moved)).toBe(true);
		expect(cache.get("element")?.texture).toBe(first);
		await flushAsync();
		expect(cache.get("element")?.texture).not.toBe(first);
		expect(first?.destroy).not.toHaveBeenCalled();
		cache.flushDeferredDestroys();
		expect(first?.destroy).toHaveBeenCalledTimes(1);
	});

	it("should keep the newer picture when an older render lands last", async () => {
		const { cache, renderScene, request } = createHarness();
		const landings: Array<() => void> = [];
		renderScene.mockImplementation(
			({ width, height }) =>
				new Promise((resolve) => {
					landings.push(() =>
						resolve({ width, height, data: new Uint8Array(0) }),
					);
				}),
		);
		request(createElement({ width: 10 }));
		request(createElement({ width: 20 }));
		await flushAsync();
		landings[1]();
		await flushAsync();
		const newer = cache.get("element")?.key;
		landings[0]();
		await flushAsync();
		expect(cache.get("element")?.key).toBe(newer);
	});

	it("should not report a render that keeps failing as pending", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { renderScene, request } = createHarness();
		renderScene.mockRejectedValue(new Error("lost"));
		expect(request()).toBe(true);
		await flushAsync();
		expect(request()).toBe(false);
		await flushAsync();
		expect(renderScene).toHaveBeenCalledTimes(2);
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("should stay pending until the models of a scene have arrived", async () => {
		const { cache, renderScene, request, startModelLoad } = createHarness();
		request();
		const finishModelLoad = startModelLoad();
		await flushAsync();
		const withoutModel = cache.get("element")?.texture;
		expect(request()).toBe(true);
		expect(cache.pendingLoads).toHaveLength(1);

		finishModelLoad();
		expect(request()).toBe(true);
		await flushAsync();
		expect(request()).toBe(false);
		expect(renderScene).toHaveBeenCalledTimes(2);
		expect(cache.get("element")?.texture).not.toBe(withoutModel);
	});

	it("should drop a picture that lands after its view was released", async () => {
		const { cache, request } = createHarness();
		request();
		cache.release("element");
		await flushAsync();
		expect(cache.get("element")).toBeUndefined();
	});

	it("should load only the scenes that are flagged for export", async () => {
		const { cache, renderScene } = createHarness();
		await cache.loadExportTextures({
			objects: {
				draft: createElement({ id: "draft" }),
				shown: createElement({ id: "shown", includeInExport: true }),
			},
			scenes3d: { scene: DEF },
			resources: {},
		});
		expect(renderScene).toHaveBeenCalledTimes(1);
		expect(cache.get("shown")).toBeDefined();
		expect(cache.get("draft")).toBeUndefined();
	});
});

describe("computeScene3DTextureSize", () => {
	it("should shrink both sides evenly when one is too long", () => {
		expect(computeScene3DTextureSize(4_096, 1_024, 1)).toEqual({
			width: 2_048,
			height: 512,
		});
	});
});

function createHarness() {
	const renderScene = vi.fn(
		async ({
			width,
			height,
		}: Scene3DRenderRequest): Promise<Scene3DPixels> => ({
			width,
			height,
			data: new Uint8Array(width * height * 4),
		}),
	);
	let assetsEpoch = 0;
	let pendingLoads: readonly Promise<void>[] = [];
	const cache = new Scene3DTextureCache({
		createTexture: vi.fn(() => ({ destroy: vi.fn() })),
		queue: { writeTexture: vi.fn() },
	} as unknown as GPUDevice);
	cache.setService({
		renderScene,
		getContextEpoch: () => 0,
		getAssetsEpoch: () => assetsEpoch,
		listPendingLoads: () => pendingLoads,
	} as unknown as Scene3DServiceApi);
	return {
		cache,
		renderScene,
		startModelLoad: () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			pendingLoads = [promise];
			return () => {
				pendingLoads = [];
				assetsEpoch++;
				resolve();
			};
		},
		request: (element = createElement()) =>
			cache.requestTexture(
				DEF,
				element,
				buildScene3DElementView(element, 72),
				{},
			),
	};
}

function createElement(
	overrides: Partial<Scene3DElement> = {},
): Scene3DElement {
	return {
		type: "scene3d",
		id: "element",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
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
		...overrides,
	};
}

async function flushAsync(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

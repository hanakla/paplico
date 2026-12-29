import type { CustomElement } from "@paplico/core/custom-element";
import { createIdentityTransform } from "@paplico/core/testUtils";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Scene3DPictures } from "./Scene3DPictures";
import type { Scene3DPictureData } from "./scene3dData";
import { SCENE3D_TYPE } from "./schema";
import type { Scene3DRenderRequest, Scene3DServiceApi } from "./types";

type Context = Parameters<Scene3DPictures["resolve"]>[0];

describe("Scene3DPictures", () => {
	it("should render a view once and show it until the new one has landed", async () => {
		const { pictures, renderScene, onLanded } = createHarness();
		expect(pictures.resolve(createContext())).toBeNull();
		expect(pictures.resolve(createContext())).toBeNull();
		await flushAsync();
		expect(renderScene).toHaveBeenCalledTimes(1);
		expect(onLanded).toHaveBeenCalledTimes(1);
		const first = pictures.resolve(createContext());
		expect(first).toMatchObject({ width: 40, height: 30 });

		const moved = createContext({ data: { displayMode: "flat" } });
		expect(pictures.resolve(moved)?.source).toBe(first?.source);
		await flushAsync();
		const second = pictures.resolve(moved);
		expect(second?.source).not.toBe(first?.source);
		expect(second?.revision).not.toBe(first?.revision);
	});

	it("should keep the pictures of a canvas and an export that differ in density", async () => {
		const { pictures, renderScene } = createHarness();
		const canvas = createContext();
		const exported = createContext({ rasterScale: 2 });
		pictures.resolve(canvas);
		await pictures.prepareForExport(exported);
		expect(pictures.resolve(exported)?.width).toBe(80);
		expect(pictures.resolve(canvas)?.width).toBe(40);
		await flushAsync();
		expect(renderScene).toHaveBeenCalledTimes(2);
	});

	it("should leave an element with the picture shown last after a while", async () => {
		vi.useFakeTimers();
		onTestFinished(() => void vi.useRealTimers());
		const { pictures, textures } = createHarness();
		const canvas = createContext();
		await pictures.prepareForExport(canvas);
		await pictures.prepareForExport(createContext({ rasterScale: 2 }));
		const shown = pictures.resolve(canvas);

		vi.advanceTimersByTime(10_000);

		expect(textures[1].destroy).toHaveBeenCalledOnce();
		expect(textures[0].destroy).not.toHaveBeenCalled();
		expect(pictures.resolve(canvas)?.source).toBe(shown?.source);
	});

	it("should drop an editor view that lands after a newer one", async () => {
		const { pictures, renderScene, onLanded } = createHarness();
		const landings: (() => void)[] = [];
		renderScene.mockImplementation(
			(request) =>
				new Promise((resolve) => {
					landings.push(() => resolve(createTexture(request)));
				}),
		);
		const view = (width: number) =>
			createContext({
				data: {
					view: {
						window: { minX: -1, minY: -1, maxX: 1, maxY: 1, aspect: 1 },
						rect: { x: 0, y: 0, width, height: 10 },
					},
				},
			});
		pictures.resolve(view(10));
		pictures.resolve(view(20));
		await flushAsync();
		landings[1]();
		await flushAsync();
		landings[0]();
		await flushAsync();
		expect(onLanded).toHaveBeenCalledTimes(1);
		expect(pictures.resolve(view(20))?.width).toBe(20);
	});

	it("should log a render that keeps failing once and not hold up an export", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { pictures, renderScene } = createHarness();
		renderScene.mockRejectedValue(new Error("lost"));
		await pictures.prepareForExport(createContext());
		await pictures.prepareForExport(createContext());
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("should export a scene with the models that were still loading", async () => {
		const { pictures, renderScene, startModelLoad } = createHarness();
		const finishModelLoad = startModelLoad();
		let isReady = false;
		const ready = pictures.prepareForExport(createContext()).then(() => {
			isReady = true;
		});
		await flushAsync();
		expect(isReady).toBe(false);
		finishModelLoad();
		await ready;
		expect(renderScene).toHaveBeenCalledTimes(2);
	});

	it("should free the pictures of an element, also one that lands later", async () => {
		const { pictures, onLanded, textures } = createHarness();
		pictures.resolve(createContext());
		await flushAsync();
		pictures.resolve(createContext({ rasterScale: 2 }));
		pictures.release("element");
		await flushAsync();
		expect(onLanded).toHaveBeenCalledTimes(1);
		expect(textures).toHaveLength(2);
		for (const { destroy } of textures) expect(destroy).toHaveBeenCalledOnce();
	});

	it("should shrink both sides evenly when one is too long", async () => {
		const { pictures } = createHarness();
		const wide = createContext({ element: { width: 4_096, height: 1_024 } });
		await pictures.prepareForExport(wide);
		expect(pictures.resolve(wide)).toMatchObject({ width: 2_048, height: 512 });
	});

	it("should show nothing while the shared scene is missing", () => {
		const { pictures, renderScene } = createHarness();
		expect(
			pictures.resolve({ ...createContext(), sharedData: null }),
		).toBeNull();
		expect(renderScene).not.toHaveBeenCalled();
	});
});

const DEVICE = {} as GPUDevice;

function createHarness() {
	const textures: GPUTexture[] = [];
	const renderScene = vi.fn(
		async (request: Scene3DRenderRequest): Promise<GPUTexture> => {
			const texture = createTexture(request);
			textures.push(texture);
			return texture;
		},
	);
	let assetsEpoch = 0;
	let pendingLoads: readonly Promise<void>[] = [];
	const service = {
		renderScene,
		getContextEpoch: () => 0,
		getAssetsEpoch: () => assetsEpoch,
		listPendingLoads: () => pendingLoads,
	} as unknown as Scene3DServiceApi;
	const onLanded = vi.fn();
	return {
		pictures: new Scene3DPictures(onLanded, () => service),
		renderScene,
		onLanded,
		textures,
		startModelLoad: () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			pendingLoads = [promise];
			return () => {
				pendingLoads = [];
				assetsEpoch++;
				resolve();
			};
		},
	};
}

function createTexture({ width, height }: Scene3DRenderRequest): GPUTexture {
	return { width, height, destroy: vi.fn() } as unknown as GPUTexture;
}

function createContext({
	data: dataOverrides,
	element: elementOverrides,
	rasterScale = 1,
}: {
	data?: Partial<Scene3DPictureData>;
	element?: Partial<CustomElement>;
	rasterScale?: number;
} = {}): Context {
	const data: Scene3DPictureData = {
		camera: {
			projection: "perspective",
			position: [4, 3, 6],
			target: [0, 1, 0],
			fovDeg: 50,
		},
		displayMode: "lineart",
		...dataOverrides,
	};
	return {
		element: {
			type: "custom",
			customType: SCENE3D_TYPE,
			sharedDataId: "scene",
			id: "element",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			x: 0,
			y: 0,
			width: 40,
			height: 30,
			data: { ...data },
			...elementOverrides,
		},
		data,
		rasterScale,
		resources: {},
		sharedData: { id: "scene", customType: SCENE3D_TYPE, data: { nodes: [] } },
		device: DEVICE,
	};
}

async function flushAsync(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

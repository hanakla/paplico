import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCustomElement } from "../../../document/factory";
import type {
	CustomElement,
	EmbeddedFile,
	ExternalProvidedFile,
} from "../../../schema";
import type { CustomElementPictures } from "../../CustomElementInstance";
import type {
	ExternalPixelSource,
	ExternalSourceProvider,
	ResolvedExternalSource,
} from "../../ExternalSourceProvider";
import { findImageSource, ImageTextureStore } from "./ImageTextureStore";

describe("ImageTextureStore", () => {
	describe("ensure", () => {
		beforeEach(() => {
			vi.stubGlobal("createImageBitmap", fakeCreateImageBitmap);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("should upload an image larger than the texture limit at a size that fits it", async () => {
			const device = createDevice(8192);
			const store = new ImageTextureStore(device, () => {});

			await store.forCanvas("canvas-1").ensure(makeFile(5375, 8950));

			const { size } = device.createTexture.mock.calls[0][0];
			expect(size).toEqual({ width: 4919, height: 8192 });
		});

		it("should upload an image within the texture limit at its own size", async () => {
			const device = createDevice(8192);
			const store = new ImageTextureStore(device, () => {});

			await store.forCanvas("canvas-1").ensure(makeFile(1200, 800));

			const { size } = device.createTexture.mock.calls[0][0];
			expect(size).toEqual({ width: 1200, height: 800 });
		});

		it("should not start a load until a view change has passed", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			try {
				const device = createDevice(8192);
				const store = new ImageTextureStore(device, () => {});

				store.holdLoads();
				const texture = store.forCanvas("canvas-1").ensure(makeFile(10, 10));
				await flushPromises();
				expect(device.createTexture).not.toHaveBeenCalled();

				const now = performance.now();
				vi.spyOn(performance, "now").mockReturnValue(now + 1000);
				vi.advanceTimersByTime(1000);
				await texture;
				expect(device.createTexture).toHaveBeenCalledOnce();
			} finally {
				vi.restoreAllMocks();
				vi.useRealTimers();
			}
		});
	});

	describe("get", () => {
		beforeEach(() => {
			vi.stubGlobal("createImageBitmap", fakeCreateImageBitmap);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("should load only a preview for an image drawn small", async () => {
			const device = createDevice(8192);
			const store = new ImageTextureStore(device, () => {});
			const canvas = store.forCanvas("canvas-1", () => 1);
			const file = makeFile(4000, 2000);

			expect(canvas.get(file, span(300))).toBeNull();
			await flushPromises();

			expect(device.createTexture.mock.calls).toHaveLength(1);
			expect(device.createTexture.mock.calls[0][0].size).toEqual({
				width: 512,
				height: 256,
			});
			expect(canvas.get(file, span(300))).not.toBeNull();
			expect(canvas.stateOf(file)).toBe("preview");
		});

		it("should draw the preview while the whole image loads for a larger draw", async () => {
			const device = createDevice(8192);
			const onLoaded = vi.fn();
			const store = new ImageTextureStore(device, onLoaded);
			const canvas = store.forCanvas("canvas-1", () => 1);
			const file = makeFile(4000, 2000);
			canvas.get(file, span(300));
			await flushPromises();
			const preview = canvas.get(file, span(300));

			expect(canvas.get(file, span(3000))).toBe(preview);
			await flushPromises();

			expect(canvas.stateOf(file)).toBe("whole");
			expect(canvas.get(file, span(3000))).not.toBe(preview);
			expect(device.createTexture.mock.calls[1][0].size).toEqual({
				width: 4000,
				height: 2000,
			});
		});

		it("should notify once for images drawn without their texture that finish close together", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			try {
				const onLoaded = vi.fn();
				const store = new ImageTextureStore(createDevice(8192), onLoaded);
				const canvas = store.forCanvas("canvas-1");

				canvas.get(makeFile(10, 10));
				canvas.get(makeFile(20, 20));
				canvas.get(makeFile(30, 30));
				await flushPromises();

				expect(onLoaded).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
			}
		});

		it("should keep an image no larger than a preview as the whole image", async () => {
			const store = new ImageTextureStore(createDevice(8192), () => {});
			const canvas = store.forCanvas("canvas-1", () => 1);
			const file = makeFile(200, 100);

			canvas.get(file, span(50));
			await flushPromises();

			expect(canvas.stateOf(file)).toBe("whole");
		});
	});

	describe("request", () => {
		beforeEach(() => {
			vi.stubGlobal("createImageBitmap", fakeCreateImageBitmap);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("should have the texture a later draw needs at hand without asking for a redraw", async () => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			try {
				const onLoaded = vi.fn();
				const store = new ImageTextureStore(createDevice(8192), onLoaded);
				const canvas = store.forCanvas("canvas-1", () => 1);
				const file = makeFile(4000, 2000);

				store.holdLoads();
				canvas.request(file, span(3000));
				expect(store.hasLoadsToAwait).toBe(true);

				const now = performance.now();
				vi.spyOn(performance, "now").mockReturnValue(now + 200);
				vi.advanceTimersByTime(200);
				await flushPromises();

				expect(onLoaded).not.toHaveBeenCalled();
				expect(store.hasLoadsToAwait).toBe(false);
				expect(canvas.stateOf(file)).toBe("whole");
			} finally {
				vi.restoreAllMocks();
				vi.useRealTimers();
			}
		});

		it("should report a load in flight until the canvases hear that it landed", async () => {
			const onLoaded = vi.fn();
			const store = new ImageTextureStore(createDevice(8192), onLoaded);
			const canvas = store.forCanvas("canvas-1", () => 1);
			const file = makeFile(4000, 2000);
			try {
				expect(store.hasLoadsInFlight).toBe(false);

				canvas.get(file, span(3000));
				expect(store.hasLoadsInFlight).toBe(true);

				await flushPromises();
				expect(onLoaded).toHaveBeenCalled();
				expect(store.hasLoadsInFlight).toBe(false);
			} finally {
				store.destroy();
			}
		});

		it("should report a prefetch in flight once a canvas draws without its image", async () => {
			const onLoaded = vi.fn();
			const store = new ImageTextureStore(createDevice(8192), onLoaded);
			const canvas = store.forCanvas("canvas-1", () => 1);
			const file = makeFile(4000, 2000);
			try {
				store.prefetchPreviews([file], "canvas-1");
				expect(store.hasLoadsInFlight).toBe(false);

				canvas.get(file, span(300));
				expect(store.hasLoadsInFlight).toBe(true);

				await flushPromises();
				expect(onLoaded).toHaveBeenCalled();
				expect(store.hasLoadsInFlight).toBe(false);
			} finally {
				store.destroy();
			}
		});

		it("should stop waiting for loads that outlast the wait", () => {
			const store = new ImageTextureStore(createDevice(8192), () => {});
			const file = makeFile(4000, 2000);
			try {
				store.holdLoads();
				store.forCanvas("canvas-1", () => 1).request(file, span(3000));

				const now = performance.now();
				vi.spyOn(performance, "now").mockReturnValue(now + 1000);

				expect(store.hasLoadsToAwait).toBe(false);
			} finally {
				vi.restoreAllMocks();
				store.destroy();
			}
		});
	});

	describe("beginFrame", () => {
		let now = 0;

		beforeEach(() => {
			vi.stubGlobal("createImageBitmap", fakeCreateImageBitmap);
			now = 1_000;
			vi.spyOn(performance, "now").mockImplementation(() => now);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		});

		/** Two loaded images in a store whose budget holds one of them. */
		async function loadTwoPastBudget() {
			const store = new ImageTextureStore(
				createDevice(8192),
				() => {},
				100 * 100 * 4,
			);
			const canvas = store.forCanvas("canvas-1");
			const first = makeFile(100, 100, "first");
			const second = makeFile(100, 100, "second");
			await canvas.ensure(first);
			await canvas.ensure(second);
			return { store, canvas, first, second };
		}

		it("should free the image used longest ago once the textures pass the budget", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			now += 10_000;
			store.beginFrame();
			canvas.get(second);
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("none");
			expect(canvas.stateOf(second)).toBe("whole");
		});

		it("should keep every image the latest frame drew, even past the budget", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			store.beginFrame();
			canvas.get(first);
			canvas.get(second);
			now += 10_000;
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
			expect(canvas.stateOf(second)).toBe("whole");
		});

		it("should keep an image that was loaded a moment ago", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			store.beginFrame();
			canvas.get(second);
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
		});

		it("should keep an image whose state the latest frame asked for", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			now += 10_000;
			store.beginFrame();
			canvas.get(second);
			canvas.stateOf(first);
			now += 10_000;
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
		});

		it("should keep what the latest frame drew through an export of other images", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			store.beginFrame();
			canvas.get(first);
			now += 10_000;
			store.beginFrame();
			store.beginExport();
			await canvas.ensure(second);
			store.endExport();
			now += 10_000;
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
		});

		it("should free nothing while an export is in progress", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			store.beginExport();
			now += 10_000;
			store.beginFrame();
			canvas.get(second);
			now += 10_000;
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
		});

		it("should keep what the frame before drew through a frame that draws part of the view", async () => {
			const { store, canvas, first, second } = await loadTwoPastBudget();

			store.beginFrame();
			canvas.get(first);
			canvas.get(second);
			now += 10_000;
			store.beginFrame();
			canvas.continueLastFrame();
			canvas.get(second);
			now += 10_000;
			store.beginFrame();

			expect(canvas.stateOf(first)).toBe("whole");
		});
	});

	describe("prefetchPreviews", () => {
		beforeEach(() => {
			vi.stubGlobal("createImageBitmap", fakeCreateImageBitmap);
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("should have the preview at hand without asking any canvas to redraw", async () => {
			const onLoaded = vi.fn();
			const store = new ImageTextureStore(createDevice(8192), onLoaded);
			const file = makeFile(4000, 2000);

			store.prefetchPreviews([file], "canvas-1");
			await flushPromises();

			expect(onLoaded).not.toHaveBeenCalled();
			expect(
				store.forCanvas("canvas-1", () => 1).get(file, span(300)),
			).not.toBeNull();
		});

		it("should stop loading previews once the textures reach the budget", async () => {
			const device = createDevice(8192);
			const store = new ImageTextureStore(device, () => {}, 512 * 256 * 4);

			store.prefetchPreviews(
				[makeFile(4000, 2000, "first"), makeFile(4000, 2000, "second")],
				"canvas-1",
			);
			await flushPromises();

			expect(device.createTexture).toHaveBeenCalledOnce();
		});

		it("should keep one texture of an image no larger than a preview that two loads bring", async () => {
			const device = createDevice(8192);
			const store = new ImageTextureStore(device, () => {});
			const file = makeFile(200, 100);

			store.prefetchPreviews([file], "canvas-1");
			await store.forCanvas("canvas-1").ensure(file);
			await flushPromises();

			const textures = device.createTexture.mock.results.map(
				(result) => result.value as { destroy: ReturnType<typeof vi.fn> },
			);
			expect(textures).toHaveLength(2);
			expect(
				textures.filter((t) => t.destroy.mock.calls.length > 0),
			).toHaveLength(1);
		});
	});

	describe("custom elements", () => {
		const createChart = (value: number) =>
			createCustomElement({
				customType: "example/chart",
				x: 0,
				y: 0,
				width: 100,
				height: 50,
				data: { value },
			});
		const document = { resources: {}, rasterizationDpi: 144 };

		function createCustomStore() {
			const device = createDevice(8192);
			const resolve = vi.fn<CustomElementPictures["resolve"]>(
				({ element, rasterScale }) => ({
					key: element.id,
					revision: String(element.data.value),
					width: element.width * rasterScale,
					height: element.height * rasterScale,
					source: {} as ExternalPixelSource,
				}),
			);
			const prepareForExport = vi.fn(async () => {});
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				undefined,
				{ resolve, prepareForExport },
			);
			const canvas = store.forCanvas("canvas-1");
			const draw = (element: CustomElement) => {
				const source = findImageSource(element, document);
				if (!source) throw new Error("a custom element should have a source");
				return canvas.get(source, undefined, element.id);
			};
			return { device, store, canvas, draw, resolve, prepareForExport };
		}

		it("should upload a picture again only when its revision changes", () => {
			const { device, store, draw } = createCustomStore();
			const chart = createChart(1);
			const copyExternalImageToTexture = vi.mocked(
				device.queue.copyExternalImageToTexture,
			);

			draw(chart);
			store.beginFrame();
			draw(chart);
			expect(copyExternalImageToTexture).toHaveBeenCalledTimes(1);
			expect(copyExternalImageToTexture.mock.calls[0][2]).toEqual({
				width: 200,
				height: 100,
			});

			store.beginFrame();
			draw({ ...chart, data: { value: 2 } });
			expect(copyExternalImageToTexture).toHaveBeenCalledTimes(2);
		});

		it("should ask once per frame for one state of an element, and again for a preview of it", () => {
			const { draw, resolve } = createCustomStore();
			const chart = createChart(1);

			draw(chart);
			draw(chart);
			expect(resolve).toHaveBeenCalledTimes(1);

			draw({ ...chart, data: { value: 2 } });
			expect(resolve).toHaveBeenCalledTimes(2);
		});

		it("should wait for the picture before an export", async () => {
			const { canvas, prepareForExport, resolve } = createCustomStore();
			const chart = createChart(1);

			await canvas.ensure(findImageSource(chart, document)!, chart.id);

			expect(prepareForExport.mock.invocationCallOrder[0]).toBeLessThan(
				resolve.mock.invocationCallOrder[0],
			);
		});

		it("should draw nothing when the definition throws", () => {
			const { draw, resolve } = createCustomStore();
			resolve.mockImplementation(() => {
				throw new Error("broken definition");
			});

			expect(draw(createChart(1))).toBeNull();
		});

		it("should retire a texture once every element drawn with it is released", async () => {
			const { store, draw, resolve } = createCustomStore();
			resolve.mockImplementation(() => ({
				key: "shared",
				revision: 1,
				width: 10,
				height: 10,
				source: {} as ExternalPixelSource,
			}));
			const [first, second] = [createChart(1), createChart(1)];
			const texture = draw(first);
			expect(draw(second)).toBe(texture);

			store.releaseCustomElement("example/chart", first.id);
			await Promise.resolve();
			expect(texture?.destroy).not.toHaveBeenCalled();

			store.releaseCustomElement("example/chart", second.id);
			await Promise.resolve();
			expect(texture?.destroy).toHaveBeenCalledOnce();
		});

		it("should retire the textures of an unregistered type", async () => {
			const { store, draw } = createCustomStore();
			const texture = draw(createChart(1));

			store.evictCustomElements("example/chart");
			await Promise.resolve();

			expect(texture?.destroy).toHaveBeenCalledOnce();
		});
	});

	describe("ExternalSourceProvider", () => {
		it("should return null and state 'none' when the provider is unregistered or resolves null", () => {
			const device = createDevice(8192);
			const providers = new Map<string, ExternalSourceProvider>();
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				(id) => providers.get(id),
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile = {
				uid: "ext-1",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: { assetId: "v1" },
			};

			expect(canvas.get(resource, span(100), "img-1")).toBeNull();
			expect(canvas.stateOf(resource, "img-1")).toBe("none");

			providers.set("polka:video", {
				id: "polka:video",
				resolve: () => null,
			});
			expect(canvas.get(resource, span(100), "img-1")).toBeNull();
			expect(canvas.stateOf(resource, "img-1")).toBe("none");
			expect(device.createTexture).not.toHaveBeenCalled();
		});

		it("should skip GPU uploads when revision matches and reuse GPUTexture in-place across frames when revision changes", () => {
			const device = createDevice(8192);
			let revision = 1;
			const provider: ExternalSourceProvider<{ clip: string }> = {
				id: "polka:video",
				resolve: ({ elementId, resourceUid, data }) => ({
					key: `${elementId}:${resourceUid}:${data.clip}`,
					revision,
					width: 640,
					height: 360,
					source: { width: 640, height: 360 } as unknown as ExternalPixelSource,
				}),
			};
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				(id) => (id === provider.id ? provider : undefined),
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile<{ clip: string }> = {
				uid: "ext-1",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: { clip: "intro" },
			};

			store.beginFrame();
			const tex1 = canvas.get(resource, span(640), "img-a");
			expect(tex1).not.toBeNull();
			expect(device.createTexture).toHaveBeenCalledTimes(1);
			expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(1);
			expect(canvas.stateOf(resource, "img-a")).toBe(
				"external:polka:video\x00img-a:ext-1:intro\x00640x360\x001",
			);

			// Same revision on next frame -> zero GPU uploads
			store.beginFrame();
			const tex2 = canvas.get(resource, span(640), "img-a");
			expect(tex2).toBe(tex1);
			expect(device.createTexture).toHaveBeenCalledTimes(1);
			expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(1);

			// New revision on next frame -> reuses same GPUTexture in-place (0 allocations)
			revision = 2;
			store.beginFrame();
			const tex3 = canvas.get(resource, span(640), "img-a");
			expect(tex3).toBe(tex1);
			expect(device.createTexture).toHaveBeenCalledTimes(1);
			expect(device.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2);
			expect(canvas.stateOf(resource, "img-a")).toBe(
				"external:polka:video\x00img-a:ext-1:intro\x00640x360\x002",
			);
		});

		it("should allocate a distinct texture on same-frame slot collision and destroy the retired one on next beginFrame", () => {
			const device = createDevice(8192);
			const provider: ExternalSourceProvider = {
				id: "polka:video",
				resolve: ({ elementId }): ResolvedExternalSource => ({
					key: "shared-slot",
					revision: elementId === "img-a" ? 10 : 11,
					width: 320,
					height: 180,
					source: { width: 320, height: 180 } as unknown as ExternalPixelSource,
				}),
			};
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				() => provider,
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile = {
				uid: "ext-1",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: null,
			};

			store.beginFrame();
			const first = canvas.get(resource, span(320), "img-a") as unknown as {
				destroy: ReturnType<typeof vi.fn>;
			};
			const second = canvas.get(resource, span(320), "img-b") as unknown as {
				destroy: ReturnType<typeof vi.fn>;
			};

			expect(second).not.toBe(first);
			expect(device.createTexture).toHaveBeenCalledTimes(2);
			// Retired texture must stay alive until the frame is submitted (next beginFrame)
			expect(first.destroy).not.toHaveBeenCalled();

			store.beginFrame();
			expect(first.destroy).toHaveBeenCalledOnce();
			expect(second.destroy).not.toHaveBeenCalled();
		});

		it("should await prepareForExport during ensure and evict textures on evictExternalProvider", async () => {
			const device = createDevice(8192);
			let prepared = false;
			const prepareForExport = vi.fn(async () => {
				prepared = true;
			});
			const provider: ExternalSourceProvider = {
				id: "polka:video",
				prepareForExport,
				resolve: () =>
					prepared
						? {
								key: "export-slot",
								revision: 1,
								width: 128,
								height: 128,
								source: {
									width: 128,
									height: 128,
								} as unknown as ExternalPixelSource,
							}
						: null,
			};
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				(id) => (id === provider.id ? provider : undefined),
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile = {
				uid: "ext-export",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: { frame: 42 },
			};

			const exportedTex = (await canvas.ensure(
				resource,
				"img-export",
			)) as unknown as { destroy: ReturnType<typeof vi.fn> };
			expect(prepareForExport).toHaveBeenCalledWith({
				elementId: "img-export",
				resourceUid: "ext-export",
				data: { frame: 42 },
			});
			expect(exportedTex).not.toBeNull();

			store.evictExternalProvider("polka:video");
			await Promise.resolve();
			expect(exportedTex.destroy).toHaveBeenCalledOnce();
		});

		it("should reuse an existing external GPUTexture in-place across beginExport after a live frame", async () => {
			const device = createDevice(8192);
			let revision = 1;
			const provider: ExternalSourceProvider = {
				id: "polka:video",
				prepareForExport: async () => {
					revision = 2;
				},
				resolve: () => ({
					key: "slot-reuse",
					revision,
					width: 256,
					height: 128,
					source: {
						width: 256,
						height: 128,
					} as unknown as ExternalPixelSource,
				}),
			};
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				() => provider,
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile = {
				uid: "ext-export-reuse",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: null,
			};

			store.beginFrame();
			const liveTex = canvas.get(resource, span(256), "img-1");
			expect(device.createTexture).toHaveBeenCalledTimes(1);

			store.beginExport();
			const exportedTex = await canvas.ensure(resource, "img-1");
			store.endExport();

			expect(exportedTex).toBe(liveTex);
			expect(device.createTexture).toHaveBeenCalledTimes(1);
		});

		it("should memoize provider.resolve within a synchronous frame, isolate provider errors, and reject oversized frames consistently", async () => {
			const device = createDevice(512);
			let shouldThrow = false;
			let frameWidth = 256;
			const resolve = vi.fn(() => {
				if (shouldThrow) throw new Error("provider failure");
				return {
					key: "slot-1",
					revision: 1,
					width: frameWidth,
					height: 128,
					source: {
						width: frameWidth,
						height: 128,
					} as unknown as ExternalPixelSource,
				};
			});
			const provider: ExternalSourceProvider = {
				id: "polka:video",
				resolve,
				prepareForExport: async () => {
					throw new Error("seek failed");
				},
			};
			const store = new ImageTextureStore(
				device,
				() => {},
				undefined,
				() => provider,
			);
			const canvas = store.forCanvas("canvas-1");
			const resource: ExternalProvidedFile = {
				uid: "ext-safe",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: null,
			};

			store.beginFrame();
			expect(canvas.stateOf(resource, "img-1")).toBe(
				"external:polka:video\x00slot-1\x00256x128\x001",
			);
			expect(canvas.get(resource, span(256), "img-1")).not.toBeNull();
			expect(canvas.stateOf(resource, "img-1")).toBe(
				"external:polka:video\x00slot-1\x00256x128\x001",
			);
			expect(resolve).toHaveBeenCalledTimes(1);

			// Oversized frame (> maxTextureDimension2D = 512) reports "none" in both stateOf and get
			frameWidth = 1024;
			store.beginFrame();
			expect(canvas.stateOf(resource, "img-1")).toBe("none");
			expect(canvas.get(resource, span(256), "img-1")).toBeNull();

			// Throwing resolve & rejecting prepareForExport degrade to empty without throwing
			shouldThrow = true;
			store.beginFrame();
			expect(canvas.stateOf(resource, "img-1")).toBe("none");
			expect(canvas.get(resource, span(256), "img-1")).toBeNull();
			await expect(canvas.ensure(resource, "img-1")).resolves.toBeNull();
		});
	});
});

async function flushPromises(): Promise<void> {
	for (let i = 0; i < 30; i++) await Promise.resolve();
}

/** World bounds whose longer side spans `side` units. */
function span(side: number) {
	return {
		minX: 0,
		minY: 0,
		maxX: side,
		maxY: side / 2,
		width: side,
		height: side / 2,
	};
}

function createDevice(maxTextureDimension2D: number) {
	return {
		limits: { maxTextureDimension2D },
		createTexture: vi.fn(
			(descriptor: GPUTextureDescriptor) =>
				({ descriptor, destroy: vi.fn() }) as unknown as GPUTexture,
		),
		queue: { copyExternalImageToTexture: vi.fn() },
	} as unknown as GPUDevice & {
		createTexture: ReturnType<typeof vi.fn>;
	};
}

/** Decodes the size written in the test file, or the requested resize. */
async function fakeCreateImageBitmap(
	source: Blob | ImageBitmap,
	options?: ImageBitmapOptions,
): Promise<ImageBitmap> {
	const own =
		source instanceof Blob
			? (JSON.parse(await source.text()) as { width: number; height: number })
			: source;
	return {
		width: options?.resizeWidth ?? own.width,
		height: options?.resizeHeight ?? own.height,
		close: () => {},
	} as ImageBitmap;
}

function makeFile(
	width: number,
	height: number,
	uid = "image-1",
): EmbeddedFile {
	return {
		uid,
		type: "file",
		name: "image.png",
		mimeType: "image/png",
		hash: `${width}x${height}`,
		bin: new TextEncoder().encode(JSON.stringify({ width, height })),
	};
}

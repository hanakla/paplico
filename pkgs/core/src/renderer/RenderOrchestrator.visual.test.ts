import { PNG } from "pngjs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
	createDefaultDocument,
	createDefaultTransform,
} from "../document/factory";
import type {
	Document,
	FillAppearance,
	FreeGradient,
	Group,
	TextElement,
} from "../schema";
import {
	documentOf,
	ORIGIN,
	openView,
	RED,
	rect,
} from "../testUtils/canvasView";
import {
	getTestFontManager,
	NOTO_SANS_JP_POST_SCRIPT_NAME,
} from "../testUtils/fontSetup";
import { expectLayer, layerNodeAt, mockGroup } from "../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../testUtils/svgFixtures";
import { createTestTextElement } from "../testUtils/typographyFixtures";
import {
	createTestRenderer,
	ensureWebGPUGlobals,
	getTestCanvas,
} from "../testUtils/visualRegression";
import { CanvasTarget } from "./CanvasTarget";
import { defineFilter } from "./filters/shared/defineFilter";
import { RenderOrchestrator } from "./RenderOrchestrator";

describe("RenderOrchestrator", () => {
	// Every canvas target shares one generator. A frame or the disposal of one
	// canvas must not throw away the textures that another still draws.
	describe("free gradient textures", () => {
		it("should keep the editor's texture when another target is disposed", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const gradientDoc = createGradientDocument(true);
			await renderEditorFrame(renderer, gradientDoc);

			const other = await addCanvasTarget(renderer, canvas, "isolated");
			await renderOn(renderer, createGradientDocument(false), other.id);
			renderer.disposeCanvasTarget(other);

			const created = countTextures(renderer, "FreeGradient");
			await renderEditorFrame(renderer, gradientDoc);

			expect(created()).toBe(0);
		});

		it("should age the texture once per round while two targets render in turn", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const other = await addCanvasTarget(renderer, canvas, "isolated");
			const gradientDoc = createGradientDocument(true);
			const plainDoc = createGradientDocument(false);
			await renderEditorFrame(renderer, gradientDoc);

			// Fewer rounds than the generator's idle limit, but more renders.
			for (let round = 0; round < 6; round++) {
				await renderOn(renderer, plainDoc, other.id);
				await renderEditorFrame(renderer, plainDoc);
			}
			const created = countTextures(renderer, "FreeGradient");
			await renderEditorFrame(renderer, gradientDoc);

			expect(created()).toBe(0);
		});

		it("should not age the texture while exports read through the editor's target", async () => {
			const { renderer } = await createTestRenderer();
			const gradientDoc = createGradientDocument(true);
			const plainDoc = createGradientDocument(false);
			await renderEditorFrame(renderer, gradientDoc);

			// More one-off reads than the generator's idle limit.
			for (let read = 0; read < 12; read++) {
				await renderOn(renderer, plainDoc);
			}
			const created = countTextures(renderer, "FreeGradient");
			await renderEditorFrame(renderer, gradientDoc);

			expect(created()).toBe(0);
		});
	});

	// Glyph outlines depend only on the text, so every canvas target that draws
	// one document reads the outlines that another already built.
	describe("text outlines", () => {
		it("should lay out a text once for two targets drawing it", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const other = await addCanvasTarget(renderer, canvas);
			const doc = createTextDocument("Hello");
			const layouts = countTextLayouts(renderer);

			await renderOn(renderer, doc);
			await renderOn(renderer, doc, other.id);

			expect(layouts()).toBe(1);
		});

		it("should lay out a text that an edit adds while others are laid out ahead", async () => {
			const { renderer } = await createTestRenderer();
			const doc = createTextDocument("Hello");
			const { greeting } = doc.objects;
			if (greeting.type !== "text") throw new Error("Expected a text");
			const withText = (base: Document, id: string): Document => ({
				...base,
				objects: { ...base.objects, [id]: { ...greeting, id, x: 90_000 } },
			});
			const textRenderer = renderer.getTextRenderer();
			if (!textRenderer) throw new Error("Expected a text renderer");
			const layouts = vi.spyOn(textRenderer, "textElementToPaths");
			const draw = (document: Document) => drawEditorFrame(renderer, document);

			draw(withText(doc, "early"));
			draw(withText(withText(doc, "early"), "late"));

			await vi.waitFor(() =>
				expect(new Set(layouts.mock.calls.map(([{ id }]) => id))).toEqual(
					new Set(["greeting", "early", "late"]),
				),
			);
		});

		it("should lay out the texts of a document that is opened while others are laid out ahead", async () => {
			const { renderer } = await createTestRenderer();
			const textRenderer = renderer.getTextRenderer();
			if (!textRenderer) throw new Error("Expected a text renderer");
			const layouts = vi.spyOn(textRenderer, "textElementToPaths");
			const draw = (document: Document) =>
				drawEditorFrame(renderer, document, 90_000);
			const opened = { ...createTextDocument("World"), id: "doc-opened" };

			draw(createTextDocument("Hello"));
			draw(opened);
			await vi.waitFor(() => expect(layouts).toHaveBeenCalledTimes(2));
			await layouts.mock.results[1].value;
			await renderOn(renderer, opened);

			expect(layouts).toHaveBeenCalledTimes(2);
		});

		it("should lay out the text again after it is invalidated", async () => {
			const { renderer } = await createTestRenderer();
			const doc = createTextDocument("Hello");
			await renderOn(renderer, doc);

			renderer.invalidateTextCache("greeting");
			const layouts = countTextLayouts(renderer);
			await renderOn(renderer, doc);

			expect(layouts()).toBe(1);
		});

		it("should lay out a stored revision on its isolated target by itself", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const preview = await addCanvasTarget(renderer, canvas, "isolated");
			await renderOn(renderer, createTextDocument("Hello"));

			const layouts = countTextLayouts(renderer);
			await renderOn(renderer, createTextDocument("Hello"), preview.id);

			expect(layouts()).toBe(1);
		});

		it("should draw an export from the outlines it loaded while the editor drew", async () => {
			const { renderer } = await createTestRenderer();
			const exported = createTextDocument("Hello");
			const layouts = countTextLayouts(renderer);

			const image = renderOn(renderer, exported);
			// The editor draws its own document while the export loads its text.
			drawEditorFrame(renderer, createDefaultDocument("doc-editor"));
			await image;

			expect(layouts()).toBe(1);
		});
	});

	// The bytes of an embedded image never change under its file uid, so every
	// canvas target draws it from one decoded texture.
	describe("embedded image textures", () => {
		it("should decode an image once for two targets drawing it", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const other = await addCanvasTarget(renderer, canvas, "isolated");
			const doc = createImageDocument();
			const created = countTextures(renderer, "Image Texture:");

			await renderOn(renderer, doc);
			await renderOn(renderer, doc, other.id);

			expect(created()).toBe(1);
		});

		it("should keep the image when another target that drew it is disposed", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const other = await addCanvasTarget(renderer, canvas, "isolated");
			const doc = createImageDocument();
			await renderOn(renderer, doc);
			await renderOn(renderer, doc, other.id);
			renderer.disposeCanvasTarget(other);

			const created = countTextures(renderer, "Image Texture:");
			const image = await renderOn(renderer, doc);

			expect(created()).toBe(0);
			expect(centerPixel(image)).toMatchObject({ r: 255, g: 0, b: 0 });
		});

		it("should release an image only a disposed target drew", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const other = await addCanvasTarget(renderer, canvas, "isolated");
			const doc = createImageDocument();
			await renderOn(renderer, doc, other.id);
			renderer.disposeCanvasTarget(other);

			const created = countTextures(renderer, "Image Texture:");
			await renderOn(renderer, doc);

			expect(created()).toBe(1);
		});

		it("should draw each revision's own bytes under one file uid", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const preview = await addCanvasTarget(renderer, canvas, "isolated");
			await renderOn(renderer, createImageDocument([255, 0, 0]));

			const image = await renderOn(
				renderer,
				createImageDocument([0, 0, 255]),
				preview.id,
			);

			expect(centerPixel(image)).toMatchObject({ r: 0, g: 0, b: 255 });
		});
	});

	describe("renderElementsToImageData", () => {
		it("should load the image that masks the group around them", async () => {
			const { renderer } = await createTestRenderer();
			const doc = createImageDocument([255, 255, 255]);
			const inside = rectPath("inside", { x: 0, y: 0 }, 60, 60, [
				solidFillAppearance(1, 0, 0),
			]);
			const masked: Group = {
				...mockGroup("masked", [inside.id]),
				mask: { elementIds: ["picture"] },
			};
			Object.assign(doc.objects, { inside, masked });
			expectLayer(layerNodeAt(doc, 0)).elementIds = [masked.id];

			const image = await renderer.renderElementsToImageData([inside.id], doc, {
				centerX: 0,
				centerY: 0,
				width: 100,
				height: 100,
			});

			expect(centerPixel(image)).toMatchObject({ r: 255, g: 0, b: 0, a: 255 });
		});

		it("should load the image in a pattern that paints the group around them", async () => {
			const { renderer } = await createTestRenderer();
			const doc = createImageDocument([255, 0, 0]);
			const inside = rectPath("inside", { x: 0, y: 0 }, 60, 60, []);
			const fill = solidFillAppearance(0, 0, 0);
			fill.paramData.params.fill = {
				type: "pattern",
				defId: "tile",
				scaleX: 1,
				scaleY: 1,
				rotation: 0,
				offsetX: 0,
				offsetY: 0,
			};
			const painted: Group = {
				...mockGroup("painted", [inside.id]),
				filters: [fill],
			};
			doc.defs = {
				tile: {
					id: "tile",
					kind: "pattern",
					rootElementIds: ["picture"],
					tile: { width: 100, height: 100 },
				},
			};
			Object.assign(doc.objects, { inside, painted });
			expectLayer(layerNodeAt(doc, 0)).elementIds = [painted.id];

			const image = await renderer.renderElementsToImageData([inside.id], doc, {
				centerX: 0,
				centerY: 0,
				width: 100,
				height: 100,
			});

			expect(centerPixel(image)).toMatchObject({ r: 255, g: 0, b: 0, a: 255 });
		});
	});

	/**
	 * Exports and isolated targets render without def revisions, so they cannot
	 * tell an edited def from the tile they rasterized before. Each such render
	 * must draw the def as the document it was handed defines it.
	 */
	describe("pattern fills", () => {
		it("should draw the edited tile when an export follows a def edit", async () => {
			const { renderer } = await createTestRenderer();

			const before = await renderer.renderElementsToImageData(
				["filled"],
				createPatternDocument([1, 0, 0]),
				REGION,
			);
			const after = await renderer.renderElementsToImageData(
				["filled"],
				createPatternDocument([0, 0, 1]),
				REGION,
			);

			expect(centerPixel(before)).toMatchObject({ r: 255, g: 0, b: 0 });
			expect(centerPixel(after)).toMatchObject({ r: 0, g: 0, b: 255 });
		});

		it("should draw the edited tile on an isolated target", async () => {
			const { renderer, canvas } = await createTestRenderer();
			const isolated = await addCanvasTarget(renderer, canvas, "isolated");
			const render = (rgb: [number, number, number]) =>
				renderOn(renderer, createPatternDocument(rgb), isolated.id);
			const before = await render([1, 0, 0]);
			const after = await render([0, 0, 1]);

			expect(centerPixel(before)).toMatchObject({ r: 255, g: 0, b: 0 });
			expect(centerPixel(after)).toMatchObject({ r: 0, g: 0, b: 255 });
		});
	});

	describe("renderArtboardToImageData", () => {
		it("should draw an export while there is no canvas", async () => {
			const { renderer, canvas } = await createTestRenderer();
			renderer.disposeCanvasTarget(canvas);

			const picture = await renderOn(
				renderer,
				createPatternDocument([1, 0, 0]),
			);

			expect(centerPixel(picture)).toMatchObject({ r: 255, g: 0, b: 0 });
		});
	});

	describe("disposeCanvasTarget", () => {
		it("should drop the caches of an isolated target when it is disposed", async () => {
			const { renderer, canvas } = await openView();
			const document = documentOf([rect("a", ORIGIN, 100, 100, RED)]);
			document.artboards = [
				{ id: "ab", name: "ab", x: 0, y: 0, width: 100, height: 100 },
			];
			const { documentCaches } = (
				renderer as unknown as {
					resources: { documentCaches: { readonly size: number } };
				}
			).resources;
			const sizeBefore = documentCaches.size;

			for (let i = 0; i < 3; i++) {
				const target = new CanvasTarget(canvas.canvas, {
					id: `isolated-${i}`,
					pixelRatio: 1,
				});
				await renderer.initCanvasTarget(target, "isolated");
				await renderer.renderArtboardToImageData(
					document.artboards[0],
					document,
					1,
					undefined,
					{ targetId: target.id },
				);
				renderer.disposeCanvasTarget(target);
			}

			expect(documentCaches.size).toBe(sizeBefore);
		});
	});

	describe("replacement of the GPU device", () => {
		it("should set up a canvas once when it is added during an HDR switch", async () => {
			await installGpu();
			const { renderer, canvas } = await createTestRenderer();
			const added = new CanvasTarget(canvas.canvas, { pixelRatio: 1 });
			const setUp = vi.spyOn(added, "getContext");

			await Promise.all([
				renderer.setHdrEnabled(true),
				renderer.initCanvasTarget(added),
			]);

			expect(setUp).toHaveBeenCalledTimes(1);
		});

		it("should keep the device of an HDR switch made while a recovery was due", async () => {
			await installGpu();
			const { renderer } = await createTestRenderer();
			const { onDeviceRestored } = await loseDevice(renderer);

			await renderer.setHdrEnabled(true);

			expect(renderer.getDevice()).not.toBeNull();
			expect(onDeviceRestored).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("should still recover when an HDR switch fails while a recovery was due", async () => {
			const gpu = await installGpu();
			const { renderer } = await createTestRenderer();
			const { onDeviceRestored } = await loseDevice(renderer);
			const requestAdapter = vi
				.spyOn(gpu, "requestAdapter")
				.mockResolvedValue(null);
			onTestFinished(() => requestAdapter.mockRestore());

			await renderer.setHdrEnabled(true);
			expect(renderer.getDevice()).toBeNull();
			expect(onDeviceRestored).not.toHaveBeenCalled();

			requestAdapter.mockRestore();
			vi.runOnlyPendingTimers();
			vi.useRealTimers();
			await vi.waitFor(() => expect(onDeviceRestored).toHaveBeenCalled());
			expect(renderer.getDevice()).not.toBeNull();
		});

		it("should still recover when a canvas fails in an HDR switch while a recovery was due", async () => {
			await installGpu();
			const { renderer } = await createTestRenderer();
			const configure = vi.fn();
			const element = {
				getContext: () => ({ configure, unconfigure() {} }),
				getBoundingClientRect: () => ({ width: 100, height: 100 }),
			};
			await renderer.initCanvasTarget(
				new CanvasTarget(element as unknown as HTMLCanvasElement),
			);
			const { onDeviceRestored } = await loseDevice(renderer);
			configure.mockImplementationOnce(() => {
				throw new Error("broken");
			});

			await expect(renderer.setHdrEnabled(true)).rejects.toThrow("broken");

			vi.runOnlyPendingTimers();
			vi.useRealTimers();
			await vi.waitFor(() => expect(onDeviceRestored).toHaveBeenCalled());
		});

		it("should keep the device of an HDR switch that lost one on the way", async () => {
			await installGpu();
			const { renderer } = await createTestRenderer();
			const { switched, resume } = await pauseHdrSwitch(renderer);
			const { onDeviceRestored } = await loseDevice(renderer);

			resume();
			await switched;

			expect(renderer.getDevice()).not.toBeNull();
			expect(onDeviceRestored).toHaveBeenCalledTimes(1);
			expect(vi.getTimerCount()).toBe(0);
		});

		it("should destroy a filter that started on a device lost meanwhile", async () => {
			await installGpu();
			const { renderer } = await createTestRenderer();
			const { switched, resume, started, destroyed } =
				await pauseHdrSwitch(renderer);
			await loseDevice(renderer);

			resume();
			await switched;

			expect(started.mock.calls.length - destroyed.mock.calls.length).toBe(1);
		});

		it("should set up a canvas once when HDR is switched while a recovery runs", async () => {
			await installGpu();
			const { renderer, canvas } = await createTestRenderer();
			const second = await addCanvasTarget(renderer, canvas);
			const { onDeviceRestored } = await loseDevice(renderer);
			const setUp = vi.spyOn(second, "getContext");
			vi.runOnlyPendingTimers();
			vi.useRealTimers();

			await renderer.setHdrEnabled(true);
			await vi.waitFor(() => expect(onDeviceRestored).toHaveBeenCalled());

			const device = renderer.getDevice();
			expect(device).not.toBeNull();
			expect(setUp.mock.calls.filter(([on]) => on === device)).toHaveLength(1);
		});

		it("should present on the new device after a recovery", async () => {
			await installGpu();
			const { renderer } = await createTestRenderer();
			const configure = vi.fn<GPUCanvasContext["configure"]>();
			const element = {
				getContext: () => ({ configure, unconfigure() {} }),
				getBoundingClientRect: () => ({ width: 100, height: 100 }),
			};
			await renderer.initCanvasTarget(
				new CanvasTarget(element as unknown as HTMLCanvasElement),
			);
			const { onDeviceRestored } = await loseDevice(renderer);

			vi.runOnlyPendingTimers();
			vi.useRealTimers();
			await vi.waitFor(() => expect(onDeviceRestored).toHaveBeenCalled());

			expect(configure.mock.lastCall?.[0].device).toBe(renderer.getDevice());
		});

		it("should draw a filter that is registered while the device is prepared", async () => {
			await installGpu();
			const renderer = new RenderOrchestrator(await getTestFontManager());
			onTestFinished(() => renderer.destroy());
			// A filter that starts slowly keeps the preparation going.
			const slowStart = Promise.withResolvers<void>();
			const slowStarted = vi.fn(() => slowStart.promise);
			await renderer.registerFilter(
				defineFilter({
					abi: 1,
					id: "test:slow",
					params: {},
					setup: () => ({ initialize: slowStarted, postProcess() {} }),
				}),
			);
			const drawn = vi.fn();
			const prepared = renderer.initDevice();
			await vi.waitFor(() => expect(slowStarted).toHaveBeenCalled());

			await renderer.registerFilter(
				defineFilter({
					abi: 1,
					id: "test:late",
					params: {},
					setup: () => ({
						postProcess(io) {
							drawn();
							io.copySourceToTarget();
						},
					}),
				}),
			);
			slowStart.resolve();
			await prepared;
			const { canvas } = await createTestRenderer();
			await addCanvasTarget(renderer, canvas);
			await renderOn(renderer, createFilteredDocument("test:late"));

			expect(drawn).toHaveBeenCalled();
		});
	});
});

/** Makes the GPU stay reachable after `createTestRenderer`, for the devices
 *  that the renderer requests later. */
async function installGpu(): Promise<GPU> {
	const gpu = await ensureWebGPUGlobals();
	const original = Object.getOwnPropertyDescriptor(navigator, "gpu");
	Object.defineProperty(navigator, "gpu", {
		value: gpu,
		configurable: true,
		writable: true,
	});
	onTestFinished(() => {
		if (original) Object.defineProperty(navigator, "gpu", original);
		else Reflect.deleteProperty(navigator, "gpu");
	});
	return gpu;
}

/** Starts an HDR switch, and holds it while it prepares the new device. */
async function pauseHdrSwitch(renderer: RenderOrchestrator) {
	const hold = Promise.withResolvers<void>();
	const started = vi.fn<() => Promise<void> | void>();
	const destroyed = vi.fn();
	await renderer.registerFilter(
		defineFilter({
			abi: 1,
			id: "test:held",
			params: {},
			setup: () => ({
				initialize: started,
				postProcess() {},
				destroy: destroyed,
			}),
		}),
	);
	started.mockImplementationOnce(() => hold.promise);
	const switched = renderer.setHdrEnabled(true);
	await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(2));
	return { switched, resume: hold.resolve, started, destroyed };
}

/** Loses the device, with the timers held so that the recovery stays due. */
async function loseDevice(renderer: RenderOrchestrator) {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const lost = Promise.withResolvers<void>();
	const onDeviceRestored = vi.fn();
	Object.assign(renderer.callbacks, {
		onDeviceLost: lost.resolve,
		onDeviceRestored,
	});
	renderer.getDevice()?.destroy();
	await lost.promise;
	return { onDeviceRestored };
}

async function addCanvasTarget(
	renderer: RenderOrchestrator,
	{ canvas }: CanvasTarget,
	kind?: "isolated",
): Promise<CanvasTarget> {
	const target = new CanvasTarget(canvas, { pixelRatio: 1 });
	await renderer.initCanvasTarget(target, kind);
	return target;
}

/** A frame as the editor draws it, through the target's own render path. */
function drawEditorFrame(
	renderer: RenderOrchestrator,
	document: Document,
	viewportX = 0,
): void {
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: { x: viewportX, y: 0, zoom: 1, rotation: 0 },
			document,
			strategy: "full",
		},
		{},
	);
}

async function renderEditorFrame(renderer: RenderOrchestrator, doc: Document) {
	drawEditorFrame(renderer, doc);
	await renderer.getDevice()?.queue.onSubmittedWorkDone();
}

function renderOn(
	renderer: RenderOrchestrator,
	doc: Document,
	targetId?: string,
) {
	return renderer.renderArtboardToImageData(
		doc.artboards[0],
		doc,
		1,
		{ r: 1, g: 1, b: 1, a: 1 },
		{ targetId },
	);
}

/** Starts counting the textures that the renderer creates under a label. */
function countTextures(
	renderer: RenderOrchestrator,
	labelPrefix: string,
): () => number {
	const device = renderer.getDevice();
	if (!device) throw new Error("Expected an initialized device");
	const spy = vi.spyOn(device, "createTexture");
	return () =>
		spy.mock.calls.filter(([{ label }]) => label?.startsWith(labelPrefix))
			.length;
}

/** Starts counting the glyph layouts the renderer builds. */
function countTextLayouts(renderer: RenderOrchestrator): () => number {
	const textRenderer = renderer.getTextRenderer();
	if (!textRenderer) throw new Error("Expected a text renderer");
	const spy = vi.spyOn(textRenderer, "textElementToPaths");
	return () => spy.mock.calls.length;
}

function centerPixel(imageData: ImageData | null) {
	if (!imageData) throw new Error("Expected a rendered image");
	const { width, height, data } = imageData;
	const i = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
	return { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] };
}

/** A 100×100 square, filled with a free gradient or with a solid color. */
function createGradientDocument(withGradient: boolean): Document {
	const doc = createDefaultDocument("doc-free-gradient");
	const fill = solidFillAppearance(0.5, 0.5, 0.5);
	if (withGradient) fill.paramData.params.fill = FREE_GRADIENT;
	const square = rectPath("square", { x: 0, y: 0 }, 100, 100, [fill]);
	doc.objects[square.id] = square;
	expectLayer(layerNodeAt(doc, 0)).elementIds = [square.id];
	doc.artboards = [
		{ id: "artboard", name: "Artboard", x: 0, y: 0, width: 100, height: 100 },
	];
	return doc;
}

function createTextDocument(text: string): Document {
	const doc = createDefaultDocument("doc-text");
	const element: TextElement = createTestTextElement(text, { id: "greeting" });
	const fontSource = {
		loaderId: "local",
		fontId: NOTO_SANS_JP_POST_SCRIPT_NAME,
	} as const;
	element.defaultStyle = { ...element.defaultStyle, fontSource, fontSize: 24 };
	for (const paragraph of element.content.paragraphs) {
		for (const run of paragraph.runs) {
			run.style = { ...run.style, fontSource, fontSize: 24 };
		}
	}
	doc.objects[element.id] = element;
	expectLayer(layerNodeAt(doc, 0)).elementIds = [element.id];
	doc.artboards = [
		{ id: "artboard", name: "Artboard", x: 0, y: 0, width: 200, height: 100 },
	];
	return doc;
}

/** A 100×100 artboard covered by a stretched 4×4 PNG of one color. */
function createImageDocument(
	[r, g, b]: [number, number, number] = [255, 0, 0],
): Document {
	const png = new PNG({ width: 4, height: 4 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data.set([r, g, b, 255], i);
	}
	const doc = createDefaultDocument("doc-image");
	doc.resources = {
		"picture-file": {
			uid: "picture-file",
			type: "file",
			name: "picture.png",
			mimeType: "image/png",
			hash: `${r},${g},${b}`,
			bin: new Uint8Array(PNG.sync.write(png)),
		},
	};
	doc.objects.picture = {
		type: "image",
		id: "picture",
		resourceUid: "picture-file",
		x: 0,
		y: 0,
		width: 100,
		height: 100,
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		filters: [],
	};
	expectLayer(layerNodeAt(doc, 0)).elementIds = ["picture"];
	doc.artboards = [
		{ id: "artboard", name: "Artboard", x: 0, y: 0, width: 100, height: 100 },
	];
	return doc;
}

const FREE_GRADIENT: FreeGradient = {
	type: "free",
	stops: [
		{ id: "a", x: 0, y: 0, color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
		{ id: "b", x: 1, y: 0, color: { type: "rgb", r: 0, g: 1, b: 0, a: 1 } },
		{ id: "c", x: 0.5, y: 1, color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 } },
	],
};

const REGION = { centerX: 0, centerY: 0, width: 100, height: 100 };

/** A 100×100 square filled with a 20×20 pattern tile of one solid color. */
function createFilteredDocument(processor: string): Document {
	const doc = createDefaultDocument("doc-filter");
	const filtered = rectPath("filtered", { x: 0, y: 0 }, 100, 100, [
		solidFillAppearance(1, 0, 0),
		{
			uid: "filter",
			processor,
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: {} },
		},
	]);
	doc.objects[filtered.id] = filtered;
	expectLayer(layerNodeAt(doc, 0)).elementIds = [filtered.id];
	doc.artboards = [
		{ id: "artboard", name: "Artboard", x: 0, y: 0, width: 100, height: 100 },
	];
	return doc;
}

function createPatternDocument(rgb: [number, number, number]): Document {
	const doc = createDefaultDocument("doc-pattern-def");
	const tile = rectPath("tile", { x: 0, y: 0 }, 20, 20, [
		solidFillAppearance(...rgb),
	]);
	const filled = rectPath("filled", { x: 0, y: 0 }, 100, 100, [
		patternFillAppearance("def-tile"),
	]);
	doc.objects[tile.id] = tile;
	doc.objects[filled.id] = filled;
	expectLayer(layerNodeAt(doc, 0)).elementIds = [filled.id];
	doc.defs = {
		"def-tile": {
			id: "def-tile",
			kind: "pattern",
			rootElementIds: [tile.id],
			tile: { width: 20, height: 20 },
		},
	};
	doc.artboards = [
		{ id: "artboard", name: "Artboard", x: 0, y: 0, width: 100, height: 100 },
	];
	return doc;
}

function patternFillAppearance(defId: string): FillAppearance {
	const appearance = solidFillAppearance(0, 0, 0);
	appearance.paramData.params.fill = {
		type: "pattern",
		defId,
		scaleX: 1,
		scaleY: 1,
		rotation: 0,
		offsetX: 0,
		offsetY: 0,
	};
	return appearance;
}

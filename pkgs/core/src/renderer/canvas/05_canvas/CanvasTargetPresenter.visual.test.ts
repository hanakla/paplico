import { describe, expect, it, vi } from "vitest";
import type { EditingScope } from "../../../document/editingScope";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
	createStrokeBrushSettings,
} from "../../../document/factory";
import {
	createDefaultContentAppearance,
	type Document,
	type Extrude3DAppearance,
	type FillAppearance,
	type Filter,
	type Group,
	type MeshArtObject,
	type Path,
	type PathSegment,
	type RawRGBA,
	type StrokeAlign,
	type StrokeAppearance,
	type Viewport,
} from "../../../schema";
import {
	documentOf,
	openView,
	textElement,
} from "../../../testUtils/canvasView";
import {
	expectLayer,
	flatLayerList,
	layerNodeAt,
	listTopLevelLayerNodes,
} from "../../../testUtils/mockElements";
import {
	capturePresentedPixels,
	createTestRenderer,
	getTestCanvas,
	type TestRenderer,
} from "../../../testUtils/visualRegression";
import type { ChangedElements, FrameRequest } from "../../types";
import { PROGRESSIVE_BAKE_BYTES_PER_FRAME } from "../00_gpu/gpuCacheBudget";

const PIXEL_RATIO = 2;
const CANVAS_WIDTH = 800 * PIXEL_RATIO;
const CANVAS_HEIGHT = 600 * PIXEL_RATIO;
const EDITED_ID = "edited";
const GROUP_ID = "group";
const NO_CHANGES: ChangedElements = { upserted: new Set(), deleted: new Set() };
/** Follow-up frames after which a canvas must have settled. */
const MAX_FOLLOW_UPS = 20;
/** Budget of the GPU caches that the bakes of one view fill. */
const FULL_CACHE_BUDGET_BYTES = 112 * 1024 * 1024;

const VIEW_WIDTH = 800;
const VIEW_HEIGHT = 600;
const STATIC_ID = "static-rect";
const CLIP_ID = "clip-rect";
const CLIP_GROUP_ID = "clip-group";
const BLURRED_ID = "blurred-rect";
const GLASS_GROUP_ID = "glass-group";
const GUIDE_GROUP_ID = "guide-group";
const SCOPE_GROUP_ID = "scope-group";
const CONTENT_GROUP_ID = "content-group";
const BASE_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

/**
 * Whatever frames led to it, a settled canvas has to show the pixels that one
 * render of the whole document gives.
 */
describe("CanvasTargetPresenter", () => {
	it("should converge to a single full render after pans inside and past the margin", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		for (const x of [40, 90, 260, 700]) {
			await canvas.draw(createDocument(), view(x, x / 2, 1), "viewportBlit");
		}

		await canvas.settle(createDocument(), view(700, 350, 1));

		await expectSingleRender(canvas, createDocument(), view(700, 350, 1));
	}, 240_000);

	it("should not draw the document for a pan of 200 CSS px on a dense display", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		const drawnScenes = canvas.countScenePasses();
		expect(drawnScenes).toBeGreaterThan(0);

		await canvas.draw(createDocument(), view(200, 0, 1), "viewportBlit");

		expect(canvas.countScenePasses()).toBe(drawnScenes);
	}, 240_000);

	it("should leave a part of the view empty for a while where a redraw would stall the pan", async () => {
		let now = performance.now();
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		/** Whether a frame of the pan, `ms` after the last one, draws the scene. */
		const pan = async (x: number, ms: number) => {
			now += ms;
			const drawnScenes = canvas.countScenePasses();
			await canvas.draw(createDocument(), view(x, 0, 1), "viewportBlit");
			return canvas.countScenePasses() > drawnScenes;
		};

		// The first redraw takes 200 ms, so the next one waits for 600 ms.
		expect(await pan(1_000, 16)).toBe(true);
		expect(await pan(1_000, 200)).toBe(false);
		// The wait begins when the store no longer covers the view.
		expect(await pan(1_000, 900)).toBe(false);
		expect(await pan(2_000, 500)).toBe(false);
		expect(await pan(2_000, 200)).toBe(true);
		// This one takes 16 ms, so nothing waits any more.
		expect(await pan(3_000, 16)).toBe(true);
		expect(await pan(4_000, 200)).toBe(false);

		await canvas.settle(createDocument(), view(4_000, 0, 1));
		await canvas.draw(createDocument(), view(700, 0, 1), "full");

		vi.restoreAllMocks();
		await expectSingleRender(canvas, createDocument(), view(700, 0, 1));
	}, 240_000);

	it("should not wait on a light view after a heavy one", async () => {
		let now = performance.now();
		vi.spyOn(performance, "now").mockImplementation(() => now);
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		const pan = async (x: number, zoom: number, ms: number) => {
			now += ms;
			const drawnScenes = canvas.countScenePasses();
			await canvas.draw(createDocument(), view(x, 0, zoom), "viewportBlit");
			return canvas.countScenePasses() > drawnScenes;
		};
		await pan(1_000, 1, 16);
		expect(await pan(2_000, 1, 200)).toBe(false);

		await canvas.settle(createDocument(), view(0, 0, 2));

		expect(await pan(1_000, 2, 1_000)).toBe(true);
		vi.restoreAllMocks();
	}, 240_000);

	it("should converge to a single full render after a zoom", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 0.5), "full");
		for (const zoom of [0.6, 0.9, 1.7, 2.5]) {
			await canvas.draw(createDocument(), view(0, 0, zoom), "viewportBlit");
		}

		await canvas.settle(createDocument(), view(0, 0, 2.5));

		await expectSingleRender(canvas, createDocument(), view(0, 0, 2.5));
	}, 240_000);

	it("should converge to a single full render after edits between pans", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		await canvas.draw(createDocument(60), view(0, 0, 1), "full", [EDITED_ID]);
		await canvas.draw(createDocument(60), view(80, 0, 1), "viewportBlit");
		await canvas.draw(createDocument(60, 40), view(80, 0, 1), "full", [
			GROUP_ID,
		]);

		await canvas.settle(createDocument(60, 40), view(80, 0, 1));

		await expectSingleRender(canvas, createDocument(60, 40), view(80, 0, 1));
	}, 240_000);

	it.each([
		"blurred",
		"blended",
		"masked",
		"clipped",
		"copied",
		"container",
	])("should converge to a single full render after the %s element hides and shows", async (id) => {
		const canvas = await openCanvas();
		const shown = createVisibilityDocument();
		const hidden = createVisibilityDocument(id);
		await canvas.draw(shown, view(0, 0, 1), "full");

		await canvas.draw(hidden, view(0, 0, 1), "full", [id]);
		await canvas.settle(hidden, view(0, 0, 1));
		await expectSingleRender(canvas, hidden, view(0, 0, 1));

		await canvas.draw(shown, view(0, 0, 1), "full", [id]);
		await canvas.settle(shown, view(0, 0, 1));
		await expectSingleRender(canvas, shown, view(0, 0, 1));
	}, 240_000);

	it("should keep a change that was reported while renders were on hold", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createDocument(), view(0, 0, 1), "full");
		canvas.render({
			viewport: view(0, 0, 1),
			document: createDocument(90),
			strategy: "viewportBlit",
			changedElements: { upserted: new Set([EDITED_ID]), deleted: new Set() },
			blitStaleComposite: true,
		});

		await canvas.settle(createDocument(90), view(0, 0, 1));

		await expectSingleRender(canvas, createDocument(90), view(0, 0, 1));
	}, 240_000);

	it("should settle when a filtered group and its filtered child are both past the budget", async () => {
		const canvas = await openCanvas();
		await canvas.draw(createNestedBakeDocument(), view(500, 400, 0.5), "full");

		await canvas.settle(createNestedBakeDocument(), view(500, 400, 1));

		await expectSingleRender(
			canvas,
			createNestedBakeDocument(),
			view(500, 400, 1),
		);
	}, 240_000);

	it.each([
		{ from: 0.5, to: 1 },
		{ from: 1, to: 0.5 },
	])("should replace no more filter bakes in a frame than the budget when a group holds many of them (zoom $from to $to)", async ({
		from,
		to,
	}) => {
		const canvas = await openCanvas();
		const document = createCrowdedBakeDocument();
		await canvas.draw(document, view(0, 0, from), "full");

		const replacedBytesByFrame = await canvas.settle(document, view(0, 0, to));

		const total = replacedBytesByFrame.reduce((sum, bytes) => sum + bytes, 0);
		expect(total).toBeGreaterThan(PROGRESSIVE_BAKE_BYTES_PER_FRAME);
		expect(Math.max(...replacedBytesByFrame)).toBeLessThanOrEqual(
			PROGRESSIVE_BAKE_BYTES_PER_FRAME,
		);
		await expectSingleRender(canvas, document, view(0, 0, to));
	}, 240_000);

	it("should count the cropped bakes that a zoom out makes too small", async () => {
		const canvas = await openCanvas();
		const document = createWideBakeDocument();
		await canvas.draw(document, view(0, 0, 2), "full");

		const replacedBytesByFrame = await canvas.settle(document, view(0, 0, 0.5));

		const total = replacedBytesByFrame.reduce((sum, bytes) => sum + bytes, 0);
		expect(total).toBeGreaterThan(PROGRESSIVE_BAKE_BYTES_PER_FRAME);
		expect(Math.max(...replacedBytesByFrame)).toBeLessThanOrEqual(
			PROGRESSIVE_BAKE_BYTES_PER_FRAME,
		);
		await expectSingleRender(canvas, document, view(0, 0, 0.5));
	}, 240_000);

	it("should settle when the bakes that wait lie apart from those of the frame", async () => {
		const canvas = await openCanvas();
		const document = createColumnBakeDocument();
		await canvas.draw(document, view(0, 0, 0.5), "full");

		const replacedBytesByFrame = await canvas.settle(document, view(0, 0, 1));

		// Two follow-ups at least, of which the first leaves some columns alone.
		expect(replacedBytesByFrame.length).toBeGreaterThan(2);
		expect(Math.max(...replacedBytesByFrame)).toBeLessThanOrEqual(
			PROGRESSIVE_BAKE_BYTES_PER_FRAME,
		);
		await expectSingleRender(canvas, document, view(0, 0, 1));
	}, 240_000);

	it("should evict no more filter bakes in a frame than the budget when a full cache meets new ones", async () => {
		const canvas = await openCanvas(FULL_CACHE_BUDGET_BYTES);
		const document = createColumnBakeDocument([0, 4_000]);
		await canvas.draw(document, view(0, 0, 1), "full");
		await canvas.settle(document, view(0, 0, 1));
		canvas.takeDestroyedBytes();

		const evictedBytesByFrame: number[] = [];
		for (const y of [0, 700, 1_400, 700, 0]) {
			await canvas.draw(document, view(4_000, y, 1), "viewportSettle");
			evictedBytesByFrame.push(canvas.takeDestroyedBytes());
		}
		await canvas.settle(document, view(4_000, 0, 1));

		const total = evictedBytesByFrame.reduce((sum, bytes) => sum + bytes, 0);
		expect(total).toBeGreaterThan(PROGRESSIVE_BAKE_BYTES_PER_FRAME);
		expect(Math.max(...evictedBytesByFrame)).toBeLessThanOrEqual(
			PROGRESSIVE_BAKE_BYTES_PER_FRAME,
		);
		await expectSingleRender(canvas, document, view(4_000, 0, 1));
	}, 240_000);

	it("should draw the preview of a filtered element, and the element after it", async () => {
		const canvas = await openCanvas();
		const document = createDocument();
		await canvas.draw(document, view(0, 0, 1), "full");
		await canvas.settle(document, view(0, 0, 1));
		const committed = await canvas.capture();
		const stored = document.objects[EDITED_ID] as Path;
		const preview: Path = { ...stored, segments: createDiamond(stored) };
		const editedIds = new Set([EDITED_ID]);
		const changedElements = { upserted: editedIds, deleted: new Set<string>() };
		canvas.render({
			viewport: view(0, 0, 1),
			document: {
				...document,
				objects: { ...document.objects, [EDITED_ID]: preview },
			},
			strategy: "full",
			changedElements,
			volatileElementIds: editedIds,
		});

		const previewed = await canvas.capture();
		canvas.render({
			viewport: view(0, 0, 1),
			document,
			strategy: "full",
			changedElements,
		});

		// The corners of the bounds, which the diamond leaves empty.
		expect(countDifferingPixels(previewed, committed)).toBeGreaterThan(5_000);
		expect(countDifferingPixels(await canvas.capture(), committed)).toBe(0);
	}, 240_000);

	it("should show the stored shapes in a mesh that is edited from inside", async () => {
		const canvas = await openCanvas();
		const document = createShiftedMeshDocument();
		const render = (editingScopeStack: FrameRequest["editingScopeStack"]) => {
			canvas.render({
				viewport: view(0, 0, 1),
				document,
				strategy: "full",
				changedElements: NO_CHANGES,
				editingScopeStack,
			});
			return canvas.capture();
		};

		const outside = await render([]);
		const inside = await render([{ kind: "element", id: "mesh" }]);

		// The child is stored on the left, and the cage moves it to the right.
		expect(isInked(outside, -150, 0)).toBe(false);
		expect(isInked(outside, 150, 0)).toBe(true);
		expect(isInked(inside, -150, 0)).toBe(true);
	}, 240_000);

	it("should ask for a render for each text that loads, however slow another is", async () => {
		const view = await openView();
		const { renderer } = view;
		const textRenderer = renderer.getTextRenderer();
		if (!textRenderer) throw new Error("Expected a text renderer");
		const layOut = textRenderer.textElementToPaths.bind(textRenderer);
		let releaseSlow = () => {};
		const slow = new Promise<void>((resolve) => {
			releaseSlow = resolve;
		});
		vi.spyOn(textRenderer, "textElementToPaths").mockImplementation(
			async (element, ...rest) => {
				if (element.id === "slow") await slow;
				return layOut(element, ...rest);
			},
		);
		const requested = vi.fn();
		renderer.callbacks.onRequestRender = requested;
		const slowText = textElement("slow", "■");
		await view.draw(documentOf([slowText]), []);
		const document = documentOf([slowText, textElement("fast", "■")]);
		requested.mockClear();
		await view.draw(document, ["fast"]);

		await vi.waitFor(() => expect(requested).toHaveBeenCalled());

		releaseSlow();
	});
});

/**
 * A partial redraw (dirty-rect re-render + restore of the rest from the
 * composite cache) must be invisible in the output: the frame has to equal a
 * from-scratch full render of the same document. Runs on the interactive
 * frame path (RenderOrchestrator.render), the only path where partial
 * redraws engage.
 */
describe("partial redraw idempotency", () => {
	it("should render a tracked single-element edit identical to a full render, via the partial path", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createTwoSquareDocument(0), NO_CHANGES);
			await device.queue.onSubmittedWorkDone();
		}

		// Move the edited rect: its old region must be restored to background
		// and its new region drawn — both inside the dirty rect.
		partialPasses.count = 0;
		renderFrame(renderer, createTwoSquareDocument(120), {
			upserted: new Set([EDITED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresentedPixels(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(fresh.renderer, createTwoSquareDocument(120), NO_CHANGES);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresentedPixels(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countVisiblyDifferentPixels(
			partialPixels,
			referencePixels,
		);
		if (differing > 0) logDiffBBox(partialPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should repaint the artboard background inside the dirty rect of a partial redraw", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);

		for (let i = 0; i < 3; i++) {
			renderFrame(
				renderer,
				withArtboard(createTwoSquareDocument(0)),
				NO_CHANGES,
			);
			await device.queue.onSubmittedWorkDone();
		}

		partialPasses.count = 0;
		renderFrame(renderer, withArtboard(createTwoSquareDocument(120)), {
			upserted: new Set([EDITED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresentedPixels(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(
			fresh.renderer,
			withArtboard(createTwoSquareDocument(120)),
			NO_CHANGES,
		);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresentedPixels(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countVisiblyDifferentPixels(
			partialPixels,
			referencePixels,
		);
		if (differing > 0) logDiffBBox(partialPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should render a tracked element deletion identical to a full render, via the partial path", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createTwoSquareDocument(0), NO_CHANGES);
			await device.queue.onSubmittedWorkDone();
		}

		// Remove the rect: its pixels must return to background. The document no
		// longer knows the element, so the dirty rect comes purely from the
		// last-drawn bounds.
		partialPasses.count = 0;
		renderFrame(
			renderer,
			removeElement(createTwoSquareDocument(0), EDITED_ID),
			{
				upserted: new Set(),
				deleted: new Set([EDITED_ID]),
			},
		);
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresentedPixels(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(
			fresh.renderer,
			removeElement(createTwoSquareDocument(0), EDITED_ID),
			NO_CHANGES,
		);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresentedPixels(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countVisiblyDifferentPixels(
			partialPixels,
			referencePixels,
		);
		if (differing > 0) logDiffBBox(partialPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should render a tracked clip-path edit identical to a full render", async () => {
		// A clip-path edit changes the OWNER group's pixels, which the changed
		// element's own bounds cannot cover — the partial path must fall back,
		// and the targeted mask invalidation must drop the stale mask texture.
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createClipDocument(120), NO_CHANGES);
			await device.queue.onSubmittedWorkDone();
		}
		// Shrink the clip rect in place: content between the old and new clip
		// edges must disappear.
		renderFrame(renderer, createClipDocument(40), {
			upserted: new Set([CLIP_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresentedPixels(renderer, canvas);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(fresh.renderer, createClipDocument(40), NO_CHANGES);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresentedPixels(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countVisiblyDifferentPixels(
			editedPixels,
			referencePixels,
		);
		if (differing > 0) logDiffBBox(editedPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should render a pan-blit frame identical to a full render at the panned viewport", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const blitPasses = trackPassLabel(device, "Store To Canvas");

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createTwoSquareDocument(0), NO_CHANGES);
			await device.queue.onSubmittedWorkDone();
		}
		// First pan falls through (content frames bake only the viewport) and
		// re-centers the store; the second pan must blit from it.
		renderPan(renderer, createTwoSquareDocument(0), 100);
		await device.queue.onSubmittedWorkDone();
		blitPasses.count = 0;
		renderPan(renderer, createTwoSquareDocument(0), 140);
		await device.queue.onSubmittedWorkDone();
		const blitPixels = await capturePresentedPixels(renderer, canvas);
		expect(blitPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		fresh.renderer.render(
			getTestCanvas(fresh.renderer),
			{
				viewport: { ...BASE_VIEWPORT, x: 140 },
				document: createTwoSquareDocument(0),
				strategy: "full",
				changedElements: NO_CHANGES,
			},
			{},
		);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresentedPixels(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countVisiblyDifferentPixels(blitPixels, referencePixels);
		if (differing > 0) logDiffBBox(blitPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);
});

/**
 * A filtered child of a clip group is baked when the clip group first draws
 * it. That bake must cover only the visible part of the child, as a bake of
 * a top-level element does.
 */
describe("filtered child of a clip group", () => {
	it("should bake only around the visible part of a child far larger than the view", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const elementBake = trackLargestTextureSide(device, "Surface");

		renderFrame(renderer, createLargeClipDocument(3000), NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		const pixels = await capturePresentedPixels(renderer, canvas);

		expect(elementBake.side).toBeGreaterThan(0);
		expect(elementBake.side).toBeLessThan(VIEW_WIDTH * 2);
		const center = ((VIEW_HEIGHT / 2) * VIEW_WIDTH + VIEW_WIDTH / 2) * 4;
		expect(pixels[center + 1]).toBe(204);
	}, 240_000);
});

/**
 * A clip group of green squares spanning ±160, clipped by a ±80 rect that has
 * a black fill and a 10 px black stroke.
 *
 *   x:  0       inside the clip: the green content, never the clip fill
 *   x: 83       past the clip edge, inside the stroke: black
 *   x: 120      past the stroke: the content is clipped away
 */
describe("clip path stroke", () => {
	it.each([
		["a single child drawn inline", 1],
		["several children drawn into the group bake", 2],
	])(
		"should draw the stroke over %s, uncut by the clip",
		async (_, childCount) => {
			const pixels = await renderPresented(
				createStrokedClipDocument(childCount),
			);

			expect(pixels[presentedIndex(0, 0) + 1]).toBe(204);
			expect(pixels[presentedIndex(83, 0) + 1]).toBeLessThan(40);
			expect(pixels[presentedIndex(120, 0) + 1]).not.toBe(204);
			expect(pixels[presentedIndex(120, 0) + 1]).toBeGreaterThan(200);
		},
		240_000,
	);

	it.each([
		["outside", 87, 77],
		["inside", 73, 83],
	] as const)(
		"should place a stroke aligned %s on that side of the clip edge",
		async (align, onStroke, offStroke) => {
			const doc = createStrokedClipDocument(1);
			(doc.objects[CLIP_ID] as Path).filters = [stroke(10, align)];

			const pixels = await renderPresented(doc);

			expect(pixels[presentedIndex(onStroke, 0) + 1]).toBeLessThan(40);
			expect(pixels[presentedIndex(offStroke, 0) + 1]).toBeGreaterThan(200);
		},
		240_000,
	);

	it("should draw the stroke of a moved clip group where the group was moved to", async () => {
		// The children sit 1000 to the left in the group's space, and the group
		// moves them back, so the clip group lands where the other cases do.
		const doc = createStrokedClipDocument(1);
		(doc.objects["clipped-0"] as Path).segments = rectSegments(
			-1160,
			-840,
			-160,
			160,
		);
		(doc.objects[CLIP_ID] as Path).segments = rectSegments(
			-1080,
			-920,
			-80,
			80,
		);
		(doc.objects[CLIP_GROUP_ID] as Group).transform = {
			...createDefaultTransform(),
			x: 1000,
		};

		const pixels = await renderPresented(doc);

		expect(pixels[presentedIndex(0, 0) + 1]).toBe(204);
		expect(pixels[presentedIndex(83, 0) + 1]).toBeLessThan(40);
	}, 240_000);

	it("should draw the stroke while the clip group is being edited", async () => {
		const pixels = await renderEditedGroup(
			createStrokedClipDocument(1),
			CLIP_GROUP_ID,
		);

		expect(pixels[presentedIndex(83, 0) + 1]).toBeLessThan(40);
	}, 240_000);

	it("should cut the stroke with the clip of an enclosing clip group", async () => {
		const doc = createStrokedClipDocument(1);
		const outerClip: Path = {
			...(doc.objects[CLIP_ID] as Path),
			id: "outer-clip-rect",
			segments: rectSegments(-82, 82, -82, 82),
			filters: [],
		};
		const outerGroup: Group = {
			id: "outer-clip-group",
			type: "group",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			childIds: [CLIP_GROUP_ID, outerClip.id],
			clipPathId: outerClip.id,
		};
		doc.objects[outerClip.id] = outerClip;
		doc.objects[outerGroup.id] = outerGroup;
		expectLayer(layerNodeAt(doc, 0)).elementIds = [outerGroup.id];

		const pixels = await renderPresented(doc);

		expect(pixels[presentedIndex(81, 0) + 1]).toBeLessThan(40);
		expect(pixels[presentedIndex(84, 0) + 1]).toBeGreaterThan(200);
	}, 240_000);
});

/**
 * Two red squares, each with an inverted mask that hides a white square at
 * its middle.
 *
 *   x: -130 .. -70   left owner  (y -30..30), mask content x -110..-90
 *   x:   70 .. 130   right owner (y -30..30), mask content x   90..110
 */
describe("object masks", () => {
	it("should hide what each mask covers when the masks are drawn in one pass", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const batchPasses = trackPassLabel(
			device,
			"Clip Mask Appearance Batch [2]",
		);

		renderFrame(renderer, createObjectMaskDocument(false), NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		const pixels = await capturePresentedPixels(renderer, canvas);

		expect(batchPasses.count).toBe(1);
		// The presented frame is BGRA.
		const redness = (x: number, y: number) => {
			const i = (y * VIEW_WIDTH + x) * 4;
			return pixels[i + 2] - pixels[i + 1];
		};
		for (const ownerCenterX of [300, 500]) {
			expect(redness(ownerCenterX, 300)).toBeLessThan(40);
			expect(redness(ownerCenterX - 25, 275)).toBeGreaterThan(150);
		}
	}, 240_000);

	it("should not run the filters of mask content while its mask stays cached", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const blurPasses = trackPassLabel(device, "Blur Filter Pass");
		const doc = createObjectMaskDocument(true);

		renderFrame(renderer, doc, NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		const bakedPixels = await capturePresentedPixels(renderer, canvas);
		expect(blurPasses.count).toBeGreaterThan(0);

		blurPasses.count = 0;
		renderFrame(renderer, doc, NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		const cachedPixels = await capturePresentedPixels(renderer, canvas);

		expect(blurPasses.count).toBe(0);
		expect(countVisiblyDifferentPixels(cachedPixels, bakedPixels)).toBe(0);
	}, 240_000);

	it("should keep a glass solid that is only mask content off the canvas while its mask stays cached", async () => {
		const renderFrames = async (doc: Document): Promise<Uint8Array> => {
			const { renderer, canvas } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("no GPU device");
			// The first frame bakes the mask, the later ones serve it cached.
			for (let frame = 0; frame < 4; frame++) {
				renderFrame(renderer, doc, NO_CHANGES);
				await device.queue.onSubmittedWorkDone();
			}
			return capturePresentedPixels(renderer, canvas);
		};

		const masked = await renderFrames(createGlassMaskDocument(true));
		const unmasked = await renderFrames(createGlassMaskDocument(false));

		expect(countVisiblyDifferentPixels(masked, unmasked)).toBe(0);
	}, 240_000);
});

/**
 * Editing a group dims the document and redraws the group's children at full
 * opacity over it.
 *
 *   x: -50 .. 50    tilted glass solid (y -50..50), the group's back child
 *   x: -10 .. 10    red square (y -10..10), the group's front child
 */
describe("editing scope isolation", () => {
	it("should keep a front child out of the backdrop a glass child refracts", async () => {
		const withFront = await renderEditedGroup(createGlassGroupDocument(true));
		const withoutFront = await renderEditedGroup(
			createGlassGroupDocument(false),
		);

		// The glass interior, clear of the red square by a few pixels. The
		// tilted solid refracts the backdrop from off to the side, so a dimmed
		// copy of the square beneath it would show up in this ring.
		let differing = 0;
		let compared = 0;
		for (let y = 265; y < 335; y++) {
			for (let x = 365; x < 435; x++) {
				if (x >= 386 && x < 414 && y >= 286 && y < 314) continue;
				const i = (y * VIEW_WIDTH + x) * 4;
				compared++;
				for (let c = 0; c < 4; c++) {
					if (Math.abs(withFront[i + c] - withoutFront[i + c]) > 6) {
						differing++;
						break;
					}
				}
			}
		}
		expect((differing / compared) * 100).toBeLessThan(1);
	});

	it("should not paint the children of an edited guide group", async () => {
		const frame = await renderEditedGroup(
			createGuideGroupDocument(),
			GUIDE_GROUP_ID,
		);

		// The middle of the red square, well inside the outline the overlay
		// draws for it. The presented frame is BGRA.
		const i = ((VIEW_HEIGHT / 2) * VIEW_WIDTH + VIEW_WIDTH / 2) * 4;
		expect(frame[i + 2] - frame[i + 1]).toBeLessThan(40);
	});

	it("should draw a stroke preview in an edited group at full strength", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const preview: Path = {
			id: "stroke-preview",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: rectSegments(-60, 60, -60, 60),
			filters: [fill({ r: 0.9, g: 0.1, b: 0.1, a: 1 })],
		};
		renderer.render(
			getTestCanvas(renderer),
			{
				viewport: BASE_VIEWPORT,
				document: createScopeGroupDocument(),
				strategy: "full",
				changedElements: NO_CHANGES,
				editingScopeStack: [{ kind: "element", id: SCOPE_GROUP_ID }],
				transientElements: new Map([
					[
						preview.id,
						{ layerId: "layer-1", element: preview, inEditingScope: true },
					],
				]),
			},
			{},
		);
		await device.queue.onSubmittedWorkDone();
		const frame = await capturePresentedPixels(renderer, canvas);

		// The middle of the preview square. A dimmed copy blends toward the
		// background and loses most of its red-over-green margin.
		const i = presentedIndex(0, 0);
		expect(frame[i + 2] - frame[i + 1]).toBeGreaterThan(150);
	});

	it.each([
		["in a layer", []],
		["in a blurred group", [blur(10)]],
	])("should leave out an element %s while an editor view stands in for it", async (_, groupFilters) => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const document = createIsolatedSquareDocument(groupFilters);
		const readRedness = async (
			isolatedEdit: FrameRequest["isolatedEdit"],
		): Promise<number> => {
			renderer.render(
				getTestCanvas(renderer),
				{
					viewport: BASE_VIEWPORT,
					document,
					strategy: "full",
					changedElements: NO_CHANGES,
					isolatedEdit,
				},
				{},
			);
			await device.queue.onSubmittedWorkDone();
			const frame = await capturePresentedPixels(renderer, canvas);
			const i = presentedIndex(0, 0);
			return frame[i + 2] - frame[i + 1];
		};

		// The bakes of the plain document show the element.
		expect(await readRedness(null)).toBeGreaterThan(150);
		expect(
			await readRedness({
				elementId: EDITED_ID,
				editorView: {
					id: "editor-view",
					type: "custom",
					customType: "test/view",
					opacity: 1,
					blendMode: "normal",
					transform: createDefaultTransform(),
					x: 0,
					y: 0,
					width: 100,
					height: 100,
					data: {},
				},
			}),
		).toBe(0);
		expect(await readRedness(null)).toBeGreaterThan(150);
	});
});

/**
 * A fill that carries its own filter is baked at the document's raster scale,
 * so its bake outlives a zoom and is dropped when its element changes.
 */
describe("fill with its own filter", () => {
	it("should not run the fill's filter again when only the zoom changes", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const blurPasses = trackPassLabel(device, "Blur Filter Pass");
		const doc = createSoftFillDocument(2, 100);

		renderZoomed(renderer, doc, 1);
		await device.queue.onSubmittedWorkDone();
		expect(blurPasses.count).toBeGreaterThan(0);

		blurPasses.count = 0;
		renderZoomed(renderer, doc, 0.5);
		await device.queue.onSubmittedWorkDone();
		const zoomedPixels = await capturePresentedPixels(renderer, canvas);

		expect(blurPasses.count).toBe(0);
		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countVisiblyDifferentPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw a group's filtered child as a first frame does after a zoom", async () => {
		const doc = createSoftContentGroupDocument();

		const zoomedPixels = await renderZoomsPresented(doc, [1, 0.5]);

		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countVisiblyDifferentPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw a clipped fill as a first frame does after a zoom", async () => {
		const doc = createClippedSoftFillDocument();

		const zoomedPixels = await renderZoomsPresented(doc, [1, 0.5]);

		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countVisiblyDifferentPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw the new blur after the filter's radius changes", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const edited = createSoftFillDocument(24, 100);

		renderFrame(renderer, createSoftFillDocument(8, 100), NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		renderFrame(renderer, edited, {
			upserted: new Set([BLURRED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresentedPixels(renderer, canvas);

		const firstFramePixels = await renderPresented(edited);
		expect(countVisiblyDifferentPixels(editedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw the new outline after the path's shape changes", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const edited = createSoftFillDocument(8, 160);

		renderFrame(renderer, createSoftFillDocument(8, 100), NO_CHANGES);
		await device.queue.onSubmittedWorkDone();
		renderFrame(renderer, edited, {
			upserted: new Set([BLURRED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresentedPixels(renderer, canvas);

		const firstFramePixels = await renderPresented(edited);
		expect(countVisiblyDifferentPixels(editedPixels, firstFramePixels)).toBe(0);
	}, 240_000);
});

describe("filter bakes left stale by a zoom", () => {
	it("should replace them by redrawing only where they were drawn", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);
		const followUps: string[] = [];
		renderer.callbacks.onRequestRender = () => followUps.push("whole store");
		renderer.callbacks.onRequestPartialRender = () => followUps.push("partial");
		const doc = createSoftStripStacksDocument();
		const firstFramePixels = await renderZoomsPresented(doc, [4]);

		renderSettle(renderer, doc, 1, "viewportSettle");
		await device.queue.onSubmittedWorkDone();
		renderSettle(renderer, doc, 4, "viewportSettle");
		await device.queue.onSubmittedWorkDone();
		const stalePixels = await capturePresentedPixels(renderer, canvas);
		expect(followUps).toEqual(["partial"]);
		expect(
			countVisiblyDifferentPixels(stalePixels, firstFramePixels),
		).toBeGreaterThan(0);

		partialPasses.count = 0;
		for (let drawn = 0; drawn < followUps.length && drawn < 20; drawn++) {
			if (followUps[drawn] === "whole store")
				renderer.invalidateDocumentCache();
			renderSettle(renderer, doc, 4, "overlayOnly");
			await device.queue.onSubmittedWorkDone();
		}
		const settledPixels = await capturePresentedPixels(renderer, canvas);

		expect(followUps.length).toBeLessThan(20);
		expect(followUps).not.toContain("whole store");
		expect(partialPasses.count).toBeGreaterThan(0);
		const differing = countVisiblyDifferentPixels(
			settledPixels,
			firstFramePixels,
		);
		if (differing > 0) logDiffBBox(settledPixels, firstFramePixels);
		expect(differing).toBe(0);
	}, 240_000);
});

// Helpers

interface TestCanvas {
	readonly render: (request: FrameRequest) => void;
	readonly draw: (
		document: Document,
		viewport: Viewport,
		strategy: FrameRequest["strategy"],
		changedIds?: readonly string[],
	) => Promise<void>;
	/** How many passes have drawn the document so far. */
	readonly countScenePasses: () => number;
	/** Draw the frame after a gesture, and every frame the canvas asks for.
	 *  Returns the bytes of filter bakes that each frame kept or destroyed,
	 *  whichever is more. */
	readonly settle: (
		document: Document,
		viewport: Viewport,
	) => Promise<number[]>;
	/** Bytes of filter bakes that were destroyed since the last call. */
	readonly takeDestroyedBytes: () => number;
	readonly capture: () => Promise<Uint8Array>;
}

async function openCanvas(gpuCacheBudgetBytes?: number): Promise<TestCanvas> {
	const { renderer, canvas } = await createTestRenderer({
		pixelRatio: PIXEL_RATIO,
		gpuCacheBudgetBytes,
	});
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	let followUps = 0;
	let keptBytes = 0;
	let destroyedBytes = 0;
	const createTexture = device.createTexture.bind(device);
	device.createTexture = (descriptor) => {
		const texture = createTexture(descriptor);
		if (descriptor.label === "Kept Filter Bake") {
			const bytes =
				texture.width *
				texture.height *
				(texture.format === "rgba16float" ? 8 : 4);
			const destroy = texture.destroy.bind(texture);
			texture.destroy = () => {
				destroyedBytes += bytes;
				destroy();
			};
			keptBytes += bytes;
		}
		return texture;
	};
	let scenePasses = 0;
	const createEncoder = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = (descriptor) => {
		const encoder = createEncoder(descriptor);
		const beginRenderPass = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = (options) => {
			if (options.label?.startsWith("Scene RenderPass")) scenePasses++;
			return beginRenderPass(options);
		};
		return encoder;
	};
	renderer.callbacks.onRequestRender = () => {
		renderer.invalidateDocumentCache();
		followUps++;
	};
	renderer.callbacks.onRequestPartialRender = () => {
		followUps++;
	};
	const render = (request: FrameRequest) => {
		renderer.render(getTestCanvas(renderer), request, {});
	};
	const draw: TestCanvas["draw"] = async (
		document,
		viewport,
		strategy,
		changedIds = [],
	) => {
		render({
			viewport,
			document,
			strategy,
			changedElements: { ...NO_CHANGES, upserted: new Set(changedIds) },
		});
		await device.queue.onSubmittedWorkDone();
	};
	return {
		render,
		draw,
		countScenePasses: () => scenePasses,
		takeDestroyedBytes: () => {
			const bytes = destroyedBytes;
			destroyedBytes = 0;
			return bytes;
		},
		settle: async (document, viewport) => {
			followUps = 0;
			const replacedBytesByFrame: number[] = [];
			const drawCounted = async (strategy: FrameRequest["strategy"]) => {
				keptBytes = 0;
				destroyedBytes = 0;
				await draw(document, viewport, strategy);
				replacedBytesByFrame.push(Math.max(keptBytes, destroyedBytes));
			};
			await drawCounted("viewportSettle");
			for (let drawn = 0; drawn < followUps; drawn++) {
				if (drawn >= MAX_FOLLOW_UPS) throw new Error("never settled");
				await drawCounted("overlayOnly");
			}
			return replacedBytesByFrame;
		},
		capture: () => {
			return capturePresentedPixels(renderer, canvas);
		},
	};
}

async function expectSingleRender(
	canvas: TestCanvas,
	document: Document,
	viewport: Viewport,
): Promise<void> {
	const settled = await canvas.capture();
	const fresh = await openCanvas();
	await fresh.draw(document, viewport, "full");
	const reference = await fresh.capture();
	expect(countInkedPixels(reference)).toBeGreaterThan(0);
	expect(countDifferingPixels(settled, reference)).toBe(0);
}

function view(x: number, y: number, zoom: number): Viewport {
	return { x, y, zoom, rotation: 0 };
}

/** Plain, blurred, blended, and backdrop-reading elements that overlap. */
function createDocument(editedX = 0, groupX = 0): Document {
	const document = createDefaultDocument("presenter-convergence");
	const layer = createDefaultLayer("layer-1", "Layer");
	const back = rect("back", [-350, 350, -200, 200], {
		r: 0.9,
		g: 0.8,
		b: 0.3,
		a: 1,
	});
	const edited = rect(
		EDITED_ID,
		[-200, -80, -60, 60],
		{ r: 0.1, g: 0.3, b: 0.8, a: 1 },
		[filter("blur", { radius: 12 })],
	);
	edited.transform.x = editedX;
	const child = rect("child", [-20, 90, -90, 30], {
		r: 0.8,
		g: 0.1,
		b: 0.1,
		a: 1,
	});
	const blurredChild = rect(
		"blurred-child",
		[40, 140, -20, 100],
		{ r: 0.1, g: 0.6, b: 0.2, a: 1 },
		[filter("blur", { radius: 6 })],
	);
	const group: Group = {
		id: GROUP_ID,
		type: "group",
		opacity: 0.7,
		blendMode: "multiply",
		transform: { ...createDefaultTransform(), x: groupX },
		childIds: [child.id, blurredChild.id],
	};
	const pane = rect(
		"pane",
		[-120, 200, -30, 30],
		{ r: 1, g: 1, b: 1, a: 0.2 },
		[{ ...filter("blur", { radius: 10 }), applyToBackdrop: true }],
	);
	for (const element of [back, edited, child, blurredChild, group, pane]) {
		document.objects[element.id] = element;
	}
	layer.elementIds.push(back.id, edited.id, group.id, pane.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A group of elements that need more than a draw into the open pass, over a
 *  plain one. `hiddenId` is not visible. */
function createVisibilityDocument(hiddenId?: string): Document {
	const document = createDefaultDocument("presenter-visibility");
	const layer = createDefaultLayer("layer-1", "Layer");
	const back = rect("back", [-350, 350, -200, 200], {
		r: 0.9,
		g: 0.8,
		b: 0.3,
		a: 1,
	});
	const blue = { r: 0.1, g: 0.3, b: 0.8, a: 1 };
	const green = { r: 0.1, g: 0.6, b: 0.2, a: 1 };
	const shared = {
		opacity: 1,
		blendMode: "normal" as const,
		transform: createDefaultTransform(),
	};
	const elements: Document["objects"][string][] = [
		back,
		rect("blurred", [-300, -200, 50, 150], blue, [
			filter("blur", { radius: 12 }),
		]),
		{ ...rect("blended", [-220, -120, 20, 120], green), blendMode: "multiply" },
		{
			...rect("masked", [-60, 60, 20, 140], blue),
			mask: { elementIds: ["mask"] },
		},
		rect("mask", [-30, 30, 40, 160], { r: 1, g: 1, b: 1, a: 1 }),
		{
			...shared,
			id: "clip-group",
			type: "group",
			clipPathId: "clip",
			childIds: ["clipped", "other-clipped", "clip"],
		},
		rect("clipped", [100, 220, 20, 140], blue),
		rect("other-clipped", [160, 280, 60, 180], green),
		rect("clip", [140, 240, 40, 160], blue),
		{
			...shared,
			id: "repeat",
			type: "repeat",
			sourceIds: ["copied"],
			mode: "grid",
			grid: { width: 200, height: 100, spacingX: 60, spacingY: 60 },
			radial: {
				count: 1,
				radius: 0,
				startAngle: 0,
				sweep: Math.PI * 2,
				rotateInstances: true,
			},
			mirror: { axisAngle: 0, offset: 0 },
		},
		rect("copied", [-100, -60, -140, -100], green),
		{
			...shared,
			id: "container",
			type: "group",
			childIds: ["blurred", "blended", "masked", "clip-group", "repeat"],
		},
	];
	for (const element of elements) {
		document.objects[element.id] =
			element.id === hiddenId ? { ...element, visible: false } : element;
	}
	layer.elementIds.push("back", "container");
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A group whose filter cannot be cut to the view, around a blurred child.
 *  Each bake alone takes most of what one frame may replace. */
function createNestedBakeDocument(): Document {
	return createFilteredGroupDocument("presenter-nested-bakes", [
		rect("child", [-700, 700, -500, 500], { r: 0.2, g: 0.5, b: 0.9, a: 1 }, [
			filter("blur", { radius: 12 }),
		]),
	]);
}

/** Children whose bakes together pass the budget, each far below it. */
function createCrowdedBakeDocument(): Document {
	return createFilteredGroupDocument(
		"presenter-crowded-bakes",
		Array.from({ length: 24 }, (_, index) => {
			const x = -360 + (index % 6) * 60;
			const y = -260 + Math.floor(index / 6) * 60;
			return rect(
				`child-${index}`,
				[x, x + 400, y, y + 300],
				{ r: index / 24, g: 0.5, b: 0.9, a: 1 },
				[filter("blur", { radius: 12 })],
			);
		}),
	);
}

/** Blurred bars that reach far past every view, so that their bakes are cut. */
function createWideBakeDocument(): Document {
	const document = createDefaultDocument("presenter-wide-bakes");
	const layer = createDefaultLayer("layer-1", "Layer");
	for (let index = 0; index < 8; index++) {
		const y = -240 + index * 40;
		const bar = rect(
			`bar-${index}`,
			[-20_000, 20_000, y, y + 200],
			{ r: index / 8, g: 0.5, b: 0.9, a: 1 },
			[filter("blur", { radius: 12 })],
		);
		document.objects[bar.id] = bar;
		layer.elementIds.push(bar.id);
	}
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** Columns that do not touch, each a stack of blurred rects. Four of them lie
 *  around every x of `centers`. */
function createColumnBakeDocument(centers: readonly number[] = [0]): Document {
	const document = createDefaultDocument("presenter-column-bakes");
	const layer = createDefaultLayer("layer-1", "Layer");
	for (let index = 0; index < centers.length * 40; index++) {
		const column = Math.floor(index / 10);
		const x = centers[Math.floor(column / 4)] - 380 + (column % 4) * 200;
		const y = -280 + (index % 10) * 4;
		const bar = rect(
			`bar-${index}`,
			[x, x + 130, y, y + 500],
			{ r: (index % 40) / 40, g: 0.5, b: 0.9, a: 1 },
			[filter("blur", { radius: 6 })],
		);
		document.objects[bar.id] = bar;
		layer.elementIds.push(bar.id);
	}
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A group over `children` with a filter that always bakes the whole group. */
function createFilteredGroupDocument(
	id: string,
	children: readonly Path[],
): Document {
	const document = createDefaultDocument(id);
	const layer = createDefaultLayer("layer-1", "Layer");
	const group: Group = {
		id: GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: children.map((child) => child.id),
		filters: [
			createDefaultContentAppearance(),
			filter("hk:turbulence", {
				scale: 100,
				octaves: 4,
				seed: 42,
				displacementX: 30,
				displacementY: 30,
				displacementMode: "cartesian",
				edgeMode: "wrap",
				opacity: 0,
			}),
		],
	};
	for (const element of [...children, group])
		document.objects[element.id] = element;
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A square stored at x -200..-100, in a cage that puts it 300 further right. */
function createShiftedMeshDocument(): Document {
	const document = createDefaultDocument("presenter-edited-mesh");
	const layer = createDefaultLayer("layer-1", "Layer");
	const child = rect("child", [-200, -100, -50, 50], {
		r: 0.8,
		g: 0.1,
		b: 0.1,
		a: 1,
	});
	const mesh: MeshArtObject = {
		id: "mesh",
		type: "mesh",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [child.id],
		vertices: [
			{ x: 100, y: -50, src: { x: -200, y: -50 }, handles: {} },
			{ x: 200, y: -50, src: { x: -100, y: -50 }, handles: {} },
			{ x: 200, y: 50, src: { x: -100, y: 50 }, handles: {} },
			{ x: 100, y: 50, src: { x: -200, y: 50 }, handles: {} },
		],
		faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
	};
	for (const element of [child, mesh]) document.objects[element.id] = element;
	layer.elementIds.push(mesh.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** The outline through the middles of the sides of a rect. */
function createDiamond({ segments }: Path): PathSegment[] {
	const corners = segments.map(({ end }) => end);
	const middles = corners.map((corner, index) => {
		const next = corners[(index + 1) % corners.length];
		return { x: (corner.x + next.x) / 2, y: (corner.y + next.y) / 2 };
	});
	return segments.map((segment, index) => ({
		...segment,
		start: index === 0 ? middles.at(-1) : undefined,
		end: middles[index],
	}));
}

/** Whether the pixel at a world point has little green, as nothing but the drawn
 *  elements does. */
function isInked(pixels: Uint8Array, x: number, y: number): boolean {
	const column = CANVAS_WIDTH / 2 + x * PIXEL_RATIO;
	const row = CANVAS_HEIGHT / 2 - y * PIXEL_RATIO;
	const index = (row * CANVAS_WIDTH + column) * 4;
	return pixels[index + 1] < 128;
}

function rect(
	id: string,
	[minX, maxX, minY, maxY]: readonly [number, number, number, number],
	color: RawRGBA,
	filters: Filter[] = [],
): Path {
	const corners = [
		{ x: minX, y: maxY },
		{ x: maxX, y: maxY },
		{ x: maxX, y: minY },
		{ x: minX, y: minY },
	];
	const segments = corners.map(
		(corner, index): PathSegment => ({
			start: index === 0 ? corner : undefined,
			cp1: { x: 0, y: 0 },
			cp2: { x: 0, y: 0 },
			end: corners[(index + 1) % corners.length],
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: index === 0,
			isClosed: index === corners.length - 1,
		}),
	);
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments,
		filters: [
			filter("fill", {
				fill: { type: "solid", color: { type: "rgb", ...color } },
			}),
			...filters,
		],
	};
}

function filter(processor: string, params: Record<string, unknown>): Filter {
	return {
		uid: `${processor}-1`,
		processor,
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: { version: "1", params },
	};
}

function countDifferingPixels(a: Uint8Array, b: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < a.length; i += 4) {
		if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
			count++;
		}
	}
	return count;
}

function countInkedPixels(pixels: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if (pixels[i] !== pixels[0] || pixels[i + 2] !== pixels[2]) count++;
	}
	return count;
}

function renderFrame(
	renderer: TestRenderer,
	doc: Document,
	changedElements: ChangedElements,
	editingScopeStack?: EditingScope[],
): void {
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: BASE_VIEWPORT,
			document: doc,
			strategy: "full",
			changedElements,
			editingScopeStack,
		},
		{},
	);
}

/** Render with a group as the editing scope and read the frame back. */
async function renderEditedGroup(
	doc: Document,
	groupId = GLASS_GROUP_ID,
): Promise<Uint8Array> {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	// The glass solid bakes asynchronously, so the first frame can miss it.
	for (let frame = 0; frame < 2; frame++) {
		renderFrame(renderer, doc, NO_CHANGES, [{ kind: "element", id: groupId }]);
		await device.queue.onSubmittedWorkDone();
	}
	return capturePresentedPixels(renderer, canvas);
}

function renderPan(renderer: TestRenderer, doc: Document, x: number): void {
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: { ...BASE_VIEWPORT, x },
			document: doc,
			strategy: "viewportBlit",
			changedElements: NO_CHANGES,
		},
		{},
	);
}

function renderZoomed(
	renderer: TestRenderer,
	doc: Document,
	zoom: number,
): void {
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: { ...BASE_VIEWPORT, zoom },
			document: doc,
			strategy: "full",
			changedElements: NO_CHANGES,
		},
		{},
	);
}

/** Render a frame no document change asked for: the one that ends a zoom
 *  gesture, or a follow-up the renderer requested. */
function renderSettle(
	renderer: TestRenderer,
	doc: Document,
	zoom: number,
	strategy: "viewportSettle" | "overlayOnly",
): void {
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: { ...BASE_VIEWPORT, zoom },
			document: doc,
			strategy,
			changedElements: NO_CHANGES,
		},
		{},
	);
}

/** Render `doc` once on a fresh renderer and read the presented frame back. */
async function renderPresented(doc: Document): Promise<Uint8Array> {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	renderFrame(renderer, doc, NO_CHANGES);
	await device.queue.onSubmittedWorkDone();
	return capturePresentedPixels(renderer, canvas);
}

/** Render `doc` at each zoom in turn on a fresh renderer and read the last
 *  frame back. */
async function renderZoomsPresented(
	doc: Document,
	zooms: number[],
): Promise<Uint8Array> {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	for (const zoom of zooms) {
		renderZoomed(renderer, doc, zoom);
		await device.queue.onSubmittedWorkDone();
	}
	return capturePresentedPixels(renderer, canvas);
}

/** Byte offset of the presented pixel at world (`x`, `y`) under
 *  BASE_VIEWPORT. */
function presentedIndex(x: number, y: number): number {
	return (
		(Math.round(VIEW_HEIGHT / 2 - y) * VIEW_WIDTH +
			Math.round(VIEW_WIDTH / 2 + x)) *
		4
	);
}

/** Counts prebuf passes rendered under a partial-redraw scissor. */
function trackPartialPasses(device: GPUDevice): { count: number } {
	return trackPassLabel(device, "Scene RenderPass (partial)");
}

/** Counts render passes with an exact label — activation proof for a path. */
function trackPassLabel(device: GPUDevice, label: string): { count: number } {
	const counter = { count: 0 };
	const originalCreate = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = ((descriptor?: GPUCommandEncoderDescriptor) => {
		const encoder = originalCreate(descriptor);
		const originalBegin = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = ((desc: GPURenderPassDescriptor) => {
			if (desc.label === label) {
				counter.count++;
			}
			return originalBegin(desc);
		}) as typeof encoder.beginRenderPass;
		return encoder;
	}) as typeof device.createCommandEncoder;
	return counter;
}

/** Longest side of any texture created with an exact label. */
function trackLargestTextureSide(
	device: GPUDevice,
	label: string,
): { side: number } {
	const largest = { side: 0 };
	const originalCreate = device.createTexture.bind(device);
	device.createTexture = ((descriptor: GPUTextureDescriptor) => {
		if (descriptor.label === label) {
			const { width, height } = descriptor.size as GPUExtent3DDict;
			largest.side = Math.max(largest.side, width, height ?? 1);
		}
		return originalCreate(descriptor);
	}) as typeof device.createTexture;
	return largest;
}

/** Debug aid: where do the two frames disagree (canvas px, y down)? */
function logDiffBBox(a: Uint8Array, b: Uint8Array): void {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (let y = 0; y < VIEW_HEIGHT; y++) {
		for (let x = 0; x < VIEW_WIDTH; x++) {
			const i = (y * VIEW_WIDTH + x) * 4;
			if (
				Math.abs(a[i] - b[i]) > 1 ||
				Math.abs(a[i + 1] - b[i + 1]) > 1 ||
				Math.abs(a[i + 2] - b[i + 2]) > 1 ||
				Math.abs(a[i + 3] - b[i + 3]) > 1
			) {
				minX = Math.min(minX, x);
				minY = Math.min(minY, y);
				maxX = Math.max(maxX, x);
				maxY = Math.max(maxY, y);
			}
		}
	}
	console.log(
		`[partial-debug] diff bbox: x=${minX}..${maxX} y=${minY}..${maxY}`,
	);
}

function countVisiblyDifferentPixels(a: Uint8Array, b: Uint8Array): number {
	let differing = 0;
	for (let i = 0; i < a.length; i += 4) {
		if (
			Math.abs(a[i] - b[i]) > 1 ||
			Math.abs(a[i + 1] - b[i + 1]) > 1 ||
			Math.abs(a[i + 2] - b[i + 2]) > 1 ||
			Math.abs(a[i + 3] - b[i + 3]) > 1
		) {
			differing++;
		}
	}
	return differing;
}

/** Immutable removal of one element from the document. */
function removeElement(doc: Document, id: string): Document {
	const objects = { ...doc.objects };
	delete objects[id];
	return {
		...doc,
		objects,
		...flatLayerList(
			listTopLevelLayerNodes(doc).map((layer) => ({
				...layer,
				elementIds: expectLayer(layer).elementIds.filter(
					(elementId) => elementId !== id,
				),
			})),
		),
	};
}

/** The document placed on one artboard that covers every element. */
function withArtboard(doc: Document): Document {
	return {
		...doc,
		artboards: [
			{
				id: "artboard-1",
				name: "Artboard",
				x: 0,
				y: 0,
				width: 640,
				height: 400,
			},
		],
	};
}

/** A clip group: a red rect clipped by a rect whose half-extent is
 *  `clipHalfExtent` — editing the extent reshapes the clip in place. */
function createClipDocument(clipHalfExtent: number): Document {
	const document = createDefaultDocument("partial-redraw-clip");
	const layer = createDefaultLayer("layer-1", "Layer");
	const content: Path = {
		id: EDITED_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-160, 160, -160, 160),
		filters: [fill({ r: 0.8, g: 0.1, b: 0.1, a: 1 })],
	};
	const clipPath: Path = {
		id: CLIP_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(
			-clipHalfExtent,
			clipHalfExtent,
			-clipHalfExtent,
			clipHalfExtent,
		),
		filters: [fill({ r: 0, g: 0, b: 0, a: 1 })],
	};
	const group: Group = {
		id: CLIP_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [content.id],
		clipPathId: clipPath.id,
	};
	document.objects[content.id] = content;
	document.objects[clipPath.id] = clipPath;
	document.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A clip group of `childCount` green squares spanning ±160, clipped by a
 *  ±80 rect with a black fill and a 10 px black stroke. */
function createStrokedClipDocument(childCount: number): Document {
	const document = createDefaultDocument("clip-path-stroke");
	const layer = createDefaultLayer("layer-1", "Layer");
	const children = Array.from(
		{ length: childCount },
		(_, index): Path => ({
			id: `clipped-${index}`,
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: rectSegments(-160, 160, -160, 160),
			filters: [fill({ r: 0.1, g: 0.8, b: 0.1, a: 1 })],
		}),
	);
	const clipPath: Path = {
		id: CLIP_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-80, 80, -80, 80),
		filters: [fill({ r: 0, g: 0, b: 0, a: 1 }), stroke(10)],
	};
	const group: Group = {
		id: CLIP_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [...children.map((child) => child.id), clipPath.id],
		clipPathId: clipPath.id,
	};
	for (const object of [...children, clipPath, group]) {
		document.objects[object.id] = object;
	}
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A clip group whose clip rect and two green children all span
 *  ±`halfExtent`. One child is blurred. Two clipped children keep the group
 *  off the inline mask path, so it draws them into its own bake. */
function createLargeClipDocument(halfExtent: number): Document {
	const document = createDefaultDocument("clip-group-child-filter");
	const layer = createDefaultLayer("layer-1", "Layer");
	const square = (id: string): Path => ({
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-halfExtent, halfExtent, -halfExtent, halfExtent),
		filters: [fill({ r: 0.1, g: 0.8, b: 0.1, a: 1 })],
	});
	const plain = square(STATIC_ID);
	const blurred = square(BLURRED_ID);
	blurred.filters = [...(blurred.filters ?? []), blur(8)];
	const clipPath = square(CLIP_ID);
	const group: Group = {
		id: CLIP_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [plain.id, blurred.id],
		clipPathId: clipPath.id,
	};
	for (const object of [plain, blurred, clipPath, group]) {
		document.objects[object.id] = object;
	}
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** Two red squares at x = ±100, each hidden at its middle by an inverted
 *  mask whose content is a white square. */
function createObjectMaskDocument(blurMaskContent: boolean): Document {
	const document = createDefaultDocument("object-masks");
	const layer = createDefaultLayer("layer-1", "Layer");
	for (const [index, centerX] of [-100, 100].entries()) {
		const content: Path = {
			id: `mask-content-${index}`,
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: rectSegments(centerX - 10, centerX + 10, -10, 10),
			filters: [
				fill({ r: 1, g: 1, b: 1, a: 1 }),
				...(blurMaskContent ? [blur(2)] : []),
			],
		};
		const owner: Path = {
			id: `mask-owner-${index}`,
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: rectSegments(centerX - 30, centerX + 30, -30, 30),
			filters: [fill({ r: 0.8, g: 0.1, b: 0.1, a: 1 })],
			mask: { elementIds: [content.id], inverted: true },
		};
		document.objects[content.id] = content;
		document.objects[owner.id] = owner;
		layer.elementIds.push(owner.id);
	}
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/**
 * A blue backdrop under the canvas center, and a red square left of it.
 * With `withMask`, the red square carries an inverted mask whose content is
 * a glass solid over the backdrop, away from the square, so the mask hides
 * nothing of it.
 *
 *   x: -150 .. -90   red square (y -30..30), the mask's owner
 *   x:  -70 ..  70   blue backdrop (y -70..70)
 *   x:  -50 ..  50   glass solid (y -50..50), mask content only
 */
function createGlassMaskDocument(withMask: boolean): Document {
	const document = createDefaultDocument("glass-mask-content");
	const layer = createDefaultLayer("layer-1", "Layer");
	const rect = (id: string, segments: PathSegment[], color: RawRGBA): Path => ({
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments,
		filters: [fill(color)],
	});
	const backdrop = rect("backdrop", rectSegments(-70, 70, -70, 70), {
		r: 0.1,
		g: 0.2,
		b: 0.7,
		a: 1,
	});
	const glass = rect("glass", rectSegments(-50, 50, -50, 50), {
		r: 0.8,
		g: 0.8,
		b: 0.8,
		a: 0.25,
	});
	glass.filters = [...(glass.filters ?? []), glassExtrude()];
	const owner = rect("mask-owner", rectSegments(-150, -90, -30, 30), {
		r: 0.8,
		g: 0.1,
		b: 0.1,
		a: 1,
	});
	if (withMask) owner.mask = { elementIds: [glass.id], inverted: true };
	for (const element of [backdrop, glass, owner]) {
		document.objects[element.id] = element;
	}
	layer.elementIds.push(backdrop.id, owner.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** Two plain rects; `editedOffsetX` moves one of them. */
function createTwoSquareDocument(editedOffsetX: number): Document {
	const document = createDefaultDocument("partial-redraw-idempotency");
	const layer = createDefaultLayer("layer-1", "Layer");
	const staticRect: Path = {
		id: STATIC_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-260, -140, -60, 60),
		filters: [fill({ r: 0.1, g: 0.3, b: 0.8, a: 1 })],
	};
	const editedRect: Path = {
		id: EDITED_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: { ...createDefaultTransform(), x: editedOffsetX },
		segments: rectSegments(-60, 60, -60, 60),
		filters: [fill({ r: 0.8, g: 0.1, b: 0.1, a: 1 })],
	};
	document.objects[staticRect.id] = staticRect;
	document.objects[editedRect.id] = editedRect;
	layer.elementIds.push(staticRect.id, editedRect.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A blue backdrop under a group holding a tilted glass solid and, when
 *  `withFront`, a red square in front of it. */
function createGlassGroupDocument(withFront: boolean): Document {
	const document = createDefaultDocument("editing-scope-glass");
	const layer = createDefaultLayer("layer-1", "Layer");
	const rect = (id: string, segments: PathSegment[], color: RawRGBA): Path => ({
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments,
		filters: [fill(color)],
	});
	const backdrop = rect("backdrop", rectSegments(-70, 10, -150, 150), {
		r: 0.1,
		g: 0.2,
		b: 0.7,
		a: 1,
	});
	const glass = rect("glass", rectSegments(-50, 50, -50, 50), {
		r: 0.8,
		g: 0.8,
		b: 0.8,
		a: 0.25,
	});
	glass.filters = [...(glass.filters ?? []), glassExtrude()];
	const front = rect("front", rectSegments(-10, 10, -10, 10), {
		r: 0.9,
		g: 0.1,
		b: 0.1,
		a: 1,
	});
	const group: Group = {
		id: GLASS_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: withFront ? [glass.id, front.id] : [glass.id],
	};
	for (const element of [backdrop, glass, front, group]) {
		document.objects[element.id] = element;
	}
	layer.elementIds.push(backdrop.id, group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A guide group holding a red square around the canvas center. */
function createGuideGroupDocument(): Document {
	const document = createDefaultDocument("editing-scope-guide");
	const layer = createDefaultLayer("layer-1", "Layer");
	const square: Path = {
		id: "guide-child",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-60, 60, -60, 60),
		filters: [fill({ r: 0.9, g: 0.1, b: 0.1, a: 1 })],
	};
	const group: Group = {
		id: GUIDE_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		isGuide: true,
		childIds: [square.id],
	};
	document.objects[square.id] = square;
	document.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A group holding a blue square left of the canvas center, to edit as the
 *  scope while a preview is drawn at the center. */
function createScopeGroupDocument(): Document {
	const document = createDefaultDocument("editing-scope-preview");
	const layer = createDefaultLayer("layer-1", "Layer");
	const square: Path = {
		id: "scope-child",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-260, -140, -60, 60),
		filters: [fill({ r: 0.1, g: 0.3, b: 0.8, a: 1 })],
	};
	const group: Group = {
		id: SCOPE_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [square.id],
	};
	document.objects[square.id] = square;
	document.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A red square at the origin, inside a group when that has filters. */
function createIsolatedSquareDocument(groupFilters: Filter[]): Document {
	const document = createDefaultDocument("isolated-square");
	const layer = createDefaultLayer("layer-1", "Layer");
	const square: Path = {
		id: EDITED_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-60, 60, -60, 60),
		filters: [fill({ r: 0.9, g: 0.1, b: 0.1, a: 1 })],
	};
	document.objects[square.id] = square;
	if (groupFilters.length > 0) {
		document.objects[GROUP_ID] = {
			id: GROUP_ID,
			type: "group",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			childIds: [square.id],
			filters: [createDefaultContentAppearance(), ...groupFilters],
		} satisfies Group;
	}
	layer.elementIds.push(groupFilters.length > 0 ? GROUP_ID : square.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A red rect, `halfWidth` wide to each side, whose fill carries a blur. */
function createSoftFillPath(radius: number, halfWidth: number): Path {
	return {
		id: BLURRED_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-halfWidth, halfWidth, -50, 50),
		filters: [
			{ ...fill({ r: 1, g: 0, b: 0, a: 1 }), subFilters: [blur(radius)] },
		],
	};
}

function createSoftFillDocument(radius: number, halfWidth: number): Document {
	const document = createDefaultDocument("soft-fill");
	const layer = createDefaultLayer("layer-1", "Layer");
	const path = createSoftFillPath(radius, halfWidth);
	document.objects[path.id] = path;
	layer.elementIds.push(path.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/**
 * Two stacks of wide strips, each strip blurred as a whole element. A strip
 * reaches far past the view at zoom 4, so re-baking them all for that zoom
 * is more than one frame re-bakes, while the two stacks together cover a
 * small part of what the frame draws.
 */
function createSoftStripStacksDocument(): Document {
	const document = createDefaultDocument("soft-strip-stacks");
	const layer = createDefaultLayer("layer-1", "Layer");
	for (let index = 0; index < 48; index++) {
		const centerY = index % 2 === 0 ? 45 : -45;
		const path: Path = {
			id: `strip-${index}`,
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: rectSegments(-600, 600, centerY - 15, centerY + 15),
			filters: [fill({ r: 1, g: 0, b: 0, a: 0.5 }), blur(1)],
		};
		document.objects[path.id] = path;
		layer.elementIds.push(path.id);
	}
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** A group whose content appearance carries a blur, around a red rect that
 *  is blurred as a whole element. */
function createSoftContentGroupDocument(): Document {
	const document = createDefaultDocument("soft-content-group");
	const layer = createDefaultLayer("layer-1", "Layer");
	const child: Path = {
		id: BLURRED_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-100, 100, -50, 50),
		filters: [fill({ r: 1, g: 0, b: 0, a: 1 }), blur(6)],
	};
	const group: Group = {
		id: CONTENT_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [child.id],
		filters: [
			{
				...createDefaultContentAppearance(),
				subFilters: [{ ...blur(4), uid: "blur-2" }],
			},
		],
	};
	document.objects[child.id] = child;
	document.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

/** The soft fill inside a clip group whose clip path cuts off its right
 *  half. */
function createClippedSoftFillDocument(): Document {
	const document = createDefaultDocument("clipped-soft-fill");
	const layer = createDefaultLayer("layer-1", "Layer");
	const path = createSoftFillPath(8, 100);
	const clipPath: Path = {
		id: CLIP_ID,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: rectSegments(-140, 0, -90, 90),
	};
	const group: Group = {
		id: CLIP_GROUP_ID,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		childIds: [path.id],
		clipPathId: clipPath.id,
	};
	for (const object of [path, clipPath, group]) {
		document.objects[object.id] = object;
	}
	layer.elementIds.push(group.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

function glassExtrude(): Extrude3DAppearance {
	return {
		uid: "glass-extrude",
		processor: "extrude3d",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				depth: 40,
				rotationDeg: [20, -35, 0],
				perspective: 20,
				material: {
					shading: "lambert",
					lightDir: [0, 0, 1],
					refraction: 1.5,
					blur: 6,
				},
			},
		},
	};
}

function blur(radius: number): Filter {
	return {
		uid: "blur-1",
		processor: "blur",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { radius } },
	};
}

function fill(color: RawRGBA): FillAppearance {
	return {
		uid: "fill-1",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: { type: "solid", color: { type: "rgb", ...color } },
			},
		},
	};
}

function stroke(width: number, align?: StrokeAlign): StrokeAppearance {
	return {
		uid: "stroke-1",
		processor: "stroke",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
				},
				brushSettings: createStrokeBrushSettings(
					width,
					align && {
						lineCap: "butt",
						lineJoin: "miter",
						miterLimit: 4,
						align,
					},
				),
			},
		},
	};
}

function rectSegments(
	minX: number,
	maxX: number,
	minY: number,
	maxY: number,
): PathSegment[] {
	const points = [
		{ x: minX, y: maxY },
		{ x: maxX, y: maxY },
		{ x: maxX, y: minY },
		{ x: minX, y: minY },
	];
	return points.map((point, index) => ({
		start: index === 0 ? point : undefined,
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: points[(index + 1) % points.length],
		startPressure: 1,
		endPressure: 1,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: index === 0,
		isClosed: index === points.length - 1,
	}));
}

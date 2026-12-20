import { describe, expect, it } from "vitest";
import type { EditingScope } from "../../document/editingScope";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
	createStrokeBrushSettings,
} from "../../document/factory";
import {
	createDefaultContentAppearance,
	type Document,
	type Extrude3DAppearance,
	type FillAppearance,
	type Filter,
	type Group,
	type Path,
	type PathSegment,
	type RawRGBA,
	type StrokeAlign,
	type StrokeAppearance,
	type Viewport,
} from "../../schema";
import {
	expectLayer,
	flatLayerList,
	layerNodeAt,
	listTopLevelLayerNodes,
} from "../../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
} from "../../testUtils/visualRegression";
import type { CanvasTarget } from "../CanvasTarget";
import type { RenderOrchestrator } from "../RenderOrchestrator";
import type { ChangedElements } from "../types";

const CANVAS_WIDTH = 800;
const CANVAS_HEIGHT = 600;
const STATIC_ID = "static-rect";
const EDITED_ID = "edited-rect";
const CLIP_ID = "clip-rect";
const CLIP_GROUP_ID = "clip-group";
const BLURRED_ID = "blurred-rect";
const GLASS_GROUP_ID = "glass-group";
const GUIDE_GROUP_ID = "guide-group";
const SCOPE_GROUP_ID = "scope-group";
const CONTENT_GROUP_ID = "content-group";
const UNCHANGED: ChangedElements = { upserted: new Set(), deleted: new Set() };
const BASE_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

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
			renderFrame(renderer, createDocument(0), UNCHANGED);
			await device.queue.onSubmittedWorkDone();
		}

		// Move the edited rect: its old region must be restored to background
		// and its new region drawn — both inside the dirty rect.
		partialPasses.count = 0;
		renderFrame(renderer, createDocument(120), {
			upserted: new Set([EDITED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresented(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(fresh.renderer, createDocument(120), UNCHANGED);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresented(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countDifferingPixels(partialPixels, referencePixels);
		if (differing > 0) logDiffBBox(partialPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should repaint the artboard background inside the dirty rect of a partial redraw", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, withArtboard(createDocument(0)), UNCHANGED);
			await device.queue.onSubmittedWorkDone();
		}

		partialPasses.count = 0;
		renderFrame(renderer, withArtboard(createDocument(120)), {
			upserted: new Set([EDITED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresented(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(fresh.renderer, withArtboard(createDocument(120)), UNCHANGED);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresented(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countDifferingPixels(partialPixels, referencePixels);
		if (differing > 0) logDiffBBox(partialPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should render a tracked element deletion identical to a full render, via the partial path", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createDocument(0), UNCHANGED);
			await device.queue.onSubmittedWorkDone();
		}

		// Remove the rect: its pixels must return to background. The document no
		// longer knows the element, so the dirty rect comes purely from the
		// last-drawn bounds.
		partialPasses.count = 0;
		renderFrame(renderer, removeElement(createDocument(0), EDITED_ID), {
			upserted: new Set(),
			deleted: new Set([EDITED_ID]),
		});
		await device.queue.onSubmittedWorkDone();
		const partialPixels = await capturePresented(renderer, canvas);
		expect(partialPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(
			fresh.renderer,
			removeElement(createDocument(0), EDITED_ID),
			UNCHANGED,
		);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresented(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countDifferingPixels(partialPixels, referencePixels);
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
			renderFrame(renderer, createClipDocument(120), UNCHANGED);
			await device.queue.onSubmittedWorkDone();
		}
		// Shrink the clip rect in place: content between the old and new clip
		// edges must disappear.
		renderFrame(renderer, createClipDocument(40), {
			upserted: new Set([CLIP_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresented(renderer, canvas);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		renderFrame(fresh.renderer, createClipDocument(40), UNCHANGED);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresented(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countDifferingPixels(editedPixels, referencePixels);
		if (differing > 0) logDiffBBox(editedPixels, referencePixels);
		expect(differing).toBe(0);
	}, 240_000);

	it("should render a pan-blit frame identical to a full render at the panned viewport", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const blitPasses = trackPassLabel(device, "Viewport Blit Pass");

		for (let i = 0; i < 3; i++) {
			renderFrame(renderer, createDocument(0), UNCHANGED);
			await device.queue.onSubmittedWorkDone();
		}
		// First pan falls through (content frames bake only the viewport) and
		// re-centers the store; the second pan must blit from it.
		renderPan(renderer, createDocument(0), 100);
		await device.queue.onSubmittedWorkDone();
		blitPasses.count = 0;
		renderPan(renderer, createDocument(0), 140);
		await device.queue.onSubmittedWorkDone();
		const blitPixels = await capturePresented(renderer, canvas);
		expect(blitPasses.count).toBeGreaterThan(0);

		const fresh = await createTestRenderer();
		const freshDevice = fresh.renderer.getDevice();
		if (!freshDevice) throw new Error("no GPU device");
		fresh.renderer.render(
			{
				viewport: { ...BASE_VIEWPORT, x: 140 },
				document: createDocument(0),
				strategy: "full",
				changedElements: UNCHANGED,
			},
			{},
		);
		await freshDevice.queue.onSubmittedWorkDone();
		const referencePixels = await capturePresented(
			fresh.renderer,
			fresh.canvas,
		);

		const differing = countDifferingPixels(blitPixels, referencePixels);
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
		const elementBake = trackLargestTextureSide(
			device,
			"Offscreen Element Texture",
		);

		renderFrame(renderer, createLargeClipDocument(3000), UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		const pixels = await capturePresented(renderer, canvas);

		expect(elementBake.side).toBeGreaterThan(0);
		expect(elementBake.side).toBeLessThan(CANVAS_WIDTH * 2);
		const center = ((CANVAS_HEIGHT / 2) * CANVAS_WIDTH + CANVAS_WIDTH / 2) * 4;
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

		renderFrame(renderer, createObjectMaskDocument(false), UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		const pixels = await capturePresented(renderer, canvas);

		expect(batchPasses.count).toBe(1);
		// The presented frame is BGRA.
		const redness = (x: number, y: number) => {
			const i = (y * CANVAS_WIDTH + x) * 4;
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
		const blurPasses = trackPassLabel(device, "Blur Filter Pass (Horizontal)");
		const doc = createObjectMaskDocument(true);

		renderFrame(renderer, doc, UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		const bakedPixels = await capturePresented(renderer, canvas);
		expect(blurPasses.count).toBeGreaterThan(0);

		blurPasses.count = 0;
		renderFrame(renderer, doc, UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		const cachedPixels = await capturePresented(renderer, canvas);

		expect(blurPasses.count).toBe(0);
		expect(countDifferingPixels(cachedPixels, bakedPixels)).toBe(0);
	}, 240_000);

	it("should keep a glass solid that is only mask content off the canvas while its mask stays cached", async () => {
		const renderFrames = async (doc: Document): Promise<Uint8Array> => {
			const { renderer, canvas } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("no GPU device");
			// The first frame bakes the mask, the later ones serve it cached.
			for (let frame = 0; frame < 4; frame++) {
				renderFrame(renderer, doc, UNCHANGED);
				await device.queue.onSubmittedWorkDone();
			}
			return capturePresented(renderer, canvas);
		};

		const masked = await renderFrames(createGlassMaskDocument(true));
		const unmasked = await renderFrames(createGlassMaskDocument(false));

		expect(countDifferingPixels(masked, unmasked)).toBe(0);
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
				const i = (y * CANVAS_WIDTH + x) * 4;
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
		const i = ((CANVAS_HEIGHT / 2) * CANVAS_WIDTH + CANVAS_WIDTH / 2) * 4;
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
			{
				viewport: BASE_VIEWPORT,
				document: createScopeGroupDocument(),
				strategy: "full",
				changedElements: UNCHANGED,
				editingScopeStack: [{ kind: "element", id: SCOPE_GROUP_ID }],
				transientElements: new Map([
					[preview.id, { layerId: "layer-1", element: preview }],
				]),
			},
			{},
		);
		await device.queue.onSubmittedWorkDone();
		const frame = await capturePresented(renderer, canvas);

		// The middle of the preview square. A dimmed copy blends toward the
		// background and loses most of its red-over-green margin.
		const i = presentedIndex(0, 0);
		expect(frame[i + 2] - frame[i + 1]).toBeGreaterThan(150);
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
		const blurPasses = trackPassLabel(device, "Blur Filter Pass (Horizontal)");
		const doc = createSoftFillDocument(2, 100);

		renderZoomed(renderer, doc, 1);
		await device.queue.onSubmittedWorkDone();
		expect(blurPasses.count).toBeGreaterThan(0);

		blurPasses.count = 0;
		renderZoomed(renderer, doc, 0.5);
		await device.queue.onSubmittedWorkDone();
		const zoomedPixels = await capturePresented(renderer, canvas);

		expect(blurPasses.count).toBe(0);
		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countDifferingPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw a group's filtered child as a first frame does after a zoom", async () => {
		const doc = createSoftContentGroupDocument();

		const zoomedPixels = await renderZoomsPresented(doc, [1, 0.5]);

		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countDifferingPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw a clipped fill as a first frame does after a zoom", async () => {
		const doc = createClippedSoftFillDocument();

		const zoomedPixels = await renderZoomsPresented(doc, [1, 0.5]);

		const firstFramePixels = await renderZoomsPresented(doc, [0.5]);
		expect(countDifferingPixels(zoomedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw the new blur after the filter's radius changes", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const edited = createSoftFillDocument(24, 100);

		renderFrame(renderer, createSoftFillDocument(8, 100), UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		renderFrame(renderer, edited, {
			upserted: new Set([BLURRED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresented(renderer, canvas);

		const firstFramePixels = await renderPresented(edited);
		expect(countDifferingPixels(editedPixels, firstFramePixels)).toBe(0);
	}, 240_000);

	it("should draw the new outline after the path's shape changes", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const edited = createSoftFillDocument(8, 160);

		renderFrame(renderer, createSoftFillDocument(8, 100), UNCHANGED);
		await device.queue.onSubmittedWorkDone();
		renderFrame(renderer, edited, {
			upserted: new Set([BLURRED_ID]),
			deleted: new Set(),
		});
		await device.queue.onSubmittedWorkDone();
		const editedPixels = await capturePresented(renderer, canvas);

		const firstFramePixels = await renderPresented(edited);
		expect(countDifferingPixels(editedPixels, firstFramePixels)).toBe(0);
	}, 240_000);
});

describe("filter bakes left stale by a zoom", () => {
	it("should replace them by redrawing only where they were drawn, then draw the whole store once", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const partialPasses = trackPartialPasses(device);
		const followUps: string[] = [];
		renderer.setOnRequestRender(() => followUps.push("whole store"));
		renderer.setOnRequestPartialRender(() => followUps.push("partial"));
		const doc = createSoftStripStacksDocument();
		const firstFramePixels = await renderZoomsPresented(doc, [4]);

		renderSettle(renderer, doc, 1, "viewportSettle");
		await device.queue.onSubmittedWorkDone();
		renderSettle(renderer, doc, 4, "viewportSettle");
		await device.queue.onSubmittedWorkDone();
		const stalePixels = await capturePresented(renderer, canvas);
		expect(followUps).toEqual(["partial"]);
		expect(countDifferingPixels(stalePixels, firstFramePixels)).toBeGreaterThan(
			0,
		);

		partialPasses.count = 0;
		for (let drawn = 0; drawn < followUps.length && drawn < 20; drawn++) {
			if (followUps[drawn] === "whole store")
				renderer.invalidateDocumentCache();
			renderSettle(renderer, doc, 4, "overlayOnly");
			await device.queue.onSubmittedWorkDone();
		}
		const settledPixels = await capturePresented(renderer, canvas);

		expect(followUps.indexOf("whole store")).toBe(followUps.length - 1);
		expect(partialPasses.count).toBeGreaterThan(0);
		const differing = countDifferingPixels(settledPixels, firstFramePixels);
		if (differing > 0) logDiffBBox(settledPixels, firstFramePixels);
		expect(differing).toBe(0);
	}, 240_000);
});

// Helpers

function renderFrame(
	renderer: RenderOrchestrator,
	doc: Document,
	changedElements: ChangedElements,
	editingScopeStack?: EditingScope[],
): void {
	renderer.render(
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
		renderFrame(renderer, doc, UNCHANGED, [{ kind: "element", id: groupId }]);
		await device.queue.onSubmittedWorkDone();
	}
	return capturePresented(renderer, canvas);
}

function renderPan(
	renderer: RenderOrchestrator,
	doc: Document,
	x: number,
): void {
	renderer.render(
		{
			viewport: { ...BASE_VIEWPORT, x },
			document: doc,
			strategy: "viewportBlit",
			changedElements: UNCHANGED,
		},
		{},
	);
}

function renderZoomed(
	renderer: RenderOrchestrator,
	doc: Document,
	zoom: number,
): void {
	renderer.render(
		{
			viewport: { ...BASE_VIEWPORT, zoom },
			document: doc,
			strategy: "full",
			changedElements: UNCHANGED,
		},
		{},
	);
}

/** Render a frame no document change asked for: the one that ends a zoom
 *  gesture, or a follow-up the renderer requested. */
function renderSettle(
	renderer: RenderOrchestrator,
	doc: Document,
	zoom: number,
	strategy: "viewportSettle" | "overlayOnly",
): void {
	renderer.render(
		{
			viewport: { ...BASE_VIEWPORT, zoom },
			document: doc,
			strategy,
			changedElements: UNCHANGED,
		},
		{},
	);
}

/** Read back the simulated swapchain texture the frame presented to. */
async function capturePresented(
	renderer: RenderOrchestrator,
	canvas: CanvasTarget,
): Promise<Uint8Array> {
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	const texture = (
		canvas as unknown as { _context: GPUCanvasContext }
	)._context.getCurrentTexture();
	return captureTexturePixels(device, texture, CANVAS_WIDTH, CANVAS_HEIGHT);
}

/** Render `doc` once on a fresh renderer and read the presented frame back. */
async function renderPresented(doc: Document): Promise<Uint8Array> {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	renderFrame(renderer, doc, UNCHANGED);
	await device.queue.onSubmittedWorkDone();
	return capturePresented(renderer, canvas);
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
	return capturePresented(renderer, canvas);
}

/** Byte offset of the presented pixel at world (`x`, `y`) under
 *  BASE_VIEWPORT. */
function presentedIndex(x: number, y: number): number {
	return (
		(Math.round(CANVAS_HEIGHT / 2 - y) * CANVAS_WIDTH +
			Math.round(CANVAS_WIDTH / 2 + x)) *
		4
	);
}

/** Counts prebuf passes rendered under a partial-redraw scissor. */
function trackPartialPasses(device: GPUDevice): { count: number } {
	return trackPassLabel(device, "Canvas Layer Prebuf Pass (partial)");
}

/** Counts render passes with an exact label — activation proof for a path. */
function trackPassLabel(device: GPUDevice, label: string): { count: number } {
	const counter = { count: 0 };
	const originalCreate = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = ((descriptor?: GPUCommandEncoderDescriptor) => {
		const encoder = originalCreate(descriptor);
		const originalBegin = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = ((desc: GPURenderPassDescriptor) => {
			if (desc.label === label) counter.count++;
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
	for (let y = 0; y < CANVAS_HEIGHT; y++) {
		for (let x = 0; x < CANVAS_WIDTH; x++) {
			const i = (y * CANVAS_WIDTH + x) * 4;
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

function countDifferingPixels(a: Uint8Array, b: Uint8Array): number {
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
function createDocument(editedOffsetX: number): Document {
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
	for (let index = 0; index < 16; index++) {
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

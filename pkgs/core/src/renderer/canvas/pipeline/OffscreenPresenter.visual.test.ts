import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
	createArtboard,
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
	createRepeatObject,
	createStrokeBrushSettings,
} from "../../../document/factory";
import {
	type Document,
	type EmbeddedFile,
	type Extrude3DAppearance,
	type FillAppearance,
	type Filter,
	type Group,
	generateUid,
	type ImageObject,
	type Path,
	type PathSegment,
	type StrokeAppearance,
	type Viewport,
} from "../../../schema";
import { flatLayerList } from "../../../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
	renderWithViewport,
} from "../../../testUtils/visualRegression";
import type { RenderOrchestrator } from "../../RenderOrchestrator";
import type { ChangedElements } from "../../types";

// A group-level pre-filter (3d-rotate) must survive the offscreen route that
// a raster post filter forces the group through: the deformation propagates
// into pre-rasterized children and the plan bounds cover the deformed extent.
// Regression for "group 3d-rotate is dropped and clipped at the flat bbox
// once a raster filter is added".

describe("Group 3d-rotate with raster post filter", () => {
	it("should bake the group-level pre-filter into the offscreen texture", async () => {
		const box = await renderGroupAndMeasure([rotate3d(0, 0, 45), blur(2)]);
		// Flat 200×100 rect rotated 45° covers ~212×212; without the fix the
		// group renders flat (200×100).
		expect(box.height).toBeGreaterThan(180);
		expect(box.width).toBeGreaterThan(200);
	});

	it("should keep the perspective silhouette when a blur post filter is added", async () => {
		const box = await renderGroupAndMeasure([rotate3d(55, 0, 0), blur(2)]);
		// rotateX squashes the rect to a ~252×60 trapezoid; without the fix the
		// group renders flat (200×100).
		expect(box.width).toBeGreaterThan(230);
		expect(box.height).toBeLessThan(90);
	});

	it("should keep spray scatter around the deformed silhouette", async () => {
		const box = await renderGroupAndMeasure([rotate3d(55, 0, 0), spraying(30)]);
		// The ~252×60 trapezoid must gain visible scatter on every side
		// (measured 293×125 unclipped) instead of being cut at the plan bounds.
		expect(box.width).toBeGreaterThan(270);
		expect(box.height).toBeGreaterThan(110);
	});

	it("should cover the deformed extent when the group itself is transformed", async () => {
		const box = await renderGroupAndMeasure([rotate3d(55, 0, 0), blur(2)], {
			...createDefaultTransform(),
			x: 60,
			y: -30,
			scaleX: 1.5,
			scaleY: 1.5,
		});
		// The trapezoid scales to ~378×90 at the moved position. Without
		// composing the group transform into the deformed plan bounds the
		// texture ends at ~348 drawable width, clipping the right flare.
		expect(box.width).toBeGreaterThan(350);
		expect(box.height).toBeLessThan(120);
	});
});

describe("Group child atlas masking", () => {
	it("keeps the intersection of inherited silhouette and object appearance masks", async () => {
		const box = await renderAtlasMaskedGroupAndMeasure();

		expect(box.width).toBeGreaterThanOrEqual(55);
		expect(box.width).toBeLessThanOrEqual(65);
		expect(box.height).toBeGreaterThanOrEqual(55);
		expect(box.height).toBeLessThanOrEqual(65);
	});

	it("applies all five nested clip masks", async () => {
		const box = await renderNestedAtlasMaskedGroupAndMeasure();

		expect(box.width).toBeGreaterThanOrEqual(70);
		expect(box.width).toBeLessThanOrEqual(80);
		expect(box.height).toBeGreaterThanOrEqual(55);
		expect(box.height).toBeLessThanOrEqual(65);
	});
});

describe("Top-level atlas masking", () => {
	it("applies the object mask after the path blur", async () => {
		const box = await renderTopLevelAtlasMaskedPathAndMeasure();

		expect(box.width).toBeGreaterThanOrEqual(55);
		expect(box.width).toBeLessThanOrEqual(65);
		expect(box.height).toBeGreaterThanOrEqual(55);
		expect(box.height).toBeLessThanOrEqual(65);
	});

	it("applies the object mask before multiply compositing", async () => {
		const box = await renderTopLevelAtlasMaskedPathAndMeasure("multiply");

		expect(box.width).toBeGreaterThanOrEqual(55);
		expect(box.width).toBeLessThanOrEqual(65);
		expect(box.height).toBeGreaterThanOrEqual(55);
		expect(box.height).toBeLessThanOrEqual(65);
	});

	it("draws a repeat inside the object mask, placed in the owner's frame", async () => {
		const pixels = await renderRepeatMaskedOwner();

		// The mirrored pair sits at owner-local x = ±80; the owner is shifted
		// +100, so the copies land on screen x = 420 and 580, and the gap
		// between them stays masked.
		expect(isRed(pixels, 420, 300)).toBe(true);
		expect(isRed(pixels, 580, 300)).toBe(true);
		expect(isRed(pixels, 500, 300)).toBe(false);
	});

	// A viewport-driven frame bakes the whole margined store, so an owner
	// outside the viewport is drawn in that frame too. Its mask must be built
	// for the store as well, or the pan that blits it into view shows it
	// unmasked.
	it.each([
		["a flat owner", false],
		["a glass extrude owner", true],
	])(
		"keeps the object mask on %s baked in the store margin and panned into view",
		async (_name, glass) => {
			const pixels = await renderMarginMaskedOwnerPannedIntoView(glass);

			// Screen columns of the owner at the panned viewport: the mask keeps
			// the left half (670..720) and hides the right half (720..770). The
			// mask edge itself is sampled bilinearly, so a few columns are skipped.
			expect(countNonBackdrop(pixels, 670, 716)).toBeGreaterThan(0);
			expect(countNonBackdrop(pixels, 724, 770)).toBe(0);
		},
		240_000,
	);
});

describe("Clip group child post filters", () => {
	// The child of an inline clip group is masked in applyPostMasks before its
	// own (draw-time) filter plan runs; masking an unfiltered bake there would
	// leave the child's blur out of the frame entirely.
	it("keeps a child's blur inside a single-child clip group", async () => {
		const row = await renderClippedBlurredChildAndSampleRow();
		expect(row.soft).toBeGreaterThan(10);
	});

	it("still clips the blurred child", async () => {
		const row = await renderClippedBlurredChildAndSampleRow();
		expect(row.pastClip).toBe(0);
	});
});

describe("Offscreen pixel alignment", () => {
	it("keeps edges crisp through nested clip groups with fractional bounds", async () => {
		// Each offscreen bake snaps to the target's pixel grid; without that a
		// 0.37px clip offset blurs the content edge by ~2px per nesting level.
		const gray = await renderNestedFractionalClipsAndMeasureEdge();
		expect(gray).toBe(0);
	});

	it("keeps edges crisp through nested clip groups on screen at a zoom below 1", async () => {
		// An on-screen clip group bakes at the viewport zoom; a bake at the next
		// power of two resampled down to the screen blurs the content edge.
		const gray = await renderNestedFractionalClipsOnScreenAndMeasureEdge(0.6);
		expect(gray).toBe(0);
	});
});

describe("Clip groups that share an edge", () => {
	it("leaves no line of the backdrop along the edge", async () => {
		// At this zoom the edge falls inside a pixel, so each clip shape covers
		// part of the pixels on it.
		const lightest = await renderAbuttingClipsAndMeasureSeam(1.7);
		expect(lightest).toBeLessThanOrEqual(12);
	});
});

describe("Clip groups are not isolated", () => {
	it("multiplies a nested clip group's child against the document beneath", async () => {
		const { inside, outside } = await renderNestedClipMultiplyAndSample();
		// Blue × red under multiply is black; a composited (isolated) group would
		// leave the child blue.
		expect(inside[0]).toBeLessThan(20);
		expect(inside[2]).toBeLessThan(20);
		// The nested clip still cuts the child: past its clip the red shows.
		expect(outside[0]).toBeGreaterThan(235);
		expect(outside[2]).toBeLessThan(20);
	});

	it("still clips an image inside a blended group nested in clip groups", async () => {
		// A screen-blended group composites as one layer, so its own bake must
		// carry the inherited clips: the wide image inside must not paint past
		// the inner clip.
		const { inside, outside } = await renderNestedClipMultiplyAndSample(
			1,
			"screen",
			"image",
		);
		expect(inside[0]).toBeGreaterThan(235);
		expect(inside[2]).toBeGreaterThan(235);
		expect(outside[0]).toBeGreaterThan(235);
		expect(outside[2]).toBeLessThan(20);
	});

	it("keeps that behaviour when the clip group is drawn inside an offscreen bake", async () => {
		// The enclosing group's opacity forces an offscreen bake; the multiply
		// child must still see the red rect drawn earlier in that bake. Black at
		// half opacity over white reads mid-grey; blue would keep a high blue.
		const { inside } = await renderNestedClipMultiplyAndSample(0.5);
		expect(inside[0]).toBeGreaterThan(100);
		expect(inside[0]).toBeLessThan(160);
		expect(inside[2]).toBeLessThan(160);
	});

	it("multiplies a child against the document when the clip group has several children", async () => {
		// Two children route the clip group through an offscreen bake; the
		// multiply child must still see the red rect beneath the group, not the
		// bake's transparent background.
		const { inside, sibling } = await renderMultiChildClipMultiplyAndSample();
		expect(inside[0]).toBeLessThan(20);
		expect(inside[2]).toBeLessThan(20);
		expect(sibling[1]).toBeGreaterThan(235);
	});

	it("keeps that behaviour for a multi-child clip group nested in another clip group", async () => {
		// The enclosing clip draws inline and hands the nested group its mask;
		// the nested group still composites offscreen at draw time, masked by
		// its effective mask once, with its children blending against the red.
		const { inside, sibling } = await renderMultiChildClipMultiplyAndSample(
			1,
			true,
		);
		expect(inside[0]).toBeLessThan(20);
		expect(inside[2]).toBeLessThan(20);
		expect(sibling[1]).toBeGreaterThan(235);
	});

	it("keeps that behaviour for a multi-child clip group inside an offscreen bake", async () => {
		// The enclosing group's opacity bakes everything at the bake's own
		// texel space; the clip group's backdrop must be projected into it.
		const { inside } = await renderMultiChildClipMultiplyAndSample(0.5);
		expect(inside[0]).toBeGreaterThan(100);
		expect(inside[0]).toBeLessThan(160);
		expect(inside[2]).toBeLessThan(160);
	});

	it("keeps that behaviour for a nested multi-child clip group inside an offscreen bake", async () => {
		// Inside a bake the nested clip group is a masked child of the outer
		// group; it must still composite at draw time rather than be
		// pre-rasterized without its blend modes.
		const { inside, sibling } = await renderMultiChildClipMultiplyAndSample(
			0.5,
			true,
		);
		expect(inside[0]).toBeGreaterThan(100);
		expect(inside[0]).toBeLessThan(160);
		expect(inside[2]).toBeLessThan(160);
		expect(sibling[1]).toBeGreaterThan(200);
	});

	it.each([
		["direct children", false],
		["children in a passthrough group", true],
	])("keeps a lower child from showing through the upper one on the clip edge (%s)", async (_name, wrapped) => {
		// The light rect fully covers the dark rect where both cross the
		// clip edge at column 500.5. The clip covers half of the edge column,
		// which it keeps whole, so that column must read as the light rect
		// and the columns past it must be white. Masking each child on its
		// own lets the dark rect through the light rect's edge pixel.
		const { inside, edge, outside } =
			await renderOverlappingClippedChildrenAndSampleEdge(wrapped);
		for (const [, g] of inside) expect(g).toBeLessThanOrEqual(246);
		const [r, g, b] = edge;
		expect(g).toBeGreaterThanOrEqual(240);
		expect(g).toBeLessThanOrEqual(246);
		expect(r).toBeGreaterThanOrEqual(g);
		expect(b).toBe(g);
		for (const px of outside) expect(px).toEqual([255, 255, 255]);
	});
});

describe("Appearance blend modes inside containers", () => {
	it.each([
		["a passthrough group", "group"],
		["a clip group with one child", "clip-single"],
		["a clip group with two children", "clip-multi"],
	] as const)("multiplies a stroke appearance against the element's fill inside %s", async (_name, container) => {
		// A blend on an appearance composites against the element's own
		// earlier appearances: the blue multiply stroke over the green fill
		// reads black, as it does for an element placed directly on the layer.
		const { stroke, fill } =
			await renderContainedStrokeBlendAndSample(container);
		expect(stroke[0]).toBeLessThan(20);
		expect(stroke[1]).toBeLessThan(20);
		expect(stroke[2]).toBeLessThan(20);
		expect(fill[1]).toBeGreaterThan(235);
	});
});

describe("Knockout groups", () => {
	it("replaces earlier children instead of accumulating opacity and reveals the backdrop below", async () => {
		const { overlap, bottomOnly } = await renderKnockoutOverlapAndSample();
		// Red 50% below blue 50% in a knockout group over white:
		// overlap must be pure 50% blue over white (~128, 128, 255), with no red bleed from the lower child.
		expect(overlap[0]).toBeGreaterThan(110);
		expect(overlap[0]).toBeLessThan(145);
		expect(overlap[1]).toBeGreaterThan(110);
		expect(overlap[1]).toBeLessThan(145);
		expect(overlap[2]).toBeGreaterThan(240);
		// Non-overlapping area of the lower child stays 50% red over white (~255, 128, 128).
		expect(bottomOnly[0]).toBeGreaterThan(240);
		expect(bottomOnly[2]).toBeLessThan(145);
	});

	it("lets a 0%-opacity path-offset fill punch through earlier siblings to reveal what is below the group", async () => {
		const { gap, inner, sibling } = await renderKnockoutOffsetCutoutAndSample();
		// Gap punched by the 0%-opacity +20px offset fill reveals the red rect beneath the group.
		expect(gap[0]).toBeGreaterThan(235);
		expect(gap[2]).toBeLessThan(20);
		// Inner fill of the upper child stays solid blue.
		expect(inner[0]).toBeLessThan(20);
		expect(inner[2]).toBeGreaterThan(235);
		// Uncut area of the lower sibling stays solid green.
		expect(sibling[1]).toBeGreaterThan(235);
		expect(sibling[0]).toBeLessThan(20);
	});

	it("does not clip a child's path-offset sub-filter at the flat group bbox", async () => {
		const box = await renderKnockoutOffsetExtentAndMeasure();
		// 100x100 rect with +20px path-offset expands to ~140x140.
		expect(box.width).toBeGreaterThan(130);
		expect(box.height).toBeGreaterThan(130);
	});

	it("blends a multiply child against the parent backdrop rather than the knocked-out sibling", async () => {
		const { overlap } = await renderKnockoutMultiplyBackdropAndSample();
		// Red backdrop under a non-isolated knockout group containing a white sibling
		// and a blue multiply child: blue × red = black (not blue × white = blue).
		expect(overlap[0]).toBeLessThan(20);
		expect(overlap[1]).toBeLessThan(20);
		expect(overlap[2]).toBeLessThan(20);
	});

	it("knocks out earlier siblings on the same layer to reveal the lower layer", async () => {
		const { gap, inner } = await renderTopLevelKnockoutLayerAndSample();
		// Lower layer is solid red; upper layer has green rect + knockout rect with 0% +20px offset fill.
		expect(gap[0]).toBeGreaterThan(235);
		expect(gap[1]).toBeLessThan(20);
		expect(inner[2]).toBeGreaterThan(235);
		expect(inner[0]).toBeLessThan(20);
	});

	it("applies opacity once and preserves full knockout coverage for a nested normal group", async () => {
		const { overlap } = await renderNestedNormalGroupInKnockoutAndSample();
		// Red 100% below a nested normal group (opacity 0.5) holding a blue 100% rect:
		// group bakes at full coverage then knocks out at 0.5 over white -> ~128, 128, 255 (not squared 0.25 or leaking red).
		expect(overlap[0]).toBeGreaterThan(110);
		expect(overlap[0]).toBeLessThan(145);
		expect(overlap[1]).toBeGreaterThan(110);
		expect(overlap[1]).toBeLessThan(145);
		expect(overlap[2]).toBeGreaterThan(240);
	});

	it("projects the parent backdrop when only a child's appearance uses a non-normal blend mode", async () => {
		const { overlap } = await renderKnockoutAppearanceBlendBackdropAndSample();
		// Red backdrop under a non-isolated knockout group containing a white sibling
		// and a path (blendMode: normal) with a blue multiply fill: blue × red = black.
		expect(overlap[0]).toBeLessThan(20);
		expect(overlap[1]).toBeLessThan(20);
		expect(overlap[2]).toBeLessThan(20);
	});

	it("knocks out with a blurred 0%-opacity stroke sub-filter", async () => {
		const { edge, far } = await renderKnockoutBlurredStrokeCutoutAndSample();
		// Red backdrop under a knockout group holding a green sibling and a blue rect
		// with a 0%-opacity outside stroke + blur(10) sub-filter.
		// Just outside the blue rect, the blurred stroke softens/knocks out the green
		// sibling so red shows through; far away the green sibling stays untouched.
		expect(edge[0]).toBeGreaterThan(80);
		expect(edge[1]).toBeLessThan(200);
		expect(far[1]).toBeGreaterThan(235);
		expect(far[0]).toBeLessThan(20);
	});
});

function spraying(strength: number): Filter {
	return {
		uid: generateUid("filter"),
		processor: "hk:spraying",
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: {
			version: "1",
			params: { strength, seed: 42, blockSize: 4 },
		},
	};
}

async function renderGroupAndMeasure(
	groupFilters: Filter[],
	groupTransform?: Group["transform"],
) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createGroupDoc(groupFilters, groupTransform);
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return redBBox(pixels, 800, 600);
}

async function renderAtlasMaskedGroupAndMeasure() {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createAtlasMaskedGroupDoc();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return redBBox(pixels, 800, 600);
}

async function renderNestedAtlasMaskedGroupAndMeasure() {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createNestedAtlasMaskedGroupDoc();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return redBBox(pixels, 800, 600);
}

async function renderTopLevelAtlasMaskedPathAndMeasure(
	blendMode: Path["blendMode"] = "normal",
) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createTopLevelAtlasMaskedPathDoc(blendMode);
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return redBBox(pixels, 800, 600);
}

async function renderRepeatMaskedOwner() {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createRepeatMaskedOwnerDoc();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return pixels;
}

function createGroupDoc(
	groupFilters: Filter[],
	groupTransform?: Group["transform"],
) {
	const doc = createDefaultDocument("group-prefilter-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");

	const fillApp = solidFill(1, 0, 0);

	const rect: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 200, 100),
		filters: [fillApp],
		transform: createDefaultTransform(),
	};

	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		childIds: [rect.id],
		transform: groupTransform ?? createDefaultTransform(),
		filters: groupFilters,
	};

	doc.objects[rect.id] = rect;
	doc.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(doc, flatLayerList([layer]));
	doc.artboards.push(createArtboard("ab", "AB", 0, 0, 400, 220));
	return doc;
}

function createAtlasMaskedGroupDoc() {
	const doc = createGroupDoc([]);
	const group = Object.values(doc.objects).find(
		(element): element is Group => element.type === "group",
	);
	const child = Object.values(doc.objects).find(
		(element): element is Path => element.type === "path",
	);
	if (!group || !child) throw new Error("Group fixture is incomplete");

	child.segments = rectSegments(0, 0, 120, 120);
	const clipPath: Path = {
		...child,
		id: generateUid("clip-path"),
		segments: rectSegments(-30, 0, 60, 120),
		filters: [solidFill(1, 1, 1)],
	};
	const objectMask: Path = {
		...child,
		id: generateUid("object-mask"),
		segments: rectSegments(0, 30, 120, 60),
		filters: [solidFill(1, 1, 1)],
	};
	child.mask = { elementIds: [objectMask.id] };
	group.childIds = [child.id, clipPath.id];
	group.clipPathId = clipPath.id;
	doc.objects[clipPath.id] = clipPath;
	doc.objects[objectMask.id] = objectMask;
	return doc;
}

async function renderNestedFractionalClipsAndMeasureEdge() {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createNestedFractionalClipDoc();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	return countLeftEdgeGray(pixels, viewport.zoom);
}

async function renderNestedFractionalClipsOnScreenAndMeasureEdge(zoom: number) {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	renderer.render(
		{
			viewport: { x: 0, y: 0, zoom, rotation: 0 },
			document: createNestedFractionalClipDoc(),
			strategy: "full",
			changedElements: { upserted: new Set(), deleted: new Set() },
		},
		{},
	);
	await device.queue.onSubmittedWorkDone();
	const texture = (
		canvas as unknown as { _context: GPUCanvasContext }
	)._context.getCurrentTexture();
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	return countLeftEdgeGray(pixels, zoom);
}

/**
 * Two clip groups of black content meet at world x 0.37 over the white
 * background. Returns the lightest value on a row across the edge, which is
 * 0 where the content is unbroken.
 */
async function renderAbuttingClipsAndMeasureSeam(zoom: number) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createDefaultDocument("abutting-clips-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const edgeX = 0.37;
	for (const [left, right] of [
		[-100, edgeX],
		[edgeX, 100],
	]) {
		const child: Path = {
			type: "path",
			id: generateUid("path"),
			opacity: 1,
			blendMode: "normal",
			segments: rectSegments(0, 0, 200, 200),
			filters: [solidFill(0, 0, 0)],
			transform: createDefaultTransform(),
		};
		const clipPath: Path = {
			...child,
			id: generateUid("clip-path"),
			segments: rectSegments((left + right) / 2, 0, right - left, 200),
			filters: [],
		};
		const group: Group = {
			type: "group",
			id: generateUid("group"),
			opacity: 1,
			blendMode: "normal",
			childIds: [clipPath.id, child.id],
			clipPathId: clipPath.id,
			transform: createDefaultTransform(),
			filters: [],
		};
		for (const object of [child, clipPath, group]) {
			doc.objects[object.id] = object;
		}
		layer.elementIds.push(group.id);
	}
	Object.assign(doc, flatLayerList([layer]));

	const viewport = { x: 0, y: 0, zoom, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	let lightest = 0;
	for (let x = 390; x < 412; x++) {
		lightest = Math.max(lightest, pixels[(300 * 800 + x) * 4]);
	}
	return lightest;
}

/**
 * Content spans world x -150..150. Counts intermediate values where a row
 * crosses the left edge. The row sits between the rows of the on-screen dot
 * grid, which is spaced 24px from the centre, so only the edge reads as gray.
 */
function countLeftEdgeGray(pixels: Uint8Array, zoom: number): number {
	const edgeX = 400 - 150 * zoom;
	let gray = 0;
	for (let x = edgeX - 10; x < edgeX + 10; x++) {
		const v = pixels[(312 * 800 + x) * 4];
		if (v > 12 && v < 243) gray++;
	}
	return gray;
}

async function renderClippedBlurredChildAndSampleRow() {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createClippedBlurredChildDoc();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	// Row through the centre: the red rect spans screen x 350..450 and its
	// blur softens the edges; the clip ends at screen x 430.
	let soft = 0;
	let pastClip = 0;
	for (let x = 300; x < 500; x++) {
		const i = (300 * 800 + x) * 4;
		const g = pixels[i + 1];
		if (g > 30 && g < 225) soft++;
		if (x >= 432 && g < 225) pastClip++;
	}
	return { soft, pastClip };
}

function createClippedBlurredChildDoc() {
	const doc = createDefaultDocument("clip-child-post-filter-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const child: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(-50, -50, 100, 100),
		filters: [solidFill(1, 0, 0), blur(10)],
		transform: createDefaultTransform(),
	};
	const clipPath: Path = {
		...child,
		id: generateUid("clip-path"),
		segments: rectSegments(-150, -150, 180, 300),
		filters: [solidFill(1, 1, 1)],
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		childIds: [child.id, clipPath.id],
		clipPathId: clipPath.id,
		transform: createDefaultTransform(),
		filters: [],
	};
	doc.objects[child.id] = child;
	doc.objects[clipPath.id] = clipPath;
	doc.objects[group.id] = group;
	layer.elementIds.push(group.id);
	Object.assign(doc, flatLayerList([layer]));
	return doc;
}

function createNestedFractionalClipDoc() {
	const doc = createDefaultDocument("fractional-clip-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const child: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 300, 300),
		filters: [solidFill(0, 0, 0)],
		transform: createDefaultTransform(),
	};
	doc.objects[child.id] = child;
	let contentId = child.id;
	// Clips larger than the content (so its edge stays visible) and larger
	// than the mask atlas limit, offset by a fractional amount per level.
	for (let level = 0; level < 4; level++) {
		const offset = 0.37 * (level + 1);
		const size = 320 + level * 10;
		const clipPath: Path = {
			...child,
			id: generateUid("clip-path"),
			segments: rectSegments(offset, -offset, size, size),
			filters: [solidFill(1, 1, 1)],
		};
		const group: Group = {
			type: "group",
			id: generateUid("group"),
			opacity: 1,
			blendMode: "normal",
			childIds: [contentId, clipPath.id],
			clipPathId: clipPath.id,
			transform: createDefaultTransform(),
			filters: [],
		};
		doc.objects[clipPath.id] = clipPath;
		doc.objects[group.id] = group;
		contentId = group.id;
	}
	layer.elementIds.push(contentId);
	Object.assign(doc, flatLayerList([layer]));
	return doc;
}

async function renderNestedClipMultiplyAndSample(
	outerOpacity = 1,
	innerGroupBlend: Group["blendMode"] = "normal",
	content: "path" | "image" = "path",
) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createNestedClipMultiplyDoc(
		outerOpacity,
		innerGroupBlend,
		content,
	);
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	const at = (x: number, y: number) => {
		const i = (y * 800 + x) * 4;
		return [pixels[i], pixels[i + 1], pixels[i + 2]] as const;
	};
	// Blue child covers world x -100..100 clipped to x -50..50 (screen 350..450).
	return { inside: at(400, 300), outside: at(470, 300) };
}

/**
 * Red rect under a container holding a path with a green fill and a 40px blue
 * multiply stroke on a 100x100 rect centred at world (100, 0). Samples the
 * stroke on the rect's right edge, inside the clip, and the fill's centre.
 */
async function renderContainedStrokeBlendAndSample(
	container: "group" | "clip-single" | "clip-multi",
) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createDefaultDocument("contained-stroke-blend-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const red: Path = {
		type: "path",
		id: generateUid("red"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const stroked: Path = {
		...red,
		id: generateUid("stroked"),
		segments: rectSegments(100, 0, 100, 100),
		filters: [solidFill(0, 1, 0), multiplyStroke(0, 0, 1, 40)],
	};
	const sibling: Path = {
		...red,
		id: generateUid("sibling"),
		segments: rectSegments(-100, 0, 100, 100),
		filters: [solidFill(0, 1, 0)],
	};
	const clipPath: Path = {
		...red,
		id: generateUid("clip"),
		segments: rectSegments(0, 0, 400, 300),
		filters: [],
	};
	const children =
		container === "clip-multi" ? [stroked.id, sibling.id] : [stroked.id];
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		childIds: container === "group" ? children : [...children, clipPath.id],
		clipPathId: container === "group" ? undefined : clipPath.id,
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [red, stroked, sibling, clipPath, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(red.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	const at = (x: number, y: number) => {
		const i = (y * 800 + x) * 4;
		return [pixels[i], pixels[i + 1], pixels[i + 2]] as const;
	};
	return { stroke: at(545, 300), fill: at(500, 300) };
}

function multiplyStroke(
	r: number,
	g: number,
	b: number,
	width: number,
): StrokeAppearance {
	return {
		uid: generateUid("stroke"),
		processor: "stroke",
		opacity: 1,
		blendMode: "multiply",
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r, g, b, a: 1 },
				},
				brushSettings: createStrokeBrushSettings(width),
			},
		},
	};
}

/**
 * Red rect under a clip group holding a green normal rect on the left and a
 * blue multiply rect on the right, both inside the clip. Wrapping everything
 * in a group with `outerOpacity` < 1 routes the whole thing through an
 * offscreen bake; `nestedInClip` wraps the clip group in another clip group
 * with the same clip shape. Samples the blue rect's centre and the green
 * rect's centre.
 */
async function renderMultiChildClipMultiplyAndSample(
	outerOpacity = 1,
	nestedInClip = false,
) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createDefaultDocument("multi-child-clip-multiply-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const red: Path = {
		type: "path",
		id: generateUid("red"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const green: Path = {
		...red,
		id: generateUid("green"),
		segments: rectSegments(-100, 0, 100, 100),
		filters: [solidFill(0, 1, 0)],
	};
	const blue: Path = {
		...red,
		id: generateUid("blue"),
		blendMode: "multiply",
		segments: rectSegments(100, 0, 100, 100),
		filters: [solidFill(0, 0, 1)],
	};
	const clipPath: Path = {
		...red,
		id: generateUid("clip"),
		segments: rectSegments(0, 0, 300, 300),
		filters: [],
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		childIds: [green.id, blue.id, clipPath.id],
		clipPathId: clipPath.id,
		transform: createDefaultTransform(),
		filters: [],
	};
	const outerClipPath: Path = { ...clipPath, id: generateUid("outer-clip") };
	const outerClip: Group = {
		...group,
		id: generateUid("outer-clip-group"),
		childIds: [group.id, outerClipPath.id],
		clipPathId: outerClipPath.id,
	};
	const outer: Group = {
		...group,
		id: generateUid("outer"),
		opacity: outerOpacity,
		childIds: [red.id, nestedInClip ? outerClip.id : group.id],
		clipPathId: undefined,
	};
	for (const el of [
		red,
		green,
		blue,
		clipPath,
		group,
		...(nestedInClip ? [outerClipPath, outerClip] : []),
		outer,
	]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(outer.id);
	Object.assign(doc, flatLayerList([layer]));
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	const at = (x: number, y: number) => {
		const i = (y * 800 + x) * 4;
		return [pixels[i], pixels[i + 1], pixels[i + 2]] as const;
	};
	return { inside: at(500, 300), sibling: at(300, 300) };
}

/**
 * A dark rect filling the whole clip square under a light rect that crosses
 * the clip's right edge (world x 100.5, halfway through screen column 500),
 * over a white rect. With `wrapped` the two rects sit in a passthrough group
 * inside the clip group, the shape svgImport produces. Returns the row through
 * the crossing: columns 496..499, column 500, and columns 501..504.
 */
async function renderOverlappingClippedChildrenAndSampleEdge(wrapped: boolean) {
	const { renderer, canvas } = await createTestRenderer();
	const doc = createDefaultDocument("overlapping-clipped-children-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const white: Path = {
		type: "path",
		id: generateUid("white"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 800, 600),
		filters: [solidFill(1, 1, 1)],
		transform: createDefaultTransform(),
	};
	const dark: Path = {
		...white,
		id: generateUid("dark"),
		segments: rectSegments(0.5, 0, 200, 200),
		filters: [solidFill(0.58, 0.38, 0.38)],
	};
	const light: Path = {
		...white,
		id: generateUid("light"),
		segments: rectSegments(150, 0, 200, 100),
		filters: [solidFill(1, 0.95, 0.95)],
	};
	const clipPath: Path = {
		...dark,
		id: generateUid("clip"),
		filters: [],
	};
	const inner: Group = {
		type: "group",
		id: generateUid("inner"),
		opacity: 1,
		blendMode: "normal",
		childIds: [dark.id, light.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	const group: Group = {
		...inner,
		id: generateUid("group"),
		childIds: [...(wrapped ? [inner.id] : [dark.id, light.id]), clipPath.id],
		clipPathId: clipPath.id,
	};
	for (const el of [white, dark, light, clipPath, inner, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(white.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	const at = (x: number) => {
		const o = (300 * 800 + x) * 4;
		return [pixels[o], pixels[o + 1], pixels[o + 2]] as const;
	};
	return {
		inside: [496, 497, 498, 499].map(at),
		edge: at(500),
		outside: [501, 502, 503, 504].map(at),
	};
}

/**
 * Red rect under a clip group nested in another clip group whose child is a
 * blue multiply rect. Wrapping everything in a group with `outerOpacity` < 1
 * routes the whole thing through an offscreen bake. `innerGroupBlend` wraps
 * the blue rect in a group with that blend mode between the two clips.
 */
function createNestedClipMultiplyDoc(
	outerOpacity: number,
	innerGroupBlend: Group["blendMode"] = "normal",
	content: "path" | "image" = "path",
) {
	const doc = createDefaultDocument("nested-clip-multiply-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const red: Path = {
		type: "path",
		id: generateUid("red"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const bluePath: Path = {
		...red,
		id: generateUid("blue"),
		blendMode: "multiply",
		segments: rectSegments(0, 0, 200, 100),
		filters: [solidFill(0, 0, 1)],
	};
	const blueImage = solidImage("blue-image", 0, 0, 1, 200, 100);
	doc.resources[blueImage.file.uid] = blueImage.file;
	const blue: Path | ImageObject =
		content === "image" ? blueImage.image : bluePath;
	const innerClip: Path = {
		...red,
		id: generateUid("inner-clip"),
		segments: rectSegments(0, 0, 100, 200),
		filters: [solidFill(1, 1, 1)],
	};
	const blended: Group = {
		type: "group",
		id: generateUid("blended"),
		opacity: 1,
		blendMode: innerGroupBlend,
		childIds: [blue.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	const inner: Group = {
		...blended,
		id: generateUid("inner"),
		blendMode: "normal",
		childIds: [
			innerClip.id,
			innerGroupBlend === "normal" ? blue.id : blended.id,
		],
		clipPathId: innerClip.id,
	};
	const outerClip: Path = {
		...innerClip,
		id: generateUid("outer-clip"),
		segments: rectSegments(0, 0, 300, 300),
	};
	const outer: Group = {
		...inner,
		id: generateUid("outer"),
		childIds: [outerClip.id, inner.id],
		clipPathId: outerClip.id,
	};
	const wrapper: Group = {
		...inner,
		id: generateUid("wrapper"),
		opacity: outerOpacity,
		childIds: [red.id, outer.id],
		clipPathId: undefined,
	};
	for (const el of [
		red,
		blue,
		blended,
		innerClip,
		inner,
		outerClip,
		outer,
		wrapper,
	]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(wrapper.id);
	Object.assign(doc, flatLayerList([layer]));
	return doc;
}

function createNestedAtlasMaskedGroupDoc() {
	const doc = createDefaultDocument("nested-atlas-mask-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const child: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 120, 120),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	doc.objects[child.id] = child;
	let contentId = child.id;
	const clipRects = [
		[-30, 0, 90, 120],
		[0, 30, 120, 60],
		[0, 0, 120, 120],
		[-10, -10, 140, 140],
		[-20, -20, 160, 160],
	] as const;
	for (const [x, y, width, height] of clipRects) {
		const clipPath: Path = {
			...child,
			id: generateUid("clip-path"),
			segments: rectSegments(x, y, width, height),
			filters: [solidFill(1, 1, 1)],
		};
		const group: Group = {
			type: "group",
			id: generateUid("group"),
			opacity: 1,
			blendMode: "normal",
			childIds: [contentId, clipPath.id],
			clipPathId: clipPath.id,
			transform: createDefaultTransform(),
			filters: [],
		};
		doc.objects[clipPath.id] = clipPath;
		doc.objects[group.id] = group;
		contentId = group.id;
	}
	layer.elementIds.push(contentId);
	Object.assign(doc, flatLayerList([layer]));
	doc.artboards.push(createArtboard("ab", "AB", 0, 0, 400, 220));
	return doc;
}

const UNCHANGED: ChangedElements = { upserted: new Set(), deleted: new Set() };

/**
 * Three content frames at x=0 (the owner is outside the 800px viewport but
 * inside the store margin), then two pans: the first re-centres the store
 * with a full-store bake, the second blits from it with the owner in view.
 */
async function renderMarginMaskedOwnerPannedIntoView(glass: boolean) {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const doc = createMarginMaskedOwnerDoc(glass);
	for (let i = 0; i < 3; i++) {
		renderInteractive(
			renderer,
			doc,
			{ x: 0, y: 0, zoom: 1, rotation: 0 },
			"full",
		);
		await device.queue.onSubmittedWorkDone();
	}
	renderInteractive(
		renderer,
		doc,
		{ x: 100, y: 0, zoom: 1, rotation: 0 },
		"viewportBlit",
	);
	await device.queue.onSubmittedWorkDone();
	renderInteractive(
		renderer,
		doc,
		{ x: 300, y: 0, zoom: 1, rotation: 0 },
		"viewportBlit",
	);
	await device.queue.onSubmittedWorkDone();
	const presented = (
		canvas as unknown as { _context: GPUCanvasContext }
	)._context.getCurrentTexture();
	return captureTexturePixels(device, presented, 800, 600);
}

/** The interactive frame path — the only one that keeps and blits the store. */
function renderInteractive(
	renderer: RenderOrchestrator,
	doc: Document,
	viewport: Viewport,
	strategy: "full" | "viewportBlit",
) {
	renderer.render(
		{ viewport, document: doc, strategy, changedElements: UNCHANGED },
		{},
	);
}

/** Pixels in the screen column range [x0, x1) that differ from the backdrop,
 *  sampled at the top-left corner, which only the backdrop fill covers. */
function countNonBackdrop(pixels: Uint8Array, x0: number, x1: number) {
	let count = 0;
	for (let y = 0; y < 600; y++) {
		for (let x = x0; x < x1; x++) {
			const i = (y * 800 + x) * 4;
			if (
				Math.abs(pixels[i] - pixels[0]) > 2 ||
				Math.abs(pixels[i + 1] - pixels[1]) > 2 ||
				Math.abs(pixels[i + 2] - pixels[2]) > 2
			) {
				count++;
			}
		}
	}
	return count;
}

/**
 * A backdrop the glass can refract, and a masked owner at world x 570..670:
 * outside the viewport at x=0, inside the 256px store margin. The mask keeps
 * only the owner's left half.
 */
function createMarginMaskedOwnerDoc(glass: boolean) {
	const doc = createDefaultDocument("margin-masked-owner-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const backdrop: Path = {
		type: "path",
		id: generateUid("backdrop"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 2000, 2000),
		filters: [solidFill(0.1, 0.2, 0.7)],
		transform: createDefaultTransform(),
	};
	const owner: Path = {
		type: "path",
		id: generateUid("owner"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 100, 100),
		filters: [solidFill(0.9, 0.2, 0.2), ...(glass ? [glassExtrude()] : [])],
		transform: { ...createDefaultTransform(), x: 620 },
	};
	const mask: Path = {
		...owner,
		id: generateUid("mask"),
		segments: rectSegments(-30, 0, 60, 120),
		filters: [solidFill(1, 1, 1)],
		transform: createDefaultTransform(),
	};
	owner.mask = { elementIds: [mask.id] };
	doc.objects[backdrop.id] = backdrop;
	doc.objects[mask.id] = mask;
	doc.objects[owner.id] = owner;
	layer.elementIds.push(backdrop.id, owner.id);
	Object.assign(doc, flatLayerList([layer]));
	return doc;
}

function glassExtrude(): Extrude3DAppearance {
	return {
		uid: generateUid("extrude"),
		processor: "extrude3d",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				depth: 40,
				rotationDeg: [25, -30, 0],
				perspective: 20,
				material: { shading: "lambert", lightDir: [0, 0, 1], refraction: 1.5 },
			},
		},
	};
}

function createTopLevelAtlasMaskedPathDoc(blendMode: Path["blendMode"]) {
	const doc = createDefaultDocument("top-level-atlas-mask-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const child: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode,
		segments: rectSegments(0, 0, 120, 120),
		filters: [solidFill(1, 0, 0), blur(4)],
		transform: createDefaultTransform(),
	};
	const mask: Path = {
		...child,
		id: generateUid("mask"),
		segments: rectSegments(30, 30, 60, 60),
		filters: [solidFill(1, 1, 1)],
	};
	child.mask = { elementIds: [mask.id] };
	doc.objects[mask.id] = mask;
	doc.objects[child.id] = child;
	layer.elementIds.push(child.id);
	Object.assign(doc, flatLayerList([layer]));
	doc.artboards.push(createArtboard("ab", "AB", 0, 0, 400, 220));
	return doc;
}

/** A red owner whose mask is a mirror repeat of one white square. */
function createRepeatMaskedOwnerDoc() {
	const doc = createDefaultDocument("repeat-mask-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const owner: Path = {
		type: "path",
		id: generateUid("path"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 240, 120),
		filters: [solidFill(1, 0, 0)],
		transform: { ...createDefaultTransform(), x: 100 },
	};
	const square: Path = {
		...owner,
		id: generateUid("mask-source"),
		segments: rectSegments(-80, 0, 40, 40),
		filters: [solidFill(1, 1, 1)],
		transform: createDefaultTransform(),
	};
	const repeat = createRepeatObject([square.id], { mode: "mirror" });
	owner.mask = { elementIds: [repeat.id] };
	doc.objects[square.id] = square;
	doc.objects[repeat.id] = repeat;
	doc.objects[owner.id] = owner;
	layer.elementIds.push(owner.id);
	Object.assign(doc, flatLayerList([layer]));
	doc.artboards.push(createArtboard("ab", "AB", 0, 0, 400, 220));
	return doc;
}

/** A 4×4 solid PNG embedded file plus an ImageObject that stretches it. */
function solidImage(
	id: string,
	r: number,
	g: number,
	b: number,
	width: number,
	height: number,
): { file: EmbeddedFile; image: ImageObject } {
	const png = new PNG({ width: 4, height: 4 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data[i] = Math.round(r * 255);
		png.data[i + 1] = Math.round(g * 255);
		png.data[i + 2] = Math.round(b * 255);
		png.data[i + 3] = 255;
	}
	const file: EmbeddedFile = {
		uid: `${id}-file`,
		type: "file",
		name: `${id}.png`,
		mimeType: "image/png",
		hash: id,
		bin: new Uint8Array(PNG.sync.write(png)),
	};
	const image: ImageObject = {
		type: "image",
		id: generateUid(id),
		resourceUid: file.uid,
		x: 0,
		y: 0,
		width,
		height,
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		filters: [],
	};
	return { file, image };
}

function solidFill(r: number, g: number, b: number): FillAppearance {
	return {
		uid: generateUid("fill"),
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "solid",
					color: { type: "rgb", r, g, b, a: 1 },
				},
			},
		},
	};
}

function rotate3d(rotateX: number, rotateY: number, rotateZ: number): Filter {
	return {
		uid: generateUid("filter"),
		processor: "3d-rotate",
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: {
			version: "1",
			params: { rotateX, rotateY, rotateZ, perspective: 60 },
		},
	};
}

function blur(radius: number): Filter {
	return {
		uid: generateUid("filter"),
		processor: "blur",
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: { version: "1", params: { radius } },
	};
}

function isRed(pixels: Uint8Array, x: number, y: number): boolean {
	const i = (y * 800 + x) * 4;
	return pixels[i] > 180 && pixels[i + 1] < 120 && pixels[i + 2] < 120;
}

/** Bounding box of clearly red pixels (the rect fill) over the white/gray
 *  test background. */
function redBBox(pixels: Uint8Array, w: number, h: number) {
	let minX = w;
	let minY = h;
	let maxX = -1;
	let maxY = -1;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			if (pixels[i] > 180 && pixels[i + 1] < 120 && pixels[i + 2] < 120) {
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	if (maxX < 0) return { width: 0, height: 0 };
	return { width: maxX - minX + 1, height: maxY - minY + 1 };
}

function lineSegment(
	sx: number,
	sy: number,
	ex: number,
	ey: number,
	moved: boolean,
	closed?: boolean,
): PathSegment {
	return {
		start: moved ? { x: sx, y: sy } : undefined,
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x: ex, y: ey },
		startPressure: 1,
		endPressure: 1,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: moved,
		isClosed: closed,
	};
}

function rectSegments(
	x: number,
	y: number,
	w: number,
	h: number,
): PathSegment[] {
	return [
		lineSegment(x - w / 2, y + h / 2, x + w / 2, y + h / 2, true),
		lineSegment(x + w / 2, y + h / 2, x + w / 2, y - h / 2, false),
		lineSegment(x + w / 2, y - h / 2, x - w / 2, y - h / 2, false),
		lineSegment(x - w / 2, y - h / 2, x - w / 2, y + h / 2, false, true),
	];
}

function pathOffsetSubFilter(offset: number): Filter {
	return {
		uid: generateUid("offset"),
		processor: "path-offset",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: { offset, joinType: "miter" },
		},
	};
}

async function renderDocPixels(doc: Document) {
	const { renderer, canvas } = await createTestRenderer();
	const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	const texture = await renderWithViewport(renderer, canvas, doc, viewport);
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no device");
	const pixels = await captureTexturePixels(device, texture, 800, 600);
	texture.destroy();
	const at = (x: number, y: number) => {
		const i = (y * 800 + x) * 4;
		return [pixels[i], pixels[i + 1], pixels[i + 2]] as const;
	};
	return { pixels, at };
}

async function renderKnockoutOverlapAndSample() {
	const doc = createDefaultDocument("knockout-overlap-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bottom: Path = {
		type: "path",
		id: generateUid("bottom"),
		opacity: 0.5,
		blendMode: "normal",
		segments: rectSegments(-30, 0, 140, 140),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const top: Path = {
		type: "path",
		id: generateUid("top"),
		opacity: 0.5,
		blendMode: "normal",
		segments: rectSegments(30, 0, 140, 140),
		filters: [solidFill(0, 0, 1)],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [bottom.id, top.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bottom, top, group]) doc.objects[el.id] = el;
	layer.elementIds.push(group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	// Center (400, 300) is inside both rects; (330, 300) is bottom-only.
	return { overlap: at(400, 300), bottomOnly: at(330, 300) };
}

async function renderKnockoutOffsetCutoutAndSample() {
	const doc = createDefaultDocument("knockout-offset-cutout-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bgRed: Path = {
		type: "path",
		id: generateUid("bg"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const siblingGreen: Path = {
		type: "path",
		id: generateUid("sibling"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 260, 200),
		filters: [solidFill(0, 1, 0)],
		transform: createDefaultTransform(),
	};
	const cutoutFill: FillAppearance = {
		...solidFill(0, 0, 0),
		opacity: 0,
		subFilters: [pathOffsetSubFilter(20)],
	};
	const upperBlue: Path = {
		type: "path",
		id: generateUid("upper"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 100, 100),
		filters: [cutoutFill, solidFill(0, 0, 1)],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [siblingGreen.id, upperBlue.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bgRed, siblingGreen, upperBlue, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(bgRed.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	// upperBlue covers world x -50..50 (screen 350..450); offset gap covers 450..470; siblingGreen covers to 530.
	return { inner: at(400, 300), gap: at(460, 300), sibling: at(500, 300) };
}

async function renderKnockoutOffsetExtentAndMeasure() {
	const doc = createDefaultDocument("knockout-offset-extent-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const offsetRed: FillAppearance = {
		...solidFill(1, 0, 0),
		opacity: 1,
		subFilters: [pathOffsetSubFilter(20)],
	};
	const rect: Path = {
		type: "path",
		id: generateUid("rect"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 100, 100),
		filters: [offsetRed],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [rect.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [rect, group]) doc.objects[el.id] = el;
	layer.elementIds.push(group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { pixels } = await renderDocPixels(doc);
	return redBBox(pixels, 800, 600);
}

async function renderKnockoutMultiplyBackdropAndSample() {
	const doc = createDefaultDocument("knockout-multiply-backdrop-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bgRed: Path = {
		type: "path",
		id: generateUid("bg"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 300, 200),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const whiteSibling: Path = {
		type: "path",
		id: generateUid("white"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 200, 150),
		filters: [solidFill(1, 1, 1)],
		transform: createDefaultTransform(),
	};
	const multiplyBlue: Path = {
		type: "path",
		id: generateUid("blue"),
		opacity: 1,
		blendMode: "multiply",
		segments: rectSegments(0, 0, 100, 100),
		filters: [solidFill(0, 0, 1)],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [whiteSibling.id, multiplyBlue.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bgRed, whiteSibling, multiplyBlue, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(bgRed.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	return { overlap: at(400, 300) };
}

async function renderTopLevelKnockoutLayerAndSample() {
	const doc = createDefaultDocument("knockout-top-level-layer-vrt");
	const lowerLayer = createDefaultLayer("layer-lower", "Lower");
	const upperLayer = createDefaultLayer("layer-upper", "Upper");
	const bgRed: Path = {
		type: "path",
		id: generateUid("bg"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const siblingGreen: Path = {
		type: "path",
		id: generateUid("sibling"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 260, 200),
		filters: [solidFill(0, 1, 0)],
		transform: createDefaultTransform(),
	};
	const cutoutFill: FillAppearance = {
		...solidFill(0, 0, 0),
		opacity: 0,
		subFilters: [pathOffsetSubFilter(20)],
	};
	const upperBlue: Path = {
		type: "path",
		id: generateUid("upper"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		segments: rectSegments(0, 0, 100, 100),
		filters: [cutoutFill, solidFill(0, 0, 1)],
		transform: createDefaultTransform(),
	};
	for (const el of [bgRed, siblingGreen, upperBlue]) doc.objects[el.id] = el;
	lowerLayer.elementIds.push(bgRed.id);
	upperLayer.elementIds.push(siblingGreen.id, upperBlue.id);
	Object.assign(doc, flatLayerList([lowerLayer, upperLayer]));
	const { at } = await renderDocPixels(doc);
	return { inner: at(400, 300), gap: at(460, 300) };
}

async function renderNestedNormalGroupInKnockoutAndSample() {
	const doc = createDefaultDocument("knockout-nested-normal-group-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bottomRed: Path = {
		type: "path",
		id: generateUid("bottom"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 200, 200),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const innerBlue: Path = {
		type: "path",
		id: generateUid("inner"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 120, 120),
		filters: [solidFill(0, 0, 1)],
		transform: createDefaultTransform(),
	};
	const nestedNormal: Group = {
		type: "group",
		id: generateUid("nested"),
		opacity: 0.5,
		blendMode: "normal",
		childIds: [innerBlue.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	const outerKnockout: Group = {
		type: "group",
		id: generateUid("outer"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [bottomRed.id, nestedNormal.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bottomRed, innerBlue, nestedNormal, outerKnockout]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(outerKnockout.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	return { overlap: at(400, 300) };
}

async function renderKnockoutAppearanceBlendBackdropAndSample() {
	const doc = createDefaultDocument("knockout-app-blend-backdrop-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bgRed: Path = {
		type: "path",
		id: generateUid("bg"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 300, 200),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const whiteSibling: Path = {
		type: "path",
		id: generateUid("white"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 200, 150),
		filters: [solidFill(1, 1, 1)],
		transform: createDefaultTransform(),
	};
	const multiplyFill: FillAppearance = {
		...solidFill(0, 0, 1),
		blendMode: "multiply",
	};
	const childPath: Path = {
		type: "path",
		id: generateUid("child"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 100, 100),
		filters: [multiplyFill],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [whiteSibling.id, childPath.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bgRed, whiteSibling, childPath, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(bgRed.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	return { overlap: at(400, 300) };
}

async function renderKnockoutBlurredStrokeCutoutAndSample() {
	const doc = createDefaultDocument("knockout-blurred-stroke-vrt");
	const layer = createDefaultLayer("layer-bg", "Background");
	const bgRed: Path = {
		type: "path",
		id: generateUid("bg"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 400, 300),
		filters: [solidFill(1, 0, 0)],
		transform: createDefaultTransform(),
	};
	const siblingGreen: Path = {
		type: "path",
		id: generateUid("sibling"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 300, 220),
		filters: [solidFill(0, 1, 0)],
		transform: createDefaultTransform(),
	};
	const blurredCutoutStroke: StrokeAppearance = {
		uid: generateUid("stroke"),
		processor: "stroke",
		opacity: 0,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
				},
				brushSettings: {
					...createStrokeBrushSettings(10),
					stroking: {
						lineCap: "round",
						lineJoin: "round",
						miterLimit: 4,
						align: "outside",
					},
				},
			},
		},
		subFilters: [blur(10)],
	};
	const upperBlue: Path = {
		type: "path",
		id: generateUid("upper"),
		opacity: 1,
		blendMode: "normal",
		segments: rectSegments(0, 0, 100, 100),
		filters: [solidFill(0, 0, 1), blurredCutoutStroke],
		transform: createDefaultTransform(),
	};
	const group: Group = {
		type: "group",
		id: generateUid("group"),
		opacity: 1,
		blendMode: "normal",
		compositionMode: "knockout",
		childIds: [siblingGreen.id, upperBlue.id],
		transform: createDefaultTransform(),
		filters: [],
	};
	for (const el of [bgRed, siblingGreen, upperBlue, group]) {
		doc.objects[el.id] = el;
	}
	layer.elementIds.push(bgRed.id, group.id);
	Object.assign(doc, flatLayerList([layer]));
	const { at } = await renderDocPixels(doc);
	// upperBlue right edge is x=50 (screen 450); blurred stroke knocks out around 455; sibling extends to 550.
	return { edge: at(456, 300), far: at(520, 300) };
}

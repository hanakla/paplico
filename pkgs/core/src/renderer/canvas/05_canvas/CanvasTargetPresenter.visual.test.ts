import { describe, expect, it, vi } from "vitest";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
} from "../../../document/factory";
import {
	createDefaultContentAppearance,
	type Document,
	type Filter,
	type Group,
	type MeshArtObject,
	type Path,
	type PathSegment,
	type RawRGBA,
	type Viewport,
} from "../../../schema";
import { flatLayerList } from "../../../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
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
			strategy: "fullInteraction",
			changedElements,
			volatileElementIds: editedIds,
		});

		const previewed = await canvas.capture();
		canvas.render({
			viewport: view(0, 0, 1),
			document,
			strategy: "fullInteraction",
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
	renderer.setOnRequestRender(() => {
		renderer.invalidateDocumentCache();
		followUps++;
	});
	renderer.setOnRequestPartialRender(() => {
		followUps++;
	});
	const render = (request: FrameRequest) => {
		renderer.render(request, {});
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
			const context = (canvas as unknown as { _context: GPUCanvasContext })
				._context;
			return captureTexturePixels(
				device,
				context.getCurrentTexture(),
				CANVAS_WIDTH,
				CANVAS_HEIGHT,
			);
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

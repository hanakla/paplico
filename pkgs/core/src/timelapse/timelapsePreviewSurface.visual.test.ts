import { describe, expect, it } from "vitest";
import { extractDocumentFromYDoc } from "../collaboration/extractDocumentFromYDoc";
import { YjsProvider } from "../collaboration/YjsProvider";
import {
	createDefaultDocument,
	createDefaultTransform,
	createStrokeBrushSettings,
} from "../document/factory";
import type { AnyArtObject, Artboard, Document, Path } from "../schema";
import { createArtboard } from "../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
} from "../testUtils/visualRegression";
import { calculateElementBounds } from "../utils/geometry/elementBounds";
import { TimelapsePlayer } from "./TimelapsePlayer";
import { TimelapsePreviewSurface } from "./TimelapsePreviewSurface";
import { TimelapseRecorder } from "./TimelapseRecorder";
import type { TimelapseChangeSet } from "./timelapseIndex";
import type { TimelapseFrame } from "./types";

const PREVIEW_WIDTH = 400;
const PREVIEW_HEIGHT = 300;
const CACHE_TEXTURE_LABELS = [
	"Filtered Element Cache Texture",
	"Kept Filter Bake",
];

/**
 * The preview draws straight to a canvas, which is a different code path from
 * the offscreen export render. Nothing else covers it, and a replayed frame
 * that renders fine offscreen can still leave the canvas blank.
 */
describe("TimelapsePreviewSurface", () => {
	it("should end the replay on the picture the session drew", async () => {
		const session = startSession();
		session.addArtboard(createArtboard("ab", "Main", 0, 0, 800, 600));
		session.draw(strokePath("stroke-1", -150, 0, 150, 0));
		session.draw(strokePath("stroke-2", 0, -100, 0, 100));

		const live = session.document();
		const artboard = live.artboards[0];
		const replayed = await replayToEnd(session.recording(), artboard);

		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Test renderer has no GPU device");

		// Both frames go through the same surface, so their pixels are directly
		// comparable — the final replayed frame has to be the drawing itself.
		const livePixels = await drawToPreview(renderer, device, live, artboard);
		const replayedPixels = await drawToPreview(
			renderer,
			device,
			{ ...replayed, artboards: live.artboards },
			artboard,
		);

		expect(countInk(livePixels)).toBeGreaterThan(0);
		expectSameImage(replayedPixels, livePixels);
	});

	it("should leave everything outside the artboard white", async () => {
		const session = startSession();
		session.addArtboard(createArtboard("ab", "Main", 0, 0, 600, 600));
		// Beside the artboard, where the preview's side bars would show it.
		session.draw(strokePath("outside", 320, -100, 380, 100));
		const document = session.document();

		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Test renderer has no GPU device");

		const pixels = await drawToPreview(
			renderer,
			device,
			document,
			document.artboards[0],
		);

		expect(countInk(pixels)).toBe(0);
	});

	describe("when a frame is rendered for export", () => {
		it("should show the exported picture on the preview canvas", async () => {
			const session = startSession();
			session.addArtboard(createArtboard("ab", "Main", 0, 0, 800, 600));
			session.draw(strokePath("stroke-1", -150, 0, 150, 0));
			const document = session.document();

			const { renderer } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("Test renderer has no GPU device");

			const preview = await openPreview(renderer, device);
			try {
				// Half scale makes the exported frame exactly as large as the
				// canvas, so the two compare pixel for pixel.
				const exported = await preview.surface.renderToImageData(
					{ document, changedElements: undefined },
					document.artboards[0],
					0.5,
				);
				if (!exported) throw new Error("Render failed");

				const shown = await preview.pixels();
				expect(countInk(shown)).toBeGreaterThan(0);
				expectSameImage(shown, new Uint8Array(exported.data.buffer));
			} finally {
				preview.dispose();
			}
		});

		it("should fit a frame of another shape inside the canvas on white", async () => {
			const session = startSession();
			session.addArtboard(createArtboard("ab", "Main", 0, 0, 600, 600));
			session.draw(strokePath("stroke-1", -150, 0, 150, 0));
			const document = session.document();

			const { renderer } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("Test renderer has no GPU device");

			const preview = await openPreview(renderer, device);
			try {
				// A 300x300 frame on the 400x300 canvas: shown at its own size in
				// the middle, with a 50px bar on either side.
				const exported = await preview.surface.renderToImageData(
					{ document, changedElements: undefined },
					document.artboards[0],
					0.5,
				);
				if (!exported) throw new Error("Render failed");

				const shown = await preview.pixels();
				const barWidth = (PREVIEW_WIDTH - exported.width) / 2;
				const framed = new Uint8Array(exported.data.length);
				const bars: number[] = [];
				for (let y = 0; y < PREVIEW_HEIGHT; y++) {
					const row = y * PREVIEW_WIDTH * 4;
					const frameStart = row + barWidth * 4;
					const frameEnd = frameStart + exported.width * 4;
					framed.set(
						shown.subarray(frameStart, frameEnd),
						y * exported.width * 4,
					);
					bars.push(
						...shown.subarray(row, frameStart),
						...shown.subarray(frameEnd, row + PREVIEW_WIDTH * 4),
					);
				}

				expect(countInk(framed)).toBeGreaterThan(0);
				expectSameImage(framed, new Uint8Array(exported.data.buffer));
				expect(bars.every((channel) => channel === 255)).toBe(true);
			} finally {
				preview.dispose();
			}
		});
	});

	// A surface fed each frame's change set keeps the filter bakes of elements
	// that did not change. Its twin re-runs every filter on every frame, which
	// is the picture the reuse must match.
	describe("when frames carry what changed since the previous one", () => {
		it("should preview them exactly as frames drawn from scratch", async () => {
			const { player, artboard } = recordBlurredSession();
			const { renderer } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("Test renderer has no GPU device");
			const cacheStores = countCacheTextureCreations(device);

			const tracked = await openPreview(renderer, device);
			const fresh = await openPreview(renderer, device);
			try {
				const frames = [await player.restart(), ...(await playToEnd(player))];
				let trackedStores = 0;
				for (const frame of frames) {
					const storesBefore = cacheStores.count;
					await tracked.surface.render(frame, artboard);
					trackedStores += cacheStores.count - storesBefore;
					// A cached bake follows the display zoom, so the reference has
					// to be cached too. Marking every element changed makes it
					// re-run every filter under that same rule. The recording
					// deletes nothing, so no id is missing from the set.
					await fresh.surface.render(
						{
							document: frame.document,
							changedElements: {
								upserted: new Set(Object.keys(frame.document.objects)),
								deleted: new Set(),
							},
						},
						artboard,
					);
					expectSameImage(await tracked.pixels(), await fresh.pixels());
				}

				expect(trackedStores).toBeGreaterThan(0);
				expect(trackedStores).toBeLessThan(countBlurredFrames(frames));
			} finally {
				tracked.dispose();
				fresh.dispose();
			}
		});

		it("should export them exactly as frames drawn from scratch", async () => {
			const { player, artboard } = recordBlurredSession();
			const { renderer } = await createTestRenderer();
			const device = renderer.getDevice();
			if (!device) throw new Error("Test renderer has no GPU device");
			const cacheStores = countCacheTextureCreations(device);

			const tracked = await openPreview(renderer, device);
			const fresh = await openPreview(renderer, device);
			try {
				const frames = [await player.restart(), ...(await playToEnd(player))];
				for (const frame of frames) {
					const trackedImage = await tracked.surface.renderToImageData(
						frame,
						artboard,
						1,
					);
					const freshImage = await fresh.surface.renderToImageData(
						{ document: frame.document, changedElements: undefined },
						artboard,
						1,
					);
					if (!trackedImage || !freshImage) throw new Error("Render failed");
					expectSameImage(
						new Uint8Array(trackedImage.data.buffer),
						new Uint8Array(freshImage.data.buffer),
					);
				}

				expect(cacheStores.count).toBeGreaterThan(0);
				expect(cacheStores.count).toBeLessThan(countBlurredFrames(frames));
			} finally {
				tracked.dispose();
				fresh.dispose();
			}
		});
	});
});

/** Render one frame through a real TimelapsePreviewSurface and read it back. */
async function drawToPreview(
	renderer: Awaited<ReturnType<typeof createTestRenderer>>["renderer"],
	device: GPUDevice,
	document: Document,
	artboard: Artboard,
): Promise<Uint8Array> {
	const preview = await openPreview(renderer, device);
	try {
		await preview.surface.render(
			{ document, changedElements: undefined },
			artboard,
		);
		return await preview.pixels();
	} finally {
		preview.dispose();
	}
}

/** A real TimelapsePreviewSurface on its own canvas, whose frame can be read back. */
async function openPreview(
	renderer: Awaited<ReturnType<typeof createTestRenderer>>["renderer"],
	device: GPUDevice,
) {
	const canvas = createPreviewCanvas(device);
	const surface = await TimelapsePreviewSurface.create(
		renderer,
		canvas.element,
	);
	return {
		surface,
		pixels: () =>
			captureTexturePixels(
				device,
				canvas.presented(),
				PREVIEW_WIDTH,
				PREVIEW_HEIGHT,
			),
		dispose: () => surface.dispose(),
	};
}

/**
 * Compare the images themselves, not a summary of them. A count of dark pixels
 * matches between pictures that look nothing alike, so it cannot stand in for
 * the frame's content.
 */
function expectSameImage(actual: Uint8Array, expected: Uint8Array): void {
	expect(actual.length).toBe(expected.length);

	let differing = 0;
	let firstDifference = -1;
	for (let i = 0; i < expected.length; i++) {
		if (Math.abs(actual[i] - expected[i]) <= 1) continue;
		differing++;
		if (firstDifference < 0) firstDifference = i;
	}

	expect(
		differing,
		firstDifference < 0
			? "images match"
			: `first difference at byte ${firstDifference}: ${actual[firstDifference]} vs ${expected[firstDifference]}`,
	).toBe(0);
}

/**
 * A canvas whose WebGPU context hands out a real texture, so the presented
 * frame can be read back. The mock in visualRegression refuses
 * getCurrentTexture, which is why this path had no coverage.
 */
function createPreviewCanvas(device: GPUDevice) {
	let presented: GPUTexture | null = null;
	let format: GPUTextureFormat = "bgra8unorm";

	const context = {
		configure: (config: GPUCanvasConfiguration) => {
			format = config.format;
		},
		unconfigure: () => {},
		getCurrentTexture: () => {
			presented ??= device.createTexture({
				label: "Preview Canvas Texture",
				size: { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT },
				format,
				usage:
					GPUTextureUsage.RENDER_ATTACHMENT |
					GPUTextureUsage.TEXTURE_BINDING |
					GPUTextureUsage.COPY_SRC |
					GPUTextureUsage.COPY_DST,
			});
			return presented;
		},
	};

	const element = {
		width: PREVIEW_WIDTH,
		height: PREVIEW_HEIGHT,
		getContext: (type: string) => (type === "webgpu" ? context : null),
		getBoundingClientRect: () => ({
			width: PREVIEW_WIDTH,
			height: PREVIEW_HEIGHT,
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: PREVIEW_WIDTH,
			bottom: PREVIEW_HEIGHT,
			toJSON: () => ({}),
		}),
	};

	return {
		element: element as unknown as HTMLCanvasElement,
		presented: () => {
			if (!presented) throw new Error("The surface never acquired a texture");
			return presented;
		},
	};
}

/**
 * A document being edited through the real Yjs write path, with the timelapse
 * recorder wired up the way Paplico wires it.
 */
function startSession() {
	let objects: Record<string, AnyArtObject> = {};
	let pendingChanges: TimelapseChangeSet | null = null;

	const recorder = new TimelapseRecorder((id) => {
		const element = objects[id];
		if (!element) return null;
		return calculateElementBounds(element, new Map(Object.entries(objects)));
	});

	const provider = new YjsProvider({
		callbacks: {
			onDocumentUpdate: (next) => {
				objects = { ...next.objects };
			},
			onObjectsChange: (delta) => {
				for (const [id, obj] of delta.added) objects[id] = obj;
				for (const [id, obj] of delta.updated) objects[id] = obj;
				for (const id of delta.deleted) delete objects[id];
				pendingChanges = {
					upserted: new Set([...delta.added.keys(), ...delta.updated.keys()]),
					deleted: new Set(delta.deleted),
				};
			},
			onLayersUpdate: () => {},
			getCurrentLayerId: () => "layer-0",
			setCurrentLayerId: () => {},
		},
	});

	// Same hookup as Paplico: the provider delivers updates after its own sync.
	provider.on("update", (update) => {
		const changes = pendingChanges;
		pendingChanges = null;
		recorder.onYjsUpdate(update, changes);
	});

	provider.initializeDocument(createDefaultDocument("timelapse-preview"));

	return {
		draw: (element: Path) => provider.addElement("layer-0", element),
		addArtboard: (artboard: Artboard) => provider.addArtboard(artboard),
		document: () => extractDocumentFromYDoc(provider.ydoc),
		recording: () => {
			const data = recorder.getTimelapseData();
			if (!data) throw new Error("The session recorded nothing");
			return data;
		},
	};
}

async function replayToEnd(
	data: NonNullable<ReturnType<TimelapseRecorder["getTimelapseData"]>>,
	artboard: Artboard,
): Promise<Document> {
	let last: Document | null = null;
	const player = new TimelapsePlayer(
		data,
		{
			onFrame: (frame) => {
				last = frame.document;
			},
			onStateChange: () => {},
			getCompletedDocument: () => ({}) as Document,
		},
		artboard,
	);

	for (let i = 0; i < player.totalEvents; i++) await player.seekTo(i);
	player.dispose();

	if (!last) throw new Error("The player never emitted a frame");
	return last;
}

/**
 * A blurred stroke drawn first, then plain strokes, so most frames show the
 * blurred one unchanged next to something new.
 */
function recordBlurredSession() {
	const session = startSession();
	session.addArtboard(createArtboard("ab", "Main", 0, 0, 800, 600));
	const blurred = strokePath("blurred", -150, 0, 150, 0);
	session.draw({
		...blurred,
		filters: [
			...(blurred.filters ?? []),
			{
				uid: "blurred-blur",
				processor: "blur",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { radius: 8 } },
			},
		],
	});
	session.draw(strokePath("stroke-2", 0, -100, 0, 100));
	session.draw(strokePath("stroke-3", -100, -100, 100, 100));

	const artboard = session.document().artboards[0];
	const player = new TimelapsePlayer(
		session.recording(),
		{
			onFrame: () => {},
			onStateChange: () => {},
			getCompletedDocument: () => ({}) as Document,
		},
		artboard,
	);
	return { player, artboard };
}

/** Advance on the 30fps export clock until playback ends, collecting every frame. */
async function playToEnd(player: TimelapsePlayer): Promise<TimelapseFrame[]> {
	const frames: TimelapseFrame[] = [];
	while (!player.hasFinished) {
		const frame = await player.advanceBy(1000 / 30);
		if (frame) frames.push(frame);
	}
	return frames;
}

function countBlurredFrames(frames: TimelapseFrame[]): number {
	return frames.filter((frame) => frame.document.objects.blurred).length;
}

/** Count bakes stored into the filtered-element cache. */
function countCacheTextureCreations(device: GPUDevice): { count: number } {
	const counter = { count: 0 };
	const original = device.createTexture.bind(device);
	device.createTexture = ((descriptor: GPUTextureDescriptor) => {
		if (CACHE_TEXTURE_LABELS.includes(descriptor.label ?? "")) counter.count++;
		return original(descriptor);
	}) as typeof device.createTexture;
	return counter;
}

/** Pixels darker than the white background, i.e. drawn on. */
function countInk(pixels: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		if (pixels[i] < 128) count++;
	}
	return count;
}

/** Straight black stroke, 24 units wide. */
function strokePath(
	id: string,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): Path {
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: [
			{
				start: { x: x1, y: y1 },
				cp1: { x: x1, y: y1 },
				cp2: { x: x2, y: y2 },
				end: { x: x2, y: y2 },
				startPressure: 1,
				endPressure: 1,
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
		],
		filters: [
			{
				uid: `${id}-appearance`,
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
						brushSettings: createStrokeBrushSettings(24),
					},
				},
			},
		],
	};
}

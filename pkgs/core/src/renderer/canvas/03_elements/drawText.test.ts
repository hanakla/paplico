import { beforeEach, describe, expect, it, vi } from "vitest";
import { localAppearances } from "../../../document/appearancePresets";
import { createIdentityTransform } from "../../../document/factory";
import type {
	FillAppearance,
	Filter,
	Path,
	TextElement,
} from "../../../schema";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import type {
	TextGlyphPath,
	TextRenderer,
} from "../../../typography/TextRenderer";
import { calculateSegmentListBounds } from "../../../utils/geometry/measure/pathBounds";
import { brandLocalBBox } from "../../../utils/geometry/primitives/box";
import {
	applyRotate3DWithContext,
	createRotate3DProjectionContext,
} from "../../filters/Rotate3DFilter/Rotate3DFilter";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import { drawPath } from "./drawPath";
import {
	drawText,
	loadTextPaths,
	measureLoadedTexts,
	resolveTextElementDrawPaths,
} from "./drawText";

// The test setup loads the renderer before the mocks below exist.
vi.hoisted(() => vi.resetModules());
vi.mock("./drawPath", () => ({ drawPath: vi.fn(() => false) }));

const LEFT_FILL = createFill("left", 1);
const RIGHT_FILL = createFill("right", 0);

describe("drawText", () => {
	beforeEach(() => {
		vi.mocked(drawPath).mockClear();
	});

	it("should draw nothing and report a pending load until the layout lands", async () => {
		const harness = createHarness();
		expect(harness.draw(createText())).toBe(true);
		expect(harness.draw(createText())).toBe(true);
		expect(harness.textElementToPaths).toHaveBeenCalledTimes(1);
		expect(drawPath).not.toHaveBeenCalled();

		await flushAsync();
		expect(harness.draw(createText())).toBe(false);
		expect(drawPath).toHaveBeenCalledTimes(1);
	});

	it("should keep drawing the stale outlines while a new layout is loading", async () => {
		const harness = createHarness();
		await loadTextPaths(harness.textRenderer, harness.docCaches, createText())
			?.done;
		harness.setCacheKey("text:2");
		harness.docCaches.staleTextPaths.set(
			"text:1",
			harness.docCaches.textPaths.get("text:1")!,
		);

		expect(harness.draw(createText())).toBe(true);
		expect(drawPath).toHaveBeenCalledTimes(1);
	});

	it("should not report a layout that keeps failing as pending", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const harness = createHarness();
		harness.textElementToPaths.mockRejectedValue(new Error("no font"));

		expect(harness.draw(createText())).toBe(true);
		await flushAsync();
		expect(harness.draw(createText())).toBe(false);
		await flushAsync();
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
	});

	it("should ignore a layout that was invalidated while it was loading", async () => {
		const harness = createHarness();
		const load = loadTextPaths(
			harness.textRenderer,
			harness.docCaches,
			createText(),
		);
		harness.docCaches.pendingTextLoads.clear();
		await load?.done;
		expect(harness.docCaches.textPaths.size).toBe(0);
	});

	it("should hand drawPath the same path objects for an unchanged text", async () => {
		const harness = createHarness();
		const text = createText();
		await loadTextPaths(harness.textRenderer, harness.docCaches, text)?.done;
		harness.draw(text);
		harness.draw(text);
		const [first, second] = readDrawnPaths();
		expect(second).toBe(first);
	});

	it("should move the glyphs to the text's position and record its bounds", async () => {
		const harness = createHarness();
		const text = createText({
			x: 100,
			y: 50,
			transform: { ...createIdentityTransform(), x: 1_000 },
		});
		await loadTextPaths(harness.textRenderer, harness.docCaches, text)?.done;
		harness.draw(text);

		expect(
			calculateSegmentListBounds(readDrawnPaths()[0].segments),
		).toMatchObject({ minX: 100, minY: 50, maxX: 130, maxY: 60 });
		const bounds = harness.docCaches.measuredTextBounds.get("text");
		expect(bounds?.localBounds).toMatchObject({ minX: 100, maxX: 130 });
		expect(bounds?.worldBounds).toMatchObject({ minX: 1_100, maxX: 1_130 });
		expect(harness.localBounds.get("text")).toBe(bounds?.localBounds);
	});

	it("should turn every run around the center of the whole text", async () => {
		const harness = createHarness([
			createGlyph(0, LEFT_FILL),
			createGlyph(20, RIGHT_FILL),
		]);
		const params = { rotateX: 0, rotateY: 45, rotateZ: 0, perspective: 60 };
		const text = createText({
			filters: [createFilter("3d-rotate", params), createFilter("content", {})],
		});
		await loadTextPaths(harness.textRenderer, harness.docCaches, text)?.done;
		harness.draw(text);

		const glyphs = [
			closedRectSegments(0, 0, 10, 10),
			closedRectSegments(20, 0, 30, 10),
		];
		const context = createRotate3DProjectionContext(params, glyphs.flat(), {
			minX: 0,
			minY: 0,
			maxX: 30,
			maxY: 10,
		});
		const drawn = readDrawnPaths();
		expect(drawn).toHaveLength(2);
		for (const [i, path] of drawn.entries()) {
			const expected = applyRotate3DWithContext(glyphs[i], context!);
			expect(path.segments.map(({ end }) => end)).toEqual(
				expected.map(({ end }) => end),
			);
		}
	});

	it("should measure a text again when its outlines change without it", async () => {
		const glyphs = [createGlyph(0, LEFT_FILL)];
		const harness = createHarness(glyphs);
		const text = createText();
		const { textRenderer, docCaches } = harness;
		const measure = () => {
			measureLoadedTexts(textRenderer, docCaches, { text });
			return docCaches.measuredTextBounds.get("text")?.localBounds.maxX;
		};
		await loadTextPaths(textRenderer, docCaches, text)?.done;
		expect(measure()).toBe(30);

		const [cacheKey] = docCaches.textPaths.keys();
		const outlines = docCaches.textPaths.get(cacheKey);
		if (!outlines) throw new Error("Expected stored outlines");
		docCaches.textPaths.set(cacheKey, {
			...outlines,
			localBounds: brandLocalBBox({
				...outlines.localBounds,
				maxX: 90,
				width: 90,
			}),
		});
		docCaches.measuredTexts = null;

		expect(measure()).toBe(90);
	});

	it("should paint the appearances of an axis path beneath each draw of the text that carries it", async () => {
		const harness = createHarness();
		harness.setAxisPath({
			type: "path",
			id: "axis",
			opacity: 0,
			blendMode: "normal",
			transform: createIdentityTransform(),
			filters: [LEFT_FILL],
			segments: closedRectSegments(0, 0, 40, 40),
		});
		const text = createText({
			axisBinding: {
				mode: "inShape",
				pathObjectId: "axis",
			} as TextElement["axisBinding"],
		});
		await loadTextPaths(harness.textRenderer, harness.docCaches, text)?.done;
		harness.draw(text, true);
		harness.draw(text, true);
		harness.draw(text, false);

		expect(readDrawnPaths().map(({ id }) => id)).toEqual([
			"axis",
			"text::text-run-0",
			"axis",
			"text::text-run-0",
			"text::text-run-0",
		]);
		// The empty part of the region belongs to the text as well.
		expect(
			harness.docCaches.measuredTextBounds.get("text")?.localBounds,
		).toMatchObject({ minX: 0, minY: 0, maxX: 40, maxY: 40 });
	});
});

describe("resolveTextElementDrawPaths", () => {
	const { defaultStyle } = createText();

	it("should join glyphs that share a fill into one path", () => {
		const paths = resolveTextElementDrawPaths(
			createText(),
			[createGlyph(0, LEFT_FILL), createGlyph(20, LEFT_FILL)],
			defaultStyle,
		);
		expect(paths).toHaveLength(1);
		expect(paths[0].segments).toHaveLength(8);
		expect(paths[0].segments[4].isMoved).toBe(true);
	});

	it("should paint an element fill once over runs that are filled differently", () => {
		const elementFill = createFill("element", 0.5);
		const paths = resolveTextElementDrawPaths(
			createText({ filters: [createFilter("content", {}), elementFill] }),
			[createGlyph(0, LEFT_FILL), createGlyph(20, RIGHT_FILL)],
			defaultStyle,
		);
		expect(paths.map(({ segments }) => segments.length)).toEqual([4, 4, 8]);
		expect(localAppearances(paths[2].filters)).toEqual([elementFill]);
	});

	it("should keep the layers of a color glyph in order when two share a fill", () => {
		const paths = resolveTextElementDrawPaths(
			createText(),
			[LEFT_FILL, RIGHT_FILL, LEFT_FILL].map((fill) => ({
				...createGlyph(0, fill),
				colorLayer: true as const,
			})),
			defaultStyle,
		);
		expect(
			paths.map(({ filters }) => localAppearances(filters)[0].uid),
		).toEqual(["left", "right", "left"]);
	});
});

function createHarness(glyphs: TextGlyphPath[] = [createWideGlyph()]) {
	let cacheKey = "text:1";
	let axisPath: Path | null = null;
	const textElementToPaths = vi.fn(async ({ x, y }: TextElement) => ({
		paths: glyphs,
		bounds: brandLocalBBox({
			minX: x,
			minY: y,
			maxX: x + 30,
			maxY: y + 10,
			width: 30,
			height: 10,
		}),
	}));
	const textRenderer = {
		computeTextCacheKey: () => cacheKey,
		getFlowHead: (element: TextElement) => element,
		getAxisPathObject: () => axisPath,
		getAxisLocalSegments: () => axisPath?.segments ?? null,
		textElementToPaths,
	} as unknown as TextRenderer;
	const docCaches = {
		textPaths: new Map(),
		staleTextPaths: new Map(),
		pendingTextLoads: new Map(),
		failedTextLoads: new Set(),
		measuredTextBounds: new Map(),
		textDraws: new WeakMap(),
		expandAppearancePresets: (element: TextElement) => element,
		placedTextOutlines: new WeakMap(),
		appearancePasses: new WeakMap(),
		fillGeometryHashes: new WeakMap(),
	} as unknown as DocumentCaches;
	const localBounds = new Map();

	type DrawTextArgs = Parameters<typeof drawText>;
	const unused = {} as never;
	return {
		textRenderer,
		textElementToPaths,
		docCaches,
		localBounds,
		setCacheKey(key: string) {
			cacheKey = key;
		},
		setAxisPath(path: Path) {
			axisPath = path;
		},
		draw: (element: TextElement, paintsAxisPath = false) =>
			drawText(
				unused,
				unused,
				{ getHandler: () => undefined },
				textRenderer,
				unused,
				unused,
				null,
				docCaches,
				null,
				{ localBounds } as unknown as DrawTextArgs[9],
				{},
				unused,
				element,
				3,
				unused,
				1,
				paintsAxisPath,
			),
	};
}

/** The path argument of every `drawPath` call, in order. */
function readDrawnPaths(): Path[] {
	return vi.mocked(drawPath).mock.calls.map((call) => call[11]);
}

function createText(overrides: Partial<TextElement> = {}): TextElement {
	return {
		type: "text",
		id: "text",
		x: 0,
		y: 0,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		content: { paragraphs: [] },
		defaultStyle: { fontSize: 10, fill: null, stroke: null, strokeWidth: 1 },
		filters: [],
		...overrides,
	} as unknown as TextElement;
}

function createGlyph(x: number, fill: FillAppearance): TextGlyphPath {
	return {
		type: "path",
		id: `glyph-${x}`,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [fill],
		segments: closedRectSegments(x, 0, x + 10, 10),
	};
}

function createWideGlyph(): TextGlyphPath {
	return {
		...createGlyph(0, LEFT_FILL),
		segments: closedRectSegments(0, 0, 30, 10),
	};
}

function createFill(uid: string, r: number): FillAppearance {
	return {
		uid,
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: { type: "solid", color: { type: "rgb", r, g: 0, b: 0, a: 1 } },
			},
		},
	};
}

function createFilter(processor: string, params: unknown): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

async function flushAsync(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

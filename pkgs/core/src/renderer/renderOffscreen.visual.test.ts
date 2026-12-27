import { describe, expect, it, vi } from "vitest";
import type { Scene3DRenderRequest, Scene3DServiceApi } from "../scene3d/types";
import type { AnyArtObject, Document, Path } from "../schema";
import {
	BLUE,
	createImageFile,
	createImageTipDocument,
	documentOf,
	exportPixels,
	GREEN,
	HEIGHT,
	isColor,
	mixingStroke,
	ORIGIN,
	openView,
	patternFill,
	RED,
	type RGB,
	rect,
	stubBitmapUploads,
	textElement,
	WHITE,
	WIDTH,
	wrapPixels,
} from "../testUtils/canvasView";

describe("exports beside a live canvas", () => {
	it("should leave the live canvas alone when an export draws an older document", async () => {
		const view = await openView();
		const a = (color: RGB) => rect("a", { x: -100, y: 0 }, 100, 100, color);
		const b = (x: number) => rect("b", { x, y: 0 }, 100, 100, GREEN);
		const before = documentOf([a(RED), b(100)]);
		const edit = (...elements: AnyArtObject[]): Document => ({
			...before,
			objects: Object.fromEntries(elements.map((item) => [item.id, item])),
		});
		const edited = edit(a(BLUE), b(150));
		await view.draw(before);
		await view.draw(edit(a(BLUE), b(100)), ["a"]);

		await view.renderer.renderWorldRegionToImageData(
			{ centerX: 0, centerY: 0, worldWidth: 100, worldHeight: 100 },
			1,
			before,
		);
		await view.draw(edited, ["b"]);
		view.renderer.invalidateDocumentCache();
		const pixels = await view.draw(edited, []);

		expect(pixels.at(300, 300)).toEqual([0, 0, 255]);
	});

	it("should apply the exposure of an HDR document, except where it is left out", async () => {
		const { renderer } = await openView();
		const document = documentOf([rect("a", ORIGIN, 100, 100, [0.4, 0.4, 0.4])]);
		const read = async (exposure: number, withoutHdrExposure = false) => {
			const image = await renderer.renderWorldRegionToImageData(
				{ centerX: 0, centerY: 0, worldWidth: 10, worldHeight: 10 },
				1,
				{ ...document, hdr: { enabled: true, exposure } },
				{ withoutHdrExposure },
			);
			return image?.data[0];
		};

		expect(await read(0)).toBeCloseTo(102, -0.5);
		expect(await read(1)).toBe(141);
		expect(await read(1, true)).toBe(102);
	});

	it("should draw a masked element inside a pattern in the first export", async () => {
		const { renderer } = await openView();
		const tile: Path = {
			...rect("tile", ORIGIN, 20, 20, RED),
			mask: { elementIds: ["tile-mask"] },
		};
		const document = documentOf(
			[rect("filled", ORIGIN, 200, 200, RED, patternFill("def"))],
			[tile, rect("tile-mask", { x: -5, y: 0 }, 10, 20, WHITE)],
		);
		document.defs = {
			def: {
				id: "def",
				kind: "pattern",
				rootElementIds: ["tile"],
				tile: { width: 20, height: 20 },
			},
		};

		const pixels = await exportPixels(renderer, document);

		const painted = pixels.count(([r, g]) => r > 200 && g < 60);
		expect(painted).toBeGreaterThan(18_000);
		expect(painted).toBeLessThan(24_000);
	});

	it("should draw the path of a text in every cell of a pattern", async () => {
		const { renderer } = await openView();
		const text = textElement("text", "■");
		text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
		const document = documentOf(
			[rect("filled", ORIGIN, 200, 200, RED, patternFill("def"))],
			[text, rect("axis", ORIGIN, 60, 60, BLUE)],
		);
		document.defs = {
			def: {
				id: "def",
				kind: "pattern",
				rootElementIds: ["text"],
				tile: { width: 100, height: 100 },
			},
		};

		const pixels = await exportPixels(renderer, document);

		expect(
			pixels.count(([r, g, b]) => b > 200 && r < 60 && g < 60),
		).toBeGreaterThan(6_000);
	});

	it.each([
		["dab", {}],
		[
			"mixing",
			{
				properties: {
					size: { base: 30 },
					spacing: { base: 0.1 },
					flow: { base: 1 },
					colorRate: { base: 1 },
					alphaRate: { base: 1 },
					smudgeLength: { base: 0 },
				},
				mixing: {
					enabled: true,
					mode: "dulling",
					sampleRadius: 0.5,
					sampleTrail: 0,
					blendStyle: 1,
				},
			},
		],
	] as const)("should wait for the tip of a %s brush in the first export", async (_name, settings) => {
		const { renderer } = await openView();
		stubBitmapUploads(renderer);
		const document = createImageTipDocument(settings);

		const pixels = await exportPixels(renderer, document);

		expect(pixels.count(([r, g]) => r > 200 && g < 60)).toBeGreaterThan(3_000);
	});

	it("should wait for the grain of a brush in the first export", async () => {
		const { renderer } = await openView();
		stubBitmapUploads(renderer, { value: 0 });
		const document = createImageTipDocument({
			tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
			grain: {
				source: { kind: "file", resourceUid: "file" },
				scale: 40,
				mode: "multiply",
				randomOffsetPerStroke: false,
			},
		});

		const pixels = await exportPixels(renderer, document);

		// A black grain leaves nothing of the stroke.
		expect(pixels.count(([r, g]) => r > 200 && g < 60)).toBe(0);
	});

	it("should draw an export whose caches are dropped while it waits", async () => {
		const { renderer } = await openView();
		const document = createImageTipDocument({});
		stubBitmapUploads(renderer, {
			onUpload: () => renderer.dropDocumentCaches(document.id),
		});

		const pixels = await exportPixels(renderer, document);

		expect(pixels.count(([r, g]) => r > 200 && g < 60)).toBeGreaterThan(3_000);
	});

	it("should not wait again for the tip of a brush that cannot be read", async () => {
		const reported = vi.spyOn(console, "error").mockImplementation(() => {});
		const { renderer, recordPassLabels } = await openView();
		const document = createImageTipDocument({});
		document.resources = {
			file: { ...createImageFile(), bin: new Uint8Array(4) },
		};
		await exportPixels(renderer, document);
		const labels = recordPassLabels();

		await exportPixels(renderer, document);

		const scenePasses = labels.filter((label) => label === labels[0]);
		expect(scenePasses).toHaveLength(1);
		expect(reported).toHaveBeenCalledTimes(1);
		reported.mockRestore();
	});
});

describe("exports of one renderer", () => {
	it("should mix a stroke with what lies beneath it in each export", async () => {
		const { renderer } = await openView();
		const createDocument = (color: RGB) =>
			documentOf([
				rect("field", ORIGIN, 600, 200, color),
				mixingStroke("stroke", 500),
			]);
		await exportPixels(renderer, createDocument(GREEN));

		const pixels = await exportPixels(renderer, createDocument(BLUE));

		expect(pixels.at(250, 300)).toEqual([0, 0, 255]);
	});

	it("should keep the 3D scene of an export while another one ends", async () => {
		const { renderer } = await openView();
		const scene = (id: string) =>
			({
				...rect(id, ORIGIN, 0, 0, RED),
				type: "scene3d",
				sceneId: "scene",
				camera: {
					projection: "perspective",
					position: [0, 0, 5],
					target: [0, 0, 0],
					fovDeg: 45,
				},
				x: 0,
				y: 0,
				width: 100,
				height: 100,
				displayMode: "flat",
				includeInExport: true,
			}) as unknown as AnyArtObject;
		const createDocument = (element: AnyArtObject): Document => ({
			...documentOf([element]),
			scenes3d: { scene: { id: "scene", nodes: [] } },
		});
		renderer.callbacks.getScene3DService = () =>
			({
				renderScene: async ({ width, height }: Scene3DRenderRequest) => ({
					width,
					height,
					data: new Uint8Array(width * height * 4).map((_, i) =>
						i % 4 === 0 || i % 4 === 3 ? 255 : 0,
					),
				}),
				getContextEpoch: () => 0,
				getAssetsEpoch: () => 0,
				listPendingLoads: () => [],
			}) as unknown as Scene3DServiceApi;
		const image: AnyArtObject = {
			...rect("image", { x: -300, y: 0 }, 0, 0, RED),
			type: "image",
			resourceUid: "file",
			x: -300,
			y: 0,
			width: 10,
			height: 10,
		} as unknown as AnyArtObject;
		const slowDocument = createDocument(scene("slow"));
		slowDocument.objects.image = image;
		slowDocument.resources = { file: createImageFile() };
		const artboard = {
			id: "artboard",
			name: "Artboard",
			x: 0,
			y: 0,
			width: WIDTH,
			height: HEIGHT,
		};

		const [slow, fast] = await Promise.all(
			[slowDocument, createDocument(scene("fast"))].map((document) =>
				renderer.renderArtboardToImageData(artboard, document),
			),
		);

		for (const exported of [slow, fast]) {
			if (!exported) throw new Error("Expected an image");
			const pixels = wrapPixels(new Uint8Array(exported.data));
			expect(pixels.count(isColor(RED))).toBeGreaterThanOrEqual(10_000);
		}
	});
});

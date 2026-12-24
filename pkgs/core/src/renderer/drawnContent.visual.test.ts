import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import {
	createDefaultDocument,
	createMeshWarpObject,
	createStrokeBrushSettings,
} from "../document/factory";
import type { Scene3DRenderRequest, Scene3DServiceApi } from "../scene3d/types";
import {
	type AnyArtObject,
	type BlendMode,
	type BrushSettings,
	createDefaultContentAppearance,
	type Document,
	type FillAppearance,
	type Filter,
	type Path,
	type StrokeAppearance,
	type TextElement,
} from "../schema";
import { NOTO_SANS_JP_POST_SCRIPT_NAME } from "../testUtils/fontSetup";
import { mockDocument, mockGroup, mockLayer } from "../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../testUtils/svgFixtures";
import { createTestTextElement } from "../testUtils/typographyFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
} from "../testUtils/visualRegression";
import { buildDocumentTextResolver } from "../typography/documentTextResolver";
import { CanvasTarget } from "./CanvasTarget";
import type { RenderOrchestrator } from "./RenderOrchestrator";
import type { FrameRequest } from "./types";

const WIDTH = 800;
const HEIGHT = 600;
const ORIGIN = { x: 0, y: 0 };
const RED = [1, 0, 0] as const;
const GREEN = [0, 1, 0] as const;
const BLUE = [0, 0, 1] as const;
const WHITE = [1, 1, 1] as const;

type RGB = readonly [number, number, number];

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

	it("should drop the caches of an isolated target when it is disposed", async () => {
		const { renderer, canvas } = await openView();
		const document = documentOf([rect("a", ORIGIN, 100, 100, RED)]);
		document.artboards = [
			{ id: "ab", name: "ab", x: 0, y: 0, width: 100, height: 100 },
		];
		const { documentCaches } = renderer as unknown as {
			documentCaches: { readonly size: number };
		};
		const sizeBefore = documentCaches.size;

		for (let i = 0; i < 3; i++) {
			const target = new CanvasTarget(canvas.canvas, {
				id: `isolated-${i}`,
				pixelRatio: 1,
			});
			await renderer.initCanvasTarget(target, { isolated: true });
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
		renderer.setScene3DServiceProvider(
			() =>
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
				}) as unknown as Scene3DServiceApi,
		);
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

describe("appearances", () => {
	it("should multiply a fill of a text with the fill beneath it", async () => {
		const { renderer } = await openView();
		const text = textElement("t", "■■■");
		text.filters = [
			solidFillAppearance(...RED),
			{ ...solidFillAppearance(...BLUE), blendMode: "multiply" },
		];

		const pixels = await exportPixels(renderer, documentOf([text]));

		expect(pixels.count(isColor([0, 0, 0]))).toBeGreaterThan(500);
		expect(pixels.count(isColor(BLUE))).toBe(0);
	});

	it("should apply the opacity of a fill with a filter of its own once", async () => {
		const { renderer } = await openView();
		const fill = {
			...solidFillAppearance(...RED),
			opacity: 0.5,
			subFilters: [blur(1)],
		};

		const pixels = await exportPixels(
			renderer,
			documentOf([rect("a", ORIGIN, 200, 200, RED, fill)]),
		);

		expect(pixels.at(400, 300)[1]).toBeGreaterThan(125);
		expect(pixels.at(400, 300)[1]).toBeLessThan(130);
	});

	it("should show a filter in full that runs after another one", async () => {
		const { renderer } = await openView();
		const shape = rect("shape", ORIGIN, 100, 100, RED);
		shape.filters = [
			...(shape.filters ?? []),
			filter("svg:offset", { in: "previous", dx: 0, dy: 60 }),
			{
				...filter("svg:offset", { in: "previous", dx: 0, dy: 60 }),
				uid: "second",
			},
		];

		const pixels = await exportPixels(renderer, documentOf([shape]));

		expect(pixels.count(isColor(RED))).toBe(10_000);
	});

	it("should apply the opacity of an element made of glass", async () => {
		const { renderer } = await openView();
		const createDocument = (opacity: number | null) => {
			const glass = {
				...rect("glass", ORIGIN, 200, 200, WHITE),
				opacity: opacity ?? 1,
			};
			glass.filters = [
				...(glass.filters ?? []),
				filter("extrude3d", {
					depth: 40,
					rotationDeg: [25, -30, 0],
					perspective: 20,
					material: {
						shading: "lambert",
						lightDir: [0, 0, 1],
						refraction: 1.5,
					},
				}),
			];
			const backdrop = [
				rect("left", { x: -100, y: 0 }, 200, 400, RED),
				rect("right", { x: 100, y: 0 }, 200, 400, BLUE),
			];
			return documentOf(opacity === null ? backdrop : [...backdrop, glass]);
		};

		const [bare, whole, half] = [
			await exportPixels(renderer, createDocument(null)),
			await exportPixels(renderer, createDocument(1)),
			await exportPixels(renderer, createDocument(0.5)),
		];

		let differing = 0;
		for (let y = 200; y < 400; y += 5) {
			for (let x = 300; x < 500; x += 5) {
				const expected = bare
					.at(x, y)
					.map((value, i) => (value + whole.at(x, y)[i]) / 2);
				if (whole.at(x, y).some((value, i) => value !== bare.at(x, y)[i])) {
					differing++;
				}
				for (const [i, value] of half.at(x, y).entries()) {
					expect(Math.abs(value - expected[i])).toBeLessThan(6);
				}
			}
		}
		expect(differing).toBeGreaterThan(100);
	});

	it("should blur a stroke that knocks out what lies beneath", async () => {
		const { renderer } = await openView();
		const shape: Path = {
			...rect("shape", ORIGIN, 100, 100, BLUE),
			compositionMode: "knockout",
		};
		const outline = stroke(RED, 20, "outside");
		shape.filters = [
			...(shape.filters ?? []),
			{ ...outline, opacity: 0, subFilters: [blur(10)] },
		];
		const group = {
			...mockGroup("group", ["under", "shape"]),
			compositionMode: "knockout" as const,
		};
		const document = documentOf(
			[rect("back", ORIGIN, 400, 400, RED), group],
			[rect("under", ORIGIN, 300, 300, GREEN), shape],
		);

		const pixels = await exportPixels(renderer, document);

		// The stroke ends 70 from the center. Its blur leaves some green inside
		// that edge and takes some away outside.
		const [, insideGreen] = pixels.at(400 + 66, 300);
		const [, outsideGreen] = pixels.at(400 + 72, 300);
		expect(insideGreen).toBeGreaterThan(20);
		expect(outsideGreen).toBeLessThan(230);
	});

	it("should show the filtered backdrop of an element that also knocks out", async () => {
		const { renderer } = await openView();
		const createDocument = (compositionMode: Path["compositionMode"]) => {
			const glass: Path = {
				...rect("glass", ORIGIN, 200, 100, RED),
				compositionMode,
			};
			glass.filters = [
				...(glass.filters ?? []),
				{ ...blur(10), applyToBackdrop: true },
			];
			return documentOf([rect("beneath", ORIGIN, 200, 200, GREEN), glass]);
		};

		const pixels = await exportPixels(renderer, createDocument("knockout"));

		const expected = await exportPixels(renderer, createDocument("normal"));
		expect(pixels.at(400, 300)).toEqual([0, 255, 0]);
		expect(pixels.at(305, 300)).toEqual(expected.at(305, 300));
	});

	it("should draw the combined shape of a path union whose content is blurred", async () => {
		const { renderer } = await openView();
		const group = {
			...mockGroup("group", ["a", "b"]),
			filters: [
				filter("path-union", {}),
				{ ...createDefaultContentAppearance(), subFilters: [blur(5)] },
			],
		};
		const document = documentOf(
			[group],
			[
				rect("a", { x: -30, y: 0 }, 100, 100, RED),
				rect("b", { x: 30, y: 0 }, 100, 100, RED),
			],
		);

		const pixels = await exportPixels(renderer, document);

		expect(pixels.at(400, 300)).toEqual([255, 0, 0]);
	});
});

describe("masks", () => {
	it("should keep the blur of mask content that also has a backdrop filter", async () => {
		const { renderer } = await openView();
		const owner: Path = {
			...rect("owner", ORIGIN, 400, 400, RED),
			mask: { elementIds: ["mask"] },
		};
		const mask = rect("mask", ORIGIN, 200, 200, WHITE);
		mask.filters = [
			...(mask.filters ?? []),
			{ ...filter("frost-glass", { size: 10 }), applyToBackdrop: true },
			blur(20),
		];

		const pixels = await exportPixels(renderer, documentOf([owner], [mask]));

		const [, green] = pixels.at(400 + 98, 300);
		expect(green).toBeGreaterThan(60);
		expect(green).toBeLessThan(200);
	});

	it("should show what a pan reveals of a mask inside a blurred group", async () => {
		const createDocument = () => {
			const child: Path = {
				...rect("child", { x: 625, y: 0 }, 750, 200, RED),
				mask: { elementIds: ["near", "far"] },
			};
			return documentOf(
				[{ ...mockGroup("group", ["child"]), filters: [blur(1)] }],
				[
					child,
					rect("near", { x: 350, y: 0 }, 200, 100, WHITE),
					rect("far", { x: 900, y: 0 }, 200, 100, WHITE),
				],
			);
		};
		const view = await openView();
		const document = createDocument();
		await view.draw(document, []);
		const viewport = { x: 600, y: 0, zoom: 1, rotation: 0 };

		await view.draw(document, [], { viewport, strategy: "viewportBlit" });
		const pixels = await view.draw(document, [], {
			viewport,
			strategy: "viewportSettle",
		});

		expect(pixels.at(700, 300)).toEqual([255, 0, 0]);
	});

	it("should keep the clip inside a mesh of a blurred group after a pan", async () => {
		const mesh = {
			...createMeshWarpObject(["clipped"], {
				minX: 250,
				minY: -100,
				maxX: 450,
				maxY: 100,
			}),
			id: "mesh",
		};
		const createDocument = (spotColor: RGB) =>
			documentOf(
				[
					rect("spot", { x: 350, y: 0 }, 200, 200, spotColor),
					{ ...mockGroup("group", ["mesh", "far"]), filters: [blur(1)] },
				],
				[
					mesh,
					{ ...mockGroup("clipped", ["clip", "child"]), clipPathId: "clip" },
					rect("clip", { x: 350, y: 0 }, 100, 100, WHITE),
					rect("child", { x: 350, y: 0 }, 200, 200, RED),
					rect("far", { x: 1000, y: 0 }, 400, 100, RED),
				],
			);
		const view = await openView();
		await view.draw(createDocument(GREEN), []);
		const viewport = { x: 400, y: 0, zoom: 1, rotation: 0 };
		await view.draw(createDocument(GREEN), [], {
			viewport,
			strategy: "viewportSettle",
		});

		// The group is drawn again over the spot, from what the pan kept of it.
		const pixels = await view.draw(createDocument(BLUE), ["spot"], {
			viewport,
		});

		expect(pixels.at(350, 300)).toEqual([255, 0, 0]);
		expect(pixels.at(350 + 80, 300)).toEqual([0, 0, 255]);
	});

	it("should follow the image in a mask inside a blurred group", async () => {
		const createDocument = (mask: AnyArtObject): Document => {
			const child: Path = {
				...rect("child", ORIGIN, 200, 200, RED),
				mask: { elementIds: [mask.id] },
			};
			const document = documentOf(
				[{ ...mockGroup("group", ["child"]), filters: [blur(1)] }],
				[child, mask],
			);
			return { ...document, resources: { file: createImageFile() } };
		};
		const square = rect("mask", ORIGIN, 100, 100, RED);
		const image = {
			...square,
			type: "image",
			resourceUid: "file",
			x: 0,
			y: 0,
			width: 100,
			height: 100,
		} as unknown as AnyArtObject;

		const masked = await (await openView()).settle(createDocument(image), []);

		const expected = await (await openView()).settle(
			createDocument(square),
			[],
		);
		expect(masked.at(400, 300)).toEqual(expected.at(400, 300));
	});

	it("should follow the shape that a masking text is set in", async () => {
		const view = await openView();
		const createDocument = (y: number) => {
			const owner: Path = {
				...rect("owner", ORIGIN, 600, 560, RED),
				mask: { elementIds: ["text"] },
			};
			const text = textElement("text", "■■■■■■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			return documentOf(
				[owner],
				[text, rect("axis", { x: 0, y }, 200, 100, WHITE)],
			);
		};
		await view.settle(createDocument(150));

		const pixels = await view.settle(createDocument(-100), ["axis"]);

		const rows = pixels.rowsOf(isColor(RED));
		expect(rows.length).toBeGreaterThan(0);
		expect(rows[0]).toBeGreaterThan(300);
	});

	it("should draw the path of two texts beneath the lower one, whatever the upper one is drawn from", async () => {
		const view = await openView();
		const [lower, upper] = ["lower", "upper"].map((id) => {
			const text = textElement(id, "■■■■■■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			return text;
		});
		const axis = rect("axis", ORIGIN, 200, 100, BLUE);
		const faintGroup = { ...mockGroup("group", ["upper"]), opacity: 0.001 };

		const pixels = await view.settle(
			documentOf([lower, faintGroup], [upper, axis]),
		);

		const lowerAlone = await view.settle(documentOf([lower], [axis]));
		const rows = pixels.rowsOf(isColor(BLUE));
		expect(rows.length).toBeGreaterThan(0);
		expect(rows).toEqual(lowerAlone.rowsOf(isColor(BLUE)));
	});

	it.each<[string, (chain: Filter[]) => Filter[]]>([
		["an element", (chain) => [solidFillAppearance(...RED), ...chain]],
		[
			"one appearance",
			(chain) => [{ ...solidFillAppearance(...RED), subFilters: chain }],
		],
		[
			"a backdrop",
			(chain) => chain.map((entry) => ({ ...entry, applyToBackdrop: true })),
		],
		[
			"a 3D solid",
			(chain) => [
				solidFillAppearance(...RED),
				filter("extrude3d", {
					depth: 25,
					rotationDeg: [20, 30, 0],
					perspective: 0,
					material: { shading: "flat", lightDir: [-0.5, 0.7, 1] },
				}),
				...chain,
			],
		],
	])("should keep the pattern of a filter on %s in place when a filter with a smaller margin joins", async (_name, createFilters) => {
		const view = await openView();
		const createShadow = (blurRadius: number) =>
			filter("drop-shadow", {
				offsetX: 0,
				offsetY: 0,
				blurRadius,
				spreadRadius: 0,
				shadowOpacity: 0,
			});
		const wave = filter("hk:wave", {
			amplitude: 30,
			frequency: 5,
			angleValue: 0,
			crossWave: false,
			time: 0,
		});
		const draw = (chain: Filter[]) =>
			view.settle(
				documentOf([
					rect("beneath", ORIGIN, 160, 60, BLUE),
					{
						...rect("waved", ORIGIN, 200, 100, RED),
						filters: createFilters(chain),
					},
				]),
			);

		const before = await draw([createShadow(20), wave]);

		const after = await draw([createShadow(20), createShadow(10), wave]);
		// The edges of a solid shift by less than a texel in a larger texture.
		expect(countChangedPixels(before, after)).toBeLessThan(100);
	});

	it.each<[string, Filter[], BlendMode]>([
		["a blended stroke", [], "screen"],
		["an effect of its own", [blur(8)], "normal"],
	])("should not fade the path of a text with a faint fill beside %s", async (_name, subFilters, blendMode) => {
		const view = await openView();
		const createDocument = (filters: Filter[]) => {
			const text = textElement("text", "■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			text.filters = filters;
			return documentOf([text], [rect("axis", ORIGIN, 200, 100, BLUE)]);
		};

		const faint = await view.settle(
			createDocument([
				{ ...solidFillAppearance(...RED), opacity: 0.3, subFilters },
				{ ...stroke(GREEN, 2, "center"), blendMode },
			]),
		);

		const plain = await view.settle(
			createDocument([solidFillAppearance(...RED)]),
		);
		expect(plain.count(isColor(BLUE))).toBeGreaterThan(5_000);
		expect(faint.count(isColor(BLUE))).toBeGreaterThan(
			plain.count(isColor(BLUE)) * 0.9,
		);
	});

	it("should draw the path of a text beneath all of its appearances", async () => {
		const view = await openView();
		const createDocument = (blendMode: BlendMode) => {
			const text = textElement("text", "■■■■■■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			text.filters = [
				solidFillAppearance(...RED),
				{ ...stroke(GREEN, 2, "center"), blendMode },
			];
			return documentOf([text], [rect("axis", ORIGIN, 200, 100, BLUE)]);
		};

		const blended = await view.settle(createDocument("screen"));

		const plain = await view.settle(createDocument("normal"));
		const isRed = ([r, g, b]: RGB) => r > 200 && g < 60 && b < 60;
		expect(plain.count(isRed)).toBeGreaterThan(100);
		expect(blended.count(isRed)).toBeGreaterThan(plain.count(isRed) * 0.8);
	});

	it("should show the content past the clip path of the clip group that is edited", async () => {
		const view = await openView();
		const group = {
			...mockGroup("group", ["child", "clip"]),
			clipPathId: "clip",
		};
		const document = documentOf(
			[group],
			[
				rect("child", ORIGIN, 300, 300, RED),
				rect("clip", ORIGIN, 100, 100, WHITE),
			],
		);

		const pixels = await view.draw(document, [], {
			editingScopeStack: [{ kind: "element", id: "group" }],
		});

		expect(pixels.count(isColor(RED))).toBe(90_000);
	});
});

describe("partial redraws", () => {
	it("should redraw all of a filter that turns a long shape", async () => {
		const view = await openView();
		const createDocument = (color: RGB) => {
			const shape = rect("shape", ORIGIN, 500, 40, color);
			shape.filters = [
				...(shape.filters ?? []),
				filter("hk:radial-rot-dir", {
					radialRate: 0,
					rotateAngle: 90,
					strength: 100,
					relativePos: 0,
					directionX: 0,
					directionY: 0,
					centerX: 0.5,
					centerY: 0.5,
					quality: 16,
				}),
			];
			return documentOf([shape]);
		};
		await view.settle(createDocument(RED));

		const pixels = await view.draw(createDocument(BLUE), ["shape"]);

		expect(pixels.count(([r, , b]) => r > b + 20)).toBe(0);
		expect(pixels.count(([r, , b]) => b > r + 20)).toBeGreaterThan(10_000);
	});

	it("should redraw the stroke of a clip path past the clipped content", async () => {
		const view = await openView();
		const createDocument = (color: RGB) => {
			const clip = rect("clip", ORIGIN, 200, 200, WHITE);
			clip.filters = [stroke(color, 10, "center")];
			return documentOf(
				[{ ...mockGroup("group", ["child", "clip"]), clipPathId: "clip" }],
				[rect("child", ORIGIN, 60, 60, GREEN), clip],
			);
		};
		await view.draw(createDocument(RED));

		const pixels = await view.draw(createDocument(BLUE), ["clip"]);

		expect(pixels.count(isColor(RED))).toBe(0);
		expect(pixels.count(isColor(BLUE))).toBeGreaterThan(7_000);
	});

	it("should show an image that arrived in the frame of an edit", async () => {
		const view = await openView();
		const createDocument = (x: number) => {
			const document = documentOf([
				{
					...rect("image", { x: -200, y: 0 }, 0, 0, RED),
					type: "image",
					resourceUid: "file",
					x: -200,
					y: 0,
					width: 100,
					height: 100,
					transform: rect("t", ORIGIN, 1, 1, RED).transform,
				} as unknown as AnyArtObject,
				rect("b", { x, y: 0 }, 50, 50, GREEN),
			]);
			document.resources = { file: createImageFile() };
			return document;
		};
		const requested = vi.fn();
		view.renderer.setOnRequestRender(requested);
		view.renderer.setOnRequestPartialRender(requested);
		await view.draw(createDocument(100), []);
		await vi.waitFor(() => expect(requested).toHaveBeenCalled());
		requested.mockClear();

		let pixels = await view.draw(createDocument(150), ["b"]);
		for (let i = 0; i < 5 && requested.mock.calls.length > 0; i++) {
			requested.mockClear();
			pixels = await view.draw(createDocument(150), [], {
				strategy: "overlayOnly",
			});
		}

		expect(pixels.count(isColor(RED))).toBe(10_000);
	});

	it("should update a filtered text when the text that flows into it changes", async () => {
		const view = await openView();
		const createDocument = (content: string) => {
			const layout = {
				boxWidth: 110,
				boxHeight: 50,
				wordWrap: true,
				overflow: "hidden" as const,
			};
			const head = textElement("head", content);
			Object.assign(head.layout, layout);
			head.x = -200;
			head.flow = { nextTextElementId: "tail" };
			const tail = textElement("tail", "");
			Object.assign(tail.layout, layout, { boxHeight: 200 });
			tail.x = 50;
			tail.filters = [solidFillAppearance(...RED), blur(1)];
			return documentOf([head, tail]);
		};
		const countTail = (pixels: Pixels) => pixels.count(([, g]) => g < 200, 440);
		const before = countTail(await view.settle(createDocument("■■■■■")));

		const after = countTail(
			await view.settle(createDocument("■■■■■■■■■"), ["head"]),
		);

		expect(before).toBeGreaterThan(0);
		expect(after).toBeGreaterThan(before + 500);
	});

	it("should redraw only the region of a preview that moves", async () => {
		const view = await openView();
		const document = documentOf([rect("a", { x: -200, y: 0 }, 50, 50, GREEN)]);
		const preview = (x: number): Partial<FrameRequest> => ({
			strategy: "overlayOnly",
			transientElements: new Map([
				[
					"preview",
					{
						layerId: "layer",
						element: rect("preview", { x, y: 0 }, 50, 50, RED),
					},
				],
			]),
		});
		await view.draw(document, []);
		await view.draw(document, [], preview(100));
		const passLabels = view.recordPassLabels();

		const pixels = await view.draw(document, [], preview(140));

		expect(passLabels).toContain("Scene RenderPass (partial)");
		expect(passLabels).not.toContain("Scene RenderPass");
		expect(pixels.count(isColor(RED))).toBe(2_500);
		expect(pixels.count(isColor(GREEN))).toBe(2_500);
	});

	it("should keep a text in a union while its new layout loads", async () => {
		const view = await openView();
		const createDocument = (y: number) => {
			const text = textElement("text", "■■");
			text.y = y;
			const union = filter("path-union", { operation: "union" });
			return documentOf(
				[{ ...mockGroup("group", ["text"]), filters: [union] }],
				[text],
			);
		};
		const countDrawn = (pixels: Pixels) => pixels.count(([, g]) => g < 128);
		const before = countDrawn(await view.settle(createDocument(0), []));
		view.renderer.invalidateTextCache("text");

		const after = countDrawn(await view.draw(createDocument(50), ["text"]));

		expect(before).toBeGreaterThan(0);
		expect(after).toBe(before);
	});

	it("should mix a stroke again after a part of it was erased", async () => {
		const view = await openView();
		const field = rect("field", ORIGIN, 600, 200, GREEN);
		const createDocument = (strokeErasure?: Path["strokeErasure"]) =>
			documentOf([field, { ...mixingStroke("stroke", 500, 1), strokeErasure }]);
		const isBrushColor = isColor(RED);
		const before = (await view.settle(createDocument(), [])).count(
			isBrushColor,
		);

		const erased = await view.settle(
			createDocument([
				{ t: 0, side1: 0.3, side2: 0.3 },
				{ t: 1, side1: 0.3, side2: 0.3 },
			]),
			["stroke"],
		);

		expect(before).toBeGreaterThan(0);
		expect(erased.count(isBrushColor)).toBeLessThan(before);
	});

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
		renderer.setOnRequestRender(requested);
		const slowText = textElement("slow", "■");
		await view.draw(documentOf([slowText]), []);
		const document = documentOf([slowText, textElement("fast", "■")]);
		requested.mockClear();
		await view.draw(document, ["fast"]);

		await vi.waitFor(() => expect(requested).toHaveBeenCalled());

		releaseSlow();
	});
});

// Helpers

interface Pixels {
	at(x: number, y: number): RGB;
	count(matches: (color: RGB) => boolean, fromX?: number): number;
	/** Rows that hold a pixel that matches, top first. */
	rowsOf(matches: (color: RGB) => boolean): number[];
}

function wrapPixels(data: Uint8Array): Pixels {
	const at = (x: number, y: number): RGB => {
		const i = (y * WIDTH + x) * 4;
		return [data[i], data[i + 1], data[i + 2]];
	};
	const countRow = (
		y: number,
		matches: (color: RGB) => boolean,
		fromX: number,
	) => {
		let count = 0;
		for (let x = fromX; x < WIDTH; x++) if (matches(at(x, y))) count++;
		return count;
	};
	const rows = Array.from({ length: HEIGHT }, (_, y) => y);
	return {
		at,
		count: (matches, fromX = 0) =>
			rows.reduce((sum, y) => sum + countRow(y, matches, fromX), 0),
		rowsOf: (matches) => rows.filter((y) => countRow(y, matches, 0) > 0),
	};
}

function countChangedPixels(before: Pixels, after: Pixels): number {
	let count = 0;
	for (let y = 0; y < HEIGHT; y++) {
		for (let x = 0; x < WIDTH; x++) {
			const color = after.at(x, y);
			if (before.at(x, y).some((v, i) => Math.abs(v - color[i]) > 8)) count++;
		}
	}
	return count;
}

function isColor([r, g, b]: RGB): (color: RGB) => boolean {
	return (color) =>
		color[0] === r * 255 && color[1] === g * 255 && color[2] === b * 255;
}

async function openView() {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Expected an initialized device");
	const draw = async (
		document: Document,
		changedIds?: readonly string[],
		overrides: Partial<FrameRequest> = {},
	): Promise<Pixels> => {
		renderer.setTextDocumentResolver(buildDocumentTextResolver(document));
		renderer.render(
			{
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				document,
				strategy: "full",
				changedElements: changedIds && {
					upserted: new Set(changedIds),
					deleted: new Set(),
				},
				...overrides,
			},
			null,
		);
		await device.queue.onSubmittedWorkDone();
		const texture = (
			canvas as unknown as { _context: GPUCanvasContext }
		)._context.getCurrentTexture();
		const pixels = await captureTexturePixels(device, texture, WIDTH, HEIGHT);
		if (texture.format.startsWith("bgra")) {
			for (let i = 0; i < pixels.length; i += 4) {
				[pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]];
			}
		}
		return wrapPixels(pixels);
	};
	return {
		renderer,
		canvas,
		draw,
		/** Report the change once, and draw a few more frames for what loads. */
		settle: async (document: Document, changedIds?: readonly string[]) => {
			let pixels = await draw(document, changedIds);
			for (let i = 0; i < 4; i++) {
				await new Promise((resolve) => setTimeout(resolve, 30));
				pixels = await draw(document, [], { strategy: "overlayOnly" });
			}
			return pixels;
		},
		/** Labels of the render passes that begin from now on. */
		recordPassLabels: (): string[] => {
			const labels: string[] = [];
			const createEncoder = device.createCommandEncoder.bind(device);
			vi.spyOn(device, "createCommandEncoder").mockImplementation((...args) => {
				const encoder = createEncoder(...args);
				const begin = encoder.beginRenderPass.bind(encoder);
				encoder.beginRenderPass = (descriptor) => {
					labels.push(descriptor.label ?? "");
					return begin(descriptor);
				};
				return encoder;
			});
			return labels;
		},
	};
}

async function exportPixels(
	renderer: RenderOrchestrator,
	document: Document,
): Promise<Pixels> {
	const texture = await renderer.renderViewportToTexture(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		document,
		WIDTH,
		HEIGHT,
	);
	const device = renderer.getDevice();
	if (!texture || !device) throw new Error("Expected a rendered texture");
	return wrapPixels(await captureTexturePixels(device, texture, WIDTH, HEIGHT));
}

function documentOf(
	drawn: AnyArtObject[],
	referenced: AnyArtObject[] = [],
): Document {
	return {
		...createDefaultDocument("doc"),
		...mockDocument(
			[...drawn, ...referenced],
			[
				mockLayer(
					"layer",
					drawn.map(({ id }) => id),
				),
			],
		),
	};
}

function rect(
	id: string,
	center: { x: number; y: number },
	width: number,
	height: number,
	color: RGB,
	fill: FillAppearance = solidFillAppearance(...color),
): Path {
	return rectPath(id, center, width, height, [fill]);
}

function textElement(id: string, content: string): TextElement {
	const text = createTestTextElement(content, { id });
	const style = {
		fontSource: {
			loaderId: "local",
			fontId: NOTO_SANS_JP_POST_SCRIPT_NAME,
		} as const,
		fontSize: 40,
		lineHeight: 1.2,
	};
	Object.assign(text.defaultStyle, style);
	for (const paragraph of text.content.paragraphs) {
		paragraph.lineHeight = style.lineHeight;
		for (const run of paragraph.runs) Object.assign(run.style, style);
	}
	text.filters = [solidFillAppearance(...RED)];
	return text;
}

function stroke(
	[r, g, b]: RGB,
	width: number,
	align: "center" | "outside",
	blendMode: BlendMode = "normal",
): StrokeAppearance {
	return {
		uid: `stroke-${r}-${g}-${b}`,
		processor: "stroke",
		opacity: 1,
		blendMode,
		paramData: {
			version: "1",
			params: {
				strokeColor: { type: "solid", color: { type: "rgb", r, g, b, a: 1 } },
				brushSettings: createStrokeBrushSettings(width, {
					align,
					lineCap: "butt",
					lineJoin: "miter",
					miterLimit: 4,
				}),
			},
		},
	} as StrokeAppearance;
}

/** A red stroke through the origin that picks up the color beneath it, but for
 *  the part `colorRate` of its own. */
function mixingStroke(id: string, length: number, colorRate = 0): Path {
	const path = rect(id, ORIGIN, 1, 1, RED);
	const line = {
		...path.segments[0],
		start: { x: -length / 2, y: 0 },
		cp1: ORIGIN,
		cp2: ORIGIN,
		end: { x: length / 2, y: 0 },
		isMoved: true,
		isClosed: false,
	};
	const appearance = stroke(RED, 30, "center");
	appearance.paramData.params.brushSettings = {
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: {
			size: { base: 30 },
			spacing: { base: 0.1 },
			flow: { base: 1 },
			colorRate: { base: colorRate },
			alphaRate: { base: 1 },
			smudgeLength: { base: 0 },
		},
		tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
		mixing: {
			enabled: true,
			mode: "dulling",
			sampleRadius: 0.5,
			sampleTrail: 0,
			blendStyle: 1,
		},
		randomSeed: 1,
	};
	return { ...path, segments: [line], filters: [appearance] };
}

/** Dawn for Node cannot upload the bitmaps of the polyfill, so each upload fills
 *  its texture with `value`. */
function stubBitmapUploads(
	renderer: RenderOrchestrator,
	{ value = 255, onUpload }: { value?: number; onUpload?: () => void } = {},
): void {
	const queue = renderer.getDevice()?.queue;
	if (!queue) throw new Error("Expected an initialized device");
	vi.spyOn(queue, "copyExternalImageToTexture").mockImplementation(
		(_source, { texture }) => {
			const { width, height } = texture;
			queue.writeTexture(
				{ texture },
				new Uint8Array(width * height * 4).fill(value),
				{ bytesPerRow: width * 4 },
				{ width, height },
			);
			onUpload?.();
		},
	);
}

/** A stroke of a brush whose tip is the file of `createImageFile`. */
function createImageTipDocument(overrides: Partial<BrushSettings>): Document {
	const appearance = stroke(RED, 30, "center");
	appearance.paramData.params.brushSettings = {
		...createImageTipBrush(),
		...overrides,
	};
	return {
		...documentOf([{ ...mixingStroke("line", 200), filters: [appearance] }]),
		resources: { file: createImageFile() },
	};
}

function createImageTipBrush(): BrushSettings {
	return {
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: {
			size: { base: 30 },
			spacing: { base: 0.1 },
			flow: { base: 1 },
		},
		tip: {
			kind: "image",
			sources: [{ kind: "file", resourceUid: "file" }],
			selection: "sequence",
			angleMode: "fixed",
		},
		randomSeed: 1,
	};
}

function filter(processor: string, params: Record<string, unknown>): Filter {
	return {
		uid: `filter-${processor}`,
		processor,
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: { version: "1", params },
	};
}

function blur(radius: number): Filter {
	return filter("blur", { radius });
}

function patternFill(defId: string): FillAppearance {
	const fill = solidFillAppearance(0, 0, 0);
	fill.paramData.params.fill = {
		type: "pattern",
		defId,
		scaleX: 1,
		scaleY: 1,
		rotation: 0,
		offsetX: 0,
		offsetY: 0,
	};
	return fill;
}

function createImageFile() {
	const png = new PNG({ width: 4, height: 4 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data.set([255, 0, 0, 255], i);
	}
	return {
		uid: "file",
		type: "file" as const,
		name: "file.png",
		mimeType: "image/png",
		hash: "file",
		bin: new Uint8Array(PNG.sync.write(png)),
	};
}

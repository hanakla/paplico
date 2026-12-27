import { describe, expect, it } from "vitest";
import { createMeshWarpObject } from "../../../document/factory";
import type {
	AnyArtObject,
	BlendMode,
	Document,
	Filter,
	Path,
} from "../../../schema";
import {
	BLUE,
	blur,
	countChangedPixels,
	createImageFile,
	documentOf,
	exportPixels,
	filter,
	GREEN,
	isColor,
	ORIGIN,
	openView,
	RED,
	type RGB,
	rect,
	stroke,
	textElement,
	WHITE,
} from "../../../testUtils/canvasView";
import { mockGroup } from "../../../testUtils/mockElements";
import { solidFillAppearance } from "../../../testUtils/svgFixtures";

describe("encodeMasks", () => {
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

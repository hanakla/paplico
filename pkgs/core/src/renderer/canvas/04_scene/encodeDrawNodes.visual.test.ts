import { describe, expect, it } from "vitest";
import { createDefaultContentAppearance, type Path } from "../../../schema";
import {
	BLUE,
	blur,
	documentOf,
	exportPixels,
	filter,
	GREEN,
	isColor,
	ORIGIN,
	openView,
	RED,
	rect,
	stroke,
	textElement,
	WHITE,
} from "../../../testUtils/canvasView";
import { mockGroup } from "../../../testUtils/mockElements";
import { solidFillAppearance } from "../../../testUtils/svgFixtures";

describe("encodeDrawNodes", () => {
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

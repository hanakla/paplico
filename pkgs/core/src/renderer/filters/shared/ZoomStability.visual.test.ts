import { describe, expect, it, vi } from "vitest";
import type { Document, Filter } from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
} from "../../../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../../../testUtils/svgFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
	getTestCanvas,
} from "../../../testUtils/visualRegression";

/** World size of the view. It is wider than the 512 units that one chunk of a
 *  pixel sort would hold at zoom 4. */
const WIDTH = 720;
const HEIGHT = 120;
const ZOOMS = [1, 2, 2.8, 4];
/** Largest mean difference of a channel, out of 255. The edges alone, which a
 *  higher zoom draws sharper, make about 2 of it. */
const MAX_MEAN_DIFFERENCE = 4;

/**
 * A filter that shifts or sorts pixels must show the same picture at every zoom.
 * The pictures are brought to the size of zoom 1 and compared.
 */
describe("pictures of a filter across zooms", () => {
	it.each([
		["a full sort", "hk:pixel-sort", {}],
		["a partial sort", "hk:pixel-sort", { strength: 0.6 }],
		["a slanted sort", "hk:pixel-sort", { angle: 30 }],
		[
			"a sort between thresholds",
			"hk:pixel-sort",
			{ thresholdMin: 0.2, thresholdMax: 0.7 },
		],
		["a glitch", "hk:glitch", {}],
		["a slanted glitch", "hk:glitch", { angle: 30, colorShift: 1 }],
	])(
		"should keep %s",
		async (_name, processor, params) => {
			const { renderer } = await createTestRenderer();
			const document = createDocument(processor, params);
			const pictures: Float32Array[] = [];
			for (const zoom of ZOOMS) {
				const width = Math.round(WIDTH * zoom);
				const height = Math.round(HEIGHT * zoom);
				const texture = await renderer.renderViewportToTexture(
					{ x: 0, y: 0, zoom, rotation: 0 },
					document,
					width,
					height,
					{ r: 1, g: 1, b: 1, a: 1 },
					{ upserted: new Set(), deleted: new Set() },
					undefined,
					getTestCanvas(renderer),
					false,
				);
				const device = renderer.getDevice();
				if (!texture || !device) throw new Error("Expected a rendered texture");
				const pixels = await captureTexturePixels(
					device,
					texture,
					width,
					height,
				);
				texture.destroy();
				pictures.push(averageToWorldPixels(pixels, width, height, zoom));
			}

			const differences = pictures
				.slice(1)
				.map((picture) => computeMeanDifference(pictures[0], picture));

			expect(Math.max(...differences)).toBeLessThan(MAX_MEAN_DIFFERENCE);
		},
		60_000,
	);

	it("should reuse the scratch textures of a pixel sort whose element is resized", async () => {
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Expected an initialized device");
		const createTexture = vi.spyOn(device, "createTexture");

		for (let step = 0; step < 10; step++) {
			const texture = await renderer.renderViewportToTexture(
				{ x: 0, y: 0, zoom: 1, rotation: 0 },
				createDocument("hk:pixel-sort", {}, step),
				WIDTH,
				HEIGHT,
				undefined,
				undefined,
				undefined,
				getTestCanvas(renderer),
			);
			texture?.destroy();
		}

		const created = createTexture.mock.results.filter(
			({ value }, index) =>
				createTexture.mock.calls[index][0].label?.includes("PixelSort") &&
				value !== undefined,
		);
		expect(created.length).toBeLessThan(10);
	}, 60_000);
});

describe("a filter that keeps the document resolution on a backdrop", () => {
	it("should capture one element at a time when the view is zoomed out", async () => {
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Expected an initialized device");
		const createTexture = vi.spyOn(device, "createTexture");
		const size = 1000;
		const elements = [-3000, -1000, 1000, 3000].map((x) =>
			rectPath(`element-${x}`, { x, y: 0 }, size, size, [
				solidFillAppearance(1, 0, 0),
				{
					uid: `sort-${x}`,
					processor: "hk:pixel-sort",
					opacity: 1,
					blendMode: "normal",
					applyToBackdrop: true,
					paramData: { version: "1", params: {} },
				},
			]),
		);

		const texture = await renderer.renderViewportToTexture(
			{ x: 0, y: 0, zoom: 0.1, rotation: 0 },
			mockDocument(elements, [
				mockLayer(
					"layer",
					elements.map(({ id }) => id),
				),
			]),
			WIDTH,
			HEIGHT,
			undefined,
			undefined,
			undefined,
			getTestCanvas(renderer),
		);
		texture?.destroy();

		const captures = createTexture.mock.results
			.map(({ value }) => value as GPUTexture)
			.filter(({ label }) => label.includes("Backdrop Capture"));
		expect(captures).toHaveLength(1);
		expect(captures[0].width).toBeLessThanOrEqual(size + 1);
		expect(captures[0].height).toBeLessThanOrEqual(size + 1);
	});
});

/** Stripes of several colors whose edges lie between the texels of zoom 1. */
function createDocument(
	processor: string,
	params: Record<string, unknown>,
	extraWidth = 0,
): Document {
	const stripes = Array.from({ length: 16 }, (_, i) =>
		rectPath(
			`stripe-${i}`,
			{ x: -320.63 + i * 42, y: 0.37 },
			30 + (i % 4) * 3 + extraWidth,
			80 - (i % 5) * 9,
			[solidFillAppearance((i * 0.29) % 1, (i * 0.53) % 1, (i * 0.37) % 1)],
		),
	);
	const filter: Filter = {
		uid: "filter",
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
	const group = {
		...mockGroup(
			"group",
			stripes.map(({ id }) => id),
		),
		filters: [filter],
	};
	return mockDocument([...stripes, group], [mockLayer("layer", ["group"])]);
}

function averageToWorldPixels(
	pixels: Uint8Array,
	width: number,
	height: number,
	zoom: number,
): Float32Array {
	const sums = new Float32Array(WIDTH * HEIGHT * 3);
	const counts = new Float32Array(WIDTH * HEIGHT);
	for (let y = 0; y < height; y++) {
		const row = Math.min(HEIGHT - 1, Math.floor((y + 0.5) / zoom));
		for (let x = 0; x < width; x++) {
			const column = Math.min(WIDTH - 1, Math.floor((x + 0.5) / zoom));
			const target = row * WIDTH + column;
			counts[target]++;
			for (let c = 0; c < 3; c++) {
				sums[target * 3 + c] += pixels[(y * width + x) * 4 + c];
			}
		}
	}
	return sums.map((sum, i) => sum / counts[Math.floor(i / 3)]);
}

function computeMeanDifference(a: Float32Array, b: Float32Array): number {
	const total = a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0);
	return total / a.length;
}

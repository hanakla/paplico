import { describe, expect, it } from "vitest";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
} from "../../../../document/factory";
import type { BrushSettings, Document, Path } from "../../../../schema";
import {
	addLayerOnTop,
	createArtboard,
} from "../../../../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
	renderWithViewport,
} from "../../../../testUtils/visualRegression";

/**
 * A horizontal black stroke on white, 64 units wide, read along the column
 * that crosses it. A bristle that reaches the canvas reads dark and a lifted
 * one leaves the paper white.
 */
describe("Bristle streaks", () => {
	it("should paint the whole width while every bristle is in contact", async () => {
		const [column] = await renderColumns(bristleBrush(1), [400]);

		expect(column.every((value) => value < 40)).toBe(true);
	});

	it("should leave gaps between streaks while the bristles are lifted", async () => {
		const [column] = await renderColumns(bristleBrush(0.5), [400]);

		expect(column.some((value) => value < 40)).toBe(true);
		expect(column.some((value) => value > 215)).toBe(true);
	});

	it("should keep each streak on the same row along the stroke", async () => {
		const [near, far] = await renderColumns(bristleBrush(0.5), [360, 440]);

		for (let i = 0; i < near.length; i++) {
			expect(Math.abs(near[i] - far[i])).toBeLessThanOrEqual(8);
		}
	});

	it("should paint nothing while no bristle is in contact", async () => {
		const [column] = await renderColumns(bristleBrush(0), [400]);

		expect(column.every((value) => value > 250)).toBe(true);
	});
});

/** Half the height of the band each column is read over. Stays inside the
 *  stroke's 32-unit half width, clear of the rim falloff. */
const COLUMN_HALF_HEIGHT = 24;

function bristleBrush(contact: number): BrushSettings {
	return {
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: {
			size: { base: 64 },
			spacing: { base: 0.05 },
			flow: { base: 1 },
			bristleContact: { base: contact },
		},
		tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
		bristle: { count: 8 },
		randomSeed: 1,
	};
}

/**
 * Render the stroke and return the red channel down each requested screen
 * column, over the band around the stroke's center line (screen y 300).
 */
async function renderColumns(
	brushSettings: BrushSettings,
	screenXs: number[],
): Promise<number[][]> {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no GPU device");

	const texture = await renderWithViewport(
		renderer,
		canvas,
		strokeDoc(brushSettings),
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
	);
	const pixels = await captureTexturePixels(
		device,
		texture,
		texture.width,
		texture.height,
	);
	const columns = screenXs.map((sx) => {
		const column: number[] = [];
		for (
			let sy = 300 - COLUMN_HALF_HEIGHT;
			sy <= 300 + COLUMN_HALF_HEIGHT;
			sy++
		) {
			column.push(pixels[(sy * texture.width + sx) * 4]);
		}
		return column;
	});
	texture.destroy();
	return columns;
}

function strokeDoc(brushSettings: BrushSettings): Document {
	const path: Path = {
		id: "bristle-stroke",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: [
			{
				start: { x: -150, y: 0 },
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: 150, y: 0 },
				startPressure: 1,
				endPressure: 1,
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 150,
				isMoved: true,
			},
		],
		filters: [
			{
				uid: "bristle-stroke-appearance",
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
						brushSettings,
					},
				},
			} as unknown as Path["filters"] extends (infer F)[] | undefined
				? F
				: never,
		],
	};

	const doc = createDefaultDocument("bristle-streaks");
	const layer = createDefaultLayer("bristle-streaks-layer", "Strokes");
	layer.elementIds.push(path.id);
	doc.objects[path.id] = path;
	addLayerOnTop(doc, layer);
	doc.artboards.push(
		createArtboard("bristle-streaks-ab", "Main", 0, 0, 800, 600),
	);
	return doc;
}

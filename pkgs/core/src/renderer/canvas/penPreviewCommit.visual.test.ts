import { describe, expect, it } from "vitest";
import {
	createDefaultDocument,
	createIdentityTransform,
} from "../../document/factory";
import type { Path, StrokeAppearance } from "../../schema";
import recording from "../../testUtils/fixtures/slowContactStroke.json";
import { expectLayer, layerNodeAt } from "../../testUtils/mockElements";
import { createMockToolContext } from "../../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../../testUtils/pointerEvent";
import { replayRecordedStroke } from "../../testUtils/strokeReplay";
import {
	captureTexturePixels,
	createTestRenderer,
	renderWithViewport,
} from "../../testUtils/visualRegression";
import { PenTool } from "../../tools/PenTool";

describe("Pen preview and committed ink", () => {
	it.each([
		"pressure and speed",
		"stroke progress",
		"recorded slow contact",
	])("should keep the rendered ink unchanged on pen-up with %s", async (dynamics) => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Missing GPU device");
		const appearance =
			dynamics === "recorded slow contact"
				? (recording.appearance as StrokeAppearance)
				: pressureAppearance();
		if (dynamics === "stroke progress") {
			const settings = appearance.paramData.params.brushSettings;
			if (!settings) throw new Error("Missing brush settings");
			settings.properties.size = { base: 40 };
			settings.properties.flow = {
				base: 0.8,
				curves: [
					{
						input: "strokeT",
						points: [
							[0, -0.5],
							[1, 0],
						],
					},
				],
			};
		}
		const context = createMockToolContext({
			getActiveStrokeAppearance: () => appearance,
		});
		const pen = new PenTool(context, {
			stabilization: 0.5,
			perspectiveSnap: false,
		});
		try {
			const synthetic = [...Array(161).keys()].map((i) => ({
				x: 150 + i * 3,
				y: 300 + Math.sin(i * 0.08) * 60,
				pressure: i < 12 ? 0.9 - i * 0.04 : 0.4 + 0.25 * Math.sin(i * 0.13),
				deltaTime: i <= 80 ? i * 4 : 320 + (i - 80) * 16,
			}));
			await replayRecordedStroke(
				pen,
				dynamics === "recorded slow contact"
					? recording
					: {
							points: synthetic.map((p) => ({
								...p,
								x: p.x - 200,
								y: 500 - p.y,
							})),
						},
				async (i) => {
					if (i > 0 && i % 40 === 0) await draw(latestPreview(context), true);
				},
			);
			const preview = latestPreview(context);
			const before = await draw(preview, true);
			pen.onPointerUp(
				ev(630, 300, { pressure: 0, timeStamp: 1601 }),
				testViewport,
				testCanvasWidth,
				testCanvasHeight,
			);
			const committed = context.strokeComplete.mock.calls[0][0];
			const after = await draw(committed, false);
			expect(before.some((value, i) => i % 4 !== 3 && value < 200)).toBe(true);
			// The committed path drops the preview's input knots, which moves
			// dab placement by a fraction of a pixel; the ink must stay put.
			let changed = 0;
			for (let i = 0; i < before.length; i++) {
				if (Math.abs(before[i] - after[i]) > 16) changed++;
			}
			expect(changed / before.length).toBeLessThan(0.002);
		} finally {
			pen.dispose();
			renderer.destroy();
		}

		async function draw(path: Path, isPreview: boolean): Promise<Uint8Array> {
			if (!device) throw new Error("Missing GPU device");
			const doc = createDefaultDocument("pen-preview");
			const layer = expectLayer(layerNodeAt(doc, 0));
			if (isPreview) {
				const texture = await renderer.renderViewportToTexture(
					testViewport,
					doc,
					800,
					600,
					{ r: 1, g: 1, b: 1, a: 1 },
					undefined,
					new Map([
						[path.id, { layerId: layer.id, element: path, liveGeometry: true }],
					]),
				);
				if (!texture) throw new Error("renderViewportToTexture returned null");
				const pixels = await captureTexturePixels(
					device,
					texture,
					texture.width,
					texture.height,
				);
				texture.destroy();
				return pixels;
			}
			doc.objects = { [path.id]: path };
			layer.elementIds = [path.id];
			const texture = await renderWithViewport(
				renderer,
				canvas,
				doc,
				testViewport,
			);
			const pixels = await captureTexturePixels(
				device,
				texture,
				texture.width,
				texture.height,
			);
			texture.destroy();
			return pixels;
		}
	});

	it("should keep multi-appearance dab strokes isolated in live preview", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Missing GPU device");
		try {
			const outerRed = pressureAppearance();
			outerRed.uid = "outer-red";
			outerRed.paramData.params.strokeColor = {
				type: "solid",
				color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
			};
			if (!outerRed.paramData.params.brushSettings) {
				throw new Error("Missing outerRed brushSettings");
			}
			outerRed.paramData.params.brushSettings.properties.size = { base: 60 };

			const innerBlue = pressureAppearance();
			innerBlue.uid = "inner-blue";
			innerBlue.paramData.params.strokeColor = {
				type: "solid",
				color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
			};
			if (!innerBlue.paramData.params.brushSettings) {
				throw new Error("Missing innerBlue brushSettings");
			}
			innerBlue.paramData.params.brushSettings.properties.size = { base: 18 };

			const path: Path = {
				type: "path",
				id: "multi-appearance-live",
				segments: [
					{
						start: { x: -120, y: 0 },
						cp1: { x: 80, y: 0 },
						cp2: { x: -80, y: 0 },
						end: { x: 120, y: 0 },
						startPressure: 0.8,
						endPressure: 0.8,
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 32,
						isMoved: true,
					},
				],
				opacity: 1,
				blendMode: "normal",
				visible: true,
				locked: false,
				filters: [outerRed, innerBlue],
				transform: createIdentityTransform(),
			};

			const doc = createDefaultDocument("multi-app-doc");
			const layer = expectLayer(layerNodeAt(doc, 0));
			const previewTex = await renderer.renderViewportToTexture(
				testViewport,
				doc,
				800,
				600,
				{ r: 1, g: 1, b: 1, a: 1 },
				undefined,
				new Map([
					[path.id, { layerId: layer.id, element: path, liveGeometry: true }],
				]),
			);
			if (!previewTex) throw new Error("renderViewportToTexture returned null");
			const previewPixels = await captureTexturePixels(
				device,
				previewTex,
				previewTex.width,
				previewTex.height,
			);
			previewTex.destroy();

			doc.objects = { [path.id]: path };
			layer.elementIds = [path.id];
			const committedTex = await renderWithViewport(
				renderer,
				canvas,
				doc,
				testViewport,
			);
			const committedPixels = await captureTexturePixels(
				device,
				committedTex,
				committedTex.width,
				committedTex.height,
			);
			committedTex.destroy();

			let diffCount = 0;
			for (let i = 0; i < previewPixels.length; i++) {
				if (Math.abs(previewPixels[i] - committedPixels[i]) > 4) diffCount++;
			}
			expect(diffCount).toBe(0);
		} finally {
			renderer.destroy();
		}
	});
});

function latestPreview(
	context: ReturnType<typeof createMockToolContext>,
): Path {
	const path = context.previewUpdate.mock.calls.at(-1)?.[0];
	if (!path) throw new Error("Missing preview");
	return path;
}

function pressureAppearance(): StrokeAppearance {
	return {
		uid: "pen-preview-stroke",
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
				brushSettings: {
					version: 2,
					engine: "dab",
					paintMode: "buildup",
					strokeOpacity: 0.8,
					randomSeed: 0,
					properties: {
						size: {
							base: 40,
							curves: [
								{
									input: "pressure",
									points: [
										[0, -0.3],
										[1, 0],
									],
								},
								{
									input: "speedFine",
									points: [
										[0, 0],
										[1, -0.5],
									],
								},
							],
						},
						ratio: { base: 0.75 },
						flow: { base: 0.6 },
						spacing: { base: 0.05 },
					},
					tip: { kind: "procedural", hardness: 0.7, angleMode: "tangent" },
				},
			},
		},
	};
}

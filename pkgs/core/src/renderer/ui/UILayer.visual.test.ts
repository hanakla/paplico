import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Artboard, Viewport } from "../../schema";
import {
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../../testUtils/pointerEvent";
import {
	captureTexturePixels,
	createTestRenderer,
	expectVisualMatch,
} from "../../testUtils/visualRegression";
import {
	createViewportStructuredView,
	SharedBindLayouts,
} from "../canvas/00_gpu/SharedBindLayouts";
import type { RenderOrchestrator } from "../RenderOrchestrator";
import type { UIOverlayState } from "../types";
import { UILayer } from "./UILayer";
import { UI_OVERLAY_FIXTURES } from "./UILayer.visual.fixtures";

const MAX_DIFF_PERCENTAGE = 0.1;

let renderer: RenderOrchestrator;

beforeAll(async () => {
	({ renderer } = await createTestRenderer({ lifetime: "suite" }));
});

afterAll(() => {
	renderer.destroy();
});

describe("UILayer Visual Regression - UI overlay only", () => {
	it("should keep the gradient ColorStop center fully opaque", async () => {
		const fixture = UI_OVERLAY_FIXTURES.find(
			(candidate) => candidate.name === "gradient-edit",
		);
		if (!fixture) throw new Error("gradient-edit fixture not found");

		const texture = renderUIOverlay(
			testViewport,
			fixture.state,
			fixture.artboards ?? null,
			testCanvasWidth,
			testCanvasHeight,
		);
		const device = renderer.getDevice();
		if (!device) throw new Error("renderer device is not available");

		const pixels = await captureTexturePixels(
			device,
			texture,
			testCanvasWidth,
			testCanvasHeight,
		);
		texture.destroy();

		for (const y of [319, 320]) {
			for (const x of [339, 340]) {
				const offset = (y * testCanvasWidth + x) * 4;
				expect([...pixels.subarray(offset, offset + 4)]).toEqual([
					128, 51, 204, 255,
				]);
			}
		}
	});

	for (const zoom of [1, 2]) {
		describe(`at zoom ${zoom}`, () => {
			for (const fixture of UI_OVERLAY_FIXTURES) {
				it(`should render ${fixture.name} overlay unchanged`, async () => {
					const texture = renderUIOverlay(
						{ ...testViewport, zoom },
						fixture.state,
						fixture.artboards ?? null,
						testCanvasWidth,
						testCanvasHeight,
					);
					await expectVisualMatch(
						renderer,
						texture,
						testCanvasWidth,
						testCanvasHeight,
						`ui-overlay-${fixture.name}-zoom${zoom}`,
						{ threshold: 0.1, maxDiffPercentage: MAX_DIFF_PERCENTAGE },
					);

					texture.destroy();
				});
			}
		});
	}
});

/** Draw an overlay alone on a transparent texture. */
function renderUIOverlay(
	viewport: Viewport,
	state: UIOverlayState,
	artboards: Artboard[] | null,
	width: number,
	height: number,
): GPUTexture {
	const device = renderer.getDevice();
	if (!device) throw new Error("renderer device is not available");

	const view = createViewportStructuredView();
	view.set({
		viewportX: viewport.x,
		viewportY: viewport.y,
		zoom: viewport.zoom,
		canvasWidth: width,
		canvasHeight: height,
		rotSin: -Math.sin(viewport.rotation),
		rotCos: Math.cos(viewport.rotation),
	});
	const uniforms = device.createBuffer({
		size: view.arrayBuffer.byteLength,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(uniforms, 0, view.arrayBuffer);
	const { viewport: layout } = new SharedBindLayouts(device);
	const uiLayer = new UILayer(
		device,
		layout,
		device.createBindGroup({
			layout,
			entries: [{ binding: 0, resource: { buffer: uniforms } }],
		}),
		"rgba8unorm",
	);
	uiLayer.updateViewport(viewport);

	// A new texture is transparent, and the overlay is blended onto it.
	const texture = device.createTexture({
		size: { width, height },
		format: "rgba8unorm",
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	const encoder = device.createCommandEncoder();
	uiLayer.render(
		encoder,
		texture.createView(),
		state,
		artboards,
		width,
		height,
	);
	device.queue.submit([encoder.finish()]);
	uiLayer.destroy();
	uniforms.destroy();
	return texture;
}

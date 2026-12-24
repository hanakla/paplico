import { describe, expect, it, vi } from "vitest";
import {
	createArtboard,
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
	createStrokeBrushSettings,
} from "../../../document/factory";
import type { Path } from "../../../schema";
import { addLayerOnTop } from "../../../testUtils/mockElements";
import { planTestScene } from "../../../testUtils/planTestScene";
import {
	captureTexturePixels,
	createTestRenderer,
	ensureWebGPUGlobals,
} from "../../../testUtils/visualRegression";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import { ImageTextureStore } from "../01_caches/ImageTextureStore";
import { createBlitPipelines } from "../02_primitives/blit";
import { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import { FilterRenderer } from "../02_primitives/FilterRenderer";
import { createPathPipelines } from "../03_elements/drawPath";
import { createPaintResources } from "../03_elements/paintBindGroup";
import { planKeptPictures } from "./planKeptPictures";
import { SceneRenderer } from "./SceneRenderer";

describe("04_scene/SceneRenderer (real WebGPU)", () => {
	it("should render artboard backgrounds and vector paths directly to a GPUTexture and commit what was staged only after the submit", async () => {
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Missing GPUDevice");

		await ensureWebGPUGlobals();
		const canvasFormat: GPUTextureFormat = "rgba8unorm";
		const sharedLayouts = new SharedBindLayouts(device);
		const blitPipelines = createBlitPipelines(
			device,
			sharedLayouts,
			canvasFormat,
		);
		const pathPipelines = createPathPipelines(
			device,
			sharedLayouts,
			canvasFormat,
		);
		const paintResources = createPaintResources(sharedLayouts);
		const imageTextures = new ImageTextureStore(
			device,
			() => {},
			64 * 1024 * 1024,
		);
		const brushTextures = new BrushTextureStore(device);
		await brushTextures.loadDefaultTextures();

		const sceneRenderer = new SceneRenderer({
			device,
			canvasFormat,
			sharedLayouts,
			blitPipelines,
			pathPipelines,
			paintResources,
			imageTextures,
			imageHolderId: "test",
			textRenderer: null,
			brushTextures,
			filterRenderer: new FilterRenderer(device),
		});
		sceneRenderer.setGpuCacheBudgetBytes(8 * 1024 * 1024);

		const doc = createDefaultDocument("scene-renderer-gpu");
		const layer = createDefaultLayer("layer-main", "Main");
		const strokePath: Path = {
			id: "center-bar",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: [
				{
					start: { x: -40, y: 0 },
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: 40, y: 0 },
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
					uid: "stroke-1",
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
							},
							brushSettings: createStrokeBrushSettings(20),
						},
					},
				},
			],
		};
		doc.objects[strokePath.id] = strokePath;
		layer.elementIds.push(strokePath.id);
		addLayerOnTop(doc, layer);
		doc.artboards.push(createArtboard("ab-1", "Main", 0, 0, 120, 120));

		const docCaches = new DocumentCaches(device, doc.id);
		const targetCaches = new CanvasTargetCaches({
			device,
			sharedLayouts,
			canvasFormat,
		});

		const targetTexture = device.createTexture({
			label: "SceneRenderer Test Target",
			size: { width: 200, height: 200 },
			format: canvasFormat,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC,
		});

		const viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
		const plan = planTestScene(doc, viewport, docCaches, {
			targetSize: { width: 200, height: 200 },
			drawModeBuffer: targetCaches.acquireDrawModeBuffer(8),
		});

		// Stage a def texture before submit to verify afterSubmit commits it.
		const dummyDefTex = device.createTexture({
			label: "Staged Def Texture",
			size: { width: 4, height: 4 },
			format: canvasFormat,
			usage: GPUTextureUsage.TEXTURE_BINDING,
		});
		// A planning whose render never comes leaves nothing for the next one.
		sceneRenderer.createPlanning(plan, doc, docCaches, targetCaches);
		const abandon = vi.spyOn(targetCaches, "abortStaged");
		const planning = sceneRenderer.createPlanning(
			plan,
			doc,
			docCaches,
			targetCaches,
			{
				clearColor: plan.structure.defaultClearColor,
				paintArtboardBackgrounds: true,
			},
		);
		expect(abandon).toHaveBeenCalledOnce();

		docCaches.defs.stage({
			defId: "def-1",
			revision: 1,
			targetWidth: 4,
			targetHeight: 4,
			texture: dummyDefTex,
			tileWorldSize: { width: 4, height: 4 },
		});
		expect(docCaches.defs.getCommitted("def-1", 1)).toBeUndefined();

		const encoder = device.createCommandEncoder();
		const { plan: placedPlan } = planKeptPictures(
			planning,
			{ texture: targetTexture, viewport, scissor: null },
			null,
		);
		const res = sceneRenderer.render(
			encoder,
			targetTexture,
			planning,
			placedPlan,
		);
		expect(res.hasPendingAsyncResources).toBe(false);
		device.queue.submit([encoder.finish()]);
		sceneRenderer.afterSubmit();

		expect(docCaches.defs.getCommitted("def-1", 1)?.texture).toBe(dummyDefTex);

		const pixels = await captureTexturePixels(device, targetTexture, 200, 200);
		// Center (100, 100) lies on the red stroke over the white artboard.
		const centerOff = (100 * 200 + 100) * 4;
		expect(pixels[centerOff]).toBeGreaterThan(240);
		expect(pixels[centerOff + 1]).toBeLessThan(16);
		expect(pixels[centerOff + 2]).toBeLessThan(16);

		// (100, 60) lies inside the 120x120 artboard (`y = +40` in world) above the stroke -> white.
		const insideArtboardOff = (60 * 200 + 100) * 4;
		expect(pixels[insideArtboardOff]).toBeGreaterThan(245);
		expect(pixels[insideArtboardOff + 1]).toBeGreaterThan(245);
		expect(pixels[insideArtboardOff + 2]).toBeGreaterThan(245);

		// (10, 10) lies outside the 120x120 artboard -> gray artboard canvas clear (0.9 * 255 ≈ 230).
		const outsideArtboardOff = (10 * 200 + 10) * 4;
		expect(pixels[outsideArtboardOff]).toBeGreaterThan(220);
		expect(pixels[outsideArtboardOff]).toBeLessThan(240);

		// The share of the pool alone is smaller than what a target of this size
		// needs between frames.
		expect(sceneRenderer.residentCacheBytes).toBeGreaterThanOrEqual(
			200 * 200 * 4 * 16,
		);

		targetTexture.destroy();
		sceneRenderer.destroy();
		targetCaches.destroy();
		docCaches.destroy();
		brushTextures.destroy();
		imageTextures.destroy();
		sharedLayouts.destroy();
	});
});

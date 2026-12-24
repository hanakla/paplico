import { describe, expect, it } from "vitest";
import type { Document, Group, Path, RawRGBA } from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
	mockPath,
} from "../../../testUtils/mockElements";
import { planTestScene } from "../../../testUtils/planTestScene";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import {
	captureTexturePixels,
	createTestRenderer,
	ensureWebGPUGlobals,
} from "../../../testUtils/visualRegression";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import { ImageTextureStore } from "../01_caches/ImageTextureStore";
import { createBlitPipelines } from "../02_primitives/blit";
import { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import { MAX_ATLAS_SLOT_SIZE } from "../02_primitives/ColorBakeAtlas";
import { FilterRenderer } from "../02_primitives/FilterRenderer";
import { createPathPipelines } from "../03_elements/drawPath";
import { createPaintResources } from "../03_elements/paintBindGroup";
import { planKeptPictures } from "./planKeptPictures";
import { SceneRenderer } from "./SceneRenderer";

const TARGET_SIZE = MAX_ATLAS_SLOT_SIZE + 88;
const CANVAS_FORMAT: GPUTextureFormat = "rgba8unorm";

describe("small surfaces in the shared colour atlas", () => {
	it("should draw them in one pass with the pixels that a surface of their own gives", async () => {
		const inAtlas = await render(translucentClipGroups(false));
		const onOwnSurfaces = await render(translucentClipGroups(true));

		expect(inAtlas.passLabels).toEqual([
			expect.stringContaining("Color Atlas Pass"),
			"Scene RenderPass",
		]);
		expect(
			onOwnSurfaces.passLabels.some((label) => label.includes("Color Atlas")),
		).toBe(false);
		expect(new Set(inAtlas.pixels).size).toBeGreaterThan(4);
		expect(countDifferentPixels(inAtlas.pixels, onOwnSurfaces.pixels)).toBe(0);
	});
});

/**
 * Four clipped groups at half opacity, off the pixel grid. With
 * `tooLargeForAtlas`, an invisible child wider than an atlas slot makes every
 * group open a surface of its own.
 */
function translucentClipGroups(tooLargeForAtlas: boolean): Document {
	const groups: Group[] = [];
	const paths: Path[] = [];
	for (let i = 0; i < 4; i++) {
		const x = (i % 2) * 150 - 130.3;
		const y = Math.floor(i / 2) * 140 - 120.7;
		const clip = filledRect(`clip-${i}`, x + 10.4, y + 8.2, 70.5, 60.3);
		const red = filledRect(`red-${i}`, x, y, 60, 60, { r: 1, g: 0, b: 0 });
		const blue = filledRect(`blue-${i}`, x + 30, y + 20, 70, 70, {
			r: 0,
			g: 0,
			b: 1,
		});
		const wide = {
			...filledRect(`wide-${i}`, -TARGET_SIZE / 2, y, TARGET_SIZE, 10),
			opacity: 0,
		};
		const children = tooLargeForAtlas ? [red, blue, wide] : [red, blue];
		paths.push(clip, ...children);
		groups.push({
			...mockGroup(`group-${i}`, [clip.id, ...children.map(({ id }) => id)]),
			clipPathId: clip.id,
			opacity: 0.5,
		});
	}
	return mockDocument(
		[...groups, ...paths],
		[
			mockLayer(
				"layer-1",
				groups.map(({ id }) => id),
			),
		],
	);
}

function filledRect(
	id: string,
	x: number,
	y: number,
	width: number,
	height: number,
	color: Omit<RawRGBA, "a"> = { r: 0, g: 1, b: 0 },
): Path {
	return {
		...mockPath(id),
		segments: closedRectSegments(x, y, x + width, y + height),
		filters: [
			{
				uid: `${id}-fill`,
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						fill: { type: "solid", color: { type: "rgb", ...color, a: 1 } },
					},
				},
			},
		],
	};
}

async function render(
	document: Document,
): Promise<{ pixels: Uint8Array; passLabels: string[] }> {
	const { renderer } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Test renderer has no GPU device");
	await ensureWebGPUGlobals();

	const sharedLayouts = new SharedBindLayouts(device);
	const filterRenderer = new FilterRenderer(device);
	const sceneRenderer = new SceneRenderer({
		device,
		canvasFormat: CANVAS_FORMAT,
		sharedLayouts,
		blitPipelines: createBlitPipelines(device, sharedLayouts, CANVAS_FORMAT),
		pathPipelines: createPathPipelines(device, sharedLayouts, CANVAS_FORMAT),
		paintResources: createPaintResources(sharedLayouts),
		imageTextures: new ImageTextureStore(device, () => {}, 1024 * 1024),
		imageHolderId: "test",
		textRenderer: null,
		brushTextures: new BrushTextureStore(device),
		filterRenderer,
	});
	const docCaches = new DocumentCaches(device, document.id);
	const target = device.createTexture({
		label: "Color Atlas Test Target",
		size: { width: TARGET_SIZE, height: TARGET_SIZE },
		format: CANVAS_FORMAT,
		usage:
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC,
	});
	const plan = planTestScene(
		document,
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		docCaches,
		{
			targetSize: { width: TARGET_SIZE, height: TARGET_SIZE },
			filterLookup: filterRenderer,
			filterHandlers: filterRenderer,
		},
	);

	const passLabels: string[] = [];
	const encoder = device.createCommandEncoder();
	const beginRenderPass = encoder.beginRenderPass.bind(encoder);
	encoder.beginRenderPass = (descriptor) => {
		passLabels.push(descriptor.label ?? "");
		return beginRenderPass(descriptor);
	};
	const planning = sceneRenderer.createPlanning(
		plan,
		document,
		docCaches,
		null,
	);
	const { plan: placedPlan } = planKeptPictures(
		planning,
		{ texture: target, viewport: plan.viewport, scissor: null },
		null,
	);
	sceneRenderer.render(encoder, target, planning, placedPlan);
	device.queue.submit([encoder.finish()]);
	sceneRenderer.afterSubmit();

	const pixels = await captureTexturePixels(
		device,
		target,
		TARGET_SIZE,
		TARGET_SIZE,
	);
	target.destroy();
	sceneRenderer.destroy();
	docCaches.destroy();
	sharedLayouts.destroy();
	return { pixels, passLabels };
}

function countDifferentPixels(a: Uint8Array, b: Uint8Array): number {
	let count = 0;
	for (let offset = 0; offset < a.length; offset += 4) {
		if (
			a[offset] !== b[offset] ||
			a[offset + 1] !== b[offset + 1] ||
			a[offset + 2] !== b[offset + 2] ||
			a[offset + 3] !== b[offset + 3]
		) {
			count++;
		}
	}
	return count;
}

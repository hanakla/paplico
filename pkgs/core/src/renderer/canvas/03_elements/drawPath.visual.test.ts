import { describe, expect, it } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	createIdentityTransform,
	createStrokeBrushSettings,
} from "../../../document/factory";
import type {
	AnyArtObject,
	CompoundPath,
	DocumentResource,
	ImageObject,
	Path,
	PathSegment,
} from "../../../schema";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import {
	GPU_TRANSFORM_VALUES,
	IDENTITY_GPU_TRANSFORM,
	writeGPUTransform,
} from "../../../utils/geometry/space/coordinates";
import { BufferArena } from "../00_gpu/BufferArena";
import { bindRenderPass, type RenderPass } from "../00_gpu/RenderPass";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { BindGroupCache } from "../01_caches/BindGroupCache";
import { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import { createBlitPipelines } from "../02_primitives/blit";
import { StripRenderer } from "../02_primitives/strips/StripRenderer";
import {
	type DeviceElementPipelines,
	drawElement,
	type LeafArtObject,
} from "./drawElement";
import { createPathPipelines, drawUnifiedVertices } from "./drawPath";
import { createPaintResources } from "./paintBindGroup";

describe("03_elements/drawPath & drawElement (real WebGPU)", () => {
	it("should compile unified + strip pipelines cleanly and render unified geometry triangles without validation errors", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const sharedLayouts = new SharedBindLayouts(device);
		const pipelines = createPathPipelines(device, sharedLayouts, "rgba8unorm");
		expect(pipelines.unifiedRgba8).toBe(pipelines.unified);
		expect(pipelines.unifiedRgba16Float).toBeDefined();

		const bgraPipelines = createPathPipelines(
			device,
			sharedLayouts,
			"bgra8unorm",
		);
		expect(bgraPipelines.unifiedRgba8).not.toBe(bgraPipelines.unified);

		const arena = new BufferArena(device, sharedLayouts.viewport);
		const transforms = createIdentityTransformsBuffer(device, sharedLayouts);
		const target = createRenderTarget(device, 16, 16);

		// Build a 2-triangle quad covering (-4, -4)..(4, 4) -> pixels (4..11, 4..11)
		arena.beginUnifiedVertices(0);
		const pushPt = (x: number, y: number) =>
			arena.pushUnifiedVertex(x, y, 0, 0.5, 1, 1);
		pushPt(-4, -4);
		pushPt(4, -4);
		pushPt(4, 4);
		pushPt(-4, -4);
		pushPt(4, 4);
		pushPt(-4, 4);
		const slice = arena.finishUnifiedVertices();
		expect(slice).not.toBeNull();
		if (!slice) throw new Error("Expected unified vertex slice");

		const encoder = device.createCommandEncoder();
		const pass = openClearPass(
			encoder,
			target,
			arena,
			transforms.bindGroup,
			16,
			16,
		);
		drawUnifiedVertices(pipelines, pass, slice);
		pass.encoder.end();
		device.queue.submit([encoder.finish()]);
		arena.rewind();

		const pixels = await captureTexturePixels(device, target, 16, 16);
		expectPixelClose(pixels, 16, 1, 1, [0, 0, 0, 0]);
		expectPixelClose(pixels, 16, 8, 8, [0, 128, 255, 255], 2);

		expect(await device.popErrorScope()).toBeNull();

		target.destroy();
		transforms.buffer.destroy();
		arena.destroy();
		sharedLayouts.destroy();
	});

	it("should render a solid filled path and a boolean-subtracted compound path into offscreen RGBA pixels", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const gpu = createGpuDrawHarness(device, 32, 32);

		// 1. Solid filled Path covering (-10, -10)..(10, 10) -> pixels (6..25, 6..25)
		const solidPath: Path = {
			type: "path",
			id: "solid-rect",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: createRectSegments(-10, -10, 10, 10),
			filters: [
				{
					uid: "fill-red",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "solid",
								color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
							},
						},
					},
				},
			],
		};
		const solidMap = new Map<string, AnyArtObject>([[solidPath.id, solidPath]]);

		const solidPixels = await gpu.renderElements(solidMap, [solidPath]);
		expectPixelClose(solidPixels, 32, 1, 1, [0, 0, 0, 0]);
		expectPixelClose(solidPixels, 32, 30, 30, [0, 0, 0, 0]);
		expectPixelClose(solidPixels, 32, 16, 16, [255, 0, 0, 255]);
		expectPixelClose(solidPixels, 32, 10, 10, [255, 0, 0, 255]);

		// 2. CompoundPath: outer (-12..-12..12..12) minus inner (-5..-5..5..5)
		const outerSource: Path = {
			...solidPath,
			id: "cp-outer",
			segments: createRectSegments(-12, -12, 12, 12),
		};
		const innerSource: Path = {
			...solidPath,
			id: "cp-inner",
			segments: createRectSegments(-5, -5, 5, 5),
		};
		const compound: CompoundPath = {
			type: "compound-path",
			id: "cp-ring",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			sources: [
				{ id: "cp-outer", op: "union" },
				{ id: "cp-inner", op: "subtract" },
			],
			filters: [
				{
					uid: "fill-yellow",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "solid",
								color: { type: "rgb", r: 1, g: 0.8, b: 0, a: 1 },
							},
						},
					},
				},
			],
		};
		const compoundMap = new Map<string, AnyArtObject>([
			[outerSource.id, outerSource],
			[innerSource.id, innerSource],
			[compound.id, compound],
		]);

		const compoundPixels = await gpu.renderElements(compoundMap, [compound]);
		expectPixelClose(compoundPixels, 32, 1, 1, [0, 0, 0, 0]);
		expectPixelClose(compoundPixels, 32, 16, 16, [0, 0, 0, 0]);
		expectPixelClose(compoundPixels, 32, 8, 16, [255, 204, 0, 255], 2);

		expect(await device.popErrorScope()).toBeNull();
		gpu.destroy();
	});

	it("should render a linear-gradient filled path (cached & uncached export mode) and a geometric stroke with exact pixel coverage", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const gpu = createGpuDrawHarness(device, 32, 32);

		// 1. Horizontal linear gradient from Red (left, x=-12) to Blue (right, x=+12)
		const gradientPath: Path = {
			type: "path",
			id: "linear-grad-rect",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: createRectSegments(-12, -10, 12, 10),
			filters: [
				{
					uid: "grad-fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "linear",
								x1: 0,
								y1: 0.5,
								x2: 1,
								y2: 0.5,
								stops: [
									{
										offset: 0,
										midpoint: 0.5,
										color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
									},
									{
										offset: 1,
										midpoint: 0.5,
										color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
									},
								],
							},
						},
					},
				},
			],
		};
		const gradMap = new Map<string, AnyArtObject>([
			[gradientPath.id, gradientPath],
		]);

		const gradPixels1 = await gpu.renderElements(gradMap, [gradientPath]);
		// Second frame hits GradientCache + StripCache and produces identical pixels
		const gradPixels2 = await gpu.renderElements(gradMap, [gradientPath]);
		// One-shot export mode (canvasTargetCaches = null) sub-allocates via BufferArena and produces identical pixels
		const gradPixelsUncached = await gpu.renderElements(
			gradMap,
			[gradientPath],
			false,
		);
		expect(gradPixels2).toEqual(gradPixels1);
		expect(gradPixelsUncached).toEqual(gradPixels1);

		expectPixelClose(gradPixels1, 32, 1, 16, [0, 0, 0, 0]);
		const leftIdx = (16 * 32 + 5) * 4;
		expect(gradPixels1[leftIdx]).toBeGreaterThan(220);
		expect(gradPixels1[leftIdx + 2]).toBeLessThan(60);
		expect(gradPixels1[leftIdx + 3]).toBe(255);
		const midIdx = (16 * 32 + 16) * 4;
		expect(gradPixels1[midIdx]).toBeGreaterThan(80);
		expect(gradPixels1[midIdx + 2]).toBeGreaterThan(80);
		expect(gradPixels1[midIdx + 3]).toBe(255);
		const rightIdx = (16 * 32 + 27) * 4;
		expect(gradPixels1[rightIdx + 2]).toBeGreaterThan(220);
		expect(gradPixels1[rightIdx]).toBeLessThan(60);
		expect(gradPixels1[rightIdx + 3]).toBe(255);

		// 2. Geometric stroke: horizontal line (-10, 0) -> (10, 0), width 6, solid Green
		const strokePath: Path = {
			type: "path",
			id: "geo-stroke-line",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: [
				createLineSegment({
					start: { x: -10, y: 0 },
					end: { x: 10, y: 0 },
					isMoved: true,
				}),
			],
			filters: [
				{
					uid: "geo-stroke",
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 1, b: 0, a: 1 },
							},
							brushSettings: createStrokeBrushSettings(6),
						},
					},
				},
			],
		};
		const strokeMap = new Map<string, AnyArtObject>([
			[strokePath.id, strokePath],
		]);

		const strokePixels = await gpu.renderElements(strokeMap, [strokePath]);
		expectPixelClose(strokePixels, 32, 16, 16, [0, 255, 0, 255]);
		expectPixelClose(strokePixels, 32, 10, 16, [0, 255, 0, 255]);
		expectPixelClose(strokePixels, 32, 16, 10, [0, 0, 0, 0]);
		expectPixelClose(strokePixels, 32, 16, 22, [0, 0, 0, 0]);

		expect(await device.popErrorScope()).toBeNull();
		gpu.destroy();
	});

	it("should render axis-aligned and rotated ImageObjects via drawElement with exact RGBA quadrants", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		// 2x2 premultiplied texture: TL=Red, TR=Green, BL=Blue, BR=White
		const imageTexture = createRgba8Texture(
			device,
			2,
			2,
			new Uint8Array([
				255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
			]),
		);
		const gpu = createGpuDrawHarness(device, 16, 16, imageTexture);

		const image: ImageObject = {
			type: "image",
			id: "img-quadrants",
			resourceUid: "img-res",
			x: 0,
			y: 0,
			width: 8,
			height: 8,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		// 1. Axis-aligned ImageObject covering (-4, -4)..(4, 4) -> screen (4..11, 4..11)
		const alignedMap = new Map<string, AnyArtObject>([[image.id, image]]);
		const alignedPixels = await gpu.renderElements(alignedMap, [image]);
		expectPixelClose(alignedPixels, 16, 1, 1, [0, 0, 0, 0]);
		expectPixelClose(alignedPixels, 16, 5, 5, [255, 0, 0, 255], 3); // TL = Red
		expectPixelClose(alignedPixels, 16, 10, 5, [0, 255, 0, 255], 3); // TR = Green
		expectPixelClose(alignedPixels, 16, 5, 10, [0, 0, 255, 255], 3); // BL = Blue
		expectPixelClose(alignedPixels, 16, 10, 10, [255, 255, 255, 255], 3); // BR = White

		// 2. 90-degree counter-clockwise world rotation (+PI/2 in Y-up world space) synced through TransformTable
		const rotatedImage: ImageObject = {
			...image,
			transform: {
				...createIdentityTransform(),
				rotation: Math.PI / 2,
			},
		};
		const rotatedMap = new Map<string, AnyArtObject>([
			[rotatedImage.id, rotatedImage],
		]);
		const rotatedPixels = await gpu.renderElements(rotatedMap, [rotatedImage]);
		expectPixelClose(rotatedPixels, 16, 1, 1, [0, 0, 0, 0]);
		expectPixelClose(rotatedPixels, 16, 5, 10, [255, 0, 0, 255], 3); // TL -> screen BL = Red
		expectPixelClose(rotatedPixels, 16, 5, 5, [0, 255, 0, 255], 3); // TR -> screen TL = Green
		expectPixelClose(rotatedPixels, 16, 10, 5, [255, 255, 255, 255], 3); // BR -> screen TR = White
		expectPixelClose(rotatedPixels, 16, 10, 10, [0, 0, 255, 255], 3); // BL -> screen BR = Blue

		expect(await device.popErrorScope()).toBeNull();

		imageTexture.destroy();
		gpu.destroy();
	});
});

// Helpers

function createGpuDrawHarness(
	device: GPUDevice,
	width: number,
	height: number,
	imageTexture: GPUTexture | null = null,
) {
	const sharedLayouts = new SharedBindLayouts(device);
	const pathPipelines = createPathPipelines(
		device,
		sharedLayouts,
		"rgba8unorm",
	);
	const blitPipelines = createBlitPipelines(
		device,
		sharedLayouts,
		"rgba8unorm",
	);
	const paintResources = createPaintResources(sharedLayouts);
	const arena = new BufferArena(device, sharedLayouts.viewport);
	const bindGroupCache = new BindGroupCache();
	const stripRenderer = new StripRenderer(
		device,
		pathPipelines.strip,
		pathPipelines.stripGeometryLayout,
	);
	const docCaches = new DocumentCaches(device, "gpu-test-doc");
	const targetCaches = new CanvasTargetCaches({
		device,
		sharedLayouts,
		canvasFormat: "rgba8unorm",
		assignElementSlot: (id) => docCaches.getOrAssignElementSlot(id),
		initialDocumentId: "gpu-test-doc",
	});
	const filterCapabilities: FilterCapabilityLookup = {
		getHandler: () => undefined,
	};
	const imageTextures = {
		get: () => imageTexture,
	} as unknown as ImageTextures;
	const target = createRenderTarget(device, width, height);

	const resources: Record<string, DocumentResource> = {
		"img-res": {
			uid: "img-res",
			type: "file",
			name: "quadrants.png",
			mimeType: "image/png",
			hash: "quadrants",
			bin: new Uint8Array([0]),
		},
	};

	const pipelines: DeviceElementPipelines = {
		device,
		blitPipelines,
		pathPipelines,
		paintResources,
		imageTextures,
		filterCapabilities,
	};

	return {
		async renderElements(
			elementsMap: ReadonlyMap<string, AnyArtObject>,
			elementsToDraw: readonly LeafArtObject[],
			useTargetCaches = true,
		): Promise<Uint8Array> {
			targetCaches.transforms.markDirtyAll();
			targetCaches.transforms.syncToGPU(elementsMap);
			const transformsBindGroup = targetCaches.transforms.transformsBindGroup;
			if (!transformsBindGroup) {
				throw new Error("Expected TransformTable GPU bind group after sync");
			}

			stripRenderer.beginFrame();
			const commandEncoder = device.createCommandEncoder();
			const pass = openClearPass(
				commandEncoder,
				target,
				arena,
				transformsBindGroup,
				width,
				height,
			);
			for (const element of elementsToDraw) {
				const slot = docCaches.getElementSlot(element.id);
				const pending = drawElement(
					pipelines,
					arena,
					bindGroupCache,
					stripRenderer,
					null,
					{ resources },
					elementsMap,
					docCaches,
					useTargetCaches ? targetCaches : null,
					targetCaches.transforms,
					pass,
					element,
					slot,
					sharedLayouts.dummyMaskBindGroup,
					1,
					false,
				);
				expect(pending).toBe(false);
			}
			pass.encoder.end();
			stripRenderer.finishFrame();
			device.queue.submit([commandEncoder.finish()]);
			bindGroupCache.trim(arena.usedUniformSlots);
			arena.rewind();
			targetCaches.flushDeferredDestroys();
			docCaches.flushDeferredDestroys();
			return captureTexturePixels(device, target, width, height);
		},
		destroy() {
			target.destroy();
			stripRenderer.destroy();
			targetCaches.destroy();
			docCaches.destroy();
			arena.destroy();
			sharedLayouts.destroy();
		},
	};
}

function createIdentityTransformsBuffer(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
): { buffer: GPUBuffer; bindGroup: GPUBindGroup } {
	const raw = new ArrayBuffer(GPU_TRANSFORM_VALUES * 4);
	const f32 = new Float32Array(raw);
	const u32 = new Uint32Array(raw);
	writeGPUTransform(f32, 0, IDENTITY_GPU_TRANSFORM, u32);
	const buffer = device.createBuffer({
		size: raw.byteLength,
		usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(buffer, 0, raw);
	const bindGroup = device.createBindGroup({
		layout: sharedLayouts.transforms,
		entries: [{ binding: 0, resource: { buffer } }],
	});
	return { buffer, bindGroup };
}

function createRgba8Texture(
	device: GPUDevice,
	width: number,
	height: number,
	data: Uint8Array,
): GPUTexture {
	const texture = device.createTexture({
		size: { width, height },
		format: "rgba8unorm",
		usage:
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_DST |
			GPUTextureUsage.COPY_SRC,
	});
	device.queue.writeTexture(
		{ texture },
		data,
		{ bytesPerRow: width * 4 },
		{ width, height },
	);
	return texture;
}

function createRenderTarget(
	device: GPUDevice,
	width: number,
	height: number,
): GPUTexture {
	return device.createTexture({
		size: { width, height },
		format: "rgba8unorm",
		usage:
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
	});
}

function openClearPass(
	commandEncoder: GPUCommandEncoder,
	target: GPUTexture,
	arena: BufferArena,
	transformsBindGroup: GPUBindGroup,
	width: number,
	height: number,
): RenderPass {
	const passEncoder = commandEncoder.beginRenderPass({
		colorAttachments: [
			{
				view: target.createView(),
				loadOp: "clear",
				storeOp: "store",
				clearValue: { r: 0, g: 0, b: 0, a: 0 },
			},
		],
	});
	const viewportUniform = arena.acquireViewportUniform(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		width,
		height,
	);
	return bindRenderPass({
		encoder: passEncoder,
		viewportUniform,
		transformsBindGroup,
		targetFormat: "rgba8unorm",
	});
}

function createLineSegment(options: {
	readonly start?: { readonly x: number; readonly y: number };
	readonly end: { readonly x: number; readonly y: number };
	readonly isMoved: boolean;
	readonly isClosed?: boolean;
}): PathSegment {
	return {
		...(options.start ? { start: options.start } : {}),
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: options.end,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: options.isMoved,
		...(options.isClosed ? { isClosed: true } : {}),
	};
}

function createRectSegments(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): PathSegment[] {
	return [
		createLineSegment({
			start: { x: minX, y: minY },
			end: { x: maxX, y: minY },
			isMoved: true,
		}),
		createLineSegment({ end: { x: maxX, y: maxY }, isMoved: false }),
		createLineSegment({ end: { x: minX, y: maxY }, isMoved: false }),
		createLineSegment({
			end: { x: minX, y: minY },
			isMoved: false,
			isClosed: true,
		}),
	];
}

function expectPixelClose(
	pixels: Uint8Array,
	width: number,
	x: number,
	y: number,
	expected: readonly [number, number, number, number],
	tolerance = 1,
): void {
	const idx = (y * width + x) * 4;
	const actual = [
		pixels[idx],
		pixels[idx + 1],
		pixels[idx + 2],
		pixels[idx + 3],
	];
	for (let c = 0; c < 4; c++) {
		expect(Math.abs(actual[c] - expected[c])).toBeLessThanOrEqual(tolerance);
	}
}

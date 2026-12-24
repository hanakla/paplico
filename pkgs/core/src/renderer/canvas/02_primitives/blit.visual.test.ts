import { describe, expect, it } from "vitest";
import type { BoundingBox } from "../../../schema";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import { BufferArena } from "../00_gpu/BufferArena";
import { bindRenderPass, type RenderPass } from "../00_gpu/RenderPass";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	type BlitSlotBindGroupCache,
	blendSurface,
	blitMesh,
	blitQuad,
	blitTexture,
	blitWithMaskChain,
	createBlitPipelines,
	punchGlassCoverage,
} from "./blit";

describe("02_primitives/blit (real WebGPU)", () => {
	it("should compile every blit/composite/mask/backdrop pipeline cleanly with 0 WebGPU validation errors", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const sharedLayouts = new SharedBindLayouts(device);
		const pipelines = createBlitPipelines(device, sharedLayouts, "rgba8unorm");

		expect(pipelines.blit).toBeDefined();
		expect(pipelines.blitRgba8).toBe(pipelines.blit);
		expect(pipelines.blitRgba16Float).toBeDefined();
		expect(pipelines.blitReplace).toBeDefined();
		expect(pipelines.blitRgba8Replace).toBe(pipelines.blitReplace);
		expect(pipelines.blitRgba16FloatReplace).toBeDefined();
		expect(pipelines.blitRgba32Float).toBeDefined();
		expect(pipelines.quadBlit).toBeDefined();
		expect(pipelines.meshBlit).toBeDefined();
		expect(pipelines.composite).toBeDefined();
		expect(pipelines.blitWithMask).toBeDefined();
		expect(pipelines.blitWithMaskChain).toBeDefined();
		expect(pipelines.blitGlassPunch).toBeDefined();
		expect(pipelines.blitBackdropPunch).toBeDefined();
		expect(pipelines.blitBackdropCoverage).toBeDefined();
		expect(pipelines.blitBackdropWithMask).toBeDefined();

		// Also verify distinct format compilation when canvasFormat is bgra8unorm
		const bgraPipelines = createBlitPipelines(
			device,
			sharedLayouts,
			"bgra8unorm",
		);
		expect(bgraPipelines.blitRgba8).not.toBe(bgraPipelines.blit);
		expect(bgraPipelines.blitRgba8Replace).not.toBe(bgraPipelines.blitReplace);

		const validationError = await device.popErrorScope();
		expect(validationError).toBeNull();

		sharedLayouts.destroy();
	});

	it("should draw a 2x2 colored texture via blitTexture with expected premultiplied values, opacity scaling, and replace mode", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const sharedLayouts = new SharedBindLayouts(device);
		const pipelines = createBlitPipelines(device, sharedLayouts, "rgba8unorm");
		const arena = new BufferArena(device, sharedLayouts.viewport);
		const bindGroups = createSlotBindGroupCache();
		const transformsBuffer = createDummyTransformsBuffer(device);
		const transformsBindGroup = device.createBindGroup({
			layout: sharedLayouts.transforms,
			entries: [{ binding: 0, resource: { buffer: transformsBuffer } }],
		});

		// 2x2 premultiplied source: TL=Red, TR=Green, BL=Blue, BR=White (all alpha 200)
		const source = createRgba8Texture(
			device,
			2,
			2,
			new Uint8Array([
				200, 0, 0, 200, 0, 200, 0, 200, 0, 0, 200, 200, 200, 200, 200, 200,
			]),
		);
		const target = createRenderTarget(device, 4, 4);

		// Center bounds (-1,-1)..(1,1) maps 1:1 onto inner texels (1..2, 1..2) of 4x4 target at zoom=1
		const centerBounds: BoundingBox = {
			minX: -1,
			minY: -1,
			maxX: 1,
			maxY: 1,
			width: 2,
			height: 2,
		};

		const encoder1 = device.createCommandEncoder();
		const pass1 = openPass(encoder1, target, arena, transformsBindGroup, 4, 4, {
			r: 0,
			g: 0,
			b: 0,
			a: 0,
		});
		blitTexture(pipelines, pass1, arena, bindGroups, source, centerBounds, 0.5);
		pass1.encoder.end();
		device.queue.submit([encoder1.finish()]);
		arena.rewind();

		const pixels = await captureTexturePixels(device, target, 4, 4);
		// Border remains transparent
		expectPixelClose(pixels, 4, 0, 0, [0, 0, 0, 0]);
		expectPixelClose(pixels, 4, 3, 3, [0, 0, 0, 0]);
		// Inner 2x2 scaled by opacity 0.5 -> 200 * 0.5 = 100
		expectPixelClose(pixels, 4, 1, 1, [100, 0, 0, 100]);
		expectPixelClose(pixels, 4, 2, 1, [0, 100, 0, 100]);
		expectPixelClose(pixels, 4, 1, 2, [0, 0, 100, 100]);
		expectPixelClose(pixels, 4, 2, 2, [100, 100, 100, 100]);

		// Verify `replace: true` overwrites an opaque background instead of src-over blending
		const encoder2 = device.createCommandEncoder();
		const pass2 = openPass(encoder2, target, arena, transformsBindGroup, 4, 4, {
			r: 40 / 255,
			g: 80 / 255,
			b: 120 / 255,
			a: 1,
		});
		blitTexture(
			pipelines,
			pass2,
			arena,
			bindGroups,
			source,
			centerBounds,
			0.5,
			undefined,
			"nearest",
			undefined,
			true,
		);
		pass2.encoder.end();
		device.queue.submit([encoder2.finish()]);
		arena.rewind();

		const replacedPixels = await captureTexturePixels(device, target, 4, 4);
		expectPixelClose(replacedPixels, 4, 0, 0, [40, 80, 120, 255]);
		expectPixelClose(replacedPixels, 4, 1, 1, [100, 0, 0, 100]);
		expectPixelClose(replacedPixels, 4, 2, 1, [0, 100, 0, 100]);

		expect(await device.popErrorScope()).toBeNull();

		source.destroy();
		target.destroy();
		transformsBuffer.destroy();
		arena.destroy();
		sharedLayouts.destroy();
	});

	it("should produce exact pixel output for blitQuad (90-degree warp) and blendSurface (multiply blend mode)", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const sharedLayouts = new SharedBindLayouts(device);
		const pipelines = createBlitPipelines(device, sharedLayouts, "rgba8unorm");
		const arena = new BufferArena(device, sharedLayouts.viewport);
		const bindGroups = createSlotBindGroupCache();
		const transformsBuffer = createDummyTransformsBuffer(device);
		const transformsBindGroup = device.createBindGroup({
			layout: sharedLayouts.transforms,
			entries: [{ binding: 0, resource: { buffer: transformsBuffer } }],
		});

		// 1. blitQuad: rotate 2x2 texture 90 degrees clockwise in world space
		// Source: TL=Red, TR=Green, BL=Blue, BR=White
		const quadSource = createRgba8Texture(
			device,
			2,
			2,
			new Uint8Array([
				255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
			]),
		);
		const quadTarget = createRenderTarget(device, 4, 4);

		// Corners TL -> TR -> BR -> BL placed clockwise starting from top-right (1, 1):
		// TL=(1,1) [screen TR], TR=(1,-1) [screen BR], BR=(-1,-1) [screen BL], BL=(-1,1) [screen TL]
		const rotatedCorners = [
			{ x: 1, y: 1 },
			{ x: 1, y: -1 },
			{ x: -1, y: -1 },
			{ x: -1, y: 1 },
		] as const;

		const quadEncoder = device.createCommandEncoder();
		const quadPass = openPass(
			quadEncoder,
			quadTarget,
			arena,
			transformsBindGroup,
			4,
			4,
			{ r: 0, g: 0, b: 0, a: 0 },
		);
		blitQuad(
			pipelines,
			quadPass,
			arena,
			bindGroups,
			quadSource,
			rotatedCorners,
		);
		quadPass.encoder.end();
		device.queue.submit([quadEncoder.finish()]);
		arena.rewind();

		const quadPixels = await captureTexturePixels(device, quadTarget, 4, 4);
		expectPixelClose(quadPixels, 4, 0, 0, [0, 0, 0, 0]);
		expectPixelClose(quadPixels, 4, 2, 1, [255, 0, 0, 255]); // Source TL -> screen TR
		expectPixelClose(quadPixels, 4, 2, 2, [0, 255, 0, 255]); // Source TR -> screen BR
		expectPixelClose(quadPixels, 4, 1, 2, [255, 255, 255, 255]); // Source BR -> screen BL
		expectPixelClose(quadPixels, 4, 1, 1, [0, 0, 255, 255]); // Source BL -> screen TL

		// 2. blendSurface ("multiply"): blend [255, 128, 255, 255] over backdrop [200, 100, 50, 255]
		const backdropData = new Uint8Array(4 * 4 * 4);
		for (let i = 0; i < 16; i++) {
			backdropData.set([200, 100, 50, 255], i * 4);
		}
		const backdropTexture = createRgba8Texture(device, 4, 4, backdropData);
		const blendSource = createRgba8Texture(
			device,
			2,
			2,
			new Uint8Array([
				255, 128, 255, 255, 255, 128, 255, 255, 255, 128, 255, 255, 255, 128,
				255, 255,
			]),
		);
		const blendTarget = createRenderTarget(device, 4, 4);

		const blendEncoder = device.createCommandEncoder();
		blendEncoder.copyTextureToTexture(
			{ texture: backdropTexture },
			{ texture: blendTarget },
			{ width: 4, height: 4 },
		);
		const blendPass = openLoadPass(
			blendEncoder,
			blendTarget,
			arena,
			transformsBindGroup,
			4,
			4,
		);
		blendSurface(pipelines, blendPass, arena, bindGroups, {
			sourceTexture: blendSource,
			backdropTexture,
			bounds: { minX: -1, minY: -1, maxX: 1, maxY: 1, width: 2, height: 2 },
			blendMode: "multiply",
			opacity: 1,
		});
		blendPass.encoder.end();
		device.queue.submit([blendEncoder.finish()]);
		arena.rewind();

		const blendPixels = await captureTexturePixels(device, blendTarget, 4, 4);
		// Outside blend bounds stays untouched backdrop [200, 100, 50, 255]
		expectPixelClose(blendPixels, 4, 0, 0, [200, 100, 50, 255]);
		// Inside blend bounds: multiply([200, 100, 50], [1.0, 128/255, 1.0]) = [200, 50, 50, 255]
		expectPixelClose(blendPixels, 4, 1, 1, [200, 50, 50, 255]);
		expectPixelClose(blendPixels, 4, 2, 2, [200, 50, 50, 255]);

		expect(await device.popErrorScope()).toBeNull();

		quadSource.destroy();
		quadTarget.destroy();
		backdropTexture.destroy();
		blendSource.destroy();
		blendTarget.destroy();
		transformsBuffer.destroy();
		arena.destroy();
		sharedLayouts.destroy();
	});

	it("should render blitMesh, blitWithMaskChain (with dummy unused slots), and punchGlassCoverage accurately on GPU", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const sharedLayouts = new SharedBindLayouts(device);
		const pipelines = createBlitPipelines(device, sharedLayouts, "rgba8unorm");
		const arena = new BufferArena(device, sharedLayouts.viewport);
		const bindGroups = createSlotBindGroupCache();
		const transformsBuffer = createDummyTransformsBuffer(device);
		const transformsBindGroup = device.createBindGroup({
			layout: sharedLayouts.transforms,
			entries: [{ binding: 0, resource: { buffer: transformsBuffer } }],
		});

		const solidCyan = createRgba8Texture(
			device,
			1,
			1,
			new Uint8Array([0, 200, 200, 200]),
		);

		// 1. blitMesh covering (-1,-1)..(1,1) with 2 triangles
		const meshVertices = new Float32Array([
			-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, -1, 1, 0, 0, 1, -1, 1, 1, 1, 1, 1,
			0,
		]);
		const meshTarget = createRenderTarget(device, 4, 4);
		const meshEncoder = device.createCommandEncoder();
		const meshPass = openPass(
			meshEncoder,
			meshTarget,
			arena,
			transformsBindGroup,
			4,
			4,
			{ r: 0, g: 0, b: 0, a: 0 },
		);
		blitMesh(pipelines, meshPass, arena, bindGroups, solidCyan, meshVertices);
		meshPass.encoder.end();
		device.queue.submit([meshEncoder.finish()]);
		arena.rewind();

		const meshPixels = await captureTexturePixels(device, meshTarget, 4, 4);
		expectPixelClose(meshPixels, 4, 0, 0, [0, 0, 0, 0]);
		expectPixelClose(meshPixels, 4, 1, 1, [0, 200, 200, 200]);

		// 2. blitWithMaskChain: 1 active mask covering only right half (0,-2)..(2,2), 3 unused slots -> dummyMaskTexture
		const whiteMask = createRgba8Texture(
			device,
			1,
			1,
			new Uint8Array([255, 255, 255, 255]),
		);
		const maskTarget = createRenderTarget(device, 4, 4);
		const maskEncoder = device.createCommandEncoder();
		const maskPass = openPass(
			maskEncoder,
			maskTarget,
			arena,
			transformsBindGroup,
			4,
			4,
			{ r: 0, g: 0, b: 0, a: 0 },
		);
		blitWithMaskChain(
			pipelines,
			maskPass,
			arena,
			bindGroups,
			solidCyan,
			{ minX: -2, minY: -2, maxX: 2, maxY: 2, width: 4, height: 4 },
			[
				{
					textureView: whiteMask.createView(),
					bounds: { minX: 0, minY: -2, maxX: 2, maxY: 2, width: 2, height: 4 },
				},
			],
			1,
		);
		maskPass.encoder.end();
		device.queue.submit([maskEncoder.finish()]);
		arena.rewind();

		const maskedPixels = await captureTexturePixels(device, maskTarget, 4, 4);
		// Left half (x=0, 1) is outside mask bounds -> clipped to transparent
		expectPixelClose(maskedPixels, 4, 0, 1, [0, 0, 0, 0]);
		expectPixelClose(maskedPixels, 4, 1, 1, [0, 0, 0, 0]);
		// Right half (x=2, 3) is inside mask bounds -> full cyan
		expectPixelClose(maskedPixels, 4, 2, 1, [0, 200, 200, 200]);
		expectPixelClose(maskedPixels, 4, 3, 2, [0, 200, 200, 200]);

		// 3. punchGlassCoverage + blitTexture: translucent glass (alpha=128) with full coverage (alpha=255)
		// punches opaque red destination completely inside (-1,-1)..(1,1) instead of leaking red backdrop
		const glassColor = createRgba8Texture(
			device,
			1,
			1,
			new Uint8Array([0, 100, 128, 128]),
		);
		const fullCoverage = createRgba8Texture(
			device,
			1,
			1,
			new Uint8Array([255, 255, 255, 255]),
		);
		const glassTarget = createRenderTarget(device, 4, 4);
		const glassBounds: BoundingBox = {
			minX: -1,
			minY: -1,
			maxX: 1,
			maxY: 1,
			width: 2,
			height: 2,
		};
		const glassEncoder = device.createCommandEncoder();
		const glassPass = openPass(
			glassEncoder,
			glassTarget,
			arena,
			transformsBindGroup,
			4,
			4,
			{ r: 1, g: 0, b: 0, a: 1 },
		);
		punchGlassCoverage(
			pipelines,
			glassPass,
			arena,
			bindGroups,
			glassColor,
			fullCoverage,
			glassBounds,
			1,
		);
		blitTexture(
			pipelines,
			glassPass,
			arena,
			bindGroups,
			glassColor,
			glassBounds,
			1,
		);
		glassPass.encoder.end();
		device.queue.submit([glassEncoder.finish()]);
		arena.rewind();

		const glassPixels = await captureTexturePixels(device, glassTarget, 4, 4);
		// Outside solid remains opaque red [255, 0, 0, 255]
		expectPixelClose(glassPixels, 4, 0, 0, [255, 0, 0, 255]);
		// Inside solid: red backdrop was completely punched (R=0) and replaced by glassColor [0, 100, 128, 128]
		expectPixelClose(glassPixels, 4, 1, 1, [0, 100, 128, 128]);

		expect(await device.popErrorScope()).toBeNull();

		solidCyan.destroy();
		meshTarget.destroy();
		whiteMask.destroy();
		maskTarget.destroy();
		glassColor.destroy();
		fullCoverage.destroy();
		glassTarget.destroy();
		transformsBuffer.destroy();
		arena.destroy();
		sharedLayouts.destroy();
	});
});

function createSlotBindGroupCache(): BlitSlotBindGroupCache {
	const slots1: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];
	const slots2: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		t1: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];
	const slots3: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		t1: GPUTexture;
		t2: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];

	return {
		getOrCreate1(slotIndex, buffer, t0, create) {
			const hit = slots1[slotIndex];
			if (hit && hit.buffer === buffer && hit.t0 === t0) return hit.bindGroup;
			const bindGroup = create();
			slots1[slotIndex] = { buffer, t0, bindGroup };
			return bindGroup;
		},
		getOrCreate2(slotIndex, buffer, t0, t1, create) {
			const hit = slots2[slotIndex];
			if (hit && hit.buffer === buffer && hit.t0 === t0 && hit.t1 === t1) {
				return hit.bindGroup;
			}
			const bindGroup = create();
			slots2[slotIndex] = { buffer, t0, t1, bindGroup };
			return bindGroup;
		},
		getOrCreate3(slotIndex, buffer, t0, t1, t2, create) {
			const hit = slots3[slotIndex];
			if (
				hit &&
				hit.buffer === buffer &&
				hit.t0 === t0 &&
				hit.t1 === t1 &&
				hit.t2 === t2
			) {
				return hit.bindGroup;
			}
			const bindGroup = create();
			slots3[slotIndex] = { buffer, t0, t1, t2, bindGroup };
			return bindGroup;
		},
	};
}

function createDummyTransformsBuffer(device: GPUDevice): GPUBuffer {
	return device.createBuffer({
		size: 48,
		usage: GPUBufferUsage.STORAGE,
	});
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

function openPass(
	commandEncoder: GPUCommandEncoder,
	target: GPUTexture,
	arena: BufferArena,
	transformsBindGroup: GPUBindGroup,
	width: number,
	height: number,
	clearValue: GPUColorDict,
): RenderPass {
	const passEncoder = commandEncoder.beginRenderPass({
		colorAttachments: [
			{
				view: target.createView(),
				loadOp: "clear",
				storeOp: "store",
				clearValue,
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

function openLoadPass(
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
				loadOp: "load",
				storeOp: "store",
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

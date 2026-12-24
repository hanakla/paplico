import { describe, expect, it } from "vitest";
import type { BoundingBox } from "../../../schema";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import { BufferArena } from "../00_gpu/BufferArena";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { TexturePool } from "../00_gpu/TexturePool";
import { type BackdropRequest, BackdropSnapshot } from "./BackdropSnapshot";

const SIZE = 128;
const FULL_BOUNDS = createBounds(-SIZE / 2, -SIZE / 2, SIZE / 2, SIZE / 2);
const VIEWPORT = { x: 0, y: 0, zoom: 1, rotation: 0 };
const RED = [255, 0, 0, 255] as const;
const BLUE = [0, 0, 255, 255] as const;

describe("02_primitives/BackdropSnapshot (real WebGPU)", () => {
	it("should patch a small draw into the shared capture and its blur levels", async () => {
		const { device, snapshot, cleanUp } = await createSnapshot();
		const texture = createSolidTexture(device, SIZE, RED);
		const patch = createSolidTexture(device, SIZE, BLUE);
		const target = { texture, viewport: VIEWPORT };
		const request: BackdropRequest = { bounds: FULL_BOUNDS, blurSigma: 2 };
		snapshot.planRequests([request]);

		device.pushErrorScope("validation");
		const encoder = device.createCommandEncoder();
		const first = snapshot.acquireSample(encoder, target, request);
		encoder.copyTextureToTexture(
			{ texture: patch },
			{ texture, origin: { x: SIZE / 2 - 4, y: SIZE / 2 - 4 } },
			{ width: 8, height: 8 },
		);
		snapshot.noteDraw(createBounds(-4, -4, 4, 4));
		const second = snapshot.acquireSample(encoder, target, request);
		if (!first || !second) throw new Error("Expected two backdrop samples");
		expect(second.blurHi).toBe(first.blurHi);
		// A blur level cannot be read back, so it is read through a region.
		const level = snapshot.acquireRegion(
			encoder,
			{ texture: second.blurHi, viewport: VIEWPORT },
			{ bounds: FULL_BOUNDS, blurSigma: 0, rasterScale: 1 },
		);
		device.queue.submit([encoder.finish()]);

		expect(await device.popErrorScope()).toBeNull();
		if (!level) throw new Error("Expected the blur level");
		const pixels = await captureTexturePixels(
			device,
			level.texture,
			SIZE,
			SIZE,
		);
		// The level holds the capture at half size in its top left quarter.
		expect(readPixel(pixels, SIZE, SIZE / 4, SIZE / 4)[2]).toBeGreaterThan(150);
		expect(readPixel(pixels, SIZE, 4, 4)[2]).toBe(0);
		cleanUp();
	});

	it("should give a region the draws reported since the last capture", async () => {
		const { device, snapshot, cleanUp } = await createSnapshot();
		const texture = createSolidTexture(device, SIZE, RED);
		const patch = createSolidTexture(device, SIZE, BLUE);
		const target = { texture, viewport: VIEWPORT };
		const bounds = createBounds(-16, -16, 16, 16);
		const before = { bounds, blurSigma: 0, rasterScale: 2 };
		const after = { bounds, blurSigma: 0, rasterScale: 2 };
		snapshot.planRequests([before, after]);

		const encoder = device.createCommandEncoder();
		const first = snapshot.acquireRegion(encoder, target, before);
		encoder.copyTextureToTexture(
			{ texture: patch },
			{ texture },
			{ width: SIZE, height: SIZE },
		);
		snapshot.noteDraw(FULL_BOUNDS);
		const second = snapshot.acquireRegion(encoder, target, after);
		device.queue.submit([encoder.finish()]);

		if (!first || !second) throw new Error("Expected two backdrop regions");
		expect([first.texture.width, first.texture.height]).toEqual([64, 64]);
		expect(first.actualBounds).toEqual(bounds);
		const [firstPixels, secondPixels] = [
			await captureTexturePixels(device, first.texture, 64, 64),
			await captureTexturePixels(device, second.texture, 64, 64),
		];
		expect(readPixel(firstPixels, 64, 32, 32)).toEqual([...RED]);
		expect(readPixel(secondPixels, 64, 32, 32)).toEqual([...BLUE]);
		cleanUp();
	});

	it("should place a region by the viewport of an offscreen target", async () => {
		const { device, snapshot, cleanUp } = await createSnapshot();
		// The target shows the world around (1000, 500) at two texels per unit.
		// Its right half is blue.
		const texture = createSolidTexture(device, SIZE, RED);
		const patch = createSolidTexture(device, SIZE, BLUE);
		const target = {
			texture,
			viewport: { x: 1000, y: 500, zoom: 2, rotation: 0 },
		};

		const encoder = device.createCommandEncoder();
		encoder.copyTextureToTexture(
			{ texture: patch },
			{ texture, origin: { x: SIZE / 2, y: 0 } },
			{ width: SIZE / 2, height: SIZE },
		);
		const region = snapshot.acquireRegion(encoder, target, {
			bounds: createBounds(992, 492, 1008, 508),
			blurSigma: 0,
			rasterScale: 1,
		});
		device.queue.submit([encoder.finish()]);

		if (!region) throw new Error("Expected a backdrop region");
		const pixels = await captureTexturePixels(device, region.texture, 16, 16);
		expect(readPixel(pixels, 16, 4, 8)).toEqual([...RED]);
		expect(readPixel(pixels, 16, 12, 8)).toEqual([...BLUE]);
		cleanUp();
	});

	it("should not serve one target from the capture of another", async () => {
		const { device, snapshot, cleanUp } = await createSnapshot();
		const red = createSolidTexture(device, SIZE, RED);
		const blue = createSolidTexture(device, SIZE, BLUE);
		const request = { bounds: FULL_BOUNDS, blurSigma: 0, rasterScale: 1 };

		const encoder = device.createCommandEncoder();
		snapshot.acquireRegion(
			encoder,
			{ texture: red, viewport: VIEWPORT },
			request,
		);
		const region = snapshot.acquireRegion(
			encoder,
			{ texture: blue, viewport: VIEWPORT },
			request,
		);
		device.queue.submit([encoder.finish()]);

		if (!region) throw new Error("Expected a backdrop region");
		const pixels = await captureTexturePixels(
			device,
			region.texture,
			SIZE,
			SIZE,
		);
		expect(readPixel(pixels, SIZE, 64, 64)).toEqual([...BLUE]);
		cleanUp();
	});
});

async function createSnapshot() {
	const device = await getTestDevice();
	const texturePool = new TexturePool(device);
	const arena = new BufferArena(device, new SharedBindLayouts(device).viewport);
	const snapshot = new BackdropSnapshot(device, texturePool, arena);
	return {
		device,
		snapshot,
		cleanUp: () => {
			snapshot.destroy();
			arena.destroy();
			texturePool.destroy();
		},
	};
}

function createSolidTexture(
	device: GPUDevice,
	size: number,
	color: readonly [number, number, number, number],
): GPUTexture {
	const texture = device.createTexture({
		label: "Backdrop Snapshot Test Texture",
		size: { width: size, height: size },
		format: "rgba8unorm",
		usage:
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
	});
	const pixels = new Uint8Array(size * size * 4);
	for (let offset = 0; offset < pixels.length; offset += 4) {
		pixels.set(color, offset);
	}
	device.queue.writeTexture(
		{ texture },
		pixels,
		{ bytesPerRow: size * 4 },
		{ width: size, height: size },
	);
	return texture;
}

function readPixel(
	pixels: Uint8Array,
	width: number,
	x: number,
	y: number,
): number[] {
	const offset = (y * width + x) * 4;
	return [...pixels.subarray(offset, offset + 4)];
}

function createBounds(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

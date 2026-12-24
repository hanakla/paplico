import { describe, expect, it } from "vitest";
import type { BoundingBox } from "../../../schema";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { MaskChainSlot } from "./blit";
import { type ColorAtlasSlot, ColorBakeAtlas } from "./ColorBakeAtlas";

const SLOT_SIZE = 8;
/** One world unit per texel, away from the origin to catch a missing offset. */
const WORLD_BOUNDS = createBounds(10, 20, 18, 28);

describe("02_primitives/ColorBakeAtlas masks (real WebGPU)", () => {
	it("should multiply one mask that uses its whole texture", async () => {
		const { masked, expected } = await runMasks({
			maskSize: [8, 8],
			masks: [{ bounds: WORLD_BOUNDS }],
		});

		expectPixelsClose(masked, expected);
	});

	it("should multiply the complement of an inverted mask", async () => {
		const { masked, expected } = await runMasks({
			maskSize: [8, 8],
			masks: [{ bounds: WORLD_BOUNDS, inverted: true }],
		});

		expectPixelsClose(masked, expected);
	});

	it("should read a mask with an atlasRect from that rect only", async () => {
		const { masked, expected } = await runMasks({
			maskSize: [24, 16],
			masks: [
				{
					bounds: WORLD_BOUNDS,
					atlasRect: { x: 11, y: 5, width: 8, height: 8 },
				},
			],
		});

		expectPixelsClose(masked, expected);
	});

	it("should multiply every mask of a chain", async () => {
		const { masked, expected } = await runMasks({
			maskSize: [32, 16],
			masks: [
				{
					bounds: WORLD_BOUNDS,
					atlasRect: { x: 1, y: 2, width: 8, height: 8 },
				},
				{
					bounds: createBounds(8, 21, 17, 30),
					atlasRect: { x: 10, y: 3, width: 9, height: 9 },
				},
				{
					bounds: createBounds(12, 22, 16, 25),
					atlasRect: { x: 20, y: 7, width: 4, height: 3 },
					inverted: true,
				},
			],
		});

		expectPixelsClose(masked, expected);
	});

	it("should clear texels outside a mask and keep them outside an inverted one", async () => {
		// Covers slot columns 2..5 and rows 1..3.
		const bounds = createBounds(12, 24, 16, 27);
		const normal = await runMasks({
			maskSize: [4, 3],
			masks: [{ bounds }],
		});
		const inverted = await runMasks({
			maskSize: [4, 3],
			masks: [{ bounds, inverted: true }],
		});

		expectPixelsClose(normal.masked, normal.expected);
		expectPixelsClose(inverted.masked, inverted.expected);
		for (const [x, y] of [
			[0, 0],
			[1, 2],
			[6, 2],
			[3, 0],
			[3, 4],
			[7, 7],
		]) {
			const offset = (y * SLOT_SIZE + x) * 4;
			expect([...normal.masked.subarray(offset, offset + 4)]).toEqual([
				0, 0, 0, 0,
			]);
			expectPixelsClose(
				inverted.masked.subarray(offset, offset + 4),
				inverted.source.subarray(offset, offset + 4),
			);
		}
	});

	it("should keep the channel order of a bgra8unorm canvas", async () => {
		const { masked, expected } = await runMasks({
			canvasFormat: "bgra8unorm",
			maskSize: [8, 8],
			masks: [{ bounds: WORLD_BOUNDS }],
		});

		expectPixelsClose(masked, expected);
	});

	it("should keep the jobs of two calls apart when one submit holds both", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");
		const atlas = new ColorBakeAtlas(device, "rgba8unorm");
		const source = createSourcePixels();
		const first = reserveSlot(atlas);
		const second = reserveSlot(atlas);
		writeSlot(device, first, source);
		writeSlot(device, second, source);
		const maskPixels = createMaskPixels(8, 8);
		const maskTexture = createMaskTexture(device, 8, 8, maskPixels);
		const textureView = maskTexture.createView();
		const mask = { textureView, bounds: WORLD_BOUNDS };
		const invertedMask = { ...mask, inverted: true };

		const encoder = device.createCommandEncoder();
		const firstMasked = atlas
			.multiplyMasks(encoder, [
				{ slot: first, worldBounds: WORLD_BOUNDS, masks: [mask] },
			])
			.get(first);
		const secondMasked = atlas
			.multiplyMasks(encoder, [
				{ slot: second, worldBounds: WORLD_BOUNDS, masks: [invertedMask] },
			])
			.get(second);
		device.queue.submit([encoder.finish()]);

		expectPixelsClose(
			await readSlot(device, firstMasked),
			multiplyOnCpu(source, maskPixels, 8, 8, [mask]),
		);
		expectPixelsClose(
			await readSlot(device, secondMasked),
			multiplyOnCpu(source, maskPixels, 8, 8, [invertedMask]),
		);
		expect(await device.popErrorScope()).toBeNull();

		maskTexture.destroy();
		atlas.destroy();
	});
});

type TestMask = Omit<MaskChainSlot, "textureView">;

/** Mask a slot on the GPU and compute the same product on the CPU. */
async function runMasks({
	canvasFormat = "rgba8unorm",
	maskSize: [maskWidth, maskHeight],
	masks,
}: {
	canvasFormat?: GPUTextureFormat;
	maskSize: readonly [number, number];
	masks: readonly TestMask[];
}): Promise<{ masked: Uint8Array; expected: Uint8Array; source: Uint8Array }> {
	const device = await getTestDevice();
	device.pushErrorScope("validation");
	const atlas = new ColorBakeAtlas(device, canvasFormat);
	// Moves the source slot off the origin, where the masked slot lies.
	atlas.reserve(5, 3);
	const slot = reserveSlot(atlas);
	const source = createSourcePixels();
	writeSlot(
		device,
		slot,
		canvasFormat === "bgra8unorm" ? swapRedAndBlue(source) : source,
	);
	const maskPixels = createMaskPixels(maskWidth, maskHeight);
	const maskTexture = createMaskTexture(
		device,
		maskWidth,
		maskHeight,
		maskPixels,
	);
	const textureView = maskTexture.createView();

	const encoder = device.createCommandEncoder();
	const maskedSlot = atlas
		.multiplyMasks(encoder, [
			{
				slot,
				worldBounds: WORLD_BOUNDS,
				masks: masks.map((mask) => ({ ...mask, textureView })),
			},
		])
		.get(slot);
	device.queue.submit([encoder.finish()]);
	const masked = await readSlot(device, maskedSlot);
	expect(await device.popErrorScope()).toBeNull();

	maskTexture.destroy();
	atlas.destroy();
	return {
		masked,
		expected: multiplyOnCpu(source, maskPixels, maskWidth, maskHeight, masks),
		source,
	};
}

/** Reference product. Mask texels must line up with the texels of the slot. */
function multiplyOnCpu(
	source: Uint8Array,
	maskPixels: Uint8Array,
	maskWidth: number,
	maskHeight: number,
	masks: readonly TestMask[],
): Uint8Array {
	const result = new Uint8Array(source.length);
	for (let y = 0; y < SLOT_SIZE; y++) {
		for (let x = 0; x < SLOT_SIZE; x++) {
			const worldX = WORLD_BOUNDS.minX + x + 0.5;
			const worldY = WORLD_BOUNDS.maxY - y - 0.5;
			let coverage = 1;
			for (const { bounds, atlasRect, inverted } of masks) {
				const rect = atlasRect ?? {
					x: 0,
					y: 0,
					width: maskWidth,
					height: maskHeight,
				};
				const column = Math.floor(worldX - bounds.minX);
				const row = Math.floor(bounds.maxY - worldY);
				const covered = isInsideRect(column, row, rect)
					? readLuminance(
							maskPixels,
							((rect.y + row) * maskWidth + rect.x + column) * 4,
						)
					: 0;
				coverage *= inverted ? 1 - covered : covered;
			}
			const offset = (y * SLOT_SIZE + x) * 4;
			for (let channel = 0; channel < 4; channel++) {
				result[offset + channel] = Math.round(
					source[offset + channel] * coverage,
				);
			}
		}
	}
	return result;
}

function isInsideRect(column: number, row: number, rect: TexelRect): boolean {
	return column >= 0 && column < rect.width && row >= 0 && row < rect.height;
}

function readLuminance(pixels: Uint8Array, offset: number): number {
	return (
		(pixels[offset] * 0.2126 +
			pixels[offset + 1] * 0.7152 +
			pixels[offset + 2] * 0.0722) /
		255
	);
}

function createSourcePixels(): Uint8Array {
	const pixels = new Uint8Array(SLOT_SIZE * SLOT_SIZE * 4);
	for (let y = 0; y < SLOT_SIZE; y++) {
		for (let x = 0; x < SLOT_SIZE; x++) {
			pixels.set([20 + x * 25, 20 + y * 25, 60, 220], (y * SLOT_SIZE + x) * 4);
		}
	}
	return pixels;
}

/** Texels that differ in both axes and in every colour channel. */
function createMaskPixels(width: number, height: number): Uint8Array {
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			pixels.set(
				[
					(40 + x * 53 + y * 17) % 256,
					(90 + x * 29 + y * 71) % 256,
					(200 + x * 11 + y * 37) % 256,
					255,
				],
				(y * width + x) * 4,
			);
		}
	}
	return pixels;
}

function swapRedAndBlue(pixels: Uint8Array): Uint8Array {
	const swapped = pixels.slice();
	for (let i = 0; i < pixels.length; i += 4) {
		swapped[i] = pixels[i + 2];
		swapped[i + 2] = pixels[i];
	}
	return swapped;
}

function createMaskTexture(
	device: GPUDevice,
	width: number,
	height: number,
	pixels: Uint8Array,
): GPUTexture {
	const texture = device.createTexture({
		size: { width, height },
		format: "rgba8unorm",
		usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
	});
	device.queue.writeTexture(
		{ texture },
		pixels,
		{ bytesPerRow: width * 4 },
		{ width, height },
	);
	return texture;
}

function reserveSlot(atlas: ColorBakeAtlas): ColorAtlasSlot {
	const slot = atlas.reserve(SLOT_SIZE, SLOT_SIZE);
	if (!slot) throw new Error("No room in the atlas");
	return slot;
}

function writeSlot(
	device: GPUDevice,
	slot: ColorAtlasSlot,
	pixels: Uint8Array,
): void {
	device.queue.writeTexture(
		{ texture: slot.texture, origin: [slot.rect.x, slot.rect.y] },
		pixels,
		{ bytesPerRow: SLOT_SIZE * 4 },
		{ width: SLOT_SIZE, height: SLOT_SIZE },
	);
}

async function readSlot(
	device: GPUDevice,
	slot: ColorAtlasSlot | undefined,
): Promise<Uint8Array> {
	if (!slot) throw new Error("The job was not masked");
	const width = slot.rect.x + SLOT_SIZE;
	const page = await captureTexturePixels(
		device,
		slot.texture,
		width,
		slot.rect.y + SLOT_SIZE,
	);
	const pixels = new Uint8Array(SLOT_SIZE * SLOT_SIZE * 4);
	for (let y = 0; y < SLOT_SIZE; y++) {
		const start = ((slot.rect.y + y) * width + slot.rect.x) * 4;
		pixels.set(page.subarray(start, start + SLOT_SIZE * 4), y * SLOT_SIZE * 4);
	}
	return pixels;
}

function createBounds(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function expectPixelsClose(actual: Uint8Array, expected: Uint8Array): void {
	expect(actual.length).toBe(expected.length);
	const differences = [...actual].filter(
		(value, i) => Math.abs(value - expected[i]) > 1,
	);
	expect(differences).toEqual([]);
}

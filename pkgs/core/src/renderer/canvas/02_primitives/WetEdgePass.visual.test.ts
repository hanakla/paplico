import { describe, expect, it, vi } from "vitest";
import type { WetEdgeConfig } from "../../../schema";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import { BufferArena } from "../00_gpu/BufferArena";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { TexturePool } from "../00_gpu/TexturePool";
import { WetEdgePass } from "./WetEdgePass";

const SIZE = 64;
const SHARP_EDGE: WetEdgeConfig = {
	width: 4,
	intensity: 0.5,
	darkening: 0.6,
	blur: 0,
};

/** Each test draws the edge of an opaque red square from texel 16 to 48. */
describe("02_primitives/WetEdgePass (real WebGPU)", () => {
	it("should darken the rim and keep the color inside", async () => {
		const { applyToSquare, cleanUp } = await createPass();

		const pixels = await applyToSquare(SHARP_EDGE, 1);

		expect(readRed(pixels, 32)).toBeGreaterThan(240);
		expect(readRed(pixels, 17)).toBeLessThan(160);
		cleanUp();
	});

	it("should soften the rim by a blur given in world units", async () => {
		const { applyToSquare, cleanUp } = await createPass();

		const sharp = await applyToSquare(SHARP_EDGE, 1);
		const soft = await applyToSquare({ ...SHARP_EDGE, blur: 6 }, 1);
		const scaled = await applyToSquare(
			{ ...SHARP_EDGE, width: 4 * 0.42, blur: 3 * 0.42 },
			0.42,
		);

		expect(readRed(sharp, 23)).toBeGreaterThan(250);
		expect(readRed(soft, 23)).toBeLessThan(245);
		expect(readRed(soft, 17)).toBeLessThan(240);
		expect(readRed(scaled, 23)).toBeLessThan(245);
		cleanUp();
	});

	it("should allocate no buffers or textures for the second submit", async () => {
		const { device, applyToSquare, cleanUp } = await createPass();
		const softEdge = { ...SHARP_EDGE, blur: 6 };
		const createBuffer = vi.spyOn(device, "createBuffer");
		const createTexture = vi.spyOn(device, "createTexture");
		const countAllocations = () =>
			[...createBuffer.mock.calls, ...createTexture.mock.calls].filter(
				([{ label }]) =>
					/^(Blur Pyramid Uniforms|Wet Edge|Uniform Slot|Viewport Uniform)/.test(
						label ?? "",
					),
			).length;

		await applyToSquare(softEdge, 1);
		const afterFirst = countAllocations();
		await applyToSquare(softEdge, 1);

		expect(afterFirst).toBeGreaterThan(0);
		expect(countAllocations()).toBe(afterFirst);
		createBuffer.mockRestore();
		createTexture.mockRestore();
		cleanUp();
	});
});

async function createPass() {
	const device = await getTestDevice();
	const texturePool = new TexturePool(device);
	const arena = new BufferArena(device, new SharedBindLayouts(device).viewport);
	const wetEdgePass = new WetEdgePass(device, texturePool, arena, "rgba8unorm");

	const applyToSquare = async (
		wetEdge: WetEdgeConfig,
		worldPerPixel: number,
	): Promise<Uint8Array> => {
		const texture = createSquareTexture(device);
		const encoder = device.createCommandEncoder();
		wetEdgePass.applyWetEdge(encoder, texture, wetEdge, worldPerPixel, 100);
		device.queue.submit([encoder.finish()]);
		arena.rewind();
		wetEdgePass.resetAfterSubmit();
		const pixels = await captureTexturePixels(device, texture, SIZE, SIZE);
		texture.destroy();
		return pixels;
	};

	return {
		device,
		applyToSquare,
		cleanUp: () => {
			wetEdgePass.destroy();
			arena.destroy();
			texturePool.destroy();
		},
	};
}

function createSquareTexture(device: GPUDevice): GPUTexture {
	const texture = device.createTexture({
		label: "Test Square",
		size: { width: SIZE, height: SIZE },
		format: "rgba8unorm",
		usage:
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_DST |
			GPUTextureUsage.COPY_SRC,
	});
	const pixels = new Uint8Array(SIZE * SIZE * 4);
	for (let y = 16; y < 48; y++) {
		for (let x = 16; x < 48; x++) {
			pixels.set([255, 0, 0, 255], (y * SIZE + x) * 4);
		}
	}
	device.queue.writeTexture(
		{ texture },
		pixels,
		{ bytesPerRow: SIZE * 4 },
		{ width: SIZE, height: SIZE },
	);
	return texture;
}

/** Red value at column `x` of the row through the middle of the square. */
function readRed(pixels: Uint8Array, x: number): number {
	return pixels[(SIZE / 2) * SIZE * 4 + x * 4];
}

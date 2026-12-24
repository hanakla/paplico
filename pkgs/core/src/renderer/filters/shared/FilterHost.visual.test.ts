import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { captureTexturePixels } from "../../../testUtils/visualRegression";
import { BufferArena } from "../../canvas/00_gpu/BufferArena";
import { SharedBindLayouts } from "../../canvas/00_gpu/SharedBindLayouts";
import { TexturePool } from "../../canvas/00_gpu/TexturePool";
import type { Filter2DPassBindings } from "../../canvas/02_primitives/FilterRenderer";
import { FilterHost, FilterIO } from "./FilterHost";

const FORMAT: GPUTextureFormat = "rgba8unorm";
const SIZE = 8;

describe("FilterHost", () => {
	it("should give a pass the region position of each pixel", async () => {
		const { host, createIO, render } = await setUp();
		const pass = host.compileFullscreenPass({
			label: "Position",
			wgsl: /* wgsl */ `
				@fragment
				fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
					let world = papFragToWorld(input.position);
					let back = papWorldToUv(world) * papFrame.sourceSize;
					return vec4f(world / papFrame.regionSize, abs(back.x - input.position.x), 1.0);
				}
			`,
		});
		const io = createIO({
			sceneInfo: { textureSize: { width: SIZE, height: SIZE }, dpiScale: 2 },
			sourceContentOffset: { x: 1, y: 0 },
			coordinateSpace: {
				worldSize: { width: 100, height: 50 },
				sourceOffset: { x: 20, y: 10 },
			},
		});

		const pixels = await render(() =>
			pass.draw(io, { input: io.source, output: io.target }),
		);

		// Texel centre (4.5, 2.5) is 1.75 and 1.25 units into the content.
		const pixel = readPixel(pixels, 4, 2);
		expect(pixel[0]).toBe(Math.round(((20 + 1.75) / 100) * 255));
		expect(pixel[1]).toBe(Math.round(((10 + 1.25) / 50) * 255));
		expect(pixel[2]).toBe(0);
	});

	it("should not read the padding around the content", async () => {
		const { host, createIO, render } = await setUp();
		const pass = host.compileFullscreenPass({
			label: "Clamped",
			wgsl: /* wgsl */ `
				@fragment
				fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
					return papSampleInputWorldLinear(papFragToWorld(input.position));
				}
			`,
		});
		// Only the 4 x 4 texels in the middle are opaque.
		const io = createIO({
			sourceContentOffset: { x: 2, y: 2 },
			sourceContentSize: { width: 4, height: 4 },
		});

		const pixels = await render(() =>
			pass.draw(io, { input: io.source, output: io.target }),
		);

		expect(readPixel(pixels, 0, 0)).toEqual([255, 255, 255, 255]);
		expect(readPixel(pixels, 7, 4)).toEqual([255, 255, 255, 255]);
	});

	it("should bind the uniforms, the textures, and the filter's own group", async () => {
		const { device, host, createIO, createTexture, render } = await setUp();
		const bindGroupLayout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
			],
		});
		const own = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(own, 0, new Float32Array([0, 0, 0.2, 0]));
		const pass = host.compileFullscreenPass({
			label: "Groups",
			wgsl: /* wgsl */ `
				struct Uniforms { red: f32 }
				@group(1) @binding(0) var<uniform> uniforms: Uniforms;
				@group(1) @binding(1) var extra: texture_2d<f32>;
				@group(2) @binding(0) var<uniform> own: vec4f;

				@fragment
				fn fragmentMain() -> @location(0) vec4f {
					return vec4f(uniforms.red, textureLoad(extra, vec2i(4), 0).g, own.b, 1.0);
				}
			`,
			textures: ["float"],
			bindGroupLayout,
		});
		const io = createIO();

		const pixels = await render(() =>
			pass.draw(io, {
				input: io.source,
				output: io.target,
				uniforms: { red: 0.4 },
				textures: [createTexture()],
				bindGroup: device.createBindGroup({
					layout: bindGroupLayout,
					entries: [{ binding: 0, resource: { buffer: own } }],
				}),
			}),
		);

		expect(readPixel(pixels, 0, 0)).toEqual([102, 255, 51, 255]);
	});

	it("should tell a missing coverage mask from a real one", async () => {
		const { host, createIO, createTexture, render } = await setUp();
		const pass = host.compileFullscreenPass({
			label: "Mask",
			wgsl: /* wgsl */ `
				@fragment
				fn fragmentMain() -> @location(0) vec4f {
					return vec4f(f32(papFrame.hasCoverageMask), 0.0, 0.0, 1.0);
				}
			`,
		});
		const without = createIO();
		const masked = createIO({ maskTexture: createTexture() });
		// The mask is what this pass writes, so it cannot be bound as well.
		const writesMask = createIO({ maskTexture: without.target });

		const draw = (io: FilterIO) =>
			render(() => pass.draw(io, { input: io.source, output: io.target }), io);

		expect(readPixel(await draw(without), 0, 0)[0]).toBe(0);
		expect(readPixel(await draw(masked), 0, 0)[0]).toBe(255);
		expect(
			readPixel(
				await render(
					() =>
						pass.draw(writesMask, {
							input: writesMask.source,
							output: without.target,
						}),
					without,
				),
				0,
				0,
			)[0],
		).toBe(0);
	});

	it("should refuse a pass that reads what it writes", async () => {
		const { createIO } = await setUp();
		const io = createIO();

		expect(() => io.createFrameBindGroup(io.target, io.target)).toThrow(
			/cannot read the texture it writes/,
		);
	});

	it("should refuse a shader that uses the reserved group", async () => {
		const { host } = await setUp();

		expect(() =>
			host.compileFullscreenPass({
				label: "Reserved",
				wgsl: "@group(3) @binding(0) var<uniform> value: vec4f;",
			}),
		).toThrow(/@group\(3\) is reserved/);
	});
});

async function setUp() {
	const device = await getTestDevice();
	const arena = new BufferArena(device, new SharedBindLayouts(device).viewport);
	let encoder = device.createCommandEncoder();
	let lastIO: FilterIO | null = null;

	/** White texels in the middle, transparent ones in a border of 2. */
	const createTexture = () => {
		const texture = device.createTexture({
			size: { width: SIZE, height: SIZE },
			format: FORMAT,
			usage:
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
		});
		const data = new Uint8Array(SIZE * SIZE * 4);
		for (let y = 2; y < 6; y++) {
			data.fill(255, (y * SIZE + 2) * 4, (y * SIZE + 6) * 4);
		}
		device.queue.writeTexture({ texture }, data, { bytesPerRow: SIZE * 4 }, [
			SIZE,
			SIZE,
		]);
		return texture;
	};
	const createIO = (overrides: Partial<Filter2DPassBindings> = {}) => {
		lastIO = new FilterIO({
			device,
			get commandEncoder() {
				return encoder;
			},
			bufferArena: arena,
			texturePool: new TexturePool(device),
			sourceTexture: createTexture(),
			targetTexture: createTexture(),
			sceneInfo: { textureSize: { width: SIZE, height: SIZE }, dpiScale: 1 },
			...overrides,
		});
		return lastIO;
	};
	/** Submit what `record` records, and read the target of `io`. */
	const render = async (record: () => void, io = lastIO) => {
		if (!io) throw new Error("Create a FilterIO first");
		encoder = device.createCommandEncoder();
		device.pushErrorScope("validation");
		record();
		device.queue.submit([encoder.finish()]);
		expect(await device.popErrorScope()).toBeNull();
		return captureTexturePixels(device, io.target, SIZE, SIZE);
	};
	return {
		device,
		host: new FilterHost(device, FORMAT),
		createTexture,
		createIO,
		render,
	};
}

function readPixel(pixels: Uint8Array, x: number, y: number): number[] {
	const start = (y * SIZE + x) * 4;
	return [...pixels.subarray(start, start + 4)];
}

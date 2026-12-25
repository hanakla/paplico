import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import { createFullscreenPipeline } from "../../PipelineFactory";
import type { TexturePool } from "./TexturePool";

/** The pixels of a texture, on their way to the CPU. */
export interface PendingPixels {
	readonly width: number;
	readonly height: number;
	/** The premultiplied pixels, with 4 bytes each and no space between the rows.
	 *  Call once, after the commands of the copy were submitted. */
	read(): Promise<Uint8Array>;
	destroy(): void;
}

/** Bytes per row of a texture copy are a multiple of this. */
const COPY_ROW_ALIGNMENT = 256;

/** Copies textures of any color format to the CPU, with 8 bits per channel, so
 *  values above white are cut off. */
export class TextureReadback {
	private readonly pipeline: GPURenderPipeline;
	private readonly bindGroupLayout: GPUBindGroupLayout;
	private readonly sampler: GPUSampler;

	public constructor(
		private readonly device: GPUDevice,
		private readonly label: string,
	) {
		this.bindGroupLayout = device.createBindGroupLayout({
			label: `${label} Bind Group Layout`,
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			],
		});
		this.sampler = device.createSampler({
			label: `${label} Sampler`,
			magFilter: "linear",
			minFilter: "linear",
		});
		this.pipeline = createFullscreenPipeline({
			device,
			label: `${label} Pipeline`,
			shaderModule: device.createShaderModule({
				label: `${label} Shader`,
				code: COPY_SHADER,
			}),
			pipelineLayout: device.createPipelineLayout({
				bindGroupLayouts: [this.bindGroupLayout],
			}),
			targetFormat: "rgba8unorm",
		});
	}

	/** Record a copy of `source`, scaled to `width` and `height`. */
	public record(
		encoder: GPUCommandEncoder,
		texturePool: TexturePool,
		source: GPUTexture,
		{ width, height }: { width: number; height: number },
		profiler?: GPUTimingProfiler | null,
	): PendingPixels {
		const { device, label } = this;
		const bytes = texturePool.acquireExact(
			width,
			height,
			"rgba8unorm",
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			`${label} Texture`,
		);
		const pass = encoder.beginRenderPass({
			label: `${label} Pass`,
			timestampWrites: profiler?.timestampWrites(label),
			colorAttachments: [
				{
					view: bytes.createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
				},
			],
		});
		pass.setPipeline(this.pipeline);
		pass.setBindGroup(
			0,
			device.createBindGroup({
				label: `${label} Bind Group`,
				layout: this.bindGroupLayout,
				entries: [
					{ binding: 0, resource: this.sampler },
					{ binding: 1, resource: source.createView() },
				],
			}),
		);
		pass.draw(3);
		pass.end();

		const bytesPerRow =
			Math.ceil((width * 4) / COPY_ROW_ALIGNMENT) * COPY_ROW_ALIGNMENT;
		const buffer = device.createBuffer({
			label,
			size: bytesPerRow * height,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		encoder.copyTextureToBuffer(
			{ texture: bytes },
			{ buffer, bytesPerRow },
			{ width, height },
		);
		texturePool.release(bytes);

		return {
			width,
			height,
			read: async () => {
				await buffer.mapAsync(GPUMapMode.READ);
				return removeRowPadding(
					new Uint8Array(buffer.getMappedRange()),
					bytesPerRow,
					width,
					height,
				);
			},
			destroy: () => buffer.destroy(),
		};
	}
}

const COPY_SHADER = /* wgsl */ `
	@group(0) @binding(0) var linearSampler: sampler;
	@group(0) @binding(1) var source: texture_2d<f32>;

	struct VertexOutput {
		@builtin(position) position: vec4f,
		@location(0) texCoord: vec2f,
	}

	@vertex
	fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
		let corner = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
		return VertexOutput(
			vec4f(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0),
			corner,
		);
	}

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		return textureSampleLevel(source, linearSampler, input.texCoord, 0.0);
	}
`;

function removeRowPadding(
	padded: Uint8Array,
	bytesPerRow: number,
	width: number,
	height: number,
): Uint8Array {
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const start = y * bytesPerRow;
		pixels.set(padded.subarray(start, start + width * 4), y * width * 4);
	}
	return pixels;
}

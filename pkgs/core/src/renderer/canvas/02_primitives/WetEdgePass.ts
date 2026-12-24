import type { WetEdgeConfig } from "../../../schema";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import {
	BlurPyramidBuilder,
	requiredPyramidLevels,
	selectPyramidLevels,
} from "../00_gpu/BlurPyramid";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { TexturePool } from "../00_gpu/TexturePool";
import { WET_EDGE_SHADER } from "./wetEdge.wgsl";

interface WetEdgePipelines {
	readonly layout: GPUBindGroupLayout;
	readonly sampler: GPUSampler;
	readonly erode: GPURenderPipeline;
	readonly rim: GPURenderPipeline;
	readonly compose: GPURenderPipeline;
}

/** Must match MAX_EROSION_TAPS in wetEdge.wgsl. */
const MAX_EROSION_RADIUS_PX = 48;
const MAX_RIM_BLUR_PX = 64;
const UNIFORM_FLOATS = 8;
const COVERAGE_FORMAT: GPUTextureFormat = "r8unorm";

/**
 * Watercolor edge of a wash stroke, applied to the finished picture of one
 * appearance. The coverage is eroded, and the band between the coverage and
 * its eroded shape is darkened. Not for strokes that run the wet layer.
 */
export class WetEdgePass {
	private readonly device: GPUDevice;
	private readonly texturePool: TexturePool;
	private readonly bufferArena: BufferArena;
	private readonly canvasFormat: GPUTextureFormat;
	private readonly rimBlur: BlurPyramidBuilder;
	private pipelines: WetEdgePipelines | null = null;
	/** Textures of the running `applyWetEdge` call. */
	private scratchTextures: GPUTexture[] = [];

	public constructor(
		device: GPUDevice,
		texturePool: TexturePool,
		bufferArena: BufferArena,
		canvasFormat: GPUTextureFormat,
	) {
		this.device = device;
		this.texturePool = texturePool;
		this.bufferArena = bufferArena;
		this.canvasFormat = canvasFormat;
		this.rimBlur = new BlurPyramidBuilder(device, (width, height, format) =>
			this.acquireScratch(width, height, format, "Wet Edge Blur"),
		);
	}

	/**
	 * Apply the edge to `texture` in place. `worldPerPixel` converts the world
	 * lengths of `wetEdge` to texels, and `brushSize` caps the edge width.
	 * `texture` needs `TEXTURE_BINDING` and `COPY_DST`.
	 */
	public applyWetEdge(
		encoder: GPUCommandEncoder,
		texture: GPUTexture,
		wetEdge: WetEdgeConfig,
		worldPerPixel: number,
		brushSize: number,
	): void {
		const radiusWorld = Math.min(Math.max(wetEdge.width, 0), brushSize);
		const radiusPx = Math.min(
			Math.round(radiusWorld / Math.max(worldPerPixel, 1e-6)),
			MAX_EROSION_RADIUS_PX,
		);
		if (radiusPx < 1) return;

		this.pipelines ??= createWetEdgePipelines(this.device, this.canvasFormat);
		const { erode, rim, compose } = this.pipelines;
		const { width, height } = texture;
		const erodedX = this.acquireScratch(
			width,
			height,
			COVERAGE_FORMAT,
			"Wet Edge Eroded X",
		);
		const eroded = this.acquireScratch(
			width,
			height,
			COVERAGE_FORMAT,
			"Wet Edge Eroded",
		);
		const rimBand = this.acquireScratch(
			width,
			height,
			COVERAGE_FORMAT,
			"Wet Edge Rim",
		);
		const composed = this.acquireScratch(
			width,
			height,
			this.canvasFormat,
			"Wet Edge Composed",
			GPUTextureUsage.COPY_SRC,
		);

		this.encodePass(encoder, this.pipelines, erode, erodedX, texture, texture, [
			1 / width,
			0,
			radiusPx,
			0,
			0,
			0,
		]);
		// The last value selects the red channel, which holds the coverage of an
		// r8unorm source.
		this.encodePass(encoder, this.pipelines, erode, eroded, erodedX, erodedX, [
			0,
			1 / height,
			radiusPx,
			0,
			0,
			1,
		]);
		this.encodePass(encoder, this.pipelines, rim, rimBand, texture, eroded, []);
		this.encodePass(
			encoder,
			this.pipelines,
			compose,
			composed,
			texture,
			this.blurRim(encoder, rimBand, wetEdge.blur, worldPerPixel),
			[0, 0, 0, wetEdge.intensity, wetEdge.darkening, 0],
		);
		encoder.copyTextureToTexture(
			{ texture: composed },
			{ texture },
			{ width, height },
		);

		for (const scratch of this.scratchTextures) {
			this.texturePool.release(scratch);
		}
		this.scratchTextures = [];
	}

	/** Reuse the uniform buffers. Call after `queue.submit()`. */
	public resetAfterSubmit(): void {
		this.rimBlur.beginFrame();
	}

	public destroy(): void {
		this.rimBlur.destroy();
		this.pipelines = null;
	}

	/** `rim` blurred by `blurWorld`, or `rim` itself for less than a texel. */
	private blurRim(
		encoder: GPUCommandEncoder,
		rim: GPUTexture,
		blurWorld: number,
		worldPerPixel: number,
	): GPUTexture {
		const blurPx = Math.min(
			blurWorld / Math.max(worldPerPixel, 1e-6),
			MAX_RIM_BLUR_PX,
		);
		if (blurPx < 1) return rim;
		const levels = this.rimBlur.build(
			encoder,
			rim,
			rim.width,
			rim.height,
			requiredPyramidLevels(blurPx),
		);
		// Rounded up: the levels are far apart, and the lower one would leave the
		// rim much sharper than the brush asks for.
		const { lo, hi, mix } = selectPyramidLevels(blurPx, levels.length);
		const level = mix > 0 ? hi : lo;
		return level === 0 ? rim : levels[level - 1].texture;
	}

	private encodePass(
		encoder: GPUCommandEncoder,
		{ layout, sampler }: WetEdgePipelines,
		pipeline: GPURenderPipeline,
		target: GPUTexture,
		source: GPUTexture,
		coverage: GPUTexture,
		params: readonly number[],
	): void {
		const uniforms = new Float32Array(UNIFORM_FLOATS);
		uniforms.set(params);
		const { buffer } = this.bufferArena.writeUniform(uniforms);
		const pass = encoder.beginRenderPass({
			label: "Wet Edge Pass",
			colorAttachments: [
				{ view: target.createView(), loadOp: "clear", storeOp: "store" },
			],
		});
		pass.setPipeline(pipeline);
		pass.setBindGroup(
			0,
			this.device.createBindGroup({
				label: "Wet Edge BindGroup",
				layout,
				entries: [
					{ binding: 0, resource: source.createView() },
					{ binding: 1, resource: sampler },
					{ binding: 2, resource: { buffer } },
					{ binding: 3, resource: coverage.createView() },
				],
			}),
		);
		pass.draw(3);
		pass.end();
	}

	private acquireScratch(
		width: number,
		height: number,
		format: GPUTextureFormat,
		label: string,
		extraUsage: GPUTextureUsageFlags = 0,
	): GPUTexture {
		const texture = this.texturePool.acquireExact(
			width,
			height,
			format,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				extraUsage,
			label,
		);
		this.scratchTextures.push(texture);
		return texture;
	}
}

function createWetEdgePipelines(
	device: GPUDevice,
	canvasFormat: GPUTextureFormat,
): WetEdgePipelines {
	const { module } = compileShaderModule(device, {
		label: "Wet Edge Shader",
		code: WET_EDGE_SHADER,
	});
	// The layout is explicit because fs_erode never reads binding 3, and an
	// automatic layout would leave it out and reject the shared bind group.
	const layout = device.createBindGroupLayout({
		label: "Wet Edge BindGroupLayout",
		entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
			{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
		],
	});
	const pipelineLayout = device.createPipelineLayout({
		label: "Wet Edge PipelineLayout",
		bindGroupLayouts: [layout],
	});
	const createPipeline = (
		label: string,
		entryPoint: string,
		format: GPUTextureFormat,
	) =>
		device.createRenderPipeline({
			label,
			layout: pipelineLayout,
			vertex: { module, entryPoint: "vs_main" },
			fragment: { module, entryPoint, targets: [{ format }] },
			primitive: { topology: "triangle-list" },
		});
	return {
		layout,
		sampler: device.createSampler({
			label: "Wet Edge Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		}),
		erode: createPipeline(
			"Wet Edge Erode Pipeline",
			"fs_erode",
			COVERAGE_FORMAT,
		),
		rim: createPipeline("Wet Edge Rim Pipeline", "fs_rim", COVERAGE_FORMAT),
		compose: createPipeline(
			"Wet Edge Compose Pipeline",
			"fs_compose",
			canvasFormat,
		),
	};
}

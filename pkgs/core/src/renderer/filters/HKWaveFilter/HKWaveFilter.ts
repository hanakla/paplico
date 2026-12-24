import type { StructuredView } from "webgpu-utils";
import type { Appearance, Filter } from "../../../schema";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import type {
	Filter2DHandler,
	Filter2DPassBindings,
} from "../../canvas/02_primitives/FilterRenderer";
import { HK_WAVE_SHADER } from "./hk-wave.wgsl";

export interface HKWaveParams {
	amplitude: number;
	frequency: number;
	angleValue: number;
	crossWave: boolean;
	time: number;
}
export interface HKWaveFilter extends Appearance<HKWaveParams> {
	processor: "hk:wave";
}

export class HKWaveFilterHandler implements Filter2DHandler {
	private pipeline: GPURenderPipeline | null = null;
	private bindGroupLayout: GPUBindGroupLayout | null = null;
	private uniformView: StructuredView | null = null;
	private canvasFormat: GPUTextureFormat = "rgba8unorm";

	public async initialize(
		device: GPUDevice,
		canvasFormat: GPUTextureFormat,
	): Promise<void> {
		this.canvasFormat = canvasFormat;
		const { module, uniformViews } = compileShaderModule(device, {
			label: "HK Wave Filter Shader",
			code: HK_WAVE_SHADER,
		});

		this.uniformView = uniformViews.uniforms;

		this.bindGroupLayout = device.createBindGroupLayout({
			label: "HK Wave Bind Group Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					sampler: { type: "filtering" },
				},
			],
		});

		this.pipeline = device.createRenderPipeline({
			label: "HK Wave Filter Pipeline",
			layout: device.createPipelineLayout({
				bindGroupLayouts: [this.bindGroupLayout],
			}),
			vertex: { module, entryPoint: "vertexMain" },
			fragment: {
				module,
				entryPoint: "fragmentMain",
				targets: [{ format: this.canvasFormat }],
			},
			primitive: { topology: "triangle-list" },
		});
	}

	public postProcess(context: Filter2DPassBindings, filter: Filter): void {
		const f = filter as HKWaveFilter;
		const {
			device,
			sourceTexture,
			targetTexture,
			commandEncoder,
			sceneInfo: { textureSize, dpiScale },
		} = context;

		if (!this.pipeline || !this.bindGroupLayout || !this.uniformView) {
			console.warn("HKWaveFilterHandler not initialized");
			return;
		}

		const params = f.paramData.params;

		// The bake may cover only a viewport-clamped sub-rect of the element;
		// anchor the wave phase to the full element rect (see waveWorldPos)
		// so the waves stay fixed while zooming or panning.
		const worldSize = context.sourceWorldSize ?? {
			width: textureSize.width / dpiScale,
			height: textureSize.height / dpiScale,
		};
		const contentOffset = context.sourceContentOffset ?? { x: 0, y: 0 };
		const elementWorldSize = context.coordinateSpace?.worldSize ?? worldSize;
		const worldOrigin = context.coordinateSpace?.sourceOffset ?? { x: 0, y: 0 };

		this.uniformView.set({
			resolution: [textureSize.width, textureSize.height],
			contentOffset: [contentOffset.x, contentOffset.y],
			worldOrigin: [worldOrigin.x, worldOrigin.y],
			elementSize: [elementWorldSize.width, elementWorldSize.height],
			dpiScale,
			amplitude: params.amplitude,
			frequency: params.frequency,
			angleRad: (params.angleValue * Math.PI) / 180.0,
			crossWave: params.crossWave ? 1.0 : 0.0,
			time: params.time,
		});

		const uniformBuffer = device.createBuffer({
			label: "HK Wave Uniform Buffer",
			size: this.uniformView.arrayBuffer.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(uniformBuffer, 0, this.uniformView.arrayBuffer);

		const sampler = device.createSampler({
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});

		const bindGroup = device.createBindGroup({
			label: "HK Wave Bind Group",
			layout: this.bindGroupLayout,
			entries: [
				{ binding: 0, resource: { buffer: uniformBuffer } },
				{ binding: 1, resource: sourceTexture.createView() },
				{ binding: 2, resource: sampler },
			],
		});

		const pass = commandEncoder.beginRenderPass({
			label: "HK Wave Filter Pass",
			colorAttachments: [
				{
					view: targetTexture.createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
				},
			],
		});

		pass.setPipeline(this.pipeline);
		pass.setBindGroup(0, bindGroup);
		pass.draw(3, 1, 0, 0);
		pass.end();
	}

	public getExpansionMargin(filter: Filter): number {
		const f = filter as HKWaveFilter;
		return (f.paramData.params.amplitude ?? 0) / 2;
	}

	/** The wave displaces by half its amplitude along an axis. Rotated, the
	 *  displacement stretches by the aspect ratio of the texture the shader
	 *  runs on, which a capture clipped at the canvas edge makes far wider
	 *  than `bounds`, so the read may reach anywhere it captured. */
	public getBackdropFootprint(
		filter: Filter,
		bounds: { width: number; height: number },
	): number {
		const p = (filter as HKWaveFilter).paramData.params;
		return p.angleValue % 180 === 0
			? 0.5 * Math.abs(p.amplitude) * (p.crossWave ? Math.SQRT2 : 1)
			: Math.hypot(bounds.width, bounds.height);
	}

	public getDetailDensity(): number {
		return Number.POSITIVE_INFINITY;
	}

	public onScaleFilter(
		params: Filter,
		[scaleX, scaleY]: [number, number],
	): Filter {
		const f = params as HKWaveFilter;
		const uniformScale = Math.sqrt(scaleX * scaleY);
		return {
			...f,
			paramData: {
				...f.paramData,
				params: {
					...f.paramData.params,
					amplitude: f.paramData.params.amplitude * uniformScale,
				},
			},
		};
	}

	public onInterpolate(paramsA: unknown, paramsB: unknown, t: number): unknown {
		const a = paramsA as HKWaveFilter["paramData"]["params"];
		const b = paramsB as HKWaveFilter["paramData"]["params"];
		return {
			amplitude: a.amplitude + (b.amplitude - a.amplitude) * t,
			frequency: a.frequency + (b.frequency - a.frequency) * t,
			angleValue: a.angleValue + (b.angleValue - a.angleValue) * t,
			crossWave: t < 0.5 ? a.crossWave : b.crossWave,
			time: a.time + (b.time - a.time) * t,
		};
	}

	public destroy(): void {
		this.pipeline = null;
		this.bindGroupLayout = null;
		this.uniformView = null;
	}
}

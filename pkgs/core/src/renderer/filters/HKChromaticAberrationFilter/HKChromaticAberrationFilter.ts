import type { StructuredView } from "webgpu-utils";
import type { Appearance, Filter } from "../../../schema";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import type {
	Filter2DHandler,
	Filter2DPassBindings,
	FilterRenderRequirements,
} from "../../canvas/02_primitives/FilterRenderer";
import { HK_CHROMATIC_ABERRATION_SHADER } from "./hk-chromatic-aberration.wgsl";

export interface HKChromaticAberrationParams {
	colorMode: "rgb" | "cmyk" | "pastel" | "rc";
	shiftType: "move" | "zoom";
	strength: number;
	angle: number;
	opacity: number;
	blendMode: "over" | "under";
	useFocusPoint: boolean;
	focusPointX: number;
	focusPointY: number;
	focusGradient: number;
}
export interface HKChromaticAberrationFilter
	extends Appearance<HKChromaticAberrationParams> {
	processor: "hk:chromatic-aberration";
}

export class HKChromaticAberrationFilterHandler implements Filter2DHandler {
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
			label: "HK Chromatic Aberration Filter Shader",
			code: HK_CHROMATIC_ABERRATION_SHADER,
		});

		this.uniformView = uniformViews.uniforms;

		this.bindGroupLayout = device.createBindGroupLayout({
			label: "HK Chromatic Aberration Bind Group Layout",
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
			label: "HK Chromatic Aberration Filter Pipeline",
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
		const f = filter as HKChromaticAberrationFilter;
		const {
			device,
			sourceTexture,
			targetTexture,
			commandEncoder,
			sceneInfo: { textureSize, dpiScale },
		} = context;

		if (!this.pipeline || !this.bindGroupLayout || !this.uniformView) {
			console.warn("HKChromaticAberrationFilterHandler not initialized");
			return;
		}

		const params = f.paramData.params;

		// The focus point is placed on the element's whole bake, so a bake cut
		// to the view keeps the separation where the whole one has it.
		const worldSize = context.sourceWorldSize ?? {
			width: textureSize.width / dpiScale,
			height: textureSize.height / dpiScale,
		};
		const contentOffset = context.sourceContentOffset ?? { x: 0, y: 0 };
		const elementWorldSize = context.coordinateSpace?.worldSize ?? worldSize;
		const worldOrigin = context.coordinateSpace?.sourceOffset ?? { x: 0, y: 0 };

		const colorModeMap: Record<string, number> = {
			rgb: 0,
			cmyk: 1,
			pastel: 2,
			rc: 3,
		};

		this.uniformView.set({
			resolution: [textureSize.width, textureSize.height],
			contentOffset: [contentOffset.x, contentOffset.y],
			worldOrigin: [worldOrigin.x, worldOrigin.y],
			elementSize: [elementWorldSize.width, elementWorldSize.height],
			dpiScale,
			strength: params.strength,
			angle: params.angle,
			colorMode: colorModeMap[params.colorMode] ?? 0,
			opacity: params.opacity,
			blendMode: params.blendMode === "over" ? 0.0 : 1.0,
			useFocusPoint: params.useFocusPoint ? 1.0 : 0.0,
			focusPointX: params.focusPointX,
			focusPointY: params.focusPointY,
			focusGradient: params.focusGradient,
			shiftType: params.shiftType === "move" ? 0.0 : 1.0,
		});

		const uniformBuffer = device.createBuffer({
			label: "HK Chromatic Aberration Uniform Buffer",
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
			label: "HK Chromatic Aberration Bind Group",
			layout: this.bindGroupLayout,
			entries: [
				{ binding: 0, resource: { buffer: uniformBuffer } },
				{ binding: 1, resource: sourceTexture.createView() },
				{ binding: 2, resource: sampler },
			],
		});

		const pass = commandEncoder.beginRenderPass({
			label: "HK Chromatic Aberration Filter Pass",
			timestampWrites: context.profiler?.timestampWrites(
				context.timingLabel ?? "HK Chromatic Aberration Filter",
			),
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
		const f = filter as HKChromaticAberrationFilter;
		return f.paramData.params.strength;
	}

	/** A shift grows with the distance from the focus point, raised to the
	 *  focus gradient. A negative gradient may reach anywhere it captured. */
	public getBackdropFootprint(
		filter: Filter,
		bounds: { width: number; height: number },
	): number {
		const p = (filter as HKChromaticAberrationFilter).paramData.params;
		if (!p.useFocusPoint) {
			return p.shiftType === "zoom" ? p.strength * Math.SQRT1_2 : p.strength;
		}
		if (p.focusGradient < 0) return Math.hypot(bounds.width, bounds.height);
		const farthest = Math.hypot(
			Math.max(p.focusPointX, 1 - p.focusPointX),
			Math.max(p.focusPointY, 1 - p.focusPointY),
		);
		const exponent =
			p.shiftType === "zoom" ? 1 + p.focusGradient : p.focusGradient;
		return p.strength * farthest ** exponent;
	}

	public getDetailDensity(): number {
		return Number.POSITIVE_INFINITY;
	}

	/** Every read stays within the footprint and is placed on the element's
	 *  whole bake, so a bake cut to the view gives the same pixels. */
	public getRenderConfigure(): Partial<FilterRenderRequirements> {
		return { cropSafe: true };
	}

	public onScaleFilter(
		params: Filter,
		[scaleX, scaleY]: [number, number],
	): Filter {
		const f = params as HKChromaticAberrationFilter;
		const uniformScale = Math.sqrt(scaleX * scaleY);
		return {
			...f,
			paramData: {
				...f.paramData,
				params: {
					...f.paramData.params,
					strength: f.paramData.params.strength * uniformScale,
				},
			},
		};
	}

	public onInterpolate(paramsA: unknown, paramsB: unknown, t: number): unknown {
		const a = paramsA as HKChromaticAberrationFilter["paramData"]["params"];
		const b = paramsB as HKChromaticAberrationFilter["paramData"]["params"];
		return {
			colorMode: t < 0.5 ? a.colorMode : b.colorMode,
			shiftType: t < 0.5 ? a.shiftType : b.shiftType,
			strength: a.strength + (b.strength - a.strength) * t,
			angle: a.angle + (b.angle - a.angle) * t,
			opacity: a.opacity + (b.opacity - a.opacity) * t,
			blendMode: t < 0.5 ? a.blendMode : b.blendMode,
			useFocusPoint: t < 0.5 ? a.useFocusPoint : b.useFocusPoint,
			focusPointX: a.focusPointX + (b.focusPointX - a.focusPointX) * t,
			focusPointY: a.focusPointY + (b.focusPointY - a.focusPointY) * t,
			focusGradient: a.focusGradient + (b.focusGradient - a.focusGradient) * t,
		};
	}

	public destroy(): void {
		this.pipeline = null;
		this.bindGroupLayout = null;
		this.uniformView = null;
	}
}

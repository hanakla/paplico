import {
	getSizeAndAlignmentOfUnsizedArrayElement,
	makeShaderDataDefinitions,
	makeStructuredView,
	type ShaderDataDefinitions,
	type StructuredView,
} from "webgpu-utils";
import { PAINT_COMMON_WGSL } from "./paintCommon.wgsl";
import { VIEWPORT_UNIFORMS_STRUCT_WGSL } from "./transformCommon.wgsl";

export interface PaintReflection {
	readonly definitions: ShaderDataDefinitions;
	readonly gradientByteLength: number;
	readonly colorStopsByteLength: number;
	createUniformView(): StructuredView;
	createColorStopsView(maxStops?: number): StructuredView;
}

const DEFAULT_MAX_COLOR_STOPS = 16;
let cachedViewportDefs: ShaderDataDefinitions | null = null;
let cachedPaintDefs: ShaderDataDefinitions | null = null;

/**
 * Device-lifetime shared bind group layouts (@group(0..3)), linear/nearest
 * clamp samplers, WGSL-reflected StructuredView factories, and 1x1 / zeroed
 * placeholder bindings that all higher layers share.
 *
 * Render and compute pipelines are NOT compiled here so 00_gpu never imports
 * feature WGSL files from higher layers.
 */
export class SharedBindLayouts {
	/** @group(0): viewport uniform block (vertex + fragment). */
	public readonly viewport: GPUBindGroupLayout;
	/** @group(1), or @group(2) in the brush pipelines: per-element transform
	 *  storage array (vertex). */
	public readonly transforms: GPUBindGroupLayout;
	/** @group(2): paint / gradient uniform + stops + mesh storage + pattern texture. */
	public readonly paint: GPUBindGroupLayout;
	/** @group(3): inline clip/object mask atlas texture + sampler + rect storage. */
	public readonly mask: GPUBindGroupLayout;

	public readonly linearSampler: GPUSampler;
	public readonly nearestSampler: GPUSampler;

	public readonly viewportByteLength: number;
	public readonly paintReflection: PaintReflection;

	public readonly dummyPaintTexture: GPUTexture;
	public readonly dummyPaintTextureView: GPUTextureView;
	public readonly dummyPaintStorageBuffer: GPUBuffer;
	public readonly dummyPaintBindGroup: GPUBindGroup;

	public readonly dummyMaskTexture: GPUTexture;
	public readonly dummyMaskTextureView: GPUTextureView;
	public readonly dummyMaskBindGroup: GPUBindGroup;

	private readonly dummyPaintUniformBuffer: GPUBuffer;
	private readonly dummyPaintStopsBuffer: GPUBuffer;
	private readonly dummyMaskRectsBuffer: GPUBuffer;

	public constructor(device: GPUDevice) {
		const sampleViewportView = createViewportStructuredView();
		this.viewportByteLength = sampleViewportView.arrayBuffer.byteLength;

		const paintDefs = getPaintShaderDefs();
		const sampleGradientView = makeStructuredView(paintDefs.uniforms.gradient);
		const gradientByteLength = sampleGradientView.arrayBuffer.byteLength;
		const colorStopElem = getSizeAndAlignmentOfUnsizedArrayElement(
			paintDefs.storages.colorStops,
		);
		if (colorStopElem.size <= 0) {
			throw new Error(
				"Failed to reflect ColorStop element size from PAINT_COMMON_WGSL",
			);
		}
		const colorStopStride = colorStopElem.size;
		const colorStopsByteLength = colorStopStride * DEFAULT_MAX_COLOR_STOPS;

		this.paintReflection = {
			definitions: paintDefs,
			gradientByteLength,
			colorStopsByteLength,
			createUniformView: () => makeStructuredView(paintDefs.uniforms.gradient),
			createColorStopsView: (maxStops = DEFAULT_MAX_COLOR_STOPS) =>
				makeStructuredView(
					paintDefs.storages.colorStops,
					new ArrayBuffer(colorStopStride * maxStops),
				),
		};

		this.viewport = device.createBindGroupLayout({
			label: "@group(0) Viewport Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
			],
		});

		this.transforms = device.createBindGroupLayout({
			label: "@group(1) Transforms Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.VERTEX,
					buffer: { type: "read-only-storage" },
				},
			],
		});

		this.paint = device.createBindGroupLayout({
			label: "@group(2) Paint Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 3,
					visibility: GPUShaderStage.FRAGMENT,
					sampler: {},
				},
				{
					binding: 4,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 5,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 6,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "read-only-storage" },
				},
			],
		});

		this.mask = device.createBindGroupLayout({
			label: "@group(3) Mask Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float", viewDimension: "2d" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					sampler: {},
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "read-only-storage" },
				},
			],
		});

		this.linearSampler = device.createSampler({
			label: "Shared Linear Clamp Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});

		this.nearestSampler = device.createSampler({
			label: "Shared Nearest Clamp Sampler",
			magFilter: "nearest",
			minFilter: "nearest",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});

		this.dummyPaintUniformBuffer = device.createBuffer({
			label: "Dummy Paint Uniform",
			size: gradientByteLength,
			usage: GPUBufferUsage.UNIFORM,
		});
		this.dummyPaintStopsBuffer = device.createBuffer({
			label: "Dummy Paint Stops",
			size: 32,
			usage: GPUBufferUsage.STORAGE,
		});
		this.dummyPaintStorageBuffer = device.createBuffer({
			label: "Dummy Paint Mesh Storage",
			size: 256,
			usage: GPUBufferUsage.STORAGE,
		});
		this.dummyPaintTexture = device.createTexture({
			label: "Dummy Paint Texture",
			size: { width: 1, height: 1 },
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING,
		});
		this.dummyPaintTextureView = this.dummyPaintTexture.createView();
		this.dummyPaintBindGroup = device.createBindGroup({
			label: "Dummy Paint BindGroup",
			layout: this.paint,
			entries: [
				{ binding: 0, resource: { buffer: this.dummyPaintUniformBuffer } },
				{ binding: 1, resource: { buffer: this.dummyPaintStopsBuffer } },
				{ binding: 2, resource: this.dummyPaintTextureView },
				{ binding: 3, resource: this.linearSampler },
				{ binding: 4, resource: { buffer: this.dummyPaintStorageBuffer } },
				{ binding: 5, resource: { buffer: this.dummyPaintStorageBuffer } },
				{ binding: 6, resource: { buffer: this.dummyPaintStorageBuffer } },
			],
		});

		this.dummyMaskTexture = device.createTexture({
			label: "Dummy White Mask Texture",
			size: { width: 1, height: 1 },
			format: "r8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		device.queue.writeTexture(
			{ texture: this.dummyMaskTexture },
			new Uint8Array([255]),
			{ bytesPerRow: 1 },
			{ width: 1, height: 1 },
		);
		this.dummyMaskTextureView = this.dummyMaskTexture.createView();
		this.dummyMaskRectsBuffer = device.createBuffer({
			label: "Dummy Mask Rects",
			size: 16,
			usage: GPUBufferUsage.STORAGE,
		});
		this.dummyMaskBindGroup = device.createBindGroup({
			label: "Dummy Mask BindGroup",
			layout: this.mask,
			entries: [
				{ binding: 0, resource: this.dummyMaskTextureView },
				{ binding: 1, resource: this.linearSampler },
				{ binding: 2, resource: { buffer: this.dummyMaskRectsBuffer } },
			],
		});
	}

	public destroy(): void {
		this.dummyPaintUniformBuffer.destroy();
		this.dummyPaintStopsBuffer.destroy();
		this.dummyPaintStorageBuffer.destroy();
		this.dummyPaintTexture.destroy();
		this.dummyMaskTexture.destroy();
		this.dummyMaskRectsBuffer.destroy();
	}
}

export function createViewportStructuredView(): StructuredView {
	return makeStructuredView(getViewportShaderDefs().uniforms.uniforms);
}

function getViewportShaderDefs(): ShaderDataDefinitions {
	cachedViewportDefs ??= makeShaderDataDefinitions(
		`${VIEWPORT_UNIFORMS_STRUCT_WGSL}\n@group(0) @binding(0) var<uniform> uniforms: Uniforms;`,
	);
	return cachedViewportDefs;
}

function getPaintShaderDefs(): ShaderDataDefinitions {
	cachedPaintDefs ??= makeShaderDataDefinitions(PAINT_COMMON_WGSL);
	return cachedPaintDefs;
}

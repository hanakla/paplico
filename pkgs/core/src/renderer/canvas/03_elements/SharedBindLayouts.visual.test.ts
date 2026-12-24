import { describe, expect, it } from "vitest";
import { getTestDevice } from "../../../testUtils/shaderTestHarness";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import { createGeometryPipeline } from "../../PipelineFactory";
import { PREMULTIPLIED_ALPHA_BLEND } from "../../shaders/bezierStrokePipeline";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	UNIFIED_VERTEX_BYTES,
	UNIFIED_VERTEX_OFFSETS,
} from "../00_gpu/unifiedVertexLayout";
import {
	STRIP_DRAW_LAYOUT,
	STRIP_INSTANCE_LAYOUT,
} from "../01_caches/stripInstanceLayout";
import { STRIP_SHADER } from "../02_primitives/strips/strip.wgsl";
import { UNIFIED_GEOMETRY_SHADER } from "./unified.wgsl";

describe("SharedBindLayouts (real WebGPU validation)", () => {
	it("should compile and execute draw(0) on both unified-geometry and strip pipelines with dummy @group(2..3) without WebGPU validation errors", async () => {
		const device = await getTestDevice();
		device.pushErrorScope("validation");

		const shared = new SharedBindLayouts(device);
		expect(shared.viewportByteLength).toBe(28);
		expect(shared.paintReflection.gradientByteLength).toBeGreaterThan(0);
		expect(shared.paintReflection.colorStopsByteLength).toBe(24 * 16);

		const unifiedModule = compileShaderModule(device, {
			label: "SharedBindLayouts Test Unified Shader",
			code: UNIFIED_GEOMETRY_SHADER,
		}).module;

		const unifiedLayout = device.createPipelineLayout({
			bindGroupLayouts: [
				shared.viewport,
				shared.transforms,
				shared.paint,
				shared.mask,
			],
		});

		const unifiedPipeline = createGeometryPipeline({
			device,
			label: "SharedBindLayouts Test Unified Pipeline",
			shaderModule: unifiedModule,
			pipelineLayout: unifiedLayout,
			targetFormat: "rgba8unorm",
			blend: PREMULTIPLIED_ALPHA_BLEND,
			topology: "triangle-list",
			vertexBufferLayout: {
				arrayStride: UNIFIED_VERTEX_BYTES,
				attributes: [
					{
						shaderLocation: 0,
						offset: UNIFIED_VERTEX_OFFSETS.position * 4,
						format: "float32x2",
					},
					{
						shaderLocation: 1,
						offset: UNIFIED_VERTEX_OFFSETS.color * 4,
						format: "float32x4",
					},
					{
						shaderLocation: 2,
						offset: UNIFIED_VERTEX_OFFSETS.offset * 4,
						format: "float32x2",
					},
					{
						shaderLocation: 3,
						offset: UNIFIED_VERTEX_OFFSETS.elementIndex * 4,
						format: "uint32",
					},
				],
			},
		});

		const stripGeometryLayout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.VERTEX,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
			],
		});
		const stripLayout = device.createPipelineLayout({
			bindGroupLayouts: [
				shared.viewport,
				stripGeometryLayout,
				shared.paint,
				shared.mask,
			],
		});
		const stripModule = compileShaderModule(device, {
			label: "SharedBindLayouts Test Strip Shader",
			code: STRIP_SHADER,
		}).module;
		const stripPipeline = createGeometryPipeline({
			device,
			label: "SharedBindLayouts Test Strip Pipeline",
			shaderModule: stripModule,
			vertexBufferLayouts: [STRIP_INSTANCE_LAYOUT, STRIP_DRAW_LAYOUT],
			pipelineLayout: stripLayout,
			topology: "triangle-strip",
			targetFormat: "rgba8unorm",
			blend: PREMULTIPLIED_ALPHA_BLEND,
		});

		const vpBuffer = device.createBuffer({
			size: shared.viewportByteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		const vpBindGroup = device.createBindGroup({
			layout: shared.viewport,
			entries: [{ binding: 0, resource: { buffer: vpBuffer } }],
		});
		const tfBuffer = device.createBuffer({
			size: 48,
			usage: GPUBufferUsage.STORAGE,
		});
		const tfBindGroup = device.createBindGroup({
			layout: shared.transforms,
			entries: [{ binding: 0, resource: { buffer: tfBuffer } }],
		});
		const stripTex = device.createTexture({
			size: { width: 1, height: 1 },
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING,
		});
		const stripGeoBindGroup = device.createBindGroup({
			layout: stripGeometryLayout,
			entries: [
				{ binding: 0, resource: { buffer: tfBuffer } },
				{ binding: 1, resource: stripTex.createView() },
				{ binding: 2, resource: stripTex.createView() },
			],
		});
		const dummyVertexBuffer = device.createBuffer({
			size: 64,
			usage: GPUBufferUsage.VERTEX,
		});
		const target = device.createTexture({
			size: { width: 4, height: 4 },
			format: "rgba8unorm",
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});

		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: target.createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
				},
			],
		});

		pass.setPipeline(unifiedPipeline);
		pass.setBindGroup(0, vpBindGroup);
		pass.setBindGroup(1, tfBindGroup);
		pass.setBindGroup(2, shared.dummyPaintBindGroup);
		pass.setBindGroup(3, shared.dummyMaskBindGroup);
		pass.setVertexBuffer(0, dummyVertexBuffer);
		pass.draw(0);

		pass.setPipeline(stripPipeline);
		pass.setBindGroup(0, vpBindGroup);
		pass.setBindGroup(1, stripGeoBindGroup);
		pass.setBindGroup(2, shared.dummyPaintBindGroup);
		pass.setBindGroup(3, shared.dummyMaskBindGroup);
		pass.setVertexBuffer(0, dummyVertexBuffer);
		pass.setVertexBuffer(1, dummyVertexBuffer);
		pass.draw(0);

		pass.end();
		device.queue.submit([encoder.finish()]);

		const validationError = await device.popErrorScope();
		expect(validationError).toBeNull();

		vpBuffer.destroy();
		tfBuffer.destroy();
		stripTex.destroy();
		dummyVertexBuffer.destroy();
		target.destroy();
		shared.destroy();
	});
});

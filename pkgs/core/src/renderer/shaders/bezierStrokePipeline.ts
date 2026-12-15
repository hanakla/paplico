import { compileShaderModule } from "../../utils/wgpu-utils";
import { createGeometryPipeline } from "../PipelineFactory";
import { BEZIER_PATH_SHADER } from "./bezierPath.wgsl";

export const MITER_OFFSET = 14;
/** 1 when the instance ends in round caps, 0 for butt ends. */
export const CAP_OFFSET = MITER_OFFSET + 4;
export const BEZIER_INSTANCE_FLOATS = CAP_OFFSET + 1;
export const BEZIER_STEPS = 20;
export const UNIT_BEZIER_VERTEX_COUNT = BEZIER_STEPS * 6;

export const PREMULTIPLIED_ALPHA_BLEND: GPUBlendState = {
	color: {
		srcFactor: "one",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
	alpha: {
		srcFactor: "one",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
};

export class BezierInstanceScratch {
	private buf: Float32Array<ArrayBuffer>;
	private floats = 0;

	public constructor(
		private readonly instanceFloats = BEZIER_INSTANCE_FLOATS,
		initialInstances = 256,
	) {
		this.buf = new Float32Array(initialInstances * instanceFloats);
	}

	public get instanceCount(): number {
		return this.floats / this.instanceFloats;
	}

	/** View of the written portion (valid until the next alloc/reset). */
	public get view(): Float32Array<ArrayBuffer> {
		return this.buf.subarray(0, this.floats);
	}

	public get data(): Float32Array<ArrayBuffer> {
		return this.buf;
	}

	public reset(): void {
		this.floats = 0;
	}

	/** Reserve `instances` slots and return the base float offset to write at. */
	public alloc(instances: number): number {
		const need = this.floats + instances * this.instanceFloats;
		if (need > this.buf.length) {
			const next = new Float32Array(
				Math.ceil(Math.max(need, this.buf.length * 1.5)),
			);
			next.set(this.buf.subarray(0, this.floats));
			this.buf = next;
		}
		const offset = this.floats;
		this.floats = need;
		return offset;
	}
}

export function createStrokeBezierPipeline(
	device: GPUDevice,
	viewportBindGroupLayout: GPUBindGroupLayout,
	canvasFormat: GPUTextureFormat,
	label = "Stroke Bezier Pipeline",
): GPURenderPipeline {
	const pipelineLayout = device.createPipelineLayout({
		bindGroupLayouts: [viewportBindGroupLayout],
	});
	const { module: bezierShaderModule } = compileShaderModule(device, {
		label: `${label} Shader`,
		code: BEZIER_PATH_SHADER,
	});
	const unitVertexLayout: GPUVertexBufferLayout = {
		arrayStride: 2 * 4,
		stepMode: "vertex",
		attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }],
	};
	const instanceLayout: GPUVertexBufferLayout = {
		arrayStride: BEZIER_INSTANCE_FLOATS * 4,
		stepMode: "instance",
		attributes: [
			{ shaderLocation: 1, offset: 0, format: "float32x2" }, // p0
			{ shaderLocation: 2, offset: 8, format: "float32x2" }, // cp1
			{ shaderLocation: 3, offset: 16, format: "float32x2" }, // cp2
			{ shaderLocation: 4, offset: 24, format: "float32x2" }, // p1
			{ shaderLocation: 5, offset: 32, format: "float32x4" }, // color
			{ shaderLocation: 6, offset: 48, format: "float32" }, // halfWidth0
			{ shaderLocation: 7, offset: 52, format: "float32" }, // halfWidth1
			{ shaderLocation: 8, offset: 56, format: "float32x2" }, // miter0
			{ shaderLocation: 9, offset: 64, format: "float32x2" }, // miter1
			{ shaderLocation: 10, offset: CAP_OFFSET * 4, format: "float32" }, // cap
		],
	};
	return createGeometryPipeline({
		device,
		label,
		shaderModule: bezierShaderModule,
		vertexBufferLayouts: [unitVertexLayout, instanceLayout],
		pipelineLayout,
		topology: "triangle-list",
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
		multisampleCount: 1,
		vertexEntryPoint: "vertexMain",
		fragmentEntryPoint: "fragmentMain",
	});
}

export function createUnitBezierBuffer(
	device: GPUDevice,
	label = "Unit Bezier Vertex Buffer",
): GPUBuffer {
	const bezierVerts = new Float32Array(UNIT_BEZIER_VERTEX_COUNT * 2);
	let bIdx = 0;
	for (let i = 0; i < BEZIER_STEPS; i++) {
		const t0 = i / BEZIER_STEPS;
		const t1 = (i + 1) / BEZIER_STEPS;
		bezierVerts[bIdx++] = t0;
		bezierVerts[bIdx++] = -1;
		bezierVerts[bIdx++] = t0;
		bezierVerts[bIdx++] = 1;
		bezierVerts[bIdx++] = t1;
		bezierVerts[bIdx++] = 1;
		bezierVerts[bIdx++] = t0;
		bezierVerts[bIdx++] = -1;
		bezierVerts[bIdx++] = t1;
		bezierVerts[bIdx++] = 1;
		bezierVerts[bIdx++] = t1;
		bezierVerts[bIdx++] = -1;
	}
	const buffer = device.createBuffer({
		label,
		size: bezierVerts.byteLength,
		usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		mappedAtCreation: true,
	});
	new Float32Array(buffer.getMappedRange()).set(bezierVerts);
	buffer.unmap();
	return buffer;
}

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { BoundingBox } from "../../../schema";
import { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import {
	createBorrowedTextureRef,
	createRenderSurface,
	FULL_BLIT_UV_RECT,
} from "../00_gpu/RenderSurface";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	type BlitPipelines,
	type BlitSlotBindGroupCache,
	blitMesh,
	blitRenderSurface,
	blitTexture,
	blitWithMaskChain,
	selectBlitPipeline,
} from "./blit";

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
	g.GPUBufferUsage ??= {
		MAP_READ: 1,
		MAP_WRITE: 2,
		COPY_SRC: 4,
		COPY_DST: 8,
		INDEX: 16,
		VERTEX: 32,
		UNIFORM: 64,
		STORAGE: 128,
	};
});

describe("02_primitives/blit unit behavior", () => {
	it("should select format- and replace-matched blit pipelines", () => {
		const pipelines = createMockPipelines("bgra8unorm");

		expect(selectBlitPipeline(pipelines, "bgra8unorm", false)).toBe(
			pipelines.blit,
		);
		expect(selectBlitPipeline(pipelines, "bgra8unorm", true)).toBe(
			pipelines.blitReplace,
		);
		expect(selectBlitPipeline(pipelines, "rgba8unorm", false)).toBe(
			pipelines.blitRgba8,
		);
		expect(selectBlitPipeline(pipelines, "rgba8unorm", true)).toBe(
			pipelines.blitRgba8Replace,
		);
		expect(selectBlitPipeline(pipelines, "rgba16float", false)).toBe(
			pipelines.blitRgba16Float,
		);
		expect(selectBlitPipeline(pipelines, "rgba16float", true)).toBe(
			pipelines.blitRgba16FloatReplace,
		);
		expect(selectBlitPipeline(pipelines, "rgba32float", false)).toBe(
			pipelines.blitRgba32Float,
		);
		expect(selectBlitPipeline(pipelines, "rgba32float", true)).toBe(
			pipelines.blitRgba32Float,
		);
	});

	it("should keep linear and nearest bind groups isolated across rewind on the same slot", () => {
		const pipelines = createMockPipelines("rgba8unorm");
		const arena = new BufferArena(
			pipelines.device,
			pipelines.sharedLayouts.viewport,
		);
		const bindGroups = createSlotBindGroupCache();
		const pass = createMockPass("rgba8unorm");
		const texture = createMockTexture("source");
		const bounds: BoundingBox = {
			minX: -10,
			minY: -10,
			maxX: 10,
			maxY: 10,
			width: 20,
			height: 20,
		};

		blitTexture(
			pipelines,
			pass,
			arena,
			bindGroups,
			texture,
			bounds,
			1,
			FULL_BLIT_UV_RECT,
			"linear",
		);
		const firstBindGroupCalls = (
			pipelines.device.createBindGroup as ReturnType<typeof vi.fn>
		).mock.calls;
		expect(firstBindGroupCalls.length).toBe(1);
		expect(firstBindGroupCalls[0][0].entries[1].resource).toBe(
			pipelines.sharedLayouts.linearSampler,
		);

		// Frame 2: same slot 0 + same texture, but "nearest" must NOT reuse the cached linear bind group.
		arena.rewind();
		blitTexture(
			pipelines,
			pass,
			arena,
			bindGroups,
			texture,
			bounds,
			1,
			FULL_BLIT_UV_RECT,
			"nearest",
		);
		expect(firstBindGroupCalls.length).toBe(2);
		expect(firstBindGroupCalls[1][0].entries[1].resource).toBe(
			pipelines.sharedLayouts.nearestSampler,
		);

		// Frame 3: linear again at slot 0 hits the cached linear bind group without calling createBindGroup.
		arena.rewind();
		blitTexture(
			pipelines,
			pass,
			arena,
			bindGroups,
			texture,
			bounds,
			0.5,
			FULL_BLIT_UV_RECT,
			"linear",
		);
		expect(firstBindGroupCalls.length).toBe(2);

		arena.destroy();
	});

	it("should dispatch blitRenderSurface to blitTexture for world-aabb and blitQuad for world-quad", () => {
		const pipelines = createMockPipelines("rgba8unorm");
		const arena = new BufferArena(
			pipelines.device,
			pipelines.sharedLayouts.viewport,
		);
		const bindGroups = createSlotBindGroupCache();
		const pass = createMockPass("rgba8unorm");
		const setPipelineMock = pass.encoder.setPipeline as ReturnType<
			typeof vi.fn
		>;
		const texture = createMockTexture("surface");
		const bounds: BoundingBox = {
			minX: 0,
			minY: 0,
			maxX: 20,
			maxY: 10,
			width: 20,
			height: 10,
		};

		const aabbSurface = createRenderSurface(
			createBorrowedTextureRef(texture, "external"),
			{ kind: "world-aabb", bounds, uvRect: FULL_BLIT_UV_RECT },
			{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
		);
		blitRenderSurface(pipelines, pass, arena, bindGroups, aabbSurface, 0.8);
		expect(setPipelineMock).toHaveBeenLastCalledWith(pipelines.blit);

		const quadSurface = createRenderSurface(
			createBorrowedTextureRef(texture, "external"),
			{
				kind: "world-quad",
				bounds,
				uvRect: FULL_BLIT_UV_RECT,
				quad: [
					{ x: 0, y: 10 },
					{ x: 20, y: 10 },
					{ x: 20, y: 0 },
					{ x: 0, y: 0 },
				],
			},
			{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
		);
		blitRenderSurface(pipelines, pass, arena, bindGroups, quadSurface, 0.8);
		expect(setPipelineMock).toHaveBeenLastCalledWith(pipelines.quadBlit);

		arena.destroy();
	});

	it("should skip blitMesh draws with fewer than 3 vertices and reject >4 mask chain slots", () => {
		const pipelines = createMockPipelines("rgba8unorm");
		const arena = new BufferArena(
			pipelines.device,
			pipelines.sharedLayouts.viewport,
		);
		const bindGroups = createSlotBindGroupCache();
		const pass = createMockPass("rgba8unorm");
		const drawMock = pass.encoder.draw as ReturnType<typeof vi.fn>;
		const texture = createMockTexture("mesh");
		const bounds: BoundingBox = {
			minX: 0,
			minY: 0,
			maxX: 10,
			maxY: 10,
			width: 10,
			height: 10,
		};

		blitMesh(
			pipelines,
			pass,
			arena,
			bindGroups,
			texture,
			new Float32Array([0, 0, 0, 0, 1, 1, 1, 1]),
		);
		expect(drawMock).not.toHaveBeenCalled();

		const slot = {
			textureView: {} as GPUTextureView,
			bounds,
		};
		expect(() =>
			blitWithMaskChain(pipelines, pass, arena, bindGroups, texture, bounds, [
				slot,
				slot,
				slot,
				slot,
				slot,
			]),
		).toThrow(RangeError);

		arena.destroy();
	});
});

function createSlotBindGroupCache(): BlitSlotBindGroupCache {
	const slots1: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];
	const slots2: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		t1: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];
	const slots3: Array<{
		buffer: GPUBuffer;
		t0: GPUTexture;
		t1: GPUTexture;
		t2: GPUTexture;
		bindGroup: GPUBindGroup;
	} | null> = [];

	return {
		getOrCreate1(slotIndex, buffer, t0, create) {
			const hit = slots1[slotIndex];
			if (hit && hit.buffer === buffer && hit.t0 === t0) return hit.bindGroup;
			const bindGroup = create();
			slots1[slotIndex] = { buffer, t0, bindGroup };
			return bindGroup;
		},
		getOrCreate2(slotIndex, buffer, t0, t1, create) {
			const hit = slots2[slotIndex];
			if (hit && hit.buffer === buffer && hit.t0 === t0 && hit.t1 === t1) {
				return hit.bindGroup;
			}
			const bindGroup = create();
			slots2[slotIndex] = { buffer, t0, t1, bindGroup };
			return bindGroup;
		},
		getOrCreate3(slotIndex, buffer, t0, t1, t2, create) {
			const hit = slots3[slotIndex];
			if (
				hit &&
				hit.buffer === buffer &&
				hit.t0 === t0 &&
				hit.t1 === t1 &&
				hit.t2 === t2
			) {
				return hit.bindGroup;
			}
			const bindGroup = create();
			slots3[slotIndex] = { buffer, t0, t1, t2, bindGroup };
			return bindGroup;
		},
	};
}

function createMockTexture(label: string): GPUTexture {
	return {
		label,
		createView: vi.fn(() => ({ label: `${label}-view` }) as GPUTextureView),
	} as unknown as GPUTexture;
}

function createMockPass(targetFormat: GPUTextureFormat): RenderPass {
	return {
		encoder: {
			setPipeline: vi.fn(),
			setBindGroup: vi.fn(),
			setVertexBuffer: vi.fn(),
			draw: vi.fn(),
		} as unknown as GPURenderPassEncoder,
		viewportUniform: {
			slotIndex: 0,
			buffer: {} as GPUBuffer,
			bindGroup: { label: "vp-bg" } as unknown as GPUBindGroup,
			viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
			width: 100,
			height: 100,
		},
		transformsBindGroup: {} as GPUBindGroup,
		targetFormat,
		cullBounds: null,
		clampRegion: null,
		densityCeiling: 1,
		scissor: null,
	};
}

function createMockPipelines(canvasFormat: GPUTextureFormat): BlitPipelines {
	const device = {
		createBuffer: vi.fn(
			({ label, size }: { label: string; size: number }) =>
				({ label, size, destroy: vi.fn() }) as unknown as GPUBuffer,
		),
		createBindGroup: vi.fn(
			(desc: { label: string }) => ({ label: desc.label }) as GPUBindGroup,
		),
		queue: { writeBuffer: vi.fn() },
	} as unknown as GPUDevice;

	const sharedLayouts = {
		viewport: {} as GPUBindGroupLayout,
		linearSampler: { label: "linear" } as unknown as GPUSampler,
		nearestSampler: { label: "nearest" } as unknown as GPUSampler,
		dummyPaintTexture: createMockTexture("dummyPaint"),
		dummyMaskTexture: createMockTexture("dummyMask"),
		dummyMaskTextureView: { label: "dummyMaskView" } as GPUTextureView,
	} as unknown as SharedBindLayouts;

	const pipelineToken = (label: string) =>
		({ label }) as unknown as GPURenderPipeline;

	return {
		device,
		sharedLayouts,
		canvasFormat,
		blitLayout: {} as GPUBindGroupLayout,
		blitWithMaskLayout: {} as GPUBindGroupLayout,
		maskChainLayout: {} as GPUBindGroupLayout,
		compositeLayout: {} as GPUBindGroupLayout,
		blit: pipelineToken("blit"),
		blitRgba8: pipelineToken("blitRgba8"),
		blitRgba16Float: pipelineToken("blitRgba16Float"),
		blitReplace: pipelineToken("blitReplace"),
		blitRgba8Replace: pipelineToken("blitRgba8Replace"),
		blitRgba16FloatReplace: pipelineToken("blitRgba16FloatReplace"),
		blitRgba32Float: pipelineToken("blitRgba32Float"),
		quadBlit: pipelineToken("quadBlit"),
		meshBlit: pipelineToken("meshBlit"),
		composite: pipelineToken("composite"),
		blitWithMask: pipelineToken("blitWithMask"),
		blitWithMaskChain: pipelineToken("blitWithMaskChain"),
		blitGlassPunch: pipelineToken("blitGlassPunch"),
		blitBackdropPunch: pipelineToken("blitBackdropPunch"),
		blitBackdropCoverage: pipelineToken("blitBackdropCoverage"),
		blitBackdropWithMask: pipelineToken("blitBackdropWithMask"),
	};
}

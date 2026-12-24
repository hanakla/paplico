import { describe, expect, it, vi } from "vitest";
import { screenToWorld } from "../../../utils/geometry/space/coordinates";
import { bindRenderPass, createBoundsViewport } from "./RenderPass";

describe("bindRenderPass", () => {
	it("should bind @group(0) viewport uniform, apply optional scissor, and compute default visible world bounds", () => {
		const setBindGroup = vi.fn();
		const setScissorRect = vi.fn();
		const encoder = {
			setBindGroup,
			setScissorRect,
		} as unknown as GPURenderPassEncoder;

		const viewport = { x: 0, y: 0, zoom: 2, rotation: 0 };
		const vpBindGroup = {} as GPUBindGroup;
		const transformsBindGroup = {} as GPUBindGroup;
		const pass = bindRenderPass({
			encoder,
			viewportUniform: {
				slotIndex: 0,
				buffer: {} as GPUBuffer,
				bindGroup: vpBindGroup,
				viewport,
				width: 200,
				height: 100,
			},
			transformsBindGroup,
			targetFormat: "rgba8unorm",
			scissor: { x: 10, y: 20, width: 30, height: 40 },
		});

		expect(setBindGroup).toHaveBeenCalledWith(0, vpBindGroup);
		expect(setScissorRect).toHaveBeenCalledWith(10, 20, 30, 40);
		expect(pass.densityCeiling).toBe(2);
		expect(pass.cullBounds?.minX).toBeCloseTo(-50);
		expect(pass.cullBounds?.maxX).toBeCloseTo(50);
		expect(pass.clampRegion?.minY).toBeCloseTo(-25);
		expect(pass.clampRegion?.maxY).toBeCloseTo(25);
	});

	it("should preserve explicit null for both cullBounds and clampRegion when disabling culling/clamping", () => {
		const encoder = {
			setBindGroup: vi.fn(),
			setScissorRect: vi.fn(),
		} as unknown as GPURenderPassEncoder;

		const pass = bindRenderPass({
			encoder,
			viewportUniform: {
				slotIndex: 0,
				buffer: {} as GPUBuffer,
				bindGroup: {} as GPUBindGroup,
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				width: 100,
				height: 100,
			},
			transformsBindGroup: {} as GPUBindGroup,
			targetFormat: "rgba8unorm",
			cullBounds: null,
			clampRegion: null,
		});

		expect(pass.cullBounds).toBeNull();
		expect(pass.clampRegion).toBeNull();
	});
});

describe("createBoundsViewport", () => {
	it("should anchor texel (0, 0) at bounds top-left even when texture dimensions are padded past bounds * density", () => {
		const bounds = {
			minX: -40,
			minY: -10,
			maxX: 60,
			maxY: 30,
			width: 100,
			height: 40,
		};
		// Pool-quantized texture larger than 100*2 x 40*2 (256 x 128 at density 2)
		const vp = createBoundsViewport(bounds, 256, 128, 2);
		const topLeftWorld = screenToWorld(0, 0, vp, 256, 128);
		expect(topLeftWorld.x).toBeCloseTo(bounds.minX);
		expect(topLeftWorld.y).toBeCloseTo(bounds.maxY);
	});
});

import { describe, expect, it, vi } from "vitest";
import { bindRenderPass } from "./RenderPass";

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

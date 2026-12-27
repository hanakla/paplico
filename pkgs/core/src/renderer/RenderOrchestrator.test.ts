import { FontManager } from "../typography/fonts/FontManager";
import { RenderOrchestrator } from "./RenderOrchestrator";

type LifecycleAccess = {
	device: GPUDevice | null;
	recovery: { timer: ReturnType<typeof setTimeout> | null };
	handleDeviceLost(device: GPUDevice, info: GPUDeviceLostInfo): void;
	releaseGPUResources(): void;
};

describe("RenderOrchestrator", () => {
	describe("GPU device lifecycle", () => {
		it("should destroy the owned device exactly once", () => {
			const renderer = createRenderer();
			const device = createDevice();
			const lifecycle = accessLifecycle(renderer);
			lifecycle.device = device;

			renderer.destroy();
			renderer.destroy();

			expect(device.destroy).toHaveBeenCalledTimes(1);
			expect(lifecycle.device).toBeNull();
		});

		it("should not destroy a device after it reports device loss", () => {
			const renderer = createRenderer();
			const device = createDevice();
			const lifecycle = accessLifecycle(renderer);
			lifecycle.device = device;

			lifecycle.handleDeviceLost(device, {
				reason: "destroyed",
				message: "device was already destroyed",
			} as GPUDeviceLostInfo);
			lifecycle.releaseGPUResources();

			expect(device.destroy).not.toHaveBeenCalled();
			renderer.destroy();
		});

		it("should drop the device and schedule recovery when the browser reports an unrequested loss as destroyed", () => {
			const renderer = createRenderer();
			const device = createDevice();
			const onDeviceLost = vi.fn();
			const lifecycle = accessLifecycle(renderer);
			lifecycle.device = device;
			renderer.callbacks.onDeviceLost = onDeviceLost;

			lifecycle.handleDeviceLost(device, {
				reason: "destroyed",
				message: "",
			} as GPUDeviceLostInfo);

			expect(onDeviceLost).toHaveBeenCalledTimes(1);
			expect(lifecycle.device).toBeNull();
			expect(lifecycle.recovery.timer).not.toBeNull();
			renderer.destroy();
		});

		it("should ignore a stale loss notification from a replaced device", () => {
			const renderer = createRenderer();
			const staleDevice = createDevice();
			const activeDevice = createDevice();
			const onDeviceLost = vi.fn();
			const lifecycle = accessLifecycle(renderer);
			lifecycle.device = activeDevice;
			renderer.callbacks.onDeviceLost = onDeviceLost;

			lifecycle.handleDeviceLost(staleDevice, {
				reason: "unknown",
				message: "stale loss",
			} as GPUDeviceLostInfo);

			expect(onDeviceLost).not.toHaveBeenCalled();
			expect(lifecycle.device).toBe(activeDevice);
			expect(lifecycle.recovery.timer).toBeNull();
			renderer.destroy();
		});
	});
});

function createRenderer(): RenderOrchestrator {
	return new RenderOrchestrator(new FontManager({ loaders: [] }));
}

function createDevice(): GPUDevice & { destroy: ReturnType<typeof vi.fn> } {
	return { destroy: vi.fn() } as unknown as GPUDevice & {
		destroy: ReturnType<typeof vi.fn>;
	};
}

function accessLifecycle(renderer: RenderOrchestrator): LifecycleAccess {
	return renderer as unknown as LifecycleAccess;
}

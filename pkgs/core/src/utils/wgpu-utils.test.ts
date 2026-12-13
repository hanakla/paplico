import { awaitWithFramePump, mipLevelCountFor } from "./wgpu-utils";

describe("mipLevelCountFor", () => {
	it("should return the full mip chain length for the larger dimension", () => {
		expect(mipLevelCountFor(1, 1)).toBe(1);
		expect(mipLevelCountFor(4, 4)).toBe(3);
		expect(mipLevelCountFor(256, 64)).toBe(9);
		expect(mipLevelCountFor(100, 30)).toBe(7);
	});
});

describe("awaitWithFramePump", () => {
	let rafQueue: FrameRequestCallback[];
	let nextId: number;
	let cancelledIds: Set<number>;

	beforeEach(() => {
		rafQueue = [];
		nextId = 1;
		cancelledIds = new Set();
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			const id = nextId++;
			rafQueue.push((ts) => {
				if (!cancelledIds.has(id)) cb(ts);
			});
			return id;
		});
		vi.stubGlobal("cancelAnimationFrame", (id: number) => {
			cancelledIds.add(id);
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("should not pump a frame when the promise resolves before the next animation frame", async () => {
		const pumpFrame = vi.fn();

		const result = await awaitWithFramePump(Promise.resolve("done"), pumpFrame);

		flushAnimationFrame(rafQueue);
		expect(result).toBe("done");
		expect(pumpFrame).not.toHaveBeenCalled();
	});

	it("should pump once per animation frame while pending and stop after resolution", async () => {
		const pumpFrame = vi.fn();
		const { promise, resolve } = Promise.withResolvers<string>();

		const pending = awaitWithFramePump(promise, pumpFrame);
		flushAnimationFrame(rafQueue);
		flushAnimationFrame(rafQueue);
		expect(pumpFrame).toHaveBeenCalledTimes(2);

		resolve("mapped");
		await expect(pending).resolves.toBe("mapped");

		flushAnimationFrame(rafQueue);
		expect(pumpFrame).toHaveBeenCalledTimes(2);
	});

	it("should propagate rejection and stop pumping", async () => {
		const pumpFrame = vi.fn();
		const { promise, reject } = Promise.withResolvers<never>();

		const pending = awaitWithFramePump(promise, pumpFrame);
		flushAnimationFrame(rafQueue);
		expect(pumpFrame).toHaveBeenCalledTimes(1);

		reject(new Error("device lost"));
		await expect(pending).rejects.toThrow("device lost");

		flushAnimationFrame(rafQueue);
		expect(pumpFrame).toHaveBeenCalledTimes(1);
	});
});

function flushAnimationFrame(queue: FrameRequestCallback[]): void {
	for (const cb of queue.splice(0)) {
		cb(performance.now());
	}
}

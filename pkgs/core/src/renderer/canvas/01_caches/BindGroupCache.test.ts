import { describe, expect, it, vi } from "vitest";
import { BindGroupCache } from "./BindGroupCache";

describe("BindGroupCache", () => {
	it("should reuse 1-, 2-, and 3-texture bind groups when slot, buffer, and textures match", () => {
		const cache = new BindGroupCache();
		const buf0 = mockBuffer("u0");
		const buf1 = mockBuffer("u1");
		const buf2 = mockBuffer("u2");
		const texA = mockTexture("texA");
		const texB = mockTexture("texB");
		const texC = mockTexture("texC");

		const create1 = vi.fn(() => mockBindGroup("bg1"));
		const create2 = vi.fn(() => mockBindGroup("bg2"));
		const create3 = vi.fn(() => mockBindGroup("bg3"));

		const bg1 = cache.getOrCreate1(0, buf0, texA, create1);
		expect(cache.getOrCreate1(0, buf0, texA, create1)).toBe(bg1);
		expect(create1).toHaveBeenCalledTimes(1);

		const bg2 = cache.getOrCreate2(1, buf1, texA, texB, create2);
		expect(cache.getOrCreate2(1, buf1, texA, texB, create2)).toBe(bg2);
		expect(create2).toHaveBeenCalledTimes(1);

		const bg3 = cache.getOrCreate3(2, buf2, texA, texB, texC, create3);
		expect(cache.getOrCreate3(2, buf2, texA, texB, texC, create3)).toBe(bg3);
		expect(create3).toHaveBeenCalledTimes(1);
		expect(cache.size).toBe(3);
	});

	it("should recreate bind group when BufferArena replaces the GPUBuffer at the same slotIndex", () => {
		const cache = new BindGroupCache();
		const retiredBuf = mockBuffer("small-retired");
		const grownBuf = mockBuffer("grown-replacement");
		const texA = mockTexture("texA");
		const texB = mockTexture("texB");

		const bgBeforeGrowth = cache.getOrCreate2(0, retiredBuf, texA, texB, () =>
			mockBindGroup("bg-old"),
		);
		const bgAfterGrowth = cache.getOrCreate2(0, grownBuf, texA, texB, () =>
			mockBindGroup("bg-new"),
		);

		expect(bgAfterGrowth).not.toBe(bgBeforeGrowth);
	});

	it("should invalidate when any texture reference or arity changes at the same slotIndex", () => {
		const cache = new BindGroupCache();
		const buf = mockBuffer("u0");
		const texA = mockTexture("a");
		const texB = mockTexture("b");
		const texC = mockTexture("c");
		const texD = mockTexture("d");

		const bg1 = cache.getOrCreate1(0, buf, texA, () => mockBindGroup("arity1"));
		const bg2 = cache.getOrCreate2(0, buf, texA, texB, () =>
			mockBindGroup("arity2"),
		);
		expect(bg2).not.toBe(bg1);

		const bg3 = cache.getOrCreate3(0, buf, texA, texB, texC, () =>
			mockBindGroup("arity3-a"),
		);
		expect(bg3).not.toBe(bg2);

		const bg3Replaced = cache.getOrCreate3(0, buf, texA, texB, texD, () =>
			mockBindGroup("arity3-b"),
		);
		expect(bg3Replaced).not.toBe(bg3);
	});

	it("should drop tail slots on trim(usedSlots) and drop all slots on trim(0) or clear()", () => {
		const cache = new BindGroupCache();
		const buf = mockBuffer("u");
		const tex = mockTexture("t");

		const firstBg0 = cache.getOrCreate1(0, buf, tex, () =>
			mockBindGroup("slot0-v1"),
		);
		const firstBg2 = cache.getOrCreate1(2, buf, tex, () =>
			mockBindGroup("slot2-v1"),
		);
		expect(cache.size).toBe(3);

		cache.trim(1);
		expect(cache.size).toBe(1);
		expect(
			cache.getOrCreate1(0, buf, tex, () => mockBindGroup("slot0-v2")),
		).toBe(firstBg0);

		const secondBg2 = cache.getOrCreate1(2, buf, tex, () =>
			mockBindGroup("slot2-v2"),
		);
		expect(secondBg2).not.toBe(firstBg2);

		cache.trim(0);
		expect(cache.size).toBe(0);

		cache.getOrCreate1(0, buf, tex, () => mockBindGroup("slot0-v3"));
		expect(cache.size).toBe(1);
		cache.clear();
		expect(cache.size).toBe(0);
	});
});

// Helpers

function mockBuffer(label: string): GPUBuffer {
	return { label } as unknown as GPUBuffer;
}

function mockTexture(label: string): GPUTexture {
	return { label } as unknown as GPUTexture;
}

function mockBindGroup(label: string): GPUBindGroup {
	return { label } as unknown as GPUBindGroup;
}

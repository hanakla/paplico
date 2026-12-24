import {
	filteredElementBudgetBytes,
	splitGpuCacheBudget,
	texturePoolBudgetBytes,
} from "./gpuCacheBudget";

const MiB = 1024 * 1024;

describe("filteredElementBudgetBytes", () => {
	it("should give the filtered bakes the room the other caches leave", () => {
		expect(filteredElementBudgetBytes(1000, 300)).toBe(700);
	});

	it("should keep the filtered bakes' own share when the others fill the budget", () => {
		expect(filteredElementBudgetBytes(1000, 1000)).toBe(
			splitGpuCacheBudget(1000).filteredElements,
		);
	});
});

describe("texturePoolBudgetBytes", () => {
	it("should keep the floor for a small canvas", () => {
		expect(texturePoolBudgetBytes(100, 100, 300 * MiB)).toBe(300 * MiB);
	});

	it("should rise with a large canvas up to the ceiling", () => {
		expect(texturePoolBudgetBytes(4096, 4096, 300 * MiB)).toBe(1024 * MiB);
	});

	it("should keep a floor above the ceiling", () => {
		expect(texturePoolBudgetBytes(4096, 4096, 2048 * MiB)).toBe(2048 * MiB);
	});
});

import { describe, expect, it, vi } from "vitest";
import { FingerprintMemo } from "./FingerprintMemo";

describe("FingerprintMemo", () => {
	it("should return cached value only when fingerprint matches", () => {
		const memo = new FingerprintMemo<number[]>();
		const value = [1, 2, 3];
		memo.set("el1::group-content:raw", "fp-v1", value);

		expect(memo.size).toBe(1);
		expect(memo.get("el1::group-content:raw", "fp-v1")).toBe(value);
		expect(memo.get("el1::group-content:raw", "fp-v2")).toBeUndefined();
		expect(memo.get("missing", "fp-v1")).toBeUndefined();
	});

	it("should compute once on hit and recompute when fingerprint changes", () => {
		const memo = new FingerprintMemo<string>();
		const compute = vi
			.fn<() => string>()
			.mockReturnValueOnce("first")
			.mockReturnValueOnce("second");

		expect(memo.getOrCompute("blend1::blend", "fp-1", compute)).toBe("first");
		expect(memo.getOrCompute("blend1::blend", "fp-1", compute)).toBe("first");
		expect(compute).toHaveBeenCalledTimes(1);

		expect(memo.getOrCompute("blend1::blend", "fp-2", compute)).toBe("second");
		expect(compute).toHaveBeenCalledTimes(2);
	});

	it("should drop the entry used longest ago past its limit", () => {
		const memo = new FingerprintMemo<string>(2);
		memo.set("a", "1", "a");
		memo.set("b", "1", "b");
		memo.getOrCompute("a", "1", () => "computed again");
		memo.set("c", "1", "c");

		expect([...memo.keys()]).toEqual(["a", "c"]);
	});

	it("should delete single and multiple entries and clear all entries", () => {
		const memo = new FingerprintMemo<number>();
		memo.set("a::memo", "1", 10);
		memo.set("b::memo", "1", 20);
		memo.set("c::memo", "1", 30);

		expect([...memo.keys()]).toEqual(["a::memo", "b::memo", "c::memo"]);
		expect(memo.delete("a::memo")).toBe(true);
		expect(memo.delete("a::memo")).toBe(false);

		memo.deleteMany(["b::memo", "nonexistent"]);
		expect(memo.size).toBe(1);

		memo.clear();
		expect(memo.size).toBe(0);
	});

	it("should prune entries whose parsed owner ID is absent across Record, Set, and Map", () => {
		const memo = new FingerprintMemo<string>();
		memo.set("live1::group-content:raw", "fp", "g1");
		memo.set("live1::group-content:filtered", "fp", "g1f");
		memo.set("gone1::group-union", "fp", "gu");
		memo.set("toString::mesh-warp", "fp", "proto-collision");

		// Object.hasOwn rejects prototype properties like "toString"
		const prunedFromRecord = memo.pruneByOwner({ live1: {} });
		expect(prunedFromRecord).toBe(2);
		expect(memo.size).toBe(2);
		expect(memo.get("live1::group-content:raw", "fp")).toBe("g1");
		expect(memo.get("live1::group-content:filtered", "fp")).toBe("g1f");

		memo.set("live2:legacy-variant", "fp", "legacy");
		expect(memo.pruneByOwner(new Set(["live2"]))).toBe(2);
		expect(memo.size).toBe(1);

		expect(memo.pruneByOwner(new Map<string, unknown>())).toBe(1);
		expect(memo.size).toBe(0);
	});
});

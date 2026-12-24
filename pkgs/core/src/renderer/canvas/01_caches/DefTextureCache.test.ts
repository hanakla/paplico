import { describe, expect, it, vi } from "vitest";
import type { AnyArtObject, DefEntry } from "../../../schema";
import { buildDefTextureUid } from "./cacheKeys";
import {
	composeDefContentRevision,
	DefTextureCache,
	resolveDefTargetSize,
} from "./DefTextureCache";

describe("DefTextureCache", () => {
	it("should expose staged entries to active-encoder lookups while keeping committed entries isolated until commitStaged", () => {
		const cache = new DefTextureCache({ scope: "doc-1" });
		const texV1 = createMockTexture("v1", 64, 64);

		cache.stage({
			defId: "pat-1",
			revision: 1,
			targetWidth: 64,
			targetHeight: 64,
			texture: texV1.gpu,
			tileWorldSize: { width: 32, height: 32 },
		});

		// Visible to active encoder via get(), invisible to committed-only readers
		expect(cache.get("pat-1", 1)?.texture).toBe(texV1.gpu);
		expect(cache.getCommitted("pat-1")).toBeUndefined();
		expect(cache.residentBytes).toBe(64 * 64 * 4);

		cache.commitStaged();
		expect(cache.getCommitted("pat-1", "1")?.texture).toBe(texV1.gpu);
		expect(texV1.destroyed).toBe(false);

		// Stage an overwrite for revision 2; texV1 must NOT be destroyed before commit
		const texV2 = createMockTexture("v2", 64, 64);
		cache.stage({
			defId: "pat-1",
			revision: 2,
			targetWidth: 64,
			targetHeight: 64,
			texture: texV2.gpu,
			tileWorldSize: { width: 32, height: 32 },
		});
		expect(texV1.destroyed).toBe(false);
		expect(cache.get("pat-1")?.revision).toBe("2");
		expect(cache.getCommitted("pat-1")?.revision).toBe("1");

		cache.commitStaged();
		expect(texV1.destroyed).toBe(true);
		expect(texV2.destroyed).toBe(false);
		expect(cache.get("pat-1")?.texture).toBe(texV2.gpu);
		expect(cache.residentBytes).toBe(64 * 64 * 4);
	});

	it("should preserve committed entries when abortStaged rolls back unsubmitted writes", () => {
		const cache = new DefTextureCache({ scope: "doc-1" });
		const committedTex = createMockTexture("committed", 64, 64);
		cache.stage({
			defId: "pat-1",
			revision: 1,
			targetWidth: 64,
			targetHeight: 64,
			texture: committedTex.gpu,
			tileWorldSize: { width: 16, height: 16 },
		});
		cache.commitStaged();

		const abortedImmediate = createMockTexture("aborted-immediate", 64, 64);
		cache.stage({
			defId: "pat-1",
			revision: 2,
			targetWidth: 64,
			targetHeight: 64,
			texture: abortedImmediate.gpu,
			tileWorldSize: { width: 16, height: 16 },
		});
		cache.patternSizes.set("pat-1", { width: 512, height: 512 });
		cache.abortStaged(false);

		expect(cache.getPattern("pat-1")?.texture).toBe(committedTex.gpu);
		expect(abortedImmediate.destroyed).toBe(true);
		expect(committedTex.destroyed).toBe(false);
		expect(cache.get("pat-1")?.texture).toBe(committedTex.gpu);
		expect(cache.get("pat-1")?.revision).toBe("1");

		const abortedDeferred = createMockTexture("aborted-deferred", 64, 64);
		cache.stage({
			defId: "pat-1",
			revision: 3,
			targetWidth: 64,
			targetHeight: 64,
			texture: abortedDeferred.gpu,
			tileWorldSize: { width: 16, height: 16 },
		});
		cache.abortStaged(true);
		expect(abortedDeferred.destroyed).toBe(false);
		cache.flushDeferredDestroys();
		expect(abortedDeferred.destroyed).toBe(true);
		expect(committedTex.destroyed).toBe(false);
	});

	it("should evict least-recently-used committed entries past maxEntries and support invalidate/clear", () => {
		const cache = new DefTextureCache({ scope: "doc-1", maxEntries: 2 });
		const texA = createMockTexture("a", 32, 32);
		const texB = createMockTexture("b", 32, 32);
		const texC = createMockTexture("c", 32, 32);

		cache.stage({
			defId: "def-a",
			revision: 1,
			targetWidth: 32,
			targetHeight: 32,
			texture: texA.gpu,
			tileWorldSize: { width: 10, height: 10 },
		});
		cache.stage({
			defId: "def-b",
			revision: 1,
			targetWidth: 32,
			targetHeight: 32,
			texture: texB.gpu,
			tileWorldSize: { width: 10, height: 10 },
		});
		cache.commitStaged();

		// Touch def-a so def-b becomes oldest
		expect(cache.get("def-a")?.texture).toBe(texA.gpu);

		cache.stage({
			defId: "def-c",
			revision: 1,
			targetWidth: 32,
			targetHeight: 32,
			texture: texC.gpu,
			tileWorldSize: { width: 10, height: 10 },
		});
		cache.commitStaged();

		expect(texB.destroyed).toBe(true);
		expect(cache.get("def-b")).toBeUndefined();
		expect(cache.get("def-a")?.texture).toBe(texA.gpu);
		expect(cache.get("def-c")?.texture).toBe(texC.gpu);

		cache.invalidate("def-a", true);
		expect(cache.get("def-a")).toBeUndefined();
		expect(texA.destroyed).toBe(false);
		cache.flushDeferredDestroys();
		expect(texA.destroyed).toBe(true);

		cache.destroy();
		expect(texC.destroyed).toBe(true);
		expect(cache.residentBytes).toBe(0);
	});

	it("should band target resolutions and fold image load states into def revisions", () => {
		expect(buildDefTextureUid("doc-1", "def-1", 4, 128, 64)).toBe(
			"def:doc-1:def-1:4:128x64",
		);

		expect(
			resolveDefTargetSize({
				kind: "scatter",
				worldSize: { width: 100, height: 50 },
				zoom: 1,
			}),
		).toEqual({ width: 256, height: 128 });

		expect(
			resolveDefTargetSize({
				kind: "pattern",
				tileWorldSize: { width: 40, height: 80 },
				targetScale: 2,
			}),
		).toEqual({ width: 128, height: 256 });

		const defEntry = {
			id: "def-1",
			rootElementIds: ["g1"],
		} as unknown as DefEntry;
		const objects: Record<string, AnyArtObject> = {
			g1: {
				id: "g1",
				type: "group",
				childIds: ["img1"],
			} as unknown as AnyArtObject,
			img1: {
				id: "img1",
				type: "image",
				resourceUid: "res-1",
			} as unknown as AnyArtObject,
		};

		const revPreview = composeDefContentRevision(
			5,
			defEntry,
			objects,
			new Map([["res-1", "preview"]]),
		);
		const revWhole = composeDefContentRevision(
			5,
			defEntry,
			objects,
			new Map([["res-1", "whole"]]),
		);
		expect(revPreview).toBe("5|img1=preview");
		expect(revWhole).toBe("5|img1=whole");
	});
});

// Helpers

interface MockTextureHandle {
	readonly gpu: GPUTexture;
	destroyed: boolean;
}

function createMockTexture(
	label: string,
	width: number,
	height: number,
	format: GPUTextureFormat = "rgba8unorm",
): MockTextureHandle {
	const handle: MockTextureHandle = {
		destroyed: false,
		gpu: {
			label,
			width,
			height,
			format,
			destroy: vi.fn(() => {
				handle.destroyed = true;
			}),
		} as unknown as GPUTexture,
	};
	return handle;
}

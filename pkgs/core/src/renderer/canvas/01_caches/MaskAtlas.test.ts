import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { buildClipMaskKey, buildObjectMaskKey } from "./cacheKeys";
import { MaskAtlas } from "./MaskAtlas";

const KEY = buildClipMaskKey("clip");
const BOUNDS = { minX: 0, minY: 0, maxX: 64, maxY: 64, width: 64, height: 64 };

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUBufferUsage ??= { COPY_DST: 8, STORAGE: 128 };
	g.GPUTextureUsage ??= { COPY_DST: 2, TEXTURE_BINDING: 4 };
});

describe("MaskAtlas", () => {
	it("should allocate no GPU resource until a mask is staged", () => {
		const { atlas, device } = createAtlas();

		expect(device.createTexture).not.toHaveBeenCalled();
		expect(device.createBuffer).not.toHaveBeenCalled();
		expect(atlas.residentGpuBytes).toBe(0);
	});

	it("should share one texture between masks up to 256 px and give larger ones their own", () => {
		const { atlas } = createAtlas();

		const small = stageMask(atlas, { maskKey: "a::clip" });
		const largest = stageMask(atlas, {
			maskKey: "b::clip",
			width: 256,
			height: 256,
		});
		const oversized = stageMask(atlas, { maskKey: "c::clip", width: 257 });

		expect(largest.texture).toBe(small.texture);
		expect(largest.info.layerIndex).not.toBe(small.info.layerIndex);
		expect(oversized.texture).not.toBe(small.texture);
		expect(oversized.atlasRect).toBeNull();
		expect(oversized.info.atlasRect).toBeUndefined();
	});

	it("should fall back to a standalone texture when the atlas is full", () => {
		const { atlas } = createAtlas(256);

		const first = stageMask(atlas, {
			maskKey: "a::clip",
			width: 256,
			height: 256,
		});
		const second = stageMask(atlas, { maskKey: "b::clip" });

		expect(first.atlasRect).not.toBeNull();
		expect(second.atlasRect).toBeNull();
	});

	describe("staging a replacement", () => {
		it("should use other texels and another rect row than the committed entry", () => {
			const { atlas } = createAtlas();
			const committed = stageMask(atlas);
			atlas.commitStaged();
			atlas.flushDeferredDestroys();

			const replacement = stageMask(atlas, { fingerprint: "v2" });

			expect(replacement.atlasRect).not.toEqual(committed.atlasRect);
			expect(replacement.info.layerIndex).not.toBe(committed.info.layerIndex);
			expect(atlas.get(KEY)).toBe(replacement);
		});

		it("should return to the committed entry after an abort", () => {
			const { atlas } = createAtlas();
			const committed = stageMask(atlas);
			atlas.commitStaged();
			stageMask(atlas, { fingerprint: "v2" });

			atlas.abortStaged();
			atlas.flushDeferredDestroys();

			expect(atlas.get(KEY)).toBe(committed);
			expect(atlas.findReusable(KEY, "v1")).toBe(committed);
			expect(atlas.findReusable(KEY, "v2")).toBeUndefined();
		});

		it("should reuse the replaced texels only after the deferred destroys are flushed", () => {
			const { atlas } = createAtlas();
			const committed = stageMask(atlas);
			atlas.commitStaged();
			stageMask(atlas, { fingerprint: "v2" });
			atlas.commitStaged();

			const beforeFlush = stageMask(atlas, { maskKey: "other::clip" });
			atlas.flushDeferredDestroys();
			const afterFlush = stageMask(atlas, { maskKey: "another::clip" });

			expect(beforeFlush.info.layerIndex).not.toBe(committed.info.layerIndex);
			expect(afterFlush.info.layerIndex).toBe(committed.info.layerIndex);
		});

		it("should destroy a replaced standalone texture on flush and not before", () => {
			const { atlas } = createAtlas();
			const committed = stageMask(atlas, { width: 300 });
			atlas.commitStaged();
			stageMask(atlas, { fingerprint: "v2", width: 300 });
			atlas.commitStaged();
			expect(committed.texture.destroy).not.toHaveBeenCalled();

			atlas.flushDeferredDestroys();

			expect(committed.texture.destroy).toHaveBeenCalledOnce();
		});
	});

	it("should keep an aborted standalone texture until flush when the destroy is deferred", () => {
		const { atlas } = createAtlas();
		const staged = stageMask(atlas, { width: 300 });

		atlas.abortStaged(true);
		expect(atlas.get(KEY)).toBeUndefined();
		expect(staged.texture.destroy).not.toHaveBeenCalled();

		atlas.flushDeferredDestroys();
		expect(staged.texture.destroy).toHaveBeenCalledOnce();
	});

	it("should give a mask that is drawn again with the same plan a new fingerprint", () => {
		const { atlas } = createAtlas();
		const before = stageMask(atlas);
		atlas.commitStaged();

		atlas.invalidate(new Set(["clip"]));
		const after = stageMask(atlas);

		expect(after.fingerprint).not.toBe(before.fingerprint);
	});

	it("should drop only the masks that depend on a changed element", () => {
		const { atlas } = createAtlas();
		stageMask(atlas);
		const kept = stageMask(atlas, {
			maskKey: "other::clip",
			dependencyIds: new Set(["other"]),
		});
		atlas.commitStaged();

		atlas.invalidate(new Set(["clip"]));

		expect(atlas.get(KEY)).toBeUndefined();
		expect(atlas.get("other::clip")).toBe(kept);
	});

	it("should drop the masks whose owner was deleted", () => {
		const { atlas } = createAtlas();
		const objectMaskKey = buildObjectMaskKey("owner");
		stageMask(atlas);
		stageMask(atlas, { maskKey: objectMaskKey });
		atlas.commitStaged();

		atlas.pruneOwners({ owner: {} });

		expect(atlas.get(KEY)).toBeUndefined();
		expect(atlas.get(objectMaskKey)).toBeDefined();
	});

	it("should drop the masks that are no longer requested", () => {
		const { atlas } = createAtlas();
		stageMask(atlas);
		stageMask(atlas, { maskKey: "other::clip" });
		atlas.commitStaged();

		atlas.releaseStaleEntries(new Set([KEY]));

		expect(atlas.get(KEY)).toBeDefined();
		expect(atlas.get("other::clip")).toBeUndefined();
	});

	it("should keep the shared atlas on clear and free it on destroy", () => {
		const { atlas } = createAtlas();
		const { texture } = stageMask(atlas);
		atlas.commitStaged();

		atlas.clear();
		atlas.flushDeferredDestroys();
		expect(atlas.get(KEY)).toBeUndefined();
		expect(texture.destroy).not.toHaveBeenCalled();

		atlas.destroy();
		expect(texture.destroy).toHaveBeenCalledOnce();
		expect(atlas.residentGpuBytes).toBe(0);
	});
});

function stageMask(
	atlas: MaskAtlas,
	overrides: Partial<Parameters<MaskAtlas["stage"]>[0]> = {},
) {
	return atlas.stage({
		maskKey: KEY,
		fingerprint: "v1",
		bounds: BOUNDS,
		width: 64,
		height: 64,
		dependencyIds: new Set(["clip"]),
		...overrides,
	});
}

function createAtlas(maxTextureDimension2D = 8_192) {
	const device = {
		limits: { maxTextureDimension2D },
		createTexture: vi.fn(() => ({
			createView: vi.fn(() => ({})),
			destroy: vi.fn(),
		})),
		createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
		createBindGroup: vi.fn(() => ({})),
		queue: { writeBuffer: vi.fn() },
	};
	const atlas = new MaskAtlas(
		device as unknown as GPUDevice,
		{ mask: {}, linearSampler: {} } as unknown as SharedBindLayouts,
		"rgba8unorm",
	);
	return { atlas, device };
}

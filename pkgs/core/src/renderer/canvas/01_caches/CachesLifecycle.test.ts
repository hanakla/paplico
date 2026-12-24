import { beforeAll, describe, expect, it, type Mock, vi } from "vitest";
import type { AnyArtObject } from "../../../schema";
import { brandWorldBBox } from "../../../utils/geometry/primitives/box";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import type { AppearanceCacheEntry } from "./AppearanceCache";
import { CanvasTargetCaches } from "./CanvasTargetCaches";
import { createDocumentCacheRegistry, DocumentCaches } from "./DocumentCaches";
import type { FilteredElementCacheEntry } from "./FilteredElementCache";
import { keepMixStrokeResult } from "./mixStrokeResults";
import type { FillOutline } from "./OutlineCache";
import type { StampBuffer } from "./StampCache";
import type { StripCache } from "./StripCache";
import { ResidentStrips } from "./StripPagePool";

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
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

describe("DocumentCaches and CanvasTargetCaches lifecycle", () => {
	describe("DocumentCaches slot table and pruning", () => {
		it("should reserve slot 0 for identity, keep surviving element slots immutable without compaction, and recycle freed slots", () => {
			const { device } = createMockDevice();
			const docCaches = new DocumentCaches(device, "doc-1");

			expect(docCaches.maxAssignedSlot).toBe(0);
			expect(docCaches.getElementSlot("unknown")).toBe(0);

			const slotA = docCaches.getOrAssignElementSlot("a");
			const slotB = docCaches.getOrAssignElementSlot("b");
			const slotC = docCaches.getOrAssignElementSlot("c");
			expect([slotA, slotB, slotC]).toEqual([1, 2, 3]);
			expect(docCaches.maxAssignedSlot).toBe(3);

			docCaches.releaseDeletedElementSlots(["a", "b"]);
			expect(docCaches.getElementSlot("c")).toBe(3);
			expect(docCaches.maxAssignedSlot).toBe(3);

			const slotD = docCaches.getOrAssignElementSlot("d");
			expect([1, 2]).toContain(slotD);
			expect(docCaches.getElementSlot("c")).toBe(3);
			docCaches.destroy();
		});

		it("should prune stale owners only when elements were deleted", () => {
			const { device } = createMockDevice();
			const docCaches = new DocumentCaches(device, "doc-1");

			docCaches.getOrAssignElementSlot("live");
			docCaches.getOrAssignElementSlot("gone");
			docCaches.groupPathMemo.set("live::group-content:raw", "fp", []);
			docCaches.groupPathMemo.set("gone::group-content:raw", "fp", []);
			docCaches.outline.set("live:prefilter", "fill", makeOutlineEntry());
			docCaches.outline.set("gone:prefilter", "fill", makeOutlineEntry());
			docCaches.stamp.set("live:scatter:1.0:abc", makeStampBuffer());
			docCaches.stamp.set("blend1::s0_1:scatter:1.0:abc", makeStampBuffer());
			docCaches.stamp.set("gone:scatter:1.0:abc", makeStampBuffer());

			const liveAppearance = makeAppearanceEntry();
			const goneAppearance = makeAppearanceEntry();
			docCaches.appearance.set("live", "extrude", liveAppearance);
			docCaches.appearance.set("gone", "extrude", goneAppearance);
			expect(docCaches.residentGpuBytes).toBe(200);

			const defTexGone = createMockTexture("def-gone", 32, 32);
			docCaches.defs.stage({
				defId: "def-gone",
				revision: 1,
				targetWidth: 32,
				targetHeight: 32,
				texture: defTexGone.gpu,
				tileWorldSize: { width: 10, height: 10 },
			});
			docCaches.commitStaged();

			const docState = {
				objects: {
					live: { id: "live", type: "path" } as unknown as AnyArtObject,
					blend1: { id: "blend1", type: "blend" } as unknown as AnyArtObject,
				},
				defs: {},
			};

			// An edit without deletions skips the O(N) prune scan
			docCaches.applyDocumentChanges(docState, {
				upserted: new Set(["live"]),
				deleted: new Set(),
			});
			expect(docCaches.stamp.get("gone:scatter:1.0:abc")).toBeDefined();

			// Deletion delta triggers pruning via parseKeyOwnerId
			docCaches.applyDocumentChanges(docState, {
				upserted: new Set(),
				deleted: new Set(["gone"]),
			});
			expect(docCaches.getElementSlot("gone")).toBe(0);
			expect(docCaches.getElementSlot("live")).toBe(1);
			expect(
				docCaches.groupPathMemo.get("gone::group-content:raw", "fp"),
			).toBeUndefined();
			expect(
				docCaches.groupPathMemo.get("live::group-content:raw", "fp"),
			).toBeDefined();
			expect(docCaches.outline.get("gone:prefilter", "fill")).toBeUndefined();
			expect(docCaches.outline.get("live:prefilter", "fill")).toBeDefined();
			expect(docCaches.stamp.get("gone:scatter:1.0:abc")).toBeUndefined();
			expect(docCaches.stamp.get("live:scatter:1.0:abc")).toBeDefined();
			expect(docCaches.stamp.get("blend1::s0_1:scatter:1.0:abc")).toBeDefined();

			// Deferred GPU destroys run on flushDeferredDestroys()
			expect(goneAppearance.destroy).not.toHaveBeenCalled();
			expect(defTexGone.destroyed).toBe(false);
			docCaches.flushDeferredDestroys();
			expect(goneAppearance.destroy).toHaveBeenCalledTimes(1);
			expect(liveAppearance.destroy).not.toHaveBeenCalled();
			expect(defTexGone.destroyed).toBe(true);

			docCaches.destroy();
		});

		it("should maintain a 4-document LRU registry and flush deferred destroys across inactive documents", () => {
			const { device } = createMockDevice();
			const registry = createDocumentCacheRegistry(device);

			const docA = registry.acquire("doc-a");
			const evictedEntry = makeAppearanceEntry();
			const overwrittenEntry = makeAppearanceEntry();
			docA.appearance.set("el1", "app", overwrittenEntry);
			docA.appearance.set("el1", "app", evictedEntry);

			const docB = registry.acquire("doc-b");
			registry.acquire("doc-c");
			registry.acquire("doc-d");
			expect(registry.size).toBe(4);

			// Overwritten entry in deactivated doc-a must still flush
			registry.flushDeferredDestroys();
			expect(overwrittenEntry.destroy).toHaveBeenCalledTimes(1);

			// Touch doc-a so doc-b becomes the oldest LRU entry
			expect(registry.acquire("doc-a")).toBe(docA);
			const docBEntry = makeAppearanceEntry();
			docB.appearance.set("el2", "app", docBEntry);

			registry.acquire("doc-e");
			expect(registry.size).toBe(4);
			expect(registry.peek("doc-b")).toBeUndefined();
			expect(docBEntry.destroy).toHaveBeenCalledTimes(1);
			expect(registry.peek("doc-a")).toBe(docA);

			registry.destroyAll();
			expect(registry.size).toBe(0);
			expect(evictedEntry.destroy).toHaveBeenCalledTimes(1);
		});
	});

	describe("CanvasTargetCaches", () => {
		it("should reuse and zero-fill drawModeScratch on demand without shrinking", () => {
			const { device } = createMockDevice();
			const targetCaches = new CanvasTargetCaches({
				device,
				sharedLayouts: {} as SharedBindLayouts,
				canvasFormat: "rgba8unorm",
			});

			const first = targetCaches.acquireDrawModeBuffer(8);
			expect(first.length).toBe(8);
			first[3] = 2;

			const second = targetCaches.acquireDrawModeBuffer(8);
			expect(second).toBe(first);
			expect(second[3]).toBe(0);

			const smaller = targetCaches.acquireDrawModeBuffer(4);
			expect(smaller).toBe(first);
			expect(smaller.length).toBeGreaterThanOrEqual(4);

			const grown = targetCaches.acquireDrawModeBuffer(12);
			expect(grown.length).toBeGreaterThanOrEqual(12);
			expect(grown.every((v) => v === 0)).toBe(true);

			targetCaches.destroy();
		});

		it("should drop the pictures of mixing strokes when a def changes", () => {
			const { device } = createMockDevice();
			const targetCaches = new CanvasTargetCaches({
				device,
				sharedLayouts: {} as SharedBindLayouts,
				canvasFormat: "rgba8unorm",
				initialDocumentId: "doc",
			});
			const document = {
				id: "doc",
				objects: { line: { id: "line", type: "path" } as AnyArtObject },
			};
			const apply = (defRevision: number) =>
				targetCaches.applyDocumentChanges(
					document,
					new Map(Object.entries(document.objects)),
					{ upserted: new Set(), deleted: new Set() },
					{ defRevision },
				);
			apply(1);
			keepMixStrokeResult(targetCaches.mixStrokes, "line", {
				key: "key",
				stableKey: "stable",
				texture: createMockTexture("mixed", 8, 8).gpu,
				bounds: { minX: 0, minY: 0, maxX: 8, maxY: 8, width: 8, height: 8 },
				uvRect: { minU: 0, minV: 0, maxU: 1, maxV: 1 },
				opacity: 1,
				bytes: 256,
			});
			targetCaches.commitStaged();

			apply(1);
			expect(targetCaches.mixStrokes.entries.size).toBe(1);
			apply(2);
			expect(targetCaches.mixStrokes.entries.size).toBe(0);

			targetCaches.destroy();
		});

		it("should stage/commit/abort filtered elements and defer GPU destruction when bindDocument switches documents", () => {
			const { device } = createMockDevice();
			const targetCaches = new CanvasTargetCaches({
				device,
				sharedLayouts: {} as SharedBindLayouts,
				canvasFormat: "rgba8unorm",
				initialDocumentId: "doc-a",
			});

			const committedTex = createMockTexture("filtered-committed", 64, 64);
			targetCaches.stageFilteredElement(
				"el1",
				makeFilteredEntry(committedTex.gpu, 4_096, ["el1"]),
			);
			expect(targetCaches.getFilteredElement("el1")?.texture).toBe(
				committedTex.gpu,
			);
			expect(targetCaches.filteredElement.get("el1")).toBeUndefined();
			expect(targetCaches.residentGpuBytes).toBe(4_096);

			targetCaches.commitStaged();
			expect(targetCaches.filteredElement.get("el1")?.texture).toBe(
				committedTex.gpu,
			);

			// Aborting an unsubmitted overwrite keeps committedTex untouched
			const abortedTex = createMockTexture("filtered-aborted", 64, 64);
			targetCaches.stageFilteredElement(
				"el1",
				makeFilteredEntry(abortedTex.gpu, 4_096, ["el1"]),
			);
			targetCaches.abortStaged(false);
			expect(abortedTex.destroyed).toBe(true);
			expect(committedTex.destroyed).toBe(false);
			expect(targetCaches.getFilteredElement("el1")?.texture).toBe(
				committedTex.gpu,
			);

			// Populate strip & gradient caches on doc-a
			const stripEntry = makeStripEntry();
			targetCaches.strip.set("el1::strip:fill:normal:0", "normal", stripEntry);
			const gradUniform = createMockBuffer("grad-u", 128);
			const gradStops = createMockBuffer("grad-s", 256);
			targetCaches.gradient.set("el1::gradient:fill", {
				uniformBuffer: gradUniform.gpu,
				stopsBuffer: gradStops.gpu,
				bindGroup: {} as GPUBindGroup,
				fingerprint: 7,
			});
			expect(targetCaches.residentGpuBytes).toBe(4_096 + 128 + 256);

			expect(targetCaches.bindDocument("doc-a")).toBe(false);
			expect(targetCaches.bindDocument("doc-b")).toBe(true);
			expect(targetCaches.boundDocumentId).toBe("doc-b");
			expect(targetCaches.getFilteredElement("el1")).toBeUndefined();
			expect(targetCaches.gradient.get("el1::gradient:fill")).toBeUndefined();
			expect(
				targetCaches.strip.find(
					"el1::strip:fill:normal:0",
					"normal",
					stripEntry.key,
					stripEntry.coverage,
				),
			).toBeUndefined();

			expect(committedTex.destroyed).toBe(false);
			expect(gradUniform.destroyed).toBe(false);
			expect(gradStops.destroyed).toBe(false);

			targetCaches.flushDeferredDestroys();
			expect(committedTex.destroyed).toBe(true);
			expect(gradUniform.destroyed).toBe(true);
			expect(gradStops.destroyed).toBe(true);

			targetCaches.destroy();
		});

		it("should evict dependent filtered bakes on changedElements and prune deleted target entries", () => {
			const { device } = createMockDevice();
			const targetCaches = new CanvasTargetCaches({
				device,
				sharedLayouts: {} as SharedBindLayouts,
				canvasFormat: "rgba8unorm",
				initialDocumentId: "doc-1",
			});

			const groupTex = createMockTexture("group-bake", 32, 32);
			targetCaches.stageFilteredElement(
				"g1",
				makeFilteredEntry(groupTex.gpu, 1_024, ["g1", "child-1"]),
			);
			targetCaches.commitStaged();

			const elements = new Map<string, AnyArtObject>([
				[
					"g1",
					{
						id: "g1",
						type: "group",
						childIds: ["child-1"],
					} as unknown as AnyArtObject,
				],
				["child-1", { id: "child-1", type: "path" } as unknown as AnyArtObject],
			]);

			targetCaches.applyDocumentChanges(
				{
					id: "doc-1",
					objects: Object.fromEntries(elements),
				},
				elements,
				{ upserted: new Set(["child-1"]), deleted: new Set() },
			);

			expect(targetCaches.getFilteredElement("g1")).toBeUndefined();
			expect(groupTex.destroyed).toBe(false);
			targetCaches.flushDeferredDestroys();
			expect(groupTex.destroyed).toBe(true);

			targetCaches.destroy();
		});

		it.each([
			["the changes were not tracked", undefined, 1],
			[
				"a def changed",
				{ upserted: new Set<string>(), deleted: new Set<string>() },
				2,
			],
		])("should drop every filtered bake when %s", (_, changes, defRevision) => {
			const { device } = createMockDevice();
			const targetCaches = new CanvasTargetCaches({
				device,
				sharedLayouts: {} as SharedBindLayouts,
				canvasFormat: "rgba8unorm",
				initialDocumentId: "doc-1",
			});
			const element = { id: "el1", type: "path" } as unknown as AnyArtObject;
			const document = { id: "doc-1", objects: { el1: element } };
			const elements = new Map([["el1", element]]);
			targetCaches.applyDocumentChanges(document, elements, undefined, {
				defRevision: 1,
			});
			const texture = createMockTexture("bake", 32, 32);
			targetCaches.stageFilteredElement(
				"el1",
				makeFilteredEntry(texture.gpu, 1_024, ["el1"]),
			);
			targetCaches.commitStaged();

			targetCaches.applyDocumentChanges(document, elements, changes, {
				defRevision,
			});

			expect(targetCaches.getFilteredElement("el1")).toBeUndefined();
			targetCaches.flushDeferredDestroys();
			expect(texture.destroyed).toBe(true);
			targetCaches.destroy();
		});
	});
});

// Helpers

function createMockDevice() {
	const device = {
		limits: {
			maxStorageBufferBindingSize: 128 * 1024 * 1024,
		},
		createBuffer: vi.fn(({ label, size }: { label: string; size: number }) => {
			const buf = createMockBuffer(label, size);
			return buf.gpu;
		}),
		createBindGroup: vi.fn(() => ({}) as unknown as GPUBindGroup),
		queue: {
			writeBuffer: vi.fn(),
		},
	} as unknown as GPUDevice;
	return { device };
}

function createMockBuffer(label: string, size: number) {
	const handle = {
		destroyed: false,
		gpu: {
			label,
			size,
			destroy: vi.fn(() => {
				handle.destroyed = true;
			}),
		} as unknown as GPUBuffer,
	};
	return handle;
}

function createMockTexture(label: string, width: number, height: number) {
	const handle = {
		destroyed: false,
		gpu: {
			label,
			width,
			height,
			format: "rgba8unorm",
			destroy: vi.fn(() => {
				handle.destroyed = true;
			}),
		} as unknown as GPUTexture,
	};
	return handle;
}

function makeStampBuffer(): StampBuffer {
	return { data: new Float32Array(0), count: 0 };
}

function makeOutlineEntry(): FillOutline {
	return {
		kind: "fill",
		geometryHash: 1,
		scaleBucket: 0,
		localBounds: [0, 0, 1, 1],
		points: new Float32Array(0),
		subpathOffsets: new Int32Array([0]),
	};
}

function makeStripEntry(): Parameters<StripCache["set"]>[2] {
	return {
		key: {
			geometryHash: 1,
			scaleBucket: 0,
			a: 1,
			b: 0,
			c: 0,
			d: 1,
			fracX: 0,
			fracY: 0,
			paramsMode: 0,
		},
		coverage: { x0: 0, y0: 0, x1: 1, y1: 1 },
		strips: new ResidentStrips(null, 0, 0, 0, 0, false),
	};
}

function makeAppearanceEntry(): AppearanceCacheEntry & {
	destroy: Mock<() => void>;
} {
	return { hash: "hash", bytes: 100, destroy: vi.fn<() => void>() };
}

function makeFilteredEntry(
	texture: GPUTexture,
	byteSize: number,
	deps: readonly string[],
): FilteredElementCacheEntry {
	const box = { minX: 0, minY: 0, maxX: 10, maxY: 10, width: 10, height: 10 };
	return {
		hash: "h1",
		contentHash: "ch1",
		density: 1,
		texture,
		bounds: brandWorldBBox(box),
		validBounds: box,
		uvRect: { minU: 0, minV: 0, maxU: 1, maxV: 1 },
		byteSize,
		dependencyIds: new Set(deps),
	};
}

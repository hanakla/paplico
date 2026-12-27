import { beforeAll, describe, expect, it, vi } from "vitest";
import type {
	AnyArtObject,
	BezierPoint,
	CubicBezierSegment,
	ElementTransform,
} from "../../../schema";
import type { ChangedElements } from "../../types";
import { TransformTable } from "./TransformTable";

const STRIDE_VALUES = 12;
const STRIDE_BYTES = STRIDE_VALUES * 4;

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

describe("TransformTable", () => {
	describe("shared DocumentCaches slot assignment", () => {
		it("should keep surviving elements' slots stable and recycle released slots identically across multiple TransformTables", () => {
			const allocator = createSlotAllocator();
			const first = createTransformTableHarness(allocator.assign);
			const second = createTransformTableHarness(allocator.assign);

			const initial = buildElementsMap(
				makePath("a"),
				makePath("b"),
				makePath("c"),
			);
			first.table.syncToGPU(initial, allocator.maxSlot());
			second.table.syncToGPU(initial, allocator.maxSlot());

			const slotA = first.table.getSlot("a");
			const slotB = first.table.getSlot("b");
			const slotC = first.table.getSlot("c");
			expect(second.table.getSlot("a")).toBe(slotA);
			expect(second.table.getSlot("b")).toBe(slotB);
			expect(second.table.getSlot("c")).toBe(slotC);

			allocator.release(["b"]);
			const afterDelete = buildElementsMap(makePath("a"), makePath("c"));
			first.table.markDirtyAll();
			first.table.syncToGPU(afterDelete, allocator.maxSlot());
			expect(first.table.getSlot("a")).toBe(slotA);
			expect(first.table.getSlot("c")).toBe(slotC);

			const afterAdd = buildElementsMap(
				makePath("a"),
				makePath("c"),
				makePath("d"),
			);
			first.table.markDirtyAll();
			first.table.syncToGPU(afterAdd, allocator.maxSlot());
			expect(first.table.getSlot("d")).toBe(slotB);
		});
	});

	describe("partial updates", () => {
		it("should write only the changed element's slot range", () => {
			const { table, writes } = createTransformTableHarness();
			table.syncToGPU(buildElementsMap(makePath("a"), makePath("b")));
			writes.length = 0;

			table.markDirtyElements(makeChanged(["a"]), false);
			table.syncToGPU(
				buildElementsMap(makePath("a", { x: 30, y: -10 }), makePath("b")),
			);

			expect(writes).toHaveLength(1);
			const slot = table.getSlot("a");
			expect(writes[0].offset).toBe(slot * STRIDE_BYTES);
			expect(writes[0].size).toBe(STRIDE_BYTES);
			expect(writes[0].data[0]).toBe(30);
			expect(writes[0].data[1]).toBe(-10);
			expect(table.getGpuTransform(slot).tx).toBe(30);
			expect(table.getGpuTransform(slot).ty).toBe(-10);
		});

		it("should upload nothing when the tracked change set is empty", () => {
			const { table, writes } = createTransformTableHarness();
			table.syncToGPU(buildElementsMap(makePath("a")));
			writes.length = 0;

			table.markDirtyElements(makeChanged([]), false);
			table.syncToGPU(buildElementsMap(makePath("a")));

			expect(writes).toHaveLength(0);
		});

		it("should recompose descendants when their group moves", () => {
			const { table, writes } = createTransformTableHarness();
			table.syncToGPU(
				buildElementsMap(
					makeGroup("g", ["a"], { x: 100 }),
					makePath("a", { x: 5 }),
				),
			);
			writes.length = 0;

			table.markDirtyElements(makeChanged(["g"]), false);
			table.syncToGPU(
				buildElementsMap(
					makeGroup("g", ["a"], { x: 200 }),
					makePath("a", { x: 5 }),
				),
			);

			expect(writes).toHaveLength(1);
			const slotA = table.getSlot("a");
			const composedX =
				writes[0].data[slotA * STRIDE_VALUES - writes[0].offset / 4];
			expect(composedX).toBe(205);
		});

		it("should leave an ancestor group's placement alone when a child moves", () => {
			const { table, writes } = createTransformTableHarness();
			const sibling = makePath("b", { x: 100 });
			table.syncToGPU(
				buildElementsMap(makeGroup("g", ["a", "b"]), makePath("a"), sibling),
			);
			writes.length = 0;

			table.markDirtyElements(makeChanged(["a"]), false);
			table.syncToGPU(
				buildElementsMap(
					makeGroup("g", ["a", "b"]),
					makePath("a", { x: -60 }),
					sibling,
				),
			);

			expect(writes).toHaveLength(1);
			const slotG = table.getSlot("g") * STRIDE_VALUES - writes[0].offset / 4;
			expect(writes[0].data[slotG]).toBe(0);
			expect(writes[0].data[slotG + 2]).toBe(1);
		});

		it("should fall back to a full rebuild when a blend references a changed element", () => {
			const { table, writes } = createTransformTableHarness();
			table.syncToGPU(buildElementsMap(makePath("a"), makeBlend("bl", ["a"])));
			writes.length = 0;

			table.markDirtyElements(makeChanged(["a"]), false);
			table.syncToGPU(
				buildElementsMap(makePath("a", { x: 30 }), makeBlend("bl", ["a"])),
			);

			expect(writes).toHaveLength(1);
			expect(writes[0].offset).toBe(0);
			expect(writes[0].size).toBeGreaterThan(STRIDE_BYTES);
		});

		it("should fall back to a full rebuild and defer destroying the retired GPU buffer when new elements exceed capacity", () => {
			const { table, writes, buffers } = createTransformTableHarness();
			table.syncToGPU(buildElementsMap(makePath("a")));
			expect(buffers).toHaveLength(1);
			const initialBuffer = buffers[0];
			writes.length = 0;

			table.markDirtyElements(makeChanged(["b", "c", "d", "e"]), false);
			table.syncToGPU(
				buildElementsMap(
					makePath("a"),
					makePath("b"),
					makePath("c"),
					makePath("d"),
					makePath("e"),
				),
			);

			expect(writes[0].offset).toBe(0);
			expect(buffers.length).toBeGreaterThan(1);
			// Retired buffer must not be destroyed mid-encode before flushDeferredDestroys
			expect(initialBuffer.destroyed).toBe(false);
			table.flushDeferredDestroys();
			expect(initialBuffer.destroyed).toBe(true);
			expect(table.getSlot("e")).toBeGreaterThan(0);
		});
	});

	describe("local bounds and clip-path owner eviction", () => {
		it("should keep a moved group's and its children's local bounds when keepShapes is true, while recomputing its parent's", () => {
			const { table } = createTransformTableHarness();
			const child = makePath("a");
			table.syncToGPU(
				buildElementsMap(
					makeGroup("outer", ["g"]),
					makeGroup("g", ["a"]),
					child,
				),
			);
			const groupBounds = table.localBounds.get("g");
			const childBounds = table.localBounds.get("a");

			table.markDirtyElements(makeChanged(["g"]), true);
			table.syncToGPU(
				buildElementsMap(
					makeGroup("outer", ["g"]),
					makeGroup("g", ["a"], { x: 100 }),
					child,
				),
			);

			expect(table.localBounds.get("g")).toBe(groupBounds);
			expect(table.localBounds.get("a")).toBe(childBounds);
			expect(table.localBounds.get("outer")?.minX).toBe(100);
		});

		it("should evict a clip-group owner's local bounds when its referenced clip path moves or reshapes", () => {
			const { table } = createTransformTableHarness();
			const clip = makePath("clip", {}, 20);
			const grp = makeClipGroup("g", ["a", "clip"], "clip");
			table.syncToGPU(buildElementsMap(grp, makePath("a", {}, 60), clip));
			expect(table.localBounds.get("g")?.maxX).toBe(20);
			const initialClipLocalBounds = table.localBounds.get("clip");

			// Move clip by +30 with keepShapes=true: clip keeps its own localBounds,
			// while owner group g evicts and recomputes its clipped bounds (30..50).
			table.markDirtyElements(makeChanged(["clip"]), true);
			table.syncToGPU(
				buildElementsMap(
					grp,
					makePath("a", {}, 60),
					makePath("clip", { x: 30 }, 20),
				),
			);
			expect(table.localBounds.get("clip")).toBe(initialClipLocalBounds);
			expect(table.localBounds.get("g")?.maxX).toBe(50);

			// Reshape clip to size 60 with keepShapes=false: both clip and g recompute.
			table.markDirtyElements(makeChanged(["clip"]), false);
			table.syncToGPU(
				buildElementsMap(grp, makePath("a", {}, 60), makePath("clip", {}, 60)),
			);
			expect(table.localBounds.get("g")?.maxX).toBe(60);
		});
	});

	describe("mesh container and object mask parenting", () => {
		it("should compose mesh children and object mask elements under their owner", () => {
			const { table } = createTransformTableHarness();
			table.syncToGPU(
				buildElementsMap(
					makeMesh("cage", ["c"], { y: -100 }),
					makePath("c", { y: 20 }),
					makeMaskedPath("owner", ["m"], { x: 100 }),
					makePath("m", { x: 5 }),
				),
			);

			expect(table.parentMap.get("c")).toBe("cage");
			expect(table.composedTransforms.get("c")?.y).toBe(-80);
			expect(table.parentMap.get("m")).toBe("owner");
			expect(table.composedTransforms.get("m")?.x).toBe(105);

			table.markDirtyElements(makeChanged(["owner"], ["m"]), false);
			table.syncToGPU(
				buildElementsMap(
					makeMesh("cage", ["c"], { y: -100 }),
					makePath("c", { y: 20 }),
					makePath("owner", { x: 100 }),
				),
			);
			expect(table.parentMap.has("m")).toBe(false);
		});
	});

	describe("mask info writes and auxiliary tail slots", () => {
		it("should write mask info to a single slot and coalesce batch writes", () => {
			const { table, writes } = createTransformTableHarness();
			table.syncToGPU(
				buildElementsMap(
					makePath("a"),
					makePath("b", { x: 30 }),
					makePath("c"),
				),
			);
			writes.length = 0;

			const slotB = table.getSlot("b");
			table.writeMaskBatch([
				[
					slotB,
					{
						layerIndex: 3,
						bounds: { minX: 1, minY: 2, maxX: 3, maxY: 4, width: 2, height: 2 },
					},
				],
			]);

			expect(writes).toHaveLength(1);
			expect(writes[0].offset).toBe(slotB * STRIDE_BYTES);
			expect(writes[0].size).toBe(STRIDE_BYTES);
			expect(writes[0].data[0]).toBe(30);
			expect([...writes[0].data.slice(8, 12)]).toEqual([1, 2, 3, 4]);

			writes.length = 0;
			const slotA = table.getSlot("a");
			const slotC = table.getSlot("c");
			table.writeMaskBatch([
				[
					slotA,
					{
						layerIndex: 1,
						bounds: {
							minX: 0,
							minY: 0,
							maxX: 10,
							maxY: 10,
							width: 10,
							height: 10,
						},
					},
				],
				[slotC, null],
			]);
			expect(writes).toHaveLength(1);
			expect(writes[0].offset).toBe(Math.min(slotA, slotC) * STRIDE_BYTES);
			expect(writes[0].size).toBe((Math.abs(slotC - slotA) + 1) * STRIDE_BYTES);
		});

		it("should place auxiliary mask slots strictly after maxElementSlot without colliding as new elements arrive", () => {
			const allocator = createSlotAllocator();
			const { table, writes, buffers } = createTransformTableHarness(
				allocator.assign,
			);

			table.syncToGPU(
				buildElementsMap(
					makePath("a"),
					makePath("container", { x: 50, y: -20 }),
				),
				allocator.maxSlot(),
			);
			const maxElemBefore = allocator.maxSlot();
			writes.length = 0;

			const assignedAux = table.assignAuxiliaryMaskSlots([
				{ id: "aux-1", inheritFromId: "container" },
			]);
			const auxSlot = assignedAux.get("aux-1") ?? -1;
			expect(auxSlot).toBeGreaterThan(maxElemBefore);
			expect(table.getSlot("aux-1")).toBe(auxSlot);
			expect(writes).toHaveLength(1);
			expect(writes[0].offset).toBe(auxSlot * STRIDE_BYTES);
			expect(writes[0].data[0]).toBe(50);
			expect(writes[0].data[1]).toBe(-20);

			// Adding a new document element takes slot maxElemBefore + 1 in DocumentCaches;
			// subsequent auxiliary assignment shifts past the new maxElementSlot!
			table.markDirtyElements(makeChanged(["new-el"]), false);
			table.syncToGPU(
				buildElementsMap(
					makePath("a"),
					makePath("container", { x: 50, y: -20 }),
					makePath("new-el", { x: 99 }),
				),
				allocator.maxSlot(),
			);
			const newElementSlot = table.getSlot("new-el");
			expect(newElementSlot).toBe(auxSlot);

			const nextAux = table.assignAuxiliaryMaskSlots([
				{ id: "aux-1", inheritFromId: "container" },
			]);
			expect(nextAux.get("aux-1")).toBeGreaterThan(newElementSlot);

			// Clamp uploads when auxiliary slots exceed current GPU buffer size
			const singleHarness = createTransformTableHarness();
			singleHarness.table.syncToGPU(buildElementsMap(makePath("container")));
			singleHarness.writes.length = 0;
			singleHarness.table.assignAuxiliaryMaskSlots([
				{ id: "aux1", inheritFromId: "container" },
				{ id: "aux2", inheritFromId: "container" },
			]);
			expect(singleHarness.writes).toHaveLength(1);
			expect(
				singleHarness.writes[0].offset + singleHarness.writes[0].size,
			).toBe(singleHarness.buffers[0].size);

			table.destroy();
			expect(buffers.at(-1)?.destroyed).toBe(true);
		});
	});
});

// Helpers

function createSlotAllocator() {
	const map = new Map<string, number>();
	const free: number[] = [];
	let next = 1;
	return {
		assign: (id: string): number => {
			const existing = map.get(id);
			if (existing !== undefined) return existing;
			const slot = free.pop() ?? next++;
			map.set(id, slot);
			return slot;
		},
		release: (ids: readonly string[]): void => {
			for (const id of ids) {
				const slot = map.get(id);
				if (slot !== undefined) {
					map.delete(id);
					free.push(slot);
				}
			}
		},
		maxSlot: (): number => next - 1,
	};
}

function createTransformTableHarness(customAssign?: (id: string) => number) {
	const allocator = createSlotAllocator();
	const writes: Array<{ offset: number; size: number; data: Float32Array }> =
		[];
	const buffers: Array<{
		size: number;
		destroyed: boolean;
		destroy: ReturnType<typeof vi.fn>;
	}> = [];

	const device = {
		createBuffer: vi.fn((desc: { size: number }) => {
			const buffer = {
				size: desc.size,
				destroyed: false,
				destroy: vi.fn(() => {
					buffer.destroyed = true;
				}),
			};
			buffers.push(buffer);
			return buffer;
		}),
		createBindGroup: vi.fn(() => ({})),
		queue: {
			writeBuffer: vi.fn(
				(
					_buffer: unknown,
					offset: number,
					data: ArrayBuffer,
					dataOffset?: number,
					size?: number,
				) => {
					const byteOffset = dataOffset ?? 0;
					const byteLength = size ?? data.byteLength - byteOffset;
					writes.push({
						offset,
						size: byteLength,
						data: new Float32Array(
							data.slice(byteOffset, byteOffset + byteLength),
						),
					});
				},
			),
		},
	} as unknown as GPUDevice;

	const table = new TransformTable(
		device,
		{} as GPUBindGroupLayout,
		customAssign ?? allocator.assign,
	);
	return { table, writes, buffers, allocator };
}

function makeChanged(
	upserted: string[],
	deleted: string[] = [],
): ChangedElements {
	return { upserted: new Set(upserted), deleted: new Set(deleted) };
}

function buildElementsMap(
	...elements: AnyArtObject[]
): Map<string, AnyArtObject> {
	return new Map(elements.map((el) => [el.id, el]));
}

function makePath(
	id: string,
	transform?: Partial<ElementTransform>,
	size = 40,
): AnyArtObject {
	const points: BezierPoint[] = [
		{ x: 0, y: 0 },
		{ x: size, y: 0 },
		{ x: size, y: size },
		{ x: 0, y: size },
	];
	return {
		id,
		type: "path",
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...transform },
		segments: points.map((p, i) =>
			makeLineSegment(p, points[(i + 1) % points.length], i === 0),
		),
	} as unknown as AnyArtObject;
}

function makeMaskedPath(
	id: string,
	maskElementIds: string[],
	transform?: Partial<ElementTransform>,
): AnyArtObject {
	return {
		...makePath(id, transform),
		mask: { elementIds: maskElementIds },
	} as AnyArtObject;
}

function makeGroup(
	id: string,
	childIds: string[],
	transform?: Partial<ElementTransform>,
): AnyArtObject {
	return {
		id,
		type: "group",
		childIds,
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...transform },
	} as unknown as AnyArtObject;
}

function makeClipGroup(
	id: string,
	childIds: string[],
	clipPathId: string,
): AnyArtObject {
	return {
		...makeGroup(id, childIds),
		clipPathId,
	} as unknown as AnyArtObject;
}

function makeMesh(
	id: string,
	childIds: string[],
	transform?: Partial<ElementTransform>,
): AnyArtObject {
	return {
		id,
		type: "mesh",
		childIds,
		vertices: [],
		faces: [],
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, ...transform },
	} as unknown as AnyArtObject;
}

function makeBlend(id: string, objectIds: string[]): AnyArtObject {
	return {
		id,
		type: "blend",
		objectIds,
		steps: 1,
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
	} as unknown as AnyArtObject;
}

function makeLineSegment(
	start: BezierPoint,
	end: BezierPoint,
	isMoved: boolean,
): CubicBezierSegment {
	return {
		start,
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved,
	};
}

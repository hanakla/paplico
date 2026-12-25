import { beforeAll, describe, expect, it, vi } from "vitest";
import { BufferArena } from "./BufferArena";
import { UNIFIED_VERTEX_FLOATS } from "./unifiedVertexLayout";

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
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

describe("BufferArena", () => {
	it("should reuse uniform and storage slots across rewind without reallocating when sizes fit", () => {
		const { device, createdBuffers } = createMockDevice();
		const arena = new BufferArena(device, {} as GPUBindGroupLayout);

		const u0 = arena.writeUniform(new Float32Array(4));
		const u1 = arena.writeUniform(new Float32Array(8));
		const s0 = arena.writeStorage(new Float32Array(8));
		expect(u0.slotIndex).toBe(0);
		expect(u1.slotIndex).toBe(1);
		expect(s0.slotIndex).toBe(0);
		expect(arena.usedUniformSlots).toBe(2);
		expect(arena.usedStorageSlots).toBe(1);
		const countAfterFirst = createdBuffers.length;

		arena.rewind();
		expect(arena.usedUniformSlots).toBe(0);
		expect(arena.usedStorageSlots).toBe(0);

		const u0Next = arena.writeUniform(new Float32Array(4));
		const s0Next = arena.writeStorage(new Float32Array(8));
		expect(u0Next.buffer).toBe(u0.buffer);
		expect(s0Next.buffer).toBe(s0.buffer);
		expect(createdBuffers.length).toBe(countAfterFirst);

		arena.destroy();
		expect(createdBuffers.every((b) => b.destroyed)).toBe(true);
	});

	it("should replace undersized slots with a new GPUBuffer identity and defer destroying the retired buffer until rewind", () => {
		const { device } = createMockDevice();
		const arena = new BufferArena(device, {} as GPUBindGroupLayout);

		const small = arena.writeUniform(new Float32Array(4)); // 16 bytes
		const smallMock = small.buffer as unknown as MockBuffer;
		arena.rewind();

		const grown = arena.writeUniform(new Float32Array(16)); // 64 bytes at slot 0
		expect(grown.slotIndex).toBe(0);
		expect(grown.buffer).not.toBe(small.buffer);
		// Must NOT destroy mid-encode before queue.submit()
		expect(smallMock.destroyed).toBe(false);

		arena.rewind();
		expect(smallMock.destroyed).toBe(true);
		arena.destroy();
	});

	it("should destroy a resource that waits for the submit once", () => {
		const { device } = createMockDevice();
		const arena = new BufferArena(device, {} as GPUBindGroupLayout);
		const destroy = vi.fn();

		arena.destroyAfterSubmit({ destroy });
		expect(destroy).not.toHaveBeenCalled();
		arena.rewind();
		arena.rewind();

		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("should reuse viewport uniform slots and update their viewport snapshot in place", () => {
		const { device, createdBuffers } = createMockDevice();
		const arena = new BufferArena(device, {} as GPUBindGroupLayout);

		const vp0 = arena.acquireViewportUniform(
			{ x: 10, y: -20, zoom: 2, rotation: 0 },
			800,
			600,
		);
		expect(vp0.slotIndex).toBe(0);
		expect(arena.usedViewportSlots).toBe(1);
		const countAfterFirst = createdBuffers.length;

		arena.rewind();
		const vp0Next = arena.acquireViewportUniform(
			{ x: 5, y: 15, zoom: 1, rotation: 0 },
			400,
			300,
		);
		expect(vp0Next.bindGroup).toBe(vp0.bindGroup);
		expect(vp0Next.viewport.x).toBe(5);
		expect(vp0Next.width).toBe(400);
		expect(createdBuffers.length).toBe(countAfterFirst);
		arena.destroy();
	});

	it("should pack unified vertices into a shared vertex chunk, return null on empty uploads, and rewind offset to 0", () => {
		const { device, createdBuffers } = createMockDevice();
		const arena = new BufferArena(device, {} as GPUBindGroupLayout);

		expect(arena.uploadVertices(new Float32Array(0), 36)).toBeNull();
		expect(createdBuffers.length).toBe(0);

		arena.beginUnifiedVertices(7);
		expect(arena.finishUnifiedVertices()).toBeNull();

		arena.beginUnifiedVertices(7);
		arena.pushUnifiedVertex(1, 2, 0.5, 0.25, 0.75, 1, 0, 0);
		arena.pushUnifiedVertex(3, 4, 0.5, 0.25, 0.75, 1, 0, 0);
		expect(arena.unifiedVertexCount).toBe(2);
		const sliceA = arena.finishUnifiedVertices();
		expect(sliceA?.vertexCount).toBe(2);
		expect(sliceA?.byteOffset).toBe(0);
		expect(sliceA?.byteLength).toBe(2 * UNIFIED_VERTEX_FLOATS * 4);

		arena.beginUnifiedVertices(8);
		arena.pushUnifiedVertex(5, 6, 1, 1, 1, 1);
		const sliceB = arena.finishUnifiedVertices();
		expect(sliceB?.buffer).toBe(sliceA?.buffer);
		expect(sliceB?.byteOffset).toBe(2 * UNIFIED_VERTEX_FLOATS * 4);

		arena.rewind();
		arena.beginUnifiedVertices(1);
		arena.pushUnifiedVertex(0, 0, 1, 0, 0, 1);
		const sliceRewound = arena.finishUnifiedVertices();
		expect(sliceRewound?.buffer).toBe(sliceA?.buffer);
		expect(sliceRewound?.byteOffset).toBe(0);
		arena.destroy();
	});
});

interface MockBuffer {
	readonly label: string;
	readonly size: number;
	destroyed: boolean;
	readonly destroy: ReturnType<typeof vi.fn>;
}

function createMockDevice(): {
	device: GPUDevice;
	createdBuffers: MockBuffer[];
} {
	const createdBuffers: MockBuffer[] = [];
	const device = {
		createBuffer: vi.fn(({ label, size }: { label: string; size: number }) => {
			const mock: MockBuffer = {
				label,
				size,
				destroyed: false,
				destroy: vi.fn(() => {
					mock.destroyed = true;
				}),
			};
			createdBuffers.push(mock);
			return mock as unknown as GPUBuffer;
		}),
		createBindGroup: vi.fn(
			({ label }: { label: string }) => ({ label }) as unknown as GPUBindGroup,
		),
		queue: {
			writeBuffer: vi.fn(),
		},
	} as unknown as GPUDevice;

	return { device, createdBuffers };
}

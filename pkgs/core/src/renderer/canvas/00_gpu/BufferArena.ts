import type { StructuredView } from "webgpu-utils";
import type { Viewport } from "../../../schema";
import type { ViewportUniform } from "./RenderPass";
import { createViewportStructuredView } from "./SharedBindLayouts";
import { UNIFIED_VERTEX_FLOATS } from "./unifiedVertexLayout";

export interface ArenaBufferSlot {
	readonly slotIndex: number;
	readonly buffer: GPUBuffer;
}

export interface VertexSlice {
	readonly buffer: GPUBuffer;
	readonly byteOffset: number;
	readonly byteLength: number;
	readonly vertexCount: number;
}

interface AllocatedBufferSlot {
	buffer: GPUBuffer;
	byteLength: number;
}

interface ViewportSlotEntry {
	readonly buffer: GPUBuffer;
	readonly bindGroup: GPUBindGroup;
	readonly viewport: Viewport;
	width: number;
	height: number;
}

interface VertexChunk {
	buffer: GPUBuffer;
	capacityBytes: number;
	usedBytes: number;
}

const DEFAULT_VERTEX_CHUNK_BYTES = 256 * 1024;
const VERTEX_ALIGNMENT_BYTES = 4;
const INITIAL_SCRATCH_FLOATS = 2048 * UNIFIED_VERTEX_FLOATS;

const _u32Scratch = new Uint32Array(1);
const _f32Scratch = new Float32Array(_u32Scratch.buffer);

/**
 * Transient GPU buffers of one submit: uniform, storage and viewport slots,
 * and the vertices of the geometry pipelines.
 *
 * Slot replacement & BindGroupCache contract:
 * - If a uniform/storage slot is later requested with a larger `minByteLength`,
 *   the old smaller `GPUBuffer` is queued onto `retired` (never
 *   `destroy()`ed mid-encode before `queue.submit()`) and replaced by a larger
 *   `GPUBuffer` at the same `slotIndex`.
 * - Callers caching bind groups by `slotIndex` (`01_caches/BindGroupCache`)
 *   MUST compare `slot.buffer === buffer` alongside `slotIndex` and textures
 *   so a grown buffer never reuses a stale `GPUBindGroup` pointing at a
 *   retired buffer.
 */
export class BufferArena {
	private readonly device: GPUDevice;
	private readonly viewportLayout: GPUBindGroupLayout;
	private readonly viewportView: StructuredView;

	private uniformSlots: AllocatedBufferSlot[] = [];
	private uniformCursor = 0;

	private storageSlots: AllocatedBufferSlot[] = [];
	private storageCursor = 0;

	private viewportSlots: ViewportSlotEntry[] = [];
	private viewportCursor = 0;

	private vertexChunks: VertexChunk[] = [];
	private vertexChunkIndex = 0;

	private retired: { destroy(): void }[] = [];

	private scratchVertices = new Float32Array(INITIAL_SCRATCH_FLOATS);
	private scratchFloatCount = 0;
	private scratchElementBits = 0;

	public constructor(device: GPUDevice, viewportLayout: GPUBindGroupLayout) {
		this.device = device;
		this.viewportLayout = viewportLayout;
		this.viewportView = createViewportStructuredView();
	}

	public get usedUniformSlots(): number {
		return this.uniformCursor;
	}

	// lint-unused-ignore: lets tests read the state
	public get usedStorageSlots(): number {
		return this.storageCursor;
	}

	// lint-unused-ignore: lets tests read the state
	public get usedViewportSlots(): number {
		return this.viewportCursor;
	}

	/** Destroy `resource` with the next `rewind`, for what the recorded commands
	 *  still use. */
	public destroyAfterSubmit(resource: { destroy(): void }): void {
		this.retired.push(resource);
	}

	/**
	 * Destroy everything that waits for the submit and rewind all
	 * cursors to 0. Call it right after `queue.submit()`, or when the recorded
	 * commands are thrown away.
	 */
	public rewind(): void {
		for (const resource of this.retired) resource.destroy();
		this.retired.length = 0;
		this.uniformCursor = 0;
		this.storageCursor = 0;
		this.viewportCursor = 0;
		this.vertexChunkIndex = 0;
		for (const chunk of this.vertexChunks) {
			chunk.usedBytes = 0;
		}
		this.scratchFloatCount = 0;
	}

	public acquireUniformSlot(minByteLength: number): ArenaBufferSlot {
		const slotIndex = this.uniformCursor++;
		const byteLength = Math.max(16, alignTo(minByteLength, 16));
		const existing = this.uniformSlots[slotIndex];
		if (existing && existing.byteLength >= byteLength) {
			return { slotIndex, buffer: existing.buffer };
		}

		if (existing) {
			this.retired.push(existing.buffer);
		}
		const buffer = this.device.createBuffer({
			label: `Uniform Slot [${slotIndex}]`,
			size: byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		this.uniformSlots[slotIndex] = { buffer, byteLength };
		return { slotIndex, buffer };
	}

	public writeUniform(data: ArrayBuffer | ArrayBufferView): ArenaBufferSlot {
		const slot = this.acquireUniformSlot(data.byteLength);
		writeBytesToBuffer(this.device, slot.buffer, 0, data);
		return slot;
	}

	public acquireStorageSlot(minByteLength: number): ArenaBufferSlot {
		const slotIndex = this.storageCursor++;
		const byteLength = Math.max(32, alignTo(minByteLength, 16));
		const existing = this.storageSlots[slotIndex];
		if (existing && existing.byteLength >= byteLength) {
			return { slotIndex, buffer: existing.buffer };
		}

		if (existing) {
			this.retired.push(existing.buffer);
		}
		const buffer = this.device.createBuffer({
			label: `Storage Slot [${slotIndex}]`,
			size: byteLength,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		this.storageSlots[slotIndex] = { buffer, byteLength };
		return { slotIndex, buffer };
	}

	public writeStorage(data: ArrayBuffer | ArrayBufferView): ArenaBufferSlot {
		const slot = this.acquireStorageSlot(data.byteLength);
		writeBytesToBuffer(this.device, slot.buffer, 0, data);
		return slot;
	}

	public acquireViewportUniform(
		viewport: Viewport,
		width: number,
		height: number,
	): ViewportUniform {
		const slotIndex = this.viewportCursor++;
		let entry = this.viewportSlots[slotIndex];
		if (!entry) {
			const buffer = this.device.createBuffer({
				label: `Viewport Uniform [${slotIndex}]`,
				size: this.viewportView.arrayBuffer.byteLength,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
			});
			const bindGroup = this.device.createBindGroup({
				label: `Viewport BindGroup [${slotIndex}]`,
				layout: this.viewportLayout,
				entries: [{ binding: 0, resource: { buffer } }],
			});
			entry = {
				buffer,
				bindGroup,
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				width: 1,
				height: 1,
			};
			this.viewportSlots[slotIndex] = entry;
		}

		entry.viewport.x = viewport.x;
		entry.viewport.y = viewport.y;
		entry.viewport.zoom = viewport.zoom;
		entry.viewport.rotation = viewport.rotation;
		entry.width = width;
		entry.height = height;

		this.viewportView.set({
			viewportX: viewport.x,
			viewportY: viewport.y,
			zoom: viewport.zoom,
			canvasWidth: width,
			canvasHeight: height,
			rotSin: -Math.sin(viewport.rotation),
			rotCos: Math.cos(viewport.rotation),
		});
		this.device.queue.writeBuffer(
			entry.buffer,
			0,
			this.viewportView.arrayBuffer,
		);

		return {
			slotIndex,
			buffer: entry.buffer,
			bindGroup: entry.bindGroup,
			viewport: entry.viewport,
			width,
			height,
		};
	}

	/**
	 * Sub-allocate space in a reusable `VERTEX | COPY_DST` chunk and upload
	 * `vertices` without calling `device.createBuffer` per element.
	 */
	public uploadVertices(
		vertices: ArrayBufferView,
		vertexStrideBytes: number,
	): VertexSlice | null {
		const byteLength = vertices.byteLength;
		if (byteLength === 0) return null;

		const chunk = this.acquireVertexChunkFor(byteLength);
		const byteOffset = alignTo(chunk.usedBytes, VERTEX_ALIGNMENT_BYTES);
		writeBytesToBuffer(this.device, chunk.buffer, byteOffset, vertices);
		chunk.usedBytes = byteOffset + byteLength;

		return {
			buffer: chunk.buffer,
			byteOffset,
			byteLength,
			vertexCount: Math.floor(byteLength / vertexStrideBytes),
		};
	}

	/** Start building unified geometry vertices for `transformIndex` in scratch RAM. */
	public beginUnifiedVertices(transformIndex: number): void {
		_u32Scratch[0] = transformIndex >>> 0;
		this.scratchElementBits = _f32Scratch[0];
		this.scratchFloatCount = 0;
	}

	/** Append one 9-float unified geometry vertex (matching UNIFIED_VERTEX_OFFSETS). */
	public pushUnifiedVertex(
		x: number,
		y: number,
		r: number,
		g: number,
		b: number,
		a: number,
		offsetX = 0,
		offsetY = 0,
	): void {
		const needed = this.scratchFloatCount + UNIFIED_VERTEX_FLOATS;
		if (this.scratchVertices.length < needed) {
			const grown = new Float32Array(
				Math.max(needed, this.scratchVertices.length * 2),
			);
			grown.set(this.scratchVertices.subarray(0, this.scratchFloatCount));
			this.scratchVertices = grown;
		}
		const buf = this.scratchVertices;
		const off = this.scratchFloatCount;
		buf[off] = x;
		buf[off + 1] = y;
		buf[off + 2] = r;
		buf[off + 3] = g;
		buf[off + 4] = b;
		buf[off + 5] = a;
		buf[off + 6] = offsetX;
		buf[off + 7] = offsetY;
		buf[off + 8] = this.scratchElementBits;
		this.scratchFloatCount = needed;
	}

	// lint-unused-ignore: lets tests read the state
	public get unifiedVertexCount(): number {
		return this.scratchFloatCount / UNIFIED_VERTEX_FLOATS;
	}

	public finishUnifiedVertices(): VertexSlice | null {
		if (this.scratchFloatCount === 0) return null;
		const view = this.scratchVertices.subarray(0, this.scratchFloatCount);
		this.scratchFloatCount = 0;
		return this.uploadVertices(view, UNIFIED_VERTEX_FLOATS * 4);
	}

	public destroy(): void {
		this.rewind();
		for (const slot of this.uniformSlots) slot.buffer.destroy();
		for (const slot of this.storageSlots) slot.buffer.destroy();
		for (const slot of this.viewportSlots) slot.buffer.destroy();
		for (const chunk of this.vertexChunks) chunk.buffer.destroy();
		this.uniformSlots = [];
		this.storageSlots = [];
		this.viewportSlots = [];
		this.vertexChunks = [];
	}

	private acquireVertexChunkFor(byteLength: number): VertexChunk {
		while (this.vertexChunkIndex < this.vertexChunks.length) {
			const current = this.vertexChunks[this.vertexChunkIndex];
			const alignedOffset = alignTo(current.usedBytes, VERTEX_ALIGNMENT_BYTES);
			if (alignedOffset + byteLength <= current.capacityBytes) {
				return current;
			}
			this.vertexChunkIndex++;
		}

		const prevCapacity =
			this.vertexChunks.at(-1)?.capacityBytes ?? DEFAULT_VERTEX_CHUNK_BYTES / 2;
		const capacityBytes = Math.max(
			DEFAULT_VERTEX_CHUNK_BYTES,
			prevCapacity * 2,
			nextPowerOfTwo(byteLength),
		);
		const buffer = this.device.createBuffer({
			label: `Vertex Chunk [${this.vertexChunks.length}]`,
			size: capacityBytes,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		const chunk: VertexChunk = { buffer, capacityBytes, usedBytes: 0 };
		this.vertexChunks.push(chunk);
		this.vertexChunkIndex = this.vertexChunks.length - 1;
		return chunk;
	}
}

function alignTo(value: number, alignment: number): number {
	const rem = value % alignment;
	return rem === 0 ? value : value + (alignment - rem);
}

function nextPowerOfTwo(value: number): number {
	let power = 16;
	while (power < value) power *= 2;
	return power;
}

function writeBytesToBuffer(
	device: GPUDevice,
	buffer: GPUBuffer,
	dstOffset: number,
	data: ArrayBuffer | ArrayBufferView,
): void {
	if (ArrayBuffer.isView(data)) {
		device.queue.writeBuffer(
			buffer,
			dstOffset,
			data.buffer,
			data.byteOffset,
			data.byteLength,
		);
	} else {
		device.queue.writeBuffer(buffer, dstOffset, data);
	}
}

interface BindGroupSlotEntry {
	readonly arity: 1 | 2 | 3;
	readonly buffer: GPUBuffer;
	readonly t0: GPUTexture;
	readonly t1: GPUTexture | null;
	readonly t2: GPUTexture | null;
	readonly bindGroup: GPUBindGroup;
}

/**
 * Slot-indexed `GPUBindGroup` cache unifying 1-, 2-, and 3-texture blit/composite
 * bind groups while tracking the `GPUBuffer` identity at each uniform slot of
 * `BufferArena`.
 */
export class BindGroupCache {
	private readonly slots: Array<BindGroupSlotEntry | undefined> = [];

	public get size(): number {
		return this.slots.length;
	}

	public getOrCreate1(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup {
		return this.resolveSlot(slotIndex, 1, buffer, t0, null, null, create);
	}

	public getOrCreate2(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		t1: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup {
		return this.resolveSlot(slotIndex, 2, buffer, t0, t1, null, create);
	}

	public getOrCreate3(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		t1: GPUTexture,
		t2: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup {
		return this.resolveSlot(slotIndex, 3, buffer, t0, t1, t2, create);
	}

	/**
	 * Drop cached bind groups from `usedSlots` onward right after `queue.submit()`
	 * (or pass `0` after a one-shot offscreen/export render).
	 *
	 * - Why Safari/WebKit needs it: WebKit keeps a destroyed `GPUTexture` resident
	 *   in VRAM until every `GPUBindGroup` referencing it is collected by a full
	 *   GC; unused high-water slots past `usedSlots` would otherwise pin
	 *   160–490 MB of destroyed offscreen textures and trigger jetsam on 8 GB iPad.
	 * - Without the Safari issue: Without Safari's `GPUBindGroup` retention bug,
	 *   `texture.destroy()` frees VRAM immediately, so per-submit tail trimming
	 *   (`trim(usedSlots)`) and post-export `trim(0)` would be unnecessary.
	 */
	public trim(usedSlots: number): void {
		const clamped = Math.max(0, usedSlots);
		if (this.slots.length > clamped) {
			this.slots.length = clamped;
		}
	}

	public clear(): void {
		this.slots.length = 0;
	}

	private resolveSlot(
		slotIndex: number,
		arity: 1 | 2 | 3,
		buffer: GPUBuffer,
		t0: GPUTexture,
		t1: GPUTexture | null,
		t2: GPUTexture | null,
		create: () => GPUBindGroup,
	): GPUBindGroup {
		const existing = this.slots[slotIndex];
		// The buffer is compared for the reason that `BufferArena` gives.
		if (
			existing !== undefined &&
			existing.arity === arity &&
			existing.buffer === buffer &&
			existing.t0 === t0 &&
			existing.t1 === t1 &&
			existing.t2 === t2
		) {
			return existing.bindGroup;
		}

		const bindGroup = create();
		this.slots[slotIndex] = {
			arity,
			buffer,
			t0,
			t1,
			t2,
			bindGroup,
		};
		return bindGroup;
	}
}

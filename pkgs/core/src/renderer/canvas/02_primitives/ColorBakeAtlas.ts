import type { BoundingBox } from "../../../schema";
import { COLOR_ATLAS_BUDGET_BYTES } from "../00_gpu/gpuCacheBudget";
import { MaskAtlasAllocator } from "../00_gpu/MaskAtlasAllocator";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { BlitUVRect } from "../00_gpu/RenderSurface";
import { getBytesPerTexel } from "../00_gpu/TexturePool";
import type { MaskChainSlot } from "./blit";
import {
	ATLAS_MASK_SLOTS,
	COLOR_BAKE_ATLAS_MASK_SHADER,
	MASK_JOB_F32_COUNT,
} from "./colorBakeAtlasMask.wgsl";

export interface ColorAtlasSlot {
	/** Atlas page the slot lies in. */
	readonly texture: GPUTexture;
	/** Texels of the slot in the page. */
	readonly rect: TexelRect;
	/**
	 * The whole `rect` in page UV. Slots touch their neighbours, so a linear
	 * sample taken off the texel centres of the outermost texels mixes in the
	 * neighbouring slot.
	 */
	readonly uvRect: BlitUVRect;
}

export interface AtlasMaskJob {
	readonly slot: ColorAtlasSlot;
	/** World area `slot.rect` covers. */
	readonly worldBounds: BoundingBox;
	readonly masks: readonly MaskChainSlot[];
}

interface AtlasPage {
	readonly texture: GPUTexture;
	readonly view: GPUTextureView;
	allocator: MaskAtlasAllocator;
}

interface MaskJobBuffer {
	readonly buffer: GPUBuffer;
	readonly data: Float32Array;
}

/** Jobs that read and write the same textures, so one dispatch runs them. */
interface MaskJobBatch {
	readonly sourcePage: AtlasPage;
	readonly maskView: GPUTextureView;
	readonly maskedPage: AtlasPage;
	readonly jobs: { readonly job: AtlasMaskJob; readonly output: TexelRect }[];
}

const PAGE_SIZE = 2048;
const MASKED_PAGE_FORMAT = "rgba8unorm";
/** Longest side of a slot. */
export const MAX_ATLAS_SLOT_SIZE = 512;
const MAX_MASK_JOBS = 16_384;
const WORKGROUP_SIZE = 8;

/**
 * Packs small colour bakes into shared texture pages and multiplies mask
 * chains into finished slots with compute.
 *
 * Source slots, handed out by `reserve`, lie in pages of the canvas format
 * that the caller draws into. Masked slots, returned by `multiplyMasks`, lie
 * in separate rgba8unorm pages, because the canvas format may not support
 * storage writes. A pass that draws into a source page can therefore sample
 * masked slots, but not source slots of that same page.
 *
 * Pages keep their pixels across renders, so a reserved slot holds leftovers
 * until the caller clears or overwrites its rect.
 */
export class ColorBakeAtlas {
	private readonly sampler: GPUSampler;
	private readonly bindGroupLayout: GPUBindGroupLayout;
	private readonly pipeline: GPUComputePipeline;
	private readonly sourcePages: AtlasPage[] = [];
	private readonly maskedPages: AtlasPage[] = [];
	private readonly sourcePageBySlot = new Map<ColorAtlasSlot, AtlasPage>();
	/** One buffer per dispatch of the current submit. `writeBuffer` runs before
	 *  the submitted passes, so two dispatches cannot share one. */
	private readonly jobBuffers: MaskJobBuffer[] = [];
	private usedJobBuffers = 0;

	public constructor(
		private readonly device: GPUDevice,
		private readonly canvasFormat: GPUTextureFormat,
	) {
		this.sampler = device.createSampler({
			label: "Color Bake Atlas Mask Sampler",
			magFilter: "linear",
			minFilter: "linear",
		});
		this.bindGroupLayout = device.createBindGroupLayout({
			label: "Color Bake Atlas Mask Layout",
			entries: [
				{ binding: 0, visibility: GPUShaderStage.COMPUTE, sampler: {} },
				{ binding: 1, visibility: GPUShaderStage.COMPUTE, texture: {} },
				{ binding: 2, visibility: GPUShaderStage.COMPUTE, texture: {} },
				{
					binding: 3,
					visibility: GPUShaderStage.COMPUTE,
					storageTexture: {
						access: "write-only",
						format: MASKED_PAGE_FORMAT,
					},
				},
				{
					binding: 4,
					visibility: GPUShaderStage.COMPUTE,
					buffer: { type: "read-only-storage" },
				},
			],
		});
		this.pipeline = device.createComputePipeline({
			label: "Color Bake Atlas Mask Pipeline",
			layout: device.createPipelineLayout({
				bindGroupLayouts: [this.bindGroupLayout],
			}),
			compute: {
				module: device.createShaderModule({
					label: "Color Bake Atlas Mask Shader",
					code: COLOR_BAKE_ATLAS_MASK_SHADER,
				}),
				entryPoint: "computeMain",
			},
		});
	}

	public get residentGpuBytes(): number {
		let total = this.pageBytes;
		for (const { buffer } of this.jobBuffers) total += buffer.size;
		return total;
	}

	/**
	 * Reserve a slot of whole texels to draw into, valid until
	 * `resetAfterSubmit` or `abort`. Null when a side is empty or over the size
	 * limit, or when the page budget is used up.
	 */
	public reserve(width: number, height: number): ColorAtlasSlot | null {
		if (
			width <= 0 ||
			height <= 0 ||
			width > MAX_ATLAS_SLOT_SIZE ||
			height > MAX_ATLAS_SLOT_SIZE
		) {
			return null;
		}
		const allocated = this.allocateRect(
			this.sourcePages,
			this.canvasFormat,
			// Leaves room for one page of masked slots.
			computePageBytes(MASKED_PAGE_FORMAT),
			width,
			height,
			() => this.createSourcePage(),
		);
		if (!allocated) return null;
		const slot = createSlot(allocated.page, allocated.rect);
		this.sourcePageBySlot.set(slot, allocated.page);
		return slot;
	}

	/**
	 * Multiply each job's mask chain into its slot, in one compute pass, and
	 * return the slot that holds the masked colour, keyed by the source slot.
	 *
	 * A job is missing from the result when it has no mask or more than 16,
	 * when its masks do not share one texture view, when its slot did not come
	 * from `reserve` since the last reset, when no masked page has room, or when
	 * `MAX_MASK_JOBS` jobs came before it. Those stay unmasked.
	 */
	public multiplyMasks(
		encoder: GPUCommandEncoder,
		jobs: readonly AtlasMaskJob[],
	): ReadonlyMap<ColorAtlasSlot, ColorAtlasSlot> {
		const maskedSlots = new Map<ColorAtlasSlot, ColorAtlasSlot>();
		const batches: MaskJobBatch[] = [];
		for (const job of jobs) {
			if (maskedSlots.size >= MAX_MASK_JOBS) break;
			const sourcePage = this.sourcePageBySlot.get(job.slot);
			const maskView = findSharedMaskView(job.masks);
			if (!sourcePage || !maskView) continue;
			const allocated = this.allocateRect(
				this.maskedPages,
				MASKED_PAGE_FORMAT,
				0,
				job.slot.rect.width,
				job.slot.rect.height,
				() => this.createMaskedPage(),
			);
			if (!allocated) continue;

			const { page: maskedPage, rect: output } = allocated;
			let batch = batches.find(
				(candidate) =>
					candidate.sourcePage === sourcePage &&
					candidate.maskView === maskView &&
					candidate.maskedPage === maskedPage,
			);
			if (!batch) {
				batch = { sourcePage, maskView, maskedPage, jobs: [] };
				batches.push(batch);
			}
			batch.jobs.push({ job, output });
			maskedSlots.set(job.slot, createSlot(maskedPage, output));
		}
		if (batches.length === 0) return maskedSlots;

		const pass = encoder.beginComputePass({
			label: `Color Bake Atlas Masks [${maskedSlots.size}]`,
		});
		pass.setPipeline(this.pipeline);
		for (const batch of batches) this.dispatchBatch(pass, batch);
		pass.end();
		return maskedSlots;
	}

	/**
	 * Free every slot once the commands that use them are submitted. Pages stay
	 * allocated for the next render unless `releasePages` is set.
	 */
	public resetAfterSubmit(options?: { readonly releasePages?: boolean }): void {
		this.freeSlots();
		if (options?.releasePages) this.destroyResources();
	}

	/** Free every slot of a render whose commands are never submitted. */
	public abort(): void {
		this.freeSlots();
	}

	public destroy(): void {
		this.freeSlots();
		this.destroyResources();
	}

	private freeSlots(): void {
		this.sourcePageBySlot.clear();
		this.usedJobBuffers = 0;
		for (const page of [...this.sourcePages, ...this.maskedPages]) {
			page.allocator = new MaskAtlasAllocator(PAGE_SIZE, PAGE_SIZE);
		}
	}

	private destroyResources(): void {
		for (const { texture } of [...this.sourcePages, ...this.maskedPages]) {
			texture.destroy();
		}
		this.sourcePages.length = 0;
		this.maskedPages.length = 0;
		for (const { buffer } of this.jobBuffers) buffer.destroy();
		this.jobBuffers.length = 0;
	}

	private get pageBytes(): number {
		return (
			this.sourcePages.length * computePageBytes(this.canvasFormat) +
			this.maskedPages.length * computePageBytes(MASKED_PAGE_FORMAT)
		);
	}

	/** Allocate from the first page with room, adding a page of `format` while the
	 *  shared budget allows it. */
	private allocateRect(
		pages: AtlasPage[],
		format: GPUTextureFormat,
		/** Bytes of the budget to leave for other pages. */
		reservedBytes: number,
		width: number,
		height: number,
		createPage: () => AtlasPage,
	): { page: AtlasPage; rect: TexelRect } | null {
		for (const page of pages) {
			const rect = page.allocator.allocate(width, height);
			if (rect) return { page, rect };
		}
		if (
			this.pageBytes + reservedBytes + computePageBytes(format) >
			COLOR_ATLAS_BUDGET_BYTES
		) {
			return null;
		}
		const page = createPage();
		pages.push(page);
		const rect = page.allocator.allocate(width, height);
		return rect && { page, rect };
	}

	private createSourcePage(): AtlasPage {
		return this.createPage(
			"Color Bake Atlas Page",
			this.canvasFormat,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_DST,
		);
	}

	private createMaskedPage(): AtlasPage {
		return this.createPage(
			"Color Bake Atlas Masked Page",
			MASKED_PAGE_FORMAT,
			GPUTextureUsage.STORAGE_BINDING |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC,
		);
	}

	private createPage(
		label: string,
		format: GPUTextureFormat,
		usage: GPUTextureUsageFlags,
	): AtlasPage {
		const texture = this.device.createTexture({
			label,
			size: [PAGE_SIZE, PAGE_SIZE],
			format,
			usage,
		});
		return {
			texture,
			view: texture.createView(),
			allocator: new MaskAtlasAllocator(PAGE_SIZE, PAGE_SIZE),
		};
	}

	private dispatchBatch(
		pass: GPUComputePassEncoder,
		batch: MaskJobBatch,
	): void {
		const { buffer, data } = this.acquireJobBuffer(batch.jobs.length);
		const floatCount = batch.jobs.length * MASK_JOB_F32_COUNT;
		data.fill(0, 0, floatCount);
		let maxWidth = 0;
		let maxHeight = 0;
		for (const [index, { job, output }] of batch.jobs.entries()) {
			writeMaskJob(data, index * MASK_JOB_F32_COUNT, job, output);
			maxWidth = Math.max(maxWidth, output.width);
			maxHeight = Math.max(maxHeight, output.height);
		}
		this.device.queue.writeBuffer(buffer, 0, data.subarray(0, floatCount));

		pass.setBindGroup(
			0,
			this.device.createBindGroup({
				label: "Color Bake Atlas Mask BindGroup",
				layout: this.bindGroupLayout,
				entries: [
					{ binding: 0, resource: this.sampler },
					{ binding: 1, resource: batch.sourcePage.view },
					{ binding: 2, resource: batch.maskView },
					{ binding: 3, resource: batch.maskedPage.view },
					{ binding: 4, resource: { buffer } },
				],
			}),
		);
		pass.dispatchWorkgroups(
			Math.ceil(maxWidth / WORKGROUP_SIZE),
			Math.ceil(maxHeight / WORKGROUP_SIZE),
			batch.jobs.length,
		);
	}

	private acquireJobBuffer(jobCount: number): MaskJobBuffer {
		const index = this.usedJobBuffers++;
		const current = this.jobBuffers[index];
		const floatCount = jobCount * MASK_JOB_F32_COUNT;
		if (current && current.data.length >= floatCount) return current;

		// The current submit has not used this buffer yet, so it can go now.
		current?.buffer.destroy();
		const data = new Float32Array(
			Math.max(floatCount, (current?.data.length ?? 0) * 2),
		);
		const grown = {
			buffer: this.device.createBuffer({
				label: `Color Bake Atlas Mask Jobs [${index}]`,
				size: data.byteLength,
				usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			}),
			data,
		};
		this.jobBuffers[index] = grown;
		return grown;
	}
}

function computePageBytes(format: GPUTextureFormat): number {
	return PAGE_SIZE * PAGE_SIZE * getBytesPerTexel(format);
}

function createSlot(page: AtlasPage, rect: TexelRect): ColorAtlasSlot {
	return {
		texture: page.texture,
		rect,
		uvRect: {
			minU: rect.x / PAGE_SIZE,
			minV: rect.y / PAGE_SIZE,
			maxU: (rect.x + rect.width) / PAGE_SIZE,
			maxV: (rect.y + rect.height) / PAGE_SIZE,
		},
	};
}

/** The view every mask samples, or null when one dispatch cannot run the chain. */
function findSharedMaskView(
	masks: readonly MaskChainSlot[],
): GPUTextureView | null {
	if (masks.length === 0 || masks.length > ATLAS_MASK_SLOTS) return null;
	const maskView = masks[0].textureView;
	return masks.every((mask) => mask.textureView === maskView) ? maskView : null;
}

/** Write one `MaskJob` of the mask shader. The target floats must be zero. */
function writeMaskJob(
	data: Float32Array,
	offset: number,
	{ slot, worldBounds, masks }: AtlasMaskJob,
	output: TexelRect,
): void {
	const maskBoundsOffset = offset + 16;
	const maskRectOffset = maskBoundsOffset + ATLAS_MASK_SLOTS * 4;
	const invertOffset = maskRectOffset + ATLAS_MASK_SLOTS * 4;
	writeRect(data, offset, slot.rect);
	writeRect(data, offset + 4, output);
	writeBounds(data, offset + 8, worldBounds);
	data[offset + 12] = masks.length;
	for (const [i, mask] of masks.entries()) {
		writeBounds(data, maskBoundsOffset + i * 4, mask.bounds);
		if (mask.atlasRect) writeRect(data, maskRectOffset + i * 4, mask.atlasRect);
		data[invertOffset + i] = mask.inverted ? 1 : 0;
	}
}

function writeRect(data: Float32Array, offset: number, rect: TexelRect): void {
	data[offset] = rect.x;
	data[offset + 1] = rect.y;
	data[offset + 2] = rect.width;
	data[offset + 3] = rect.height;
}

function writeBounds(
	data: Float32Array,
	offset: number,
	bounds: BoundingBox,
): void {
	data[offset] = bounds.minX;
	data[offset + 1] = bounds.minY;
	data[offset + 2] = bounds.maxX;
	data[offset + 3] = bounds.maxY;
}

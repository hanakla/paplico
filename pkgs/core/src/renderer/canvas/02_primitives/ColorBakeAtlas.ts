import { COLOR_ATLAS_BUDGET_BYTES } from "../00_gpu/gpuCacheBudget";
import { MaskAtlasAllocator } from "../00_gpu/MaskAtlasAllocator";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { BlitUVRect } from "../00_gpu/RenderSurface";
import { getBytesPerTexel } from "../00_gpu/TexturePool";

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

interface AtlasPage {
	readonly texture: GPUTexture;
	allocator: MaskAtlasAllocator;
}

const PAGE_SIZE = 2048;
/** Longest side of a slot. */
export const MAX_ATLAS_SLOT_SIZE = 512;

/**
 * Packs small colour bakes into shared texture pages.
 *
 * Slots, handed out by `reserve`, lie in pages of the canvas format that the
 * caller draws into. A pass that draws into a page cannot sample slots of that
 * same page.
 *
 * Pages keep their pixels across renders, so a reserved slot holds leftovers
 * until the caller clears or overwrites its rect.
 */
export class ColorBakeAtlas {
	private readonly pages: AtlasPage[] = [];

	public constructor(
		private readonly device: GPUDevice,
		private readonly canvasFormat: GPUTextureFormat,
	) {}

	public get residentGpuBytes(): number {
		return this.pages.length * this.bytesPerPage;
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
		for (const page of this.pages) {
			const rect = page.allocator.allocate(width, height);
			if (rect) return createSlot(page, rect);
		}
		if (this.residentGpuBytes + this.bytesPerPage > COLOR_ATLAS_BUDGET_BYTES) {
			return null;
		}
		const page = this.createPage();
		this.pages.push(page);
		const rect = page.allocator.allocate(width, height);
		return rect && createSlot(page, rect);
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
		for (const page of this.pages) {
			page.allocator = new MaskAtlasAllocator(PAGE_SIZE, PAGE_SIZE);
		}
	}

	private destroyResources(): void {
		for (const { texture } of this.pages) texture.destroy();
		this.pages.length = 0;
	}

	private get bytesPerPage(): number {
		return PAGE_SIZE * PAGE_SIZE * getBytesPerTexel(this.canvasFormat);
	}

	private createPage(): AtlasPage {
		return {
			texture: this.device.createTexture({
				label: "Color Bake Atlas Page",
				size: [PAGE_SIZE, PAGE_SIZE],
				format: this.canvasFormat,
				usage:
					GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			}),
			allocator: new MaskAtlasAllocator(PAGE_SIZE, PAGE_SIZE),
		};
	}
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

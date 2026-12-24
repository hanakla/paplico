import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoundingBox } from "../../../schema";
import type { MaskChainSlot } from "./blit";
import {
	type ColorAtlasSlot,
	ColorBakeAtlas,
	MAX_ATLAS_SLOT_SIZE,
} from "./ColorBakeAtlas";

const SLOTS_PER_FULL_PAGE = (2_048 / MAX_ATLAS_SLOT_SIZE) ** 2;
const MAX_SOURCE_PAGES = 9;

const WORLD_BOUNDS: BoundingBox = {
	minX: 0,
	minY: 0,
	maxX: 8,
	maxY: 8,
	width: 8,
	height: 8,
};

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
	g.GPUTextureUsage ??= {
		COPY_SRC: 1,
		COPY_DST: 2,
		TEXTURE_BINDING: 4,
		STORAGE_BINDING: 8,
		RENDER_ATTACHMENT: 16,
	};
});

describe("02_primitives/ColorBakeAtlas packing", () => {
	let device: ReturnType<typeof createMockDevice>;
	let atlas: ColorBakeAtlas;

	beforeEach(() => {
		device = createMockDevice();
		atlas = new ColorBakeAtlas(device.device, "bgra8unorm");
	});

	it("should keep slots of mixed sizes inside their page without overlap", () => {
		const slots: ColorAtlasSlot[] = [];
		for (let i = 0; i < 200; i++) {
			slots.push(
				reserveSlot(atlas, 1 + ((i * 37) % 256), 1 + ((i * 91) % 256)),
			);
		}

		for (const [i, { rect, texture }] of slots.entries()) {
			expect(rect.width).toBe(1 + ((i * 37) % 256));
			expect(rect.height).toBe(1 + ((i * 91) % 256));
			expect(rect.x).toBeGreaterThanOrEqual(0);
			expect(rect.y).toBeGreaterThanOrEqual(0);
			expect(rect.x + rect.width).toBeLessThanOrEqual(texture.width);
			expect(rect.y + rect.height).toBeLessThanOrEqual(texture.height);
			for (const other of slots.slice(i + 1)) {
				expect(slotsOverlap(slots[i], other)).toBe(false);
			}
		}
	});

	it("should return the page UV of the whole rect", () => {
		reserveSlot(atlas, 100, 50);
		const { rect, uvRect, texture } = reserveSlot(atlas, 30, 20);

		expect(uvRect.minU * texture.width).toBeCloseTo(rect.x);
		expect(uvRect.minV * texture.height).toBeCloseTo(rect.y);
		expect(uvRect.maxU * texture.width).toBeCloseTo(rect.x + 30);
		expect(uvRect.maxV * texture.height).toBeCloseTo(rect.y + 20);
	});

	it("should refuse sizes that are empty or over the limit without creating a page", () => {
		expect(atlas.reserve(0, 10)).toBeNull();
		expect(atlas.reserve(10, 0)).toBeNull();
		expect(atlas.reserve(MAX_ATLAS_SLOT_SIZE + 1, 10)).toBeNull();
		expect(atlas.reserve(10, MAX_ATLAS_SLOT_SIZE + 1)).toBeNull();
		expect(device.textures).toHaveLength(0);

		expect(
			atlas.reserve(MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE),
		).not.toBeNull();
	});

	it("should add pages as they fill up and return null once the budget is used up", () => {
		const pages = new Set<GPUTexture>();
		for (let i = 0; i < SLOTS_PER_FULL_PAGE * MAX_SOURCE_PAGES; i++) {
			pages.add(
				reserveSlot(atlas, MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE).texture,
			);
		}

		expect(pages.size).toBe(MAX_SOURCE_PAGES);
		expect(atlas.reserve(MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE)).toBeNull();
	});

	it("should count the pages of an HDR canvas with twice the bytes", () => {
		const hdrAtlas = new ColorBakeAtlas(device.device, "rgba16float");
		reserveSlot(hdrAtlas, 16, 16);
		expect(hdrAtlas.residentGpuBytes).toBe(2048 * 2048 * 8);
	});

	it("should hand out the same page again after resetAfterSubmit and after abort", () => {
		const first = reserveSlot(atlas, MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE);
		atlas.resetAfterSubmit();
		const second = reserveSlot(atlas, MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE);
		atlas.abort();
		const third = reserveSlot(atlas, MAX_ATLAS_SLOT_SIZE, MAX_ATLAS_SLOT_SIZE);

		expect(second.texture).toBe(first.texture);
		expect(second.rect).toEqual(first.rect);
		expect(third.texture).toBe(first.texture);
		expect(third.rect).toEqual(first.rect);
		expect(device.textures).toHaveLength(1);
	});

	it("should destroy its pages when asked to release them", () => {
		reserveSlot(atlas, 16, 16);
		expect(atlas.residentGpuBytes).toBe(2048 * 2048 * 4);

		atlas.resetAfterSubmit({ releasePages: true });

		expect(device.textures[0].destroy).toHaveBeenCalledOnce();
		expect(atlas.residentGpuBytes).toBe(0);
		expect(atlas.reserve(16, 16)).not.toBeNull();
		expect(device.textures).toHaveLength(2);
	});

	it("should leave out jobs one dispatch cannot run and open no pass for them", () => {
		const staleSlot = reserveSlot(atlas, 8, 8);
		atlas.resetAfterSubmit();
		const slot = reserveSlot(atlas, 8, 8);
		const mask = createMask({} as GPUTextureView);
		const beginComputePass = vi.fn();
		const encoder = { beginComputePass } as unknown as GPUCommandEncoder;

		const masked = atlas.multiplyMasks(encoder, [
			{ slot, worldBounds: WORLD_BOUNDS, masks: [] },
			{ slot, worldBounds: WORLD_BOUNDS, masks: Array(17).fill(mask) },
			{
				slot,
				worldBounds: WORLD_BOUNDS,
				masks: [mask, createMask({} as GPUTextureView)],
			},
			{ slot: staleSlot, worldBounds: WORLD_BOUNDS, masks: [mask] },
		]);

		expect(masked.size).toBe(0);
		expect(beginComputePass).not.toHaveBeenCalled();
	});
});

function reserveSlot(
	atlas: ColorBakeAtlas,
	width: number,
	height: number,
): ColorAtlasSlot {
	const slot = atlas.reserve(width, height);
	if (!slot) throw new Error(`No room for a ${width}x${height} slot`);
	return slot;
}

function slotsOverlap(a: ColorAtlasSlot, b: ColorAtlasSlot): boolean {
	return (
		a.texture === b.texture &&
		a.rect.x < b.rect.x + b.rect.width &&
		b.rect.x < a.rect.x + a.rect.width &&
		a.rect.y < b.rect.y + b.rect.height &&
		b.rect.y < a.rect.y + a.rect.height
	);
}

function createMask(textureView: GPUTextureView): MaskChainSlot {
	return { textureView, bounds: WORLD_BOUNDS };
}

function createMockDevice() {
	const textures: { destroy: ReturnType<typeof vi.fn> }[] = [];
	const device = {
		createSampler: () => ({}),
		createBindGroupLayout: () => ({}),
		createPipelineLayout: () => ({}),
		createShaderModule: () => ({}),
		createComputePipeline: () => ({}),
		createTexture: ({ size }: { size: [number, number] }) => {
			const texture = {
				width: size[0],
				height: size[1],
				createView: () => ({}),
				destroy: vi.fn(),
			};
			textures.push(texture);
			return texture;
		},
	} as unknown as GPUDevice;
	return { device, textures };
}

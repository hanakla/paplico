import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Filter } from "../../../schema";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { TexturePool } from "../00_gpu/TexturePool";
import { createFilterTextures } from "../01_caches/filterTextures";
import {
	croppedBakeReach,
	type Filter2DHandler,
	type Filter2DPassBindings,
	FilterRenderer,
	type FilterRenderRequirements,
	resolveRenderConfigure,
} from "./FilterRenderer";

interface TextureCopy {
	readonly from: GPUTexture;
	readonly fromOrigin: unknown;
	readonly to: GPUTexture;
	readonly toOrigin: unknown;
	readonly size: unknown;
}

describe("FilterRenderer", () => {
	let renderer: FilterRenderer;
	let copies: TextureCopy[];
	let encoder: GPUCommandEncoder;
	const bufferArena = {} as BufferArena;
	const texturePool = {} as TexturePool;
	let source: GPUTexture;

	beforeEach(() => {
		renderer = new FilterRenderer(createMockDevice());
		copies = [];
		encoder = createMockEncoder(copies);
		source = createMockTexture(64, 64);
	});

	describe("applyFilters", () => {
		it("should strip the padding at the texel where the content starts", () => {
			const passes = registerFilter(renderer, "blur");

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur")],
				{
					dpiScale: 2,
					contentBounds: {
						width: 10,
						height: 5,
						texelOffset: { x: 3.25, y: 7.5 },
					},
				},
			);

			const [{ sourceTexture, targetTexture, ...bindings }] = passes;
			expect(copies).toEqual([
				{
					from: source,
					fromOrigin: { x: 3, y: 7 },
					to: sourceTexture,
					toOrigin: undefined,
					size: { width: 20, height: 10 },
				},
				{
					from: targetTexture,
					fromOrigin: undefined,
					to: source,
					toOrigin: { x: 3, y: 7 },
					size: { width: 20, height: 10 },
				},
			]);
			expect(bindings).toMatchObject({
				sceneInfo: { textureSize: { width: 20, height: 10 }, dpiScale: 2 },
				sourceWorldSize: { width: 10, height: 5 },
				sourceContentOffset: { x: 0.25, y: 0.5 },
			});
		});

		it("should centre content without an offset", () => {
			const passes = registerFilter(renderer, "blur");

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur")],
				{
					dpiScale: 1,
					contentBounds: { width: 21, height: 10 },
				},
			);

			expect(copies[0].fromOrigin).toEqual({ x: 21, y: 27 });
			expect(passes[0].sourceContentOffset).toEqual({ x: 0.5, y: 0 });
		});

		it("should keep the padding when every filter is crop-safe and the space is known", () => {
			const passes = registerFilter(renderer, "blur", { cropSafe: true });

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur")],
				{
					dpiScale: 2,
					contentBounds: {
						width: 10,
						height: 5,
						texelOffset: { x: 3, y: 7 },
					},
					coordinateSpace: {
						worldSize: { width: 40, height: 40 },
						sourceOffset: { x: 0, y: 0 },
					},
				},
			);

			expect(passes[0]).toMatchObject({
				sourceTexture: source,
				sceneInfo: { textureSize: { width: 64, height: 64 } },
				sourceWorldSize: { width: 32, height: 32 },
				sourceContentOffset: { x: 3, y: 7 },
			});
		});

		it("should read each pass from the one before it and end in the source", () => {
			const passes = registerFilter(renderer, "blur");
			const filters = [1, 2, 3].map(() => createFilter("blur"));

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				filters,
				{
					dpiScale: 1,
				},
			);

			expect(passes[0].sourceTexture).toBe(source);
			expect(passes[1].sourceTexture).toBe(passes[0].targetTexture);
			expect(passes[1].targetTexture).toBe(source);
			expect(passes[2].sourceTexture).toBe(source);
			expect(copies).toMatchObject([
				{ from: passes[2].targetTexture, to: source },
			]);
		});

		it("should not write into a source that is also the sharp backdrop", () => {
			const passes = registerFilter(renderer, "blur");

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur"), createFilter("blur")],
				{ dpiScale: 1, backdropBlur: () => null },
			);

			expect(passes[1].targetTexture).not.toBe(source);
			expect(passes[1].targetTexture).not.toBe(passes[1].sourceTexture);
		});

		it("should skip disabled filters and filters that replace the element", () => {
			const passes = registerFilter(renderer, "blur");
			const solid = vi.fn();
			renderer.registerHandler("extrude", {
				...createHandler(solid),
				replacesElementRender: () => true,
			});

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[{ ...createFilter("blur"), enabled: false }, createFilter("extrude")],
				{ dpiScale: 1 },
			);

			expect(passes).toHaveLength(0);
			expect(solid).not.toHaveBeenCalled();
			expect(copies).toHaveLength(0);
		});

		it("should copy the input for SourceGraphic before the first pass", () => {
			const order: string[] = [];
			const passes: Filter2DPassBindings[] = [];
			renderer.registerHandler(
				"blur",
				createHandler(() => order.push("pass")),
			);
			renderer.registerHandler(
				"merge",
				createHandler((bindings) => passes.push(bindings), {
					needsSourceGraphic: true,
				}),
			);
			vi.mocked(encoder.copyTextureToTexture).mockImplementation((from, to) => {
				order.push(from.texture === source ? "copy input" : "copy result");
				copies.push(readCopy(from, to));
			});

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur"), createFilter("merge")],
				{ dpiScale: 1 },
			);

			expect(order).toEqual(["copy input", "pass"]);
			expect(passes[0].sourceGraphicTexture).toBe(copies[0].to);
		});

		it("should hand the mask only to filters that read the backdrop", () => {
			const plain = registerFilter(renderer, "blur");
			const glass = registerFilter(renderer, "glass", { needsBackdrop: true });
			const maskTexture = createMockTexture(64, 64);

			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				source,
				[createFilter("blur"), createFilter("glass")],
				{ dpiScale: 1, maskTexture },
			);

			expect(plain[0].maskTexture).toBeUndefined();
			expect(glass[0].maskTexture).toBe(maskTexture);
		});
	});

	it("should keep an evicted pair alive until the commands were submitted", () => {
		const passes = registerFilter(renderer, "blur");
		const filters = [createFilter("blur")];
		renderer.beginFrame();
		for (let size = 1; size <= 48; size++) {
			renderer.applyFilters(
				encoder,
				bufferArena,
				texturePool,
				createMockTexture(size, 1),
				filters,
				{
					dpiScale: 1,
				},
			);
		}
		renderer.beginFrame();
		renderer.applyFilters(
			encoder,
			bufferArena,
			texturePool,
			createMockTexture(49, 1),
			filters,
			{
				dpiScale: 1,
			},
		);

		const evicted = passes[0].targetTexture;
		expect(evicted.destroy).not.toHaveBeenCalled();
		renderer.afterSubmit();
		expect(evicted.destroy).toHaveBeenCalledTimes(1);
	});

	it("should give each filter of an element textures of its own to keep", () => {
		const passes = registerFilter(renderer, "blur");
		const textures = createFilterTextures();

		renderer.applyFilters(
			encoder,
			bufferArena,
			texturePool,
			source,
			[createFilter("blur"), { ...createFilter("blur"), uid: "second" }],
			{ dpiScale: 1, keptFor: { elementId: "el-a", textures } },
		);

		const owners = passes.map(({ keptTextures }) => keptTextures?.owner ?? "");
		expect(new Set(owners).size).toBe(2);
		for (const owner of owners) expect(owner).toMatch(/^el-a::/);
	});
});

describe("resolveRenderConfigure", () => {
	it("should send a 2D filter with applyToBackdrop to the backdrop", () => {
		const filter = { ...createFilter("blur"), applyToBackdrop: true };
		const handler = createHandler(() => {});

		expect(resolveRenderConfigure(handler, filter).needsBackdrop).toBe(true);
		expect(
			resolveRenderConfigure(
				{ ...handler, replacesElementRender: () => true },
				filter,
			).needsBackdrop,
		).toBe(false);
	});
});

describe("croppedBakeReach", () => {
	it("should add up the reach of the chain, or refuse an unsafe filter", () => {
		const renderer = new FilterRenderer(createMockDevice());
		renderer.registerHandler("blur", {
			...createHandler(() => {}, { cropSafe: true }),
			getBackdropFootprint: () => 4,
		});
		renderer.registerHandler(
			"noise",
			createHandler(() => {}),
		);
		const size = { width: 10, height: 10 };
		const blurs = [createFilter("blur"), createFilter("blur")];

		expect(croppedBakeReach(renderer, blurs, size)).toBe(8);
		expect(
			croppedBakeReach(renderer, [...blurs, createFilter("noise")], size),
		).toBeNull();
	});
});

function registerFilter(
	renderer: FilterRenderer,
	processor: string,
	requirements?: Partial<FilterRenderRequirements>,
): Filter2DPassBindings[] {
	const passes: Filter2DPassBindings[] = [];
	renderer.registerHandler(
		processor,
		createHandler((bindings) => passes.push(bindings), requirements),
	);
	return passes;
}

function createHandler(
	postProcess: (bindings: Filter2DPassBindings) => void,
	requirements: Partial<FilterRenderRequirements> = {},
): Filter2DHandler {
	return {
		initialize: async () => {},
		onScaleFilter: (filter) => filter,
		getExpansionMargin: () => 0,
		getDetailDensity: () => Number.POSITIVE_INFINITY,
		getBackdropFootprint: () => 0,
		getRenderConfigure: () => requirements,
		postProcess,
	};
}

function createFilter(processor: string): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

function createMockTexture(width: number, height: number): GPUTexture {
	return {
		width,
		height,
		format: "rgba8unorm",
		destroy: vi.fn(),
	} as unknown as GPUTexture;
}

function createMockDevice(): GPUDevice {
	return {
		createTexture: vi.fn(
			({ size }: { size: { width: number; height: number } }) =>
				createMockTexture(size.width, size.height),
		),
	} as unknown as GPUDevice;
}

function createMockEncoder(copies: TextureCopy[]): GPUCommandEncoder {
	return {
		copyTextureToTexture: vi.fn(
			(
				from: GPUTexelCopyTextureInfo,
				to: GPUTexelCopyTextureInfo,
				size: GPUExtent3D,
			) => {
				copies.push({ ...readCopy(from, to), size });
			},
		),
	} as unknown as GPUCommandEncoder;
}

function readCopy(
	from: GPUTexelCopyTextureInfo,
	to: GPUTexelCopyTextureInfo,
): TextureCopy {
	return {
		from: from.texture,
		fromOrigin: from.origin,
		to: to.texture,
		toOrigin: to.origin,
		size: undefined,
	};
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyArtObject, Filter } from "../../../schema";
import {
	createFakeDevice,
	createFakeTexture,
	createFilter,
	createFilterLookup,
	createResources,
	createSolidPath,
} from "../../../testUtils/solidElements";
import type { BufferArena } from "../00_gpu/BufferArena";
import { MeshLitPass } from "../00_gpu/MeshLitPass";
import type { TexturePool } from "../00_gpu/TexturePool";
import { AppearanceCache } from "../01_caches/AppearanceCache";
import type { BackdropSample } from "../02_primitives/BackdropSnapshot";
import { createGlassPipelines } from "../02_primitives/glass";
import {
	bakeSolid,
	bakeSolidUnderlays,
	closeGlassLayer,
	composeGlassIntoLayer,
	computeGlassBackdropRequest,
	createSolidLayers,
	openGlassLayer,
	releaseStaleUnderlays,
	type SolidBakeResources,
} from "./bakeSolid3D";
import { listSolidFilters, planSolids } from "./planSolid3D";

const VIEWPORT = { x: 0, y: 0, zoom: 1, rotation: 0 };
const NO_UNDERLAYS = { layers: [], fallbackFilters: [] };

describe("bakeSolid3D", () => {
	let device: ReturnType<typeof createFakeDevice>;
	let texturePool: ReturnType<typeof createFakeTexturePool>;
	let encoder: GPUCommandEncoder;
	let bakeResources: SolidBakeResources;
	let cache: AppearanceCache;

	beforeEach(() => {
		device = createFakeDevice();
		texturePool = createFakeTexturePool();
		encoder = createFakeEncoder();
		const gpu = device as unknown as GPUDevice;
		const bufferArena = {
			writeUniform: () => ({ slotIndex: 0, buffer: {} }),
		} as unknown as BufferArena;
		const meshLitPass = new MeshLitPass(gpu, bufferArena, "rgba16float");
		meshLitPass.initialize();
		bakeResources = {
			device: gpu,
			bufferArena,
			texturePool: texturePool as unknown as TexturePool,
			filterRenderer:
				createFilterLookup() as SolidBakeResources["filterRenderer"],
			meshLitPass,
			glassPipelines: createGlassPipelines(gpu, "rgba16float"),
			deferredTextures: [],
		};
		cache = new AppearanceCache();
	});

	const plan = (element: AnyArtObject) =>
		planSolids(
			device as unknown as GPUDevice,
			cache,
			element,
			listSolidFilters(createFilterLookup(), element)[0],
			createResources([element]),
		);
	const bake = (element: AnyArtObject) => {
		const solidPlan = plan(element);
		return {
			solidPlan,
			solids: solidPlan.solids.map((solid) =>
				bakeSolid(bakeResources, encoder, cache, solidPlan, solid, null),
			),
		};
	};

	it("should reuse the bake while the solid stays the same", () => {
		const first = bake(createSolidPath());
		cache.commitRecorded();
		const second = bake(createSolidPath());

		expect(second.solids[0].texture.texture).toBe(
			first.solids[0].texture.texture,
		);
		expect(solidTextures(device)).toHaveLength(1);
	});

	it("should hand over the textures of a bake that it replaces", () => {
		const first = bake(createSolidPath());
		bake(createSolidPath({ rotationDeg: [0, 30, 0] }));

		expect(bakeResources.deferredTextures).toEqual([
			first.solids[0].texture.texture,
		]);
	});

	it("should render again after a recording that was not submitted", () => {
		bake(createSolidPath());
		cache.abortRecorded();
		bake(createSolidPath());

		expect(solidTextures(device)).toHaveLength(2);
	});

	it("should place opaque solids with the opacity of the filter", () => {
		const element = createSolidPath();
		const { solidPlan, solids } = bake({
			...element,
			filters: [{ ...(element.filters?.[0] as Filter), opacity: 0.5 }],
		});
		const [layer] = createSolidLayers(solidPlan, solids);

		expect(solidPlan.isGlass).toBe(false);
		expect(layer.opacity).toBe(0.5);
		expect(layer.surface.placement.bounds).toEqual(solidPlan.bounds);
	});

	it("should request the backdrop blur in texels of the target", () => {
		const glass = plan(createSolidPath({}, [], { refraction: 1.5, blur: 4 }));
		const request = computeGlassBackdropRequest(createFilterLookup(), glass, 2);

		expect(glass.isGlass).toBe(true);
		expect(request?.blurSigma).toBe(8);
		expect(request?.bounds).toEqual(glass.bounds);
	});

	it("should clear a glass layer with the first solid only", () => {
		const { solids } = bake(createSolidPath({}, [], { refraction: 1.5 }));
		const target = {
			texture: createFakeTexture(800, 600),
			viewport: VIEWPORT,
		};
		const layer = openGlassLayer(bakeResources, encoder, target, 1);
		vi.mocked(encoder.beginRenderPass).mockClear();
		composeGlassIntoLayer(
			bakeResources,
			encoder,
			layer,
			solids[0],
			createSample(),
		);
		composeGlassIntoLayer(
			bakeResources,
			encoder,
			layer,
			solids[0],
			createSample(),
		);

		const loadOps = vi
			.mocked(encoder.beginRenderPass)
			.mock.calls.map(([{ colorAttachments }]) =>
				[...colorAttachments].map((attachment) => attachment?.loadOp),
			);
		expect(loadOps).toEqual([["clear"], ["clear"], ["load"], ["load"]]);
	});

	it("should drop a layer beneath the glass once its filter is gone", () => {
		const glass = createSolidPath({}, [], { refraction: 1.5 });
		const shadow = createFilter("test-shadow", {});
		const shaded = { ...glass, filters: [...(glass.filters ?? []), shadow] };
		const { solidPlan, solids } = bake(shaded);
		const { layers } = bakeSolidUnderlays(
			bakeResources,
			encoder,
			cache,
			solidPlan,
			solids,
		);
		const release = (element?: AnyArtObject) =>
			releaseStaleUnderlays(
				cache,
				new Map(element && [[element.id, element]]),
				createFilterLookup(),
			);

		release(shaded);
		expect(layers).toHaveLength(1);
		expect(cache.get(glass.id, shadow.uid)).toBeDefined();
		release(glass);
		expect(cache.get(glass.id, shadow.uid)).toBeUndefined();
	});

	it("should return the textures of a glass layer without a solid", () => {
		const target = {
			texture: createFakeTexture(800, 600),
			viewport: VIEWPORT,
		};
		const layer = openGlassLayer(bakeResources, encoder, target, 2);

		expect(layer.backdropTarget.texture).not.toBe(target.texture);
		expect(
			closeGlassLayer(bakeResources, encoder, layer, NO_UNDERLAYS, 1),
		).toBeNull();
		expect(texturePool.release.mock.calls.map(([texture]) => texture)).toEqual([
			layer.color,
			layer.coverage,
			layer.virtualBackdrop,
		]);
	});
});

function createSample(): BackdropSample {
	const ctl = [1, 1, 0, 0] as const;
	return {
		blurLo: createFakeTexture(800, 600),
		blurLoCtl: ctl,
		blurHi: createFakeTexture(800, 600),
		blurHiCtl: ctl,
		blurMix: 0,
		remap: [0, 0, 1, 1],
		rect: { x: 0, y: 0, width: 800, height: 600 },
	};
}

function solidTextures(device: ReturnType<typeof createFakeDevice>) {
	return device.createTexture.mock.calls.filter(
		([{ label }]) => label === "Solid 3D Color",
	);
}

function createFakeTexturePool() {
	const acquire = vi.fn((width: number, height: number) =>
		createFakeTexture(width, height),
	);
	return { acquire, acquireExact: acquire, release: vi.fn() };
}

function createFakeEncoder(): GPUCommandEncoder {
	return {
		copyTextureToTexture: vi.fn(),
		beginRenderPass: vi.fn((_descriptor: GPURenderPassDescriptor) => ({
			setViewport: vi.fn(),
			setScissorRect: vi.fn(),
			setPipeline: vi.fn(),
			setBindGroup: vi.fn(),
			setVertexBuffer: vi.fn(),
			setIndexBuffer: vi.fn(),
			draw: vi.fn(),
			drawIndexed: vi.fn(),
			end: vi.fn(),
		})),
	} as unknown as GPUCommandEncoder;
}

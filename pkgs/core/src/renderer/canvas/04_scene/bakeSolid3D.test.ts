import { beforeEach, describe, expect, it, vi } from "vitest";
import { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { createIdentityTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	BlendObject,
	CompoundPath,
	ElementTransform,
	Extrude3DParams,
	Filter,
	Group,
	ImageObject,
	Path,
	TextElement,
} from "../../../schema";
import { generateRectangleSegments } from "../../../utils/geometry/generate/shapeSegments";
import { extrude3DFilter } from "../../filters/Extrude3DFilter/Extrude3DFilter";
import { createFilterHandler } from "../../filters/shared/defineFilter";
import { Solid3DPasses } from "../../filters/shared/Solid3DPasses";
import type { Solid3DFilterLookup } from "../../filters/shared/solidCompositing";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { TexturePool } from "../00_gpu/TexturePool";
import { AppearanceCache } from "../01_caches/AppearanceCache";
import type { BackdropSample } from "../02_primitives/BackdropSnapshot";
import {
	bakeSolids,
	closeGlassLayer,
	composeGlassIntoLayer,
	computeGlassBackdropRequest,
	createSolidLayers,
	listSolidFilters,
	openGlassLayer,
	planSolids,
	type SolidResources,
} from "./bakeSolid3D";

const VIEWPORT = { x: 0, y: 0, zoom: 1, rotation: 0 };
const NO_UNDERLAYS = { layers: [], fallbackFilters: [] };
const RED_FILL = createFilter("fill", {
	fill: { type: "solid", color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
});
const PATTERN_FILL = createFilter("fill", {
	fill: { type: "pattern", defId: "dots" },
});

describe("bakeSolid3D", () => {
	let device: ReturnType<typeof createFakeDevice>;
	let texturePool: ReturnType<typeof createFakeTexturePool>;
	let encoder: GPUCommandEncoder;
	let passes: Solid3DPasses;
	let cache: AppearanceCache;

	beforeEach(() => {
		device = createFakeDevice();
		texturePool = createFakeTexturePool();
		encoder = createFakeEncoder();
		passes = new Solid3DPasses(
			device as unknown as GPUDevice,
			{
				writeUniform: () => ({ slotIndex: 0, buffer: {} }),
			} as unknown as BufferArena,
			"rgba16float",
			createFilterLookup(),
		);
		cache = new AppearanceCache();
	});

	const plan = (
		element: AnyArtObject,
		others: readonly AnyArtObject[] = [],
		overrides: Partial<SolidResources> = {},
	) =>
		planSolids(passes, cache, element, listSolidFilters(passes, element)[0], {
			...createResources([element, ...others]),
			...overrides,
		});
	const bake = (element: AnyArtObject, replaced: GPUTexture[] = []) => {
		const solidPlan = plan(element);
		return {
			solidPlan,
			solids: bakeSolids(
				passes,
				encoder,
				texturePool as unknown as TexturePool,
				cache,
				solidPlan,
				new Map(),
				replaced,
			),
		};
	};

	it("should know the projected bounds before anything is rendered", () => {
		const { bounds } = plan(createSolidPath());

		expect(bounds?.width).toBeGreaterThanOrEqual(100);
		expect(solidTextures(device)).toHaveLength(0);
	});

	it("should ask for the flat look only when a plain color is not enough", () => {
		expect(plan(createSolidPath()).albedoBakes).toHaveLength(0);
		const [albedo] = plan(createSolidPath({}, [PATTERN_FILL])).albedoBakes;
		expect(albedo.element.type).toBe("path");
		expect(albedo.surfaceKey.startsWith("path-1::")).toBe(true);
	});

	describe("mesh", () => {
		it("should be reused while only the rotation or the placement changes", () => {
			plan(createSolidPath());
			plan(createSolidPath({ rotationDeg: [0, 45, 0] }));
			plan({ ...createSolidPath(), transform: moveBy(100, 0) });

			expect(meshCount(device)).toBe(1);
		});

		it.each<[string, Partial<Extrude3DParams>]>([
			["depth", { depth: 40 }],
			["bevel", { bevel: { size: 2 } }],
		])("should be rebuilt when the %s changes", (_name, params) => {
			plan(createSolidPath());
			plan(createSolidPath(params));

			expect(meshCount(device)).toBe(2);
		});

		it("should not be built for a disabled filter", () => {
			const element = createSolidPath();
			const [filter] = element.filters as Filter[];

			expect(
				listSolidFilters(passes, {
					...element,
					filters: [{ ...filter, enabled: false }],
				}),
			).toEqual([]);
		});
	});

	it("should place the solid with the transforms of the element and its groups", () => {
		const rest = plan(createSolidPath()).solids[0].bounds;
		const child = { ...createSolidPath(), transform: moveBy(100, 0) };
		const group = createGroup([child.id], { transform: moveBy(50, 20) });
		const [solid] = plan(child, [group], {
			parentGroupMap: new Map([[child.id, group.id]]),
		}).solids;

		expect(solid.quad?.[3].x).toBeCloseTo(rest.minX + 150);
		expect(solid.quad?.[3].y).toBeCloseTo(rest.minY + 20);
		expect(solid.quad?.[1].x).toBeCloseTo(rest.maxX + 150);
		expect(solid.quad?.[1].y).toBeCloseTo(rest.maxY + 20);
	});

	describe("group", () => {
		it("should become one solid that shows its children without the 3D filter", () => {
			const child = createFlatPath("child");
			const group = createGroup([child.id], {
				transform: moveBy(24, -12),
				filters: createSolidPath().filters,
			});
			const { solids, albedoBakes } = plan(group, [child]);

			expect(solids).toHaveLength(1);
			expect(albedoBakes).toHaveLength(1);
			expect(albedoBakes[0].element).toMatchObject({
				type: "group",
				id: group.id,
				childIds: [child.id],
				transform: group.transform,
			});
			expect(albedoBakes[0].element.filters).toBeUndefined();
		});

		it("should keep its own fill in the flat look", () => {
			const child = createFlatPath("child");
			const group = createGroup([child.id], {
				filters: [RED_FILL, ...(createSolidPath().filters ?? [])],
			});

			expect(plan(group, [child]).albedoBakes[0].element.filters).toEqual([
				RED_FILL,
			]);
		});

		it("should give a solid to a group of lines, and none to an empty group", () => {
			const { filters } = createSolidPath();
			const line = {
				...createFlatPath("line", 0, [createStroke(10)]),
				segments: generateRectangleSegments(
					{ x: 0, y: 0 },
					{ x: 40, y: 40 },
				).slice(0, 1),
			};

			expect(
				plan(createGroup([line.id], { filters }), [line]).solids,
			).toHaveLength(1);
			expect(plan(createGroup([], { filters })).solids).toHaveLength(0);
		});
	});

	describe("blend", () => {
		const createBlend = (
			overrides: Partial<BlendObject> = {},
		): BlendObject => ({
			type: "blend",
			id: "blend",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			objectIds: ["a", "b"],
			spacing: { type: "steps", count: 1 },
			placementEasing: { type: "linear" },
			appearanceEasing: { type: "linear" },
			filters: createSolidPath().filters,
			...overrides,
		});
		const keys = [
			createFlatPath(
				"a",
				0,
				createSolidPath({ depth: 10 }, [RED_FILL]).filters,
			),
			createFlatPath(
				"b",
				200,
				createSolidPath({ depth: 50 }, [RED_FILL]).filters,
			),
		];
		const readDepths = (blend: BlendObject) =>
			plan(blend, keys).solids.map(
				({ app }) => (app.paramData.params as Extrude3DParams).depth,
			);

		it("should give every key and every step a solid of its own depth", () => {
			expect(readDepths(createBlend()).sort((a, b) => a - b)).toEqual([
				10, 30, 50,
			]);
		});

		it("should lay the solids over each other in the render order of the keys", () => {
			expect(readDepths(createBlend({ renderOrder: ["b", "a"] }))).toEqual([
				50, 10, 30,
			]);
		});

		it("should become one glass solid when no key has a 3D filter", () => {
			const { filters } = createSolidPath({}, [], { refraction: 1.5 });
			const { solids, albedoBakes } = plan(createBlend({ filters }), [
				createFlatPath("a"),
				createFlatPath("b", 200),
			]);

			expect(solids).toHaveLength(1);
			expect(albedoBakes[0].element.type).toBe("blend");
			expect(albedoBakes[0].element.filters ?? []).toEqual([]);
		});
	});

	describe("text", () => {
		const text: TextElement = {
			...(createSolidPath() as unknown as TextElement),
			type: "text",
			id: "text",
			x: 10,
			y: 20,
		};

		it("should wait for its outline", () => {
			const { solids, pendingTextIds } = plan(text);

			expect(solids).toHaveLength(0);
			expect([...pendingTextIds]).toEqual(["text"]);
		});

		it("should paint a fill that is no plain color across all glyphs", () => {
			const glyph = createFlatPath("glyph");
			const localBounds = {
				minX: 0,
				minY: 0,
				maxX: 100,
				maxY: 100,
				width: 100,
				height: 100,
			};
			const { solids, albedoBakes } = plan(
				{ ...text, filters: [PATTERN_FILL, ...(text.filters ?? [])] },
				[],
				{ textOutlines: new Map([["text", { paths: [glyph], localBounds }]]) },
			);

			expect(solids).toHaveLength(1);
			expect(albedoBakes[0].element).toMatchObject({
				type: "path",
				filters: [PATTERN_FILL],
			});
		});
	});

	it("should make a slab of an image", () => {
		const image: ImageObject = {
			type: "image",
			id: "image",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			resourceUid: "file",
			x: 0,
			y: 0,
			width: 40,
			height: 40,
			filters: createSolidPath().filters,
		};

		expect(plan(image).solids).toHaveLength(1);
	});

	it("should combine the sources of a compound path", () => {
		const compound: CompoundPath = {
			type: "compound-path",
			id: "compound",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			sources: [
				{ id: "a", op: "union" },
				{ id: "b", op: "union" },
			],
			filters: createSolidPath().filters,
		};
		const { solids } = plan(compound, [
			createFlatPath("a"),
			createFlatPath("b", 50),
		]);

		expect(solids).toHaveLength(1);
		expect(solids[0].bounds.width).toBeGreaterThanOrEqual(150);
	});

	it("should paint the stroke of a path onto its solid", () => {
		const stroke = createStroke(10);
		const { albedoBakes, bounds } = plan(
			createSolidPath({}, [RED_FILL, stroke]),
		);

		expect(albedoBakes[0].element.filters).toEqual([RED_FILL, stroke]);
		expect(bounds?.width).toBeGreaterThanOrEqual(110);
	});

	it("should reuse the bake while the solid stays the same", () => {
		const first = bake(createSolidPath());
		passes.afterSubmit();
		const second = bake(createSolidPath());

		expect(second.solids[0].texture.texture).toBe(
			first.solids[0].texture.texture,
		);
		expect(solidTextures(device)).toHaveLength(1);
	});

	it("should hand over the textures of a bake that it replaces", () => {
		const first = bake(createSolidPath());
		const replaced: GPUTexture[] = [];
		bake(createSolidPath({ rotationDeg: [0, 30, 0] }), replaced);

		expect(replaced).toEqual([first.solids[0].texture.texture]);
	});

	it("should render again after a recording that was not submitted", () => {
		bake(createSolidPath());
		passes.abort();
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
		const request = computeGlassBackdropRequest(passes, glass, 2);

		expect(glass.isGlass).toBe(true);
		expect(request?.blurSigma).toBe(8);
		expect(request?.bounds).toEqual(glass.bounds);
	});

	it("should plan glass of another opacity apart", () => {
		const element = createSolidPath({}, [], { refraction: 1.5 });
		const [glass] = listSolidFilters(passes, element);
		const same = { ...glass, uid: "same" };
		const faint = { ...glass, uid: "faint", opacity: 0.5 };
		const stacked = { ...element, filters: [glass, same, faint] };

		const listed = listSolidFilters(passes, stacked);

		expect(listed.map(({ uid }) => uid)).toEqual([glass.uid, "faint"]);
		expect(
			listed.map((filter) =>
				planSolids(
					passes,
					cache,
					stacked,
					filter,
					createResources([stacked]),
				).solids.map(({ app }) => app.uid),
			),
		).toEqual([[glass.uid, "same"], ["faint"]]);
	});

	it("should clear a glass layer with the first solid only", () => {
		const { solids } = bake(createSolidPath({}, [], { refraction: 1.5 }));
		const target = {
			texture: createFakeTexture(800, 600),
			viewport: VIEWPORT,
		};
		const layer = openGlassLayer(
			passes,
			encoder,
			texturePool as unknown as TexturePool,
			target,
			1,
		);
		vi.mocked(encoder.beginRenderPass).mockClear();
		composeGlassIntoLayer(passes, encoder, layer, solids[0], createSample());
		composeGlassIntoLayer(passes, encoder, layer, solids[0], createSample());

		const loadOps = vi
			.mocked(encoder.beginRenderPass)
			.mock.calls.map(([{ colorAttachments }]) =>
				[...colorAttachments].map((attachment) => attachment?.loadOp),
			);
		expect(loadOps).toEqual([["clear"], ["clear"], ["load"], ["load"]]);
	});

	it("should return the textures of a glass layer without a solid", () => {
		const pool = texturePool as unknown as TexturePool;
		const target = {
			texture: createFakeTexture(800, 600),
			viewport: VIEWPORT,
		};
		const layer = openGlassLayer(passes, encoder, pool, target, 2);

		expect(layer.backdropTarget.texture).not.toBe(target.texture);
		expect(
			closeGlassLayer(passes, encoder, pool, layer, NO_UNDERLAYS, 1),
		).toBeNull();
		expect(texturePool.release.mock.calls.map(([texture]) => texture)).toEqual([
			layer.color,
			layer.coverage,
			layer.virtualBackdrop,
		]);
	});
});

function createSolidPath(
	params: Partial<Extrude3DParams> = {},
	flatFilters: Filter[] = [],
	material: Partial<Extrude3DParams["material"]> = {},
): Path {
	return {
		type: "path",
		id: "path-1",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: generateRectangleSegments({ x: -50, y: -50 }, { x: 50, y: 50 }),
		filters: [
			...flatFilters,
			createFilter("extrude3d", {
				depth: 20,
				rotationDeg: [0, 0, 0],
				perspective: 0,
				...params,
				material: { shading: "flat", lightDir: [0, 0, 1], ...material },
			}),
		],
	};
}

/** A square path of 100 units without a 3D filter. */
function createFlatPath(
	id: string,
	offsetX = 0,
	filters: Path["filters"] = [RED_FILL],
): Path {
	return {
		...createSolidPath(),
		id,
		segments: generateRectangleSegments(
			{ x: offsetX - 50, y: -50 },
			{ x: offsetX + 50, y: 50 },
		),
		filters,
	};
}

function createGroup(childIds: string[], overrides: Partial<Group>): Group {
	return {
		type: "group",
		id: "group",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		childIds,
		...overrides,
	};
}

function createStroke(size: number): Filter {
	return createFilter("stroke", {
		strokeColor: {
			type: "solid",
			color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
		},
		brushSettings: {
			version: 2,
			engine: "geometric",
			strokeOpacity: 1,
			paintMode: "buildup",
			properties: { size: { base: size } },
			randomSeed: 0,
		},
	});
}

function moveBy(x: number, y: number): ElementTransform {
	return { ...createIdentityTransform(), x, y };
}

function createFilter(processor: string, params: unknown): Filter {
	return {
		uid: `${processor}-1`,
		processor,
		enabled: true,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

function createResources(elements: readonly AnyArtObject[]): SolidResources {
	return {
		elementsMap: new Map(elements.map((element) => [element.id, element])),
		parentGroupMap: new Map(),
		compoundPaths: new CompoundPathCache(),
		filterCapabilities: createFilterLookup(),
		textOutlines: new Map(),
		patterns: new Map(),
		paintHashLookups: { filterCapabilities: createFilterLookup() },
		rasterScale: 1,
	};
}

function createFilterLookup(): Solid3DFilterLookup {
	return {
		getHandler: (processor: string) =>
			processor === "extrude3d"
				? createFilterHandler(extrude3DFilter)
				: undefined,
	} as unknown as Solid3DFilterLookup;
}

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

function meshCount(device: ReturnType<typeof createFakeDevice>): number {
	return device.createBuffer.mock.calls.filter(
		([{ label }]) => label === "Extrude Mesh Vertices",
	).length;
}

function solidTextures(device: ReturnType<typeof createFakeDevice>) {
	return device.createTexture.mock.calls.filter(
		([{ label }]) => label === "Solid 3D Color",
	);
}

function createFakeTexture(width: number, height: number): GPUTexture {
	return {
		width,
		height,
		format: "rgba16float",
		createView: vi.fn(() => ({})),
		destroy: vi.fn(),
	} as unknown as GPUTexture;
}

function createFakeDevice() {
	return {
		createBuffer: vi.fn((_descriptor: GPUBufferDescriptor) => ({
			destroy: vi.fn(),
		})),
		createShaderModule: vi.fn(() => ({
			getCompilationInfo: () => Promise.resolve({ messages: [] }),
		})),
		createBindGroupLayout: vi.fn(() => ({})),
		createPipelineLayout: vi.fn(() => ({})),
		createRenderPipeline: vi.fn(() => ({})),
		createBindGroup: vi.fn(() => ({})),
		createSampler: vi.fn(() => ({})),
		createTexture: vi.fn(({ size }: GPUTextureDescriptor) => {
			const { width, height = 1 } = size as GPUExtent3DDictStrict;
			return createFakeTexture(width, height);
		}),
		queue: { writeBuffer: vi.fn() },
	};
}

function createFakeTexturePool() {
	const acquire = vi.fn((width: number, height: number) =>
		createFakeTexture(width, height),
	);
	return { acquire, acquireExact: acquire, release: vi.fn() };
}

function createFakeEncoder(): GPUCommandEncoder {
	return {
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

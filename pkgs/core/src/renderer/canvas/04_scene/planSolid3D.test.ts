import { beforeEach, describe, expect, it } from "vitest";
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
import {
	createFakeDevice,
	createFilter,
	createFilterLookup,
	createResources,
	createSolidPath,
} from "../../../testUtils/solidElements";
import { generateRectangleSegments } from "../../../utils/geometry/generate/shapeSegments";
import { AppearanceCache } from "../01_caches/AppearanceCache";
import {
	listSolidFilters,
	planSolids,
	type SolidResources,
} from "./planSolid3D";

const RED_FILL = createFilter("fill", {
	fill: { type: "solid", color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
});
const PATTERN_FILL = createFilter("fill", {
	fill: { type: "pattern", defId: "dots" },
});

describe("planSolid3D", () => {
	let device: ReturnType<typeof createFakeDevice>;
	let cache: AppearanceCache;

	beforeEach(() => {
		device = createFakeDevice();
		cache = new AppearanceCache();
	});

	const plan = (
		element: AnyArtObject,
		others: readonly AnyArtObject[] = [],
		overrides: Partial<SolidResources> = {},
	) =>
		planSolids(
			device as unknown as GPUDevice,
			cache,
			element,
			listSolidFilters(createFilterLookup(), element)[0],
			{ ...createResources([element, ...others]), ...overrides },
		);
	const planAlbedos = (...args: Parameters<typeof plan>) =>
		plan(...args).solids.flatMap(({ albedo }) => albedo ?? []);
	it("should know the projected bounds before anything is rendered", () => {
		const { bounds } = plan(createSolidPath());

		expect(bounds?.width).toBeGreaterThanOrEqual(100);
		expect(device.createTexture).not.toHaveBeenCalled();
	});

	it("should ask for the flat look only when a plain color is not enough", () => {
		expect(planAlbedos(createSolidPath())).toHaveLength(0);
		const [albedo] = planAlbedos(createSolidPath({}, [PATTERN_FILL]));
		expect(albedo.element.type).toBe("path");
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
				listSolidFilters(createFilterLookup(), {
					...element,
					filters: [{ ...filter, enabled: false }],
				}),
			).toEqual([]);
		});
	});

	it("should place the solid with the transforms of the element and its groups", () => {
		const rest = plan(createSolidPath()).solids[0].projection.bounds;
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
			const { solids } = plan(group, [child]);
			const albedoBakes = planAlbedos(group, [child]);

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

			expect(planAlbedos(group, [child])[0].element.filters).toEqual([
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
			const albedoBakes = planAlbedos(createBlend({ filters }), [
				createFlatPath("a"),
				createFlatPath("b", 200),
			]);

			expect(albedoBakes).toHaveLength(1);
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
			const albedoBakes = planAlbedos(
				{ ...text, filters: [PATTERN_FILL, ...(text.filters ?? [])] },
				[],
				{ textOutlines: new Map([["text", { paths: [glyph], localBounds }]]) },
			);

			expect(albedoBakes).toHaveLength(1);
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
		expect(solids[0].projection.bounds.width).toBeGreaterThanOrEqual(150);
	});

	it("should paint the stroke of a path onto its solid", () => {
		const stroke = createStroke(10);
		const { solids, bounds } = plan(createSolidPath({}, [RED_FILL, stroke]));

		expect(solids[0].albedo?.element.filters).toEqual([RED_FILL, stroke]);
		expect(bounds?.width).toBeGreaterThanOrEqual(110);
	});

	it("should plan glass of another opacity apart", () => {
		const element = createSolidPath({}, [], { refraction: 1.5 });
		const [glass] = listSolidFilters(createFilterLookup(), element);
		const same = { ...glass, uid: "same" };
		const faint = { ...glass, uid: "faint", opacity: 0.5 };
		const stacked = { ...element, filters: [glass, same, faint] };

		const listed = listSolidFilters(createFilterLookup(), stacked);

		expect(listed.map(({ uid }) => uid)).toEqual([glass.uid, "faint"]);
		expect(
			listed.map((filter) =>
				planSolids(
					device as unknown as GPUDevice,
					cache,
					stacked,
					filter,
					createResources([stacked]),
				).solids.map(({ app }) => app.uid),
			),
		).toEqual([[glass.uid, "same"], ["faint"]]);
	});
});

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

function meshCount(device: ReturnType<typeof createFakeDevice>): number {
	return device.createBuffer.mock.calls.filter(
		([{ label }]) => label === "Extrude Mesh Vertices",
	).length;
}

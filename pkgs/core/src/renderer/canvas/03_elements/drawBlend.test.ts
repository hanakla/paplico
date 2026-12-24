import { describe, expect, it } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import { createIdentityTransform } from "../../../document/factory";
import type { AnyArtObject, BlendObject, Filter, Path } from "../../../schema";
import { createFilledRect } from "../../../testUtils/segmentFactory";
import type { RetainedBlendDraw } from "../01_caches/DocumentCaches";
import { FingerprintMemo } from "../01_caches/FingerprintMemo";
import { hoistBlendKeyAppearances, resolveBlendDrawPaths } from "./drawBlend";

const NO_FILTERS: FilterCapabilityLookup = { getHandler: () => undefined };

describe("resolveBlendDrawPaths", () => {
	it("should paint each key with the shapes that follow it, in renderOrder", () => {
		const { elementsMap, blend } = createScene({ renderOrder: ["b", "a"] });
		const paths = resolveBlendDrawPaths(
			blend,
			elementsMap,
			{
				blendMemo: new FingerprintMemo<Path[][]>(),
				blendDraws: new WeakMap<BlendObject, RetainedBlendDraw>(),
			},
			NO_FILTERS,
		);
		expect(paths).toHaveLength(4);
		expect(paths[0].id).toBe("blend::src1");
		expect(paths[1].id).toBe("blend::src0");
	});

	it("should bake the transform of a key into its points", () => {
		const { elementsMap, blend } = createScene({});
		const [firstKey] = resolveBlendDrawPaths(
			blend,
			elementsMap,
			{
				blendMemo: new FingerprintMemo<Path[][]>(),
				blendDraws: new WeakMap<BlendObject, RetainedBlendDraw>(),
			},
			NO_FILTERS,
		);
		expect(firstKey.segments[0].start).toMatchObject({ x: 100, y: 0 });
	});

	it("should return the same paths until a key is replaced", () => {
		const { elementsMap, blend } = createScene({});
		const caches = {
			blendMemo: new FingerprintMemo<Path[][]>(),
			blendDraws: new WeakMap<BlendObject, RetainedBlendDraw>(),
		};
		const first = resolveBlendDrawPaths(blend, elementsMap, caches, NO_FILTERS);
		expect(resolveBlendDrawPaths(blend, elementsMap, caches, NO_FILTERS)).toBe(
			first,
		);

		elementsMap.set("b", { ...createFilledRect(9, 9, 5, 5), id: "b" });
		expect(
			resolveBlendDrawPaths(blend, elementsMap, caches, NO_FILTERS),
		).not.toBe(first);
	});
});

describe("hoistBlendKeyAppearances", () => {
	const lookup: FilterCapabilityLookup = {
		getHandler: (processor) =>
			processor === "solid" || processor === "glass"
				? ({
						replacesElementRender: () => true,
						getRenderConfigure: () => ({
							needsBackdrop: processor === "glass",
						}),
					} as ReturnType<FilterCapabilityLookup["getHandler"]>)
				: undefined,
	};

	it("should prefer a key that reads the backdrop over an earlier key", () => {
		const { elementsMap, blend } = createScene({});
		setFilters(elementsMap, "a", [createFilter("solid")]);
		setFilters(elementsMap, "b", [createFilter("glass")]);
		expect(
			hoistBlendKeyAppearances(blend, elementsMap, lookup).filters,
		).toEqual([createFilter("glass")]);
	});

	it("should leave a blend alone that has such an appearance itself", () => {
		const { elementsMap, blend } = createScene({
			filters: [createFilter("solid")],
		});
		setFilters(elementsMap, "b", [createFilter("glass")]);
		expect(hoistBlendKeyAppearances(blend, elementsMap, lookup)).toBe(blend);
	});
});

function createScene(overrides: Partial<BlendObject>) {
	const a: Path = {
		...createFilledRect(0, 0, 10, 10),
		id: "a",
		transform: { ...createIdentityTransform(), x: 100 },
	};
	const b: Path = { ...createFilledRect(0, 50, 10, 10), id: "b" };
	const blend: BlendObject = {
		type: "blend",
		id: "blend",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		objectIds: ["a", "b"],
		spacing: { type: "steps", count: 2 },
		placementEasing: { type: "linear" },
		appearanceEasing: { type: "linear" },
		...overrides,
	};
	const elementsMap = new Map<string, AnyArtObject>([
		["a", a],
		["b", b],
		["blend", blend],
	]);
	return { elementsMap, blend };
}

function setFilters(
	elementsMap: Map<string, AnyArtObject>,
	id: string,
	filters: Filter[],
): void {
	const element = elementsMap.get(id);
	if (element) elementsMap.set(id, { ...element, filters });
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

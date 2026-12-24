import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import type {
	AnyArtObject,
	DefEntry,
	Document,
	FillAppearance,
	Filter,
	Path,
} from "../../../schema";
import { createFilledRect } from "../../../testUtils/segmentFactory";
import { DefTextureCache } from "../01_caches/DefTextureCache";
import {
	collectUsedDefIds,
	type DefBakePlan,
	planDefBakes,
	registerBrushDefTextures,
	storeBakedDef,
} from "./bakeDefs";

const NO_FILTERS: FilterCapabilityLookup = { getHandler: () => undefined };

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUTextureUsage ??= {
		COPY_SRC: 1,
		COPY_DST: 2,
		TEXTURE_BINDING: 4,
		STORAGE_BINDING: 8,
		RENDER_ATTACHMENT: 16,
	};
});

describe("collectUsedDefIds", () => {
	it("should find defs in fills, brush tips and the parameters of filters", () => {
		const elements: Path[] = [
			createPath("a", [createPatternFill("fill-def")]),
			createPath("b", [
				createFilter("stroke", {
					strokeColor: {
						type: "solid",
						color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						tip: {
							kind: "image",
							sources: [{ kind: "def", defId: "tip-def" }],
						},
					},
				}),
			]),
			createPath("c", [createFilter("solid", {})]),
		];
		const used = collectUsedDefIds(
			new Map(elements.map((element) => [element.id, element])),
			{
				getHandler: (processor) =>
					processor === "solid"
						? ({
								collectReferencedDefIds: () => ["filter-def"],
							} as ReturnType<FilterCapabilityLookup["getHandler"]>)
						: undefined,
			},
		);
		expect([...used.patternIds]).toEqual(["fill-def", "filter-def"]);
		expect([...used.brushIds]).toEqual(["tip-def"]);
	});
});

describe("planDefBakes", () => {
	it("should draw a pattern tile in nine cells that add up", () => {
		const [bake] = createScene().plan().bakes;
		expect(bake.texture.size).toEqual([128, 64]);
		expect(bake.scale).toBe(1.28);
		expect(bake.cells.map(({ loadOp }) => loadOp)).toEqual([
			"clear",
			...Array(8).fill("load"),
		]);
		expect(
			bake.cells.map(({ viewport: { x, y } }) => `${x + 0},${y + 0}`),
		).toEqual([
			"0,0",
			"-100,0",
			"100,0",
			"0,-50",
			"0,50",
			"-100,-50",
			"-100,50",
			"100,-50",
			"100,50",
		]);
	});

	it("should draw a def after the defs that its content is painted with", () => {
		const scene = createScene();
		scene.objects.content = createPath("content", [createPatternFill("inner")]);
		scene.objects["inner-content"] = createPath("inner-content", []);
		scene.defs.inner = createPattern("inner", ["inner-content"]);
		expect(scene.plan().bakes.map(({ defId }) => defId)).toEqual([
			"inner",
			"pattern",
		]);
	});

	it("should keep the size of a pattern that a brush uses as its tip", () => {
		const scene = createScene();
		scene.objects.brushed = createPath("brushed", [createTipStroke("pattern")]);
		const plan = scene.plan(undefined, 4);
		storeAll(scene.cache, plan);
		const [brushSize] = plan.brushSources;

		scene.plan(undefined, 4);
		scene.cache.get("pattern", undefined, brushSize.width, brushSize.height);

		expect(plan.bakes).toHaveLength(2);
		expect(scene.cache.getPattern("pattern")?.targetWidth).toBe(512);
		expect(brushSize.width).not.toBe(512);
	});

	it("should draw a def again only when its revision changes", () => {
		const scene = createScene();
		storeAll(scene.cache, scene.plan());
		expect(scene.plan().bakes).toHaveLength(0);
		scene.revisions.set("pattern", 2);
		expect(scene.plan().bakes).toHaveLength(1);
	});

	it("should draw a def again when something in it was still loading", () => {
		const scene = createScene();
		storeAll(scene.cache, scene.plan(), true);
		expect(scene.cache.get("pattern")).toBeDefined();
		expect(scene.plan().bakes).toHaveLength(1);
	});

	it("should drop the texture of a def that lost its content", () => {
		const scene = createScene();
		storeAll(scene.cache, scene.plan());
		scene.defs.pattern = createPattern("pattern", []);
		scene.revisions.set("pattern", 2);

		expect(scene.plan().bakes).toHaveLength(0);
		expect(scene.cache.get("pattern")).toBeUndefined();
	});

	it("should draw every def in each render without revisions", () => {
		const scene = createScene();
		storeAll(scene.cache, scene.plan(null));
		expect(scene.plan(null).bakes).toHaveLength(1);
	});
});

describe("registerBrushDefTextures", () => {
	it("should replace the texture that the brushes knew for a def", () => {
		const scene = createScene();
		scene.objects.user = createPath("user", [createTipStroke("pattern")]);
		const plan = scene.plan();
		storeAll(scene.cache, plan);
		const brushTextures = {
			registerDefTexture: vi.fn(),
			removeDefTexture: vi.fn(),
			resolveDefTextureUid: () => "old-uid",
		};
		registerBrushDefTextures(brushTextures, scene.cache, plan.brushSources);
		expect(brushTextures.removeDefTexture).toHaveBeenCalledWith("old-uid");
		expect(brushTextures.registerDefTexture).toHaveBeenCalledTimes(1);
		expect(brushTextures.registerDefTexture.mock.calls[0][0]).toBe("pattern");
	});
});

/** A document with one path that is filled with a 100 x 50 pattern. */
function createScene() {
	const objects: Record<string, AnyArtObject> = {
		user: createPath("user", [createPatternFill("pattern")]),
		content: createPath("content", []),
	};
	const defs: Record<string, DefEntry> = {
		pattern: createPattern("pattern", ["content"]),
	};
	const revisions = new Map([["pattern", 1]]);
	const cache = new DefTextureCache();
	return {
		objects,
		defs,
		revisions,
		cache,
		plan(
			defRevisions: ReadonlyMap<string, number> | null = revisions,
			zoom = 1,
		) {
			const elementsMap = new Map(Object.entries(objects));
			const document: Pick<Document, "defs" | "objects" | "resources"> = {
				defs,
				objects,
				resources: {},
			};
			return planDefBakes(
				document,
				elementsMap,
				collectUsedDefIds(elementsMap, NO_FILTERS),
				defRevisions,
				0,
				cache,
				{ stateOf: () => "whole" },
				NO_FILTERS,
				zoom,
				"rgba8unorm",
			);
		},
	};
}

function storeAll(
	cache: DefTextureCache,
	plan: DefBakePlan,
	hasPendingAsyncResources = false,
): void {
	for (const bake of plan.bakes) {
		storeBakedDef(
			cache,
			bake,
			{ format: "rgba8unorm", destroy: vi.fn() } as unknown as GPUTexture,
			hasPendingAsyncResources,
		);
	}
	cache.commitStaged();
}

/** A stroke whose brush stamps the def. */
function createTipStroke(defId: string): Filter {
	return createFilter("stroke", {
		strokeColor: {
			type: "solid",
			color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
		},
		brushSettings: {
			tip: { kind: "image", sources: [{ kind: "def", defId }] },
		},
	});
}

function createPattern(id: string, rootElementIds: string[]): DefEntry {
	return {
		id,
		kind: "pattern",
		rootElementIds,
		tile: { width: 100, height: 50 },
	};
}

function createPath(id: string, filters: Filter[]): Path {
	return { ...createFilledRect(0, 0, 10, 10), id, filters };
}

function createPatternFill(defId: string): FillAppearance {
	return {
		uid: "fill",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "pattern",
					defId,
					offsetX: 0,
					offsetY: 0,
					scaleX: 1,
					scaleY: 1,
					rotation: 0,
				},
			},
		},
	};
}

function createFilter(processor: string, params: unknown): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

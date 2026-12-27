import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	createDefaultBrushSettings,
	createIdentityTransform,
	createRepeatObject,
} from "../../../document/factory";
import type {
	AnyArtObject,
	DefEntry,
	Document,
	Filter,
	Group,
	Layer,
	Path,
	PathSegment,
	StrokeAppearance,
	TextElement,
} from "../../../schema";
import {
	mockCompoundPath,
	mockDocument,
	mockGroup,
	mockLayer,
	mockPath,
	mockTextElement,
} from "../../../testUtils/mockElements";
import { planTestScene } from "../../../testUtils/planTestScene";
import {
	calculateElementBounds,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import {
	brandLocalBBox,
	brandWorldBBox,
} from "../../../utils/geometry/primitives/box";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import type { FilterRenderer } from "../02_primitives/FilterRenderer";
import {
	type DocumentPlanStructure,
	DrawNodeMode,
	findFirstRedrawTask,
	findNodeById,
	findTextAxisPainters,
	getNodeBounds,
	getTransformSlot,
	getUsedDefIds,
	isLayerContent,
	listLayersWithNodes,
	type PlanSceneOptions,
	resolveDocumentPlanStructure,
	resolveTransientPlan,
	type ScenePlan,
} from "./planScene";

const testBlur = {
	postProcess: () => undefined,
	getExpansionMargin: () => 0,
};
/** A geometry filter, which a group passes down to its children. */
const testWarp = {
	preProcess: (segments: PathSegment[]) => segments,
};
const filterLookup: FilterCapabilityLookup = {
	getHandler: (processor) =>
		({ "test-blur": testBlur, "test-warp": testWarp })[processor],
};

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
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
});

describe("04_scene/planScene", () => {
	describe("texts", () => {
		it("should place a text by its measured bounds once they are known", () => {
			const text = mockTextElement("t");
			const document = mockDocument([text], [mockLayer("layer-1", ["t"])]);
			const docCaches = new DocumentCaches(createStubDevice(), "doc");
			const localBoundsCache: LocalBoundsCache = new Map();
			const options = {
				changedElements: {
					upserted: new Set<string>(),
					deleted: new Set<string>(),
				},
				localBoundsCache,
			};
			resolveDocumentPlanStructure(document, docCaches, options);
			const measured = {
				minX: -500,
				minY: 0,
				maxX: 500,
				maxY: 20,
				width: 1_000,
				height: 20,
			};
			docCaches.measuredTextBounds.set("t", {
				element: text,
				localBounds: brandLocalBBox(measured),
				worldBounds: brandWorldBBox(measured),
			});

			const structure = resolveDocumentPlanStructure(
				document,
				docCaches,
				options,
			);

			expect([...structure.expandedWorldBoundsByNode.slice(0, 4)]).toEqual([
				-500, 0, 500, 20,
			]);
		});

		it("should leave the path that a text runs along to the text", () => {
			const { structure } = planElements([
				{
					...mockTextElement("t"),
					axisBinding: { pathObjectId: "axis" } as TextElement["axisBinding"],
				},
				createRectPath("axis", 0, 0, 40, 40),
			]);

			expect(structure.nodeIndexById.has("t")).toBe(true);
			expect(structure.nodeIndexById.has("axis")).toBe(false);
		});
	});

	describe("texts that run along one path", () => {
		it("should leave the path with the lower text when only the upper one is in view", () => {
			const axisBinding = {
				pathObjectId: "axis",
			} as TextElement["axisBinding"];
			const plan = planTestScene(
				mockDocument(
					[
						{
							...mockTextElement("lower"),
							transform: { ...createIdentityTransform(), x: 5_000 },
							axisBinding,
						},
						{ ...mockTextElement("upper"), axisBinding },
						createRectPath("axis", 0, 0, 40, 40),
					],
					[mockLayer("layer-1", ["lower", "upper"])],
				),
				{ x: 0, y: 0, zoom: 1, rotation: 0 },
				new DocumentCaches(createStubDevice(), "doc"),
				{ targetSize: { width: 100, height: 100 }, filterLookup },
			);

			const lower = findNodeById(plan, "lower");
			expect(plan.drawModeByNode[lower?.nodeIndex ?? -1]).toBe(
				DrawNodeMode.Hidden,
			);
			expect(findTextAxisPainters(plan)).toEqual(new Map([["axis", "lower"]]));
		});
	});

	describe("clip paths that are built from other objects", () => {
		it("should follow an object inside the clip path", () => {
			const elements = [
				{ ...mockGroup("g", ["content", "clip"]), clipPathId: "clip" },
				createRectPath("content", 0, 0, 400, 400),
				mockGroup("clip", ["part"]),
				{ ...createRectPath("part", 0, 0, 40, 40), filters: [stroke("s")] },
			];

			expectSameBoundsAsRebuild(elements, ["g"], {
				...createRectPath("part", 100, 100, 200, 200),
				filters: [stroke("s")],
			});
		});
	});

	describe("defs", () => {
		it("should draw the content of a used pattern wherever the view is", () => {
			const patterned: Path = {
				...createRectPath("p", 0, 0, 10, 10),
				filters: [
					{
						uid: "fill",
						processor: "fill",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							version: "1",
							params: { fill: { type: "pattern", defId: "tile" } },
						},
					} as Filter,
				],
			};
			const document: Document = {
				...mockDocument(
					[patterned, createRectPath("cell", 9_000, 9_000, 10, 10)],
					[mockLayer("layer-1", ["p"])],
				),
				defs: {
					tile: {
						id: "tile",
						kind: "pattern",
						rootElementIds: ["cell"],
						tile: { width: 10, height: 10 },
					} as unknown as DefEntry,
				},
			};

			const plan = planTestScene(
				document,
				{ x: 0, y: 0, zoom: 1, rotation: 0 },
				new DocumentCaches(createStubDevice(), "doc"),
				{ targetSize: { width: 100, height: 100 }, filterLookup },
			);

			const [cell] = plan.structure.defContentById.get("tile") ?? [];
			expect(plan.drawModeByNode[cell.nodeIndex]).toBe(DrawNodeMode.Inline);
			expect(plan.structure.rootNodes).not.toContain(cell);
		});
	});

	describe("masks and clip groups", () => {
		it("should draw a clip group with one path straight onto its target", () => {
			const plan = planElements([
				{ ...mockGroup("g", ["clip", "child"]), clipPathId: "clip" },
				createRectPath("clip", 0, 0, 40, 40),
				createRectPath("child", 0, 0, 60, 60),
			]);
			const childIndex = plan.structure.nodeIndexById.get("child") ?? -1;

			expect(plan.structure.nodeIndexById.has("clip")).toBe(false);
			expect(plan.inlineMaskKeysByNode.has(childIndex)).toBe(true);
			expect(listMasks(plan).map(({ mode }) => mode)).toEqual(["silhouette"]);
			expect(plan.drawModeByNode[childIndex]).toBe(DrawNodeMode.Inline);
		});

		it("should put the clip on the only visible child", () => {
			const plan = planElements([
				{ ...mockGroup("g", ["p", "q", "clip"]), clipPathId: "clip" },
				{ ...createRectPath("p", 0, 0, 40, 40), visible: false },
				createRectPath("q", 0, 0, 40, 40),
				createRectPath("clip", 0, 0, 20, 20),
			]);

			expect([...plan.drawModeByNode]).toEqual([
				DrawNodeMode.Inline,
				DrawNodeMode.Hidden,
				DrawNodeMode.Inline,
			]);
			expect([...plan.inlineMaskKeysByNode.keys()]).toEqual([2]);
		});

		it("should bake no mask inside a hidden group", () => {
			const plan = planElements([
				{ ...mockGroup("g", ["p"]), visible: false },
				{
					...createRectPath("p", 0, 0, 40, 40),
					mask: { elementIds: ["m"] },
				},
				{
					...createRectPath("m", 0, 0, 40, 40),
					mask: { elementIds: ["m2"] },
				},
				createRectPath("m2", 0, 0, 40, 40),
			]);

			expect(listMasks(plan)).toEqual([]);
			expect(new Set(plan.drawModeByNode)).toEqual(
				new Set([DrawNodeMode.Hidden]),
			);
		});

		it("should draw a clip group with several children to one surface", () => {
			const plan = planElements([
				{ ...mockGroup("g", ["clip", "a", "b"]), clipPathId: "clip" },
				createRectPath("clip", 0, 0, 40, 40),
				createRectPath("a", 0, 0, 60, 60),
				createRectPath("b", 0, 0, 60, 60),
			]);
			const groupIndex = plan.structure.nodeIndexById.get("g") ?? -1;

			expect(plan.drawModeByNode[groupIndex]).toBe(
				DrawNodeMode.OnDemandSurface,
			);
			expect(listMasks(plan)).toEqual([]);
		});

		it("should draw the stroke of a clip path that gets one later", () => {
			const clip = createRectPath("clip", 0, 0, 40, 40);
			const strokedClip: Path = { ...clip, filters: [stroke("edge")] };
			const group = {
				...mockGroup("g", ["clip", "child"]),
				clipPathId: "clip",
			};
			const child = createRectPath("child", 0, 0, 60, 60);
			const layers = [mockLayer("layer-1", ["g"])];
			const before = mockDocument(
				[group, { ...clip, filters: [] }, child],
				layers,
			);
			const after: Document = {
				...before,
				objects: { ...before.objects, clip: strokedClip },
			};
			const docCaches = new DocumentCaches(createStubDevice(), "doc-stroke");

			expect(
				resolveDocumentPlanStructure(before, docCaches).clipStrokesByNode.size,
			).toBe(0);
			expect(
				resolveDocumentPlanStructure(after, docCaches, {
					changedElements: {
						upserted: new Set(["clip"]),
						deleted: new Set(),
					},
				}).clipStrokesByNode.size,
			).toBe(1);
		});

		it("should bake the mask inside a mask's content first", () => {
			const plan = planElements(
				[
					{
						...createRectPath("owner", 0, 0, 60, 60),
						mask: { elementIds: ["content"] },
					},
					{
						...createRectPath("content", 0, 0, 60, 60),
						mask: { elementIds: ["inner"] },
					},
					createRectPath("inner", 0, 0, 60, 60),
				],
				["owner"],
			);

			expect(listMasks(plan).map(({ sourceIds }) => sourceIds)).toEqual([
				["inner"],
				["content"],
			]);
		});

		it("should draw the whole content of the masks inside a filtered group", () => {
			const plan = planElements([
				{
					...mockGroup("group", ["owner"]),
					filters: blurred(mockPath("group")).filters,
				},
				{
					...createRectPath("owner", 0, 0, 2_000, 60),
					mask: { elementIds: ["near", "far"] },
				},
				createRectPath("near", 0, 0, 60, 60),
				{
					...createRectPath("far", 1_000, 0, 60, 60),
					mask: { elementIds: ["inner"] },
				},
				createRectPath("inner", 1_000, 0, 60, 60),
			]);

			for (const id of ["near", "far", "inner"]) {
				const nodeIndex = findNodeById(plan, id)?.nodeIndex ?? -1;
				expect(plan.drawModeByNode[nodeIndex]).not.toBe(DrawNodeMode.Hidden);
			}
			expect(listMasks(plan).map(({ ignoresView }) => ignoresView)).toEqual([
				true,
				true,
			]);
		});

		it("should leave an owner unmasked while its mask is turned off", () => {
			const plan = planElements(
				[
					{
						...createRectPath("owner", 0, 0, 60, 60),
						mask: { elementIds: ["content"], enabled: false },
					},
					createRectPath("content", 0, 0, 60, 60),
				],
				["owner"],
			);

			expect(listMasks(plan)).toEqual([]);
			expect(plan.inlineMaskKeysByNode.size + plan.nodeDrawPlans.size).toBe(0);
		});
	});

	describe("bakes", () => {
		it("should list each picture after the ones that it is made from", () => {
			const plan = planElements(
				[
					{
						...blurred(createRectPath("owner", 0, 0, 60, 60)),
						mask: { elementIds: ["content"] },
					},
					blurred(createRectPath("content", 0, 0, 60, 60)),
				],
				["owner"],
			);

			expect(listBakes(plan)).toEqual([
				["bake-filter", "content", 1],
				["bake-mask", "content", "main"],
				["bake-filter", "owner", "main"],
			]);
		});

		it("should tell which picture reads each one last", () => {
			const plan = planElements([
				{ ...mockGroup("outer", ["inner", "b"]), opacity: 0.5 },
				{ ...mockGroup("inner", ["a"]), opacity: 0.5 },
				blurred(createRectPath("a", 0, 0, 300, 300)),
				blurred(createRectPath("b", 0, 0, 300, 300)),
			]);

			expect(listBakes(plan)).toEqual([
				["bake-filter", "a", 1],
				["bake-isolated-group", "inner", 3],
				["bake-filter", "b", 3],
				["bake-isolated-group", "outer", "main"],
			]);
		});

		it("should put small surfaces into one page and large ones into their own", () => {
			const plan = planElements(
				[
					{ ...mockGroup("small-1", ["a"]), opacity: 0.5 },
					{ ...mockGroup("small-2", ["b"]), opacity: 0.5 },
					{ ...mockGroup("large", ["c"]), opacity: 0.5 },
					createRectPath("a", 0, 0, 20, 20),
					createRectPath("b", 30, 0, 20, 20),
					createRectPath("c", -400, -400, 800, 800),
				],
				["small-1", "small-2", "large"],
				{ targetSize: { width: 800, height: 800 } },
			);

			expect(listBakes(plan)).toEqual([
				["bake-isolated-group", "large", "main"],
				["bake-color-atlas", "small-1,small-2", "main"],
			]);
		});

		it("should list nothing for elements that draw straight onto the scene", () => {
			const plan = planElements(
				[createRectPath("a", 0, 0, 20, 20), createRectPath("b", 0, 0, 9, 9)],
				["a", "b"],
			);

			expect(plan.bakeQueue).toEqual([]);
		});

		it("should list what an edited group holds after everything around it", () => {
			const elements = [
				{ ...mockGroup("around", ["edited", "a"]), opacity: 0.5 },
				{ ...mockGroup("edited", ["b"]), opacity: 0.5 },
				blurred(createRectPath("a", 0, 0, 300, 300)),
				blurred(createRectPath("b", 0, 0, 300, 300)),
			];
			const plan = planElements(elements, ["around"], {
				redrawnScopeId: "edited",
			});

			expect(listBakes(plan)).toEqual([
				["bake-filter", "a", 1],
				["bake-isolated-group", "around", "main"],
				["bake-filter", "b", "main"],
			]);
			expect(findFirstRedrawTask(plan, "edited")).toBe(2);
		});

		it("should draw an isolated element without the knockout of its group", () => {
			const knockoutGroup: Group = {
				...mockGroup("around", ["a", "b"]),
				compositionMode: "knockout",
			};
			const plan = planElements(
				[
					knockoutGroup,
					blurred(createRectPath("a", 0, 0, 300, 300)),
					createRectPath("b", 0, 0, 300, 300),
				],
				["around"],
				{ isolatedElementId: "a" },
			);
			const { nodeIndex } = findNodeById(plan, "a") ?? { nodeIndex: -1 };

			expect(plan.nodeDrawPlans.get(nodeIndex)?.compositionMode).toBe(
				"knockout",
			);
			expect(
				plan.isolatedRedraw?.nodeDrawPlans.get(nodeIndex)?.compositionMode,
			).toBe("normal");
		});
	});

	it("should keep the stroke of the clip path of a group that is exported alone", () => {
		const plan = planElements(
			[
				{ ...mockGroup("g", ["clip", "child"]), clipPathId: "clip" },
				{ ...createRectPath("clip", 0, 0, 40, 40), filters: [stroke("edge")] },
				createRectPath("child", 0, 0, 60, 60),
				createRectPath("other", 0, 0, 60, 60),
			],
			["g", "other"],
			{ elementFilter: new Set(["g"]) },
		);

		const drawnIds = plan.structure.nodesByIndex
			.filter(({ nodeIndex }) => plan.drawModeByNode[nodeIndex] !== 0)
			.map((node) =>
				node.kind === "container" ? node.groupId : node.elementId,
			);
		expect(drawnIds).toEqual(["g", "child", "clip:clip-path-stroke"]);
	});

	describe("updating the plan from a change list", () => {
		const wideStroke = (): StrokeAppearance => {
			const appearance = stroke("wide");
			const brushSettings = createDefaultBrushSettings();
			brushSettings.properties.size = { base: 80 };
			appearance.paramData.params.brushSettings = brushSettings;
			return appearance;
		};

		it("should keep the clip group's transform on a clip path's stroke when an ancestor moves", () => {
			const outer = mockGroup("outer", ["clipGroup"]);
			const elements: AnyArtObject[] = [
				outer,
				{
					...mockGroup("clipGroup", ["clip", "child"], { x: 2000 }),
					clipPathId: "clip",
				},
				{ ...createRectPath("clip", 0, 0, 40, 40), filters: [stroke("edge")] },
				createRectPath("child", 0, 0, 60, 60),
			];
			const moved = { ...outer, transform: { ...outer.transform, x: 100 } };

			expectSameBoundsAsRebuild(elements, ["outer"], moved);
		});

		it("should measure a clip group again when its clip path grows", () => {
			const elements: AnyArtObject[] = [
				{ ...mockGroup("g", ["clip", "child"]), clipPathId: "clip" },
				createRectPath("clip", 0, 0, 40, 40),
				createRectPath("child", 0, 0, 900, 900),
			];
			const docCaches = new DocumentCaches(createStubDevice(), "doc-clip");
			const localBoundsCache: LocalBoundsCache = new Map();
			const options = { filterLookup, localBoundsCache };
			const before = mockDocument(elements, [mockLayer("layer-1", ["g"])]);
			const { elementsMap } = resolveDocumentPlanStructure(
				before,
				docCaches,
				options,
			);
			calculateElementBounds(elements[0], elementsMap, localBoundsCache);

			const clip = createRectPath("clip", 0, 0, 200, 200);
			resolveDocumentPlanStructure(
				{ ...before, objects: { ...before.objects, clip } },
				docCaches,
				{
					...options,
					changedElements: { upserted: new Set(["clip"]), deleted: new Set() },
				},
			);

			expect(
				calculateElementBounds(elements[0], elementsMap, localBoundsCache),
			).toMatchObject({ width: 200, height: 200 });
		});

		it("should keep a group's own wide stroke in its bounds when a child moves", () => {
			const child = createRectPath("child", 0, 0, 60, 60);
			const elements: AnyArtObject[] = [
				{ ...mockGroup("g", ["child"]), filters: [wideStroke()] },
				child,
			];
			const moved = { ...child, transform: { ...child.transform, x: 30 } };

			expectSameBoundsAsRebuild(elements, ["g"], moved);
			const { expandedWorldBoundsByNode } = planChange(elements, ["g"], moved);
			expect([...expandedWorldBoundsByNode.slice(0, 4)]).toEqual([
				-10, -40, 130, 100,
			]);
		});

		it("should follow a child that moves inside a path-union group", () => {
			const child = createRectPath("child", 0, 0, 60, 60);
			const union = {
				uid: "union",
				processor: "path-union",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: {} },
			} as Filter;
			const { expandedWorldBoundsByNode } = planChange(
				[
					{ ...mockGroup("g", ["child"]), filters: [union, wideStroke()] },
					child,
				],
				["g"],
				{ ...child, transform: { ...child.transform, x: 500 } },
				{
					getHandler: (processor) =>
						processor === "path-union"
							? { preProcess: (segments) => segments }
							: undefined,
				},
			);
			expect([...expandedWorldBoundsByNode.slice(0, 4)]).toEqual([
				460, -40, 600, 100,
			]);
		});

		it("should grow a compound path when its source grows", () => {
			expectSameBoundsAsRebuild(
				[
					mockCompoundPath("compound", ["a", "b"]),
					createRectPath("a", 0, 0, 60, 60),
					createRectPath("b", 0, 0, 60, 60),
				],
				["compound"],
				createRectPath("a", 0, 0, 900, 60),
			);
		});

		it("should grow a compound path when a path inside its source group grows", () => {
			expectSameBoundsAsRebuild(
				[
					mockGroup("outer", ["compound"]),
					mockCompoundPath("compound", ["source", "b"]),
					mockGroup("source", ["a"]),
					createRectPath("a", 0, 0, 60, 60),
					createRectPath("b", 0, 0, 60, 60),
				],
				["outer"],
				createRectPath("a", 0, 0, 900, 60),
			);
		});

		it("should drop the bounds that a second canvas holds of a changed path", () => {
			const before = createRectPath("path", 0, 0, 60, 60);
			const document = mockDocument([before], [mockLayer("layer-1", ["path"])]);
			const grown: Document = {
				...document,
				objects: { path: createRectPath("path", 0, 0, 200, 60) },
			};
			const docCaches = new DocumentCaches(createStubDevice(), "doc-canvases");
			const canvases: LocalBoundsCache[] = [new Map(), new Map()];
			for (const localBoundsCache of canvases) {
				localBoundsCache.set(
					"path",
					brandLocalBBox(calculateElementBounds(before, new Map())),
				);
				resolveDocumentPlanStructure(document, docCaches, { localBoundsCache });
			}

			for (const localBoundsCache of canvases) {
				resolveDocumentPlanStructure(grown, docCaches, {
					localBoundsCache,
					changedElements: { upserted: new Set(["path"]), deleted: new Set() },
				});

				expect(localBoundsCache.get("path")?.width ?? 200).toBe(200);
			}
		});

		it("should keep a change that arrived while a preview was drawn", () => {
			const path = createRectPath("p", 0, 0, 60, 60);
			const wider = createRectPath("p", 0, 0, 900, 60);
			const before = mockDocument([path], [mockLayer("layer-1", ["p"])]);
			const after: Document = { ...before, objects: { p: wider } };
			const later: Document = { ...after, objects: { ...after.objects } };
			const docCaches = new DocumentCaches(createStubDevice(), "doc-preview");
			const localBoundsCache: LocalBoundsCache = new Map();
			const noChanges = {
				upserted: new Set<string>(),
				deleted: new Set<string>(),
			};

			resolveDocumentPlanStructure(before, docCaches, { localBoundsCache });
			planTestScene(after, after.viewport, docCaches, {
				localBoundsCache,
				changedElements: { ...noChanges, upserted: new Set(["p"]) },
				transientElements: new Map([
					[
						"preview",
						{
							element: createRectPath("preview", 0, 0, 5, 5),
							layerId: "layer-1",
						},
					],
				]),
			});
			const { expandedWorldBoundsByNode } = resolveDocumentPlanStructure(
				later,
				docCaches,
				{ localBoundsCache, changedElements: noChanges },
			);

			expect(expandedWorldBoundsByNode[2]).toBeGreaterThanOrEqual(900);
		});

		it("should add and remove the node of an element that toggles being a guide", () => {
			const path = createRectPath("p", 0, 0, 60, 60);
			const guide: Path = { ...path, isGuide: true };

			expect(planChange([path], ["p"], guide).nodeIndexById.has("p")).toBe(
				false,
			);
			expect(planChange([guide], ["p"], path).nodeIndexById.has("p")).toBe(
				true,
			);
		});
	});

	it("should draw a blended path from its backdrop when its brush mixes colors", () => {
		const mixingStroke = stroke("mixing-stroke");
		const { params } = mixingStroke.paramData;
		const path: Path = {
			...createRectPath("p-mixing", 0, 0, 40, 40),
			blendMode: "multiply",
			filters: [
				{
					...mixingStroke,
					paramData: {
						version: "1",
						params: {
							...params,
							brushSettings: {
								...createDefaultBrushSettings(),
								mixing: {
									enabled: true,
									mode: "dulling",
									sampleRadius: 0.5,
									sampleTrail: 0,
									blendStyle: 1,
								},
							},
						},
					},
				},
			],
		};

		const plan = planElements([path]);

		const [node] = plan.structure.rootNodes;
		expect(plan.drawModeByNode[node.nodeIndex]).toBe(
			DrawNodeMode.BackdropBreak,
		);
	});

	it("should isolate a group for its mask only while the mask is on", () => {
		const isolatesGroup = (enabled: boolean): boolean => {
			const { structure } = planElements([
				{
					...mockGroup("g", ["child"]),
					mask: { elementIds: ["content"], enabled },
				},
				{ ...createRectPath("child", 0, 0, 60, 60), blendMode: "multiply" },
				createRectPath("content", 0, 0, 60, 60),
			]);
			const node =
				structure.nodesByIndex[structure.nodeIndexById.get("g") ?? -1];
			return node.kind === "container" && node.isolatesBeyondClip;
		};

		expect(isolatesGroup(true)).toBe(true);
		expect(isolatesGroup(false)).toBe(false);
	});

	it("should build DocumentPlanStructure once, assign DocumentCaches transform slots in O(1) array order, and reuse structure across pan/zoom frames", () => {
		const device = createStubDevice();
		const docCaches = new DocumentCaches(device, "doc-plan-1");

		const p1 = createRectPath("p1", 0, 0, 50, 50);
		const p2 = createRectPath("p2", 500, 500, 60, 60);
		const group: Group = mockGroup("g1", ["p1", "p2"]);
		const layer = mockLayer("layer-1", ["g1"]);
		const doc = mockDocument([group, p1, p2], [layer]);

		const planZoomIn = planTestScene(
			doc,
			{ x: 25, y: 25, zoom: 1, rotation: 0 },
			docCaches,
			{ targetSize: { width: 200, height: 200 } },
		);

		expect(planZoomIn.structure.nodesByIndex.length).toBe(3);
		const gIdx = planZoomIn.structure.nodeIndexById.get("g1") ?? -1;
		const p1Idx = planZoomIn.structure.nodeIndexById.get("p1") ?? -1;
		const p2Idx = planZoomIn.structure.nodeIndexById.get("p2") ?? -1;
		expect(gIdx).toBe(0);
		expect(p1Idx).toBe(1);
		expect(p2Idx).toBe(2);

		expect(planZoomIn.structure.transformSlotByNode[gIdx]).toBe(
			docCaches.getElementSlot("g1"),
		);
		expect(planZoomIn.structure.transformSlotByNode[p1Idx]).toBe(
			docCaches.getElementSlot("p1"),
		);
		expect(planZoomIn.structure.transformSlotByNode[p2Idx]).toBe(
			docCaches.getElementSlot("p2"),
		);

		// p1 at [0..50] is inside [-75..125], p2 at [500..560] is culled!
		expect(planZoomIn.drawModeByNode[gIdx]).not.toBe(DrawNodeMode.Hidden);
		expect(planZoomIn.drawModeByNode[p1Idx]).not.toBe(DrawNodeMode.Hidden);
		expect(planZoomIn.drawModeByNode[p2Idx]).toBe(DrawNodeMode.Hidden);

		// Pan to [520, 520] without mutating `doc.objects`: exact same `structure` reference!
		const scratch = new Uint8Array(8);
		const planPanned = planTestScene(
			doc,
			{ x: 520, y: 520, zoom: 1, rotation: 0 },
			docCaches,
			{
				targetSize: { width: 200, height: 200 },
				drawModeBuffer: scratch,
			},
		);

		expect(planPanned.structure).toBe(planZoomIn.structure);
		expect(planPanned.drawModeByNode.buffer).toBe(scratch.buffer);
		expect(planPanned.drawModeByNode[p1Idx]).toBe(DrawNodeMode.Hidden);
		expect(planPanned.drawModeByNode[p2Idx]).not.toBe(DrawNodeMode.Hidden);

		docCaches.destroy();
	});

	it("should update moved element and ancestor container bounds in O(|changed|) without reassigning transform slots", () => {
		const device = createStubDevice();
		const docCaches = new DocumentCaches(device, "doc-plan-delta");

		const p1 = createRectPath("p1", 10, 10, 20, 20);
		const group = mockGroup("g1", ["p1"]);
		const layer = mockLayer("layer-1", ["g1"]);
		const doc1 = mockDocument([group, p1], [layer]);

		const initialStructure = resolveDocumentPlanStructure(doc1, docCaches);
		const p1Idx = initialStructure.nodeIndexById.get("p1") ?? -1;
		const slotBefore = initialStructure.transformSlotByNode[p1Idx];

		const movedP1: Path = {
			...p1,
			transform: {
				...createIdentityTransform(),
				x: 1000,
			},
		};
		const doc2: Document = {
			...doc1,
			objects: {
				...doc1.objects,
				p1: movedP1,
			},
		};

		const planOldArea = planTestScene(
			doc2,
			{ x: 20, y: 20, zoom: 1, rotation: 0 },
			docCaches,
			{
				targetSize: { width: 100, height: 100 },
				changedElements: {
					upserted: new Set(["p1"]),
					deleted: new Set(),
				},
			},
		);

		expect(planOldArea.structure).toBe(initialStructure);
		expect(planOldArea.structure.transformSlotByNode[p1Idx]).toBe(slotBefore);
		expect(planOldArea.drawModeByNode[p1Idx]).toBe(DrawNodeMode.Hidden);

		const planNewArea = planTestScene(
			doc2,
			{ x: 1020, y: 20, zoom: 1, rotation: 0 },
			docCaches,
			{ targetSize: { width: 100, height: 100 } },
		);
		expect(planNewArea.drawModeByNode[p1Idx]).not.toBe(DrawNodeMode.Hidden);

		docCaches.destroy();
	});

	describe("a change to one element", () => {
		const pattern = (defId: string) =>
			({
				uid: "fill",
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: { fill: { type: "pattern", defId } },
				},
			}) as Filter;
		const brushTip = (defId: string): Filter => {
			const appearance = stroke("tip");
			appearance.paramData.params.brushSettings = {
				...createDefaultBrushSettings(),
				tip: { kind: "image", sources: [{ kind: "def", defId }] },
			} as StrokeAppearance["paramData"]["params"]["brushSettings"];
			return appearance;
		};
		const union = {
			uid: "union",
			processor: "path-union",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: {} },
		} as Filter;
		const effect = (processor: string, amount: number) =>
			({
				uid: processor,
				processor,
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { amount } },
			}) as Filter;
		const path = (id: string, changes: Partial<Path> = {}): Path => ({
			...createRectPath(id, 0, 0, 40, 40),
			...changes,
		});
		const group = (
			id: string,
			childIds: string[],
			changes: Partial<Group> = {},
		): Group => ({ ...mockGroup(id, childIds), ...changes });
		/** A group whose children have a mask and copies. */
		const nested = (visible: boolean): AnyArtObject[] => [
			group("outer", ["inner"], {
				transform: { ...createIdentityTransform(), x: 20 },
			}),
			group("inner", ["p", "q", "r"], { visible }),
			path("p", { mask: { elementIds: ["m"] } }),
			path("q", { visible: false }),
			{ ...createRepeatObject(["source"]), id: "r" },
			path("m", { mask: { elementIds: ["m2"] } }),
			path("m2"),
			group("source", ["s"]),
			path("s", { blendMode: "multiply" }),
		];
		/** What the defs `a` and `b` hold. */
		const cells = [path("cell-a"), path("cell-b")];

		it.each<[string, AnyArtObject[], AnyArtObject]>([
			[
				"the width of a stroke",
				[path("p", { filters: [stroke("s")] })],
				path("p", { filters: [{ ...stroke("s"), opacity: 0.5 }] }),
			],
			[
				"the paint beside a pattern that stays",
				[path("p", { filters: [pattern("a")] })],
				path("p", { filters: [pattern("a"), stroke("s")] }),
			],
			[
				"the blend mode of a path in nested groups",
				[group("outer", ["inner"]), group("inner", ["p"]), path("p")],
				path("p", { blendMode: "multiply" }),
			],
			[
				"the blend mode of a path in an isolated group",
				[
					group("outer", ["inner"]),
					group("inner", ["p"], { isolated: true }),
					path("p"),
				],
				path("p", { blendMode: "multiply" }),
			],
			[
				"whether a group is isolated",
				[
					group("outer", ["inner"]),
					group("inner", ["p"]),
					path("p", { blendMode: "multiply" }),
				],
				group("inner", ["p"], { isolated: true }),
			],
			[
				"whether a group knocks out",
				[group("g", ["p", "q"]), path("p"), path("q")],
				group("g", ["p", "q"], { compositionMode: "knockout" }),
			],
			[
				"the place of a group with a geometry filter",
				[group("g", ["p"], { filters: [effect("test-warp", 1)] }), path("p")],
				group("g", ["p"], {
					filters: [effect("test-warp", 1)],
					transform: { ...createIdentityTransform(), x: 50 },
				}),
			],
			[
				"a value of a group's blur",
				[group("g", ["p"], { filters: [effect("test-blur", 1)] }), path("p")],
				group("g", ["p"], { filters: [effect("test-blur", 2)] }),
			],
			[
				"a path that hides",
				[group("g", ["p", "q"]), path("p"), path("q")],
				path("p", { visible: false }),
			],
			[
				"a path that shows",
				[group("g", ["p", "q"]), path("p", { visible: false }), path("q")],
				path("p"),
			],
			[
				"a group that hides",
				nested(true),
				group("inner", ["p", "q", "r"], { visible: false }),
			],
			["a group that shows", nested(false), group("inner", ["p", "q", "r"])],
			[
				"a path that shows inside a hidden group",
				[group("g", ["p"], { visible: false }), path("p", { visible: false })],
				path("p"),
			],
			[
				"one of two children of a clip group that hides",
				[
					group("g", ["p", "q", "clip"], { clipPathId: "clip" }),
					path("p"),
					path("q"),
					path("clip"),
				],
				path("p", { visible: false }),
			],
			[
				"a blended path that hides",
				[
					group("outer", ["inner"]),
					group("inner", ["p"]),
					path("p", { blendMode: "multiply" }),
				],
				path("p", { blendMode: "multiply", visible: false }),
			],
			[
				"a group around a clip group with a stroked clip path that shows",
				[
					group("outer", ["g"], { visible: false }),
					group("g", ["p", "clip"], { clipPathId: "clip" }),
					path("p"),
					path("clip", { filters: [stroke("s")] }),
				],
				group("outer", ["g"]),
			],
		])("should update the structure in place for %s", (_, elements, changed) => {
			const { before, updated, rebuilt } = resolveChange(
				[...elements, ...cells],
				changed,
			);

			expect(updated).toBe(before);
			expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
		});

		it("should show and hide a group together with its child in either order", () => {
			const { structure, change } = openStructure([...nested(true), ...cells]);
			const inner = (visible: boolean) =>
				group("inner", ["p", "q", "r"], { visible });

			for (const changed of [
				[inner(false), path("q")],
				[path("q", { visible: false }), inner(true)],
				[path("q"), inner(false)],
				[inner(true), path("q", { visible: false })],
			]) {
				const { updated, rebuilt } = change(...changed);

				expect(updated).toBe(structure);
				expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
			}
		});

		it("should keep the content of a hidden group hidden while it is edited", () => {
			const { structure, change } = openStructure([...nested(true), ...cells]);
			const hidden = group("inner", ["p", "q", "r"], { visible: false });

			for (const changed of [
				hidden,
				path("s", { opacity: 0.5 }),
				path("m2", { opacity: 0.5 }),
				path("q"),
				group("inner", ["p", "q", "r"]),
			]) {
				const { updated, rebuilt } = change(changed);

				expect(updated).toBe(structure);
				expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
			}
		});

		it.each<[string, AnyArtObject[], AnyArtObject]>([
			[
				"another pattern",
				[path("p", { filters: [pattern("a")] })],
				path("p", { filters: [pattern("b")] }),
			],
			[
				"a def that turns from a pattern into a brush",
				[path("p", { filters: [pattern("a")] })],
				path("p", { filters: [brushTip("a")] }),
			],
			[
				"no pattern where it was the only user of one",
				[path("p", { filters: [pattern("a")] })],
				path("p", { filters: [] }),
			],
			[
				"the visibility of a path with a composition mode",
				[group("g", ["p"]), path("p", { compositionMode: "alpha-lock" })],
				path("p", { compositionMode: "alpha-lock", visible: false }),
			],
			[
				"the visibility of a group around a path with a composition mode",
				[
					group("g", ["p"], { visible: false }),
					path("p", { compositionMode: "alpha-lock" }),
				],
				group("g", ["p"]),
			],
			[
				"the visibility of a path in a path-union group",
				[group("g", ["p"], { filters: [union] }), path("p")],
				path("p", { visible: false }),
			],
			[
				"the visibility of the source of a compound path",
				[mockCompoundPath("c", ["p", "q"]), path("p"), path("q")],
				path("p", { visible: false }),
			],
			["isGuide", [path("p")], path("p", { isGuide: true })],
			[
				"compositionMode",
				[path("p")],
				path("p", { compositionMode: "alpha-lock" }),
			],
			[
				"childIds",
				[group("g", ["p", "q"]), path("p"), path("q")],
				group("g", ["q", "p"]),
			],
			[
				"clipPathId",
				[group("g", ["p", "q"]), path("p"), path("q")],
				group("g", ["p", "q"], { clipPathId: "q" }),
			],
			[
				"the elements of a mask",
				[path("p", { mask: { elementIds: ["cell-a"] } })],
				path("p", { mask: { elementIds: ["cell-b"] } }),
			],
			[
				"a value of a group's geometry filter",
				[group("g", ["p"], { filters: [effect("test-warp", 1)] }), path("p")],
				group("g", ["p"], { filters: [effect("test-warp", 2)] }),
			],
			[
				"path-union",
				[group("g", ["p"], { filters: [union] }), path("p")],
				group("g", ["p"], { filters: [{ ...union, enabled: false }] }),
			],
			[
				"the blend mode of a path that a path-union group paints with",
				[group("g", ["p"], { filters: [union] }), path("p")],
				path("p", { blendMode: "multiply" }),
			],
		])("should build the structure anew for %s", (_, elements, changed) => {
			const { before, updated, rebuilt } = resolveChange(
				[...elements, ...cells],
				changed,
			);

			expect(updated).not.toBe(before);
			expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
		});

		describe("of a layer", () => {
			const locked = path("locked", { compositionMode: "alpha-lock" });
			const elements = [path("p"), locked];
			const layer: Layer = {
				...mockLayer("layer-1", ["p", "locked"]),
				blendMode: "multiply",
			};

			it.each<[string, Partial<Layer>]>([
				["the opacity", { opacity: 0.5 }],
				[
					"the blend mode of a layer that stays isolated",
					{ blendMode: "normal" },
				],
			])("should replace the layers in place for %s", (_, changes) => {
				const { before, layersBefore, updated, rebuilt } = resolveLayerChange(
					elements,
					layer,
					changes,
				);

				expect(updated).toBe(before);
				expect(updated.layers).not.toBe(layersBefore);
				expect(layersBefore).toMatchObject([
					{ opacity: 1, blendMode: "multiply" },
				]);
				expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
			});

			it.each<[string, Partial<Layer>]>([
				["the order of its elements", { elementIds: ["locked", "p"] }],
				["whether it is visible", { visible: false }],
			])("should build the structure anew for %s", (_, changes) => {
				const { before, updated, rebuilt } = resolveLayerChange(
					elements,
					layer,
					changes,
				);

				expect(updated).not.toBe(before);
				expect(describeStructure(updated)).toEqual(describeStructure(rebuilt));
			});
		});

		function resolveLayerChange(
			elements: AnyArtObject[],
			layer: Layer,
			changes: Partial<Layer>,
		) {
			const document = mockDocument(elements, [layer]);
			const after = {
				...mockDocument(elements, [{ ...layer, ...changes }]),
				objects: document.objects,
			};
			const docCaches = new DocumentCaches(createStubDevice(), "doc-before");
			const options = { filterLookup, localBoundsCache: new Map() };
			const before = resolveDocumentPlanStructure(document, docCaches, options);
			const layersBefore = before.layers;
			return {
				before,
				layersBefore,
				updated: resolveDocumentPlanStructure(after, docCaches, {
					...options,
					changedElements: { upserted: new Set(), deleted: new Set() },
				}),
				rebuilt: resolveDocumentPlanStructure(
					after,
					new DocumentCaches(createStubDevice(), "doc-after"),
					{ filterLookup },
				),
			};
		}

		it("should not tell the parent of an isolated group about a blend inside it", () => {
			const { rebuilt } = resolveChange(
				[
					group("outer", ["inner"]),
					group("inner", ["p"], { isolated: true }),
					path("p"),
				],
				path("p", { blendMode: "multiply" }),
			);

			expect([...rebuilt.containsBlendByNode]).toEqual([0, 0, 1]);
		});

		/** Change an element of a planned document whose first element is its only
		 *  top-level one, and plan the result without the former plan as well. */
		function resolveChange(elements: AnyArtObject[], changed: AnyArtObject) {
			const { structure, change } = openStructure(elements);
			return { before: structure, ...change(changed) };
		}

		/** Plan a document whose elements `change` replaces one after the other. */
		function openStructure(elements: AnyArtObject[]) {
			const makeDef = (id: string): DefEntry => ({
				id,
				kind: "pattern",
				tile: { width: 40, height: 40 },
				rootElementIds: [`cell-${id}`],
			});
			let document: Document = {
				...mockDocument(elements, [mockLayer("layer-1", [elements[0].id])]),
				defs: { a: makeDef("a"), b: makeDef("b") },
			};
			const docCaches = new DocumentCaches(createStubDevice(), "doc-before");
			const options = { filterLookup, localBoundsCache: new Map() };
			return {
				structure: resolveDocumentPlanStructure(document, docCaches, options),
				change: (...changed: AnyArtObject[]) => {
					const changedById = changed.map((element) => [element.id, element]);
					document = {
						...document,
						objects: {
							...document.objects,
							...Object.fromEntries(changedById),
						},
					};
					return {
						updated: resolveDocumentPlanStructure(document, docCaches, {
							...options,
							changedElements: {
								upserted: new Set(changed.map(({ id }) => id)),
								deleted: new Set(),
							},
						}),
						rebuilt: resolveDocumentPlanStructure(
							document,
							new DocumentCaches(createStubDevice(), "doc-after"),
							{ filterLookup },
						),
					};
				},
			};
		}

		/** Everything of a structure but the slots, which are given out in the
		 *  order in which the elements came up. */
		function describeStructure(structure: DocumentPlanStructure) {
			return {
				nodes: structure.nodesByIndex,
				bounds: structure.expandedWorldBoundsByNode,
				drawModes: structure.unculledDrawModeByNode,
				blends: structure.containsBlendByNode,
				parents: structure.parentNodeByNode,
				parentMatrices: structure.parentMatrixByNode,
				inheritedPreFilters: structure.inheritedPreFiltersByNode,
				layers: structure.layers,
				rootNodes: structure.rootNodes,
				usedDefIds: structure.usedDefIds,
				defContent: structure.defContentById,
				masks: structure.maskContentByOwner,
				maskedNodes: structure.maskedNodes,
				repeatSources: structure.repeatSourcesById,
			};
		}
	});

	it("should see an element that moved in place when structure reuse is off", () => {
		const docCaches = new DocumentCaches(createStubDevice(), "doc-in-place");
		const path = createRectPath("p1", 0, 0, 30, 30);
		const doc = mockDocument([path], [mockLayer("layer-1", ["p1"])]);
		const view = { targetSize: { width: 100, height: 100 } };
		planTestScene(doc, { x: 0, y: 0, zoom: 1, rotation: 0 }, docCaches, view);

		path.transform = { ...createIdentityTransform(), x: 1000 };
		const { drawModeByNode } = planTestScene(
			doc,
			{ x: 1000, y: 0, zoom: 1, rotation: 0 },
			docCaches,
			{ ...view, reuseStructure: false },
		);

		expect(drawModeByNode[0]).toBe(DrawNodeMode.Inline);
		docCaches.destroy();
	});

	describe("transient elements", () => {
		it("should give a preview nodes of its own and keep the document structure", () => {
			const { docCaches, planPreviews } = createPreviewHarness([
				createRectPath("p1", 0, 0, 30, 30),
			]);
			const base = planPreviews([]);

			const plan = planPreviews([createRectPath("preview", 40, 40, 10, 10)]);

			expect(plan.structure).toBe(base.structure);
			expect(plan.structure.elementsMap.has("preview")).toBe(false);
			expect(plan.transient.baseNodeIndex).toBe(1);
			expect(
				listLayersWithNodes(plan).map(({ nodes }) =>
					nodes.map(({ nodeIndex }) => nodeIndex),
				),
			).toEqual([[0, 1]]);
			expect(getNodeBounds(plan, 1)).toMatchObject({ minX: 40, maxX: 50 });
			expect(getTransformSlot(plan, 1)).toBe(
				docCaches.getElementSlot("preview"),
			);
			expect(planPreviews([]).structure).toBe(base.structure);
		});

		it("should draw the document's object when a preview has its id", () => {
			const { document, planPreviews } = createPreviewHarness([
				createRectPath("p1", 0, 0, 30, 30),
			]);

			const plan = planPreviews([
				createRectPath("p1", 500, 0, 30, 30),
				mockGroup("ghost", ["p1", "own"]),
				createRectPath("own", 0, 0, 10, 10),
			]);

			expect(plan.transient.elementsMap.get("p1")).toBe(document.objects.p1);
			expect(findNodeById(plan, "p1")).toBe(plan.structure.nodesByIndex[0]);
			expect(findNodeById(plan, "ghost")).toMatchObject({
				children: [{ elementId: "own" }],
			});
		});

		it("should cull a preview outside the view", () => {
			const { planPreviews } = createPreviewHarness([]);

			const plan = planPreviews([
				createRectPath("near", 0, 0, 10, 10),
				createRectPath("far", 9_000, 0, 10, 10),
			]);

			expect([...plan.drawModeByNode]).toEqual([
				DrawNodeMode.Inline,
				DrawNodeMode.Hidden,
			]);
		});

		it("should cull the masked preview by the view and bake its mask", () => {
			const { planPreviews } = createPreviewHarness([
				createRectPath("content", 0, 0, 60, 60),
			]);

			const plan = planPreviews([
				{
					...createRectPath("owner", 0, 0, 60, 60),
					mask: { elementIds: ["content"] },
				},
			]);

			const owner = findNodeById(plan, "owner");
			expect(owner && isLayerContent(plan, owner.nodeIndex)).toBe(true);
			expect(listMasks(plan)).toMatchObject([
				{ sourceIds: ["content"], ignoresView: false },
			]);
		});

		it("should isolate the layer only while a preview locks to its alpha", () => {
			const { planPreviews } = createPreviewHarness([
				createRectPath("p1", 0, 0, 30, 30),
			]);
			const isIsolated = (plan: ScenePlan) =>
				listLayersWithNodes(plan)[0].layer.requiresLayerIsolation;

			const locked: Path = {
				...createRectPath("locked", 0, 0, 10, 10),
				compositionMode: "alpha-lock",
			};

			expect(isIsolated(planPreviews([locked]))).toBe(true);
			expect(isIsolated(planPreviews([]))).toBe(false);
		});

		it("should plan the content of a pattern that only a preview uses", () => {
			const { planPreviews } = createPreviewHarness(
				[createRectPath("cell", 9_000, 9_000, 10, 10)],
				[],
			);
			const preview: Path = {
				...createRectPath("preview", 0, 0, 40, 40),
				filters: [
					{
						uid: "fill-1",
						processor: "fill",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							version: "1",
							params: { fill: { type: "pattern", defId: "tile" } },
						},
					} as Filter,
				],
			};

			const plan = planPreviews([preview]);

			expect(plan.structure.usedDefIds.patternIds.size).toBe(0);
			expect([...getUsedDefIds(plan).patternIds]).toEqual(["tile"]);
			const [cell] = plan.transient.defContentById.get("tile") ?? [];
			expect(cell).toMatchObject({ elementId: "cell" });
			expect(plan.drawModeByNode[cell.nodeIndex]).toBe(DrawNodeMode.Inline);
		});

		it("should reuse the plan until the previews or the document change", () => {
			const { document, docCaches } = createPreviewHarness([
				createRectPath("p1", 0, 0, 30, 30),
			]);
			const transientElements = toTransientElements([
				createRectPath("preview", 0, 0, 10, 10),
			]);
			const resolve = (
				doc: Document,
				entries: ReturnType<typeof toTransientElements>,
			) =>
				resolveTransientPlan(
					doc,
					resolveDocumentPlanStructure(doc, docCaches, {
						changedElements: { upserted: new Set(["p1"]), deleted: new Set() },
					}),
					docCaches,
					entries,
				);
			const first = resolve(document, transientElements);

			expect(resolve(document, transientElements)).toBe(first);
			expect(resolve(document, new Map(transientElements))).not.toBe(first);
			const edited = { ...document, objects: { ...document.objects } };
			expect(resolve(edited, transientElements)).not.toBe(first);
		});
	});

	it("should draw isolated wash strokes from a bake and honor elementFilter subtree masks", () => {
		const device = createStubDevice();
		const docCaches = new DocumentCaches(device, "doc-plan-wash");

		const plainPath = createRectPath("p-plain", 0, 0, 40, 40);
		const washPath: Path = {
			...createRectPath("p-wash", 50, 50, 40, 40),
			filters: [
				{
					uid: "wash-stroke",
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
							},
							brushSettings: {
								version: 2,
								engine: "ribbon",
								paintMode: "wash",
								strokeOpacity: 0.5,
								properties: { size: { base: 20 }, flow: { base: 1 } },
								randomSeed: 1,
							},
						},
					},
				},
			],
		};
		const group = mockGroup("g-sub", ["p-wash"]);
		const layer = mockLayer("layer-1", ["p-plain", "g-sub"]);
		const doc = mockDocument([plainPath, group, washPath], [layer]);

		const plan = planTestScene(doc, doc.viewport, docCaches, {
			cullBounds: null,
		});
		const washIdx = plan.structure.nodeIndexById.get("p-wash") ?? -1;
		expect(plan.drawModeByNode[washIdx]).toBe(DrawNodeMode.PrebakedSurface);

		const filteredPlan = planTestScene(doc, doc.viewport, docCaches, {
			cullBounds: null,
			elementFilter: new Set(["p-wash"]),
		});
		const plainIdx = filteredPlan.structure.nodeIndexById.get("p-plain") ?? -1;
		const groupIdx = filteredPlan.structure.nodeIndexById.get("g-sub") ?? -1;
		expect(filteredPlan.drawModeByNode[plainIdx]).toBe(DrawNodeMode.Hidden);
		expect(filteredPlan.drawModeByNode[groupIdx]).not.toBe(DrawNodeMode.Hidden);
		expect(filteredPlan.drawModeByNode[washIdx]).toBe(
			DrawNodeMode.PrebakedSurface,
		);

		docCaches.destroy();
	});
});

function createRectPath(
	id: string,
	x: number,
	y: number,
	w: number,
	h: number,
): Path {
	return {
		...mockPath(id),
		segments: createRectSegments(x, y, w, h),
	};
}

function createRectSegments(
	x: number,
	y: number,
	w: number,
	h: number,
): PathSegment[] {
	const zero = { x: 0, y: 0 };
	const base = {
		cp1: zero,
		cp2: zero,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
	};
	return [
		{ ...base, start: { x, y }, end: { x: x + w, y }, isMoved: true },
		{ ...base, end: { x: x + w, y: y + h }, isMoved: false },
		{ ...base, end: { x, y: y + h }, isMoved: false },
		{ ...base, end: { x, y }, isMoved: false, isClosed: true },
	];
}

function createStubDevice(): GPUDevice {
	return {
		limits: {
			maxStorageBufferBindingSize: 128 * 1024 * 1024,
			maxBufferSize: 256 * 1024 * 1024,
		},
		createBuffer: vi.fn(() => ({
			destroy: vi.fn(),
		})),
	} as unknown as GPUDevice;
}

/** A document of `elements`, planned with previews in its only layer. */
function createPreviewHarness(
	elements: AnyArtObject[],
	rootIds: string[] = elements.map(({ id }) => id),
) {
	const document: Document = {
		...mockDocument(elements, [mockLayer("layer-1", rootIds)]),
		defs: {
			tile: { id: "tile", kind: "pattern", rootElementIds: ["cell"] },
		} as unknown as Document["defs"],
	};
	const docCaches = new DocumentCaches(createStubDevice(), "doc-previews");
	return {
		document,
		docCaches,
		planPreviews: (previews: AnyArtObject[]): ScenePlan =>
			planTestScene(document, { x: 0, y: 0, zoom: 1, rotation: 0 }, docCaches, {
				targetSize: { width: 400, height: 400 },
				filterLookup,
				transientElements: toTransientElements(previews),
			}),
	};
}

/** Children of a preview are looked up by id and have no node on their own. */
function toTransientElements(previews: readonly AnyArtObject[]) {
	const childIds = new Set(
		previews.flatMap((preview) =>
			preview.type === "group" ? preview.childIds : [],
		),
	);
	return new Map(
		previews.map((element) => [
			element.id,
			{ element, layerId: "layer-1", topLevel: !childIds.has(element.id) },
		]),
	);
}

/** Plan a document whose only layer holds `rootIds`, the first element by default. */
function planElements(
	elements: AnyArtObject[],
	rootIds: string[] = [elements[0].id],
	options: PlanSceneOptions = {},
): ScenePlan {
	return planTestScene(
		mockDocument(elements, [mockLayer("layer-1", rootIds)]),
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		new DocumentCaches(createStubDevice(), "doc-masks"),
		{
			targetSize: { width: 400, height: 400 },
			filterLookup,
			filterHandlers: filterLookup as unknown as FilterRenderer,
			...options,
		},
	);
}

function blurred(path: Path): Path {
	return {
		...path,
		filters: [
			{
				uid: `${path.id}-blur`,
				processor: "test-blur",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: {} },
			},
		],
	};
}

function listMasks({ bakeQueue }: ScenePlan) {
	return bakeQueue.flatMap((task) =>
		task.kind === "bake-mask" && task.plan ? [task.plan] : [],
	);
}

/** Kind, drawn elements, and last consumer of each task. */
function listBakes(plan: ScenePlan) {
	return plan.bakeQueue.map((task) => {
		const drawn =
			"element" in task
				? task.element.id
				: task.kind === "bake-color-atlas"
					? task.items.map(({ ownSurface }) => ownSurface.element.id).join()
					: task.kind === "bake-mask"
						? task.plan?.sourceIds.join()
						: task.defId;
		return [task.kind, drawn, task.lastConsumer];
	});
}

function stroke(uid: string): StrokeAppearance {
	return {
		uid,
		processor: "stroke",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
				},
				brushSettings: createDefaultBrushSettings(),
			},
		},
	};
}

/** The structure after `changed` replaces an element of an already planned
 *  document, updated from a change list with warm caches. */
function planChange(
	elements: AnyArtObject[],
	rootIds: string[],
	changed: AnyArtObject,
	lookup: FilterCapabilityLookup = filterLookup,
): DocumentPlanStructure {
	const before = mockDocument(elements, [mockLayer("layer-1", rootIds)]);
	const after: Document = {
		...before,
		objects: { ...before.objects, [changed.id]: changed },
	};
	const docCaches = new DocumentCaches(createStubDevice(), "doc-change");
	const localBoundsCache: LocalBoundsCache = new Map();
	const options = { localBoundsCache, filterLookup: lookup };
	resolveDocumentPlanStructure(before, docCaches, options);
	return resolveDocumentPlanStructure(after, docCaches, {
		...options,
		changedElements: { upserted: new Set([changed.id]), deleted: new Set() },
	});
}

function expectSameBoundsAsRebuild(
	elements: AnyArtObject[],
	rootIds: string[],
	changed: AnyArtObject,
): void {
	const updated = planChange(elements, rootIds, changed);
	const rebuilt = resolveDocumentPlanStructure(
		mockDocument(
			elements.map((element) =>
				element.id === changed.id ? changed : element,
			),
			[mockLayer("layer-1", rootIds)],
		),
		new DocumentCaches(createStubDevice(), "doc-rebuilt"),
		{ filterLookup },
	);
	expect([...updated.expandedWorldBoundsByNode]).toEqual([
		...rebuilt.expandedWorldBoundsByNode,
	]);
}

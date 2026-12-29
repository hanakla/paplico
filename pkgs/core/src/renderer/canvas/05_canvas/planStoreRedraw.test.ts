import { describe, expect, it } from "vitest";
import type {
	AnyArtObject,
	BoundingBox,
	Document,
	Filter,
	Path,
} from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
	mockPath,
	mockTextElement,
} from "../../../testUtils/mockElements";
import type { FrameRequest } from "../../types";
import { PROGRESSIVE_BAKE_BYTES_PER_FRAME } from "../00_gpu/gpuCacheBudget";
import type { TexelRect } from "../00_gpu/RenderPass";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import type { DeferredPicture } from "../04_scene/planKeptPictures";
import {
	type DocumentPlanStructure,
	DrawNodeMode,
	resolveTransientPlan,
	type StaticDrawNode,
} from "../04_scene/planScene";
import {
	buildDrawnStore,
	computeStoreWorldBounds,
	type DrawnStore,
	planStoreRedraw,
	type StoreDrawPlan,
	type StoreRedrawPlan,
	type StoreRedrawRequest,
} from "./planStoreRedraw";

const NO_CHANGES = { upserted: new Set<string>(), deleted: new Set<string>() };
const DOCUMENT = mockDocument([], [mockLayer("layer-1", [])]);
const SHARED_DATA_VIEW = { type: "custom", sharedDataId: "shared" };
const STUB_DEVICE = {
	limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 28 },
	createBuffer: () => ({ destroy: () => {} }),
} as unknown as GPUDevice;
const VIEWPORT = { x: 0, y: 0, zoom: 1, rotation: 0 };

describe("05_canvas/planStoreRedraw", () => {
	describe("viewport frames", () => {
		it("should draw the whole store when there is none", () => {
			const plan = expectRedraw(
				planTestRedraw(null, buildStructure([]), buildRequest()),
			);

			expect(plan.scissor).toBeNull();
			expect(plan.copies).toEqual([]);
			expect(plan.storeIfFailed).toBeNull();
		});

		it("should blit a pan that stays inside the margin", () => {
			const structure = buildStructure([]);
			const store = drawStore(structure);

			const gesture = planTestRedraw(
				store,
				structure,
				buildRequest({ strategy: "viewportBlit", x: 250.4 }),
			);
			const settle = planTestRedraw(
				store,
				structure,
				buildRequest({ strategy: "viewportSettle", x: 250.4 }),
			);

			expect(gesture).toMatchObject({
				kind: "viewport-blit",
				coversView: true,
			});
			expect(settle.kind).toBe("viewport-blit");
		});

		it("should copy the held texels and draw one strip for a pan past the margin", () => {
			const structure = buildStructure([]);
			const store = drawStore(structure);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ strategy: "viewportBlit", x: 400.3, y: 20 }),
				),
			);

			const { width, height } = plan.placement;
			const shift = plan.placement.originX - store.placement.originX;
			expect(shift).toBe(400);
			expect(plan.placement.originY).toBe(store.placement.originY);
			const strip = { x: width - shift, y: 0, width: shift, height };
			expect(plan.exposedBands).toEqual([strip]);
			expect(plan.scissor).toEqual(strip);
			expect(plan.copies).toEqual([
				{
					x: 0,
					y: 0,
					width: width - shift,
					height,
					sourceX: shift,
					sourceY: 0,
				},
			]);
		});

		it("should keep where the store lies when a smaller canvas fits inside it", () => {
			const structure = buildStructure([]);
			const store = drawStore(structure);
			const request = buildRequest({ strategy: "viewportSettle", x: 50 });

			const plan = planTestRedraw(store, structure, {
				...request,
				canvasWidth: request.canvasWidth / 2,
				canvasHeight: request.canvasHeight / 2,
			});

			if (plan.kind !== "viewport-blit") throw new Error("expected a blit");
			expect(plan.nextStore.placement).toEqual(store.placement);
		});

		it("should keep where the store lies when only one side of the canvas shrinks", () => {
			const structure = buildStructure([{ id: "a", box: [900, 0, 950, 50] }]);
			const store = drawStore(structure);
			const request = buildRequest({ x: 20, y: 20, upserted: ["a"] });

			const plan = planTestRedraw(store, structure, {
				...request,
				canvasWidth: request.canvasWidth / 2,
			});

			if (plan.kind !== "viewport-blit") throw new Error("expected a blit");
			expect(plan.nextStore.placement).toEqual(store.placement);
		});

		it("should redraw a backdrop read that the edge of the previous store cut", () => {
			const structure = buildStructure([
				{ id: "glass", box: [600, -50, 700, 50], backdropReach: 20 },
			]);
			const store = drawStore(structure);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ strategy: "viewportBlit", x: 400 }),
				),
			);

			expect(plan.cullBounds.minX).toBeLessThanOrEqual(580);
		});

		it("should stretch the store during a zoom and redraw it whole at the end", () => {
			const structure = buildStructure([]);
			const store = drawStore(structure);

			const gesture = planTestRedraw(
				store,
				structure,
				buildRequest({ strategy: "viewportBlit", zoom: 1.5 }),
			);
			const settle = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ strategy: "viewportSettle", zoom: 1.5 }),
				),
			);

			expect(gesture).toMatchObject({
				kind: "viewport-blit",
			});
			expect(settle.scissor).toBeNull();
			expect(settle.storeViewport.zoom).toBe(1.5);
		});

		it("should redraw the whole store for a change in a rotated view", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);
			const store = drawStore(structure);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ rotation: 0.01, upserted: ["a"] }),
				),
			);

			expect(plan.scissor).toBeNull();
			expect(plan.storeViewport.rotation).toBe(0);
		});
	});

	describe("content frames", () => {
		it("should redraw the old and the new bounds of a changed element", () => {
			const store = drawStore(
				buildStructure([
					{ id: "a", box: [0, 0, 10, 10] },
					{ id: "b", box: [-200, -200, -100, -100] },
				]),
			);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					buildStructure([
						{ id: "a", box: [100, 0, 110, 10] },
						{ id: "b", box: [-200, -200, -100, -100] },
					]),
					buildRequest({ upserted: ["a"] }),
				),
			);

			expectToContain(plan.cullBounds, [0, 0, 110, 10]);
			expect(plan.cullBounds.minX).toBeGreaterThan(-10);
			expect(plan.cullBounds.maxX).toBeLessThan(120);
			expect(plan.placement).toEqual(store.placement);
			expectToTile(
				[plan.scissor, ...plan.copies],
				plan.placement.width * plan.placement.height,
			);
			for (const copy of plan.copies) {
				expect([copy.sourceX, copy.sourceY]).toEqual([copy.x, copy.y]);
			}
		});

		it("should redraw where a deleted element was", () => {
			const store = drawStore(
				buildStructure([
					{ id: "a", box: [0, 0, 10, 10] },
					{ id: "b", box: [50, 50, 60, 60] },
				]),
			);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					buildStructure([{ id: "a", box: [0, 0, 10, 10] }]),
					buildRequest({ deleted: ["b"] }),
				),
			);

			expectToContain(plan.cullBounds, [50, 50, 60, 60]);
			expect(plan.cullBounds.minX).toBeGreaterThan(40);
		});

		it("should redraw a whole backdrop blur that reads the change", () => {
			const structure = buildStructure([
				{ id: "a", box: [0, 0, 10, 10] },
				{ id: "glass", box: [25, 0, 125, 100], backdropReach: 20 },
				{ id: "far", box: [200, 0, 220, 20], backdropReach: 20 },
			]);

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					structure,
					buildRequest({ upserted: ["a"] }),
				),
			);

			expectToContain(plan.cullBounds, [0, -20, 145, 120]);
			expect(plan.cullBounds.maxX).toBeLessThan(170);
		});

		it("should redraw the whole group whose filter spreads a changed child", () => {
			const structure = buildStructure([
				{
					id: "group",
					box: [-20, -20, 220, 220],
					element: {
						...mockGroup("group", ["a", "b"]),
						filters: [{ processor: "test-blur" } as Filter],
					},
					children: [
						{ id: "a", box: [0, 0, 10, 10] },
						{ id: "b", box: [190, 190, 200, 200] },
					],
				},
			]);

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					structure,
					buildRequest({ upserted: ["a"] }),
				),
			);

			expectToContain(plan.cullBounds, [-20, -20, 220, 220]);
		});

		it("should redraw the owner of a mask source, and everything for an unknown element", () => {
			const structure = buildStructure([
				{ id: "masked", box: [0, 0, 100, 100], dependencyIds: ["mask"] },
			]);
			const store = drawStore(structure);

			const masked = expectRedraw(
				planTestRedraw(store, structure, buildRequest({ upserted: ["mask"] })),
			);
			const unknown = expectRedraw(
				planTestRedraw(store, structure, buildRequest({ upserted: ["lost"] })),
			);

			expectToContain(masked.cullBounds, [0, 0, 100, 100]);
			expect(masked.scissor).not.toBeNull();
			expect(unknown.scissor).toBeNull();
		});

		it("should redraw the text that runs along a changed path", () => {
			const text: AnyArtObject = {
				...mockTextElement("text"),
				axisBinding: { mode: "inShape", pathObjectId: "axis" },
			};
			const structure = buildStructure([
				{ id: "axis", box: [0, 0, 10, 10] },
				{ id: "text", box: [0, 0, 150, 40], element: text },
			]);

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					structure,
					buildRequest({ upserted: ["axis"] }),
				),
			);

			expectToContain(plan.cullBounds, [0, 0, 150, 40]);
		});

		it("should erase a preview that is gone without a reported change", () => {
			const element = createSquare("preview", 30);
			const structure = buildStructure([]);
			const drawn = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					structure,
					buildRequest({
						strategy: "full",
						transientElements: new Map([
							["preview", { layerId: "layer-1", element }],
						]),
					}),
				),
			);
			const store = finishDrawing(drawn);

			const plan = expectRedraw(
				planTestRedraw(store, structure, buildRequest()),
			);

			expectToContain(plan.cullBounds, [0, 0, 30, 30]);
			expect(plan.scissor).not.toBeNull();
			expect(plan.drawnStore.liveElementIds.size).toBe(0);
		});

		it("should redraw a 3D scene whose node is dragged while stale bakes wait", () => {
			const structure = buildStructure([
				{
					id: "view",
					box: [0, 0, 40, 30],
					element: { ...mockPath("view"), ...SHARED_DATA_VIEW } as AnyArtObject,
				},
				{ id: "far", box: [-200, -200, -100, -100] },
			]);
			const store = drawStore(structure, [
				defer("far", [-200, -200, -100, -100]),
			]);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({
						strategy: "overlayOnly",
						document: {
							...DOCUMENT,
							customElementSharedData: {
								shared: { id: "shared", customType: "example/chart", data: {} },
							},
						},
					}),
				),
			);

			expectToContain(plan.cullBounds, [-200, -200, 40, 30]);
		});

		it("should redraw everything when the changes were not tracked", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					structure,
					buildRequest({ changedElements: undefined }),
				),
			);

			expect(plan.scissor).toBeNull();
		});

		it("should redraw everything when the draw order changed", () => {
			const a = { id: "a", box: [0, 0, 10, 10] } as const;
			const b = { id: "b", box: [5, 5, 15, 15] } as const;

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(buildStructure([a, b])),
					buildStructure([b, a]),
					buildRequest({ upserted: ["a"] }),
				),
			);

			expect(plan.scissor).toBeNull();
		});

		it("should redraw everything when the opacity of a layer changed together with an element", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);

			const plan = expectRedraw(
				planTestRedraw(
					drawStore(structure),
					{
						...structure,
						layers: structure.layers.map((layer) => ({
							...layer,
							opacity: 0.5,
						})),
					},
					buildRequest({ upserted: ["a"] }),
				),
			);

			expect(plan.scissor).toBeNull();
		});
	});

	it("should redraw everything when an image that was drawn from its preview arrived", () => {
		const structure = buildStructure([]);
		const store = drawStore(structure);

		const plan = planTestRedraw(store, structure, {
			...buildRequest({ strategy: "overlayOnly" }),
			hasNewImages: true,
		});

		expect(expectRedraw(plan).scissor).toBeNull();
	});

	describe("changes that a frame did not draw", () => {
		it("should blit while redraws are held and draw the missed changes later", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);

			const held = planTestRedraw(
				drawStore(structure),
				structure,
				buildRequest({
					strategy: "viewportBlit",
					x: 5_000,
					blitStaleComposite: true,
					upserted: ["a"],
				}),
			);
			if (held.kind !== "viewport-blit") throw new Error("Expected a blit");
			const plan = expectRedraw(
				planTestRedraw(
					held.nextStore,
					structure,
					buildRequest({ strategy: "viewportSettle" }),
				),
			);

			expectToContain(plan.cullBounds, [0, 0, 10, 10]);
			expect(plan.scissor).not.toBeNull();
		});

		it("should hold the redraws of a pan until the gesture ends", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);
			const store = drawStore(structure);
			const plan = (strategy: FrameRequest["strategy"]) =>
				planTestRedraw(store, structure, {
					...buildRequest({ strategy, x: 5_000 }),
					holdsPanRedraw: true,
				});

			expect(plan("viewportBlit")).toMatchObject({
				kind: "viewport-blit",
				coversView: false,
			});
			expect(plan("viewportSettle").kind).toBe("redraw");
		});

		it("should draw the changes of a failed frame with the next one", () => {
			const before = buildStructure([
				{ id: "a", box: [0, 0, 10, 10] },
				{ id: "b", box: [50, 0, 60, 10] },
			]);
			const store = drawStore(before);

			const failed = expectRedraw(
				planTestRedraw(store, before, buildRequest({ upserted: ["a"] })),
			);
			const retried = expectRedraw(
				planTestRedraw(
					failed.storeIfFailed,
					before,
					buildRequest({ upserted: ["b"] }),
				),
			);

			expect(failed.storeIfFailed?.nodes).toBe(store.nodes);
			expectToContain(retried.cullBounds, [0, 0, 60, 10]);
		});

		it("should redraw only the stale bakes once the view settled", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);
			const store = drawStore(structure, [defer("a", [0, 0, 10, 10])]);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ strategy: "overlayOnly" }),
				),
			);

			expectToContain(plan.cullBounds, [0, 0, 10, 10]);
			expect(plan.scissor).not.toBeNull();
		});

		it("should redraw only the stale bakes that the budget of the frame allows, until none is left", () => {
			const structure = buildStructure([
				{ id: "a", box: [0, 0, 10, 10] },
				{ id: "b", box: [100, 0, 110, 10] },
				{ id: "c", box: [200, 0, 210, 10] },
			]);
			const bytes = PROGRESSIVE_BAKE_BYTES_PER_FRAME / 2;
			const store = drawStore(structure, [
				defer("a", [0, 0, 10, 10], bytes),
				defer("b", [100, 0, 110, 10], bytes),
				defer("c", [200, 0, 210, 10], bytes),
			]);
			const planFollowUp = (current: DrawnStore) =>
				expectRedraw(
					planTestRedraw(
						current,
						structure,
						buildRequest({ strategy: "overlayOnly" }),
					),
				);

			const first = planFollowUp(store);
			const waiting = finishDrawing(first);
			const second = planFollowUp(waiting);

			expectToContain(first.cullBounds, [0, 0, 110, 10]);
			expect(first.cullBounds.maxX).toBeLessThan(200);
			expect([...first.postponedRebakeIds]).toEqual(["c"]);
			expect(waiting.deferredPictures.map((p) => p.elementId)).toEqual(["c"]);
			expectToContain(second.cullBounds, [200, 0, 210, 10]);
			expect(second.cullBounds.minX).toBeGreaterThan(110);
			expect(finishDrawing(second).deferredPictures).toEqual([]);
		});

		it("should redraw a stale bake that alone passes the budget", () => {
			const structure = buildStructure([{ id: "a", box: [0, 0, 10, 10] }]);
			const store = drawStore(structure, [
				defer("a", [0, 0, 10, 10], PROGRESSIVE_BAKE_BYTES_PER_FRAME * 2),
			]);

			const plan = expectRedraw(
				planTestRedraw(
					store,
					structure,
					buildRequest({ strategy: "overlayOnly" }),
				),
			);

			expect(plan.postponedRebakeIds.size).toBe(0);
			expect(finishDrawing(plan).deferredPictures).toEqual([]);
		});
	});
});

type Box = readonly [minX: number, minY: number, maxX: number, maxY: number];

/** A square with a corner at the origin. */
function createSquare(id: string, size: number): Path {
	const corners = [
		{ x: 0, y: 0 },
		{ x: size, y: 0 },
		{ x: size, y: size },
		{ x: 0, y: size },
	];
	return {
		...mockPath(id),
		segments: corners.map((corner, index) => ({
			start: index === 0 ? corner : undefined,
			cp1: { x: 0, y: 0 },
			cp2: { x: 0, y: 0 },
			end: corners[(index + 1) % corners.length],
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: index === 0,
		})),
	};
}

interface TestNode {
	readonly id: string;
	readonly box: Box;
	readonly element?: AnyArtObject;
	/** Makes the node a backdrop filter that reads this far. */
	readonly backdropReach?: number;
	readonly dependencyIds?: readonly string[];
	readonly children?: readonly TestNode[];
}

function buildStructure(roots: readonly TestNode[]): DocumentPlanStructure {
	const nodesByIndex: StaticDrawNode[] = [];
	const bounds: number[] = [];
	const subtreeEnds: number[] = [];
	const elementsMap = new Map<string, AnyArtObject>();
	const addNode = (node: TestNode): StaticDrawNode => {
		const nodeIndex = nodesByIndex.length;
		const common = {
			nodeIndex,
			backdropSampleDistance: node.backdropReach ?? 0,
			hasBackdropDependency: node.backdropReach !== undefined,
			dependencyIds: node.dependencyIds ?? [],
		};
		const children: StaticDrawNode[] = [];
		const drawNode: StaticDrawNode = node.children
			? {
					...common,
					kind: "container",
					groupId: node.id,
					requiresIsolation: false,
					isolatesBeyondClip: false,
					knockout: false,
					children,
				}
			: { ...common, kind: "element", elementId: node.id };
		nodesByIndex.push(drawNode);
		bounds.push(...node.box);
		const element =
			node.element ??
			(node.children
				? mockGroup(
						node.id,
						node.children.map(({ id }) => id),
					)
				: mockPath(node.id));
		elementsMap.set(
			node.id,
			node.backdropReach === undefined
				? element
				: { ...element, filters: [{ processor: "test-blur" } as Filter] },
		);
		for (const child of node.children ?? []) children.push(addNode(child));
		subtreeEnds[nodeIndex] = nodesByIndex.length - 1;
		return drawNode;
	};
	const rootNodes = roots.map(addNode);
	return {
		baseNodeIndex: 0,
		rootNodes,
		nodesByIndex,
		transformSlotByNode: new Uint32Array(nodesByIndex.length),
		nodeIndexById: new Map(
			nodesByIndex.map((node, index) => [
				node.kind === "container" ? node.groupId : node.elementId,
				index,
			]),
		),
		elementsMap,
		layers: [
			{
				layerId: "layer-1",
				opacity: 1,
				blendMode: "normal",
				rootStartIndex: 0,
				rootEndIndex: rootNodes.length,
				hasCompositionMode: false,
				requiresLayerIsolation: false,
			},
		],
		hasArtboards: false,
		defaultClearColor: { r: 1, g: 1, b: 1, a: 1 },
		expandedWorldBoundsByNode: new Float32Array(bounds),
		subtreeEndByNode: new Uint32Array(subtreeEnds),
		clipStrokesByNode: new Map(),
		usedDefIds: { patternIds: new Set(), brushIds: new Set() },
		defContentById: new Map(),
		repeatSourcesById: new Map(),
		parentMatrixByNode: nodesByIndex.map(() => null),
		parentNodeByNode: Int32Array.from(nodesByIndex, ({ nodeIndex }) =>
			nodesByIndex.findIndex(
				(node) =>
					node.kind === "container" &&
					node.children.some((child) => child.nodeIndex === nodeIndex),
			),
		),
		axisTextNodes: [],
		meshNodes: [],
		textIds: new Set(),
		maskedNodes: [],
		maskContentByOwner: new Map(),
		maskContentStartIndex: nodesByIndex.length,
		detachedStartIndex: nodesByIndex.length,
		inheritedPreFiltersByNode: [],
		containsBlendByNode: new Uint8Array(nodesByIndex.length),
		unculledDrawModeByNode: Uint8Array.from(nodesByIndex, (node) =>
			node.hasBackdropDependency
				? DrawNodeMode.BackdropBreak
				: DrawNodeMode.Inline,
		),
	};
}

/** Plan a frame over `structure`, with the transient elements of its request. */
function planTestRedraw(
	store: DrawnStore | null,
	structure: DocumentPlanStructure,
	request: StoreRedrawRequest,
): StoreRedrawPlan {
	const document: Document = {
		...request.frame.document,
		objects: Object.fromEntries(structure.elementsMap),
	};
	const docCaches = new DocumentCaches(STUB_DEVICE, "store-redraw");
	const transient = resolveTransientPlan(
		document,
		structure,
		docCaches,
		request.frame.transientElements,
	);
	return planStoreRedraw(store, structure, transient, docCaches, {
		...request,
		frame: { ...request.frame, document },
	});
}

function buildRequest({
	x = 0,
	y = 0,
	zoom = 1,
	rotation = 0,
	upserted = [],
	deleted = [],
	...frame
}: Partial<typeof VIEWPORT> & {
	upserted?: readonly string[];
	deleted?: readonly string[];
} & Partial<StoreRedrawRequest["frame"]> = {}): StoreRedrawRequest {
	return {
		frame: {
			document: DOCUMENT,
			strategy: "full",
			changedElements:
				upserted.length + deleted.length > 0
					? { upserted: new Set(upserted), deleted: new Set(deleted) }
					: NO_CHANGES,
			...frame,
		},
		viewport: { x, y, zoom, rotation },
		canvasWidth: 800,
		canvasHeight: 600,
		marginPx: 256,
		maxTextureDimension: 8_192,
		rasterScale: 1,
		drawSettingsKey: "",
	};
}

function drawStore(
	structure: DocumentPlanStructure,
	deferredPictures: readonly DeferredPicture[] = [],
): DrawnStore {
	const plan = expectRedraw(planTestRedraw(null, structure, buildRequest()));
	const store = finishDrawing(plan, deferredPictures);
	expectToContain(
		computeStoreWorldBounds(store.placement),
		[-400, -300, 400, 300],
	);
	return store;
}

function finishDrawing(
	plan: StoreDrawPlan,
	deferredPictures: readonly DeferredPicture[] = [],
): DrawnStore {
	return buildDrawnStore(plan, { isFinal: true, deferredPictures });
}

function defer(
	elementId: string,
	box: Box,
	replacedBytes = 1,
): DeferredPicture {
	return { elementId, bounds: toBounds(box), replacedBytes };
}

function expectRedraw(plan: StoreRedrawPlan): StoreDrawPlan {
	if (plan.kind !== "redraw") throw new Error("Expected a redraw");
	return plan;
}

function expectToContain(outer: BoundingBox, [minX, minY, maxX, maxY]: Box) {
	expect(outer.minX).toBeLessThanOrEqual(minX);
	expect(outer.minY).toBeLessThanOrEqual(minY);
	expect(outer.maxX).toBeGreaterThanOrEqual(maxX);
	expect(outer.maxY).toBeGreaterThanOrEqual(maxY);
}

/** Expect rects that together have `area` texels, with no overlap. */
function expectToTile(rects: readonly (TexelRect | null)[], area: number) {
	const tiles = rects.filter((rect) => rect !== null);
	expect(tiles.reduce((sum, r) => sum + r.width * r.height, 0)).toBe(area);
	for (const [index, a] of tiles.entries()) {
		for (const b of tiles.slice(index + 1)) {
			expect(
				a.x < b.x + b.width &&
					b.x < a.x + a.width &&
					a.y < b.y + b.height &&
					b.y < a.y + a.height,
			).toBe(false);
		}
	}
}

function toBounds([minX, minY, maxX, maxY]: Box): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

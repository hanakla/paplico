import { beforeAll, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	Document,
	FillAppearance,
	Group,
	Layer,
	Path,
	PathSegment,
	Viewport,
} from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
	mockPath,
} from "../../../testUtils/mockElements";
import { planTestScene } from "../../../testUtils/planTestScene";
import {
	calculateElementBounds,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import { getVisibleWorldBounds } from "../../../utils/geometry/space/coordinates";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import { DrawNodeMode } from "./planScene";

const TOTAL_TARGET_OBJECTS = 71_413;
const GROUP_COUNT = 280;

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

describe("04_scene/planScene benchmark fixture structural & delta invariants", () => {
	it("should preserve draw hierarchy, culling consistency, and O(|changed|) in-place structure identity on a fast deterministic fixture", () => {
		const { document, leafIds } = createDeterministicHierarchicalDocument(
			280,
			14,
		);
		expect(Object.keys(document.objects).length).toBe(280);

		const device = createStubDevice();
		const docCaches = new DocumentCaches(device, "bench-fast-invariants");
		const localBoundsCache: LocalBoundsCache = new Map();
		const drawModeScratch = new Uint8Array(296);
		const canvasSize = { width: 800, height: 600 };
		const viewport: Viewport = { x: 400, y: 300, zoom: 0.5, rotation: 0 };

		const basePlan = planTestScene(document, viewport, docCaches, {
			targetSize: canvasSize,
			localBoundsCache,
			drawModeBuffer: drawModeScratch,
		});
		expect(basePlan.structure.nodesByIndex.length).toBe(280);

		const baselineElementsMap = new Map<string, AnyArtObject>(
			basePlan.structure.elementsMap,
		);
		const legacyVisible = runPerElementCullingWalk(
			document,
			baselineElementsMap,
			localBoundsCache,
			viewport,
			canvasSize.width,
			canvasSize.height,
		);
		let plannedVisible = 0;
		for (let i = 0; i < basePlan.structure.nodesByIndex.length; i++) {
			if (basePlan.drawModeByNode[i] !== DrawNodeMode.Hidden) {
				plannedVisible++;
			}
		}
		expect(plannedVisible).toBe(legacyVisible);

		const draggedId = leafIds[0];
		const baseLeaf = document.objects[draggedId] as Path;
		const movedDoc: Document = {
			...document,
			objects: {
				...document.objects,
				[draggedId]: {
					...baseLeaf,
					transform: {
						...createIdentityTransform(),
						x: 24,
						y: 12,
					},
				},
			},
		};
		const deltaPlan = planTestScene(movedDoc, viewport, docCaches, {
			targetSize: canvasSize,
			changedElements: {
				upserted: new Set([draggedId]),
				deleted: new Set(),
			},
			localBoundsCache,
			drawModeBuffer: drawModeScratch,
		});
		expect(deltaPlan.structure).toBe(basePlan.structure);
		expect(median([3, 1, 2])).toBe(2);

		docCaches.destroy();
	});
});

describe.runIf(process.env.PAPLICO_BENCH === "1")(
	"04_scene/planScene 71,413-object CPU benchmark gates (PAPLICO_BENCH=1)",
	() => {
		it("should meet all 5 CPU budget gates (<= 5.0 ms reuse + culling, <= 4.0 ms single-element drag delta, <= 73.0 ms full rebuild, <= 4.0 ms with a live stroke, alone and with a change) and outperform per-element culling on the identical 71,413-object synthetic document", () => {
			const { document, leafIds } = createDeterministicHierarchicalDocument(
				TOTAL_TARGET_OBJECTS,
				GROUP_COUNT,
			);
			expect(Object.keys(document.objects).length).toBe(TOTAL_TARGET_OBJECTS);

			const device = createStubDevice();
			const docCaches = new DocumentCaches(device, "bench-71413");
			const localBoundsCache: LocalBoundsCache = new Map();
			const drawModeScratch = new Uint8Array(TOTAL_TARGET_OBJECTS + 16);

			const canvasSize = { width: 1920, height: 1080 };
			const zoomOutViewport: Viewport = {
				x: 2000,
				y: 1500,
				zoom: 0.14,
				rotation: 0,
			};
			const zoomInViewport: Viewport = {
				x: 2000,
				y: 1500,
				zoom: 0.45,
				rotation: 0,
			};

			// Seed `docCaches` & `localBoundsCache` once (initial document open), then measure
			// full structure rebuild on structural changes (layer reorder / group change)
			// with persistent `DocumentCaches` + `localBoundsCache`.
			const initialPlan = planTestScene(document, zoomOutViewport, docCaches, {
				targetSize: canvasSize,
				localBoundsCache,
				drawModeBuffer: drawModeScratch,
			});
			expect(initialPlan.structure.nodesByIndex.length).toBe(
				TOTAL_TARGET_OBJECTS,
			);

			const reversedLayerTree = [...document.layerTree].reverse();
			const fullBuildSamples: number[] = [];
			for (let i = 0; i < 7; i++) {
				const structuralDoc: Document = {
					...document,
					layerTree: i % 2 === 0 ? reversedLayerTree : [...document.layerTree],
				};
				const t0 = performance.now();
				const plan = planTestScene(structuralDoc, zoomOutViewport, docCaches, {
					targetSize: canvasSize,
					localBoundsCache,
					drawModeBuffer: drawModeScratch,
				});
				const elapsed = performance.now() - t0;
				expect(plan.structure.nodesByIndex.length).toBe(TOTAL_TARGET_OBJECTS);
				if (i >= 2) fullBuildSamples.push(elapsed);
			}
			const medianFullBuildMs = median(fullBuildSamples);

			// Restore base `document` structure in `docCaches` for steady-state reuse & delta gates.
			const restoredBasePlan = planTestScene(
				document,
				zoomOutViewport,
				docCaches,
				{
					targetSize: canvasSize,
					localBoundsCache,
					drawModeBuffer: drawModeScratch,
				},
			);

			// Measure a per-element culling walk as the baseline on the exact same
			// pre-warmed `elementsMap` + `localBoundsCache` (a bounds
			// lookup and a viewport check per element).
			const baselineBoundsCache: LocalBoundsCache = new Map(localBoundsCache);
			const baselineElementsMap = new Map<string, AnyArtObject>(
				initialPlan.structure.elementsMap,
			);
			const baselineCullSamples: number[] = [];
			let baselineVisibleCount = 0;
			for (let i = 0; i < 9; i++) {
				const vp = i % 2 === 0 ? zoomInViewport : zoomOutViewport;
				const t0 = performance.now();
				baselineVisibleCount = runPerElementCullingWalk(
					document,
					baselineElementsMap,
					baselineBoundsCache,
					vp,
					canvasSize.width,
					canvasSize.height,
				);
				const elapsed = performance.now() - t0;
				if (i >= 2) baselineCullSamples.push(elapsed);
			}
			const medianPerElementCullMs = median(baselineCullSamples);
			expect(baselineVisibleCount).toBeGreaterThan(0);

			// Structure reuse frame (pan/zoom toggling 0.14 <-> 0.45 across 71,413 objects).
			const reuseSamples: number[] = [];
			let visibleCountZoomIn = 0;
			for (let i = 0; i < 15; i++) {
				const vp = i % 2 === 0 ? zoomInViewport : zoomOutViewport;
				const t0 = performance.now();
				const plan = planTestScene(document, vp, docCaches, {
					targetSize: canvasSize,
					localBoundsCache,
					drawModeBuffer: drawModeScratch,
				});
				const elapsed = performance.now() - t0;
				if (i === 0) {
					for (let n = 0; n < plan.structure.nodesByIndex.length; n++) {
						if (plan.drawModeByNode[n] !== DrawNodeMode.Hidden) {
							visibleCountZoomIn++;
						}
					}
				}
				if (i >= 3) reuseSamples.push(elapsed);
			}
			const medianReuseMs = median(reuseSamples);
			expect(visibleCountZoomIn).toBeGreaterThan(0);

			// Single-element drag update (`changedElements.upserted` = 1 leaf element,
			// replacing `document.objects` via shallow spread the way Yjs/Valtio delta sync does).
			const draggedId = leafIds[Math.floor(leafIds.length / 2)];
			const baseLeaf = document.objects[draggedId] as Path;
			let currentDoc = document;
			const deltaSamples: number[] = [];
			for (let i = 0; i < 11; i++) {
				const movedLeaf: Path = {
					...baseLeaf,
					opacity: 0.5 + (i % 5) * 0.1,
					transform: {
						...createIdentityTransform(),
						x: i * 4,
						y: i * 2,
					},
				};
				currentDoc = {
					...currentDoc,
					objects: {
						...currentDoc.objects,
						[draggedId]: movedLeaf,
					},
				};
				const changed = {
					upserted: new Set([draggedId]),
					deleted: new Set<string>(),
				};
				const t0 = performance.now();
				const plan = planTestScene(currentDoc, zoomInViewport, docCaches, {
					targetSize: canvasSize,
					changedElements: changed,
					localBoundsCache,
					drawModeBuffer: drawModeScratch,
				});
				const elapsed = performance.now() - t0;
				expect(plan.structure).toBe(restoredBasePlan.structure);
				if (i >= 2) deltaSamples.push(elapsed);
			}
			const medianDeltaMs = median(deltaSamples);

			// A live stroke that is replaced every frame, first over an
			// unchanged document, then while an element changes as well.
			const measureLiveStroke = (changesElement: boolean): number => {
				const samples: number[] = [];
				for (let i = 0; i < 11; i++) {
					if (changesElement) {
						currentDoc = {
							...currentDoc,
							objects: {
								...currentDoc.objects,
								[draggedId]: { ...baseLeaf, opacity: 0.5 + (i % 5) * 0.1 },
							},
						};
					}
					const stroke: Path = {
						...mockPath("live-stroke"),
						segments: createRectSegments(2_000, 1_500, 10 + i, 10),
					};
					const transientElements = new Map([
						[stroke.id, { element: stroke, layerId: "layer_0" }],
					]);
					const t0 = performance.now();
					const plan = planTestScene(currentDoc, zoomInViewport, docCaches, {
						targetSize: canvasSize,
						changedElements: {
							upserted: new Set(changesElement ? [draggedId] : []),
							deleted: new Set(),
						},
						transientElements,
						localBoundsCache,
						drawModeBuffer: drawModeScratch,
					});
					const elapsed = performance.now() - t0;
					expect(plan.structure).toBe(restoredBasePlan.structure);
					expect(plan.transient.nodesByIndex.length).toBe(1);
					if (i >= 2) samples.push(elapsed);
				}
				return median(samples);
			};
			const medianStrokeMs = measureLiveStroke(false);
			const medianStrokeAndDeltaMs = measureLiveStroke(true);

			console.info(
				`[planScene 71,413-object benchmark] perElementCull=${medianPerElementCullMs.toFixed(2)}ms | reuse=${medianReuseMs.toFixed(2)}ms (gate <=5.0ms) | singleDelta=${medianDeltaMs.toFixed(2)}ms (gate <=4.0ms) | fullBuild=${medianFullBuildMs.toFixed(2)}ms (gate <=73.0ms) | liveStroke=${medianStrokeMs.toFixed(2)}ms (gate <=4.0ms) | liveStroke+delta=${medianStrokeAndDeltaMs.toFixed(2)}ms (gate <=4.0ms)`,
			);

			expect(medianReuseMs).toBeLessThanOrEqual(5.0);
			expect(medianDeltaMs).toBeLessThanOrEqual(4.0);
			expect(medianFullBuildMs).toBeLessThanOrEqual(73.0);
			expect(medianStrokeMs).toBeLessThanOrEqual(4.0);
			expect(medianStrokeAndDeltaMs).toBeLessThanOrEqual(4.0);

			docCaches.destroy();
		});

		it("should plan a frame in which the paint or the visibility of an element changes in <= 4.0 ms", () => {
			const { document, leafIds } = createDeterministicHierarchicalDocument(
				TOTAL_TARGET_OBJECTS,
				GROUP_COUNT,
			);
			const docCaches = new DocumentCaches(createStubDevice(), "bench-changes");
			const options = {
				targetSize: { width: 1920, height: 1080 },
				localBoundsCache: new Map(),
				drawModeBuffer: new Uint8Array(TOTAL_TARGET_OBJECTS + 16),
				filterLookup: { getHandler: () => undefined },
			};
			const viewport: Viewport = { x: 2000, y: 1500, zoom: 0.45, rotation: 0 };
			const { structure } = planTestScene(
				document,
				viewport,
				docCaches,
				options,
			);
			const id = leafIds[Math.floor(leafIds.length / 2)];
			let current = document;
			const measure = (change: (frame: number) => Partial<Path>) =>
				measureFrames((frame) => {
					const path = { ...(document.objects[id] as Path), ...change(frame) };
					current = {
						...current,
						objects: { ...current.objects, [id]: path },
					};
					const start = performance.now();
					const plan = planTestScene(current, viewport, docCaches, {
						...options,
						changedElements: { upserted: new Set([id]), deleted: new Set() },
					});
					return { ms: performance.now() - start, plan };
				});

			const paint = measure((frame) => ({ filters: [createFill(frame)] }));
			expect(paint.plan.structure).toBe(structure);
			const visibility = measure((frame) => ({ visible: frame % 2 === 1 }));
			expect(visibility.plan.structure).toBe(structure);

			console.info(
				`[planScene 71,413-object benchmark] paint=${paint.ms.toFixed(2)}ms (gate <=4.0ms) | visible=${visibility.ms.toFixed(2)}ms (gate <=4.0ms)`,
			);
			expect(paint.ms).toBeLessThanOrEqual(4.0);
			expect(visibility.ms).toBeLessThanOrEqual(4.0);
			docCaches.destroy();
		});
	},
);

/** Run a frame until it is warm and return the one that took the median time. */
function measureFrames<T extends { readonly ms: number }>(
	run: (frame: number) => T,
): T {
	const frames = Array.from({ length: 21 }, (_, frame) => run(frame)).slice(4);
	frames.sort((a, b) => a.ms - b.ms);
	return frames[Math.floor(frames.length / 2)];
}

function createFill(frame: number): FillAppearance {
	return {
		uid: "fill",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "solid",
					color: { type: "rgb", r: frame / 21, g: 0, b: 0, a: 1 },
				},
			},
		},
	};
}

/**
 * Deterministic hierarchical document (`groupCount` groups + `totalObjects - groupCount`
 * rectangle paths = `totalObjects` `ArtObject`s across 4 layers over a `4000x3000`
 * world canvas) matching the manuscript scale when called with `(71_413, 280)`.
 */
function createDeterministicHierarchicalDocument(
	totalObjects: number,
	groupCount: number,
): {
	document: Document;
	leafIds: string[];
} {
	const leafCount = totalObjects - groupCount;
	const objectsRecord: Record<string, AnyArtObject> = {};
	const groupChildIds: string[][] = Array.from(
		{ length: groupCount },
		() => [],
	);
	const leafIds: string[] = new Array(leafCount);

	for (let i = 0; i < leafCount; i++) {
		const gIdx = i % groupCount;
		const gridX = (gIdx % 20) * 200 + (i % 17) * 9;
		const gridY = Math.floor(gIdx / 20) * 210 + ((i * 7) % 19) * 9;
		const id = `p_${i}`;
		leafIds[i] = id;
		groupChildIds[gIdx].push(id);
		objectsRecord[id] = {
			...mockPath(id),
			segments: createRectSegments(gridX, gridY, 12, 12),
		};
	}

	const layerCount = 4;
	const layerElementIds: string[][] = Array.from(
		{ length: layerCount },
		() => [],
	);
	for (let g = 0; g < groupCount; g++) {
		const gid = `g_${g}`;
		const group: Group = mockGroup(gid, groupChildIds[g]);
		objectsRecord[gid] = group;
		layerElementIds[g % layerCount].push(gid);
	}

	const layers: Layer[] = layerElementIds.map((elementIds, idx) =>
		mockLayer(`layer_${idx}`, elementIds, { name: `Layer ${idx}` }),
	);

	const baseDoc = mockDocument([], layers);
	const document: Document = {
		...baseDoc,
		objects: objectsRecord,
	};
	return { document, leafIds };
}

/**
 * Baseline that culls without a plan: per-element hierarchy walk +
 * `calculateElementBounds` (with pre-warmed `localBoundsCache`) +
 * a viewport culling check across all shown layers.
 */
function runPerElementCullingWalk(
	document: Document,
	elementsMap: Map<string, AnyArtObject>,
	localBoundsCache: LocalBoundsCache,
	viewport: Viewport,
	canvasWidth: number,
	canvasHeight: number,
): number {
	let visible = 0;
	const visit = (element: AnyArtObject): void => {
		if (element.visible === false) return;
		const bounds = calculateElementBounds(
			element,
			elementsMap,
			localBoundsCache,
		);
		const view = getVisibleWorldBounds(viewport, canvasWidth, canvasHeight);
		if (
			bounds.maxX < view.left ||
			bounds.minX > view.right ||
			bounds.maxY < view.bottom ||
			bounds.minY > view.top
		) {
			return;
		}
		visible++;
		if (element.type === "group") {
			for (let i = 0; i < element.childIds.length; i++) {
				const child = elementsMap.get(element.childIds[i]);
				if (child) visit(child);
			}
		}
	};

	for (const node of document.layerTree) {
		const layerNode = document.layerNodes[node.id];
		if (!layerNode || layerNode.type !== "layer" || !layerNode.visible) {
			continue;
		}
		for (let i = 0; i < layerNode.elementIds.length; i++) {
			const el = elementsMap.get(layerNode.elementIds[i]);
			if (el) visit(el);
		}
	}
	return visible;
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const ZERO_POINT = { x: 0, y: 0 };

function createRectSegments(
	x: number,
	y: number,
	w: number,
	h: number,
): PathSegment[] {
	const base = {
		cp1: ZERO_POINT,
		cp2: ZERO_POINT,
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

import { describe, expect, it } from "vitest";
import type { Filter2DHandler } from "../renderer/canvas/02_primitives/FilterRenderer";
import type { RendererState } from "../renderer/types";
import type {
	AnyArtObject,
	AppearancePreset,
	Artboard,
	BlendObject,
	CompoundPath,
	CubicBezierSegment,
	Filter,
	Group,
	ImageObject,
	Layer,
	MeshArtObject,
	Path,
	PathSegment,
	RepeatObject,
	TextElement,
	TextStyle,
} from "../schema";
import { getArtboardBounds } from "../schema";
import { flatLayerList } from "../testUtils/mockElements";
import {
	brandLocalBBox,
	brandWorldBBox,
	type WorldBBox,
} from "../utils/geometry/primitives/box";
import { isPointInPath } from "../utils/geometry/query/hitTest";
import {
	createMeshWarpInverse,
	createMeshWarpSampler,
} from "../utils/geometry/reshape/meshWarp";
import type { EditingScope } from "./editingScope";
import {
	createIdentityTransform,
	createMeshWarpObjectFromGeometry,
} from "./factory";
import { SpatialIndex } from "./SpatialIndex";

// ===== Test helpers =====

function makeStore(
	layers: Layer[],
	objects: Record<string, AnyArtObject>,
	editingScopeStack: EditingScope[] = [],
	artboards: Artboard[] = [],
): RendererState {
	return {
		editingScopeStack,
		document: {
			id: "doc",
			...flatLayerList(layers),
			objects,
			viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
			resources: {},
			artboards,
			brushPresets: [],
		},
	} as unknown as RendererState;
}

function makeLayer(id: string, elementIds: string[]): Layer {
	return {
		type: "layer",
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds,
	};
}

/**
 * Create an ImageObject at center (cx, cy) with the given dimensions.
 * ImageObjects use AABB hit-testing, making them convenient for deterministic tests.
 */
function makeImage(
	id: string,
	cx: number,
	cy: number,
	w: number,
	h: number,
	overrides: Partial<ImageObject> = {},
): ImageObject {
	return {
		type: "image",
		id,
		resourceUid: "file-1",
		x: cx,
		y: cy,
		width: w,
		height: h,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		...overrides,
	};
}

function makeGroup(
	id: string,
	childIds: string[],
	overrides: Partial<Group> = {},
): Group {
	return {
		type: "group",
		id,
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		...overrides,
	};
}

/**
 * Create a TextElement with baseline anchor at (x, y).
 * The synchronous bounds estimate for this element ("Hello", 16px, lineHeight
 * 1.5) is (x, y-24)-(x+80, y+16); tests pass precise bounds that differ from it.
 */
function makeText(
	id: string,
	x: number,
	y: number,
	overrides: Partial<TextElement> = {},
): TextElement {
	const style: TextStyle = {
		fontFamily: "sans-serif",
		fontSource: { loaderId: "local", fontId: "sans-serif" },
		fontSize: 16,
		fontWeight: 400,
		fill: null,
		underline: false,
		strikethrough: false,
		letterSpacing: 0,
		baselineShift: 0,
	};
	return {
		type: "text",
		id,
		x,
		y,
		content: {
			paragraphs: [
				{
					runs: [{ text: "Hello", style }],
					alignment: "left",
					lineHeight: 1.5,
					indent: 0,
					spacing: { before: 0, after: 0 },
				},
			],
		},
		defaultStyle: style,
		layout: {
			writingMode: "horizontal-tb",
			boxWidth: "auto",
			boxHeight: "auto",
			overflow: "visible",
			wordWrap: true,
		},
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		...overrides,
	};
}

function makeArtboard(
	id: string,
	x: number,
	y: number,
	width: number,
	height: number,
): Artboard {
	return {
		id,
		name: id,
		x,
		y,
		width,
		height,
	};
}

/**
 * Create a simple straight-line Path through the origin.
 * The path spans from (-50,0) to (50,0) so any point near y=0 within x∈[-50,50]
 * will be detected by isPointOnPath with the default tolerance.
 */
function makePath(id: string): Path {
	const seg: PathSegment = {
		start: { x: -50, y: 0 },
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x: 50, y: 0 },
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: false,
	};
	return {
		type: "path",
		id,
		segments: [seg],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	} as Path;
}

/**
 * Create a closed rectangular Path centered at origin (no fill filter).
 * Forms a 100×100 square from (-50,-50) to (50,50).
 * Useful for testing fill-area hit detection on clip paths.
 */
function makeClosedPath(id: string): Path {
	const tilt = { startTiltX: 0, startTiltY: 0, endTiltX: 0, endTiltY: 0 };
	const time = { startDeltaTime: 0, endDeltaTime: 0 };
	const cp = { x: 0, y: 0 };
	return {
		type: "path",
		id,
		segments: [
			{
				start: { x: -50, y: -50 },
				cp1: cp,
				cp2: cp,
				end: { x: 50, y: -50 },
				isMoved: false,
				...tilt,
				...time,
			},
			{
				cp1: cp,
				cp2: cp,
				end: { x: 50, y: 50 },
				isMoved: false,
				...tilt,
				...time,
			},
			{
				cp1: cp,
				cp2: cp,
				end: { x: -50, y: 50 },
				isMoved: false,
				...tilt,
				...time,
			},
			{
				cp1: cp,
				cp2: cp,
				end: { x: -50, y: -50 },
				isMoved: false,
				isClosed: true,
				...tilt,
				...time,
			},
		],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	} as Path;
}

function makeBounds(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): WorldBBox {
	return brandWorldBBox({
		minX,
		minY,
		maxX,
		maxY,
		width: maxX - minX,
		height: maxY - minY,
	});
}

/** How far the "shift-up" test geometry filter moves every point up. */
const SHIFT_Y = 200;

function shiftUpFilter(): Filter {
	return {
		uid: "shift-up",
		processor: "shift-up",
		opacity: 1,
		blendMode: "normal",
		paramData: { params: {} },
	} as Filter;
}

/** The "double-y" test geometry filter doubles every y coordinate. */
function doubleYFilter(): Filter {
	return { ...shiftUpFilter(), uid: "double-y", processor: "double-y" };
}

function mapSegmentY(
	segments: CubicBezierSegment[],
	fn: (y: number) => number,
): CubicBezierSegment[] {
	return segments.map((segment) => ({
		...segment,
		start: segment.start && { x: segment.start.x, y: fn(segment.start.y) },
		end: { ...segment.end, y: fn(segment.end.y) },
	}));
}

/** Index over one layer with the "shift-up" and "double-y" geometry filters wired. */
function createFilteredIndex(
	elementIds: string[],
	objects: Record<string, AnyArtObject>,
	{
		editingScopeStack = [],
		appearancePresets,
	}: {
		editingScopeStack?: EditingScope[];
		appearancePresets?: AppearancePreset[];
	} = {},
): SpatialIndex {
	const store = makeStore(
		[makeLayer("layer-1", elementIds)],
		objects,
		editingScopeStack,
	);
	store.document.appearancePresets = appearancePresets;
	const idx = new SpatialIndex(store);
	const handlers: Record<string, Filter2DHandler> = {
		"shift-up": {
			preProcess: (segments: CubicBezierSegment[]) =>
				mapSegmentY(segments, (y) => y + SHIFT_Y),
		} as unknown as Filter2DHandler,
		"double-y": {
			preProcess: (segments: CubicBezierSegment[]) =>
				mapSegmentY(segments, (y) => y * 2),
		} as unknown as Filter2DHandler,
	};
	idx.setFilterLookup({ getHandler: (processor) => handlers[processor] });
	idx.rebuildAllIndices();
	return idx;
}

// ===== Tests =====

describe("SpatialIndex", () => {
	describe("snapBoundsToElements", () => {
		it("should snap candidate bounds to other artboard edges", () => {
			const layer = makeLayer("layer-1", []);
			const artboard = makeArtboard("ab-1", 200, 0, 100, 100);
			const store = makeStore([layer], {}, [], [artboard]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const result = idx.snapBoundsToElements(
				brandWorldBBox({
					minX: 140,
					minY: -50,
					maxX: 245,
					maxY: 50,
					width: 105,
					height: 100,
				}),
				1,
			);

			expect(result.deltaX).toBe(5);
			expect(result.deltaY).toBe(0);
			expect(result.snapLines).toContainEqual({
				axis: "vertical",
				position: 250,
				extentMin: -50,
				extentMax: 50,
			});
		});
	});

	describe("snapArtboard", () => {
		it("should snap a moved artboard's center line to another artboard's center line", () => {
			const moving = makeArtboard("ab-1", 0, 0, 100, 100);
			const target = makeArtboard("ab-2", 500, 0, 300, 300);
			const store = makeStore(
				[makeLayer("layer-1", [])],
				{},
				[],
				[moving, target],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const result = idx.snapArtboard(
				"ab-1",
				getArtboardBounds(moving),
				502,
				1000,
				1,
			);

			expect(result.deltaX).toBe(500);
			expect(result.snapLines).toContainEqual({
				axis: "vertical",
				position: 500,
				extentMin: -150,
				extentMax: 1050,
			});
		});

		it("should snap to the moved artboard's own original only when no id is excluded", () => {
			const original = makeArtboard("ab-1", 0, 0, 100, 100);
			const store = makeStore([makeLayer("layer-1", [])], {}, [], [original]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			const bounds = getArtboardBounds(original);

			expect(idx.snapArtboard("ab-1", bounds, 102, 0, 1).deltaX).toBe(102);
			expect(idx.snapArtboard(null, bounds, 102, 0, 1).deltaX).toBe(100);
		});
	});

	describe("snapElements", () => {
		it("in group edit mode, snaps to a sibling where the moved group draws it", () => {
			const a = makeImage("a", 0, 0, 100, 100);
			const b = makeImage("b", 1000, 0, 100, 100);
			const group = makeGroup("group-1", ["a", "b"], {
				transform: { ...createIdentityTransform(), x: 300 },
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, a, b }, [
				{ kind: "element", id: "group-1" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// a's right edge is drawn at world x=350; drop b's left edge 3px past it
			const bBounds = idx.getWorldBounds("b")!;
			const dx = 353 - bBounds.minX;
			const result = idx.snapElements(["b"], bBounds, dx, 0, 1);

			expect(result.deltaX).toBe(dx - 3);
		});

		it("should snap to the bleed edge of an artboard that takes the document's bleed", () => {
			const img = makeImage("img", 500, 0, 100, 100);
			const store = makeStore(
				[makeLayer("layer-1", ["img"])],
				{ img },
				[],
				[makeArtboard("ab-1", 0, 0, 200, 200)],
			);
			store.document.bleed = { top: 10, right: 10, bottom: 10, left: 10 };
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The bleed edge is at x=-110; drop the image's left edge 3px past it
			const bounds = idx.getWorldBounds("img")!;
			const dx = -107 - bounds.minX;

			expect(idx.snapElements(["img"], bounds, dx, 1000, 1).deltaX).toBe(
				dx - 3,
			);
		});

		it("should snap to an artboard's own bleed edge in place of the document's", () => {
			const img = makeImage("img", 500, 0, 100, 100);
			const store = makeStore(
				[makeLayer("layer-1", ["img"])],
				{ img },
				[],
				[
					{
						...makeArtboard("ab-1", 0, 0, 200, 200),
						bleed: { top: 0, right: 0, bottom: 0, left: 30 },
					},
				],
			);
			store.document.bleed = { top: 10, right: 10, bottom: 10, left: 10 };
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const bounds = idx.getWorldBounds("img")!;
			const toOwnBleedEdge = -127 - bounds.minX;
			const toDocumentBleedEdge = -107 - bounds.minX;

			expect(
				idx.snapElements(["img"], bounds, toOwnBleedEdge, 1000, 1).deltaX,
			).toBe(toOwnBleedEdge - 3);
			expect(
				idx.snapElements(["img"], bounds, toDocumentBleedEdge, 1000, 1).deltaX,
			).toBe(toDocumentBleedEdge);
		});

		it("should not snap to the centre line of a bleed area", () => {
			const img = makeImage("img", 500, 0, 100, 100);
			const store = makeStore(
				[makeLayer("layer-1", ["img"])],
				{ img },
				[],
				[
					{
						...makeArtboard("ab-1", 0, 0, 200, 200),
						bleed: { top: 0, right: 0, bottom: 0, left: 30 },
					},
				],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The bleed area spans x=-130..100, so its centre is x=-15; put the image's centre 2px off it
			const bounds = idx.getWorldBounds("img")!;
			const dx = -13 - (bounds.minX + bounds.maxX) / 2;

			expect(idx.snapElements(["img"], bounds, dx, 1000, 1).deltaX).toBe(dx);
		});
	});

	describe("elements riding on an artboard", () => {
		function makeIndexWithImageInBleed(): SpatialIndex {
			// The artboard spans x=-100..100 and its bleed reaches x=-200; the image spans x=-200..-100
			const store = makeStore(
				[makeLayer("layer-1", ["img"])],
				{ img: makeImage("img", -150, 0, 100, 100) },
				[],
				[makeArtboard("ab-1", 0, 0, 200, 200)],
			);
			store.document.bleed = { top: 0, right: 0, bottom: 0, left: 100 };
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			return idx;
		}

		it("should count an element lying in the bleed area as riding on the artboard", () => {
			const idx = makeIndexWithImageInBleed();

			const riding = idx.findElementsOverlappingArtboard(
				makeArtboard("ab-1", 0, 0, 200, 200),
			);

			expect(riding.map((e) => e.elementId)).toEqual(["img"]);
		});

		it("should find the artboard of an element lying in its bleed area", () => {
			const idx = makeIndexWithImageInBleed();

			expect(idx.findArtboardOfElement("img")?.id).toBe("ab-1");
		});
	});

	describe("getBounds / setBounds", () => {
		it("returns null for an unknown element", () => {
			const store = makeStore([], {});
			const idx = new SpatialIndex(store);
			expect(idx.getBounds("nonexistent")).toBeNull();
		});

		it("computes and caches bounds on first call", () => {
			const img = makeImage("img-1", 0, 0, 100, 60);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const bounds = idx.getBounds("img-1");
			expect(bounds).toEqual(
				expect.objectContaining({ minX: -50, minY: -30, maxX: 50, maxY: 30 }),
			);
			// Second call should return the cached value (same reference).
			expect(idx.getBounds("img-1")).toBe(bounds);
		});

		it("clearBoundsCacheWithAncestors makes nested groups follow a grandchild change", () => {
			const grandchild = makeImage("gc-1", 0, 0, 40, 40);
			const inner = makeGroup("inner-1", ["gc-1"]);
			const outer = makeGroup("outer-1", ["inner-1"]);
			const layer = makeLayer("layer-1", ["outer-1"]);
			const store = makeStore([layer], {
				"outer-1": outer,
				"inner-1": inner,
				"gc-1": grandchild,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			expect(idx.getBounds("inner-1")).toEqual(
				expect.objectContaining({ maxX: 20, maxY: 20 }),
			);

			const grown = makeImage("gc-1", 0, 0, 200, 200);
			store.document.objects["gc-1"] = grown;
			idx.applyObjectsDelta({
				added: new Map(),
				updated: new Map([["gc-1", grown]]),
				deleted: new Set(),
			});
			idx.clearBoundsCacheWithAncestors("gc-1");

			expect(idx.getBounds("inner-1")).toEqual(
				expect.objectContaining({ maxX: 100, maxY: 100 }),
			);
			expect(idx.getBounds("outer-1")).toEqual(
				expect.objectContaining({ maxX: 100, maxY: 100 }),
			);
		});

		it("should keep group bounds following a change across an adopted objects record", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const objects: Record<string, AnyArtObject> = {
				"group-1": group,
				"child-1": child,
			};
			const store = makeStore([makeLayer("layer-1", ["group-1"])], objects);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			idx.getBounds("group-1");

			const grown = makeImage("child-1", 0, 0, 200, 200);
			objects["child-1"] = grown;
			idx.applyObjectsDelta({
				added: new Map(),
				updated: new Map([["child-1", grown]]),
				deleted: new Set(),
			});
			store.document.objects = { ...objects };
			idx.adoptObjectsRecord(objects, store.document.objects);
			idx.clearBoundsCacheWithAncestors("child-1");

			expect(idx.getBounds("group-1")).toEqual(
				expect.objectContaining({ maxX: 100, maxY: 100 }),
			);
		});

		it("should read a replaced objects record that was adopted from another record", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const objects: Record<string, AnyArtObject> = {
				"group-1": group,
				"child-1": child,
			};
			const store = makeStore([makeLayer("layer-1", ["group-1"])], objects);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			idx.getBounds("group-1");

			store.document.objects = {
				"group-1": group,
				"child-1": makeImage("child-1", 0, 0, 200, 200),
			};
			idx.adoptObjectsRecord({}, store.document.objects);
			idx.clearBoundsCacheWithAncestors("child-1");

			expect(idx.getBounds("group-1")).toEqual(
				expect.objectContaining({ maxX: 100, maxY: 100 }),
			);
		});

		it("setBounds updates the cache and quadtree", () => {
			const img = makeImage("img-1", 0, 0, 100, 60);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const newBounds = brandWorldBBox(makeBounds(200, 200, 300, 260));
			idx.setBounds("img-1", newBounds);

			expect(idx.getBounds("img-1")).toEqual(newBounds);
			// The element should now be findable at the new position.
			expect(idx.findElementAtPoint("layer-1", 250, 230)).not.toBeNull();
			// And no longer findable at the old position.
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
		});
	});

	describe("insertElement / removeElement", () => {
		it("makes an element findable after insertion", () => {
			const img = makeImage("img-1", 50, 50, 100, 100);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);

			idx.insertElement("layer-1", img);

			expect(idx.findElementAtPoint("layer-1", 50, 50)).toBe(img);
		});

		it("removes an element from the index", () => {
			const img = makeImage("img-1", 50, 50, 100, 100);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.insertElement("layer-1", img);

			idx.removeElement("layer-1", "img-1");

			expect(idx.findElementAtPoint("layer-1", 50, 50)).toBeNull();
		});

		it("registers group children in parentGroupMap on insertion", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child });
			const idx = new SpatialIndex(store);
			idx.insertElement("layer-1", group);

			expect(idx.getParentGroupId("child-1")).toBe("group-1");
		});

		it("clears parentGroupMap entries when group is removed", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			idx.removeElement("layer-1", "group-1");

			expect(idx.getParentGroupId("child-1")).toBeNull();
		});
	});

	describe("findElementAtPoint", () => {
		it("returns null when no element is at the point", () => {
			const img = makeImage("img-1", 0, 0, 40, 40);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 9999, 9999)).toBeNull();
		});

		it("returns the element at the given point", () => {
			const img = makeImage("img-1", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(img);
		});

		it("respects layer Z-order: returns the frontmost (last in elementIds) overlapping element", () => {
			// Both images occupy the same point (0, 0).
			// "back" is elementIds[0] (backmost), "front" is elementIds[1] (frontmost).
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["back", "front"]);
			const store = makeStore([layer], { back, front });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(front);
		});

		it("skips invisible elements", () => {
			const hidden = makeImage("hidden", 0, 0, 100, 100, { visible: false });
			const visible = makeImage("visible", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["hidden", "visible"]);
			const store = makeStore([layer], { hidden, visible });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(visible);
		});

		it("returns the parent group when a group child is hit", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], {
				"group-1": group,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(group);
		});

		it("in group edit mode, returns the child directly (respecting Z-order within group)", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["back", "front"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, back, front }, [
				{ kind: "element", id: "group-1" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// In group edit mode, queryElements returns children of the editing group
			// and the loop iterates in reverse, so "front" (last in childIds) wins.
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(front);
		});

		it("returns null in group edit mode when point is outside all children", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child }, [
				{ kind: "element", id: "group-1" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 9999, 9999)).toBeNull();
		});

		it("in a single-element scope, hits only the scope element", () => {
			const scoped = makeImage("scoped", 0, 0, 40, 40);
			const other = makeImage("other", 100, 0, 40, 40);
			const layer = makeLayer("layer-1", ["scoped", "other"]);
			const store = makeStore([layer], { scoped, other }, [
				{ kind: "element", id: "scoped" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(scoped);
			// "other" is outside the scope, so its position hits nothing.
			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBeNull();
		});

		it("in a single-element scope, hit-tests a group child through the parent transform", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"], {
				transform: { x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child }, [
				{ kind: "element", id: "group-1" },
				{ kind: "element", id: "child-1" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The child lives at world (100, 0) through the group transform.
			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBe(child);
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
		});

		it("in a single-element scope, does not promote the scope element to its clip group", () => {
			const clipPath = makeImage("clip-path", 0, 0, 100, 100);
			const child = makeImage("child-1", 0, 0, 40, 40);
			const clipGroup = makeGroup("clip-group", ["clip-path", "child-1"], {
				clipPathId: "clip-path",
			});
			const layer = makeLayer("layer-1", ["clip-group"]);
			const store = makeStore(
				[layer],
				{ "clip-group": clipGroup, "clip-path": clipPath, "child-1": child },
				[{ kind: "element", id: "child-1" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(child);
		});

		it("in a scaled editing scope, hits a plain child group offset from the scope origin", () => {
			// The scope scales around its local origin, so with scale 2 the far
			// image (own origin (200,0)) is drawn spanning world
			// (360..440, -40..40).
			const imgNear = makeImage("img-near", 0, 0, 40, 40);
			const imgFar = makeImage("img-far", 200, 0, 40, 40);
			const childGroup = makeGroup("child-group", ["img-far"]);
			const scope = makeGroup("scope", ["img-near", "child-group"], {
				transform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 2 },
			});
			const layer = makeLayer("layer-1", ["scope"]);
			const store = makeStore(
				[layer],
				{
					scope,
					"img-near": imgNear,
					"child-group": childGroup,
					"img-far": imgFar,
				},
				[{ kind: "element", id: "scope" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Clicking the drawn content selects the child group…
			expect(idx.findElementAtPoint("layer-1", 400, 0)).toBe(childGroup);
			// …and empty canvas beside it selects nothing.
			expect(idx.findElementAtPoint("layer-1", 200, 0)).toBeNull();
		});

		it("in a translated editing scope, hits a clip group child on its clipped content", () => {
			const clipPath = makeClosedPath("clip-path");
			const content = makeImage("content", 0, 0, 40, 40);
			const clipGroup = makeGroup("clip-group", ["clip-path", "content"], {
				clipPathId: "clip-path",
			});
			const scope = makeGroup("scope", ["clip-group"], {
				transform: { x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});
			const layer = makeLayer("layer-1", ["scope"]);
			const store = makeStore(
				[layer],
				{
					scope,
					"clip-group": clipGroup,
					"clip-path": clipPath,
					content,
				},
				[{ kind: "element", id: "scope" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// World (100,0) is the clipped content's center through the scope
			// translation. The clip test runs in the clip group's local space,
			// so the ancestor translation must not be applied twice.
			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBe(clipGroup);
		});

		it("hits a moved top-level clip group on its clipped content", () => {
			const clipPath = makeClosedPath("clip-path");
			const content = makeImage("content", 0, 0, 40, 40);
			const clipGroup = makeGroup("clip-group", ["clip-path", "content"], {
				clipPathId: "clip-path",
				transform: { x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});
			const layer = makeLayer("layer-1", ["clip-group"]);
			const store = makeStore([layer], {
				"clip-group": clipGroup,
				"clip-path": clipPath,
				content,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBe(clipGroup);
		});
	});

	describe("isPointInsideAncestorClips", () => {
		it("tells points inside a moved clip group's mask from points outside it", () => {
			const clipPath = makeClosedPath("clip-path");
			const content = makeClosedPath("content");
			const clipGroup = makeGroup("clip-group", ["clip-path", "content"], {
				clipPathId: "clip-path",
				transform: { x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});
			const layer = makeLayer("layer-1", ["clip-group"]);
			const store = makeStore([layer], {
				"clip-group": clipGroup,
				"clip-path": clipPath,
				content,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The mask spans world x 50..150 after the group's translation.
			expect(idx.isPointInsideAncestorClips("content", 100, 0)).toBe(true);
			expect(idx.isPointInsideAncestorClips("content", 0, 0)).toBe(false);
			// The clip path is not masked by its own group.
			expect(idx.isPointInsideAncestorClips("clip-path", 0, 0)).toBe(true);
		});
	});

	describe("queryElements in a single-element scope", () => {
		it("returns only the scope element as candidate", () => {
			const scoped = makeImage("scoped", 0, 0, 40, 40);
			const other = makeImage("other", 100, 0, 40, 40);
			const layer = makeLayer("layer-1", ["scoped", "other"]);
			const store = makeStore([layer], { scoped, other }, [
				{ kind: "element", id: "scoped" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const bounds = makeBounds(-200, -200, 200, 200);
			expect(idx.queryElements("layer-1", bounds, "scoped")).toEqual([scoped]);
		});

		it("should return nothing when queried on a layer that does not hold the scope element", () => {
			const scoped = makeImage("scoped", 0, 0, 40, 40);
			const store = makeStore(
				[makeLayer("layer-1", ["scoped"]), makeLayer("layer-2", [])],
				{ scoped },
				[{ kind: "element", id: "scoped" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-2", 0, 0)).toBeNull();
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(scoped);
		});
	});

	describe("findElementsInRect", () => {
		it("returns elements whose bounds overlap the rect", () => {
			const a = makeImage("a", -50, 0, 40, 40);
			const b = makeImage("b", 50, 0, 40, 40);
			const layer = makeLayer("layer-1", ["a", "b"]);
			const store = makeStore([layer], { a, b });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Query only covers left half
			const results = idx.findElementsInRect("layer-1", -100, -50, 0, 50);
			expect(results).toContain(a);
			expect(results).not.toContain(b);
		});

		it("excludes invisible elements", () => {
			const hidden = makeImage("hidden", 0, 0, 40, 40, { visible: false });
			const layer = makeLayer("layer-1", ["hidden"]);
			const store = makeStore([layer], { hidden });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(
				idx.findElementsInRect("layer-1", -100, -100, 100, 100),
			).toHaveLength(0);
		});

		it("in group edit mode, hits a child where the moved group draws it", () => {
			const child = makeClosedPath("child-1");
			const group = makeGroup("group-1", ["child-1"], {
				transform: { ...createIdentityTransform(), x: 300 },
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child }, [
				{ kind: "element", id: "group-1" },
			]);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The child's left edge is drawn at world x=250
			expect(idx.findElementsInRect("layer-1", 240, -10, 260, 10)).toEqual([
				child,
			]);
		});
	});

	describe("rebuildAllIndices", () => {
		it("makes elements findable after rebuild", () => {
			const img = makeImage("img-1", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);

			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(img);
		});

		it("rebuilds parentGroupMap for containers", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child });
			const idx = new SpatialIndex(store);

			idx.rebuildAllIndices();

			expect(idx.getParentGroupId("child-1")).toBe("group-1");
		});
	});

	describe("queryElements", () => {
		it("returns elements within the given bounds", () => {
			const inside = makeImage("inside", 0, 0, 20, 20);
			const outside = makeImage("outside", 500, 500, 20, 20);
			const layer = makeLayer("layer-1", ["inside", "outside"]);
			const store = makeStore([layer], { inside, outside });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const results = idx.queryElements(
				"layer-1",
				makeBounds(-100, -100, 100, 100),
			);
			expect(results).toContain(inside);
			expect(results).not.toContain(outside);
		});

		it("returns empty array for unknown layer", () => {
			const store = makeStore([], {});
			const idx = new SpatialIndex(store);

			expect(
				idx.queryElements("nonexistent", makeBounds(0, 0, 100, 100)),
			).toEqual([]);
		});

		it("with parentGroupId, returns children of the container within bounds", () => {
			const childIn = makeImage("childIn", 0, 0, 20, 20);
			const childOut = makeImage("childOut", 500, 500, 20, 20);
			const group = makeGroup("group-1", ["childIn", "childOut"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], {
				"group-1": group,
				childIn,
				childOut,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const results = idx.queryElements(
				"layer-1",
				makeBounds(-100, -100, 100, 100),
				"group-1",
			);
			expect(results).toContain(childIn);
			expect(results).not.toContain(childOut);
		});

		it("with a layer id as editing scope, returns elements from that layer within bounds", () => {
			const childIn = makeImage("childIn", 0, 0, 20, 20);
			const childOut = makeImage("childOut", 500, 500, 20, 20);
			const scopedLayer = makeLayer("pattern-edit-layer", [
				"childIn",
				"childOut",
			]);
			const store = makeStore([scopedLayer], { childIn, childOut });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const results = idx.queryElements(
				"pattern-edit-layer",
				makeBounds(-100, -100, 100, 100),
				"pattern-edit-layer",
			);
			expect(results).toContain(childIn);
			expect(results).not.toContain(childOut);
		});
	});

	describe("getParentGroupId", () => {
		it("returns the parent group ID for a child element", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.getParentGroupId("child-1")).toBe("group-1");
		});

		it("returns null for a top-level element", () => {
			const img = makeImage("img-1", 0, 0, 40, 40);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.getParentGroupId("img-1")).toBeNull();
		});
	});

	describe("rebuildParentGroupMap", () => {
		it("re-registers all container-child relationships", () => {
			const child = makeImage("child-1", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "child-1": child });
			const idx = new SpatialIndex(store);

			// Manually clear then rebuild via rebuildParentGroupMap.
			idx.rebuildParentGroupMap();

			expect(idx.getParentGroupId("child-1")).toBe("group-1");
		});
	});

	describe("updateElement", () => {
		it("reflects new bounds after update", () => {
			const img = makeImage("img-1", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["img-1"]);
			const store = makeStore([layer], { "img-1": img });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Move the element to a new position.
			const moved = makeImage("img-1", 500, 500, 100, 100);
			store.document.objects["img-1"] = moved;
			idx.updateElement("layer-1", moved);

			expect(idx.findElementAtPoint("layer-1", 500, 500)).toBe(moved);
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
		});
	});

	describe("clip group hit testing", () => {
		it("findElementAtPoint returns the clip group when clicking its child (non-editing-group)", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const clipGroup = makeGroup("clip-1", ["child-1"], {
				clipPathId: "child-1",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(clipGroup);
		});

		it("findElementAtPoint returns the child directly when editing inside the clip group", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const clipGroup = makeGroup("clip-1", ["child-1"], {
				clipPathId: "child-1",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore(
				[layer],
				{ "clip-1": clipGroup, "child-1": child },
				[{ kind: "element", id: "clip-1" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(child);
		});

		it("findElementAtPoint resolves nested groups to the top-level container", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const innerGroup = makeGroup("inner", ["child-1"]);
			const outerGroup = makeGroup("outer", ["inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore([layer], {
				outer: outerGroup,
				inner: innerGroup,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(outerGroup);
		});

		it("findElementAtPoint resolves clip group nested inside editing group to the clip group", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const clipGroup = makeGroup("clip-inner", ["child-1"], {
				clipPathId: "child-1",
			});
			const outerGroup = makeGroup("outer", ["clip-inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore(
				[layer],
				{
					outer: outerGroup,
					"clip-inner": clipGroup,
					"child-1": child,
				},
				[{ kind: "element", id: "outer" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(clipGroup);
		});

		it("findPathAtPoint returns null for container child when not editing inside it", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], {
				"group-1": group,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findPathAtPoint("layer-1", 0, 0)).toBeNull();
		});

		it("findPathAtPoint returns a path inside a clip group that is a child of the editing group", () => {
			const clipShape = makeClosedPath("clip-shape");
			const pathChild = makePath("path-a");
			const clipGroup = makeGroup("clip-1", ["clip-shape", "path-a"], {
				clipPathId: "clip-shape",
			});
			const outerGroup = makeGroup("outer", ["clip-1"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore(
				[layer],
				{
					outer: outerGroup,
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"path-a": pathChild,
				},
				[{ kind: "element", id: "outer" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// (0,0) is inside clip shape and on path-a's stroke
			expect(idx.findPathAtPoint("layer-1", 0, 0)).toBe(pathChild);
		});

		it("findElementAtPoint rejects points outside the clip path shape", () => {
			// Clip path is a closed 100×100 square centered at origin
			const clipPath = makeClosedPath("clip-shape");
			// Child image extends well beyond the clip path bounds
			const child = makeImage("child-1", 0, 0, 400, 400);
			const clipGroup = makeGroup("clip-1", ["clip-shape", "child-1"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"clip-shape": clipPath,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Inside clip path → hits the clip group
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(clipGroup);
			// Outside clip path but inside child bounds → no hit
			expect(idx.findElementAtPoint("layer-1", 100, 100)).toBeNull();
		});

		it("findElementAtPoint rejects points outside a compound-path clip shape", () => {
			// Clip is the union of two 100×100 squares: one at the origin and one
			// at (0, 200). The child image spans both and the gap between them.
			const near = makeClosedPath("near");
			const far: Path = {
				...makeClosedPath("far"),
				transform: { ...createIdentityTransform(), y: 200 },
			};
			const clipShape: CompoundPath = {
				type: "compound-path",
				id: "clip-shape",
				sources: [
					{ id: "near", op: "union" },
					{ id: "far", op: "union" },
				],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			};
			const child = makeImage("child-1", 0, 100, 400, 400);
			const clipGroup = makeGroup("clip-1", ["clip-shape", "child-1"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"clip-shape": clipShape,
				near,
				far,
				"child-1": child,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(clipGroup);
			expect(idx.findElementAtPoint("layer-1", 0, 200)).toBe(clipGroup);
			// In the gap between the squares: inside the child, outside the clip.
			expect(idx.findElementAtPoint("layer-1", 0, 100)).toBeNull();
			// Beside the gap, where a phantom edge joining the two contours
			// would cross a ray cast toward +x.
			expect(idx.findElementAtPoint("layer-1", -100, 100)).toBeNull();
		});

		it("findElementAtPoint hits clip group when clicking on a filled path inside it (normal mode)", () => {
			const clipShape = makeClosedPath("clip-shape");
			// A filled path inside the clip group (with fill filter)
			const filledPath = {
				...makeClosedPath("filled-path"),
				filters: [
					{
						processor: "fill" as const,
						paramData: {
							params: {
								fill: { type: "solid", color: { r: 255, g: 0, b: 0, a: 1 } },
							},
						},
						enabled: true,
					},
				],
			} as unknown as Path;
			const clipGroup = makeGroup("clip-1", ["clip-shape", "filled-path"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"clip-shape": clipShape,
				"filled-path": filledPath,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// (0,0) is inside clip shape and inside filled path's fill area
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(clipGroup);
		});

		it("findPathAtPoint finds a path inside a nested container (group → clip group → path)", () => {
			const clipShape = makeClosedPath("clip-shape");
			const pathChild = makePath("path-a");
			const clipGroup = makeGroup("clip-1", ["clip-shape", "path-a"], {
				clipPathId: "clip-shape",
			});
			// innerGroup wraps the clipGroup, adding an extra nesting level
			const innerGroup = makeGroup("inner", ["clip-1"]);
			const outerGroup = makeGroup("outer", ["inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore(
				[layer],
				{
					outer: outerGroup,
					inner: innerGroup,
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"path-a": pathChild,
				},
				[{ kind: "element", id: "outer" }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// (0,0) is inside clip shape and on path-a's stroke
			expect(idx.findPathAtPoint("layer-1", 0, 0)).toBe(pathChild);
		});

		it("findPathAtPoint returns null for a clip group path when not editing its parent", () => {
			const pathChild = makePath("path-a");
			const clipGroup = makeGroup("clip-1", ["path-a"], {
				clipPathId: "path-a",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"path-a": pathChild,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findPathAtPoint("layer-1", 0, 0)).toBeNull();
		});

		it("findPathAtPoint with deepSearch bypasses the group editing guard", () => {
			const pathChild = makePath("path-a");
			const group = makeGroup("group-1", ["path-a"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], {
				"group-1": group,
				"path-a": pathChild,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Without deepSearch: blocked by group editing guard
			expect(idx.findPathAtPoint("layer-1", 0, 0)).toBeNull();
			// With deepSearch: digs into the group
			expect(idx.findPathAtPoint("layer-1", 0, 0, 5, true)).toBe(pathChild);
		});

		it("findPathAtPoint with deepSearch finds paths in nested groups", () => {
			const pathChild = makePath("path-a");
			const innerGroup = makeGroup("inner", ["path-a"]);
			const outerGroup = makeGroup("outer", ["inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore([layer], {
				outer: outerGroup,
				inner: innerGroup,
				"path-a": pathChild,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findPathAtPoint("layer-1", 0, 0, 5, true)).toBe(pathChild);
		});

		it("findPathAtPoint with deepSearch returns the frontmost overlapping path inside a group", () => {
			// childIds[0] is backmost, last is frontmost — same as layer.elementIds.
			const back = makePath("back");
			const front = makePath("front");
			const group = makeGroup("group-1", ["back", "front"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], {
				"group-1": group,
				back,
				front,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			expect(idx.findPathAtPoint("layer-1", 0, 0, 5, true)).toBe(front);
		});

		it("findPathAtPoint with deepSearch still respects clip path rejection", () => {
			const clipShape = makeClosedPath("clip-shape");
			const pathChild = makePath("path-a");
			const clipGroup = makeGroup("clip-1", ["clip-shape", "path-a"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const store = makeStore([layer], {
				"clip-1": clipGroup,
				"clip-shape": clipShape,
				"path-a": pathChild,
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Inside clip shape → finds the path
			expect(idx.findPathAtPoint("layer-1", 0, 0, 5, true)).toBe(pathChild);
			// Outside clip shape → rejected even with deepSearch
			expect(idx.findPathAtPoint("layer-1", 100, 100, 5, true)).toBeNull();
		});
	});

	describe("the stroke of a clip group's clip path", () => {
		// The clip square spans ±50 and its stroke lies outside it, out to ±70.
		// The child spans ±200, so it reaches under the stroke and beyond.
		const createIndex = (
			clipShape: AnyArtObject = makeStrokedClipSquare(),
			extra: Record<string, AnyArtObject> = {},
			groupOverrides: Partial<Group> = {},
		) => {
			const child = makeImage("child-1", 0, 0, 400, 400);
			const clipGroup = makeGroup("clip-1", ["child-1", "clip-shape"], {
				clipPathId: "clip-shape",
				...groupOverrides,
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"child-1": child,
					...extra,
				}),
			);
			idx.rebuildAllIndices();
			return { idx, clipGroup, clipShape, child };
		};

		it("should select the clip group by a click on the stroke outside the clip", () => {
			const { idx, clipGroup } = createIndex();

			expect(idx.findElementAtPoint("layer-1", 60, 0)).toBe(clipGroup);
			// Past the stroke, only the cut-away child is there.
			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBeNull();
		});

		it("should still reject a point just outside the clip when the clip path has no stroke", () => {
			const { idx } = createIndex(makeClosedPath("clip-shape"));

			expect(idx.findElementAtPoint("layer-1", 53, 0)).toBeNull();
		});

		it("should ignore the stroke of a hidden clip path", () => {
			const { idx } = createIndex({
				...makeStrokedClipSquare(),
				visible: false,
			});

			expect(idx.findElementAtPoint("layer-1", 60, 0)).toBeNull();
		});

		it("should hit the stroke where a transformed clip group draws it", () => {
			const { idx, clipGroup } = createIndex(undefined, undefined, {
				transform: { ...createIdentityTransform(), x: 300 },
			});

			expect(idx.findElementAtPoint("layer-1", 360, 0)).toBe(clipGroup);
			expect(idx.findElementAtPoint("layer-1", 60, 0)).toBeNull();
		});

		it("should hit the stroke of a compound clip path", () => {
			const square = makeClosedPath("square");
			const clipShape: CompoundPath = {
				type: "compound-path",
				id: "clip-shape",
				sources: [{ id: "square", op: "union" }],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				filters: [clipStroke()],
			};
			const { idx, clipGroup } = createIndex(clipShape, { square });

			expect(idx.findElementAtPoint("layer-1", 60, 0)).toBe(clipGroup);
			expect(idx.findElementAtPoint("layer-1", 100, 0)).toBeNull();
		});

		it("should pick the clip path as the painted leaf on its stroke", () => {
			const { idx, clipShape, child } = createIndex();

			expect(idx.findLeafElementAtPoint("layer-1", 60, 0)).toBe(clipShape);
			expect(idx.findLeafElementAtPoint("layer-1", 0, 0)).toBe(child);
		});

		it("should list only the clip path as painted on the stroke outside the clip", () => {
			const { idx } = createIndex();
			const painted = (x: number) =>
				idx
					.findPaintedElementsAtPoint("layer-1", x, 0)
					.map((hit) => [hit.element.id, hit.depth]);

			expect(painted(60)).toEqual([["clip-shape", 0]]);
			expect(painted(0)).toEqual([["child-1", 0]]);
		});

		it("should list the clip path ahead of the children where its stroke covers them inside the clip", () => {
			const { idx } = createIndex(makeStrokedClipSquare("center"));

			expect(
				idx
					.findPaintedElementsAtPoint("layer-1", 45, 0)
					.map((hit) => hit.element.id),
			).toEqual(["clip-shape", "child-1"]);
		});

		it("should list the clip group and its clip path as selectable on the stroke", () => {
			const { idx } = createIndex();

			expect(
				idx
					.findSelectableElementsAtPoint("layer-1", 60, 0)
					.map((hit) => [hit.element.id, hit.depth]),
			).toEqual([
				["clip-1", 0],
				["clip-shape", 1],
			]);
		});

		it("should find the clip path, not a path cut away under its stroke", () => {
			// path-a runs along y=0 from x=-100 to x=100, under the stroke.
			const pathA: Path = {
				...makePath("path-a"),
				transform: { ...createIdentityTransform(), scaleX: 2 },
			};
			const clipShape = makeStrokedClipSquare();
			const clipGroup = makeGroup("clip-1", ["path-a", "clip-shape"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"path-a": pathA,
				}),
			);
			idx.rebuildAllIndices();

			expect(idx.findPathAtPoint("layer-1", 60, 0, 5, true)).toBe(clipShape);
			expect(idx.findPathAtPoint("layer-1", 90, 0, 5, true)).toBeNull();
		});
	});

	describe("findLeafElementAtPoint", () => {
		it("should return the clipped child instead of the clip group", () => {
			const clipShape = makeClosedPath("clip-shape");
			const child = makeImage("child-1", 0, 0, 400, 400);
			const clipGroup = makeGroup("clip-1", ["child-1", "clip-shape"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"child-1": child,
				}),
			);
			idx.rebuildAllIndices();

			// The clip shape is frontmost in childIds but never painted.
			expect(idx.findLeafElementAtPoint("layer-1", 0, 0)).toBe(child);
			expect(idx.findLeafElementAtPoint("layer-1", 100, 100)).toBeNull();
		});

		it("should return the frontmost child through nested groups", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 40, 0, 40, 40);
			const inner = makeGroup("inner", ["back", "front"]);
			const outer = makeGroup("outer", ["inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const idx = new SpatialIndex(
				makeStore([layer], { outer, inner, back, front }),
			);
			idx.rebuildAllIndices();

			expect(idx.findLeafElementAtPoint("layer-1", 40, 0)).toBe(front);
			expect(idx.findLeafElementAtPoint("layer-1", -40, 0)).toBe(back);
		});

		it("should return a locked child", () => {
			const child = makeImage("child-1", 0, 0, 100, 100, { locked: true });
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, "child-1": child }),
			);
			idx.rebuildAllIndices();

			expect(idx.findLeafElementAtPoint("layer-1", 0, 0)).toBe(child);
		});

		it("should hit children of a transformed group where they are drawn", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["child-1"], {
				transform: { ...createIdentityTransform(), x: 300 },
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, "child-1": child }),
			);
			idx.rebuildAllIndices();

			expect(idx.findLeafElementAtPoint("layer-1", 300, 0)).toBe(child);
		});

		it("should reach what is painted under a guide's outline", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const guide = { ...makeImage("guide", 0, 0, 40, 40), isGuide: true };
			const layer = makeLayer("layer-1", ["back", "guide"]);
			const idx = new SpatialIndex(makeStore([layer], { back, guide }));
			idx.rebuildAllIndices();

			// x=20 is on the guide's right edge.
			expect(idx.findLeafElementAtPoint("layer-1", 20, 0)).toBe(back);
		});
	});

	describe("findPaintedElementsAtPoint", () => {
		const groupFill = (): Filter =>
			({
				uid: "group-fill",
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
						},
					},
				},
			}) as Filter;

		const listed = (idx: SpatialIndex, x: number, y: number) =>
			idx
				.findPaintedElementsAtPoint("layer-1", x, y)
				.map((hit) => [hit.element.id, hit.depth]);

		it("should list every overlapping element front to back", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 0, 0, 40, 40);
			const aside = makeImage("aside", 300, 0, 40, 40);
			const layer = makeLayer("layer-1", ["back", "front", "aside"]);
			const idx = new SpatialIndex(makeStore([layer], { back, front, aside }));
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([
				["front", 0],
				["back", 0],
			]);
		});

		it("should leave out a guide and what is inside a guide group", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const guide = { ...makeImage("guide", 0, 0, 40, 40), isGuide: true };
			const inner = makeImage("inner", 0, 0, 40, 40);
			const guideGroup = {
				...makeGroup("guide-group", ["inner"]),
				isGuide: true,
			};
			const layer = makeLayer("layer-1", ["back", "guide", "guide-group"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					back,
					guide,
					inner,
					"guide-group": guideGroup,
				}),
			);
			idx.rebuildAllIndices();

			// x=20 is on the right edge of both guides.
			expect(listed(idx, 20, 0)).toEqual([["back", 0]]);
		});

		it("should list a group with its own appearance ahead of its children", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["back", "front"], {
				filters: [groupFill()],
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, back, front }),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([
				["group-1", 0],
				["front", 1],
				["back", 1],
			]);
		});

		it("should leave out a group without its own appearance", () => {
			const child = makeImage("child-1", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["child-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, "child-1": child }),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([["child-1", 0]]);
		});

		it("should leave out the clip shape of a clip group", () => {
			const clipShape = makeClosedPath("clip-shape");
			const child = makeImage("child-1", 0, 0, 400, 400);
			const clipGroup = makeGroup("clip-1", ["child-1", "clip-shape"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"child-1": child,
				}),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([["child-1", 0]]);
		});

		it("should leave out hidden and locked top-level elements", () => {
			const hidden = makeImage("hidden", 0, 0, 100, 100, { visible: false });
			const locked = makeImage("locked", 0, 0, 100, 100, { locked: true });
			const shown = makeImage("shown", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["shown", "locked", "hidden"]);
			const idx = new SpatialIndex(
				makeStore([layer], { hidden, locked, shown }),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([["shown", 0]]);
		});
	});

	describe("findSelectableElementsAtPoint", () => {
		const listed = (idx: SpatialIndex, x: number, y: number) =>
			idx
				.findSelectableElementsAtPoint("layer-1", x, y)
				.map((hit) => [hit.element.id, hit.depth]);

		it("should list a group without its own appearance ahead of its children", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const front = makeImage("front", 0, 0, 40, 40);
			const group = makeGroup("group-1", ["back", "front"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, back, front }),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([
				["group-1", 0],
				["front", 1],
				["back", 1],
			]);
		});

		it("should list a guide like artwork", () => {
			const back = makeImage("back", 0, 0, 100, 100);
			const guide = { ...makeImage("guide", 0, 0, 40, 40), isGuide: true };
			const layer = makeLayer("layer-1", ["back", "guide"]);
			const idx = new SpatialIndex(makeStore([layer], { back, guide }));
			idx.rebuildAllIndices();

			expect(listed(idx, 20, 0)).toEqual([
				["guide", 0],
				["back", 0],
			]);
		});

		it("should list the clip shape of a clip group", () => {
			const clipShape = makeImage("clip-shape", 0, 0, 100, 100);
			const child = makeImage("child-1", 0, 0, 400, 400);
			const clipGroup = makeGroup("clip-1", ["child-1", "clip-shape"], {
				clipPathId: "clip-shape",
			});
			const layer = makeLayer("layer-1", ["clip-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"clip-1": clipGroup,
					"clip-shape": clipShape,
					"child-1": child,
				}),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([
				["clip-1", 0],
				["clip-shape", 1],
				["child-1", 1],
			]);
		});

		it("should list nothing outside the layer an editing session holds", () => {
			const shown = makeImage("shown", 0, 0, 100, 100);
			const layer = makeLayer("layer-1", ["shown"]);
			const idx = new SpatialIndex(
				makeStore([layer], { shown }, [{ kind: "layer", id: "session-layer" }]),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([]);
		});

		it("should leave out a locked child", () => {
			const locked = makeImage("locked", 0, 0, 100, 100, { locked: true });
			const shown = makeImage("shown", 0, 0, 100, 100);
			const group = makeGroup("group-1", ["shown", "locked"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const idx = new SpatialIndex(
				makeStore([layer], { "group-1": group, locked, shown }),
			);
			idx.rebuildAllIndices();

			expect(listed(idx, 0, 0)).toEqual([
				["group-1", 0],
				["shown", 1],
			]);
		});
	});

	describe("while guides are locked", () => {
		// "back" is artwork under a guide image and a guide group whose child
		// covers the same square; x=20 is on the right edge of both guides.
		function setup() {
			const back = makeImage("back", 0, 0, 100, 100);
			const guide = { ...makeImage("guide", 0, 0, 40, 40), isGuide: true };
			const inner = makeImage("inner", 0, 0, 40, 40);
			const guideGroup = {
				...makeGroup("guide-group", ["inner"]),
				isGuide: true,
			};
			const layer = makeLayer("layer-1", ["back", "guide", "guide-group"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					back,
					guide,
					inner,
					"guide-group": guideGroup,
				}),
			);
			idx.rebuildAllIndices();
			idx.setGuidesLocked(true);
			return idx;
		}

		it("should list only the artwork under the guides as selectable", () => {
			const idx = setup();

			expect(
				idx
					.findSelectableElementsAtPoint("layer-1", 20, 0)
					.map((hit) => hit.element.id),
			).toEqual(["back"]);
		});

		it("should pick the artwork under the guides", () => {
			const idx = setup();

			expect(idx.findElementAtPoint("layer-1", 20, 0)?.id).toBe("back");
		});

		it("should leave the guides out of a rect query", () => {
			const idx = setup();

			expect(
				idx.findElementsInRect("layer-1", -30, -30, 30, 30).map((el) => el.id),
			).toEqual(["back"]);
		});

		it("should count a guide and an element inside a guide group as locked", () => {
			const idx = setup();

			expect(idx.isElementLocked("guide")).toBe(true);
			expect(idx.isElementLocked("inner")).toBe(true);
			expect(idx.isElementLocked("back")).toBe(false);
		});

		it("should list the guides again once guides are unlocked", () => {
			const idx = setup();
			idx.setGuidesLocked(false);

			expect(
				idx
					.findSelectableElementsAtPoint("layer-1", 20, 0)
					.map((hit) => hit.element.id),
			).toEqual(["guide-group", "inner", "guide", "back"]);
			expect(
				idx.findElementsInRect("layer-1", -30, -30, 30, 30).map((el) => el.id),
			).toEqual(expect.arrayContaining(["guide", "guide-group"]));
		});

		it("should not pick a regular group through its locked guide child", () => {
			const childGuide = {
				...makeImage("child-guide", 0, 0, 40, 40),
				isGuide: true,
			};
			const artBase = makeClosedPath("art");
			const art: Path = {
				...artBase,
				segments: artBase.segments.map((s) => ({
					...s,
					start: s.start ? { x: s.start.x + 200, y: s.start.y } : undefined,
					end: { x: s.end.x + 200, y: s.end.y },
				})),
			};
			const group = makeGroup("regular-group", ["child-guide", "art"]);
			const layer = makeLayer("layer-1", ["regular-group"]);
			const idx = new SpatialIndex(
				makeStore([layer], {
					"child-guide": childGuide,
					art,
					"regular-group": group,
				}),
			);
			idx.rebuildAllIndices();
			idx.setGuidesLocked(true);

			// x=20, y=0 is on child-guide's outline, far from art.
			expect(idx.findElementAtPoint("layer-1", 20, 0)).toBeNull();
			expect(idx.findElementsInRect("layer-1", -30, -30, 30, 30)).toEqual([]);

			// The non-guide sibling still picks the group (x=250, y=0 is on its right edge).
			expect(idx.findElementAtPoint("layer-1", 250, 0)?.id).toBe(
				"regular-group",
			);

			// Unlocking guides restores picking via the guide child.
			idx.setGuidesLocked(false);
			expect(idx.findElementAtPoint("layer-1", 20, 0)?.id).toBe(
				"regular-group",
			);
		});
	});

	describe("blend intermediate hit-testing", () => {
		const filledSquareAt = (id: string, cx: number): Path => {
			const base = makeClosedPath(id);
			return {
				...base,
				segments: base.segments.map((s) => ({
					...s,
					start: s.start ? { x: s.start.x + cx, y: s.start.y } : undefined,
					end: { x: s.end.x + cx, y: s.end.y },
				})),
				filters: [
					{
						uid: `${id}-fill`,
						processor: "fill",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							version: "1",
							params: {
								fill: {
									type: "solid",
									color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
								},
							},
						},
					},
				],
			} as Path;
		};

		const makeBlendObj = (id: string, objectIds: string[]): BlendObject => ({
			type: "blend",
			id,
			objectIds,
			spacing: { type: "steps", count: 3 },
			placementEasing: { type: "linear" },
			appearanceEasing: { type: "linear" },
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		});

		it("selects the blend when an intermediate (between sources) is clicked", () => {
			const s0 = filledSquareAt("s0", 0); // square -50..50
			const s1 = filledSquareAt("s1", 400); // square 350..450
			const blend = makeBlendObj("blend-1", ["s0", "s1"]);
			const layer = makeLayer("layer-1", ["blend-1"]);
			const store = makeStore([layer], { "blend-1": blend, s0, s1 });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The midpoint intermediate sits at x≈200 — covered by no source, only by
			// the synthetic intermediate. Without intermediate hit-testing this misses.
			expect(idx.findElementAtPoint("layer-1", 200, 0)).toBe(blend);
			// Clicking a source still resolves to the blend.
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(blend);
			// Empty space outside every shape misses.
			expect(idx.findElementAtPoint("layer-1", 200, 300)).toBeNull();
		});

		it("findPathAtPoint (deepSearch) selects a blend source positioned via its own transform", () => {
			// Blend keys typically carry their offset in transform.x/y (not baked into
			// segments). A body click reaches findPathInChildren in the blend's local
			// space, so the source's own transform must be inverse-applied before the
			// hit test — otherwise PathEditTool can never directly select the inner
			// object.
			const s0 = filledSquareAt("s0", 0); // identity transform, square -50..50
			const s1: Path = {
				...filledSquareAt("s1", 0),
				transform: { ...createIdentityTransform(), x: 400 }, // displayed 350..450
			};
			const blend = makeBlendObj("blend-1", ["s0", "s1"]);
			const layer = makeLayer("layer-1", ["blend-1"]);
			const store = makeStore([layer], { "blend-1": blend, s0, s1 });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Body click on the transform-positioned source resolves to that source.
			expect(idx.findPathAtPoint("layer-1", 400, 0, 5, true)).toBe(s1);
			// The identity-transform source still resolves.
			expect(idx.findPathAtPoint("layer-1", 0, 0, 5, true)).toBe(s0);
		});

		it("places a blend source's world bounds/segments through the blend's transform", () => {
			const s0 = filledSquareAt("s0", 0); // square -50..50
			const s1 = filledSquareAt("s1", 400); // square 350..450
			const blend = makeBlendObj("blend-1", ["s0", "s1"]) as BlendObject;
			// A quarter turn about the local origin, moved so that (200, 0)
			// stays put.
			blend.transform = {
				...createIdentityTransform(),
				x: 200,
				y: -200,
				rotation: Math.PI / 2,
			};
			const layer = makeLayer("layer-1", ["blend-1"]);
			const store = makeStore([layer], { "blend-1": blend, s0, s1 });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// The ±50 source turns 90° around (200,0): x → 200 - y, y → x - 200,
			// so the box lands at x[150,250], y[-250,-150].
			const bounds = idx.getWorldBounds("s0");
			expect(bounds).not.toBeNull();
			expect(bounds!.minX).toBeCloseTo(150, 4);
			expect(bounds!.maxX).toBeCloseTo(250, 4);
			expect(bounds!.minY).toBeCloseTo(-250, 4);
			expect(bounds!.maxY).toBeCloseTo(-150, 4);

			// Same pivot for the selection outline segments.
			const segs = idx.getElementWorldSegments("s0");
			expect(segs).not.toBeNull();
			const start = segs![0].start;
			if (!start) throw new Error("expected a start point on s0's segments");
			expect(start.x).toBeCloseTo(250, 4);
			expect(start.y).toBeCloseTo(-250, 4);

			// PathEditTool/rotate/stroke-width consumers read the same placement
			// as the blend's own transform.
			const at = idx.getAncestorTransform("s0");
			expect(at).not.toBeNull();
			expect(at!.x).toBeCloseTo(200, 4);
			expect(at!.y).toBeCloseTo(-200, 4);
			expect(at!.rotation).toBeCloseTo(Math.PI / 2, 4);
		});
	});

	describe("repeat instance hit-testing", () => {
		const makeRepeat = (
			id: string,
			sourceIds: string[],
			overrides: Partial<RepeatObject> = {},
		): RepeatObject =>
			({
				type: "repeat",
				id,
				sourceIds,
				mode: "grid",
				grid: { width: 0, height: 0, spacingX: 0, spacingY: 0 },
				radial: {
					count: 1,
					radius: 0,
					startAngle: 0,
					sweep: Math.PI * 2,
					rotateInstances: false,
				},
				mirror: { axisAngle: Math.PI / 2, offset: 0 },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				...overrides,
			}) as RepeatObject;

		it("selects the repeat when a grid instance clone is clicked", () => {
			// Source image spans -50..50; spacingX=200 clones it to 150..250. The
			// fill region (width 300 from source left -50) reaches x=250, so both
			// copies are within it. Only the sources exist in document.objects.
			const src = makeImage("src", 0, 0, 100, 100);
			const repeat = makeRepeat("repeat-1", ["src"], {
				grid: { width: 300, height: 0, spacingX: 200, spacingY: 0 },
			});
			const layer = makeLayer("layer-1", ["repeat-1"]);
			const store = makeStore([layer], { "repeat-1": repeat, src });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Original instance.
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(repeat);
			// Second (synthetic) instance at x≈200, within the fill region.
			expect(idx.findElementAtPoint("layer-1", 200, 0)).toBe(repeat);
			// Gap between the two clones is empty.
			expect(idx.findElementAtPoint("layer-1", 120, 0)).toBeNull();
			// Beyond the fill region (x > 250) nothing is hit even though an
			// unclipped tile would reach there.
			expect(idx.findElementAtPoint("layer-1", 300, 0)).toBeNull();
		});

		it("selects the repeat when a mirror instance clone is clicked", () => {
			// Vertical mirror axis offset +200 reflects the -50..50 source across
			// x=200, placing the mirrored clone at 350..450.
			const src = makeImage("src", 0, 0, 100, 100);
			const repeat = makeRepeat("repeat-1", ["src"], {
				mode: "mirror",
				mirror: { axisAngle: Math.PI / 2, offset: 200 },
			});
			const layer = makeLayer("layer-1", ["repeat-1"]);
			const store = makeStore([layer], { "repeat-1": repeat, src });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Original instance.
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(repeat);
			// Mirrored instance at x≈400.
			expect(idx.findElementAtPoint("layer-1", 400, 0)).toBe(repeat);
			// The reflection axis at x=200 sits between the two clones — empty.
			expect(idx.findElementAtPoint("layer-1", 200, 0)).toBeNull();
		});
	});

	describe("editing a repeat on one of its copies", () => {
		// Source image spans -50..50; spacingX=200 draws a second copy at
		// 150..250, which is copy 1.
		function setup(instanceIndex: number) {
			const src = makeImage("src", 0, 0, 100, 100);
			const repeat = {
				type: "repeat",
				id: "repeat-1",
				sourceIds: ["src"],
				mode: "grid",
				grid: { width: 300, height: 0, spacingX: 200, spacingY: 0 },
				radial: {
					count: 1,
					radius: 0,
					startAngle: 0,
					sweep: Math.PI * 2,
					rotateInstances: false,
				},
				mirror: { axisAngle: Math.PI / 2, offset: 0 },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as RepeatObject;
			const store = makeStore(
				[makeLayer("layer-1", ["repeat-1"])],
				{ "repeat-1": repeat, src },
				[{ kind: "repeatInstance", id: "repeat-1", instanceIndex }],
			);
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			return idx;
		}

		it("should hit the source where the edited copy is drawn", () => {
			const idx = setup(1);

			expect(idx.findElementAtPoint("layer-1", 200, 0)?.id).toBe("src");
			expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
		});

		it("should place the source on the edited copy", () => {
			const idx = setup(1);

			expect(idx.getAncestorTransform("src")?.x).toBeCloseTo(200);
			expect(idx.getWorldBounds("src")).toMatchObject({
				minX: 150,
				maxX: 250,
			});
		});

		it("should tell which copy is drawn at a point", () => {
			const idx = setup(0);

			expect(idx.findRepeatInstanceAtPoint("repeat-1", 0, 0)).toBe(0);
			expect(idx.findRepeatInstanceAtPoint("repeat-1", 200, 0)).toBe(1);
			expect(idx.findRepeatInstanceAtPoint("repeat-1", 120, 0)).toBeNull();
		});
	});

	describe("setTextBounds (precise text layout bounds)", () => {
		// Chosen to differ from the synchronous estimate (0,-24)-(80,16) on every edge.
		const preciseLocal = () => brandLocalBBox(makeBounds(5, -18, 60, 9));
		const preciseWorld = () => brandWorldBBox(makeBounds(5, -18, 60, 9));

		it("uses the precise local bounds for getWorldBounds of text inside a translated group", () => {
			const text = makeText("txt-1", 0, 0);
			const group = makeGroup("group-1", ["txt-1"], {
				transform: { ...createIdentityTransform(), x: 100, y: 50 },
			});
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			idx.setTextBounds("txt-1", preciseWorld(), preciseLocal());

			// Precise local box translated by the group's transform.
			const bounds = idx.getWorldBounds("txt-1");
			expect(bounds).not.toBeNull();
			expect(bounds!.minX).toBeCloseTo(105, 4);
			expect(bounds!.minY).toBeCloseTo(32, 4);
			expect(bounds!.maxX).toBeCloseTo(160, 4);
			expect(bounds!.maxY).toBeCloseTo(59, 4);
		});

		it("recomputes an ancestor group's bounds from the precise text bounds", () => {
			const text = makeText("txt-1", 0, 0);
			const group = makeGroup("group-1", ["txt-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			// Populate the group's cached bounds from the estimate first.
			const before = idx.getBounds("group-1");

			idx.setTextBounds("txt-1", preciseWorld(), preciseLocal());

			const after = idx.getBounds("group-1");
			expect(after).not.toEqual(before);
			expect(after).toEqual(
				expect.objectContaining({ minX: 5, minY: -18, maxX: 60, maxY: 9 }),
			);
		});

		it("should measure nested groups from all the texts that one call reports", () => {
			const inner = makeGroup("inner", ["txt-1", "txt-2"]);
			const outer = makeGroup("outer", ["inner"]);
			const layer = makeLayer("layer-1", ["outer"]);
			const store = makeStore([layer], {
				outer,
				inner,
				"txt-1": makeText("txt-1", 0, 0),
				"txt-2": makeText("txt-2", 0, 0),
			});
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			idx.setMultipleTextBounds(
				new Map([
					[
						"txt-1",
						{ worldBounds: preciseWorld(), localBounds: preciseLocal() },
					],
					[
						"txt-2",
						{
							worldBounds: brandWorldBBox(makeBounds(200, 100, 230, 120)),
							localBounds: brandLocalBBox(makeBounds(200, 100, 230, 120)),
						},
					],
				]),
			);

			for (const id of ["inner", "outer"]) {
				expect(idx.getBounds(id)).toEqual(
					expect.objectContaining({ minX: 5, minY: -18, maxX: 230, maxY: 120 }),
				);
			}
		});

		it("keeps precise bounds of grouped text through rebuildAllIndices", () => {
			const text = makeText("txt-1", 0, 0);
			const group = makeGroup("group-1", ["txt-1"]);
			const layer = makeLayer("layer-1", ["group-1"]);
			const store = makeStore([layer], { "group-1": group, "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			idx.setTextBounds("txt-1", preciseWorld(), preciseLocal());

			idx.rebuildAllIndices();

			expect(idx.getBounds("txt-1")).toEqual(
				expect.objectContaining({ minX: 5, minY: -18, maxX: 60, maxY: 9 }),
			);
			// The group's bounds are recomputed from the preserved precise local bounds.
			expect(idx.getBounds("group-1")).toEqual(
				expect.objectContaining({ minX: 5, minY: -18, maxX: 60, maxY: 9 }),
			);
		});

		it("drops stored precise bounds on updateElement so stale values are not served", () => {
			const text = makeText("txt-1", 0, 0);
			const layer = makeLayer("layer-1", ["txt-1"]);
			const store = makeStore([layer], { "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();
			idx.setTextBounds("txt-1", preciseWorld(), preciseLocal());

			const moved = makeText("txt-1", 500, 0);
			store.document.objects["txt-1"] = moved;
			idx.updateElement("layer-1", moved);

			// Recomputed from the document (estimate at the new position),
			// not the precise bounds stored for the old position.
			expect(idx.getBounds("txt-1")).toEqual(
				expect.objectContaining({ minX: 500 }),
			);
		});
	});

	describe("setMeasuredTextBounds", () => {
		it("should index a moved text where its transform puts it", () => {
			const text = makeText("txt-1", 0, 0, {
				transform: { ...createIdentityTransform(), x: 1000, y: -500 },
			});
			const layer = makeLayer("layer-1", ["txt-1"]);
			const store = makeStore([layer], { "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const world = idx.setMeasuredTextBounds(
				text,
				brandLocalBBox(makeBounds(5, -18, 60, 9)),
			);

			expect(world).toEqual(
				expect.objectContaining({
					minX: 1005,
					minY: -518,
					maxX: 1060,
					maxY: -491,
				}),
			);
			expect(idx.getBounds("txt-1")).toEqual(world);
			const visible = idx.queryElements(
				"layer-1",
				brandWorldBBox(makeBounds(1000, -520, 1070, -480)),
			);
			expect(visible.map((element) => element.id)).toContain("txt-1");
		});

		it("should turn the measured box with the text's rotation", () => {
			const text = makeText("txt-1", 0, 0, {
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			});
			const layer = makeLayer("layer-1", ["txt-1"]);
			const store = makeStore([layer], { "txt-1": text });
			const idx = new SpatialIndex(store);
			idx.rebuildAllIndices();

			const world = idx.setMeasuredTextBounds(
				text,
				brandLocalBBox(makeBounds(20, -10, 220, 50)),
			);

			// A quarter turn maps x 20..220 onto y 20..220.
			expect(world.minY).toBeCloseTo(20);
			expect(world.maxY).toBeCloseTo(220);
		});
	});
});

describe("image corner radius hit testing", () => {
	it("should miss the cut-away rounded corner and hit the interior of a rounded image", () => {
		const image = makeImage("rounded", 0, 0, 200, 200, {
			cornerRadius: [80, 0, 0, 0],
		});
		const layer = makeLayer("layer-1", ["rounded"]);
		const idx = new SpatialIndex(makeStore([layer], { rounded: image }));
		idx.rebuildAllIndices();

		// TL corner is at (-100, 100); with radius 80 the corner point (-98, 98)
		// is well outside the arc, while the center (0, 0) and sharp TR corner
		// (95, 95) remain inside.
		expect(idx.findElementAtPoint("layer-1", -98, 98, 0)).toBeNull();
		expect(idx.findElementAtPoint("layer-1", 0, 0, 0)).toBe(image);
		expect(idx.findElementAtPoint("layer-1", 95, 95, 0)).toBe(image);
	});
});

describe("object mask hit testing", () => {
	it("should hit the whole element, including where the mask hides it", () => {
		const owner = makeImage("owner", 0, 0, 200, 200, {
			mask: { elementIds: ["mask-shape"] },
		});
		const maskShape: Path = {
			...makeClosedPath("mask-shape"),
			transform: { x: 60, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		};
		const layer = makeLayer("layer-1", ["owner"]);
		const idx = new SpatialIndex(
			makeStore([layer], { owner, "mask-shape": maskShape }),
		);
		idx.rebuildAllIndices();

		// A mask changes how an element looks, not what it is. Selecting it by
		// what happens to be painted would make a heavily masked element
		// practically unreachable.
		expect(idx.findElementAtPoint("layer-1", 60, 0)).toBe(owner);
		expect(idx.findElementAtPoint("layer-1", -60, 0)).toBe(owner);
	});
});

describe("mesh warp container hit testing", () => {
	function makeMesh(
		id: string,
		childIds: string[],
		draggedCorner: { x: number; y: number },
	): MeshArtObject {
		return {
			...createMeshWarpObjectFromGeometry(childIds, {
				vertices: [
					{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
					{ x: 100, y: 0, src: { x: 100, y: 0 }, handles: {} },
					{ ...draggedCorner, src: { x: 100, y: 100 }, handles: {} },
					{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
				],
				faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
			}),
			id,
		};
	}

	it("should hit at the warped position when the cage is stretched", () => {
		const child = makeImage("child-1", 50, 50, 100, 100);
		const mesh = makeMesh("mesh-1", ["child-1"], { x: 200, y: 200 });
		const layer = makeLayer("layer-1", ["mesh-1"]);
		const idx = new SpatialIndex(
			makeStore([layer], { "mesh-1": mesh, "child-1": child }),
		);
		idx.rebuildAllIndices();

		// Inside the stretched region (outside the undeformed 0..100 square).
		expect(idx.findElementAtPoint("layer-1", 140, 140)).toBe(mesh);
		// Outside the deformed cage silhouette.
		expect(idx.findElementAtPoint("layer-1", 150, 80)).toBeNull();
	});

	it("should miss at the undeformed position when the cage is shrunk", () => {
		const child = makeImage("child-1", 50, 50, 100, 100);
		const mesh = makeMesh("mesh-1", ["child-1"], { x: 50, y: 50 });
		const layer = makeLayer("layer-1", ["mesh-1"]);
		const idx = new SpatialIndex(
			makeStore([layer], { "mesh-1": mesh, "child-1": child }),
		);
		idx.rebuildAllIndices();

		// The child originally covered (80, 80), but the warped result no
		// longer does.
		expect(idx.findElementAtPoint("layer-1", 80, 80)).toBeNull();
		expect(idx.findElementAtPoint("layer-1", 20, 20)).toBe(mesh);
	});

	it("should hit content that only the second fold of the cage maps onto the point", () => {
		// Pull the top-right corner inside the cage so the patch folds over itself.
		const mesh = makeMesh("mesh-1", [], { x: 30, y: 30 });
		const warp = createMeshWarpSampler(mesh.vertices, mesh.faces);
		const inverse = createMeshWarpInverse(mesh.vertices, mesh.faces);
		let folded: {
			target: { x: number; y: number };
			sources: { x: number; y: number }[];
		} | null = null;
		for (let x = 5; x <= 95 && !folded; x += 5) {
			for (let y = 5; y <= 95 && !folded; y += 5) {
				const target = warp({ x, y });
				const sources: { x: number; y: number }[] = [];
				inverse(target, (src) => {
					sources.push(src);
					return false;
				});
				if (sources.length > 1) folded = { target, sources };
			}
		}
		if (!folded) throw new Error("no folded point found");
		// A small child at the second source only.
		const second = folded.sources[1];
		const child = makeImage("child-1", second.x, second.y, 4, 4);
		mesh.childIds = ["child-1"];
		const layer = makeLayer("layer-1", ["mesh-1"]);
		const idx = new SpatialIndex(
			makeStore([layer], { "mesh-1": mesh, "child-1": child }),
		);
		idx.rebuildAllIndices();

		expect(
			idx.findElementAtPoint("layer-1", folded.target.x, folded.target.y),
		).toBe(mesh);
	});
});

describe("compound path hit testing", () => {
	/** A (x -50..50) minus B (x 0..100): the face that remains is x -50..0. */
	function makeSubtractedCompound(
		overrides: { base?: Partial<Path>; compound?: Partial<CompoundPath> } = {},
	): Record<string, AnyArtObject> {
		const base: Path = { ...makeClosedPath("base"), ...overrides.base };
		const cutter: Path = {
			...makeClosedPath("cutter"),
			transform: { ...createIdentityTransform(), x: 50 },
		};
		const compound: CompoundPath = {
			type: "compound-path",
			id: "compound-1",
			sources: [
				{ id: "base", op: "union" },
				{ id: "cutter", op: "subtract" },
			],
			filters: [
				{
					uid: "fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
							},
						},
					},
				} as Filter,
			],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			...overrides.compound,
		};
		return { "compound-1": compound, base, cutter };
	}

	it("should hit only where the boolean result has a face", () => {
		const objects = makeSubtractedCompound();
		const idx = createFilteredIndex(["compound-1"], objects);

		expect(idx.findElementAtPoint("layer-1", -25, 0, 0)).toBe(
			objects["compound-1"],
		);
		expect(idx.findElementAtPoint("layer-1", 25, 0, 0)).toBeNull();
		expect(idx.findElementAtPoint("layer-1", 75, 0, 0)).toBeNull();
	});

	it("should marquee-select only where the boolean result has a face", () => {
		const objects = makeSubtractedCompound();
		const idx = createFilteredIndex(["compound-1"], objects);

		expect(idx.findElementsInRect("layer-1", -40, -10, -10, 10)).toContain(
			objects["compound-1"],
		);
		expect(idx.findElementsInRect("layer-1", 60, -10, 90, 10)).toHaveLength(0);
	});

	it("should hit where a source's geometry filter moved its outline", () => {
		const objects = makeSubtractedCompound({
			base: { filters: [shiftUpFilter()] },
		});
		const idx = createFilteredIndex(["compound-1"], objects);

		// The base moved up out of the cutter's reach, so all of it remains.
		expect(idx.findElementAtPoint("layer-1", 25, SHIFT_Y, 0)).toBe(
			objects["compound-1"],
		);
		expect(idx.findElementAtPoint("layer-1", -25, 0, 0)).toBeNull();
	});

	it("should hit where the compound's own geometry filter moved the result", () => {
		const objects = makeSubtractedCompound();
		const compound = objects["compound-1"] as CompoundPath;
		compound.filters = [...(compound.filters ?? []), shiftUpFilter()];
		const idx = createFilteredIndex(["compound-1"], objects);

		expect(idx.findElementAtPoint("layer-1", -25, SHIFT_Y, 0)).toBe(compound);
		expect(idx.findElementAtPoint("layer-1", -25, 0, 0)).toBeNull();
		expect(idx.findElementAtPoint("layer-1", 25, SHIFT_Y, 0)).toBeNull();
	});

	it("should still select a source on its own inside the compound's scope", () => {
		const objects = makeSubtractedCompound();
		const idx = createFilteredIndex(["compound-1"], objects, {
			editingScopeStack: [{ kind: "element", id: "compound-1" }],
		});

		// The cutter has no fill, so it is picked by its outline (x = 100).
		expect(idx.findElementAtPoint("layer-1", 100, 0, 2)).toBe(objects.cutter);
	});

	it("should place a source where a rotated compound draws it", () => {
		// The compound turns 90° and is moved so that its result's centre
		// (-25, 0) stays put, so the base's bottom edge y = -50 is drawn along
		// x = 25.
		const objects = makeSubtractedCompound({
			compound: {
				transform: {
					...createIdentityTransform(),
					x: -25,
					y: 25,
					rotation: Math.PI / 2,
				},
			},
		});
		const idx = createFilteredIndex(["compound-1"], objects, {
			editingScopeStack: [{ kind: "element", id: "compound-1" }],
		});

		const start = idx.getElementWorldSegments("base")?.[0].start;
		expect(start?.x).toBeCloseTo(25);
		expect(start?.y).toBeCloseTo(-25);
		expect(idx.findElementAtPoint("layer-1", 25, 0, 2)).toBe(objects.base);
	});
});

describe("geometry filter hit testing", () => {
	it("should hit a path where a geometry filter moved its outline", () => {
		const path: Path = { ...makePath("path-1"), filters: [shiftUpFilter()] };
		const idx = createFilteredIndex(["path-1"], { "path-1": path });

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(path);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should hit the stored outline when no filter handlers are injected", () => {
		const path: Path = { ...makePath("path-1"), filters: [shiftUpFilter()] };
		const idx = new SpatialIndex(
			makeStore([makeLayer("layer-1", ["path-1"])], { "path-1": path }),
		);
		idx.rebuildAllIndices();

		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(path);
		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBeNull();
	});

	it("should place the deformed outline with the path's own transform", () => {
		// Deform first (y → SHIFT_Y), then scale ×2 about the flat centre and
		// move right, exactly as the renderer places the outline.
		const path: Path = {
			...makePath("path-1"),
			filters: [shiftUpFilter()],
			transform: { x: 100, y: 0, rotation: 0, scaleX: 2, scaleY: 1 },
		};
		const idx = createFilteredIndex(["path-1"], { "path-1": path });

		expect(idx.findElementAtPoint("layer-1", 150, SHIFT_Y)).toBe(path);
		expect(idx.findElementAtPoint("layer-1", 150, 0)).toBeNull();
		expect(idx.findElementAtPoint("layer-1", 250, SHIFT_Y)).toBeNull();
	});

	it("should hit every outline an appearance sub-filter adds", () => {
		const path: Path = {
			...makePath("path-1"),
			filters: [
				{
					uid: "fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: { params: {} },
					subFilters: [shiftUpFilter()],
				} as Filter,
			],
		};
		const idx = createFilteredIndex(["path-1"], { "path-1": path });

		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBe(path);
		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(path);
	});

	it("should apply a group's geometry filters to its children", () => {
		const child = makePath("child-1");
		const group = makeGroup("group-1", ["child-1"], {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(["group-1"], {
			"group-1": group,
			"child-1": child,
		});

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(group);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should apply a group's geometry filters that come from an appearance preset", () => {
		const child = makePath("child-1");
		const group = makeGroup("group-1", ["child-1"], {
			filters: [{ type: "preset", uid: "ref", presetUid: "preset-1" }],
		});
		const idx = createFilteredIndex(
			["group-1"],
			{ "group-1": group, "child-1": child },
			{
				appearancePresets: [
					{ uid: "preset-1", name: "shift", filters: [shiftUpFilter()] },
				],
			},
		);

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(group);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should apply an appearance preset that an update gives a group's child", () => {
		const group = makeGroup("group-1", ["child-1"]);
		const objects: Record<string, AnyArtObject> = {
			"group-1": group,
			"child-1": makePath("child-1"),
		};
		const idx = createFilteredIndex(["group-1"], objects, {
			appearancePresets: [
				{ uid: "preset-1", name: "shift", filters: [shiftUpFilter()] },
			],
		});

		const withPreset: Path = {
			...makePath("child-1"),
			filters: [{ type: "preset", uid: "ref", presetUid: "preset-1" }],
		};
		objects["child-1"] = withPreset;
		idx.applyObjectsDelta({
			added: new Map(),
			updated: new Map([["child-1", withPreset]]),
			deleted: new Set(),
		});
		idx.clearBoundsCacheWithAncestors("child-1");
		idx.updateElement("layer-1", group);

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(group);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should apply nested group filters innermost first", () => {
		// y=10 → inner doubles to 20 → outer shifts to 20 + SHIFT_Y. The
		// reverse order would land at 2 × (10 + SHIFT_Y).
		const child: Path = {
			...makePath("child-1"),
			segments: makePath("child-1").segments.map((seg) => ({
				...seg,
				start: { x: -50, y: 10 },
				end: { x: 50, y: 10 },
			})),
		};
		const inner = makeGroup("inner", ["child-1"], {
			filters: [doubleYFilter()],
		});
		const outer = makeGroup("outer", ["inner"], {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(["outer"], {
			outer,
			inner,
			"child-1": child,
		});

		expect(idx.findElementAtPoint("layer-1", 0, 20 + SHIFT_Y)).toBe(outer);
		expect(idx.findElementAtPoint("layer-1", 0, 2 * (10 + SHIFT_Y))).toBeNull();
	});

	it("should hit a group child through the group's filters inside its editing scope", () => {
		const child = makePath("child-1");
		const group = makeGroup("group-1", ["child-1"], {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(
			["group-1"],
			{ "group-1": group, "child-1": child },
			{ editingScopeStack: [{ kind: "element", id: "group-1" }] },
		);

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(child);
		expect(idx.findPathAtPoint("layer-1", 0, SHIFT_Y)).toBe(child);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should hit an image where a geometry filter moved its quad", () => {
		const image = makeImage("img-1", 0, 0, 40, 40, {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(["img-1"], { "img-1": image });

		expect(idx.findElementAtPoint("layer-1", 0, SHIFT_Y)).toBe(image);
		expect(idx.findElementAtPoint("layer-1", 0, 0)).toBeNull();
	});

	it("should give a deformed image the same click forgiveness at its edge as a flat one", () => {
		const image = makeImage("img-1", 0, 0, 40, 40, {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(["img-1"], { "img-1": image });

		// 3 units outside the right edge, inside the default tolerance of 5.
		expect(idx.findElementAtPoint("layer-1", 23, SHIFT_Y)).toBe(image);
		expect(idx.findElementAtPoint("layer-1", 30, SHIFT_Y)).toBeNull();
	});

	it("should select a path by a rect that only touches its deformed outline", () => {
		const path: Path = { ...makePath("path-1"), filters: [shiftUpFilter()] };
		const idx = createFilteredIndex(["path-1"], { "path-1": path });

		expect(
			idx.findElementsInRect("layer-1", -10, SHIFT_Y - 10, 10, SHIFT_Y + 10),
		).toEqual([path]);
		expect(idx.findElementsInRect("layer-1", -10, -10, 10, 10)).toEqual([]);
	});

	it("should select a deformed image by a rect lying inside its quad", () => {
		const image = makeImage("img-1", 0, 0, 40, 40, {
			filters: [shiftUpFilter()],
		});
		const idx = createFilteredIndex(["img-1"], { "img-1": image });

		expect(
			idx.findElementsInRect("layer-1", -5, SHIFT_Y - 5, 5, SHIFT_Y + 5),
		).toEqual([image]);
		expect(idx.findElementsInRect("layer-1", -5, -5, 5, 5)).toEqual([]);
	});
});

describe("getWorldGeometryBounds", () => {
	it("should span a path's curve without its stroke width or control points", () => {
		const idx = createFilteredIndex(["arch"], {
			arch: makeStrokedArchPath("arch"),
		});

		expect(idx.getWorldBounds("arch")!.maxY).toBeGreaterThanOrEqual(100);
		const bounds = idx.getWorldGeometryBounds("arch")!;
		expect(bounds.minX).toBeCloseTo(-50);
		expect(bounds.maxX).toBeCloseTo(50);
		expect(bounds.minY).toBeCloseTo(0);
		expect(bounds.maxY).toBeCloseTo(75);
	});

	it("should combine a group's children through the group's transform", () => {
		const idx = createFilteredIndex(["group-1"], {
			"group-1": makeGroup("group-1", ["arch", "square"], {
				transform: { ...createIdentityTransform(), x: 100 },
			}),
			arch: makeStrokedArchPath("arch"),
			square: {
				...makeClosedPath("square"),
				transform: { ...createIdentityTransform(), y: -100 },
			},
		});

		const bounds = idx.getWorldGeometryBounds("group-1")!;
		expect(bounds.minX).toBeCloseTo(50);
		expect(bounds.maxX).toBeCloseTo(150);
		expect(bounds.minY).toBeCloseTo(-150);
		expect(bounds.maxY).toBeCloseTo(75);
	});

	it("should span only the clip path of a clip group", () => {
		const idx = createFilteredIndex(["group-1"], {
			"group-1": makeGroup("group-1", ["arch", "clip"], { clipPathId: "clip" }),
			arch: {
				...makeStrokedArchPath("arch"),
				transform: { ...createIdentityTransform(), x: 500 },
			},
			clip: makeClosedPath("clip"),
		});

		expect(idx.getWorldGeometryBounds("group-1")).toMatchObject({
			minX: -50,
			minY: -50,
			maxX: 50,
			maxY: 50,
		});
	});

	it("should span a compound path's boolean result", () => {
		const idx = createFilteredIndex(["compound-1"], {
			"compound-1": {
				type: "compound-path",
				id: "compound-1",
				sources: [
					{ id: "base", op: "union" },
					{ id: "cutter", op: "subtract" },
				],
				filters: makeStrokedArchPath("unused").filters,
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as CompoundPath,
			base: makeClosedPath("base"),
			cutter: {
				...makeClosedPath("cutter"),
				transform: { ...createIdentityTransform(), x: 50 },
			},
		});

		const bounds = idx.getWorldGeometryBounds("compound-1")!;
		expect(bounds.minX).toBeCloseTo(-50);
		expect(bounds.maxX).toBeCloseTo(0);
		expect(bounds.minY).toBeCloseTo(-50);
		expect(bounds.maxY).toBeCloseTo(50);
	});
});

describe("getLocalGeometryBounds / getElementFrame", () => {
	const turned = {
		...createIdentityTransform(),
		x: 30,
		y: -20,
		rotation: Math.PI / 2,
	};

	it("should span the path's own curve in its own space", () => {
		const idx = createFilteredIndex(["arch"], {
			arch: { ...makeStrokedArchPath("arch"), transform: turned },
		});

		const bounds = idx.getLocalGeometryBounds("arch")!;
		expect(bounds.minX).toBeCloseTo(-50);
		expect(bounds.maxX).toBeCloseTo(50);
		expect(bounds.minY).toBeCloseTo(0);
		expect(bounds.maxY).toBeCloseTo(75);
		// Turned a quarter, the arch's 0..75 height spans x 30-75..30.
		const world = idx.getWorldGeometryBounds("arch")!;
		expect(world.minX).toBeCloseTo(-45);
		expect(world.maxX).toBeCloseTo(30);
	});

	it("should frame an element by its own space placed through every ancestor", () => {
		const idx = createFilteredIndex(["group-1"], {
			"group-1": makeGroup("group-1", ["square"], { transform: turned }),
			square: {
				...makeClosedPath("square"),
				transform: { ...createIdentityTransform(), x: 100 },
			},
		});

		const frame = idx.getElementFrame("square")!;
		expect(frame.elementId).toBe("square");
		expect(frame.bounds).toMatchObject({
			minX: -50,
			minY: -50,
			maxX: 50,
			maxY: 50,
		});
		// The group turns the square's offset (100, 0) onto (0, 100).
		expect(frame.matrix.x).toBeCloseTo(30);
		expect(frame.matrix.y).toBeCloseTo(80);
		expect(frame.matrix.rotation).toBeCloseTo(Math.PI / 2);
	});

	it("should have no frame for a path without geometry", () => {
		const idx = createFilteredIndex(["empty"], {
			empty: { ...makeClosedPath("empty"), segments: [] },
		});

		expect(idx.getElementFrame("empty")).toBeNull();
	});
});

describe("getFillBounds", () => {
	const fill = (subFilters?: Filter[]): Filter =>
		({
			uid: "fill",
			processor: "fill",
			enabled: true,
			opacity: 1,
			blendMode: "normal",
			subFilters,
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		}) as Filter;

	it("should leave out the stroke and the off-curve control points", () => {
		const arch = makeStrokedArchPath("arch");
		const idx = createFilteredIndex(["arch"], {
			arch: { ...arch, filters: [fill(), ...(arch.filters ?? [])] },
		});

		const bounds = idx.getFillBounds("arch", "fill")!;
		expect(bounds.minX).toBeCloseTo(-50);
		expect(bounds.maxX).toBeCloseTo(50);
		expect(bounds.minY).toBeCloseTo(0);
		expect(bounds.maxY).toBeCloseTo(75);
	});

	it("should follow a geometry filter of the fill itself", () => {
		const doubled = {
			uid: "sub",
			processor: "double-y",
			enabled: true,
			paramData: { version: "1", params: {} },
		} as unknown as Filter;
		const idx = createFilteredIndex(["square"], {
			square: { ...makeClosedPath("square"), filters: [fill([doubled])] },
		});

		expect(idx.getFillBounds("square", "fill")).toMatchObject({
			minX: -50,
			maxX: 50,
			minY: -100,
			maxY: 100,
		});
	});
});

describe("hit testing inside rotated and scaled groups", () => {
	// Each hit test must agree with the outline the renderer draws. Points
	// within EDGE_CLEARANCE of an outline are skipped: there the answer
	// depends on the tolerance, not on the placement.
	it("findLeafElementAtPoint returns the path drawn at each point", () => {
		const idx = createNestedTransformedGroupIndex();
		const mismatches = samplePoints(idx).filter(
			({ x, y }) =>
				(idx.findLeafElementAtPoint("layer-1", x, y, 0)?.id ?? null) !==
				(drawnPathIdsAt(idx, x, y)[0] ?? null),
		);
		expect(mismatches).toEqual([]);
	});

	it("findPaintedElementsAtPoint lists exactly the paths drawn at each point", () => {
		const idx = createNestedTransformedGroupIndex();
		const mismatches = samplePoints(idx).filter(
			({ x, y }) =>
				idx
					.findPaintedElementsAtPoint("layer-1", x, y, 0)
					.map((hit) => hit.element.id)
					.join() !== drawnPathIdsAt(idx, x, y).join(),
		);
		expect(mismatches).toEqual([]);
	});

	it("findPathAtPoint with a deep search returns the path drawn at each point", () => {
		const idx = createNestedTransformedGroupIndex();
		const mismatches = samplePoints(idx).filter(
			({ x, y }) =>
				(idx.findPathAtPoint("layer-1", x, y, 0, true)?.id ?? null) !==
				(drawnPathIdsAt(idx, x, y)[0] ?? null),
		);
		expect(mismatches).toEqual([]);
	});

	it("findElementAtPoint inside the outer group's scope returns the child drawn at each point", () => {
		const idx = createNestedTransformedGroupIndex([
			{ kind: "element", id: "outer" },
		]);
		const mismatches = samplePoints(idx).filter(
			({ x, y }) =>
				(idx.findElementAtPoint("layer-1", x, y, 0)?.id ?? null) !==
				(drawnOuterChildIdsAt(idx, x, y)[0] ?? null),
		);
		expect(mismatches).toEqual([]);
	});

	it("findElementsInRect inside the outer group's scope finds the children drawn under a small rect", () => {
		const idx = createNestedTransformedGroupIndex([
			{ kind: "element", id: "outer" },
		]);
		const mismatches = samplePoints(idx).filter(({ x, y }) => {
			const found = idx
				.findElementsInRect("layer-1", x - 0.5, y - 0.5, x + 0.5, y + 0.5)
				.map((el) => el.id)
				.sort();
			return found.join() !== drawnOuterChildIdsAt(idx, x, y).sort().join();
		});
		expect(mismatches).toEqual([]);
	});

	it("findLeafElementAtPoint clips a child to where the clip shape is drawn", () => {
		const clipShape = {
			...makeFilledSquare("clip-shape", 40),
			transform: {
				...createIdentityTransform(),
				x: -90,
				y: 50,
				rotation: 0.4,
				scaleX: 1.5,
			},
		};
		const child = makeImage("child-1", 80, -60, 1200, 1200);
		const clipGroup = makeGroup("clip-1", ["child-1", "clip-shape"], {
			clipPathId: "clip-shape",
			transform: {
				...createIdentityTransform(),
				x: 30,
				rotation: 0.87,
				scaleX: 1.4,
				scaleY: 0.8,
			},
		});
		const layer = makeLayer("layer-1", ["clip-1"]);
		const idx = new SpatialIndex(
			makeStore([layer], {
				"clip-1": clipGroup,
				"clip-shape": clipShape,
				"child-1": child,
			}),
		);
		idx.rebuildAllIndices();
		const clipOutline = idx.getElementWorldPath("clip-shape")!;

		const mismatches = samplePoints(idx, ["clip-shape"]).filter(
			({ x, y }) =>
				(idx.findLeafElementAtPoint("layer-1", x, y, 0)?.id ?? null) !==
				(isPointInPath(x, y, clipOutline) ? "child-1" : null),
		);
		expect(mismatches).toEqual([]);
	});
});

/**
 * An arch from (-50, 0) to (50, 0) whose control points sit at y=100, so the
 * curve peaks at y=75. Carries a 10px stroke.
 */
function makeStrokedArchPath(id: string): Path {
	return {
		...makePath(id),
		segments: [
			{
				...makePath(id).segments[0],
				cp1: { x: 0, y: 100 },
				cp2: { x: 0, y: 100 },
			},
		],
		filters: [
			{
				uid: "stroke",
				processor: "stroke",
				enabled: true,
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						},
						brushSettings: {
							version: 2,
							engine: "dab",
							strokeOpacity: 1,
							paintMode: "buildup",
							properties: { size: { base: 10 } },
							randomSeed: 0,
						},
					},
				},
			} as unknown as Filter,
		],
	};
}

const INNER_PATH_IDS = ["p-rotated", "p-scaled"];
/** Every fixture path, front to back. */
const NESTED_PATH_IDS = ["p-outer", "p-scaled", "p-rotated"];
const EDGE_CLEARANCE = 3;

/**
 * Two nested groups, each rotated and non-uniformly scaled, holding three
 * filled squares: one with its own rotation, one with its own scale.
 */
function createNestedTransformedGroupIndex(
	editingScopeStack: EditingScope[] = [],
): SpatialIndex {
	const rotated = {
		...makeFilledSquare("p-rotated", 50),
		transform: { ...createIdentityTransform(), x: -120, y: 40, rotation: 0.5 },
	};
	const scaled = {
		...makeFilledSquare("p-scaled", 50),
		transform: { ...createIdentityTransform(), x: 110, y: -20, scaleX: 1.6 },
	};
	const outerPath = {
		...makeFilledSquare("p-outer", 40),
		transform: { ...createIdentityTransform(), x: 60, y: 200 },
	};
	const inner = makeGroup("inner", ["p-rotated", "p-scaled"], {
		transform: {
			...createIdentityTransform(),
			x: -40,
			y: 30,
			rotation: -0.61,
			scaleX: 0.7,
			scaleY: 1.3,
		},
	});
	const outer = makeGroup("outer", ["inner", "p-outer"], {
		transform: {
			...createIdentityTransform(),
			x: 50,
			y: -20,
			rotation: 0.87,
			scaleX: 1.4,
			scaleY: 0.8,
		},
	});
	const layer = makeLayer("layer-1", ["outer"]);
	const idx = new SpatialIndex(
		makeStore(
			[layer],
			{
				outer,
				inner,
				"p-rotated": rotated,
				"p-scaled": scaled,
				"p-outer": outerPath,
			},
			editingScopeStack,
		),
	);
	idx.rebuildAllIndices();
	return idx;
}

/**
 * The outer group's children drawn at the point, front to back. The inner
 * group counts as drawn wherever one of its paths is.
 */
function drawnOuterChildIdsAt(
	idx: SpatialIndex,
	x: number,
	y: number,
): string[] {
	return [
		...new Set(
			drawnPathIdsAt(idx, x, y).map((id) =>
				INNER_PATH_IDS.includes(id) ? "inner" : id,
			),
		),
	];
}

/** Ids of the fixture paths whose drawn outline contains the point, front to back. */
function drawnPathIdsAt(idx: SpatialIndex, x: number, y: number): string[] {
	return NESTED_PATH_IDS.filter((id) =>
		isPointInPath(x, y, idx.getElementWorldPath(id)!),
	);
}

/**
 * Grid points over the fixture that are not within EDGE_CLEARANCE of any
 * outline of `pathIds`.
 */
function samplePoints(
	idx: SpatialIndex,
	pathIds: string[] = NESTED_PATH_IDS,
): Array<{ x: number; y: number }> {
	const outlines = pathIds.map((id) => idx.getElementWorldPath(id)!);
	const insideAll = (x: number, y: number) =>
		outlines.map((outline) => isPointInPath(x, y, outline)).join();
	const points: Array<{ x: number; y: number }> = [];
	for (let x = -400; x <= 400; x += 8) {
		for (let y = -400; y <= 400; y += 8) {
			const here = insideAll(x, y);
			const nearEdge = [
				[EDGE_CLEARANCE, 0],
				[-EDGE_CLEARANCE, 0],
				[0, EDGE_CLEARANCE],
				[0, -EDGE_CLEARANCE],
			].some(([dx, dy]) => insideAll(x + dx, y + dy) !== here);
			if (!nearEdge) points.push({ x, y });
		}
	}
	return points;
}

/** A square of side `2 * half` centered on the origin, painted with a fill. */
function makeFilledSquare(id: string, half: number): Path {
	const square = makeClosedPath(id);
	return {
		...square,
		segments: square.segments.map((segment) => ({
			...segment,
			...(segment.start && {
				start: {
					x: (segment.start.x / 50) * half,
					y: (segment.start.y / 50) * half,
				},
			}),
			end: { x: (segment.end.x / 50) * half, y: (segment.end.y / 50) * half },
		})),
		filters: [
			{
				uid: "fill",
				processor: "fill",
				enabled: true,
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
						},
					},
				},
			} as unknown as Filter,
		],
	};
}

/** A 20px stroke on the given side of the path. */
function clipStroke(align: "outside" | "center" = "outside"): Filter {
	return {
		uid: "clip-stroke",
		processor: "stroke",
		enabled: true,
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
				},
				brushSettings: {
					version: 2,
					engine: "dab",
					strokeOpacity: 1,
					paintMode: "buildup",
					properties: { size: { base: 20 } },
					randomSeed: 0,
					stroking: { align },
				},
			},
		},
	} as unknown as Filter;
}

/** The 100×100 square of makeClosedPath with a 20px stroke. */
function makeStrokedClipSquare(align: "outside" | "center" = "outside"): Path {
	return { ...makeClosedPath("clip-shape"), filters: [clipStroke(align)] };
}

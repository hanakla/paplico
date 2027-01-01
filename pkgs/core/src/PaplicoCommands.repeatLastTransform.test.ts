import { describe, expect, it } from "vitest";
import { extractDocumentFromYDoc } from "./collaboration/extractDocumentFromYDoc";
import {
	YjsProvider,
	type YjsProviderCallbacks,
} from "./collaboration/YjsProvider";
import { createIdentityTransform } from "./document/factory";
import { SpatialIndex } from "./document/SpatialIndex";
import { PaplicoCommands } from "./PaplicoCommands";
import type { PaplicoSelection } from "./PaplicoSelection";
import { createRendererState } from "./renderer/rendererState";
import type { BoundingBox, Group, Layer, Path } from "./schema";
import { MIRRORED_PLACEMENTS } from "./testUtils/mirroredPlacements";
import { rectPath } from "./testUtils/svgFixtures";
import { applyTransformToPoint } from "./utils/geometry/space/coordinates";
import {
	frameCorners,
	type SelectionFrame,
	worldFrame,
} from "./utils/geometry/space/selectionFrame";

describe("PaplicoCommands.repeatLastTransform", () => {
	describe("guards and no-ops", () => {
		it("should return false before any transform has been committed", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 100, 100, []));
			f.select(["a"]);

			expect(f.commands.repeatLastTransform()).toBe(false);
		});

		it("should return false when nothing is selected or all targets are locked", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 100, 100, []));
			f.move(["a"], 40, 20);

			f.select([]);
			expect(f.commands.repeatLastTransform()).toBe(false);

			f.lock("a");
			f.select(["a"]);
			expect(f.commands.repeatLastTransform()).toBe(false);
		});

		it("should ignore zero-delta transforms without overwriting the previous transform", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 100, 100, []));
			f.select(["a"]);

			f.move(["a"], 50, -30);
			f.move(["a"], 0, 0);

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.x).toBeCloseTo(100);
			expect(f.element("a").transform.y).toBeCloseTo(-60);
		});

		it("should forget the recorded transform when clearLastTransform is called", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 100, 100, []));
			f.select(["a"]);
			f.move(["a"], 50, 0);

			f.commands.clearLastTransform();

			expect(f.commands.repeatLastTransform()).toBe(false);
		});
	});

	describe("move and move-duplicate (step and repeat)", () => {
		it("should step on from the last copy when a tool selects the originals again on every write", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 40, []));
			f.select(["a"]);
			f.move(["a"], 50, 0, { copy: true });
			f.reselectOnWrite(["a"]);

			f.commands.repeatLastTransform();
			const [firstCopy] = f.selectedIds();
			f.reselectOnWrite([firstCopy]);
			f.commands.repeatLastTransform();
			const [secondCopy] = f.selectedIds();

			expect(f.worldBounds(firstCopy).minX).toBeCloseTo(80);
			expect(f.worldBounds(secondCopy).minX).toBeCloseTo(130);
		});

		it("should repeat an in-place move on the same or a newly selected element", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 40, []));
			f.addPath(rectPath("b", { x: 200, y: 100 }, 40, 40, []));

			f.select(["a"]);
			f.move(["a"], 30, -15);
			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.x).toBeCloseTo(60);
			expect(f.element("a").transform.y).toBeCloseTo(-30);

			f.select(["b"]);
			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("b").transform.x).toBeCloseTo(30);
			expect(f.element("b").transform.y).toBeCloseTo(-15);
		});

		it("should step-and-repeat duplicates when the move was committed with copy, keeping one undo step per press", () => {
			const f = createFixture();
			f.addPath(rectPath("orig", { x: 50, y: 50 }, 40, 40, []));

			// Simulate Alt+drag move: duplicate in place + move copy by (+100, 0)
			f.commands.beginUndoGroup();
			const [copy1] = f.commands.duplicateElementsByIds(["orig"], {
				x: 0,
				y: 0,
			});
			f.move([copy1], 100, 0, { copy: true });
			f.commands.endUndoGroup();

			expect(f.selectedIds()).toEqual([copy1]);

			// Press Cmd+D twice rapidly
			expect(f.commands.repeatLastTransform()).toBe(true);
			const [copy2] = f.selectedIds();
			expect(f.commands.repeatLastTransform()).toBe(true);
			const [copy3] = f.selectedIds();

			expect(new Set(["orig", copy1, copy2, copy3]).size).toBe(4);
			expect(f.worldBounds("orig").minX).toBeCloseTo(30);
			expect(f.worldBounds(copy1).minX).toBeCloseTo(130);
			expect(f.worldBounds(copy2).minX).toBeCloseTo(230);
			expect(f.worldBounds(copy3).minX).toBeCloseTo(330);

			// Rapid Cmd+D presses must stay separate undo entries
			f.commands.undo();
			expect(f.hasElement(copy3)).toBe(false);
			expect(f.hasElement(copy2)).toBe(true);

			f.commands.undo();
			expect(f.hasElement(copy2)).toBe(false);
			expect(f.hasElement(copy1)).toBe(true);
		});

		it("should duplicate and move a group with independent cloned children on repeat", () => {
			const f = createFixture();
			f.addPath(rectPath("c1", { x: 20, y: 20 }, 20, 20, []));
			f.addPath(rectPath("c2", { x: 60, y: 20 }, 20, 20, []));
			const groupId = f.group(["c1", "c2"]);

			f.commands.beginUndoGroup();
			const [groupCopy1] = f.commands.duplicateElementsByIds([groupId], {
				x: 0,
				y: 0,
			});
			f.move([groupCopy1], 80, 0, { copy: true });
			f.commands.endUndoGroup();

			expect(f.commands.repeatLastTransform()).toBe(true);
			const [groupCopy2] = f.selectedIds();
			const group2 = f.element(groupCopy2) as Group;
			const group1 = f.element(groupCopy1) as Group;
			expect(group2.childIds).not.toEqual(group1.childIds);
			expect(f.worldBounds(groupCopy2).minX).toBeCloseTo(
				f.worldBounds(groupId).minX + 160,
			);
		});
	});

	describe("rotate", () => {
		it("should rotate another selected element around its own frame centre when recorded with a frame anchor", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 40, 40, []));
			f.addPath(rectPath("b", { x: 400, y: 200 }, 60, 20, []));

			f.select(["a"]);
			f.commands.rotateElements(["a"], 45, 50, 50, {
				anchor: { kind: "frame" },
			});

			f.select(["b"]);
			expect(f.commands.repeatLastTransform()).toBe(true);

			const b = f.element("b");
			expect(b.transform.rotation).toBeCloseTo(Math.PI / 4);
			const bCenter = applyTransformToPoint(400, 200, b.transform);
			expect(bCenter.x).toBeCloseTo(400);
			expect(bCenter.y).toBeCloseTo(200);
		});

		it("should place radial copies around an explicit world pivot when copy is true", () => {
			const f = createFixture();
			f.addPath(rectPath("petal", { x: 100, y: 0 }, 20, 20, []));

			f.commands.beginUndoGroup();
			const [p1] = f.commands.duplicateElementsByIds(["petal"], { x: 0, y: 0 });
			f.commands.rotateElements([p1], 90, 0, 0, { copy: true });
			f.commands.endUndoGroup();

			expect(f.commands.repeatLastTransform()).toBe(true);
			const [p2] = f.selectedIds();

			const center1 = applyTransformToPoint(100, 0, f.element(p1).transform);
			const center2 = applyTransformToPoint(100, 0, f.element(p2).transform);
			expect(center1.x).toBeCloseTo(0);
			expect(center1.y).toBeCloseTo(100);
			expect(center2.x).toBeCloseTo(-100);
			expect(center2.y).toBeCloseTo(0);
		});
	});

	describe("resize and flip", () => {
		it("should repeat an edge-pinned resize proportionally and transfer it to another element's own edge", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 100, 100, []));
			f.addPath(rectPath("b", { x: 320, y: 80 }, 40, 60, []));

			const frameA = f.frame("a");
			f.select(["a"]);
			f.commands.resizeElements(["a"], frameA, {
				...frameA.bounds,
				maxX: frameA.bounds.minX + frameA.bounds.width * 1.5,
				width: frameA.bounds.width * 1.5,
			});

			expect(f.commands.repeatLastTransform()).toBe(true);
			const boundsA = f.worldBounds("a");
			expect(boundsA.minX).toBeCloseTo(0);
			expect(boundsA.width).toBeCloseTo(225);

			f.select(["b"]);
			expect(f.commands.repeatLastTransform()).toBe(true);
			const boundsB = f.worldBounds("b");
			expect(boundsB.minX).toBeCloseTo(300);
			expect(boundsB.width).toBeCloseTo(60);
		});

		it("should repeat flipElements across the world axis even on a rotated element", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 80, 30, []),
				transform: { ...createIdentityTransform(), rotation: 0.4 },
			});
			const before = f.worldCorners("p");
			const boundsBefore = f.worldBounds("p");
			const midX = (boundsBefore.minX + boundsBefore.maxX) / 2;

			f.select(["p"]);
			f.commands.flipElements(["p"], { x: true, y: false });
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(2 * midX - before[i].x, 5);
				expect(corner.y).toBeCloseTo(before[i].y, 5);
			});

			expect(f.commands.repeatLastTransform()).toBe(true);
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(before[i].x, 5);
				expect(corner.y).toBeCloseTo(before[i].y, 5);
			});
		});

		it("should repeat resizeElementsFrame on a tilted element without its compensating move overwriting the resize", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 60, y: 40 }, 80, 40, []),
				transform: { ...createIdentityTransform(), rotation: 0.5 },
			});
			const anchorBefore = f.worldBounds("p");

			f.select(["p"]);
			f.commands.stopUndoCapture();
			f.commands.resizeElementsFrame(["p"], { width: 120 });
			f.commands.stopUndoCapture();

			expect(f.commands.repeatLastTransform()).toBe(true);
			const anchorAfter = f.worldBounds("p");
			expect(anchorAfter.minX).toBeCloseTo(anchorBefore.minX, 5);
			expect(anchorAfter.maxY).toBeCloseTo(anchorBefore.maxY, 5);
			expect(f.frame("p").bounds.width).toBeCloseTo(180, 4);
		});
	});

	describe.each(
		MIRRORED_PLACEMENTS.filter(({ ancestor }) => ancestor === null),
	)("resize of $placement", ({ own }) => {
		it("should grow by the same factor toward the same side again", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("a", { x: 10, y: 5 }, 40, 20, []),
				transform: own,
			});
			f.select(["a"]);
			const first = f.selectionFrame("a");
			const grown = {
				...first.bounds,
				maxX: first.bounds.maxX + first.bounds.width,
				width: first.bounds.width * 2,
			};
			f.commands.resizeElements(["a"], first, grown);
			const [nwBefore, neBefore] = frameCorners(f.selectionFrame("a"));

			expect(f.commands.repeatLastTransform()).toBe(true);

			const [nw, ne] = frameCorners(f.selectionFrame("a"));
			expect(nw.x).toBeCloseTo(nwBefore.x, 4);
			expect(nw.y).toBeCloseTo(nwBefore.y, 4);
			expect(ne.x - nw.x).toBeCloseTo(2 * (neBefore.x - nwBefore.x), 4);
			expect(ne.y - nw.y).toBeCloseTo(2 * (neBefore.y - nwBefore.y), 4);
		});
	});

	describe("skew and reflect", () => {
		it("should repeat a recorded per-element skew", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 80, 80, []));
			f.select(["a"]);

			const t = f.element("a").transform;
			f.commands.updateElementTransforms([
				{ elementId: "a", transform: { ...t, skewX: 0.25 } },
			]);
			f.commands.stopUndoCapture();

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.skewX).toBeCloseTo(0.5);
		});

		it("should lean an element in a flipped group further the way the skew tool leaned it", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 80, 80, []));
			f.addPath(rectPath("sibling", { x: 50, y: 50 }, 80, 80, []));
			const group = f.group(["a", "sibling"]);
			f.commands.updateElement("layer", group, {
				transform: { ...createIdentityTransform(), scaleX: -1 },
			});
			f.select(["a"]);

			// The tool records the lean on screen: the top moves to the right.
			const before = f.worldCorners("a");
			f.commands.recordSkewTransform(["a"], 0.25, 0, "each");
			expect(f.commands.repeatLastTransform()).toBe(true);

			const after = f.worldCorners("a");
			const top = before.findIndex(
				({ y }) => y === Math.max(...before.map((corner) => corner.y)),
			);
			expect(after[top].x - before[top].x).toBeCloseTo(40 * Math.tan(0.25));
		});

		it("should lean an upright element the way a skew field set in a flipped group leaned its element", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 80, 80, []));
			f.addPath(rectPath("b", { x: 300, y: 50 }, 80, 80, []));
			f.addPath(rectPath("sibling", { x: 50, y: 50 }, 80, 80, []));
			const group = f.group(["a", "sibling"]);
			f.commands.updateElement("layer", group, {
				transform: { ...createIdentityTransform(), scaleX: -1 },
			});
			f.commands.updateElementTransforms([
				{
					elementId: "a",
					transform: { ...f.element("a").transform, skewX: 0.25 },
				},
			]);

			f.select(["b"]);
			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("b").transform.skewX).toBeCloseTo(-0.25);
		});

		it("should repeat reflectElements around each selection's centre when recorded without an explicit origin", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 40, 20, []));
			f.addPath(rectPath("b", { x: 300, y: 120 }, 40, 20, []));

			f.select(["a"]);
			f.commands.reflectElements(["a"], { x: 50, y: 50 }, Math.PI / 2, {
				explicitOrigin: false,
			});

			f.select(["b"]);
			const bBefore = f.worldBounds("b");
			expect(f.commands.repeatLastTransform()).toBe(true);
			const bAfter = f.worldBounds("b");
			expect(bAfter.minX).toBeCloseTo(bBefore.minX);
			expect(bAfter.maxX).toBeCloseTo(bBefore.maxX);
		});
	});

	describe("coalescing continuous inspector edits", () => {
		it("should coalesce consecutive moveElementsWorldBoxTo ticks within one capture step into the net move", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 100, 100, []));
			f.select(["a"]);

			// Bounds minX starts at 0; scrub 0 -> 30 -> 75 -> 100 within one capture step
			f.commands.stopUndoCapture();
			f.commands.moveElementsWorldBoxTo(["a"], { minX: 30 });
			f.commands.moveElementsWorldBoxTo(["a"], { minX: 75 });
			f.commands.moveElementsWorldBoxTo(["a"], { minX: 100 });
			f.commands.stopUndoCapture();

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.worldBounds("a").minX).toBeCloseTo(200);
		});

		it("should not coalesce two discrete canvas moves", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 100, 100, []));
			f.select(["a"]);

			f.move(["a"], 100, 0);
			f.move(["a"], 0, 40);

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.x).toBeCloseTo(100);
			expect(f.element("a").transform.y).toBeCloseTo(80);
		});

		it("should restore the prior transform when an inspector scrub returns to its starting value", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 50, y: 50 }, 100, 100, []));
			f.select(["a"]);

			f.move(["a"], 0, 25);

			const startMinX = f.worldBounds("a").minX;
			f.commands.stopUndoCapture();
			f.commands.moveElementsWorldBoxTo(["a"], { minX: startMinX + 40 });
			f.commands.moveElementsWorldBoxTo(["a"], { minX: startMinX });
			f.commands.stopUndoCapture();

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.x).toBeCloseTo(0);
			expect(f.element("a").transform.y).toBeCloseTo(50);
		});
	});

	describe("transforms read on screen", () => {
		it("should lean a single turned element along the screen after a selection was skewed", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 80, 40, []));
			f.addPath(rectPath("b", { x: 200, y: 0 }, 80, 40, []));
			f.addPath(rectPath("turned", { x: 0, y: 0 }, 80, 40, []));
			f.commands.updateElement("layer", "turned", {
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			});
			f.commands.recordSkewTransform(["a", "b"], 0.25, 0, "selection");

			f.select(["turned"]);
			expect(f.commands.repeatLastTransform()).toBe(true);

			// It stands 40 wide and 80 tall, and only its width takes the lean.
			const bounds = f.worldBounds("turned");
			expect(bounds.width).toBeCloseTo(40 + 80 * Math.tan(0.25));
			expect(bounds.height).toBeCloseTo(80);
		});

		it("should repeat a move written as a transform", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 40, []));
			f.select(["a"]);

			const t = f.element("a").transform;
			f.commands.updateElementTransforms([
				{ elementId: "a", transform: { ...t, x: t.x + 50 } },
			]);

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("a").transform.x).toBeCloseTo(100);
		});

		it("should repeat a move written in a turned group in the direction it was seen", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 40, []));
			f.addPath(rectPath("sibling", { x: 0, y: 0 }, 40, 40, []));
			f.addPath(rectPath("b", { x: 200, y: 0 }, 40, 40, []));
			const group = f.group(["a", "sibling"]);
			f.commands.updateElement("layer", group, {
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			});

			const t = f.element("a").transform;
			f.commands.updateElementTransforms([
				{ elementId: "a", transform: { ...t, x: t.x + 50 } },
			]);
			f.select(["b"]);

			expect(f.commands.repeatLastTransform()).toBe(true);
			expect(f.element("b").transform.x).toBeCloseTo(0);
			expect(f.element("b").transform.y).toBeCloseTo(50);
		});
	});
});

function createFixture() {
	const store = createRendererState();
	let reselectedIds: string[] | null = null;
	const callbacks: YjsProviderCallbacks = {
		onDocumentUpdate: (doc) => {
			store.document = doc;
		},
		onObjectsChange: () => {
			sync();
			if (reselectedIds) store.selectedElementIds = reselectedIds;
		},
		onLayersUpdate: () => {},
		getCurrentLayerId: () => store.currentLayerId,
		setCurrentLayerId: (id) => {
			store.currentLayerId = id;
		},
	};
	const provider = new YjsProvider({ callbacks });
	const spatial = new SpatialIndex(store);
	const sync = (): void => {
		store.document = extractDocumentFromYDoc(provider.ydoc);
		spatial.rebuildAllIndices();
		spatial.rebuildParentGroupMap();
	};
	const commands = new PaplicoCommands({
		store,
		yjsProvider: provider,
		spatial,
		selection: {
			selectMultiple: (ids) => {
				store.selectedElementIds = ids;
			},
			updateSelectionBounds: () => {},
		} as PaplicoSelection,
		isReadonly: () => false,
	});
	const layer: Layer = {
		type: "layer",
		id: "layer",
		name: "layer",
		visible: true,
		locked: false,
		opacity: 1,
		elementIds: [],
	};
	provider.addLayer(layer);
	store.currentLayerId = "layer";
	sync();

	return {
		commands,
		addPath(path: Path): void {
			provider.addElement("layer", path);
			sync();
		},
		group(ids: string[]): string {
			const groupId = provider.groupElements("layer", ids);
			if (!groupId) throw new Error("group should be created");
			sync();
			return groupId;
		},
		move(
			ids: string[],
			dx: number,
			dy: number,
			options?: { copy?: boolean },
		): void {
			commands.moveElements(
				ids.map((elementId) => ({ layerId: "layer", elementId })),
				dx,
				dy,
				options,
			);
			sync();
		},
		selectionFrame(id: string): SelectionFrame {
			const frame = spatial.getSelectionFrame([id]);
			if (!frame) throw new Error(`no frame for ${id}`);
			return frame;
		},
		select(ids: string[]): void {
			store.selectedElementIds = ids;
		},
		/** Act as a tool that puts its own selection back when it is refreshed. */
		reselectOnWrite(ids: string[]): void {
			reselectedIds = ids;
		},
		selectedIds(): string[] {
			return [...store.selectedElementIds];
		},
		lock(id: string): void {
			provider.updateElement("layer", id, { locked: true });
			sync();
		},
		hasElement(id: string): boolean {
			return id in store.document.objects;
		},
		element(id: string) {
			const element = store.document.objects[id];
			if (!element) throw new Error(`no element ${id}`);
			return element;
		},
		frame(id: string) {
			const frame =
				spatial.getElementFrame(id) ?? worldFrame(this.worldBounds(id));
			return frame;
		},
		worldBounds(id: string): BoundingBox {
			const bounds = spatial.getWorldGeometryBounds(id);
			if (!bounds) throw new Error(`no bounds for ${id}`);
			return bounds;
		},
		worldCorners(id: string): Array<{ x: number; y: number }> {
			const path = this.element(id);
			if (path.type !== "path") throw new Error(`${id} is not a path`);
			const matrix = spatial.getElementWorldMatrix(id);
			if (!matrix) throw new Error(`no matrix for ${id}`);
			return path.segments.map((segment) =>
				applyTransformToPoint(segment.end.x, segment.end.y, matrix),
			);
		},
	};
}

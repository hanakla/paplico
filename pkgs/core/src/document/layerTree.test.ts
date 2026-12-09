import { describe, expect, it } from "vitest";
import type { LayerNode, LayerTreeNode } from "../schema";
import { createDefaultLayer, createDefaultLayerFolder } from "./factory";
import {
	collectEditableLayers,
	collectLayerDescendantIds,
	collectLayersInDrawOrder,
	collectShownLayers,
	isLayerNodeLocked,
	moveLayerTreeNode,
	placementBesideLayerNode,
	resolveLayerTree,
} from "./layerTree";

describe("resolveLayerTree", () => {
	it("should keep a tree that places every entry once", () => {
		const tree = [{ id: "a" }, { id: "f", children: [{ id: "b" }] }];

		expect(
			resolveLayerTree(byId([layer("a"), layer("b"), folder("f")]), tree),
		).toEqual(tree);
	});

	it("should drop an id that names no entry", () => {
		expect(
			resolveLayerTree(byId([layer("a")]), [{ id: "gone" }, { id: "a" }]),
		).toEqual([{ id: "a" }]);
	});

	it("should keep the first place of an id listed twice", () => {
		const resolved = resolveLayerTree(byId([layer("a"), folder("f")]), [
			{ id: "f", children: [{ id: "a" }] },
			{ id: "a" },
		]);

		expect(resolved).toEqual([{ id: "f", children: [{ id: "a" }] }]);
	});

	it("should put an entry the tree does not reach on top of the top level", () => {
		const resolved = resolveLayerTree(
			byId([layer("lost"), layer("a"), folder("empty")]),
			[{ id: "a" }],
		);

		expect(resolved).toEqual([
			{ id: "a" },
			{ id: "lost" },
			{ id: "empty", children: [] },
		]);
	});

	it("should not read children under a layer as its children", () => {
		const resolved = resolveLayerTree(byId([layer("a"), layer("b")]), [
			{ id: "a", children: [{ id: "b" }] },
		]);

		expect(resolved).toEqual([{ id: "a" }, { id: "b" }]);
	});

	it("should give a folder listed without children an empty list", () => {
		expect(resolveLayerTree(byId([folder("f")]), [{ id: "f" }])).toEqual([
			{ id: "f", children: [] },
		]);
	});
});

describe("moveLayerTreeNode", () => {
	const tree: LayerTreeNode[] = [
		{ id: "a" },
		{ id: "f", children: [{ id: "b" }] },
	];

	it("should move a folder together with everything inside it", () => {
		expect(
			moveLayerTreeNode(tree, "f", { parentId: undefined, index: 0 }),
		).toEqual([{ id: "f", children: [{ id: "b" }] }, { id: "a" }]);
	});

	it("should put a layer into a folder at the given place", () => {
		expect(moveLayerTreeNode(tree, "a", { parentId: "f", index: 1 })).toEqual([
			{ id: "f", children: [{ id: "b" }, { id: "a" }] },
		]);
	});

	it("should take a layer out of a folder", () => {
		expect(
			moveLayerTreeNode(tree, "b", { parentId: undefined, index: 2 }),
		).toEqual([{ id: "a" }, { id: "f", children: [] }, { id: "b" }]);
	});

	it("should refuse to move a folder into itself or its own contents", () => {
		const nested = [{ id: "f", children: [{ id: "g", children: [] }] }];

		expect(
			moveLayerTreeNode(nested, "f", { parentId: "f", index: 0 }),
		).toBeNull();
		expect(
			moveLayerTreeNode(nested, "f", { parentId: "g", index: 0 }),
		).toBeNull();
	});

	it("should refuse a move into a layer", () => {
		expect(
			moveLayerTreeNode(tree, "b", { parentId: "a", index: 0 }),
		).toBeNull();
	});

	it("should refuse to move an entry the tree does not hold", () => {
		expect(
			moveLayerTreeNode(tree, "gone", { parentId: undefined, index: 0 }),
		).toBeNull();
	});
});

describe("placementBesideLayerNode", () => {
	const tree = [{ id: "a" }, { id: "f", children: [{ id: "b" }, { id: "c" }] }];

	it("should place an entry above a target in the target's folder", () => {
		expect(placementBesideLayerNode(tree, "a", "b", "above")).toEqual({
			parentId: "f",
			index: 1,
		});
	});

	it("should place an entry below a target at the top level", () => {
		expect(placementBesideLayerNode(tree, "c", "a", "below")).toEqual({
			parentId: undefined,
			index: 0,
		});
	});

	it("should not count the moved entry among the target's siblings", () => {
		expect(placementBesideLayerNode(tree, "b", "c", "above")).toEqual({
			parentId: "f",
			index: 1,
		});
	});
});

describe("collectLayerDescendantIds", () => {
	it("should collect what a folder holds at any depth", () => {
		const tree = [
			{
				id: "f",
				children: [{ id: "a" }, { id: "g", children: [{ id: "b" }] }],
			},
			{ id: "c" },
		];

		expect([...collectLayerDescendantIds(tree, "f")].sort()).toEqual([
			"a",
			"b",
			"g",
		]);
	});
});

describe("layer walks", () => {
	const layerNodes = [
		layer("top"),
		layer("inner"),
		layer("deep"),
		folder("f"),
		folder("g"),
	];
	const layerTree = [
		{
			id: "f",
			children: [{ id: "inner" }, { id: "g", children: [{ id: "deep" }] }],
		},
		{ id: "top" },
	];

	it("should list the layers in the order the tree draws them", () => {
		expect(
			ids(
				collectLayersInDrawOrder({ layerNodes: byId(layerNodes), layerTree }),
			),
		).toEqual(["inner", "deep", "top"]);
	});

	it("should leave out the layers inside a hidden folder", () => {
		const hidden = layerNodes.map((node) =>
			node.id === "f" ? { ...node, visible: false } : node,
		);

		expect(
			ids(collectShownLayers({ layerNodes: byId(hidden), layerTree })),
		).toEqual(["top"]);
	});

	it("should leave out a hidden layer", () => {
		const hidden = layerNodes.map((node) =>
			node.id === "inner" ? { ...node, visible: false } : node,
		);

		expect(
			ids(collectShownLayers({ layerNodes: byId(hidden), layerTree })),
		).toEqual(["deep", "top"]);
	});

	it("should leave the layers inside a locked folder out of the editable ones", () => {
		const locked = layerNodes.map((node) =>
			node.id === "g" ? { ...node, locked: true } : node,
		);

		expect(
			ids(collectEditableLayers({ layerNodes: byId(locked), layerTree })),
		).toEqual(["inner", "top"]);
	});

	it("should read a layer as locked when a folder around it is locked", () => {
		const locked = layerNodes.map((node) =>
			node.id === "f" ? { ...node, locked: true } : node,
		);
		const list = { layerNodes: byId(locked), layerTree };

		expect(isLayerNodeLocked(list, "deep")).toBe(true);
		expect(isLayerNodeLocked(list, "top")).toBe(false);
		expect(isLayerNodeLocked(list, "gone")).toBe(false);
	});
});

function layer(id: string): LayerNode {
	return createDefaultLayer(id, id);
}

function folder(id: string): LayerNode {
	return createDefaultLayerFolder(id, id);
}

function ids(layers: readonly LayerNode[]): string[] {
	return layers.map((node) => node.id);
}

function byId(nodes: LayerNode[]): Record<string, LayerNode> {
	return Object.fromEntries(nodes.map((node) => [node.id, node]));
}

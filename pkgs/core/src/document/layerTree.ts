import {
	isLayer,
	isLayerFolder,
	type Layer,
	type LayerNode,
	type LayerTreeNode,
} from "../schema";

/** A layer tree as the walks read it, so a readonly snapshot of one passes too. */
export type LayerTreeView = readonly LayerTreeNodeView[];

export interface LayerTreeNodeView {
	readonly id: string;
	readonly children?: LayerTreeView;
}

/** The layers and folders by id, so a readonly snapshot of them passes too. */
export type LayerNodesView = Readonly<Record<string, LayerNode>>;

/** The two document fields that together tell where every layer sits. */
export interface LayerListView {
	readonly layerNodes: LayerNodesView;
	readonly layerTree: LayerTreeView;
}

/** Where a layer or folder goes: the folder it sits in and its place among that folder's entries, bottom first. */
export interface LayerNodePlacement {
	parentId: string | undefined;
	index: number;
}

/**
 * The tree that places every entry of `layerNodes` exactly once.
 *
 * Concurrent edits and files from elsewhere can hand over a tree that
 * disagrees with the entries, and every walk below trusts the tree, so each
 * path into the document goes through here:
 * - an id that names no entry is dropped,
 * - an id listed twice keeps its first place, bottom first,
 * - children under a layer are not children,
 * - an entry the tree does not reach goes to the top of the top level.
 */
export function resolveLayerTree(
	layerNodes: LayerNodesView,
	tree: LayerTreeView,
): LayerTreeNode[] {
	const placed = new Set<string>();
	const resolve = (nodes: LayerTreeView): LayerTreeNode[] => {
		const resolved: LayerTreeNode[] = [];
		for (const node of nodes) {
			const entry = layerNodes[node.id];
			if (!entry || placed.has(node.id)) continue;
			placed.add(node.id);
			resolved.push(
				isLayerFolder(entry)
					? { id: node.id, children: resolve(node.children ?? []) }
					: { id: node.id },
			);
		}
		return resolved;
	};

	const resolved = resolve(tree);
	for (const entry of Object.values(layerNodes)) {
		if (placed.has(entry.id)) continue;
		placed.add(entry.id);
		resolved.push(
			isLayerFolder(entry) ? { id: entry.id, children: [] } : { id: entry.id },
		);
	}
	return resolved;
}

/**
 * The tree after moving the entry `nodeId`, with everything inside it, to
 * `placement`. Returns null when the move would put a folder inside itself,
 * or names an entry or a folder the tree does not hold.
 */
export function moveLayerTreeNode(
	tree: LayerTreeView,
	nodeId: string,
	placement: LayerNodePlacement,
): LayerTreeNode[] | null {
	const moved = findLayerTreeNode(tree, nodeId);
	if (!moved) return null;
	if (
		placement.parentId !== undefined &&
		(placement.parentId === nodeId ||
			collectLayerDescendantIds(tree, nodeId).has(placement.parentId))
	) {
		return null;
	}

	let inserted = false;
	const insert = (siblings: LayerTreeNode[]): LayerTreeNode[] => {
		inserted = true;
		return siblings.toSpliced(
			Math.min(Math.max(placement.index, 0), siblings.length),
			0,
			cloneLayerTreeNode(moved),
		);
	};
	const rebuild = (
		nodes: LayerTreeView,
		parentId: string | undefined,
	): LayerTreeNode[] => {
		const siblings = nodes
			.filter((node) => node.id !== nodeId)
			.map((node) =>
				node.children
					? { id: node.id, children: rebuild(node.children, node.id) }
					: { id: node.id },
			);
		return parentId === placement.parentId ? insert(siblings) : siblings;
	};

	const next = rebuild(tree, undefined);
	return inserted ? next : null;
}

/**
 * Where `nodeId` goes to sit directly above or below `targetId`, in the same
 * folder as the target.
 */
export function placementBesideLayerNode(
	tree: LayerTreeView,
	nodeId: string,
	targetId: string,
	side: "above" | "below",
): LayerNodePlacement {
	const parentId = findLayerParentId(tree, targetId);
	const siblings = listLayerTreeChildren(tree, parentId).filter(
		(node) => node.id !== nodeId,
	);
	const targetIndex = siblings.findIndex((node) => node.id === targetId);
	return { parentId, index: side === "above" ? targetIndex + 1 : targetIndex };
}

/** The tree entry of the layer or folder `nodeId`, with everything inside it. */
export function findLayerTreeNode(
	tree: LayerTreeView,
	nodeId: string,
): LayerTreeNodeView | undefined {
	return findLayerTreePath(tree, nodeId)?.at(-1);
}

/** The entries directly inside the folder `parentId`, or the top level's for undefined, bottom first. */
export function listLayerTreeChildren(
	tree: LayerTreeView,
	parentId: string | undefined,
): LayerTreeView {
	if (parentId === undefined) return tree;
	return findLayerTreeNode(tree, parentId)?.children ?? [];
}

/** The folder the entry `nodeId` sits in. Undefined at the top level and for an unknown id. */
export function findLayerParentId(
	tree: LayerTreeView,
	nodeId: string,
): string | undefined {
	return findLayerTreePath(tree, nodeId)?.at(-2)?.id;
}

/** The ids of every layer and folder inside the folder `folderId`, at any depth. */
export function collectLayerDescendantIds(
	tree: LayerTreeView,
	folderId: string,
): Set<string> {
	const ids = new Set<string>();
	const visit = (nodes: LayerTreeView): void => {
		for (const node of nodes) {
			ids.add(node.id);
			visit(node.children ?? []);
		}
	};
	visit(findLayerTreeNode(tree, folderId)?.children ?? []);
	return ids;
}

/** The drawable layer with id `layerId`. A folder with that id reads as none. */
export function findLayer(
	layerNodes: LayerNodesView,
	layerId: string | null | undefined,
): Layer | undefined {
	const node = layerId == null ? undefined : layerNodes[layerId];
	return node && isLayer(node) ? node : undefined;
}

/** Every drawable layer, in no particular order. */
export function listLayers(layerNodes: LayerNodesView): Layer[] {
	return Object.values(layerNodes).filter(isLayer);
}

/** Every drawable layer in the order it is drawn, bottom first. */
export function collectLayersInDrawOrder(list: LayerListView): Layer[] {
	return walkLayers(list, () => true);
}

/** The drawable layers, in draw order, that are visible together with every folder they sit in. */
export function collectShownLayers(list: LayerListView): Layer[] {
	return walkLayers(list, (node) => node.visible);
}

/** The drawable layers, in draw order, that are visible and unlocked together with every folder they sit in. */
export function collectEditableLayers(list: LayerListView): Layer[] {
	return walkLayers(list, (node) => node.visible && !node.locked);
}

/** Whether the entry `nodeId`, or a folder it sits in, is locked. An unknown id reads unlocked. */
export function isLayerNodeLocked(
	list: LayerListView,
	nodeId: string,
): boolean {
	return (
		findLayerTreePath(list.layerTree, nodeId)?.some(
			(node) => list.layerNodes[node.id]?.locked,
		) ?? false
	);
}

/**
 * The drawable layers in draw order, leaving out a layer or a whole folder
 * that `enters` turns down.
 */
function walkLayers(
	list: LayerListView,
	enters: (node: LayerNode) => boolean,
): Layer[] {
	const layers: Layer[] = [];
	const visit = (nodes: LayerTreeView): void => {
		for (const node of nodes) {
			const entry = list.layerNodes[node.id];
			if (!entry || !enters(entry)) continue;
			if (isLayer(entry)) layers.push(entry);
			else visit(node.children ?? []);
		}
	};
	visit(list.layerTree);
	return layers;
}

/** The entries from the top level down to `nodeId`, the entry itself last. */
function findLayerTreePath(
	tree: LayerTreeView,
	nodeId: string,
): LayerTreeNodeView[] | undefined {
	for (const node of tree) {
		if (node.id === nodeId) return [node];
		const path = findLayerTreePath(node.children ?? [], nodeId);
		if (path) return [node, ...path];
	}
	return undefined;
}

function cloneLayerTreeNode(node: LayerTreeNodeView): LayerTreeNode {
	return node.children
		? { id: node.id, children: node.children.map(cloneLayerTreeNode) }
		: { id: node.id };
}

import {
	createDefaultDocument,
	createIdentityTransform,
} from "../document/factory";
import {
	type AnyArtObject,
	type Artboard,
	type CompoundPath,
	type Document,
	type ElementTransform,
	type Group,
	isLayer,
	type Layer,
	type LayerNode,
	type Path,
	type TextElement,
} from "../schema";

/** Build a Document whose objects/layers are the given mock elements. */
export function mockDocument(
	objects: AnyArtObject[],
	layers: Layer[],
): Document {
	const doc = createDefaultDocument("doc");
	doc.objects = Object.fromEntries(objects.map((o) => [o.id, o]));
	return { ...doc, ...flatLayerList(layers) };
}

/** The document fields for layers and folders that all sit at the top level, drawn in the order given. */
export function flatLayerList<T extends { id: string }>(
	layerNodes: T[],
): { layerNodes: Record<string, T>; layerTree: { id: string }[] } {
	return {
		layerNodes: Object.fromEntries(layerNodes.map((node) => [node.id, node])),
		layerTree: layerNodes.map(({ id }) => ({ id })),
	};
}

/** Put `layer` on top of the document's top level. */
export function addLayerOnTop(
	document: Pick<Document, "layerNodes" | "layerTree">,
	layer: LayerNode,
): void {
	document.layerNodes = { ...document.layerNodes, [layer.id]: layer };
	document.layerTree = [...document.layerTree, { id: layer.id }];
}

/** Take the top-level layer or folder `id` out of the document. */
export function removeTopLevelLayerNode(
	document: Pick<Document, "layerNodes" | "layerTree">,
	id: string,
): void {
	document.layerNodes = Object.fromEntries(
		Object.entries(document.layerNodes).filter(([nodeId]) => nodeId !== id),
	);
	document.layerTree = document.layerTree.filter((node) => node.id !== id);
}

/** The top-level layers and folders of the document, bottom first. */
export function listTopLevelLayerNodes(
	document: Pick<Document, "layerNodes" | "layerTree">,
): LayerNode[] {
	return document.layerTree.map(({ id }) => document.layerNodes[id]);
}

/** The layer or folder at `index` of the document's top level, bottom first. */
export function layerNodeAt(
	document: Pick<Document, "layerNodes" | "layerTree">,
	index: number,
): LayerNode {
	return document.layerNodes[document.layerTree.at(index)?.id ?? ""];
}

/** The entry as a drawable layer; fails the test when it is a folder or missing. */
export function expectLayer<T extends Pick<LayerNode, "type">>(
	node: T | undefined,
): T & { type: "layer" } {
	if (!node || !isLayer(node)) {
		throw new Error(`Expected a layer, got ${node?.type ?? "nothing"}`);
	}
	return node;
}

export function mockLayer(
	id: string,
	elementIds: string[],
	overrides: Partial<Layer> = {},
): Layer {
	return {
		type: "layer",
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		elementIds,
		...overrides,
	};
}

export function mockPath(id: string): Path {
	return {
		id,
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

export function mockGroup(
	id: string,
	childIds: string[],
	transform: Partial<ElementTransform> = {},
): Group {
	return {
		id,
		type: "group",
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform: { ...createIdentityTransform(), ...transform },
	};
}

export function mockCompoundPath(
	id: string,
	sourceIds: string[],
): CompoundPath {
	return {
		id,
		type: "compound-path",
		sources: sourceIds.map((sid) => ({ id: sid, op: "union" })),
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

export function mockTextElement(id: string): TextElement {
	return {
		id,
		type: "text",
		x: 0,
		y: 0,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		content: { paragraphs: [] },
		defaultStyle: {
			fontFamily: "Inter",
			fontSource: { loaderId: "google", fontId: "Inter" },
			fontSize: 16,
			fontWeight: 400,
			fill: null,
			underline: false,
			strikethrough: false,
			letterSpacing: 0,
			baselineShift: 0,
		},
		layout: {
			writingMode: "horizontal-tb",
			boxWidth: "auto",
			boxHeight: "auto",
			overflow: "visible",
			wordWrap: false,
		},
	};
}

/**
 * Create a new artboard with the given parameters.
 * @param x - Center X position in world coordinates
 * @param y - Center Y position in world coordinates
 * @param width - Width in world units
 * @param height - Height in world units
 */
export function createArtboard(
	id: string,
	name: string,
	x: number,
	y: number,
	width: number,
	height: number,
): Artboard {
	return { id, name, x, y, width, height };
}

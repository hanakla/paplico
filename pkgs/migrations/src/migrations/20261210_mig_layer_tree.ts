import type { BlendMode, Document, Layer } from "@paplico/core/schema";
import { createNullProtoRecord } from "@paplico/core/utils";
import type { Migration } from "../migrations";

/** A layer as documents stored it in their list of layers. */
type LegacyLayer = {
	id: string;
	name: string;
	visible: boolean;
	locked: boolean;
	opacity: number;
	blendMode?: BlendMode;
	elementIds: string[];
};

/**
 * Key the layers by id as `layerNodes`, and write the order of the stored
 * list, which was the draw order, as `layerTree`. Every layer gets
 * `type: "layer"`, which tells it apart from a folder.
 */
export const migLayerTree: Migration = {
	version: 20261210,
	migrate(doc: Document): void {
		if (!Array.isArray(doc.layerNodes)) return;
		const layers: LegacyLayer[] = doc.layerNodes;

		doc.layerTree = layers.map(({ id }) => ({ id }));
		doc.layerNodes = createNullProtoRecord(
			layers.map((layer): [string, Layer] => [
				layer.id,
				{ ...layer, type: "layer" },
			]),
		);
	},
};

import {
	type DocumentWithLegacyScenes3D,
	LEGACY_SCENE3D_TYPES,
	type LegacyScene3DDef,
	type LegacyScene3DElement,
} from "@paplico/core/io";
import type {
	AnyArtObject,
	CustomElement,
	CustomElementSharedData,
} from "@paplico/core/schema";
import { createNullProtoRecord } from "@paplico/core/utils";
import type { Migration } from "../migrations";

/** `customType` of the 3D scenes that `@paplico/ext-scene3d` draws. */
const SCENE3D_CUSTOM_TYPE = "paplico/scene3d";

/**
 * Turns 3D scene elements into custom elements, and the scenes they share into
 * `Document.customElementSharedData`. An element that exports left out stays out of them.
 */
export const migScene3DCustomElement: Migration = {
	version: 20261230,
	migrate(doc: DocumentWithLegacyScenes3D): void {
		for (const [id, element] of Object.entries(doc.objects)) {
			if (isLegacyScene3D(element)) {
				doc.objects[id] = toCustomElement(element);
			}
		}

		if (!doc.scenes3d) return;
		doc.customElementSharedData = createNullProtoRecord({
			...doc.customElementSharedData,
			...Object.fromEntries(
				Object.values(doc.scenes3d).map((scene) => [
					scene.id,
					toCustomElementSharedData(scene),
				]),
			),
		});
		delete doc.scenes3d;
	},
};

// Helpers

function isLegacyScene3D(
	element: AnyArtObject | LegacyScene3DElement,
): element is LegacyScene3DElement {
	return LEGACY_SCENE3D_TYPES.some((type) => type === element.type);
}

function toCustomElement({
	sceneId,
	camera,
	displayMode,
	lineart,
	lightDir,
	includeInExport,
	...element
}: LegacyScene3DElement): CustomElement {
	return {
		...element,
		type: "custom",
		customType: SCENE3D_CUSTOM_TYPE,
		sharedDataId: sceneId,
		data: {
			camera,
			displayMode,
			...(lineart !== undefined && { lineart }),
			...(lightDir !== undefined && { lightDir }),
		},
		...(includeInExport !== true && { excludeFromExport: true }),
	};
}

function toCustomElementSharedData({
	id,
	name,
	nodes,
}: LegacyScene3DDef): CustomElementSharedData {
	const resourceUids = new Set<string>();
	const currentNodes = nodes.map(({ fileUid, ...node }) => {
		const resourceUid = node.resourceUid ?? fileUid;
		if (resourceUid === undefined) return node;
		resourceUids.add(resourceUid);
		return { ...node, resourceUid };
	});
	return {
		id,
		customType: SCENE3D_CUSTOM_TYPE,
		...(name !== undefined && { name }),
		data: { nodes: currentNodes },
		resourceUids: [...resourceUids],
	};
}

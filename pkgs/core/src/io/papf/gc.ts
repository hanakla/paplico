/**
 * GC for papf documents.
 *
 * Removes:
 *  - Orphaned ArtObjects: entries in `doc.objects` unreachable from
 *    `layer.elementIds` roots and `doc.defs[].rootElementIds` roots, walked
 *    through container/reference edges (Group.childIds/clipPathId,
 *    BlendObject.objectIds/spineSourceId, CompoundPath.sources[].id,
 *    RepeatObject.sourceIds,
 *    TextElement.axisBinding.pathObjectId/clipPathId/flow.nextTextElementId).
 *  - Orphaned resources: `doc.resources` entries whose `uid` is not
 *    referenced by any `resourceUid` field reachable from the surviving
 *    objects, `doc.brushPresets`, `doc.appearancePresets`, `doc.colorProfile`,
 *    or listed in the `resourceUids` of a custom element or of `doc.customElementSharedData`.
 *
 * Never reads or writes `doc.timelapse` — timelapse entries are raw Yjs CRDT
 * updates that don't reference `doc.objects`, so they pass through untouched.
 */
import { listLayers } from "../../document/layerTree";
import {
	type AnyArtObject,
	BUILTIN_TEXTURE_RESOURCE_UIDS,
	type Document,
	type DocumentResource,
	getContainerChildIds,
} from "../../schema";
import { createNullProtoRecord, neverReached } from "../../utils/lang";

interface GcResult {
	document: Document;
	deletedObjectIds: string[];
	deletedResourceUids: string[];
}

export function gcDocument(doc: Document): GcResult {
	// 1. Sweep unreachable ArtObjects.
	const reachableIds = collectReachableObjectIds(doc);
	const survivingObjects = createNullProtoRecord<AnyArtObject>();
	const deletedObjectIds: string[] = [];

	for (const [id, obj] of Object.entries(doc.objects)) {
		if (reachableIds.has(id)) {
			survivingObjects[id] = obj;
		} else {
			deletedObjectIds.push(id);
		}
	}

	// 2. Sweep unreferenced resources.
	const usedResourceUids = collectUsedResourceUids(doc, survivingObjects);
	const survivingResources = createNullProtoRecord<DocumentResource>();
	const deletedResourceUids: string[] = [];
	for (const [uid, resource] of Object.entries(doc.resources)) {
		if (usedResourceUids.has(uid)) {
			survivingResources[uid] = resource;
		} else {
			deletedResourceUids.push(uid);
		}
	}

	return {
		document: {
			...doc,
			objects: survivingObjects,
			resources: survivingResources,
		},
		deletedObjectIds,
		deletedResourceUids,
	};
}

/**
 * What nothing in the document shows: the shared data that no custom element
 * points to, and the resources that only such data or nothing uses. The
 * built-in textures every document holds are left out. A save keeps the shared
 * data and its files, so that an element can still be pointed to them.
 */
export function findUnusedContent(doc: Document): {
	resourceUids: string[];
	sharedDataIds: string[];
} {
	const usedIds = new Set<string>();
	for (const id of collectReachableObjectIds(doc)) {
		const element = doc.objects[id];
		if (element?.type === "custom" && element.sharedDataId !== undefined) {
			usedIds.add(element.sharedDataId);
		}
	}
	const shared = Object.entries(doc.customElementSharedData ?? {});
	return {
		resourceUids: gcDocument({
			...doc,
			customElementSharedData: createNullProtoRecord(
				shared.filter(([id]) => usedIds.has(id)),
			),
		}).deletedResourceUids.filter(
			(uid) => !BUILTIN_TEXTURE_RESOURCE_UIDS.includes(uid),
		),
		sharedDataIds: shared.map(([id]) => id).filter((id) => !usedIds.has(id)),
	};
}

/**
 * BFS over container/reference edges starting from layer.elementIds and
 * doc.defs[].rootElementIds roots.
 */
function collectReachableObjectIds(doc: Document): Set<string> {
	const roots: string[] = [
		...listLayers(doc.layerNodes).flatMap((l) => l.elementIds),
		...Object.values(doc.defs ?? {}).flatMap((d) => d.rootElementIds),
	];

	const reachable = new Set<string>();
	const stack = [...roots];

	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (reachable.has(id)) continue;
		reachable.add(id);

		const obj = doc.objects[id];
		if (!obj) continue;
		for (const edgeId of getObjectEdges(obj)) stack.push(edgeId);
	}

	return reachable;
}

/**
 * Returns the IDs an ArtObject references (children + single-target refs).
 * Reuses `getContainerChildIds` for the container-child portion (covers
 * Group.childIds, BlendObject.objectIds+spineSourceId, CompoundPath.sources)
 * and adds the single-target reference fields it doesn't cover.
 */
function getObjectEdges(obj: AnyArtObject): string[] {
	// Mask content belongs to no layer, so this edge is the only thing keeping
	// it reachable.
	const edges = [
		...(getContainerChildIds(obj) ?? []),
		...(obj.mask?.elementIds ?? []),
	];

	switch (obj.type) {
		case "group":
			if (obj.clipPathId) edges.push(obj.clipPathId);
			break;
		case "text":
			if (obj.axisBinding) edges.push(obj.axisBinding.pathObjectId);
			if (obj.clipPathId) edges.push(obj.clipPathId);
			if (obj.flow?.nextTextElementId) edges.push(obj.flow.nextTextElementId);
			break;
		case "blend":
		case "compound-path":
		case "repeat":
		case "mesh":
			// Their members come from getContainerChildIds above.
			break;
		case "path":
		case "image":
		case "custom":
			// No references of their own beyond the mask handled above.
			break;
		default:
			neverReached(obj, "unhandled element type in GC reachability walk");
	}

	return edges;
}

/**
 * Recursively collects every string value stored under a `resourceUid` key and
 * the `resourceUids` of custom elements and of the data they share, scanning the
 * surviving objects plus brushPresets/appearancePresets/colorProfile/customElementSharedData.
 * Binary payloads (typed arrays / ArrayBuffers) are not descended into.
 */
function collectUsedResourceUids(
	doc: Document,
	survivingObjects: Record<string, AnyArtObject>,
): Set<string> {
	const used = new Set<string>();
	const objects = Object.values(survivingObjects);
	for (const element of objects) {
		if (element.type !== "custom") continue;
		for (const uid of element.resourceUids ?? []) used.add(uid);
	}
	for (const { resourceUids } of Object.values(
		doc.customElementSharedData ?? {},
	)) {
		for (const uid of resourceUids ?? []) used.add(uid);
	}
	for (const source of [
		// The engine does not read what a definition keeps in `data`.
		objects.map((element) =>
			element.type === "custom" ? { ...element, data: null } : element,
		),
		doc.brushPresets,
		doc.appearancePresets,
		doc.colorProfile,
	]) {
		collectResourceUids(source, used);
	}
	return used;
}

function collectResourceUids(value: unknown, used: Set<string>): void {
	if (value == null) return;
	if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;

	if (Array.isArray(value)) {
		for (const item of value) collectResourceUids(item, used);
		return;
	}

	if (typeof value === "object") {
		for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
			if (key === "resourceUid" && typeof v === "string") {
				used.add(v);
				continue;
			}
			collectResourceUids(v, used);
		}
	}
}

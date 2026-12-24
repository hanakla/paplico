/**
 * Standalone TextDocumentResolver built from a plain Document snapshot, with
 * no live SpatialIndex. Only Paplico wires a resolver onto RenderOrchestrator
 * (see wireTextDocumentResolver); a bare RenderOrchestrator export/VRT call
 * that receives just a Document has none. Without a resolver, TextRenderer
 * treats every flow-chain member and axis-bound text as a standalone element
 * and lays out its own leftover content field literally and unconstrained,
 * instead of resolving the chain/binding — this fills that gap for
 * standalone renders.
 */

import { TextDependencyIndex } from "../document/TextDependencyIndex";
import {
	type AnyArtObject,
	type Document,
	type ElementTransform,
	getContainerChildIds,
	isContainer,
	isIdentityTransform,
	isPath,
	isText,
} from "../schema";
import {
	composeAncestorMatrix,
	composeTransforms,
} from "../utils/geometry/space/coordinates";
import { toWorldPath } from "../utils/geometry/space/worldSegments";
import type { TextDocumentResolver } from "./TextRenderer";

export function buildDocumentTextResolver(
	document: Document,
): TextDocumentResolver {
	const objects: Record<string, AnyArtObject> = document.objects;
	const elementsMap = new Map(Object.entries(objects));

	const parentOf = new Map<string, string>();
	for (const [id, el] of elementsMap) {
		if (!isContainer(el)) continue;
		for (const childId of getContainerChildIds(el) ?? []) {
			parentOf.set(childId, id);
		}
	}

	const textDependencies = new TextDependencyIndex();
	textDependencies.rebuild(document);

	/** The chain the element's ancestors place it under, or null at top level. */
	function ancestorTransform(id: string): ElementTransform | null {
		const element = elementsMap.get(id);
		return element
			? composeAncestorMatrix(element, elementsMap, parentOf)
			: null;
	}

	return {
		getElementById: (id) => objects[id] ?? null,

		getWorldSegments: (id) => {
			const el = objects[id];
			if (!el || !isPath(el)) return null;
			return toWorldPath(el, ancestorTransform(id) ?? undefined).segments;
		},

		// A single-shot snapshot render has no incremental edits to invalidate
		// the cache against; the cache key's other fields (content/style/
		// layout/x,y) already change on any edit relevant to layout.
		getGeometryRevision: () => 0,

		findFlowSource: (textId) => {
			const sourceId = textDependencies.findFlowSourceId(textId);
			const source = sourceId ? objects[sourceId] : null;
			return source && isText(source) ? source : null;
		},

		getTextTransform: (element) => {
			const ancestorT = ancestorTransform(element.id);
			const t = ancestorT
				? composeTransforms(ancestorT, element.transform)
				: element.transform;
			return { t, isIdentity: isIdentityTransform(t) };
		},
	};
}

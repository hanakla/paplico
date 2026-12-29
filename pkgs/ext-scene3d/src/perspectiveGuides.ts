import type { Paplico } from "@paplico/core";
import { composeTransforms } from "@paplico/core/custom-element";
import { subscribe } from "valtio/vanilla";
import { subscribeKey } from "valtio/vanilla/utils";
import { computePerspectiveGuides } from "./perspective/vanishingPoints";
import { isScene3DElement } from "./scene3dData";

/**
 * Show the vanishing points of the selected 3D scene as the perspective guides
 * of `paplico`, which pen strokes snap to. Returns how to stop.
 */
export function connectScene3DPerspectiveGuides(paplico: Paplico): () => void {
	const { uiState } = paplico;
	let sourceId: string | null = null;
	let shownObjects: unknown = null;

	const refresh = () => {
		const { objects } = uiState.document;
		const element = sourceId === null ? null : objects[sourceId];
		const hadGuides = sourceId !== null;
		shownObjects = objects;
		if (!isScene3DElement(element)) {
			sourceId = null;
			if (hadGuides) paplico.setPerspectiveGuides(null);
			return;
		}
		const ancestor = paplico.spatialIndex.getAncestorTransform(element.id);
		paplico.setPerspectiveGuides(
			computePerspectiveGuides({
				elementId: element.id,
				camera: element.data.camera,
				localRect: {
					cx: element.x,
					cy: element.y,
					width: element.width,
					height: element.height,
				},
				transform: ancestor
					? composeTransforms(ancestor, element.transform)
					: element.transform,
			}),
		);
	};
	const show = (elementId: string | null) => {
		if (elementId === sourceId) return;
		if (elementId === null) {
			sourceId = null;
			paplico.setPerspectiveGuides(null);
			return;
		}
		sourceId = elementId;
		refresh();
	};

	const subscriptions = [
		subscribeKey(
			uiState,
			"isolatedEdit",
			(edit) => {
				// The editor covers the element that the guides belong to.
				if (edit) show(null);
			},
			true,
		),
		subscribeKey(
			uiState,
			"selectedElementIds",
			(ids) => {
				const { objects } = uiState.document;
				show(ids.find((id) => isScene3DElement(objects[id])) ?? null);
			},
			true,
		),
		subscribe(uiState, () => {
			if (sourceId !== null && uiState.document.objects !== shownObjects) {
				refresh();
			}
		}),
	];
	return () => {
		for (const unsubscribe of subscriptions) unsubscribe();
	};
}

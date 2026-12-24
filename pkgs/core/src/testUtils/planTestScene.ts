import type { DocumentCaches } from "../renderer/canvas/01_caches/DocumentCaches";
import {
	type PlanSceneOptions,
	planScene,
	type ResolveStructureOptions,
	resolveDocumentPlanStructure,
	resolveTransientPlan,
	type ScenePlan,
} from "../renderer/canvas/04_scene/planScene";
import type { FrameRequest } from "../renderer/types";
import type { Document, Viewport } from "../schema";

export function planTestScene(
	document: Document,
	viewport: Viewport,
	docCaches: DocumentCaches,
	{
		transientElements,
		...options
	}: ResolveStructureOptions &
		PlanSceneOptions &
		Pick<FrameRequest, "transientElements"> = {},
): ScenePlan {
	const structure = resolveDocumentPlanStructure(document, docCaches, options);
	const transient = resolveTransientPlan(
		document,
		structure,
		docCaches,
		transientElements,
		options,
	);
	return planScene(structure, transient, viewport, options);
}

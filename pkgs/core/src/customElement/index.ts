export { createEmbeddedFileFromBytes } from "../document/factory";
export type {
	CustomElementContext,
	CustomElementInstance,
} from "../renderer/CustomElementInstance";
export type {
	ExternalPixelSource,
	ResolvedExternalSource,
} from "../renderer/ExternalSourceProvider";
export type { IsolatedEdit } from "../renderer/types";
export type { OverlayHit } from "../renderer/ui/hitTest";
export type { UIOverlay, UIPrimitive } from "../renderer/ui/primitives";
export { OVERLAY_Z, type RGBA, UI_THEME } from "../renderer/ui/theme";
export type { PerspectiveGuideData } from "../renderer/ui/types";
export type {
	CustomElement,
	CustomElementSharedData,
	DocumentResource,
	EmbeddedFile,
	JsonValue,
	Viewport,
} from "../schema";
export {
	GIZMO_RING_SEGMENTS,
	type GizmoProjectFn,
	meanTransformScale,
	projectRingPoints,
	ringOrientationSign,
} from "../tools/gizmoRings";
export type {
	PointerEventData,
	Tool,
	TouchGestureEventData,
	WheelEventData,
} from "../tools/Tool";
export type { ToolContext } from "../tools/ToolContext";
export {
	composeTransforms,
	inverseTransformPoint,
	screenToWorld,
	worldToScreen,
} from "../utils/geometry/space/coordinates";
export {
	type CustomElementDefinition,
	defineCustomElement,
} from "./defineCustomElement";
export { defineTool, type ToolClass } from "./defineTool";

/**
 * Central registry of generic overlay channel keys.
 *
 * Keys follow the "<producer>/<role>" convention. Every overlay written
 * through `uiSetOverlay`/`setOverlayEntry` MUST use an entry from this
 * registry — add new keys here so typos and convention violations fail
 * to compile.
 */
export const OVERLAY_KEYS = {
	// Tool-owned overlays
	selectSnapLines: "select/snap-lines",
	selectMarquee: "select/marquee",
	selectExtrudeGizmo: "select/extrude-gizmo",
	artboardSnapLines: "artboard/snap-lines",
	shapeSnapLines: "shape/snap-lines",
	pathHover: "path/hover",
	pathHandles: "path/handles",
	pathSnapLines: "path/snap-lines",
	pathEditMarquee: "path-edit/marquee",
	pathEditHandles: "path-edit/handles",
	pathEditVertexFrame: "path-edit/vertex-frame",
	textHover: "text/hover",
	textRegionPreview: "text/region-preview",
	textFlowHandles: "text/flow-handles",
	textFlowLinkPreview: "text/flow-link-preview",
	textFlowChain: "text/flow-chain",
	textCharTouch: "text/char-touch",
	textCharTouchMarquee: "text/char-touch-marquee",
	bucketFillPreview: "bucket-fill/preview",
	meshDeformHandles: "mesh-deform/handles",
	freeTransformHandles: "free-transform/handles",
	skewHandles: "skew/handles",
	reflectAxis: "reflect/axis",
	strokeWidthHandles: "stroke-width/handles",
	gradientHandles: "gradient/handles",
	scene3dGizmo: "scene3d/gizmo",
	scene3dPose: "scene3d/pose",
	scene3dCameraUi: "scene3d/camera-ui",
	scene3dEditBounds: "scene3d/edit-bounds",
	scene3dCreatePreview: "scene3d/create-preview",
	penPerspective: "pen/perspective",
	// Engine-owned (sink/adapter) overlays
	sysCursor: "sys/cursor",
	sysEraser: "sys/eraser",
	sysSelection: "sys/selection",
	sysHoverHighlight: "sys/hover",
	sysArtboardSelection: "sys/artboard-selection",
	sysTextEdit: "sys/text-edit",
	sysTextOverflow: "sys/text-overflow",
	sysFontMissing: "sys/font-missing",
	sysPerspectiveGuides: "sys/perspective-guides",
	sysGuides: "sys/guides",
	patternEditTile: "pattern-edit/tile",
	repeatHandles: "repeat/handles",
} as const;

/** The registered overlay keys, and those that the tools of custom elements use. */
export type OverlayKey =
	| (typeof OVERLAY_KEYS)[keyof typeof OVERLAY_KEYS]
	| `ext:${string}`;

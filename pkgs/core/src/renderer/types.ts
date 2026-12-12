import type { EditingScope } from "../document/editingScope";
import type {
	AnyArtObject,
	BoundingBox,
	Document,
	RawRGBA,
	Scene3DCamera,
	Viewport,
} from "../schema";
import type { WorldBoundsCache } from "../utils/geometry/elementBounds";
import type { RenderStrategy } from "./RenderOrchestrator";
import type { OverlayKey } from "./ui/overlayKeys";
import type { UIOverlay } from "./ui/primitives";

/**
 * HDR PQ encoding constants shared by the exposure shader and AVIF exporter.
 * Changing one without the other breaks Canvas↔AVIF color matching.
 */
/** BT.2408 reference white in cd/m². PQ signal 0.58 = this luminance. */
export const HDR_MAX_NITS = 203;
/** Maximum linear value as a multiple of SDR white (1600 nits / 203 nits).
 *  Covers MacBook Pro XDR peak brightness. */
export const HDR_EDR_HEADROOM = 1600 / HDR_MAX_NITS;

/**
 * A transient (frame-only) element rendered within a layer.
 * Entries with `topLevel: false` are resolvable by ID (e.g. children of a
 * preview clone group) but are not appended to the layer's top-level
 * element list.
 */
export interface TransientElementEntry {
	layerId: string;
	element: AnyArtObject;
	topLevel?: boolean;
}

/**
 * Engine-side tool session info surfaced to React overlays (single slot).
 * Extend the union per tool.
 */
export type ToolSession =
	| {
			type: "mesh-deform";
			originalBounds: BoundingBox;
			handleCount: number;
	  }
	| {
			/**
			 * Elements under a long press of the select tool or eyedropper, or a
			 * right click of the eyedropper, for the user to choose one.
			 */
			type: "element-candidates";
			/** World position the candidates were collected at. */
			point: { x: number; y: number };
			candidates: { elementId: string; depth: number }[];
	  };

/**
 * Element-granularity document changes accumulated since a frame's previous
 * render. Added and updated elements share `upserted` (consumers re-process
 * both the same way); removed ids are separated for pruning.
 */
export interface ChangedElements {
	upserted: ReadonlySet<string>;
	deleted: ReadonlySet<string>;
}

/** Core rendering parameters for a single frame. */
export interface FrameRequest {
	viewport: Viewport;
	document: Document;
	strategy: RenderStrategy;
	/**
	 * Document-content changes since this target's previous frame, when the
	 * dirty pipeline could track them. `undefined` means tracking was lost
	 * (full document sync, device restore, …) and EVERY element may have
	 * changed; empty sets mean the document content itself is unchanged
	 * (viewport/overlay-only frames). Non-content dirt (pan/zoom, previews,
	 * selection) never affects this set.
	 */
	changedElements?: ChangedElements;
	getDefRevision?: (defId: string) => number;
	/** Monotonic def-generation counter (DefIndex.getGlobalRevision). Changes
	 *  when any shared def edit alters pixels without a per-element document
	 *  delta — the tile cache watches it to invalidate def-sourced tiles that
	 *  changedElements alone would miss. */
	defRevision?: number;
	boundsCache?: WorldBoundsCache;
	editingScopeStack?: EditingScope[];
	/** Element rendered at full opacity while the rest of the document is
	 *  dimmed (Scene3D edit isolation — same look as group editing). */
	isolatedElementId?: string | null;
	/** Camera of the scene editor open on `isolatedElementId`: its scene is
	 *  drawn over the whole canvas through this camera instead. */
	scene3dEditorCamera?: Scene3DCamera | null;
	/** Element IDs actively changing frame-to-frame (tool previews, live color
	 *  adjustments, timeline playback). Persistent element bakes and composite
	 *  frame captures are bypassed for these IDs while non-empty. */
	volatileElementIds?: ReadonlySet<string>;
	/** Transient new elements to render within specific layers.
	 *  Appended to the layer's element list for this frame only. */
	transientElements?: ReadonlyMap<string, TransientElementEntry>;
	/** Disable viewport culling (for export/offscreen rendering where
	 *  transforms may place elements inside target bounds post-transform). */
	disableViewportCulling?: boolean;
	/** Render only elements with these IDs (for clipboard export). */
	elementFilter?: ReadonlySet<string>;
	/** True while rendering to an image export. */
	isExport?: boolean;
	/** Skip Scene3D elements not flagged `includeInExport`, so drafts stay
	 *  out of a picture made for others. */
	excludeDrafts?: boolean;
	/** True for a render the target does not count among its own frames: an
	 *  export drawn through the editor's target between its frames. Such a
	 *  render leaves the target's cross-frame caches to the target's own
	 *  frames instead of invalidating them. */
	preservesTargetCaches?: boolean;
	/** Override the clear color instead of deriving it from artboards. */
	clearColorOverride?: RawRGBA;
	/** Paint artboard backgrounds even when clearColorOverride is set (raster
	 *  analysis renders that need artboard edges to act as color barriers). */
	paintArtboardBackgrounds?: boolean;
	/** HDR exposure in EV stops. When defined (even 0), the HDR post-process
	 *  pass runs (sRGB linearize → PQ roundtrip → sRGB re-encode).
	 *  undefined = HDR disabled, skip the pass entirely. */
	hdrExposure?: number;
	/** Apply the soft proof 3D LUT (CMYK print simulation) as the final
	 *  display pass. No-op while no LUT is uploaded. Mutually exclusive with
	 *  hdrExposure — if both are set, exposure wins and proof is skipped. */
	softProof?: boolean;
	/** A viewportBlit frame blits the cached composite even when it is stale
	 *  or no longer covers the view, because document renders are on hold. */
	blitStaleComposite?: boolean;
	/** True while the user is actively panning/zooming. Tile rendering bakes
	 *  at a reduced budget during interaction and fully at settle. When unset,
	 *  the renderer derives it from the frame strategy (fullInteraction). */
	interacting?: boolean;
}

/** UI overlay state passed to UILayer for rendering tool-specific overlays. */
export interface UIOverlayState {
	/**
	 * Generic overlay channel keyed by the central `OVERLAY_KEYS` registry.
	 * Values are stored with valtio `ref()` and treated as immutable — replace
	 * whole entries, never mutate in place (dev builds freeze stored overlays).
	 */
	overlays?: Partial<Record<OverlayKey, UIOverlay>>;
}

export interface RendererState {
	/**
	 * Live document synced from Yjs. Omits `timelapse` because timelapse history
	 * is owned by `TimelapseRecorder` rather than Yjs, and assigning it to this
	 * Valtio store would proxy its entries in place and break worker
	 * `postMessage` structured cloning.
	 */
	document: Omit<Document, "timelapse">;
	currentLayerId: string | null;
	canUndo: boolean;
	canRedo: boolean;
	transientElements: Map<string, TransientElementEntry>;
	selectedElementIds: string[];
	selectionBounds: BoundingBox | null;
	/** The key object within a multi-selection: the alignment reference the user
	 *  picked by clicking an already-selected element without modifier keys.
	 *  Always a member of selectedElementIds, or null. */
	keyObjectId: string | null;
	uiOverlayState: UIOverlayState;
	/** Active pattern-edit session identity (mirrored by PaplicoPatternEdit).
	 *  Reactive visibility gate for session-scoped UI such as PatternEditBar. */
	patternEditSession: { defId: string } | null;
	/** Element whose mask is being edited (mirrored by PaplicoMaskEdit).
	 *  Gates the mask-edit UI, and tells the renderer to leave that element
	 *  unmasked so there is something to draw the mask against. */
	maskEditSession: { ownerId: string } | null;
	/** Active tool session info for React overlays (MeshDeformHintOverlay). */
	toolSession: ToolSession | null;
	/** Scene3D element currently being edited (reactive gate for the Scene3D
	 *  action-panel controls). Mirrors Scene3DController's editing session. */
	scene3dEditingElementId: string | null;
	/** Selected node inside the edited scene (reactive gate for the node
	 *  context actions). Mirrors Scene3DController's node selection. */
	scene3dSelectedNodeId: string | null;
	/** Camera of the open scene editor, null while none is open. Mirrors
	 *  Scene3DController's editor camera. */
	scene3dEditorCamera: Scene3DCamera | null;
	editingScopeStack: EditingScope[];
	selectedArtboardId: string | null;
	/** Artboard under the last canvas press with any tool, or null when that
	 *  press landed outside every artboard. Paste in front / back places the
	 *  copied elements on it. */
	focusedArtboardId: string | null;
	hdrSupported: boolean;
	/** Per-target viewports keyed by CanvasTarget ID. */
	viewports: Record<string, Viewport>;
}

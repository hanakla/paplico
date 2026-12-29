/**
 * @paplico/core - Shared types and utilities
 */

import { nanoid } from "nanoid";
import type { ProofProfileRef, RenderingIntent } from "./color/types";
import type { LengthUnit } from "./document/units";
import type { TimelapseData } from "./timelapse/types";
import { deepClone } from "./utils/lang";

// --- Color Types ---

export interface RGBColor {
	type: "rgb";
	r: number; // 0.0~1.0
	g: number; // 0.0~1.0
	b: number; // 0.0~1.0
	a: number; // 0.0~1.0
}

export interface HSVColor {
	type: "hsv";
	h: number; // 0.0~1.0 (0.0=0°, 1.0=360°)
	s: number; // 0.0~1.0
	v: number; // 0.0~1.0
	a: number; // 0.0~1.0
}

export type Color = RGBColor | HSVColor;

/** Plain RGBA values (0.0-1.0) without color space discriminator.
 *  Used in renderer internals, GPU APIs, and numeric color operations. */
export interface RawRGBA {
	r: number; // 0.0~1.0
	g: number; // 0.0~1.0
	b: number; // 0.0~1.0
	a: number; // 0.0~1.0
}

/** Convert Color (RGB or HSV) to plain RawRGBA values. */
export function colorToRawRGBA(c: Color): RawRGBA {
	if (c.type === "rgb") return { r: c.r, g: c.g, b: c.b, a: c.a };

	const [r, g, b] = hsvToRgb(c.h, c.s, c.v);
	return { r, g, b, a: c.a };
}

/** Convert plain RawRGBA to discriminated RGBColor. */
export function toRGBColor(c: RawRGBA): RGBColor {
	return { type: "rgb", r: c.r, g: c.g, b: c.b, a: c.a };
}

export function hsvToRgb(
	h: number,
	s: number,
	v: number,
): [r: number, g: number, b: number] {
	const i = Math.floor(h * 6);
	const f = h * 6 - i;
	const p = v * (1 - s);
	const q = v * (1 - f * s);
	const t = v * (1 - (1 - f) * s);

	switch (i % 6) {
		case 0:
			return [v, t, p];
		case 1:
			return [q, v, p];
		case 2:
			return [p, v, t];
		case 3:
			return [p, q, v];
		case 4:
			return [t, p, v];
		case 5:
			return [v, p, q];
		default:
			return [0, 0, 0];
	}
}

export function rgbToHsv(
	r: number,
	g: number,
	b: number,
): [h: number, s: number, v: number] {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	const v = max;
	const s = max === 0 ? 0 : d / max;

	if (d === 0) return [0, s, v];

	let h: number;
	if (max === r) {
		h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
	} else if (max === g) {
		h = ((b - r) / d + 2) / 6;
	} else {
		h = ((r - g) / d + 4) / 6;
	}

	return [h, s, v];
}

export interface ColorStop {
	offset: number; // 0.0~1.0
	color: Color;
	/**
	 * Piecewise-linear interpolation midpoint (Photoshop-style) toward the
	 * next stop, 0.0-1.0. 0.5 = linear (no bias). Meaningless on a
	 * gradient's last stop (no next stop to bias toward) but still stored
	 * for round-trip stability.
	 */
	midpoint: number;
}

export interface SolidColor {
	type: "solid";
	color: Color;
}

export interface LinearGradient {
	type: "linear";
	x1: number;
	y1: number;
	x2: number;
	y2: number;
	stops: ColorStop[];
}

export interface RadialGradient {
	type: "radial";
	cx: number; // Center X (0.0-1.0, bounds-relative)
	cy: number; // Center Y (0.0-1.0, bounds-relative)
	radiusX: number; // Horizontal radius (0.0-1.0, bounds-relative)
	radiusY: number; // Vertical radius (0.0-1.0, bounds-relative)
	rotation: number; // Rotation angle in radians
	/** Where the gradient starts, bounds-relative like cx. Default: cx. */
	focalX?: number;
	/** Where the gradient starts, bounds-relative like cy. Default: cy. */
	focalY?: number;
	stops: ColorStop[];
}

/** Individual ColorStop for free-form gradients. */
export interface FreeGradientStop {
	/** Stable reference ID. */
	id: string;
	/** 0-1 bounding-box relative X. */
	x: number;
	/** 0-1 bounding-box relative Y. */
	y: number;
	color: Color;
	/**
	 * Control points that stretch the reach of this stop toward other stops.
	 * A key is the ID of the other stop. The tools offer the neighbors in the
	 * Delaunay triangulation of the stops.
	 *
	 * A pair without one is drawn as if the point were at a third of the way.
	 */
	edgeCPs?: Record<string, { x: number; y: number }>;
}

/**
 * Free-form gradient. Any number of stops lie anywhere within the object.
 *
 * Each pixel mixes the colors of all stops in OKLab, weighted by inverse
 * distance. `edgeCPs` make a stop count as closer in their direction. A single
 * stop fills the whole object with its color.
 */
export interface FreeGradient {
	type: "free";
	stops: FreeGradientStop[];
}

/**
 * A face (quadrilateral or triangle) of a mesh, referencing vertices by index.
 *
 * - `quad`: 4 vertices in order [i00, i10, i11, i01] (CCW). Four Bézier edges
 *   form a quadrilateral Coons patch for position/color interpolation.
 * - `tri`: 3 vertices. Three Bézier edges form a triangular Coons patch.
 */
export interface MeshFace {
	type: "quad" | "tri";
	/** Vertex indices into the parent vertex array, ordered CCW. */
	verts: number[];
}

/**
 * Vertex of a MeshGradient fill. Self-contained: stores both position (as
 * bounds-relative coordinates) and color/handle data so the gradient can be
 * applied to any element's fill slot independently of that element's geometry.
 */
export interface MeshGradientVertex {
	/** Bounds-relative X (0..1 over the filled element's bounds). */
	x: number;
	/** Bounds-relative Y (0..1). */
	y: number;
	color: Color;
	/**
	 * - `explicit`: Color is user-specified and edited directly.
	 * - `derived`: Color is recomputed from `colorSource` whenever the source
	 *   geometry changes. Used for vertices introduced by face subdivision.
	 */
	colorMode: "explicit" | "derived";
	/** When true, hidden from rendering but remains addressable for edits. */
	hidden?: boolean;
	/**
	 * Describes how a `derived`-mode color is reconstructed from parent
	 * geometry. `quad` samples a Coons patch at (u, v); `edge` samples an
	 * edge-color interpolation at parameter `t`.
	 */
	colorSource?:
		| { kind: "quad"; faceVerts: number[]; u: number; v: number }
		| { kind: "edge"; edgeVerts: number[]; t: number };
	/** Derived-mode source describing this vertex's link to the outer mesh. */
	meshSource?: { edgeVerts: number[]; t: number };
	/** Derived-mode source for this vertex's position along a parent edge. */
	positionSource?: { edgeVerts: number[]; t: number };
	/** Shared identifier for vertices introduced by the same split operation. */
	splitLineId?: number;
	/** Identifier shared by every vertex created by one face subdivision. */
	subdivisionId?: number;
	/** Topology that existed immediately before this explicit vertex was added. */
	subdivisionSource?: {
		id: number;
		vertexCount: number;
		faces: MeshFace[];
	};
	/**
	 * Per-neighbor cubic Bézier control handle. Key = neighbor vertex's index
	 * within this gradient's vertex array. Edge construction mirrors
	 * MeshGeometryVertex.handles.
	 */
	handles: Record<number, { x: number; y: number }>;
}

/**
 * Mesh gradient fill using "Bézier polygon hit + Coons Patch color (no holes)"
 * rendering.
 *
 * ## Rendering pipeline (per pixel, on GPU)
 * 1. Each face's 4 (quad) or 3 (tri) Bézier edges form a polygon; the pixel
 *    is inside iff the ray-crossing count is odd.
 * 2. Inside a quad face, the pixel's (u, v) is recovered by Newton-iterating
 *    the inverse Coons map from a bilinear seed plus fallback seeds.
 * 3. Corner and edge colors are blended via the Coons patch formula in OKLab
 *    and converted back to sRGB.
 *
 * ## Self-contained
 * `vertices` and `faces` belong to the fill itself, so the fill can be applied
 * to any element's fill slot regardless of that element's geometry (Path,
 * CompoundPath, MeshArtObject, etc.).
 */
export interface MeshGradient {
	type: "mesh";
	/** Gradient vertices (position + color + handles). */
	vertices: MeshGradientVertex[];
	/** Faces (quads/tris) defining the Coons-patch topology. */
	faces: MeshFace[];
}

/**
 * Pattern fill that samples a `DefEntry` of kind `"pattern"` as a tiled
 * texture. The tile grid is anchored to the element's own world-space
 * bounding-box top-left corner, so the pattern follows the element when it
 * moves, rotates, or scales (unlike Illustrator's default "pattern does not
 * transform with the object" behavior). The pattern's own affine
 * (offset / rotation / scale) is applied in the element-local space before
 * tiling.
 */
export interface PatternFill {
	type: "pattern";
	/** Target def id (must reference a DefEntry of kind "pattern"). */
	defId: string | null;
	/** Horizontal scale factor (1 = tile rendered at its def-local size). */
	scaleX: number;
	/** Vertical scale factor (1 = tile rendered at its def-local size). */
	scaleY: number;
	/** Rotation in radians applied before tiling. */
	rotation: number;
	/** Horizontal offset in world units applied before tiling. */
	offsetX: number;
	/** Vertical offset in world units applied before tiling. */
	offsetY: number;
}

export type TexturedFill =
	| LinearGradient
	| RadialGradient
	| FreeGradient
	| MeshGradient
	| PatternFill;

export type FillColor = SolidColor | TexturedFill;

// --- Stroke Color Types ---

/**
 * Color mapping mode for stroke gradients.
 * Equivalent to Illustrator's "Apply Gradient To Stroke".
 *
 * - "within": apply the gradient to the stroke (a BBox-based gradient masked by the stroke)
 * - "along": apply the gradient along the path (t=0 at the start, t=1 at the end)
 * - "across": apply the gradient across the path (gradient runs in the stroke width direction)
 */
export type StrokeGradientMode = "within" | "along" | "across";

export interface StrokeGradient {
	type: "stroke-gradient";
	gradient: LinearGradient;
	/** Color mapping mode for the gradient. Default: "within" */
	mode: StrokeGradientMode;
}

export interface StrokePattern {
	type: "stroke-pattern";
	pattern: PatternFill;
	/** Color mapping mode for the pattern. Default: "within" */
	mode: StrokeGradientMode;
}

export type StrokeColor = SolidColor | StrokeGradient | StrokePattern;

// --- Path Types ---

/** Generic 2D point. Coordinate space depends on usage context. */
export interface Point {
	x: number;
	y: number;
}

export interface BezierPoint {
	/** World-space X coordinate (Y-axis up, origin at canvas center). */
	x: number;
	/** World-space Y coordinate (Y-axis up, origin at canvas center). */
	y: number;
	pressure?: number;
	tiltX?: number;
	tiltY?: number;
	/** Pen barrel rotation in degrees (0–359, PointerEvent.twist). */
	twist?: number;
	deltaTime?: number;
}

/**
 * Cubic Bézier segment. start/end are world-space anchor positions.
 * cp1 and cp2 are stored as relative offsets (world-space vectors):
 * - cp1: offset from the start anchor (start ?? prevSegment.end)
 * - cp2: offset from the end anchor
 *
 * Use resolveSegment() in utils/geometry/primitives/segment.ts to obtain absolute world-space coordinates.
 */
export interface CubicBezierSegment {
	/** Start anchor in world space. Only present on the first segment of a subpath;
	 *  subsequent segments use the previous segment's `end` as their start. */
	start?: BezierPoint;
	/** Control point 1 — relative offset from the start anchor (world-space vector). */
	cp1: BezierPoint;
	/** Control point 2 — relative offset from the end anchor (world-space vector). */
	cp2: BezierPoint;
	/** End anchor in world space. */
	end: BezierPoint;
	/** Pressure at the start of this segment (0–1). */
	startPressure?: number;
	/** Pressure at the end of this segment (0–1). */
	endPressure?: number;
	/** Pen tilt X at the start of this segment (-90–90 degrees). */
	startTiltX: number;
	/** Pen tilt Y at the start of this segment (-90–90 degrees). */
	startTiltY: number;
	/** Pen tilt X at the end of this segment (-90–90 degrees). */
	endTiltX: number;
	/** Pen tilt Y at the end of this segment (-90–90 degrees). */
	endTiltY: number;
	/** Pen barrel rotation at the start of this segment (0–359 degrees). */
	startTwist?: number;
	/** Pen barrel rotation at the end of this segment (0–359 degrees). */
	endTwist?: number;
	/** Elapsed time from stroke start at segment start (ms). */
	startDeltaTime: number;
	/** Elapsed time from stroke start at segment end (ms). */
	endDeltaTime: number;
	/** Whether this segment begins a new subpath (equivalent to SVG moveTo). */
	isMoved: boolean;
	/** Whether this segment closes the current subpath (equivalent to SVG Z). */
	isClosed?: boolean;
}

/** CubicBezierSegment extension. Holds a corner radius on the end point (vertex) */
export interface PathSegment extends CubicBezierSegment {
	/** Radius of the arc rounding this vertex (the end point). 0 or undefined = no rounding */
	cornerRadius?: number;
	/**
	 * Superellipse exponent k for corner shape.
	 * k=2: circular arc (default), k=5: iOS-style squircle.
	 * Only effective when cornerRadius > 0.
	 */
	cornerSuperellipseN?: number;
}

/**
 * A per-side control point of a profile along a path. Path.strokeWidths and
 * Path.strokeErasure both use it; each field's doc defines what the values
 * mean.
 *
 * Side 1 = left side of the path's travel direction (increasing t).
 * Side 2 = right side of the path's travel direction.
 *
 * Values are signed boundary offsets from the centerline:
 *   1.0 = the boundary is one half-width from the centerline on its own side
 *   0.0 = the boundary lies on the centerline
 *  -0.5 = the boundary crossed the centerline by half a half-width
 *
 * A negative value on one side narrows the opposite side. The visible ratio
 * across the stroke is `Math.max(0, side1 + side2)`.
 *
 * Each side follows a monotone cubic through the points along the path.
 * Points must be sorted by ascending `t`. When the array does not reach
 * t=0 or t=1, an implicit {side1:1, side2:1} point is assumed there.
 */
export interface StrokeWidthPoint {
	/** Position along the path, normalized to [0, 1] by total path length.
	 * Must be sorted in ascending order within the parent array. */
	t: number;
	/** Signed boundary offset for Side 1 (left of travel direction). */
	side1: number;
	/** Signed boundary offset for Side 2 (right of travel direction). */
	side2: number;
}

export type BlendMode =
	| "normal"
	| "multiply"
	| "screen"
	| "overlay"
	| "darken"
	| "lighten"
	| "color-dodge"
	| "color-burn"
	| "hard-light"
	| "soft-light"
	| "difference"
	| "exclusion"
	| "hue"
	| "saturation"
	| "color"
	| "luminosity";

/**
 * How an element combines with what is under it.
 * - "alpha-lock": draws only where something is already drawn.
 * - "knockout": replaces what is under it inside its parent instead of showing
 *   it through its own transparency.
 */
export type CompositionMode = "normal" | "alpha-lock" | "knockout";

export const DEFAULT_COMPOSITION_MODE: CompositionMode = "normal";

/**
 * Axis-aligned bounding box in world space (Y-axis up, origin at canvas center).
 * When returned from SpatialIndex.getWorldBounds(), includes ancestor group transforms.
 */
export interface BoundingBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	width: number;
	height: number;
}

// --- Document Types ---

export type AnyArtObject =
	| Path
	| Group
	| ImageObject
	| CompoundPath
	| TextElement
	| MeshArtObject
	| BlendObject
	| RepeatObject
	| Scene3DElement
	| CustomElement;

/**
 * Editing sessions that expand their subject onto a throwaway layer so the
 * ordinary tools can work on it. Declared here beside {@link Layer} because the
 * field is what the readers, the writer and the renderer all branch on; each
 * session module owns only its own entry.
 */
export const TRANSIENT_LAYER_KIND = {
	PATTERN_EDIT: "pattern-edit",
	MASK_EDIT: "mask-edit",
} as const;

type TransientLayerKind =
	(typeof TRANSIENT_LAYER_KIND)[keyof typeof TRANSIENT_LAYER_KIND];

/**
 * Whether a value read back from storage names a transient layer kind. Derived
 * from the map rather than listed by hand, so a new kind cannot be written and
 * then silently dropped on the way back in.
 */
export function isTransientLayerKind(
	value: unknown,
): value is TransientLayerKind {
	return (
		typeof value === "string" &&
		(Object.values(TRANSIENT_LAYER_KIND) as string[]).includes(value)
	);
}

/**
 * An entry of `Document.layerNodes`: a layer or a folder. Where it sits, and
 * the order layers are drawn in, is told by `Document.layerTree`.
 */
export type LayerNode = Layer | LayerFolder;

/**
 * An entry of `Document.layerTree`. It names a layer or a folder of
 * `Document.layerNodes` by id. A folder's entry lists what the folder holds
 * in `children`, bottom first; a layer's entry has none.
 */
export interface LayerTreeNode {
	id: string;
	children?: LayerTreeNode[];
}

export interface Layer {
	type: "layer";
	id: string;
	name: string;
	visible: boolean;
	locked: boolean;
	opacity: number;
	blendMode?: BlendMode;
	/** IDs of the top-level elements (references into document.objects, in display order) */
	elementIds: string[];
	/**
	 * Marks this layer as the working surface of an editing session. Transient
	 * layers are excluded from the papf writer / image export so working state
	 * is never baked in. Always undefined for normal layers.
	 */
	transientKind?: TransientLayerKind;
	/**
	 * Yjs client ID that owns this transient layer (used to GC stale transient
	 * layers left behind by crashed peers). Undefined for normal layers.
	 */
	ownerClientId?: string;
}

/**
 * A folder of layers. It holds no elements of its own: `Document.layerTree`
 * lists the layers and folders inside it. Hiding or locking a folder hides or
 * locks everything inside it.
 */
export interface LayerFolder {
	type: "folder";
	id: string;
	name: string;
	visible: boolean;
	locked: boolean;
}

/**
 * Camera viewport in world space. (x, y) is the world-space center of the view.
 * Y-axis up, origin at canvas center.
 */
export interface Viewport {
	/** World-space X of the viewport center. */
	x: number;
	/** World-space Y of the viewport center. */
	y: number;
	/** Zoom factor (1 = 100%). */
	zoom: number;
	/** Canvas rotation in radians. */
	rotation: number;
}

/**
 * Kind discriminator for a DefEntry. "pattern" definitions are used for fill /
 * stroke patterns; "vector-brush" definitions feed brush source rasterization
 * (BrushArtSource of kind "def").
 */
export type DefKind = "pattern" | "vector-brush";

/**
 * Off-canvas ArtObject definition. The actual elements live in document.objects
 * (absorbed-reference pattern, same as BlendObject.spineSourceId). Since DefEntry
 * elements are not referenced from any Layer.elementIds, they are structurally
 * excluded from rendering / hit-testing / export by every walker that starts
 * from layers — only def-aware code paths (DefTextureCache / pattern fill) reach
 * them via DefEntry.rootElementIds.
 */
export interface DefEntry {
	id: string;
	kind: DefKind;
	/** Optional human-readable name (UI). */
	name?: string;
	/** Z-ordered root element IDs into document.objects. */
	rootElementIds: string[];
	/**
	 * Pattern tile rectangle in def-local coordinates (origin at center).
	 * Only meaningful for kind === "pattern". Undefined for "vector-brush".
	 */
	tile?: { width: number; height: number };
}

export interface Document {
	id: string;
	/** Normalized store of all ArtObjects keyed by ID */
	objects: Record<string, AnyArtObject>;
	/** Every layer and folder, keyed by id. */
	layerNodes: Record<string, LayerNode>;
	/**
	 * The folder structure and the draw order: entries are drawn bottom first,
	 * a folder's children in its place. Every entry of layerNodes appears here
	 * exactly once (see resolveLayerTree).
	 */
	layerTree: LayerTreeNode[];
	/** Main viewport state (saved from primary canvas) */
	viewport: Viewport;
	resources: Record<string, DocumentResource>;
	artboards: Artboard[];
	/** Brush presets (built-in + user-uploaded) */
	brushPresets: BrushPreset[];
	/**
	 * Appearance presets referenced by AppearancePresetRef stack entries.
	 * Optional for backward compatibility (treated as `[]` when absent).
	 */
	appearancePresets?: AppearancePreset[];
	timelapse?: TimelapseData;
	/** Schema version as YYYYMMDD date number. Undefined = legacy (pre-migration). */
	schemaVersion?: number;
	/** HDR rendering settings. */
	hdr?: HdrSettings;
	/** Color profile settings (working space, proof profile). */
	colorProfile?: ColorProfileSettings;
	/** Filter rasterization resolution in DPI. 72 = 1 texel per world px. Defaults to 72 when undefined. */
	rasterizationDpi?: number;
	/** Length unit used for display and input. Coordinates stay in world units. */
	units: LengthUnit;
	/**
	 * Bleed margins around every artboard. An artboard's own `bleed` takes
	 * their place. Treated as no bleed when absent.
	 */
	bleed?: BleedMargins;
	/**
	 * Off-canvas ArtObject definitions referenced by patterns and brush sources.
	 * Each DefEntry holds rootElementIds into document.objects (absorbed-reference
	 * pattern, same as BlendObject.spineSourceId). Optional for backward
	 * compatibility with legacy documents (treated as `{}` when absent).
	 */
	defs?: Record<string, DefEntry>;
	/**
	 * Shared 3D scene definitions referenced by Scene3DElement.sceneId.
	 * Optional — absent means no 3D scenes (treated as `{}`).
	 */
	scenes3d?: Record<string, Scene3DDef>;
}

export interface HdrSettings {
	/** Whether HDR rendering is enabled. */
	enabled: boolean;
	/** Exposure value in EV. 0 = no change, 1 = 2× brightness. */
	exposure: number;
}

export interface ColorProfileSettings {
	/** Working color space the document's RGB values are interpreted in. */
	workingSpace: "srgb" | "display-p3";
	/** Proof target profile for soft proofing / CMYK export. */
	proofProfile?: ProofProfileRef;
	/** Rendering intent for proof conversions. Default: "relative-colorimetric". */
	proofIntent?: RenderingIntent;
}

// --- Filter Types ---

/** Versioned parameter container for filter data migration */
interface ParamData<T = unknown> {
	version: string;
	params: T;
}

/** Base interface for all filters/appearances. Pre/post is determined by which methods its filter handler has. */
export interface Appearance<T = unknown> {
	/** Stable unique identifier for this filter instance */
	uid: string;
	processor: string;
	/** Whether the filter is enabled (undefined = true) */
	enabled?: boolean;
	/** Per-appearance opacity (0.0–1.0) */
	opacity: number;
	/** Per-appearance blend mode */
	blendMode: BlendMode;
	paramData: ParamData<T>;
	/** Run postProcess on the captured backdrop instead of the element's own
	 *  raster; the output is masked to the element shape. Ignored for
	 *  appearances without postProcess (geometry/fill/stroke) and for
	 *  render-replacing ones (e.g. extrude3d). undefined = false. */
	applyToBackdrop?: boolean;
	/** Sub-filters scoped to this appearance (e.g., blur on a single fill) */
	subFilters?: Filter[];
}

export function isFilterEnabled(filter: Appearance): boolean {
	return filter.enabled !== false;
}

/**
 * Backfill required opacity/blendMode fields on filters that
 * were serialized before these fields existed.
 * Mutates the array elements in place.
 */
export function normalizeAppearanceFields<T extends FilterEntry>(
	filters: T[],
): T[] {
	for (const f of filters) {
		if (isAppearancePresetRef(f)) continue;
		// Migration: old serialized data may lack these fields despite being required in the type
		(f as Partial<Pick<Appearance, "opacity" | "blendMode">>).opacity ??= 1;
		(f as Partial<Pick<Appearance, "opacity" | "blendMode">>).blendMode ??=
			"normal";
		if (f.subFilters) {
			for (const sf of f.subFilters) {
				(sf as Partial<Pick<Appearance, "opacity" | "blendMode">>).opacity ??=
					1;
				(sf as Partial<Pick<Appearance, "opacity" | "blendMode">>).blendMode ??=
					"normal";
			}
		}
	}
	return filters;
}

export function createDefaultContentAppearance(): Filter {
	return {
		uid: generateUid("app"),
		processor: "content",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

/** Clone an Appearance with a fresh uid and optional param overrides. */
// biome-ignore lint/suspicious/noExplicitAny: generic constraint requires any for Appearance type parameter
export function cloneAppearance<T extends Appearance<any>>(
	source: T,
	paramOverrides?: Partial<T["paramData"]["params"]>,
): T {
	const cloned = deepClone(source);
	cloned.uid = generateUid("app");
	if (paramOverrides) {
		Object.assign(cloned.paramData.params, paramOverrides);
	}
	return cloned as T;
}

// --- Appearance Filters (Fill/Stroke/Content) ---

export interface FillParams {
	fill: FillColor;
}

export interface FillAppearance extends Appearance<FillParams> {
	processor: "fill";
}

export interface StrokeParams {
	strokeColor: StrokeColor;
	/** Documents saved before brush v2 are migrated on read, so a loaded
	 * document always holds this shape. */
	brushSettings?: BrushSettings;
}

export interface StrokeAppearance extends Appearance<StrokeParams> {
	processor: "stroke";
}

// --- Extrude 3D Appearance ---

/**
 * Lit-surface material shared by 3D-ish renderers (extrude appearance now,
 * a future first-class Mesh3DObject later). Not part of Scene3D.
 */
export interface Material3D {
	/** The highlight of "ggx" follows `roughness` and `metalness`. */
	shading: "flat" | "lambert" | "blinn-phong" | "ggx";
	/** Direction toward the light (world space, normalized at render time). */
	lightDir: Vec3;
	/** Light color. Absent = white. */
	lightColor?: Color;
	/** Shaded-side (ambient) color. Absent = neutral 0.25 gray. */
	shadowColor?: Color;
	/** Blinn-Phong specular exponent. Ignored by other shading modes. */
	specularPower?: number;
	// --- PBR-ish surface (all optional; neutral defaults leave the classic
	//     lambert/blinn look pixel-identical). Only lit modes react. ---
	/**
	 * Analytic-env reflection sharpness (0 = mirror, 1 = flat), and the spread
	 * of the "ggx" highlight. Default 0.5.
	 */
	roughness?: number;
	/** 0 = dielectric, 1 = metal (kills diffuse, tints reflection). Default 0. */
	metalness?: number;
	/** Analytic hemisphere-env reflection strength. Default 0 (off). */
	reflectivity?: number;
	/** Coverage reduction so the real backdrop shows through. Default 0 (opaque). */
	glass?: number;
	/** Rim-light (fresnel) term. Absent/false = no rim. */
	fresnelEnabled?: boolean;
	/** Rim color. Absent = white. */
	fresnelColor?: Color;
	/** Rim falloff: rim = saturate(bias + scale·pow(1−N·V, factor)). */
	fresnelBias?: number;
	fresnelScale?: number;
	fresnelIntensity?: number;
	fresnelFactor?: number;
	// --- Glass distortion (needs the composited backdrop; see the refraction
	//     compositor). Any of these > 0 routes the extrude through the glass
	//     path. Default 0 = no distortion (plain transparency via `glass`). ---
	/** Index of refraction, by which the backdrop bends after Snell's law. Default 1. */
	refraction?: number;
	/** Refraction depth multiplier for the backdrop offset. Default 0. */
	thickness?: number;
	/** Chromatic aberration: per-channel spread of the refraction offset. Default 0. */
	aberration?: number;
	/**
	 * Backdrop blur radius under the glass, in WORLD px. Default 0.
	 *
	 * The compositor multiplies it by the backdrop capture's actual
	 * texels-per-world-px, so the blur covers the same distance on the artboard
	 * at every viewport zoom and at every export scale — the same unit
	 * convention every other spatial appearance field in this schema uses.
	 */
	blur?: number;
	// --- Surface texture (Illustrator "Materials" style): a pattern def tiled
	//     across the 3D surfaces as the albedo, independent of the element's
	//     own fill. Absent/null defId = no surface texture (baseColor / baked
	//     fill unchanged). Reuses PatternFill so the tile transform
	//     (scale/rotation/offset) and the def picker UI are shared. ---
	pattern?: PatternFill | null;
	/** Surface pattern opacity, independent of the object/fill alpha. Default 1. */
	patternOpacity?: number;
}

/** Rounded bevel applied to the extrusion cap edges. */
export interface ExtrudeBevel {
	/** Bevel radius in world units (clamped to half the depth at render time). */
	size: number;
}

/**
 * Fields shared by every 3D solid appearance (extrude3d / revolve3d): the
 * view rotation, perspective projection, and the lit-surface material. The
 * mesh-shaping fields (depth/bevel vs angle/offset/axis/cap) live on the
 * per-processor param types.
 */
export interface Solid3DBaseParams {
	/**
	 * Rotation around the X/Y/Z axes in degrees, applied Z·Y·X around the
	 * solid's 3D center.
	 */
	rotationDeg: Vec3;
	/** Perspective FOV in degrees; 0 = orthographic, larger = stronger foreshortening. */
	perspective: number;
	material: Material3D;
}

/**
 * Extrusion appearance on a Path ("3D and Materials" style): the 2D outline
 * is extruded by `depth` world units and rendered with a simple lit
 * material. While enabled it replaces the flat fill/stroke look of the
 * element, like Illustrator's 3D effects.
 */
export interface Extrude3DParams extends Solid3DBaseParams {
	/** Extrusion depth in world units (along -Z before rotation). */
	depth: number;
	/** Rounded cap-edge bevel. Absent = hard edges. */
	bevel?: ExtrudeBevel;
}

export interface Extrude3DAppearance extends Appearance<Extrude3DParams> {
	processor: "extrude3d";
}

/**
 * Revolve appearance ("3D and Materials" Revolve style): the 2D outline is
 * swept around a vertical axis at its left/right edge into a solid of
 * revolution. While enabled it replaces the flat fill/stroke look of the
 * element, like extrude3d.
 */
export interface Revolve3DParams extends Solid3DBaseParams {
	/** Sweep angle around the revolve axis in degrees, clamped to (0, 360]. */
	angleDeg: number;
	/** Distance from the profile's edge to the revolve axis (world units, >= 0). */
	offset: number;
	/** Which side of the profile the revolve axis sits on. */
	axis: "left" | "right";
	/** Close a partial sweep (angleDeg < 360) with flat end caps. Inert at 360. */
	cap: boolean;
}

export interface Revolve3DAppearance extends Appearance<Revolve3DParams> {
	processor: "revolve3d";
}

export type Filter<T = unknown> = Appearance<T>;

/** Stack entry that pulls a document appearance preset's filters into this position. */
export interface AppearancePresetRef {
	type: "preset";
	/** Entry uid (sortable key, prefix of expanded filter uids) */
	uid: string;
	presetUid: string;
	/** Whether the ref is enabled (undefined = true) */
	enabled?: boolean;
}

/** One item of an element's appearance stack: a concrete filter or a preset ref. */
export type FilterEntry = Filter | AppearancePresetRef;

export function isAppearancePresetRef(
	entry: FilterEntry,
): entry is AppearancePresetRef {
	return "type" in entry && entry.type === "preset";
}
// --- Transform ---

/**
 * Element transform applied at render time. All fields default to identity.
 *
 * It is an affine matrix on the element's local origin: a local point lands
 * at `L·p + (x, y)`, where `L` is the linear part built from rotation, scale
 * and skew. For top-level elements that space is world space. For elements
 * inside a container, group children and mask content alike, it is the
 * container's local space; the renderer composes the containers' transforms
 * onto it at render time. The points an element turns or scales around
 * exist only while editing: the commands fold them into `x` and `y`.
 */
export interface ElementTransform {
	/** Translation X offset (world units for top-level, container-local inside one). Default: 0 */
	x: number;
	/** Translation Y offset (world units for top-level, container-local inside one). Default: 0 */
	y: number;
	/** Rotation in radians. Default: 0 */
	rotation: number;
	/** Horizontal scale factor. Default: 1 */
	scaleX: number;
	/** Vertical scale factor. Default: 1 */
	scaleY: number;
	/**
	 * Horizontal shear angle in radians (x sheared proportional to y). Default: 0.
	 * Optional so pre-skew documents deserialize without a migration; absent is 0.
	 */
	skewX?: number;
	/**
	 * Vertical shear angle in radians (y sheared proportional to x). Default: 0.
	 * Optional so pre-skew documents deserialize without a migration; absent is 0.
	 */
	skewY?: number;
}

export const IDENTITY_TRANSFORM: Readonly<ElementTransform> = Object.freeze({
	x: 0,
	y: 0,
	rotation: 0,
	scaleX: 1,
	scaleY: 1,
	skewX: 0,
	skewY: 0,
});

export function isIdentityTransform(t: ElementTransform): boolean {
	return (
		t.x === 0 &&
		t.y === 0 &&
		t.rotation === 0 &&
		t.scaleX === 1 &&
		t.scaleY === 1 &&
		(t.skewX ?? 0) === 0 &&
		(t.skewY ?? 0) === 0
	);
}

export function getTransform(obj: ArtObject): ElementTransform {
	return obj.transform;
}

// --- Element Types ---

/**
 * Grayscale mask attached to an ArtObject.
 *
 * The mask elements are rendered with their real appearance (fills, gradients,
 * filters) rather than as a flat silhouette, and the luminance of that result
 * drives the owner's alpha: white keeps the pixel, black removes it. Because
 * the render target holds premultiplied alpha, a transparent area yields zero
 * luminance too, so "luminance x opacity" falls out of a single dot product.
 *
 * Mask elements live in `document.objects` but belong to no `Layer.elementIds`
 * — they are reachable only through this reference (the same arrangement
 * pattern defs use). Their transforms are owner-local: the owner places
 * them the way a group places its children, so they follow it around.
 */
export interface ObjectMask {
	/** Root element ids of the mask content. Empty = the owner is fully hidden. */
	elementIds: string[];
	/** Default: true (undefined = enabled) */
	enabled?: boolean;
	/** Default: false (undefined = not inverted) */
	inverted?: boolean;
}

/**
 * ArtObject - properties shared by every Element type
 */
export interface ArtObject {
	id: string;
	name?: string;
	opacity: number;
	blendMode: BlendMode;
	compositionMode?: CompositionMode;
	/** Default: true (undefined = visible) */
	visible?: boolean;
	/** Default: false (undefined = unlocked) */
	locked?: boolean;
	/**
	 * When true, the element is a guide: the UI overlay draws its outline as a
	 * cyan line above the artboards instead of its own paint, and exports
	 * leave it out. A guide group makes every element inside it a guide.
	 */
	isGuide?: boolean;
	/** Appearance stack. Preset refs are expanded at document entry points (see core/document/appearancePresets.ts). */
	filters?: FilterEntry[];
	/** Element transform. Applied at render time. */
	transform: ElementTransform;
	/** Grayscale mask applied to this element's rendered output. */
	mask?: ObjectMask | null;
}

/**
 * The shape a path draws: its segments, plus how a stroke's band varies along
 * them. A Path stores one; the renderer's geometry filters pass one along,
 * so a deformation keeps the band's profile and an outlining drops it.
 */
export interface PathGeometry {
	segments: CubicBezierSegment[];

	/**
	 * Length of the stroke this path was cut from that lies before this
	 * path's start, in path units. 0 or absent when this path starts where
	 * that stroke started.
	 *
	 * ## distanceStart / distanceEnd
	 *
	 * When a stroke is cut, each piece remembers how much of the stroke lay
	 * before it and after it. Both are lengths of the parts that are no
	 * longer in this path, so moving one of this path's points leaves them
	 * as they are. They are measured in this path's own coordinates, so
	 * whatever maps the whole path into other coordinates, a resize or a
	 * bake to world space, scales them with it (scaledDistanceRange).
	 *
	 * Example: a stroke 400 long with the part from 120 to 280 erased.
	 * - Piece 1 covers 0–120:   distanceStart absent, distanceEnd=280
	 * - Piece 2 covers 280–400: distanceStart=280,    distanceEnd absent
	 *
	 * distanceEnd is what was left of the stroke past this path's end. It is
	 * not where this path ends on the stroke: piece 1 ends at 120 and stores
	 * 280.
	 *
	 * Rules for brush rendering:
	 * - distanceStart > 0: the start is mid-stroke, so no ramp-in applies, and
	 *   a dab stroke continues the dab sequence of the stroke it was cut
	 *   from, as if distanceStart had been travelled already.
	 * - distanceEnd > 0: the end is mid-stroke, so no ramp-out applies.
	 * - This path's position within the whole stroke runs from
	 *   distanceStart / total to (distanceStart + length) / total, where
	 *   total = distanceStart + this path's length + distanceEnd.
	 */
	distanceStart?: number;
	/**
	 * Length of the stroke this path was cut from that lies past this path's
	 * end, in path units. 0 or absent when this path ends where that stroke
	 * ended.
	 * @see distanceStart
	 */
	distanceEnd?: number;

	/**
	 * Variable width profile for this stroke.
	 *
	 * Values are normalized by half of the width the brush draws at that point.
	 * The profile resizes the stroke itself: dab and ribbon strokes scale their
	 * stamp (the asymmetry shifts it along the normal), geometric strokes
	 * offset their outline. PenTool bakes the brush's size curves into it on
	 * commit, and StrokeWidthEditTool edits it by hand. The sum of both sides
	 * never goes below zero.
	 *
	 * Default when undefined or empty: full width on both sides.
	 */
	strokeWidths?: StrokeWidthPoint[];

	/**
	 * True when strokeWidths carries the brush's size-curve evaluation, baked
	 * at commit from the raw input's pressure/speed. Renderers then SKIP the
	 * size curves, so the profile alone decides the width. The stored brush
	 * settings stay untouched, so adopting this stroke's appearance (selection
	 * follow) keeps the live curves.
	 * Unset/false: strokeWidths composes multiplicatively on top of the live
	 * curve evaluation.
	 */
	strokeWidthsBaked?: boolean;

	/**
	 * Erased boundary of each side, as the part of the stroke that remains.
	 *
	 * Values are normalized by half of the drawn width, after strokeWidths has
	 * resized the stroke: 1 keeps the side intact, 0 erases it up to the
	 * centerline. The stroke is cut without resizing its stamp or texture.
	 * EraserTool writes it, and StrokeWidthEditTool edits it by hand.
	 *
	 * A point may keep a zero sum (erased to a hairline). An interval whose sum
	 * would go below zero is removed by splitting the path instead.
	 *
	 * Default when undefined or empty: nothing erased.
	 */
	strokeErasure?: StrokeWidthPoint[];
}

export interface Path extends ArtObject, PathGeometry {
	type: "path";
	segments: PathSegment[];
}

export interface Group extends ArtObject {
	type: "group";
	/** UIDs of the child elements (references into document.objects) */
	childIds: string[];
	collapsed?: boolean;
	/** ID of the element used as the clipping mask (must be one of childIds) */
	clipPathId?: string | null;
	/**
	 * When true, the blend modes of the children see only the children drawn
	 * before them in the group, never what is under the group.
	 * Default: false (undefined = not isolated)
	 */
	isolated?: boolean;
}

// --- Boolean Operation Types ---

export type BooleanOperation = "union" | "subtract" | "intersect" | "exclude";

export type PathUnionMode =
	| "union"
	| "intersection"
	| "difference"
	| "minus-back"
	| "xor";

export interface CompoundPathSource {
	id: string;
	op: BooleanOperation;
}

/**
 * CompoundPath - Non-destructive boolean operations on paths.
 * Each source has its own boolean operation. sources[0] is the base path (its op is ignored).
 * Operations are applied sequentially: result = base → sources[1].op → sources[2].op → ...
 */
export interface CompoundPath extends ArtObject {
	type: "compound-path";
	/** Source paths with per-source boolean operation. sources[0].op is ignored (base path). */
	sources: CompoundPathSource[];
}

// --- Blend Types ---

/** Spacing mode for blend intermediate steps. Applied per adjacent pair. */
export type BlendSpacing =
	| { type: "steps"; count: number }
	| { type: "distance"; spacing: number }
	| { type: "smooth" };

/**
 * Easing curve that remaps a blend pair's 0..1 progress. A custom curve is a
 * chain of cubic Bézier segments through its nodes.
 */
export type BlendEasing =
	| { type: "linear" | "ease-in" | "ease-out" | "ease-in-out" }
	| { type: "custom"; nodes: BlendEasingNode[] };

/**
 * A node of a custom blend easing curve, sorted by x. The first node sits at
 * (0, 0) and the last at (1, 1). Handles are offsets from the node; each
 * handle's x stays within the segment it shapes so the curve is a function of x.
 */
export interface BlendEasingNode {
	x: number;
	y: number;
	inX: number;
	inY: number;
	outX: number;
	outY: number;
}

/**
 * Blend - Non-destructive interpolation between multiple Path objects.
 * Generates intermediate shapes at render time; editing a source object
 * triggers automatic re-computation via cache fingerprint invalidation.
 *
 * Like Illustrator's Blend, the source objects (and an optional spine path)
 * are absorbed into the blend: removed from layer.elementIds but kept in
 * document.objects so they can be restored on release.
 */
export interface BlendObject extends ArtObject {
	type: "blend";
	/** Ordered element IDs to blend through (A→B→C→...). Min 2 entries. */
	objectIds: string[];
	/**
	 * Front-to-back paint order of the keys, as a permutation of objectIds. Only
	 * affects render stacking (each key is drawn with its trailing intermediates
	 * as one cell); the morph chain, positions and intermediate geometry come from
	 * objectIds and are unaffected. Absent means paint in objectIds order.
	 */
	renderOrder?: string[];
	/** Spacing mode. For "steps", count is applied per adjacent pair. */
	spacing: BlendSpacing;
	/** Easing of the intermediates' position and shape morph within each pair. */
	placementEasing: BlendEasing;
	/** Easing of the intermediates' filters and opacity within each pair. */
	appearanceEasing: BlendEasing;
	/**
	 * ID of the absorbed spine source path (kept in document.objects but removed
	 * from layer.elementIds, like a group's clipPathId). Intermediate centers are
	 * distributed along this path; it is edited through the normal path tools and
	 * restored to the layer on release.
	 */
	spineSourceId?: string;
	/**
	 * When true, intermediate objects rotate to follow the spine tangent. Key
	 * objects always stay upright regardless of this flag. Defaults to false.
	 */
	tiltToSpine?: boolean;
}

// --- Repeat Types ---

/** Repeat arrangement mode (mirrors Illustrator's Repeat: Grid / Radial / Mirror). */
export type RepeatMode = "grid" | "radial" | "mirror";

/** The axes a grid repeat mirrors its copies across. */
export type RepeatFlip = "horizontal" | "vertical" | "both";

/**
 * Rectangular grid that fills a region with copies. The row/column COUNT is
 * derived from the region size and spacing (`cols = floor(width / spacingX) + 1`),
 * so resizing the region reflows the copies. The region extends right and down
 * from the source (top-left).
 */
export interface RepeatGridParams {
	/** Fill-region width in world units (source authored space); >= 0. */
	width: number;
	/** Fill-region height in world units (source authored space); >= 0. */
	height: number;
	/** Horizontal gap between adjacent instance centers, in world units. */
	spacingX: number;
	/** Vertical gap between adjacent instance centers, in world units. */
	spacingY: number;
	/**
	 * Brick offset: odd rows are shifted horizontally by this amount (world
	 * units). 0 = aligned columns, spacingX/2 = classic half-brick. Default 0.
	 */
	offsetX?: number;
	/** Brick offset: odd columns are shifted vertically by this amount (world
	 *  units, downward positive). Default 0. */
	offsetY?: number;
	/** How every other row is mirrored, about each copy's own center. Default: none. */
	rowFlip?: RepeatFlip;
	/** How every other column is mirrored, about each copy's own center. Default: none. */
	columnFlip?: RepeatFlip;
}

/** Copies arranged evenly around a pivot point. */
export interface RepeatRadialParams {
	/** Total number of instances around the ring (>= 1, includes the original). */
	count: number;
	/** Distance from the source center to the pivot, in world units. */
	radius: number;
	/** Angle of the first instance, in radians. */
	startAngle: number;
	/**
	 * Total angular span the instances cover, in radians. 2*PI spreads them over a
	 * full circle (last instance does not overlap the first); a smaller value packs
	 * them into an arc.
	 */
	sweep: number;
	/**
	 * When true each copy is a rigid rotation about the pivot (it faces outward,
	 * like Illustrator). When false copies keep their upright orientation and only
	 * their position rotates around the ring.
	 */
	rotateInstances: boolean;
}

/** Source plus a single reflected copy across an axis. */
export interface RepeatMirrorParams {
	/** Orientation of the mirror axis, in radians. */
	axisAngle: number;
	/**
	 * Signed distance from the source center to the mirror axis along the axis
	 * normal, in world units. 0 places the axis through the source center.
	 */
	offset: number;
}

/**
 * Repeat - Non-destructive replication of source artwork, like Illustrator's
 * Repeat. The source elements are absorbed (removed from layer.elementIds but
 * kept in document.objects, like a blend's keys) and re-rendered once per
 * computed instance. All three arrangements are stored so switching mode keeps
 * each mode's settings; only `mode` selects which one is active.
 */
export interface RepeatObject extends ArtObject {
	type: "repeat";
	/** Absorbed source element IDs, rendered as one unit per instance. Min 1. */
	sourceIds: string[];
	mode: RepeatMode;
	grid: RepeatGridParams;
	radial: RepeatRadialParams;
	mirror: RepeatMirrorParams;
}

export interface ImageObject extends ArtObject {
	type: "image";
	/** Reference to a DocumentResource.uid */
	resourceUid: string;
	/** World coordinate (center X) */
	x: number;
	/** World coordinate (center Y) */
	y: number;
	/** Render width */
	width: number;
	/** Render height */
	height: number;
	/**
	 * Free-transform vertex data: the image's four corners in the same space as
	 * the x/y/width/height rectangle, ordered TL, TR, BR, BL. Absent = the
	 * plain rectangle. The renderer maps the texture onto this quad with a
	 * perspective-correct blit, so the corners behave as editable vertices.
	 */
	corners?: [Vec2, Vec2, Vec2, Vec2];
	/**
	 * Per-corner fillet radius in local image units, ordered TL, TR, BR, BL.
	 * Absent = no rounding (all 0). Clamped at render/geometry time.
	 */
	cornerRadius?: [number, number, number, number];
	/**
	 * Per-corner superellipse exponent k, ordered TL, TR, BR, BL.
	 * k=2: circular arc (default), k=1: bevel, k<1: concave notch, k>2: squircle.
	 * Only effective where the corresponding cornerRadius > 0.
	 */
	cornerSuperellipseN?: [number, number, number, number];
}

// --- Text Types ---

/**
 * Font source
 * Names the font loader that resolves the font and the font within it
 */
export interface FontSource {
	/** `FontLoader.id` of the loader that resolves `fontId`. */
	loaderId: string;
	/** Loader-defined font identifier, e.g. a Google family or a PostScript name. */
	fontId: string;
}

/**
 * Text style
 * Style settings applied to each TextRun
 */
export interface TextStyle {
	fontFamily: string;
	/**
	 * The face text is drawn with. An italic or bold face is chosen by naming
	 * that face here; no other field slants or thickens the glyphs.
	 */
	fontSource: FontSource;
	fontSize: number; // px
	/** The wght coordinate of a variable font. A face without a wght axis draws at its own weight. */
	fontWeight: number;
	/**
	 * Explicit variable coordinates other than wght, which fontWeight holds.
	 * A variable font's italic is its ital coordinate here.
	 */
	fontVariationSettings?: Record<string, number>;
	fill: FillColor | null;
	stroke?: StrokeColor | null;
	strokeWidth?: number;
	underline: boolean;
	strikethrough: boolean;
	letterSpacing: number; // in em (0 = default)
	lineHeight?: number; // line height multiplier (1.0 = 100%)
	baselineShift: number; // px (superscript / subscript)
	/** Tate-chu-yoko: fit this run's text into a single character cell, kept horizontal within vertical writing */
	tateChuYoko?: boolean;
	/**
	 * How vertical writing sets the characters: "upright" stands every one,
	 * "mixed" lays proportional ones such as Latin on their side, as CSS
	 * text-orientation: mixed does. Default: "upright".
	 */
	textOrientation?: "upright" | "mixed";
	openTypeFeatures?: Record<string, boolean>;
}

/**
 * Per-character adjustment
 * Adjusts kerning, size and so on per character
 */
export interface CharOverride {
	charIndex: number;
	kerningAdjust?: number; // in em
	sizeMultiplier?: number; // 1.0 = 100%
	/**
	 * Per-char width of the character as it stands in the element, which also
	 * stretches its advance across a horizontal line. 1.0 = 100%
	 */
	scaleX?: number;
	/**
	 * Per-char height of the character as it stands in the element, which also
	 * stretches its advance down a vertical line. A character laid on its side
	 * in vertical writing stretches its width by this. 1.0 = 100%
	 */
	scaleY?: number;
	baselineShift?: number; // px
	rotation?: number; // degrees
	/** Per-char horizontal shear angle in degrees (x sheared proportional to y) — touch-type skew */
	skewX?: number;
	/** Per-char vertical shear angle in degrees (y sheared proportional to x) — touch-type skew */
	skewY?: number;
	/** Per-char visual offset (px, element-local axes, Y-up) — touch-type move */
	offsetX?: number;
	offsetY?: number;
}

/**
 * Text run
 * A contiguous span of text sharing the same style
 */
export interface TextRun {
	text: string;
	style: TextStyle;
	charOverrides?: CharOverride[];
}

/**
 * Text paragraph
 */
export interface TextParagraph {
	runs: TextRun[];
	alignment: "left" | "center" | "right" | "justify";
	lineHeight: number; // 1.0 = 100%
	indent: number; // first-line indent (px)
	spacing: {
		before: number; // space before the paragraph
		after: number; // space after the paragraph
	};
}

/**
 * Text content
 * An array of paragraphs
 */
export interface TextContent {
	paragraphs: TextParagraph[];
	charOverrides?: CharOverride[]; // per-character adjustments
}

/**
 * Text layout settings
 */
export interface TextLayout {
	writingMode: "horizontal-tb" | "vertical-rl" | "vertical-lr";
	boxWidth: number | "auto";
	boxHeight: number | "auto";
	overflow: "visible" | "hidden" | "ellipsis";
	wordWrap: boolean;
}

interface TextAxisBindingBase {
	/** ID of the Path element used as the axis */
	pathObjectId: string;
}

/** Placement along an open path (text on path) */
export interface TextOnPathBinding extends TextAxisBindingBase {
	mode: "onPath";
	startOffset: number; // 0.0-1.0
	offset?: number; // additional offset (px)
	alignment: "left" | "center" | "right";
	offsetDistance: number; // px (positive = outward, negative = inward)
	orientation: "upright" | "rotate";
}

/** Flowing text inside a closed path (area text) */
interface TextInShapeBinding extends TextAxisBindingBase {
	mode: "inShape";
	/** Inset from the inner edge of the shape (px) */
	inset?: number;
}

export type TextAxisBinding = TextOnPathBinding | TextInShapeBinding;

interface TextFlow {
	/** ID of the TextElement that overflowing text flows into */
	nextTextElementId?: string;
}

/**
 * Text element
 */
export interface TextElement extends ArtObject {
	type: "text";
	/** World coordinates */
	x: number;
	y: number;
	content: TextContent;
	/** Default style (applied where a Run does not override it) */
	defaultStyle: TextStyle;
	layout: TextLayout;
	axisBinding?: TextAxisBinding;
	/** Link of the flow chain (only the head element holds content) */
	flow?: TextFlow;
	/** ID of the element used as the clipping path */
	clipPathId?: string | null;
}

// --- Mesh Art Object ---

/**
 * Vertex used by MeshArtObject's geometric mesh. Stores position and per-edge
 * control handles only — no color information. Color for mesh-based fills is
 * stored independently inside MeshGradient.
 */
export interface MeshGeometryVertex {
	/** Local X coordinate in the parent MeshArtObject's local space. */
	x: number;
	/** Local Y coordinate in the parent MeshArtObject's local space. */
	y: number;
	/**
	 * Undeformed source-space position. Fixed when the vertex is created
	 * (cage creation or face subdivision) and never edited afterward — the
	 * warp maps source space onto the current vertex/handle geometry.
	 */
	src: { x: number; y: number };
	/**
	 * Per-neighbor cubic Bézier control handle.
	 *
	 * Key = neighbor vertex's index within the same mesh.
	 * Value = the control point coordinate on *this* vertex's side of the edge.
	 *
	 * Each adjacent edge becomes a cubic Bézier curve:
	 *   P0 (this vertex) → CP0 (this entry) → CP1 (neighbor's handles[this])
	 *   → P3 (neighbor vertex)
	 *
	 * Missing entries default to linear interpolation (1/3 and 2/3 along the
	 * straight line).
	 */
	handles: Record<number, { x: number; y: number }>;
	/** When true, the vertex is skipped during face rendering but remains addressable for edits. */
	hidden?: boolean;
	/**
	 * Derived-mode source for this vertex's position along a parent edge.
	 * Set when the vertex was introduced by face subdivision.
	 */
	positionSource?: { edgeVerts: number[]; t: number };
	/** Mesh-topology source recorded by face subdivision (mirrors positionSource). */
	meshSource?: { edgeVerts: number[]; t: number };
	/** Shared identifier for vertices that were created together by a single split operation. */
	splitLineId?: number;
	/** Identifier of the subdivision operation that introduced this vertex. */
	subdivisionId?: number;
	/** Pre-subdivision topology snapshot recorded on the split's center vertex. */
	subdivisionSource?: {
		id: number;
		vertexCount: number;
		faces: MeshFace[];
	};
}

/**
 * Mesh warp container — holds child elements (like Group) and deforms them
 * non-destructively at render time through a Coons-patch cage. Child data is
 * never modified; every child geometry point is mapped "source space → cage"
 * via the cage's current vertex/handle positions.
 *
 * ## Coordinate space
 * Cage vertices live in the container's local space, which is the same space
 * the children's coordinates are expressed in (no 0..width normalization).
 * `transform` composes on top like a Group's.
 *
 * ## Source space
 * Each vertex carries `src` — its undeformed position, fixed at creation or
 * subdivision. Since the initial cage is one rectangle and subdivision cuts
 * at constant u/v, every face's source image is an axis-aligned rectangle
 * (see `utils/geometry/meshWarp.ts`).
 */
export interface MeshArtObject extends ArtObject {
	type: "mesh";
	/** UIDs of the child elements (references into document.objects). */
	childIds: string[];
	/** Cage vertices, positioned in local space. */
	vertices: MeshGeometryVertex[];
	/** Faces referencing the vertex array by index (quad only). */
	faces: MeshFace[];
	/**
	 * Set on a mesh built from a shape: releasing it rebuilds the cage's outer
	 * boundary as a path, so the shape comes back with the cage edits.
	 */
	outlineOnRelease?: boolean;
}

// --- 3D Types (Scene3D subsystem) ---
// World unit: 1 unit = 1 meter (matches the VRM / glTF convention).

export type Vec2 = [x: number, y: number];
export type Vec3 = [x: number, y: number, z: number];

/** Quaternion, [x, y, z, w]. */
export type Quat = [x: number, y: number, z: number, w: number];

export interface Transform3D {
	position: Vec3;
	rotation: Quat;
	scale: Vec3;
}

/**
 * Pose stored relative to the rest pose, as a sparse dictionary keyed by
 * VRM normalized bone name. Normalized poses are T-pose relative, so a pose
 * can be transplanted between different VRM models.
 */
export interface VRMPoseData {
	bones: Record<string, Quat>;
	hipsPosition?: Vec3;
}

export type Scene3DPrimitiveShape =
	| "box"
	| "sphere"
	| "cylinder"
	| "cone"
	| "plane";

/**
 * A node inside a shared 3D scene definition. The `kind` union is open by
 * design so future node kinds (e.g. "mesh" referencing an EmbeddedFile) can
 * be added without restructuring.
 */
export type Scene3DNode =
	| {
			id: string;
			kind: "primitive";
			shape: Scene3DPrimitiveShape;
			transform: Transform3D;
			/** Shape-specific size overrides (meters). Defaults applied per shape. */
			params?: Record<string, number>;
	  }
	| {
			id: string;
			kind: "figure";
			/** DocumentResource.uid referencing a VRM binary. */
			resourceUid: string;
			transform: Transform3D;
			pose: VRMPoseData;
	  }
	| {
			id: string;
			kind: "mesh";
			/** DocumentResource.uid referencing a static glTF binary (.glb). */
			resourceUid: string;
			transform: Transform3D;
	  };

/**
 * Document-level shared 3D scene definition. Scene3DElements reference a
 * scene by id and carry their own camera, so one scene can appear in
 * multiple panels from different angles.
 */
export interface Scene3DDef {
	id: string;
	name?: string;
	nodes: Scene3DNode[];
}

export interface Scene3DCamera {
	projection: "perspective" | "orthographic";
	position: Vec3;
	target: Vec3;
	up?: Vec3;
	/** Vertical field of view in degrees (perspective projection). */
	fovDeg: number;
	/** Visible world height in meters (orthographic projection). */
	orthoHeight?: number;
}

/** Parameters for the depth/normal edge-detection lineart post-process. */
export interface Lineart3DParams {
	lineWidthPx: number;
	depthEdgeThreshold: number;
	normalEdgeThreshold: number;
	creaseAngleDeg: number;
	color?: Color;
}

/**
 * A 2D placement rectangle showing a rendered view of a shared 3D scene.
 * From the 2D pipeline's perspective this behaves like an ImageObject —
 * the 3D subsystem renders the scene into a texture off the main pipeline.
 */
export interface Scene3DElement extends ArtObject {
	type: "scene3d";
	/** Document.scenes3d key of the scene this element renders. */
	sceneId: string;
	/** Per-element camera (one scene, many cameras). */
	camera: Scene3DCamera;
	/** World coordinate (center X) */
	x: number;
	/** World coordinate (center Y) */
	y: number;
	/** Render width */
	width: number;
	/** Render height */
	height: number;
	displayMode: "lineart" | "flat";
	lineart?: Lineart3DParams;
	/** Direction toward the shadow-casting key light (world space). Absent =
	 *  the service default. Objects always ground themselves via an invisible
	 *  shadow catcher; this only steers the shadow direction. */
	lightDir?: Vec3;
	/** Include this scene in image export. Absent/false = excluded (3D scenes
	 *  are draft/atari references and stay out of exports by default). */
	includeInExport?: boolean;
}

/**
 * An element that the host defines. Its picture and its tool come from the
 * `CustomElementDefinition` registered for `customType`. Without one the
 * element stays in the document and draws nothing.
 */
export interface CustomElement extends ArtObject {
	type: "custom";
	/** `CustomElementDefinition.type` of the definition that draws it. */
	customType: string;
	/** World coordinate (center X) */
	x: number;
	/** World coordinate (center Y) */
	y: number;
	width: number;
	height: number;
	/**
	 * JSON values that only the definition reads. Each top-level key syncs on
	 * its own, so peers that change different keys keep both changes.
	 */
	data: Record<string, unknown>;
	/** Uids of the files in `Document.resources` that the element uses. */
	resourceUids?: string[];
	/** Leaves the element out of exports. */
	excludeFromExport?: boolean;
}

// --- Document Resource Types ---

export interface EmbeddedFile {
	uid: string;
	type: "file";
	name: string;
	mimeType: string;
	hash: string; // SHA-256 hash (used for deduplication)
	bin: Uint8Array;
}

export interface LinkedFile {
	uid: string;
	type: "linked";
	name: string;
	mimeType: string;
	hash: string; // SHA-256 hash (used for deduplication)
	bin: Uint8Array;
	/**
	 * Where the bytes were read from, when the host app keeps the file linked
	 * to its origin. Relative paths start at the folder of the document file
	 * and use `/` separators.
	 */
	sourcePath: string;
}

export interface ExternalProvidedFile<T = unknown> {
	uid: string;
	type: "external";
	name: string;
	providerId: string;
	data: T;
}

export type BinaryDocumentResource = EmbeddedFile | LinkedFile;

export type DocumentResource<T = unknown> =
	| EmbeddedFile
	| LinkedFile
	| ExternalProvidedFile<T>;

export function isBinaryResource<T extends { readonly type: string }>(
	resource: T,
): resource is Extract<T, { readonly type: "file" | "linked" }> {
	return resource.type === "file" || resource.type === "linked";
}

// --- Brush Types ---
// Brush rendering settings. Image tips, ribbons, and paper grain reference
// binary entries in Document.resources via BrushArtSource ({ kind: "file", resourceUid })
// or vector entries in Document.defs ({ kind: "def", defId }). Built-in brush and
// paper textures use fixed UIDs and are auto-initialized on project creation.

/** Fixed UIDs for built-in brush textures */
export const BUILTIN_BRUSH_IDS = {
	svg: "builtin-brush-svg",
	hardCircle: "builtin-brush-hard-circle",
	softCircle: "builtin-brush-soft-circle",
	pencil: "builtin-brush-pencil",
	airbrush: "builtin-brush-airbrush",
	calligraphy: "builtin-brush-calligraphy",
	bacon: "builtin-brush-bacon",
	grainy: "builtin-brush-grainy",
} as const;

export type BuiltinBrushId =
	(typeof BUILTIN_BRUSH_IDS)[keyof typeof BUILTIN_BRUSH_IDS];

/** Built-in paper grain textures (GrainConfig.source), seeded alongside the
 *  brush textures so a fresh document can use them without an import. */
export const BUILTIN_PAPER_IDS = {
	finePaper: "builtin-paper-fine",
	coarsePaper: "builtin-paper-coarse",
} as const;

/**
 * Uids of the built-in brush and paper textures. Every document holds them,
 * so brush settings can pick them whether or not anything uses them yet.
 */
export const BUILTIN_TEXTURE_RESOURCE_UIDS: readonly string[] = [
	...Object.values(BUILTIN_BRUSH_IDS).filter(
		(id) => id !== BUILTIN_BRUSH_IDS.svg,
	),
	...Object.values(BUILTIN_PAPER_IDS),
];

// Stamp rotation mode
// - none: No rotation (fixed at 0)
// - tangent: Rotate along path tangent direction
// - random: Random rotation per stamp instance
export type StampRotation = "none" | "tangent" | "random";

/**
 * Brush texture color processing mode.
 * - tinting: Use texture luminance as alpha, apply brush color (existing behavior)
 * - color: Use texture RGB as-is, texture alpha controls transparency
 */
export type BrushColorMode = "tinting" | "color";

export type LineCap = "butt" | "round" | "square";
export type LineJoin = "miter" | "round" | "bevel";

/** Where the stroke band sits relative to the path. */
export type StrokeAlign = "center" | "inside" | "outside";

/**
 * Geometric stroke expansion settings.
 * Only effective when the brush engine is geometric (`engine === "geometric"`).
 * Ignored for dab and ribbon brushes.
 */
export interface BrushStroking {
	lineCap: LineCap;
	lineJoin: LineJoin;
	miterLimit: number;
	/**
	 * Stroke placement on closed subpaths. Absent means "center", so documents
	 * written before this setting existed keep their look. Open subpaths have
	 * no inside, and always render centered.
	 */
	align?: StrokeAlign;
	dashArray?: readonly number[];
	dashOffset?: number;
}

/** Brush art source: raster (DocumentResource UID) or vector (defs entry). */
export type BrushArtSource =
	| { kind: "file"; resourceUid: string }
	| { kind: "def"; defId: string };

/**
 * Small edits callers make without holding the whole brush: the base size,
 * the dash, and swapping the tip's texture. Everything with a
 * curve behind it goes through a complete BrushSettings instead.
 */
export type BrushSettingsPatch = {
	size?: number;
	stroking?: BrushStroking;
	/** Replaces the tip's own texture, keeping its variants. */
	tipSource?: BrushArtSource;
	colorMode?: BrushColorMode;
};

/** Whether a brush uses geometric stroke expansion instead of stamp-based rendering. */
export function isGeometricBrush(settings: BrushSettings): boolean {
	return settings.engine === "geometric";
}

export type BrushPresetCategory =
	| "pen"
	| "airbrush"
	| "watercolor"
	| "calligraphy"
	| "effect";

export interface BrushPreset {
	uid: string;
	name: string;
	/** Optional shelf grouping for builtin presets. */
	category?: BrushPresetCategory;
	/** Brush settings applied when selecting this preset */
	settings: BrushSettings;
}

/** Document-level reusable appearance stack. Holds only concrete filters (no nested refs). */
export interface AppearancePreset {
	uid: string;
	name: string;
	filters: Filter[];
}

// --- Brush Engine v2 Types ---

/**
 * Inputs of the brush curve matrix. All values are normalized to 0..1 before
 * curve evaluation (angular inputs are wrapped into 0..1; accel is computed
 * once per dab by the CPU input sampler and shared with the dab layout).
 */
export type BrushInputId =
	| "pressure"
	| "speedFine"
	| "speedGross"
	| "accel"
	| "tiltMagnitude"
	| "tiltAzimuth"
	| "twist"
	| "direction"
	| "strokeT"
	| "fade"
	| "distance"
	| "randomPerDab"
	| "randomPerStroke";

/** Curve-modulatable brush properties. Domains/ranges live in brush/properties.ts. */
export type BrushPropertyId =
	| "size"
	| "ratio"
	| "angle"
	| "flow"
	| "spacing"
	| "scatterOffset"
	| "scatterAlong"
	| "hueShift"
	| "satShift"
	| "valShift"
	| "grainStrength"
	| "hardness"
	| "bristleContact"
	| "colorRate"
	| "alphaRate"
	| "smudgeLength"
	| "dabsPerSecond"
	| "wetness"
	| "directionality"
	| "grainAmount"
	| "absorption"
	| "granulation"
	| "bleedSoftness"
	| "edgeDarkening"
	| "edgeRoughness";

/** One input-to-property connection: a piecewise linear curve (max 16 points). */
export interface BrushCurve {
	input: BrushInputId;
	points: [number, number][];
}

/** Base value plus optional modulation curves. Evaluation: brush/curves.ts. */
export interface BrushPropertyConfig {
	base: number;
	curves?: BrushCurve[];
}

export type BrushEngineKind = "dab" | "ribbon" | "geometric";

export type BrushTipConfig =
	| {
			kind: "procedural";
			/** Falloff hardness 0..1 (2-segment MyPaint falloff baked into a LUT). */
			hardness: number;
			/** Optional custom falloff curve (Krita curve-circle style). */
			softnessCurve?: [number, number][];
			angleMode: "fixed" | "tangent";
	  }
	| {
			kind: "image";
			sources: BrushArtSource[];
			selection: "sequence" | "random";
			startSource?: BrushArtSource;
			endSource?: BrushArtSource;
			angleMode: "fixed" | "tangent";
	  };

/** Ribbon engine (art/pattern) configuration. */
export interface RibbonConfig {
	source: BrushArtSource;
	uvMode: "repeat" | "stretch";
	tileScale: number;
	tileSpacing: number;
	uvOffset?: number;
	flipU?: boolean;
	flipV?: boolean;
}

/** Paper grain applied per dab with canvas-locked UVs. */
export interface GrainConfig {
	source: BrushArtSource;
	/** Grain UV scale in world units. */
	scale: number;
	mode: "multiply" | "subtract";
	randomOffsetPerStroke: boolean;
}

/**
 * Splits the dab into bristle streaks running along the stroke. Each bristle
 * has its own length, and the `bristleContact` property decides how short a
 * bristle may be and still reach the canvas.
 */
export interface BristleConfig {
	/** Number of bristles across the dab. */
	count: number;
}

/** CSP-style watercolor edge. Stroke-level; ignored while wet.enabled (exclusive). */
export interface WetEdgeConfig {
	width: number;
	intensity: number;
	darkening: number;
	blur: number;
}

/**
 * Color mixing (dulling sample). Enablement is the explicit boolean only —
 * presence of this object does NOT enable mixing. Modulatable bases
 * (colorRate/alphaRate/smudgeLength) live in `properties`.
 */
export interface MixingConfig {
	enabled: boolean;
	mode: "dulling";
	sampleRadius: number;
	/** Sample position offset, -2..2. A positive value trails the dab along
	 *  the stroke direction. */
	sampleTrail: number;
	/** 0 = vivid (OkLCH), 1 = muted (OkLAB). */
	blendStyle: number;
}

/**
 * Wet layer stroke-level config. The 8 modulatable wet parameters live in
 * `properties`; `enabled` is the only activation gate (never inferred from
 * property values or curves).
 */
export interface WetConfig {
	enabled: boolean;
	/** Bleed radius as a ratio of size. Decides the sim domain allocation. */
	bleedRadius: number;
	/** Pigment density to visible alpha conversion strength (composite time). */
	pigmentLoad: number;
	/** Grain noise UV frequency in world units. */
	grainScale: number;
	/** How far each texel's pigment is displaced when the layer is composited,
	 *  as a ratio of the brush radius. Shuffling texels is what scatters the
	 *  paint into grain; moving whole dabs cannot. */
	scatter?: number;
}

/**
 * Backdrop blur stroke-level config. The stroke's dab coverage masks a
 * Gaussian blur of the composite below it; the brush lays down no colour.
 * `enabled` is the only activation gate.
 */
export interface BackdropBlurConfig {
	enabled: boolean;
	/** Blur radius as a ratio of the brush size. */
	radius: number;
}

/**
 * Non-modulated settings that feed input computation itself. These must not
 * be curve targets (a speed curve wired into speedRef would recurse).
 * Undefined fields mean "auto/engine default"; speedRef defaults to
 * DEFAULT_SPEED_REF (4.0 CSS px/ms, converted by PenTool via 4.0 / zoom).
 */
export interface InputDynamicsConfig {
	speedRef?: number;
	speedFineTau?: number;
	speedGrossTau?: number;
	directionFilter?: number;
}

/**
 * Brush settings v2: curve-matrix based engine settings. See
 * .claude/memos/new-brush-engine.md for the full design.
 */
export interface BrushSettings {
	version: 2;
	engine: BrushEngineKind;
	/** Stroke-level opacity cap (wash composite). Base value only, no curves. */
	strokeOpacity: number;
	paintMode: "buildup" | "wash";
	properties: Partial<Record<BrushPropertyId, BrushPropertyConfig>>;
	/** Dab engine tip. Absent for ribbon/geometric engines. */
	tip?: BrushTipConfig;
	ribbon?: RibbonConfig;
	stroking?: BrushStroking;
	grain?: GrainConfig;
	bristle?: BristleConfig;
	wetEdge?: WetEdgeConfig;
	mixing?: MixingConfig;
	wet?: WetConfig;
	backdropBlur?: BackdropBlurConfig;
	inputDynamics?: InputDynamicsConfig;
	randomSeed: number;
	colorMode?: BrushColorMode;
}

// --- Artboard Types ---

/**
 * Bleed margin on each side of an artboard, in world units. The sides are
 * the ones seen on screen: `top` lies toward +Y in world space.
 */
export interface BleedMargins {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export const BLEED_SIDES = ["top", "right", "bottom", "left"] as const;

export const NO_BLEED: Readonly<BleedMargins> = Object.freeze({
	top: 0,
	right: 0,
	bottom: 0,
	left: 0,
});

export interface Artboard {
	id: string;
	name: string;
	/** Center X position in world coordinates */
	x: number;
	/** Center Y position in world coordinates */
	y: number;
	/** Width in world units */
	width: number;
	/** Height in world units */
	height: number;
	/** Background color (default: white) */
	backgroundColor?: RGBColor;
	/** Bleed margins in place of the document's. Absent = the document's. */
	bleed?: BleedMargins;
}

// --- Utility Functions ---

/**
 * Generate entity id
 * @param prefix id prefix (auto `-` suffixing)
 */
export function generateUid(prefix?: string, size: number = 30) {
	const id = nanoid(size);
	prefix = prefix ? `${prefix}-` : "";
	return `${prefix}${id}`;
}

/**
 * Get bounding box for an artboard
 */
export function getArtboardBounds(artboard: Artboard): BoundingBox {
	const halfW = artboard.width / 2;
	const halfH = artboard.height / 2;
	return {
		minX: artboard.x - halfW,
		minY: artboard.y - halfH,
		maxX: artboard.x + halfW,
		maxY: artboard.y + halfH,
		width: artboard.width,
		height: artboard.height,
	};
}

/** Whether a value holds a finite, non-negative bleed margin for every side. */
export function isBleedMargins(value: unknown): value is BleedMargins {
	if (typeof value !== "object" || value === null) return false;
	return BLEED_SIDES.every((side) => {
		const margin = (value as Record<string, unknown>)[side];
		return typeof margin === "number" && Number.isFinite(margin) && margin >= 0;
	});
}

/** Bleed margins of an artboard: its own, or else the document's. */
export function resolveArtboardBleed(
	artboard: Artboard,
	documentBleed: BleedMargins | undefined,
): BleedMargins {
	// An artboard arrives from files and peers unchecked, so a malformed bleed is treated as absent.
	if (isBleedMargins(artboard.bleed)) return artboard.bleed;
	return documentBleed ?? NO_BLEED;
}

/** The artboard grown on each side by its bleed margin; the same object when it has none. */
export function expandArtboardToBleed(
	artboard: Artboard,
	documentBleed: BleedMargins | undefined,
): Artboard {
	const { top, right, bottom, left } = resolveArtboardBleed(
		artboard,
		documentBleed,
	);
	if (top === 0 && right === 0 && bottom === 0 && left === 0) return artboard;
	return {
		...artboard,
		x: artboard.x + (right - left) / 2,
		y: artboard.y + (top - bottom) / 2,
		width: artboard.width + left + right,
		height: artboard.height + top + bottom,
	};
}

// --- Type Guards ---

/** Generic so a readonly snapshot of a layer node narrows the same way. */
export function isLayer<T extends Pick<LayerNode, "type">>(
	node: T,
): node is T & { type: "layer" } {
	return node.type === "layer";
}

/** Generic so a readonly snapshot of a layer node narrows the same way. */
export function isLayerFolder<T extends Pick<LayerNode, "type">>(
	node: T,
): node is T & { type: "folder" } {
	return node.type === "folder";
}

export function isPath(element: AnyArtObject): element is Path {
	return element.type === "path";
}

export function isGroup(element: AnyArtObject): element is Group {
	return element.type === "group";
}

export function hasGroupAppearances(group: Group): boolean {
	return (
		group.filters?.some(
			(f) =>
				!isAppearancePresetRef(f) &&
				(f.processor === "fill" || f.processor === "stroke") &&
				f.enabled !== false,
		) ?? false
	);
}

export function isCompoundPath(element: AnyArtObject): element is CompoundPath {
	return element.type === "compound-path";
}

export function isBlend(element: AnyArtObject): element is BlendObject {
	return element.type === "blend";
}

export function isRepeat(element: AnyArtObject): element is RepeatObject {
	return element.type === "repeat";
}

/** Type guard for container elements that hold child element IDs (Group, CompoundPath, Blend, Repeat, or Mesh). */
export function isContainer(
	element: AnyArtObject,
): element is
	| Group
	| CompoundPath
	| BlendObject
	| RepeatObject
	| MeshArtObject {
	return (
		element.type === "group" ||
		element.type === "compound-path" ||
		element.type === "blend" ||
		element.type === "repeat" ||
		element.type === "mesh"
	);
}

/** Return the child element IDs for a container, or null for non-containers. */
/**
 * Returns the IDs of child elements held by a container-like entity, or null if
 * the input is not a container. Accepts ArtObjects (group / compound-path /
 * blend) and DefEntry (rootElementIds). Centralizing this lets SpatialIndex /
 * GC / change-delta route def-internal elements through the same parent-mapping
 * code path as Blend.
 */
export function getContainerChildIds(
	element: AnyArtObject | DefEntry,
): string[] | null {
	// DefEntry has no `type` field; detect by presence of rootElementIds.
	if ("rootElementIds" in element) return element.rootElementIds;
	if (isGroup(element)) return element.childIds;
	if (isCompoundPath(element)) return element.sources.map((s) => s.id);
	if (isBlend(element)) {
		return element.spineSourceId
			? [...element.objectIds, element.spineSourceId]
			: element.objectIds;
	}
	if (isRepeat(element)) return element.sourceIds;
	if (isMesh(element)) return element.childIds;
	return null;
}

export function isText(element: AnyArtObject): element is TextElement {
	return element.type === "text";
}

export function isMesh(element: AnyArtObject): element is MeshArtObject {
	return element.type === "mesh";
}

export function isScene3D(element: AnyArtObject): element is Scene3DElement {
	return element.type === "scene3d";
}

export function isCustomElement(
	element: AnyArtObject,
): element is CustomElement {
	return element.type === "custom";
}

// --- FillColor type guards ---

export function isSolidColor(fill: FillColor): fill is SolidColor {
	return fill.type === "solid";
}

export function isLinearGradient(fill: FillColor): fill is LinearGradient {
	return fill.type === "linear";
}

export function isRadialGradient(fill: FillColor): fill is RadialGradient {
	return fill.type === "radial";
}

export function isFreeGradient(fill: FillColor): fill is FreeGradient {
	return fill.type === "free";
}

export function isMeshGradient(fill: FillColor): fill is MeshGradient {
	return fill.type === "mesh";
}

/**
 * Whether a fill appearance contributes any visible pixels: enabled, has
 * appearance opacity, and its color is not fully transparent. Pattern fills
 * are treated as visible (their pixels are not statically known).
 */
export function isVisibleFill(appearance: FillAppearance): boolean {
	if (appearance.enabled === false) return false;
	if (appearance.opacity <= 0) return false;

	const fill = appearance.paramData.params.fill;
	switch (fill.type) {
		case "solid":
			return colorToRawRGBA(fill.color).a > 0;
		case "linear":
		case "radial":
			return fill.stops.some((s) => colorToRawRGBA(s.color).a > 0);
		case "free":
			return fill.stops.some((s) => colorToRawRGBA(s.color).a > 0);
		case "mesh":
			return fill.vertices.some((v) => colorToRawRGBA(v.color).a > 0);
		case "pattern":
			return true;
	}
}

/**
 * Whether a stroke appearance produces any visible pixels: opaque enough,
 * non-transparent solid color (non-solid paints are treated as visible),
 * and a non-zero brush width.
 */
export function isVisibleStroke(appearance: StrokeAppearance): boolean {
	if ((appearance.opacity ?? 1) <= 0) return false;
	const params = appearance.paramData.params;
	if (
		params.strokeColor.type === "solid" &&
		colorToRawRGBA(params.strokeColor.color).a <= 0
	) {
		return false;
	}
	if (!params.brushSettings) return true;
	return (params.brushSettings.properties.size?.base ?? 1) > 0;
}

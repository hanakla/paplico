/**
 * Shared type definitions, constants, and callback types for the CanvasLayer
 * module family.  All sub-modules (Elements, Composite, Offscreen, Cache)
 * import from this file instead of from each other, preventing circular
 * imports.
 */

import type { EditingScope } from "../../document/editingScope";
import type {
	AnyArtObject,
	BlendMode,
	BoundingBox,
	CompositionMode,
	DocumentResource,
	ElementTransform,
	Filter,
	Group,
	Scene3DCamera,
	Viewport,
} from "../../schema";
import type {
	TextGlyphPath,
	TextRenderer,
} from "../../typography/TextRenderer";
import type {
	LocalBoundsCache,
	WorldBoundsCache,
} from "../../utils/geometry/elementBounds";
import type { LocalBBox, WorldBBox } from "../../utils/geometry/primitives/box";
import type { StructuredView } from "../../utils/wgpu-utils";
import type { GradientTextureGenerator } from "../generators/GradientTextureGenerator";
import type { MeshGradientTextureGenerator } from "../generators/MeshGradientTextureGenerator";
import type { MaskAtlasRect } from "./pipeline/MaskAtlasAllocator";
import type { RenderSurface, TextureRef } from "./pipeline/RenderSurface";

// ---------------------------------------------------------------------------
// State interfaces
// ---------------------------------------------------------------------------

/** Gradient rendering state. */
export interface GradientState {
	pipeline: GPURenderPipeline;
	bindGroupLayout: GPUBindGroupLayout;
	textureGenerator: GradientTextureGenerator;
	meshTextureGenerator: MeshGradientTextureGenerator;
	placeholderTexture: GPUTexture;
	placeholderStorageBuffer: GPUBuffer;
	uniformView: StructuredView;
	stopsView: StructuredView;
	sampler: GPUSampler | null;
	bufferPool: Array<{
		uniformBuffer: GPUBuffer;
		stopsBuffer: GPUBuffer;
	}>;
	drawIndex: number;
}

interface TextPathCacheEntry {
	paths: TextGlyphPath[];
	localBounds: BoundingBox;
}

/** One glyph layout in flight, shared by every canvas that asked for it. */
export interface PendingTextPathLoad {
	done: Promise<void>;
	/** Redraw callbacks of the canvases waiting for the layout. */
	waiters: Set<() => void>;
}

export interface TextState {
	renderer: TextRenderer | null;
	pathCache: Map<string, TextPathCacheEntry>;
	/** Layouts in flight by cache key. An invalidation removes an entry, and
	 *  a load whose entry is gone discards its result. */
	pendingPathLoads: Map<string, PendingTextPathLoad>;
	/** Stale entries kept for rendering during async recomputation (flicker prevention). */
	stalePathCache: Map<string, TextPathCacheEntry>;
	onRequestRender?: () => void;
	onTextBoundsComputed?: (
		elementId: string,
		bounds: WorldBBox,
		localBounds: LocalBBox,
	) => void;
	onLocalBoundsChanged?: () => void;
}

export interface ViewportState {
	current: Viewport | null;
	width: number;
	height: number;
	/** World coverage of the current render target texture (the full store
	 *  while the prebuf viewport is bound). Blits and composites map textures
	 *  through this; culling uses drawRegion when set. */
	bounds: BoundingBox | null;
	/** World region this frame actually draws — the viewport on content
	 *  frames, the dirty rect on partial redraws, unset (= bounds) on
	 *  full-store bakes. Element culling and the interactive bake clamp read
	 *  this so the store margin / restored region costs no CPU or bake area. */
	drawRegion?: DrawRegion | null;
}

/** The world region a frame draws. `parts`, when set, are the rects inside
 *  it the frame draws: an element outside all of them is skipped. */
export type DrawRegion = BoundingBox & { parts?: readonly BoundingBox[] };

/** Cached Scene3D render result. The hash encodes every render input. */
export interface Scene3DTextureCacheEntry {
	texture: GPUTexture;
	hash: string;
}

export interface AssetState {
	textureCache: Map<string, GPUTexture>;
	currentResources: Readonly<Record<string, DocumentResource>>;
	pendingBrushTextureLoads: Set<string>;
	onRequestRender?: () => void;
	/**
	 * Scene3D textures keyed by element id. Lazily created by
	 * Scene3DElementRenderer; destroyed via ElementRenderer.destroyScene3DTextures
	 * (called from RenderOrchestrator destroy / releaseGPUResources).
	 */
	scene3dTextureCache?: Map<string, Scene3DTextureCacheEntry>;
	onPumpFrame?: () => void;
}

export interface CompositeState {
	captureTexture: GPUTexture | null;
	layerTexture: GPUTexture | null;
	/** Main unrotated scene buffer. The final viewport rotation is applied only
	 *  when this texture is blitted to the framebuffer. */
	prebufTexture: GPUTexture | null;
	/** Canvas snapshot taken before an offscreen layer starts, used as
	 *  blend mode base for elements composited within that layer. */
	canvasBaseTexture: GPUTexture | null;
	width: number;
	height: number;
}

/** A composite state that holds no textures yet. */
export function createEmptyCompositeState(): CompositeState {
	return {
		captureTexture: null,
		layerTexture: null,
		prebufTexture: null,
		canvasBaseTexture: null,
		width: 0,
		height: 0,
	};
}

export interface RenderState {
	editingScopeStack: EditingScope[];
	/** Scene3D edit isolation: element kept at full opacity over the dim. */
	isolatedElementId: string | null;
	/**
	 * Camera of the scene editor open on `isolatedElementId`. While set, the
	 * element is dimmed with the rest and its scene is drawn over the canvas.
	 */
	scene3dEditorCamera: Scene3DCamera | null;
	/** True during image export. */
	isExport: boolean;
	/** Skip scene3d elements not flagged includeInExport. */
	excludeDrafts: boolean;
	/** Reference to SpatialIndex bounds cache to skip per-element bounds recomputation. */
	boundsCache: WorldBoundsCache | null;
	/**
	 * Path ids referenced by a text element's axisBinding this frame. These
	 * paths are guides (Illustrator-style): their fill/stroke is never painted,
	 * regardless of the opacity bookkeeping on the path element itself.
	 */
	textAxisPathIds: ReadonlySet<string> | null;
	/**
	 * Axis paths whose appearance underlay was already painted this frame
	 * (two texts can bind one path — the underlay must paint once).
	 */
	paintedAxisPathIds: Set<string> | null;
	/** Reference to ViewportManager's local bounds cache, shared with the bounds the passes are sized from. */
	localBoundsCache: LocalBoundsCache | null;
	/** Viewport zoom for this render pass. Set at frame start; consumed as the
	 *  device-space error budget for stroke join/cap arc subdivision. */
	currentZoom: number;
	/** Current element's transform index in the GPU Storage Buffer. Set before rendering each element. */
	currentTransformIndex: number;
	/** Current element's clip mask bind group. Set before rendering each element. */
	currentMaskBindGroup: GPUBindGroup;
	/** Element IDs actively changing or uncommitted this frame (skip persistent texture caches). */
	transientElementIds: ReadonlySet<string>;
	/** Element IDs whose path geometry is actively streaming frame-to-frame (use live dab accumulation). */
	liveGeometryElementIds: ReadonlySet<string>;
}

export interface CompositeRenderContext {
	encoder: GPUCommandEncoder;
	targetTexture: GPUTexture;
	restartPass: () => GPURenderPassEncoder;
	/** Canvas snapshot taken before an offscreen layer started rendering.
	 *  Used as blend mode base so that element-level blend modes produce
	 *  results identical to canvas-direct rendering. */
	baseTexture?: GPUTexture;
	/** What backdrop-filter elements drawn into this target sample. Absent
	 *  where nothing beneath is known yet, e.g. a bake encoded before the
	 *  document under it. */
	backdrop?: CompositeBackdrop;
}

/** The picture on screen beneath the elements a target has drawn so far. */
export interface CompositeBackdrop {
	/** Returns that picture as a texture in the canvas's texel space,
	 *  encoding it first when needed. Call only while no pass is open. */
	resolve: () => GPUTexture;
	/** Present where `resolve` composes a fresh picture per call: hands the
	 *  picture back once the caller has encoded its last read of it. */
	release?: (picture: GPUTexture) => void;
	/** Present on an offscreen target, whose composite has to punch what lies
	 *  beneath by what its backdrop-filter elements cover. A canvas target is
	 *  punched by those elements directly. */
	coverage?: BackdropCoverage;
}

/** Where an offscreen target gathers what its backdrop-filter elements cover,
 *  in the target's texel space; null until one is drawn. */
export interface BackdropCoverage {
	texture: GPUTexture | null;
}

/** A bake with what the backdrop-filter elements inside it cover, sharing
 *  its placement. */
export type CoveredSurface<Surface> = Surface & { coverage?: TextureRef };

/** How an offscreen bake reaches the screen: the backdrop of the target it
 *  is composited into, and the opacity it is composited at. */
export interface OffscreenBackdrop {
	parent: CompositeBackdrop;
	alpha: number;
}

export interface BlitUVRect {
	minU: number;
	minV: number;
	maxU: number;
	maxV: number;
}

/** Four world-space corners (TL → TR → BR → BL) of a blit quad. */
export type BlitQuad = readonly [
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
];

/** One composited blit of a self-sized filter output (e.g. an extrude3d
 *  appearance's projected 3D solid). Blitted at `quad` when the element
 *  transform is non-identity, else at the axis-aligned `bounds`. */
export type BlitLayer = RenderSurface & {
	/** Per-layer opacity applied on blit; defaults to 1. */
	opacity?: number;
	/** Solid coverage (in alpha) sharing this layer's bounds/uvRect. Set by
	 *  the glass intermediate route: the texture content REPLACES the
	 *  backdrop within coverage, so the compositor punches the destination
	 *  by it before the src-over blit instead of keying on `texture`'s
	 *  alpha (which would leak the sharp backdrop through translucent
	 *  glass). */
	coverage?: TextureRef;
};

export interface WorldMaskAssignment {
	bindGroup: GPUBindGroup;
	textureView: GPUTextureView;
	bounds: BoundingBox;
	atlasRect?: MaskAtlasRect;
	inverted?: boolean;
}

export interface FilteredTextureInfo {
	source: RenderSurface;
	output: RenderSurface;
	elementBounds: BoundingBox;
	textureBounds: BoundingBox;
	postMasks?: readonly WorldMaskAssignment[];
	/** Self-sized filter output layers (extrude3d appearances) to composite at
	 *  their own bounds/quad instead of the single filteredTexture. When set,
	 *  the main pass blits each layer in order and skips the normal blit. */
	overrideLayers?: BlitLayer[];
	/** `output` holds only what the filter adds beneath the element (see
	 *  ElementFilterPlan.underlay): it is blitted first and the element then
	 *  draws through its ordinary route. */
	underlay?: true;
	/** What the backdrop-filter elements inside `output` cover, sharing its
	 *  placement. The blit punches what lies beneath by it. */
	coverage?: TextureRef;
}

// ---------------------------------------------------------------------------
// Shared deps base interfaces
// ---------------------------------------------------------------------------

/** Immutable GPU device + format shared by all CanvasLayer sub-modules. */
export interface GPUCoreResources {
	device: GPUDevice;
	canvasFormat: GPUTextureFormat;
}

/** Shared bind state + sampler for modules that render elements directly. */
export interface SharedRenderBindings extends GPUCoreResources {
	sampler: GPUSampler;
	/** Returns the active viewport uniform bind group (may change per-pass via UniformScope). */
	getBindGroup: () => GPUBindGroup;
	blitBindGroupLayout: GPUBindGroupLayout;
	getTransformsBindGroup: () => GPUBindGroup | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Sample count for document render targets. It is 1 because coverage strips
 *  and analytical methods provide the anti-aliasing. */
export const RENDER_SAMPLE_COUNT = 1;

/** Format of the secondary field attachment used by wet-ink stamp dynamics. */
export const LAYER_FIELD_FORMAT: GPUTextureFormat = "rgba16float";

export const FULL_BLIT_UV_RECT: BlitUVRect = {
	minU: 0,
	minV: 0,
	maxU: 1,
	maxV: 1,
};

export const BLEND_MODE_ORDER: readonly BlendMode[] = [
	"normal",
	"multiply",
	"screen",
	"overlay",
	"darken",
	"lighten",
	"color-dodge",
	"color-burn",
	"hard-light",
	"soft-light",
	"difference",
	"exclusion",
	"hue",
	"saturation",
	"color",
	"luminosity",
];

export const COMPOSITION_MODE_ORDER: readonly CompositionMode[] = [
	"normal",
	"alpha-lock",
	"knockout",
];

// ---------------------------------------------------------------------------
// Callback types (for IoC cycle-breaking in later commits)
// ---------------------------------------------------------------------------

/** Signature of CanvasLayer.renderElements — injected into OffscreenPresenter. */
export type RenderElementsFn = (
	passEncoder: GPURenderPassEncoder,
	elements: AnyArtObject[],
	filteredTextures: Map<string, FilteredTextureInfo>,
	elementsMap: Map<string, AnyArtObject>,
	alphaMultiplier?: number,
	parentTransform?: ElementTransform | null,
	skipElementIds?: ReadonlySet<string>,
	pipelineType?: PipelineType,
	compositeContext?: CompositeRenderContext,
	localBoundsCache?: LocalBoundsCache,
	parentPreFilters?: Filter[],
	knockoutMode?: boolean,
) => GPURenderPassEncoder;

/** Which of a group's own appearances to draw: those below its content or
 *  those above it. */
export type GroupAppearancePhase = "before" | "after";

/** Signature of CanvasLayer.renderGroupAppearances — injected into OffscreenPresenter. */
export type RenderGroupAppearancesFn = (
	passEncoder: GPURenderPassEncoder,
	group: Group,
	phase: GroupAppearancePhase,
	alpha: number,
	pipelineType: PipelineType,
	elementsMap: Map<string, AnyArtObject>,
	compositeContext: CompositeRenderContext | undefined,
	inheritedPreFilters?: readonly Filter[],
) => GPURenderPassEncoder;

/** Signature of CanvasLayer.dispatchElementDirect — injected into OffscreenPresenter. */
export type DispatchElementDirectFn = (
	passEncoder: GPURenderPassEncoder,
	element: AnyArtObject,
	elementsMap: Map<string, AnyArtObject>,
	alpha: number,
	pipelineType: PipelineType,
) => void;

/** Signature of ElementRenderer.renderClipShapeToMask — injected into the clip mask renderers. */
export type RenderClipShapeToMaskFn = (
	passEncoder: GPURenderPassEncoder,
	element: AnyArtObject,
	elementsMap: Map<string, AnyArtObject>,
) => void;

/** Per-corner rounding parameters evaluated in image local (u*w, v*h) space. */
export interface BlitCornerParams {
	width: number;
	height: number;
	/** Clamped radii in local image units, ordered TL, TR, BR, BL. */
	radii: readonly [number, number, number, number];
	/** Precomputed Bezier handle ratio k from nToFilletK(pi/2, n), ordered TL, TR, BR, BL. */
	filletK: readonly [number, number, number, number];
}

/** Signature of CanvasLayer.blitTextureToCanvas — injected into Elements/Offscreen. */
export type BlitTextureToCanvasFn = (
	passEncoder: GPURenderPassEncoder,
	texture: GPUTexture,
	bounds: BoundingBox,
	opacity?: number,
	uvRect?: BlitUVRect,
	pipeline?: GPURenderPipeline,
	sampling?: "linear" | "nearest",
	cornerRounding?: BlitCornerParams,
) => void;

/**
 * Signature of CompositeRenderer.blitQuadToCanvas — injected into
 * ImageElementRenderer to support preProcess filter deformation.
 * Corners are in world space, ordered TL → TR → BR → BL.
 */
export type BlitQuadToCanvasFn = (
	passEncoder: GPURenderPassEncoder,
	texture: GPUTexture,
	corners: BlitQuad,
	opacity?: number,
	uvRect?: BlitUVRect,
	cornerRounding?: BlitCornerParams,
) => void;

/**
 * Signature of CompositeRenderer.blitMeshToCanvas — injected into
 * ImageElementRenderer for mesh-warped image children. `vertexData` is
 * interleaved (x, y, u, v) triangle-list data in world space.
 */
export type BlitMeshToCanvasFn = (
	passEncoder: GPURenderPassEncoder,
	texture: GPUTexture,
	vertexData: Float32Array,
	opacity?: number,
	uvRect?: BlitUVRect,
	cornerRounding?: BlitCornerParams,
) => void;

/**
 * GPU-only viewport uniform write (does NOT update viewportState).
 * Injected into sub-modules that need temporary viewport overrides.
 */
export type WriteViewportUniformsFn = (
	viewport: Viewport,
	width: number,
	height: number,
) => void;

/** Pipeline type discriminator used across all renderers. */
export type PipelineType = "main" | "offscreen";

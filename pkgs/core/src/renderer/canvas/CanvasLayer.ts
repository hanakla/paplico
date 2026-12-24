import { resolveBrushRenderRequirements } from "../../brush/access";
import {
	resolveBrushTextureUid,
	resolveOptionalSourceUid,
	resolveScatterSourceUids,
} from "../../brush/brushSource";
import type { SoftProofLutResult } from "../../color/types";
import {
	localAppearances,
	resolveElementsMapAppearance,
} from "../../document/appearancePresets";
import { ClipPathStrokeCache } from "../../document/clipPathStroke";
import type { EditingScope } from "../../document/editingScope";
import {
	collectDrawableAppearances,
	type DrawableSegments,
} from "../../document/elementGeometry/appearancePasses";
import {
	classifyFilterHandler,
	isElementRenderReplaced,
	isGeometryFilter,
} from "../../document/elementGeometry/filterCapabilities";
import {
	calculatePreFilteredElementBounds,
	planBoundsOf,
} from "../../document/elementGeometry/filteredBounds";
import {
	filterGroupPassThroughChildren,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
} from "../../document/elementGeometry/groupGeometry";
import { findGuideOwner } from "../../document/elementGeometry/guideOutlines";
import {
	geometryFilters,
	subtreeHasPreFilter,
	withInheritedPreFilters,
} from "../../document/elementGeometry/preFilters";
import {
	createDefaultBrushSettings,
	createIdentityTransform,
} from "../../document/factory";
import { findLayer } from "../../document/layerTree";
import {
	type AnyArtObject,
	type Artboard,
	type BoundingBox,
	type BrushSettings,
	type CompositionMode,
	type CubicBezierSegment,
	type DefEntry,
	type Document,
	type DocumentResource,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	type Group,
	getArtboardBounds,
	getContainerChildIds,
	getTransform,
	hasGroupAppearances,
	type ImageObject,
	isBlend,
	isCompoundPath,
	isContainer,
	isFilterEnabled,
	isGroup,
	isIdentityTransform,
	isMesh,
	isPath,
	isRepeat,
	isScene3D,
	type Path,
	type RawRGBA,
	type StrokeAppearance,
	type StrokeColor,
	type TextElement,
	TRANSIENT_LAYER_KIND,
	type Viewport,
} from "../../schema";
import type { TextRenderer } from "../../typography/TextRenderer";
import {
	calculateElementBounds,
	type LocalBoundsCache,
} from "../../utils/geometry/elementBounds";
import {
	boundsContain,
	boundsIntersectionBox,
	brandWorldBBox,
	expandBounds,
	type LocalBBox,
	type WorldBBox,
} from "../../utils/geometry/primitives/box";
import { boundsIntersect } from "../../utils/geometry/query/hitTest";
import { boundsIntersectViewport } from "../../utils/geometry/query/viewport";
import type { MeshWarpClipGroup } from "../../utils/geometry/reshape/meshWarp";
import {
	composeAncestorMatrix,
	getVisibleWorldBounds,
	placeElement,
	screenToWorld,
	transformBounds,
	worldToScreen,
} from "../../utils/geometry/space/coordinates";
import { quadOfBounds } from "../../utils/geometry/space/quadProjection";
import { translateSegments } from "../../utils/geometry/space/worldSegments";
import {
	compileShaderModule,
	type StructuredView,
} from "../../utils/wgpu-utils";
import type { DocumentRenderScope } from "../DocumentScopeRegistry";
import { computePaintHash } from "../filters/shared/ExtrudeRenderCache";
import type { GPUTimingProfiler } from "../GPUTimingProfiler";
import type { GradientTextureGenerator } from "../generators/GradientTextureGenerator";
import type { MeshGradientTextureGenerator } from "../generators/MeshGradientTextureGenerator";
import type { RasterFrame } from "../geometry/strips/stripTypes";
import { createFullscreenPipeline } from "../PipelineFactory";
import { RenderStrategy } from "../RenderOrchestrator";
import {
	type FrameRequest,
	HDR_EDR_HEADROOM,
	HDR_MAX_NITS,
	type TransientElementEntry,
} from "../types";
import { BufferArena } from "./00_gpu/BufferArena";
import {
	DEFAULT_GPU_CACHE_BUDGET_BYTES,
	filteredElementBudgetBytes,
	splitGpuCacheBudget,
	texturePoolBudgetBytes,
} from "./00_gpu/gpuCacheBudget";
import {
	createBorrowedTextureRef,
	createFrameTextureRef,
	createPlacementOpacity,
	createRenderSurface,
	type RasterizedRenderSurface,
	type RenderSurface,
	releaseRenderSurface,
	replaceRenderSurface,
	type TextureRef,
} from "./00_gpu/RenderSurface";
import { TexturePool } from "./00_gpu/TexturePool";
import { BoundedStampStore } from "./01_caches/BoundedStampStore";
import type { FilteredElementCacheEntry } from "./01_caches/FilteredElementCache";
import type {
	ImageLoadState,
	ImageTextureStore,
	ImageTextures,
} from "./01_caches/ImageTextureStore";
import {
	type BrushDrawBindings,
	BrushRenderer,
} from "./02_primitives/brush/BrushRenderer";
import type { BrushTextureStore } from "./02_primitives/brush/BrushTextureStore";
import { DAB_INSTANCE_FLOATS } from "./02_primitives/brush/DabInstanceLayout";
import type { DocumentStamps } from "./02_primitives/brush/DabRenderer";
import { resolveTransientWashDomain } from "./02_primitives/brush/rasterizationDomain";
import { SoftProofPass } from "./02_primitives/SoftProofPass";
import { StripRenderer } from "./02_primitives/strips/StripRenderer";
import { DOT_GRID_SHADER } from "./05_canvas/dotGrid.wgsl";
import { OutlineViewRenderer } from "./05_canvas/OutlineViewRenderer";
import {
	alignToCanvasPixels,
	buildParentGroupMap,
	calculatePrebufDimensions,
	collectFilterSpread,
	computeDotGridPhase,
	cropFilterBake,
	DEFAULT_PAN_MARGIN_PX,
	expandRenderFilter,
	expandRenderFilterWithAncestors,
	hasNormalBlending,
	interactiveBakeDensity,
	isKnockoutGroup,
	ownCompositionModeOf,
	STORE_DIM_QUANTUM,
	splitGroupAppearances,
	unionBoundingBoxes,
	visibleBoundsToBox,
	withClipPathStrokes,
} from "./CanvasLayer.helpers";
import {
	type AssetState,
	type BackdropCoverage,
	type BlitLayer,
	type BlitUVRect,
	type CompositeBackdrop,
	type CompositeRenderContext,
	type CompositeState,
	type CoveredSurface,
	createEmptyCompositeState,
	type DrawRegion,
	type FilteredTextureInfo,
	FULL_BLIT_UV_RECT,
	type GradientState,
	type GroupAppearancePhase,
	type OffscreenBackdrop,
	type PipelineType,
	type RenderState,
	type TextState,
	type ViewportState,
	type WorldMaskAssignment,
} from "./CanvasLayerTypes";
import { MaskedBlitBindGroupCache } from "./caches/BindGroupCache";
import type { RenderCacheManager } from "./caches/RenderCacheManager";
import { WashResultCache } from "./caches/WashResultCache";
import { ElementRenderer } from "./elements/ElementRenderer";
import { ElementVertexBuffer } from "./elements/ElementVertexBuffer";
import type { Scene3DRenderContext } from "./elements/Scene3DElementRenderer";
import type { BackdropCaptureManager } from "./pipeline/BackdropCaptureManager";
import {
	BackdropEffectCoordinator,
	type BackdropEffectRequest,
	type FixedRBackdropRegion,
} from "./pipeline/BackdropEffectCoordinator";
import { BlurStrokeRenderer } from "./pipeline/brush/BlurStrokeRenderer";
import { MixStrokeRenderer } from "./pipeline/brush/MixStrokeRenderer";
import {
	type ClipGroupEntry,
	ClipMaskAtlas,
	clipMaskKey,
	type MaskEntry,
	type MaskRenderRequest,
	objectMaskKey,
} from "./pipeline/ClipMaskAtlas";
import {
	CompositeRenderer,
	createBlendBackdrop,
	createCompositeSourceSurface,
} from "./pipeline/CompositeRenderer";
import { DocumentCache } from "./pipeline/DocumentCache";
import {
	composeDefContentRevision,
	DefRasterizer,
	type DefRevision,
} from "./pipeline/defs/DefRasterizer";
import { ElementHierarchyCache } from "./pipeline/ElementHierarchyCache";
import {
	type BackdropEffectCanvasResources,
	type BackdropEffectDriver,
	croppedBakeReach,
	type FilterCoordinateSpace,
	type FilterGeometryContext,
	type FilterRenderer,
	hoistBlendInstanceAppearances,
	resolveRenderConfigure,
} from "./pipeline/FilterRenderer";
import {
	type FGExecuteContext,
	type FGTextureHandle,
	FrameGraph,
} from "./pipeline/FrameGraph";
import {
	type GroupCompositionPlan,
	groupPlanRequiresSurface,
	type MaskApplicationPlan,
	type PlannedMask,
	planGroupComposition,
	planMaskApplication,
} from "./pipeline/MaskApplicationPlan";
import {
	concatResults,
	declareExtension,
	memoizeByIdentity,
	unionResults,
} from "./pipeline/memoizeByIdentity";
import {
	type AtlasMaskComputeItem,
	type ClipGroupAtlasItem,
	type ColorAtlasBakeItem,
	type ColorAtlasCopyItem,
	OffscreenPresenter,
} from "./pipeline/OffscreenPresenter";
import {
	type BackdropElementEntry,
	buildFilterPlansForElements,
	buildFramePlanStructure,
	buildFramePlanView,
	buildPassPlan,
	type ElementFilterPlan,
	extendFramePlanStructure,
	type FramePlan,
	type FramePlanStructure,
	type PartialRedrawBackdropRead,
	type PartialRedrawPlan,
	planPartialRedraw,
} from "./pipeline/RenderPlanner";
import { type UniformEntry, UniformScope } from "./pipeline/UniformScope";
import { ViewportManager } from "./pipeline/ViewportManager";
import { WashCompositor } from "./pipeline/WashCompositor";

/**
 * Frame-local values the isolation-dim pass body reads, threaded from
 * renderDocument so the body can live as a named method instead of a 175-line
 * closure. Everything else it touches is CanvasLayer state reached via `this`.
 */
interface IsolationDimContext {
	encoder: GPUCommandEncoder;
	elementsMap: Map<string, AnyArtObject>;
	transientElements: ReadonlyMap<string, TransientElementEntry> | undefined;
	filteredTextures: Map<string, FilteredTextureInfo>;
	localBoundsCache: LocalBoundsCache | undefined;
	prebufTexture: GPUTexture;
	mainCompositeContext: CompositeRenderContext;
	startNewPass: (clear: boolean) => GPURenderPassEncoder;
}

/** One encoded canvas frame. The owner that calls queue.submit must settle it
 * exactly once so tile residency follows submission, not command encoding. */
export interface CanvasFrameTransaction {
	commit(): void;
	abort(): void;
}

interface ExportPoolSnapshot {
	texturePoolBudgetBytes: number;
	pooledTextures: ReadonlySet<GPUTexture>;
	filterTempPairKeys: ReadonlySet<string>;
}

/**
 * A pre-rendered mask paired with the document-level intent behind it.
 *
 * `inverted` lives here rather than on {@link MaskEntry} because the atlas
 * caches textures and knows nothing about which way round a mask is meant to
 * read — two elements could share one texture and disagree on that.
 */
type AssignedMask = MaskEntry & { inverted?: boolean };

/** The def cache a frame reads and the revision it keys each def by. */
interface ActiveDefs {
	rasterizer: DefRasterizer;
	getRevision: (defId: string) => number;
}

/** A wet-enabled dab stroke appearance, resolved for the wet layer. */
/** What names a per-appearance bake in the filtered-element cache. */
type IsolatedAppearancesBakeKey = Pick<
	FilteredElementCacheEntry,
	"hash" | "contentHash" | "dependencyIds"
>;

interface WetStroke {
	settings: BrushSettings;
	strokeColor: StrokeColor;
}

type RendererFramePlan = FramePlan & {
	maskApplicationPlans: Map<string, MaskApplicationPlan>;
	groupCompositionPlans: Map<string, GroupCompositionPlan>;
	/** The backdrop requests planned with the coordinator, by element id. */
	backdropRequests: Map<string, BackdropEffectRequest>;
	/** Groups holding a backdrop-filter element. Their bakes wait until the
	 *  walk draws them, when what lies beneath them exists. */
	backdropHostIds: Set<string>;
};

/**
 * Canvas Layer - Renders document elements (paths, shapes, etc.)
 * Note: CanvasLayer doesn't implement RenderLayer because it requires
 * additional parameters (document, volatileElementIds, etc.) for rendering.
 */
/** A viewport binding on the encode stack; the main canvas has no scoped buffer. */
type ViewportBindingEntry = Omit<UniformEntry, "buffer"> & {
	buffer: GPUBuffer | null;
};

/** Texels of the coarser of the store and backdrop-capture densities that a
 *  backdrop read reaches past its output pixel through resampling. */
const BACKDROP_RESAMPLE_REACH_TEXELS = 2;
/** CSS px a pan may carry the view from the cached store's centre before the
 *  next frame re-anchors the store. Small steps keep each partial redraw's
 *  exposed strip narrow instead of exposing a whole margin at once. */
const STORE_REANCHOR_STEP_PX = 64;
/** How long a pan waits before re-anchoring the store, as a multiple of the
 *  time the last document frame took. A costly document spends most of the
 *  gesture blitting instead of redrawing strips back to back. */
const REANCHOR_HOLD_FACTOR = 3;
/** A gesture's document frame this long stalls it visibly. For a while after
 *  one, the gesture blits what is cached and the part of the view the cache
 *  lacks stays empty. */
const STALL_FRAME_MS = 100;
/** A view whose full redraw takes this long cannot be redrawn during a
 *  gesture at all without stalling it, so its gestures only blit. */
const STALL_FULL_REDRAW_MS = 200;
/** A view whose full redraw takes this long is drawn before its margin. */
const VIEW_FIRST_REDRAW_MS = 150;
/** The share of the store the bounds of the images one frame redraws for
 *  having loaded may cover together. */
const ARRIVED_IMAGES_STORE_SHARE = 0.25;
/** How long part of the view may stay empty during a gesture, including the
 *  redraw that fills it. */
const MAX_VIEW_UNDRAWN_MS = 1000;
/** The shortest such wait, so a view too costly to fit the limit still spends
 *  part of the gesture moving. */
const MIN_VIEW_UNDRAWN_MS = 300;
/** Fraction of the store margin the view may drift from the store's centre
 *  on the axis a re-anchor keeps (see storeAnchorFor). */
const STORE_ANCHOR_KEEP_FRACTION = 0.5;

export class CanvasLayer {
	// -- GPU core --
	private device: GPUDevice;
	private canvasFormat: GPUTextureFormat;
	private sampler: GPUSampler;
	private nearestSampler: GPUSampler;

	// Last full-quality composited frame, kept so a viewport-only change
	// (pan/zoom during an interaction gesture) can blit + reproject it instead
	// of re-rendering the whole document. `worldBounds` is the world-space AABB
	// the cached prebuf covered; blitting those bounds through the current
	// viewport reproduces the correct pan/zoom/rotation via the blit shader.
	private compositeFrameCache: {
		worldBounds: BoundingBox | null;
		/** World region actually rendered into the capture (content frames draw
		 *  only the viewport region of the store, so it can be smaller than
		 *  worldBounds). Blits sample only this region; pans stay on the blit
		 *  path while the visible world remains inside it. */
		bakedWorldBounds: BoundingBox | null;
		/** Viewport zoom at capture time. Same-zoom frames (pure pan/rotate)
		 *  require baked coverage; zoom frames keep the pre-store tradeoff of
		 *  blitting whatever is cached. */
		viewportZoom: number;
		/** World rect of the whole store texture at capture time, derived from
		 *  the same source a later frame compares against (prebufVisibleBounds).
		 *  A partial redraw may restore from the cache only while the store
		 *  texels still land on whole texels of the new store. */
		storeBounds: BoundingBox | null;
		/** Store texels per world unit at capture time. */
		storeDensity: number;
		/** The elements the capture drew, as the document held them then. A
		 *  partial redraw takes a changed element's old bounds from here. */
		elementsMap: Map<string, AnyArtObject> | null;
		/** The world bounds the document knew for those elements, geometry
		 *  filters and text layout included. */
		elementBounds: ReadonlyMap<string, BoundingBox> | null;
		valid: boolean;
		/** Whether the capture holds the isolation dim of an edited scope, so
		 *  its texels are not the document's colors. */
		dimmed: boolean;
		// Final-blit background reproduced on a blit frame (the cached prebuf is
		// transparent; the clear + dot grid are applied in the final blit).
		clearColor: RawRGBA;
		dotGrid: boolean;
	} = {
		worldBounds: null,
		bakedWorldBounds: null,
		viewportZoom: 1,
		storeBounds: null,
		storeDensity: 1,
		elementsMap: null,
		elementBounds: null,
		valid: false,
		dimmed: false,
		clearColor: { r: 1, g: 1, b: 1, a: 1 },
		dotGrid: false,
	};
	// Whether the current frame's full render should refresh compositeFrameCache
	// (set per-frame in render(); false for export/preview/subset frames).
	private captureCompositeFrameThisFrame = false;
	// Whether this frame draws the whole margined store instead of just the
	// viewport region. Viewport-driven frames (blit fall-through, interaction,
	// settle) bake the margin so subsequent pans blit; content-dirty frames keep
	// the draw region at the viewport so document edits (brush strokes) never
	// pay the oversized filter-bake/raster cost (set per-frame in render()).
	private fullStoreBakeThisFrame = false;
	// What the frame's store shows while a partial redraw narrows the draw
	// region to its dirty rect, null on any other frame. A filter bake kept
	// for later frames is cut for this region, so it covers the frames that
	// follow instead of only the dirty rect (set per-frame in render()).
	private partialRedrawStoreRegion: BoundingBox | null = null;
	// Whether this frame may attempt a partial redraw (tracked content change or
	// a viewport-only frame on an ordinary live frame; final eligibility —
	// cache/store geometry, plan shape, dirty size — is decided inside
	// renderDocument).
	private partialRedrawCandidate = false;
	// Prebuf-space scissor active for the rest of this frame's prebuf passes
	// once a partial redraw restored the region outside it (set by the Canvas
	// Clear pass, consumed by startNewPass, cleared at the final blit).
	private activePartialScissor: {
		x: number;
		y: number;
		width: number;
		height: number;
	} | null = null;
	private outlineViewEnabled = false;
	private outlineViewRenderer: OutlineViewRenderer | null = null;
	private outlineGlyphMemo = new WeakMap<
		object,
		{ x: number; y: number; paths: Path[] }
	>();
	private readonly viewportBindGroupLayout: GPUBindGroupLayout;
	private lastBoundsDocumentId: string | null = null;

	// Pixel preview: live-canvas frames render the prebuf at the document's
	// rasterization scale and present it with nearest sampling (see
	// setPixelPreview). Export/copy/thumbnail renders are unaffected.
	private pixelPreviewEnabled = false;

	// -- Render pipelines --
	private strokePipeline: GPURenderPipeline;
	private fillPipeline: GPURenderPipeline;
	private stripPipeline: GPURenderPipeline;
	private blitPipeline: GPURenderPipeline;
	private blitPipelineRgba8: GPURenderPipeline;
	private blitPipelineRgba32Float: GPURenderPipeline;
	private blitWithMaskPipeline: GPURenderPipeline;
	private blitWithMaskChainPipeline: GPURenderPipeline;
	private blitBackdropWithMaskPipeline: GPURenderPipeline;
	private blitBackdropPunchPipeline: GPURenderPipeline;
	private blitBackdropCoveragePipeline: GPURenderPipeline;
	private blitGlassPunchPipeline: GPURenderPipeline;
	private compositePipeline: GPURenderPipeline;
	private exposureBlitPipeline: GPURenderPipeline;
	private quadBlitPipeline: GPURenderPipeline;
	private meshBlitPipeline: GPURenderPipeline;

	// -- Bind group layouts --
	private blitBindGroupLayout: GPUBindGroupLayout;
	private compositeBindGroupLayout: GPUBindGroupLayout;
	private blitWithMaskBindGroupLayout: GPUBindGroupLayout;
	private maskChainBindGroupLayout: GPUBindGroupLayout;
	private exposureBlitBindGroupLayout: GPUBindGroupLayout;
	private exposureUniformBuffer: GPUBuffer;
	private exposureBindGroup: GPUBindGroup | null = null;
	private exposureBindGroupSourceView: GPUTextureView | null = null;
	private transformsBindGroupLayout: GPUBindGroupLayout;
	private stripGeometryBindGroupLayout: GPUBindGroupLayout;
	private dummyGradientBindGroup: GPUBindGroup;
	private dummyMaskBindGroup: GPUBindGroup;
	private maskBindGroupLayout: GPUBindGroupLayout;
	/** Intermediate texture shared by the exposure and soft proof passes. */
	private postProcessIntermediate: GPUTexture | null = null;
	private softProofPass: SoftProofPass;
	/**
	 * Wet-ink bleed composite + diffusion compute. Lazily constructed on the
	 * first wet stroke; stays null for documents that never enable wet ink so
	 * non-wet rendering pays nothing.
	 */

	// -- Viewport & uniform binding --
	/** Pixels the document renders per CSS pixel of the live canvas. Sizes
	 *  meant to stay constant on screen scale by it. */
	public pixelRatio = 1;
	/** Backing-store pixels of the live canvas per pixel the document renders.
	 *  Above 1 the last blit stretches the document over the canvas. */
	public canvasPixelsPerDocumentPixel = 1;
	private viewportManager!: ViewportManager;
	private readonly elementHierarchy = new ElementHierarchyCache();
	private uniformScope: UniformScope;
	/** Uniforms of the brush passes, and the dabs they keep on the GPU. */
	private readonly brushArena: BufferArena;
	private readonly stampStore: BoundedStampStore;
	private bindGroup: GPUBindGroup;

	/**
	 * The viewport uniform of the pass being encoded: its bind group, buffer
	 * and raster frame. Always update via pushViewportBinding /
	 * popViewportBinding / setViewportBinding. Outside any override the
	 * main-canvas entry is active, whose frame follows the live viewport.
	 */
	private readonly viewportBinding = {
		active: null! as ViewportBindingEntry,
		stack: [] as ViewportBindingEntry[],
	};
	/** The canvas-space binding of the frame being encoded, which
	 *  composeBackdrop draws offscreen content back into. */
	private canvasViewportBinding: ViewportBindingEntry | null = null;

	private get viewportState(): ViewportState {
		return this.viewportManager.viewportState;
	}
	private get transformsBindGroup(): GPUBindGroup | null {
		return this.viewportManager.transformsBindGroup;
	}

	private pushViewportBinding(entry: ViewportBindingEntry): void {
		this.viewportBinding.stack.push(this.viewportBinding.active);
		this.viewportBinding.active = entry;
	}

	private popViewportBinding(): void {
		this.viewportBinding.active =
			this.viewportBinding.stack.pop() ?? this.mainViewportBinding;
	}

	private setViewportBinding(entry: ViewportBindingEntry): void {
		this.viewportBinding.active = entry;
	}

	/** The texel space of the pass being encoded right now. */
	private getRasterFrame(): RasterFrame {
		return this.viewportBinding.active.frame;
	}

	/** The main-canvas binding; its frame is the live viewport of this frame. */
	private get mainViewportBinding(): ViewportBindingEntry {
		const canvas = this;
		return {
			bindGroup: this.bindGroup,
			buffer: null,
			get frame(): RasterFrame {
				return {
					viewport: canvas.viewportState.current!,
					width: canvas.viewportState.width,
					height: canvas.viewportState.height,
				};
			},
		};
	}

	/** Where a brush draw lands right now: the viewport uniform of the pass
	 *  being encoded plus the transforms and mask bind groups of the current
	 *  element. Outside any override the uniform is the main buffer. */
	private brushDrawBindings(): BrushDrawBindings {
		return {
			uniformBuffer:
				this.viewportBinding.active.buffer ??
				this.viewportManager.uniformBuffer,
			transformsBindGroup: this.transformsBindGroup ?? undefined,
			maskBindGroup: this.renderState.currentMaskBindGroup,
		};
	}

	// -- Sub-renderers --
	public readonly elements!: ElementRenderer;
	private composite!: CompositeRenderer;
	public readonly offscreen!: OffscreenPresenter;
	private filterRenderer: FilterRenderer;
	/** Embedded image textures, shared with every other canvas. */
	private readonly imageTextures: ImageTextures;
	private backdropCaptureManager: BackdropCaptureManager;
	private readonly brushRenderer: BrushRenderer;
	/** The cache manager swaps its document between frames, so this is asked for
	 *  at each use. */
	private readonly getStamps = (): DocumentStamps => ({
		stamp: this.cacheManager.stamp,
		stampStore: this.stampStore,
	});
	/** Request another frame (async resource loads, and tile convergence: a
	 *  settle frame that still shows coarser/approximate tiles asks for a follow
	 *  up so the residual misses bake to vector quality over frames). Wired via
	 *  setOnRequestRender. */
	private onRequestRender: (() => void) | null = null;
	private onRequestPartialRender: (() => void) | null = null;
	/** Whether the cached composite holds less than the store, with frames
	 *  that each bake one more strip of it on their way. */
	private storeFillPending = false;
	/** Load state each placed image had when the cached composite drew it. */
	private readonly drawnImageStates = new Map<string, ImageLoadState>();
	/** The images a partial redraw is redrawing this frame, with the state
	 *  they are drawn in. */
	private arrivedImagesTaken: ReadonlyMap<string, ImageLoadState> = new Map();
	/** Whether images loaded since the cache drew them still wait for a
	 *  frame that redraws them. */
	private imageRedrawPending = false;
	/** The elements the cached composite drew from a filter bake coarser than
	 *  the frame asked for, with the world rect each was drawn in and the
	 *  bytes of the bake that replaces it. */
	private readonly staleBakeDraws = new Map<
		string,
		{ bounds: BoundingBox; rebakeBytes: number }
	>();
	/** The ones of them this frame re-bakes and redraws. */
	private staleBakeRedraws: ReadonlySet<string> = EMPTY_ID_SET;
	/** Scene3D subsystem access, injected post-construction by the orchestrator. */
	private scene3dContextProvider: (() => Scene3DRenderContext | null) | null =
		null;
	private clipMaskAtlas!: ClipMaskAtlas;
	/** Dedicated clip-mask atlas used only for export/offscreen renders, so an
	 *  export never mutates or destroys the interactive atlas's textures (the
	 *  shared-atlas use-after-destroy seen on document switch). Lazily built. */
	private exportClipMaskAtlas: ClipMaskAtlas | null = null;
	/**
	 * Rasterizes off-canvas def trees (patterns / vector brush sources) into
	 * persistent GPUTextures. Wired in via preRenderPatternDefs() /
	 * preRenderBrushDefs() / renderDefToTexture(); only kicks in once a
	 * document actually defines a `def:` brush source / pattern fill.
	 */
	private defRasterizer!: DefRasterizer;
	/**
	 * Holds the def textures of a frame that carries no def revisions (exports,
	 * isolated targets). Such a frame cannot tell an edited def from the one
	 * it cached, so its textures live only until the frame ends.
	 */
	private frameDefRasterizer!: DefRasterizer;

	/**
	 * Frames rendered without def revisions, counted across every canvas. Such
	 * a frame keys its defs by the negated count: DefIndex revisions are never
	 * negative, and the filter handlers that cache by def revision are shared
	 * by every canvas.
	 */
	private static uncachedDefFrames = 0;

	// -- Dot-grid background (lazy; built on the first dotless empty-canvas render) --
	private static readonly DOT_GRID_SPACING_PX = 24;
	private static readonly DOT_GRID_RADIUS_PX = 1.1;
	private static readonly DOT_GRID_COLOR = { r: 0.8, g: 0.8, b: 0.82, a: 1.0 };
	private dotGridPipeline: GPURenderPipeline | null = null;
	private dotGridUniformBuffer: GPUBuffer | null = null;
	private dotGridUniformView: StructuredView | null = null;
	private dotGridBindGroup: GPUBindGroup | null = null;

	/** Vertex buffer of the artboard backgrounds. Lives across frames and is
	 *  replaced only when the artboards need more room than it has. */
	private artboardBackgroundsVertexBuffer: GPUBuffer | null = null;

	// -- Caches --
	private cache: DocumentCache;
	private texturePool!: TexturePool;
	/** This canvas's whole GPU cache budget. */
	private gpuCacheBudgetBytes = DEFAULT_GPU_CACHE_BUDGET_BYTES;
	/** Margin rendered around the viewport so a pan inside it only moves the
	 *  cached frame, in CSS px per side. Every view-sized texture grows by it. */
	private panMarginPx = DEFAULT_PAN_MARGIN_PX;
	/** This canvas's share of the GPU cache budget for idle pooled textures. */
	private texturePoolFloorBytes = splitGpuCacheBudget(
		DEFAULT_GPU_CACHE_BUDGET_BYTES,
	).texturePool;
	private washCompositor!: WashCompositor;
	private activeFramePlan: RendererFramePlan | null = null;
	/** This frame's filter spread by element id (see collectFilterSpread). */
	private filterSpread: ReadonlyMap<string, BoundingBox> = new Map();
	private readonly washResults = new WashResultCache({
		releaseTexture: (texture) => this.offscreen.deferDestroy(texture),
		discardTexture: (texture) => this.texturePool.discard(texture),
	});
	/** Strip instances and coverage pages of the frame being encoded. One per
	 *  canvas target, uploaded once per frame before the submit. */
	private stripFrame!: StripRenderer;
	/** Stable id used to register this canvas with backdrop-composite filter
	 *  handlers (e.g. glass extrude), keyed per canvas target. */
	private readonly canvasId: string;
	/** Per-canvas backdrop-composite drivers collected from filter handlers
	 *  (currently glass extrude). CanvasLayer drives them generically without
	 *  knowing the concrete filter behind each. */
	private backdropDrivers: BackdropEffectDriver[] = [];
	private readonly patternDefIdsOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) =>
			collectPatternDefIdsInUse(elementsMap, this.filterRenderer),
		unionResults,
	);
	private readonly brushDefIdsOf = memoizeByIdentity(
		collectBrushDefIdsInUse,
		unionResults,
	);
	private readonly textAxisPathIdsOf = memoizeByIdentity(
		collectTextAxisPathIds,
	);
	private readonly isolatingGroupsOf = memoizeByIdentity(
		collectIsolatingGroups,
		concatResults,
	);
	private readonly clipPathStrokeCache = new ClipPathStrokeCache();
	private readonly clipGroupsOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) =>
			[...elementsMap.values()].filter(
				(element): element is Group =>
					isGroup(element) && element.clipPathId != null,
			),
		concatResults,
	);
	private readonly meshesOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) =>
			[...elementsMap.values()].filter(isMesh),
		concatResults,
	);
	private readonly repeatsOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) =>
			[...elementsMap.values()].filter(isRepeat),
		concatResults,
	);
	private readonly topLevelBoundsOf = memoizeByIdentity(
		(structure: FramePlanStructure) =>
			structure.layerRows.flatMap((row) =>
				row.elements.flatMap((element) => {
					const bounds = this.renderState.boundsCache?.get(element.id);
					return bounds ? [bounds] : [];
				}),
			),
	);
	private readonly placedImagesOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) =>
			[...elementsMap.values()]
				.filter(
					(element): element is ImageObject =>
						element.type === "image" && element.visible !== false,
				)
				.map((image) => ({
					image,
					bounds: this.elements.imageWorldBounds(image, elementsMap),
				})),
		concatResults,
	);
	private mixStrokeRenderer: MixStrokeRenderer | null = null;
	private blurStrokeRenderer: BlurStrokeRenderer | null = null;
	/** Object identity -> serial, for backdrop content keys (see
	 *  backdropContentKeyFor). */
	private readonly objectSerials = new WeakMap<object, number>();
	private objectSerialCounter = 0;
	/** Shared backdrop capture/pyramid service the drivers request their
	 *  backdrop samples through; fed main-pass draw bounds for epoch tracking. */
	private backdropEffectCoordinator!: BackdropEffectCoordinator;
	private cacheManager: RenderCacheManager;

	// -- Domain state --
	private gradient!: GradientState;
	private textState: TextState = {
		renderer: null,
		pathCache: new Map(),
		pendingPathLoads: new Map(),
		stalePathCache: new Map(),
	};
	private assetState: AssetState = {
		textureCache: new Map(),
		currentResources: {},
		pendingBrushTextureLoads: new Set(),
	};
	private compositeState: CompositeState = createEmptyCompositeState();
	private renderState: RenderState = {
		editingScopeStack: [],
		isolatedElementId: null,
		scene3dEditorCamera: null,
		isExport: false,
		excludeDrafts: false,
		boundsCache: null,
		textAxisPathIds: null,
		paintedAxisPathIds: null,
		localBoundsCache: null,
		currentZoom: 1,
		currentTransformIndex: 0,
		currentMaskBindGroup: null!,
		transientElementIds: EMPTY_ID_SET,
		liveGeometryElementIds: EMPTY_ID_SET,
	};

	/** BG3 adapter for planner-approved inline-leaf masks and mesh transients. */
	private inlineMaskEntries = new Map<string, AssignedMask>();
	/** Clip groups whose child draws inline through the effective mask. */
	private inlineClipGroupIds = new Set<string>();
	/** Nested clip group id → key of the enclosing clip group's effective mask. */
	private clipParentMaskKeys = new Map<string, string>();
	/** The clip groups this frame draws, with the key of each one's mask. */
	private readonly frameClipGroups = new Map<string, ClipGroupEntry>();

	/** Planner output owned by the active frame plan. This field is only an
	 *  alias so recursive render paths do not need to thread the frame plan. */
	private activeMaskApplicationPlans: ReadonlyMap<string, MaskApplicationPlan> =
		new Map();
	private activeGroupCompositionPlans: ReadonlyMap<
		string,
		GroupCompositionPlan
	> = new Map();
	/** Frame-local GPU resources addressed by PlannedMask.key. */
	private maskEntriesByKey = new Map<string, AssignedMask>();
	/** Per-frame memo for `subtreeHasPreFilter` walks in `deformedWorldBounds`. */
	private preFilterAnswers = new Map<AnyArtObject, boolean>();

	/** Bounds inputs captured while assigning masks, reused by
	 *  {@link applyPostMasks} to size the bake of an unfiltered element. */
	private maskBoundsContext: WorldBoundsContext | null = null;

	// -- Frame-transient --
	/** The command encoder for the current frame, set during render(). */
	private activeEncoder: GPUCommandEncoder | null = null;
	/**
	 * Active document for the current frame. Set by render() and used by
	 * renderDefToTexture / preRenderPatternDefs so def rasterization can resolve
	 * elementIds without callers having to thread the document through.
	 */
	private activeDocument: Document | null = null;
	/**
	 * Frame-scoped merged elementsMap for def rasterization. May include tool
	 * overrides / transient elements so pattern previews mirror the live canvas.
	 */
	private activeElementsMap: Map<string, AnyArtObject> | null = null;
	/** The def cache this frame reads and the revision it keys each def by. */
	private activeDefs: ActiveDefs | null = null;
	private activeProfiler: GPUTimingProfiler | null = null;

	/**
	 * Transient set rendered in the previous frame. Compared by reference to
	 * detect changes that require a transforms-buffer rebuild.
	 */
	private lastTransientElements: ReadonlyMap<
		string,
		TransientElementEntry
	> | null = null;
	/**
	 * Per-frame filtered-element cache participation, set by renderDocument.
	 * Null disables the cache for the frame (partial/isolated renders, and
	 * untracked frames without viewport bounds).
	 * blockedIds = everything the previewed elements render (their closure),
	 * so a dragged container blocks its relocated descendants; overrideIds is
	 * the raw preview set, checked against each bake's own dependency closure
	 * at the use site so a container bake never captures preview state.
	 */
	private filterCacheFrame: {
		blockedIds: ReadonlySet<string>;
		overrideIds: ReadonlySet<string>;
	} | null = null;
	private progressiveBakeBudget = 0;
	private progressiveBakeDeferred = false;
	/** Until when a pan keeps blitting a store it could re-anchor. */
	private reanchorHeldUntil = 0;
	/** When a gesture's document frame started, until the next frame arrives.
	 *  A frame the GPU takes long over shows up as that next frame arriving
	 *  late, so the frame's real cost is only known then. */
	private lastGestureFrameStart: number | null = null;
	/** Until when a gesture blits the store even past its edge. */
	private staleBlitHeldUntil = 0;
	/** Since when a gesture has shown a cached frame lacking part of the view. */
	private viewUndrawnSince: number | null = null;
	private lastFrameDrewViewFirst = false;
	private textPrefetchRun = 0;
	private lastFullRedrawMs = 0;
	private lastFrameWasPartial = false;
	/** Changed-element ids recorded by render(); resolved against the merged
	 *  elements map (which knows every container kind's edges) once
	 *  renderDocument has built it. */
	private pendingFilterCacheChanges: ReadonlySet<string> | null = null;
	/** defRevision of the last frame — a def edit changes pattern pixels
	 *  without an element delta, so the filtered-element cache clears on it. */
	private lastFilterCacheDefRevision: number | undefined;
	/**
	 * Merged elements map + viewport-independent frame-plan structure, reused
	 * across frames while the document is unchanged (pan/zoom never rebuilds
	 * them). Keys are compared by reference — valtio snapshots keep identity
	 * for unchanged subtrees. Never written while element overrides are
	 * active: the overrides map is mutated in place, so identity cannot prove
	 * it unchanged. Cleared when text layout reshapes local bounds without a
	 * document mutation (see setOnRequestRender).
	 */
	private framePlanStructureCache: {
		objects: Document["objects"];
		layerNodes: Document["layerNodes"];
		layerTree: Document["layerTree"];
		artboards: Document["artboards"];
		appearancePresets: Document["appearancePresets"];
		transients: ReadonlyMap<string, TransientElementEntry> | undefined;
		mergedElementsMap: Map<string, AnyArtObject>;
		structure: FramePlanStructure;
	} | null = null;
	// Sized for the larger of the two blit layouts that share it: the backdrop
	// blit's 12 floats and the pane bake's 16 (BLIT_WITH_MASK_SHADER).
	private readonly backdropBlitPool = {
		f32: new Float32Array(16),
		buffers: [] as GPUBuffer[],
		index: 0,
	};
	private backdropBlitBGCache = new MaskedBlitBindGroupCache();

	public constructor(
		device: GPUDevice,
		canvasFormat: GPUTextureFormat,
		pipelines: {
			strokePipeline: GPURenderPipeline;
			fillPipeline: GPURenderPipeline;
			stripPipeline: GPURenderPipeline;
			gradientFillPipeline: GPURenderPipeline;
			blitPipeline: GPURenderPipeline;
			blitPipelineRgba8: GPURenderPipeline;
			blitPipelineRgba32Float: GPURenderPipeline;
			compositePipeline: GPURenderPipeline;
			blitWithMaskPipeline: GPURenderPipeline;
			blitWithMaskChainPipeline: GPURenderPipeline;
			blitBackdropWithMaskPipeline: GPURenderPipeline;
			blitBackdropPunchPipeline: GPURenderPipeline;
			blitBackdropCoveragePipeline: GPURenderPipeline;
			blitGlassPunchPipeline: GPURenderPipeline;
			exposureBlitPipeline: GPURenderPipeline;
			quadBlitPipeline: GPURenderPipeline;
			meshBlitPipeline: GPURenderPipeline;
		},
		resources: {
			uniformBuffer: GPUBuffer;
			viewportUniformView: StructuredView;
			bindGroup: GPUBindGroup;
			viewportBindGroupLayout: GPUBindGroupLayout;
			blitBindGroupLayout: GPUBindGroupLayout;
			compositeBindGroupLayout: GPUBindGroupLayout;
			exposureBlitBindGroupLayout: GPUBindGroupLayout;
			gradientBindGroupLayout: GPUBindGroupLayout;
			transformsBindGroupLayout: GPUBindGroupLayout;
			gradientUniformView: StructuredView;
			gradientStopsView: StructuredView;
			sampler: GPUSampler;
			nearestSampler: GPUSampler;
			filterRenderer: FilterRenderer;
			backdropCaptureManager: BackdropCaptureManager;
			textRenderer?: TextRenderer;
			gradientTextureGenerator: GradientTextureGenerator;
			meshGradientTextureGenerator: MeshGradientTextureGenerator;
			dummyGradientBindGroup: GPUBindGroup;
			dummyMaskBindGroup: GPUBindGroup;
			maskBindGroupLayout: GPUBindGroupLayout;
			stripGeometryBindGroupLayout: GPUBindGroupLayout;
			blitWithMaskBindGroupLayout: GPUBindGroupLayout;
			maskChainBindGroupLayout: GPUBindGroupLayout;
			cacheManager: RenderCacheManager;
			brushTextureManager: BrushTextureStore;
			imageTextures: ImageTextureStore;
		},
		canvasId: string,
	) {
		this.device = device;
		this.canvasFormat = canvasFormat;
		this.canvasId = canvasId;
		this.softProofPass = new SoftProofPass(device, canvasFormat);

		this.strokePipeline = pipelines.strokePipeline;
		this.fillPipeline = pipelines.fillPipeline;
		this.stripPipeline = pipelines.stripPipeline;
		this.blitPipeline = pipelines.blitPipeline;
		this.blitPipelineRgba8 = pipelines.blitPipelineRgba8;
		this.blitPipelineRgba32Float = pipelines.blitPipelineRgba32Float;
		this.compositePipeline = pipelines.compositePipeline;
		this.blitWithMaskPipeline = pipelines.blitWithMaskPipeline;
		this.blitWithMaskChainPipeline = pipelines.blitWithMaskChainPipeline;
		this.blitBackdropWithMaskPipeline = pipelines.blitBackdropWithMaskPipeline;
		this.blitBackdropPunchPipeline = pipelines.blitBackdropPunchPipeline;
		this.blitBackdropCoveragePipeline = pipelines.blitBackdropCoveragePipeline;
		this.blitGlassPunchPipeline = pipelines.blitGlassPunchPipeline;
		this.exposureBlitPipeline = pipelines.exposureBlitPipeline;
		this.quadBlitPipeline = pipelines.quadBlitPipeline;
		this.meshBlitPipeline = pipelines.meshBlitPipeline;

		this.bindGroup = resources.bindGroup;
		this.viewportBindGroupLayout = resources.viewportBindGroupLayout;
		this.viewportBinding.active = this.mainViewportBinding;
		this.uniformScope = new UniformScope(
			device,
			resources.viewportBindGroupLayout,
			resources.viewportUniformView,
		);
		this.brushArena = new BufferArena(
			device,
			resources.viewportBindGroupLayout,
		);
		this.stampStore = new BoundedStampStore(device, {
			floatsPerStamp: DAB_INSTANCE_FLOATS,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			label: "Resident Dab Instances",
		});

		this.blitBindGroupLayout = resources.blitBindGroupLayout;
		this.compositeBindGroupLayout = resources.compositeBindGroupLayout;
		this.exposureBlitBindGroupLayout = resources.exposureBlitBindGroupLayout;
		this.exposureUniformBuffer = device.createBuffer({
			label: "Exposure Uniform Buffer",
			size: 16, // Minimum uniform buffer alignment
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});

		this.sampler = resources.sampler;
		this.nearestSampler = resources.nearestSampler;
		this.filterRenderer = resources.filterRenderer;
		this.imageTextures = resources.imageTextures.forCanvas(canvasId, () =>
			this.renderState.isExport
				? Number.POSITIVE_INFINITY
				: (this.viewportState.current?.zoom ?? 1),
		);

		this.backdropCaptureManager = resources.backdropCaptureManager;

		this.textState.renderer = resources.textRenderer ?? null;

		this.transformsBindGroupLayout = resources.transformsBindGroupLayout;
		this.stripGeometryBindGroupLayout = resources.stripGeometryBindGroupLayout;
		this.dummyGradientBindGroup = resources.dummyGradientBindGroup;
		this.dummyMaskBindGroup = resources.dummyMaskBindGroup;
		this.renderState.currentMaskBindGroup = this.dummyMaskBindGroup;
		this.maskBindGroupLayout = resources.maskBindGroupLayout;
		this.cacheManager = resources.cacheManager;
		this.blitWithMaskBindGroupLayout = resources.blitWithMaskBindGroupLayout;
		this.maskChainBindGroupLayout = resources.maskChainBindGroupLayout;
		this.viewportManager = new ViewportManager(
			device,
			resources.uniformBuffer,
			resources.viewportUniformView,
			resources.transformsBindGroupLayout,
			this.elementHierarchy,
		);

		this.gradient = {
			pipeline: pipelines.gradientFillPipeline,
			bindGroupLayout: resources.gradientBindGroupLayout,
			textureGenerator: resources.gradientTextureGenerator,
			meshTextureGenerator: resources.meshGradientTextureGenerator,
			uniformView: resources.gradientUniformView,
			stopsView: resources.gradientStopsView,
			sampler: null,
			bufferPool: [],
			drawIndex: 0,
			// Create a 1x1 placeholder texture for non-free gradient bind groups
			placeholderTexture: device.createTexture({
				label: "Gradient Placeholder Texture",
				size: { width: 1, height: 1 },
				format: "rgba8unorm",
				usage: GPUTextureUsage.TEXTURE_BINDING,
			}),
			placeholderStorageBuffer: device.createBuffer({
				label: "Gradient Placeholder Storage",
				size: 256,
				usage: GPUBufferUsage.STORAGE,
			}),
		};

		this.cache = new DocumentCache({
			device: this.device,
			canvasFormat: this.canvasFormat,
			compositeState: this.compositeState,
			viewportState: this.viewportState,
			deferDestroy: (tex) => this.offscreen.deferDestroy(tex),
		});

		this.stripFrame = new StripRenderer(
			this.device,
			this.stripPipeline,
			this.stripGeometryBindGroupLayout,
		);

		this.texturePool = new TexturePool(this.device);
		this.brushRenderer = new BrushRenderer({
			device: this.device,
			canvasFormat: this.canvasFormat,
			textures: resources.brushTextureManager,
			transformsBindGroupLayout: this.transformsBindGroupLayout,
			maskBindGroupLayout: this.maskBindGroupLayout,
			texturePool: this.texturePool,
			bufferArena: this.brushArena,
			deferDestroy: (texture) => this.offscreen.deferDestroy(texture),
		});

		// Cache fields below are accessor properties, not construction-time
		// snapshots: the cache manager swaps its active document scope between
		// frames, so capturing an instance here would pin a stale scope.
		const cacheManager = this.cacheManager;
		this.elements = new ElementRenderer({
			device: this.device,
			canvasFormat: this.canvasFormat,
			getBindGroup: () => this.viewportBinding.active.bindGroup,
			sampler: this.sampler,
			strokePipeline: this.strokePipeline,
			fillPipeline: this.fillPipeline,
			blitBindGroupLayout: this.blitBindGroupLayout,
			filterRenderer: this.filterRenderer,
			viewportState: this.viewportState,
			renderState: this.renderState,
			assetState: this.assetState,
			images: this.imageTextures,
			textState: this.textState,
			gradient: this.gradient,
			dummyGradientBindGroup: this.dummyGradientBindGroup,
			dummyMaskBindGroup: this.dummyMaskBindGroup,
			stripFrame: this.stripFrame,
			getTransformsBuffer: () => this.viewportManager.transformsStorageBuffer,
			getRasterFrame: () => this.getRasterFrame(),
			getGpuTransform: (slot: number) =>
				this.viewportManager.getGpuTransform(slot),
			get outlineCache() {
				return cacheManager.outline;
			},
			get stripCache() {
				return cacheManager.strip;
			},
			get gradientCache() {
				return cacheManager.gradient;
			},
			getMaskBindGroup: () => this.renderState.currentMaskBindGroup,
			getTransientMaskBindGroup: (transientId: string) =>
				this.inlineMaskEntries.get(transientId)?.bindGroup ?? null,
			getComposedTransform: this.getComposedTransform,
			getLocalBounds: (elementId: string) =>
				this.elementHierarchy.localBounds.get(elementId) ?? null,
			getTransformsBindGroup: () => this.transformsBindGroup,
			brushRenderer: this.brushRenderer,
			getStamps: this.getStamps,
			getBrushDrawBindings: () => this.brushDrawBindings(),
			getCompoundPathGeometryCache: () => this.cacheManager.compoundPath,
			getBlendCache: () => this.cacheManager.blend,
			getMeshWarpCache: () => this.cacheManager.meshWarp,
			getTransformIndex: (elementId: string) =>
				this.viewportManager.getTransformIndex(elementId),
			blitTextureToCanvas: (...args) =>
				this.composite.blitTextureToCanvas(...args),
			blitQuadToCanvas: (...args) => this.composite.blitQuadToCanvas(...args),
			blitMeshToCanvas: (...args) => this.composite.blitMeshToCanvas(...args),
			getParentGroupMap: () => this.elementHierarchy.parentMap,
			resolvePatternTexture: (defId: string) =>
				this.resolvePatternTexture(defId),
			getScene3DContext: () => this.scene3dContextProvider?.() ?? null,
			getRasterScale: () => this.getRasterScale(),
		});

		this.composite = new CompositeRenderer({
			device: this.device,
			canvasFormat: this.canvasFormat,
			getBindGroup: () => this.viewportBinding.active.bindGroup,
			sampler: this.sampler,
			nearestSampler: this.nearestSampler,
			blitPipeline: this.blitPipeline,
			blitGlassPunchPipeline: this.blitGlassPunchPipeline,
			compositePipeline: this.compositePipeline,
			quadBlitPipeline: this.quadBlitPipeline,
			meshBlitPipeline: this.meshBlitPipeline,
			blitBindGroupLayout: this.blitBindGroupLayout,
			compositeBindGroupLayout: this.compositeBindGroupLayout,
			blitWithMaskBindGroupLayout: this.blitWithMaskBindGroupLayout,
			dummyGradientBindGroup: this.dummyGradientBindGroup,
			dummyMaskBindGroup: this.dummyMaskBindGroup,
			viewportState: this.viewportState,
			getTransformsBindGroup: () => this.transformsBindGroup,
			getCache: () => this.cache,
			writeViewportUniformsToGPU: (vp, w, h) =>
				this.writeViewportUniformsToGPU(vp, w, h),
			getBlendModeIndex: (bm) => this.elements.getBlendModeIndex(bm),
			getCompositionModeIndex: (cm) =>
				this.elements.getCompositionModeIndex(cm),
			deferDestroy: (tex) => this.offscreen.deferDestroy(tex),
		});

		this.washCompositor = new WashCompositor(
			this.device,
			this.texturePool,
			this.canvasFormat,
		);
		this.backdropCaptureManager.setTexturePool(this.texturePool);
		this.backdropEffectCoordinator = new BackdropEffectCoordinator(
			this.device,
			this.texturePool,
			this.backdropCaptureManager,
		);

		// Register this canvas with any backdrop-composite filter handlers (glass
		// extrude) so they own its per-canvas driver, then collect the drivers to
		// invoke generically — CanvasLayer keeps only the pass-lifecycle seam.
		// Cache fields are accessors (see the ElementRenderer deps note above).
		const backdropResources: BackdropEffectCanvasResources = {
			texturePool: this.texturePool,
			get appearanceCache() {
				return cacheManager.appearance;
			},
			getParentGroupMap: () => this.elementHierarchy.parentMap,
			get compoundPathCache() {
				return cacheManager.compoundPath;
			},
			renderElementToTexture: (encoder, el, bounds, elementsMap, rasterScale) =>
				this.offscreen.renderElementToTexture(
					encoder,
					el,
					bounds,
					elementsMap,
					rasterScale,
					true,
				),
			resolvePatternTexture: (defId: string) =>
				this.resolvePatternTexture(defId),
			resolveTextOutline: (el) => this.resolveTextOutline(el),
			requestTextOutline: (el) => this.requestTextOutline(el),
			imageLoadState: this.imageLoadState,
			deferDestroy: (tex) => this.offscreen.deferDestroy(tex),
			canvasFormat: this.canvasFormat,
			backdropEffectCoordinator: this.backdropEffectCoordinator,
		};
		for (const handler of this.filterRenderer.getHandlers().values()) {
			handler.attachCanvas?.(this.canvasId, backdropResources);
		}
		// The mixing stroke driver is built here rather than by a filter
		// handler: mixing is a brush route, not a filter processor, but it
		// needs the identical inline-composite seam glass uses (read the live
		// composite below the element at its z-order).
		this.mixStrokeRenderer = new MixStrokeRenderer({
			device: this.device,
			canvasFormat: this.canvasFormat,
			texturePool: this.texturePool,
			coordinator: this.backdropEffectCoordinator,
			uniformScope: this.uniformScope,
			brush: this.brushRenderer,
			getTransformIndex: (elementId) =>
				this.viewportManager.getTransformIndex(elementId),
			getTransformsBindGroup: () => this.transformsBindGroup ?? undefined,
			getMaskBindGroup: () => this.renderState.currentMaskBindGroup,
			getTransformsBuffer: () => this.viewportManager.transformsStorageBuffer,
			getBackdropContentKey: (elementId, bounds) =>
				this.backdropContentKeyFor(elementId, bounds),
			getRasterScale: () => this.getRasterScale(),
			getWorldBounds: this.worldBoundsOf,
		});
		// Blur strokes read the composite below them the same way.
		this.blurStrokeRenderer = new BlurStrokeRenderer({
			device: this.device,
			canvasFormat: this.canvasFormat,
			texturePool: this.texturePool,
			coordinator: this.backdropEffectCoordinator,
			uniformScope: this.uniformScope,
			brush: this.brushRenderer,
			getTransformIndex: (elementId) =>
				this.viewportManager.getTransformIndex(elementId),
			getTransformsBindGroup: () => this.transformsBindGroup ?? undefined,
			getMaskBindGroup: () => this.renderState.currentMaskBindGroup,
			getStamps: this.getStamps,
			getRasterScale: () => this.getRasterScale(),
			getWorldBounds: this.worldBoundsOf,
			isLiveGeometry: (elementId) =>
				this.renderState.liveGeometryElementIds.has(elementId),
		});
		this.backdropDrivers = [
			...[...this.filterRenderer.getHandlers().values()]
				.map((h) => h.getBackdropEffectDriver?.(this.canvasId) ?? null)
				.filter((d): d is BackdropEffectDriver => d !== null),
			this.mixStrokeRenderer,
			this.blurStrokeRenderer,
		];

		this.offscreen = new OffscreenPresenter({
			device: this.device,
			canvasFormat: this.canvasFormat,
			viewportBindGroupLayout: resources.viewportBindGroupLayout,
			sampler: this.sampler,
			getBindGroup: () => this.viewportBinding.active.bindGroup,
			blitBindGroupLayout: this.blitBindGroupLayout,
			getTransformsBindGroup: () => this.transformsBindGroup,
			strokePipeline: this.strokePipeline,
			dummyGradientBindGroup: this.dummyGradientBindGroup,
			dummyMaskBindGroup: this.dummyMaskBindGroup,
			blitWithMaskPipeline: this.blitWithMaskPipeline,
			blitWithMaskChainPipeline: this.blitWithMaskChainPipeline,
			blitWithMaskBindGroupLayout: this.blitWithMaskBindGroupLayout,
			maskChainBindGroupLayout: this.maskChainBindGroupLayout,
			viewportState: this.viewportState,
			renderState: this.renderState,
			compositeState: this.compositeState,
			filterRenderer: this.filterRenderer,
			uniformScope: this.uniformScope,
			texturePool: this.texturePool,
			getTransformIndex: (elementId: string) =>
				this.viewportManager.getTransformIndex(elementId),
			getComposedTransform: this.getComposedTransform,
			getAncestorMatrix: (id) => this.viewportManager.getAncestorMatrix(id),
			setActiveBindGroup: (entry, replace) => {
				if (entry) {
					if (replace) {
						this.setViewportBinding(entry);
					} else {
						this.pushViewportBinding(entry);
					}
				} else {
					this.popViewportBinding();
				}
			},
			renderElements: (...args) => this.renderElements(...args),
			dispatchElementDirect: (...args) =>
				this.elements.dispatchElementDirect(...args),
			renderClipShapeToMask: (...args) =>
				this.elements.renderClipShapeToMask(...args),
			blitQuadToCanvas: (pass, texture, corners, opacity, uvRect) =>
				this.composite.blitQuadToCanvas(
					pass,
					texture,
					corners,
					opacity,
					uvRect,
				),
			getElementMaskBindGroup: (elementId) =>
				this.inlineMaskEntries.get(elementId)?.bindGroup ??
				this.dummyMaskBindGroup,
			getElementPostMasks: (elementId) => this.resolveSubtreeMasks(elementId),
			renderGroupAppearances: (...args) => this.renderGroupAppearances(...args),
			getRasterFrame: () => this.getRasterFrame(),
			getClipParentMask: (groupId) => this.resolveClipParentMask(groupId),
			isBackdropElement: (elementId) =>
				this.activeFramePlan?.backdropEntries.has(elementId) ?? false,
			composeBackdrop: (...args) => this.composeBackdrop(...args),
			blitBakeWithCoverage: (...args) => this.blitBakeWithCoverage(...args),
			hasIsolatedWashAppearances: (elementId) =>
				this.hasIsolatedWashAppearances(elementId),
			renderIsolatedWashAppearances: (encoder, elementId) => {
				if (!this.hasIsolatedWashAppearances(elementId)) {
					return null;
				}
				const framePlan = this.activeFramePlan!;
				const fp = framePlan.filterPlans.get(elementId)!;
				return (
					this.renderIsolatedAppearances(
						encoder,
						fp,
						framePlan!.elementsMap,
						this.getRasterScale(),
					)?.source ?? null
				);
			},
			getRasterScale: () => this.getRasterScale(),
		});

		this.clipMaskAtlas = this.createClipMaskAtlas();

		this.defRasterizer = new DefRasterizer({
			scope: this.canvasId,
			onEvicted: (textureUid) =>
				this.brushRenderer.textures.removeDefTexture(textureUid),
		});
		this.frameDefRasterizer = new DefRasterizer({
			scope: this.canvasId,
			onEvicted: (textureUid) =>
				this.brushRenderer.textures.removeDefTexture(textureUid),
			retireTexture: (texture) => this.offscreen.deferDestroy(texture),
		});

		// A batch flush encodes ribbon draws mid-loop — the geometry run
		// batcher must emit its pending merged draw first (paint order).
	}

	/** `callback` asks for a frame that keeps the cached composite and bakes
	 *  one more strip of the store around it. */
	public setOnRequestPartialRender(callback: () => void): void {
		this.onRequestPartialRender = callback;
	}

	/** Whether a text layout or a brush texture this canvas drew without is
	 *  still on its way. */
	public get isLoadingResources(): boolean {
		return (
			this.textState.pendingPathLoads.size > 0 ||
			this.assetState.pendingBrushTextureLoads.size > 0
		);
	}

	public setOnRequestRender(callback: () => void): void {
		this.onRequestRender = callback;
		this.textState.onRequestRender = callback;
		this.assetState.onRequestRender = callback;
		this.textState.onLocalBoundsChanged = () => {
			// Text layout resolves asynchronously and reshapes local bounds
			// without any document mutation, so the cached frame-plan structure
			// (whose world bounds bake those local bounds in) must be rebuilt.
			this.framePlanStructureCache = null;
			this.viewportManager.markTransformsDirty();
			callback();
		};
	}

	public setOnPumpFrame(callback: (() => void) | null): void {
		this.assetState.onPumpFrame = callback ?? undefined;
	}

	/** Install the Scene3D subsystem accessor (null provider = scene3d skipped). */
	public setScene3DContextProvider(
		provider: () => Scene3DRenderContext | null,
	): void {
		this.scene3dContextProvider = provider;
	}

	public setOnTextBoundsComputed(
		callback: (
			elementId: string,
			bounds: WorldBBox,
			localBounds: LocalBBox,
		) => void,
	): void {
		this.textState.onTextBoundsComputed = callback;
	}

	public updateViewport(
		viewport: Viewport,
		width: number,
		height: number,
	): void {
		this.setViewportUniforms(viewport, width, height);
	}

	/**
	 * Delegate to ViewportManager.
	 */
	private setViewportUniforms(
		viewport: Viewport,
		width: number,
		height: number,
	): void {
		this.viewportManager.setViewportUniforms(viewport, width, height);
	}

	private writeViewportUniformsToGPU(
		viewport: Viewport,
		width: number,
		height: number,
	): void {
		this.viewportManager.writeViewportUniformsToGPU(viewport, width, height);
	}

	private restoreViewportUniformsToGPU(): void {
		this.viewportManager.restoreViewportUniformsToGPU();
	}

	/**
	 * Blit a driver's baked solids at their own bounds/quad, then put back the
	 * geometry pipeline state the blit pipeline replaced — the same handoff the
	 * override-layer blit does, since the next element in the run draws through
	 * the geometry path and would otherwise inherit the blit's bindings.
	 */
	private blitBackdropFreeLayers(
		pass: GPURenderPassEncoder,
		layers: readonly BlitLayer[],
		alpha: number,
	): void {
		for (const layer of layers) {
			const layerAlpha = alpha * (layer.opacity ?? 1);
			if (layer.placement.kind === "world-quad") {
				this.composite.blitQuadToCanvas(
					pass,
					layer.texture.texture,
					layer.placement.quad,
					layerAlpha,
					layer.placement.uvRect,
				);
			} else {
				this.composite.blitTextureToCanvas(
					pass,
					layer.texture.texture,
					layer.placement.bounds,
					layerAlpha,
					layer.placement.uvRect,
					this.blitPipeline,
				);
			}
			pass.setPipeline(this.strokePipeline);
			pass.setBindGroup(0, this.viewportBinding.active.bindGroup);
			// biome-ignore lint/style/noNonNullAssertion: bound for the whole run.
			pass.setBindGroup(1, this.transformsBindGroup!);
			pass.setBindGroup(2, this.dummyGradientBindGroup);
			pass.setBindGroup(3, this.renderState.currentMaskBindGroup);
		}
	}

	/**
	 * Whether an element's pixels reach the canvas as a texture blit rather than
	 * through the geometry pipeline.
	 *
	 * This is the line that decides where a mask can be applied: the geometry
	 * pipeline samples the mask itself through BG3, while every blit runs its
	 * own pipeline and ignores it, so those elements need the mask multiplied
	 * into their texture afterwards. A new blit-drawn element type is a change
	 * to this predicate and nothing else.
	 */
	private drawsViaTexture(
		element: AnyArtObject,
		filterPlanIds: ReadonlySet<string>,
		backdropEntries: ReadonlyMap<string, BackdropElementEntry>,
	): boolean {
		if (element.type === "image") return true;
		if (filterPlanIds.has(element.id)) return true;
		// A backdrop-filter element composites its filtered backdrop through
		// processBackdropElement's blit, which applies the subtree masks itself.
		if (backdropEntries.has(element.id)) return true;
		// Glass solids are deliberately kept out of the filter plans — they
		// compose against the live backdrop mid-pass instead — so the plan set
		// alone does not see them.
		return this.backdropDrivers.some((driver) =>
			driver.hasInlineComposite(element),
		);
	}

	/** Whether this frame draws a clip group's child inline through its mask. */
	private drawsClipGroupInline(groupId: string): boolean {
		return this.inlineClipGroupIds.has(groupId);
	}

	private resolveClipParentMask(groupId: string): AssignedMask | null {
		const key = this.clipParentMaskKeys.get(groupId);
		return key != null ? (this.maskEntriesByKey.get(key) ?? null) : null;
	}

	private resolveSubtreeMasks(elementId: string): readonly AssignedMask[] {
		const plan = this.activeMaskApplicationPlans.get(elementId);
		if (plan?.kind !== "subtree-composite") return [];
		return plan.masks.flatMap((mask) => {
			const entry = this.maskEntriesByKey.get(mask.key);
			return entry ? [entry] : [];
		});
	}

	/**
	 * Collect clip groups, pre-render masks, build assignment, and
	 * re-upload transforms with mask info.
	 */
	private applyClipMasks(
		encoder: GPUCommandEncoder,
		elementsMap: Map<string, AnyArtObject>,
		framePlan: RendererFramePlan,
		/** The region this frame draws. A viewport-driven frame bakes the whole
		 *  margined store, so masks are culled against that and not the visible
		 *  viewport — an owner in the margin otherwise draws unmasked, and a
		 *  later pan blits it into view that way. Null disables culling. */
		drawRegion: BoundingBox | null,
		filter?: ReadonlySet<string>,
	): void {
		// An underlay plan leaves the element on its ordinary draw route, so it
		// neither isolates a group nor turns the element into a texture blit.
		const filterPlanIds = new Set(
			[...framePlan.filterPlans.values()]
				.filter((plan) => !plan.underlay)
				.map((plan) => plan.elementId),
		);
		framePlan.groupCompositionPlans.clear();
		// A group with none of these composites as a passthrough, which is what
		// a group without a plan means.
		const filteredGroups = [...filterPlanIds].flatMap((id) => {
			const element = elementsMap.get(id);
			return element && isGroup(element) ? [element] : [];
		});
		for (const element of new Set([
			...this.isolatingGroupsOf(elementsMap),
			...filteredGroups,
		])) {
			framePlan.groupCompositionPlans.set(
				element.id,
				planGroupComposition({
					hasOwnMask: groupHasOwnMask(element),
					hasOwnClip: element.clipPathId != null,
					hasOpacity: (element.opacity ?? 1) !== 1,
					hasFilter: filterPlanIds.has(element.id),
					isIsolated: element.isolated === true,
					isKnockout: isKnockoutGroup(element),
					dependsOnBackdrop: this.backdropDrivers.some((driver) =>
						driver.hasInlineComposite(element),
					),
				}),
			);
		}
		// Fast path: skip collection when the document has neither clip groups
		// nor object masks.
		if (
			!this.viewportManager.hasClipGroups &&
			!this.viewportManager.hasObjectMasks
		) {
			framePlan.maskApplicationPlans.clear();
			this.maskEntriesByKey.clear();
			this.inlineMaskEntries.clear();
			this.inlineClipGroupIds.clear();
			this.clipParentMaskKeys.clear();
			return;
		}

		const boundsContext: WorldBoundsContext = {
			elementsMap,
			localBoundsCache: this.elementHierarchy.localBounds,
			parentGroupMap: this.elementHierarchy.parentMap,
			ancestorMatrixOf: (id) => this.viewportManager.getAncestorMatrix(id),
		};
		let clipGroups = this.viewportManager.hasClipGroups
			? collectClipGroups(
					boundsContext,
					this.clipGroupsOf(elementsMap),
					drawRegion,
					(element, union) => {
						// A group filter (or baked solid) paints past the group's flat
						// bounds; count that so a spill into view is not culled.
						const plan = framePlan.filterPlans.get(element.id);
						if (plan) union(plan.textureBounds);
						for (const driver of this.backdropDrivers) {
							driver.unionSolidBounds(element, union);
						}
					},
				)
			: [];
		let objectMasks = this.viewportManager.hasObjectMasks
			? collectObjectMasks(boundsContext, drawRegion, (element, union) => {
					// A filtered element paints into its expanded texture bounds,
					// and a baked solid paints its projection — both past the
					// element bounds the mask texture would otherwise be sized to.
					const plan = framePlan.filterPlans.get(element.id);
					if (plan) union(plan.textureBounds);
					for (const driver of this.backdropDrivers) {
						driver.unionSolidBounds(element, union);
					}
				})
			: [];

		// Export/copy: keep only masks owned by an element inside the target
		// subtree, so a front object's clip/object mask never lands in the shared
		// atlas or the frame's mask application plans.
		if (filter) {
			clipGroups = clipGroups.filter((g) => filter.has(g.groupId));
			objectMasks = objectMasks.filter((m) => filter.has(m.ownerId));
		}

		// A clip group inside a mesh warp clips the warped members, so its mask
		// must come from the warped clip path — the document's own (unwarped)
		// entry above would cut the wrong shape.
		const meshClipGroups = this.collectMeshWarpClipGroups(elementsMap);

		// Warp transients are not document elements, so they own no transform slot
		// and would fall back to the shared identity slot 0 — a clip mask written
		// there would leak onto everything else. Reserve slots (inheriting the
		// container's transform, which is what they draw under) before the atlas
		// renders the mask, so the clip path lands in the members' space.
		// A clip path stroke is no document element either. It draws under a
		// slot of its own with the clip path's transform: the clip path's slot
		// carries the mask its clip shape is drawn into the atlas with.
		const clipPathStrokes = this.clipGroupsOf(elementsMap).flatMap((group) => {
			const stroke = this.clipPathStrokeCache.getStrokeElement(group, (id) =>
				elementsMap.get(id),
			);
			return stroke ? [{ group, stroke }] : [];
		});
		this.viewportManager.reserveAuxiliaryMaskSlots([
			...meshClipGroups.flatMap((group) =>
				[group.id, ...group.memberIds].map((id) => ({
					id,
					inheritFromId: group.meshId,
				})),
			),
			...clipPathStrokes.map(({ group, stroke }) => ({
				id: stroke.id,
				inheritFromId: group.clipPathId as string,
			})),
		]);

		const requests: MaskRenderRequest[] = [
			...clipGroups.map((entry) => ({
				key: entry.maskKey,
				sources: [entry.clipPath],
				coverBounds: entry.groupBounds,
				mode: "silhouette" as const,
				parentKey: entry.parentMaskKey,
			})),
			...meshClipGroups.map((entry) => ({
				key: clipMaskKey(entry.id),
				sources: [entry.clipPath as AnyArtObject],
				coverBounds: entry.bounds,
				mode: "silhouette" as const,
				// The warped clip path lives only in the warp cache.
				dependencyRoots: [entry.meshId],
			})),
			...objectMasks.map((entry) => ({
				key: objectMaskKey(entry.ownerId),
				sources: entry.sources,
				coverBounds: entry.ownerBounds,
				mode: "appearance" as const,
			})),
		];

		const maskBakePlan = this.clipMaskAtlas.planBake(
			requests,
			elementsMap,
			drawRegion,
		);

		// Mask content is drawn outside the layer walk, so it has no filter plan
		// of its own. Build and run one first: an appearance that replaces the
		// element's render (a 3D solid) suppresses the flat look, so without its
		// filter the content would contribute nothing to the mask at all. A mask
		// served from its cached texture draws no content, so its content's
		// filters are left out.
		const maskContentIds = collectMaskContentIds(objectMasks, elementsMap);
		const bakedMaskContentIds = collectMaskContentIds(
			objectMasks.filter((entry) =>
				maskBakePlan.bakedKeys.has(objectMaskKey(entry.ownerId)),
			),
			elementsMap,
		);
		const maskFilteredTextures = new Map<string, FilteredTextureInfo>();
		if (bakedMaskContentIds.size > 0) {
			// Mask content is stored in its owner's space and drawn through the
			// owner's world transform, so its plans are sized from there too.
			const maskPlans = buildFilterPlansForElements(
				[...bakedMaskContentIds]
					.map((id) => elementsMap.get(id))
					.filter((element): element is AnyArtObject => element != null),
				elementsMap,
				this.filterRenderer,
				this.elementHierarchy.localBounds,
				(elementId) => this.viewportManager.getAncestorMatrix(elementId),
			);
			if (maskPlans.size > 0) {
				this.executeFilterPlans(encoder, maskFilteredTextures, framePlan, [
					...maskPlans.values(),
				]);
			}
			// A repeat draws only through its bake, and bakeRepeats walks the
			// layers, which mask content is never on. Bake it here, under the
			// owner's frame the content is stored in.
			const rasterScale = this.getRasterScale();
			const boundsCache = this.elementHierarchy.localBounds;
			for (const id of bakedMaskContentIds) {
				const element = elementsMap.get(id);
				if (!element || !isRepeat(element)) continue;
				const info = this.offscreen.bakeRepeat(
					encoder,
					element,
					this.viewportManager.getAncestorMatrix(id),
					elementsMap,
					rasterScale,
					boundsCache,
					maskFilteredTextures,
				);
				if (info) maskFilteredTextures.set(id, info);
			}
			this.restoreViewportUniformsToGPU();
		}

		this.clipMaskAtlas.preRender(
			encoder,
			maskBakePlan,
			elementsMap,
			maskFilteredTextures,
		);
		// The frame bakes whatever solids the mask content contains, exactly as
		// it does for a document element, whether or not a mask is drawn from
		// them. Those bakes are not part of the document, so they are dropped
		// before the end-of-frame flush composites them and a shape used purely
		// as a mask shows up as an object too.
		if (maskContentIds.size > 0) {
			for (const driver of this.backdropDrivers) {
				driver.discardFrameEntries?.(maskContentIds);
			}
		}
		// These textures exist only to be baked into the mask, so unlike the
		// frame's filtered textures nothing downstream reads them and nothing
		// else will hand them back. Left alone they leak once per rebuild.
		for (const info of maskFilteredTextures.values()) {
			releaseRenderSurface(info.source);
			releaseRenderSurface(info.output);
			if (info.coverage?.kind === "frame-owned") info.coverage.release();
			for (const layer of info.overrideLayers ?? []) {
				releaseRenderSurface(layer);
				if (layer.coverage?.kind === "frame-owned") layer.coverage.release();
			}
		}
		this.restoreViewportUniformsToGPU();

		this.inlineMaskEntries.clear();
		this.maskEntriesByKey.clear();
		this.inlineClipGroupIds.clear();
		this.clipParentMaskKeys.clear();
		this.frameClipGroups.clear();
		for (const entry of clipGroups) {
			this.frameClipGroups.set(entry.groupId, entry);
			if (entry.parentMaskKey != null) {
				this.clipParentMaskKeys.set(entry.groupId, entry.parentMaskKey);
			}
		}

		if (requests.length === 0) {
			framePlan.maskApplicationPlans.clear();
			return;
		}

		const { assignment, maskApplicationPlans, masksByKey, inlineClipGroupIds } =
			buildMaskAssignment(
				clipGroups,
				objectMasks,
				elementsMap,
				this.clipMaskAtlas,
				(element) =>
					this.drawsViaTexture(
						element,
						filterPlanIds,
						framePlan.backdropEntries,
					),
				(element) =>
					this.backdropDrivers.some((driver) =>
						driver.hasInlineComposite(element),
					),
				(path) => collectDrawableAppearances(path, this.filterRenderer).length,
				filterPlanIds,
				this.renderState.editingScopeStack.at(-1)?.id,
				this.elementHierarchy.parentMap,
			);
		for (const [elementId, plan] of maskApplicationPlans) {
			framePlan.maskApplicationPlans.set(elementId, plan);
		}
		this.maskEntriesByKey = masksByKey;
		this.inlineClipGroupIds = inlineClipGroupIds;
		this.maskBoundsContext = boundsContext;

		// A clip path stroke draws right over its group, so it takes the masks
		// the group itself is drawn with.
		for (const { group, stroke } of clipPathStrokes) {
			const mask = assignment.get(group.id);
			if (mask) assignment.set(stroke.id, mask);
		}

		// Hand each clipped transient its warped mask (slots were reserved above).
		for (const group of meshClipGroups) {
			const entry = this.clipMaskAtlas.getMaskEntry(clipMaskKey(group.id));
			if (!entry) continue;
			for (const memberId of group.memberIds) {
				assignment.set(memberId, entry);
			}
		}

		// Write only mask fields to the GPU buffer, avoiding full rebuild.
		this.viewportManager.writeMaskInfoOnly(assignment);

		// Build per-element mask entry lookup for BG3 switching and outer mask bounds.
		for (const [elementId, maskInfo] of assignment) {
			this.inlineMaskEntries.set(elementId, maskInfo);
		}
	}

	/** World transform of an element with every ancestor composed in; identity
	 *  for ids the transform buffer does not know (transient previews). */
	private getComposedTransform = (elementId: string): ElementTransform =>
		this.viewportManager.getComposedTransformCache().get(elementId) ??
		createIdentityTransform();

	/** How much of the frame's document's image resource `resourceUid` is loaded. */
	private imageLoadState = (
		resourceUid: string,
		elementId?: string,
	): ImageLoadState => {
		const resource = this.assetState.currentResources[resourceUid];
		return resource ? this.imageTextures.stateOf(resource, elementId) : "none";
	};

	/** Where an element is drawn this frame: its bounds carried through the
	 *  containers above it, as the transform buffer composes them. */
	private worldBoundsOf = (element: AnyArtObject): WorldBBox =>
		planBoundsOf(
			element,
			this.activeFramePlan!.elementsMap,
			null,
			this.elementHierarchy.localBounds,
			this.viewportManager.getAncestorMatrix(element.id),
		);

	/** Clip groups living inside mesh warp containers, warped with their members. */
	private collectMeshWarpClipGroups(
		elementsMap: Map<string, AnyArtObject>,
	): Array<MeshWarpClipGroup & { meshId: string; bounds: BoundingBox }> {
		const result: Array<
			MeshWarpClipGroup & { meshId: string; bounds: BoundingBox }
		> = [];
		for (const element of this.meshesOf(elementsMap)) {
			const { clipGroups } = this.elements.resolveMeshWarp(
				element,
				elementsMap,
			);
			if (clipGroups.length === 0) continue;
			// The clip path draws through the mesh's transform like its members, so
			// the mask must cover the mesh's world footprint.
			const bounds = calculateElementBounds(
				element,
				elementsMap,
				this.elementHierarchy.localBounds,
			);
			for (const group of clipGroups) {
				result.push({ ...group, meshId: element.id, bounds });
			}
		}
		return result;
	}

	private updateTransformsBuffer(
		elementsMap: Map<string, AnyArtObject>,
		maskMap?: ReadonlyMap<string, MaskEntry>,
	): void {
		this.viewportManager.updateTransformsBuffer(elementsMap, maskMap);
	}

	private updateViewportBoundsCache(): void {
		this.viewportManager.updateViewportBoundsCache();
	}

	/** Destroy textures that were deferred during the frame. Call after submit. */
	public flushDeferredDestroys(): void {
		this.offscreen.flushDeferredDestroys();
	}

	public getCanvasFormat(): GPUTextureFormat {
		return this.canvasFormat;
	}

	/** Mark the transform buffer as dirty so the next render re-uploads it. */
	public markTransformsDirty(): void {
		this.elementHierarchy.clear();
		this.viewportManager.markTransformsDirty();
	}

	/** Snapshot the current viewport state for save/restore around export renders. */
	public getViewportSnapshot(): {
		viewport: Viewport | null;
		width: number;
		height: number;
	} {
		return {
			viewport: this.viewportState.current
				? { ...this.viewportState.current }
				: null,
			width: this.viewportState.width,
			height: this.viewportState.height,
		};
	}

	/**
	 * Blit a canvasFormat texture to an rgba8unorm texture for CPU readback.
	 * The caller must have set viewport uniforms to match the export area.
	 */
	public convertToRgba8unorm(
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		output: GPUTexture,
		centerX: number,
		centerY: number,
		worldWidth: number,
		worldHeight: number,
	): void {
		const blitPass = encoder.beginRenderPass({
			label: "Format Conversion (canvasFormat → rgba8unorm)",
			colorAttachments: [
				{
					view: output.createView(),
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		this.composite.blitTextureToCanvas(
			blitPass,
			source,
			centeredBounds(centerX, centerY, worldWidth, worldHeight),
			1.0,
			FULL_BLIT_UV_RECT,
			this.blitPipelineRgba8,
		);
		blitPass.end();
	}

	/**
	 * Blit a canvasFormat texture to an rgba32float texture for HDR CPU readback.
	 */
	public convertToRgba32Float(
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		output: GPUTexture,
		centerX: number,
		centerY: number,
		worldWidth: number,
		worldHeight: number,
	): void {
		const blitPass = encoder.beginRenderPass({
			label: "Format Conversion (canvasFormat → rgba32float)",
			colorAttachments: [
				{
					view: output.createView(),
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		this.composite.blitTextureToCanvas(
			blitPass,
			source,
			centeredBounds(centerX, centerY, worldWidth, worldHeight),
			1.0,
			FULL_BLIT_UV_RECT,
			this.blitPipelineRgba32Float,
		);
		blitPass.end();
	}

	/**
	 * Show a canvasFormat texture on the canvas, scaled to fit inside it and
	 * surrounded by `surroundColor`. The caller must have set viewport uniforms
	 * to match the export area.
	 */
	public presentExportFrame(
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		canvasTexture: GPUTexture,
		surroundColor: RawRGBA,
		centerX: number,
		centerY: number,
		worldWidth: number,
		worldHeight: number,
	): void {
		const presentPass = encoder.beginRenderPass({
			label: "Export Frame Presentation",
			colorAttachments: [
				{
					view: canvasTexture.createView(),
					clearValue: surroundColor,
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		const fit = Math.min(
			canvasTexture.width / source.width,
			canvasTexture.height / source.height,
		);
		const width = source.width * fit;
		const height = source.height * fit;
		// Whole-pixel offsets keep a frame that already fits from being
		// resampled half a pixel off.
		presentPass.setViewport(
			Math.floor((canvasTexture.width - width) / 2),
			Math.floor((canvasTexture.height - height) / 2),
			width,
			height,
			0,
			1,
		);
		this.composite.blitTextureToCanvas(
			presentPass,
			source,
			centeredBounds(centerX, centerY, worldWidth, worldHeight),
		);
		presentPass.end();
	}

	/**
	 * Draw the open scene editor's view over the whole canvas, on top of the
	 * frame `render` just encoded for `request`. Frees the view while no
	 * editor is open.
	 */
	public encodeScene3DEditorView(
		encoder: GPUCommandEncoder,
		canvasTexture: GPUTexture,
		request: FrameRequest,
	): void {
		const camera = request.scene3dEditorCamera;
		const element = request.isolatedElementId
			? request.document.objects[request.isolatedElementId]
			: undefined;
		const viewport = this.viewportState.current;
		if (!camera || !element || !isScene3D(element) || !viewport) {
			this.elements.releaseScene3DEditorView();
			return;
		}

		const { width, height } = this.viewportState;
		const pass = encoder.beginRenderPass({
			label: "Scene3D Editor View",
			colorAttachments: [
				{
					view: canvasTexture.createView(),
					loadOp: "load",
					storeOp: "store",
				},
			],
		});
		const corner = (x: number, y: number) =>
			screenToWorld(x, y, viewport, width, height);
		this.elements.renderScene3DEditorView(
			pass,
			element,
			this.activeElementsMap ??
				new Map(Object.entries(request.document.objects)),
			camera,
			[
				corner(0, 0),
				corner(width, 0),
				corner(width, height),
				corner(0, height),
			],
			(viewport.zoom * canvasTexture.width) / width,
		);
		pass.end();
	}

	/**
	 * Toggle outline view: render raw pre-process vector paths, filled text
	 * glyphs, image/3D frames, mesh cages, and mask sources color-coded by
	 * element type, skipping paint, brushes, filters, and compositing.
	 */
	public setOutlineView(enabled: boolean): void {
		if (this.outlineViewEnabled === enabled) return;
		this.outlineViewEnabled = enabled;
		this.invalidateCompositeFrameCache();
	}

	/**
	 * Toggle pixel preview: render the document at the rasterization scale
	 * (Document.rasterizationDpi / 72) instead of the viewport zoom and present
	 * it with nearest sampling, so the raster grid is visible when zoomed in.
	 */
	public setPixelPreview(enabled: boolean): void {
		if (this.pixelPreviewEnabled === enabled) return;
		this.pixelPreviewEnabled = enabled;
		// The cached composite frame was rendered at the other density; a zoom
		// gesture right after toggling must not reproject it.
		this.invalidateCompositeFrameCache();
	}

	public setPanMarginPx(px: number): void {
		this.panMarginPx = px;
	}

	/** Split `bytes` among this canvas's GPU caches. Each cache evicts down to
	 *  its share the next time it stores; the filtered-element cache follows
	 *  at the next document frame (see lendGpuCacheBudget). */
	public setGpuCacheBudgetBytes(bytes: number): void {
		const budget = splitGpuCacheBudget(bytes);
		this.gpuCacheBudgetBytes = bytes;
		this.texturePoolFloorBytes = budget.texturePool;
		this.mixStrokeRenderer?.setMaxResultCacheBytes(budget.mixStrokeResults);
		this.washResults.setMaxBytes(budget.washResults);
		this.stampStore.setMaxBytes(budget.residentDabs);
		this.stripFrame.setPageBudgetBytes(budget.stripPages);
	}

	/**
	 * Upload or clear the soft proof 3D LUT used by the final display pass.
	 */
	public setSoftProofLut(lut: SoftProofLutResult | null): void {
		if (lut) {
			this.softProofPass.setLut(lut.data, lut.size);
		} else {
			this.softProofPass.clearLut();
		}
	}

	/**
	 * Apply HDR exposure as a final fullscreen blit pass.
	 * Multiplies RGB by pow(2, exposure) while preserving alpha.
	 */
	private applyExposurePass(
		encoder: GPUCommandEncoder,
		source: GPUTexture,
		targetView: GPUTextureView,
		exposure: number,
	): void {
		const maxNits = HDR_MAX_NITS;
		const edrHeadroom = HDR_EDR_HEADROOM;
		this.device.queue.writeBuffer(
			this.exposureUniformBuffer,
			0,
			new Float32Array([exposure, maxNits, edrHeadroom]),
		);

		if (!this.exposureBindGroup) {
			const sourceView = source.createView();
			this.exposureBindGroupSourceView = sourceView;
			this.exposureBindGroup = this.device.createBindGroup({
				layout: this.exposureBlitBindGroupLayout,
				entries: [
					{ binding: 0, resource: { buffer: this.exposureUniformBuffer } },
					{ binding: 1, resource: this.nearestSampler },
					{ binding: 2, resource: sourceView },
				],
			});
		}

		const pass = encoder.beginRenderPass({
			label: "Exposure Post-Process",
			colorAttachments: [
				{
					view: targetView,
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		pass.setPipeline(this.exposureBlitPipeline);
		pass.setBindGroup(0, this.exposureBindGroup);
		pass.draw(6);
		pass.end();
	}

	public render(
		encoder: GPUCommandEncoder,
		_textureView: GPUTextureView,
		canvasTexture: GPUTexture,
		request: FrameRequest,
		profiler?: GPUTimingProfiler | null,
	): CanvasFrameTransaction | null {
		this.renderState.scene3dEditorCamera = request.scene3dEditorCamera ?? null;
		const {
			document,
			editingScopeStack,
			isolatedElementId,
			strategy = RenderStrategy.full,
			getDefRevision,
			boundsCache,
			disableViewportCulling,
			elementFilter,
			clearColorOverride,
			volatileElementIds,
			transientElements,
		} = request;
		this.settleLastGestureFrame(strategy);

		// Persistent renderState object — set every frame so a prior export
		// render never leaks its flag into the next interactive frame.
		this.renderState.isExport = request.isExport ?? false;
		this.renderState.excludeDrafts = request.excludeDrafts ?? false;
		this.renderState.currentMaskBindGroup = this.dummyMaskBindGroup;
		this.inlineMaskEntries.clear();

		// Only a full-viewport, non-preview, non-subset render produces a frame
		// worth caching for later viewport-only blits. Export/clipboard subsets
		// (elementFilter), volatile elements (tool/session/playback previews) and
		// export frames must never contaminate the cache.
		this.captureCompositeFrameThisFrame =
			!this.renderState.isExport &&
			!elementFilter &&
			!volatileElementIds?.size &&
			!transientElements?.size;

		// Content strategies (full / fullTransformOnly) keep the draw region at
		// the viewport; every other capture-eligible frame is viewport-driven and
		// bakes the whole store (see fullStoreBakeThisFrame).
		const drawsViewFirst = this.shouldDrawViewFirst(strategy);
		this.lastFrameDrewViewFirst = drawsViewFirst;
		this.fullStoreBakeThisFrame =
			this.captureCompositeFrameThisFrame &&
			strategy !== RenderStrategy.full &&
			strategy !== RenderStrategy.fullTransformOnly &&
			!drawsViewFirst;
		this.partialRedrawStoreRegion = null;

		// A tracked content change on an ordinary live frame may redraw only the
		// changed region, and a viewport-only frame only the part of the new
		// store the cached composite does not hold, restoring the rest from the
		// cache. Modes that change how the whole frame composites (isolation,
		// HDR/proof, pixel preview's texel snap) fall back to the full render.
		const isViewportFrame =
			strategy === RenderStrategy.viewportBlit ||
			strategy === RenderStrategy.viewportSettle;
		const hasTrackedContentChange =
			(strategy === RenderStrategy.full ||
				strategy === RenderStrategy.fullTransformOnly) &&
			request.changedElements != null &&
			request.changedElements.upserted.size +
				request.changedElements.deleted.size >
				0;
		this.partialRedrawCandidate =
			this.captureCompositeFrameThisFrame &&
			(isViewportFrame ||
				hasTrackedContentChange ||
				strategy === RenderStrategy.overlayOnly) &&
			!editingScopeStack?.length &&
			isolatedElementId == null &&
			request.hdrExposure == null &&
			request.softProof !== true &&
			!this.pixelPreviewEnabled &&
			!this.outlineViewEnabled;

		// Text axis paths are guides: collect them fresh each frame so paths
		// render again the moment their referencing text (or its binding) goes
		// away, without relying on the opacity restore bookkeeping.
		const textAxisPathIds = this.textAxisPathIdsOf(document.objects);
		this.renderState.textAxisPathIds =
			textAxisPathIds.size > 0 ? textAxisPathIds : null;
		this.renderState.paintedAxisPathIds =
			textAxisPathIds.size > 0 ? new Set() : null;
		this.renderState.currentZoom =
			this.viewportManager.viewportState.current?.zoom ?? 1;

		// Store encoder for use by sub-methods (renderElements, etc.)
		this.activeEncoder = encoder;
		this.activeDocument = document;
		// Bind the element caches to this document's scope — the single choke
		// point both the interactive path and export/preview renders go through,
		// so a transient-document render (brush preview) swaps to its own cache
		// set instead of pruning the main document's. No save/restore needed:
		// every render re-binds for its own document, including frames
		// interleaved with an awaiting export.
		this.cacheManager.setActiveDocument(document.id);
		this.activeDefs = getDefRevision
			? { rasterizer: this.defRasterizer, getRevision: getDefRevision }
			: this.beginUncachedDefFrame();
		this.activeProfiler = profiler ?? null;

		this.recycleFramePools();

		// Reuse precomputed SpatialIndex bounds when available.
		this.renderState.boundsCache = boundsCache ?? null;
		this.renderState.localBoundsCache = this.elementHierarchy.localBounds;
		if (!this.viewportState.current) return null;
		if (
			strategy === RenderStrategy.viewportBlit &&
			this.captureCompositeFrameThisFrame
		) {
			this.requestStoreImages(document.resources);
		}

		// viewportBlit: a viewport-only interaction frame. With a valid cached
		// composite that still covers the visible world, blit + reproject it and
		// skip the whole document render. viewportSettle blits only when the
		// cache is exact for the viewport (same zoom, unrotated) and no bake
		// still waits for its re-bake at the current density, so the gesture
		// ends at full quality. HDR/soft-proof frames, a missing cache and a pan
		// past the store margin fall through to a normal render (which
		// re-centers the store and refreshes the cache via the capture pass).
		if (isViewportFrame) {
			const needsPostProcess =
				request.hdrExposure != null || request.softProof === true;
			if (
				!needsPostProcess &&
				this.compositeFrameCache.valid &&
				this.cache.compositeFrameTexture &&
				this.cachedFrameCoversViewport() &&
				(strategy === RenderStrategy.viewportBlit
					? this.isReanchorOnHold() ||
						!this.storeDriftExceeds(STORE_REANCHOR_STEP_PX)
					: !this.progressiveBakeDeferred &&
						this.staleBakeDraws.size === 0 &&
						!this.storeFillPending &&
						!this.imageRedrawPending &&
						!this.hasExternalImageStateDrift(document) &&
						this.cachedFrameMatchesViewportDensity())
			) {
				return this.renderViewportBlit(encoder, canvasTexture, profiler);
			}
			if (
				!needsPostProcess &&
				(request.blitStaleComposite ||
					(strategy === RenderStrategy.viewportBlit &&
						(performance.now() < this.staleBlitHeldUntil ||
							this.lastFullRedrawMs >= STALL_FULL_REDRAW_MS) &&
						this.mayLeaveViewUndrawn()))
			) {
				const blit = this.renderViewportBlit(encoder, canvasTexture, profiler);
				if (blit) return blit;
			}
			// Fall through: render this frame normally and capture it.
		}
		const documentFrameStart = performance.now();
		this.beginDocumentFrame();
		const isDocumentFrame =
			strategy === RenderStrategy.full ||
			strategy === RenderStrategy.fullTransformOnly;
		// The frame plan reads cached local bounds before the transforms buffer
		// recomposes anything, so a changed element's bounds — and its
		// ancestors', which aggregate them — must go now. This walks the parent
		// edges, so it runs before the transient rebuild forgets them. A
		// shape-preserving move leaves the moved elements' own bounds valid, so
		// only their ancestors go.
		if (isDocumentFrame && request.changedElements) {
			if (strategy === RenderStrategy.fullTransformOnly) {
				const { upserted, deleted } = request.changedElements;
				this.elementHierarchy.invalidateAncestorBounds(
					new Set([...upserted, ...deleted]),
					(id) => document.objects[id],
				);
			} else {
				this.elementHierarchy.applyChanges(request.changedElements);
			}
		}
		// Transient (preview) elements carry their own transforms and parent
		// relations, so the transforms buffer must be rebuilt whenever the
		// transient set changes — even on non-full strategies. While transients
		// exist their map mutates in place (identity never changes), so rebuild
		// every frame; with none, there is nothing to rebuild. Normalizing to
		// null before comparing matters: a raw `undefined !== null` compare is
		// true on EVERY transient-less frame and would silently rebuild and
		// re-upload all transforms during pan/zoom.
		const transients = transientElements ?? null;
		if (transients !== this.lastTransientElements || transients != null) {
			const previous = this.lastTransientElements;
			this.lastTransientElements = transients;
			// Top-level, normally blended paths have no parent relations: their
			// slots alone are recomposed, and those of the ones that left.
			if (
				(!transients || drawAboveTheirLayers(transients)) &&
				(!previous || drawAboveTheirLayers(previous))
			) {
				const upserted = new Set(
					[...(transients?.values() ?? [])].map((entry) => entry.element.id),
				);
				const deleted = new Set(
					[...(previous?.values() ?? [])]
						.map((entry) => entry.element.id)
						.filter((id) => !upserted.has(id)),
				);
				this.viewportManager.markElementTransformsDirty(
					{ upserted, deleted },
					false,
				);
			} else {
				this.viewportManager.markTransformsDirty();
			}
		}
		// Full document updates invalidate brush stamp caches and transform
		// buffer. Geometry caches (flatten, stroke, fill) are
		// self-validating so only stale entries for deleted elements are pruned.
		// The prune scans every cache key, and only deletions give it work — a
		// tracked change set with no deletions proves there are none, so the
		// scan is skipped (an untracked frame must still take it).
		const needsDeletionPrune =
			!request.changedElements || request.changedElements.deleted.size > 0;
		if (isDocumentFrame) {
			if (needsDeletionPrune) {
				this.cacheManager.onDocumentChange(document.objects);
				this.washResults.prune(document.objects);
				this.mixStrokeRenderer?.pruneResults(document.objects);
			}
			// With a tracked change set, only the changed elements' transforms
			// (and their bounds-coupled ancestors/descendants) are recomposed;
			// an untracked frame falls back to the full rebuild. fullTransformOnly
			// preserves the moved elements' own local bounds (shape-preserving
			// moves); full drops them.
			if (request.changedElements) {
				this.viewportManager.markElementTransformsDirty(
					request.changedElements,
					strategy === RenderStrategy.fullTransformOnly,
				);
			} else {
				if (strategy === RenderStrategy.full) this.elementHierarchy.clear();
				this.viewportManager.markTransformsDirty();
			}
			// A tracked change set drops only the masks it touches, keeping every
			// other mask's bind group identity stable — the masked-bake cache
			// hashes on it, so a blanket drop re-baked every masked element on
			// every content frame. An untracked frame still drops everything.
			if (request.changedElements) {
				this.clipMaskAtlas.invalidateChanged(
					new Set([
						...request.changedElements.upserted,
						...request.changedElements.deleted,
					]),
				);
			} else {
				this.clipMaskAtlas.invalidateAll();
			}
			// The filtered-element cache is push-invalidated per document
			// change. Resolving the change set against container edges needs
			// the merged elements map, so record it here and let
			// renderDocument apply it. An untracked full render proves
			// nothing about what changed — clear it all. A render that
			// preserves the target's caches neither uses the cache nor stands
			// for the target's own frames, which track their changes without
			// it.
			if (request.changedElements) {
				this.pendingFilterCacheChanges = new Set([
					...request.changedElements.upserted,
					...request.changedElements.deleted,
				]);
			} else if (!request.preservesTargetCaches) {
				this.cacheManager.filteredElement.clear();
			}
		}
		// A shared def edit changes pattern pixels without an element delta.
		if (
			!request.preservesTargetCaches &&
			request.defRevision !== this.lastFilterCacheDefRevision
		) {
			this.lastFilterCacheDefRevision = request.defRevision;
			this.cacheManager.filteredElement.clear();
		}
		const exposure = request.hdrExposure ?? 0;
		const outlineViewActive =
			this.outlineViewEnabled &&
			!this.renderState.isExport &&
			request.clearColorOverride == null;
		const needsExposurePass = !outlineViewActive && request.hdrExposure != null;
		// Soft proof and HDR exposure are mutually exclusive (print simulation
		// is inherently SDR). If both arrive, exposure wins and proof is skipped.
		// Outline view renders diagnostic UI palette colors directly in sRGB.
		const needsProofPass =
			!outlineViewActive &&
			!needsExposurePass &&
			request.softProof === true &&
			this.softProofPass.hasLut();
		const needsPostProcess = needsExposurePass || needsProofPass;

		// When a post-process pass is needed, render to an intermediate texture
		// first, then apply the pass (HDR exposure or soft proof LUT) as a
		// final blit to the canvas.
		let renderTargetTexture = canvasTexture;

		if (needsPostProcess) {
			if (
				!this.postProcessIntermediate ||
				this.postProcessIntermediate.width !== canvasTexture.width ||
				this.postProcessIntermediate.height !== canvasTexture.height
			) {
				this.postProcessIntermediate?.destroy();
				this.exposureBindGroup = null;
				this.exposureBindGroupSourceView = null;
				this.postProcessIntermediate = this.device.createTexture({
					label: "Post-Process Intermediate",
					size: {
						width: canvasTexture.width,
						height: canvasTexture.height,
					},
					format: this.canvasFormat,
					usage:
						GPUTextureUsage.RENDER_ATTACHMENT |
						GPUTextureUsage.TEXTURE_BINDING |
						GPUTextureUsage.COPY_SRC |
						GPUTextureUsage.COPY_DST,
				});
			}
			renderTargetTexture = this.postProcessIntermediate;
		}

		// Render document to target (canvas or intermediate).
		let filteredTextures: Map<string, FilteredTextureInfo>;
		const graph = new FrameGraph();
		const renderTarget = graph.importTexture(
			renderTargetTexture,
			"render-target",
		);
		filteredTextures = this.renderDocument(
			encoder,
			document,
			{
				graph,
				renderTarget,
				changedElements: request.changedElements,
			},
			editingScopeStack,
			isolatedElementId,
			profiler,
			disableViewportCulling,
			elementFilter,
			clearColorOverride,
			volatileElementIds,
			transientElements,
			request.paintArtboardBackgrounds,
		);
		if (needsPostProcess && this.postProcessIntermediate) {
			const swapchain = graph.importTexture(canvasTexture, "swapchain");
			graph.addPass("Post-Process Blit", {
				reads: [renderTarget],
				writes: [swapchain],
				execute: (ctx) => {
					if (!this.postProcessIntermediate) return;
					// renderTarget imports the post-process intermediate; swapchain
					// imports the canvas texture. Resolve both through the graph.
					if (needsExposurePass) {
						this.applyExposurePass(
							ctx.encoder,
							ctx.get(renderTarget),
							ctx.view(swapchain),
							exposure,
						);
					} else {
						this.softProofPass.apply(
							ctx.encoder,
							ctx.view(renderTarget),
							ctx.view(swapchain),
						);
					}
				},
			});
		}
		const transaction = this.executeFrame(graph, encoder, filteredTextures);
		const documentFrameEnd = performance.now();
		this.viewUndrawnSince = null;
		const documentFrameMs = documentFrameEnd - documentFrameStart;
		if (strategy === RenderStrategy.viewportBlit) {
			this.lastGestureFrameStart = documentFrameStart;
		}
		// A partial redraw is the least a full one costs here.
		this.lastFullRedrawMs = this.lastFrameWasPartial
			? Math.max(this.lastFullRedrawMs, documentFrameMs)
			: documentFrameMs;
		this.reanchorHeldUntil =
			documentFrameEnd + documentFrameMs * REANCHOR_HOLD_FACTOR;
		this.updateViewportBoundsCache();
		// The filter bakes decide which bakes wait while the graph executes,
		// so the follow-up frame is asked for only after it. A
		// gesture frame asks for none: the follow-up would make the next gesture
		// frame redraw the whole store instead of its partial redraw. The
		// settle frame that re-renders after a zoom asks instead. A frame that
		// is not captured asks for none either: its follow-up would keep the
		// same preview overrides and defer again every frame. The next
		// captured frame defers and asks in its place.
		// A frame that drew the view alone, or one more strip around what the
		// cache held, leaves the rest of the store to frames that each bake a
		// strip and keep everything baked so far. Those frames bake no filter
		// for the cache, so a deferred bake asks for nothing while they run.
		// A gesture's blit frames leave the fill where it was.
		if (strategy !== RenderStrategy.viewportBlit) {
			this.storeFillPending =
				this.captureCompositeFrameThisFrame &&
				(this.lastFrameDrewViewFirst ||
					(this.storeFillPending && this.lastFrameWasPartial)) &&
				!this.cachedFrameCoversStore();
		}
		// A stale bake the cache drew is replaced by frames that each re-bake
		// some and redraw only where those were drawn. The view-first frame and
		// the strips cut content at their edges, which a frame of the whole
		// store draws a few texels differently, so the frame that replaced the
		// last stale bake asks for one such frame, as any other deferred bake
		// does.
		if (this.storeFillPending || this.imageRedrawPending) {
			if (strategy !== RenderStrategy.viewportBlit) {
				this.onRequestPartialRender?.();
			}
		} else if (
			this.captureCompositeFrameThisFrame &&
			strategy !== RenderStrategy.viewportBlit
		) {
			this.dropUncachedStaleBakeDraws();
			if (this.staleBakeDraws.size > 0) this.onRequestPartialRender?.();
			else if (this.progressiveBakeDeferred || this.staleBakeRedraws.size > 0) {
				this.onRequestRender?.();
			}
		}
		return transaction;
	}

	/**
	 * Recycle the per-frame pooled GPU resources left by the previous frame —
	 * the begin-frame counterpart to releaseFrameResources. Budget eviction runs
	 * here (after the prior frame's submit) so destroyed textures are no longer
	 * referenced by in-flight command buffers.
	 */
	private recycleFramePools(): void {
		this.uniformScope.resetFrame();
		this.brushArena.rewind();
		this.stampStore.flushPendingReleases();
		this.outlineViewRenderer?.beginFrame();
		this.composite.resetFrame();
		this.offscreen.resetFrame();
		this.filterRenderer.flushPendingDestroy();
		// All scopes, not just the active one: a scope deactivated mid-frame must
		// still release the buffers it deferred.
		this.cacheManager.flushPendingDestroy();
		// Unpin the previous frame's filtered bakes so budget eviction can
		// reach them again.
		this.cacheManager.filteredElement.beginFrame();
		this.stripFrame.beginFrame();
		this.backdropBlitBGCache.trim(this.backdropBlitPool.index);
		this.backdropBlitPool.index = 0;
	}

	/**
	 * Advance the idle clocks of the caches that free unused GPU resources,
	 * evicting what expired. Only document frames count: a composite-blit
	 * frame uses none of these resources, so counting it would age out the
	 * working set while the user merely moves the selection. Runs after
	 * recycleFramePools so the textures it released are stamped with the
	 * frame that last used them, and before anything is encoded.
	 */
	private beginDocumentFrame(): void {
		this.washResults.beginDocumentFrame();
		this.clipMaskAtlas.beginFrame();
		this.filterRenderer.beginFrame();
		// Last: the evictions above return their textures to this pool.
		this.texturePool.resetFrame(this.viewportState.current?.zoom);
		this.lendGpuCacheBudget();
	}

	/**
	 * Give the filtered-element cache the part of this canvas's GPU cache
	 * budget the other caches leave unused, measured after this frame's
	 * evictions. Shrinking it back when the others grow evicts at once.
	 *
	 * The texture pool counts as its own budget, the working set it keeps so
	 * a frame does not free and re-allocate its textures, rather than as the
	 * idle textures it holds now. That budget moves only with the canvas
	 * size, so a heavy frame returning its textures to the pool leaves the
	 * lent budget where it was.
	 */
	private lendGpuCacheBudget(): void {
		const otherCachesBytes =
			this.texturePool.getBudgetBytes() +
			(this.mixStrokeRenderer?.residentBytes ?? 0) +
			this.washResults.residentBytes +
			this.stampStore.residentBytes +
			this.stripFrame.residentBytes;
		this.cacheManager.setFilteredElementMaxBytes(
			filteredElementBudgetBytes(this.gpuCacheBudgetBytes, otherCachesBytes),
		);
	}

	/**
	 * Execute the frame's graph and release every per-frame resource, on both
	 * the success and the throw paths. The single owner of frame
	 * commit/abort/release: a throw in graph.execute (device loss, a pass bug)
	 * must not leak tile pins, frame textures, backdrop captures/pyramids or
	 * filter bakes, or wedge LRU eviction and exhaust the atlas. Only the tile
	 * "ready" promotion is success-only — an unbaked reservation must stay a
	 * miss for a later frame to re-bake or evict.
	 */
	private executeFrame(
		graph: FrameGraph,
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
	): CanvasFrameTransaction {
		try {
			graph.execute(encoder, this.texturePool);
		} finally {
			this.releaseFrameResources(filteredTextures);
		}
		let settled = false;
		return {
			commit: () => {
				if (settled) return;
				settled = true;
			},
			abort: () => {
				if (settled) return;
				settled = true;
			},
		};
	}

	/** Return every resource this frame leased to the deferred-destroy pool /
	 *  the tile store. Called from executeFrame's finally, so it runs whether the
	 *  frame submitted or threw. */
	private releaseFrameResources(
		filteredTextures: Map<string, FilteredTextureInfo>,
	): void {
		for (const info of filteredTextures.values()) {
			releaseRenderSurface(info.source);
			releaseRenderSurface(info.output);
			if (info.coverage?.kind === "frame-owned") info.coverage.release();
			if (info.overrideLayers) {
				for (const layer of info.overrideLayers) {
					releaseRenderSurface(layer);
					if (layer.coverage?.kind === "frame-owned") layer.coverage.release();
				}
			}
		}
		// Backdrop-composite drivers' baked solids share the frame-local lifetime
		// of filteredTextures, as do the coordinator's captures + pyramid levels.
		for (const driver of this.backdropDrivers) {
			driver.releaseFrame((tex) => this.offscreen.deferDestroy(tex));
		}
		this.backdropEffectCoordinator.releaseFrame((tex) =>
			this.offscreen.deferDestroy(tex),
		);
		this.brushRenderer.endFrame();
		this.frameDefRasterizer.invalidateAll();
		// Per-frame release for filter handlers that own GPU resources (e.g.
		// extrude's opaque bake/normal textures) — mirrors the startFrame loop.
		for (const handler of this.filterRenderer.getHandlers().values()) {
			handler.releaseFrame?.((tex) => this.offscreen.deferDestroy(tex));
		}
		// Upload this frame's strip instances and coverage pages — after every
		// pass is encoded, before the orchestrator submits.
		this.stripFrame.finishFrame();
		this.offscreen.finishFrame();
	}

	/**
	 * Render full document (all layers and elements) to target texture.
	 */
	private renderDocument(
		encoder: GPUCommandEncoder,
		document: Document,
		fg: {
			graph: FrameGraph;
			renderTarget: FGTextureHandle;
			changedElements?: FrameRequest["changedElements"];
		},
		editingScopeStack?: EditingScope[],
		isolatedElementId?: string | null,
		profiler?: GPUTimingProfiler | null,
		disableViewportCulling?: boolean,
		elementFilter?: ReadonlySet<string>,
		clearColorOverride?: RawRGBA,
		volatileElementIds?: ReadonlySet<string>,
		transientElements?: ReadonlyMap<string, TransientElementEntry>,
		paintArtboardBackgrounds?: boolean,
	): Map<string, FilteredTextureInfo> {
		this.progressiveBakeBudget = this.renderState.isExport
			? Number.POSITIVE_INFINITY
			: PROGRESSIVE_BAKE_BYTES_PER_FRAME;
		this.progressiveBakeDeferred = false;
		this.staleBakeRedraws = EMPTY_ID_SET;
		this.gradient.drawIndex = 0;
		this.brushRenderer.beginFrame();
		// Reset each backdrop-composite driver's per-frame pools + inline-composed
		// tracking (glass extrude refraction), and the shared capture/pyramid
		// coordinator they sample through.
		this.backdropEffectCoordinator.beginFrame();
		this.washCompositor.beginFrame();
		for (const driver of this.backdropDrivers) {
			driver.beginFrame();
		}
		// Per-frame reset for filter handlers that own GPU state (e.g. the
		// extrude mesh pass's uniform pool).
		for (const handler of this.filterRenderer.getHandlers().values()) {
			handler.startFrame?.();
		}

		// Pre-compute viewport bounds once for all renderPath calls in this frame
		this.updateViewportBoundsCache();

		// Partial-redraw bookkeeping: the scissor never leaks across frames, and
		// the captured elements describe one document only.
		this.activePartialScissor = null;
		if (document.id !== this.lastBoundsDocumentId) {
			this.lastBoundsDocumentId = document.id;
			this.compositeFrameCache.elementsMap = null;
			this.compositeFrameCache.elementBounds = null;
		}

		// Disable CPU-side viewport culling for export/offscreen rendering.
		// Elements may have transforms that place them within the target
		// post-transform, but at pre-transform positions outside the viewport.
		if (disableViewportCulling) {
			this.viewportState.bounds = null;
		}

		// Store resources reference for image rendering
		this.assetState.currentResources = document.resources;

		// Store editing scope ID for isolation mode rendering
		this.renderState.editingScopeStack = editingScopeStack ?? [];
		this.renderState.isolatedElementId = isolatedElementId ?? null;

		// Build — or reuse — the merged elements map and the viewport-independent
		// frame-plan structure. Both derive purely from the document plus the
		// override/transient overlays, so document-invariant frames (pan/zoom)
		// reuse the previous frame's result instead of re-copying every object
		// and re-classifying every filter. Reuse and caching are disabled while
		// overrides are active (the map mutates in place, identity proves
		// nothing); the pre-override cache entry stays valid for after they end.
		const cachedPlan = this.framePlanStructureCache;
		const documentMatches =
			cachedPlan != null &&
			cachedPlan.objects === document.objects &&
			cachedPlan.layerNodes === document.layerNodes &&
			cachedPlan.layerTree === document.layerTree &&
			cachedPlan.artboards === document.artboards &&
			cachedPlan.appearancePresets === document.appearancePresets;
		// A tool preview that only adds paths above their layers leaves the
		// document's own map and structure as they are, so those are built
		// without the preview, kept, and extended by it each frame.
		const extendsDocumentPlan =
			transientElements != null && drawAboveTheirLayers(transientElements);
		const buildFor = (
			transients: typeof transientElements,
		): { map: Map<string, AnyArtObject>; structure: FramePlanStructure } => {
			const map = new Map<string, AnyArtObject>(
				Object.entries(document.objects),
			);
			if (transients) {
				for (const [, { element }] of transients) map.set(element.id, element);
			}
			// Expand appearance preset refs once here so the planner, bounds,
			// element renderers and caches only ever see concrete filters.
			resolveElementsMapAppearance(map, document);
			// Copy a render-replacing appearance (e.g. extrude3d) from a blend's keys
			// onto the blend so the generic filter system renders each interpolated
			// instance through it — no extrude-specific branch in the render path.
			hoistBlendInstanceAppearances(map, this.filterRenderer);
			// Share the ViewportManager's bounds cache so raw element bounds
			// computed here are reused in updateTransformsBuffer (avoids double calc).
			const structure = buildFramePlanStructure(
				document,
				this.filterRenderer.getHandlers(),
				false,
				this.elementHierarchy.localBounds,
				map,
				transients,
			);
			void this.prefetchTextOutlines(map);
			this.framePlanStructureCache = {
				objects: document.objects,
				layerNodes: document.layerNodes,
				layerTree: document.layerTree,
				artboards: document.artboards,
				appearancePresets: document.appearancePresets,
				transients,
				mergedElementsMap: map,
				structure,
			};
			return { map, structure };
		};
		let mergedElementsMap: Map<string, AnyArtObject>;
		let planStructure: FramePlanStructure;
		if (documentMatches && cachedPlan.transients === transientElements) {
			mergedElementsMap = cachedPlan.mergedElementsMap;
			planStructure = cachedPlan.structure;
		} else if (extendsDocumentPlan) {
			const base =
				documentMatches && cachedPlan.transients === undefined
					? {
							map: cachedPlan.mergedElementsMap,
							structure: cachedPlan.structure,
						}
					: buildFor(undefined);
			const previews = new Map(
				[...transientElements.values()].map(({ element }) => [
					element.id,
					element,
				]),
			);
			resolveElementsMapAppearance(previews, document);
			mergedElementsMap = new Map(base.map);
			for (const [id, element] of previews) mergedElementsMap.set(id, element);
			declareExtension(mergedElementsMap, base.map, previews);
			planStructure = extendFramePlanStructure(
				base.structure,
				mergedElementsMap,
				transientElements,
				this.filterRenderer.getHandlers(),
				false,
			);
		} else {
			({ map: mergedElementsMap, structure: planStructure } =
				buildFor(transientElements));
		}
		// Track the active elementsMap for def rasterization so live overrides
		// (tool drafts, transient layers) are reflected in pattern previews.
		this.activeElementsMap = mergedElementsMap;

		// Resolve the deferred filtered-element push-invalidation now that the
		// elements map (which knows every container kind's edges) exists: the
		// changed elements' render closure catches descendants an edited
		// container relocated, and each entry's stored dependency closure
		// catches containers whose children/sources were edited.
		if (this.pendingFilterCacheChanges) {
			const changed = this.pendingFilterCacheChanges;
			this.pendingFilterCacheChanges = null;
			this.cacheManager.filteredElement.evictChanged(
				changed,
				expandRenderFilter(new Set(changed), mergedElementsMap),
			);
		}
		// The filtered-element cache only participates in ordinary full-document
		// frames: partial renders (elementFilter) and isolation modes draw a
		// different subset than a cached bake represents. A frame without
		// viewport bounds (export, culling off) joins only with a change set:
		// untracked, it is a one-off render whose bakes the next frame could
		// not trust, while a tracked sequence of them (timelapse playback)
		// reuses every unchanged element's bake. Preview overrides/transients
		// bypass the cache per element instead of disabling the frame, so
		// dragging one element keeps every other filtered element's bake hot.
		let overrideIds: ReadonlySet<string> = EMPTY_ID_SET;
		let liveGeometryIds: ReadonlySet<string> = EMPTY_ID_SET;
		if (volatileElementIds?.size || transientElements?.size) {
			const allOverrides = new Set<string>(volatileElementIds);
			let liveSet: Set<string> | null = null;
			if (transientElements) {
				for (const entry of transientElements.values()) {
					allOverrides.add(entry.element.id);
					if (entry.liveGeometry) {
						liveSet ??= new Set<string>();
						liveSet.add(entry.element.id);
					}
				}
			}
			overrideIds = allOverrides;
			liveGeometryIds = liveSet ?? EMPTY_ID_SET;
		}
		this.renderState.transientElementIds = overrideIds;
		this.renderState.liveGeometryElementIds = liveGeometryIds;
		this.filterCacheFrame =
			!elementFilter &&
			!editingScopeStack?.length &&
			isolatedElementId == null &&
			(this.viewportState.bounds != null || fg.changedElements != null)
				? {
						overrideIds,
						blockedIds: overrideIds.size
							? expandRenderFilter(new Set(overrideIds), mergedElementsMap)
							: EMPTY_ID_SET,
					}
				: null;

		const outlineView =
			this.outlineViewEnabled &&
			!this.renderState.isExport &&
			clearColorOverride == null;
		// Pixel preview applies only to the editor's own view; exports and render
		// outputs pass their own background (same signal as the dot grid). Outline
		// view draws zoom-independent hairlines and suppresses raster-grid preview.
		const pixelPreview =
			this.pixelPreviewEnabled && !outlineView && clearColorOverride == null;
		// Live-canvas frames draw onto the world texel grid. Exports need exact
		// prebuf sizing, and pixel preview snaps to its own raster grid.
		const liveCanvasFrame =
			!this.renderState.isExport && !disableViewportCulling && !pixelPreview;
		// Store margin only on capture-eligible live-canvas frames: pixel
		// preview's world-grid texel snap has not been reconciled with the
		// margin, so its pans fall through to full renders.
		const storeMarginPx =
			this.captureCompositeFrameThisFrame && liveCanvasFrame
				? this.panMarginPx * this.pixelRatio
				: 0;
		// Derive this frame's plan (culling + backdrop segment slicing — cheap,
		// O(candidates + layers), no full element walk). It culls against the
		// whole store: a frame may draw anywhere in it, and an element there
		// without its filter plan or backdrop entry would draw wrong. The store
		// is not known yet, so the plan reaches wherever it can lie.
		const storeReachPx = storeReachPxOf(storeMarginPx);
		const framePlan: RendererFramePlan = {
			...buildFramePlanView(
				planStructure,
				this.viewportState.current!,
				this.viewportState.width + storeReachPx * 2,
				this.viewportState.height + storeReachPx * 2,
			),
			maskApplicationPlans: new Map(),
			groupCompositionPlans: new Map(),
			backdropRequests: new Map(),
			backdropHostIds: new Set(),
		};
		this.activeMaskApplicationPlans = framePlan.maskApplicationPlans;
		this.activeGroupCompositionPlans = framePlan.groupCompositionPlans;
		// Container routes (group offscreen) resolve wash filter plans through
		// this while the frame renders.
		this.activeFramePlan = framePlan;
		this.preFilterAnswers.clear();
		this.elementHierarchy.ensureParents(framePlan.elementsMap);
		this.filterSpread = outlineView
			? new Map()
			: collectFilterSpread(
					framePlan.filterPlans.values(),
					this.elementHierarchy.parentMap,
				);
		const {
			elementsMap,
			anyLayerNeedsCompositing,
			hasArtboards,
			clearColor: framePlanClearColor,
			localBoundsCache,
		} = framePlan;
		const clearColor = clearColorOverride ?? framePlanClearColor;
		// Note-paper dot background: only for the editor's empty canvas (no
		// artboards, no caller-supplied background — exports and render outputs
		// always pass clearColorOverride). The prebuf is cleared transparent
		// so the dots drawn in the final blit pass show through empty areas; the
		// final target still clears to white (clearColor).
		const dotGridBackground = !hasArtboards && clearColorOverride == null;
		const prebufClearColor: RawRGBA = dotGridBackground
			? { r: 0, g: 0, b: 0, a: 0 }
			: clearColor;
		const realCanvasWidth = this.viewportState.width;
		const realCanvasHeight = this.viewportState.height;
		const realViewportBounds =
			this.viewportState.current != null
				? getVisibleWorldBounds(
						this.viewportState.current,
						realCanvasWidth,
						realCanvasHeight,
					)
				: null;
		const maxTextureDimension = this.device.limits.maxTextureDimension2D;
		let { prebufWidth, prebufHeight, prebufZoom } = calculatePrebufDimensions({
			viewport: this.viewportState.current!,
			visibleBounds: realViewportBounds,
			canvasWidth: realCanvasWidth,
			canvasHeight: realCanvasHeight,
			maxTextureDimension,
			zoomOverride: pixelPreview ? this.getRasterScale() : undefined,
			marginPx: storeMarginPx,
		});
		const prebufViewport = {
			x: this.viewportState.current!.x,
			y: this.viewportState.current!.y,
			zoom: prebufZoom,
			rotation: 0,
		} satisfies Viewport;
		const anchor =
			this.fullStoreBakeThisFrame && storeMarginPx > 0
				? this.storeAnchorFor(prebufZoom, storeMarginPx)
				: null;
		if (anchor) {
			prebufViewport.x = anchor.x;
			prebufViewport.y = anchor.y;
		}
		if (pixelPreview || liveCanvasFrame) {
			// Anchor the raster grid to world space: snap the prebuf's min corner
			// to a texel multiple so panning never shifts texel boundaries within
			// world space (which would make pixels shimmer, and would keep a
			// re-anchored store from reusing the cached composite texel for
			// texel). A frame without a store (a vertex drag's preview) snaps too,
			// so its paths keep the sub-texel phase of their cached strips. One
			// extra texel of coverage absorbs the sub-texel snap shift at the
			// opposite edge. A corner already on the grid (a store kept at the
			// cached anchor) stays there despite float error.
			prebufWidth = Math.min(prebufWidth + 1, maxTextureDimension);
			prebufHeight = Math.min(prebufHeight + 1, maxTextureDimension);
			const texelWorld = 1 / prebufZoom;
			const left = prebufViewport.x - prebufWidth / (2 * prebufZoom);
			const bottom = prebufViewport.y - prebufHeight / (2 * prebufZoom);
			const snapDown = (v: number) =>
				Math.floor(v / texelWorld + 1e-6) * texelWorld - v;
			prebufViewport.x += snapDown(left);
			prebufViewport.y += snapDown(bottom);
		}
		// A world-grid prebuf at the canvas's own density, unrotated, maps each
		// texel onto one canvas pixel once the final blit shifts away the
		// sub-pixel offset the snap leaves. A document stretched over the
		// canvas is resampled anyway and stays where the world puts it.
		const storeMapsOneToOne =
			liveCanvasFrame &&
			this.canvasPixelsPerDocumentPixel === 1 &&
			this.viewportState.current!.rotation === 0 &&
			prebufZoom === this.viewportState.current!.zoom;
		const prebufVisibleBounds = getVisibleWorldBounds(
			prebufViewport,
			prebufWidth,
			prebufHeight,
		);
		// Draw region: what this frame actually renders (culling clamp, filter
		// bake clamp). Viewport-driven frames bake the whole margined store so
		// later pans blit; content-dirty frames keep it at the viewport so edits
		// never pay the margin's extra raster/bake area. The capture records it
		// as bakedWorldBounds — the region a blit may reveal.
		const drawRegionSource =
			storeMarginPx > 0 && !this.fullStoreBakeThisFrame && realViewportBounds
				? realViewportBounds
				: prebufVisibleBounds;
		// Reassigned to the dirty rect when this frame qualifies for a partial
		// redraw (see planPartialRedraw below, after the pass plan is known).
		// Declared before the Canvas Clear pass so its deferred execute closure
		// can see the plan chosen after the pass plan is built.
		let partialPlan: PartialRedrawPlan | null = null;
		let prebufViewportBounds: DrawRegion | null =
			disableViewportCulling || realViewportBounds == null
				? null
				: {
						minX: drawRegionSource.left,
						minY: drawRegionSource.bottom,
						maxX: drawRegionSource.right,
						maxY: drawRegionSource.top,
						width: drawRegionSource.width,
						height: drawRegionSource.height,
					};

		// Expand the top-level export selection to its full render subtree plus
		// its ancestor groups so the pre-passes that walk the whole elementsMap
		// (glass bake, clip/object masks, per-element filter plans) keep the
		// selection's descendants and containing groups but drop front siblings.
		// Undefined for normal renders (no elementFilter), which keeps every
		// pre-pass byte-for-byte unchanged.
		const exportSelection =
			elementFilter != null
				? expandRenderFilterWithAncestors(elementFilter, elementsMap)
				: undefined;
		const effectiveFilter = exportSelection?.filter;
		// The isolation pass redraws the editing scope over a dimmed copy of this
		// frame, so the frame leaves out what that pass redraws. Otherwise the
		// copy holds the scope's own content under the redraw, and a glass solid
		// in the scope refracts it.
		const editingScopeId = this.renderState.editingScopeStack.at(-1)?.id;
		const scopedLayer = findLayer(
			this.activeDocument?.layerNodes ?? {},
			editingScopeId,
		);
		const isolationRedrawnIds =
			editingScopeId == null ||
			this.viewportState.bounds == null ||
			this.compositeState.captureTexture == null
				? []
				: scopedLayer
					? scopedLayer.elementIds
					: this.renderState.isolatedElementId == null
						? [editingScopeId]
						: [];
		// A target nested in a group draws through its ancestor groups; the
		// ancestors' other children are skipped instead of dropped by the filter.
		const skipIds = new Set([
			...(exportSelection?.skipIds ?? []),
			...isolationRedrawnIds,
		]);
		const skipElementIds = skipIds.size > 0 ? skipIds : undefined;

		// Filter layer plans to include only target elements (for clipboard
		// export). `elements` (the flat per-layer array executeFilterPlans reads)
		// must be filtered too, or a front element's appearance filters still bake.
		const layerPlans = effectiveFilter
			? framePlan.layerPlans
					.map((lp) => ({
						...lp,
						elements: lp.elements.filter((el) => effectiveFilter.has(el.id)),
						opacity: 1.0,
					}))
					.filter((lp) => lp.elements.length > 0)
			: framePlan.layerPlans;

		// Upload transforms to GPU so that filter offscreen passes and
		// clipMaskAtlas.preRender can read the storage buffer.  When dirty
		// is false (viewport-only changes) this is a no-op.  When dirty is
		// true (element mutations) this writes transforms without mask info;
		// applyClipMasks will re-upload once more with mask info included.
		this.updateTransformsBuffer(elementsMap);
		const filteredTextures = new Map<string, FilteredTextureInfo>();
		if (!outlineView) {
			// Prepare phase for backdrop-composite geometry filters (glass extrude):
			// encode depth-tested mesh passes into frame-local textures before any
			// consumer pass opens (a depth pass cannot be nested inside another pass).
			// Must run before executeFilterPlans — per-appearance offscreen plans
			// composite the results too. Uses its own uniform buffers, so no viewport
			// re-sync is needed. Runs immediately (not as a graph pass):
			// inline-composite classification — buildPassPlan reads the frame
			// entries this bake registers, so they must exist before the plan is
			// built. Only what the layers draw as artwork bakes: a solid no layer
			// composes at its z-order would land on top of the frame in
			// flushRemaining, and renderElements composes none for a guide.
			const bakeFilter =
				effectiveFilter?.intersection(framePlan.drawnElementIds) ??
				framePlan.drawnElementIds;
			const drawsAsArtwork = (elementId: string): boolean => {
				if (!bakeFilter.has(elementId)) return false;
				const element = elementsMap.get(elementId);
				return !!element && !this.isInsideGuide(element, elementsMap);
			};
			for (const driver of this.backdropDrivers) {
				driver.prepareFrame(
					encoder,
					elementsMap,
					this.getRasterScale(),
					// The backdrop is captured straight out of the canvas, so one
					// capture texel is one device pixel and the zoom IS its
					// texels-per-world-px — at export scale just as much as on screen.
					this.viewportState.current?.zoom ?? 1,
					profiler,
					drawsAsArtwork,
				);
			}

			// A glass solid samples what lies beneath its ancestor groups the same
			// way a backdrop-filter element does, so both make those groups hosts.
			// Its frame entries exist only once prepareFrame has baked them.
			const resolvedBackdropDrivers = this.backdropDrivers.filter(
				(driver) => driver.composesOverResolvedBackdrop,
			);
			const backdropSamplerIds = [
				...framePlan.backdropEntries.keys(),
				...resolvedBackdropDrivers.flatMap(
					(driver) => driver.getInlineCompositeIds?.() ?? [],
				),
			];
			const parentGroupMap = this.elementHierarchy.parentMap;
			for (const id of backdropSamplerIds) {
				for (
					let parentId = parentGroupMap.get(id);
					parentId;
					parentId = parentGroupMap.get(parentId)
				) {
					framePlan.backdropHostIds.add(parentId);
				}
			}

			// Register this frame's backdrop-filter regions with the coordinator, so
			// the first one to compose captures a single shared fixed-R batch that
			// serves them all (dropped and recaptured when an intersecting draw —
			// including an earlier backdrop blit — lands in a request's region).
			const backdropFilterRequests = framePlan.backdropRequests;
			// A pointwise chain captures on its own and stays out, or it would widen
			// the batch the other requests share.
			for (const bdElem of framePlan.backdropEntries.values()) {
				if (bdElem.element.visible === false) continue;
				if (effectiveFilter && !effectiveFilter.has(bdElem.element.id))
					continue;
				if (this.readsBackdropPointwise(bdElem)) continue;
				backdropFilterRequests.set(bdElem.element.id, {
					bounds: this.getBackdropTextureBounds(bdElem),
					blurSigma: this.getBackdropBlurSigma(bdElem),
					rasterScale: this.getBackdropRasterScale(),
				});
			}
			// The pooled-texture working set scales with the canvas surface; keep
			// the pool budget above it or resetFrame evicts canvas-sized textures
			// every frame just to re-allocate them the next one.
			this.texturePool.setBudgetBytes(
				texturePoolBudgetBytes(
					prebufWidth,
					prebufHeight,
					this.texturePoolFloorBytes,
				),
			);
			if (backdropFilterRequests.size > 0) {
				this.backdropEffectCoordinator.planFrame([
					...backdropFilterRequests.values(),
				]);
			}

			// Execute GPU filter rendering for elements that need offscreen passes.
			// On the graph path this is the first declared pass: it executes before
			// the prebuf viewport bind (Canvas Clear), preserving the procedural
			// environment, though after the clip-mask/def pre-passes that are still
			// encoded outside the graph. The produced textures stay frame-transient
			// closure state until lifetime analysis (G2) gives them handles.
			// Masks and masked bakes snap to the pixel grid of what they are drawn
			// into, which is the store this frame fills and not the canvas. They
			// are encoded before the store binds, so its grid is lent to them.
			const onStoreGrid = (encode: () => void): void => {
				const canvasViewport = this.viewportState.current;
				const canvasWidth = this.viewportState.width;
				const canvasHeight = this.viewportState.height;
				if (canvasViewport?.zoom === prebufZoom) {
					this.viewportState.current = prebufViewport;
					this.viewportState.width = prebufWidth;
					this.viewportState.height = prebufHeight;
				}
				encode();
				this.viewportState.current = canvasViewport;
				this.viewportState.width = canvasWidth;
				this.viewportState.height = canvasHeight;
			};
			const encodeElementFilters = (ctx: FGExecuteContext): void => {
				// These bakes run before the store binds, at the real viewport's
				// density, but they must cover what this frame draws: the whole store
				// on a viewport-driven frame, the viewport on a content frame, the
				// dirty rect on a partial redraw. The region goes in bounds, which
				// the bake cull and clamp read and each bake swaps for its own
				// coverage while it draws its content. A drawRegion would stay set
				// inside the bake and cut the content a filter reads.
				const savedBounds = this.viewportState.bounds;
				const savedDrawRegion = this.viewportState.drawRegion;
				if (savedBounds != null && prebufViewportBounds != null) {
					this.viewportState.bounds = prebufViewportBounds;
					this.viewportState.drawRegion = null;
				}
				try {
					// Feed the filtered layerPlans so a front element's appearance
					// filters are not baked into the export (executeFilterPlans derives
					// its plan list from layerPlan.elements).
					this.executeFilterPlans(ctx.encoder, filteredTextures, {
						...framePlan,
						layerPlans,
					});
					// Masks land on the filtered result, so they run after the filters.
					onStoreGrid(() => {
						this.applyPostMasks(ctx.encoder, filteredTextures, elementsMap);
						this.bakeClipGroupsToAtlas(
							ctx.encoder,
							filteredTextures,
							elementsMap,
							framePlan,
							skipElementIds,
						);
					});
					// Repeat elements bake their source subtree once and blit it at
					// every computed instance; store the instance blits as
					// overrideLayers so the main pass draws them like a self-sized
					// filter output.
					this.bakeRepeats(ctx.encoder, filteredTextures, {
						...framePlan,
						layerPlans,
					});
				} finally {
					this.viewportState.bounds = savedBounds;
					this.viewportState.drawRegion = savedDrawRegion;
				}
				// Re-sync GPU uniform buffer after offscreen passes dirtied it
				this.restoreViewportUniformsToGPU();
			};
			// Pre-rasterize every pattern def referenced by visible elements'
			// fill / stroke before the main pass so the gradient renderer can
			// sample them without lazy mid-frame allocations. Mirrors
			// preRenderBrushDefs.
			const patternDefIds = this.patternDefIdsOf(elementsMap);
			if (patternDefIds.size > 0) {
				fg.graph.addPass("Pattern Defs", {
					reads: [],
					writes: [],
					neverCull: true,
					execute: (ctx) => {
						this.preRenderPatternDefs(ctx.encoder, patternDefIds);
						this.restoreViewportUniformsToGPU();
					},
				});
			}

			// Same pre-pass for defs referenced as brush sources so the stamp
			// pipeline finds their textures in the BrushTextureStore.
			const brushDefIds = this.brushDefIdsOf(elementsMap);
			this.activeDefs?.rasterizer.ensureCapacity(
				patternDefIds.size + brushDefIds.size,
			);
			if (brushDefIds.size > 0) {
				fg.graph.addPass("Brush Defs", {
					reads: [],
					writes: [],
					neverCull: true,
					execute: (ctx) => {
						this.preRenderBrushDefs(ctx.encoder, brushDefIds);
						this.restoreViewportUniformsToGPU();
					},
				});
			}

			// Pre-render masks and build the mask assignment, then upload transforms
			// once with mask info included.
			//
			// After the def pre-passes, because object masks draw their content with
			// its real appearance: a pattern-filled shape used as a mask needs its
			// pattern texture to already exist, or it bakes into the mask wrong.
			// Before the filters, because a filtered element's bake reads the mask
			// assignment, and applyPostMasks consumes what this pass decides.
			fg.graph.addPass("Masks", {
				reads: [],
				writes: [],
				neverCull: true,
				execute: (ctx) => {
					onStoreGrid(() =>
						this.applyClipMasks(
							ctx.encoder,
							elementsMap,
							framePlan,
							prebufViewportBounds,
							effectiveFilter,
						),
					);
				},
			});

			fg.graph.addPass("Element Filters", {
				reads: [],
				writes: [],
				neverCull: true,
				execute: encodeElementFilters,
			});
		}

		// Always ensure composite textures exist so that element-level blend
		// mode compositing works even on the first frame.  The layer-level
		// compositing path is separately guarded by `anyLayerNeedsCompositing`.
		this.cache.ensureCompositeTextures(prebufWidth, prebufHeight);

		const prebufTexture = this.compositeState.prebufTexture!;
		const savedViewportCurrent = this.viewportState.current;
		const savedViewportWidth = this.viewportState.width;
		const savedViewportHeight = this.viewportState.height;
		const savedViewportBounds = this.viewportState.bounds;
		const savedDrawRegion = this.viewportState.drawRegion;
		// Swap the CPU viewport state and the active viewport binding over to
		// the prebuf. The graph path defers this until its first layer pass
		// (Canvas Clear) executes, so graph passes declared earlier (element
		// filters) still run against the real viewport, matching the
		// procedural order. `prebufBounds` binds lazily for the same reason.
		let prebufBounds: ReturnType<
			typeof this.elements.getCurrentRenderTargetBounds
		> = null;
		const bindPrebufViewport = (): void => {
			const prebufEntry = this.uniformScope.acquire(
				prebufViewport,
				prebufWidth,
				prebufHeight,
			);
			this.viewportState.current = prebufViewport;
			this.viewportState.width = prebufWidth;
			this.viewportState.height = prebufHeight;
			// bounds = the store texture's world coverage (blit/composite
			// mapping); drawRegion = what this frame renders (culling, bake
			// clamp). They diverge on margined content frames and partial
			// redraws — conflating them squeezes the final blit.
			this.viewportState.bounds =
				disableViewportCulling || realViewportBounds == null
					? prebufViewportBounds
					: visibleBoundsToBox(prebufVisibleBounds);
			this.viewportState.drawRegion = prebufViewportBounds;
			this.pushViewportBinding(prebufEntry);
			this.canvasViewportBinding = prebufEntry;
			prebufBounds = this.elements.getCurrentRenderTargetBounds();
		};

		let activeGraphContext: FGExecuteContext | null = null;
		const withGraphContext = <T>(
			ctx: FGExecuteContext,
			execute: () => T,
		): T => {
			const previous = activeGraphContext;
			activeGraphContext = ctx;
			try {
				return execute();
			} finally {
				activeGraphContext = previous;
			}
		};

		// Helper to start a new render pass targeting the unrotated prebuf
		let passSeq = 0;
		const startNewPass = (clear: boolean): GPURenderPassEncoder => {
			const ctx = activeGraphContext;
			if (!ctx)
				throw new Error("CanvasLayer: render pass opened outside FrameGraph");
			const desc: GPURenderPassDescriptor = {
				// The partial variant is observable: tests assert the partial
				// redraw actually engaged instead of silently full-rendering.
				// Keyed on the plan (not the scissor) so the Canvas Clear pass —
				// which restores the store before the scissor activates — counts
				// too; a deletion's dirty rect may open no other prebuf pass.
				label: partialPlan
					? "Canvas Layer Prebuf Pass (partial)"
					: "Canvas Layer Prebuf Pass",
				colorAttachments: [
					{
						view: ctx.view(prebufHandle),
						clearValue: prebufClearColor,
						loadOp: clear ? "clear" : "load",
						storeOp: "store",
					},
				],
				timestampWrites: profiler?.timestampWrites(`Elements #${passSeq++}`),
			};
			const pass = ctx.encoder.beginRenderPass(desc);
			pass.setPipeline(this.strokePipeline);
			pass.setBindGroup(0, this.viewportBinding.active.bindGroup);
			pass.setBindGroup(1, this.transformsBindGroup!);
			pass.setBindGroup(2, this.dummyGradientBindGroup);
			pass.setBindGroup(3, this.renderState.currentMaskBindGroup);
			// Partial redraw: elements are CPU-culled to the dirty rect but a
			// partially-inside element still draws all of itself; the scissor
			// keeps its spill from overwriting the restored region.
			if (this.activePartialScissor) {
				const s = this.activePartialScissor;
				pass.setScissorRect(s.x, s.y, s.width, s.height);
			}
			return pass;
		};

		const mainCompositeContext: CompositeRenderContext = {
			get encoder() {
				if (!activeGraphContext) {
					throw new Error("CanvasLayer: composite encoded outside FrameGraph");
				}
				return activeGraphContext.encoder;
			},
			get targetTexture() {
				if (!activeGraphContext) {
					throw new Error("CanvasLayer: composite encoded outside FrameGraph");
				}
				return activeGraphContext.get(prebufHandle);
			},
			backdrop: { resolve: () => mainCompositeContext.targetTexture },
			restartPass: () => startNewPass(false),
		};

		// Everything after the layer passes still needs the prebuf viewport:
		// isolation dim, backdrop fallback, then viewport restore + final blit.
		// The graph declares each as its own pass.
		const encodeBackdropFlush = (ctx: FGExecuteContext): void => {
			// Backdrop-composite fallback: warp the finished backdrop under any
			// distortion-glass extrudes not composed inline at their z-order (a
			// render path with no composite context). Runs while prebuf is complete
			// and still in prebuf space.
			for (const driver of this.backdropDrivers) {
				driver.flushRemaining(
					ctx.encoder,
					ctx.get(prebufHandle),
					prebufViewport,
					prebufWidth,
					prebufHeight,
					profiler,
				);
			}
		};

		const encodeFinalBlit = (ctx: FGExecuteContext): void => {
			// The final blit targets the real canvas, not the prebuf store.
			this.activePartialScissor = null;
			this.popViewportBinding();
			this.viewportState.current = savedViewportCurrent;
			this.viewportState.width = savedViewportWidth;
			this.viewportState.height = savedViewportHeight;
			this.viewportState.bounds = savedViewportBounds;
			this.viewportState.drawRegion = savedDrawRegion;
			this.restoreViewportUniformsToGPU();
			const finalPass = ctx.encoder.beginRenderPass({
				label: "Canvas Layer Final Blit Pass",
				colorAttachments: [
					{
						// The render target is a declared FG handle; resolve its view
						// through the graph so the blit's real access matches its
						// writes declaration.
						view: ctx.view(fg.renderTarget),
						clearValue: clearColor,
						loadOp: "clear",
						storeOp: "store",
					},
				],
			});
			// Dot background sits behind the document: draw it after the white
			// clear and before blitting the (transparent-background) prebuf, so
			// content covers the dots and empty areas keep them.
			if (dotGridBackground) {
				this.drawDotGridBackground(
					finalPass,
					realCanvasWidth,
					realCanvasHeight,
					savedViewportCurrent,
				);
			}
			if (prebufBounds) {
				this.composite.blitTextureToCanvas(
					finalPass,
					ctx.get(prebufHandle),
					storeMapsOneToOne && savedViewportCurrent
						? alignToCanvasPixels(
								prebufBounds,
								prebufBounds,
								savedViewportCurrent,
								realCanvasWidth,
								realCanvasHeight,
							)
						: prebufBounds,
					1.0,
					FULL_BLIT_UV_RECT,
					undefined,
					pixelPreview ? "nearest" : "linear",
				);
			}
			finalPass.end();
		};

		// Declarative layer passes (G1 step 4): one pass per layer segment,
		// the layer-composite stages spelled out, and the remaining
		// procedural tail as a single pass (split further in later steps).
		const { graph } = fg;
		const prebufHandle = graph.importTexture(prebufTexture, "prebuf");
		// The layer-composite scratch textures are shared by every
		// compositing layer (and the dim overlay reuses the capture), so
		// import each once — importing the same GPUTexture twice would
		// split its identity for lifetime analysis in later phases.
		const captureTexture = this.compositeState.captureTexture;
		const captureHandle = captureTexture
			? graph.importTexture(captureTexture, "layer-composite-capture")
			: null;
		const layerTexture = anyLayerNeedsCompositing
			? this.compositeState.layerTexture
			: null;
		const layerTextureHandle = layerTexture
			? graph.importTexture(layerTexture, "layer-composite-source")
			: null;
		const canvasBaseHandle = layerTexture
			? graph.importTexture(
					this.compositeState.canvasBaseTexture!,
					"layer-composite-base",
				)
			: null;

		// Segment every layer along its declared breaks — composite-element
		// and inline-backdrop-compose — so each becomes
		// its own pass, fed the element-filtered layer plans this frame
		// actually renders.
		const passPlans = outlineView
			? []
			: buildPassPlan({ ...framePlan, layerPlans }, (element) =>
					this.backdropDrivers.some((d) => d.hasInlineComposite(element)),
				);

		// With the pass plan known, decide whether this frame can redraw only
		// the changed region and the part of the store the cache does not
		// hold, restoring the rest from the composite cache.
		if (
			this.partialRedrawCandidate &&
			storeMarginPx > 0 &&
			realViewportBounds
		) {
			const parentMap = this.elementHierarchy.parentMap;
			const boundsCtx: WorldBoundsContext = {
				elementsMap: mergedElementsMap,
				localBoundsCache: planStructure.localBoundsCache,
			};
			const capturedElements = this.compositeFrameCache.elementsMap;
			let captured: {
				localBoundsCache: LocalBoundsCache;
				parents: ReadonlyMap<string, string>;
			} | null = null;
			const storeBox = visibleBoundsToBox(prebufVisibleBounds);
			const backdropReads = this.backdropReadsOf(
				this.activeFramePlan?.backdropEntries.values() ?? [],
				passPlans.flatMap((layerPass) =>
					layerPass.segments.flatMap((segment) =>
						segment.breakAfter?.kind === "inlineBackdropCompose"
							? [segment.breakAfter.elementId]
							: [],
					),
				),
				mergedElementsMap,
				(element) =>
					this.renderState.boundsCache?.get(element.id) ??
					computeWorldBounds(element, boundsCtx, parentMap),
				prebufZoom,
			);
			// An image that finished loading since the cache drew it is redrawn
			// like a changed element. Only as many as fit a part of the store
			// are taken per frame; the rest wait for the next one.
			const arrivedImages = this.takeArrivedImages(mergedElementsMap, storeBox);
			// A frame filling the store keeps its re-bake budget for the strip it
			// draws.
			const staleBakes = this.storeFillPending
				? null
				: this.takeStaleBakeDraws(storeBox);
			partialPlan = planPartialRedraw(
				fg.changedElements && arrivedImages.taken.size > 0
					? {
							upserted: new Set([
								...fg.changedElements.upserted,
								...arrivedImages.taken.keys(),
							]),
							deleted: fg.changedElements.deleted,
						}
					: fg.changedElements,
				mergedElementsMap,
				planStructure,
				storeBox,
				this.fullStoreBakeThisFrame
					? this.storeFillPending && this.compositeFrameCache.bakedWorldBounds
						? nextStoreFillTarget(
								storeBox,
								this.compositeFrameCache.bakedWorldBounds,
								0.5 / prebufZoom,
							)
						: storeBox
					: visibleBoundsToBox(realViewportBounds),
				prebufWidth,
				prebufHeight,
				prebufZoom,
				{
					// A resized store reallocates the cache texture below, which
					// drops the captured frame.
					canRestore:
						this.compositeFrameCache.valid &&
						capturedElements != null &&
						this.cache.compositeFrameTexture?.width === prebufWidth &&
						this.cache.compositeFrameTexture.height === prebufHeight,
					bakedWorldBounds: this.compositeFrameCache.bakedWorldBounds,
					capturedStoreBounds: this.compositeFrameCache.storeBounds,
					capturedStoreDensity: this.compositeFrameCache.storeDensity,
					backdropReads,
					replacedBakes: staleBakes?.drawn ?? new Map(),
					// Local bounds are cached by id for the current document, so an
					// element the capture knew no bounds for measures into a map of
					// its own.
					previousWorldBoundsOf: (id) => {
						const element = capturedElements?.get(id);
						if (!element || !capturedElements) return null;
						const known = this.compositeFrameCache.elementBounds?.get(id);
						if (known) return known;
						captured ??= {
							localBoundsCache: new Map(),
							parents: buildParentGroupMap(capturedElements),
						};
						return planBoundsOf(
							element,
							capturedElements,
							this.filterRenderer,
							captured.localBoundsCache,
							composeAncestorMatrix(
								element,
								capturedElements,
								captured.parents,
							),
						);
					},
					currentWorldBoundsOf: (id) => {
						const element = mergedElementsMap.get(id);
						if (!element) return null;
						return (
							this.renderState.boundsCache?.get(id) ??
							computeWorldBounds(element, boundsCtx, parentMap)
						);
					},
					parentOf: (id) => parentMap.get(id),
				},
			);
			if (partialPlan) {
				// The dirty rect becomes the frame's draw region: element/segment
				// culling and the offscreen bake clamp all follow viewportState
				// .bounds, so everything outside it is skipped on the CPU.
				this.partialRedrawStoreRegion = prebufViewportBounds;
				prebufViewportBounds =
					partialPlan.drawRegions.length > 1
						? { ...partialPlan.dirtyWorld, parts: partialPlan.drawRegions }
						: partialPlan.dirtyWorld;
				this.imageTextures.continueLastFrame();
				if (staleBakes) {
					this.staleBakeRedraws = new Set(staleBakes.drawn.keys());
					this.progressiveBakeBudget -= staleBakes.rebakeBytes;
					for (const id of staleBakes.drawn.keys()) {
						this.staleBakeDraws.delete(id);
					}
				}
			}
		}
		// A frame that redraws all it captures leaves no stale draw behind but
		// the ones it makes itself.
		if (this.captureCompositeFrameThisFrame && !partialPlan) {
			this.staleBakeDraws.clear();
		}
		// The previous composite is read by the partial-redraw restore and
		// rewritten by the capture, so it is declared once for both.
		if (
			this.captureCompositeFrameThisFrame &&
			this.cache.ensureCompositeFrameTexture(prebufWidth, prebufHeight)
		) {
			// The freshly allocated texture holds no captured frame yet.
			this.compositeFrameCache.valid = false;
			this.compositeFrameCache.bakedWorldBounds = null;
		}
		this.lastFrameWasPartial = partialPlan != null;
		if (this.captureCompositeFrameThisFrame) {
			this.imageRedrawPending = outlineView
				? false
				: this.recordDrawnImages(
						mergedElementsMap,
						visibleBoundsToBox(prebufVisibleBounds),
						partialPlan != null,
					);
		}
		const compositeFrameTexture = this.cache.compositeFrameTexture;
		const compositeFrameHandle =
			compositeFrameTexture &&
			(this.captureCompositeFrameThisFrame || partialPlan)
				? graph.importTexture(compositeFrameTexture, "composite-frame")
				: null;

		const hasEditingScope =
			this.renderState.editingScopeStack.length > 0 ||
			this.renderState.isolatedElementId != null;
		const isolationDimmed =
			!outlineView && captureHandle != null && hasEditingScope;

		if (outlineView) {
			graph.addPass("Outline View", {
				reads: [],
				writes: [prebufHandle],
				execute: (ctx) => {
					bindPrebufViewport();
					const pass = ctx.encoder.beginRenderPass({
						label: "Canvas Layer Outline View Pass",
						colorAttachments: [
							{
								view: ctx.view(prebufHandle),
								clearValue: prebufClearColor,
								loadOp: "clear",
								storeOp: "store",
							},
						],
						timestampWrites: profiler?.timestampWrites("Outline View"),
					});
					if (
						hasArtboards &&
						(clearColorOverride == null || paintArtboardBackgrounds)
					) {
						this.renderArtboardBackgrounds(pass, document.artboards ?? []);
					}
					this.getOutlineViewRenderer().render(
						pass,
						this.viewportBinding.active.bindGroup,
						layerPlans,
						elementsMap,
						localBoundsCache ?? this.elementHierarchy.localBounds,
						prebufZoom,
						this.pixelRatio,
						{
							worldBoundsCache: this.renderState.boundsCache,
							cullBounds: prebufViewportBounds,
							textAxisPathIds: this.renderState.textAxisPathIds,
							isolation: hasEditingScope
								? {
										editingScopeStack: this.renderState.editingScopeStack,
										isolatedElementId: this.renderState.isolatedElementId,
										scopedLayerId: scopedLayer?.id ?? null,
										isPatternEdit:
											scopedLayer?.transientKind ===
											TRANSIENT_LAYER_KIND.PATTERN_EDIT,
									}
								: null,
						},
					);
					pass.end();
				},
			});
		} else {
			graph.addPass("Canvas Clear", {
				reads: [],
				writes: [prebufHandle],
				execute: (ctx) =>
					withGraphContext(ctx, () => {
						bindPrebufViewport();
						// loadOp "clear" wipes the whole store (it ignores scissors); a
						// partial frame gets everything outside the dirty rect back from
						// the cached composite in the Partial Restore pass.
						const pass = startNewPass(true);
						if (partialPlan) {
							const s = partialPlan.scissor;
							pass.setScissorRect(s.x, s.y, s.width, s.height);
						}
						// Artboard backgrounds render only on the clearing pass. Skip
						// when clearColorOverride is set — the caller controls the
						// background — unless the caller explicitly asks for them
						// (paintArtboardBackgrounds).
						if (
							hasArtboards &&
							(clearColorOverride == null || paintArtboardBackgrounds)
						) {
							this.renderArtboardBackgrounds(pass, document.artboards);
						}
						pass.end();
						// Every later prebuf pass this frame is confined to the dirty
						// rect, so nothing outside it pays for drawing.
						if (partialPlan) this.activePartialScissor = partialPlan.scissor;
					}),
			});

			// renderElements culls each element against the viewport, but only once
			// the pass is already open — so a segment whose elements are all off
			// screen still paid for opening and closing one, and the colour
			// attachment is stored and reloaded across that boundary whatever it
			// holds. Measured while panning, 29 of 38 main passes a frame issued no
			// draw at all. Asking the same question before the pass is opened costs
			// a bounds lookup per element and skips the whole pass when the answer
			// is no.
			//
			// This does not touch buildPassPlan's declaration, which stays a
			// superset of the runtime breaks — only whether a declared pass is
			// worth opening this frame.
			const anyElementOnScreen = (
				elements: readonly AnyArtObject[],
			): boolean => {
				if (prebufViewportBounds == null) return true;
				const { parts } = prebufViewportBounds;
				for (const element of elements) {
					if (element.visible === false) continue;
					const bounds =
						this.renderState.boundsCache?.get(element.id) ??
						calculateElementBounds(element, elementsMap, localBoundsCache);
					// Same expansion the runtime cull uses: an extrude's solid reaches
					// past the flat footprint, and culling on the flat bounds pops it
					// out at the viewport edge.
					const cull = this.expandBoundsForRenderedOutput(
						element,
						this.deformedWorldBounds(element, bounds, elementsMap),
						filteredTextures.get(element.id),
					);
					if (
						!(
							cull.maxX < prebufViewportBounds.minX ||
							cull.minX > prebufViewportBounds.maxX ||
							cull.maxY < prebufViewportBounds.minY ||
							cull.minY > prebufViewportBounds.maxY
						) &&
						(parts?.some((part) => boundsIntersect(cull, part)) ?? true)
					) {
						return true;
					}
				}
				return false;
			};

			// Plain layers write the same colour attachment with nothing in between.
			// Giving each its own render pass therefore buys nothing and costs a
			// full-surface colour store plus reload at every boundary. That store is
			// the largest single item in the frame. Runs accumulate here and open
			// one pass.
			//
			// Opacity stays per layer: it is an argument to renderElements, applied
			// per element, so the run is replayed group by group inside the one
			// pass rather than flattened into a single element list.
			let pendingRuns: { elements: AnyArtObject[]; opacity: number }[] = [];
			const flushPendingRuns = (): void => {
				if (pendingRuns.length === 0) return;
				const runs = pendingRuns;
				pendingRuns = [];
				graph.addPass("Layer Elements", {
					reads: [prebufHandle],
					writes: [prebufHandle],
					execute: (ctx) =>
						withGraphContext(ctx, () => {
							let pass = startNewPass(false);
							for (const run of runs) {
								pass = this.renderElements(
									pass,
									run.elements,
									filteredTextures,
									elementsMap,
									run.opacity,
									null,
									skipElementIds,
									"main",
									mainCompositeContext,
									localBoundsCache,
								);
							}
							pass.end();
						}),
				});
			};

			for (const { layerPlan, segments } of passPlans) {
				if (
					!layerPlan.needsLayerCompositing ||
					!layerTexture ||
					!captureTexture
				) {
					const addSegmentPass = (
						name: string,
						segmentElements: AnyArtObject[],
					): void => {
						graph.addPass(name, {
							reads: [prebufHandle],
							writes: [prebufHandle],
							execute: (ctx) =>
								withGraphContext(ctx, () => {
									let pass = startNewPass(false);
									pass = this.renderElements(
										pass,
										segmentElements,
										filteredTextures,
										elementsMap,
										layerPlan.opacity,
										null,
										skipElementIds,
										"main",
										mainCompositeContext,
										localBoundsCache,
									);
									pass.end();
								}),
						});
					};
					for (const passSegment of segments) {
						if (
							passSegment.elements.length > 0 &&
							anyElementOnScreen(passSegment.elements)
						) {
							// Joins the open run instead of opening a pass of its own.
							pendingRuns.push({
								elements: passSegment.elements,
								opacity: layerPlan.opacity,
							});
						}
						const segBreak = passSegment.breakAfter;
						if (!segBreak) continue;
						// A break needs the preceding work on the surface before it
						// reads or replaces it, so the run has to close here.
						flushPendingRuns();
						// The break element renders alone: renderElements takes the
						// same offscreen-composite route it takes mid-run, so the
						// pass boundary lands exactly at the declared break. Off
						// screen it renders nothing, so the pass it would render
						// alone in is not worth opening either.
						const breakElement = elementsMap.get(segBreak.elementId);
						if (breakElement && anyElementOnScreen([breakElement])) {
							addSegmentPass(
								segBreak.kind === "inlineBackdropCompose"
									? "Inline Backdrop Compose"
									: "Composite Element",
								[breakElement],
							);
						}
					}
					continue;
				}

				// A compositing layer snapshots the prebuf as its base, so every
				// plain layer queued before it has to be on that surface first.
				flushPendingRuns();

				// A layer with nothing on screen composites a cleared texture over
				// the prebuf, which is a no-op costing five passes and two
				// full-surface copies. Measured while panning, all 19 of this
				// label's passes a frame drew nothing. Its breaks go with it: a
				// break element that never renders never breaks anything.
				const compositingLayerElements = segments.flatMap((segment) => {
					const breakElement =
						segment.breakAfter && elementsMap.get(segment.breakAfter.elementId);
					return breakElement
						? [...segment.elements, breakElement]
						: segment.elements;
				});
				if (!anyElementOnScreen(compositingLayerElements)) continue;

				// Compositing layer — the procedural path's five stages spelled
				// out as passes: base snapshot, content (clear + segments),
				// capture, composite. The fifth stage (main-pass rebinding)
				// dissolves into each subsequent pass's own setup.
				const canvasBaseTexture = this.compositeState.canvasBaseTexture!;
				graph.addPass("Layer Base Snapshot", {
					reads: [prebufHandle],
					writes: [canvasBaseHandle!],
					execute: (ctx) => {
						ctx.encoder.copyTextureToTexture(
							{ texture: ctx.get(prebufHandle) },
							{ texture: ctx.get(canvasBaseHandle!) },
							{
								width: prebufWidth,
								height: prebufHeight,
								depthOrArrayLayers: 1,
							},
						);
					},
				});

				let layerPassSeq = 0;
				const startLayerPass = (
					clear: boolean,
					timed = true,
				): GPURenderPassEncoder => {
					const ctx = activeGraphContext;
					if (!ctx) {
						throw new Error(
							"CanvasLayer: layer pass opened outside FrameGraph",
						);
					}
					const pass = ctx.encoder.beginRenderPass({
						label: "Layer Composite Source Pass",
						colorAttachments: [
							{
								view: ctx.view(layerTextureHandle!),
								clearValue: { r: 0, g: 0, b: 0, a: 0 },
								loadOp: clear ? "clear" : "load",
								storeOp: "store",
							},
						],
						timestampWrites: timed
							? profiler?.timestampWrites(`LayerComposite #${layerPassSeq++}`)
							: undefined,
					});
					pass.setPipeline(this.strokePipeline);
					pass.setBindGroup(0, this.viewportBinding.active.bindGroup);
					pass.setBindGroup(1, this.transformsBindGroup!);
					pass.setBindGroup(2, this.dummyGradientBindGroup);
					pass.setBindGroup(3, this.renderState.currentMaskBindGroup);
					return pass;
				};
				const layerCompositeContext: CompositeRenderContext = {
					get encoder() {
						if (!activeGraphContext) {
							throw new Error(
								"CanvasLayer: composite encoded outside FrameGraph",
							);
						}
						return activeGraphContext.encoder;
					},
					get targetTexture() {
						if (!activeGraphContext) {
							throw new Error(
								"CanvasLayer: composite encoded outside FrameGraph",
							);
						}
						return activeGraphContext.get(layerTextureHandle!);
					},
					restartPass: () => startLayerPass(false),
					get baseTexture() {
						if (!activeGraphContext) {
							throw new Error(
								"CanvasLayer: composite encoded outside FrameGraph",
							);
						}
						return activeGraphContext.get(canvasBaseHandle!);
					},
					// The layer composites as a whole over what lies beneath it, so its
					// backdrop elements see that and not the layer's own content.
					backdrop: mainCompositeContext.backdrop,
				};

				// Unconditional clear so an all-empty layer still composites a
				// cleared texture — the graph mirror of the procedural path's
				// first startLayerPass(true).
				graph.addPass("Layer Clear", {
					reads: [],
					writes: [layerTextureHandle!],
					execute: (ctx) =>
						withGraphContext(ctx, () => {
							// Untimed: a draw-free clear pass yields begin/end timestamps
							// in reverse order on some GPUs, producing negative durations.
							startLayerPass(true, false).end();
						}),
				});
				const addContentPass = (
					name: string,
					segmentElements: AnyArtObject[],
				): void => {
					graph.addPass(name, {
						// Blend elements inside the layer sample the canvas-base
						// snapshot; composite intermediates read back the prebuf.
						reads: [prebufHandle, canvasBaseHandle!],
						writes: [layerTextureHandle!],
						execute: (ctx) =>
							withGraphContext(ctx, () => {
								let pass = startLayerPass(false);
								pass = this.renderElements(
									pass,
									segmentElements,
									filteredTextures,
									elementsMap,
									1.0,
									null,
									skipElementIds,
									"main",
									layerCompositeContext,
									localBoundsCache,
								);
								pass.end();
							}),
					});
				};
				for (const passSegment of segments) {
					if (
						passSegment.elements.length > 0 &&
						anyElementOnScreen(passSegment.elements)
					) {
						addContentPass("Layer Content", passSegment.elements);
					}
					const segBreak = passSegment.breakAfter;
					if (!segBreak) continue;
					const breakElement = elementsMap.get(segBreak.elementId);
					if (breakElement && anyElementOnScreen([breakElement])) {
						addContentPass(
							segBreak.kind === "inlineBackdropCompose"
								? "Inline Backdrop Compose"
								: "Composite Element",
							[breakElement],
						);
					}
				}

				graph.addPass("Layer Capture", {
					reads: [prebufHandle],
					writes: [captureHandle!],
					execute: (ctx) => {
						ctx.encoder.copyTextureToTexture(
							{ texture: ctx.get(prebufHandle) },
							{ texture: ctx.get(captureHandle!) },
							{
								width: prebufWidth,
								height: prebufHeight,
								depthOrArrayLayers: 1,
							},
						);
					},
				});

				graph.addPass("Layer Composite", {
					reads: [layerTextureHandle!, captureHandle!],
					writes: [prebufHandle],
					execute: (ctx) =>
						withGraphContext(ctx, () => {
							const pass = startNewPass(false);
							const fullBounds = this.elements.getCurrentRenderTargetBounds();
							if (fullBounds) {
								const source = createCompositeSourceSurface(
									ctx.get(layerTextureHandle!),
									{
										kind: "world-aabb",
										bounds: fullBounds,
										uvRect: FULL_BLIT_UV_RECT,
									},
								);
								this.composite.compositeSurfaceToCanvas({
									passEncoder: pass,
									source,
									backdrop: createBlendBackdrop(
										ctx.get(captureHandle!),
										undefined,
										source.placement,
									),
									blendMode: layerPlan.blendMode,
									placementOpacity: createPlacementOpacity(layerPlan.opacity),
								});
							}
							pass.end();
						}),
				});
			}

			// The document can end on plain layers, whose run is still open.
			flushPendingRuns();

			if (isolationDimmed && captureHandle) {
				graph.addPass("Isolation Dim", {
					// Snapshots the prebuf into the capture texture, then redraws
					// the dimmed scene plus the editing subtree back over it.
					reads: [prebufHandle, captureHandle],
					writes: [prebufHandle, captureHandle],
					neverCull: true,
					execute: (ctx) =>
						withGraphContext(ctx, () =>
							this.encodeIsolationDim({
								encoder: ctx.encoder,
								elementsMap,
								transientElements,
								filteredTextures,
								localBoundsCache,
								prebufTexture: ctx.get(prebufHandle),
								mainCompositeContext,
								startNewPass,
							}),
						),
				});
			}
			graph.addPass("Backdrop Flush", {
				reads: [prebufHandle],
				writes: [prebufHandle],
				// The drivers decide at execute time whether any glass extrude
				// still needs its backdrop warped.
				neverCull: true,
				execute: encodeBackdropFlush,
			});
			if (partialPlan?.restoreBands.length && compositeFrameHandle) {
				const { restoreBands, cacheOffset } = partialPlan;
				graph.addPass("Partial Restore", {
					reads: [compositeFrameHandle, prebufHandle],
					writes: [prebufHandle],
					// After every pass, so a pass that drew past the scissor (a
					// backdrop composite, a layer composite) is undone as well as the
					// footprint band redrawn only for the backdrop reads inside.
					execute: (ctx) => {
						for (const band of restoreBands) {
							ctx.encoder.copyTextureToTexture(
								{
									texture: ctx.get(compositeFrameHandle),
									origin: {
										x: band.x + cacheOffset.x,
										y: band.y + cacheOffset.y,
									},
								},
								{
									texture: ctx.get(prebufHandle),
									origin: { x: band.x, y: band.y },
								},
								{ width: band.width, height: band.height },
							);
						}
					},
				});
			}
		}
		graph.addPass("Final Blit", {
			reads: [prebufHandle],
			writes: [fg.renderTarget],
			// Also restores the real viewport after the frame's passes.
			neverCull: true,
			execute: encodeFinalBlit,
		});

		// Snapshot the completed prebuf into the persistent cache so a later
		// viewport-only frame can blit + reproject it instead of re-rendering.
		// Reads prebuf (ordered after every prebuf write); the copy runs outside
		// any render pass. prebufBounds binds during the Canvas Clear pass, so it
		// is set by the time this executes.
		if (this.captureCompositeFrameThisFrame) {
			graph.addPass("Capture Composite Frame", {
				reads: [prebufHandle],
				writes: compositeFrameHandle ? [compositeFrameHandle] : [],
				neverCull: true,
				execute: (ctx) => {
					if (!compositeFrameHandle || !prebufBounds) {
						this.compositeFrameCache.valid = false;
						return;
					}
					ctx.encoder.copyTextureToTexture(
						{ texture: ctx.get(prebufHandle) },
						{ texture: ctx.get(compositeFrameHandle) },
						{ width: prebufWidth, height: prebufHeight },
					);
					this.compositeFrameCache.worldBounds = prebufBounds;
					// Culling clamped the frame to the draw region; only that part
					// of the store holds a complete composite. A partial redraw
					// restored the previously-baked region, so its union with the
					// dirty rect stays baked.
					this.compositeFrameCache.bakedWorldBounds = partialPlan
						? partialPlan.bakedUnion
						: (prebufViewportBounds ?? prebufBounds);
					this.compositeFrameCache.viewportZoom =
						savedViewportCurrent?.zoom ?? 1;
					this.compositeFrameCache.storeBounds =
						visibleBoundsToBox(prebufVisibleBounds);
					this.compositeFrameCache.storeDensity = prebufZoom;
					// The same elements map proves the same document, so the bounds
					// captured with it still hold.
					if (
						this.compositeFrameCache.elementsMap !== mergedElementsMap ||
						this.compositeFrameCache.elementBounds == null
					) {
						this.compositeFrameCache.elementBounds = this.renderState
							.boundsCache
							? new Map(this.renderState.boundsCache)
							: null;
					}
					this.compositeFrameCache.elementsMap = mergedElementsMap;
					this.compositeFrameCache.clearColor = clearColor;
					this.compositeFrameCache.dotGrid = dotGridBackground;
					this.compositeFrameCache.dimmed = outlineView
						? hasEditingScope
						: isolationDimmed;
					this.compositeFrameCache.valid = true;
				},
			});
		}
		return filteredTextures;
	}

	/**
	 * Blit the cached composite frame reprojected through the current viewport,
	 * skipping the document render entirely. Used for viewport-only interaction
	 * frames (pan/zoom gesture). The blit shader maps the cached world bounds to
	 * NDC via the live viewport uniforms, so pan/zoom/rotation all reproject for
	 * free; the overlay layer re-renders separately so gizmos stay crisp.
	 */
	private renderViewportBlit(
		encoder: GPUCommandEncoder,
		canvasTexture: GPUTexture,
		profiler?: GPUTimingProfiler | null,
	): CanvasFrameTransaction | null {
		const cache = this.compositeFrameCache;
		const cacheTexture = this.cache.compositeFrameTexture;
		const viewport = this.viewportState.current;
		if (
			!cacheTexture ||
			!cache.worldBounds ||
			!cache.bakedWorldBounds ||
			!viewport
		) {
			return null;
		}

		const realCanvasWidth = this.viewportState.width;
		const realCanvasHeight = this.viewportState.height;

		// The orchestrator already applied the current viewport via
		// updateViewport; sync the GPU uniform buffer so the blit reprojects the
		// cached world bounds through the live pan/zoom/rotation.
		this.restoreViewportUniformsToGPU();

		const graph = new FrameGraph();
		const renderTarget = graph.importTexture(canvasTexture, "render-target");
		const cacheHandle = graph.importTexture(cacheTexture, "composite-frame");
		graph.addPass("Viewport Blit", {
			reads: [cacheHandle],
			writes: [renderTarget],
			neverCull: true,
			execute: (ctx) => {
				const pass = ctx.encoder.beginRenderPass({
					label: "Viewport Blit Pass",
					colorAttachments: [
						{
							view: ctx.view(renderTarget),
							clearValue: cache.clearColor,
							loadOp: "clear",
							storeOp: "store",
						},
					],
					timestampWrites: profiler?.timestampWrites("Viewport Blit"),
				});
				// The cached prebuf is transparent; reproduce the final-blit
				// background (dot grid drawn behind, then the cached content).
				if (cache.dotGrid) {
					this.drawDotGridBackground(
						pass,
						realCanvasWidth,
						realCanvasHeight,
						viewport,
					);
				}
				// Sample only the baked region: content frames leave the store's
				// margin partially rendered (culling clamps them to the viewport),
				// so blitting the full texture would reveal half-drawn content.
				const world = cache.worldBounds!;
				const baked = cache.bakedWorldBounds!;
				const bakedUVRect: BlitUVRect = {
					minU: (baked.minX - world.minX) / world.width,
					maxU: (baked.maxX - world.minX) / world.width,
					// Texture v=0 is the top row (world maxY).
					minV: (world.maxY - baked.maxY) / world.height,
					maxV: (world.maxY - baked.minY) / world.height,
				};
				this.composite.blitTextureToCanvas(
					pass,
					ctx.get(cacheHandle),
					this.canvasPixelsPerDocumentPixel === 1 &&
						this.cachedFrameMatchesViewportDensity()
						? alignToCanvasPixels(
								baked,
								world,
								viewport,
								realCanvasWidth,
								realCanvasHeight,
							)
						: baked,
					1.0,
					bakedUVRect,
					undefined,
					this.pixelPreviewEnabled ? "nearest" : "linear",
				);
				pass.end();
			},
		});
		return this.executeFrame(graph, encoder, new Map());
	}

	/**
	 * Whether the cached composite still covers the visible world. Pure pan /
	 * rotate frames (same zoom as the capture) must stay inside the baked
	 * region — outside it the store is unrendered or half-rendered. Zoom frames
	 * keep the pre-store behavior of blitting whatever is cached: the settle
	 * re-render restores full quality 100ms later.
	 */
	private cachedFrameCoversViewport(): boolean {
		const cache = this.compositeFrameCache;
		const viewport = this.viewportState.current;
		if (!viewport || !cache.bakedWorldBounds) return false;
		if (Math.abs(viewport.zoom - cache.viewportZoom) > 1e-9) return true;
		const visible = getVisibleWorldBounds(
			viewport,
			this.viewportState.width,
			this.viewportState.height,
		);
		// Half a device pixel of slack absorbs float error at the store edge.
		const eps = 0.5 / Math.max(viewport.zoom, Number.EPSILON);
		const baked = cache.bakedWorldBounds;
		return (
			visible.left >= baked.minX - eps &&
			visible.right <= baked.maxX + eps &&
			visible.bottom >= baked.minY - eps &&
			visible.top <= baked.maxY + eps
		);
	}

	/**
	 * The placed images whose load state moved on since the cached composite
	 * drew them, limited to a set whose bounds together stay within a part of
	 * the store a partial redraw accepts.
	 */
	private takeArrivedImages(
		elementsMap: Map<string, AnyArtObject>,
		storeBox: BoundingBox,
	): { taken: ReadonlyMap<string, ImageLoadState> } {
		const taken = new Map<string, ImageLoadState>();
		this.arrivedImagesTaken = taken;
		if (!this.compositeFrameCache.valid) return { taken };
		const areaLimit =
			storeBox.width * storeBox.height * ARRIVED_IMAGES_STORE_SHARE;
		let union: BoundingBox | null = null;
		for (const { image } of this.placedImagesOf(elementsMap)) {
			const state = this.imageLoadState(image.resourceUid, image.id);
			if (this.drawnImageStates.get(image.id) === state) continue;
			const bounds = this.renderState.boundsCache?.get(image.id);
			if (!bounds || !boundsIntersect(bounds, storeBox)) continue;
			const grown = unionBoundingBoxes(union, bounds);
			if (taken.size > 0 && grown && grown.width * grown.height > areaLimit) {
				continue;
			}
			union = grown;
			taken.set(image.id, state);
		}
		return { taken };
	}

	/**
	 * Remember the load state the frame drew each image in: the taken ones
	 * after a partial redraw, every placed one after a full frame. Returns
	 * whether images still wait for a redraw.
	 */
	private recordDrawnImages(
		elementsMap: Map<string, AnyArtObject>,
		storeBox: BoundingBox,
		wasPartial: boolean,
	): boolean {
		if (wasPartial) {
			// A partial redraw that took none has nothing left it can take.
			if (this.arrivedImagesTaken.size === 0) return false;
			for (const [id, state] of this.arrivedImagesTaken) {
				this.drawnImageStates.set(id, state);
			}
		} else {
			this.drawnImageStates.clear();
			for (const { image } of this.placedImagesOf(elementsMap)) {
				this.drawnImageStates.set(
					image.id,
					this.imageLoadState(image.resourceUid, image.id),
				);
			}
			return false;
		}
		for (const { image } of this.placedImagesOf(elementsMap)) {
			if (
				this.drawnImageStates.get(image.id) ===
				this.imageLoadState(image.resourceUid, image.id)
			) {
				continue;
			}
			const bounds = this.renderState.boundsCache?.get(image.id);
			if (bounds && boundsIntersect(bounds, storeBox)) return true;
		}
		return false;
	}

	/** Whether the cached composite frame holds the whole store it was drawn
	 *  into. */
	private cachedFrameCoversStore(): boolean {
		const { valid, bakedWorldBounds, storeBounds, storeDensity } =
			this.compositeFrameCache;
		if (!valid || !bakedWorldBounds || !storeBounds) return false;
		const eps = 0.5 / Math.max(storeDensity, Number.EPSILON);
		return (
			bakedWorldBounds.minX <= storeBounds.minX + eps &&
			bakedWorldBounds.maxX >= storeBounds.maxX - eps &&
			bakedWorldBounds.minY <= storeBounds.minY + eps &&
			bakedWorldBounds.maxY >= storeBounds.maxY - eps
		);
	}

	/**
	 * What each element of this frame that reads the picture beneath it
	 * reaches, for the partial-redraw planner: backdrop filters, whose
	 * footprint comes from their handlers, and inline composites, whose
	 * footprint comes from their drivers. The capture is also resampled
	 * between the store and the capture density, which reaches a couple of
	 * texels of the coarser one.
	 */
	private backdropReadsOf(
		entries: Iterable<BackdropElementEntry>,
		inlineCompositeIds: readonly string[],
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		worldBoundsOf: (element: AnyArtObject) => BoundingBox,
		prebufZoom: number,
	): PartialRedrawBackdropRead[] {
		const resampleReach =
			BACKDROP_RESAMPLE_REACH_TEXELS /
			Math.min(this.getRasterScale(), prebufZoom);
		const reads: PartialRedrawBackdropRead[] = Array.from(entries, (entry) => {
			const captured = this.getBackdropTextureBounds(entry);
			return {
				bounds: entry.bounds,
				footprint: entry.backdropFilters.reduce(
					(sum, filter) =>
						sum +
						readReachWithin(
							this.filterRenderer
								.getHandler(filter.processor)
								?.getBackdropFootprint(filter, captured) ?? 0,
							captured,
						),
					resampleReach,
				),
			};
		});
		for (const id of inlineCompositeIds) {
			const element = elementsMap.get(id);
			const driver =
				element &&
				this.backdropDrivers.find((d) => d.hasInlineComposite(element));
			if (!element || !driver) continue;
			// A glass solid draws past the element's own bounds, and the filters
			// after it past the solid.
			let drawn = worldBoundsOf(element);
			const plan = this.activeFramePlan?.filterPlans.get(element.id);
			if (plan) drawn = unionBounds(drawn, plan.textureBounds);
			driver.unionSolidBounds(element, (b) => {
				drawn = unionBounds(drawn, {
					...b,
					width: b.maxX - b.minX,
					height: b.maxY - b.minY,
				});
			});
			drawn = expandBounds(
				drawn,
				this.filterRenderer.calculateExpansion(
					localAppearances(element.filters),
					drawn,
				),
			);
			reads.push({
				bounds: drawn,
				footprint:
					resampleReach +
					readReachWithin(driver.getBackdropFootprint(element), drawn),
			});
		}
		return reads;
	}

	/**
	 * Hold back the next redraws for as long as the last gesture frame's cost
	 * asks, now that the frame after it shows what that cost was. Only a frame
	 * of the same gesture shows it: it arrives as soon as the GPU delivers it,
	 * while any other frame arrives after a wait for input or for the settle.
	 */
	private settleLastGestureFrame(strategy: RenderStrategy): void {
		if (this.lastGestureFrameStart == null) return;
		const now = performance.now();
		const frameMs = now - this.lastGestureFrameStart;
		this.lastGestureFrameStart = null;
		if (strategy !== RenderStrategy.viewportBlit) return;
		this.lastFullRedrawMs = Math.max(this.lastFullRedrawMs, frameMs);
		if (frameMs < STALL_FRAME_MS) return;
		this.staleBlitHeldUntil = now + frameMs * REANCHOR_HOLD_FACTOR;
		this.reanchorHeldUntil = this.staleBlitHeldUntil;
	}

	/**
	 * Copy the texels of `target` a blend over world `bounds` reads into the
	 * capture texture, at the same texel position. Only those texels are
	 * copied: a clip group's children blend against the store itself, where a
	 * whole-target copy per element would move the store's worth of texels
	 * each time. Call it with no pass open and the target's viewport bound.
	 */
	private captureBlendBackdrop(
		target: { encoder: GPUCommandEncoder; targetTexture: GPUTexture },
		bounds: BoundingBox,
	): void {
		const captureTexture = this.compositeState.captureTexture!;
		const rect = blendCaptureRect(
			bounds,
			this.getRasterFrame(),
			Math.min(target.targetTexture.width, captureTexture.width),
			Math.min(target.targetTexture.height, captureTexture.height),
		);
		if (!rect) return;
		const origin = { x: rect.x, y: rect.y };
		target.encoder.copyTextureToTexture(
			{ texture: target.targetTexture, origin },
			{ texture: captureTexture, origin },
			{ width: rect.width, height: rect.height, depthOrArrayLayers: 1 },
		);
	}

	/**
	 * Whether this frame fills in a view the cache lacks by drawing the view
	 * alone, leaving the store's margin to later frames. A costly view shows up
	 * in about half the time that way. Never twice in a row: the frame after it
	 * bakes the whole store. A frame of a gesture in progress is left out: it
	 * redraws only the part of the store the cache lacks, which is less than
	 * the view.
	 */
	private shouldDrawViewFirst(strategy: RenderStrategy): boolean {
		return (
			!this.lastFrameDrewViewFirst &&
			this.lastFullRedrawMs >= VIEW_FIRST_REDRAW_MS &&
			(strategy === RenderStrategy.viewportSettle ||
				strategy === RenderStrategy.overlayOnly) &&
			(!this.cachedFrameCoversViewport() ||
				!this.cachedFrameMatchesViewportDensity()) &&
			this.storeMarginOutweighsView()
		);
	}

	/**
	 * Whether the store's margin holds at least as many top-level elements as
	 * the view. Drawing the view first draws the view twice, so it only pays
	 * when the view is the smaller part of what the store holds.
	 */
	private storeMarginOutweighsView(): boolean {
		const structure = this.framePlanStructureCache?.structure;
		const viewport = this.viewportState.current;
		if (!structure || !viewport) return true;
		const reachPx = storeReachPxOf(this.panMarginPx * this.pixelRatio);
		const view = visibleBoundsToBox(
			getVisibleWorldBounds(
				viewport,
				this.viewportState.width,
				this.viewportState.height,
			),
		);
		const store = visibleBoundsToBox(
			getVisibleWorldBounds(
				viewport,
				this.viewportState.width + reachPx * 2,
				this.viewportState.height + reachPx * 2,
			),
		);
		let inView = 0;
		let inMargin = 0;
		for (const bounds of this.topLevelBoundsOf(structure)) {
			if (boundsIntersect(bounds, view)) inView++;
			else if (boundsIntersect(bounds, store)) inMargin++;
		}
		return inMargin >= inView;
	}

	/**
	 * Lay out every text of the document in the background, one at a time, so
	 * a pan onto texts not shown yet finds their outlines ready. A newer
	 * document takes over from the run of an older one.
	 */
	private async prefetchTextOutlines(
		elementsMap: Map<string, AnyArtObject>,
	): Promise<void> {
		const run = ++this.textPrefetchRun;
		for (const element of elementsMap.values()) {
			if (element.type !== "text") continue;
			await this.elements.ensureTextPaths(element);
			if (run !== this.textPrefetchRun) return;
		}
	}

	/**
	 * Ask for the image textures a frame drawing the store around the current
	 * view would draw with, so that during a gesture they load before the
	 * frame that ends it rather than costing a redraw after it.
	 */
	private requestStoreImages(
		resources: Readonly<Record<string, DocumentResource>>,
	): void {
		const structure = this.framePlanStructureCache;
		const viewport = this.viewportState.current;
		if (!structure || !viewport) return;
		const reachPx = storeReachPxOf(this.panMarginPx * this.pixelRatio);
		const width = this.viewportState.width + reachPx * 2;
		const height = this.viewportState.height + reachPx * 2;
		for (const { image, bounds } of this.placedImagesOf(
			structure.mergedElementsMap,
		)) {
			const resource = resources[image.resourceUid];
			if (
				resource &&
				boundsIntersectViewport(
					bounds.minX,
					bounds.minY,
					bounds.maxX,
					bounds.maxY,
					viewport,
					width,
					height,
				)
			) {
				this.imageTextures.request(resource, bounds);
			}
		}
	}

	/** Whether a gesture may keep showing a cached frame that lacks part of the
	 *  view: it may for as long as a redraw started then still ends within
	 *  MAX_VIEW_UNDRAWN_MS. */
	private mayLeaveViewUndrawn(): boolean {
		if (this.cachedFrameCoversViewport()) {
			this.viewUndrawnSince = null;
			return true;
		}
		const now = performance.now();
		this.viewUndrawnSince ??= now;
		return (
			now - this.viewUndrawnSince <
			Math.max(MIN_VIEW_UNDRAWN_MS, MAX_VIEW_UNDRAWN_MS - this.lastFullRedrawMs)
		);
	}

	private isReanchorOnHold(): boolean {
		return performance.now() < this.reanchorHeldUntil;
	}

	/**
	 * Whether the view has drifted more than `stepPx` CSS px from the cached
	 * store's centre on either axis, at the cache's own density.
	 */
	private storeDriftExceeds(stepPx: number): boolean {
		const store = this.compositeFrameCache.storeBounds;
		const viewport = this.viewportState.current;
		if (!store || !viewport || !this.cachedFrameMatchesViewportDensity()) {
			return false;
		}
		const driftX = Math.abs((store.minX + store.maxX) / 2 - viewport.x);
		const driftY = Math.abs((store.minY + store.maxY) / 2 - viewport.y);
		return Math.max(driftX, driftY) * viewport.zoom >= stepPx * this.pixelRatio;
	}

	/**
	 * Where a viewport-driven frame anchors the store when the cached one can
	 * be reused: it follows the view on the axis the view drifted furthest
	 * from the cached store's centre and keeps the cached centre on the
	 * other, so the part the cache lacks is a single strip. The other axis
	 * follows too once its drift reaches STORE_ANCHOR_KEEP_FRACTION of the
	 * margin, which keeps the view well inside the store. Null when the store
	 * simply centres on the view.
	 */
	private storeAnchorFor(
		density: number,
		marginPx: number,
	): { x: number; y: number } | null {
		const cache = this.compositeFrameCache;
		const viewport = this.viewportState.current;
		const store = cache.storeBounds;
		if (
			!viewport ||
			!store ||
			!cache.valid ||
			cache.storeDensity !== density ||
			viewport.rotation !== 0
		) {
			return null;
		}
		const centerX = (store.minX + store.maxX) / 2;
		const centerY = (store.minY + store.maxY) / 2;
		const driftX = Math.abs(viewport.x - centerX) * density;
		const driftY = Math.abs(viewport.y - centerY) * density;
		const keepLimit = marginPx * STORE_ANCHOR_KEEP_FRACTION;
		return driftX >= driftY
			? { x: viewport.x, y: driftY < keepLimit ? centerY : viewport.y }
			: { x: driftX < keepLimit ? centerX : viewport.x, y: viewport.y };
	}

	/**
	 * Whether the cached composite maps 1:1 onto the canvas: captured at the
	 * current zoom, at the viewport's own density and unrotated. A nearest
	 * blit then copies each cached texel to exactly one canvas pixel, which is
	 * what a fresh render of the same store would show.
	 */
	private cachedFrameMatchesViewportDensity(): boolean {
		const cache = this.compositeFrameCache;
		const viewport = this.viewportState.current;
		return (
			viewport != null &&
			viewport.rotation === 0 &&
			viewport.zoom === cache.viewportZoom &&
			cache.storeDensity === viewport.zoom
		);
	}

	/**
	 * Composite-level editing isolation dim, declared as the "Isolation Dim"
	 * graph pass. Extracted from renderDocument so the 175-line body reads as
	 * one named unit; its frame-local inputs arrive through {@link ctx}.
	 */
	private encodeIsolationDim(ctx: IsolationDimContext): void {
		// Composite-level editing isolation dimming (editing scope / scene3d
		// edit): dim everything, then re-render the editing subtree at full
		// opacity on top.
		const editingScopeId = this.renderState.editingScopeStack.at(-1)?.id;
		if (
			(editingScopeId || this.renderState.isolatedElementId) &&
			this.viewportState.bounds &&
			this.compositeState.captureTexture
		) {
			const scopeElement = editingScopeId
				? ctx.elementsMap.get(editingScopeId)
				: undefined;
			const isolatedElement = this.renderState.isolatedElementId
				? ctx.elementsMap.get(this.renderState.isolatedElementId)
				: undefined;
			const scopedLayer = findLayer(
				this.activeDocument?.layerNodes ?? {},
				editingScopeId,
			);
			const isPatternEditScopedLayer =
				scopedLayer?.transientKind === TRANSIENT_LAYER_KIND.PATTERN_EDIT;
			const scopedTransientElements =
				isPatternEditScopedLayer && scopedLayer && ctx.transientElements
					? [...ctx.transientElements.values()]
							.filter(
								({ layerId, topLevel }) =>
									topLevel !== false && layerId === scopedLayer.id,
							)
							.map(({ element }) => ctx.elementsMap.get(element.id) ?? element)
					: [];
			if (scopedLayer || isolatedElement || scopeElement) {
				// Capture current canvas (full-opacity render)
				const capture = this.compositeState.captureTexture;
				ctx.encoder.copyTextureToTexture(
					{ texture: ctx.prebufTexture },
					{ texture: capture },
					{
						width: this.viewportState.width,
						height: this.viewportState.height,
						depthOrArrayLayers: 1,
					},
				);

				// Clear canvas to the background, then reintroduce the captured
				// scene with the isolation dim opacity. Pattern-edit fully hides
				// the captured scene so only the working cell and neighbor previews
				// are redrawn in the second pass below.

				let dimPass = ctx.startNewPass(true);
				this.composite.blitTextureToCanvas(
					dimPass,
					capture,
					this.elements.getCurrentRenderTargetBounds()!,
					isPatternEditScopedLayer ? 0 : 0.3,
				);
				// The canvas now holds the dimmed copy, which no capture taken
				// during the frame has.
				this.backdropEffectCoordinator.invalidate();

				// Restore stroke pipeline state for element rendering
				dimPass.setPipeline(this.strokePipeline);
				dimPass.setBindGroup(0, this.viewportBinding.active.bindGroup);
				dimPass.setBindGroup(1, this.transformsBindGroup!);
				dimPass.setBindGroup(2, this.dummyGradientBindGroup);
				dimPass.setBindGroup(3, this.dummyMaskBindGroup);

				// Opacity of ancestors above the editing container; the container's
				// own opacity is applied per-element by renderElements below.
				let ancestorOpacity = 1.0;
				for (const scope of this.renderState.editingScopeStack) {
					if (scope.id === editingScopeId) continue;
					const g = ctx.elementsMap.get(scope.id);
					if (g) ancestorOpacity *= g.opacity ?? 1.0;
				}

				// The UI overlay draws a guide and everything inside one, so
				// nothing of theirs is painted over the dimmed copy.
				const editedElement = isolatedElement ?? scopeElement;
				if (
					!scopedLayer &&
					editedElement &&
					this.isInsideGuide(editedElement, ctx.elementsMap)
				) {
					dimPass.end();
					return;
				}

				if (scopedLayer) {
					if (scopedTransientElements.length > 0) {
						dimPass = this.renderElements(
							dimPass,
							scopedTransientElements,
							ctx.filteredTextures,
							ctx.elementsMap,
							1.0,
							null,
							undefined,
							"main",
							ctx.mainCompositeContext,
							ctx.localBoundsCache,
						);
					}
					const scopedElements = scopedLayer.elementIds
						.map((id) => ctx.elementsMap.get(id))
						.filter((el): el is AnyArtObject => el !== undefined);
					dimPass = this.renderElements(
						dimPass,
						scopedElements,
						ctx.filteredTextures,
						ctx.elementsMap,
						1.0,
						null,
						undefined,
						"main",
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
				} else if (isolatedElement && this.renderState.scene3dEditorCamera) {
					// The scene editor draws the scene over the canvas itself (see
					// encodeScene3DEditorView), so the element stays dimmed.
				} else if (isolatedElement) {
					// Scene3D edit isolation: only the edited element pops back to
					// full opacity (composed with its ancestor groups' opacity).
					dimPass = this.renderIsolatedElementPass(
						dimPass,
						isolatedElement,
						ctx.filteredTextures,
						ctx.elementsMap,
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
				} else if (scopeElement && isGroup(scopeElement)) {
					// Re-render the group's children at full opacity (dimmed only by
					// the group's own + ancestor opacity; each child's opacity is
					// applied by renderElements).
					const children = scopeElement.childIds
						.filter((id) => id !== scopeElement.clipPathId)
						.map((id) => ctx.elementsMap.get(id))
						.filter((el): el is AnyArtObject => el !== undefined);
					dimPass = this.renderElements(
						dimPass,
						children,
						ctx.filteredTextures,
						ctx.elementsMap,
						ancestorOpacity * (scopeElement.opacity ?? 1.0),
						placeElement(
							this.viewportManager.getAncestorMatrix(scopeElement.id),
							scopeElement,
						),
						undefined,
						"main",
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
					// The clip path stroke sits over the children, beside the group,
					// and carries the group's opacity already.
					const clipPathStroke = this.clipPathStrokeCache.getStrokeElement(
						scopeElement,
						(id) => ctx.elementsMap.get(id),
					);
					dimPass = this.renderElements(
						dimPass,
						clipPathStroke ? [clipPathStroke] : [],
						ctx.filteredTextures,
						ctx.elementsMap,
						ancestorOpacity,
						this.viewportManager.getAncestorMatrix(scopeElement.id),
						undefined,
						"main",
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
				} else if (
					scopeElement &&
					(isBlend(scopeElement) || isCompoundPath(scopeElement))
				) {
					// Blend / compound path: its sources are absorbed and not
					// standalone elements, so re-render the element itself —
					// its renderer draws the sources and intermediates. Draw position
					// comes from the element's transform index, so no parent transform
					// is needed here.
					dimPass = this.renderElements(
						dimPass,
						[scopeElement],
						ctx.filteredTextures,
						ctx.elementsMap,
						ancestorOpacity,
						null,
						undefined,
						"main",
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
				} else if (scopeElement) {
					// Single-element scope (path, image, text, …): same isolation
					// treatment as the scene3d isolated element.
					dimPass = this.renderIsolatedElementPass(
						dimPass,
						scopeElement,
						ctx.filteredTextures,
						ctx.elementsMap,
						ctx.mainCompositeContext,
						ctx.localBoundsCache,
					);
				}
				// A stroke drawn in a container scope is committed into that
				// container, so its preview is drawn like the scope's content.
				if (
					scopeElement &&
					isContainer(scopeElement) &&
					ctx.transientElements
				) {
					const previews = [...ctx.transientElements.values()]
						.filter(
							({ topLevel, inEditingScope }) =>
								topLevel !== false && inEditingScope === true,
						)
						.map(({ element }) => ctx.elementsMap.get(element.id) ?? element);
					if (previews.length > 0) {
						dimPass = this.renderElements(
							dimPass,
							previews,
							ctx.filteredTextures,
							ctx.elementsMap,
							ancestorOpacity * (scopeElement.opacity ?? 1.0),
							null,
							undefined,
							"main",
							ctx.mainCompositeContext,
							ctx.localBoundsCache,
						);
					}
				}
				dimPass.end();
			}
		}
	}

	/** Rasterization scale for filter offscreen passes, derived from the
	 * document's rasterizationDpi (72 DPI = 1 texel per world px). Fixed
	 * regardless of viewport zoom / display DPI / export scale so filter
	 * results stay stable. */
	private getRasterScale(): number {
		return (this.activeDocument?.rasterizationDpi ?? 72) / 72;
	}

	/** Density (texels per world px) of the backdrop-filter capture grid.
	 * Live frames follow the display density, capped at the raster scale so no
	 * zoom makes a capture larger than the raster scale would; at a high
	 * rasterizationDpi a full-canvas capture at the raster scale outgrows the
	 * texture pool budget and is reallocated every frame. Exports keep the
	 * raster scale so display-quality decisions never change exported pixels. */
	private getBackdropRasterScale(): number {
		const rasterScale = this.getRasterScale();
		if (this.renderState.isExport) return rasterScale;
		return Math.min(
			rasterScale,
			interactiveBakeDensity(
				rasterScale,
				this.viewportState.current?.zoom ?? 1,
			),
		);
	}

	/**
	 * Whether every backdrop filter of a live element maps each pixel to itself
	 * alone. Such a chain gives the same pixels on any grid, so it reads the
	 * target at the target's own density instead of the capture grid, and a
	 * capture never outgrows the target. Exports keep the capture grid.
	 */
	private readsBackdropPointwise(bdElem: BackdropElementEntry): boolean {
		return (
			!this.renderState.isExport &&
			croppedBakeReach(
				this.filterRenderer,
				bdElem.backdropFilters,
				bdElem.bounds,
			) === 0
		);
	}

	/**
	 * Execute GPU filter rendering for elements identified in the frame plan.
	 * Iterates layerPlans in order so filter rendering maintains correct layer ordering.
	 *
	 * For elements with `allAppearancePlans`, each appearance is rendered
	 * individually in array order, sub-filters applied per-appearance, and
	 * results composited into an accumulator texture. Element-level
	 * post-filters are applied to the final composite.
	 */
	private executeFilterPlans(
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
		framePlan: FramePlan,
		selectedPlans?: readonly ElementFilterPlan[],
		/** Where the selected plans' bakes are composited, when that target's
		 *  picture is known. */
		backdrop?: OffscreenBackdrop,
	): void {
		const { elementsMap, filterPlans, layerPlans } = framePlan;
		const backdropHostIds = this.activeFramePlan?.backdropHostIds;
		const rasterScale = this.getRasterScale();
		// Single density per cacheable bake: the hash, the byte budget, and the
		// bake itself all consume this exact value. Live frames follow the
		// display density capped by the element's bake budget; exports keep the
		// rasterizationDpi ceiling so display-quality decisions never change
		// exported pixels.
		const viewportZoom = this.viewportState.current?.zoom ?? 1;
		const cacheDensityFor = (bounds: { width: number; height: number }) => {
			const zoomBucket = interactiveBakeDensity(
				rasterScale,
				viewportZoom,
				bounds,
				{ isExport: this.renderState.isExport },
			);
			return this.renderState.isExport
				? Math.min(rasterScale, zoomBucket)
				: zoomBucket;
		};
		let plans: readonly ElementFilterPlan[];
		if (selectedPlans) {
			plans = selectedPlans;
		} else {
			const base = layerPlans.flatMap((layerPlan) =>
				layerPlan.elements.flatMap((element) => {
					const plan = filterPlans.get(element.id);
					return plan && !backdropHostIds?.has(element.id) ? [plan] : [];
				}),
			);
			// Group children never appear in layerPlan.elements (only top-level
			// elements do). Two kinds of child plans still have to run here:
			// wash plans, so the inline group recursion can blit the isolated
			// wash result from filteredTextures instead of drawing the dabs
			// buildup-dark; and plans of children that applyPostMasks composites
			// (a clip group child), because it would otherwise bake the child
			// unfiltered and that bake, once in filteredTextures, keeps the
			// draw-time bake of the plan from ever running.
			const seen = new Set(base.map((plan) => plan.elementId));
			for (const plan of filterPlans.values()) {
				if (seen.has(plan.elementId)) continue;
				if (backdropHostIds?.has(plan.elementId)) continue;
				const hasWash = plan.allAppearancePlans?.some(
					(p) => p.washStrokeOpacity != null,
				);
				const maskedByPostMasks =
					this.activeMaskApplicationPlans.get(plan.elementId)?.kind ===
					"subtree-composite";
				if (hasWash || maskedByPostMasks) {
					base.push(plan);
					seen.add(plan.elementId);
				}
			}
			plans = base;
		}

		// A full-bounds bake below switches culling off for its own element;
		// every other element culls against the region this frame draws.
		const frameBounds = this.viewportState.bounds;
		// A nested call draws into another bake's coverage, which the store
		// region need not contain; its kept bakes are cut for what it draws.
		const keptRegion =
			frameBounds &&
			this.partialRedrawStoreRegion &&
			boundsContain(this.partialRedrawStoreRegion, frameBounds)
				? this.partialRedrawStoreRegion
				: frameBounds;
		try {
			for (const fp of plans) {
				this.viewportState.bounds = frameBounds;
				const element = fp.element;
				// An underlay bake only feeds its shadow, which blurs away detail
				// finer than the filter can show. Baking at that density keeps the
				// shadow the same, costs a fraction, and lets the whole bake fit the
				// cache so pans reuse it. Exports keep their own density.
				const detailDensity =
					fp.underlay && !this.renderState.isExport
						? this.filterRenderer
								.getHandler(fp.postFilters[0].processor)
								?.getDetailDensity(fp.postFilters[0])
						: undefined;
				const cacheDensity = Math.min(
					cacheDensityFor(fp.textureBounds),
					detailDensity ?? Number.POSITIVE_INFINITY,
				);
				const detailBakeDensity =
					detailDensity != null && cacheDensity === detailDensity
						? cacheDensity
						: null;

				if (fp.allAppearancePlans) {
					// Per-appearance accumulator path: each appearance rendered
					// individually in array order with sub-filters applied.
					const keptBakeKey = this.computeIsolatedAppearancesBakeKey(
						fp,
						elementsMap,
						rasterScale,
					);
					const keptEntry =
						keptBakeKey && this.cacheManager.filteredElement.get(element.id);
					if (keptEntry && keptEntry.hash === keptBakeKey.hash) {
						filteredTextures.set(
							element.id,
							buildCachedFilteredTextureInfo(keptEntry, fp),
						);
						continue;
					}
					this.executePerAppearanceFilterPlan(
						encoder,
						filteredTextures,
						fp,
						elementsMap,
						rasterScale,
						keptBakeKey,
					);
					continue;
				}

				// A chain led by a source-ignoring filter (e.g. extrude3d) builds
				// its own self-sized output purely from element/scene geometry and
				// never reads the element's rasterized flat look — rendering that
				// flat look first would be pure waste (and it scales with the
				// filter's own expansion margin, e.g. extrude depth). Skip it and
				// hand applyFilters a throwaway placeholder instead.
				const firstPostFilter = fp.postFilters[0];
				const firstHandler = firstPostFilter
					? this.filterRenderer.getHandler(firstPostFilter.processor)
					: undefined;
				const rendersOwnSource =
					!!firstPostFilter &&
					!resolveRenderConfigure(firstHandler, firstPostFilter)
						.needsSourceTexture;

				// fp.textureBounds is fp.bounds expanded symmetrically by the filter
				// margin; recover that scalar so the offscreen bake can clamp to
				// (viewport + margin) without clipping the filter's bleed.
				const fpFilterMargin = (fp.textureBounds.width - fp.bounds.width) / 2;

				// The frame's own plan for the element is sized in world space: a
				// group child baked on its first draw hands that plan back in, while
				// mask content is baked from a plan built in its owner's space under
				// the same id. Only a world-space plan can be culled and clamped
				// against the viewport, or reused by a later frame.
				const isFramePlan =
					this.activeFramePlan?.filterPlans.get(element.id) === fp;

				// A kept bake covers what this frame's store shows plus the chain's
				// reach, cut on a grid laid from the element's whole bake, so later
				// frames inside it reuse it and see the pixels the whole bake would
				// give. A chain with a filter that forbids the cut, an underlay and
				// an export bake the whole element.
				const neededBounds = frameBounds
					? boundsIntersectionBox(fp.textureBounds, frameBounds)
					: fp.textureBounds;
				const keptNeededBounds =
					neededBounds && keptRegion && keptRegion !== frameBounds
						? boundsIntersectionBox(fp.textureBounds, keptRegion)
						: neededBounds;
				const cropReach =
					keptNeededBounds && !fp.underlay
						? croppedBakeReach(
								this.filterRenderer,
								fp.postFilters,
								fp.textureBounds,
							)
						: null;
				const keptBake =
					keptNeededBounds && cropReach != null
						? cropFilterBake(
								fp.textureBounds,
								keptNeededBounds,
								cropReach,
								cacheDensity,
							)
						: { bake: fp.textureBounds, valid: fp.textureBounds };

				// Frame-cache participation. A non-null hash means this element's
				// filtered bake may be reused across frames. Backdrop-reading chains
				// and groups holding a backdrop-filter element depend on what is
				// behind the element and stay frame-local, as do preview-overridden
				// elements and bakes past the cache budget.
				let cacheHash: string | null = null;
				let cacheContentHash: string | null = null;
				let cacheDeps: ReadonlySet<string> | null = null;
				let overBakeBudget = false;
				if (
					this.filterCacheFrame != null &&
					isFramePlan &&
					!rendersOwnSource &&
					!this.filterCacheFrame.blockedIds.has(element.id) &&
					!backdropHostIds?.has(element.id) &&
					!fp.postFilters.some(
						(f) =>
							resolveRenderConfigure(
								this.filterRenderer.getHandler(f.processor),
								f,
							).needsBackdrop,
					) &&
					this.bakeWithinCacheBudget(keptBake.bake, cacheDensity)
				) {
					// Everything this bake renders (group children, mask/compound/
					// blend sources, …). A preview override anywhere inside means
					// the bake would capture preview state — keep it frame-local.
					const deps = expandRenderFilter(new Set([element.id]), elementsMap);
					if (!setsIntersect(deps, this.filterCacheFrame.overrideIds)) {
						cacheDeps = deps;
						cacheContentHash = this.computeFilteredElementContentHash(
							fp,
							element,
							elementsMap,
						);
						cacheHash = `${cacheDensity}:${cacheContentHash}`;
					}
				}
				if (cacheHash != null) {
					const entry = this.cacheManager.filteredElement.get(element.id);
					const entryCovers =
						entry != null &&
						(neededBounds == null ||
							boundsContain(entry.validBounds, neededBounds));
					if (entry?.hash === cacheHash && entryCovers) {
						filteredTextures.set(
							element.id,
							buildCachedFilteredTextureInfo(entry, fp),
						);
						continue;
					}
					const differsOnlyInDensity =
						entry != null &&
						entryCovers &&
						entry.contentHash === cacheContentHash &&
						entry.density !== cacheDensity;
					if (
						differsOnlyInDensity &&
						this.shouldUseStaleBake(
							element.id,
							entry,
							entry.contentHash,
							cacheDensity,
							fp.textureBounds,
						)
					) {
						filteredTextures.set(
							element.id,
							buildCachedFilteredTextureInfo(entry, fp),
						);
						continue;
					}
					// A frame that draws only the viewport or a dirty rect (an
					// edit's commit, a partial redraw, or a preview frame with its
					// overrides) and finds no kept bake covering it bakes only what
					// it draws and leaves the bake for the cache to a follow-up
					// frame. The edit then does not pay for it, and a kept bake of
					// the store is not replaced by one cut to that smaller region.
					// A preview re-bakes that part every frame until a captured
					// frame asks for the follow-up.
					if (
						!entryCovers &&
						!this.fullStoreBakeThisFrame &&
						!this.renderState.isExport
					) {
						cacheHash = null;
						this.progressiveBakeDeferred = true;
					}
					// Past the frame's re-bake budget a frame still has to draw the
					// element, so it draws a coarser frame-local bake that a
					// follow-up frame replaces.
					if (
						cacheHash != null &&
						!differsOnlyInDensity &&
						this.fullStoreBakeThisFrame &&
						!this.takeProgressiveBakeBudget(
							element.id,
							fp.textureBounds,
							Math.ceil(keptBake.bake.width * cacheDensity) *
								Math.ceil(keptBake.bake.height * cacheDensity) *
								bytesPerTexel(this.canvasFormat),
						)
					) {
						cacheHash = null;
						overBakeBudget = true;
					}
				}

				// A kept bake is for later frames too, so neither it nor its filters
				// may be culled to the part of the store this frame draws. The
				// bakes nested in it cull and clamp against the kept region, so a
				// filtered child of a cropped group is not baked whole. An
				// underlay bake that is not kept (a preview frame's) keeps its
				// detail density but bakes only that part.
				const fixedDensityBake =
					cacheHash != null
						? { density: cacheDensity, fullBounds: true }
						: detailBakeDensity != null
							? { density: detailBakeDensity, fullBounds: false }
							: overBakeBudget
								? { density: cacheDensity / 2, fullBounds: false }
								: null;
				if (fixedDensityBake?.fullBounds) this.viewportState.bounds = null;
				const bakeBounds =
					cacheHash != null ? brandWorldBBox(keptBake.bake) : fp.textureBounds;
				if (cacheHash != null && cropReach != null) {
					this.viewportState.bounds = bakeBounds;
				}
				const offscreenResult: CoveredSurface<RasterizedRenderSurface> | null =
					rendersOwnSource
						? null
						: isGroup(element)
							? this.offscreen.renderGroupToTexture(
									encoder,
									element,
									bakeBounds,
									elementsMap,
									this.elementHierarchy.localBounds,
									rasterScale,
									fpFilterMargin,
									fixedDensityBake,
									fp.postFilters.length === 0,
									backdrop,
								)
							: this.offscreen.renderElementToTexture(
									encoder,
									element,
									bakeBounds,
									elementsMap,
									rasterScale,
									!isFramePlan,
									fpFilterMargin,
									undefined,
									fixedDensityBake,
									fp.postFilters.length === 0,
								);

				if (!rendersOwnSource && !offscreenResult) continue;
				if (!this.filterRenderer) continue;

				// The bake only supplies the silhouette here: the element itself is
				// drawn by the main pass, over what this chain builds from it.
				const underlay =
					fp.underlay && offscreenResult
						? this.buildFilterUnderlay(
								encoder,
								fp.postFilters[0],
								offscreenResult,
								cacheContentHash ?? "",
							)
						: null;
				if (underlay && offscreenResult) {
					if (
						cacheHash != null &&
						cacheContentHash != null &&
						cacheDeps != null
					) {
						this.storeFilteredElementBake(
							encoder,
							element.id,
							cacheHash,
							cacheContentHash,
							cacheDensity,
							cacheDeps,
							underlay.texture.texture,
							underlay.placement.bounds,
							underlay.placement.uvRect,
							keptBake.valid,
						);
					}
					filteredTextures.set(element.id, {
						source: offscreenResult,
						output: underlay,
						elementBounds: fp.bounds,
						textureBounds: fp.textureBounds,
						underlay: true,
						coverage: offscreenResult.coverage,
					});
					continue;
				}

				// Geometry filters build + bake their own solid inside postProcess;
				// give them the element/scene access and appearance scope they need.
				const geometry: FilterGeometryContext | undefined = rendersOwnSource
					? {
							element,
							elementsMap,
							compoundPathCache: this.cacheManager.compoundPath,
							getParentGroupMap: () => this.elementHierarchy.parentMap,
							resolvePatternTexture: (defId) =>
								this.resolvePatternTexture(defId),
							renderElementToTexture: (enc, el, bounds, map, scale) =>
								this.offscreen.renderElementToTexture(
									enc,
									el,
									bounds,
									map,
									scale,
									true,
								),
							texturePool: this.texturePool,
							resolveTextOutline: (el) => this.resolveTextOutline(el),
							requestTextOutline: (el) => this.requestTextOutline(el),
							imageLoadState: this.imageLoadState,
						}
					: undefined;

				const sourceTexture = rendersOwnSource
					? this.texturePool.acquire(
							1,
							1,
							this.canvasFormat,
							1,
							GPUTextureUsage.TEXTURE_BINDING |
								GPUTextureUsage.COPY_SRC |
								GPUTextureUsage.COPY_DST,
							"Filter Placeholder Source",
						)
					: // biome-ignore lint/style/noNonNullAssertion: guarded above.
						offscreenResult!.texture.texture;

				// The viewport clamp can bake only a sub-rect of the element; hand
				// world-anchoring filters (e.g. hk:paper-v2 fibers) the full element
				// rect plus the bake's offset within it so their output stays fixed
				// to the element instead of the displayed region.
				const bakedBounds = rendersOwnSource
					? fp.textureBounds
					: // biome-ignore lint/style/noNonNullAssertion: guarded above.
						brandWorldBBox(offscreenResult!.placement.bounds);
				const { texture: filteredTexture, overrides } =
					this.filterRenderer.applyFilters(
						sourceTexture,
						fp.postFilters,
						encoder,
						undefined,
						rendersOwnSource ? rasterScale : offscreenResult!.effectiveZoom,
						// The bake may be clamped smaller than fp.textureBounds, so the
						// filter must scale against the actual baked coverage. A grid-
						// aligned bake sits at a whole texel rather than centred, so
						// hand over where the content actually starts.
						{
							width: bakedBounds.width,
							height: bakedBounds.height,
							texelOffset: rendersOwnSource
								? undefined
								: {
										x:
											offscreenResult!.placement.uvRect.minU *
											offscreenResult!.texture.texture.width,
										y:
											offscreenResult!.placement.uvRect.minV *
											offscreenResult!.texture.texture.height,
									},
						},
						geometry
							? { elementId: element.id, cache: this.cacheManager.appearance }
							: undefined,
						geometry,
						undefined,
						{
							worldSize: {
								width: fp.textureBounds.width,
								height: fp.textureBounds.height,
							},
							sourceOffset: {
								x: bakedBounds.minX - fp.textureBounds.minX,
								y: fp.textureBounds.maxY - bakedBounds.maxY,
							},
						},
					);

				if (rendersOwnSource && !overrides) {
					// The leading filter produced nothing (e.g. an extrude
					// appearance with depth 0) — draw nothing for this element,
					// matching its already-suppressed flat look.
					this.offscreen.deferDestroy(sourceTexture);
					continue;
				}

				const sourceRef = rendersOwnSource
					? createFrameTextureRef(sourceTexture, (texture) =>
							this.offscreen.deferDestroy(texture),
						)
					: // biome-ignore lint/style/noNonNullAssertion: guarded above.
						offscreenResult!.texture;
				const outputBounds = rendersOwnSource
					? fp.bounds
					: // biome-ignore lint/style/noNonNullAssertion: guarded above.
						offscreenResult!.placement.bounds;
				const outputUvRect = rendersOwnSource
					? FULL_BLIT_UV_RECT
					: // biome-ignore lint/style/noNonNullAssertion: guarded above.
						offscreenResult!.placement.uvRect;
				// Self-sized override layers (extrude) never reach here with a
				// cacheHash (rendersOwnSource is excluded), so a plain chain result
				// is the only thing ever stored. An underlay plan whose handler
				// declined also lands here; a cache hit would read its full bake
				// back as an underlay, so it stays frame-local.
				if (
					cacheHash != null &&
					cacheContentHash != null &&
					cacheDeps != null &&
					!overrides &&
					!fp.underlay
				) {
					this.storeFilteredElementBake(
						encoder,
						element.id,
						cacheHash,
						cacheContentHash,
						cacheDensity,
						cacheDeps,
						filteredTexture,
						outputBounds,
						outputUvRect,
						keptBake.valid,
					);
				}
				filteredTextures.set(element.id, {
					source: createRenderSurface(
						sourceRef,
						{
							kind: "world-aabb",
							bounds: outputBounds,
							uvRect: outputUvRect,
						},
						{
							role: "color",
							alphaMode: "premultiplied",
							opacityState: "intrinsic",
						},
					),
					output: createRenderSurface(
						filteredTexture === sourceTexture
							? sourceRef
							: createBorrowedTextureRef(filteredTexture, "external"),
						{
							kind: "world-aabb",
							bounds: outputBounds,
							uvRect: outputUvRect,
						},
						{
							role: "color",
							alphaMode: "premultiplied",
							opacityState: "intrinsic",
						},
					),
					elementBounds: fp.bounds,
					textureBounds: fp.textureBounds,
					overrideLayers: overrides,
					coverage: offscreenResult?.coverage,
				});
			}
		} finally {
			this.viewportState.bounds = frameBounds;
		}
	}

	/**
	 * Run `filter` on the alpha of `coverage` alone and return what it adds
	 * beneath the element, or null when its handler cannot build one this
	 * frame. The returned texture is released with the frame.
	 */
	private buildFilterUnderlay(
		encoder: GPUCommandEncoder,
		filter: Filter,
		coverage: RasterizedRenderSurface,
		coverageHash: string,
	): RenderSurface | null {
		const result = this.filterRenderer
			.getHandler(filter.processor)
			?.postProcessUnderlay?.(
				{
					device: this.device,
					commandEncoder: encoder,
					coverage: {
						texture: coverage.texture.texture,
						uvRect: coverage.placement.uvRect,
						quad: quadOfBounds(coverage.placement.bounds),
					},
					rasterScale: coverage.effectiveZoom,
					coverageHash,
					profiler: this.activeProfiler,
				},
				filter,
			);
		if (!result) return null;
		return createRenderSurface(
			createFrameTextureRef(result.texture.texture, (texture) =>
				this.offscreen.deferDestroy(texture),
			),
			{ kind: "world-aabb", bounds: result.bounds, uvRect: result.uvRect },
			{ role: "color", alphaMode: "premultiplied", opacityState: "intrinsic" },
		);
	}

	/** Single source for the paint-hash callbacks — the clip-mask atlas and
	 *  the filtered-element cache must fingerprint paint identically, or a
	 *  change one of them tracks would leave the other stale. */
	private paintHashContext(): Parameters<typeof computePaintHash>[2] {
		return {
			resolvePatternTexture: (defId) => this.resolvePatternTexture(defId),
			resolveTextOutline: (el) => this.resolveTextOutline(el),
			imageLoadState: this.imageLoadState,
			filterRenderer: this.filterRenderer,
		};
	}

	private shouldUseStaleBake(
		elementId: string,
		entry: FilteredElementCacheEntry,
		contentHash: string,
		density: number,
		bounds: BoundingBox,
	): boolean {
		if (entry.contentHash !== contentHash || entry.density === density)
			return false;
		return !this.takeProgressiveBakeBudget(
			elementId,
			unionBoundingBoxes(bounds, entry.bounds)!,
			entry.byteSize * (density / entry.density) ** 2,
		);
	}

	/** Spend this frame's re-bake budget on a bake of `bytes` for the element,
	 *  or leave it to a follow-up frame when the budget is gone. The first
	 *  bake of a frame always fits, so every frame makes progress. A bake left
	 *  for later draws the element coarser inside `drawnBounds`, which a
	 *  captured frame remembers for the frame that replaces it. */
	private takeProgressiveBakeBudget(
		elementId: string,
		drawnBounds: BoundingBox,
		bytes: number,
	): boolean {
		// Paid for when the frame chose to redraw it.
		if (this.staleBakeRedraws.has(elementId)) return true;
		if (this.progressiveBakeBudget > 0) {
			this.progressiveBakeBudget -= bytes;
			return true;
		}
		this.progressiveBakeDeferred = true;
		if (this.captureCompositeFrameThisFrame) {
			this.staleBakeDraws.set(elementId, {
				bounds: drawnBounds,
				rebakeBytes: bytes,
			});
		}
		return false;
	}

	/**
	 * The stale bakes this frame replaces, as many as its re-bake budget
	 * holds, each with the world rect the cached composite drew it in.
	 */
	private takeStaleBakeDraws(storeBox: BoundingBox): {
		drawn: ReadonlyMap<string, BoundingBox>;
		rebakeBytes: number;
	} {
		this.dropUncachedStaleBakeDraws();
		const drawn = new Map<string, BoundingBox>();
		let rebakeBytes = 0;
		for (const [id, draw] of this.staleBakeDraws) {
			if (this.progressiveBakeBudget - rebakeBytes <= 0) break;
			// The store moved off it, and the capture keeps only what the store
			// holds.
			if (!boundsIntersect(draw.bounds, storeBox)) {
				this.staleBakeDraws.delete(id);
				continue;
			}
			drawn.set(id, draw.bounds);
			rebakeBytes += draw.rebakeBytes;
		}
		return { drawn, rebakeBytes };
	}

	/** Forget the stale bake draws the cached composite no longer holds. */
	private dropUncachedStaleBakeDraws(): void {
		const baked = this.compositeFrameCache.valid
			? this.compositeFrameCache.bakedWorldBounds
			: null;
		for (const [id, draw] of this.staleBakeDraws) {
			if (!baked || !boundsIntersect(draw.bounds, baked)) {
				this.staleBakeDraws.delete(id);
			}
		}
	}

	/** Content hash for a cached filtered bake. Push invalidation (element
	 *  edits, moves, deletions via changedElements) is the primary eviction
	 *  path; this hash catches what no element delta reports — filter
	 *  parameter edits and async paint changes (image decode, text outline
	 *  resolution) — plus the density bucket and the bake's world rect (its
	 *  position guards against a push miss relocating the bake). */
	private computeFilteredElementContentHash(
		fp: ElementFilterPlan,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): string {
		const paintHash = computePaintHash(
			element,
			elementsMap,
			this.paintHashContext(),
		);
		const tb = fp.textureBounds;
		return `${Math.round(tb.minX)},${Math.round(tb.minY)},${Math.round(
			tb.width,
		)}x${Math.round(tb.height)}:${fp.underlay ? "underlay" : "bake"}:${JSON.stringify(fp.postFilters)}:${paintHash}`;
	}

	/** Copy a just-produced filter result into a cache-owned texture. The copy
	 *  is negligible next to the chain it lets future frames skip. */
	private storeFilteredElementBake(
		encoder: GPUCommandEncoder,
		elementId: string,
		hash: string,
		contentHash: string,
		density: number,
		dependencyIds: ReadonlySet<string>,
		texture: GPUTexture,
		bounds: BoundingBox,
		uvRect: BlitUVRect,
		validBounds: BoundingBox,
	): void {
		const cacheTexture = this.device.createTexture({
			label: "Filtered Element Cache Texture",
			size: { width: texture.width, height: texture.height },
			format: texture.format,
			usage:
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_DST |
				GPUTextureUsage.COPY_SRC,
		});
		encoder.copyTextureToTexture(
			{ texture },
			{ texture: cacheTexture },
			{ width: texture.width, height: texture.height },
		);
		this.cacheManager.filteredElement.set(elementId, {
			hash,
			contentHash,
			density,
			texture: cacheTexture,
			bounds: brandWorldBBox(bounds),
			validBounds,
			uvRect,
			byteSize: texture.width * texture.height * bytesPerTexel(texture.format),
			dependencyIds,
		});
	}

	/**
	 * Bake every Repeat element's source subtree once and register one blit layer
	 * per computed instance. The source elements are absorbed (not in any
	 * layer.elementIds), so they reach the canvas only through here: the shared
	 * bake texture is blitted at each instance's world-space quad via the same
	 * `overrideLayers` path a self-sized extrude appearance uses. Repeats inside
	 * groups are baked here too, since the element dispatch has no repeat entry
	 * to fall back on.
	 */
	private bakeRepeats(
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
		framePlan: FramePlan,
	): void {
		const { elementsMap, layerPlans } = framePlan;
		const repeats = this.repeatsOf(elementsMap);
		if (repeats.length === 0) return;
		const rasterScale = this.getRasterScale();
		const boundsCache = this.elementHierarchy.localBounds;
		const region = this.viewportState.bounds;
		const parentMap = this.elementHierarchy.parentMap;
		const layerElementIds = new Set(
			layerPlans.flatMap((layerPlan) =>
				layerPlan.elements.map((element) => element.id),
			),
		);
		// A repeat is drawn when the groups holding it lead up to an element of
		// a layer; one absorbed as another element's source is not.
		const isDrawn = (repeat: AnyArtObject): boolean => {
			let id = repeat.id;
			for (
				let parentId = parentMap.get(id);
				parentId;
				parentId = parentMap.get(id)
			) {
				const parent = elementsMap.get(parentId);
				if (!parent || !isGroup(parent) || !parent.childIds.includes(id)) {
					return false;
				}
				id = parentId;
			}
			return layerElementIds.has(id);
		};
		for (const element of repeats) {
			if (!isDrawn(element)) continue;
			// A repeat this frame does not draw needs no bake.
			const reach =
				framePlan.filterPlans.get(element.id)?.textureBounds ??
				this.worldBoundsOf(element);
			if (region && !boundsIntersect(reach, region)) continue;
			const info = this.offscreen.bakeRepeat(
				encoder,
				element,
				this.viewportManager.getAncestorMatrix(element.id),
				elementsMap,
				rasterScale,
				boundsCache,
				filteredTextures,
			);
			if (info) filteredTextures.set(element.id, info);
		}
	}

	/**
	 * Multiply each deferred `ArtObject.mask` into its element's texture, after
	 * {@link executeFilterPlans} has produced one.
	 *
	 * Elements without a filter plan have no texture yet, so they are baked
	 * here first. The bake still carries any inherited clip mask through BG3,
	 * which is why an element can end up wearing both masks even though the
	 * GPU transform buffer only has room for one.
	 */
	private bakeElementWithWorldMasks(
		encoder: GPUCommandEncoder,
		element: AnyArtObject,
		bounds: WorldBBox,
		elementsMap: Map<string, AnyArtObject>,
		masks: readonly WorldMaskAssignment[],
		rasterScale: number,
		backdrop?: OffscreenBackdrop,
	): Pick<FilteredTextureInfo, "source" | "output" | "coverage"> | null {
		const baked: CoveredSurface<RasterizedRenderSurface> | null = isGroup(
			element,
		)
			? this.offscreen.renderGroupToTexture(
					encoder,
					element,
					bounds,
					elementsMap,
					this.elementHierarchy.localBounds,
					rasterScale,
					null,
					null,
					true,
					backdrop,
				)
			: this.offscreen.renderElementToTexture(
					encoder,
					element,
					bounds,
					elementsMap,
					rasterScale,
					false,
					null,
					undefined,
					null,
					true,
				);
		if (!baked) return null;
		const masked = this.offscreen.applyWorldMasksToTexture(
			encoder,
			baked,
			masks,
			rasterScale,
		);
		if (!masked) return null;
		return {
			source: baked,
			output: replaceRenderSurface(baked, masked),
			coverage: this.maskBackdropCoverage(encoder, baked, masks, rasterScale),
		};
	}

	/**
	 * Multiply the masks a bake was given into what its backdrop-filter
	 * elements cover, so the coverage keeps matching the masked bake. The
	 * unmasked coverage is released.
	 */
	private maskBackdropCoverage(
		encoder: GPUCommandEncoder,
		bake: CoveredSurface<RenderSurface>,
		masks: readonly WorldMaskAssignment[],
		rasterScale: number,
	): TextureRef | undefined {
		if (!bake.coverage) return undefined;
		const coverage = createRenderSurface(bake.coverage, bake.placement, {
			role: "coverage",
			alphaMode: "scalar",
			opacityState: "intrinsic",
		});
		const masked = this.offscreen.applyWorldMasksToTexture(
			encoder,
			coverage,
			masks,
			rasterScale,
		);
		if (!masked) return bake.coverage;
		releaseRenderSurface(coverage);
		return masked.texture;
	}

	/**
	 * Bake the clip groups that can share a pass into the clip group atlases
	 * and leave each in `filteredTextures` with its mask to apply, so the walk
	 * draws a group as one masked quad instead of ending its pass to bake it.
	 * A group takes this route with every clip group nested in it or not at
	 * all: a nested group left out would need a pass of its own inside the
	 * shared one. Groups are baked deepest first, since a group draws the
	 * bakes of the groups nested in it.
	 */
	private bakeClipGroupsToAtlas(
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
		elementsMap: Map<string, AnyArtObject>,
		framePlan: RendererFramePlan,
		skipElementIds: ReadonlySet<string> | undefined,
	): void {
		if (this.renderState.isExport || this.frameClipGroups.size === 0) return;
		const editingScopeId = this.renderState.editingScopeStack.at(-1)?.id;
		const parentMap = this.elementHierarchy.parentMap;

		// Whether the group and everything in it draws in a pass that cannot
		// end: no blend, no group opacity, no filter bake, no backdrop read.
		const eligibility = new Map<string, boolean>();
		const drawsInSharedPass = (element: AnyArtObject): boolean => {
			if (element.visible === false) return true;
			if (!hasNormalBlending(element)) return false;
			if (
				framePlan.filterPlans.has(element.id) ||
				framePlan.backdropEntries.has(element.id) ||
				this.hasIsolatedWashAppearances(element.id)
			) {
				return false;
			}
			const maskPlan = framePlan.maskApplicationPlans.get(element.id);
			if (maskPlan?.kind === "subtree-composite") {
				return filteredTextures.has(element.id);
			}
			if (!isGroup(element)) {
				return (
					isPath(element) ||
					isCompoundPath(element) ||
					element.type === "image" ||
					element.type === "text"
				);
			}
			if ((element.opacity ?? 1) !== 1 || element.id === editingScopeId) {
				return false;
			}
			if (element.clipPathId != null) {
				return this.drawsClipGroupInline(element.id) || isEligible(element);
			}
			return (
				localAppearances(element.filters).length === 0 &&
				childrenOf(element).every(drawsInSharedPass)
			);
		};
		const childrenOf = (group: Group): AnyArtObject[] =>
			group.childIds
				.filter((id) => id !== group.clipPathId)
				.flatMap((id) => elementsMap.get(id) ?? []);
		const isEligible = (group: Group): boolean => {
			let eligible = eligibility.get(group.id);
			if (eligible === undefined) {
				const entry = this.frameClipGroups.get(group.id);
				const plan = framePlan.groupCompositionPlans.get(group.id);
				eligible =
					entry != null &&
					this.maskEntriesByKey.has(entry.maskKey) &&
					plan?.kind === "isolated" &&
					plan.reasons.every((reason) => reason === "clip") &&
					group.id !== editingScopeId &&
					!this.drawsClipGroupInline(group.id) &&
					hasNormalBlending(group) &&
					localAppearances(group.filters).length === 0 &&
					childrenOf(group).every(drawsInSharedPass);
				eligibility.set(group.id, eligible);
			}
			return eligible;
		};
		const enclosingClipGroupOf = (id: string): Group | null => {
			for (
				let parentId = parentMap.get(id);
				parentId;
				parentId = parentMap.get(parentId)
			) {
				const parent = elementsMap.get(parentId);
				if (parent && isGroup(parent) && parent.clipPathId != null) {
					return parent;
				}
			}
			return null;
		};

		// A tree of eligible groups reserves its rects as a whole, from its
		// outermost group down, each group in the atlas of its depth.
		const reservedItems: Array<ClipGroupAtlasItem & { depth: number }> = [];
		const reserveTree = (
			group: Group,
			depth: number,
			reserved: Array<ClipGroupAtlasItem & { depth: number }>,
		): boolean => {
			const entry = this.frameClipGroups.get(group.id);
			const reservation =
				entry &&
				this.offscreen.reserveClipGroupAtlasBake(
					brandWorldBBox(entry.groupBounds),
					depth,
				);
			if (!reservation) return false;
			reserved.push({
				group,
				children: childrenOf(group),
				depth,
				...reservation,
			});
			const nested = (element: AnyArtObject): boolean => {
				if (!isGroup(element) || element.visible === false) return true;
				if (element.clipPathId == null) {
					return childrenOf(element).every(nested);
				}
				return (
					this.drawsClipGroupInline(element.id) ||
					reserveTree(element, depth + 1, reserved)
				);
			};
			return childrenOf(group).every(nested);
		};
		for (const groupId of this.frameClipGroups.keys()) {
			const group = elementsMap.get(groupId);
			if (!group || !isGroup(group) || !isEligible(group)) continue;
			const enclosing = enclosingClipGroupOf(groupId);
			if (enclosing && isEligible(enclosing)) continue;
			const reserved: Array<ClipGroupAtlasItem & { depth: number }> = [];
			if (!reserveTree(group, 0, reserved)) continue;
			reservedItems.push(...reserved);
		}

		const batches = Map.groupBy(reservedItems, (item) => item.depth);
		for (const depth of [...batches.keys()].sort((a, b) => b - a)) {
			const items = batches.get(depth) ?? [];
			const surfaces = this.offscreen.renderClipGroupAtlasBatch(
				encoder,
				depth,
				items,
				filteredTextures,
				elementsMap,
				skipElementIds,
				this.elementHierarchy.localBounds,
			);
			for (const item of items) {
				const surface = surfaces.get(item.group.id);
				const maskKey = this.frameClipGroups.get(item.group.id)?.maskKey;
				const mask = maskKey && this.maskEntriesByKey.get(maskKey);
				if (!surface || !mask) continue;
				filteredTextures.set(item.group.id, {
					source: surface,
					output: surface,
					elementBounds: item.bounds,
					textureBounds: item.bounds,
					postMasks: [mask],
				});
			}
		}
		this.restoreViewportUniformsToGPU();
	}

	/** Whether the walk bakes this element itself as it draws it, and applies
	 *  the element's mask stack to that bake. */
	private masksOwnBakeAtDraw(element: AnyArtObject): boolean {
		return (
			(isGroup(element) && element.clipPathId != null) ||
			(element.blendMode ?? "normal") !== "normal" ||
			(element.compositionMode ?? "normal") !== "normal"
		);
	}

	private applyPostMasks(
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
		elementsMap: Map<string, AnyArtObject>,
		/** Mask only this element, as the walk draws it. Without it the
		 *  backdrop hosts are left for that. */
		host?: { elementId: string; backdrop?: OffscreenBackdrop },
	): void {
		if (this.activeMaskApplicationPlans.size === 0) return;
		const boundsContext = this.maskBoundsContext;
		if (!boundsContext) return;
		// Display-following density, mirroring executeFilterPlans' cacheDensity:
		// masked bakes were pinned to the document raster scale, which kept the
		// whole bake blurry at any zoom past it no matter how often the frame
		// re-rendered. Export frames keep the raster scale so display-quality
		// decisions never change exported pixels.
		const rasterScale = this.renderState.isExport
			? this.getRasterScale()
			: interactiveBakeDensity(
					this.getRasterScale(),
					this.viewportState.current?.zoom ?? 1,
				);
		const atlasBakeItems: ColorAtlasBakeItem[] = [];
		const atlasBakeMasks = new Map<string, readonly WorldMaskAssignment[]>();
		const atlasCopyItems: ColorAtlasCopyItem[] = [];
		const atlasCopySources = new Map<
			string,
			{
				compute: boolean;
				existing: FilteredTextureInfo;
				masks: readonly WorldMaskAssignment[];
			}
		>();

		const hostPlan =
			host && this.activeMaskApplicationPlans.get(host.elementId);
		const plans: Iterable<[string, MaskApplicationPlan]> = host
			? hostPlan
				? [[host.elementId, hostPlan]]
				: []
			: this.activeMaskApplicationPlans;
		for (const [elementId, plan] of plans) {
			if (plan.kind !== "subtree-composite") continue;
			// processBackdropElement masks its composite at draw time; a bake
			// here would never be drawn.
			if (this.activeFramePlan?.backdropEntries.has(elementId)) continue;
			const isHost = this.activeFramePlan?.backdropHostIds.has(elementId);
			if (!host && isHost) continue;
			const element = elementsMap.get(elementId);
			if (!element) continue;
			const existing = filteredTextures.get(elementId);
			// A clip group is composited at draw time (renderClipGroup, or the
			// blend route for a blended one), which bakes its children over the
			// document drawn so far and applies this stack to that bake. Baking
			// it here instead would draw the children before the document
			// beneath them exists, so their blend modes would see nothing.
			// A blended element is baked by the blend route as it is drawn, and
			// that route masks the bake the same way.
			if (!existing && this.masksOwnBakeAtDraw(element)) continue;

			const masks = plan.masks.flatMap((planned) => {
				const mask = this.maskEntriesByKey.get(planned.key);
				return mask ? [mask] : [];
			});
			if (masks.length === 0) continue;

			if (existing?.overrideLayers) {
				// Self-sized layers (extrude solids) are blitted one by one, so the
				// masks go into each of them rather than into one combined texture.
				filteredTextures.set(elementId, {
					...existing,
					overrideLayers: existing.overrideLayers.map((layer) => {
						let sourceSurface: RenderSurface = layer;
						if (layer.placement.kind === "world-quad") {
							const flattened = this.offscreen.bakeQuadToTexture(
								encoder,
								layer,
							);
							if (!flattened) return layer;
							sourceSurface = replaceRenderSurface(sourceSurface, flattened);
						}

						const masked = this.offscreen.applyWorldMasksToTexture(
							encoder,
							sourceSurface,
							masks,
							rasterScale,
						);
						if (masked) {
							sourceSurface = replaceRenderSurface(sourceSurface, masked);
						}
						return {
							...sourceSurface,
							opacity: layer.opacity,
							coverage: layer.coverage,
						};
					}),
				});
				continue;
			}

			if (!existing) {
				const bounds = brandWorldBBox(
					computeWorldBounds(
						element,
						boundsContext,
						resolveParentGroupMap(boundsContext),
					),
				);

				// Frame-cache participation, mirroring executeFilterPlans: an
				// unfiltered masked bake covers its full bounds at R, so it is
				// viewport-independent and pans can reuse it. Filtered elements
				// stay out — their bake is cached (unmasked) by executeFilterPlans
				// under the same key, and two writers per key would thrash.
				let cacheHash: string | null = null;
				let cacheContentHash: string | null = null;
				let cacheDeps: ReadonlySet<string> | null = null;
				if (
					this.filterCacheFrame != null &&
					!this.filterCacheFrame.blockedIds.has(elementId) &&
					!isHost &&
					this.bakeWithinCacheBudget(bounds, rasterScale) &&
					!subtreeContainsScene3D(element, elementsMap)
				) {
					const deps = expandRenderFilter(new Set([elementId]), elementsMap);
					if (!setsIntersect(deps, this.filterCacheFrame.overrideIds)) {
						cacheDeps = deps;
						cacheContentHash = this.computeMaskedElementContentHash(
							element,
							elementsMap,
							masks,
							bounds,
						);
						cacheHash = `${rasterScale}:${cacheContentHash}`;
					}
				}
				if (cacheHash != null) {
					const entry = this.cacheManager.filteredElement.get(elementId);
					if (entry?.hash === cacheHash) {
						filteredTextures.set(
							elementId,
							buildCachedMaskedTextureInfo(entry, bounds),
						);
						continue;
					}
					if (
						cacheContentHash != null &&
						entry &&
						this.shouldUseStaleBake(
							elementId,
							entry,
							cacheContentHash,
							rasterScale,
							bounds,
						)
					) {
						filteredTextures.set(
							elementId,
							buildCachedMaskedTextureInfo(entry, bounds),
						);
						continue;
					}
				}
				const sharedMaskView = masks[0]?.textureView;
				const colorAtlasReservation =
					element.type === "path" &&
					(element.blendMode ?? "normal") === "normal" &&
					masks.length <= 16 &&
					sharedMaskView &&
					masks.every(
						(mask) => mask.atlasRect && mask.textureView === sharedMaskView,
					)
						? this.offscreen.reserveColorAtlasBake(bounds, rasterScale)
						: null;
				if (colorAtlasReservation) {
					atlasBakeItems.push({
						key: elementId,
						element,
						elementsMap,
						...colorAtlasReservation,
					});
					atlasBakeMasks.set(elementId, masks);
					continue;
				}

				const baked = this.bakeElementWithWorldMasks(
					encoder,
					element,
					bounds,
					elementsMap,
					masks,
					rasterScale,
					host?.backdrop,
				);
				if (!baked) continue;
				const { output } = baked;
				if (
					cacheHash != null &&
					cacheContentHash != null &&
					cacheDeps != null &&
					output.placement.kind === "world-aabb"
				) {
					this.storeFilteredElementBake(
						encoder,
						elementId,
						cacheHash,
						cacheContentHash,
						rasterScale,
						cacheDeps,
						output.texture.texture,
						output.placement.bounds,
						output.placement.uvRect,
						output.placement.bounds,
					);
				}
				filteredTextures.set(elementId, {
					source: baked.source,
					output,
					elementBounds: bounds,
					textureBounds: bounds,
					coverage: baked.coverage,
				});
				continue;
			}

			if (
				!existing.coverage &&
				this.offscreen.canDrawSurfaceWithAtlasMasks(existing.output, masks)
			) {
				atlasCopyItems.push({ key: elementId, surface: existing.output });
				atlasCopySources.set(elementId, {
					compute:
						(element.blendMode ?? "normal") !== "normal" ||
						ownCompositionModeOf(element) !== "normal",
					existing,
					masks,
				});
				continue;
			}

			const masked = this.offscreen.applyWorldMasksToTexture(
				encoder,
				existing.output,
				masks,
				surfaceDensity(existing.output),
			);
			if (!masked) continue;

			filteredTextures.set(elementId, {
				...existing,
				output: replaceRenderSurface(existing.output, masked),
				coverage: this.maskBackdropCoverage(
					encoder,
					{ ...existing.output, coverage: existing.coverage },
					masks,
					surfaceDensity(existing.output),
				),
			});
		}

		const atlasSurfaces = this.offscreen.renderColorAtlasBatch(
			encoder,
			atlasBakeItems,
		);
		for (const item of atlasBakeItems) {
			const masks = atlasBakeMasks.get(item.key);
			if (!masks) continue;
			const surface = atlasSurfaces.get(item.key);
			if (
				surface &&
				this.offscreen.canDrawSurfaceWithAtlasMasks(surface, masks)
			) {
				filteredTextures.set(item.key, {
					source: surface,
					output: surface,
					elementBounds: item.bounds,
					textureBounds: item.bounds,
					postMasks: masks,
				});
				continue;
			}
			const baked = this.bakeElementWithWorldMasks(
				encoder,
				item.element,
				item.bounds,
				item.elementsMap,
				masks,
				rasterScale,
			);
			if (!baked) continue;
			filteredTextures.set(item.key, {
				...baked,
				elementBounds: item.bounds,
				textureBounds: item.bounds,
			});
		}

		const copiedSurfaces = this.offscreen.copyColorSurfacesToAtlas(
			encoder,
			atlasCopyItems,
		);
		const computeItems: AtlasMaskComputeItem[] = [];
		const computeSources = new Map<
			string,
			{
				existing: FilteredTextureInfo;
				masks: readonly WorldMaskAssignment[];
			}
		>();
		for (const [elementId, { compute, existing, masks }] of atlasCopySources) {
			const copied = copiedSurfaces.get(elementId);
			if (!compute) {
				filteredTextures.set(elementId, {
					...existing,
					output: copied ?? existing.output,
					postMasks: masks,
				});
				continue;
			}
			if (copied) {
				computeItems.push({ key: elementId, source: copied, masks });
				computeSources.set(elementId, { existing, masks });
				continue;
			}
			const masked = this.offscreen.applyWorldMasksToTexture(
				encoder,
				existing.output,
				masks,
				surfaceDensity(existing.output),
			);
			if (!masked) continue;
			filteredTextures.set(elementId, {
				...existing,
				output: replaceRenderSurface(existing.output, masked),
				postMasks: undefined,
			});
		}
		const computedSurfaces = this.offscreen.applyAtlasMasksComputeBatch(
			encoder,
			computeItems,
		);
		for (const [elementId, { existing, masks }] of computeSources) {
			const output = computedSurfaces.get(elementId);
			if (output) {
				filteredTextures.set(elementId, {
					...existing,
					output,
					postMasks: undefined,
				});
				continue;
			}
			const masked = this.offscreen.applyWorldMasksToTexture(
				encoder,
				existing.output,
				masks,
				surfaceDensity(existing.output),
			);
			if (!masked) continue;
			filteredTextures.set(elementId, {
				...existing,
				output: replaceRenderSurface(existing.output, masked),
				postMasks: undefined,
			});
		}
	}

	/** Content hash for a cached masked (unfiltered) bake — the applyPostMasks
	 *  counterpart of computeFilteredElementHash. Push invalidation via
	 *  dependencyIds is the primary eviction path; the hash catches async paint
	 *  changes plus everything that reshapes the bake without an element delta.
	 *  Mask fingerprints change with every mask bake, so a re-baked clip path
	 *  misses here even though the masked element's own deps never name it.
	 *  Shared-atlas entries deliberately keep one bind-group identity across
	 *  those changes. */
	private computeMaskedElementContentHash(
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		masks: readonly AssignedMask[],
		bounds: BoundingBox,
	): string {
		const paintHash = computePaintHash(
			element,
			elementsMap,
			this.paintHashContext(),
		);
		const maskKey = masks
			.map((m) => `${m.fingerprint}i${m.inverted ? 1 : 0}`)
			.join(",");
		return `masked:${Math.round(bounds.minX)},${Math.round(
			bounds.minY,
		)},${Math.round(bounds.width)}x${Math.round(bounds.height)}:${maskKey}:${paintHash}`;
	}

	/** A cacheable bake covers its full world bounds; refuse when that would
	 *  dwarf the canvas or exceed the cache's per-entry byte cap — otherwise
	 *  every frame pays a full bake + copy only for set() to reject it. */
	private bakeWithinCacheBudget(bounds: BoundingBox, density: number): boolean {
		const bakePx =
			Math.ceil(bounds.width * density) * Math.ceil(bounds.height * density);
		return (
			bakePx <=
				this.viewportState.width *
					this.viewportState.height *
					FILTER_CACHE_FULL_BAKE_BUDGET_FACTOR &&
			bakePx * bytesPerTexel(this.canvasFormat) <=
				this.cacheManager.filteredElement.maxEntryBytes
		);
	}

	/**
	 * Render each appearance individually in filters-array order, apply
	 * per-appearance sub-filters, composite into an accumulator texture,
	 * then apply element-level post-filters to the final composite.
	 */
	private executePerAppearanceFilterPlan(
		encoder: GPUCommandEncoder,
		filteredTextures: Map<string, FilteredTextureInfo>,
		fp: ElementFilterPlan,
		elementsMap: Map<string, AnyArtObject>,
		rasterScale: number,
		keptBakeKey: IsolatedAppearancesBakeKey | null,
	): void {
		const info = this.renderIsolatedAppearances(
			encoder,
			fp,
			elementsMap,
			rasterScale,
			keptBakeKey,
		);
		if (info) filteredTextures.set(fp.element.id, info);
	}

	/**
	 * Identity of a per-appearance bake that later frames may reuse, or null
	 * when the bake has to stay frame-local. The accumulator covers the
	 * element's whole texture bounds at the document's raster scale, so the
	 * identity holds no viewport state. Washes keep their own cache, a wet
	 * stroke or a backdrop-reading filter depends on what lies beneath, and a
	 * target coarser than the raster scale takes a coarser bake.
	 */
	private computeIsolatedAppearancesBakeKey(
		fp: ElementFilterPlan,
		elementsMap: Map<string, AnyArtObject>,
		rasterScale: number,
	): IsolatedAppearancesBakeKey | null {
		const element = fp.element;
		const plans = fp.allAppearancePlans;
		if (
			!plans ||
			this.filterCacheFrame == null ||
			this.activeFramePlan?.filterPlans.get(element.id) !== fp ||
			this.filterCacheFrame.blockedIds.has(element.id) ||
			this.activeFramePlan.backdropHostIds?.has(element.id) ||
			plans.some(
				(plan) =>
					plan.washStrokeOpacity != null ||
					CanvasLayer.wetStrokeOf(plan.appearance) != null,
			) ||
			[...fp.postFilters, ...plans.flatMap((plan) => plan.postSubFilters)].some(
				(f) =>
					resolveRenderConfigure(this.filterRenderer.getHandler(f.processor), f)
						.needsBackdrop,
			) ||
			this.offscreen.resolveTargetDensityLimit() < rasterScale ||
			!this.bakeWithinCacheBudget(fp.textureBounds, rasterScale)
		) {
			return null;
		}
		const dependencyIds = expandRenderFilter(
			new Set([element.id]),
			elementsMap,
		);
		if (setsIntersect(dependencyIds, this.filterCacheFrame.overrideIds)) {
			return null;
		}
		// The paint hash reads fill and stroke appearances only; content
		// appearances and the element's geometry filters shape this bake too.
		const contentHash = `appearances:${this.computeFilteredElementContentHash(
			fp,
			element,
			elementsMap,
		)}:${JSON.stringify(localAppearances(element.filters))}`;
		return {
			hash: `${rasterScale}:${contentHash}`,
			contentHash,
			dependencyIds,
		};
	}

	private hasIsolatedWashAppearances(elementId: string): boolean {
		return (
			this.activeFramePlan?.filterPlans
				.get(elementId)
				?.allAppearancePlans?.some((plan) => plan.washStrokeOpacity != null) ??
			false
		);
	}

	/**
	 * Render every appearance of `fp` in isolation and composite them into an
	 * accumulator (wash strokes apply strokeOpacity exactly once here).
	 * Shared by the top-level filter-plan path and the group container route.
	 */
	private renderIsolatedAppearances(
		encoder: GPUCommandEncoder,
		fp: ElementFilterPlan,
		elementsMap: Map<string, AnyArtObject>,
		rasterScale: number,
		/** Keeps the result for later frames under this identity. */
		keptBakeKey: IsolatedAppearancesBakeKey | null = null,
	): FilteredTextureInfo | null {
		// Wash isolation (dab render + erosion + pyramid blur) is expensive
		// and, being fixed-R/DPI-scaled, zoom-independent: reuse the committed
		// result until the element's content changes.
		const isTransientElement = this.renderState.transientElementIds.has(
			fp.element.id,
		);
		const washCacheKey = this.washResults.keyFor(
			fp,
			rasterScale,
			isTransientElement,
		);
		if (washCacheKey) {
			const hit = this.washResults.get(fp.element.id, washCacheKey);
			if (hit) return hit;
		}
		const plans = fp.allAppearancePlans!;

		// A live-preview wash re-runs its full isolation every frame, so bound
		// it to what is visible: clip to the viewport and render at display
		// density. Committed strokes render once at full scale and get cached.
		let isolationBounds: WorldBBox = fp.textureBounds;
		let isolationScale = rasterScale;
		const isTransientWash =
			isTransientElement &&
			plans.some((plan) => plan.washStrokeOpacity != null);
		if (isTransientWash) {
			const padWorld = plans.reduce(
				(pad, plan) =>
					plan.washWetEdge
						? Math.max(
								pad,
								Math.min(plan.washWetEdge.width, plan.washBrushSize ?? 0) +
									plan.washWetEdge.blur,
							)
						: pad,
				0,
			);
			const domain = resolveTransientWashDomain({
				textureBounds: fp.textureBounds,
				viewportBounds: this.viewportState.bounds,
				viewportPixelWidth: this.viewportState.width,
				rasterScale,
				padWorld,
			});
			if (domain == null) return null;
			isolationBounds = brandWorldBBox(domain.bounds);
			isolationScale = domain.scale;
		}

		// Collect pre-filters (geometry deformations like zigzag) to apply
		// to each isolated appearance.
		const preFilters = localAppearances(fp.element.filters).filter((f) =>
			isGeometryFilter(f, this.filterRenderer),
		);

		// Create accumulator texture at element-level textureBounds size.
		// Wash plans cap at 4096 px per side (64 MB) so even a huge stroke's
		// result always fits the cross-frame cache — effectiveZoom below
		// scales the isolated render down to match.
		const maxDim = Math.min(
			this.device.limits.maxTextureDimension2D,
			washCacheKey != null ? 4096 : Number.POSITIVE_INFINITY,
		);
		let accWidth = Math.min(
			Math.ceil(isolationBounds.width * isolationScale),
			maxDim,
		);
		let accHeight = Math.min(
			Math.ceil(isolationBounds.height * isolationScale),
			maxDim,
		);
		if (accWidth <= 0 || accHeight <= 0) return null;

		const accTexture = this.texturePool.acquire(
			accWidth,
			accHeight,
			this.canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			"Per-Appearance Accumulator",
		);

		// Texture may be larger than requested due to quantization in pool.
		// All attachments and viewport must use the actual texture dimensions.
		accWidth = accTexture.width;
		accHeight = accTexture.height;

		// Viewport for blit passes targeting the accumulator
		const effectiveZoom = Math.min(
			accWidth / isolationBounds.width,
			accHeight / isolationBounds.height,
			isolationScale,
		);
		const accViewport = {
			x: (isolationBounds.minX + isolationBounds.maxX) / 2,
			y: (isolationBounds.minY + isolationBounds.maxY) / 2,
			zoom: effectiveZoom,
			rotation: 0,
		};

		// A kept bake has to be the picture every frame would draw: no pass
		// culled against this frame's region, none shrunk to fit a texture
		// limit or baked coarser for a coarser target.
		let bakedAtRasterScale = matchesDensity(effectiveZoom, isolationScale);

		for (let i = 0; i < plans.length; i++) {
			const plan = plans[i];

			// Wash strokes: the appearance renders flow-only into
			// the isolated texture; its opacity and strokeOpacity apply exactly
			// once at composite time below.
			const isWash = plan.washStrokeOpacity != null;
			// rasterScale is DPI-derived (zoom-free), so the wet edge's texel
			// grid is already viewport-independent at this scale; a
			// brush-derived fixed-R blowup produced multi-hundred-MB
			// accumulators on large strokes.
			// Virtual element with element-level pre-filters, this appearance's
			// pre sub-filters promoted next to them, and the single appearance.
			// The appearance keeps only its post sub-filters: the promoted ones
			// would otherwise deform the geometry a second time when the path
			// resolves its appearance passes.
			const virtualElement = {
				...fp.element,
				filters: [
					...preFilters,
					...plan.preSubFilters,
					{
						...plan.appearance,
						subFilters: plan.postSubFilters,
						...(isWash ? { opacity: 1 } : {}),
					},
				],
			} as AnyArtObject;

			// Render to isolated offscreen texture using unified element-level
			// bounds so all appearances share the same coordinate space when
			// composited onto the accumulator.
			const wetStroke = CanvasLayer.wetStrokeOf(plan.appearance);
			const appResult = wetStroke
				? this.renderWetAppearanceToTexture(
						encoder,
						fp.element,
						wetStroke,
						isolationBounds,
						// The wet route allocates a texture spanning the whole isolation
						// at this scale, so it must follow the accumulator's capped
						// size or a huge stroke exceeds the GPU texture limit.
						effectiveZoom,
						this.viewportManager.getTransformIndex(fp.element.id),
					)
				: this.offscreen.renderElementToTexture(
						encoder,
						virtualElement,
						isolationBounds,
						elementsMap,
						isolationScale,
					);
			if (!appResult) {
				bakedAtRasterScale = false;
				continue;
			}
			bakedAtRasterScale &&= matchesDensity(
				appResult.effectiveZoom,
				isolationScale,
			);
			const appTexture = appResult.texture.texture;

			// Apply sub-filters if any (same shared encoder)
			if (plan.postSubFilters.length > 0) {
				this.filterRenderer.applyFilters(
					appTexture,
					plan.postSubFilters,
					encoder,
					undefined,
					appResult.effectiveZoom,
					isolationBounds,
				);
			}

			// Watercolor rim on the isolated wash appearance.
			if (isWash && plan.washWetEdge) {
				const scratch = this.washCompositor.applyWetEdge(
					encoder,
					appTexture,
					plan.washWetEdge,
					1 / appResult.effectiveZoom,
					plan.washBrushSize ?? 0,
				);
				for (const texture of scratch) this.offscreen.deferDestroy(texture);
			}

			// Blit appearance result onto accumulator
			// (appTexture now contains filtered result via copyTextureToTexture)
			const entry = this.uniformScope.acquire(accViewport, accWidth, accHeight);
			this.pushViewportBinding(entry);

			if (plan.blendMode !== "normal" && i > 0) {
				// Non-normal blend requires reading the accumulator as dest texture.
				// Copy current accumulator state before compositing.
				const accCopy = this.texturePool.acquire(
					accWidth,
					accHeight,
					this.canvasFormat,
					1,
					GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
					"Accumulator Copy for Composite",
				);

				encoder.copyTextureToTexture(
					{ texture: accTexture },
					{ texture: accCopy },
					{ width: accWidth, height: accHeight },
				);

				const compositePass = encoder.beginRenderPass({
					label: `Composite Blit Pass ${i}`,
					colorAttachments: [
						{
							view: accTexture.createView(),
							clearValue: { r: 0, g: 0, b: 0, a: 0 },
							loadOp: i === 0 ? "clear" : "load",
							storeOp: "store",
						},
					],
				});

				const source = createCompositeSourceSurface(appTexture, {
					kind: "world-aabb",
					bounds: appResult.placement.bounds,
					uvRect: appResult.placement.uvRect,
				});
				this.composite.compositeSurfaceToCanvas({
					passEncoder: compositePass,
					source,
					backdrop: createBlendBackdrop(accCopy, undefined, source.placement),
					blendMode: plan.blendMode,
					placementOpacity: createPlacementOpacity(
						plan.opacity * (plan.washStrokeOpacity ?? 1),
					),
					pipeline: this.compositePipeline,
				});

				compositePass.end();
				this.offscreen.deferDestroy(accCopy);
			} else {
				const blitPass = encoder.beginRenderPass({
					label: `Accumulator Blit Pass ${i}`,
					colorAttachments: [
						{
							view: accTexture.createView(),
							clearValue: { r: 0, g: 0, b: 0, a: 0 },
							loadOp: i === 0 ? "clear" : "load",
							storeOp: "store",
						},
					],
				});

				this.composite.blitTextureToCanvas(
					blitPass,
					appTexture,
					appResult.placement.bounds,
					plan.opacity * (plan.washStrokeOpacity ?? 1),
					appResult.placement.uvRect,
					this.blitPipeline,
				);

				blitPass.end();
			}
			this.popViewportBinding();
			releaseRenderSurface(appResult);
		}

		// Apply element-level post-filters to the accumulator. Use effectiveZoom
		// (not the raw rasterScale) so applyFilters' contentBounds*zoom matches
		// the accumulator's actual texel size when the GPU limit clamps it.
		if (fp.postFilters.length > 0) {
			this.filterRenderer.applyFilters(
				accTexture,
				fp.postFilters,
				encoder,
				undefined,
				effectiveZoom,
				isolationBounds,
			);
		}

		// Compute blit UV rect to crop pool quantization margin.
		const accUsedW = isolationBounds.width * effectiveZoom;
		const accUsedH = isolationBounds.height * effectiveZoom;
		const accUHalf = accUsedW / (2 * accWidth);
		const accVHalf = accUsedH / (2 * accHeight);
		const accBlitUvRect: BlitUVRect =
			accUsedW >= accWidth && accUsedH >= accHeight
				? FULL_BLIT_UV_RECT
				: {
						minU: 0.5 - accUHalf,
						minV: 0.5 - accVHalf,
						maxU: 0.5 + accUHalf,
						maxV: 0.5 + accVHalf,
					};

		if (washCacheKey != null) {
			return this.washResults.store(fp.element.id, {
				key: washCacheKey,
				texture: accTexture,
				placement: { bounds: fp.textureBounds, uvRect: accBlitUvRect },
				elementBounds: fp.bounds,
				textureBounds: fp.textureBounds,
				bytes: accWidth * accHeight * 4,
			});
		}

		// A stroke whose brush texture is still loading is left out of this
		// bake, and the bake's identity does not tell.
		if (keptBakeKey && bakedAtRasterScale && !this.isLoadingResources) {
			this.storeFilteredElementBake(
				encoder,
				fp.element.id,
				keptBakeKey.hash,
				keptBakeKey.contentHash,
				rasterScale,
				keptBakeKey.dependencyIds,
				accTexture,
				isolationBounds,
				accBlitUvRect,
				isolationBounds,
			);
		}

		// accTexture contains the final result (applyFilters writes back via copyTextureToTexture)
		const accRef = createFrameTextureRef(accTexture, (texture) =>
			this.offscreen.deferDestroy(texture),
		);
		const accSurface = createRenderSurface(
			accRef,
			{
				kind: "world-aabb",
				bounds: isolationBounds,
				uvRect: accBlitUvRect,
			},
			{
				role: "color",
				alphaMode: "premultiplied",
				opacityState: "intrinsic",
			},
		);
		return {
			source: accSurface,
			output: accSurface,
			elementBounds: fp.bounds,
			textureBounds: isolationBounds,
		};
	}

	/**
	 * Identity of everything drawn below `elementId` that overlaps `bounds` —
	 * what a mixing stroke's result depends on besides its own content
	 *. Document updates are immutable, so object identity IS
	 * content identity: a per-object serial captures a change without deep
	 * hashing. Null when the element is not in this frame's plan, which makes
	 * the caller skip caching rather than cache under a wrong key.
	 */
	private backdropContentKeyFor(
		elementId: string,
		bounds: BoundingBox,
	): string | null {
		if (this.renderState.transientElementIds.has(elementId)) return null;
		const plan = this.activeFramePlan;
		if (!plan) return null;
		const boundsCache = this.elementHierarchy.localBounds;
		const parts: string[] = [];
		let reachedTarget = false;

		const visit = (element: AnyArtObject): boolean => {
			if (element.id === elementId) return true;
			const elementBounds = calculateElementBounds(
				element,
				plan.elementsMap,
				boundsCache,
			);
			if (boundsIntersect(elementBounds, bounds)) {
				// A mixing stroke's own key already folds in what it mixed
				// from, so using it here carries invalidation up the chain.
				const mixKey = this.mixStrokeRenderer?.resultKeyOf(element.id);
				const imageSuffix =
					element.type === "image"
						? `:${this.imageLoadState(element.resourceUid, element.id)}`
						: "";
				parts.push(
					`${element.id}#${mixKey ?? this.objectSerial(element)}${imageSuffix}`,
				);
			}
			const childIds = getContainerChildIds(element);
			if (childIds) {
				for (const childId of childIds) {
					const child = plan.elementsMap.get(childId);
					if (child && visit(child)) return true;
				}
			}
			return false;
		};

		for (const layerPlan of plan.layerPlans) {
			parts.push(
				`L${layerPlan.layerId}:${layerPlan.opacity}:${layerPlan.blendMode}`,
			);
			for (const element of layerPlan.elements) {
				if (visit(element)) {
					reachedTarget = true;
					break;
				}
			}
			if (reachedTarget) break;
		}
		if (!reachedTarget) return null;
		if (this.activeDocument) {
			parts.push(`A${this.objectSerial(this.activeDocument.artboards)}`);
		}
		// Hashed, not joined verbatim: nested mixing keys would otherwise
		// compound in length down a chain of strokes.
		return CanvasLayer.hashKeyString(parts.join("|")).toString(36);
	}

	private hasExternalImageStateDrift(document: Document): boolean {
		if (this.drawnImageStates.size === 0) return false;
		for (const [imageId, drawnState] of this.drawnImageStates) {
			const el = document.objects[imageId];
			if (!el || el.type !== "image") continue;
			const resource = document.resources[el.resourceUid];
			if (!resource || resource.type !== "external") continue;
			if (this.imageTextures.stateOf(resource, imageId) !== drawnState) {
				return true;
			}
		}
		return false;
	}

	/** FNV-1a over a key string; unsigned so the base-36 form stays short. */
	private static hashKeyString(value: string): number {
		let hash = 0x811c9dc5;
		for (let i = 0; i < value.length; i++) {
			hash ^= value.charCodeAt(i);
			hash = Math.imul(hash, 0x01000193);
		}
		return hash >>> 0;
	}

	/** Stable per-object number, assigned on first sight. */
	private objectSerial(object: object): number {
		let serial = this.objectSerials.get(object);
		if (serial == null) {
			serial = ++this.objectSerialCounter;
			this.objectSerials.set(object, serial);
		}
		return serial;
	}

	/** Max shared-pyramid blur sigma the element's backdrop filters declare
	 *  (in R texels), so the coordinator plans its batch pyramid deep enough. */
	private getBackdropBlurSigma(bdElem: BackdropElementEntry): number {
		const rasterScale = this.getBackdropRasterScale();
		return bdElem.backdropFilters.reduce(
			(max, filter) =>
				Math.max(
					max,
					this.filterRenderer
						.getHandler(filter.processor)
						?.getBackdropBlurSigma?.(filter, rasterScale) ?? 0,
				),
			0,
		);
	}

	/** Texture bounds a backdrop element's filter chain runs over: element
	 *  bounds expanded by the chain's largest expansion margin. */
	private getBackdropTextureBounds(bdElem: BackdropElementEntry): BoundingBox {
		const { bounds, backdropFilters, regularFilters } = bdElem;
		const backdropExpansion = this.filterRenderer.calculateExpansion(
			backdropFilters,
			bounds,
		);
		const regularExpansion = this.filterRenderer.calculateExpansion(
			regularFilters,
			bounds,
		);
		return expandBounds(bounds, Math.max(backdropExpansion, regularExpansion));
	}

	/**
	 * Draw a backdrop-filter element where the render walk meets it, so the
	 * elements after it — its group siblings included — draw over the result.
	 */
	private drawBackdropElement(
		pass: GPURenderPassEncoder,
		entry: BackdropElementEntry,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number,
		compositeContext: CompositeRenderContext,
		compositeBackdrop: CompositeBackdrop,
	): GPURenderPassEncoder {
		pass.end();
		const backdrop = compositeBackdrop.resolve();
		const target = compositeContext.targetTexture;
		const request = this.activeFramePlan?.backdropRequests.get(
			entry.element.id,
		);
		this.processBackdropElement(
			compositeContext.encoder,
			target,
			backdrop,
			entry,
			elementsMap,
			alphaMultiplier,
			request,
			compositeBackdrop.coverage &&
				this.ensureBackdropCoverage(
					compositeContext.encoder,
					compositeBackdrop.coverage,
					target,
				),
		);
		compositeBackdrop.release?.(backdrop);
		// The blit rewrote part of the capture source when it is the target
		// itself — report the region so later backdrop consumers patch or
		// recapture just where it landed. A capture taken from any other
		// picture cannot serve a later read of the canvas at all.
		if (backdrop === target) {
			this.backdropEffectCoordinator.noteDraw(
				request?.bounds ?? this.getBackdropTextureBounds(entry),
			);
		} else {
			this.backdropEffectCoordinator.invalidate();
		}
		return compositeContext.restartPass();
	}

	/**
	 * The picture on screen beneath a backdrop element inside an offscreen
	 * bake: the bake's parent backdrop with what the bake holds so far
	 * composited over it, at the opacity the bake will be composited at.
	 */
	private composeBackdrop(
		encoder: GPUCommandEncoder,
		backdrop: OffscreenBackdrop,
		bake: GPUTexture,
		bounds: BoundingBox,
		uvRect: BlitUVRect,
	): GPUTexture {
		const beneath = backdrop.parent.resolve();
		const picture = this.texturePool.acquireExact(
			beneath.width,
			beneath.height,
			beneath.format,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			"Backdrop Picture",
		);
		encoder.copyTextureToTexture(
			{ texture: beneath },
			{ texture: picture },
			{ width: beneath.width, height: beneath.height },
		);
		backdrop.parent.release?.(beneath);
		this.pushViewportBinding(this.canvasViewportBinding!);
		const pass = encoder.beginRenderPass({
			label: "Backdrop Picture Pass",
			colorAttachments: [
				{ view: picture.createView(), loadOp: "load", storeOp: "store" },
			],
		});
		this.composite.blitTextureToCanvas(
			pass,
			bake,
			bounds,
			backdrop.alpha,
			uvRect,
			this.blitPipeline,
		);
		pass.end();
		this.popViewportBinding();
		// The picture holds content no capture of the canvas has.
		this.backdropEffectCoordinator.invalidate();
		return picture;
	}

	/** The coverage texture of an offscreen target, created cleared on first
	 *  use. The bake that gathered it hands it on with its result. */
	private ensureBackdropCoverage(
		encoder: GPUCommandEncoder,
		coverage: BackdropCoverage,
		target: GPUTexture,
	): GPUTexture {
		if (coverage.texture) return coverage.texture;
		const texture = this.texturePool.acquireExact(
			target.width,
			target.height,
			this.canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			"Backdrop Coverage",
		);
		encoder
			.beginRenderPass({
				label: "Backdrop Coverage Clear",
				colorAttachments: [
					{
						view: texture.createView(),
						clearValue: { r: 0, g: 0, b: 0, a: 0 },
						loadOp: "clear",
						storeOp: "store",
					},
				],
			})
			.end();
		coverage.texture = texture;
		return texture;
	}

	/**
	 * Composite a bake whose backdrop-filter elements cover what lies beneath
	 * it: punch the target by that coverage, blit the bake, and gather the
	 * coverage into the target's own when the target is offscreen too.
	 */
	private blitBakeWithCoverage(
		pass: GPURenderPassEncoder,
		bake: CoveredSurface<RenderSurface>,
		alpha: number,
		compositeContext: CompositeRenderContext,
	): GPURenderPassEncoder {
		const texture = bake.texture.texture;
		const { bounds, uvRect } = bake.placement;
		const coverage = bake.coverage?.texture;
		if (coverage) {
			this.composite.punchGlassCoverage(
				pass,
				texture,
				coverage,
				bounds,
				alpha,
				uvRect,
			);
		}
		this.composite.blitTextureToCanvas(pass, texture, bounds, alpha, uvRect);
		const targetCoverage = compositeContext.backdrop?.coverage;
		if (!coverage || !targetCoverage) return pass;
		pass.end();
		const coveragePass = compositeContext.encoder.beginRenderPass({
			label: "Bake Coverage Pass",
			colorAttachments: [
				{
					view: this.ensureBackdropCoverage(
						compositeContext.encoder,
						targetCoverage,
						compositeContext.targetTexture,
					).createView(),
					loadOp: "load",
					storeOp: "store",
				},
			],
		});
		this.composite.blitTextureToCanvas(
			coveragePass,
			coverage,
			bounds,
			alpha,
			uvRect,
			this.blitPipeline,
		);
		coveragePass.end();
		return compositeContext.restartPass();
	}

	/**
	 * Process a single backdrop filter element (e.g., FrostGlass).
	 * Obtains the element's region from the coordinator's shared fixed-R
	 * capture, applies filters, and blits the result through a mask texture
	 * that clips it to the element shape.
	 */
	private processBackdropElement(
		encoder: GPUCommandEncoder,
		target: GPUTexture,
		backdropSourceTexture: GPUTexture,
		bdElem: BackdropElementEntry,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number,
		backdropRequest?: BackdropEffectRequest,
		/** Gathers what the element covers, in the target's texel space. */
		coverage?: GPUTexture,
	): void {
		const backdropViewport = this.viewportState.current;
		if (!backdropViewport) return;

		// Skip invisible elements
		if (bdElem.element.visible === false) return;

		const { element, bounds, backdropFilters, regularFilters } = bdElem;

		// The region comes off a shared fixed-R capture (one per epoch across
		// all backdrop-filter elements); the world-snapped grid keeps the
		// filters (frost glass, pixelate) invariant to pan, and to zoom within
		// one density bucket. The planned request is passed through for the
		// coordinator's pending-union bookkeeping; a missing one (transient
		// render paths) still captures. A pointwise chain captures the target
		// at its own density instead.
		const pointwise = this.readsBackdropPointwise(bdElem);
		const rasterScale = pointwise
			? backdropViewport.zoom
			: this.getBackdropRasterScale();
		const fullBounds =
			backdropRequest?.bounds ?? this.getBackdropTextureBounds(bdElem);
		const request = backdropRequest ?? {
			bounds: fullBounds,
			blurSigma: this.getBackdropBlurSigma(bdElem),
			rasterScale,
		};
		const captured = pointwise
			? this.backdropEffectCoordinator.acquireIndividualFixedR(
					encoder,
					backdropSourceTexture,
					backdropViewport,
					this.viewportState.width,
					this.viewportState.height,
					request,
					rasterScale,
				)
			: this.backdropEffectCoordinator.acquireFixedRRegion(
					encoder,
					backdropSourceTexture,
					backdropViewport,
					this.viewportState.width,
					this.viewportState.height,
					request,
					this.activeProfiler,
				);
		// Fully off-screen region — nothing to filter or blit.
		if (!captured) return;

		const coordinateSpace: FilterCoordinateSpace = {
			worldSize: { width: fullBounds.width, height: fullBounds.height },
			sourceOffset: {
				x: captured.actualBounds.minX - fullBounds.minX,
				y: fullBounds.maxY - captured.actualBounds.maxY,
			},
			elementRect: {
				x: bounds.minX - fullBounds.minX,
				y: fullBounds.maxY - bounds.maxY,
				width: bounds.width,
				height: bounds.height,
			},
		};
		// A filter that shapes its effect by the element's outline (frost glass
		// refraction) reads the shape during the chain, so it is rendered first.
		const shape = backdropFilters.some(
			(filter) =>
				resolveRenderConfigure(
					this.filterRenderer.getHandler(filter.processor),
					filter,
				).needsMask,
		)
			? this.renderBackdropShape(
					encoder,
					captured,
					element,
					elementsMap,
					rasterScale,
				)
			: undefined;
		this.filterRenderer.applyFilters(
			captured.texture,
			backdropFilters,
			encoder,
			shape,
			rasterScale,
			undefined,
			undefined,
			undefined,
			captured.sampleBlur,
			coordinateSpace,
		);

		const opacity = alphaMultiplier * (element.opacity ?? 1.0);
		// Raster filters after the backdrop ones act on the element's picture and
		// may reach past its shape, which the shape-masked blit below would cut.
		if (
			regularFilters.some(
				(filter) =>
					classifyFilterHandler(
						this.filterRenderer.getHandler(filter.processor),
					) === "raster",
			)
		) {
			this.composeBackdropPane(
				encoder,
				target.createView(),
				captured,
				bdElem,
				elementsMap,
				opacity,
				rasterScale,
				coordinateSpace,
				shape ??
					this.renderBackdropShape(
						encoder,
						captured,
						element,
						elementsMap,
						rasterScale,
					),
				coverage,
			);
			return;
		}
		if (shape) this.offscreen.deferDestroy(shape);

		// Step 1: Render element shape to a mask texture in the target's texel
		// space, which the blit samples at its own target position.
		const maskTexture = this.texturePool.acquireExact(
			target.width,
			target.height,
			this.canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			"Backdrop Mask Texture",
		);

		const maskPass = encoder.beginRenderPass({
			label: `Mask Render Pass: ${element.id}`,
			colorAttachments: [
				{
					view: maskTexture.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		maskPass.setPipeline(this.strokePipeline);
		maskPass.setBindGroup(0, this.viewportBinding.active.bindGroup);
		maskPass.setBindGroup(1, this.transformsBindGroup!);
		maskPass.setBindGroup(2, this.dummyGradientBindGroup);
		maskPass.setBindGroup(3, this.dummyMaskBindGroup);
		this.renderState.currentTransformIndex =
			this.viewportManager.getTransformIndex(element.id);
		this.elements.renderElementToMask(
			maskPass,
			element,
			elementsMap,
			geometryFilters(element, this.filterRenderer),
		);
		maskPass.end();

		// Step 2: Blit captured backdrop × mask to canvas
		const f = this.backdropBlitPool.f32;
		f[0] = captured.actualBounds.minX;
		f[1] = captured.actualBounds.minY;
		f[2] = captured.actualBounds.maxX;
		f[3] = captured.actualBounds.maxY;
		f[4] = opacity;
		f[5] = 0;
		f[6] = 0;
		f[7] = 0;
		f[8] = 0;
		f[9] = 0;
		f[10] = 1;
		f[11] = 1;

		const bufIdx = this.backdropBlitPool.index;
		const blitUniformBuffer = this.acquireBackdropBlitBuffer();
		this.device.queue.writeBuffer(blitUniformBuffer, 0, f);

		const blitBindGroup = this.backdropBlitBGCache.getOrCreate(
			bufIdx,
			captured.texture,
			maskTexture,
			() =>
				this.device.createBindGroup({
					layout: this.blitWithMaskBindGroupLayout,
					entries: [
						{ binding: 0, resource: { buffer: blitUniformBuffer } },
						{ binding: 1, resource: this.sampler },
						{ binding: 2, resource: captured.texture.createView() },
						{ binding: 3, resource: maskTexture.createView() },
					],
				}),
		);

		const blitPass = encoder.beginRenderPass({
			label: `Backdrop Mask Blit Pass: ${element.id}`,
			colorAttachments: [
				{
					view: target.createView(),
					loadOp: "load",
					storeOp: "store",
				},
			],
		});
		// Two-draw replace composite: punch dst by (1 - mask·opacity), then
		// add the filtered backdrop (see blitBackdropPunchPipeline).
		blitPass.setBindGroup(0, this.viewportBinding.active.bindGroup);
		blitPass.setBindGroup(1, blitBindGroup);
		blitPass.setBindGroup(
			2,
			this.offscreen.createMaskChainBindGroup(
				this.resolveSubtreeMasks(element.id),
			),
		);
		blitPass.setPipeline(this.blitBackdropPunchPipeline);
		blitPass.draw(6);
		blitPass.setPipeline(this.blitBackdropWithMaskPipeline);
		blitPass.draw(6);
		blitPass.end();

		if (coverage) {
			const coveragePass = encoder.beginRenderPass({
				label: `Backdrop Coverage Pass: ${element.id}`,
				colorAttachments: [
					{ view: coverage.createView(), loadOp: "load", storeOp: "store" },
				],
			});
			coveragePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
			coveragePass.setBindGroup(1, blitBindGroup);
			coveragePass.setBindGroup(
				2,
				this.offscreen.createMaskChainBindGroup(
					this.resolveSubtreeMasks(element.id),
				),
			);
			coveragePass.setPipeline(this.blitBackdropCoveragePipeline);
			coveragePass.draw(6);
			coveragePass.end();
		}
		this.offscreen.deferDestroy(maskTexture);
	}

	/** Render the element's shape into a texture on the capture's texel grid,
	 *  so it lines up texel for texel with the captured backdrop. */
	private renderBackdropShape(
		encoder: GPUCommandEncoder,
		captured: FixedRBackdropRegion,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		rasterScale: number,
	): GPUTexture {
		const { texture: backdrop, actualBounds } = captured;
		const { width, height, format } = backdrop;
		const shape = this.texturePool.acquireExact(
			width,
			height,
			format,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			"Backdrop Shape",
		);
		this.pushViewportBinding(
			this.uniformScope.acquire(
				{
					x: (actualBounds.minX + actualBounds.maxX) / 2,
					y: (actualBounds.minY + actualBounds.maxY) / 2,
					zoom: rasterScale,
					rotation: 0,
				},
				width,
				height,
			),
		);
		const shapePass = encoder.beginRenderPass({
			label: `Backdrop Shape Pass: ${element.id}`,
			colorAttachments: [
				{
					view: shape.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		shapePass.setPipeline(this.strokePipeline);
		shapePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
		shapePass.setBindGroup(1, this.transformsBindGroup!);
		shapePass.setBindGroup(2, this.dummyGradientBindGroup);
		shapePass.setBindGroup(3, this.dummyMaskBindGroup);
		this.elements.renderElementToMask(
			shapePass,
			element,
			elementsMap,
			geometryFilters(element, this.filterRenderer),
		);
		shapePass.end();
		this.popViewportBinding();
		return shape;
	}

	/**
	 * Composite a backdrop element whose chain continues with raster filters
	 * (drop shadow, blur). Those filters take the element's picture as input:
	 * the filtered backdrop cut to the element's shape. The result replaces the
	 * target within the shape and lays over it where the filters spread past
	 * the shape.
	 */
	private composeBackdropPane(
		encoder: GPUCommandEncoder,
		textureView: GPUTextureView,
		captured: FixedRBackdropRegion,
		bdElem: BackdropElementEntry,
		elementsMap: Map<string, AnyArtObject>,
		opacity: number,
		rasterScale: number,
		coordinateSpace: FilterCoordinateSpace,
		/** The element's shape in the capture's texel grid; released here. */
		shape: GPUTexture,
		/** Gathers what the pane covers, in the target's texel space. */
		targetCoverage?: GPUTexture,
	): void {
		const { element, regularFilters } = bdElem;
		const { texture: backdrop, actualBounds } = captured;
		const { width, height, format } = backdrop;
		const usage =
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST;
		const pane = this.texturePool.acquireExact(
			width,
			height,
			format,
			1,
			usage,
			"Backdrop Pane",
		);

		// The shape and the pane share the capture's texel grid, so the pane
		// bake samples both at the same uv.
		this.pushViewportBinding(
			this.uniformScope.acquire(
				{
					x: (actualBounds.minX + actualBounds.maxX) / 2,
					y: (actualBounds.minY + actualBounds.maxY) / 2,
					zoom: rasterScale,
					rotation: 0,
				},
				width,
				height,
			),
		);

		const f = this.backdropBlitPool.f32;
		f.fill(0);
		f[0] = actualBounds.minX;
		f[1] = actualBounds.minY;
		f[2] = actualBounds.maxX;
		f[3] = actualBounds.maxY;
		f[4] = 1;
		f[10] = 1;
		f[11] = 1;
		const bufIdx = this.backdropBlitPool.index;
		const uniformBuffer = this.acquireBackdropBlitBuffer();
		this.device.queue.writeBuffer(uniformBuffer, 0, f);
		const paneBindGroup = this.backdropBlitBGCache.getOrCreate(
			bufIdx,
			backdrop,
			shape,
			() =>
				this.device.createBindGroup({
					layout: this.blitWithMaskBindGroupLayout,
					entries: [
						{ binding: 0, resource: { buffer: uniformBuffer } },
						{ binding: 1, resource: this.sampler },
						{ binding: 2, resource: backdrop.createView() },
						{ binding: 3, resource: shape.createView() },
					],
				}),
		);
		const panePass = encoder.beginRenderPass({
			label: `Backdrop Pane Pass: ${element.id}`,
			colorAttachments: [
				{
					view: pane.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		panePass.setPipeline(this.blitWithMaskPipeline);
		panePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
		panePass.setBindGroup(1, paneBindGroup);
		panePass.setBindGroup(2, this.dummyMaskBindGroup);
		panePass.draw(6);
		panePass.end();
		this.popViewportBinding();

		this.filterRenderer.applyFilters(
			pane,
			regularFilters,
			encoder,
			undefined,
			rasterScale,
			undefined,
			undefined,
			undefined,
			undefined,
			coordinateSpace,
		);

		// The element's masks clip the filtered picture, spread included. The
		// shape goes through the same masks so the punch below stays in step
		// with the color it replaces.
		const placement = {
			kind: "world-aabb" as const,
			bounds: actualBounds,
			uvRect: FULL_BLIT_UV_RECT,
		};
		const masks = this.resolveSubtreeMasks(element.id);
		const maskedPane = this.offscreen.applyWorldMasksToTexture(
			encoder,
			createRenderSurface(
				createFrameTextureRef(pane, () => {}),
				placement,
				{
					role: "color",
					alphaMode: "premultiplied",
					opacityState: "intrinsic",
				},
			),
			masks,
			rasterScale,
		);
		const maskedShape = this.offscreen.applyWorldMasksToTexture(
			encoder,
			createRenderSurface(
				createFrameTextureRef(shape, () => {}),
				placement,
				{
					role: "coverage",
					alphaMode: "scalar",
					opacityState: "intrinsic",
				},
			),
			masks,
			rasterScale,
		);
		const color = maskedPane ?? { texture: { texture: pane }, placement };
		const coverage = maskedShape?.texture.texture ?? shape;

		const blitPass = encoder.beginRenderPass({
			label: `Backdrop Pane Blit Pass: ${element.id}`,
			colorAttachments: [
				{ view: textureView, loadOp: "load", storeOp: "store" },
			],
		});
		this.composite.punchGlassCoverage(
			blitPass,
			color.texture.texture,
			coverage,
			color.placement.bounds,
			opacity,
			color.placement.uvRect,
		);
		this.composite.blitTextureToCanvas(
			blitPass,
			color.texture.texture,
			color.placement.bounds,
			opacity,
			color.placement.uvRect,
			this.blitPipeline,
		);
		blitPass.end();
		if (targetCoverage) {
			const coveragePass = encoder.beginRenderPass({
				label: `Backdrop Pane Coverage Pass: ${element.id}`,
				colorAttachments: [
					{
						view: targetCoverage.createView(),
						loadOp: "load",
						storeOp: "store",
					},
				],
			});
			this.composite.blitTextureToCanvas(
				coveragePass,
				coverage,
				color.placement.bounds,
				opacity,
				color.placement.uvRect,
				this.blitPipeline,
			);
			coveragePass.end();
		}

		if (maskedPane) releaseRenderSurface(maskedPane);
		if (maskedShape) releaseRenderSurface(maskedShape);
		this.offscreen.deferDestroy(pane);
		this.offscreen.deferDestroy(shape);
	}

	/**
	 * Re-render a single element at full opacity (composed with all its
	 * ancestors' opacity) on top of the dimmed capture. Shared by the
	 * scene3d isolated-element pass and single-element editing scopes.
	 * The transforms buffer holds composed world transforms per element,
	 * so no parent transform is needed.
	 */
	private renderIsolatedElementPass(
		dimPass: GPURenderPassEncoder,
		element: AnyArtObject,
		filteredTextures: Map<string, FilteredTextureInfo>,
		elementsMap: Map<string, AnyArtObject>,
		mainCompositeContext: CompositeRenderContext | undefined,
		localBoundsCache: LocalBoundsCache | undefined,
	): GPURenderPassEncoder {
		let isolatedAlpha = 1.0;
		const parentGroupMap = this.elementHierarchy.parentMap;
		let parentId = parentGroupMap.get(element.id);
		while (parentId) {
			const ancestor = elementsMap.get(parentId);
			if (ancestor) isolatedAlpha *= ancestor.opacity ?? 1.0;
			parentId = parentGroupMap.get(parentId);
		}
		return this.renderElements(
			dimPass,
			[element],
			filteredTextures,
			elementsMap,
			isolatedAlpha,
			null,
			undefined,
			"main",
			mainCompositeContext,
			localBoundsCache,
		);
	}

	/** Whether the element is a guide, or sits in a container that is one. */
	private isInsideGuide(
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): boolean {
		const parents = this.elementHierarchy.parentMap;
		return (
			findGuideOwner(
				element,
				(id) => elementsMap.get(id),
				(id) => parents.get(id),
			) !== undefined
		);
	}

	private renderElements(
		passEncoder: GPURenderPassEncoder,
		elements: AnyArtObject[],
		filteredTextures: Map<string, FilteredTextureInfo>,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number = 1.0,
		parentMatrix: ElementTransform | null = null,
		skipElementIds?: ReadonlySet<string>,
		pipelineType: PipelineType = "main",
		compositeContext?: CompositeRenderContext,
		localBoundsCache?: LocalBoundsCache,
		parentPreFilters?: Filter[],
		knockoutMode: boolean = false,
	): GPURenderPassEncoder {
		if (!this.viewportState.current) return passEncoder;

		let activePass = passEncoder;
		const ribbons = compositeContext ? this.brushRenderer.ribbons : null;

		for (const element of withClipPathStrokes(
			elements,
			elementsMap,
			this.clipPathStrokeCache,
			skipElementIds,
		)) {
			// Skip invisible elements (visible === false; undefined/true means visible)
			if (element.visible === false) {
				continue;
			}
			// Text axis paths are guides — never paint their fill/stroke.
			// (They still work as clip sources via renderClipShapeToMask.)
			if (
				element.type === "path" &&
				this.renderState.textAxisPathIds?.has(element.id)
			) {
				continue;
			}
			// The UI overlay draws guides; they are never document content.
			if (element.isGuide) {
				continue;
			}
			if (skipElementIds?.has(element.id)) {
				continue;
			}

			const backdropEntry = this.activeFramePlan?.backdropEntries.get(
				element.id,
			);
			// Without a known backdrop the element draws flat below.
			if (backdropEntry && compositeContext?.backdrop) {
				ribbons?.flush();
				activePass = this.drawBackdropElement(
					activePass,
					backdropEntry,
					elementsMap,
					alphaMultiplier,
					compositeContext,
					compositeContext.backdrop,
				);
				continue;
			}

			// Prefer SpatialIndex's accurate WorldBBox over per-element recomputation.
			// This is critical for text elements where calculateElementBounds uses
			// a rough fontSize-based estimate that diverges from actual rendered width.
			// When inside a Group, compose parent transform into bounds for culling.
			let elementBounds =
				this.renderState.boundsCache?.get(element.id) ??
				calculateElementBounds(element, elementsMap, localBoundsCache);

			const strokeOwner =
				this.clipPathStrokeCache.getClipGroupOfStroke(element);
			elementBounds = this.deformedWorldBounds(
				element,
				elementBounds,
				elementsMap,
				strokeOwner ? placeElement(parentMatrix, strokeOwner) : parentMatrix,
				parentPreFilters,
			);
			// An extrude appearance projects a 3D solid that extends past the flat
			// footprint (depth/rotation/perspective); cull against the solid's
			// world AABB too, or it pops out when the flat bounds leave the
			// viewport (pronounced for world-space group extrudes).
			const cullBounds = this.expandBoundsForRenderedOutput(
				element,
				elementBounds,
				filteredTextures.get(element.id),
				elementsMap,
			);
			// A null viewportBounds marks an offscreen / cull-disabled pass (group
			// bake, def rasterize, transform-preserving render). Those render into
			// a texture sized to their own coverage and rely on NDC clipping, so we
			// must NOT cull here against the main-canvas viewport: that drops
			// content off the current view but inside the offscreen target — e.g. a
			// group extrude's children outside the viewport vanished from its bake,
			// which read as a zoom-dependent partial clip of the solid.
			const drawRegion = this.viewportState.drawRegion;
			const viewportBounds = drawRegion ?? this.viewportState.bounds;
			const intersectsViewport =
				viewportBounds == null ||
				(!(
					cullBounds.maxX < viewportBounds.minX ||
					cullBounds.minX > viewportBounds.maxX ||
					cullBounds.maxY < viewportBounds.minY ||
					cullBounds.minY > viewportBounds.maxY
				) &&
					(drawRegion?.parts?.some((part) =>
						boundsIntersect(cullBounds, part),
					) ??
						true));
			if (!intersectsViewport) {
				continue;
			}

			// Set current transform index and mask bind group for this element.
			this.renderState.currentTransformIndex =
				this.viewportManager.getTransformIndex(element.id);
			this.renderState.currentMaskBindGroup =
				this.inlineMaskEntries.get(element.id)?.bindGroup ??
				this.dummyMaskBindGroup;

			const elementOpacity = element.opacity ?? 1.0;
			const effectiveAlpha = alphaMultiplier * elementOpacity;

			// Backdrop-composite geometry filter (glass extrude): composite its
			// appearance here, at the element's z-order, over the backdrop
			// composited so far — instead of on top after the whole document. It
			// replaces the flat look, so this is the element's entire appearance.
			// Interrupt the pass (the driver opens its own), like the
			// filtered-texture blend path.
			const groupCompositionPlan = isGroup(element)
				? this.activeGroupCompositionPlans.get(element.id)
				: undefined;
			const backdropDriver =
				groupCompositionPlan?.kind === "isolated"
					? undefined
					: this.backdropDrivers.find((d) => d.hasInlineComposite(element));
			const composesOverPicture =
				backdropDriver?.composesOverResolvedBackdrop === true;
			// Without a known backdrop there is nothing to refract. The mask atlas
			// has no composite context: it bakes mask content before the document
			// under the mask is drawn. An offscreen bake that is no backdrop host
			// has no picture of what lies beneath it either. Blit the lit surface
			// instead of skipping the element — its appearance replaces the flat
			// look, so skipping draws nothing at all and a mask comes out empty.
			if (
				backdropDriver &&
				(!compositeContext ||
					(composesOverPicture && !compositeContext.backdrop))
			) {
				this.blitBackdropFreeLayers(
					activePass,
					backdropDriver.backdropFreeLayers?.(element) ?? [],
					effectiveAlpha,
				);
				continue;
			}
			if (backdropDriver && compositeContext) {
				ribbons?.flush();
				activePass.end();
				// A glass solid composes against the live backdrop, so it can never
				// be pre-baked like the other filtered outputs — its mask has to go
				// in here, while the pass is still closed. Asking for a separate
				// texture is what leaves something to apply it to: composed straight
				// onto the target, the pixels are already final.
				const inlineMasks = this.resolveSubtreeMasks(element.id);
				// An offscreen target is not in canvas texel space, so the solid
				// composes over the picture beneath the bake instead, and the blit
				// below lays the result into the offscreen texture.
				const pictureBackdrop =
					composesOverPicture && compositeContext.backdrop?.coverage
						? compositeContext.backdrop
						: undefined;
				const picture = pictureBackdrop?.resolve();
				let filteredComposite = backdropDriver.composeInline(
					element,
					compositeContext.encoder,
					picture ?? compositeContext.targetTexture,
					this.viewportState.current,
					this.viewportState.width,
					this.viewportState.height,
					this.activeProfiler,
					inlineMasks.length > 0 || picture != null,
				);
				if (picture) {
					pictureBackdrop?.release?.(picture);
					// The captures came off the picture, which no later read of the
					// canvas may reuse.
					this.backdropEffectCoordinator.invalidate();
				}
				let ownsMaskedColor = false;
				let ownsMaskedCoverage = false;
				if (filteredComposite && inlineMasks.length > 0) {
					// The composite is a canvas-sized screen-space texture spanning the
					// whole viewport, so its scale is the zoom and the part worth
					// masking is only where the solid actually paints. Re-baking the
					// full span instead costs viewportWorldWidth x scale, which grows
					// without bound as the viewport zooms out.
					let minX = Number.POSITIVE_INFINITY;
					let minY = Number.POSITIVE_INFINITY;
					let maxX = Number.NEGATIVE_INFINITY;
					let maxY = Number.NEGATIVE_INFINITY;
					backdropDriver.unionSolidBounds(element, (b) => {
						minX = Math.min(minX, b.minX);
						minY = Math.min(minY, b.minY);
						maxX = Math.max(maxX, b.maxX);
						maxY = Math.max(maxY, b.maxY);
					});
					const solidBounds =
						minX <= maxX && minY <= maxY
							? {
									minX,
									minY,
									maxX,
									maxY,
									width: maxX - minX,
									height: maxY - minY,
								}
							: undefined;
					const previousCoverage = filteredComposite.coverage;
					const masked = this.offscreen.applyWorldMasksToTexture(
						compositeContext.encoder,
						filteredComposite,
						inlineMasks,
						this.viewportState.current?.zoom ?? 1,
						solidBounds,
					);
					// The coverage side-channel takes the same ordered stack in one
					// call so it matches the color surface's crop.
					const maskedCoverage =
						masked && previousCoverage
							? this.offscreen.applyWorldMasksToTexture(
									compositeContext.encoder,
									createRenderSurface(
										previousCoverage,
										filteredComposite.placement,
										{
											role: "coverage",
											alphaMode: "scalar",
											opacityState: "intrinsic",
										},
									),
									inlineMasks,
									this.viewportState.current?.zoom ?? 1,
									solidBounds,
								)
							: null;
					if (masked) {
						filteredComposite = {
							...masked,
							opacity: filteredComposite.opacity,
							coverage: maskedCoverage?.texture,
						};
						ownsMaskedColor = true;
						ownsMaskedCoverage = maskedCoverage != null;
					}
				}
				activePass = compositeContext.restartPass();
				if (filteredComposite) {
					// Glass intermediate content replaces the backdrop within its
					// coverage, which an offscreen target also gathers for its own
					// composite to punch what lies beneath the bake.
					activePass = this.blitBakeWithCoverage(
						activePass,
						filteredComposite,
						effectiveAlpha * (filteredComposite.opacity ?? 1),
						compositeContext,
					);
					if (ownsMaskedColor) releaseRenderSurface(filteredComposite);
					if (
						ownsMaskedCoverage &&
						filteredComposite.coverage?.kind === "frame-owned"
					) {
						filteredComposite.coverage.release();
					}
				}
				continue;
			}

			// Report this main-pass draw to the backdrop coordinator: a captured
			// backdrop batch whose region the element touches must be recaptured
			// before the next backdrop effect samples it. (composeInline elements
			// report their own compose from inside the driver.)
			if (compositeContext) {
				this.backdropEffectCoordinator.noteDraw(cullBounds);
			}

			let filteredData = filteredTextures.get(element.id);
			const isBackdropHost =
				this.activeFramePlan?.backdropHostIds.has(element.id) ?? false;
			// Masks are applied up front only to what the frame's own table
			// holds. A backdrop host waits for its backdrop, and an element drawn
			// into a bake has no entry in that bake's table, so both take their
			// masks here.
			const takesMasksAtDraw =
				compositeContext !== undefined &&
				(isBackdropHost ||
					(!filteredData && !this.masksOwnBakeAtDraw(element))) &&
				this.activeMaskApplicationPlans.get(element.id)?.kind ===
					"subtree-composite";
			// The frame bakes only top-level plans up front. A group child's plan
			// is baked here on its first draw, so its appearance sub-filters and
			// blend modes composite the same way inside any container.
			const pendingPlan = filteredData
				? undefined
				: this.activeFramePlan?.filterPlans.get(element.id);
			const hostBackdrop: OffscreenBackdrop | undefined =
				compositeContext?.backdrop && isBackdropHost
					? { parent: compositeContext.backdrop, alpha: effectiveAlpha }
					: undefined;
			if (pendingPlan && compositeContext && this.activeFramePlan) {
				ribbons?.flush();
				activePass.end();
				this.executeFilterPlans(
					compositeContext.encoder,
					filteredTextures,
					this.activeFramePlan,
					[pendingPlan],
					hostBackdrop,
				);
				activePass = compositeContext.restartPass();
				filteredData = filteredTextures.get(element.id);
			}
			if (takesMasksAtDraw) {
				ribbons?.flush();
				activePass.end();
				this.applyPostMasks(
					compositeContext.encoder,
					filteredTextures,
					elementsMap,
					{
						elementId: element.id,
						backdrop: hostBackdrop,
					},
				);
				activePass = compositeContext.restartPass();
				filteredData = filteredTextures.get(element.id);
			}
			// An underlay goes down first. The element then takes the route it
			// would take unfiltered, so its children composite against the
			// document and the underlay.
			if (filteredData?.underlay) {
				ribbons?.flush();
				this.composite.blitTextureToCanvas(
					activePass,
					filteredData.output.texture.texture,
					filteredData.output.placement.bounds,
					effectiveAlpha,
					filteredData.output.placement.uvRect,
					this.blitPipeline,
				);
				activePass.setPipeline(this.strokePipeline);
				activePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
				activePass.setBindGroup(1, this.transformsBindGroup!);
				activePass.setBindGroup(2, this.dummyGradientBindGroup);
				activePass.setBindGroup(3, this.renderState.currentMaskBindGroup);
				filteredData = undefined;
			}
			const blendMode = element.blendMode ?? "normal";
			const ownCompositionMode = ownCompositionModeOf(element);
			const compositionMode: CompositionMode =
				ownCompositionMode !== "normal"
					? ownCompositionMode
					: knockoutMode
						? "knockout"
						: "normal";
			const needsComposite =
				compositeContext !== undefined &&
				this.compositeState.captureTexture != null &&
				(blendMode !== "normal" || compositionMode !== "normal");
			// Filtered textures are already rasterized snapshots; render/blit directly.
			if (filteredData) {
				// Preserve draw order by flushing pending batches before textured blits.
				ribbons?.flush();

				if (filteredData.overrideLayers) {
					// Self-sized extrude solids: blit each appearance layer at its
					// own bounds/quad in order. Element blend/composition mode is
					// ignored here, exactly as the pre-refactor inline extrude blit.
					for (const layer of filteredData.overrideLayers) {
						const layerAlpha = effectiveAlpha * (layer.opacity ?? 1);
						if (layer.placement.kind === "world-quad") {
							this.composite.blitQuadToCanvas(
								activePass,
								layer.texture.texture,
								layer.placement.quad,
								layerAlpha,
								layer.placement.uvRect,
							);
						} else {
							this.composite.blitTextureToCanvas(
								activePass,
								layer.texture.texture,
								layer.placement.bounds,
								layerAlpha,
								layer.placement.uvRect,
								this.blitPipeline,
							);
						}
						activePass.setPipeline(this.strokePipeline);
						activePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
						activePass.setBindGroup(1, this.transformsBindGroup!);
						activePass.setBindGroup(2, this.dummyGradientBindGroup);
						activePass.setBindGroup(3, this.renderState.currentMaskBindGroup);
					}
				} else if (needsComposite) {
					const compositeCtx = compositeContext!;
					const captureTexture = this.compositeState.captureTexture!;
					activePass.end();
					this.captureBlendBackdrop(
						compositeCtx,
						filteredData.output.placement.bounds,
					);
					activePass = compositeCtx.restartPass();
					const source = createCompositeSourceSurface(
						filteredData.output.texture.texture,
						{
							kind: "world-aabb",
							bounds: filteredData.output.placement.bounds,
							uvRect: filteredData.output.placement.uvRect,
						},
					);
					this.composite.compositeSurfaceToCanvas({
						passEncoder: activePass,
						source,
						backdrop: createBlendBackdrop(
							captureTexture,
							compositeCtx.baseTexture,
							source.placement,
						),
						blendMode,
						placementOpacity: createPlacementOpacity(effectiveAlpha),
						compositionMode,
					});
					activePass.setPipeline(this.strokePipeline);
					activePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
					activePass.setBindGroup(1, this.transformsBindGroup!);
					activePass.setBindGroup(2, this.dummyGradientBindGroup);
					activePass.setBindGroup(3, this.renderState.currentMaskBindGroup);
				} else {
					if (filteredData.postMasks) {
						this.offscreen.drawSurfaceWithMaskChain(
							activePass,
							filteredData.output.texture.texture,
							filteredData.output.placement.bounds,
							filteredData.output.placement.uvRect,
							effectiveAlpha,
							filteredData.postMasks,
							this.viewportBinding.active.bindGroup,
						);
					} else if (filteredData.coverage && compositeContext) {
						activePass = this.blitBakeWithCoverage(
							activePass,
							{ ...filteredData.output, coverage: filteredData.coverage },
							effectiveAlpha,
							compositeContext,
						);
					} else {
						this.composite.blitTextureToCanvas(
							activePass,
							filteredData.output.texture.texture,
							filteredData.output.placement.bounds,
							effectiveAlpha,
							filteredData.output.placement.uvRect,
							this.blitPipeline,
						);
					}
					activePass.setPipeline(this.strokePipeline);
					activePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
					activePass.setBindGroup(1, this.transformsBindGroup!);
					activePass.setBindGroup(2, this.dummyGradientBindGroup);
					activePass.setBindGroup(3, this.renderState.currentMaskBindGroup);
				}
				// Don't render children - they're already in the filtered texture
			} else if (needsComposite) {
				ribbons?.flush();
				const compositeCtx = compositeContext!;
				const captureTexture = this.compositeState.captureTexture!;

				// A knocked-out vector element composites each drawable appearance
				// individually at full shape coverage (with its own post sub-filters
				// such as blur applied before knockout), so appearances knock out
				// both earlier siblings and earlier appearances on the same element —
				// including 0%-opacity fills/strokes used as cutouts.
				if (
					(isPath(element) || isCompoundPath(element)) &&
					compositionMode === "knockout"
				) {
					const knockoutPass = this.compositeKnockoutAppearances(
						activePass,
						element,
						cullBounds,
						elementsMap,
						parentPreFilters,
						effectiveAlpha,
						blendMode,
						compositeCtx,
						captureTexture,
					);
					if (knockoutPass) {
						activePass = knockoutPass;
					}
					continue;
				}

				// End the active pass before offscreen rendering on the same encoder
				activePass.end();

				let sourceSurface: RenderSurface | null;
				if (isGroup(element) && element.clipPathId != null) {
					const childElements = element.childIds
						.filter((id) => id !== element.clipPathId)
						.map((id) => elementsMap.get(id))
						.filter((el): el is AnyArtObject => el !== undefined);
					const childrenMatrix = placeElement(parentMatrix, element);
					const outerMasksForBlend = this.resolveSubtreeMasks(element.id);
					const clipResult = this.offscreen.renderClipGroupToTexture(
						this.activeEncoder!,
						element,
						childElements,
						filteredTextures,
						elementsMap,
						childrenMatrix,
						parentMatrix ?? null,
						skipElementIds,
						localBoundsCache,
						outerMasksForBlend,
						element.isolated ? undefined : compositeCtx,
						compositeCtx.backdrop && {
							parent: compositeCtx.backdrop,
							alpha: effectiveAlpha,
						},
					);
					sourceSurface = clipResult;
				} else if (isGroup(element)) {
					const result = this.bakeGroupToSurface(
						element,
						cullBounds,
						elementsMap,
						localBoundsCache,
						effectiveAlpha,
						compositeCtx,
					);
					if (result?.coverage?.kind === "frame-owned") {
						result.coverage.release();
					}
					sourceSurface = this.applySubtreeMasksToSurface(element.id, result);
				} else {
					// Size the offscreen texture to the extrude solid (cullBounds),
					// not the flat footprint — otherwise the 3D solid's overhang is
					// clipped at the texture edge (a group extrude with a non-normal
					// blend loses the parts of the solid past the flat group box).
					const result = this.offscreen.renderElementToTexture(
						this.activeEncoder!,
						element,
						cullBounds,
						elementsMap,
					);
					sourceSurface = this.applySubtreeMasksToSurface(element.id, result);
				}
				if (!sourceSurface) {
					activePass = compositeCtx.restartPass();
					continue;
				}

				activePass = this.compositeSurfaceToTarget(
					sourceSurface,
					compositeCtx,
					captureTexture,
					blendMode,
					effectiveAlpha,
					compositionMode,
				);
				this.restoreStrokePipelineBindings(activePass);
			} else if (isPath(element)) {
				// A group's pre-filters propagate to every child, so fold them in
				// before anything inspects or resolves this path.
				const effectivePath = withInheritedPreFilters(
					element,
					parentPreFilters,
				);

				// Routing only needs the appearance set; resolving the geometry
				// is deferred to the branch that actually draws.
				const drawableApps = collectDrawableAppearances(
					effectivePath,
					this.filterRenderer,
				);

				// Check if all strokes are batch-eligible.
				const enabledStrokes = drawableApps.filter(
					(f) => f.processor === "stroke",
				) as StrokeAppearance[];
				const batchableStrokes = enabledStrokes.filter((s) => {
					if (!s.paramData.params.brushSettings) return false;
					if (!s.paramData.params.strokeColor) return false;
					// Only ribbon strokes batch: dab strokes draw immediately,
					// wet strokes keep their isolated path, and geometric
					// strokes render through ElementRenderer.
					return s.paramData.params.brushSettings.engine === "ribbon";
				});
				const canBatch =
					ribbons &&
					batchableStrokes.length === enabledStrokes.length &&
					enabledStrokes.length > 0;

				if (canBatch) {
					const passes = this.elements.appearancePassesOf(effectivePath);

					// Render appearances in filters array order
					for (const {
						appearance: app,
						path: drawn,
						cacheKey,
						paintKey,
						pattern,
					} of passes) {
						const appAlpha = effectiveAlpha * app.opacity;
						const segments = drawn.segments;
						if (app.processor === "fill") {
							// Flush pending stroke batch before rendering fill
							ribbons.flush();

							const fill = (app as FillAppearance).paramData.params.fill;
							if (fill) {
								this.elements.renderPathFill(
									activePass,
									segments,
									fill,
									appAlpha,
									cacheKey,
									paintKey,
									pattern,
								);
							}
						} else {
							const strokeApp = app as StrokeAppearance;
							const strokeColor = strokeApp.paramData.params.strokeColor;
							if (!strokeColor) continue;
							const settings =
								strokeApp.paramData.params.brushSettings ??
								createDefaultBrushSettings();
							const tip = settings.tip?.kind === "image" ? settings.tip : null;

							const textureUid = resolveBrushTextureUid(
								settings,
								this.brushRenderer.textures,
							);
							if (
								textureUid &&
								!this.elements.ensureBrushTexture(
									textureUid,
									this.assetState.currentResources,
								)
							) {
								continue;
							}

							// Ensure scatter / start / end textures are loaded.
							// Def resolution is restricted to the primary source:
							// def textures use the canvas format, which is not
							// copy-compatible with the rgba8unorm scatter texture
							// array, so def sources in these slots fall back to
							// the built-in texture.
							const resources = this.assetState.currentResources;
							if (tip) {
								// The first source is the tip; the rest are variants.
								for (const uid of resolveScatterSourceUids(
									tip.sources.slice(1),
								)) {
									this.elements.ensureBrushTexture(uid, resources);
								}
								const startUid = resolveOptionalSourceUid(tip.startSource);
								if (startUid) {
									this.elements.ensureBrushTexture(startUid, resources);
								}
								const endUid = resolveOptionalSourceUid(tip.endSource);
								if (endUid) {
									this.elements.ensureBrushTexture(endUid, resources);
								}
							}

							ribbons.enqueue(
								activePass,
								{
									path: element,
									segments,
									strokeColor,
									settings,
									alphaMultiplier: appAlpha,
									transformIndex: this.renderState.currentTransformIndex,
								},
								this.brushDrawBindings(),
							);
						}
					}
				} else {
					// Non-batch path (non-batchable strokes or no strokes).
					ribbons?.flush();
					const passes = this.elements.appearancePassesOf(effectivePath);
					if (passes.length > 0) {
						this.elements.renderAppearancePasses(
							activePass,
							effectivePath,
							passes,
							effectiveAlpha,
							pipelineType,
						);
					}
				}
			} else if (isGroup(element)) {
				ribbons?.flush();
				// An appearance that replaces the element's render (e.g. extrude3d)
				// composites the group itself via the filter system — opaque from
				// its filtered texture, glass via the refraction interrupt — so skip
				// the group's flat child rendering.
				if (isElementRenderReplaced(element, this.filterRenderer)) continue;

				const childElements = element.childIds
					.filter((id) => id !== element.clipPathId)
					.map((id) => elementsMap.get(id))
					.filter((el): el is AnyArtObject => el !== undefined);
				if (
					groupCompositionPlan?.kind === "isolated" &&
					groupCompositionPlan.reasons.every(
						(reason) =>
							reason === "opacity" ||
							reason === "isolation" ||
							reason === "knockout" ||
							(reason === "mask" && isKnockoutGroup(element)),
					) &&
					compositeContext
				) {
					activePass.end();
					// Opacity alone does not isolate the group: its children
					// blend against what the target holds beneath them.
					const baked = this.bakeGroupToSurface(
						element,
						cullBounds,
						elementsMap,
						localBoundsCache,
						effectiveAlpha,
						compositeContext,
					);
					const masked = this.applySubtreeMasksToSurface(element.id, baked);
					const finalSurface = masked
						? { ...masked, coverage: baked?.coverage }
						: baked;
					activePass = compositeContext.restartPass();
					if (finalSurface) {
						activePass = this.blitBakeWithCoverage(
							activePass,
							finalSurface,
							effectiveAlpha,
							compositeContext,
						);
						releaseRenderSurface(finalSurface);
						if (finalSurface.coverage?.kind === "frame-owned") {
							finalSurface.coverage.release();
						}
					}
					continue;
				}
				const childAlpha = effectiveAlpha;
				const childrenMatrix = placeElement(parentMatrix, element);

				// Extract group-level pre-filters to propagate to children.
				// Nested groups apply child→parent order (innermost first).
				const effectivePreFilters = groupPassThroughPreFilters(
					element,
					parentPreFilters,
					this.filterRenderer,
				);
				const passThroughChildren = filterGroupPassThroughChildren(
					element,
					childElements,
					elementsMap,
				);

				const canRenderClipped =
					groupCompositionPlan?.kind === "isolated" &&
					groupCompositionPlan.reasons.includes("clip") &&
					compositeContext !== undefined &&
					element.clipPathId != null;
				if (canRenderClipped) {
					// A clip alone does not isolate the group: an inline clip group
					// draws its child straight onto the target (the fragment shader
					// samples the mask), so the child's own blend mode sees the
					// document underneath just as it would outside the clip. Any
					// other clip group takes the offscreen flow, which composites
					// it as one layer and masks that once.
					if (this.drawsClipGroupInline(element.id)) {
						activePass = this.renderGroupAppearances(
							activePass,
							element,
							"before",
							childAlpha,
							pipelineType,
							elementsMap,
							compositeContext,
							parentPreFilters,
						);
						activePass = this.renderElements(
							activePass,
							passThroughChildren,
							filteredTextures,
							elementsMap,
							childAlpha,
							childrenMatrix,
							skipElementIds,
							pipelineType,
							compositeContext,
							localBoundsCache,
							effectivePreFilters,
						);
						activePass = this.renderGroupAppearances(
							activePass,
							element,
							"after",
							childAlpha,
							pipelineType,
							elementsMap,
							compositeContext,
							parentPreFilters,
						);
					} else {
						const outerMasks = this.resolveSubtreeMasks(element.id);
						try {
							activePass = this.offscreen.renderClipGroup(
								this.activeEncoder!,
								activePass,
								element,
								childElements,
								filteredTextures,
								elementsMap,
								childAlpha,
								childrenMatrix,
								parentMatrix ?? null,
								skipElementIds,
								compositeContext,
								localBoundsCache,
								outerMasks,
							);
						} finally {
						}
					}
					continue;
				}
				activePass = this.renderGroupAppearances(
					activePass,
					element,
					"before",
					childAlpha,
					pipelineType,
					elementsMap,
					compositeContext,
					parentPreFilters,
				);
				activePass = this.renderElements(
					activePass,
					passThroughChildren,
					filteredTextures,
					elementsMap,
					childAlpha,
					childrenMatrix,
					skipElementIds,
					pipelineType,
					compositeContext,
					localBoundsCache,
					effectivePreFilters,
					isKnockoutGroup(element) || knockoutMode,
				);
				activePass = this.renderGroupAppearances(
					activePass,
					element,
					"after",
					childAlpha,
					pipelineType,
					elementsMap,
					compositeContext,
					parentPreFilters,
				);
			} else {
				// Non-path, non-group elements: image, compound-path, text
				ribbons?.flush();
				const effectiveElement = withInheritedPreFilters(
					element,
					parentPreFilters,
				);
				this.elements.dispatchElementDirect(
					activePass,
					effectiveElement,
					elementsMap,
					effectiveAlpha,
					pipelineType,
				);
			}
		}

		// Flush any remaining batched strokes at loop end.
		ribbons?.flush();

		return activePass;
	}

	/**
	 * `flat` unioned with where the element's geometry filters move its outline
	 * (copies a transform places, an offset's growth), carried into world
	 * space through `parentMatrix`. Culling and the partial-redraw bounds
	 * need the deformed reach, or a shape whose flat outline leaves the view
	 * drops its copies.
	 */
	private deformedWorldBounds(
		element: AnyArtObject,
		flat: WorldBBox,
		elementsMap: Map<string, AnyArtObject>,
		parentMatrix?: ElementTransform | null,
		parentPreFilters?: Filter[],
	): WorldBBox {
		const hasInherited = (parentPreFilters?.length ?? 0) > 0;
		const deforms =
			hasInherited ||
			subtreeHasPreFilter(
				element,
				elementsMap,
				this.filterRenderer,
				this.preFilterAnswers,
			);
		const target = hasInherited
			? withInheritedPreFilters(element, parentPreFilters)
			: element;
		// Under a transformed container the box is rebuilt from the local
		// bounds: a parent transform applied on top of `flat`, an axis-aligned
		// box, would enclose more than the element.
		if (parentMatrix && !isIdentityTransform(parentMatrix)) {
			return planBoundsOf(
				target,
				elementsMap,
				deforms ? this.filterRenderer : null,
				this.elementHierarchy.localBounds,
				parentMatrix,
				hasInherited ? undefined : this.preFilterAnswers,
			);
		}
		if (!deforms) return flat;
		const deformed = calculatePreFilteredElementBounds(
			target,
			elementsMap,
			this.filterRenderer,
		);
		const minX = Math.min(flat.minX, deformed.minX);
		const minY = Math.min(flat.minY, deformed.minY);
		const maxX = Math.max(flat.maxX, deformed.maxX);
		const maxY = Math.max(flat.maxY, deformed.maxY);
		return brandWorldBBox({
			minX,
			minY,
			maxX,
			maxY,
			width: maxX - minX,
			height: maxY - minY,
		});
	}

	private applySubtreeMasksToSurface(
		elementId: string,
		surface: RasterizedRenderSurface | null,
	): RenderSurface | null {
		if (!surface) return null;
		const masks = this.resolveSubtreeMasks(elementId);
		if (masks.length === 0) return surface;
		const masked = this.offscreen.applyWorldMasksToTexture(
			this.activeEncoder!,
			surface,
			masks,
			surfaceDensity(surface),
		);
		if (!masked) return surface;
		releaseRenderSurface(surface);
		return masked;
	}

	private bakeGroupToSurface(
		group: Group,
		cullBounds: WorldBBox,
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache | undefined,
		effectiveAlpha: number,
		compositeCtx: CompositeRenderContext,
	) {
		return this.offscreen.renderGroupToTexture(
			this.activeEncoder!,
			group,
			brandWorldBBox(cullBounds),
			elementsMap,
			localBoundsCache,
			undefined,
			null,
			null,
			false,
			compositeCtx.backdrop && {
				parent: compositeCtx.backdrop,
				alpha: effectiveAlpha,
			},
			group.isolated ? undefined : compositeCtx,
		);
	}

	private compositeSurfaceToTarget(
		surface: RenderSurface,
		compositeCtx: CompositeRenderContext,
		captureTexture: GPUTexture,
		blendMode: AnyArtObject["blendMode"],
		opacity: number,
		compositionMode: CompositionMode,
	): GPURenderPassEncoder {
		this.restoreViewportUniformsToGPU();
		this.captureBlendBackdrop(compositeCtx, surface.placement.bounds);
		const pass = compositeCtx.restartPass();
		const source = createCompositeSourceSurface(surface.texture.texture, {
			kind: "world-aabb",
			bounds: surface.placement.bounds,
			uvRect: surface.placement.uvRect,
		});
		this.composite.compositeSurfaceToCanvas({
			passEncoder: pass,
			source,
			backdrop: createBlendBackdrop(
				captureTexture,
				compositeCtx.baseTexture,
				source.placement,
			),
			blendMode,
			placementOpacity: createPlacementOpacity(opacity),
			compositionMode,
		});
		releaseRenderSurface(surface);
		return pass;
	}

	private restoreStrokePipelineBindings(
		passEncoder: GPURenderPassEncoder,
	): void {
		passEncoder.setPipeline(this.strokePipeline);
		passEncoder.setBindGroup(0, this.viewportBinding.active.bindGroup);
		passEncoder.setBindGroup(1, this.transformsBindGroup!);
		passEncoder.setBindGroup(2, this.dummyGradientBindGroup);
		passEncoder.setBindGroup(3, this.renderState.currentMaskBindGroup);
	}

	/**
	 * Composite each drawable appearance of a knocked-out path or compound path
	 * individually at full shape coverage, applying per-appearance post
	 * sub-filters (such as blur) before knockout compositing. Returns the
	 * reopened pass encoder, or null when there are no drawable appearances.
	 */
	private compositeKnockoutAppearances(
		activePass: GPURenderPassEncoder,
		element: AnyArtObject,
		cullBounds: WorldBBox,
		elementsMap: Map<string, AnyArtObject>,
		parentPreFilters: Filter[] | undefined,
		effectiveAlpha: number,
		blendMode: AnyArtObject["blendMode"],
		compositeCtx: CompositeRenderContext,
		captureTexture: GPUTexture,
	): GPURenderPassEncoder | null {
		const effectiveElement = withInheritedPreFilters(element, parentPreFilters);
		const drawableApps = collectDrawableAppearances(
			effectiveElement,
			this.filterRenderer,
		);
		if (drawableApps.length === 0) return null;

		const ownPreFilters = geometryFilters(
			effectiveElement,
			this.filterRenderer,
		);
		let pass = activePass;
		let passOpen = true;
		for (const app of drawableApps) {
			if (passOpen) {
				pass.end();
				passOpen = false;
			}
			const enabledSubFilters = (app.subFilters ?? []).filter(isFilterEnabled);
			const preSubFilters = enabledSubFilters.filter((sf) =>
				isGeometryFilter(sf, this.filterRenderer),
			);
			const postSubFilters = enabledSubFilters.filter(
				(sf) => !!this.filterRenderer.getHandler(sf.processor)?.postProcess,
			);
			const subExpansion =
				postSubFilters.length > 0
					? this.filterRenderer.calculateExpansion(postSubFilters, cullBounds)
					: 0;
			const appBounds =
				subExpansion > 0
					? brandWorldBBox(expandBounds(cullBounds, subExpansion))
					: cullBounds;

			const virtualElement = {
				...effectiveElement,
				filters: [
					...ownPreFilters,
					...preSubFilters,
					{ ...app, opacity: 1, subFilters: [] },
				],
			} as AnyArtObject;
			let result = this.offscreen.renderElementToTexture(
				this.activeEncoder!,
				virtualElement,
				appBounds,
				elementsMap,
			);
			if (result && postSubFilters.length > 0) {
				const filteredTexture = this.filterRenderer.applyFilters(
					result.texture.texture,
					postSubFilters,
					this.activeEncoder!,
					undefined,
					result.effectiveZoom,
					brandWorldBBox(result.placement.bounds),
				).texture;
				if (filteredTexture !== result.texture.texture) {
					result = {
						...replaceRenderSurface(result, {
							texture: createFrameTextureRef(filteredTexture, (texture) =>
								this.offscreen.deferDestroy(texture),
							),
							placement: result.placement,
						}),
						effectiveZoom: result.effectiveZoom,
					};
				}
			}
			const surface = this.applySubtreeMasksToSurface(element.id, result);
			if (!surface) continue;

			pass = this.compositeSurfaceToTarget(
				surface,
				compositeCtx,
				captureTexture,
				app.blendMode !== "normal" ? app.blendMode : blendMode,
				effectiveAlpha * app.opacity,
				"knockout",
			);
			passOpen = true;
		}
		if (!passOpen) {
			pass = compositeCtx.restartPass();
		}
		this.restoreStrokePipelineBindings(pass);
		return pass;
	}

	/**
	 * Union `flat` with the world AABB of everything the element actually paints
	 * beyond its flat geometry: a filter's expanded coverage (blur/drop-shadow/
	 * glow/outline bleed) and any extrude solids (their projected quad/bounds).
	 * Both culling and offscreen texture sizing must use this expanded box, or a
	 * partly-off-screen element whose effect reaches into view is wrongly clipped
	 * or culled. Returns `flat` unchanged when nothing extends it.
	 */
	private expandBoundsForRenderedOutput(
		element: AnyArtObject,
		flat: WorldBBox,
		filtered: FilteredTextureInfo | undefined,
		elementsMap?: Map<string, AnyArtObject>,
	): WorldBBox {
		const renderReplaced = isElementRenderReplaced(
			element,
			this.filterRenderer,
		);
		const spread = this.filterSpread.get(element.id);
		const knockoutSubMargin =
			elementsMap &&
			(isKnockoutGroup(element) || ownCompositionModeOf(element) === "knockout")
				? this.knockoutSubFilterExpansion(element, elementsMap, flat)
				: 0;
		// No render-replacing appearance, no filtered coverage and no planned
		// filter spread → flat is exact.
		if (!renderReplaced && !filtered && !spread && knockoutSubMargin <= 0) {
			return flat;
		}
		let minX = flat.minX - knockoutSubMargin;
		let minY = flat.minY - knockoutSubMargin;
		let maxX = flat.maxX + knockoutSubMargin;
		let maxY = flat.maxY + knockoutSubMargin;
		const union = (b: {
			minX: number;
			minY: number;
			maxX: number;
			maxY: number;
		}): void => {
			minX = Math.min(minX, b.minX);
			minY = Math.min(minY, b.minY);
			maxX = Math.max(maxX, b.maxX);
			maxY = Math.max(maxY, b.maxY);
		};
		// Filter-expanded coverage (blur/drop-shadow/glow/outline spread beyond
		// the flat silhouette). Output placement is the exact baked coverage;
		// the planned spread also covers a descendant's filter and an element
		// whose bake has not run yet.
		if (filtered) union(filtered.output.placement.bounds);
		if (spread) union(spread);
		// Opaque extrude solids (post-filter path) are stored as blit layers.
		for (const layer of filtered?.overrideLayers ?? []) {
			union(layer.placement.bounds);
		}
		// Backdrop-composite solids (glass extrude) live in their driver.
		if (renderReplaced) {
			for (const driver of this.backdropDrivers) {
				driver.unionSolidBounds(element, union);
			}
		}
		return brandWorldBBox({
			minX,
			minY,
			maxX,
			maxY,
			width: maxX - minX,
			height: maxY - minY,
		});
	}

	/** Max expansion margin of appearance post sub-filters (e.g. blur on a
	 *  0%-opacity cutout stroke) handled at draw time inside a knockout group. */
	private knockoutSubFilterExpansion(
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		bounds: WorldBBox,
	): number {
		let maxMargin = 0;
		const inspect = (el: AnyArtObject): void => {
			for (const app of localAppearances(el.filters)) {
				if (!isFilterEnabled(app) || !app.subFilters?.length) continue;
				const postSubs = app.subFilters.filter(
					(sf) =>
						isFilterEnabled(sf) &&
						!!this.filterRenderer.getHandler(sf.processor)?.postProcess,
				);
				if (postSubs.length > 0) {
					maxMargin = Math.max(
						maxMargin,
						this.filterRenderer.calculateExpansion(postSubs, bounds),
					);
				}
			}
		};
		if (isGroup(element)) {
			for (const childId of element.childIds) {
				const child = elementsMap.get(childId);
				if (child) inspect(child);
			}
		} else {
			inspect(element);
		}
		return maxMargin;
	}

	/**
	 * Render group-level fill/stroke appearances using the combined path
	 * of all child elements. Segments include each child's own transform
	 * (via toWorldPath), so the group's transform index is used to apply
	 * the group's world transform on the GPU side.
	 */
	/**
	 * Draw the group's own fill/stroke appearances that sit before or after
	 * its content, on the group's combined child outline. Shared by the main
	 * pass and the offscreen clip bake so a clipped group keeps them.
	 */
	private renderGroupAppearances(
		activePass: GPURenderPassEncoder,
		group: Group,
		phase: GroupAppearancePhase,
		alpha: number,
		pipelineType: PipelineType,
		elementsMap: Map<string, AnyArtObject>,
		compositeContext: CompositeRenderContext | undefined,
		inheritedPreFilters?: readonly Filter[],
	): GPURenderPassEncoder {
		if (hasGroupPathUnion(group)) {
			const unionResult = this.cacheManager.groupPath.resolvePathUnion(
				group,
				elementsMap,
				this.cacheManager.compoundPath,
				this.filterRenderer,
				(text) => this.elements.getOutlineGlyphPaths(text),
			);
			if (!unionResult || unionResult.segments.length === 0) return activePass;
			const phaseAppearances = unionResult.usesGroupOwnAppearances
				? splitGroupAppearances(localAppearances(group.filters))[phase]
				: phase === "after"
					? unionResult.paintAppearances
					: [];
			if (phaseAppearances.length === 0) return activePass;
			return this.renderGroupAppearanceFilters(
				activePass,
				phaseAppearances,
				unionResult.segments,
				alpha,
				pipelineType,
				group.id,
				[...unionResult.afterPreFilters, ...(inheritedPreFilters ?? [])],
				compositeContext,
			);
		}

		if (!hasGroupAppearances(group)) return activePass;
		const appearances = localAppearances(group.filters);
		const phaseAppearances = splitGroupAppearances(appearances)[phase];
		if (phaseAppearances.length === 0) return activePass;
		const preFilters = [
			...appearances.filter((f) => isGeometryFilter(f, this.filterRenderer)),
			...(inheritedPreFilters ?? []),
		];
		return this.renderGroupAppearanceFilters(
			activePass,
			phaseAppearances,
			this.cacheManager.groupPath.resolve(
				group,
				elementsMap,
				this.cacheManager.compoundPath,
				(text) => this.elements.getOutlineGlyphPaths(text),
				this.filterRenderer,
			),
			alpha,
			pipelineType,
			group.id,
			preFilters,
			compositeContext,
		);
	}

	private renderGroupAppearanceFilters(
		activePass: GPURenderPassEncoder,
		appearances: Filter[],
		combinedSegments: CubicBezierSegment[],
		alpha: number,
		pipelineType: PipelineType,
		groupId: string,
		preFilters: readonly Filter[],
		compositeContext: CompositeRenderContext | undefined,
	): GPURenderPassEncoder {
		if (appearances.length === 0 || combinedSegments.length === 0)
			return activePass;

		const savedTransformIndex = this.renderState.currentTransformIndex;
		this.renderState.currentTransformIndex =
			this.viewportManager.getTransformIndex(groupId);

		const paramHash = hashGroupAppearanceFingerprint(appearances, [
			...preFilters,
		]);

		// Render each appearance individually so per-appearance sub-filters
		// (e.g., PathOffset on a fill) are applied correctly.
		for (const app of appearances) {
			const preSubFilters = (app.subFilters ?? []).filter((sf: Filter) =>
				isGeometryFilter(sf, this.filterRenderer),
			);

			// The promoted pre sub-filters leave the appearance, or the path's
			// appearance passes would deform the geometry with them again.
			const tempPath: Path = {
				type: "path",
				id: `${groupId}:group-app:${app.uid}:${paramHash}`,
				opacity: 1,
				blendMode: "normal",
				segments: combinedSegments,
				filters: [
					...preFilters,
					...preSubFilters,
					{
						...app,
						subFilters: app.subFilters?.filter(
							(sf) => !preSubFilters.includes(sf),
						),
					},
				],
				transform: createIdentityTransform(),
			};

			const appBlendMode = app.blendMode ?? "normal";
			if (
				appBlendMode !== "normal" &&
				compositeContext &&
				this.activeEncoder &&
				this.compositeState.captureTexture
			) {
				// Non-normal blend mode: render to offscreen, then composite.
				// Use the group's id so renderElementToTexture picks up the
				// group's transform index from ViewportManager, and apply the
				// group's transform to the bounds so the offscreen viewport
				// covers the correct world-space region.
				const offscreenPath: Path = { ...tempPath, id: groupId };
				let bounds = calculateElementBounds(offscreenPath);
				const groupTransform = this.viewportManager
					.getComposedTransformCache()
					.get(groupId);
				if (groupTransform) {
					bounds = brandWorldBBox(transformBounds(bounds, groupTransform));
				}
				activePass.end();
				const result = this.offscreen.renderElementToTexture(
					this.activeEncoder,
					offscreenPath as unknown as AnyArtObject,
					bounds,
				);
				if (result) {
					this.restoreViewportUniformsToGPU();
					const captureTexture = this.compositeState.captureTexture!;
					this.captureBlendBackdrop(compositeContext, result.placement.bounds);
					activePass = compositeContext.restartPass();
					// Appearance opacity is already applied inside
					// renderElementToTexture → renderPath, so only pass the
					// group's effective alpha here to avoid double-application.
					const source = createCompositeSourceSurface(result.texture.texture, {
						kind: "world-aabb",
						bounds: result.placement.bounds,
						uvRect: result.placement.uvRect,
					});
					this.composite.compositeSurfaceToCanvas({
						passEncoder: activePass,
						source,
						backdrop: createBlendBackdrop(
							captureTexture,
							compositeContext.baseTexture,
							source.placement,
						),
						blendMode: appBlendMode,
						placementOpacity: createPlacementOpacity(alpha),
						compositionMode: "normal",
					});
					activePass.setPipeline(this.strokePipeline);
					activePass.setBindGroup(0, this.viewportBinding.active.bindGroup);
					activePass.setBindGroup(1, this.transformsBindGroup!);
					activePass.setBindGroup(2, this.dummyGradientBindGroup);
					activePass.setBindGroup(3, this.renderState.currentMaskBindGroup);
					releaseRenderSurface(result);
				} else {
					activePass = compositeContext.restartPass();
				}
			} else {
				this.elements.renderPath(
					activePass,
					tempPath,
					alpha * app.opacity,
					pipelineType,
				);
			}
		}

		this.renderState.currentTransformIndex = savedTransformIndex;
		return activePass;
	}

	/**
	 * Render artboard backgrounds as white filled rectangles
	 * This is called before rendering elements so artboard backgrounds appear behind content
	 */
	private invalidateCompositeFrameCache(): void {
		this.compositeFrameCache.valid = false;
		this.compositeFrameCache.worldBounds = null;
		this.compositeFrameCache.bakedWorldBounds = null;
	}

	private getOutlineViewRenderer(): OutlineViewRenderer {
		this.outlineViewRenderer ??= new OutlineViewRenderer({
			device: this.device,
			viewportBindGroupLayout: this.viewportBindGroupLayout,
			canvasFormat: this.canvasFormat,
			getOutlineGlyphPaths: (element) => this.resolveOutlineGlyphPaths(element),
			renderGlyphFill: (
				passEncoder,
				segments,
				fill,
				alphaMultiplier,
				cacheKey,
				transformIndex,
			) => {
				const prevTransformIndex = this.renderState.currentTransformIndex;
				const prevMaskBindGroup = this.renderState.currentMaskBindGroup;
				this.renderState.currentTransformIndex = transformIndex;
				this.renderState.currentMaskBindGroup = this.dummyMaskBindGroup;
				try {
					this.elements.renderPathFill(
						passEncoder,
						segments as DrawableSegments,
						fill,
						alphaMultiplier,
						cacheKey,
						cacheKey,
					);
				} finally {
					this.renderState.currentTransformIndex = prevTransformIndex;
					this.renderState.currentMaskBindGroup = prevMaskBindGroup;
				}
			},
			getTransformIndex: (elementId) =>
				this.viewportManager.getTransformIndex(elementId),
		});
		return this.outlineViewRenderer;
	}

	private resolveOutlineGlyphPaths(element: TextElement): Path[] | null {
		const textRenderer = this.textState.renderer;
		if (!textRenderer) return null;

		const cacheKey = textRenderer.computeTextCacheKey(element);
		let cached = this.textState.pathCache.get(cacheKey);
		const idPrefix = `${element.id}:`;
		if (!cached) {
			this.elements.requestTextOutline(element);
			cached = this.textState.stalePathCache.get(cacheKey);
			if (!cached) {
				// Pick the most recently inserted stale entry during rapid typing.
				for (const [key, entry] of this.textState.stalePathCache) {
					if (key.startsWith(idPrefix)) {
						cached = entry;
					}
				}
			}
			if (!cached) return null;
		} else {
			for (const key of this.textState.stalePathCache.keys()) {
				if (key.startsWith(idPrefix)) {
					this.textState.stalePathCache.delete(key);
				}
			}
		}

		this.elements.syncTextBoundsIfNeeded(element, cached.localBounds);
		const ox = element.x;
		const oy = element.y;
		const memo = this.outlineGlyphMemo.get(cached);
		if (memo && memo.x === ox && memo.y === oy) {
			return memo.paths;
		}
		const paths = cached.paths.map((glyph) => ({
			...glyph,
			segments: translateSegments(glyph.segments, ox, oy),
		}));
		this.outlineGlyphMemo.set(cached, { x: ox, y: oy, paths });
		return paths;
	}

	private renderArtboardBackgrounds(
		passEncoder: GPURenderPassEncoder,
		artboards: Artboard[],
	): void {
		if (artboards.length === 0) return;

		const buf = new ElementVertexBuffer(0);

		const r = 1.0,
			g = 1.0,
			b = 1.0,
			a = 1.0;

		for (const artboard of artboards) {
			const { minX, minY, maxX, maxY } = getArtboardBounds(artboard);

			// Two triangles for a filled rectangle (triangle-list topology)
			buf.pushFill(minX, minY, r, g, b, a);
			buf.pushFill(maxX, minY, r, g, b, a);
			buf.pushFill(minX, maxY, r, g, b, a);
			buf.pushFill(maxX, minY, r, g, b, a);
			buf.pushFill(maxX, maxY, r, g, b, a);
			buf.pushFill(minX, maxY, r, g, b, a);
		}

		if (buf.length === 0) return;

		const vertexData = buf.toFloat32Array();
		if (
			!this.artboardBackgroundsVertexBuffer ||
			this.artboardBackgroundsVertexBuffer.size < vertexData.byteLength
		) {
			this.artboardBackgroundsVertexBuffer?.destroy();
			this.artboardBackgroundsVertexBuffer = this.device.createBuffer({
				label: "Artboard Backgrounds Vertex Buffer",
				size: vertexData.byteLength,
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
			});
		}
		const vertexBuffer = this.artboardBackgroundsVertexBuffer;

		this.device.queue.writeBuffer(
			vertexBuffer,
			0,
			vertexData.buffer,
			vertexData.byteOffset,
			vertexData.byteLength,
		);

		// A partial redraw blits the restore bands first, which leaves the blit
		// pipeline bound on this pass.
		passEncoder.setPipeline(this.strokePipeline);
		passEncoder.setBindGroup(0, this.viewportBinding.active.bindGroup);
		// biome-ignore lint/style/noNonNullAssertion: bound for the whole run.
		passEncoder.setBindGroup(1, this.transformsBindGroup!);
		passEncoder.setBindGroup(2, this.dummyGradientBindGroup);
		passEncoder.setBindGroup(3, this.dummyMaskBindGroup);
		passEncoder.setVertexBuffer(0, vertexBuffer);
		for (let i = 0; i < artboards.length; i++) {
			passEncoder.draw(6, 1, i * 6, 0);
		}
	}

	private ensureDotGridPipeline(): void {
		if (this.dotGridPipeline) return;

		const { module, uniformViews } = compileShaderModule(this.device, {
			label: "Dot Grid Background",
			code: DOT_GRID_SHADER,
		});
		const view = uniformViews.u;
		const uniformBuffer = this.device.createBuffer({
			label: "Dot Grid Uniform Buffer",
			size: view.arrayBuffer.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		const bindGroupLayout = this.device.createBindGroupLayout({
			label: "Dot Grid Bind Group Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
			],
		});
		this.dotGridUniformView = view;
		this.dotGridUniformBuffer = uniformBuffer;
		this.dotGridBindGroup = this.device.createBindGroup({
			label: "Dot Grid Bind Group",
			layout: bindGroupLayout,
			entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
		});
		this.dotGridPipeline = createFullscreenPipeline({
			device: this.device,
			label: "Dot Grid Pipeline",
			shaderModule: module,
			pipelineLayout: this.device.createPipelineLayout({
				label: "Dot Grid Pipeline Layout",
				bindGroupLayouts: [bindGroupLayout],
			}),
			targetFormat: this.canvasFormat,
			// Premultiplied-over, matching the final blit pass's blit pipeline.
			blend: {
				color: {
					srcFactor: "one",
					dstFactor: "one-minus-src-alpha",
					operation: "add",
				},
				alpha: {
					srcFactor: "one",
					dstFactor: "one-minus-src-alpha",
					operation: "add",
				},
			},
			multisampleCount: 1,
		});
	}

	private drawDotGridBackground(
		pass: GPURenderPassEncoder,
		targetWidth: number,
		targetHeight: number,
		viewport: Viewport | null,
	): void {
		if (!viewport) return;
		this.ensureDotGridPipeline();
		const view = this.dotGridUniformView;
		const buffer = this.dotGridUniformBuffer;
		if (!view || !buffer || !this.dotGridPipeline || !this.dotGridBindGroup) {
			return;
		}

		// @builtin(position) is in backing-store pixels, while the spacing and
		// radius are meant in CSS pixels and the target size and viewport in
		// the pixels the document renders.
		const toCanvas = this.canvasPixelsPerDocumentPixel;
		const spacingPx =
			CanvasLayer.DOT_GRID_SPACING_PX * this.pixelRatio * toCanvas;
		const radiusPx =
			CanvasLayer.DOT_GRID_RADIUS_PX * this.pixelRatio * toCanvas;

		// Anchor the lattice phase to the world origin's screen projection so the
		// dots pan with the canvas while keeping constant on-screen spacing.
		const { phaseX, phaseY } = computeDotGridPhase(
			targetWidth * toCanvas,
			targetHeight * toCanvas,
			{ ...viewport, zoom: viewport.zoom * toCanvas },
		);

		const color = CanvasLayer.DOT_GRID_COLOR;
		view.set({
			spacingPx,
			radiusPx,
			phaseX,
			phaseY,
			colorR: color.r,
			colorG: color.g,
			colorB: color.b,
			colorA: color.a,
		});
		this.device.queue.writeBuffer(buffer, 0, view.arrayBuffer);

		pass.setPipeline(this.dotGridPipeline);
		pass.setBindGroup(0, this.dotGridBindGroup);
		pass.draw(3, 1, 0, 0);
	}

	private createClipMaskAtlas(): ClipMaskAtlas {
		return new ClipMaskAtlas({
			device: this.device,
			canvasFormat: this.canvasFormat,
			texturePool: this.texturePool,
			uniformScope: this.uniformScope,
			maskBindGroupLayout: this.maskBindGroupLayout,
			strokePipeline: this.strokePipeline,
			dummyGradientBindGroup: this.dummyGradientBindGroup,
			dummyMaskBindGroup: this.dummyMaskBindGroup,
			getTransformsBindGroup: () => this.transformsBindGroup,
			getTransformIndex: (elementId: string) =>
				this.viewportManager.getTransformIndex(elementId),
			writeMaskInfo: (masks) => this.viewportManager.writeMaskInfoOnly(masks),
			renderClipShapeToMask: (...args) =>
				this.elements.renderClipShapeToMask(...args),
			renderElements: (...args) => this.renderElements(...args),
			paintHash: (element, elementsMap) =>
				computePaintHash(element, elementsMap, this.paintHashContext()),
			viewportState: this.viewportState,
			renderState: this.renderState,
			setActiveBindGroup: (entry, replace) => {
				if (entry) {
					if (replace) {
						this.setViewportBinding(entry);
					} else {
						this.pushViewportBinding(entry);
					}
				} else {
					this.popViewportBinding();
				}
			},
			deferDestroy: (tex) => this.offscreen.deferDestroy(tex),
		});
	}

	/** The pool state an export render grows. Take it before the render and
	 *  pass it to releaseExportResources after the submit. */
	public snapshotExportPools(): ExportPoolSnapshot {
		return {
			texturePoolBudgetBytes: this.texturePool.getBudgetBytes(),
			pooledTextures: this.texturePool.snapshot(),
			filterTempPairKeys: this.filterRenderer.getTempPairKeys(),
		};
	}

	/**
	 * Release the GPU memory an export render grew, back to `snapshot`. The
	 * editor renders on demand, so without this an export's working set stays
	 * allocated until the next edit. Call after the export's submit and before
	 * flushDeferredDestroys, which destroys what the clip-mask atlas defers.
	 */
	public releaseExportResources(snapshot: ExportPoolSnapshot): void {
		this.exportClipMaskAtlas?.destroy();
		this.exportClipMaskAtlas = null;
		this.texturePool.setBudgetBytes(snapshot.texturePoolBudgetBytes);
		// The pool's budget leaves room for an export's working set, so trim
		// it back to what it held before rather than to the budget.
		this.texturePool.trimToSnapshot(snapshot.pooledTextures);
		this.filterRenderer.releaseIsolatedRenderTextures(
			snapshot.filterTempPairKeys,
		);
	}

	/**
	 * Take the composite textures out of the layer, so an export render
	 * allocates its own at its own size instead of resizing the canvas's. Pass
	 * the result to restoreCompositeTextures after the export's submit.
	 */
	public detachCompositeTextures(): CompositeState {
		const detached = { ...this.compositeState };
		Object.assign(this.compositeState, createEmptyCompositeState());
		return detached;
	}

	/** Destroy the composite textures an export render allocated and put the
	 *  detached ones back. */
	public restoreCompositeTextures(detached: CompositeState): void {
		this.cache.destroyCompositeTextures();
		Object.assign(this.compositeState, detached);
	}

	/**
	 * Run one synchronous export/offscreen render against a dedicated export
	 * clip-mask atlas, so the interactive atlas's textures are never mutated or
	 * destroyed by the export (fixes the shared-atlas use-after-destroy on
	 * document switch). Must wrap a single synchronous render only — no await
	 * inside `fn` — since the swap is a plain field toggle.
	 */
	public withExportClipMaskAtlas<T>(fn: () => T): T {
		const saved = this.clipMaskAtlas;
		this.clipMaskAtlas = this.exportClipMaskAtlas ??=
			this.createClipMaskAtlas();
		try {
			return fn();
		} finally {
			this.clipMaskAtlas = saved;
		}
	}

	/**
	 * Free the GPU resources that sat out the last `minIdleFrames` document
	 * frames; 0 frees all of them. Call between
	 * frames only: nothing it frees may be referenced by an unsubmitted
	 * command buffer.
	 */
	public trimIdle(minIdleFrames: number): void {
		this.washResults.trimIdle(minIdleFrames);
		this.mixStrokeRenderer?.trimIdle(minIdleFrames);
		this.clipMaskAtlas.trimIdle(minIdleFrames);
		// Export renders recreate their atlas on demand.
		this.exportClipMaskAtlas?.destroy();
		this.exportClipMaskAtlas = null;
		// Last: the steps above hand textures to these.
		this.offscreen.flushDeferredDestroys();
		this.texturePool.trimIdle(minIdleFrames);
	}

	/**
	 * Invalidate cached text paths for one element or the entire cache.
	 */
	/**
	 * Read and fill `scope`'s caches until the next call. The orchestrator
	 * calls this before anything a render does for the document, export
	 * pre-warming included.
	 */
	public useDocumentScope(scope: DocumentRenderScope): void {
		Object.assign(this.textState, scope.text);
		this.cacheManager.useDocumentScope(scope);
	}

	/**
	 * Drop the cached composite frame so the next viewport-only frame
	 * re-renders instead of blitting a stale composite (async resource load,
	 * external content change). Document content itself is rendered every
	 * frame and holds no cache of its own.
	 */
	public invalidateDocumentCache(): void {
		this.compositeFrameCache.valid = false;
		this.compositeFrameCache.elementBounds = null;
	}

	/**
	 * Read the premultiplied color the cached composite frame holds at a world
	 * point: the document as the canvas last showed it, without the UI overlay
	 * or a tool preview. Null when no valid composite covers the point.
	 */
	public async readCompositeFramePixel(
		worldX: number,
		worldY: number,
	): Promise<RawRGBA | null> {
		const texture = this.cache.compositeFrameTexture;
		const { valid, dimmed, worldBounds, bakedWorldBounds } =
			this.compositeFrameCache;
		if (
			!valid ||
			dimmed ||
			!texture ||
			!worldBounds ||
			!bakedWorldBounds ||
			worldX < bakedWorldBounds.minX ||
			worldX > bakedWorldBounds.maxX ||
			worldY < bakedWorldBounds.minY ||
			worldY > bakedWorldBounds.maxY
		) {
			return null;
		}

		// Texture row 0 is the top row (world maxY).
		const origin = {
			x: Math.min(
				texture.width - 1,
				Math.floor(
					((worldX - worldBounds.minX) / worldBounds.width) * texture.width,
				),
			),
			y: Math.min(
				texture.height - 1,
				Math.floor(
					((worldBounds.maxY - worldY) / worldBounds.height) * texture.height,
				),
			),
		};

		// WebKit throws from a lost device's create* methods and rejects the
		// map, and then there is no pixel to report.
		try {
			const readBuffer = this.device.createBuffer({
				label: "Composite Frame Pixel Readback",
				size: bytesPerTexel(texture.format),
				usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
			});
			try {
				const encoder = this.device.createCommandEncoder({
					label: "Composite Frame Pixel Readback Encoder",
				});
				encoder.copyTextureToBuffer(
					{ texture, origin },
					{ buffer: readBuffer },
					{ width: 1, height: 1 },
				);
				this.device.queue.submit([encoder.finish()]);
				await readBuffer.mapAsync(GPUMapMode.READ);
				return decodeCompositeTexel(
					texture.format,
					readBuffer.getMappedRange(),
				);
			} finally {
				readBuffer.destroy();
			}
		} catch {
			return null;
		}
	}

	/**
	 * Pre-pass hook: rasterize every pattern def referenced by visible elements
	 * so the main pass can sample them through the unified gradient shader's
	 * pattern case. Uses the pattern-band resolution policy (tile world size ×
	 * target scale, clamped 64..2048).
	 */
	private preRenderPatternDefs(
		encoder: GPUCommandEncoder,
		patternDefIdsInUse: ReadonlySet<string>,
	): void {
		if (patternDefIdsInUse.size === 0) return;
		const doc = this.activeDocument;
		const defs = this.activeDefs;
		if (!doc || !defs) return;
		const zoom = this.viewportState.current?.zoom ?? 1;
		for (const defId of patternDefIdsInUse) {
			const entry = doc.defs?.[defId];
			if (!entry || entry.kind !== "pattern" || !entry.tile) continue;
			const size = DefRasterizer.resolveTargetSize({
				kind: "pattern",
				tileWorldSize: entry.tile,
				targetScale: Math.max(zoom, 0.5),
			});
			defs.rasterizer.ensureRasterized(
				defId,
				composeDefContentRevision(
					defs.getRevision(defId),
					entry,
					doc.objects,
					this.imageLoadState,
				),
				size.width,
				size.height,
				(id, w, h) => this.renderDefToTexture(encoder, id, w, h),
			);
		}
	}

	/**
	 * Pre-pass hook: rasterize every def referenced as a brush source by a
	 * visible element's stroke appearance and register the resulting texture
	 * with the BrushTextureStore, so the stamp/ribbon pipelines can bind it
	 * during the main pass. Uses the scatter-band resolution policy (source
	 * world size × zoom, long edge clamped to pow2 64..1024).
	 */
	private preRenderBrushDefs(
		encoder: GPUCommandEncoder,
		brushDefIdsInUse: ReadonlySet<string>,
	): void {
		if (brushDefIdsInUse.size === 0) return;
		const doc = this.activeDocument;
		const defs = this.activeDefs;
		if (!doc || !defs) return;
		const textureManager = this.brushRenderer.textures;
		const elementsMap =
			this.activeElementsMap ?? new Map(Object.entries(doc.objects));
		const zoom = this.viewportState.current?.zoom ?? 1;
		for (const defId of brushDefIdsInUse) {
			// Any DefKind is a valid brush source — pattern defs sample their
			// tile rectangle, vector-brush defs their tight root bbox.
			const entry = doc.defs?.[defId];
			if (!entry) continue;
			const bounds = this.computeDefSourceBounds(entry, elementsMap);
			if (!bounds) continue;
			const size = DefRasterizer.resolveTargetSize({
				kind: "scatter",
				worldSize: {
					width: bounds.maxX - bounds.minX,
					height: bounds.maxY - bounds.minY,
				},
				zoom,
			});
			const cached = defs.rasterizer.ensureRasterized(
				defId,
				composeDefContentRevision(
					defs.getRevision(defId),
					entry,
					doc.objects,
					this.imageLoadState,
				),
				size.width,
				size.height,
				(id, w, h) => this.renderDefToTexture(encoder, id, w, h),
			);
			if (!cached) continue;
			textureManager.registerDefTexture(
				defId,
				cached.textureUid,
				cached.texture,
				size.width,
				size.height,
			);
		}
	}

	/**
	 * Def cache for a frame without def revisions. The frame keys its defs by
	 * a revision no other frame uses, so neither the def textures nor the
	 * caches keyed on the revision hand it what an earlier frame drew.
	 */
	private beginUncachedDefFrame(): ActiveDefs {
		const revision = -++CanvasLayer.uncachedDefFrames;
		return {
			rasterizer: this.frameDefRasterizer,
			getRevision: () => revision,
		};
	}

	/**
	 * Resolve a pattern def to its rasterized tile texture + world-space tile
	 * size for the gradient renderer (case 5 in unified.wgsl). Returns null
	 * when the def is unknown, has no tile, or its rasterized texture is not
	 * yet in the cache.
	 *
	 * Production callers go through preRenderPatternDefs() before the main
	 * pass so the cache is warm by the time element renderers ask for the
	 * texture. For a stale or cold cache the renderer falls back to a
	 * transparent sample without crashing.
	 */
	public resolvePatternTexture(defId: string): {
		texture: GPUTexture;
		tileWorldSize: { width: number; height: number };
		revision: DefRevision;
	} | null {
		const doc = this.activeDocument;
		const defs = this.activeDefs;
		if (!doc || !defs) return null;
		const entry = doc.defs?.[defId];
		if (!entry || entry.kind !== "pattern" || !entry.tile) return null;
		const revision = composeDefContentRevision(
			defs.getRevision(defId),
			entry,
			doc.objects,
			this.imageLoadState,
		);
		const zoom = this.viewportState.current?.zoom ?? 1;
		const size = DefRasterizer.resolveTargetSize({
			kind: "pattern",
			tileWorldSize: entry.tile,
			targetScale: Math.max(zoom, 0.5),
		});
		// Lazily rasterize when the cache is cold. This keeps the main pass
		// correct even when a tool composes a new def mid-frame.
		const encoder = this.activeEncoder;
		if (!encoder) return null;
		const cached = defs.rasterizer.ensureRasterized(
			defId,
			revision,
			size.width,
			size.height,
			(id, w, h) => this.renderDefToTexture(encoder, id, w, h),
		);
		if (!cached) return null;
		return {
			texture: cached.texture,
			tileWorldSize: { width: entry.tile.width, height: entry.tile.height },
			revision,
		};
	}

	/**
	 * Synchronous glyph-outline cache lookup for a Text element (local-space
	 * `Path` per non-empty glyph). Null on a cache miss (font still loading) —
	 * callers needing the outline this frame should also call
	 * requestTextOutline to warm the cache for a later one. Mirrors
	 * ElementRenderer.renderElementToMask's own text-case lookup.
	 */
	private resolveTextOutline(
		element: TextElement,
	): { paths: Path[]; localBounds: BoundingBox } | null {
		if (!this.textState.renderer) return null;
		const cacheKey = this.textState.renderer.computeTextCacheKey(element);
		return this.textState.pathCache.get(cacheKey) ?? null;
	}

	/** Fire-and-forget: kick off async font/layout loading so a later frame's
	 *  resolveTextOutline call can hit the cache. Triggers a re-render once
	 *  the cache is warm (unlike ensureTextPaths, which is an awaited
	 *  pre-warm with no render trigger, used for export). */
	private requestTextOutline(element: TextElement): void {
		this.elements.requestTextOutline(element);
	}

	/**
	 * Compute the def-local source rectangle a def is rasterized from:
	 * - "pattern" defs with a valid tile: the tile rectangle centered at the
	 *   origin (element positions are stored already centered).
	 * - other defs (vector-brush sources): best-effort tight bbox of all root
	 *   elements.
	 * Returns null when no bounds can be derived (no resolvable root element).
	 * The resolved tile is returned alongside so callers can branch on the
	 * tiling semantics without re-validating `entry.tile`.
	 */
	private computeDefSourceBounds(
		entry: DefEntry,
		elementsMap: Map<string, AnyArtObject>,
	): {
		minX: number;
		minY: number;
		maxX: number;
		maxY: number;
		tile: { width: number; height: number } | null;
	} | null {
		const tile =
			entry.kind === "pattern" &&
			entry.tile &&
			entry.tile.width > 0 &&
			entry.tile.height > 0
				? entry.tile
				: null;
		if (tile) {
			const halfW = tile.width / 2;
			const halfH = tile.height / 2;
			return { minX: -halfW, minY: -halfH, maxX: halfW, maxY: halfH, tile };
		}
		let mnx = Number.POSITIVE_INFINITY;
		let mny = Number.POSITIVE_INFINITY;
		let mxx = Number.NEGATIVE_INFINITY;
		let mxy = Number.NEGATIVE_INFINITY;
		for (const id of entry.rootElementIds) {
			const el = elementsMap.get(id);
			if (!el) continue;
			const b = calculateElementBounds(el, elementsMap);
			if (b.minX < mnx) mnx = b.minX;
			if (b.minY < mny) mny = b.minY;
			if (b.maxX > mxx) mxx = b.maxX;
			if (b.maxY > mxy) mxy = b.maxY;
		}
		if (
			!Number.isFinite(mnx) ||
			!Number.isFinite(mny) ||
			!Number.isFinite(mxx) ||
			!Number.isFinite(mxy)
		) {
			return null;
		}
		return { minX: mnx, minY: mny, maxX: mxx, maxY: mxy, tile: null };
	}

	/**
	 * Render one wet appearance through the wet layer, in place of the normal
	 * offscreen element render inside the wash isolation — every wet stroke is
	 * a wash stroke, since normalize forces the paint mode.
	 */
	private renderWetAppearanceToTexture(
		encoder: GPUCommandEncoder,
		element: AnyArtObject,
		{ settings, strokeColor }: WetStroke,
		bounds: WorldBBox,
		scale: number,
		transformIndex: number,
	): RasterizedRenderSurface | null {
		if (element.type !== "path") return null;
		return this.brushRenderer.wet.renderAppearance(
			encoder,
			{
				path: element,
				segments: element.segments ?? [],
				strokeColor,
				settings,
				alphaMultiplier: 1,
				transformIndex,
			},
			this.viewportManager.getComposedTransformCache().get(element.id) ??
				getTransform(element),
			bounds,
			scale,
			{
				transformsBindGroup: this.transformsBindGroup ?? undefined,
				maskBindGroup: this.renderState.currentMaskBindGroup,
			},
		);
	}

	/** The wet settings of a stroke appearance, or null. */
	private static wetStrokeOf(appearance: Filter): WetStroke | null {
		if (appearance.processor !== "stroke") return null;
		const { brushSettings, strokeColor } = (appearance as StrokeAppearance)
			.paramData.params;
		if (brushSettings == null || strokeColor == null) return null;
		return resolveBrushRenderRequirements(brushSettings).wetEnabled
			? { settings: brushSettings, strokeColor }
			: null;
	}

	/**
	 * Rasterize one DefEntry's rootElementIds tree into a freshly created
	 * GPUTexture sized `width x height`. Returns null when the def cannot be
	 * resolved yet (still missing renderer wiring for off-canvas viewport
	 * pushes; the production path is wired up by the pattern feature).
	 */
	private renderDefToTexture(
		encoder: GPUCommandEncoder,
		defId: string,
		width: number,
		height: number,
	): GPUTexture | null {
		if (width <= 0 || height <= 0) return null;
		const doc = this.activeDocument;
		if (!doc) return null;
		const entry = doc.defs?.[defId];
		if (!entry) return null;
		const elementsMap =
			this.activeElementsMap ?? new Map(Object.entries(doc.objects));

		// Resolve the root elements that compose this def. Missing IDs are
		// skipped silently (defensive — defs should always reference live
		// objects, but a remote peer may briefly desync).
		const rootElements: AnyArtObject[] = [];
		for (const id of entry.rootElementIds) {
			const el = elementsMap.get(id);
			if (el) rootElements.push(el);
		}
		if (rootElements.length === 0) return null;

		// Compute the source rectangle in def-local world space (tile rectangle
		// for pattern defs, tight root-element bbox for vector-brush sources).
		const sourceBounds = this.computeDefSourceBounds(entry, elementsMap);
		if (!sourceBounds) return null;
		const { minX, minY, maxX, maxY, tile } = sourceBounds;
		const srcW = Math.max(1e-6, maxX - minX);
		const srcH = Math.max(1e-6, maxY - minY);
		const zoom = Math.min(width / srcW, height / srcH);
		if (!Number.isFinite(zoom) || zoom <= 0) return null;
		const cx = (minX + maxX) / 2;
		const cy = (minY + maxY) / 2;

		// Persistent texture (NOT from texturePool — DefRasterizer keeps it
		// alive across frames). Cleared to transparent so unpainted pixels
		// blend correctly when sampled by the pattern shader.
		const texture = this.device.createTexture({
			label: `Def Rasterize Texture (${defId})`,
			size: [width, height, 1],
			format: this.canvasFormat,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_DST,
		});

		// Pattern defs need seamless wrap so elements that straddle the tile
		// boundary appear on the opposite side. We achieve this by drawing
		// the element set into nine adjacent tile cells (center + 8
		// neighbors) and clipping to the tile rectangle via the bound
		// viewport. Each cell is rendered through its own viewport shifted
		// by a multiple of the tile size — this avoids cloning the element
		// graph or rebuilding the transforms buffer, which would be
		// significantly more invasive.
		//
		// Non-pattern defs (vector-brush sources) only draw the center cell
		// since they have no tiling semantics.
		const tileOffsets: Array<{ dx: number; dy: number }> = tile
			? [
					{ dx: 0, dy: 0 },
					{ dx: tile.width, dy: 0 },
					{ dx: -tile.width, dy: 0 },
					{ dx: 0, dy: tile.height },
					{ dx: 0, dy: -tile.height },
					{ dx: tile.width, dy: tile.height },
					{ dx: tile.width, dy: -tile.height },
					{ dx: -tile.width, dy: tile.height },
					{ dx: -tile.width, dy: -tile.height },
				]
			: [{ dx: 0, dy: 0 }];

		const emptyFilteredTextures = new Map<string, FilteredTextureInfo>();
		const savedViewport = this.viewportState.current;
		const savedViewportWidth = this.viewportState.width;
		const savedViewportHeight = this.viewportState.height;
		const savedViewportBounds = this.viewportState.bounds;
		this.viewportState.bounds = null;

		// Initial pipeline state mirrors the main pass so element dispatch
		// reuses the same shared bind groups.
		const renderCell = (
			passEncoder: GPURenderPassEncoder,
			entryBindGroup: GPUBindGroup,
			tempViewport: Viewport,
		) => {
			this.viewportState.current = tempViewport;
			this.viewportState.width = width;
			this.viewportState.height = height;
			this.viewportState.bounds = null;
			passEncoder.setPipeline(this.strokePipeline);
			passEncoder.setBindGroup(0, entryBindGroup);
			if (this.transformsBindGroup) {
				passEncoder.setBindGroup(1, this.transformsBindGroup);
			}
			passEncoder.setBindGroup(2, this.dummyGradientBindGroup);
			passEncoder.setBindGroup(3, this.dummyMaskBindGroup);
			this.renderElements(
				passEncoder,
				rootElements,
				emptyFilteredTextures,
				elementsMap,
				1.0,
				null,
				undefined,
				"offscreen",
			);
		};

		for (let i = 0; i < tileOffsets.length; i++) {
			const { dx, dy } = tileOffsets[i];
			// Shifting the camera by +dx/+dy makes content draw at -dx/-dy in
			// screen space, so to make the element appear at world (+dx,+dy)
			// we move the camera by (-dx,-dy).
			const tempViewport = {
				x: cx - dx,
				y: cy - dy,
				zoom,
				rotation: 0,
			} satisfies Viewport;
			const entryUniform = this.uniformScope.acquire(
				tempViewport,
				width,
				height,
			);
			this.pushViewportBinding(entryUniform);

			const passEncoder = encoder.beginRenderPass({
				label: `Def Rasterize Pass (${defId}) [${i === 0 ? "center" : `wrap ${dx},${dy}`}]`,
				colorAttachments: [
					{
						view: texture.createView(),
						clearValue: { r: 0, g: 0, b: 0, a: 0 },
						// First pass clears; subsequent passes load the previous
						// cells so the final texture is the union of all 9 draws.
						loadOp: i === 0 ? "clear" : "load",
						storeOp: "store",
					},
				],
			});

			renderCell(passEncoder, entryUniform.bindGroup, tempViewport);
			passEncoder.end();
			this.popViewportBinding();
		}

		this.viewportState.current = savedViewport;
		this.viewportState.width = savedViewportWidth;
		this.viewportState.height = savedViewportHeight;
		this.viewportState.bounds = savedViewportBounds;
		this.restoreViewportUniformsToGPU();

		return texture;
	}

	/**
	 * Cleanup resources
	 */
	private acquireBackdropBlitBuffer(): GPUBuffer {
		if (this.backdropBlitPool.index < this.backdropBlitPool.buffers.length) {
			return this.backdropBlitPool.buffers[this.backdropBlitPool.index++];
		}
		const buf = this.device.createBuffer({
			label: `Backdrop Blit Uniform Buffer [pool ${this.backdropBlitPool.buffers.length}]`,
			size: this.backdropBlitPool.f32.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		this.backdropBlitPool.buffers.push(buf);
		this.backdropBlitPool.index++;
		return buf;
	}

	public destroy(): void {
		this.postProcessIntermediate?.destroy();
		this.postProcessIntermediate = null;
		this.cache.destroy();
		this.compositeFrameCache.valid = false;
		this.exposureBindGroup = null;
		this.exposureBindGroupSourceView = null;
		this.exposureUniformBuffer.destroy();
		this.softProofPass.destroy();
		this.backdropCaptureManager.destroy();
		this.backdropEffectCoordinator.destroy();

		// Release this canvas's backdrop-composite drivers held by filter handlers.
		for (const handler of this.filterRenderer.getHandlers().values()) {
			handler.detachCanvas?.(this.canvasId);
		}
		this.mixStrokeRenderer?.destroy();
		this.mixStrokeRenderer = null;
		this.blurStrokeRenderer?.destroy();
		this.blurStrokeRenderer = null;
		this.brushRenderer.destroy();
		this.backdropDrivers = [];

		// Cleanup viewport manager (transforms buffer)
		this.viewportManager.destroy();

		// Cleanup per-pass uniform buffer pool
		this.uniformScope.destroy();
		this.brushArena.destroy();
		this.stampStore.destroy();

		// Cleanup sub-renderer pools
		this.clipMaskAtlas.destroy();
		this.exportClipMaskAtlas?.destroy();
		this.defRasterizer.destroy();
		this.frameDefRasterizer.destroy();
		this.composite.destroy();
		this.offscreen.destroy();
		this.washResults.destroy();
		this.texturePool.destroy();
		this.stripFrame.destroy();
		this.outlineViewRenderer?.destroy();
		this.outlineViewRenderer = null;
		for (const buf of this.backdropBlitPool.buffers) buf.destroy();
		this.backdropBlitPool.buffers.length = 0;
		this.artboardBackgroundsVertexBuffer?.destroy();
		this.artboardBackgroundsVertexBuffer = null;

		// Cleanup texture cache
		for (const texture of this.assetState.textureCache.values()) {
			texture.destroy();
		}
		this.assetState.textureCache.clear();

		// Cleanup gradient resources
		this.gradient.placeholderTexture.destroy();
		this.gradient.placeholderStorageBuffer.destroy();
		for (const entry of this.gradient.bufferPool) {
			entry.uniformBuffer.destroy();
			entry.stopsBuffer.destroy();
		}
		this.gradient.bufferPool.length = 0;

		this.cacheManager.clearAll();
	}
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
/** Full-bounds cached bakes may cover at most this many canvas surfaces. */
const FILTER_CACHE_FULL_BAKE_BUDGET_FACTOR = 4;
/** Bytes of filter bakes a frame re-bakes at a new density. A bake holds its
 *  whole filter chain's intermediates until the frame ends, so re-baking every
 *  element in one frame after a zoom overruns a tablet's memory. The rest keep
 *  their old density until a follow-up frame reaches them. */
const PROGRESSIVE_BAKE_BYTES_PER_FRAME = 32 * 1024 * 1024;

/**
 * How far past the view, in device px, a store with `marginPx` of margin can
 * reach: off the view by the drift a re-anchor keeps, plus half the size
 * round-up on each side and one texel for the world-grid snap.
 */
function storeReachPxOf(marginPx: number): number {
	if (marginPx <= 0) return 0;
	return (
		marginPx * (1 + STORE_ANCHOR_KEEP_FRACTION) + STORE_DIM_QUANTUM / 2 + 1
	);
}

// ---------------------------------------------------------------------------
// Clip mask helpers
// ---------------------------------------------------------------------------

/**
 * Build a hash from group appearance filters and their sub-filters
 * so that any parameter change (color, size, offset, etc.) produces
 * a different cache key for the temp path used in group rendering.
 */
function hashGroupAppearanceFingerprint(
	appearances: Filter[],
	groupFilters: Filter[] | undefined,
): number {
	let h = 0;

	// Hash each appearance's params (covers strokeColor, fill, brushSettings)
	for (const app of appearances) {
		h = (h * 31 + app.opacity * 1000) | 0;
		hashJson(app.paramData.params);

		// Hash sub-filter params (PathOffset offset value, etc.)
		for (const sf of app.subFilters ?? []) {
			if (sf.enabled === false) continue;
			hashJson(sf.paramData.params);
		}
	}

	// Hash top-level pre-filter params (zigzag, etc.)
	for (const f of groupFilters ?? []) {
		if (
			f.processor === "fill" ||
			f.processor === "stroke" ||
			f.processor === "content" ||
			f.enabled === false
		)
			continue;
		hashJson(f.paramData.params);
	}

	return h;

	function hashJson(obj: unknown): void {
		const json = JSON.stringify(obj);
		for (let i = 0; i < json.length; i++) {
			h = (h * 31 + json.charCodeAt(i)) | 0 | 0;
		}
	}
}

/** Shared inputs for the world-bounds walk both mask collectors perform. */
interface WorldBoundsContext {
	elementsMap: Map<string, AnyArtObject>;
	localBoundsCache?: LocalBoundsCache;
	parentGroupMap?: ReadonlyMap<string, string>;
	/** The chain an element's ancestors place it under, when already known. */
	ancestorMatrixOf?: (elementId: string) => ElementTransform | null;
}

/** An element whose `ArtObject.mask` needs a mask texture this frame. */
interface ObjectMaskEntry {
	ownerId: string;
	/** Root elements of the mask content, in draw order. */
	sources: AnyArtObject[];
	/** World-space bounds of the masked element. */
	ownerBounds: BoundingBox;
	inverted: boolean;
}

/**
 * Walk elementsMap and collect all Groups that have a clipPathId set.
 * Returns one entry per clip group (multiple groups may share a clipPathId).
 */
function collectClipGroups(
	ctx: WorldBoundsContext,
	candidates: readonly Group[],
	viewportBounds: BoundingBox | null,
	/** Report where the group actually paints, when that exceeds its element
	 *  bounds (a group filter's expansion margin, a 3D solid's projection), so a
	 *  group whose effect spills into view is not culled by its flat bounds. */
	expandToRenderedExtent?: (
		element: AnyArtObject,
		union: (bounds: BoundingBox) => void,
	) => void,
): ClipGroupEntry[] {
	const { elementsMap } = ctx;
	const parentGroupMap = resolveParentGroupMap(ctx);

	// Effective mask key per clip group: own clip path intersected with the
	// nearest enclosing clip group's effective mask, recursively.
	const maskKeys = new Map<string, string>();
	const effectiveMaskKey = (group: Group): string => {
		const cached = maskKeys.get(group.id);
		if (cached) return cached;
		const parent = enclosingClipGroup(group.id, elementsMap, parentGroupMap);
		const key = clipMaskKey(
			group.clipPathId!,
			parent ? effectiveMaskKey(parent) : undefined,
		);
		maskKeys.set(group.id, key);
		return key;
	};

	const groups: ClipGroupEntry[] = [];
	for (const element of candidates) {
		const clipPath = elementsMap.get(element.clipPathId!);
		if (!clipPath) continue;

		const groupBounds = computeWorldBounds(element, ctx, parentGroupMap);

		// Cull against the rendered extent (flat bounds unioned with any filter
		// spread), not the flat bounds, or a group whose effect reaches into view
		// while its geometry sits just off-screen would be dropped. The atlas
		// layer is still sized to the clip region (groupBounds) below.
		let cullBounds: BoundingBox = groupBounds;
		expandToRenderedExtent?.(element, (b) => {
			cullBounds = unionBounds(cullBounds, b);
		});

		// Skip clip groups entirely outside the viewport to avoid
		// allocating atlas layers for invisible masks.
		if (viewportBounds && !boundsIntersect(cullBounds, viewportBounds)) {
			continue;
		}

		const parent = enclosingClipGroup(element.id, elementsMap, parentGroupMap);
		groups.push({
			groupId: element.id,
			clipPathId: element.clipPathId!,
			clipPath,
			groupBounds,
			maskKey: effectiveMaskKey(element),
			parentMaskKey: parent ? effectiveMaskKey(parent) : undefined,
		});
	}
	return groups;
}

/** The nearest ancestor group that carries a clip path, if any. */
function enclosingClipGroup(
	elementId: string,
	elementsMap: Map<string, AnyArtObject>,
	parentGroupMap: ReadonlyMap<string, string>,
): Group | null {
	let parentId = parentGroupMap.get(elementId);
	while (parentId != null) {
		const parent = elementsMap.get(parentId);
		if (parent && isGroup(parent) && parent.clipPathId != null) return parent;
		parentId = parentGroupMap.get(parentId);
	}
	return null;
}

/**
 * Walk elementsMap and collect every element carrying an enabled
 * `ArtObject.mask` with at least one surviving source.
 *
 * An enabled mask with no resolvable sources is deliberately NOT collected:
 * without a mask texture the element renders unmasked, which reads as "the
 * mask does nothing" rather than "everything disappeared". A freshly added,
 * still-empty mask is exactly that case.
 */
function collectObjectMasks(
	ctx: WorldBoundsContext,
	viewportBounds: BoundingBox | null,
	/** Report where the owner actually paints, when that exceeds its element
	 *  bounds (a 3D solid's projection, a filter's expansion margin). */
	expandToRenderedExtent?: (
		element: AnyArtObject,
		union: (bounds: BoundingBox) => void,
	) => void,
): ObjectMaskEntry[] {
	const { elementsMap } = ctx;
	const parentGroupMap = resolveParentGroupMap(ctx);

	const masks: ObjectMaskEntry[] = [];
	for (const [, element] of elementsMap) {
		const mask = element.mask;
		if (!mask || mask.enabled === false) continue;

		const sources: AnyArtObject[] = [];
		for (const id of mask.elementIds) {
			const source = elementsMap.get(id);
			if (source) sources.push(source);
		}
		if (sources.length === 0) continue;

		// Everything outside the mask texture reads as uncovered, so the texture
		// has to span everywhere the owner puts pixels — and no further, since
		// that is the only place a mask changes anything. Content reaching past
		// the owner is cropped here rather than enlarging the texture: past a
		// size limit the atlas falls back to clipping against the viewport, and
		// then the owner itself gets cut and vanishes where the mask stops.
		//
		// The owner's element bounds are its flat footprint, which a 3D solid
		// paints well beyond, so its rendered extent is unioned in.
		let ownerBounds = computeWorldBounds(element, ctx, parentGroupMap);
		expandToRenderedExtent?.(element, (b) => {
			ownerBounds = unionBounds(ownerBounds, b);
		});

		if (viewportBounds && !boundsIntersect(ownerBounds, viewportBounds)) {
			continue;
		}

		masks.push({
			ownerId: element.id,
			sources,
			ownerBounds,
			inverted: mask.inverted === true,
		});
	}
	return masks;
}

/** Reuse the cached child→parent map when available, otherwise build one. */
function resolveParentGroupMap(
	ctx: WorldBoundsContext,
): ReadonlyMap<string, string> {
	if (ctx.parentGroupMap && ctx.parentGroupMap.size > 0) {
		return ctx.parentGroupMap;
	}
	return buildParentGroupMap(ctx.elementsMap);
}

/**
 * Every element drawn while building the object masks: each mask's roots plus
 * everything nested under them. Rendering these is a side effect of building
 * the mask, so anything the draw registered for later compositing has to be
 * undone with this set.
 */
function collectMaskContentIds(
	objectMasks: ObjectMaskEntry[],
	elementsMap: Map<string, AnyArtObject>,
): Set<string> {
	const collected = new Set<string>();
	const stack = objectMasks.flatMap((entry) =>
		entry.sources.map((source) => source.id),
	);

	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (collected.has(id)) continue;
		const element = elementsMap.get(id);
		if (!element) continue;
		collected.add(id);
		for (const childId of getContainerChildIds(element) ?? []) {
			stack.push(childId);
		}
		// A mask's content can itself carry a mask, and drawing the outer one
		// draws the inner one too. Missing that edge leaves the nested content
		// registered, so a solid two masks deep composites onto the document.
		for (const nestedId of element.mask?.elementIds ?? []) {
			stack.push(nestedId);
		}
	}

	return collected;
}

/** Box of the given size around a center point. */
function centeredBounds(
	centerX: number,
	centerY: number,
	width: number,
	height: number,
): BoundingBox {
	const halfW = width / 2;
	const halfH = height / 2;
	return {
		minX: centerX - halfW,
		minY: centerY - halfH,
		maxX: centerX + halfW,
		maxY: centerY + halfH,
		width,
		height,
	};
}

/** A read reach as a distance the planner can widen by. A reach that is not
 *  a finite distance, from a filter's out-of-range params, covers the whole
 *  region the read can reach. */
function readReachWithin(reach: number, region: BoundingBox): number {
	return Number.isFinite(reach)
		? Math.max(reach, 0)
		: Math.hypot(region.width, region.height);
}

/** Smallest box containing both. */
function unionBounds(a: BoundingBox, b: BoundingBox): BoundingBox {
	const minX = Math.min(a.minX, b.minX);
	const minY = Math.min(a.minY, b.minY);
	const maxX = Math.max(a.maxX, b.maxX);
	const maxY = Math.max(a.maxY, b.maxY);
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Element bounds with every ancestor transform composed in, i.e. world space. */
function computeWorldBounds(
	element: AnyArtObject,
	ctx: WorldBoundsContext,
	parentGroupMap: ReadonlyMap<string, string>,
): BoundingBox {
	return planBoundsOf(
		element,
		ctx.elementsMap,
		null,
		ctx.localBoundsCache,
		ctx.ancestorMatrixOf?.(element.id) ??
			composeAncestorMatrix(element, ctx.elementsMap, parentGroupMap),
	);
}

/**
 * Build a mapping from element ID → clip mask layer info.
 *
 * A clip group that draws inline hands its effective mask to its child and
 * to that child's non-clip descendants; nested clip groups (sub-groups that
 * have their own clipPathId) stop the recursion and get their own
 * assignment. Every other clip group composites offscreen and masks that
 * bake once, so its children carry no mask of their own.
 *
 * Layer indices are assigned via insertion-order deduplication of clipPathId,
 * matching the order used by ClipMaskAtlas.preRender().
 */
function buildMaskAssignment(
	clipGroups: ClipGroupEntry[],
	objectMasks: ObjectMaskEntry[],
	elementsMap: Map<string, AnyArtObject>,
	atlas: ClipMaskAtlas,
	drawsViaTexture: (element: AnyArtObject) => boolean,
	dependsOnBackdrop: (element: AnyArtObject) => boolean,
	countPathDraws: (path: Path) => number,
	filterPlanIds: ReadonlySet<string>,
	editingScopeId: string | undefined,
	parentGroupMap: ReadonlyMap<string, string>,
): {
	assignment: Map<string, AssignedMask>;
	maskApplicationPlans: Map<string, MaskApplicationPlan>;
	masksByKey: Map<string, AssignedMask>;
	inlineClipGroupIds: Set<string>;
} {
	const assignment = new Map<string, AssignedMask>();
	const maskApplicationPlans = new Map<string, MaskApplicationPlan>();
	const masksByKey = new Map<string, AssignedMask>();
	const inlineClipGroupIds = new Set<string>();
	const maskStacks = new Map<string, PlannedMask[]>();
	const clipGroupIds = new Set(clipGroups.map((entry) => entry.groupId));
	const objectMaskOwnerIds = new Set(objectMasks.map((entry) => entry.ownerId));

	const groupPlanOf = (element: Group): GroupCompositionPlan =>
		planGroupComposition({
			hasOwnMask: objectMaskOwnerIds.has(element.id),
			hasOwnClip: clipGroupIds.has(element.id),
			hasOpacity: (element.opacity ?? 1) !== 1,
			hasFilter: filterPlanIds.has(element.id),
			isIsolated: element.isolated === true,
			isKnockout: isKnockoutGroup(element),
			dependsOnBackdrop: dependsOnBackdrop(element),
		});

	// A group draws its children inline when nothing composites it as one
	// layer: a normal-blended passthrough group, or an inline clip group.
	// Its children then keep their own inline masks and blend against the
	// document like resvg does. A baked group is composited whole, so the
	// masks go into that bake and its children carry none.
	const isInlineContainer = (element: Group): boolean =>
		(groupPlanOf(element).kind === "passthrough" &&
			hasNormalBlending(element)) ||
		inlineClipGroupIds.has(element.id);
	const drawsChildrenInline = (element: Group): boolean =>
		isInlineContainer(element) &&
		!filterPlanIds.has(element.id) &&
		!drawsViaTexture(element);

	const sortedClipGroups = [...clipGroups].sort(
		(a, b) =>
			getGroupDepth(a.groupId, parentGroupMap) -
			getGroupDepth(b.groupId, parentGroupMap),
	);
	for (const entry of sortedClipGroups) {
		const key = entry.maskKey;
		const maskEntry = atlas.getMaskEntry(key);
		if (!maskEntry) continue;
		masksByKey.set(key, maskEntry);

		const group = elementsMap.get(entry.groupId);
		if (!group || !isGroup(group)) continue;
		const groupPlan = groupPlanOf(group);
		const clipOnly =
			groupPlan.kind === "isolated" &&
			groupPlan.reasons.every((reason) => reason === "clip");
		// The fragment shader multiplies the mask into each draw on its own,
		// so where two draws overlap on the mask's partial-coverage edge the
		// lower one shows through the upper one. Inline drawing is therefore
		// reserved for a single normal-blended draw; every other clip-only
		// group composites as one layer and takes its mask once, so its
		// children must draw into that layer unmasked. The group being edited
		// stays off the inline path too: editing shows its children unclipped,
		// and the scope pass redraws them from their own slots.
		const inline =
			clipOnly &&
			group.id !== editingScopeId &&
			hasNormalBlending(group) &&
			hasSingleClippedDraw(group, elementsMap, countPathDraws);
		if (inline) inlineClipGroupIds.add(group.id);
		if (clipOnly && !inline) continue;
		// The effective mask already carries every enclosing clip, so the
		// children need just this one — which keeps them on the inline path.
		// The group itself keeps the inherited stack for the offscreen fallback.
		const stack = [plannedMask(key, maskEntry)];
		for (const childId of group.childIds) {
			if (childId === group.clipPathId) continue;
			assignMaskStackRecursive(
				childId,
				stack,
				elementsMap,
				maskStacks,
				drawsChildrenInline,
			);
		}
	}

	for (const entry of objectMasks) {
		const key = objectMaskKey(entry.ownerId);
		const maskEntry = atlas.getMaskEntry(key);
		if (!maskEntry) continue;
		const owner = elementsMap.get(entry.ownerId);
		if (!owner) continue;

		const assigned = { ...maskEntry, inverted: entry.inverted };
		masksByKey.set(key, assigned);
		maskStacks.set(entry.ownerId, [
			...(maskStacks.get(entry.ownerId) ?? []),
			plannedMask(key, assigned),
		]);
	}

	for (const [elementId, masks] of maskStacks) {
		const element = elementsMap.get(elementId);
		if (!element) continue;
		const groupPlan = isGroup(element) ? groupPlanOf(element) : undefined;
		const inlineContainer = isGroup(element) && isInlineContainer(element);
		const plan = planMaskApplication({
			node: isGroup(element) ? "subtree" : "leaf",
			masks,
			outputPlacement: dependsOnBackdrop(element) ? "world-quad" : "world-aabb",
			hasPostFilter: filterPlanIds.has(element.id),
			requiresSubtreeBoundary:
				drawsViaTexture(element) ||
				(!inlineContainer &&
					groupPlan != null &&
					groupPlanRequiresSurface(groupPlan)),
			inlineContainer,
		});
		maskApplicationPlans.set(elementId, plan);
		if (plan.kind !== "inline-leaf") continue;
		const maskEntry = masksByKey.get(plan.mask.key);
		if (maskEntry) assignment.set(elementId, maskEntry);
	}

	return {
		assignment,
		maskApplicationPlans,
		masksByKey,
		inlineClipGroupIds,
	};
}

/** Whether a clip group issues at most one draw: no group appearance and a
 *  single child that is an image or a path with at most one drawable
 *  appearance, so nothing can overlap on the mask's partial-coverage edge.
 *  A child group may issue any number of draws, so it never qualifies. */
function hasSingleClippedDraw(
	group: Group,
	elementsMap: Map<string, AnyArtObject>,
	countPathDraws: (path: Path) => number,
): boolean {
	if (hasGroupAppearances(group) || hasGroupPathUnion(group)) return false;
	const childIds = group.childIds.filter((id) => id !== group.clipPathId);
	if (childIds.length !== 1) return false;
	const child = elementsMap.get(childIds[0]);
	if (!child) return false;
	if (child.type === "image") return true;
	return child.type === "path" && countPathDraws(child) <= 1;
}

function plannedMask(key: string, mask: AssignedMask): PlannedMask {
	return {
		key,
		coverage: {
			kind: "world-aabb",
			bounds: mask.bounds,
			uvRect: FULL_BLIT_UV_RECT,
		},
		inverted: mask.inverted ?? false,
	};
}

function getGroupDepth(
	elementId: string,
	parentGroupMap: ReadonlyMap<string, string>,
): number {
	let depth = 0;
	let parentId = parentGroupMap.get(elementId);
	while (parentId != null) {
		depth++;
		parentId = parentGroupMap.get(parentId);
	}
	return depth;
}

/** Assign an inherited stack through the groups that draw their children
 *  inline, without crossing a nested clip. */
function assignMaskStackRecursive(
	elementId: string,
	stack: readonly PlannedMask[],
	elementsMap: Map<string, AnyArtObject>,
	maskStacks: Map<string, PlannedMask[]>,
	drawsChildrenInline: (group: Group) => boolean,
): void {
	maskStacks.set(elementId, [...stack]);
	const element = elementsMap.get(elementId);
	if (!element || !isGroup(element) || element.clipPathId != null) return;
	if (!drawsChildrenInline(element)) return;

	for (const childId of element.childIds) {
		assignMaskStackRecursive(
			childId,
			stack,
			elementsMap,
			maskStacks,
			drawsChildrenInline,
		);
	}
}

/**
 * Walk the resolved elementsMap and collect every PatternFill `defId` that's
 * referenced by a visible element's fill or stroke. Empty `defId`s (the
 * "pattern selected but no def picked" sentinel) are filtered out so the
 * rasterizer doesn't waste a pass on them.
 *
 * Used by CanvasLayer.render as a pre-pass before the main render pass so
 * pattern textures are warm by the time the gradient renderer asks for them.
 */
/** The paths text elements are bound to as axes. Those paths are guides. */
function collectTextAxisPathIds(
	objects: Document["objects"],
): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const obj of Object.values(objects)) {
		if (obj?.type === "text" && obj.axisBinding) {
			ids.add(obj.axisBinding.pathObjectId);
		}
	}
	return ids;
}

function groupHasOwnMask(group: Group): boolean {
	return (
		group.mask != null &&
		group.mask.enabled !== false &&
		group.mask.elementIds.length > 0
	);
}

/** The groups that composite as one layer for a reason the document alone
 *  decides: their own mask, clip path, opacity or isolation. */
function collectIsolatingGroups(
	elementsMap: Map<string, AnyArtObject>,
): Group[] {
	return [...elementsMap.values()].filter(
		(element): element is Group =>
			isGroup(element) &&
			(groupHasOwnMask(element) ||
				element.clipPathId != null ||
				(element.opacity ?? 1) !== 1 ||
				element.isolated === true ||
				isKnockoutGroup(element)),
	);
}

function collectPatternDefIdsInUse(
	elementsMap: Map<string, AnyArtObject>,
	filterRenderer: FilterRenderer,
): Set<string> {
	const out = new Set<string>();
	for (const element of elementsMap.values()) {
		// Path fill / shape fill.
		if (element.type === "path" || element.type === "compound-path") {
			const fill = (element as { fill?: { type?: string; defId?: string } })
				.fill;
			if (fill?.type === "pattern" && fill.defId) out.add(fill.defId);
		}
		// Path/text stroke + appearance filters carry the StrokePattern.
		const filters = (element as { filters?: ReadonlyArray<unknown> }).filters;
		if (Array.isArray(filters)) {
			for (const f of filters) {
				const filter = f as {
					processor?: string;
					paramData?: {
						params?: {
							strokeColor?: {
								type?: string;
								pattern?: { defId?: string };
							};
							fill?: { type?: string; defId?: string };
						};
					};
				};
				if (filter.processor === "stroke") {
					const sc = filter.paramData?.params?.strokeColor;
					if (sc?.type === "stroke-pattern" && sc.pattern?.defId) {
						out.add(sc.pattern.defId);
					}
				}
				if (filter.processor === "fill") {
					const fc = filter.paramData?.params?.fill;
					if (fc?.type === "pattern" && fc.defId) out.add(fc.defId);
				}
				// Def ids referenced by a filter's own params (e.g. an extrude3d
				// material's surface pattern) — resolved via the handler, so the
				// collector names no specific processor.
				const referenced = filterRenderer
					.getHandler((f as Filter).processor)
					?.collectReferencedDefIds?.(f as Filter);
				if (referenced) for (const id of referenced) out.add(id);
			}
		}
	}
	return out;
}

/**
 * Walk the resolved elementsMap and collect every def id referenced as a brush
 * source by an element's stroke appearances. Only the slots the renderer
 * resolves through the BrushTextureStore are collected: the image tip's own
 * source and the grain source. Variant/start/end def sources would have to
 * join the rgba8unorm scatter texture array, which the canvas-format def
 * textures are not copy-compatible with, and ribbons sample file sources only;
 * those slots fall back to built-in textures, so rasterizing their defs would
 * be wasted work.
 *
 * Used by CanvasLayer.render as a pre-pass before the main render pass so
 * brush def textures are warm by the time the stamp pipeline binds them.
 */
function collectBrushDefIdsInUse(
	elementsMap: Map<string, AnyArtObject>,
): Set<string> {
	const out = new Set<string>();
	for (const element of elementsMap.values()) {
		const filters = (element as { filters?: ReadonlyArray<unknown> }).filters;
		if (!Array.isArray(filters)) continue;
		for (const f of filters) {
			const filter = f as {
				processor?: string;
				paramData?: { params?: { brushSettings?: BrushSettings } };
			};
			if (filter.processor !== "stroke") continue;
			const settings = filter.paramData?.params?.brushSettings;
			const tipSource =
				settings?.tip?.kind === "image" ? settings.tip.sources[0] : undefined;
			for (const source of [tipSource, settings?.grain?.source]) {
				if (source?.kind === "def") out.add(source.defId);
			}
		}
	}
	return out;
}

function setsIntersect(
	a: ReadonlySet<string>,
	b: ReadonlySet<string>,
): boolean {
	if (b.size === 0 || a.size === 0) return false;
	const [small, large] = a.size <= b.size ? [a, b] : [b, a];
	for (const value of small) if (large.has(value)) return true;
	return false;
}

function bytesPerTexel(format: GPUTextureFormat): number {
	return format.includes("32float") ? 16 : format.includes("16float") ? 8 : 4;
}

/** Whether an element or any descendant is a 3D reference scene. Their
 *  texture updates arrive from the three.js runtime without any element
 *  delta or paint-hash change, so a cached bake could serve a stale scene. */
function subtreeContainsScene3D(
	element: AnyArtObject,
	elementsMap: Map<string, AnyArtObject>,
): boolean {
	if (element.type === "scene3d") return true;
	if (!isGroup(element)) return false;
	return element.childIds.some((childId) => {
		const child = elementsMap.get(childId);
		return child != null && subtreeContainsScene3D(child, elementsMap);
	});
}

/** Whether a bake ran at `density`, apart from the rounding of the texel
 *  size its zoom was derived from. */
function matchesDensity(zoom: number, density: number): boolean {
	return Math.abs(zoom - density) <= density * 1e-6;
}

/**
 * Rebuild a FilteredTextureInfo from a cached filtered bake. Source and output
 * share the borrowed cache texture — borrowed refs are skipped by frame
 * release and by post-mask replacement, so the cached texture survives.
 */
function buildCachedFilteredTextureInfo(
	entry: FilteredElementCacheEntry,
	fp: ElementFilterPlan,
): FilteredTextureInfo {
	const ref = createBorrowedTextureRef(entry.texture, "appearance-cache");
	const placement = {
		kind: "world-aabb" as const,
		bounds: entry.bounds,
		uvRect: entry.uvRect,
	};
	const semantics = {
		role: "color" as const,
		alphaMode: "premultiplied" as const,
		opacityState: "intrinsic" as const,
	};
	return {
		source: createRenderSurface(ref, placement, semantics),
		output: createRenderSurface(ref, placement, semantics),
		elementBounds: fp.bounds,
		textureBounds: fp.textureBounds,
		...(fp.underlay ? { underlay: true as const } : {}),
	};
}

function buildCachedMaskedTextureInfo(
	entry: FilteredElementCacheEntry,
	bounds: WorldBBox,
): FilteredTextureInfo {
	const ref = createBorrowedTextureRef(entry.texture, "appearance-cache");
	const placement = {
		kind: "world-aabb" as const,
		bounds: entry.bounds,
		uvRect: entry.uvRect,
	};
	const semantics = {
		role: "color" as const,
		alphaMode: "premultiplied" as const,
		opacityState: "intrinsic" as const,
	};
	return {
		source: createRenderSurface(ref, placement, semantics),
		output: createRenderSurface(ref, placement, semantics),
		elementBounds: bounds,
		textureBounds: bounds,
	};
}

/** Texels per world px that a baked surface holds along its width. */
function surfaceDensity(surface: RenderSurface): number {
	const { bounds, uvRect } = surface.placement;
	return (
		(surface.texture.texture.width * (uvRect.maxU - uvRect.minU)) / bounds.width
	);
}

/**
 * The region a frame that fills the store leaves complete: `baked` grown to
 * the store's edge on the first side where it falls short, or the store when
 * it reaches every edge. One side at a time keeps both the baked region and
 * what the frame draws a rectangle.
 */
function nextStoreFillTarget(
	store: BoundingBox,
	baked: BoundingBox,
	eps: number,
): BoundingBox {
	const grown = boundsIntersectionBox(baked, store);
	if (!grown) return store;
	if (grown.minX > store.minX + eps) grown.minX = store.minX;
	else if (grown.maxX < store.maxX - eps) grown.maxX = store.maxX;
	else if (grown.maxY < store.maxY - eps) grown.maxY = store.maxY;
	else if (grown.minY > store.minY + eps) grown.minY = store.minY;
	else return store;
	grown.width = grown.maxX - grown.minX;
	grown.height = grown.maxY - grown.minY;
	return grown;
}

/**
 * Whether every transient is a normally blended path drawn above its layer,
 * as a pen or brush preview is. Such transients parent nothing, are nobody's
 * child and leave whether the frame composites unchanged, so the document's
 * own plan and transforms hold beneath them.
 */
function drawAboveTheirLayers(
	transients: ReadonlyMap<string, TransientElementEntry>,
): boolean {
	for (const { element, topLevel } of transients.values()) {
		if (topLevel === false || !isPath(element) || !hasNormalBlending(element)) {
			return false;
		}
	}
	return true;
}

/**
 * Texel rect of `frame` that world `bounds` lands on, grown by a texel of
 * slack and clamped to `maxWidth` x `maxHeight`. Null when nothing of it is
 * inside. A rotated frame takes the whole rect: its bounds do not map to an
 * axis-aligned one.
 */
function blendCaptureRect(
	bounds: BoundingBox,
	frame: RasterFrame,
	maxWidth: number,
	maxHeight: number,
): { x: number; y: number; width: number; height: number } | null {
	if (frame.viewport.rotation) {
		return { x: 0, y: 0, width: maxWidth, height: maxHeight };
	}
	const topLeft = worldToScreen(
		bounds.minX,
		bounds.maxY,
		frame.viewport,
		frame.width,
		frame.height,
	);
	const bottomRight = worldToScreen(
		bounds.maxX,
		bounds.minY,
		frame.viewport,
		frame.width,
		frame.height,
	);
	const x0 = Math.max(0, Math.floor(topLeft.x) - 1);
	const y0 = Math.max(0, Math.floor(topLeft.y) - 1);
	const x1 = Math.min(maxWidth, Math.ceil(bottomRight.x) + 1);
	const y1 = Math.min(maxHeight, Math.ceil(bottomRight.y) + 1);
	if (x1 <= x0 || y1 <= y0) return null;
	return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Decode one texel of a composite frame texture to 0..1 channels. Null for
 *  a format a canvas is never configured with. */
function decodeCompositeTexel(
	format: GPUTextureFormat,
	texel: ArrayBuffer,
): RawRGBA | null {
	if (format === "rgba16float") {
		const [r, g, b, a] = new Float16Array(texel);
		return {
			r: Math.min(1, Math.max(0, r)),
			g: Math.min(1, Math.max(0, g)),
			b: Math.min(1, Math.max(0, b)),
			a: Math.min(1, Math.max(0, a)),
		};
	}
	if (format !== "bgra8unorm" && format !== "rgba8unorm") return null;
	const bytes = new Uint8Array(texel);
	const [r, b] =
		format === "bgra8unorm" ? [bytes[2], bytes[0]] : [bytes[0], bytes[2]];
	return { r: r / 255, g: bytes[1] / 255, b: b / 255, a: bytes[3] / 255 };
}

import type { SoftProofLutResult } from "../color/types";
import { resolveElementsMapAppearance } from "../document/appearancePresets";
import { planBoundsOf } from "../document/elementGeometry/filteredBounds";
import { collectLayersInDrawOrder } from "../document/layerTree";
import {
	type DestroyedTextureRelease,
	releaseDestroyedTexturesPromptly,
} from "../infra/webkitTextureRelease";
import type { Scene3DServiceApi } from "../scene3d/types";
import {
	type AnyArtObject,
	type Artboard,
	type BoundingBox,
	type Document,
	type ElementTransform,
	type Filter,
	getArtboardBounds,
	isGroup,
	type RawRGBA,
	type Viewport,
} from "../schema";
import {
	buildDocumentTextResolver,
	type TextDocumentResolver,
	TextLayoutEngine,
	TextRenderer,
} from "../typography";
import type { FontManager } from "../typography/fonts/FontManager";
import type { LocalBBox, WorldBBox } from "../utils/geometry/primitives/box";
import { composeAncestorMatrix } from "../utils/geometry/space/coordinates";
import { awaitWithFramePump, compileShaderModule } from "../utils/wgpu-utils";
import type { CanvasTarget, RenderCanvas } from "./CanvasTarget";
import {
	DEFAULT_GPU_CACHE_BUDGET_BYTES,
	filteredElementBudgetBytes,
	imageTextureBudgetBytes,
	splitGpuCacheBudget,
} from "./canvas/00_gpu/gpuCacheBudget";
import {
	createViewportStructuredView,
	SharedBindLayouts,
} from "./canvas/00_gpu/SharedBindLayouts";
import { CanvasTargetCaches } from "./canvas/01_caches/CanvasTargetCaches";
import {
	createDocumentCacheRegistry,
	type DocumentCacheRegistry,
	type DocumentCaches,
} from "./canvas/01_caches/DocumentCaches";
import { ImageTextureStore } from "./canvas/01_caches/ImageTextureStore";
import {
	flushMixStrokeResults,
	trimIdleMixStrokeResults,
} from "./canvas/01_caches/mixStrokeResults";
import { Scene3DTextureCache } from "./canvas/01_caches/Scene3DTextureCache";
import { mapChildrenToParents } from "./canvas/01_caches/TransformTable";
import { createBlitPipelines } from "./canvas/02_primitives/blit";
import { BrushTextureStore } from "./canvas/02_primitives/brush/BrushTextureStore";
import type { RegisterableFilterHandler } from "./canvas/02_primitives/FilterRenderer";
import {
	type Filter2DHandler,
	FilterRenderer,
} from "./canvas/02_primitives/FilterRenderer";
import { createPathPipelines } from "./canvas/03_elements/drawPath";
import { createPaintResources } from "./canvas/03_elements/paintBindGroup";
import { collectUsedDefIds } from "./canvas/04_scene/bakeDefs";
import { expandByFilters } from "./canvas/04_scene/bakeFilters";
import type { SceneRenderOptions } from "./canvas/04_scene/ongoingSceneRender";
import {
	type PlacedScenePlan,
	planKeptPictures,
} from "./canvas/04_scene/planKeptPictures";
import {
	planScene,
	resolveDocumentPlanStructure,
	resolveTransientPlan,
} from "./canvas/04_scene/planScene";
import {
	collectLiveGeometryIds,
	SceneRenderer,
	type SceneRendererOptions,
} from "./canvas/04_scene/SceneRenderer";
import { CanvasTargetPresenter } from "./canvas/05_canvas/CanvasTargetPresenter";
import {
	applyExposure,
	createStoreOutputPipelines,
	type StoreOutputPipelines,
} from "./canvas/05_canvas/drawStoreToCanvas";
import type { ExternalSourceProvider } from "./ExternalSourceProvider";
import { AppearanceFilterHandler } from "./filters/AppearanceFilter/AppearanceFilter";
import { BlurFilterHandler } from "./filters/BlurFilter/BlurFilter";
import { ClipToShapeFilterHandler } from "./filters/ClipToShapeFilter/ClipToShapeFilter";
import { ConvertToShapeFilterHandler } from "./filters/ConvertToShapeFilter/ConvertToShapeFilter";
import { DropShadowFilterHandler } from "./filters/DropShadowFilter/DropShadowFilter";
import { Extrude3DFilterHandler } from "./filters/Extrude3DFilter/Extrude3DFilter";
import { FrostGlassFilterHandler } from "./filters/FrostGlassFilter/FrostGlassFilter";
import { HKBloomFilterHandler } from "./filters/HKBloomFilter/HKBloomFilter";
import { HKBlushStrokeFilterHandler } from "./filters/HKBlushStrokeFilter/HKBlushStrokeFilter";
import { HKChromaticAberrationFilterHandler } from "./filters/HKChromaticAberrationFilter/HKChromaticAberrationFilter";
import { HKColorReplacementFilterHandler } from "./filters/HKColorReplacementFilter/HKColorReplacementFilter";
import { HKComicToneFilterHandler } from "./filters/HKComicToneFilter/HKComicToneFilter";
import { HKDirectionalBlurFilterHandler } from "./filters/HKDirectionalBlurFilter/HKDirectionalBlurFilter";
import { HKFluidFilterHandler } from "./filters/HKFluidFilter/HKFluidFilter";
import { HKGlitchFilterHandler } from "./filters/HKGlitchFilter/HKGlitchFilter";
import { HKGradientMapFilterHandler } from "./filters/HKGradientMapFilter/HKGradientMapFilter";
import { HKHalftoneFilterHandler } from "./filters/HKHalftoneFilter/HKHalftoneFilter";
import { HKHuskyFilterHandler } from "./filters/HKHuskyFilter/HKHuskyFilter";
import { HKInnerGlowFilterHandler } from "./filters/HKInnerGlowFilter/HKInnerGlowFilter";
import { HKKaleidoscopeFilterHandler } from "./filters/HKKaleidoscopeFilter/HKKaleidoscopeFilter";
import { HKKirakiraFilterHandler } from "./filters/HKKirakiraFilter/HKKirakiraFilter";
import { HKOutlineFilterHandler } from "./filters/HKOutlineFilter/HKOutlineFilter";
import { HKPaperV2FilterHandler } from "./filters/HKPaperV2Filter/HKPaperV2Filter";
import { HKPixelSortFilterHandler } from "./filters/HKPixelSortFilter/HKPixelSortFilter";
import { HKPosterizationFilterHandler } from "./filters/HKPosterizationFilter/HKPosterizationFilter";
import { HKRadialRotDirFilterHandler } from "./filters/HKRadialRotDirFilter/HKRadialRotDirFilter";
import { HKSelectiveCorrectionFilterHandler } from "./filters/HKSelectiveCorrectionFilter/HKSelectiveCorrectionFilter";
import { HKSmearFilterHandler } from "./filters/HKSmearFilter/HKSmearFilter";
import { HKSprayingFilterHandler } from "./filters/HKSprayingFilter/HKSprayingFilter";
import { HKTurbulenceFilterHandler } from "./filters/HKTurbulenceFilter/HKTurbulenceFilter";
import { HKVhsInterlaceFilterHandler } from "./filters/HKVhsInterlaceFilter/HKVhsInterlaceFilter";
import { HKWaveFilterHandler } from "./filters/HKWaveFilter/HKWaveFilter";
import { NoiseFilterHandler } from "./filters/NoiseFilter/NoiseFilter";
import { PathOffsetFilterHandler } from "./filters/PathOffsetFilter/PathOffsetFilter";
import { PathUnionFilterHandler } from "./filters/PathUnionFilter/PathUnionFilter";
import { PixelateFilterHandler } from "./filters/PixelateFilter/PixelateFilter";
import { PuckerBloatFilterHandler } from "./filters/PuckerBloatFilter/PuckerBloatFilter";
import { Revolve3DFilterHandler } from "./filters/Revolve3DFilter/Revolve3DFilter";
import { Rotate3DFilterHandler } from "./filters/Rotate3DFilter/Rotate3DFilter";
import { RoughFilterHandler } from "./filters/RoughFilter/RoughFilter";
import { ScribbleFilterHandler } from "./filters/ScribbleFilter/ScribbleFilter";
import { StrokeOutlineFilterHandler } from "./filters/StrokeOutlineFilter/StrokeOutlineFilter";
import { ScratchTexturePool } from "./filters/shared/ScratchTexturePool";
import { SvgBlendFilterHandler } from "./filters/svg/SvgBlendFilter/SvgBlendFilter";
import {
	SVG_COLOR_FUNCTIONS,
	SvgColorFunctionFilterHandler,
} from "./filters/svg/SvgColorFunctionFilter/SvgColorFunctionFilter";
import { SvgColorMatrixFilterHandler } from "./filters/svg/SvgColorMatrixFilter/SvgColorMatrixFilter";
import { SvgComponentTransferFilterHandler } from "./filters/svg/SvgComponentTransferFilter/SvgComponentTransferFilter";
import { SvgCompositeFilterHandler } from "./filters/svg/SvgCompositeFilter/SvgCompositeFilter";
import { SvgConvolveMatrixFilterHandler } from "./filters/svg/SvgConvolveMatrixFilter/SvgConvolveMatrixFilter";
import { SvgDisplacementMapFilterHandler } from "./filters/svg/SvgDisplacementMapFilter/SvgDisplacementMapFilter";
import { SvgDropShadowFilterHandler } from "./filters/svg/SvgDropShadowFilter/SvgDropShadowFilter";
import { SvgFilterGraphFilterHandler } from "./filters/svg/SvgFilterGraphFilter/SvgFilterGraphFilter";
import { SvgFloodFilterHandler } from "./filters/svg/SvgFloodFilter/SvgFloodFilter";
import { SvgGaussianBlurFilterHandler } from "./filters/svg/SvgGaussianBlurFilter/SvgGaussianBlurFilter";
import { SvgMorphologyFilterHandler } from "./filters/svg/SvgMorphologyFilter/SvgMorphologyFilter";
import { SvgOffsetFilterHandler } from "./filters/svg/SvgOffsetFilter/SvgOffsetFilter";
import { SvgTurbulenceFilterHandler } from "./filters/svg/SvgTurbulenceFilter/SvgTurbulenceFilter";
import { TransformFilterHandler } from "./filters/TransformFilter/TransformFilter";
import { ZigzagFilterHandler } from "./filters/ZigzagFilter/ZigzagFilter";
import { GPUTimingProfiler } from "./GPUTimingProfiler";
import { GradientTextureGenerator } from "./generators/GradientTextureGenerator";
import { MeshGradientTextureGenerator } from "./generators/MeshGradientTextureGenerator";
import { expandRenderFilter } from "./helpers";
import { COONS_PATCH_COMPUTE_SHADER } from "./shaders/coonsPatchCompute.wgsl";
import type { FrameRequest, UIOverlayState } from "./types";
import { UILayer } from "./ui/UILayer";

/**
 * Rendering strategy resolved from dirty reasons.
 * Renderer receives this instead of raw dirty reasons.
 */
export const RenderStrategy = {
	/** Re-render document + overlay (viewport/resize/document changed) */
	full: "full",
	/** Re-render document during an interaction that cannot blit (preview
	 *  geometry or volatile content rides along). Renders the same passes as
	 *  `full`; the name only records why the frame happened. */
	fullInteraction: "fullInteraction",
	/** Re-render document keeping boundsCache (shape-preserving changes: moves, paste, duplicate) */
	fullTransformOnly: "fullTransformOnly",
	/** Skip the document render entirely: blit the cached composite frame and
	 *  reproject it through the current viewport. Used for pan/zoom during a
	 *  gesture and for selection / cursor changes, which leave the document
	 *  pixels untouched. The overlay layer still re-renders, so gizmos and
	 *  selection stay crisp. A normal render takes its place when
	 *  no valid cache is held. */
	viewportBlit: "viewportBlit",
	/** The frame after a viewport gesture ends. Blits the cached composite
	 *  when it is exact for this viewport (same zoom, still covering it);
	 *  otherwise re-renders at full quality, keeping the cached pixels the
	 *  new store still shows. */
	viewportSettle: "viewportSettle",
	/** Re-render document + overlay without full cache invalidation (async
	 *  resource load, post-process toggle, tile-convergence follow-up) */
	overlayOnly: "overlayOnly",
} as const;
export type RenderStrategy = keyof typeof RenderStrategy;

/** Per-call overrides for the offscreen export render path. */
interface ExportRenderOptions {
	/** Draw through this target so the caller keeps its own cache scope. */
	targetId?: string;
	/** Changes since this target's previous export frame, so a sequence of
	 *  frames reuses the bakes of elements that did not change. */
	changedElements?: FrameRequest["changedElements"];
	/** Also show the rendered frame on the target's canvas. */
	presentToCanvas?: boolean;
}

interface OffscreenRenderOptions {
	label: string;
	centerX: number;
	centerY: number;
	worldWidth: number;
	worldHeight: number;
	scale: number;
	rotation?: number;
	backgroundColor: RawRGBA;
	document: Document;
	elementFilter?: ReadonlySet<string>;
	/** Format of the texture handed back. "none" skips it, for a render that
	 *  is only presented on the canvas; the result is then null. */
	outputFormat?: "rgba8unorm" | "rgba32float" | "none";
	/** Changed-element set forwarded to the frame. Undefined re-renders in
	 *  full, which is what a one-off export wants. */
	changedElements?: FrameRequest["changedElements"];
	/** Previews to draw with the document. */
	transientElements?: FrameRequest["transientElements"];
	/** Give it either value to draw the picture as the live canvas does, with its
	 *  caches. Omit it for a picture at full quality. */
	interacting?: boolean;
	/** Whether elements outside the picture are planned as well. Default true. */
	disableViewportCulling?: boolean;
	/** Paint artboard backgrounds even with a `backgroundColor`
	 *  (raster analysis renders where artboard edges act as barriers). */
	paintArtboardBackgrounds?: boolean;
	withoutHdrExposure?: boolean;
	/** Render through this target instead of the active one, to keep a
	 *  caller's cache scope off the editor's target. */
	targetId?: string;
	/** Also show the rendered frame on the target's canvas. */
	presentToCanvas?: boolean;
	/** Release the export-sized textures the render leaves in the editor's
	 *  pools, which the idle editor would not trim. Ignored with
	 *  `targetId`: that target (timelapse) renders every frame and reuses
	 *  them. */
	releasePools?: boolean;
}

interface TargetData {
	readonly context: GPUCanvasContext;
	readonly uniformBuffer: GPUBuffer;
	readonly uiLayer: UILayer;
	readonly caches: CanvasTargetCaches;
	readonly sceneRenderer: SceneRenderer;
	readonly presenter: CanvasTargetPresenter;
	/** The document resources whose image previews were last queued for this
	 *  target. */
	prefetchedResources?: Document["resources"];
}

/** Pan margin baked around the viewport on store-eligible frames when the
 *  host passes none, in CSS px per side. A pan stays a cache blit until it
 *  exits the margin, which then costs one oversized re-render that re-centers
 *  the store. The size follows Inkscape's store padding, for pans of about
 *  16 px per frame. */
const DEFAULT_PAN_MARGIN_PX = 256;

/** Holds the images of renders that use no target of their own. */
const OFFSCREEN_IMAGE_HOLDER_ID = "offscreen";

export class RenderOrchestrator {
	private initialized = false;
	private destroyed = false;
	private device: GPUDevice | null = null;
	private canvasFormat: GPUTextureFormat = "bgra8unorm";
	private hdrEnabled = false;
	private canvasColorSpace: "srgb" | "display-p3" = "display-p3";

	#hdrGpuSupported = false;

	public get hdrGpuSupported(): boolean {
		return this.#hdrGpuSupported;
	}

	// Shared resources (device-level)
	private sharedLayouts: SharedBindLayouts | null = null;
	/** What the scene renderers of one device have in common. */
	private sceneRendererOptions: Omit<
		SceneRendererOptions,
		"imageHolderId"
	> | null = null;
	/** Caches every target drawing the same document shares. */
	private documentCaches: DocumentCacheRegistry | null = null;
	private exportOutputPipelines: StoreOutputPipelines | null = null;
	/** Draws one-off exports, which leave the caches of the canvases alone. */
	private offscreenSceneRenderer: SceneRenderer | null = null;
	private brushTextureManager: BrushTextureStore | null = null;
	private imageTextures: ImageTextureStore | null = null;
	private gradientTextureGenerator: GradientTextureGenerator | null = null;
	private meshGradientTextureGenerator: MeshGradientTextureGenerator | null =
		null;
	private filterRenderer: FilterRenderer | null = null;
	private textRenderer: TextRenderer | null = null;
	private textDocumentResolver: TextDocumentResolver | null = null;
	private profiler: GPUTimingProfiler | null = null;
	private readonly disposedDevices = new WeakSet<GPUDevice>();

	// Per-target resources
	private targets = new Map<string, TargetData>();
	private activeTarget: CanvasTarget<RenderCanvas> | null = null;
	private registeredTargets = new Set<CanvasTarget<RenderCanvas>>();
	/** Target ids that render documents other than the live one. @see initCanvasTarget */
	private isolatedTargets = new Set<string>();
	/** Targets another app composes: they draw at exactly their own pixels
	 *  and show a region that never pans. */
	private renderOutputTargets = new Set<string>();
	/** Bytes that each target may keep in GPU caches between frames. */
	private targetCacheBudgetBytes = DEFAULT_GPU_CACHE_BUDGET_BYTES;
	/** Targets that rendered since the shared generators' frame clock last
	 *  advanced. @see beginTargetFrame */
	private targetsInRenderCycle = new Set<string>();

	private outlineViewEnabled = false;
	private softProofLut: SoftProofLutResult | null = null;
	private pixelPreviewEnabled = false;

	// Stored callbacks (applied to new targets)
	private _onRequestRender: (() => void) | null = null;
	private _onPumpFrame: (() => void) | null = null;
	private _onRequestPartialRender: (() => void) | null = null;
	private _onTextBoundsComputed:
		| ((
				boundsById: ReadonlyMap<
					string,
					{ readonly worldBounds: WorldBBox; readonly localBounds: LocalBBox }
				>,
		  ) => void)
		| null = null;
	private scene3dServiceProvider: (() => Scene3DServiceApi | null) | null =
		null;
	private externalSourceProviderLookup:
		| ((providerId: string) => ExternalSourceProvider | undefined)
		| null = null;

	// Pending device re-initialization (HDR switch, device recovery)
	#pendingDeviceReInit: Promise<boolean> | null = null;

	// Device lost recovery
	private recoveryAttempt = 0;
	private static readonly MAX_RECOVERY_ATTEMPTS = 5;
	private static readonly BASE_RECOVERY_DELAY_MS = 1_000;
	private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
	private destroyedTextureRelease: DestroyedTextureRelease | null = null;
	private onDocumentRenderResumed: (() => void) | null = null;
	private onDeviceLost: (() => void) | null = null;
	private onDeviceRestored: (() => void) | null = null;
	private onDeviceRecoveryFailed: (() => void) | null = null;

	/**
	 * @param gpuCacheBudgetBytes GPU cache budget the open canvas targets
	 *  share equally.
	 * @param panMarginPx Margin each canvas renders around its viewport for
	 *  pans, in CSS px per side.
	 * @param documentResolutionScale Resolution the document renders at,
	 *  relative to the canvas's backing store.
	 */
	public constructor(
		private readonly fontManager: FontManager,
		private readonly gpuCacheBudgetBytes = DEFAULT_GPU_CACHE_BUDGET_BYTES,
		private readonly panMarginPx = DEFAULT_PAN_MARGIN_PX,
		private readonly documentResolutionScale = 1,
	) {}

	public async initDevice(): Promise<boolean> {
		if (this.destroyed) return false;
		if (!navigator.gpu) {
			console.error("WebGPU is not supported in this browser");
			return false;
		}

		try {
			const adapter = await navigator.gpu.requestAdapter();
			if (!adapter) {
				console.error("Failed to get GPU adapter");
				return false;
			}

			const requiredFeatures: GPUFeatureName[] = [];
			if (adapter.features.has("timestamp-query")) {
				requiredFeatures.push("timestamp-query");
			}

			// Lift the storage-binding / buffer ceilings to what the adapter
			// supports. The default device limits (128 MiB storage binding) sit
			// far below capable hardware and cap the resident stamp atlas: a large
			// stress document grows it past 128 MiB and binding the whole buffer
			// fails validation. Requesting up to adapter.limits is always valid.
			// (Bounded paging of the stamp store is the durable fix; this lifts
			// the immediate ceiling so the crash needs a far larger document.)
			const requiredLimits: Record<string, number> = {
				maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
				maxBufferSize: adapter.limits.maxBufferSize,
			};

			const device = await adapter.requestDevice({
				requiredFeatures,
				requiredLimits,
			});
			if (this.destroyed) {
				this.disposedDevices.add(device);
				device.destroy();
				return false;
			}
			this.device = device;
			this.destroyedTextureRelease = releaseDestroyedTexturesPromptly(device);
			this.destroyedTextureRelease.onCaughtUp = () =>
				this.onDocumentRenderResumed?.();
			device.lost.then((info) => this.handleDeviceLost(device, info));

			// Raised from 64: glass extrude passes (mesh/blur/compose, per instance)
			// add many timed passes on top of the layer/composite passes.
			this.profiler = new GPUTimingProfiler(this.device, 256);

			// Probe rgba16float support regardless of hdrEnabled
			const testCtx = new OffscreenCanvas(1, 1).getContext("webgpu");
			if (testCtx) {
				try {
					testCtx.configure({
						device: this.device,
						format: "rgba16float",
						alphaMode: "premultiplied",
					});
					testCtx.unconfigure();
					this.#hdrGpuSupported = true;
				} catch {
					this.#hdrGpuSupported = false;
				}
			} else {
				this.#hdrGpuSupported = false;
			}

			if (this.hdrEnabled && this.#hdrGpuSupported) {
				this.canvasFormat = "rgba16float";
			} else {
				if (this.hdrEnabled) {
					console.warn("rgba16float not supported, falling back to SDR");
					this.hdrEnabled = false;
				}
				this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();
			}

			await this.createSharedResources(device);
			if (this.destroyed || this.device !== device) {
				if (this.device === device) this.releaseGPUResources();
				if (!this.disposedDevices.has(device)) {
					this.disposedDevices.add(device);
					device.destroy();
				}
				return false;
			}

			this.initialized = true;
			this.recoveryAttempt = 0;
			return true;
		} catch (error) {
			this.releaseGPUResources();
			console.error("Failed to initialize WebGPU device:", error);
			return false;
		}
	}

	/**
	 * @param opts.isolated Marks a target that renders documents other than the
	 * live one (timelapse replay). Engine-wide callbacks write their results
	 * back into live editor state keyed by element id, and a replayed document
	 * reuses those ids — so an isolated target is left unwired.
	 * @param opts.renderOutput Marks a render output target, which draws at
	 * exactly its pixels and never pans.
	 */
	public async initCanvasTarget(
		target: CanvasTarget<RenderCanvas>,
		opts?: { isolated?: boolean; renderOutput?: boolean },
	): Promise<void> {
		// Wait for any pending device re-initialization (e.g. HDR switch)
		if (this.#pendingDeviceReInit) {
			const success = await this.#pendingDeviceReInit;
			if (!success) {
				throw new Error(
					"Pending device re-initialization failed before initCanvasTarget()",
				);
			}
		}

		const sharedLayouts = this.sharedLayouts;
		if (
			!this.device ||
			!sharedLayouts ||
			!this.sceneRendererOptions ||
			!this.imageTextures
		) {
			throw new Error("initDevice() must be called before initCanvasTarget()");
		}

		const context = target.getContext(this.device, this.canvasFormat, {
			toneMapping: this.hdrEnabled ? { mode: "extended" } : undefined,
			colorSpace: this.canvasColorSpace,
		});

		const viewportUniformView = createViewportStructuredView();
		const uniformBuffer = this.device.createBuffer({
			label: `Uniform Buffer [${target.id}]`,
			size: viewportUniformView.arrayBuffer.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		const viewportBindGroup = this.device.createBindGroup({
			label: `Bind Group [${target.id}]`,
			layout: sharedLayouts.viewport,
			entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
		});

		const uiLayer = new UILayer(
			this.device,
			sharedLayouts.viewport,
			viewportBindGroup,
			this.canvasFormat,
		);

		// Device recovery re-inits every registered target without options, so
		// the flags are remembered rather than taken from the argument each time.
		if (opts?.isolated) this.isolatedTargets.add(target.id);
		if (opts?.renderOutput) this.renderOutputTargets.add(target.id);
		const isolated = this.isolatedTargets.has(target.id);

		const sceneRenderer = new SceneRenderer({
			...this.sceneRendererOptions,
			imageHolderId: target.id,
		});
		this.targets.set(target.id, {
			context,
			uniformBuffer,
			uiLayer,
			sceneRenderer,
			caches: new CanvasTargetCaches({
				device: this.device,
				sharedLayouts,
				canvasFormat: this.canvasFormat,
			}),
			presenter: new CanvasTargetPresenter({
				canvasTargetId: target.id,
				device: this.device,
				sharedLayouts,
				canvasFormat: this.canvasFormat,
				imageTextures: this.imageTextures,
				sceneRenderer,
				mainViewportUniform: {
					buffer: uniformBuffer,
					view: viewportUniformView,
					bindGroup: viewportBindGroup,
				},
				callbacks: isolated
					? undefined
					: {
							onRequestRender: () => this._onRequestRender?.(),
							onRequestPartialRender: () => this._onRequestPartialRender?.(),
							onTextBoundsComputed: (boundsById) =>
								this._onTextBoundsComputed?.(boundsById),
						},
			}),
		});

		this.registeredTargets.add(target);
		// Exports draw through the active target. A canvas that never renders,
		// such as one of size 0, would otherwise leave them without one.
		if (!isolated) this.activeTarget ??= target;
		this.distributeGpuCacheBudget();
	}

	/**
	 * Switch HDR rendering mode. Reinitializes the GPU pipeline and canvas contexts.
	 */
	public async setHdrEnabled(enabled: boolean): Promise<void> {
		if (this.hdrEnabled === enabled) {
			// Serialize concurrent calls — a previous setHdrEnabled() may still
			// be re-initializing the device. Without this, a concurrent caller
			// could proceed while pipelines are still null.
			if (this.#pendingDeviceReInit) await this.#pendingDeviceReInit;
			return;
		}
		this.hdrEnabled = enabled;

		for (const target of this.registeredTargets) {
			target.unconfigureContext();
		}
		if (this.#pendingDeviceReInit) await this.#pendingDeviceReInit;
		this.releaseGPUResources();

		this.#pendingDeviceReInit = this.initDevice();
		const success = await this.#pendingDeviceReInit;
		this.#pendingDeviceReInit = null;

		if (success) {
			for (const target of this.registeredTargets) {
				await this.initCanvasTarget(target);
			}
			this._onRequestRender?.();
		} else if (enabled) {
			// HDR init failed, fall back to SDR
			console.warn("HDR init failed, reverting to SDR");
			this.hdrEnabled = false;
			this.#pendingDeviceReInit = this.initDevice();
			const sdrSuccess = await this.#pendingDeviceReInit;
			this.#pendingDeviceReInit = null;
			if (sdrSuccess) {
				for (const target of this.registeredTargets) {
					await this.initCanvasTarget(target);
				}
				this._onRequestRender?.();
			}
		}
	}

	/**
	 * Switch the canvas color space to the document's working space. Each
	 * registered context is reconfigured in place; unlike HDR switching the
	 * device/format is unchanged, so GPU resources are retained.
	 */
	public setColorSpace(colorSpace: "srgb" | "display-p3"): void {
		if (this.canvasColorSpace === colorSpace) return;
		this.canvasColorSpace = colorSpace;
		if (!this.device) return;
		for (const target of this.registeredTargets) {
			target.unconfigureContext();
			target.getContext(this.device, this.canvasFormat, {
				toneMapping: this.hdrEnabled ? { mode: "extended" } : undefined,
				colorSpace,
			});
		}
		this._onRequestRender?.();
	}

	/** Whether outline view is currently active on canvas targets. */
	public get isOutlineViewEnabled(): boolean {
		return this.outlineViewEnabled;
	}

	/** Toggle outline view on all canvas targets from the next frame on. */
	public setOutlineView(enabled: boolean): void {
		this.outlineViewEnabled = enabled;
	}

	/**
	 * Set or clear the soft proof 3D LUT on all canvas targets.
	 */
	public setSoftProofLut(lut: SoftProofLutResult | null): void {
		this.softProofLut = lut;
	}

	/** Toggle pixel preview on all canvas targets from the next frame on. */
	public setPixelPreview(enabled: boolean): void {
		this.pixelPreviewEnabled = enabled;
	}

	public setCanvasTarget(target: CanvasTarget<RenderCanvas>): void {
		this.activeTarget = target;
	}

	public setDeviceLostCallbacks(callbacks: {
		onDeviceLost?: () => void;
		onDeviceRestored?: () => void;
		onDeviceRecoveryFailed?: () => void;
	}): void {
		this.onDeviceLost = callbacks.onDeviceLost ?? null;
		this.onDeviceRestored = callbacks.onDeviceRestored ?? null;
		this.onDeviceRecoveryFailed = callbacks.onDeviceRecoveryFailed ?? null;
	}

	/**
	 * Draw a frame on the active target. A null `uiState` draws the document
	 * alone, with no artboard outlines or tool overlays.
	 *
	 * @returns Whether the frame was submitted.
	 */
	public render(
		request: FrameRequest,
		uiState: UIOverlayState | null,
	): boolean {
		if (
			!this.initialized ||
			!this.activeTarget ||
			!this.device ||
			!this.documentCaches
		) {
			return false;
		}

		const td = this.targets.get(this.activeTarget.id);
		if (!td) return false;

		const target = this.activeTarget;
		target.updateSize();

		const canvasTexture = td.context.getCurrentTexture();

		const resolutionScale = this.renderOutputTargets.has(target.id)
			? 1
			: this.documentResolutionScale;
		const canvasPixelRatio = canvasTexture.width / target.width;
		const documentPixelRatio = canvasPixelRatio * resolutionScale;
		td.uiLayer.updateViewport(request.viewport, canvasPixelRatio);

		this.profiler?.beginFrame();
		this.beginTargetFrame(target.id);
		if (request.document.resources !== td.prefetchedResources) {
			td.prefetchedResources = request.document.resources;
			this.imageTextures?.prefetchPreviews(
				Object.values(request.document.resources),
				target.id,
			);
		}

		const { presenter, caches, sceneRenderer } = td;
		caches.scene3d.setService(this.getScene3DService(), this._onPumpFrame);
		presenter.pixelRatio = documentPixelRatio;
		presenter.canvasPixelsPerDocumentPixel = 1 / resolutionScale;
		presenter.updateViewport(
			{
				...request.viewport,
				zoom: request.viewport.zoom * documentPixelRatio,
			},
			canvasTexture.width * resolutionScale,
			canvasTexture.height * resolutionScale,
		);

		const docCaches = this.documentCaches.acquire(
			this.getDocumentCacheKey(target.id, request.document.id),
		);
		const encoder = this.device.createCommandEncoder({
			label: "Frame Command Encoder",
		});
		try {
			presenter.render(
				encoder,
				canvasTexture,
				request,
				{
					outlineView: this.outlineViewEnabled,
					pixelPreview: this.pixelPreviewEnabled,
					softProofLut: this.softProofLut,
					// The margin is drawn for pans, which a render output never makes.
					panMarginPx: this.renderOutputTargets.has(target.id)
						? 0
						: this.panMarginPx,
				},
				docCaches,
				caches,
			);
			if (uiState) {
				td.uiLayer.render(
					encoder,
					canvasTexture.createView(),
					uiState,
					request.document.artboards,
					canvasTexture.width,
					canvasTexture.height,
					this.profiler,
					request.document.bleed,
				);
			}
			this.profiler?.resolve(encoder);
			this.device.queue.submit([encoder.finish()]);
		} catch (error) {
			presenter.abort();
			throw error;
		}
		presenter.afterSubmit();
		this.profiler?.readback();

		docCaches.stampStore.setMaxBytes(
			splitGpuCacheBudget(this.targetCacheBudgetBytes).residentDabs,
		);
		// A filtered bake is the costliest result to make again, so it gets the
		// room that the other caches leave.
		caches.filteredElement.setMaxBytes(
			filteredElementBudgetBytes(
				this.targetCacheBudgetBytes,
				sceneRenderer.residentCacheBytes +
					docCaches.residentGpuBytes +
					caches.residentGpuBytes -
					caches.filteredElement.residentBytes,
			),
		);
		// Destroyed now, they count to the evictions of this frame.
		caches.filteredElement.flushPendingDestroy();
		return true;
	}

	public getDevice(): GPUDevice | null {
		return this.device;
	}

	public getTextRenderer(): TextRenderer | null {
		return this.textRenderer;
	}

	/**
	 * Wire a document-derived text resolver when none is set — standalone
	 * callers (export, VRT) pass a bare Document with no owning Paplico, and
	 * without a resolver flow members and axis-bound texts render/outline
	 * their leftover content literally instead of resolving the chain/binding.
	 * Returns a restore function; a no-op when a live resolver already exists
	 * so a Paplico-owned export keeps its real (override-aware) resolver.
	 */
	public ensureTextDocumentResolver(document: Document): () => void {
		if (this.textDocumentResolver != null) return () => {};
		this.setTextDocumentResolver(buildDocumentTextResolver(document));
		return () => this.setTextDocumentResolver(null);
	}

	/**
	 * Document access for text layout (axisBinding / flow chain resolution).
	 * Held here because TextRenderer is created lazily on device init.
	 */
	public setTextDocumentResolver(resolver: TextDocumentResolver | null): void {
		this.textDocumentResolver = resolver;
		this.textRenderer?.setDocumentResolver(resolver);
	}

	public get isAwaitingImages(): boolean {
		return this.imageTextures?.hasLoadsToAwait ?? false;
	}

	/** Whether an image, a text layout or a brush texture some canvas drew
	 *  without is still on its way. */
	public get isLoadingResources(): boolean {
		if (this.imageTextures?.hasLoadsInFlight) return true;
		return this.targets
			.values()
			.some(({ presenter }) => presenter.isLoadingResources);
	}

	/**
	 * Whether document re-renders with nothing new of the user's to show have
	 * to wait. Each one destroys the textures of the one before, and on WebKit
	 * those stay resident until the collector runs.
	 */
	public get isDocumentRenderOnHold(): boolean {
		return this.destroyedTextureRelease?.isBehind ?? false;
	}

	/** `callback` runs each time document re-renders come off hold. */
	public setOnDocumentRenderResumed(callback: () => void): void {
		this.onDocumentRenderResumed = callback;
	}

	/** `callback` runs when a canvas wants another frame that keeps its cached
	 *  composite and bakes more of the store around it. */
	public setOnRequestPartialRender(callback: () => void): void {
		this._onRequestPartialRender = callback;
	}

	public setOnRequestRender(callback: () => void): void {
		this._onRequestRender = callback;
	}

	public setOnPumpFrame(callback: (() => void) | null): void {
		this._onPumpFrame = callback;
	}

	public setOnTextBoundsComputed(
		callback: NonNullable<RenderOrchestrator["_onTextBoundsComputed"]>,
	): void {
		this._onTextBoundsComputed = callback;
	}

	/** Install the accessor of the service that renders 3D scenes. It returns
	 *  null until the service is loaded. */
	public setScene3DServiceProvider(
		provider: () => Scene3DServiceApi | null,
	): void {
		this.scene3dServiceProvider = provider;
	}

	/** Install the lookup callback for pull-based external source providers. */
	public setExternalSourceProviderLookup(
		lookup: ((providerId: string) => ExternalSourceProvider | undefined) | null,
	): void {
		this.externalSourceProviderLookup = lookup;
	}

	/** Evict GPU textures cached for a disconnected external source provider. */
	public evictExternalSourceProvider(providerId: string): void {
		this.imageTextures?.evictExternalProvider(providerId);
	}

	public holdImageLoads(): void {
		this.imageTextures?.holdLoads();
	}

	/**
	 * Drop every target's cached composite frame so the next render re-draws
	 * the document instead of blitting it.  Does NOT clear boundsCache or
	 * geometryCache — use this for async resource loads (text paths,
	 * brush textures) that only affect visuals, not geometry.
	 */
	public invalidateDocumentCache(): void {
		for (const { presenter } of this.targets.values()) {
			presenter.invalidateStore();
		}
	}

	/**
	 * Destroy every target's cache scope for `documentId` (GPU resources
	 * included). Call when a document leaves the engine for good: replacement
	 * (openDocument/loadYjsState) and after transient-document renders (brush
	 * preview), whose constant element ids would otherwise accumulate
	 * composite-key cache entries until scope-LRU eviction.
	 */
	public dropDocumentCaches(documentId: string): void {
		this.documentCaches?.drop(documentId);
		for (const isolatedId of this.isolatedTargets) {
			this.documentCaches?.drop(
				this.getDocumentCacheKey(isolatedId, documentId),
			);
		}
	}

	/**
	 * Free the GPU resources that every canvas and the shared filter chain
	 * left unused for the last `minIdleFrames` document frames; 0 frees all
	 * of them. Call between frames only, never while a frame is encoding.
	 */
	public trimIdle(minIdleFrames: number): void {
		for (const { sceneRenderer, caches } of this.targets.values()) {
			trimIdleMixStrokeResults(caches.mixStrokes, minIdleFrames);
			flushMixStrokeResults(caches.mixStrokes);
			sceneRenderer.trimIdle(minIdleFrames);
		}
		this.offscreenSceneRenderer?.trimIdle(minIdleFrames);
		this.filterRenderer?.trimIdle(minIdleFrames);
	}

	public invalidateTextCache(elementId?: string): void {
		this.documentCaches?.invalidateText(elementId);
		if (elementId) {
			this.textRenderer?.invalidateLayout(elementId);
		} else {
			this.textRenderer?.clearLayoutCache();
		}
	}

	/**
	 * Shared export rendering pipeline: renders document content to an
	 * rgba8unorm offscreen texture for CPU readback.
	 *
	 * Loads everything the document needs before it records the render.
	 */
	private async renderExportToTexture(
		opts: OffscreenRenderOptions,
	): Promise<{ texture: GPUTexture; width: number; height: number } | null> {
		const targetId = opts.targetId ?? this.activeTarget?.id;
		const td = targetId ? this.targets.get(targetId) : null;
		if (
			!targetId ||
			!td ||
			!this.device ||
			!this.documentCaches ||
			!this.offscreenSceneRenderer
		) {
			console.error("Renderer not initialized or no active target");
			return null;
		}
		const device = this.device;

		// Round like the export dialog's size readout so a physical page size
		// lands on its standard pixel size (A4 at 300 dpi = 2480 x 3508).
		const width = Math.round(opts.worldWidth * opts.scale);
		const height = Math.round(opts.worldHeight * opts.scale);
		if (width <= 0 || height <= 0) return null;

		const maxDim = device.limits.maxTextureDimension2D;
		if (width > maxDim || height > maxDim) {
			console.error(
				`Export size ${width}×${height} exceeds GPU limit ${maxDim}`,
			);
			return null;
		}

		// A frame that has to look like one of the live canvas draws with the
		// caches of that canvas, and so does a target that only renders exports.
		const drawsLiveFrame = opts.interacting !== undefined;
		const dedicated = opts.targetId || drawsLiveFrame ? td : null;
		const sceneRenderer =
			dedicated?.sceneRenderer ?? this.offscreenSceneRenderer;
		const documentCacheKey = this.getDocumentCacheKey(
			targetId,
			opts.document.id,
		);

		const restoreTextDocumentResolver = this.ensureTextDocumentResolver(
			opts.document,
		);
		// From here to the render below, no frame may free an image this export
		// is loading or has loaded and not drawn yet.
		const heldImageTextures = this.imageTextures;
		heldImageTextures?.beginExport();
		// Exports can overlap, and show other scenes under the same element id.
		const ownSceneTextures = dedicated ? null : new Scene3DTextureCache(device);
		const sceneTextures = dedicated?.caches.scene3d ?? ownSceneTextures;
		try {
			sceneTextures?.setService(this.getScene3DService(), this._onPumpFrame);
			const drawnIds =
				opts.elementFilter &&
				this.collectExportedIds(opts.document, opts.elementFilter);
			await sceneRenderer.loadTextsAndScenes(
				opts.document,
				this.documentCaches.acquire(documentCacheKey),
				sceneTextures,
				drawnIds,
			);
			const targetImages = heldImageTextures?.forCanvas(targetId);
			await Promise.all(
				Object.values(opts.document.objects).map((el) => {
					if (el.type !== "image") return null;
					if (drawnIds && !drawnIds.has(el.id)) return null;
					const resource = opts.document.resources[el.resourceUid];
					return resource ? targetImages?.ensure(resource, el.id) : null;
				}),
			);
			// Losing the device during the awaits also destroys the renderers.
			if (this.device !== device) return null;

			// A render through the active target is not one of its frames, so it
			// leaves the shared clock to the frames that are.
			if (opts.targetId) this.beginTargetFrame(opts.targetId);

			// Those of one document can be dropped while this waits between renders.
			const { documentCaches } = this;
			const submit = () =>
				this.submitExport(
					device,
					sceneRenderer,
					documentCaches.acquire(documentCacheKey),
					dedicated?.caches ?? null,
					sceneTextures,
					opts,
					width,
					height,
					opts.presentToCanvas ? td.context.getCurrentTexture() : null,
				);
			let texture = submit();
			// Drawing a brush starts to load the picture of its tip.
			const loads = this.brushTextureManager?.listPendingLoads() ?? [];
			if (loads.length > 0) {
				await Promise.all(loads);
				texture?.destroy();
				if (this.device !== device) return null;
				texture = submit();
			}
			return texture ? { texture, width, height } : null;
		} finally {
			ownSceneTextures?.destroy();
			heldImageTextures?.endExport();
			restoreTextDocumentResolver();
		}
	}

	public async renderArtboardToTexture(
		artboard: Artboard,
		document: Document,
		scale = 1,
		backgroundColor: RawRGBA = { r: 1, g: 1, b: 1, a: 1 },
		opts?: ExportRenderOptions,
	): Promise<{ texture: GPUTexture; width: number; height: number } | null> {
		const bounds = getArtboardBounds(artboard);
		return this.renderExportToTexture({
			label: `Export: ${artboard.name}`,
			centerX: artboard.x,
			centerY: artboard.y,
			worldWidth: bounds.width,
			worldHeight: bounds.height,
			scale,
			backgroundColor,
			document,
			releasePools: true,
			...opts,
		});
	}

	/**
	 * Draw the artboard on the target's canvas, scaled by `scale` and fitted
	 * inside the canvas on `backgroundColor`. Nothing outside the artboard is
	 * drawn, and nothing is read back.
	 */
	public async renderArtboardToCanvas(
		artboard: Artboard,
		document: Document,
		scale: number,
		backgroundColor: RawRGBA,
		opts: ExportRenderOptions,
	): Promise<void> {
		const bounds = getArtboardBounds(artboard);
		await this.renderExportToTexture({
			label: `Present: ${artboard.name}`,
			centerX: artboard.x,
			centerY: artboard.y,
			worldWidth: bounds.width,
			worldHeight: bounds.height,
			scale,
			backgroundColor,
			document,
			...opts,
			presentToCanvas: true,
			outputFormat: "none",
		});
	}

	public async renderArtboardToImageData(
		artboard: Artboard,
		document: Document,
		scale = 1,
		backgroundColor: RawRGBA = { r: 1, g: 1, b: 1, a: 1 },
		opts?: ExportRenderOptions,
	): Promise<ImageData | null> {
		const result = await this.renderArtboardToTexture(
			artboard,
			document,
			scale,
			backgroundColor,
			opts,
		);
		if (!result) return null;

		const { texture, width, height } = result;
		return this.readbackTexture(texture, width, height, true);
	}

	public async renderArtboardToFloat32(
		artboard: Artboard,
		document: Document,
		scale = 1,
		backgroundColor: RawRGBA = { r: 1, g: 1, b: 1, a: 1 },
	): Promise<{ pixels: Float32Array; width: number; height: number } | null> {
		const bounds = getArtboardBounds(artboard);
		const result = await this.renderExportToTexture({
			label: `HDR Export: ${artboard.name}`,
			centerX: artboard.x,
			centerY: artboard.y,
			worldWidth: bounds.width,
			worldHeight: bounds.height,
			scale,
			backgroundColor,
			document,
			outputFormat: "rgba32float",
			releasePools: true,
		});
		if (!result) return null;

		const { texture, width, height } = result;
		return this.readbackTextureFloat32(texture, width, height);
	}

	/** Read GPU texture pixels into ImageData, optionally un-premultiplying alpha. */
	private async readbackTexture(
		texture: GPUTexture,
		width: number,
		height: number,
		unpremultiply: boolean,
	): Promise<ImageData | null> {
		const device = this.device;
		if (!device) {
			texture.destroy();
			return null;
		}

		const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
		const readBuffer = device.createBuffer({
			size: bytesPerRow * height,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});

		const cmdEncoder = device.createCommandEncoder();
		cmdEncoder.copyTextureToBuffer(
			{ texture },
			{ buffer: readBuffer, bytesPerRow },
			{ width, height },
		);
		device.queue.submit([cmdEncoder.finish()]);

		await awaitWithFramePump(
			readBuffer.mapAsync(GPUMapMode.READ),
			this._onPumpFrame,
		);
		const data = new Uint8ClampedArray(readBuffer.getMappedRange().slice(0));
		readBuffer.unmap();

		const pixels = new Uint8ClampedArray(width * height * 4);
		for (let y = 0; y < height; y++) {
			const src = y * bytesPerRow;
			const dst = y * width * 4;
			pixels.set(data.subarray(src, src + width * 4), dst);
		}

		if (unpremultiply) {
			for (let i = 0; i < pixels.length; i += 4) {
				const a = pixels[i + 3];
				if (a > 0 && a < 255) {
					const inv = 255 / a;
					pixels[i] = Math.min(255, Math.round(pixels[i] * inv));
					pixels[i + 1] = Math.min(255, Math.round(pixels[i + 1] * inv));
					pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] * inv));
				}
			}
		}

		texture.destroy();
		readBuffer.destroy();
		return new ImageData(pixels, width, height);
	}

	/** Read GPU texture pixels as Float32Array for HDR export. */
	private async readbackTextureFloat32(
		texture: GPUTexture,
		width: number,
		height: number,
	): Promise<{ pixels: Float32Array; width: number; height: number } | null> {
		const device = this.device;
		if (!device) {
			texture.destroy();
			return null;
		}

		const bytesPerPixel = 16; // 4 channels x 4 bytes (float32)
		const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256;
		const readBuffer = device.createBuffer({
			size: bytesPerRow * height,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});

		const cmdEncoder = device.createCommandEncoder();
		cmdEncoder.copyTextureToBuffer(
			{ texture },
			{ buffer: readBuffer, bytesPerRow },
			{ width, height },
		);
		device.queue.submit([cmdEncoder.finish()]);

		let mapped = false;
		try {
			await awaitWithFramePump(
				readBuffer.mapAsync(GPUMapMode.READ),
				this._onPumpFrame,
			);
			mapped = true;

			const floatsPerRow = width * 4;
			const paddedFloatsPerRow = bytesPerRow / 4;
			const pixels = new Float32Array(width * height * 4);
			const rawView = new Float32Array(readBuffer.getMappedRange());
			for (let y = 0; y < height; y++) {
				pixels.set(
					rawView.subarray(
						y * paddedFloatsPerRow,
						y * paddedFloatsPerRow + floatsPerRow,
					),
					y * floatsPerRow,
				);
			}

			// Un-premultiply alpha
			for (let i = 0; i < pixels.length; i += 4) {
				const a = pixels[i + 3];
				if (a > 0 && a < 1) {
					const inv = 1 / a;
					pixels[i] *= inv;
					pixels[i + 1] *= inv;
					pixels[i + 2] *= inv;
				}
			}

			return { pixels, width, height };
		} finally {
			if (mapped) {
				try {
					readBuffer.unmap();
				} catch {
					// ignore unmap errors during cleanup
				}
			}
			readBuffer.destroy();
			texture.destroy();
		}
	}

	/**
	 * Read the premultiplied color of the document at a world point from what
	 * the target's canvas last showed. Null when that frame does not cover the
	 * point or shows it dimmed.
	 */
	public readDocumentPixel(
		targetId: string,
		worldX: number,
		worldY: number,
	): Promise<RawRGBA | null> {
		const td = this.targets.get(targetId);
		if (!td || !this.device) return Promise.resolve(null);
		return awaitWithFramePump(
			td.presenter.readDocumentPixel(worldX, worldY),
			this._onPumpFrame,
		);
	}

	/**
	 * Render an axis-aligned world region to ImageData for raster analysis
	 * (bucket fill). Rotation-free, transparent background; artboard
	 * backgrounds are painted on request so their edges act as color barriers.
	 */
	public async renderWorldRegionToImageData(
		region: {
			centerX: number;
			centerY: number;
			worldWidth: number;
			worldHeight: number;
		},
		scale: number,
		document: Document,
		opts?: {
			paintArtboardBackgrounds?: boolean;
			withoutHdrExposure?: boolean;
		},
	): Promise<ImageData | null> {
		const result = await this.renderExportToTexture({
			label: "BucketFill WorldRegion",
			centerX: region.centerX,
			centerY: region.centerY,
			worldWidth: region.worldWidth,
			worldHeight: region.worldHeight,
			scale,
			backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
			document,
			paintArtboardBackgrounds: opts?.paintArtboardBackgrounds,
			withoutHdrExposure: opts?.withoutHdrExposure,
		});
		if (!result) return null;

		const { texture, width, height } = result;
		return this.readbackTexture(texture, width, height, false);
	}

	/**
	 * Union of the renderable document content bounds: every layer's top-level
	 * elements (subtree + filter reach via computeElementsExportBounds) plus
	 * artboard rectangles. Layer element lists are used instead of
	 * document.objects so off-canvas defs (pattern sources, …) don't inflate
	 * the result. Returns null when the document has no renderable content.
	 */
	public computeDocumentContentBounds(document: Document): {
		centerX: number;
		centerY: number;
		width: number;
		height: number;
	} | null {
		const topLevelIds = collectLayersInDrawOrder(document).flatMap(
			(l) => l.elementIds,
		);
		const content = this.computeElementsExportBounds(topLevelIds, document);

		let minX = content ? content.centerX - content.width / 2 : Infinity;
		let minY = content ? content.centerY - content.height / 2 : Infinity;
		let maxX = content ? content.centerX + content.width / 2 : -Infinity;
		let maxY = content ? content.centerY + content.height / 2 : -Infinity;

		for (const artboard of document.artboards) {
			const b = getArtboardBounds(artboard);
			if (b.minX < minX) minX = b.minX;
			if (b.minY < minY) minY = b.minY;
			if (b.maxX > maxX) maxX = b.maxX;
			if (b.maxY > maxY) maxY = b.maxY;
		}

		if (!Number.isFinite(minX)) return null;
		return {
			centerX: (minX + maxX) / 2,
			centerY: (minY + maxY) / 2,
			width: maxX - minX,
			height: maxY - minY,
		};
	}

	/** Limits of the GPU device in use, or `null` before it is initialized. */
	public get deviceLimits(): GPUSupportedLimits | null {
		return this.device?.limits ?? null;
	}

	/** Device texture-size limit for sizing analysis rasters (4096 before init). */
	public getMaxTextureDimension(): number {
		return this.deviceLimits?.maxTextureDimension2D ?? 4096;
	}

	/**
	 * World-space bounds for an element-subtree export (copy / element PNG),
	 * expanded to include post-process filter reach (blur / drop-shadow / glow /
	 * extrude) so the halo is not clipped. `elementIds` are the top-level
	 * selection; the subtree is expanded so a child's or group's filter reach is
	 * covered too. Returns null when nothing is renderable.
	 */
	public computeElementsExportBounds(
		elementIds: readonly string[],
		document: Document,
	): {
		centerX: number;
		centerY: number;
		width: number;
		height: number;
	} | null {
		const elementsMap = new Map(Object.entries(document.objects));
		resolveElementsMapAppearance(elementsMap, document);
		const ids = expandRenderFilter(new Set(elementIds), elementsMap);

		const elements = [...ids]
			.map((id) => elementsMap.get(id))
			.filter((el): el is AnyArtObject => el != null);
		if (elements.length === 0) return null;

		// Element bounds come out in the parent's space; the export draws the
		// subtree through every ancestor's transform, so compose them in.
		const parentById = mapChildrenToParents(elementsMap);
		const parentMatrixOf = (id: string): ElementTransform | null => {
			const element = elementsMap.get(id);
			return element
				? composeAncestorMatrix(element, elementsMap, parentById)
				: null;
		};

		// Without a GPU device there are no filter handlers, and the bounds are
		// those of the geometry.
		const filterLookup = this.filterRenderer;

		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const el of elements) {
			const base = planBoundsOf(
				el,
				elementsMap,
				filterLookup,
				undefined,
				parentMatrixOf(el.id),
			);
			const b = filterLookup ? expandByFilters(base, el, filterLookup) : base;
			if (b.minX < minX) minX = b.minX;
			if (b.minY < minY) minY = b.minY;
			if (b.maxX > maxX) maxX = b.maxX;
			if (b.maxY > maxY) maxY = b.maxY;
		}

		if (!Number.isFinite(minX)) return null;
		const width = maxX - minX;
		const height = maxY - minY;
		if (width <= 0 || height <= 0) return null;

		return {
			centerX: (minX + maxX) / 2,
			centerY: (minY + maxY) / 2,
			width,
			height,
		};
	}

	public async renderElementsToImageData(
		elementIds: string[],
		document: Document,
		bounds: {
			centerX: number;
			centerY: number;
			width: number;
			height: number;
		},
		scale = 1,
		backgroundColor: RawRGBA = { r: 0, g: 0, b: 0, a: 0 },
	): Promise<ImageData | null> {
		const result = await this.renderExportToTexture({
			label: "Clipboard Export",
			centerX: bounds.centerX,
			centerY: bounds.centerY,
			worldWidth: bounds.width,
			worldHeight: bounds.height,
			scale,
			backgroundColor,
			document,
			elementFilter: new Set(elementIds),
		});
		if (!result) return null;

		const { texture, width, height } = result;
		return this.readbackTexture(texture, width, height, true);
	}

	/**
	 * Render a viewport to an rgba8unorm texture (for visual regression tests
	 * and other consumers that need a GPU texture rather than ImageData).
	 */
	public async renderViewportToTexture(
		viewport: Viewport,
		document: Document,
		canvasWidth: number,
		canvasHeight: number,
		backgroundColor: RawRGBA = { r: 1, g: 1, b: 1, a: 1 },
		changedElements?: FrameRequest["changedElements"],
		transientElements?: FrameRequest["transientElements"],
		interacting?: boolean,
		disableViewportCulling?: boolean,
	): Promise<GPUTexture | null> {
		const result = await this.renderExportToTexture({
			label: "Viewport Render",
			centerX: viewport.x,
			centerY: viewport.y,
			worldWidth: canvasWidth / viewport.zoom,
			worldHeight: canvasHeight / viewport.zoom,
			scale: viewport.zoom,
			rotation: viewport.rotation ?? 0,
			backgroundColor,
			document,
			changedElements,
			transientElements,
			interacting,
			disableViewportCulling,
		});
		return result?.texture ?? null;
	}

	/**
	 * Render only the UI overlay (UILayer) over a transparent background to an
	 * rgba8unorm texture (for visual regression tests of UI overlay rendering).
	 * The document layer is not rendered.
	 */
	public renderUIOverlayToTexture(
		viewport: Viewport,
		uiState: UIOverlayState,
		artboards: Artboard[] | null,
		canvasWidth: number,
		canvasHeight: number,
	): GPUTexture | null {
		const td = this.activeTarget
			? this.targets.get(this.activeTarget.id)
			: null;
		if (!td || !this.device) {
			console.error("Renderer not initialized or no active target");
			return null;
		}
		const device = this.device;

		let intermediateTexture: GPUTexture | null = null;
		let outputTexture: GPUTexture | null = null;
		try {
			td.presenter.updateViewport(viewport, canvasWidth, canvasHeight);
			td.uiLayer.updateViewport(viewport);

			intermediateTexture = device.createTexture({
				label: "UI Overlay Intermediate",
				size: { width: canvasWidth, height: canvasHeight },
				format: this.canvasFormat,
				usage:
					GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			});

			const encoder = device.createCommandEncoder({
				label: "UI Overlay Encoder",
			});

			// Clear to transparent — UILayer's blit pass loads existing content.
			const clearPass = encoder.beginRenderPass({
				label: "UI Overlay Clear Pass",
				colorAttachments: [
					{
						view: intermediateTexture.createView(),
						clearValue: { r: 0, g: 0, b: 0, a: 0 },
						loadOp: "clear",
						storeOp: "store",
					},
				],
			});
			clearPass.end();

			td.uiLayer.render(
				encoder,
				intermediateTexture.createView(),
				uiState,
				artboards,
				canvasWidth,
				canvasHeight,
			);

			outputTexture = device.createTexture({
				label: "UI Overlay Output (rgba8unorm)",
				size: { width: canvasWidth, height: canvasHeight },
				format: "rgba8unorm",
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
			td.sceneRenderer.encodeOutputBlitPass(
				encoder,
				intermediateTexture,
				outputTexture,
				{ ...viewport, rotation: 0 },
				createCenteredBounds(
					viewport.x,
					viewport.y,
					canvasWidth / viewport.zoom,
					canvasHeight / viewport.zoom,
				),
			);

			device.queue.submit([encoder.finish()]);
			td.sceneRenderer.afterSubmit();
			return outputTexture;
		} catch (e) {
			td.sceneRenderer.abortUncommittedStaged();
			outputTexture?.destroy();
			throw e;
		} finally {
			intermediateTexture?.destroy();
		}
	}

	public scaleFilters(
		filters: Filter[],
		scaleX: number,
		scaleY: number,
	): Filter[] {
		if (!this.filterRenderer) return filters;
		return filters
			.map((f) => this.filterRenderer?.scaleFilter(f, scaleX, scaleY))
			.filter((f): f is Filter => f !== undefined);
	}

	public getFilterHandler(processor: string): Filter2DHandler | undefined {
		return this.filterRenderer?.getHandler(processor);
	}

	/** Expansion margin of a filter chain, as the filter texture is sized. */
	public calculateFilterExpansion(
		filters: readonly Filter[],
		bounds?: { width: number; height: number },
	): number {
		return this.filterRenderer?.calculateExpansion(filters, bounds) ?? 0;
	}

	/** Whether the common Appearance.applyToBackdrop toggle is meaningful for
	 *  this filter (see FilterRenderer.canApplyToBackdrop). False until the
	 *  GPU device and filter handlers are initialized. */
	public canApplyFilterToBackdrop(filter: Filter): boolean {
		return this.filterRenderer?.canApplyToBackdrop(filter) ?? false;
	}

	public destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;

		if (this.recoveryTimer !== null) {
			clearTimeout(this.recoveryTimer);
			this.recoveryTimer = null;
		}

		this.releaseGPUResources();
		this.registeredTargets.clear();
	}

	// --- Private methods ---

	private handleDeviceLost(device: GPUDevice, info: GPUDeviceLostInfo): void {
		this.disposedDevices.add(device);
		// The orchestrator clears `this.device` before it destroys one, so a loss
		// that gets past this check was not asked for, whatever reason the
		// browser gives. WebKit reports "destroyed" for those too.
		if (this.device !== device) return;

		console.error(
			`WebGPU device lost (reason: ${info.reason}): ${info.message}`,
		);

		// WebKit throws from the create* methods of a lost device, so no caller
		// may reach it while recovery is pending.
		this.releaseGPUResources();
		this.onDeviceLost?.();

		this.scheduleRecovery();
	}

	private scheduleRecovery(): void {
		if (this.destroyed) return;
		if (this.recoveryAttempt >= RenderOrchestrator.MAX_RECOVERY_ATTEMPTS) {
			console.error(
				`WebGPU recovery failed after ${this.recoveryAttempt} attempts. Giving up.`,
			);
			this.onDeviceRecoveryFailed?.();
			return;
		}

		const delay =
			RenderOrchestrator.BASE_RECOVERY_DELAY_MS * 2 ** this.recoveryAttempt;
		this.recoveryAttempt++;

		console.log(
			`WebGPU recovery attempt ${this.recoveryAttempt}/${RenderOrchestrator.MAX_RECOVERY_ATTEMPTS} in ${delay}ms`,
		);

		this.recoveryTimer = setTimeout(() => {
			this.recoveryTimer = null;
			this.attemptRecovery();
		}, delay);
	}

	private async attemptRecovery(): Promise<void> {
		if (this.destroyed) return;
		if (this.#pendingDeviceReInit) {
			const success = await this.#pendingDeviceReInit;
			if (success) {
				this.onDeviceRestored?.();
				return;
			}
		}

		this.releaseGPUResources();

		this.#pendingDeviceReInit = this.initDevice();
		const success = await this.#pendingDeviceReInit;
		this.#pendingDeviceReInit = null;
		if (success) {
			for (const target of this.registeredTargets) {
				await this.initCanvasTarget(target);
			}
			console.log("WebGPU device recovered successfully");
			this.onDeviceRestored?.();
		} else {
			console.warn("WebGPU recovery attempt failed");
			this.scheduleRecovery();
		}
	}

	/**
	 * Release one target's GPU resources and unregister it.
	 *
	 * Both the HDR switch and device-loss recovery walk `registeredTargets` and
	 * re-acquire each canvas context, so a target left registered after its
	 * canvas is gone takes those paths down for the whole app.
	 *
	 * The CanvasTarget itself is owned by the caller and is not disposed here.
	 */
	public disposeCanvasTarget(target: CanvasTarget<RenderCanvas>): void {
		const td = this.targets.get(target.id);
		if (td) {
			destroyTargetData(td);
			this.imageTextures?.release(target.id);
			this.targets.delete(target.id);
			this.distributeGpuCacheBudget();
		}

		this.registeredTargets.delete(target);
		if (this.isolatedTargets.has(target.id)) {
			this.documentCaches?.dropAll((key) =>
				key.startsWith(this.getDocumentCacheKey(target.id, "")),
			);
		}
		this.isolatedTargets.delete(target.id);
		this.renderOutputTargets.delete(target.id);
		this.targetsInRenderCycle.delete(target.id);
		// A remaining canvas that never renders would not become active again,
		// which leaves exports without a target.
		if (this.activeTarget === target) {
			this.activeTarget =
				this.registeredTargets
					.values()
					.find((t) => !this.isolatedTargets.has(t.id)) ?? null;
		}
	}

	/** An isolated target draws documents that reuse the live one's id with
	 *  other content, so it gets caches of its own. */
	private getDocumentCacheKey(targetId: string, documentId: string): string {
		return this.isolatedTargets.has(targetId)
			? `${targetId}\0${documentId}`
			: documentId;
	}

	/** Give every open target an equal share of the GPU cache budget. */
	private distributeGpuCacheBudget(): void {
		if (this.targets.size === 0) return;
		const bytes = Math.floor(this.gpuCacheBudgetBytes / this.targets.size);
		this.targetCacheBudgetBytes = bytes;
		const { mixStrokeResults } = splitGpuCacheBudget(bytes);
		for (const { sceneRenderer, caches } of this.targets.values()) {
			sceneRenderer.setGpuCacheBudgetBytes(bytes);
			caches.mixStrokes.maxBytes = mixStrokeResults;
		}
		this.offscreenSceneRenderer?.setGpuCacheBudgetBytes(bytes);
	}

	/**
	 * Advance the frame clock of the generators and the image textures every
	 * target shares, once per render cycle. A cycle ends when a target that
	 * already rendered in it renders again, so canvases drawing side by side
	 * age the shared textures once per round rather than once per canvas.
	 */
	private beginTargetFrame(targetId: string): void {
		if (this.targetsInRenderCycle.has(targetId)) {
			this.targetsInRenderCycle.clear();
		}
		if (this.targetsInRenderCycle.size === 0) {
			this.gradientTextureGenerator?.beginFrame();
			this.meshGradientTextureGenerator?.beginFrame();
			this.imageTextures?.beginFrame();
		}
		this.targetsInRenderCycle.add(targetId);
	}

	private releaseGPUResources(): void {
		const device = this.device;
		this.device = null;
		this.initialized = false;

		for (const td of this.targets.values()) {
			destroyTargetData(td);
		}
		this.targets.clear();
		this.activeTarget = null;

		this.offscreenSceneRenderer?.destroy();
		this.offscreenSceneRenderer = null;
		this.exportOutputPipelines?.destroy();
		this.exportOutputPipelines = null;
		this.documentCaches?.destroyAll();
		this.documentCaches = null;
		this.sceneRendererOptions = null;
		this.sharedLayouts?.destroy();
		this.sharedLayouts = null;
		this.profiler?.destroy();
		this.profiler = null;
		for (const handler of this.filterRenderer?.getHandlers().values() ?? []) {
			handler.destroy?.();
		}
		this.filterRenderer?.destroy();
		this.filterRenderer = null;
		this.brushTextureManager?.destroy();
		this.brushTextureManager = null;
		this.imageTextures?.destroy();
		this.imageTextures = null;
		this.gradientTextureGenerator?.destroy();
		this.gradientTextureGenerator = null;
		this.meshGradientTextureGenerator?.destroy();
		this.meshGradientTextureGenerator = null;
		this.targetsInRenderCycle.clear();
		this.textRenderer = null;

		if (device && !this.disposedDevices.has(device)) {
			this.disposedDevices.add(device);
			device.destroy();
		}
	}

	private async createSharedResources(device: GPUDevice): Promise<void> {
		const filterRenderer = new FilterRenderer(device);
		const blurProcessor = new BlurFilterHandler();
		await blurProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("blur", blurProcessor);

		const frostGlassProcessor = new FrostGlassFilterHandler();
		await frostGlassProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("frost-glass", frostGlassProcessor);

		const dropShadowProcessor = new DropShadowFilterHandler();
		await dropShadowProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("drop-shadow", dropShadowProcessor);

		const pixelateProcessor = new PixelateFilterHandler();
		await pixelateProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("pixelate", pixelateProcessor);

		const noiseProcessor = new NoiseFilterHandler();
		await noiseProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("noise", noiseProcessor);

		const zigzagHandler = new ZigzagFilterHandler();
		await zigzagHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("zigzag", zigzagHandler);

		const roughHandler = new RoughFilterHandler();
		await roughHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("rough", roughHandler);

		const pathOffsetHandler = new PathOffsetFilterHandler();
		await pathOffsetHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("path-offset", pathOffsetHandler);

		const convertToShapeHandler = new ConvertToShapeFilterHandler();
		await convertToShapeHandler.initialize();
		filterRenderer.registerHandler("convert-to-shape", convertToShapeHandler);

		const pathUnionHandler = new PathUnionFilterHandler();
		await pathUnionHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("path-union", pathUnionHandler);

		const strokeOutlineHandler = new StrokeOutlineFilterHandler();
		await strokeOutlineHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("stroke-outline", strokeOutlineHandler);

		const puckerBloatHandler = new PuckerBloatFilterHandler();
		await puckerBloatHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("pucker-bloat", puckerBloatHandler);

		const scribbleHandler = new ScribbleFilterHandler();
		await scribbleHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("scribble", scribbleHandler);

		const transformHandler = new TransformFilterHandler();
		await transformHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("transform", transformHandler);

		const rotate3dProcessor = new Rotate3DFilterHandler();
		await rotate3dProcessor.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("3d-rotate", rotate3dProcessor);

		const extrude3dHandler = new Extrude3DFilterHandler();
		await extrude3dHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("extrude3d", extrude3dHandler);

		const revolve3dHandler = new Revolve3DFilterHandler();
		await revolve3dHandler.initialize(device, this.canvasFormat);
		filterRenderer.registerHandler("revolve3d", revolve3dHandler);

		// Hanakla Kit filters
		const filterHandlers: [string, RegisterableFilterHandler][] = [
			["fill", new AppearanceFilterHandler()],
			["stroke", new AppearanceFilterHandler()],
			["content", new AppearanceFilterHandler()],
			["hk:bloom", new HKBloomFilterHandler()],
			["hk:directional-blur", new HKDirectionalBlurFilterHandler()],
			["hk:kirakira", new HKKirakiraFilterHandler()],
			["hk:radial-rot-dir", new HKRadialRotDirFilterHandler()],
			["hk:gradient-map", new HKGradientMapFilterHandler()],
			["hk:posterization", new HKPosterizationFilterHandler()],
			["hk:color-replacement", new HKColorReplacementFilterHandler()],
			["hk:selective-correction", new HKSelectiveCorrectionFilterHandler()],
			["hk:fluid", new HKFluidFilterHandler()],
			["hk:glitch", new HKGlitchFilterHandler()],
			["hk:smear", new HKSmearFilterHandler()],
			["hk:spraying", new HKSprayingFilterHandler()],
			["hk:turbulence", new HKTurbulenceFilterHandler()],
			["hk:wave", new HKWaveFilterHandler()],
			["hk:blush-stroke", new HKBlushStrokeFilterHandler()],
			["hk:chromatic-aberration", new HKChromaticAberrationFilterHandler()],
			["hk:comic-tone", new HKComicToneFilterHandler()],
			["hk:halftone", new HKHalftoneFilterHandler()],
			["hk:inner-glow", new HKInnerGlowFilterHandler()],
			["hk:outline", new HKOutlineFilterHandler()],
			["hk:vhs-interlace", new HKVhsInterlaceFilterHandler()],
			["hk:paper-v2", new HKPaperV2FilterHandler()],
			["hk:husky", new HKHuskyFilterHandler()],
			["hk:kaleidoscope", new HKKaleidoscopeFilterHandler()],
			["hk:pixel-sort", new HKPixelSortFilterHandler()],
			["clip-to-shape", new ClipToShapeFilterHandler()],
		];

		// SVG filter primitives; the `svg:filter` graph runs its nodes through
		// these same instances, and they all draw intermediates from one pool.
		const svgScratch = new ScratchTexturePool();
		const svgPrimitives = new Map<string, RegisterableFilterHandler>([
			["svg:gaussian-blur", new SvgGaussianBlurFilterHandler(svgScratch)],
			["svg:offset", new SvgOffsetFilterHandler(svgScratch)],
			["svg:flood", new SvgFloodFilterHandler(svgScratch)],
			["svg:color-matrix", new SvgColorMatrixFilterHandler(svgScratch)],
			[
				"svg:component-transfer",
				new SvgComponentTransferFilterHandler(svgScratch),
			],
			["svg:morphology", new SvgMorphologyFilterHandler(svgScratch)],
			["svg:convolve-matrix", new SvgConvolveMatrixFilterHandler(svgScratch)],
			["svg:turbulence", new SvgTurbulenceFilterHandler(svgScratch)],
			["svg:displacement-map", new SvgDisplacementMapFilterHandler(svgScratch)],
			["svg:composite", new SvgCompositeFilterHandler(svgScratch)],
			["svg:blend", new SvgBlendFilterHandler(svgScratch)],
			["svg:drop-shadow", new SvgDropShadowFilterHandler(svgScratch)],
			...SVG_COLOR_FUNCTIONS.map((fn): [string, RegisterableFilterHandler] => [
				`svg:${fn}`,
				new SvgColorFunctionFilterHandler(fn, svgScratch),
			]),
		]);
		filterHandlers.push(...svgPrimitives);
		filterHandlers.push([
			"svg:filter",
			new SvgFilterGraphFilterHandler(svgPrimitives, svgScratch),
		]);

		await Promise.all(
			filterHandlers.map(([, handler]) =>
				handler.initialize(device, this.canvasFormat),
			),
		);

		for (const [id, handler] of filterHandlers) {
			filterRenderer.registerHandler(id, handler);
		}

		this.filterRenderer = filterRenderer;

		// Brush texture manager
		this.brushTextureManager = new BrushTextureStore(device);
		await this.brushTextureManager.loadDefaultTextures();

		// Text renderer
		const textLayoutEngine = new TextLayoutEngine(this.fontManager);
		this.textRenderer = new TextRenderer(textLayoutEngine);
		this.textRenderer.setDocumentResolver(this.textDocumentResolver);

		// Coons patch compute
		const coonsPatchComputeBindGroupLayout = device.createBindGroupLayout({
			label: "CoonsPatch Compute Bind Group Layout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.COMPUTE,
					buffer: { type: "uniform" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.COMPUTE,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.COMPUTE,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 3,
					visibility: GPUShaderStage.COMPUTE,
					buffer: { type: "read-only-storage" },
				},
				{
					binding: 4,
					visibility: GPUShaderStage.COMPUTE,
					storageTexture: {
						access: "write-only",
						format: "rgba8unorm",
					},
				},
			],
		});

		const { module: coonsPatchComputeModule } = compileShaderModule(device, {
			label: "Coons Patch Compute Shader",
			code: COONS_PATCH_COMPUTE_SHADER,
		});

		const coonsPatchComputePipeline = device.createComputePipeline({
			label: "Coons Patch Compute Pipeline",
			layout: device.createPipelineLayout({
				bindGroupLayouts: [coonsPatchComputeBindGroupLayout],
			}),
			compute: {
				module: coonsPatchComputeModule,
				entryPoint: "main",
			},
		});

		this.gradientTextureGenerator = new GradientTextureGenerator(
			device,
			coonsPatchComputePipeline,
			coonsPatchComputeBindGroupLayout,
		);
		this.meshGradientTextureGenerator = new MeshGradientTextureGenerator(
			device,
		);
		this.imageTextures = new ImageTextureStore(
			device,
			// An arrived image is redrawn over the cached composite where it lies.
			() => (this._onRequestPartialRender ?? this._onRequestRender)?.(),
			imageTextureBudgetBytes(this.gpuCacheBudgetBytes),
			(providerId) => this.externalSourceProviderLookup?.(providerId),
		);

		this.sharedLayouts = new SharedBindLayouts(device);
		this.sceneRendererOptions = {
			device,
			canvasFormat: this.canvasFormat,
			sharedLayouts: this.sharedLayouts,
			blitPipelines: createBlitPipelines(
				device,
				this.sharedLayouts,
				this.canvasFormat,
			),
			pathPipelines: createPathPipelines(
				device,
				this.sharedLayouts,
				this.canvasFormat,
			),
			paintResources: createPaintResources(
				this.sharedLayouts,
				this.gradientTextureGenerator,
				this.meshGradientTextureGenerator,
			),
			imageTextures: this.imageTextures,
			brushTextures: this.brushTextureManager,
			filterRenderer,
			textRenderer: this.textRenderer,
		};
		this.documentCaches = createDocumentCacheRegistry(device);
		this.offscreenSceneRenderer = new SceneRenderer({
			...this.sceneRendererOptions,
			imageHolderId: OFFSCREEN_IMAGE_HOLDER_ID,
		});
	}

	/** The service that renders 3D scenes, or null while it is not loaded. */
	private getScene3DService(): Scene3DServiceApi | null {
		return this.scene3dServiceProvider?.() ?? null;
	}

	private getExportOutputPipelines(device: GPUDevice): StoreOutputPipelines {
		if (!this.sharedLayouts) {
			throw new Error("RenderOrchestrator: an export ran without a device");
		}
		this.exportOutputPipelines ??= createStoreOutputPipelines(
			device,
			this.sharedLayouts,
			this.canvasFormat,
		);
		return this.exportOutputPipelines;
	}

	/** Everything that an export of `elementIds` shows: what is inside them, the
	 *  groups around them with their masks and clips, and the defs they all use. */
	private collectExportedIds(
		document: Document,
		elementIds: ReadonlySet<string>,
	): ReadonlySet<string> {
		const elementsMap = new Map(Object.entries(document.objects));
		resolveElementsMapAppearance(elementsMap, document);
		const ids = expandRenderFilter(elementIds, elementsMap);
		const parentById = mapChildrenToParents(elementsMap);
		for (const elementId of elementIds) {
			for (
				let id = parentById.get(elementId);
				id !== undefined;
				id = parentById.get(id)
			) {
				const group = elementsMap.get(id);
				if (!group) break;
				ids.add(id);
				const maskIds = new Set(group.mask?.elementIds);
				if (isGroup(group) && group.clipPathId) maskIds.add(group.clipPathId);
				for (const maskId of expandRenderFilter(maskIds, elementsMap)) {
					ids.add(maskId);
				}
			}
		}
		const { filterRenderer } = this;
		if (!filterRenderer || !document.defs) return ids;
		const visitedDefIds = new Set<string>();
		// The content of a def can be painted with other defs.
		for (let addsDefs = true; addsDefs; ) {
			const drawn = new Map(
				[...ids].flatMap((id) => {
					const element = elementsMap.get(id);
					return element ? [[id, element] as const] : [];
				}),
			);
			const { patternIds, brushIds } = collectUsedDefIds(drawn, filterRenderer);
			const newDefIds = patternIds.union(brushIds).difference(visitedDefIds);
			addsDefs = newDefIds.size > 0;
			for (const defId of newDefIds) {
				visitedDefIds.add(defId);
				const rootIds = new Set(document.defs[defId]?.rootElementIds);
				for (const id of expandRenderFilter(rootIds, elementsMap)) ids.add(id);
			}
		}
		return ids;
	}

	/** Submit one offscreen render. Null when `opts` asks for no output texture,
	 *  because the picture goes to the canvas alone. */
	private submitExport(
		device: GPUDevice,
		sceneRenderer: SceneRenderer,
		docCaches: DocumentCaches,
		targetCaches: CanvasTargetCaches | null,
		sceneTextures: Scene3DTextureCache | null,
		opts: OffscreenRenderOptions,
		width: number,
		height: number,
		presentTexture: GPUTexture | null,
	): GPUTexture | null {
		const { document, label, changedElements, transientElements } = opts;
		const viewport: Viewport = {
			x: opts.centerX,
			y: opts.centerY,
			zoom: opts.scale,
			rotation: opts.rotation ?? 0,
		};
		const isExport = opts.interacting === undefined;
		const outputFormat = opts.outputFormat ?? "rgba8unorm";
		const releasePools = Boolean(opts.releasePools && !opts.targetId);

		if (targetCaches) {
			docCaches.applyDocumentChanges(
				document,
				changedElements,
				new Set(transientElements?.values().map(({ element }) => element.id)),
			);
			targetCaches.bindDocument(document.id, (id) =>
				docCaches.getOrAssignElementSlot(id),
			);
		}

		docCaches.bindAppearancePresets(document.appearancePresets);
		targetCaches?.bindAppearancePresets(docCaches.appearancePresetsRevision);
		sceneRenderer.measureTexts(document, docCaches);
		const planOptions = {
			filterLookup: sceneRenderer.getFilterCapabilities(),
			localBoundsCache: targetCaches?.transforms.localBounds,
		};
		const structure = resolveDocumentPlanStructure(document, docCaches, {
			...planOptions,
			// Without a change list, the caller may have edited the objects in place.
			reuseStructure: changedElements !== undefined,
			changedElements,
		});
		const transient = resolveTransientPlan(
			document,
			structure,
			docCaches,
			transientElements,
			planOptions,
		);
		const nodeCapacity =
			structure.nodesByIndex.length + transient.nodesByIndex.length;
		const previewedElementIds = new Set(
			transientElements?.values().map(({ element }) => element.id),
		);
		const plan = planScene(structure, transient, viewport, {
			targetSize: { width, height },
			cullBounds: (opts.disableViewportCulling ?? true) ? null : undefined,
			...planOptions,
			filterHandlers: sceneRenderer.resources.filterRenderer,
			drawModeBuffer: targetCaches
				? targetCaches.acquireDrawModeBuffer(nodeCapacity)
				: sceneRenderer.acquireScratchDrawModeBuffer(nodeCapacity),
			elementFilter: opts.elementFilter,
			previewedElementIds,
		});
		targetCaches?.applyDocumentChanges(
			document,
			transient.elementsMap,
			changedElements,
		);
		const sceneOptions: SceneRenderOptions = {
			clearColor: opts.backgroundColor,
			paintArtboardBackgrounds: opts.paintArtboardBackgrounds,
			excludeDrafts: true,
			// The defs stay the same between live frames drawn to a texture.
			getDefRevision: isExport ? undefined : () => 0,
			isExport,
			transientElementIds: collectLiveGeometryIds(transientElements),
			previewedElementIds,
			hidesFilteredElements: opts.elementFilter !== undefined,
			sceneTextures,
		};
		// No later export can use the bakes of one that does not tell what changed.
		const keepsPictures = !isExport || changedElements !== undefined;
		const planning = sceneRenderer.createPlanning(
			plan,
			document,
			docCaches,
			targetCaches,
			sceneOptions,
		);
		let renderedPlan: PlacedScenePlan;
		try {
			renderedPlan = planKeptPictures(
				planning,
				{ texture: { width, height }, viewport, scissor: null },
				keepsPictures ? Number.POSITIVE_INFINITY : null,
			).plan;
		} catch (error) {
			// Planning already reserves places in the caches.
			sceneRenderer.abortUncommittedStaged();
			throw error;
		}

		const filterTexturesBefore = releasePools
			? this.filterRenderer?.getTempPairKeys()
			: undefined;
		const sceneTexture = device.createTexture({
			label: `${label} Intermediate`,
			size: { width, height },
			format: this.canvasFormat,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
		});
		const hdrExposure =
			document.hdr?.enabled && !opts.withoutHdrExposure
				? (document.hdr.exposure ?? 0)
				: undefined;
		const exposedTexture =
			hdrExposure === undefined
				? null
				: device.createTexture({
						label: `${label} Exposed`,
						size: { width, height },
						format: this.canvasFormat,
						usage:
							GPUTextureUsage.RENDER_ATTACHMENT |
							GPUTextureUsage.TEXTURE_BINDING,
					});
		let outputTexture: GPUTexture | null = null;
		try {
			const encoder = device.createCommandEncoder({
				label: `${label} Encoder`,
			});
			sceneRenderer.render(encoder, sceneTexture, planning, renderedPlan);

			if (exposedTexture && hdrExposure !== undefined) {
				applyExposure(
					encoder,
					this.getExportOutputPipelines(device),
					sceneTexture,
					exposedTexture.createView(),
					hdrExposure,
				);
			}
			const picture = exposedTexture ?? sceneTexture;

			// The scene is already rotated, so its texture is copied upright.
			const outputViewport: Viewport = { ...viewport, rotation: 0 };
			const worldBounds = createCenteredBounds(
				opts.centerX,
				opts.centerY,
				opts.worldWidth,
				opts.worldHeight,
			);
			if (outputFormat !== "none") {
				outputTexture = device.createTexture({
					label: `${label} Output (${outputFormat})`,
					size: { width, height },
					format: outputFormat,
					usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
				});
				sceneRenderer.encodeOutputBlitPass(
					encoder,
					picture,
					outputTexture,
					outputViewport,
					worldBounds,
				);
			}
			if (presentTexture) {
				sceneRenderer.encodeOutputBlitPass(
					encoder,
					picture,
					presentTexture,
					outputViewport,
					worldBounds,
					opts.backgroundColor,
				);
			}
			device.queue.submit([encoder.finish()]);
		} catch (error) {
			sceneRenderer.abortUncommittedStaged();
			outputTexture?.destroy();
			throw error;
		} finally {
			sceneTexture.destroy();
			exposedTexture?.destroy();
		}
		sceneRenderer.afterSubmit({ releasePools });
		// An export sized working set would otherwise stay until the next edit.
		if (filterTexturesBefore) {
			this.filterRenderer?.releaseIsolatedRenderTextures(filterTexturesBefore);
		}
		return outputTexture;
	}
}

function destroyTargetData(td: TargetData): void {
	td.presenter.destroy();
	td.sceneRenderer.destroy();
	td.caches.destroy();
	td.uiLayer.destroy();
	td.uniformBuffer.destroy();
}

function createCenteredBounds(
	centerX: number,
	centerY: number,
	width: number,
	height: number,
): BoundingBox {
	return {
		minX: centerX - width / 2,
		minY: centerY - height / 2,
		maxX: centerX + width / 2,
		maxY: centerY + height / 2,
		width,
		height,
	};
}

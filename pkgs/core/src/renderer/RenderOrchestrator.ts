import type {
	FilterCapabilityLookup,
	GeometryResultMemo,
} from "../document/elementGeometry/filterCapabilities";
import {
	type DestroyedTextureRelease,
	releaseDestroyedTexturesPromptly,
} from "../infra/webkitTextureRelease";
import type { Scene3DServiceApi } from "../scene3d/types";
import {
	type Artboard,
	type Document,
	getArtboardBounds,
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
import { awaitWithFramePump } from "../utils/wgpu-utils";
import type { CanvasTarget, RenderCanvas } from "./CanvasTarget";
import type { CustomElementPictures } from "./CustomElementInstance";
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
} from "./canvas/01_caches/DocumentCaches";
import {
	findImageSource,
	ImageTextureStore,
} from "./canvas/01_caches/ImageTextureStore";
import {
	flushMixStrokeResults,
	trimIdleMixStrokeResults,
} from "./canvas/01_caches/mixStrokeResults";
import { Scene3DTextureCache } from "./canvas/01_caches/Scene3DTextureCache";
import { createBlitPipelines } from "./canvas/02_primitives/blit";
import { BrushTextureStore } from "./canvas/02_primitives/brush/BrushTextureStore";
import { FilterRenderer } from "./canvas/02_primitives/FilterRenderer";
import { createPathPipelines } from "./canvas/03_elements/drawPath";
import { createPaintResources } from "./canvas/03_elements/paintBindGroup";
import {
	collectExportedIds,
	computeDocumentContentBounds,
	computeElementsExportBounds,
	type ExportBounds,
} from "./canvas/04_scene/exportBounds";
import {
	SceneRenderer,
	type SceneRendererOptions,
} from "./canvas/04_scene/SceneRenderer";
import {
	type CanvasDisplaySettings,
	CanvasTargetPresenter,
} from "./canvas/05_canvas/CanvasTargetPresenter";
import {
	createStoreOutputPipelines,
	type StoreOutputPipelines,
} from "./canvas/05_canvas/drawStoreToCanvas";
import type { ExternalSourceProvider } from "./ExternalSourceProvider";
import { FILTER_DEFINITIONS } from "./filters/filterDefinitions";
import {
	type AnyFilterDefinition,
	assertSupportedAbi,
	createFilterHandler,
} from "./filters/shared/defineFilter";
import { GradientTextureGenerator } from "./generators/GradientTextureGenerator";
import { MeshGradientTextureGenerator } from "./generators/MeshGradientTextureGenerator";
import {
	type OffscreenRenderOptions,
	readbackImageData,
	readbackTexture,
	submitOffscreenRender,
	unpremultiplyPixels,
} from "./renderOffscreen";
import type { FrameRequest, UIOverlayState } from "./types";
import { UILayer } from "./ui/UILayer";

/** Renders of one export that wait for the results of its filters. Each filter
 *  of a chain takes one. A task whose input never settles would take forever. */
const MAX_EXPORT_RENDERS = 64;

const BUILTIN_FILTER_IDS: ReadonlySet<string> = new Set(
	FILTER_DEFINITIONS.map(({ id }) => id),
);

/**
 * Rendering strategy resolved from dirty reasons.
 * Renderer receives this instead of raw dirty reasons.
 */
export const RenderStrategy = {
	/** Re-render document + overlay (viewport/resize/document changed) */
	full: "full",
	/** Re-render document keeping the local bounds (shape-preserving changes: moves, paste, duplicate) */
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
	/** Draw with the caches of this target, for a caller that renders frame after
	 *  frame. Without it, the export leaves no caches behind. */
	targetId?: string;
	/** Changes since this target's previous export frame, so a sequence of
	 *  frames reuses the bakes of elements that did not change. */
	changedElements?: FrameRequest["changedElements"];
	/** Also show the rendered frame on the canvas of the target. */
	presentToCanvas?: boolean;
}

/** What the renderer tells its host, and what it asks it for. */
interface RenderOrchestratorCallbacks {
	onRequestRender?: () => void;
	/** A canvas wants another frame that keeps its cached composite and bakes
	 *  more of the store around it. */
	onRequestPartialRender?: () => void;
	/** Runs in every animation frame while the renderer waits for the GPU. */
	onPumpFrame?: () => void;
	/** Document re-renders come off hold. */
	onDocumentRenderResumed?: () => void;
	/** Texts were laid out with other bounds than hit testing knows. */
	onTextBoundsComputed?: (
		boundsById: ReadonlyMap<
			string,
			{ readonly worldBounds: WorldBBox; readonly localBounds: LocalBBox }
		>,
	) => void;
	onDeviceLost?: () => void;
	onDeviceRestored?: () => void;
	onDeviceRecoveryFailed?: () => void;
	/** The service that renders 3D scenes, or null until it is loaded. */
	getScene3DService?: () => Scene3DServiceApi | null;
	getExternalSourceProvider?: (
		providerId: string,
	) => ExternalSourceProvider | undefined;
	customElementPictures?: CustomElementPictures;
}

/** What a canvas is for:
 *  - `editor` shows the live document with the UI
 *  - `renderOutput` is composed by another app: it draws at exactly its own
 *    pixels and never pans
 *  - `isolated` draws documents other than the live one, such as a replay. They
 *    reuse its element ids, so results are not written back to the editor. */
type CanvasTargetKind = "editor" | "renderOutput" | "isolated";

interface CanvasTargetEntry {
	readonly target: CanvasTarget<RenderCanvas>;
	readonly kind: CanvasTargetKind;
	/** Null while there is no device. */
	resources: TargetData | null;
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

/** How the canvases are configured. */
interface CanvasOutput {
	format: GPUTextureFormat;
	colorSpace: "srgb" | "display-p3";
	isHdr: boolean;
	isHdrSupported: boolean;
}

/** What the canvases and the exports of one device share. It is made and
 *  destroyed with the device. */
interface DeviceResources {
	readonly sharedLayouts: SharedBindLayouts;
	/** What the scene renderers have in common. */
	readonly sceneRendererOptions: Omit<SceneRendererOptions, "imageHolderId">;
	/** Caches every target drawing the same document shares. */
	readonly documentCaches: DocumentCacheRegistry;
	/** Draws one-off exports, which leave the caches of the canvases alone. */
	readonly offscreenSceneRenderer: SceneRenderer;
	readonly imageTextures: ImageTextureStore;
	readonly brushTextures: BrushTextureStore;
	readonly textRenderer: TextRenderer;
	readonly gradients: GradientTextureGenerator;
	readonly meshGradients: MeshGradientTextureGenerator;
	/** Null until an export needs the HDR exposure. */
	exportOutputPipelines: StoreOutputPipelines | null;
}

/** Pan margin baked around the viewport on store-eligible frames when the
 *  host passes none, in CSS px per side. A pan stays a cache blit until it
 *  exits the margin, which then costs one oversized re-render that re-centers
 *  the store. The size follows Inkscape's store padding, for pans of about
 *  16 px per frame. */
const DEFAULT_PAN_MARGIN_PX = 256;

/** Holds the images of renders that use no target of their own. */
const OFFSCREEN_IMAGE_HOLDER_ID = "offscreen";

const MAX_RECOVERY_ATTEMPTS = 5;
const BASE_RECOVERY_DELAY_MS = 1_000;

export class RenderOrchestrator {
	public readonly callbacks: RenderOrchestratorCallbacks = {};
	/** How every canvas shows the document from its next frame on. */
	public displaySettings: CanvasDisplaySettings;

	// Settings that outlive a device
	private readonly output: CanvasOutput = {
		format: "bgra8unorm",
		colorSpace: "display-p3",
		isHdr: false,
		isHdrSupported: false,
	};
	/** Every registered filter by its processor. */
	private readonly filterDefinitions = new Map<string, AnyFilterDefinition>(
		FILTER_DEFINITIONS.map((definition) => [definition.id, definition]),
	);
	private textDocumentResolver: TextDocumentResolver | null = null;

	// The device
	private device: GPUDevice | null = null;
	/** Null until the device is ready to draw. */
	private resources: DeviceResources | null = null;
	/** Not one of `resources`, because filters register while those are still
	 *  being made. */
	#filterRenderer: FilterRenderer | null = null;
	private destroyedTextureRelease: DestroyedTextureRelease | null = null;
	private readonly disposedDevices = new WeakSet<GPUDevice>();

	// The canvases
	private readonly targets = new Map<string, CanvasTargetEntry>();
	/** Bytes that each target may keep in GPU caches between frames. */
	private targetCacheBudgetBytes = DEFAULT_GPU_CACHE_BUDGET_BYTES;
	/** Targets that rendered since the shared generators' frame clock last
	 *  advanced. @see beginTargetFrame */
	private readonly targetsInRenderCycle = new Set<string>();

	// Work in progress
	/** The HDR switch or the recovery that is making a new device. */
	#pendingDeviceReInit: Promise<boolean> | null = null;
	private readonly recovery: {
		attempt: number;
		timer: ReturnType<typeof setTimeout> | null;
	} = { attempt: 0, timer: null };
	private isPumpingResults = false;
	private destroyed = false;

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
		panMarginPx = DEFAULT_PAN_MARGIN_PX,
		private readonly documentResolutionScale = 1,
	) {
		this.displaySettings = {
			outlineView: false,
			pixelPreview: false,
			softProofLut: null,
			panMarginPx,
		};
	}

	public get hdrGpuSupported(): boolean {
		return this.output.isHdrSupported;
	}

	/** The registered filters. Null while there is no device. */
	public get filterRenderer(): FilterRenderer | null {
		return this.#filterRenderer;
	}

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
				this.callbacks.onDocumentRenderResumed?.();
			device.lost.then((info) => this.handleDeviceLost(device, info));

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
					this.output.isHdrSupported = true;
				} catch {
					this.output.isHdrSupported = false;
				}
			} else {
				this.output.isHdrSupported = false;
			}

			if (this.output.isHdr && this.output.isHdrSupported) {
				this.output.format = "rgba16float";
			} else {
				if (this.output.isHdr) {
					console.warn("rgba16float not supported, falling back to SDR");
					this.output.isHdr = false;
				}
				this.output.format = navigator.gpu.getPreferredCanvasFormat();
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

			this.recovery.attempt = 0;
			return true;
		} catch (error) {
			this.releaseGPUResources();
			console.error("Failed to initialize WebGPU device:", error);
			return false;
		}
	}

	/** Add a canvas, or set it up again on a new device. */
	public async initCanvasTarget(
		target: CanvasTarget<RenderCanvas>,
		kind: CanvasTargetKind = "editor",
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

		if (!this.device || !this.resources) {
			throw new Error("initDevice() must be called before initCanvasTarget()");
		}
		const { sharedLayouts, sceneRendererOptions, imageTextures } =
			this.resources;

		const context = target.getContext(this.device, this.output.format, {
			toneMapping: this.output.isHdr ? { mode: "extended" } : undefined,
			colorSpace: this.output.colorSpace,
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
			this.output.format,
		);

		const sceneRenderer = new SceneRenderer({
			...sceneRendererOptions,
			imageHolderId: target.id,
		});
		const resources: TargetData = {
			context,
			uniformBuffer,
			uiLayer,
			sceneRenderer,
			caches: new CanvasTargetCaches({
				device: this.device,
				sharedLayouts,
				canvasFormat: this.output.format,
			}),
			presenter: new CanvasTargetPresenter({
				canvasTargetId: target.id,
				device: this.device,
				sharedLayouts,
				canvasFormat: this.output.format,
				imageTextures,
				sceneRenderer,
				mainViewportUniform: {
					buffer: uniformBuffer,
					view: viewportUniformView,
					bindGroup: viewportBindGroup,
				},
				callbacks:
					kind === "isolated"
						? undefined
						: {
								onRequestRender: () => this.callbacks.onRequestRender?.(),
								onRequestPartialRender: () =>
									this.callbacks.onRequestPartialRender?.(),
								onTextBoundsComputed: (boundsById) =>
									this.callbacks.onTextBoundsComputed?.(boundsById),
							},
			}),
		};
		this.targets.set(target.id, { target, kind, resources });
		this.distributeGpuCacheBudget();
	}

	/**
	 * Switch HDR rendering mode. Reinitializes the GPU pipeline and canvas contexts.
	 */
	public async setHdrEnabled(enabled: boolean): Promise<void> {
		if (this.output.isHdr === enabled) {
			// Serialize concurrent calls — a previous setHdrEnabled() may still
			// be re-initializing the device. Without this, a concurrent caller
			// could proceed while pipelines are still null.
			if (this.#pendingDeviceReInit) await this.#pendingDeviceReInit;
			return;
		}
		this.output.isHdr = enabled;

		if (this.#pendingDeviceReInit) await this.#pendingDeviceReInit;
		// A recovery that is still due would replace the device made here.
		const wasRecoveryDue = this.cancelScheduledRecovery();

		let success = false;
		try {
			success = await this.recreateDevice();
			if (!success && enabled) {
				console.warn("HDR init failed, reverting to SDR");
				this.output.isHdr = false;
				success = await this.recreateDevice();
			}
		} finally {
			if (!success && wasRecoveryDue && this.recovery.timer === null) {
				this.scheduleRecovery();
			}
		}
		// Without a device here, it was lost again and has its own recovery due.
		if (!success || !this.device) return;

		// A device lost during the switch scheduled a recovery as well.
		const isRecoveryDue = this.cancelScheduledRecovery();
		this.callbacks.onRequestRender?.();
		if (wasRecoveryDue || isRecoveryDue) this.callbacks.onDeviceRestored?.();
	}

	/**
	 * Switch the canvas color space to the document's working space. Each
	 * registered context is reconfigured in place; unlike HDR switching the
	 * device/format is unchanged, so GPU resources are retained.
	 */
	public setColorSpace(colorSpace: "srgb" | "display-p3"): void {
		if (this.output.colorSpace === colorSpace) return;
		this.output.colorSpace = colorSpace;
		if (!this.device) return;
		for (const { target } of this.targets.values()) {
			target.unconfigureContext();
			target.getContext(this.device, this.output.format, {
				toneMapping: this.output.isHdr ? { mode: "extended" } : undefined,
				colorSpace,
			});
		}
		this.callbacks.onRequestRender?.();
	}

	/**
	 * Draw a frame on `target`. A null `uiState` draws the document alone, with
	 * no artboard outlines or tool overlays.
	 *
	 * @returns Whether the frame was submitted.
	 */
	public render(
		target: CanvasTarget<RenderCanvas>,
		request: FrameRequest,
		uiState: UIOverlayState | null,
	): boolean {
		const entry = this.targets.get(target.id);
		const td = entry?.resources;
		if (!td || !this.device || !this.resources) return false;
		const isRenderOutput = entry.kind === "renderOutput";

		target.updateSize();

		const canvasTexture = td.context.getCurrentTexture();

		const resolutionScale = isRenderOutput ? 1 : this.documentResolutionScale;
		const canvasPixelRatio = canvasTexture.width / target.width;
		const documentPixelRatio = canvasPixelRatio * resolutionScale;
		td.uiLayer.updateViewport(request.viewport, canvasPixelRatio);

		this.beginTargetFrame(target.id);
		if (request.document.resources !== td.prefetchedResources) {
			td.prefetchedResources = request.document.resources;
			this.resources.imageTextures.prefetchPreviews(
				Object.values(request.document.resources),
				target.id,
			);
		}

		const { presenter, caches, sceneRenderer } = td;
		caches.scene3d.setService(
			this.callbacks.getScene3DService?.() ?? null,
			this.callbacks.onPumpFrame,
		);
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

		const docCaches = this.resources.documentCaches.acquire(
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
				// The margin is drawn for pans, which a render output never makes.
				isRenderOutput
					? { ...this.displaySettings, panMarginPx: 0 }
					: this.displaySettings,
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
					request.document.bleed,
				);
			}
			this.device.queue.submit([encoder.finish()]);
		} catch (error) {
			presenter.abort();
			throw error;
		}
		presenter.afterSubmit();
		void this.pumpDeferredResults();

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
		return this.resources?.textRenderer ?? null;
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
		this.resources?.textRenderer.setDocumentResolver(resolver);
	}

	public get isAwaitingImages(): boolean {
		return this.resources?.imageTextures.hasLoadsToAwait ?? false;
	}

	/** Whether an image, a text layout or a brush texture some canvas drew
	 *  without is still on its way. */
	public get isLoadingResources(): boolean {
		if (this.resources?.imageTextures.hasLoadsInFlight) return true;
		return this.listTargetResources().some(
			({ presenter }) => presenter.isLoadingResources,
		);
	}

	/**
	 * Whether document re-renders with nothing new of the user's to show have
	 * to wait. Each one destroys the textures of the one before, and on WebKit
	 * those stay resident until the collector runs.
	 */
	public get isDocumentRenderOnHold(): boolean {
		return this.destroyedTextureRelease?.isBehind ?? false;
	}

	/** Evict GPU textures cached for a disconnected external source provider. */
	public evictExternalSourceProvider(providerId: string): void {
		this.resources?.imageTextures.evictExternalProvider(providerId);
	}

	/** Evict GPU textures cached for the custom elements of one type. */
	public evictCustomElements(customType: string): void {
		this.resources?.imageTextures.evictCustomElements(customType);
	}

	public holdImageLoads(): void {
		this.resources?.imageTextures.holdLoads();
	}

	/**
	 * Redraw the document in the next frame of every target. Call it when a
	 * resource such as a brush texture changes what is drawn, but no element.
	 */
	public invalidateDocumentCache(): void {
		for (const { presenter } of this.listTargetResources()) {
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
		this.resources?.documentCaches.drop(documentId);
		for (const [targetId, { kind }] of this.targets) {
			if (kind !== "isolated") continue;
			this.resources?.documentCaches.drop(
				this.getDocumentCacheKey(targetId, documentId),
			);
		}
	}

	/**
	 * Free the GPU resources that every canvas and the shared filter chain
	 * left unused for the last `minIdleFrames` document frames; 0 frees all
	 * of them. Call between frames only, never while a frame is encoding.
	 */
	public trimIdle(minIdleFrames: number): void {
		for (const { sceneRenderer, caches } of this.listTargetResources()) {
			trimIdleMixStrokeResults(caches.mixStrokes, minIdleFrames);
			flushMixStrokeResults(caches.mixStrokes);
			sceneRenderer.trimIdle(minIdleFrames);
		}
		this.resources?.offscreenSceneRenderer.trimIdle(minIdleFrames);
		this.filterRenderer?.trimIdle(minIdleFrames);
	}

	public invalidateTextCache(elementId?: string): void {
		this.resources?.documentCaches.invalidateText(elementId);
		if (elementId) {
			this.resources?.textRenderer.invalidateLayout(elementId);
		} else {
			this.resources?.textRenderer.clearLayoutCache();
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
		const { caches } = opts;
		const targetId = caches.kind === "none" ? null : caches.targetId;
		const td = targetId ? this.targets.get(targetId)?.resources : null;
		const { device, resources } = this;
		if ((targetId && !td) || !device || !resources) {
			console.error("Renderer or canvas target not initialized");
			return null;
		}
		const { imageTextures, documentCaches } = resources;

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

		const sceneRenderer = td?.sceneRenderer ?? resources.offscreenSceneRenderer;
		const documentCacheKey = targetId
			? this.getDocumentCacheKey(targetId, opts.document.id)
			: opts.document.id;

		const restoreTextDocumentResolver = this.ensureTextDocumentResolver(
			opts.document,
		);
		// From here to the render below, no frame may free an image this export
		// is loading or has loaded and not drawn yet.
		imageTextures.beginExport();
		// Exports can overlap, and show other scenes under the same element id.
		const ownSceneTextures = td ? null : new Scene3DTextureCache(device);
		const sceneTextures = td?.caches.scene3d ?? ownSceneTextures;
		try {
			sceneTextures?.setService(
				this.callbacks.getScene3DService?.() ?? null,
				this.callbacks.onPumpFrame,
			);
			const drawnIds =
				opts.elementFilter &&
				collectExportedIds(
					opts.document,
					opts.elementFilter,
					this.filterRenderer,
				);
			await sceneRenderer.loadTextsAndScenes(
				opts.document,
				documentCaches.acquire(documentCacheKey),
				sceneTextures,
				drawnIds,
			);
			const targetImages = imageTextures.forCanvas(
				targetId ?? OFFSCREEN_IMAGE_HOLDER_ID,
			);
			await Promise.all(
				Object.values(opts.document.objects).map((el) => {
					if (el.type === "custom" && el.excludeFromExport) return null;
					if (drawnIds && !drawnIds.has(el.id)) return null;
					const source = findImageSource(el, opts.document);
					return source ? targetImages.ensure(source, el.id) : null;
				}),
			);
			// Losing the device during the awaits also destroys the renderers.
			if (this.device !== device) return null;

			// Only a target that draws its own frames moves the shared clock.
			if (caches.kind === "ownTarget") this.beginTargetFrame(caches.targetId);

			const submit = () =>
				submitOffscreenRender({
					device,
					canvasFormat: this.output.format,
					sceneRenderer,
					// They can be dropped while this waits between renders.
					docCaches: documentCaches.acquire(documentCacheKey),
					targetCaches: td?.caches ?? null,
					sceneTextures,
					exposurePipelines:
						opts.document.hdr?.enabled && !opts.withoutHdrExposure
							? this.getExportOutputPipelines(device, resources)
							: null,
					presentTexture:
						opts.presentToCanvas && td ? td.context.getCurrentTexture() : null,
					width,
					height,
					opts,
				});
			let texture = submit();
			// Drawing a brush starts to load the picture of its tip, and the result of
			// one filter can be the input of the next.
			const settle = async (): Promise<boolean> => {
				const loads = resources.brushTextures.listPendingLoads();
				await Promise.all(loads);
				const hasNewResults =
					caches.kind !== "liveTarget" &&
					this.filterRenderer &&
					(await awaitWithFramePump(
						this.filterRenderer.settleDeferredResults(),
						this.callbacks.onPumpFrame,
					));
				return loads.length > 0 || hasNewResults === true;
			};
			for (let renders = 1; await settle(); renders++) {
				if (renders === MAX_EXPORT_RENDERS) {
					console.warn("An export never came to a final result");
					break;
				}
				texture?.destroy();
				if (this.device !== device) return null;
				texture = submit();
			}
			return texture ? { texture, width, height } : null;
		} finally {
			ownSceneTextures?.destroy();
			imageTextures.endExport();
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
			caches: opts?.targetId
				? { kind: "ownTarget", targetId: opts.targetId }
				: { kind: "none", releasePools: true },
			changedElements: opts?.changedElements,
			presentToCanvas: opts?.presentToCanvas,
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
		{
			targetId,
			changedElements,
		}: { targetId: string; changedElements?: FrameRequest["changedElements"] },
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
			caches: { kind: "ownTarget", targetId },
			changedElements,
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
		return (
			result && this.readImageData(result.texture, { unpremultiply: true })
		);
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
			caches: { kind: "none", releasePools: true },
		});
		if (!result) return null;

		const { texture, width, height } = result;
		if (!this.device) {
			texture.destroy();
			return null;
		}
		const pixels = new Float32Array(
			await readbackTexture(this.device, texture, this.callbacks.onPumpFrame),
		);
		unpremultiplyPixels(pixels, 1);
		return { pixels, width, height };
	}

	/** Read a rendered texture back, and destroy it. Null when the device is
	 *  gone. */
	private async readImageData(
		texture: GPUTexture,
		options: { unpremultiply: boolean },
	): Promise<ImageData | null> {
		if (!this.device) {
			texture.destroy();
			return null;
		}
		return readbackImageData(
			this.device,
			texture,
			this.callbacks.onPumpFrame,
			options,
		);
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
		const td = this.targets.get(targetId)?.resources;
		if (!td || !this.device) return Promise.resolve(null);
		return awaitWithFramePump(
			td.presenter.readDocumentPixel(worldX, worldY),
			this.callbacks.onPumpFrame,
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
			caches: { kind: "none", releasePools: false },
			paintArtboardBackgrounds: opts?.paintArtboardBackgrounds,
			withoutHdrExposure: opts?.withoutHdrExposure,
		});
		return (
			result && this.readImageData(result.texture, { unpremultiply: false })
		);
	}

	/** @see computeDocumentContentBounds */
	public computeDocumentContentBounds(document: Document): ExportBounds | null {
		return computeDocumentContentBounds(
			document,
			this.getFilterCapabilities(document.id),
		);
	}

	/** Limits of the GPU device in use, or `null` before it is initialized. */
	public get deviceLimits(): GPUSupportedLimits | null {
		return this.device?.limits ?? null;
	}

	/** Device texture-size limit for sizing analysis rasters (4096 before init). */
	public getMaxTextureDimension(): number {
		return this.deviceLimits?.maxTextureDimension2D ?? 4096;
	}

	/** @see computeElementsExportBounds */
	public computeElementsExportBounds(
		elementIds: readonly string[],
		document: Document,
	): ExportBounds | null {
		return computeElementsExportBounds(
			elementIds,
			document,
			this.getFilterCapabilities(document.id),
		);
	}

	private getFilterCapabilities(
		documentId: string,
	): FilterCapabilityLookup | null {
		const { filterRenderer } = this;
		return (
			filterRenderer && {
				getHandler: (processor) => filterRenderer.getHandler(processor),
				geometryResults: this.getGeometryResults(documentId),
			}
		);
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
			caches: { kind: "none", releasePools: false },
			elementFilter: new Set(elementIds),
		});
		return (
			result && this.readImageData(result.texture, { unpremultiply: true })
		);
	}

	/**
	 * Render a viewport to an rgba8unorm texture (for visual regression tests
	 * and other consumers that need a GPU texture rather than ImageData).
	 * With `liveTarget`, the picture is drawn as that canvas draws its frames,
	 * with its caches. Without it, the picture has full quality.
	 */
	// lint-unused-ignore: renders frames for visual tests
	public async renderViewportToTexture(
		viewport: Viewport,
		document: Document,
		canvasWidth: number,
		canvasHeight: number,
		backgroundColor: RawRGBA = { r: 1, g: 1, b: 1, a: 1 },
		changedElements?: FrameRequest["changedElements"],
		transientElements?: FrameRequest["transientElements"],
		liveTarget?: CanvasTarget<RenderCanvas>,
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
			caches: liveTarget
				? { kind: "liveTarget", targetId: liveTarget.id }
				: { kind: "none", releasePools: false },
			disableViewportCulling,
		});
		return result?.texture ?? null;
	}

	/** Add a filter that the engine does not come with. Resolves when it can
	 *  draw, or at once while there is no device. It stays registered when the
	 *  device is lost. Rejects when the id is taken or the filter fails to start.
	 *  One that failed to start can be registered again. */
	public async registerFilter(definition: AnyFilterDefinition): Promise<void> {
		if (this.filterDefinitions.has(definition.id)) {
			throw new Error(`Filter "${definition.id}" is already registered`);
		}
		assertSupportedAbi(definition);
		// Set before the wait, so that a device that is replaced meanwhile gets the
		// filter too.
		this.filterDefinitions.set(definition.id, definition);
		const { device, filterRenderer } = this;
		if (!device || !filterRenderer) return;
		const handler = createFilterHandler(definition, filterRenderer);
		try {
			await handler.initialize(device, this.output.format);
		} catch (error) {
			handler.destroy();
			// A new device that replaced this one meanwhile starts the filter itself.
			if (this.filterRenderer !== filterRenderer) return;
			this.filterDefinitions.delete(definition.id);
			throw error;
		}
		if (this.filterRenderer !== filterRenderer) {
			handler.destroy();
			return;
		}
		filterRenderer.registerHandler(definition.id, handler);
		this.resources?.documentCaches.noteRegisteredFilter();
		this.callbacks.onRequestRender?.();
	}

	/** Where the results of geometry filters are kept for a document. It is
	 *  undefined without a device, as there are no filters then either. */
	public getGeometryResults(
		documentId: string,
	): GeometryResultMemo | undefined {
		return this.resources?.documentCaches.acquire(documentId)
			.geometryFilterMemo;
	}

	public destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;

		this.cancelScheduledRecovery();
		this.releaseGPUResources();
		this.targets.clear();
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
		this.callbacks.onDeviceLost?.();

		this.scheduleRecovery();
	}

	private scheduleRecovery(): void {
		if (this.destroyed) return;
		if (this.recovery.attempt >= MAX_RECOVERY_ATTEMPTS) {
			console.error(
				`WebGPU recovery failed after ${this.recovery.attempt} attempts. Giving up.`,
			);
			this.callbacks.onDeviceRecoveryFailed?.();
			return;
		}

		const delay = BASE_RECOVERY_DELAY_MS * 2 ** this.recovery.attempt;
		this.recovery.attempt++;

		console.log(
			`WebGPU recovery attempt ${this.recovery.attempt}/${MAX_RECOVERY_ATTEMPTS} in ${delay}ms`,
		);

		this.recovery.timer = setTimeout(() => {
			this.recovery.timer = null;
			this.attemptRecovery();
		}, delay);
	}

	/** Returns whether a recovery was due. */
	private cancelScheduledRecovery(): boolean {
		if (this.recovery.timer === null) return false;
		clearTimeout(this.recovery.timer);
		this.recovery.timer = null;
		return true;
	}

	/** Replace the device, and set up the canvases on the new one. Returns
	 *  whether there is a device. */
	private async recreateDevice(): Promise<boolean> {
		// A context stays bound to its device until it is configured again.
		for (const { target } of this.targets.values()) {
			target.unconfigureContext();
		}
		this.releaseGPUResources();

		this.#pendingDeviceReInit = this.initDevice();
		const success = await this.#pendingDeviceReInit;
		this.#pendingDeviceReInit = null;
		if (!success) return false;
		for (const { target, kind, resources } of this.targets.values()) {
			// Another caller that waited for the device may have set it up already.
			if (resources) continue;
			await this.initCanvasTarget(target, kind);
		}
		return true;
	}

	private async attemptRecovery(): Promise<void> {
		if (this.destroyed) return;
		if (this.#pendingDeviceReInit) {
			const success = await this.#pendingDeviceReInit;
			if (success) {
				this.callbacks.onDeviceRestored?.();
				return;
			}
		}

		if (await this.recreateDevice()) {
			console.log("WebGPU device recovered successfully");
			this.callbacks.onDeviceRestored?.();
		} else {
			console.warn("WebGPU recovery attempt failed");
			this.scheduleRecovery();
		}
	}

	/**
	 * Release one target's GPU resources and unregister it. The HDR switch and
	 * the recovery of a lost device configure every registered canvas again,
	 * which fails for one that is gone.
	 *
	 * The CanvasTarget itself is owned by the caller and is not disposed here.
	 */
	public disposeCanvasTarget(target: CanvasTarget<RenderCanvas>): void {
		const entry = this.targets.get(target.id);
		if (!entry) return;
		if (entry.kind === "isolated") {
			this.resources?.documentCaches.dropAll((key) =>
				key.startsWith(this.getDocumentCacheKey(target.id, "")),
			);
		}
		this.targets.delete(target.id);
		this.targetsInRenderCycle.delete(target.id);
		if (!entry.resources) return;
		destroyTargetData(entry.resources);
		this.resources?.imageTextures.release(target.id);
		this.distributeGpuCacheBudget();
	}

	/** The GPU resources of every canvas. Empty while there is no device. */
	private listTargetResources(): TargetData[] {
		return [...this.targets.values()].flatMap(
			({ resources }) => resources ?? [],
		);
	}

	/** An isolated target draws documents that reuse the live one's id with
	 *  other content, so it gets caches of its own. */
	private getDocumentCacheKey(targetId: string, documentId: string): string {
		return this.targets.get(targetId)?.kind === "isolated"
			? `${targetId}\0${documentId}`
			: documentId;
	}

	/** Give every open target an equal share of the GPU cache budget. */
	private distributeGpuCacheBudget(): void {
		const openTargets = this.listTargetResources();
		if (openTargets.length === 0) return;
		const bytes = Math.floor(this.gpuCacheBudgetBytes / openTargets.length);
		this.targetCacheBudgetBytes = bytes;
		const { mixStrokeResults } = splitGpuCacheBudget(bytes);
		for (const { sceneRenderer, caches } of openTargets) {
			sceneRenderer.setGpuCacheBudgetBytes(bytes);
			caches.mixStrokes.maxBytes = mixStrokeResults;
		}
		this.resources?.offscreenSceneRenderer.setGpuCacheBudgetBytes(bytes);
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
			this.resources?.gradients.beginFrame();
			this.resources?.meshGradients.beginFrame();
			this.resources?.imageTextures.beginFrame();
		}
		this.targetsInRenderCycle.add(targetId);
	}

	private releaseGPUResources(): void {
		const device = this.device;
		this.device = null;

		for (const entry of this.targets.values()) {
			if (entry.resources) destroyTargetData(entry.resources);
			entry.resources = null;
		}

		if (this.resources) destroyDeviceResources(this.resources);
		this.resources = null;
		for (const handler of this.filterRenderer?.getHandlers().values() ?? []) {
			handler.destroy?.();
		}
		this.filterRenderer?.destroy();
		this.#filterRenderer = null;
		this.targetsInRenderCycle.clear();

		if (device && !this.disposedDevices.has(device)) {
			this.disposedDevices.add(device);
			device.destroy();
		}
	}

	private async createSharedResources(device: GPUDevice): Promise<void> {
		const filterRenderer = new FilterRenderer(device, () =>
			this.callbacks.onRequestRender?.(),
		);
		// Set before the filters are listed, so that `registerFilter` starts the
		// ones that come later.
		this.#filterRenderer = filterRenderer;
		const filterHandlers = [...this.filterDefinitions.values()].map(
			(definition) =>
				[
					definition.id,
					createFilterHandler(definition, filterRenderer),
				] as const,
		);
		await Promise.all(
			filterHandlers.map(async ([id, handler]) => {
				try {
					await handler.initialize(device, this.output.format);
				} catch (error) {
					if (BUILTIN_FILTER_IDS.has(id)) throw error;
					// The rest of the engine works without a filter of the host app.
					console.error(`Failed to initialize the filter "${id}"`, error);
					handler.destroy();
					// The host can register it again.
					this.filterDefinitions.delete(id);
					return;
				}
				filterRenderer.registerHandler(id, handler);
			}),
		);
		// The release of a device lost meanwhile did not know the handlers that
		// were still starting.
		if (this.#filterRenderer !== filterRenderer) {
			for (const handler of filterRenderer.getHandlers().values()) {
				handler.destroy?.();
			}
			return;
		}

		const brushTextures = new BrushTextureStore(device);
		await brushTextures.loadDefaultTextures();
		if (this.device !== device) {
			brushTextures.destroy();
			return;
		}

		const textRenderer = new TextRenderer(
			new TextLayoutEngine(this.fontManager),
		);
		textRenderer.setDocumentResolver(this.textDocumentResolver);

		const gradients = new GradientTextureGenerator(device);
		const meshGradients = new MeshGradientTextureGenerator(device);
		const imageTextures = new ImageTextureStore(
			device,
			// An arrived image is redrawn over the cached composite where it lies.
			() =>
				(
					this.callbacks.onRequestPartialRender ??
					this.callbacks.onRequestRender
				)?.(),
			imageTextureBudgetBytes(this.gpuCacheBudgetBytes),
			(providerId) => this.callbacks.getExternalSourceProvider?.(providerId),
			{
				resolve: (request) =>
					this.callbacks.customElementPictures?.resolve(request) ?? null,
				prepareForExport: async (request) =>
					this.callbacks.customElementPictures?.prepareForExport(request),
			},
		);

		const canvasFormat = this.output.format;
		const sharedLayouts = new SharedBindLayouts(device);
		const sceneRendererOptions = {
			device,
			canvasFormat,
			sharedLayouts,
			blitPipelines: createBlitPipelines(device, sharedLayouts, canvasFormat),
			pathPipelines: createPathPipelines(device, sharedLayouts, canvasFormat),
			paintResources: createPaintResources(
				sharedLayouts,
				gradients,
				meshGradients,
			),
			imageTextures,
			brushTextures,
			filterRenderer,
			textRenderer,
		};
		this.resources = {
			sharedLayouts,
			sceneRendererOptions,
			documentCaches: createDocumentCacheRegistry(device),
			offscreenSceneRenderer: new SceneRenderer({
				...sceneRendererOptions,
				imageHolderId: OFFSCREEN_IMAGE_HOLDER_ID,
			}),
			imageTextures,
			brushTextures,
			textRenderer,
			gradients,
			meshGradients,
			exportOutputPipelines: null,
		};
	}

	/** Keep an idle canvas presenting while a filter waits for its pixels. */
	private async pumpDeferredResults(): Promise<void> {
		const { filterRenderer } = this;
		if (this.isPumpingResults || !filterRenderer?.hasPendingResults) return;
		this.isPumpingResults = true;
		try {
			await awaitWithFramePump(
				filterRenderer.settleDeferredResults(),
				this.callbacks.onPumpFrame,
			);
		} finally {
			this.isPumpingResults = false;
		}
	}

	private getExportOutputPipelines(
		device: GPUDevice,
		resources: DeviceResources,
	): StoreOutputPipelines {
		resources.exportOutputPipelines ??= createStoreOutputPipelines(
			device,
			resources.sharedLayouts,
			this.output.format,
		);
		return resources.exportOutputPipelines;
	}
}

function destroyDeviceResources(resources: DeviceResources): void {
	resources.offscreenSceneRenderer.destroy();
	resources.exportOutputPipelines?.destroy();
	resources.documentCaches.destroyAll();
	resources.sharedLayouts.destroy();
	resources.brushTextures.destroy();
	resources.imageTextures.destroy();
	resources.gradients.destroy();
	resources.meshGradients.destroy();
}

function destroyTargetData(td: TargetData): void {
	td.presenter.destroy();
	td.sceneRenderer.destroy();
	td.caches.destroy();
	td.uiLayer.destroy();
	td.uniformBuffer.destroy();
}

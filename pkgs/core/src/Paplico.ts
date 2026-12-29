import { proxy, ref, snapshot, subscribe } from "valtio";
import { subscribeKey } from "valtio/utils";
import * as Y from "yjs";
import { readStoredBrushSize } from "./brush/access";
import {
	type BrushStrokePreviewOptions,
	createBrushStrokePreviewScene,
} from "./brush/strokePreview";
import {
	attachCollaboration,
	type CollaborationDocumentMode,
} from "./collaboration/attachCollaboration";
import type { ICollaboration } from "./collaboration/ICollaboration";
import { LiveStrokeSync } from "./collaboration/liveStroke";
import { YjsProvider } from "./collaboration/YjsProvider";
import { buildSoftProofLut } from "./color/ColorEngine";
import type { BuiltinIccProfileId, ProofProfileRef } from "./color/types";
import { CustomElementRegistry } from "./customElement/CustomElementRegistry";
import type { CustomElementDefinition } from "./customElement/defineCustomElement";
import { localAppearances } from "./document/appearancePresets";
import { PAPLICO_MIN_ZOOM_SCALE } from "./document/constants";
import { DefIndex } from "./document/DefIndex";
import {
	type DocumentEvaluator,
	type DocumentEvaluatorHandle,
	DocumentEvaluatorStack,
	type EvaluatedChangeNotification,
	TOOL_PREVIEW_EVALUATOR_PRIORITY,
	type TransientElementEntry,
} from "./document/DocumentEvaluatorStack";
import { collectEditablePaths } from "./document/editablePaths";
import { isUsableAsSubFilter } from "./document/elementGeometry/filterCapabilities";
import {
	createDefaultColor,
	createEmbeddedFileFromBytes,
	createIdentityTransform,
} from "./document/factory";
import {
	collectEditableLayers,
	collectLayersInDrawOrder,
	findLayer,
	isLayerNodeLocked,
	type LayerListView,
	listLayers,
} from "./document/layerTree";
import { normalizeDocumentMaps } from "./document/resources";
import { SpatialIndex } from "./document/SpatialIndex";
import { TextDependencyIndex } from "./document/TextDependencyIndex";
import { PaplicoMaskEdit } from "./editSessions/PaplicoMaskEdit";
import {
	PATTERN_EDIT_ORIGIN,
	PaplicoPatternEdit,
} from "./editSessions/PaplicoPatternEdit";
import { PaplicoError } from "./errors";
import type { DocumentMigrator } from "./io/documentMigration";
import { renderPdfPreviewPages } from "./io/export/pdfPreviewPages";
import { renderElementsToPNG } from "./io/export/renderElementsToPNG";
import type { ExportContext, ExportResult, IExporter } from "./io/export/types";
import { gcDocument } from "./io/papf/gc";
import { serializeDocument } from "./io/papf/writer";
import { PaplicoCommands } from "./PaplicoCommands";
import { PaplicoSelection } from "./PaplicoSelection";
import {
	defaultShortcutCommands as Cmds,
	type KeySpec,
	PaplicoShortcuts,
} from "./PaplicoShortcuts";
import { PaplicoTools } from "./PaplicoTools";
import { CanvasTarget, type RenderCanvas } from "./renderer/CanvasTarget";
import { DocumentChangeSubscriber } from "./renderer/DocumentChangeSubscriber";
import type { ExternalSourceProvider } from "./renderer/ExternalSourceProvider";
import type { AnyFilterDefinition } from "./renderer/filters/shared/defineFilter";
import {
	RenderOrchestrator,
	RenderStrategy,
} from "./renderer/RenderOrchestrator";
import {
	type RenderOutputRegion,
	RenderOutputTarget,
} from "./renderer/RenderOutputTarget";
import {
	type DirtyReason,
	EDITOR_VIEW_ONLY_REASONS,
	RenderScheduler,
} from "./renderer/RenderScheduler";
import { createRendererState } from "./renderer/rendererState";
import type {
	ChangedElements,
	RendererState,
	UIOverlayState,
} from "./renderer/types";
import { buildEraserOverlay } from "./renderer/ui/builders/eraser";
import { buildPerspectiveGuideOverlay } from "./renderer/ui/builders/perspectiveGuides";
import type { WorldBounds } from "./renderer/ui/builders/text";
import { buildTextEditOverlay } from "./renderer/ui/builders/textEdit";
import { buildToolCursorOverlay } from "./renderer/ui/builders/toolCursor";
import { GuideOverlay } from "./renderer/ui/GuideOverlay";
import { hitTestOverlays } from "./renderer/ui/hitTest";
import { OVERLAY_KEYS, type OverlayKey } from "./renderer/ui/overlayKeys";
import {
	setArtboardSelectionOverlay,
	setFontMissingOverlay,
	setHoverOverlay,
	setOverlayEntry,
	setSelectionOverlay,
	setTextOverflowOverlay,
} from "./renderer/ui/overlaySink";
import type { UIOverlay } from "./renderer/ui/primitives";
import { OVERLAY_Z, UI_THEME } from "./renderer/ui/theme";
import type {
	ArtboardSelectionUIData,
	SelectionUIData,
} from "./renderer/ui/types";
import { getScene3DServiceSync, loadScene3DService } from "./scene3d";
import {
	computePerspectiveGuides,
	guideSourceAffectedByDelta,
	type PerspectiveGuideData,
} from "./scene3d/perspective/vanishingPoints";
import {
	type AnyArtObject,
	type Artboard,
	type BoundingBox,
	type Color,
	cloneAppearance,
	colorToRawRGBA,
	type Document,
	type DocumentResource,
	expandArtboardToBleed,
	type FillAppearance,
	type FillColor,
	type Filter,
	generateUid,
	getArtboardBounds,
	getTransform,
	isAppearancePresetRef,
	isBinaryResource,
	isScene3D,
	isText,
	type Layer,
	type Path,
	type RawRGBA,
	type Scene3DDef,
	type Scene3DElement,
	type StrokeAppearance,
	type StrokeColor,
	type TextElement,
	toRGBColor,
	type Viewport,
} from "./schema";
import { TimelapseExporter } from "./timelapse/TimelapseExporter";
import { TimelapsePlayer } from "./timelapse/TimelapsePlayer";
import { TimelapsePreviewSurface } from "./timelapse/TimelapsePreviewSurface";
import { TimelapseRecorder } from "./timelapse/TimelapseRecorder";
import type { TimelapseChangeSet } from "./timelapse/timelapseIndex";
import type { PlaybackState, TimelapseFrame } from "./timelapse/types";
import { ArtboardTool } from "./tools/ArtboardTool";
import { BucketFillTool } from "./tools/BucketFillTool";
import { EraserTool } from "./tools/EraserTool";
import { EyedropperTool } from "./tools/EyedropperTool";
import { FreeTransformTool } from "./tools/FreeTransformTool";
import { GradientTool } from "./tools/GradientTool";
import { MeshDeformTool } from "./tools/MeshDeformTool";
import { PathEditTool } from "./tools/PathEditTool";
import { PathTool } from "./tools/PathTool";
import { type PenStrokeRecord, PenTool } from "./tools/PenTool";
import { ReflectTool } from "./tools/ReflectTool";
import { createSelectionUIData } from "./tools/resizeHandleHelper";
import { Scene3DController } from "./tools/Scene3DController";
import { Scene3DTool } from "./tools/Scene3DTool";
import { SelectTool } from "./tools/SelectTool";
import { ShapeTool } from "./tools/ShapeTool";
import { SkewTool } from "./tools/SkewTool";
import { StrokeWidthEditTool } from "./tools/StrokeWidthEditTool";
import { TextTool } from "./tools/TextTool";
import type { TextToolController } from "./tools/TextToolController";
import type { Tool } from "./tools/Tool";
import { ToolContext } from "./tools/ToolContext";
import {
	type CustomToolType,
	createToolSettings,
	isSameShape,
	SHAPE_PRESETS,
	type ToolSettings,
	type ToolType,
} from "./tools/toolSettings";
import type { FontLoader } from "./typography/fonts/FontLoader";
import { FontManager } from "./typography/fonts/FontManager";
import { loadTextFonts } from "./typography/loadTextFonts";
import { TextInteraction } from "./typography/TextInteraction";
import {
	DocumentPointerDispatcher,
	type DocumentPointerInput,
	type DocumentPointerPhase,
} from "./ui/DocumentPointerDispatcher";
import { PaplicoUI } from "./ui/PaplicoUI";
import {
	type ExtractedAppearance,
	extractAppearance as extractAppearanceFromArtObject,
	filterOutContainerDescendants,
	getGradientTargetFill,
} from "./utils/elementQuery";
import { Emitter } from "./utils/emitter";
import { arcLengthOfNearestSpinePoint } from "./utils/geometry/generate/blendInterpolation";
import {
	collectSelectionOutlines,
	shouldDashSelectionBounds,
} from "./utils/geometry/generate/selectionOutlines";
import { buildArcLengthTable } from "./utils/geometry/measure/arcLength";
import { brandWorldBBox } from "./utils/geometry/primitives/box";
import {
	applyTransformToPoint,
	clientToWorld,
	composeTransforms,
	screenToWorld,
} from "./utils/geometry/space/coordinates";
import { resolveSelectionFrame } from "./utils/geometry/space/selectionFrame";
import { assertNonNull, createNullProtoRecord, deepClone } from "./utils/lang";
import { transformPressure } from "./utils/pressureCurve";
import { awaitWithFramePump } from "./utils/wgpu-utils";

type PaplicoEventMap = {
	sizeChange: { width: number; height: number };
	deviceLost: undefined;
	deviceRestored: undefined;
	deviceRecoveryFailed: undefined;
	/**
	 * A collaboration was attached or detached. getCollaboration() is a plain
	 * getter, so anything that renders presence needs this to know when to
	 * re-read it — otherwise it only learns on an unrelated re-render.
	 */
	collaborationChanged: undefined;
	/** The joined room has synced and its document is at this client's schema. */
	collaborationReady: undefined;
	/** `null` means the primary target serves as the active one. */
	activeCanvasTargetChange: { targetId: string | null };
	eyedropperPick: {
		strokeColor: StrokeColor | null;
		fillColor: FillColor | null;
		pixelPick?: boolean;
	};
	/** A copy or cut could not write to the system clipboard. */
	clipboardWriteFailed: { error: unknown };
	/** A drawing tool refused a stroke because the current layer is locked. */
	layerLockedDrawAttempt: { targetId: string | null };
};

export interface PaplicoOptions {
	textToolController?: TextToolController;
	filterShortcutEvents?: (event: KeyboardEvent) => false | undefined;
	/**
	 * Loaders text fonts resolve through. A text style names one by
	 * `FontSource.loaderId`; ids must be unique.
	 */
	fontLoaders: FontLoader[];
	/**
	 * Where the built-in Noto Sans JP fallback font is served. Text that no
	 * loaded font covers renders with it.
	 */
	fallbackFontUrl?: string;
	/**
	 * Resolves raw bytes of a builtin ICC profile. Injected from infra so core
	 * stays platform-agnostic (it never fetches /assets/icc/ itself).
	 */
	getBuiltinProfileBytes: (id: BuiltinIccProfileId) => Promise<Uint8Array>;
	/**
	 * Writes a document as papf in place of the engine's own writer, for a
	 * host that runs `serializeDocument` off the engine's thread. It must copy
	 * the document before it first yields, because later edits change the
	 * object it receives.
	 */
	serializeDocument?: typeof serializeDocument;
	/**
	 * Brings documents, rooms, recordings and clipboard contents written by an
	 * older version of Paplico up to the current schema. Pass the
	 * `documentMigrator` of `@paplico/migrations`. Without one, opening an
	 * older document throws a `PaplicoError` with the code `MIGRATOR_REQUIRED`.
	 */
	migrator?: DocumentMigrator;
	/**
	 * Pull-based external pixel source providers keyed by `provider.id` (for
	 * example video or procedural frame providers). Additional providers may be
	 * registered later via {@link Paplico.registerExternalSourceProvider} and
	 * removed via {@link Paplico.unregisterExternalSourceProvider}.
	 */
	externalSourceProviders?: ExternalSourceProvider[];
	/**
	 * Elements that the host defines with `defineCustomElement`. More can be
	 * added later with {@link Paplico.registerCustomElement}.
	 */
	customElements?: CustomElementDefinition<unknown>[];
	/** Filters that the engine does not come with. More can be added later with
	 *  {@link Paplico.registerFilter}. */
	filters?: AnyFilterDefinition[];
	/**
	 * GPU memory the renderer's caches may keep across frames, shared equally
	 * by the open canvases. Textures a frame is drawing with are not counted.
	 * Image textures may hold half of this amount on top of it.
	 * Defaults to 1600 MiB.
	 */
	gpuCacheBudgetBytes?: number;
	/**
	 * Width of the band around the view that is drawn ahead, in CSS px per
	 * side. A pan inside it only moves the frame already drawn. Every
	 * view-sized GPU texture grows by it, so a host short on GPU memory passes
	 * less. Defaults to 256.
	 */
	panMarginPx?: number;
	/**
	 * Resolution the document is drawn at, relative to the canvas's backing
	 * store, above 0 and up to 1. Below 1 the document is drawn with fewer
	 * pixels and stretched over the canvas, which takes less GPU memory. Tool
	 * overlays keep the full resolution. Defaults to 1.
	 */
	documentResolutionScale?: number;
}

/** What a serialized document holds beyond the document itself. */
interface DocumentExportOptions {
	/** Write the timelapse recording. Defaults to true. */
	timelapse?: boolean;
	/**
	 * The source path written for each linked file, given its stored one.
	 * `undefined` writes the file without its link. The document keeps its
	 * own paths either way. Defaults to the stored path.
	 */
	rewriteSourcePath?: (sourcePath: string) => string | undefined;
	/**
	 * Data the host app keeps with the file. `importDocument` hands it back
	 * without the engine reading it.
	 */
	appData?: Record<string, unknown>;
}

/**
 * Outcome of a soft proof LUT build. `superseded` means a newer build or a
 * disable owns the proof state, so the caller must leave it untouched.
 */
type SoftProofBuildResult = "applied" | "unavailable" | "superseded";

/**
 * Tools that draw their own selection UI. Under them the default selection
 * frame shows only where the tool itself asked for it.
 */
const TOOLS_WITH_OWN_SELECTION_UI: ReadonlySet<ToolType> = new Set([
	"path-edit",
	"mesh-deform",
	"stroke-width-edit",
]);

export type PublicUIState = Readonly<
	Pick<
		RendererState,
		| "document"
		| "viewports"
		| "currentLayerId"
		| "canUndo"
		| "canRedo"
		| "selectedElementIds"
		| "selectionBounds"
		| "keyObjectId"
		| "selectedArtboardId"
		| "uiOverlayState"
		| "patternEditSession"
		| "maskEditSession"
		| "toolSession"
		| "scene3dEditingElementId"
		| "scene3dSelectedNodeId"
		| "scene3dEditorCamera"
		| "editingScopeStack"
		| "hdrSupported"
	>
>;

// --- Paplico Class ---

/**
 * Paplico - Main application class
 * Manages renderer, tools, UI input handling, collaboration, spatial index, and document commands
 *
 * Usage:
 *   const paplico = await Paplico.create(canvas);
 *   paplico.startRendering();
 */
export class Paplico extends Emitter<PaplicoEventMap> {
	private readonly rendererStore: RendererState;

	public readonly uiState: PublicUIState;
	public readonly commands!: PaplicoCommands;
	public readonly selection!: PaplicoSelection;
	public readonly patternEdit!: PaplicoPatternEdit;
	public readonly maskEdit!: PaplicoMaskEdit;
	public readonly spatialIndex!: SpatialIndex;
	public readonly shortcuts!: PaplicoShortcuts;

	private renderer: RenderOrchestrator;
	private readonly externalFilters = proxy<AnyFilterDefinition[]>([]);
	private readonly externalSourceProviders = new Map<
		string,
		{ provider: ExternalSourceProvider; unsubscribe: (() => void) | null }
	>();
	private readonly pendingInvalidatedProviderIds = new Set<string>();
	private isExternalPictureFlushQueued = false;
	private readonly customElements = new CustomElementRegistry((customType) =>
		this.invalidateCustomElements(customType),
	);
	private readonly pendingInvalidatedCustomTypes = new Set<string>();
	private canvasTargets = new Map<string, CanvasTargetEntry>();
	private renderOutputTargets = new Map<string, RenderOutputTargetEntry>();
	private primaryTargetId: string | null = null;
	private _virtualShiftKey = false;
	/** Whether a loaded resource still has to drop the cached composite frame.
	 *  A gesture keeps blitting the cache, so the drop waits for the first
	 *  frame that re-renders. */
	private documentCacheInvalidationOwed = false;
	private tool: Tool | null = null;
	private toolContext!: ToolContext;
	private yjsProvider!: YjsProvider;
	private collaboration: ICollaboration | null = null;
	private liveStrokeSync: LiveStrokeSync | null = null;
	/** Aborted when the current collaboration connection is dropped. */
	private collaborationAbort: AbortController | null = null;
	/** The joined room was written by a newer client, so it is only viewed. */
	private roomSchemaNewer = false;

	private valtioUnsubscribes: Array<() => void> = [];
	private readonly renderChangeSubscriber: DocumentChangeSubscriber;
	private readonly evaluatorStack: DocumentEvaluatorStack;
	private localStrokePreview: TransientElementEntry | null = null;
	private readonly localStrokePreviewEvaluatorHandle: DocumentEvaluatorHandle;
	private readonly defIndex = new DefIndex();
	private readonly textDepIndex = new TextDependencyIndex();
	private readonly textInteraction = new TextInteraction({
		getDocument: () => this.rendererStore.document,
		getSpatialIndex: () => this.spatialIndex,
		textDepIndex: this.textDepIndex,
		getTextRenderer: () => this.renderer?.getTextRenderer() ?? null,
		getHitTolerance: () =>
			UI_THEME.hitTolerancePx /
			(this.getPrimaryTarget()?.getViewport()?.zoom ?? 1),
	});
	private textOverflowRefreshSeq = 0;
	private lastTextOverflowBadgeKey: string | null = null;
	private textOverflowRefreshTimer: ReturnType<typeof setTimeout> | null = null;
	private fontMissingRefreshSeq = 0;
	private lastFontMissingKey: string | null = null;
	private fontMissingRefreshTimer: ReturnType<typeof setTimeout> | null = null;
	private _isDrawing = false;
	private readonly documentPointer = new DocumentPointerDispatcher({
		getTool: () => this.tool,
		isDrawing: () => this._isDrawing,
		setDrawing: (drawing) => {
			this._isDrawing = drawing;
		},
		requestRender: () => this.markDirty("selection"),
	});
	private activeTarget: CanvasTarget | null = null;
	public readonly textToolController: TextToolController | null = null;
	private timelapseRecorder: TimelapseRecorder = new TimelapseRecorder((id) =>
		this.spatialIndex.getWorldBounds(id),
	);
	/**
	 * Object delta of the transaction currently being committed. YjsProvider
	 * registers its `update` listener first, so by the time the timelapse
	 * listener runs the delta is settled and the SpatialIndex already holds
	 * post-update bounds.
	 */
	private pendingTimelapseChanges: TimelapseChangeSet | null = null;

	private readonly toolSettings: ToolSettings;
	public readonly tools: PaplicoTools;
	public readonly fonts: FontManager;
	private currentToolType: ToolType;

	// --- Scene3D subsystem (lazy three.js runtime) ---
	private readonly scene3dController = new Scene3DController();
	/** Set once loadScene3DService has been kicked (dedupe guard). */
	private scene3dLoadRequested = false;
	/** Per-scene node previews for gizmo drags (Yjs-bypassing). */
	private readonly scene3dDefPreviews = new Map<string, Scene3DDef>();
	/** Element whose scene editor opens once the scene3d tool is created. */
	private pendingScene3DEditorElementId: string | null = null;
	/** Scene3d element the perspective ruler derives guides from. */
	private perspectiveGuideSourceId: string | null = null;
	/** Cached guide data for tools (recomputed on source changes). */
	private perspectiveGuides: PerspectiveGuideData | null = null;
	private readonly guideOverlay = new GuideOverlay({
		outlineText: async (text) => {
			const textRenderer = this.renderer?.getTextRenderer();
			if (!textRenderer) return null;
			const { outlinedPaths } =
				await textRenderer.textElementToOutlinedPaths(text);
			return outlinedPaths.map(({ path }) => path.segments);
		},
		onTextOutlined: () => this.refreshGuideOverlay(),
	});

	/** Element highlighted from outside the canvas (layer panel row hover). */
	private hoveredElementId: string | null = null;
	/** Text element ID currently holding an active `textPreviewUpdate` override. */
	private activeTextPreviewId: string | null = null;

	private filterShortcutEvents:
		| ((event: KeyboardEvent) => false | undefined)
		| null = null;
	private readonly getBuiltinProfileBytes: (
		id: BuiltinIccProfileId,
	) => Promise<Uint8Array>;
	private readonly migrator: DocumentMigrator | undefined;
	private readonly serializeDocument: typeof serializeDocument;
	private readonly gpuCacheBudgetBytes: number | undefined;
	private readonly panMarginPx: number | undefined;
	private readonly documentResolutionScale: number | undefined;

	/** Soft proof (print simulation) display state. */
	private softProof = {
		/** Whether soft proof display is enabled. */
		active: false,
		/** Monotonic counter to discard stale async LUT builds. */
		generation: 0,
		/** JSON key of the colorProfile settings the current LUT was built from. */
		settingsKey: null as string | null,
	};

	private constructor(options: PaplicoOptions) {
		super();
		this.toolSettings = createToolSettings();
		this.tools = new PaplicoTools(this.toolSettings, {
			getCurrentTool: () => this.tool,
		});
		this.currentToolType = this.toolSettings.currentTool;
		this.rendererStore = createRendererState();
		this.uiState = this.rendererStore;
		this.evaluatorStack = new DocumentEvaluatorStack(
			normalizeDocumentMaps(
				structuredClone(snapshot(this.rendererStore.document)) as Document,
			),
			{
				onEvaluatedChange: (event) => this.handleEvaluatedChange(event),
			},
		);
		this.localStrokePreviewEvaluatorHandle = this.evaluatorStack.addEvaluator({
			priority: TOOL_PREVIEW_EVALUATOR_PRIORITY,
			evaluate: (inputDoc) => {
				const entry = this.localStrokePreview;
				if (!entry || entry.element.id in inputDoc.objects) return null;
				return {
					transientElements: new Map([[entry.element.id, entry]]),
				};
			},
		});
		this.renderChangeSubscriber = new DocumentChangeSubscriber(
			this.rendererStore,
			(reason, _source, changes) => this.markDirty(reason, changes),
			{
				getSpatialIndex: () => this.spatialIndex,
				refreshToolUI: () => this.refreshToolUI(),
				syncPathToolFromDocument: () => this.syncPathToolFromDocument(),
				isArtboardToolActive: () => this.tool?.name === "artboard",
			},
		);
		this.migrator = options.migrator;
		this.fonts = new FontManager({
			loaders: options.fontLoaders,
			fallbackFontUrl: options.fallbackFontUrl,
		});
		this.gpuCacheBudgetBytes = options.gpuCacheBudgetBytes;
		this.panMarginPx = options.panMarginPx;
		this.documentResolutionScale = options.documentResolutionScale;
		this.renderer = new RenderOrchestrator(
			this.fonts,
			this.gpuCacheBudgetBytes,
			this.panMarginPx,
			this.documentResolutionScale,
		);
		this.wireTextDocumentResolver();
		// Scene3D edit isolation dims the whole composite — entering/leaving
		// the session needs a document-level re-render, not just overlays.
		this.scene3dController.onEditingChange = (elementId) => {
			this.rendererStore.scene3dEditingElementId = elementId;
			this.markDirty("editingScope");
		};
		this.scene3dController.onNodeSelectionChange = (nodeId) => {
			this.rendererStore.scene3dSelectedNodeId = nodeId;
		};
		// The scene editor's view is drawn over the finished frame, so a camera
		// move leaves the document pixels as they are.
		this.scene3dController.onEditorCameraChange = (camera) => {
			this.rendererStore.scene3dEditorCamera = camera;
			this.markDirty("selection");
		};
		this.renderer.callbacks.getExternalSourceProvider = (id) =>
			this.externalSourceProviders.get(id)?.provider;
		this.renderer.callbacks.customElementPictures = this.customElements;
		for (const definition of options.filters ?? []) {
			this.registerFilter(definition).catch(reportFilterFailure);
		}
		if (options.externalSourceProviders) {
			for (const provider of options.externalSourceProviders) {
				this.registerExternalSourceProvider(provider);
			}
		}
		for (const definition of options.customElements ?? []) {
			this.registerCustomElement(definition);
		}
		this.textToolController = options?.textToolController ?? null;
		this.textToolController?.setOnTextEditUIChange((data) => {
			this.setUIOverlay(
				OVERLAY_KEYS.sysTextEdit,
				data
					? {
							zIndex: OVERLAY_Z.textEdit,
							primitives: buildTextEditOverlay(data, UI_THEME),
						}
					: null,
			);
			this.markDirty("selection");
		});
		this.filterShortcutEvents = options?.filterShortcutEvents ?? null;
		this.getBuiltinProfileBytes = options.getBuiltinProfileBytes;
		this.serializeDocument = options.serializeDocument ?? serializeDocument;
	}

	private syncTextToolFromStore(tool: TextTool): void {
		const id = tool.editingElementId;
		if (!id) {
			tool.clampCursorToContent();
			return;
		}
		const stored = this.rendererStore.document.objects[id];
		if (stored) {
			tool.clampCursorToContent(deepClone(stored as TextElement));
		}
	}

	private registerDefaultShortcuts(): void {
		const s = this.shortcuts;

		// Edit commands
		s.registerCommand(Cmds["paplico.deleteElements"], "Edit", () => {
			const ids = [...this.rendererStore.selectedElementIds];
			if (ids.length === 0) return false;
			this.commands.deleteElements(ids);
			this.selection.clear();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.deleteElements"], {
			code: "Delete",
		});
		s.registerDefaultKeybinding(Cmds["paplico.deleteElements"], {
			code: "Backspace",
		});

		// Copy/Cut/Paste
		s.registerCommand(Cmds["paplico.copy"], "Edit", () => {
			if (this.textToolController?.isTextEditing()) {
				void this.textToolController.getTextTool()?.copyToClipboard();
				return true;
			}
			if (this.rendererStore.selectedElementIds.length === 0) return false;
			this.commands.copySelectedToClipboard();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.copy"], {
			code: "KeyC",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.cut"], "Edit", () => {
			if (this.textToolController?.isTextEditing()) {
				void this.textToolController.getTextTool()?.cutToClipboard();
				return true;
			}
			if (this.rendererStore.selectedElementIds.length === 0) return false;
			this.commands.cutSelectedToClipboard();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.cut"], {
			code: "KeyX",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.paste"], "Edit", () => {
			// Return false to let browser paste event fire →
			// PaplicoUI.handlePaste → handleDataTransfer handles
			// PAPLICO_ELEMENTS_MIME, images, SVG, and text.
			return false;
		});
		s.registerDefaultKeybinding(Cmds["paplico.paste"], {
			code: "KeyV",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.pasteToFront"], "Edit", () => {
			void this.pasteFromSystemClipboard("front");
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.pasteToFront"], {
			code: "KeyF",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.pasteToBack"], "Edit", () => {
			void this.pasteFromSystemClipboard("back");
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.pasteToBack"], {
			code: "KeyB",
			ctrlOrMeta: true,
		});

		// Undo/Redo
		s.registerCommand(Cmds["paplico.undo"], "Edit", () => {
			// commands.undo picks the session stack for itself when one is open,
			// so the toolbar button and the menu get the same routing this does.
			this.commands.undo();
			if (this.tool instanceof TextTool) {
				this.syncTextToolFromStore(this.tool);
			}
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.undo"], {
			code: "KeyZ",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.redo"], "Edit", () => {
			this.commands.redo();
			if (this.tool instanceof TextTool) {
				this.syncTextToolFromStore(this.tool);
			}
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.redo"], {
			code: "KeyZ",
			ctrlOrMeta: true,
			shift: true,
		});

		// Group/Ungroup
		s.registerCommand(Cmds["paplico.group"], "Edit", () => {
			const selectedIds = this.rendererStore.selectedElementIds;
			if (selectedIds.length < 2) return false;
			this.commands.groupSelectedElements(selectedIds);
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.group"], {
			code: "KeyG",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.ungroup"], "Edit", () => {
			const selectedIds = this.rendererStore.selectedElementIds;
			if (selectedIds.length !== 1) return false;
			const layerId = this.rendererStore.currentLayerId;
			if (!layerId) return false;
			const layer = findLayer(this.rendererStore.document.layerNodes, layerId);
			if (!layer) return false;
			const element = this.rendererStore.document.objects[selectedIds[0]];
			if (!element || element.type !== "group") return false;
			this.commands.ungroupElements(element.id);
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.ungroup"], {
			code: "KeyG",
			ctrlOrMeta: true,
			shift: true,
		});

		// Clip group
		s.registerCommand(Cmds["paplico.clipGroup"], "Edit", () => {
			if (this.rendererStore.selectedElementIds.length < 2) return false;
			this.commands.createClipGroupFromTopmost();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.clipGroup"], {
			code: "Digit7",
			ctrlOrMeta: true,
		});

		// Arrange
		s.registerCommand(Cmds["paplico.arrangeBackward"], "Arrange", () => {
			if (this.rendererStore.selectedElementIds.length !== 1) return false;
			this.commands.moveElementBackward(
				this.rendererStore.selectedElementIds[0],
			);
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.arrangeBackward"], {
			code: "BracketLeft",
			ctrlOrMeta: true,
		});
		s.registerDefaultKeybinding(Cmds["paplico.arrangeBackward"], {
			code: "BracketLeft",
			alt: true,
		});

		s.registerCommand(Cmds["paplico.arrangeForward"], "Arrange", () => {
			if (this.rendererStore.selectedElementIds.length !== 1) return false;
			this.commands.moveElementForward(
				this.rendererStore.selectedElementIds[0],
			);
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.arrangeForward"], {
			code: "BracketRight",
			ctrlOrMeta: true,
		});
		s.registerDefaultKeybinding(Cmds["paplico.arrangeForward"], {
			code: "BracketRight",
			alt: true,
		});

		// Lock / Hide
		s.registerCommand(Cmds["paplico.lockElements"], "Edit", () => {
			const ids = [...this.rendererStore.selectedElementIds];
			if (ids.length === 0) return false;
			this.commands.lockElements(ids);
			this.selection.clear();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.lockElements"], {
			code: "Digit2",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.hideElements"], "Edit", () => {
			const ids = [...this.rendererStore.selectedElementIds];
			if (ids.length === 0) return false;
			this.commands.hideElements(ids);
			this.selection.clear();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.hideElements"], {
			code: "Digit3",
			ctrlOrMeta: true,
		});

		// Navigation
		s.registerCommand(Cmds["paplico.exitEditingScope"], "Navigation", () => {
			return this.exitEditingScopeOneLevel();
		});
		s.registerDefaultKeybinding(Cmds["paplico.exitEditingScope"], {
			code: "Escape",
		});

		s.registerCommand(Cmds["paplico.exitEditingScopeAll"], "Navigation", () => {
			if (this.rendererStore.editingScopeStack.length === 0) return false;
			this.selection.exitEditingScope();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.exitEditingScopeAll"], {
			code: "Escape",
			shift: true,
		});

		// Selection commands
		s.registerCommand(Cmds["paplico.selectAll"], "Selection", () => {
			this.selection.selectAll();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.selectAll"], {
			code: "KeyA",
			ctrlOrMeta: true,
		});

		s.registerCommand(Cmds["paplico.deselectAll"], "Selection", () => {
			this.selection.clear();
			this.tool?.onDeselectAll?.();
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.deselectAll"], {
			code: "KeyA",
			ctrlOrMeta: true,
			shift: true,
		});

		// View commands
		s.registerCommand(Cmds["paplico.resetZoom"], "View", () => {
			for (const entry of this.canvasTargets.values()) {
				entry.target.setViewport({ zoom: 1, rotation: 0 });
			}
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.resetZoom"], {
			code: "Digit0",
			ctrlOrMeta: true,
		});

		// Tool commands
		const toolBindings: Array<[string, KeySpec, ToolType]> = [
			[Cmds["paplico.tool.select"], { code: "KeyV" }, "select"],
			[Cmds["paplico.tool.path"], { code: "KeyP" }, "path"],
			[Cmds["paplico.tool.pen"], { code: "KeyB" }, "pen"],
			[Cmds["paplico.tool.eraser"], { code: "KeyE" }, "eraser"],
			[Cmds["paplico.tool.pathEdit"], { code: "KeyA" }, "path-edit"],
			[Cmds["paplico.tool.text"], { code: "KeyT" }, "text"],
			[Cmds["paplico.tool.gradient"], { code: "KeyG" }, "gradient"],
			[Cmds["paplico.tool.eyedropper"], { code: "KeyI" }, "eyedropper"],
			[
				Cmds["paplico.tool.strokeWidthEdit"],
				{ code: "KeyW", shift: true },
				"stroke-width-edit",
			],
		];

		for (const [id, key, toolType] of toolBindings) {
			s.registerCommand(id, "Tools", () => {
				this.updateToolState({ currentTool: toolType });
				return true;
			});
			s.registerDefaultKeybinding(id, key);
		}

		// Shape tools (also set the shape)
		s.registerCommand(Cmds["paplico.tool.shapeRect"], "Tools", () => {
			this.tools.setShapeOption({ type: "polygon", sides: 4 });
			this.updateToolState({ currentTool: "shape" });
			return true;
		});

		s.registerCommand(Cmds["paplico.tool.shapeEllipse"], "Tools", () => {
			this.tools.setShapeOption({ type: "ellipse" });
			this.updateToolState({ currentTool: "shape" });
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.tool.shapeEllipse"], {
			code: "KeyL",
		});
		// Repeated presses step through the shape presets; entering from any other
		// tool starts at the first one.
		s.registerCommand(Cmds["paplico.tool.shapeCycle"], "Tools", () => {
			const index =
				this.toolSettings.currentTool === "shape"
					? SHAPE_PRESETS.findIndex((shape) =>
							isSameShape(shape, this.toolSettings.shapeOption),
						)
					: -1;
			this.tools.setShapeOption(
				SHAPE_PRESETS[(index + 1) % SHAPE_PRESETS.length],
			);
			this.updateToolState({ currentTool: "shape" });
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.tool.shapeCycle"], {
			code: "KeyM",
		});

		// Transform group tools: the per-tool commands carry no default key (bind
		// in settings); the group's default key is the cycle command below.
		s.registerCommand(Cmds["paplico.tool.meshDeform"], "Tools", () => {
			this.updateToolState({ currentTool: "mesh-deform" });
			return true;
		});
		s.registerCommand(Cmds["paplico.tool.skew"], "Tools", () => {
			this.updateToolState({ currentTool: "skew" });
			return true;
		});
		s.registerCommand(Cmds["paplico.tool.freeTransform"], "Tools", () => {
			this.updateToolState({ currentTool: "free-transform" });
			return true;
		});
		s.registerCommand(Cmds["paplico.tool.reflect"], "Tools", () => {
			this.updateToolState({ currentTool: "reflect" });
			return true;
		});
		// Cycle through the transform group (shape-tool style repeated presses):
		// entering from any other tool starts at the group default. mesh-deform
		// needs a selection (it bounces to select otherwise), so it is skipped
		// from the cycle while nothing is selected.
		s.registerCommand(Cmds["paplico.tool.transformCycle"], "Tools", () => {
			const cycle: ToolType[] =
				this.rendererStore.selectedElementIds.length > 0
					? ["free-transform", "mesh-deform", "skew", "reflect"]
					: ["free-transform", "skew", "reflect"];
			const index = cycle.indexOf(this.toolSettings.currentTool);
			this.updateToolState({
				currentTool:
					index === -1 ? cycle[0] : cycle[(index + 1) % cycle.length],
			});
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.tool.transformCycle"], {
			code: "KeyD",
		});
	}

	/**
	 * Create and fully initialize a Paplico instance.
	 * @throws if WebGPU initialization fails
	 */
	public static async create(
		canvas: HTMLCanvasElement,
		options: PaplicoOptions,
	): Promise<Paplico> {
		const paplico = new Paplico(options);
		await paplico._initSubsystems(canvas);

		// Phase 3: Sync initial layers and finalize
		paplico.syncInitialLayers();
		paplico.commands.ensureBuiltinBrushes();
		paplico.createTool(paplico.toolSettings.currentTool);
		paplico.setupBrushSettingsSubscription();

		return paplico;
	}

	/**
	 * Initialize all engine subsystems: GPU, canvas target, Yjs, and the
	 * downstream Valtio-backed sub-systems. Shared between create() and
	 * _devHotReload().
	 */
	private async _initSubsystems(canvas: HTMLCanvasElement): Promise<void> {
		const success = await this.renderer.initDevice();
		if (!success) {
			throw new PaplicoError(
				navigator.gpu ? "WEBGPU_INIT_FAILED" : "WEBGPU_UNSUPPORTED",
				navigator.gpu
					? "Failed to initialize WebGPU: adapter/device request failed"
					: "Failed to initialize WebGPU: WebGPU is not supported in this browser",
			);
		}

		this.rendererStore.hdrSupported = this.renderer.hdrGpuSupported;

		console.log("✅ WebGPU renderer initialized");

		Object.assign(this.renderer.callbacks, {
			onDeviceLost: () => {
				this.emit("deviceLost", undefined as unknown as undefined);
			},
			onDeviceRestored: () => {
				this.emit("deviceRestored", undefined as unknown as undefined);
				this.markDirty("document");
			},
			onDeviceRecoveryFailed: () => {
				this.emit("deviceRecoveryFailed", undefined as unknown as undefined);
			},
			// Null until the lazily loaded three.js runtime is there. Resolving that
			// load requests a render.
			getScene3DService: getScene3DServiceSync,
		} satisfies RenderOrchestrator["callbacks"]);

		// Re-evaluate font-missing outlines and the selection's axis values once a
		// still-loading font arrives, so neither stays on the not-yet-loaded state.
		this.fonts.on("fontLoaded", () => {
			if (this.currentToolType === "text") {
				this.scheduleFontMissingOutlineRefresh();
			}
			if (this.tool instanceof TextTool) this.tool.refreshSelectionStyle();
		});

		// Add initial canvas as primary target
		const primaryTarget = await this.addCanvasTarget(canvas);
		this.primaryTargetId = primaryTarget.id;

		this.initYjsProvider();

		(this as { spatialIndex: SpatialIndex }).spatialIndex = new SpatialIndex(
			this.rendererStore,
		);
		// Before start(): its first index build already needs the handlers to
		// size candidate boxes around filter-deformed shapes.
		const getGeometryResults = () =>
			this.renderer.getGeometryResults(this.rendererStore.document.id);
		this.spatialIndex.setFilterLookup({
			getHandler: (processor) =>
				this.renderer.filterRenderer?.getHandler(processor),
			get geometryResults() {
				return getGeometryResults();
			},
		});
		this.spatialIndex.start();
		this.wireTextHitTester();
		(this as { selection: PaplicoSelection }).selection = new PaplicoSelection(
			this.rendererStore,
			this.spatialIndex,
			(scopeId) => {
				if (this.patternEdit?.getSession()?.transientLayerId === scopeId) {
					return this.patternEdit.commit();
				}
				if (this.maskEdit?.getSession()?.transientLayerId === scopeId) {
					return this.maskEdit.leave();
				}
				return false;
			},
		);
		(this as { commands: PaplicoCommands }).commands = new PaplicoCommands({
			migrator: this.migrator,
			store: this.rendererStore,
			yjsProvider: this.yjsProvider,
			spatial: this.spatialIndex,
			isReadonly: () => false,
			renderElementsToPNG: (elementIds) =>
				this.renderElementsToPNG(elementIds, this.rendererStore.document, {
					// Rasterize the copied image at the document's rasterization
					// resolution (72 DPI = 1x) instead of a fixed 1x.
					scale: (this.rendererStore.document.rasterizationDpi ?? 72) / 72,
					backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
				}),
			onClipboardWriteFailed: (error) =>
				this.emit("clipboardWriteFailed", { error }),
			filterHandlerLookup: (processor) =>
				this.renderer.filterRenderer?.getHandler(processor),
			getGeometryResults,
			toolSettings: this.toolSettings,
			getTextRenderer: () => this.renderer.getTextRenderer(),
			selection: this.selection,
			scaleFilters: (filters, scaleX, scaleY) =>
				filters.map(
					(filter) =>
						this.renderer.filterRenderer?.scaleFilter(filter, scaleX, scaleY) ??
						filter,
				),
			invalidateTextCache: (elementId) =>
				this.renderer.invalidateTextCache(elementId),
			// `this.patternEdit` is assigned right after this constructor call
			// (see below) — by the time any command actually mutates the
			// document, the field is populated, so the closure resolves it
			// correctly despite being defined before the assignment.
			getMutationOrigin: () =>
				this.patternEdit?.isActive() ? PATTERN_EDIT_ORIGIN : undefined,
			// Mask edit is deliberately absent: it edits real objects in place, so
			// its edits belong in the ordinary history and undo must reach them
			// there. Pattern edit works on throwaway copies and does need its own.
			getSessionHistory: () =>
				this.patternEdit?.isActive() ? this.patternEdit : null,
			addDocumentEvaluator: (evaluator) => this.addDocumentEvaluator(evaluator),
			getAuthoringDocument: () => this.evaluatorStack.getAuthoringDocument(),
			getPreOverrideDocument: () =>
				this.evaluatorStack.getPreOverrideDocument(),
		});
		(this as { patternEdit: PaplicoPatternEdit }).patternEdit =
			new PaplicoPatternEdit({
				store: this.rendererStore,
				yjsProvider: this.yjsProvider,
				addDocumentEvaluator: (evaluator) =>
					this.addDocumentEvaluator(evaluator),
				getViewportCenter: () => this.getActiveViewportCenter(),
				setOverlay: (key, overlay) => this.setUIOverlay(key, overlay),
				focusCanvas: () => this.ui?.focusCanvas(),
			});
		(this as { maskEdit: PaplicoMaskEdit }).maskEdit = new PaplicoMaskEdit({
			store: this.rendererStore,
			yjsProvider: this.yjsProvider,
			getWorldTransform: (elementId) => {
				const element = this.rendererStore.document.objects[elementId];
				if (!element) return createIdentityTransform();
				const ancestorT = this.spatialIndex.getAncestorTransform(elementId);
				const ownT = getTransform(element);
				return ancestorT ? composeTransforms(ancestorT, ownT) : ownT;
			},
			focusCanvas: () => this.ui?.focusCanvas(),
			selectElement: (elementId) => this.selection.selectElement(elementId),
		});
		(this as { shortcuts: PaplicoShortcuts }).shortcuts =
			new PaplicoShortcuts();
		this.toolContext = this.createToolContext();
		// Timelapse recording
		this.yjsProvider.on("update", (update) => {
			const changes = this.pendingTimelapseChanges;
			this.pendingTimelapseChanges = null;
			this.timelapseRecorder.onYjsUpdate(update, changes);
		});

		// Register default shortcut commands
		this.registerDefaultShortcuts();
	}

	/**
	 * Dev-only: Rebuild all engine internals with hot-reloaded module code.
	 * Preserves the Paplico instance reference (React state stays valid)
	 * and restores document content + viewport from Y.Doc serialization.
	 *
	 * Note: Collaboration is destroyed and NOT re-established after HMR.
	 * The collaboration layer is connected externally (via connectToRoom),
	 * so it requires a manual reconnect or page reload for collab features.
	 */
	private _hmrReloading = false;

	public async _devHotReload(): Promise<void> {
		if (this._hmrReloading) {
			console.warn("[HMR] reload already in progress, skipping");
			return;
		}
		this._hmrReloading = true;

		try {
			console.log("🔄 Core HMR: rebuilding engine...");

			// 1. Save state for ALL canvas targets
			const yjsState = this.getYjsState();
			const targetSnapshots: Array<{
				canvas: HTMLCanvasElement;
				viewport: Viewport;
				isPrimary: boolean;
			}> = [];

			for (const [id, entry] of this.canvasTargets) {
				targetSnapshots.push({
					canvas: entry.target.canvas,
					viewport: entry.target.getViewport(),
					isPrimary: id === this.primaryTargetId,
				});
			}

			const primarySnapshot = targetSnapshots.find((s) => s.isPrimary);
			if (!primarySnapshot) return;

			// 2. Destroy subsystems (rendererStore, toolSettings, tools are kept)
			this.stopRendering();
			for (const [id] of this.canvasTargets) {
				this.removeCanvasTarget(id);
			}
			this.renderer.destroy();
			this.destroyCollaboration();
			this.yjsProvider.destroy();

			// 3. Rebuild renderer with new code
			this.renderer = new RenderOrchestrator(
				this.fonts,
				this.gpuCacheBudgetBytes,
				this.panMarginPx,
				this.documentResolutionScale,
			);
			this.renderer.callbacks.getExternalSourceProvider = (id) =>
				this.externalSourceProviders.get(id)?.provider;
			this.renderer.callbacks.customElementPictures = this.customElements;
			for (const definition of this.externalFilters) {
				this.renderer.registerFilter(definition).catch(reportFilterFailure);
			}
			this.wireTextDocumentResolver();

			// 4. Re-init all subsystems (with primary canvas)
			await this._initSubsystems(primarySnapshot.canvas);

			// 5. Restore secondary canvas targets
			for (const snap of targetSnapshots) {
				if (snap.isPrimary) continue;
				const target = await this.addCanvasTarget(snap.canvas);
				target.setViewport(snap.viewport);
			}
			// Hosts hold their render output targets, so the same ones move to
			// the new renderer.
			for (const { target } of this.renderOutputTargets.values()) {
				target.unconfigureContext();
				await this.renderer.initCanvasTarget(target, "renderOutput");
			}

			// 6. Restore document state (loadYjsState handles startRendering,
			//    createTool, setupBrushSettingsSubscription internally)
			this.stopRendering();
			this.loadYjsState(yjsState, primarySnapshot.viewport);

			console.log("✅ Core HMR: engine rebuilt");
		} finally {
			this._hmrReloading = false;
		}
	}

	public get ui(): PaplicoUI | null {
		if (!this.primaryTargetId) return null;
		return this.canvasTargets.get(this.primaryTargetId)?.ui ?? null;
	}

	public get virtualShiftKey(): boolean {
		return this._virtualShiftKey;
	}

	public setVirtualShiftKey(pressed: boolean): void {
		this._virtualShiftKey = pressed;
		for (const { ui } of this.canvasTargets.values()) {
			ui.setVirtualShiftKey(pressed);
		}
	}

	public startRendering(): void {
		if (this.renderChangeSubscriber.isStarted()) return;
		this.renderChangeSubscriber.start();

		this.valtioUnsubscribes.push(
			subscribeKey(this.rendererStore, "selectedElementIds", () => {
				this.syncToolAppearanceFromSelection();
				this.syncPerspectiveGuideSourceToSelection();
				// A frame shown under a tool with its own selection UI follows the
				// selection, so it never stays on an element no longer selected.
				if (TOOLS_WITH_OWN_SELECTION_UI.has(this.currentToolType)) {
					this.refreshSelectionUIForCurrentTool();
				}
				this.tool?.refreshUI?.();
				this.markDirty("selection");
			}),
		);

		Object.assign(this.renderer.callbacks, {
			onRequestRender: () => {
				this.documentCacheInvalidationOwed = true;
				this.markDirty("render");
			},
			onRequestPartialRender: () => this.markDirty("render"),
			onPumpFrame: () => this.markDirty("cursor"),
			onDocumentRenderResumed: () => {
				for (const { scheduler } of this.allTargetEntries()) {
					scheduler.resumeDocumentRender();
				}
			},
			onTextBoundsComputed: (boundsById) => {
				this.spatialIndex.setMultipleTextBounds(boundsById);

				// Precise bounds also reshape ancestor group bboxes, so refresh the
				// selection when a text or any of its ancestors is selected.
				const selectedIds = new Set(this.rendererStore.selectedElementIds);
				if (selectedIds.size === 0) return;
				const isInSelection = (elementId: string): boolean => {
					let id: string | null = elementId;
					while (id) {
						if (selectedIds.has(id)) return true;
						id = this.spatialIndex.getParentGroupId(id);
					}
					return false;
				};
				if (boundsById.keys().some(isInSelection)) {
					this.selection.updateSelectionBounds();
					this.tool?.refreshUI?.();
				}
			},
		} satisfies RenderOrchestrator["callbacks"]);

		for (const { scheduler } of this.allTargetEntries()) {
			scheduler.revive();
			scheduler.renderNow();
		}
	}

	private stopRendering(): void {
		this.renderer.callbacks.onPumpFrame = undefined;
		this.renderChangeSubscriber.stop();
		for (const { scheduler } of this.allTargetEntries()) {
			scheduler.destroy();
		}
		for (const unsub of this.valtioUnsubscribes) {
			unsub();
		}
		this.valtioUnsubscribes = [];
	}

	/**
	 * Resolves once what the document holds so far is on screen: every canvas
	 * has drawn it with the images, text and brush textures it needs, and the
	 * GPU has finished.
	 */
	public async whenDocumentDrawn(): Promise<void> {
		// Changes reach the renderer's dirty tracking on a microtask, so the
		// frame they ask for does not exist yet when this is called.
		await new Promise((resolve) => requestAnimationFrame(resolve));
		await Promise.all(
			[...this.allTargetEntries()].map(({ scheduler }) =>
				scheduler.whenDrawn(),
			),
		);
		const device = this.renderer.getDevice();
		if (device) {
			await awaitWithFramePump(device.queue.onSubmittedWorkDone(), () =>
				this.markDirty("cursor"),
			);
		}
	}

	private markDirty(reason: DirtyReason, changes?: ChangedElements): void {
		for (const entry of this.allTargetEntries()) {
			entry.markDirty(reason, changes);
		}
	}

	/** A scheduler that draws a frame with `render` when its target is dirty. */
	private createRenderScheduler(
		render: (
			strategy: RenderStrategy,
			changedElements?: ChangedElements,
		) => void,
	): RenderScheduler {
		return new RenderScheduler(
			render,
			() =>
				this.evaluatorStack.getTransientElements().size > 0 ||
				this.evaluatorStack.getVolatileIds().size > 0,
			// Keep what the last frame drew, so returning to the same view after
			// a pause does not re-allocate its working set.
			() => this.renderer.trimIdle(1),
			() => this.renderer.isDocumentRenderOnHold,
			() => this.renderer.isAwaitingImages,
			() => this.renderer.isLoadingResources,
		);
	}

	/** The editor's canvases followed by the render output targets. */
	private *allTargetEntries(): Iterable<
		CanvasTargetEntry | RenderOutputTargetEntry
	> {
		yield* this.canvasTargets.values();
		yield* this.renderOutputTargets.values();
	}

	private setElementOverride(element: AnyArtObject): void {
		this.evaluatorStack.setElementOverride(element);
	}

	private clearElementOverride(elementId: string): void {
		this.evaluatorStack.clearElementOverride(elementId);
	}

	private setLocalStrokePreview(
		layerId: string,
		element: AnyArtObject,
		syncToPeers = true,
	): void {
		this.localStrokePreview = {
			layerId,
			element,
			liveGeometry: true,
			inEditingScope: true,
		};
		this.localStrokePreviewEvaluatorHandle.invalidate();
		if (syncToPeers && element.type === "path") {
			this.liveStrokeSync?.updateLocalPreview(layerId, element);
		} else {
			this.liveStrokeSync?.finishLocalPreview("cancel");
		}
	}

	private clearLocalStrokePreview(mode: "commit" | "cancel" = "cancel"): void {
		this.liveStrokeSync?.finishLocalPreview(mode);
		if (!this.localStrokePreview) return;
		this.localStrokePreview = null;
		this.localStrokePreviewEvaluatorHandle.invalidate();
	}

	private clearAllOverrides(strokeMode: "commit" | "cancel" = "cancel"): void {
		this.evaluatorStack.clearAllElementOverrides();
		this.clearLocalStrokePreview(strokeMode);
	}

	// ===== Scene3D subsystem =====

	/** `document` with the scene definitions of an active node drag in place. */
	private applyScene3DDefPreviews(document: Document): Document {
		if (this.scene3dDefPreviews.size === 0) return document;
		return {
			...document,
			scenes3d: {
				...document.scenes3d,
				...Object.fromEntries(this.scene3dDefPreviews),
			},
		};
	}

	/** Committed scene definition with any active drag preview applied. */
	private getScene3DDefWithPreview(sceneId: string): Scene3DDef | null {
		return (
			this.scene3dDefPreviews.get(sceneId) ??
			this.rendererStore.document.scenes3d?.[sceneId] ??
			null
		);
	}

	/** Kick the lazy three.js runtime load once; re-render when it lands. */
	private requestScene3DService(): void {
		if (this.scene3dLoadRequested) return;
		this.scene3dLoadRequested = true;
		loadScene3DService()
			.then(() => {
				// Scene3d elements were skipped while the runtime was absent —
				// invalidate the document cache so they render now.
				this.renderer.invalidateDocumentCache();
				this.markDirty("document");
			})
			.catch((error) => {
				this.scene3dLoadRequested = false;
				console.error("Failed to load Scene3D runtime:", error);
			});
	}

	/** Load the 3D runtime as soon as a document brings scene3d elements in. */
	private requestScene3DServiceIfDocumentNeedsIt(): void {
		if (this.scene3dLoadRequested) return;
		const objects = this.rendererStore.document.objects;
		for (const id in objects) {
			if (objects[id].type === "scene3d") {
				this.requestScene3DService();
				return;
			}
		}
	}

	/**
	 * Add a 3D model to the scene currently being edited with the Scene3D
	 * tool: .vrm files become poseable figure nodes, other glTF binaries
	 * (.glb) become static mesh nodes. Bytes come from the app layer (core
	 * never reads files itself); the binary is stored as an EmbeddedFile
	 * (hash-deduplicated) and the node is appended in one undo step.
	 */
	public async scene3dAddModelFromBytes(
		bytes: Uint8Array<ArrayBuffer>,
		fileName: string,
	): Promise<boolean> {
		const elementId = this.scene3dController.getEditingElementId();
		const element = elementId
			? this.rendererStore.document.objects[elementId]
			: undefined;
		if (!element || !isScene3D(element)) return false;

		const file = await createEmbeddedFileFromBytes(
			bytes,
			fileName,
			"model/gltf-binary",
		);
		const node = fileName.toLowerCase().endsWith(".vrm")
			? this.commands.scene3dAddFigure(element.sceneId, file)
			: this.commands.scene3dAddMesh(element.sceneId, file);
		if (!node) return false;

		this.requestScene3DService();
		this.markDirty("document");
		return true;
	}

	/**
	 * Patch a scene3d element (light direction, export inclusion, scene
	 * reference, …) regardless of whether it is being edited.
	 */
	public scene3dUpdateElement(
		elementId: string,
		patch: Partial<Scene3DElement>,
	): void {
		const layerId = listLayers(this.rendererStore.document.layerNodes).find(
			(l) => l.elementIds.includes(elementId),
		)?.id;
		if (!layerId) return;
		// Switching the edited element's referenced scene invalidates the node
		// selection.
		if (
			patch.sceneId !== undefined &&
			this.scene3dController.getEditingElementId() === elementId
		) {
			this.scene3dController.selectNode(null);
		}
		this.commands.updateElement(layerId, elementId, patch);
		// Overlay geometry (gizmo) may depend on the patched fields.
		this.tool?.refreshUI?.();
	}

	/**
	 * Patch the scene3d element currently being edited. No-op when no
	 * scene is being edited.
	 */
	public scene3dUpdateEditingElement(patch: Partial<Scene3DElement>): void {
		const id = this.scene3dController.getEditingElementId();
		if (!id) return;
		this.scene3dUpdateElement(id, patch);
	}

	/**
	 * Duplicate the node selected inside the edited scene (small position
	 * offset, one undo step) and select the copy. No-op without a selection.
	 */
	public scene3dDuplicateSelectedNode(): void {
		const elementId = this.scene3dController.getEditingElementId();
		const nodeId = this.scene3dController.getSelectedNodeId();
		const element = elementId
			? this.rendererStore.document.objects[elementId]
			: undefined;
		if (!element || !isScene3D(element) || !nodeId) return;

		const duplicate = this.commands.scene3dDuplicateNode(
			element.sceneId,
			nodeId,
		);
		if (!duplicate) return;
		this.scene3dController.selectNode(duplicate.id);
		this.tool?.refreshUI?.();
		this.markDirty("document");
	}

	/** Delete the node selected inside the edited scene (one undo step). */
	public scene3dDeleteSelectedNode(): void {
		const elementId = this.scene3dController.getEditingElementId();
		const nodeId = this.scene3dController.getSelectedNodeId();
		const element = elementId
			? this.rendererStore.document.objects[elementId]
			: undefined;
		if (!element || !isScene3D(element) || !nodeId) return;

		this.commands.scene3dRemoveNode(element.sceneId, nodeId);
		this.scene3dController.selectNode(null);
		this.tool?.refreshUI?.();
		this.markDirty("document");
	}

	/** Apply one of the element candidates listed in the tool session. */
	public pickElementCandidate(elementId: string): void {
		if (this.tool instanceof EyedropperTool || this.tool instanceof SelectTool)
			this.tool.pickCandidate(elementId);
	}

	// ===== Gradient tool =====

	/**
	 * Delete the gradient stop / mesh vertex currently selected by the
	 * gradient tool, then clear the stop selection and rebuild the handle
	 * overlay. Returns true when a stop was removed.
	 */
	public gradientDeleteSelectedStop(): boolean {
		if (!this.commands.deleteSelectedGradientStop()) return false;
		if (this.tool instanceof GradientTool) {
			this.tool.clearStopSelection();
			this.tool.refreshUI();
		}
		return true;
	}

	/**
	 * Point the gradient tool at another gradient fill of the selected
	 * element, then clear the stop selection and rebuild the handle overlay.
	 */
	public gradientSetTargetFill(uid: string): void {
		this.tools.setGradientTargetFillUid(uid);
		if (this.tool instanceof GradientTool) {
			this.tool.clearStopSelection();
			this.tool.refreshUI();
		}
	}

	// ===== Hover highlight =====

	/**
	 * Highlight (or stop highlighting) an element, such as a hovered layer panel
	 * row or the element a select tool click would pick. React can only read
	 * the overlay state, so building the overlay and scheduling the frame has
	 * to happen here.
	 */
	public setHoveredElement(elementId: string | null): void {
		if (this.hoveredElementId === elementId) return;
		this.hoveredElementId = elementId;
		this.refreshHoverUI();
	}

	/**
	 * Drop the highlight only when it still belongs to this element, so a row
	 * unmounting after another row took the hover does not clear the new one.
	 */
	public clearHoveredElement(elementId: string): void {
		if (this.hoveredElementId !== elementId) return;
		this.setHoveredElement(null);
	}

	/** Rebuild the "sys/hover" overlay from the hovered element. */
	private refreshHoverUI(): void {
		const id = this.hoveredElementId;
		const element = id ? this.rendererStore.document.objects[id] : undefined;
		if (!id || !element) {
			this.hoveredElementId = null;
			setHoverOverlay(this.rendererStore.uiOverlayState, null);
			this.markDirty("selection");
			return;
		}

		const outlines = collectSelectionOutlines(
			element,
			(oid) => this.rendererStore.document.objects[oid],
			(oid) => this.spatialIndex.getAncestorTransform(oid),
			(oid) => this.spatialIndex.getElementWorldSegments(oid),
		);

		// Images, text and compound paths have no outline of their own, so they
		// fall back to their bounding box.
		setHoverOverlay(
			this.rendererStore.uiOverlayState,
			outlines.length > 0
				? { pathSegments: outlines }
				: { bounds: this.spatialIndex.getWorldBounds(id) ?? undefined },
		);
		this.markDirty("selection");
	}

	// ===== Perspective ruler =====

	/**
	 * Set (or clear) the scene3d element the perspective ruler derives its
	 * vanishing points from. Guides recompute on every camera / transform
	 * change of the source element and clear automatically when it vanishes.
	 */
	private setPerspectiveGuideSource(elementId: string | null): void {
		this.perspectiveGuideSourceId = elementId;
		this.refreshPerspectiveGuides();
	}

	/**
	 * Horizon / vanishing-point guides follow the selected scene3d element
	 * (first one in the selection). An active scene edit session owns the
	 * source instead — the tool sets it explicitly on enter.
	 */
	private syncPerspectiveGuideSourceToSelection(): void {
		if (this.scene3dController.getEditingElementId()) return;
		const objects = this.rendererStore.document.objects;
		const selectedSceneId =
			this.rendererStore.selectedElementIds.find((id) => {
				const element = objects[id];
				return element != null && isScene3D(element);
			}) ?? null;
		if (selectedSceneId !== this.perspectiveGuideSourceId) {
			this.setPerspectiveGuideSource(selectedSceneId);
		}
	}

	/** Recompute guide data + the "sys/perspective-guides" overlay. */
	private refreshPerspectiveGuides(): void {
		const id = this.perspectiveGuideSourceId;
		let guides: PerspectiveGuideData | null = null;

		if (id) {
			const element = this.rendererStore.document.objects[id];
			if (element && isScene3D(element)) {
				const ancestor = this.spatialIndex.getAncestorTransform(id);
				guides = computePerspectiveGuides({
					elementId: id,
					camera: element.camera,
					localRect: {
						cx: element.x,
						cy: element.y,
						width: element.width,
						height: element.height,
					},
					transform: ancestor
						? composeTransforms(ancestor, element.transform)
						: element.transform,
				});
			} else {
				this.perspectiveGuideSourceId = null;
			}
		}

		this.perspectiveGuides = guides;
		this.setUIOverlay(
			OVERLAY_KEYS.sysPerspectiveGuides,
			guides
				? {
						zIndex: OVERLAY_Z.perspectiveGuide,
						primitives: buildPerspectiveGuideOverlay(guides, UI_THEME),
					}
				: null,
		);
		this.markDirty("selection");
	}

	/** Redraw the "sys/guides" overlay from the document's guide elements. */
	private refreshGuideOverlay(): void {
		this.setUIOverlay(
			OVERLAY_KEYS.sysGuides,
			this.guideOverlay.build(this.rendererStore.document),
		);
		this.markDirty("selection");
	}

	public async addCanvasTarget(
		canvas: HTMLCanvasElement,
		options?: { id?: string; viewport?: Viewport },
	): Promise<CanvasTarget> {
		const target = new CanvasTarget(canvas, options);
		await this.renderer.initCanvasTarget(target);

		const scheduler = this.createRenderScheduler(
			(strategy, changedElements) => {
				this.renderTarget(target, strategy, changedElements);
			},
		);

		const ui = new PaplicoUI(canvas, {
			migrator: this.migrator,
			getViewport: () => target.getViewport(),
			setViewport: (viewport) => target.setViewport(viewport),
			getCanvasSize: () => ({ width: target.width, height: target.height }),
			getTool: () => this.tool,
			isDrawing: () => this._isDrawing,
			setDrawing: (drawing) => {
				this._isDrawing = drawing;
			},
			isActiveTarget: () => this.getActiveTarget() === target,
			activateTarget: () => this.activateCanvasTarget(target.id),
			requestRender: () => {
				scheduler.markDirty("selection");
			},
			getCurrentTool: () => this.toolSettings.currentTool,
			getToolWidth: () =>
				this.toolSettings.currentTool === "eraser"
					? this.toolSettings.eraserSize
					: (readStoredBrushSize(this.tools.storedBrushSettings) ?? 10),
			setToolWidth: (width) => {
				if (this.toolSettings.currentTool === "eraser") {
					this.tools.setEraserSize(Math.max(1, Math.min(100, width)));
				} else if (this.toolSettings.currentTool === "pen") {
					this.tools.setBrushSettings({ size: Math.max(0.01, width) });
				}
			},
			getToolColor: () => colorToRawRGBA(this.getToolColorOrDefault()),
			transformPressure: (pressure) =>
				transformPressure(this.toolSettings.pressureCurvePoints, pressure),
			getTouchDrawOffsetScale: () => this.toolSettings.touchDrawOffsetScale,
			getMaxZoomScale: () => this.toolSettings.maxZoomScale,
			updateCursor: (x, y) => this.collaboration?.updateCursor(x, y),
			clearCursor: () => this.collaboration?.clearCursor(),
			getCommands: () => this.commands,
			filterShortcutEvents: this.filterShortcutEvents ?? undefined,
			getSelectedElementIds: () => this.rendererStore.selectedElementIds,
			getShortcuts: () => this.shortcuts,
			getSelectionBounds: () => {
				if (this.tool?.name === "select") {
					return (this.tool as SelectTool).getSelectionBounds();
				}
				return null;
			},
			restoreSelection: (ids, bounds) => {
				this.rendererStore.selectedElementIds = [...ids];
				this.rendererStore.selectionBounds = bounds;
				this.refreshSelectionUIForCurrentTool();
			},
			isToolManagingFocus: () =>
				this.rendererStore.uiOverlayState.overlays?.[
					OVERLAY_KEYS.sysTextEdit
				] != null,
			onToolPress: (worldX, worldY) => {
				this.rendererStore.focusedArtboardId =
					this.findArtboardAtPoint(worldX, worldY)?.id ?? null;
			},
		});
		ui.setVirtualShiftKey(this._virtualShiftKey);

		ui.on("toolCursorUpdate", (data) => {
			this.setUIOverlay(
				OVERLAY_KEYS.sysCursor,
				data
					? {
							zIndex: OVERLAY_Z.toolCursor,
							primitives: buildToolCursorOverlay(data, UI_THEME),
						}
					: null,
			);
		});
		ui.on("eraserToolUpdate", (data) => {
			this.setUIOverlay(
				OVERLAY_KEYS.sysEraser,
				data
					? {
							zIndex: OVERLAY_Z.eraser,
							primitives: buildEraserOverlay(data, UI_THEME),
						}
					: null,
			);
		});
		ui.on("fileDrop", (files) => {
			this.handleFileDrop(files);
		});
		ui.on("paste", ({ worldX, worldY, data }) => {
			const viewport = { x: worldX, y: worldY };
			switch (data.type) {
				case "artobject":
					this.commands.pasteElements(data.elements, {
						viewport,
						externalResources: data.externalResources,
					});
					this.tool?.onSelectionHandedOver?.();
					break;
				case "svg":
					void this.commands.pasteSvgString(
						data.svg,
						viewport,
						data.fallbackImageFile,
					);
					break;
				case "imagefile":
					void this.commands.pasteImageFile(data.file, viewport);
					break;
				case "text":
					this.commands.pasteText(data.text, viewport);
					break;
			}
		});

		target.on("viewportChanged", () => {
			// Every viewport change tries the composite blit; CanvasTargetPresenter
			// re-renders when the cached frame no longer covers the view.
			scheduler.markDirty("viewport");
			this.renderer.holdImageLoads();
			// Tool overlays with fixed on-screen sizes baked into world
			// coordinates (scene gizmo arrows/rings) rebuild for the new view.
			this.tool?.refreshUI?.();
		});

		const resize = () => {
			target.updateSize();
			scheduler.markDirty("resize");
		};
		const resizeObserver = new ResizeObserver(resize);
		resizeObserver.observe(canvas);
		// A move to a display with another density keeps the CSS size, which
		// the ResizeObserver does not report
		const stopWatchingPixelRatio = watchDevicePixelRatio(resize);

		this.canvasTargets.set(
			target.id,
			new CanvasTargetEntry(
				target,
				ui,
				scheduler,
				[],
				resizeObserver,
				stopWatchingPixelRatio,
			),
		);

		// Keep a stable primary target for tool UI refresh and viewport-dependent APIs.
		// This is required after CanvasPane reattaches the primary canvas target.
		this.primaryTargetId ??= target.id;

		return target;
	}

	public removeCanvasTarget(targetId: string): void {
		const entry = this.canvasTargets.get(targetId);
		if (!entry) return;

		if (this.activeTarget === entry.target) {
			this.activeTarget = null;
			// The fallback target now owns the tool overlays.
			this.markDirty("selection");
			this.emit("activeCanvasTargetChange", { targetId: null });
		}
		entry.destroy();
		// The renderer keeps its own per-target GPU resources and re-acquires
		// every registered target's context on HDR switch / device recovery.
		this.renderer.disposeCanvasTarget(entry.target);
		this.canvasTargets.delete(targetId);

		if (this.primaryTargetId === targetId) {
			if (this.canvasTargets.size === 0) {
				this.primaryTargetId = null;
				return;
			}

			const nextPrimaryTargetId = this.canvasTargets.keys().next().value;
			assertNonNull(
				nextPrimaryTargetId,
				"Expected next primary target id after removing current target",
			);
			this.primaryTargetId = nextPrimaryTargetId;
		}
	}

	public getPrimaryTarget(): CanvasTarget | null {
		if (!this.primaryTargetId) return null;
		return this.canvasTargets.get(this.primaryTargetId)?.target ?? null;
	}

	public getCanvasTarget(targetId: string): CanvasTarget | null {
		return this.canvasTargets.get(targetId)?.target ?? null;
	}

	// lint-unused-exclude-public-api
	/**
	 * Draw the document into `canvas` for another app to compose, such as the
	 * texture of a 3D surface. The canvas need not be on the page. See
	 * {@link RenderOutputTarget} for what it shows.
	 *
	 * @param options.region World area to show, centered on (x, y).
	 * @param options.width Canvas width in pixels. With `height`, it has to
	 *  share the region's aspect ratio and stay within the GPU's texture limit.
	 * @param options.backgroundColor Fill for pixels nothing is drawn on:
	 *  opaque, or alpha 0. Transparent when omitted.
	 * @param options.includeDrafts Draw 3D scenes not flagged
	 *  `includeInExport` and custom elements flagged `excludeFromExport`. They
	 *  stay out when omitted, as in exports.
	 * @throws RangeError when the size does not fit the region or the GPU, or
	 *  the background is translucent.
	 */
	public async addRenderOutputTarget(
		canvas: RenderCanvas,
		options: {
			region: RenderOutputRegion;
			width: number;
			height: number;
			backgroundColor?: RawRGBA;
			includeDrafts?: boolean;
		},
	): Promise<RenderOutputTarget> {
		const output = new RenderOutputTarget(
			canvas,
			{
				...options,
				backgroundColor: options.backgroundColor ?? { r: 0, g: 0, b: 0, a: 0 },
				includeDrafts: options.includeDrafts ?? false,
			},
			this.renderer.getMaxTextureDimension(),
		);
		const { target } = output;
		await this.renderer.initCanvasTarget(target, "renderOutput");

		const scheduler = this.createRenderScheduler(
			(strategy, changedElements) => {
				if (this.renderTarget(target, strategy, changedElements, output)) {
					output.emit("rendered", undefined);
				}
			},
		);
		// The region and size change in one step, never mid-gesture, so they
		// take a full frame rather than the viewport's interaction frames.
		const markResized = () => scheduler.markDirty("resize");
		const stopListening = [
			target.on("viewportChanged", markResized),
			target.on("sizeChanged", markResized),
		];

		this.renderOutputTargets.set(
			output.id,
			new RenderOutputTargetEntry(output, target, scheduler, stopListening),
		);
		scheduler.markDirty("resize");
		return output;
	}

	// lint-unused-exclude-public-api
	/** Stop drawing into a render output target and release its GPU resources. */
	public removeRenderOutputTarget(id: string): void {
		const entry = this.renderOutputTargets.get(id);
		if (!entry) return;

		entry.destroy();
		this.renderer.disposeCanvasTarget(entry.target);
		entry.target.dispose();
		this.renderOutputTargets.delete(id);
	}

	/**
	 * Moves and zooms a canvas so `bounds` sits in the middle of it, filling
	 * `ratio` of the room it has. `insets` are the CSS pixels along each edge
	 * that floating UI covers; the bounds are fitted into what is left. The
	 * rotation of the view is kept.
	 */
	public fitViewportToBounds(
		targetId: string,
		bounds: BoundingBox,
		{
			ratio = 0.8,
			insets: { top = 0, right = 0, bottom = 0, left = 0 } = {},
		}: {
			ratio?: number;
			insets?: Partial<Record<"top" | "right" | "bottom" | "left", number>>;
		} = {},
	): void {
		const target = this.getCanvasTarget(targetId);
		if (!target) return;

		const { rotation } = target.getViewport();
		const cos = Math.abs(Math.cos(rotation));
		const sin = Math.abs(Math.sin(rotation));
		// The extent of the bounds along the axes of the rotated screen
		const width = Math.max(bounds.width * cos + bounds.height * sin, 1);
		const height = Math.max(bounds.width * sin + bounds.height * cos, 1);
		const freeWidth = Math.max(target.width - left - right, 1);
		const freeHeight = Math.max(target.height - top - bottom, 1);

		const zoom = Math.min(
			Math.max(
				Math.min(freeWidth / width, freeHeight / height) * ratio,
				PAPLICO_MIN_ZOOM_SCALE,
			),
			this.toolSettings.maxZoomScale,
		);
		const center = {
			x: (bounds.minX + bounds.maxX) / 2,
			y: (bounds.minY + bounds.maxY) / 2,
		};
		// With the view centred on the bounds, the middle of the free area
		// shows another world point; shifting the view by the difference
		// brings the bounds there
		const shown = screenToWorld(
			left + freeWidth / 2,
			top + freeHeight / 2,
			{ ...center, zoom, rotation },
			target.width,
			target.height,
		);
		target.setViewport({
			x: center.x * 2 - shown.x,
			y: center.y * 2 - shown.y,
			zoom,
		});
	}

	/**
	 * Make the target the one that shows tool overlays and passes pointer
	 * input to the current tool. Other targets render without tool overlays
	 * and without the editing scope.
	 */
	public activateCanvasTarget(targetId: string): void {
		const target = this.getCanvasTarget(targetId);
		if (!target || target === this.activeTarget) return;

		this.activeTarget = target;
		// Every target redraws: the old one drops its overlays, the new one gains them.
		this.markDirty("selection");
		// The scope dims document pixels, which overlay-only dirt does not redraw.
		if (this.rendererStore.editingScopeStack.length > 0) {
			this.markDirty("editingScope");
		}
		this.emit("activeCanvasTargetChange", { targetId });
	}

	/** Falls back to the primary target until a target is activated. */
	private getActiveTarget(): CanvasTarget | null {
		return this.activeTarget ?? this.getPrimaryTarget();
	}

	private getActiveViewportCenter(): { x: number; y: number } | null {
		const target = this.getActiveTarget();
		if (!target) return null;
		const viewport = target.getViewport();
		return { x: viewport.x, y: viewport.y };
	}

	private exitEditingScopeOneLevel(): boolean {
		if (this.rendererStore.editingScopeStack.length === 0) return false;
		// Sessions are closed by PaplicoSelection itself, so every route out of a
		// scope — this one, the breadcrumb, the select tool — gets it.
		this.selection.exitEditingScopeOneLevel();
		return true;
	}

	/**
	 * Toggle outline view: display raw pre-process vector paths, filled text
	 * glyphs, image/3D frames, mesh cages, and mask sources color-coded by
	 * element type.
	 */
	public setOutlineView(enabled: boolean): void {
		this.renderer.displaySettings = {
			...this.renderer.displaySettings,
			outlineView: enabled,
		};
		this.markDirty("render");
	}

	/**
	 * Toggle soft proof display (print simulation). When enabled, bakes an
	 * RGB→CMYK→RGB roundtrip 3D LUT from the document's proof profile and
	 * applies it as the final display pass. The LUT is rebuilt automatically
	 * when the document's colorProfile settings change.
	 *
	 * @returns `true` once soft proof is active. Returns `false` (leaving soft
	 * proof disabled) when enabling fails because no usable CMYK proof profile
	 * is available — i.e. the document has no proof profile set, the referenced
	 * embedded profile is missing, or it is not a CMYK profile. Paplico bundles
	 * no CMYK profile, so the UI should prompt the user to load a CMYK ICC
	 * profile when this returns `false`. Disabling (`enabled === false`) always
	 * returns `false`.
	 */
	/**
	 * Toggle pixel preview: display the canvas rasterized at the document's
	 * rasterization DPI with nearest-neighbor upscaling.
	 */
	public setPixelPreview(enabled: boolean): void {
		this.renderer.displaySettings = {
			...this.renderer.displaySettings,
			pixelPreview: enabled,
		};
		this.markDirty("render");
	}

	/**
	 * Lock or unlock every guide for picking, selecting and editing. The lock
	 * is a view preference of the local user and is not written to the
	 * document. Locking drops guides from the selection.
	 */
	public setGuidesLocked(locked: boolean): void {
		this.spatialIndex.setGuidesLocked(locked);
		if (!locked) return;

		const selectedIds = this.rendererStore.selectedElementIds;
		const keptIds = selectedIds.filter(
			(id) => this.spatialIndex.findGuideOwnerId(id) === null,
		);
		if (keptIds.length !== selectedIds.length) {
			if (keptIds.length === 0) this.selection.clear();
			else this.selection.selectMultiple(keptIds);
		}
		this.tool?.refreshUI?.();
	}

	public async setSoftProof(enabled: boolean): Promise<boolean> {
		if (!enabled) {
			this.softProof.active = false;
			this.softProof.settingsKey = null;
			// Invalidate any in-flight LUT build so it can't re-enable proofing.
			this.softProof.generation++;
			this.showSoftProofLut(null);
			this.markDirty("render");
			return false;
		}
		const result = await this.rebuildSoftProofLut();
		if (result !== "superseded") {
			this.softProof.active = result === "applied";
			if (!this.softProof.active) this.showSoftProofLut(null);
		}
		return this.softProof.active;
	}

	/**
	 * Build and apply the soft proof LUT from the document's proof profile.
	 * @returns `unavailable` when no usable CMYK proof profile could be
	 * resolved (soft proof must stay disabled).
	 */
	private async rebuildSoftProofLut(): Promise<SoftProofBuildResult> {
		const generation = ++this.softProof.generation;
		const doc = this.rendererStore.document;
		const settingsKey = JSON.stringify(doc.colorProfile ?? null);

		const proofProfileBytes = await resolveProofProfileBytes(
			doc.colorProfile?.proofProfile,
			doc.resources,
			this.getBuiltinProfileBytes,
		);
		if (!proofProfileBytes) return "unavailable";

		const workingSpace = doc.colorProfile?.workingSpace ?? "display-p3";
		const lut = await buildSoftProofLut({
			displaySpace: workingSpace,
			proofProfileBytes,
			intent: doc.colorProfile?.proofIntent ?? "relative-colorimetric",
			displayProfileBytes: await this.getBuiltinProfileBytes(workingSpace),
		});

		// A newer build or a disable superseded this one — discard the result.
		if (generation !== this.softProof.generation) return "superseded";

		this.softProof.settingsKey = settingsKey;
		this.showSoftProofLut(lut);
		this.markDirty("render");
		return "applied";
	}

	private showSoftProofLut(
		softProofLut: RenderOrchestrator["displaySettings"]["softProofLut"],
	): void {
		this.renderer.displaySettings = {
			...this.renderer.displaySettings,
			softProofLut,
		};
	}

	/** Rebuild the soft proof LUT when colorProfile settings changed while proofing. */
	private syncSoftProofToDocument(document: Document): void {
		if (!this.softProof.active) return;
		const settingsKey = JSON.stringify(document.colorProfile ?? null);
		if (settingsKey === this.softProof.settingsKey) return;
		void this.rebuildSoftProofLut()
			.then((result) => {
				// The new settings no longer resolve to a usable CMYK profile:
				// disable proofing and drop the stale LUT.
				if (result === "unavailable") void this.setSoftProof(false);
			})
			.catch((e) => console.error("Failed to rebuild soft proof LUT:", e));
	}

	/**
	 * Draw a frame on `target`. With `output`, the frame is that render output
	 * target's: the document alone over its background color, with no UI.
	 *
	 * @returns Whether the frame was submitted.
	 */
	private renderTarget(
		target: CanvasTarget<RenderCanvas>,
		strategy: RenderStrategy = RenderStrategy.full,
		changedElements?: ChangedElements,
		output?: RenderOutputTarget,
	): boolean {
		if (target.width === 0 || target.height === 0) return false;
		if (!this.spatialIndex) return false;

		// A blit frame is a gesture's or a held render's: it shows the cache
		// while the scheduler keeps the `render` dirt for a later frame.
		if (
			this.documentCacheInvalidationOwed &&
			strategy !== RenderStrategy.viewportBlit
		) {
			this.documentCacheInvalidationOwed = false;
			this.renderer.invalidateDocumentCache();
		}

		const doc = this.applyScene3DDefPreviews(
			snapshot(this.rendererStore.document) as Document,
		);
		const isActiveTarget = target === this.getActiveTarget();
		const uiState = isActiveTarget
			? this.rendererStore.uiOverlayState
			: INACTIVE_TARGET_UI_OVERLAY_STATE;

		const volatileIds = this.evaluatorStack.getVolatileIds();
		const transientElements = this.evaluatorStack.getTransientElements();

		return this.renderer.render(
			target,
			{
				viewport: target.getViewport(),
				document: doc,
				strategy,
				changedElements,
				getDefRevision: (defId) => this.defIndex.getRevision(defId),
				defRevision: this.defIndex.getGlobalRevision(),
				boundsCache: this.spatialIndex.getBoundsCache(),
				editingScopeStack: isActiveTarget
					? this.rendererStore.editingScopeStack
					: undefined,
				isolatedElementId: this.scene3dController.getEditingElementId(),
				scene3dEditorCamera: isActiveTarget
					? this.scene3dController.getEditorCamera()
					: null,
				volatileElementIds: volatileIds.size > 0 ? volatileIds : undefined,
				transientElements:
					transientElements.size > 0 ? transientElements : undefined,
				// Soft proof and HDR exposure are mutually exclusive: print
				// simulation is inherently SDR, so soft proof suppresses the
				// HDR exposure pass.
				hdrExposure:
					!this.softProof.active && doc.hdr?.enabled
						? (doc.hdr.exposure ?? 0)
						: undefined,
				blitStaleComposite:
					strategy === RenderStrategy.viewportBlit &&
					this.renderer.isDocumentRenderOnHold,
				...output?.frameOptions,
			},
			output ? null : uiState,
		);
	}

	/** Set or remove (null) a generic overlay channel entry (`overlays[key]`). */
	private setUIOverlay(key: OverlayKey, overlay: UIOverlay | null): void {
		setOverlayEntry(this.rendererStore.uiOverlayState, key, overlay);
	}

	private refreshSelectionUI(includeHandles: boolean): void {
		const selectedIds = this.rendererStore.selectedElementIds;
		if (selectedIds.length === 0) {
			setSelectionOverlay(this.rendererStore.uiOverlayState, null);
			return;
		}

		// A selected container carries its selected descendants, so the frame
		// is the one the container alone would get.
		const frame = resolveSelectionFrame(
			filterOutContainerDescendants(
				selectedIds,
				this.rendererStore.document.objects,
			),
			(id) => this.spatialIndex.getElementFrame(id),
			(id) => this.spatialIndex.getWorldGeometryBounds(id),
		);
		if (!frame) {
			setSelectionOverlay(this.rendererStore.uiOverlayState, null);
			return;
		}

		const keyObjectId = this.rendererStore.keyObjectId;
		const pathSegments: SelectionUIData["pathSegments"] = [];
		const keyObjectSegments: SelectionUIData["keyObjectSegments"] = [];
		for (const id of selectedIds) {
			const element = this.rendererStore.document.objects[id];
			if (!element) continue;
			const outlines = collectSelectionOutlines(
				element,
				(oid) => this.rendererStore.document.objects[oid],
				(oid) => this.spatialIndex.getAncestorTransform(oid),
				(oid) => this.spatialIndex.getElementWorldSegments(oid),
			);
			if (id === keyObjectId) keyObjectSegments.push(...outlines);
			else pathSegments.push(...outlines);
		}

		const viewport = this.getPrimaryTarget()?.getViewport();

		setSelectionOverlay(
			this.rendererStore.uiOverlayState,
			createSelectionUIData(frame, viewport?.zoom ?? 1, includeHandles, {
				pathSegments: pathSegments.length > 0 ? pathSegments : undefined,
				keyObjectSegments:
					keyObjectSegments.length > 0 ? keyObjectSegments : undefined,
				boundsDashed: shouldDashSelectionBounds(
					selectedIds.map((id) => this.rendererStore.document.objects[id]),
				),
			}),
		);
	}

	/**
	 * Refresh selection-related UI when document changes (undo/redo, remote sync, etc.).
	 */
	private refreshToolUI(): void {
		for (const elementId of this.rendererStore.selectedElementIds) {
			this.spatialIndex.invalidateBounds(elementId);
		}
		this.selection.updateSelectionBounds();
		this.refreshSelectionUIForCurrentTool();

		this.tool?.refreshUI?.();
	}

	/**
	 * Redraw the default selection frame for the current selection, with
	 * handles only under the select tool. Under a tool with its own selection
	 * UI this moves a frame already shown but never adds one.
	 */
	private refreshSelectionUIForCurrentTool(): void {
		if (
			TOOLS_WITH_OWN_SELECTION_UI.has(this.currentToolType) &&
			!this.rendererStore.uiOverlayState.overlays?.[OVERLAY_KEYS.sysSelection]
		) {
			return;
		}
		this.refreshSelectionUI(this.currentToolType === "select");
	}

	/**
	 * Create the YjsProvider and register its callbacks. The callbacks close
	 * over this.spatialIndex and this.commands, so both must be assigned on
	 * the instance before syncInitialLayers() triggers its first transactions.
	 */
	private initYjsProvider(): void {
		this.yjsProvider = new YjsProvider({
			migrator: this.migrator,
			callbacks: {
				onDocumentUpdate: (document) => {
					const evaluated = cloneDocumentForRendererStore(
						this.evaluatorStack.setAuthoringDocument(document as Document),
					);
					this.defIndex.rebuild(evaluated);
					this.textDepIndex.rebuild(evaluated);
					this.guideOverlay.trackDocument(evaluated);
					this.rendererStore.document = evaluated;
					this.customElements.releaseMissingElements(evaluated.objects);
					this.patternEdit.refreshSessionVisuals();
					this.renderChangeSubscriber.syncFullDocument();
					this.renderer.setColorSpace(
						evaluated.colorProfile?.workingSpace ?? "display-p3",
					);
					void this.renderer
						.setHdrEnabled(!!evaluated.hdr?.enabled)
						.catch((e) => console.error("Failed to switch HDR mode:", e));
					this.syncSoftProofToDocument(evaluated);
					this.requestScene3DServiceIfDocumentNeedsIt();
					if (this.perspectiveGuideSourceId) this.refreshPerspectiveGuides();
					this.refreshGuideOverlay();
				},
				onArtboardsUpdate: (artboards) => {
					this.applyEvaluatedNotification(
						this.evaluatorStack.setAuthoringArtboards(artboards),
						{ fromYjsSync: true },
					);
				},
				onLayersUpdate: ({ layerNodes, layerTree }) => {
					this.applyEvaluatedNotification(
						this.evaluatorStack.setAuthoringLayers(layerNodes, layerTree),
						{ fromYjsSync: true },
					);
				},
				onObjectsChange: (delta) => {
					this.maskEdit?.leaveIfMaskGone();
					this.applyEvaluatedNotification(
						this.evaluatorStack.applyAuthoringObjectsDelta(delta),
						{ fromYjsSync: true },
					);

					// The SpatialIndex now holds post-update bounds, so the timelapse
					// listener that runs after this one can resolve them by id.
					this.pendingTimelapseChanges = {
						upserted: new Set([...delta.added.keys(), ...delta.updated.keys()]),
						deleted: new Set(delta.deleted),
					};
				},
				getCurrentLayerId: () => this.rendererStore.currentLayerId,
				setCurrentLayerId: (layerId) => {
					this.rendererStore.currentLayerId = layerId;
				},
				onUndoRedoStateChange: () => {
					this.commands.updateUndoRedoState();
				},
				onSyncApplied: (meta) => {
					this.renderChangeSubscriber.onSyncApplied(meta);

					// Undo/redo may delete elements that are still in selectedElementIds.
					// Prune stale IDs so tools don't reference deleted objects.
					if (meta.undoRedo) {
						this.selection.updateSelectionBounds();
					}
				},
				onUndoStackMetaPopped: (meta, type) => {
					if (type !== "undo") return;
					if (meta.pathEditSelection && this.tool instanceof PathEditTool) {
						const target = this.getPrimaryTarget();
						if (!target) return;
						this.tool.restoreAnchorSelectionAfterUndo(
							meta.pathEditSelection,
							target.getViewport(),
							target.width,
							target.height,
						);
					}
				},
				onUndoRedoObjectsChanged: (objectIds) => {
					// Anchor editing and text editing restore their own selection
					// on undo; replacing the element selection would end them.
					if (this.tool instanceof PathEditTool) return;
					if (this.tool instanceof TextTool && this.tool.editingElementId) {
						return;
					}
					this.selection.selectChangedByHistory(objectIds);
				},
				interceptElementMutation: (elementId, updates) =>
					this.evaluatorStack.interceptMutation(elementId, updates),
			},
		});

		console.log("✅ YjsProvider initialized");
	}

	private handleEvaluatedChange(event: EvaluatedChangeNotification): void {
		this.applyEvaluatedNotification(event, { fromYjsSync: false });
	}

	private applyEvaluatedNotification(
		event: EvaluatedChangeNotification,
		{ fromYjsSync }: { fromYjsSync: boolean },
	): void {
		const { evaluatedDoc } = event;
		if (!this.spatialIndex) {
			this.rendererStore.document = cloneDocumentForRendererStore(evaluatedDoc);
			return;
		}

		if (fromYjsSync) {
			this.renderChangeSubscriber.noteEvaluatedSyncTransformOnly(
				event.hasObjectChanges &&
					event.transformOnly &&
					!event.artboardsChanged &&
					event.previousLayerNodes === null &&
					!event.layerTreeChanged,
			);
		}

		if (event.artboardsChanged) {
			this.rendererStore.document.artboards = structuredClone(
				evaluatedDoc.artboards,
			);
			this.renderChangeSubscriber.syncArtboardsOnly();
		}
		if (event.layerTreeChanged) {
			this.rendererStore.document.layerTree = structuredClone(
				evaluatedDoc.layerTree,
			);
		}
		if (event.previousLayerNodes !== null) {
			const previousStoreLayers = this.rendererStore.document.layerNodes;
			this.rendererStore.document.layerNodes = createNullProtoRecord(
				structuredClone(evaluatedDoc.layerNodes),
			);
			this.renderChangeSubscriber.syncLayersOnly(previousStoreLayers);
			this.refreshGuideOverlay();
		} else if (event.layerTreeChanged) {
			this.renderChangeSubscriber.syncLayersOnly(
				this.rendererStore.document.layerNodes,
			);
			this.refreshGuideOverlay();
		}
		if (event.hasObjectChanges) {
			this.applyEvaluatedObjectsDelta(event.delta, {
				transformOnly: event.transformOnly,
				refreshActiveTool: !event.isElementOverrideOnly,
			});
		} else if (event.transientChanged) {
			this.markDirty("preview");
		} else if (
			event.volatileChanged &&
			!event.artboardsChanged &&
			event.previousLayerNodes === null &&
			!event.layerTreeChanged
		) {
			this.markDirty("render");
		}
	}

	private applyEvaluatedObjectsDelta(
		delta: {
			added: Map<string, AnyArtObject>;
			updated: Map<string, AnyArtObject>;
			deleted: Set<string>;
		},
		options: {
			transformOnly: boolean;
			refreshActiveTool: boolean;
		},
	): void {
		if (
			delta.added.size === 0 &&
			delta.updated.size === 0 &&
			delta.deleted.size === 0
		) {
			return;
		}

		const objects = this.rendererStore.document.objects;
		const layers = this.rendererStore.document.layerNodes;

		const deletedSnapshot: Record<string, AnyArtObject> = {};
		for (const id of delta.deleted) {
			if (objects[id]) deletedSnapshot[id] = objects[id];
		}

		for (const [id, obj] of delta.added) objects[id] = obj;
		for (const [id, obj] of delta.updated) objects[id] = obj;
		for (const id of delta.deleted) delete objects[id];

		this.spatialIndex.applyObjectsDelta(delta);
		this.defIndex.notifyDelta(delta);
		this.guideOverlay.trackObjectsDelta(delta);
		for (const staleTextId of this.textDepIndex.notifyDelta(delta)) {
			this.renderer.invalidateTextCache(staleTextId);
		}
		if (options.refreshActiveTool && this.currentToolType === "text") {
			this.scheduleTextOverflowBadgeRefresh();
			this.scheduleFontMissingOutlineRefresh();
		}

		const runSync = () =>
			this.renderChangeSubscriber.syncObjectsDelta(
				delta,
				layers,
				deletedSnapshot,
				{ refreshTools: options.refreshActiveTool },
			);
		this.renderChangeSubscriber.withTransformOnlyChange(
			runSync,
			options.transformOnly,
		);

		const replacedObjects = this.rendererStore.document.objects;
		this.rendererStore.document.objects = ref(
			createNullProtoRecord(replacedObjects),
		);
		this.spatialIndex.adoptObjectsRecord(
			replacedObjects,
			this.rendererStore.document.objects,
		);
		this.patternEdit?.refreshSessionVisuals();
		if (delta.deleted.size > 0) {
			this.customElements.releaseMissingElements(
				this.rendererStore.document.objects,
			);
		}

		if (!this.scene3dLoadRequested) {
			for (const [, obj] of delta.added) {
				if (obj.type === "scene3d") {
					this.requestScene3DService();
					break;
				}
			}
		}

		const guideSourceId = this.perspectiveGuideSourceId;
		if (
			guideSourceId &&
			guideSourceAffectedByDelta(guideSourceId, delta, (id) =>
				this.spatialIndex.getParentGroupId(id),
			)
		) {
			this.refreshPerspectiveGuides();
		}
		this.refreshGuideOverlay();
	}

	/**
	 * Inject document access into the renderer's TextRenderer so axisBinding
	 * path references and flow chains resolve at layout time. Called after
	 * every RenderOrchestrator (re)construction.
	 */
	private wireTextDocumentResolver(): void {
		this.renderer.setTextDocumentResolver({
			getElementById: (id) => this.rendererStore.document.objects[id] ?? null,
			getWorldSegments: (id) =>
				this.spatialIndex.getElementWorldPath(id)?.segments ?? null,
			getGeometryRevision: (id) => this.textDepIndex.getGeometryRevision(id),
			getTextTransform: (element) => this.textInteraction.transformOf(element),
			findFlowSource: (textId) => this.textInteraction.findFlowSource(textId),
		});
		this.wireTextHitTester();
	}

	/**
	 * Bound texts hit-test on their axis path + glyph ink instead of the
	 * AABB (SelectTool clicks, PathEditTool's guide resolution, etc.).
	 * The constructor wires the resolver before spatialIndex exists, so this
	 * runs again right after spatialIndex construction.
	 */
	private wireTextHitTester(): void {
		this.spatialIndex?.setTextHitTester((element, x, y, tolerance) => {
			const textRenderer = this.renderer?.getTextRenderer();
			if (!textRenderer) return null;
			return textRenderer.hitTestBoundTextSync(element, x, y, tolerance);
		});
	}

	/**
	 * Recompute the red "…" overflow badges. Text-tool-only UI: badges show
	 * where content is actually lost (regions without an outgoing flow link).
	 * Async layout results are sequence-guarded; identical badge sets skip the
	 * overlay write to avoid flicker on every keystroke.
	 */
	/**
	 * Debounced badge refresh: object deltas arrive per keystroke while
	 * editing, and a full-document overflow pass per keystroke would thrash
	 * the layout caches the editor itself is racing on.
	 */
	private scheduleTextOverflowBadgeRefresh(): void {
		if (this.textOverflowRefreshTimer !== null) return;
		this.textOverflowRefreshTimer = setTimeout(() => {
			this.textOverflowRefreshTimer = null;
			void this.refreshTextOverflowBadges();
		}, 200);
	}

	private async refreshTextOverflowBadges(): Promise<void> {
		if (this.currentToolType !== "text") return;
		const textRenderer = this.renderer?.getTextRenderer();
		if (!textRenderer) return;
		const seq = ++this.textOverflowRefreshSeq;

		const badges: Array<{ textId: string; anchor: { x: number; y: number } }> =
			[];
		for (const obj of Object.values(this.rendererStore.document.objects)) {
			if (obj?.type !== "text") continue;
			// Regions with an outgoing link overflow into the next region
			if (obj.flow?.nextTextElementId) continue;
			// Skip the element being edited (override active): its layout is in
			// flux and recomputing it here races the editor's own extraction
			if (this.evaluatorStack.hasElementOverride(obj.id)) continue;
			try {
				const state = await textRenderer.getOverflowState(obj);
				if (!state.hasOverflow) continue;
				// Worldize through the element transform like every other
				// text overlay — untransformed anchors land far off for
				// rotated/scaled texts
				badges.push({
					textId: obj.id,
					anchor: this.textInteraction.localToWorld(obj)(state.anchorLocal),
				});
			} catch {
				// Layout failure (e.g. fonts still loading): skip this element
			}
		}

		if (seq !== this.textOverflowRefreshSeq) return;
		if (this.currentToolType !== "text") return;
		const key = JSON.stringify(badges);
		if (key === this.lastTextOverflowBadgeKey) return;
		this.lastTextOverflowBadgeKey = key;
		setTextOverflowOverlay(this.rendererStore.uiOverlayState, badges);
		this.markDirty("selection");
	}

	private scheduleFontMissingOutlineRefresh(): void {
		if (this.fontMissingRefreshTimer !== null) return;
		this.fontMissingRefreshTimer = setTimeout(() => {
			this.fontMissingRefreshTimer = null;
			this.refreshFontMissingOutlines();
		}, 200);
	}

	/**
	 * Outline (red box) each text element whose font could not be resolved —
	 * any run's fontSource is not currently loaded — while the text tool is
	 * active. Re-runs on document change and on FontManager "fontLoaded" so an
	 * outline clears once a still-loading font finishes loading.
	 */
	private refreshFontMissingOutlines(): void {
		if (this.currentToolType !== "text") return;
		const seq = ++this.fontMissingRefreshSeq;

		const bounds: WorldBounds[] = [];
		for (const obj of Object.values(this.rendererStore.document.objects)) {
			if (obj?.type !== "text") continue;
			if (!this.textHasUnresolvedFont(obj)) continue;
			const wb = this.spatialIndex.getWorldBounds(obj.id);
			if (!wb) continue;
			bounds.push({
				minX: wb.minX,
				minY: wb.minY,
				maxX: wb.maxX,
				maxY: wb.maxY,
			});
		}

		if (seq !== this.fontMissingRefreshSeq) return;
		if (this.currentToolType !== "text") return;
		const key = JSON.stringify(bounds);
		if (key === this.lastFontMissingKey) return;
		this.lastFontMissingKey = key;
		setFontMissingOverlay(this.rendererStore.uiOverlayState, bounds);
		this.markDirty("selection");
	}

	private textHasUnresolvedFont(text: TextElement): boolean {
		const sources = [
			text.defaultStyle.fontSource,
			...text.content.paragraphs.flatMap((p) =>
				p.runs.map((r) => r.style.fontSource),
			),
		];
		return sources.some((s) => !this.fonts.getLoadedFont(s));
	}

	/**
	 * Register a fixed-box region's box as its initial bounds so an empty
	 * region is selectable/linkable before the async layout result arrives
	 * (the synchronous glyph-based estimate degenerates for empty content).
	 */
	private registerInitialTextRegionBounds(text: TextElement): void {
		const { boxWidth, boxHeight } = text.layout;
		if (boxWidth === "auto" && boxHeight === "auto") return;
		const w = boxWidth === "auto" ? 0 : boxWidth;
		const h = boxHeight === "auto" ? 0 : boxHeight;
		if (w <= 0 && h <= 0) return;
		this.spatialIndex.setBounds(
			text.id,
			brandWorldBBox({
				minX: text.x,
				minY: text.y - h,
				maxX: text.x + w,
				maxY: text.y,
				width: w,
				height: h,
			}),
		);
	}

	/**
	 * Sync initial layers to Yjs. Must be called after spatialIndex and
	 * commands are ready, because the transactions issued here fire the
	 * observers that close over both.
	 */
	private syncInitialLayers(): void {
		this.yjsProvider.initializeDocument(this.rendererStore.document);
		console.log(
			`📝 Yjs initialized with ${Object.keys(this.rendererStore.document.layerNodes).length} layer(s)`,
		);
	}

	// ===== Public Accessors =====

	public getCollaboration(): ICollaboration | null {
		return this.collaboration;
	}

	/**
	 * Raw input record of the last stroke drawn with the pen tool. Kept on the
	 * tool instance, so switching tools discards it.
	 */
	public getLastPenStroke(): PenStrokeRecord | null {
		return this.tool instanceof PenTool ? this.tool.getLastStroke() : null;
	}

	/** Limits of the GPU device the renderer draws with, or `null` before the
	 *  renderer is initialized. */
	public get deviceLimits(): GPUSupportedLimits | null {
		return this.renderer.deviceLimits;
	}

	public get isReadonly(): boolean {
		return this.roomSchemaNewer || (this.collaboration?.isReadonly ?? false);
	}

	public getYjsProvider(): YjsProvider {
		return this.yjsProvider;
	}

	/**
	 * The authoring document (Y.Doc source of truth, before any stacked
	 * `DocumentEvaluator`s) as a plain cloned object. `uiState.document` holds
	 * the live evaluated view.
	 */
	public getDocumentSnapshot(): Document {
		return normalizeDocumentMaps(
			structuredClone(this.evaluatorStack.getAuthoringDocument()),
		);
	}

	/**
	 * Stack a `DocumentEvaluator` onto the evaluation pipeline (`Authoring -> Evaluated`)
	 * and optionally intercept element mutations in reverse stack order.
	 */
	public addDocumentEvaluator(
		evaluator: DocumentEvaluator,
	): DocumentEvaluatorHandle {
		return this.evaluatorStack.addEvaluator(evaluator);
	}

	/** Add a filter that the engine does not come with. See
	 *  `RenderOrchestrator.registerFilter`. */
	public async registerFilter(definition: AnyFilterDefinition): Promise<void> {
		await this.renderer.registerFilter(definition);
		// One that failed to start on another device can be registered again.
		const index = this.externalFilters.findIndex(
			({ id }) => id === definition.id,
		);
		if (index >= 0) this.externalFilters[index] = ref(definition);
		else this.externalFilters.push(ref(definition));
	}

	/** The filters added through {@link Paplico.registerFilter}. It is a Valtio
	 *  proxy, which tells when one is added. */
	public getExternalFilters(): readonly AnyFilterDefinition[] {
		return this.externalFilters;
	}

	/**
	 * Register a pull-based `ExternalSourceProvider` for `ExternalProvidedFile`
	 * entries whose `providerId` matches `provider.id`. Returns an unregister
	 * function that unsubscribes, evicts cached GPU textures for this provider,
	 * and redraws referencing image elements as empty.
	 */
	public registerExternalSourceProvider(
		provider: ExternalSourceProvider,
	): () => void {
		const existing = this.externalSourceProviders.get(provider.id);
		if (existing) {
			safeInvokeUnsubscribe(existing.unsubscribe);
			this.externalSourceProviders.delete(provider.id);
			this.renderer.evictExternalSourceProvider(provider.id);
		}
		let unsubscribe: (() => void) | null = null;
		try {
			unsubscribe =
				provider.subscribe?.(() =>
					this.invalidateExternalSourceProvider(provider.id),
				) ?? null;
		} catch {
			unsubscribe = null;
		}
		const entry = {
			provider,
			unsubscribe,
		};
		this.externalSourceProviders.set(provider.id, entry);
		this.invalidateExternalSourceProvider(provider.id);

		return () => {
			if (this.externalSourceProviders.get(provider.id) !== entry) return;
			this.unregisterExternalSourceProvider(provider.id);
		};
	}

	/**
	 * Unregister a previously registered `ExternalSourceProvider` by ID
	 * (including providers supplied via `Paplico.create({ externalSourceProviders })`),
	 * evict its cached GPU textures, and redraw referencing image elements as empty.
	 */
	public unregisterExternalSourceProvider(providerId: string): boolean {
		const entry = this.externalSourceProviders.get(providerId);
		if (!entry) return false;
		safeInvokeUnsubscribe(entry.unsubscribe);
		this.externalSourceProviders.delete(providerId);
		this.renderer.evictExternalSourceProvider(providerId);
		this.invalidateExternalSourceProvider(providerId);
		return true;
	}

	/**
	 * Register an element that the host defines. It takes the place of an
	 * earlier definition of the same type. Returns an unregister function.
	 */
	public registerCustomElement(
		definition: CustomElementDefinition<unknown>,
	): () => void {
		this.unregisterCustomElement(definition.type);
		this.customElements.register(definition);
		this.invalidateCustomElements(definition.type);
		return () => this.unregisterCustomElement(definition.type);
	}

	/**
	 * Unregister a custom element, also one passed to `Paplico.create`. Its
	 * elements stay in the document and draw nothing. Returns whether the type
	 * was registered.
	 */
	public unregisterCustomElement(customType: string): boolean {
		if (this.toolSettings.currentTool === customType) {
			this.tools.setCurrentTool("select");
		}
		if (!this.customElements.unregister(customType)) return false;
		this.renderer.evictCustomElements(customType);
		this.invalidateCustomElements(customType);
		return true;
	}

	private invalidateCustomElements(customType: string): void {
		this.pendingInvalidatedCustomTypes.add(customType);
		this.queueExternalPictureFlush();
	}

	private invalidateExternalSourceProvider(providerId: string): void {
		this.pendingInvalidatedProviderIds.add(providerId);
		this.queueExternalPictureFlush();
	}

	private queueExternalPictureFlush(): void {
		if (this.isExternalPictureFlushQueued) return;
		this.isExternalPictureFlushQueued = true;
		queueMicrotask(() => {
			this.isExternalPictureFlushQueued = false;
			this.flushExternalPictureInvalidations();
		});
	}

	private flushExternalPictureInvalidations(): void {
		const providerIds = new Set(this.pendingInvalidatedProviderIds);
		const customTypes = new Set(this.pendingInvalidatedCustomTypes);
		this.pendingInvalidatedProviderIds.clear();
		this.pendingInvalidatedCustomTypes.clear();

		const doc = this.rendererStore.document;
		const matchingResourceUids = new Set<string>();
		for (const resource of Object.values(doc.resources)) {
			if (
				resource.type === "external" &&
				providerIds.has(resource.providerId)
			) {
				matchingResourceUids.add(resource.uid);
			}
		}
		if (matchingResourceUids.size === 0 && customTypes.size === 0) return;

		const updatedElements = new Map<string, AnyArtObject>();
		for (const el of Object.values(doc.objects)) {
			if (
				(el.type === "image" && matchingResourceUids.has(el.resourceUid)) ||
				(el.type === "custom" && customTypes.has(el.customType))
			) {
				updatedElements.set(el.id, el);
			}
		}
		if (updatedElements.size === 0) return;

		const touchedDefs = this.defIndex.notifyDelta({
			added: new Map(),
			updated: updatedElements,
			deleted: new Set(),
		});
		if (touchedDefs.size > 0) {
			this.markDirty("render");
			return;
		}
		this.markDirty("elementMove", {
			upserted: new Set(updatedElements.keys()),
			deleted: new Set(),
		});
	}

	// ===== Collaboration (Dynamic) =====

	/**
	 * Attach a collaboration transport built by `factory` around the document's
	 * Y.Doc, replacing the current one.
	 */
	public connectCollaboration<T extends ICollaboration>(
		factory: (ydoc: Y.Doc) => T,
		{ document }: { document: CollaborationDocumentMode },
	): T {
		this.clearAllOverrides();
		this.destroyCollaboration();
		this.collaborationAbort = new AbortController();
		this.roomSchemaNewer = false;

		const { migrator } = this;
		const collab = attachCollaboration(this.yjsProvider, factory, document, {
			prepareMigrationContext:
				migrator && ((doc) => migrator.prepareContext(doc, this.fonts)),
			signal: this.collaborationAbort.signal,
			onRoomSchemaNewer: () => {
				this.roomSchemaNewer = true;
				this.clearAllOverrides();
				this.emit("collaborationChanged", undefined);
			},
			onReady: () => this.emit("collaborationReady", undefined),
		});
		this.collaboration = collab;
		this.liveStrokeSync = new LiveStrokeSync(
			collab,
			(evaluator) => this.addDocumentEvaluator(evaluator),
			{ isReadonly: () => this.isReadonly },
		);
		this.emit("collaborationChanged", undefined);
		return collab;
	}

	public clearCollaboration(): void {
		if (!this.collaboration) return;

		this.destroyCollaboration();
		this.roomSchemaNewer = false;
		this.emit("collaborationChanged", undefined);
	}

	private destroyCollaboration(): void {
		this.liveStrokeSync?.destroy();
		this.liveStrokeSync = null;
		this.collaboration?.destroy();
		this.collaboration = null;
		this.collaborationAbort?.abort();
		this.collaborationAbort = null;
	}

	// ===== Public Query Methods =====

	public findArtboardAtPoint(x: number, y: number): Artboard | null {
		for (
			let i = this.rendererStore.document.artboards.length - 1;
			i >= 0;
			i--
		) {
			const artboard = this.rendererStore.document.artboards[i];
			const bounds = getArtboardBounds(artboard);
			if (
				x >= bounds.minX &&
				x <= bounds.maxX &&
				y >= bounds.minY &&
				y <= bounds.maxY
			) {
				return artboard;
			}
		}
		return null;
	}

	// ===== Import/Export =====

	public async exportDocument({
		timelapse = true,
		rewriteSourcePath,
		appData,
	}: DocumentExportOptions = {}): Promise<Blob> {
		const primaryTarget = this.getPrimaryTarget();
		// Started before anything is awaited, so the recording and the document
		// are captured in the same task.
		const recording = timelapse
			? this.timelapseRecorder.getPackedTimelapseData()
			: null;
		const document = this.evaluatorStack.getAuthoringDocument();
		const doc = {
			...document,
			viewport: primaryTarget?.getViewport() ?? document.viewport,
			timelapse: (await recording) ?? undefined,
		};
		const { document: gcedDoc } = gcDocument(doc as Document);
		if (!rewriteSourcePath) return this.serializeDocument(gcedDoc, appData);

		return this.serializeDocument(
			{
				...gcedDoc,
				resources: createNullProtoRecord<DocumentResource>(
					Object.entries(gcedDoc.resources).map(([uid, resource]) => {
						if (resource.type !== "linked") return [uid, resource];
						const nextPath = rewriteSourcePath(resource.sourcePath);
						if (nextPath === undefined) {
							const { sourcePath: _, ...rest } = resource;
							return [uid, { ...rest, type: "file" as const }];
						}
						return [uid, { ...resource, sourcePath: nextPath }];
					}),
				),
			},
			appData,
		);
	}

	/**
	 * Serializes the document as a PDF-compatible file: a valid PDF with one
	 * preview page per artboard that embeds the full papf data.
	 * Preview rendering never blocks the save; a failed page is left blank.
	 */
	public async exportDocumentFile(
		options?: DocumentExportOptions,
	): Promise<Blob> {
		const [papf, pages, { wrapPapfInPdf }] = await Promise.all([
			this.exportDocument(options),
			renderPdfPreviewPages(
				this.createExportContext(this.evaluatorStack.getAuthoringDocument()),
			),
			import("./io/papf/pdfContainer"),
		]);
		return wrapPapfInPdf(new Uint8Array(await papf.arrayBuffer()), pages);
	}

	/**
	 * Wraps a stored papf into the same PDF-compatible file as
	 * `exportDocumentFile`, with preview pages drawn from that papf's own
	 * document. A stored revision shares element ids with the live document,
	 * so the pages are drawn through a throwaway isolated target.
	 */
	public async wrapDocumentFile(papf: Blob): Promise<Blob> {
		const { openPapfContainer, wrapPapfInPdf } = await import(
			"./io/papf/pdfContainer"
		);
		const { migrator } = this;
		const file = await openPapfContainer(papf, { migrator });
		const doc = await file.toDocument(
			migrator && ((stored) => migrator.prepareContext(stored, this.fonts)),
		);

		const target = new CanvasTarget(new OffscreenCanvas(300, 150));
		await this.renderer.initCanvasTarget(target, "isolated");
		try {
			const pages = await renderPdfPreviewPages({
				...this.createExportContext(),
				document: doc,
				targetId: target.id,
			});
			return wrapPapfInPdf(new Uint8Array(await papf.arrayBuffer()), pages);
		} finally {
			this.renderer.disposeCanvasTarget(target);
			target.dispose();
		}
	}

	/**
	 * Replace the current document with `source`. Returns the `appData` a
	 * file was exported with, or `null` when it holds none.
	 * @throws PaplicoError while a collaboration transport is attached, since
	 * the transport would keep syncing the discarded Y.Doc.
	 */
	public async importDocument(
		source: Blob | Document,
	): Promise<Record<string, unknown> | null> {
		this.assertNotCollaborating();

		const { doc, appData } =
			source instanceof Blob
				? await readDocumentFile(source, this.fonts, this.migrator)
				: { doc: source, appData: null };

		// The canvas would otherwise show the texts empty until their fonts load.
		await loadTextFonts(this.fonts, Object.values(doc.objects).filter(isText));

		// A transport may have been attached while the file and the fonts loaded.
		this.assertNotCollaborating();

		this.stopRendering();

		// Clear all UI state
		this.selection.clear();
		this.clearAllOverrides();
		this.rendererStore.editingScopeStack = [];
		this.scene3dController.endEdit();
		this.rendererStore.selectedArtboardId = null;
		this.rendererStore.uiOverlayState.overlays = {};
		this.rendererStore.toolSession = null;

		// The outgoing document's cache scope (GPU buffers included) would
		// otherwise linger until scope-LRU eviction.
		const outgoingDocumentId = this.rendererStore.document.id;

		// Replace document in Yjs
		this.yjsProvider.replaceDocument(doc);

		if (outgoingDocumentId !== doc.id) {
			this.renderer.dropDocumentCaches(outgoingDocumentId);
		}
		// The outgoing document's idle textures are of no use to the incoming one.
		this.renderer.trimIdle(0);

		// The recorder outlives the document. Take back the incoming file's own
		// recording — which also discards replaceDocument's update, a delta
		// against items no longer in the recording — then start a new segment
		// from a baseline built out of the document's content.
		this.timelapseRecorder.restoreFrom(doc.timelapse);
		this.timelapseRecorder.appendBaseline(
			Y.encodeStateAsUpdate(this.yjsProvider.ydoc),
		);
		// The incoming objects predate every future update, so the timelapse
		// ledger needs their bounds to detect anything leaving an artboard.
		this.timelapseRecorder.seedBounds(Object.keys(doc.objects));

		// Restore viewport
		const primaryTarget = this.getPrimaryTarget();
		if (primaryTarget && doc.viewport) {
			primaryTarget.setViewport({ ...doc.viewport });
		}

		this.yjsProvider.clearUndoHistory();

		this.rendererStore.currentLayerId =
			collectLayersInDrawOrder(this.rendererStore.document).at(0)?.id ?? null;

		this.createTool(this.toolSettings.currentTool);
		this.startRendering();
		this.setupBrushSettingsSubscription();

		return appData;
	}

	private assertNotCollaborating(): void {
		if (!this.collaboration) return;
		throw new PaplicoError(
			"DOCUMENT_OPEN_WHILE_CONNECTED",
			"Cannot replace the document while a collaboration transport is attached",
		);
	}

	// ===== Tool Management =====

	// lint-unused-exclude-public-api
	/**
	 * Draw with the pen or eraser tool from input positioned on the document,
	 * for hosts whose pointer never reaches a Paplico canvas. While a stroke
	 * from either this or a canvas is in progress, presses from the other are
	 * ignored.
	 *
	 * @returns false when the input was not handed to the tool: the current
	 *  tool is neither pen nor eraser, another stroke is in progress, or a
	 *  move/up arrived without a down.
	 */
	public dispatchDocumentPointer(
		phase: DocumentPointerPhase,
		input: DocumentPointerInput,
	): boolean {
		return this.documentPointer.dispatch(phase, input);
	}

	// lint-unused-exclude-public-api
	/** Drop the stroke started by dispatchDocumentPointer without committing it. */
	public cancelDocumentPointer(): void {
		this.documentPointer.cancel();
	}

	/**
	 * Run a per-layer hit test from the frontmost pickable layer backwards and
	 * return the first hit.
	 */
	private findInTopmostLayer(
		find: (layerId: string) => AnyArtObject | null,
	): AnyArtObject | null {
		for (const layer of this.pickableLayersTopmostFirst()) {
			const element = find(layer.id);
			if (element) return element;
		}
		return null;
	}

	/** Concatenate `find` over the pickable layers, topmost first. */
	private flatMapPickableLayers<T>(find: (layerId: string) => T[]): T[] {
		return this.pickableLayersTopmostFirst().flatMap((layer) => find(layer.id));
	}

	private shouldRestrictToCurrentLayer(): boolean {
		return (
			(this.tool instanceof SelectTool || this.tool instanceof PathEditTool) &&
			this.toolSettings.selectCurrentLayerOnly &&
			this.rendererStore.editingScopeStack.length === 0
		);
	}

	/** The layers the tools pick elements from; select and path-edit tools may narrow them to the current layer. */
	private pickableLayersTopmostFirst(): Layer[] {
		const { document, currentLayerId } = this.rendererStore;
		if (!this.shouldRestrictToCurrentLayer()) {
			return filterPickableLayersTopmostFirst(document, null);
		}
		// With no current layer, "current layer only" leaves nothing to pick.
		if (currentLayerId == null) return [];
		return filterPickableLayersTopmostFirst(document, currentLayerId);
	}

	private createToolContext(): ToolContext {
		// A pick with a scope open renders the pixel, which takes longer than
		// pointer moves arrive. Only the latest point waiting behind the running
		// render is kept; the ones it replaces pick nothing.
		let waitingScopePick: {
			world: { x: number; y: number };
			zoom: number;
			resolve: (color: Color | null) => void;
		} | null = null;
		let scopePickRunning = false;
		const pickWithScopeOpen = (world: { x: number; y: number }, zoom: number) =>
			new Promise<Color | null>((resolve) => {
				waitingScopePick?.resolve(null);
				waitingScopePick = { world, zoom, resolve };
				if (scopePickRunning) return;
				scopePickRunning = true;
				void (async () => {
					while (waitingScopePick) {
						const pick = waitingScopePick;
						waitingScopePick = null;
						pick.resolve(
							await this.renderPixelColor(pick.world, pick.zoom).catch(
								() => null,
							),
						);
					}
					scopePickRunning = false;
				})();
			});

		return new ToolContext({
			textToolController: this.textToolController,
			scene3dController: this.scene3dController,

			strokeComplete: (path) => {
				this.commands.addPath(path);
				const committed = path.id in this.rendererStore.document.objects;
				this.clearAllOverrides(committed ? "commit" : "cancel");
				if (!committed) return;
				this.spatialIndex.invalidateBounds(path.id);

				if (this.toolSettings.selectStrokeAfterDraw) {
					this.selection.selectElement(path.id);
					this.selection.updateSelectionBounds();
					this.refreshSelectionUIForCurrentTool();
				}
			},
			previewUpdate: (path, options) => {
				if (path) {
					const layerId = this.rendererStore.currentLayerId;
					if (layerId) {
						this.setLocalStrokePreview(
							layerId,
							path,
							options?.syncToPeers !== false,
						);
					}
				} else {
					this.clearLocalStrokePreview();
				}
			},
			textPreviewUpdate: (text) => {
				if (text) {
					if (
						this.activeTextPreviewId &&
						this.activeTextPreviewId !== text.id
					) {
						const prevId = this.activeTextPreviewId;
						this.clearElementOverride(prevId);
						this.renderer.invalidateTextCache(prevId);
					}
					this.activeTextPreviewId = text.id;
					this.setElementOverride(text);
					this.renderer.invalidateTextCache(text.id);
				} else if (this.activeTextPreviewId) {
					const prevId = this.activeTextPreviewId;
					this.activeTextPreviewId = null;
					this.clearElementOverride(prevId);
					this.renderer.invalidateTextCache(prevId);
				}
			},

			eraseElement: (id) => this.commands.deleteElements([id]),
			updateElement: (elementId, updates) => {
				const layerId = this.rendererStore.currentLayerId ?? "";
				this.evaluatorStack.commitDroppingElementOverrides([elementId], () => {
					this.commands.updateElement(layerId, elementId, updates);
				});
			},
			addPaths: (paths) => {
				for (const path of paths) {
					this.commands.addPath(path);
				}
			},
			transact: (fn) => this.commands.transact(fn),
			getCurrentLayer: () => this.getCurrentLayer(),
			getLayerList: () => this.rendererStore.document,
			getObjects: () => this.evaluatorStack.getPreOverrideDocument().objects,

			elementSelect: (id, bounds) => {
				this.selection.selectElement(id, bounds);
			},
			elementSelectInScope: (id) => {
				this.selection.selectElementInScope(id);
			},
			elementToggleSelect: (id, bounds) =>
				this.selection.toggleElement(id, bounds),
			elementsMove: (ids, dx, dy) => {
				const currentLayerId = this.rendererStore.currentLayerId;
				if (!currentLayerId) return;

				this.evaluatorStack.commitDroppingElementOverrides(ids, () => {
					this.renderChangeSubscriber.withTransformOnlyChange(() => {
						this.commands.moveElements(
							ids.map((id) => ({ layerId: currentLayerId, elementId: id })),
							dx,
							dy,
						);
					});
				});

				// Reshape the spine to follow any moved blend keys.
				for (const id of ids) this.commands.rebuildBlendSpineIfKey(id);

				// Invalidate bounds for groups whose children moved
				for (const id of ids) {
					if (this.rendererStore.document.objects[id]?.type === "group") {
						this.spatialIndex.invalidateBounds(id);
					}
				}
			},
			elementsResize: (ids, frame, newBounds, flip) => {
				this.evaluatorStack.commitDroppingElementOverrides(ids, () => {
					this.commands.resizeElements(ids, frame, newBounds, flip);
				});
			},
			elementsReflect: (ids, origin, angle) => {
				this.evaluatorStack.commitDroppingElementOverrides(ids, () => {
					this.commands.reflectElements(ids, origin, angle);
				});
			},
			elementsRotate: (ids, angleDeg, cx, cy) => {
				this.evaluatorStack.commitDroppingElementOverrides(ids, () => {
					this.commands.rotateElements(ids, angleDeg, cx, cy);
				});
			},
			uiUpdateSelectionUI: (ui) => {
				if (this.tool instanceof ArtboardTool) {
					setArtboardSelectionOverlay(
						this.rendererStore.uiOverlayState,
						ui as ArtboardSelectionUIData | null,
					);
					return;
				}
				setSelectionOverlay(
					this.rendererStore.uiOverlayState,
					ui as SelectionUIData | null,
				);
				this.rendererStore.selectionBounds =
					(ui as SelectionUIData | null)?.bounds ?? null;
			},
			selectionSelectMultiple: (ids) => {
				this.selection.selectMultiple(ids);
			},
			selectionClear: () => {
				this.selection.clear();
				if (this.tool instanceof GradientTool) {
					setSelectionOverlay(this.rendererStore.uiOverlayState, null);
				}
			},
			uiRefreshSelectionUI: (includeHandles) => {
				this.refreshSelectionUI(includeHandles);
			},
			uiSetHoveredElement: (elementId) => {
				this.setHoveredElement(elementId);
			},
			getSelectedElementIds: () => this.rendererStore.selectedElementIds,
			setKeyObject: (id) => {
				this.selection.setKeyObject(id);
			},
			getKeyObjectId: () => this.rendererStore.keyObjectId,
			findElementAtPoint: (x, y, tolerance) =>
				this.findInTopmostLayer((layerId) =>
					this.spatialIndex.findElementAtPoint(layerId, x, y, tolerance),
				),
			findLeafElementAtPoint: (x, y, tolerance) =>
				this.findInTopmostLayer((layerId) =>
					this.spatialIndex.findLeafElementAtPoint(layerId, x, y, tolerance),
				),
			findPaintedElementsAtPoint: (x, y) =>
				this.flatMapPickableLayers((layerId) =>
					this.spatialIndex.findPaintedElementsAtPoint(layerId, x, y),
				),
			findSelectableElementsAtPoint: (x, y, tolerance) =>
				this.flatMapPickableLayers((layerId) =>
					this.spatialIndex.findSelectableElementsAtPoint(
						layerId,
						x,
						y,
						tolerance,
					),
				),
			findRepeatInstanceAtPoint: (repeatId, x, y, tolerance) =>
				this.spatialIndex.findRepeatInstanceAtPoint(repeatId, x, y, tolerance),
			findElementsInRect: (minX, minY, maxX, maxY) =>
				this.flatMapPickableLayers((layerId) =>
					this.spatialIndex.findElementsInRect(layerId, minX, minY, maxX, maxY),
				),
			enterEditingScope: (elementId, instanceIndex) =>
				this.selection.enterEditingScope(elementId, instanceIndex),
			exitEditingScopeOneLevel: () => void this.exitEditingScopeOneLevel(),
			getEditingScopeId: () =>
				this.rendererStore.editingScopeStack.at(-1)?.id ?? null,
			isElementEditable: (elementId) =>
				this.selection.isElementEditable(elementId),
			isElementLocked: (elementId) =>
				this.spatialIndex.isElementLocked(elementId),
			isElementGuide: (elementId) =>
				this.spatialIndex.findGuideOwnerId(elementId) !== null,
			isCurrentLayerLocked: () => {
				const layerId = this.rendererStore.currentLayerId;
				if (!layerId) return false;
				if (isLayerNodeLocked(this.rendererStore.document, layerId))
					return true;
				const editingScopeId = this.rendererStore.editingScopeStack.at(-1)?.id;
				if (editingScopeId && this.spatialIndex.isElementLocked(editingScopeId))
					return true;
				return false;
			},
			onLayerLockedDrawAttempt: () =>
				this.emit("layerLockedDrawAttempt", {
					targetId: this.getActiveTarget()?.id ?? null,
				}),
			isReadonly: () => this.isReadonly,
			getElement: (id) =>
				this.evaluatorStack.getPreOverrideDocument().objects[id] ?? null,
			resolveElementAppearance: (element) =>
				this.spatialIndex.resolveAppearance(element),
			getBounds: (id) => this.spatialIndex.getWorldBounds(id),
			getWorldGeometryBounds: (id) =>
				this.spatialIndex.getWorldGeometryBounds(id),
			getElementFrame: (id) => this.spatialIndex.getElementFrame(id),
			getElementWorldSegments: (id) =>
				this.spatialIndex.getElementWorldSegments(id),
			getAncestorTransform: (id) => this.spatialIndex.getAncestorTransform(id),
			updateSelectedElementFilter: (index, params) =>
				this.commands.updateFilterForSelectedElement(index, { params }),
			addElementToLayer: (layerId, element) =>
				this.commands.addElementToLayer(layerId, element),
			addObjectToDocument: (element) =>
				this.commands.addObjectToDocument(element),
			duplicateElementsByIds: (elementIds, offset) =>
				this.commands.duplicateElementsByIds(elementIds, offset),
			textEdit: (element) => {
				if (element.type !== "text") return;
				this.updateToolState({ currentTool: "text" });
				if (this.tool instanceof TextTool) {
					this.tool.enterEditModeForElement(element);
				}
			},
			openCustomElementTool: (element) => {
				if (!this.customElements.getTool(element.customType)) return false;
				if (!this.rendererStore.selectedElementIds.includes(element.id)) {
					this.selection.selectElement(element.id);
				}
				this.updateToolState({
					currentTool: element.customType as CustomToolType,
				});
				return true;
			},
			previewCustomElement: (elementId, updates) => {
				if (!updates) {
					this.clearElementOverride(elementId);
					return;
				}
				const element =
					this.evaluatorStack.getPreOverrideDocument().objects[elementId];
				if (element?.type !== "custom") return;
				this.setElementOverride({
					...element,
					data: Object.fromEntries(
						Object.entries({ ...element.data, ...updates.data }).filter(
							([, value]) => value !== undefined,
						),
					),
				});
			},
			getResource: (uid) => this.rendererStore.document.resources[uid] ?? null,
			scene3dOpenEditor: (element) => {
				if (!isScene3D(element)) return;
				// The scene3d tool exists only once the tool change is delivered
				// (see setupBrushSettingsSubscription), which opens the editor.
				this.pendingScene3DEditorElementId = element.id;
				this.updateToolState({ currentTool: "scene3d" });
			},
			scene3dExitEdit: () => {
				this.tools.setCurrentTool("select");
			},
			scene3dCreate: (x, y, width, height) =>
				this.commands.createScene3D(x, y, width, height),
			scene3dGetDef: (sceneId) => this.getScene3DDefWithPreview(sceneId),
			scene3dAddNode: (sceneId, node) =>
				this.commands.scene3dAddNode(sceneId, node),
			scene3dCommitNode: (sceneId, nodeId, patch) =>
				this.commands.scene3dCommitNode(sceneId, nodeId, patch),
			scene3dPreviewCamera: (elementId, camera) => {
				if (!camera) {
					this.clearElementOverride(elementId);
				} else {
					const element =
						this.evaluatorStack.getPreOverrideDocument().objects[elementId];
					if (element && isScene3D(element)) {
						this.setElementOverride({ ...element, camera });
					}
				}
			},
			scene3dPreviewNodes: (sceneId, nodes) => {
				if (!nodes) {
					if (this.scene3dDefPreviews.delete(sceneId)) {
						this.markDirty("preview");
					}
					return;
				}
				const def = this.rendererStore.document.scenes3d?.[sceneId];
				if (!def) return;
				this.scene3dDefPreviews.set(sceneId, { ...def, nodes: [...nodes] });
				this.markDirty("preview");
			},
			scene3dRaycastNode: (request) =>
				getScene3DServiceSync()?.raycastNode(request) ?? null,
			scene3dGetNodeBounds: (request) =>
				getScene3DServiceSync()?.getNodeBounds(request) ?? null,
			scene3dSetGuideSource: (elementId) =>
				this.setPerspectiveGuideSource(elementId),
			getPerspectiveGuides: () => this.perspectiveGuides,
			scene3dGetFigureRig: (resourceUid) =>
				getScene3DServiceSync()?.getFigureRig(resourceUid) ?? null,
			snapElements: (movingIds, originalBounds, dx, dy, zoom) =>
				this.spatialIndex.snapElements(movingIds, originalBounds, dx, dy, zoom),

			pathSelect: (id) => this.selection.selectElement(id),
			pathUpdate: (pathId, segments) => {
				this.evaluatorStack.commitDroppingElementOverrides([pathId], () => {
					this.commands.updateElement("", pathId, { segments });
				});
				// Blend spine ↔ keys sync: editing the spine redistributes the keys;
				// editing/moving a key reshapes the spine through the keys.
				this.commands.reflowBlendsForSpine(pathId);
				this.commands.rebuildBlendSpineIfKey(pathId);
			},
			batchPathUpdate: (paths) => {
				const pathIds = paths.map(([pathId]) => pathId);
				const updates = paths.map(([pathId, segments]) => ({
					elementId: pathId,
					updates: { segments },
				}));
				this.evaluatorStack.commitDroppingElementOverrides(pathIds, () => {
					this.yjsProvider.batchUpdateElements(updates);
				});
				for (const pathId of pathIds) {
					this.commands.reflowBlendsForSpine(pathId);
					this.commands.rebuildBlendSpineIfKey(pathId);
				}
			},
			previewSegments: (pathId, segments) => {
				const obj =
					this.evaluatorStack.getPreOverrideDocument().objects[pathId];
				if (obj?.type !== "path") return;
				this.setElementOverride({
					...obj,
					segments,
				} satisfies Path);
			},
			findPathAtPoint: (x, y, tolerance, deepSearch) => {
				for (const layer of this.pickableLayersTopmostFirst()) {
					const path = this.spatialIndex.findPathAtPoint(
						layer.id,
						x,
						y,
						tolerance,
						deepSearch,
					);
					if (path) return path;
					// Bound texts occlude their (invisible) axis path: resolve
					// through the text so the guide path stays reachable
					const element = this.spatialIndex.findElementAtPoint(
						layer.id,
						x,
						y,
						tolerance,
					);
					if (element?.type === "text" && element.axisBinding) {
						const axisPath =
							this.rendererStore.document.objects[
								element.axisBinding.pathObjectId
							];
						if (
							axisPath?.type === "path" &&
							!this.spatialIndex.isElementLocked(axisPath.id)
						) {
							return axisPath;
						}
					}
				}
				return null;
			},
			replacePathWithPaths: (pathId, runs) =>
				this.commands.replacePathWithPaths(pathId, runs),
			pathEditGetSelectionMode: () => {
				return this.toolSettings.pathEditSelectionMode;
			},
			pathEditGetMode: () => {
				return this.toolSettings.pathEditMode;
			},
			getStrokeSmoothing: () => ({
				stabilization: this.toolSettings.stabilization,
				smoothingMethod: this.toolSettings.smoothingMethod,
			}),
			pathEditSetMode: (mode) => {
				this.toolSettings.pathEditMode = mode;
			},
			stashPathEditUndoSelection: (handleKeys) =>
				this.yjsProvider.stashUndoMeta("pathEditSelection", handleKeys),
			selectGetSelectionMode: () => {
				return this.toolSettings.selectSelectionMode;
			},
			pathEditUpdateSelectedAnchors: (anchors) => {
				this.toolSettings.pathEditSelectedAnchors = anchors;
			},
			getPathById: (pathId) => {
				const obj = this.rendererStore.document.objects[pathId];
				return obj?.type === "path" ? obj : null;
			},
			getAllEditablePaths: () => {
				const restrict =
					this.tool instanceof PathEditTool &&
					this.shouldRestrictToCurrentLayer();
				if (restrict && this.rendererStore.currentLayerId == null) return [];
				return collectEditablePaths(
					this.rendererStore.document,
					this.rendererStore.editingScopeStack.at(-1)?.id ?? null,
					{
						onlyLayerId: restrict ? this.rendererStore.currentLayerId : null,
						excludeLocked: true,
						guidesLocked: this.spatialIndex.isGuidesLocked(),
					},
				);
			},
			isPointInsideAncestorClips: (elementId, x, y) =>
				this.spatialIndex.isPointInsideAncestorClips(elementId, x, y),

			artboardCreate: (artboard) => this.commands.addArtboard(artboard),
			artboardSelect: (id) => this.selection.selectArtboard(id),
			artboardUpdate: (id, updates) =>
				this.commands.updateArtboard(id, updates),
			getArtboards: () => this.rendererStore.document.artboards,
			getSelectedArtboardId: () => this.rendererStore.selectedArtboardId,
			findArtboardAtPoint: (x, y) => this.findArtboardAtPoint(x, y),
			snapArtboard: (id, bounds, dx, dy, zoom) =>
				this.spatialIndex.snapArtboard(id, bounds, dx, dy, zoom),
			snapArtboardToElements: (bounds, zoom) =>
				this.spatialIndex.snapBoundsToElements(bounds, zoom),
			findElementsOnArtboard: (artboard) =>
				this.spatialIndex.findElementsOverlappingArtboard(artboard),
			artboardMoveCommit: (id, updates, elements, deltaX, deltaY) =>
				this.commands.commitArtboardMove(id, updates, elements, deltaX, deltaY),
			artboardDuplicate: (id, offset) =>
				this.commands.duplicateArtboard(id, offset),

			pathDraftCreate: (path) => {
				const currentLayerId = this.rendererStore.currentLayerId;
				if (!currentLayerId) return;
				this.commands.addPath(path);
				this.commands.stopUndoCapture();
			},
			pathDraftUpdate: (layerId, pathId, segments) => {
				this.commands.updateElement(layerId, pathId, { segments });
				this.commands.stopUndoCapture();
			},
			pathDraftDelete: (_layerId, pathId) => {
				this.commands.deleteElements([pathId]);
				this.commands.stopUndoCapture();
			},
			pathBakeToWorld: (pathId) => this.commands.bakePathToWorld(pathId),
			pathComplete: (pathId) => {
				this.spatialIndex.invalidateBounds(pathId);
				this.selection.selectElement(pathId);
				this.selection.updateSelectionBounds();
				this.refreshSelectionUIForCurrentTool();
			},

			shapeComplete: (path) => {
				this.commands.addPath(path);
				const committed = path.id in this.rendererStore.document.objects;
				this.clearAllOverrides(committed ? "commit" : "cancel");
				if (!committed) return;
				this.spatialIndex.invalidateBounds(path.id);
				this.selection.selectElement(path.id);
				this.selection.updateSelectionBounds();
				this.refreshSelectionUIForCurrentTool();
			},

			getTextDefaults: () => ({
				style: this.toolSettings.textDefaultStyle,
				alignment: this.toolSettings.textDefaultAlignment,
				writingMode: this.toolSettings.textDefaultWritingMode,
			}),
			textCreate: (text) => {
				this.commands.addText(text);
				this.registerInitialTextRegionBounds(text);
				const bounds = this.spatialIndex.getBounds(text.id, text);
				this.selection.selectElement(text.id, bounds ?? undefined);
			},
			textCreateOnPath: (text, pathObjectId, mode, clickWorld) => {
				// onPath: anchor the text at the point on the path nearest the click
				if (mode === "onPath" && text.axisBinding?.mode === "onPath") {
					const worldPath = this.spatialIndex.getElementWorldPath(pathObjectId);
					if (worldPath) {
						const table = buildArcLengthTable(worldPath.segments);
						const total = table.at(-1)?.cumulativeLength ?? 0;
						if (total > 0) {
							const arc = arcLengthOfNearestSpinePoint(
								clickWorld,
								worldPath.segments,
								table,
								total,
							);
							text.axisBinding.startOffset = arc / total;
						}
					}
				}
				// The axis path keeps its own element but stops being painted, so
				// its appearance moves onto the text: the converted object keeps
				// the look it had as a path
				const axisPath = this.rendererStore.document.objects[pathObjectId];
				if (axisPath) {
					if (axisPath.filters?.length) {
						text.filters = deepClone(axisPath.filters);
					}
					text.opacity = axisPath.opacity;
					text.blendMode = axisPath.blendMode;
				}

				// addText puts the text in the current layer; make that the layer
				// of the path it rides
				this.selection.followLayerOf([pathObjectId]);
				this.commands.transact((commands) => {
					commands.addText(text);
					if (!axisPath) return;
					commands.updateElement("", pathObjectId, {
						filters: [],
						opacity: 1,
						blendMode: "normal",
					});
				});
				// Until async layout lands, approximate the region with the axis
				// path's bounds so the empty text is selectable/linkable at once
				const pathBounds = this.spatialIndex.getBounds(pathObjectId);
				if (pathBounds) this.spatialIndex.setBounds(text.id, pathBounds);
				this.selection.selectElement(text.id);
			},
			textFlowLink: (sourceTextId, targetTextId) => {
				this.commands.updateElement("", sourceTextId, {
					flow: { nextTextElementId: targetTextId },
				} as Partial<AnyArtObject>);
				void this.refreshTextOverflowBadges();
			},
			textFlowUnlink: (sourceTextId) => {
				this.commands.updateElement("", sourceTextId, {
					flow: undefined,
				} as Partial<AnyArtObject>);
				void this.refreshTextOverflowBadges();
			},
			textFindFlowSource: (textId) =>
				this.textInteraction.findFlowSource(textId),
			listTextElements: () =>
				Object.values(this.rendererStore.document.objects).filter(
					(obj): obj is TextElement => obj?.type === "text",
				),
			textChainMembers: (textId) => this.textInteraction.chainMembers(textId),
			hitTestTextGlyph: (textElement, worldX, worldY) =>
				this.textInteraction.hitTestGlyph(textElement, worldX, worldY),
			getTextGlyphQuads: (textElement, charIndices) =>
				this.textInteraction.glyphQuads(textElement, charIndices),
			textCharTouchCommit: (text, { newUndoStep }) => {
				const layerId = this.rendererStore.currentLayerId;
				if (!layerId) return undefined;
				if (this.activeTextPreviewId === text.id) {
					this.activeTextPreviewId = null;
				}
				if (newUndoStep) this.commands.stopUndoCapture();
				this.evaluatorStack.commitDroppingElementOverrides([text.id], () => {
					this.renderer.invalidateTextCache(text.id);
					this.commands.updateElement(
						layerId,
						text.id,
						pickTextEditUpdates(text),
					);
				});
				const stored = this.rendererStore.document.objects[text.id];
				// Glyphs moved, so refresh precise bounds/selection like textComplete
				void (async () => {
					const textRenderer = this.renderer?.getTextRenderer();
					if (!textRenderer) return;
					try {
						const result = await textRenderer.textElementToPaths(text);
						const bounds = this.spatialIndex.setMeasuredTextBounds(
							text,
							result.bounds,
						);
						if (this.rendererStore.selectedElementIds.includes(text.id)) {
							this.selection.selectElement(text.id, bounds);
							this.refreshSelectionUIForCurrentTool();
						}
					} catch (err) {
						console.error("Failed to compute text bounds:", err);
					}
				})();
				return stored ? deepClone(stored as TextElement) : undefined;
			},
			textCharTouchModeChange: (enabled) => {
				this.toolSettings.textCharTouchMode = enabled;
			},
			textComplete: async (text) => {
				if (this.activeTextPreviewId === text.id) {
					this.activeTextPreviewId = null;
				}
				const currentLayerId = this.rendererStore.currentLayerId;
				if (!currentLayerId) {
					this.clearElementOverride(text.id);
					return;
				}

				this.evaluatorStack.commitDroppingElementOverrides([text.id], () => {
					this.renderer.invalidateTextCache(text.id);
					this.commands.updateElement(
						currentLayerId,
						text.id,
						pickTextEditUpdates(text),
					);
				});
				const textRenderer = this.renderer?.getTextRenderer();
				if (!textRenderer) return;

				try {
					const result = await textRenderer.textElementToPaths(text);
					const bounds = this.spatialIndex.setMeasuredTextBounds(
						text,
						result.bounds,
					);
					// Only update selection if the element is still selected — user may
					// have switched to a different text element during async layout
					if (this.rendererStore.selectedElementIds.includes(text.id)) {
						this.selection.selectElement(text.id, bounds);
						// Rebuild the overlay quad like pathComplete/shapeComplete do —
						// selectElement only updates the store, so without this the
						// displayed bbox stays where it was built at edit start (visibly
						// wrong for center/right-aligned text, whose glyphs re-anchor)
						this.refreshSelectionUIForCurrentTool();
					}
				} catch (err) {
					console.error("Failed to compute text bounds:", err);
				}
			},
			persistTextEdit: (textElement) => {
				const layerId = this.rendererStore.currentLayerId;
				if (!layerId) return undefined;
				if (this.activeTextPreviewId === textElement.id) {
					this.activeTextPreviewId = null;
				}
				this.evaluatorStack.commitDroppingElementOverrides(
					[textElement.id],
					() => {
						this.commands.updateElement(
							layerId,
							textElement.id,
							pickTextEditUpdates(textElement),
						);
					},
				);
				const stored = this.rendererStore.document.objects[textElement.id];
				return stored ? deepClone(stored as TextElement) : undefined;
			},
			textDelete: (id) => {
				if (this.activeTextPreviewId === id) {
					this.activeTextPreviewId = null;
				}
				this.clearElementOverride(id);
				this.commands.deleteElements([id]);
			},
			editStart: (text) => {
				const bounds = this.spatialIndex.getBounds(text.id, text);
				this.selection.selectElement(text.id, bounds ?? undefined);

				const { t, isIdentity } = this.textInteraction.transformOf(text);

				let cursorX = text.x;
				let cursorY = text.y;
				let cursorHeight = text.defaultStyle.fontSize;

				if (!isIdentity) {
					const world = applyTransformToPoint(text.x, text.y, t);
					cursorX = world.x;
					cursorY = world.y;
					cursorHeight *= Math.abs(t.scaleY);
				}

				this.textToolController?.startTextEdit(
					text.id,
					cursorX,
					cursorY,
					cursorHeight,
					text.layout.writingMode,
					t.rotation,
				);
			},
			editEnd: () => {
				this.clearAllOverrides();
				this.textToolController?.endTextEdit();
			},
			getFontVariationAxes: (source) => this.fonts.getVariationAxes(source),
			findTextAtPoint: (x, y) => this.textInteraction.findTextAtPoint(x, y),
			updateTextCursor: (_cursorPos, x, y, fontSize, rotation) => {
				this.textToolController?.updateTextCursor(x, y, fontSize, rotation);
			},
			selectionStyleChange: (summary) => {
				this.textToolController?.updateSelectionStyle(summary);
			},
			selectionRangeChange: (
				textElement,
				startIndex,
				endIndex,
				composition,
			) => {
				const controller = this.textToolController;
				if (!controller) return;
				controller.updateTextRange(
					composition
						? Promise.all(
								composition.map(async (range) =>
									(
										await this.textInteraction.selectionRects(
											textElement,
											range.start,
											range.end,
										)
									).map((rect) => ({ ...rect, thick: range.thick })),
								),
							).then((groups) => groups.flat())
						: this.textInteraction.selectionRects(
								textElement,
								startIndex,
								endIndex,
							),
					!!composition,
				);
			},
			getCursorWorldPosition: (textElement, charIndex) =>
				this.textInteraction.cursorWorldPosition(textElement, charIndex),
			hitTestCharacter: (textElement, worldX, worldY) =>
				this.textInteraction.hitTestCharacter(textElement, worldX, worldY),
			getLineNavigationTarget: async (textElement, charIndex, direction) => {
				const textRenderer = this.renderer?.getTextRenderer();
				if (!textRenderer) return null;
				return textRenderer.getLineNavigationTarget(
					textElement,
					charIndex,
					direction,
				);
			},
			getLineStartEnd: async (textElement, charIndex, which) => {
				const textRenderer = this.renderer?.getTextRenderer();
				if (!textRenderer) return null;
				return textRenderer.getLineStartEnd(textElement, charIndex, which);
			},

			getSelectedElement: () => {
				if (this.rendererStore.selectedElementIds.length !== 1) return null;
				const id = this.rendererStore.selectedElementIds[0];
				return this.rendererStore.document.objects[id] ?? null;
			},
			getSelectedElementBounds: () => {
				if (this.rendererStore.selectedElementIds.length !== 1) return null;
				const id = this.rendererStore.selectedElementIds[0];
				// World bounds (including ancestor transforms, e.g. a parent blend or
				// group) so the gradient-edit handles align with where the element is
				// drawn. getBounds() omits ancestors and offsets the UI for nested
				// elements such as a blend's source.
				return this.spatialIndex.getWorldBounds(id);
			},
			updateFill: (fill) => {
				const selectedIds = this.rendererStore.selectedElementIds;
				this.evaluatorStack.commitDroppingElementOverrides(selectedIds, () => {
					this.commands.updateGradientTargetFill(fill);
				});
			},
			getGradientTargetFillUid: () => this.toolSettings.gradientTargetFillUid,
			setGradientTargetFillUid: (uid) => {
				this.tools.setGradientTargetFillUid(uid);
			},
			setGradientSelectedStopId: (id) => {
				this.tools.setGradientSelectedStopId(id);
			},
			setGradientSelectedStopIndex: (index) => {
				this.tools.setGradientSelectedStopIndex(index);
			},
			deleteSelectedGradientStop: () => this.gradientDeleteSelectedStop(),
			getActiveStrokeAppearance: () => this.getActiveStrokeAppearance(),
			getActiveFillAppearance: () => this.getActiveFillAppearance(),
			requestRender: (reason) => {
				if (reason === "cursor") this.ui?.refreshToolCursor();
				if (reason === "document" || reason === "selection") {
					this.toolContext.cachedRegionImageData = null;
				}
				this.markDirty(reason);
			},

			uiSetOverlay: (key, overlay) => this.setUIOverlay(key, overlay),
			uiSetToolSession: (session) => {
				this.rendererStore.toolSession = session;
			},
			uiHitTest: (point) => {
				const target = this.getActiveTarget();
				const overlays = this.rendererStore.uiOverlayState.overlays;
				if (!target || !overlays) return null;
				return hitTestOverlays(
					overlays,
					point,
					target.getViewport(),
					target.width,
					target.height,
				);
			},
			previewDeformation: (updates) => {
				const baseObjects =
					this.evaluatorStack.getPreOverrideDocument().objects;
				const elements: AnyArtObject[] = [];
				for (const { elementId, updates: elUpdates } of updates) {
					const obj = baseObjects[elementId];
					if (obj) {
						elements.push({ ...obj, ...elUpdates } as AnyArtObject);
					}
				}
				if (elements.length > 0) {
					this.evaluatorStack.setElementOverrides(elements);
				}
			},
			clearDeformationPreview: (elementIds) => {
				this.evaluatorStack.clearElementOverrides(elementIds);
			},
			applyDeformation: (updates) => {
				this.evaluatorStack.commitDroppingElementOverrides(
					updates.map(({ elementId }) => elementId),
					() => {
						for (const { elementId, layerId, updates: elUpdates } of updates) {
							// The tool judged the lock on its targets when the gesture began;
							// these are the elements that gesture reaches through them.
							this.commands.writeElement(layerId, elementId, elUpdates);
						}
					},
				);
			},
			restoreOriginal: (updates) => {
				this.evaluatorStack.clearElementOverrides(
					updates.map(({ elementId }) => elementId),
				);
			},
			perspectiveWarpCompute: (ids, corners, sourceCorners) => {
				const layerId = this.rendererStore.currentLayerId;
				if (!layerId) return [];
				return this.commands
					.computePerspectiveWarpUpdates(ids, corners, sourceCorners)
					.map((u) => ({ ...u, layerId }));
			},
			outlineTextElements: (ids) => this.commands.outlineTextElements(ids),
			complete: () => {
				this.tools.setCurrentTool("select");
			},
			getCurrentLayerId: () => this.rendererStore.currentLayerId,

			getViewport: () => {
				const t = this.getActiveTarget();
				if (!t) return null;
				return {
					viewport: t.getViewport(),
					canvasWidth: t.width,
					canvasHeight: t.height,
				};
			},

			renderWorldRegionToImageData: async (region, scale, opts) => {
				const key = [
					region.centerX,
					region.centerY,
					region.worldWidth,
					region.worldHeight,
					scale,
					opts?.paintArtboardBackgrounds ? 1 : 0,
				].join(",");
				const cache = this.toolContext.cachedRegionImageData;
				if (cache && cache.key === key) return cache.imageData;

				const imageData = await this.renderer.renderWorldRegionToImageData(
					region,
					scale,
					snapshot(this.rendererStore.document) as Document,
					opts,
				);
				if (imageData) {
					this.toolContext.cachedRegionImageData = { key, imageData };
				}
				return imageData;
			},
			getDocumentContentBounds: () =>
				this.renderer.computeDocumentContentBounds(
					snapshot(this.rendererStore.document) as Document,
				),
			getMaxRasterDimension: () => this.renderer.getMaxTextureDimension(),
			getMaxZoomScale: () => this.toolSettings.maxZoomScale,
			setBucketFillLeaks: (state) => {
				this.tools.setBucketFillLeaks(state);
			},
			setBucketFillComputing: (computing) => {
				this.tools.setBucketFillComputing(computing);
			},
			panToWorldPoint: (point, zoom) => {
				const t = this.getActiveTarget();
				if (!t) return;
				const vp = t.getViewport();
				t.setViewport({
					...vp,
					x: point.x,
					y: point.y,
					...(zoom !== undefined ? { zoom } : {}),
				});
			},
			hintTransformOnlyChange: (fn) => {
				this.renderChangeSubscriber.withTransformOnlyChange(fn);
			},

			pickPixelColor: async (screenX, screenY) => {
				const target = this.getActiveTarget();
				if (!target) return null;

				const viewport = target.getViewport();
				const world = screenToWorld(
					screenX,
					screenY,
					viewport,
					target.width,
					target.height,
				);
				// The canvas dims everything outside an edited scope, and no frame
				// holds the scene without that dim, so the pixel is rendered again.
				if (
					this.rendererStore.editingScopeStack.length > 0 ||
					this.scene3dController.getEditingElementId() ||
					this.renderer.displaySettings.outlineView
				) {
					return pickWithScopeOpen(world, viewport.zoom);
				}

				const pixel = await this.renderer.readDocumentPixel(
					target.id,
					world.x,
					world.y,
				);
				return pixel && toRGBColor(pixel);
			},
			emitColorPick: (data) => {
				this.emit("eyedropperPick", data);
			},
		});
	}

	/** Render the document's color at a world point, one canvas pixel wide. */
	private async renderPixelColor(
		world: { x: number; y: number },
		zoom: number,
	): Promise<Color | null> {
		const imageData = await this.renderer.renderWorldRegionToImageData(
			{
				centerX: world.x,
				centerY: world.y,
				worldWidth: 1 / zoom,
				worldHeight: 1 / zoom,
			},
			zoom,
			snapshot(this.rendererStore.document) as Document,
			// The same picture the canvas holds: the artboard paper under the
			// elements, before the HDR exposure.
			{ paintArtboardBackgrounds: true, withoutHdrExposure: true },
		);
		if (!imageData) return null;
		const [r, g, b, a] = imageData.data;
		return toRGBColor({ r: r / 255, g: g / 255, b: b / 255, a: a / 255 });
	}

	private updateToolState(update: {
		currentTool?: ToolType;
		color?: StrokeColor | null;
		fillColor?: FillColor | null;
	}): void {
		if (update.currentTool !== undefined)
			this.tools.setCurrentTool(update.currentTool);
		if (update.color !== undefined) this.tools.setStrokeColor(update.color);
		if (update.fillColor !== undefined)
			this.tools.setFillColor(update.fillColor);
	}

	private setupBrushSettingsSubscription(): void {
		let previousState = snapshot(this.toolSettings);

		this.valtioUnsubscribes.push(
			subscribe(this.toolSettings, () => {
				const currentSnapshot = snapshot(this.toolSettings);

				if (currentSnapshot.currentTool !== previousState.currentTool) {
					this.createTool(
						currentSnapshot.currentTool,
						previousState.currentTool,
					);
					this.tool?.onSelectionHandedOver?.();
					this.openPendingScene3DEditor();
					previousState = currentSnapshot;
					return;
				}

				if (this.tool) {
					if (this.tool instanceof PenTool) {
						this.tool.setOptions({
							strokeWidth:
								readStoredBrushSize(this.tools.storedBrushSettings) ?? 10,
							stabilization: currentSnapshot.stabilization,
							smoothingMethod: currentSnapshot.smoothingMethod,
							perspectiveSnap: currentSnapshot.perspectiveSnap,
							opacity: currentSnapshot.opacity,
						});
					} else if (this.tool instanceof EraserTool) {
						this.tool.setOptions({
							width: currentSnapshot.eraserSize,
							mode: currentSnapshot.eraserMode,
							pierceAllLayers: currentSnapshot.eraserPierceAllLayers,
						});
					} else if (this.tool instanceof ShapeTool) {
						this.tool.setOptions({
							shapeOption: currentSnapshot.shapeOption,
						});
					} else if (this.tool instanceof StrokeWidthEditTool) {
						this.tool.setOptions({
							target: currentSnapshot.strokeWidthEditTarget,
						});
					} else if (this.tool instanceof SkewTool) {
						this.tool.setOptions({ pivot: currentSnapshot.skewPivot });
					} else if (this.tool instanceof TextTool) {
						this.tool.setCharTouchMode(currentSnapshot.textCharTouchMode);
					}
				}

				previousState = currentSnapshot;
			}),
		);
	}

	/** Open the scene editor a double-click asked for (see scene3dOpenEditor). */
	private openPendingScene3DEditor(): void {
		const elementId = this.pendingScene3DEditorElementId;
		this.pendingScene3DEditorElementId = null;
		const element = elementId
			? this.rendererStore.document.objects[elementId]
			: undefined;
		if (element && isScene3D(element) && this.tool instanceof Scene3DTool) {
			this.tool.enterEditorForElement(element);
		}
	}

	/** Pastes the system clipboard beside the selection, then hands the pasted
	 *  elements over to the active tool. */
	private async pasteFromSystemClipboard(
		placement: "front" | "back",
	): Promise<void> {
		await this.commands.pasteFromSystemClipboard({ placement });
		this.tool?.onSelectionHandedOver?.();
	}

	private createTool(
		toolType: ToolType,
		previousToolType = this.currentToolType,
	): void {
		// The tool a dispatched stroke was started on is replaced below. A host
		// may never send the stroke's release, which would keep drawing set.
		this.documentPointer.cancel();

		// Collected before onCancel below wipes the path-edit vertex selection
		const vertexSelectedElementIds =
			toolType === "select" && this.tool instanceof PathEditTool
				? this.tool.getVertexSelectedElementIds()
				: [];

		if (previousToolType !== toolType) {
			if (
				previousToolType === "mesh-deform" &&
				this.tool instanceof MeshDeformTool
			) {
				this.tool.applyDeformation({ complete: false });
			} else if (previousToolType === "skew" && this.tool instanceof SkewTool) {
				this.tool.applyDeformation({ complete: false });
			} else if (
				previousToolType === "free-transform" &&
				this.tool instanceof FreeTransformTool
			) {
				// Mirror skew/mesh: settle without complete(), so switching tools
				// does not bounce the user back to select via onCancel→complete.
				this.tool.applyDeformation({ complete: false });
			} else {
				this.tool?.onCancel?.();
			}
			this.tool?.dispose?.();
			this.activeTextPreviewId = null;
			this.clearAllOverrides();

			this.rendererStore.toolSession = null;
			const prevOverlays = this.rendererStore.uiOverlayState.overlays;
			this.rendererStore.uiOverlayState.overlays = {};
			// Selection and guide overlays survive tool switches; carry them
			// across the wholesale clear. The per-tool branches below still
			// clear selection overlays when needed.
			for (const key of [
				OVERLAY_KEYS.sysSelection,
				OVERLAY_KEYS.sysArtboardSelection,
				OVERLAY_KEYS.sysGuides,
				OVERLAY_KEYS.sysPerspectiveGuides,
			]) {
				const entry = prevOverlays?.[key];
				if (entry) this.rendererStore.uiOverlayState.overlays[key] = entry;
			}
			// The wholesale overlays clear also removed the pattern-edit tile;
			// rebuild it — pattern-edit sessions survive tool switches.
			this.patternEdit?.refreshSessionVisuals();
		}

		// The artboard selection belongs to the artboard tool
		if (previousToolType === "artboard" && toolType !== "artboard") {
			this.selection.selectArtboard(null);
		}

		// Touch-type mode is a text-tool session state; leaving the tool ends it
		if (previousToolType === "text" && toolType !== "text") {
			this.toolSettings.textCharTouchMode = false;
			setFontMissingOverlay(this.rendererStore.uiOverlayState, null);
			this.lastFontMissingKey = null;
		}

		const CustomTool = this.customElements.getTool(toolType);
		if (CustomTool) {
			// A tool made anew without a tool change has not been disposed above.
			if (previousToolType === toolType) this.tool?.dispose?.();
			this.tool = new CustomTool(this.toolContext);
		} else if (toolType === "pen") {
			this.tool = new PenTool(this.toolContext, {
				strokeWidth: readStoredBrushSize(this.tools.storedBrushSettings) ?? 10,
				stabilization: this.toolSettings.stabilization,
				smoothingMethod: this.toolSettings.smoothingMethod,
				perspectiveSnap: this.toolSettings.perspectiveSnap,
				opacity: this.toolSettings.opacity,
			});
		} else if (toolType === "eraser") {
			this.tool = new EraserTool(this.toolContext, {
				width: this.toolSettings.eraserSize,
				mode: this.toolSettings.eraserMode,
				pierceAllLayers: this.toolSettings.eraserPierceAllLayers,
			});
		} else if (toolType === "select") {
			// Objects whose vertices were being edited stay selected
			if (vertexSelectedElementIds.length > 0) {
				this.selection.selectMultiple(vertexSelectedElementIds);
			}

			this.tool = new SelectTool(this.toolContext);

			if (this.rendererStore.selectedElementIds.length > 0) {
				this.tool.refreshUI?.();
			}
		} else if (toolType === "path-edit") {
			this.tool = new PathEditTool(this.toolContext);
		} else if (toolType === "artboard") {
			this.tool = new ArtboardTool(this.toolContext);
		} else if (toolType === "path") {
			this.tool = new PathTool(this.toolContext);

			// Display the selected path's vertices for in-place node editing.
			if (this.rendererStore.selectedElementIds.length > 0) {
				this.tool.refreshUI?.();
			}
		} else if (toolType === "shape") {
			this.tool = new ShapeTool(this.toolContext, {
				shapeOption: this.toolSettings.shapeOption,
			});
		} else if (toolType === "text") {
			const textTool = new TextTool(this.toolContext);
			this.tool = textTool;
			this.textToolController?.registerTextTool(textTool);
			this.lastTextOverflowBadgeKey = null;
			void this.refreshTextOverflowBadges();
			this.lastFontMissingKey = null;
			// Actual refresh happens after currentToolType is set below — the
			// refresh guards on currentToolType === "text", which isn't true yet.
		} else if (toolType === "gradient") {
			// selectionUIは選択引き継ぎ時に再構築する
			this.tool = new GradientTool(this.toolContext);

			// グラデーションを持つ選択オブジェクトを引き継ぐ
			// 選択中のオブジェクトにグラデーション塗りがない場合は選択解除
			if (this.rendererStore.selectedElementIds.length > 0) {
				const firstId = this.rendererStore.selectedElementIds[0];
				const element = this.rendererStore.document.objects[firstId];
				if (!getGradientTargetFill(element?.filters, null)) {
					this.selection.clear();
				} else {
					const primaryTarget = this.getPrimaryTarget();
					if (primaryTarget) {
						this.tool.refreshUI?.();
					}
				}
			}
		} else if (toolType === "mesh-deform") {
			const currentLayerId = this.rendererStore.currentLayerId;
			if (!currentLayerId) {
				this.tools.setCurrentTool("select");
				return;
			}

			this.tool = new MeshDeformTool(this.toolContext);
		} else if (toolType === "skew") {
			const currentLayerId = this.rendererStore.currentLayerId;
			if (!currentLayerId) {
				this.tools.setCurrentTool("select");
				return;
			}
			// Skew activates without a selection: the tool itself lets the user
			// click an object (Shift to multi-select) and skew it in one gesture.
			this.tool = new SkewTool(this.toolContext, {
				pivot: this.toolSettings.skewPivot,
			});
		} else if (toolType === "free-transform") {
			const currentLayerId = this.rendererStore.currentLayerId;
			if (!currentLayerId) {
				this.tools.setCurrentTool("select");
				return;
			}
			// Free-transform draws its own 4-corner warp gizmo (freeTransformHandles
			// overlay), so clear the carried-over sysSelection box. It activates
			// without a selection; clicking an object selects it.
			setSelectionOverlay(this.rendererStore.uiOverlayState, null);

			this.tool = new FreeTransformTool(this.toolContext);
		} else if (toolType === "reflect") {
			if (!this.rendererStore.currentLayerId) {
				this.tools.setCurrentTool("select");
				return;
			}
			// Reflect activates without a selection; clicking an object selects it.
			this.tool = new ReflectTool(this.toolContext);
		} else if (toolType === "bucket-fill") {
			this.tool = new BucketFillTool(this.toolContext, {
				gapClosing: this.toolSettings.bucketFillGapClosing,
				tolerance: this.toolSettings.bucketFillTolerance,
			});
		} else if (toolType === "stroke-width-edit") {
			this.tool = new StrokeWidthEditTool(this.toolContext, {
				target: this.toolSettings.strokeWidthEditTarget,
			});

			// Carry over selected path from SelectTool
			if (this.rendererStore.selectedElementIds.length > 0) {
				const firstId = this.rendererStore.selectedElementIds[0];
				const obj = this.rendererStore.document.objects[firstId];
				if (obj?.type === "path") {
					const primaryTarget = this.getPrimaryTarget();
					if (primaryTarget && this.tool instanceof StrokeWidthEditTool) {
						this.tool.initWithSelectedPath(
							obj,
							primaryTarget.getViewport(),
							primaryTarget.width,
							primaryTarget.height,
						);
					}
				} else {
					this.tools.setCurrentTool("select");
					return;
				}
			} else {
				this.tools.setCurrentTool("select");
				return;
			}
		} else if (toolType === "scene3d") {
			// The tool works without the runtime until it resolves (renderer
			// skips scene3d elements; raycast returns null meanwhile).
			this.requestScene3DService();
			this.tool = new Scene3DTool(this.toolContext);
		} else if (toolType === "eyedropper") {
			this.tool = new EyedropperTool(this.toolContext, {
				onPickForSelection: (target, selectedIds) => {
					this.applyEyedropperToSelection(target, selectedIds);
				},
				onPick: ({ strokeAppearance, fillAppearance, pickedColor }) => {
					if (strokeAppearance) {
						this.tools.setStrokeAppearance(cloneAppearance(strokeAppearance));
					} else if (pickedColor) {
						this.tools.setStrokeColor(pickedColor);
					}

					if (fillAppearance) {
						this.tools.setFillAppearance(cloneAppearance(fillAppearance));
					} else if (pickedColor) {
						this.tools.setFillColor(pickedColor);
					}

					const strokeColor =
						strokeAppearance?.paramData.params.strokeColor ??
						pickedColor ??
						null;
					const fillColor =
						fillAppearance?.paramData.params.fill ?? pickedColor ?? null;
					this.emit("eyedropperPick", { strokeColor, fillColor });
					this.ui?.refreshToolCursor();
				},
			});
		} else {
			// Default to pen
			this.tool = new PenTool(this.toolContext, {
				strokeWidth: readStoredBrushSize(this.tools.storedBrushSettings) ?? 10,
				stabilization: this.toolSettings.stabilization,
				smoothingMethod: this.toolSettings.smoothingMethod,
				perspectiveSnap: this.toolSettings.perspectiveSnap,
				opacity: this.toolSettings.opacity,
			});
		}

		// Refresh selection UI for the new tool (handles only for select tool).
		// Skew keeps the outline (handles suppressed via includeHandles=false) so
		// the sheared object stays visible and pickable.
		if (TOOLS_WITH_OWN_SELECTION_UI.has(toolType)) {
			setSelectionOverlay(this.rendererStore.uiOverlayState, null);
		} else {
			this.refreshSelectionUI(toolType === "select");
		}

		this.currentToolType = toolType;
		// Font-missing outlines are shown for the whole text-tool session; run now
		// that currentToolType === "text" (the refresh guards on it).
		if (toolType === "text") this.refreshFontMissingOutlines();
		console.log(`🔧 Tool created: ${toolType}`);
	}

	// ===== Private Helpers =====

	private applyEyedropperToSelection(
		target: AnyArtObject,
		selectedIds: string[],
	): void {
		const source = extractAppearanceFromArtObject(target);
		const copyTargets = this.toolSettings.eyedropperCopyTargets;

		this.yjsProvider.transact(() => {
			for (const id of selectedIds) {
				const element = this.rendererStore.document.objects[id];
				if (!element) continue;

				const updates: Partial<AnyArtObject> = {};

				// Copy filters (stroke, fill, effects) except "content",
				// preserving existing uids where processor types match
				if (copyTargets.stroke || copyTargets.fill || copyTargets.filters) {
					const existingEntries = element.filters ?? [];
					const presetRefs = existingEntries.filter(isAppearancePresetRef);
					const existingFilters = localAppearances(existingEntries);
					const contentFilters = existingFilters.filter(
						(f) => f.processor === "content",
					);

					const isEffectFilter = (f: Filter) =>
						f.processor !== "stroke" &&
						f.processor !== "fill" &&
						f.processor !== "content";

					// Build new non-content filters from source, reusing existing uids
					const existingByProcessor = Object.groupBy(
						existingFilters,
						(f) => f.processor,
					);
					const usedIndexByProcessor = new Map<string, number>();
					const copiedFilters = source.allFilters
						.filter((f) => {
							if (f.processor === "stroke" && !copyTargets.stroke) return false;
							if (f.processor === "fill" && !copyTargets.fill) return false;
							if (isEffectFilter(f) && !copyTargets.filters) return false;
							return true;
						})
						.map((f) => {
							const idx = usedIndexByProcessor.get(f.processor) ?? 0;
							usedIndexByProcessor.set(f.processor, idx + 1);
							const existing = existingByProcessor[f.processor]?.at(idx);
							return { ...f, uid: existing?.uid ?? generateUid("app") };
						});

					// Keep non-content filters from element that weren't in copy targets
					const keptFilters = existingFilters.filter((f) => {
						if (f.processor === "content") return false;
						if (f.processor === "stroke" && copyTargets.stroke) return false;
						if (f.processor === "fill" && copyTargets.fill) return false;
						if (isEffectFilter(f) && copyTargets.filters) return false;
						return !copiedFilters.some((c) => c.processor === f.processor);
					});

					updates.filters = [
						...contentFilters,
						...presetRefs,
						...keptFilters,
						...copiedFilters,
					];
				}

				if (copyTargets.appearance) {
					updates.opacity = source.opacity;
					updates.blendMode = source.blendMode;
				}

				if (
					copyTargets.fontStyle &&
					element.type === "text" &&
					source.textStyle
				) {
					const textUpdates = updates as Partial<TextElement>;
					textUpdates.defaultStyle = { ...source.textStyle };

					const textEl = element;
					if (textEl.content?.paragraphs) {
						textUpdates.content = {
							...textEl.content,
							paragraphs: textEl.content.paragraphs.map((p) => ({
								...p,
								runs: p.runs.map((r) => ({
									...r,
									style: { ...source.textStyle! },
								})),
							})),
						};
					}
				}

				this.yjsProvider.updateElement("", id, updates);
			}
		});
	}

	/**
	 * Return the active StrokeAppearance: the first selected element's stroke
	 * when a selection exists (null when it has none, e.g. a BlendObject —
	 * falling back to the tool color here would make the picker show a color the
	 * element does not have), otherwise the ToolSettings stroke for drawing.
	 */
	public getActiveStrokeAppearance(): StrokeAppearance | null {
		if (this.rendererStore.selectedElementIds.length > 0) {
			return this.getSelectedElementAppearance("strokeAppearance");
		}
		return this.toolSettings.strokeAppearance ?? null;
	}

	/**
	 * Return the active FillAppearance: the first selected element's fill when a
	 * selection exists (null when it has none, e.g. a BlendObject), otherwise the
	 * ToolSettings fill for drawing.
	 */
	public getActiveFillAppearance(): FillAppearance | null {
		if (this.rendererStore.selectedElementIds.length > 0) {
			return this.getSelectedElementAppearance("fillAppearance");
		}
		return this.toolSettings.fillAppearance;
	}

	/** Whether the common Appearance.applyToBackdrop toggle is meaningful for
	 *  this filter — derived from the registered filter handler (UI shows the
	 *  toggle only when this returns true). */
	public canApplyFilterToBackdrop(filter: Filter): boolean {
		return this.renderer.filterRenderer?.canApplyToBackdrop(filter) ?? false;
	}

	/** Whether a filter processor can be used as a sub-filter under a fill or
	 *  stroke — derived from the registered filter handler. */
	public isUsableAsSubFilter(processor: string): boolean {
		return isUsableAsSubFilter(
			{ getHandler: (p) => this.renderer.filterRenderer?.getHandler(p) },
			processor,
		);
	}

	private syncToolAppearanceFromSelection(): void {
		const strokeApp = this.getSelectedElementAppearance("strokeAppearance");
		if (strokeApp) {
			this.tools.setStrokeAppearance(cloneAppearance(strokeApp));
		}
	}

	private getSelectedElementAppearance<K extends keyof ExtractedAppearance>(
		key: K,
	): ExtractedAppearance[K] | null {
		if (this.rendererStore.selectedElementIds.length === 0) return null;
		const firstId = this.rendererStore.selectedElementIds[0];
		const element = this.rendererStore.document.objects[firstId];
		if (!element) return null;
		return extractAppearanceFromArtObject(element)[key] ?? null;
	}

	private getToolColorOrDefault(): Color {
		const sc = this.getActiveStrokeAppearance()?.paramData.params.strokeColor;
		return sc?.type === "solid" ? sc.color : createDefaultColor();
	}

	private syncPathToolFromDocument(): void {
		if (!(this.tool instanceof PathTool)) return;

		const activePathId = this.tool.getActivePathId();
		if (!activePathId) return;

		const element = this.rendererStore.document.objects[activePathId];
		if (element?.type === "path") {
			this.tool.syncFromDocument(element);
		} else {
			this.tool.syncFromDocument(null);
		}
	}

	private getCurrentLayer(): Layer | null {
		const currentLayerId = this.rendererStore.currentLayerId;
		if (!currentLayerId) return null;
		return (
			findLayer(this.rendererStore.document.layerNodes, currentLayerId) ?? null
		);
	}

	/**
	 * Style source of a text element: the flow-chain head that owns content
	 * and styles, or the element itself outside a chain. UI style panels must
	 * read and write through this so flow targets never expose or receive
	 * dead member-local styles.
	 */
	public getTextStyleSource(element: TextElement): TextElement {
		return this.renderer?.getTextRenderer()?.getFlowHead(element) ?? element;
	}

	/**
	 * Places an image file the host received outside the canvas `drop` event,
	 * such as a native drop. `clientX` / `clientY` are viewport coordinates in
	 * CSS pixels; a point outside every canvas places nothing. `sourcePath`
	 * keeps a raster image linked to the file it was read from.
	 */
	public async dropImageFile(
		file: File,
		clientX: number,
		clientY: number,
		sourcePath?: string,
	): Promise<void> {
		for (const { target } of this.canvasTargets.values()) {
			const rect = target.canvas.getBoundingClientRect();
			if (
				clientX < rect.left ||
				clientX > rect.right ||
				clientY < rect.top ||
				clientY > rect.bottom
			) {
				continue;
			}

			const world = clientToWorld(clientX, clientY, rect, target.getViewport());
			await this.handleFileDrop([
				{ file, worldX: world.x, worldY: world.y, sourcePath },
			]);
			return;
		}
	}

	/**
	 * Handle file drop
	 */
	private async handleFileDrop(
		files: Array<{
			file: File;
			worldX: number;
			worldY: number;
			sourcePath?: string;
		}>,
	): Promise<void> {
		for (const { file, worldX, worldY, sourcePath } of files) {
			try {
				// SVG files import as vector (paths, text, gradients, patterns);
				// fall back to rasterizing the file if nothing could be parsed.
				if (
					file.type === "image/svg+xml" ||
					file.name.toLowerCase().endsWith(".svg")
				) {
					const svgString = await file.text();
					if (svgString) {
						await this.commands.pasteSvgString(
							svgString,
							{ x: worldX, y: worldY },
							file,
						);
					}
					continue;
				}

				await this.commands.pasteImageFile(
					file,
					{ x: worldX, y: worldY },
					sourcePath,
				);
			} catch (error) {
				console.error(`Failed to process image: ${file.name}`, error);
			}
		}
	}

	// --- Timelapse ---

	public createTimelapsePlayer(
		callbacks: {
			onFrame: (frame: TimelapseFrame) => void;
			onStateChange: (state: PlaybackState) => void;
		},
		filterArtboard: Artboard | null,
	): TimelapsePlayer | null {
		const data = this.timelapseRecorder.getTimelapseData();
		if (!data) return null;
		return new TimelapsePlayer(
			data,
			{
				...callbacks,
				// The recording ends at the authoring document, so the intro frame
				// needs no replay pass to reach the finished artwork.
				getCompletedDocument: () => this.evaluatorStack.getAuthoringDocument(),
				onIndexBuilt: (index) =>
					this.timelapseRecorder.adoptRebuiltIndex(index),
			},
			filterArtboard ?? undefined,
			this.migrator,
		);
	}

	/** Render an artboard to ImageData for export or thumbnail. */
	public async renderArtboardToImageData(
		artboard: Artboard,
		document: Document,
	): Promise<ImageData | null> {
		return this.renderer.renderArtboardToImageData(artboard, document);
	}

	/**
	 * Exports an artboard through the given output format.
	 *
	 * @param options.rasterizationDpi Resolution the filters are rasterized at,
	 *  in place of the document's. Filters are rasterized at this resolution
	 *  whatever the output size, so a preview far smaller than the artboard
	 *  passes its own pixel density to keep the intermediate textures small.
	 * @param options.includeBleed Export the artboard grown by its bleed margin.
	 */
	public exportArtboard(
		exporter: IExporter,
		artboardId: string,
		options?: { rasterizationDpi?: number; includeBleed?: boolean },
	): Promise<ExportResult | null> {
		const context = this.createExportContext();
		if (options?.rasterizationDpi == null && !options?.includeBleed) {
			return exporter.export(context, artboardId);
		}
		const { document } = context;
		return exporter.export(
			{
				...context,
				document: {
					...document,
					rasterizationDpi:
						options?.rasterizationDpi ?? document.rasterizationDpi,
					artboards: options?.includeBleed
						? document.artboards.map((artboard) =>
								artboard.id === artboardId
									? expandArtboardToBleed(artboard, document.bleed)
									: artboard,
							)
						: document.artboards,
				},
			},
			artboardId,
		);
	}

	/** Renders specific elements to a PNG blob, sized to their filter-expanded bounds. */
	public renderElementsToPNG(
		elementIds: string[],
		document: Document,
		options?: { scale?: number; backgroundColor?: RawRGBA },
	): Promise<ExportResult | null> {
		return renderElementsToPNG(this.renderer, elementIds, document, options);
	}

	public async renderBrushStrokePreviewToImageData(
		options: BrushStrokePreviewOptions,
	): Promise<ImageData | null> {
		const scene = createBrushStrokePreviewScene(options);
		try {
			return await this.renderer.renderElementsToImageData(
				[scene.pathId],
				scene.document,
				scene.bounds,
				scene.scale,
				scene.backgroundColor,
			);
		} finally {
			// The preview document's constant element id stays "live" for its own
			// scope's liveness pruning, so per-brush-settings composite keys
			// (stroke/stamp) would accumulate forever without an explicit drop.
			// The readback has completed, so the GPU no longer needs the scope.
			this.renderer.dropDocumentCaches(scene.document.id);
		}
	}

	/**
	 * Create the dedicated render surface timelapse playback draws through.
	 * Dispose it when the preview canvas goes away.
	 */
	public createTimelapsePreviewSurface(
		canvas: HTMLCanvasElement,
	): Promise<TimelapsePreviewSurface> {
		return TimelapsePreviewSurface.create(this.renderer, canvas);
	}

	/** Create a TimelapseExporter for encoding timelapse MP4. */
	public createTimelapseExporter(
		surface: TimelapsePreviewSurface,
		player: TimelapsePlayer,
	): TimelapseExporter {
		return new TimelapseExporter(surface, player);
	}

	private createExportContext(
		document: Document = this.evaluatorStack.getAuthoringDocument(),
	): ExportContext {
		return {
			document,
			renderer: this.renderer,
			getBuiltinProfileBytes: this.getBuiltinProfileBytes,
		};
	}

	// ===== Document Persistence =====

	private getYjsState(): Uint8Array {
		return Y.encodeStateAsUpdate(this.yjsProvider.ydoc);
	}

	private loadYjsState(
		yjsState: Uint8Array,
		viewport?: { x: number; y: number; zoom: number; rotation: number },
	): void {
		this.stopRendering();

		// Clear all UI state
		this.selection.clear();
		this.clearAllOverrides();
		this.rendererStore.editingScopeStack = [];
		this.scene3dController.endEdit();
		this.rendererStore.selectedArtboardId = null;
		this.rendererStore.uiOverlayState.overlays = {};
		this.rendererStore.toolSession = null;

		// The outgoing document's cache scope (GPU buffers included) would
		// otherwise linger until scope-LRU eviction.
		const outgoingDocumentId = this.rendererStore.document.id;

		// Replace Yjs state
		this.yjsProvider.resetWithFreshDoc();
		Y.applyUpdate(this.yjsProvider.ydoc, yjsState);

		if (outgoingDocumentId !== this.rendererStore.document.id) {
			this.renderer.dropDocumentCaches(outgoingDocumentId);
		}
		// The outgoing document's idle textures are of no use to the incoming one.
		this.renderer.trimIdle(0);

		// The incoming objects predate every future update, so the timelapse
		// ledger needs their bounds to detect anything leaving an artboard.
		this.timelapseRecorder.seedBounds(
			Object.keys(this.rendererStore.document.objects),
		);

		// Restore viewport (not stored in Yjs)
		if (viewport) {
			const primaryTarget = this.getPrimaryTarget();
			if (primaryTarget) {
				primaryTarget.setViewport({ ...viewport });
			}
		}

		// Clear undo history (previous document's history is irrelevant)
		this.yjsProvider.clearUndoHistory();

		const bottomLayer = collectLayersInDrawOrder(
			this.rendererStore.document,
		).at(0);
		if (bottomLayer) this.rendererStore.currentLayerId = bottomLayer.id;

		// Recreate current tool (reset internal state)
		this.createTool(this.toolSettings.currentTool);

		this.startRendering();
		this.setupBrushSettingsSubscription();
	}

	public destroy(): void {
		console.log("🧹 Cleaning up Paplico...");

		this.tool?.dispose?.();
		this.stopRendering();
		this.spatialIndex.stop();

		for (const [id] of this.canvasTargets) {
			this.removeCanvasTarget(id);
		}
		for (const [id] of this.renderOutputTargets) {
			this.removeRenderOutputTarget(id);
		}

		for (const entry of this.externalSourceProviders.values()) {
			safeInvokeUnsubscribe(entry.unsubscribe);
		}
		this.externalSourceProviders.clear();
		this.pendingInvalidatedProviderIds.clear();
		this.customElements.destroy();
		this.pendingInvalidatedCustomTypes.clear();

		this.renderer.destroy();
		this.destroyCollaboration();
		this.yjsProvider.destroy();
		this.tool = null;

		console.log("✅ Paplico cleaned up");
	}
}

/**
 * The visible, unlocked layers elements are picked from, topmost first.
 * A non-null `onlyLayerId` keeps just that layer.
 */
export function filterPickableLayersTopmostFirst(
	layerList: LayerListView,
	onlyLayerId: string | null,
): Layer[] {
	return collectEditableLayers(layerList)
		.filter((layer) => onlyLayerId == null || layer.id === onlyLayerId)
		.toReversed();
}
/**
 * Resolve the ICC profile bytes for a proof profile reference (builtin or
 * embedded). Returns null when the ref is absent or the referenced embedded
 * file cannot be found. The color space is not constrained here: any
 * jscolorengine-loadable profile (CMYK / RGB / gray) is a valid proof target,
 * and the profile picker already excludes unsupported color spaces.
 */
export async function resolveProofProfileBytes(
	proofProfile: ProofProfileRef | undefined,
	resources: Readonly<Record<string, DocumentResource>>,
	loadBuiltinProfile: (id: BuiltinIccProfileId) => Promise<Uint8Array>,
): Promise<Uint8Array | null> {
	if (proofProfile?.kind === "builtin") {
		return loadBuiltinProfile(proofProfile.id);
	}
	if (proofProfile?.kind === "embedded") {
		const resource = resources[proofProfile.resourceUid];
		return resource && isBinaryResource(resource) ? resource.bin : null;
	}
	return null;
}

class CanvasTargetEntry {
	public constructor(
		public target: CanvasTarget,
		public ui: PaplicoUI,
		public scheduler: RenderScheduler,
		private valtioUnsubscribes: Array<() => void>,
		private resizeObserver: ResizeObserver,
		private stopWatchingPixelRatio: () => void,
	) {}

	public markDirty(reason: DirtyReason, changes?: ChangedElements): void {
		this.scheduler.markDirty(reason, changes);
	}

	public destroy() {
		this.scheduler.destroy();
		this.resizeObserver.disconnect();
		this.stopWatchingPixelRatio();
		for (const unsub of this.valtioUnsubscribes) unsub();
		this.ui.destroy();
	}
}

class RenderOutputTargetEntry {
	public constructor(
		public output: RenderOutputTarget,
		public target: CanvasTarget<RenderCanvas>,
		public scheduler: RenderScheduler,
		private stopListening: Array<() => void>,
	) {}

	public markDirty(reason: DirtyReason, changes?: ChangedElements): void {
		if (EDITOR_VIEW_ONLY_REASONS.has(reason)) return;
		this.scheduler.markDirty(reason, changes);
	}

	public destroy() {
		this.scheduler.destroy();
		for (const stop of this.stopListening) stop();
		this.output.offAll();
	}
}

const INACTIVE_TARGET_UI_OVERLAY_STATE: UIOverlayState = Object.freeze({});

/**
 * Call `onChange` whenever `devicePixelRatio` changes. Returns a function that
 * stops watching.
 */
function watchDevicePixelRatio(onChange: () => void): () => void {
	let query: MediaQueryList;
	const handleChange = () => {
		onChange();
		listen();
	};
	// A resolution query matches one ratio only, so each change re-registers
	// against the new value
	const listen = () => {
		query = matchMedia(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
		query.addEventListener("change", handleChange, { once: true });
	};
	listen();
	return () => query.removeEventListener("change", handleChange);
}

/**
 * Reads a document file brought up to this build's schema, with the
 * `appData` it was exported with. A file anyone could have written may hold
 * anything there, so only an object comes back.
 */
async function readDocumentFile(
	source: Blob,
	fonts: FontManager,
	migrator: DocumentMigrator | undefined,
): Promise<{ doc: Document; appData: Record<string, unknown> | null }> {
	const { openPapfContainer } = await import("./io/papf/pdfContainer");
	const file = await openPapfContainer(source, { migrator });
	const { appData } = file.meta;

	return {
		doc: await file.toDocument(
			migrator && ((stored) => migrator.prepareContext(stored, fonts)),
		),
		appData:
			typeof appData === "object" && appData !== null && !Array.isArray(appData)
				? appData
				: null,
	};
}

/**
 * Clones metadata slices of `doc` before assigning into Valtio's
 * `rendererStore.document`. Valtio mutates nested plain objects and arrays in
 * place when wrapping them in proxies, so sharing references with
 * `DocumentEvaluatorStack` would leak Valtio proxies into `authoringDoc`.
 * `objects` stays wrapped in `ref(...)` and `BinaryDocumentResource.bin` are
 * `Uint8Array`s, so neither element payloads nor binary blobs are copied.
 */
function cloneDocumentForRendererStore(doc: Document): Document {
	const { objects, resources, ...rest } = doc;
	const clonedRest = structuredClone(rest);
	return {
		...clonedRest,
		layerNodes: createNullProtoRecord(clonedRest.layerNodes),
		...(clonedRest.defs
			? { defs: createNullProtoRecord(clonedRest.defs) }
			: {}),
		...(clonedRest.scenes3d
			? { scenes3d: createNullProtoRecord(clonedRest.scenes3d) }
			: {}),
		objects: ref(createNullProtoRecord(objects)),
		resources: createNullProtoRecord<DocumentResource>(
			Object.entries(resources).map(([uid, resource]) => {
				if (isBinaryResource(resource)) return [uid, { ...resource }];
				const clonedData = safeCloneExternalData(resource.data);
				return [
					uid,
					{
						...resource,
						data:
							clonedData !== null && typeof clonedData === "object"
								? ref(clonedData)
								: clonedData,
					},
				];
			}),
		),
	};
}

function reportFilterFailure(error: unknown): void {
	console.error("Failed to add a filter", error);
}

function safeCloneExternalData<T>(data: T): T | null {
	try {
		return structuredClone(data);
	} catch {
		return null;
	}
}

function safeInvokeUnsubscribe(unsubscribe: (() => void) | null): void {
	if (!unsubscribe) return;
	try {
		unsubscribe();
	} catch {
		// Host unsubscribe failure must not block GPU eviction or engine teardown.
	}
}

/**
 * Extracts only the fields `TextTool` edits so committing text never writes
 * evaluated `filters` / `opacity` / `blendMode` back to `Y.Doc`.
 */
function pickTextEditUpdates(text: TextElement): Partial<TextElement> {
	return {
		x: text.x,
		y: text.y,
		content: text.content,
		defaultStyle: text.defaultStyle,
		layout: text.layout,
		axisBinding: text.axisBinding,
		flow: text.flow,
		transform: text.transform,
	};
}

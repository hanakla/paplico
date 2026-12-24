import type { StructuredView } from "webgpu-utils";
import type {
	AnyArtObject,
	Document,
	RawRGBA,
	TextElement,
	Viewport,
} from "../../../schema";
import { boundsAlmostEqual } from "../../../utils/geometry/primitives/box";
import type { ChangedElements, FrameRequest } from "../../types";
import { PROGRESSIVE_BAKE_BYTES_PER_FRAME } from "../00_gpu/gpuCacheBudget";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	type CanvasTargetCaches,
	expandChangedDescendantClosure,
} from "../01_caches/CanvasTargetCaches";
import type {
	DocumentCaches,
	MeasuredTextBounds,
} from "../01_caches/DocumentCaches";
import type { ImageTextureStore } from "../01_caches/ImageTextureStore";
import { SoftProofPass } from "../02_primitives/SoftProofPass";
import { loadTextPaths } from "../03_elements/drawText";
import { encodeScene3DEditorView } from "../04_scene/encodeIsolationDim";
import type { SceneRenderOptions } from "../04_scene/ongoingSceneRender";
import { TRANSPARENT_CLEAR } from "../04_scene/ongoingSceneRender";
import {
	type KeptPictureSchedule,
	planKeptPictures,
	planWithoutPictures,
} from "../04_scene/planKeptPictures";
import {
	type DocumentPlanStructure,
	getRedrawnScopeId,
	planScene,
	resolveDocumentPlanStructure,
	resolveTransientPlan,
	type TransientPlan,
} from "../04_scene/planScene";
import {
	collectLiveGeometryIds,
	type OpenSceneRender,
	type SceneRenderer,
	type SceneRenderResult,
} from "../04_scene/SceneRenderer";
import {
	createOutlineDrawer,
	drawOutlineView,
	type OutlineDrawer,
} from "./drawOutlineView";
import {
	createStoreOutputPipelines,
	drawStoreToCanvas,
	type StoreOutputPipelines,
} from "./drawStoreToCanvas";
import {
	buildDrawnStore,
	computeStoreWorldBounds,
	type DrawnStore,
	planStoreRedraw,
	type StoreDrawPlan,
} from "./planStoreRedraw";
import { readStorePixel } from "./readStorePixel";

export interface CanvasTargetPresenterOptions {
	readonly canvasTargetId: string;
	readonly device: GPUDevice;
	readonly sharedLayouts: SharedBindLayouts;
	readonly canvasFormat: GPUTextureFormat;
	readonly sceneRenderer: SceneRenderer;
	readonly imageTextures: Pick<
		ImageTextureStore,
		"arrivalCount" | "hasLoadsInFlight"
	>;
	readonly mainViewportUniform: {
		readonly buffer: GPUBuffer;
		readonly view: StructuredView;
		readonly bindGroup: GPUBindGroup;
	};
	readonly callbacks?: {
		readonly onRequestRender?: () => void;
		readonly onRequestPartialRender?: () => void;
		/** Texts were laid out with other bounds than hit testing knows. */
		readonly onTextBoundsComputed?: (
			boundsById: ReadonlyMap<string, MeasuredTextBounds>,
		) => void;
	};
}

/** How the app wants the canvas shown. It may differ from frame to frame. */
export interface CanvasDisplaySettings {
	readonly outlineView: boolean;
	readonly pixelPreview: boolean;
	readonly softProofLut: {
		readonly data: Uint8Array;
		readonly size: number;
	} | null;
	/** Width of the band drawn around the view on each side, so that a pan shows
	 *  it, in CSS px. */
	readonly panMarginPx: number;
}

/** The texture that holds the drawn document, and what it shows. */
interface Store {
	readonly texture: GPUTexture;
	readonly state: DrawnStore;
	/** Whether the picture is neither dimmed nor drawn as outlines. */
	readonly showsPlainDocument: boolean;
	/** Color that the canvas shows beneath the texture. */
	readonly canvasColor: RawRGBA;
}

interface UncommittedDraw {
	readonly plan: StoreDrawPlan;
	readonly result: SceneRenderResult;
	readonly deferredPictures: KeptPictureSchedule["deferredPictures"];
	readonly texture: GPUTexture;
	readonly showsPlainDocument: boolean;
	readonly canvasColor: RawRGBA;
	/** Whether something that the picture lacks is on its way. */
	readonly isAwaitingLoads: boolean;
}

/** A redraw this long stalls a pan visibly. */
const STALL_MS = 100;
/** How long a part of the view can stay empty before such a redraw fills it: a
 *  multiple of the time that the redraw takes, within these bounds. The longest
 *  time counts the redraw as well. */
const HOLD_FACTOR = 3;
const MIN_HOLD_MS = 300;
const MAX_EMPTY_MS = 1000;

const NO_CHANGES: ChangedElements = { upserted: new Set(), deleted: new Set() };

/**
 * Shows a document on one canvas.
 *
 * The document is drawn into a store texture that reaches past the view. Each
 * frame redraws what changed in it, and copies it onto the canvas.
 */
export class CanvasTargetPresenter {
	public readonly canvasTargetId: string;
	/** Document pixels per CSS pixel. */
	public pixelRatio = 1;
	public canvasPixelsPerDocumentPixel = 1;

	private readonly device: GPUDevice;
	private readonly sceneRenderer: SceneRenderer;
	private readonly imageTextures: CanvasTargetPresenterOptions["imageTextures"];
	private readonly mainViewportUniform: CanvasTargetPresenterOptions["mainViewportUniform"];
	private readonly callbacks?: CanvasTargetPresenterOptions["callbacks"];
	private readonly outputPipelines: StoreOutputPipelines;
	private readonly softProof: SoftProofPass;
	private softProofLut: CanvasDisplaySettings["softProofLut"] = null;
	private outlineDrawer: OutlineDrawer | null = null;

	private deviceViewport: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };
	private documentWidth = 1;
	private documentHeight = 1;
	private store: Store | null = null;
	private uncommittedDraw: UncommittedDraw | null = null;
	private lastPreviewIds: ReadonlySet<string> = new Set();
	private needsRender = false;
	private readonly awaitedLoads = new Set<Promise<void>>();
	/** Whether a load finished that no whole redraw has shown yet. */
	private hasNewLoads = false;
	/** Arrivals of images that the last whole redraw showed. */
	private seenImageArrivals = 0;
	private prefetchedObjects: Document["objects"] | null = null;
	/** The next one is the last. */
	private textsToPrefetch: TextElement[] = [];
	/** Caches of the document that they are part of. */
	private prefetchCaches: DocumentCaches | null = null;
	private isPrefetchingText = false;
	/** When the last frame began, if it redrew the store during a gesture. */
	private gestureRedrawStart: number | null = null;
	private panRedrawHeldUntil = 0;
	/** About how long a redraw of the store takes. */
	private redrawMs = 0;
	private isDestroyed = false;

	public constructor(options: CanvasTargetPresenterOptions) {
		this.canvasTargetId = options.canvasTargetId;
		this.device = options.device;
		this.sceneRenderer = options.sceneRenderer;
		this.imageTextures = options.imageTextures;
		this.mainViewportUniform = options.mainViewportUniform;
		this.callbacks = options.callbacks;
		this.outputPipelines = createStoreOutputPipelines(
			options.device,
			options.sharedLayouts,
			options.canvasFormat,
		);
		this.softProof = new SoftProofPass(options.device, options.canvasFormat);
	}

	/**
	 * Synchronize the target's device-space viewport and write `@group(0)`
	 * `mainViewportUniform.buffer` so `UILayer` overlays rendered on the same
	 * encoder share the active viewport transform.
	 */
	public updateViewport(
		deviceViewport: Viewport,
		documentWidth: number,
		documentHeight: number,
	): void {
		this.deviceViewport = deviceViewport;
		this.documentWidth = Math.max(1, documentWidth);
		this.documentHeight = Math.max(1, documentHeight);

		this.mainViewportUniform.view.set({
			viewportX: deviceViewport.x,
			viewportY: deviceViewport.y,
			zoom: deviceViewport.zoom,
			canvasWidth: this.documentWidth,
			canvasHeight: this.documentHeight,
			rotSin: -Math.sin(deviceViewport.rotation),
			rotCos: Math.cos(deviceViewport.rotation),
		});
		this.device.queue.writeBuffer(
			this.mainViewportUniform.buffer,
			0,
			this.mainViewportUniform.view.arrayBuffer,
		);
	}

	/** Record one frame of the canvas into `canvasTexture`. */
	public render(
		encoder: GPUCommandEncoder,
		canvasTexture: GPUTexture,
		request: FrameRequest,
		settings: CanvasDisplaySettings,
		docCaches: DocumentCaches,
		targetCaches: CanvasTargetCaches,
	): void {
		if (this.uncommittedDraw) this.abort();
		const { document } = request;
		const now = performance.now();
		this.measureGestureRedraw(now, request.strategy);
		const { structure, transient } = this.syncDocument(
			request,
			docCaches,
			targetCaches,
		);
		const plannedTextBounds = new Map(docCaches.measuredTextBounds);

		const hasArtboards =
			structure.hasArtboards || request.clearColorOverride !== undefined;
		const canvasColor =
			request.clearColorOverride ?? structure.defaultClearColor;
		// The dots lie beneath the document, so the store stays clear there.
		const storeColor = hasArtboards ? canvasColor : TRANSPARENT_CLEAR;
		const isOutlineView =
			settings.outlineView && request.clearColorOverride === undefined;
		const isPixelPreview =
			settings.pixelPreview &&
			!isOutlineView &&
			request.clearColorOverride === undefined;
		const rasterScale = (document.rasterizationDpi ?? 72) / 72;
		const { editingScopeStack = [], isolatedElementId = null } = request;

		const store = this.store?.state ?? null;
		const plan = planStoreRedraw(store, structure, transient, docCaches, {
			frame: request,
			viewport: this.deviceViewport,
			canvasWidth: this.documentWidth,
			canvasHeight: this.documentHeight,
			marginPx: settings.panMarginPx * this.pixelRatio,
			maxTextureDimension: this.device.limits.maxTextureDimension2D,
			rasterScale,
			keptMixStrokes: targetCaches.mixStrokes.entries,
			hasNewLoads: this.hasNewLoads,
			hasNewImages: this.imageTextures.arrivalCount !== this.seenImageArrivals,
			density: isPixelPreview ? rasterScale : undefined,
			drawsPastNodeBounds: isOutlineView,
			holdsPanRedraw: now < this.panRedrawHeldUntil,
			drawSettingsKey: JSON.stringify([
				storeColor,
				request.paintArtboardBackgrounds,
				request.excludeDrafts,
				isOutlineView && this.pixelRatio,
				editingScopeStack.map(({ id }) => id),
				isolatedElementId,
				request.scene3dEditorCamera != null,
			]),
		});

		if (request.strategy === "viewportBlit") {
			if (plan.kind === "redraw") this.gestureRedrawStart = now;
			else if (plan.coversView) this.holdPanRedraw(now);
		}
		let shown = this.store;
		if (plan.kind === "viewport-blit") {
			if (shown) this.store = shown = { ...shown, state: plan.nextStore };
		} else {
			shown = this.drawStore(
				encoder,
				request,
				structure,
				transient,
				plan,
				storeColor,
				canvasColor,
				isOutlineView,
				docCaches,
				targetCaches,
			);
			const recordedMs = performance.now() - now;
			this.redrawMs = plan.scissor
				? Math.max(this.redrawMs, recordedMs)
				: recordedMs;
			this.needsRender ||= hasRemeasuredText(
				plannedTextBounds,
				docCaches.measuredTextBounds,
			);
		}
		if (shown) {
			this.updateSoftProofLut(settings.softProofLut);
			this.encodeOutput(
				encoder,
				canvasTexture,
				shown,
				{
					clearColor: canvasColor,
					showsDotGrid: !hasArtboards,
					hdrExposure: isOutlineView ? undefined : request.hdrExposure,
					softProof:
						request.softProof === true && !isOutlineView
							? this.softProof
							: null,
					pixelPreview: isPixelPreview,
				},
				targetCaches,
			);
		}
		const { transforms, scene3d } = targetCaches;
		const isEditorViewPending = encodeScene3DEditorView(
			{
				resources: this.sceneRenderer.resources,
				encoder,
				document,
				transforms,
				sceneTextures: scene3d,
			},
			canvasTexture,
			this.deviceViewport,
			this.documentWidth,
			this.documentHeight,
			isolatedElementId,
			request.scene3dEditorCamera,
		);

		const isPending =
			isEditorViewPending ||
			this.uncommittedDraw?.result.hasPendingAsyncResources === true;
		const isAwaitingLoads =
			isPending && this.renderAfterNextLoad(docCaches, targetCaches);
		if (this.uncommittedDraw) {
			this.uncommittedDraw = { ...this.uncommittedDraw, isAwaitingLoads };
		}
		this.reportTextBounds(docCaches, request);
		if (this.prefetchedObjects !== document.objects) {
			this.prefetchedObjects = document.objects;
			this.textsToPrefetch = [...structure.textIds]
				.flatMap((id) => {
					const element = document.objects[id];
					return element?.type === "text" ? [element] : [];
				})
				.reverse();
			this.prefetchCaches = docCaches;
			this.prefetchNextText();
		}
	}

	/** Call after the commands of `render` were submitted. */
	public afterSubmit(): void {
		const draw = this.uncommittedDraw;
		this.uncommittedDraw = null;
		if (draw) {
			this.sceneRenderer.resources.texturePool.release(this.store?.texture);
			this.store = {
				texture: draw.texture,
				state: buildDrawnStore(draw.plan, {
					isFinal: !draw.isAwaitingLoads,
					deferredPictures: draw.deferredPictures,
				}),
				showsPlainDocument: draw.showsPlainDocument,
				canvasColor: draw.canvasColor,
			};
			if (draw.plan.scissor === null) {
				this.hasNewLoads = false;
				this.seenImageArrivals = this.imageTextures.arrivalCount;
			}
			if (this.store.state.deferredPictures.length > 0) {
				this.callbacks?.onRequestPartialRender?.();
			}
		}
		this.sceneRenderer.afterSubmit();
		const { needsRender } = this;
		this.needsRender = false;
		if (needsRender) this.callbacks?.onRequestRender?.();
	}

	/** Call instead of `afterSubmit` when the frame could not be submitted. */
	public abort(): void {
		const draw = this.uncommittedDraw;
		this.uncommittedDraw = null;
		this.needsRender = false;
		if (draw) {
			this.sceneRenderer.resources.texturePool.release(draw.texture);
			this.keepStoreOfFailedFrame(draw.plan);
		}
		this.sceneRenderer.abortUncommittedStaged();
	}

	/** Whether the last frame lacked a text, a brush texture, or the picture of a
	 *  3D scene that is still on its way. */
	public get isLoadingResources(): boolean {
		return this.awaitedLoads.size > 0;
	}

	/** Make the next frame that draws the document draw all of it. */
	public invalidateStore(): void {
		this.sceneRenderer.resources.texturePool.release(this.store?.texture);
		this.store = null;
	}

	/**
	 * Read the premultiplied color of the document at a world point. Null where
	 * the last frame did not draw it, or drew it dimmed or as outlines.
	 */
	public async readDocumentPixel(
		worldX: number,
		worldY: number,
	): Promise<RawRGBA | null> {
		if (!this.store?.showsPlainDocument) return null;
		const { texture, state, canvasColor } = this.store;
		const pixel = await readStorePixel(
			this.device,
			texture,
			computeStoreWorldBounds(state.placement),
			worldX,
			worldY,
		);
		if (!pixel) return null;
		// A store without artboards is clear where the canvas shows its own color.
		const { r, g, b, a } = pixel;
		return {
			r: r + canvasColor.r * (1 - a),
			g: g + canvasColor.g * (1 - a),
			b: b + canvasColor.b * (1 - a),
			a: a + canvasColor.a * (1 - a),
		};
	}

	public destroy(): void {
		this.isDestroyed = true;
		this.abort();
		this.invalidateStore();
		this.outputPipelines.destroy();
		this.outlineDrawer?.renderer.destroy();
		this.softProof.destroy();
	}

	/** Bring the caches up to date with the document of the frame. */
	private syncDocument(
		request: FrameRequest,
		docCaches: DocumentCaches,
		targetCaches: CanvasTargetCaches,
	): { structure: DocumentPlanStructure; transient: TransientPlan } {
		const { document, changedElements, transientElements } = request;
		const previewIds = new Set(
			transientElements?.values().map(({ element }) => element.id),
		);
		docCaches.applyDocumentChanges(document, changedElements, previewIds);
		docCaches.releaseDeletedElementSlots(
			this.lastPreviewIds
				.difference(previewIds)
				.values()
				.filter((id) => !Object.hasOwn(document.objects, id)),
		);
		targetCaches.bindDocument(document.id, (id) =>
			docCaches.getOrAssignElementSlot(id),
		);
		docCaches.bindAppearancePresets(document.appearancePresets);
		targetCaches.bindAppearancePresets(docCaches.appearancePresetsRevision);
		this.sceneRenderer.measureTexts(document, docCaches);
		const planOptions = {
			filterLookup: this.sceneRenderer.getFilterCapabilities(docCaches),
			localBoundsCache: targetCaches.transforms.localBounds,
		};
		const structure = resolveDocumentPlanStructure(document, docCaches, {
			...planOptions,
			changedElements,
		});
		const transient = resolveTransientPlan(
			document,
			structure,
			docCaches,
			transientElements,
			planOptions,
		);
		targetCaches.applyDocumentChanges(
			document,
			transient.elementsMap,
			changedElements,
			{
				keepShapes: request.strategy === "fullTransformOnly",
				defRevision: request.defRevision,
			},
		);
		// A preview changes from frame to frame without a reported change, and
		// the element that it stood in for gets its own transform back.
		targetCaches.transforms.markDirtyElements(
			{
				upserted: previewIds.union(this.lastPreviewIds),
				deleted: NO_CHANGES.deleted,
			},
			false,
		);
		this.lastPreviewIds = previewIds;
		return { structure, transient };
	}

	/** Draw a new store texture from the document and the store so far. */
	private drawStore(
		encoder: GPUCommandEncoder,
		request: FrameRequest,
		structure: DocumentPlanStructure,
		transient: TransientPlan,
		plan: StoreDrawPlan,
		clearColor: RawRGBA,
		canvasColor: RawRGBA,
		isOutlineView: boolean,
		docCaches: DocumentCaches,
		targetCaches: CanvasTargetCaches,
	): Store {
		const { document, transientElements } = request;
		const { placement, storeViewport, copies } = plan;
		const { texturePool, canvasFormat } = this.sceneRenderer.resources;
		const { width, height } = placement;
		const texture = texturePool.acquireExact(
			width,
			height,
			canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			"Store",
		);
		try {
			const previewedElementIds = collectPreviewedIds(
				request,
				transient.elementsMap,
			);
			const scenePlan = planScene(structure, transient, storeViewport, {
				targetSize: { width, height },
				cullBounds: plan.cullBounds,
				filterLookup: this.sceneRenderer.getFilterCapabilities(docCaches),
				filterHandlers: this.sceneRenderer.resources.filterRenderer,
				localBoundsCache: targetCaches.transforms.localBounds,
				drawModeBuffer: targetCaches.acquireDrawModeBuffer(
					structure.nodesByIndex.length + transient.nodesByIndex.length,
				),
				elementFilter: request.elementFilter,
				previewedElementIds,
				editedGroupId: request.editingScopeStack?.at(-1)?.id,
				isolatedElementId: request.isolatedElementId,
				redrawnScopeId: getRedrawnScopeId(request),
			});
			const options: SceneRenderOptions = {
				clearColor,
				scissor: plan.scissor,
				paintArtboardBackgrounds:
					request.paintArtboardBackgrounds ??
					(request.clearColorOverride === undefined && structure.hasArtboards),
				transientElementIds: collectLiveGeometryIds(transientElements),
				excludeDrafts: request.excludeDrafts ?? false,
				getDefRevision: request.getDefRevision,
				previewedElementIds,
				hidesFilteredElements: request.elementFilter !== undefined,
				expectedMixStrokes: plan.expectedMixStrokes,
				editing: isOutlineView ? undefined : request,
			};
			const planning = this.sceneRenderer.createPlanning(
				scenePlan,
				document,
				docCaches,
				targetCaches,
				options,
			);
			const { plan: renderedPlan, deferredPictures } = isOutlineView
				? { plan: planWithoutPictures(scenePlan), deferredPictures: [] }
				: planKeptPictures(
						planning,
						{
							texture: { width, height },
							viewport: storeViewport,
							scissor: plan.scissor,
						},
						PROGRESSIVE_BAKE_BYTES_PER_FRAME,
						plan.postponedRebakeIds,
					);
			const sceneArguments = [
				encoder,
				texture,
				planning,
				renderedPlan,
			] as const;
			const result = isOutlineView
				? this.drawOutlines(
						this.sceneRenderer.beginRender(...sceneArguments),
						request,
					)
				: this.sceneRenderer.render(...sceneArguments);
			for (const { sourceX, sourceY, x, y, ...size } of copies) {
				if (!this.store) break;
				encoder.copyTextureToTexture(
					{ texture: this.store.texture, origin: { x: sourceX, y: sourceY } },
					{ texture, origin: { x, y } },
					size,
				);
			}
			const showsPlainDocument =
				!isOutlineView &&
				!request.editingScopeStack?.length &&
				request.isolatedElementId == null;
			this.uncommittedDraw = {
				plan,
				result,
				deferredPictures,
				texture,
				showsPlainDocument,
				canvasColor,
				isAwaitingLoads: false,
			};
			return {
				texture,
				state: plan.drawnStore,
				showsPlainDocument,
				canvasColor,
			};
		} catch (error) {
			texturePool.release(texture);
			this.keepStoreOfFailedFrame(plan);
			throw error;
		}
	}

	private drawOutlines(
		open: OpenSceneRender,
		request: FrameRequest,
	): SceneRenderResult {
		const { resources } = this.sceneRenderer;
		this.outlineDrawer ??= createOutlineDrawer(
			this.device,
			resources.sharedLayouts,
			resources.canvasFormat,
		);
		try {
			drawOutlineView(
				this.outlineDrawer,
				open.render,
				open.state,
				open.pass,
				request,
				this.pixelRatio,
			);
		} catch (error) {
			this.sceneRenderer.abortRender(open);
			throw error;
		}
		return this.sceneRenderer.finishRender(open);
	}

	/**
	 * Take the time since the last frame as that of a redraw, if both belong to
	 * one gesture. It includes the GPU, unlike the time that recording takes. Any
	 * other frame can come after a wait for input.
	 */
	private measureGestureRedraw(
		now: number,
		strategy: FrameRequest["strategy"],
	): void {
		const start = this.gestureRedrawStart;
		this.gestureRedrawStart = null;
		if (start === null || strategy !== "viewportBlit") return;
		this.redrawMs = now - start;
		this.holdPanRedraw(now);
	}

	private holdPanRedraw(now: number): void {
		if (this.redrawMs < STALL_MS) return;
		const holdMs = Math.min(
			this.redrawMs * HOLD_FACTOR,
			MAX_EMPTY_MS - this.redrawMs,
		);
		this.panRedrawHeldUntil = now + Math.max(holdMs, MIN_HOLD_MS);
	}

	private keepStoreOfFailedFrame({ storeIfFailed }: StoreDrawPlan): void {
		if (this.store && storeIfFailed) {
			this.store = { ...this.store, state: storeIfFailed };
		} else {
			this.invalidateStore();
		}
	}

	private encodeOutput(
		encoder: GPUCommandEncoder,
		canvasTexture: GPUTexture,
		{ texture, state }: Store,
		options: Parameters<typeof drawStoreToCanvas>[10],
		{ transforms }: CanvasTargetCaches,
	): void {
		const { blitPipelines, bufferArena, bindGroupCache, texturePool } =
			this.sceneRenderer.resources;
		const { transformsBindGroup } = transforms;
		// Every store was drawn with the transforms of this canvas.
		if (!transformsBindGroup) return;
		const { density } = state.placement;
		const bounds = computeStoreWorldBounds(state.placement);
		drawStoreToCanvas(
			encoder,
			this.outputPipelines,
			blitPipelines,
			bufferArena,
			bindGroupCache,
			texturePool,
			transformsBindGroup,
			{
				texture,
				viewport: {
					x: (bounds.minX + bounds.maxX) / 2,
					y: (bounds.minY + bounds.maxY) / 2,
					zoom: density,
					rotation: 0,
				},
				bakedBounds: null,
			},
			{
				viewport: this.deviceViewport,
				documentWidth: this.documentWidth,
				documentHeight: this.documentHeight,
				canvasPixelsPerDocumentPixel: this.canvasPixelsPerDocumentPixel,
				pixelRatio: this.pixelRatio,
			},
			canvasTexture,
			options,
		);
	}

	private updateSoftProofLut(lut: CanvasDisplaySettings["softProofLut"]): void {
		if (this.softProofLut === lut) return;
		this.softProofLut = lut;
		if (lut) this.softProof.setLut(lut.data, lut.size);
		else this.softProof.clearLut();
	}

	/**
	 * Ask for a render once something that the frame lacked has arrived. Returns
	 * whether anything is on its way. What failed to load never arrives, and
	 * waiting for it would draw the same frame over and over.
	 */
	private renderAfterNextLoad(
		{ pendingTextLoads }: DocumentCaches,
		{ scene3d }: CanvasTargetCaches,
	): boolean {
		const loads = [
			...[...pendingTextLoads.values()].map(({ done }) => done),
			...scene3d.pendingLoads,
			...this.sceneRenderer.resources.brushTextures.listPendingLoads(),
		];
		if (loads.length === 0) {
			// The store of the images asks for a render itself.
			return this.imageTextures.hasLoadsInFlight;
		}
		for (const load of loads) {
			if (this.awaitedLoads.has(load)) continue;
			this.awaitedLoads.add(load);
			void load.finally(() => {
				this.awaitedLoads.delete(load);
				this.hasNewLoads = true;
				if (!this.isDestroyed) this.callbacks?.onRequestRender?.();
			});
		}
		return true;
	}

	/** Lay out the texts that no frame has shown yet, one after the other, so
	 *  that they are there when the view gets to them. */
	private prefetchNextText(): void {
		const { textRenderer } = this.sceneRenderer.resources.elementPipelines;
		const docCaches = this.prefetchCaches;
		if (!textRenderer || !docCaches) return;
		if (this.isPrefetchingText || this.isDestroyed) return;
		for (
			let text = this.textsToPrefetch.pop();
			text !== undefined;
			text = this.textsToPrefetch.pop()
		) {
			const key = textRenderer.computeTextCacheKey(text);
			if (docCaches.failedTextLoads.has(key)) continue;
			const load = loadTextPaths(textRenderer, docCaches, text);
			if (!load) continue;
			this.isPrefetchingText = true;
			void load.done.finally(() => {
				this.isPrefetchingText = false;
				this.prefetchNextText();
			});
			return;
		}
	}

	/** Tell hit testing about the texts whose bounds differ from those it holds. */
	private reportTextBounds(
		{ measuredTextBounds }: DocumentCaches,
		{ boundsCache }: FrameRequest,
	): void {
		const { onTextBoundsComputed } = this.callbacks ?? {};
		if (!onTextBoundsComputed || !boundsCache) return;
		const changed = new Map<string, MeasuredTextBounds>();
		for (const [id, measured] of measuredTextBounds) {
			const known = boundsCache.get(id);
			if (known && boundsAlmostEqual(known, measured.worldBounds)) continue;
			changed.set(id, measured);
		}
		if (changed.size > 0) onTextBoundsComputed(changed);
	}
}

/**
 * What the frame shows in another state than the document: previews, values
 * that are being dragged or played back, and a mesh that is edited from
 * inside, which is drawn together with its unwarped children.
 */
function collectPreviewedIds(
	{
		transientElements,
		volatileElementIds,
		editingScopeStack = [],
	}: FrameRequest,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): ReadonlySet<string> | undefined {
	const ids = new Set(volatileElementIds);
	for (const { element } of transientElements?.values() ?? []) {
		ids.add(element.id);
	}
	for (const { id } of editingScopeStack) {
		if (elementsMap.get(id)?.type === "mesh") ids.add(id);
	}
	return ids.size > 0
		? expandChangedDescendantClosure(ids, elementsMap)
		: undefined;
}

/** Whether drawing found bounds that the plan was not made with. */
function hasRemeasuredText(
	planned: ReadonlyMap<string, MeasuredTextBounds>,
	measured: ReadonlyMap<string, MeasuredTextBounds>,
): boolean {
	for (const [id, bounds] of measured) {
		const before = planned.get(id);
		if (before === bounds) continue;
		if (!before || !boundsAlmostEqual(before.localBounds, bounds.localBounds)) {
			return true;
		}
	}
	return false;
}

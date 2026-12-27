import {
	type Artboard,
	type BoundingBox,
	type Document,
	getArtboardBounds,
	type RawRGBA,
	type Viewport,
} from "../../../schema";
import type { TextRenderer } from "../../../typography/TextRenderer";
import type { FrameRequest } from "../../types";
import { BufferArena } from "../00_gpu/BufferArena";
import {
	splitGpuCacheBudget,
	texturePoolBudgetBytes,
} from "../00_gpu/gpuCacheBudget";
import { MeshLitPass } from "../00_gpu/MeshLitPass";
import { bindRenderPass, type RenderPass } from "../00_gpu/RenderPass";
import { FULL_BLIT_UV_RECT } from "../00_gpu/RenderSurface";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { TexturePool } from "../00_gpu/TexturePool";
import { BindGroupCache } from "../01_caches/BindGroupCache";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { ImageTextureStore } from "../01_caches/ImageTextureStore";
import { MaskAtlas } from "../01_caches/MaskAtlas";
import { beginMixStrokeFrame } from "../01_caches/mixStrokeResults";
import type { Scene3DTextureCache } from "../01_caches/Scene3DTextureCache";
import { TransformTable } from "../01_caches/TransformTable";
import { BackdropSnapshot } from "../02_primitives/BackdropSnapshot";
import { type BlitPipelines, blitTexture } from "../02_primitives/blit";
import { BlurStrokeRenderer } from "../02_primitives/brush/BlurStrokeRenderer";
import { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import { MixStrokeRenderer } from "../02_primitives/brush/MixStrokeRenderer";
import { ColorBakeAtlas } from "../02_primitives/ColorBakeAtlas";
import type { FilterRenderer } from "../02_primitives/FilterRenderer";
import { createGlassPipelines } from "../02_primitives/glass";
import { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { WetEdgePass } from "../02_primitives/WetEdgePass";
import {
	drawUnifiedVertices,
	type PathPipelines,
} from "../03_elements/drawPath";
import { loadTextPaths, measureLoadedTexts } from "../03_elements/drawText";
import type { PaintResources } from "../03_elements/paintBindGroup";
import { releaseStaleUnderlays } from "./bakeSolid3D";
import { prepareBackdropReads } from "./encodeBackdropNode";
import { encodeDrawNodes, encodeLayerSurface } from "./encodeDrawNodes";
import {
	createDimmedRender,
	encodeIsolationDim,
	resolveIsolationDim,
} from "./encodeIsolationDim";
import { listPreviewedIds } from "./encodeMasks";
import {
	clearPending,
	type DrawTarget,
	type OngoingSceneRender,
	type ScenePlanning,
	type SceneRenderOptions,
	type SceneRenderState,
	type SceneResources,
	suspendPass,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import type { PlacedScenePlan } from "./planKeptPictures";
import {
	findFirstRedrawTask,
	findTextAxisPainters,
	getRedrawnScopeId,
	listLayersWithNodes,
	type ScenePlan,
} from "./planScene";
import { releaseBakedPictures, runBakes } from "./runBakes";

export interface SceneRenderResult {
	/** Whether something drawn waits for an image, a font, or a texture. */
	readonly hasPendingAsyncResources: boolean;
}

export interface SceneRendererOptions {
	readonly device: GPUDevice;
	readonly canvasFormat: GPUTextureFormat;
	readonly sharedLayouts: SharedBindLayouts;
	readonly blitPipelines: BlitPipelines;
	readonly pathPipelines: PathPipelines;
	readonly paintResources: PaintResources;
	readonly imageTextures: ImageTextureStore;
	/** Who the image textures are held for. They stay while a holder uses them. */
	readonly imageHolderId: string;
	readonly brushTextures: BrushTextureStore;
	readonly textRenderer: TextRenderer | null;
	readonly filterRenderer: FilterRenderer;
}

/** A render whose scene pass is open. */
export interface OpenSceneRender {
	readonly render: OngoingSceneRender;
	readonly state: SceneRenderState;
	readonly pass: RenderPass;
}

interface UncommittedRenderCaches {
	readonly docCaches: DocumentCaches;
	readonly canvasTargetCaches: CanvasTargetCaches | null;
	/** False while only the planning of a render has staged something. */
	readonly isRecorded: boolean;
}

/**
 * Execute a finalized `ScenePlan` (its `StaticDrawNode` hierarchy)
 * onto a single `GPUTexture` without running scene planning internally.
 *
 * - Owns the GPU workspace of its renders. Its pools keep their textures and
 *   buffers between submits, but not what these show.
 * - What it knows of a document arrives with each render, in `DocumentCaches` and
 *   `CanvasTargetCaches`.
 */
export class SceneRenderer {
	private readonly device: GPUDevice;
	private readonly sharedLayouts: SharedBindLayouts;
	private readonly blitPipelines: BlitPipelines;
	private readonly pathPipelines: PathPipelines;
	private readonly filterRenderer: FilterRenderer;
	private readonly wetEdge: WetEdgePass;
	private readonly backdropSnapshot: BackdropSnapshot;
	private readonly mixStrokes: MixStrokeRenderer;
	private readonly blurStrokes: BlurStrokeRenderer;
	private readonly meshLitPass: MeshLitPass;
	/** What the functions that record a plan draw with. */
	public readonly resources: SceneResources;

	private readonly bufferArena: BufferArena;
	private readonly bindGroupCache: BindGroupCache;
	private readonly texturePool: TexturePool;
	/** What the pool may keep however small the target is. */
	private texturePoolFloorBytes: number;
	private readonly stripRenderer: StripRenderer;
	private readonly brushRenderer: BrushRenderer;
	/** Transforms of renders without target caches, and of the output blit. */
	private readonly scratchTransforms: TransformTable;
	/** Masks of a render without target caches. They last for one submit. */
	private readonly scratchMasks: MaskAtlas;
	private readonly colorAtlas: ColorBakeAtlas;
	private readonly unfinishedMaskSourceIds = new Set<string>();
	private scratchTransformDocId: string | null = null;
	private scratchDrawModes = new Uint8Array(0);
	private readonly deferredTextures: GPUTexture[] = [];
	private readonly imageTextures: ImageTextureStore;
	private readonly imageHolderId: string;
	private uncommittedCaches: UncommittedRenderCaches | null = null;
	private texturesLentBeforeRender: ReadonlySet<GPUTexture> = new Set();

	public constructor(options: SceneRendererOptions) {
		this.device = options.device;
		this.sharedLayouts = options.sharedLayouts;
		this.blitPipelines = options.blitPipelines;
		this.pathPipelines = options.pathPipelines;
		this.filterRenderer = options.filterRenderer;
		this.imageTextures = options.imageTextures;
		this.imageHolderId = options.imageHolderId;
		this.bufferArena = new BufferArena(
			options.device,
			options.sharedLayouts.viewport,
		);
		this.bindGroupCache = new BindGroupCache();
		this.texturePool = new TexturePool(options.device);
		this.texturePoolFloorBytes = this.texturePool.getBudgetBytes();
		this.stripRenderer = new StripRenderer(
			options.device,
			options.pathPipelines.strip,
			options.pathPipelines.stripGeometryLayout,
		);
		this.colorAtlas = new ColorBakeAtlas(options.device, options.canvasFormat);
		this.wetEdge = new WetEdgePass(
			options.device,
			this.texturePool,
			this.bufferArena,
			options.canvasFormat,
		);
		this.scratchMasks = new MaskAtlas(
			options.device,
			options.sharedLayouts,
			options.canvasFormat,
		);

		this.brushRenderer = new BrushRenderer({
			device: options.device,
			canvasFormat: options.canvasFormat,
			textures: options.brushTextures,
			transformsBindGroupLayout: options.sharedLayouts.transforms,
			maskBindGroupLayout: options.sharedLayouts.mask,
			texturePool: this.texturePool,
			bufferArena: this.bufferArena,
			deferDestroy: (texture) => {
				if (this.texturePool.release(texture)) return;
				this.deferredTextures.push(texture);
			},
		});

		this.backdropSnapshot = new BackdropSnapshot(
			options.device,
			this.texturePool,
			this.bufferArena,
		);
		const strokeOptions = {
			device: options.device,
			canvasFormat: options.canvasFormat,
			texturePool: this.texturePool,
			bufferArena: this.bufferArena,
			snapshot: this.backdropSnapshot,
			brushRenderer: this.brushRenderer,
		};
		this.mixStrokes = new MixStrokeRenderer(strokeOptions);
		this.blurStrokes = new BlurStrokeRenderer(strokeOptions);

		this.meshLitPass = new MeshLitPass(
			options.device,
			this.bufferArena,
			options.canvasFormat,
		);
		this.meshLitPass.initialize();

		this.resources = {
			device: options.device,
			canvasFormat: options.canvasFormat,
			sharedLayouts: options.sharedLayouts,
			blitPipelines: options.blitPipelines,
			paintResources: options.paintResources,
			filterCapabilities: options.filterRenderer,
			elementPipelines: {
				device: options.device,
				blitPipelines: options.blitPipelines,
				pathPipelines: options.pathPipelines,
				paintResources: options.paintResources,
				imageTextures: options.imageTextures.forCanvas(options.imageHolderId),
				filterCapabilities: options.filterRenderer,
				textRenderer: options.textRenderer,
			},
			bufferArena: this.bufferArena,
			bindGroupCache: this.bindGroupCache,
			texturePool: this.texturePool,
			stripRenderer: this.stripRenderer,
			brushRenderer: this.brushRenderer,
			brushTextures: options.brushTextures,
			colorAtlas: this.colorAtlas,
			filterRenderer: options.filterRenderer,
			wetEdge: this.wetEdge,
			backdropSnapshot: this.backdropSnapshot,
			mixStrokes: this.mixStrokes,
			blurStrokes: this.blurStrokes,
			meshLitPass: this.meshLitPass,
			glassPipelines: createGlassPipelines(
				options.device,
				options.canvasFormat,
			),
			deferredTextures: this.deferredTextures,
		};

		this.scratchTransforms = new TransformTable(
			options.device,
			options.sharedLayouts.transforms,
			() => 0,
		);
	}

	/**
	 * Load all texts of `document`, and the 3D scenes that an export shows. A
	 * render on its own has no next frame that could show them later.
	 */
	public async loadTextsAndScenes(
		document: Document,
		docCaches: DocumentCaches,
		sceneTextures: Scene3DTextureCache | null,
		elementFilter?: ReadonlySet<string>,
	): Promise<void> {
		const { textRenderer } = this.resources.elementPipelines;
		if (textRenderer) {
			await Promise.all(
				Object.values(document.objects).map((element) =>
					element.type === "text"
						? loadTextPaths(textRenderer, docCaches, element)?.done
						: null,
				),
			);
		}
		await sceneTextures?.loadExportTextures(document, elementFilter);
	}

	/** Measure texts whose outlines have arrived. Call before `planScene`. */
	public measureTexts(document: Document, docCaches: DocumentCaches): void {
		const { textRenderer } = this.resources.elementPipelines;
		if (!textRenderer) return;
		measureLoadedTexts(textRenderer, docCaches, document.objects);
	}

	/** The filters, with their geometry kept in `docCaches`. */
	public getFilterCapabilities(
		docCaches: DocumentCaches,
	): SceneResources["filterCapabilities"] {
		return docCaches.getFilterCapabilities(this.filterRenderer);
	}

	/**
	 * Reusable zero-filled `Uint8Array` for `planScene` when `canvasTargetCaches === null`.
	 */
	public acquireScratchDrawModeBuffer(nodeCount: number): Uint8Array {
		const required = Math.max(0, nodeCount);
		if (this.scratchDrawModes.length < required) {
			const nextCap = Math.max(required, this.scratchDrawModes.length * 2);
			this.scratchDrawModes = new Uint8Array(nextCap);
			return this.scratchDrawModes;
		}
		this.scratchDrawModes.fill(0, 0, required);
		return this.scratchDrawModes;
	}

	/** Gather what `planKeptPictures` needs for a render of `plan`. Call it right
	 *  before, with the caches and options of that render. */
	public createPlanning(
		plan: ScenePlan,
		document: Document,
		docCaches: DocumentCaches,
		canvasTargetCaches: CanvasTargetCaches | null,
		options?: SceneRenderOptions,
	): ScenePlanning {
		if (this.uncommittedCaches) this.abortUncommittedStaged();
		// Planning already reserves places in the caches.
		this.uncommittedCaches = {
			docCaches,
			canvasTargetCaches,
			isRecorded: false,
		};
		const filterCapabilities = this.getFilterCapabilities(docCaches);
		return {
			resources: {
				...this.resources,
				filterCapabilities,
				elementPipelines: {
					...this.resources.elementPipelines,
					imageTextures: this.imageTextures.forCanvas(
						this.imageHolderId,
						options?.isExport ? undefined : () => plan.viewport.zoom,
					),
					filterCapabilities,
				},
			},
			plan,
			document,
			docCaches,
			canvasTargetCaches,
			transforms: this.prepareTransforms(
				plan,
				document,
				docCaches,
				canvasTargetCaches,
			),
			masks: canvasTargetCaches?.masks ?? this.scratchMasks,
			textAxisPainters: findTextAxisPainters(plan),
			options,
		};
	}

	/**
	 * Record the document of `plan` into `encoder`, drawn onto `targetTexture`.
	 * Does not submit.
	 */
	public render(
		encoder: GPUCommandEncoder,
		targetTexture: GPUTexture,
		planning: ScenePlanning,
		plan: PlacedScenePlan,
	): SceneRenderResult {
		const { render, state, target } = this.startRender(
			encoder,
			targetTexture,
			planning,
			plan,
		);
		const { docCaches, options } = planning;
		let openPass: RenderPass | null = null;
		let succeeded = false;
		try {
			releaseStaleUnderlays(
				docCaches.appearance,
				plan.transient.elementsMap,
				this.filterRenderer,
			);
			for (const ids of listPreviewedIds(render)) {
				for (const id of ids) state.unfinishedMaskSourceIds.add(id);
			}
			const maskAndDefCount =
				plan.bakeQueue.findLastIndex(
					({ kind }) => kind === "bake-mask" || kind === "bake-def",
				) + 1;
			runBakes(render, state, 0, maskAndDefCount);
			// Glass can be painted with a def.
			prepareBackdropReads(render, state);
			const dim = options?.editing
				? resolveIsolationDim(render, options.editing)
				: null;
			const picture = dim ? createDimmedRender(render, dim) : render;
			const firstRedrawTask = findFirstRedrawTask(
				plan,
				getRedrawnScopeId(options?.editing),
			);
			runBakes(picture, state, maskAndDefCount, firstRedrawTask);

			openPass = this.openScenePass(render, target);
			openPass = encodeLayers(picture, state, target, openPass);
			if (dim) {
				const { clearColor } = options ?? {};
				openPass = encodeIsolationDim(
					render,
					state,
					target,
					openPass,
					clearColor && clearColor !== "load" ? clearColor : TRANSPARENT_CLEAR,
					dim,
					firstRedrawTask,
				);
			}
			releaseBakedPictures(render, state);
			const result = this.closeScenePass(render, state, openPass);
			openPass = null;
			succeeded = true;
			return result;
		} finally {
			this.endRender(openPass, succeeded);
		}
	}

	/**
	 * Start a render and open its scene pass over the cleared target and the
	 * artboards, without the document. The caller draws into the pass, and then
	 * calls `finishRender`, or `abortRender` when drawing failed.
	 */
	public beginRender(
		encoder: GPUCommandEncoder,
		targetTexture: GPUTexture,
		planning: ScenePlanning,
		plan: PlacedScenePlan,
	): OpenSceneRender {
		const { render, state, target } = this.startRender(
			encoder,
			targetTexture,
			planning,
			plan,
		);
		try {
			return { render, state, pass: this.openScenePass(render, target) };
		} catch (error) {
			this.endRender(null, false);
			throw error;
		}
	}

	public finishRender({
		render,
		state,
		pass,
	}: OpenSceneRender): SceneRenderResult {
		let succeeded = false;
		try {
			const result = this.closeScenePass(render, state, pass);
			succeeded = true;
			return result;
		} finally {
			this.endRender(succeeded ? null : pass, succeeded);
		}
	}

	public abortRender({ pass }: OpenSceneRender): void {
		this.endRender(pass, false);
	}

	/**
	 * Blit an already-rendered `sourceTexture` (`canvasFormat`) into
	 * `outputTexture` (`rgba8unorm`, `rgba32float`, or swapchain format) on the
	 * same `encoder` before `device.queue.submit()`, using this renderer's
	 * `BufferArena` and `BindGroupCache` so `afterSubmit()` rewinds and trims
	 * those slots together.
	 */
	public encodeOutputBlitPass(
		encoder: GPUCommandEncoder,
		sourceTexture: GPUTexture,
		outputTexture: GPUTexture,
		viewport: Viewport,
		worldBounds: BoundingBox,
		clearColor: RawRGBA = TRANSPARENT_CLEAR,
	): void {
		const viewportUniform = this.bufferArena.acquireViewportUniform(
			viewport,
			outputTexture.width,
			outputTexture.height,
		);
		const transformsBindGroup =
			this.scratchTransforms.transformsBindGroup ??
			this.createFallbackTransformsBindGroup();
		const passEncoder = encoder.beginRenderPass({
			label: `Output Conversion (${sourceTexture.format} -> ${outputTexture.format})`,
			colorAttachments: [
				{
					view: outputTexture.createView(),
					clearValue: clearColor,
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		const pass = bindRenderPass({
			encoder: passEncoder,
			viewportUniform,
			transformsBindGroup,
			targetFormat: outputTexture.format,
			cullBounds: null,
		});
		blitTexture(
			this.blitPipelines,
			pass,
			this.bufferArena,
			this.bindGroupCache,
			sourceTexture,
			worldBounds,
			1,
			FULL_BLIT_UV_RECT,
		);
		passEncoder.end();
	}

	/**
	 * Call right after the commands of a render were submitted. What the render
	 * staged in the caches is kept from here on. Pass `releasePools` after a
	 * render of a size that is not drawn again.
	 */
	public afterSubmit(options?: { readonly releasePools?: boolean }): void {
		const pending = this.uncommittedCaches;
		this.uncommittedCaches = null;

		if (pending) {
			pending.docCaches.commitStaged();
			pending.canvasTargetCaches?.commitStaged();
			pending.canvasTargetCaches?.masks.invalidate(
				this.unfinishedMaskSourceIds,
			);
		}
		this.unfinishedMaskSourceIds.clear();
		this.scratchMasks.clear();
		this.mixStrokes.resetAfterSubmit();
		this.filterRenderer.afterSubmit();
		this.colorAtlas.resetAfterSubmit({ releasePages: options?.releasePools });

		// Safari (WebKit) workaround:
		// 1. Why Safari needs it: WebGPU requires deferring `destroy()` until
		//    `device.queue.submit()`, and on Safari we must flush deferred destroys
		//    synchronously right after `submit()` (never lazily on the next frame or
		//    via `onSubmittedWorkDone`) so `webkitTextureRelease.ts` immediately
		//    counts `destroyedBytes` and triggers full-GC pressure without 3-frame
		//    retention overlap. When `releasePools` is set (one-shot / thumbnail
		//    exports), we also drain `TexturePool` and call `bindGroupCache.trim(0)`
		//    because WebKit keeps destroyed `GPUTexture`s resident in RAM until every
		//    JS `GPUBindGroup` wrapper referencing them is collected by a full GC,
		//    and iOS/iPadOS enforces a 5,120 MiB WebContent / GPU jetsam ceiling.
		// 2. Without the Safari issue: Keep deferred post-submit `destroy()`
		//    (WebGPU forbids `destroy()` while recording) and keep `releasePools`
		//    pool draining so export-sized idle pool textures do not linger on 8 GB
		//    mobile devices, while `bindGroupCache.trim(...)` / `trim(0)` and the
		//    synchronous coupling to `webkitTextureRelease.ts` GC byte accounting
		//    would no longer be needed.
		if (options?.releasePools) {
			this.texturePool.destroy();
			this.scratchMasks.destroy();
		}

		if (pending) {
			pending.docCaches.flushDeferredDestroys();
			pending.canvasTargetCaches?.flushDeferredDestroys();
		}
		this.scratchTransforms.flushDeferredDestroys();
		this.scratchMasks.flushDeferredDestroys();
		for (let i = 0; i < this.deferredTextures.length; i++) {
			this.deferredTextures[i].destroy();
		}
		this.deferredTextures.length = 0;

		const usedSlots = this.bufferArena.usedUniformSlots;
		this.bufferArena.rewind();
		this.bindGroupCache.trim(options?.releasePools ? 0 : usedSlots);
	}

	/** Drop what an unsubmitted render staged in the caches. Safe to call when
	 *  there is none. */
	public abortUncommittedStaged(): void {
		const pending = this.uncommittedCaches;
		this.uncommittedCaches = null;
		this.unfinishedMaskSourceIds.clear();
		this.scratchMasks.abortStaged();
		this.colorAtlas.abort();
		this.mixStrokes.resetAfterSubmit();
		if (!pending) {
			this.bufferArena.rewind();
			return;
		}
		pending.docCaches.abortStaged(false);
		pending.canvasTargetCaches?.abortStaged(false);
		pending.docCaches.flushDeferredDestroys();
		pending.canvasTargetCaches?.flushDeferredDestroys();
		this.scratchTransforms.flushDeferredDestroys();
		this.scratchMasks.flushDeferredDestroys();
		for (let i = 0; i < this.deferredTextures.length; i++) {
			this.deferredTextures[i].destroy();
		}
		this.deferredTextures.length = 0;
		this.bufferArena.rewind();
	}

	/**
	 * Set the bytes that one canvas may keep in GPU caches between frames. The
	 * caches of this renderer take their shares of them.
	 */
	public setGpuCacheBudgetBytes(bytes: number): void {
		const budget = splitGpuCacheBudget(bytes);
		this.texturePoolFloorBytes = budget.texturePool;
		this.texturePool.setBudgetBytes(budget.texturePool);
		this.stripRenderer.setPageBudgetBytes(budget.stripPages);
	}

	/** Bytes of the budget that the caches of this renderer hold or reserve. */
	public get residentCacheBytes(): number {
		return (
			this.texturePool.getBudgetBytes() +
			this.stripRenderer.residentBytes +
			this.colorAtlas.residentGpuBytes
		);
	}

	public trimIdle(minIdleFrames: number): void {
		this.texturePool.trimIdle(minIdleFrames);
	}

	public destroy(): void {
		this.abortUncommittedStaged();
		this.meshLitPass.destroy();
		this.mixStrokes.destroy();
		this.backdropSnapshot.destroy();
		this.brushRenderer.destroy();
		this.wetEdge.destroy();
		this.stripRenderer.destroy();
		this.texturePool.destroy();
		this.bindGroupCache.clear();
		this.bufferArena.destroy();
		this.scratchTransforms.destroy();
		this.scratchMasks.destroy();
		this.colorAtlas.destroy();
		this.fallbackTransformsBuffer?.destroy();
		this.fallbackTransformsBuffer = null;
		this.fallbackTransformsBindGroup = null;
	}

	private fallbackTransformsBuffer: GPUBuffer | null = null;
	private fallbackTransformsBindGroup: GPUBindGroup | null = null;

	private createFallbackTransformsBindGroup(): GPUBindGroup {
		if (this.fallbackTransformsBindGroup) {
			return this.fallbackTransformsBindGroup;
		}
		this.fallbackTransformsBuffer = this.device.createBuffer({
			label: "Fallback Identity Transforms Buffer",
			size: 48,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		this.fallbackTransformsBindGroup = this.device.createBindGroup({
			label: "Fallback Identity Transforms BindGroup",
			layout: this.sharedLayouts.transforms,
			entries: [
				{ binding: 0, resource: { buffer: this.fallbackTransformsBuffer } },
			],
		});
		return this.fallbackTransformsBindGroup;
	}

	private startRender(
		encoder: GPUCommandEncoder,
		targetTexture: GPUTexture,
		planning: ScenePlanning,
		plan: PlacedScenePlan,
	): {
		render: OngoingSceneRender;
		state: SceneRenderState;
		target: DrawTarget;
	} {
		const { docCaches, canvasTargetCaches, options } = planning;
		// What the planning of this render staged has to stay.
		if (this.uncommittedCaches?.isRecorded) this.abortUncommittedStaged();
		this.uncommittedCaches = {
			docCaches,
			canvasTargetCaches,
			isRecorded: true,
		};
		this.texturePool.setBudgetBytes(
			texturePoolBudgetBytes(
				targetTexture.width,
				targetTexture.height,
				this.texturePoolFloorBytes,
			),
		);
		this.texturePool.resetFrame(plan.viewport.zoom);
		this.texturesLentBeforeRender = this.texturePool.listInUse();

		this.stripRenderer.beginFrame();
		this.brushRenderer.beginFrame();
		this.filterRenderer.beginFrame();
		if (canvasTargetCaches && !options?.isExport) {
			beginMixStrokeFrame(canvasTargetCaches.mixStrokes, plan.viewport);
		}

		return {
			render: {
				...planning,
				encoder,
				plan,
				sceneTextures:
					options?.sceneTextures ?? canvasTargetCaches?.scene3d ?? null,
			},
			state: {
				bakedPictures: new Map(),
				postponedTasks: new Map(
					plan.bakeQueue.flatMap((task, index) =>
						"surfaceKey" in task && task.postponedWith === index
							? [[task.surfaceKey, index] as const]
							: [],
					),
				),
				surfaceKeysByNode: plan.surfaceKeysByNode,
				unfinishedDef: null,
				hasUnfinishedDefs: false,
				backdropReads: new Map(),
				unfinishedMaskSourceIds: this.unfinishedMaskSourceIds,
				unfinishedMaskKeys: new Set(),
				pendingClears: new Map(),
				hasPendingAsyncResources: false,
			},
			target: {
				texture: targetTexture,
				viewport: plan.viewport,
				parentBackdrop: null,
				scissor: options?.scissor ?? null,
				effectBackdrop: "self",
			},
		};
	}

	private openScenePass(
		{ encoder, plan, document, transforms, options }: OngoingSceneRender,
		{ texture }: DrawTarget,
	): RenderPass {
		const pass = this.beginScenePass(
			encoder,
			texture,
			plan.viewport,
			transforms,
			plan.cullBounds,
			options,
		);
		const shouldPaintArtboards =
			plan.structure.hasArtboards &&
			(options?.paintArtboardBackgrounds === true ||
				(options?.paintArtboardBackgrounds !== false &&
					options?.clearColor === undefined));
		if (shouldPaintArtboards) {
			this.encodeArtboardBackgrounds(pass, document.artboards);
		}
		return pass;
	}

	private closeScenePass(
		render: OngoingSceneRender,
		state: SceneRenderState,
		pass: RenderPass,
	): SceneRenderResult {
		suspendPass(render, pass);
		for (const texture of [...state.pendingClears.keys()]) {
			clearPending(render, state, texture);
		}
		this.stripRenderer.finishFrame();
		return {
			hasPendingAsyncResources: state.hasPendingAsyncResources,
		};
	}

	/** Release what one render used. `openPass` is a pass that never ended. */
	private endRender(openPass: RenderPass | null, succeeded: boolean): void {
		this.brushRenderer.ribbons.flush();
		if (openPass) {
			try {
				openPass.encoder.end();
			} catch {
				// Ignore secondary encoder state errors when unwinding an exception.
			}
		}
		this.mixStrokes.endFrame(
			this.uncommittedCaches?.canvasTargetCaches?.mixStrokes ?? null,
		);
		this.blurStrokes.endFrame();
		this.backdropSnapshot.endFrame();
		this.brushRenderer.endFrame();
		if (!succeeded) {
			this.abortUncommittedStaged();
			// The draw that threw never released what it had acquired.
			this.texturePool.releaseAllExcept(this.texturesLentBeforeRender);
		}
	}

	private prepareTransforms(
		plan: ScenePlan,
		document: Document,
		docCaches: DocumentCaches,
		canvasTargetCaches: CanvasTargetCaches | null,
	): TransformTable {
		const assignSlot = (elementId: string) =>
			docCaches.getOrAssignElementSlot(elementId);

		if (canvasTargetCaches !== null) {
			canvasTargetCaches.bindDocument(document.id, assignSlot);
			canvasTargetCaches.transforms.ensureParents(plan.transient.elementsMap);
			canvasTargetCaches.transforms.syncToGPU(
				plan.transient.elementsMap,
				docCaches.maxAssignedSlot,
			);
			return canvasTargetCaches.transforms;
		}

		if (this.scratchTransformDocId !== document.id) {
			this.scratchTransformDocId = document.id;
			this.scratchTransforms.reset(assignSlot);
		} else {
			// The objects may have been edited in place since the last render.
			this.scratchTransforms.setSlotResolver(assignSlot);
			this.scratchTransforms.markDirtyAll();
		}

		this.scratchTransforms.ensureParents(plan.transient.elementsMap);
		this.scratchTransforms.syncToGPU(
			plan.transient.elementsMap,
			docCaches.maxAssignedSlot,
		);
		return this.scratchTransforms;
	}

	private beginScenePass(
		encoder: GPUCommandEncoder,
		targetTexture: GPUTexture,
		viewport: Viewport,
		transforms: TransformTable,
		cullBounds: BoundingBox | null,
		options?: SceneRenderOptions,
	): RenderPass {
		const clearSetting = options?.clearColor;
		const clearColor =
			clearSetting === undefined
				? TRANSPARENT_CLEAR
				: clearSetting === "load"
					? "load"
					: clearSetting;
		const effectiveClear =
			options?.clearColor === undefined ? undefined : clearColor;

		const viewportUniform = this.bufferArena.acquireViewportUniform(
			viewport,
			targetTexture.width,
			targetTexture.height,
		);
		const transformsBindGroup = transforms.transformsBindGroup;
		if (!transformsBindGroup) {
			throw new Error(
				"SceneRenderer.beginScenePass: TransformTable has no GPU bind group after syncToGPU()",
			);
		}

		const colorAttachment: GPURenderPassColorAttachment =
			effectiveClear === "load"
				? {
						view: targetTexture.createView(),
						loadOp: "load",
						storeOp: "store",
					}
				: {
						view: targetTexture.createView(),
						clearValue: effectiveClear ?? { r: 1, g: 1, b: 1, a: 1 },
						loadOp: "clear",
						storeOp: "store",
					};

		const passEncoder = encoder.beginRenderPass({
			label: options?.scissor
				? "Scene RenderPass (partial)"
				: "Scene RenderPass",
			colorAttachments: [colorAttachment],
		});

		return bindRenderPass({
			encoder: passEncoder,
			viewportUniform,
			transformsBindGroup,
			targetFormat: targetTexture.format,
			cullBounds,
			scissor: options?.scissor ?? null,
		});
	}

	private encodeArtboardBackgrounds(
		pass: RenderPass,
		artboards: readonly Artboard[],
	): void {
		if (artboards.length === 0) return;

		// Slot 0 in `TransformTable` is reserved for the identity world transform.
		this.bufferArena.beginUnifiedVertices(0);
		for (let i = 0; i < artboards.length; i++) {
			const { minX, minY, maxX, maxY } = getArtboardBounds(artboards[i]);
			this.bufferArena.pushUnifiedVertex(minX, minY, 1, 1, 1, 1);
			this.bufferArena.pushUnifiedVertex(maxX, minY, 1, 1, 1, 1);
			this.bufferArena.pushUnifiedVertex(minX, maxY, 1, 1, 1, 1);
			this.bufferArena.pushUnifiedVertex(maxX, minY, 1, 1, 1, 1);
			this.bufferArena.pushUnifiedVertex(maxX, maxY, 1, 1, 1, 1);
			this.bufferArena.pushUnifiedVertex(minX, maxY, 1, 1, 1, 1);
		}
		const slice = this.bufferArena.finishUnifiedVertices();
		drawUnifiedVertices(this.pathPipelines, pass, slice);
	}
}

function encodeLayers(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
): RenderPass {
	const { plan, options } = render;
	let activePass = pass;
	for (const { layer: plannedLayer, nodes } of listLayersWithNodes(plan)) {
		// Whoever asks for some elements alone applies the opacity of their layer.
		const layer = options?.hidesFilteredElements
			? { ...plannedLayer, opacity: 1 }
			: plannedLayer;
		if (nodes.length === 0) continue;
		activePass = layer.requiresLayerIsolation
			? encodeLayerSurface(render, state, target, activePass, nodes, layer)
			: encodeDrawNodes(
					render,
					state,
					target,
					activePass,
					nodes,
					layer.opacity,
				);
	}
	return activePass;
}

/** Ids of the transient elements whose geometry changes every frame. */
export function collectLiveGeometryIds(
	transientElements: FrameRequest["transientElements"],
): ReadonlySet<string> | undefined {
	if (!transientElements || transientElements.size === 0) return undefined;
	const ids = new Set<string>();
	for (const { element, liveGeometry } of transientElements.values()) {
		if (liveGeometry) ids.add(element.id);
	}
	return ids;
}

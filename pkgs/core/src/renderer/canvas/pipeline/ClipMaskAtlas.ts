/**
 * ClipMaskAtlas — Pre-renders clip-path and object masks before the main pass.
 *
 * Each request is drawn either as a flat white silhouette (clip paths) or
 * with its sources' real appearance (object masks, read by luminance). A
 * nested clip group's mask is drawn while sampling its parent's effective
 * mask, so the texture already holds the intersection of every enclosing
 * clip and the masked elements need a single mask.
 *
 * A mask covers its bounds cropped to the frame's draw region at the main
 * viewport zoom, so memory scales with the drawn area rather than with the
 * number of masks. Masks up to MAX_ATLASED_MASK_DIM per side share one
 * texture_2d atlas whose rects live in a descriptor storage buffer; larger
 * ones get a standalone texture. Entries are cached by fingerprint and
 * dropped per changed dependency, wholesale, or when no request names them.
 *
 * The per-element `maskBoundsMin/Max` in the ElementTransform storage buffer
 * maps world-space coordinates to [0,1] UV for correct sampling.  BG3 is
 * switched per-element during the main render pass to bind the correct mask.
 */

import type { AnyArtObject, BoundingBox, Viewport } from "../../../schema";
import { boundsIntersectionBox } from "../../../utils/geometry/primitives/box";
import { neverReached } from "../../../utils/lang";
import { IdleClock, type UseStamp } from "../00_gpu/IdleClock";
import {
	MaskAtlasAllocator,
	type MaskAtlasRect,
} from "../00_gpu/MaskAtlasAllocator";
import {
	createBorrowedTextureRef,
	type TextureRef,
} from "../00_gpu/RenderSurface";
import type { TexturePool } from "../00_gpu/TexturePool";
import { expandRenderFilter } from "../CanvasLayer.helpers";
import type {
	FilteredTextureInfo,
	GPUCoreResources,
	RenderClipShapeToMaskFn,
	RenderElementsFn,
	RenderState,
	ViewportState,
} from "../CanvasLayerTypes";
import { snapBoundsToPixelGrid } from "./OffscreenPresenter";
import type { UniformEntry, UniformScope } from "./UniformScope";
import type { GPUMaskInfo } from "./ViewportManager";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Information about a single clip group collected during document traversal. */
export interface ClipGroupEntry {
	/** ID of the Group element that has the clipPathId set. */
	groupId: string;
	clipPathId: string;
	clipPath: AnyArtObject;
	groupBounds: BoundingBox;
	/** Key of this group's effective mask: its clip path intersected with the
	 *  enclosing clip group's effective mask, so nested clips need one mask. */
	maskKey: string;
	/** Effective mask key of the nearest enclosing clip group, if any. */
	parentMaskKey?: string;
}

/**
 * How a mask's sources are drawn into its texture.
 *
 * `silhouette` fills them flat white, which is all a clip path's in/out test
 * needs. `appearance` draws them as they actually look, so gradients and
 * partial opacity survive into the mask's luminance — this is what gives
 * object masks their soft edges.
 */
type MaskRenderMode = "silhouette" | "appearance";

/** One mask to pre-render this frame. */
export interface MaskRenderRequest {
	/**
	 * Cache key. Build it with {@link clipMaskKey} / {@link objectMaskKey} so a
	 * clip path and a mask owner that happen to share an element id get
	 * separate textures.
	 */
	key: string;
	/** Elements drawn into the mask texture, in draw order. */
	sources: AnyArtObject[];
	/** World-space area the mask texture must cover. */
	coverBounds: BoundingBox;
	mode: MaskRenderMode;
	/** Effective mask this one is intersected with while it is drawn: the
	 *  sources sample that mask through the regular inline clip path, so the
	 *  result already carries every enclosing clip. Rendered before this one. */
	parentKey?: string;
	/** Document elements the sources are derived from, for sources that are
	 *  not in the elements map themselves (a clip path warped by a mesh). A
	 *  change to any of them, or to what they contain, drops the mask. */
	dependencyRoots?: readonly string[];
}

/** Result of looking up a pre-rendered mask. */
export interface MaskEntry {
	/** Identity of this bake, used by downstream bake caches. Every bake gets
	 *  a new one: a silhouette's planning fingerprint cannot see an in-place
	 *  geometry edit (a corner radius keeps the bounds), so a re-bake after a
	 *  dependency change must still read as new content downstream. */
	fingerprint: string;
	/** Texture layer index. The 2D atlas and standalone textures use 0. */
	layerIndex: number;
	/** World-space region covered by this mask texture. */
	bounds: BoundingBox;
	/** Pixel-space region inside the shared atlas. Undefined for standalone masks. */
	atlasRect?: MaskAtlasRect;
	/** BG3 bind group for this mask's texture_2d + sampler. */
	bindGroup: GPUBindGroup;
	/** View of the mask texture, for multi-mask chain bind groups. */
	textureView: GPUTextureView;
}

/** What `preRender` does with a frame's requests, decided by `planBake`. */
interface MaskBakePlan {
	/** Every key the frame asked for. When it holds any, a cached mask
	 *  outside it is released. */
	requestedKeys: ReadonlySet<string>;
	/** The requests that cover something this frame, each parent before the
	 *  masks nested in it. */
	masks: readonly PlannedMask[];
	/** Keys of the masks no cached texture serves, which `preRender` draws. */
	bakedKeys: ReadonlySet<string>;
}

/** Cache key for the mask a clip path produces. A nested clip group's mask
 *  is specific to the enclosing effective mask it was intersected with. */
export function clipMaskKey(clipPathId: string, parentKey?: string): string {
	const own = `clip:${clipPathId}`;
	return parentKey ? `${own}|${parentKey}` : own;
}

/** Cache key for the mask attached to an element via `ArtObject.mask`. */
export function objectMaskKey(ownerId: string): string {
	return `mask:${ownerId}`;
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

interface ClipMaskAtlasDeps extends GPUCoreResources {
	texturePool: TexturePool;
	uniformScope: UniformScope;
	maskBindGroupLayout: GPUBindGroupLayout;
	strokePipeline: GPURenderPipeline;
	dummyGradientBindGroup: GPUBindGroup;
	dummyMaskBindGroup: GPUBindGroup;
	getTransformsBindGroup: () => GPUBindGroup | null;
	getTransformIndex: (elementId: string) => number;
	/** Point the given elements' transform slots at a mask, so drawing them
	 *  samples it through the inline clip path. */
	writeMaskInfo: (masks: ReadonlyMap<string, GPUMaskInfo>) => void;
	renderClipShapeToMask: RenderClipShapeToMaskFn;
	renderElements: RenderElementsFn;
	/** How the element currently paints — fill, stroke, referenced pattern
	 *  revisions, nested children. Keys the cache of masks drawn with their
	 *  real appearance. */
	paintHash: (
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	) => string;
	viewportState: ViewportState;
	renderState: RenderState;
	/** Push (or with `replace`, swap) the viewport binding of the pass being
	 *  encoded; null pops back to the previous one. */
	setActiveBindGroup: (entry: UniformEntry | null, replace?: boolean) => void;
	deferDestroy: (texture: GPUTexture) => void;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

interface MaskCoverage {
	logicalWidth: number;
	logicalHeight: number;
	effectiveZoom: number;
	coverageBounds: BoundingBox;
	texWidth: number;
	texHeight: number;
}

/** A request that covers something this frame, with the coverage and the
 *  fingerprint it is baked or served at. */
interface PlannedMask {
	mask: MaskRenderRequest;
	coverage: MaskCoverage;
	fingerprint: string;
}

interface CachedMask {
	fingerprint: string;
	texture: TextureRef | null;
	entry: MaskEntry;
	atlasRect: MaskAtlasRect | null;
	/** Render closure of the mask's source elements at bake time. A tracked
	 *  document change intersecting it drops the entry (the fingerprint alone
	 *  cannot see an in-place geometry edit of a silhouette source). */
	dependencyIds: ReadonlySet<string>;
}

interface RenderedMask {
	entry: MaskEntry;
	texture: TextureRef | null;
	atlasRect: MaskAtlasRect | null;
	batchItem?: AtlasBatchItem;
}

/** A batch item and where it sits in the staging texture it is drawn into. */
interface PlacedBatchItem {
	item: AtlasBatchItem;
	x: number;
	y: number;
}

/** A mask that is drawn into its atlas rect together with others. */
interface AtlasBatchItem {
	mask: MaskRenderRequest;
	coverage: MaskCoverage;
	atlasRect: MaskAtlasRect;
	/** The enclosing clip's mask, which the sources are clipped by. */
	parent: MaskEntry | null;
}

/** Bakes so far across every atlas, which tags each bake's
 *  {@link MaskEntry.fingerprint}. Module-wide because an export atlas is
 *  recreated after idle while the bake caches its entries fed live on. */
let bakeCount = 0;

export class ClipMaskAtlas {
	private deps: ClipMaskAtlasDeps;
	private maskEntries = new Map<string, MaskEntry>();
	private maskCache = new Map<string, CachedMask>();
	private sampler: GPUSampler;
	private readonly atlasSize: number;
	private atlasAllocator: MaskAtlasAllocator;
	private atlasTexture: GPUTexture | null = null;
	private atlasTextureView: GPUTextureView | null = null;
	private atlasBindGroup: GPUBindGroup | null = null;
	private atlasClearTexture: GPUTexture | null = null;
	private readonly clock = new IdleClock();
	/** Last document frame that held a cached mask, or created the atlas. */
	private atlasLastUsed: UseStamp | null = null;
	private readonly atlasDescriptorBuffer: GPUBuffer;
	private readonly atlasDescriptors = new Uint32Array(
		MAX_MASK_ATLAS_ENTRIES * MASK_ATLAS_DESCRIPTOR_U32_COUNT,
	);
	private readonly freeAtlasDescriptorIndices: number[] = [];
	private nextAtlasDescriptorIndex = 0;
	private atlasDescriptorsDirty = false;
	/** Set for the duration of each preRender; see its parameter. */
	private sourceFilteredTextures: Map<string, FilteredTextureInfo> =
		EMPTY_FILTERED_TEXTURES;

	public constructor(deps: ClipMaskAtlasDeps) {
		this.deps = deps;
		this.atlasSize = Math.min(
			MASK_ATLAS_SIZE,
			deps.device.limits.maxTextureDimension2D,
		);
		this.atlasAllocator = new MaskAtlasAllocator(
			this.atlasSize,
			this.atlasSize,
		);
		this.atlasDescriptorBuffer = deps.device.createBuffer({
			label: "Clip Mask Atlas Descriptor Buffer",
			size: this.atlasDescriptors.byteLength,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		this.sampler = deps.device.createSampler({
			label: "Clip Mask Sampler",
			magFilter: "linear",
			minFilter: "linear",
		});
	}

	/**
	 * Look up a pre-rendered mask. Pass a key built by {@link clipMaskKey} or
	 * {@link objectMaskKey}.
	 */
	public getMaskEntry(key: string): MaskEntry | null {
		return this.maskEntries.get(key) ?? null;
	}

	/**
	 * Decide which of the frame's requests `preRender` has to draw. Nothing is
	 * drawn or released here, so the caller can prepare only what those masks
	 * need before it calls `preRender` with the plan.
	 */
	public planBake(
		requests: MaskRenderRequest[],
		elementsMap: Map<string, AnyArtObject>,
		/** World region the frame draws, which a mask's texture is cropped to.
		 *  On a viewport-driven frame that is the whole margined store, not the
		 *  visible viewport: an owner in the margin is drawn this frame, and a
		 *  mask cropped to the viewport would come out empty and be dropped.
		 *  Null disables the crop. */
		drawRegion: BoundingBox | null,
	): MaskBakePlan {
		// Deduplicate by key — several groups may share one clip path. Merge
		// bounds to the union so the mask covers every requester.
		const uniqueMasks = new Map<string, MaskRenderRequest>();
		for (const request of requests) {
			const existing = uniqueMasks.get(request.key);
			if (!existing) {
				uniqueMasks.set(request.key, { ...request });
				continue;
			}
			const b = existing.coverBounds;
			const e = request.coverBounds;
			const minX = Math.min(b.minX, e.minX);
			const minY = Math.min(b.minY, e.minY);
			const maxX = Math.max(b.maxX, e.maxX);
			const maxY = Math.max(b.maxY, e.maxY);
			existing.coverBounds = {
				minX,
				minY,
				maxX,
				maxY,
				width: maxX - minX,
				height: maxY - minY,
			};
		}

		const target = this.deps.viewportState.current;
		const zoom = target?.zoom ?? 1;
		const maxDim = this.deps.device.limits.maxTextureDimension2D;
		const masks: PlannedMask[] = [];
		const fingerprints = new Map<string, string>();
		const bakedKeys = new Set<string>();
		// A nested mask samples its parent's texture while it is drawn, so
		// parents come first. Keys nest as `own|parent|...`, so the separator
		// count is the nesting depth.
		for (const mask of Array.from(uniqueMasks.values()).sort(
			(a, b) => nestingDepth(a.key) - nestingDepth(b.key),
		)) {
			const coverage = computeMaskCoverage(
				mask.coverBounds,
				drawRegion,
				zoom,
				maxDim,
				target && target.rotation === 0
					? (bounds) =>
							snapBoundsToPixelGrid(
								bounds,
								target,
								this.deps.viewportState.width,
								this.deps.viewportState.height,
							)
					: undefined,
			);
			if (!coverage) continue;

			// A parent planned above carries the fingerprint it has once this
			// frame has baked it. One without coverage keeps its cached texture.
			const parentFingerprint = mask.parentKey
				? (fingerprints.get(mask.parentKey) ??
					this.maskCache.get(mask.parentKey)?.fingerprint)
				: undefined;
			const fingerprint = `${this.computeMaskFingerprint(
				mask,
				coverage.texWidth,
				coverage.texHeight,
				coverage.effectiveZoom,
				coverage.coverageBounds,
				elementsMap,
			)}${parentFingerprint ? `<${parentFingerprint}` : ""}`;
			fingerprints.set(mask.key, fingerprint);
			masks.push({ mask, coverage, fingerprint });
			if (this.maskCache.get(mask.key)?.fingerprint !== fingerprint) {
				bakedKeys.add(mask.key);
			}
		}

		return { requestedKeys: new Set(uniqueMasks.keys()), masks, bakedKeys };
	}

	/**
	 * Pre-render the planned masks: draw the ones `plan.bakedKeys` names and
	 * serve the rest from their cached textures.
	 *
	 * Must be called before the main render pass begins.  After this call,
	 * `getMaskEntry()` returns the bind group + bounds for each request.
	 */
	public preRender(
		encoder: GPUCommandEncoder,
		plan: MaskBakePlan,
		elementsMap: Map<string, AnyArtObject>,
		/** Filtered results for the sources of the masks being baked, so an
		 *  appearance that replaces an element's render (a 3D solid)
		 *  contributes its solid rather than the flat look it suppressed. */
		sourceFilteredTextures: Map<
			string,
			FilteredTextureInfo
		> = EMPTY_FILTERED_TEXTURES,
	): void {
		this.sourceFilteredTextures = sourceFilteredTextures;
		this.maskEntries.clear();

		if (plan.requestedKeys.size === 0) {
			// Keep cached textures alive — executeFilterPlans may have already
			// recorded commands referencing bind groups that point to these
			// textures earlier in the same encoder.  Releasing them now would
			// queue deferDestroy and the next frame's resetFrame() would destroy
			// them while the GPU is still processing this frame's submit.
			// Cached textures are cleaned up by invalidateAll() on document
			// change or by releaseStaleEntries when clipGroups become non-empty.
			return;
		}

		const savedBounds = this.deps.viewportState.bounds;
		// Batched masks wait here and are drawn a nesting depth at a time, after
		// the shallower masks they are clipped by.
		const pendingBatch: AtlasBatchItem[] = [];
		const flushBatch = () => {
			this.renderAtlasBatches(encoder, pendingBatch, elementsMap);
			pendingBatch.length = 0;
		};

		for (const [i, { mask, coverage, fingerprint }] of plan.masks.entries()) {
			const cached = this.maskCache.get(mask.key);
			if (cached && !plan.bakedKeys.has(mask.key)) {
				this.maskEntries.set(mask.key, cached.entry);
				continue;
			}
			// Nothing can be drawn without the transforms buffer. The mask is left
			// for a later frame, because one cached undrawn would be served as is.
			if (!this.deps.getTransformsBindGroup()) continue;

			if (cached) this.releaseCachedMask(mask.key, cached);

			const parent = mask.parentKey
				? (this.maskCache.get(mask.parentKey) ?? null)
				: null;
			const drawnIds = expandRenderFilter(
				new Set(mask.sources.map((s) => s.id)),
				elementsMap,
			);
			const rendered = this.renderMask(
				encoder,
				mask,
				i,
				elementsMap,
				coverage,
				`${fingerprint}#${++bakeCount}`,
				parent?.entry ?? null,
				drawnIds,
				flushBatch,
			);
			if (rendered) {
				if (rendered.batchItem) pendingBatch.push(rendered.batchItem);
				this.maskEntries.set(mask.key, rendered.entry);
				// A change to any enclosing clip path re-bakes the nested mask too.
				const dependencyIds = new Set(drawnIds);
				if (mask.dependencyRoots) {
					for (const id of expandRenderFilter(
						new Set(mask.dependencyRoots),
						elementsMap,
					)) {
						dependencyIds.add(id);
					}
				}
				for (const id of parent?.dependencyIds ?? []) dependencyIds.add(id);
				this.maskCache.set(mask.key, {
					fingerprint,
					texture: rendered.texture,
					entry: rendered.entry,
					atlasRect: rendered.atlasRect,
					dependencyIds,
				});
			}
		}

		flushBatch();
		this.deps.viewportState.bounds = savedBounds;
		this.flushAtlasDescriptors();
		this.releaseStaleEntries(plan.requestedKeys);
	}

	public invalidateAll(): void {
		for (const [key, cached] of this.maskCache) {
			this.releaseCachedMask(key, cached);
		}
		this.maskCache.clear();
		this.maskEntries.clear();
		this.atlasAllocator = new MaskAtlasAllocator(
			this.atlasSize,
			this.atlasSize,
		);
		this.freeAtlasDescriptorIndices.length = 0;
		this.nextAtlasDescriptorIndex = 0;
	}

	/**
	 * Drop only the masks whose source closure intersects a tracked document
	 * change. Unchanged masks keep their texture, their bind group and their
	 * entry fingerprint, so downstream caches keyed on them (the masked-bake
	 * hash) stay hot across content frames.
	 */
	public invalidateChanged(changedIds: ReadonlySet<string>): void {
		for (const [key, cached] of this.maskCache) {
			let hit = false;
			for (const id of changedIds) {
				if (cached.dependencyIds.has(id)) {
					hit = true;
					break;
				}
			}
			if (!hit) continue;
			this.releaseCachedMask(key, cached);
		}
	}

	/**
	 * Start a document frame: free the shared atlas once no cached mask has
	 * needed it for a while. Call before the frame encodes anything.
	 */
	public beginFrame(): void {
		this.clock.tick();
		if (this.maskCache.size > 0) {
			this.atlasLastUsed = this.clock.stamp();
			return;
		}
		if (
			this.atlasLastUsed &&
			this.clock.isExpired(this.atlasLastUsed, performance.now())
		) {
			this.releaseAtlas(this.deps.deferDestroy);
		}
	}

	/**
	 * Free the shared atlas when no cached mask holds a slot in it. With
	 * `minIdleFrames` 0, every cached mask is dropped first. Call between
	 * frames only.
	 */
	public trimIdle(minIdleFrames: number): void {
		if (minIdleFrames === 0) this.invalidateAll();
		if (this.maskCache.size > 0) return;
		this.releaseAtlas((texture) => texture.destroy());
	}

	public destroy(): void {
		this.invalidateAll();
		if (this.atlasTexture) this.deps.deferDestroy(this.atlasTexture);
		this.atlasTexture = null;
		this.atlasTextureView = null;
		this.atlasBindGroup = null;
		this.atlasClearTexture?.destroy();
		this.atlasClearTexture = null;
		this.atlasDescriptorBuffer.destroy();
	}

	private releaseStaleEntries(activeIds: ReadonlySet<string>): void {
		for (const [id, cached] of this.maskCache) {
			if (!activeIds.has(id)) {
				this.releaseCachedMask(id, cached);
			}
		}
	}

	private releaseAtlas(dispose: (texture: GPUTexture) => void): void {
		if (this.atlasTexture) dispose(this.atlasTexture);
		if (this.atlasClearTexture) dispose(this.atlasClearTexture);
		this.atlasTexture = null;
		this.atlasTextureView = null;
		this.atlasBindGroup = null;
		this.atlasClearTexture = null;
		this.atlasLastUsed = null;
	}

	private releaseCachedMask(key: string, cached: CachedMask): void {
		if (cached.texture) this.deps.deferDestroy(cached.texture.texture);
		if (cached.atlasRect) {
			this.atlasAllocator.release(cached.atlasRect);
			this.freeAtlasDescriptorIndices.push(cached.entry.layerIndex);
		}
		this.maskCache.delete(key);
		this.maskEntries.delete(key);
	}

	// -----------------------------------------------------------------------
	// Private
	// -----------------------------------------------------------------------

	private computeMaskFingerprint(
		mask: MaskRenderRequest,
		texWidth: number,
		texHeight: number,
		effectiveZoom: number,
		coverageBounds: BoundingBox,
		elementsMap: Map<string, AnyArtObject>,
	): string {
		const b = coverageBounds;
		// A silhouette is flat white whatever the source looks like, so only its
		// identity matters. An appearance mask is the source's actual paint, so
		// recolouring it — or editing the pattern def it samples — has to miss
		// the cache, or the mask keeps the look it had when first baked.
		const sources = mask.sources
			.map((s) =>
				mask.mode === "appearance"
					? `${s.id}@${this.deps.paintHash(s, elementsMap)}`
					: s.id,
			)
			.join(",");
		return `${mask.key}:${sources}:${texWidth}:${texHeight}:${Math.round(effectiveZoom * 1000)}:${Math.round(b.minX * 100)}:${Math.round(b.minY * 100)}:${Math.round(b.maxX * 100)}:${Math.round(b.maxY * 100)}`;
	}

	private renderMask(
		encoder: GPUCommandEncoder,
		mask: MaskRenderRequest,
		index: number,
		elementsMap: Map<string, AnyArtObject>,
		coverage: MaskCoverage,
		fingerprint: string,
		parent: MaskEntry | null,
		/** Every element drawing the sources draws. */
		drawnIds: ReadonlySet<string>,
		flushBatch: () => void,
	): RenderedMask | null {
		const { logicalWidth, logicalHeight, texWidth, texHeight } = coverage;

		let atlasRect =
			logicalWidth <= MAX_ATLASED_MASK_DIM &&
			logicalHeight <= MAX_ATLASED_MASK_DIM
				? this.atlasAllocator.allocate(logicalWidth, logicalHeight)
				: null;
		const atlasDescriptorIndex = atlasRect
			? this.allocateAtlasDescriptor(atlasRect)
			: null;
		if (atlasRect && atlasDescriptorIndex === null) {
			this.atlasAllocator.release(atlasRect);
			atlasRect = null;
		}
		if (
			atlasRect &&
			atlasDescriptorIndex !== null &&
			this.joinsBatch(mask, parent, drawnIds, elementsMap)
		) {
			const atlas = this.ensureAtlasResources();
			return {
				entry: {
					fingerprint,
					layerIndex: atlasDescriptorIndex,
					bounds: maskBoundsForCoverage(coverage),
					atlasRect,
					bindGroup: atlas.bindGroup,
					textureView: atlas.textureView,
				},
				texture: null,
				atlasRect,
				batchItem: { mask, coverage, atlasRect, parent },
			};
		}
		// This mask may be clipped by a silhouette that still waits in a batch.
		flushBatch();
		const maskTexture = atlasRect
			? this.deps.texturePool.acquireExact(
					logicalWidth,
					logicalHeight,
					this.deps.canvasFormat,
					1,
					GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
					`Clip Mask Staging [${index}] - ${mask.key}`,
				)
			: this.deps.device.createTexture({
					label: `Clip Mask [${index}] - ${mask.key}`,
					size: [texWidth, texHeight],
					format: this.deps.canvasFormat,
					usage:
						GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
				});
		const passEncoder = encoder.beginRenderPass({
			label: `Clip Mask Pass [${index}] - ${mask.key}`,
			colorAttachments: [
				{
					view: maskTexture.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});

		const entry = this.deps.uniformScope.acquire(
			maskViewport(coverage),
			logicalWidth,
			logicalHeight,
		);
		this.deps.setActiveBindGroup(entry);
		this.deps.viewportState.bounds = null;

		// Pipeline and bind groups — same layout as the main geometry passes.
		// Drawing the sources with the parent mask in their transform slots
		// clips them by it, so the texture holds the intersection.
		const inheritedMask = parent?.bindGroup ?? this.deps.dummyMaskBindGroup;
		if (parent) {
			this.deps.writeMaskInfo(
				new Map(mask.sources.map((source) => [source.id, parent])),
			);
		}
		passEncoder.setPipeline(this.deps.strokePipeline);
		passEncoder.setBindGroup(0, entry.bindGroup);
		passEncoder.setBindGroup(1, this.deps.getTransformsBindGroup()!);
		passEncoder.setBindGroup(2, this.deps.dummyGradientBindGroup);
		passEncoder.setBindGroup(3, inheritedMask);

		switch (mask.mode) {
			case "silhouette": {
				this.deps.renderState.currentMaskBindGroup = inheritedMask;
				for (const source of mask.sources) {
					this.deps.renderState.currentTransformIndex =
						this.deps.getTransformIndex(source.id);
					this.deps.renderClipShapeToMask(passEncoder, source, elementsMap);
				}
				this.unbindMaskForMaskPass();
				passEncoder.end();
				break;
			}
			case "appearance": {
				this.drawAppearance(passEncoder, mask, elementsMap).end();
				break;
			}
			default:
				neverReached(mask.mode, "unhandled mask render mode");
		}

		// Pop the viewport binding pushed by setActiveBindGroup above.
		this.deps.setActiveBindGroup(null);

		const maskBounds = maskBoundsForCoverage(coverage);

		if (atlasRect && atlasDescriptorIndex !== null) {
			const atlas = this.ensureAtlasResources();
			encoder.copyTextureToTexture(
				{ texture: maskTexture },
				{ texture: atlas.texture, origin: [atlasRect.x, atlasRect.y] },
				[atlasRect.width, atlasRect.height],
			);
			this.deps.texturePool.release(maskTexture);
			return {
				entry: {
					fingerprint,
					layerIndex: atlasDescriptorIndex,
					bounds: maskBounds,
					atlasRect,
					bindGroup: atlas.bindGroup,
					textureView: atlas.textureView,
				},
				texture: null,
				atlasRect,
			};
		}

		const textureView = maskTexture.createView();
		return {
			entry: {
				fingerprint,
				layerIndex: 0,
				bounds: maskBounds,
				bindGroup: this.deps.device.createBindGroup({
					label: `Clip Mask Bind Group [${index}]`,
					layout: this.deps.maskBindGroupLayout,
					entries: [
						{ binding: 0, resource: textureView },
						{ binding: 1, resource: this.sampler },
						{ binding: 2, resource: { buffer: this.atlasDescriptorBuffer } },
					],
				}),
				textureView,
			},
			texture: createBorrowedTextureRef(maskTexture, "mask-atlas"),
			atlasRect: null,
		};
	}

	/** Whether the mask is drawn in a batch with the others that fit the atlas. */
	private joinsBatch(
		mask: MaskRenderRequest,
		parent: MaskEntry | null,
		drawnIds: ReadonlySet<string>,
		elementsMap: Map<string, AnyArtObject>,
	): boolean {
		if (mask.mode === "silhouette") return true;
		// The appearance batch binds no parent mask.
		if (parent) return false;
		// A filtered result is blitted, and at a rect's offset in the staging
		// texture the blit lands a few samples one step away from where a
		// texture of the mask's own puts them.
		if (!drawnIds.isDisjointFrom(this.sourceFilteredTextures)) return false;
		// Content that is masked or clipped samples another mask while it is
		// drawn, and a batch writes its masks to the atlas only after it has
		// drawn all of them.
		return !drawnIds.values().some((id) => {
			const element = elementsMap.get(id);
			return (
				element?.mask != null ||
				(element?.type === "group" && element.clipPathId != null)
			);
		});
	}

	private ensureAtlasResources(): {
		texture: GPUTexture;
		textureView: GPUTextureView;
		bindGroup: GPUBindGroup;
	} {
		if (this.atlasTexture && this.atlasTextureView && this.atlasBindGroup) {
			return {
				texture: this.atlasTexture,
				textureView: this.atlasTextureView,
				bindGroup: this.atlasBindGroup,
			};
		}

		this.atlasTexture = this.deps.device.createTexture({
			label: "Clip Mask Shared Atlas",
			size: [this.atlasSize, this.atlasSize],
			format: this.deps.canvasFormat,
			usage:
				GPUTextureUsage.COPY_DST |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.RENDER_ATTACHMENT,
		});
		this.atlasTextureView = this.atlasTexture.createView();
		this.atlasLastUsed = this.clock.stamp();
		this.atlasBindGroup = this.deps.device.createBindGroup({
			label: "Clip Mask Shared Atlas Bind Group",
			layout: this.deps.maskBindGroupLayout,
			entries: [
				{ binding: 0, resource: this.atlasTextureView },
				{ binding: 1, resource: this.sampler },
				{ binding: 2, resource: { buffer: this.atlasDescriptorBuffer } },
			],
		});
		return {
			texture: this.atlasTexture,
			textureView: this.atlasTextureView,
			bindGroup: this.atlasBindGroup,
		};
	}

	/**
	 * Draw the waiting masks into the atlas, a nesting depth at a time.
	 * A depth's masks are clipped by masks of the depths before it, which the
	 * atlas holds by then.
	 */
	private renderAtlasBatches(
		encoder: GPUCommandEncoder,
		items: readonly AtlasBatchItem[],
		elementsMap: Map<string, AnyArtObject>,
	): void {
		if (items.length === 0) return;
		const byDepth = Map.groupBy(items, (item) => nestingDepth(item.mask.key));
		for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
			const batch = Map.groupBy(byDepth.get(depth)!, (item) => item.mask.mode);
			const silhouettes = batch.get("silhouette") ?? [];
			this.renderSilhouetteAtlasBatch(
				encoder,
				silhouettes.filter((item) => !item.parent),
				elementsMap,
			);
			this.renderNestedSilhouetteBatch(
				encoder,
				silhouettes.filter((item) => item.parent),
				elementsMap,
			);
			this.renderAppearanceBatch(
				encoder,
				batch.get("appearance") ?? [],
				elementsMap,
			);
		}
	}

	private renderSilhouetteAtlasBatch(
		encoder: GPUCommandEncoder,
		items: readonly AtlasBatchItem[],
		elementsMap: Map<string, AnyArtObject>,
	): void {
		if (items.length === 0) return;
		const atlas = this.ensureAtlasResources();
		const clearTexture = this.ensureAtlasClearTexture();
		for (const { atlasRect } of items) {
			encoder.copyTextureToTexture(
				{ texture: clearTexture },
				{ texture: atlas.texture, origin: [atlasRect.x, atlasRect.y] },
				[atlasRect.width, atlasRect.height],
			);
		}

		const transformsBindGroup = this.deps.getTransformsBindGroup();
		if (!transformsBindGroup) return;
		const pass = encoder.beginRenderPass({
			label: `Clip Mask Atlas Batch [${items.length}]`,
			colorAttachments: [
				{
					view: atlas.textureView,
					loadOp: "load",
					storeOp: "store",
				},
			],
		});
		pass.setPipeline(this.deps.strokePipeline);
		pass.setBindGroup(1, transformsBindGroup);
		pass.setBindGroup(2, this.deps.dummyGradientBindGroup);
		pass.setBindGroup(3, this.deps.dummyMaskBindGroup);
		this.unbindMaskForMaskPass();
		this.deps.viewportState.bounds = null;

		for (const { mask, coverage, atlasRect } of items) {
			this.drawSilhouetteAt(pass, mask, coverage, atlasRect, elementsMap);
		}

		pass.end();
	}

	/**
	 * Draw silhouettes that are clipped by a mask in the atlas. A pass cannot
	 * read the atlas while it draws into it, so they are drawn side by side
	 * into a staging texture in one pass and copied to their atlas rects.
	 */
	private renderNestedSilhouetteBatch(
		encoder: GPUCommandEncoder,
		items: readonly AtlasBatchItem[],
		elementsMap: Map<string, AnyArtObject>,
	): void {
		this.renderStagedBatch(
			encoder,
			items,
			"Clip Mask Nested Batch",
			(pass, placed, transformsBindGroup) => {
				pass.setPipeline(this.deps.strokePipeline);
				pass.setBindGroup(1, transformsBindGroup);
				pass.setBindGroup(2, this.deps.dummyGradientBindGroup);
				for (const { item, x, y } of placed) {
					const parent = item.parent!;
					// Drawing the sources with the parent mask in their transform
					// slots clips them by it, so the rect holds the intersection.
					this.deps.writeMaskInfo(
						new Map(item.mask.sources.map((source) => [source.id, parent])),
					);
					pass.setBindGroup(3, parent.bindGroup);
					this.deps.renderState.currentMaskBindGroup = parent.bindGroup;
					this.drawSilhouetteAt(
						pass,
						item.mask,
						item.coverage,
						{ ...item.atlasRect, x, y },
						elementsMap,
					);
				}
				this.unbindMaskForMaskPass();
				return pass;
			},
		);
	}

	/**
	 * Draw masks with their sources' real appearance. Drawing the sources can
	 * bind a mask that lives in the atlas, which a pass into the atlas could
	 * not read, so they go through a staging texture as well.
	 */
	private renderAppearanceBatch(
		encoder: GPUCommandEncoder,
		items: readonly AtlasBatchItem[],
		elementsMap: Map<string, AnyArtObject>,
	): void {
		this.renderStagedBatch(
			encoder,
			items,
			"Clip Mask Appearance Batch",
			(pass, placed, transformsBindGroup) => {
				let activePass = pass;
				for (const { item, x, y } of placed) {
					activePass.setPipeline(this.deps.strokePipeline);
					activePass.setBindGroup(1, transformsBindGroup);
					activePass.setBindGroup(2, this.deps.dummyGradientBindGroup);
					activePass.setBindGroup(3, this.deps.dummyMaskBindGroup);
					this.pushMaskViewport(activePass, item.coverage, {
						...item.atlasRect,
						x,
						y,
					});
					activePass = this.drawAppearance(activePass, item.mask, elementsMap);
					this.deps.setActiveBindGroup(null);
				}
				return activePass;
			},
		);
	}

	/**
	 * Lay the items out side by side in staging textures, let `drawPage` draw
	 * each texture's items into the pass opened on it, and copy every item to
	 * its atlas rect. `drawPage` returns the pass it left open.
	 */
	private renderStagedBatch(
		encoder: GPUCommandEncoder,
		items: readonly AtlasBatchItem[],
		label: string,
		drawPage: (
			pass: GPURenderPassEncoder,
			placed: readonly PlacedBatchItem[],
			transformsBindGroup: GPUBindGroup,
		) => GPURenderPassEncoder,
	): void {
		const transformsBindGroup = this.deps.getTransformsBindGroup();
		if (items.length === 0 || !transformsBindGroup) return;
		const atlas = this.ensureAtlasResources();
		for (const { height, placed } of packIntoShelves(items, this.atlasSize)) {
			const staging = this.deps.texturePool.acquireExact(
				this.atlasSize,
				height,
				this.deps.canvasFormat,
				1,
				GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
				`${label} Staging`,
			);
			const pass = encoder.beginRenderPass({
				label: `${label} [${placed.length}]`,
				colorAttachments: [
					{
						view: staging.createView(),
						clearValue: { r: 0, g: 0, b: 0, a: 0 },
						loadOp: "clear",
						storeOp: "store",
					},
				],
			});
			this.deps.viewportState.bounds = null;
			drawPage(pass, placed, transformsBindGroup).end();
			for (const { item, x, y } of placed) {
				encoder.copyTextureToTexture(
					{ texture: staging, origin: [x, y] },
					{
						texture: atlas.texture,
						origin: [item.atlasRect.x, item.atlasRect.y],
					},
					[item.atlasRect.width, item.atlasRect.height],
				);
			}
			this.deps.texturePool.release(staging);
		}
	}

	/** Draw a mask's sources into `rect` of the pass's target. */
	private drawSilhouetteAt(
		pass: GPURenderPassEncoder,
		mask: MaskRenderRequest,
		coverage: MaskCoverage,
		rect: MaskAtlasRect,
		elementsMap: Map<string, AnyArtObject>,
	): void {
		this.pushMaskViewport(pass, coverage, rect);
		for (const source of mask.sources) {
			this.deps.renderState.currentTransformIndex = this.deps.getTransformIndex(
				source.id,
			);
			this.deps.renderClipShapeToMask(pass, source, elementsMap);
		}
		this.deps.setActiveBindGroup(null);
	}

	/**
	 * Point the pass at `rect` of its target and push the viewport binding
	 * that maps the mask's coverage onto it. The caller pops the binding once
	 * it has drawn the mask.
	 */
	private pushMaskViewport(
		pass: GPURenderPassEncoder,
		coverage: MaskCoverage,
		rect: MaskAtlasRect,
	): void {
		pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
		pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
		const entry = this.deps.uniformScope.acquire(
			maskViewport(coverage),
			coverage.logicalWidth,
			coverage.logicalHeight,
		);
		this.deps.setActiveBindGroup(entry);
		pass.setBindGroup(0, entry.bindGroup);
	}

	/**
	 * Draw a mask's sources as they really look, so gradients and partial
	 * opacity carry into the mask's luminance, and return the pass left open.
	 * No composite context is supplied, so blend modes within the mask content
	 * are ignored: what a mask needs is the shape's coverage, not how its
	 * parts would have blended against the document underneath.
	 */
	private drawAppearance(
		pass: GPURenderPassEncoder,
		mask: MaskRenderRequest,
		elementsMap: Map<string, AnyArtObject>,
	): GPURenderPassEncoder {
		return this.deps.renderElements(
			pass,
			mask.sources,
			this.sourceFilteredTextures,
			elementsMap,
			1.0,
			null,
			undefined,
			"offscreen",
		);
	}

	/**
	 * Point renderState at the dummy mask before a mask pass draws its sources.
	 * Element renderers rebind BG3 from renderState.currentMaskBindGroup, which
	 * still holds the last main-pass mask. When that mask lives in the shared
	 * atlas and the atlas is the pass's color attachment, rebinding it makes
	 * WebGPU reject the whole command buffer.
	 */
	private unbindMaskForMaskPass(): void {
		this.deps.renderState.currentMaskBindGroup = this.deps.dummyMaskBindGroup;
	}

	private ensureAtlasClearTexture(): GPUTexture {
		this.atlasClearTexture ??= this.deps.device.createTexture({
			label: "Clip Mask Atlas Clear Texture",
			size: [MAX_ATLASED_MASK_DIM, MAX_ATLASED_MASK_DIM],
			format: this.deps.canvasFormat,
			usage: GPUTextureUsage.COPY_SRC,
		});
		return this.atlasClearTexture;
	}

	private allocateAtlasDescriptor(rect: MaskAtlasRect): number | null {
		const index =
			this.freeAtlasDescriptorIndices.pop() ?? this.nextAtlasDescriptorIndex++;
		if (index >= MAX_MASK_ATLAS_ENTRIES) {
			this.nextAtlasDescriptorIndex = MAX_MASK_ATLAS_ENTRIES;
			return null;
		}

		const offset = index * MASK_ATLAS_DESCRIPTOR_U32_COUNT;
		this.atlasDescriptors[offset] = rect.x;
		this.atlasDescriptors[offset + 1] = rect.y;
		this.atlasDescriptors[offset + 2] = rect.width;
		this.atlasDescriptors[offset + 3] = rect.height;
		this.atlasDescriptorsDirty = true;
		return index;
	}

	private flushAtlasDescriptors(): void {
		if (!this.atlasDescriptorsDirty) return;
		this.deps.device.queue.writeBuffer(
			this.atlasDescriptorBuffer,
			0,
			this.atlasDescriptors,
			0,
			this.nextAtlasDescriptorIndex *
				MASK_ATLAS_DESCRIPTOR_U32_COUNT *
				Uint32Array.BYTES_PER_ELEMENT,
		);
		this.atlasDescriptorsDirty = false;
	}
}

/**
 * A mask is sampled at the size it appears on screen, so it is drawn at the
 * viewport zoom. R is for kernels — a mask has none, and baking one at a
 * fixed scale only costs its edge the resolution the screen is showing it
 * at. Growth is bounded by shrinking what the texture covers instead.
 */
export function computeMaskCoverage(
	maskBounds: BoundingBox,
	renderTargetCoverage: BoundingBox | null,
	zoom: number,
	maxDim: number,
	/** Grows bounds outward to the pixel grid of what the mask is drawn into.
	 *  A mask on that grid at the same zoom has the edge coverage of a path
	 *  drawn straight into the target; off it, the sampler blends neighbouring
	 *  texels and whatever lies beneath the masked element shows at the edge. */
	snapToTargetGrid?: (bounds: BoundingBox) => BoundingBox,
): MaskCoverage | null {
	const cropped = renderTargetCoverage
		? boundsIntersectionBox(maskBounds, renderTargetCoverage)
		: maskBounds;
	if (!cropped || cropped.width <= 0 || cropped.height <= 0) {
		return null;
	}
	const fitsAtZoom =
		cropped.width * zoom <= maxDim && cropped.height * zoom <= maxDim;
	const coverageBounds =
		snapToTargetGrid && fitsAtZoom ? snapToTargetGrid(cropped) : cropped;

	const effectiveZoom = Math.min(
		zoom,
		maxDim / coverageBounds.width,
		maxDim / coverageBounds.height,
	);
	if (!Number.isFinite(effectiveZoom) || effectiveZoom <= 0) return null;

	// Snapped bounds are a whole number of texels up to rounding error, which
	// must not add one.
	const logicalWidth = Math.min(
		Math.ceil(coverageBounds.width * effectiveZoom - 1e-6),
		maxDim,
	);
	const logicalHeight = Math.min(
		Math.ceil(coverageBounds.height * effectiveZoom - 1e-6),
		maxDim,
	);
	if (logicalWidth <= 0 || logicalHeight <= 0) return null;

	return {
		logicalWidth,
		logicalHeight,
		effectiveZoom,
		coverageBounds,
		// The sampler maps the mask's bounds onto the whole texture, so it holds
		// exactly the texels that were drawn.
		texWidth: logicalWidth,
		texHeight: logicalHeight,
	};
}

/** The viewport that maps a mask's coverage onto its whole texture. */
function maskViewport(coverage: MaskCoverage): Viewport {
	const { minX, minY, maxX, maxY } = coverage.coverageBounds;
	return {
		x: (minX + maxX) / 2,
		y: (minY + maxY) / 2,
		zoom: coverage.effectiveZoom,
		rotation: 0,
	};
}

/** Nesting depth encoded in a mask key — see clipMaskKey. */
function nestingDepth(key: string): number {
	return key.split("|").length;
}

/**
 * Lay the items' atlas rects out in rows of `width`, cut into textures no
 * taller than `width`. Each texture's height is a multiple of
 * MAX_ATLASED_MASK_DIM so that batches of a similar size reuse one.
 */
function packIntoShelves(
	items: readonly AtlasBatchItem[],
	width: number,
): Array<{ height: number; placed: PlacedBatchItem[] }> {
	const pages: ReturnType<typeof packIntoShelves> = [];
	let placed: (typeof pages)[number]["placed"] = [];
	let x = 0;
	let y = 0;
	let rowHeight = 0;
	const closePage = () => {
		if (placed.length === 0) return;
		pages.push({
			height:
				Math.ceil((y + rowHeight) / MAX_ATLASED_MASK_DIM) *
				MAX_ATLASED_MASK_DIM,
			placed,
		});
		placed = [];
		x = 0;
		y = 0;
		rowHeight = 0;
	};
	for (const item of items) {
		const { width: w, height: h } = item.atlasRect;
		if (x + w > width) {
			x = 0;
			y += rowHeight;
			rowHeight = 0;
		}
		if (y + h > width) closePage();
		placed.push({ item, x, y });
		x += w;
		rowHeight = Math.max(rowHeight, h);
	}
	closePage();
	return pages;
}

/** Mask sources are drawn straight from their geometry, never from a filter cache. */
const EMPTY_FILTERED_TEXTURES: Map<string, FilteredTextureInfo> = new Map();

const MASK_ATLAS_SIZE = 4096;
const MAX_ATLASED_MASK_DIM = 256;
const MAX_MASK_ATLAS_ENTRIES = 16_384;
const MASK_ATLAS_DESCRIPTOR_U32_COUNT = 4;

function maskBoundsForCoverage(coverage: MaskCoverage): BoundingBox {
	const centerX =
		(coverage.coverageBounds.minX + coverage.coverageBounds.maxX) / 2;
	const centerY =
		(coverage.coverageBounds.minY + coverage.coverageBounds.maxY) / 2;
	const halfW = coverage.logicalWidth / (2 * coverage.effectiveZoom);
	const halfH = coverage.logicalHeight / (2 * coverage.effectiveZoom);
	return {
		minX: centerX - halfW,
		minY: centerY - halfH,
		maxX: centerX + halfW,
		maxY: centerY + halfH,
		width: halfW * 2,
		height: halfH * 2,
	};
}

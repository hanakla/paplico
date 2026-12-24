import { localAppearances } from "../../../document/appearancePresets";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { createIdentityTransform } from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type Filter,
	isFilterEnabled,
	type Path,
	type Solid3DBaseParams,
	type TextElement,
	type Viewport,
} from "../../../schema";
import {
	expandBounds,
	type WorldBBox,
} from "../../../utils/geometry/primitives/box";
import type { MeshLitPass } from "../../canvas/00_gpu/MeshLitPass";
import {
	createBorrowedTextureRef,
	type RasterizedRenderSurface,
} from "../../canvas/00_gpu/RenderSurface";
import type { TexturePool } from "../../canvas/00_gpu/TexturePool";
import {
	type AppearanceCache,
	type AppearanceCacheEntry,
	instanceAppearanceUid,
} from "../../canvas/01_caches/AppearanceCache";
import type { ImageLoadState } from "../../canvas/01_caches/ImageTextureStore";
import type { BlitLayer } from "../../canvas/CanvasLayerTypes";
import type {
	BackdropEffectCoordinator,
	BackdropEffectRequest,
} from "../../canvas/pipeline/BackdropEffectCoordinator";
import type {
	BackdropEffectDriver,
	FilterGeometryContext,
	FilterRenderer,
	UnderlayResult,
} from "../../canvas/pipeline/FilterRenderer";
import {
	concatResults,
	memoizeByIdentity,
} from "../../canvas/pipeline/memoizeByIdentity";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import {
	type ExtrudeFrameEntry,
	type ExtrudeMeshBaker,
	type ExtrudeOutline,
	extrudeNeedsBackdrop,
	type ScopedAppearanceCache,
} from "./ExtrudeMeshBaker";
import type { RefractionCompositor } from "./RefractionCompositor";
import {
	acquireGlassTextures,
	buildGlassUnderlays,
	composeSolidRefraction,
	createSolidSurface,
	createViewSurface,
	getSolidWorldBounds,
	splitFiltersAfterGlass,
	unionSolidWorldBounds,
} from "./solidCompositing";
import { collectBlendExtrudeInstances } from "./solidOutline";

interface ExtrudeRendererDeps {
	device: GPUDevice;
	texturePool: TexturePool;
	/** Engine appearance cache (RenderCacheManager.appearance). */
	appearanceCache: AppearanceCache;
	filterRenderer: FilterRenderer;
	/** The 3D solid processor this driver serves ("extrude3d" / "revolve3d") —
	 *  each handler owns one driver per canvas, scoped to its own appearances. */
	processor: string;
	/** Child → parent group mapping (from ViewportManager). */
	getParentGroupMap: () => ReadonlyMap<string, string>;
	/** CompoundPath resolver used by group flattening (RenderCacheManager.compoundPath). */
	compoundPathCache: CompoundPathCache;
	/**
	 * Rasterize an element (a fill-only temp path, or a temp group wrapping
	 * the real children) into an offscreen texture covering `textureBounds`.
	 * Generic OffscreenPresenter method — the extrude renderer only supplies
	 * the temp element it wants baked.
	 */
	renderElementToTexture: (
		encoder: GPUCommandEncoder,
		element: AnyArtObject,
		textureBounds: WorldBBox,
		elementsMap: Map<string, AnyArtObject> | undefined,
		rasterScale: number,
	) => RasterizedRenderSurface | null;
	/**
	 * Resolve a pattern def to its tiled GPU texture (one seamless tile) and
	 * world-unit tile size. Used for the material surface pattern. Null when the
	 * def is missing/cold. From CanvasLayer.resolvePatternTexture.
	 */
	resolvePatternTexture: (defId: string) => {
		texture: GPUTexture;
		tileWorldSize: { width: number; height: number };
		revision: number | string;
	} | null;
	/** Synchronous glyph-outline cache lookup for a Text element; null on a
	 *  cache miss. From CanvasLayer.resolveTextOutline. */
	resolveTextOutline: (
		element: TextElement,
	) => { paths: Path[]; localBounds: BoundingBox } | null;
	/** Fire-and-forget: warm the glyph-outline cache for a later frame. */
	requestTextOutline: (element: TextElement) => void;
	/** How much of an image resource is loaded. */
	imageLoadState: (resourceUid: string, elementId?: string) => ImageLoadState;
	/** Shared lit-mesh pass + baker (owned by the handler, injected here). */
	meshPass: MeshLitPass;
	baker: ExtrudeMeshBaker;
	/** Composite-time glass refraction (warps the backdrop under the solid). */
	refractionCompositor: RefractionCompositor;
	/** Shared backdrop capture/pyramid service (owned by the CanvasLayer). */
	backdropEffectCoordinator: BackdropEffectCoordinator;
	/** Defer a frame-local texture's destruction to a GPU-safe point. */
	deferDestroy: (texture: GPUTexture) => void;
}

/**
 * Glass-extrude pre-pass driver. For every *glass* (backdrop-warping)
 * extrude3d appearance it runs the shared ExtrudeMeshBaker before the main
 * pass, producing frame-local refraction entries the compositor later warps
 * at the element's z-order. Opaque extrudes do NOT go through here — they
 * render via Extrude3DFilterHandler.postProcess. (This module also exports the
 * outline/projection helpers both paths share.) Frame textures return to the
 * TexturePool after the frame.
 */
export class ExtrudeAppearanceRenderer implements BackdropEffectDriver {
	public readonly composesOverResolvedBackdrop = true;
	/** This frame's baked glass solids grouped by element id. A plain
	 *  path/group/text keeps one entry; an all-glass blend keeps one per
	 *  interpolated instance (key + intermediate), composited in that order. */
	private readonly elementEntries = new Map<string, ExtrudeFrameEntry[]>();
	/** The visible elements with an enabled solid appearance. Elements absorbed
	 *  as blend keys never render standalone — the blend renders them, so a
	 *  glass key listed here would bake twice and double-stack. */
	private readonly solidElementsOf = memoizeByIdentity(
		(elementsMap: Map<string, AnyArtObject>) => {
			const elements = [...elementsMap.values()];
			const blendMemberIds = new Set(
				elements.flatMap((element) =>
					element.type === "blend" ? element.objectIds : [],
				),
			);
			return elements.filter(
				(element) =>
					element.visible !== false &&
					hasEnabledSolidAppearance(element, this.deps.processor) &&
					!blendMemberIds.has(element.id),
			);
		},
		concatResults,
	);
	private frameTextures: GPUTexture[] = [];
	/** Glass entries already composited inline at their z-order this frame, so
	 *  flushRemaining doesn't compose them again. */
	private readonly inlineComposedRefractions = new Set<ExtrudeFrameEntry>();
	/** This frame's backdrop request per glass entry — the same object handed
	 *  to the coordinator's planFrame, so acquireSample can match it. */
	private readonly frameRequests = new Map<
		ExtrudeFrameEntry,
		BackdropEffectRequest
	>();
	/** Coverage-driven underlays (drop shadows) per element: the layers to draw
	 *  under the glass composite — cache-owned textures, never released per
	 *  frame — plus any filter that declined to produce one and must therefore
	 *  fall back to the ordinary post-composite chain. */
	private readonly elementUnderlays = new Map<
		string,
		{ layers: UnderlayResult[]; fallbackFilters: Filter[] }
	>();
	/** Appearance uids each element's underlays were last cached under, so a
	 *  frame that stops producing one releases its texture. Spans frames — do
	 *  NOT clear it per frame. */
	private readonly underlayUids = new Map<string, Set<string>>();

	public constructor(private readonly deps: ExtrudeRendererDeps) {}

	/** Reset per-frame compositor pools and inline-composed tracking. */
	public beginFrame(): void {
		this.deps.refractionCompositor.beginFrame();
		this.inlineComposedRefractions.clear();
		this.frameRequests.clear();
		this.elementUnderlays.clear();
	}

	/**
	 * Encode a glass-refraction pre-pass for every visible element carrying an
	 * enabled *glass* extrude3d appearance (bakeAppearance(glassOnly=true)
	 * skips opaque ones — those go through postProcess). Call before the main
	 * pass, on the same encoder. `elementsMap` must be the override-merged
	 * frame view so tool drag previews and ancestor group transforms show.
	 *
	 * `backdropScale` is the backdrop capture's texels per world px (device
	 * pixels per world px for the on-screen canvas, the export raster scale
	 * when exporting). Glass blur is authored in world px, so this is what
	 * turns it into the capture-texel sigma the coordinator plans against.
	 */
	public prepareFrame(
		encoder: GPUCommandEncoder,
		elementsMap: Map<string, AnyArtObject>,
		dpiScale: number,
		backdropScale: number,
		profiler?: GPUTimingProfiler | null,
		draws?: (elementId: string) => boolean,
	): void {
		// Every element the driver considered this frame, entries or not. The
		// underlay sync below walks THIS, not elementEntries: an element that
		// stopped producing glass still has to release the shadow it cached.
		const scanned: AnyArtObject[] = [];
		for (const element of this.solidElementsOf(elementsMap)) {
			// No layer composes a solid it does not draw at its z-order, so
			// flushRemaining would paint it over the frame.
			if (draws && !draws(element.id)) continue;
			scanned.push(element);
			// A blend with any glass instance bakes one solid per interpolated
			// instance so each carries its own depth/rotation/material (opaque
			// instances composite as zero-warp solids); plain elements — and a
			// blend whose instances don't resolve — bake one combined solid.
			if (
				element.type === "blend" &&
				this.prepareBlendInstances(
					encoder,
					element,
					elementsMap,
					dpiScale,
					profiler,
				)
			) {
				continue;
			}
			this.prepareSingleSolid(
				encoder,
				element,
				elementsMap,
				dpiScale,
				profiler,
			);
		}

		// Declare every glass entry's backdrop need up front so the coordinator
		// can batch compatible captures into one shared pyramid. The request
		// objects are keyed per entry — refractOne passes the same reference
		// back to acquireSample.
		for (const element of scanned) {
			const glassEntries = (this.elementEntries.get(element.id) ?? []).filter(
				(
					entry,
				): entry is ExtrudeFrameEntry & {
					refraction: NonNullable<ExtrudeFrameEntry["refraction"]>;
				} => entry.refraction !== undefined,
			);
			// Coverage-driven downstream filters (drop shadow) build their own
			// cached, world-placed texture from the solid's alpha before the
			// capture is planned — they neither read the backdrop nor need it
			// captured over their spread, so they stay out of the expansion.
			// Runs even with no glass entries left: that transition (glass turned
			// opaque, a blend emptied) is exactly when the cached shadows have to
			// be released.
			this.syncUnderlays(encoder, element, glassEntries, dpiScale, profiler);
			if (glassEntries.length === 0) continue;
			const bounds = unionSolidWorldBounds(glassEntries);
			const downstreamFilters = this.getDownstreamFilters(element).chained;
			const downstreamExpansion =
				downstreamFilters.length === 0
					? 0
					: this.deps.filterRenderer.calculateExpansion(downstreamFilters, {
							width: bounds.width,
							height: bounds.height,
						});
			const request: BackdropEffectRequest = {
				bounds: expandBounds(bounds, downstreamExpansion),
				blurSigma:
					Math.max(...glassEntries.map((entry) => entry.refraction.blurWorld)) *
					backdropScale,
			};
			for (const entry of glassEntries) this.frameRequests.set(entry, request);
		}
		// An element can also leave this driver's sight entirely — deleted, or
		// its 3D appearance removed or disabled — which the per-element sync
		// above can no longer reach. One the filter merely leaves out keeps its
		// shadows: an export's front object or a hidden layer's content draws
		// again later, and dropping them would only make that frame rebuild them.
		const scannedIds = new Set(scanned.map((element) => element.id));
		for (const elementId of [...this.underlayUids.keys()]) {
			if (scannedIds.has(elementId)) continue;
			if (draws && !draws(elementId) && elementsMap.has(elementId)) {
				continue;
			}
			this.releaseUnusedUnderlays(elementId, new Set());
		}
		this.deps.backdropEffectCoordinator.planFrame([
			...new Set(this.frameRequests.values()),
		]);
	}

	/**
	 * Bake one combined glass solid for an element (one entry per enabled
	 * extrude3d appearance). Used for plain elements and for blends not rendered
	 * per-instance (mixed glass/opaque). Opaque appearances are skipped by
	 * bakeAppearance(glassOnly=true) — they render via the postProcess path.
	 */
	private prepareSingleSolid(
		encoder: GPUCommandEncoder,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		dpiScale: number,
		profiler?: GPUTimingProfiler | null,
	): void {
		const { meshPass, baker } = this.deps;
		const apps = localAppearances(element.filters).filter(
			(f) => f.processor === this.deps.processor && isFilterEnabled(f),
		);
		const geom = this.geometryContext(element, elementsMap);
		const outline = baker.buildOutline(geom);
		if (!outline) return;
		const cache = this.scopedCache(element.id);
		for (const app of apps) {
			const entry = baker.bakeAppearance(
				encoder,
				meshPass,
				app,
				outline,
				geom,
				cache,
				dpiScale,
				this.frameTextures,
				// Opaque extrudes render via the postProcess path; skip them.
				true,
				// Cache this appearance's bake output across frames (glass only —
				// backdrop compositing stays live per-frame regardless via
				// refractOne, so caching the backdrop-independent bake can't go
				// stale). bakeAppearance owns pushing into `sink`
				// (=this.frameTextures) for whatever it newly creates or replaces;
				// a cache-hit texture must NOT be pushed here, since releasing it
				// this frame would let some unrelated bake grab the same texture
				// from the pool while this entry still points to it.
				true,
				false,
				profiler,
			);
			if (entry) this.addFrameEntry(element.id, entry);
		}
	}

	/**
	 * Bake one solid per interpolated blend instance (key + intermediate), each
	 * at its own depth/rotation and its own interpolated material — the
	 * glass-driver analogue of Extrude3DFilterHandler.bakeBlendInstances (opaque
	 * path). Taken whenever ANY instance is glass: non-distorting instances of a
	 * mixed blend bake with a forced normal MRT and composite as zero-warp
	 * solids through the same backdrop path, so every instance keeps its own
	 * (interpolated) material and the flat blend paint order. Returns false
	 * (caller falls back to the single combined-outline solid) only when no
	 * instance resolves.
	 */
	private prepareBlendInstances(
		encoder: GPUCommandEncoder,
		blend: BlendObject,
		elementsMap: Map<string, AnyArtObject>,
		dpiScale: number,
		profiler?: GPUTimingProfiler | null,
	): boolean {
		const { meshPass, baker, filterRenderer, processor } = this.deps;
		const glassApp = localAppearances(blend.filters).find(
			(f) =>
				f.processor === processor &&
				isFilterEnabled(f) &&
				extrudeNeedsBackdrop(
					(f.paramData.params as Solid3DBaseParams).material,
				),
		);
		if (!glassApp) return false;
		const instances = collectBlendExtrudeInstances(
			blend,
			elementsMap,
			filterRenderer,
			processor,
		);
		if (instances.length === 0) return false;
		const cache = this.scopedCache(blend.id);
		// Lowering the blend's step count leaves the dropped instances' bakes in
		// the cache — nothing asks for their uid again, and stale-entry pruning
		// only looks at whether the BLEND still exists.
		cache.pruneInstances?.(glassApp.uid, instances.length);
		const baseGeom = this.geometryContext(blend, elementsMap);
		instances.forEach((instance, i) => {
			// Synthetic per-instance path: its own flat fill/stroke (no extrude3d)
			// bakes this instance's albedo; the mesh outline/params come from the
			// instance itself (already world-folded, so worldSpace: true).
			const tempPath: Path = {
				type: "path",
				id: `${blend.id}:instance-${i}`,
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				segments: instance.flatSegments,
				filters: instance.filters,
			};
			const geom: FilterGeometryContext = { ...baseGeom, element: tempPath };
			const outline: ExtrudeOutline = {
				segments: instance.segments,
				flatSegments: instance.flatSegments,
				worldSpace: true,
			};
			const instanceFilter: Filter = {
				...glassApp,
				uid: instanceAppearanceUid(glassApp.uid, i),
				paramData: { ...glassApp.paramData, params: instance.params },
			};
			const entry = baker.bakeAppearance(
				encoder,
				meshPass,
				instanceFilter,
				outline,
				geom,
				cache,
				dpiScale,
				this.frameTextures,
				// Not glassOnly: opaque instances of a mixed blend bake too, with a
				// forced normal MRT so they composite (zero-warp) through the same
				// backdrop path in paint order.
				false,
				true,
				true,
				profiler,
			);
			if (entry) this.addFrameEntry(blend.id, entry);
		});
		return true;
	}

	/** Assemble the geometry context the baker needs from the element + deps. */
	private geometryContext(
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): FilterGeometryContext {
		return {
			element,
			elementsMap,
			compoundPathCache: this.deps.compoundPathCache,
			getParentGroupMap: this.deps.getParentGroupMap,
			resolvePatternTexture: this.deps.resolvePatternTexture,
			renderElementToTexture: this.deps.renderElementToTexture,
			texturePool: this.deps.texturePool,
			resolveTextOutline: this.deps.resolveTextOutline,
			requestTextOutline: this.deps.requestTextOutline,
			imageLoadState: this.deps.imageLoadState,
		};
	}

	/** The engine AppearanceCache pre-bound to one element's id. */
	private scopedCache(elementId: string): ScopedAppearanceCache {
		const cache = this.deps.appearanceCache;
		return {
			get: (uid) => cache.get(elementId, uid),
			set: (uid, entry) => cache.set(elementId, uid, entry),
			pruneInstances: (baseUid, liveCount) =>
				cache.pruneInstances(elementId, baseUid, liveCount),
		};
	}

	/** Record one baked glass solid under its owning element id (blend instances
	 *  accumulate in emit order). */
	private addFrameEntry(elementId: string, entry: ExtrudeFrameEntry): void {
		let list = this.elementEntries.get(elementId);
		if (!list) {
			list = [];
			this.elementEntries.set(elementId, list);
		}
		list.push(entry);
	}

	/** This frame's baked glass solids for one element (empty when none). A
	 *  plain path/group/text keeps one; an all-glass blend keeps one per
	 *  interpolated instance, in emit (paint) order. */
	public getFrameEntries(elementId: string): ExtrudeFrameEntry[] {
		return this.elementEntries.get(elementId) ?? [];
	}

	/**
	 * Forget this frame's entries for the given elements.
	 *
	 * Baking is a side effect of drawing, and some draws are not part of the
	 * document — rendering mask content into the mask atlas bakes its solids
	 * just like a normal draw would. Left in place, `flushRemaining` would then
	 * composite them onto the canvas at frame end, so a 3D solid used purely as
	 * a mask would also appear as an object.
	 */
	public discardFrameEntries(elementIds: ReadonlySet<string>): void {
		for (const id of elementIds) {
			this.elementEntries.delete(id);
			this.elementUnderlays.delete(id);
		}
	}

	/**
	 * The element's baked glass solids as plain blit layers: the lit surface,
	 * with the refraction dropped.
	 *
	 * Refraction reads the document composited so far, and a mask is built
	 * before the thing it masks is drawn, so that input does not exist yet. Nor
	 * would it help: a mask uses luminance only, so refracted background would
	 * open the mask where the background happens to be bright — driving it by
	 * something that has nothing to do with the shape. The lit surface is
	 * backdrop-independent and is the coverage a mask is asking for.
	 */
	public backdropFreeLayers(element: AnyArtObject): BlitLayer[] {
		return this.findGlassRefractionEntries(element).map((entry) =>
			createSolidSurface(entry, entry.texture, entry.uvRect),
		);
	}

	/** Frame entries carrying glass distortion (composited post-pass). */
	private getRefractionEntries(): ExtrudeFrameEntry[] {
		const result: ExtrudeFrameEntry[] = [];
		for (const list of this.elementEntries.values()) {
			for (const entry of list) if (entry.refraction) result.push(entry);
		}
		return result;
	}

	/** Return the frame's textures to the pool. Call after the frame's passes.
	 *  The underlay layers are dropped alongside the entries they came from,
	 *  but never released — their textures belong to the appearance cache. */
	public releaseFrame(release: (texture: GPUTexture) => void): void {
		for (const texture of this.frameTextures) release(texture);
		this.frameTextures = [];
		this.elementEntries.clear();
		this.elementUnderlays.clear();
	}

	/** Union each of the element's baked solids' projected bounds via `union`
	 *  (for viewport culling). No-op when the element has no baked solids. */
	public unionSolidBounds(
		element: AnyArtObject,
		union: (b: {
			minX: number;
			minY: number;
			maxX: number;
			maxY: number;
		}) => void,
	): void {
		for (const entry of this.getFrameEntries(element.id)) {
			union(getSolidWorldBounds(entry));
		}
	}

	/** Whether the element has a glass extrude to composite inline at its
	 *  z-order (the caller ends its pass and calls composeInline). */
	public hasInlineComposite(element: AnyArtObject): boolean {
		return this.findGlassRefractionEntries(element).length > 0;
	}

	public getInlineCompositeIds(): string[] {
		return [...this.elementEntries]
			.filter(([, entries]) => entries.some((entry) => entry.refraction))
			.map(([id]) => id);
	}

	/** Refraction reads anywhere in the region this frame captures for the
	 *  element: its solids' bounds plus the margin of the filters after them. */
	public getBackdropFootprint(element: AnyArtObject): number {
		const [entry] = this.findGlassRefractionEntries(element);
		const region = entry && this.frameRequests.get(entry)?.bounds;
		return region ? Math.hypot(region.width, region.height) : 0;
	}

	/**
	 * Compose the element's glass extrude(s) over `targetTexture` at its z-order,
	 * and mark them so flushRemaining skips them. A blend contributes one entry
	 * per interpolated instance, composited in emit (paint) order so overlapping
	 * instances refract through each other correctly. The caller must have ended
	 * its active render pass first (refractOne opens its own).
	 */
	public composeInline(
		element: AnyArtObject,
		encoder: GPUCommandEncoder,
		targetTexture: GPUTexture,
		viewport: Viewport,
		width: number,
		height: number,
		profiler?: GPUTimingProfiler | null,
		renderToSeparateTexture = false,
	): BlitLayer | void {
		const entries = this.findGlassRefractionEntries(element);
		const prepared = this.elementUnderlays.get(element.id);
		const underlays = prepared?.layers ?? [];
		const downstreamFilters = [
			...(prepared?.fallbackFilters ?? []),
			...this.getDownstreamFilters(element).chained,
		];
		// Composing straight onto the target is cheaper, but leaves the caller
		// nothing to post-process: the pixels are already on the canvas by the
		// time it gets control back. An underlay needs the same room — it goes
		// UNDER the glass, and on the canvas the glass is already final.
		if (
			downstreamFilters.length === 0 &&
			underlays.length === 0 &&
			!renderToSeparateTexture
		) {
			for (const entry of entries) {
				this.refractOne(
					entry,
					encoder,
					targetTexture,
					targetTexture.createView(),
					true,
					viewport,
					width,
					height,
					profiler,
				);
				this.inlineComposedRefractions.add(entry);
			}
			return;
		}

		const { color: filteredGlass, coverage: glassCoverage } =
			acquireGlassTextures(
				this.deps.texturePool,
				width,
				height,
				targetTexture.format,
			);
		this.frameTextures.push(filteredGlass, glassCoverage);
		// Multi-entry batches compose against a private copy of the canvas so
		// a later instance refracts the earlier ones (refractOne's noteDraw
		// makes the coordinator recapture between entries, exactly like the
		// direct route on the real canvas); the union coverage then cuts the
		// glass-only content back out for the downstream filters. A single
		// entry composes straight into filteredGlass — identical output,
		// without the copy or the cut-out's fringe cost. Exact-size texture:
		// the capture path samples the backdrop in canvas-normalized uv, so a
		// pool-quantized (larger) texture would land the samples off-target.
		const virtualBackdrop =
			entries.length > 1
				? this.deps.device.createTexture({
						label: "Glass Virtual Backdrop",
						size: { width, height },
						format: targetTexture.format,
						usage:
							GPUTextureUsage.RENDER_ATTACHMENT |
							GPUTextureUsage.TEXTURE_BINDING |
							GPUTextureUsage.COPY_SRC |
							GPUTextureUsage.COPY_DST,
					})
				: null;
		if (virtualBackdrop) {
			this.frameTextures.push(virtualBackdrop);
			this.deps.refractionCompositor.copyRegion(
				encoder,
				targetTexture,
				virtualBackdrop.createView(),
				width,
				height,
			);
		}
		const composeTexture = virtualBackdrop ?? filteredGlass;
		let composedAny = false;
		for (const entry of entries) {
			// `composedAny` (before this entry) rather than the entry index:
			// when an earlier entry declines (off-screen sample), the first
			// compose that does run must still clear the pool textures.
			composedAny =
				this.refractOne(
					entry,
					encoder,
					virtualBackdrop ?? targetTexture,
					composeTexture.createView(),
					virtualBackdrop != null || composedAny,
					viewport,
					width,
					height,
					profiler,
					{ view: glassCoverage.createView(), load: composedAny },
				) || composedAny;
			this.inlineComposedRefractions.add(entry);
		}
		// Every compose declined — the solids are off screen, so acquireSample had
		// no region to give them. Only a compose clears this texture, so it still
		// holds whatever the pool last left there. Returning it would blit that
		// onto the canvas, invisibly while the pool is cold and as a ghost of an
		// unrelated element once it is warm.
		if (!composedAny) return;
		if (virtualBackdrop) {
			this.deps.refractionCompositor.cutOutCoverage(
				encoder,
				virtualBackdrop,
				glassCoverage,
				filteredGlass.createView(),
				width,
				height,
			);
		}
		// Slide the cached underlays in beneath the glass content, giving
		// "element OVER shadow" from a texture that only spans the shadow's own
		// bounds and only changes when the solid does.
		for (const underlay of underlays) {
			this.deps.refractionCompositor.blitUnderlay(
				encoder,
				filteredGlass.createView(),
				width,
				height,
				underlay,
				viewport,
			);
		}
		if (downstreamFilters.length > 0) {
			this.deps.filterRenderer.applyFilters(
				filteredGlass,
				downstreamFilters,
				encoder,
				undefined,
				viewport.zoom,
			);
		}

		return {
			...createViewSurface(
				createBorrowedTextureRef(filteredGlass, "external"),
				viewport,
				width,
				height,
			),
			coverage: createBorrowedTextureRef(glassCoverage, "external"),
		};
	}

	/**
	 * Fallback for glass extrudes not composed inline at their z-order (a
	 * render path without a composite context). Runs after the document pass,
	 * so these still land on top — but the common paths handle refraction
	 * inline (see composeInline), and `inlineComposedRefractions` prevents any
	 * double compose.
	 */
	public flushRemaining(
		encoder: GPUCommandEncoder,
		prebufTexture: GPUTexture,
		viewport: Viewport,
		width: number,
		height: number,
		profiler?: GPUTimingProfiler | null,
	): void {
		for (const entry of this.getRefractionEntries()) {
			if (!entry.refraction) continue;
			if (this.inlineComposedRefractions.has(entry)) continue;
			this.refractOne(
				entry,
				encoder,
				prebufTexture,
				prebufTexture.createView(),
				true,
				viewport,
				width,
				height,
				profiler,
			);
		}
	}

	/**
	 * The element's glass-distortion extrude frame entries (those whose material
	 * needs the backdrop), in emit order. One for a plain path/group/text; one
	 * per interpolated instance for an all-glass blend. Empty when none.
	 */
	private findGlassRefractionEntries(
		element: AnyArtObject,
	): ExtrudeFrameEntry[] {
		return this.getFrameEntries(element.id).filter((e) => e.refraction);
	}

	/** The filters stacked after the element's glass appearance. */
	private getDownstreamFilters(element: AnyArtObject): {
		underlay: Filter[];
		chained: Filter[];
	} {
		return splitFiltersAfterGlass(
			localAppearances(element.filters),
			this.deps.processor,
			this.deps.filterRenderer,
		);
	}

	/**
	 * Bring this element's coverage-driven underlays up to date for the frame.
	 *
	 * The glass composite is rebuilt every frame because the backdrop under it
	 * moves, but a drop shadow depends only on the solid's silhouette — so it
	 * is derived from the bake's coverage mask instead of the composite, at
	 * the document rasterization scale, and cached in the AppearanceCache.
	 * Panning and zooming then cost nothing here; only a changed shape, 3D
	 * projection, shadow setting or rasterization DPI regenerates it.
	 *
	 * Because those textures are cache-owned and keyed by appearance uid, the
	 * frame that STOPS producing one has to say so — turning the glass opaque,
	 * disabling the shadow or emptying a blend all leave a live element holding
	 * an unreachable texture otherwise. Hence the uid bookkeeping: whatever was
	 * written last frame and is not rewritten now is released.
	 */
	private syncUnderlays(
		encoder: GPUCommandEncoder,
		element: AnyArtObject,
		glassEntries: readonly (ExtrudeFrameEntry & {
			refraction: NonNullable<ExtrudeFrameEntry["refraction"]>;
		})[],
		dpiScale: number,
		profiler?: GPUTimingProfiler | null,
	): void {
		const { underlay } = this.getDownstreamFilters(element);
		const cache = this.deps.appearanceCache;
		if (underlay.length === 0 || glassEntries.length === 0) {
			this.releaseUnusedUnderlays(element.id, new Set());
			return;
		}

		const scoped = {
			get: (uid: string) => cache.get(element.id, uid),
			set: (uid: string, entry: AppearanceCacheEntry) =>
				cache.set(element.id, uid, entry),
		};
		const { layers, fallbackFilters, writtenUids } = buildGlassUnderlays(
			this.deps.device,
			encoder,
			this.deps.filterRenderer,
			underlay,
			glassEntries,
			scoped,
			dpiScale,
			profiler,
		);
		this.releaseUnusedUnderlays(element.id, writtenUids);
		this.elementUnderlays.set(element.id, { layers, fallbackFilters });
	}

	/**
	 * Destroy the underlay entries this element wrote before but did not write
	 * now. `written` is the complete set of appearance uids that are live for
	 * it this frame — an empty set releases everything.
	 */
	private releaseUnusedUnderlays(
		elementId: string,
		written: ReadonlySet<string>,
	): void {
		const previous = this.underlayUids.get(elementId);
		if (previous) {
			for (const uid of previous) {
				if (!written.has(uid)) {
					this.deps.appearanceCache.deleteEntry(elementId, uid);
				}
			}
		}
		if (written.size > 0) this.underlayUids.set(elementId, new Set(written));
		else this.underlayUids.delete(elementId);
	}

	/**
	 * Compose one glass extrude's refraction over the current backdrop. The
	 * backdrop content (sharp capture + blur pyramid levels) comes from the
	 * shared coordinator, which captured `targetTexture` out first — so
	 * read/write on the same texture is safe. Opens its own render passes, so
	 * the active pass must be ended before calling.
	 */
	private refractOne(
		entry: ExtrudeFrameEntry,
		encoder: GPUCommandEncoder,
		backdropTexture: GPUTexture,
		targetView: GPUTextureView,
		load: boolean,
		viewport: Viewport,
		width: number,
		height: number,
		profiler?: GPUTimingProfiler | null,
		coverage?: { view: GPUTextureView; load: boolean },
	): boolean {
		if (!entry.refraction) return false;
		const request = this.frameRequests.get(entry);
		if (!request) return false;
		const sample = this.deps.backdropEffectCoordinator.acquireSample(
			encoder,
			backdropTexture,
			viewport,
			width,
			height,
			request,
			profiler,
		);
		if (!sample) return false;

		composeSolidRefraction(
			this.deps.refractionCompositor,
			encoder,
			targetView,
			load,
			viewport,
			width,
			height,
			entry,
			{ ...sample, remap: sample.backdropRemap },
			coverage,
			profiler,
		);
		// The compose painted the glass into its region — report it so a later
		// effect reading this area recaptures (glass-over-glass keeps reading
		// the earlier glass, exactly like the per-effect capture did).
		this.deps.backdropEffectCoordinator.noteDraw(getSolidWorldBounds(entry));
		return true;
	}
}

// Helpers

/**
 * Whether an element carries an enabled appearance of the given 3D solid
 * processor ("extrude3d" / "revolve3d"). Used inside the glass-refraction
 * driver (which solids to bake / composite inline). NOTE: the flat
 * fill/stroke suppression in ElementRenderer/CanvasLayer is decided by the
 * processor-agnostic isElementRenderReplaced, not by this.
 */
export function hasEnabledSolidAppearance(
	element: AnyArtObject,
	processor: string,
): boolean {
	return (
		localAppearances(element.filters).some(
			(f) => f.processor === processor && isFilterEnabled(f),
		) ?? false
	);
}

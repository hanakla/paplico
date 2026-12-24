import { resolveElementsMapAppearance } from "../../../document/appearancePresets";
import type {
	DrawableSegments,
	PatternPlacement,
	ResolvedAppearancePass,
} from "../../../document/elementGeometry/appearancePasses";
import { bakeShapeFilters } from "../../../document/elementGeometry/appearancePasses";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import {
	filterGroupPassThroughChildren,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
	resolveGroupPathUnion,
} from "../../../document/elementGeometry/groupGeometry";
import { geometryFilters } from "../../../document/elementGeometry/preFilters";
import {
	type AnyArtObject,
	type BlendMode,
	type BlendObject,
	type BoundingBox,
	type CompositionMode,
	type CompoundPath,
	type Document,
	type DocumentResource,
	type ElementTransform,
	type FillAppearance,
	type FillColor,
	type Filter,
	type ImageObject,
	isBinaryResource,
	type MeshArtObject,
	type Path,
	type Scene3DElement,
	type TextElement,
} from "../../../schema";
import {
	brandWorldBBox,
	type WorldBBox,
} from "../../../utils/geometry/primitives/box";
import type { MeshWarpResolution } from "../../../utils/geometry/reshape/meshWarp";
import type { GPUTransformAffine } from "../../../utils/geometry/space/coordinates";
import type { RasterFrame } from "../../geometry/strips/stripTypes";
import type { GradientCache } from "../01_caches/GradientCache";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type { OutlineCache } from "../01_caches/OutlineCache";
import type { StripCache } from "../01_caches/StripCache";
import type {
	BrushDrawBindings,
	BrushRenderer,
} from "../02_primitives/brush/BrushRenderer";
import type { DocumentStamps } from "../02_primitives/brush/DabRenderer";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import {
	expandFilterWithReferencedDefs,
	expandRenderFilterWithAncestors,
} from "../CanvasLayer.helpers";
import {
	type AssetState,
	BLEND_MODE_ORDER,
	type BlitMeshToCanvasFn,
	type BlitQuadToCanvasFn,
	type BlitTextureToCanvasFn,
	COMPOSITION_MODE_ORDER,
	type GradientState,
	type PipelineType,
	type RenderState,
	type SharedRenderBindings,
	type TextState,
	type ViewportState,
} from "../CanvasLayerTypes";
import type { BlendCache } from "../caches/BlendCache";
import type { MeshWarpCache } from "../caches/MeshWarpCache";
import type { FilterRenderer } from "../pipeline/FilterRenderer";
import { GradientRenderer } from "./GradientRenderer";
import { ImageElementRenderer } from "./ImageElementRenderer";
import { MeshElementRenderer } from "./MeshElementRenderer";
import { PathElementRenderer } from "./PathElementRenderer";
import {
	Scene3DElementRenderer,
	type Scene3DRenderContext,
} from "./Scene3DElementRenderer";
import { TextElementRenderer } from "./TextElementRenderer";

interface ElementRendererDeps extends SharedRenderBindings {
	strokePipeline: GPURenderPipeline;
	fillPipeline: GPURenderPipeline;
	dummyGradientBindGroup: GPUBindGroup;
	dummyMaskBindGroup: GPUBindGroup;
	getMaskBindGroup: () => GPUBindGroup;
	/** Clip mask reserved for a mesh warp transient, or null when it has none. */
	getTransientMaskBindGroup: (transientId: string) => GPUBindGroup | null;
	/** An element's transform composed with its ancestors' (identity if none). */
	getComposedTransform: (elementId: string) => ElementTransform;
	/** The local bounds the element's GPU transform entry takes its origin from. */
	getLocalBounds: (elementId: string) => BoundingBox | null;
	/** Strip instances / coverage pages of the frame (one per canvas target). */
	stripFrame: StripRenderer;
	getTransformsBuffer: () => GPUBuffer | null;
	/** Texel space of the pass being encoded. */
	getRasterFrame: () => RasterFrame;
	/** Affine part of a transform slot, as the GPU reads it. */
	getGpuTransform: (slot: number) => GPUTransformAffine;
	filterRenderer: FilterRenderer;
	/** Document rasterization scale R (rasterizationDpi / 72). */
	getRasterScale: () => number;
	// Mutable shared state (by reference)
	viewportState: ViewportState;
	renderState: RenderState;
	assetState: AssetState;
	images: ImageTextures;
	textState: TextState;
	gradient: GradientState;
	brushRenderer: BrushRenderer;
	getStamps: () => DocumentStamps;
	/** The viewport uniform / transforms / mask a brush draw binds right now. */
	getBrushDrawBindings: () => BrushDrawBindings;
	getCompoundPathGeometryCache: () => CompoundPathCache;
	getBlendCache: () => BlendCache;
	getMeshWarpCache: () => MeshWarpCache;
	// Externally-owned caches (managed by RenderCacheManager)
	outlineCache: OutlineCache;
	stripCache: StripCache;
	gradientCache: GradientCache;
	// Lookup transform index for an element (from CanvasLayer.transformIndexMap)
	getTransformIndex: (elementId: string) => number;
	// Callback: blit texture (from CompositeRenderer, injected later)
	blitTextureToCanvas: BlitTextureToCanvasFn;
	// Callback: blit texture onto a deformed 4-corner quad.
	blitQuadToCanvas: BlitQuadToCanvasFn;
	// Callback: blit texture onto a tessellated warp mesh.
	blitMeshToCanvas: BlitMeshToCanvasFn;
	// Lookup cached child→parent group mapping (from ViewportManager)
	getParentGroupMap: () => ReadonlyMap<string, string>;
	/**
	 * Resolve a pattern def to its rasterized tile texture + world-space tile
	 * size + per-def revision counter. Returns null when the def is unknown,
	 * outside the def cache, or rasterization failed. Used by the gradient
	 * renderer's pattern dispatch (case 5 in unified.wgsl).
	 */
	resolvePatternTexture?: (defId: string) => {
		texture: GPUTexture;
		tileWorldSize: { width: number; height: number };
		revision: number | string;
	} | null;
	/**
	 * Scene3D subsystem access (lazy three.js service + shared scene defs).
	 * Wired by the Paplico facade; while absent or returning null, scene3d
	 * elements are skipped.
	 */
	getScene3DContext?: () => Scene3DRenderContext | null;
}

export class ElementRenderer {
	private readonly deps: ElementRendererDeps;
	private readonly gradientRenderer: GradientRenderer;
	private readonly imageRenderer: ImageElementRenderer;
	private readonly textRenderer: TextElementRenderer;
	private readonly meshRenderer: MeshElementRenderer;
	private readonly scene3dRenderer: Scene3DElementRenderer;
	private readonly pathRenderer: PathElementRenderer;

	public constructor(deps: ElementRendererDeps) {
		this.deps = deps;
		this.gradientRenderer = new GradientRenderer({
			device: deps.device,
			gradient: deps.gradient,
			// Accessor, not a snapshot: deps.gradientCache itself resolves the
			// cache manager's active document scope per access, and this chain
			// must not collapse it into a fixed instance.
			get gradientCache() {
				return deps.gradientCache;
			},
		});
		// Constructed after gradientRenderer — the path fill/stroke chain routes
		// gradient and pattern draws through that shared instance.
		this.pathRenderer = new PathElementRenderer({
			stripFrame: deps.stripFrame,
			dummyGradientBindGroup: deps.dummyGradientBindGroup,
			getBindGroup: deps.getBindGroup,
			getTransformsBuffer: deps.getTransformsBuffer,
			getMaskBindGroup: deps.getMaskBindGroup,
			getRasterFrame: deps.getRasterFrame,
			getGpuTransform: deps.getGpuTransform,
			renderState: deps.renderState,
			assetState: deps.assetState,
			filterRenderer: deps.filterRenderer,
			brushRenderer: deps.brushRenderer,
			getStamps: deps.getStamps,
			getBrushDrawBindings: deps.getBrushDrawBindings,
			// Accessors, not snapshots: deps.<cache> resolves the cache manager's
			// active document scope per access; collapsing them into fixed
			// instances here would break document switching.
			get outlineCache() {
				return deps.outlineCache;
			},
			get stripCache() {
				return deps.stripCache;
			},
			getCompoundPathGeometryCache: deps.getCompoundPathGeometryCache,
			getBlendCache: deps.getBlendCache,
			gradientRenderer: this.gradientRenderer,
			resolvePatternTexture: deps.resolvePatternTexture,
			ensureBrushTexture: (uid, files) => this.ensureBrushTexture(uid, files),
		});
		this.imageRenderer = new ImageElementRenderer({
			strokePipeline: deps.strokePipeline,
			dummyGradientBindGroup: deps.dummyGradientBindGroup,
			getMaskBindGroup: deps.getMaskBindGroup,
			images: deps.images,
			blitTextureToCanvas: deps.blitTextureToCanvas,
			blitQuadToCanvas: deps.blitQuadToCanvas,
			blitMeshToCanvas: deps.blitMeshToCanvas,
			filterRenderer: deps.filterRenderer,
			getBindGroup: deps.getBindGroup,
			getTransformsBindGroup: deps.getTransformsBindGroup,
			getParentGroupMap: deps.getParentGroupMap,
		});
		this.textRenderer = new TextElementRenderer({
			textState: deps.textState,
			renderState: deps.renderState,
			renderPath: (pass, path, alpha, pt) =>
				this.pathRenderer.renderPath(pass, path, alpha, pt),
		});
		this.meshRenderer = new MeshElementRenderer({
			getMeshWarpCache: deps.getMeshWarpCache,
			dispatchElement: (pass, el, map, alpha, pt) =>
				this.dispatchElementDirect(pass, el, map, alpha, pt),
			renderWarpedImage: (pass, image, alpha, grid) =>
				this.imageRenderer.renderImageWarped(
					pass,
					image,
					this.deps.assetState.currentResources,
					alpha,
					grid,
				),
			getTextGlyphPaths: (el) => this.textRenderer.getWarpGlyphPaths(el),
			bakeShapeFilters: (path) =>
				bakeShapeFilters(path, this.deps.filterRenderer),
			getComposedTransform: (id) => deps.getComposedTransform(id),
			getLocalBounds: (id) => deps.getLocalBounds(id),
			getTransformIndex: (id) => deps.getTransformIndex(id),
			getTransientMask: (id) => {
				const bindGroup = deps.getTransientMaskBindGroup(id);
				if (!bindGroup) return null;
				return { bindGroup, transformIndex: deps.getTransformIndex(id) };
			},
			renderState: deps.renderState,
		});
		this.scene3dRenderer = new Scene3DElementRenderer({
			device: deps.device,
			strokePipeline: deps.strokePipeline,
			dummyGradientBindGroup: deps.dummyGradientBindGroup,
			getMaskBindGroup: deps.getMaskBindGroup,
			assetState: deps.assetState,
			getRasterScale: deps.getRasterScale,
			blitTextureToCanvas: deps.blitTextureToCanvas,
			blitQuadToCanvas: deps.blitQuadToCanvas,
			getBindGroup: deps.getBindGroup,
			getTransformsBindGroup: deps.getTransformsBindGroup,
			getParentGroupMap: deps.getParentGroupMap,
			getScene3DContext: () => deps.getScene3DContext?.() ?? null,
		});
	}

	// ── Pure utility methods ──────────────────────────────────────────────

	public getBlendModeIndex(blendMode: BlendMode): number {
		const index = BLEND_MODE_ORDER.indexOf(blendMode);
		return index >= 0 ? index : 0;
	}

	public getCompositionModeIndex(compositionMode: CompositionMode): number {
		const index = COMPOSITION_MODE_ORDER.indexOf(compositionMode);
		return index >= 0 ? index : 0;
	}

	public getCurrentRenderTargetBounds(): WorldBBox | null {
		if (this.deps.viewportState.bounds) {
			// CanvasLayer writes the current render target's world coverage here for
			// prebuf/offscreen passes. Using that value keeps composite and blit
			// bounds aligned with the texture we are actually drawing into, instead
			// of reconstructing bounds from viewportState.current and accidentally
			// snapping back to the final rotated viewport.
			return brandWorldBBox(this.deps.viewportState.bounds);
		}

		if (
			!this.deps.viewportState.current ||
			this.deps.viewportState.width <= 0 ||
			this.deps.viewportState.height <= 0
		) {
			return null;
		}

		const halfW =
			this.deps.viewportState.width /
			(2 * this.deps.viewportState.current.zoom);
		const halfH =
			this.deps.viewportState.height /
			(2 * this.deps.viewportState.current.zoom);
		return brandWorldBBox({
			minX: this.deps.viewportState.current.x - halfW,
			minY: this.deps.viewportState.current.y - halfH,
			maxX: this.deps.viewportState.current.x + halfW,
			maxY: this.deps.viewportState.current.y + halfH,
			width: halfW * 2,
			height: halfH * 2,
		});
	}

	// ── Element dispatch ──────────────────────────────────────────────────
	public dispatchElementDirect(
		passEncoder: GPURenderPassEncoder,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		alpha: number,
		pipelineType: PipelineType,
	): void {
		const handler = this.elementDispatchTable[element.type];
		if (handler) {
			handler(passEncoder, element, elementsMap, alpha, pipelineType);
		}
	}

	private readonly elementDispatchTable: Partial<
		Record<
			AnyArtObject["type"],
			(
				passEncoder: GPURenderPassEncoder,
				element: AnyArtObject,
				elementsMap: Map<string, AnyArtObject>,
				alpha: number,
				pipelineType: PipelineType,
			) => void
		>
	> = {
		path: (pass, el, _map, alpha, pt) => {
			return this.pathRenderer.renderPath(pass, el as Path, alpha, pt);
		},
		image: (pass, el, map, alpha) => {
			return this.imageRenderer.renderImage(
				pass,
				el as ImageObject,
				this.deps.assetState.currentResources,
				map,
				alpha,
			);
		},
		"compound-path": (pass, el, map, alpha, pt) => {
			return this.pathRenderer.renderCompoundPath(
				pass,
				el as CompoundPath,
				map,
				alpha,
				pt,
			);
		},
		text: (pass, el, _map, alpha, pt) => {
			return this.textRenderer.renderText(pass, el as TextElement, alpha, pt);
		},
		mesh: (pass, el, map, alpha, pt) => {
			return this.meshRenderer.render(
				pass,
				el as MeshArtObject,
				map,
				alpha,
				pt,
			);
		},
		blend: (pass, el, map, alpha, pt) => {
			return this.pathRenderer.renderBlend(
				pass,
				el as BlendObject,
				map,
				alpha,
				pt,
			);
		},
		scene3d: (pass, el, map, alpha) => {
			// 3D scenes are draft references: excluded from pictures made for
			// others unless the element opts in.
			if (
				this.deps.renderState.excludeDrafts &&
				(el as Scene3DElement).includeInExport !== true
			) {
				return;
			}
			return this.scene3dRenderer.renderScene3D(
				pass,
				el as Scene3DElement,
				map,
				alpha,
			);
		},
	};

	// ── Path rendering (delegated to PathElementRenderer) ─────────────────

	public renderPath(
		passEncoder: GPURenderPassEncoder,
		path: Path,
		alphaMultiplier: number = 1.0,
		pipelineType: PipelineType = "main",
	): void {
		this.pathRenderer.renderPath(
			passEncoder,
			path,
			alphaMultiplier,
			pipelineType,
		);
	}

	public appearancePassesOf(path: Path): readonly ResolvedAppearancePass[] {
		return this.pathRenderer.appearancePassesOf(path);
	}

	public renderAppearancePasses(
		passEncoder: GPURenderPassEncoder,
		path: Path,
		passes: readonly ResolvedAppearancePass[],
		alphaMultiplier: number = 1.0,
		pipelineType: PipelineType = "main",
	): void {
		this.pathRenderer.renderAppearancePasses(
			passEncoder,
			path,
			passes,
			alphaMultiplier,
			pipelineType,
		);
	}

	public renderPathFill(
		passEncoder: GPURenderPassEncoder,
		segments: DrawableSegments,
		fill: FillColor,
		alphaMultiplier: number,
		cacheKey: string,
		paintKey: string,
		pattern?: PatternPlacement,
	): void {
		this.pathRenderer.renderPathFill(
			passEncoder,
			segments,
			fill,
			alphaMultiplier,
			cacheKey,
			paintKey,
			"normal",
			pattern,
		);
	}

	/**
	 * Warp resolution of a mesh container (cached). The mask pass reads it to
	 * pick up clip groups that live inside the mesh: their clip path warps with
	 * the members, so the mask has to come from the warped geometry.
	 */
	public resolveMeshWarp(
		mesh: MeshArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): MeshWarpResolution {
		return this.meshRenderer.resolve(mesh, elementsMap);
	}

	/**
	 * Render an element shape to a mask texture.
	 * The element is rendered with a white solid fill so that the mask texture
	 * has white (1.0) pixels in the element shape and black (0.0) elsewhere.
	 * Used by clip group masking and backdrop filter clipping.
	 *
	 * `preFilters` are the geometry filters that deform this element, its
	 * inherited ones included. A clip path passes none and stays a flat mask;
	 * a backdrop element passes its own so the mask matches its drawn shape.
	 */
	public renderElementToMask(
		passEncoder: GPURenderPassEncoder,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		preFilters?: readonly Filter[],
	): void {
		this.renderSilhouette(passEncoder, element, elementsMap, preFilters, 1);
	}

	/**
	 * Render the shape of a clip path to a mask texture.
	 *
	 * Two clip shapes that share an edge each cover part of the pixels on it.
	 * Drawn with plain coverage, neither covers those pixels fully and what
	 * lies behind shows through as a line along the edge. The shape is drawn
	 * at twice its alpha, which the mask texture clamps, so its edge reaches
	 * full coverage halfway across the pixel and one of the two shapes always
	 * covers it.
	 */
	public renderClipShapeToMask(
		passEncoder: GPURenderPassEncoder,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): void {
		this.renderSilhouette(passEncoder, element, elementsMap, undefined, 2);
	}

	private renderSilhouette(
		passEncoder: GPURenderPassEncoder,
		element: AnyArtObject,
		elementsMap: Map<string, AnyArtObject>,
		preFilters: readonly Filter[] | undefined,
		alpha: number,
	): void {
		this.deps.renderState.currentTransformIndex = this.deps.getTransformIndex(
			element.id,
		);

		const whiteFillFilter: FillAppearance = {
			uid: "__mask__",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 1, b: 1, a: alpha },
					},
				},
			},
		};
		const maskFilters: Filter[] = [...(preFilters ?? []), whiteFillFilter];

		switch (element.type) {
			case "path": {
				const maskPath: Path = {
					...element,
					filters: maskFilters,
				};
				this.pathRenderer.renderPath(
					passEncoder,
					maskPath,
					1.0,
					"offscreen",
					"mask",
				);
				break;
			}

			case "text": {
				if (!this.deps.textState.renderer) return;

				const cacheKey =
					this.deps.textState.renderer.computeTextCacheKey(element);
				const cachedText = this.deps.textState.pathCache.get(cacheKey);

				if (!cachedText) {
					this.requestTextPathCache(cacheKey, element);
					return;
				}

				this.syncTextBoundsIfNeeded(element, cachedText.localBounds);

				const ox = element.x;
				const oy = element.y;

				for (const path of cachedText.paths) {
					const offsetPath: Path = {
						...path,
						filters: maskFilters,
						segments: path.segments.map((seg) => ({
							...seg,
							start: seg.start
								? {
										...seg.start,
										x: seg.start.x + ox,
										y: seg.start.y + oy,
									}
								: undefined,
							cp1: seg.cp1,
							cp2: seg.cp2,
							end: {
								...seg.end,
								x: seg.end.x + ox,
								y: seg.end.y + oy,
							},
						})),
					};
					this.pathRenderer.renderPath(
						passEncoder,
						offsetPath,
						1.0,
						"offscreen",
						"mask",
					);
				}
				break;
			}

			case "compound-path": {
				// Force white fill for mask rendering, same as path case.
				// isMaskRender=true makes createCompoundPathRenderPath
				// skip the default black stroke and apply fill-only.
				const maskCompound: CompoundPath = {
					...element,
					filters: maskFilters,
				};
				this.pathRenderer.renderCompoundPath(
					passEncoder,
					maskCompound,
					elementsMap,
					1.0,
					"offscreen",
					true,
				);
				break;
			}

			case "group": {
				const childElements = element.childIds
					.filter((id) => id !== element.clipPathId)
					.map((id) => elementsMap.get(id))
					.filter((el): el is AnyArtObject => el !== undefined);
				if (hasGroupPathUnion(element)) {
					const resolved = resolveGroupPathUnion(
						element,
						elementsMap,
						this.deps.getCompoundPathGeometryCache(),
						this.deps.filterRenderer,
						(text) => this.getOutlineGlyphPaths(text),
					);
					if (resolved && resolved.segments.length > 0) {
						const syntheticPath: Path = {
							type: "path",
							id: element.id,
							opacity: element.opacity,
							blendMode: element.blendMode,
							segments: resolved.segments,
							filters: resolved.paintAppearances,
							transform: element.transform,
						};
						this.renderSilhouette(
							passEncoder,
							syntheticPath,
							elementsMap,
							preFilters
								? [...resolved.afterPreFilters, ...preFilters]
								: resolved.afterPreFilters,
							alpha,
						);
					}
				}
				const passThroughPreFilters = groupPassThroughPreFilters(
					element,
					preFilters,
					this.deps.filterRenderer,
				);
				for (const child of filterGroupPassThroughChildren(
					element,
					childElements,
					elementsMap,
				)) {
					this.renderSilhouette(
						passEncoder,
						child,
						elementsMap,
						passThroughPreFilters && [
							...geometryFilters(child, this.deps.filterRenderer),
							...passThroughPreFilters,
						],
						alpha,
					);
				}
				break;
			}

			case "mesh": {
				// Warped transient paths (incl. text glyph outlines) fill the mask;
				// non-path transients contribute nothing to the silhouette.
				const { transients } = this.meshRenderer.resolve(element, elementsMap);
				for (const transient of transients) {
					if (transient.type !== "path") continue;
					this.pathRenderer.renderPath(
						passEncoder,
						{ ...transient, filters: [whiteFillFilter] },
						1.0,
						"offscreen",
						"mask",
					);
				}
				break;
			}
		}
	}

	// ── Asset/text helpers ─────────────────────────────────────────────────

	/**
	 * Ensure brush texture is loaded. Returns true if ready, false if loading.
	 * Async loading triggers re-render on completion.
	 */
	public ensureBrushTexture(
		textureResourceUid: string,
		resources: Readonly<Record<string, DocumentResource>>,
	): boolean {
		const textureManager = this.deps.brushRenderer.textures;
		// Def-rasterized textures live only in the texture manager (there is no
		// embedded file to load them from) — presence is managed by
		// CanvasLayer.preRenderBrushDefs.
		if (textureResourceUid.startsWith("def:")) {
			return textureManager.hasTexture(textureResourceUid);
		}
		if (textureManager.hasTexture(textureResourceUid)) return true;

		if (this.deps.assetState.pendingBrushTextureLoads.has(textureResourceUid))
			return false;

		const resource = resources[textureResourceUid];
		if (!resource || !isBinaryResource(resource)) {
			console.warn(`Brush texture resource not found: ${textureResourceUid}`);
			return true;
		}

		this.deps.assetState.pendingBrushTextureLoads.add(textureResourceUid);
		textureManager
			.loadFromEmbeddedFile(
				textureResourceUid,
				resource.bin as Uint8Array<ArrayBuffer>,
				resource.mimeType,
			)
			.then(() => {
				this.deps.assetState.pendingBrushTextureLoads.delete(
					textureResourceUid,
				);
				this.deps.textState.onRequestRender?.();
			})
			.catch((err) => {
				console.error(
					`Failed to load brush texture ${textureResourceUid}:`,
					err,
				);
				this.deps.assetState.pendingBrushTextureLoads.delete(
					textureResourceUid,
				);
			});

		return false;
	}

	private requestTextPathCache(cacheKey: string, element: TextElement): void {
		this.textRenderer.requestTextPathCache(cacheKey, element);
	}

	public syncTextBoundsIfNeeded(
		element: TextElement,
		localBounds: BoundingBox,
	): void {
		this.textRenderer.syncTextBoundsIfNeeded(element, localBounds);
	}

	public async ensureTextPaths(element: TextElement): Promise<void> {
		return this.textRenderer.ensureTextPaths(element);
	}

	public getOutlineGlyphPaths(element: TextElement): Path[] | null {
		return this.textRenderer.getOutlineGlyphPaths(element);
	}

	/**
	 * Fire-and-forget: warm the glyph-outline cache for a Text element and
	 * request a re-render once it resolves (async font/layout loading). Unlike
	 * ensureTextPaths (an awaited pre-warm with no render trigger, used for
	 * export), this also de-dupes concurrent loads for the same element and
	 * calls onRequestRender on completion — the same cache-miss handling
	 * renderElementToMask/renderText already use.
	 */
	public requestTextOutline(element: TextElement): void {
		if (!this.deps.textState.renderer) return;
		const cacheKey = this.deps.textState.renderer.computeTextCacheKey(element);
		this.textRenderer.requestTextPathCache(cacheKey, element);
	}

	/** The world bounds an image element is drawn over. */
	public imageWorldBounds(
		image: ImageObject,
		elementsMap: Map<string, AnyArtObject>,
	): BoundingBox {
		return this.imageRenderer.worldBounds(image, elementsMap);
	}

	/**
	 * Pre-warm image textures for an export pass. Loading is async, so images
	 * must be decoded before the synchronous render or they render as holes.
	 * `elementFilter` holds the top-level ids the render receives, so the
	 * images it draws are the ones the render expands that filter to.
	 */
	public async ensureImageTextures(
		document: Document,
		elementFilter?: ReadonlySet<string>,
	): Promise<void> {
		const objectsMap = new Map(Object.entries(document.objects));
		if (elementFilter) {
			resolveElementsMapAppearance(objectsMap, document);
		}
		const drawnIds =
			elementFilter &&
			expandFilterWithReferencedDefs(
				expandRenderFilterWithAncestors(elementFilter, objectsMap).filter,
				objectsMap,
				document.defs,
			);
		const imageElements = Object.values(document.objects).filter(
			(el): el is ImageObject =>
				el.type === "image" && (!drawnIds || drawnIds.has(el.id)),
		);

		await Promise.all(
			imageElements.map((image) => {
				const resource = document.resources[image.resourceUid];
				return resource ? this.deps.images.ensure(resource, image.id) : null;
			}),
		);
	}

	/**
	 * Pre-warm Scene3D textures at the document rasterization scale (export
	 * path). No-op while the Scene3D context is not wired.
	 */
	public async ensureScene3DTextures(
		document: Document,
		elementFilter?: ReadonlySet<string>,
	): Promise<void> {
		await this.scene3dRenderer.ensureTextures(document, elementFilter);
	}

	/** @see Scene3DElementRenderer.renderEditorView */
	public renderScene3DEditorView(
		...args: Parameters<Scene3DElementRenderer["renderEditorView"]>
	): void {
		this.scene3dRenderer.renderEditorView(...args);
	}

	/** @see Scene3DElementRenderer.releaseEditorView */
	public releaseScene3DEditorView(): void {
		this.scene3dRenderer.releaseEditorView();
	}

	/**
	 * Destroy all cached Scene3D textures. Called by RenderOrchestrator on
	 * teardown and device loss, alongside CanvasLayer's asset cache cleanup.
	 */
	public destroyScene3DTextures(): void {
		this.scene3dRenderer.destroyTextures();
	}
}

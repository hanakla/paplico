import { resolveBrushTextureUid } from "../../../brush/brushSource";
import { localAppearances } from "../../../document/appearancePresets";
import {
	type DrawableSegments,
	type PatternPlacement,
	type ResolvedAppearancePass,
	resolveAppearancePasses,
} from "../../../document/elementGeometry/appearancePasses";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { createCompoundPathRenderPath } from "../../../document/elementGeometry/compoundPath";
import { isGeometryFilter } from "../../../document/elementGeometry/filterCapabilities";
import {
	type GeometricStrokeShape,
	resolveGeometricStrokeShape,
	tessellateGeometricStroke,
} from "../../../document/elementGeometry/geometricStroke";
import {
	applyPreFilters,
	geometryFilters,
} from "../../../document/elementGeometry/preFilters";
import { createStrokeBrushSettings } from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	type Color,
	type CompoundPath,
	colorToRawRGBA,
	type DocumentResource,
	type FillAppearance,
	type FillColor,
	type Filter,
	type Path,
	type StrokeAppearance,
	type StrokeColor,
	type TexturedFill,
} from "../../../schema";
import { flattenBezierPath } from "../../../utils/geometry/generate/bezierFlatten";
import {
	resolveBlendSourcePath,
	resolveBlendSpinePath,
} from "../../../utils/geometry/generate/blendInterpolation";
import {
	deviceScaleBucket,
	localCurveTolerance,
} from "../../../utils/geometry/measure/curveTolerance";
import { hashSegments } from "../../../utils/geometry/measure/segmentHash";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import { toWorldPathWithGradients } from "../../../utils/geometry/reshape/resize";
import type { GPUTransformAffine } from "../../../utils/geometry/space/coordinates";
import {
	appendFillLines,
	appendTriangleSoupLines,
	composeDeviceTransform,
} from "../../geometry/strips/deviceGeometry";
import { StripRasterizer } from "../../geometry/strips/stripRenderer";
import {
	type ClipRect,
	type DeviceTransform,
	type RasterFrame,
	type StripBatch,
	TILE_SIZE,
} from "../../geometry/strips/stripTypes";
import { binStrokeParams } from "../../geometry/strips/strokeParamsBinning";
import { hashStrokeGeometry } from "../../helpers";
import type {
	FillOutline,
	LocalBounds,
	OutlineCache,
	OutlineEntry,
	StrokeOutline,
} from "../01_caches/OutlineCache";
import type {
	StripCache,
	StripCacheVariant,
	StripRasterKey,
} from "../01_caches/StripCache";
import type {
	BrushDrawBindings,
	BrushRenderer,
} from "../02_primitives/brush/BrushRenderer";
import type { DocumentStamps } from "../02_primitives/brush/DabRenderer";
import type {
	StripColor,
	StripRenderer,
} from "../02_primitives/strips/StripRenderer";
import { cleanupPolygonPoints } from "../CanvasLayer.helpers";
import type {
	AssetState,
	PipelineType,
	RenderState,
} from "../CanvasLayerTypes";
import type { BlendCache } from "../caches/BlendCache";
import type { FilterRenderer } from "../pipeline/FilterRenderer";
import type { GradientRenderer } from "./GradientRenderer";

/** Sub-pixel translation phase resolution of the strip cache key. */
const PHASE_STEPS = 256;
/** How many scale buckets finer than the frame's a kept outline may be and
 *  still be drawn. Each bucket finer costs the rasterizer more edges. */
const OUTLINE_REUSE_BUCKETS = 3;

interface PathElementRendererDeps {
	stripFrame: StripRenderer;
	dummyGradientBindGroup: GPUBindGroup;
	getBindGroup: () => GPUBindGroup;
	getTransformsBuffer: () => GPUBuffer | null;
	getMaskBindGroup: () => GPUBindGroup;
	/** Texel space of the pass being encoded. */
	getRasterFrame: () => RasterFrame;
	/** Affine part of a transform slot, as the GPU reads it. */
	getGpuTransform: (slot: number) => GPUTransformAffine;
	// Mutable shared state (by reference)
	renderState: RenderState;
	assetState: AssetState;
	filterRenderer: FilterRenderer;
	brushRenderer: BrushRenderer;
	getStamps: () => DocumentStamps;
	/** The viewport uniform / transforms / mask a brush draw binds right now. */
	getBrushDrawBindings: () => BrushDrawBindings;
	// Externally-owned caches (managed by RenderCacheManager). Accessed as
	// accessors so the active document scope resolves per access.
	outlineCache: OutlineCache;
	stripCache: StripCache;
	getCompoundPathGeometryCache: () => CompoundPathCache;
	getBlendCache: () => BlendCache;
	/** Builds paint bind groups for gradient / pattern fills and strokes. */
	gradientRenderer: GradientRenderer;
	/**
	 * Resolve a pattern def to its rasterized tile texture + world-space tile
	 * size + per-def revision counter. Returns null when the def is unknown,
	 * outside the def cache, or rasterization failed.
	 */
	resolvePatternTexture?: (defId: string) => {
		texture: GPUTexture;
		tileWorldSize: { width: number; height: number };
		revision: number | string;
	} | null;
	/**
	 * Ensure a brush texture is loaded. Owned by ElementRenderer (external
	 * callers also invoke it); returns true if ready, false if still loading.
	 */
	ensureBrushTexture: (
		textureResourceUid: string,
		resources: Readonly<Record<string, DocumentResource>>,
	) => boolean;
}

/** Paint of one strip draw: a solid colour, or a textured BG2 with an opacity. */
type StripPaint =
	| { kind: "solid"; color: StripColor }
	| { kind: "textured"; bindGroup: GPUBindGroup; alpha: number };

/**
 * Draws path fills and geometric strokes as sparse coverage strips.
 *
 * Fills are flattened and strokes tessellated once per scale bucket in
 * element-local space (OutlineCache). Per pass the outline is mapped into
 * the pass's texel space and laid out as strips whose coverage the GPU
 * integrates; the strips stay resident (StripCache, reused across
 * whole-texel pans) and are drawn with the paint resolved per draw.
 * Non-geometric strokes go to the brush engine.
 */
export class PathElementRenderer {
	private readonly deps: PathElementRendererDeps;
	private readonly rasterizer = new StripRasterizer();

	private readonly appearancePasses = new WeakMap<
		Path,
		readonly ResolvedAppearancePass[]
	>();
	private readonly fillGeometryHashes = new WeakMap<DrawableSegments, number>();

	public constructor(deps: PathElementRendererDeps) {
		this.deps = deps;
	}

	public renderPath(
		passEncoder: GPURenderPassEncoder,
		path: Path,
		alphaMultiplier: number = 1.0,
		pipelineType: PipelineType = "main",
		cacheVariant: StripCacheVariant = "normal",
	): void {
		this.renderAppearancePasses(
			passEncoder,
			path,
			this.appearancePassesOf(path),
			alphaMultiplier,
			pipelineType,
			cacheVariant,
		);
	}

	/**
	 * The appearance passes of `path`, resolved once per path object. A frame
	 * that leaves a path alone hands in the object the last frame drew, so its
	 * geometry filters do not run again.
	 */
	public appearancePassesOf(path: Path): readonly ResolvedAppearancePass[] {
		let passes = this.appearancePasses.get(path);
		if (!passes) {
			passes = resolveAppearancePasses(path, this.deps.filterRenderer);
			this.appearancePasses.set(path, passes);
		}
		return passes;
	}

	/**
	 * Draw pre-resolved appearance passes in paint order. Callers that already
	 * resolved the path (to route on the appearance set, or to split the passes
	 * into runs) enter here so the resolution is never duplicated.
	 */
	public renderAppearancePasses(
		passEncoder: GPURenderPassEncoder,
		path: Path,
		passes: readonly ResolvedAppearancePass[],
		alphaMultiplier: number = 1.0,
		pipelineType: PipelineType = "main",
		cacheVariant: StripCacheVariant = "normal",
	): void {
		for (const {
			appearance,
			path: drawn,
			cacheKey,
			paintKey,
			pattern,
		} of passes) {
			const appAlpha = alphaMultiplier * appearance.opacity;
			const segments = drawn.segments;

			if (appearance.processor === "fill") {
				const fillColor = (appearance as FillAppearance).paramData.params.fill;
				if (fillColor) {
					this.renderPathFill(
						passEncoder,
						segments,
						fillColor,
						appAlpha,
						cacheKey,
						paintKey,
						cacheVariant,
						pattern,
					);
				}
			} else {
				const strokeApp = appearance as StrokeAppearance;
				const strokeColor = strokeApp.paramData.params.strokeColor;
				if (!strokeColor) continue;

				const settings =
					strokeApp.paramData.params.brushSettings ??
					createStrokeBrushSettings(1);

				if (settings.engine === "geometric") {
					this.renderGeometricStroke(
						passEncoder,
						segments,
						strokeColor,
						resolveGeometricStrokeShape(drawn, settings),
						appAlpha,
						path.id,
						`${cacheKey}:stroke`,
						`${paintKey}:stroke`,
						cacheVariant,
						pattern,
					);
				} else {
					const textureUid = resolveBrushTextureUid(
						settings,
						this.deps.brushRenderer.textures,
					);
					if (textureUid) {
						if (
							!this.deps.ensureBrushTexture(
								textureUid,
								this.deps.assetState.currentResources,
							)
						) {
							continue;
						}
					}

					this.deps.brushRenderer.render(
						passEncoder,
						{
							path,
							segments,
							strokeColor,
							settings,
							alphaMultiplier: appAlpha,
							transformIndex: this.deps.renderState.currentTransformIndex,
							appearanceUid: strokeApp.uid,
							isTransient: this.deps.renderState.liveGeometryElementIds.has(
								path.id,
							),
						},
						this.deps.getBrushDrawBindings(),
						this.deps.getStamps(),
					);
				}
			}
		}
	}

	/**
	 * Fill a closed path under the nonzero rule. Subpaths that overlap with
	 * the same orientation union; opposite orientations cut holes.
	 */
	public renderPathFill(
		passEncoder: GPURenderPassEncoder,
		segments: DrawableSegments,
		fill: FillColor,
		alphaMultiplier: number,
		cacheKey: string,
		paintKey: string,
		cacheVariant: StripCacheVariant = "normal",
		pattern?: PatternPlacement,
	): void {
		if (segments.length === 0) return;
		const frame = this.deps.getRasterFrame();
		const transform = this.currentDeviceTransform(frame);
		const scaleBucket = deviceScaleBucket(transform);
		const geometryHash = this.fillGeometryHashOf(segments);

		let outline = this.deps.outlineCache.get(cacheKey, "fill");
		if (
			outline?.kind !== "fill" ||
			outline.geometryHash !== geometryHash ||
			!servesScaleBucket(outline.scaleBucket, scaleBucket)
		) {
			outline = flattenFillOutline(segments, geometryHash, scaleBucket);
			this.deps.outlineCache.set(cacheKey, "fill", outline);
		}
		if (outline.subpathOffsets.length < 2) return;

		const paint =
			fill.type === "solid"
				? solidPaint(fill.color, alphaMultiplier)
				: this.texturedPaint(fill, outline.localBounds, alphaMultiplier, {
						cacheKey: `${paintKey}:fill`,
						geometryHash,
						pattern,
					});
		if (!paint) return;

		this.drawOutline(
			passEncoder,
			outline,
			paint,
			cacheKey,
			`${cacheVariant}:fill`,
			0,
			frame,
			transform,
		);
	}

	/** The geometry hash of a fill outline, derived once per segment list. */
	private fillGeometryHashOf(segments: DrawableSegments): number {
		let hash = this.fillGeometryHashes.get(segments);
		if (hash === undefined) {
			hash = hashSegments(segments);
			this.fillGeometryHashes.set(segments, hash);
		}
		return hash;
	}

	public renderCompoundPath(
		passEncoder: GPURenderPassEncoder,
		compoundPath: CompoundPath,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number,
		pipelineType: PipelineType = "main",
		isMaskRender = false,
	): void {
		const segments = this.deps
			.getCompoundPathGeometryCache()
			.resolveDrawn(
				compoundPath,
				(id) => elementsMap.get(id),
				this.deps.filterRenderer,
			);

		if (segments.length === 0) {
			return;
		}

		const tempPath = createCompoundPathRenderPath(
			compoundPath,
			segments,
			geometryFilters(compoundPath, this.deps.filterRenderer),
			isMaskRender,
		);

		this.renderPath(
			passEncoder,
			tempPath,
			alphaMultiplier,
			pipelineType,
			isMaskRender ? "mask" : "normal",
		);
	}

	public renderBlend(
		passEncoder: GPURenderPassEncoder,
		blend: BlendObject,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number,
		pipelineType: PipelineType = "main",
	): void {
		if (blend.objectIds.length < 2) return;

		// Resolve each source to a plain Path: paths pass through, compound-paths
		// are flattened to their boolean outline (a multi-subpath Path) so holey
		// shapes blend correctly.
		const objects: Path[] = [];
		for (const id of blend.objectIds) {
			const el = elementsMap.get(id);
			if (!el) continue;
			const resolved = resolveBlendSourcePath(el, (cid) =>
				elementsMap.get(cid),
			);
			if (resolved) objects.push(resolved);
		}
		if (objects.length < 2) return;

		// Bake each key's path-deformation pre-filters (zigzag, path-offset, …) into
		// its shape so the blend interpolates the DEFORMED shapes — both the keys
		// drawn below and the intermediates derived from them.
		const deformedObjects = objects.map((o) => this.bakeBlendKeyDeformation(o));

		// Everything is drawn under the blend element's transform index, so the
		// source shapes must be baked to world space (their own transform folded
		// into segment coords) to match — exactly like renderCompoundPath.
		// intermediates[i] holds the paths between source i and i+1.
		//
		// Each world-baked source is drawn under a synthetic per-blend cache key
		// ("<blendId>::src<i>") instead of the original element id: the blend owns
		// a baked copy whose geometry (world space) differs from the element's own
		// rendering (local space), so the two must not share cache entries. "::"
		// keeps the live base id (blend id) intact for onDocumentChange pruning.
		const spineSource = resolveBlendSpinePath(blend, (id) =>
			elementsMap.get(id),
		);
		// Keys are baked onto the spine in their own transforms, so the world-baked
		// source already sits at its drawn position. The intermediates interpolate
		// these baked keys, so they inherit the keys' gradients as drawn.
		const bakedObjects = deformedObjects.map(toWorldPathWithGradients);
		const worldObjects = bakedObjects.map((o, i) => ({
			...o,
			id: `${blend.id}::src${i}`,
		}));
		const intermediates = this.deps
			.getBlendCache()
			.resolve(blend, bakedObjects, spineSource);
		const blendAlpha = alphaMultiplier * blend.opacity;

		// Paint order is decoupled from the morph chain: worldObjects/intermediates
		// stay indexed by objectIds (positions/geometry), but each cell (a key plus
		// its trailing intermediates) is drawn front-to-back per blend.renderOrder.
		// renderOrder defaults to objectIds order; a defensive tail draws any key
		// missing from it so nothing is dropped if the two drift.
		const painted = new Set<number>();
		const paintCell = (i: number) => {
			if (painted.has(i)) return;
			painted.add(i);
			this.renderPath(passEncoder, worldObjects[i], blendAlpha, pipelineType);
			const pair = intermediates[i];
			if (pair) {
				for (const inter of pair) {
					this.renderPath(passEncoder, inter, blendAlpha, pipelineType);
				}
			}
		};
		const indexById = new Map(blend.objectIds.map((id, i) => [id, i]));
		for (const id of blend.renderOrder ?? blend.objectIds) {
			const i = indexById.get(id);
			if (i != null) paintCell(i);
		}
		for (let i = 0; i < worldObjects.length; i++) paintCell(i);
	}

	private renderGeometricStroke(
		passEncoder: GPURenderPassEncoder,
		segments: DrawableSegments,
		strokeColor: StrokeColor,
		shape: GeometricStrokeShape,
		alphaMultiplier: number,
		elementId: string,
		cacheKey: string,
		paintKey: string,
		cacheVariant: StripCacheVariant,
		pattern?: PatternPlacement,
	): void {
		if (segments.length === 0) return;
		const frame = this.deps.getRasterFrame();
		const transform = this.currentDeviceTransform(frame);
		// Round join/cap subdivision follows the device-space error budget of
		// the scale bucket without re-tessellating on every zoom tick.
		const scaleBucket = deviceScaleBucket(transform);
		const geometryHashAt = (bucket: number) =>
			hashStrokeGeometry(
				segments,
				shape.width,
				shape.sizeByPressure,
				shape.lineCap,
				shape.lineJoin,
				shape.miterLimit,
				shape.dashArray,
				shape.dashOffset,
				shape.strokeWidths,
				shape.strokeErasure,
				shape.distanceStart,
				shape.distanceEnd,
				bucket,
				shape.align,
			);
		// Along/across stroke gradients need per-pixel arc params; the outline
		// carries them only when asked, so the mode is part of its key.
		const paramsMode =
			strokeColor.type === "stroke-gradient"
				? strokeColor.mode === "along"
					? 1
					: strokeColor.mode === "across"
						? 2
						: 0
				: 0;
		const outlineKey = `${cacheKey}:p${paramsMode === 0 ? 0 : 1}`;

		let outline = this.deps.outlineCache.get(elementId, outlineKey);
		// The hash carries the bucket the outline was tessellated at, so a kept
		// outline of a finer bucket is checked against the hash at its own.
		let geometryHash = geometryHashAt(
			outline?.kind === "stroke" &&
				servesScaleBucket(outline.scaleBucket, scaleBucket)
				? outline.scaleBucket
				: scaleBucket,
		);
		if (outline?.kind !== "stroke" || outline.geometryHash !== geometryHash) {
			geometryHash = geometryHashAt(scaleBucket);
			outline = tessellateStrokeOutline(
				segments,
				shape,
				paramsMode !== 0,
				geometryHash,
				scaleBucket,
			);
			this.deps.outlineCache.set(elementId, outlineKey, outline);
		}
		if (outline.triangles.length === 0) return;

		let paint: StripPaint | null;
		if (strokeColor.type === "solid") {
			paint = solidPaint(strokeColor.color, alphaMultiplier);
		} else if (strokeColor.type === "stroke-pattern") {
			paint = this.texturedPaint(
				strokeColor.pattern,
				outline.localBounds,
				alphaMultiplier,
				{ geometryHash, pattern },
			);
		} else {
			paint = this.texturedPaint(
				strokeColor.gradient,
				outline.localBounds,
				alphaMultiplier,
				{
					cacheKey: `${paintKey}:grad`,
					geometryHash,
					strokeGradientMode: paramsMode,
				},
			);
		}
		if (!paint) return;

		this.drawOutline(
			passEncoder,
			outline,
			paint,
			elementId,
			`${cacheVariant}:${cacheKey}`,
			paramsMode,
			frame,
			transform,
		);
	}

	/**
	 * Rasterize an outline for the current pass (or reuse the cached strips)
	 * and draw it. Strips are generated relative to the integer part of the
	 * outline's device translation, so a pan by whole texels re-uses them.
	 */
	private drawOutline(
		passEncoder: GPURenderPassEncoder,
		outline: OutlineEntry,
		paint: StripPaint,
		elementId: string,
		variantKey: string,
		paramsMode: number,
		frame: RasterFrame,
		transform: DeviceTransform,
	): void {
		const anchorX = Math.floor(transform.e);
		const anchorY = Math.floor(transform.f);
		const local: DeviceTransform = {
			...transform,
			e: transform.e - anchorX,
			f: transform.f - anchorY,
		};
		const key: StripRasterKey = {
			geometryHash: outline.geometryHash,
			scaleBucket: outline.scaleBucket,
			a: local.a,
			b: local.b,
			c: local.c,
			d: local.d,
			fracX: Math.round(local.e * PHASE_STEPS),
			fracY: Math.round(local.f * PHASE_STEPS),
			paramsMode,
		};
		const passRect: ClipRect = {
			x0: -anchorX,
			y0: -anchorY,
			x1: frame.width - anchorX,
			y1: frame.height - anchorY,
		};

		let entry = this.deps.stripCache.find(elementId, variantKey, key, passRect);
		if (!entry) {
			const grown = generationClip(passRect, outline.localBounds, local, true);
			const bound = layoutBound(grown.clip);
			// A layout over the grown rect can outgrow one page; the pass rect
			// alone always fits, and only loses reuse across whole-texel pans.
			const { coverage, clip } = this.deps.stripFrame.canHold(
				bound.slots,
				bound.strips,
				paramsMode !== 0,
			)
				? grown
				: generationClip(passRect, outline.localBounds, local, false);
			const strips = this.deps.stripFrame.upload(
				this.rasterizeOutline(outline, local, clip, paramsMode),
			);
			if (!strips) return;
			entry = { key, coverage, strips };
			this.deps.stripCache.set(elementId, variantKey, entry);
		}

		const transformsBuffer = this.deps.getTransformsBuffer();
		if (!transformsBuffer) return;
		const color: StripColor =
			paint.kind === "solid" ? paint.color : [0, 0, 0, paint.alpha];
		this.deps.stripFrame.draw(
			passEncoder,
			entry.strips,
			anchorX,
			anchorY,
			this.deps.renderState.currentTransformIndex,
			color,
			this.deps.getBindGroup(),
			transformsBuffer,
			paint.kind === "solid"
				? this.deps.dummyGradientBindGroup
				: paint.bindGroup,
			this.deps.getMaskBindGroup(),
		);
	}

	private rasterizeOutline(
		outline: OutlineEntry,
		transform: DeviceTransform,
		clip: ClipRect,
		paramsMode: number,
	): StripBatch {
		const lines = this.rasterizer.lines;
		if (outline.kind === "fill") {
			appendFillLines(
				lines,
				outline.points,
				outline.subpathOffsets,
				transform,
				clip,
			);
		} else {
			appendTriangleSoupLines(lines, outline.triangles, transform, clip);
		}
		const batch = this.rasterizer.rasterize(clip, {
			denseOnly: paramsMode !== 0,
		});
		if (paramsMode !== 0 && outline.kind === "stroke" && outline.params) {
			binStrokeParams(
				batch,
				outline.triangles,
				outline.params,
				transform,
				clip,
			);
		}
		return batch;
	}

	private currentDeviceTransform(frame: RasterFrame): DeviceTransform {
		return composeDeviceTransform(
			this.deps.getGpuTransform(this.deps.renderState.currentTransformIndex),
			frame,
		);
	}

	/**
	 * Paint bind group for a gradient / pattern fill over the outline's local
	 * bounds. Pattern fills without a resolved texture draw nothing (the def
	 * is not ready yet).
	 */
	private texturedPaint(
		fill: TexturedFill,
		bounds: LocalBounds,
		alphaMultiplier: number,
		options: {
			cacheKey?: string;
			geometryHash: number;
			strokeGradientMode?: number;
			pattern?: PatternPlacement;
		},
	): StripPaint | null {
		const boundsMin: [number, number] = [bounds[0], bounds[1]];
		const boundsMax: [number, number] = [bounds[2], bounds[3]];
		const transformIndex = this.deps.renderState.currentTransformIndex;
		if (fill.type === "pattern") {
			if (!fill.defId) return null;
			const resolved = this.deps.resolvePatternTexture?.(fill.defId) ?? null;
			return {
				kind: "textured",
				alpha: alphaMultiplier,
				bindGroup: this.deps.gradientRenderer.acquirePaintBindGroup(
					fill,
					boundsMin,
					boundsMax,
					{
						// Pattern draws are uncacheable: DefRasterizer keeps the
						// texture stable but the call frequency is low and avoiding
						// the cache simplifies revision invalidation.
						geometryHash: options.geometryHash,
						transformIndex,
						patternTexture: resolved?.texture ?? null,
						patternTileWorldSize: resolved?.tileWorldSize,
						patternAnchor: options.pattern?.anchor,
						patternLocalTransform: options.pattern?.transform,
					},
				),
			};
		}
		return {
			kind: "textured",
			alpha: alphaMultiplier,
			bindGroup: this.deps.gradientRenderer.acquirePaintBindGroup(
				fill,
				boundsMin,
				boundsMax,
				{ ...options, transformIndex },
			),
		};
	}

	/**
	 * Bake a blend key's path-deformation pre-filters (zigzag, path-offset, …)
	 * into its segments so the blend interpolates the deformed shape. The
	 * pre-filters are dropped from the returned path's filters (fill/stroke and
	 * post-filters are kept) so they are not applied again when the key or its
	 * intermediates are drawn. Returns the path unchanged when it has no enabled
	 * pre-filter.
	 */
	private bakeBlendKeyDeformation(path: Path): Path {
		const filters = localAppearances(path.filters);
		const isPreFilter = (f: Filter) =>
			isGeometryFilter(f, this.deps.filterRenderer);
		const hasEnabledPreFilter = filters.some(isPreFilter);
		if (!hasEnabledPreFilter) return path;
		return {
			...path,
			segments: applyPreFilters(
				path.segments,
				filters,
				this.deps.filterRenderer,
			),
			filters: filters.filter((f) => !isPreFilter(f)),
		};
	}
}

function solidPaint(color: Color, alphaMultiplier: number): StripPaint {
	const c = colorToRawRGBA(color);
	return { kind: "solid", color: [c.r, c.g, c.b, c.a * alphaMultiplier] };
}

/** Flatten closed subpaths at the bucket's local tolerance. */
function flattenFillOutline(
	segments: DrawableSegments,
	geometryHash: number,
	scaleBucket: number,
): FillOutline {
	const curveTolerance = localCurveTolerance(scaleBucket);
	const points: number[] = [];
	const offsets: number[] = [0];
	for (const subPath of splitIntoSubPaths(segments)) {
		const flat = cleanupPolygonPoints(
			flattenBezierPath(subPath, { curveTolerance }),
		);
		if (flat.length < 6) continue;
		for (const v of flat) points.push(v);
		offsets.push(points.length / 2);
	}
	return {
		kind: "fill",
		geometryHash,
		scaleBucket,
		localBounds: boundsOf(points),
		points: Float32Array.from(points),
		subpathOffsets: Int32Array.from(offsets),
	};
}

/**
 * Whether an outline flattened for `kept` can be drawn at `wanted`. A finer
 * bucket stays within the device error budget of every coarser one, so a
 * zoom-out keeps the outlines it has instead of flattening them all again.
 */
function servesScaleBucket(kept: number, wanted: number): boolean {
	return kept >= wanted && kept - wanted <= OUTLINE_REUSE_BUCKETS;
}

/** Tessellate a stroke into body triangles at the bucket's local tolerance. */
function tessellateStrokeOutline(
	segments: DrawableSegments,
	shape: GeometricStrokeShape,
	wantArcParams: boolean,
	geometryHash: number,
	scaleBucket: number,
): StrokeOutline {
	const { triangles, params } = tessellateGeometricStroke(
		segments,
		shape,
		scaleBucket,
		wantArcParams,
	);
	return {
		kind: "stroke",
		geometryHash,
		scaleBucket,
		localBounds: boundsOf(triangles),
		triangles: Float32Array.from(triangles),
		params: wantArcParams ? Float32Array.from(params) : null,
	};
}

function boundsOf(points: readonly number[]): LocalBounds {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (let i = 0; i + 1 < points.length; i += 2) {
		const x = points[i];
		const y = points[i + 1];
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	return points.length < 2 ? [0, 0, 0, 0] : [minX, minY, maxX, maxY];
}

/**
 * Where strips are generated. `coverage` is the pass rect, grown by one pass
 * on each side when `grow` is set so whole-texel pans stay inside it and reuse
 * the strips; `clip` narrows that to what the outline can touch. Both are
 * aligned outward to the tile grid.
 */
function generationClip(
	passRect: ClipRect,
	localBounds: LocalBounds,
	t: DeviceTransform,
	grow: boolean,
): { coverage: ClipRect; clip: ClipRect } {
	const passWidth = grow ? passRect.x1 - passRect.x0 : 0;
	const passHeight = grow ? passRect.y1 - passRect.y0 : 0;
	const coverage = alignToTiles({
		x0: passRect.x0 - passWidth,
		y0: passRect.y0 - passHeight,
		x1: passRect.x1 + passWidth,
		y1: passRect.y1 + passHeight,
	});
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [lx, ly] of [
		[localBounds[0], localBounds[1]],
		[localBounds[2], localBounds[1]],
		[localBounds[0], localBounds[3]],
		[localBounds[2], localBounds[3]],
	]) {
		const x = t.a * lx + t.c * ly + t.e;
		const y = t.b * lx + t.d * ly + t.f;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	const clip = alignToTiles({
		x0: Math.max(coverage.x0, minX - 1),
		y0: Math.max(coverage.y0, minY - 1),
		x1: Math.min(coverage.x1, maxX + 1),
		y1: Math.min(coverage.y1, maxY + 1),
	});
	return { coverage, clip };
}

/** Most alpha slots and strips a layout inside a tile-aligned clip can produce: every tile covered, each its own strip. */
function layoutBound(clip: ClipRect): { slots: number; strips: number } {
	const tiles =
		((clip.x1 - clip.x0) / TILE_SIZE) * ((clip.y1 - clip.y0) / TILE_SIZE);
	return { slots: tiles * TILE_SIZE, strips: tiles };
}

function alignToTiles(rect: ClipRect): ClipRect {
	const x0 = Math.floor(rect.x0 / TILE_SIZE) * TILE_SIZE;
	const y0 = Math.floor(rect.y0 / TILE_SIZE) * TILE_SIZE;
	return {
		x0,
		y0,
		x1: Math.max(x0 + TILE_SIZE, Math.ceil(rect.x1 / TILE_SIZE) * TILE_SIZE),
		y1: Math.max(y0 + TILE_SIZE, Math.ceil(rect.y1 / TILE_SIZE) * TILE_SIZE),
	};
}

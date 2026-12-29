import type { EditingScope } from "../../../document/editingScope";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type Color,
	type CompoundPath,
	type CubicBezierSegment,
	type CustomElement,
	type FillColor,
	getContainerChildIds,
	type ImageObject,
	type MeshArtObject,
	type Path,
	type PathSegment,
	type RepeatObject,
	type Scene3DElement,
	type TextElement,
	type Vec2,
} from "../../../schema";
import {
	calculateRepeatSourceUnion,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import {
	computeBlendIntermediates,
	resolveBlendSourcePath,
	resolveBlendSpinePath,
} from "../../../utils/geometry/generate/blendInterpolation";
import { applyCornerRadius } from "../../../utils/geometry/generate/cornerRadius";
import {
	computeRepeatInstances,
	repeatGridRegion,
} from "../../../utils/geometry/generate/repeatInstances";
import { resolveSegment } from "../../../utils/geometry/primitives/segment";
import { boundsIntersect } from "../../../utils/geometry/query/hitTest";
import { collectMeshEdgeCurves } from "../../../utils/geometry/reshape/meshHandle";
import {
	type MeshWarpResolution,
	warpMeshChildren,
} from "../../../utils/geometry/reshape/meshWarp";
import { mapSegments } from "../../../utils/geometry/reshape/resize";
import {
	type Affine2D,
	applyAffineToPoint,
	composeAffine,
	elementTransformToAffine,
	IDENTITY_AFFINE,
	isIdentityAffine,
} from "../../../utils/geometry/space/affine";
import { toWorldPath } from "../../../utils/geometry/space/worldSegments";
import { neverReached } from "../../../utils/lang";
import {
	BezierInstanceScratch,
	CAP_OFFSET,
	createStrokeBezierPipeline,
	createUnitBezierBuffer,
	MITER_OFFSET,
	UNIT_BEZIER_VERTEX_COUNT,
} from "../../shaders/bezierStrokePipeline";
import { buildOutlineViewGlyphKey } from "../01_caches/cacheKeys";

type RgbaTuple = readonly [number, number, number, number];

interface OutlineIsolationContext {
	editingScopeStack: readonly EditingScope[];
	isolatedElementId: string | null;
	scopedLayerId: string | null;
	isPatternEdit: boolean;
}

export interface OutlineRenderOptions {
	worldBoundsCache?: ReadonlyMap<string, BoundingBox> | null;
	cullBounds?: BoundingBox | null;
	textAxisPathIds?: ReadonlySet<string> | null;
	isolation?: OutlineIsolationContext | null;
}

interface OutlineViewDeps {
	device: GPUDevice;
	viewportBindGroupLayout: GPUBindGroupLayout;
	canvasFormat: GPUTextureFormat;
	getOutlineGlyphPaths: (element: TextElement) => Path[] | null;
	renderGlyphFill: (
		passEncoder: GPURenderPassEncoder,
		segments: CubicBezierSegment[],
		fill: FillColor,
		alphaMultiplier: number,
		cacheKey: string,
		transformIndex: number,
	) => void;
	getTransformIndex: (elementId: string) => number;
}

interface PendingTextFill {
	segments: CubicBezierSegment[];
	fill: FillColor;
	alpha: number;
	cacheKey: string;
	transformIndex: number;
}

const OUTLINE_LINE_WIDTH_CSS_PX = 1.0;
const ISOLATION_DIM_ALPHA = 0.3;
const WARP_GHOST_ALPHA = 0.22;
const WARPED_IMAGE_CURVE_STEPS = 12;
const WARPED_TEXT_GLYPH_TAG = "::outline-mesh-glyph:";

export const OUTLINE_VIEW_COLORS = {
	path: hexToRgba(0x26, 0x26, 0x26),
	"compound-path": hexToRgba(0x0d, 0x94, 0x88),
	text: hexToRgba(0x37, 0x30, 0xa3),
	image: hexToRgba(0x16, 0xa3, 0x4a),
	mesh: hexToRgba(0x93, 0x33, 0xea),
	blend: hexToRgba(0xea, 0x58, 0x0c),
	repeat: hexToRgba(0xdb, 0x27, 0x77),
	scene3d: hexToRgba(0x08, 0x91, 0xb2),
	custom: hexToRgba(0x65, 0xa3, 0x0d),
	mask: hexToRgba(0xdc, 0x26, 0x26),
} as const satisfies Record<string, RgbaTuple>;

const TEXT_FILL_COLOR: FillColor = {
	type: "solid",
	color: rgbaToColor(OUTLINE_VIEW_COLORS.text),
};

export class OutlineViewRenderer {
	private readonly device: GPUDevice;
	private readonly deps: OutlineViewDeps;
	private readonly strokePipeline: GPURenderPipeline;
	private readonly unitBezierBuffer: GPUBuffer;
	private instanceBuffer: GPUBuffer | null = null;
	private instanceBufferCapacity = 0;
	private readonly retiredBuffers: GPUBuffer[] = [];
	private readonly scratch = new BezierInstanceScratch(undefined, 512);
	private activeCullBounds: BoundingBox | null = null;
	private activeWorldBoundsCache: ReadonlyMap<string, BoundingBox> | null =
		null;
	private activeTextAxisPathIds: ReadonlySet<string> | null = null;
	private activeEditingScopeStack: readonly EditingScope[] = [];
	private activeScopeTargetId: string | null = null;
	private readonly blendMemo = new WeakMap<
		BlendObject,
		{
			sourceRefs: readonly (AnyArtObject | undefined)[];
			spineRef: AnyArtObject | undefined;
			spineSource: Path | null;
			bakedObjects: Path[];
			intermediates: Path[][];
		}
	>();
	private readonly meshMemo = new WeakMap<
		MeshArtObject,
		{
			descendantRefs: readonly unknown[];
			resolution: MeshWarpResolution;
		}
	>();

	public constructor(deps: OutlineViewDeps) {
		this.device = deps.device;
		this.deps = deps;
		this.strokePipeline = createStrokeBezierPipeline(
			deps.device,
			deps.viewportBindGroupLayout,
			deps.canvasFormat,
			"Outline View Bezier Pipeline",
		);
		this.unitBezierBuffer = createUnitBezierBuffer(
			deps.device,
			"Outline View Unit Bezier Buffer",
		);
	}

	public beginFrame(): void {
		for (const buf of this.retiredBuffers) {
			buf.destroy();
		}
		this.retiredBuffers.length = 0;
	}

	public render(
		passEncoder: GPURenderPassEncoder,
		viewportBindGroup: GPUBindGroup,
		layerPlans: readonly {
			readonly id?: string;
			readonly elements: readonly AnyArtObject[];
		}[],
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache,
		zoom: number,
		pixelRatio: number,
		options?: OutlineRenderOptions,
	): void {
		this.scratch.reset();
		this.activeCullBounds = options?.cullBounds ?? null;
		this.activeWorldBoundsCache = options?.worldBoundsCache ?? null;
		this.activeTextAxisPathIds = options?.textAxisPathIds ?? null;

		const isolation = options?.isolation ?? null;
		this.activeEditingScopeStack = isolation?.editingScopeStack ?? [];
		const scopedLayerId = isolation?.scopedLayerId ?? null;
		const isPatternEdit = isolation?.isPatternEdit === true;
		this.activeScopeTargetId =
			scopedLayerId == null
				? (isolation?.isolatedElementId ??
					this.activeEditingScopeStack.at(-1)?.id ??
					null)
				: null;

		const textFills: PendingTextFill[] = [];
		const halfWidth = (OUTLINE_LINE_WIDTH_CSS_PX * pixelRatio) / 2 / zoom;

		try {
			for (const layerPlan of layerPlans) {
				if (
					isPatternEdit &&
					scopedLayerId != null &&
					layerPlan.id !== scopedLayerId
				) {
					continue;
				}
				const initialAlpha =
					scopedLayerId != null
						? layerPlan.id === scopedLayerId
							? 1.0
							: ISOLATION_DIM_ALPHA
						: this.activeScopeTargetId != null
							? ISOLATION_DIM_ALPHA
							: 1.0;

				for (const element of layerPlan.elements) {
					this.collectElement(
						element,
						IDENTITY_AFFINE,
						null,
						initialAlpha,
						false,
						elementsMap,
						localBoundsCache,
						halfWidth,
						textFills,
					);
				}
			}
		} finally {
			this.activeCullBounds = null;
			this.activeWorldBoundsCache = null;
			this.activeTextAxisPathIds = null;
			this.activeEditingScopeStack = [];
			this.activeScopeTargetId = null;
		}

		// The filled glyphs come first, so that the outlines lie over them.
		for (const fill of textFills) {
			this.deps.renderGlyphFill(
				passEncoder,
				fill.segments,
				fill.fill,
				fill.alpha,
				fill.cacheKey,
				fill.transformIndex,
			);
		}

		const instanceCount = this.scratch.instanceCount;
		if (instanceCount === 0) return;

		const data = this.scratch.view;
		const buffer = this.ensureInstanceBuffer(data.byteLength);
		this.device.queue.writeBuffer(buffer, 0, data);

		passEncoder.setPipeline(this.strokePipeline);
		passEncoder.setBindGroup(0, viewportBindGroup);
		passEncoder.setVertexBuffer(0, this.unitBezierBuffer);
		passEncoder.setVertexBuffer(1, buffer);
		passEncoder.draw(UNIT_BEZIER_VERTEX_COUNT, instanceCount, 0, 0);
	}

	public destroy(): void {
		this.beginFrame();
		this.unitBezierBuffer.destroy();
		this.instanceBuffer?.destroy();
		this.instanceBuffer = null;
		this.instanceBufferCapacity = 0;
	}

	private collectElement(
		element: AnyArtObject,
		parentAffine: Affine2D,
		colorOverride: RgbaTuple | null,
		alpha: number,
		hasCustomAffine: boolean,
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache,
		halfWidth: number,
		textFills: PendingTextFill[],
	): void {
		if (element.visible === false) return;
		if (element.isGuide === true) return;

		const effectiveAlpha =
			this.activeScopeTargetId != null &&
			element.id === this.activeScopeTargetId
				? 1.0
				: alpha;

		// Only leaf elements without masks can rely on SpatialIndex bounds for
		// element-level culling: containers may wrap nested clip groups or boolean
		// subtraction cutters whose raw outline extends outside the clipped box.
		if (
			!hasCustomAffine &&
			this.activeCullBounds !== null &&
			isCullableLeaf(element) &&
			!element.mask?.elementIds.length
		) {
			const cachedBounds = this.activeWorldBoundsCache?.get(element.id);
			if (
				cachedBounds &&
				!boundsIntersect(cachedBounds, this.activeCullBounds)
			) {
				return;
			}
		}

		const ownAffine = elementTransformToAffine(element.transform);
		const worldAffine = isIdentityAffine(parentAffine)
			? ownAffine
			: isIdentityAffine(ownAffine)
				? parentAffine
				: composeAffine(parentAffine, ownAffine);

		switch (element.type) {
			case "path": {
				const pathColor =
					colorOverride ??
					(this.activeTextAxisPathIds?.has(element.id)
						? OUTLINE_VIEW_COLORS.text
						: OUTLINE_VIEW_COLORS.path);
				this.emitSegments(
					resolveCornerFillets(element.segments),
					worldAffine,
					pathColor,
					effectiveAlpha,
					halfWidth,
				);
				break;
			}
			case "compound-path": {
				this.collectCompoundPath(
					element,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS["compound-path"],
					effectiveAlpha,
					elementsMap,
					halfWidth,
				);
				break;
			}
			case "group": {
				for (const childId of element.childIds) {
					const child = elementsMap.get(childId);
					if (!child) continue;
					const childColor =
						element.clipPathId === childId
							? OUTLINE_VIEW_COLORS.mask
							: colorOverride;
					this.collectElement(
						child,
						worldAffine,
						childColor,
						effectiveAlpha,
						hasCustomAffine,
						elementsMap,
						localBoundsCache,
						halfWidth,
						textFills,
					);
				}
				break;
			}
			case "text": {
				this.collectText(
					element,
					worldAffine,
					colorOverride,
					effectiveAlpha,
					hasCustomAffine,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
				break;
			}
			case "image": {
				this.emitBoxPlaceholder(
					element,
					element.corners,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS.image,
					effectiveAlpha,
					halfWidth,
				);
				break;
			}
			case "scene3d":
			case "custom": {
				this.emitBoxPlaceholder(
					element,
					undefined,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS[element.type],
					effectiveAlpha,
					halfWidth,
				);
				break;
			}
			case "mesh": {
				this.collectMesh(
					element,
					worldAffine,
					colorOverride,
					effectiveAlpha,
					hasCustomAffine,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
				break;
			}
			case "blend": {
				this.collectBlend(
					element,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS.blend,
					effectiveAlpha,
					elementsMap,
					halfWidth,
				);
				break;
			}
			case "repeat": {
				this.collectRepeat(
					element,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS.repeat,
					effectiveAlpha,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
				break;
			}
			default:
				neverReached(element, "OutlineViewRenderer.collectElement");
		}

		// Render object mask source elements in the mask color so hidden mask shapes stay visible.
		if (
			element.mask &&
			element.mask.enabled !== false &&
			element.mask.elementIds.length > 0
		) {
			for (const maskId of element.mask.elementIds) {
				const maskEl = elementsMap.get(maskId);
				if (!maskEl) continue;
				this.collectElement(
					maskEl,
					worldAffine,
					OUTLINE_VIEW_COLORS.mask,
					effectiveAlpha,
					hasCustomAffine,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
			}
		}
	}

	private collectCompoundPath(
		compoundPath: CompoundPath,
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		elementsMap: Map<string, AnyArtObject>,
		halfWidth: number,
	): void {
		for (const source of compoundPath.sources) {
			const srcEl = elementsMap.get(source.id);
			if (!srcEl || srcEl.visible === false) continue;
			const srcAffine = composeAffine(
				worldAffine,
				elementTransformToAffine(srcEl.transform),
			);
			if (srcEl.type === "path") {
				this.emitSegments(
					resolveCornerFillets(srcEl.segments),
					srcAffine,
					color,
					alpha,
					halfWidth,
				);
			} else if (srcEl.type === "compound-path") {
				this.collectCompoundPath(
					srcEl,
					srcAffine,
					color,
					alpha,
					elementsMap,
					halfWidth,
				);
			}
		}
	}

	private collectText(
		element: TextElement,
		worldAffine: Affine2D,
		colorOverride: RgbaTuple | null,
		alpha: number,
		hasCustomAffine: boolean,
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache,
		halfWidth: number,
		textFills: PendingTextFill[],
	): void {
		if (element.clipPathId) {
			const clipEl = elementsMap.get(element.clipPathId);
			if (clipEl) {
				this.collectElement(
					clipEl,
					hasCustomAffine ? worldAffine : IDENTITY_AFFINE,
					OUTLINE_VIEW_COLORS.mask,
					alpha,
					hasCustomAffine,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
			}
		}

		const glyphs = this.deps.getOutlineGlyphPaths(element);
		if (!glyphs || glyphs.length === 0) return;

		const fill: FillColor = colorOverride
			? { type: "solid", color: rgbaToColor(colorOverride) }
			: TEXT_FILL_COLOR;

		// When drawn under a custom affine (e.g. inside a RepeatObject), bake the
		// affine into the glyph segments and draw with identity transform slot 0.
		if (hasCustomAffine) {
			for (const glyph of glyphs) {
				if (glyph.segments.length === 0) continue;
				textFills.push({
					segments: mapSegments(glyph.segments, worldAffine),
					fill,
					alpha,
					cacheKey: buildOutlineViewGlyphKey(
						element.id,
						"transformed-text",
						textFills.length,
					),
					transformIndex: 0,
				});
			}
			return;
		}

		const transformIndex = this.deps.getTransformIndex(element.id);
		for (let i = 0; i < glyphs.length; i++) {
			const glyph = glyphs[i];
			if (glyph.segments.length === 0) continue;
			textFills.push({
				segments: glyph.segments,
				fill,
				alpha,
				cacheKey: buildOutlineViewGlyphKey(element.id, "text", i),
				transformIndex,
			});
		}
	}

	private collectMesh(
		mesh: MeshArtObject,
		worldAffine: Affine2D,
		colorOverride: RgbaTuple | null,
		alpha: number,
		hasCustomAffine: boolean,
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache,
		halfWidth: number,
		textFills: PendingTextFill[],
	): void {
		const editingInside = this.activeEditingScopeStack.some(
			(scope) => scope.id === mesh.id,
		);
		const warpAlpha = editingInside ? alpha * WARP_GHOST_ALPHA : alpha;

		// 1. Emit the mesh cage grid edges (including subdivided curved root subcurves).
		const gridColor = colorOverride ?? OUTLINE_VIEW_COLORS.mesh;
		for (const { curve } of collectMeshEdgeCurves(mesh.vertices, mesh.faces)) {
			const p0 = applyAffineToPoint(worldAffine, curve[0]);
			const cp1 = applyAffineToPoint(worldAffine, curve[1]);
			const cp2 = applyAffineToPoint(worldAffine, curve[2]);
			const p1 = applyAffineToPoint(worldAffine, curve[3]);
			this.pushBezier(
				p0.x,
				p0.y,
				cp1.x,
				cp1.y,
				cp2.x,
				cp2.y,
				p1.x,
				p1.y,
				gridColor,
				warpAlpha,
				halfWidth,
			);
		}

		// 2. Emit warped child elements in their own object-type colors.
		const { transients, imageWarps, clipGroups } = this.resolveMeshWarpOutline(
			mesh,
			elementsMap,
		);

		for (const cg of clipGroups) {
			if (cg.clipPath.segments.length > 0) {
				this.emitSegments(
					cg.clipPath.segments,
					worldAffine,
					OUTLINE_VIEW_COLORS.mask,
					warpAlpha,
					halfWidth,
				);
			}
		}

		for (const transient of transients) {
			if (transient.type === "path" && isWarpedTextGlyph(transient.id)) {
				if (transient.segments.length === 0) continue;
				const fill: FillColor = colorOverride
					? { type: "solid", color: rgbaToColor(colorOverride) }
					: TEXT_FILL_COLOR;
				textFills.push({
					segments: isIdentityAffine(worldAffine)
						? transient.segments
						: mapSegments(transient.segments, worldAffine),
					fill,
					alpha: warpAlpha,
					cacheKey: buildOutlineViewGlyphKey(
						mesh.id,
						"mesh-text",
						textFills.length,
					),
					transformIndex: 0,
				});
				continue;
			}

			const warpSource =
				transient.type === "image" ? imageWarps.get(transient.id) : undefined;
			if (transient.type === "image" && warpSource) {
				this.emitWarpedImageSourcePlaceholder(
					warpSource,
					worldAffine,
					colorOverride ?? OUTLINE_VIEW_COLORS.image,
					warpAlpha,
					halfWidth,
				);
				continue;
			}

			// Strip `mask` from the flattened transient so `collectElement` does not
			// draw unwarped owner-local mask elements at the mesh's root origin.
			const unmaskedTransient = transient.mask
				? { ...transient, mask: null }
				: transient;
			this.collectElement(
				unmaskedTransient,
				worldAffine,
				colorOverride,
				warpAlpha,
				true,
				elementsMap,
				localBoundsCache,
				halfWidth,
				textFills,
			);
		}

		// When editing inside the mesh container, tools select and drag the stored
		// unwarped children, so draw them at full opacity above the warped ghost.
		if (editingInside) {
			for (const childId of mesh.childIds) {
				const child = elementsMap.get(childId);
				if (!child) continue;
				this.collectElement(
					child,
					worldAffine,
					colorOverride,
					alpha,
					hasCustomAffine,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
			}
		}
	}

	private collectBlend(
		blend: BlendObject,
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		elementsMap: Map<string, AnyArtObject>,
		halfWidth: number,
	): void {
		if (blend.objectIds.length < 2) return;

		const spineRef = blend.spineSourceId
			? elementsMap.get(blend.spineSourceId)
			: undefined;
		const cached = this.blendMemo.get(blend);
		let spineSource: Path | null;
		let bakedObjects: Path[];
		let intermediates: Path[][];
		if (
			cached &&
			cached.spineRef === spineRef &&
			cached.sourceRefs.length === blend.objectIds.length &&
			blend.objectIds.every(
				(id, i) => elementsMap.get(id) === cached.sourceRefs[i],
			)
		) {
			spineSource = cached.spineSource;
			bakedObjects = cached.bakedObjects;
			intermediates = cached.intermediates;
		} else {
			// Use raw pre-filter key paths (with intrinsic cornerRadius resolved)
			// and our own memo rather than `cacheManager.blend` so toggling outline
			// view never thrashes normal rendering's deformed-key BlendCache.
			const objects: Path[] = [];
			const sourceRefs = blend.objectIds.map((id) => elementsMap.get(id));
			for (const el of sourceRefs) {
				if (!el) continue;
				const resolved = resolveBlendSourcePath(el, (cid) =>
					elementsMap.get(cid),
				);
				if (resolved) {
					objects.push({
						...resolved,
						segments: resolveCornerFillets(resolved.segments) as PathSegment[],
					});
				}
			}
			if (objects.length < 2) return;

			spineSource =
				resolveBlendSpinePath(blend, (id) => elementsMap.get(id)) ?? null;
			bakedObjects = objects.map((obj) => toWorldPath(obj));
			intermediates = computeBlendIntermediates(
				blend,
				bakedObjects,
				spineSource,
			);
			this.blendMemo.set(blend, {
				sourceRefs,
				spineRef,
				spineSource,
				bakedObjects,
				intermediates,
			});
		}

		for (const keyPath of bakedObjects) {
			this.emitSegments(keyPath.segments, worldAffine, color, alpha, halfWidth);
		}
		for (const pair of intermediates) {
			for (const inter of pair) {
				this.emitSegments(inter.segments, worldAffine, color, alpha, halfWidth);
			}
		}
		if (spineSource) {
			const spineAffine = composeAffine(
				worldAffine,
				elementTransformToAffine(spineSource.transform),
			);
			this.emitSegments(
				resolveCornerFillets(spineSource.segments),
				spineAffine,
				color,
				alpha,
				halfWidth,
			);
		}
	}

	private resolveMeshWarpOutline(
		mesh: MeshArtObject,
		elementsMap: Map<string, AnyArtObject>,
	): MeshWarpResolution {
		if (
			mesh.childIds.length === 0 ||
			mesh.vertices.length < 4 ||
			mesh.faces.length === 0
		) {
			return {
				transients: [],
				imageWarpGrids: new Map(),
				imageWarps: new Map(),
				clipGroups: [],
			};
		}

		const descendantRefs: unknown[] = [];
		const visited = new Set<string>([mesh.id]);
		const stack = [...mesh.childIds];
		while (stack.length > 0) {
			const id = stack.pop();
			if (!id || visited.has(id)) continue;
			visited.add(id);
			const el = elementsMap.get(id);
			descendantRefs.push(el);
			if (!el) continue;
			if (el.type === "text") {
				descendantRefs.push(this.deps.getOutlineGlyphPaths(el));
			}
			const childIds = getContainerChildIds(el);
			if (childIds) stack.push(...childIds);
		}

		const cached = this.meshMemo.get(mesh);
		if (
			cached &&
			cached.descendantRefs.length === descendantRefs.length &&
			descendantRefs.every((ref, i) => ref === cached.descendantRefs[i])
		) {
			return cached.resolution;
		}

		const resolution = warpMeshChildren(mesh, {
			elementsMap,
			getTextGlyphPaths: (el) => {
				const glyphs = this.deps.getOutlineGlyphPaths(el);
				if (!glyphs) return null;
				return glyphs.map((glyph, idx) => ({
					...glyph,
					id: `${el.id}${WARPED_TEXT_GLYPH_TAG}${idx}`,
				}));
			},
			bakeShapeFilters: (path) => [
				path.segments.some((s) => (s.cornerRadius ?? 0) > 0)
					? { ...path, segments: applyCornerRadius(path.segments) }
					: path,
			],
		});
		this.meshMemo.set(mesh, { descendantRefs, resolution });
		return resolution;
	}

	private collectRepeat(
		repeat: RepeatObject,
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		elementsMap: Map<string, AnyArtObject>,
		localBoundsCache: LocalBoundsCache,
		halfWidth: number,
		textFills: PendingTextFill[],
	): void {
		const union = calculateRepeatSourceUnion(
			repeat,
			elementsMap,
			localBoundsCache,
		);
		if (!union || (union.width <= 0 && union.height <= 0)) return;

		const gridRegion =
			repeat.mode === "grid" ? repeatGridRegion(repeat, union) : null;
		if (gridRegion) {
			const gridCorners = [
				{ x: gridRegion.minX, y: gridRegion.maxY },
				{ x: gridRegion.maxX, y: gridRegion.maxY },
				{ x: gridRegion.maxX, y: gridRegion.minY },
				{ x: gridRegion.minX, y: gridRegion.minY },
			] as const;
			this.emitQuadOutline(
				gridCorners,
				worldAffine,
				OUTLINE_VIEW_COLORS.mask,
				alpha,
				halfWidth,
			);
		}

		const center = {
			x: (union.minX + union.maxX) / 2,
			y: (union.minY + union.maxY) / 2,
		};
		const instances = computeRepeatInstances(repeat, center);
		for (const inst of instances) {
			if (gridRegion && !instanceIntersectsBox(union, inst, gridRegion)) {
				continue;
			}
			const instanceAffine = composeAffine(worldAffine, inst);
			for (const srcId of repeat.sourceIds) {
				const src = elementsMap.get(srcId);
				if (!src) continue;
				this.collectElement(
					src,
					instanceAffine,
					color,
					alpha,
					true,
					elementsMap,
					localBoundsCache,
					halfWidth,
					textFills,
				);
			}
		}
	}

	private emitBoxPlaceholder(
		element: ImageObject | Scene3DElement | CustomElement,
		corners: readonly [Vec2, Vec2, Vec2, Vec2] | undefined,
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): void {
		const halfW = element.width / 2;
		const halfH = element.height / 2;
		const localCorners: readonly [
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
		] = corners
			? [
					{ x: corners[0][0], y: corners[0][1] },
					{ x: corners[1][0], y: corners[1][1] },
					{ x: corners[2][0], y: corners[2][1] },
					{ x: corners[3][0], y: corners[3][1] },
				]
			: [
					{ x: element.x - halfW, y: element.y + halfH },
					{ x: element.x + halfW, y: element.y + halfH },
					{ x: element.x + halfW, y: element.y - halfH },
					{ x: element.x - halfW, y: element.y - halfH },
				];
		this.emitQuadWithCross(localCorners, worldAffine, color, alpha, halfWidth);
	}

	private emitWarpedImageSourcePlaceholder(
		warpSource: {
			corners: readonly [Vec2, Vec2, Vec2, Vec2];
			map: (x: number, y: number) => { x: number; y: number };
		},
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): void {
		const [tl, tr, br, bl] = warpSource.corners;
		const emitWarpedChord = (a: Vec2, b: Vec2) => {
			let prev = applyAffineToPoint(worldAffine, warpSource.map(a[0], a[1]));
			for (let s = 1; s <= WARPED_IMAGE_CURVE_STEPS; s++) {
				const t = s / WARPED_IMAGE_CURVE_STEPS;
				const next = applyAffineToPoint(
					worldAffine,
					warpSource.map(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t),
				);
				this.pushLine(prev.x, prev.y, next.x, next.y, color, alpha, halfWidth);
				prev = next;
			}
		};

		emitWarpedChord(tl, tr);
		emitWarpedChord(tr, br);
		emitWarpedChord(br, bl);
		emitWarpedChord(bl, tl);
		emitWarpedChord(tl, br);
		emitWarpedChord(tr, bl);
	}

	private emitQuadOutline(
		localCorners: readonly [
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
		],
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): readonly [
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number },
	] {
		const tl = applyAffineToPoint(worldAffine, localCorners[0]);
		const tr = applyAffineToPoint(worldAffine, localCorners[1]);
		const br = applyAffineToPoint(worldAffine, localCorners[2]);
		const bl = applyAffineToPoint(worldAffine, localCorners[3]);

		this.pushLine(tl.x, tl.y, tr.x, tr.y, color, alpha, halfWidth);
		this.pushLine(tr.x, tr.y, br.x, br.y, color, alpha, halfWidth);
		this.pushLine(br.x, br.y, bl.x, bl.y, color, alpha, halfWidth);
		this.pushLine(bl.x, bl.y, tl.x, tl.y, color, alpha, halfWidth);
		return [tl, tr, br, bl];
	}

	private emitQuadWithCross(
		localCorners: readonly [
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
			{ x: number; y: number },
		],
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): void {
		const [tl, tr, br, bl] = this.emitQuadOutline(
			localCorners,
			worldAffine,
			color,
			alpha,
			halfWidth,
		);
		this.pushLine(tl.x, tl.y, br.x, br.y, color, alpha, halfWidth);
		this.pushLine(tr.x, tr.y, bl.x, bl.y, color, alpha, halfWidth);
	}

	private emitSegments(
		segments: readonly CubicBezierSegment[],
		worldAffine: Affine2D,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): void {
		if (segments.length === 0) return;

		let prevEnd: { x: number; y: number } | undefined;
		let subpathStart: { x: number; y: number } | undefined;

		for (let i = 0; i < segments.length; i++) {
			const seg = segments[i];
			const resolved = resolveSegment(seg, prevEnd);
			if (i === 0 || seg.isMoved) {
				subpathStart = resolved.start;
			}
			prevEnd = resolved.end;

			const p0 = applyAffineToPoint(worldAffine, resolved.start);
			const cp1 = applyAffineToPoint(worldAffine, resolved.cp1);
			const cp2 = applyAffineToPoint(worldAffine, resolved.cp2);
			const p1 = applyAffineToPoint(worldAffine, resolved.end);

			const isDegenerate =
				Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1e-4 &&
				Math.hypot(cp1.x - p0.x, cp1.y - p0.y) < 1e-4 &&
				Math.hypot(cp2.x - p1.x, cp2.y - p1.y) < 1e-4;

			this.pushBezier(
				p0.x,
				p0.y,
				cp1.x,
				cp1.y,
				cp2.x,
				cp2.y,
				p1.x,
				p1.y,
				color,
				alpha,
				halfWidth,
				isDegenerate ? 1 : 0,
			);

			if (seg.isClosed && subpathStart) {
				const closePt = applyAffineToPoint(worldAffine, subpathStart);
				if (Math.hypot(p1.x - closePt.x, p1.y - closePt.y) > 1e-4) {
					this.pushLine(
						p1.x,
						p1.y,
						closePt.x,
						closePt.y,
						color,
						alpha,
						halfWidth,
					);
				}
			}
		}
	}

	private pushLine(
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
	): void {
		this.pushBezier(x1, y1, x1, y1, x2, y2, x2, y2, color, alpha, halfWidth, 0);
	}

	private pushBezier(
		p0x: number,
		p0y: number,
		cp1x: number,
		cp1y: number,
		cp2x: number,
		cp2y: number,
		p1x: number,
		p1y: number,
		color: RgbaTuple,
		alpha: number,
		halfWidth: number,
		cap = 0,
	): void {
		const cull = this.activeCullBounds;
		if (cull !== null) {
			const pad = halfWidth * 2;
			if (
				Math.max(p0x, cp1x, cp2x, p1x) < cull.minX - pad ||
				Math.min(p0x, cp1x, cp2x, p1x) > cull.maxX + pad ||
				Math.max(p0y, cp1y, cp2y, p1y) < cull.minY - pad ||
				Math.min(p0y, cp1y, cp2y, p1y) > cull.maxY + pad
			) {
				return;
			}
		}
		const offset = this.scratch.alloc(1);
		const data = this.scratch.data;
		data[offset] = p0x;
		data[offset + 1] = p0y;
		data[offset + 2] = cp1x;
		data[offset + 3] = cp1y;
		data[offset + 4] = cp2x;
		data[offset + 5] = cp2y;
		data[offset + 6] = p1x;
		data[offset + 7] = p1y;
		data[offset + 8] = color[0];
		data[offset + 9] = color[1];
		data[offset + 10] = color[2];
		data[offset + 11] = color[3] * alpha;
		data[offset + 12] = halfWidth;
		data[offset + 13] = halfWidth;
		data.fill(0, offset + MITER_OFFSET, offset + CAP_OFFSET);
		data[offset + CAP_OFFSET] = cap;
	}

	private ensureInstanceBuffer(byteLength: number): GPUBuffer {
		if (this.instanceBuffer && this.instanceBufferCapacity >= byteLength) {
			return this.instanceBuffer;
		}
		if (this.instanceBuffer) {
			this.retiredBuffers.push(this.instanceBuffer);
		}
		const capacity = Math.max(Math.ceil(byteLength * 1.5), 64 * 1024);
		this.instanceBuffer = this.device.createBuffer({
			label: "Outline View Bezier Instance Buffer",
			size: capacity,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		this.instanceBufferCapacity = capacity;
		return this.instanceBuffer;
	}
}

function hexToRgba(r: number, g: number, b: number, a = 1): RgbaTuple {
	return [r / 255, g / 255, b / 255, a];
}

function rgbaToColor(rgba: RgbaTuple): Color {
	return { type: "rgb", r: rgba[0], g: rgba[1], b: rgba[2], a: rgba[3] };
}

function isCullableLeaf(element: AnyArtObject): boolean {
	return (
		element.type === "path" ||
		element.type === "text" ||
		element.type === "image" ||
		element.type === "scene3d" ||
		element.type === "custom"
	);
}

function isWarpedTextGlyph(id: string): boolean {
	return id.includes(WARPED_TEXT_GLYPH_TAG);
}

function resolveCornerFillets(
	segments: readonly PathSegment[],
): readonly CubicBezierSegment[] {
	return segments.some((s) => (s.cornerRadius ?? 0) > 0)
		? applyCornerRadius(segments as PathSegment[])
		: segments;
}

function instanceIntersectsBox(
	sourceBox: { minX: number; minY: number; maxX: number; maxY: number },
	inst: Affine2D,
	target: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
	const c0 = applyAffineToPoint(inst, { x: sourceBox.minX, y: sourceBox.minY });
	const c1 = applyAffineToPoint(inst, { x: sourceBox.maxX, y: sourceBox.minY });
	const c2 = applyAffineToPoint(inst, { x: sourceBox.maxX, y: sourceBox.maxY });
	const c3 = applyAffineToPoint(inst, { x: sourceBox.minX, y: sourceBox.maxY });
	const minX = Math.min(c0.x, c1.x, c2.x, c3.x);
	const maxX = Math.max(c0.x, c1.x, c2.x, c3.x);
	const minY = Math.min(c0.y, c1.y, c2.y, c3.y);
	const maxY = Math.max(c0.y, c1.y, c2.y, c3.y);
	return !(
		maxX < target.minX ||
		minX > target.maxX ||
		maxY < target.minY ||
		minY > target.maxY
	);
}

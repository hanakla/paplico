import { localAppearances } from "../../../document/appearancePresets";
import { createIdentityTransform } from "../../../document/factory";
import {
	type BoundingBox,
	type CubicBezierSegment,
	type FillAppearance,
	type FillParams,
	type Filter,
	isIdentityTransform,
	type Path,
	type StrokeParams,
	type TextElement,
	type TextStyle,
} from "../../../schema";
import type { TextGlyphPath } from "../../../typography/TextRenderer";
import {
	defaultTextStrokeWidth,
	fillAppearanceOf,
	INTRINSIC_FILL,
	resolveTextPaintStack,
} from "../../../typography/textPaint";
import { calculateSegmentListBounds } from "../../../utils/geometry/measure/pathBounds";
import {
	brandLocalBBox,
	brandWorldBBox,
	type WorldBBox,
} from "../../../utils/geometry/primitives/box";
import { appendSubpath } from "../../../utils/geometry/reshape/segment";
import { transformBounds } from "../../../utils/geometry/space/coordinates";
import {
	applyRotate3DToSegments,
	applyRotate3DWithContext,
	createRotate3DProjectionContext,
	type Rotate3DFilter,
} from "../../filters/Rotate3DFilter/Rotate3DFilter";
import type {
	PendingTextPathLoad,
	PipelineType,
	RenderState,
	TextState,
} from "../CanvasLayerTypes";
import { boundsAlmostEqual } from "../pipeline/DocumentCache";

interface TextRendererDeps {
	textState: TextState;
	renderState: RenderState;
	renderPath: (
		passEncoder: GPURenderPassEncoder,
		path: Path,
		alphaMultiplier: number,
		pipelineType: PipelineType,
	) => void;
}

export class TextElementRenderer {
	// Path-cache builds run every frame, so a persistently failing font (e.g. an
	// unresolved family) would spam the console. Log each distinct failure once.
	private readonly loggedPathCacheErrors = new Set<string>();
	private readonly drawPaths = new WeakMap<
		TextElement,
		{
			glyphs: Path[];
			localBounds: BoundingBox;
			paintStyle: TextElement["defaultStyle"];
			paths: readonly Path[];
		}
	>();
	private outlineGlyphMemo = new WeakMap<
		object,
		{ x: number; y: number; paths: Path[] }
	>();

	public constructor(private readonly deps: TextRendererDeps) {}

	public renderText(
		passEncoder: GPURenderPassEncoder,
		element: TextElement,
		alphaMultiplier: number,
		pipelineType: PipelineType = "main",
	): void {
		if (!this.deps.textState.renderer) {
			console.warn("TextRenderer not available, skipping text element");
			return;
		}

		const cached = this.resolveCachedTextEntry(element);
		if (!cached) return;

		this.renderResolvedTextPaths(
			passEncoder,
			element,
			cached.paths,
			cached.localBounds,
			alphaMultiplier,
			pipelineType,
		);
	}

	private renderResolvedTextPaths(
		passEncoder: GPURenderPassEncoder,
		element: TextElement,
		paths: Path[],
		localBounds: BoundingBox,
		alphaMultiplier: number,
		pipelineType: PipelineType,
	): void {
		this.syncTextBoundsIfNeeded(element, localBounds);
		const ox = element.x;
		const oy = element.y;

		// Axis path appearances render as an underlay so the text stays on top
		this.renderAxisAppearanceUnderlay(
			passEncoder,
			element,
			alphaMultiplier,
			pipelineType,
			ox,
			oy,
		);

		for (const drawPath of this.retainedDrawPaths(
			element,
			paths,
			localBounds,
		)) {
			this.deps.renderPath(
				passEncoder,
				drawPath,
				alphaMultiplier,
				pipelineType,
			);
		}
	}

	/**
	 * The paths a text is drawn as, placed in the text's space with its
	 * geometry filters attached. They are kept for as long as the text, its
	 * glyph outlines and its paint style stay the same objects, so a frame
	 * that leaves the text alone draws the paths the last one drew and every
	 * cache keyed on them still holds.
	 */
	private retainedDrawPaths(
		element: TextElement,
		glyphs: Path[],
		localBounds: BoundingBox,
	): readonly Path[] {
		const paintStyle =
			this.deps.textState.renderer?.getFlowHead(element).defaultStyle ??
			element.defaultStyle;
		const retained = this.drawPaths.get(element);
		if (
			retained?.glyphs === glyphs &&
			retained.localBounds === localBounds &&
			retained.paintStyle === paintStyle
		) {
			return retained.paths;
		}
		const ox = element.x;
		const oy = element.y;
		const worldBounds = toWorldBounds(localBounds, ox, oy);
		const geometryFilters = localAppearances(element.filters).filter(
			(f) =>
				f.processor !== "fill" &&
				f.processor !== "stroke" &&
				f.processor !== "content",
		);
		const sharedRotate3DFilters = geometryFilters.filter(
			(f) => f.processor === "3d-rotate" && f.enabled !== false,
		) as Rotate3DFilter[];
		const perPathGeometryFilters = geometryFilters.filter(
			(f) => f.processor !== "3d-rotate",
		);
		const sharedRotate3DContexts = sharedRotate3DFilters.map((filter) =>
			createRotate3DProjectionContext(
				filter.paramData.params,
				glyphs.flatMap((path) => offsetSegments(path.segments, ox, oy)),
				worldBounds,
			),
		);

		const paths = this.resolveDrawPaths(element, glyphs).map((drawPath) => {
			let segments = offsetSegments(drawPath.segments, ox, oy);
			for (const [filterIndex, filter] of sharedRotate3DFilters.entries()) {
				const context = sharedRotate3DContexts[filterIndex];
				segments = context
					? (applyRotate3DWithContext(segments, context) as Path["segments"])
					: (applyRotate3DToSegments(
							segments,
							filter.paramData.params,
							worldBounds,
						) as Path["segments"]);
			}
			return {
				...drawPath,
				filters: [...perPathGeometryFilters, ...(drawPath.filters ?? [])],
				segments,
			};
		});
		this.drawPaths.set(element, { glyphs, localBounds, paintStyle, paths });
		return paths;
	}

	private resolveDrawPaths(element: TextElement, glyphs: Path[]): Path[] {
		// Content-derived paint comes from the flow-chain head (the single
		// owner of runs/styles); flow targets have empty content of their own.
		// Per-member appearance filters stay frame-local.
		const paintStyle =
			this.deps.textState.renderer?.getFlowHead(element).defaultStyle ??
			element.defaultStyle;
		return resolveTextElementDrawPaths(element, glyphs, paintStyle);
	}

	/**
	 * Guide axis paths never paint in their own z-slot; when the user applies
	 * appearance filters to one, they render here as an underlay of the bound
	 * text (the text always stays on top). The path's base paint stays
	 * suppressed — only the appearance stack renders, Illustrator-style.
	 * Geometry uses the same pulled-back local space as the glyph paths so
	 * the text's transform re-applies it to the true world position.
	 */
	private renderAxisAppearanceUnderlay(
		passEncoder: GPURenderPassEncoder,
		element: TextElement,
		alphaMultiplier: number,
		pipelineType: PipelineType,
		ox: number,
		oy: number,
	): void {
		if (!element.axisBinding) return;
		const textRenderer = this.deps.textState.renderer;
		const axisPath = textRenderer?.getAxisPathObject?.(element);
		if (!axisPath) return;

		const filters = localAppearances(axisPath.filters).filter(
			(f) => f.enabled !== false && f.processor !== "content",
		);
		if (filters.length === 0) return;

		// Two texts can bind one path — paint the underlay once per frame
		const painted = this.deps.renderState.paintedAxisPathIds;
		if (painted?.has(axisPath.id)) return;
		painted?.add(axisPath.id);

		const segments = textRenderer?.getAxisLocalSegments?.(element);
		if (!segments || segments.length === 0) return;
		const worldSegments = segments.map((seg) => ({
			...seg,
			start: seg.start
				? { ...seg.start, x: seg.start.x + ox, y: seg.start.y + oy }
				: undefined,
			end: { ...seg.end, x: seg.end.x + ox, y: seg.end.y + oy },
		}));

		this.deps.renderPath(
			passEncoder,
			{
				type: "path",
				id: axisPath.id,
				segments: worldSegments,
				// Documents from before the underlay carry the legacy guide-ify
				// opacity 0; the render skip is the hiding mechanism now
				opacity: axisPath.opacity === 0 ? 1 : axisPath.opacity,
				blendMode: axisPath.blendMode,
				transform: createIdentityTransform(),
				filters,
			},
			alphaMultiplier,
			pipelineType,
		);
	}

	/**
	 * Warp-ready glyph outline paths for a mesh warp container's text child:
	 * element-local space (x/y NOT applied), split and painted the same way
	 * renderResolvedTextPaths draws them. Returns null while the async
	 * glyph layout is pending (a follow-up render is requested).
	 */
	public getWarpGlyphPaths(element: TextElement): Path[] | null {
		if (!this.deps.textState.renderer) return null;
		const cacheKey = this.deps.textState.renderer.computeTextCacheKey(element);
		const cached = this.deps.textState.pathCache.get(cacheKey);
		if (!cached) {
			this.requestTextPathCache(cacheKey, element);
			return null;
		}

		// Geometry filters other than paint are dropped for warped glyphs; the
		// Coons warp replaces them as the deformation of record.
		return this.resolveDrawPaths(element, cached.paths);
	}

	public getOutlineGlyphPaths(element: TextElement): Path[] | null {
		const cached = this.resolveCachedTextEntry(element);
		if (!cached) return null;

		this.syncTextBoundsIfNeeded(element, cached.localBounds);
		const ox = element.x;
		const oy = element.y;
		const memo = this.outlineGlyphMemo.get(cached);
		if (memo && Object.is(memo.x, ox) && Object.is(memo.y, oy)) {
			return memo.paths;
		}
		const paths = cached.paths.map((glyph) => ({
			...glyph,
			segments: offsetSegments(glyph.segments, ox, oy),
		}));
		this.outlineGlyphMemo.set(cached, { x: ox, y: oy, paths });
		return paths;
	}

	private resolveCachedTextEntry(
		element: TextElement,
	): { paths: Path[]; localBounds: BoundingBox } | null {
		const textRenderer = this.deps.textState.renderer;
		if (!textRenderer) return null;

		const cacheKey = textRenderer.computeTextCacheKey(element);
		const cached = this.deps.textState.pathCache.get(cacheKey);
		if (cached) {
			clearStaleEntriesForElement(
				this.deps.textState.stalePathCache,
				element.id,
			);
			return cached;
		}

		this.requestTextPathCache(cacheKey, element);
		return (
			this.deps.textState.stalePathCache.get(cacheKey) ??
			findStaleByElementId(this.deps.textState.stalePathCache, element.id) ??
			null
		);
	}

	/** Lay out `element` unless its outlines are cached, and wait for them. */
	public async ensureTextPaths(element: TextElement): Promise<void> {
		const { renderer, pathCache } = this.deps.textState;
		if (!renderer) return;
		const cacheKey = renderer.computeTextCacheKey(element);
		if (pathCache.has(cacheKey)) return;

		try {
			await this.loadTextPaths(renderer, cacheKey, element).done;
		} catch (err) {
			console.error("Failed to build text path cache:", err);
		}
	}

	/** Lay out `element` in the background and redraw this canvas when the
	 *  outlines land, even when another canvas started the layout. */
	public requestTextPathCache(cacheKey: string, element: TextElement): void {
		const { renderer, onRequestRender } = this.deps.textState;
		if (!renderer) return;

		const load = this.loadTextPaths(renderer, cacheKey, element);
		if (onRequestRender) load.waiters.add(onRequestRender);
		load.done.catch((err) => {
			const key = String(err instanceof Error ? err.message : err);
			if (!this.loggedPathCacheErrors.has(key)) {
				this.loggedPathCacheErrors.add(key);
				console.error("Failed to build text path cache:", err);
			}
		});
	}

	public syncTextBoundsIfNeeded(
		element: TextElement,
		localBounds: BoundingBox,
	): void {
		if (
			!this.deps.textState.onTextBoundsComputed ||
			!this.deps.renderState.boundsCache
		) {
			return;
		}

		// Bound texts hit-test on their whole axis region, not just glyph ink.
		// Syncing ink-only bounds would drop the empty region area out of the
		// spatial index, making it unclickable with the text tool.
		const syncBounds = element.axisBinding
			? unionWithAxisBounds(
					localBounds,
					this.deps.textState.renderer?.getAxisLocalSegments(element) ?? null,
				)
			: localBounds;

		const worldBounds = toWorldBounds(syncBounds, element.x, element.y);

		// worldBounds is element-position-offset (same coordinate space as
		// calculateLocalElementBounds), not yet transformed by element.transform.
		const preTransformBounds = brandLocalBBox(worldBounds);

		// Update ViewportManager's local bounds cache so bounds and culling
		// use the precise text layout bounds instead of the initial estimate.
		this.deps.renderState.localBoundsCache?.set(element.id, preTransformBounds);

		// Apply element.transform so the BBox matches the vertex-shader rendering position.
		const transformedBounds = isIdentityTransform(element.transform)
			? worldBounds
			: brandWorldBBox(transformBounds(worldBounds, element.transform));
		const cachedBounds = this.deps.renderState.boundsCache.get(element.id);
		if (cachedBounds && boundsAlmostEqual(cachedBounds, transformedBounds)) {
			return;
		}
		this.deps.textState.onTextBoundsComputed(
			element.id,
			transformedBounds,
			preTransformBounds,
		);
	}

	/**
	 * The layout in flight for `cacheKey`, started if there is none. The
	 * caches are captured up front: the canvas may switch to another
	 * document's scope before the layout lands.
	 */
	private loadTextPaths(
		renderer: NonNullable<TextState["renderer"]>,
		cacheKey: string,
		element: TextElement,
	): PendingTextPathLoad {
		const { pathCache, pendingPathLoads } = this.deps.textState;
		const inFlight = pendingPathLoads.get(cacheKey);
		if (inFlight) return inFlight;

		const load: PendingTextPathLoad = {
			done: Promise.resolve(),
			waiters: new Set(),
		};
		const settle = () => {
			if (pendingPathLoads.get(cacheKey) !== load) return false;
			pendingPathLoads.delete(cacheKey);
			return true;
		};
		load.done = renderer.textElementToPaths(element).then(
			(result) => {
				// An invalidation dropped this load: a newer one owns the key.
				if (!settle()) return;
				const localBounds = toLocalBounds(result.bounds, element.x, element.y);
				pathCache.set(cacheKey, { paths: result.paths, localBounds });
				for (const notify of load.waiters) notify();
			},
			(err) => {
				settle();
				throw err;
			},
		);
		pendingPathLoads.set(cacheKey, load);
		return load;
	}
}

/**
 * The paths a text is drawn as, in paint order and in element-local space
 * before the text's x/y offset, each carrying the fills and strokes it is
 * painted with and the text's opacity and blend. `paintStyle` is the default
 * style of the text's flow-chain head.
 */
export function resolveTextElementDrawPaths(
	element: TextElement,
	glyphs: TextGlyphPath[],
	paintStyle: TextStyle,
): Path[] {
	return resolveTextDrawPaths({
		elementId: element.id,
		glyphs,
		elementFilters: localAppearances(element.filters),
		defaultFill: paintStyle.fill ?? null,
		defaultStroke: paintStyle.stroke ?? null,
		defaultBrushWidth: defaultTextStrokeWidth(paintStyle),
	}).map((path) => ({
		...path,
		opacity: element.opacity,
		blendMode: element.blendMode,
	}));
}

/**
 * Split a text into the paths it is drawn as, in paint order.
 *
 * A fill or stroke of the element paints every glyph as one multi-subpath
 * path, so a gradient spans the text and a stroke lies over all the fills
 * below it. The glyphs' own fill paints where the paint stack places it, one
 * path per distinct fill, then each color glyph layer in its own fill. A text
 * whose glyphs share one fill yields a single path carrying the whole stack.
 */
export function resolveTextDrawPaths(opts: {
	elementId: string;
	glyphs: TextGlyphPath[];
	elementFilters: Filter[];
	defaultFill: FillParams["fill"] | null;
	defaultStroke: StrokeParams["strokeColor"] | null;
	defaultBrushWidth: number;
}): Path[] {
	const { elementId, glyphs } = opts;
	if (glyphs.length === 0) return [];

	const runs = groupGlyphsByFill(glyphs, opts.defaultFill);
	const wholeText = runs.length === 1 ? runs[0].segments : [];
	if (runs.length > 1) {
		for (const glyph of glyphs) appendSubpath(wholeText, glyph.segments);
	}

	const units: { segments: Path["segments"]; filters: Filter[] }[] = [];
	let wholeTextPaint: Filter[] = [];
	const flushWholeTextPaint = () => {
		if (wholeTextPaint.length === 0) return;
		units.push({ segments: wholeText, filters: wholeTextPaint });
		wholeTextPaint = [];
	};
	for (const entry of resolveTextPaintStack(opts)) {
		if (entry !== INTRINSIC_FILL) {
			wholeTextPaint.push(entry);
			continue;
		}
		if (runs.length === 1) {
			if (runs[0].fill) wholeTextPaint.push(runs[0].fill);
			continue;
		}
		flushWholeTextPaint();
		for (const run of runs) {
			if (run.fill) units.push({ segments: run.segments, filters: [run.fill] });
		}
	}
	flushWholeTextPaint();

	return units.map((unit, index) => ({
		...glyphs[0],
		id: `${elementId}-text-run-${index}`,
		filters: unit.filters,
		segments: unit.segments,
	}));
}

/**
 * The glyphs of a text that share one intrinsic fill, as one outline, or one
 * layer of a color glyph.
 */
interface TextFillRun {
	/** Per-run fill entry, else the default style's fill; null paints nothing. */
	fill: FillAppearance | null;
	segments: Path["segments"];
}

function groupGlyphsByFill(
	glyphs: TextGlyphPath[],
	defaultFill: FillParams["fill"] | null,
): TextFillRun[] {
	// Glyphs of one run share the fill object, so serialize each object once.
	const fillKeys = new Map<FillParams["fill"], string>();
	const runs = new Map<string, TextFillRun>();
	// Color glyph layers overlap each other, so merging the layers that share
	// a fill would paint them out of order.
	const colorLayers: TextFillRun[] = [];
	const defaultAppearance =
		defaultFill == null ? null : fillAppearanceOf(defaultFill);
	for (const glyph of glyphs) {
		const runFill = localAppearances(glyph.filters).find(
			(f): f is FillAppearance => f.processor === "fill",
		);
		if (glyph.colorLayer) {
			colorLayers.push({
				fill: runFill ?? defaultAppearance,
				segments: glyph.segments,
			});
			continue;
		}
		let key = "";
		if (runFill) {
			const fill = runFill.paramData.params.fill;
			key = fillKeys.get(fill) ?? JSON.stringify(fill);
			fillKeys.set(fill, key);
		}
		let run = runs.get(key);
		if (!run) {
			run = {
				fill: runFill ?? defaultAppearance,
				segments: [],
			};
			runs.set(key, run);
		}
		appendSubpath(run.segments, glyph.segments);
	}
	return [...runs.values(), ...colorLayers];
}

/** Shift element-local segments to the element's position. */
function offsetSegments(
	segments: Path["segments"],
	ox: number,
	oy: number,
): Path["segments"] {
	return segments.map((seg) => ({
		...seg,
		start: seg.start
			? { ...seg.start, x: seg.start.x + ox, y: seg.start.y + oy }
			: undefined,
		end: { ...seg.end, x: seg.end.x + ox, y: seg.end.y + oy },
	}));
}

function findStaleByElementId(
	staleCache: Map<string, { paths: Path[]; localBounds: BoundingBox }>,
	elementId: string,
): { paths: Path[]; localBounds: BoundingBox } | undefined {
	// Latest entry wins: during rapid typing several generations pile up and
	// the oldest snapshot would freeze the visible text until typing stops
	let latest: { paths: Path[]; localBounds: BoundingBox } | undefined;
	for (const [key, entry] of staleCache) {
		if (key.startsWith(`${elementId}:`)) latest = entry;
	}
	return latest;
}

function clearStaleEntriesForElement(
	staleCache: Map<string, unknown>,
	elementId: string,
): void {
	for (const key of staleCache.keys()) {
		if (key.startsWith(`${elementId}:`)) staleCache.delete(key);
	}
}

function toLocalBounds(bounds: BoundingBox, x: number, y: number): BoundingBox {
	return {
		minX: bounds.minX - x,
		minY: bounds.minY - y,
		maxX: bounds.maxX - x,
		maxY: bounds.maxY - y,
		width: bounds.width,
		height: bounds.height,
	};
}

/**
 * Union glyph-ink bounds with the axis path's local bounds. Returns the ink
 * bounds unchanged when the axis geometry can't be resolved.
 */
function unionWithAxisBounds(
	localBounds: BoundingBox,
	axisSegments: CubicBezierSegment[] | null,
): BoundingBox {
	const axis = axisSegments ? calculateSegmentListBounds(axisSegments) : null;
	if (!axis) return localBounds;
	const minX = Math.min(localBounds.minX, axis.minX);
	const minY = Math.min(localBounds.minY, axis.minY);
	const maxX = Math.max(localBounds.maxX, axis.maxX);
	const maxY = Math.max(localBounds.maxY, axis.maxY);
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function toWorldBounds(bounds: BoundingBox, x: number, y: number): WorldBBox {
	// Brand boundary: translating local text bounds by element position produces world-space bounds
	return brandWorldBBox({
		minX: bounds.minX + x,
		minY: bounds.minY + y,
		maxX: bounds.maxX + x,
		maxY: bounds.maxY + y,
		width: bounds.width,
		height: bounds.height,
	});
}

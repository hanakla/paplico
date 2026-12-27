import { localAppearances } from "../../../document/appearancePresets";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import { createIdentityTransform } from "../../../document/factory";
import {
	type AnyArtObject,
	type Appearance,
	type BoundingBox,
	type CubicBezierSegment,
	type DocumentResource,
	type FillAppearance,
	type FillParams,
	type Filter,
	getTransform,
	isIdentityTransform,
	type Path,
	type StrokeParams,
	type TextElement,
	type TextStyle,
} from "../../../schema";
import type {
	TextGlyphPath,
	TextRenderer,
} from "../../../typography/TextRenderer";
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
} from "../../../utils/geometry/primitives/box";
import {
	applyRotate3DToSegments,
	applyRotate3DWithContext,
	createRotate3DProjectionContext,
	type Rotate3DParams,
} from "../../../utils/geometry/reshape/rotate3d";
import { appendSubpath } from "../../../utils/geometry/reshape/segment";
import { transformBounds } from "../../../utils/geometry/space/coordinates";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { parseKeyOwnerId } from "../01_caches/cacheKeys";
import type {
	CachedTextPaths,
	DocumentCaches,
	InFlightTextLoad,
	MeasuredTextBounds,
	RetainedTextDraw,
} from "../01_caches/DocumentCaches";
import type { StripCacheVariant } from "../01_caches/StripCache";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { drawPath } from "./drawPath";
import type { PaintResources } from "./paintBindGroup";

type TextLoadCaches = Pick<
	DocumentCaches,
	"textPaths" | "staleTextPaths" | "pendingTextLoads" | "failedTextLoads"
>;

/**
 * Draw a text as filled and stroked glyph paths. A text that is still being
 * laid out keeps its last outlines, or draws nothing when it has none.
 *
 * Returns `true` while the layout or a brush texture is still loading. A
 * layout that failed is tried again at every draw, but it does not count as
 * loading, or it would keep the canvas redrawing forever.
 */
export function drawText(
	device: GPUDevice,
	paintResources: PaintResources,
	filterCapabilities: FilterCapabilityLookup,
	textRenderer: TextRenderer,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	element: TextElement,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	/** Whether the path that the text runs along is drawn beneath it. */
	paintsAxisPath: boolean,
	cacheVariant: StripCacheVariant = "normal",
): boolean {
	const glyphs = resolveTextPaths(textRenderer, docCaches, element);
	let hasPendingAsyncResources = isTextLoading(
		textRenderer,
		docCaches,
		element,
	);
	if (!glyphs) return hasPendingAsyncResources;

	const { paths, bounds } = resolveRetainedTextDraw(
		textRenderer,
		docCaches,
		element,
		glyphs,
	);
	transforms.localBounds.set(element.id, bounds.localBounds);
	docCaches.measuredTextBounds.set(element.id, bounds);

	const underlay = paintsAxisPath
		? resolveAxisUnderlayPath(textRenderer, element)
		: null;
	if (underlay) {
		const isPending = drawPath(
			device,
			paintResources,
			filterCapabilities,
			arena,
			stripRenderer,
			brushRenderer,
			docCaches,
			canvasTargetCaches,
			transforms,
			resources,
			pass,
			underlay,
			transformIndex,
			maskBindGroup,
			alphaMultiplier,
			false,
			cacheVariant,
		);
		hasPendingAsyncResources ||= isPending;
	}

	for (const path of paths) {
		const isPending = drawPath(
			device,
			paintResources,
			filterCapabilities,
			arena,
			stripRenderer,
			brushRenderer,
			docCaches,
			canvasTargetCaches,
			transforms,
			resources,
			pass,
			path,
			transformIndex,
			maskBindGroup,
			alphaMultiplier,
			false,
			cacheVariant,
		);
		hasPendingAsyncResources ||= isPending;
	}
	return hasPendingAsyncResources;
}

/**
 * Lay out `element` and store its glyph outlines in `docCaches`. Returns the
 * load in flight for the same text when there is one, and null when the
 * outlines are already stored.
 */
export function loadTextPaths(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches,
	element: TextElement,
): InFlightTextLoad | null {
	const cacheKey = textRenderer.computeTextCacheKey(element);
	if (docCaches.textPaths.has(cacheKey)) return null;
	return startTextLoad(textRenderer, docCaches, cacheKey, element);
}

/**
 * Measure the texts in `objects` that changed since they were last measured
 * and whose outlines are stored, so that the plan does not size anything by
 * their estimated bounds.
 */
export function measureLoadedTexts(
	textRenderer: TextRenderer,
	docCaches: Pick<
		DocumentCaches,
		| "textPaths"
		| "measuredTextBounds"
		| "pendingTextLoads"
		| "measuredTexts"
		| "textDraws"
		| "expandAppearancePresets"
	>,
	objects: Readonly<Record<string, AnyArtObject>>,
): void {
	// Nothing new can be measured until the objects change or a load ends. A
	// large document would otherwise be walked on every frame.
	const { textPaths, pendingTextLoads } = docCaches;
	const last = docCaches.measuredTexts;
	if (
		last?.objects === objects &&
		last.loadedCount === textPaths.size &&
		last.pendingCount === pendingTextLoads.size
	) {
		return;
	}
	docCaches.measuredTexts = {
		objects,
		loadedCount: textPaths.size,
		pendingCount: pendingTextLoads.size,
	};
	// Only a text with stored outlines can be measured.
	for (const id of new Set(textPaths.keys().map(parseKeyOwnerId))) {
		const object = objects[id];
		if (object?.type !== "text") continue;
		const element = docCaches.expandAppearancePresets(object);
		const glyphs = textPaths.get(textRenderer.computeTextCacheKey(element));
		if (!glyphs) continue;
		// The outlines can change without the text, as when the text before it in a
		// chain does.
		const { bounds } = resolveRetainedTextDraw(
			textRenderer,
			docCaches,
			element,
			glyphs,
		);
		docCaches.measuredTextBounds.set(id, bounds);
	}
}

/**
 * The paths that a mesh warps for a text child: split and painted as
 * `drawText` draws them, in the text's own space before its x and y. Geometry
 * filters are left out, because the warp takes their place.
 *
 * Returns null while the outlines are missing, and starts to load them.
 */
export function resolveWarpGlyphPaths(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches,
	element: TextElement,
): Path[] | null {
	const cacheKey = textRenderer.computeTextCacheKey(element);
	const glyphs = docCaches.textPaths.get(cacheKey);
	if (!glyphs) {
		startTextLoad(textRenderer, docCaches, cacheKey, element);
		return null;
	}
	return resolveTextElementDrawPaths(
		element,
		glyphs.paths,
		textRenderer.getFlowHead(element).defaultStyle,
	);
}

/**
 * The outlines of a text where its x and y put them, for a shape that is built
 * from the glyphs. A text that is laid out again keeps its last outlines until
 * then, which `isTextLoading` tells. Returns null when it has none.
 */
export function resolveOutlineGlyphPaths(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches & Pick<DocumentCaches, "placedTextOutlines">,
	element: TextElement,
): readonly Path[] | null {
	const glyphs = resolveTextPaths(textRenderer, docCaches, element);
	if (!glyphs) return null;
	const { x, y } = element;
	const placed = docCaches.placedTextOutlines.get(glyphs);
	if (placed?.x === x && placed.y === y) return placed.paths;
	const paths = glyphs.paths.map((glyph) => ({
		...glyph,
		segments: offsetSegments(glyph.segments, x, y),
	}));
	docCaches.placedTextOutlines.set(glyphs, { x, y, paths });
	return paths;
}

/** Whether new outlines of `element` are on their way. */
export function isTextLoading(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches,
	element: TextElement,
): boolean {
	const cacheKey = textRenderer.computeTextCacheKey(element);
	return (
		docCaches.pendingTextLoads.has(cacheKey) &&
		!docCaches.failedTextLoads.has(cacheKey)
	);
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

/** The outlines that a text is drawn with now, or undefined when it has none.
 *  Loads nothing. */
export function findTextPaths(
	textRenderer: TextRenderer,
	{
		textPaths,
		staleTextPaths,
	}: Pick<DocumentCaches, "textPaths" | "staleTextPaths">,
	element: TextElement,
): CachedTextPaths | undefined {
	const cacheKey = textRenderer.computeTextCacheKey(element);
	return (
		textPaths.get(cacheKey) ??
		staleTextPaths.get(cacheKey) ??
		findLatestStaleTextPaths(staleTextPaths, element.id)
	);
}

// Helpers

/** The outlines of a text. Starts to load them when they are missing, and
 *  returns the last ones the text had until then. */
function resolveTextPaths(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches,
	element: TextElement,
): CachedTextPaths | undefined {
	const cacheKey = textRenderer.computeTextCacheKey(element);
	if (docCaches.textPaths.has(cacheKey)) {
		dropStaleTextPaths(docCaches.staleTextPaths, element.id);
	} else {
		startTextLoad(textRenderer, docCaches, cacheKey, element);
	}
	return findTextPaths(textRenderer, docCaches, element);
}

function startTextLoad(
	textRenderer: TextRenderer,
	docCaches: TextLoadCaches,
	cacheKey: string,
	element: TextElement,
): InFlightTextLoad {
	const { textPaths, pendingTextLoads, failedTextLoads } = docCaches;
	const inFlight = pendingTextLoads.get(cacheKey);
	if (inFlight) return inFlight;

	const waiters = new Set<() => void>();
	// An invalidation drops the load from the map, and a newer load may then
	// own the key. Neither may be overwritten by what this one returns.
	const settle = () => {
		if (pendingTextLoads.get(cacheKey) !== load) return false;
		pendingTextLoads.delete(cacheKey);
		return true;
	};
	const load: InFlightTextLoad = {
		waiters,
		done: textRenderer.textElementToPaths(element).then(
			({ paths, bounds }) => {
				if (!settle()) return;
				failedTextLoads.delete(cacheKey);
				textPaths.set(cacheKey, {
					paths,
					localBounds: offsetBounds(bounds, -element.x, -element.y),
				});
				for (const notify of waiters) notify();
			},
			(error) => {
				if (!settle() || failedTextLoads.has(cacheKey)) return;
				failedTextLoads.add(cacheKey);
				console.error("Failed to build text path cache:", error);
			},
		),
	};
	pendingTextLoads.set(cacheKey, load);
	return load;
}

/**
 * The paths and bounds of a text. They are kept for as long as the text, its
 * glyph outlines and its paint style stay the same objects, so that an
 * unchanged text hands `drawPath` the path objects it already knows.
 */
function resolveRetainedTextDraw(
	textRenderer: TextRenderer,
	docCaches: Pick<DocumentCaches, "textDraws">,
	element: TextElement,
	glyphs: CachedTextPaths,
): RetainedTextDraw {
	// A text that others flow into keeps its content and styles in the first
	// text of the chain.
	const paintStyle = textRenderer.getFlowHead(element).defaultStyle;
	const retained = docCaches.textDraws.get(element);
	if (retained?.glyphs === glyphs && retained.paintStyle === paintStyle) {
		return retained;
	}
	const draw: RetainedTextDraw = {
		glyphs,
		paintStyle,
		paths: placeTextPaths(element, glyphs, paintStyle),
		bounds: measureTextBounds(textRenderer, element, glyphs.localBounds),
	};
	docCaches.textDraws.set(element, draw);
	return draw;
}

/** Move the paths of a text to its x and y. A 3D rotation is baked into them, and
 *  the other geometry filters are attached. */
function placeTextPaths(
	element: TextElement,
	{ paths: glyphs, localBounds }: CachedTextPaths,
	paintStyle: TextStyle,
): Path[] {
	const { x, y } = element;
	const geometryFilters = localAppearances(element.filters).filter(
		({ processor }) =>
			processor !== "fill" && processor !== "stroke" && processor !== "content",
	);
	const perPathFilters = geometryFilters.filter(
		({ processor }) => processor !== "3d-rotate",
	);
	const rotations = geometryFilters.filter(
		(filter): filter is Appearance<Rotate3DParams> =>
			filter.processor === "3d-rotate" && filter.enabled !== false,
	);

	const placedBounds = offsetBounds(localBounds, x, y);
	const glyphSegments =
		rotations.length > 0
			? glyphs.flatMap(({ segments }) => offsetSegments(segments, x, y))
			: [];
	// The whole text turns around one center, so its paths share a projection.
	const projections = rotations.map(({ paramData }) => ({
		params: paramData.params,
		context: createRotate3DProjectionContext(
			paramData.params,
			glyphSegments,
			placedBounds,
		),
	}));

	return resolveTextElementDrawPaths(element, glyphs, paintStyle).map(
		(path) => {
			let segments = offsetSegments(path.segments, x, y);
			for (const { params, context } of projections) {
				segments = context
					? applyRotate3DWithContext(segments, context)
					: applyRotate3DToSegments(segments, params, placedBounds);
			}
			return {
				...path,
				filters: [...perPathFilters, ...(path.filters ?? [])],
				segments,
			};
		},
	);
}

/**
 * Bounds of a text as it was laid out. A text bound to an axis path also
 * covers the path, so that the empty part of its region can be clicked.
 */
function measureTextBounds(
	textRenderer: TextRenderer,
	element: TextElement,
	inkBounds: BoundingBox,
): MeasuredTextBounds {
	const axisSegments = element.axisBinding
		? textRenderer.getAxisLocalSegments(element)
		: null;
	const axisBounds = axisSegments && calculateSegmentListBounds(axisSegments);
	const placed = offsetBounds(
		axisBounds ? unionRects(inkBounds, axisBounds) : inkBounds,
		element.x,
		element.y,
	);
	const transform = getTransform(element);
	return {
		element,
		localBounds: brandLocalBBox(placed),
		worldBounds: brandWorldBBox(
			isIdentityTransform(transform)
				? placed
				: transformBounds(placed, transform),
		),
	};
}

/**
 * The axis path of `element` with its appearances, to draw beneath the text,
 * or null when it has none. The path itself is a guide, so its own place in the
 * draw order stays empty. It lies in the space of the glyphs, and the text's
 * transform puts it where it is stored.
 */
export function resolveAxisUnderlayPath(
	textRenderer: TextRenderer,
	element: TextElement,
): Path | null {
	if (!element.axisBinding) return null;
	const axisPath = textRenderer.getAxisPathObject(element);
	if (!axisPath) return null;

	const filters = localAppearances(axisPath.filters).filter(
		({ enabled, processor }) => enabled !== false && processor !== "content",
	);
	if (filters.length === 0) return null;

	const segments = textRenderer.getAxisLocalSegments(element);
	if (!segments || segments.length === 0) return null;
	return {
		type: "path",
		id: axisPath.id,
		segments: offsetSegments(segments, element.x, element.y),
		// Some documents store opacity 0 on an axis path to hide the guide.
		opacity: axisPath.opacity === 0 ? 1 : axisPath.opacity,
		blendMode: axisPath.blendMode,
		transform: createIdentityTransform(),
		filters,
	};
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
function resolveTextDrawPaths(opts: {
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
		// The part before the first colon is the owner that caches prune by.
		id: `${elementId}::text-run-${index}`,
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
			const { fill } = runFill.paramData.params;
			key = fillKeys.get(fill) ?? JSON.stringify(fill);
			fillKeys.set(fill, key);
		}
		let run = runs.get(key);
		if (!run) {
			run = { fill: runFill ?? defaultAppearance, segments: [] };
			runs.set(key, run);
		}
		appendSubpath(run.segments, glyph.segments);
	}
	return [...runs.values(), ...colorLayers];
}

/** Move the anchors. Control points are offsets from them and stay as is. */
function offsetSegments(
	segments: readonly CubicBezierSegment[],
	dx: number,
	dy: number,
): CubicBezierSegment[] {
	return segments.map((segment) => ({
		...segment,
		start: segment.start
			? {
					...segment.start,
					x: segment.start.x + dx,
					y: segment.start.y + dy,
				}
			: undefined,
		end: { ...segment.end, x: segment.end.x + dx, y: segment.end.y + dy },
	}));
}

function offsetBounds(
	bounds: BoundingBox,
	dx: number,
	dy: number,
): BoundingBox {
	return {
		minX: bounds.minX + dx,
		minY: bounds.minY + dy,
		maxX: bounds.maxX + dx,
		maxY: bounds.maxY + dy,
		width: bounds.width,
		height: bounds.height,
	};
}

function unionRects(
	a: BoundingBox,
	b: Pick<BoundingBox, "minX" | "minY" | "maxX" | "maxY">,
): BoundingBox {
	const minX = Math.min(a.minX, b.minX);
	const minY = Math.min(a.minY, b.minY);
	const maxX = Math.max(a.maxX, b.maxX);
	const maxY = Math.max(a.maxY, b.maxY);
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * The newest stale outlines of a text. Quick typing leaves several
 * generations behind, and the oldest would freeze the visible text.
 */
function findLatestStaleTextPaths(
	staleTextPaths: ReadonlyMap<string, CachedTextPaths>,
	elementId: string,
): CachedTextPaths | undefined {
	let latest: CachedTextPaths | undefined;
	for (const [key, entry] of staleTextPaths) {
		if (key.startsWith(`${elementId}:`)) latest = entry;
	}
	return latest;
}

function dropStaleTextPaths(
	staleTextPaths: Map<string, CachedTextPaths>,
	elementId: string,
): void {
	if (staleTextPaths.size === 0) return;
	for (const key of staleTextPaths.keys()) {
		if (key.startsWith(`${elementId}:`)) staleTextPaths.delete(key);
	}
}

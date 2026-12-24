import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import type { AnyArtObject, BoundingBox, Viewport } from "../../../schema";
import type { TextRenderer } from "../../../typography/TextRenderer";
import {
	boundsIntersectionBox,
	unionBounds,
} from "../../../utils/geometry/primitives/box";
import type { BufferArena } from "../00_gpu/BufferArena";
import { bindRenderPass, type TexelRect } from "../00_gpu/RenderPass";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import {
	computeMaskFingerprint,
	parseKeyOwnerId,
} from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import {
	MAX_ATLASED_MASK_DIM,
	type MaskAtlas,
	type MaskAtlasEntry,
} from "../01_caches/MaskAtlas";
import type { TransformTable } from "../01_caches/TransformTable";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import {
	drawClipSilhouette,
	hasClipSilhouette,
} from "../03_elements/drawClipSilhouette";
import type { PaintResources } from "../03_elements/paintBindGroup";

/**
 * How the sources of a mask are drawn. `silhouette` fills them in white, which
 * is all a clip path needs. `appearance` draws them as they look, so gradients
 * and partial opacity carry into the luminance of an object mask.
 */
type MaskBakeMode = "silhouette" | "appearance";

export interface MaskBakeRequest {
	/** Built with `buildClipMaskKey` or `buildObjectMaskKey`. */
	readonly key: string;
	readonly mode: MaskBakeMode;
	/** Elements drawn into the mask, in draw order. */
	readonly sources: readonly AnyArtObject[];
	/** World region that the mask has to cover. */
	readonly coverBounds: BoundingBox;
	/** Whether the mask is needed outside the drawn region as well. */
	readonly ignoresView?: boolean;
	/** Every element that the drawn content reads, the sources included. */
	readonly dependencyIds: ReadonlySet<string>;
	/** Def that has to be drawn after the mask, because its content uses it. */
	readonly defId?: string | null;
	/** Paint hash by source id. Only `appearance` masks use it. */
	readonly paintHashes?: ReadonlyMap<string, string>;
}

/** Texture size and world region of one mask. */
interface MaskCoverage {
	/** World region that the texels cover exactly. */
	readonly bounds: BoundingBox;
	readonly width: number;
	readonly height: number;
	/** Texels per world unit. */
	readonly effectiveZoom: number;
}

export interface MaskBakeItem {
	readonly sources: readonly AnyArtObject[];
	/** Staged destination of the mask. */
	readonly entry: MaskAtlasEntry;
	/** Where the mask is drawn inside the staging texture. */
	readonly stagingRect: TexelRect;
	/** Maps the mask's world region onto `stagingRect`. */
	readonly viewport: Viewport;
}

/** Masks that are drawn into one staging texture in one render pass. */
export interface MaskBakeBatch {
	readonly mode: MaskBakeMode;
	/** Def whose content uses the masks, null when no def does. */
	readonly defId: string | null;
	readonly label: string;
	readonly stagingWidth: number;
	readonly stagingHeight: number;
	readonly items: readonly MaskBakeItem[];
}

export interface MaskBakePlan {
	/** Keys that `MaskAtlas.get` serves in this render, for
	 *  `MaskAtlas.releaseStaleEntries`. A requested key that is missing here covers
	 *  nothing in the drawn region. */
	readonly coveredKeys: ReadonlySet<string>;
	/** Run in order: draw a batch, then store it, then draw the next one. */
	readonly batches: readonly MaskBakeBatch[];
}

const STAGING_PAGE_SIZE = 4_096;
/** Keeps rounding error from adding a texel at an edge already on the grid. */
const TEXEL_EPSILON = 1e-6;

/**
 * Size a mask for the target it is sampled in.
 *
 * The mask is drawn at the target's zoom and cropped to `drawRegion`, so its
 * memory follows the drawn area. In an unrotated target it also lies on the
 * target's pixel grid, unless it is too large for a texture at that zoom. That
 * gives its edge the coverage of a path drawn straight into the target. Returns null when nothing is left to cover.
 */
export function computeMaskCoverage(
	coverBounds: BoundingBox,
	drawRegion: BoundingBox | null,
	viewport: Viewport,
	targetWidth: number,
	targetHeight: number,
	maxTextureDimension: number,
): MaskCoverage | null {
	const cropped = drawRegion
		? boundsIntersectionBox(coverBounds, drawRegion)
		: coverBounds;
	if (!cropped || cropped.width <= 0 || cropped.height <= 0) return null;

	const { zoom } = viewport;
	const fitsAtZoom =
		cropped.width * zoom <= maxTextureDimension &&
		cropped.height * zoom <= maxTextureDimension;
	const covered =
		viewport.rotation === 0 && fitsAtZoom
			? snapBoundsToTargetPixels(cropped, viewport, targetWidth, targetHeight)
			: cropped;

	const effectiveZoom = Math.min(
		zoom,
		maxTextureDimension / covered.width,
		maxTextureDimension / covered.height,
	);
	if (!Number.isFinite(effectiveZoom) || effectiveZoom <= 0) return null;

	const width = Math.min(
		Math.ceil(covered.width * effectiveZoom - TEXEL_EPSILON),
		maxTextureDimension,
	);
	const height = Math.min(
		Math.ceil(covered.height * effectiveZoom - TEXEL_EPSILON),
		maxTextureDimension,
	);
	if (width <= 0 || height <= 0) return null;

	return {
		bounds: computeTexelBounds(covered, width, height, effectiveZoom),
		width,
		height,
		effectiveZoom,
	};
}

/**
 * Decide which masks have to be drawn, stage their entries in `maskAtlas`, and
 * pack them into batches.
 *
 * Every entry exists once this returns, so the caller can write mask info into
 * element slots before the first batch is drawn. A batch that is planned must
 * also be drawn and stored, or `commitStaged` keeps an entry without content.
 *
 * Silhouettes come first. Appearance masks are grouped by the def whose content
 * uses them, and keep the order of `requests` within a group: one whose content
 * is itself masked has to follow the mask that it reads, and it then lands in a
 * later batch.
 *
 * `drawRegion` is the whole region that the render draws, not only the visible
 * part. Null turns the crop off.
 */
export function planMaskBatches(
	requests: readonly MaskBakeRequest[],
	maskAtlas: Pick<MaskAtlas, "findReusable" | "stage">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	drawRegion: BoundingBox | null,
	viewport: Viewport,
	targetWidth: number,
	targetHeight: number,
	maxTextureDimension: number,
): MaskBakePlan {
	const merged = mergeRequestsByKey(requests);
	const coveredKeys = new Set<string>();
	const silhouettes: MaskToPlace[] = [];
	const appearances: MaskToPlace[] = [];

	for (const request of merged) {
		if (!hasMaskContent(request, elementsMap)) continue;
		const coverage = computeMaskCoverage(
			request.coverBounds,
			request.ignoresView ? null : drawRegion,
			viewport,
			targetWidth,
			targetHeight,
			maxTextureDimension,
		);
		if (!coverage) continue;
		coveredKeys.add(request.key);

		const fingerprint = computeMaskFingerprint({
			maskKey: request.key,
			mode: request.mode,
			sources: request.sources.map(({ id }) => ({
				id,
				paintHash: request.paintHashes?.get(id),
			})),
			texWidth: coverage.width,
			texHeight: coverage.height,
			effectiveZoom: coverage.effectiveZoom,
			coverageBounds: coverage.bounds,
		});
		if (maskAtlas.findReusable(request.key, fingerprint)) continue;

		const entry = maskAtlas.stage({
			maskKey: request.key,
			fingerprint,
			bounds: coverage.bounds,
			width: coverage.width,
			height: coverage.height,
			dependencyIds: request.dependencyIds,
		});
		(request.mode === "silhouette" ? silhouettes : appearances).push({
			request,
			coverage,
			entry,
		});
	}

	const pageSize = Math.min(STAGING_PAGE_SIZE, maxTextureDimension);
	return {
		coveredKeys,
		batches: [
			...packIntoBatches("silhouette", silhouettes, pageSize),
			...Map.groupBy(appearances, ({ request }) => request.defId ?? null)
				.entries()
				.flatMap(([defId, masks]) =>
					packIntoBatches("appearance", masks, pageSize, defId),
				),
		],
	};
}

/**
 * Draw a silhouette batch into `stagingTexture`, which has the canvas format,
 * at least the batch's staging size, and `RENDER_ATTACHMENT | COPY_SRC` usage.
 * Returns the ids of the sources that wait for the outlines of a text.
 */
export function bakeSilhouetteBatch(
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	batch: MaskBakeBatch,
	stagingTexture: GPUTexture,
	paintResources: PaintResources,
	filterCapabilities: FilterCapabilityLookup,
	textRenderer: TextRenderer | null,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): readonly string[] {
	const pendingSourceIds: string[] = [];
	const { transformsBindGroup } = transforms;
	if (!transformsBindGroup) {
		throw new Error(
			"bakeSilhouetteBatch: TransformTable has no GPU bind group",
		);
	}

	const passEncoder = encoder.beginRenderPass({
		label: batch.label,
		colorAttachments: [
			{
				view: stagingTexture.createView(),
				clearValue: { r: 0, g: 0, b: 0, a: 0 },
				loadOp: "clear",
				storeOp: "store",
			},
		],
	});
	for (const { sources, stagingRect, viewport } of batch.items) {
		const { x, y, width, height } = stagingRect;
		passEncoder.setViewport(x, y, width, height, 0, 1);
		const pass = bindRenderPass({
			encoder: passEncoder,
			viewportUniform: arena.acquireViewportUniform(viewport, width, height),
			transformsBindGroup,
			targetFormat: stagingTexture.format,
			cullBounds: null,
			clampRegion: null,
			scissor: stagingRect,
		});
		for (const source of sources) {
			const isPending = drawClipSilhouette(
				device,
				paintResources,
				filterCapabilities,
				textRenderer,
				arena,
				stripRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				elementsMap,
				pass,
				source,
			);
			if (isPending) pendingSourceIds.push(source.id);
		}
	}
	passEncoder.end();
	return pendingSourceIds;
}

export function storeMaskBatch(
	encoder: GPUCommandEncoder,
	batch: MaskBakeBatch,
	stagingTexture: GPUTexture,
): void {
	for (const { entry, stagingRect } of batch.items) {
		encoder.copyTextureToTexture(
			{
				texture: stagingTexture,
				origin: { x: stagingRect.x, y: stagingRect.y },
			},
			{
				texture: entry.texture,
				origin: { x: entry.atlasRect?.x ?? 0, y: entry.atlasRect?.y ?? 0 },
			},
			{ width: stagingRect.width, height: stagingRect.height },
		);
	}
}

// Helpers

interface PlacedMask {
	readonly item: MaskBakeItem;
	readonly maskKey: string;
}

interface MaskToPlace {
	readonly request: MaskBakeRequest;
	readonly coverage: MaskCoverage;
	readonly entry: MaskAtlasEntry;
}

/** Several groups can share one clip path, so their masks become one that
 *  covers all of them. */
function mergeRequestsByKey(
	requests: readonly MaskBakeRequest[],
): MaskBakeRequest[] {
	const merged = new Map<string, MaskBakeRequest>();
	for (const request of requests) {
		const existing = merged.get(request.key);
		if (!existing) {
			merged.set(request.key, request);
			continue;
		}
		merged.set(request.key, {
			...existing,
			coverBounds:
				unionBounds([
					{ bounds: existing.coverBounds },
					{ bounds: request.coverBounds },
				]) ?? existing.coverBounds,
			ignoresView: existing.ignoresView || request.ignoresView,
			dependencyIds: existing.dependencyIds.union(request.dependencyIds),
		});
	}
	return [...merged.values()];
}

/** Whether a mask can cover anything. The look of `appearance` sources is not
 *  known before they are drawn. */
export function hasMaskContent(
	{ mode, sources }: Pick<MaskBakeRequest, "mode" | "sources">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	if (mode === "appearance") return sources.length > 0;
	return sources.some((source) => hasClipSilhouette(source, elementsMap));
}

/**
 * Lay masks out in rows on pages of `pageSize`. A page's height is a multiple
 * of MAX_ATLASED_MASK_DIM, so batches of a similar size reuse one staging
 * texture. A mask too large for the shared atlas gets a batch of its own size.
 */
function packIntoBatches(
	mode: MaskBakeMode,
	masks: readonly MaskToPlace[],
	pageSize: number,
	defId: string | null = null,
): MaskBakeBatch[] {
	const batches: MaskBakeBatch[] = [];
	let placed: PlacedMask[] = [];
	let x = 0;
	let y = 0;
	let rowHeight = 0;

	const closePage = () => {
		if (placed.length === 0) return;
		batches.push(
			createBatch(
				mode,
				defId,
				placed.map(({ item }) => item),
				pageSize,
				Math.min(
					Math.ceil((y + rowHeight) / MAX_ATLASED_MASK_DIM) *
						MAX_ATLASED_MASK_DIM,
					pageSize,
				),
			),
		);
		placed = [];
		x = 0;
		y = 0;
		rowHeight = 0;
	};

	for (const mask of masks) {
		const { width, height } = mask.coverage;
		// Content that is masked reads that mask from its entry, which holds it
		// only after the batch that draws it is stored.
		if (
			mode === "appearance" &&
			placed.some(({ maskKey }) =>
				mask.request.dependencyIds.has(parseKeyOwnerId(maskKey)),
			)
		) {
			closePage();
		}

		if (width > MAX_ATLASED_MASK_DIM || height > MAX_ATLASED_MASK_DIM) {
			batches.push(
				createBatch(mode, defId, [createBakeItem(mask, 0, 0)], width, height),
			);
			continue;
		}

		if (x + width > pageSize) {
			x = 0;
			y += rowHeight;
			rowHeight = 0;
		}
		if (y + height > pageSize) closePage();
		placed.push({
			item: createBakeItem(mask, x, y),
			maskKey: mask.request.key,
		});
		x += width;
		rowHeight = Math.max(rowHeight, height);
	}
	closePage();
	return batches;
}

function createBatch(
	mode: MaskBakeMode,
	defId: string | null,
	items: readonly MaskBakeItem[],
	stagingWidth: number,
	stagingHeight: number,
): MaskBakeBatch {
	const name =
		mode === "silhouette"
			? "Clip Mask Silhouette Batch"
			: "Clip Mask Appearance Batch";
	return {
		mode,
		defId,
		label: `${name} [${items.length}]`,
		stagingWidth,
		stagingHeight,
		items,
	};
}

function createBakeItem(
	{ request, coverage, entry }: MaskToPlace,
	x: number,
	y: number,
): MaskBakeItem {
	const { bounds, width, height, effectiveZoom } = coverage;
	return {
		sources: request.sources,
		entry,
		stagingRect: { x, y, width, height },
		viewport: {
			x: (bounds.minX + bounds.maxX) / 2,
			y: (bounds.minY + bounds.maxY) / 2,
			zoom: effectiveZoom,
			rotation: 0,
		},
	};
}

/** Expand `bounds` outward to the pixel grid of an unrotated target. */
function snapBoundsToTargetPixels(
	bounds: BoundingBox,
	viewport: Viewport,
	targetWidth: number,
	targetHeight: number,
): BoundingBox {
	const { x, y, zoom } = viewport;
	const halfWidth = targetWidth / 2;
	const halfHeight = targetHeight / 2;
	const left = Math.floor(halfWidth + (bounds.minX - x) * zoom + TEXEL_EPSILON);
	const right = Math.ceil(halfWidth + (bounds.maxX - x) * zoom - TEXEL_EPSILON);
	const top = Math.floor(halfHeight + (y - bounds.maxY) * zoom + TEXEL_EPSILON);
	const bottom = Math.ceil(
		halfHeight + (y - bounds.minY) * zoom - TEXEL_EPSILON,
	);
	const minX = x + (left - halfWidth) / zoom;
	const maxX = x + (right - halfWidth) / zoom;
	const minY = y - (bottom - halfHeight) / zoom;
	const maxY = y - (top - halfHeight) / zoom;
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** World region of `width` x `height` texels centered on `covered`. */
function computeTexelBounds(
	covered: BoundingBox,
	width: number,
	height: number,
	effectiveZoom: number,
): BoundingBox {
	const centerX = (covered.minX + covered.maxX) / 2;
	const centerY = (covered.minY + covered.maxY) / 2;
	const worldWidth = width / effectiveZoom;
	const worldHeight = height / effectiveZoom;
	return {
		minX: centerX - worldWidth / 2,
		minY: centerY - worldHeight / 2,
		maxX: centerX + worldWidth / 2,
		maxY: centerY + worldHeight / 2,
		width: worldWidth,
		height: worldHeight,
	};
}

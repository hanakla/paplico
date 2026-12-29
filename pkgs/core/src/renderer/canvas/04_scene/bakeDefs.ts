import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	type AnyArtObject,
	type BoundingBox,
	type CustomElement,
	type DefEntry,
	type Document,
	getContainerChildIds,
	type ImageObject,
	type Viewport,
} from "../../../schema";
import { calculateElementBounds } from "../../../utils/geometry/elementBounds";
import { addReferencedDefIds } from "../01_caches/cacheKeys";
import {
	composeDefContentRevision,
	type DefTextureCache,
	type DefTextureEntry,
	type DefTextureTileSize,
	resolveDefTargetSize,
} from "../01_caches/DefTextureCache";
import {
	findImageSource,
	type ImageTextures,
} from "../01_caches/ImageTextureStore";
import type { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";

/** The defs that the elements of a document are painted with, by use. */
export interface UsedDefIds {
	/** Defs that fills, strokes and filters tile as a pattern. */
	readonly patternIds: ReadonlySet<string>;
	/** Defs that a brush uses as its tip or its grain. */
	readonly brushIds: ReadonlySet<string>;
}

/** One render pass of a def bake. It covers the whole texture. */
export interface DefBakeCell {
	readonly label: string;
	/** The first cell clears the texture to transparent, the others add to it. */
	readonly loadOp: GPULoadOp;
	readonly viewport: Viewport;
}

/** A def that has to be drawn, and how. */
export interface DefBake {
	readonly defId: string;
	readonly revision: string;
	/** Drawn in this order, in every cell, without culling. */
	readonly rootElements: readonly AnyArtObject[];
	/** World region that the texture holds. */
	readonly sourceBounds: BoundingBox;
	/** Texels per world unit. */
	readonly scale: number;
	/**
	 * Descriptor of the destination. `DefTextureCache` keeps the texture, so it
	 * must be created with this exact size and never taken from a pool.
	 */
	readonly texture: GPUTextureDescriptor & {
		readonly size: readonly [number, number];
	};
	readonly cells: readonly DefBakeCell[];
}

/** Names one texture in `DefTextureCache`. */
export interface BrushDefSource {
	readonly defId: string;
	readonly width: number;
	readonly height: number;
}

export interface DefBakePlan {
	/**
	 * Run in order: draw a bake, then store it, then draw the next one. A def
	 * comes after the defs that its own content is painted with.
	 */
	readonly bakes: readonly DefBake[];
	/** Every brush source of the render, whether it is baked again or not. */
	readonly brushSources: readonly BrushDefSource[];
}

/** The size and world region of one texture that a def is needed in. */
interface DefTarget {
	readonly size: DefTextureTileSize;
	readonly source: DefSource;
}

interface DefSource {
	readonly bounds: BoundingBox;
	/** Set when the content has to continue across the edges of its tile. */
	readonly isTiled: boolean;
}

/** Below this zoom a pattern keeps the texture that it has at this zoom. */
const MIN_PATTERN_SCALE = 0.5;

/** The center tile and the neighbours drawn over it, as (x, y) tile steps. */
const TILE_STEPS: readonly (readonly [number, number])[] = [
	[0, 0],
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1],
	[1, 1],
	[1, -1],
	[-1, 1],
	[-1, -1],
];

const CENTER_STEP: readonly (readonly [number, number])[] = [[0, 0]];

/**
 * Find every def that an element is painted with. The content of the defs is
 * part of `elementsMap`, so the defs inside other defs are found as well.
 */
export function collectUsedDefIds(
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: FilterCapabilityLookup,
): UsedDefIds {
	const patternIds = new Set<string>();
	const brushIds = new Set<string>();
	for (const element of elementsMap.values()) {
		addReferencedDefIds(
			element.filters,
			filterCapabilities,
			patternIds,
			brushIds,
		);
	}
	return { patternIds, brushIds };
}

/** The used defs, each after those that its own content is painted with. Their
 *  order is not known without `filterCapabilities`. */
export function sortDefsByDependency(
	{ patternIds, brushIds }: UsedDefIds,
	getRootElementIds: (defId: string) => readonly string[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: FilterCapabilityLookup | null,
): readonly string[] {
	const usedIds = brushIds.union(patternIds);
	if (usedIds.size < 2 || !filterCapabilities) return [...usedIds];
	const sorted = new Set<string>();
	const visited = new Set<string>();
	const visit = (defId: string) => {
		if (visited.has(defId)) return;
		visited.add(defId);
		const { defIds } = collectDefContent(
			getRootElementIds(defId),
			elementsMap,
			filterCapabilities,
		);
		for (const nestedId of defIds) visit(nestedId);
		sorted.add(defId);
	};
	for (const defId of usedIds) visit(defId);
	return [...sorted];
}

/**
 * Decide which defs have to be drawn before the elements that use them.
 *
 * `defRevisions` holds the revision of every used def. Pass null when the
 * revisions are unknown: every def is then drawn again for this render.
 */
export function planDefBakes(
	document: Pick<Document, "defs" | "objects" | "resources">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	usedDefIds: UsedDefIds,
	defRevisions: ReadonlyMap<string, number> | null,
	/** Revision of the presets, which the def revisions do not tell. */
	presetsRevision: number,
	defs: DefTextureCache,
	imageTextures: Pick<ImageTextures, "stateOf">,
	filterCapabilities: FilterCapabilityLookup,
	zoom: number,
	canvasFormat: GPUTextureFormat,
): DefBakePlan {
	const { patternIds, brushIds } = usedDefIds;
	const bakes: DefBake[] = [];
	const brushSources: BrushDefSource[] = [];
	if (patternIds.size === 0 && brushIds.size === 0) {
		return { bakes, brushSources };
	}
	defs.ensureCapacity(patternIds.size + brushIds.size);

	const oneTimeRevision = defRevisions ? 0 : -defs.createOneTimeRevision();
	const revisions = new Map<string, string>();
	const visited = new Set<string>();

	const planTarget = (
		entry: DefEntry,
		revision: string,
		{ size, source }: DefTarget,
	) => {
		if (defs.get(entry.id, revision, size.width, size.height)) return;
		const bake = buildDefBake(
			entry,
			revision,
			elementsMap,
			source,
			size,
			canvasFormat,
		);
		if (bake) bakes.push(bake);
		// An empty def paints nothing, not what it held before.
		else defs.invalidate(entry.id);
	};

	const visit = (defId: string) => {
		if (visited.has(defId)) return;
		visited.add(defId);
		const entry = document.defs?.[defId];
		if (!entry) {
			defs.invalidate(defId);
			return;
		}

		const content = collectDefContent(
			entry.rootElementIds,
			elementsMap,
			filterCapabilities,
		);
		for (const nestedId of content.defIds) visit(nestedId);

		const imageStates = new Map<string, string>();
		for (const image of content.images) {
			const source = findImageSource(image, document);
			if (source) {
				imageStates.set(image.id, imageTextures.stateOf(source, image.id));
			}
		}
		// A def shows the defs inside it, so it changes along with them.
		const revision = [
			composeDefContentRevision(
				defRevisions?.get(defId) ?? oneTimeRevision,
				entry,
				document.objects,
				imageStates,
			),
			`presets${presetsRevision}`,
			...[...content.defIds].flatMap((id) => revisions.get(id) ?? []),
		].join("|");
		revisions.set(defId, revision);
		defs.contentRevisions.set(defId, revision);

		if (brushIds.has(defId)) {
			const target = resolveBrushTarget(entry, elementsMap, zoom);
			if (target) {
				planTarget(entry, revision, target);
				brushSources.push({ defId, ...target.size });
			}
		}
		if (patternIds.has(defId)) {
			const target = resolvePatternTarget(entry, elementsMap, zoom);
			if (target) {
				defs.patternSizes.set(defId, target.size);
				planTarget(entry, revision, target);
			} else {
				defs.patternSizes.delete(defId);
				if (!brushIds.has(defId)) defs.invalidate(defId);
			}
		}
	};
	for (const defId of brushIds) visit(defId);
	for (const defId of patternIds) visit(defId);
	return { bakes, brushSources };
}

/**
 * Hand a drawn def to `defs`. It can be sampled as soon as this returns.
 *
 * `hasPendingAsyncResources` tells that something in the def was still loading
 * when it was drawn. The texture then serves only until the next plan, which
 * draws the def again.
 */
export function storeBakedDef(
	defs: DefTextureCache,
	bake: DefBake,
	texture: GPUTexture,
	hasPendingAsyncResources: boolean,
): DefTextureEntry {
	const [targetWidth, targetHeight] = bake.texture.size;
	return defs.stage({
		defId: bake.defId,
		// The number keeps the texture uid unique, which brushes cache by.
		revision: hasPendingAsyncResources
			? `${bake.revision}|loading${defs.createOneTimeRevision()}`
			: bake.revision,
		targetWidth,
		targetHeight,
		texture,
		tileWorldSize: {
			width: bake.sourceBounds.width,
			height: bake.sourceBounds.height,
		},
	});
}

/**
 * Point the brushes at the def textures of this render. Call it before the
 * bakes of every render, because `brushTextures` is shared by all canvases and
 * the last one to render may have used other textures. Call it again for each
 * def that is stored.
 */
export function registerBrushDefTextures(
	brushTextures: Pick<
		BrushTextureStore,
		"registerDefTexture" | "removeDefTexture" | "resolveDefTextureUid"
	>,
	defs: DefTextureCache,
	brushSources: readonly BrushDefSource[],
): void {
	for (const { defId, width, height } of brushSources) {
		const entry = defs.get(defId, undefined, width, height);
		const registeredUid = brushTextures.resolveDefTextureUid(defId);
		if (registeredUid && registeredUid !== entry?.textureUid) {
			brushTextures.removeDefTexture(registeredUid);
		}
		if (!entry) continue;
		brushTextures.registerDefTexture(
			defId,
			entry.textureUid,
			entry.texture,
			width,
			height,
		);
	}
}

// Helpers

/** The images and custom elements in a def, and the defs that its elements are painted with. */
function collectDefContent(
	rootElementIds: readonly string[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: FilterCapabilityLookup,
) {
	const defIds = new Set<string>();
	const images: (ImageObject | CustomElement)[] = [];
	const visited = new Set<string>();
	const stack = [...rootElementIds];
	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (visited.has(id)) continue;
		visited.add(id);
		const element = elementsMap.get(id);
		if (!element) continue;
		if (element.type === "image" || element.type === "custom") {
			images.push(element);
		}
		addReferencedDefIds(element.filters, filterCapabilities, defIds, defIds);
		stack.push(
			...(getContainerChildIds(element) ?? []),
			...(element.mask?.elementIds ?? []),
		);
	}
	return { defIds, images };
}

function resolvePatternTarget(
	entry: DefEntry,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	zoom: number,
): DefTarget | null {
	if (entry.kind !== "pattern" || !entry.tile) return null;
	const source = resolveDefSource(entry, elementsMap);
	if (!source) return null;
	return {
		source,
		size: resolveDefTargetSize({
			kind: "pattern",
			tileWorldSize: entry.tile,
			targetScale: Math.max(zoom, MIN_PATTERN_SCALE),
		}),
	};
}

/** A brush can use a def of any kind. */
function resolveBrushTarget(
	entry: DefEntry,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	zoom: number,
): DefTarget | null {
	const source = resolveDefSource(entry, elementsMap);
	if (!source) return null;
	return {
		source,
		size: resolveDefTargetSize({
			kind: "scatter",
			worldSize: source.bounds,
			zoom,
		}),
	};
}

/**
 * The world region that a def is drawn from: the tile of a pattern, which is
 * centered at the origin, or else the bounds of the content.
 */
function resolveDefSource(
	{ kind, tile, rootElementIds }: DefEntry,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): DefSource | null {
	if (kind === "pattern" && tile && tile.width > 0 && tile.height > 0) {
		const { width, height } = tile;
		return {
			bounds: {
				minX: -width / 2,
				minY: -height / 2,
				maxX: width / 2,
				maxY: height / 2,
				width,
				height,
			},
			isTiled: true,
		};
	}

	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const id of rootElementIds) {
		const element = elementsMap.get(id);
		if (!element) continue;
		const bounds = calculateElementBounds(element, elementsMap);
		minX = Math.min(minX, bounds.minX);
		minY = Math.min(minY, bounds.minY);
		maxX = Math.max(maxX, bounds.maxX);
		maxY = Math.max(maxY, bounds.maxY);
	}
	if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
	return {
		bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY },
		isTiled: false,
	};
}

function buildDefBake(
	entry: DefEntry,
	revision: string,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	{ bounds, isTiled }: DefSource,
	{ width, height }: DefTextureTileSize,
	canvasFormat: GPUTextureFormat,
): DefBake | null {
	const rootElements = entry.rootElementIds.flatMap(
		(id) => elementsMap.get(id) ?? [],
	);
	if (rootElements.length === 0) return null;

	const scale = Math.min(
		width / Math.max(bounds.width, 1e-6),
		height / Math.max(bounds.height, 1e-6),
	);
	if (!Number.isFinite(scale) || scale <= 0) return null;

	const centerX = (bounds.minX + bounds.maxX) / 2;
	const centerY = (bounds.minY + bounds.maxY) / 2;
	return {
		defId: entry.id,
		revision,
		rootElements,
		sourceBounds: bounds,
		scale,
		texture: {
			label: `Def Texture (${entry.id})`,
			size: [width, height],
			format: canvasFormat,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_DST,
		},
		// Content that crosses an edge of the tile has to come back in at the
		// opposite edge. The neighbour tiles are drawn over the center for that,
		// each with a camera that is moved by whole tiles.
		cells: (isTiled ? TILE_STEPS : CENTER_STEP).map(([stepX, stepY], i) => ({
			label: `Def Bake (${entry.id}) [${stepX},${stepY}]`,
			loadOp: i === 0 ? "clear" : "load",
			viewport: {
				// Moving the camera back moves the content forward.
				x: centerX - stepX * bounds.width,
				y: centerY - stepY * bounds.height,
				zoom: scale,
				rotation: 0,
			},
		})),
	};
}

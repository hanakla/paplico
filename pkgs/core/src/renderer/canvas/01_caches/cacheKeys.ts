import { localAppearances } from "../../../document/appearancePresets";
import {
	type FilterCapabilities,
	type FilterCapabilityLookup,
	isGeometryFilter,
} from "../../../document/elementGeometry/filterCapabilities";
import type { Scene3DViewWindow } from "../../../scene3d/types";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type CubicBezierSegment,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	type FilterEntry,
	type Group,
	hasGroupAppearances,
	isFilterEnabled,
	type Path,
	type PathSegment,
	type Scene3DDef,
	type Scene3DElement,
	type Solid3DBaseParams,
	type StrokeAppearance,
	type Viewport,
} from "../../../schema";
import {
	floatBits,
	hashSegments,
	hashSegmentsWithMetadata,
} from "../../../utils/geometry/measure/segmentHash";
import { hashSideProfile } from "../../helpers";
import { resolveObjectRevision } from "./objectRevisions";

const DEF_TEXTURE_PREFIX = "def:";

export interface DabStampKeyParams {
	readonly settingsFingerprint: string;
	readonly textureAspectRatio: number;
	readonly variantCount: number;
	readonly startLayerIndex: number;
	readonly endLayerIndex: number;
	readonly geometryHash: string | number;
}

export interface MaskFingerprintSource {
	readonly id: string;
	readonly paintHash?: string;
}

export interface MaskFingerprintParams {
	readonly maskKey: string;
	readonly mode: "silhouette" | "appearance";
	readonly sources: readonly MaskFingerprintSource[];
	readonly texWidth: number;
	readonly texHeight: number;
	readonly effectiveZoom: number;
	readonly coverageBounds: BoundingBox;
}

type PatternRevisionLookup = Pick<
	ReadonlyMap<string, number | string | null>,
	"get"
>;
type ImageStateLookup = Pick<ReadonlyMap<string, string>, "get">;

export interface ElementPaintHashLookups {
	readonly filterCapabilities: FilterCapabilityLookup;
	/** Revisions of the defs that paints, brushes and filters use. */
	readonly patternRevisions?: PatternRevisionLookup;
	readonly loadedTextIds?: ReadonlySet<string>;
	/** Text that each axis path is drawn beneath, by the id of the path. */
	readonly textAxisPainters?: ReadonlyMap<string, string | null>;
	readonly imageStates?: ImageStateLookup;
	readonly scenes3d?: Readonly<Record<string, Scene3DDef>>;
}

export interface FilteredElementKeyParams {
	readonly textureBounds: BoundingBox;
	readonly postFilters: readonly Filter[];
	readonly paintHash: string;
	readonly density?: number;
	readonly underlay?: boolean;
}

export interface IsolatedAppearancesKeyParams {
	readonly textureBounds: BoundingBox;
	readonly postFilters: readonly Filter[];
	readonly appearances: readonly Filter[];
	readonly paintHash: string;
	readonly rasterScale: number;
	readonly underlay?: boolean;
}

export interface WashResultKeyParams {
	readonly segments: readonly CubicBezierSegment[];
	readonly filtersFingerprint: string;
	readonly opacity: number;
	readonly transform: ElementTransform | undefined;
	readonly rasterScale: number;
	readonly textureBounds: BoundingBox;
}

export interface MixStrokeResultKeyParams {
	readonly segments: readonly CubicBezierSegment[];
	readonly filter: Filter | string;
	readonly opacity: number;
	readonly transform: ElementTransform | undefined;
	readonly distanceStart?: number;
	readonly distanceEnd?: number;
	readonly strokeWidths?: Path["strokeWidths"];
	readonly strokeWidthsBaked?: boolean;
	readonly strokeErasure?: Path["strokeErasure"];
	readonly rasterScale: number;
	readonly backdropKey: string;
	readonly bounds?: BoundingBox;
	readonly viewport?: Viewport | null;
	readonly canvasWidth?: number;
	readonly canvasHeight?: number;
	readonly visibleBounds?: BoundingBox | null;
}

export type BackdropContentEntry =
	| string
	| {
			readonly kind: "layer";
			readonly layerId: string;
			readonly opacity: number;
			readonly blendMode: string;
	  }
	| {
			readonly kind: "element";
			readonly elementId: string;
			readonly revision: string | number;
			readonly imageState?: string;
	  };

export interface ExtrudeMeshKeyParams {
	readonly segments: readonly CubicBezierSegment[];
	readonly meshParamsHash: string;
	readonly toleranceBucket: number;
	readonly uvInset: number;
}

export interface ExtrudeBakeKeyParams {
	readonly solidParams: Solid3DBaseParams;
	readonly dpiScale: number;
	readonly patternRevision?: number | string | null;
	readonly outputMargin?: number;
	readonly paintHash: string;
}

export interface Scene3DTextureKeyParams {
	readonly nodes: Scene3DDef["nodes"];
	readonly camera: Scene3DElement["camera"];
	readonly displayMode: Scene3DElement["displayMode"];
	readonly lineart?: Scene3DElement["lineart"];
	readonly lightDir?: Scene3DElement["lightDir"];
	readonly textureWidth: number;
	readonly textureHeight: number;
	readonly rasterScale: number;
	readonly window?: Scene3DViewWindow;
	readonly contextEpoch: number;
	readonly assetsEpoch: number;
}

/** Build a cache key from which `parseKeyOwnerId` reads the id of the element or
 *  the def that it belongs to. */
export function scopedKey(
	ownerId: string,
	kind: string,
	...parts: readonly (string | number)[]
): string {
	if (parts.length === 0) {
		return `${ownerId}::${kind}`;
	}
	return `${ownerId}::${kind}:${parts.join(":")}`;
}

/** The part of a cache key before its first colon, or the whole key. */
export function parseKeyOwnerId(key: string): string {
	const colonIndex = key.indexOf(":");
	return colonIndex === -1 ? key : key.slice(0, colonIndex);
}

/**
 * Key of what a fill or a stroke appearance keeps. `appearanceKey` is the key
 * that `resolveAppearancePasses` gives the appearance.
 */
export function buildAppearancePartKey(
	appearanceKey: string,
	part: "fill" | "stroke",
): string {
	return `${appearanceKey}:${part}`;
}

/** Variant of a stroke in `OutlineCache`. A stroke whose color runs along or
 *  across it has another outline than one in a single color. */
export function buildStrokeOutlineKey(
	strokeKey: string,
	hasStrokeParams: boolean,
): string {
	return `${strokeKey}:p${hasStrokeParams ? 1 : 0}`;
}

/** Variant of an outline in the caches of its strips. */
export function buildStripVariantKey(
	cacheVariant: string,
	outlineKey: string,
): string {
	return `${cacheVariant}:${outlineKey}`;
}

/** Key of a glyph that the outline view fills. */
export function buildOutlineViewGlyphKey(
	ownerId: string,
	source: "text" | "transformed-text" | "mesh-text",
	index: number,
): string {
	return scopedKey(ownerId, "outline-view", source, index);
}

/** Key of an entry in `AppearanceCache`. */
export function buildAppearanceKey(
	elementId: string,
	appearanceUid: string,
): string {
	return scopedKey(elementId, appearanceUid);
}

/** Key of the picture of a def at one size. */
export function buildDefSlotKey(
	defId: string,
	targetWidth: number,
	targetHeight: number,
): string {
	return scopedKey(defId, `${targetWidth}x${targetHeight}`);
}

/** Name that a brush finds the picture of a def by. */
export function buildDefTextureUid(
	scope: string,
	defId: string,
	revision: string | number,
	width: number,
	height: number,
): string {
	return `${DEF_TEXTURE_PREFIX}${scope}:${defId}:${revision}:${width}x${height}`;
}

/** Whether `textureUid` names the picture of a def, not a resource. */
export function isDefTextureUid(textureUid: string): boolean {
	return textureUid.startsWith(DEF_TEXTURE_PREFIX);
}

export function computeDabPathGeometryHash(
	path: Pick<
		Path,
		| "distanceStart"
		| "distanceEnd"
		| "strokeWidthsBaked"
		| "strokeWidths"
		| "strokeErasure"
	>,
	segments: readonly CubicBezierSegment[],
): string {
	let h = hashSegmentsWithMetadata(segments as CubicBezierSegment[]);
	h = (h * 31 + floatBits(path.distanceStart ?? 0)) | 0;
	h = (h * 31 + floatBits(path.distanceEnd ?? 0)) | 0;
	h = (h * 31 + (path.strokeWidthsBaked ? 1 : 0)) | 0;
	h = hashSideProfile(h, path.strokeWidths);
	h = hashSideProfile(h, path.strokeErasure);
	return h.toString(36);
}

export function buildDabStampKey(
	ownerId: string,
	params: DabStampKeyParams,
): string {
	return scopedKey(
		ownerId,
		"dab",
		params.settingsFingerprint,
		params.textureAspectRatio,
		params.variantCount,
		params.startLayerIndex,
		params.endLayerIndex,
		params.geometryHash,
	);
}

export function buildClipMaskKey(clipPathId: string): string {
	return scopedKey(clipPathId, "clip");
}

export function buildObjectMaskKey(ownerId: string): string {
	return scopedKey(ownerId, "mask");
}

export function computeMaskFingerprint(params: MaskFingerprintParams): string {
	const b = params.coverageBounds;
	const sources = params.sources
		.map((source) =>
			params.mode === "appearance"
				? `${source.id}@${source.paintHash ?? ""}`
				: source.id,
		)
		.join(",");
	return `${params.maskKey}:${sources}:${params.texWidth}:${params.texHeight}:${Math.round(params.effectiveZoom * 1_000)}:${Math.round(b.minX * 100)}:${Math.round(b.minY * 100)}:${Math.round(b.maxX * 100)}:${Math.round(b.maxY * 100)}`;
}

export function computeElementPaintHash(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
): string {
	return computeElementPaintHashInner(
		element,
		elementsMap,
		lookups,
		new Set<string>(),
	);
}

/**
 * Identifies the picture that the 2D filters `chain` of `element` read. The
 * filters themselves stay out of it, so it holds while they are edited.
 * `sourceIds` are the elements that the picture is drawn from.
 */
export function buildFilterSourceKey(
	element: AnyArtObject,
	chain: readonly Filter[],
	sourceIds: ReadonlySet<string>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	/** Where the picture lies, how it is drawn, and what was drawn that no
	 *  element holds, such as the outlines of a text, as JSON values. */
	drawing: readonly unknown[],
): string {
	const chainIds = new Set(chain.map(({ uid }) => uid));
	const keepOthers = (filters: readonly Filter[]): Filter[] =>
		filters
			.filter(({ uid }) => !chainIds.has(uid))
			.map((filter) =>
				filter.subFilters
					? { ...filter, subFilters: keepOthers(filter.subFilters) }
					: filter,
			);
	const own = {
		...element,
		filters: keepOthers(localAppearances(element.filters)),
	};
	const segments: readonly PathSegment[] =
		element.type === "path" ? element.segments : [];
	return [
		// JSON of the segments takes most of the time for a long path.
		hashSegmentsWithMetadata(segments as PathSegment[]).toString(36),
		fnv1aUint32(
			JSON.stringify([
				own.type === "path" ? { ...own, segments: null } : own,
				segments.flatMap(({ cornerRadius, cornerSuperellipseN }, index) =>
					cornerRadius ? [index, cornerRadius, cornerSuperellipseN] : [],
				),
				drawing,
			]),
		).toString(36),
		// An element is replaced when it changes.
		...[...sourceIds]
			.filter((id) => id !== element.id)
			.map((id) => {
				const source = elementsMap.get(id);
				return source ? resolveObjectRevision(source) : "missing";
			}),
		fnv1aUint32(computeElementPaintHash(own, elementsMap, lookups)).toString(
			36,
		),
	].join(":");
}

export function buildFilteredElementKey(
	ownerId: string,
	params: FilteredElementKeyParams,
): string {
	const content = formatFilteredContentSummary(
		params.textureBounds,
		params.underlay ?? false,
		params.postFilters,
		params.paintHash,
	);
	return scopedKey(
		ownerId,
		"filtered",
		...(params.density !== undefined ? [params.density] : []),
		content,
	);
}

export function buildIsolatedAppearancesKey(
	ownerId: string,
	params: IsolatedAppearancesKeyParams,
): string {
	const content = formatFilteredContentSummary(
		params.textureBounds,
		params.underlay ?? false,
		params.postFilters,
		params.paintHash,
	);
	return scopedKey(
		ownerId,
		"appearances",
		params.rasterScale,
		content,
		JSON.stringify(params.appearances),
	);
}

export function buildWashResultKey(
	ownerId: string,
	params: WashResultKeyParams,
): string {
	const tb = params.textureBounds;
	return scopedKey(
		ownerId,
		"wash",
		hashSegmentsWithMetadata(params.segments as CubicBezierSegment[]).toString(
			36,
		),
		params.filtersFingerprint,
		params.opacity,
		JSON.stringify(params.transform),
		params.rasterScale,
		tb.minX,
		tb.minY,
		tb.maxX,
		tb.maxY,
	);
}

export function buildMixStrokeResultKey(
	ownerId: string,
	params: MixStrokeResultKeyParams,
): string {
	const filterFingerprint =
		typeof params.filter === "string"
			? params.filter
			: JSON.stringify(params.filter);
	const visiblePart = resolveMixVisibleBoundsPart(params);
	return scopedKey(
		ownerId,
		"mix",
		computeDabPathGeometryHash(params, params.segments),
		filterFingerprint,
		params.opacity,
		JSON.stringify(params.transform),
		params.rasterScale,
		params.backdropKey,
		...(visiblePart !== null ? [visiblePart] : []),
	);
}

export function buildBackdropContentKey(
	ownerId: string,
	entries: readonly BackdropContentEntry[],
	artboardsRevision?: string | number,
): string {
	const tokens: string[] = [];
	for (const entry of entries) {
		if (typeof entry === "string") {
			tokens.push(entry);
		} else if (entry.kind === "layer") {
			tokens.push(`L${entry.layerId}:${entry.opacity}:${entry.blendMode}`);
		} else {
			const suffix = entry.imageState ? `:${entry.imageState}` : "";
			tokens.push(`${entry.elementId}#${entry.revision}${suffix}`);
		}
	}
	if (artboardsRevision !== undefined) {
		tokens.push(`A${artboardsRevision}`);
	}
	return scopedKey(
		ownerId,
		"backdrop",
		fnv1aUint32(tokens.join("|")).toString(36),
	);
}

export function buildExtrudeMeshKey(
	ownerId: string,
	appearanceUid: string,
	params: ExtrudeMeshKeyParams,
): string {
	return scopedKey(
		ownerId,
		"extrude-mesh",
		appearanceUid,
		hashSegments(params.segments as CubicBezierSegment[]),
		params.meshParamsHash,
		params.toleranceBucket,
		params.uvInset,
	);
}

export function buildExtrudeBakeKey(
	ownerId: string,
	appearanceUid: string,
	params: ExtrudeBakeKeyParams,
): string {
	const renderParams = [
		params.solidParams.rotationDeg.join(","),
		params.solidParams.perspective,
		params.dpiScale,
		JSON.stringify(params.solidParams.material),
		params.patternRevision ?? "",
	].join("|");
	return scopedKey(
		ownerId,
		"extrude-bake",
		appearanceUid,
		renderParams,
		`margin-${params.outputMargin ?? 0}`,
		params.paintHash,
	);
}

export function buildGroupContentKey(
	groupId: string,
	filtered = false,
): string {
	return scopedKey(groupId, "group-content", filtered ? "filtered" : "raw");
}

export function buildGroupPathUnionKey(groupId: string): string {
	return scopedKey(groupId, "group-union");
}

export function buildBlendIntermediatesKey(
	blendId: string,
	pairIndex?: number,
	stepIndex?: number,
): string {
	if (pairIndex !== undefined && stepIndex !== undefined) {
		return scopedKey(blendId, `s${pairIndex}_${stepIndex}`);
	}
	return scopedKey(blendId, "blend");
}

export function buildMeshWarpKey(meshId: string, childId?: string): string {
	return childId !== undefined
		? scopedKey(meshId, "mesh-warp", childId)
		: scopedKey(meshId, "mesh-warp");
}

export function buildScene3DTextureKey(
	ownerId: string,
	params: Scene3DTextureKeyParams,
): string {
	const payload = [
		JSON.stringify(params.nodes),
		JSON.stringify(params.camera),
		params.displayMode,
		JSON.stringify(params.lineart ?? null),
		JSON.stringify(params.lightDir ?? null),
		`${params.textureWidth}x${params.textureHeight}`,
		String(params.rasterScale),
		JSON.stringify(params.window ?? null),
		String(params.contextEpoch),
		String(params.assetsEpoch),
	].join("\n");
	return scopedKey(ownerId, "scene3d", fnv1aUint32(payload).toString(36));
}

// Helpers

function formatFilteredContentSummary(
	tb: BoundingBox,
	underlay: boolean,
	postFilters: readonly Filter[],
	paintHash: string,
): string {
	return `${Math.round(tb.minX)},${Math.round(tb.minY)},${Math.round(tb.width)}x${Math.round(tb.height)}:${underlay ? "underlay" : "bake"}:${JSON.stringify(postFilters)}:${paintHash}`;
}

function resolveMixVisibleBoundsPart(
	params: MixStrokeResultKeyParams,
): string | null {
	const snap = (value: number, roundFn: (v: number) => number) =>
		roundFn(value * params.rasterScale) / params.rasterScale;

	if (params.visibleBounds) {
		const vb = params.visibleBounds;
		return [
			snap(vb.minX, Math.floor),
			snap(vb.minY, Math.floor),
			snap(vb.maxX, Math.ceil),
			snap(vb.maxY, Math.ceil),
		].join(",");
	}

	if (
		params.bounds &&
		params.viewport &&
		params.canvasWidth !== undefined &&
		params.canvasHeight !== undefined
	) {
		const halfW = params.canvasWidth / 2 / params.viewport.zoom;
		const halfH = params.canvasHeight / 2 / params.viewport.zoom;
		return [
			snap(Math.max(params.bounds.minX, params.viewport.x - halfW), Math.floor),
			snap(Math.max(params.bounds.minY, params.viewport.y - halfH), Math.floor),
			snap(Math.min(params.bounds.maxX, params.viewport.x + halfW), Math.ceil),
			snap(Math.min(params.bounds.maxY, params.viewport.y + halfH), Math.ceil),
		].join(",");
	}

	return null;
}

function computeElementPaintHashInner(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	visited: Set<string>,
): string {
	if (visited.has(element.id)) return "cycle";
	visited.add(element.id);

	try {
		const content = hashElementPaintContent(
			element,
			elementsMap,
			lookups,
			visited,
		);
		const revisions = collectResultRevisions(element, lookups);
		const mask = hashMaskPaint(element, elementsMap, lookups, visited);
		return `${content}${revisions && `:results${revisions}`}${mask}`;
	} finally {
		visited.delete(element.id);
	}
}

function hashElementPaintContent(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	visited: Set<string>,
): string {
	switch (element.type) {
		case "group":
			return hashGroupPaintContent(element, elementsMap, lookups, visited);
		case "blend":
			return hashBlendPaintContent(element, elementsMap, lookups, visited);
		case "text": {
			const leafHash = hashLeafPaintAppearances(
				localAppearances(element.filters),
				lookups,
			);
			const hasOutline = lookups.loadedTextIds?.has(element.id) ?? false;
			const paintsAxis =
				element.axisBinding !== undefined &&
				lookups.textAxisPainters?.get(element.axisBinding.pathObjectId) ===
					element.id;
			return `${leafHash}:${hasOutline}:${paintsAxis}`;
		}
		case "image": {
			const loadState = resolveImageLoadState(
				element.resourceUid,
				element.id,
				lookups.imageStates,
			);
			return `${element.resourceUid}:${loadState}:${element.cornerRadius?.join(",") ?? ""}:${element.cornerSuperellipseN?.join(",") ?? ""}`;
		}
		case "custom":
			return `custom:${lookups.imageStates?.get(element.id) ?? "none"}:${fnv1aUint32(
				JSON.stringify([
					element.customType,
					element.data,
					element.resourceUids,
				]),
			).toString(36)}`;
		case "scene3d":
			return `scene3d:${fnv1aUint32(
				JSON.stringify([
					lookups.scenes3d?.[element.sceneId]?.nodes,
					element.camera,
					element.displayMode,
					element.lineart,
					element.lightDir,
				]),
			).toString(36)}`;
		case "mesh": {
			const childParts = element.childIds.map((id) => {
				const child = elementsMap.get(id);
				return child
					? computeElementPaintHashInner(child, elementsMap, lookups, visited)
					: "missing";
			});
			const ownLeafHash = hashLeafPaintAppearances(
				localAppearances(element.filters),
				lookups,
			);
			return `mesh:${ownLeafHash}:${childParts.join(";")}`;
		}
		case "repeat": {
			const sourceParts = element.sourceIds.map((id) => {
				const src = elementsMap.get(id);
				return src
					? computeElementPaintHashInner(src, elementsMap, lookups, visited)
					: "missing";
			});
			return `repeat:${sourceParts.join(";")}`;
		}
		default:
			return hashLeafPaintAppearances(
				localAppearances(element.filters),
				lookups,
			);
	}
}

/** What the object mask of an element looks like, or an empty string when it has
 *  none that applies. */
function hashMaskPaint(
	{ mask }: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	visited: Set<string>,
): string {
	if (!mask || mask.enabled === false) return "";
	const parts = mask.elementIds.map((id) => {
		const source = elementsMap.get(id);
		return source
			? computeElementPaintHashInner(source, elementsMap, lookups, visited)
			: "missing";
	});
	return `:mask${mask.inverted === true}(${parts.join(";")})`;
}

/** Revisions of the filters whose results arrive after a render, or an empty
 *  string when there are none. */
function collectResultRevisions(
	element: AnyArtObject,
	{ filterCapabilities }: ElementPaintHashLookups,
): string {
	return localAppearances(element.filters)
		.flatMap((filter) => [filter, ...(filter.subFilters ?? [])])
		.map(({ uid }) => filterCapabilities?.getResultRevision?.(uid) ?? 0)
		.filter((revision) => revision > 0)
		.join(",");
}

function hashGroupPaintContent(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	visited: Set<string>,
): string {
	const ownFilters = localAppearances(group.filters);
	const hasPreFilter = ownFilters.some((f) =>
		isGeometryFilter(f, lookups.filterCapabilities),
	);
	const parts: string[] = [group.clipPathId ?? ""];
	for (const id of group.childIds) {
		if (id === group.clipPathId) continue;
		const child = elementsMap.get(id);
		parts.push(
			child
				? computeElementPaintHashInner(child, elementsMap, lookups, visited)
				: "missing",
		);
	}
	if (hasGroupAppearances(group) || hasPreFilter) {
		const ownLeafHash = hashLeafPaintAppearances(ownFilters, lookups);
		return `combined:${ownLeafHash}:${parts.join(";")}`;
	}
	return `plain:${parts.join(";")}`;
}

function hashBlendPaintContent(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	lookups: ElementPaintHashLookups,
	visited: Set<string>,
): string {
	const parts: string[] = [];
	for (const id of blend.objectIds) {
		const keyElement = elementsMap.get(id);
		parts.push(
			keyElement
				? computeElementPaintHashInner(
						keyElement,
						elementsMap,
						lookups,
						visited,
					)
				: "missing",
		);
	}
	return parts.join(";");
}

/** Add the defs that `filters` paint with: as a pattern, and as the tip or the
 *  grain of a brush. */
export function addReferencedDefIds(
	filters: readonly FilterEntry[] | undefined,
	filterCapabilities: Pick<FilterCapabilityLookup, "getHandler">,
	patternIds: Set<string>,
	brushIds: Set<string>,
): void {
	for (const filter of localAppearances(filters)) {
		if (filter.processor === "fill") {
			const { fill } = (filter as FillAppearance).paramData.params;
			if (fill?.type === "pattern" && fill.defId) patternIds.add(fill.defId);
		} else if (filter.processor === "stroke") {
			const { strokeColor, brushSettings } = (filter as StrokeAppearance)
				.paramData.params;
			if (strokeColor?.type === "stroke-pattern" && strokeColor.pattern.defId) {
				patternIds.add(strokeColor.pattern.defId);
			}
			// The other sources of a tip come from a texture array of another
			// format, and ribbons sample files only. Neither can show a def.
			const tipSource =
				brushSettings?.tip?.kind === "image"
					? brushSettings.tip.sources[0]
					: undefined;
			if (tipSource?.kind === "def") brushIds.add(tipSource.defId);
			const grainSource = brushSettings?.grain?.source;
			if (grainSource?.kind === "def") brushIds.add(grainSource.defId);
		}
		const handler:
			| (FilterCapabilities & {
					collectReferencedDefIds?(filter: Filter): string[];
			  })
			| undefined = filterCapabilities.getHandler(filter.processor);
		for (const id of handler?.collectReferencedDefIds?.(filter) ?? []) {
			patternIds.add(id);
		}
	}
}

function hashLeafPaintAppearances(
	filters: readonly Filter[] | undefined,
	{ filterCapabilities, patternRevisions }: ElementPaintHashLookups,
): string {
	const parts: string[] = [];
	for (const filter of filters ?? []) {
		if (
			(filter.processor !== "fill" && filter.processor !== "stroke") ||
			!isFilterEnabled(filter)
		) {
			continue;
		}
		parts.push(
			filter.processor,
			String(filter.opacity),
			filter.blendMode,
			JSON.stringify(filter.paramData.params),
		);
		if (filter.subFilters?.length) {
			parts.push(JSON.stringify(filter.subFilters));
		}
	}
	const defIds = new Set<string>();
	addReferencedDefIds(filters, filterCapabilities, defIds, defIds);
	for (const id of defIds) parts.push(String(patternRevisions?.get(id) ?? 0));
	return parts.join("|");
}

function resolveImageLoadState(
	resourceUid: string,
	elementId: string,
	imageStates: ImageStateLookup | undefined,
): string {
	if (!imageStates) return "none";
	return (
		imageStates.get(`${resourceUid}:${elementId}`) ??
		imageStates.get(elementId) ??
		imageStates.get(resourceUid) ??
		"none"
	);
}

function fnv1aUint32(value: string): number {
	let hash = 0x811c_9dc5;
	for (let i = 0; i < value.length; i++) {
		hash ^= value.charCodeAt(i);
		hash = Math.imul(hash, 0x0100_0193);
	}
	return hash >>> 0;
}

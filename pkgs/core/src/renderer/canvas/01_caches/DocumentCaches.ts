import {
	createAppearancePresetsMap,
	resolveElementAppearance,
} from "../../../document/appearancePresets";
import { ClipPathStrokeCache } from "../../../document/clipPathStroke";
import type {
	DrawableSegments,
	ResolvedAppearancePass,
} from "../../../document/elementGeometry/appearancePasses";
import { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import type {
	AppearanceGeometry,
	FilterCapabilityLookup,
} from "../../../document/elementGeometry/filterCapabilities";
import type { ResolvedGroupPathUnion } from "../../../document/elementGeometry/groupGeometry";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type CubicBezierSegment,
	type Document,
	isAppearancePresetRef,
	type Path,
	type TextElement,
	type TextStyle,
} from "../../../schema";
import type { TextGlyphPath } from "../../../typography/TextRenderer";
import type {
	LocalBBox,
	WorldBBox,
} from "../../../utils/geometry/primitives/box";
import type { MeshWarpResolution } from "../../../utils/geometry/reshape/meshWarp";
import type { ChangedElements } from "../../types";
import { AppearanceCache } from "./AppearanceCache";
import { BoundedStampStore } from "./BoundedStampStore";
import { parseKeyOwnerId } from "./cacheKeys";
import { DefTextureCache } from "./DefTextureCache";
import { FingerprintMemo } from "./FingerprintMemo";
import {
	abortFilterTextures,
	closeFilterTextures,
	countFilterTextureBytes,
	createFilterTextures,
	pruneFilterTextures,
	settleFilterTextures,
} from "./filterTextures";
import { OutlineCache } from "./OutlineCache";
import { StampCache } from "./StampCache";

export interface CachedTextPaths {
	readonly paths: TextGlyphPath[];
	readonly localBounds: BoundingBox;
}

export interface InFlightTextLoad {
	/** Resolves once the load has ended, also when it failed. */
	readonly done: Promise<void>;
	readonly waiters: Set<() => void>;
}

/** Bounds that the layout of a text gave it, for hit testing and culling. */
export interface MeasuredTextBounds {
	/** The text that was laid out. */
	readonly element: TextElement;
	/** Bounds with the text's own transform applied. */
	readonly worldBounds: WorldBBox;
	/** Bounds before the text's own transform. */
	readonly localBounds: LocalBBox;
}

export interface DocumentCachesOptions {
	readonly stampCacheMaxBytes?: number;
	readonly residentDabMaxBytes?: number;
	readonly maxResidentStamps?: number;
	readonly floatsPerStamp?: number;
	readonly maxDefEntries?: number;
}

export interface DocumentCacheRegistryOptions extends DocumentCachesOptions {
	readonly maxDocuments?: number;
}

export interface DocumentCacheRegistry {
	readonly size: number;
	acquire(documentId: string): DocumentCaches;
	peek(documentId: string): DocumentCaches | undefined;
	drop(documentId: string): void;
	dropAll(matches: (documentId: string) => boolean): void;
	/** Make the next draw of one text, or of all without an id, lay it out again.
	 *  Until that is done it keeps its last outlines. */
	invalidateText(elementId?: string): void;
	/** Plan every document again with a filter that was just registered. */
	noteRegisteredFilter(): void;
	flushDeferredDestroys(): void;
	residentGpuBytes(): number;
	destroyAll(): void;
}

const DAB_INSTANCE_FLOATS = 24;
export const MAX_CACHED_DOCUMENTS = 4;
/** A resize makes a new shape in every frame, and keeps none of the old. */
const MAX_GEOMETRY_FILTER_RESULTS = 512;

/**
 * What depends only on a document, for every canvas that shows it and for its
 * exports.
 *
 * Owns:
 * - The transform slot of each element. Slot 0 is the identity. An element keeps
 *   its slot until it is deleted, and a later one may get it then
 * - CPU geometry/outline/stamp/text caches
 * - Document-scoped GPU caches (`stampStore`, `defs`, `appearance`)
 */
export class DocumentCaches {
	public readonly documentId: string;

	public readonly groupPathMemo = new FingerprintMemo<CubicBezierSegment[]>();
	public readonly groupPathUnionMemo =
		new FingerprintMemo<ResolvedGroupPathUnion | null>();
	public readonly meshWarpMemo = new FingerprintMemo<MeshWarpResolution>();
	public readonly blendMemo = new FingerprintMemo<Path[][]>();
	/** What geometry filters made of a shape. Drawing, bounds, hit tests and
	 *  exports of the document share it. */
	public readonly geometryFilterMemo = new FingerprintMemo<
		AppearanceGeometry[]
	>(MAX_GEOMETRY_FILTER_RESULTS);
	public readonly outline: OutlineCache;
	public readonly stamp: StampCache;

	public readonly textPaths = new Map<string, CachedTextPaths>();
	public readonly staleTextPaths = new Map<string, CachedTextPaths>();
	public readonly pendingTextLoads = new Map<string, InFlightTextLoad>();
	/** Cache keys of texts whose last load failed. */
	public readonly failedTextLoads = new Set<string>();
	/** Measured bounds of the texts drawn so far, by element id. The renderer's
	 *  owner compares them with the bounds that hit testing uses. */
	public readonly measuredTextBounds = new Map<string, MeasuredTextBounds>();
	// What is worked out of an object of the document. An entry goes away
	// together with its object, which every edit replaces.
	public readonly appearancePasses = new WeakMap<
		Path,
		WeakMap<FilterCapabilityLookup, readonly ResolvedAppearancePass[]>
	>();
	public readonly fillGeometryHashes = new WeakMap<DrawableSegments, number>();
	public readonly blendDraws = new WeakMap<BlendObject, RetainedBlendDraw>();
	public readonly textDraws = new WeakMap<TextElement, RetainedTextDraw>();
	public readonly placedTextOutlines = new WeakMap<
		CachedTextPaths,
		PlacedTextOutlines
	>();
	/** Null until the texts are measured for the first time. */
	public measuredTexts: MeasuredTextState | null = null;
	/** Keys of the wash of each path. They hash every segment. */
	public readonly washKeys = new WeakMap<AnyArtObject, WashKey>();
	/** Blends that took over an appearance of a key object. They stay the same
	 *  while their keys do, for the caches keyed by them. */
	public readonly hoistedBlends = new WeakMap<BlendObject, HoistedBlend>();
	public readonly clipPathStrokes = new ClipPathStrokeCache();
	public readonly compoundPaths = new CompoundPathCache();
	/** Which elements each element of the document shapes, by the object that
	 *  every change of the document replaces. */
	public readonly elementOwners = new WeakMap<
		Document["objects"],
		ElementOwners
	>();
	private filterLookups = new WeakMap<object, FilterCapabilityLookup>();

	/** Grows when the same filters of an element may look different: with other
	 *  appearance presets, or once another filter is registered. */
	public appearancePresetsRevision = 0;
	private readonly presets = {
		source: undefined as Document["appearancePresets"],
		/** Tells whether another array holds the same presets. */
		key: "[]",
		byId: createAppearancePresetsMap({}),
		elements: new WeakMap<AnyArtObject, AnyArtObject>(),
	};

	public readonly stampStore: BoundedStampStore;
	public readonly defs: DefTextureCache;
	public readonly appearance: AppearanceCache;
	/** Textures that filters keep for renders without a canvas. */
	public readonly filterTextures = createFilterTextures();

	private readonly elementSlots = new Map<string, number>();
	private readonly freeSlots: number[] = [];
	private nextElementSlot = 1;

	public constructor(
		device: GPUDevice,
		documentId: string,
		options: DocumentCachesOptions = {},
	) {
		this.documentId = documentId;
		this.outline = new OutlineCache();
		this.stamp = new StampCache(options.stampCacheMaxBytes);
		this.stampStore = new BoundedStampStore(device, {
			floatsPerStamp: options.floatsPerStamp ?? DAB_INSTANCE_FLOATS,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			label: `Resident Dab Instances [${documentId}]`,
			maxCapacityStamps: options.maxResidentStamps,
		});
		if (options.residentDabMaxBytes !== undefined) {
			this.stampStore.setMaxBytes(options.residentDabMaxBytes);
		}
		this.defs = new DefTextureCache({
			scope: documentId,
			maxEntries: options.maxDefEntries,
		});
		this.appearance = new AppearanceCache();
	}

	/** Highest element slot assigned so far (`0` when no elements are assigned). */
	public get maxAssignedSlot(): number {
		return this.nextElementSlot - 1;
	}

	public get residentGpuBytes(): number {
		return (
			this.stampStore.residentBytes +
			this.defs.residentBytes +
			this.appearance.residentBytes +
			countFilterTextureBytes(this.filterTextures)
		);
	}

	public getElementSlot(elementId: string): number {
		return this.elementSlots.get(elementId) ?? 0;
	}

	public getOrAssignElementSlot(elementId: string): number {
		const existing = this.elementSlots.get(elementId);
		if (existing !== undefined) return existing;
		const assigned = this.freeSlots.pop() ?? this.nextElementSlot++;
		this.elementSlots.set(elementId, assigned);
		return assigned;
	}

	public releaseDeletedElementSlots(deletedIds: Iterable<string>): void {
		for (const id of deletedIds) {
			const slot = this.elementSlots.get(id);
			if (slot === undefined) continue;
			this.elementSlots.delete(id);
			this.freeSlots.push(slot);
		}
	}

	public invalidateText(elementId?: string): void {
		this.measuredTexts = null;
		const matches = (key: string) =>
			!elementId || parseKeyOwnerId(key) === elementId;
		for (const [key, entry] of this.textPaths) {
			if (!matches(key)) continue;
			this.staleTextPaths.set(key, entry);
			this.textPaths.delete(key);
		}
		for (const key of this.pendingTextLoads.keys()) {
			if (matches(key)) {
				this.pendingTextLoads.delete(key);
			}
		}
		for (const key of this.failedTextLoads) {
			if (matches(key)) {
				this.failedTextLoads.delete(key);
			}
		}
	}

	/** `filters` with the geometry that they made of the shapes of this document.
	 *  The same `filters` give the same result, which other caches are keyed by. */
	public getFilterCapabilities<
		Filters extends Pick<
			FilterCapabilityLookup,
			"getHandler" | "getResultRevision"
		>,
	>(filters: Filters): FilterCapabilityLookup & Pick<Filters, "getHandler"> {
		const known = this.filterLookups.get(filters);
		if (known) return known as FilterCapabilityLookup & Filters;
		const lookup = {
			getHandler: (processor: string) => filters.getHandler(processor),
			getResultRevision: (filterUid: string) =>
				filters.getResultRevision?.(filterUid) ?? 0,
			geometryResults: this.geometryFilterMemo,
		};
		this.filterLookups.set(filters, lookup);
		return lookup as FilterCapabilityLookup & Pick<Filters, "getHandler">;
	}

	/** Forget what was decided while a filter that is registered now was not. */
	public noteRegisteredFilter(): void {
		this.filterLookups = new WeakMap();
		this.appearancePresetsRevision++;
	}

	/**
	 * Take over the presets of the document to render. Pass `mayBeEdited` when
	 * its objects may have been edited in place since the last call.
	 */
	public bindAppearancePresets(
		source: Document["appearancePresets"],
		mayBeEdited = false,
	): void {
		const { presets } = this;
		if (mayBeEdited) presets.elements = new WeakMap();
		else if (presets.source === source) return;
		presets.source = source;
		const key = JSON.stringify(source ?? []);
		if (presets.key === key) return;
		presets.key = key;
		presets.byId = createAppearancePresetsMap({ appearancePresets: source });
		presets.elements = new WeakMap();
		this.appearancePresetsRevision++;
	}

	/** `element` with the filters that its preset refs stand for. The same
	 *  element gives the same result until the presets change. */
	public expandAppearancePresets<T extends AnyArtObject>(element: T): T {
		if (!element.filters?.some(isAppearancePresetRef)) return element;
		const { byId, elements } = this.presets;
		const known = elements.get(element);
		if (known) return known as T;
		const expanded = resolveElementAppearance(element, byId);
		elements.set(element, expanded);
		return expanded;
	}

	/**
	 * Release what the document no longer contains. Pure edits and additions
	 * skip the O(N) sweep. One-shot exports must not call this: they would
	 * prune the caches the live canvases use.
	 */
	public applyDocumentChanges(
		document: Pick<Document, "objects" | "defs">,
		changedElements: ChangedElements | null | undefined,
		/** Elements that are shown without being part of the document. */
		activeTransientIds?: Pick<ReadonlySet<string>, "has">,
	): void {
		if (changedElements && changedElements.deleted.size === 0) return;

		const liveObjects = document.objects;
		if (changedElements) {
			const confirmedDeleted: string[] = [];
			for (const id of changedElements.deleted) {
				if (!Object.hasOwn(liveObjects, id)) {
					confirmedDeleted.push(id);
				}
			}
			this.releaseDeletedElementSlots(confirmedDeleted);
		} else {
			const staleSlotOwners: string[] = [];
			for (const id of this.elementSlots.keys()) {
				if (!Object.hasOwn(liveObjects, id) && !activeTransientIds?.has(id)) {
					staleSlotOwners.push(id);
				}
			}
			this.releaseDeletedElementSlots(staleSlotOwners);
		}

		this.groupPathMemo.pruneByOwner(liveObjects);
		this.groupPathUnionMemo.pruneByOwner(liveObjects);
		this.meshWarpMemo.pruneByOwner(liveObjects);
		this.blendMemo.pruneByOwner(liveObjects);

		pruneKeyedCacheByOwner(this.outline, liveObjects);
		pruneKeyedCacheByOwner(this.stamp, liveObjects);
		pruneKeyedCacheByOwner(this.appearance, liveObjects);

		pruneMapByOwner(this.textPaths, liveObjects);
		pruneMapByOwner(this.staleTextPaths, liveObjects);
		pruneMapByOwner(this.pendingTextLoads, liveObjects);
		pruneMapByOwner(this.failedTextLoads, liveObjects);
		pruneMapByOwner(this.measuredTextBounds, liveObjects);

		this.defs.pruneDefs(document.defs ?? {}, true);
		pruneFilterTextures(this.filterTextures, liveObjects);
	}

	public commitStaged(): void {
		this.defs.commitStaged();
	}

	public abortStaged(deferDestroy = false): void {
		abortFilterTextures(this.filterTextures);
		this.defs.abortStaged(deferDestroy);
	}

	public flushDeferredDestroys(): void {
		this.stampStore.flushPendingReleases();
		this.defs.flushDeferredDestroys();
		this.appearance.flushPendingDestroy();
		settleFilterTextures(this.filterTextures);
	}

	public destroy(): void {
		closeFilterTextures(this.filterTextures);
		this.groupPathMemo.clear();
		this.groupPathUnionMemo.clear();
		this.meshWarpMemo.clear();
		this.blendMemo.clear();
		this.geometryFilterMemo.clear();
		this.outline.clear();
		this.stamp.clear();
		this.stampStore.destroy();
		this.defs.destroy();
		this.appearance.clear();
		this.textPaths.clear();
		this.staleTextPaths.clear();
		this.pendingTextLoads.clear();
		this.failedTextLoads.clear();
		this.measuredTextBounds.clear();
		this.elementSlots.clear();
		this.freeSlots.length = 0;
		this.nextElementSlot = 1;
	}
}

/**
 * The caches of the documents used last. Past `maxDocuments`, those of the
 * document that was acquired the longest ago are destroyed, also when a canvas
 * shows it.
 */
export function createDocumentCacheRegistry(
	device: GPUDevice,
	options: DocumentCacheRegistryOptions = {},
): DocumentCacheRegistry {
	const maxDocuments = Math.max(
		1,
		options.maxDocuments ?? MAX_CACHED_DOCUMENTS,
	);
	const map = new Map<string, DocumentCaches>();

	return {
		get size(): number {
			return map.size;
		},

		acquire(documentId: string): DocumentCaches {
			const existing = map.get(documentId);
			if (existing) {
				map.delete(documentId);
				map.set(documentId, existing);
				return existing;
			}

			const created = new DocumentCaches(device, documentId, options);
			map.set(documentId, created);

			while (map.size > maxDocuments) {
				let evicted = false;
				for (const [id, candidate] of map) {
					if (candidate === created) continue;
					candidate.destroy();
					map.delete(id);
					evicted = true;
					break;
				}
				if (!evicted) break;
			}

			return created;
		},

		peek(documentId: string): DocumentCaches | undefined {
			return map.get(documentId);
		},

		drop(documentId: string): void {
			const existing = map.get(documentId);
			if (!existing) return;
			existing.destroy();
			map.delete(documentId);
		},

		dropAll(matches: (documentId: string) => boolean): void {
			for (const [id, entry] of map) {
				if (!matches(id)) continue;
				entry.destroy();
				map.delete(id);
			}
		},

		invalidateText(elementId?: string): void {
			for (const entry of map.values()) entry.invalidateText(elementId);
		},

		noteRegisteredFilter(): void {
			for (const entry of map.values()) entry.noteRegisteredFilter();
		},

		flushDeferredDestroys(): void {
			for (const entry of map.values()) {
				entry.flushDeferredDestroys();
			}
		},

		residentGpuBytes(): number {
			let total = 0;
			for (const entry of map.values()) {
				total += entry.residentGpuBytes;
			}
			return total;
		},

		destroyAll(): void {
			for (const entry of map.values()) {
				entry.destroy();
			}
			map.clear();
		},
	};
}

// Helpers

function pruneKeyedCacheByOwner(
	cache: {
		keys(): Iterable<string>;
		deleteMany(keys: readonly string[]): void;
	},
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	const staleKeys: string[] = [];
	for (const key of cache.keys()) {
		if (!Object.hasOwn(liveObjects, parseKeyOwnerId(key))) {
			staleKeys.push(key);
		}
	}
	if (staleKeys.length > 0) {
		cache.deleteMany(staleKeys);
	}
}

function pruneMapByOwner(
	map: Map<string, unknown> | Set<string>,
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	for (const key of map.keys()) {
		if (!Object.hasOwn(liveObjects, parseKeyOwnerId(key))) {
			map.delete(key);
		}
	}
}

/** What a text is drawn as, for as long as `glyphs` and `paintStyle` last. */
export interface RetainedTextDraw {
	readonly glyphs: CachedTextPaths;
	readonly paintStyle: TextStyle;
	readonly paths: readonly Path[];
	readonly bounds: MeasuredTextBounds;
}

/** Outlines of a text where its x and y put them. */
interface PlacedTextOutlines {
	readonly x: number;
	readonly y: number;
	readonly paths: readonly Path[];
}

/** What there was to measure when the texts were last measured. */
interface MeasuredTextState {
	readonly objects: Readonly<Record<string, AnyArtObject>>;
	readonly loadedCount: number;
	readonly pendingCount: number;
}

/** What a blend is drawn as, for as long as its lookups find the same. */
export interface RetainedBlendDraw {
	/** Every element that was looked up, with what the lookup found. */
	readonly lookups: ReadonlyMap<string, AnyArtObject | undefined>;
	readonly filterCapabilities: FilterCapabilityLookup;
	readonly paths: readonly Path[];
}

interface WashKey {
	readonly rasterScale: number;
	readonly textureBounds: BoundingBox;
	readonly key: string;
}

interface HoistedBlend {
	readonly keys: readonly (AnyArtObject | undefined)[];
	readonly blend: BlendObject;
}

/** Owners of the elements of a document whose nodes are `nodesByIndex`. */
interface ElementOwners {
	readonly nodesByIndex: readonly unknown[];
	/** Ids of the owners, by the id of what they are drawn from. */
	readonly ownersById: ReadonlyMap<string, readonly string[]>;
}

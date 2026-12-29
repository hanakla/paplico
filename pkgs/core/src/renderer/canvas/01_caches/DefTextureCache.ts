import {
	type AnyArtObject,
	type DefEntry,
	getContainerChildIds,
} from "../../../schema";
import { clamp } from "../../../utils/math";
import { getBytesPerTexel } from "../00_gpu/TexturePool";
import { buildDefSlotKey, buildDefTextureUid } from "./cacheKeys";

export interface DefTextureTileSize {
	readonly width: number;
	readonly height: number;
}

export interface DefTextureEntry {
	readonly defId: string;
	readonly texture: GPUTexture;
	readonly revision: string;
	readonly targetWidth: number;
	readonly targetHeight: number;
	readonly tileWorldSize: DefTextureTileSize;
	readonly textureUid: string;
	readonly bytes: number;
}

export interface StageDefTextureParams {
	readonly defId: string;
	readonly revision: string | number;
	readonly targetWidth: number;
	readonly targetHeight: number;
	readonly texture: GPUTexture;
	readonly tileWorldSize: DefTextureTileSize;
	readonly bytes?: number;
}

export interface DefTextureCacheOptions {
	readonly scope?: string;
	readonly maxEntries?: number;
}

export type DefResolutionMode =
	| {
			readonly kind: "scatter";
			readonly worldSize: DefTextureTileSize;
			readonly zoom: number;
	  }
	| {
			readonly kind: "pattern";
			readonly tileWorldSize: DefTextureTileSize;
			readonly targetScale: number;
	  };

interface InternalDefRecord {
	readonly entry: DefTextureEntry;
	lastUsed: number;
}

const DEFAULT_MAX_DEF_ENTRIES = 32;

/**
 * Pictures of the defs that patterns and brushes are painted with.
 *
 * Supports two-phase staged writes (`stage` -> `commitStaged` / `abortStaged`)
 * aligned with `SceneRenderer.afterSubmit()`:
 * - Staged entries are immediately visible within the active encoder via `get()`,
 *   while overwritten committed textures remain intact until `commitStaged()`.
 * - If encoding fails before `device.queue.submit()`, `abortStaged()` discards
 *   only the unsubmitted staged textures and leaves committed entries unharmed.
 */
export class DefTextureCache {
	private readonly scope: string;
	private maxEntries: number;
	private readonly committed = new Map<string, InternalDefRecord>();
	private readonly staged = new Map<string, InternalDefRecord>();
	/** What each used def shows in the current render, the images in it that are
	 *  loaded included. Pictures painted with a def are keyed by it. */
	public readonly contentRevisions = new Map<string, string>();
	/** Size that each def is painted at as a pattern in the current render. A def
	 *  that is also the tip of a brush has a texture of another size as well. */
	public readonly patternSizes = new Map<string, DefTextureTileSize>();
	private readonly pendingDestroy: GPUTexture[] = [];
	private committedBytes = 0;
	private stagedBytes = 0;
	private lruCounter = 0;
	private oneTimeRevisions = 0;

	public constructor(options: DefTextureCacheOptions = {}) {
		this.scope = options.scope ?? "default";
		this.maxEntries = options.maxEntries ?? DEFAULT_MAX_DEF_ENTRIES;
	}

	public get residentBytes(): number {
		return this.committedBytes + this.stagedBytes;
	}

	/** A number that nothing in this cache was drawn under yet. */
	public createOneTimeRevision(): number {
		return ++this.oneTimeRevisions;
	}

	public ensureCapacity(minEntries: number): void {
		this.maxEntries = Math.max(this.maxEntries, minEntries);
	}

	public stage(params: StageDefTextureParams): DefTextureEntry {
		const revision = String(params.revision);
		const slotKey = buildDefSlotKey(
			params.defId,
			params.targetWidth,
			params.targetHeight,
		);
		const bytes =
			params.bytes ??
			params.targetWidth *
				params.targetHeight *
				getBytesPerTexel(params.texture.format);
		const textureUid = buildDefTextureUid(
			this.scope,
			params.defId,
			revision,
			params.targetWidth,
			params.targetHeight,
		);

		const entry: DefTextureEntry = {
			defId: params.defId,
			texture: params.texture,
			revision,
			targetWidth: params.targetWidth,
			targetHeight: params.targetHeight,
			tileWorldSize: {
				width: params.tileWorldSize.width,
				height: params.tileWorldSize.height,
			},
			textureUid,
			bytes,
		};

		const previousStaged = this.staged.get(slotKey);
		if (previousStaged) {
			this.stagedBytes -= previousStaged.entry.bytes;
			if (previousStaged.entry.texture !== entry.texture) {
				this.retireTexture(previousStaged.entry.texture, true);
			}
		}

		this.staged.set(slotKey, {
			entry,
			lastUsed: ++this.lruCounter,
		});
		this.stagedBytes += entry.bytes;
		return entry;
	}

	public get(
		defId: string,
		expectedRevision?: string | number,
		targetWidth?: number,
		targetHeight?: number,
	): DefTextureEntry | undefined {
		const stagedHit = this.lookupInMap(
			this.staged,
			defId,
			expectedRevision,
			targetWidth,
			targetHeight,
			false,
		);
		if (stagedHit) return stagedHit;

		return this.lookupInMap(
			this.committed,
			defId,
			expectedRevision,
			targetWidth,
			targetHeight,
			true,
		);
	}

	/** The texture that a paint tiles the def with. */
	public getPattern(defId: string): DefTextureEntry | undefined {
		const size = this.patternSizes.get(defId);
		return this.get(defId, undefined, size?.width, size?.height);
	}

	// lint-unused-ignore: lets tests read the state
	public getCommitted(
		defId: string,
		expectedRevision?: string | number,
		targetWidth?: number,
		targetHeight?: number,
	): DefTextureEntry | undefined {
		return this.lookupInMap(
			this.committed,
			defId,
			expectedRevision,
			targetWidth,
			targetHeight,
			true,
		);
	}

	public commitStaged(deferDestroy = false): void {
		if (this.staged.size === 0) return;

		for (const [slotKey, record] of this.staged) {
			const previousCommitted = this.committed.get(slotKey);
			if (previousCommitted) {
				this.committedBytes -= previousCommitted.entry.bytes;
				if (previousCommitted.entry.texture !== record.entry.texture) {
					this.retireTexture(previousCommitted.entry.texture, deferDestroy);
				}
			}
			record.lastUsed = ++this.lruCounter;
			this.committed.set(slotKey, record);
			this.committedBytes += record.entry.bytes;
		}

		this.staged.clear();
		this.stagedBytes = 0;
		this.evictOverCapacity(deferDestroy);
	}

	public abortStaged(deferDestroy = false): void {
		// The next plan writes them again. Those of the failed render could name a
		// texture that was never kept.
		this.contentRevisions.clear();
		this.patternSizes.clear();
		if (this.staged.size === 0) return;

		for (const record of this.staged.values()) {
			const committedAtSlot = this.committed.get(
				buildDefSlotKey(
					record.entry.defId,
					record.entry.targetWidth,
					record.entry.targetHeight,
				),
			);
			if (committedAtSlot?.entry.texture !== record.entry.texture) {
				this.retireTexture(record.entry.texture, deferDestroy);
			}
		}

		this.staged.clear();
		this.stagedBytes = 0;
	}

	public invalidate(defId: string, deferDestroy = true): void {
		const prefix = `${defId}::`;

		for (const [slotKey, record] of this.staged) {
			if (!slotKey.startsWith(prefix)) continue;
			this.stagedBytes -= record.entry.bytes;
			this.staged.delete(slotKey);
			const committedRecord = this.committed.get(slotKey);
			if (committedRecord?.entry.texture !== record.entry.texture) {
				this.retireTexture(record.entry.texture, deferDestroy);
			}
		}

		for (const [slotKey, record] of this.committed) {
			if (!slotKey.startsWith(prefix)) continue;
			this.committedBytes -= record.entry.bytes;
			this.committed.delete(slotKey);
			this.retireTexture(record.entry.texture, deferDestroy);
		}
	}

	public pruneDefs(
		liveDefs: Readonly<Record<string, unknown>>,
		deferDestroy = true,
	): void {
		for (const defId of this.contentRevisions.keys()) {
			if (!Object.hasOwn(liveDefs, defId)) this.contentRevisions.delete(defId);
		}
		for (const defId of this.patternSizes.keys()) {
			if (!Object.hasOwn(liveDefs, defId)) this.patternSizes.delete(defId);
		}
		const staleDefIds = new Set<string>();
		for (const record of this.committed.values()) {
			if (!Object.hasOwn(liveDefs, record.entry.defId)) {
				staleDefIds.add(record.entry.defId);
			}
		}
		for (const record of this.staged.values()) {
			if (!Object.hasOwn(liveDefs, record.entry.defId)) {
				staleDefIds.add(record.entry.defId);
			}
		}
		for (const defId of staleDefIds) {
			this.invalidate(defId, deferDestroy);
		}
	}

	public clear(deferDestroy = true): void {
		this.contentRevisions.clear();
		this.patternSizes.clear();
		const seenTextures = new Set<GPUTexture>();
		for (const record of this.staged.values()) {
			if (!seenTextures.has(record.entry.texture)) {
				seenTextures.add(record.entry.texture);
				this.retireTexture(record.entry.texture, deferDestroy);
			}
		}
		for (const record of this.committed.values()) {
			if (!seenTextures.has(record.entry.texture)) {
				seenTextures.add(record.entry.texture);
				this.retireTexture(record.entry.texture, deferDestroy);
			}
		}
		this.staged.clear();
		this.committed.clear();
		this.stagedBytes = 0;
		this.committedBytes = 0;
	}

	public flushDeferredDestroys(): void {
		for (const texture of this.pendingDestroy) {
			texture.destroy();
		}
		this.pendingDestroy.length = 0;
	}

	public destroy(): void {
		this.clear(false);
		this.flushDeferredDestroys();
	}

	private lookupInMap(
		map: Map<string, InternalDefRecord>,
		defId: string,
		expectedRevision: string | number | undefined,
		targetWidth: number | undefined,
		targetHeight: number | undefined,
		touchLru: boolean,
	): DefTextureEntry | undefined {
		const expectedStr =
			expectedRevision !== undefined ? String(expectedRevision) : undefined;

		if (targetWidth !== undefined && targetHeight !== undefined) {
			const record = map.get(buildDefSlotKey(defId, targetWidth, targetHeight));
			if (!record) return undefined;
			if (expectedStr !== undefined && record.entry.revision !== expectedStr) {
				return undefined;
			}
			if (touchLru) {
				record.lastUsed = ++this.lruCounter;
			}
			return record.entry;
		}

		const prefix = `${defId}::`;
		let best: InternalDefRecord | undefined;
		for (const [slotKey, record] of map) {
			if (!slotKey.startsWith(prefix)) continue;
			if (expectedStr !== undefined && record.entry.revision !== expectedStr) {
				continue;
			}
			if (!best || record.lastUsed >= best.lastUsed) {
				best = record;
			}
		}

		if (best && touchLru) {
			best.lastUsed = ++this.lruCounter;
		}
		return best?.entry;
	}

	private evictOverCapacity(deferDestroy: boolean): void {
		while (this.committed.size > this.maxEntries) {
			let oldestKey: string | null = null;
			let oldestStamp = Number.POSITIVE_INFINITY;
			for (const [slotKey, record] of this.committed) {
				if (record.lastUsed < oldestStamp) {
					oldestStamp = record.lastUsed;
					oldestKey = slotKey;
				}
			}
			if (oldestKey === null) return;
			const evicted = this.committed.get(oldestKey);
			if (!evicted) return;
			this.committedBytes -= evicted.entry.bytes;
			this.committed.delete(oldestKey);
			this.retireTexture(evicted.entry.texture, deferDestroy);
		}
	}

	private retireTexture(texture: GPUTexture, deferDestroy: boolean): void {
		if (deferDestroy) {
			this.pendingDestroy.push(texture);
		} else {
			texture.destroy();
		}
	}
}

export function resolveDefTargetSize(
	mode: DefResolutionMode,
): DefTextureTileSize {
	if (mode.kind === "scatter") {
		const longEdge = Math.max(mode.worldSize.width, mode.worldSize.height);
		const targetPx = Math.max(1, longEdge * Math.max(mode.zoom, 0.0001) * 2);
		const banded = clamp(pow2Ceil(targetPx), 64, 1_024);
		return scaleAspectToBand(
			mode.worldSize.width,
			mode.worldSize.height,
			banded,
		);
	}

	const longEdge = Math.max(
		mode.tileWorldSize.width,
		mode.tileWorldSize.height,
	);
	const targetPx = Math.max(1, longEdge * Math.max(mode.targetScale, 0.0001));
	const banded = clamp(pow2Ceil(targetPx), 64, 2_048);
	return scaleAspectToBand(
		mode.tileWorldSize.width,
		mode.tileWorldSize.height,
		banded,
	);
}

export function composeDefContentRevision(
	baseRevision: number,
	entry: DefEntry,
	objects: Readonly<Record<string, AnyArtObject>>,
	imageStates?: ReadonlyMap<string, string>,
): string {
	const visited = new Set<string>();
	const stack = [...entry.rootElementIds];
	let collectedStates: string[] | null = null;

	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (visited.has(id)) continue;
		visited.add(id);
		const el = objects[id];
		if (!el) continue;
		if (el.type === "image") {
			collectedStates ??= [];
			const state =
				imageStates?.get(`${el.resourceUid}:${el.id}`) ??
				imageStates?.get(el.id) ??
				imageStates?.get(el.resourceUid) ??
				"none";
			collectedStates.push(`${el.id}=${state}`);
		} else if (el.type === "custom") {
			collectedStates ??= [];
			collectedStates.push(`${el.id}=${imageStates?.get(el.id) ?? "none"}`);
		}
		const childIds = getContainerChildIds(el);
		if (childIds) {
			for (const childId of childIds) stack.push(childId);
		}
		if (el.mask) {
			for (const maskId of el.mask.elementIds) stack.push(maskId);
		}
	}

	return collectedStates
		? `${baseRevision}|${collectedStates.join(",")}`
		: String(baseRevision);
}

// Helpers

function scaleAspectToBand(
	worldWidth: number,
	worldHeight: number,
	bandedLongEdge: number,
): DefTextureTileSize {
	const aspect =
		worldWidth > 0 && worldHeight > 0 ? worldWidth / worldHeight : 1;
	if (aspect >= 1) {
		return {
			width: bandedLongEdge,
			height: Math.max(1, Math.round(bandedLongEdge / aspect)),
		};
	}
	return {
		width: Math.max(1, Math.round(bandedLongEdge * aspect)),
		height: bandedLongEdge,
	};
}

function pow2Ceil(value: number): number {
	if (value <= 1) return 1;
	let power = 1;
	while (power < value) power *= 2;
	return power;
}

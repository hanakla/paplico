import { buildAppearanceKey } from "./cacheKeys";

/**
 * Opaque cache entry produced by an appearance handler. The stored payload
 * (GPU buffers etc.) is the handler's concern; the engine only drives the
 * lifecycle (eviction, document-change pruning, teardown).
 */
export interface AppearanceCacheEntry {
	/** Content hash computed by the owning appearance handler; the engine only compares it. */
	hash: string;
	/** Bytes of the GPU resources that it holds now. */
	readonly bytes: number;
	/** Releases GPU resources. Called by the engine on eviction/clear. */
	destroy(): void;
}

/**
 * Engine-generic cache for per-element appearance intermediates (e.g. GPU
 * buffers built by an extrude appearance). Keys are
 * `${elementId}::${appearanceUid}`, so entries are pruned by the element id in
 * front.
 */
export class AppearanceCache {
	private cache = new Map<string, AppearanceCacheEntry>();
	private pendingDestroy: AppearanceCacheEntry[] = [];
	/** What `keepOnly` was last told, by the key of the element and the group. */
	private readonly keptGroups = new Map<string, KeptGroup>();
	/** Keys whose content is drawn by commands that were not submitted yet. */
	private readonly recordedKeys = new Set<string>();

	public get residentBytes(): number {
		return this.cache.values().reduce((total, { bytes }) => total + bytes, 0);
	}

	public get(
		elementId: string,
		appearanceUid: string,
	): AppearanceCacheEntry | undefined {
		return this.cache.get(buildAppearanceKey(elementId, appearanceUid));
	}

	public set(
		elementId: string,
		appearanceUid: string,
		entry: AppearanceCacheEntry,
	): void {
		const key = buildAppearanceKey(elementId, appearanceUid);
		this.deferDestroy(this.cache.get(key));
		this.cache.set(key, entry);
	}

	/** @param key - Full internal key as yielded by keys(). */
	public delete(key: string): void {
		this.deferDestroy(this.cache.get(key));
		this.cache.delete(key);
	}

	/** Drop one element's entry for a single appearance uid. */
	public deleteEntry(elementId: string, appearanceUid: string): void {
		this.delete(buildAppearanceKey(elementId, appearanceUid));
	}

	/**
	 * Tell which entries `elementId` still has in `group`. The ones that it had
	 * there at the last call and no longer has are dropped. Nothing asks for them
	 * again, and the element they belong to is still alive.
	 */
	public keepOnly(
		elementId: string,
		group: string,
		uids: ReadonlySet<string>,
	): void {
		const key = buildAppearanceKey(elementId, group);
		for (const uid of this.keptGroups.get(key)?.uids ?? []) {
			if (!uids.has(uid)) this.deleteEntry(elementId, uid);
		}
		if (uids.size > 0) this.keptGroups.set(key, { elementId, group, uids });
		else this.keptGroups.delete(key);
	}

	/** The element and the group of every `keepOnly` that kept something. */
	public listKeptGroups(): readonly Pick<KeptGroup, "elementId" | "group">[] {
		return [...this.keptGroups.values()];
	}

	/** Note that the commands of the current recording make the content of an
	 *  entry. */
	public markRecorded(elementId: string, appearanceUid: string): void {
		this.recordedKeys.add(buildAppearanceKey(elementId, appearanceUid));
	}

	/** Keep what was recorded. Call right after the submit. */
	public commitRecorded(): void {
		this.recordedKeys.clear();
	}

	/** Drop the entries whose commands will not run. */
	public abortRecorded(): void {
		this.deleteMany([...this.recordedKeys]);
		this.recordedKeys.clear();
	}

	public deleteMany(keys: readonly string[]): void {
		for (const key of keys) this.delete(key);
	}

	public keys(): IterableIterator<string> {
		return this.cache.keys();
	}

	public clear(): void {
		for (const entry of this.cache.values()) this.deferDestroy(entry);
		this.cache.clear();
		this.keptGroups.clear();
		this.recordedKeys.clear();
		this.flushPendingDestroy();
	}

	/**
	 * Destroy entries evicted by set/delete/deleteMany. Must be called once per
	 * frame AFTER the previous frame's queue.submit() has completed, so
	 * in-flight command buffers no longer reference their GPU resources.
	 * Destroying synchronously on eviction is unsafe: a set() while the frame's
	 * encoder is still recording would destroy resources an earlier draw in the
	 * same encoder already referenced.
	 */
	public flushPendingDestroy(): void {
		for (const entry of this.pendingDestroy) entry.destroy();
		this.pendingDestroy.length = 0;
	}

	private deferDestroy(entry: AppearanceCacheEntry | undefined): void {
		if (!entry) return;
		this.pendingDestroy.push(entry);
	}
}

/** The entries that an element has for one purpose. */
interface KeptGroup {
	readonly elementId: string;
	readonly group: string;
	readonly uids: ReadonlySet<string>;
}

/** The appearance uid one interpolated instance of a blend renders under. */
export function instanceAppearanceUid(baseUid: string, index: number): string {
	return `${baseUid}:instance-${index}`;
}

import { parseKeyOwnerId } from "./cacheKeys";

export type LiveOwnerLookup =
	| Readonly<Record<string, unknown>>
	| ReadonlySet<string>
	| ReadonlyMap<string, unknown>;

interface FingerprintMemoEntry<V> {
	readonly fingerprint: string;
	readonly value: V;
}

/**
 * Self-validating memo of values derived on the CPU. An entry is used only
 * while its fingerprint matches. Past `maxEntries` it drops the entry that was
 * used longest ago.
 */
export class FingerprintMemo<V> {
	private readonly entries = new Map<string, FingerprintMemoEntry<V>>();

	public constructor(private readonly maxEntries = Number.POSITIVE_INFINITY) {}

	public get size(): number {
		return this.entries.size;
	}

	public get(key: string, fingerprint: string): V | undefined {
		const cached = this.entries.get(key);
		return cached?.fingerprint === fingerprint ? cached.value : undefined;
	}

	public getOrCompute(key: string, fingerprint: string, compute: () => V): V {
		const cached = this.entries.get(key);
		if (cached?.fingerprint === fingerprint) {
			if (Number.isFinite(this.maxEntries))
				this.set(key, fingerprint, cached.value);
			return cached.value;
		}
		const value = compute();
		this.set(key, fingerprint, value);
		return value;
	}

	public set(key: string, fingerprint: string, value: V): void {
		// Inserted again, so that the order runs from least to most recently used.
		this.entries.delete(key);
		this.entries.set(key, { fingerprint, value });
		if (this.entries.size <= this.maxEntries) return;
		for (const oldest of this.entries.keys()) {
			this.entries.delete(oldest);
			break;
		}
	}

	public delete(key: string): boolean {
		return this.entries.delete(key);
	}

	public deleteMany(keys: Iterable<string>): void {
		for (const key of keys) {
			this.entries.delete(key);
		}
	}

	public pruneByOwner(liveObjects: LiveOwnerLookup): number {
		let pruned = 0;
		for (const key of this.entries.keys()) {
			const ownerId = parseKeyOwnerId(key);
			if (!hasLiveOwner(liveObjects, ownerId)) {
				this.entries.delete(key);
				pruned++;
			}
		}
		return pruned;
	}

	public clear(): void {
		this.entries.clear();
	}

	public keys(): MapIterator<string> {
		return this.entries.keys();
	}
}

// Helpers

function hasLiveOwner(liveObjects: LiveOwnerLookup, ownerId: string): boolean {
	if (liveObjects instanceof Set || liveObjects instanceof Map) {
		return liveObjects.has(ownerId);
	}
	return Object.hasOwn(liveObjects, ownerId);
}

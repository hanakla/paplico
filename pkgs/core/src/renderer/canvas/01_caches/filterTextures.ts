import { MAX_KEPT_FILTER_TEXTURE_BYTES } from "../00_gpu/gpuCacheBudget";
import { parseKeyOwnerId } from "./cacheKeys";

/** Something that a filter made, and how to account for it and free it. */
export interface KeptFilterResult<T = unknown> {
	readonly value: T;
	/** GPU memory that it takes. */
	readonly bytes: number;
	destroy(): void;
}

/** What a filter made of an element, for the renders to come. */
interface FilterResultEntry {
	/** What it was made from. */
	readonly hash: string | number;
	/** Null when it could not be made. */
	readonly result: KeptFilterResult | null;
	/** The render that last asked for it. */
	lastRender: number;
}

/**
 * What filters keep, mostly textures, for the elements of one canvas, or of one
 * document that is rendered without a canvas.
 */
export interface FilterTextures {
	/** Oldest first, by a key that starts with the id of the element. */
	readonly entries: Map<string, FilterResultEntry>;
	/** Work that is still making a texture, by the key of the texture, and whether
	 *  a render asked for that texture meanwhile. */
	readonly running: Map<string, { isOutdated: boolean }>;
	/** Keys whose result is used by commands that were not submitted yet. */
	readonly recordedKeys: Set<string>;
	/** What to destroy after the submit. */
	readonly retired: KeptFilterResult[];
	render: number;
	/** Set once nothing asks for the results any more. */
	isClosed: boolean;
}

export function createFilterTextures(): FilterTextures {
	return {
		entries: new Map(),
		running: new Map(),
		recordedKeys: new Set(),
		retired: [],
		render: 0,
		isClosed: false,
	};
}

/** The result under `key`. Asking for it keeps it past the budget until the next
 *  render. */
export function getFilterTexture(
	{ entries, render }: FilterTextures,
	key: string,
): FilterResultEntry | undefined {
	const entry = entries.get(key);
	if (entry) entry.lastRender = render;
	return entry;
}

/** Counts as asking for the result that is found, as in `getFilterTexture`. */
export function findLatestFilterTexture(
	{ entries, render }: FilterTextures,
	prefix: string,
): FilterResultEntry | undefined {
	const latest = [...entries].findLast(([key]) => key.startsWith(prefix))?.[1];
	if (latest) latest.lastRender = render;
	return latest;
}

/** Keep `result`, which from then on belongs to `textures`. Pass `isRecorded`
 *  when commands that are still to be submitted use it. */
export function keepFilterTexture(
	textures: FilterTextures,
	key: string,
	hash: string | number,
	result: KeptFilterResult | null,
	isRecorded: boolean,
): void {
	const { entries, retired, recordedKeys, render } = textures;
	if (textures.isClosed) {
		result?.destroy();
		return;
	}
	const replaced = entries.get(key)?.result;
	if (replaced) retired.push(replaced);
	entries.delete(key);
	entries.set(key, { hash, result, lastRender: render });
	if (isRecorded) recordedKeys.add(key);
}

/**
 * Destroy what the last render retired, and the oldest results past the budget
 * that it did not ask for. Call right after the submit.
 */
export function settleFilterTextures(textures: FilterTextures): void {
	const { entries, recordedKeys, retired } = textures;
	recordedKeys.clear();
	for (const result of retired) result.destroy();
	retired.length = 0;
	let bytes = countFilterTextureBytes(textures);
	for (const [key, { result, lastRender }] of entries) {
		if (bytes <= MAX_KEPT_FILTER_TEXTURE_BYTES) break;
		if (lastRender === textures.render) continue;
		bytes -= result?.bytes ?? 0;
		result?.destroy();
		entries.delete(key);
	}
	textures.render++;
}

/** Forget the results whose commands will not run. */
export function abortFilterTextures({
	entries,
	recordedKeys,
	retired,
}: FilterTextures): void {
	for (const key of recordedKeys) {
		const result = entries.get(key)?.result;
		if (result) retired.push(result);
		entries.delete(key);
	}
	recordedKeys.clear();
}

export function pruneFilterTextures(
	{ entries, retired }: FilterTextures,
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	for (const [key, { result }] of entries) {
		if (Object.hasOwn(liveObjects, parseKeyOwnerId(key))) continue;
		if (result) retired.push(result);
		entries.delete(key);
	}
}

/** Destroy everything. Work that is still running keeps nothing. */
export function closeFilterTextures(textures: FilterTextures): void {
	textures.isClosed = true;
	for (const { result } of textures.entries.values()) result?.destroy();
	for (const result of textures.retired) result.destroy();
	textures.entries.clear();
	textures.retired.length = 0;
}

export function countFilterTextureBytes({ entries }: FilterTextures): number {
	let bytes = 0;
	for (const { result } of entries.values()) bytes += result?.bytes ?? 0;
	return bytes;
}

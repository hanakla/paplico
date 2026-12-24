import { MAX_KEPT_FILTER_TEXTURE_BYTES } from "../00_gpu/gpuCacheBudget";
import { parseKeyOwnerId } from "./cacheKeys";

/** A texture that a filter made of an element, for the renders to come. */
interface FilterTexture {
	/** What it was made from. */
	readonly hash: string | number;
	/** Null when it could not be made. */
	readonly texture: GPUTexture | null;
	/** The render that last asked for it. */
	lastRender: number;
}

/**
 * The textures that filters keep for the elements of one canvas, or of one
 * document that is rendered without a canvas.
 */
export interface FilterTextures {
	/** Oldest first, by a key that starts with the id of the element. */
	readonly entries: Map<string, FilterTexture>;
	/** Work that is still making a texture, by the key of the texture, and whether
	 *  a render asked for that texture meanwhile. */
	readonly running: Map<string, { isOutdated: boolean }>;
	/** Keys whose texture is drawn by commands that were not submitted yet. */
	readonly recordedKeys: Set<string>;
	/** Textures to destroy after the submit. */
	readonly retired: GPUTexture[];
	render: number;
	/** Set once nothing asks for the textures any more. */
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

/** The texture under `key`. Asking for it keeps it past the budget until the next
 *  render. */
export function getFilterTexture(
	{ entries, render }: FilterTextures,
	key: string,
): FilterTexture | undefined {
	const entry = entries.get(key);
	if (entry) entry.lastRender = render;
	return entry;
}

/** Counts as asking for the texture that is found, as in `getFilterTexture`. */
export function findLatestFilterTexture(
	{ entries, render }: FilterTextures,
	prefix: string,
): FilterTexture | undefined {
	const latest = [...entries].findLast(([key]) => key.startsWith(prefix))?.[1];
	if (latest) latest.lastRender = render;
	return latest;
}

/** Keep `texture`, which from then on belongs to `textures`. Pass `isRecorded`
 *  when commands that are still to be submitted draw it. */
export function keepFilterTexture(
	textures: FilterTextures,
	key: string,
	hash: string | number,
	texture: GPUTexture | null,
	isRecorded: boolean,
): void {
	const { entries, retired, recordedKeys, render } = textures;
	if (textures.isClosed) {
		texture?.destroy();
		return;
	}
	const replaced = entries.get(key)?.texture;
	if (replaced) retired.push(replaced);
	entries.delete(key);
	entries.set(key, { hash, texture, lastRender: render });
	if (isRecorded) recordedKeys.add(key);
}

/**
 * Destroy what the last render retired, and the oldest textures past the budget
 * that it did not ask for. Call right after the submit.
 */
export function settleFilterTextures(textures: FilterTextures): void {
	const { entries, recordedKeys, retired } = textures;
	recordedKeys.clear();
	for (const texture of retired) texture.destroy();
	retired.length = 0;
	let bytes = countFilterTextureBytes(textures);
	for (const [key, { texture, lastRender }] of entries) {
		if (bytes <= MAX_KEPT_FILTER_TEXTURE_BYTES) break;
		if (lastRender === textures.render) continue;
		if (texture) bytes -= countBytes(texture);
		texture?.destroy();
		entries.delete(key);
	}
	textures.render++;
}

/** Forget the textures whose commands will not run. */
export function abortFilterTextures({
	entries,
	recordedKeys,
	retired,
}: FilterTextures): void {
	for (const key of recordedKeys) {
		const texture = entries.get(key)?.texture;
		if (texture) retired.push(texture);
		entries.delete(key);
	}
	recordedKeys.clear();
}

export function pruneFilterTextures(
	{ entries, retired }: FilterTextures,
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	for (const [key, { texture }] of entries) {
		if (Object.hasOwn(liveObjects, parseKeyOwnerId(key))) continue;
		if (texture) retired.push(texture);
		entries.delete(key);
	}
}

/** Destroy everything. Work that is still running keeps nothing. */
export function closeFilterTextures(textures: FilterTextures): void {
	textures.isClosed = true;
	for (const { texture } of textures.entries.values()) texture?.destroy();
	for (const texture of textures.retired) texture.destroy();
	textures.entries.clear();
	textures.retired.length = 0;
}

export function countFilterTextureBytes({ entries }: FilterTextures): number {
	let bytes = 0;
	for (const { texture } of entries.values()) {
		if (texture) bytes += countBytes(texture);
	}
	return bytes;
}

// Helpers

function countBytes({ width, height, format }: GPUTexture): number {
	return width * height * (format === "rgba16float" ? 8 : 4);
}

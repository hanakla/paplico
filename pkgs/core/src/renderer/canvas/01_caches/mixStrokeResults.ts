import type { BoundingBox, Viewport } from "../../../schema";
import { DEFAULT_CACHE_SHARES } from "../00_gpu/gpuCacheBudget";
import { IdleClock, type UseStamp } from "../00_gpu/IdleClock";
import type { BlitUVRect } from "../00_gpu/RenderSurface";

/** The picture of one mixing stroke. */
export interface MixStrokeResult {
	readonly key: string;
	/** The key without the visible region, which a pan leaves unchanged. */
	readonly stableKey: string;
	readonly texture: GPUTexture;
	readonly bounds: BoundingBox;
	readonly uvRect: BlitUVRect;
	readonly opacity: number;
	readonly bytes: number;
}

/**
 * State of a growing stroke at a chunk boundary. The brush carries color from
 * one chunk to the next, so without it every frame would replay the stroke
 * from its first dab.
 */
export interface GrowingMixStroke {
	readonly key: string;
	readonly texture: GPUTexture;
	/** Color that the brush carries at the boundary. */
	readonly bucket: GPUBuffer;
	readonly frozenDabs: number;
	usedThisFrame: boolean;
}

/** What one canvas keeps of its mixing strokes between frames. It owns the
 *  textures and buffers. */
export interface MixStrokeResults {
	/** By element id, least recently used first. */
	readonly entries: Map<string, MixStrokeResult & { lastUsed: UseStamp }>;
	/** Strokes that are being drawn, by element id. */
	readonly growing: Map<string, GrowingMixStroke>;
	/** Elements whose result was drawn by commands that are not submitted. */
	readonly unsubmittedIds: Set<string>;
	/** Textures of dropped results, which another stroke can take over. */
	readonly retiredTextures: GPUTexture[];
	/** What dropped growing strokes held. */
	readonly retiredResources: Array<GPUTexture | GPUBuffer>;
	readonly clock: IdleClock;
	bytes: number;
	maxBytes: number;
	/** View of the last frame, null before the first one. */
	viewport: Viewport | null;
	/** Whether the view moved since the frame before. */
	isPanning: boolean;
}

export function createMixStrokeResults(): MixStrokeResults {
	return {
		entries: new Map(),
		growing: new Map(),
		unsubmittedIds: new Set(),
		retiredTextures: [],
		retiredResources: [],
		clock: new IdleClock(),
		bytes: 0,
		maxBytes: DEFAULT_CACHE_SHARES.mixStrokeResults,
		viewport: null,
		isPanning: false,
	};
}

/** Start a frame that shows `viewport`, and drop what no frame used for long. */
export function beginMixStrokeFrame(
	results: MixStrokeResults,
	viewport: Viewport,
): void {
	const { clock, entries } = results;
	clock.tick();
	const now = performance.now();
	for (const [elementId, { lastUsed }] of entries) {
		if (!clock.isExpired(lastUsed, now)) break;
		retireMixStrokeResult(results, elementId);
	}
	results.isPanning = isMixStrokeViewMoved(results, viewport);
	results.viewport = { ...viewport };
}

export function isMixStrokeViewMoved(
	{ viewport: last }: MixStrokeResults,
	{ x, y, zoom, rotation }: Viewport,
): boolean {
	return (
		last !== null &&
		(last.x !== x ||
			last.y !== y ||
			last.zoom !== zoom ||
			last.rotation !== rotation)
	);
}

/** Count the result of an element as used in this frame. */
export function touchMixStrokeResult(
	{ entries, clock }: MixStrokeResults,
	elementId: string,
): void {
	const result = entries.get(elementId);
	if (!result) return;
	entries.delete(elementId);
	entries.set(elementId, result);
	result.lastUsed = clock.stamp();
}

/** Keep `result`, whose texture then belongs to `results`, and drop the oldest
 *  others past the budget. */
export function keepMixStrokeResult(
	results: MixStrokeResults,
	elementId: string,
	result: MixStrokeResult,
): void {
	const { entries, clock, unsubmittedIds } = results;
	retireMixStrokeResult(results, elementId);
	entries.set(elementId, { ...result, lastUsed: clock.stamp() });
	results.bytes += result.bytes;
	unsubmittedIds.add(elementId);
	for (const otherId of entries.keys()) {
		if (results.bytes <= results.maxBytes) break;
		if (otherId !== elementId) retireMixStrokeResult(results, otherId);
	}
}

export function retireGrowingMixStroke(
	{ growing, retiredResources }: MixStrokeResults,
	elementId: string,
): void {
	const stroke = growing.get(elementId);
	if (!stroke) return;
	growing.delete(elementId);
	retiredResources.push(stroke.texture, stroke.bucket);
}

export function pruneMixStrokeResults(
	results: MixStrokeResults,
	liveObjects: Readonly<Record<string, unknown>>,
): void {
	for (const elementId of results.entries.keys()) {
		if (Object.hasOwn(liveObjects, elementId)) continue;
		retireMixStrokeResult(results, elementId);
	}
}

/** Drop the results that sat out the last `minIdleFrames` frames, or all of them
 *  for 0. */
export function trimIdleMixStrokeResults(
	results: MixStrokeResults,
	minIdleFrames: number,
): void {
	const { entries, clock } = results;
	for (const [elementId, { lastUsed }] of entries) {
		if (!clock.isIdleFor(lastUsed, minIdleFrames)) continue;
		retireMixStrokeResult(results, elementId);
	}
}

/** Call once the commands of a frame are submitted. A growing stroke that the
 *  frame did not draw is finished. */
export function commitMixStrokeResults(results: MixStrokeResults): void {
	results.unsubmittedIds.clear();
	for (const [elementId, stroke] of results.growing) {
		if (stroke.usedThisFrame) stroke.usedThisFrame = false;
		else retireGrowingMixStroke(results, elementId);
	}
}

/** Drop what was recorded since the last submit, because it will never run. */
export function abortMixStrokeResults(results: MixStrokeResults): void {
	for (const elementId of results.unsubmittedIds) {
		retireMixStrokeResult(results, elementId);
	}
	results.unsubmittedIds.clear();
	for (const elementId of results.growing.keys()) {
		retireGrowingMixStroke(results, elementId);
	}
}

export function clearMixStrokeResults(results: MixStrokeResults): void {
	abortMixStrokeResults(results);
	trimIdleMixStrokeResults(results, 0);
}

/** Destroy what was dropped. Call when no recorded command uses it any more. */
export function flushMixStrokeResults({
	retiredTextures,
	retiredResources,
}: MixStrokeResults): void {
	for (const resource of [...retiredTextures, ...retiredResources]) {
		resource.destroy();
	}
	retiredTextures.length = 0;
	retiredResources.length = 0;
}

function retireMixStrokeResult(
	results: MixStrokeResults,
	elementId: string,
): void {
	const result = results.entries.get(elementId);
	if (!result) return;
	results.entries.delete(elementId);
	results.bytes -= result.bytes;
	results.retiredTextures.push(result.texture);
}

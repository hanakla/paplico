import { describe, expect, it, vi } from "vitest";
import type { AnyArtObject, BoundingBox, Viewport } from "../../../schema";
import { buildClipMaskKey, buildObjectMaskKey } from "../01_caches/cacheKeys";
import type { MaskAtlas, MaskAtlasEntry } from "../01_caches/MaskAtlas";
import {
	computeMaskCoverage,
	type MaskBakeRequest,
	planMaskBatches,
	storeMaskBatch,
} from "./bakeMasks";

const TARGET_WIDTH = 800;
const TARGET_HEIGHT = 600;
const MAX_DIMENSION = 8_192;
const VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

describe("computeMaskCoverage", () => {
	it("should expand to the pixel grid of an unrotated target", () => {
		const coverage = cover(box(0.25, 0.25, 9.5, 9.5));

		expect(coverage?.bounds).toEqual(box(0, 0, 10, 10));
		expect(coverage).toMatchObject({ width: 10, height: 10 });
	});

	it("should not add a texel to bounds already on the grid of a zoomed target", () => {
		const coverage = cover(box(-10, -10, 10, 10), { zoom: 1.5 });

		expect(coverage).toMatchObject({
			width: 30,
			height: 30,
			effectiveZoom: 1.5,
		});
	});

	it("should crop to the drawn region", () => {
		const coverage = cover(box(-100, -100, 100, 100), {
			drawRegion: box(0, 0, 50, 40),
		});

		expect(coverage?.bounds).toEqual(box(0, 0, 50, 40));
	});

	it("should return null when the mask lies outside the drawn region", () => {
		expect(
			cover(box(0, 0, 10, 10), { drawRegion: box(20, 20, 30, 30) }),
		).toBeNull();
	});

	it("should leave a rotated target's bounds off the grid and cover whole texels", () => {
		const coverage = cover(box(0, 0, 9.5, 9.5), { rotation: 0.5 });

		expect(coverage).toMatchObject({ width: 10, height: 10 });
		expect(coverage?.bounds).toEqual(box(-0.25, -0.25, 9.75, 9.75));
	});

	it("should lower the zoom when the mask exceeds the texture limit", () => {
		const coverage = cover(box(0, 0, 200, 100), { maxDimension: 100 });

		expect(coverage).toMatchObject({
			width: 100,
			height: 50,
			effectiveZoom: 0.5,
		});
	});
});

describe("planMaskBatches", () => {
	it("should draw one mask that covers every requester of a shared clip path", () => {
		const { plan, stage } = planRequests([
			silhouette("clip", box(0, 0, 10, 10), ["a"]),
			silhouette("clip", box(20, 0, 30, 10), ["b"]),
		]);

		expect(plan.batches).toHaveLength(1);
		expect(plan.batches[0].items).toHaveLength(1);
		expect(stage).toHaveBeenCalledOnce();
		const params = stage.mock.calls[0][0];
		expect(params.bounds).toEqual(box(0, 0, 30, 10));
		expect(params.dependencyIds).toEqual(new Set(["clip", "a", "b"]));
	});

	it("should plan no batch for a mask the atlas still holds", () => {
		const { plan, stage } = planRequests(
			[silhouette("clip", box(0, 0, 10, 10))],
			{ reusable: true },
		);

		expect(plan.batches).toEqual([]);
		expect(plan.coveredKeys).toEqual(new Set([buildClipMaskKey("clip")]));
		expect(stage).not.toHaveBeenCalled();
	});

	it("should change an appearance mask's fingerprint with its source's paint", () => {
		const planFingerprint = (paintHash: string) =>
			planRequests([
				{
					...appearance("owner", "content", box(0, 0, 10, 10)),
					paintHashes: new Map([["content", paintHash]]),
				},
			]).stage.mock.calls[0][0].fingerprint;

		expect(planFingerprint("red")).not.toBe(planFingerprint("blue"));
	});

	it("should label two small object masks as one appearance batch of 2", () => {
		const { plan } = planRequests([
			appearance("left", "left-content", box(0, 0, 10, 10)),
			appearance("right", "right-content", box(20, 0, 30, 10)),
		]);

		expect(plan.batches.map(({ label }) => label)).toEqual([
			"Clip Mask Appearance Batch [2]",
		]);
	});

	it("should place silhouettes before appearance masks", () => {
		const { plan } = planRequests([
			appearance("owner", "content", box(0, 0, 10, 10)),
			silhouette("clip", box(0, 0, 10, 10)),
		]);

		expect(plan.batches.map(({ mode }) => mode)).toEqual([
			"silhouette",
			"appearance",
		]);
	});

	it("should draw a mask in a later batch than the mask its content reads", () => {
		const inner = appearance("inner-owner", "inner", box(0, 0, 10, 10));
		const outer = {
			...appearance("outer-owner", "inner-owner", box(0, 0, 10, 10)),
			dependencyIds: new Set(["inner-owner", "inner"]),
		};

		const { plan } = planRequests([inner, outer]);

		expect(
			plan.batches.map(({ items }) => items.map(({ entry }) => entry.maskKey)),
		).toEqual([[inner.key], [outer.key]]);
	});

	it("should lay items out side by side without overlap and wrap at the page edge", () => {
		const { plan } = planRequests(
			[0, 1, 2].map((i) => silhouette(`clip-${i}`, box(0, 0, 200, 100))),
			{ maxDimension: 512 },
		);

		expect(plan.batches).toHaveLength(1);
		expect(plan.batches[0]).toMatchObject({
			stagingWidth: 512,
			stagingHeight: 256,
		});
		expect(plan.batches[0].items.map(({ stagingRect }) => stagingRect)).toEqual(
			[
				{ x: 0, y: 0, width: 200, height: 100 },
				{ x: 200, y: 0, width: 200, height: 100 },
				{ x: 0, y: 100, width: 200, height: 100 },
			],
		);
	});

	it("should give a mask larger than 256 px a batch of its own size", () => {
		const { plan } = planRequests([
			silhouette("small", box(0, 0, 10, 10)),
			silhouette("large", box(-150, -50, 150, 50)),
		]);

		const large = plan.batches.find(
			({ items }) => items[0].entry.maskKey === buildClipMaskKey("large"),
		);
		expect(plan.batches).toHaveLength(2);
		expect(large).toMatchObject({ stagingWidth: 300, stagingHeight: 100 });
	});

	it("should report a mask without a drawable shape as requested but not covered", () => {
		const { plan, stage } = planRequests([
			{
				...silhouette("label", box(0, 0, 10, 10)),
				sources: [{ id: "label", type: "image" } as AnyArtObject],
			},
		]);

		expect(plan.coveredKeys.size).toBe(0);
		expect(plan.batches).toEqual([]);
		expect(stage).not.toHaveBeenCalled();
	});
});

describe("storeMaskBatch", () => {
	it("should copy each item from its staging rect to its atlas rect", () => {
		const { plan } = planRequests([
			silhouette("a", box(0, 0, 10, 10)),
			silhouette("b", box(0, 0, 20, 20)),
		]);
		const encoder = { copyTextureToTexture: vi.fn() };
		const staging = {} as GPUTexture;

		storeMaskBatch(
			encoder as unknown as GPUCommandEncoder,
			plan.batches[0],
			staging,
		);

		const { entry } = plan.batches[0].items[1];
		expect(encoder.copyTextureToTexture.mock.calls).toHaveLength(2);
		expect(encoder.copyTextureToTexture.mock.calls[1]).toEqual([
			{ texture: staging, origin: { x: 10, y: 0 } },
			{ texture: entry.texture, origin: { x: 7, y: 9 } },
			{ width: 20, height: 20 },
		]);
	});
});

function box(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return {
		minX,
		minY,
		maxX,
		maxY,
		width: maxX - minX,
		height: maxY - minY,
	};
}

function cover(
	bounds: BoundingBox,
	{
		drawRegion = null,
		zoom = 1,
		rotation = 0,
		maxDimension = MAX_DIMENSION,
	}: {
		drawRegion?: BoundingBox | null;
		zoom?: number;
		rotation?: number;
		maxDimension?: number;
	} = {},
) {
	return computeMaskCoverage(
		bounds,
		drawRegion,
		{ ...VIEWPORT, zoom, rotation },
		TARGET_WIDTH,
		TARGET_HEIGHT,
		maxDimension,
	);
}

function silhouette(
	clipPathId: string,
	coverBounds: BoundingBox,
	extraDependencyIds: readonly string[] = [],
): MaskBakeRequest {
	return {
		key: buildClipMaskKey(clipPathId),
		mode: "silhouette",
		sources: [createPathSource(clipPathId)],
		coverBounds,
		dependencyIds: new Set([clipPathId, ...extraDependencyIds]),
	};
}

function appearance(
	ownerId: string,
	contentId: string,
	coverBounds: BoundingBox,
): MaskBakeRequest {
	return {
		key: buildObjectMaskKey(ownerId),
		mode: "appearance",
		sources: [createPathSource(contentId)],
		coverBounds,
		dependencyIds: new Set([contentId]),
	};
}

function createPathSource(id: string): AnyArtObject {
	return { id, type: "path", segments: [{}] } as unknown as AnyArtObject;
}

/** Plan against an atlas that holds every mask or none, and places each
 *  staged mask at (7, 9). */
function planRequests(
	requests: readonly MaskBakeRequest[],
	{
		reusable = false,
		maxDimension = MAX_DIMENSION,
	}: { reusable?: boolean; maxDimension?: number } = {},
) {
	const stage = vi.fn(
		(params: Parameters<MaskAtlas["stage"]>[0]) =>
			({
				maskKey: params.maskKey,
				texture: {},
				atlasRect: { x: 7, y: 9, width: params.width, height: params.height },
			}) as unknown as MaskAtlasEntry,
	);
	const plan = planMaskBatches(
		requests,
		{
			findReusable: () => (reusable ? ({} as MaskAtlasEntry) : undefined),
			stage,
		},
		new Map(),
		null,
		VIEWPORT,
		TARGET_WIDTH,
		TARGET_HEIGHT,
		maxDimension,
	);
	return { plan, stage };
}

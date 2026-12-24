import type {
	AnyArtObject,
	BoundingBox,
	ElementTransform,
	Group,
	RepeatObject,
} from "../../../schema";
import {
	calculateRepeatSourceUnion,
	type LocalBoundsCache,
} from "../../../utils/geometry/elementBounds";
import {
	computeRepeatInstances,
	repeatGridRegion,
} from "../../../utils/geometry/generate/repeatInstances";
import {
	type Affine2D,
	applyAffineToPoint,
	composeAffine,
	elementTransformToAffine,
} from "../../../utils/geometry/space/affine";
import { placeElement } from "../../../utils/geometry/space/coordinates";
import { lerp } from "../../../utils/math";
import type { BlitQuad, BlitUVRect } from "../00_gpu/RenderSurface";

/** What has to be drawn into a texture before a repeat can place its copies. */
export interface RepeatSourceBake {
	/** Holds the repeat's sources where they are stored. It is no document element. */
	readonly sourceGroup: Group;
	/** World region of the sources. The bake has to cover all of it. */
	readonly sourceBounds: BoundingBox;
}

/** One copy of the baked sources, as an argument pair for `blitQuad`. */
export interface RepeatInstanceBlit {
	/** World corners in TL, TR, BR, BL order. */
	readonly quad: BlitQuad;
	readonly uvRect: BlitUVRect;
}

/**
 * Describe the bake that a repeat's copies are made from, or null when its
 * sources cover no area.
 *
 * The sources are drawn without culling, even where they lie outside the view,
 * because their copies may be visible.
 */
export function planRepeatSourceBake(
	repeat: RepeatObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	localBounds?: LocalBoundsCache,
): RepeatSourceBake | null {
	const sourceBounds = calculateRepeatSourceUnion(
		repeat,
		elementsMap,
		localBounds,
	);
	if (!sourceBounds || sourceBounds.width <= 0 || sourceBounds.height <= 0) {
		return null;
	}
	return {
		sourceGroup: {
			id: `${repeat.id}::src`,
			type: "group",
			childIds: repeat.sourceIds,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		},
		sourceBounds,
	};
}

/**
 * Place every copy of a repeat, in draw order.
 *
 * `bakedBounds` is the world region that `bakedUvRect` of the baked texture
 * holds. It can be larger than `sourceBounds`, which the copies are laid out
 * around. `parentMatrix` is the composed transform of the repeat's ancestors.
 */
export function expandRepeatInstances(
	repeat: RepeatObject,
	sourceBounds: BoundingBox,
	parentMatrix: ElementTransform | null,
	bakedBounds: BoundingBox,
	bakedUvRect: BlitUVRect,
): RepeatInstanceBlit[] {
	const instances = computeRepeatInstances(repeat, {
		x: (sourceBounds.minX + sourceBounds.maxX) / 2,
		y: (sourceBounds.minY + sourceBounds.maxY) / 2,
	});
	const placement = elementTransformToAffine(
		placeElement(parentMatrix, repeat),
	);
	if (repeat.mode === "grid") {
		return clipTilesToRegion(
			instances,
			repeatGridRegion(repeat, sourceBounds),
			placement,
			bakedBounds,
			bakedUvRect,
		);
	}
	return instances.map((instance) => ({
		quad: buildQuad(composeAffine(placement, instance), bakedBounds),
		uvRect: bakedUvRect,
	}));
}

// Helpers

type RegionRect = Pick<BoundingBox, "minX" | "minY" | "maxX" | "maxY">;

/**
 * Cut each grid tile at the edge of the region that the grid fills. The region
 * is axis-aligned in the sources' space, where a tile is only moved and
 * mirrored, so a cut tile stays a rectangle with a part of the texture.
 */
function clipTilesToRegion(
	instances: readonly Affine2D[],
	region: RegionRect,
	placement: Affine2D,
	baked: BoundingBox,
	uv: BlitUVRect,
): RepeatInstanceBlit[] {
	const tileWidth = baked.maxX - baked.minX;
	const tileHeight = baked.maxY - baked.minY;
	if (tileWidth <= 0 || tileHeight <= 0) return [];

	const blits: RepeatInstanceBlit[] = [];
	for (const instance of instances) {
		// A mirrored tile samples its texture from the far edge.
		const flipsX = instance.a < 0;
		const flipsY = instance.d < 0;
		const tileMinX = (flipsX ? -baked.maxX : baked.minX) + instance.e;
		const tileMaxX = (flipsX ? -baked.minX : baked.maxX) + instance.e;
		const tileMinY = (flipsY ? -baked.maxY : baked.minY) + instance.f;
		const tileMaxY = (flipsY ? -baked.minY : baked.maxY) + instance.f;
		const minX = Math.max(tileMinX, region.minX);
		const maxX = Math.min(tileMaxX, region.maxX);
		const minY = Math.max(tileMinY, region.minY);
		const maxY = Math.min(tileMaxY, region.maxY);
		if (maxX <= minX || maxY <= minY) continue;

		const uAt = (x: number) =>
			lerp(
				uv.minU,
				uv.maxU,
				(flipsX ? tileMaxX - x : x - tileMinX) / tileWidth,
			);
		// V grows downward from the top edge of the tile, while world Y grows up.
		const vAt = (y: number) =>
			lerp(
				uv.minV,
				uv.maxV,
				(flipsY ? y - tileMinY : tileMaxY - y) / tileHeight,
			);
		blits.push({
			quad: buildQuad(placement, { minX, minY, maxX, maxY }),
			uvRect: {
				minU: uAt(minX),
				maxU: uAt(maxX),
				minV: vAt(maxY),
				maxV: vAt(minY),
			},
		});
	}
	return blits;
}

function buildQuad(map: Affine2D, rect: RegionRect): BlitQuad {
	return [
		applyAffineToPoint(map, { x: rect.minX, y: rect.maxY }),
		applyAffineToPoint(map, { x: rect.maxX, y: rect.maxY }),
		applyAffineToPoint(map, { x: rect.maxX, y: rect.minY }),
		applyAffineToPoint(map, { x: rect.minX, y: rect.minY }),
	];
}

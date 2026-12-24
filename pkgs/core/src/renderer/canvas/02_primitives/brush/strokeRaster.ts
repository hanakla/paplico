import type { BoundingBox, Viewport } from "../../../../schema";
import type { BlitUVRect } from "../../00_gpu/RenderSurface";
import { FULL_BLIT_UV_RECT } from "../../00_gpu/RenderSurface";

/** Texture size of a stroke that is drawn into a texture of its own. */
export interface StrokeRaster {
	readonly width: number;
	readonly height: number;
	/** Texels per world unit. */
	readonly zoom: number;
	/** Part of the texture that the bounds of the stroke cover. */
	readonly uvRect: BlitUVRect;
}

/** Keeps the texture of one long stroke bounded. */
const MAX_STROKE_TEXTURE_SIDE = 4_096;

/**
 * Size a texture that shows `bounds` at `rasterScale` texels per world unit.
 * A stroke over the size limit is drawn at a lower zoom, which is the same in
 * both directions and leaves part of the texture empty.
 */
export function computeStrokeRaster(
	bounds: BoundingBox,
	rasterScale: number,
	maxTextureDimension: number,
): StrokeRaster {
	const maxSide = Math.min(maxTextureDimension, MAX_STROKE_TEXTURE_SIDE);
	const computeTexels = (size: number) =>
		Math.max(1, Math.min(Math.ceil(size * rasterScale), maxSide));
	const width = computeTexels(bounds.width);
	const height = computeTexels(bounds.height);
	const zoom = Math.min(width / bounds.width, height / bounds.height);
	const halfU = (bounds.width * zoom) / (2 * width);
	const halfV = (bounds.height * zoom) / (2 * height);
	return {
		width,
		height,
		zoom,
		uvRect:
			halfU >= 0.5 && halfV >= 0.5
				? FULL_BLIT_UV_RECT
				: {
						minU: 0.5 - halfU,
						minV: 0.5 - halfV,
						maxU: 0.5 + halfU,
						maxV: 0.5 + halfV,
					},
	};
}

/** Viewport of the stroke texture, with `bounds` in the middle. */
export function createStrokeViewport(
	bounds: BoundingBox,
	{ zoom }: StrokeRaster,
): Viewport {
	return {
		x: (bounds.minX + bounds.maxX) / 2,
		y: (bounds.minY + bounds.maxY) / 2,
		zoom,
		rotation: 0,
	};
}

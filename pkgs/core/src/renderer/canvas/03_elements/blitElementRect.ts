import { type ElementTransform, isIdentityTransform } from "../../../schema";
import { applyTransformToPoint } from "../../../utils/geometry/space/coordinates";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BlitQuad } from "../00_gpu/RenderSurface";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import {
	type BlitPipelines,
	blitQuad,
	blitTexture,
} from "../02_primitives/blit";

/** Stretch `texture` over the rect that an element places by its center. */
export function blitElementRect(
	blitPipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	texture: GPUTexture,
	{
		x,
		y,
		width,
		height,
	}: { x: number; y: number; width: number; height: number },
	transform: ElementTransform,
	alphaMultiplier: number,
): void {
	const bounds = {
		minX: x - width / 2,
		minY: y - height / 2,
		maxX: x + width / 2,
		maxY: y + height / 2,
		width,
		height,
	};
	if (isIdentityTransform(transform)) {
		blitTexture(
			blitPipelines,
			pass,
			arena,
			bindGroupCache,
			texture,
			bounds,
			alphaMultiplier,
		);
		return;
	}
	blitQuad(
		blitPipelines,
		pass,
		arena,
		bindGroupCache,
		texture,
		placeRect(bounds, transform),
		alphaMultiplier,
	);
}

interface RectEdges {
	readonly minX: number;
	readonly minY: number;
	readonly maxX: number;
	readonly maxY: number;
}

/** World corners of a rect in an element's space, in TL, TR, BR, BL order. */
export function placeRect(
	{ minX, minY, maxX, maxY }: RectEdges,
	transform: ElementTransform,
): BlitQuad {
	if (isIdentityTransform(transform)) {
		return [
			{ x: minX, y: maxY },
			{ x: maxX, y: maxY },
			{ x: maxX, y: minY },
			{ x: minX, y: minY },
		];
	}
	return [
		applyTransformToPoint(minX, maxY, transform),
		applyTransformToPoint(maxX, maxY, transform),
		applyTransformToPoint(maxX, minY, transform),
		applyTransformToPoint(minX, minY, transform),
	];
}

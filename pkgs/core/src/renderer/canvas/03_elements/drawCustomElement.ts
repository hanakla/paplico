import {
	type CustomElement,
	type Document,
	getTransform,
} from "../../../schema";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import {
	findImageSource,
	type ImageTextures,
} from "../01_caches/ImageTextureStore";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BlitPipelines } from "../02_primitives/blit";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import { blitElementRect } from "./blitElementRect";

/**
 * Draw the picture that the definition of a custom element gives in the rect
 * of `element`.
 *
 * Returns `true` when there is no picture: the definition is still making it,
 * or no definition is registered.
 */
export function drawCustomElement(
	blitPipelines: BlitPipelines,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	brushRenderer: BrushRenderer | null,
	imageTextures: ImageTextures,
	transforms: TransformTable,
	document: Pick<
		Document,
		"resources" | "customElementSharedData" | "rasterizationDpi"
	>,
	pass: RenderPass,
	element: CustomElement,
	alphaMultiplier = 1,
): boolean {
	const source = findImageSource(element, document);
	const texture = source && imageTextures.get(source, undefined, element.id);
	if (!texture) return true;

	brushRenderer?.ribbons.flush();
	blitElementRect(
		blitPipelines,
		pass,
		arena,
		bindGroupCache,
		texture,
		element,
		transforms.getComposedTransform(element.id) ?? getTransform(element),
		alphaMultiplier,
	);
	return false;
}

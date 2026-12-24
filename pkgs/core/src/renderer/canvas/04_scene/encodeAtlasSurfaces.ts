import { type BoundingBox, isGroup } from "../../../schema";
import type { RenderPass, TexelRect } from "../00_gpu/RenderPass";
import {
	createBorrowedTextureRef,
	createRenderSurface,
} from "../00_gpu/RenderSurface";
import { encodeElement, encodeGroupContent } from "./encodeDrawNodes";
import { encodeClipSilhouette } from "./nodeMasks";
import {
	bindTarget,
	type DrawTarget,
	type NodePicture,
	type OngoingSceneRender,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import type { PlacedAtlasItem } from "./planKeptPictures";
import { getNode } from "./planScene";
import { createRectTarget, SURFACE_CONTENT } from "./surfaces";

interface AtlasDraw {
	readonly rect: TexelRect;
	readonly worldBounds: BoundingBox;
	readonly draw: (pass: RenderPass, target: DrawTarget) => void;
}

/**
 * Draw small surfaces into shared pages, one pass for each page. Returns them by
 * their surface keys.
 */
export function encodeAtlasSurfaces(
	render: OngoingSceneRender,
	state: SceneRenderState,
	items: readonly PlacedAtlasItem[],
): ReadonlyMap<string, NodePicture> {
	const { plan, encoder, resources } = render;
	const pictures = new Map<string, NodePicture>();
	const drawsByPage = new Map<GPUTexture, AtlasDraw[]>();
	const addDraw = (page: GPUTexture, draw: AtlasDraw): void => {
		const draws = drawsByPage.get(page);
		if (draws) draws.push(draw);
		else drawsByPage.set(page, [draw]);
	};

	for (const {
		surfaceKey,
		nodeIndex,
		worldBounds,
		ownSurface,
		slot,
		clipSlot,
	} of items) {
		const { element } = ownSurface;
		const node = getNode(plan, nodeIndex);
		addDraw(slot.texture, {
			rect: slot.rect,
			worldBounds,
			draw: (pass, target) => {
				if (node.kind === "container") {
					encodeGroupContent(render, state, target, pass, node, 1);
				} else if (!isGroup(element)) {
					encodeElement(render, state, pass, node, element, 1);
				}
				resources.brushRenderer.ribbons.flush();
			},
		});
		const clipPath =
			isGroup(element) && element.clipPathId != null
				? plan.transient.elementsMap.get(element.clipPathId)
				: undefined;
		if (clipPath && clipSlot) {
			addDraw(clipSlot.texture, {
				rect: clipSlot.rect,
				worldBounds,
				draw: (pass) => encodeClipSilhouette(render, state, pass, clipPath),
			});
		}
		pictures.set(surfaceKey, {
			kind: "surface",
			surface: createRenderSurface(
				createBorrowedTextureRef(slot.texture, "external"),
				{ kind: "world-aabb", bounds: worldBounds, uvRect: slot.uvRect },
				SURFACE_CONTENT,
			),
			clip: clipSlot && {
				textureView: clipSlot.texture.createView(),
				bounds: worldBounds,
				atlasRect: clipSlot.rect,
			},
			clipTexture: null,
		});
	}

	for (const [page, draws] of drawsByPage) {
		const passEncoder = encoder.beginRenderPass({
			label: `Color Atlas Pass [${draws.length}]`,
			colorAttachments: [
				{
					view: page.createView(),
					clearValue: TRANSPARENT_CLEAR,
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		for (const { rect, worldBounds, draw } of draws) {
			const target = createRectTarget(page, rect, {
				x: (worldBounds.minX + worldBounds.maxX) / 2,
				y: (worldBounds.minY + worldBounds.maxY) / 2,
				zoom: plan.viewport.zoom,
				rotation: 0,
			});
			draw(bindTarget(render, target, passEncoder), target);
		}
		passEncoder.end();
	}
	return pictures;
}

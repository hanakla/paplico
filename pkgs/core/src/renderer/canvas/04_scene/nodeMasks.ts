import type { AnyArtObject } from "../../../schema";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { MaskChainSlot } from "../02_primitives/blit";
import { drawClipSilhouette } from "../03_elements/drawClipSilhouette";
import {
	beginOffscreenPass,
	type DrawTarget,
	type OngoingSceneRender,
	type ScenePlanning,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import { getNodeMasks } from "./planScene";

/** Whether a mask of the node leaves nothing of it to draw. The atlas holds every
 *  mask of the render that covers something. */
export function isMaskedAway(
	{ plan, masks }: Pick<ScenePlanning, "plan" | "masks">,
	nodeIndex: number,
): boolean {
	return getNodeMasks(plan, nodeIndex).some(
		({ maskKey, inverted }) => !inverted && !masks.get(maskKey),
	);
}

export function getInlineMaskBindGroup(
	{ plan, masks, resources }: OngoingSceneRender,
	state: SceneRenderState,
	nodeIndex: number,
): GPUBindGroup {
	const maskKey = plan.inlineMaskKeysByNode.get(nodeIndex);
	if (maskKey === undefined) return resources.sharedLayouts.dummyMaskBindGroup;
	noteUnfinishedMask(state, maskKey);
	return (
		masks.get(maskKey)?.bindGroup ?? resources.sharedLayouts.dummyMaskBindGroup
	);
}

export function collectNodeMasks(
	{ plan, masks }: OngoingSceneRender,
	state: SceneRenderState,
	nodeIndex: number,
): MaskChainSlot[] {
	const slots: MaskChainSlot[] = [];
	for (const { maskKey, inverted } of getNodeMasks(plan, nodeIndex)) {
		const entry = masks.get(maskKey);
		if (!entry) continue;
		noteUnfinishedMask(state, maskKey);
		slots.push({
			textureView: entry.textureView,
			bounds: entry.info.bounds,
			atlasRect: entry.atlasRect,
			inverted,
		});
	}
	return slots;
}

/** Draw the shape of a clip path on the texels of the target it clips. */
export function bakeClipSilhouette(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	clipPath: AnyArtObject,
): GPUTexture {
	const texture = render.resources.texturePool.acquire(
		target.texture.width,
		target.texture.height,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
		"Clip Silhouette",
	);
	const pass = beginOffscreenPass(
		render,
		state,
		texture,
		target.viewport,
		TRANSPARENT_CLEAR,
	);
	encodeClipSilhouette(render, state, pass, clipPath);
	pass.encoder.end();
	return texture;
}

export function encodeClipSilhouette(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	clipPath: AnyArtObject,
): void {
	const isPending = drawClipSilhouette(
		render.resources.device,
		render.resources.paintResources,
		render.resources.filterCapabilities,
		render.resources.elementPipelines.textRenderer ?? null,
		render.resources.bufferArena,
		render.resources.stripRenderer,
		render.docCaches,
		render.canvasTargetCaches,
		render.transforms,
		render.plan.transient.elementsMap,
		pass,
		clipPath,
	);
	if (isPending) state.hasPendingAsyncResources = true;
}

// Helpers

/** Keep what is drawn through a mask that lacks an image or a font from being
 *  taken for final. */
function noteUnfinishedMask(state: SceneRenderState, maskKey: string): void {
	if (state.unfinishedMaskKeys.has(maskKey)) {
		state.hasPendingAsyncResources = true;
	}
}

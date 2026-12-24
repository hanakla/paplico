import {
	type BrushDefSource,
	type DefBake,
	type DefBakeCell,
	registerBrushDefTextures,
	storeBakedDef,
} from "./bakeDefs";
import { encodeDrawNodes } from "./encodeDrawNodes";
import {
	beginOffscreenPass,
	closePass,
	type OngoingSceneRender,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";

/**
 * Draw one cell of a def. The first cell creates the texture, and the last one
 * stores it, so that everything drawn after it can be painted with the def.
 */
export function encodeDefCell(
	render: OngoingSceneRender,
	state: SceneRenderState,
	bake: DefBake,
	{ loadOp, viewport }: DefBakeCell,
	/** The textures that brushes read from the def. */
	brushSources: readonly BrushDefSource[],
	isLastCell: boolean,
): void {
	const { docCaches, plan, resources } = render;
	const { structure, transient } = plan;
	const def = state.unfinishedDef ?? {
		texture: resources.device.createTexture(bake.texture),
		isPending: false,
	};
	state.unfinishedDef = def;
	const { texture } = def;
	const pass = beginOffscreenPass(
		render,
		state,
		texture,
		viewport,
		loadOp === "clear" ? TRANSPARENT_CLEAR : "load",
	);
	closePass(
		render,
		state,
		encodeDrawNodes(
			render,
			state,
			{ texture, viewport, parentBackdrop: null, scissor: null },
			pass,
			structure.defContentById.get(bake.defId) ??
				transient.defContentById.get(bake.defId) ??
				[],
			1,
		),
		{ texture },
	);
	def.isPending ||= state.hasPendingAsyncResources || state.hasUnfinishedDefs;
	if (!isLastCell) return;
	state.unfinishedDef = null;
	state.hasUnfinishedDefs ||= def.isPending;
	storeBakedDef(docCaches.defs, bake, texture, def.isPending);
	// The next def can hold a brush whose tip is this one.
	registerBrushDefTextures(
		resources.brushTextures,
		docCaches.defs,
		brushSources,
	);
}

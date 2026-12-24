import type { RenderPass } from "../00_gpu/RenderPass";
import {
	type DrawTarget,
	type NodePicture,
	type OngoingSceneRender,
	reopenPass,
	type SceneRenderState,
	suspendPass,
} from "./ongoingSceneRender";
import {
	type BakeTask,
	getPictureIndex,
	type StaticDrawNode,
} from "./planScene";
import { runPostponedBake } from "./runBakes";

const NO_SURFACE_KEYS: ReadonlyMap<number, string> = new Map();

const PICTURE_KINDS = {
	"bake-filter": "filter",
	"bake-solid3d": "solids",
	"bake-isolated-group": "surface",
	"bake-isolated-element": "surface",
	"bake-repeat-source": "repeat",
} as const satisfies Partial<Record<BakeTask["kind"], NodePicture["kind"]>>;

/**
 * The picture that the queue holds for `node`, which the caller releases, and
 * the pass that is open then. A postponed picture is made now, which stops
 * `pass`. Null when the queue has none of this kind.
 */
export function takeNodePicture<Kind extends NodePicture["kind"]>(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	{ nodeIndex }: StaticDrawNode,
	opacity: number,
	kind: Kind,
): {
	readonly picture: Extract<NodePicture, { kind: Kind }>;
	readonly pass: RenderPass;
} | null {
	const { bakedPictures, postponedTasks } = state;
	const key = state.surfaceKeysByNode.get(
		kind === "filter"
			? getPictureIndex(render.plan, { kind: "bake-filter", nodeIndex })
			: nodeIndex,
	);
	if (key === undefined) return null;
	let activePass = pass;
	const postponed = postponedTasks.get(key);
	if (postponed !== undefined) {
		const task = render.plan.bakeQueue[postponed];
		if (!("nodeIndex" in task) || PICTURE_KINDS[task.kind] !== kind)
			return null;
		postponedTasks.delete(key);
		suspendPass(render, pass);
		runPostponedBake(render, state, postponed, { target, opacity });
		activePass = reopenPass(render, state, target);
	}
	const baked = bakedPictures.get(key);
	if (!baked || !isPictureOf(baked.picture, kind)) return null;
	bakedPictures.delete(key);
	state.hasPendingAsyncResources ||= baked.isPending;
	return { picture: baked.picture, pass: activePass };
}

/** Run `draw` for a node that the queue does not hold, and so nothing in it. */
export function withoutBakedPictures<T>(
	state: SceneRenderState,
	draw: () => T,
): T {
	const { surfaceKeysByNode } = state;
	state.surfaceKeysByNode = NO_SURFACE_KEYS;
	const result = draw();
	state.surfaceKeysByNode = surfaceKeysByNode;
	return result;
}

function isPictureOf<Kind extends NodePicture["kind"]>(
	picture: NodePicture,
	kind: Kind,
): picture is Extract<NodePicture, { kind: Kind }> {
	return picture.kind === kind;
}

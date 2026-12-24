import { isGroup } from "../../../schema";
import { releaseRenderSurface } from "../00_gpu/RenderSurface";
import { encodeAtlasSurfaces } from "./encodeAtlasSurfaces";
import { encodeDefCell } from "./encodeDefBakes";
import { encodeElementPicture, encodeGroupPicture } from "./encodeDrawNodes";
import { bakeFilterPicture, bakeRepeatSource } from "./encodeFilterBakes";
import { encodeMaskBatch } from "./encodeMasks";
import { bakeOpaqueSolids, planOpaqueSolids } from "./encodeSolidNode";
import type {
	BakedPicture,
	DrawTarget,
	NodePicture,
	OngoingSceneRender,
	SceneRenderState,
} from "./ongoingSceneRender";
import type { PlacedBakeTask } from "./planKeptPictures";
import { getNode } from "./planScene";

/** What a postponed picture will be drawn onto. */
interface PictureParent {
	readonly target: DrawTarget;
	readonly opacity: number;
}

/**
 * Run the tasks from `firstTask` up to `endTask` that no postponed picture
 * waits for. No pass may be open.
 */
export function runBakes(
	render: OngoingSceneRender,
	state: SceneRenderState,
	firstTask: number,
	endTask: number,
): void {
	runTasks(render, state, firstTask, endTask, null, null);
}

/** Make the picture of the postponed task `index`, with everything inside it.
 *  No pass may be open. */
export function runPostponedBake(
	render: OngoingSceneRender,
	state: SceneRenderState,
	index: number,
	parent: PictureParent,
): void {
	const { firstTask } = render.plan.bakeQueue[index];
	runTasks(render, state, firstTask, index + 1, index, parent);
}

/** Release the pictures that nothing has drawn. */
export function releaseBakedPictures(
	render: OngoingSceneRender,
	{ bakedPictures }: SceneRenderState,
): void {
	for (const [key, baked] of bakedPictures) {
		releasePicture(render, baked);
		bakedPictures.delete(key);
	}
}

// Helpers

function runTasks(
	render: OngoingSceneRender,
	state: SceneRenderState,
	firstTask: number,
	endTask: number,
	postponedWith: number | null,
	parent: PictureParent | null,
): void {
	const { bakeQueue } = render.plan;
	const { surfaceKeysByNode } = state;
	for (let index = firstTask; index < endTask; index++) {
		const task = bakeQueue[index];
		if (task.postponedWith !== postponedWith) continue;
		const wasPending = state.hasPendingAsyncResources;
		state.hasPendingAsyncResources = false;
		state.surfaceKeysByNode = task.surfaceKeysByNode;
		runTask(
			render,
			state,
			task,
			index,
			index === postponedWith ? parent : null,
		);
		state.hasPendingAsyncResources ||= wasPending;
		releaseConsumed(render, state, index);
	}
	state.surfaceKeysByNode = surfaceKeysByNode;
}

function runTask(
	render: OngoingSceneRender,
	state: SceneRenderState,
	task: PlacedBakeTask,
	index: number,
	parent: PictureParent | null,
): void {
	switch (task.kind) {
		case "bake-mask": {
			const { bakeQueue } = render.plan;
			const { batch, item } = task.placement;
			if (batch.items.at(-1) !== item) return;
			const keys = new Set(batch.items.map(({ entry }) => entry.maskKey));
			encodeMaskBatch(
				render,
				state,
				batch,
				new Map(
					bakeQueue.flatMap((other) =>
						other.kind === "bake-mask" && keys.has(other.maskKey)
							? [[other.maskKey, other] as const]
							: [],
					),
				),
			);
			return;
		}
		case "bake-def": {
			const { bake, cell, brushSources } = task.placement;
			encodeDefCell(
				render,
				state,
				bake,
				cell,
				brushSources,
				bake.cells.at(-1) === cell,
			);
			return;
		}
		case "bake-color-atlas":
			for (const [key, picture] of encodeAtlasSurfaces(
				render,
				state,
				task.placement,
			)) {
				keepPicture(state, key, picture, task);
			}
			return;
		default: {
			const picture = makePicture(render, state, task, parent);
			if (picture) keepPicture(state, task.surfaceKey, picture, task);
		}
	}
}

function makePicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	task: Extract<PlacedBakeTask, { nodeIndex: number }>,
	parent: PictureParent | null,
): NodePicture | null {
	const { plan } = render;
	const node = getNode(plan, task.nodeIndex);
	const drawPlan = plan.nodeDrawPlans.get(task.nodeIndex);
	if (!drawPlan) return null;
	const { element, filterPlan } = drawPlan;
	const filtered = { node, element };
	const target = parent?.target ?? null;
	const opacity = parent?.opacity ?? 1;
	switch (task.kind) {
		case "bake-filter":
			return (
				filterPlan && {
					kind: "filter",
					surface: bakeFilterPicture(
						render,
						state,
						target,
						filtered,
						filterPlan,
						task.placement.bake,
						task.placement.kept,
						opacity,
					),
				}
			);
		case "bake-solid3d": {
			const plans =
				filterPlan && planOpaqueSolids(render, state, element, filterPlan.runs);
			return (
				plans && {
					kind: "solids",
					solids: bakeOpaqueSolids(
						render,
						state,
						filtered,
						filterPlan.runs,
						plans,
					),
				}
			);
		}
		case "bake-isolated-group":
			return node.kind === "container"
				? encodeGroupPicture(
						render,
						state,
						target,
						node,
						task.placement,
						opacity,
					)
				: null;
		case "bake-isolated-element":
			return node.kind === "element" && !isGroup(element)
				? encodeElementPicture(
						render,
						state,
						target,
						node,
						element,
						task.placement,
						opacity,
					)
				: null;
		case "bake-repeat-source":
			return {
				kind: "repeat",
				source: bakeRepeatSource(render, state, task.nodes, task.placement),
			};
	}
}

function keepPicture(
	{ bakedPictures, hasPendingAsyncResources }: SceneRenderState,
	surfaceKey: string,
	picture: NodePicture,
	{ lastConsumer }: PlacedBakeTask,
): void {
	bakedPictures.set(surfaceKey, {
		picture,
		lastConsumer,
		isPending: hasPendingAsyncResources,
	});
}

/** Release what task `index` was the last to read, and did not draw. */
function releaseConsumed(
	render: OngoingSceneRender,
	{ bakedPictures }: SceneRenderState,
	index: number,
): void {
	for (const [key, baked] of bakedPictures) {
		if (baked.lastConsumer === "main" || baked.lastConsumer > index) continue;
		releasePicture(render, baked);
		bakedPictures.delete(key);
	}
}

function releasePicture(
	{ resources }: OngoingSceneRender,
	{ picture }: BakedPicture,
): void {
	switch (picture.kind) {
		case "filter":
			releaseRenderSurface(picture.surface);
			return;
		case "surface":
			releaseRenderSurface(picture.surface);
			resources.texturePool.release(picture.clipTexture);
			return;
		case "repeat":
			releaseRenderSurface(picture.source.surface);
			return;
		case "solids":
			if (picture.solids.filteredSurface) {
				releaseRenderSurface(picture.solids.filteredSurface);
			}
	}
}

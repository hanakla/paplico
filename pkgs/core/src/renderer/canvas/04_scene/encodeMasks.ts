import type { AnyArtObject } from "../../../schema";
import type { RenderPass } from "../00_gpu/RenderPass";
import {
	buildClipMaskKey,
	computeElementPaintHash,
} from "../01_caches/cacheKeys";
import type { GPUMaskInfo } from "../01_caches/TransformTable";
import { resolveMeshWarp } from "../03_elements/drawMesh";
import { collectDrawnElementIds } from "./bakeFilters";
import {
	bakeSilhouetteBatch,
	type MaskBakeBatch,
	type MaskBakeRequest,
	planMaskBatches,
	storeMaskBatch,
} from "./bakeMasks";
import { encodeDrawNodes } from "./encodeDrawNodes";
import { createPaintHashLookups } from "./encodeFilterBakes";
import {
	type BakeTarget,
	bindTarget,
	type OngoingSceneRender,
	type ScenePlanning,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import {
	type BakeTask,
	DrawNodeMode,
	getNode,
	getNodeBounds,
	getNodeElement,
	getNodeMasks,
	getTransformSlot,
	isDrawnPastView,
	type PlannedMaskBake,
	type ScenePlan,
} from "./planScene";
import { createRectTarget } from "./surfaces";

/** A clip group inside a mesh. The warp moves its clip path and members, so
 *  they get masks and transform slots of their own. */
interface WarpMask {
	readonly meshId: string;
	readonly clipId: string;
	readonly memberIds: readonly string[];
	readonly request: MaskBakeRequest;
}

/** Size the masks of a render, reserve their places, and decide which of them
 *  have to be drawn. */
export function planMaskBakes(
	planning: ScenePlanning,
	{ texture }: BakeTarget,
): readonly MaskBakeBatch[] {
	const { plan, masks, transforms, resources } = planning;
	const { elementsMap } = plan.transient;
	for (const ids of listPreviewedIds(planning)) masks.invalidate(ids);

	const warpMasks = collectWarpMasks(planning);
	const { batches, coveredKeys } = planMaskBatches(
		[
			...listPlannedMasks(plan).map(
				({ maskKey, mode, sourceIds, coverBounds, defId, ignoresView }) => ({
					key: maskKey,
					mode,
					sources: sourceIds
						.map((id) => elementsMap.get(id))
						.filter((source) => source !== undefined),
					coverBounds,
					defId,
					ignoresView,
					dependencyIds: collectMaskDependencies(
						sourceIds,
						elementsMap,
						transforms.parentMap,
					),
					paintHashes:
						mode === "appearance"
							? computeSourcePaintHashes(planning, sourceIds)
							: undefined,
				}),
			),
			...warpMasks.map(({ request }) => request),
		],
		masks,
		elementsMap,
		plan.cullBounds,
		plan.viewport,
		texture.width,
		texture.height,
		resources.device.limits.maxTextureDimension2D,
	);
	masks.releaseStaleEntries(coveredKeys);
	writeMaskSlots(planning, warpMasks);
	return batches;
}

/** Ids of the elements that change without a document change. */
export function listPreviewedIds({
	options,
}: Pick<ScenePlanning, "options">): ReadonlySet<string>[] {
	return [
		options?.transientElementIds ?? new Set(),
		options?.previewedElementIds ?? new Set(),
	];
}

type MaskTask = Extract<BakeTask, { kind: "bake-mask" }>;

export function encodeMaskBatch(
	render: OngoingSceneRender,
	state: SceneRenderState,
	batch: MaskBakeBatch,
	tasksByMask: ReadonlyMap<string, MaskTask>,
): void {
	const staging = render.resources.texturePool.acquire(
		batch.stagingWidth,
		batch.stagingHeight,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Mask Staging",
	);
	if (batch.mode === "silhouette") {
		const pendingSourceIds = bakeSilhouetteBatch(
			render.resources.device,
			render.encoder,
			batch,
			staging,
			render.resources.paintResources,
			render.resources.filterCapabilities,
			render.resources.elementPipelines.textRenderer ?? null,
			render.resources.bufferArena,
			render.resources.stripRenderer,
			render.docCaches,
			render.canvasTargetCaches,
			render.transforms,
			render.plan.transient.elementsMap,
		);
		for (const id of pendingSourceIds) state.unfinishedMaskSourceIds.add(id);
		for (const { entry, sources } of batch.items) {
			if (!sources.some(({ id }) => pendingSourceIds.includes(id))) continue;
			state.unfinishedMaskKeys.add(entry.maskKey);
			state.hasPendingAsyncResources = true;
		}
	} else {
		encodeAppearanceMasks(render, state, batch, staging, tasksByMask);
	}
	storeMaskBatch(render.encoder, batch, staging);
	render.resources.texturePool.release(staging);
}

/**
 * Write the masks of a render into the transform slots of the nodes that
 * multiply their mask in their own shader. A slot keeps only the last write
 * before the submit, so this runs once per render.
 */
function writeMaskSlots(
	{ plan, masks, transforms }: ScenePlanning,
	warpMasks: readonly WarpMask[],
): void {
	transforms.assignAuxiliaryMaskSlots(
		warpMasks.flatMap(({ meshId, clipId, memberIds }) =>
			[clipId, ...memberIds].map((id) => ({ id, inheritFromId: meshId })),
		),
	);
	const maskInfoBySlot = new Map<number, GPUMaskInfo>();
	for (const nodeIndex of plan.inlineMaskKeysByNode.keys()) {
		const [{ maskKey, inverted }] = getNodeMasks(plan, nodeIndex);
		const entry = masks.get(maskKey);
		if (!entry) continue;
		maskInfoBySlot.set(getTransformSlot(plan, nodeIndex), {
			...entry.info,
			inverted,
		});
	}
	for (const { request, memberIds } of warpMasks) {
		const entry = masks.get(request.key);
		if (!entry) continue;
		for (const id of memberIds) {
			maskInfoBySlot.set(transforms.getSlot(id), entry.info);
		}
	}
	transforms.replaceMasks(maskInfoBySlot);
}

function listPlannedMasks({ bakeQueue }: ScenePlan): PlannedMaskBake[] {
	return bakeQueue.flatMap((task) =>
		task.kind === "bake-mask" && task.plan ? [task.plan] : [],
	);
}

/** The clip groups inside the visible meshes. */
function collectWarpMasks({
	plan,
	docCaches,
	resources,
	transforms,
}: ScenePlanning): WarpMask[] {
	const { structure, transient } = plan;
	const { elementsMap } = transient;
	const collect = (nodeIndex: number) => {
		if (plan.drawModeByNode[nodeIndex] === DrawNodeMode.Hidden) return [];
		const node = getNode(plan, nodeIndex);
		const mesh = getNodeElement(plan, node);
		const coverBounds = getNodeBounds(plan, node.nodeIndex);
		if (mesh?.type !== "mesh" || !coverBounds) return [];
		const { warp } = resolveMeshWarp(
			mesh,
			elementsMap,
			docCaches,
			resources.elementPipelines.textRenderer ?? null,
			resources.filterCapabilities,
		);
		return warp.clipGroups.map(({ id, clipPath, memberIds }) => ({
			meshId: mesh.id,
			clipId: id,
			memberIds,
			request: {
				key: buildClipMaskKey(id),
				mode: "silhouette" as const,
				sources: [clipPath],
				coverBounds,
				ignoresView: isDrawnPastView(plan, node.nodeIndex),
				dependencyIds: collectMaskDependencies(
					[mesh.id],
					elementsMap,
					transforms.parentMap,
				),
			},
		}));
	};
	return [
		...structure.meshNodes.flatMap(collect),
		...transient.meshNodes.flatMap(collect),
	];
}

/** Draw the content of each object mask in `batch` the way it looks. */
function encodeAppearanceMasks(
	render: OngoingSceneRender,
	state: SceneRenderState,
	batch: MaskBakeBatch,
	staging: GPUTexture,
	tasksByMask: ReadonlyMap<string, MaskTask>,
): void {
	let hasPendingResources = state.hasPendingAsyncResources;
	let pass: RenderPass | null = null;
	for (const { entry, sources, stagingRect, viewport } of batch.items) {
		const target = createRectTarget(staging, stagingRect, viewport);
		pass = pass
			? bindTarget(render, target, pass.encoder)
			: bindTarget(
					render,
					target,
					render.encoder.beginRenderPass({
						label: batch.label,
						colorAttachments: [
							{
								view: staging.createView(),
								clearValue: TRANSPARENT_CLEAR,
								loadOp: "clear",
								storeOp: "store",
							},
						],
					}),
				);
		state.hasPendingAsyncResources = false;
		const task = tasksByMask.get(entry.maskKey);
		state.surfaceKeysByNode = task?.surfaceKeysByNode ?? new Map();
		pass = encodeDrawNodes(
			render,
			state,
			target,
			pass,
			task?.plan?.contentNodes ?? [],
			1,
		);
		render.resources.brushRenderer.ribbons.flush();
		if (state.hasPendingAsyncResources || state.hasUnfinishedDefs) {
			for (const { id } of sources) state.unfinishedMaskSourceIds.add(id);
			state.unfinishedMaskKeys.add(entry.maskKey);
			hasPendingResources = true;
		}
	}
	state.hasPendingAsyncResources = hasPendingResources;
	pass?.encoder.end();
}

/** What each source looks like, the defs and images that paint it included. */
function computeSourcePaintHashes(
	planning: ScenePlanning,
	sourceIds: readonly string[],
): Map<string, string> {
	const { elementsMap } = planning.plan.transient;
	const lookups = createPaintHashLookups(planning);
	const hashes = new Map<string, string>();
	for (const id of sourceIds) {
		const source = elementsMap.get(id);
		if (source) {
			hashes.set(id, computeElementPaintHash(source, elementsMap, lookups));
		}
	}
	return hashes;
}

/** Ids whose change alters a mask drawn from `sourceIds`: what the sources
 *  contain, and the ancestors that place them. */
function collectMaskDependencies(
	sourceIds: readonly string[],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	parentMap: ReadonlyMap<string, string>,
): Set<string> {
	const ids = collectDrawnElementIds(sourceIds, elementsMap);
	for (const sourceId of sourceIds) {
		let parentId = parentMap.get(sourceId);
		while (parentId !== undefined && !ids.has(parentId)) {
			ids.add(parentId);
			parentId = parentMap.get(parentId);
		}
	}
	return ids;
}

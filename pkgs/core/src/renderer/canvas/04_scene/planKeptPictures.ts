import {
	type AnyArtObject,
	type BoundingBox,
	getContainerChildIds,
	isGroup,
} from "../../../schema";
import { MAX_WAITING_BYTES } from "../00_gpu/gpuCacheBudget";
import type { ColorRenderSurface } from "../00_gpu/RenderSurface";
import { getBytesPerTexel, quantizeSize } from "../00_gpu/TexturePool";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import type { ColorAtlasSlot } from "../02_primitives/ColorBakeAtlas";
import {
	type BrushDefSource,
	type DefBake,
	type DefBakeCell,
	type DefBakePlan,
	planDefBakes,
	registerBrushDefTextures,
} from "./bakeDefs";
import {
	type BakeArea,
	countKeptBytes,
	createAreaTarget,
	createBakeArea,
	type ElementBakePlan,
	type FilterBakePlan,
	findReusableBake,
	findStaleBake,
	type IsolatedBakePlan,
	type KeptBake,
	planFilterBake,
	planIsolatedBake,
} from "./bakeFilters";
import type { MaskBakeBatch, MaskBakeItem } from "./bakeMasks";
import { computeBackdropContentKey } from "./drawBackdropFilter";
import { planMixingStrokeRead } from "./encodeBackdropNode";
import {
	createBakeCaching,
	createBakeView,
	findPlannedBake,
	servesView,
} from "./encodeFilterBakes";
import { planMaskBakes } from "./encodeMasks";
import { planAlbedoTarget, planOpaqueSolids } from "./encodeSolidNode";
import { planRepeatSourceBake } from "./expandRepeatInstances";
import { isMaskedAway } from "./nodeMasks";
import type { BakeTarget, ScenePlanning } from "./ongoingSceneRender";
import {
	type BakeTask,
	containsBackdropRead,
	DrawNodeMode,
	drawsUnderlay,
	findFirstRedrawTask,
	getPictureIndex,
	getRedrawnScopeId,
	getUsedDefIds,
	isOutsideRegion,
	listLayersWithNodes,
	type NodeDrawPlan,
	type PlannedAtlasItem,
	type ScenePlan,
	selectNodeTable,
} from "./planScene";
import {
	computeSurfaceArea,
	getVisibleBounds,
	planSurface,
	type SurfacePlan,
} from "./surfaces";

/** A small surface with its place in a shared page. */
export interface PlacedAtlasItem extends PlannedAtlasItem {
	readonly slot: ColorAtlasSlot;
	/** Slot of the shape of its clip path. */
	readonly clipSlot: ColorAtlasSlot | null;
}

/** What each kind of task has to know to draw. */
interface BakePlacements {
	"bake-def": {
		readonly bake: DefBake;
		readonly cell: DefBakeCell;
		readonly brushSources: readonly BrushDefSource[];
	};
	/** The masks of a batch are drawn in one pass, by the last of their tasks. */
	"bake-mask": { readonly batch: MaskBakeBatch; readonly item: MaskBakeItem };
	"bake-color-atlas": readonly PlacedAtlasItem[];
	"bake-filter": {
		readonly bake: FilterBakePlan | IsolatedBakePlan;
		/** Set when later renders may use the picture. */
		readonly kept: KeptBake | null;
	};
	"bake-solid3d": null;
	"bake-isolated-group": SurfacePlan;
	"bake-isolated-element": SurfacePlan;
	"bake-repeat-source": {
		readonly area: BakeArea;
		readonly sourceBounds: BoundingBox;
	};
}

/** A task with what is known of its texture before it runs. */
export type PlacedBakeTask = {
	[Kind in BakeTask["kind"]]: Extract<BakeTask, { kind: Kind }> & {
		readonly placement: BakePlacements[Kind];
		/** Index of the task that is run just before its result is drawn, together
		 *  with this one. Null for a task that is run ahead of the scene pass, or
		 *  ahead of what is drawn over the dimmed picture. */
		readonly postponedWith: number | null;
	};
}[BakeTask["kind"]];

/** What a render does with the filter bake of a node. */
export type PlannedFilterBake =
	/** Draw the kept one, whatever its density. */
	| {
			readonly kind: "kept";
			readonly surface: ColorRenderSurface;
			readonly kept: KeptBake;
	  }
	| {
			readonly kind: "bake";
			readonly bake: FilterBakePlan | IsolatedBakePlan;
			readonly kept: KeptBake;
			/** Whether later renders may use the bake. */
			readonly isKept: boolean;
	  };

/** A plan that can be rendered: every picture has its size, and what is reused
 *  from an earlier render is decided. */
export interface PlacedScenePlan extends ScenePlan {
	readonly bakeQueue: readonly PlacedBakeTask[];
	/** The decision for each node with a filter bake. The bakes of other nodes
	 *  last for one render. */
	readonly filterBakes: ReadonlyMap<number, PlannedFilterBake>;
}

export interface KeptPictureSchedule {
	readonly plan: PlacedScenePlan;
	/** Pictures that a later render has to draw again. One that is made from
	 *  others comes after them. */
	readonly deferredPictures: readonly DeferredPicture[];
}

/** An element that a render draws from a picture of another density or view. */
export interface DeferredPicture {
	readonly elementId: string;
	/** World region that shows the picture. */
	readonly bounds: BoundingBox;
	/** What it takes of the budget to replace the picture. */
	readonly replacedBytes: number;
}

/**
 * Go through the queue of a plan once, in the order in which it is drawn. Decide
 * which kept pictures the render reuses, replaces, or draws as they are although
 * they were made for another density or view. Give every other task its size and
 * its place, and postpone those that read what lies beneath them, or whose
 * pictures would hold too much memory while they wait.
 *
 * The render replaces and evicts at most `budgetBytes` of kept filter bakes. The
 * first replacement is always allowed, so that every render gets closer to the
 * end. Null keeps and reuses none.
 *
 * `target` is what the render draws into. The render replaces no bake of
 * `postponedRebakeIds`, which a later one will do.
 */
export function planKeptPictures(
	planning: ScenePlanning,
	target: BakeTarget,
	budgetBytes: number | null,
	postponedRebakeIds: ReadonlySet<string> = NO_IDS,
): KeptPictureSchedule {
	const { plan, canvasTargetCaches } = planning;
	// The pictures are keyed by the revisions of the defs that paint them.
	const usedDefs = planUsedDefs(planning);
	const batches = planMaskBakes(planning, target);
	const caches = budgetBytes === null ? null : canvasTargetCaches;
	const draft: PlacementDraft = {
		planning,
		sceneTarget: target,
		partsByConsumer: groupByConsumer(plan.bakeQueue),
		editedScopeId: findEditedScopeId(planning),
		caches,
		budgetBytes: budgetBytes ?? 0,
		postponedRebakeIds,
		replacedBytes: 0,
		addedBytes: 0,
		waitingBytes: 0,
		queue: [],
		filterBakes: new Map(),
		deferredPictures: collectOutdatedMixStrokes(planning, target),
	};
	caches?.filteredElement.beginFrame();
	const placed = placeQueue(draft, batches, usedDefs);
	caches?.filteredElement.setEvictionLimit(
		draft.budgetBytes - draft.replacedBytes,
	);
	return {
		plan: {
			...plan,
			...placed,
			filterBakes: draft.filterBakes,
		},
		deferredPictures: draft.deferredPictures,
	};
}

/** `plan` for a render that draws none of its nodes from pictures. */
export function planWithoutPictures(plan: ScenePlan): PlacedScenePlan {
	return {
		...plan,
		bakeQueue: [],
		surfaceKeysByNode: new Map(),
		filterBakes: new Map(),
	};
}

// Helpers

type PartsByConsumer = ReadonlyMap<number | "main", readonly number[]>;
type NodeBakeTask = Extract<BakeTask, { nodeIndex: number }>;

/** The placed queue while it is written, and what it is written from. */
interface PlacementDraft {
	readonly planning: ScenePlanning;
	readonly sceneTarget: BakeTarget;
	/** Indices in the queue of the plan. */
	readonly partsByConsumer: PartsByConsumer;
	/** Element that is edited from inside. Whatever contains it is drawn without
	 *  it, so no bake of a container can be kept. */
	readonly editedScopeId: string | null;
	/** Null when no filter bake is kept or reused. */
	readonly caches: CanvasTargetCaches | null;
	readonly budgetBytes: number;
	readonly postponedRebakeIds: ReadonlySet<string>;
	/** Bytes of the kept bakes that the render replaces so far. */
	replacedBytes: number;
	/** Bytes by which the kept bakes grow so far. */
	addedBytes: number;
	/** Bytes of the pictures that wait at this point of the queue. */
	waitingBytes: number;
	readonly queue: PlacedBakeTask[];
	readonly filterBakes: Map<number, PlannedFilterBake>;
	readonly deferredPictures: DeferredPicture[];
}

/** What the pictures of placed tasks are drawn into. */
interface PlacedConsumer {
	readonly target: BakeTarget;
	/** The area around the content that a kept bake has to serve. It is larger
	 *  than a surface that shows only a part of it. Null where none is kept. */
	readonly keptTarget: BakeTarget | null;
	readonly surfaceKeysByNode: Map<number, string>;
	readonly taskIndices: number[];
}

/** A picture whose size is known. */
interface SizedPicture {
	readonly task: DistributedPlacement;
	/** What its content is drawn into, null when it has none in the queue. */
	readonly contentTarget: BakeTarget | null;
	readonly keptTarget: BakeTarget | null;
	/** Bytes that the picture holds until it is drawn. */
	readonly byteSize: number;
}

type TaskLink =
	| "lastConsumer"
	| "firstTask"
	| "surfaceKeysByNode"
	| "postponedWith";
type DistributedOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;
type DistributedPlacement = DistributedOmit<PlacedBakeTask, TaskLink>;

/** The bake of a node that later renders may use, if the budget allows it. */
interface KeptCandidate {
	readonly bake: FilterBakePlan | IsolatedBakePlan;
	readonly kept: KeptBake;
	readonly replacesBake: boolean;
	readonly replacedBytes: number;
	readonly addedBytes: number;
}

const NO_IDS: ReadonlySet<string> = new Set();

function placeQueue(
	draft: PlacementDraft,
	batches: readonly MaskBakeBatch[],
	usedDefs: DefBakePlan,
): Pick<PlacedScenePlan, "bakeQueue" | "surfaceKeysByNode"> {
	const { planning, sceneTarget, partsByConsumer } = draft;
	const { plan } = planning;
	const scene = openConsumer(sceneTarget, sceneTarget);
	placeMasksAndDefs(draft, scene, batches, usedDefs);
	const layerSurfaces = planLayerSurfaces(plan, sceneTarget, getMaxSide(draft));
	const firstRedrawTask = findFirstRedrawTask(
		plan,
		getRedrawnScopeId(planning.options?.editing),
	);
	let isRedraw = false;
	for (const index of partsByConsumer.get("main") ?? []) {
		const task = plan.bakeQueue[index];
		if (index >= firstRedrawTask && !isRedraw) {
			isRedraw = true;
			draft.waitingBytes = 0;
		}
		if (task.kind === "bake-color-atlas") placeAtlas(draft, scene, task);
		if (!("nodeIndex" in task)) continue;
		const layerSurface = isRedraw
			? null
			: findLayerSurface(layerSurfaces, task.nodeIndex);
		placeNodeTask(
			draft,
			layerSurface ? { ...scene, target: layerSurface } : scene,
			task,
			index,
		);
	}
	return {
		bakeQueue: draft.queue,
		surfaceKeysByNode: scene.surfaceKeysByNode,
	};
}

/** Place the masks and defs that an earlier render did not leave, and give the
 *  brushes the textures of those that it left. */
function placeMasksAndDefs(
	draft: PlacementDraft,
	scene: PlacedConsumer,
	batches: readonly MaskBakeBatch[],
	{ bakes, brushSources }: DefBakePlan,
): void {
	const { plan, resources, docCaches } = draft.planning;
	const { bakeQueue } = plan;
	registerBrushDefTextures(
		resources.brushTextures,
		docCaches.defs,
		brushSources,
	);
	const masks = new Map(
		bakeQueue.flatMap((task, index) =>
			task.kind === "bake-mask" ? [[task.maskKey, { task, index }]] : [],
		),
	);
	const defs = new Map(
		bakeQueue.flatMap((task, index) =>
			task.kind === "bake-def" ? [[task.defId, index]] : [],
		),
	);
	const waiting = new Set(batches);
	const placeBatches = (selected: readonly MaskBakeBatch[]): void => {
		for (const batch of selected) {
			waiting.delete(batch);
			const firstTask = draft.queue.length;
			for (const item of batch.items) {
				const { maskKey } = item.entry;
				const { width, height } = item.stagingRect;
				const planned = masks.get(maskKey);
				placeWithParts(
					draft,
					scene,
					{
						texture: { width, height },
						viewport: item.viewport,
						scissor: { x: 0, y: 0, width, height },
					},
					null,
					planned?.index ?? null,
					{
						kind: "bake-mask",
						maskKey,
						plan: planned?.task.plan ?? null,
						placement: { batch, item },
					},
				);
			}
			keepUntilLastTask(draft, scene, firstTask);
		}
	};
	placeBatches(batches.filter(({ mode }) => mode === "silhouette"));
	for (const bake of bakes) {
		const { defId } = bake;
		placeBatches([...waiting].filter((batch) => batch.defId === defId));
		const [width, height] = bake.texture.size;
		// The cells draw the same nodes one after the other.
		for (const cell of bake.cells) {
			placeWithParts(
				draft,
				scene,
				{ texture: { width, height }, viewport: cell.viewport, scissor: null },
				null,
				defs.get(defId) ?? null,
				{
					kind: "bake-def",
					defId,
					placement: {
						bake,
						cell,
						brushSources: brushSources.filter(
							(source) => source.defId === defId,
						),
					},
				},
			);
		}
	}
	placeBatches([...waiting]);
}

function placeNodeTask(
	draft: PlacementDraft,
	consumer: PlacedConsumer,
	task: NodeBakeTask,
	/** Index in the queue of the plan, null when the task is not listed there. */
	index: number | null,
): void {
	const { plan } = draft.planning;
	const drawPlan = plan.nodeDrawPlans.get(task.nodeIndex);
	if (
		!drawPlan ||
		isMaskedAway(draft.planning, task.nodeIndex) ||
		isOutsideRegion(plan, task.nodeIndex, consumer.target.contentRegion)
	) {
		return;
	}
	const candidate =
		task.kind === "bake-filter"
			? decideKeptBake(draft, consumer, task, drawPlan)
			: null;
	if (candidate === "kept") return;
	const sized = sizePicture(draft, consumer, task, drawPlan, candidate);
	if (!sized) return;

	const isOverBudget = draft.waitingBytes >= MAX_WAITING_BYTES;
	const { waitingBytes, deferredPictures } = draft;
	// Everything before a postponed picture has been drawn when it is made.
	if (isOverBudget) draft.waitingBytes = 0;
	const deferredBefore = deferredPictures.length;
	const placedIndex = placeWithParts(
		draft,
		consumer,
		sized.contentTarget,
		sized.keptTarget,
		index,
		sized.task,
		candidate
			? () =>
					keepIfPossible(
						draft,
						task.nodeIndex,
						drawPlan,
						candidate,
						// A bake that shows an outdated one would be outdated itself.
						deferredPictures.length === deferredBefore,
					)
			: undefined,
	);
	const readsBackdrop = drawsUnderlay(plan, task)
		? drawPlan.underlayReadsBackdrop
		: task.kind !== "bake-repeat-source" && drawPlan.readsBackdrop;
	if (readsBackdrop || isOverBudget) {
		draft.waitingBytes = waitingBytes;
		postpone(draft, placedIndex);
	} else {
		draft.waitingBytes += sized.byteSize;
	}
}

/** Place what the task draws, and then the task. Returns its index. */
function placeWithParts(
	draft: PlacementDraft,
	consumer: PlacedConsumer,
	contentTarget: BakeTarget | null,
	keptTarget: BakeTarget | null,
	plannedIndex: number | null,
	task: DistributedPlacement,
	/** Decides whether the picture is kept, once its parts are placed. */
	decideKept?: () => KeptBake | null,
): number {
	const { queue, planning, partsByConsumer } = draft;
	const firstTask = queue.length;
	const { waitingBytes } = draft;
	const picture = openConsumer(contentTarget ?? consumer.target, keptTarget);
	if (contentTarget && plannedIndex !== null) {
		for (const part of partsByConsumer.get(plannedIndex) ?? []) {
			const inner = planning.plan.bakeQueue[part];
			if ("nodeIndex" in inner) placeNodeTask(draft, picture, inner, part);
		}
	}
	const index = queue.length;
	for (const part of picture.taskIndices) {
		queue[part] = { ...queue[part], lastConsumer: index };
	}
	draft.waitingBytes = waitingBytes;
	const links = {
		lastConsumer: "main" as const,
		firstTask,
		surfaceKeysByNode: picture.surfaceKeysByNode,
		postponedWith: null,
	};
	const decided =
		task.kind === "bake-filter" && decideKept
			? { ...task, placement: { ...task.placement, kept: decideKept() } }
			: task;
	if ("nodeIndex" in decided) {
		// One node can be drawn into several pictures.
		const surfaceKey = `${decided.kind}:${decided.nodeIndex}:${index}`;
		consumer.surfaceKeysByNode.set(
			getPictureIndex(planning.plan, decided),
			surfaceKey,
		);
		queue.push({ ...decided, ...links, surfaceKey });
	} else {
		queue.push({ ...decided, ...links });
	}
	consumer.taskIndices.push(index);
	return index;
}

/** The masks of a batch are drawn by the last of their tasks, so what each of
 *  them reads has to stay until then. */
function keepUntilLastTask(
	{ queue }: PlacementDraft,
	{ taskIndices }: PlacedConsumer,
	firstTask: number,
): void {
	const batchTasks = new Set(taskIndices.filter((index) => index >= firstTask));
	const lastTask = queue.length - 1;
	for (let i = firstTask; i < lastTask; i++) {
		const { lastConsumer } = queue[i];
		if (lastConsumer === "main" || !batchTasks.has(lastConsumer)) continue;
		queue[i] = { ...queue[i], lastConsumer: lastTask };
	}
}

/** Make a task and its parts wait until the picture is drawn. */
function postpone({ queue }: PlacementDraft, index: number): void {
	for (let i = queue[index].firstTask; i <= index; i++) {
		const task = queue[i];
		if (task.postponedWith !== null) continue;
		queue[i] = { ...task, postponedWith: index };
	}
}

function placeAtlas(
	draft: PlacementDraft,
	scene: PlacedConsumer,
	task: Extract<BakeTask, { kind: "bake-color-atlas" }>,
): void {
	const { planning, sceneTarget } = draft;
	const { plan, resources } = planning;
	const placement: PlacedAtlasItem[] = [];
	for (const item of task.items) {
		const { nodeIndex, ownSurface } = item;
		if (isMaskedAway(planning, nodeIndex)) continue;
		const { bounds, element } = ownSurface;
		const area =
			bounds && computeSurfaceArea(sceneTarget, bounds, getMaxSide(draft));
		if (!area) continue;
		const { width, height } = area;
		const needsClip = hasClipPath(plan, element);
		const slot = resources.colorAtlas.reserve(width, height);
		const clipSlot =
			slot && needsClip ? resources.colorAtlas.reserve(width, height) : null;
		if (!slot || (needsClip && !clipSlot)) {
			placeNodeTask(draft, scene, ownSurface, null);
			continue;
		}
		placement.push({ ...item, slot, clipSlot });
		scene.surfaceKeysByNode.set(nodeIndex, item.surfaceKey);
	}
	if (placement.length === 0) return;
	placeWithParts(draft, scene, null, null, null, { ...task, placement });
}

/** Null when the target of `consumer` shows nothing of the node. */
function sizePicture(
	draft: PlacementDraft,
	consumer: PlacedConsumer,
	task: NodeBakeTask,
	{ element, filterPlan }: NodeDrawPlan,
	candidate: KeptCandidate | null,
): SizedPicture | null {
	const { planning } = draft;
	const { plan, resources, document, canvasTargetCaches } = planning;
	const { target } = consumer;
	const bytesPerTexel = getBytesPerTexel(resources.canvasFormat);
	const countBytes = ({ width, height }: { width: number; height: number }) =>
		quantizeSize(width) * quantizeSize(height) * bytesPerTexel;
	switch (task.kind) {
		case "bake-filter": {
			const drawn =
				candidate?.bake ??
				(filterPlan &&
					sizeFilterBake(draft, target, task.nodeIndex, element, filterPlan));
			if (!drawn) return null;
			const contentTarget =
				"area" in drawn
					? createAreaTarget(drawn.area, drawn.contentRegion)
					: createAreaTarget(drawn.appearanceArea, null);
			return {
				task: { ...task, placement: { bake: drawn, kept: null } },
				contentTarget,
				// The content of an underlay is drawn again over it, from the same
				// bakes.
				keptTarget: filterPlan?.isUnderlay
					? consumer.keptTarget
					: consumer.keptTarget && contentTarget,
				byteSize: countBytes(
					"area" in drawn ? drawn.area : drawn.accumulatorArea,
				),
			};
		}
		case "bake-isolated-group":
		case "bake-isolated-element": {
			const placement =
				task.bounds && planSurface(target, task.bounds, getMaxSide(draft));
			if (!placement) return null;
			return {
				task: { ...task, placement },
				contentTarget: createSurfaceTarget(placement),
				keptTarget: consumer.keptTarget,
				byteSize: countBytes(placement) * (hasClipPath(plan, element) ? 2 : 1),
			};
		}
		case "bake-repeat-source": {
			const source = planRepeatSourceBake(
				task.element,
				plan.transient.elementsMap,
				canvasTargetCaches?.transforms.localBounds,
			);
			const area =
				source &&
				createBakeArea(
					source.sourceBounds,
					(document.rasterizationDpi ?? 72) / 72,
					getMaxSide(draft),
					false,
				);
			return (
				source &&
				area && {
					task: {
						...task,
						placement: { area, sourceBounds: source.sourceBounds },
					},
					contentTarget: createAreaTarget(area, null),
					keptTarget: null,
					byteSize: countBytes(area),
				}
			);
		}
		case "bake-solid3d": {
			const solids =
				filterPlan &&
				planOpaqueSolids(
					planning,
					{ hasPendingAsyncResources: false },
					element,
					filterPlan.runs,
				);
			return (
				solids && {
					task: { ...task, placement: null },
					contentTarget: planAlbedoTarget(planning, solids),
					keptTarget: null,
					// The solids belong to a cache.
					byteSize: 0,
				}
			);
		}
	}
}

/** The bake of a node for this render alone, over what `target` shows of it. */
function sizeFilterBake(
	{ planning, filterBakes }: PlacementDraft,
	target: BakeTarget,
	nodeIndex: number,
	element: AnyArtObject,
	filterPlan: ElementBakePlan,
): FilterBakePlan | IsolatedBakePlan | null {
	const { plan, resources, options } = planning;
	const view = createBakeView(planning, target);
	const planned = findPlannedBake(filterBakes, nodeIndex, filterPlan, view);
	if (planned?.kind === "bake") return planned.bake;
	const isolation = filterPlan.runs.find(
		(run) => run.kind === "isolated-appearances",
	);
	return isolation
		? planIsolatedBake(
				filterPlan,
				isolation.appearances,
				view,
				resources.filterRenderer,
				plan.transient.elementsMap,
				planning.docCaches,
				options?.transientElementIds?.has(element.id) ?? false,
				null,
			)
		: planFilterBake(
				filterPlan,
				view,
				resources.filterRenderer,
				plan.transient.elementsMap,
				null,
				"render-only",
			);
}

/**
 * Whether the render draws an earlier bake of the node. Null when it bakes the
 * node for itself alone. Otherwise the bake that later renders could use.
 */
function decideKeptBake(
	draft: PlacementDraft,
	{ target, keptTarget }: PlacedConsumer,
	{ nodeIndex }: NodeBakeTask,
	{ element, filterPlan }: NodeDrawPlan,
): "kept" | KeptCandidate | null {
	const { planning, caches, filterBakes } = draft;
	const { plan, resources } = planning;
	if (
		!caches ||
		!keptTarget ||
		!filterPlan ||
		isOutsideRegion(plan, nodeIndex, keptTarget.contentRegion)
	) {
		return null;
	}
	const view = createBakeView(planning, target);
	const decided = filterBakes.get(nodeIndex);
	if (decided) {
		// A node that is drawn twice keeps the decision for the first time.
		const isKept = decided.kind === "kept" || decided.isKept;
		return isKept && servesView(decided.kept, filterPlan, view) ? "kept" : null;
	}
	const bake = planKeepableBake(
		draft,
		keptTarget,
		nodeIndex,
		element,
		filterPlan,
	);
	if (!bake?.kept || !servesView(bake.kept, filterPlan, view)) return null;
	const { kept } = bake;
	const reusable = findReusableBake(caches, element.id, kept);
	if (reusable) {
		filterBakes.set(nodeIndex, { kind: "kept", surface: reusable, kept });
		return "kept";
	}
	const area = "area" in bake ? bake.area : bake.accumulatorArea;
	const entry = caches.getFilteredElement(element.id);
	const keptBytes = countKeptBytes(area, resources.canvasFormat);
	const addedBytes = keptBytes - (entry?.byteSize ?? 0);
	// A zoom out destroys the larger of the two textures, a zoom in makes it.
	const replacedBytes = entry ? Math.max(entry.byteSize, keptBytes) : 0;
	const stale = findStaleBake(caches, element.id, kept);
	if (stale && !canKeep(draft, element.id, replacedBytes, addedBytes)) {
		filterBakes.set(nodeIndex, { kind: "kept", surface: stale, kept });
		deferPicture(draft, element.id, filterPlan.textureBounds, replacedBytes);
		return "kept";
	}
	return {
		bake,
		kept,
		replacesBake: entry !== undefined,
		replacedBytes,
		addedBytes,
	};
}

/** Note whether later renders may use the bake, and return it if so. */
function keepIfPossible(
	draft: PlacementDraft,
	nodeIndex: number,
	{ element, filterPlan }: NodeDrawPlan,
	{ bake, kept, replacesBake, replacedBytes, addedBytes }: KeptCandidate,
	isUpToDate: boolean,
): KeptBake | null {
	const isKept =
		isUpToDate && canKeep(draft, element.id, replacedBytes, addedBytes);
	if (isKept) {
		draft.replacedBytes += replacedBytes;
		draft.addedBytes += addedBytes;
	} else if (filterPlan && (!isUpToDate || replacesBake)) {
		// A bake that only finds no room in the cache shows the right pixels.
		deferPicture(draft, element.id, filterPlan.textureBounds, replacedBytes);
	}
	draft.filterBakes.set(nodeIndex, { kind: "bake", bake, kept, isKept });
	return isKept ? kept : null;
}

function planKeepableBake(
	{ planning, editedScopeId }: PlacementDraft,
	target: BakeTarget,
	nodeIndex: number,
	element: AnyArtObject,
	filterPlan: ElementBakePlan,
): FilterBakePlan | IsolatedBakePlan | null {
	const { plan, resources, options } = planning;
	const { filterRenderer } = resources;
	const view = createBakeView(planning, target);
	const isUncacheable =
		// A later frame can have another picture beneath the node.
		containsBackdropRead(plan, nodeIndex) ||
		(editedScopeId !== null &&
			element.id !== editedScopeId &&
			containsElement(element, editedScopeId, plan.transient.elementsMap));
	const caching = isUncacheable ? null : createBakeCaching(planning, nodeIndex);
	const isolation = filterPlan.runs.find(
		(run) => run.kind === "isolated-appearances",
	);
	return isolation
		? planIsolatedBake(
				filterPlan,
				isolation.appearances,
				view,
				filterRenderer,
				plan.transient.elementsMap,
				planning.docCaches,
				options?.transientElementIds?.has(element.id) ?? false,
				caching,
			)
		: planFilterBake(
				filterPlan,
				view,
				filterRenderer,
				plan.transient.elementsMap,
				caching,
				// The cut bake around this one is what later frames reuse. A kept
				// bake would be cut on a grid of its own, past what that one shows.
				target.contentRegion ? "render-only" : "keep",
			);
}

/**
 * Whether the render may keep a bake that adds `addedBytes` to the cache, and
 * that destroys a kept one when `replacedBytes` is not zero. What the cache has
 * to evict for it takes a part of the budget too.
 */
function canKeep(
	draft: PlacementDraft,
	elementId: string,
	replacedBytes: number,
	addedBytes: number,
): boolean {
	const { caches, budgetBytes, postponedRebakeIds } = draft;
	if (!caches) return false;
	if (replacedBytes > 0) {
		if (postponedRebakeIds.has(elementId)) return false;
		if (draft.replacedBytes === 0) return true;
	}
	const evictedBytes = caches.filteredElement.countEvictedBytes(
		draft.addedBytes + addedBytes,
	);
	return (
		replacedBytes + evictedBytes === 0 ||
		draft.replacedBytes + replacedBytes + evictedBytes <= budgetBytes
	);
}

function deferPicture(
	{ deferredPictures }: PlacementDraft,
	elementId: string,
	bounds: BoundingBox,
	replacedBytes: number,
): void {
	deferredPictures.push({ elementId, bounds, replacedBytes });
}

/** The surface that a whole layer is drawn into, by the nodes in it. */
interface LayerSurface {
	readonly first: number;
	readonly last: number;
	readonly target: BakeTarget;
}

/** Ordered by the nodes, which do not overlap. */
function planLayerSurfaces(
	plan: ScenePlan,
	sceneTarget: BakeTarget,
	maxSide: number,
): readonly LayerSurface[] {
	if (plan.bakeQueue.length === 0) return [];
	const isolatedLayers = listLayersWithNodes(plan).filter(
		({ layer }) => layer.requiresLayerIsolation,
	);
	const surface =
		isolatedLayers.length > 0
			? planSurface(sceneTarget, getVisibleBounds(sceneTarget), maxSide)
			: null;
	if (!surface) return [];
	const target = createSurfaceTarget(surface);
	return isolatedLayers
		.flatMap(({ nodes }) => nodes)
		.map(({ nodeIndex }) => {
			const { subtreeEndByNode, baseNodeIndex } = selectNodeTable(
				plan,
				nodeIndex,
			);
			return {
				first: nodeIndex,
				last: subtreeEndByNode[nodeIndex - baseNodeIndex],
				target,
			};
		})
		.sort((a, b) => a.first - b.first);
}

function findLayerSurface(
	surfaces: readonly LayerSurface[],
	nodeIndex: number,
): BakeTarget | null {
	let low = 0;
	let high = surfaces.length - 1;
	while (low <= high) {
		const middle = (low + high) >>> 1;
		const { first, last, target } = surfaces[middle];
		if (nodeIndex < first) high = middle - 1;
		else if (nodeIndex > last) low = middle + 1;
		else return target;
	}
	return null;
}

function createSurfaceTarget({
	width,
	height,
	viewport,
}: SurfacePlan): BakeTarget {
	return { texture: { width, height }, viewport, scissor: null };
}

function openConsumer(
	target: BakeTarget,
	keptTarget: BakeTarget | null,
): PlacedConsumer {
	return {
		target,
		keptTarget,
		surfaceKeysByNode: new Map(),
		taskIndices: [],
	};
}

function getMaxSide({ planning }: PlacementDraft): number {
	return planning.resources.device.limits.maxTextureDimension2D;
}

function hasClipPath(
	{ transient: { elementsMap } }: ScenePlan,
	element: AnyArtObject,
): boolean {
	return (
		isGroup(element) &&
		element.clipPathId != null &&
		elementsMap.has(element.clipPathId)
	);
}

/** Indices of the tasks that each task reads, in their order. */
function groupByConsumer(queue: readonly BakeTask[]): PartsByConsumer {
	const parts = new Map<number | "main", number[]>();
	for (const [index, { lastConsumer }] of queue.entries()) {
		const known = parts.get(lastConsumer);
		if (known) known.push(index);
		else parts.set(lastConsumer, [index]);
	}
	return parts;
}

/** The used defs whose texture an earlier render did not leave. */
function planUsedDefs({
	document,
	docCaches,
	plan,
	resources,
	options,
}: ScenePlanning): DefBakePlan {
	const { viewport } = plan;
	const usedDefIds = getUsedDefIds(plan);
	const { getDefRevision } = options ?? {};
	const usedIds = [...usedDefIds.patternIds, ...usedDefIds.brushIds];
	return planDefBakes(
		document,
		plan.transient.elementsMap,
		usedDefIds,
		getDefRevision
			? new Map(usedIds.map((id) => [id, getDefRevision(id)]))
			: null,
		docCaches.appearancePresetsRevision,
		docCaches.defs,
		resources.elementPipelines.imageTextures,
		resources.filterCapabilities,
		viewport.zoom,
		resources.canvasFormat,
	);
}

/** The element whose content is drawn over a dimmed picture without it. */
function findEditedScopeId({ plan, options }: ScenePlanning): string | null {
	const { editingScopeStack, isolatedElementId } = options?.editing ?? {};
	const scopeId = editingScopeStack?.at(-1)?.id;
	return scopeId &&
		!isolatedElementId &&
		plan.transient.elementsMap.has(scopeId)
		? scopeId
		: null;
}

function containsElement(
	container: AnyArtObject,
	id: string,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	return (getContainerChildIds(container) ?? []).some((childId) => {
		const child = elementsMap.get(childId);
		return (
			childId === id ||
			(child !== undefined && containsElement(child, id, elementsMap))
		);
	});
}

/** The mixing strokes that show the backdrop of another view,
 *  or will read only a part of theirs. */
function collectOutdatedMixStrokes(
	planning: ScenePlanning,
	target: BakeTarget,
): DeferredPicture[] {
	const { plan, document, resources, canvasTargetCaches, options } = planning;
	const results = canvasTargetCaches?.mixStrokes;
	const strokes: DeferredPicture[] = [];
	let mixesAgain = false;
	for (
		let nodeIndex = plan.drawModeByNode.indexOf(DrawNodeMode.BackdropBreak);
		nodeIndex !== -1;
		nodeIndex = plan.drawModeByNode.indexOf(
			DrawNodeMode.BackdropBreak,
			nodeIndex + 1,
		)
	) {
		const read = planMixingStrokeRead(planning, nodeIndex);
		if (!read) continue;
		const { path, worldBounds, readBounds } = read;
		const contentKey = options?.isExport
			? null
			: computeBackdropContentKey(planning, path.id, readBounds);
		const keptView = results
			? resources.mixStrokes.findKeptView(
					results,
					{ texture: target.texture, viewport: target.viewport },
					path,
					worldBounds,
					contentKey,
					(document.rasterizationDpi ?? 72) / 72,
				)
			: null;
		// A stroke that is mixed again also changes the backdrop of the later ones.
		const isCut =
			options?.expectedMixStrokes?.has(path.id) &&
			(mixesAgain || keptView === null);
		if (isCut || keptView === "other") {
			strokes.push({
				elementId: path.id,
				bounds: readBounds,
				replacedBytes: 0,
			});
		}
		mixesAgain ||= keptView === null;
	}
	return strokes;
}

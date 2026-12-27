import { localAppearances } from "../../../document/appearancePresets";
import { planBoundsOf } from "../../../document/elementGeometry/filteredBounds";
import {
	type AnyArtObject,
	type BoundingBox,
	type Filter,
	getTransform,
	isGroup,
	type RepeatObject,
} from "../../../schema";
import {
	boundsContain,
	boundsIntersectionBox,
	brandWorldBBox,
	expandBounds,
} from "../../../utils/geometry/primitives/box";
import { screenToWorld } from "../../../utils/geometry/space/coordinates";
import type { RenderPass } from "../00_gpu/RenderPass";
import {
	type ColorRenderSurface,
	createFrameTextureRef,
	createRenderSurface,
	FULL_BLIT_UV_RECT,
	type RasterizedRenderSurface,
	type RenderSurface,
	releaseRenderSurface,
} from "../00_gpu/RenderSurface";
import {
	buildFilterSourceKey,
	type ElementPaintHashLookups,
} from "../01_caches/cacheKeys";
import { resolveObjectRevision } from "../01_caches/objectRevisions";
import { blitQuad } from "../02_primitives/blit";
import type { LeafArtObject } from "../03_elements/drawElement";
import { requestBrushTextures } from "../03_elements/drawPath";
import { findTextPaths } from "../03_elements/drawText";
import {
	applyFiltersToSurface,
	type BakeArea,
	type BakeCaching,
	buildFilterUnderlay,
	collectDrawnElementIds,
	computeBakePlacement,
	createBakeArea,
	type ElementBakePlan,
	type FilterBakePlan,
	type FilterBakeView,
	findReusableBake,
	type IsolatedAppearance,
	type IsolatedBakePlan,
	type KeptBake,
	planElementFilters,
	planFilterBake,
	planIsolatedBake,
	stageKeptBake,
} from "./bakeFilters";
import { copyThroughMasks } from "./drawBackdropFilter";
import {
	encodeDrawNodes,
	encodeElement,
	encodeGroupAppearances,
	encodeGroupContent,
	resolveNodeGroupAppearances,
} from "./encodeDrawNodes";
import {
	expandRepeatInstances,
	planRepeatSourceBake,
} from "./expandRepeatInstances";
import { bakeClipSilhouette } from "./nodeMasks";
import {
	type BakeTarget,
	beginOffscreenPass,
	closePass,
	type DrawTarget,
	getFilterTextureScope,
	type OngoingSceneRender,
	reopenPass,
	resolveTextAxisPath,
	type ScenePlanning,
	type SceneRenderState,
	suspendPass,
	TRANSPARENT_CLEAR,
	withoutTextAxis,
} from "./ongoingSceneRender";
import type { PlacedScenePlan, PlannedFilterBake } from "./planKeptPictures";
import {
	containsBackdropRead,
	getParentMatrix,
	getTransformSlot,
	getUsedDefIds,
	hasVisiblePicture,
	isLayerContent,
	type StaticDrawNode,
	selectNodeTable,
} from "./planScene";
import {
	compositeSurface,
	drawFinishedSurface,
	drawSurface,
	type FinishedSurface,
	getBackdropCoverage,
	getVisibleBounds,
	SURFACE_CONTENT,
	type SurfaceComposite,
} from "./surfaces";
import { takeNodePicture, withoutBakedPictures } from "./takeNodePicture";

/** A node about to be drawn, and what it is drawn from: the element with the
 *  geometry filters of its groups, or a part of its look. */
export interface FilteredNode {
	readonly node: StaticDrawNode;
	readonly element: AnyArtObject;
}

export type DrawContent = (target: DrawTarget, pass: RenderPass) => RenderPass;

const NO_IDS: ReadonlySet<string> = new Set();
/** Rounding of a region that must not make a planned bake look too small. */
const PLANNED_REGION_TOLERANCE_TEXELS = 1e-3;
const PLAIN_COMPOSITE: SurfaceComposite = {
	opacity: 1,
	blendMode: "normal",
	compositionMode: "normal",
	masks: [],
};

/** Decide how the filters of one appearance of a knocked out shape are baked, or
 *  return null when it draws without a filter bake. */
export function planAppearanceFilterBake(
	planning: ScenePlanning,
	{ node, element }: FilteredNode,
): ElementBakePlan | null {
	const plan = planElementFilters(
		element,
		computeUnfilteredBounds(planning, node, element),
		planning.resources.filterRenderer,
	);
	if (plan?.kind !== "bake") return null;
	return plan.runs.some(({ kind }) => kind !== "draw") ? plan : null;
}

/** World bounds of a node before raster filters spread it. */
export function computeUnfilteredBounds(
	planning: ScenePlanning,
	node: StaticDrawNode,
	element: AnyArtObject,
): BoundingBox {
	const { plan } = planning;
	return planBoundsOf(
		element,
		plan.transient.elementsMap,
		planning.resources.filterCapabilities,
		planning.options?.transientElementIds?.has(element.id)
			? undefined
			: planning.canvasTargetCaches?.transforms.localBounds,
		getParentMatrix(plan, node.nodeIndex),
	);
}

/**
 * Draw what the filters of a node make of it into `target`. The pass stays open
 * when the picture was made before.
 */
export function encodeFilterBake(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	plan: ElementBakePlan,
	composite: SurfaceComposite,
): RenderPass {
	const picture = resolveFilterPicture(
		render,
		state,
		target,
		filtered,
		plan,
		composite.opacity,
	);
	if (!picture) return pass;
	if (picture.kind === "kept") {
		return drawFinishedSurface(
			render,
			state,
			target,
			pass,
			picture.surface,
			composite,
		);
	}
	suspendPass(render, pass);
	return compositeSurface(render, state, target, picture.bake(), composite);
}

/** Picture that the filters of a node make of it. */
type FilterPicture =
	/** It is in the cache, from an earlier render or from this one. */
	| { readonly kind: "kept"; readonly surface: ColorRenderSurface }
	| { readonly kind: "bake"; readonly bake: () => FinishedSurface };

/** Decide where the picture of a filtered node comes from. Null when `target`
 *  shows nothing of it. Records nothing until `bake` is called. */
function resolveFilterPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	filtered: FilteredNode,
	plan: ElementBakePlan,
	opacity: number,
): FilterPicture | null {
	const { resources, canvasTargetCaches } = render;
	const { elementsMap } = render.plan.transient;
	const view = createBakeView(render, target);
	const { nodeIndex } = filtered.node;
	const isolation = plan.runs.find(
		(run) => run.kind === "isolated-appearances",
	);
	const planned = findPlannedBake(
		render.plan.filterBakes,
		nodeIndex,
		plan,
		view,
	);
	const plannedBake = planned?.kind === "bake" ? planned : null;
	const isolatedBake =
		isolation &&
		(plannedBake && "accumulatorArea" in plannedBake.bake
			? plannedBake.bake
			: planIsolatedBake(
					plan,
					isolation.appearances,
					view,
					resources.filterRenderer,
					elementsMap,
					render.docCaches,
					render.options?.transientElementIds?.has(filtered.element.id) ??
						false,
					null,
				));
	const chainBake = isolation
		? null
		: plannedBake && "area" in plannedBake.bake
			? plannedBake.bake
			: planFilterBake(
					plan,
					view,
					resources.filterRenderer,
					elementsMap,
					null,
					"render-only",
				);
	const keptByRender = plannedBake?.isKept ? plannedBake.kept : null;
	const reusable =
		planned?.kind === "kept"
			? planned.surface
			: // An underlay draws its content twice, and its bakes only once.
				canvasTargetCaches && keptByRender
				? findReusableBake(
						canvasTargetCaches,
						filtered.element.id,
						keptByRender,
					)
				: null;
	if (reusable) return { kind: "kept", surface: reusable };

	const bake = isolatedBake ?? chainBake;
	return (
		bake && {
			kind: "bake",
			bake: () =>
				withoutBakedPictures(state, () =>
					bakeFilterPicture(
						render,
						state,
						target,
						filtered,
						plan,
						bake,
						keptByRender,
						opacity,
					),
				),
		}
	);
}

/**
 * Draw what the filters of a node make of it into the texture that `bake`
 * describes, and keep it for later renders when `kept` is given. `target` shows
 * the picture later. It is null when nothing in the node reads what lies beneath.
 */
export function bakeFilterPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget | null,
	filtered: FilteredNode,
	plan: ElementBakePlan,
	bake: FilterBakePlan | IsolatedBakePlan,
	kept: KeptBake | null,
	opacity: number,
): FinishedSurface {
	const parent: BakeParent | null =
		target && containsBackdropRead(render.plan, filtered.node.nodeIndex)
			? { target, opacity }
			: null;
	if ("accumulatorArea" in bake) {
		const appearances =
			plan.runs.find((run) => run.kind === "isolated-appearances")
				?.appearances ?? [];
		return bakeKept(render, state, filtered, kept, () => {
			const accumulated = clipToGroupPath(
				render,
				state,
				filtered.element,
				drawIsolatedAppearances(
					render,
					state,
					filtered,
					plan,
					appearances,
					bake,
					parent,
				),
			);
			return applyChain(
				render,
				state,
				filtered,
				plan,
				accumulated,
				bake.appearanceArea.density,
			);
		});
	}
	const drawInput = () =>
		clipToGroupPath(
			render,
			state,
			filtered.element,
			drawIntoArea(
				render,
				state,
				bake.area,
				bake.contentRegion,
				// An underlay needs only the outline of the group.
				plan.isUnderlay ? null : parent,
				(bakeTarget, bakePass) =>
					encodeNodeContent(render, state, bakeTarget, bakePass, filtered),
			),
		);
	return plan.isUnderlay
		? bakeUnderlay(render, state, filtered, plan, kept, drawInput)
		: bakeKept(render, state, filtered, kept, () =>
				applyChain(
					render,
					state,
					filtered,
					plan,
					drawInput(),
					bake.area.density,
				),
			);
}

/** The sources of a repeat in one texture, for all of its copies. */
export interface RepeatSource {
	readonly surface: RasterizedRenderSurface;
	readonly sourceBounds: BoundingBox;
}

/** Bake the sources of a repeat once and draw every copy of them. */
export function encodeRepeat(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: StaticDrawNode,
	repeat: RepeatObject,
	opacity: number,
): RenderPass {
	const taken = takeNodePicture(
		render,
		state,
		target,
		pass,
		node,
		opacity,
		"repeat",
	);
	if (taken) {
		render.resources.brushRenderer.ribbons.flush();
		drawRepeatCopies(
			render,
			taken.pass,
			node,
			repeat,
			taken.picture.source,
			opacity,
		);
		return taken.pass;
	}
	const { document, plan, resources, canvasTargetCaches } = render;
	const sourceBake = planRepeatSourceBake(
		repeat,
		plan.transient.elementsMap,
		canvasTargetCaches?.transforms.localBounds,
	);
	const sourceNodes =
		selectNodeTable(plan, node.nodeIndex).repeatSourcesById.get(repeat.id) ??
		[];
	const area =
		sourceBake &&
		createBakeArea(
			sourceBake.sourceBounds,
			(document.rasterizationDpi ?? 72) / 72,
			resources.device.limits.maxTextureDimension2D,
			false,
		);
	if (!sourceBake || !area || !hasVisiblePicture(plan, sourceNodes)) {
		return pass;
	}
	suspendPass(render, pass);
	const source = withoutBakedPictures(state, () =>
		bakeRepeatSource(render, state, sourceNodes, {
			area,
			sourceBounds: sourceBake.sourceBounds,
		}),
	);
	const reopened = reopenPass(render, state, target);
	drawRepeatCopies(render, reopened, node, repeat, source, opacity);
	return reopened;
}

/** Draw what a repeat copies into one texture. */
export function bakeRepeatSource(
	render: OngoingSceneRender,
	state: SceneRenderState,
	sourceNodes: readonly StaticDrawNode[],
	{ area, sourceBounds }: { area: BakeArea; sourceBounds: BoundingBox },
): RepeatSource {
	return {
		surface: drawIntoArea(
			render,
			state,
			area,
			null,
			null,
			(bakeTarget, bakePass) =>
				encodeDrawNodes(render, state, bakeTarget, bakePass, sourceNodes, 1),
		).surface,
		sourceBounds,
	};
}

/** Draw the copies into `pass`, and release the source. */
function drawRepeatCopies(
	{ plan, resources }: OngoingSceneRender,
	pass: RenderPass,
	node: StaticDrawNode,
	repeat: RepeatObject,
	{ surface, sourceBounds }: RepeatSource,
	opacity: number,
): void {
	for (const { quad, uvRect } of expandRepeatInstances(
		repeat,
		sourceBounds,
		getParentMatrix(plan, node.nodeIndex),
		surface.placement.bounds,
		surface.placement.uvRect,
	)) {
		blitQuad(
			resources.blitPipelines,
			pass,
			resources.bufferArena,
			resources.bindGroupCache,
			surface.texture.texture,
			quad,
			opacity,
			uvRect,
		);
	}
	releaseRenderSurface(surface);
}

// Helpers

/** Where a bake will be composited, for effects that read through it. */
interface BakeParent {
	readonly target: DrawTarget;
	readonly opacity: number;
}

type BakedPicture = RasterizedRenderSurface &
	Pick<FinishedSurface, "backdropCoverage">;

/** A picture together with the target that it was drawn through. */
interface DrawnPicture {
	readonly surface: RasterizedRenderSurface;
	readonly target: DrawTarget;
}

/** What was decided about the bake of the node, or null when nothing was decided
 *  about the region that is drawn now. */
export function findPlannedBake(
	filterBakes: PlacedScenePlan["filterBakes"],
	nodeIndex: number,
	plan: ElementBakePlan,
	view: FilterBakeView,
): PlannedFilterBake | null {
	const planned = filterBakes.get(nodeIndex);
	return planned && servesView(planned.kept, plan, view) ? planned : null;
}

/** Whether a kept bake shows everything that is drawn in `view`. */
export function servesView(
	{ validBounds }: KeptBake,
	{ textureBounds }: ElementBakePlan,
	{ drawRegion, zoom }: FilterBakeView,
): boolean {
	const drawn = drawRegion
		? boundsIntersectionBox(textureBounds, drawRegion)
		: textureBounds;
	// Both boxes went through a viewport and back, which rounds them.
	const tolerance = PLANNED_REGION_TOLERANCE_TEXELS / zoom;
	return !drawn || boundsContain(expandBounds(validBounds, tolerance), drawn);
}

/** Run `bake`, and keep what it returns when `kept` is given and it is final. */
function bakeKept(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	kept: KeptBake | null,
	bake: () => BakedPicture,
): BakedPicture {
	const { surface, isFinal } = bakeTrackingPending(state, bake);
	if (kept && isFinal) keepBake(render, filtered, kept, surface);
	return surface;
}

function keepBake(
	{ resources, encoder, canvasTargetCaches }: OngoingSceneRender,
	{ element }: FilteredNode,
	kept: KeptBake,
	surface: RenderSurface,
): void {
	if (!canvasTargetCaches) return;
	stageKeptBake(
		resources.device,
		encoder,
		canvasTargetCaches,
		element.id,
		kept,
		surface,
	);
}

/** Build what the filter adds beneath a group from the group's silhouette. */
function bakeUnderlay(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	plan: ElementBakePlan,
	kept: KeptBake | null,
	drawSilhouette: () => DrawnPicture,
): RenderSurface {
	const { resources, encoder } = render;
	const chain = plan.runs.find((run) => run.kind === "filter-chain");
	const { surface, isFinal } = bakeTrackingPending(
		state,
		() => drawSilhouette().surface,
	);
	const underlay =
		chain &&
		buildFilterUnderlay(
			resources.device,
			encoder,
			resources.bufferArena,
			resources.texturePool,
			resources.filterRenderer,
			chain.filters[0],
			surface,
			isFinal ? (kept?.contentHash ?? "") : "",
		);
	if (!underlay) {
		return chain
			? applyFiltersToSurface(
					resources.filterRenderer,
					encoder,
					resources.bufferArena,
					resources.texturePool,
					surface,
					chain.filters,
					plan.patternBounds,
					getFilterTextureScope(render, plan.element.id),
					() =>
						computeSourceKey(render, state, filtered, chain.filters, surface),
				)
			: surface;
	}
	if (kept && isFinal) keepBake(render, filtered, kept, underlay);
	releaseRenderSurface(surface);
	return underlay;
}

/** Run `bake` and tell whether everything it drew was loaded. */
function bakeTrackingPending(
	state: SceneRenderState,
	bake: () => BakedPicture,
): { surface: BakedPicture; isFinal: boolean } {
	const hadPendingResources = state.hasPendingAsyncResources;
	state.hasPendingAsyncResources = false;
	const surface = bake();
	const isFinal = !state.hasPendingAsyncResources && !state.hasUnfinishedDefs;
	state.hasPendingAsyncResources ||= hadPendingResources;
	return { surface, isFinal };
}

function applyChain(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	{ element, runs, patternBounds }: ElementBakePlan,
	{ surface, target }: DrawnPicture,
	contentDensity: number,
): BakedPicture {
	const chain = runs.find((run) => run.kind === "filter-chain");
	return {
		...(chain
			? applyFiltersToSurface(
					render.resources.filterRenderer,
					render.encoder,
					render.resources.bufferArena,
					render.resources.texturePool,
					surface,
					chain.filters,
					patternBounds,
					getFilterTextureScope(render, element.id),
					() =>
						computeSourceKey(
							render,
							state,
							filtered,
							chain.filters,
							surface,
							contentDensity,
						),
				)
			: surface),
		backdropCoverage: getBackdropCoverage(target),
	};
}

/**
 * Identifies what was drawn into `surface` for the filters `chain`. Null while
 * something in it still loads or is previewed, or when it shows what lies
 * beneath the node.
 */
function computeSourceKey(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ node, element }: FilteredNode,
	chain: readonly Filter[],
	{ placement, effectiveZoom, texture: { texture } }: RasterizedRenderSurface,
	/** Density that the content was drawn at before it came into `surface`. */
	contentDensity = effectiveZoom,
): string | null {
	const { plan, transforms, options, document } = render;
	const caching = createBakeCaching(render, node.nodeIndex);
	if (
		!caching ||
		state.hasPendingAsyncResources ||
		state.hasUnfinishedDefs ||
		containsBackdropRead(plan, node.nodeIndex)
	) {
		return null;
	}
	const { elementsMap } = plan.transient;
	const drawnIds = collectDrawnElementIds([element.id], elementsMap);
	if (!drawnIds.isDisjointFrom(caching.overriddenIds)) return null;
	return buildFilterSourceKey(
		element,
		chain,
		drawnIds,
		elementsMap,
		caching.paintHashLookups,
		[
			placement.bounds,
			effectiveZoom,
			contentDensity,
			document.rasterizationDpi,
			texture.width,
			texture.height,
			transforms.getAncestorTransform(element.id),
			options?.excludeDrafts,
			options?.editing?.editingScopeStack,
			render.canvasTargetCaches?.bakeEpoch,
			listLoadedPictureRevisions(render, drawnIds),
		],
	);
}

/** Revisions of the text outlines and the 3D pictures that `ids` are drawn with
 *  now. A load that failed leaves an old one, or none, and is tried again. */
function listLoadedPictureRevisions(
	{ plan, docCaches, sceneTextures, resources }: OngoingSceneRender,
	ids: ReadonlySet<string>,
): number[] {
	const { textRenderer } = resources.elementPipelines;
	return [...ids].flatMap((id) => {
		const element = plan.transient.elementsMap.get(id);
		if (element?.type !== "text" && element?.type !== "scene3d") return [];
		const picture =
			element.type === "scene3d"
				? sceneTextures?.get(id)
				: textRenderer && findTextPaths(textRenderer, docCaches, element);
		return picture ? resolveObjectRevision(picture) : 0;
	});
}

function encodeNodeContent(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	{ node, element }: FilteredNode,
): RenderPass {
	if (isGroup(element)) {
		return node.kind === "container"
			? encodeGroupContent(render, state, target, pass, node, 1)
			: pass;
	}
	return encodeElementContent(render, state, target, pass, node, element, 1);
}

/** Draw a node, or what `content` draws, into a texture that holds `area`. */
export function drawElementContentIntoArea(
	render: OngoingSceneRender,
	state: SceneRenderState,
	area: BakeArea,
	content: FilteredNode | DrawContent,
): RasterizedRenderSurface {
	if (typeof content === "function") {
		return drawIntoArea(render, state, area, null, null, content).surface;
	}
	return clipToGroupPath(
		render,
		state,
		content.element,
		drawIntoArea(render, state, area, null, null, (target, pass) =>
			encodeNodeContent(render, state, target, pass, content),
		),
	).surface;
}

/** Draw a leaf element the plain way, copies of a repeat included. */
export function encodeElementContent(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: StaticDrawNode,
	element: LeafArtObject,
	opacity: number,
): RenderPass {
	if (element.type === "repeat") {
		return encodeRepeat(render, state, target, pass, node, element, opacity);
	}
	encodeElement(render, state, pass, node, element, opacity);
	return pass;
}

/** Draw into a texture of its own that holds `area`. */
function drawIntoArea(
	render: OngoingSceneRender,
	state: SceneRenderState,
	area: BakeArea,
	contentRegion: BoundingBox | null,
	parent: BakeParent | null,
	draw: DrawContent,
): DrawnPicture {
	const { target, effectiveZoom, surface } = openArea(
		render,
		area,
		contentRegion,
		parent,
	);
	closePass(
		render,
		state,
		draw(
			target,
			beginOffscreenPass(
				render,
				state,
				target.texture,
				target.viewport,
				TRANSPARENT_CLEAR,
			),
		),
		target,
	);
	return { target, surface: { ...surface, effectiveZoom } };
}

function openArea(
	render: OngoingSceneRender,
	area: BakeArea,
	contentRegion: BoundingBox | null,
	parent: BakeParent | null,
): DrawnPicture & { effectiveZoom: number } {
	const texture = acquireBakeTexture(render, area.width, area.height);
	const { viewport, uvRect, effectiveZoom } = computeBakePlacement(
		area,
		texture.width,
		texture.height,
	);
	return {
		target: {
			texture,
			viewport,
			parentBackdrop: null,
			scissor: null,
			contentRegion,
			effectBackdrop: parent?.target.effectBackdrop && {
				parent: parent.target,
				bounds: area.bounds,
				uvRect,
				opacity: parent.opacity,
				coverage: null,
			},
		},
		surface: {
			...createPoolSurface(render, texture, {
				kind: "world-aabb",
				bounds: area.bounds,
				uvRect,
			}),
			effectiveZoom,
		},
		effectiveZoom,
	};
}

function drawIsolatedAppearances(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	{ patternBounds }: ElementBakePlan,
	appearances: readonly IsolatedAppearance[],
	{ appearanceArea, accumulatorArea }: IsolatedBakePlan,
	parent: BakeParent | null,
): DrawnPicture {
	const { resources, encoder } = render;
	const accumulator = openArea(render, accumulatorArea, null, parent);
	const { target } = accumulator;
	const accumulatorParent = parent && { target, opacity: 1 };
	let hasPicture = false;
	if (parent) {
		// Effects in the children read the accumulator from the first one on.
		beginOffscreenPass(
			render,
			state,
			target.texture,
			target.viewport,
			TRANSPARENT_CLEAR,
		).encoder.end();
		hasPicture = true;
	}

	const composite = (
		surface: FinishedSurface,
		opacity: number,
		blendMode: SurfaceComposite["blendMode"],
	): void => {
		if (hasPicture) {
			closePass(
				render,
				state,
				compositeSurface(render, state, target, surface, {
					...PLAIN_COMPOSITE,
					opacity,
					blendMode,
				}),
				target,
			);
			return;
		}
		hasPicture = true;
		const pass = beginOffscreenPass(
			render,
			state,
			target.texture,
			target.viewport,
			TRANSPARENT_CLEAR,
		);
		drawSurface(render, pass, surface, { ...PLAIN_COMPOSITE, opacity });
		closePass(render, state, pass, target);
		releaseRenderSurface(surface);
	};

	// The children of a group come first unless an entry places them.
	if (
		isGroup(filtered.element) &&
		!appearances.some(
			({ element }) => findIsolatedPaint(element)?.processor === "content",
		)
	) {
		const { surface, target: childTarget } = drawIntoArea(
			render,
			state,
			appearanceArea,
			null,
			accumulatorParent,
			(areaTarget, areaPass) =>
				encodeGroupChildren(render, state, areaTarget, areaPass, filtered),
		);
		composite(
			{ ...surface, backdropCoverage: getBackdropCoverage(childTarget) },
			1,
			"normal",
		);
	}

	const axisPath = resolveTextAxisPath(render, filtered.element);
	if (axisPath) {
		const { surface } = drawIntoArea(
			render,
			state,
			appearanceArea,
			null,
			accumulatorParent,
			(areaTarget, areaPass) =>
				encodeElementContent(
					render,
					state,
					areaTarget,
					areaPass,
					filtered.node,
					axisPath,
					1,
				),
		);
		composite(surface, 1, "normal");
	}

	const appearanceRender = withoutTextAxis(render, filtered.element);
	for (const appearance of appearances) {
		const wetStroke = drawWetStroke(
			render,
			state,
			filtered,
			appearance,
			accumulatorArea.bounds,
			accumulator.effectiveZoom,
		);
		const drawn = wetStroke
			? null
			: drawIntoArea(
					render,
					state,
					appearanceArea,
					null,
					accumulatorParent,
					(areaTarget, areaPass) =>
						encodeIsolatedAppearance(
							appearanceRender,
							state,
							areaTarget,
							areaPass,
							filtered,
							appearance,
						),
				);
		const surface = wetStroke ?? drawn?.surface;
		if (!surface) continue;
		applyFiltersToSurface(
			resources.filterRenderer,
			encoder,
			resources.bufferArena,
			resources.texturePool,
			surface,
			appearance.postFilters,
			patternBounds,
			getFilterTextureScope(render, filtered.element.id),
			() =>
				computeSourceKey(
					appearanceRender,
					state,
					{ node: filtered.node, element: appearance.element },
					appearance.postFilters,
					surface,
				),
		);
		if (appearance.wetEdge) {
			resources.wetEdge.applyWetEdge(
				encoder,
				surface.texture.texture,
				appearance.wetEdge.config,
				1 / surface.effectiveZoom,
				appearance.wetEdge.brushSize,
			);
		}
		composite(
			{
				...surface,
				backdropCoverage: drawn && getBackdropCoverage(drawn.target),
			},
			appearance.opacity,
			appearance.blendMode,
		);
	}
	return accumulator;
}

function encodeIsolatedAppearance(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	{ element }: IsolatedAppearance,
): RenderPass {
	const { node } = filtered;
	if (!isGroup(element)) {
		return encodeElementContent(render, state, target, pass, node, element, 1);
	}
	const paint = findIsolatedPaint(element);
	if (node.kind !== "container") return pass;
	const { before, after } = resolveNodeGroupAppearances(render, state, node);
	const paths = [...before, ...after];
	if (paint?.processor === "content") {
		// A combined shape that borrows the paint of a child stands for the
		// children that it is made of.
		const ownUids = new Set(
			localAppearances(filtered.element.filters).map(({ uid }) => uid),
		);
		return encodeGroupAppearances(
			render,
			state,
			target,
			encodeGroupChildren(render, state, target, pass, filtered),
			node,
			paths.filter(({ appearance }) => !ownUids.has(appearance.uid)),
			1,
		);
	}
	for (const { appearance, path } of paths) {
		if (appearance.uid === paint?.uid) {
			encodeElement(render, state, pass, node, path, 1);
		}
	}
	return pass;
}

function encodeGroupChildren(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	{ node }: FilteredNode,
): RenderPass {
	return node.kind === "container"
		? encodeDrawNodes(render, state, target, pass, node.children, 1)
		: pass;
}

/** The appearance that an isolated element draws. It is the last filter. */
function findIsolatedPaint(element: AnyArtObject): Filter | undefined {
	return localAppearances(element.filters).at(-1);
}

/** Run the wet simulation of a stroke, or return null when it has none. */
function drawWetStroke(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ node, element }: FilteredNode,
	{ wetStroke }: IsolatedAppearance,
	bounds: BoundingBox,
	density: number,
): RasterizedRenderSurface | null {
	if (!wetStroke || element.type !== "path") return null;
	const { resources, transforms, plan, encoder, document } = render;
	if (
		requestBrushTextures(
			resources.brushTextures,
			wetStroke.settings,
			document.resources,
		).isPending
	) {
		state.hasPendingAsyncResources = true;
	}
	return resources.brushRenderer.wet.renderAppearance(
		encoder,
		{
			path: element,
			segments: element.segments,
			strokeColor: wetStroke.strokeColor,
			settings: wetStroke.settings,
			alphaMultiplier: 1,
			transformIndex: getTransformSlot(plan, node.nodeIndex),
		},
		transforms.getComposedTransform(element.id) ?? getTransform(element),
		brandWorldBBox(bounds),
		density,
		{
			transformsBindGroup: transforms.transformsBindGroup ?? undefined,
			maskBindGroup: resources.sharedLayouts.dummyMaskBindGroup,
		},
	);
}

/** Cut a drawn group along its clip path, before a filter of the group reads it.
 *  Those of its single fills and strokes ran before. */
function clipToGroupPath(
	render: OngoingSceneRender,
	state: SceneRenderState,
	element: AnyArtObject,
	picture: DrawnPicture,
): DrawnPicture {
	const clipPath =
		isGroup(element) && element.clipPathId != null
			? render.plan.transient.elementsMap.get(element.clipPathId)
			: undefined;
	if (!clipPath) return picture;

	const { target, surface } = picture;
	const { width, height } = target.texture;
	const silhouette = bakeClipSilhouette(render, state, target, clipPath);
	const clipped = acquireBakeTexture(render, width, height);
	const bounds = getVisibleBounds(target);
	const masks = [
		{
			textureView: silhouette.createView(),
			bounds,
			atlasRect: { x: 0, y: 0, width, height },
		},
	];
	const pass = beginOffscreenPass(
		render,
		state,
		clipped,
		target.viewport,
		TRANSPARENT_CLEAR,
	);
	drawSurface(
		render,
		pass,
		createRenderSurface(
			surface.texture,
			{ kind: "world-aabb", bounds, uvRect: FULL_BLIT_UV_RECT },
			SURFACE_CONTENT,
		),
		{
			...PLAIN_COMPOSITE,
			masks,
		},
	);
	pass.encoder.end();
	const { effectBackdrop } = target;
	if (effectBackdrop && effectBackdrop !== "self" && effectBackdrop.coverage) {
		const { coverage } = effectBackdrop;
		effectBackdrop.coverage = copyThroughMasks(
			render,
			state,
			coverage,
			{ bounds, uvRect: FULL_BLIT_UV_RECT },
			masks,
		);
		render.resources.texturePool.release(coverage);
	}
	render.resources.texturePool.release(silhouette);
	releaseRenderSurface(surface);
	return {
		target: { ...target, texture: clipped },
		surface: {
			...createPoolSurface(render, clipped, surface.placement),
			effectiveZoom: surface.effectiveZoom,
		},
	};
}

function acquireBakeTexture(
	{ resources }: OngoingSceneRender,
	width: number,
	height: number,
): GPUTexture {
	return resources.texturePool.acquire(
		width,
		height,
		resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Filter Bake",
	);
}

function createPoolSurface(
	{ resources }: OngoingSceneRender,
	texture: GPUTexture,
	placement: RasterizedRenderSurface["placement"],
) {
	return createRenderSurface(
		createFrameTextureRef(texture, (released) =>
			resources.texturePool.release(released),
		),
		placement,
		SURFACE_CONTENT,
	);
}

export function createBakeView(
	{ plan, document, resources, options }: ScenePlanning,
	target: BakeTarget,
): FilterBakeView {
	const isExport = options?.isExport ?? false;
	const targetZoom = target.viewport.zoom;
	return {
		rasterScale: (document.rasterizationDpi ?? 72) / 72,
		zoom: Math.max(plan.viewport.zoom, targetZoom),
		isExport,
		drawRegion: plan.cullBounds && getDrawnBounds(target),
		keptRegion: getVisibleBounds(target),
		targetWidth: target.texture.width,
		targetHeight: target.texture.height,
		targetDensityLimit:
			!isExport && targetZoom < plan.viewport.zoom
				? targetZoom
				: Number.POSITIVE_INFINITY,
		maxTextureDimension: resources.device.limits.maxTextureDimension2D,
		format: resources.canvasFormat,
	};
}

/** World box of the texels that draws into `target` can change. */
function getDrawnBounds(target: BakeTarget): BoundingBox {
	const { scissor, viewport, texture } = target;
	if (!scissor) return getVisibleBounds(target);
	const right = scissor.x + scissor.width;
	const bottom = scissor.y + scissor.height;
	const corners = [
		[scissor.x, scissor.y],
		[right, scissor.y],
		[right, bottom],
		[scissor.x, bottom],
	].map(([x, y]) =>
		screenToWorld(x, y, viewport, texture.width, texture.height),
	);
	const minX = Math.min(...corners.map(({ x }) => x));
	const maxX = Math.max(...corners.map(({ x }) => x));
	const minY = Math.min(...corners.map(({ y }) => y));
	const maxY = Math.max(...corners.map(({ y }) => y));
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** What a bake of the node needs to be kept, or null when it must not be. */
export function createBakeCaching(
	planning: ScenePlanning,
	nodeIndex: number,
): BakeCaching | null {
	const { canvasTargetCaches, plan, options } = planning;
	const usedDefIds = getUsedDefIds(plan);
	const getDefRevision = options?.getDefRevision;
	const usesDefs = usedDefIds.patternIds.size + usedDefIds.brushIds.size > 0;
	if (
		!canvasTargetCaches ||
		options?.hidesFilteredElements ||
		!isLayerContent(plan, nodeIndex) ||
		(usesDefs && !getDefRevision)
	) {
		return null;
	}
	return {
		maxEntryBytes: canvasTargetCaches.filteredElement.maxEntryBytes,
		paintHashLookups: createPaintHashLookups(planning),
		overriddenIds: (options?.previewedElementIds ?? NO_IDS).union(
			options?.transientElementIds ?? NO_IDS,
		),
	};
}

/** What the look of an element depends on besides its own data. */
export function createPaintHashLookups({
	plan,
	document,
	docCaches,
	resources,
	textAxisPainters,
}: ScenePlanning): ElementPaintHashLookups {
	const { elementsMap } = plan.transient;
	return {
		filterCapabilities: resources.filterCapabilities,
		scenes3d: document.scenes3d,
		textAxisPainters,
		patternRevisions: {
			get: (defId) => docCaches.defs.contentRevisions.get(defId),
		},
		imageStates: {
			get: (elementId) => {
				const image = elementsMap.get(elementId);
				const resource =
					image?.type === "image"
						? document.resources[image.resourceUid]
						: undefined;
				return (
					resource &&
					resources.elementPipelines.imageTextures.stateOf(resource, elementId)
				);
			},
		},
	};
}

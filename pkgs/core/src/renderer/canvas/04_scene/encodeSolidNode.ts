import {
	type AnyArtObject,
	type Filter,
	getContainerChildIds,
	isGroup,
	type TextElement,
} from "../../../schema";
import { unionBounds } from "../../../utils/geometry/primitives/box";
import type { SolidTextOutline } from "../../geometry/solidOutline";
import type { RenderPass } from "../00_gpu/RenderPass";
import {
	computeQuadBounds,
	type RenderSurface,
	releaseRenderSurface,
} from "../00_gpu/RenderSurface";
import type {
	BackdropEffectLayer,
	BackdropRequest,
} from "../02_primitives/BackdropSnapshot";
import type { BakedSolid, SolidPattern } from "../02_primitives/bakeSolidMesh";
import { loadTextPaths } from "../03_elements/drawText";
import {
	bakeFilteredSolid,
	createAreaTarget,
	createBakeArea,
	type FilterRun,
} from "./bakeFilters";
import {
	bakeSolid,
	bakeSolidUnderlays,
	closeGlassLayer,
	composeGlassIntoLayer,
	composeGlassOntoTarget,
	computeGlassBackdropRequest,
	createSolidLayers,
	needsGlassLayer,
	openGlassLayer,
	type SolidUnderlays,
} from "./bakeSolid3D";
import { drawCoveringSurface } from "./drawBackdropFilter";
import {
	openPicture,
	type PictureBeneath,
	releasePicture,
} from "./encodeBackdropNode";
import { encodeElementAtSlot } from "./encodeDrawNodes";
import {
	createPaintHashLookups,
	drawElementContentIntoArea,
	type FilteredNode,
} from "./encodeFilterBakes";
import { collectNodeMasks } from "./nodeMasks";
import {
	type BakeTarget,
	closePass,
	type DrawTarget,
	getFilterTextureScope,
	type OngoingSceneRender,
	reopenPass,
	type ScenePlanning,
	type SceneRenderState,
	suspendPass,
} from "./ongoingSceneRender";
import { getNodeMasks } from "./planScene";
import {
	collectSolidPatternDefIds,
	listSolidFilters,
	planSolids,
	type SolidAlbedoSource,
	type SolidPlan,
} from "./planSolid3D";
import {
	compositeSurface,
	drawSurface,
	finishSurface,
	openVisibleSurface,
	type SurfaceComposite,
} from "./surfaces";
import { withoutBakedPictures } from "./takeNodePicture";

/** Glass solids of one node and processor, and the backdrop they refract. */
export interface GlassRead {
	readonly plan: SolidPlan;
	/** Null when the plan has no solid. */
	readonly request: BackdropRequest | null;
}

/** Set when something that a plan needs waits for a font. */
type PendingFlag = Pick<SceneRenderState, "hasPendingAsyncResources">;

/** What is drawn with it is stored in world space. */
const IDENTITY_SLOT = 0;

/** Plan the glass solids of a node. Records no commands. */
export function planGlassReads(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ element }: FilteredNode,
	targetZoom: number,
): GlassRead[] {
	const { filterCapabilities } = render.resources;
	return listSolidFilters(filterCapabilities, element)
		.map((filter) => planNodeSolids(render, state, element, filter))
		.filter(({ isGlass }) => isGlass)
		.map((plan) => ({
			plan,
			request: computeGlassBackdropRequest(
				filterCapabilities,
				plan,
				targetZoom,
			),
		}));
}

/** The solids of a node, in the order in which they are drawn. */
export interface OpaqueSolids {
	readonly layers: readonly BackdropEffectLayer[];
	/** The last layer behind the filters after it, which the caller releases. */
	readonly filteredSurface: RenderSurface | null;
}

/** Plan the opaque solids of a node, which stand for its flat look. Null when it
 *  makes none. */
export function planOpaqueSolids(
	planning: ScenePlanning,
	state: PendingFlag,
	element: AnyArtObject,
	runs: readonly FilterRun[],
): readonly SolidPlan[] | null {
	const solidRun = runs.find((run) => run.kind === "solids");
	const plans =
		solidRun?.filters.map((filter) =>
			planNodeSolids(planning, state, element, filter),
		) ?? [];
	return plans.some(({ solids }) => solids.length > 0) ? plans : null;
}

/** What the flat look of a group is drawn into, for the first solid that needs
 *  it. Null when none does. */
export function planAlbedoTarget(
	{ resources }: ScenePlanning,
	plans: readonly SolidPlan[],
): BakeTarget | null {
	const plan = plans.find(
		({ element, solids }) =>
			isGroup(element) && solids.some(({ albedo }) => albedo),
	);
	const albedo = plan?.solids.find((solid) => solid.albedo)?.albedo;
	const area =
		albedo &&
		createBakeArea(
			albedo.worldBounds,
			plan.rasterScale,
			resources.device.limits.maxTextureDimension2D,
			false,
		);
	return area ? createAreaTarget(area, null) : null;
}

/** Bake planned solids, the last one through the filters after it. No pass may
 *  be open. */
export function bakeOpaqueSolids(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	runs: readonly FilterRun[],
	plans: readonly SolidPlan[],
): OpaqueSolids {
	const { resources, encoder } = render;
	const layers = plans.flatMap((plan) =>
		createSolidLayers(plan, encodeSolidBakes(render, state, filtered, plan)),
	);
	const chain = runs.find((run) => run.kind === "filter-chain")?.filters ?? [];
	const last = layers.at(-1);
	const filteredSurface =
		last && chain.length > 0
			? bakeFilteredSolid(
					resources.filterRenderer,
					encoder,
					resources.bufferArena,
					resources.texturePool,
					last.surface,
					chain,
					getRasterScale(render),
					getFilterTextureScope(render, filtered.element.id),
				)
			: null;
	if (last && filteredSurface) {
		layers[layers.length - 1] = { ...last, surface: filteredSurface };
	}
	return { layers, filteredSurface };
}

/** Draw baked solids into `target`, whose pass is `pass`. It stays open when
 *  the node has no mask. */
export function encodeOpaqueSolids(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	{ layers, filteredSurface }: OpaqueSolids,
	nodeIndex: number,
	opacity: number,
): RenderPass {
	let activePass = pass;
	if (getNodeMasks(render.plan, nodeIndex).length > 0) {
		suspendPass(render, pass);
		activePass = drawSolidLayers(
			render,
			state,
			target,
			layers,
			nodeIndex,
			opacity,
		);
	} else {
		render.resources.brushRenderer.ribbons.flush();
		drawLayers(render, pass, layers, opacity);
	}
	if (filteredSurface) releaseRenderSurface(filteredSurface);
	return activePass;
}

/**
 * Draw the glass solids of a node over the picture beneath it. Without one, as
 * in a mask, the lit surfaces are drawn without refraction.
 */
export function encodeGlassSolids(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	reads: readonly GlassRead[],
	beneath: PictureBeneath | null,
	opacity: number,
): RenderPass {
	const { resources, encoder, docCaches } = render;
	const { nodeIndex } = filtered.node;
	closePass(render, state, pass, target);
	for (const { plan, request } of reads) {
		const solids = withoutBakedPictures(state, () =>
			encodeSolidBakes(render, state, filtered, plan),
		);
		if (!beneath) {
			drawSolidLayers(
				render,
				state,
				target,
				createSolidLayers(plan, solids),
				nodeIndex,
				opacity,
			).encoder.end();
			continue;
		}
		const underlays = bakeSolidUnderlays(
			resources,
			encoder,
			docCaches.appearance,
			plan,
			solids,
		);
		if (!request) continue;
		if (
			beneath.layers.length === 0 &&
			getNodeMasks(render.plan, nodeIndex).length === 0 &&
			!needsGlassLayer(plan, underlays) &&
			opacity * plan.filter.opacity === 1
		) {
			composeOntoTarget(render, target, solids, request);
			continue;
		}
		composeThroughLayer(
			render,
			state,
			target,
			plan,
			solids,
			underlays,
			request,
			beneath,
			nodeIndex,
			opacity,
			filtered.element.id,
		);
	}
	return reopenPass(render, state, target);
}

// Helpers

function planNodeSolids(
	planning: ScenePlanning,
	state: PendingFlag,
	element: AnyArtObject,
	filter: Filter,
): SolidPlan {
	const { docCaches, plan, resources, transforms } = planning;
	const { elementsMap } = plan.transient;
	const textOutlines = collectTextOutlines(planning, element);
	const solidPlan = planSolids(
		resources.device,
		docCaches.appearance,
		element,
		filter,
		{
			elementsMap,
			parentGroupMap: transforms.parentMap,
			compoundPaths: docCaches.compoundPaths,
			filterCapabilities: resources.filterCapabilities,
			textOutlines,
			patterns: collectPatterns(planning, element),
			paintHashLookups: {
				...createPaintHashLookups(planning),
				loadedTextIds: new Set(textOutlines.keys()),
			},
			rasterScale: getRasterScale(planning),
		},
	);
	const { textRenderer } = resources.elementPipelines;
	for (const textId of solidPlan.pendingTextIds) {
		const text = elementsMap.get(textId);
		if (!textRenderer || text?.type !== "text") continue;
		if (loadTextPaths(textRenderer, docCaches, text)) {
			state.hasPendingAsyncResources = true;
		}
	}
	return solidPlan;
}

/** Glyph outlines of the texts that the solid of `element` can be built from. */
function collectTextOutlines(
	{ docCaches, plan, resources }: ScenePlanning,
	element: AnyArtObject,
): Map<string, SolidTextOutline> {
	const outlines = new Map<string, SolidTextOutline>();
	const { textRenderer } = resources.elementPipelines;
	if (!textRenderer) return outlines;
	const addText = (text: TextElement): void => {
		const outline = docCaches.textPaths.get(
			textRenderer.computeTextCacheKey(text),
		);
		if (outline) outlines.set(text.id, outline);
	};
	const visit = (item: AnyArtObject): void => {
		if (item.type === "text") addText(item);
		for (const childId of getContainerChildIds(item) ?? []) {
			const child = plan.transient.elementsMap.get(childId);
			if (child) visit(child);
		}
	};
	visit(element);
	return outlines;
}

function collectPatterns(
	{ docCaches, plan, resources }: ScenePlanning,
	element: AnyArtObject,
): Map<string, SolidPattern> {
	const patterns = new Map<string, SolidPattern>();
	for (const defId of collectSolidPatternDefIds(
		element,
		plan.transient.elementsMap,
	)) {
		const pattern = docCaches.defs.getPattern(defId);
		if (pattern) patterns.set(defId, pattern);
	}
	return patterns;
}

/** Draw the flat look of each solid, and render the solids with it. */
function encodeSolidBakes(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filtered: FilteredNode,
	plan: SolidPlan,
): readonly BakedSolid[] {
	const { resources, encoder, docCaches } = render;
	return plan.solids.map((solid) => {
		const albedo =
			solid.albedo &&
			drawAlbedo(render, state, filtered, solid.albedo, plan.rasterScale);
		const baked = bakeSolid(
			resources,
			encoder,
			docCaches.appearance,
			plan,
			solid,
			albedo,
		);
		if (albedo) releaseRenderSurface(albedo);
		return baked;
	});
}

function drawAlbedo(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ node }: FilteredNode,
	{ element, elementOverrides, worldBounds }: SolidAlbedoSource,
	rasterScale: number,
): RenderSurface | null {
	const area = createBakeArea(
		worldBounds,
		rasterScale,
		render.resources.device.limits.maxTextureDimension2D,
		false,
	);
	if (!area) return null;
	if (isGroup(element)) {
		return drawElementContentIntoArea(render, state, area, {
			node,
			element,
		});
	}
	const { elementsMap } = render.plan.transient;
	return drawElementContentIntoArea(render, state, area, (target, pass) => {
		encodeElementAtSlot(
			render,
			state,
			pass,
			element,
			IDENTITY_SLOT,
			1,
			undefined,
			elementOverrides.size > 0
				? new Map([...elementsMap, ...elementOverrides])
				: elementsMap,
		);
		return pass;
	});
}

/** Draw the layers in order into `target`, whose pass is closed. */
function drawSolidLayers(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	layers: readonly BackdropEffectLayer[],
	nodeIndex: number,
	opacity: number,
): RenderPass {
	const masks = collectNodeMasks(render, state, nodeIndex);
	const composite: SurfaceComposite = {
		opacity,
		blendMode: "normal",
		compositionMode: "normal",
		masks,
	};
	if (masks.length === 0) {
		const pass = reopenPass(render, state, target);
		drawLayers(render, pass, layers, opacity);
		return pass;
	}
	// A solid can be a rotated quad, which no mask chain covers. An upright
	// surface around all of them takes the masks instead.
	const opened = openVisibleSurface(
		render,
		state,
		target,
		unionBounds(
			layers.map(({ surface: { placement } }) => ({
				bounds:
					placement.kind === "world-quad"
						? computeQuadBounds(placement.quad)
						: placement.bounds,
			})),
		),
		false,
		opacity,
	);
	if (!opened) return reopenPass(render, state, target);
	drawLayers(render, opened.pass, layers, 1);
	closePass(render, state, opened.pass, opened.target);
	return compositeSurface(
		render,
		state,
		target,
		finishSurface(render, opened),
		composite,
	);
}

function drawLayers(
	render: OngoingSceneRender,
	pass: RenderPass,
	layers: readonly BackdropEffectLayer[],
	opacity: number,
): void {
	for (const layer of layers) {
		drawSurface(render, pass, layer.surface, {
			opacity: opacity * layer.opacity,
			blendMode: "normal",
			compositionMode: "normal",
			masks: [],
		});
	}
}

/** Draw glass straight onto `target`. A later solid refracts the ones before. */
function composeOntoTarget(
	{ resources, encoder }: OngoingSceneRender,
	target: DrawTarget,
	solids: readonly BakedSolid[],
	request: BackdropRequest,
): void {
	const { backdropSnapshot } = resources;
	for (const solid of solids) {
		const sample = backdropSnapshot.acquireSample(encoder, target, request);
		if (!sample) continue;
		backdropSnapshot.noteDraw(
			composeGlassOntoTarget(resources, encoder, target, solid, sample),
		);
	}
}

/** Draw glass into a layer of its own, filter and mask it, and composite it. */
function composeThroughLayer(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	plan: SolidPlan,
	solids: readonly BakedSolid[],
	underlays: SolidUnderlays,
	request: BackdropRequest,
	beneath: PictureBeneath,
	nodeIndex: number,
	opacity: number,
	elementId: string,
): void {
	const { resources, encoder } = render;
	const { backdropSnapshot, filterRenderer } = resources;
	const picture = openPicture(render, state, beneath);
	const layer = openGlassLayer(resources, encoder, picture, solids.length);
	for (const solid of solids) {
		const sample = backdropSnapshot.acquireSample(
			encoder,
			layer.backdropTarget,
			request,
		);
		if (!sample) continue;
		const drawnBounds = composeGlassIntoLayer(
			resources,
			encoder,
			layer,
			solid,
			sample,
		);
		if (layer.virtualBackdrop) backdropSnapshot.noteDraw(drawnBounds);
	}
	// The pool can hand the copy to the next layer, which holds another picture.
	if (layer.virtualBackdrop) backdropSnapshot.invalidate();
	const glass = closeGlassLayer(
		resources,
		encoder,
		layer,
		underlays,
		plan.filter.opacity,
	);
	releasePicture(render, beneath, picture);
	if (!glass?.coverage) return;

	const { surface, coverage } = glass;
	filterRenderer.applyFilters(
		encoder,
		render.resources.bufferArena,
		render.resources.texturePool,
		surface.texture.texture,
		[...underlays.fallbackFilters, ...plan.chainedFilters],
		{
			keptFor: getFilterTextureScope(render, elementId),
			dpiScale: picture.viewport.zoom,
		},
	);
	drawCoveringSurface(
		render,
		state,
		target,
		surface.texture.texture,
		coverage,
		surface.placement,
		collectNodeMasks(render, state, nodeIndex),
		opacity * glass.opacity,
	).encoder.end();
	releaseRenderSurface(surface);
	if (target.effectBackdrop === "self") {
		backdropSnapshot.noteDraw(request.bounds);
	}
}

function getRasterScale({ document }: ScenePlanning): number {
	return (document.rasterizationDpi ?? 72) / 72;
}

import { localAppearances } from "../../../document/appearancePresets";
import { geometryFilters } from "../../../document/elementGeometry/preFilters";
import {
	type BoundingBox,
	isFilterEnabled,
	isGroup,
	type Path,
	type StrokeAppearance,
} from "../../../schema";
import type { RenderPass } from "../00_gpu/RenderPass";
import type {
	BackdropEffectLayer,
	BackdropTarget,
} from "../02_primitives/BackdropSnapshot";
import {
	type BlurStrokeRequest,
	createBlurStrokeRequest,
	resolveBackdropBlurStroke,
} from "../02_primitives/brush/BlurStrokeRenderer";
import {
	computeMixStrokeBounds,
	resolveMixingStroke,
} from "../02_primitives/brush/MixStrokeRenderer";
import {
	createSilhouetteFill,
	drawClipSilhouette,
} from "../03_elements/drawClipSilhouette";
import { requestBrushTextures } from "../03_elements/drawPath";
import { interactiveBakeDensity } from "./bakeFilters";
import {
	type BackdropFilterPlan,
	type BackdropPictureLayer,
	captureBackdrop,
	composeBackdropPicture,
	computeBackdropContentKey,
	drawBackdropFilter,
	drawCoveringSurface,
	planBackdropFilter,
} from "./drawBackdropFilter";
import {
	computeUnfilteredBounds,
	type FilteredNode,
} from "./encodeFilterBakes";
import {
	encodeGlassSolids,
	type GlassRead,
	planGlassReads,
} from "./encodeSolidNode";
import { collectNodeMasks } from "./nodeMasks";
import {
	beginOffscreenPass,
	clearPending,
	closePass,
	type DrawTarget,
	type OngoingSceneRender,
	reopenPass,
	type ScenePlanning,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import { DrawNodeMode, getNode, isLayerContent } from "./planScene";
import { drawSurface } from "./surfaces";

/** How a node reads the picture beneath it. */
export type BackdropRead =
	| { readonly kind: "filter"; readonly plan: BackdropFilterPlan }
	| {
			readonly kind: "mixing-stroke";
			readonly path: Path;
			/** Bounds of the stroke, through the containers above it. */
			readonly worldBounds: BoundingBox;
			readonly readBounds: BoundingBox;
	  }
	| { readonly kind: "blur-stroke"; readonly request: BlurStrokeRequest }
	| { readonly kind: "glass"; readonly glass: readonly GlassRead[] };

/** Plain coverage, because the shape cuts a picture instead of a clip mask. */
const SHAPE_FILL = createSilhouetteFill(1);

/**
 * Plan every visible node that reads the backdrop. The first capture covers what
 * the blur strokes, the glass and the filters that share captures need. A mixing
 * stroke captures what it needs itself.
 */
export function prepareBackdropReads(
	render: OngoingSceneRender,
	state: SceneRenderState,
): void {
	const { plan, resources } = render;
	const { backdropReads } = state;
	const { drawModeByNode } = plan;
	let nodeIndex = drawModeByNode.indexOf(DrawNodeMode.BackdropBreak);
	while (nodeIndex !== -1) {
		const read = isLayerContent(plan, nodeIndex)
			? planBackdropRead(render, state, nodeIndex)
			: null;
		if (read) {
			backdropReads.set(nodeIndex, read);
			if (read.kind === "blur-stroke") {
				resources.backdropSnapshot.planRequests([read.request]);
			} else if (read.kind === "filter" && read.plan.sharesCapture) {
				resources.backdropSnapshot.planRequests([read.plan.request]);
			} else if (read.kind === "glass") {
				resources.backdropSnapshot.planRequests(
					read.glass.flatMap(({ request }) => request ?? []),
				);
			}
		}
		nodeIndex = drawModeByNode.indexOf(
			DrawNodeMode.BackdropBreak,
			nodeIndex + 1,
		);
	}
}

/**
 * Draw a node from the picture beneath it, and return the reopened pass. Null
 * when the node reads none after all, or when that picture is unknown and the
 * node is not glass. The pass is untouched then, and the caller draws the node
 * without the effect.
 */
export function encodeBackdropNode(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	opacity: number,
): RenderPass | null {
	const { node, element } = filtered;
	const { structure } = render.plan;
	// Only the reads of layer content are planned before the scene is drawn.
	const read =
		state.backdropReads.get(node.nodeIndex) ??
		planBackdropRead(render, state, node.nodeIndex);
	if (!read) return null;
	const beneath = collectPictureBeneath(target);
	if (read.kind === "glass") {
		return encodeGlassSolids(
			render,
			state,
			target,
			pass,
			filtered,
			read.glass,
			beneath,
			opacity,
		);
	}
	if (!beneath) return null;

	switch (read.kind) {
		case "filter":
			return encodeBackdropFilter(
				render,
				state,
				target,
				pass,
				filtered,
				read.plan,
				beneath,
				opacity,
			);
		case "mixing-stroke":
			return element.type === "path"
				? encodeMixingStroke(
						render,
						state,
						target,
						pass,
						element,
						node.nodeIndex,
						read,
						beneath,
						opacity,
					)
				: null;
		case "blur-stroke":
			return element.type === "path"
				? encodeBlurStroke(
						render,
						state,
						target,
						pass,
						element,
						node.nodeIndex,
						read.request,
						beneath,
						opacity,
					)
				: null;
	}
}

// Helpers

/** The scene target, and the unfinished surfaces over it, outermost first. */
export interface PictureBeneath {
	readonly base: DrawTarget;
	readonly layers: readonly BackdropPictureLayer[];
}

/** What a mixing stroke reads of its backdrop. Null for any other node. */
export function planMixingStrokeRead(
	planning: ScenePlanning,
	nodeIndex: number,
): Extract<BackdropRead, { kind: "mixing-stroke" }> | null {
	const { plan } = planning;
	const node = getNode(plan, nodeIndex);
	const path = plan.nodeDrawPlans.get(nodeIndex)?.element;
	if (path?.type !== "path") return null;
	const stroke = resolveMixingStroke(path);
	if (!stroke) return null;
	const worldBounds = computeUnfilteredBounds(planning, node, path);
	return {
		kind: "mixing-stroke",
		path,
		worldBounds,
		readBounds: computeMixStrokeBounds(stroke, worldBounds),
	};
}

function planBackdropRead(
	render: OngoingSceneRender,
	state: SceneRenderState,
	nodeIndex: number,
): BackdropRead | null {
	const { plan, document, resources, options } = render;
	const node = getNode(plan, nodeIndex);
	const element = plan.nodeDrawPlans.get(nodeIndex)?.element;
	if (!element) return null;
	const bounds = computeUnfilteredBounds(render, node, element);
	const rasterScale = (document.rasterizationDpi ?? 72) / 72;

	const filterPlan = planBackdropFilter(
		resources.filterRenderer,
		element,
		bounds,
		rasterScale,
		options?.isExport
			? null
			: interactiveBakeDensity(rasterScale, plan.viewport.zoom),
		plan.viewport.zoom,
	);
	if (filterPlan) return { kind: "filter", plan: filterPlan };
	const glass = planGlassReads(
		render,
		state,
		{ node, element },
		plan.viewport.zoom,
	);
	if (glass.length > 0) return { kind: "glass", glass };
	const mixingStroke = planMixingStrokeRead(render, nodeIndex);
	if (mixingStroke) return mixingStroke;
	const blurStroke = resolveBackdropBlurStroke(element);
	return (
		blurStroke && {
			kind: "blur-stroke",
			request: createBlurStrokeRequest(blurStroke, bounds, rasterScale),
		}
	);
}

function encodeBackdropFilter(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	plan: BackdropFilterPlan,
	beneath: PictureBeneath,
	opacity: number,
): RenderPass {
	const { backdropSnapshot, filterRenderer } = render.resources;
	closePass(render, state, pass, target);
	const source = openPicture(render, state, beneath);
	// A capture of a picture that is thrown away again has no other reader.
	const ownPlan =
		beneath.layers.length > 0 ? { ...plan, sharesCapture: false } : plan;
	const capture = captureBackdrop(
		render,
		backdropSnapshot,
		source,
		target,
		ownPlan,
	);
	if (capture) {
		for (const shape of [capture.captureShape, capture.targetShape]) {
			if (shape) encodeShape(render, state, shape, filtered);
		}
		drawBackdropFilter(
			render,
			state,
			filterRenderer,
			backdropSnapshot,
			source,
			target,
			ownPlan,
			capture,
			collectNodeMasks(render, state, filtered.node.nodeIndex),
			opacity,
		);
	}
	releasePicture(render, beneath, source);
	return reopenPass(render, state, target);
}

function encodeMixingStroke(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	path: Path,
	nodeIndex: number,
	{ worldBounds, readBounds }: Extract<BackdropRead, { kind: "mixing-stroke" }>,
	beneath: PictureBeneath,
	opacity: number,
): RenderPass {
	const { encoder, resources, document, transforms, options } = render;
	const { mixStrokes, brushRenderer } = resources;
	const results = render.canvasTargetCaches?.mixStrokes ?? null;
	const contentKey = options?.isExport
		? null
		: computeBackdropContentKey(render, path.id, readBounds);
	const rasterScale = (document.rasterizationDpi ?? 72) / 72;
	const kept =
		results &&
		mixStrokes.findKeptLayer(
			results,
			beneath.base,
			path,
			worldBounds,
			contentKey,
			rasterScale,
		);
	if (kept) {
		brushRenderer.ribbons.flush();
		drawEffectLayer(render, state, pass, nodeIndex, kept, opacity);
		return pass;
	}

	// The picture is gone since the frame was planned. What the stroke reads now
	// is incomplete, so it is not kept.
	const isBackdropCut = options?.expectedMixStrokes?.has(path.id);
	const isBrushPending = requestStrokeTextures(render, state, path);

	closePass(render, state, pass, target);
	const source = openPicture(render, state, beneath);
	const layer = mixStrokes.render(
		encoder,
		results,
		source,
		path,
		worldBounds,
		isBackdropCut || isBrushPending ? null : contentKey,
		rasterScale,
		transforms,
		resources.sharedLayouts.dummyMaskBindGroup,
		!options?.isExport && (options?.transientElementIds?.has(path.id) ?? false),
	);
	releasePicture(render, beneath, source);
	const reopened = reopenPass(render, state, target);
	if (layer)
		drawEffectLayer(render, state, reopened, nodeIndex, layer, opacity);
	return reopened;
}

function encodeBlurStroke(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	path: Path,
	nodeIndex: number,
	request: BlurStrokeRequest,
	beneath: PictureBeneath,
	opacity: number,
): RenderPass {
	const { encoder, resources, transforms, options } = render;
	requestStrokeTextures(render, state, path);
	closePass(render, state, pass, target);
	const source = openPicture(render, state, beneath);
	const layer = resources.blurStrokes.render(
		encoder,
		source,
		path,
		request,
		transforms,
		render.docCaches,
		resources.sharedLayouts.dummyMaskBindGroup,
		options?.transientElementIds?.has(path.id) ?? false,
	);
	releasePicture(render, beneath, source);
	if (!layer?.coverage) return reopenPass(render, state, target);
	return drawCoveringSurface(
		render,
		state,
		target,
		layer.surface.texture.texture,
		layer.coverage,
		layer.surface.placement,
		collectNodeMasks(render, state, nodeIndex),
		opacity * layer.opacity,
	);
}

/** Returns whether some of the textures are on their way. */
function requestStrokeTextures(
	{ resources, document }: OngoingSceneRender,
	state: SceneRenderState,
	path: Path,
): boolean {
	const isPending = localAppearances(path.filters).some((filter) => {
		if (filter.processor !== "stroke" || !isFilterEnabled(filter)) return false;
		const { brushSettings } = (filter as StrokeAppearance).paramData.params;
		return (
			brushSettings != null &&
			requestBrushTextures(
				resources.brushTextures,
				brushSettings,
				document.resources,
			).isPending
		);
	});
	state.hasPendingAsyncResources ||= isPending;
	return isPending;
}

/** Draw the picture of a stroke that lies over what is beneath it. */
function drawEffectLayer(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	nodeIndex: number,
	layer: BackdropEffectLayer,
	opacity: number,
): void {
	drawSurface(render, pass, layer.surface, {
		opacity: opacity * layer.opacity,
		blendMode: "normal",
		compositionMode: "normal",
		masks: collectNodeMasks(render, state, nodeIndex),
	});
}

/** Draw the outline of a node, filled in opaque white, into `shape`. */
function encodeShape(
	render: OngoingSceneRender,
	state: SceneRenderState,
	shape: BackdropTarget,
	{ element }: FilteredNode,
): void {
	const { resources } = render;
	const pass = beginOffscreenPass(
		render,
		state,
		shape.texture,
		shape.viewport,
		TRANSPARENT_CLEAR,
	);
	const isPending = drawClipSilhouette(
		resources.device,
		resources.paintResources,
		resources.filterCapabilities,
		resources.elementPipelines.textRenderer ?? null,
		resources.bufferArena,
		resources.stripRenderer,
		render.docCaches,
		render.canvasTargetCaches,
		render.transforms,
		render.plan.transient.elementsMap,
		pass,
		element,
		// A group hands its own geometry filters down to its children.
		isGroup(element)
			? undefined
			: geometryFilters(element, resources.filterCapabilities),
		SHAPE_FILL,
	);
	if (isPending) state.hasPendingAsyncResources = true;
	pass.encoder.end();
}

function collectPictureBeneath(target: DrawTarget): PictureBeneath | null {
	const layers: BackdropPictureLayer[] = [];
	let base = target;
	while (base.effectBackdrop !== "self") {
		const { effectBackdrop, texture } = base;
		if (!effectBackdrop) return null;
		const { bounds, uvRect, opacity, coverage, parent } = effectBackdrop;
		layers.unshift({ texture, bounds, uvRect, opacity, coverage });
		base = parent;
	}
	return { base, layers };
}

/** The picture as one texture. Pass it to `releasePicture` after the read. */
export function openPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ base, layers }: PictureBeneath,
): BackdropTarget {
	for (const { texture } of [base, ...layers])
		clearPending(render, state, texture);
	return layers.length > 0
		? composeBackdropPicture(render, state, base, layers)
		: base;
}

export function releasePicture(
	{ resources }: OngoingSceneRender,
	{ layers }: PictureBeneath,
	picture: BackdropTarget,
): void {
	if (layers.length === 0) return;
	resources.backdropSnapshot.invalidate();
	resources.texturePool.release(picture.texture);
}

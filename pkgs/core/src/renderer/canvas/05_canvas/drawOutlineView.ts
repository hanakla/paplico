import type { DrawableSegments } from "../../../document/elementGeometry/appearancePasses";
import { collectShownLayers, findLayer } from "../../../document/layerTree";
import {
	type AnyArtObject,
	type CubicBezierSegment,
	type Document,
	type FillColor,
	type Path,
	type TextElement,
	TRANSIENT_LAYER_KIND,
} from "../../../schema";
import type { FrameRequest } from "../../types";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { drawPathFill } from "../03_elements/drawPath";
import {
	isTextLoading,
	resolveOutlineGlyphPaths,
} from "../03_elements/drawText";
import type {
	OngoingSceneRender,
	SceneRenderState,
} from "../04_scene/ongoingSceneRender";
import {
	type OutlineRenderOptions,
	OutlineViewRenderer,
} from "./OutlineViewRenderer";

/** The outline view of one canvas. */
export interface OutlineDrawer {
	readonly renderer: OutlineViewRenderer;
	/** What is being drawn. `renderer` reads it while it draws. */
	active: {
		readonly render: OngoingSceneRender;
		readonly state: SceneRenderState;
		readonly pass: RenderPass;
	} | null;
}

export function createOutlineDrawer(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
	canvasFormat: GPUTextureFormat,
): OutlineDrawer {
	const drawer: OutlineDrawer = {
		renderer: new OutlineViewRenderer({
			device,
			viewportBindGroupLayout: sharedLayouts.viewport,
			canvasFormat,
			getOutlineGlyphPaths: (text) =>
				drawer.active
					? getGlyphPaths(drawer.active.render, drawer.active.state, text)
					: null,
			renderGlyphFill: (
				encoder,
				segments,
				fill,
				alpha,
				cacheKey,
				transformIndex,
			) => {
				if (!drawer.active) return;
				drawGlyphFill(
					drawer.active.render,
					{ ...drawer.active.pass, encoder },
					segments,
					fill,
					alpha,
					cacheKey,
					transformIndex,
				);
			},
			getTransformIndex: (elementId) =>
				drawer.active?.render.transforms.getSlot(elementId) ?? 0,
		}),
		active: null,
	};
	return drawer;
}

/**
 * Draw the outlines of the document into `pass`, in place of its paint. The
 * pass belongs to the store, after its clear and the artboard backgrounds.
 * `pixelRatio` is the number of document pixels per CSS pixel.
 */
export function drawOutlineView(
	drawer: OutlineDrawer,
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	request: Pick<
		FrameRequest,
		| "boundsCache"
		| "editingScopeStack"
		| "isolatedElementId"
		| "transientElements"
	>,
	pixelRatio: number,
): void {
	const { plan, document, transforms } = render;
	// The renderer only reads the map, though its signature asks for a `Map`.
	const elementsMap = plan.transient.elementsMap as Map<string, AnyArtObject>;

	// The buffers that the last frame outgrew are no longer in use.
	drawer.renderer.beginFrame();
	drawer.active = { render, state, pass };
	try {
		drawer.renderer.render(
			pass.encoder,
			pass.viewportUniform.bindGroup,
			collectLayerElements(document, elementsMap, request.transientElements),
			elementsMap,
			transforms.localBounds,
			plan.viewport.zoom,
			pixelRatio,
			{
				worldBoundsCache: request.boundsCache,
				cullBounds: plan.cullBounds,
				textAxisPathIds: collectTextAxisPathIds(document),
				isolation: resolveOutlineIsolation(document, request),
			},
		);
	} finally {
		drawer.active = null;
	}
}

/**
 * What each shown layer holds, bottom first. The nodes of the plan would leave
 * out the paths that texts run along, which the outline view shows.
 */
function collectLayerElements(
	document: Document,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	transientElements: FrameRequest["transientElements"],
): { readonly id: string; readonly elements: readonly AnyArtObject[] }[] {
	const previews = [...(transientElements?.values() ?? [])].filter(
		({ topLevel, element }) =>
			topLevel !== false && !document.objects[element.id],
	);
	return collectShownLayers(document).map((layer) => ({
		id: layer.id,
		elements: [
			...layer.elementIds,
			...previews
				.filter(({ layerId }) => layerId === layer.id)
				.map(({ element }) => element.id),
		].flatMap((id) => elementsMap.get(id) ?? []),
	}));
}

function collectTextAxisPathIds({ objects }: Document): ReadonlySet<string> {
	const ids = new Set<string>();
	for (const element of Object.values(objects)) {
		if (element.type === "text" && element.axisBinding) {
			ids.add(element.axisBinding.pathObjectId);
		}
	}
	return ids;
}

function resolveOutlineIsolation(
	document: Document,
	{
		editingScopeStack = [],
		isolatedElementId = null,
	}: Pick<FrameRequest, "editingScopeStack" | "isolatedElementId">,
): OutlineRenderOptions["isolation"] {
	if (editingScopeStack.length === 0 && isolatedElementId == null) return null;
	const layer = findLayer(document.layerNodes, editingScopeStack.at(-1)?.id);
	return {
		editingScopeStack,
		isolatedElementId,
		scopedLayerId: layer?.id ?? null,
		isPatternEdit: layer?.transientKind === TRANSIENT_LAYER_KIND.PATTERN_EDIT,
	};
}

/**
 * The outlines of a text, or null when it never had any. The array stays the same
 * between frames, because the outline view recognizes unchanged texts by it.
 */
function getGlyphPaths(
	render: OngoingSceneRender,
	state: SceneRenderState,
	text: TextElement,
): Path[] | null {
	const { textRenderer } = render.resources.elementPipelines;
	if (!textRenderer) return null;
	const glyphs = resolveOutlineGlyphPaths(textRenderer, render.docCaches, text);
	if (isTextLoading(textRenderer, render.docCaches, text)) {
		state.hasPendingAsyncResources = true;
	}
	return glyphs as Path[] | null;
}

function drawGlyphFill(
	render: OngoingSceneRender,
	pass: RenderPass,
	segments: CubicBezierSegment[],
	fill: FillColor,
	alpha: number,
	cacheKey: string,
	transformIndex: number,
): void {
	const { resources, docCaches, canvasTargetCaches, transforms } = render;
	drawPathFill(
		resources.device,
		resources.paintResources,
		resources.bufferArena,
		resources.stripRenderer,
		resources.brushRenderer,
		docCaches,
		canvasTargetCaches,
		transforms,
		pass,
		segments as DrawableSegments,
		fill,
		transformIndex,
		resources.sharedLayouts.dummyMaskBindGroup,
		alpha,
		cacheKey,
		cacheKey,
	);
}

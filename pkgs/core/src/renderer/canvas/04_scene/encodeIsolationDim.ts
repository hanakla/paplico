import type { TransientElementEntry } from "../../../document/DocumentEvaluatorStack";
import { findGuideOwner } from "../../../document/elementGeometry/guideOutlines";
import { findLayer } from "../../../document/layerTree";
import {
	type AnyArtObject,
	type CustomElement,
	getTransform,
	isBlend,
	isCompoundPath,
	isContainer,
	isGroup,
	type RawRGBA,
	TRANSIENT_LAYER_KIND,
	type Viewport,
} from "../../../schema";
import type { FrameRequest } from "../../types";
import { bindRenderPass, type RenderPass } from "../00_gpu/RenderPass";
import { findImageSource } from "../01_caches/ImageTextureStore";
import { blitTexture } from "../02_primitives/blit";
import { blitElementRect } from "../03_elements/blitElementRect";
import { encodeDrawNodes } from "./encodeDrawNodes";
import {
	beginOffscreenPass,
	closePass,
	type DrawTarget,
	type OngoingSceneRender,
	type SceneRenderState,
} from "./ongoingSceneRender";
import {
	DrawNodeMode,
	findClipStrokeNode,
	findNodeById,
	isLayerContent,
	type StaticDrawNode,
} from "./planScene";
import { runBakes } from "./runBakes";
import { getVisibleBounds } from "./surfaces";

/** How the picture is dimmed around what is being edited. */
export interface IsolationDim {
	/** Opacity that the dimmed picture keeps. */
	readonly dimOpacity: number;
	/** Nodes to leave out of the dimmed picture. */
	readonly hiddenNodes: readonly StaticDrawNode[];
	/** What is drawn over the dimmed picture, in draw order. */
	readonly redraws: readonly IsolationRedraw[];
}

interface IsolationRedraw {
	readonly nodes: readonly StaticDrawNode[];
	readonly opacity: number;
}

/** The parts of a frame request that tell what is being edited. */
export type IsolationRequest = Pick<
	FrameRequest,
	"editingScopeStack" | "isolatedEdit" | "transientElements"
>;

const DIM_OPACITY = 0.3;

/**
 * Decide what stays undimmed. Returns null when nothing is edited in
 * isolation. Call it after the transforms were synchronized.
 */
export function resolveIsolationDim(
	render: OngoingSceneRender,
	request: IsolationRequest,
): IsolationDim | null {
	const { plan, document } = render;
	const { elementsMap } = plan.transient;
	const { elementId: isolatedElementId, editorView } =
		request.isolatedEdit ?? {};
	const scopeId = request.editingScopeStack?.at(-1)?.id;
	const layer = findLayer(document.layerNodes, scopeId);
	const scopeElement = scopeId ? elementsMap.get(scopeId) : undefined;
	const isolatedElement = isolatedElementId
		? elementsMap.get(isolatedElementId)
		: undefined;
	if (!layer && !scopeElement && !isolatedElement) return null;

	if (layer) {
		const layerNodes = collectNodesWithClipStrokes(render, layer.elementIds);
		// The pattern editor shows only its cell and the previews around it.
		const isPatternEdit =
			layer.transientKind === TRANSIENT_LAYER_KIND.PATTERN_EDIT;
		const previews = isPatternEdit
			? collectTransientNodes(
					render,
					request,
					({ layerId }) => layerId === layer.id,
				)
			: [];
		return {
			dimOpacity: isPatternEdit ? 0 : DIM_OPACITY,
			hiddenNodes: selectLayerContent(render, layerNodes),
			redraws: [
				{ nodes: previews, opacity: 1 },
				{ nodes: layerNodes, opacity: 1 },
			],
		};
	}

	// The dimmed picture leaves out the edited scope, which is drawn over it.
	// Otherwise a glass solid in the scope would refract its own dimmed copy. An
	// isolated element stays in the picture.
	const hiddenNodes =
		scopeElement && !isolatedElementId
			? selectLayerContent(
					render,
					collectNodesWithClipStrokes(render, [scopeElement.id]),
				)
			: [];
	const editedElement = isolatedElement ?? scopeElement;
	// The UI overlay draws a guide and everything inside one.
	if (!editedElement || isInsideGuide(render, editedElement)) {
		return { dimOpacity: DIM_OPACITY, hiddenNodes, redraws: [] };
	}

	const scopeOpacity = computeOuterScopeOpacity(render, request);
	const redraws: IsolationRedraw[] = [];
	if (isolatedElement) {
		// An editor view covers the canvas and shows the element itself, so the
		// element stays dimmed beneath it.
		if (!editorView) {
			redraws.push({
				nodes: collectNodes(render, [isolatedElement.id]),
				opacity: computeAncestorOpacity(render, isolatedElement.id),
			});
		}
	} else if (scopeElement && isGroup(scopeElement)) {
		redraws.push(...collectGroupRedraws(render, scopeElement, scopeOpacity));
	} else if (scopeElement) {
		redraws.push({
			nodes: collectNodes(render, [scopeElement.id]),
			opacity:
				isBlend(scopeElement) || isCompoundPath(scopeElement)
					? scopeOpacity
					: computeAncestorOpacity(render, scopeElement.id),
		});
	}

	// A stroke drawn inside a container ends up in that container, so its
	// preview looks like the content of the container.
	if (scopeElement && isContainer(scopeElement)) {
		redraws.push({
			nodes: collectTransientNodes(
				render,
				request,
				({ inEditingScope }) => inEditingScope === true,
			),
			opacity: scopeOpacity * scopeElement.opacity,
		});
	}
	return { dimOpacity: DIM_OPACITY, hiddenNodes, redraws };
}

/**
 * The render that draws the picture which gets dimmed. It leaves out the
 * nodes that `encodeIsolationDim` draws over that picture. `planKeptPictures`
 * keeps no bake that would contain them, because the document's own bakes show
 * them.
 */
export function createDimmedRender(
	render: OngoingSceneRender,
	{ hiddenNodes }: IsolationDim,
): OngoingSceneRender {
	if (hiddenNodes.length === 0) return render;
	const { plan, options } = render;
	const drawModeByNode = plan.drawModeByNode.slice();
	const transientElementIds = new Set(options?.transientElementIds);
	for (const node of hiddenNodes) {
		drawModeByNode[node.nodeIndex] = DrawNodeMode.Hidden;
		transientElementIds.add(
			node.kind === "container" ? node.groupId : node.elementId,
		);
	}
	return {
		...render,
		plan: { ...plan, drawModeByNode },
		options: { ...options, transientElementIds },
	};
}

/**
 * Replace the finished picture in `target` with its dimmed copy over
 * `clearColor`, and draw what is being edited over it. `target` must have the
 * usage `COPY_SRC`, and its viewport must not be rotated. The pass clears the
 * whole texture, whatever the scissor of `target` is. Returns the pass that is
 * open at the end.
 */
export function encodeIsolationDim(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	clearColor: RawRGBA,
	{ dimOpacity, redraws }: IsolationDim,
	/** See `findFirstRedrawTask`. */
	firstRedrawTask: number,
): RenderPass {
	closePass(render, state, pass, target);
	runBakes(render, state, firstRedrawTask, render.plan.bakeQueue.length);
	let activePass = encodeDimmedCopy(
		render,
		state,
		target,
		clearColor,
		dimOpacity,
	);
	render.resources.backdropSnapshot.invalidate();
	const redraw = createRedrawRender(render);
	for (const { nodes, opacity } of redraws) {
		activePass = encodeDrawNodes(
			redraw,
			state,
			target,
			activePass,
			nodes,
			opacity,
		);
	}
	return activePass;
}

/**
 * Draw the view that a tool shows over the finished canvas. `viewport`,
 * `documentWidth` and `documentHeight` are those of the canvas, in document
 * pixels.
 */
export function encodeEditorView(
	{
		resources,
		encoder,
		document,
		transforms: { transformsBindGroup },
	}: Pick<
		OngoingSceneRender,
		"resources" | "encoder" | "document" | "transforms"
	>,
	canvasTexture: GPUTexture,
	viewport: Viewport,
	documentWidth: number,
	documentHeight: number,
	editorView: CustomElement,
): void {
	if (!transformsBindGroup) {
		throw new Error("encodeEditorView: TransformTable has no GPU bind group");
	}
	const source = findImageSource(
		editorView,
		document,
		(viewport.zoom * canvasTexture.width) / documentWidth,
	);
	const texture =
		source &&
		resources.elementPipelines.imageTextures.get(
			source,
			undefined,
			editorView.id,
		);
	if (!texture) return;

	const passEncoder = encoder.beginRenderPass({
		label: "Editor View",
		colorAttachments: [
			{ view: canvasTexture.createView(), loadOp: "load", storeOp: "store" },
		],
	});
	blitElementRect(
		resources.blitPipelines,
		bindRenderPass({
			encoder: passEncoder,
			viewportUniform: resources.bufferArena.acquireViewportUniform(
				viewport,
				documentWidth,
				documentHeight,
			),
			transformsBindGroup,
			targetFormat: canvasTexture.format,
			cullBounds: null,
		}),
		resources.bufferArena,
		resources.bindGroupCache,
		texture,
		editorView,
		getTransform(editorView),
		editorView.opacity,
	);
	passEncoder.end();
}

/** The render that draws what `ScenePlan.isolatedRedraw` is about. */
function createRedrawRender(render: OngoingSceneRender): OngoingSceneRender {
	const { plan } = render;
	const { isolatedRedraw } = plan;
	if (!isolatedRedraw) return render;
	const changesGeometry =
		isolatedRedraw.redrawnPreFiltersByNode !== plan.redrawnPreFiltersByNode;
	return {
		...render,
		plan: {
			...plan,
			...isolatedRedraw,
			// The bakes show the geometry inside the groups.
			filterBakes: changesGeometry ? new Map() : plan.filterBakes,
		},
	};
}

function encodeDimmedCopy(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	clearColor: RawRGBA,
	dimOpacity: number,
): RenderPass {
	const { resources, encoder } = render;
	const { texture, viewport, scissor } = target;
	const { width, height } = texture;

	const copy =
		dimOpacity > 0
			? resources.texturePool.acquire(
					width,
					height,
					texture.format,
					1,
					GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
					"Isolation Dim Copy",
				)
			: null;
	if (copy) {
		encoder.copyTextureToTexture(
			{ texture },
			{ texture: copy },
			{ width, height },
		);
	}

	const pass = beginOffscreenPass(
		render,
		state,
		texture,
		viewport,
		clearColor,
		scissor,
	);
	if (copy) {
		blitTexture(
			resources.blitPipelines,
			pass,
			resources.bufferArena,
			resources.bindGroupCache,
			copy,
			getVisibleBounds(target),
			dimOpacity,
			// The pool rounds the size of a texture up.
			{
				minU: 0,
				minV: 0,
				maxU: width / copy.width,
				maxV: height / copy.height,
			},
		);
		resources.texturePool.release(copy);
	}
	return pass;
}

/**
 * The children of an edited group without what the group does to them as a
 * whole, and the stroke of its clip path, which already carries its opacity.
 */
function collectGroupRedraws(
	render: OngoingSceneRender,
	group: AnyArtObject,
	outerOpacity: number,
): IsolationRedraw[] {
	const [node, clipStroke] = collectNodesWithClipStrokes(render, [group.id]);
	if (node?.kind !== "container") return [];
	return [
		{ nodes: node.children, opacity: outerOpacity * group.opacity },
		{ nodes: clipStroke ? [clipStroke] : [], opacity: outerOpacity },
	];
}

function collectNodes(
	{ plan }: OngoingSceneRender,
	ids: readonly string[],
): StaticDrawNode[] {
	return ids.flatMap((id) => findNodeById(plan, id) ?? []);
}

/** Nodes of `ids`, each clip group followed by the stroke of its clip path. */
function collectNodesWithClipStrokes(
	render: OngoingSceneRender,
	ids: readonly string[],
): StaticDrawNode[] {
	return collectNodes(render, ids).flatMap((node) => {
		const stroke =
			node.kind === "container"
				? findClipStrokeNode(render.plan, node)
				: undefined;
		return stroke ? [node, stroke] : [node];
	});
}

function collectTransientNodes(
	render: OngoingSceneRender,
	{ transientElements }: IsolationRequest,
	matches: (entry: TransientElementEntry) => boolean,
): StaticDrawNode[] {
	if (!transientElements) return [];
	const ids = [...transientElements.values()]
		.filter((entry) => entry.topLevel !== false && matches(entry))
		.map(({ element }) => element.id);
	return collectNodes(render, ids);
}

/**
 * The nodes that belong to a layer. The others are drawn into textures, such as
 * the copies of a repeat, which must keep them.
 */
function selectLayerContent(
	{ plan }: OngoingSceneRender,
	nodes: readonly StaticDrawNode[],
): StaticDrawNode[] {
	return nodes.filter(({ nodeIndex }) => isLayerContent(plan, nodeIndex));
}

/** Opacity of the scopes around the innermost one. */
function computeOuterScopeOpacity(
	{ plan }: OngoingSceneRender,
	{ editingScopeStack = [] }: IsolationRequest,
): number {
	const innermostId = editingScopeStack.at(-1)?.id;
	let opacity = 1;
	for (const { id } of editingScopeStack) {
		if (id === innermostId) continue;
		opacity *= plan.transient.elementsMap.get(id)?.opacity ?? 1;
	}
	return opacity;
}

function computeAncestorOpacity(
	{ plan, transforms }: OngoingSceneRender,
	elementId: string,
): number {
	const { parentMap } = transforms;
	let opacity = 1;
	for (let id = parentMap.get(elementId); id; id = parentMap.get(id)) {
		opacity *= plan.transient.elementsMap.get(id)?.opacity ?? 1;
	}
	return opacity;
}

function isInsideGuide(
	{ plan, transforms }: OngoingSceneRender,
	element: AnyArtObject,
): boolean {
	return (
		findGuideOwner(
			element,
			(id) => plan.transient.elementsMap.get(id),
			(id) => transforms.parentMap.get(id),
		) !== undefined
	);
}

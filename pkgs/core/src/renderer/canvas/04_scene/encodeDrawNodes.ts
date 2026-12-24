import { collectDrawableAppearances } from "../../../document/elementGeometry/appearancePasses";
import {
	geometryFilters,
	withInheritedPreFilters,
} from "../../../document/elementGeometry/preFilters";
import {
	type AnyArtObject,
	type BlendMode,
	type BoundingBox,
	type CompoundPath,
	type Filter,
	isGroup,
	type Path,
	type TextElement,
} from "../../../schema";
import type { RenderPass } from "../00_gpu/RenderPass";
import { drawElement, type LeafArtObject } from "../03_elements/drawElement";
import {
	isTextLoading,
	resolveOutlineGlyphPaths,
} from "../03_elements/drawText";
import type { ElementBakePlan } from "./bakeFilters";
import { encodeBackdropNode } from "./encodeBackdropNode";
import {
	encodeElementContent,
	encodeFilterBake,
	type FilteredNode,
	planAppearanceFilterBake,
} from "./encodeFilterBakes";
import {
	bakeOpaqueSolids,
	encodeOpaqueSolids,
	planOpaqueSolids,
} from "./encodeSolidNode";
import {
	type GroupAppearancePath,
	type GroupAppearancePaths,
	resolveGroupAppearancePaths,
} from "./groupAppearances";
import {
	bakeClipSilhouette,
	collectNodeMasks,
	getInlineMaskBindGroup,
	isMaskedAway,
} from "./nodeMasks";
import {
	closePass,
	type DrawTarget,
	type NodePicture,
	type OngoingSceneRender,
	paintsTextAxis,
	reopenPass,
	resolveTextAxisPath,
	type SceneRenderState,
	suspendPass,
	withoutTextAxis,
} from "./ongoingSceneRender";
import {
	DrawNodeMode,
	getInheritedPreFilters,
	getNodeBounds,
	getNodeElement,
	getTransformSlot,
	hasBlendingNode,
	hasGroupPicture,
	hasVisiblePicture,
	isOutsideRegion,
	type NodeDrawPlan,
	type PlannedLayerSlice,
	type StaticDrawNode,
} from "./planScene";
import {
	compositeSurface,
	drawFinishedSurface,
	finishSurface,
	getVisibleBounds,
	type OpenSurface,
	openSurface,
	openVisibleSurface,
	planVisibleSurface,
	type SurfaceComposite,
	type SurfacePlan,
} from "./surfaces";
import { takeNodePicture, withoutBakedPictures } from "./takeNodePicture";

/** How much of the warped picture stays visible behind the children of a mesh
 *  that is edited from inside. */
const WARP_GHOST_OPACITY = 0.1;

type ContainerNode = Extract<StaticDrawNode, { kind: "container" }>;
type ElementNode = Extract<StaticDrawNode, { kind: "element" }>;
type SurfacePicture = Extract<NodePicture, { kind: "surface" }>;

/**
 * Draw `nodes` in order into `target`, whose pass is `pass`, the way the plan
 * says for each of them. Returns the pass that is open at the end.
 */
export function encodeDrawNodes(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	nodes: readonly StaticDrawNode[],
	inheritedOpacity: number,
): RenderPass {
	const { plan } = render;
	let activePass = pass;

	for (const node of nodes) {
		const { nodeIndex } = node;
		const mode = plan.drawModeByNode[nodeIndex];
		if (mode === DrawNodeMode.Hidden) continue;
		if (isMaskedAway(render, nodeIndex)) continue;
		if (isOutsideRegion(plan, nodeIndex, target.contentRegion)) continue;
		const stored = getNodeElement(plan, node);
		if (!stored) continue;
		const opacity = inheritedOpacity * stored.opacity;

		const drawPlan = plan.nodeDrawPlans.get(nodeIndex);
		if (drawPlan) {
			const filtered = { node, element: drawPlan.element };
			const reopened =
				mode === DrawNodeMode.BackdropBreak
					? encodeBackdropNode(
							render,
							state,
							target,
							activePass,
							filtered,
							opacity,
						)
					: null;
			activePass =
				reopened ??
				encodePlannedNode(
					render,
					state,
					target,
					activePass,
					node,
					drawPlan,
					opacity,
				);
			if (mode !== DrawNodeMode.BackdropBreak) {
				noteNodeDraw(render, target, nodeIndex);
			}
			continue;
		}
		if (node.kind === "container") {
			activePass = encodeGroupContent(
				render,
				state,
				target,
				activePass,
				node,
				opacity,
			);
			continue;
		}
		if (isGroup(stored)) continue;
		encodeElement(
			render,
			state,
			activePass,
			node,
			withInheritedPreFilters(stored, getInheritedPreFilters(plan, nodeIndex)),
			opacity,
			getInlineMaskBindGroup(render, state, nodeIndex),
		);
		noteNodeDraw(render, target, nodeIndex);
	}

	return activePass;
}

export function encodeLayerSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	nodes: readonly StaticDrawNode[],
	layer: PlannedLayerSlice,
): RenderPass {
	const { plan } = render;
	if (!hasVisiblePicture(plan, nodes)) return pass;

	suspendPass(render, pass);
	const opened = openVisibleSurface(
		render,
		state,
		target,
		getVisibleBounds(target),
		hasBlendingNode(nodes, plan),
		layer.opacity,
	);
	if (!opened) return reopenPass(render, state, target);
	closePass(
		render,
		state,
		encodeDrawNodes(render, state, opened.target, opened.pass, nodes, 1),
		opened.target,
	);
	render.resources.backdropSnapshot.invalidate();
	return compositeSurface(
		render,
		state,
		target,
		finishSurface(render, opened),
		{
			opacity: layer.opacity,
			blendMode: layer.blendMode,
			compositionMode: "normal",
			masks: [],
		},
	);
}

/** Draw what a group paints itself and its children, without what applies to the
 *  group as a whole. */
export function encodeGroupContent(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: ContainerNode,
	opacity: number,
): RenderPass {
	const { before, after } = resolveNodeGroupAppearances(render, state, node);
	let activePass = encodeGroupAppearances(
		render,
		state,
		target,
		pass,
		node,
		before,
		opacity,
	);
	activePass = encodeDrawNodes(
		render,
		state,
		target,
		activePass,
		node.children,
		opacity,
	);
	return encodeGroupAppearances(
		render,
		state,
		target,
		activePass,
		node,
		after,
		opacity,
	);
}

/** The fills and strokes that a group paints on its own outline. */
export function resolveNodeGroupAppearances(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ groupId, nodeIndex }: ContainerNode,
): GroupAppearancePaths {
	const { plan, docCaches, resources } = render;
	const group = plan.transient.elementsMap.get(groupId);
	if (!group || !isGroup(group)) return { before: [], after: [] };
	return resolveGroupAppearancePaths(
		group,
		plan.transient.elementsMap,
		docCaches,
		resources.filterCapabilities,
		(text) => getTextGlyphPaths(render, state, text),
		getInheritedPreFilters(plan, nodeIndex),
	);
}

export function encodeElement(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	node: StaticDrawNode,
	element: LeafArtObject,
	opacity: number,
	maskBindGroup?: GPUBindGroup,
): void {
	encodeElementAtSlot(
		render,
		state,
		pass,
		element,
		getTransformSlot(render.plan, node.nodeIndex),
		opacity,
		maskBindGroup,
	);
}

export function encodeElementAtSlot(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	element: LeafArtObject,
	transformSlot: number,
	opacity: number,
	maskBindGroup = render.resources.sharedLayouts.dummyMaskBindGroup,
	elementsMap = render.plan.transient.elementsMap,
): void {
	const { document, docCaches, canvasTargetCaches, options } = render;
	const isEditedMesh =
		element.type === "mesh" &&
		options?.editing?.editingScopeStack?.some(({ id }) => id === element.id);
	if (
		drawElement(
			render.resources.elementPipelines,
			render.resources.bufferArena,
			render.resources.bindGroupCache,
			render.resources.stripRenderer,
			render.resources.brushRenderer,
			document,
			elementsMap,
			docCaches,
			canvasTargetCaches,
			render.transforms,
			pass,
			element,
			transformSlot,
			maskBindGroup,
			isEditedMesh ? opacity * WARP_GHOST_OPACITY : opacity,
			options?.transientElementIds?.has(element.id) ?? false,
			"normal",
			options?.excludeDrafts ?? false,
			render.masks,
			render.sceneTextures,
			paintsTextAxis(render, element),
		)
	) {
		state.hasPendingAsyncResources = true;
	}
	if (isEditedMesh) {
		encodeStoredShapes(
			render,
			state,
			pass,
			element.childIds,
			opacity * element.opacity,
			elementsMap,
		);
	}
}

/**
 * Draw the children of a mesh where they are stored, without its warp. The
 * tools select and reshape them there while the mesh is edited from inside.
 */
function encodeStoredShapes(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	elementIds: readonly string[],
	opacity: number,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): void {
	for (const id of elementIds) {
		const element = elementsMap.get(id);
		if (!element || element.visible === false) continue;
		if (isGroup(element)) {
			encodeStoredShapes(
				render,
				state,
				pass,
				element.childIds,
				opacity * element.opacity,
				elementsMap,
			);
			continue;
		}
		encodeElementAtSlot(
			render,
			state,
			pass,
			element,
			render.transforms.getSlot(id),
			opacity,
			undefined,
			elementsMap,
		);
	}
}

/** Paint the fills and strokes of a group, each blended with `target`. */
export function encodeGroupAppearances(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: ContainerNode,
	appearances: readonly GroupAppearancePath[],
	opacity: number,
): RenderPass {
	let activePass = pass;
	for (const { appearance, path } of appearances) {
		activePass = encodeAppearance(
			render,
			state,
			target,
			activePass,
			node,
			path,
			appearance.blendMode ?? "normal",
			opacity * appearance.opacity,
			getNodeBounds(render.plan, node.nodeIndex),
		);
	}
	if (appearances.length > 0) {
		noteNodeDraw(render, target, node.nodeIndex);
	}
	return activePass;
}

/** Draw an element that holds one appearance, blended with `target`. */
function encodeAppearance(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: StaticDrawNode,
	element: LeafArtObject,
	blendMode: BlendMode,
	opacity: number,
	bounds: BoundingBox | null,
): RenderPass {
	if (blendMode === "normal") {
		encodeElement(render, state, pass, node, element, opacity);
		return pass;
	}
	suspendPass(render, pass);
	const opened = openVisibleSurface(
		render,
		state,
		target,
		bounds,
		false,
		opacity,
	);
	if (!opened) return reopenPass(render, state, target);
	encodeElement(render, state, opened.pass, node, element, 1);
	closePass(render, state, opened.pass, opened.target);
	return compositeSurface(
		render,
		state,
		target,
		finishSurface(render, opened),
		{
			opacity,
			blendMode,
			compositionMode: "normal",
			masks: [],
		},
	);
}

/** Draw a group into a surface, clip and mask it once, and composite it. */
function encodeGroupSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: ContainerNode,
	{ element, blendMode, compositionMode }: NodeDrawPlan,
	opacity: number,
): RenderPass {
	const { plan } = render;
	if (!isGroup(element) || !hasGroupPicture(plan, node)) return pass;
	const composite: SurfaceComposite = {
		opacity,
		blendMode,
		compositionMode,
		masks: collectNodeMasks(render, state, node.nodeIndex),
	};
	const taken = takeNodePicture(
		render,
		state,
		target,
		pass,
		node,
		opacity,
		"surface",
	);
	if (taken) {
		return drawPicture(
			render,
			state,
			target,
			taken.pass,
			taken.picture,
			composite,
		);
	}

	suspendPass(render, pass);
	const bounds = getNodeBounds(plan, node.nodeIndex);
	const surfacePlan = bounds && planVisibleSurface(render, target, bounds);
	const picture =
		surfacePlan &&
		withoutBakedPictures(state, () =>
			encodeGroupPicture(render, state, target, node, surfacePlan, opacity),
		);
	const reopened = reopenPass(render, state, target);
	return picture
		? drawPicture(render, state, target, reopened, picture, composite)
		: reopened;
}

/**
 * Draw a group into the surface of `surfacePlan`. `parent` shows the surface
 * later. It is null when nothing in the group reads what lies beneath.
 */
export function encodeGroupPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	parent: DrawTarget | null,
	node: ContainerNode,
	surfacePlan: SurfacePlan,
	opacity: number,
): SurfacePicture {
	const { plan } = render;
	const group = plan.transient.elementsMap.get(node.groupId);
	const opened = openSurface(
		render,
		state,
		parent,
		surfacePlan,
		plan.nodeDrawPlans.get(node.nodeIndex)?.seesBackdrop ?? false,
		opacity,
	);
	closePass(
		render,
		state,
		encodeGroupContent(render, state, opened.target, opened.pass, node, 1),
		opened.target,
	);

	const clipPath =
		group && isGroup(group) && group.clipPathId != null
			? plan.transient.elementsMap.get(group.clipPathId)
			: undefined;
	const clipTexture = clipPath
		? bakeClipSilhouette(render, state, opened.target, clipPath)
		: null;
	return {
		kind: "surface",
		surface: finishSurface(render, opened),
		clip: clipTexture && {
			textureView: clipTexture.createView(),
			bounds: opened.bounds,
			atlasRect: opened.contentRect,
		},
		clipTexture,
	};
}

/**
 * Draw a node the way `drawPlan` says. A node whose filters need no texture, or
 * make no solid, draws the way it would without them.
 */
function encodePlannedNode(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: StaticDrawNode,
	drawPlan: NodeDrawPlan,
	opacity: number,
): RenderPass {
	const { element, filterPlan, isKnockedOut, blendMode, compositionMode } =
		drawPlan;
	const filtered = { node, element };
	if (!filterPlan) {
		return encodeUnfilteredNode(
			render,
			state,
			target,
			pass,
			node,
			drawPlan,
			opacity,
		);
	}
	const drawnSolids = encodeSolids(
		render,
		state,
		target,
		pass,
		filtered,
		filterPlan,
		opacity,
	);
	if (drawnSolids) return drawnSolids;

	let activePass = pass;
	// A shape that makes no solid, such as a blend whose keys have none to
	// interpolate, keeps its flat look.
	if (
		filterPlan.runs.some(
			({ kind }) => kind === "filter-chain" || kind === "isolated-appearances",
		)
	) {
		const composite: SurfaceComposite = filterPlan.isUnderlay
			? {
					opacity,
					blendMode: "normal",
					compositionMode: "normal",
					masks: [],
				}
			: {
					opacity,
					blendMode,
					compositionMode,
					masks: collectNodeMasks(render, state, node.nodeIndex),
				};
		const taken = takeNodePicture(
			render,
			state,
			target,
			pass,
			node,
			opacity,
			"filter",
		);
		activePass = taken
			? drawFinishedSurface(
					render,
					state,
					target,
					taken.pass,
					taken.picture.surface,
					composite,
				)
			: encodeFilterBake(
					render,
					state,
					target,
					pass,
					filtered,
					filterPlan,
					composite,
				);
		if (!filterPlan.isUnderlay) return activePass;
		if (
			!isKnockedOut &&
			node.kind === "container" &&
			isGroup(element) &&
			!element.isolated
		) {
			return encodeGroupContent(
				render,
				state,
				target,
				activePass,
				node,
				opacity,
			);
		}
	}
	return encodeUnfilteredNode(
		render,
		state,
		target,
		activePass,
		node,
		drawPlan,
		opacity,
	);
}

/** Draw the opaque solids of a node. Null when it makes none. */
function encodeSolids(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	filtered: FilteredNode,
	{ runs }: ElementBakePlan,
	opacity: number,
): RenderPass | null {
	if (!runs.some(({ kind }) => kind === "solids")) return null;
	const { node, element } = filtered;
	const taken = takeNodePicture(
		render,
		state,
		target,
		pass,
		node,
		opacity,
		"solids",
	);
	if (taken) {
		return encodeOpaqueSolids(
			render,
			state,
			target,
			taken.pass,
			taken.picture.solids,
			node.nodeIndex,
			opacity,
		);
	}
	const plans = planOpaqueSolids(render, state, element, runs);
	if (!plans) return null;
	suspendPass(render, pass);
	const solids = withoutBakedPictures(state, () =>
		bakeOpaqueSolids(render, state, filtered, runs, plans),
	);
	return encodeOpaqueSolids(
		render,
		state,
		target,
		reopenPass(render, state, target),
		solids,
		node.nodeIndex,
		opacity,
	);
}

/** Draw a node the way it would be drawn without its raster filters. */
function encodeUnfilteredNode(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: StaticDrawNode,
	drawPlan: NodeDrawPlan,
	opacity: number,
): RenderPass {
	if (node.kind === "container") {
		return encodeGroupSurface(
			render,
			state,
			target,
			pass,
			node,
			drawPlan,
			opacity,
		);
	}
	const { element, needsSurface } = drawPlan;
	if (isGroup(element)) return pass;
	return needsSurface
		? encodeElementSurface(
				render,
				state,
				target,
				pass,
				node,
				element,
				drawPlan,
				opacity,
			)
		: encodeElementContent(render, state, target, pass, node, element, opacity);
}

/**
 * Draw an element into a surface and composite it. A knocked out shape
 * composites one appearance at a time, so that each one also removes the
 * appearances beneath it, whatever its opacity.
 */
function encodeElementSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	node: ElementNode,
	element: LeafArtObject,
	{ blendMode, compositionMode }: NodeDrawPlan,
	opacity: number,
): RenderPass {
	const bounds = getNodeBounds(render.plan, node.nodeIndex);
	const composite: SurfaceComposite = {
		opacity,
		blendMode,
		compositionMode,
		masks: collectNodeMasks(render, state, node.nodeIndex),
	};
	const taken = takeNodePicture(
		render,
		state,
		target,
		pass,
		node,
		opacity,
		"surface",
	);
	if (taken) {
		return drawPicture(
			render,
			state,
			target,
			taken.pass,
			taken.picture,
			composite,
		);
	}

	suspendPass(render, pass);

	if (isVectorShape(element) && compositionMode === "knockout") {
		let reopened: RenderPass | null = null;
		for (const appearance of listOwnAppearances(render, element)) {
			const isolated = isolateAppearance(render, element, appearance);
			const appearanceComposite = {
				opacity: opacity * appearance.opacity,
				blendMode:
					(appearance.blendMode ?? "normal") !== "normal"
						? appearance.blendMode
						: blendMode,
				compositionMode,
				masks: collectNodeMasks(render, state, node.nodeIndex),
			};
			const filtered: FilteredNode = {
				node,
				element: {
					...isolated,
					blendMode: "normal",
					compositionMode: "normal",
				},
			};
			const subFilterPlan = planAppearanceFilterBake(render, filtered);
			if (subFilterPlan) {
				reopened = encodeFilterBake(
					render,
					state,
					target,
					reopened ?? reopenPass(render, state, target),
					filtered,
					subFilterPlan,
					appearanceComposite,
				);
				continue;
			}
			if (reopened) suspendPass(render, reopened);
			reopened = null;
			const opened = openVisibleSurface(
				render,
				state,
				target,
				bounds,
				false,
				opacity,
			);
			if (!opened) break;
			encodeElement(render, state, opened.pass, node, isolated, 1);
			closePass(render, state, opened.pass, opened.target);
			reopened = compositeSurface(
				render,
				state,
				target,
				finishSurface(render, opened),
				appearanceComposite,
			);
		}
		return reopened ?? reopenPass(render, state, target);
	}

	const surfacePlan = bounds && planVisibleSurface(render, target, bounds);
	const picture =
		surfacePlan &&
		withoutBakedPictures(state, () =>
			encodeElementPicture(
				render,
				state,
				target,
				node,
				element,
				surfacePlan,
				opacity,
			),
		);
	const reopened = reopenPass(render, state, target);
	return picture
		? drawPicture(render, state, target, reopened, picture, composite)
		: reopened;
}

/** Draw an element into the surface of `surfacePlan`, which `parent` shows
 *  later. */
export function encodeElementPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	parent: DrawTarget | null,
	node: ElementNode,
	element: LeafArtObject,
	surfacePlan: SurfacePlan,
	opacity: number,
): SurfacePicture {
	const opened = openSurface(
		render,
		state,
		parent,
		surfacePlan,
		false,
		opacity,
	);
	const appearances = listOwnAppearances(render, element);
	if (
		appearances.some(({ blendMode }) => (blendMode ?? "normal") !== "normal")
	) {
		encodeBlendedAppearances(render, state, opened, node, element, appearances);
	} else {
		closePass(
			render,
			state,
			encodeElementContent(
				render,
				state,
				opened.target,
				opened.pass,
				node,
				element,
				1,
			),
			opened.target,
		);
	}
	return {
		kind: "surface",
		surface: finishSurface(render, opened),
		clip: null,
		clipTexture: null,
	};
}

/** The appearances that the shape of an element is painted with. */
function listOwnAppearances(
	render: OngoingSceneRender,
	element: LeafArtObject,
): readonly Filter[] {
	return isVectorShape(element) || element.type === "text"
		? collectDrawableAppearances(element, render.resources.filterCapabilities)
		: [];
}

/** Blend each appearance of an element with the ones beneath it. */
function encodeBlendedAppearances(
	render: OngoingSceneRender,
	state: SceneRenderState,
	opened: OpenSurface,
	node: ElementNode,
	element: LeafArtObject,
	appearances: readonly Filter[],
): void {
	let { pass } = opened;
	const axisPath = resolveTextAxisPath(render, element);
	if (axisPath) {
		pass = encodeElementContent(
			render,
			state,
			opened.target,
			pass,
			node,
			axisPath,
			1,
		);
	}
	const appearanceRender = withoutTextAxis(render, element);
	for (const appearance of appearances) {
		pass = encodeAppearance(
			appearanceRender,
			state,
			opened.target,
			pass,
			node,
			isolateAppearance(render, element, appearance),
			appearance.blendMode ?? "normal",
			appearance.opacity,
			opened.bounds,
		);
	}
	closePass(render, state, pass, opened.target);
}

/** Draw the surface of a node into `target`, clipped to its own clip path. */
function drawPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	{ surface, clip, clipTexture }: SurfacePicture,
	composite: SurfaceComposite,
): RenderPass {
	const activePass = drawFinishedSurface(render, state, target, pass, surface, {
		...composite,
		masks: clip ? [clip, ...composite.masks] : composite.masks,
	});
	render.resources.texturePool.release(clipTexture);
	return activePass;
}

function getTextGlyphPaths(
	render: OngoingSceneRender,
	state: SceneRenderState,
	text: TextElement,
): readonly Path[] | null {
	const { textRenderer } = render.resources.elementPipelines;
	if (!textRenderer) return null;
	const glyphs = resolveOutlineGlyphPaths(textRenderer, render.docCaches, text);
	if (isTextLoading(textRenderer, render.docCaches, text)) {
		state.hasPendingAsyncResources = true;
	}
	return glyphs;
}

/** `element` with a single, fully opaque appearance. */
function isolateAppearance<T extends LeafArtObject>(
	render: OngoingSceneRender,
	element: T,
	appearance: Filter,
): T {
	return {
		...element,
		filters: [
			...geometryFilters(element, render.resources.filterCapabilities),
			{ ...appearance, opacity: 1 },
		],
	};
}

/** Tell the backdrop captures that a node was drawn over the scene. */
function noteNodeDraw(
	{ plan, resources }: OngoingSceneRender,
	target: DrawTarget,
	nodeIndex: number,
): void {
	const { backdropSnapshot } = resources;
	if (target.effectBackdrop !== "self" || !backdropSnapshot.hasCaptures) return;
	const bounds = getNodeBounds(plan, nodeIndex);
	if (bounds) backdropSnapshot.noteDraw(bounds);
	else backdropSnapshot.invalidate();
}

function isVectorShape(element: AnyArtObject): element is Path | CompoundPath {
	return element.type === "path" || element.type === "compound-path";
}

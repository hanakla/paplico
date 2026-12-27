import { localAppearances } from "../../../document/appearancePresets";
import {
	classifyFilterHandler,
	findLargestExpansionMargin,
} from "../../../document/elementGeometry/filterCapabilities";
import {
	type AnyArtObject,
	type BoundingBox,
	type Filter,
	getContainerChildIds,
	isFilterEnabled,
} from "../../../schema";
import { expandBounds } from "../../../utils/geometry/primitives/box";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BlitUVRect, SurfacePlacement } from "../00_gpu/RenderSurface";
import { FULL_BLIT_UV_RECT } from "../00_gpu/RenderSurface";
import {
	type BackdropContentEntry,
	buildBackdropContentKey,
} from "../01_caches/cacheKeys";
import { resolveObjectRevision } from "../01_caches/objectRevisions";
import type {
	BackdropRegion,
	BackdropRequest,
	BackdropSnapshot,
	BackdropTarget,
} from "../02_primitives/BackdropSnapshot";
import {
	blitTexture,
	blitWithMaskChain,
	buildMaskChainBindGroup,
	type MaskChainSlot,
	punchGlassCoverage,
} from "../02_primitives/blit";
import {
	croppedBakeReach,
	type FilterCoordinateSpace,
	type FilterRenderer,
	resolveRenderConfigure,
} from "../02_primitives/FilterRenderer";
import { canKeepDocumentResolution } from "./bakeFilters";
import {
	beginOffscreenPass,
	type DrawTarget,
	getFilterTextureScope,
	type OngoingSceneRender,
	reopenPass,
	type ScenePlanning,
	type SceneRenderState,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";
import {
	findNodeById,
	getNodeElement,
	listLayersWithNodes,
	type ScenePlan,
	selectNodeTable,
} from "./planScene";

/** How an element whose filters read the backdrop is drawn. */
export interface BackdropFilterPlan {
	readonly element: AnyArtObject;
	/** World bounds of the element without its filters. */
	readonly bounds: BoundingBox;
	/** Region that the filters place their patterns in. */
	readonly patternBounds: BoundingBox;
	/** Filters that run on the picture beneath the element. */
	readonly backdropFilters: readonly Filter[];
	/** Filters that run afterwards on that picture, cut to the element. */
	readonly regularFilters: readonly Filter[];
	readonly request: BackdropRequest & { readonly rasterScale: number };
	/** Whether the request belongs into `BackdropSnapshot.planRequests`. */
	readonly sharesCapture: boolean;
	/** Whether the shape is needed on the texels of the capture. */
	readonly needsCaptureShape: boolean;
	/** Whether the shape is needed on the texels of the target. */
	readonly needsTargetShape: boolean;
}

/**
 * A captured backdrop, and the textures that the caller draws the element's
 * shape into. Clear each one to transparent, and draw the shape in opaque white
 * through its viewport.
 */
export interface BackdropCapture {
	readonly region: BackdropRegion;
	readonly captureShape: BackdropTarget | null;
	readonly targetShape: BackdropTarget | null;
}

/** An unfinished surface that lies over the backdrop. */
export interface BackdropPictureLayer {
	readonly texture: GPUTexture;
	readonly bounds: BoundingBox;
	readonly uvRect: BlitUVRect;
	/** Opacity that the surface will be composited with. */
	readonly opacity: number;
	/** Where the surface takes the place of what lies beneath it. */
	readonly coverage: GPUTexture | null;
}

const MASKED_BLIT_FLOATS = 16;

const _maskedBlitScratch = new Float32Array(MASKED_BLIT_FLOATS);

/**
 * Plan an element with filters that read the backdrop, or return null when it
 * has none. `bounds` are its world bounds, through the containers above it.
 *
 * `rasterScale` is the document's rasterization density. `liveDensity` is the
 * bake density for the current zoom, or null for an export, which always
 * captures at `rasterScale`. `sourceZoom` is the zoom of the picture that the
 * backdrop is captured from.
 */
export function planBackdropFilter(
	filterRenderer: FilterRenderer,
	element: AnyArtObject,
	bounds: BoundingBox,
	rasterScale: number,
	liveDensity: number | null,
	sourceZoom: number,
): BackdropFilterPlan | null {
	const backdropFilters: Filter[] = [];
	const regularFilters: Filter[] = [];
	for (const filter of localAppearances(element.filters)) {
		if (!isFilterEnabled(filter)) continue;
		const handler = filterRenderer.getHandler(filter.processor);
		// A filter that replaces the element's render composites on its own.
		const readsBackdrop =
			resolveRenderConfigure(handler, filter).needsBackdrop &&
			!handler?.replacesElementRender?.(filter);
		(readsBackdrop ? backdropFilters : regularFilters).push(filter);
	}
	if (backdropFilters.length === 0) return null;

	const captureBounds = expandBounds(
		bounds,
		Math.max(
			filterRenderer.calculateExpansion(backdropFilters, bounds),
			filterRenderer.calculateExpansion(regularFilters, bounds),
		),
	);
	const keepsDocumentResolution =
		liveDensity !== null &&
		canKeepDocumentResolution(
			filterRenderer,
			[...backdropFilters, ...regularFilters],
			captureBounds,
			rasterScale,
		);
	// A chain that maps each pixel to itself gives the same picture on any grid.
	// It runs on the texels of the source, so its capture never outgrows it.
	const isPointwise =
		liveDensity !== null &&
		!keepsDocumentResolution &&
		croppedBakeReach(filterRenderer, backdropFilters, bounds) === 0;
	// At a high rasterization density a capture of the whole view would outgrow
	// the texture pool, so on screen the density follows the zoom.
	const captureScale = isPointwise
		? sourceZoom
		: keepsDocumentResolution
			? rasterScale
			: Math.min(rasterScale, liveDensity ?? rasterScale);
	const hasRasterFollower = regularFilters.some(
		({ processor }) =>
			classifyFilterHandler(filterRenderer.getHandler(processor)) === "raster",
	);
	return {
		element,
		bounds,
		patternBounds: expandBounds(
			bounds,
			findLargestExpansionMargin(
				[...backdropFilters, ...regularFilters],
				filterRenderer,
				bounds,
			),
		),
		backdropFilters,
		regularFilters,
		request: {
			bounds: captureBounds,
			blurSigma: Math.max(
				...backdropFilters.map(
					(filter) =>
						filterRenderer
							.getHandler(filter.processor)
							?.getBackdropBlurSigma?.(filter, captureScale) ?? 0,
				),
			),
			rasterScale: captureScale,
		},
		// Shared, it would span every element of that density, which has no bound
		// when the view is zoomed out.
		sharesCapture: !isPointwise && !keepsDocumentResolution,
		needsCaptureShape:
			hasRasterFollower ||
			backdropFilters.some(
				(filter) =>
					resolveRenderConfigure(
						filterRenderer.getHandler(filter.processor),
						filter,
					).needsMask,
			),
		needsTargetShape: !hasRasterFollower,
	};
}

/**
 * Picture beneath an element that is drawn inside surfaces: `base` with the
 * unfinished `layers` over it, outermost first. It has the texels of `base`.
 * Return the texture to the pool once the backdrop has been read, and call
 * `BackdropSnapshot.invalidate` before that.
 */
export function composeBackdropPicture(
	render: OngoingSceneRender,
	state: SceneRenderState,
	base: BackdropTarget,
	layers: readonly BackdropPictureLayer[],
): BackdropTarget {
	const { blitPipelines, bufferArena, bindGroupCache, texturePool } =
		render.resources;
	const { width, height, format } = base.texture;
	const texture = texturePool.acquireExact(
		width,
		height,
		format,
		1,
		getColorTextureUsage(),
		"Backdrop Picture",
	);
	render.encoder.copyTextureToTexture(
		{ texture: base.texture },
		{ texture },
		{ width, height },
	);
	const pass = beginOffscreenPass(
		render,
		state,
		texture,
		base.viewport,
		"load",
	);
	for (const layer of layers) {
		if (layer.coverage) {
			drawCoveringTexture(
				render,
				pass,
				layer.texture,
				layer.coverage,
				layer,
				layer.opacity,
			);
			continue;
		}
		blitTexture(
			blitPipelines,
			pass,
			bufferArena,
			bindGroupCache,
			layer.texture,
			layer.bounds,
			layer.opacity,
			layer.uvRect,
		);
	}
	pass.encoder.end();
	return { texture, viewport: base.viewport };
}

/**
 * Capture the backdrop of `plan` from `source`, and allocate the shapes that
 * the caller draws before `drawBackdropFilter`. `source` is `target` itself, or
 * the picture from `composeBackdropPicture` when `target` is a surface. Null
 * when the element lies outside `source`. No render pass may be open.
 */
export function captureBackdrop(
	render: OngoingSceneRender,
	snapshot: BackdropSnapshot,
	source: BackdropTarget,
	target: DrawTarget,
	plan: BackdropFilterPlan,
): BackdropCapture | null {
	const { encoder } = render;
	const { request } = plan;
	const region = plan.sharesCapture
		? snapshot.acquireRegion(encoder, source, request)
		: snapshot.acquireOwnRegion(encoder, source, request);
	if (!region) return null;
	const { actualBounds, texture } = region;
	return {
		region,
		captureShape: plan.needsCaptureShape
			? {
					texture: acquireShapeTexture(render, texture),
					viewport: {
						x: (actualBounds.minX + actualBounds.maxX) / 2,
						y: (actualBounds.minY + actualBounds.maxY) / 2,
						zoom: texture.width / actualBounds.width,
						rotation: 0,
					},
				}
			: null,
		targetShape: plan.needsTargetShape
			? {
					texture: acquireShapeTexture(render, target.texture),
					viewport: target.viewport,
				}
			: null,
	};
}

/**
 * Filter a captured backdrop and put it into `target` in place of what the
 * element covers there. Consumes `capture`, whose shapes are drawn by now. No
 * render pass may be open.
 *
 * `opacity` includes the opacity of the element. `source` is the target that
 * `capture` was taken from.
 */
export function drawBackdropFilter(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filterRenderer: FilterRenderer,
	snapshot: BackdropSnapshot,
	source: BackdropTarget,
	target: DrawTarget,
	plan: BackdropFilterPlan,
	capture: BackdropCapture,
	masks: readonly MaskChainSlot[],
	opacity: number,
): void {
	const { region, captureShape, targetShape } = capture;
	const coordinateSpace = createCoordinateSpace(plan, region);
	filterRenderer.applyFilters(
		render.encoder,
		render.resources.bufferArena,
		render.resources.texturePool,
		region.texture,
		plan.backdropFilters,
		{
			keptFor: getFilterTextureScope(render, plan.element.id),
			dpiScale: plan.request.rasterScale,
			coordinateSpace,
			maskTexture: captureShape?.texture,
			backdropBlur: region.sampleBlur,
		},
	);

	if (targetShape) {
		replaceBackdropInShape(
			render,
			state,
			target,
			region,
			targetShape.texture,
			masks,
			opacity,
		);
	} else if (captureShape) {
		drawFilteredPane(
			render,
			state,
			filterRenderer,
			target,
			plan,
			region,
			captureShape,
			coordinateSpace,
			masks,
			opacity,
		);
	}

	snapshot.releaseRegion(region);
	const { texturePool } = render.resources;
	if (targetShape) {
		texturePool.release(targetShape.texture);
		if (captureShape) texturePool.release(captureShape.texture);
	}

	// Only a capture of the target itself can serve a later read of the target.
	if (source.texture === target.texture) {
		snapshot.noteDraw(plan.request.bounds);
	} else {
		snapshot.invalidate();
	}
}

/**
 * Draw `texture` into `target`, whose pass is closed, and return the reopened
 * pass. Where `coverage` covers it, `texture` takes the place of what lies
 * beneath it, and it lies over the rest. `coverage` has the placement of
 * `texture`, and `masks` cut both. The caller keeps both textures.
 */
export function drawCoveringSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	texture: GPUTexture,
	coverage: GPUTexture,
	placement: Pick<SurfacePlacement, "bounds" | "uvRect">,
	masks: readonly MaskChainSlot[],
	opacity: number,
): RenderPass {
	const { texturePool } = render.resources;
	const isMasked = masks.length > 0;
	const drawn = isMasked
		? copyThroughMasks(render, state, texture, placement, masks)
		: texture;
	const drawnCoverage = isMasked
		? copyThroughMasks(render, state, coverage, placement, masks)
		: coverage;

	const targetCoverage = resolveTargetCoverage(render, state, target);
	if (targetCoverage) {
		const { blitPipelines, bufferArena, bindGroupCache } = render.resources;
		const coveragePass = reopenPass(render, state, {
			...target,
			texture: targetCoverage,
		});
		blitTexture(
			blitPipelines,
			coveragePass,
			bufferArena,
			bindGroupCache,
			drawnCoverage,
			placement.bounds,
			opacity,
			placement.uvRect,
		);
		coveragePass.encoder.end();
	}

	const pass = reopenPass(render, state, target);
	drawCoveringTexture(render, pass, drawn, drawnCoverage, placement, opacity);
	if (isMasked) {
		texturePool.release(drawn);
		texturePool.release(drawnCoverage);
	}
	return pass;
}

/** Copy of `texture` with `masks` multiplied in, on the same texels. */
export function copyThroughMasks(
	render: OngoingSceneRender,
	state: SceneRenderState,
	texture: GPUTexture,
	{ bounds, uvRect }: Pick<SurfacePlacement, "bounds" | "uvRect">,
	masks: readonly MaskChainSlot[],
): GPUTexture {
	const { blitPipelines, bufferArena, bindGroupCache, texturePool } =
		render.resources;
	const masked = texturePool.acquireExact(
		texture.width,
		texture.height,
		texture.format,
		1,
		getColorTextureUsage(),
		"Masked Backdrop",
	);
	const worldWidth = bounds.width / (uvRect.maxU - uvRect.minU);
	const worldHeight = bounds.height / (uvRect.maxV - uvRect.minV);
	const pass = beginOffscreenPass(
		render,
		state,
		masked,
		{
			x: bounds.minX + (0.5 - uvRect.minU) * worldWidth,
			y: bounds.maxY - (0.5 - uvRect.minV) * worldHeight,
			zoom: texture.width / worldWidth,
			rotation: 0,
		},
		TRANSPARENT_CLEAR,
	);
	blitWithMaskChain(
		blitPipelines,
		pass,
		bufferArena,
		bindGroupCache,
		texture,
		bounds,
		masks,
		1,
		uvRect,
	);
	pass.encoder.end();
	return masked;
}

/**
 * Identify everything drawn beneath `elementId` that overlaps `bounds`. Null
 * when the element changes from frame to frame or is not part of the scene, so
 * its result must not be kept.
 *
 * Document updates replace the objects they change, so a number per object
 * identifies its content.
 */
export function computeBackdropContentKey(
	planning: ScenePlanning,
	elementId: string,
	bounds: BoundingBox,
): string | null {
	if (planning.options?.transientElementIds?.has(elementId)) return null;
	const { document, plan, resources, canvasTargetCaches } = planning;
	const { imageTextures } = resources.elementPipelines;
	const entries: BackdropContentEntry[] = [];

	/** Returns whether `elementId` was reached. */
	const visit = (element: AnyArtObject): boolean => {
		if (element.id === elementId) return true;
		if (mayOverlap(plan, element.id, bounds)) {
			const resource =
				element.type === "image"
					? document.resources[element.resourceUid]
					: undefined;
			entries.push({
				kind: "element",
				elementId: element.id,
				// The key of a mixing stroke contains what lies beneath it, so a change
				// beneath a first stroke reaches a later one that does not overlap it.
				revision:
					canvasTargetCaches?.mixStrokes.entries.get(element.id)?.key ??
					resolveObjectRevision(element),
				imageState:
					element.type === "image"
						? resource
							? String(imageTextures.stateOf(resource, element.id))
							: "none"
						: undefined,
			});
		}
		return (getContainerChildIds(element) ?? []).some((childId) => {
			const child = plan.transient.elementsMap.get(childId);
			return child !== undefined && visit(child);
		});
	};

	for (const { layer, nodes } of listLayersWithNodes(plan)) {
		const { layerId, opacity, blendMode } = layer;
		entries.push({ kind: "layer", layerId, opacity, blendMode });
		for (const node of nodes) {
			const element = getNodeElement(plan, node);
			if (element && visit(element)) {
				return buildBackdropContentKey(
					elementId,
					entries,
					resolveObjectRevision(document.artboards),
				);
			}
		}
	}
	return null;
}

// Helpers

/** Draw `texture` into `pass` in place of what `coverage` covers there. */
function drawCoveringTexture(
	render: OngoingSceneRender,
	pass: RenderPass,
	texture: GPUTexture,
	coverage: GPUTexture,
	{ bounds, uvRect }: Pick<SurfacePlacement, "bounds" | "uvRect">,
	opacity: number,
): void {
	const { blitPipelines, bufferArena, bindGroupCache } = render.resources;
	punchGlassCoverage(
		blitPipelines,
		pass,
		bufferArena,
		bindGroupCache,
		texture,
		coverage,
		bounds,
		opacity,
		uvRect,
	);
	blitTexture(
		blitPipelines,
		pass,
		bufferArena,
		bindGroupCache,
		texture,
		bounds,
		opacity,
		uvRect,
	);
}

/**
 * Texture that gathers what effects in the surface `target` cover, or null
 * when `target` is no surface over a known picture. It starts out transparent.
 */
function resolveTargetCoverage(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
): GPUTexture | null {
	const { effectBackdrop } = target;
	if (!effectBackdrop || effectBackdrop === "self") return null;
	if (effectBackdrop.coverage) return effectBackdrop.coverage;
	const coverage = acquireShapeTexture(render, target.texture);
	beginOffscreenPass(
		render,
		state,
		coverage,
		target.viewport,
		TRANSPARENT_CLEAR,
	).encoder.end();
	effectBackdrop.coverage = coverage;
	return coverage;
}

/** Put the filtered backdrop into `target` wherever `shape` covers it. */
function replaceBackdropInShape(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	region: BackdropRegion,
	shape: GPUTexture,
	masks: readonly MaskChainSlot[],
	opacity: number,
): void {
	const { blitPipelines, bufferArena } = render.resources;
	const backdropBindGroup = createMaskedBlitBindGroup(
		render,
		region.texture,
		shape,
		region.actualBounds,
		opacity,
	);
	const maskBindGroup = buildMaskChainBindGroup(
		blitPipelines,
		bufferArena,
		masks,
	);

	// The first draw removes what the shape covers, and the second one adds the
	// filtered backdrop. Drawn over it instead, the sharp backdrop would show
	// through wherever the filter made it translucent.
	const pass = reopenPass(render, state, target);
	drawMaskedBlit(
		pass,
		blitPipelines.blitBackdropPunch,
		backdropBindGroup,
		maskBindGroup,
	);
	drawMaskedBlit(
		pass,
		blitPipelines.blitBackdropWithMask,
		backdropBindGroup,
		maskBindGroup,
	);
	pass.encoder.end();

	const targetCoverage = resolveTargetCoverage(render, state, target);
	if (!targetCoverage) return;
	const coveragePass = reopenPass(render, state, {
		...target,
		texture: targetCoverage,
	});
	drawMaskedBlit(
		coveragePass,
		blitPipelines.blitBackdropCoverage,
		backdropBindGroup,
		maskBindGroup,
	);
	coveragePass.encoder.end();
}

/**
 * Cut the filtered backdrop to the element's shape, run the filters that follow
 * on that picture, and draw it. A shadow or a blur may reach past the shape,
 * where the picture lies over the backdrop instead of replacing it. Releases
 * `shape`.
 */
function drawFilteredPane(
	render: OngoingSceneRender,
	state: SceneRenderState,
	filterRenderer: FilterRenderer,
	target: DrawTarget,
	{ element, regularFilters, request }: BackdropFilterPlan,
	{ texture: backdrop, actualBounds }: BackdropRegion,
	shape: BackdropTarget,
	coordinateSpace: FilterCoordinateSpace,
	masks: readonly MaskChainSlot[],
	opacity: number,
): void {
	const { blitPipelines, sharedLayouts, texturePool } = render.resources;
	const pane = texturePool.acquireExact(
		backdrop.width,
		backdrop.height,
		backdrop.format,
		1,
		getColorTextureUsage(),
		"Backdrop Pane",
	);
	const cutPass = beginOffscreenPass(
		render,
		state,
		pane,
		shape.viewport,
		TRANSPARENT_CLEAR,
	);
	drawMaskedBlit(
		cutPass,
		blitPipelines.blitWithMask,
		createMaskedBlitBindGroup(render, backdrop, shape.texture, actualBounds, 1),
		sharedLayouts.dummyMaskBindGroup,
	);
	cutPass.encoder.end();
	filterRenderer.applyFilters(
		render.encoder,
		render.resources.bufferArena,
		render.resources.texturePool,
		pane,
		regularFilters,
		{
			keptFor: getFilterTextureScope(render, element.id),
			dpiScale: request.rasterScale,
			coordinateSpace,
		},
	);

	// The masks clip the filtered picture with everything it spreads. The shape
	// takes the same masks, so it removes no more than the picture replaces.
	drawCoveringSurface(
		render,
		state,
		target,
		pane,
		shape.texture,
		{ bounds: actualBounds, uvRect: FULL_BLIT_UV_RECT },
		masks,
		opacity,
	).encoder.end();
	texturePool.release(pane);
	texturePool.release(shape.texture);
}

function acquireShapeTexture(
	{ resources }: OngoingSceneRender,
	{ width, height }: GPUTexture,
): GPUTexture {
	return resources.texturePool.acquireExact(
		width,
		height,
		resources.canvasFormat,
		1,
		getColorTextureUsage(),
		"Backdrop Shape",
	);
}

/**
 * Place the captured part against the region of the patterns, so that a filter
 * keeps its pattern in place while the capture is cut by the view.
 */
function createCoordinateSpace(
	{ bounds, patternBounds: region }: BackdropFilterPlan,
	{ actualBounds }: BackdropRegion,
): FilterCoordinateSpace {
	return {
		worldSize: { width: region.width, height: region.height },
		sourceOffset: {
			x: actualBounds.minX - region.minX,
			y: region.maxY - actualBounds.maxY,
		},
		elementRect: {
			x: bounds.minX - region.minX,
			y: region.maxY - bounds.maxY,
			width: bounds.width,
			height: bounds.height,
		},
	};
}

/** Uniforms and textures that the masked blit pipelines share. */
function createMaskedBlitBindGroup(
	{ resources }: OngoingSceneRender,
	texture: GPUTexture,
	mask: GPUTexture,
	bounds: BoundingBox,
	opacity: number,
): GPUBindGroup {
	const { device, blitPipelines, sharedLayouts, bufferArena } = resources;
	const f = _maskedBlitScratch;
	f.fill(0);
	f[0] = bounds.minX;
	f[1] = bounds.minY;
	f[2] = bounds.maxX;
	f[3] = bounds.maxY;
	f[4] = opacity;
	f[10] = 1;
	f[11] = 1;
	const slot = bufferArena.writeUniform(f);
	return resources.bindGroupCache.getOrCreate2(
		slot.slotIndex,
		slot.buffer,
		texture,
		mask,
		() =>
			device.createBindGroup({
				label: "Backdrop Blit BindGroup",
				layout: blitPipelines.blitWithMaskLayout,
				entries: [
					{ binding: 0, resource: { buffer: slot.buffer } },
					{ binding: 1, resource: sharedLayouts.linearSampler },
					{ binding: 2, resource: texture.createView() },
					{ binding: 3, resource: mask.createView() },
				],
			}),
	);
}

function drawMaskedBlit(
	{ encoder, viewportUniform }: RenderPass,
	pipeline: GPURenderPipeline,
	textures: GPUBindGroup,
	masks: GPUBindGroup,
): void {
	encoder.setPipeline(pipeline);
	encoder.setBindGroup(0, viewportUniform.bindGroup);
	encoder.setBindGroup(1, textures);
	encoder.setBindGroup(2, masks);
	encoder.draw(6);
}

/** Whether the element may paint into `bounds`. An element without a node of
 *  its own has no known bounds and always counts. */
function mayOverlap(
	plan: ScenePlan,
	elementId: string,
	bounds: BoundingBox,
): boolean {
	const nodeIndex = findNodeById(plan, elementId)?.nodeIndex;
	if (nodeIndex === undefined) return true;
	const { expandedWorldBoundsByNode, baseNodeIndex } = selectNodeTable(
		plan,
		nodeIndex,
	);
	const offset = (nodeIndex - baseNodeIndex) * 4;
	return !(
		expandedWorldBoundsByNode[offset] > bounds.maxX ||
		expandedWorldBoundsByNode[offset + 1] > bounds.maxY ||
		expandedWorldBoundsByNode[offset + 2] < bounds.minX ||
		expandedWorldBoundsByNode[offset + 3] < bounds.minY
	);
}

/** Read when called: the module also loads where WebGPU globals are missing. */
function getColorTextureUsage(): GPUTextureUsageFlags {
	return (
		GPUTextureUsage.RENDER_ATTACHMENT |
		GPUTextureUsage.TEXTURE_BINDING |
		GPUTextureUsage.COPY_SRC |
		GPUTextureUsage.COPY_DST
	);
}

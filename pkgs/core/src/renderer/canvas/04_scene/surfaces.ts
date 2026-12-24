import type {
	BlendMode,
	BoundingBox,
	CompositionMode,
	Viewport,
} from "../../../schema";
import {
	getVisibleWorldBounds,
	screenToWorld,
	worldToScreen,
} from "../../../utils/geometry/space/coordinates";
import { RENDER_SAMPLE_COUNT } from "../../PipelineFactory";
import type { RenderPass, TexelRect } from "../00_gpu/RenderPass";
import {
	type BlitUVRect,
	createFrameTextureRef,
	createRenderSurface,
	FULL_BLIT_UV_RECT,
	type RenderSurface,
	releaseRenderSurface,
} from "../00_gpu/RenderSurface";
import { quantizeSize } from "../00_gpu/TexturePool";
import {
	blendSurface,
	blitQuad,
	blitRenderSurface,
	blitWithMaskChain,
	type MaskChainSlot,
} from "../02_primitives/blit";
import { drawCoveringSurface } from "./drawBackdropFilter";
import {
	type BakeTarget,
	beginOffscreenPass,
	clearPending,
	type DrawTarget,
	isUndrawn,
	type OngoingSceneRender,
	reopenPass,
	type SceneRenderState,
	suspendPass,
	TRANSPARENT_CLEAR,
} from "./ongoingSceneRender";

export interface OpenSurface {
	readonly target: DrawTarget;
	readonly pass: RenderPass;
	readonly bounds: BoundingBox;
	readonly uvRect: BlitUVRect;
	readonly contentRect: TexelRect;
}

/** Texture size of a surface, and what it shows. */
export interface SurfacePlan {
	readonly width: number;
	readonly height: number;
	readonly viewport: Viewport;
	readonly bounds: BoundingBox;
	readonly uvRect: BlitUVRect;
	/** Texels that show `bounds`. */
	readonly contentRect: TexelRect;
}

type SurfaceParent = Pick<BakeTarget, "texture" | "viewport">;

/** World area and texel size of a surface on the texel grid of its parent. */
interface SurfaceArea {
	readonly bounds: BoundingBox;
	readonly width: number;
	readonly height: number;
}

/** A drawn surface, and where it takes the place of what lies beneath it. */
export type FinishedSurface = RenderSurface & {
	readonly backdropCoverage?: GPUTexture | null;
};

export interface SurfaceComposite {
	readonly opacity: number;
	readonly blendMode: BlendMode;
	readonly compositionMode: CompositionMode;
	readonly masks: readonly MaskChainSlot[];
}

/** Rounding error that must not push a texel edge onto the next texel. */
const TEXEL_EPSILON = 1e-6;
export const SURFACE_CONTENT = {
	role: "color",
	alphaMode: "premultiplied",
	opacityState: "intrinsic",
} as const;

/**
 * Open the transparent surface that `planSurface` returned for `parent`. When
 * its content `seesBackdrop`, what `parent` shows is copied into another texture
 * first, for the blends inside the surface. `parent` may only be null when
 * nothing in the surface reads what lies beneath. `opacity` is the
 * one that the surface will be composited with.
 */
export function openSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	parent: DrawTarget | null,
	plan: SurfacePlan,
	seesBackdrop: boolean,
	opacity: number,
): OpenSurface {
	const { width, height, viewport, bounds, uvRect, contentRect } = plan;
	const texture = render.resources.texturePool.acquire(
		width,
		height,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Surface",
	);
	const parentBackdrop =
		seesBackdrop && parent
			? projectParentBackdrop(render, state, parent, texture, viewport)
			: null;
	const pass = beginOffscreenPass(
		render,
		state,
		texture,
		viewport,
		TRANSPARENT_CLEAR,
	);
	return {
		target: {
			texture,
			viewport,
			parentBackdrop,
			scissor: null,
			effectBackdrop: parent?.effectBackdrop && {
				parent,
				bounds,
				uvRect,
				opacity,
				coverage: null,
			},
		},
		pass,
		bounds,
		uvRect,
		contentRect,
	};
}

/** Plan a surface that is drawn onto `parent` right away. */
export function planVisibleSurface(
	{ resources }: OngoingSceneRender,
	parent: DrawTarget,
	bounds: BoundingBox,
): SurfacePlan | null {
	return planSurface(
		parent,
		bounds,
		resources.device.limits.maxTextureDimension2D,
	);
}

/** Open a surface that is drawn onto `parent` right away. Null when `parent`
 *  shows nothing of `bounds`. */
export function openVisibleSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	parent: DrawTarget,
	bounds: BoundingBox | null,
	seesBackdrop: boolean,
	opacity: number,
): OpenSurface | null {
	const plan = bounds && planVisibleSurface(render, parent, bounds);
	return (
		plan && openSurface(render, state, parent, plan, seesBackdrop, opacity)
	);
}

/** The part of `bounds` that `parent` shows, on the texels of an unrotated
 *  `parent`. Null when it shows nothing of them. */
export function computeSurfaceArea(
	parent: SurfaceParent,
	bounds: BoundingBox,
	maxSide: number,
): SurfaceArea | null {
	const visible = intersectBounds(bounds, getVisibleBounds(parent));
	if (!visible) return null;
	const { zoom, rotation } = parent.viewport;
	const covered =
		rotation === 0 ? snapBoundsToTexels(visible, parent) : visible;
	const computeTexels = (size: number) =>
		Math.min(Math.max(1, Math.ceil(size * zoom - TEXEL_EPSILON)), maxSide);
	return {
		bounds: covered,
		width: computeTexels(covered.width),
		height: computeTexels(covered.height),
	};
}

/**
 * Plan a surface for the part of `bounds` that `parent` shows. Its texels land
 * one to one on the texels of `parent` unless the view is rotated. Null when
 * `parent` shows nothing of them.
 */
export function planSurface(
	parent: SurfaceParent,
	bounds: BoundingBox,
	maxSide: number,
): SurfacePlan | null {
	const area = computeSurfaceArea(parent, bounds, maxSide);
	if (!area) return null;
	const { bounds: covered, width: contentWidth, height: contentHeight } = area;
	const textureWidth = quantizeSize(contentWidth);
	const textureHeight = quantizeSize(contentHeight);
	// The composite shader reads the centre of the texture, so the margin
	// that the pool leaves must be the same whole number of texels on both
	// sides. An odd margin gives one texel to the content.
	const width = contentWidth + ((textureWidth - contentWidth) % 2);
	const height = contentHeight + ((textureHeight - contentHeight) % 2);
	const zoom = Math.min(
		parent.viewport.zoom,
		width / covered.width,
		height / covered.height,
	);
	const worldWidth = width / zoom;
	const worldHeight = height / zoom;
	return {
		width: textureWidth,
		height: textureHeight,
		viewport: {
			x: covered.minX + worldWidth / 2,
			y: covered.maxY - worldHeight / 2,
			zoom,
			rotation: 0,
		},
		bounds: {
			minX: covered.minX,
			minY: covered.maxY - worldHeight,
			maxX: covered.minX + worldWidth,
			maxY: covered.maxY,
			width: worldWidth,
			height: worldHeight,
		},
		uvRect: computeCenteredPoolUvRect(
			width,
			height,
			textureWidth,
			textureHeight,
		),
		contentRect: {
			x: (textureWidth - width) / 2,
			y: (textureHeight - height) / 2,
			width,
			height,
		},
	};
}

/** Copy what `parent` shows beneath a surface into the surface's texel space.
 *  Null when it shows nothing yet. */
function projectParentBackdrop(
	render: OngoingSceneRender,
	state: SceneRenderState,
	parent: DrawTarget,
	surfaceTexture: GPUTexture,
	surfaceViewport: Viewport,
): GPUTexture | null {
	const pictures = parent.parentBackdrop ? [parent.parentBackdrop] : [];
	if (!isUndrawn(state, parent.texture)) {
		clearPending(render, state, parent.texture);
		pictures.push(parent.texture);
	}
	if (pictures.length === 0) return null;
	const backdrop = render.resources.texturePool.acquire(
		surfaceTexture.width,
		surfaceTexture.height,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
		"Parent Backdrop",
	);
	const pass = beginOffscreenPass(
		render,
		state,
		backdrop,
		surfaceViewport,
		TRANSPARENT_CLEAR,
	);
	const { width, height } = parent.texture;
	const corner = (x: number, y: number) =>
		screenToWorld(x, y, parent.viewport, width, height);
	const quad = [
		corner(0, 0),
		corner(width, 0),
		corner(width, height),
		corner(0, height),
	] as const;
	for (const texture of pictures) {
		blitQuad(
			render.resources.blitPipelines,
			pass,
			render.resources.bufferArena,
			render.resources.bindGroupCache,
			texture,
			quad,
		);
	}
	pass.encoder.end();
	return backdrop;
}

export function finishSurface(
	render: OngoingSceneRender,
	opened: OpenSurface,
): FinishedSurface {
	const { texture, parentBackdrop } = opened.target;
	if (parentBackdrop) render.resources.texturePool.release(parentBackdrop);
	return {
		...createRenderSurface(
			createFrameTextureRef(texture, (released) =>
				render.resources.texturePool.release(released),
			),
			{ kind: "world-aabb", bounds: opened.bounds, uvRect: opened.uvRect },
			SURFACE_CONTENT,
		),
		backdropCoverage: getBackdropCoverage(opened.target),
	};
}

/** Where effects drawn into `target` took the place of what lies beneath it. */
export function getBackdropCoverage({
	effectBackdrop,
}: DrawTarget): GPUTexture | null {
	return effectBackdrop && effectBackdrop !== "self"
		? effectBackdrop.coverage
		: null;
}

/**
 * Composite `surface` into `target`, whose pass is closed, release it, and
 * return the reopened pass.
 */
export function compositeSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	surface: FinishedSurface,
	composite: SurfaceComposite,
): RenderPass {
	const { backdropCoverage } = surface;
	if (!readsBackdrop(composite)) {
		if (backdropCoverage) {
			const pass = drawCoveringSurface(
				render,
				state,
				target,
				surface.texture.texture,
				backdropCoverage,
				surface.placement,
				composite.masks,
				composite.opacity,
			);
			releaseRenderSurface(surface);
			render.resources.texturePool.release(backdropCoverage);
			return pass;
		}
		const pass = reopenPass(render, state, target);
		drawSurface(render, pass, surface, composite);
		releaseRenderSurface(surface);
		return pass;
	}

	const source =
		composite.masks.length > 0
			? multiplyMasks(render, state, surface, composite.masks)
			: surface;
	const { bounds, uvRect } = source.placement;
	const backdrop = copyBackdrop(render, state, target, bounds);
	const pass = reopenPass(render, state, target);
	blendSurface(
		render.resources.blitPipelines,
		pass,
		render.resources.bufferArena,
		render.resources.bindGroupCache,
		{
			sourceTexture: source.texture.texture,
			backdropTexture: backdrop,
			parentBackdropTexture: target.parentBackdrop,
			bounds,
			uvRect,
			blendMode: composite.blendMode,
			compositionMode: composite.compositionMode,
			opacity: composite.opacity,
		},
	);
	render.resources.texturePool.release(backdrop);
	render.resources.texturePool.release(backdropCoverage);
	releaseRenderSurface(source);
	return pass;
}

/** Draw a finished surface into `target` and release it. `pass` stays open when
 *  neither the composite nor a backdrop effect inside the surface reads what lies
 *  beneath it. */
export function drawFinishedSurface(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	pass: RenderPass,
	surface: FinishedSurface,
	composite: SurfaceComposite,
): RenderPass {
	if (readsBackdrop(composite) || surface.backdropCoverage) {
		suspendPass(render, pass);
		return compositeSurface(render, state, target, surface, composite);
	}
	render.resources.brushRenderer.ribbons.flush();
	drawSurface(render, pass, surface, composite);
	releaseRenderSurface(surface);
	return pass;
}

export function drawSurface(
	render: OngoingSceneRender,
	pass: RenderPass,
	surface: RenderSurface,
	{ opacity, masks }: SurfaceComposite,
): void {
	if (masks.length === 0) {
		blitRenderSurface(
			render.resources.blitPipelines,
			pass,
			render.resources.bufferArena,
			render.resources.bindGroupCache,
			surface,
			opacity,
		);
		return;
	}
	blitWithMaskChain(
		render.resources.blitPipelines,
		pass,
		render.resources.bufferArena,
		render.resources.bindGroupCache,
		surface.texture.texture,
		surface.placement.bounds,
		masks,
		opacity,
		surface.placement.uvRect,
	);
}

/** Multiply `masks` into a copy of `surface`, and release `surface`. */
function multiplyMasks(
	render: OngoingSceneRender,
	state: SceneRenderState,
	surface: RenderSurface,
	masks: readonly MaskChainSlot[],
): RenderSurface {
	const { bounds, uvRect } = surface.placement;
	const source = surface.texture.texture;
	const masked = render.resources.texturePool.acquire(
		source.width,
		source.height,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
		"Masked Surface",
	);
	const zoom =
		((uvRect.maxU - uvRect.minU) * source.width) / Math.max(bounds.width, 1e-9);
	const pass = beginOffscreenPass(
		render,
		state,
		masked,
		{
			x: (bounds.minX + bounds.maxX) / 2,
			y: (bounds.minY + bounds.maxY) / 2,
			zoom,
			rotation: 0,
		},
		TRANSPARENT_CLEAR,
	);
	drawSurface(render, pass, surface, {
		opacity: 1,
		blendMode: "normal",
		compositionMode: "normal",
		masks,
	});
	pass.encoder.end();
	releaseRenderSurface(surface);
	return createRenderSurface(
		createFrameTextureRef(masked, (released) =>
			render.resources.texturePool.release(released),
		),
		{ kind: "world-aabb", bounds, uvRect },
		SURFACE_CONTENT,
	);
}

/** Copy the texels of `target` under `bounds` to the same texel position. Null
 *  when nothing was drawn into it yet. */
function copyBackdrop(
	render: OngoingSceneRender,
	state: SceneRenderState,
	target: DrawTarget,
	bounds: BoundingBox,
): GPUTexture | null {
	const { texture } = target;
	if (isUndrawn(state, texture)) return null;
	clearPending(render, state, texture);
	const copy = render.resources.texturePool.acquireExact(
		texture.width,
		texture.height,
		render.resources.canvasFormat,
		1,
		GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_DST |
			GPUTextureUsage.RENDER_ATTACHMENT,
		"Blend Backdrop",
	);
	const rect = computeCoveredTexels(target, bounds);
	if (rect.width > 0 && rect.height > 0) {
		const origin = { x: rect.x, y: rect.y };
		render.encoder.copyTextureToTexture(
			{ texture, origin },
			{ texture: copy, origin },
			{ width: rect.width, height: rect.height },
		);
	}
	return copy;
}

/**
 * Draw target for `rect` of `texture`. `viewport` frames `rect` alone. The
 * returned one spans the whole texture and puts the same world point there.
 */
export function createRectTarget(
	texture: GPUTexture,
	rect: TexelRect,
	viewport: Viewport,
): DrawTarget {
	const { zoom } = viewport;
	return {
		texture,
		viewport: {
			...viewport,
			x: viewport.x + (texture.width / 2 - (rect.x + rect.width / 2)) / zoom,
			y: viewport.y - (texture.height / 2 - (rect.y + rect.height / 2)) / zoom,
		},
		parentBackdrop: null,
		scissor: rect,
	};
}

export function getVisibleBounds({
	texture,
	viewport,
}: Pick<BakeTarget, "texture" | "viewport">): BoundingBox {
	const visible = getVisibleWorldBounds(
		viewport,
		texture.width,
		texture.height,
	);
	return {
		minX: visible.left,
		minY: visible.bottom,
		maxX: visible.right,
		maxY: visible.top,
		width: visible.width,
		height: visible.height,
	};
}

export function computeCenteredPoolUvRect(
	usedWidth: number,
	usedHeight: number,
	textureWidth: number,
	textureHeight: number,
): BlitUVRect {
	if (
		RENDER_SAMPLE_COUNT >= 1 &&
		usedWidth >= textureWidth &&
		usedHeight >= textureHeight
	) {
		return FULL_BLIT_UV_RECT;
	}
	const uHalf = usedWidth / (2 * textureWidth);
	const vHalf = usedHeight / (2 * textureHeight);
	return {
		minU: 0.5 - uHalf,
		minV: 0.5 - vHalf,
		maxU: 0.5 + uHalf,
		maxV: 0.5 + vHalf,
	};
}

export function readsBackdrop({
	blendMode,
	compositionMode,
}: SurfaceComposite): boolean {
	return blendMode !== "normal" || compositionMode !== "normal";
}

function intersectBounds(a: BoundingBox, b: BoundingBox): BoundingBox | null {
	const minX = Math.max(a.minX, b.minX);
	const minY = Math.max(a.minY, b.minY);
	const maxX = Math.min(a.maxX, b.maxX);
	const maxY = Math.min(a.maxY, b.maxY);
	if (maxX <= minX || maxY <= minY) return null;
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Grow `bounds` to whole texels of an unrotated `target`. */
function snapBoundsToTexels(
	bounds: BoundingBox,
	{ texture, viewport }: SurfaceParent,
): BoundingBox {
	const { width, height } = texture;
	const topLeft = worldToScreen(
		bounds.minX,
		bounds.maxY,
		viewport,
		width,
		height,
	);
	const bottomRight = worldToScreen(
		bounds.maxX,
		bounds.minY,
		viewport,
		width,
		height,
	);
	const min = screenToWorld(
		Math.floor(topLeft.x + TEXEL_EPSILON),
		Math.ceil(bottomRight.y - TEXEL_EPSILON),
		viewport,
		width,
		height,
	);
	const max = screenToWorld(
		Math.ceil(bottomRight.x - TEXEL_EPSILON),
		Math.floor(topLeft.y + TEXEL_EPSILON),
		viewport,
		width,
		height,
	);
	return {
		minX: min.x,
		minY: min.y,
		maxX: max.x,
		maxY: max.y,
		width: max.x - min.x,
		height: max.y - min.y,
	};
}

/** Texels of `target` under `bounds`, with one texel of slack for sampling. */
function computeCoveredTexels(
	{ texture, viewport }: DrawTarget,
	bounds: BoundingBox,
): TexelRect {
	const { width, height } = texture;
	if (viewport.rotation !== 0) return { x: 0, y: 0, width, height };
	const topLeft = worldToScreen(
		bounds.minX,
		bounds.maxY,
		viewport,
		width,
		height,
	);
	const bottomRight = worldToScreen(
		bounds.maxX,
		bounds.minY,
		viewport,
		width,
		height,
	);
	const x = Math.max(0, Math.floor(topLeft.x) - 1);
	const y = Math.max(0, Math.floor(topLeft.y) - 1);
	return {
		x,
		y,
		width: Math.min(width, Math.ceil(bottomRight.x) + 1) - x,
		height: Math.min(height, Math.ceil(bottomRight.y) + 1) - y,
	};
}

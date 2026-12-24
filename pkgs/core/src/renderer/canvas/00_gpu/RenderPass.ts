import type { BoundingBox, Viewport } from "../../../schema";
import { getVisibleWorldBounds } from "../../../utils/geometry/space/coordinates";

export interface TexelRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface ViewportUniform {
	readonly slotIndex: number;
	readonly buffer: GPUBuffer;
	readonly bindGroup: GPUBindGroup;
	readonly viewport: Viewport;
	readonly width: number;
	readonly height: number;
}

/** An open pass whose viewport uniform is bound at `@group(0)`. */
export interface RenderPass {
	readonly encoder: GPURenderPassEncoder;
	readonly viewportUniform: ViewportUniform;
	/** Transforms of the elements. It is not bound yet, because the pipelines
	 *  expect it at different groups or not at all. */
	readonly transformsBindGroup: GPUBindGroup;
	readonly targetFormat: GPUTextureFormat;
	readonly cullBounds: BoundingBox | null;
	readonly clampRegion: BoundingBox | null;
	readonly densityCeiling: number;
	readonly scissor: TexelRect | null;
}

/** A pass that begins on the GPU at the first use of its `encoder`. */
export interface DeferredRenderPass extends RenderPass {
	readonly hasBegun: boolean;
}

export interface CreateRenderPassOptions {
	readonly encoder: GPURenderPassEncoder;
	readonly viewportUniform: ViewportUniform;
	readonly transformsBindGroup: GPUBindGroup;
	readonly targetFormat: GPUTextureFormat;
	readonly cullBounds?: BoundingBox | null;
	readonly clampRegion?: BoundingBox | null;
	readonly densityCeiling?: number;
	readonly scissor?: TexelRect | null;
}

/**
 * Bind `@group(0)` viewport uniforms (and optional scissor rect) on an open
 * GPURenderPassEncoder and return the immutable RenderPass value.
 *
 * Passing `cullBounds: null` or `clampRegion: null` explicitly disables
 * culling / clamping; omitting them (`undefined`) defaults to the visible
 * world AABB of `viewportUniform`.
 */
export function bindRenderPass(options: CreateRenderPassOptions): RenderPass {
	const { encoder } = options;
	const settings = resolvePassSettings(options);
	bindPassSettings(encoder, settings);
	return { encoder, ...settings };
}

/**
 * Like `bindRenderPass`, for a pass that `begin` opens at the first use of its
 * encoder. A surface whose first child is drawn elsewhere then needs no empty
 * pass. No other pass may be open at that moment.
 */
export function deferRenderPass(
	begin: () => GPURenderPassEncoder,
	options: Omit<CreateRenderPassOptions, "encoder">,
): DeferredRenderPass {
	const settings = resolvePassSettings(options);
	let encoder: GPURenderPassEncoder | null = null;
	return {
		...settings,
		get encoder() {
			if (!encoder) {
				encoder = begin();
				bindPassSettings(encoder, settings);
			}
			return encoder;
		},
		get hasBegun() {
			return encoder !== null;
		},
	};
}

function bindPassSettings(
	encoder: GPURenderPassEncoder,
	{ viewportUniform, scissor }: Omit<RenderPass, "encoder">,
): void {
	encoder.setBindGroup(0, viewportUniform.bindGroup);
	if (scissor) {
		encoder.setScissorRect(scissor.x, scissor.y, scissor.width, scissor.height);
	}
}

function resolvePassSettings(
	options: Omit<CreateRenderPassOptions, "encoder">,
): Omit<RenderPass, "encoder"> {
	const {
		viewportUniform,
		transformsBindGroup,
		targetFormat,
		scissor = null,
	} = options;
	const visible = getVisibleWorldBounds(
		viewportUniform.viewport,
		viewportUniform.width,
		viewportUniform.height,
	);
	const defaultBounds: BoundingBox = {
		minX: visible.left,
		minY: visible.bottom,
		maxX: visible.right,
		maxY: visible.top,
		width: visible.width,
		height: visible.height,
	};
	const cullBounds =
		options.cullBounds !== undefined ? options.cullBounds : defaultBounds;
	const clampRegion =
		options.clampRegion !== undefined ? options.clampRegion : defaultBounds;

	return {
		viewportUniform,
		transformsBindGroup,
		targetFormat,
		cullBounds,
		clampRegion,
		densityCeiling: options.densityCeiling ?? viewportUniform.viewport.zoom,
		scissor,
	};
}

/**
 * Construct an unrotated offscreen Viewport anchored at the top-left corner
 * `(bounds.minX, bounds.maxY)` of `bounds` so texel `(0, 0)` maps to
 * `(bounds.minX, bounds.maxY)` across a `[width, height]` texture at `density`
 * texels per world unit (when `width > ceil(bounds.width * density)` due to
 * pool quantization, extra padding falls to the right and bottom).
 */
export function createBoundsViewport(
	bounds: BoundingBox,
	width: number,
	height: number,
	density?: number,
): Viewport {
	const resolvedZoom =
		density ??
		(bounds.width > 0
			? width / bounds.width
			: bounds.height > 0
				? height / bounds.height
				: 1);
	return {
		x: bounds.minX + width / (2 * resolvedZoom),
		y: bounds.maxY - height / (2 * resolvedZoom),
		zoom: resolvedZoom,
		rotation: 0,
	};
}

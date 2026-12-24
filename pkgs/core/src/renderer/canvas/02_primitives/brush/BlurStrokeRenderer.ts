import type { StructuredView } from "webgpu-utils";
import { readStoredBrushSize } from "../../../../brush/access";
import type {
	AnyArtObject,
	BoundingBox,
	BrushSettings,
	Path,
	StrokeAppearance,
} from "../../../../schema";
import { expandBounds } from "../../../../utils/geometry/primitives/box";
import { compileShaderModule } from "../../../../utils/wgpu-utils";
import type { GPUTimingProfiler } from "../../../GPUTimingProfiler";
import { createFullscreenPipeline } from "../../../PipelineFactory";
import type { BufferArena } from "../../00_gpu/BufferArena";
import {
	createBorrowedTextureRef,
	createRenderSurface,
} from "../../00_gpu/RenderSurface";
import type { TexturePool } from "../../00_gpu/TexturePool";
import type { TransformTable } from "../../01_caches/TransformTable";
import type {
	BackdropBlurLevels,
	BackdropEffectLayer,
	BackdropRegion,
	BackdropRequest,
	BackdropSnapshot,
	BackdropTarget,
} from "../BackdropSnapshot";
import {
	type BrushRenderer,
	findStrokeAppearance,
	type ResolvedStrokeAppearance,
} from "./BrushRenderer";
import { BLUR_STROKE_SHADER } from "./blurStroke.wgsl";
import type { DocumentStamps } from "./DabRenderer";
import { computeStrokeRaster, createStrokeViewport } from "./strokeRaster";

export interface BlurStrokeRendererOptions {
	readonly device: GPUDevice;
	readonly canvasFormat: GPUTextureFormat;
	readonly texturePool: TexturePool;
	readonly bufferArena: BufferArena;
	readonly snapshot: BackdropSnapshot;
	/** Draws the dabs. */
	readonly brushRenderer: BrushRenderer;
}

export type BlurStrokeRequest = BackdropRequest & {
	readonly rasterScale: number;
};

/** The blur kernel is cut off at this many sigmas. */
const BLUR_KERNEL_SIGMAS = 3;
const DEFAULT_BRUSH_SIZE = 10;

/**
 * Draws strokes that blur what lies beneath them. The dabs only give the
 * coverage. The picture is the blurred backdrop, cut to that coverage.
 */
export class BlurStrokeRenderer {
	private readonly device: GPUDevice;
	private readonly canvasFormat: GPUTextureFormat;
	private readonly texturePool: TexturePool;
	private readonly bufferArena: BufferArena;
	private readonly snapshot: BackdropSnapshot;
	private readonly brushRenderer: BrushRenderer;
	private readonly layout: GPUBindGroupLayout;
	private readonly pipeline: GPURenderPipeline;
	private readonly sampler: GPUSampler;
	private readonly uniforms: StructuredView;
	/** Returned to the pool when the frame ends. */
	private frameTextures: GPUTexture[] = [];

	public constructor(options: BlurStrokeRendererOptions) {
		const { device } = options;
		this.device = device;
		this.canvasFormat = options.canvasFormat;
		this.texturePool = options.texturePool;
		this.bufferArena = options.bufferArena;
		this.snapshot = options.snapshot;
		this.brushRenderer = options.brushRenderer;

		const { module, uniformViews } = compileShaderModule(device, {
			label: "Blur Stroke Shader",
			code: BLUR_STROKE_SHADER,
		});
		this.uniforms = uniformViews.u;
		this.layout = device.createBindGroupLayout({
			label: "Blur Stroke BindGroupLayout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 3,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
				{
					binding: 4,
					visibility: GPUShaderStage.FRAGMENT,
					sampler: { type: "filtering" },
				},
			],
		});
		this.pipeline = createFullscreenPipeline({
			device,
			label: "Blur Stroke Pipeline",
			shaderModule: module,
			pipelineLayout: device.createPipelineLayout({
				label: "Blur Stroke PipelineLayout",
				bindGroupLayouts: [this.layout],
			}),
			targetFormat: options.canvasFormat,
			multisampleCount: 1,
		});
		this.sampler = device.createSampler({
			label: "Blur Stroke Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});
	}

	/**
	 * Record the stroke of `path` over the picture in `source`, and return it
	 * as a layer for the caller to draw. Null when there is nothing to draw. No
	 * render pass may be open on `encoder`.
	 *
	 * `request` comes from `createBlurStrokeRequest`. Pass the object that was
	 * given to `BackdropSnapshot.planRequests`. `isLiveGeometry` tells that the
	 * path grows from frame to frame.
	 */
	public render(
		encoder: GPUCommandEncoder,
		source: BackdropTarget,
		path: Path,
		request: BlurStrokeRequest,
		transforms: TransformTable,
		stamps: DocumentStamps,
		maskBindGroup: GPUBindGroup,
		isLiveGeometry: boolean,
		profiler?: GPUTimingProfiler | null,
	): BackdropEffectLayer | null {
		const stroke = resolveBackdropBlurStroke(path);
		if (!stroke || path.segments.length === 0) return null;
		const { settings, filter } = stroke;
		const { strokeColor } = (filter as StrokeAppearance).paramData.params;
		if (!strokeColor) return null;

		const below = this.acquireBlurredBackdrop(
			encoder,
			source,
			request,
			profiler,
		);
		const { transformsBindGroup } = transforms;
		if (!below || !transformsBindGroup) return null;

		const { bounds, rasterScale } = request;
		const raster = computeStrokeRaster(
			bounds,
			rasterScale,
			this.device.limits.maxTextureDimension2D,
		);
		const { width, height, zoom } = raster;
		const viewport = createStrokeViewport(bounds, raster);
		const coverage = this.acquireStrokeTexture(
			width,
			height,
			"Blur Stroke Coverage",
		);
		const coveragePass = encoder.beginRenderPass({
			label: "Blur Stroke Coverage Pass",
			timestampWrites: profiler?.timestampWrites("Blur Stroke Coverage"),
			colorAttachments: [
				{
					view: coverage.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		this.brushRenderer.dabs.render(
			coveragePass,
			{
				path,
				segments: path.segments,
				strokeColor,
				settings,
				alphaMultiplier: 1,
				transformIndex: transforms.getSlot(path.id),
				appearanceUid: filter.uid,
				isTransient: isLiveGeometry,
			},
			{
				uniformBuffer: this.bufferArena.acquireViewportUniform(
					viewport,
					width,
					height,
				).buffer,
				transformsBindGroup,
				maskBindGroup,
			},
			stamps,
		);
		coveragePass.end();

		const { levels, region } = below;
		const { actualBounds } = region;
		const worldWidth = width / zoom;
		const worldHeight = height / zoom;
		this.uniforms.set({
			uvOrigin: [viewport.x - worldWidth / 2, viewport.y + worldHeight / 2],
			uvSpan: [worldWidth, -worldHeight],
			regionMin: [actualBounds.minX, actualBounds.minY],
			regionSize: [actualBounds.width, actualBounds.height],
			remap: levels.remap,
			loCtl: levels.blurLoCtl,
			hiCtl: levels.blurHiCtl,
			blurMix: levels.blurMix,
		});
		const { buffer } = this.bufferArena.writeUniform(this.uniforms.arrayBuffer);
		const picture = this.acquireStrokeTexture(width, height, "Blur Stroke");
		const picturePass = encoder.beginRenderPass({
			label: "Blur Stroke Pass",
			timestampWrites: profiler?.timestampWrites("Blur Stroke Composite"),
			colorAttachments: [
				{
					view: picture.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		picturePass.setPipeline(this.pipeline);
		picturePass.setBindGroup(
			0,
			this.device.createBindGroup({
				label: "Blur Stroke BindGroup",
				layout: this.layout,
				entries: [
					{ binding: 0, resource: { buffer } },
					{ binding: 1, resource: coverage.createView() },
					{ binding: 2, resource: levels.blurLo.createView() },
					{ binding: 3, resource: levels.blurHi.createView() },
					{ binding: 4, resource: this.sampler },
				],
			}),
		);
		picturePass.draw(3);
		picturePass.end();
		this.snapshot.noteDraw(bounds);

		return {
			surface: createRenderSurface(
				createBorrowedTextureRef(picture, "external"),
				{ kind: "world-aabb", bounds, uvRect: raster.uvRect },
				{
					role: "color",
					alphaMode: "premultiplied",
					opacityState: "intrinsic",
				},
			),
			opacity:
				filter.opacity *
				(settings.paintMode === "wash" ? settings.strokeOpacity : 1),
			// The blurred backdrop replaces the sharp one. Without the coverage,
			// the sharp one would show through a translucent backdrop.
			coverage,
		};
	}

	/** Return this frame's textures to the pool, after its last command. */
	public endFrame(): void {
		for (const texture of this.frameTextures) this.texturePool.release(texture);
		this.frameTextures = [];
	}

	/**
	 * The backdrop with blur levels up to the sigma of `request`. A capture made
	 * before the request was known may have too few levels. Then all captures are
	 * dropped, and a new one is made for this request.
	 */
	private acquireBlurredBackdrop(
		encoder: GPUCommandEncoder,
		source: BackdropTarget,
		request: BlurStrokeRequest,
		profiler?: GPUTimingProfiler | null,
	): { region: BackdropRegion; levels: BackdropBlurLevels } | null {
		const acquire = () => {
			const region = this.snapshot.acquireRegion(
				encoder,
				source,
				request,
				profiler,
			);
			const levels = region?.sampleBlur(request.blurSigma);
			return region && levels ? { region, levels } : null;
		};
		const first = acquire();
		// One level for both ends means that the sigma lies past the last level.
		if (
			first &&
			(request.blurSigma <= 0 || first.levels.blurLo !== first.levels.blurHi)
		) {
			return first;
		}
		this.snapshot.invalidate();
		return acquire();
	}

	private acquireStrokeTexture(
		width: number,
		height: number,
		label: string,
	): GPUTexture {
		const texture = this.texturePool.acquireExact(
			width,
			height,
			this.canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			label,
		);
		this.frameTextures.push(texture);
		return texture;
	}
}

/**
 * The first stroke of the element that blurs what lies beneath it, or null.
 * Only dab strokes have the coverage that the blur is cut with.
 */
export function resolveBackdropBlurStroke(
	element: AnyArtObject,
): ResolvedStrokeAppearance | null {
	return findStrokeAppearance(
		element,
		({ backdropBlurEnabled }) => backdropBlurEnabled,
	);
}

/**
 * Request of a blur stroke whose bounds, through the containers above it, are
 * `worldBounds`. The region reaches past the stroke by the brush size and the
 * blur kernel, so no pixel under the stroke samples past its edge.
 */
export function createBlurStrokeRequest(
	{ settings }: ResolvedStrokeAppearance,
	worldBounds: BoundingBox,
	rasterScale: number,
): BlurStrokeRequest {
	const sigma = computeBlurSigma(settings);
	return {
		bounds: expandBounds(
			worldBounds,
			(readStoredBrushSize(settings) ?? DEFAULT_BRUSH_SIZE) +
				sigma * BLUR_KERNEL_SIGMAS,
		),
		blurSigma: sigma * rasterScale,
		rasterScale,
	};
}

/** Sigma in world units. The stored radius is relative to the brush size. */
function computeBlurSigma(settings: BrushSettings): number {
	const size = readStoredBrushSize(settings) ?? DEFAULT_BRUSH_SIZE;
	return (size * (settings.backdropBlur?.radius ?? 0)) / 2;
}

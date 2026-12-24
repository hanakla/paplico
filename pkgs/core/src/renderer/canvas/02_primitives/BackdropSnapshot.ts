import type { BoundingBox, Viewport } from "../../../schema";
import { snapBoundsToRasterGrid } from "../../../utils/geometry/primitives/box";
import { boundsIntersect } from "../../../utils/geometry/query/hitTest";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import { createFullscreenPipeline } from "../../PipelineFactory";
import {
	BlurPyramidBuilder,
	type BlurPyramidLevel,
	type BlurTextureCtl,
	blurTextureCtl,
	PYRAMID_KERNEL_RADIUS,
	requiredPyramidLevels,
	selectPyramidLevels,
} from "../00_gpu/BlurPyramid";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { TexelRect } from "../00_gpu/RenderPass";
import type { ColorRenderSurface } from "../00_gpu/RenderSurface";
import type { TexturePool } from "../00_gpu/TexturePool";
import { BACKDROP_RESAMPLE_SHADER } from "./blit.wgsl";

/**
 * A texture and the viewport that places it in the world. The viewport frames
 * the whole texture and must not be rotated.
 */
export interface BackdropTarget {
	readonly texture: GPUTexture;
	readonly viewport: Viewport;
}

/** What one effect needs from the picture beneath it. */
export interface BackdropRequest {
	/** World region that the effect reads. */
	readonly bounds: BoundingBox;
	/** Gaussian sigma of the backdrop blur, in texels of the capture. */
	readonly blurSigma: number;
	/**
	 * Texels per world unit of the capture. The capture is then resampled onto
	 * the world grid of that density, which keeps the effect still while the
	 * view pans. Without it the capture keeps the texels of the target.
	 */
	readonly rasterScale?: number;
}

/** The two blur levels that bracket one sigma, and how to mix them. */
export interface BackdropBlurLevels {
	readonly blurLo: GPUTexture;
	readonly blurLoCtl: BlurTextureCtl;
	readonly blurHi: GPUTexture;
	readonly blurHiCtl: BlurTextureCtl;
	readonly blurMix: number;
	/** Region uv to level uv: `level = xy + uv * zw`. */
	readonly remap: readonly [number, number, number, number];
}

/** A backdrop region on the world grid of its request's `rasterScale`. */
export interface BackdropRegion {
	/** Belongs to this request alone. The blur levels of the request can read it,
	 *  so it keeps its content. */
	readonly texture: GPUTexture;
	/** World region that the texture covers exactly. */
	readonly actualBounds: BoundingBox;
	/**
	 * Blur levels for `sigma` texels over this region, or null when it needs a
	 * blurred one and the capture has none. Encode the read before the next capture is made.
	 */
	readonly sampleBlur: (sigma: number) => BackdropBlurLevels | null;
}

/** A backdrop region with the texels of the target. */
export interface BackdropSample extends BackdropBlurLevels {
	/** Texels of the target that the request covers. */
	readonly rect: TexelRect;
}

/** The picture of an effect, ready to be drawn over the target. */
export interface BackdropEffectLayer {
	/** The texture stays valid until `endFrame` of the class that made it. */
	readonly surface: ColorRenderSurface;
	readonly opacity: number;
	/**
	 * Where the picture takes the place of the backdrop, in alpha and with the
	 * placement of `surface`. Null when the picture is laid over the backdrop.
	 */
	readonly coverage: GPUTexture | null;
}

interface PyramidDirtyRects {
	readonly horizontal: readonly TexelRect[];
	readonly vertical: readonly TexelRect[];
}

/** One capture and its blur levels, shared by every request it covers. */
interface BackdropBatch {
	readonly source: GPUTexture;
	/** Texels of `source` that were captured. */
	readonly rect: TexelRect;
	readonly capturedBounds: BoundingBox;
	readonly sharp: GPUTexture;
	readonly sharpCtl: BlurTextureCtl;
	/** Level 1 and up. Level 0 is `sharp`. */
	readonly levels: readonly BlurPyramidLevel[];
	/** World regions drawn since the capture, or since it was last patched. */
	dirtyBounds: BoundingBox[];
}

/** Batch key of requests without a `rasterScale`, which is never 0. */
const TARGET_DENSITY_KEY = 0;
/** Dirty share of a level from which a full pass costs less than tiles. */
const FULL_LEVEL_REBUILD_SHARE = 0.5;

/**
 * Snapshot of what is drawn so far, for effects that read the picture beneath
 * them in the middle of a scene.
 *
 * Requests of one density share one capture and one blur pyramid. `noteDraw`
 * keeps the snapshot honest: a sample always contains every draw reported
 * before it was acquired. The caller closes its render pass before it acquires
 * anything, and opens it again afterwards.
 *
 * A capture is made of all pending requests of its density at once. Each capture costs a
 * fixed number of render passes, so one large capture is cheaper than several
 * small ones.
 */
export class BackdropSnapshot {
	private readonly device: GPUDevice;
	private readonly texturePool: TexturePool;
	private readonly bufferArena: BufferArena;
	private readonly pyramid: BlurPyramidBuilder;

	private pending: BackdropRequest[] = [];
	private readonly batches = new Map<number, BackdropBatch>();
	/** Densities whose shared capture exceeds the texture size limit. */
	private readonly unsharedScales = new Set<number>();
	private frameTextures: GPUTexture[] = [];

	private resamplePipeline: GPURenderPipeline | null = null;
	private resampleFormat: GPUTextureFormat | null = null;
	private readonly resampleLayout: GPUBindGroupLayout;
	private readonly resampleSampler: GPUSampler;

	public constructor(
		device: GPUDevice,
		texturePool: TexturePool,
		bufferArena: BufferArena,
	) {
		this.device = device;
		this.texturePool = texturePool;
		this.bufferArena = bufferArena;
		this.pyramid = new BlurPyramidBuilder(device);
		this.resampleLayout = device.createBindGroupLayout({
			label: "Backdrop Resample BindGroupLayout",
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					buffer: { type: "uniform" },
				},
				{
					binding: 1,
					visibility: GPUShaderStage.FRAGMENT,
					sampler: { type: "filtering" },
				},
				{
					binding: 2,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: "float" },
				},
			],
		});
		this.resampleSampler = device.createSampler({
			label: "Backdrop Resample Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});
	}

	/**
	 * Announce the requests of this frame, so that the first capture of each
	 * density covers all of its requests that lie inside the target.
	 * Pass the same objects to the acquire methods.
	 */
	public planRequests(requests: readonly BackdropRequest[]): void {
		this.pending.push(...requests);
	}

	/** Whether a draw into the captured target can make a capture outdated. */
	public get hasCaptures(): boolean {
		return this.batches.size > 0;
	}

	/** Report that `bounds` of the captured target was drawn into. */
	public noteDraw(bounds: BoundingBox): void {
		for (const batch of this.batches.values()) {
			addApart(batch.dirtyBounds, bounds, boundsIntersect, uniteBounds);
		}
	}

	/** Drop every capture. Needed when a captured texture gets other content. */
	public invalidate(): void {
		this.batches.clear();
	}

	/**
	 * The backdrop of `request` with the texels of `target`. A capture that was
	 * drawn over inside the request is patched where it changed. Null when the request lies
	 * outside `target`.
	 */
	public acquireSample(
		encoder: GPUCommandEncoder,
		target: BackdropTarget,
		request: BackdropRequest,
		profiler?: GPUTimingProfiler | null,
	): BackdropSample | null {
		this.removePending(request);
		const { rect } = computeCaptureArea(request.bounds, target);
		if (rect.width <= 0 || rect.height <= 0) return null;

		let batch = this.batches.get(TARGET_DENSITY_KEY);
		if (
			!batch ||
			batch.source !== target.texture ||
			!containsRect(batch.rect, rect)
		) {
			const captured = this.captureBatch(
				encoder,
				target,
				request,
				this.pending.filter(({ rasterScale }) => rasterScale === undefined),
				profiler,
			);
			if (!captured) return null;
			batch = captured;
			this.batches.set(TARGET_DENSITY_KEY, batch);
		} else if (hasDirtyRegion(batch, request.bounds)) {
			this.patchBatch(encoder, target, batch, profiler);
		}

		return {
			...selectBlurLevels(batch, request.blurSigma),
			rect,
			remap: [
				(rect.x - batch.rect.x) / batch.rect.width,
				(rect.y - batch.rect.y) / batch.rect.height,
				rect.width / batch.rect.width,
				rect.height / batch.rect.height,
			],
		};
	}

	/**
	 * The backdrop of `request` on the grid of its `rasterScale`, cut out of the
	 * capture that all requests of that density share. A capture that was drawn
	 * over is taken again. Null when the request lies outside `target`.
	 */
	public acquireRegion(
		encoder: GPUCommandEncoder,
		target: BackdropTarget,
		request: BackdropRequest,
		profiler?: GPUTimingProfiler | null,
	): BackdropRegion | null {
		const scale = requireRasterScale(request);
		this.removePending(request);
		if (this.unsharedScales.has(scale)) {
			return this.acquireOwnRegion(encoder, target, request, profiler);
		}

		const area = computeCaptureArea(request.bounds, target);
		if (area.rect.width <= 0 || area.rect.height <= 0) return null;
		const snapped = snapBoundsToRasterGrid(area.bounds, scale);

		let batch = this.batches.get(scale);
		if (
			!batch ||
			batch.source !== target.texture ||
			!containsBounds(batch.capturedBounds, snapped, 0.5 / scale) ||
			hasDirtyRegion(batch, request.bounds)
		) {
			const captured = this.captureBatch(
				encoder,
				target,
				request,
				this.pending.filter(({ rasterScale }) => rasterScale === scale),
				profiler,
			);
			if (!captured) return null;
			batch = captured;
			this.batches.set(scale, batch);
		}

		const { capturedBounds, sharp } = batch;
		// A capture over the texture size limit is squeezed off the grid, so no
		// whole number of texels cuts a request out of it.
		if (
			Math.round(capturedBounds.width * scale) !== sharp.width ||
			Math.round(capturedBounds.height * scale) !== sharp.height
		) {
			this.batches.delete(scale);
			this.unsharedScales.add(scale);
			return this.acquireOwnRegion(encoder, target, request, profiler);
		}

		// Both regions lie on one grid, so the offsets are whole texels.
		const x = Math.max(
			0,
			Math.round((snapped.minX - capturedBounds.minX) * scale),
		);
		const y = Math.max(
			0,
			Math.round((capturedBounds.maxY - snapped.maxY) * scale),
		);
		const width = Math.max(
			1,
			Math.min(Math.round(snapped.width * scale), sharp.width - x),
		);
		const height = Math.max(
			1,
			Math.min(Math.round(snapped.height * scale), sharp.height - y),
		);
		const texture = this.acquireCaptureTexture(width, height, sharp.format);
		encoder.copyTextureToTexture(
			{ texture: sharp, origin: { x, y } },
			{ texture },
			{ width, height },
		);
		return createRegion(texture, snapped, batch);
	}

	/**
	 * The backdrop of `request` from a capture of its own. For a filter that
	 * reads one texel per texel, which gains nothing from a shared capture, and
	 * for a picture that no other request reads.
	 */
	public acquireOwnRegion(
		encoder: GPUCommandEncoder,
		target: BackdropTarget,
		request: BackdropRequest,
		profiler?: GPUTimingProfiler | null,
	): BackdropRegion | null {
		requireRasterScale(request);
		this.removePending(request);
		const batch = this.captureBatch(encoder, target, request, [], profiler);
		return batch && createRegion(batch.sharp, batch.capturedBounds, batch);
	}

	/** Return the texture of `region` before the frame ends. Call it once nothing
	 *  reads the region any more. */
	public releaseRegion({ texture }: BackdropRegion): void {
		const index = this.frameTextures.indexOf(texture);
		if (index < 0) return;
		this.frameTextures.splice(index, 1);
		this.texturePool.release(texture);
	}

	/** Forget this frame's requests and return its textures to the pool. */
	public endFrame(): void {
		for (const texture of this.frameTextures) this.texturePool.release(texture);
		this.frameTextures = [];
		this.pending = [];
		this.batches.clear();
		this.unsharedScales.clear();
	}

	public destroy(): void {
		this.endFrame();
		this.pyramid.destroy();
		this.resamplePipeline = null;
		this.resampleFormat = null;
	}

	private removePending(request: BackdropRequest): void {
		const index = this.pending.indexOf(request);
		if (index >= 0) this.pending.splice(index, 1);
	}

	/**
	 * Capture the regions of `request` and `others`, and build the blur levels
	 * that the largest sigma among them needs.
	 */
	private captureBatch(
		encoder: GPUCommandEncoder,
		target: BackdropTarget,
		request: BackdropRequest,
		others: readonly BackdropRequest[],
		profiler?: GPUTimingProfiler | null,
	): BackdropBatch | null {
		// A request outside the target is never drawn. Including it would grow
		// the capture of a small effect to the whole target.
		const targetBounds = computeTargetBounds(target);
		const requests = [
			request,
			...others.filter(({ bounds }) => boundsIntersect(bounds, targetBounds)),
		];
		const area = computeCaptureArea(
			requests.map(({ bounds }) => bounds).reduce(uniteBounds),
			target,
		);
		const { rect } = area;
		if (rect.width <= 0 || rect.height <= 0) return null;

		const { rasterScale } = request;
		const capturedBounds =
			rasterScale === undefined
				? area.bounds
				: snapBoundsToRasterGrid(area.bounds, rasterScale);
		const maxSide = this.device.limits.maxTextureDimension2D;
		const computeTexels = (size: number, scale: number) =>
			Math.min(Math.max(1, Math.round(size * scale)), maxSide);
		const width =
			rasterScale === undefined
				? rect.width
				: computeTexels(capturedBounds.width, rasterScale);
		const height =
			rasterScale === undefined
				? rect.height
				: computeTexels(capturedBounds.height, rasterScale);
		const sharp = this.acquireCaptureTexture(
			width,
			height,
			target.texture.format,
		);
		if (rasterScale === undefined) {
			encoder.copyTextureToTexture(
				{ texture: target.texture, origin: { x: rect.x, y: rect.y } },
				{ texture: sharp },
				{ width, height },
			);
		} else {
			this.resample(encoder, target, capturedBounds, sharp, profiler);
		}

		return {
			source: target.texture,
			rect,
			capturedBounds,
			sharp,
			sharpCtl: blurTextureCtl(width, height, sharp),
			levels: this.pyramid.build(
				encoder,
				this.bufferArena,
				(levelWidth, levelHeight, format) =>
					this.acquireLevelTexture(levelWidth, levelHeight, format),
				sharp,
				width,
				height,
				requiredPyramidLevels(
					Math.max(...requests.map(({ blurSigma }) => blurSigma)),
				),
				profiler,
				"Backdrop Pyramid Build",
			),
			dirtyBounds: [],
		};
	}

	private acquireLevelTexture(
		width: number,
		height: number,
		format: GPUTextureFormat,
	): GPUTexture {
		const texture = this.texturePool.acquire(
			width,
			height,
			format,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			"Backdrop Blur Level",
		);
		this.frameTextures.push(texture);
		return texture;
	}

	/** Copy the texels drawn since the capture, and blur again around them. */
	private patchBatch(
		encoder: GPUCommandEncoder,
		target: BackdropTarget,
		batch: BackdropBatch,
		profiler?: GPUTimingProfiler | null,
	): void {
		const dirtyRects: TexelRect[] = [];
		for (const bounds of batch.dirtyBounds) {
			const drawn = intersectRects(
				batch.rect,
				computeCaptureArea(bounds, target).rect,
			);
			if (!drawn) continue;
			const { width, height } = drawn;
			const x = drawn.x - batch.rect.x;
			const y = drawn.y - batch.rect.y;
			encoder.copyTextureToTexture(
				{ texture: target.texture, origin: { x: drawn.x, y: drawn.y } },
				{ texture: batch.sharp, origin: { x, y } },
				{ width, height },
			);
			dirtyRects.push({ x, y, width, height });
		}
		batch.dirtyBounds = [];
		if (dirtyRects.length > 0) {
			this.patchPyramid(encoder, batch, dirtyRects, profiler);
		}
	}

	private patchPyramid(
		encoder: GPUCommandEncoder,
		{ sharp, rect, levels }: BackdropBatch,
		sharpDirtyRects: readonly TexelRect[],
		profiler?: GPUTimingProfiler | null,
	): void {
		const timingLabel = "Backdrop Pyramid Patch";
		const dirtyRectsByLevel = planPyramidDirtyRects(
			sharpDirtyRects,
			rect.width,
			rect.height,
			levels.length,
		);
		let source = sharp;
		let sourceWidth = rect.width;
		let sourceHeight = rect.height;
		for (const [index, level] of levels.entries()) {
			const { intermediate, texture, usedWidth, usedHeight } = level;
			const { horizontal, vertical } = dirtyRectsByLevel[index];
			if (
				coversMostOfLevel(horizontal, usedWidth, sourceHeight) ||
				coversMostOfLevel(vertical, usedWidth, usedHeight)
			) {
				// Tile updates skip the intermediate, so both passes run in full.
				this.pyramid.encodeLevelPass(
					encoder,
					this.bufferArena,
					source,
					sourceWidth,
					sourceHeight,
					intermediate,
					usedWidth,
					sourceHeight,
					[1, 0],
					profiler,
					undefined,
					true,
					timingLabel,
				);
				this.pyramid.encodeLevelPass(
					encoder,
					this.bufferArena,
					intermediate,
					usedWidth,
					sourceHeight,
					texture,
					usedWidth,
					usedHeight,
					[0, 1],
					profiler,
					undefined,
					true,
					timingLabel,
				);
			} else {
				this.pyramid.encodeFusedLevelPass(
					encoder,
					this.bufferArena,
					source,
					sourceWidth,
					sourceHeight,
					texture,
					usedWidth,
					usedHeight,
					vertical,
					profiler,
					timingLabel,
				);
			}
			source = texture;
			sourceWidth = usedWidth;
			sourceHeight = usedHeight;
		}
	}

	/** Draw `bounds` of `source` over the whole of `destination`. */
	private resample(
		encoder: GPUCommandEncoder,
		{ texture: source, viewport }: BackdropTarget,
		bounds: BoundingBox,
		destination: GPUTexture,
		profiler?: GPUTimingProfiler | null,
	): void {
		const { x, y, zoom } = viewport;
		const computeU = (worldX: number) =>
			((worldX - x) * zoom) / source.width + 0.5;
		const computeV = (worldY: number) =>
			0.5 - ((worldY - y) * zoom) / source.height;
		const { buffer } = this.bufferArena.writeUniform(
			new Float32Array([
				computeU(bounds.minX),
				computeV(bounds.maxY),
				computeU(bounds.maxX),
				computeV(bounds.minY),
			]),
		);
		const pass = encoder.beginRenderPass({
			label: "Backdrop Resample Pass",
			colorAttachments: [
				{
					view: destination.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
			timestampWrites: profiler?.timestampWrites("Backdrop Capture Resample"),
		});
		pass.setPipeline(this.resolveResamplePipeline(destination.format));
		pass.setBindGroup(
			0,
			this.device.createBindGroup({
				label: "Backdrop Resample BindGroup",
				layout: this.resampleLayout,
				entries: [
					{ binding: 0, resource: { buffer } },
					{ binding: 1, resource: this.resampleSampler },
					{ binding: 2, resource: source.createView() },
				],
			}),
		);
		pass.draw(3);
		pass.end();
	}

	private resolveResamplePipeline(format: GPUTextureFormat): GPURenderPipeline {
		if (this.resamplePipeline && this.resampleFormat === format) {
			return this.resamplePipeline;
		}
		this.resamplePipeline = createFullscreenPipeline({
			device: this.device,
			label: "Backdrop Resample Pipeline",
			shaderModule: compileShaderModule(this.device, {
				label: "Backdrop Resample Shader",
				code: BACKDROP_RESAMPLE_SHADER,
			}).module,
			pipelineLayout: this.device.createPipelineLayout({
				label: "Backdrop Resample PipelineLayout",
				bindGroupLayouts: [this.resampleLayout],
			}),
			targetFormat: format,
			multisampleCount: 1,
		});
		this.resampleFormat = format;
		return this.resamplePipeline;
	}

	private acquireCaptureTexture(
		width: number,
		height: number,
		format: GPUTextureFormat,
	): GPUTexture {
		// The size is exact because readers map uv 0..1 onto the captured bounds.
		const texture = this.texturePool.acquireExact(
			width,
			height,
			format,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			"Backdrop Capture",
		);
		this.frameTextures.push(texture);
		return texture;
	}
}

// Helpers

function requireRasterScale({ rasterScale }: BackdropRequest): number {
	if (rasterScale === undefined || !(rasterScale > 0)) {
		throw new Error("A backdrop region requires a positive rasterScale");
	}
	return rasterScale;
}

function hasDirtyRegion(
	{ dirtyBounds }: BackdropBatch,
	bounds: BoundingBox,
): boolean {
	return dirtyBounds.some((dirty) => boundsIntersect(dirty, bounds));
}

function createRegion(
	texture: GPUTexture,
	actualBounds: BoundingBox,
	batch: BackdropBatch,
): BackdropRegion {
	const { capturedBounds, levels } = batch;
	return {
		texture,
		actualBounds,
		sampleBlur: (sigma) => {
			if (sigma > 0 && levels.length === 0) return null;
			return {
				...selectBlurLevels(batch, sigma),
				remap: [
					(actualBounds.minX - capturedBounds.minX) / capturedBounds.width,
					(capturedBounds.maxY - actualBounds.maxY) / capturedBounds.height,
					actualBounds.width / capturedBounds.width,
					actualBounds.height / capturedBounds.height,
				],
			};
		},
	};
}

function selectBlurLevels(
	{ sharp, sharpCtl, levels }: BackdropBatch,
	sigma: number,
): Omit<BackdropBlurLevels, "remap"> {
	const { lo, hi, mix } = selectPyramidLevels(sigma, levels.length);
	const low = lo === 0 ? null : levels[lo - 1];
	const high = hi === 0 ? null : levels[hi - 1];
	return {
		blurLo: low?.texture ?? sharp,
		blurLoCtl: low?.ctl ?? sharpCtl,
		blurHi: high?.texture ?? sharp,
		blurHiCtl: high?.ctl ?? sharpCtl,
		blurMix: mix,
	};
}

/**
 * Whole texels of `target` under `bounds`, and the world region they cover.
 * The size is zero or negative when `bounds` lies outside the target.
 */
function computeCaptureArea(
	bounds: BoundingBox,
	{ texture, viewport }: BackdropTarget,
): { rect: TexelRect; bounds: BoundingBox } {
	const { x, y, zoom } = viewport;
	const halfWidth = texture.width / 2;
	const halfHeight = texture.height / 2;
	const left = Math.max(0, Math.floor((bounds.minX - x) * zoom + halfWidth));
	const top = Math.max(0, Math.floor(halfHeight - (bounds.maxY - y) * zoom));
	const right = Math.min(
		texture.width,
		Math.ceil((bounds.maxX - x) * zoom + halfWidth),
	);
	const bottom = Math.min(
		texture.height,
		Math.ceil(halfHeight - (bounds.minY - y) * zoom),
	);
	const width = right - left;
	const height = bottom - top;
	return {
		rect: { x: left, y: top, width, height },
		bounds: {
			minX: (left - halfWidth) / zoom + x,
			minY: (halfHeight - bottom) / zoom + y,
			maxX: (right - halfWidth) / zoom + x,
			maxY: (halfHeight - top) / zoom + y,
			width: width / zoom,
			height: height / zoom,
		},
	};
}

function computeTargetBounds({
	texture,
	viewport,
}: BackdropTarget): BoundingBox {
	const width = texture.width / viewport.zoom;
	const height = texture.height / viewport.zoom;
	return {
		minX: viewport.x - width / 2,
		minY: viewport.y - height / 2,
		maxX: viewport.x + width / 2,
		maxY: viewport.y + height / 2,
		width,
		height,
	};
}

/**
 * Texels of each blur level that change with `dirtyRects` of the sharp
 * capture. Each pass reads as far as its kernel reaches, so the changed area
 * grows by that radius before it is mapped onto the halved level.
 */
function planPyramidDirtyRects(
	dirtyRects: readonly TexelRect[],
	sharpWidth: number,
	sharpHeight: number,
	levelCount: number,
): PyramidDirtyRects[] {
	const levels: PyramidDirtyRects[] = [];
	let sourceRects = dirtyRects;
	let sourceWidth = sharpWidth;
	let sourceHeight = sharpHeight;
	for (let level = 0; level < levelCount; level++) {
		const width = Math.max(1, Math.ceil(sourceWidth / 2));
		const height = Math.max(1, Math.ceil(sourceHeight / 2));
		const horizontal = mapDirtyRects(
			sourceRects,
			sourceWidth,
			sourceHeight,
			width,
			sourceHeight,
			PYRAMID_KERNEL_RADIUS,
			0,
		);
		const vertical = mapDirtyRects(
			horizontal,
			width,
			sourceHeight,
			width,
			height,
			0,
			PYRAMID_KERNEL_RADIUS,
		);
		levels.push({ horizontal, vertical });
		sourceRects = vertical;
		sourceWidth = width;
		sourceHeight = height;
	}
	return levels;
}

function mapDirtyRects(
	rects: readonly TexelRect[],
	sourceWidth: number,
	sourceHeight: number,
	width: number,
	height: number,
	paddingX: number,
	paddingY: number,
): TexelRect[] {
	const level = { x: 0, y: 0, width, height };
	const scaleX = width / sourceWidth;
	const scaleY = height / sourceHeight;
	const mapped = rects.flatMap((rect) => {
		const x = Math.floor((rect.x - paddingX) * scaleX);
		const y = Math.floor((rect.y - paddingY) * scaleY);
		const clipped = intersectRects(level, {
			x,
			y,
			width: Math.ceil((rect.x + rect.width + paddingX) * scaleX) - x,
			height: Math.ceil((rect.y + rect.height + paddingY) * scaleY) - y,
		});
		return clipped ? [clipped] : [];
	});
	return mergeOverlapping(mapped, rectsTouch, uniteRects);
}

/** `rects` must not overlap each other. */
function coversMostOfLevel(
	rects: readonly TexelRect[],
	width: number,
	height: number,
): boolean {
	const area = rects.reduce((sum, rect) => sum + rect.width * rect.height, 0);
	return area >= width * height * FULL_LEVEL_REBUILD_SHARE;
}

/** Unite the items that overlap until none of them does. */
function mergeOverlapping<T>(
	items: readonly T[],
	overlaps: (a: T, b: T) => boolean,
	unite: (a: T, b: T) => T,
): T[] {
	const merged: T[] = [];
	for (const item of items) addApart(merged, item, overlaps, unite);
	return merged;
}

/** Add `item` to `items`, none of which overlap, and keep them that way. */
function addApart<T>(
	items: T[],
	item: T,
	overlaps: (a: T, b: T) => boolean,
	unite: (a: T, b: T) => T,
): void {
	let united = item;
	for (let i = 0; i < items.length; ) {
		if (!overlaps(items[i], united)) {
			i++;
			continue;
		}
		united = unite(items[i], united);
		items[i] = items[items.length - 1];
		items.pop();
		// It grew, so it can reach items that were apart before.
		i = 0;
	}
	items.push(united);
}

function uniteBounds(a: BoundingBox, b: BoundingBox): BoundingBox {
	const minX = Math.min(a.minX, b.minX);
	const minY = Math.min(a.minY, b.minY);
	const maxX = Math.max(a.maxX, b.maxX);
	const maxY = Math.max(a.maxY, b.maxY);
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function uniteRects(a: TexelRect, b: TexelRect): TexelRect {
	const x = Math.min(a.x, b.x);
	const y = Math.min(a.y, b.y);
	return {
		x,
		y,
		width: Math.max(a.x + a.width, b.x + b.width) - x,
		height: Math.max(a.y + a.height, b.y + b.height) - y,
	};
}

function rectsTouch(a: TexelRect, b: TexelRect): boolean {
	return (
		a.x <= b.x + b.width &&
		a.x + a.width >= b.x &&
		a.y <= b.y + b.height &&
		a.y + a.height >= b.y
	);
}

function intersectRects(a: TexelRect, b: TexelRect): TexelRect | null {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const width = Math.min(a.x + a.width, b.x + b.width) - x;
	const height = Math.min(a.y + a.height, b.y + b.height) - y;
	return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function containsRect(outer: TexelRect, inner: TexelRect): boolean {
	return (
		inner.x >= outer.x &&
		inner.y >= outer.y &&
		inner.x + inner.width <= outer.x + outer.width &&
		inner.y + inner.height <= outer.y + outer.height
	);
}

/** Whether `outer` contains `inner` up to `epsilon` world units, which absorbs
 *  the rounding error of two ways onto the same grid. */
function containsBounds(
	outer: BoundingBox,
	inner: BoundingBox,
	epsilon: number,
): boolean {
	return (
		inner.minX >= outer.minX - epsilon &&
		inner.minY >= outer.minY - epsilon &&
		inner.maxX <= outer.maxX + epsilon &&
		inner.maxY <= outer.maxY + epsilon
	);
}

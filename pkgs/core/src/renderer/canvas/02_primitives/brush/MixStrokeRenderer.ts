import type {
	AnyArtObject,
	BoundingBox,
	Path,
	StrokeAppearance,
	Viewport,
} from "../../../../schema";
import { expandBounds } from "../../../../utils/geometry/primitives/box";
import type { GPUTimingProfiler } from "../../../GPUTimingProfiler";
import type { BufferArena } from "../../00_gpu/BufferArena";
import {
	createBorrowedTextureRef,
	createRenderSurface,
} from "../../00_gpu/RenderSurface";
import type { TexturePool } from "../../00_gpu/TexturePool";
import {
	buildMixStrokeResultKey,
	type MixStrokeResultKeyParams,
} from "../../01_caches/cacheKeys";
import {
	type GrowingMixStroke,
	isMixStrokeViewMoved,
	keepMixStrokeResult,
	type MixStrokeResult,
	type MixStrokeResults,
	retireGrowingMixStroke,
	touchMixStrokeResult,
} from "../../01_caches/mixStrokeResults";
import type { TransformTable } from "../../01_caches/TransformTable";
import type {
	BackdropEffectLayer,
	BackdropSnapshot,
	BackdropTarget,
} from "../BackdropSnapshot";
import {
	type BrushRenderer,
	findStrokeAppearance,
	type ResolvedStrokeAppearance,
} from "./BrushRenderer";
import { evaluateDabs } from "./DabEvaluator";
import { DAB_INSTANCE_FLOATS } from "./DabInstanceLayout";
import { MIX_CHUNK_SIZE, MixPass } from "./MixPass";
import {
	computeStrokeRaster,
	createStrokeViewport,
	type StrokeRaster,
} from "./strokeRaster";

export interface MixStrokeRendererOptions {
	readonly device: GPUDevice;
	readonly canvasFormat: GPUTextureFormat;
	readonly texturePool: TexturePool;
	readonly bufferArena: BufferArena;
	readonly snapshot: BackdropSnapshot;
	/** Draws the dabs and the wet layer. */
	readonly brushRenderer: BrushRenderer;
}

const BUCKET_BYTES = 16;
const MIX_PARAMS_FLOATS = 4;
const COLOR_BYTES = 16;

/**
 * Draws strokes that pick up the color beneath them.
 *
 * The stroke is resolved in chunks. A compute pass mixes the colors of a chunk
 * from the backdrop and from the chunks before it, and a render pass then
 * draws its dabs into the stroke's own texture. The results are kept in
 * `MixStrokeResults` under a key that contains the content beneath the stroke.
 */
export class MixStrokeRenderer {
	private readonly device: GPUDevice;
	private readonly canvasFormat: GPUTextureFormat;
	private readonly texturePool: TexturePool;
	private readonly bufferArena: BufferArena;
	private readonly snapshot: BackdropSnapshot;
	private readonly brushRenderer: BrushRenderer;
	private readonly mixPass: MixPass;

	/** Returned to the pool when the frame ends. */
	private frameTextures: GPUTexture[] = [];
	/** Destroyed after the submit. */
	private retiredResources: Array<GPUTexture | GPUBuffer> = [];

	public constructor(options: MixStrokeRendererOptions) {
		this.device = options.device;
		this.canvasFormat = options.canvasFormat;
		this.texturePool = options.texturePool;
		this.bufferArena = options.bufferArena;
		this.snapshot = options.snapshot;
		this.brushRenderer = options.brushRenderer;
		this.mixPass = new MixPass(options.device);
	}

	/**
	 * The stroke of `path` from an earlier frame, or null when it has to be
	 * rendered again. Of `source` it reads only the size and the viewport.
	 */
	public findKeptLayer(
		results: MixStrokeResults,
		source: BackdropTarget,
		path: Path,
		worldBounds: BoundingBox,
		backdropContentKey: string | null,
		rasterScale: number,
	): BackdropEffectLayer | null {
		const stroke = resolveMixingStroke(path);
		if (!stroke || backdropContentKey === null) return null;
		const bounds = computeMixStrokeBounds(stroke, worldBounds);
		const keys = buildResultKeys(
			path,
			stroke,
			bounds,
			rasterScale,
			backdropContentKey,
			source,
		);
		const result = results.entries.get(path.id);
		// A pan only changes which part of the backdrop is visible. The stroke
		// keeps its picture until the view rests, because resolving every chunk
		// again on each frame of the pan would cost too much.
		const matches =
			result?.key === keys.key ||
			(results.isPanning && result?.stableKey === keys.stableKey);
		if (!result || !matches) return null;
		touchMixStrokeResult(results, path.id);
		this.snapshot.noteDraw(bounds);
		return createLayer(result);
	}

	/**
	 * Which view `findKeptLayer` would show the stroke of in a frame that has not
	 * begun, or null when the stroke has to be rendered again. Takes the
	 * arguments of `findKeptLayer`.
	 */
	public findKeptView(
		results: MixStrokeResults,
		source: {
			readonly texture: Pick<GPUTexture, "width" | "height">;
			readonly viewport: Viewport;
		},
		path: Path,
		worldBounds: BoundingBox,
		backdropContentKey: string | null,
		rasterScale: number,
	): "this" | "other" | null {
		const stroke = resolveMixingStroke(path);
		const result = results.entries.get(path.id);
		if (!stroke || !result || backdropContentKey === null) return null;
		const { key, stableKey } = buildResultKeys(
			path,
			stroke,
			computeMixStrokeBounds(stroke, worldBounds),
			rasterScale,
			backdropContentKey,
			source,
		);
		if (result.key === key) return "this";
		return isMixStrokeViewMoved(results, source.viewport) &&
			result.stableKey === stableKey
			? "other"
			: null;
	}

	/**
	 * Record the stroke of `path` over the picture in `source`, and return it
	 * as a layer for the caller to draw. Null when there is nothing to draw. No
	 * render pass may be open on `encoder`.
	 *
	 * `worldBounds` are the bounds of the stroke, through the containers above
	 * it. `backdropContentKey` identifies everything beneath the stroke within
	 * `computeMixStrokeBounds`. Without it or `results` the result is not kept. Call
	 * `findKeptLayer` first, because this renders the stroke in any case.
	 *
	 * `isGrowing` tells that the stroke is being drawn. Only its end differs from
	 * the frame before, so the chunks before that are carried over.
	 */
	public render(
		encoder: GPUCommandEncoder,
		results: MixStrokeResults | null,
		source: BackdropTarget,
		path: Path,
		worldBounds: BoundingBox,
		backdropContentKey: string | null,
		rasterScale: number,
		transforms: TransformTable,
		maskBindGroup: GPUBindGroup,
		isGrowing: boolean,
		profiler?: GPUTimingProfiler | null,
	): BackdropEffectLayer | null {
		const stroke = resolveMixingStroke(path);
		if (!stroke || path.segments.length === 0) return null;
		const { settings, filter } = stroke;
		const { mixing } = settings;
		const { strokeColor } = (filter as StrokeAppearance).paramData.params;
		if (!mixing || !strokeColor) return null;

		const bounds = computeMixStrokeBounds(stroke, worldBounds);
		const keys =
			backdropContentKey === null
				? null
				: buildResultKeys(
						path,
						stroke,
						bounds,
						rasterScale,
						backdropContentKey,
						source,
					);
		const below = this.snapshot.acquireRegion(
			encoder,
			source,
			{ bounds, blurSigma: 0, rasterScale },
			profiler,
		);
		const { transformsBuffer, transformsBindGroup } = transforms;
		if (!below || !transformsBuffer || !transformsBindGroup) return null;

		const dabs = evaluateDabs(path.segments, settings, {
			distanceStart: path.distanceStart ?? 0,
			distanceEnd: path.distanceEnd ?? 0,
			strokeWidths: path.strokeWidths,
			strokeWidthsBaked: path.strokeWidthsBaked,
			strokeErasure: path.strokeErasure,
		});
		if (dabs.count === 0) return null;

		const dabBuffer = this.uploadStorage(
			dabs.data.subarray(0, dabs.count * DAB_INSTANCE_FLOATS),
			"Mix Dab Instances",
		);
		const mixParams = this.uploadStorage(
			dabs.mixParams.subarray(0, dabs.count * MIX_PARAMS_FLOATS),
			"Mix Dab Params",
		);
		const colors = this.device.createBuffer({
			label: "Mix Resolved Colors",
			size: dabs.count * COLOR_BYTES,
			usage: GPUBufferUsage.STORAGE,
		});
		const bucket = this.mixPass.createBucket();
		this.retiredResources.push(colors, bucket);

		const raster = computeStrokeRaster(
			bounds,
			rasterScale,
			this.device.limits.maxTextureDimension2D,
		);
		const strokeTexture = this.acquireStrokeTexture(raster, "Mix Stroke");
		const strokeInput = {
			path,
			segments: path.segments,
			strokeColor,
			settings,
			alphaMultiplier: 1,
			transformIndex: transforms.getSlot(path.id),
		};
		const drawState = this.brushRenderer.dabs.prepareMixed(
			strokeInput,
			{ dabBuffer, colors },
			{
				uniformBuffer: this.bufferArena.acquireViewportUniform(
					createStrokeViewport(bounds, raster),
					raster.width,
					raster.height,
				).buffer,
				transformsBindGroup,
				maskBindGroup,
			},
		);
		if (!drawState) return null;

		const sessionKey = `${raster.width}x${raster.height}`;
		const session =
			isGrowing && results
				? resumeGrowingStroke(results, path.id, sessionKey, dabs.count)
				: null;
		if (session) {
			encoder.copyTextureToTexture(
				{ texture: session.texture },
				{ texture: strokeTexture },
				{ width: raster.width, height: raster.height },
			);
			encoder.copyBufferToBuffer(session.bucket, 0, bucket, 0, BUCKET_BYTES);
		}
		const startDab = session?.frozenDabs ?? 0;
		// The end of a stroke still changes while it is drawn, so its last whole
		// chunk and the dabs after it are always resolved again.
		const freezeAt = Math.max(
			0,
			(Math.floor(dabs.count / MIX_CHUNK_SIZE) - 1) * MIX_CHUNK_SIZE,
		);

		const strokeView = strokeTexture.createView();
		const { strokeMeta } = drawState;
		for (
			let firstDab = startDab;
			firstDab < dabs.count;
			firstDab += MIX_CHUNK_SIZE
		) {
			const dabCount = Math.min(MIX_CHUNK_SIZE, dabs.count - firstDab);
			this.mixPass.resolveChunk(encoder, {
				dabBuffer,
				firstDab,
				dabCount,
				mixParams,
				mixParamsOffsetBytes:
					firstDab * MIX_PARAMS_FLOATS * Float32Array.BYTES_PER_ELEMENT,
				below: below.texture,
				belowBounds: below.actualBounds,
				stroke: firstDab === 0 ? null : strokeTexture,
				strokeBounds: bounds,
				pathMetas: strokeMeta.pathMetaBuffer,
				pathMetasOffsetBytes: strokeMeta.pathMetaOffset,
				colorStops: strokeMeta.colorStopsBuffer,
				colorStopsOffsetBytes: strokeMeta.colorStopsOffset,
				transforms: transformsBuffer,
				sampleRadiusRatio: mixing.sampleRadius,
				sampleTrail: mixing.sampleTrail,
				blendStyle: mixing.blendStyle,
				falloffLut: this.brushRenderer.dabs.getFalloffLutTexture(),
				bucket,
				outColors: colors,
				outColorsOffsetBytes: firstDab * COLOR_BYTES,
			});
			const pass = encoder.beginRenderPass({
				label: "Mix Stroke Chunk Pass",
				colorAttachments: [
					{
						view: strokeView,
						clearValue: { r: 0, g: 0, b: 0, a: 0 },
						loadOp: firstDab === 0 ? "clear" : "load",
						storeOp: "store",
					},
				],
			});
			this.brushRenderer.dabs.drawMixedChunk(
				pass,
				drawState,
				firstDab,
				dabCount,
			);
			pass.end();

			if (
				isGrowing &&
				results &&
				firstDab + dabCount === freezeAt &&
				freezeAt > startDab
			) {
				this.freezeStroke(
					encoder,
					results,
					path.id,
					sessionKey,
					strokeTexture,
					bucket,
					freezeAt,
				);
			}
		}

		let texture = strokeTexture;
		if (settings.wet?.enabled) {
			// The mixed dabs are only what the wet layer starts from. Its picture
			// goes to another texture, or the pigment would be laid down twice.
			texture = this.acquireStrokeTexture(raster, "Mix Wash");
			const washView = texture.createView();
			encoder
				.beginRenderPass({
					label: "Mix Wash Clear",
					colorAttachments: [
						{
							view: washView,
							clearValue: { r: 0, g: 0, b: 0, a: 0 },
							loadOp: "clear",
							storeOp: "store",
						},
					],
				})
				.end();
			this.brushRenderer.wet.renderMixed(
				encoder,
				strokeInput,
				{ dabBuffer, colors, dabCount: dabs.count },
				{ view: washView, width: raster.width, height: raster.height },
				bounds,
				raster.zoom,
				{ transformsBindGroup, maskBindGroup },
			);
		}

		const result: MixStrokeResult = {
			key: keys?.key ?? "",
			stableKey: keys?.stableKey ?? "",
			texture,
			bounds,
			uvRect: raster.uvRect,
			opacity:
				filter.opacity *
				(settings.paintMode === "wash" ? settings.strokeOpacity : 1),
			bytes: raster.width * raster.height * 4,
		};
		if (keys && results) {
			keepMixStrokeResult(results, path.id, result);
			this.texturePool.detach(texture);
			this.frameTextures = this.frameTextures.filter(
				(borrowed) => borrowed !== texture,
			);
		}
		this.snapshot.noteDraw(bounds);
		return createLayer(result);
	}

	/** Return this frame's textures to the pool, after its last command, and those
	 *  of the results that were dropped. */
	public endFrame(results: MixStrokeResults | null): void {
		for (const texture of this.frameTextures) this.texturePool.release(texture);
		this.frameTextures = [];
		if (!results) return;
		for (const texture of results.retiredTextures) {
			this.texturePool.adopt(texture);
		}
		results.retiredTextures.length = 0;
	}

	/** Free what the submitted commands used. Call after `queue.submit()`. */
	public resetAfterSubmit(): void {
		for (const resource of this.retiredResources) resource.destroy();
		this.retiredResources = [];
		this.mixPass.retireChunkResources();
	}

	public destroy(): void {
		this.endFrame(null);
		this.resetAfterSubmit();
		this.mixPass.destroy();
	}

	/** Keep the stroke as it stands after `frozenDabs` for the next frame. */
	private freezeStroke(
		encoder: GPUCommandEncoder,
		{ growing }: MixStrokeResults,
		elementId: string,
		key: string,
		strokeTexture: GPUTexture,
		strokeBucket: GPUBuffer,
		frozenDabs: number,
	): void {
		const { width, height } = strokeTexture;
		// A stroke that is still here has the same key, and so the same size.
		const current = growing.get(elementId);
		const texture =
			current?.texture ??
			this.device.createTexture({
				label: "Mix Frozen Stroke",
				size: { width, height },
				format: this.canvasFormat,
				usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
			});
		const bucket =
			current?.bucket ??
			this.device.createBuffer({
				label: "Mix Frozen Bucket",
				size: BUCKET_BYTES,
				usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
			});
		encoder.copyTextureToTexture(
			{ texture: strokeTexture },
			{ texture },
			{ width, height },
		);
		encoder.copyBufferToBuffer(strokeBucket, 0, bucket, 0, BUCKET_BYTES);
		growing.set(elementId, {
			key,
			texture,
			bucket,
			frozenDabs,
			usedThisFrame: true,
		});
	}

	private acquireStrokeTexture(
		{ width, height }: StrokeRaster,
		label: string,
	): GPUTexture {
		const texture = this.texturePool.acquireExact(
			width,
			height,
			this.canvasFormat,
			1,
			GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
			label,
		);
		this.frameTextures.push(texture);
		return texture;
	}

	private uploadStorage(data: Float32Array, label: string): GPUBuffer {
		const buffer = this.device.createBuffer({
			label,
			size: Math.max(data.byteLength, 16),
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		this.device.queue.writeBuffer(
			buffer,
			0,
			data.buffer,
			data.byteOffset,
			data.byteLength,
		);
		this.retiredResources.push(buffer);
		return buffer;
	}
}

/**
 * The first stroke of the element that mixes in the color beneath it, or null.
 * Only dab strokes can, because the color is picked up dab by dab.
 */
export function resolveMixingStroke(
	element: AnyArtObject,
): ResolvedStrokeAppearance | null {
	return findStrokeAppearance(element, ({ mixingEnabled }) => mixingEnabled);
}

/**
 * World region that a mixing stroke reads and paints. Color travels along the
 * whole stroke, so any pixel of it may depend on any point of this region.
 */
export function computeMixStrokeBounds(
	{ settings }: ResolvedStrokeAppearance,
	worldBounds: BoundingBox,
): BoundingBox {
	return expandBounds(worldBounds, settings.properties.size?.base ?? 10);
}

/**
 * The full key and the one without the visible region. The capture ends at the
 * edge of the source, so a stroke that leaves the view resolves differently
 * once it is panned into it.
 */
function buildResultKeys(
	path: Path,
	{ filter }: ResolvedStrokeAppearance,
	bounds: BoundingBox,
	rasterScale: number,
	backdropKey: string,
	{
		texture,
		viewport,
	}: {
		readonly texture: Pick<GPUTexture, "width" | "height">;
		readonly viewport: Viewport;
	},
): { key: string; stableKey: string } {
	const params: MixStrokeResultKeyParams = {
		segments: path.segments,
		filter,
		opacity: path.opacity,
		transform: path.transform,
		distanceStart: path.distanceStart,
		distanceEnd: path.distanceEnd,
		strokeWidths: path.strokeWidths,
		strokeWidthsBaked: path.strokeWidthsBaked,
		strokeErasure: path.strokeErasure,
		rasterScale,
		backdropKey,
	};
	return {
		stableKey: buildMixStrokeResultKey(path.id, params),
		key: buildMixStrokeResultKey(path.id, {
			...params,
			bounds,
			viewport,
			canvasWidth: texture.width,
			canvasHeight: texture.height,
		}),
	};
}

/** The state to go on from, or null when the stroke has to start over. */
function resumeGrowingStroke(
	results: MixStrokeResults,
	elementId: string,
	key: string,
	dabCount: number,
): GrowingMixStroke | null {
	const stroke = results.growing.get(elementId);
	if (!stroke) return null;
	if (stroke.key !== key || stroke.frozenDabs > dabCount) {
		retireGrowingMixStroke(results, elementId);
		return null;
	}
	stroke.usedThisFrame = true;
	return stroke;
}

function createLayer({
	texture,
	bounds,
	uvRect,
	opacity,
}: MixStrokeResult): BackdropEffectLayer {
	return {
		surface: createRenderSurface(
			createBorrowedTextureRef(texture, "external"),
			{ kind: "world-aabb", bounds, uvRect },
			{
				role: "color",
				alphaMode: "premultiplied",
				opacityState: "intrinsic",
			},
		),
		opacity,
		coverage: null,
	};
}

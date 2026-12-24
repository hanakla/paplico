import type { StructuredView } from "webgpu-utils";
import type { BoundingBox, RawRGBA, Viewport } from "../../../schema";
import { translateBounds } from "../../../utils/geometry/primitives/box";
import { getVisibleWorldBounds } from "../../../utils/geometry/space/coordinates";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import { createFullscreenPipeline } from "../../PipelineFactory";
import { HDR_EDR_HEADROOM, HDR_MAX_NITS } from "../../types";
import type { BufferArena } from "../00_gpu/BufferArena";
import { bindRenderPass } from "../00_gpu/RenderPass";
import type { BlitUVRect } from "../00_gpu/RenderSurface";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import type { TexturePool } from "../00_gpu/TexturePool";
import {
	type BlitPipelines,
	type BlitSlotBindGroupCache,
	blitTexture,
} from "../02_primitives/blit";
import type { SoftProofPass } from "../02_primitives/SoftProofPass";
import { DOT_GRID_SHADER } from "./dotGrid.wgsl";
import { EXPOSURE_BLIT_SHADER } from "./exposureBlit.wgsl";

/**
 * GPU objects that put a store on screen. The pipelines are made when they are
 * first drawn with. Canvases can share one set, as long as each is submitted
 * before the next one is recorded.
 */
export interface StoreOutputPipelines {
	readonly device: GPUDevice;
	readonly canvasFormat: GPUTextureFormat;
	readonly getDotGrid: () => DotGridPipeline;
	readonly getExposure: () => ExposurePipeline;
	readonly destroy: () => void;
}

/** The store and the part of the world that it shows. */
export interface StorePicture {
	readonly texture: GPUTexture;
	/** Frames the whole texture and is not rotated. */
	readonly viewport: Viewport;
	/** World region that is drawn completely, or null for all of the store. */
	readonly bakedBounds: BoundingBox | null;
}

/** Where the canvas looks, measured in document pixels. */
export interface CanvasPlacement {
	readonly viewport: Viewport;
	readonly documentWidth: number;
	readonly documentHeight: number;
	readonly canvasPixelsPerDocumentPixel: number;
	/** Document pixels per CSS pixel. */
	readonly pixelRatio: number;
}

export interface StoreOutputOptions {
	readonly clearColor: RawRGBA;
	readonly showsDotGrid: boolean;
	/** EV stops. Undefined leaves the exposure pass out, 0 does not. */
	readonly hdrExposure: number | undefined;
	/** Ignored without a LUT, and when `hdrExposure` is set. */
	readonly softProof: SoftProofPass | null;
	readonly pixelPreview: boolean;
}

interface DotGridPipeline {
	readonly pipeline: GPURenderPipeline;
	readonly bindGroup: GPUBindGroup;
	readonly uniformBuffer: GPUBuffer;
	readonly uniformView: StructuredView;
}

interface ExposurePipeline {
	readonly pipeline: GPURenderPipeline;
	readonly bindGroupLayout: GPUBindGroupLayout;
	readonly sampler: GPUSampler;
	readonly uniformBuffer: GPUBuffer;
	readonly bindGroupBySource: WeakMap<GPUTexture, GPUBindGroup>;
}

const DOT_GRID_SPACING_CSS_PX = 24;
const DOT_GRID_RADIUS_CSS_PX = 1.1;
const DOT_GRID_COLOR: RawRGBA = { r: 0.8, g: 0.8, b: 0.82, a: 1 };

const PREMULTIPLIED_OVER_BLEND: GPUBlendState = {
	color: {
		srcFactor: "one",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
	alpha: {
		srcFactor: "one",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
};

export function createStoreOutputPipelines(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
	canvasFormat: GPUTextureFormat,
): StoreOutputPipelines {
	let dotGrid: DotGridPipeline | null = null;
	let exposure: ExposurePipeline | null = null;

	return {
		device,
		canvasFormat,
		getDotGrid: () => {
			dotGrid ??= createDotGridPipeline(device, canvasFormat);
			return dotGrid;
		},
		getExposure: () => {
			exposure ??= createExposurePipeline(
				device,
				sharedLayouts.nearestSampler,
				canvasFormat,
			);
			return exposure;
		},
		destroy: () => {
			dotGrid?.uniformBuffer.destroy();
			exposure?.uniformBuffer.destroy();
		},
	};
}

/**
 * Record what brings `store` onto `canvasTexture`: the background, the store
 * itself, and the exposure or the soft proof.
 *
 * `transformsBindGroup` only completes the render pass, no draw reads it.
 */
export function drawStoreToCanvas(
	encoder: GPUCommandEncoder,
	pipelines: StoreOutputPipelines,
	blitPipelines: BlitPipelines,
	arena: BufferArena,
	bindGroupCache: BlitSlotBindGroupCache,
	texturePool: TexturePool,
	transformsBindGroup: GPUBindGroup,
	store: StorePicture,
	placement: CanvasPlacement,
	canvasTexture: GPUTexture,
	options: StoreOutputOptions,
): void {
	const { hdrExposure } = options;
	const softProof =
		hdrExposure === undefined && options.softProof?.hasLut()
			? options.softProof
			: null;
	const postProcessSource =
		hdrExposure !== undefined || softProof
			? // The exposure and soft proof shaders stretch the whole source over the
				// canvas, so its size must be exact.
				texturePool.acquireExact(
					canvasTexture.width,
					canvasTexture.height,
					pipelines.canvasFormat,
					1,
					GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
					"Store Output Intermediate",
				)
			: null;

	const passEncoder = encoder.beginRenderPass({
		label: "Store To Canvas",
		colorAttachments: [
			{
				view: (postProcessSource ?? canvasTexture).createView(),
				clearValue: options.clearColor,
				loadOp: "clear",
				storeOp: "store",
			},
		],
	});
	// The store is transparent where nothing is drawn, so the dots stay visible
	// there.
	if (options.showsDotGrid) drawDotGrid(pipelines, passEncoder, placement);

	const pass = bindRenderPass({
		encoder: passEncoder,
		viewportUniform: arena.acquireViewportUniform(
			placement.viewport,
			placement.documentWidth,
			placement.documentHeight,
		),
		transformsBindGroup,
		targetFormat: pipelines.canvasFormat,
		cullBounds: null,
	});
	const storeBounds = computeStoreBounds(store);
	const bakedBounds = store.bakedBounds ?? storeBounds;
	blitTexture(
		blitPipelines,
		pass,
		arena,
		bindGroupCache,
		store.texture,
		mapsStoreOneToOne(store, placement, options.pixelPreview)
			? alignToCanvasPixels(bakedBounds, storeBounds, placement)
			: bakedBounds,
		1,
		computeUvRect(bakedBounds, storeBounds),
		options.pixelPreview ? "nearest" : "linear",
	);
	passEncoder.end();

	if (!postProcessSource) return;
	if (hdrExposure !== undefined) {
		applyExposure(
			encoder,
			pipelines,
			postProcessSource,
			canvasTexture.createView(),
			hdrExposure,
		);
	} else {
		softProof?.apply(
			encoder,
			postProcessSource.createView(),
			canvasTexture.createView(),
		);
	}
	texturePool.release(postProcessSource);
}

function drawDotGrid(
	pipelines: StoreOutputPipelines,
	pass: GPURenderPassEncoder,
	placement: CanvasPlacement,
): void {
	const { pipeline, bindGroup, uniformBuffer, uniformView } =
		pipelines.getDotGrid();
	// The shader works in canvas pixels. The spacing and the radius are given in
	// CSS pixels, and the view in document pixels.
	const toCanvas = placement.canvasPixelsPerDocumentPixel;
	uniformView.set({
		spacingPx: DOT_GRID_SPACING_CSS_PX * placement.pixelRatio * toCanvas,
		radiusPx: DOT_GRID_RADIUS_CSS_PX * placement.pixelRatio * toCanvas,
		...computeDotGridPhase(
			placement.documentWidth * toCanvas,
			placement.documentHeight * toCanvas,
			{ ...placement.viewport, zoom: placement.viewport.zoom * toCanvas },
		),
		colorR: DOT_GRID_COLOR.r,
		colorG: DOT_GRID_COLOR.g,
		colorB: DOT_GRID_COLOR.b,
		colorA: DOT_GRID_COLOR.a,
	});
	pipelines.device.queue.writeBuffer(uniformBuffer, 0, uniformView.arrayBuffer);

	pass.setPipeline(pipeline);
	pass.setBindGroup(0, bindGroup);
	pass.draw(3, 1, 0, 0);
}

/** Canvas position of the world origin, which a dot always sits on. */
function computeDotGridPhase(
	canvasWidth: number,
	canvasHeight: number,
	viewport: Viewport,
): { phaseX: number; phaseY: number } {
	const cos = Math.cos(viewport.rotation);
	const sin = Math.sin(viewport.rotation);
	const originX = -viewport.x * viewport.zoom;
	const originY = -viewport.y * viewport.zoom;
	return {
		phaseX: canvasWidth / 2 + (originX * cos + originY * sin),
		phaseY: canvasHeight / 2 - (-originX * sin + originY * cos),
	};
}

/** Record a copy of `source` with the HDR exposure applied, into a target of
 *  the same size. */
export function applyExposure(
	encoder: GPUCommandEncoder,
	pipelines: StoreOutputPipelines,
	source: GPUTexture,
	targetView: GPUTextureView,
	exposure: number,
): void {
	const {
		pipeline,
		bindGroupLayout,
		sampler,
		uniformBuffer,
		bindGroupBySource,
	} = pipelines.getExposure();
	pipelines.device.queue.writeBuffer(
		uniformBuffer,
		0,
		new Float32Array([exposure, HDR_MAX_NITS, HDR_EDR_HEADROOM]),
	);
	let bindGroup = bindGroupBySource.get(source);
	if (!bindGroup) {
		bindGroup = pipelines.device.createBindGroup({
			label: "Exposure BindGroup",
			layout: bindGroupLayout,
			entries: [
				{ binding: 0, resource: { buffer: uniformBuffer } },
				{ binding: 1, resource: sampler },
				{ binding: 2, resource: source.createView() },
			],
		});
		bindGroupBySource.set(source, bindGroup);
	}

	const pass = encoder.beginRenderPass({
		label: "Exposure",
		colorAttachments: [{ view: targetView, loadOp: "clear", storeOp: "store" }],
	});
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, bindGroup);
	pass.draw(6);
	pass.end();
}

function computeStoreBounds({ texture, viewport }: StorePicture): BoundingBox {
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

/** Part of the store texture that shows `region`. */
function computeUvRect(region: BoundingBox, store: BoundingBox): BlitUVRect {
	return {
		minU: (region.minX - store.minX) / store.width,
		maxU: (region.maxX - store.minX) / store.width,
		// The first row of texels lies at the largest y of the world.
		minV: (store.maxY - region.maxY) / store.height,
		maxV: (store.maxY - region.minY) / store.height,
	};
}

/** Whether each texel of the store can land on exactly one canvas pixel. */
function mapsStoreOneToOne(
	store: StorePicture,
	placement: CanvasPlacement,
	pixelPreview: boolean,
): boolean {
	return (
		!pixelPreview &&
		placement.canvasPixelsPerDocumentPixel === 1 &&
		placement.viewport.rotation === 0 &&
		store.viewport.zoom === placement.viewport.zoom
	);
}

/**
 * `region` moved by less than a pixel, so that the texels of the store land on
 * whole canvas pixels.
 */
function alignToCanvasPixels(
	region: BoundingBox,
	store: BoundingBox,
	{ viewport, documentWidth, documentHeight }: CanvasPlacement,
): BoundingBox {
	const { zoom } = viewport;
	const left = documentWidth / 2 + (store.minX - viewport.x) * zoom;
	const top = documentHeight / 2 + (viewport.y - store.maxY) * zoom;
	return translateBounds(
		region,
		(Math.round(left) - left) / zoom,
		(top - Math.round(top)) / zoom,
	);
}

function createDotGridPipeline(
	device: GPUDevice,
	canvasFormat: GPUTextureFormat,
): DotGridPipeline {
	const { module, uniformViews } = compileShaderModule(device, {
		label: "Dot Grid Shader",
		code: DOT_GRID_SHADER,
	});
	const uniformView = uniformViews.u;
	const uniformBuffer = device.createBuffer({
		label: "Dot Grid Uniforms",
		size: uniformView.arrayBuffer.byteLength,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	const bindGroupLayout = device.createBindGroupLayout({
		label: "Dot Grid BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
		],
	});
	return {
		pipeline: createFullscreenPipeline({
			device,
			label: "Dot Grid Pipeline",
			shaderModule: module,
			pipelineLayout: device.createPipelineLayout({
				label: "Dot Grid PipelineLayout",
				bindGroupLayouts: [bindGroupLayout],
			}),
			targetFormat: canvasFormat,
			blend: PREMULTIPLIED_OVER_BLEND,
			multisampleCount: 1,
		}),
		bindGroup: device.createBindGroup({
			label: "Dot Grid BindGroup",
			layout: bindGroupLayout,
			entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
		}),
		uniformBuffer,
		uniformView,
	};
}

function createExposurePipeline(
	device: GPUDevice,
	sampler: GPUSampler,
	canvasFormat: GPUTextureFormat,
): ExposurePipeline {
	const bindGroupLayout = device.createBindGroupLayout({
		label: "Exposure BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				sampler: { type: "non-filtering" },
			},
			{
				binding: 2,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "unfilterable-float" },
			},
		],
	});
	return {
		pipeline: createFullscreenPipeline({
			device,
			label: "Exposure Pipeline",
			shaderModule: device.createShaderModule({
				label: "Exposure Shader",
				code: EXPOSURE_BLIT_SHADER,
			}),
			pipelineLayout: device.createPipelineLayout({
				label: "Exposure PipelineLayout",
				bindGroupLayouts: [bindGroupLayout],
			}),
			targetFormat: canvasFormat,
			multisampleCount: 1,
		}),
		bindGroupLayout,
		sampler,
		uniformBuffer: device.createBuffer({
			label: "Exposure Uniforms",
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		}),
		bindGroupBySource: new WeakMap(),
	};
}

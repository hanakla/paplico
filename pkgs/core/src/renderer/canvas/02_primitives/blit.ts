import type { BlendMode, BoundingBox, CompositionMode } from "../../../schema";
import { computeQuadProjectiveWeights } from "../../../utils/geometry/space/quadProjection";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import {
	createFullscreenPipeline,
	RENDER_SAMPLE_COUNT,
} from "../../PipelineFactory";
import { PREMULTIPLIED_ALPHA_BLEND } from "../../shaders/bezierStrokePipeline";
import { BLEND_MODE_ORDER } from "../../shaders/blendModes.wgsl";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass, TexelRect } from "../00_gpu/RenderPass";
import type {
	BlitQuad,
	BlitUVRect,
	RenderSurface,
} from "../00_gpu/RenderSurface";
import { FULL_BLIT_UV_RECT } from "../00_gpu/RenderSurface";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	BLIT_BACKDROP_WITH_MASK_SHADER,
	BLIT_GLASS_PUNCH_SHADER,
	BLIT_SHADER,
	BLIT_WITH_MASK_CHAIN_SHADER,
	BLIT_WITH_MASK_SHADER,
	MESH_BLIT_SHADER,
	QUAD_BLIT_SHADER,
} from "./blit.wgsl";
import { COMPOSITE_SHADER } from "./composite.wgsl";

/** Per-corner rounding parameters evaluated in image local (u*w, v*h) space. */
export interface BlitCornerParams {
	width: number;
	height: number;
	/** Clamped radii in local image units, ordered TL, TR, BR, BL. */
	radii: readonly [number, number, number, number];
	/** Precomputed Bezier handle ratio k from nToFilletK(pi/2, n), ordered TL, TR, BR, BL. */
	filletK: readonly [number, number, number, number];
}

const COMPOSITION_MODE_ORDER: readonly CompositionMode[] = [
	"normal",
	"alpha-lock",
	"knockout",
];

/**
 * Structural port satisfied by `01_caches/BindGroupCache` so `02_primitives/blit`
 * reuses immutable `GPUBindGroup`s keyed by `(slotIndex, buffer, textures)`
 * across frames without coupling to concrete cache classes.
 */
export interface BlitSlotBindGroupCache {
	getOrCreate1(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup;
	getOrCreate2(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		t1: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup;
	getOrCreate3(
		slotIndex: number,
		buffer: GPUBuffer,
		t0: GPUTexture,
		t1: GPUTexture,
		t2: GPUTexture,
		create: () => GPUBindGroup,
	): GPUBindGroup;
}

/**
 * Device-lifetime compiled bind group layouts and render pipelines for all
 * 2D texture blit, projective/mesh warp, custom blend composite, mask-chain,
 * and glass/backdrop punch passes.
 */
export interface BlitPipelines {
	readonly device: GPUDevice;
	readonly sharedLayouts: SharedBindLayouts;
	readonly canvasFormat: GPUTextureFormat;

	readonly blitLayout: GPUBindGroupLayout;
	readonly blitWithMaskLayout: GPUBindGroupLayout;
	readonly maskChainLayout: GPUBindGroupLayout;
	readonly compositeLayout: GPUBindGroupLayout;

	readonly blit: GPURenderPipeline;
	readonly blitRgba8: GPURenderPipeline;
	readonly blitRgba16Float: GPURenderPipeline;
	readonly blitReplace: GPURenderPipeline;
	readonly blitRgba8Replace: GPURenderPipeline;
	readonly blitRgba16FloatReplace: GPURenderPipeline;
	readonly blitRgba32Float: GPURenderPipeline;
	readonly quadBlit: GPURenderPipeline;
	readonly meshBlit: GPURenderPipeline;
	readonly composite: GPURenderPipeline;
	readonly blitWithMask: GPURenderPipeline;
	readonly blitWithMaskChain: GPURenderPipeline;
	readonly blitGlassPunch: GPURenderPipeline;
	readonly blitBackdropPunch: GPURenderPipeline;
	readonly blitBackdropCoverage: GPURenderPipeline;
	readonly blitBackdropWithMask: GPURenderPipeline;
}

export interface BlendSurfaceOptions {
	readonly sourceTexture: GPUTexture;
	/** Null when nothing lies beneath the surface in its target. */
	readonly backdropTexture: GPUTexture | null;
	readonly parentBackdropTexture?: GPUTexture | null;
	readonly bounds: BoundingBox;
	readonly uvRect?: BlitUVRect;
	readonly blendMode: BlendMode;
	readonly compositionMode?: CompositionMode;
	readonly opacity?: number;
}

export interface MaskChainSlot {
	readonly textureView: GPUTextureView;
	readonly bounds: BoundingBox;
	readonly atlasRect?: TexelRect | null;
	readonly inverted?: boolean;
}

const BLIT_F32_COUNT = 24;
const QUAD_BLIT_F32_COUNT = 32;
const MESH_BLIT_F32_COUNT = 20;
const MESH_BLIT_FLOATS_PER_VERTEX = 4;
const MESH_BLIT_VERTEX_STRIDE_BYTES = MESH_BLIT_FLOATS_PER_VERTEX * 4;
const MASK_BLIT_F32_COUNT = 16;
const MASK_CHAIN_MAX_SLOTS = 4;
const MASK_CHAIN_F32_COUNT = 36;
const GLASS_PUNCH_F32_COUNT = 12;
const COMPOSITE_ELEM_COUNT = 12;

const REPLACE_BLEND: GPUBlendState = {
	color: {
		srcFactor: "one",
		dstFactor: "zero",
		operation: "add",
	},
	alpha: {
		srcFactor: "one",
		dstFactor: "zero",
		operation: "add",
	},
};

const PUNCH_BLEND: GPUBlendState = {
	color: {
		srcFactor: "zero",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
	alpha: {
		srcFactor: "zero",
		dstFactor: "one-minus-src-alpha",
		operation: "add",
	},
};

const COVERAGE_UNION_BLEND: GPUBlendState = {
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

const ADDITIVE_BLEND: GPUBlendState = {
	color: {
		srcFactor: "one",
		dstFactor: "one",
		operation: "add",
	},
	alpha: {
		srcFactor: "one",
		dstFactor: "one",
		operation: "add",
	},
};

const BLEND_MODE_INDEX = new Map<BlendMode, number>(
	BLEND_MODE_ORDER.map((mode, index) => [mode, index]),
);
const COMPOSITION_MODE_INDEX = new Map<CompositionMode, number>(
	COMPOSITION_MODE_ORDER.map((mode, index) => [mode, index]),
);

// Module-level scratch views reused synchronously per writeBuffer call to avoid heap churn.
const _blitScratch = new Float32Array(BLIT_F32_COUNT);
const _quadBlitScratch = new Float32Array(QUAD_BLIT_F32_COUNT);
const _meshBlitScratch = new Float32Array(MESH_BLIT_F32_COUNT);
const _maskBlitScratch = new Float32Array(MASK_BLIT_F32_COUNT);
const _maskChainScratch = new Float32Array(MASK_CHAIN_F32_COUNT);
const _glassPunchScratch = new Float32Array(GLASS_PUNCH_F32_COUNT);
const _compositeBuffer = new ArrayBuffer(COMPOSITE_ELEM_COUNT * 4);
const _compositeF32Scratch = new Float32Array(_compositeBuffer);
const _compositeU32Scratch = new Uint32Array(_compositeBuffer);

export function createBlitPipelines(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
	canvasFormat: GPUTextureFormat,
): BlitPipelines {
	const blitLayout = device.createBindGroupLayout({
		label: "Blit BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				sampler: {},
			},
			{
				binding: 2,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
		],
	});

	const blitWithMaskLayout = device.createBindGroupLayout({
		label: "BlitWithMask BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				sampler: {},
			},
			{
				binding: 2,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
			{
				binding: 3,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
		],
	});

	const maskChainLayout = device.createBindGroupLayout({
		label: "MaskChain BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
		],
	});

	const compositeLayout = device.createBindGroupLayout({
		label: "Composite BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				sampler: {},
			},
			{
				binding: 2,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
			{
				binding: 3,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
			{
				binding: 4,
				visibility: GPUShaderStage.FRAGMENT,
				texture: {},
			},
		],
	});

	const blitPipelineLayout = device.createPipelineLayout({
		label: "Blit PipelineLayout",
		bindGroupLayouts: [sharedLayouts.viewport, blitLayout],
	});
	const compositePipelineLayout = device.createPipelineLayout({
		label: "Composite PipelineLayout",
		bindGroupLayouts: [sharedLayouts.viewport, compositeLayout],
	});
	const blitWithMaskPipelineLayout = device.createPipelineLayout({
		label: "BlitWithMask PipelineLayout",
		bindGroupLayouts: [
			sharedLayouts.viewport,
			blitWithMaskLayout,
			sharedLayouts.mask,
		],
	});
	const blitGlassPunchPipelineLayout = device.createPipelineLayout({
		label: "BlitGlassPunch PipelineLayout",
		bindGroupLayouts: [sharedLayouts.viewport, blitWithMaskLayout],
	});
	const blitWithMaskChainPipelineLayout = device.createPipelineLayout({
		label: "BlitWithMaskChain PipelineLayout",
		bindGroupLayouts: [
			sharedLayouts.viewport,
			blitWithMaskLayout,
			maskChainLayout,
		],
	});

	const blitShaderModule = compileShaderModule(device, {
		label: "Blit Shader",
		code: BLIT_SHADER,
	}).module;
	const quadBlitShaderModule = compileShaderModule(device, {
		label: "Quad Blit Shader",
		code: QUAD_BLIT_SHADER,
	}).module;
	const meshBlitShaderModule = compileShaderModule(device, {
		label: "Mesh Blit Shader",
		code: MESH_BLIT_SHADER,
	}).module;
	const compositeShaderModule = compileShaderModule(device, {
		label: "Composite Shader",
		code: COMPOSITE_SHADER,
	}).module;
	const blitWithMaskShaderModule = compileShaderModule(device, {
		label: "BlitWithMask Shader",
		code: BLIT_WITH_MASK_SHADER,
	}).module;
	const blitGlassPunchShaderModule = compileShaderModule(device, {
		label: "BlitGlassPunch Shader",
		code: BLIT_GLASS_PUNCH_SHADER,
	}).module;
	const blitWithMaskChainShaderModule = compileShaderModule(device, {
		label: "BlitWithMaskChain Shader",
		code: BLIT_WITH_MASK_CHAIN_SHADER,
	}).module;
	const blitBackdropWithMaskShaderModule = compileShaderModule(device, {
		label: "BlitBackdropWithMask Shader",
		code: BLIT_BACKDROP_WITH_MASK_SHADER,
	}).module;

	const blit = createFullscreenPipeline({
		device,
		label: "Blit Pipeline",
		shaderModule: blitShaderModule,
		pipelineLayout: blitPipelineLayout,
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});
	const blitRgba8 =
		canvasFormat === "rgba8unorm" && RENDER_SAMPLE_COUNT === 1
			? blit
			: createFullscreenPipeline({
					device,
					label: "Blit Pipeline (RGBA8)",
					shaderModule: blitShaderModule,
					pipelineLayout: blitPipelineLayout,
					targetFormat: "rgba8unorm",
					blend: PREMULTIPLIED_ALPHA_BLEND,
					multisampleCount: 1,
				});
	const blitRgba16Float =
		canvasFormat === "rgba16float" && RENDER_SAMPLE_COUNT === 1
			? blit
			: createFullscreenPipeline({
					device,
					label: "Blit Pipeline (RGBA16Float)",
					shaderModule: blitShaderModule,
					pipelineLayout: blitPipelineLayout,
					targetFormat: "rgba16float",
					blend: PREMULTIPLIED_ALPHA_BLEND,
					multisampleCount: 1,
				});

	const blitReplace = createFullscreenPipeline({
		device,
		label: "Blit Replace Pipeline",
		shaderModule: blitShaderModule,
		pipelineLayout: blitPipelineLayout,
		targetFormat: canvasFormat,
		blend: REPLACE_BLEND,
	});
	const blitRgba8Replace =
		canvasFormat === "rgba8unorm" && RENDER_SAMPLE_COUNT === 1
			? blitReplace
			: createFullscreenPipeline({
					device,
					label: "Blit Replace Pipeline (RGBA8)",
					shaderModule: blitShaderModule,
					pipelineLayout: blitPipelineLayout,
					targetFormat: "rgba8unorm",
					blend: REPLACE_BLEND,
					multisampleCount: 1,
				});
	const blitRgba16FloatReplace =
		canvasFormat === "rgba16float" && RENDER_SAMPLE_COUNT === 1
			? blitReplace
			: createFullscreenPipeline({
					device,
					label: "Blit Replace Pipeline (RGBA16Float)",
					shaderModule: blitShaderModule,
					pipelineLayout: blitPipelineLayout,
					targetFormat: "rgba16float",
					blend: REPLACE_BLEND,
					multisampleCount: 1,
				});

	const blitRgba32Float = createFullscreenPipeline({
		device,
		label: "Blit Pipeline (RGBA32Float)",
		shaderModule: blitShaderModule,
		pipelineLayout: blitPipelineLayout,
		targetFormat: "rgba32float",
		blend: undefined,
		multisampleCount: 1,
	});

	const quadBlit = createFullscreenPipeline({
		device,
		label: "Quad Blit Pipeline",
		shaderModule: quadBlitShaderModule,
		pipelineLayout: blitPipelineLayout,
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});

	const meshBlit = device.createRenderPipeline({
		label: "Mesh Blit Pipeline",
		layout: blitPipelineLayout,
		vertex: {
			module: meshBlitShaderModule,
			entryPoint: "vertexMain",
			buffers: [
				{
					arrayStride: MESH_BLIT_VERTEX_STRIDE_BYTES,
					attributes: [
						{ shaderLocation: 0, offset: 0, format: "float32x2" },
						{ shaderLocation: 1, offset: 8, format: "float32x2" },
					],
				},
			],
		},
		fragment: {
			module: meshBlitShaderModule,
			entryPoint: "fragmentMain",
			targets: [{ format: canvasFormat, blend: PREMULTIPLIED_ALPHA_BLEND }],
		},
		primitive: { topology: "triangle-list" },
		multisample: { count: RENDER_SAMPLE_COUNT },
	});

	const composite = createFullscreenPipeline({
		device,
		label: "Composite Pipeline",
		shaderModule: compositeShaderModule,
		pipelineLayout: compositePipelineLayout,
		targetFormat: canvasFormat,
		blend: REPLACE_BLEND,
	});

	const blitWithMask = createFullscreenPipeline({
		device,
		label: "BlitWithMask Pipeline",
		shaderModule: blitWithMaskShaderModule,
		pipelineLayout: blitWithMaskPipelineLayout,
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});

	const blitWithMaskChain = createFullscreenPipeline({
		device,
		label: "BlitWithMaskChain Pipeline",
		shaderModule: blitWithMaskChainShaderModule,
		pipelineLayout: blitWithMaskChainPipelineLayout,
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});

	const blitGlassPunch = createFullscreenPipeline({
		device,
		label: "BlitGlassPunch Pipeline",
		shaderModule: blitGlassPunchShaderModule,
		pipelineLayout: blitGlassPunchPipelineLayout,
		targetFormat: canvasFormat,
		blend: PUNCH_BLEND,
	});

	const blitBackdropPunch = createFullscreenPipeline({
		device,
		label: "BlitBackdropPunch Pipeline",
		shaderModule: blitBackdropWithMaskShaderModule,
		pipelineLayout: blitWithMaskChainPipelineLayout,
		targetFormat: canvasFormat,
		fragmentEntryPoint: "fragmentPunch",
		blend: PUNCH_BLEND,
	});

	const blitBackdropCoverage = createFullscreenPipeline({
		device,
		label: "BlitBackdropCoverage Pipeline",
		shaderModule: blitBackdropWithMaskShaderModule,
		pipelineLayout: blitWithMaskChainPipelineLayout,
		targetFormat: canvasFormat,
		fragmentEntryPoint: "fragmentPunch",
		blend: COVERAGE_UNION_BLEND,
	});

	const blitBackdropWithMask = createFullscreenPipeline({
		device,
		label: "BlitBackdropWithMask Pipeline",
		shaderModule: blitBackdropWithMaskShaderModule,
		pipelineLayout: blitWithMaskChainPipelineLayout,
		targetFormat: canvasFormat,
		blend: ADDITIVE_BLEND,
	});

	return {
		device,
		sharedLayouts,
		canvasFormat,
		blitLayout,
		blitWithMaskLayout,
		maskChainLayout,
		compositeLayout,
		blit,
		blitRgba8,
		blitRgba16Float,
		blitReplace,
		blitRgba8Replace,
		blitRgba16FloatReplace,
		blitRgba32Float,
		quadBlit,
		meshBlit,
		composite,
		blitWithMask,
		blitWithMaskChain,
		blitGlassPunch,
		blitBackdropPunch,
		blitBackdropCoverage,
		blitBackdropWithMask,
	};
}

/**
 * `rgba32float` always gets its unblended pipeline. A format that no pipeline
 * was compiled for gets the one of the canvas.
 */
export function selectBlitPipeline(
	pipelines: BlitPipelines,
	targetFormat: GPUTextureFormat,
	replace = false,
): GPURenderPipeline {
	if (targetFormat === "rgba32float") {
		return pipelines.blitRgba32Float;
	}
	if (replace) {
		if (targetFormat === pipelines.canvasFormat) return pipelines.blitReplace;
		if (targetFormat === "rgba8unorm") return pipelines.blitRgba8Replace;
		if (targetFormat === "rgba16float") return pipelines.blitRgba16FloatReplace;
		return pipelines.blitReplace;
	}
	if (targetFormat === pipelines.canvasFormat) return pipelines.blit;
	if (targetFormat === "rgba8unorm") return pipelines.blitRgba8;
	if (targetFormat === "rgba16float") return pipelines.blitRgba16Float;
	return pipelines.blit;
}

export function blitTexture(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	texture: GPUTexture,
	bounds: BoundingBox,
	opacity = 1,
	uvRect: BlitUVRect = FULL_BLIT_UV_RECT,
	sampling: "linear" | "nearest" = "linear",
	cornerRounding?: BlitCornerParams,
	replace = false,
): void {
	const f = _blitScratch;
	f[0] = bounds.minX;
	f[1] = bounds.minY;
	f[2] = bounds.maxX;
	f[3] = bounds.maxY;
	f[4] = opacity;
	f[5] = 0;
	f[6] = 0;
	f[7] = 0;
	f[8] = uvRect.minU;
	f[9] = uvRect.minV;
	f[10] = uvRect.maxU;
	f[11] = uvRect.maxV;
	writeCornerParams(f, 12, cornerRounding);

	const slot = arena.writeUniform(f);
	// Nearest-sampled blits (e.g. PixelPreview) build their bind group directly
	// so `getOrCreate1` stays exclusively bound to `linearSampler`.
	const bindGroup =
		sampling === "nearest"
			? pipelines.device.createBindGroup({
					label: "Blit Nearest BindGroup",
					layout: pipelines.blitLayout,
					entries: [
						{ binding: 0, resource: { buffer: slot.buffer } },
						{ binding: 1, resource: pipelines.sharedLayouts.nearestSampler },
						{ binding: 2, resource: texture.createView() },
					],
				})
			: bindGroups.getOrCreate1(slot.slotIndex, slot.buffer, texture, () =>
					pipelines.device.createBindGroup({
						label: "Blit BindGroup",
						layout: pipelines.blitLayout,
						entries: [
							{ binding: 0, resource: { buffer: slot.buffer } },
							{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
							{ binding: 2, resource: texture.createView() },
						],
					}),
				);

	pass.encoder.setPipeline(
		selectBlitPipeline(pipelines, pass.targetFormat, replace),
	);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, bindGroup);
	pass.encoder.draw(6, 1, 0, 0);
}

/**
 * Draw `texture` onto a 4-corner world-space quadrilateral (`TL -> TR -> BR -> BL`)
 * with projective homography UV interpolation.
 */
export function blitQuad(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	texture: GPUTexture,
	corners: BlitQuad,
	opacity = 1,
	uvRect: BlitUVRect = FULL_BLIT_UV_RECT,
	cornerRounding?: BlitCornerParams,
): void {
	const f = _quadBlitScratch;
	const q = computeQuadProjectiveWeights(corners);
	f[0] = corners[0].x;
	f[1] = corners[0].y;
	f[2] = corners[1].x;
	f[3] = corners[1].y;
	f[4] = corners[2].x;
	f[5] = corners[2].y;
	f[6] = corners[3].x;
	f[7] = corners[3].y;
	f[8] = opacity;
	f[9] = 0;
	f[10] = 0;
	f[11] = 0;
	f[12] = uvRect.minU;
	f[13] = uvRect.minV;
	f[14] = uvRect.maxU;
	f[15] = uvRect.maxV;
	f[16] = q[0];
	f[17] = q[1];
	f[18] = q[2];
	f[19] = q[3];
	writeCornerParams(f, 20, cornerRounding);

	const slot = arena.writeUniform(f);
	const bindGroup = bindGroups.getOrCreate1(
		slot.slotIndex,
		slot.buffer,
		texture,
		() =>
			pipelines.device.createBindGroup({
				label: "Quad Blit BindGroup",
				layout: pipelines.blitLayout,
				entries: [
					{ binding: 0, resource: { buffer: slot.buffer } },
					{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
					{ binding: 2, resource: texture.createView() },
				],
			}),
	);

	pass.encoder.setPipeline(pipelines.quadBlit);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, bindGroup);
	pass.encoder.draw(6, 1, 0, 0);
}

/**
 * Draw `texture` onto a tessellated triangle-list mesh of interleaved
 * `[worldX, worldY, u, v]` vertices. Fewer than three draw nothing.
 */
export function blitMesh(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	texture: GPUTexture,
	vertices: Float32Array,
	opacity = 1,
	uvRect: BlitUVRect = FULL_BLIT_UV_RECT,
	cornerRounding?: BlitCornerParams,
): void {
	if (vertices.length < MESH_BLIT_FLOATS_PER_VERTEX * 3) return;
	const vertexSlice = arena.uploadVertices(
		vertices,
		MESH_BLIT_VERTEX_STRIDE_BYTES,
	);
	if (!vertexSlice || vertexSlice.vertexCount < 3) return;

	const f = _meshBlitScratch;
	f[0] = opacity;
	f[1] = 0;
	f[2] = 0;
	f[3] = 0;
	f[4] = uvRect.minU;
	f[5] = uvRect.minV;
	f[6] = uvRect.maxU;
	f[7] = uvRect.maxV;
	writeCornerParams(f, 8, cornerRounding);

	const slot = arena.writeUniform(f);
	const bindGroup = bindGroups.getOrCreate1(
		slot.slotIndex,
		slot.buffer,
		texture,
		() =>
			pipelines.device.createBindGroup({
				label: "Mesh Blit BindGroup",
				layout: pipelines.blitLayout,
				entries: [
					{ binding: 0, resource: { buffer: slot.buffer } },
					{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
					{ binding: 2, resource: texture.createView() },
				],
			}),
	);

	pass.encoder.setPipeline(pipelines.meshBlit);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, bindGroup);
	pass.encoder.setVertexBuffer(
		0,
		vertexSlice.buffer,
		vertexSlice.byteOffset,
		vertexSlice.byteLength,
	);
	pass.encoder.draw(vertexSlice.vertexCount, 1, 0, 0);
}

/** Draw a surface where its placement puts it. `sampling` and `replace` do not
 *  apply to a `world-quad`. */
export function blitRenderSurface(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	surface: RenderSurface,
	opacity = 1,
	sampling: "linear" | "nearest" = "linear",
	cornerRounding?: BlitCornerParams,
	replace = false,
): void {
	const { placement } = surface;
	if (placement.kind === "world-quad") {
		blitQuad(
			pipelines,
			pass,
			arena,
			bindGroups,
			surface.texture.texture,
			placement.quad,
			opacity,
			placement.uvRect,
			cornerRounding,
		);
		return;
	}
	blitTexture(
		pipelines,
		pass,
		arena,
		bindGroups,
		surface.texture.texture,
		placement.bounds,
		opacity,
		placement.uvRect,
		sampling,
		cornerRounding,
		replace,
	);
}

/**
 * Composite `sourceTexture` over `backdropTexture` (and optional
 * `parentBackdropTexture` for pass-through / knockout offscreen containers)
 * using any of the 16 W3C blend modes and 3 composition modes.
 */
export function blendSurface(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	options: BlendSurfaceOptions,
): void {
	const {
		sourceTexture,
		backdropTexture,
		parentBackdropTexture,
		bounds,
		uvRect,
		blendMode,
		compositionMode = "normal",
		opacity = 1,
	} = options;

	const f = _compositeF32Scratch;
	const u = _compositeU32Scratch;
	f[0] = bounds.minX;
	f[1] = bounds.minY;
	f[2] = bounds.maxX;
	f[3] = bounds.maxY;
	u[4] = resolveBlendModeIndex(blendMode);
	u[5] = resolveCompositionModeIndex(compositionMode);
	f[6] = opacity;
	f[7] = uvRect ? uvRect.maxU - uvRect.minU : 1;
	f[8] = uvRect ? uvRect.maxV - uvRect.minV : 1;
	u[9] = 0;
	u[10] = 0;
	u[11] = 0;

	const slot = arena.writeUniform(_compositeBuffer);
	// SharedBindLayouts.dummyPaintTexture is a 1x1 zero-initialized transparent
	// rgba8unorm texture, matching COMPOSITE_SHADER's isolated base fallback.
	const { dummyPaintTexture } = pipelines.sharedLayouts;
	const effectiveParent = parentBackdropTexture ?? dummyPaintTexture;
	const effectiveBackdrop = backdropTexture ?? dummyPaintTexture;

	const bindGroup = bindGroups.getOrCreate3(
		slot.slotIndex,
		slot.buffer,
		sourceTexture,
		effectiveBackdrop,
		effectiveParent,
		() =>
			pipelines.device.createBindGroup({
				label: "Composite BindGroup",
				layout: pipelines.compositeLayout,
				entries: [
					{ binding: 0, resource: { buffer: slot.buffer } },
					{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
					{ binding: 2, resource: sourceTexture.createView() },
					{ binding: 3, resource: effectiveBackdrop.createView() },
					{ binding: 4, resource: effectiveParent.createView() },
				],
			}),
	);

	pass.encoder.setPipeline(pipelines.composite);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, bindGroup);
	pass.encoder.draw(6, 1, 0, 0);
}

/**
 * Draw `texture` while multiplying coverage across up to
 * `MASK_CHAIN_MAX_SLOTS` world-space masks in a single fragment pass. Unused slots bind
 * `sharedLayouts.dummyMaskTexture` with the `boundsMin == boundsMax` sentinel.
 */
export function blitWithMaskChain(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	texture: GPUTexture,
	bounds: BoundingBox,
	masks: readonly MaskChainSlot[],
	opacity = 1,
	uvRect: BlitUVRect = FULL_BLIT_UV_RECT,
): void {
	if (masks.length > MASK_CHAIN_MAX_SLOTS) {
		throw new RangeError(
			`blitWithMaskChain supports at most ${MASK_CHAIN_MAX_SLOTS} mask slots per pass (got ${masks.length})`,
		);
	}

	const f = _maskBlitScratch;
	f[0] = bounds.minX;
	f[1] = bounds.minY;
	f[2] = bounds.maxX;
	f[3] = bounds.maxY;
	f[4] = opacity;
	f[5] = 0;
	f[6] = 0;
	f[7] = 0;
	f[8] = uvRect.minU;
	f[9] = uvRect.minV;
	f[10] = uvRect.maxU;
	f[11] = uvRect.maxV;
	f[12] = 0;
	f[13] = 0;
	f[14] = 0;
	f[15] = 0;

	const blitSlot = arena.writeUniform(f);
	const dummyMaskTexture = pipelines.sharedLayouts.dummyMaskTexture;
	const dummyMaskView = pipelines.sharedLayouts.dummyMaskTextureView;

	const blitBindGroup = bindGroups.getOrCreate2(
		blitSlot.slotIndex,
		blitSlot.buffer,
		texture,
		dummyMaskTexture,
		() =>
			pipelines.device.createBindGroup({
				label: "MaskChain Source BindGroup",
				layout: pipelines.blitWithMaskLayout,
				entries: [
					{ binding: 0, resource: { buffer: blitSlot.buffer } },
					{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
					{ binding: 2, resource: texture.createView() },
					{ binding: 3, resource: dummyMaskView },
				],
			}),
	);

	const maskChainBindGroup = buildMaskChainBindGroup(pipelines, arena, masks);

	pass.encoder.setPipeline(pipelines.blitWithMaskChain);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, blitBindGroup);
	pass.encoder.setBindGroup(2, maskChainBindGroup);
	pass.encoder.draw(6, 1, 0, 0);
}

/**
 * Scale down destination pixels by `(1 - punch)` before a picture that already
 * holds its backdrop is drawn over them, so total destination weight lands on
 * `(1 - coverage * opacity)` inside its coverage while keeping plain src-over
 * where downstream filters spread.
 */
export function punchGlassCoverage(
	pipelines: BlitPipelines,
	pass: RenderPass,
	arena: BufferArena,
	bindGroups: BlitSlotBindGroupCache,
	sourceTexture: GPUTexture,
	coverageTexture: GPUTexture,
	bounds: BoundingBox,
	opacity = 1,
	uvRect: BlitUVRect = FULL_BLIT_UV_RECT,
): void {
	const f = _glassPunchScratch;
	f[0] = bounds.minX;
	f[1] = bounds.minY;
	f[2] = bounds.maxX;
	f[3] = bounds.maxY;
	f[4] = opacity;
	f[5] = 0;
	f[6] = 0;
	f[7] = 0;
	f[8] = uvRect.minU;
	f[9] = uvRect.minV;
	f[10] = uvRect.maxU;
	f[11] = uvRect.maxV;

	const slot = arena.writeUniform(f);
	const bindGroup = bindGroups.getOrCreate2(
		slot.slotIndex,
		slot.buffer,
		sourceTexture,
		coverageTexture,
		() =>
			pipelines.device.createBindGroup({
				label: "Glass Punch BindGroup",
				layout: pipelines.blitWithMaskLayout,
				entries: [
					{ binding: 0, resource: { buffer: slot.buffer } },
					{ binding: 1, resource: pipelines.sharedLayouts.linearSampler },
					{ binding: 2, resource: sourceTexture.createView() },
					{ binding: 3, resource: coverageTexture.createView() },
				],
			}),
	);

	pass.encoder.setPipeline(pipelines.blitGlassPunch);
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, bindGroup);
	pass.encoder.draw(6, 1, 0, 0);
}

export function buildMaskChainBindGroup(
	pipelines: BlitPipelines,
	arena: BufferArena,
	masks: readonly MaskChainSlot[],
): GPUBindGroup {
	const chain = _maskChainScratch;
	chain.fill(0);
	for (let i = 0; i < masks.length; i++) {
		const mask = masks[i];
		const boundsOffset = i * 4;
		chain[boundsOffset] = mask.bounds.minX;
		chain[boundsOffset + 1] = mask.bounds.minY;
		chain[boundsOffset + 2] = mask.bounds.maxX;
		chain[boundsOffset + 3] = mask.bounds.maxY;
		chain[16 + i] = mask.inverted ? 1 : 0;
		if (mask.atlasRect) {
			const rectOffset = 20 + i * 4;
			chain[rectOffset] = mask.atlasRect.x;
			chain[rectOffset + 1] = mask.atlasRect.y;
			chain[rectOffset + 2] = mask.atlasRect.width;
			chain[rectOffset + 3] = mask.atlasRect.height;
		}
	}

	const chainSlot = arena.writeUniform(chain);
	const dummyMaskView = pipelines.sharedLayouts.dummyMaskTextureView;
	return pipelines.device.createBindGroup({
		label: "MaskChain BindGroup",
		layout: pipelines.maskChainLayout,
		entries: [
			{ binding: 0, resource: { buffer: chainSlot.buffer } },
			{ binding: 1, resource: masks[0]?.textureView ?? dummyMaskView },
			{ binding: 2, resource: masks[1]?.textureView ?? dummyMaskView },
			{ binding: 3, resource: masks[2]?.textureView ?? dummyMaskView },
			{ binding: 4, resource: masks[3]?.textureView ?? dummyMaskView },
			{ binding: 5, resource: pipelines.sharedLayouts.linearSampler },
		],
	});
}

function writeCornerParams(
	out: Float32Array,
	offset: number,
	corners?: BlitCornerParams,
): void {
	if (!corners) {
		out.fill(0, offset, offset + 12);
		return;
	}
	out[offset] = corners.width;
	out[offset + 1] = corners.height;
	out[offset + 2] = 0;
	out[offset + 3] = 0;
	out[offset + 4] = corners.radii[0];
	out[offset + 5] = corners.radii[1];
	out[offset + 6] = corners.radii[2];
	out[offset + 7] = corners.radii[3];
	out[offset + 8] = corners.filletK[0];
	out[offset + 9] = corners.filletK[1];
	out[offset + 10] = corners.filletK[2];
	out[offset + 11] = corners.filletK[3];
}

function resolveBlendModeIndex(blendMode: BlendMode): number {
	return BLEND_MODE_INDEX.get(blendMode) ?? 0;
}

function resolveCompositionModeIndex(compositionMode: CompositionMode): number {
	return COMPOSITION_MODE_INDEX.get(compositionMode) ?? 0;
}

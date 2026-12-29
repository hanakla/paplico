import type { Viewport } from "../../../schema";
import {
	computeQuadProjectiveWeights,
	quadOfBounds,
} from "../../../utils/geometry/space/quadProjection";
import {
	compileShaderModule,
	type StructuredView,
} from "../../../utils/wgpu-utils";
import { createFullscreenPipeline } from "../../PipelineFactory";
import { PREMULTIPLIED_ALPHA_BLEND } from "../../shaders/bezierStrokePipeline";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { BackdropSample, BackdropTarget } from "./BackdropSnapshot";
import type { BakedSolid } from "./bakeSolidMesh";
import type { FilterUnderlay } from "./FilterRenderer";
import {
	GLASS_COVERAGE_CUT_SHADER,
	GLASS_REFRACTION_SHADER,
	GLASS_UNDERLAY_SHADER,
} from "./glass.wgsl";

/** What glass solids are drawn with into targets of one format. */
export interface GlassPipelines {
	readonly device: GPUDevice;
	readonly sampler: GPUSampler;
	readonly refractionLayout: GPUBindGroupLayout;
	/** Scales the target by what the solid leaves uncovered. */
	readonly punch: GPURenderPipeline;
	/** Adds the refracted picture to the punched target. */
	readonly refraction: GPURenderPipeline;
	/** Unites the coverage of several solids in a texture of its own. */
	readonly coverage: GPURenderPipeline;
	readonly cutLayout: GPUBindGroupLayout;
	readonly cut: GPURenderPipeline;
	readonly underlayLayout: GPUBindGroupLayout;
	readonly underlay: GPURenderPipeline;
	/** Written before each draw, and copied into the arena. */
	readonly refractionUniforms: StructuredView;
	readonly underlayUniforms: StructuredView;
}

const PUNCH_BLEND: GPUBlendState = {
	color: { srcFactor: "zero", dstFactor: "one-minus-src-alpha" },
	alpha: { srcFactor: "zero", dstFactor: "one-minus-src-alpha" },
};
const ADD_BLEND: GPUBlendState = {
	color: { srcFactor: "one", dstFactor: "one" },
	alpha: { srcFactor: "one", dstFactor: "one" },
};
/** The glass keeps its weight, and what goes beneath fills what it leaves. */
const DESTINATION_OVER_BLEND: GPUBlendState = {
	color: { srcFactor: "one-minus-dst-alpha", dstFactor: "one" },
	alpha: { srcFactor: "one-minus-dst-alpha", dstFactor: "one" },
};
const TRANSPARENT = { r: 0, g: 0, b: 0, a: 0 };

export function createGlassPipelines(
	device: GPUDevice,
	targetFormat: GPUTextureFormat,
): GlassPipelines {
	const refraction = compileShaderModule(device, {
		label: "Glass Refraction Shader",
		code: GLASS_REFRACTION_SHADER,
	});
	const refractionLayout = device.createBindGroupLayout({
		label: "Refraction Bind Group Layout",
		entries: [
			{
				// The vertex stage reads the projected quad from the same block.
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			createSamplerEntry(1),
			...[2, 3, 4, 5].map(createTextureEntry),
		],
	});
	const cut = compileShaderModule(device, {
		label: "Glass Coverage Cut Shader",
		code: GLASS_COVERAGE_CUT_SHADER,
	});
	const cutLayout = device.createBindGroupLayout({
		label: "Coverage Cut Bind Group Layout",
		entries: [0, 1].map(createTextureEntry),
	});
	const underlay = compileShaderModule(device, {
		label: "Glass Underlay Shader",
		code: GLASS_UNDERLAY_SHADER,
	});
	const underlayLayout = device.createBindGroupLayout({
		label: "Glass Underlay Bind Group Layout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			createSamplerEntry(1),
			createTextureEntry(2),
		],
	});

	const createPipeline = (
		label: string,
		shaderModule: GPUShaderModule,
		layout: GPUBindGroupLayout,
		blend?: GPUBlendState,
		fragmentEntryPoint?: string,
	): GPURenderPipeline =>
		createFullscreenPipeline({
			device,
			label,
			shaderModule,
			pipelineLayout: device.createPipelineLayout({
				label: `${label} Layout`,
				bindGroupLayouts: [layout],
			}),
			targetFormat,
			blend,
			fragmentEntryPoint,
			multisampleCount: 1,
		});
	return {
		device,
		sampler: device.createSampler({
			label: "Refraction Sampler",
			magFilter: "linear",
			minFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		}),
		refractionLayout,
		punch: createPipeline(
			"Refraction Punch Pipeline",
			refraction.module,
			refractionLayout,
			PUNCH_BLEND,
			"fragmentPunch",
		),
		refraction: createPipeline(
			"Refraction Pipeline",
			refraction.module,
			refractionLayout,
			ADD_BLEND,
		),
		coverage: createPipeline(
			"Refraction Coverage Pipeline",
			refraction.module,
			refractionLayout,
			PREMULTIPLIED_ALPHA_BLEND,
			"fragmentCoverageWrite",
		),
		cutLayout,
		cut: createPipeline("Coverage Cut Pipeline", cut.module, cutLayout),
		underlayLayout,
		underlay: createPipeline(
			"Glass Underlay Pipeline",
			underlay.module,
			underlayLayout,
			DESTINATION_OVER_BLEND,
		),
		refractionUniforms: refraction.uniformViews.uniforms,
		underlayUniforms: underlay.uniformViews.uniforms,
	};
}

/**
 * Draw one glass solid refracting `backdrop` into `destination`, whose top left
 * shows `view`. A solid without refraction data draws nothing. `load` keeps the
 * content of the destination, and `coverage` also receives the shape of the
 * solid.
 *
 * Two draws replace the target: the first scales it by what the solid leaves
 * uncovered, and the second adds the refracted picture. Texels outside the solid
 * stay as they are, because the backdrop can be older than the target.
 */
export function encodeGlassSolid(
	pipelines: GlassPipelines,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	destination: GPUTextureView,
	load: boolean,
	view: BackdropTarget,
	{ refraction, uvRect, quad: placedQuad, bounds, texture }: BakedSolid,
	backdrop: BackdropSample,
	coverage?: { readonly view: GPUTextureView; readonly load: boolean },
): void {
	if (!refraction) return;
	const { device, refractionUniforms } = pipelines;
	const { rect } = backdrop;
	const { viewport } = view;
	// The render viewport is `rect`, which ends at the edges of the target. The
	// solid is drawn as its own quad in it, so a solid that is partly outside
	// keeps its shape instead of being squeezed into the visible part.
	const quad = placedQuad ?? quadOfBounds(bounds);
	const ndc = quad.map((point) => {
		const x = (point.x - viewport.x) * viewport.zoom + view.texture.width / 2;
		const y = view.texture.height / 2 - (point.y - viewport.y) * viewport.zoom;
		return [
			((x - rect.x) / rect.width) * 2 - 1,
			1 - ((y - rect.y) / rect.height) * 2,
		];
	});
	refractionUniforms.set({
		params: [refraction.refractScale, refraction.aberration, refraction.ior, 0],
		meshUvRect: [uvRect.minU, uvRect.minV, uvRect.maxU, uvRect.maxV],
		backdropRemap: backdrop.remap,
		blurMix: [backdrop.blurMix, 0, 0, 0],
		blurLoCtl: backdrop.blurLoCtl,
		blurHiCtl: backdrop.blurHiCtl,
		quadTlTr: [...ndc[0], ...ndc[1]],
		quadBrBl: [...ndc[2], ...ndc[3]],
		quadQ: computeQuadProjectiveWeights(quad),
		rect: [rect.x, rect.y, rect.width, rect.height],
	});
	const { buffer } = bufferArena.writeUniform(refractionUniforms.arrayBuffer);
	const bindGroup = device.createBindGroup({
		label: "Refraction Bind Group",
		layout: pipelines.refractionLayout,
		entries: [
			{ binding: 0, resource: { buffer } },
			{ binding: 1, resource: pipelines.sampler },
			{ binding: 2, resource: texture.texture.createView() },
			{ binding: 3, resource: refraction.normalTexture.texture.createView() },
			{ binding: 4, resource: backdrop.blurLo.createView() },
			{ binding: 5, resource: backdrop.blurHi.createView() },
		],
	});
	const encodePass = (
		label: string,
		target: GPUTextureView,
		loadsTarget: boolean,
		draws: readonly GPURenderPipeline[],
	): void => {
		const pass = encoder.beginRenderPass({
			label,
			colorAttachments: [
				{
					view: target,
					clearValue: TRANSPARENT,
					loadOp: loadsTarget ? "load" : "clear",
					storeOp: "store",
				},
			],
		});
		// The quad can reach past the viewport, which does not clip on its own.
		pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
		pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
		pass.setBindGroup(0, bindGroup);
		for (const pipeline of draws) {
			pass.setPipeline(pipeline);
			pass.draw(6);
		}
		pass.end();
	};
	encodePass("Refraction Pass", destination, load, [
		pipelines.punch,
		pipelines.refraction,
	]);
	if (coverage) {
		encodePass("Refraction Coverage Pass", coverage.view, coverage.load, [
			pipelines.coverage,
		]);
	}
}

/** Write the part of `source` that `coverage` covers into the top left `width` x
 *  `height` texels of `target`. */
export function cutOutGlass(
	{ device, cut, cutLayout }: GlassPipelines,
	encoder: GPUCommandEncoder,
	source: GPUTexture,
	coverage: GPUTexture,
	target: GPUTextureView,
	width: number,
	height: number,
): void {
	const pass = encoder.beginRenderPass({
		label: "Coverage Cut Pass",
		colorAttachments: [
			{
				view: target,
				clearValue: TRANSPARENT,
				loadOp: "clear",
				storeOp: "store",
			},
		],
	});
	pass.setViewport(0, 0, width, height, 0, 1);
	pass.setPipeline(cut);
	pass.setBindGroup(
		0,
		device.createBindGroup({
			label: "Coverage Cut Bind Group",
			layout: cutLayout,
			entries: [
				{ binding: 0, resource: source.createView() },
				{ binding: 1, resource: coverage.createView() },
			],
		}),
	);
	pass.draw(3);
	pass.end();
}

/**
 * Draw what a filter adds beneath glass, such as its shadow, under what `target`
 * already holds. A part outside the `width` x `height` texels of the target is
 * left out without squeezing the rest.
 */
export function drawGlassUnderlay(
	{
		device,
		underlay,
		underlayLayout,
		underlayUniforms,
		sampler,
	}: GlassPipelines,
	encoder: GPUCommandEncoder,
	bufferArena: BufferArena,
	target: GPUTextureView,
	width: number,
	height: number,
	{ bounds, uvRect, texture }: FilterUnderlay,
	viewport: Pick<Viewport, "x" | "y" | "zoom">,
): void {
	const { zoom } = viewport;
	const x = (bounds.minX - viewport.x) * zoom + width / 2;
	const y = height / 2 - (bounds.maxY - viewport.y) * zoom;
	const w = bounds.width * zoom;
	const h = bounds.height * zoom;
	if (!(w > 0) || !(h > 0)) return;

	const left = Math.max(0, Math.floor(x));
	const top = Math.max(0, Math.floor(y));
	const right = Math.min(width, Math.ceil(x + w));
	const bottom = Math.min(height, Math.ceil(y + h));
	if (right <= left || bottom <= top) return;

	const uSpan = uvRect.maxU - uvRect.minU;
	const vSpan = uvRect.maxV - uvRect.minV;
	underlayUniforms.set({
		uvRect: [
			uvRect.minU + ((left - x) / w) * uSpan,
			uvRect.minV + ((top - y) / h) * vSpan,
			uvRect.minU + ((right - x) / w) * uSpan,
			uvRect.minV + ((bottom - y) / h) * vSpan,
		],
	});
	const { buffer } = bufferArena.writeUniform(underlayUniforms.arrayBuffer);
	const pass = encoder.beginRenderPass({
		label: "Glass Underlay Pass",
		colorAttachments: [{ view: target, loadOp: "load", storeOp: "store" }],
	});
	pass.setViewport(left, top, right - left, bottom - top, 0, 1);
	pass.setScissorRect(left, top, right - left, bottom - top);
	pass.setPipeline(underlay);
	pass.setBindGroup(
		0,
		device.createBindGroup({
			label: "Glass Underlay Bind Group",
			layout: underlayLayout,
			entries: [
				{ binding: 0, resource: { buffer } },
				{ binding: 1, resource: sampler },
				{ binding: 2, resource: texture.texture.createView() },
			],
		}),
	);
	pass.draw(3);
	pass.end();
}

function createSamplerEntry(binding: number): GPUBindGroupLayoutEntry {
	return {
		binding,
		visibility: GPUShaderStage.FRAGMENT,
		sampler: { type: "filtering" },
	};
}

function createTextureEntry(binding: number): GPUBindGroupLayoutEntry {
	return {
		binding,
		visibility: GPUShaderStage.FRAGMENT,
		texture: { sampleType: "float" },
	};
}

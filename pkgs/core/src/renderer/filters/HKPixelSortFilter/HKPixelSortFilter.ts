import type { StructuredView } from "webgpu-utils";
import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import {
	HK_PIXEL_SORT_BLIT_SHADER,
	HK_PIXEL_SORT_SHADER,
	PIXEL_SORT_CHUNK_SIZE,
} from "./hk-pixel-sort.wgsl";

/** Format of the sorted picture. The target may have one that a compute shader
 *  cannot write. */
const SORTED_FORMAT: GPUTextureFormat = "rgba8unorm";

/**
 * Bitonic pixel sort based on ruccho/BitonicPixelSorter (MIT):
 * https://github.com/ruccho/BitonicPixelSorter
 *
 * A compute pass sorts in-threshold spans per line in workgroup memory, and a
 * render pass copies the result into the target. Lines run at an arbitrary
 * angle as shear-decomposed digital lines, and `strength` truncates the sort
 * schedule for partial sorting. On a backdrop the source is the captured
 * region, and the renderer cuts the result to the element's shape afterwards.
 */
export const hkPixelSortFilter = defineFilter({
	abi: 1,
	id: "hk:pixel-sort",
	params: {
		/** Sort line angle in degrees (0 = horizontal, 90 = vertical) */
		angle: p.number({ default: 0 }),
		/** Fraction of the bitonic stage schedule to run (0-1, 1 = full sort) */
		strength: p.number({ default: 1 }),
		ascending: p.boolean({ default: true }),
		thresholdMin: p.number({ default: 0 }),
		thresholdMax: p.number({ default: 1 }),
	},
	paramsVersion: 2,
	/** Older documents name one of two directions instead of an angle. */
	upgradeParams: (saved) =>
		saved.angle == null && saved.direction === "vertical"
			? { ...saved, angle: 90 }
			: saved,
	attributes: {
		sourceRenderArea: "full-element",
		/** The steps of the sort and the length of a line it handles at once are
		 *  counted in texels. */
		sourceResolution: "document",
	},
	/** A sorted span may move a pixel along a whole line of the captured
	 *  region. */
	getMaxSampleWorldDistance: ({ strength }, bounds) =>
		strength > 0 ? Math.hypot(bounds.width, bounds.height) : 0,
	setup() {
		let sorter: {
			pipeline: GPUComputePipeline;
			layout: GPUBindGroupLayout;
			uniforms: StructuredView;
		} | null = null;
		let blitPass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				const { module, uniformViews } = host.compileShader(
					"HK PixelSort Sort",
					HK_PIXEL_SORT_SHADER,
				);
				const layout = host.device.createBindGroupLayout({
					label: "HK PixelSort Sort Bind Group Layout",
					entries: [
						{
							binding: 0,
							visibility: GPUShaderStage.COMPUTE,
							buffer: { type: "uniform" },
						},
						{
							binding: 1,
							visibility: GPUShaderStage.COMPUTE,
							storageTexture: { access: "write-only", format: SORTED_FORMAT },
						},
					],
				});
				sorter = {
					layout,
					uniforms: uniformViews.uniforms,
					pipeline: host.device.createComputePipeline({
						label: "HK PixelSort Sort Pipeline",
						layout: host.device.createPipelineLayout({
							bindGroupLayouts: [host.frameBindGroupLayout, layout],
						}),
						compute: { module, entryPoint: "sortPass" },
					}),
				};
				blitPass = host.compileFullscreenPass({
					label: "HK PixelSort Blit",
					wgsl: HK_PIXEL_SORT_BLIT_SHADER,
				});
			},
			postProcess(io, params) {
				if (!sorter) return;
				const { source } = io;
				const { xMajor, slope, reversed } = resolveSortLines(params.angle);
				const majorSize = xMajor ? source.width : source.height;
				const minorSize = xMajor ? source.height : source.width;
				const shearEnd = Math.floor((majorSize - 1) * slope + 0.5);
				sorter.uniforms.set({
					thresholdMin: params.thresholdMin,
					thresholdMax: params.thresholdMax,
					ordering: params.ascending !== reversed ? 1 : 0,
					xMajor: xMajor ? 1 : 0,
					slope,
					// One slack line on both ends absorbs f32-vs-f64 disagreement with
					// the shader's per-texel shear; slack lines have no in-rect texel
					// and early-out in the shader
					cMin: -Math.max(shearEnd, 0) - 1,
					strength: params.strength,
				});

				const sorted = io.acquireScratchTexture("HK PixelSort Sort Texture", {
					width: source.width,
					height: source.height,
					format: SORTED_FORMAT,
					usage:
						GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
				});
				const pass = io.commandEncoder.beginComputePass({
					label: "HK PixelSort Sort Pass",
				});
				pass.setPipeline(sorter.pipeline);
				pass.setBindGroup(0, io.createFrameBindGroup(source, sorted));
				pass.setBindGroup(
					1,
					io.device.createBindGroup({
						label: "HK PixelSort Sort Bind Group",
						layout: sorter.layout,
						entries: [
							{
								binding: 0,
								resource: {
									buffer: io.writeUniform(sorter.uniforms.arrayBuffer),
								},
							},
							{ binding: 1, resource: sorted.createView() },
						],
					}),
				);
				pass.dispatchWorkgroups(
					minorSize + Math.abs(shearEnd) + 3,
					Math.ceil(majorSize / PIXEL_SORT_CHUNK_SIZE),
				);
				pass.end();

				blitPass?.draw(io, { input: sorted, output: io.target });
			},
		};
	},
});

export type HKPixelSortParams = InferFilterParams<typeof hkPixelSortFilter>;
export interface HKPixelSortFilter extends Appearance<HKPixelSortParams> {
	processor: "hk:pixel-sort";
}

/**
 * Full-circle angle: theta picks the line direction (mod 180deg), and the
 * order is reversed whenever the +major-axis traversal points opposite to the
 * requested angle, so dark->bright follows the angle over the whole -180..180
 * range (angle and angle+180 flow in opposite ways).
 */
function resolveSortLines(angle: number): {
	xMajor: boolean;
	slope: number;
	reversed: boolean;
} {
	const phi = (((angle % 360) + 360) % 360) * (Math.PI / 180);
	const theta = phi % Math.PI;
	const xMajor = theta <= Math.PI / 4 || theta >= Math.PI * 0.75;
	return {
		xMajor,
		slope: xMajor ? Math.tan(theta) : 1 / Math.tan(theta),
		reversed: phi >= Math.PI !== (xMajor && theta > Math.PI / 2),
	};
}

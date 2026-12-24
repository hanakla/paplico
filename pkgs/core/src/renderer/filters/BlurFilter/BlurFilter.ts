import type { Appearance } from "../../../schema";
import {
	type BlurTextureCtl,
	blurTextureCtl,
	PYRAMID_BLUR_MIN_RADIUS,
	requiredPyramidLevels,
	selectPyramidLevels,
} from "../../canvas/00_gpu/BlurPyramid";
import { TEXELS_PER_BLUR_SIGMA } from "../shared/blurDetailDensity";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass, FilterIO } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { BLUR_PYRAMID_RESOLVE_SHADER, BLUR_SHADER } from "./blur.wgsl";

export const blurFilter = defineFilter({
	abi: 1,
	id: "blur",
	params: {
		radius: p.number({ default: 5, min: 0, space: "world" }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	getExpansionWorldMargin: ({ radius }) => radius * 3,
	/** The pyramid route for a wide blur reads as far as the margin. */
	getMaxSampleWorldDistance: ({ radius }) => radius * 3,
	/** The output is only the blurred input, whose sigma is half the radius. */
	getDetailDensity: ({ radius }) =>
		radius > 0
			? TEXELS_PER_BLUR_SIGMA / (radius / 2)
			: Number.POSITIVE_INFINITY,
	setup() {
		let axisPass: CompiledFilterPass | null = null;
		let resolvePass: CompiledFilterPass | null = null;

		/** Blur through the pyramid levels that bracket the sigma. */
		const blurWithPyramid = (io: FilterIO, radius: number) => {
			const { source } = io;
			const size = io.frame.sourceSize;
			const sigma = radius / 2;
			const levels = io.buildBlurPyramid(
				source,
				size,
				requiredPyramidLevels(sigma),
				"Blur Filter",
			);
			const { lo, hi, mix } = selectPyramidLevels(sigma, levels.length);
			const getTexture = (index: number): GPUTexture =>
				index === 0 ? source : levels[index - 1].texture;
			const getCtl = (index: number): BlurTextureCtl =>
				index === 0
					? blurTextureCtl(size.width, size.height, source)
					: levels[index - 1].ctl;
			resolvePass?.draw(io, {
				output: io.target,
				uniforms: {
					control: [mix, 0, 0, 0],
					loCtl: getCtl(lo),
					hiCtl: getCtl(hi),
				},
				textures: [getTexture(lo), getTexture(hi)],
			});
		};

		return {
			initialize(host) {
				axisPass = host.compileFullscreenPass({
					label: "Blur Filter",
					wgsl: BLUR_SHADER,
				});
				resolvePass = host.compileFullscreenPass({
					label: "Blur Filter Pyramid Resolve",
					wgsl: BLUR_PYRAMID_RESOLVE_SHADER,
					textures: ["float", "float"],
				});
			},
			postProcess(io, params) {
				const radius = params.radius * io.frame.texelsPerWorld;
				// The kernel divides by the sigma
				if (radius <= 0) {
					io.copySourceToTarget();
					return;
				}
				if (radius >= PYRAMID_BLUR_MIN_RADIUS) {
					blurWithPyramid(io, radius);
					return;
				}
				const horizontal = io.acquireScratchTexture("Blur Horizontal");
				axisPass?.draw(io, {
					input: io.source,
					output: horizontal,
					uniforms: { direction: [1, 0], radius },
				});
				axisPass?.draw(io, {
					input: horizontal,
					output: io.target,
					uniforms: { direction: [0, 1], radius },
				});
			},
		};
	},
});

export type BlurParams = InferFilterParams<typeof blurFilter>;
export interface BlurFilter extends Appearance<BlurParams> {
	processor: "blur";
}

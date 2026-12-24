import type { Appearance } from "../../../../schema";
import { TEXELS_PER_BLUR_SIGMA } from "../../shared/blurDetailDensity";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import { p } from "../../shared/filterParams";
import {
	effectiveSigma,
	SVG_GAUSSIAN_BLUR_READ_SIGMAS,
	SvgGaussianBlur,
} from "../SvgGaussianBlur";
import {
	needsSourceGraphic,
	resolveSvgInput,
	svgInputParam,
} from "../svgFilterInput";

/** feGaussianBlur. Standard deviations in world px per axis. */
export const svgGaussianBlurFilter = defineFilter({
	abi: 1,
	id: "svg:gaussian-blur",
	params: {
		in: svgInputParam,
		stdDeviationX: p.number({ default: 0, min: 0, space: "world-x" }),
		stdDeviationY: p.number({ default: 0, min: 0, space: "world-y" }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ stdDeviationX, stdDeviationY }) =>
		3 * Math.max(stdDeviationX, stdDeviationY),
	/** The downsampled path for a wide blur reads up to 3.5 sigmas. */
	getMaxSampleWorldDistance: ({ stdDeviationX, stdDeviationY }) =>
		SVG_GAUSSIAN_BLUR_READ_SIGMAS * Math.max(stdDeviationX, stdDeviationY, 0),
	/** Detail survives along the less blurred axis. */
	getDetailDensity({ stdDeviationX, stdDeviationY }) {
		const sigma = Math.min(stdDeviationX, stdDeviationY);
		return sigma > 0 ? TEXELS_PER_BLUR_SIGMA / sigma : Number.POSITIVE_INFINITY;
	},
	setup() {
		let blur: SvgGaussianBlur | null = null;
		return {
			initialize(host) {
				blur = new SvgGaussianBlur(host, "SVG Gaussian Blur");
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const { texelsPerWorld } = io.frame;
				blur?.run(
					io,
					source.texture,
					io.target,
					effectiveSigma(params.stdDeviationX * texelsPerWorld),
					effectiveSigma(params.stdDeviationY * texelsPerWorld),
					source.mode,
				);
			},
		};
	},
});

export type SvgGaussianBlurParams = InferFilterParams<
	typeof svgGaussianBlurFilter
>;
export interface SvgGaussianBlurFilter
	extends Appearance<SvgGaussianBlurParams> {
	processor: "svg:gaussian-blur";
}

import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { choiceIndex, p } from "../../shared/filterParams";
import {
	needsSourceGraphic,
	resolveSvgInput,
	svgInputParam,
} from "../svgFilterInput";
import {
	SVG_CONVOLVE_KERNEL_VEC4_COUNT,
	SVG_CONVOLVE_MATRIX_SHADER,
	SVG_CONVOLVE_ORDER_MAX,
} from "./svg-convolve-matrix.wgsl";

const KERNEL_MAX = SVG_CONVOLVE_KERNEL_VEC4_COUNT * 4;

/** Must match the EDGE_* constants in the shader. */
const EDGE_MODES = ["duplicate", "wrap", "none"] as const;

/** feConvolveMatrix with a square kernel. */
export const svgConvolveMatrixFilter = defineFilter({
	abi: 1,
	id: "svg:convolve-matrix",
	params: {
		in: svgInputParam,
		order: p.number({ default: 3, interpolate: "keep" }),
		/** order x order row-major weights. */
		kernelMatrix: p.custom<number[]>({
			createDefault: () => [0, 0, 0, 0, 1, 0, 0, 0, 0],
			interpolate: "keep",
		}),
		/** Null means the kernel sum. */
		divisor: p.custom<number | null>({
			createDefault: () => null,
			interpolate: "keep",
		}),
		bias: p.number({ default: 0, interpolate: "keep" }),
		edgeMode: p.choice({
			options: EDGE_MODES,
			default: "duplicate",
			interpolate: "keep",
		}),
		preserveAlpha: p.boolean({ default: false, interpolate: "keep" }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ order }) => getKernelReach(order),
	/** The kernel reads its half order around each pixel, and `wrap` reads the
	 *  opposite edge of the input. */
	getMaxSampleWorldDistance: ({ edgeMode, order }, bounds) =>
		edgeMode === "wrap"
			? Math.max(bounds.width, bounds.height)
			: getKernelReach(order),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Convolve Matrix",
					wgsl: SVG_CONVOLVE_MATRIX_SHADER,
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const order = clampSvgConvolveOrder(params.order);
				const kernel = new Float32Array(KERNEL_MAX);
				kernel.set(params.kernelMatrix.slice(0, order * order));
				pass?.draw(io, {
					input: source.texture,
					output: io.target,
					uniforms: {
						order,
						divisor: resolveDivisor(params.divisor, kernel, order),
						bias: params.bias,
						edgeMode: choiceIndex(EDGE_MODES, params.edgeMode),
						preserveAlpha: params.preserveAlpha ? 1 : 0,
						inputMode: source.mode,
						kernelUnit: io.frame.texelsPerWorld,
						kernel,
					},
				});
			},
		};
	},
});

export type SvgConvolveMatrixParams = InferFilterParams<
	typeof svgConvolveMatrixFilter
>;
export interface SvgConvolveMatrixFilter
	extends Appearance<SvgConvolveMatrixParams> {
	processor: "svg:convolve-matrix";
}

/** The order the pass renders: whole, at least 1, at most SVG_CONVOLVE_ORDER_MAX. */
export function clampSvgConvolveOrder(order: number): number {
	return Math.min(SVG_CONVOLVE_ORDER_MAX, Math.max(1, Math.trunc(order)));
}

/** World distance from a pixel to the farthest cell of the kernel. */
function getKernelReach(order: number): number {
	return Math.ceil(clampSvgConvolveOrder(order) / 2);
}

/** A zero divisor would blow up the sum, so the spec substitutes 1. */
function resolveDivisor(
	divisor: number | null,
	kernel: Float32Array,
	order: number,
): number {
	const value =
		divisor ?? kernel.subarray(0, order * order).reduce((s, w) => s + w, 0);
	return value === 0 ? 1 : value;
}

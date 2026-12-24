import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import {
	drawColorMatrix,
	resolveColorMatrix,
} from "../SvgColorMatrixFilter/SvgColorMatrixFilter";
import { SVG_COLOR_MATRIX_SHADER } from "../svg-color-matrix.wgsl";
import { needsSourceGraphic, svgInputParam } from "../svgFilterInput";

/**
 * The CSS `filter` color functions. Each is a feColorMatrix in disguise, so
 * one factory defines all of them and the exporter writes the matrix.
 */
export type SvgColorFunction =
	| "saturate"
	| "hue-rotate"
	| "grayscale"
	| "sepia"
	| "invert"
	| "brightness"
	| "contrast";

export const SVG_COLOR_FUNCTIONS: readonly SvgColorFunction[] = [
	"saturate",
	"hue-rotate",
	"grayscale",
	"sepia",
	"invert",
	"brightness",
	"contrast",
];

const PARAMS = {
	in: svgInputParam,
	/** The CSS function argument: degrees for hue-rotate, a factor otherwise. */
	amount: p.number({ default: 1 }),
};

export function defineSvgColorFunction(fn: SvgColorFunction) {
	return defineFilter({
		abi: 1,
		id: `svg:${fn}`,
		params: PARAMS,
		attributes: {
			usableAsSubFilter: false,
			sourceRenderArea: "full-element",
		},
		getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
		setup() {
			let pass: CompiledFilterPass | null = null;
			return {
				initialize(host) {
					pass = host.compileFullscreenPass({
						label: `SVG ${fn}`,
						wgsl: SVG_COLOR_MATRIX_SHADER,
					});
				},
				postProcess(io, { amount, in: input }) {
					if (!pass) return;
					drawColorMatrix(io, pass, colorFunctionMatrix(fn, amount), input);
				},
			};
		},
	});
}

export type SvgColorFunctionParams = InferFilterParams<
	ReturnType<typeof defineSvgColorFunction>
>;
export interface SvgColorFunctionFilter
	extends Appearance<SvgColorFunctionParams> {
	processor: `svg:${SvgColorFunction}`;
}

/**
 * The 4x5 row-major color matrix of a CSS color function, per the Filter
 * Effects specification's definitions of the shorthand filters.
 */
export function colorFunctionMatrix(
	fn: SvgColorFunction,
	amount: number,
): number[] {
	switch (fn) {
		case "saturate":
			return resolveColorMatrix({
				type: "saturate",
				values: [amount],
			});
		case "hue-rotate":
			return resolveColorMatrix({
				type: "hueRotate",
				values: [amount],
			});
		case "grayscale":
			return resolveColorMatrix({
				type: "saturate",
				values: [1 - Math.min(1, amount)],
			});
		case "sepia": {
			const a = Math.min(1, amount);
			return [
				0.393 + 0.607 * (1 - a),
				0.769 - 0.769 * (1 - a),
				0.189 - 0.189 * (1 - a),
				0,
				0,
				0.349 - 0.349 * (1 - a),
				0.686 + 0.314 * (1 - a),
				0.168 - 0.168 * (1 - a),
				0,
				0,
				0.272 - 0.272 * (1 - a),
				0.534 - 0.534 * (1 - a),
				0.131 + 0.869 * (1 - a),
				0,
				0,
				0,
				0,
				0,
				1,
				0,
			];
		}
		case "invert": {
			// c' = (1 - a) c + a (1 - c) = (1 - 2a) c + a
			const a = Math.min(1, amount);
			return diagonalMatrix(1 - 2 * a, a);
		}
		case "brightness":
			return diagonalMatrix(amount, 0);
		case "contrast":
			// c' = a (c - 0.5) + 0.5
			return diagonalMatrix(amount, 0.5 - 0.5 * amount);
	}
}

/** `scale` on the RGB diagonal with `offset` in the RGB constant column. */
function diagonalMatrix(scale: number, offset: number): number[] {
	return [
		scale,
		0,
		0,
		0,
		offset,
		0,
		scale,
		0,
		0,
		offset,
		0,
		0,
		scale,
		0,
		offset,
		0,
		0,
		0,
		1,
		0,
	];
}

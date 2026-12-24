import type { Appearance } from "../../../../schema";
import { lerp } from "../../../../utils/math";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass, FilterIO } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import { SVG_COLOR_MATRIX_SHADER } from "../svg-color-matrix.wgsl";
import {
	needsSourceGraphic,
	resolveSvgInput,
	type SvgFilterInput,
	svgInputParam,
} from "../svgFilterInput";

export type SvgColorMatrixType =
	| "matrix"
	| "saturate"
	| "hueRotate"
	| "luminanceToAlpha";

/** The 4x5 matrix that leaves every channel unchanged. */
export const SVG_COLOR_MATRIX_IDENTITY: readonly number[] = [
	1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0,
];

/**
 * feColorMatrix. `values` follows the SVG attribute per type: 20 row-major
 * numbers for "matrix", [s] for "saturate", [degrees] for "hueRotate", and
 * nothing for "luminanceToAlpha".
 */
export const svgColorMatrixFilter = defineFilter({
	abi: 1,
	id: "svg:color-matrix",
	params: {
		in: svgInputParam,
		type: p.choice<SvgColorMatrixType>({
			options: ["matrix", "saturate", "hueRotate", "luminanceToAlpha"],
			default: "matrix",
			interpolate: "keep",
		}),
		values: p.custom<number[]>({
			createDefault: () => [...SVG_COLOR_MATRIX_IDENTITY],
			interpolate: "keep",
		}),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	/** Matrices of one type mix entry by entry. */
	onInterpolateParams: (from, to, t) =>
		from.type === to.type && from.values.length === to.values.length
			? {
					...from,
					values: from.values.map((value, i) => lerp(value, to.values[i], t)),
				}
			: from,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Color Matrix",
					wgsl: SVG_COLOR_MATRIX_SHADER,
				});
			},
			postProcess(io, params) {
				if (!pass) return;
				drawColorMatrix(io, pass, resolveColorMatrix(params), params.in);
			},
		};
	},
});

export type SvgColorMatrixParams = InferFilterParams<
	typeof svgColorMatrixFilter
>;
export interface SvgColorMatrixFilter extends Appearance<SvgColorMatrixParams> {
	processor: "svg:color-matrix";
}

/**
 * Apply a 4x5 row-major color matrix (the SVG `values` layout) to `input`,
 * writing the target of `io`. Shared with the CSS color functions, which are
 * all color matrices too.
 */
export function drawColorMatrix(
	io: FilterIO,
	pass: CompiledFilterPass,
	m: readonly number[],
	input: SvgFilterInput,
): void {
	const source = resolveSvgInput(io, input);
	pass.draw(io, {
		input: source.texture,
		output: io.target,
		uniforms: {
			// WGSL mat4x4f is column-major, so each column gathers one
			// spec-matrix column across the four rows.
			matrix: [0, 1, 2, 3].flatMap((column) => [
				m[column],
				m[5 + column],
				m[10 + column],
				m[15 + column],
			]),
			offset: [m[4], m[9], m[14], m[19]],
			inputMode: source.mode,
		},
	});
}

/**
 * The 4x5 row-major matrix (20 values, as the SVG `values` attribute for
 * type="matrix") that `params` denotes, using the feColorMatrix spec
 * formulas for the shorthand types.
 */
export function resolveColorMatrix(
	params: Pick<SvgColorMatrixParams, "type" | "values">,
): number[] {
	const { type, values } = params;
	switch (type) {
		case "matrix":
			return values.length === 20
				? [...values]
				: [...SVG_COLOR_MATRIX_IDENTITY];
		case "saturate": {
			const s = values[0] ?? 1;
			return [
				0.213 + 0.787 * s,
				0.715 - 0.715 * s,
				0.072 - 0.072 * s,
				0,
				0,
				0.213 - 0.213 * s,
				0.715 + 0.285 * s,
				0.072 - 0.072 * s,
				0,
				0,
				0.213 - 0.213 * s,
				0.715 - 0.715 * s,
				0.072 + 0.928 * s,
				0,
				0,
				0,
				0,
				0,
				1,
				0,
			];
		}
		case "hueRotate": {
			const radians = ((values[0] ?? 0) * Math.PI) / 180;
			const cos = Math.cos(radians);
			const sin = Math.sin(radians);
			return [
				0.213 + cos * 0.787 - sin * 0.213,
				0.715 - cos * 0.715 - sin * 0.715,
				0.072 - cos * 0.072 + sin * 0.928,
				0,
				0,
				0.213 - cos * 0.213 + sin * 0.143,
				0.715 + cos * 0.285 + sin * 0.14,
				0.072 - cos * 0.072 - sin * 0.283,
				0,
				0,
				0.213 - cos * 0.213 - sin * 0.787,
				0.715 - cos * 0.715 + sin * 0.715,
				0.072 + cos * 0.928 + sin * 0.072,
				0,
				0,
				0,
				0,
				0,
				1,
				0,
			];
		}
		case "luminanceToAlpha":
			return [
				0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.2125, 0.7154, 0.0721, 0,
				0,
			];
	}
}

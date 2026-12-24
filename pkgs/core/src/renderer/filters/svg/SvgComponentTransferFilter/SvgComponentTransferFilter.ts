import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import {
	needsSourceGraphic,
	resolveSvgInput,
	svgInputParam,
} from "../svgFilterInput";
import { SVG_COMPONENT_TRANSFER_SHADER } from "./svg-component-transfer.wgsl";

/** One feFuncX element. Empty table / discrete values act as identity. */
export type SvgTransferFunction =
	| { type: "identity" }
	| { type: "table" | "discrete"; tableValues: number[] }
	| { type: "linear"; slope: number; intercept: number }
	| { type: "gamma"; amplitude: number; exponent: number; offset: number };

/** Must match the TYPE_* constants in the shader. */
const TRANSFER_TYPE_INDEX: Record<SvgTransferFunction["type"], number> = {
	identity: 0,
	table: 1,
	discrete: 2,
	linear: 3,
	gamma: 4,
};

const transferParam = p.custom<SvgTransferFunction>({
	createDefault: () => ({ type: "identity" }),
	interpolate: "keep",
});

export const svgComponentTransferFilter = defineFilter({
	abi: 1,
	id: "svg:component-transfer",
	params: {
		in: svgInputParam,
		r: transferParam,
		g: transferParam,
		b: transferParam,
		a: transferParam,
	},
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
					label: "SVG Component Transfer",
					wgsl: SVG_COMPONENT_TRANSFER_SHADER,
					storage: true,
				});
			},
			postProcess(io, { r, g, b, a, in: input }) {
				const source = resolveSvgInput(io, input);
				const tables: number[] = [];
				const channels = [r, g, b, a].map((fn) => channelUniform(fn, tables));
				pass?.draw(io, {
					input: source.texture,
					output: io.target,
					uniforms: { channels, inputMode: source.mode },
					// A storage buffer never binds empty
					storage: new Float32Array(tables.length === 0 ? [0] : tables),
				});
			},
		};
	},
});

export type SvgComponentTransferParams = InferFilterParams<
	typeof svgComponentTransferFilter
>;
export interface SvgComponentTransferFilter
	extends Appearance<SvgComponentTransferParams> {
	processor: "svg:component-transfer";
}

/** Uniform block of one channel; table values are appended to `tables`. */
function channelUniform(
	fn: SvgTransferFunction,
	tables: number[],
): Record<string, unknown> {
	const uniform = {
		kind: TRANSFER_TYPE_INDEX[fn.type],
		offset: tables.length,
		count: 0,
		coeffs: [0, 0, 0, 0],
	};
	switch (fn.type) {
		case "table":
		case "discrete":
			tables.push(...fn.tableValues);
			uniform.count = fn.tableValues.length;
			break;
		case "linear":
			uniform.coeffs = [fn.slope, fn.intercept, 0, 0];
			break;
		case "gamma":
			uniform.coeffs = [fn.amplitude, fn.exponent, fn.offset, 0];
			break;
	}
	return uniform;
}

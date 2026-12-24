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
import { SVG_COMPOSITE_SHADER } from "./svg-composite.wgsl";

/** The shader knows an operator by its index. */
export const SVG_COMPOSITE_OPERATORS = [
	"over",
	"in",
	"out",
	"atop",
	"xor",
	"arithmetic",
] as const;
export type SvgCompositeOperator = (typeof SVG_COMPOSITE_OPERATORS)[number];

/** feComposite. `in` is composited on top of `in2`; k1..k4 apply to arithmetic only. */
export const svgCompositeFilter = defineFilter({
	abi: 1,
	id: "svg:composite",
	params: {
		in: svgInputParam,
		in2: svgInputParam,
		operator: p.choice({
			options: SVG_COMPOSITE_OPERATORS,
			default: "over",
			interpolate: "keep",
		}),
		k1: p.number({ default: 0 }),
		k2: p.number({ default: 0 }),
		k3: p.number({ default: 0 }),
		k4: p.number({ default: 0 }),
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
					label: "SVG Composite",
					wgsl: SVG_COMPOSITE_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const source2 = resolveSvgInput(io, params.in2);
				pass?.draw(io, {
					input: source.texture,
					output: io.target,
					uniforms: {
						op: choiceIndex(SVG_COMPOSITE_OPERATORS, params.operator),
						inputMode: source.mode,
						input2Mode: source2.mode,
						k: [params.k1, params.k2, params.k3, params.k4],
					},
					textures: [source2.texture],
				});
			},
		};
	},
});

export type SvgCompositeParams = InferFilterParams<typeof svgCompositeFilter>;
export interface SvgCompositeFilter extends Appearance<SvgCompositeParams> {
	processor: "svg:composite";
}

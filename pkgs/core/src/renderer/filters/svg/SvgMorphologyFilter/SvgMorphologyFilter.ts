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
	SVG_INPUT_MODE_COLOR,
	svgInputParam,
} from "../svgFilterInput";
import { SVG_MORPHOLOGY_SHADER } from "./svg-morphology.wgsl";

/** Must match the OPERATOR_* constants in the shader. */
const OPERATORS = ["erode", "dilate"] as const;

export const svgMorphologyFilter = defineFilter({
	abi: 1,
	id: "svg:morphology",
	params: {
		in: svgInputParam,
		operator: p.choice({
			options: OPERATORS,
			default: "dilate",
			interpolate: "keep",
		}),
		radiusX: p.number({ default: 1, min: 0, space: "world-x" }),
		radiusY: p.number({ default: 1, min: 0, space: "world-y" }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ radiusX, radiusY }) => Math.max(radiusX, radiusY),
	getMaxSampleWorldDistance: ({ radiusX, radiusY }) =>
		Math.max(radiusX, radiusY, 0),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Morphology",
					wgsl: SVG_MORPHOLOGY_SHADER,
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const { texelsPerWorld } = io.frame;
				const op = choiceIndex(OPERATORS, params.operator);
				const horizontal = io.acquireScratchTexture("SVG Morphology Scratch");
				// SVG rasterizers work on whole-texel radii; rounding keeps a radius
				// that lands near a texel boundary from flipping between sizes.
				pass?.draw(io, {
					input: source.texture,
					output: horizontal,
					uniforms: {
						op,
						direction: [1, 0],
						radius: Math.max(0, Math.round(params.radiusX * texelsPerWorld)),
						inputMode: source.mode,
					},
				});
				pass?.draw(io, {
					input: horizontal,
					output: io.target,
					uniforms: {
						op,
						direction: [0, 1],
						radius: Math.max(0, Math.round(params.radiusY * texelsPerWorld)),
						inputMode: SVG_INPUT_MODE_COLOR,
					},
				});
			},
		};
	},
});

export type SvgMorphologyParams = InferFilterParams<typeof svgMorphologyFilter>;
export interface SvgMorphologyFilter extends Appearance<SvgMorphologyParams> {
	processor: "svg:morphology";
}

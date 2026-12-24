import type { Appearance, BlendMode } from "../../../../schema";
import { BLEND_MODE_ORDER } from "../../../shaders/blendModes.wgsl";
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
import { SVG_BLEND_SHADER } from "./svg-blend.wgsl";

/** feBlend. `in` is the source blended over the `in2` backdrop. */
export const svgBlendFilter = defineFilter({
	abi: 1,
	id: "svg:blend",
	params: {
		in: svgInputParam,
		in2: svgInputParam,
		mode: p.custom<BlendMode>({
			createDefault: () => "normal",
			interpolate: "keep",
		}),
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
					label: "SVG Blend",
					wgsl: SVG_BLEND_SHADER,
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
						mode: Math.max(0, BLEND_MODE_ORDER.indexOf(params.mode)),
						inputMode: source.mode,
						input2Mode: source2.mode,
					},
					textures: [source2.texture],
				});
			},
		};
	},
});

export type SvgBlendParams = InferFilterParams<typeof svgBlendFilter>;
export interface SvgBlendFilter extends Appearance<SvgBlendParams> {
	processor: "svg:blend";
}

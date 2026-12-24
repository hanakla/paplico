import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import { svgFloodColor } from "../SvgFloodFilter/SvgFloodFilter";
import {
	effectiveSigma,
	SVG_GAUSSIAN_BLUR_READ_SIGMAS,
	SvgGaussianBlur,
} from "../SvgGaussianBlur";
import { svgOffsetTexels } from "../SvgOffsetFilter/SvgOffsetFilter";
import {
	needsSourceGraphic,
	resolveSvgInput,
	SVG_INPUT_MODE_ALPHA,
	svgInputParam,
} from "../svgFilterInput";
import { SVG_DROP_SHADOW_COMPOSE_SHADER } from "./svg-drop-shadow.wgsl";

/**
 * feDropShadow. dx / dy in world px with Y up like feOffset; stdDeviation in
 * world px; color / opacity are the flood color of the shadow.
 */
export const svgDropShadowFilter = defineFilter({
	abi: 1,
	id: "svg:drop-shadow",
	params: {
		in: svgInputParam,
		dx: p.number({ default: 0, space: "world-x" }),
		dy: p.number({ default: 0, space: "world-y" }),
		stdDeviation: p.number({ default: 0, min: 0, space: "world" }),
		color: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
		opacity: p.number({ default: 1 }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ dx, dy, stdDeviation }) =>
		3 * stdDeviation + Math.max(Math.abs(dx), Math.abs(dy)),
	/** The shadow is read at the offset, through a blur whose downsampled path
	 *  reaches up to 3.5 sigmas. */
	getMaxSampleWorldDistance: ({ dx, dy, stdDeviation }) =>
		Math.max(Math.abs(dx), Math.abs(dy)) +
		SVG_GAUSSIAN_BLUR_READ_SIGMAS * Math.max(stdDeviation, 0),
	setup() {
		let blur: SvgGaussianBlur | null = null;
		let composePass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				blur = new SvgGaussianBlur(host, "SVG Drop Shadow Blur");
				composePass = host.compileFullscreenPass({
					label: "SVG Drop Shadow Compose",
					wgsl: SVG_DROP_SHADOW_COMPOSE_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const { texelsPerWorld } = io.frame;
				const sigma = effectiveSigma(params.stdDeviation * texelsPerWorld);
				// The shadow is the input's coverage blurred; SourceAlpha reads give
				// (0, 0, 0, a) directly, so the scratch stays valid premultiplied.
				const shadow = io.acquireScratchTexture("SVG Drop Shadow Scratch");
				blur?.run(
					io,
					source.texture,
					shadow,
					sigma,
					sigma,
					SVG_INPUT_MODE_ALPHA,
				);
				composePass?.draw(io, {
					input: shadow,
					output: io.target,
					uniforms: {
						offset: svgOffsetTexels(params.dx, params.dy, texelsPerWorld),
						inputMode: source.mode,
						color: svgFloodColor(params),
					},
					textures: [source.texture],
				});
			},
		};
	},
});

export type SvgDropShadowParams = InferFilterParams<typeof svgDropShadowFilter>;
export interface SvgDropShadowFilter extends Appearance<SvgDropShadowParams> {
	processor: "svg:drop-shadow";
}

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
import { SVG_DISPLACEMENT_MAP_SHADER } from "./svg-displacement-map.wgsl";

/** The shader knows a channel by its index. */
export const SVG_CHANNEL_SELECTORS = ["R", "G", "B", "A"] as const;
export type SvgChannelSelector = (typeof SVG_CHANNEL_SELECTORS)[number];

/** feDisplacementMap. `in` is displaced by the channels of `in2`; scale in world px. */
export const svgDisplacementMapFilter = defineFilter({
	abi: 1,
	id: "svg:displacement-map",
	params: {
		in: svgInputParam,
		in2: svgInputParam,
		scale: p.number({ default: 0, space: "world" }),
		xChannelSelector: p.choice({
			options: SVG_CHANNEL_SELECTORS,
			default: "A",
			interpolate: "keep",
		}),
		yChannelSelector: p.choice({
			options: SVG_CHANNEL_SELECTORS,
			default: "A",
			interpolate: "keep",
		}),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ scale }) => Math.abs(scale) / 2,
	/** `in` is read up to half the scale away; `in2` under the pixel. */
	getMaxSampleWorldDistance: ({ scale }) => Math.abs(scale) / 2,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Displacement Map",
					wgsl: SVG_DISPLACEMENT_MAP_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				const map = resolveSvgInput(io, params.in2);
				pass?.draw(io, {
					input: source.texture,
					output: io.target,
					uniforms: {
						scale: params.scale * io.frame.texelsPerWorld,
						inputMode: source.mode,
						mapMode: map.mode,
						xChannel: choiceIndex(
							SVG_CHANNEL_SELECTORS,
							params.xChannelSelector,
						),
						yChannel: choiceIndex(
							SVG_CHANNEL_SELECTORS,
							params.yChannelSelector,
						),
					},
					textures: [map.texture],
				});
			},
		};
	},
});

export type SvgDisplacementMapParams = InferFilterParams<
	typeof svgDisplacementMapFilter
>;
export interface SvgDisplacementMapFilter
	extends Appearance<SvgDisplacementMapParams> {
	processor: "svg:displacement-map";
}

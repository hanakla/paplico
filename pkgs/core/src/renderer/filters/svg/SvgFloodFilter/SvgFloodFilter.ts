import {
	type Appearance,
	type Color,
	colorToRawRGBA,
} from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import { SVG_FLOOD_SHADER } from "./svg-flood.wgsl";

/** feFlood: fills the whole filter region, ignoring any input. */
export const svgFloodFilter = defineFilter({
	abi: 1,
	id: "svg:flood",
	params: {
		color: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
		opacity: p.number({ default: 1 }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Flood",
					wgsl: SVG_FLOOD_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					output: io.target,
					uniforms: { color: svgFloodColor(params) },
				});
			},
		};
	},
});

export type SvgFloodParams = InferFilterParams<typeof svgFloodFilter>;
export interface SvgFloodFilter extends Appearance<SvgFloodParams> {
	processor: "svg:flood";
}

/** Premultiplied RGBA of a flood: the color at flood-opacity. */
export function svgFloodColor({
	color,
	opacity,
}: {
	color: Color;
	opacity: number;
}): [number, number, number, number] {
	const raw = colorToRawRGBA(color);
	const a = raw.a * opacity;
	return [raw.r * a, raw.g * a, raw.b * a, a];
}

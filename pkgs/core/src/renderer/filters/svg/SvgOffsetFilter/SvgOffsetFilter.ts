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
import { SVG_OFFSET_SHADER } from "./svg-offset.wgsl";

/** feOffset. dx / dy in world px, Y up like every other Paplico offset. */
export const svgOffsetFilter = defineFilter({
	abi: 1,
	id: "svg:offset",
	params: {
		in: svgInputParam,
		dx: p.number({ default: 0, space: "world-x" }),
		dy: p.number({ default: 0, space: "world-y" }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	getReads: (params) => ({ sourceGraphic: needsSourceGraphic(params) }),
	getExpansionWorldMargin: ({ dx, dy }) => Math.max(Math.abs(dx), Math.abs(dy)),
	getMaxSampleWorldDistance: ({ dx, dy }) =>
		Math.max(Math.abs(dx), Math.abs(dy)),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Offset",
					wgsl: SVG_OFFSET_SHADER,
				});
			},
			postProcess(io, params) {
				const source = resolveSvgInput(io, params.in);
				pass?.draw(io, {
					input: source.texture,
					output: io.target,
					uniforms: {
						offset: svgOffsetTexels(
							params.dx,
							params.dy,
							io.frame.texelsPerWorld,
						),
						inputMode: source.mode,
					},
				});
			},
		};
	},
});

export type SvgOffsetParams = InferFilterParams<typeof svgOffsetFilter>;
export interface SvgOffsetFilter extends Appearance<SvgOffsetParams> {
	processor: "svg:offset";
}

/**
 * A world-space (Y up) offset as whole texels (Y down). resvg truncates
 * feOffset to whole device pixels; matching it lands the exported SVG on
 * the same texels.
 */
export function svgOffsetTexels(
	dx: number,
	dy: number,
	dpiScale: number,
): [number, number] {
	return [Math.trunc(dx * dpiScale), Math.trunc(-dy * dpiScale)];
}

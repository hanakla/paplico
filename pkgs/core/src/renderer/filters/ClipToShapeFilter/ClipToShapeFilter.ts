import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { p } from "../shared/filterParams";
import type { SvgCompositeParams } from "../svg/SvgCompositeFilter/SvgCompositeFilter";

export const clipToShapeFilter = defineFilter({
	abi: 1,
	id: "clip-to-shape",
	params: {
		/** Keep what falls outside the shape instead of what falls inside. */
		invert: p.boolean({ default: false, interpolate: "keep" }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getReads: () => ({ sourceGraphic: true }),
	setup: () => ({
		initialize: () => {},
		postProcess(io, params) {
			io.runSubFilter("svg:composite", clipToShapeComposite(params), {
				input: io.source,
				output: io.target,
			});
		},
	}),
});

export type ClipToShapeParams = InferFilterParams<typeof clipToShapeFilter>;
export interface ClipToShapeFilter extends Appearance<ClipToShapeParams> {
	processor: "clip-to-shape";
}

/**
 * Clips the chain's current result to the element's own coverage — the shape
 * as it stands after the geometry filters, before any raster filter spread it
 * (blur halo, offset copies). A fixed-parameter feComposite over SourceAlpha;
 * the same params drive the GPU pass and the SVG export.
 */
export function clipToShapeComposite(
	params: ClipToShapeParams,
): SvgCompositeParams {
	return {
		in: "previous",
		in2: "SourceAlpha",
		operator: params.invert ? "out" : "in",
		k1: 0,
		k2: 0,
		k3: 0,
		k4: 0,
	};
}

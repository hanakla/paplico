import type { Extrude3DParams } from "../../../schema";
import { lerp } from "../../../utils/math";
import { defineFilter } from "../shared/defineFilter";
import { p } from "../shared/filterParams";
import {
	adjustMaterialColors,
	computeTurnMargin,
	createSolid3DParams,
	interpolateSolid3DParams,
	perspectiveMarginFactor,
	SOLID_3D_DECLARATIONS,
} from "../shared/solid3DParams";

/** The "extrude3d" appearance: the outline of the element pushed into depth. */
export const extrude3DFilter = defineFilter({
	...SOLID_3D_DECLARATIONS,
	abi: 1,
	id: "extrude3d",
	params: {
		depth: p.number({ default: 20, space: "world" }),
		bevel: p.optional(
			p.custom<NonNullable<Extrude3DParams["bevel"]>>({
				createDefault: () => ({ size: 0 }),
			}),
		),
		// Flat, so that applying the extrude leaves the color of the front face
		// unchanged.
		...createSolid3DParams({ shading: "flat" }),
	},
	/**
	 * Upper bound on how far the extrusion can escape the 2D outline. The
	 * rotated depth vector reaches at most `depth` sideways at any angle, so 1.5×
	 * plus a fixed pad covers it under orthographic projection.
	 */
	getExpansionWorldMargin: (params, { bounds }) =>
		Math.abs(params.depth) * 1.5 * perspectiveMarginFactor(params.perspective) +
		computeTurnMargin(params, bounds) +
		16,
	/** A bevel cannot have a negative radius. */
	onNormalizeParams: ({ bevel }, fallback) => ({
		...fallback(),
		...(bevel && { bevel: { ...bevel, size: Math.max(0, bevel.size) } }),
	}),
	/** The bevel radius follows the depth. */
	onScaleParams: (params, [x, y]) => {
		const factor = Math.sqrt(Math.abs(x * y));
		return {
			...params,
			depth: params.depth * factor,
			...(params.bevel && {
				bevel: { ...params.bevel, size: params.bevel.size * factor },
			}),
		};
	},
	onInterpolateParams: (from, to, t) => ({
		...from,
		...interpolateSolid3DParams(from, to, t),
		depth: lerp(from.depth, to.depth, t),
		...(from.bevel &&
			to.bevel && {
				bevel: {
					...from.bevel,
					size: lerp(from.bevel.size, to.bevel.size, t),
				},
			}),
	}),
	onAdjustColors: adjustMaterialColors,
});

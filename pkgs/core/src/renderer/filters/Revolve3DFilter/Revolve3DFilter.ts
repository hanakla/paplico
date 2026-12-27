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

/**
 * A revolved solid escapes the flat outline sideways by up to the profile
 * width plus twice the offset (the axis-side mirror of the profile), but
 * the profile is not known where the margin is worked out: the bounds that come
 * with it, if any, are those of the whole element. Cover it with a fixed allowance: an undershoot only clips offscreen
 * accumulators, while the actual bake always self-sizes from exact projected
 * bounds (the same accepted trade-off extrude's depth heuristic documents).
 */
const REVOLVE_PROFILE_ALLOWANCE = 256;

/** The "revolve3d" appearance: the outline of the element swept around an
 *  axis. */
export const revolve3DFilter = defineFilter({
	...SOLID_3D_DECLARATIONS,
	abi: 1,
	id: "revolve3d",
	params: {
		angleDeg: p.number({ default: 360, min: 0, max: 360 }),
		offset: p.number({ default: 0, space: "world" }),
		axis: p.choice({
			options: ["left", "right"],
			default: "left",
			interpolate: "keep",
		}),
		cap: p.boolean({ default: true, interpolate: "keep" }),
		// Lit, because a full turn reads as a flat silhouette without shading.
		...createSolid3DParams({ shading: "lambert" }),
	},
	/** Leaves room for the profile where it comes out on the other side of the
	 *  axis. */
	getExpansionWorldMargin: (params, { bounds }) =>
		(2 * Math.max(params.offset, 0) + REVOLVE_PROFILE_ALLOWANCE) *
			perspectiveMarginFactor(params.perspective) +
		computeTurnMargin(params, bounds) +
		16,
	onInterpolateParams: (from, to, t) => ({
		...from,
		...interpolateSolid3DParams(from, to, t),
		angleDeg: lerp(from.angleDeg, to.angleDeg, t),
		offset: lerp(from.offset, to.offset, t),
	}),
	onAdjustColors: adjustMaterialColors,
});

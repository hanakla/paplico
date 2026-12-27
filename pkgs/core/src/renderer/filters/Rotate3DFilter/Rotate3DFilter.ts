import type { Appearance } from "../../../schema";
import {
	applyRotate3DToSegments,
	type Rotate3DParams,
} from "../../../utils/geometry/reshape/rotate3d";
import { defineFilter } from "../shared/defineFilter";
import { p } from "../shared/filterParams";

export type { Rotate3DParams };
export interface Rotate3DFilter extends Appearance<Rotate3DParams> {
	processor: "3d-rotate";
}

/** The deformation moves the geometry itself, and the bounds are measured from
 *  the result, so it needs no margin. */
export const rotate3DFilter = defineFilter({
	abi: 1,
	id: "3d-rotate",
	params: {
		rotateX: p.number({ default: 0 }),
		rotateY: p.number({ default: 0 }),
		rotateZ: p.number({ default: 0 }),
		perspective: p.number({ default: 60, min: 0, max: 179 }),
	},
	setup: () => ({
		preProcess: (segments, params) => applyRotate3DToSegments(segments, params),
	}),
});

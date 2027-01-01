import { createIdentityTransform } from "../document/factory";
import type { ElementTransform } from "../schema";
import {
	affineToElementTransform,
	reflectionAffine,
} from "../utils/geometry/space/affine";
import { composeTransforms } from "../utils/geometry/space/coordinates";

const UPRIGHT = createIdentityTransform();
const TILTED: ElementTransform = { ...UPRIGHT, rotation: 0.3 };
/** Mirrored across the vertical axis, stored the way the flip command stores it. */
const FLIPPED_X = affineToElementTransform(
	reflectionAffine({ x: 0, y: 0 }, Math.PI / 2),
);
const FLIPPED_Y = affineToElementTransform(reflectionAffine({ x: 0, y: 0 }, 0));

/**
 * The placements that every tool has to follow the pointer under: `own` is the
 * element's transform and `ancestor` the one its containers place it under.
 */
export const MIRRORED_PLACEMENTS: ReadonlyArray<{
	placement: string;
	own: ElementTransform;
	ancestor: ElementTransform | null;
}> = [
	{ placement: "an upright element", own: UPRIGHT, ancestor: null },
	{ placement: "a tilted element", own: TILTED, ancestor: null },
	{
		placement: "a horizontally flipped element",
		own: FLIPPED_X,
		ancestor: null,
	},
	{ placement: "a vertically flipped element", own: FLIPPED_Y, ancestor: null },
	{
		placement: "a tilted and horizontally flipped element",
		own: composeTransforms(FLIPPED_X, TILTED),
		ancestor: null,
	},
	{
		placement: "a tilted and vertically flipped element",
		own: composeTransforms(FLIPPED_Y, TILTED),
		ancestor: null,
	},
	{
		placement: "a tilted element in a flipped group",
		own: TILTED,
		ancestor: FLIPPED_X,
	},
];

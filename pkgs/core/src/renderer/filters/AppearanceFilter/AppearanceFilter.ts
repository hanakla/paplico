import { defineFilter } from "../shared/defineFilter";

/**
 * An appearance that the element renderer draws itself: a fill, a stroke, or
 * the content of an element. The definition lets it declare what it supports,
 * like every filter. Its parameters are those of the document schema.
 */
export function defineAppearance(id: "fill" | "stroke" | "content") {
	return defineFilter({
		abi: 1,
		id,
		params: {},
		attributes: {
			usableAsSubFilter: false,
		},
		// Blends and recolors of paints happen where the elements are blended.
		onInterpolateParams: (from) => from,
	});
}

import { type Filter, isFilterEnabled } from "../schema";

/** Fills and strokes before and after the entry that stands for the children.
 *  Without that entry the children are drawn first. */
export function splitAroundContent(filters: readonly Filter[]): {
	before: Filter[];
	after: Filter[];
} {
	const contentIndex = filters.findIndex(
		(filter) => filter.processor === "content" && isFilterEnabled(filter),
	);
	const isPaint = (filter: Filter) =>
		(filter.processor === "fill" || filter.processor === "stroke") &&
		isFilterEnabled(filter);
	return {
		before: filters.slice(0, Math.max(contentIndex, 0)).filter(isPaint),
		after: filters.slice(contentIndex + 1).filter(isPaint),
	};
}

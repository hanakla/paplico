import {
	type FillAppearance,
	type Filter,
	type FilterEntry,
	generateUid,
	isAppearancePresetRef,
	type StrokeAppearance,
} from "../schema";
import { mapGradientFilters } from "../utils/geometry/reshape/resize";
import type { Affine2D } from "../utils/geometry/space/affine";
import {
	type AppearancePresetMap,
	expandAppearancePresetRef,
} from "./appearancePresets";

/** Which parts of an appearance stack a copy takes. */
export interface AppearanceCopyTargets {
	stroke: boolean;
	fill: boolean;
	/** Effects: every filter that is not a fill, a stroke or the content. */
	filters: boolean;
}

/**
 * Build the stack `target` gets when the appearance of `source` is copied onto
 * it. `gradientMap` moves the copied gradients, in the bounds-relative space
 * they are stored in.
 */
export function copyAppearanceStack(
	source: readonly FilterEntry[],
	target: readonly FilterEntry[],
	copyTargets: AppearanceCopyTargets,
	presets: AppearancePresetMap,
	gradientMap: Affine2D | null = null,
): FilterEntry[] {
	const copiesAll =
		copyTargets.stroke && copyTargets.fill && copyTargets.filters;

	// A preset ref mixes categories, and a shared preset cannot be turned
	const keepsRef = (entry: FilterEntry) => {
		if (!isAppearancePresetRef(entry)) return true;
		if (!copiesAll) return false;
		if (!gradientMap) return true;
		return !presets.get(entry.presetUid)?.filters.some(isTurnableGradient);
	};
	const expand = (entry: FilterEntry): FilterEntry[] => {
		if (!isAppearancePresetRef(entry)) return [entry];
		const preset = presets.get(entry.presetUid);
		return preset ? expandAppearancePresetRef(entry, preset) : [entry];
	};

	const sourceEntries = source.flatMap((e) => (keepsRef(e) ? [e] : expand(e)));
	const targetEntries = copiesAll ? [...target] : target.flatMap(expand);

	const reusableUids = Object.groupBy(
		targetEntries.filter((e): e is Filter => !isAppearancePresetRef(e)),
		(f) => f.processor,
	);
	const usedCounts = new Map<string, number>();
	const copy = (entry: FilterEntry): FilterEntry => {
		if (isAppearancePresetRef(entry)) {
			return { ...entry, uid: generateUid("app") };
		}
		const index = usedCounts.get(entry.processor) ?? 0;
		usedCounts.set(entry.processor, index + 1);
		const [turned] =
			gradientMap && isTurnableGradient(entry)
				? mapGradientFilters([entry], gradientMap)
				: [entry];
		return {
			...turned,
			uid: reusableUids[entry.processor]?.at(index)?.uid ?? generateUid("app"),
		};
	};

	return copiesAll
		? replaceStack(sourceEntries, targetEntries, copy)
		: replaceCategories(sourceEntries, targetEntries, copyTargets, copy);
}

type Category = "stroke" | "fill" | "filters" | "content" | "preset";

/** The source stack after the content entries of the target. */
function replaceStack(
	source: FilterEntry[],
	target: FilterEntry[],
	copy: (entry: FilterEntry) => FilterEntry,
): FilterEntry[] {
	const contents = target.filter((e) => categoryOf(e) === "content");
	const copied = source.filter((e) => categoryOf(e) !== "content").map(copy);
	return [...contents, ...copied];
}

/**
 * The target stack, with the entries of each copied category replaced in place
 * by those of the source.
 */
function replaceCategories(
	source: FilterEntry[],
	target: FilterEntry[],
	copyTargets: AppearanceCopyTargets,
	copy: (entry: FilterEntry) => FilterEntry,
): FilterEntry[] {
	const isCopied = (category: Category) =>
		category !== "content" && category !== "preset" && copyTargets[category];
	const copies = new Map(
		source.filter((e) => isCopied(categoryOf(e))).map((e) => [e, copy(e)]),
	);
	const queues = Object.groupBy(copies.keys(), categoryOf);
	const placed = new Set<FilterEntry>();
	const take = (entry: FilterEntry) => {
		placed.add(entry);
		return copies.get(entry)!;
	};

	const result = target.flatMap((entry, index) => {
		const category = categoryOf(entry);
		if (!isCopied(category)) return [entry];
		const queue = queues[category] ?? [];
		const isLastSlot = !target
			.slice(index + 1)
			.some((e) => categoryOf(e) === category);
		return queue.splice(0, isLastSlot ? queue.length : 1).map(take);
	});

	// Categories the target lacks follow what precedes them in the source
	for (const [index, entry] of source.entries()) {
		if (!copies.has(entry) || placed.has(entry)) continue;

		let at = result[0] && categoryOf(result[0]) === "content" ? 1 : 0;
		for (const previous of source.slice(0, index).toReversed()) {
			const anchor = copies.has(previous)
				? result.indexOf(copies.get(previous)!)
				: result.findLastIndex((e) => categoryOf(e) === categoryOf(previous));
			if (anchor >= 0) {
				at = anchor + 1;
				break;
			}
		}
		result.splice(at, 0, take(entry));
	}

	return result;
}

function categoryOf(entry: FilterEntry): Category {
	if (isAppearancePresetRef(entry)) return "preset";
	switch (entry.processor) {
		case "stroke":
		case "fill":
		case "content":
			return entry.processor;
		default:
			return "filters";
	}
}

/**
 * Whether a filter paints a gradient laid over the bounds of the element. A
 * stroke gradient that runs along or across the path follows the path instead.
 */
function isTurnableGradient(filter: Filter): boolean {
	if (filter.processor === "fill") {
		const { type } = (filter as FillAppearance).paramData.params.fill;
		return type !== "solid" && type !== "pattern";
	}
	if (filter.processor === "stroke") {
		const { strokeColor } = (filter as StrokeAppearance).paramData.params;
		return (
			strokeColor.type === "stroke-gradient" && strokeColor.mode === "within"
		);
	}
	return false;
}

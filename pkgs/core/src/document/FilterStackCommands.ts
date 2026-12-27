import {
	type BrushSettings,
	type Filter,
	type FilterEntry,
	isAppearancePresetRef,
	type StrokeAppearance,
} from "../schema";
import { hasSameContent } from "./compareElements";
import {
	type FilterCapabilityLookup,
	isUsableAsSubFilter,
} from "./elementGeometry/filterCapabilities";

/**
 * Editing operations over one appearance stack. The stack is addressed
 * through `read` / `write` so the same operations serve the selected
 * element's `filters` and a document appearance preset's `filters`.
 * `read` returns null when the stack cannot be edited right now.
 */
export class FilterStackCommands {
	public constructor(
		private readonly read: () => FilterEntry[] | null,
		private readonly write: (filters: FilterEntry[]) => void,
		private readonly filterLookup: FilterCapabilityLookup,
	) {}

	/**
	 * Update the brush settings of the stroke appearance at `filterIndex` of
	 * this stack. Unlike PaplicoCommands.updateSelectedElementsBrushSettings
	 * (which always targets the first stroke), this addresses one specific
	 * stroke appearance.
	 */
	public updateStrokeBrushSettings(
		filterIndex: number,
		brushSettings: BrushSettings | undefined,
	): void {
		const filters = this.read();
		if (!filters) return;

		const filter = filters[filterIndex];
		if (
			!filter ||
			isAppearancePresetRef(filter) ||
			filter.processor !== "stroke"
		)
			return;

		const strokeApp = filter as StrokeAppearance;
		if (
			areBrushSettingsSemanticallyEqual(
				strokeApp.paramData.params.brushSettings,
				brushSettings,
			)
		) {
			return;
		}

		this.updateFilter(filterIndex, {
			params: { brushSettings },
		});
	}

	public addFilter(filter: Filter): void {
		const filters = this.read();
		if (!filters) return;

		const newFilters = [...filters, this.normalize(filter, true)];
		this.write(newFilters);
	}

	public removeFilter(filterIndex: number): void {
		const filters = this.read();
		if (!filters) return;

		// The content appearance is structural (renders the element's own
		// content) and must not be deletable — it can only be toggled hidden.
		const target = filters[filterIndex];
		if (
			target &&
			!isAppearancePresetRef(target) &&
			target.processor === "content"
		)
			return;

		const newFilters = filters.filter((_, i) => i !== filterIndex);
		this.write(newFilters);
	}

	/**
	 * Update a filter at the given index.
	 * - Top-level Appearance properties (`enabled`, `opacity`, `blendMode`,
	 *   `applyToBackdrop`) are merged at the filter root.
	 * - Processor-specific parameters go through `updates.params`, merged into `paramData.params`.
	 */
	public updateFilter(
		filterIndex: number,
		updates: Partial<
			Pick<Filter, "enabled" | "opacity" | "blendMode" | "applyToBackdrop">
		> & {
			/** Processor-specific params, merged into paramData.params. */
			params?: Record<string, unknown>;
		},
	): void {
		const filters = this.read();
		if (!filters) return;

		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const { params, ...topUpdates } = updates;

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex) return filter;
			// A preset ref carries no params; only its enabled flag is editable.
			if (isAppearancePresetRef(filter)) {
				return topUpdates.enabled === undefined
					? filter
					: { ...filter, enabled: topUpdates.enabled };
			}
			if (!params) return { ...filter, ...topUpdates };

			return this.updateParams({ ...filter, ...topUpdates }, params);
		});

		this.write(newFilters);
	}

	/** Add a sub-filter to an appearance (fill/stroke) at the given filter index */
	public addSubFilter(filterIndex: number, subFilter: Filter): void {
		const filters = this.read();
		if (!filters) return;
		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const target = filters[filterIndex];
		if (isAppearancePresetRef(target)) return;
		if (target.processor !== "fill" && target.processor !== "stroke") return;
		if (!isUsableAsSubFilter(this.filterLookup, subFilter.processor)) return;

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex || isAppearancePresetRef(filter)) return filter;
			return {
				...filter,
				subFilters: [
					...(filter.subFilters ?? []),
					this.normalize(subFilter, true),
				],
			} as Filter;
		});

		this.write(newFilters);
	}

	/** Remove a sub-filter from an appearance at the given filter/sub-filter indices */
	public removeSubFilter(filterIndex: number, subFilterIndex: number): void {
		const filters = this.read();
		if (!filters) return;
		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const target = filters[filterIndex];
		if (isAppearancePresetRef(target) || !target.subFilters) return;

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex || isAppearancePresetRef(filter)) return filter;
			return {
				...filter,
				subFilters: filter.subFilters?.filter((_, si) => si !== subFilterIndex),
			} as Filter;
		});

		this.write(newFilters);
	}

	/** Update top-level fields (e.g. enabled) of a sub-filter within an appearance */
	public updateSubFilter(
		filterIndex: number,
		subFilterIndex: number,
		updates: Partial<{ enabled: boolean }>,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const target = filters[filterIndex];
		if (isAppearancePresetRef(target) || !target.subFilters) return;

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex || isAppearancePresetRef(filter)) return filter;
			return {
				...filter,
				subFilters: filter.subFilters?.map((sub, si) =>
					si === subFilterIndex ? { ...sub, ...updates } : sub,
				),
			} as Filter;
		});

		this.write(newFilters);
	}

	/** Update paramData.params of a sub-filter within an appearance */
	public updateSubFilterParams(
		filterIndex: number,
		subFilterIndex: number,
		paramUpdates: Record<string, unknown>,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const target = filters[filterIndex];
		if (isAppearancePresetRef(target) || !target.subFilters) return;

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex || isAppearancePresetRef(filter)) return filter;
			return {
				...filter,
				subFilters: filter.subFilters?.map((sub, si) => {
					if (si !== subFilterIndex) return sub;
					return sub.paramData ? this.updateParams(sub, paramUpdates) : sub;
				}),
			} as Filter;
		});

		this.write(newFilters);
	}

	/** Reorder a filter within the selected element's filters array */
	public reorderFilter(fromIndex: number, toIndex: number): void {
		const filters = this.read();
		if (!filters) return;
		if (fromIndex === toIndex) return;
		if (
			fromIndex < 0 ||
			fromIndex >= filters.length ||
			toIndex < 0 ||
			toIndex >= filters.length
		)
			return;

		const newFilters = [...filters];
		const [moved] = newFilters.splice(fromIndex, 1);
		newFilters.splice(toIndex, 0, moved);

		this.write(newFilters);
	}

	public reorderSubFilter(
		filterIndex: number,
		fromSubIndex: number,
		toSubIndex: number,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (fromSubIndex === toSubIndex) return;
		if (filterIndex < 0 || filterIndex >= filters.length) return;

		const target = filters[filterIndex];
		if (isAppearancePresetRef(target) || !target.subFilters) return;
		if (
			fromSubIndex < 0 ||
			fromSubIndex >= target.subFilters.length ||
			toSubIndex < 0 ||
			toSubIndex >= target.subFilters.length
		)
			return;

		const newSubFilters = [...target.subFilters];
		const [moved] = newSubFilters.splice(fromSubIndex, 1);
		newSubFilters.splice(toSubIndex, 0, moved);

		const newFilters = filters.map((filter, i) => {
			if (i !== filterIndex || isAppearancePresetRef(filter)) return filter;
			return { ...filter, subFilters: newSubFilters } as Filter;
		});

		this.write(newFilters);
	}

	public moveSubFilter(
		fromFilterIndex: number,
		subFilterIndex: number,
		toFilterIndex: number,
		toSubIndex?: number,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (fromFilterIndex === toFilterIndex) return;
		if (
			fromFilterIndex < 0 ||
			fromFilterIndex >= filters.length ||
			toFilterIndex < 0 ||
			toFilterIndex >= filters.length
		)
			return;

		const source = filters[fromFilterIndex];
		const target = filters[toFilterIndex];
		if (isAppearancePresetRef(source) || isAppearancePresetRef(target)) return;
		if (!source.subFilters) return;
		if (
			target.processor !== "fill" &&
			target.processor !== "stroke" &&
			target.processor !== "content"
		)
			return;
		if (subFilterIndex < 0 || subFilterIndex >= source.subFilters.length)
			return;

		const moved = source.subFilters[subFilterIndex];

		const newFilters = filters.map((filter, i) => {
			if (isAppearancePresetRef(filter)) return filter;
			if (i === fromFilterIndex) {
				return {
					...filter,
					subFilters: filter.subFilters?.filter(
						(_, si) => si !== subFilterIndex,
					),
				} as Filter;
			}
			if (i === toFilterIndex) {
				const existing = [...(filter.subFilters ?? [])];
				const insertAt =
					toSubIndex == null
						? existing.length
						: Math.max(0, Math.min(existing.length, toSubIndex));
				existing.splice(insertAt, 0, moved);
				return {
					...filter,
					subFilters: existing,
				} as Filter;
			}
			return filter;
		});

		this.write(newFilters);
	}

	public promoteSubFilter(
		fromFilterIndex: number,
		subFilterIndex: number,
		toFilterIndex: number,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (fromFilterIndex < 0 || fromFilterIndex >= filters.length) return;

		const source = filters[fromFilterIndex];
		if (isAppearancePresetRef(source) || !source.subFilters) return;
		if (subFilterIndex < 0 || subFilterIndex >= source.subFilters.length)
			return;

		const moved = source.subFilters[subFilterIndex];
		const newFilters = filters.map((filter, i) => {
			if (i !== fromFilterIndex || isAppearancePresetRef(filter)) return filter;
			return {
				...filter,
				subFilters: filter.subFilters?.filter((_, si) => si !== subFilterIndex),
			} as Filter;
		});

		const insertAt = Math.max(0, Math.min(newFilters.length, toFilterIndex));
		newFilters.splice(insertAt, 0, moved);

		this.write(newFilters);
	}

	public demoteFilterToSubFilter(
		fromFilterIndex: number,
		toFilterIndex: number,
		toSubIndex?: number,
	): void {
		const filters = this.read();
		if (!filters) return;
		if (fromFilterIndex === toFilterIndex) return;
		if (
			fromFilterIndex < 0 ||
			fromFilterIndex >= filters.length ||
			toFilterIndex < 0 ||
			toFilterIndex >= filters.length
		)
			return;

		const source = filters[fromFilterIndex];
		const target = filters[toFilterIndex];
		if (isAppearancePresetRef(source) || isAppearancePresetRef(target)) return;
		if (target.processor !== "fill" && target.processor !== "stroke") return;
		if (!isUsableAsSubFilter(this.filterLookup, source.processor)) return;

		const newFilters: FilterEntry[] = [];
		for (let i = 0; i < filters.length; i++) {
			if (i === fromFilterIndex) continue;
			const entry = filters[i];
			if (i === toFilterIndex && !isAppearancePresetRef(entry)) {
				const existing = [...(entry.subFilters ?? [])];
				const insertAt =
					toSubIndex == null
						? existing.length
						: Math.max(0, Math.min(existing.length, toSubIndex));
				existing.splice(insertAt, 0, source);
				newFilters.push({ ...entry, subFilters: existing } as Filter);
			} else {
				newFilters.push(entry);
			}
		}

		this.write(newFilters);
	}

	private normalize(filter: Filter, isNew = false): Filter {
		return (
			this.filterLookup
				.getHandler(filter.processor)
				?.onNormalizeFilter?.(filter, isNew) ?? filter
		);
	}

	/** The filter with `updates`, which name the current parameters. Saved ones can
	 *  have other names, so they are brought up to date first. */
	private updateParams(
		filter: Filter,
		updates: Record<string, unknown>,
	): Filter {
		const current = this.normalize(filter);
		const { params } = current.paramData;
		return this.normalize({
			...current,
			paramData: {
				...current.paramData,
				params: { ...(params as object | null), ...updates },
			},
		});
	}
}

export function areBrushSettingsSemanticallyEqual(
	left: unknown,
	right: unknown,
): boolean {
	if (left == null || right == null) return left == null && right == null;
	return hasSameContent(left, right);
}

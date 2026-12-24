import { beforeEach, describe, expect, it } from "vitest";
import {
	createFilterHandler,
	defineFilter,
} from "../renderer/filters/shared/defineFilter";
import { p } from "../renderer/filters/shared/filterParams";
import type { Filter, FilterEntry } from "../schema";
import type { FilterCapabilities } from "./elementGeometry/filterCapabilities";
import { FilterStackCommands } from "./FilterStackCommands";

describe("FilterStackCommands.addSubFilter", () => {
	let filters: FilterEntry[];
	let stack: FilterStackCommands;

	beforeEach(() => {
		filters = [filter("fill")];
		stack = new FilterStackCommands(
			() => filters,
			(next) => {
				filters = next;
			},
			{ getHandler: (processor) => HANDLERS[processor] },
		);
	});

	it("should add a filter whose handler allows it under the fill", () => {
		const blur = filter("blur");
		stack.addSubFilter(0, blur);

		expect((filters[0] as Filter).subFilters).toEqual([blur]);
	});

	it("should not add a filter whose handler says it cannot be a sub-filter", () => {
		stack.addSubFilter(0, filter("svg:gaussian-blur"));

		expect((filters[0] as Filter).subFilters).toBeUndefined();
	});

	it("should not add a filter that has no registered handler", () => {
		stack.addSubFilter(0, filter("unknown"));

		expect((filters[0] as Filter).subFilters).toBeUndefined();
	});
});

describe("FilterStackCommands parameter updates", () => {
	it("should bring added and updated parameters to what the filter accepts", () => {
		let filters: FilterEntry[] = [filter("fill")];
		const stack = new FilterStackCommands(
			() => filters,
			(next) => {
				filters = next;
			},
			{
				getHandler: () => ({
					postProcess: () => {},
					onNormalizeFilter: (updated, isNew) => ({
						...updated,
						paramData: {
							...updated.paramData,
							params: {
								...(updated.paramData.params as object),
								...(isNew ? { added: true } : { normalized: true }),
							},
						},
					}),
				}),
			},
		);

		stack.addFilter(filter("blur"));
		stack.updateFilter(0, { params: { a: 1 } });
		stack.addSubFilter(0, filter("blur"));
		stack.updateSubFilterParams(0, 0, { b: 2 });

		const [fill, blur] = filters as Filter[];
		expect(blur.paramData.params).toEqual({ added: true });
		expect(fill.paramData.params).toEqual({ a: 1, normalized: true });
		expect(fill.subFilters?.[0].paramData.params).toEqual({
			b: 2,
			added: true,
			normalized: true,
		});
	});
});

describe("FilterStackCommands with a filter of a newer version", () => {
	it("should apply an update over the upgraded parameters", () => {
		const handler = createFilterHandler(
			defineFilter({
				abi: 1,
				id: "test:renamed",
				params: { radius: p.number({ default: 5 }) },
				paramsVersion: 2,
				upgradeParams: ({ size }) => ({ radius: size }),
				setup: () => ({ postProcess: () => {} }),
			}),
		);
		let filters: FilterEntry[] = [
			{
				...filter("test:renamed"),
				paramData: { version: "1", params: { size: 20 } },
			},
		];
		const stack = new FilterStackCommands(
			() => filters,
			(next) => {
				filters = next;
			},
			{ getHandler: () => handler },
		);

		stack.updateFilter(0, { opacity: 0.5 });
		expect((filters[0] as Filter).paramData).toEqual({
			version: "1",
			params: { size: 20 },
		});

		stack.updateFilter(0, { params: { radius: 30 } });
		expect((filters[0] as Filter).paramData).toEqual({
			version: "2",
			params: { radius: 30 },
		});
	});
});

describe("FilterStackCommands.moveSubFilter", () => {
	it("should insert at the specified sub-filter index in the target appearance", () => {
		const blur = filter("blur", "sf-blur");
		const shadow = filter("drop-shadow", "sf-shadow");
		let filters: FilterEntry[] = [
			{ ...filter("fill", "f-1"), subFilters: [blur] },
			{ ...filter("stroke", "f-2"), subFilters: [shadow] },
		];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.moveSubFilter(0, 0, 1, 0);

		expect((filters[0] as Filter).subFilters).toEqual([]);
		expect((filters[1] as Filter).subFilters).toEqual([blur, shadow]);
	});
});

describe("FilterStackCommands.promoteSubFilter", () => {
	it("should remove the sub-filter from its appearance and insert it at the top-level index", () => {
		const blur = filter("blur", "sf-blur");
		const fill: Filter = { ...filter("fill", "f-1"), subFilters: [blur] };
		let filters: FilterEntry[] = [fill];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.promoteSubFilter(0, 0, 1);

		expect(filters.map((f) => f.uid)).toEqual(["f-1", "sf-blur"]);
		expect((filters[0] as Filter).subFilters).toEqual([]);
	});

	it("should insert before the appearance when target index is 0", () => {
		const blur = filter("blur", "sf-blur");
		const fill: Filter = { ...filter("fill", "f-1"), subFilters: [blur] };
		let filters: FilterEntry[] = [fill];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.promoteSubFilter(0, 0, 0);

		expect(filters.map((f) => f.uid)).toEqual(["sf-blur", "f-1"]);
		expect((filters[1] as Filter).subFilters).toEqual([]);
	});
});

describe("FilterStackCommands.demoteFilterToSubFilter", () => {
	it("should move a usable top-level filter into an appearance at the specified sub-index", () => {
		const blur = filter("blur", "f-blur");
		const shadow = filter("drop-shadow", "sf-shadow");
		const fill: Filter = { ...filter("fill", "f-fill"), subFilters: [shadow] };
		let filters: FilterEntry[] = [blur, fill];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.demoteFilterToSubFilter(0, 1, 0);

		expect(filters.map((f) => f.uid)).toEqual(["f-fill"]);
		expect((filters[0] as Filter).subFilters).toEqual([blur, shadow]);
	});

	it("should reject filters that cannot be used as sub-filters", () => {
		const svgBlur = filter("svg:gaussian-blur", "f-svg");
		const fill = filter("fill", "f-fill");
		let filters: FilterEntry[] = [svgBlur, fill];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.demoteFilterToSubFilter(0, 1, 0);

		expect(filters.map((f) => f.uid)).toEqual(["f-svg", "f-fill"]);
		expect((filters[1] as Filter).subFilters).toBeUndefined();
	});

	it("should reject moving into a non-appearance filter", () => {
		const blur = filter("blur", "f-blur");
		const other = filter("blur", "f-other");
		let filters: FilterEntry[] = [blur, other];
		const stack = createStack(
			() => filters,
			(next) => {
				filters = next;
			},
		);

		stack.demoteFilterToSubFilter(0, 1, 0);

		expect(filters.map((f) => f.uid)).toEqual(["f-blur", "f-other"]);
	});
});

function createStack(
	read: () => FilterEntry[],
	write: (next: FilterEntry[]) => void,
) {
	return new FilterStackCommands(read, write, {
		getHandler: (processor) => HANDLERS[processor],
	});
}

const HANDLERS: Record<string, FilterCapabilities> = {
	blur: {},
	"drop-shadow": {},
	"svg:gaussian-blur": { usableAsSubFilter: false },
};

function filter(processor: string, uid = `filter-${processor}`): Filter {
	return {
		uid,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

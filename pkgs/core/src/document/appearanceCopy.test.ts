import { describe, expect, it } from "vitest";
import type {
	AppearancePreset,
	FillAppearance,
	Filter,
	FilterEntry,
} from "../schema";
import {
	type AppearanceCopyTargets,
	copyAppearanceStack,
} from "./appearanceCopy";

describe("copyAppearanceStack", () => {
	describe("with every category", () => {
		it("should take the source order and keep the content of the target", () => {
			const result = copyAppearanceStack(
				[filter("fill", "s-fill"), filter("stroke", "s-stroke")],
				[filter("content", "t-content"), filter("fill", "t-fill")],
				all,
				new Map(),
			);

			expect(uids(result).at(0)).toBe("t-content");
			expect(processors(result)).toEqual(["content", "fill", "stroke"]);
			expect(uids(result).at(1)).toBe("t-fill");
		});

		it("should copy a preset ref as a ref", () => {
			const result = copyAppearanceStack(
				[ref("preset")],
				[filter("fill", "t-fill")],
				all,
				presets,
			);

			expect(result).toMatchObject([{ type: "preset", presetUid: "preset" }]);
		});

		it("should expand a preset whose gradient has to be turned", () => {
			const result = copyAppearanceStack([ref("preset")], [], all, presets, {
				a: 0,
				b: 1,
				c: -1,
				d: 0,
				e: 1,
				f: 0,
			});

			const [fill] = result as FillAppearance[];
			expect(fill.paramData.params.fill).toMatchObject({ x1: 0.5, y1: 0 });
		});
	});

	describe("with some categories", () => {
		it("should replace them where the target has them", () => {
			const result = copyAppearanceStack(
				[filter("fill", "s-fill"), filter("stroke", "s-stroke")],
				[filter("fill", "t-fill"), filter("stroke", "t-stroke")],
				{ ...all, stroke: false },
				new Map(),
			);

			expect(uids(result)).toEqual(["t-fill", "t-stroke"]);
		});

		it("should add a missing category in the order of the source", () => {
			const result = copyAppearanceStack(
				[filter("stroke", "s-stroke"), filter("fill", "s-fill")],
				[filter("fill", "t-fill")],
				{ ...all, fill: false },
				new Map(),
			);

			expect(processors(result)).toEqual(["stroke", "fill"]);
		});

		it("should remove a category the source lacks", () => {
			const result = copyAppearanceStack(
				[filter("fill", "s-fill")],
				[filter("fill", "t-fill"), filter("stroke", "t-stroke")],
				{ ...all, fill: false },
				new Map(),
			);

			expect(uids(result)).toEqual(["t-fill"]);
		});

		it("should copy the wanted part of a preset", () => {
			const result = copyAppearanceStack(
				[ref("preset")],
				[filter("stroke", "t-stroke")],
				{ ...all, stroke: false },
				presets,
			);

			expect(processors(result)).toEqual(["fill", "stroke"]);
		});
	});
});

const all: AppearanceCopyTargets = { stroke: true, fill: true, filters: true };

const presets = new Map<string, AppearancePreset>([
	[
		"preset",
		{
			uid: "preset",
			name: "preset",
			filters: [
				filter("fill", "p-fill", {
					fill: { type: "linear", x1: 0, y1: 0.5, x2: 1, y2: 0.5, stops: [] },
				}),
			],
		},
	],
]);

function filter(
	processor: string,
	uid: string,
	params: Record<string, unknown> = {
		fill: { type: "solid", color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } },
		strokeColor: {
			type: "solid",
			color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
		},
	},
): Filter {
	return {
		uid,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

function ref(presetUid: string): FilterEntry {
	return { type: "preset", uid: "ref", presetUid };
}

function uids(entries: FilterEntry[]): string[] {
	return entries.map((e) => e.uid);
}

function processors(entries: FilterEntry[]): string[] {
	return (entries as Filter[]).map((f) => f.processor);
}

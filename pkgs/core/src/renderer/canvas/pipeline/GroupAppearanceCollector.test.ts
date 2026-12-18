import { describe, expect, it } from "vitest";
import { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import { resolveGroupPathUnion } from "../../../document/elementGeometry/groupGeometry";
import { createIdentityTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	CubicBezierSegment,
	FillAppearance,
	Filter,
	Group,
	Path,
} from "../../../schema";
import {
	mockCompoundPath,
	mockGroup,
	mockPath,
	mockTextElement,
} from "../../../testUtils/mockElements";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import { computeSubPathSignedArea } from "../../../utils/geometry/measure/area";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import { reverseSubPath } from "../../../utils/geometry/reshape/segment";
import { PuckerBloatFilterHandler } from "../../filters/PuckerBloatFilter/PuckerBloatFilter";
import {
	collectGroupSegments,
	type TextGlyphPathsResolver,
} from "./GroupAppearanceCollector";

describe("collectGroupSegments", () => {
	it("should keep a child's hole wound against its outer contour", () => {
		const areas = collectedAreas([ringPath("ring", 0, false)]);

		expect(areas[0]).toBeGreaterThan(0);
		expect(areas[1]).toBeLessThan(0);
	});

	it("should turn a child whose outer contour winds clockwise, hole included", () => {
		const areas = collectedAreas([ringPath("ring", 0, true)]);

		expect(areas[0]).toBeGreaterThan(0);
		expect(areas[1]).toBeLessThan(0);
	});

	it("should wind the outer contours of all children the same way", () => {
		const areas = collectedAreas([
			ringPath("a", 0, false),
			ringPath("b", 5, true),
		]);

		expect(areas.map(Math.sign)).toEqual([1, -1, 1, -1]);
	});

	it("should leave out a hidden child", () => {
		const hidden = rectPath("hidden", 0, 0, 10, 10);
		hidden.visible = false;

		const bounds = collectedBounds([hidden, rectPath("shown", 20, 0, 30, 10)]);

		expect(bounds).toEqual({ minX: 20, maxX: 30 });
	});

	it("should take the shape of a nested clip group from its clip path", () => {
		const clipPath = rectPath("clip", 0, 0, 10, 10);
		const big = rectPath("big", -20, -20, 30, 30);
		const nested = {
			...mockGroup("nested", [clipPath.id, big.id]),
			clipPathId: clipPath.id,
		};

		const bounds = collectedBounds([nested], [clipPath, big]);

		expect(bounds).toEqual({ minX: 0, maxX: 10 });
	});

	it("should collect a text child's glyph outlines under the text and nested group transforms", () => {
		const text = {
			...mockTextElement("text-1"),
			transform: { ...createIdentityTransform(), x: 15 },
		};
		const nested = {
			...mockGroup("nested", [text.id]),
			transform: { ...createIdentityTransform(), x: 25 },
		};
		const glyphs = new Map([
			[text.id, [{ segments: closedRectSegments(0, 0, 10, 10) }]],
		]);

		const bounds = collectedBounds(
			[nested],
			[text],
			(el) => glyphs.get(el.id) ?? null,
		);

		expect(bounds).toEqual({ minX: 40, maxX: 50 });
	});

	it("should normalize each glyph individually so holes stay wound against their own outer contour", () => {
		const text = mockTextElement("text-1");
		const bigGlyph = {
			segments: counterClockwise(closedRectSegments(0, 0, 30, 30)),
		};
		const reversedRingGlyph = ringPath("glyph-o", 40, true);
		const group = mockGroup("group", [text.id]);

		const segments = collectGroupSegments(
			group,
			new Map<string, AnyArtObject>([[text.id, text]]),
			new CompoundPathCache(),
			() => [bigGlyph, reversedRingGlyph],
		);
		const areas = splitIntoSubPaths(segments).map(computeSubPathSignedArea);

		expect(areas.map(Math.sign)).toEqual([1, 1, -1]);
	});

	it("should resolve child path geometry filters and nested compound path transforms when filterRenderer is supplied", () => {
		const bloatHandler = new PuckerBloatFilterHandler();
		const lookup: FilterCapabilityLookup = {
			getHandler: (processor) =>
				processor === "pucker-bloat" ? bloatHandler : undefined,
		};
		const bloatedChild = rectPath("bloated", 0, 0, 20, 20);
		bloatedChild.filters = [
			{
				uid: "pb-1",
				processor: "pucker-bloat",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { amount: 0.5 } },
			} as Filter,
		];
		const source = rectPath("src", 0, 0, 10, 10);
		const movedCompound = {
			...mockCompoundPath("cp", [source.id]),
			transform: { ...createIdentityTransform(), x: 100 },
		};
		const group = mockGroup("group", [bloatedChild.id, movedCompound.id]);
		const segments = collectGroupSegments(
			group,
			new Map<string, AnyArtObject>([
				[bloatedChild.id, bloatedChild],
				[source.id, source],
				[movedCompound.id, movedCompound],
			]),
			new CompoundPathCache(),
			undefined,
			lookup,
		);

		const xs = segments.flatMap((seg) => [
			seg.start?.x ?? seg.end.x,
			seg.end.x,
		]);
		expect(Math.max(...xs)).toBeCloseTo(110);
		expect(segments.some((seg) => seg.cp1.x !== 0 || seg.cp1.y !== 0)).toBe(
			true,
		);
	});

	it("should subtract a deformed front child from the back child and inherit the back child's fill in resolveGroupPathUnion", () => {
		const puckerHandler = new PuckerBloatFilterHandler();
		const lookup: FilterCapabilityLookup = {
			getHandler: (processor) =>
				processor === "pucker-bloat" ? puckerHandler : undefined,
		};
		const backFill: FillAppearance = {
			uid: "fill-back",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 1, b: 1, a: 1 },
					},
				},
			},
		};
		const frontFill: FillAppearance = {
			uid: "fill-front",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
					},
				},
			},
		};
		const back = ringPath("back", 0, false);
		back.filters = [backFill];
		const front = rectPath("front", 5, 0, 15, 10);
		front.filters = [
			frontFill,
			{
				uid: "pb-front",
				processor: "pucker-bloat",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { amount: -0.5 } },
			} as Filter,
		];
		const group: Group = {
			...mockGroup("pf-group", [back.id, front.id]),
			filters: [
				{
					uid: "pu-1",
					processor: "path-union",
					opacity: 1,
					blendMode: "normal",
					paramData: { version: "1", params: { mode: "difference" } },
				} as Filter,
			],
		};
		const map = new Map<string, AnyArtObject>([
			[group.id, group],
			[back.id, back],
			[front.id, front],
		]);

		const diffResolved = resolveGroupPathUnion(
			group,
			map,
			new CompoundPathCache(),
			lookup,
		);
		expect(diffResolved?.usesGroupOwnAppearances).toBe(false);
		expect(diffResolved?.paintAppearances).toEqual([backFill]);
		expect(diffResolved?.segments.length).toBeGreaterThan(0);

		const intersectGroup: Group = {
			...group,
			filters: [
				{
					uid: "pu-2",
					processor: "path-union",
					opacity: 1,
					blendMode: "normal",
					paramData: { version: "1", params: { mode: "intersection" } },
				} as Filter,
			],
		};
		const intersectResolved = resolveGroupPathUnion(
			intersectGroup,
			map,
			new CompoundPathCache(),
			lookup,
		);
		expect(intersectResolved?.paintAppearances).toEqual([frontFill]);
		const xs = (intersectResolved?.segments ?? []).map((s) => s.end.x);
		expect(Math.min(...xs)).toBeCloseTo(55 / 12, 2);
		expect(Math.max(...xs)).toBeLessThanOrEqual(10.1);
	});

	it("should preserve intrinsic cornerRadius on negative-winding child paths under group path-union", () => {
		const roundedBack = mockPath("rounded-back");
		// Negative signed area triggers winding normalization in appendNormalized.
		const negativeRect = reverseSubPath(closedRectSegments(0, 0, 100, 100));
		if (computeSubPathSignedArea(negativeRect) >= 0) {
			throw new Error("Expected negative signed area fixture");
		}
		roundedBack.segments = negativeRect.map((seg) => ({
			...seg,
			cornerRadius: 20,
		}));
		const bar = rectPath("bar", 50, 25, 150, 75);

		const lookup: FilterCapabilityLookup = {
			getHandler: () => undefined,
		};
		const group: Group = {
			type: "group",
			id: "group",
			childIds: [roundedBack.id, bar.id],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			filters: [
				{
					uid: "pu-round",
					processor: "path-union",
					opacity: 1,
					blendMode: "normal",
					paramData: { version: "1", params: { mode: "union" } },
				} as Filter,
			],
		};
		const map = new Map<string, AnyArtObject>([
			[group.id, group],
			[roundedBack.id, roundedBack],
			[bar.id, bar],
		]);

		const resolved = resolveGroupPathUnion(
			group,
			map,
			new CompoundPathCache(),
			lookup,
		);
		expect(resolved).not.toBeNull();
		const endpoints = (resolved?.segments ?? []).map((s) => s.end);
		// Sharp (0, 0) and (0, 100) corners must be trimmed away by radius 20.
		expect(endpoints.some((p) => Math.hypot(p.x, p.y) < 1)).toBe(false);
		expect(endpoints.some((p) => Math.hypot(p.x, p.y - 100) < 1)).toBe(false);
	});
});

/** The x range of what a group of `children` collects. */
function collectedBounds(
	children: AnyArtObject[],
	nestedContent: AnyArtObject[] = [],
	getTextGlyphPaths?: TextGlyphPathsResolver,
): { minX: number; maxX: number } {
	const group = mockGroup(
		"group",
		children.map((child) => child.id),
	);
	const segments = collectGroupSegments(
		group,
		new Map<string, AnyArtObject>(
			[...children, ...nestedContent].map((el) => [el.id, el]),
		),
		new CompoundPathCache(),
		getTextGlyphPaths,
	);
	const xs = segments.flatMap((seg) => [seg.start?.x ?? seg.end.x, seg.end.x]);
	return { minX: Math.min(...xs), maxX: Math.max(...xs) };
}

function rectPath(
	id: string,
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): Path {
	const path = mockPath(id);
	path.segments = closedRectSegments(minX, minY, maxX, maxY);
	return path;
}

/** Signed areas of the subpaths a group of `children` collects, in order. */
function collectedAreas(children: Path[]): number[] {
	const group: Group = {
		type: "group",
		id: "group",
		childIds: children.map((child) => child.id),
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
	const segments = collectGroupSegments(
		group,
		new Map<string, AnyArtObject>(children.map((child) => [child.id, child])),
		new CompoundPathCache(),
	);
	return splitIntoSubPaths(segments).map(computeSubPathSignedArea);
}

/** A 10×10 square with a 4×4 hole. `reversed` flips both contours. */
function ringPath(id: string, x: number, reversed: boolean): Path {
	const outer = counterClockwise(closedRectSegments(x, 0, x + 10, 10));
	const hole = reverseSubPath(
		counterClockwise(closedRectSegments(x + 3, 3, x + 7, 7)),
	);
	const contours = reversed
		? [reverseSubPath(outer), reverseSubPath(hole)]
		: [outer, hole];
	return {
		type: "path",
		id,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: contours.flatMap((contour) => [
			{ ...contour[0], isMoved: true },
			...contour.slice(1),
		]),
	};
}

function counterClockwise(
	segments: CubicBezierSegment[],
): CubicBezierSegment[] {
	return computeSubPathSignedArea(segments) < 0
		? reverseSubPath(segments)
		: segments;
}

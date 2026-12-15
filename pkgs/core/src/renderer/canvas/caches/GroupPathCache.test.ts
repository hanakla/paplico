import { describe, expect, it, vi } from "vitest";
import { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import type { AnyArtObject, CubicBezierSegment, Path } from "../../../schema";
import {
	mockCompoundPath,
	mockGroup,
	mockPath,
	mockTextElement,
} from "../../../testUtils/mockElements";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import { GroupPathCache } from "./GroupPathCache";

describe("GroupPathCache", () => {
	it("should follow an edited source of a compound path inside the group", () => {
		const cache = new GroupPathCache();
		const compoundPathCache = new CompoundPathCache();
		const group = mockGroup("group-1", ["compound-1"]);
		const compound = mockCompoundPath("compound-1", ["source-1"]);
		const elementsAt = (size: number) => {
			const source = mockPath("source-1");
			source.segments = closedRectSegments(-size, -size, size, size);
			return new Map<string, AnyArtObject>([
				[group.id, group],
				[compound.id, compound],
				[source.id, source],
			]);
		};
		cache.resolve(group, elementsAt(50), compoundPathCache);

		const segments = cache.resolve(group, elementsAt(150), compoundPathCache);

		expect(maxAnchorX(segments)).toBeCloseTo(150);
	});

	it("should follow a child being hidden", () => {
		const cache = new GroupPathCache();
		const compoundPathCache = new CompoundPathCache();
		const group = mockGroup("group-1", ["path-1"]);
		const path = mockPath("path-1");
		path.segments = closedRectSegments(0, 0, 10, 10);
		cache.resolve(
			group,
			new Map<string, AnyArtObject>([
				[group.id, group],
				[path.id, path],
			]),
			compoundPathCache,
		);

		const segments = cache.resolve(
			group,
			new Map<string, AnyArtObject>([
				[group.id, group],
				[path.id, { ...path, visible: false }],
			]),
			compoundPathCache,
		);

		expect(segments).toEqual([]);
	});

	it("should recompute when a text child's glyph outlines finish loading and reuse the cache once ready", () => {
		const cache = new GroupPathCache();
		const compoundPathCache = new CompoundPathCache();
		const group = mockGroup("group-1", ["text-1"]);
		const text = mockTextElement("text-1");
		const elements = new Map<string, AnyArtObject>([
			[group.id, group],
			[text.id, text],
		]);
		let glyphPaths: Pick<Path, "segments">[] | null = null;
		const resolver = vi.fn(() => glyphPaths);

		expect(cache.resolve(group, elements, compoundPathCache, resolver)).toEqual(
			[],
		);
		expect(resolver).toHaveBeenCalledTimes(1);

		const loadedSegments = closedRectSegments(0, 0, 80, 20);
		glyphPaths = [{ segments: loadedSegments }];
		const firstReady = cache.resolve(
			group,
			elements,
			compoundPathCache,
			resolver,
		);
		expect(maxAnchorX(firstReady)).toBeCloseTo(80);
		expect(resolver).toHaveBeenCalledTimes(2);

		const secondReady = cache.resolve(
			group,
			elements,
			compoundPathCache,
			resolver,
		);
		expect(secondReady).toBe(firstReady);
		expect(resolver).toHaveBeenCalledTimes(3);
	});
});

function maxAnchorX(segments: CubicBezierSegment[]): number {
	return Math.max(
		...segments.flatMap((seg) => [seg.start?.x ?? -Infinity, seg.end.x]),
	);
}

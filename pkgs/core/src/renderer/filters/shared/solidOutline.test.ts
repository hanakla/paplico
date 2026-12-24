import { describe, expect, it, vi } from "vitest";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import type {
	AnyArtObject,
	BezierPoint,
	CubicBezierSegment,
	Filter,
	Path,
} from "../../../schema";
import { computeSubPathSignedArea } from "../../../utils/geometry/measure/area";
import { pathUnionFilter } from "../PathUnionFilter/PathUnionFilter";
import { createFilterHandler } from "./defineFilter";
import type { Solid3DFilterLookup } from "./solidCompositing";
import {
	buildExtrudeOutline,
	buildTextGlyphOutline,
	collectGroupExtrudeOutline,
	resolveFillAppearance,
	resolveFillBaseColor,
} from "./solidOutline";

describe("collectGroupExtrudeOutline", () => {
	it("should apply group-level pre-filters to a combined extrude outline even without group fill/stroke", () => {
		const child = childFillPath("child-1");
		const group = groupWithExtrude(["child-1"]);
		(group as unknown as { filters: Filter[] }).filters.unshift(
			appearance("path-offset"),
		);
		const filterRenderer = {
			getHandler: (processor: string) =>
				processor === "path-offset"
					? {
							preProcess: (segments: CubicBezierSegment[]) =>
								translateSegments(segments, 10, 0),
						}
					: undefined,
		} as unknown as Solid3DFilterLookup;

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			toMap(group, child),
			{} as unknown as CompoundPathCache,
			{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			filterRenderer,
			() => null,
			() => {},
		);

		const xs = outline.flatMap((seg) => [
			...(seg.start ? [seg.start.x] : []),
			seg.end.x,
		]);
		expect(Math.min(...xs)).toBeCloseTo(10);
	});

	it("should apply a child path's own corner-radius fillet to the group's extrude outline", () => {
		const sharpChild = childFillPath("child-1");
		const filletedChild = {
			...sharpChild,
			segments: squareSegments().map((s) => ({ ...s, cornerRadius: 15 })),
		} as unknown as AnyArtObject;
		const elementsMap = toMap(filletedChild);
		const filterRenderer = {
			getHandler: () => undefined,
		} as unknown as Solid3DFilterLookup;

		const sharpOutline = collectGroupExtrudeOutline(
			groupWithExtrude(["child-1"]) as unknown as Parameters<
				typeof collectGroupExtrudeOutline
			>[0],
			toMap(sharpChild),
			{} as unknown as CompoundPathCache,
			{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			filterRenderer,
			() => null,
			() => {},
		);
		const filletedOutline = collectGroupExtrudeOutline(
			groupWithExtrude(["child-1"]) as unknown as Parameters<
				typeof collectGroupExtrudeOutline
			>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			filterRenderer,
			() => null,
			() => {},
		);

		// A fillet has strictly more (small, curved) segments than a sharp
		// corner, and it cuts area off every corner.
		expect(filletedOutline.length).toBeGreaterThan(sharpOutline.length);
		const sharpArea = Math.abs(computeSubPathSignedArea(sharpOutline));
		const filletedArea = Math.abs(computeSubPathSignedArea(filletedOutline));
		expect(filletedArea).toBeLessThan(sharpArea);
	});

	const identity = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
	const noOpFilterRenderer = {
		getHandler: () => undefined,
	} as unknown as Solid3DFilterLookup;

	function keyPath(id: string, offsetX: number, offsetY: number): AnyArtObject {
		return {
			...childFillPath(id),
			segments: squareSegments().map((s) => ({
				...s,
				start: s.start
					? { ...s.start, x: s.start.x + offsetX, y: s.start.y + offsetY }
					: undefined,
				end: { ...s.end, x: s.end.x + offsetX, y: s.end.y + offsetY },
			})),
		} as unknown as AnyArtObject;
	}

	function blendChild(id: string, objectIds: string[]): AnyArtObject {
		return {
			id,
			type: "blend",
			transform: identity,
			opacity: 1,
			blendMode: "normal",
			objectIds,
			spacing: { type: "steps", count: 1 },
			placementEasing: { type: "linear" },
			appearanceEasing: { type: "linear" },
		} as unknown as AnyArtObject;
	}

	it("should contribute a blend child's keys AND its interpolated intermediates to the group's extrude outline", () => {
		const keyA = keyPath("key-a", 0, 0);
		const keyB = keyPath("key-b", 200, 200);
		const blend = blendChild("blend-1", ["key-a", "key-b"]);
		const group = groupWithExtrude(["blend-1"]);
		const elementsMap = toMap(group, blend, keyA, keyB);

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			identity,
			noOpFilterRenderer,
			() => null,
			() => {},
		);

		expect(outline.length).toBeGreaterThan(0);
		// 2 keys + 1 intermediate (spacing: steps, count 1) = 3 sub-paths.
		expect(splitByIsMoved(outline)).toHaveLength(3);
	});

	it("should skip a blend with fewer than two resolvable keys", () => {
		const keyA = keyPath("key-a", 0, 0);
		const blend = blendChild("blend-1", ["key-a", "missing-key"]);
		const group = groupWithExtrude(["blend-1"]);
		const elementsMap = toMap(group, blend, keyA);

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			identity,
			noOpFilterRenderer,
			() => null,
			() => {},
		);

		expect(outline).toEqual([]);
	});

	function textChild(id: string, x: number, y: number): AnyArtObject {
		return {
			id,
			type: "text",
			transform: identity,
			x,
			y,
			opacity: 1,
			blendMode: "normal",
		} as unknown as AnyArtObject;
	}

	it("should contribute a text child's cached glyph outline, offset by its x/y, to the group's extrude outline", () => {
		const text = textChild("text-1", 10, 20);
		const group = groupWithExtrude(["text-1"]);
		const elementsMap = toMap(group, text);
		const glyphPath = {
			id: "glyph-1",
			type: "path",
			transform: identity,
			opacity: 1,
			blendMode: "normal",
			segments: squareSegments(),
		} as unknown as Path;
		const resolveTextOutline = vi.fn(() => ({
			paths: [glyphPath],
			localBounds: { minX: 0, minY: 0, maxX: 40, maxY: 40 },
		}));
		const requestTextOutline = vi.fn();

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			identity,
			noOpFilterRenderer,
			resolveTextOutline as unknown as Parameters<
				typeof collectGroupExtrudeOutline
			>[5],
			requestTextOutline,
		);

		expect(outline.length).toBeGreaterThan(0);
		expect(requestTextOutline).not.toHaveBeenCalled();
		// The glyph starts at 0 on both axes, and the text lies at (10, 20).
		const anchors = outline.flatMap((s) =>
			s.start ? [s.start, s.end] : [s.end],
		);
		expect(Math.min(...anchors.map((p) => p.x))).toBeCloseTo(10);
		expect(Math.min(...anchors.map((p) => p.y))).toBeCloseTo(20);
	});

	it("should contribute nothing (yet) for a text child on a cache miss, and warm the cache", () => {
		const text = textChild("text-1", 10, 20);
		const group = groupWithExtrude(["text-1"]);
		const elementsMap = toMap(group, text);
		const requestTextOutline = vi.fn();

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			identity,
			noOpFilterRenderer,
			() => null,
			requestTextOutline,
		);

		expect(outline).toEqual([]);
		expect(requestTextOutline).toHaveBeenCalledTimes(1);
		expect(requestTextOutline.mock.calls[0][0].id).toBe("text-1");
	});

	it("should contribute an image child's rectangular plane to the group's extrude outline", () => {
		const image = {
			id: "image-1",
			type: "image",
			transform: identity,
			resourceUid: "file-1",
			x: 0,
			y: 0,
			width: 40,
			height: 40,
		} as unknown as AnyArtObject;
		const group = groupWithExtrude(["image-1"]);
		const elementsMap = toMap(group, image);

		const outline = collectGroupExtrudeOutline(
			group as unknown as Parameters<typeof collectGroupExtrudeOutline>[0],
			elementsMap,
			{} as unknown as CompoundPathCache,
			identity,
			noOpFilterRenderer,
			() => null,
			() => {},
		);

		expect(outline.length).toBeGreaterThan(0);
		const anchors = outline.flatMap((s) =>
			s.start ? [s.start, s.end] : [s.end],
		);
		expect(Math.min(...anchors.map((p) => p.x))).toBeCloseTo(-20);
		expect(Math.max(...anchors.map((p) => p.x))).toBeCloseTo(20);
	});
});

describe("buildExtrudeOutline", () => {
	it("should return the segments as-is without a stroke appearance", () => {
		const segments = squareSegments();
		expect(buildExtrudeOutline([appearance("fill")], segments)).toBe(segments);
	});

	it("should sweep an open path into a closed slab outline", () => {
		const line = [lineSeg({ x: 0, y: 0 }, { x: 40, y: 0 }, true)];
		const outline = buildExtrudeOutline([strokeAppearance(10)], line);

		const subs = splitByIsMoved(outline);
		expect(subs).toHaveLength(1);
		// The sweep spans ±half the stroke width around the line.
		const ys = subs[0].flatMap((s) => [
			...(s.start ? [s.start.y] : []),
			s.end.y,
		]);
		expect(Math.min(...ys)).toBeCloseTo(-5, 0);
		expect(Math.max(...ys)).toBeCloseTo(5, 0);
	});

	it("should build an outer ring and a counter-wound hole for a stroke-only closed path", () => {
		const outline = buildExtrudeOutline(
			[strokeAppearance(10)],
			squareSegments(),
		);

		const areas = splitByIsMoved(outline).map(computeSubPathSignedArea);
		expect(areas).toHaveLength(2);
		// Outer expansion is CCW-positive, the hole counter-wound and smaller.
		expect(areas[0]).toBeGreaterThan(40 * 40);
		expect(areas[1]).toBeLessThan(0);
		expect(Math.abs(areas[1])).toBeLessThan(areas[0]);
	});

	it("should merge fill and stroke into one solid with no hole", () => {
		const outline = buildExtrudeOutline(
			[solidFillAppearance(), strokeAppearance(10)],
			squareSegments(),
		);

		const areas = splitByIsMoved(outline).map(computeSubPathSignedArea);
		// The fill covers the middle, so the union has no interior hole — one
		// solid, the outward-swept boundary (larger than the 40×40 fill).
		expect(areas).toHaveLength(1);
		expect(areas[0]).toBeGreaterThan(40 * 40);
	});

	it("should collapse the hole when the stroke is wider than the shape", () => {
		// A 40×40 square with a 120-wide stroke is fully painted — no frame hole.
		const outline = buildExtrudeOutline(
			[strokeAppearance(120)],
			squareSegments(),
		);

		const areas = splitByIsMoved(outline).map(computeSubPathSignedArea);
		expect(areas).toHaveLength(1);
		expect(areas[0]).toBeGreaterThan(0);
	});
});

describe("resolveFillAppearance", () => {
	it("should return the enabled fill appearance carrying a fill", () => {
		const fill = gradientFillAppearance();
		expect(resolveFillAppearance([appearance("stroke"), fill])).toBe(fill);
	});

	it("should return null without a usable fill appearance", () => {
		expect(resolveFillAppearance([appearance("stroke")])).toBe(null);
		expect(resolveFillAppearance(undefined)).toBe(null);
	});
});

describe("resolveFillBaseColor", () => {
	it("should return the solid fill color", () => {
		const color = { type: "rgb", r: 0, g: 1, b: 0, a: 1 };
		const fill = {
			...appearance("fill"),
			paramData: { version: "1", params: { fill: { type: "solid", color } } },
		} as unknown as Filter;
		expect(resolveFillBaseColor([fill])).toEqual(color);
	});

	it("should return the first gradient stop color", () => {
		const color = { type: "rgb", r: 0, g: 0, b: 1, a: 1 };
		const fill = {
			...appearance("fill"),
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "linear",
						x1: 0,
						y1: 0,
						x2: 1,
						y2: 1,
						stops: [
							{ offset: 0, color },
							{ offset: 1, color: { type: "rgb", r: 1, g: 1, b: 1, a: 1 } },
						],
					},
				},
			},
		} as unknown as Filter;
		expect(resolveFillBaseColor([fill])).toEqual(color);
	});

	it("should return null without an enabled fill appearance", () => {
		expect(resolveFillBaseColor(undefined)).toBe(null);
		expect(resolveFillBaseColor([appearance("stroke")])).toBe(null);
		const disabledFill = {
			...appearance("fill"),
			enabled: false,
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		} as unknown as Filter;
		expect(resolveFillBaseColor([disabledFill])).toBe(null);
	});
});

describe("buildTextGlyphOutline", () => {
	it("should run an element geometry filter once over the whole text", () => {
		const cached = {
			paths: [
				{ id: "glyph-0", segments: squareSegments() },
				{ id: "glyph-1", segments: translateSegments(squareSegments(), 20, 0) },
			] as unknown as Path[],
		};
		const receivedSegmentCounts: number[] = [];
		const filterRenderer = {
			getHandler: (processor: string) =>
				processor === "path-union"
					? {
							preProcess: (segments: CubicBezierSegment[]) => {
								receivedSegmentCounts.push(segments.length);
								return segments;
							},
						}
					: undefined,
		} as unknown as Solid3DFilterLookup;

		const outline = buildTextGlyphOutline(
			cached,
			{ x: 0, y: 0, filters: [appearance("path-union")] },
			filterRenderer,
		);

		// Both glyphs arrive in a single call. A per-glyph unit would instead show
		// two calls of four segments each, which is what lets path-union merge a
		// glyph's own counters while leaving overlapping neighbours separate.
		expect(receivedSegmentCounts).toEqual([8]);
		expect(splitByIsMoved(outline.flatSegments)).toHaveLength(2);
	});

	it("should run the geometry filter before the stroke sweep, as the path branch does", () => {
		const cached = {
			paths: [
				{ id: "glyph-0", segments: squareSegments() },
			] as unknown as Path[],
		};
		const receivedSegmentCounts: number[] = [];
		const filterRenderer = {
			getHandler: (processor: string) =>
				processor === "path-union"
					? {
							preProcess: (segments: CubicBezierSegment[]) => {
								receivedSegmentCounts.push(segments.length);
								return segments;
							},
						}
					: undefined,
		} as unknown as Solid3DFilterLookup;

		const outline = buildTextGlyphOutline(
			cached,
			{
				x: 0,
				y: 0,
				filters: [appearance("path-union"), strokeAppearance(4)],
			},
			filterRenderer,
		);

		// The filter sees the raw four-segment fill outline, not the swept
		// polygon — the sweep normalizes winding, so a boolean filter running
		// after it would hand buildExtrudeMesh unnormalized contours.
		expect(receivedSegmentCounts).toEqual([4]);
		expect(outline.segments.length).toBeGreaterThan(
			outline.flatSegments.length,
		);
	});

	it("should keep glyph counters as holes when path-union runs over the whole text", () => {
		const handler = createFilterHandler(pathUnionFilter);
		const filterRenderer = {
			getHandler: (processor: string) =>
				processor === "path-union" ? handler : undefined,
		} as unknown as Solid3DFilterLookup;
		const counter = (dx: number) =>
			reverseSubPath(translateSegments(squareSegments(20), dx + 10, 10));
		const cached = {
			paths: [
				{
					id: "glyph-0",
					segments: [...squareSegments(), ...counter(0)],
				},
				{
					id: "glyph-1",
					segments: [
						...translateSegments(squareSegments(), 60, 0),
						...counter(60),
					],
				},
			] as unknown as Path[],
		};

		const outline = buildTextGlyphOutline(
			cached,
			{ x: 0, y: 0, filters: [appearance("path-union")] },
			filterRenderer,
		);

		const areas = splitByIsMoved(outline.flatSegments).map(
			computeSubPathSignedArea,
		);
		// Two outers and two counters survive, and the counters are wound against
		// the outers so buildExtrudeMesh's dominant-winding rule cuts them out.
		expect(areas).toHaveLength(4);
		expect(areas.filter((a) => a > 0)).toHaveLength(2);
		expect(areas.filter((a) => a < 0)).toHaveLength(2);

		// The mesh silhouette is what actually gets triangulated, so the counters
		// have to survive the stroke sweep too, not just the boolean.
		const meshAreas = splitByIsMoved(outline.segments).map(
			computeSubPathSignedArea,
		);
		expect(meshAreas.filter((a) => a > 0)).toHaveLength(2);
		expect(meshAreas.filter((a) => a < 0)).toHaveLength(2);
	});

	it("should keep glyph counters as holes through the stroke sweep", () => {
		const handler = createFilterHandler(pathUnionFilter);
		const filterRenderer = {
			getHandler: (processor: string) =>
				processor === "path-union" ? handler : undefined,
		} as unknown as Solid3DFilterLookup;
		const counter = (dx: number) =>
			reverseSubPath(translateSegments(squareSegments(20), dx + 10, 10));
		const cached = {
			paths: [
				{ id: "glyph-0", segments: [...squareSegments(), ...counter(0)] },
				{
					id: "glyph-1",
					segments: [
						...translateSegments(squareSegments(), 60, 0),
						...counter(60),
					],
				},
			] as unknown as Path[],
		};

		const outline = buildTextGlyphOutline(
			cached,
			{
				x: 0,
				y: 0,
				filters: [
					appearance("path-union"),
					solidFillAppearance(),
					strokeAppearance(4),
				],
			},
			filterRenderer,
		);

		const meshAreas = splitByIsMoved(outline.segments).map(
			computeSubPathSignedArea,
		);
		// The sweep widens the outers and narrows the counters, but a counter that
		// the stroke does not close over stays a hole.
		expect(meshAreas.filter((a) => a > 0)).toHaveLength(2);
		expect(meshAreas.filter((a) => a < 0)).toHaveLength(2);
	});

	it("should leave the glyph outlines untouched when no geometry filter is enabled", () => {
		const cached = {
			paths: [
				{ id: "glyph-0", segments: squareSegments() },
			] as unknown as Path[],
		};
		const filterRenderer = {
			getHandler: () => undefined,
		} as unknown as Solid3DFilterLookup;

		const outline = buildTextGlyphOutline(
			cached,
			{ x: 5, y: 7, filters: [appearance("path-union")] },
			filterRenderer,
		);

		expect(outline.flatSegments).toHaveLength(4);
		expect(outline.flatSegments[0].start).toEqual({ x: 5, y: 7 });
	});
});

// Helpers

function toMap(...elements: AnyArtObject[]): Map<string, AnyArtObject> {
	return new Map(elements.map((el) => [el.id, el]));
}

/** A group carrying an enabled extrude3d appearance (identity transform). */
function groupWithExtrude(childIds: string[]): AnyArtObject {
	return {
		id: "group-1",
		type: "group",
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		childIds,
		opacity: 1,
		blendMode: "normal",
		filters: [
			{
				uid: "app-1",
				processor: "extrude3d",
				enabled: true,
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						depth: 20,
						rotationDeg: [0, 0, 0],
						perspective: 0,
						material: { shading: "lambert", lightDir: [0, 0, 1] },
					},
				},
			},
		],
	} as unknown as AnyArtObject;
}

/** A filled square path (has an outline area) usable as a group child. */
function childFillPath(id: string): AnyArtObject {
	return {
		id,
		type: "path",
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		segments: squareSegments(),
		filters: [solidFillAppearance()],
	} as unknown as AnyArtObject;
}

function appearance(processor: string): Filter {
	return {
		uid: `app-${processor}`,
		processor,
		enabled: true,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	} as unknown as Filter;
}

function gradientFillAppearance(): Filter {
	return {
		...appearance("fill"),
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "linear",
					x1: 0,
					y1: 0,
					x2: 1,
					y2: 1,
					stops: [
						{ offset: 0, color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
						{ offset: 1, color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 } },
					],
				},
			},
		},
	} as unknown as Filter;
}

function solidFillAppearance(): Filter {
	return {
		...appearance("fill"),
		paramData: {
			version: "1",
			params: {
				fill: { type: "solid", color: { type: "rgb", r: 0, g: 1, b: 0, a: 1 } },
			},
		},
	} as unknown as Filter;
}

function strokeAppearance(size: number): Filter {
	return {
		...appearance("stroke"),
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
				},
				brushSettings: {
					version: 2,
					engine: "geometric",
					strokeOpacity: 1,
					paintMode: "buildup",
					properties: { size: { base: size } },
					randomSeed: 0,
				},
			},
		},
	} as unknown as Filter;
}

function lineSeg(
	start: BezierPoint,
	end: BezierPoint,
	isMoved = false,
): CubicBezierSegment {
	return {
		start,
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved,
	};
}

/** A closed square outline, 40×40 by default (isClosed set on the last segment). */
function squareSegments(size = 40): CubicBezierSegment[] {
	const points: BezierPoint[] = [
		{ x: 0, y: 0 },
		{ x: size, y: 0 },
		{ x: size, y: size },
		{ x: 0, y: size },
	];
	return points.map((p, i) => ({
		...lineSeg(p, points[(i + 1) % points.length], i === 0),
		isClosed: i === points.length - 1,
	}));
}

/** Reverse a closed sub-path's direction so it winds against its container. */
function reverseSubPath(segments: CubicBezierSegment[]): CubicBezierSegment[] {
	const points: BezierPoint[] = [];
	let cursor = segments[0].start ?? { x: 0, y: 0 };
	for (const seg of segments) {
		points.push({ x: cursor.x, y: cursor.y });
		cursor = seg.end;
	}
	points.reverse();
	return points.map((p, i) => ({
		...lineSeg(p, points[(i + 1) % points.length], i === 0),
		isClosed: i === points.length - 1,
	}));
}

function translateSegments(
	segments: CubicBezierSegment[],
	x: number,
	y: number,
): CubicBezierSegment[] {
	return segments.map((seg) => ({
		...seg,
		...(seg.start && { start: { x: seg.start.x + x, y: seg.start.y + y } }),
		end: { x: seg.end.x + x, y: seg.end.y + y },
	}));
}

function splitByIsMoved(
	segments: CubicBezierSegment[],
): CubicBezierSegment[][] {
	const subs: CubicBezierSegment[][] = [];
	let current: CubicBezierSegment[] = [];
	for (const seg of segments) {
		if (seg.isMoved && current.length > 0) {
			subs.push(current);
			current = [];
		}
		current.push(seg);
	}
	if (current.length > 0) subs.push(current);
	return subs;
}

import { describe, expect, it } from "vitest";
import type {
	CompoundPath,
	CubicBezierSegment,
	FillAppearance,
	Filter,
	StrokeAppearance,
} from "../../schema";
import { localAppearances } from "../appearancePresets";
import { createIdentityTransform } from "../factory";
import { createCompoundPathRenderPath } from "./compoundPath";

describe("createCompoundPathRenderPath", () => {
	it("disables stroke and injects white fill for mask rendering", () => {
		const segments = createSimpleSegments();
		const compoundPath = createCompoundPath();
		compoundPath.filters = [];

		const renderPath = createCompoundPathRenderPath(
			compoundPath,
			segments,
			[],
			true,
		);

		const renderStroke = localAppearances(renderPath.filters).find(
			(f) => f.processor === "stroke",
		) as StrokeAppearance | undefined;
		const renderFill = (
			localAppearances(renderPath.filters).find(
				(f) => f.processor === "fill",
			) as FillAppearance | undefined
		)?.paramData.params.fill;
		expect(renderStroke).toBeUndefined();
		expect(renderFill).toEqual({
			type: "solid",
			color: { type: "rgb", r: 1, g: 1, b: 1, a: 1 },
		});
	});

	it("keeps original stroke/fill styles in main pipeline", () => {
		const segments = createSimpleSegments();
		const compoundPath = createCompoundPath();

		const renderPath = createCompoundPathRenderPath(compoundPath, segments, []);

		const renderStroke = localAppearances(renderPath.filters).find(
			(f) => f.processor === "stroke",
		) as StrokeAppearance | undefined;
		const renderFill = (
			localAppearances(renderPath.filters).find(
				(f) => f.processor === "fill",
			) as FillAppearance | undefined
		)?.paramData.params.fill;
		const cpStroke = localAppearances(compoundPath.filters).find(
			(f) => f.processor === "stroke",
		) as StrokeAppearance | undefined;
		const cpFill = (
			localAppearances(compoundPath.filters).find(
				(f) => f.processor === "fill",
			) as FillAppearance | undefined
		)?.paramData.params.fill;
		expect(renderStroke?.paramData.params.strokeColor).toEqual(
			cpStroke?.paramData.params.strokeColor,
		);
		expect(renderFill).toEqual(cpFill);
	});

	it("renders no stroke when the compound path has no stroke appearance", () => {
		const compoundPath = createCompoundPath();
		compoundPath.filters = localAppearances(compoundPath.filters).filter(
			(f) => f.processor !== "stroke",
		);

		const renderPath = createCompoundPathRenderPath(
			compoundPath,
			createSimpleSegments(),
			[],
		);

		expect(
			localAppearances(renderPath.filters).some(
				(f) => f.processor === "stroke",
			),
		).toBe(false);
	});

	it("carries the given geometry filters so the result is drawn deformed", () => {
		const zigzag = {
			uid: "zigzag-1",
			processor: "zigzag",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: {} },
		} as Filter;

		const renderPath = createCompoundPathRenderPath(
			createCompoundPath(),
			createSimpleSegments(),
			[zigzag],
		);

		expect(localAppearances(renderPath.filters)).toContain(zigzag);
	});

	it("preserves multiple fills and strokes in stack order with opacity, blendMode, and subFilters", () => {
		const compoundPath = createCompoundPath();
		const subOffset = {
			uid: "offset-1",
			processor: "path-offset",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: { offset: 4, joinType: "round", miterLimit: 4 },
			},
		} as Filter;
		const backFill: FillAppearance = {
			uid: "fill-back",
			processor: "fill",
			opacity: 0.4,
			blendMode: "multiply",
			subFilters: [subOffset],
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		};
		const frontFill: FillAppearance = {
			uid: "fill-front",
			processor: "fill",
			opacity: 0.8,
			blendMode: "screen",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
					},
				},
			},
		};
		const existingStroke = localAppearances(compoundPath.filters).find(
			(f): f is StrokeAppearance => f.processor === "stroke",
		)!;
		compoundPath.filters = [backFill, existingStroke, frontFill];

		const renderPath = createCompoundPathRenderPath(
			compoundPath,
			createSimpleSegments(),
			[],
		);

		expect(localAppearances(renderPath.filters)).toEqual([
			backFill,
			existingStroke,
			frontFill,
		]);
	});
});

function createSimpleSegments(): CubicBezierSegment[] {
	return [
		{
			start: { x: 0, y: 0 },
			cp1: { x: 10, y: 0 },
			cp2: { x: -10, y: 0 },
			end: { x: 100, y: 0 },
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: true,
			isClosed: true,
		},
	];
}

function createCompoundPath(
	overrides: Partial<CompoundPath> = {},
): CompoundPath {
	return {
		type: "compound-path",
		id: "compound-1",
		sources: [{ id: "source-1", op: "union" }],
		filters: [
			{
				processor: "stroke",
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						},
						brushSettings: { type: "line", size: 6, opacity: 1 },
					},
				},
			} as unknown as StrokeAppearance,
			{
				processor: "fill",
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 0.8, g: 0.2, b: 0.2, a: 1 },
						},
					},
				},
			} as FillAppearance,
		],
		opacity: 0.7,
		blendMode: "normal",
		transform: createIdentityTransform(),
		...overrides,
	};
}

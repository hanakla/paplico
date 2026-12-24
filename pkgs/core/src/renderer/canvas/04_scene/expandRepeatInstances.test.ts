import { describe, expect, it } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type { AnyArtObject, BoundingBox, RepeatObject } from "../../../schema";
import { createFilledRect } from "../../../testUtils/segmentFactory";
import {
	expandRepeatInstances,
	planRepeatSourceBake,
} from "./expandRepeatInstances";

const FULL_UV = { minU: 0, minV: 0, maxU: 1, maxV: 1 };

describe("planRepeatSourceBake", () => {
	it("should describe a group of the sources over their union", () => {
		const source = createFilledRect(0, 0, 10, 20);
		const repeat = createRepeat({ sourceIds: [source.id] });
		const plan = planRepeatSourceBake(
			repeat,
			new Map<string, AnyArtObject>([[source.id, source]]),
		);
		expect(plan?.sourceGroup.childIds).toEqual([source.id]);
		expect(plan?.sourceBounds).toMatchObject({ width: 10, height: 20 });
	});

	it("should return null when the sources are gone", () => {
		expect(planRepeatSourceBake(createRepeat({}), new Map())).toBeNull();
	});
});

describe("expandRepeatInstances", () => {
	it("should cut the last grid column at the edge of the region", () => {
		const blits = expandRepeatInstances(
			createRepeat({
				grid: { width: 15, height: 0, spacingX: 10, spacingY: 10 },
			}),
			rect(0, 0, 10, 10),
			null,
			rect(0, 0, 10, 10),
			FULL_UV,
		);
		expect(blits).toHaveLength(2);
		expect(blits[0].uvRect).toEqual(FULL_UV);
		expect(blits[1].quad).toEqual([
			{ x: 10, y: 10 },
			{ x: 15, y: 10 },
			{ x: 15, y: 0 },
			{ x: 10, y: 0 },
		]);
		expect(blits[1].uvRect).toEqual({ minU: 0, minV: 0, maxU: 0.5, maxV: 1 });
	});

	it("should sample a mirrored grid tile from the far edge", () => {
		const blits = expandRepeatInstances(
			createRepeat({
				grid: {
					width: 15,
					height: 0,
					spacingX: 10,
					spacingY: 10,
					columnFlip: "horizontal",
				},
			}),
			rect(0, 0, 10, 10),
			null,
			rect(0, 0, 10, 10),
			FULL_UV,
		);
		expect(blits[1].uvRect).toEqual({ minU: 1, minV: 0, maxU: 0.5, maxV: 1 });
	});

	it("should place every copy with the transforms of the repeat and its ancestors", () => {
		const repeat = createRepeat({
			mode: "mirror",
			transform: { ...createIdentityTransform(), x: 5 },
		});
		const [original, reflected] = expandRepeatInstances(
			repeat,
			rect(0, 0, 10, 10),
			{ ...createIdentityTransform(), y: 7 },
			rect(0, 0, 10, 10),
			FULL_UV,
		);
		expect(original.quad[0].x).toBeCloseTo(5);
		expect(original.quad[0].y).toBeCloseTo(17);
		// The axis is vertical and lies 20 to the right of the source center.
		expect(reflected.quad[0].x).toBeCloseTo(55);
		expect(reflected.quad[0].y).toBeCloseTo(17);
		expect(reflected.quad[1].x).toBeCloseTo(45);
	});
});

function rect(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function createRepeat(overrides: Partial<RepeatObject>): RepeatObject {
	return {
		type: "repeat",
		id: "repeat",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		sourceIds: ["source"],
		mode: "grid",
		grid: { width: 0, height: 0, spacingX: 10, spacingY: 10 },
		radial: {
			count: 1,
			radius: 0,
			startAngle: 0,
			sweep: Math.PI * 2,
			rotateInstances: true,
		},
		mirror: { axisAngle: Math.PI / 2, offset: 20 },
		...overrides,
	};
}

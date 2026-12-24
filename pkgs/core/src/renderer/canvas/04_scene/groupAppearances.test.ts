import { describe, expect, it } from "vitest";
import {
	type AnyArtObject,
	createDefaultContentAppearance,
	type FillAppearance,
	type Group,
	type Path,
} from "../../../schema";
import { mockGroup, mockPath } from "../../../testUtils/mockElements";
import { closedRectSegments } from "../../../testUtils/segmentFactory";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import { resolveGroupAppearancePaths } from "./groupAppearances";

const FILTER_CAPABILITIES = { getHandler: () => undefined };

describe("resolveGroupAppearancePaths", () => {
	it("should put paint before the content entry beneath the children and the rest over them", () => {
		const { before, after } = resolve({
			...mockGroup("g", ["a"]),
			filters: [fill("under"), createDefaultContentAppearance(), fill("over")],
		});

		expect(before.map(({ appearance }) => appearance.uid)).toEqual(["under"]);
		expect(after.map(({ appearance }) => appearance.uid)).toEqual(["over"]);
	});

	it("should paint over the children when the group has no content entry", () => {
		const { before, after } = resolve({
			...mockGroup("g", ["a"]),
			filters: [fill("paint")],
		});

		expect(before).toEqual([]);
		expect(after).toHaveLength(1);
		expect(after[0].path.segments.length).toBeGreaterThan(0);
	});

	it("should paint nothing for a group without paint of its own", () => {
		const { before, after } = resolve({
			...mockGroup("g", ["a"]),
			filters: [createDefaultContentAppearance()],
		});

		expect(before).toEqual([]);
		expect(after).toEqual([]);
	});
});

function resolve(group: Group) {
	const child: Path = {
		...mockPath("a"),
		segments: closedRectSegments(0, 0, 10, 10),
	};
	const device = {
		limits: { maxStorageBufferBindingSize: 134_217_728 },
	} as unknown as GPUDevice;
	return resolveGroupAppearancePaths(
		group,
		new Map<string, AnyArtObject>([
			[group.id, group],
			[child.id, child],
		]),
		new DocumentCaches(device, "doc"),
		FILTER_CAPABILITIES,
		undefined,
	);
}

function fill(uid: string): FillAppearance {
	return {
		uid,
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: { type: "solid", color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
			},
		},
	};
}

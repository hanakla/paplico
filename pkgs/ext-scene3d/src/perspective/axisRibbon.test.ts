import type { Vec3 } from "@paplico/core/schema";
import { describe, expect, it } from "vitest";
import type { Scene3DCamera } from "../schema";
import { computeAxisRibbon } from "./axisRibbon";
import { length3, projectToNdc, sub3 } from "./projection";

const VIEW_HEIGHT_PX = 600;

describe("computeAxisRibbon", () => {
	it.each([
		["perspective", [4, 3, 6]],
		["orthographic", [4, 3, 6]],
	] as const)("should be equally wide on screen at both ends for a %s camera", (projection, position) => {
		const camera = createCamera({ projection, position: [...position] });

		const corners = computeRibbon(camera, [1, 0, 0])!;

		expect(measureWidthPx(camera, corners[0], corners[1])).toBeCloseTo(3);
		expect(measureWidthPx(camera, corners[2], corners[3])).toBeCloseTo(3);
	});

	it("should end in front of the camera when the axis runs past it", () => {
		const camera = createCamera({ position: [0.5, 1, 6], target: [0, 1, 0] });

		const corners = computeRibbon(camera, [0, 0, 1])!;

		for (const corner of corners) expect(corner[2]).toBeLessThan(6);
	});

	it("should end where it leaves the reach", () => {
		const camera = createCamera({ position: [0, 3, 4] });

		const corners = computeRibbon(camera, [1, 0, 0], 13)!;

		// 5 away from the axis, so that 12 remain along it.
		expect(corners[0][0]).toBeCloseTo(-12);
		expect(corners[2][0]).toBeCloseTo(12);
	});

	it("should be null for an axis out of reach or one seen end on", () => {
		const camera = createCamera({ position: [0, 0, 10] });

		expect(computeRibbon(camera, [1, 0, 0], 5)).toBeNull();
		expect(computeRibbon(camera, [0, 0, 1])).toBeNull();
	});
});

function createCamera(camera: Partial<Scene3DCamera>): Scene3DCamera {
	return {
		projection: "perspective",
		position: [4, 3, 6],
		target: [0, 0, 0],
		fovDeg: 50,
		orthoHeight: 4,
		...camera,
	};
}

function computeRibbon(camera: Scene3DCamera, direction: Vec3, reach = 30) {
	return computeAxisRibbon(camera, direction, {
		center: camera.position,
		reach,
		widthPx: 3,
		viewHeightPx: VIEW_HEIGHT_PX,
	});
}

function measureWidthPx(camera: Scene3DCamera, a: Vec3, b: Vec3): number {
	expect(length3(sub3(a, b))).toBeGreaterThan(0);
	const [from, to] = [a, b].map((point) => projectToNdc(point, camera, 1)!);
	return (Math.hypot(to.x - from.x, to.y - from.y) * VIEW_HEIGHT_PX) / 2;
}

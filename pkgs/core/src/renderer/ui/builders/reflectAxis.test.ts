import { describe, expect, it } from "vitest";
import type { PolylinePrimitive } from "../primitives";
import { UI_THEME } from "../theme";
import { buildReflectAxisOverlay } from "./reflectAxis";

const ORIGIN = { x: 20, y: -10 };

describe("buildReflectAxisOverlay", () => {
	it("should draw only the reference point while no axis is aimed", () => {
		const primitives = buildReflectAxisOverlay(ORIGIN, null, 1, UI_THEME);

		expect(primitives.map((p) => p.kind)).toEqual(["circle", "circle"]);
		expect(primitives[0]).toMatchObject({ cx: ORIGIN.x, cy: ORIGIN.y });
	});

	it("should run the axis through the reference point at the aimed angle", () => {
		const angle = Math.PI / 3;
		const [, axis] = axes(angle, 1);
		const [from, to] = axis.points;

		expect((from.x + to.x) / 2).toBeCloseTo(ORIGIN.x, 6);
		expect((from.y + to.y) / 2).toBeCloseTo(ORIGIN.y, 6);
		expect(Math.atan2(to.y - from.y, to.x - from.x)).toBeCloseTo(angle, 6);
	});

	it("should keep the axis the same length on screen at any zoom", () => {
		const reach = (zoom: number) => {
			const [from, to] = axes(0, zoom)[1].points;
			return Math.hypot(to.x - from.x, to.y - from.y) * zoom;
		};

		expect(reach(4)).toBeCloseTo(reach(1), 6);
	});
});

function axes(angle: number, zoom: number): PolylinePrimitive[] {
	return buildReflectAxisOverlay(ORIGIN, angle, zoom, UI_THEME).filter(
		(p): p is PolylinePrimitive => p.kind === "polyline",
	);
}

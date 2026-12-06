import {
	describe,
	expect,
	it,
} from "../../../../../../node_modules/vitest/dist/index";
import {
	applyAffineToPoint,
	composeAffine,
	elementTransformToAffine,
	transformBetween,
} from "./affine";
import { applyTransformToPoint } from "./coordinates";

describe("affine helpers", () => {
	it("composeAffine should apply the inner transform first", () => {
		const inner = elementTransformToAffine({
			x: 5,
			y: 0,
			rotation: 0,
			scaleX: 1,
			scaleY: 1,
		});
		const outer = elementTransformToAffine({
			x: 0,
			y: 0,
			rotation: 0,
			scaleX: 2,
			scaleY: 2,
		});
		// outer(inner(p)): translate by 5 then scale by 2 -> (0+5)*2 = 10.
		const p = applyAffineToPoint(composeAffine(outer, inner), { x: 0, y: 0 });
		expect(p.x).toBeCloseTo(10);
		expect(p.y).toBeCloseTo(0);
	});

	it("elementTransformToAffine should rotate around the local origin", () => {
		const m = elementTransformToAffine({
			x: 0,
			y: 0,
			rotation: Math.PI / 2,
			scaleX: 1,
			scaleY: 1,
		});
		const p = applyAffineToPoint(m, { x: 10, y: 0 });
		expect(p.x).toBeCloseTo(0);
		expect(p.y).toBeCloseTo(10);
	});
});

describe("transformBetween", () => {
	it("should carry a point placed by `from` onto where `to` places the same local point", () => {
		const from = {
			x: 30,
			y: -10,
			rotation: Math.PI / 6,
			scaleX: 1.5,
			scaleY: 0.8,
		};
		const to = { ...from, skewX: Math.PI / 5, skewY: -Math.PI / 9 };
		const delta = transformBetween(from, to);

		for (const local of [
			{ x: 0, y: 0 },
			{ x: 40, y: -25 },
			{ x: -12, y: 60 },
		]) {
			const committed = applyTransformToPoint(local.x, local.y, from);
			const carried = applyTransformToPoint(committed.x, committed.y, delta);
			const previewed = applyTransformToPoint(local.x, local.y, to);
			expect(carried.x).toBeCloseTo(previewed.x, 9);
			expect(carried.y).toBeCloseTo(previewed.y, 9);
		}
	});
});

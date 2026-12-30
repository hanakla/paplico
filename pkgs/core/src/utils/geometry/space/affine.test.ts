import {
	describe,
	expect,
	it,
} from "../../../../../../node_modules/vitest/dist/index";
import {
	applyAffineToPoint,
	composeAffine,
	elementTransformToAffine,
	extractOrientation,
	reflectionAffine,
} from "./affine";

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

describe("reflectionAffine", () => {
	it("should mirror left and right across a vertical line", () => {
		const m = reflectionAffine({ x: 10, y: 4 }, Math.PI / 2);
		const p = applyAffineToPoint(m, { x: 15, y: 3 });
		expect(p.x).toBeCloseTo(5);
		expect(p.y).toBeCloseTo(3);
	});

	it("should swap the axes across a 45 degree line", () => {
		const m = reflectionAffine({ x: 0, y: 0 }, Math.PI / 4);
		const p = applyAffineToPoint(m, { x: 1, y: 0 });
		expect(p.x).toBeCloseTo(0);
		expect(p.y).toBeCloseTo(1);
	});

	it("should keep points on the line in place", () => {
		const origin = { x: -3, y: 7 };
		const angle = 0.4;
		const m = reflectionAffine(origin, angle);
		const onLine = {
			x: origin.x + 20 * Math.cos(angle),
			y: origin.y + 20 * Math.sin(angle),
		};
		const p = applyAffineToPoint(m, onLine);
		expect(p.x).toBeCloseTo(onLine.x);
		expect(p.y).toBeCloseTo(onLine.y);
	});
});

describe("extractOrientation", () => {
	it("should keep the rotation and drop the scale and the offset", () => {
		const m = extractOrientation(
			elementTransformToAffine({
				x: 5,
				y: 7,
				rotation: Math.PI / 2,
				scaleX: 3,
				scaleY: 3,
			}),
		);
		const p = applyAffineToPoint(m, { x: 1, y: 0 });
		expect(p.x).toBeCloseTo(0);
		expect(p.y).toBeCloseTo(1);
	});

	it("should keep a mirroring", () => {
		const m = extractOrientation(
			elementTransformToAffine({
				x: 0,
				y: 0,
				rotation: 0,
				scaleX: -2,
				scaleY: 2,
			}),
		);
		const p = applyAffineToPoint(m, { x: 1, y: 1 });
		expect(p.x).toBeCloseTo(-1);
		expect(p.y).toBeCloseTo(1);
	});
});

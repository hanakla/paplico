import { projectViaH, solveHomography } from "./homography";
import { quadOfBounds } from "./quadProjection";

const SOURCE = { minX: 0, minY: 0, maxX: 100, maxY: 100 };

describe("solveHomography", () => {
	it("should map each source corner onto its target corner", () => {
		const src = quadOfBounds(SOURCE);
		// A trapezoid: pull the top edge inward for a perspective look.
		const dst = [
			{ x: 20, y: 100 },
			{ x: 80, y: 100 },
			{ x: 100, y: 0 },
			{ x: 0, y: 0 },
		] as const;
		const H = solveHomography(src, [dst[0], dst[1], dst[2], dst[3]]);
		expect(H).not.toBeNull();
		if (!H) return;
		for (let i = 0; i < 4; i++) {
			const p = projectViaH(src[i].x, src[i].y, H);
			expect(p.x).toBeCloseTo(dst[i].x, 6);
			expect(p.y).toBeCloseTo(dst[i].y, 6);
		}
	});

	it("should reduce to the identity when corners are unchanged", () => {
		const src = quadOfBounds(SOURCE);
		const H = solveHomography(src, src);
		expect(H).not.toBeNull();
		if (!H) return;
		const probe = projectViaH(37, 62, H);
		expect(probe.x).toBeCloseTo(37, 6);
		expect(probe.y).toBeCloseTo(62, 6);
	});

	it("should return null for a degenerate (collinear) source", () => {
		const collinear = [
			{ x: 0, y: 0 },
			{ x: 1, y: 1 },
			{ x: 2, y: 2 },
			{ x: 3, y: 3 },
		] as const;
		const H = solveHomography(
			[collinear[0], collinear[1], collinear[2], collinear[3]],
			quadOfBounds(SOURCE),
		);
		expect(H).toBeNull();
	});
});

describe("projectViaH", () => {
	it("should stay finite when the projective denominator crosses zero", () => {
		// Corners forming a strong perspective so some interior points sit near
		// the horizon (w → 0).
		const src = quadOfBounds(SOURCE);
		const H = solveHomography(src, [
			{ x: 40, y: 100 },
			{ x: 60, y: 100 },
			{ x: 100, y: 0 },
			{ x: 0, y: 0 },
		]);
		expect(H).not.toBeNull();
		if (!H) return;
		for (let x = 0; x <= 100; x += 10) {
			for (let y = 0; y <= 100; y += 10) {
				const p = projectViaH(x, y, H);
				expect(Number.isFinite(p.x)).toBe(true);
				expect(Number.isFinite(p.y)).toBe(true);
			}
		}
	});
});

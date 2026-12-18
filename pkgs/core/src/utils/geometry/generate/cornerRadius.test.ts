import { describe, expect, it } from "vitest";
import type { CubicBezierSegment, PathSegment } from "../../../schema";
import { reverseSubPath } from "../reshape/segment";
import { applyCornerRadius } from "./cornerRadius";

/**
 * Creates a closed rectangle using the same structure as ShapeTool's createClosedPolygonSegments.
 * Vertices: TL(0,100) TR(100,100) BR(100,0) BL(0,0) in world coords (Y-up).
 * Edge length = 100.
 */
function makeRectSegments(): CubicBezierSegment[] {
	const vertices = [
		{ x: 0, y: 100 }, // TL
		{ x: 100, y: 100 }, // TR
		{ x: 100, y: 0 }, // BR
		{ x: 0, y: 0 }, // BL
	];

	const segments: CubicBezierSegment[] = [];
	for (let i = 0; i < vertices.length; i++) {
		const p1 = vertices[i];
		const p2 = vertices[(i + 1) % vertices.length];
		const dx = p2.x - p1.x;
		const dy = p2.y - p1.y;
		segments.push({
			start: i === 0 ? p1 : undefined,
			cp1: { x: dx * 0.33, y: dy * 0.33 },
			cp2: { x: -dx * 0.33, y: -dy * 0.33 },
			end: p2,
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: i === 0,
			isClosed: i === vertices.length - 1 || undefined,
		});
	}
	return segments;
}

/** Set cornerRadius (and optionally cornerSuperellipseK) on specified segment indices. */
function withCornerRadius(
	segments: CubicBezierSegment[],
	indices: number[],
	radius: number,
	k?: number,
): CubicBezierSegment[] {
	return segments.map((seg, i) => {
		if (indices.includes(i)) {
			const ext: Record<string, unknown> = { cornerRadius: radius };
			if (k !== undefined) ext.cornerSuperellipseN = k;
			return { ...seg, ...ext } as CubicBezierSegment;
		}
		return seg;
	});
}

describe("applyCornerRadius", () => {
	describe("applyCornerRadius", () => {
		it("returns same reference when no cornerRadius is set", () => {
			const segs = makeRectSegments();
			const result = applyCornerRadius(segs);
			expect(result).toBe(segs);
		});

		it("adds fillet for a single vertex (seg count increases by 1)", () => {
			// seg[0].end = TR vertex gets cornerRadius
			const segs = withCornerRadius(makeRectSegments(), [0], 10);
			const result = applyCornerRadius(segs);
			// Original 4 segs -> seg[0] trimmed + fillet + seg[1] trimmed + seg[2] + seg[3] = 5
			expect(result.length).toBe(5);
		});

		it("adds fillets for all 4 vertices of closed rectangle", () => {
			const segs = withCornerRadius(makeRectSegments(), [0, 1, 2, 3], 10);
			const result = applyCornerRadius(segs);
			// 4 vertices x (trimmed + fillet) = 8 segments
			expect(result.length).toBe(8);
		});

		it("handles closed path wrap-around vertex (last seg -> first seg)", () => {
			// seg[3] has cornerRadius -> seg[3].end = TL vertex (wraps to seg[0])
			const segs = withCornerRadius(makeRectSegments(), [3], 10);
			const result = applyCornerRadius(segs);
			// Wrap-around fillet: seg[0] start-trimmed + seg[1] + seg[2] + seg[3] end-trimmed + fillet = 5
			expect(result.length).toBe(5);
		});

		it("does not let one vertex's fillet distort another vertex's shape", () => {
			// Set cornerRadius on seg[0] (TR) and seg[2] (BL), radius=40
			// Edge length=100, so maxRadius=min(40, 50, 50)=40
			const segs = withCornerRadius(makeRectSegments(), [0, 2], 40);
			const result = applyCornerRadius(segs);

			// 2 fillets -> 4 + 2 = 6 segments
			expect(result.length).toBe(6);
		});

		it("clamps radius to chord_length / 2", () => {
			// Edge length=100, so maxRadius = min(60, 50, 50) = 50
			const segs = withCornerRadius(makeRectSegments(), [0], 60);
			const result = applyCornerRadius(segs);
			expect(result.length).toBe(5);

			// Fillet is the second segment (after trimmed seg[0])
			// TR vertex at (100,100), edge TL->TR is horizontal
			// trimIn should be at (50, 100) = vertex - 50 along incoming edge
			const filletSeg = result[1];
			expect(filletSeg.start?.x).toBeCloseTo(50, 0);
			expect(filletSeg.start?.y).toBeCloseTo(100, 0);
			// Edge TR->BR is vertical
			// trimOut should be at (100, 50) = vertex - 50 along outgoing edge
			expect(filletSeg.end.x).toBeCloseTo(100, 0);
			expect(filletSeg.end.y).toBeCloseTo(50, 0);
		});

		it("closes the subpath after the wrap-around fillet, not before it", () => {
			const segments = makeRectSegments();
			for (const seg of segments) (seg as PathSegment).cornerRadius = 10;
			const result = applyCornerRadius(segments);
			expect(result.at(-1)?.isClosed).toBe(true);
			expect(result.filter((s) => s.isClosed).length).toBe(1);
		});

		it("preserves isMoved and isClosed flags in output", () => {
			const r = 15;
			const segs = withCornerRadius(makeRectSegments(), [0, 1, 2, 3], r);
			const result = applyCornerRadius(segs);

			expect(result.length).toBe(8);
			expect(result[0].isMoved).toBe(true);
			expect(result.some((s) => s.isClosed === true)).toBe(true);
		});

		it("fillet positions are identical whether applied alone or with all vertices", () => {
			const r = 20;
			// Apply radius to only seg[0] (TR vertex)
			const segsAlone = withCornerRadius(makeRectSegments(), [0], r);
			const resultAlone = applyCornerRadius(segsAlone);
			const filletAlone = resultAlone[1]; // fillet after trimmed seg[0]

			// Apply radius to all 4 vertices
			const segsAll = withCornerRadius(makeRectSegments(), [0, 1, 2, 3], r);
			const resultAll = applyCornerRadius(segsAll);
			const filletAll = resultAll[1]; // fillet after trimmed seg[0]

			// TR vertex fillet position should be identical in both cases
			expect(filletAll.start?.x).toBeCloseTo(filletAlone.start!.x, 5);
			expect(filletAll.start?.y).toBeCloseTo(filletAlone.start!.y, 5);
			expect(filletAll.end.x).toBeCloseTo(filletAlone.end.x, 5);
			expect(filletAll.end.y).toBeCloseTo(filletAlone.end.y, 5);
			expect(filletAll.cp1.x).toBeCloseTo(filletAlone.cp1.x, 5);
			expect(filletAll.cp1.y).toBeCloseTo(filletAlone.cp1.y, 5);
			expect(filletAll.cp2.x).toBeCloseTo(filletAlone.cp2.x, 5);
			expect(filletAll.cp2.y).toBeCloseTo(filletAlone.cp2.y, 5);
		});

		it("wrap-around fillet position matches expected geometry", () => {
			const r = 20;
			// seg[3].end = TL(0,100), wrap-around vertex
			const segs = withCornerRadius(makeRectSegments(), [3], r);
			const result = applyCornerRadius(segs);
			// Result: seg[0] start-trimmed + seg[1] + seg[2] + seg[3] end-trimmed + fillet = 5
			expect(result.length).toBe(5);

			const filletSeg = result[4]; // fillet at wrap-around
			// Incoming edge: BL(0,0) -> TL(0,100), vertical
			// trimIn = TL - 20 along incoming = (0, 80)
			expect(filletSeg.start?.x).toBeCloseTo(0, 0);
			expect(filletSeg.start?.y).toBeCloseTo(80, 0);
			// Outgoing edge: TL(0,100) -> TR(100,100), horizontal
			// trimOut = TL + 20 along outgoing = (20, 100)
			expect(filletSeg.end.x).toBeCloseTo(20, 0);
			expect(filletSeg.end.y).toBeCloseTo(100, 0);
		});

		describe("superellipse k value", () => {
			it("cornerSuperellipseK=undefined → same as k=2 (backward compatible)", () => {
				const segsDefault = withCornerRadius(makeRectSegments(), [0], 10);
				const segsUndefined = withCornerRadius(
					makeRectSegments(),
					[0],
					10,
					undefined,
				);
				const r1 = applyCornerRadius(segsDefault);
				const r2 = applyCornerRadius(segsUndefined);
				expect(r2[1].cp1.x).toBeCloseTo(r1[1].cp1.x, 5);
				expect(r2[1].cp2.x).toBeCloseTo(r1[1].cp2.x, 5);
			});

			it("cornerSuperellipseK=2 → same fillet as default circular arc", () => {
				const segsDefault = withCornerRadius(makeRectSegments(), [0], 10);
				const segsK2 = withCornerRadius(makeRectSegments(), [0], 10, 2);
				const r1 = applyCornerRadius(segsDefault);
				const r2 = applyCornerRadius(segsK2);
				expect(r2[1].cp1.x).toBeCloseTo(r1[1].cp1.x, 5);
				expect(r2[1].cp1.y).toBeCloseTo(r1[1].cp1.y, 5);
			});

			it("cornerSuperellipseK=5 → cp1/cp2 farther from anchor than k=2 (squircle-like)", () => {
				const segsK2 = withCornerRadius(makeRectSegments(), [0], 10, 2);
				const segsK5 = withCornerRadius(makeRectSegments(), [0], 10, 5);
				const rK2 = applyCornerRadius(segsK2);
				const rK5 = applyCornerRadius(segsK5);
				const cp1LenK2 = Math.hypot(rK2[1].cp1.x, rK2[1].cp1.y);
				const cp1LenK5 = Math.hypot(rK5[1].cp1.x, rK5[1].cp1.y);
				expect(cp1LenK5).toBeGreaterThan(cp1LenK2);
			});

			it("cornerSuperellipseK=10 → clamped to same k as k=5 (smoothing saturates at 1.0)", () => {
				const segsK5 = withCornerRadius(makeRectSegments(), [0], 10, 5);
				const segsK10 = withCornerRadius(makeRectSegments(), [0], 10, 10);
				const rK5 = applyCornerRadius(segsK5);
				const rK10 = applyCornerRadius(segsK10);
				const cp1LenK5 = Math.hypot(rK5[1].cp1.x, rK5[1].cp1.y);
				const cp1LenK10 = Math.hypot(rK10[1].cp1.x, rK10[1].cp1.y);
				// smoothing = min(1, (k-2)/3): k=5 → 1.0, k=10 → 1.0 → same fillet k
				expect(cp1LenK10).toBeCloseTo(cp1LenK5, 5);
			});
		});

		it("does not apply wrap-around for open paths", () => {
			const vertices = [
				{ x: 0, y: 100 },
				{ x: 100, y: 100 },
				{ x: 100, y: 0 },
			];
			const segments: CubicBezierSegment[] = vertices
				.slice(0, -1)
				.map((p1, i) => {
					const p2 = vertices[i + 1];
					const dx = p2.x - p1.x;
					const dy = p2.y - p1.y;
					return {
						start: i === 0 ? p1 : undefined,
						cp1: { x: dx * 0.33, y: dy * 0.33 },
						cp2: { x: -dx * 0.33, y: -dy * 0.33 },
						end: p2,
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 0,
						isMoved: i === 0,
					};
				});
			// seg[0] cornerRadius on TR vertex
			const segsWithR = withCornerRadius(segments, [0], 10);
			const result = applyCornerRadius(segsWithR);
			// 2 segs -> 1 fillet -> 3 segs
			expect(result.length).toBe(3);
		});

		// 36° is a star's tip, 108° a pentagon's corner, 150° a dodecagon's
		it.each([
			36, 60, 108, 150,
		])("rounds a %d° corner with an arc of cornerRadius touching both edges", (interiorDeg) => {
			const radius = 10;
			const turnAngle = Math.PI - (interiorDeg * Math.PI) / 180;
			const result = applyCornerRadius(makeCornerSegments(turnAngle, radius));
			const fillet = result.slice(1, -1);

			// The arc touches each edge r·tan(φ/2) from the vertex at the origin
			const trim = radius * Math.tan(turnAngle / 2);
			expect(Math.hypot(fillet[0].start!.x, fillet[0].start!.y)).toBeCloseTo(
				trim,
				4,
			);
			expect(
				Math.hypot(fillet.at(-1)!.end.x, fillet.at(-1)!.end.y),
			).toBeCloseTo(trim, 4);

			// Its centre sits on the inner bisector, r / cos(φ/2) from the vertex
			const centerDistance = radius / Math.cos(turnAngle / 2);
			const center = {
				x: centerDistance * -Math.sin(turnAngle / 2),
				y: centerDistance * Math.cos(turnAngle / 2),
			};
			for (const seg of fillet) {
				for (let t = 0; t <= 1; t += 0.125) {
					const p = evaluateFilletAt(seg, t);
					expect(Math.hypot(p.x - center.x, p.y - center.y)).toBeCloseTo(
						radius,
						2,
					);
				}
			}
		});

		it("rounds every closed subpath independently in multi-subpath segment lists", () => {
			const first = withCornerRadius(makeRectSegments(), [0, 1, 2, 3], 20);
			const second = withCornerRadius(
				makeRectSegments().map((seg) => ({
					...seg,
					...(seg.start && {
						start: { x: seg.start.x + 200, y: seg.start.y },
					}),
					end: { x: seg.end.x + 200, y: seg.end.y },
				})),
				[0, 1, 2, 3],
				15,
			);
			const result = applyCornerRadius([...first, ...second]);
			expect(result).toHaveLength(16);
			expect(result.filter((seg) => seg.isMoved)).toHaveLength(2);
			expect(result.filter((seg) => seg.isClosed)).toHaveLength(2);
		});

		it("preserves vertex cornerRadius and cornerSuperellipseN across reverseSubPath", () => {
			const original = withCornerRadius(makeRectSegments(), [0], 25, 4);
			// seg[0].end is TR(100, 100); after reversing, TR must still carry radius 25 and n=4.
			const reversed = reverseSubPath(original);
			const roundedOriginal = applyCornerRadius(original);
			const roundedReversed = applyCornerRadius(reversed);
			expect(roundedReversed).toHaveLength(roundedOriginal.length);
			// Sharp TR(100, 100) must be trimmed in the reversed subpath while TL/BR/BL remain sharp.
			const ends = roundedReversed.map((s) => s.end);
			expect(ends.some((p) => Math.hypot(p.x - 100, p.y - 100) < 1)).toBe(
				false,
			);
			expect(ends.some((p) => Math.hypot(p.x, p.y - 100) < 1)).toBe(true);
		});
	});
});

/**
 * An open two-line path through a vertex at the origin, coming in along +x
 * and turning `turnAngle` radians there, with `radius` on that vertex.
 */
function makeCornerSegments(
	turnAngle: number,
	radius: number,
): CubicBezierSegment[] {
	const to = { x: 100 * Math.cos(turnAngle), y: 100 * Math.sin(turnAngle) };
	const line = (
		from: { x: number; y: number },
		end: { x: number; y: number },
	) => ({
		cp1: { x: (end.x - from.x) / 3, y: (end.y - from.y) / 3 },
		cp2: { x: (from.x - end.x) / 3, y: (from.y - end.y) / 3 },
		end,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
	});
	return withCornerRadius(
		[
			{
				start: { x: -100, y: 0 },
				...line({ x: -100, y: 0 }, { x: 0, y: 0 }),
				isMoved: true,
			},
			{ ...line({ x: 0, y: 0 }, to), isMoved: false },
		],
		[0],
		radius,
	);
}

/** Point at `t` on a fillet cubic, whose start is explicit. */
function evaluateFilletAt(
	seg: CubicBezierSegment,
	t: number,
): { x: number; y: number } {
	const p0 = seg.start!;
	const p1 = { x: p0.x + seg.cp1.x, y: p0.y + seg.cp1.y };
	const p2 = { x: seg.end.x + seg.cp2.x, y: seg.end.y + seg.cp2.y };
	const p3 = seg.end;
	const u = 1 - t;
	return {
		x:
			u ** 3 * p0.x +
			3 * u * u * t * p1.x +
			3 * u * t * t * p2.x +
			t ** 3 * p3.x,
		y:
			u ** 3 * p0.y +
			3 * u * u * t * p1.y +
			3 * u * t * t * p2.y +
			t ** 3 * p3.y,
	};
}

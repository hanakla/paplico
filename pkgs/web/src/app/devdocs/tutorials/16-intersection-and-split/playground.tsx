"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuCurve = {
	start: Vec2;
	control1: Vec2;
	control2: Vec2;
	end: Vec2;
};

type CpuTestCase = {
	curveA: CpuCurve;
	curveB: CpuCurve;
	found: Vec2[];
	expected: Vec2[];
};

type CpuResult = {
	cases: CpuTestCase[];
};

// lint-unused-ignore
export default function Playground() {
	const [brushRadius, setBrushRadius] = useState(110);
	const [pushStrength, setPushStrength] = useState(48);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）の交点探しは「箱が重ならなければスキップ、重なれば4つに枝分かれ」と場所ごとに動きが変わるので CPU が得意です。一方、ステップ2の「距離に応じた重みでたくさんの頂点をなめらかに押し出す変形」は、全部の頂点でまったく同じ計算式を使うため、GPU の @vertex シェーダーに任せると数百・数千個の頂点をいっせいに変形できます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="16-intersection-and-split-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					editorHeight={520}
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuResult | null;
						if (!data) return;

						let allPassed = true;
						for (const item of data.cases) {
							helpers.drawBezier(toCanvasBezier(item.curveA), {
								color: "#3a86ff",
								width: 2.5,
							});
							helpers.drawBezier(toCanvasBezier(item.curveB), {
								color: "#2a9d8f",
								width: 2.5,
							});

							for (const expectedPoint of item.expected) {
								helpers.drawCircle(expectedPoint, 8, {
									color: "rgb(255 255 255 / 0.35)",
									dash: [3, 3],
									width: 1.2,
								});
							}

							const matchedCount = item.expected.filter((expectedPoint) =>
								item.found.some(
									(foundPoint) =>
										Math.hypot(
											foundPoint.x - expectedPoint.x,
											foundPoint.y - expectedPoint.y,
										) < 6,
								),
							).length;

							if (
								matchedCount !== item.expected.length ||
								item.found.length !== item.expected.length
							) {
								allPassed = false;
							}

							for (const foundPoint of item.found) {
								const isAccurate = item.expected.some(
									(expectedPoint) =>
										Math.hypot(
											foundPoint.x - expectedPoint.x,
											foundPoint.y - expectedPoint.y,
										) < 6,
								);
								helpers.drawPoint(foundPoint, {
									color: isAccurate ? "#ffbe0b" : "#e0457b",
									radius: 5.5,
								});
							}
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							allPassed
								? "合格！すべての交点を箱の2分割で見つけられました！"
								: "点線の丸（正解の交点）に黄色い点が重なるように書こう",
							{
								anchor: "center",
								color: allPassed ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="16-intersection-and-split-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					editorHeight={480}
					vertices={DOT_CIRCLE_VERTICES}
					vertexFormats={["float32x2"]}
					instances={GRID_INSTANCE_CENTERS}
					instanceFormats={["float32x2"]}
					uniformParams={[brushRadius, pushStrength, 0, 0]}
					initialPointer={{ x: 0, y: 0 }}
					resultLabel="キャンバス上でマウスを動かすと、粘土の粒がぷにっと押し広がるよ！"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>ブラシ半径 (u.params.x): {brushRadius} px</span>
								<input
									type="range"
									min="50"
									max="170"
									step="5"
									value={brushRadius}
									onChange={(event) =>
										setBrushRadius(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>押し出す強さ (u.params.y): {pushStrength} px</span>
								<input
									type="range"
									min="10"
									max="90"
									step="4"
									value={pushStrength}
									onChange={(event) =>
										setPushStrength(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

function toCanvasBezier(curve: CpuCurve): CubicBezier {
	return {
		p0: curve.start,
		p1: curve.control1,
		p2: curve.control2,
		p3: curve.end,
	};
}

function buildDotCircleVertices(): Float32Array {
	const sides = 10;
	const radius = 5.5;
	const values: number[] = [];
	for (let index = 0; index < sides; index++) {
		const angleA = (Math.PI * 2 * index) / sides;
		const angleB = (Math.PI * 2 * (index + 1)) / sides;
		values.push(
			0,
			0,
			Math.cos(angleA) * radius,
			Math.sin(angleA) * radius,
			Math.cos(angleB) * radius,
			Math.sin(angleB) * radius,
		);
	}
	return new Float32Array(values);
}

function buildGridInstanceCenters(): Float32Array {
	const columns = 15;
	const rows = 11;
	const spacing = 28;
	const values: number[] = [];
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			const centerX = (column - (columns - 1) / 2) * spacing;
			const centerY = (row - (rows - 1) / 2) * spacing;
			values.push(centerX, centerY);
		}
	}
	return new Float32Array(values);
}

const DOT_CIRCLE_VERTICES = buildDotCircleVertices();
const GRID_INSTANCE_CENTERS = buildGridInstanceCenters();

const CPU_STARTER = `// ステップ1 (CPU): 箱の重なりチェックと2分割で、2本のベジェ曲線の交点を探そう

type Point2D = { x: number; y: number };
type CubicCurve = {
	start: Point2D;
	control1: Point2D;
	control2: Point2D;
	end: Point2D;
};
type BoundingBox = {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
};

function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	// TODO 1: 横方向と縦方向の両方で、boxA と boxB の範囲が重なっているか調べよう
	const overlapX = false;
	const overlapY = false;
	return overlapX && overlapY;
}

export function intersectBeziers(
	curveA: CubicCurve,
	curveB: CubicCurve,
): Point2D[] {
	const maxDepth = 8;
	const rawPoints: Point2D[] = [];

	function search(
		pieceA: CubicCurve,
		pieceB: CubicCurve,
		depth: number,
	): void {
		const boxA = getCurveBox(pieceA);
		const boxB = getCurveBox(pieceB);

		// TODO 2: 2つの箱が重なっていなければ、交点はないので return で終了しよう

		// TODO 3: depth が maxDepth 以上になったら、boxA のまん中の点を作って
		//         rawPoints.push(...) に追加し、return で終了しよう

		// TODO 4: pieceA と pieceB をそれぞれ splitCurveInHalf で半分に切り、
		//         2×2＝4通りのペアで search(..., depth + 1) を呼び出そう
	}

	search(curveA, curveB, 0);
	return mergeNearbyPoints(rawPoints, 5);
}

// --- ここから下は準備ずみの部品です ---

function lerpPoint(pointA: Point2D, pointB: Point2D, ratio: number): Point2D {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

function splitCurveInHalf(curve: CubicCurve): [CubicCurve, CubicCurve] {
	const mid01 = lerpPoint(curve.start, curve.control1, 0.5);
	const mid12 = lerpPoint(curve.control1, curve.control2, 0.5);
	const mid23 = lerpPoint(curve.control2, curve.end, 0.5);
	const mid012 = lerpPoint(mid01, mid12, 0.5);
	const mid123 = lerpPoint(mid12, mid23, 0.5);
	const middle = lerpPoint(mid012, mid123, 0.5);
	return [
		{ start: curve.start, control1: mid01, control2: mid012, end: middle },
		{ start: middle, control1: mid123, control2: mid23, end: curve.end },
	];
}

function getCurveBox(curve: CubicCurve): BoundingBox {
	const xList = [
		curve.start.x,
		curve.control1.x,
		curve.control2.x,
		curve.end.x,
	];
	const yList = [
		curve.start.y,
		curve.control1.y,
		curve.control2.y,
		curve.end.y,
	];
	return {
		minX: Math.min(...xList),
		minY: Math.min(...yList),
		maxX: Math.max(...xList),
		maxY: Math.max(...yList),
	};
}

function mergeNearbyPoints(points: Point2D[], minDistance: number): Point2D[] {
	const merged: Point2D[] = [];
	for (const candidate of points) {
		const exists = merged.some(
			(saved) =>
				Math.hypot(saved.x - candidate.x, saved.y - candidate.y) < minDistance,
		);
		if (!exists) {
			merged.push(candidate);
		}
	}
	return merged;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point2D = { x: number; y: number };
type CubicCurve = {
	start: Point2D;
	control1: Point2D;
	control2: Point2D;
	end: Point2D;
};
type BoundingBox = {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
};

function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	// TODO 1: 横方向と縦方向の両方で、boxA と boxB の範囲が重なっているか調べよう
	const overlapX = boxA.maxX >= boxB.minX && boxA.minX <= boxB.maxX;
	const overlapY = boxA.maxY >= boxB.minY && boxA.minY <= boxB.maxY;
	return overlapX && overlapY;
}

export function intersectBeziers(
	curveA: CubicCurve,
	curveB: CubicCurve,
): Point2D[] {
	const maxDepth = 8;
	const rawPoints: Point2D[] = [];

	function search(
		pieceA: CubicCurve,
		pieceB: CubicCurve,
		depth: number,
	): void {
		const boxA = getCurveBox(pieceA);
		const boxB = getCurveBox(pieceB);

		// TODO 2: 2つの箱が重なっていなければ、交点はないので return で終了しよう
		if (!boxesOverlap(boxA, boxB)) {
			return;
		}

		// TODO 3: depth が maxDepth 以上になったら、boxA のまん中の点を作って
		//         rawPoints.push(...) に追加し、return で終了しよう
		if (depth >= maxDepth) {
			const centerX = (boxA.minX + boxA.maxX) * 0.5;
			const centerY = (boxA.minY + boxA.maxY) * 0.5;
			rawPoints.push({ x: centerX, y: centerY });
			return;
		}

		// TODO 4: pieceA と pieceB をそれぞれ splitCurveInHalf で半分に切り、
		//         2×2＝4通りのペアで search(..., depth + 1) を呼び出そう
		const [leftA, rightA] = splitCurveInHalf(pieceA);
		const [leftB, rightB] = splitCurveInHalf(pieceB);
		search(leftA, leftB, depth + 1);
		search(leftA, rightB, depth + 1);
		search(rightA, leftB, depth + 1);
		search(rightA, rightB, depth + 1);
	}

	search(curveA, curveB, 0);
	return mergeNearbyPoints(rawPoints, 5);
}

// --- ここから下は準備ずみの部品です ---

function lerpPoint(pointA: Point2D, pointB: Point2D, ratio: number): Point2D {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

function splitCurveInHalf(curve: CubicCurve): [CubicCurve, CubicCurve] {
	const mid01 = lerpPoint(curve.start, curve.control1, 0.5);
	const mid12 = lerpPoint(curve.control1, curve.control2, 0.5);
	const mid23 = lerpPoint(curve.control2, curve.end, 0.5);
	const mid012 = lerpPoint(mid01, mid12, 0.5);
	const mid123 = lerpPoint(mid12, mid23, 0.5);
	const middle = lerpPoint(mid012, mid123, 0.5);
	return [
		{ start: curve.start, control1: mid01, control2: mid012, end: middle },
		{ start: middle, control1: mid123, control2: mid23, end: curve.end },
	];
}

function getCurveBox(curve: CubicCurve): BoundingBox {
	const xList = [
		curve.start.x,
		curve.control1.x,
		curve.control2.x,
		curve.end.x,
	];
	const yList = [
		curve.start.y,
		curve.control1.y,
		curve.control2.y,
		curve.end.y,
	];
	return {
		minX: Math.min(...xList),
		minY: Math.min(...yList),
		maxX: Math.max(...xList),
		maxY: Math.max(...yList),
	};
}

function mergeNearbyPoints(points: Point2D[], minDistance: number): Point2D[] {
	const merged: Point2D[] = [];
	for (const candidate of points) {
		const exists = merged.some(
			(saved) =>
				Math.hypot(saved.x - candidate.x, saved.y - candidate.y) < minDistance,
		);
		if (!exists) {
			merged.push(candidate);
		}
	}
	return merged;
}
`;

const CPU_HARNESS = `
function referenceIntersect(curveA, curveB) {
	const hits = [];
	function lerpP(pointA, pointB, ratio) {
		return {
			x: pointA.x + (pointB.x - pointA.x) * ratio,
			y: pointA.y + (pointB.y - pointA.y) * ratio,
		};
	}
	function splitHalf(curve) {
		const m01 = lerpP(curve.start, curve.control1, 0.5);
		const m12 = lerpP(curve.control1, curve.control2, 0.5);
		const m23 = lerpP(curve.control2, curve.end, 0.5);
		const m012 = lerpP(m01, m12, 0.5);
		const m123 = lerpP(m12, m23, 0.5);
		const mid = lerpP(m012, m123, 0.5);
		return [
			{ start: curve.start, control1: m01, control2: m012, end: mid },
			{ start: mid, control1: m123, control2: m23, end: curve.end },
		];
	}
	function boxOf(curve) {
		const xs = [curve.start.x, curve.control1.x, curve.control2.x, curve.end.x];
		const ys = [curve.start.y, curve.control1.y, curve.control2.y, curve.end.y];
		return {
			minX: Math.min(...xs),
			minY: Math.min(...ys),
			maxX: Math.max(...xs),
			maxY: Math.max(...ys),
		};
	}
	function visit(pieceA, pieceB, depth) {
		const bA = boxOf(pieceA);
		const bB = boxOf(pieceB);
		if (bA.maxX < bB.minX || bA.minX > bB.maxX || bA.maxY < bB.minY || bA.minY > bB.maxY) {
			return;
		}
		if (depth >= 9) {
			hits.push({ x: (bA.minX + bA.maxX) * 0.5, y: (bA.minY + bA.maxY) * 0.5 });
			return;
		}
		const [lA, rA] = splitHalf(pieceA);
		const [lB, rB] = splitHalf(pieceB);
		visit(lA, lB, depth + 1);
		visit(lA, rB, depth + 1);
		visit(rA, lB, depth + 1);
		visit(rA, rB, depth + 1);
	}
	visit(curveA, curveB, 0);
	const merged = [];
	for (const candidate of hits) {
		if (!merged.some((saved) => Math.hypot(saved.x - candidate.x, saved.y - candidate.y) < 5)) {
			merged.push(candidate);
		}
	}
	return merged;
}

self.onmessage = () => {
	try {
		if (typeof intersectBeziers !== "function") {
			self.postMessage({ ok: false, error: "intersectBeziers 関数を export してね" });
			return;
		}
		const pairs = [
			{
				curveA: {
					start: { x: -200, y: -95 },
					control1: { x: -60, y: 150 },
					control2: { x: 80, y: 140 },
					end: { x: 200, y: -85 },
				},
				curveB: {
					start: { x: -195, y: 90 },
					control1: { x: -55, y: -145 },
					control2: { x: 95, y: 145 },
					end: { x: 200, y: -25 },
				},
			},
		];
		const cases = pairs.map((pair) => ({
			curveA: pair.curveA,
			curveB: pair.curveB,
			found: intersectBeziers(pair.curveA, pair.curveB) || [],
			expected: referenceIntersect(pair.curveA, pair.curveB),
		}));
		self.postMessage({ ok: true, result: { cases } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): マウス位置 u.pointer のまわりの頂点を、ドーム型の重みで押し広げよう！
// u.resolution : 画面の (横幅, 高さ)
// u.pointer    : マウスの World 座標 (x, y)
// u.params.x   : ブラシの半径 brushRadius
// u.params.y   : 押し出す強さ pushStrength

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) weight: f32,
};

@vertex
fn vs(
	@location(0) localCorner: vec2f,
	@location(1) gridCenter: vec2f,
) -> VsOut {
	let brushRadius = u.params.x;
	let pushStrength = u.params.y;
	let originalPoint = gridCenter + localCorner;

	// TODO 1: originalPoint から u.pointer を引いた fromPointer と、その長さ distance を求めよう
	let fromPointer = vec2f(0.0, 0.0);
	let distance = 1.0;

	// TODO 2: distance / brushRadius を clamp(..., 0.0, 1.0) で 0〜1 に収め、
	//         ドーム型の重み weight = (1.0 - ratio * ratio) の2乗を計算しよう
	let ratio = 1.0;
	let oneMinusSq = 1.0 - ratio * ratio;
	let weight = oneMinusSq * oneMinusSq;

	// TODO 3: 外向きの単位ベクトル direction を作り、pushStrength * weight だけ originalPoint に足そう
	let direction = fromPointer / max(distance, 0.001);
	let deformedPoint = originalPoint;

	// TODO 4: deformedPoint を画面の半分のサイズ (u.resolution * 0.5) で割って NDC に直そう
	let halfScreen = u.resolution * 0.5;
	let ndcPosition = originalPoint / halfScreen;

	var output: VsOut;
	output.position = vec4f(ndcPosition, 0.0, 1.0);
	output.weight = weight;
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let restColor = vec3f(0.23, 0.53, 1.0);
	let pushedColor = vec3f(1.0, 0.52, 0.28);
	let finalColor = mix(restColor, pushedColor, input.weight);
	return vec4f(finalColor, 0.92);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) weight: f32,
};

@vertex
fn vs(
	@location(0) localCorner: vec2f,
	@location(1) gridCenter: vec2f,
) -> VsOut {
	let brushRadius = u.params.x;
	let pushStrength = u.params.y;
	let originalPoint = gridCenter + localCorner;

	// TODO 1: originalPoint から u.pointer を引いた fromPointer と、その長さ distance を求めよう
	let fromPointer = originalPoint - u.pointer;
	let distance = length(fromPointer);

	// TODO 2: distance / brushRadius を clamp(..., 0.0, 1.0) で 0〜1 に収め、
	//         ドーム型の重み weight = (1.0 - ratio * ratio) の2乗を計算しよう
	let ratio = clamp(distance / brushRadius, 0.0, 1.0);
	let oneMinusSq = 1.0 - ratio * ratio;
	let weight = oneMinusSq * oneMinusSq;

	// TODO 3: 外向きの単位ベクトル direction を作り、pushStrength * weight だけ originalPoint に足そう
	let direction = fromPointer / max(distance, 0.001);
	let deformedPoint = originalPoint + direction * (pushStrength * weight);

	// TODO 4: deformedPoint を画面の半分のサイズ (u.resolution * 0.5) で割って NDC に直そう
	let halfScreen = u.resolution * 0.5;
	let ndcPosition = deformedPoint / halfScreen;

	var output: VsOut;
	output.position = vec4f(ndcPosition, 0.0, 1.0);
	output.weight = weight;
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let restColor = vec3f(0.23, 0.53, 1.0);
	let pushedColor = vec3f(1.0, 0.52, 0.28);
	let finalColor = mix(restColor, pushedColor, input.weight);
	return vec4f(finalColor, 0.92);
}
`;

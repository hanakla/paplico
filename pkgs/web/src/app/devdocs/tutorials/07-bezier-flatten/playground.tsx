"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuFlattenResult = {
	curve: CubicBezier;
	polyline: Vec2[];
	tolerance: number;
	maxMeasuredError: number;
	isAccurate: boolean;
};

// lint-unused-ignore
export default function Playground() {
	const [cpuTolerance, setCpuTolerance] = useState(3.0);
	const [glowRadius, setGlowRadius] = useState(14);

	const cpuHarness = useMemo(
		() => buildCpuHarness(cpuTolerance),
		[cpuTolerance],
	);
	const gpuSegmentStorage = useMemo(() => buildNeonCurveSegments(), []);
	const segmentCount = gpuSegmentStorage.length / 4;

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）でベジェ曲線を必要最小限の線分リストに変換したら、次はそれを [startX, startY, endX, endY, ...] という 1 列の Float32Array に詰めて GPU の Storage バッファ（@binding(1)）へ送ります。GPU（ステップ2）のフラグメントシェーダーでは、画面の何十万個ものピクセル全員がいっせいに線分リストまでの最短距離を測り、ネオンサインのように光らせます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="07-bezier-flatten-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={cpuHarness}
					width={500}
					height={340}
					resultLabel="フラット化された折れ線（緑）と頂点（赤丸）"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									許容誤差 tolerance:{" "}
									<strong>{cpuTolerance.toFixed(1)} px</strong>
								</span>
								<input
									type="range"
									min="0.5"
									max="18"
									step="0.5"
									value={cpuTolerance}
									onChange={(event) =>
										setCpuTolerance(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuFlattenResult | null;
						if (!data) return;

						helpers.drawBezier(data.curve, {
							color: "rgb(58 134 255 / 0.35)",
							width: 7,
						});

						if (Array.isArray(data.polyline) && data.polyline.length >= 2) {
							helpers.drawPath(data.polyline, {
								color: "#10b981",
								width: 2.5,
							});
							for (const vertex of data.polyline) {
								helpers.drawPoint(vertex, {
									color: "#ef4444",
									radius: 3.5,
								});
							}
						}

						const segCount = Math.max(0, (data.polyline?.length ?? 1) - 1);
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.isAccurate
								? `合格！線分 ${segCount} 本で元の曲線にぴったり沿っているよ`
								: `現在 ${segCount} 本 — 曲線のふくらみに合わせて分割されるように完成させよう`,
							{
								anchor: "center",
								color: data.isAccurate ? "#10b981" : "#f59e0b",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="07-bezier-flatten-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					storageFloats={gpuSegmentStorage}
					uniformParams={[segmentCount, glowRadius, 0, 0]}
					resultLabel={`フラット配列に入った ${segmentCount} 本の線分を GPU でネオン発光！（マウスを近づけてみてね）`}
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									ネオンの光の広がり (u.params.y):{" "}
									<strong>{glowRadius} px</strong>
								</span>
								<input
									type="range"
									min="5"
									max="30"
									step="1"
									value={glowRadius}
									onChange={(event) =>
										setGlowRadius(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): 曲がりが大きい所だけ中点で半分に切って、折れ線を作ろう！

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

function midPoint(pointA: Vec2, pointB: Vec2): Vec2 {
	return {
		x: (pointA.x + pointB.x) * 0.5,
		y: (pointA.y + pointB.y) * 0.5,
	};
}

export function isFlatEnough(
	point0: Vec2,
	point1: Vec2,
	point2: Vec2,
	point3: Vec2,
	toleranceSquared: number,
): boolean {
	const chordX = point3.x - point0.x;
	const chordY = point3.y - point0.y;
	const chordLengthSquared = chordX * chordX + chordY * chordY;
	if (chordLengthSquared < 1e-6) {
		return true;
	}

	// TODO 1: 弦 (point0→point3) と point1, point2 が作る「三角形の面積の2倍」を計算しよう
	//   ヒント: chordX * (point0.y - point1.y) - chordY * (point0.x - point1.x)
	const doubleArea1 = 0;
	const doubleArea2 = 0;

	// TODO 2: 高さの2乗 = (doubleArea * doubleArea) / chordLengthSquared をそれぞれ求めよう
	const distance1Squared = 0;
	const distance2Squared = 0;

	// TODO 3: 2つの高さの2乗のうち大きい方が toleranceSquared 以下なら true を返そう
	return true;
}

export function flattenBezier(curve: CubicBezier, tolerance: number): Vec2[] {
	const toleranceSquared = tolerance * tolerance;
	const resultPoints: Vec2[] = [curve.p0];

	function subdivide(
		point0: Vec2,
		point1: Vec2,
		point2: Vec2,
		point3: Vec2,
		depth: number,
	): void {
		if (
			depth >= 9 ||
			isFlatEnough(point0, point1, point2, point3, toleranceSquared)
		) {
			resultPoints.push(point3);
			return;
		}

		// TODO 4: midPoint を使って、まん中 (t = 0.5) の3段階の点を作ろう
		const mid01 = point0;
		const mid12 = point1;
		const mid23 = point2;
		const mid012 = mid01;
		const mid123 = mid12;
		const splitMidPoint = mid012;

		// TODO 5: 左半分と右半分の順番で subdivide(..., depth + 1) を呼び出そう
		subdivide(point0, mid01, mid012, splitMidPoint, depth + 1);
	}

	subdivide(curve.p0, curve.p1, curve.p2, curve.p3, 0);
	return resultPoints;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

function midPoint(pointA: Vec2, pointB: Vec2): Vec2 {
	return {
		x: (pointA.x + pointB.x) * 0.5,
		y: (pointA.y + pointB.y) * 0.5,
	};
}

export function isFlatEnough(
	point0: Vec2,
	point1: Vec2,
	point2: Vec2,
	point3: Vec2,
	toleranceSquared: number,
): boolean {
	const chordX = point3.x - point0.x;
	const chordY = point3.y - point0.y;
	const chordLengthSquared = chordX * chordX + chordY * chordY;
	if (chordLengthSquared < 1e-6) {
		return true;
	}

	// TODO 1: 弦 (point0→point3) と point1, point2 が作る「三角形の面積の2倍」を計算しよう
	//   ヒント: chordX * (point0.y - point1.y) - chordY * (point0.x - point1.x)
	const doubleArea1 = chordX * (point0.y - point1.y) - chordY * (point0.x - point1.x);
	const doubleArea2 = chordX * (point0.y - point2.y) - chordY * (point0.x - point2.x);

	// TODO 2: 高さの2乗 = (doubleArea * doubleArea) / chordLengthSquared をそれぞれ求めよう
	const distance1Squared = (doubleArea1 * doubleArea1) / chordLengthSquared;
	const distance2Squared = (doubleArea2 * doubleArea2) / chordLengthSquared;

	// TODO 3: 2つの高さの2乗のうち大きい方が toleranceSquared 以下なら true を返そう
	return Math.max(distance1Squared, distance2Squared) <= toleranceSquared;
}

export function flattenBezier(curve: CubicBezier, tolerance: number): Vec2[] {
	const toleranceSquared = tolerance * tolerance;
	const resultPoints: Vec2[] = [curve.p0];

	function subdivide(
		point0: Vec2,
		point1: Vec2,
		point2: Vec2,
		point3: Vec2,
		depth: number,
	): void {
		if (
			depth >= 9 ||
			isFlatEnough(point0, point1, point2, point3, toleranceSquared)
		) {
			resultPoints.push(point3);
			return;
		}

		// TODO 4: midPoint を使って、まん中 (t = 0.5) の3段階の点を作ろう
		const mid01 = midPoint(point0, point1);
		const mid12 = midPoint(point1, point2);
		const mid23 = midPoint(point2, point3);
		const mid012 = midPoint(mid01, mid12);
		const mid123 = midPoint(mid12, mid23);
		const splitMidPoint = midPoint(mid012, mid123);

		// TODO 5: 左半分と右半分の順番で subdivide(..., depth + 1) を呼び出そう
		subdivide(point0, mid01, mid012, splitMidPoint, depth + 1);
		subdivide(splitMidPoint, mid123, mid23, point3, depth + 1);
	}

	subdivide(curve.p0, curve.p1, curve.p2, curve.p3, 0);
	return resultPoints;
}
`;

const WGSL_STARTER = `// ステップ2 (GPU): フラット配列で届いた線分リストまでの最短距離を測り、ネオン曲線を光らせよう！
// segments[i] には (startX, startY, endX, endY) が 1 本ずつ入っています

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> segments: array<vec4f>;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn distanceToSegment(pixelPos: vec2f, segStart: vec2f, segEnd: vec2f) -> f32 {
	// TODO 1: 始点から終点へのベクトル segVector と、始点から pixelPos へのベクトル toPixel を求めよう
	let segVector = vec2f(0.0, 0.0);
	let toPixel = vec2f(0.0, 0.0);

	// TODO 2: 内積 dot(toPixel, segVector) を dot(segVector, segVector) で割り、
	//         clamp(..., 0.0, 1.0) で線分の端から端 (0.0 〜 1.0) に収めよう
	let lengthSquared = max(dot(segVector, segVector), 0.0001);
	let clampedRatio = 0.0;

	// TODO 3: 線分上の最近傍点 closestPoint を求め、pixelPos との距離 length(...) を返そう
	let closestPoint = segStart;
	return 999.0;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let segmentCount = u32(u.params.x);
	let glowRadius = max(u.params.y, 1.0);

	var minDistance = 1e6;
	for (var index = 0u; index < segmentCount; index = index + 1u) {
		let seg = segments[index];
		let segDistance = distanceToSegment(in.world, seg.xy, seg.zw);
		minDistance = min(minDistance, segDistance);
	}

	// マウス位置に近いところほど少し明るく輝かせる
	let pointerBoost = 1.0 + 0.6 * exp(-distance(in.world, u.pointer) / 70.0);
	let core = smoothstep(2.2, 0.4, minDistance);
	let halo = exp(-minDistance / glowRadius) * 0.75 * pointerBoost;

	let neonColor = vec3f(0.10, 0.85, 0.68) * halo + vec3f(0.92, 0.99, 1.0) * core;
	return vec4f(clamp(neonColor, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> segments: array<vec4f>;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn distanceToSegment(pixelPos: vec2f, segStart: vec2f, segEnd: vec2f) -> f32 {
	// TODO 1: 始点から終点へのベクトル segVector と、始点から pixelPos へのベクトル toPixel を求めよう
	let segVector = segEnd - segStart;
	let toPixel = pixelPos - segStart;

	// TODO 2: 内積 dot(toPixel, segVector) を dot(segVector, segVector) で割り、
	//         clamp(..., 0.0, 1.0) で線分の端から端 (0.0 〜 1.0) に収めよう
	let lengthSquared = max(dot(segVector, segVector), 0.0001);
	let clampedRatio = clamp(dot(toPixel, segVector) / lengthSquared, 0.0, 1.0);

	// TODO 3: 線分上の最近傍点 closestPoint を求め、pixelPos との距離 length(...) を返そう
	let closestPoint = segStart + segVector * clampedRatio;
	return length(pixelPos - closestPoint);
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let segmentCount = u32(u.params.x);
	let glowRadius = max(u.params.y, 1.0);

	var minDistance = 1e6;
	for (var index = 0u; index < segmentCount; index = index + 1u) {
		let seg = segments[index];
		let segDistance = distanceToSegment(in.world, seg.xy, seg.zw);
		minDistance = min(minDistance, segDistance);
	}

	// マウス位置に近いところほど少し明るく輝かせる
	let pointerBoost = 1.0 + 0.6 * exp(-distance(in.world, u.pointer) / 70.0);
	let core = smoothstep(2.2, 0.4, minDistance);
	let halo = exp(-minDistance / glowRadius) * 0.75 * pointerBoost;

	let neonColor = vec3f(0.10, 0.85, 0.68) * halo + vec3f(0.92, 0.99, 1.0) * core;
	return vec4f(clamp(neonColor, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

function buildCpuHarness(tolerance: number): string {
	return `
function evalBezierRef(curve, t) {
	const oneMinusT = 1 - t;
	return {
		x:
			oneMinusT ** 3 * curve.p0.x +
			3 * oneMinusT ** 2 * t * curve.p1.x +
			3 * oneMinusT * t ** 2 * curve.p2.x +
			t ** 3 * curve.p3.x,
		y:
			oneMinusT ** 3 * curve.p0.y +
			3 * oneMinusT ** 2 * t * curve.p1.y +
			3 * oneMinusT * t ** 2 * curve.p2.y +
			t ** 3 * curve.p3.y,
	};
}

function pointToSegDist(point, start, end) {
	const diffX = end.x - start.x;
	const diffY = end.y - start.y;
	const lenSq = diffX * diffX + diffY * diffY;
	if (lenSq < 1e-6) return Math.hypot(point.x - start.x, point.y - start.y);
	const ratio = Math.max(
		0,
		Math.min(1, ((point.x - start.x) * diffX + (point.y - start.y) * diffY) / lenSq),
	);
	return Math.hypot(
		point.x - (start.x + diffX * ratio),
		point.y - (start.y + diffY * ratio),
	);
}

self.onmessage = () => {
	try {
		if (typeof flattenBezier !== "function") {
			self.postMessage({ ok: false, error: "flattenBezier 関数を export してね" });
			return;
		}
		const curve = {
			p0: { x: -200, y: -55 },
			p1: { x: -115, y: 145 },
			p2: { x: 95, y: -145 },
			p3: { x: 200, y: 65 },
		};
		const tolerance = ${tolerance.toFixed(4)};
		const polyline = flattenBezier(curve, tolerance);
		let maxMeasuredError = 999;
		if (Array.isArray(polyline) && polyline.length >= 2) {
			maxMeasuredError = 0;
			for (let s = 0; s <= 40; s++) {
				const samplePoint = evalBezierRef(curve, s / 40);
				let best = Infinity;
				for (let i = 0; i < polyline.length - 1; i++) {
					best = Math.min(best, pointToSegDist(samplePoint, polyline[i], polyline[i + 1]));
				}
				maxMeasuredError = Math.max(maxMeasuredError, best);
			}
		}
		const endReached =
			Array.isArray(polyline) &&
			polyline.length >= 2 &&
			Math.hypot(
				polyline[polyline.length - 1].x - curve.p3.x,
				polyline[polyline.length - 1].y - curve.p3.y,
			) < 1;
		self.postMessage({
			ok: true,
			result: {
				curve,
				polyline,
				tolerance,
				maxMeasuredError,
				isAccurate: endReached && maxMeasuredError <= Math.max(2.0, tolerance * 1.15),
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;
}

function buildNeonCurveSegments(): Float32Array {
	const curves: CubicBezier[] = [
		{
			p0: { x: -205, y: -25 },
			p1: { x: -120, y: 145 },
			p2: { x: -20, y: -145 },
			p3: { x: 40, y: 20 },
		},
		{
			p0: { x: 40, y: 20 },
			p1: { x: 95, y: 165 },
			p2: { x: 165, y: -120 },
			p3: { x: 205, y: 55 },
		},
	];
	const flatSegments: number[] = [];
	for (const curve of curves) {
		const vertices = flattenForGpuBuffer(curve, 2.2);
		for (let index = 0; index < vertices.length - 1; index++) {
			const start = vertices[index];
			const end = vertices[index + 1];
			flatSegments.push(start.x, start.y, end.x, end.y);
		}
	}
	return new Float32Array(flatSegments);
}

function flattenForGpuBuffer(curve: CubicBezier, tolerance: number): Vec2[] {
	const toleranceSq = tolerance * tolerance;
	const vertices: Vec2[] = [curve.p0];

	function visit(
		point0: Vec2,
		point1: Vec2,
		point2: Vec2,
		point3: Vec2,
		depth: number,
	) {
		const chordX = point3.x - point0.x;
		const chordY = point3.y - point0.y;
		const chordLenSq = chordX * chordX + chordY * chordY;
		let flat = depth >= 7;
		if (!flat && chordLenSq > 1e-6) {
			const area1 =
				chordX * (point0.y - point1.y) - chordY * (point0.x - point1.x);
			const area2 =
				chordX * (point0.y - point2.y) - chordY * (point0.x - point2.x);
			flat =
				Math.max((area1 * area1) / chordLenSq, (area2 * area2) / chordLenSq) <=
				toleranceSq;
		}
		if (flat) {
			vertices.push(point3);
			return;
		}
		const m01 = {
			x: (point0.x + point1.x) * 0.5,
			y: (point0.y + point1.y) * 0.5,
		};
		const m12 = {
			x: (point1.x + point2.x) * 0.5,
			y: (point1.y + point2.y) * 0.5,
		};
		const m23 = {
			x: (point2.x + point3.x) * 0.5,
			y: (point2.y + point3.y) * 0.5,
		};
		const m012 = { x: (m01.x + m12.x) * 0.5, y: (m01.y + m12.y) * 0.5 };
		const m123 = { x: (m12.x + m23.x) * 0.5, y: (m12.y + m23.y) * 0.5 };
		const splitMid = {
			x: (m012.x + m123.x) * 0.5,
			y: (m012.y + m123.y) * 0.5,
		};
		visit(point0, m01, m012, splitMid, depth + 1);
		visit(splitMid, m123, m23, point3, depth + 1);
	}

	visit(curve.p0, curve.p1, curve.p2, curve.p3, 0);
	return vertices;
}

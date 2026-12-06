"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuArcLengthResult = {
	curve: CubicBezier;
	points: Vec2[];
	isUniform: boolean;
	chordSpreadRatio: number;
};

// lint-unused-ignore
export default function Playground() {
	const [sampleCount, setSampleCount] = useState(11);
	const [stripePitch, setStripePitch] = useState(28);

	const cpuHarness = useMemo(() => buildCpuHarness(sampleCount), [sampleCount]);
	const ribbonMeshVertices = useMemo(() => buildArcLengthRibbonVertices(), []);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）で計算した『スタートからの累積距離（distanceAlong）』を頂点の荷物（@location(2)）に入れて GPU へ渡すと、GPU（ステップ2）の @fragment シェーダーは各ピクセルがスタートから何ピクセル目にあるかをそのまま受け取れます。おかげで、左右でハンドルの長さが極端に違う曲線の上でも、1 ミリも伸び縮みしない均等なしま模様や破線を一瞬で描けます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="09-arc-length-and-closest-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={cpuHarness}
					width={500}
					height={340}
					resultLabel="道のり（弧長）で等間隔に並べたサンプル点"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									等間隔に並べる点の数: <strong>{sampleCount} 個</strong>
								</span>
								<input
									type="range"
									min="6"
									max="22"
									step="1"
									value={sampleCount}
									onChange={(event) =>
										setSampleCount(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuArcLengthResult | null;
						if (!data) return;

						helpers.drawBezier(data.curve, {
							color: "rgb(148 163 184 / 0.55)",
							width: 3,
							showHandles: true,
						});

						if (Array.isArray(data.points)) {
							for (const point of data.points) {
								helpers.drawPoint(point, {
									color: data.isUniform ? "#10b981" : "#f59e0b",
									radius: 5.5,
								});
							}
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.isUniform
								? "合格！ハンドルの長さが偏っていてもピシッと等間隔に並んだよ"
								: "左側に点が偏っています — 道のり合計表と二分探索を完成させよう",
							{
								anchor: "center",
								color: data.isUniform ? "#10b981" : "#f59e0b",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="09-arc-length-and-closest-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={ribbonMeshVertices}
					vertexFormats={["float32x2", "float32x2", "float32x2"]}
					uniformParams={[16, stripePitch, 0, 0]}
					resultLabel="累積距離 distanceAlong で塗った、伸び縮みしないしま模様リボン"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									しま模様の1周期の長さ (u.params.y):{" "}
									<strong>{stripePitch} px</strong>
								</span>
								<input
									type="range"
									min="14"
									max="60"
									step="2"
									value={stripePitch}
									onChange={(event) =>
										setStripePitch(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): 「道のり合計表」と「二分探索」で、曲線をぴったり等間隔に分けよう！

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };
type TableEntry = { t: number; cumulativeLength: number };

function evaluateBezier(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const oneMinusT3 = oneMinusT2 * oneMinusT;
	const t2 = t * t;
	const t3 = t2 * t;
	return {
		x:
			oneMinusT3 * curve.p0.x +
			3 * oneMinusT2 * t * curve.p1.x +
			3 * oneMinusT * t2 * curve.p2.x +
			t3 * curve.p3.x,
		y:
			oneMinusT3 * curve.p0.y +
			3 * oneMinusT2 * t * curve.p1.y +
			3 * oneMinusT * t2 * curve.p2.y +
			t3 * curve.p3.y,
	};
}

export function buildArcLengthTable(
	curve: CubicBezier,
	tableSteps = 80,
): TableEntry[] {
	const table: TableEntry[] = [{ t: 0, cumulativeLength: 0 }];
	let totalDistance = 0;
	let prevPoint = curve.p0;

	for (let step = 1; step <= tableSteps; step++) {
		const currentT = step / tableSteps;
		const currentPoint = evaluateBezier(curve, currentT);

		// TODO 1: prevPoint から currentPoint までの距離 stepDistance を三平方の定理 (Math.hypot) で求め、
		//         totalDistance に足し算しよう
		const diffX = currentPoint.x - prevPoint.x;
		const diffY = currentPoint.y - prevPoint.y;
		const stepDistance = 0;
		totalDistance += stepDistance;

		table.push({ t: currentT, cumulativeLength: totalDistance });
		prevPoint = currentPoint;
	}
	return table;
}

export function sampleUniformByArcLength(
	curve: CubicBezier,
	pointCount: number,
): Vec2[] {
	const table = buildArcLengthTable(curve, 80);
	const fullLength = table[table.length - 1].cumulativeLength;
	if (fullLength <= 1e-6) {
		// まだ表が未完成のときは仮として t 等間隔の点を返す
		return Array.from({ length: pointCount }, (_, index) =>
			evaluateBezier(curve, index / Math.max(1, pointCount - 1)),
		);
	}

	const result: Vec2[] = [];
	for (let index = 0; index < pointCount; index++) {
		const targetLength = (fullLength * index) / (pointCount - 1);

		// TODO 2: 二分探索で targetLength を挟む隣り合った leftIndex と rightIndex を見つけよう
		let leftIndex = 0;
		let rightIndex = table.length - 1;
		while (leftIndex < rightIndex - 1) {
			const middleIndex = Math.floor((leftIndex + rightIndex) / 2);
			if (table[middleIndex].cumulativeLength <= targetLength) {
				// 目標は middleIndex 以降にあるので leftIndex を更新しよう
				leftIndex = rightIndex;
			} else {
				// 目標は middleIndex より手前にあるので rightIndex を更新しよう
				rightIndex = leftIndex;
			}
		}

		// TODO 3: 見つかった2行の間を比例配分 (fraction) して matchedT を求めよう
		const lowEntry = table[leftIndex];
		const highEntry = table[rightIndex];
		const lengthDiff = Math.max(highEntry.cumulativeLength - lowEntry.cumulativeLength, 1e-6);
		const fraction = 0;
		const matchedT = lowEntry.t + (highEntry.t - lowEntry.t) * fraction;

		result.push(evaluateBezier(curve, matchedT));
	}
	return result;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };
type TableEntry = { t: number; cumulativeLength: number };

function evaluateBezier(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const oneMinusT3 = oneMinusT2 * oneMinusT;
	const t2 = t * t;
	const t3 = t2 * t;
	return {
		x:
			oneMinusT3 * curve.p0.x +
			3 * oneMinusT2 * t * curve.p1.x +
			3 * oneMinusT * t2 * curve.p2.x +
			t3 * curve.p3.x,
		y:
			oneMinusT3 * curve.p0.y +
			3 * oneMinusT2 * t * curve.p1.y +
			3 * oneMinusT * t2 * curve.p2.y +
			t3 * curve.p3.y,
	};
}

export function buildArcLengthTable(
	curve: CubicBezier,
	tableSteps = 80,
): TableEntry[] {
	const table: TableEntry[] = [{ t: 0, cumulativeLength: 0 }];
	let totalDistance = 0;
	let prevPoint = curve.p0;

	for (let step = 1; step <= tableSteps; step++) {
		const currentT = step / tableSteps;
		const currentPoint = evaluateBezier(curve, currentT);

		// TODO 1: prevPoint から currentPoint までの距離 stepDistance を三平方の定理 (Math.hypot) で求め、
		//         totalDistance に足し算しよう
		const diffX = currentPoint.x - prevPoint.x;
		const diffY = currentPoint.y - prevPoint.y;
		const stepDistance = Math.hypot(diffX, diffY);
		totalDistance += stepDistance;

		table.push({ t: currentT, cumulativeLength: totalDistance });
		prevPoint = currentPoint;
	}
	return table;
}

export function sampleUniformByArcLength(
	curve: CubicBezier,
	pointCount: number,
): Vec2[] {
	const table = buildArcLengthTable(curve, 80);
	const fullLength = table[table.length - 1].cumulativeLength;
	if (fullLength <= 1e-6) {
		// まだ表が未完成のときは仮として t 等間隔の点を返す
		return Array.from({ length: pointCount }, (_, index) =>
			evaluateBezier(curve, index / Math.max(1, pointCount - 1)),
		);
	}

	const result: Vec2[] = [];
	for (let index = 0; index < pointCount; index++) {
		const targetLength = (fullLength * index) / (pointCount - 1);

		// TODO 2: 二分探索で targetLength を挟む隣り合った leftIndex と rightIndex を見つけよう
		let leftIndex = 0;
		let rightIndex = table.length - 1;
		while (leftIndex < rightIndex - 1) {
			const middleIndex = Math.floor((leftIndex + rightIndex) / 2);
			if (table[middleIndex].cumulativeLength <= targetLength) {
				// 目標は middleIndex 以降にあるので leftIndex を更新しよう
				leftIndex = middleIndex;
			} else {
				// 目標は middleIndex より手前にあるので rightIndex を更新しよう
				rightIndex = middleIndex;
			}
		}

		// TODO 3: 見つかった2行の間を比例配分 (fraction) して matchedT を求めよう
		const lowEntry = table[leftIndex];
		const highEntry = table[rightIndex];
		const lengthDiff = Math.max(highEntry.cumulativeLength - lowEntry.cumulativeLength, 1e-6);
		const fraction = (targetLength - lowEntry.cumulativeLength) / lengthDiff;
		const matchedT = lowEntry.t + (highEntry.t - lowEntry.t) * fraction;

		result.push(evaluateBezier(curve, matchedT));
	}
	return result;
}
`;

const WGSL_STARTER = `// ステップ2 (GPU): 頂点から届く「スタートからの道のり distanceAlong」を使って、
//                 カーブしても伸び縮みしない均等なしま模様リボンを描こう！

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f, // x = halfWidth, y = stripePitch (1周期の長さ)
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) side: f32,
	@location(1) distanceAlong: f32,
};

@vertex
fn vs(
	@location(0) centerPos: vec2f,
	@location(1) normalVector: vec2f,
	@location(2) sideAndDistance: vec2f, // x = 左右 (-1..+1), y = ここまでの道のり (px)
) -> VsOut {
	let halfWidth = u.params.x;
	let side = sideAndDistance.x;

	// TODO 1: centerPos から normalVector * side * halfWidth だけ広げた worldPos を計算しよう
	let worldPos = centerPos;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.side = side;
	// TODO 2: 頂点が持っている道のり sideAndDistance.y をフラグメントシェーダーへ渡そう
	out.distanceAlong = 0.0;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let stripePitch = max(u.params.y, 4.0);

	// TODO 3: in.distanceAlong を stripePitch で割った小数部分 fract(...) を求めよう
	let stripePhase = 0.0;

	// 前半 (0.0 〜 0.5) は水色、後半 (0.5 〜 1.0) はコーラルピンクに塗り分ける
	let colorA = vec3f(0.12, 0.78, 0.92);
	let colorB = vec3f(0.96, 0.42, 0.62);
	let stripeMix = smoothstep(0.46, 0.54, stripePhase);
	let baseColor = mix(colorA, colorB, stripeMix);

	let edgeAlpha = smoothstep(1.0, 0.82, abs(in.side));
	return vec4f(baseColor, edgeAlpha);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f, // x = halfWidth, y = stripePitch (1周期の長さ)
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) side: f32,
	@location(1) distanceAlong: f32,
};

@vertex
fn vs(
	@location(0) centerPos: vec2f,
	@location(1) normalVector: vec2f,
	@location(2) sideAndDistance: vec2f, // x = 左右 (-1..+1), y = ここまでの道のり (px)
) -> VsOut {
	let halfWidth = u.params.x;
	let side = sideAndDistance.x;

	// TODO 1: centerPos から normalVector * side * halfWidth だけ広げた worldPos を計算しよう
	let worldPos = centerPos + normalVector * side * halfWidth;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.side = side;
	// TODO 2: 頂点が持っている道のり sideAndDistance.y をフラグメントシェーダーへ渡そう
	out.distanceAlong = sideAndDistance.y;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let stripePitch = max(u.params.y, 4.0);

	// TODO 3: in.distanceAlong を stripePitch で割った小数部分 fract(...) を求めよう
	let stripePhase = fract(in.distanceAlong / stripePitch);

	// 前半 (0.0 〜 0.5) は水色、後半 (0.5 〜 1.0) はコーラルピンクに塗り分ける
	let colorA = vec3f(0.12, 0.78, 0.92);
	let colorB = vec3f(0.96, 0.42, 0.62);
	let stripeMix = smoothstep(0.46, 0.54, stripePhase);
	let baseColor = mix(colorA, colorB, stripeMix);

	let edgeAlpha = smoothstep(1.0, 0.82, abs(in.side));
	return vec4f(baseColor, edgeAlpha);
}
`;

function buildCpuHarness(sampleCount: number): string {
	return `
self.onmessage = () => {
	try {
		if (typeof sampleUniformByArcLength !== "function") {
			self.postMessage({ ok: false, error: "sampleUniformByArcLength 関数を export してね" });
			return;
		}
		const curve = {
			p0: { x: -200, y: -70 },
			p1: { x: -190, y: -45 },
			p2: { x: 20, y: 175 },
			p3: { x: 200, y: -55 },
		};
		const points = sampleUniformByArcLength(curve, ${sampleCount});
		let minChord = Infinity;
		let maxChord = 0;
		if (Array.isArray(points) && points.length >= 2) {
			for (let i = 0; i < points.length - 1; i++) {
				const d = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
				minChord = Math.min(minChord, d);
				maxChord = Math.max(maxChord, d);
			}
		}
		const chordSpreadRatio = minChord > 1e-4 ? maxChord / minChord : 999;
		self.postMessage({
			ok: true,
			result: {
				curve,
				points,
				chordSpreadRatio,
				isUniform:
					Array.isArray(points) &&
					points.length === ${sampleCount} &&
					chordSpreadRatio < 1.18,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;
}

function buildArcLengthRibbonVertices(): Float32Array {
	const curve: CubicBezier = {
		p0: { x: -205, y: -65 },
		p1: { x: -195, y: -40 },
		p2: { x: 10, y: 195 },
		p3: { x: 205, y: -55 },
	};
	const steps = 64;
	const samples: { pos: Vec2; normal: Vec2; distance: number }[] = [];
	let cumulativeDistance = 0;
	let prevPos = curve.p0;

	for (let step = 0; step <= steps; step++) {
		const t = step / steps;
		const oneMinusT = 1 - t;
		const pos: Vec2 = {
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
		const tangentX =
			3 * oneMinusT ** 2 * (curve.p1.x - curve.p0.x) +
			6 * oneMinusT * t * (curve.p2.x - curve.p1.x) +
			3 * t ** 2 * (curve.p3.x - curve.p2.x);
		const tangentY =
			3 * oneMinusT ** 2 * (curve.p1.y - curve.p0.y) +
			6 * oneMinusT * t * (curve.p2.y - curve.p1.y) +
			3 * t ** 2 * (curve.p3.y - curve.p2.y);
		const tangentLength = Math.max(Math.hypot(tangentX, tangentY), 1e-4);
		const normal: Vec2 = {
			x: -tangentY / tangentLength,
			y: tangentX / tangentLength,
		};
		if (step > 0) {
			cumulativeDistance += Math.hypot(pos.x - prevPos.x, pos.y - prevPos.y);
		}
		samples.push({ pos, normal, distance: cumulativeDistance });
		prevPos = pos;
	}

	const floats: number[] = [];
	const pushVertex = (
		sample: { pos: Vec2; normal: Vec2; distance: number },
		side: number,
	) => {
		floats.push(
			sample.pos.x,
			sample.pos.y,
			sample.normal.x,
			sample.normal.y,
			side,
			sample.distance,
		);
	};

	for (let index = 0; index < samples.length - 1; index++) {
		const current = samples[index];
		const next = samples[index + 1];
		pushVertex(current, -1);
		pushVertex(current, 1);
		pushVertex(next, -1);

		pushVertex(current, 1);
		pushVertex(next, 1);
		pushVertex(next, -1);
	}
	return new Float32Array(floats);
}

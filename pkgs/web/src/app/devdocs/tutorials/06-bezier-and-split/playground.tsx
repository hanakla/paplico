"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuSplitResult = {
	original: CubicBezier;
	cutRatio: number;
	split: {
		left: CubicBezier;
		right: CubicBezier;
	};
	samplesMatch: boolean;
};

// lint-unused-ignore
export default function Playground() {
	const [cutRatio, setCutRatio] = useState(0.4);
	const [petalSpread, setPetalSpread] = useState(1.0);

	const cpuHarness = useMemo(() => buildCpuHarness(cutRatio), [cutRatio]);
	const curveStripVertices = useMemo(() => buildCurveStripVertices(36), []);
	const petalInstances = useMemo(
		() => buildFlowerInstances(petalSpread),
		[petalSpread],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では 1 本の曲線をド・カステリョの 3 段階補間で切り分けました。一方、たくさんのベジェ曲線を画面に描く GPU（ステップ2）では、式を展開した (1 − t)³・point0 + 3(1 − t)²t・point1 + 3(1 − t)t²・point2 + t³・point3 を頂点シェーダーに書きます。CPU は各曲線の 4 つの制御点だけをインスタンス配列として渡し、GPU が 6 本すべての曲線の頂点をいっせいに計算します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="06-bezier-and-split-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={cpuHarness}
					width={500}
					height={340}
					resultLabel="左半分（水色）と右半分（ピンク）のカット結果"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									カットする割合 t: <strong>{cutRatio.toFixed(2)}</strong>
								</span>
								<input
									type="range"
									min="0.05"
									max="0.95"
									step="0.05"
									value={cutRatio}
									onChange={(event) => setCutRatio(Number(event.target.value))}
								/>
							</label>
						</div>
					}
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuSplitResult | null;
						if (!data) return;

						// Faint original curve underneath for visual verification
						helpers.drawBezier(data.original, {
							color: "rgb(148 163 184 / 0.35)",
							width: 7,
						});

						if (data.split?.left && data.split?.right) {
							helpers.drawBezier(data.split.left, {
								color: "#06b6d4",
								width: 3,
								showHandles: true,
							});
							helpers.drawBezier(data.split.right, {
								color: "#ec4899",
								width: 3,
								showHandles: true,
							});
							helpers.drawPoint(data.split.left.p3, {
								color: "#ef4444",
								radius: 6,
								label: `カット点 (t=${data.cutRatio.toFixed(2)})`,
							});
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.samplesMatch
								? "合格！左右の2本がもとの灰色の曲線にピタッと重なったよ"
								: "灰色の曲線と重なるように lerpPoint と splitBezierAtT を完成させよう",
							{
								anchor: "center",
								color: data.samplesMatch ? "#10b981" : "#f59e0b",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="06-bezier-and-split-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={curveStripVertices}
					vertexFormats={["float32x3"]}
					instances={petalInstances}
					instanceFormats={[
						"float32x2",
						"float32x2",
						"float32x2",
						"float32x2",
						"float32x3",
					]}
					uniformParams={[petalSpread, 0, 0, 0]}
					resultLabel="GPU がインスタンス描画で同時に描いた 6 本のベジェ曲線"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									花びらの広がり: <strong>{petalSpread.toFixed(2)} 倍</strong>
									（CPU は 6 本×4 点だけを更新！）
								</span>
								<input
									type="range"
									min="0.5"
									max="1.4"
									step="0.05"
									value={petalSpread}
									onChange={(event) =>
										setPetalSpread(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): 線分の比を3段階くり返して、ベジェ曲線を t の場所で2本に切ろう！

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

export function lerpPoint(pointA: Vec2, pointB: Vec2, t: number): Vec2 {
	// TODO 1: pointA から pointB へ向かって、割合 t だけ進んだ点の座標を計算して返そう
	//   式: startValue + (endValue - startValue) * t
	const nextX = 0;
	const nextY = 0;
	return { x: nextX, y: nextY };
}

export function splitBezierAtT(
	curve: CubicBezier,
	t: number,
): { left: CubicBezier; right: CubicBezier } {
	// TODO 2: 第1段階 — もとの3本の線分 (p0→p1, p1→p2, p2→p3) をそれぞれ割合 t で分けよう
	const first01 = curve.p0;
	const first12 = curve.p1;
	const first23 = curve.p2;

	// TODO 3: 第2段階 — 緑の点を結んだ2本の線分 (first01→first12, first12→first23) を割合 t で分けよう
	const second012 = first01;
	const second123 = first12;

	// TODO 4: 第3段階 — 黄色の点を結んだ線分 (second012→second123) を割合 t で分けて切り口の点を作ろう
	const splitPoint = second012;

	// TODO 5: ピラミッドの左斜面 [p0, first01, second012, splitPoint] と
	//         右斜面 [splitPoint, second123, first23, p3] を返そう
	const leftCurve: CubicBezier = {
		p0: curve.p0,
		p1: curve.p0,
		p2: curve.p0,
		p3: splitPoint,
	};
	const rightCurve: CubicBezier = {
		p0: splitPoint,
		p1: curve.p3,
		p2: curve.p3,
		p3: curve.p3,
	};
	return { left: leftCurve, right: rightCurve };
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

export function lerpPoint(pointA: Vec2, pointB: Vec2, t: number): Vec2 {
	// TODO 1: pointA から pointB へ向かって、割合 t だけ進んだ点の座標を計算して返そう
	const nextX = pointA.x + (pointB.x - pointA.x) * t;
	const nextY = pointA.y + (pointB.y - pointA.y) * t;
	return { x: nextX, y: nextY };
}

export function splitBezierAtT(
	curve: CubicBezier,
	t: number,
): { left: CubicBezier; right: CubicBezier } {
	// TODO 2: 第1段階 — もとの3本の線分 (p0→p1, p1→p2, p2→p3) をそれぞれ割合 t で分けよう
	const first01 = lerpPoint(curve.p0, curve.p1, t);
	const first12 = lerpPoint(curve.p1, curve.p2, t);
	const first23 = lerpPoint(curve.p2, curve.p3, t);

	// TODO 3: 第2段階 — 緑の点を結んだ2本の線分 (first01→first12, first12→first23) を割合 t で分けよう
	const second012 = lerpPoint(first01, first12, t);
	const second123 = lerpPoint(first12, first23, t);

	// TODO 4: 第3段階 — 黄色の点を結んだ線分 (second012→second123) を割合 t で分けて切り口の点を作ろう
	const splitPoint = lerpPoint(second012, second123, t);

	// TODO 5: ピラミッドの左斜面 [p0, first01, second012, splitPoint] と
	//         右斜面 [splitPoint, second123, first23, p3] を返そう
	const leftCurve: CubicBezier = {
		p0: curve.p0,
		p1: first01,
		p2: second012,
		p3: splitPoint,
	};
	const rightCurve: CubicBezier = {
		p0: splitPoint,
		p1: second123,
		p2: first23,
		p3: curve.p3,
	};
	return { left: leftCurve, right: rightCurve };
}
`;

const WGSL_STARTER = `// ステップ2 (GPU): 展開したベジェの式を書いて、6本の花びら曲線をいっせいに描こう！

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec3f,
};

fn evaluateCubicBezier(
	point0: vec2f,
	point1: vec2f,
	point2: vec2f,
	point3: vec2f,
	t: f32,
) -> vec2f {
	// TODO 1: (1.0 - t) を計算して oneMinusT に入れよう
	let oneMinusT = 0.0;

	// TODO 2: oneMinusT の2乗・3乗と、t の2乗・3乗を作ろう
	let oneMinusT2 = 0.0;
	let oneMinusT3 = 0.0;
	let t2 = 0.0;
	let t3 = 0.0;

	// TODO 3: 4つの制御点それぞれの重み付きベクトルを作って足し合わせよう
	let term0 = vec2f(0.0, 0.0); // oneMinusT3 * point0
	let term1 = vec2f(0.0, 0.0); // 3.0 * oneMinusT2 * t * point1
	let term2 = vec2f(0.0, 0.0); // 3.0 * oneMinusT * t2 * point2
	let term3 = vec2f(0.0, 0.0); // t3 * point3
	return term0 + term1 + term2 + term3;
}

@vertex
fn vs(
	@location(0) segmentParam: vec3f, // (tCurrent, tNext, side)
	@location(1) point0: vec2f,
	@location(2) point1: vec2f,
	@location(3) point2: vec2f,
	@location(4) point3: vec2f,
	@location(5) curveColor: vec3f,
) -> VsOut {
	let currentPos = evaluateCubicBezier(point0, point1, point2, point3, segmentParam.x);
	let nextPos = evaluateCubicBezier(point0, point1, point2, point3, segmentParam.y);

	// となり合う点を結ぶ向きに対して、直角方向に 3.5 ピクセル広げて見やすい太さの線にする
	let direction = nextPos - currentPos;
	let dirLength = max(length(direction), 0.0001);
	let normal = vec2f(-direction.y, direction.x) / dirLength;
	let worldPos = currentPos + normal * segmentParam.z * 3.5;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.color = curveColor;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	return vec4f(in.color, 0.95);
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
	@location(0) color: vec3f,
};

fn evaluateCubicBezier(
	point0: vec2f,
	point1: vec2f,
	point2: vec2f,
	point3: vec2f,
	t: f32,
) -> vec2f {
	// TODO 1: (1.0 - t) を計算して oneMinusT に入れよう
	let oneMinusT = 1.0 - t;

	// TODO 2: oneMinusT の2乗・3乗と、t の2乗・3乗を作ろう
	let oneMinusT2 = oneMinusT * oneMinusT;
	let oneMinusT3 = oneMinusT2 * oneMinusT;
	let t2 = t * t;
	let t3 = t2 * t;

	// TODO 3: 4つの制御点それぞれの重み付きベクトルを作って足し合わせよう
	let term0 = oneMinusT3 * point0;
	let term1 = 3.0 * oneMinusT2 * t * point1;
	let term2 = 3.0 * oneMinusT * t2 * point2;
	let term3 = t3 * point3;
	return term0 + term1 + term2 + term3;
}

@vertex
fn vs(
	@location(0) segmentParam: vec3f, // (tCurrent, tNext, side)
	@location(1) point0: vec2f,
	@location(2) point1: vec2f,
	@location(3) point2: vec2f,
	@location(4) point3: vec2f,
	@location(5) curveColor: vec3f,
) -> VsOut {
	let currentPos = evaluateCubicBezier(point0, point1, point2, point3, segmentParam.x);
	let nextPos = evaluateCubicBezier(point0, point1, point2, point3, segmentParam.y);

	// となり合う点を結ぶ向きに対して、直角方向に 3.5 ピクセル広げて見やすい太さの線にする
	let direction = nextPos - currentPos;
	let dirLength = max(length(direction), 0.0001);
	let normal = vec2f(-direction.y, direction.x) / dirLength;
	let worldPos = currentPos + normal * segmentParam.z * 3.5;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.color = curveColor;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	return vec4f(in.color, 0.95);
}
`;

function buildCpuHarness(cutRatio: number): string {
	return `
function evalRef(curve, t) {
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

self.onmessage = () => {
	try {
		if (typeof splitBezierAtT !== "function") {
			self.postMessage({ ok: false, error: "splitBezierAtT 関数を export してね" });
			return;
		}
		const original = {
			p0: { x: -190, y: -80 },
			p1: { x: -110, y: 120 },
			p2: { x: 105, y: 115 },
			p3: { x: 190, y: -75 },
		};
		const cutRatio = ${cutRatio.toFixed(4)};
		const split = splitBezierAtT(original, cutRatio);
		let maxError = 0;
		for (let step = 0; step <= 10; step++) {
			const subT = step / 10;
			const leftPoint = evalRef(split.left, subT);
			const origLeft = evalRef(original, cutRatio * subT);
			maxError = Math.max(
				maxError,
				Math.hypot(leftPoint.x - origLeft.x, leftPoint.y - origLeft.y),
			);
			const rightPoint = evalRef(split.right, subT);
			const origRight = evalRef(original, cutRatio + (1 - cutRatio) * subT);
			maxError = Math.max(
				maxError,
				Math.hypot(rightPoint.x - origRight.x, rightPoint.y - origRight.y),
			);
		}
		self.postMessage({
			ok: true,
			result: {
				original,
				cutRatio,
				split,
				samplesMatch: maxError < 0.5,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;
}

function buildCurveStripVertices(steps: number): Float32Array {
	const data: number[] = [];
	const delta = 1 / steps;
	for (let index = 0; index < steps; index++) {
		const t0 = index / steps;
		const t1 = (index + 1) / steps;
		const t0Next = Math.min(1, t0 + delta * 0.5);
		const t1Next = Math.min(1, t1 + delta * 0.5);
		const t1Prev = Math.max(0, t1 - delta * 0.5);

		// Two triangles forming a ribbon segment from t0 to t1
		data.push(t0, t0Next, -1);
		data.push(t0, t0Next, 1);
		data.push(t1Prev, t1Next, -1);

		data.push(t0, t0Next, 1);
		data.push(t1Prev, t1Next, 1);
		data.push(t1Prev, t1Next, -1);
	}
	return new Float32Array(data);
}

function buildFlowerInstances(spread: number): Float32Array {
	const petalCount = 6;
	const palette: [number, number, number][] = [
		[0.23, 0.53, 1.0],
		[0.06, 0.71, 0.83],
		[0.16, 0.78, 0.56],
		[0.96, 0.62, 0.07],
		[0.94, 0.35, 0.55],
		[0.66, 0.33, 0.97],
	];
	const floats: number[] = [];
	for (let index = 0; index < petalCount; index++) {
		const baseAngle = (Math.PI * 2 * index) / petalCount;
		const halfSpreadAngle = 0.52 * spread;
		const controlRadius = 148 * spread;
		const startPoint: Vec2 = { x: 0, y: 0 };
		const control1: Vec2 = {
			x: Math.cos(baseAngle - halfSpreadAngle) * controlRadius,
			y: Math.sin(baseAngle - halfSpreadAngle) * controlRadius,
		};
		const control2: Vec2 = {
			x: Math.cos(baseAngle + halfSpreadAngle) * controlRadius,
			y: Math.sin(baseAngle + halfSpreadAngle) * controlRadius,
		};
		const endPoint: Vec2 = {
			x: Math.cos(baseAngle) * 18,
			y: Math.sin(baseAngle) * 18,
		};
		const [red, green, blue] = palette[index % palette.length];
		floats.push(
			startPoint.x,
			startPoint.y,
			control1.x,
			control1.y,
			control2.x,
			control2.y,
			endPoint.x,
			endPoint.y,
			red,
			green,
			blue,
		);
	}
	return new Float32Array(floats);
}

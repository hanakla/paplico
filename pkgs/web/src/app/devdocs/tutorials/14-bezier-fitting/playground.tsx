"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type Vec2 = { x: number; y: number };

type CpuResult = {
	samplePoints: Vec2[];
	studentCurve: CubicBezier;
	expectedCurve: CubicBezier;
	maxErrorPx: number;
};

// lint-unused-ignore
export default function Playground() {
	const [halfWidth, setHalfWidth] = useState(11);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）で何十個もの点列をわずか数本の3次ベジェ曲線にまとめたら、GPU（ステップ2）へは折れ線の全頂点を送る必要はありません。曲線1本につき4つの制御点（計8個の数字）だけをインスタンス配列で渡し、@vertex シェーダーの中でベジェ曲線の位置と法線（90°横の向き）を計算して滑らかなリボンを一気に展開します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="14-bezier-fitting-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={340}
					worldUnit={1}
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data) return;

						// Faint expected curve
						helpers.drawBezier(data.expectedCurve, {
							color: "rgb(42 157 143 / 0.28)",
							width: 5,
						});

						// Target sample points
						for (const point of data.samplePoints) {
							helpers.drawPoint(point, {
								color: "rgb(148 163 184 / 0.75)",
								radius: 3,
							});
						}

						const fitOk =
							typeof data.maxErrorPx === "number" &&
							Number.isFinite(data.maxErrorPx) &&
							data.maxErrorPx < 1.2;

						if (data.studentCurve?.p0 && data.studentCurve?.p3) {
							helpers.drawBezier(data.studentCurve, {
								color: fitOk ? "#2a9d8f" : "#3a86ff",
								width: 3,
								showHandles: true,
							});
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							fitOk
								? `合格！36個の点すべてに最大誤差 ${data.maxErrorPx.toFixed(2)} px でピタッと重なったよ！`
								: `現在の最大ズレ: ${Number.isFinite(data.maxErrorPx) ? data.maxErrorPx.toFixed(1) : "?"} px（TODO 1〜3 を埋めて 1 px 以下にしよう）`,
							{
								anchor: "center",
								color: fitOk ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="14-bezier-fitting-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={RIBBON_STRIP_VERTICES}
					vertexFormats={["float32x2"]}
					instances={TWO_FITTED_CURVES}
					instanceFormats={["float32x4", "float32x4"]}
					uniformParams={[halfWidth, 0, 0, 0]}
					resultLabel="GPU がたった2本のベジェ曲線データ（16個の数字）から直接広げた滑らかな波線！"
					controls={
						<div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									GPU で広げるリボンの半分の太さ (uniforms.params.x):{" "}
									{halfWidth} px
								</span>
								<input
									type="range"
									min="3"
									max="24"
									step="1"
									value={halfWidth}
									onChange={(e) => setHalfWidth(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): ズレの2乗の合計を最小にする1本の3次ベジェ曲線を求めよう！
// Paplico 本体の strokeFitting.ts (fitSingleCubic / generateBezier) と同じ最小二乗法です。

export type Vec2 = { x: number; y: number };
export type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

export function fitSingleCubic(
	points: Vec2[],
	progressList: number[],
	leftDir: Vec2,
	rightDir: Vec2,
): CubicBezier {
	const startPoint = points[0];
	const endPoint = points[points.length - 1];
	const chordLength = Math.hypot(
		endPoint.x - startPoint.x,
		endPoint.y - startPoint.y,
	);

	let sum11 = 0;
	let sum12 = 0;
	let sum22 = 0;
	let rhs1 = 0;
	let rhs2 = 0;

	for (let i = 0; i < points.length; i++) {
		const point = points[i];
		const t = progressList[i];
		const oneMinusT = 1 - t;

		// TODO 1: 3次ベジェ曲線の4つの重み weight0, weight1, weight2, weight3 を求めよう
		//   weight0 = (1-t)³, weight1 = 3*(1-t)²*t, weight2 = 3*(1-t)*t², weight3 = t³
		const weight0 = 0;
		const weight1 = 0;
		const weight2 = 0;
		const weight3 = 0;

		const basis1X = leftDir.x * weight1;
		const basis1Y = leftDir.y * weight1;
		const basis2X = rightDir.x * weight2;
		const basis2Y = rightDir.y * weight2;

		sum11 += basis1X * basis1X + basis1Y * basis1Y;
		sum12 += basis1X * basis2X + basis1Y * basis2Y;
		sum22 += basis2X * basis2X + basis2Y * basis2Y;

		// TODO 2: ハンドル長さが 0 のときの基準位置 (baseX, baseY) を引き算して、残りズレ (remainX, remainY) を求めよう
		const baseX =
			(weight0 + weight1) * startPoint.x + (weight2 + weight3) * endPoint.x;
		const baseY =
			(weight0 + weight1) * startPoint.y + (weight2 + weight3) * endPoint.y;
		const remainX = 0;
		const remainY = 0;

		rhs1 += basis1X * remainX + basis1Y * remainY;
		rhs2 += basis2X * remainX + basis2Y * remainY;
	}

	const denom = sum11 * sum22 - sum12 * sum12;
	let handleLen1 = chordLength / 3;
	let handleLen2 = chordLength / 3;

	if (Math.abs(denom) > 1e-9) {
		// TODO 3: 2×2 の連立方程式を加減法で解いて、最適な handleLen1 と handleLen2 を求めよう
		//   handleLen1 = (sum22 * rhs1 - sum12 * rhs2) / denom
		//   handleLen2 = (sum11 * rhs2 - sum12 * rhs1) / denom
		handleLen1 = chordLength / 3;
		handleLen2 = chordLength / 3;
	}

	return {
		p0: startPoint,
		p1: {
			x: startPoint.x + leftDir.x * handleLen1,
			y: startPoint.y + leftDir.y * handleLen1,
		},
		p2: {
			x: endPoint.x + rightDir.x * handleLen2,
			y: endPoint.y + rightDir.y * handleLen2,
		},
		p3: endPoint,
	};
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例
// Paplico 本体の strokeFitting.ts (fitSingleCubic / generateBezier) と同じ最小二乗法です。

export type Vec2 = { x: number; y: number };
export type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

export function fitSingleCubic(
	points: Vec2[],
	progressList: number[],
	leftDir: Vec2,
	rightDir: Vec2,
): CubicBezier {
	const startPoint = points[0];
	const endPoint = points[points.length - 1];
	const chordLength = Math.hypot(
		endPoint.x - startPoint.x,
		endPoint.y - startPoint.y,
	);

	let sum11 = 0;
	let sum12 = 0;
	let sum22 = 0;
	let rhs1 = 0;
	let rhs2 = 0;

	for (let i = 0; i < points.length; i++) {
		const point = points[i];
		const t = progressList[i];
		const oneMinusT = 1 - t;

		// TODO 1: 3次ベジェ曲線の4つの重み weight0, weight1, weight2, weight3 を求めよう
		//   weight0 = (1-t)³, weight1 = 3*(1-t)²*t, weight2 = 3*(1-t)*t², weight3 = t³
		const weight0 = oneMinusT * oneMinusT * oneMinusT;
		const weight1 = 3 * oneMinusT * oneMinusT * t;
		const weight2 = 3 * oneMinusT * t * t;
		const weight3 = t * t * t;

		const basis1X = leftDir.x * weight1;
		const basis1Y = leftDir.y * weight1;
		const basis2X = rightDir.x * weight2;
		const basis2Y = rightDir.y * weight2;

		sum11 += basis1X * basis1X + basis1Y * basis1Y;
		sum12 += basis1X * basis2X + basis1Y * basis2Y;
		sum22 += basis2X * basis2X + basis2Y * basis2Y;

		// TODO 2: ハンドル長さが 0 のときの基準位置 (baseX, baseY) を引き算して、残りズレ (remainX, remainY) を求めよう
		const baseX =
			(weight0 + weight1) * startPoint.x + (weight2 + weight3) * endPoint.x;
		const baseY =
			(weight0 + weight1) * startPoint.y + (weight2 + weight3) * endPoint.y;
		const remainX = point.x - baseX;
		const remainY = point.y - baseY;

		rhs1 += basis1X * remainX + basis1Y * remainY;
		rhs2 += basis2X * remainX + basis2Y * remainY;
	}

	const denom = sum11 * sum22 - sum12 * sum12;
	let handleLen1 = chordLength / 3;
	let handleLen2 = chordLength / 3;

	if (Math.abs(denom) > 1e-9) {
		// TODO 3: 2×2 の連立方程式を加減法で解いて、最適な handleLen1 と handleLen2 を求めよう
		handleLen1 = (sum22 * rhs1 - sum12 * rhs2) / denom;
		handleLen2 = (sum11 * rhs2 - sum12 * rhs1) / denom;
	}

	return {
		p0: startPoint,
		p1: {
			x: startPoint.x + leftDir.x * handleLen1,
			y: startPoint.y + leftDir.y * handleLen1,
		},
		p2: {
			x: endPoint.x + rightDir.x * handleLen2,
			y: endPoint.y + rightDir.y * handleLen2,
		},
		p3: endPoint,
	};
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof fitSingleCubic !== "function") {
			self.postMessage({ ok: false, error: "fitSingleCubic を export してね" });
			return;
		}
		const expectedCurve = {
			p0: { x: -175, y: -75 },
			p1: { x: -35, y: 145 },
			p2: { x: 40, y: -140 },
			p3: { x: 180, y: 75 },
		};
		const evalBez = (c, t) => {
			const mt = 1 - t;
			return {
				x: mt*mt*mt*c.p0.x + 3*mt*mt*t*c.p1.x + 3*mt*t*t*c.p2.x + t*t*t*c.p3.x,
				y: mt*mt*mt*c.p0.y + 3*mt*mt*t*c.p1.y + 3*mt*t*t*c.p2.y + t*t*t*c.p3.y,
			};
		};
		const samplePoints = [];
		const paramT = [];
		for (let i = 0; i < 36; i++) {
			const t = i / 35;
			paramT.push(t);
			samplePoints.push(evalBez(expectedCurve, t));
		}
		const norm = (x, y) => {
			const l = Math.hypot(x, y) || 1;
			return { x: x / l, y: y / l };
		};
		const leftDir = norm(
			expectedCurve.p1.x - expectedCurve.p0.x,
			expectedCurve.p1.y - expectedCurve.p0.y,
		);
		const rightDir = norm(
			expectedCurve.p2.x - expectedCurve.p3.x,
			expectedCurve.p2.y - expectedCurve.p3.y,
		);
		const studentCurve = fitSingleCubic(samplePoints, paramT, leftDir, rightDir);
		let maxErrorPx = 0;
		for (let i = 0; i < samplePoints.length; i++) {
			const onStudent = evalBez(studentCurve, paramT[i]);
			const err = Math.hypot(
				onStudent.x - samplePoints[i].x,
				onStudent.y - samplePoints[i].y,
			);
			if (err > maxErrorPx) maxErrorPx = err;
		}
		self.postMessage({
			ok: true,
			result: { samplePoints, studentCurve, expectedCurve, maxErrorPx },
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 圧縮された2本のベジェ曲線インスタンスから、滑らかな太い曲線を直接広げよう！
// tAndSide.x は曲線上の進み具合 t (0.0〜1.0)、tAndSide.y は左右の端 (-1.0 または +1.0)
// pointsA = (start.x, start.y, cp1.x, cp1.y)
// pointsB = (cp2.x, cp2.y, end.x, end.y)

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) progressT: f32,
	@location(1) curveIdx: f32,
};

@vertex
fn vs(
	@location(0) tAndSide: vec2f,
	@location(1) pointsA: vec4f,
	@location(2) pointsB: vec4f,
	@builtin(instance_index) instanceIndex: u32,
) -> VsOut {
	let t = tAndSide.x;
	let side = tAndSide.y;
	let baseHalfWidth = uniforms.params.x;

	let startPos = pointsA.xy;
	let controlPos1 = pointsA.zw;
	let controlPos2 = pointsB.xy;
	let endPos = pointsB.zw;

	let oneMinusT = 1.0 - t;
	let weight0 = oneMinusT * oneMinusT * oneMinusT;
	let weight1 = 3.0 * oneMinusT * oneMinusT * t;
	let weight2 = 3.0 * oneMinusT * t * t;
	let weight3 = t * t * t;

	// TODO 1: 4つの重みと制御点を掛け合わせて、曲線上の中心座標 curvePos を計算しよう
	let startPart = vec2f(0.0, 0.0);
	let endPart = vec2f(0.0, 0.0);
	let curvePos = startPart + endPart;

	// 曲線が進む向き tangent を求める
	let tangent =
		oneMinusT * oneMinusT * (controlPos1 - startPos) +
		2.0 * oneMinusT * t * (controlPos2 - controlPos1) +
		t * t * (endPos - controlPos2);
	let unitTangent = normalize(tangent + vec2f(1e-5, 0.0));

	// TODO 2: unitTangent を左へ90°回した法線 normalVec = (-y, x) を作り、side * localWidth だけ広げよう
	let localWidth = baseHalfWidth;
	let normalVec = vec2f(0.0, 1.0);
	let worldPos = curvePos;

	// TODO 3: 画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.progressT = t;
	out.curveIdx = f32(instanceIndex);
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let firstColor = vec3f(0.23, 0.53, 1.0);
	let secondColor = vec3f(0.16, 0.72, 0.62);
	let ribbonColor = mix(firstColor, secondColor, in.curveIdx);
	return vec4f(ribbonColor, 0.92);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) progressT: f32,
	@location(1) curveIdx: f32,
};

@vertex
fn vs(
	@location(0) tAndSide: vec2f,
	@location(1) pointsA: vec4f,
	@location(2) pointsB: vec4f,
	@builtin(instance_index) instanceIndex: u32,
) -> VsOut {
	let t = tAndSide.x;
	let side = tAndSide.y;
	let baseHalfWidth = uniforms.params.x;

	let startPos = pointsA.xy;
	let controlPos1 = pointsA.zw;
	let controlPos2 = pointsB.xy;
	let endPos = pointsB.zw;

	let oneMinusT = 1.0 - t;
	let weight0 = oneMinusT * oneMinusT * oneMinusT;
	let weight1 = 3.0 * oneMinusT * oneMinusT * t;
	let weight2 = 3.0 * oneMinusT * t * t;
	let weight3 = t * t * t;

	// TODO 1: 4つの重みと制御点を掛け合わせて、曲線上の中心座標 curvePos を計算しよう
	let startPart = weight0 * startPos + weight1 * controlPos1;
	let endPart = weight2 * controlPos2 + weight3 * endPos;
	let curvePos = startPart + endPart;

	// 曲線が進む向き tangent を求める
	let tangent =
		oneMinusT * oneMinusT * (controlPos1 - startPos) +
		2.0 * oneMinusT * t * (controlPos2 - controlPos1) +
		t * t * (endPos - controlPos2);
	let unitTangent = normalize(tangent + vec2f(1e-5, 0.0));

	// TODO 2: unitTangent を左へ90°回した法線 normalVec = (-y, x) を作り、side * localWidth だけ広げよう
	let localWidth = baseHalfWidth;
	let normalVec = vec2f(-unitTangent.y, unitTangent.x);
	let worldPos = curvePos + normalVec * (side * localWidth);

	// TODO 3: 画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.progressT = t;
	out.curveIdx = f32(instanceIndex);
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let firstColor = vec3f(0.23, 0.53, 1.0);
	let secondColor = vec3f(0.16, 0.72, 0.62);
	let ribbonColor = mix(firstColor, secondColor, in.curveIdx);
	return vec4f(ribbonColor, 0.92);
}
`;

const RIBBON_STRIP_VERTICES = createRibbonUnitGrid(32);

// Two smoothly chained cubic curves spanning (-200, -50) -> (0, 10) -> (200, 50)
const TWO_FITTED_CURVES = new Float32Array([
	// Curve 0: (-200, -55) -> (0, 0)
	-200, -55, -125, 115, -65, -95, 0, 0,
	// Curve 1: (0, 0) -> (200, 55)
	0, 0, 65, 95, 125, -115, 200, 55,
]);

function createRibbonUnitGrid(subdivisions: number): Float32Array {
	const floats: number[] = [];
	for (let step = 0; step < subdivisions; step++) {
		const t0 = step / subdivisions;
		const t1 = (step + 1) / subdivisions;
		floats.push(t0, -1, t0, 1, t1, -1);
		floats.push(t0, 1, t1, 1, t1, -1);
	}
	return new Float32Array(floats);
}

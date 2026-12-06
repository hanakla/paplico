"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CubicBezier, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuResult = {
	bottomCurve: [Vec2, Vec2, Vec2, Vec2];
	topCurve: [Vec2, Vec2, Vec2, Vec2];
	leftCurve: [Vec2, Vec2, Vec2, Vec2];
	rightCurve: [Vec2, Vec2, Vec2, Vec2];
	gridLines: Vec2[][];
	warpedStar: Vec2[];
	cornerCheckOk: boolean;
};

// lint-unused-ignore
export default function Playground() {
	const [falloffPower, setFalloffPower] = useState(1.4);
	const [smoothness, setSmoothness] = useState(900);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では (ratioU, ratioV) から変形後の位置を求める『順方向』のクーンズパッチを書きました。一方、画面のすべてのピクセルに自由なグラデーションを塗る GPU（ステップ2）の @compute シェーダーでは、各ピクセル (worldX, worldY) が主役になり、複数の色点までの距離から重みをいっせいに計算して色を溶け合わせます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="21-coons-patch-and-mesh"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="クーンズパッチで張った曲面メッシュとワープ変形"
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data?.bottomCurve) return;

						for (const line of data.gridLines ?? []) {
							helpers.drawPath(line, {
								color: "rgb(56 189 248 / 0.45)",
								width: 1.3,
							});
						}

						if (data.warpedStar && data.warpedStar.length > 2) {
							helpers.drawPath(data.warpedStar, {
								closed: true,
								color: "#facc15",
								fill: "rgb(250 204 21 / 0.28)",
								width: 2.2,
							});
						}

						helpers.drawBezier(tupleToBezier(data.bottomCurve), {
							color: "#60a5fa",
							width: 2.5,
						});
						helpers.drawBezier(tupleToBezier(data.topCurve), {
							color: "#60a5fa",
							width: 2.5,
						});
						helpers.drawBezier(tupleToBezier(data.leftCurve), {
							color: "#f472b6",
							width: 2.5,
						});
						helpers.drawBezier(tupleToBezier(data.rightCurve), {
							color: "#f472b6",
							width: 2.5,
						});

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.cornerCheckOk
								? "大成功！ 4本の曲線にぴったり張り付くクーンズパッチが完成しました！"
								: "4つのカドと辺に網目がぴったり重なるように計算してみよう",
							{
								anchor: "center",
								color: data.cornerCheckOk ? "#34d399" : "#94a3b8",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="21-coons-patch-and-mesh-gpu"
					mode="compute"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					storageFloats={GRADIENT_STOPS_BUFFER}
					uniformParams={[4, falloffPower, smoothness, 0]}
					initialPointer={{ x: 40, y: 20 }}
					resultLabel="GPU @compute のフリーグラデーション（マウスを動かすと1つ目の色点がついてくるよ！）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									境界のくっきり度 (falloffPower): {falloffPower.toFixed(1)}
								</span>
								<input
									type="range"
									min="0.7"
									max="2.6"
									step="0.1"
									value={falloffPower}
									onChange={(event) =>
										setFalloffPower(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>中心のなめらかさ (smoothness): {smoothness}</span>
								<input
									type="range"
									min="200"
									max="3000"
									step="100"
									value={smoothness}
									onChange={(event) =>
										setSmoothness(Number(event.target.value))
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

function tupleToBezier(tuple: [Vec2, Vec2, Vec2, Vec2]): CubicBezier {
	return {
		p0: tuple[0],
		p1: tuple[1],
		p2: tuple[2],
		p3: tuple[3],
	};
}

// Each stop uses 8 floats: [posX, posY, 0, 0, red, green, blue, 1]
const GRADIENT_STOPS_BUFFER = new Float32Array([
	// Stop 0 (position overridden by mouse pointer in shader): vivid pink
	40, 20, 0, 0, 0.98, 0.32, 0.62, 1,
	// Stop 1: sky cyan
	-150, 95, 0, 0, 0.18, 0.78, 0.98, 1,
	// Stop 2: warm amber
	155, 85, 0, 0, 1.0, 0.72, 0.18, 1,
	// Stop 3: deep violet-blue
	-20, -115, 0, 0, 0.38, 0.32, 0.96, 1,
]);

const CPU_STARTER = `// ステップ1 (CPU): 4本のベジェ曲線からクーンズパッチ上の点 (ratioU, ratioV) を求めよう！

type Point = { x: number; y: number };
type CubicCurve = [Point, Point, Point, Point];

export function coonsPatchPoint(
	bottomCurve: CubicCurve,
	topCurve: CubicCurve,
	leftCurve: CubicCurve,
	rightCurve: CubicCurve,
	ratioU: number,
	ratioV: number,
): Point {
	// 4つのカドの座標を取り出しておく
	const cornerBottomLeft = bottomCurve[0];
	const cornerBottomRight = bottomCurve[3];
	const cornerTopLeft = topCurve[0];
	const cornerTopRight = topCurve[3];

	// TODO 1: 下の曲線と上の曲線の ratioU 地点を求めて、縦に ratioV でつなごう！
	//   lerpPoint(bottomPoint, topPoint, ratioV) に書き換えよう
	const bottomPoint = evalCubic(bottomCurve, ratioU);
	const topPoint = evalCubic(topCurve, ratioU);
	const ruledVertical = bottomPoint;

	// TODO 2: 左の曲線と右の曲線の ratioV 地点を求めて、横に ratioU でつなごう！
	//   lerpPoint(leftPoint, rightPoint, ratioU) に書き換えよう
	const leftPoint = evalCubic(leftCurve, ratioV);
	const rightPoint = evalCubic(rightCurve, ratioV);
	const ruledHorizontal = leftPoint;

	// TODO 3: 4つのカドを「横 ratioU → 縦 ratioV」の2回わけでつなごう！
	//   lerpPoint(bottomLinear, topLinear, ratioV) に書き換えよう
	const bottomLinear = lerpPoint(cornerBottomLeft, cornerBottomRight, ratioU);
	const topLinear = lerpPoint(cornerTopLeft, cornerTopRight, ratioU);
	const cornerBilinear = bottomLinear;

	// TODO 4: 「縦つなぎ + 横つなぎ - 4隅の2回わけ」を計算して返そう！
	const resultX = 0;
	const resultY = 0;

	return { x: resultX, y: resultY };
}

// 2点 pointA, pointB を割合 ratio (0〜1) で分けるヘルパー
function lerpPoint(pointA: Point, pointB: Point, ratio: number): Point {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

// 3次ベジェ曲線 curve 上の割合 t (0〜1) の点を返すヘルパー
function evalCubic(curve: CubicCurve, t: number): Point {
	const oneMinusT = 1 - t;
	const weight0 = oneMinusT * oneMinusT * oneMinusT;
	const weight1 = 3 * oneMinusT * oneMinusT * t;
	const weight2 = 3 * oneMinusT * t * t;
	const weight3 = t * t * t;
	return {
		x:
			weight0 * curve[0].x +
			weight1 * curve[1].x +
			weight2 * curve[2].x +
			weight3 * curve[3].x,
		y:
			weight0 * curve[0].y +
			weight1 * curve[1].y +
			weight2 * curve[2].y +
			weight3 * curve[3].y,
	};
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };
type CubicCurve = [Point, Point, Point, Point];

export function coonsPatchPoint(
	bottomCurve: CubicCurve,
	topCurve: CubicCurve,
	leftCurve: CubicCurve,
	rightCurve: CubicCurve,
	ratioU: number,
	ratioV: number,
): Point {
	// 4つのカドの座標を取り出しておく
	const cornerBottomLeft = bottomCurve[0];
	const cornerBottomRight = bottomCurve[3];
	const cornerTopLeft = topCurve[0];
	const cornerTopRight = topCurve[3];

	// 1. 下の曲線と上の曲線の ratioU 地点を求めて、縦に ratioV でつなぐ
	const bottomPoint = evalCubic(bottomCurve, ratioU);
	const topPoint = evalCubic(topCurve, ratioU);
	const ruledVertical = lerpPoint(bottomPoint, topPoint, ratioV);

	// 2. 左の曲線と右の曲線の ratioV 地点を求めて、横に ratioU でつなぐ
	const leftPoint = evalCubic(leftCurve, ratioV);
	const rightPoint = evalCubic(rightCurve, ratioV);
	const ruledHorizontal = lerpPoint(leftPoint, rightPoint, ratioU);

	// 3. 4つのカドを「横 ratioU → 縦 ratioV」の2回わけでつなぐ
	const bottomLinear = lerpPoint(cornerBottomLeft, cornerBottomRight, ratioU);
	const topLinear = lerpPoint(cornerTopLeft, cornerTopRight, ratioU);
	const cornerBilinear = lerpPoint(bottomLinear, topLinear, ratioV);

	// 4. 「縦つなぎ + 横つなぎ - 4隅の2回わけ」を計算して返す
	const resultX = ruledVertical.x + ruledHorizontal.x - cornerBilinear.x;
	const resultY = ruledVertical.y + ruledHorizontal.y - cornerBilinear.y;

	return { x: resultX, y: resultY };
}

// 2点 pointA, pointB を割合 ratio (0〜1) で分けるヘルパー
function lerpPoint(pointA: Point, pointB: Point, ratio: number): Point {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

// 3次ベジェ曲線 curve 上の割合 t (0〜1) の点を返すヘルパー
function evalCubic(curve: CubicCurve, t: number): Point {
	const oneMinusT = 1 - t;
	const weight0 = oneMinusT * oneMinusT * oneMinusT;
	const weight1 = 3 * oneMinusT * oneMinusT * t;
	const weight2 = 3 * oneMinusT * t * t;
	const weight3 = t * t * t;
	return {
		x:
			weight0 * curve[0].x +
			weight1 * curve[1].x +
			weight2 * curve[2].x +
			weight3 * curve[3].x,
		y:
			weight0 * curve[0].y +
			weight1 * curve[1].y +
			weight2 * curve[2].y +
			weight3 * curve[3].y,
	};
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof coonsPatchPoint !== "function") {
			self.postMessage({ ok: false, error: "coonsPatchPoint 関数を export してね" });
			return;
		}
		const bottomCurve = [
			{ x: -165, y: -100 },
			{ x: -55, y: -55 },
			{ x: 55, y: -155 },
			{ x: 165, y: -95 },
		];
		const topCurve = [
			{ x: -150, y: 95 },
			{ x: -50, y: 155 },
			{ x: 60, y: 55 },
			{ x: 160, y: 110 },
		];
		const leftCurve = [
			{ x: -165, y: -100 },
			{ x: -205, y: -30 },
			{ x: -115, y: 35 },
			{ x: -150, y: 95 },
		];
		const rightCurve = [
			{ x: 165, y: -95 },
			{ x: 125, y: -25 },
			{ x: 215, y: 40 },
			{ x: 160, y: 110 },
		];

		const gridLines = [];
		const divisions = 8;
		const samples = 24;
		for (let i = 1; i < divisions; i++) {
			const fixed = i / divisions;
			const verticalLine = [];
			const horizontalLine = [];
			for (let s = 0; s <= samples; s++) {
				const t = s / samples;
				verticalLine.push(coonsPatchPoint(bottomCurve, topCurve, leftCurve, rightCurve, fixed, t));
				horizontalLine.push(coonsPatchPoint(bottomCurve, topCurve, leftCurve, rightCurve, t, fixed));
			}
			gridLines.push(verticalLine, horizontalLine);
		}

		const warpedStar = [];
		for (let i = 0; i < 10; i++) {
			const radius = i % 2 === 0 ? 0.34 : 0.15;
			const angle = (Math.PI * i) / 5 + Math.PI / 2;
			const ratioU = 0.5 + radius * Math.cos(angle);
			const ratioV = 0.5 + radius * Math.sin(angle);
			warpedStar.push(coonsPatchPoint(bottomCurve, topCurve, leftCurve, rightCurve, ratioU, ratioV));
		}

		const testMidTop = coonsPatchPoint(bottomCurve, topCurve, leftCurve, rightCurve, 0.5, 1.0);
		const expectedMidTop = {
			x: 0.125 * topCurve[0].x + 0.375 * topCurve[1].x + 0.375 * topCurve[2].x + 0.125 * topCurve[3].x,
			y: 0.125 * topCurve[0].y + 0.375 * topCurve[1].y + 0.375 * topCurve[2].y + 0.125 * topCurve[3].y,
		};
		const cornerCheckOk =
			Math.hypot(testMidTop.x - expectedMidTop.x, testMidTop.y - expectedMidTop.y) < 1.0;

		self.postMessage({
			ok: true,
			result: {
				bottomCurve,
				topCurve,
				leftCurve,
				rightCurve,
				gridLines,
				warpedStar,
				cornerCheckOk,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU @compute): 4つの色点からの距離に応じた重みで、フリーグラデーションを描こう！
// 0番目の色点はマウスカーソル (uniforms.pointer) に追従します。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};

struct ColorStop {
	posAndPad: vec4f,
	color: vec4f,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> stops: array<ColorStop>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) globalId: vec3u) {
	let texWidth = u32(uniforms.resolution.x);
	let texHeight = u32(uniforms.resolution.y);
	if (globalId.x >= texWidth || globalId.y >= texHeight) {
		return;
	}

	let pixelWorld = vec2f(
		f32(globalId.x) + 0.5 - uniforms.resolution.x * 0.5,
		uniforms.resolution.y * 0.5 - (f32(globalId.y) + 0.5),
	);

	let stopCount = u32(uniforms.params.x);
	let falloffPower = uniforms.params.y;
	let smoothness = uniforms.params.z;

	var weightedColorSum = vec3f(0.0, 0.0, 0.0);
	var weightSum = 0.0;
	var minStopDistance = 1e9;

	for (var stopIndex = 0u; stopIndex < stopCount; stopIndex++) {
		let stopData = stops[stopIndex];
		let stopPos = select(stopData.posAndPad.xy, uniforms.pointer, stopIndex == 0u);
		let stopColor = stopData.color.rgb;

		let diff = pixelWorld - stopPos;
		minStopDistance = min(minStopDistance, length(diff));

		// TODO 1: ピクセルから色点までの距離の2乗 distSq を求めよう（dot(diff, diff) が使えるよ）
		let distSq = 0.0;

		// TODO 2: 近い色点ほど大きくなる重み weight = 1.0 / pow(distSq + smoothness, falloffPower) を計算しよう
		let weight = 0.0;

		// TODO 3: stopColor * weight を weightedColorSum に足し、weight を weightSum に足そう
		weightedColorSum += vec3f(0.0, 0.0, 0.0);
		weightSum += 0.0;
	}

	// TODO 4: 色の合計 weightedColorSum を重みの合計 max(weightSum, 1e-5) で割ろう！
	let blendedColor = vec3f(0.08, 0.09, 0.12);

	// 色点の場所がわかりやすいように小さな白いリングを重ねる
	let ringMask = smoothstep(7.5, 5.5, minStopDistance) * smoothstep(2.5, 4.5, minStopDistance);
	let finalColor = mix(blendedColor, vec3f(1.0, 1.0, 1.0), ringMask * 0.85);
	textureStore(outputTex, vec2i(globalId.xy), vec4f(finalColor, 1.0));
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU @compute): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};

struct ColorStop {
	posAndPad: vec4f,
	color: vec4f,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> stops: array<ColorStop>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) globalId: vec3u) {
	let texWidth = u32(uniforms.resolution.x);
	let texHeight = u32(uniforms.resolution.y);
	if (globalId.x >= texWidth || globalId.y >= texHeight) {
		return;
	}

	let pixelWorld = vec2f(
		f32(globalId.x) + 0.5 - uniforms.resolution.x * 0.5,
		uniforms.resolution.y * 0.5 - (f32(globalId.y) + 0.5),
	);

	let stopCount = u32(uniforms.params.x);
	let falloffPower = uniforms.params.y;
	let smoothness = uniforms.params.z;

	var weightedColorSum = vec3f(0.0, 0.0, 0.0);
	var weightSum = 0.0;
	var minStopDistance = 1e9;

	for (var stopIndex = 0u; stopIndex < stopCount; stopIndex++) {
		let stopData = stops[stopIndex];
		let stopPos = select(stopData.posAndPad.xy, uniforms.pointer, stopIndex == 0u);
		let stopColor = stopData.color.rgb;

		let diff = pixelWorld - stopPos;
		minStopDistance = min(minStopDistance, length(diff));

		// 1. ピクセルから色点までの距離の2乗を求める
		let distSq = dot(diff, diff);

		// 2. 近い色点ほど大きくなる重みを計算する
		let weight = 1.0 / pow(distSq + smoothness, falloffPower);

		// 3. 重み付きの色と、重みの合計をそれぞれ足し合わせる
		weightedColorSum += stopColor * weight;
		weightSum += weight;
	}

	// 4. 色の合計を重みの合計で割って、なめらかに混ざった色を出す
	let blendedColor = weightedColorSum / max(weightSum, 1e-5);

	// 色点の場所がわかりやすいように小さな白いリングを重ねる
	let ringMask = smoothstep(7.5, 5.5, minStopDistance) * smoothstep(2.5, 4.5, minStopDistance);
	let finalColor = mix(blendedColor, vec3f(1.0, 1.0, 1.0), ringMask * 0.85);
	textureStore(outputTex, vec2i(globalId.xy), vec4f(finalColor, 1.0));
}
`;

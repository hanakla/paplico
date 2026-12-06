"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Vec2 = { x: number; y: number };

type CpuResult = {
	corners: [Vec2, Vec2, Vec2, Vec2];
	studentWeights: [number, number, number, number];
	expectedWeights: [number, number, number, number];
};

// lint-unused-ignore
export default function Playground() {
	const [topWidthRatio, setTopWidthRatio] = useState(0.38);
	const [topSkewX, setTopSkewX] = useState(18);

	const quadVertices = useMemo(
		() => buildProjectiveQuadVertices(topWidthRatio, topSkewX),
		[topWidthRatio, topSkewX],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）で求めた4つのカドの重み q を頂点データに添えて GPU に渡します。GPU の @vertex（ステップ2前半）では UV に重みを掛けた uvTimesQ と重み weightQ を出力し、三角形の中で比例配分させたあと、@fragment（ステップ2後半）でピクセルごとに uvTimesQ / weightQ と割り算することで、対角線の折れ目を完全に消します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="12-perspective-warp-cpu"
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

						const { corners, studentWeights, expectedWeights } = data;
						const validWeights =
							Array.isArray(studentWeights) &&
							studentWeights.length === 4 &&
							studentWeights.every(
								(val) =>
									typeof val === "number" && Number.isFinite(val) && val > 0,
							);
						const safeWeights: [number, number, number, number] = validWeights
							? studentWeights
							: [1, 1, 1, 1];

						const matches =
							validWeights &&
							safeWeights.every(
								(val, idx) => Math.abs(val - expectedWeights[idx]) < 0.02,
							);

						// Draw checkerboard using student's weights
						const gridCount = 6;
						for (let step = 0; step <= gridCount; step++) {
							const ratio = step / gridCount;
							const vLine: Vec2[] = [];
							const hLine: Vec2[] = [];
							for (let k = 0; k <= 20; k++) {
								const t = k / 20;
								vLine.push(
									sampleQuadWithWeights(corners, safeWeights, ratio, t),
								);
								hLine.push(
									sampleQuadWithWeights(corners, safeWeights, t, ratio),
								);
							}
							helpers.drawPath(vLine, {
								color: matches
									? "rgb(42 157 143 / 0.75)"
									: "rgb(224 69 123 / 0.65)",
								width: step === 0 || step === gridCount ? 2.2 : 1.2,
							});
							helpers.drawPath(hLine, {
								color: matches
									? "rgb(42 157 143 / 0.75)"
									: "rgb(224 69 123 / 0.65)",
								width: step === 0 || step === gridCount ? 2.2 : 1.2,
							});
						}

						// Draw diagonals and corner weight labels
						helpers.drawLine(corners[0], corners[2], {
							color: "rgb(244 162 97 / 0.6)",
							dash: [4, 4],
						});
						helpers.drawLine(corners[1], corners[3], {
							color: "rgb(244 162 97 / 0.6)",
							dash: [4, 4],
						});
						const cornerNames = ["左上", "右上", "右下", "左下"];
						for (let i = 0; i < 4; i++) {
							helpers.drawPoint(corners[i], {
								color: "#3a86ff",
								radius: 5,
								label: `${cornerNames[i]} q=${safeWeights[i].toFixed(2)}`,
							});
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							matches
								? "合格！対角線の比から4つの奥行き重み q が正しく計算できたよ！"
								: "対角線の交わる割合 ratio1, ratio2 から4つの重みを計算しよう",
							{
								anchor: "center",
								color: matches ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="12-perspective-warp-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={quadVertices}
					vertexFormats={["float32x2", "float32x2", "float32"]}
					resultLabel="最初は対角線で模様が折れ曲がっています。TODO 1〜3 を書いて折れ目を消そう！"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									上辺のすぼまり具合: {Math.round(topWidthRatio * 100)}%
								</span>
								<input
									type="range"
									min="0.22"
									max="1.0"
									step="0.02"
									value={topWidthRatio}
									onChange={(e) => setTopWidthRatio(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>上辺の横ずれ: {topSkewX} px</span>
								<input
									type="range"
									min="-70"
									max="70"
									step="5"
									value={topSkewX}
									onChange={(e) => setTopSkewX(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 4つのカドの位置から、対角線の比を使って奥行きの重み q を求めよう！
// Paplico 本体の computeQuadProjectiveWeights (quadProjection.ts) と同じ計算です。

export type Vec2 = { x: number; y: number };

function cross2D(
	firstX: number,
	firstY: number,
	secondX: number,
	secondY: number,
): number {
	return firstX * secondY - firstY * secondX;
}

export function computeQuadWeights(
	corners: [Vec2, Vec2, Vec2, Vec2],
): [number, number, number, number] {
	const [topLeft, topRight, bottomRight, bottomLeft] = corners;

	// TODO 1: 2本の対角線の向きベクトルを求めよう
	//   diag1: topLeft から bottomRight へ (bottomRight - topLeft)
	//   diag2: topRight から bottomLeft へ (bottomLeft - topRight)
	const diag1X = 0;
	const diag1Y = 0;
	const diag2X = 0;
	const diag2Y = 0;

	// TODO 2: 上の辺 (topRight - topLeft) と cross2D を使って、対角線が交わる割合 ratio1, ratio2 を求めよう
	const topEdgeX = topRight.x - topLeft.x;
	const topEdgeY = topRight.y - topLeft.y;
	const denom = cross2D(diag1X, diag1Y, diag2X, diag2Y);
	if (Math.abs(denom) < 1e-9) {
		return [1, 1, 1, 1];
	}
	const ratio1 = 0.5;
	const ratio2 = 0.5;

	if (ratio1 <= 1e-4 || ratio1 >= 0.9999 || ratio2 <= 1e-4 || ratio2 >= 0.9999) {
		return [1, 1, 1, 1];
	}

	// TODO 3: 4つのカドの重み（割合の逆数）を計算して返そう
	//   左上: 1 / (1 - ratio1)、右上: 1 / (1 - ratio2)
	//   右下: 1 / ratio1、      左下: 1 / ratio2
	const weightTopLeft = 1;
	const weightTopRight = 1;
	const weightBottomRight = 1;
	const weightBottomLeft = 1;

	return [
		weightTopLeft,
		weightTopRight,
		weightBottomRight,
		weightBottomLeft,
	];
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例
// Paplico 本体の computeQuadProjectiveWeights (quadProjection.ts) と同じ計算です。

export type Vec2 = { x: number; y: number };

function cross2D(
	firstX: number,
	firstY: number,
	secondX: number,
	secondY: number,
): number {
	return firstX * secondY - firstY * secondX;
}

export function computeQuadWeights(
	corners: [Vec2, Vec2, Vec2, Vec2],
): [number, number, number, number] {
	const [topLeft, topRight, bottomRight, bottomLeft] = corners;

	// TODO 1: 2本の対角線の向きベクトルを求めよう
	//   diag1: topLeft から bottomRight へ (bottomRight - topLeft)
	//   diag2: topRight から bottomLeft へ (bottomLeft - topRight)
	const diag1X = bottomRight.x - topLeft.x;
	const diag1Y = bottomRight.y - topLeft.y;
	const diag2X = bottomLeft.x - topRight.x;
	const diag2Y = bottomLeft.y - topRight.y;

	// TODO 2: 上の辺 (topRight - topLeft) と cross2D を使って、対角線が交わる割合 ratio1, ratio2 を求めよう
	const topEdgeX = topRight.x - topLeft.x;
	const topEdgeY = topRight.y - topLeft.y;
	const denom = cross2D(diag1X, diag1Y, diag2X, diag2Y);
	if (Math.abs(denom) < 1e-9) {
		return [1, 1, 1, 1];
	}
	const ratio1 = cross2D(topEdgeX, topEdgeY, diag2X, diag2Y) / denom;
	const ratio2 = cross2D(topEdgeX, topEdgeY, diag1X, diag1Y) / denom;

	if (ratio1 <= 1e-4 || ratio1 >= 0.9999 || ratio2 <= 1e-4 || ratio2 >= 0.9999) {
		return [1, 1, 1, 1];
	}

	// TODO 3: 4つのカドの重み（割合の逆数）を計算して返そう
	//   左上: 1 / (1 - ratio1)、右上: 1 / (1 - ratio2)
	//   右下: 1 / ratio1、      左下: 1 / ratio2
	const weightTopLeft = 1 / (1 - ratio1);
	const weightTopRight = 1 / (1 - ratio2);
	const weightBottomRight = 1 / ratio1;
	const weightBottomLeft = 1 / ratio2;

	return [
		weightTopLeft,
		weightTopRight,
		weightBottomRight,
		weightBottomLeft,
	];
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof computeQuadWeights !== "function") {
			self.postMessage({ ok: false, error: "computeQuadWeights を export してね" });
			return;
		}
		const corners = [
			{ x: -62, y: 92 },
			{ x: 78, y: 86 },
			{ x: 165, y: -96 },
			{ x: -165, y: -96 },
		];
		const [tl, tr, br, bl] = corners;
		const d1x = br.x - tl.x;
		const d1y = br.y - tl.y;
		const d2x = bl.x - tr.x;
		const d2y = bl.y - tr.y;
		const ox = tr.x - tl.x;
		const oy = tr.y - tl.y;
		const det = d1x * d2y - d1y * d2x;
		const r1 = (ox * d2y - oy * d2x) / det;
		const r2 = (ox * d1y - oy * d1x) / det;
		const expectedWeights = [1 / (1 - r1), 1 / (1 - r2), 1 / r1, 1 / r2];
		const studentWeights = computeQuadWeights(corners);
		self.postMessage({
			ok: true,
			result: { corners, studentWeights, expectedWeights },
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): @vertex で重み q を掛け、@fragment で q で割って対角線の折れ目を消そう！
// いまは重みを使っていないため、対角線のところで市松模様と白い輪がカクッと折れています。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) uvTimesQ: vec2f,
	@location(1) weightQ: f32,
};

@vertex
fn vs(
	@location(0) worldPos: vec2f,
	@location(1) cornerUv: vec2f,
	@location(2) cornerWeightQ: f32,
) -> VsOut {
	// TODO 1: worldPos を画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	// TODO 2: cornerUv に cornerWeightQ を掛けた値と、cornerWeightQ 自体を出力しよう
	let weightedUv = cornerUv;
	let outWeightQ = 1.0;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.uvTimesQ = weightedUv;
	out.weightQ = outWeightQ;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 補間された in.uvTimesQ を in.weightQ で割って、正しい UV を取り出そう！
	let trueUv = in.uvTimesQ;

	// 8×8 の市松模様と、中心の白い輪を描く
	let gridCell = floor(trueUv * 8.0);
	let checker = (gridCell.x + gridCell.y) % 2.0;
	var baseColor = mix(
		vec3f(0.14, 0.22, 0.38),
		vec3f(0.26, 0.56, 0.98),
		abs(checker),
	);

	let distFromCenter = length(trueUv - vec2f(0.5, 0.5));
	let ringMask = smoothstep(0.03, 0.01, abs(distFromCenter - 0.30));
	baseColor = mix(baseColor, vec3f(0.98, 0.85, 0.42), ringMask);

	return vec4f(baseColor, 0.96);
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
	@location(0) uvTimesQ: vec2f,
	@location(1) weightQ: f32,
};

@vertex
fn vs(
	@location(0) worldPos: vec2f,
	@location(1) cornerUv: vec2f,
	@location(2) cornerWeightQ: f32,
) -> VsOut {
	// TODO 1: worldPos を画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	// TODO 2: cornerUv に cornerWeightQ を掛けた値と、cornerWeightQ 自体を出力しよう
	let weightedUv = cornerUv * cornerWeightQ;
	let outWeightQ = cornerWeightQ;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.uvTimesQ = weightedUv;
	out.weightQ = outWeightQ;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 補間された in.uvTimesQ を in.weightQ で割って、正しい UV を取り出そう！
	let trueUv = in.uvTimesQ / in.weightQ;

	// 8×8 の市松模様と、中心の白い輪を描く
	let gridCell = floor(trueUv * 8.0);
	let checker = (gridCell.x + gridCell.y) % 2.0;
	var baseColor = mix(
		vec3f(0.14, 0.22, 0.38),
		vec3f(0.26, 0.56, 0.98),
		abs(checker),
	);

	let distFromCenter = length(trueUv - vec2f(0.5, 0.5));
	let ringMask = smoothstep(0.03, 0.01, abs(distFromCenter - 0.30));
	baseColor = mix(baseColor, vec3f(0.98, 0.85, 0.42), ringMask);

	return vec4f(baseColor, 0.96);
}
`;

function buildProjectiveQuadVertices(
	topWidthRatio: number,
	topSkewX: number,
): Float32Array {
	const halfBottom = 175;
	const halfTop = halfBottom * topWidthRatio;
	const corners: [Vec2, Vec2, Vec2, Vec2] = [
		{ x: -halfTop + topSkewX, y: 105 },
		{ x: halfTop + topSkewX, y: 105 },
		{ x: halfBottom, y: -110 },
		{ x: -halfBottom, y: -110 },
	];
	const uvs: [Vec2, Vec2, Vec2, Vec2] = [
		{ x: 0, y: 0 },
		{ x: 1, y: 0 },
		{ x: 1, y: 1 },
		{ x: 0, y: 1 },
	];

	const [topLeft, topRight, bottomRight, bottomLeft] = corners;
	const diag1X = bottomRight.x - topLeft.x;
	const diag1Y = bottomRight.y - topLeft.y;
	const diag2X = bottomLeft.x - topRight.x;
	const diag2Y = bottomLeft.y - topRight.y;
	const topEdgeX = topRight.x - topLeft.x;
	const topEdgeY = topRight.y - topLeft.y;
	const denom = diag1X * diag2Y - diag1Y * diag2X;
	const ratio1 = (topEdgeX * diag2Y - topEdgeY * diag2X) / denom;
	const ratio2 = (topEdgeX * diag1Y - topEdgeY * diag1X) / denom;
	const weights = [1 / (1 - ratio1), 1 / (1 - ratio2), 1 / ratio1, 1 / ratio2];

	// Same 6-vertex corner order as quadProjection.wgsl.ts: 0, 1, 3, 3, 1, 2
	const triangleIndices = [0, 1, 3, 3, 1, 2];
	const floats: number[] = [];
	for (const cornerIdx of triangleIndices) {
		floats.push(
			corners[cornerIdx].x,
			corners[cornerIdx].y,
			uvs[cornerIdx].x,
			uvs[cornerIdx].y,
			weights[cornerIdx],
		);
	}
	return new Float32Array(floats);
}

function sampleQuadWithWeights(
	corners: [Vec2, Vec2, Vec2, Vec2],
	weights: [number, number, number, number],
	u: number,
	v: number,
): Vec2 {
	const inv0 = 1 / weights[0];
	const inv1 = 1 / weights[1];
	const inv2 = 1 / weights[2];
	const inv3 = 1 / weights[3];
	const f0 = (1 - u) * (1 - v) * inv0;
	const f1 = u * (1 - v) * inv1;
	const f2 = u * v * inv2;
	const f3 = (1 - u) * v * inv3;
	const sum = f0 + f1 + f2 + f3;
	return {
		x:
			(f0 * corners[0].x +
				f1 * corners[1].x +
				f2 * corners[2].x +
				f3 * corners[3].x) /
			sum,
		y:
			(f0 * corners[0].y +
				f1 * corners[1].y +
				f2 * corners[2].y +
				f3 * corners[3].y) /
			sum,
	};
}

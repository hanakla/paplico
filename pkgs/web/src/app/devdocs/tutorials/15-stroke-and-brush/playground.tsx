"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Vec2 = { x: number; y: number };

type CpuResult = {
	centerPoints: Vec2[];
	studentTriangles: [Vec2, Vec2, Vec2][];
	expectedTriangles: [Vec2, Vec2, Vec2][];
};

// lint-unused-ignore
export default function Playground() {
	const [hardness, setHardness] = useState(0.25);
	const [spacingRatio, setSpacingRatio] = useState(0.24);

	const brushDabInstances = useMemo(
		() => buildAirbrushDabInstances(hardness, spacingRatio),
		[hardness, spacingRatio],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU でシャープな図形線を描くとき（ステップ1）は、中心線の法線方向に左右へ広げて三角形の帯を作ります。一方、エアブラシや水彩のような表現豊かな手書きブラシ（ステップ2）では、曲線に沿ったスタンプの『中心座標・半径・硬さ』だけを配列にして GPU へ送り、@vertex で四角形を広げ、@fragment で中心からの距離に応じてふわっとぼかして重ね塗りします。"
			cpuContent={
				<AlgorithmRunner
					storageKey="15-stroke-and-brush-cpu"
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

						// Faint expected band
						for (const tri of data.expectedTriangles) {
							helpers.drawPath(tri, {
								closed: true,
								fill: "rgb(42 157 143 / 0.14)",
								color: "rgb(42 157 143 / 0.25)",
								width: 1,
							});
						}

						const meshOk = isMatchingTriangleMesh(
							data.studentTriangles,
							data.expectedTriangles,
						);

						if (Array.isArray(data.studentTriangles)) {
							for (const tri of data.studentTriangles) {
								if (Array.isArray(tri) && tri.length === 3) {
									helpers.drawPath(tri, {
										closed: true,
										fill: meshOk
											? "rgb(42 157 143 / 0.30)"
											: "rgb(58 134 255 / 0.26)",
										color: meshOk ? "#2a9d8f" : "#3a86ff",
										width: 1.3,
									});
								}
							}
						}

						// Center polyline
						helpers.drawPath(data.centerPoints, {
							color: "#f4a261",
							width: 2,
						});

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							meshOk
								? `合格！${data.studentTriangles.length} 枚の三角形で入り抜きのある滑らかな帯ができたよ！`
								: "法線 (normalX, normalY) を求めて左右の頂点を作り、2枚ずつの三角形に分けよう",
							{
								anchor: "center",
								color: meshOk ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="15-stroke-and-brush-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={DAB_QUAD_VERTICES}
					vertexFormats={["float32x2"]}
					instances={brushDabInstances}
					instanceFormats={["float32x4"]}
					resultLabel="GPU ブラシエンジン：スタンプの重ね塗りで描いたエアブラシ線！"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									ブラシの硬さ (hardness): {Math.round(hardness * 100)}%
								</span>
								<input
									type="range"
									min="0.05"
									max="0.95"
									step="0.05"
									value={hardness}
									onChange={(e) => setHardness(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>
									スタンプ間隔: 直径の {Math.round(spacingRatio * 100)}%
								</span>
								<input
									type="range"
									min="0.14"
									max="0.85"
									step="0.02"
									value={spacingRatio}
									onChange={(e) => setSpacingRatio(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 中心線と各地点の太さから、左右に広げた「三角形の帯」を作ろう！

export type Vec2 = { x: number; y: number };
export type Triangle = [Vec2, Vec2, Vec2];

export function expandVariableStroke(
	points: Vec2[],
	halfWidths: number[],
): Triangle[] {
	if (points.length < 2) return [];

	// 各線分の左向き90°法線 (segNormals) を計算する
	const segNormals: Vec2[] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const diffX = points[i + 1].x - points[i].x;
		const diffY = points[i + 1].y - points[i].y;
		const segmentLen = Math.hypot(diffX, diffY) || 1;
		const dirX = diffX / segmentLen;
		const dirY = diffY / segmentLen;

		// TODO 1: 進む向き (dirX, dirY) を反時計回りに90°回した法線 (-dirY, dirX) を入れよう
		const segNormalX = 0;
		const segNormalY = 0;
		segNormals.push({ x: segNormalX, y: segNormalY });
	}

	// 各頂点での法線（つなぎ目は前後の法線の平均）から、左右の縁の頂点を作る
	const leftPoints: Vec2[] = [];
	const rightPoints: Vec2[] = [];
	for (let i = 0; i < points.length; i++) {
		const prevNormal = segNormals[Math.max(0, i - 1)];
		const nextNormal = segNormals[Math.min(segNormals.length - 1, i)];
		const sumX = prevNormal.x + nextNormal.x;
		const sumY = prevNormal.y + nextNormal.y;
		const sumLen = Math.hypot(sumX, sumY) || 1;
		const normalX = sumX / sumLen;
		const normalY = sumY / sumLen;

		const point = points[i];
		const halfWidth = halfWidths[i] ?? 10;

		// TODO 2: point から法線方向に +halfWidth ずらした点と、-halfWidth ずらした点を追加しよう
		const leftX = point.x;
		const leftY = point.y;
		const rightX = point.x;
		const rightY = point.y;
		leftPoints.push({ x: leftX, y: leftY });
		rightPoints.push({ x: rightX, y: rightY });
	}

	// 隣り合う左右の4頂点を、2枚ずつの三角形に分ける
	const triangles: Triangle[] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const left0 = leftPoints[i];
		const right0 = rightPoints[i];
		const left1 = leftPoints[i + 1];
		const right1 = rightPoints[i + 1];

		// TODO 3: [left0, right0, left1] と [right0, right1, left1] の2枚の三角形を追加しよう
	}

	return triangles;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

export type Vec2 = { x: number; y: number };
export type Triangle = [Vec2, Vec2, Vec2];

export function expandVariableStroke(
	points: Vec2[],
	halfWidths: number[],
): Triangle[] {
	if (points.length < 2) return [];

	// 各線分の左向き90°法線 (segNormals) を計算する
	const segNormals: Vec2[] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const diffX = points[i + 1].x - points[i].x;
		const diffY = points[i + 1].y - points[i].y;
		const segmentLen = Math.hypot(diffX, diffY) || 1;
		const dirX = diffX / segmentLen;
		const dirY = diffY / segmentLen;

		// TODO 1: 進む向き (dirX, dirY) を反時計回りに90°回した法線 (-dirY, dirX) を入れよう
		const segNormalX = -dirY;
		const segNormalY = dirX;
		segNormals.push({ x: segNormalX, y: segNormalY });
	}

	// 各頂点での法線（つなぎ目は前後の法線の平均）から、左右の縁の頂点を作る
	const leftPoints: Vec2[] = [];
	const rightPoints: Vec2[] = [];
	for (let i = 0; i < points.length; i++) {
		const prevNormal = segNormals[Math.max(0, i - 1)];
		const nextNormal = segNormals[Math.min(segNormals.length - 1, i)];
		const sumX = prevNormal.x + nextNormal.x;
		const sumY = prevNormal.y + nextNormal.y;
		const sumLen = Math.hypot(sumX, sumY) || 1;
		const normalX = sumX / sumLen;
		const normalY = sumY / sumLen;

		const point = points[i];
		const halfWidth = halfWidths[i] ?? 10;

		// TODO 2: point から法線方向に +halfWidth ずらした点と、-halfWidth ずらした点を追加しよう
		const leftX = point.x + normalX * halfWidth;
		const leftY = point.y + normalY * halfWidth;
		const rightX = point.x - normalX * halfWidth;
		const rightY = point.y - normalY * halfWidth;
		leftPoints.push({ x: leftX, y: leftY });
		rightPoints.push({ x: rightX, y: rightY });
	}

	// 隣り合う左右の4頂点を、2枚ずつの三角形に分ける
	const triangles: Triangle[] = [];
	for (let i = 0; i < points.length - 1; i++) {
		const left0 = leftPoints[i];
		const right0 = rightPoints[i];
		const left1 = leftPoints[i + 1];
		const right1 = rightPoints[i + 1];

		// TODO 3: [left0, right0, left1] と [right0, right1, left1] の2枚の三角形を追加しよう
		triangles.push([left0, right0, left1]);
		triangles.push([right0, right1, left1]);
	}

	return triangles;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof expandVariableStroke !== "function") {
			self.postMessage({ ok: false, error: "expandVariableStroke を export してね" });
			return;
		}
		const centerPoints = [];
		const halfWidths = [];
		const total = 18;
		for (let i = 0; i < total; i++) {
			const t = i / (total - 1);
			centerPoints.push({
				x: -185 + t * 370,
				y: Math.sin(t * Math.PI * 2) * 70,
			});
			halfWidths.push(4 + 18 * Math.sin(t * Math.PI));
		}

		// Reference triangles
		const segN = [];
		for (let i = 0; i < centerPoints.length - 1; i++) {
			const dx = centerPoints[i + 1].x - centerPoints[i].x;
			const dy = centerPoints[i + 1].y - centerPoints[i].y;
			const l = Math.hypot(dx, dy) || 1;
			segN.push({ x: -dy / l, y: dx / l });
		}
		const lp = [];
		const rp = [];
		for (let i = 0; i < centerPoints.length; i++) {
			const pn = segN[Math.max(0, i - 1)];
			const nn = segN[Math.min(segN.length - 1, i)];
			const sx = pn.x + nn.x;
			const sy = pn.y + nn.y;
			const sl = Math.hypot(sx, sy) || 1;
			const nx = sx / sl;
			const ny = sy / sl;
			const hw = halfWidths[i];
			lp.push({ x: centerPoints[i].x + nx * hw, y: centerPoints[i].y + ny * hw });
			rp.push({ x: centerPoints[i].x - nx * hw, y: centerPoints[i].y - ny * hw });
		}
		const expectedTriangles = [];
		for (let i = 0; i < centerPoints.length - 1; i++) {
			expectedTriangles.push([lp[i], rp[i], lp[i + 1]]);
			expectedTriangles.push([rp[i], rp[i + 1], lp[i + 1]]);
		}

		const studentTriangles = expandVariableStroke(centerPoints, halfWidths);
		self.postMessage({
			ok: true,
			result: { centerPoints, studentTriangles, expectedTriangles },
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): スタンプの [中心x, 中心y, 半径, 硬さ] から、ふわっとぼけたエアブラシを描こう！
// Paplico のブラシシェーダー (brushDab.wgsl.ts) と同じ仕組みです。
//   dabData.xy : スタンプの中心座標 dabCenter
//   dabData.z  : スタンプの半径 dabRadius
//   dabData.w  : ブラシの硬さ dabHardness (0.05=ふわっと 〜 0.95=くっきり)

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) localCorner: vec2f,
	@location(1) hardness: f32,
};

@vertex
fn vs(
	@location(0) quadCorner: vec2f,
	@location(1) dabData: vec4f,
) -> VsOut {
	let dabCenter = dabData.xy;
	let dabRadius = dabData.z;
	let dabHardness = dabData.w;

	// TODO 1: dabCenter に (quadCorner * dabRadius) を足して worldPos を求めよう
	let worldPos = vec2f(0.0, 0.0);

	// TODO 2: 画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.localCorner = quadCorner;
	out.hardness = dabHardness;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 中心からの距離 distance と硬さ in.hardness から、端に向かって薄くなる falloff を作ろう
	//   1. distance = length(in.localCorner)
	//   2. falloff = 1.0 - smoothstep(innerEdge, 1.0, distance)
	let distance = 0.0;
	let innerEdge = in.hardness * 0.9;
	let falloff = 0.0;

	let brushColor = vec3f(0.24, 0.58, 1.0);
	let alpha = falloff * 0.36;
	return vec4f(brushColor, alpha);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例
// Paplico のブラシシェーダー (brushDab.wgsl.ts) と同じ仕組みです。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) localCorner: vec2f,
	@location(1) hardness: f32,
};

@vertex
fn vs(
	@location(0) quadCorner: vec2f,
	@location(1) dabData: vec4f,
) -> VsOut {
	let dabCenter = dabData.xy;
	let dabRadius = dabData.z;
	let dabHardness = dabData.w;

	// TODO 1: dabCenter に (quadCorner * dabRadius) を足して worldPos を求めよう
	let worldPos = dabCenter + quadCorner * dabRadius;

	// TODO 2: 画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.localCorner = quadCorner;
	out.hardness = dabHardness;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 中心からの距離 distance と硬さ in.hardness から、端に向かって薄くなる falloff を作ろう
	//   1. distance = length(in.localCorner)
	//   2. falloff = 1.0 - smoothstep(innerEdge, 1.0, distance)
	let distance = length(in.localCorner);
	let innerEdge = in.hardness * 0.9;
	let falloff = 1.0 - smoothstep(innerEdge, 1.0, distance);

	let brushColor = vec3f(0.24, 0.58, 1.0);
	let alpha = falloff * 0.36;
	return vec4f(brushColor, alpha);
}
`;

const DAB_QUAD_VERTICES = new Float32Array([
	-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
]);

function buildAirbrushDabInstances(
	hardness: number,
	spacingRatio: number,
): Float32Array {
	// Dense reference polyline along an S-curve
	const pathSamples: Vec2[] = [];
	const sampleCount = 120;
	for (let i = 0; i < sampleCount; i++) {
		const t = i / (sampleCount - 1);
		pathSamples.push({
			x: -195 + t * 390,
			y: Math.sin(t * Math.PI * 2.0) * 85,
		});
	}

	let totalLen = 0;
	for (let i = 1; i < pathSamples.length; i++) {
		totalLen += Math.hypot(
			pathSamples[i].x - pathSamples[i - 1].x,
			pathSamples[i].y - pathSamples[i - 1].y,
		);
	}

	const maxRadius = 26;
	const stepDist = Math.max(3.5, maxRadius * 2 * spacingRatio);
	const floats: number[] = [];
	let nextTarget = 0;
	let walked = 0;

	for (let i = 0; i < pathSamples.length - 1; i++) {
		const start = pathSamples[i];
		const end = pathSamples[i + 1];
		const segLen = Math.hypot(end.x - start.x, end.y - start.y);
		if (segLen < 1e-6) continue;

		while (nextTarget <= walked + segLen + 1e-6) {
			const localT = (nextTarget - walked) / segLen;
			const globalT = Math.min(1, nextTarget / totalLen);
			const pressureTaper = 0.25 + 0.75 * Math.sin(globalT * Math.PI);
			const radius = maxRadius * pressureTaper;
			floats.push(
				start.x + (end.x - start.x) * localT,
				start.y + (end.y - start.y) * localT,
				radius,
				hardness,
			);
			nextTarget += stepDist;
		}
		walked += segLen;
	}

	return new Float32Array(floats);
}

function isMatchingTriangleMesh(
	actual: [Vec2, Vec2, Vec2][],
	expected: [Vec2, Vec2, Vec2][],
): boolean {
	if (!Array.isArray(actual) || actual.length !== expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		const tri = actual[i];
		if (!Array.isArray(tri) || tri.length !== 3) return false;
		for (let v = 0; v < 3; v++) {
			const pt = tri[v];
			const exp = expected[i][v];
			if (!pt || typeof pt.x !== "number" || typeof pt.y !== "number") {
				return false;
			}
			if (Math.hypot(pt.x - exp.x, pt.y - exp.y) > 0.6) {
				return false;
			}
		}
	}
	return true;
}

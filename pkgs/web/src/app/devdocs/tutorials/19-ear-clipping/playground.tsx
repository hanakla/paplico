"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type CpuResult = {
	points: { x: number; y: number }[];
	indices: number[];
};

// lint-unused-ignore
export default function Playground() {
	const [angleDeg, setAngleDeg] = useState(0);
	const [scale, setScale] = useState(1.0);

	const angleRad = (angleDeg * Math.PI) / 180;

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）で耳切り法を実行して「何番と何番と何番の頂点で三角形を作るか」の番号リスト（indices）を作ったら、GPU（ステップ2）には頂点の座標リスト（vertices）を重複なしで1回だけ渡し、番号リストと一緒にインデックス描画（drawIndexed）します。回転や拡大縮小は GPU の @vertex シェーダーが全頂点をいっせいに計算します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="19-ear-clipping"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="CPU で耳切りした三角形メッシュ"
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data || !Array.isArray(data.points)) return;

						const indices = Array.isArray(data.indices) ? data.indices : [];
						const triangleCount = Math.floor(indices.length / 3);

						for (let triIdx = 0; triIdx < triangleCount; triIdx++) {
							const indexA = indices[triIdx * 3];
							const indexB = indices[triIdx * 3 + 1];
							const indexC = indices[triIdx * 3 + 2];
							const pointA = data.points[indexA];
							const pointB = data.points[indexB];
							const pointC = data.points[indexC];
							if (!pointA || !pointB || !pointC) continue;

							const colorPair = PALETTE[triIdx % PALETTE.length];
							helpers.drawPath([pointA, pointB, pointC], {
								closed: true,
								color: colorPair.stroke,
								fill: colorPair.fill,
								width: 1.8,
							});
						}

						helpers.drawPath(data.points, {
							closed: true,
							color: "#e2e8f0",
							width: 2,
						});

						for (let vertIdx = 0; vertIdx < data.points.length; vertIdx++) {
							helpers.drawPoint(data.points[vertIdx], {
								color: "#38bdf8",
								radius: 4.5,
								label: `${vertIdx}`,
							});
						}

						const expectedCount = data.points.length - 2;
						const isComplete = triangleCount === expectedCount;
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							isComplete
								? `大成功！ ${data.points.length} 角形が ${triangleCount} 個の三角形に分かれました！`
								: `いまの三角形の数: ${triangleCount} 個（目標は ${expectedCount} 個）`,
							{
								anchor: "center",
								color: isComplete ? "#34d399" : "#94a3b8",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="19-ear-clipping-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					vertices={CROWN_MESH.vertices}
					vertexFormats={["float32x2", "float32x3"]}
					indices={CROWN_MESH.indices}
					uniformParams={[angleRad, scale, 0, 0]}
					resultLabel="GPU のインデックス描画で塗った王冠（スライダーで回転・拡大縮小できるよ）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>回転角 (uniforms.params.x): {angleDeg}°</span>
								<input
									type="range"
									min="-180"
									max="180"
									step="5"
									value={angleDeg}
									onChange={(event) => setAngleDeg(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>拡大率 (uniforms.params.y): {scale.toFixed(1)} 倍</span>
								<input
									type="range"
									min="0.5"
									max="1.6"
									step="0.1"
									value={scale}
									onChange={(event) => setScale(Number(event.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const PALETTE = [
	{ stroke: "#3b82f6", fill: "rgb(59 130 246 / 0.28)" },
	{ stroke: "#10b981", fill: "rgb(16 185 129 / 0.28)" },
	{ stroke: "#f59e0b", fill: "rgb(245 158 11 / 0.28)" },
	{ stroke: "#ec4899", fill: "rgb(236 72 153 / 0.28)" },
	{ stroke: "#a855f7", fill: "rgb(168 85 247 / 0.28)" },
	{ stroke: "#06b6d4", fill: "rgb(6 182 212 / 0.28)" },
];

const CROWN_MESH = buildCrownIndexedMesh();

function buildCrownIndexedMesh(): {
	vertices: Float32Array;
	indices: Uint32Array;
} {
	const ring: { x: number; y: number; color: [number, number, number] }[] = [
		{ x: -155, y: -95, color: [0.22, 0.55, 0.98] },
		{ x: 155, y: -95, color: [0.22, 0.55, 0.98] },
		{ x: 185, y: 90, color: [0.98, 0.72, 0.22] },
		{ x: 70, y: 5, color: [0.95, 0.38, 0.58] },
		{ x: 0, y: 118, color: [1.0, 0.85, 0.28] },
		{ x: -70, y: 5, color: [0.95, 0.38, 0.58] },
		{ x: -185, y: 90, color: [0.98, 0.72, 0.22] },
	];

	const vertexFloats: number[] = [];
	for (const vertex of ring) {
		vertexFloats.push(
			vertex.x,
			vertex.y,
			vertex.color[0],
			vertex.color[1],
			vertex.color[2],
		);
	}

	// Pre-computed ear-clipped indices for the 7-vertex crown (7 - 2 = 5 triangles)
	const triangleIndices = new Uint32Array([
		0, 1, 2, 0, 2, 3, 3, 4, 5, 0, 3, 5, 5, 6, 0,
	]);

	return {
		vertices: new Float32Array(vertexFloats),
		indices: triangleIndices,
	};
}

const CPU_STARTER = `// ステップ1 (CPU): 耳切り法で凹多角形を三角形の番号リストに分けよう！

type Point = { x: number; y: number };

export function earClip(points: Point[]): number[] {
	const triangleIndices: number[] = [];
	// 残っている頂点の番号リスト [0, 1, 2, ...]（反時計回り）
	const remainingIndices = points.map((_, index) => index);

	let safetyGuard = 0;
	while (remainingIndices.length > 3 && safetyGuard < 200) {
		safetyGuard++;
		let earFound = false;

		for (let slot = 0; slot < remainingIndices.length; slot++) {
			const count = remainingIndices.length;
			const prevIndex = remainingIndices[(slot + count - 1) % count];
			const currIndex = remainingIndices[slot];
			const nextIndex = remainingIndices[(slot + 1) % count];

			const prevPoint = points[prevIndex];
			const currPoint = points[currIndex];
			const nextPoint = points[nextIndex];

			// TODO 1: 出っ張ったカドか調べよう！
			// isLeftTurn(prevPoint, currPoint, nextPoint) が false なら
			// へこんだカドなので continue で次の頂点へ進もう

			// TODO 2: 三角形の中に他の頂点が入り込んでいないか調べよう！
			// 下のループの中で、isPointInTriangle(points[otherIndex], prevPoint, currPoint, nextPoint)
			// が true になったら hasPointInside = true にして break しよう
			let hasPointInside = false;
			for (const otherIndex of remainingIndices) {
				if (
					otherIndex === prevIndex ||
					otherIndex === currIndex ||
					otherIndex === nextIndex
				) {
					continue;
				}
				// ここに内側判定を書こう
			}
			if (hasPointInside) {
				continue;
			}

			// TODO 3: 耳が見つかった！
			// 1. triangleIndices.push(prevIndex, currIndex, nextIndex) で三角形を記録する
			// 2. remainingIndices.splice(slot, 1) でいまの耳の頂点を取り除く
			// 3. earFound = true にして break で for ループを抜けよう
		}

		if (!earFound) {
			break;
		}
	}

	// 最後に残った3つの頂点で、最後の1枚の三角形を追加する
	if (remainingIndices.length === 3) {
		triangleIndices.push(
			remainingIndices[0],
			remainingIndices[1],
			remainingIndices[2],
		);
	}

	return triangleIndices;
}

// 3点が左回り（出っ張ったカド）なら true を返すヘルパー
function isLeftTurn(pointA: Point, pointB: Point, pointC: Point): boolean {
	const edge1X = pointB.x - pointA.x;
	const edge1Y = pointB.y - pointA.y;
	const edge2X = pointC.x - pointB.x;
	const edge2Y = pointC.y - pointB.y;
	return edge1X * edge2Y - edge1Y * edge2X > 1e-6;
}

// testPoint が三角形 (triA, triB, triC) の中または辺上にあれば true を返すヘルパー
function isPointInTriangle(
	testPoint: Point,
	triA: Point,
	triB: Point,
	triC: Point,
): boolean {
	const side1 =
		(triB.x - triA.x) * (testPoint.y - triA.y) -
		(triB.y - triA.y) * (testPoint.x - triA.x);
	const side2 =
		(triC.x - triB.x) * (testPoint.y - triB.y) -
		(triC.y - triB.y) * (testPoint.x - triB.x);
	const side3 =
		(triA.x - triC.x) * (testPoint.y - triC.y) -
		(triA.y - triC.y) * (testPoint.x - triC.x);
	return side1 >= -1e-6 && side2 >= -1e-6 && side3 >= -1e-6;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };

export function earClip(points: Point[]): number[] {
	const triangleIndices: number[] = [];
	// 残っている頂点の番号リスト [0, 1, 2, ...]（反時計回り）
	const remainingIndices = points.map((_, index) => index);

	let safetyGuard = 0;
	while (remainingIndices.length > 3 && safetyGuard < 200) {
		safetyGuard++;
		let earFound = false;

		for (let slot = 0; slot < remainingIndices.length; slot++) {
			const count = remainingIndices.length;
			const prevIndex = remainingIndices[(slot + count - 1) % count];
			const currIndex = remainingIndices[slot];
			const nextIndex = remainingIndices[(slot + 1) % count];

			const prevPoint = points[prevIndex];
			const currPoint = points[currIndex];
			const nextPoint = points[nextIndex];

			// 1. 出っ張ったカドか調べる
			if (!isLeftTurn(prevPoint, currPoint, nextPoint)) {
				continue;
			}

			// 2. 三角形の中に他の頂点が入り込んでいないか調べる
			let hasPointInside = false;
			for (const otherIndex of remainingIndices) {
				if (
					otherIndex === prevIndex ||
					otherIndex === currIndex ||
					otherIndex === nextIndex
				) {
					continue;
				}
				if (
					isPointInTriangle(
						points[otherIndex],
						prevPoint,
						currPoint,
						nextPoint,
					)
				) {
					hasPointInside = true;
					break;
				}
			}
			if (hasPointInside) {
				continue;
			}

			// 3. 耳を切り落として記録する
			triangleIndices.push(prevIndex, currIndex, nextIndex);
			remainingIndices.splice(slot, 1);
			earFound = true;
			break;
		}

		if (!earFound) {
			break;
		}
	}

	// 最後に残った3つの頂点で、最後の1枚の三角形を追加する
	if (remainingIndices.length === 3) {
		triangleIndices.push(
			remainingIndices[0],
			remainingIndices[1],
			remainingIndices[2],
		);
	}

	return triangleIndices;
}

// 3点が左回り（出っ張ったカド）なら true を返すヘルパー
function isLeftTurn(pointA: Point, pointB: Point, pointC: Point): boolean {
	const edge1X = pointB.x - pointA.x;
	const edge1Y = pointB.y - pointA.y;
	const edge2X = pointC.x - pointB.x;
	const edge2Y = pointC.y - pointB.y;
	return edge1X * edge2Y - edge1Y * edge2X > 1e-6;
}

// testPoint が三角形 (triA, triB, triC) の中または辺上にあれば true を返すヘルパー
function isPointInTriangle(
	testPoint: Point,
	triA: Point,
	triB: Point,
	triC: Point,
): boolean {
	const side1 =
		(triB.x - triA.x) * (testPoint.y - triA.y) -
		(triB.y - triA.y) * (testPoint.x - triA.x);
	const side2 =
		(triC.x - triB.x) * (testPoint.y - triB.y) -
		(triC.y - triB.y) * (testPoint.x - triB.x);
	const side3 =
		(triA.x - triC.x) * (testPoint.y - triC.y) -
		(triA.y - triC.y) * (testPoint.x - triC.x);
	return side1 >= -1e-6 && side2 >= -1e-6 && side3 >= -1e-6;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof earClip !== "function") {
			self.postMessage({ ok: false, error: "earClip 関数を export してね" });
			return;
		}
		const points = [
			{ x: -165, y: -95 },
			{ x: 0, y: -55 },
			{ x: 165, y: -95 },
			{ x: 185, y: 95 },
			{ x: 70, y: 10 },
			{ x: 0, y: 120 },
			{ x: -70, y: 10 },
			{ x: -185, y: 95 },
		];
		const indices = earClip(points);
		self.postMessage({ ok: true, result: { points, indices } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 耳切りで作った番号リスト (indices) を使って王冠を描こう！
// 7個の頂点座標と色だけが GPU に置かれていて、5枚の三角形が頂点を共有しています。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec3f,
};

@vertex
fn vs(
	@location(0) worldPos: vec2f,
	@location(1) vertexColor: vec3f,
) -> VertexOut {
	let angle = uniforms.params.x;
	let scale = uniforms.params.y;
	let cosAngle = cos(angle);
	let sinAngle = sin(angle);

	// TODO 1: worldPos を角度 angle だけ回転させよう！
	//   rotatedX = worldPos.x * cosAngle - worldPos.y * sinAngle
	//   rotatedY = worldPos.x * sinAngle + worldPos.y * cosAngle
	let rotatedX = 0.0;
	let rotatedY = 0.0;

	// TODO 2: 拡大率 scale をかけて、画面の半分の大きさ halfCanvas で割ろう！
	let scaledPos = vec2f(rotatedX, rotatedY) * scale;
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	var output: VertexOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
	output.color = vertexColor;
	return output;
}

@fragment
fn fs(input: VertexOut) -> @location(0) vec4f {
	return vec4f(input.color, 0.95);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec3f,
};

@vertex
fn vs(
	@location(0) worldPos: vec2f,
	@location(1) vertexColor: vec3f,
) -> VertexOut {
	let angle = uniforms.params.x;
	let scale = uniforms.params.y;
	let cosAngle = cos(angle);
	let sinAngle = sin(angle);

	// 1. worldPos を角度 angle だけ回転させる
	let rotatedX = worldPos.x * cosAngle - worldPos.y * sinAngle;
	let rotatedY = worldPos.x * sinAngle + worldPos.y * cosAngle;

	// 2. 拡大率 scale をかけて、画面の半分の大きさ halfCanvas で割る
	let scaledPos = vec2f(rotatedX, rotatedY) * scale;
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = scaledPos / halfCanvas;

	var output: VertexOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
	output.color = vertexColor;
	return output;
}

@fragment
fn fs(input: VertexOut) -> @location(0) vec4f {
	return vec4f(input.color, 0.95);
}
`;

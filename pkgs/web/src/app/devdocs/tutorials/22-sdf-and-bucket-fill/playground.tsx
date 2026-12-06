"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type ContourSegment = {
	start: Vec2;
	end: Vec2;
};

type CpuResult = {
	grid: number[][];
	cellSize: number;
	segments: ContourSegment[];
};

// lint-unused-ignore
export default function Playground() {
	const [outlineThickness, setOutlineThickness] = useState(14);
	const [contourSpacing, setContourSpacing] = useState(18);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では 0/1 のマス目データから隣り合う 2×2 マスを見て輪郭の折れ線を取り出しました。一方 GPU（ステップ2）では、輪郭までの最短距離（距離マップ / SDF）を使って『距離が outlineThickness 以下ならステッカーのふちどり色！』と全ピクセル同時に判定するため、図形が動いたり合体したりしても一瞬で均一な太さのアウトラインが描けます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="22-sdf-and-bucket-fill"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="マーチングスクエア法で取り出したなめらかな輪郭線"
					render={(result, helpers) => {
						const data = result as CpuResult | null;
						if (!data || !Array.isArray(data.grid)) return;

						const rows = data.grid.length;
						const cols = data.grid[0]?.length ?? 0;
						const cellSize = data.cellSize;
						const originX = -((cols - 1) * cellSize) / 2;
						const originY = -((rows - 1) * cellSize) / 2;

						const { ctx } = helpers;
						ctx.save();
						for (let row = 0; row < rows; row++) {
							for (let col = 0; col < cols; col++) {
								const value = data.grid[row][col];
								const worldPoint = {
									x: originX + col * cellSize,
									y: originY + row * cellSize,
								};
								const screenPoint = helpers.worldToScreen(worldPoint);
								if (value === 1) {
									ctx.fillStyle = "rgb(56 189 248 / 0.24)";
									ctx.fillRect(
										screenPoint.x - cellSize * 0.5,
										screenPoint.y - cellSize * 0.5,
										cellSize,
										cellSize,
									);
								}
								ctx.fillStyle = value === 1 ? "#0284c7" : helpers.theme.border;
								ctx.beginPath();
								ctx.arc(
									screenPoint.x,
									screenPoint.y,
									value === 1 ? 3.5 : 2,
									0,
									Math.PI * 2,
								);
								ctx.fill();
							}
						}
						ctx.restore();

						const segments = Array.isArray(data.segments) ? data.segments : [];
						for (const seg of segments) {
							if (!seg?.start || !seg?.end) continue;
							helpers.drawLine(seg.start, seg.end, {
								color: "#34d399",
								width: 3,
							});
						}

						const passed = segments.length >= 28;
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							passed
								? `大成功！ ${segments.length} 本の斜め線分で、階段のない輪郭が取り出せました！`
								: "4つのカドから caseIndex を計算して輪郭線を取り出そう",
							{
								anchor: "center",
								color: passed ? "#34d399" : "#94a3b8",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="22-sdf-and-bucket-fill-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					uniformParams={[outlineThickness, contourSpacing, 0, 0]}
					initialPointer={{ x: 95, y: 45 }}
					resultLabel="距離マップによる等高線とステッカーふちどり（マウスで丸を近づけて合体させよう！）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									ふちどりの太さ (outlineThickness): {outlineThickness} px
								</span>
								<input
									type="range"
									min="2"
									max="34"
									step="1"
									value={outlineThickness}
									onChange={(event) =>
										setOutlineThickness(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>等高線の間隔 (contourSpacing): {contourSpacing} px</span>
								<input
									type="range"
									min="10"
									max="36"
									step="2"
									value={contourSpacing}
									onChange={(event) =>
										setContourSpacing(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): 0 と 1 のマス目からマーチングスクエア法で輪郭線を取り出そう！

type Point = { x: number; y: number };
type Segment = { start: Point; end: Point };
type EdgeName = "top" | "right" | "bottom" | "left";

export function marchingSquares(
	grid: number[][],
	cellSize: number,
): Segment[] {
	const rows = grid.length;
	const cols = grid[0].length;
	const originX = -((cols - 1) * cellSize) / 2;
	const originY = -((rows - 1) * cellSize) / 2;
	const segments: Segment[] = [];

	for (let row = 0; row < rows - 1; row++) {
		for (let col = 0; col < cols - 1; col++) {
			// TODO 1: 2×2 マスの4つのカド (0 または 1) を grid から取り出そう！
			//   grid[row] が下側、grid[row + 1] が上側だよ
			const bottomLeft = grid[row][col];
			const bottomRight = 0;
			const topRight = 0;
			const topLeft = 0;

			// TODO 2: 4つのカドから 0〜15 のパターン番号 caseIndex を計算しよう！
			//   式: topLeft * 8 + topRight * 4 + bottomRight * 2 + bottomLeft
			const caseIndex = 0;

			// TODO 3: CASE_TABLE[caseIndex] の辺ペアを取り出し、辺の中点どうしをつないだ線分を追加しよう！
			const edgePairs = CASE_TABLE[caseIndex];
			for (const [edgeA, edgeB] of edgePairs) {
				const startPoint = getEdgeMidpoint(col, row, edgeA, originX, originY, cellSize);
				const endPoint = getEdgeMidpoint(col, row, edgeB, originX, originY, cellSize);
				// ここで segments.push({ start: startPoint, end: endPoint }) を書こう
			}
		}
	}

	return segments;
}

// パターン番号 (0〜15) ごとに、どの辺とどの辺の真ん中を結ぶかの対応表
const CASE_TABLE: [EdgeName, EdgeName][][] = [
	[],
	[["left", "bottom"]],
	[["bottom", "right"]],
	[["left", "right"]],
	[["right", "top"]],
	[["left", "top"], ["bottom", "right"]],
	[["bottom", "top"]],
	[["left", "top"]],
	[["top", "left"]],
	[["top", "bottom"]],
	[["left", "bottom"], ["top", "right"]],
	[["top", "right"]],
	[["right", "left"]],
	[["right", "bottom"]],
	[["bottom", "left"]],
	[],
];

// セル (col, row) の指定された辺の真ん中の座標を返すヘルパー
function getEdgeMidpoint(
	col: number,
	row: number,
	edge: EdgeName,
	originX: number,
	originY: number,
	cellSize: number,
): Point {
	const baseX = originX + col * cellSize;
	const baseY = originY + row * cellSize;
	if (edge === "bottom") return { x: baseX + cellSize * 0.5, y: baseY };
	if (edge === "right") return { x: baseX + cellSize, y: baseY + cellSize * 0.5 };
	if (edge === "top") return { x: baseX + cellSize * 0.5, y: baseY + cellSize };
	return { x: baseX, y: baseY + cellSize * 0.5 };
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };
type Segment = { start: Point; end: Point };
type EdgeName = "top" | "right" | "bottom" | "left";

export function marchingSquares(
	grid: number[][],
	cellSize: number,
): Segment[] {
	const rows = grid.length;
	const cols = grid[0].length;
	const originX = -((cols - 1) * cellSize) / 2;
	const originY = -((rows - 1) * cellSize) / 2;
	const segments: Segment[] = [];

	for (let row = 0; row < rows - 1; row++) {
		for (let col = 0; col < cols - 1; col++) {
			// 1. 2×2 マスの4つのカド (0 または 1) を取り出す
			const bottomLeft = grid[row][col];
			const bottomRight = grid[row][col + 1];
			const topRight = grid[row + 1][col + 1];
			const topLeft = grid[row + 1][col];

			// 2. 4つのカドから 0〜15 のパターン番号を計算する
			const caseIndex =
				topLeft * 8 + topRight * 4 + bottomRight * 2 + bottomLeft;

			// 3. パターン番号に対応する辺の中点どうしをつないだ線分を追加する
			const edgePairs = CASE_TABLE[caseIndex];
			for (const [edgeA, edgeB] of edgePairs) {
				const startPoint = getEdgeMidpoint(col, row, edgeA, originX, originY, cellSize);
				const endPoint = getEdgeMidpoint(col, row, edgeB, originX, originY, cellSize);
				segments.push({ start: startPoint, end: endPoint });
			}
		}
	}

	return segments;
}

// パターン番号 (0〜15) ごとに、どの辺とどの辺の真ん中を結ぶかの対応表
const CASE_TABLE: [EdgeName, EdgeName][][] = [
	[],
	[["left", "bottom"]],
	[["bottom", "right"]],
	[["left", "right"]],
	[["right", "top"]],
	[["left", "top"], ["bottom", "right"]],
	[["bottom", "top"]],
	[["left", "top"]],
	[["top", "left"]],
	[["top", "bottom"]],
	[["left", "bottom"], ["top", "right"]],
	[["top", "right"]],
	[["right", "left"]],
	[["right", "bottom"]],
	[["bottom", "left"]],
	[],
];

// セル (col, row) の指定された辺の真ん中の座標を返すヘルパー
function getEdgeMidpoint(
	col: number,
	row: number,
	edge: EdgeName,
	originX: number,
	originY: number,
	cellSize: number,
): Point {
	const baseX = originX + col * cellSize;
	const baseY = originY + row * cellSize;
	if (edge === "bottom") return { x: baseX + cellSize * 0.5, y: baseY };
	if (edge === "right") return { x: baseX + cellSize, y: baseY + cellSize * 0.5 };
	if (edge === "top") return { x: baseX + cellSize * 0.5, y: baseY + cellSize };
	return { x: baseX, y: baseY + cellSize * 0.5 };
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof marchingSquares !== "function") {
			self.postMessage({ ok: false, error: "marchingSquares 関数を export してね" });
			return;
		}
		const cols = 15;
		const rows = 11;
		const cellSize = 26;
		const grid = [];
		for (let row = 0; row < rows; row++) {
			const line = [];
			for (let col = 0; col < cols; col++) {
				const worldX = (col - (cols - 1) / 2) * cellSize;
				const worldY = (row - (rows - 1) / 2) * cellSize;
				// Heart-like / cat-paw silhouette
				const mainCircle = Math.hypot(worldX, worldY + 18) < 72;
				const leftLobe = Math.hypot(worldX + 52, worldY - 38) < 42;
				const rightLobe = Math.hypot(worldX - 52, worldY - 38) < 42;
				line.push(mainCircle || leftLobe || rightLobe ? 1 : 0);
			}
			grid.push(line);
		}
		const segments = marchingSquares(grid, cellSize);
		self.postMessage({ ok: true, result: { grid, cellSize, segments } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU @fragment): 輪郭までの距離マップを使って、等高線とステッカーふちどりを描こう！
// 内側がマイナス、輪郭の真上が 0、外側がプラスの「符号付き距離 (signedDist)」を使います。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

// ネコ顔シルエットまでの最短距離を返すヘルパー（内側 < 0, 外側 > 0）
fn mascotDistance(point: vec2f) -> f32 {
	let headDist = length(point - vec2f(-20.0, -8.0)) - 62.0;
	let leftEarDist = length(point - vec2f(-64.0, 44.0)) - 26.0;
	let rightEarDist = length(point - vec2f(24.0, 44.0)) - 26.0;
	return min(headDist, min(leftEarDist, rightEarDist));
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let outlineThickness = uniforms.params.x;
	let contourSpacing = uniforms.params.y;

	// ネコ顔までの距離と、マウスについてくる丸ボールまでの距離
	let mainShapeDist = mascotDistance(input.world);
	let pointerBallDist = length(input.world - uniforms.pointer) - 34.0;

	// TODO 1: 2つの距離のうち小さいほう (min) を選んで、合体した最短距離 signedDist を作ろう！
	let signedDist = 100.0;

	// TODO 2: 図形本体のマスク (signedDist <= 0) と、ふちどりのマスク (signedDist <= outlineThickness) を作ろう！
	//   shapeAlpha   = 1.0 - smoothstep(-1.0, 1.0, signedDist)
	//   outlineAlpha = 1.0 - smoothstep(outlineThickness - 1.0, outlineThickness + 1.0, signedDist)
	let shapeAlpha = 0.0;
	let outlineAlpha = 0.0;

	// 背景に地図のような等高線の縞模様を作る
	let wave = 0.5 + 0.5 * cos((max(signedDist, 0.0) / contourSpacing) * 6.2831853);
	let bgColor = mix(vec3f(0.07, 0.09, 0.14), vec3f(0.14, 0.20, 0.32), wave * 0.65);

	// TODO 3: 背景の上に白いふちどり (outlineAlpha) を重ね、さらに本体色 (shapeAlpha) を重ねよう！
	let stickerWhite = vec3f(0.98, 0.99, 1.0);
	let bodyColor = vec3f(0.24, 0.68, 0.98);
	let withOutline = mix(bgColor, stickerWhite, 0.0);
	let finalColor = mix(withOutline, bodyColor, 0.0);

	return vec4f(finalColor, 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU @fragment): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

// ネコ顔シルエットまでの最短距離を返すヘルパー（内側 < 0, 外側 > 0）
fn mascotDistance(point: vec2f) -> f32 {
	let headDist = length(point - vec2f(-20.0, -8.0)) - 62.0;
	let leftEarDist = length(point - vec2f(-64.0, 44.0)) - 26.0;
	let rightEarDist = length(point - vec2f(24.0, 44.0)) - 26.0;
	return min(headDist, min(leftEarDist, rightEarDist));
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let outlineThickness = uniforms.params.x;
	let contourSpacing = uniforms.params.y;

	// ネコ顔までの距離と、マウスについてくる丸ボールまでの距離
	let mainShapeDist = mascotDistance(input.world);
	let pointerBallDist = length(input.world - uniforms.pointer) - 34.0;

	// 1. 2つの距離のうち小さいほうを選んで、合体した最短距離を作る
	let signedDist = min(mainShapeDist, pointerBallDist);

	// 2. 図形本体のマスクと、外側ふちどりのマスクをなめらかに作る
	let shapeAlpha = 1.0 - smoothstep(-1.0, 1.0, signedDist);
	let outlineAlpha =
		1.0 - smoothstep(outlineThickness - 1.0, outlineThickness + 1.0, signedDist);

	// 背景に地図のような等高線の縞模様を作る
	let wave = 0.5 + 0.5 * cos((max(signedDist, 0.0) / contourSpacing) * 6.2831853);
	let bgColor = mix(vec3f(0.07, 0.09, 0.14), vec3f(0.14, 0.20, 0.32), wave * 0.65);

	// 3. 背景の上に白いふちどりを重ね、さらに本体色を重ねる
	let stickerWhite = vec3f(0.98, 0.99, 1.0);
	let bodyColor = vec3f(0.24, 0.68, 0.98);
	let withOutline = mix(bgColor, stickerWhite, outlineAlpha);
	let finalColor = mix(withOutline, bodyColor, shapeAlpha);

	return vec4f(finalColor, 1.0);
}
`;

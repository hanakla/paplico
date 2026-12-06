"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

const CPU_STARTER = `// ステップ1 (CPU): 画面の点と、絵の世界の点を入れ替えよう
// TODO 1 〜 TODO 4 を上から順番に書いていくと完成します！

type Vec2 = { x: number; y: number };
type Viewport = { x: number; y: number; zoom: number };
type CanvasSize = { width: number; height: number };

export function screenToWorld(
	screen: Vec2,
	viewport: Viewport,
	canvas: CanvasSize,
): Vec2 {
	// TODO 1: 画面のまん中の座標 centerX, centerY を求めよう（横幅と高さを 2 で割る）
	const centerX = 0;
	const centerY = 0;

	// TODO 2: 画面のまん中からのズレ offsetX, offsetY を引き算で求めよう
	const offsetX = 0;
	const offsetY = 0;

	// TODO 3: 拡大率 viewport.zoom で割り、縦方向だけマイナスをつけて向きを反転しよう
	const scaledX = 0;
	const flippedScaledY = 0;

	// TODO 4: カメラが見ている絵の位置 viewport.x, viewport.y を足して worldX, worldY を作ろう
	const worldX = 0;
	const worldY = 0;

	return { x: worldX, y: worldY };
}

export function worldToScreen(
	world: Vec2,
	viewport: Viewport,
	canvas: CanvasSize,
): Vec2 {
	// TODO 1: 画面のまん中の座標 centerX, centerY を求めよう
	const centerX = 0;
	const centerY = 0;

	// TODO 2: 絵の点 world からカメラの位置 viewport を引いて、カメラ中心からのズレを出そう
	const fromCameraX = 0;
	const fromCameraY = 0;

	// TODO 3: ズレに viewport.zoom を掛け、横は centerX に足し、縦は centerY から引こう
	const screenX = 0;
	const screenY = 0;

	return { x: screenX, y: screenY };
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };
type Viewport = { x: number; y: number; zoom: number };
type CanvasSize = { width: number; height: number };

export function screenToWorld(
	screen: Vec2,
	viewport: Viewport,
	canvas: CanvasSize,
): Vec2 {
	// 1. 画面のまん中の座標 centerX, centerY を求める
	const centerX = canvas.width / 2;
	const centerY = canvas.height / 2;

	// 2. 画面のまん中からのズレ offsetX, offsetY を引き算で求める
	const offsetX = screen.x - centerX;
	const offsetY = screen.y - centerY;

	// 3. 拡大率 viewport.zoom で割り、縦方向だけマイナスをつけて向きを反転する
	const scaledX = offsetX / viewport.zoom;
	const flippedScaledY = -offsetY / viewport.zoom;

	// 4. カメラが見ている絵の位置 viewport.x, viewport.y を足して worldX, worldY を作る
	const worldX = scaledX + viewport.x;
	const worldY = flippedScaledY + viewport.y;

	return { x: worldX, y: worldY };
}

export function worldToScreen(
	world: Vec2,
	viewport: Viewport,
	canvas: CanvasSize,
): Vec2 {
	// 1. 画面のまん中の座標 centerX, centerY を求める
	const centerX = canvas.width / 2;
	const centerY = canvas.height / 2;

	// 2. 絵の点 world からカメラの位置 viewport を引いて、カメラ中心からのズレを出す
	const fromCameraX = world.x - viewport.x;
	const fromCameraY = world.y - viewport.y;

	// 3. ズレに viewport.zoom を掛け、横は centerX に足し、縦は centerY から引く
	const screenX = centerX + fromCameraX * viewport.zoom;
	const screenY = centerY - fromCameraY * viewport.zoom;

	return { x: screenX, y: screenY };
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof worldToScreen !== "function" || typeof screenToWorld !== "function") {
			self.postMessage({ ok: false, error: "screenToWorld と worldToScreen の両方を export してね" });
			return;
		}
		const testPoints = [
			{ x: 120, y: 0 },
			{ x: 0, y: 100 },
			{ x: -120, y: 0 },
			{ x: 0, y: -100 },
		];
		const viewport = { x: 0, y: 0, zoom: 1 };
		const canvas = { width: 500, height: 340 };
		const screenPoints = testPoints.map((worldPoint) =>
			worldToScreen(worldPoint, viewport, canvas),
		);
		const roundTripPoints = screenPoints.map((screenPoint) =>
			screenToWorld(screenPoint, viewport, canvas),
		);
		self.postMessage({
			ok: true,
			result: { testPoints, screenPoints, roundTripPoints },
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const STAR_VERTICES = (() => {
	const triangles: number[] = [];
	const pointCount = 5;
	const outerRadius = 95;
	const innerRadius = 42;
	const ring: [number, number][] = [];
	for (let i = 0; i < pointCount * 2; i++) {
		const radius = i % 2 === 0 ? outerRadius : innerRadius;
		const angle = (Math.PI * i) / pointCount + Math.PI / 2;
		ring.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
	}
	for (let i = 0; i < ring.length; i++) {
		const [firstX, firstY] = ring[i];
		const [secondX, secondY] = ring[(i + 1) % ring.length];
		triangles.push(0, 0, firstX, firstY, secondX, secondY);
	}
	return new Float32Array(triangles);
})();

const WGSL_STARTER = `// ステップ2 (GPU): 星形のすべての頂点を、GPUでいっせいに NDC (-1〜+1) に直そう！
// TODO 1 〜 TODO 3 を上から順番に書き換えよう！

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

@vertex
fn vs(@location(0) worldPoint: vec2f) -> @builtin(position) vec4f {
	let cameraCenter = uniforms.params.xy;
	let zoom = uniforms.params.z;

	// TODO 1: (worldPoint - cameraCenter) に zoom を掛けて、画面中心からのピクセル位置を出そう
	let fromCenterPixels = vec2f(0.0, 0.0);

	// TODO 2: 画面の横幅と高さを半分 (uniforms.resolution * 0.5) にして halfCanvasSize を作ろう
	let halfCanvasSize = vec2f(1.0, 1.0);

	// TODO 3: fromCenterPixels を halfCanvasSize で割って、-1.0 〜 +1.0 の目盛り ndcPos にしよう
	let ndcPos = vec2f(0.0, 0.0);

	return vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
}

@fragment
fn fs() -> @location(0) vec4f {
	return vec4f(0.23, 0.53, 1.0, 0.9);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

@vertex
fn vs(@location(0) worldPoint: vec2f) -> @builtin(position) vec4f {
	let cameraCenter = uniforms.params.xy;
	let zoom = uniforms.params.z;

	// 1. (worldPoint - cameraCenter) に zoom を掛けて、画面中心からのピクセル位置を出す
	let fromCenterPixels = (worldPoint - cameraCenter) * zoom;

	// 2. 画面の横幅と高さを半分にして halfCanvasSize を作る
	let halfCanvasSize = uniforms.resolution * 0.5;

	// 3. fromCenterPixels を halfCanvasSize で割って、-1.0 〜 +1.0 の目盛り ndcPos にする
	let ndcPos = fromCenterPixels / halfCanvasSize;

	return vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
}

@fragment
fn fs() -> @location(0) vec4f {
	return vec4f(0.23, 0.53, 1.0, 0.9);
}
`;

type CpuResult = {
	testPoints: { x: number; y: number }[];
	screenPoints: { x: number; y: number }[];
	roundTripPoints: { x: number; y: number }[];
};

// lint-unused-ignore
export default function Playground() {
	const [gpuZoom, setGpuZoom] = useState(1);
	const [gpuCameraX, setGpuCameraX] = useState(0);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では点を1つずつ計算しましたが、図形の頂点が何万個もあると毎回 for 文で回すのは大変です。GPU（ステップ2）では、カメラの位置やズームだけを「全員共通のメモ（Uniform）」として1回渡し、頂点ごとの計算（vs 関数）を何千個も同時に走らせます。出力先はピクセルではなく、画面の端を −1 〜 +1 にそろえた NDC 座標です。"
			cpuContent={
				<AlgorithmRunner
					storageKey="01-coordinates"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={340}
					worldUnit={1}
					render={(result, helpers) => {
						helpers.drawAxes();
						const parsed = result as CpuResult | null;
						if (!parsed) return;
						helpers.ctx.save();
						for (let i = 0; i < parsed.screenPoints.length; i++) {
							const screenPoint = parsed.screenPoints[i];
							const worldPoint = parsed.testPoints[i];
							const roundTripPoint = parsed.roundTripPoints[i];
							if (
								screenPoint &&
								typeof screenPoint.x === "number" &&
								typeof screenPoint.y === "number"
							) {
								const isMatch =
									roundTripPoint &&
									Math.hypot(
										roundTripPoint.x - worldPoint.x,
										roundTripPoint.y - worldPoint.y,
									) < 0.5;
								helpers.ctx.fillStyle = isMatch ? "#2a9d8f" : "#3a86ff";
								helpers.ctx.beginPath();
								helpers.ctx.arc(
									screenPoint.x,
									screenPoint.y,
									6,
									0,
									Math.PI * 2,
								);
								helpers.ctx.fill();
								helpers.ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
								helpers.ctx.fillText(
									`(${worldPoint.x}, ${worldPoint.y})`,
									screenPoint.x + 8,
									screenPoint.y - 4,
								);
							}
						}
						helpers.ctx.restore();
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 14 },
							"4つの点が上下左右に並び、緑色になれば往復テストも合格！",
							{ anchor: "center" },
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="01-coordinates-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={STAR_VERTICES}
					vertexFormats={["float32x2"]}
					uniformParams={[gpuCameraX, 0, gpuZoom, 0]}
					resultLabel="GPU が描いた星形（下のつまみでズームやカメラ位置を変えられるよ）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>ズーム (uniforms.params.z): {gpuZoom.toFixed(1)} 倍</span>
								<input
									type="range"
									min="0.4"
									max="2.2"
									step="0.1"
									value={gpuZoom}
									onChange={(e) => setGpuZoom(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>カメラ横位置 (uniforms.params.x): {gpuCameraX}</span>
								<input
									type="range"
									min="-140"
									max="140"
									step="10"
									value={gpuCameraX}
									onChange={(e) => setGpuCameraX(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

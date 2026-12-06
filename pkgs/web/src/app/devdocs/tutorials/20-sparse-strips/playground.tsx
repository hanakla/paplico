"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Interval = { startX: number; endX: number };

type CpuBand = {
	topY: number;
	bottomY: number;
	intervals: Interval[];
};

type CpuResult = {
	outerRing: { x: number; y: number }[];
	innerHole: { x: number; y: number }[];
	bands: CpuBand[];
};

// lint-unused-ignore
export default function Playground() {
	const [starScale, setStarScale] = useState(1.0);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では高さ scanY の横線ごとに辺との交点を求めて並べ替え、文字を流し込める区間を取り出しました。GPU（ステップ2）の @compute シェーダーでは、各ピクセルが自分の横1行 [rowBottom, rowTop] で辺を切り取り、『台形の面積 = (上側の幅 + 下側の幅) × 0.5 × 高さ』を足し引きすることで、何万ピクセルものなめらかな面積割合（アンチエイリアス）を一瞬で計算します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="20-sparse-strips"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="横線（スキャンライン）で切り出した文字の流し込み区間"
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data || !Array.isArray(data.outerRing)) return;

						helpers.drawPath(data.outerRing, {
							closed: true,
							color: "#10b981",
							fill: "rgb(16 185 129 / 0.08)",
							width: 2,
						});
						helpers.drawPath(data.innerHole, {
							closed: true,
							color: "#f59e0b",
							fill: helpers.theme.background,
							width: 1.8,
						});

						const { ctx } = helpers;
						const fontSize = 13;
						let charIndex = 0;
						let totalSpans = 0;

						ctx.save();
						ctx.font = `500 ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
						ctx.textBaseline = "middle";

						for (const band of data.bands ?? []) {
							for (const span of band.intervals ?? []) {
								if (
									typeof span?.startX !== "number" ||
									typeof span?.endX !== "number"
								) {
									continue;
								}
								const paddedStart = span.startX + 5;
								const paddedEnd = span.endX - 5;
								if (paddedEnd - paddedStart < fontSize) continue;
								totalSpans++;

								const topLeft = helpers.worldToScreen({
									x: paddedStart,
									y: band.topY - 2,
								});
								const bottomRight = helpers.worldToScreen({
									x: paddedEnd,
									y: band.bottomY + 2,
								});
								ctx.fillStyle = "rgb(16 185 129 / 0.22)";
								ctx.fillRect(
									topLeft.x,
									topLeft.y,
									bottomRight.x - topLeft.x,
									bottomRight.y - topLeft.y,
								);

								let penX = topLeft.x + 2;
								const midY = (topLeft.y + bottomRight.y) * 0.5;
								ctx.fillStyle = helpers.theme.isDark ? "#ecfdf5" : "#064e3b";
								while (
									charIndex < FLOW_MESSAGE.length &&
									penX + fontSize <= bottomRight.x - 1
								) {
									ctx.fillText(FLOW_MESSAGE[charIndex], penX, midY);
									penX += fontSize + 1;
									charIndex++;
								}
							}
						}
						ctx.restore();

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							totalSpans > 0
								? "合格！ 真ん中の穴を自動でよけて、左右に文字が流し込まれました！"
								: "scanlineIntervals を完成させると、図形の中に文字が並ぶよ",
							{
								anchor: "center",
								color: totalSpans > 0 ? "#34d399" : "#94a3b8",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="20-sparse-strips-gpu"
					mode="compute"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					storageFloats={STAR_EDGE_BUFFER}
					uniformParams={[STAR_EDGE_COUNT, starScale, 0, 0]}
					initialPointer={{ x: 0, y: 0 }}
					resultLabel="GPU @compute が台形の面積割合で描いた星（マウスで位置が動くよ）"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									星形の大きさ (uniforms.params.y): {starScale.toFixed(2)} 倍
								</span>
								<input
									type="range"
									min="0.5"
									max="1.5"
									step="0.05"
									value={starScale}
									onChange={(event) => setStarScale(Number(event.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const FLOW_MESSAGE =
	"輪切りの交点を左から2個ずつペアにするだけで、真ん中に穴が開いたドーナツ図形にも文章がきれいに流し込めます！斜めのフチにもはみ出しません。";

const STAR_EDGE_COUNT = 10;
const STAR_EDGE_BUFFER = buildStarEdgeFloats();

function buildStarEdgeFloats(): Float32Array {
	const points: { x: number; y: number }[] = [];
	const pointCount = 10;
	const outerRadius = 125;
	const innerRadius = 52;
	for (let index = 0; index < pointCount; index++) {
		const radius = index % 2 === 0 ? outerRadius : innerRadius;
		const angle = (Math.PI * index) / 5 + Math.PI / 2;
		points.push({
			x: radius * Math.cos(angle),
			y: radius * Math.sin(angle),
		});
	}

	const edgeFloats: number[] = [];
	for (let index = 0; index < pointCount; index++) {
		const startPoint = points[index];
		const endPoint = points[(index + 1) % pointCount];
		edgeFloats.push(startPoint.x, startPoint.y, endPoint.x, endPoint.y);
	}
	return new Float32Array(edgeFloats);
}

const CPU_STARTER = `// ステップ1 (CPU): 高さ scanY の横線で多角形を輪切りにして、塗られる区間を出そう！

type Point = { x: number; y: number };
type Interval = { startX: number; endX: number };

export function scanlineIntervals(
	rings: Point[][],
	scanY: number,
): Interval[] {
	const crossingXs: number[] = [];

	for (const ring of rings) {
		for (let index = 0; index < ring.length; index++) {
			const pointA = ring[index];
			const pointB = ring[(index + 1) % ring.length];

			// TODO 1: 辺 (pointA, pointB) が高さ scanY を上下にまたいでいるか調べよう！
			// (pointA.y > scanY) === (pointB.y > scanY) のときはまたいでいないので continue しよう

			// TODO 2: 一次関数の比で、高さ scanY と交わる横位置 crossX を出して crossingXs.push(crossX) しよう！
			//   ratio = (scanY - pointA.y) / (pointB.y - pointA.y)
			//   crossX = pointA.x + ratio * (pointB.x - pointA.x)
		}
	}

	// TODO 3: 交点の横位置リスト crossingXs を小さい順（左から右）に並べ替えよう！
	//   crossingXs.sort((left, right) => left - right);

	// TODO 4: 左から2個ずつペアにして { startX, endX } を intervals に入れよう！
	const intervals: Interval[] = [];
	for (let pairIndex = 0; pairIndex + 1 < crossingXs.length; pairIndex += 2) {
		// ここで intervals.push({ startX: ..., endX: ... }) を書こう
	}

	return intervals;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };
type Interval = { startX: number; endX: number };

export function scanlineIntervals(
	rings: Point[][],
	scanY: number,
): Interval[] {
	const crossingXs: number[] = [];

	for (const ring of rings) {
		for (let index = 0; index < ring.length; index++) {
			const pointA = ring[index];
			const pointB = ring[(index + 1) % ring.length];

			// 1. 辺 (pointA, pointB) が高さ scanY を上下にまたいでいるか調べる
			if ((pointA.y > scanY) === (pointB.y > scanY)) {
				continue;
			}

			// 2. 一次関数の比で、高さ scanY と交わる横位置 crossX を出して追加する
			const ratio = (scanY - pointA.y) / (pointB.y - pointA.y);
			const crossX = pointA.x + ratio * (pointB.x - pointA.x);
			crossingXs.push(crossX);
		}
	}

	// 3. 交点の横位置リストを小さい順（左から右）に並べ替える
	crossingXs.sort((left, right) => left - right);

	// 4. 左から2個ずつペアにして区間を作る
	const intervals: Interval[] = [];
	for (let pairIndex = 0; pairIndex + 1 < crossingXs.length; pairIndex += 2) {
		intervals.push({
			startX: crossingXs[pairIndex],
			endX: crossingXs[pairIndex + 1],
		});
	}

	return intervals;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof scanlineIntervals !== "function") {
			self.postMessage({ ok: false, error: "scanlineIntervals 関数を export してね" });
			return;
		}
		const outerRing = [
			{ x: 0, y: 145 },
			{ x: 175, y: 65 },
			{ x: 145, y: -130 },
			{ x: -145, y: -130 },
			{ x: -175, y: 65 },
		];
		const innerHole = [
			{ x: 0, y: 55 },
			{ x: 58, y: -5 },
			{ x: 0, y: -65 },
			{ x: -58, y: -5 },
		];
		const rings = [outerRing, innerHole];

		const intersectSpans = (listA, listB) => {
			const merged = [];
			for (const spanA of listA) {
				for (const spanB of listB) {
					const startX = Math.max(spanA.startX, spanB.startX);
					const endX = Math.min(spanA.endX, spanB.endX);
					if (endX > startX) merged.push({ startX, endX });
				}
			}
			return merged;
		};

		const bands = [];
		const lineHeight = 24;
		for (let topY = 136; topY - lineHeight >= -130; topY -= lineHeight) {
			const bottomY = topY - lineHeight;
			const topIntervals = scanlineIntervals(rings, topY - 1) || [];
			const bottomIntervals = scanlineIntervals(rings, bottomY + 1) || [];
			bands.push({
				topY,
				bottomY,
				intervals: intersectSpans(topIntervals, bottomIntervals),
			});
		}

		self.postMessage({ ok: true, result: { outerRing, innerHole, bands } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU @compute): 1ピクセルごとの「台形の面積割合」を計算して星形をなめらかに塗ろう！
// edges 配列には、星形の10本の辺 vec4f(startX, startY, endX, endY) が入っています。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> edges: array<vec4f>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) globalId: vec3u) {
	let texWidth = u32(uniforms.resolution.x);
	let texHeight = u32(uniforms.resolution.y);
	if (globalId.x >= texWidth || globalId.y >= texHeight) {
		return;
	}

	// このスレッドが担当する1ピクセルの中心座標 (worldX, worldY) と上下・右端の枠
	let worldX = f32(globalId.x) + 0.5 - uniforms.resolution.x * 0.5;
	let worldY = uniforms.resolution.y * 0.5 - (f32(globalId.y) + 0.5);
	let rowBottom = worldY - 0.5;
	let rowTop = worldY + 0.5;
	let pixelRight = worldX + 0.5;

	let edgeCount = u32(uniforms.params.x);
	let starScale = uniforms.params.y;
	var signedArea = 0.0;

	for (var edgeIndex = 0u; edgeIndex < edgeCount; edgeIndex++) {
		let rawEdge = edges[edgeIndex];
		let startPos = rawEdge.xy * starScale + uniforms.pointer;
		let endPos = rawEdge.zw * starScale + uniforms.pointer;
		let deltaY = endPos.y - startPos.y;
		if (abs(deltaY) < 1e-5) {
			continue;
		}

		// このピクセルの高さ [rowBottom, rowTop] で辺を切り取る
		let clippedY0 = clamp(startPos.y, rowBottom, rowTop);
		let clippedY1 = clamp(endPos.y, rowBottom, rowTop);
		let heightDelta = clippedY1 - clippedY0;
		if (abs(heightDelta) < 1e-5) {
			continue;
		}

		// 切り取った下端・上端での辺の横位置 lineX0, lineX1
		let ratio0 = (clippedY0 - startPos.y) / deltaY;
		let ratio1 = (clippedY1 - startPos.y) / deltaY;
		let lineX0 = startPos.x + ratio0 * (endPos.x - startPos.x);
		let lineX1 = startPos.x + ratio1 * (endPos.x - startPos.x);

		// TODO 1: ピクセル右端 (pixelRight) から線までの横幅を 0.0〜1.0 に収めて求めよう！
		//   rightWidth0 = clamp(pixelRight - lineX0, 0.0, 1.0)
		//   rightWidth1 = clamp(pixelRight - lineX1, 0.0, 1.0)
		let rightWidth0 = 0.0;
		let rightWidth1 = 0.0;

		// TODO 2: 台形の面積 (rightWidth0 + rightWidth1) * 0.5 * heightDelta を signedArea に足そう！
		signedArea += 0.0;
	}

	// TODO 3: 面積の絶対値を 0.0〜1.0 に収めて、なめらかな塗り割合 coverage にしよう！
	let coverage = 0.0;

	let bgColor = vec3f(0.07, 0.08, 0.11);
	let starColor = vec3f(0.24, 0.78, 0.98);
	let finalRgb = mix(bgColor, starColor, coverage);
	textureStore(outputTex, vec2i(globalId.xy), vec4f(finalRgb, 1.0));
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU @compute): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> edges: array<vec4f>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) globalId: vec3u) {
	let texWidth = u32(uniforms.resolution.x);
	let texHeight = u32(uniforms.resolution.y);
	if (globalId.x >= texWidth || globalId.y >= texHeight) {
		return;
	}

	// このスレッドが担当する1ピクセルの中心座標 (worldX, worldY) と上下・右端の枠
	let worldX = f32(globalId.x) + 0.5 - uniforms.resolution.x * 0.5;
	let worldY = uniforms.resolution.y * 0.5 - (f32(globalId.y) + 0.5);
	let rowBottom = worldY - 0.5;
	let rowTop = worldY + 0.5;
	let pixelRight = worldX + 0.5;

	let edgeCount = u32(uniforms.params.x);
	let starScale = uniforms.params.y;
	var signedArea = 0.0;

	for (var edgeIndex = 0u; edgeIndex < edgeCount; edgeIndex++) {
		let rawEdge = edges[edgeIndex];
		let startPos = rawEdge.xy * starScale + uniforms.pointer;
		let endPos = rawEdge.zw * starScale + uniforms.pointer;
		let deltaY = endPos.y - startPos.y;
		if (abs(deltaY) < 1e-5) {
			continue;
		}

		// このピクセルの高さ [rowBottom, rowTop] で辺を切り取る
		let clippedY0 = clamp(startPos.y, rowBottom, rowTop);
		let clippedY1 = clamp(endPos.y, rowBottom, rowTop);
		let heightDelta = clippedY1 - clippedY0;
		if (abs(heightDelta) < 1e-5) {
			continue;
		}

		// 切り取った下端・上端での辺の横位置 lineX0, lineX1
		let ratio0 = (clippedY0 - startPos.y) / deltaY;
		let ratio1 = (clippedY1 - startPos.y) / deltaY;
		let lineX0 = startPos.x + ratio0 * (endPos.x - startPos.x);
		let lineX1 = startPos.x + ratio1 * (endPos.x - startPos.x);

		// 1. ピクセル右端 (pixelRight) から線までの横幅を 0.0〜1.0 に収めて求める
		let rightWidth0 = clamp(pixelRight - lineX0, 0.0, 1.0);
		let rightWidth1 = clamp(pixelRight - lineX1, 0.0, 1.0);

		// 2. 台形の面積を signedArea に足す
		signedArea += (rightWidth0 + rightWidth1) * 0.5 * heightDelta;
	}

	// 3. 面積の絶対値を 0.0〜1.0 に収めて、なめらかな塗り割合にする
	let coverage = clamp(abs(signedArea), 0.0, 1.0);

	let bgColor = vec3f(0.07, 0.08, 0.11);
	let starColor = vec3f(0.24, 0.78, 0.98);
	let finalRgb = mix(bgColor, starColor, coverage);
	textureStore(outputTex, vec2i(globalId.xy), vec4f(finalRgb, 1.0));
}
`;

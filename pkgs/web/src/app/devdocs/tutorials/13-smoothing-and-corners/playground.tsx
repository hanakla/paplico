"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Vec2 = { x: number; y: number };

type CpuResult = {
	rawPoints: Vec2[];
	studentSmoothed: Vec2[];
	expectedSmoothed: Vec2[];
	studentCorners: number[];
	expectedCorners: number[];
};

// lint-unused-ignore
export default function Playground() {
	const [drawnProgress, setDrawnProgress] = useState(52);

	const { stampInstances, committedCount, tailCount } = useMemo(
		() => buildLiveDabInstances(drawnProgress),
		[drawnProgress],
	);

	return (
		<DualCodingSection
			bridgeSummary="手書き中に新しい点が届くたび、CPU（ステップ1）はペン先の短い区間だけを手ぶれ補正します。GPU（ステップ2）へ送るときは、確定した前半スタンプ（緑：二度と再計算しない部分）の後ろに、いま動いている末尾スタンプ（オレンジ：毎フレーム更新する部分）をつなげた配列を渡し、1回のインスタンス描画命令ですべての丸スタンプを一気に画面へ並べます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="13-smoothing-and-corners-cpu"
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

						// Raw jittery polyline
						helpers.drawPath(data.rawPoints, {
							color: "rgb(148 163 184 / 0.5)",
							width: 1.5,
						});

						// Expected smoothed path (faint reference)
						helpers.drawPath(data.expectedSmoothed, {
							color: "rgb(42 157 143 / 0.28)",
							width: 4,
						});

						const smoothOk = isMatchingPolyline(
							data.studentSmoothed,
							data.expectedSmoothed,
						);
						if (
							Array.isArray(data.studentSmoothed) &&
							data.studentSmoothed.length >= 2
						) {
							helpers.drawPath(data.studentSmoothed, {
								color: smoothOk ? "#2a9d8f" : "#3a86ff",
								width: 2.8,
							});
						}

						const cornersOk =
							smoothOk &&
							Array.isArray(data.studentCorners) &&
							data.studentCorners.length === data.expectedCorners.length &&
							data.studentCorners.every(
								(idx, k) => idx === data.expectedCorners[k],
							);

						if (Array.isArray(data.studentCorners)) {
							for (const idx of data.studentCorners) {
								const pt = data.studentSmoothed?.[idx];
								if (pt) {
									helpers.drawPoint(pt, {
										color: cornersOk ? "#e0457b" : "#f4a261",
										radius: 5.5,
										label: "折れ角",
									});
								}
							}
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							cornersOk
								? "合格！引き紐でガタガタが消え、2か所の鋭い折れ角も正確に見つかったよ！"
								: smoothOk
									? "pulledStringSmooth は完成！次は findSharpCornerIndices で折れ角を見つけよう"
									: "まずは pulledStringSmooth で、ひもが張ったときだけ重りを動かそう",
							{
								anchor: "center",
								color: cornersOk ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="13-smoothing-and-corners-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={UNIT_QUAD_VERTICES}
					vertexFormats={["float32x2"]}
					instances={stampInstances}
					instanceFormats={["float32x4"]}
					resultLabel={`GPU インスタンス描画：確定スタンプ ${committedCount} 個（緑）＋ 再計算中の末尾 ${tailCount} 個（オレンジ）`}
					controls={
						<div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									描き進めたスタンプ数: {drawnProgress} 個（緑＝確定済み ／
									オレンジ＝ペン先付近の末尾 10 個）
								</span>
								<input
									type="range"
									min="12"
									max="72"
									step="1"
									value={drawnProgress}
									onChange={(e) => setDrawnProgress(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 引き紐モデルで手ぶれを消し、鋭い折れ角の番号を見つけよう！

export type Vec2 = { x: number; y: number };

// ひもの長さ stringLength を超えたときだけ重りを動かす「引き紐モデル」
export function pulledStringSmooth(
	points: Vec2[],
	stringLength: number,
): Vec2[] {
	if (points.length <= 2 || stringLength <= 0) return points;

	const smoothed: Vec2[] = [points[0]];
	let anchorX = points[0].x;
	let anchorY = points[0].y;

	for (let i = 1; i < points.length; i++) {
		const point = points[i];

		// TODO 1: 重り (anchorX, anchorY) からペン先 point までの差 (diffX, diffY) と距離 distance を求めよう
		const diffX = 0;
		const diffY = 0;
		const distance = 0;

		// TODO 2: distance が stringLength より大きいときだけ、(distance - stringLength) のぶんだけ重りを進めて smoothed に追加しよう
		if (distance > stringLength) {
			const moveAmount = 0;
			anchorX += 0;
			anchorY += 0;
			smoothed.push({ x: anchorX, y: anchorY });
		}
	}

	// 最後の終点までしっかり届くように追加する
	const lastPoint = points[points.length - 1];
	const lastSmoothed = smoothed[smoothed.length - 1];
	if (lastSmoothed.x !== lastPoint.x || lastSmoothed.y !== lastPoint.y) {
		smoothed.push(lastPoint);
	}
	return smoothed;
}

// 前後の向きの内積の割合 dotRatio が cosThreshold 未満になった「折れ角」の番号を返そう
export function findSharpCornerIndices(
	points: Vec2[],
	cosThreshold: number,
): number[] {
	const cornerIndices: number[] = [];

	for (let i = 1; i < points.length - 1; i++) {
		const prevPoint = points[i - 1];
		const currPoint = points[i];
		const nextPoint = points[i + 1];

		const inVecX = currPoint.x - prevPoint.x;
		const inVecY = currPoint.y - prevPoint.y;
		const outVecX = nextPoint.x - currPoint.x;
		const outVecY = nextPoint.y - currPoint.y;

		const inLength = Math.hypot(inVecX, inVecY);
		const outLength = Math.hypot(outVecX, outVecY);
		if (inLength < 1e-6 || outLength < 1e-6) continue;

		// TODO 3: 長さ1にそろえた2つの向きの内積 dotRatio を計算し、cosThreshold より小さければ i を追加しよう
		const dotRatio = 1;
		if (dotRatio < cosThreshold) {
			cornerIndices.push(i);
		}
	}

	return cornerIndices;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

export type Vec2 = { x: number; y: number };

// ひもの長さ stringLength を超えたときだけ重りを動かす「引き紐モデル」
export function pulledStringSmooth(
	points: Vec2[],
	stringLength: number,
): Vec2[] {
	if (points.length <= 2 || stringLength <= 0) return points;

	const smoothed: Vec2[] = [points[0]];
	let anchorX = points[0].x;
	let anchorY = points[0].y;

	for (let i = 1; i < points.length; i++) {
		const point = points[i];

		// TODO 1: 重り (anchorX, anchorY) からペン先 point までの差 (diffX, diffY) と距離 distance を求めよう
		const diffX = point.x - anchorX;
		const diffY = point.y - anchorY;
		const distance = Math.hypot(diffX, diffY);

		// TODO 2: distance が stringLength より大きいときだけ、(distance - stringLength) のぶんだけ重りを進めて smoothed に追加しよう
		if (distance > stringLength) {
			const moveAmount = distance - stringLength;
			anchorX += (diffX / distance) * moveAmount;
			anchorY += (diffY / distance) * moveAmount;
			smoothed.push({ x: anchorX, y: anchorY });
		}
	}

	// 最後の終点までしっかり届くように追加する
	const lastPoint = points[points.length - 1];
	const lastSmoothed = smoothed[smoothed.length - 1];
	if (lastSmoothed.x !== lastPoint.x || lastSmoothed.y !== lastPoint.y) {
		smoothed.push(lastPoint);
	}
	return smoothed;
}

// 前後の向きの内積の割合 dotRatio が cosThreshold 未満になった「折れ角」の番号を返そう
export function findSharpCornerIndices(
	points: Vec2[],
	cosThreshold: number,
): number[] {
	const cornerIndices: number[] = [];

	for (let i = 1; i < points.length - 1; i++) {
		const prevPoint = points[i - 1];
		const currPoint = points[i];
		const nextPoint = points[i + 1];

		const inVecX = currPoint.x - prevPoint.x;
		const inVecY = currPoint.y - prevPoint.y;
		const outVecX = nextPoint.x - currPoint.x;
		const outVecY = nextPoint.y - currPoint.y;

		const inLength = Math.hypot(inVecX, inVecY);
		const outLength = Math.hypot(outVecX, outVecY);
		if (inLength < 1e-6 || outLength < 1e-6) continue;

		// TODO 3: 長さ1にそろえた2つの向きの内積 dotRatio を計算し、cosThreshold より小さければ i を追加しよう
		const dotRatio =
			(inVecX * outVecX + inVecY * outVecY) / (inLength * outLength);
		if (dotRatio < cosThreshold) {
			cornerIndices.push(i);
		}
	}

	return cornerIndices;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof pulledStringSmooth !== "function" || typeof findSharpCornerIndices !== "function") {
			self.postMessage({
				ok: false,
				error: "pulledStringSmooth と findSharpCornerIndices の両方を export してね",
			});
			return;
		}
		const waypoints = [
			{ x: -185, y: -70 },
			{ x: -55, y: 85 },
			{ x: 55, y: -65 },
			{ x: 185, y: 70 },
		];
		const rawPoints = [];
		let sampleIdx = 0;
		for (let seg = 0; seg < waypoints.length - 1; seg++) {
			const start = waypoints[seg];
			const end = waypoints[seg + 1];
			const steps = 18;
			for (let s = 0; s < steps; s++) {
				const t = s / steps;
				rawPoints.push({
					x: start.x + (end.x - start.x) * t + Math.sin(sampleIdx * 2.5) * 3.2,
					y: start.y + (end.y - start.y) * t + Math.cos(sampleIdx * 3.3) * 3.2,
				});
				sampleIdx++;
			}
		}
		rawPoints.push(waypoints[waypoints.length - 1]);

		const stringLength = 12;
		const cosThreshold = Math.cos((50 * Math.PI) / 180);

		// Reference calculation
		const expectedSmoothed = [rawPoints[0]];
		let ax = rawPoints[0].x;
		let ay = rawPoints[0].y;
		for (let i = 1; i < rawPoints.length; i++) {
			const dx = rawPoints[i].x - ax;
			const dy = rawPoints[i].y - ay;
			const dist = Math.hypot(dx, dy);
			if (dist > stringLength) {
				const move = dist - stringLength;
				ax += (dx / dist) * move;
				ay += (dy / dist) * move;
				expectedSmoothed.push({ x: ax, y: ay });
			}
		}
		const lastRaw = rawPoints[rawPoints.length - 1];
		const lastExp = expectedSmoothed[expectedSmoothed.length - 1];
		if (lastExp.x !== lastRaw.x || lastExp.y !== lastRaw.y) {
			expectedSmoothed.push(lastRaw);
		}

		const expectedCorners = [];
		for (let i = 1; i < expectedSmoothed.length - 1; i++) {
			const p0 = expectedSmoothed[i - 1];
			const p1 = expectedSmoothed[i];
			const p2 = expectedSmoothed[i + 1];
			const vx1 = p1.x - p0.x;
			const vy1 = p1.y - p0.y;
			const vx2 = p2.x - p1.x;
			const vy2 = p2.y - p1.y;
			const l1 = Math.hypot(vx1, vy1);
			const l2 = Math.hypot(vx2, vy2);
			if (l1 >= 1e-6 && l2 >= 1e-6) {
				if ((vx1 * vx2 + vy1 * vy2) / (l1 * l2) < cosThreshold) {
					expectedCorners.push(i);
				}
			}
		}

		const studentSmoothed = pulledStringSmooth(rawPoints, stringLength);
		const studentCorners = findSharpCornerIndices(studentSmoothed, cosThreshold);

		self.postMessage({
			ok: true,
			result: {
				rawPoints,
				studentSmoothed,
				expectedSmoothed,
				studentCorners,
				expectedCorners,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 確定スタンプ列＋末尾スタンプ列を、インスタンス描画で一気に並べよう！
// stampData にはスタンプ1個につき4つの数字が入っています:
//   stampData.xy : スタンプの中心座標 (centerX, centerY)
//   stampData.z  : スタンプの半径 stampRadius
//   stampData.w  : 0.0 なら「確定済み（緑）」、1.0 なら「再計算中のペン先末尾（オレンジ）」

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) localCorner: vec2f,
	@location(1) isTailFlag: f32,
};

@vertex
fn vs(
	@location(0) quadCorner: vec2f,
	@location(1) stampData: vec4f,
) -> VsOut {
	let stampCenter = stampData.xy;
	let stampRadius = stampData.z;

	// TODO 1: stampCenter に (quadCorner * stampRadius) を足して worldPos を求めよう
	let worldPos = vec2f(0.0, 0.0);

	// TODO 2: worldPos を画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.localCorner = quadCorner;
	out.isTailFlag = stampData.w;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 中心からの距離 distance = length(in.localCorner) を測り、smoothstep(1.0, 0.75, distance) で丸く切り抜こう
	let distance = 0.0;
	let circleMask = 0.0;

	let committedColor = vec3f(0.16, 0.62, 0.56);
	let tailColor = vec3f(0.96, 0.60, 0.26);
	let rgbColor = mix(committedColor, tailColor, in.isTailFlag);

	return vec4f(rgbColor, circleMask * 0.85);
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
	@location(0) localCorner: vec2f,
	@location(1) isTailFlag: f32,
};

@vertex
fn vs(
	@location(0) quadCorner: vec2f,
	@location(1) stampData: vec4f,
) -> VsOut {
	let stampCenter = stampData.xy;
	let stampRadius = stampData.z;

	// TODO 1: stampCenter に (quadCorner * stampRadius) を足して worldPos を求めよう
	let worldPos = stampCenter + quadCorner * stampRadius;

	// TODO 2: worldPos を画面サイズの半分 (uniforms.resolution * 0.5) で割って ndcPos にしよう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.localCorner = quadCorner;
	out.isTailFlag = stampData.w;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// TODO 3: 中心からの距離 distance = length(in.localCorner) を測り、smoothstep(1.0, 0.75, distance) で丸く切り抜こう
	let distance = length(in.localCorner);
	let circleMask = smoothstep(1.0, 0.75, distance);

	let committedColor = vec3f(0.16, 0.62, 0.56);
	let tailColor = vec3f(0.96, 0.60, 0.26);
	let rgbColor = mix(committedColor, tailColor, in.isTailFlag);

	return vec4f(rgbColor, circleMask * 0.85);
}
`;

const UNIT_QUAD_VERTICES = new Float32Array([
	-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
]);

function buildLiveDabInstances(totalStamps: number): {
	stampInstances: Float32Array;
	committedCount: number;
	tailCount: number;
} {
	const maxStamps = 72;
	const clampedCount = Math.max(2, Math.min(maxStamps, totalStamps));
	const tailWindow = 10;
	const committedCount = Math.max(0, clampedCount - tailWindow);
	const tailCount = clampedCount - committedCount;

	const floats = new Float32Array(clampedCount * 4);
	for (let i = 0; i < clampedCount; i++) {
		const progress = i / (maxStamps - 1);
		const centerX = -195 + progress * 390;
		const centerY =
			Math.sin(progress * Math.PI * 2.2) * 82 +
			Math.cos(progress * Math.PI * 0.9) * 18;
		const taper = Math.sin(Math.min(1, (i + 1) / clampedCount) * Math.PI);
		const radius = 5.5 + 9.5 * taper;
		const isTail = i >= committedCount ? 1.0 : 0.0;

		const offset = i * 4;
		floats[offset + 0] = centerX;
		floats[offset + 1] = centerY;
		floats[offset + 2] = radius;
		floats[offset + 3] = isTail;
	}

	return { stampInstances: floats, committedCount, tailCount };
}

function isMatchingPolyline(actual: Vec2[], expected: Vec2[]): boolean {
	if (!Array.isArray(actual) || actual.length !== expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		const point = actual[i];
		if (!point || typeof point.x !== "number" || typeof point.y !== "number") {
			return false;
		}
		if (Math.hypot(point.x - expected[i].x, point.y - expected[i].y) > 0.5) {
			return false;
		}
	}
	return true;
}

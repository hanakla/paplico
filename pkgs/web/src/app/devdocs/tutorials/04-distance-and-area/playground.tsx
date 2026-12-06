"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Point2D = {
	x: number;
	y: number;
};

type DistanceTestCase = {
	pointP: Point2D;
	distance: number;
	expectedDistance: number;
};

type CpuHarnessOutput = {
	startA: Point2D;
	endB: Point2D;
	distanceCases: DistanceTestCase[];
	ccwPolygon: Point2D[];
	cwPolygon: Point2D[];
	ccwArea: number;
	cwArea: number;
	expectedAbsArea: number;
};

// lint-unused-ignore
export default function Playground() {
	const [halfStrokeWidth, setHalfStrokeWidth] = useState(12);
	const [smoothEdge, setSmoothEdge] = useState(true);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では「1個のクリック位置 P から線分 AB までの距離」を1回計算しました。GPU（ステップ2）では発想を逆転させ、画面のすべてのピクセル input.world がいっせいに「自分から線分 AB までの距離 distanceToLine」を計算します！距離が太さ以内なら色を塗り、境目の 1 ピクセルだけ距離に応じてなめらかに薄くすることで、斜めの線でもギザギザのない美しい線が描けます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="04-distance-and-area-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					editorHeight={520}
					resultLabel="CPU の実行結果（線分までの距離3パターンと、右回り・左回りの面積テスト）"
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuHarnessOutput | null;
						if (!data) return;

						// Upper-left test: segment distance
						helpers.drawLine(data.startA, data.endB, {
							color: "#3a86ff",
							width: 3,
						});
						let allDistancesOk = true;
						for (const testCase of data.distanceCases) {
							const isOk =
								Number.isFinite(testCase.distance) &&
								Math.abs(testCase.distance - testCase.expectedDistance) < 0.5;
							if (!isOk) allDistancesOk = false;
							const circleColor = isOk ? "#10b981" : "#f4a261";
							helpers.drawCircle(
								testCase.pointP,
								Math.max(0, testCase.distance),
								{
									color: circleColor,
									fill: `${circleColor}18`,
									dash: [4, 3],
								},
							);
							helpers.drawPoint(testCase.pointP, {
								color: circleColor,
								radius: 4,
								label: `${testCase.distance.toFixed(1)}`,
							});
						}

						// Lower-right test: CCW vs CW polygon signed areas
						const ccwOk = Math.abs(data.ccwArea - data.expectedAbsArea) < 0.5;
						const cwOk = Math.abs(data.cwArea + data.expectedAbsArea) < 0.5;

						helpers.drawPath(data.ccwPolygon, {
							closed: true,
							color: ccwOk ? "#10b981" : "#94a3b8",
							fill: ccwOk ? "rgb(16 185 129 / 0.2)" : "rgb(148 163 184 / 0.12)",
							width: 2,
						});
						helpers.drawText(
							{ x: -115, y: -135 },
							`左回り面積: ${Math.round(data.ccwArea)}`,
							{ anchor: "center", color: ccwOk ? "#10b981" : "#f4a261" },
						);

						helpers.drawPath(data.cwPolygon, {
							closed: true,
							color: cwOk ? "#e0457b" : "#94a3b8",
							fill: cwOk ? "rgb(224 69 123 / 0.2)" : "rgb(148 163 184 / 0.12)",
							width: 2,
						});
						helpers.drawText(
							{ x: 115, y: -135 },
							`右回り面積: ${Math.round(data.cwArea)}`,
							{ anchor: "center", color: cwOk ? "#e0457b" : "#f4a261" },
						);

						const allPassed = allDistancesOk && ccwOk && cwOk;
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							allPassed
								? "合格！距離の円が線分にぴったり接し、左回り(+)と右回り(−)の面積も一致したよ"
								: "TODO を上から順に埋めて、距離の円と2つの面積を完成させよう",
							{
								anchor: "center",
								color: allPassed ? "#10b981" : "#f4a261",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="04-distance-and-area-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					initialPointer={{ x: 110, y: 55 }}
					uniformParams={[halfStrokeWidth, smoothEdge ? 1 : 0, 0, 0]}
					resultLabel="GPU の実行結果（キャンバス上でマウスを動かすと、線の片端がついてくるよ！）"
					controls={
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-1 flex-col gap-1">
								<span>
									線の半径 halfWidth (params.x): {halfStrokeWidth} px（太さ{" "}
									{halfStrokeWidth * 2} px）
								</span>
								<input
									type="range"
									min="2"
									max="28"
									step="1"
									value={halfStrokeWidth}
									onChange={(event) =>
										setHalfStrokeWidth(Number(event.target.value))
									}
								/>
							</label>
							<label className="inline-flex items-center gap-2 rounded border border-border bg-background px-3 py-2">
								<input
									type="checkbox"
									checked={smoothEdge}
									onChange={(event) => setSmoothEdge(event.target.checked)}
								/>
								<span>フチの1pxをなめらかにする（ギザギザ防止 ON/OFF）</span>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 点と線分の最短距離 ＆ 多角形の符号付き面積（靴紐の公式）を書こう

export type Point = { x: number; y: number };

export function distanceToSegment(
	pointP: Point,
	startA: Point,
	endB: Point,
): number {
	// TODO 1: A から B への横・縦の変化量 lineDiffX, lineDiffY と、
	// A から P への変化量 pointDiffX, pointDiffY を引き算で求めよう
	const lineDiffX = 0;
	const lineDiffY = 0;
	const pointDiffX = 0;
	const pointDiffY = 0;

	// TODO 2: 線分 AB の長さの2乗 lengthSquared を求めよう
	const lengthSquared = 1;

	// TODO 3: 内積 dotProduct を計算して lengthSquared で割り、
	// 垂線の足が A から何割の場所にあるか rawRatio を求めよう
	const dotProduct = 0;
	const rawRatio = lengthSquared === 0 ? 0 : dotProduct / lengthSquared;
	const clampedRatio = Math.max(0, Math.min(1, rawRatio));

	// TODO 4: 線分上で一番近い点 (nearestX, nearestY) を求め、P との距離を Math.hypot で返そう
	const nearestX = startA.x;
	const nearestY = startA.y;
	return Math.hypot(pointP.x - nearestX, pointP.y - nearestY);
}

export function signedPolygonArea(points: Point[]): number {
	let doubleArea = 0;

	for (let index = 0; index < points.length; index++) {
		const currentPoint = points[index];
		const nextPoint = points[(index + 1) % points.length];

		// TODO 1: 靴紐の公式の1辺分 crossTerm を計算して doubleArea に足し合わせよう
		const crossTerm = 0;
		doubleArea += crossTerm;
	}

	// TODO 2: 合計 doubleArea を 2 で割って返そう
	return 0;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

export type Point = { x: number; y: number };

export function distanceToSegment(
	pointP: Point,
	startA: Point,
	endB: Point,
): number {
	// TODO 1: A から B への横・縦の変化量 lineDiffX, lineDiffY と、
	// A から P への変化量 pointDiffX, pointDiffY を引き算で求めよう
	const lineDiffX = endB.x - startA.x;
	const lineDiffY = endB.y - startA.y;
	const pointDiffX = pointP.x - startA.x;
	const pointDiffY = pointP.y - startA.y;

	// TODO 2: 線分 AB の長さの2乗 lengthSquared を求めよう
	const lengthSquared = lineDiffX * lineDiffX + lineDiffY * lineDiffY;

	// TODO 3: 内積 dotProduct を計算して lengthSquared で割り、
	// 垂線の足が A から何割の場所にあるか rawRatio を求めよう
	const dotProduct = pointDiffX * lineDiffX + pointDiffY * lineDiffY;
	const rawRatio = lengthSquared === 0 ? 0 : dotProduct / lengthSquared;
	const clampedRatio = Math.max(0, Math.min(1, rawRatio));

	// TODO 4: 線分上で一番近い点 (nearestX, nearestY) を求め、P との距離を Math.hypot で返そう
	const nearestX = startA.x + lineDiffX * clampedRatio;
	const nearestY = startA.y + lineDiffY * clampedRatio;
	return Math.hypot(pointP.x - nearestX, pointP.y - nearestY);
}

export function signedPolygonArea(points: Point[]): number {
	let doubleArea = 0;

	for (let index = 0; index < points.length; index++) {
		const currentPoint = points[index];
		const nextPoint = points[(index + 1) % points.length];

		// TODO 1: 靴紐の公式の1辺分 crossTerm を計算して doubleArea に足し合わせよう
		const crossTerm =
			currentPoint.x * nextPoint.y - nextPoint.x * currentPoint.y;
		doubleArea += crossTerm;
	}

	// TODO 2: 合計 doubleArea を 2 で割って返そう
	return doubleArea / 2;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (
			typeof distanceToSegment !== "function" ||
			typeof signedPolygonArea !== "function"
		) {
			self.postMessage({
				ok: false,
				error: "distanceToSegment と signedPolygonArea の両方を export してね",
			});
			return;
		}

		const startA = { x: -130, y: 65 };
		const endB = { x: 110, y: 95 };
		const samplePoints = [
			{ x: -195, y: 35 },
			{ x: -15, y: 135 },
			{ x: 170, y: 60 },
		];

		function refDistance(pointP, pointA, pointB) {
			const diffX = pointB.x - pointA.x;
			const diffY = pointB.y - pointA.y;
			const lengthSquared = diffX * diffX + diffY * diffY;
			const ratio = Math.max(
				0,
				Math.min(1, ((pointP.x - pointA.x) * diffX + (pointP.y - pointA.y) * diffY) / lengthSquared),
			);
			return Math.hypot(
				pointP.x - (pointA.x + diffX * ratio),
				pointP.y - (pointA.y + diffY * ratio),
			);
		}

		const distanceCases = samplePoints.map((pointP) => ({
			pointP,
			distance: Number(distanceToSegment(pointP, startA, endB)),
			expectedDistance: refDistance(pointP, startA, endB),
		}));

		const ccwPolygon = [
			{ x: -175, y: -110 },
			{ x: -55, y: -110 },
			{ x: -45, y: -25 },
			{ x: -165, y: -35 },
		];
		const cwPolygon = ccwPolygon
			.map((point) => ({ x: point.x + 230, y: point.y }))
			.reverse();

		let expectedDouble = 0;
		for (let index = 0; index < ccwPolygon.length; index++) {
			const currentPoint = ccwPolygon[index];
			const nextPoint = ccwPolygon[(index + 1) % ccwPolygon.length];
			expectedDouble +=
				currentPoint.x * nextPoint.y - nextPoint.x * currentPoint.y;
		}

		self.postMessage({
			ok: true,
			result: {
				startA,
				endB,
				distanceCases,
				ccwPolygon,
				cwPolygon,
				ccwArea: Number(signedPolygonArea(ccwPolygon)),
				cwArea: Number(signedPolygonArea(cwPolygon)),
				expectedAbsArea: Math.abs(expectedDouble / 2),
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU ピクセルシェーダー): 全ピクセルで線分までの距離を測り、なめらかな太線を描こう！
// uniforms.pointer  : 線の終点 B（マウス位置）
// uniforms.params.x : 線の半分の太さ halfWidth
// uniforms.params.y : 1.0 ならフチをなめらかにする / 0.0 ならくっきり切る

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

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let startA = vec2f(-120.0, -35.0);
	let endB = uniforms.pointer;
	let halfWidth = uniforms.params.x;
	let useSmoothEdge = uniforms.params.y > 0.5;

	// TODO 1: A から B への矢印 lineDiff と、A から今のピクセル input.world への矢印 pointDiff を作ろう
	let lineDiff = vec2f(1.0, 0.0);
	let pointDiff = vec2f(0.0, 0.0);

	// TODO 2: dot(pointDiff, lineDiff) を max(dot(lineDiff, lineDiff), 0.0001) で割り、
	// clamp(..., 0.0, 1.0) で 0.0 〜 1.0 に止めた clampedRatio を求めよう
	let lengthSquared = max(dot(lineDiff, lineDiff), 0.0001);
	let rawRatio = 0.0;
	let clampedRatio = clamp(rawRatio, 0.0, 1.0);

	// TODO 3: 線分上で一番近い点 nearestPoint を求め、input.world からの距離 distanceToLine を測ろう
	let nearestPoint = startA;
	let distanceToLine = 999.0;

	// TODO 4: フチをなめらかにする塗り率 smoothCoverage を
	// clamp(halfWidth - distanceToLine + 0.5, 0.0, 1.0) で計算しよう
	let smoothCoverage = 0.0;
	let hardCoverage = select(0.0, 1.0, distanceToLine <= halfWidth);
	let alpha = select(hardCoverage, smoothCoverage, useSmoothEdge);

	let strokeColor = vec3f(0.23, 0.62, 1.0);
	let backgroundColor = vec3f(0.08, 0.10, 0.14);
	let finalRgb = mix(backgroundColor, strokeColor, alpha);
	return vec4f(finalRgb, 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU ピクセルシェーダー): 解答例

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

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let startA = vec2f(-120.0, -35.0);
	let endB = uniforms.pointer;
	let halfWidth = uniforms.params.x;
	let useSmoothEdge = uniforms.params.y > 0.5;

	// TODO 1: A から B への矢印 lineDiff と、A から今のピクセル input.world への矢印 pointDiff を作ろう
	let lineDiff = endB - startA;
	let pointDiff = input.world - startA;

	// TODO 2: dot(pointDiff, lineDiff) を max(dot(lineDiff, lineDiff), 0.0001) で割り、
	// clamp(..., 0.0, 1.0) で 0.0 〜 1.0 に止めた clampedRatio を求めよう
	let lengthSquared = max(dot(lineDiff, lineDiff), 0.0001);
	let rawRatio = dot(pointDiff, lineDiff) / lengthSquared;
	let clampedRatio = clamp(rawRatio, 0.0, 1.0);

	// TODO 3: 線分上で一番近い点 nearestPoint を求め、input.world からの距離 distanceToLine を測ろう
	let nearestPoint = startA + lineDiff * clampedRatio;
	let distanceToLine = length(input.world - nearestPoint);

	// TODO 4: フチをなめらかにする塗り率 smoothCoverage を
	// clamp(halfWidth - distanceToLine + 0.5, 0.0, 1.0) で計算しよう
	let smoothCoverage = clamp(halfWidth - distanceToLine + 0.5, 0.0, 1.0);
	let hardCoverage = select(0.0, 1.0, distanceToLine <= halfWidth);
	let alpha = select(hardCoverage, smoothCoverage, useSmoothEdge);

	let strokeColor = vec3f(0.23, 0.62, 1.0);
	let backgroundColor = vec3f(0.08, 0.10, 0.14);
	let finalRgb = mix(backgroundColor, strokeColor, alpha);
	return vec4f(finalRgb, 1.0);
}
`;

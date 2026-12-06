"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

// lint-unused-ignore
export default function ArcLengthClosestDemo() {
	const [samplingMode, setSamplingMode] = useState<"arcLength" | "naiveT">(
		"arcLength",
	);
	const [dotCount, setDotCount] = useState(13);

	return (
		<InteractiveDemo
			title="『t 等間隔』と『道のり等間隔』の違い＆いちばん近い点の吸い付きを見よう"
			hint="青い点 Q や制御点 P0〜P3 をドラッグしたり、上のボタンを切り替えてみてね"
			width={580}
			height={360}
			onReset={() => {
				setSamplingMode("arcLength");
				setDotCount(13);
			}}
			initialHandles={[
				{ id: "p0", x: -220, y: -70, label: "P0", color: "#3a86ff" },
				{ id: "p1", x: -205, y: -40, label: "P1(短)", color: "#8b5cf6" },
				{ id: "p2", x: 15, y: 185, label: "P2(長)", color: "#8b5cf6" },
				{ id: "p3", x: 220, y: -60, label: "P3", color: "#3a86ff" },
				{ id: "query", x: -40, y: -45, label: "Q(探す点)", color: "#06b6d4" },
			]}
			controls={
				<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-2">
					<div className="flex flex-col gap-1.5">
						<span>点の並べ方を切り替え：</span>
						<div className="flex gap-1.5">
							<button
								type="button"
								onClick={() => setSamplingMode("naiveT")}
								className={`flex-1 rounded px-2.5 py-1.5 font-semibold transition-colors ${
									samplingMode === "naiveT"
										? "bg-amber-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								① t を等間隔（偏る！）
							</button>
							<button
								type="button"
								onClick={() => setSamplingMode("arcLength")}
								className={`flex-1 rounded px-2.5 py-1.5 font-semibold transition-colors ${
									samplingMode === "arcLength"
										? "bg-emerald-700 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								② 道のりを等間隔（きれい！）
							</button>
						</div>
					</div>
					<label className="flex flex-col justify-center gap-1">
						<span>
							並べる点の数: <strong>{dotCount} 個</strong>
						</span>
						<input
							type="range"
							min="5"
							max="25"
							step="1"
							value={dotCount}
							onChange={(event) => setDotCount(Number(event.target.value))}
						/>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const point0 = handles.p0 ?? { x: -220, y: -70 };
				const point1 = handles.p1 ?? { x: -205, y: -40 };
				const point2 = handles.p2 ?? { x: 15, y: 185 };
				const point3 = handles.p3 ?? { x: 220, y: -60 };
				const queryPoint = handles.query ?? { x: -40, y: -45 };
				const curve: CubicBezier = {
					p0: point0,
					p1: point1,
					p2: point2,
					p3: point3,
				};

				// Handle lines and base curve
				helpers.drawLine(point0, point1, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawLine(point3, point2, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawBezier(curve, {
					color: "rgb(148 163 184 / 0.5)",
					width: 3,
				});

				// Sampled dots along curve
				const sampledDots =
					samplingMode === "arcLength"
						? sampleByArcLengthDemo(curve, dotCount)
						: sampleByNaiveTDemo(curve, dotCount);
				const dotColor = samplingMode === "arcLength" ? "#10b981" : "#f59e0b";
				for (const dot of sampledDots) {
					helpers.drawPoint(dot, { color: dotColor, radius: 5 });
				}

				// Closest point on curve from queryPoint
				const closestT = findClosestCurveTDemo(curve, queryPoint);
				const closestPoint = evaluateBezierDemo(curve, closestT);
				helpers.drawLine(queryPoint, closestPoint, {
					color: "#ec4899",
					width: 2,
					dash: [5, 4],
				});
				helpers.drawPoint(closestPoint, {
					color: "#ec4899",
					radius: 6,
					label: `最近傍点 (t=${closestT.toFixed(2)})`,
				});
			}}
			footer={(handles) => {
				const point0 = handles.p0 ?? { x: -220, y: -70 };
				const point1 = handles.p1 ?? { x: -205, y: -40 };
				const point2 = handles.p2 ?? { x: 15, y: 185 };
				const point3 = handles.p3 ?? { x: 220, y: -60 };
				const queryPoint = handles.query ?? { x: -40, y: -45 };
				const curve: CubicBezier = {
					p0: point0,
					p1: point1,
					p2: point2,
					p3: point3,
				};
				const table = buildArcLengthTableDemo(curve, 80);
				const totalLength = table[table.length - 1]?.distance ?? 0;
				const closestT = findClosestCurveTDemo(curve, queryPoint);
				const closestPoint = evaluateBezierDemo(curve, closestT);
				const minDistance = Math.hypot(
					closestPoint.x - queryPoint.x,
					closestPoint.y - queryPoint.y,
				);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								曲線の全長（弧長）
							</div>
							<div className="font-mono text-sm">
								約 {totalLength.toFixed(1)} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								短い線分の長さを三平方の定理で合計した値
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								1ステップあたりの理想の間隔
							</div>
							<div className="font-mono text-sm">
								{(totalLength / Math.max(1, dotCount - 1)).toFixed(1)} px ずつ
							</div>
							<div className="text-[11px] text-muted-foreground">
								道のり等間隔モードでは全区間がこの長さになります
							</div>
						</div>
						<div className="rounded border border-pink-500/30 bg-pink-500/10 p-2">
							<div className="font-semibold text-pink-700 dark:text-pink-300">
								点 Q から曲線までの最短距離
							</div>
							<div className="font-mono text-sm">
								{minDistance.toFixed(1)} px（t = {closestT.toFixed(3)}）
							</div>
							<div className="text-[11px] text-muted-foreground">
								64分割の粗探し＋5回の半分絞り込みで特定！
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function evaluateBezierDemo(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const oneMinusT3 = oneMinusT2 * oneMinusT;
	const t2 = t * t;
	const t3 = t2 * t;
	return {
		x:
			oneMinusT3 * curve.p0.x +
			3 * oneMinusT2 * t * curve.p1.x +
			3 * oneMinusT * t2 * curve.p2.x +
			t3 * curve.p3.x,
		y:
			oneMinusT3 * curve.p0.y +
			3 * oneMinusT2 * t * curve.p1.y +
			3 * oneMinusT * t2 * curve.p2.y +
			t3 * curve.p3.y,
	};
}

function sampleByNaiveTDemo(curve: CubicBezier, count: number): Vec2[] {
	const points: Vec2[] = [];
	for (let index = 0; index < count; index++) {
		const ratio = count <= 1 ? 0 : index / (count - 1);
		points.push(evaluateBezierDemo(curve, ratio));
	}
	return points;
}

function buildArcLengthTableDemo(curve: CubicBezier, steps: number) {
	const table: { t: number; distance: number }[] = [{ t: 0, distance: 0 }];
	let cumulativeDistance = 0;
	let prevPoint = curve.p0;
	for (let step = 1; step <= steps; step++) {
		const t = step / steps;
		const currentPoint = evaluateBezierDemo(curve, t);
		cumulativeDistance += Math.hypot(
			currentPoint.x - prevPoint.x,
			currentPoint.y - prevPoint.y,
		);
		table.push({ t, distance: cumulativeDistance });
		prevPoint = currentPoint;
	}
	return table;
}

function sampleByArcLengthDemo(curve: CubicBezier, count: number): Vec2[] {
	const table = buildArcLengthTableDemo(curve, 80);
	const totalLength = table[table.length - 1]?.distance ?? 0;
	if (totalLength <= 1e-6 || count <= 1) return [curve.p0];

	const points: Vec2[] = [];
	for (let index = 0; index < count; index++) {
		const targetDistance = (totalLength * index) / (count - 1);
		let leftIndex = 0;
		let rightIndex = table.length - 1;
		while (leftIndex < rightIndex - 1) {
			const middleIndex = Math.floor((leftIndex + rightIndex) / 2);
			if (table[middleIndex].distance <= targetDistance) {
				leftIndex = middleIndex;
			} else {
				rightIndex = middleIndex;
			}
		}
		const entryLow = table[leftIndex];
		const entryHigh = table[rightIndex];
		const span = entryHigh.distance - entryLow.distance;
		const fraction =
			span > 1e-6 ? (targetDistance - entryLow.distance) / span : 0;
		const matchedT = entryLow.t + (entryHigh.t - entryLow.t) * fraction;
		points.push(evaluateBezierDemo(curve, matchedT));
	}
	return points;
}

function findClosestCurveTDemo(curve: CubicBezier, targetPoint: Vec2): number {
	const coarseSamples = 64;
	let bestT = 0;
	let bestDistanceSquared = Number.POSITIVE_INFINITY;
	for (let step = 0; step <= coarseSamples; step++) {
		const t = step / coarseSamples;
		const onCurve = evaluateBezierDemo(curve, t);
		const diffX = onCurve.x - targetPoint.x;
		const diffY = onCurve.y - targetPoint.y;
		const distanceSquared = diffX * diffX + diffY * diffY;
		if (distanceSquared < bestDistanceSquared) {
			bestDistanceSquared = distanceSquared;
			bestT = t;
		}
	}
	let searchStep = 1 / coarseSamples;
	for (let iter = 0; iter < 5; iter++) {
		for (const candidateT of [
			Math.max(0, bestT - searchStep),
			bestT,
			Math.min(1, bestT + searchStep),
		]) {
			const onCurve = evaluateBezierDemo(curve, candidateT);
			const diffX = onCurve.x - targetPoint.x;
			const diffY = onCurve.y - targetPoint.y;
			const distanceSquared = diffX * diffX + diffY * diffY;
			if (distanceSquared < bestDistanceSquared) {
				bestDistanceSquared = distanceSquared;
				bestT = candidateT;
			}
		}
		searchStep *= 0.5;
	}
	return bestT;
}

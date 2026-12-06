"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

// lint-unused-ignore
export default function BezierSplitDemo() {
	const [splitRatio, setSplitRatio] = useState(0.45);
	const [showSplitResult, setShowSplitResult] = useState(true);

	return (
		<InteractiveDemo
			title="4つの点を動かして、3段階の作図と途中カットを観察しよう"
			hint="P0〜P3 をドラッグしたり、割合 t のつまみを動かしたりしてみてね"
			width={580}
			height={350}
			onReset={() => {
				setSplitRatio(0.45);
				setShowSplitResult(true);
			}}
			initialHandles={[
				{ id: "p0", x: -210, y: -90, label: "P0", color: "#3a86ff" },
				{ id: "p1", x: -120, y: 125, label: "P1", color: "#8b5cf6" },
				{ id: "p2", x: 130, y: 120, label: "P2", color: "#8b5cf6" },
				{ id: "p3", x: 210, y: -85, label: "P3", color: "#3a86ff" },
			]}
			controls={
				<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-2">
					<label className="flex flex-col gap-1">
						<span>
							分ける割合 t: <strong>{splitRatio.toFixed(2)}</strong>（t : (1 −
							t) = {splitRatio.toFixed(2)} : {(1 - splitRatio).toFixed(2)}）
						</span>
						<input
							type="range"
							min="0"
							max="1"
							step="0.01"
							value={splitRatio}
							onChange={(event) => setSplitRatio(Number(event.target.value))}
						/>
					</label>
					<label className="flex items-center gap-2 self-center">
						<input
							type="checkbox"
							checked={showSplitResult}
							onChange={(event) => setShowSplitResult(event.target.checked)}
						/>
						<span>カット後の左半分（水色）・右半分（ピンク）を色分け表示</span>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const point0 = handles.p0 ?? { x: -210, y: -90 };
				const point1 = handles.p1 ?? { x: -120, y: 125 };
				const point2 = handles.p2 ?? { x: 130, y: 120 };
				const point3 = handles.p3 ?? { x: 210, y: -85 };

				// Outer control polygon (gray dashed)
				helpers.drawLine(point0, point1, {
					color: "rgb(148 163 184 / 0.55)",
					dash: [4, 4],
				});
				helpers.drawLine(point1, point2, {
					color: "rgb(148 163 184 / 0.55)",
					dash: [4, 4],
				});
				helpers.drawLine(point2, point3, {
					color: "rgb(148 163 184 / 0.55)",
					dash: [4, 4],
				});

				const steps = computeDeCasteljauSteps(
					point0,
					point1,
					point2,
					point3,
					splitRatio,
				);

				if (showSplitResult) {
					const leftCurve: CubicBezier = {
						p0: point0,
						p1: steps.first01,
						p2: steps.second012,
						p3: steps.splitPoint,
					};
					const rightCurve: CubicBezier = {
						p0: steps.splitPoint,
						p1: steps.second123,
						p2: steps.first23,
						p3: point3,
					};
					helpers.drawBezier(leftCurve, { color: "#06b6d4", width: 4 });
					helpers.drawBezier(rightCurve, { color: "#ec4899", width: 4 });
				} else {
					helpers.drawBezier(
						{ p0: point0, p1: point1, p2: point2, p3: point3 },
						{ color: "#3a86ff", width: 3.5 },
					);
				}

				// Level 1 segments and points (green)
				helpers.drawLine(steps.first01, steps.first12, {
					color: "rgb(16 185 129 / 0.75)",
					width: 1.5,
				});
				helpers.drawLine(steps.first12, steps.first23, {
					color: "rgb(16 185 129 / 0.75)",
					width: 1.5,
				});
				helpers.drawPoint(steps.first01, {
					color: "#10b981",
					radius: 4.5,
					label: "Q0",
				});
				helpers.drawPoint(steps.first12, {
					color: "#10b981",
					radius: 4.5,
					label: "Q1",
				});
				helpers.drawPoint(steps.first23, {
					color: "#10b981",
					radius: 4.5,
					label: "Q2",
				});

				// Level 2 segment and points (amber)
				helpers.drawLine(steps.second012, steps.second123, {
					color: "rgb(245 158 11 / 0.9)",
					width: 2,
				});
				helpers.drawPoint(steps.second012, {
					color: "#f59e0b",
					radius: 5,
					label: "R0",
				});
				helpers.drawPoint(steps.second123, {
					color: "#f59e0b",
					radius: 5,
					label: "R1",
				});

				// Level 3 final curve point (red)
				helpers.drawPoint(steps.splitPoint, {
					color: "#ef4444",
					radius: 6.5,
					label: `S (t=${splitRatio.toFixed(2)})`,
				});
			}}
			footer={(handles) => {
				const point0 = handles.p0 ?? { x: -210, y: -90 };
				const point1 = handles.p1 ?? { x: -120, y: 125 };
				const point2 = handles.p2 ?? { x: 130, y: 120 };
				const point3 = handles.p3 ?? { x: 210, y: -85 };
				const steps = computeDeCasteljauSteps(
					point0,
					point1,
					point2,
					point3,
					splitRatio,
				);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								第1段階：緑の3点 (Q0, Q1, Q2)
							</div>
							<div className="text-[11px] text-muted-foreground">
								もとの3本の線分を {splitRatio.toFixed(2)} :{" "}
								{(1 - splitRatio).toFixed(2)} に分けた点
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								第2段階：黄色の2点 (R0, R1)
							</div>
							<div className="text-[11px] text-muted-foreground">
								緑の点を結んだ2本の線分をさらに同じ比で分けた点
							</div>
						</div>
						<div className="rounded border border-rose-500/30 bg-rose-500/10 p-2">
							<div className="font-semibold text-rose-700 dark:text-rose-300">
								第3段階：赤い点 S ({Math.round(steps.splitPoint.x)},{" "}
								{Math.round(steps.splitPoint.y)})
							</div>
							<div className="text-[11px] text-muted-foreground">
								左半分 [P0, Q0, R0, S] と右半分 [S, R1, Q2, P3] の境目！
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function lerpPoint(pointA: Vec2, pointB: Vec2, ratio: number): Vec2 {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

function computeDeCasteljauSteps(
	point0: Vec2,
	point1: Vec2,
	point2: Vec2,
	point3: Vec2,
	ratio: number,
) {
	const first01 = lerpPoint(point0, point1, ratio);
	const first12 = lerpPoint(point1, point2, ratio);
	const first23 = lerpPoint(point2, point3, ratio);
	const second012 = lerpPoint(first01, first12, ratio);
	const second123 = lerpPoint(first12, first23, ratio);
	const splitPoint = lerpPoint(second012, second123, ratio);
	return {
		first01,
		first12,
		first23,
		second012,
		second123,
		splitPoint,
	};
}

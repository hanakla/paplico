"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

// lint-unused-ignore
export default function BezierFlattenDemo() {
	const [tolerance, setTolerance] = useState(4.0);
	const [showChordGuide, setShowChordGuide] = useState(true);

	return (
		<InteractiveDemo
			title="許容誤差を変えて、線分の細かさが自動調整される様子を見よう"
			hint="P0〜P3 をドラッグしたり、許容誤差スライダーを粗く・細かく動かしてみてね"
			width={580}
			height={350}
			onReset={() => {
				setTolerance(4.0);
				setShowChordGuide(true);
			}}
			initialHandles={[
				{ id: "p0", x: -220, y: -60, label: "P0", color: "#3a86ff" },
				{ id: "p1", x: -120, y: 150, label: "P1", color: "#8b5cf6" },
				{ id: "p2", x: 90, y: -150, label: "P2", color: "#8b5cf6" },
				{ id: "p3", x: 220, y: 70, label: "P3", color: "#3a86ff" },
			]}
			controls={
				<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-2">
					<label className="flex flex-col gap-1">
						<span>
							許容誤差 (tolerance): <strong>{tolerance.toFixed(1)} px</strong>
							（左が細かい ⇄ 右が粗い）
						</span>
						<input
							type="range"
							min="0.5"
							max="24"
							step="0.5"
							value={tolerance}
							onChange={(event) => setTolerance(Number(event.target.value))}
						/>
					</label>
					<label className="flex items-center gap-2 self-center">
						<input
							type="checkbox"
							checked={showChordGuide}
							onChange={(event) => setShowChordGuide(event.target.checked)}
						/>
						<span>最初の弦 P0→P3 とハンドルの距離ガイドを表示</span>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const point0 = handles.p0 ?? { x: -220, y: -60 };
				const point1 = handles.p1 ?? { x: -120, y: 150 };
				const point2 = handles.p2 ?? { x: 90, y: -150 };
				const point3 = handles.p3 ?? { x: 220, y: 70 };
				const curve: CubicBezier = {
					p0: point0,
					p1: point1,
					p2: point2,
					p3: point3,
				};

				// Control handle lines
				helpers.drawLine(point0, point1, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawLine(point3, point2, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});

				// True smooth bezier in soft blue underneath
				helpers.drawBezier(curve, {
					color: "rgb(58 134 255 / 0.32)",
					width: 6,
				});

				if (showChordGuide) {
					helpers.drawLine(point0, point3, {
						color: "rgb(245 158 11 / 0.55)",
						dash: [6, 4],
						width: 1.5,
					});
					const foot1 = projectOntoInfiniteLine(point1, point0, point3);
					const foot2 = projectOntoInfiniteLine(point2, point0, point3);
					helpers.drawLine(point1, foot1, {
						color: "rgb(245 158 11 / 0.7)",
						dash: [2, 3],
					});
					helpers.drawLine(point2, foot2, {
						color: "rgb(245 158 11 / 0.7)",
						dash: [2, 3],
					});
				}

				const polyline = flattenAdaptiveDemo(curve, tolerance);
				helpers.drawPath(polyline, {
					color: "#10b981",
					width: 2.5,
				});

				for (const vertex of polyline) {
					helpers.drawPoint(vertex, {
						color: "#ef4444",
						radius: 3.5,
					});
				}
			}}
			footer={(handles) => {
				const point0 = handles.p0 ?? { x: -220, y: -60 };
				const point1 = handles.p1 ?? { x: -120, y: 150 };
				const point2 = handles.p2 ?? { x: 90, y: -150 };
				const point3 = handles.p3 ?? { x: 220, y: 70 };
				const polyline = flattenAdaptiveDemo(
					{ p0: point0, p1: point1, p2: point2, p3: point3 },
					tolerance,
				);
				const segmentCount = Math.max(0, polyline.length - 1);
				const foot1 = projectOntoInfiniteLine(point1, point0, point3);
				const foot2 = projectOntoInfiniteLine(point2, point0, point3);
				const dist1 = Math.hypot(point1.x - foot1.x, point1.y - foot1.y);
				const dist2 = Math.hypot(point2.x - foot2.x, point2.y - foot2.y);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								分割された線分の本数
							</div>
							<div className="font-mono text-sm">
								{segmentCount} 本（頂点 {polyline.length} 個）
							</div>
							<div className="text-[11px] text-muted-foreground">
								急カーブほど増え、直線に近いと 1 本に減ります
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								弦 P0→P3 からの最初の高さ
							</div>
							<div className="font-mono text-sm">
								P1: {dist1.toFixed(1)} px / P2: {dist2.toFixed(1)} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								これが許容誤差 {tolerance.toFixed(1)} px を超えると半分に分割
							</div>
						</div>
						<div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
							<div className="font-semibold text-blue-700 dark:text-blue-300">
								Paplico 本番の基準値
							</div>
							<div className="font-mono text-sm">画面上で 0.25 px</div>
							<div className="text-[11px] text-muted-foreground">
								人間の目では元の曲線と区別がつかない滑らかさ！
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function midPoint(pointA: Vec2, pointB: Vec2): Vec2 {
	return {
		x: (pointA.x + pointB.x) * 0.5,
		y: (pointA.y + pointB.y) * 0.5,
	};
}

function projectOntoInfiniteLine(
	target: Vec2,
	lineStart: Vec2,
	lineEnd: Vec2,
): Vec2 {
	const diffX = lineEnd.x - lineStart.x;
	const diffY = lineEnd.y - lineStart.y;
	const lengthSq = diffX * diffX + diffY * diffY;
	if (lengthSq < 1e-6) return lineStart;
	const projectionRatio =
		((target.x - lineStart.x) * diffX + (target.y - lineStart.y) * diffY) /
		lengthSq;
	return {
		x: lineStart.x + diffX * projectionRatio,
		y: lineStart.y + diffY * projectionRatio,
	};
}

function isFlatEnoughDemo(
	point0: Vec2,
	point1: Vec2,
	point2: Vec2,
	point3: Vec2,
	toleranceSquared: number,
): boolean {
	const chordX = point3.x - point0.x;
	const chordY = point3.y - point0.y;
	const chordLengthSquared = chordX * chordX + chordY * chordY;
	if (chordLengthSquared < 1e-6) {
		const dist1Sq = (point1.x - point0.x) ** 2 + (point1.y - point0.y) ** 2;
		const dist2Sq = (point2.x - point0.x) ** 2 + (point2.y - point0.y) ** 2;
		return Math.max(dist1Sq, dist2Sq) <= toleranceSquared;
	}
	const doubleArea1 =
		chordX * (point0.y - point1.y) - chordY * (point0.x - point1.x);
	const doubleArea2 =
		chordX * (point0.y - point2.y) - chordY * (point0.x - point2.x);
	const dist1Squared = (doubleArea1 * doubleArea1) / chordLengthSquared;
	const dist2Squared = (doubleArea2 * doubleArea2) / chordLengthSquared;
	return Math.max(dist1Squared, dist2Squared) <= toleranceSquared;
}

function flattenAdaptiveDemo(curve: CubicBezier, tolerance: number): Vec2[] {
	const toleranceSquared = tolerance * tolerance;
	const points: Vec2[] = [curve.p0];

	function visit(
		point0: Vec2,
		point1: Vec2,
		point2: Vec2,
		point3: Vec2,
		depth: number,
	) {
		if (
			depth >= 9 ||
			isFlatEnoughDemo(point0, point1, point2, point3, toleranceSquared)
		) {
			points.push(point3);
			return;
		}
		const mid01 = midPoint(point0, point1);
		const mid12 = midPoint(point1, point2);
		const mid23 = midPoint(point2, point3);
		const mid012 = midPoint(mid01, mid12);
		const mid123 = midPoint(mid12, mid23);
		const splitMidPoint = midPoint(mid012, mid123);

		visit(point0, mid01, mid012, splitMidPoint, depth + 1);
		visit(splitMidPoint, mid123, mid23, point3, depth + 1);
	}

	visit(curve.p0, curve.p1, curve.p2, curve.p3, 0);
	return points;
}

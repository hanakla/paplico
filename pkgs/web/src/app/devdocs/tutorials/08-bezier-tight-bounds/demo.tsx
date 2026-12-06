"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	AABB,
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

// lint-unused-ignore
export default function BezierTightBoundsDemo() {
	const [sampleT, setSampleT] = useState(0.35);
	const [showVectors, setShowVectors] = useState(true);

	return (
		<InteractiveDemo
			title="ハンドルを大きく引っ張って、2種類の箱と『進む向き』を比べよう"
			hint="P1 や P2 を外側へドラッグすると、灰色の箱と緑の箱の差がよくわかるよ"
			width={580}
			height={360}
			onReset={() => {
				setSampleT(0.35);
				setShowVectors(true);
			}}
			initialHandles={[
				{ id: "p0", x: -160, y: -70, label: "P0", color: "#3a86ff" },
				{ id: "p1", x: -235, y: 155, label: "P1", color: "#8b5cf6" },
				{ id: "p2", x: 245, y: 145, label: "P2", color: "#8b5cf6" },
				{ id: "p3", x: 140, y: -95, label: "P3", color: "#3a86ff" },
			]}
			controls={
				<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-2">
					<label className="flex flex-col gap-1">
						<span>
							曲線上の位置 t: <strong>{sampleT.toFixed(2)}</strong>
							（赤い丸の場所に合わせると矢印が真横・真縦になるよ）
						</span>
						<input
							type="range"
							min="0"
							max="1"
							step="0.01"
							value={sampleT}
							onChange={(event) => setSampleT(Number(event.target.value))}
						/>
					</label>
					<label className="flex items-center gap-2 self-center">
						<input
							type="checkbox"
							checked={showVectors}
							onChange={(event) => setShowVectors(event.target.checked)}
						/>
						<span>進む向き（オレンジ）と90°回転した法線（水色）を表示</span>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const point0 = handles.p0 ?? { x: -160, y: -70 };
				const point1 = handles.p1 ?? { x: -235, y: 155 };
				const point2 = handles.p2 ?? { x: 245, y: 145 };
				const point3 = handles.p3 ?? { x: 140, y: -95 };
				const curve: CubicBezier = {
					p0: point0,
					p1: point1,
					p2: point2,
					p3: point3,
				};

				// Loose control-point AABB (gray dashed)
				const looseBox = computeControlPointBounds(curve);
				helpers.drawAABB(looseBox, {
					color: "rgb(148 163 184 / 0.7)",
					width: 1.5,
					fill: "rgb(148 163 184 / 0.06)",
				});

				// Tight AABB (solid green rectangle)
				const { box: tightBox, extremaPoints } = computeTightBoundsDemo(curve);
				drawSolidBox(helpers, tightBox, "#10b981", "rgb(16 185 129 / 0.10)");

				// Handle lines and main bezier curve
				helpers.drawLine(point0, point1, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawLine(point3, point2, {
					color: "rgb(139 92 246 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawBezier(curve, { color: "#3a86ff", width: 3 });

				// Extrema points found via quadratic formula
				for (const extremum of extremaPoints) {
					helpers.drawPoint(extremum.point, {
						color: "#ef4444",
						radius: 5.5,
						label: `t=${extremum.t.toFixed(2)}`,
					});
				}

				// Current sample point + tangent & normal arrows
				const currentPoint = evaluateBezierPoint(curve, sampleT);
				if (showVectors) {
					const tangent = evaluateBezierDerivativeDemo(curve, sampleT);
					const tangentLength = Math.hypot(tangent.x, tangent.y);
					if (tangentLength > 1e-4) {
						const unitTangent = {
							x: tangent.x / tangentLength,
							y: tangent.y / tangentLength,
						};
						const unitNormal = {
							x: -unitTangent.y,
							y: unitTangent.x,
						};
						helpers.drawArrow(
							currentPoint,
							{
								x: currentPoint.x + unitTangent.x * 58,
								y: currentPoint.y + unitTangent.y * 58,
							},
							{ color: "#f59e0b", width: 2.5, label: "進む向き (接線)" },
						);
						helpers.drawArrow(
							currentPoint,
							{
								x: currentPoint.x + unitNormal.x * 42,
								y: currentPoint.y + unitNormal.y * 42,
							},
							{ color: "#06b6d4", width: 2.2, label: "90°法線" },
						);
					}
				}
				helpers.drawPoint(currentPoint, {
					color: "#f59e0b",
					radius: 5.5,
				});
			}}
			footer={(handles) => {
				const point0 = handles.p0 ?? { x: -160, y: -70 };
				const point1 = handles.p1 ?? { x: -235, y: 155 };
				const point2 = handles.p2 ?? { x: 245, y: 145 };
				const point3 = handles.p3 ?? { x: 140, y: -95 };
				const curve: CubicBezier = {
					p0: point0,
					p1: point1,
					p2: point2,
					p3: point3,
				};
				const looseBox = computeControlPointBounds(curve);
				const { box: tightBox, extremaPoints } = computeTightBoundsDemo(curve);
				const looseWidth = Math.round(looseBox.max.x - looseBox.min.x);
				const looseHeight = Math.round(looseBox.max.y - looseBox.min.y);
				const tightWidth = Math.round(tightBox.max.x - tightBox.min.x);
				const tightHeight = Math.round(tightBox.max.y - tightBox.min.y);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-slate-500/30 bg-slate-500/10 p-2">
							<div className="font-semibold text-slate-700 dark:text-slate-300">
								制御点だけの箱（灰色の点線）
							</div>
							<div className="font-mono text-sm">
								{looseWidth} × {looseHeight} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								ハンドルの飛び出しまで囲むので大きめ
							</div>
						</div>
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								ぴったりの箱（緑の実線）
							</div>
							<div className="font-mono text-sm">
								{tightWidth} × {tightHeight} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								二次方程式の解の公式で求めた本当の外枠！
							</div>
						</div>
						<div className="rounded border border-rose-500/30 bg-rose-500/10 p-2">
							<div className="font-semibold text-rose-700 dark:text-rose-300">
								見つかった折り返し点（赤丸）
							</div>
							<div className="font-mono text-sm">{extremaPoints.length} 個</div>
							<div className="text-[11px] text-muted-foreground">
								縦または横の進む速さが 0 になる場所
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function drawSolidBox(
	helpers: CanvasHelpers,
	box: AABB,
	strokeColor: string,
	fillColor: string,
) {
	const topLeft = helpers.worldToScreen({ x: box.min.x, y: box.max.y });
	const bottomRight = helpers.worldToScreen({ x: box.max.x, y: box.min.y });
	const boxWidth = bottomRight.x - topLeft.x;
	const boxHeight = bottomRight.y - topLeft.y;
	helpers.ctx.save();
	helpers.ctx.fillStyle = fillColor;
	helpers.ctx.fillRect(topLeft.x, topLeft.y, boxWidth, boxHeight);
	helpers.ctx.strokeStyle = strokeColor;
	helpers.ctx.lineWidth = 2;
	helpers.ctx.strokeRect(topLeft.x, topLeft.y, boxWidth, boxHeight);
	helpers.ctx.restore();
}

function evaluateBezierPoint(curve: CubicBezier, t: number): Vec2 {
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

function evaluateBezierDerivativeDemo(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const t2 = t * t;
	return {
		x:
			3 * oneMinusT2 * (curve.p1.x - curve.p0.x) +
			6 * oneMinusT * t * (curve.p2.x - curve.p1.x) +
			3 * t2 * (curve.p3.x - curve.p2.x),
		y:
			3 * oneMinusT2 * (curve.p1.y - curve.p0.y) +
			6 * oneMinusT * t * (curve.p2.y - curve.p1.y) +
			3 * t2 * (curve.p3.y - curve.p2.y),
	};
}

function solveAxisExtremaDemo(
	val0: number,
	val1: number,
	val2: number,
	val3: number,
): number[] {
	const coeffA = -val0 + 3 * val1 - 3 * val2 + val3;
	const coeffB = 2 * (val0 - 2 * val1 + val2);
	const coeffC = val1 - val0;
	let roots: number[] = [];
	if (Math.abs(coeffA) < 1e-9) {
		if (Math.abs(coeffB) > 1e-9) {
			roots = [-coeffC / coeffB];
		}
	} else {
		const discriminant = coeffB * coeffB - 4 * coeffA * coeffC;
		if (discriminant >= 0) {
			const sqrtDisc = Math.sqrt(discriminant);
			roots = [
				(-coeffB + sqrtDisc) / (2 * coeffA),
				(-coeffB - sqrtDisc) / (2 * coeffA),
			];
		}
	}
	return roots.filter((root) => root > 0.0001 && root < 0.9999);
}

function computeControlPointBounds(curve: CubicBezier): AABB {
	const xs = [curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x];
	const ys = [curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y];
	return {
		min: { x: Math.min(...xs), y: Math.min(...ys) },
		max: { x: Math.max(...xs), y: Math.max(...ys) },
	};
}

function computeTightBoundsDemo(curve: CubicBezier): {
	box: AABB;
	extremaPoints: { t: number; point: Vec2 }[];
} {
	const candidateTs = [
		...solveAxisExtremaDemo(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x),
		...solveAxisExtremaDemo(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y),
	];
	const extremaPoints = candidateTs.map((t) => ({
		t,
		point: evaluateBezierPoint(curve, t),
	}));
	const allPoints = [
		curve.p0,
		curve.p3,
		...extremaPoints.map((entry) => entry.point),
	];
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const point of allPoints) {
		minX = Math.min(minX, point.x);
		minY = Math.min(minY, point.y);
		maxX = Math.max(maxX, point.x);
		maxY = Math.max(maxY, point.y);
	}
	return {
		box: { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } },
		extremaPoints,
	};
}

"use client";

import { useState } from "react";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

type Rgb = [number, number, number];

// lint-unused-ignore
export default function CoonsPatchDemo() {
	const [showColors, setShowColors] = useState(true);
	const [showWarpedStar, setShowWarpedStar] = useState(true);
	const [gridSteps, setGridSteps] = useState(10);

	return (
		<InteractiveDemo
			title="4つのカドと曲がりハンドルを動かして、色と形をグニャッと曲げよう"
			hint="青いカドとピンクの辺ハンドルをドラッグしてみてね"
			width={580}
			height={360}
			onReset={() => {
				setShowColors(true);
				setShowWarpedStar(true);
				setGridSteps(10);
			}}
			initialHandles={INITIAL_HANDLES}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center gap-4">
						<label className="inline-flex cursor-pointer items-center gap-1.5">
							<input
								type="checkbox"
								checked={showColors}
								onChange={(event) => setShowColors(event.target.checked)}
							/>
							<span>4隅の色グラデーションを表示</span>
						</label>
						<label className="inline-flex cursor-pointer items-center gap-1.5">
							<input
								type="checkbox"
								checked={showWarpedStar}
								onChange={(event) => setShowWarpedStar(event.target.checked)}
							/>
							<span>中の星イラストをメッシュワープ変形</span>
						</label>
					</div>
					<label className="flex min-w-[160px] flex-col gap-1">
						<span>
							網目の細かさ: {gridSteps} × {gridSteps}
						</span>
						<input
							type="range"
							min="4"
							max="16"
							step="2"
							value={gridSteps}
							onChange={(event) => setGridSteps(Number(event.target.value))}
						/>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const cornerBottomLeft = handles.c00 ?? { x: -165, y: -115 };
				const cornerBottomRight = handles.c10 ?? { x: 165, y: -115 };
				const cornerTopRight = handles.c11 ?? { x: 165, y: 115 };
				const cornerTopLeft = handles.c01 ?? { x: -165, y: 115 };

				const midBottom = handles.mBottom ?? { x: 0, y: -145 };
				const midRight = handles.mRight ?? { x: 195, y: 0 };
				const midTop = handles.mTop ?? { x: 0, y: 145 };
				const midLeft = handles.mLeft ?? { x: -195, y: 0 };

				const bottomCurve = makeCurveThroughMid(
					cornerBottomLeft,
					midBottom,
					cornerBottomRight,
				);
				const topCurve = makeCurveThroughMid(
					cornerTopLeft,
					midTop,
					cornerTopRight,
				);
				const leftCurve = makeCurveThroughMid(
					cornerBottomLeft,
					midLeft,
					cornerTopLeft,
				);
				const rightCurve = makeCurveThroughMid(
					cornerBottomRight,
					midRight,
					cornerTopRight,
				);

				const sampleSurface = (ratioU: number, ratioV: number): Vec2 =>
					evaluateCoonsPatch(
						bottomCurve,
						topCurve,
						leftCurve,
						rightCurve,
						ratioU,
						ratioV,
					);

				// Draw colored Coons sub-quads
				if (showColors) {
					const { ctx } = helpers;
					ctx.save();
					for (let row = 0; row < gridSteps; row++) {
						const v0 = row / gridSteps;
						const v1 = (row + 1) / gridSteps;
						for (let col = 0; col < gridSteps; col++) {
							const u0 = col / gridSteps;
							const u1 = (col + 1) / gridSteps;
							const quad = [
								helpers.worldToScreen(sampleSurface(u0, v0)),
								helpers.worldToScreen(sampleSurface(u1, v0)),
								helpers.worldToScreen(sampleSurface(u1, v1)),
								helpers.worldToScreen(sampleSurface(u0, v1)),
							];
							const centerU = (u0 + u1) * 0.5;
							const centerV = (v0 + v1) * 0.5;
							const rgb = bilinearColor(centerU, centerV);
							ctx.fillStyle = `rgb(${rgb[0]} ${rgb[1]} ${rgb[2]} / 0.68)`;
							ctx.beginPath();
							ctx.moveTo(quad[0].x, quad[0].y);
							ctx.lineTo(quad[1].x, quad[1].y);
							ctx.lineTo(quad[2].x, quad[2].y);
							ctx.lineTo(quad[3].x, quad[3].y);
							ctx.closePath();
							ctx.fill();
						}
					}
					ctx.restore();
				}

				// Draw iso-u and iso-v grid curves
				const curveSamples = 24;
				for (let step = 1; step < gridSteps; step++) {
					const fixedRatio = step / gridSteps;
					const verticalStrip: Vec2[] = [];
					const horizontalStrip: Vec2[] = [];
					for (let sample = 0; sample <= curveSamples; sample++) {
						const t = sample / curveSamples;
						verticalStrip.push(sampleSurface(fixedRatio, t));
						horizontalStrip.push(sampleSurface(t, fixedRatio));
					}
					const gridColor = showColors
						? helpers.theme.isDark
							? "rgb(255 255 255 / 0.42)"
							: "rgb(15 23 42 / 0.32)"
						: helpers.theme.muted;
					helpers.drawPath(verticalStrip, {
						color: gridColor,
						width: 1,
					});
					helpers.drawPath(horizontalStrip, {
						color: gridColor,
						width: 1,
					});
				}

				// Draw warped star emblem inside the patch
				if (showWarpedStar) {
					const warpedRing: Vec2[] = [];
					const totalStarSamples = 80;
					for (let index = 0; index <= totalStarSamples; index++) {
						const angle = (Math.PI * 2 * index) / totalStarSamples;
						const wave = 0.28 + 0.12 * Math.cos(5 * angle - Math.PI / 2);
						const localU = 0.5 + wave * Math.cos(angle);
						const localV = 0.5 + wave * Math.sin(angle);
						warpedRing.push(sampleSurface(localU, localV));
					}
					helpers.drawPath(warpedRing, {
						closed: true,
						color: "#fef08a",
						fill: "rgb(254 240 138 / 0.30)",
						width: 2.5,
					});

					const warpedCircle: Vec2[] = [];
					for (let index = 0; index <= 40; index++) {
						const angle = (Math.PI * 2 * index) / 40;
						warpedCircle.push(
							sampleSurface(
								0.5 + 0.1 * Math.cos(angle),
								0.5 + 0.1 * Math.sin(angle),
							),
						);
					}
					helpers.drawPath(warpedCircle, {
						closed: true,
						color: "#ffffff",
						width: 1.8,
					});
				}

				// Draw the 4 outer cubic Bezier boundaries
				helpers.drawBezier(bottomCurve, { color: "#60a5fa", width: 2.6 });
				helpers.drawBezier(topCurve, { color: "#60a5fa", width: 2.6 });
				helpers.drawBezier(leftCurve, { color: "#f472b6", width: 2.6 });
				helpers.drawBezier(rightCurve, { color: "#f472b6", width: 2.6 });
			}}
			footer={() => (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>
						式:{" "}
						<code className="rounded bg-muted px-1">
							縦つなぎ + 横つなぎ − 4隅の2回わけ
						</code>{" "}
						だけで4本の曲線すべてにピタッと一致！
					</span>
					<span className="text-muted-foreground">
						中の星マークも同じ (u, v) からメッシュワープ変形しています
					</span>
				</div>
			)}
		/>
	);
}

const INITIAL_HANDLES: DraggableHandle[] = [
	{ id: "c00", x: -160, y: -110, label: "左下", color: "#3b82f6" },
	{ id: "c10", x: 160, y: -110, label: "右下", color: "#10b981" },
	{ id: "c11", x: 155, y: 110, label: "右上", color: "#f59e0b" },
	{ id: "c01", x: -155, y: 110, label: "左上", color: "#ec4899" },
	{ id: "mBottom", x: 0, y: -75, label: "下辺", color: "#a855f7" },
	{ id: "mRight", x: 195, y: 5, label: "右辺", color: "#a855f7" },
	{ id: "mTop", x: 0, y: 138, label: "上辺", color: "#a855f7" },
	{ id: "mLeft", x: -195, y: -5, label: "左辺", color: "#a855f7" },
];

const CORNER_COLORS: {
	bottomLeft: Rgb;
	bottomRight: Rgb;
	topLeft: Rgb;
	topRight: Rgb;
} = {
	bottomLeft: [59, 130, 246],
	bottomRight: [16, 185, 129],
	topLeft: [236, 72, 153],
	topRight: [245, 158, 11],
};

function lerpPoint(pointA: Vec2, pointB: Vec2, ratio: number): Vec2 {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

function makeCurveThroughMid(
	startPoint: Vec2,
	midPoint: Vec2,
	endPoint: Vec2,
): CubicBezier {
	const straightMid = lerpPoint(startPoint, endPoint, 0.5);
	const bendOffset = {
		x: (midPoint.x - straightMid.x) * (4 / 3),
		y: (midPoint.y - straightMid.y) * (4 / 3),
	};
	const baseControl1 = lerpPoint(startPoint, endPoint, 1 / 3);
	const baseControl2 = lerpPoint(startPoint, endPoint, 2 / 3);
	return {
		p0: startPoint,
		p1: {
			x: baseControl1.x + bendOffset.x,
			y: baseControl1.y + bendOffset.y,
		},
		p2: {
			x: baseControl2.x + bendOffset.x,
			y: baseControl2.y + bendOffset.y,
		},
		p3: endPoint,
	};
}

function evalBezierPoint(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const weight0 = oneMinusT * oneMinusT * oneMinusT;
	const weight1 = 3 * oneMinusT * oneMinusT * t;
	const weight2 = 3 * oneMinusT * t * t;
	const weight3 = t * t * t;
	return {
		x:
			weight0 * curve.p0.x +
			weight1 * curve.p1.x +
			weight2 * curve.p2.x +
			weight3 * curve.p3.x,
		y:
			weight0 * curve.p0.y +
			weight1 * curve.p1.y +
			weight2 * curve.p2.y +
			weight3 * curve.p3.y,
	};
}

function evaluateCoonsPatch(
	bottomCurve: CubicBezier,
	topCurve: CubicBezier,
	leftCurve: CubicBezier,
	rightCurve: CubicBezier,
	ratioU: number,
	ratioV: number,
): Vec2 {
	const bottomPoint = evalBezierPoint(bottomCurve, ratioU);
	const topPoint = evalBezierPoint(topCurve, ratioU);
	const ruledVertical = lerpPoint(bottomPoint, topPoint, ratioV);

	const leftPoint = evalBezierPoint(leftCurve, ratioV);
	const rightPoint = evalBezierPoint(rightCurve, ratioV);
	const ruledHorizontal = lerpPoint(leftPoint, rightPoint, ratioU);

	const bottomLinear = lerpPoint(bottomCurve.p0, bottomCurve.p3, ratioU);
	const topLinear = lerpPoint(topCurve.p0, topCurve.p3, ratioU);
	const cornerBilinear = lerpPoint(bottomLinear, topLinear, ratioV);

	return {
		x: ruledVertical.x + ruledHorizontal.x - cornerBilinear.x,
		y: ruledVertical.y + ruledHorizontal.y - cornerBilinear.y,
	};
}

function bilinearColor(ratioU: number, ratioV: number): Rgb {
	const mixChannel = (
		bottomLeft: number,
		bottomRight: number,
		topLeft: number,
		topRight: number,
	) => {
		const bottom = bottomLeft + (bottomRight - bottomLeft) * ratioU;
		const top = topLeft + (topRight - topLeft) * ratioU;
		return Math.round(bottom + (top - bottom) * ratioV);
	};
	return [
		mixChannel(
			CORNER_COLORS.bottomLeft[0],
			CORNER_COLORS.bottomRight[0],
			CORNER_COLORS.topLeft[0],
			CORNER_COLORS.topRight[0],
		),
		mixChannel(
			CORNER_COLORS.bottomLeft[1],
			CORNER_COLORS.bottomRight[1],
			CORNER_COLORS.topLeft[1],
			CORNER_COLORS.topRight[1],
		),
		mixChannel(
			CORNER_COLORS.bottomLeft[2],
			CORNER_COLORS.bottomRight[2],
			CORNER_COLORS.topLeft[2],
			CORNER_COLORS.topRight[2],
		),
	];
}

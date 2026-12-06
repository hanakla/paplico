"use client";

import { useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type {
	AABB,
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

type DemoMode = "intersect" | "eraser" | "sculpt";

type SubdivisionStats = {
	activeBoxes: AABB[];
	intersections: Vec2[];
	checkedCount: number;
	skippedCount: number;
};

// lint-unused-ignore
export default function IntersectionAndSplitDemo() {
	const [demoMode, setDemoMode] = useState<DemoMode>("intersect");
	const [subdivisionDepth, setSubdivisionDepth] = useState(4);
	const [eraserRadius, setEraserRadius] = useState(34);
	const [sculptRadius, setSculptRadius] = useState(95);
	const [sculptStrength, setSculptStrength] = useState(52);

	const selectIntersect = useEventCallback(() => setDemoMode("intersect"));
	const selectEraser = useEventCallback(() => setDemoMode("eraser"));
	const selectSculpt = useEventCallback(() => setDemoMode("sculpt"));

	const handlesForMode = getInitialHandles(demoMode);

	return (
		<InteractiveDemo
			key={demoMode}
			title="曲線の交点・消しゴム分割・粘土押し出しを動かして確かめよう"
			hint="丸いハンドルをドラッグしたり、上のボタンでモードを切り替えたりしてみてね"
			width={580}
			height={350}
			onReset={() => {
				setSubdivisionDepth(4);
				setEraserRadius(34);
				setSculptRadius(95);
				setSculptStrength(52);
			}}
			initialHandles={handlesForMode}
			controls={
				<div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap gap-1.5">
						<button
							type="button"
							onClick={selectIntersect}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								demoMode === "intersect"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① 箱の絞り込みと交点
						</button>
						<button
							type="button"
							onClick={selectEraser}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								demoMode === "eraser"
									? "bg-pink-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② 消しゴムで切る
						</button>
						<button
							type="button"
							onClick={selectSculpt}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								demoMode === "sculpt"
									? "bg-amber-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							③ 粘土みたいに押し出す
						</button>
					</div>

					{demoMode === "intersect" && (
						<label className="flex flex-col gap-1">
							<span>
								箱を半分に切る段階（深さ）: {subdivisionDepth} 段階目（1本を{" "}
								{2 ** subdivisionDepth} 等分）
							</span>
							<input
								type="range"
								min="1"
								max="6"
								step="1"
								value={subdivisionDepth}
								onChange={(event) =>
									setSubdivisionDepth(Number(event.target.value))
								}
							/>
						</label>
					)}

					{demoMode === "eraser" && (
						<label className="flex flex-col gap-1">
							<span>消しゴムの半径: {eraserRadius} px</span>
							<input
								type="range"
								min="16"
								max="65"
								step="1"
								value={eraserRadius}
								onChange={(event) =>
									setEraserRadius(Number(event.target.value))
								}
							/>
						</label>
					)}

					{demoMode === "sculpt" && (
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
							<label className="flex flex-col gap-1">
								<span>ブラシの半径: {sculptRadius} px</span>
								<input
									type="range"
									min="45"
									max="150"
									step="5"
									value={sculptRadius}
									onChange={(event) =>
										setSculptRadius(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>押し出す強さ: {sculptStrength} px</span>
								<input
									type="range"
									min="15"
									max="85"
									step="5"
									value={sculptStrength}
									onChange={(event) =>
										setSculptStrength(Number(event.target.value))
									}
								/>
							</label>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				if (demoMode === "intersect") {
					const curveA = readCurveA(handles);
					const curveB = readCurveB(handles);

					const boxStats = runSubdivisionPreview(
						curveA,
						curveB,
						subdivisionDepth,
					);
					for (const box of boxStats.activeBoxes) {
						helpers.drawAABB(box, {
							color: "rgb(244 162 97 / 0.85)",
							fill: "rgb(244 162 97 / 0.14)",
							width: 1.3,
						});
					}

					helpers.drawBezier(curveA, {
						color: "#3a86ff",
						width: 2.8,
						showHandles: true,
					});
					helpers.drawBezier(curveB, {
						color: "#2a9d8f",
						width: 2.8,
						showHandles: true,
					});

					const exactHits = findAccurateIntersections(curveA, curveB);
					for (const hitPoint of exactHits) {
						drawStarMarker(helpers, hitPoint, "#ff4d6d");
					}
					return;
				}

				if (demoMode === "eraser") {
					const curve = readSingleCurve(handles);
					const eraserCenter = handles.eraser ?? { x: 10, y: 18 };

					// Faint original curve
					helpers.drawBezier(curve, {
						color: "rgb(140 140 155 / 0.35)",
						width: 2,
						showHandles: true,
					});

					const pieces = splitCurveByCircle(curve, eraserCenter, eraserRadius);
					const pieceColors = ["#3a86ff", "#2a9d8f", "#f4a261"];
					pieces.forEach((piecePoints, pieceIndex) => {
						const color = pieceColors[pieceIndex % pieceColors.length];
						helpers.drawPath(piecePoints, { color, width: 3.5 });
						const firstPoint = piecePoints[0];
						const lastPoint = piecePoints.at(-1);
						if (firstPoint) {
							helpers.drawPoint(firstPoint, { color, radius: 4.5 });
						}
						if (lastPoint) {
							helpers.drawPoint(lastPoint, { color, radius: 4.5 });
						}
					});

					helpers.drawCircle(eraserCenter, eraserRadius, {
						color: "#e0457b",
						fill: "rgb(224 69 123 / 0.16)",
						dash: [5, 4],
						width: 2,
					});
					return;
				}

				// Sculpt mode
				const baseCurve = readSingleCurve(handles);
				const brushCenter = handles.sculpt ?? { x: 0, y: -35 };

				helpers.drawBezier(baseCurve, {
					color: "rgb(140 140 155 / 0.35)",
					width: 2,
				});

				const sculptedPoints = sampleSculptedCurve(
					baseCurve,
					brushCenter,
					sculptRadius,
					sculptStrength,
				);
				helpers.drawPath(sculptedPoints, {
					color: "#f4a261",
					width: 3.5,
				});

				helpers.drawCircle(brushCenter, sculptRadius, {
					color: "#f4a261",
					fill: "rgb(244 162 97 / 0.12)",
					dash: [5, 4],
					width: 1.8,
				});
			}}
			footer={(handles) => {
				if (demoMode === "intersect") {
					const curveA = readCurveA(handles);
					const curveB = readCurveB(handles);
					const boxStats = runSubdivisionPreview(
						curveA,
						curveB,
						subdivisionDepth,
					);
					const exactHits = findAccurateIntersections(curveA, curveB);
					return (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>
								赤い星（交点）: <strong>{exactHits.length} 個</strong>
							</span>
							<span>
								生き残った箱のペア:{" "}
								<strong className="text-amber-800 dark:text-amber-300">
									{boxStats.activeBoxes.length} 箱
								</strong>{" "}
								（重ならずスキップした回数:{" "}
								<strong className="text-emerald-800 dark:text-emerald-300">
									{boxStats.skippedCount} 回
								</strong>
								）
							</span>
						</div>
					);
				}

				if (demoMode === "eraser") {
					const curve = readSingleCurve(handles);
					const eraserCenter = handles.eraser ?? { x: 10, y: 18 };
					const pieces = splitCurveByCircle(curve, eraserCenter, eraserRadius);
					return (
						<div>
							ピンクの丸（消しゴム）を線の上に重ねると、消えた区間で切り離されて{" "}
							<strong className="text-blue-700 dark:text-blue-300">
								{pieces.length} 本
							</strong>{" "}
							の別々のパスに分かれます。
						</div>
					);
				}

				return (
					<div>
						オレンジの丸（ブラシ）を線に近づけると、中心に近い点ほど{" "}
						<code>(1 − (distance ÷ radius)²)²</code>{" "}
						の重みでなめらかに押し出されます。
					</div>
				);
			}}
		/>
	);
}

function getInitialHandles(mode: DemoMode): DraggableHandle[] {
	if (mode === "intersect") {
		return [
			{ id: "a0", x: -200, y: -90, label: "A始", color: "#3a86ff" },
			{ id: "a1", x: -70, y: 145, label: "A1", color: "#3a86ff" },
			{ id: "a2", x: 90, y: 135, label: "A2", color: "#3a86ff" },
			{ id: "a3", x: 205, y: -85, label: "A終", color: "#3a86ff" },
			{ id: "b0", x: -195, y: 85, label: "B始", color: "#2a9d8f" },
			{ id: "b1", x: -60, y: -140, label: "B1", color: "#2a9d8f" },
			{ id: "b2", x: 95, y: 140, label: "B2", color: "#2a9d8f" },
			{ id: "b3", x: 205, y: -20, label: "B終", color: "#2a9d8f" },
		];
	}
	if (mode === "eraser") {
		return [
			{ id: "c0", x: -210, y: -50, label: "始点", color: "#3a86ff" },
			{ id: "c1", x: -70, y: 130, label: "制御1", color: "#6c757d" },
			{ id: "c2", x: 80, y: -120, label: "制御2", color: "#6c757d" },
			{ id: "c3", x: 210, y: 60, label: "終点", color: "#3a86ff" },
			{ id: "eraser", x: -10, y: 12, label: "消しゴム", color: "#e0457b" },
		];
	}
	return [
		{ id: "c0", x: -220, y: 0, label: "始点", color: "#6c757d" },
		{ id: "c1", x: -80, y: 70, label: "制御1", color: "#6c757d" },
		{ id: "c2", x: 80, y: -70, label: "制御2", color: "#6c757d" },
		{ id: "c3", x: 220, y: 0, label: "終点", color: "#6c757d" },
		{ id: "sculpt", x: -15, y: -38, label: "ブラシ", color: "#f4a261" },
	];
}

function readCurveA(handles: Record<string, Vec2>): CubicBezier {
	return {
		p0: handles.a0 ?? { x: -200, y: -90 },
		p1: handles.a1 ?? { x: -70, y: 145 },
		p2: handles.a2 ?? { x: 90, y: 135 },
		p3: handles.a3 ?? { x: 205, y: -85 },
	};
}

function readCurveB(handles: Record<string, Vec2>): CubicBezier {
	return {
		p0: handles.b0 ?? { x: -195, y: 85 },
		p1: handles.b1 ?? { x: -60, y: -140 },
		p2: handles.b2 ?? { x: 95, y: 140 },
		p3: handles.b3 ?? { x: 205, y: -20 },
	};
}

function readSingleCurve(handles: Record<string, Vec2>): CubicBezier {
	return {
		p0: handles.c0 ?? { x: -210, y: -50 },
		p1: handles.c1 ?? { x: -70, y: 130 },
		p2: handles.c2 ?? { x: 80, y: -120 },
		p3: handles.c3 ?? { x: 210, y: 60 },
	};
}

function lerpVec(pointA: Vec2, pointB: Vec2, ratio: number): Vec2 {
	return {
		x: pointA.x + (pointB.x - pointA.x) * ratio,
		y: pointA.y + (pointB.y - pointA.y) * ratio,
	};
}

function splitBezierHalf(curve: CubicBezier): [CubicBezier, CubicBezier] {
	const mid01 = lerpVec(curve.p0, curve.p1, 0.5);
	const mid12 = lerpVec(curve.p1, curve.p2, 0.5);
	const mid23 = lerpVec(curve.p2, curve.p3, 0.5);
	const mid012 = lerpVec(mid01, mid12, 0.5);
	const mid123 = lerpVec(mid12, mid23, 0.5);
	const center = lerpVec(mid012, mid123, 0.5);
	return [
		{ p0: curve.p0, p1: mid01, p2: mid012, p3: center },
		{ p0: center, p1: mid123, p2: mid23, p3: curve.p3 },
	];
}

function computeBezierBox(curve: CubicBezier): AABB {
	const xs = [curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x];
	const ys = [curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y];
	return {
		min: { x: Math.min(...xs), y: Math.min(...ys) },
		max: { x: Math.max(...xs), y: Math.max(...ys) },
	};
}

function boxesOverlap(boxA: AABB, boxB: AABB): boolean {
	return (
		boxA.max.x >= boxB.min.x &&
		boxA.min.x <= boxB.max.x &&
		boxA.max.y >= boxB.min.y &&
		boxA.min.y <= boxB.max.y
	);
}

function runSubdivisionPreview(
	curveA: CubicBezier,
	curveB: CubicBezier,
	targetDepth: number,
): SubdivisionStats {
	const activeBoxes: AABB[] = [];
	const intersections: Vec2[] = [];
	let checkedCount = 0;
	let skippedCount = 0;

	const visit = (
		pieceA: CubicBezier,
		pieceB: CubicBezier,
		currentDepth: number,
	) => {
		checkedCount++;
		const boxA = computeBezierBox(pieceA);
		const boxB = computeBezierBox(pieceB);
		if (!boxesOverlap(boxA, boxB)) {
			skippedCount++;
			return;
		}
		if (currentDepth >= targetDepth) {
			activeBoxes.push(boxA, boxB);
			intersections.push({
				x: (boxA.min.x + boxA.max.x) * 0.5,
				y: (boxA.min.y + boxA.max.y) * 0.5,
			});
			return;
		}
		const [leftA, rightA] = splitBezierHalf(pieceA);
		const [leftB, rightB] = splitBezierHalf(pieceB);
		visit(leftA, leftB, currentDepth + 1);
		visit(leftA, rightB, currentDepth + 1);
		visit(rightA, leftB, currentDepth + 1);
		visit(rightA, rightB, currentDepth + 1);
	};

	visit(curveA, curveB, 0);
	return { activeBoxes, intersections, checkedCount, skippedCount };
}

function findAccurateIntersections(
	curveA: CubicBezier,
	curveB: CubicBezier,
): Vec2[] {
	const rawHits = runSubdivisionPreview(curveA, curveB, 9).intersections;
	const merged: Vec2[] = [];
	for (const candidate of rawHits) {
		const nearExisting = merged.find(
			(existing) =>
				Math.hypot(existing.x - candidate.x, existing.y - candidate.y) < 5,
		);
		if (!nearExisting) {
			merged.push(candidate);
		}
	}
	return merged;
}

function evaluateBezier(curve: CubicBezier, ratio: number): Vec2 {
	const oneMinus = 1 - ratio;
	const weight0 = oneMinus * oneMinus * oneMinus;
	const weight1 = 3 * oneMinus * oneMinus * ratio;
	const weight2 = 3 * oneMinus * ratio * ratio;
	const weight3 = ratio * ratio * ratio;
	return {
		x:
			curve.p0.x * weight0 +
			curve.p1.x * weight1 +
			curve.p2.x * weight2 +
			curve.p3.x * weight3,
		y:
			curve.p0.y * weight0 +
			curve.p1.y * weight1 +
			curve.p2.y * weight2 +
			curve.p3.y * weight3,
	};
}

function splitCurveByCircle(
	curve: CubicBezier,
	circleCenter: Vec2,
	radius: number,
): Vec2[][] {
	const sampleCount = 120;
	const pieces: Vec2[][] = [];
	let currentPiece: Vec2[] = [];

	for (let step = 0; step <= sampleCount; step++) {
		const ratio = step / sampleCount;
		const samplePoint = evaluateBezier(curve, ratio);
		const distance = Math.hypot(
			samplePoint.x - circleCenter.x,
			samplePoint.y - circleCenter.y,
		);
		if (distance > radius) {
			currentPiece.push(samplePoint);
		} else if (currentPiece.length > 1) {
			pieces.push(currentPiece);
			currentPiece = [];
		} else {
			currentPiece = [];
		}
	}

	if (currentPiece.length > 1) {
		pieces.push(currentPiece);
	}
	return pieces;
}

function sampleSculptedCurve(
	curve: CubicBezier,
	brushCenter: Vec2,
	brushRadius: number,
	pushStrength: number,
): Vec2[] {
	const sampleCount = 96;
	const result: Vec2[] = [];
	for (let step = 0; step <= sampleCount; step++) {
		const ratio = step / sampleCount;
		const originalPoint = evaluateBezier(curve, ratio);
		const diffX = originalPoint.x - brushCenter.x;
		const diffY = originalPoint.y - brushCenter.y;
		const distance = Math.hypot(diffX, diffY);
		if (distance >= brushRadius) {
			result.push(originalPoint);
			continue;
		}
		const normalized = distance / brushRadius;
		const oneMinusSq = 1 - normalized * normalized;
		const weight = oneMinusSq * oneMinusSq;
		const safeDist = Math.max(distance, 0.001);
		result.push({
			x: originalPoint.x + (diffX / safeDist) * pushStrength * weight,
			y: originalPoint.y + (diffY / safeDist) * pushStrength * weight,
		});
	}
	return result;
}

function drawStarMarker(
	helpers: CanvasHelpers,
	point: Vec2,
	color: string,
): void {
	const screenPoint = helpers.worldToScreen(point);
	const context = helpers.ctx;
	context.save();
	context.fillStyle = color;
	context.strokeStyle = "#ffffff";
	context.lineWidth = 1.8;
	context.beginPath();
	const spikes = 5;
	const outerRadius = 8;
	const innerRadius = 3.8;
	for (let index = 0; index < spikes * 2; index++) {
		const radius = index % 2 === 0 ? outerRadius : innerRadius;
		const angle = (Math.PI * index) / spikes - Math.PI / 2;
		const plotX = screenPoint.x + Math.cos(angle) * radius;
		const plotY = screenPoint.y + Math.sin(angle) * radius;
		if (index === 0) {
			context.moveTo(plotX, plotY);
		} else {
			context.lineTo(plotX, plotY);
		}
	}
	context.closePath();
	context.fill();
	context.stroke();
	context.restore();
}

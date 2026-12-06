"use client";

import { useState } from "react";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type EarStep = {
	triangle: [Vec2, Vec2, Vec2];
	indices: [number, number, number];
	remainingBefore: number[];
	reflexIndices: number[];
	earVertexIndex: number;
};

// lint-unused-ignore
export default function EarClippingDemo() {
	const [clipCount, setClipCount] = useState(2);

	const totalVertices = INITIAL_HANDLES.length;
	const maxSteps = totalVertices - 2;

	return (
		<InteractiveDemo
			title="王冠のカドを動かして、耳が1枚ずつ切れる様子を見よう"
			hint="青い丸をドラッグして形を変えたり、ボタンで1枚ずつ切り進めたりしてみてね"
			width={580}
			height={350}
			onReset={() => {
				setClipCount(2);
			}}
			initialHandles={INITIAL_HANDLES}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<label className="flex min-w-[200px] flex-1 flex-col gap-1">
						<span>
							切り分けた三角形の枚数: {clipCount} / {maxSteps} 枚
						</span>
						<input
							type="range"
							min="0"
							max={maxSteps}
							step="1"
							value={clipCount}
							onChange={(event) => setClipCount(Number(event.target.value))}
						/>
					</label>
					<div className="flex items-center gap-1.5">
						<button
							type="button"
							onClick={() => setClipCount((prev) => Math.max(0, prev - 1))}
							disabled={clipCount <= 0}
							className="rounded border border-border bg-background px-2.5 py-1 text-foreground hover:bg-muted-hover disabled:opacity-40"
						>
							◀ 1枚もどす
						</button>
						<button
							type="button"
							onClick={() =>
								setClipCount((prev) => Math.min(maxSteps, prev + 1))
							}
							disabled={clipCount >= maxSteps}
							className="rounded border border-border bg-background px-2.5 py-1 text-foreground hover:bg-muted-hover disabled:opacity-40"
						>
							1枚切る ▶
						</button>
						<button
							type="button"
							onClick={() => setClipCount(maxSteps)}
							className="rounded border border-emerald-700 bg-emerald-700 px-2.5 py-1 font-medium text-white hover:bg-emerald-800"
						>
							ぜんぶ切る
						</button>
					</div>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const polygonPoints = INITIAL_HANDLES.map(
					(handle) => handles[handle.id] ?? { x: handle.x, y: handle.y },
				);
				const trace = traceEarClipping(polygonPoints);

				// Draw already-clipped ear triangles
				const visibleCount = Math.min(clipCount, trace.steps.length);
				for (let stepIdx = 0; stepIdx < visibleCount; stepIdx++) {
					const step = trace.steps[stepIdx];
					const paletteColor =
						TRIANGLE_COLORS[stepIdx % TRIANGLE_COLORS.length];
					helpers.drawPath(step.triangle, {
						closed: true,
						color: paletteColor.stroke,
						fill: paletteColor.fill,
						width: 1.8,
					});
					const centerPoint = {
						x:
							(step.triangle[0].x + step.triangle[1].x + step.triangle[2].x) /
							3,
						y:
							(step.triangle[0].y + step.triangle[1].y + step.triangle[2].y) /
							3,
					};
					helpers.drawText(centerPoint, `#${stepIdx + 1}`, {
						anchor: "center",
						color: paletteColor.stroke,
						size: 12,
					});
				}

				// Draw remaining polygon and next candidate ear
				const nextStep = trace.steps[visibleCount];
				if (nextStep) {
					const remainingPoly = nextStep.remainingBefore.map(
						(vertIdx) => polygonPoints[vertIdx],
					);
					helpers.drawPath(remainingPoly, {
						closed: true,
						color: "#94a3b8",
						fill: "rgb(148 163 184 / 0.10)",
						width: 2.2,
					});

					// Highlight next ear to cut
					helpers.drawPath(nextStep.triangle, {
						closed: true,
						color: "#10b981",
						fill: "rgb(16 185 129 / 0.28)",
						width: 2.5,
					});
					helpers.drawLine(nextStep.triangle[0], nextStep.triangle[2], {
						color: "#10b981",
						width: 2.2,
						dash: [6, 4],
					});

					// Mark reflex (concave) vertices in red
					for (const reflexIdx of nextStep.reflexIndices) {
						helpers.drawCircle(polygonPoints[reflexIdx], 13, {
							color: "#ef4444",
							fill: "rgb(239 68 68 / 0.22)",
							width: 2,
						});
					}
					// Mark the chosen ear tip in bright green
					helpers.drawCircle(polygonPoints[nextStep.earVertexIndex], 14, {
						color: "#10b981",
						fill: "rgb(16 185 129 / 0.25)",
						width: 2.5,
					});
				} else if (!trace.completed) {
					helpers.drawPath(polygonPoints, {
						closed: true,
						color: "#ef4444",
						fill: "rgb(239 68 68 / 0.12)",
						width: 2,
					});
					helpers.drawText(
						{ x: 0, y: -helpers.height / 2 + 22 },
						"辺同士が交差しているため耳が見つかりません。頂点を少し戻してみてね！",
						{ anchor: "center", color: "#f87171" },
					);
				}
			}}
			footer={(handles) => {
				const polygonPoints = INITIAL_HANDLES.map(
					(handle) => handles[handle.id] ?? { x: handle.x, y: handle.y },
				);
				const trace = traceEarClipping(polygonPoints);
				const nextStep = trace.steps[Math.min(clipCount, trace.steps.length)];

				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap items-center gap-3">
							<span className="inline-flex items-center gap-1.5">
								<span className="inline-block size-3 rounded-full bg-emerald-500" />
								<span>次に切る「耳」（出っ張っていて中に点がない）</span>
							</span>
							<span className="inline-flex items-center gap-1.5">
								<span className="inline-block size-3 rounded-full bg-red-500" />
								<span>へこんだカド（切ると外にはみ出す）</span>
							</span>
						</div>
						<div className="font-mono text-xs text-muted-foreground">
							{nextStep
								? `次の耳: (${nextStep.indices.join(", ")})`
								: trace.completed
									? `完了！ 7 − 2 = ${trace.steps.length} 個の三角形に分割`
									: "辺が交差しています"}
						</div>
					</div>
				);
			}}
		/>
	);
}

const INITIAL_HANDLES: DraggableHandle[] = [
	{ id: "v0", x: -170, y: -105, label: "0", color: "#3a86ff" },
	{ id: "v1", x: 170, y: -105, label: "1", color: "#3a86ff" },
	{ id: "v2", x: 195, y: 95, label: "2", color: "#3a86ff" },
	{ id: "v3", x: 75, y: 10, label: "3", color: "#3a86ff" },
	{ id: "v4", x: 0, y: 120, label: "4", color: "#3a86ff" },
	{ id: "v5", x: -75, y: 10, label: "5", color: "#3a86ff" },
	{ id: "v6", x: -195, y: 95, label: "6", color: "#3a86ff" },
];

const TRIANGLE_COLORS = [
	{ stroke: "#3b82f6", fill: "rgb(59 130 246 / 0.25)" },
	{ stroke: "#f59e0b", fill: "rgb(245 158 11 / 0.25)" },
	{ stroke: "#a855f7", fill: "rgb(168 85 247 / 0.25)" },
	{ stroke: "#ec4899", fill: "rgb(236 72 153 / 0.25)" },
	{ stroke: "#06b6d4", fill: "rgb(6 182 212 / 0.25)" },
];

function signedPolygonArea(points: Vec2[]): number {
	let doubleArea = 0;
	for (let index = 0; index < points.length; index++) {
		const current = points[index];
		const next = points[(index + 1) % points.length];
		doubleArea += current.x * next.y - next.x * current.y;
	}
	return doubleArea * 0.5;
}

function turnCrossProduct(pointA: Vec2, pointB: Vec2, pointC: Vec2): number {
	const edge1X = pointB.x - pointA.x;
	const edge1Y = pointB.y - pointA.y;
	const edge2X = pointC.x - pointB.x;
	const edge2Y = pointC.y - pointB.y;
	return edge1X * edge2Y - edge1Y * edge2X;
}

function isPointInsideTriangle(
	testPoint: Vec2,
	triA: Vec2,
	triB: Vec2,
	triC: Vec2,
): boolean {
	const cross1 = turnCrossProduct(triA, triB, testPoint);
	const cross2 = turnCrossProduct(triB, triC, testPoint);
	const cross3 = turnCrossProduct(triC, triA, testPoint);
	const hasNegative = cross1 < -1e-6 || cross2 < -1e-6 || cross3 < -1e-6;
	const hasPositive = cross1 > 1e-6 || cross2 > 1e-6 || cross3 > 1e-6;
	return !(hasNegative && hasPositive);
}

function traceEarClipping(points: Vec2[]): {
	steps: EarStep[];
	completed: boolean;
} {
	const steps: EarStep[] = [];
	if (points.length < 3) return { steps, completed: false };

	const orientationSign = signedPolygonArea(points) >= 0 ? 1 : -1;
	const remaining = points.map((_, idx) => idx);
	if (orientationSign < 0) {
		remaining.reverse();
	}

	let safetyCounter = 0;
	while (remaining.length > 3 && safetyCounter < 100) {
		safetyCounter++;
		const reflexIndices: number[] = [];
		for (let slot = 0; slot < remaining.length; slot++) {
			const prevIdx =
				remaining[(slot + remaining.length - 1) % remaining.length];
			const currIdx = remaining[slot];
			const nextIdx = remaining[(slot + 1) % remaining.length];
			if (
				turnCrossProduct(points[prevIdx], points[currIdx], points[nextIdx]) <=
				1e-6
			) {
				reflexIndices.push(currIdx);
			}
		}

		let foundEar = false;
		for (let slot = 0; slot < remaining.length; slot++) {
			const prevIdx =
				remaining[(slot + remaining.length - 1) % remaining.length];
			const currIdx = remaining[slot];
			const nextIdx = remaining[(slot + 1) % remaining.length];
			const prevPoint = points[prevIdx];
			const currPoint = points[currIdx];
			const nextPoint = points[nextIdx];

			if (turnCrossProduct(prevPoint, currPoint, nextPoint) <= 1e-6) {
				continue;
			}

			let blocked = false;
			for (const otherIdx of remaining) {
				if (
					otherIdx === prevIdx ||
					otherIdx === currIdx ||
					otherIdx === nextIdx
				) {
					continue;
				}
				if (
					isPointInsideTriangle(
						points[otherIdx],
						prevPoint,
						currPoint,
						nextPoint,
					)
				) {
					blocked = true;
					break;
				}
			}

			if (!blocked) {
				steps.push({
					triangle: [prevPoint, currPoint, nextPoint],
					indices: [prevIdx, currIdx, nextIdx],
					remainingBefore: [...remaining],
					reflexIndices,
					earVertexIndex: currIdx,
				});
				remaining.splice(slot, 1);
				foundEar = true;
				break;
			}
		}

		if (!foundEar) {
			return { steps, completed: false };
		}
	}

	if (remaining.length === 3) {
		const [idx0, idx1, idx2] = remaining;
		steps.push({
			triangle: [points[idx0], points[idx1], points[idx2]],
			indices: [idx0, idx1, idx2],
			remainingBefore: [...remaining],
			reflexIndices: [],
			earVertexIndex: idx1,
		});
	}

	return { steps, completed: true };
}

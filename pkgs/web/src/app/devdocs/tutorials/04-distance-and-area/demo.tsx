"use client";

import { RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type DemoTab = "distance" | "area";

type SegmentProjection = {
	rawRatio: number;
	clampedRatio: number;
	nearestPoint: Vec2;
	distance: number;
};

// lint-unused-ignore
export default function DistanceAndAreaDemo() {
	const [tab, setTab] = useState<DemoTab>("distance");
	const [reversedHandles, setReversedHandles] = useState<
		DraggableHandle[] | null
	>(null);
	const [reverseVersion, setReverseVersion] = useState(0);
	const [showTrapezoids, setShowTrapezoids] = useState(false);
	const latestPolyMapRef = useRef<Record<string, Vec2>>(
		handlesToMap(INITIAL_POLYGON_HANDLES),
	);

	const handleReset = useEventCallback(() => {
		latestPolyMapRef.current = handlesToMap(INITIAL_POLYGON_HANDLES);
		setReversedHandles(null);
		setShowTrapezoids(false);
	});

	const handleReverseOrder = useEventCallback(() => {
		const latest = latestPolyMapRef.current;
		const currentPositions = POLYGON_IDS.map(
			(id, index) => latest[id] ?? INITIAL_POLYGON_HANDLES[index],
		);
		const reversedPositions = [...currentPositions].reverse();
		const nextHandles: DraggableHandle[] = POLYGON_IDS.map((id, index) => ({
			id,
			x: reversedPositions[index].x,
			y: reversedPositions[index].y,
			label: `V${index + 1}`,
			color: "#3a86ff",
		}));
		latestPolyMapRef.current = handlesToMap(nextHandles);
		setReversedHandles(nextHandles);
		setReverseVersion((prev) => prev + 1);
	});

	return (
		<InteractiveDemo
			title={
				tab === "distance"
					? "点 P をドラッグして、線分 AB への垂線と最短距離を見てみよう"
					: "頂点をドラッグしたり順番を逆回りにしたりして、面積の符号を見よう"
			}
			hint="丸いハンドルを自由に動かしてみてね"
			width={580}
			height={350}
			initialHandles={
				tab === "distance" ? INITIAL_DISTANCE_HANDLES : INITIAL_POLYGON_HANDLES
			}
			overrideHandles={tab === "area" ? reversedHandles : null}
			overrideVersion={reverseVersion}
			onReset={handleReset}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							onClick={() => setTab("distance")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								tab === "distance"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① 点と線分の最短距離
						</button>
						<button
							type="button"
							onClick={() => setTab("area")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								tab === "area"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② 右回り・左回りの面積（靴紐の公式）
						</button>
					</div>

					{tab === "area" && (
						<div className="flex flex-wrap items-center gap-2">
							<button
								type="button"
								onClick={handleReverseOrder}
								className="inline-flex items-center gap-1 rounded border border-border bg-amber-500/15 px-2.5 py-1 font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/25"
							>
								<RefreshCw size={13} />
								頂点のたどり順を逆回りにする
							</button>
							<label className="inline-flex items-center gap-1.5 text-muted-foreground">
								<input
									type="checkbox"
									checked={showTrapezoids}
									onChange={(event) => setShowTrapezoids(event.target.checked)}
								/>
								<span>x軸への台形を表示</span>
							</label>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				if (tab === "distance") {
					const startA = handles.pointA ?? { x: -120, y: -35 };
					const endB = handles.pointB ?? { x: 120, y: 45 };
					const pointP = handles.pointP ?? { x: -20, y: 95 };
					drawDistanceScene(helpers, startA, endB, pointP);
					return;
				}

				latestPolyMapRef.current = handles;
				const vertices = POLYGON_IDS.map(
					(id, index) => handles[id] ?? INITIAL_POLYGON_HANDLES[index],
				);
				drawAreaScene(helpers, vertices, showTrapezoids);
			}}
			footer={(handles) => {
				if (tab === "distance") {
					const startA = handles.pointA ?? { x: -120, y: -35 };
					const endB = handles.pointB ?? { x: 120, y: 45 };
					const pointP = handles.pointP ?? { x: -20, y: 95 };
					const info = projectPointToSegment(pointP, startA, endB);

					const statusLabel =
						info.rawRatio < 0
							? "端 A より手前なので ratio = 0（点 A）でストップ"
							: info.rawRatio > 1
								? "端 B より奥なので ratio = 1（点 B）でストップ"
								: "0 ≤ ratio ≤ 1 なので線分の途中に垂線がぴったり着地！";

					return (
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
							<div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
								<div className="font-semibold text-blue-700 dark:text-blue-300">
									止める前の割合 (rawRatio)
								</div>
								<div className="font-mono text-sm">
									{info.rawRatio.toFixed(2)}
								</div>
							</div>
							<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
								<div className="font-semibold text-amber-800 dark:text-amber-300">
									0〜1 で止めた割合 (clampedRatio)
								</div>
								<div className="font-mono text-sm">
									{info.clampedRatio.toFixed(2)}
								</div>
								<div className="text-[11px] text-muted-foreground">
									{statusLabel}
								</div>
							</div>
							<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
								<div className="font-semibold text-emerald-800 dark:text-emerald-300">
									線分 AB までの最短距離
								</div>
								<div className="font-mono text-sm">
									{info.distance.toFixed(1)} px
								</div>
							</div>
						</div>
					);
				}

				const vertices = POLYGON_IDS.map(
					(id, index) => handles[id] ?? INITIAL_POLYGON_HANDLES[index],
				);
				const signedArea = computeSignedArea(vertices);
				const isCounterClockwise = signedArea >= 0;

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
							<div className="font-semibold text-blue-700 dark:text-blue-300">
								頂点をたどる向き
							</div>
							<div className="text-sm font-semibold">
								{isCounterClockwise
									? "反時計回り（左回り）↺"
									: "時計回り（右回り）↻"}
							</div>
						</div>
						<div
							className={`rounded border p-2 ${
								isCounterClockwise
									? "border-emerald-500/30 bg-emerald-500/10"
									: "border-pink-500/30 bg-pink-500/10"
							}`}
						>
							<div
								className={`font-semibold ${
									isCounterClockwise
										? "text-emerald-800 dark:text-emerald-300"
										: "text-pink-700 dark:text-pink-300"
								}`}
							>
								符号付き面積（プラス・マイナス付き）
							</div>
							<div className="font-mono text-sm">
								{signedArea >= 0 ? "+" : ""}
								{Math.round(signedArea).toLocaleString()}
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								図形の本当の広さ（絶対値）
							</div>
							<div className="font-mono text-sm">
								{Math.round(Math.abs(signedArea)).toLocaleString()} px²
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

const POLYGON_IDS = ["v0", "v1", "v2", "v3"] as const;

const INITIAL_DISTANCE_HANDLES: DraggableHandle[] = [
	{ id: "pointA", x: -120, y: -35, label: "A", color: "#3a86ff" },
	{ id: "pointB", x: 120, y: 45, label: "B", color: "#3a86ff" },
	{ id: "pointP", x: -25, y: 95, label: "P", color: "#e0457b" },
];

const INITIAL_POLYGON_HANDLES: DraggableHandle[] = [
	{ id: "v0", x: -110, y: -55, label: "V1", color: "#3a86ff" },
	{ id: "v1", x: 105, y: -65, label: "V2", color: "#3a86ff" },
	{ id: "v2", x: 125, y: 75, label: "V3", color: "#3a86ff" },
	{ id: "v3", x: -75, y: 95, label: "V4", color: "#3a86ff" },
];

function handlesToMap(handles: DraggableHandle[]): Record<string, Vec2> {
	const map: Record<string, Vec2> = {};
	for (const handle of handles) {
		map[handle.id] = { x: handle.x, y: handle.y };
	}
	return map;
}

function projectPointToSegment(
	pointP: Vec2,
	startA: Vec2,
	endB: Vec2,
): SegmentProjection {
	const lineDiffX = endB.x - startA.x;
	const lineDiffY = endB.y - startA.y;
	const pointDiffX = pointP.x - startA.x;
	const pointDiffY = pointP.y - startA.y;
	const lengthSquared = lineDiffX * lineDiffX + lineDiffY * lineDiffY;

	const rawRatio =
		lengthSquared === 0
			? 0
			: (pointDiffX * lineDiffX + pointDiffY * lineDiffY) / lengthSquared;
	const clampedRatio = Math.max(0, Math.min(1, rawRatio));
	const nearestPoint = {
		x: startA.x + lineDiffX * clampedRatio,
		y: startA.y + lineDiffY * clampedRatio,
	};
	const distance = Math.hypot(
		pointP.x - nearestPoint.x,
		pointP.y - nearestPoint.y,
	);
	return { rawRatio, clampedRatio, nearestPoint, distance };
}

function drawDistanceScene(
	helpers: CanvasHelpers,
	startA: Vec2,
	endB: Vec2,
	pointP: Vec2,
) {
	const lineDiffX = endB.x - startA.x;
	const lineDiffY = endB.y - startA.y;

	// Draw extended infinite line faintly
	helpers.drawLine(
		{ x: startA.x - lineDiffX * 2, y: startA.y - lineDiffY * 2 },
		{ x: endB.x + lineDiffX * 2, y: endB.y + lineDiffY * 2 },
		{ color: "rgb(148 163 184 / 0.3)", width: 1, dash: [5, 4] },
	);

	// Draw segment AB
	helpers.drawLine(startA, endB, { color: "#3a86ff", width: 3.5 });

	const info = projectPointToSegment(pointP, startA, endB);
	const isClampedToEnd = info.rawRatio < 0 || info.rawRatio > 1;
	const accentColor = isClampedToEnd ? "#f4a261" : "#10b981";

	// If unclamped foot lies outside AB, show where the infinite-line foot would land
	if (isClampedToEnd) {
		const unclampedFoot = {
			x: startA.x + lineDiffX * info.rawRatio,
			y: startA.y + lineDiffY * info.rawRatio,
		};
		helpers.drawLine(pointP, unclampedFoot, {
			color: "rgb(148 163 184 / 0.45)",
			width: 1,
			dash: [3, 3],
		});
		helpers.drawPoint(unclampedFoot, {
			color: "#94a3b8",
			radius: 3.5,
			label: "延長線上の足",
		});
	}

	// Shortest distance circle & segment PQ
	helpers.drawCircle(pointP, info.distance, {
		color: `${accentColor}66`,
		fill: `${accentColor}12`,
		dash: [4, 4],
	});
	helpers.drawLine(pointP, info.nearestPoint, {
		color: accentColor,
		width: 2.2,
	});
	helpers.drawPoint(info.nearestPoint, {
		color: accentColor,
		radius: 5.5,
		label: `一番近い点 Q (ratio=${info.clampedRatio.toFixed(2)})`,
	});
}

function computeSignedArea(vertices: Vec2[]): number {
	let doubleArea = 0;
	for (let index = 0; index < vertices.length; index++) {
		const currentPoint = vertices[index];
		const nextPoint = vertices[(index + 1) % vertices.length];
		doubleArea += currentPoint.x * nextPoint.y - nextPoint.x * currentPoint.y;
	}
	return doubleArea / 2;
}

function drawAreaScene(
	helpers: CanvasHelpers,
	vertices: Vec2[],
	showTrapezoids: boolean,
) {
	if (showTrapezoids) {
		for (let index = 0; index < vertices.length; index++) {
			const currentPoint = vertices[index];
			const nextPoint = vertices[(index + 1) % vertices.length];
			const trapezoidWidth = currentPoint.x - nextPoint.x;
			const trapFill =
				trapezoidWidth >= 0
					? "rgb(16 185 129 / 0.16)"
					: "rgb(224 69 123 / 0.16)";
			const trapStroke =
				trapezoidWidth >= 0
					? "rgb(16 185 129 / 0.55)"
					: "rgb(224 69 123 / 0.55)";
			helpers.drawPath(
				[
					{ x: currentPoint.x, y: 0 },
					currentPoint,
					nextPoint,
					{ x: nextPoint.x, y: 0 },
				],
				{ closed: true, color: trapStroke, fill: trapFill, width: 1 },
			);
		}
	}

	const signedArea = computeSignedArea(vertices);
	const isCounterClockwise = signedArea >= 0;
	const shapeColor = isCounterClockwise ? "#10b981" : "#e0457b";

	helpers.drawPath(vertices, {
		closed: true,
		color: shapeColor,
		fill: isCounterClockwise
			? "rgb(16 185 129 / 0.2)"
			: "rgb(224 69 123 / 0.2)",
		width: 2,
	});

	for (let index = 0; index < vertices.length; index++) {
		const currentPoint = vertices[index];
		const nextPoint = vertices[(index + 1) % vertices.length];
		helpers.drawArrow(currentPoint, nextPoint, {
			color: shapeColor,
			width: 2.2,
			headSize: 9,
		});
	}
}

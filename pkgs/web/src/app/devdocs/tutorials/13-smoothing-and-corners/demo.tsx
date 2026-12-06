"use client";

import { useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type TimedPoint = Vec2 & { timeMs: number };
type SmoothingMode = "pulled-string" | "smooth" | "inertia";

// lint-unused-ignore
export default function SmoothingAndCornersDemo() {
	const [rawPoints, setRawPoints] = useState<TimedPoint[]>(() =>
		createSampleJitteryStroke(),
	);
	const [mode, setMode] = useState<SmoothingMode>("pulled-string");
	const [stabilization, setStabilization] = useState(0.55);
	const [cornerAngleDeg, setCornerAngleDeg] = useState(45);
	const [showRawLine, setShowRawLine] = useState(true);
	const strokeStartTimeRef = useRef<number>(0);

	const handleStrokePoint = useEventCallback(
		(world: Vec2, phase: "down" | "move" | "up") => {
			const now = performance.now();
			if (phase === "down") {
				strokeStartTimeRef.current = now;
				setRawPoints([{ x: world.x, y: world.y, timeMs: 0 }]);
				return;
			}
			if (phase === "move" && strokeStartTimeRef.current > 0) {
				setRawPoints((prev) => {
					const last = prev.at(-1);
					if (last && Math.hypot(world.x - last.x, world.y - last.y) < 1.5) {
						return prev;
					}
					return [
						...prev,
						{
							x: world.x,
							y: world.y,
							timeMs: now - strokeStartTimeRef.current,
						},
					];
				});
				return;
			}
			if (phase === "up") {
				strokeStartTimeRef.current = 0;
			}
		},
	);

	const handleLoadSample = useEventCallback(() => {
		setRawPoints(createSampleJitteryStroke());
	});

	const width = 560;
	const height = 340;

	return (
		<InteractiveDemo
			title="キャンバスに線を描いて、手ぶれ補正と折れ角の自動発見を試そう！"
			hint="キャンバス上をドラッグして自由に線を描けます（最初からサンプル線も入っています）"
			width={width}
			height={height}
			onReset={() => {
				handleLoadSample();
				setMode("pulled-string");
				setStabilization(0.55);
				setCornerAngleDeg(45);
				setShowRawLine(true);
			}}
			onStrokePoint={handleStrokePoint}
			controls={
				<div className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap gap-1.5">
							<button
								type="button"
								onClick={() => setMode("pulled-string")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									mode === "pulled-string"
										? "bg-emerald-700 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								引き紐モデル (pulled-string)
							</button>
							<button
								type="button"
								onClick={() => setMode("smooth")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									mode === "smooth"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								重みつき平均 (smooth)
							</button>
							<button
								type="button"
								onClick={() => setMode("inertia")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									mode === "inertia"
										? "bg-amber-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								慣性モデル (inertia)
							</button>
						</div>
						<button
							type="button"
							onClick={handleLoadSample}
							className="rounded border border-border px-2 py-1 border border-border bg-background text-foreground hover:bg-muted-hover"
						>
							サンプルの手書き線に戻す
						</button>
					</div>

					<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
						<label className="flex flex-col gap-1">
							<span>手ぶれ補正の強さ: {Math.round(stabilization * 100)}%</span>
							<input
								type="range"
								min="0"
								max="1"
								step="0.05"
								value={stabilization}
								onChange={(e) => setStabilization(Number(e.target.value))}
							/>
						</label>
						<label className="flex flex-col gap-1">
							<span>折れ角とみなす角度: {cornerAngleDeg}° 以上</span>
							<input
								type="range"
								min="25"
								max="80"
								step="5"
								value={cornerAngleDeg}
								onChange={(e) => setCornerAngleDeg(Number(e.target.value))}
							/>
						</label>
						<label className="flex cursor-pointer items-center gap-1.5 self-end pb-1 text-muted-foreground">
							<input
								type="checkbox"
								checked={showRawLine}
								onChange={(e) => setShowRawLine(e.target.checked)}
							/>
							<span>元のガタガタ線（グレー）を表示</span>
						</label>
					</div>
				</div>
			}
			draw={(helpers: CanvasHelpers) => {
				helpers.drawAxes({ gridSize: 50 });

				if (rawPoints.length < 2) {
					helpers.drawText(
						{ x: 0, y: 0 },
						"ここをドラッグして線を描いてみてね！",
						{ anchor: "center" },
					);
					return;
				}

				if (showRawLine) {
					helpers.drawPath(rawPoints, {
						color: "rgb(148 163 184 / 0.55)",
						width: 1.5,
					});
					for (const point of rawPoints) {
						helpers.drawPoint(point, {
							color: "rgb(148 163 184 / 0.45)",
							radius: 2,
						});
					}
				}

				const { smoothed, stringAnchor, stringLength } = applySelectedSmoothing(
					rawPoints,
					mode,
					stabilization,
				);
				const cornerIndices = detectSpanCorners(smoothed, cornerAngleDeg);

				const strokeColor =
					mode === "pulled-string"
						? "#2a9d8f"
						: mode === "smooth"
							? "#3a86ff"
							: "#f4a261";
				helpers.drawPath(smoothed, {
					color: strokeColor,
					width: 3,
				});

				// Visualize the pulled string and radius circle near the pen tip
				const lastRaw = rawPoints.at(-1);
				if (
					mode === "pulled-string" &&
					stringLength > 0 &&
					stringAnchor &&
					lastRaw
				) {
					helpers.drawCircle(stringAnchor, stringLength, {
						color: "rgb(42 157 143 / 0.7)",
						fill: "rgb(42 157 143 / 0.12)",
						dash: [4, 3],
					});
					helpers.drawLine(stringAnchor, lastRaw, {
						color: "#f4a261",
						width: 2,
					});
					helpers.drawPoint(lastRaw, {
						color: "#f4a261",
						radius: 4,
						label: "ペン先",
					});
				}

				// Highlight interior corners with red diamonds
				for (let i = 1; i < cornerIndices.length - 1; i++) {
					const cornerPoint = smoothed[cornerIndices[i]];
					if (cornerPoint) {
						drawDiamondMarker(helpers, cornerPoint, "#e0457b");
					}
				}
			}}
			footer={() => {
				const { smoothed } = applySelectedSmoothing(
					rawPoints,
					mode,
					stabilization,
				);
				const cornerIndices = detectSpanCorners(smoothed, cornerAngleDeg);
				const interiorCornerCount = Math.max(0, cornerIndices.length - 2);

				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							生の点の数:{" "}
							<strong className="font-mono">{rawPoints.length}</strong> 個 →
							補正後の点の数:{" "}
							<strong className="font-mono">{smoothed.length}</strong> 個
						</div>
						<div>
							見つかった折れ角（赤い◆）:{" "}
							<strong className="font-mono text-pink-700 dark:text-pink-300">
								{interiorCornerCount}
							</strong>{" "}
							か所
						</div>
					</div>
				);
			}}
		/>
	);
}

function drawDiamondMarker(
	helpers: CanvasHelpers,
	point: Vec2,
	color: string,
): void {
	const screen = helpers.worldToScreen(point);
	const size = 6;
	const { ctx } = helpers;
	ctx.save();
	ctx.fillStyle = color;
	ctx.strokeStyle = "#ffffff";
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	ctx.moveTo(screen.x, screen.y - size);
	ctx.lineTo(screen.x + size, screen.y);
	ctx.lineTo(screen.x, screen.y + size);
	ctx.lineTo(screen.x - size, screen.y);
	ctx.closePath();
	ctx.fill();
	ctx.stroke();
	ctx.restore();
}

function createSampleJitteryStroke(): TimedPoint[] {
	// A stroke with a sharp roof corner, a right-angle step, and a smooth wave, plus deterministic hand tremor
	const waypoints: Vec2[] = [
		{ x: -215, y: -55 },
		{ x: -135, y: 85 },
		{ x: -65, y: -35 },
		{ x: 15, y: -35 },
		{ x: 15, y: 65 },
	];
	const points: TimedPoint[] = [];
	let timeMs = 0;
	let sampleIndex = 0;

	for (let seg = 0; seg < waypoints.length - 1; seg++) {
		const start = waypoints[seg];
		const end = waypoints[seg + 1];
		const dist = Math.hypot(end.x - start.x, end.y - start.y);
		const steps = Math.max(8, Math.round(dist / 6));
		for (let s = 0; s < steps; s++) {
			const ratio = s / steps;
			const jitterX = Math.sin(sampleIndex * 2.3) * 2.6;
			const jitterY = Math.cos(sampleIndex * 3.1) * 2.6;
			points.push({
				x: start.x + (end.x - start.x) * ratio + jitterX,
				y: start.y + (end.y - start.y) * ratio + jitterY,
				timeMs,
			});
			timeMs += 12;
			sampleIndex++;
		}
	}

	// Append a smooth S-curve wave on the right side
	for (let s = 0; s <= 32; s++) {
		const ratio = s / 32;
		const baseX = 15 + ratio * 195;
		const baseY = 65 * Math.cos(ratio * Math.PI * 1.5);
		const jitterX = Math.sin(sampleIndex * 2.7) * 2.5;
		const jitterY = Math.cos(sampleIndex * 1.9) * 2.5;
		points.push({
			x: baseX + jitterX,
			y: baseY + jitterY,
			timeMs,
		});
		timeMs += 12;
		sampleIndex++;
	}

	return points;
}

function applySelectedSmoothing(
	points: TimedPoint[],
	mode: SmoothingMode,
	stabilization: number,
): {
	smoothed: TimedPoint[];
	stringAnchor: Vec2 | null;
	stringLength: number;
} {
	if (stabilization <= 0 || points.length <= 2) {
		return {
			smoothed: points,
			stringAnchor: points.at(-1) ?? null,
			stringLength: 0,
		};
	}

	if (mode === "pulled-string") {
		const stringLength = stabilization * 26;
		const result: TimedPoint[] = [points[0]];
		let anchorX = points[0].x;
		let anchorY = points[0].y;

		for (let i = 1; i < points.length; i++) {
			const diffX = points[i].x - anchorX;
			const diffY = points[i].y - anchorY;
			const distance = Math.hypot(diffX, diffY);
			if (distance > stringLength) {
				const moveAmount = distance - stringLength;
				anchorX += (diffX / distance) * moveAmount;
				anchorY += (diffY / distance) * moveAmount;
				result.push({
					x: anchorX,
					y: anchorY,
					timeMs: points[i].timeMs,
				});
			}
		}
		return {
			smoothed: result,
			stringAnchor: { x: anchorX, y: anchorY },
			stringLength,
		};
	}

	if (mode === "inertia") {
		const stiffness = 4.0 * (1 - stabilization * 0.8);
		const damping = 2 * Math.sqrt(stiffness);
		const result: TimedPoint[] = [points[0]];
		let posX = points[0].x;
		let posY = points[0].y;
		let velX = 0;
		let velY = 0;

		for (let i = 1; i < points.length; i++) {
			const deltaSeconds = Math.min(
				Math.max((points[i].timeMs - points[i - 1].timeMs) / 1000, 0.008),
				0.08,
			);
			const forceX = stiffness * (points[i].x - posX) - damping * velX;
			const forceY = stiffness * (points[i].y - posY) - damping * velY;
			velX += forceX * deltaSeconds;
			velY += forceY * deltaSeconds;
			posX += velX * deltaSeconds;
			posY += velY * deltaSeconds;
			result.push({ x: posX, y: posY, timeMs: points[i].timeMs });
		}
		result[result.length - 1] = points[points.length - 1];
		return { smoothed: result, stringAnchor: null, stringLength: 0 };
	}

	// Section-aware Gaussian moving average (preserves detected raw corners)
	const rawCorners = detectSpanCorners(points, 48);
	const sigma = stabilization * 4.5;
	const radius = Math.max(1, Math.ceil(sigma * 2.5));
	const result: TimedPoint[] = [];

	for (let c = 0; c < rawCorners.length - 1; c++) {
		const section = points.slice(rawCorners[c], rawCorners[c + 1] + 1);
		const smoothedSection = section.map((point, idx) => {
			if (idx === 0 || idx === section.length - 1) return point;
			let sumX = 0;
			let sumY = 0;
			let sumWeight = 0;
			for (let offset = -radius; offset <= radius; offset++) {
				const clampedIdx = Math.max(
					0,
					Math.min(section.length - 1, idx + offset),
				);
				const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
				sumX += section[clampedIdx].x * weight;
				sumY += section[clampedIdx].y * weight;
				sumWeight += weight;
			}
			return {
				x: sumX / sumWeight,
				y: sumY / sumWeight,
				timeMs: point.timeMs,
			};
		});
		for (let k = c === 0 ? 0 : 1; k < smoothedSection.length; k++) {
			result.push(smoothedSection[k]);
		}
	}

	return { smoothed: result, stringAnchor: null, stringLength: 0 };
}

function detectSpanCorners(
	points: Vec2[],
	angleThresholdDeg: number,
): number[] {
	if (points.length < 3) return [0, Math.max(0, points.length - 1)];
	const spanDistance = 12;
	const cosThreshold = Math.cos((angleThresholdDeg * Math.PI) / 180);
	const corners: number[] = [0];

	let bestIndex = -1;
	let bestTurnScore = -1;

	for (let i = 1; i < points.length - 1; i++) {
		let backIdx = i - 1;
		while (
			backIdx > 0 &&
			Math.hypot(
				points[i].x - points[backIdx].x,
				points[i].y - points[backIdx].y,
			) < spanDistance
		) {
			backIdx--;
		}
		let forwardIdx = i + 1;
		while (
			forwardIdx < points.length - 1 &&
			Math.hypot(
				points[forwardIdx].x - points[i].x,
				points[forwardIdx].y - points[i].y,
			) < spanDistance
		) {
			forwardIdx++;
		}

		const inVecX = points[i].x - points[backIdx].x;
		const inVecY = points[i].y - points[backIdx].y;
		const outVecX = points[forwardIdx].x - points[i].x;
		const outVecY = points[forwardIdx].y - points[i].y;
		const inLen = Math.hypot(inVecX, inVecY);
		const outLen = Math.hypot(outVecX, outVecY);
		if (inLen < spanDistance * 0.6 || outLen < spanDistance * 0.6) continue;

		const dotRatio = (inVecX * outVecX + inVecY * outVecY) / (inLen * outLen);
		if (dotRatio < cosThreshold) {
			const turnScore = 1 - dotRatio;
			if (bestIndex >= 0 && i - bestIndex <= 6) {
				if (turnScore > bestTurnScore) {
					bestIndex = i;
					bestTurnScore = turnScore;
				}
			} else {
				if (bestIndex >= 0) corners.push(bestIndex);
				bestIndex = i;
				bestTurnScore = turnScore;
			}
		} else if (bestIndex >= 0 && i - bestIndex > 6) {
			corners.push(bestIndex);
			bestIndex = -1;
			bestTurnScore = -1;
		}
	}

	if (bestIndex >= 0) corners.push(bestIndex);
	corners.push(points.length - 1);
	return corners;
}

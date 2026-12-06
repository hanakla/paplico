"use client";

import { useMemo, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

type DemoTab = "manual" | "auto-split";
type CurvePreset = "s-curve" | "double-wave";

// lint-unused-ignore
export default function BezierFittingDemo() {
	const [tab, setTab] = useState<DemoTab>("manual");
	const [preset, setPreset] = useState<CurvePreset>("s-curve");
	const [handleLen1, setHandleLen1] = useState(70);
	const [handleLen2, setHandleLen2] = useState(70);
	const [tolerance, setTolerance] = useState(8);

	const samplePoints = useMemo(() => buildPresetPoints(preset), [preset]);
	const progressList = useMemo(
		() => computeChordProgress(samplePoints),
		[samplePoints],
	);
	const leftDir = useMemo(
		() => computeStartDirection(samplePoints),
		[samplePoints],
	);
	const rightDir = useMemo(
		() => computeEndDirection(samplePoints),
		[samplePoints],
	);

	const handleSolveOptimal = useEventCallback(() => {
		const optimal = solveSingleCubicLengths(
			samplePoints,
			progressList,
			leftDir,
			rightDir,
		);
		setHandleLen1(Math.round(optimal.handleLen1));
		setHandleLen2(Math.round(optimal.handleLen2));
	});

	const width = 560;
	const height = 340;

	return (
		<InteractiveDemo
			title="ハンドルの長さを調整して、ズレの2乗の合計を最小にしよう"
			hint="スライダーで手動調整してから『自動で最小にする！』ボタンを押して答え合わせしよう"
			width={width}
			height={height}
			onReset={() => {
				setPreset("s-curve");
				setHandleLen1(70);
				setHandleLen2(70);
				setTolerance(8);
			}}
			controls={
				<div className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap gap-1.5">
							<button
								type="button"
								onClick={() => setTab("manual")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									tab === "manual"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								① 1本のハンドル長とズレの2乗和を体験
							</button>
							<button
								type="button"
								onClick={() => {
									setTab("auto-split");
									setPreset("double-wave");
								}}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									tab === "auto-split"
										? "bg-emerald-700 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								② 許容誤差で自動分割フィット
							</button>
						</div>

						<div className="flex items-center gap-1.5">
							<span className="text-muted-foreground">点列の形:</span>
							<button
								type="button"
								onClick={() => setPreset("s-curve")}
								className={`rounded px-2 py-0.5 ${
									preset === "s-curve"
										? "bg-accent font-semibold text-accent-foreground"
										: "bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								S字カーブ
							</button>
							<button
								type="button"
								onClick={() => setPreset("double-wave")}
								className={`rounded px-2 py-0.5 ${
									preset === "double-wave"
										? "bg-accent font-semibold text-accent-foreground"
										: "bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								2山の波線
							</button>
						</div>
					</div>

					{tab === "manual" ? (
						<div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>左ハンドルの長さ (handleLen1): {handleLen1}</span>
								<input
									type="range"
									min="10"
									max="260"
									step="2"
									value={handleLen1}
									onChange={(e) => setHandleLen1(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>右ハンドルの長さ (handleLen2): {handleLen2}</span>
								<input
									type="range"
									min="10"
									max="260"
									step="2"
									value={handleLen2}
									onChange={(e) => setHandleLen2(Number(e.target.value))}
								/>
							</label>
							<button
								type="button"
								onClick={handleSolveOptimal}
								className="rounded-md bg-emerald-700 px-3 py-1.5 font-semibold text-white shadow-xs hover:bg-emerald-800"
							>
								自動で最小にする！（最小二乗法）
							</button>
						</div>
					) : (
						<label className="flex flex-col gap-1">
							<span>
								許容できる最大ズレ (tolerance): {tolerance} px
								（小さくするほど、ズレの大きい点で自動分割されます）
							</span>
							<input
								type="range"
								min="2"
								max="45"
								step="1"
								value={tolerance}
								onChange={(e) => setTolerance(Number(e.target.value))}
							/>
						</label>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers) => {
				helpers.drawAxes({ gridSize: 50 });

				// Original dense points
				for (const point of samplePoints) {
					helpers.drawPoint(point, {
						color: "rgb(148 163 184 / 0.65)",
						radius: 2.8,
					});
				}

				if (tab === "manual") {
					const startPoint = samplePoints[0];
					const endPoint = samplePoints[samplePoints.length - 1];
					const curve: CubicBezier = {
						p0: startPoint,
						p1: {
							x: startPoint.x + leftDir.x * handleLen1,
							y: startPoint.y + leftDir.y * handleLen1,
						},
						p2: {
							x: endPoint.x + rightDir.x * handleLen2,
							y: endPoint.y + rightDir.y * handleLen2,
						},
						p3: endPoint,
					};

					// Draw red error lines between each point and B(u[i])
					let worstIdx = 0;
					let worstDist = 0;
					for (let i = 1; i < samplePoints.length - 1; i++) {
						const onCurve = evaluateCubicAt(curve, progressList[i]);
						const dist = Math.hypot(
							onCurve.x - samplePoints[i].x,
							onCurve.y - samplePoints[i].y,
						);
						if (dist > worstDist) {
							worstDist = dist;
							worstIdx = i;
						}
						helpers.drawLine(samplePoints[i], onCurve, {
							color: "rgb(224 69 123 / 0.65)",
							width: 1.4,
						});
					}

					helpers.drawBezier(curve, {
						color: "#3a86ff",
						width: 3,
						showHandles: true,
					});

					if (worstDist > 4) {
						helpers.drawPoint(samplePoints[worstIdx], {
							color: "#e0457b",
							radius: 5,
							label: `最大ズレ ${worstDist.toFixed(1)} px`,
						});
					}
				} else {
					const fittedCurves = fitRecursiveCubics(samplePoints, tolerance);
					const palette = [
						"#3a86ff",
						"#2a9d8f",
						"#f4a261",
						"#e0457b",
						"#a855f7",
					];
					for (let i = 0; i < fittedCurves.length; i++) {
						helpers.drawBezier(fittedCurves[i], {
							color: palette[i % palette.length],
							width: 3,
							showHandles: true,
						});
					}
				}
			}}
			footer={() => {
				if (tab === "manual") {
					const startPoint = samplePoints[0];
					const endPoint = samplePoints[samplePoints.length - 1];
					const curve: CubicBezier = {
						p0: startPoint,
						p1: {
							x: startPoint.x + leftDir.x * handleLen1,
							y: startPoint.y + leftDir.y * handleLen1,
						},
						p2: {
							x: endPoint.x + rightDir.x * handleLen2,
							y: endPoint.y + rightDir.y * handleLen2,
						},
						p3: endPoint,
					};
					let sumSquaredError = 0;
					let maxDist = 0;
					for (let i = 0; i < samplePoints.length; i++) {
						const onCurve = evaluateCubicAt(curve, progressList[i]);
						const diffX = onCurve.x - samplePoints[i].x;
						const diffY = onCurve.y - samplePoints[i].y;
						const sq = diffX * diffX + diffY * diffY;
						sumSquaredError += sq;
						maxDist = Math.max(maxDist, Math.sqrt(sq));
					}

					return (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								ズレの2乗の合計スコア:{" "}
								<strong className="font-mono text-pink-700 dark:text-pink-300">
									{Math.round(sumSquaredError).toLocaleString()}
								</strong>
							</div>
							<div>
								最大のズレ距離:{" "}
								<strong className="font-mono">{maxDist.toFixed(1)} px</strong>
								（元の点 {samplePoints.length} 個 → ベジェ曲線 1 本）
							</div>
						</div>
					);
				}

				const fittedCurves = fitRecursiveCubics(samplePoints, tolerance);
				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							元の点の数:{" "}
							<strong className="font-mono">{samplePoints.length} 個</strong> →
							まとめた3次ベジェ曲線:{" "}
							<strong className="font-mono text-emerald-800 dark:text-emerald-300">
								{fittedCurves.length} 本
							</strong>
						</div>
						<div className="text-muted-foreground">
							データ量は約{" "}
							{Math.round(
								((fittedCurves.length * 3 + 1) / samplePoints.length) * 100,
							)}
							% に圧縮されました！
						</div>
					</div>
				);
			}}
		/>
	);
}

function buildPresetPoints(preset: CurvePreset): Vec2[] {
	const count = 42;
	const points: Vec2[] = [];
	if (preset === "s-curve") {
		const target: CubicBezier = {
			p0: { x: -195, y: -80 },
			p1: { x: -45, y: 155 },
			p2: { x: 45, y: -155 },
			p3: { x: 195, y: 80 },
		};
		for (let i = 0; i < count; i++) {
			const t = i / (count - 1);
			points.push(evaluateCubicAt(target, t));
		}
		return points;
	}

	for (let i = 0; i < count; i++) {
		const t = i / (count - 1);
		const x = -205 + t * 410;
		const y = Math.sin(t * Math.PI * 2.4) * 85 + Math.cos(t * Math.PI) * 20;
		points.push({ x, y });
	}
	return points;
}

function evaluateCubicAt(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const w0 = oneMinusT * oneMinusT * oneMinusT;
	const w1 = 3 * oneMinusT * oneMinusT * t;
	const w2 = 3 * oneMinusT * t * t;
	const w3 = t * t * t;
	return {
		x: w0 * curve.p0.x + w1 * curve.p1.x + w2 * curve.p2.x + w3 * curve.p3.x,
		y: w0 * curve.p0.y + w1 * curve.p1.y + w2 * curve.p2.y + w3 * curve.p3.y,
	};
}

function computeChordProgress(points: Vec2[]): number[] {
	const cumulative = [0];
	for (let i = 1; i < points.length; i++) {
		const stepDist = Math.hypot(
			points[i].x - points[i - 1].x,
			points[i].y - points[i - 1].y,
		);
		cumulative.push(cumulative[i - 1] + stepDist);
	}
	const total = cumulative[cumulative.length - 1] || 1;
	return cumulative.map((dist) => dist / total);
}

function normalizeVec(x: number, y: number): Vec2 {
	const length = Math.hypot(x, y);
	if (length < 1e-9) return { x: 1, y: 0 };
	return { x: x / length, y: y / length };
}

function computeStartDirection(points: Vec2[]): Vec2 {
	return normalizeVec(points[1].x - points[0].x, points[1].y - points[0].y);
}

function computeEndDirection(points: Vec2[]): Vec2 {
	const last = points.length - 1;
	return normalizeVec(
		points[last - 1].x - points[last].x,
		points[last - 1].y - points[last].y,
	);
}

function solveSingleCubicLengths(
	points: Vec2[],
	progressList: number[],
	leftDir: Vec2,
	rightDir: Vec2,
): { handleLen1: number; handleLen2: number } {
	const startPoint = points[0];
	const endPoint = points[points.length - 1];
	const chordLength = Math.hypot(
		endPoint.x - startPoint.x,
		endPoint.y - startPoint.y,
	);

	let sum11 = 0;
	let sum12 = 0;
	let sum22 = 0;
	let rhs1 = 0;
	let rhs2 = 0;

	for (let i = 0; i < points.length; i++) {
		const t = progressList[i];
		const oneMinusT = 1 - t;
		const weight0 = oneMinusT * oneMinusT * oneMinusT;
		const weight1 = 3 * oneMinusT * oneMinusT * t;
		const weight2 = 3 * oneMinusT * t * t;
		const weight3 = t * t * t;

		const basis1X = leftDir.x * weight1;
		const basis1Y = leftDir.y * weight1;
		const basis2X = rightDir.x * weight2;
		const basis2Y = rightDir.y * weight2;

		sum11 += basis1X * basis1X + basis1Y * basis1Y;
		sum12 += basis1X * basis2X + basis1Y * basis2Y;
		sum22 += basis2X * basis2X + basis2Y * basis2Y;

		const baseX =
			(weight0 + weight1) * startPoint.x + (weight2 + weight3) * endPoint.x;
		const baseY =
			(weight0 + weight1) * startPoint.y + (weight2 + weight3) * endPoint.y;
		const remainX = points[i].x - baseX;
		const remainY = points[i].y - baseY;

		rhs1 += basis1X * remainX + basis1Y * remainY;
		rhs2 += basis2X * remainX + basis2Y * remainY;
	}

	const denom = sum11 * sum22 - sum12 * sum12;
	let handleLen1 = chordLength / 3;
	let handleLen2 = chordLength / 3;
	if (Math.abs(denom) > 1e-9) {
		handleLen1 = (sum22 * rhs1 - sum12 * rhs2) / denom;
		handleLen2 = (sum11 * rhs2 - sum12 * rhs1) / denom;
	}
	if (handleLen1 <= 0 || handleLen2 <= 0) {
		handleLen1 = chordLength / 3;
		handleLen2 = chordLength / 3;
	}
	return { handleLen1, handleLen2 };
}

function fitRecursiveCubics(
	points: Vec2[],
	tolerance: number,
	leftDir = computeStartDirection(points),
	rightDir = computeEndDirection(points),
	depth = 0,
): CubicBezier[] {
	const startPoint = points[0];
	const endPoint = points[points.length - 1];
	if (points.length <= 2) {
		return [
			{
				p0: startPoint,
				p1: {
					x: startPoint.x + (endPoint.x - startPoint.x) / 3,
					y: startPoint.y + (endPoint.y - startPoint.y) / 3,
				},
				p2: {
					x: endPoint.x - (endPoint.x - startPoint.x) / 3,
					y: endPoint.y - (endPoint.y - startPoint.y) / 3,
				},
				p3: endPoint,
			},
		];
	}

	const progressList = computeChordProgress(points);
	const { handleLen1, handleLen2 } = solveSingleCubicLengths(
		points,
		progressList,
		leftDir,
		rightDir,
	);
	const candidate: CubicBezier = {
		p0: startPoint,
		p1: {
			x: startPoint.x + leftDir.x * handleLen1,
			y: startPoint.y + leftDir.y * handleLen1,
		},
		p2: {
			x: endPoint.x + rightDir.x * handleLen2,
			y: endPoint.y + rightDir.y * handleLen2,
		},
		p3: endPoint,
	};

	let maxError = 0;
	let splitIdx = Math.floor(points.length / 2);
	for (let i = 1; i < points.length - 1; i++) {
		const onCurve = evaluateCubicAt(candidate, progressList[i]);
		const dist = Math.hypot(onCurve.x - points[i].x, onCurve.y - points[i].y);
		if (dist > maxError) {
			maxError = dist;
			splitIdx = i;
		}
	}

	if (maxError <= tolerance || depth >= 5) {
		return [candidate];
	}

	const centerDir = normalizeVec(
		points[splitIdx + 1].x - points[splitIdx - 1].x,
		points[splitIdx + 1].y - points[splitIdx - 1].y,
	);
	const reverseCenterDir = { x: -centerDir.x, y: -centerDir.y };

	return [
		...fitRecursiveCubics(
			points.slice(0, splitIdx + 1),
			tolerance,
			leftDir,
			reverseCenterDir,
			depth + 1,
		),
		...fitRecursiveCubics(
			points.slice(splitIdx),
			tolerance,
			centerDir,
			rightDir,
			depth + 1,
		),
	];
}

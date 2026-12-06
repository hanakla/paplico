"use client";

import { useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type {
	CanvasHelpers,
	CubicBezier,
	Vec2,
} from "../_components/TutorialCanvas2D";

type ArrangeTab = "pucker" | "zigzag" | "blend" | "repeat";

// lint-unused-ignore
export default function FiltersBlendRepeatDemo() {
	const [activeTab, setActiveTab] = useState<ArrangeTab>("pucker");

	// Tab 1: Pucker & Bloat
	const [polygonSides, setPolygonSides] = useState(5);
	const [puckerAmount, setPuckerAmount] = useState(-0.55);

	// Tab 2: Zigzag + Offset
	const [zigzagRidges, setZigzagRidges] = useState(14);
	const [zigzagAmplitude, setZigzagAmplitude] = useState(11);
	const [outlineOffset, setOutlineOffset] = useState(16);

	// Tab 3: Blend
	const [blendSteps, setBlendSteps] = useState(5);

	// Tab 4: Radial Repeat
	const [repeatCount, setRepeatCount] = useState(10);
	const [repeatRadius, setRepeatRadius] = useState(86);
	const [rotateCopies, setRotateCopies] = useState(true);

	const selectPucker = useEventCallback(() => setActiveTab("pucker"));
	const selectZigzag = useEventCallback(() => setActiveTab("zigzag"));
	const selectBlend = useEventCallback(() => setActiveTab("blend"));
	const selectRepeat = useEventCallback(() => setActiveTab("repeat"));

	const initialHandles = getHandlesForTab(activeTab);

	return (
		<InteractiveDemo
			key={activeTab}
			title="元の図形を壊さずに変身させよう（4つのアレンジ切り替え）"
			hint="タブを切り替えて、スライダーやハンドルを動かしてみてね"
			width={580}
			height={350}
			onReset={() => {
				setPolygonSides(5);
				setPuckerAmount(-0.55);
				setZigzagRidges(14);
				setZigzagAmplitude(11);
				setOutlineOffset(16);
				setBlendSteps(5);
				setRepeatCount(10);
				setRepeatRadius(86);
				setRotateCopies(true);
			}}
			initialHandles={initialHandles}
			controls={
				<div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap gap-1.5">
						<button
							type="button"
							onClick={selectPucker}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								activeTab === "pucker"
									? "bg-amber-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① パンク ⇄ 膨張
						</button>
						<button
							type="button"
							onClick={selectZigzag}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								activeTab === "zigzag"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② ジグザグ・ふちどり
						</button>
						<button
							type="button"
							onClick={selectBlend}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								activeTab === "blend"
									? "bg-pink-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							③ 2つの図形のブレンド
						</button>
						<button
							type="button"
							onClick={selectRepeat}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								activeTab === "repeat"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							④ 放射状リピート
						</button>
					</div>

					{activeTab === "pucker" && (
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<label className="flex flex-col gap-1">
								<span>
									パンク ⇄ 膨張 (amount): {puckerAmount.toFixed(2)}（
									{puckerAmount < -0.05
										? "星形パンク"
										: puckerAmount > 0.05
											? "お花形に膨張"
											: "元の多角形"}
									）
								</span>
								<input
									type="range"
									min="-1.1"
									max="1.1"
									step="0.05"
									value={puckerAmount}
									onChange={(event) =>
										setPuckerAmount(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>元の正多角形のカドの数: {polygonSides} 角形</span>
								<input
									type="range"
									min="3"
									max="8"
									step="1"
									value={polygonSides}
									onChange={(event) =>
										setPolygonSides(Number(event.target.value))
									}
								/>
							</label>
						</div>
					)}

					{activeTab === "zigzag" && (
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>山の数 (frequency): {zigzagRidges}</span>
								<input
									type="range"
									min="4"
									max="30"
									step="1"
									value={zigzagRidges}
									onChange={(event) =>
										setZigzagRidges(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>ギザギザの高さ (amplitude): {zigzagAmplitude} px</span>
								<input
									type="range"
									min="0"
									max="26"
									step="1"
									value={zigzagAmplitude}
									onChange={(event) =>
										setZigzagAmplitude(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>外側のふちどり幅 (offset): {outlineOffset} px</span>
								<input
									type="range"
									min="0"
									max="36"
									step="2"
									value={outlineOffset}
									onChange={(event) =>
										setOutlineOffset(Number(event.target.value))
									}
								/>
							</label>
						</div>
					)}

					{activeTab === "blend" && (
						<label className="flex flex-col gap-1">
							<span>あいだに作る中間図形の数 (steps): {blendSteps} 個</span>
							<input
								type="range"
								min="1"
								max="9"
								step="1"
								value={blendSteps}
								onChange={(event) => setBlendSteps(Number(event.target.value))}
							/>
						</label>
					)}

					{activeTab === "repeat" && (
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>並べる個数 (count): {repeatCount} 個</span>
								<input
									type="range"
									min="3"
									max="18"
									step="1"
									value={repeatCount}
									onChange={(event) =>
										setRepeatCount(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>円の半径 (radius): {repeatRadius} px</span>
								<input
									type="range"
									min="35"
									max="120"
									step="5"
									value={repeatRadius}
									onChange={(event) =>
										setRepeatRadius(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex items-center gap-2 pt-3">
								<input
									type="checkbox"
									checked={rotateCopies}
									onChange={(event) => setRotateCopies(event.target.checked)}
								/>
								<span>コピーの向きも外側へ回転する</span>
							</label>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				if (activeTab === "pucker") {
					const baseSegments = buildRegularPolygonCubics(polygonSides, 96);
					for (const seg of baseSegments) {
						helpers.drawBezier(seg, {
							color: "rgb(150 150 165 / 0.35)",
							width: 1.5,
						});
					}

					const deformed = computePuckerBloat(baseSegments, puckerAmount);
					drawFilledBezierLoop(
						helpers,
						deformed,
						"rgb(244 162 97 / 0.24)",
						"#f4a261",
					);

					// Show handle movement on the top segment
					helpers.drawBezier(deformed[0], {
						color: "#f4a261",
						width: 3,
						showHandles: true,
					});
					helpers.drawPoint(
						{ x: 0, y: 0 },
						{ color: "#3a86ff", radius: 5, label: "重心 C" },
					);
					return;
				}

				if (activeTab === "zigzag") {
					const baseRadius = 86;
					const circlePoints = sampleCirclePoints(baseRadius, 120);

					if (outlineOffset > 0) {
						const offsetRing = sampleCirclePoints(
							baseRadius + zigzagAmplitude + outlineOffset,
							120,
						);
						helpers.drawPath(offsetRing, {
							closed: true,
							color: "#3a86ff",
							width: 2,
							fill: "rgb(58 134 255 / 0.14)",
						});
					}

					helpers.drawPath(circlePoints, {
						closed: true,
						color: "rgb(150 150 165 / 0.35)",
						width: 1.4,
					});

					const totalPoints = zigzagRidges * 2;
					const zigzagRing: Vec2[] = [];
					for (let index = 0; index < totalPoints; index++) {
						const angle = (Math.PI * 2 * index) / totalPoints;
						const sign = index % 2 === 0 ? 1 : -1;
						const displacedRadius = baseRadius + sign * zigzagAmplitude;
						zigzagRing.push({
							x: Math.cos(angle) * displacedRadius,
							y: Math.sin(angle) * displacedRadius,
						});
					}
					helpers.drawPath(zigzagRing, {
						closed: true,
						color: "#2a9d8f",
						width: 3,
						fill: "rgb(42 157 143 / 0.25)",
					});
					return;
				}

				if (activeTab === "blend") {
					const startPos = handles.blendStart ?? { x: -185, y: -15 };
					const endPos = handles.blendEnd ?? { x: 185, y: 15 };
					const sampleCount = 60;
					const starRing = sampleStarShape(startPos, 48, 21, sampleCount);
					const heartRing = sampleHeartShape(endPos, 44, sampleCount);

					// Guide spine line
					helpers.drawLine(startPos, endPos, {
						color: "rgb(150 150 165 / 0.35)",
						dash: [4, 4],
					});

					const totalShapes = blendSteps + 2;
					for (let stepIdx = 0; stepIdx < totalShapes; stepIdx++) {
						const ratio = stepIdx / (totalShapes - 1);
						const morphedRing = starRing.map((pointA, vertexIdx) => {
							const pointB = heartRing[vertexIdx];
							return {
								x: pointA.x + (pointB.x - pointA.x) * ratio,
								y: pointA.y + (pointB.y - pointA.y) * ratio,
							};
						});
						const strokeColor = interpolateHexColor(ratio);
						const fillColor = interpolateRgbaColor(ratio, 0.24);
						const isKey = stepIdx === 0 || stepIdx === totalShapes - 1;
						helpers.drawPath(morphedRing, {
							closed: true,
							color: strokeColor,
							fill: fillColor,
							width: isKey ? 2.8 : 1.8,
						});
					}
					return;
				}

				// Radial repeat mode
				const center = handles.repeatCenter ?? { x: 0, y: 0 };
				const basePetal = buildPetalPolygon(28, 13);

				helpers.drawCircle(center, repeatRadius, {
					color: "rgb(150 150 165 / 0.28)",
					dash: [4, 4],
				});

				for (let copyIndex = 0; copyIndex < repeatCount; copyIndex++) {
					const ratio = copyIndex / repeatCount;
					const angle = Math.PI * 2 * ratio + Math.PI / 2;
					const copyCenter = {
						x: center.x + Math.cos(angle) * repeatRadius,
						y: center.y + Math.sin(angle) * repeatRadius,
					};
					const localRotation = rotateCopies ? angle - Math.PI / 2 : 0;
					const transformedPetal = basePetal.map((vertex) => {
						const rotated = rotateVec(vertex, localRotation);
						return {
							x: rotated.x + copyCenter.x,
							y: rotated.y + copyCenter.y,
						};
					});
					const isOriginal = copyIndex === 0;
					helpers.drawPath(transformedPetal, {
						closed: true,
						color: isOriginal ? "#ffbe0b" : "#3a86ff",
						fill: isOriginal
							? "rgb(255 190 11 / 0.32)"
							: "rgb(58 134 255 / 0.22)",
						width: isOriginal ? 2.8 : 2,
					});
				}
			}}
			footer={() => {
				if (activeTab === "pucker") {
					return (
						<div>
							灰色の線が「保存されている元の正多角形」です。重心 C
							に対してカドを <code>amount</code>、ハンドルを逆向きの{" "}
							<code>-amount</code> で動かすだけで星にも花にも変身します。
						</div>
					);
				}
				if (activeTab === "zigzag") {
					return (
						<div>
							緑の線が「等間隔にとって法線方向に交互にずらしたジグザグ」、外側の青い枠が「法線方向に広げたパスオフセット（ステッカーふちどり）」です。
						</div>
					);
				}
				if (activeTab === "blend") {
					return (
						<div>
							左の星（A）と右のハート（B）をドラッグして動かしてみてください。頂点の対応をそろえて{" "}
							<code>lerp</code> するだけで、途中の形と色が自動で生まれます。
						</div>
					);
				}
				return (
					<div>
						黄色い1枚が「元の図形」で、残りの青いコピーは{" "}
						<code>360° ÷ {repeatCount}</code> ずつ回転移動させて並べています。
					</div>
				);
			}}
		/>
	);
}

function getHandlesForTab(tab: ArrangeTab): DraggableHandle[] {
	if (tab === "blend") {
		return [
			{ id: "blendStart", x: -185, y: -18, label: "星 A", color: "#3a86ff" },
			{ id: "blendEnd", x: 185, y: 18, label: "ハート B", color: "#e0457b" },
		];
	}
	if (tab === "repeat") {
		return [
			{ id: "repeatCenter", x: 0, y: 0, label: "中心", color: "#3a86ff" },
		];
	}
	return [];
}

function lerpPoint(fromPoint: Vec2, toPoint: Vec2, ratio: number): Vec2 {
	return {
		x: fromPoint.x + (toPoint.x - fromPoint.x) * ratio,
		y: fromPoint.y + (toPoint.y - fromPoint.y) * ratio,
	};
}

function buildRegularPolygonCubics(
	sides: number,
	radius: number,
): CubicBezier[] {
	const vertices: Vec2[] = [];
	for (let index = 0; index < sides; index++) {
		const angle = (Math.PI * 2 * index) / sides + Math.PI / 2;
		vertices.push({
			x: Math.cos(angle) * radius,
			y: Math.sin(angle) * radius,
		});
	}
	const segments: CubicBezier[] = [];
	for (let index = 0; index < sides; index++) {
		const start = vertices[index];
		const end = vertices[(index + 1) % sides];
		segments.push({
			p0: start,
			p1: lerpPoint(start, end, 1 / 3),
			p2: lerpPoint(start, end, 2 / 3),
			p3: end,
		});
	}
	return segments;
}

function computePuckerBloat(
	segments: CubicBezier[],
	amount: number,
): CubicBezier[] {
	let sumX = 0;
	let sumY = 0;
	for (const segment of segments) {
		sumX += segment.p0.x;
		sumY += segment.p0.y;
	}
	const center: Vec2 = {
		x: sumX / segments.length,
		y: sumY / segments.length,
	};
	return segments.map((segment) => ({
		p0: lerpPoint(segment.p0, center, amount),
		p1: lerpPoint(segment.p1, center, -amount),
		p2: lerpPoint(segment.p2, center, -amount),
		p3: lerpPoint(segment.p3, center, amount),
	}));
}

function drawFilledBezierLoop(
	helpers: CanvasHelpers,
	segments: CubicBezier[],
	fillColor: string,
	strokeColor: string,
): void {
	if (segments.length === 0) return;
	const context = helpers.ctx;
	context.save();
	context.beginPath();
	const firstStart = helpers.worldToScreen(segments[0].p0);
	context.moveTo(firstStart.x, firstStart.y);
	for (const seg of segments) {
		const cp1 = helpers.worldToScreen(seg.p1);
		const cp2 = helpers.worldToScreen(seg.p2);
		const end = helpers.worldToScreen(seg.p3);
		context.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
	}
	context.closePath();
	context.fillStyle = fillColor;
	context.fill();
	context.strokeStyle = strokeColor;
	context.lineWidth = 2.6;
	context.stroke();
	context.restore();
}

function sampleCirclePoints(radius: number, count: number): Vec2[] {
	const points: Vec2[] = [];
	for (let index = 0; index < count; index++) {
		const angle = (Math.PI * 2 * index) / count;
		points.push({
			x: Math.cos(angle) * radius,
			y: Math.sin(angle) * radius,
		});
	}
	return points;
}

function sampleStarShape(
	center: Vec2,
	outerRadius: number,
	innerRadius: number,
	totalSamples: number,
): Vec2[] {
	const corners: Vec2[] = [];
	const spikes = 5;
	for (let index = 0; index < spikes * 2; index++) {
		const radius = index % 2 === 0 ? outerRadius : innerRadius;
		const angle = (Math.PI * index) / spikes + Math.PI / 2;
		corners.push({
			x: center.x + Math.cos(angle) * radius,
			y: center.y + Math.sin(angle) * radius,
		});
	}
	return resampleClosedPolygon(corners, totalSamples);
}

function sampleHeartShape(
	center: Vec2,
	scale: number,
	totalSamples: number,
): Vec2[] {
	const raw: Vec2[] = [];
	const steps = 60;
	for (let index = 0; index < steps; index++) {
		// Start at top cleft (angle = 0 in parametric heart with shifted phase)
		const param = (Math.PI * 2 * index) / steps;
		const sinT = Math.sin(param);
		const heartX = 16 * sinT * sinT * sinT;
		const heartY =
			13 * Math.cos(param) -
			5 * Math.cos(2 * param) -
			2 * Math.cos(3 * param) -
			Math.cos(4 * param);
		raw.push({
			x: center.x + (heartX / 17) * scale,
			y: center.y + (heartY / 17) * scale,
		});
	}
	return resampleClosedPolygon(raw, totalSamples);
}

function resampleClosedPolygon(polygon: Vec2[], sampleCount: number): Vec2[] {
	const cumulative: number[] = [0];
	for (let index = 0; index < polygon.length; index++) {
		const current = polygon[index];
		const next = polygon[(index + 1) % polygon.length];
		cumulative.push(
			cumulative[index] + Math.hypot(next.x - current.x, next.y - current.y),
		);
	}
	const totalLength = cumulative[cumulative.length - 1];
	const result: Vec2[] = [];
	for (let sampleIdx = 0; sampleIdx < sampleCount; sampleIdx++) {
		const targetDist = (totalLength * sampleIdx) / sampleCount;
		let segIdx = 0;
		while (segIdx < polygon.length - 1 && cumulative[segIdx + 1] < targetDist) {
			segIdx++;
		}
		const segStartLen = cumulative[segIdx];
		const segLen = Math.max(cumulative[segIdx + 1] - segStartLen, 1e-6);
		const localRatio = (targetDist - segStartLen) / segLen;
		result.push(
			lerpPoint(
				polygon[segIdx],
				polygon[(segIdx + 1) % polygon.length],
				localRatio,
			),
		);
	}
	return result;
}

function interpolateHexColor(ratio: number): string {
	const red = Math.round(58 + (224 - 58) * ratio);
	const green = Math.round(134 + (69 - 134) * ratio);
	const blue = Math.round(255 + (123 - 255) * ratio);
	return `rgb(${red} ${green} ${blue})`;
}

function interpolateRgbaColor(ratio: number, alpha: number): string {
	const red = Math.round(58 + (224 - 58) * ratio);
	const green = Math.round(134 + (69 - 134) * ratio);
	const blue = Math.round(255 + (123 - 255) * ratio);
	return `rgb(${red} ${green} ${blue} / ${alpha})`;
}

function buildPetalPolygon(halfHeight: number, halfWidth: number): Vec2[] {
	const points: Vec2[] = [];
	const steps = 28;
	for (let index = 0; index < steps; index++) {
		const angle = (Math.PI * 2 * index) / steps;
		const pinch = 0.65 + 0.35 * Math.sin(angle);
		points.push({
			x: Math.cos(angle) * halfWidth * pinch,
			y: Math.sin(angle) * halfHeight,
		});
	}
	return points;
}

function rotateVec(point: Vec2, angle: number): Vec2 {
	const cosVal = Math.cos(angle);
	const sinVal = Math.sin(angle);
	return {
		x: point.x * cosVal - point.y * sinVal,
		y: point.x * sinVal + point.y * cosVal,
	};
}

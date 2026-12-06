"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type CornerDiagramInfo = {
	corner: Vec2;
	entryPoint: Vec2;
	exitPoint: Vec2;
	arcCenter: Vec2;
	actualRadius: number;
	trimDistance: number;
};

// lint-unused-ignore
export default function ShapesCornerRadiusDemo() {
	const [pointCount, setPointCount] = useState(5);
	const [innerRatio, setInnerRatio] = useState(0.46);
	const [cornerRadius, setCornerRadius] = useState(18);
	const [showBisectorGuide, setShowBisectorGuide] = useState(true);

	return (
		<InteractiveDemo
			title="星形のとんがり数と角丸め半径を変えて、内接円と角の二等分線を見よう"
			hint="つまみで星の形や丸める半径を変えると、いちばん上のカドの作図ガイドも動くよ"
			width={580}
			height={360}
			onReset={() => {
				setPointCount(5);
				setInnerRatio(0.46);
				setCornerRadius(18);
				setShowBisectorGuide(true);
			}}
			controls={
				<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-3">
					<label className="flex flex-col gap-1">
						<span>
							とんがりの数: <strong>{pointCount} 個</strong>
						</span>
						<input
							type="range"
							min="3"
							max="8"
							step="1"
							value={pointCount}
							onChange={(event) => setPointCount(Number(event.target.value))}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span>
							カドを丸める半径: <strong>{cornerRadius} px</strong>
						</span>
						<input
							type="range"
							min="0"
							max="36"
							step="1"
							value={cornerRadius}
							onChange={(event) => setCornerRadius(Number(event.target.value))}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span>
							内側の半径の割合: <strong>{Math.round(innerRatio * 100)}%</strong>
						</span>
						<input
							type="range"
							min="0.28"
							max="0.85"
							step="0.02"
							value={innerRatio}
							onChange={(event) => setInnerRatio(Number(event.target.value))}
						/>
					</label>
					<label className="flex items-center gap-2 sm:col-span-3">
						<input
							type="checkbox"
							checked={showBisectorGuide}
							onChange={(event) => setShowBisectorGuide(event.target.checked)}
						/>
						<span>
							いちばん上のカドに「角の二等分線（緑）」「接する円（ピンク）」「削り始めの点（オレンジ）」を表示
						</span>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers) => {
				helpers.drawAxes({ gridSize: 50 });

				const outerRadius = 142;
				const starVertices = buildStarVerticesDemo(
					pointCount,
					outerRadius,
					outerRadius * innerRatio,
				);

				// Faint sharp star outline for comparison
				helpers.drawPath(starVertices, {
					color: "rgb(148 163 184 / 0.4)",
					width: 1.5,
					closed: true,
				});

				const { pathPoints, topCornerInfo } = buildRoundedPolygonDemo(
					starVertices,
					cornerRadius,
				);
				helpers.drawPath(pathPoints, {
					color: "#3a86ff",
					width: 3,
					closed: true,
					fill: "rgb(58 134 255 / 0.14)",
				});

				if (showBisectorGuide && topCornerInfo) {
					const bisectorEnd = {
						x:
							topCornerInfo.corner.x +
							(topCornerInfo.arcCenter.x - topCornerInfo.corner.x) * 1.45,
						y:
							topCornerInfo.corner.y +
							(topCornerInfo.arcCenter.y - topCornerInfo.corner.y) * 1.45,
					};
					helpers.drawLine(topCornerInfo.corner, bisectorEnd, {
						color: "#10b981",
						width: 1.8,
						dash: [4, 3],
					});
					if (topCornerInfo.actualRadius > 0.5) {
						helpers.drawCircle(
							topCornerInfo.arcCenter,
							topCornerInfo.actualRadius,
							{
								color: "#ec4899",
								width: 1.8,
								dash: [3, 3],
								fill: "rgb(236 72 153 / 0.12)",
							},
						);
						helpers.drawPoint(topCornerInfo.arcCenter, {
							color: "#ec4899",
							radius: 4,
							label: "円の中心",
						});
						helpers.drawPoint(topCornerInfo.entryPoint, {
							color: "#f59e0b",
							radius: 4.5,
						});
						helpers.drawPoint(topCornerInfo.exitPoint, {
							color: "#f59e0b",
							radius: 4.5,
							label: "トリム点",
						});
					}
					helpers.drawPoint(topCornerInfo.corner, {
						color: "#10b981",
						radius: 4.5,
						label: "もとのカド",
					});
				}
			}}
			footer={() => {
				const outerRadius = 142;
				const starVertices = buildStarVerticesDemo(
					pointCount,
					outerRadius,
					outerRadius * innerRatio,
				);
				const { topCornerInfo } = buildRoundedPolygonDemo(
					starVertices,
					cornerRadius,
				);
				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-blue-500/30 bg-blue-500/10 p-2">
							<div className="font-semibold text-blue-700 dark:text-blue-300">
								もとの頂点の総数
							</div>
							<div className="font-mono text-sm">
								{pointCount * 2} 個（外 {pointCount} ＋ 内 {pointCount}）
							</div>
							<div className="text-[11px] text-muted-foreground">
								cos と sin で円周上に交互に配置しています
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								上のカドの削り距離 (trimDistance)
							</div>
							<div className="font-mono text-sm">
								{(topCornerInfo?.trimDistance ?? 0).toFixed(1)} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								radius ÷ tan(半分の角) で決まる接点までの長さ
							</div>
						</div>
						<div className="rounded border border-pink-500/30 bg-pink-500/10 p-2">
							<div className="font-semibold text-pink-700 dark:text-pink-300">
								実際にはまった円の半径
							</div>
							<div className="font-mono text-sm">
								{(topCornerInfo?.actualRadius ?? 0).toFixed(1)} px
							</div>
							<div className="text-[11px] text-muted-foreground">
								辺の半分に達すると隣の丸めと重ならないよう自動で止まります
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function buildStarVerticesDemo(
	pointCount: number,
	outerRadius: number,
	innerRadius: number,
): Vec2[] {
	const vertices: Vec2[] = [];
	const totalVertices = pointCount * 2;
	for (let index = 0; index < totalVertices; index++) {
		const angle = Math.PI / 2 + (Math.PI * 2 * index) / totalVertices;
		const radius = index % 2 === 0 ? outerRadius : innerRadius;
		vertices.push({
			x: Math.cos(angle) * radius,
			y: Math.sin(angle) * radius,
		});
	}
	return vertices;
}

function buildRoundedPolygonDemo(
	vertices: Vec2[],
	requestedRadius: number,
): { pathPoints: Vec2[]; topCornerInfo: CornerDiagramInfo | null } {
	const count = vertices.length;
	const pathPoints: Vec2[] = [];
	let topCornerInfo: CornerDiagramInfo | null = null;

	for (let index = 0; index < count; index++) {
		const prevVertex = vertices[(index - 1 + count) % count];
		const corner = vertices[index];
		const nextVertex = vertices[(index + 1) % count];

		const toPrevX = prevVertex.x - corner.x;
		const toPrevY = prevVertex.y - corner.y;
		const toNextX = nextVertex.x - corner.x;
		const toNextY = nextVertex.y - corner.y;
		const prevEdgeLength = Math.hypot(toPrevX, toPrevY);
		const nextEdgeLength = Math.hypot(toNextX, toNextY);
		const unitPrev = {
			x: toPrevX / prevEdgeLength,
			y: toPrevY / prevEdgeLength,
		};
		const unitNext = {
			x: toNextX / nextEdgeLength,
			y: toNextY / nextEdgeLength,
		};

		const dotValue = Math.max(
			-1,
			Math.min(1, unitPrev.x * unitNext.x + unitPrev.y * unitNext.y),
		);
		const halfAngle = Math.acos(dotValue) * 0.5;
		const idealTrim =
			halfAngle > 1e-4 ? requestedRadius / Math.tan(halfAngle) : 0;
		const maxAllowedTrim = Math.min(prevEdgeLength * 0.5, nextEdgeLength * 0.5);
		const trimDistance = Math.min(idealTrim, maxAllowedTrim);
		const actualRadius = trimDistance * Math.tan(halfAngle);

		const entryPoint: Vec2 = {
			x: corner.x + unitPrev.x * trimDistance,
			y: corner.y + unitPrev.y * trimDistance,
		};
		const exitPoint: Vec2 = {
			x: corner.x + unitNext.x * trimDistance,
			y: corner.y + unitNext.y * trimDistance,
		};

		const bisectorRaw = {
			x: unitPrev.x + unitNext.x,
			y: unitPrev.y + unitNext.y,
		};
		const bisectorLength = Math.max(
			Math.hypot(bisectorRaw.x, bisectorRaw.y),
			1e-6,
		);
		const centerDistance =
			Math.sin(halfAngle) > 1e-4 ? actualRadius / Math.sin(halfAngle) : 0;
		const arcCenter: Vec2 = {
			x: corner.x + (bisectorRaw.x / bisectorLength) * centerDistance,
			y: corner.y + (bisectorRaw.y / bisectorLength) * centerDistance,
		};

		if (index === 0) {
			topCornerInfo = {
				corner,
				entryPoint,
				exitPoint,
				arcCenter,
				actualRadius,
				trimDistance,
			};
		}

		if (actualRadius < 0.3) {
			pathPoints.push(corner);
			continue;
		}

		const startAngle = Math.atan2(
			entryPoint.y - arcCenter.y,
			entryPoint.x - arcCenter.x,
		);
		let sweepAngle =
			Math.atan2(exitPoint.y - arcCenter.y, exitPoint.x - arcCenter.x) -
			startAngle;
		while (sweepAngle > Math.PI) sweepAngle -= Math.PI * 2;
		while (sweepAngle <= -Math.PI) sweepAngle += Math.PI * 2;

		const arcSteps = 10;
		for (let step = 0; step <= arcSteps; step++) {
			const angle = startAngle + (sweepAngle * step) / arcSteps;
			pathPoints.push({
				x: arcCenter.x + Math.cos(angle) * actualRadius,
				y: arcCenter.y + Math.sin(angle) * actualRadius,
			});
		}
	}

	return { pathPoints, topCornerInfo };
}

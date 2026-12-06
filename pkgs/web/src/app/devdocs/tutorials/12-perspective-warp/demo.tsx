"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type WarpMode = "projective" | "affine-triangles";

// lint-unused-ignore
export default function PerspectiveWarpDemo() {
	const [warpMode, setWarpMode] = useState<WarpMode>("projective");
	const [showDiagonals, setShowDiagonals] = useState(true);

	const width = 560;
	const height = 340;

	return (
		<InteractiveDemo
			title="4つのカドをドラッグして、三角形2枚塗りと奥行き割り算を比べよう"
			hint="4つの青いカドを自由に動かして、上の2つのボタンを切り替えてみてね！"
			width={width}
			height={height}
			onReset={() => {
				setWarpMode("projective");
				setShowDiagonals(true);
			}}
			initialHandles={[
				{ id: "topLeft", x: -70, y: 95, label: "左上", color: "#3a86ff" },
				{ id: "topRight", x: 70, y: 95, label: "右上", color: "#3a86ff" },
				{ id: "bottomRight", x: 165, y: -95, label: "右下", color: "#3a86ff" },
				{ id: "bottomLeft", x: -165, y: -95, label: "左下", color: "#3a86ff" },
			]}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap gap-1.5">
						<button
							type="button"
							onClick={() => setWarpMode("projective")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								warpMode === "projective"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② 奥行き重み q で割り算（折れ目なし！）
						</button>
						<button
							type="button"
							onClick={() => setWarpMode("affine-triangles")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								warpMode === "affine-triangles"
									? "bg-pink-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① 単純に三角形2枚で塗る（対角線で折れる！）
						</button>
					</div>
					<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
						<input
							type="checkbox"
							checked={showDiagonals}
							onChange={(e) => setShowDiagonals(e.target.checked)}
						/>
						<span>対角線と交点を表示</span>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const topLeft = handles.topLeft ?? { x: -70, y: 95 };
				const topRight = handles.topRight ?? { x: 70, y: 95 };
				const bottomRight = handles.bottomRight ?? { x: 165, y: -95 };
				const bottomLeft = handles.bottomLeft ?? { x: -165, y: -95 };
				const corners: [Vec2, Vec2, Vec2, Vec2] = [
					topLeft,
					topRight,
					bottomRight,
					bottomLeft,
				];

				const { weights, crossing } = computeQuadWeightsAndCrossing(corners);
				const mapUv = (u: number, v: number): Vec2 =>
					warpMode === "projective"
						? evaluateProjectivePoint(corners, weights, u, v)
						: evaluateTwoTrianglePoint(corners, u, v);

				// Draw 8x8 checkerboard cells (subdivided so triangle-seam kink is faithful)
				const cellCount = 8;
				const subSteps = 2;
				for (let row = 0; row < cellCount; row++) {
					for (let col = 0; col < cellCount; col++) {
						const isDark = (row + col) % 2 === 0;
						const fill = isDark
							? "rgb(58 134 255 / 0.30)"
							: "rgb(248 250 252 / 0.12)";
						for (let sr = 0; sr < subSteps; sr++) {
							for (let sc = 0; sc < subSteps; sc++) {
								const u0 = (col + sc / subSteps) / cellCount;
								const v0 = (row + sr / subSteps) / cellCount;
								const u1 = (col + (sc + 1) / subSteps) / cellCount;
								const v1 = (row + (sr + 1) / subSteps) / cellCount;
								const poly = [
									mapUv(u0, v0),
									mapUv(u1, v0),
									mapUv(u1, v1),
									mapUv(u0, v1),
								];
								helpers.drawPath(poly, {
									closed: true,
									color: "rgb(148 163 184 / 0.18)",
									width: 0.75,
									fill,
								});
							}
						}
					}
				}

				// Draw grid lines clearly
				for (let step = 1; step < cellCount; step++) {
					const ratio = step / cellCount;
					const verticalLine: Vec2[] = [];
					const horizontalLine: Vec2[] = [];
					for (let k = 0; k <= 24; k++) {
						const sample = k / 24;
						verticalLine.push(mapUv(ratio, sample));
						horizontalLine.push(mapUv(sample, ratio));
					}
					helpers.drawPath(verticalLine, {
						color: "rgb(148 163 184 / 0.55)",
						width: 1,
					});
					helpers.drawPath(horizontalLine, {
						color: "rgb(148 163 184 / 0.55)",
						width: 1,
					});
				}

				// Draw a circle in UV space (center 0.5, 0.5, radius 0.32) to highlight distortion
				const circleRing: Vec2[] = [];
				const ringSegments = 64;
				for (let i = 0; i <= ringSegments; i++) {
					const angle = (Math.PI * 2 * i) / ringSegments;
					const u = 0.5 + 0.32 * Math.cos(angle);
					const v = 0.5 + 0.32 * Math.sin(angle);
					circleRing.push(mapUv(u, v));
				}
				helpers.drawPath(circleRing, {
					color: warpMode === "projective" ? "#2a9d8f" : "#e0457b",
					width: 3,
				});

				// Quad border
				helpers.drawPath(corners, {
					closed: true,
					color: "#3a86ff",
					width: 2,
				});

				if (showDiagonals) {
					helpers.drawLine(topLeft, bottomRight, {
						color:
							warpMode === "affine-triangles"
								? "#e0457b"
								: "rgb(244 162 97 / 0.75)",
						width: warpMode === "affine-triangles" ? 2.2 : 1.5,
						dash: [5, 4],
					});
					helpers.drawLine(topRight, bottomLeft, {
						color: "rgb(244 162 97 / 0.65)",
						width: 1.5,
						dash: [5, 4],
					});
					if (crossing) {
						helpers.drawPoint(crossing, {
							color: "#f4a261",
							radius: 5.5,
							label: "対角線の交点",
						});
					}
				}
			}}
			footer={(handles) => {
				const corners: [Vec2, Vec2, Vec2, Vec2] = [
					handles.topLeft ?? { x: -70, y: 95 },
					handles.topRight ?? { x: 70, y: 95 },
					handles.bottomRight ?? { x: 165, y: -95 },
					handles.bottomLeft ?? { x: -165, y: -95 },
				];
				const { weights, isConvex } = computeQuadWeightsAndCrossing(corners);

				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							<span className="font-semibold text-amber-800 dark:text-amber-300">
								4つのカドの奥行き重み q (左上, 右上, 右下, 左下):{" "}
							</span>
							<span className="font-mono">
								[{weights.map((value) => value.toFixed(2)).join(", ")}]
							</span>
						</div>
						<div className="text-muted-foreground">
							{!isConvex
								? "対角線が内側で交わらない形のため、重みを [1, 1, 1, 1] に戻しています"
								: warpMode === "projective"
									? "重みが大きいカドほど奥にあり、マス目が自然に小さく縮みます"
									: "三角形 (左上-右上-左下) と (左下-右上-右下) の境目で模様が折れ曲がっています！"}
						</div>
					</div>
				);
			}}
		/>
	);
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
	return ax * by - ay * bx;
}

function computeQuadWeightsAndCrossing(corners: [Vec2, Vec2, Vec2, Vec2]): {
	weights: [number, number, number, number];
	crossing: Vec2 | null;
	isConvex: boolean;
} {
	const [topLeft, topRight, bottomRight, bottomLeft] = corners;
	const diag1X = bottomRight.x - topLeft.x;
	const diag1Y = bottomRight.y - topLeft.y;
	const diag2X = bottomLeft.x - topRight.x;
	const diag2Y = bottomLeft.y - topRight.y;
	const topEdgeX = topRight.x - topLeft.x;
	const topEdgeY = topRight.y - topLeft.y;

	const denom = cross2D(diag1X, diag1Y, diag2X, diag2Y);
	if (Math.abs(denom) < 1e-9) {
		return { weights: [1, 1, 1, 1], crossing: null, isConvex: false };
	}

	const ratio1 = cross2D(topEdgeX, topEdgeY, diag2X, diag2Y) / denom;
	const ratio2 = cross2D(topEdgeX, topEdgeY, diag1X, diag1Y) / denom;
	if (
		ratio1 <= 1e-4 ||
		ratio1 >= 0.9999 ||
		ratio2 <= 1e-4 ||
		ratio2 >= 0.9999
	) {
		return { weights: [1, 1, 1, 1], crossing: null, isConvex: false };
	}

	return {
		weights: [1 / (1 - ratio1), 1 / (1 - ratio2), 1 / ratio1, 1 / ratio2],
		crossing: {
			x: topLeft.x + diag1X * ratio1,
			y: topLeft.y + diag1Y * ratio1,
		},
		isConvex: true,
	};
}

function evaluateTwoTrianglePoint(
	corners: [Vec2, Vec2, Vec2, Vec2],
	u: number,
	v: number,
): Vec2 {
	const [topLeft, topRight, bottomRight, bottomLeft] = corners;
	// Split along the TL -> BR diagonal (u = v in UV space, matching quadCornerIndex: TL-TR-BL and BL-TR-BR -> u+v <= 1)
	if (u + v <= 1) {
		const weightTopLeft = 1 - u - v;
		return {
			x: weightTopLeft * topLeft.x + u * topRight.x + v * bottomLeft.x,
			y: weightTopLeft * topLeft.y + u * topRight.y + v * bottomLeft.y,
		};
	}
	const weightBottomRight = u + v - 1;
	const weightTopRight = 1 - v;
	const weightBottomLeft = 1 - u;
	return {
		x:
			weightBottomRight * bottomRight.x +
			weightTopRight * topRight.x +
			weightBottomLeft * bottomLeft.x,
		y:
			weightBottomRight * bottomRight.y +
			weightTopRight * topRight.y +
			weightBottomLeft * bottomLeft.y,
	};
}

function evaluateProjectivePoint(
	corners: [Vec2, Vec2, Vec2, Vec2],
	weights: [number, number, number, number],
	u: number,
	v: number,
): Vec2 {
	const [topLeft, topRight, bottomRight, bottomLeft] = corners;
	const inv0 = 1 / weights[0];
	const inv1 = 1 / weights[1];
	const inv2 = 1 / weights[2];
	const inv3 = 1 / weights[3];

	const factor0 = (1 - u) * (1 - v) * inv0;
	const factor1 = u * (1 - v) * inv1;
	const factor2 = u * v * inv2;
	const factor3 = (1 - u) * v * inv3;
	const sumFactors = factor0 + factor1 + factor2 + factor3;

	return {
		x:
			(factor0 * topLeft.x +
				factor1 * topRight.x +
				factor2 * bottomRight.x +
				factor3 * bottomLeft.x) /
			sumFactors,
		y:
			(factor0 * topLeft.y +
				factor1 * topRight.y +
				factor2 * bottomRight.y +
				factor3 * bottomLeft.y) /
			sumFactors,
	};
}

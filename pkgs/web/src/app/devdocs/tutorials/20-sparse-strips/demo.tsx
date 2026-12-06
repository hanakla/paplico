"use client";

import { useState } from "react";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type DemoMode = "strips" | "text";

// lint-unused-ignore
export default function SparseStripsDemo() {
	const [mode, setMode] = useState<DemoMode>("strips");
	const [cellSize, setCellSize] = useState(26);

	return (
		<InteractiveDemo
			title="拡大したマス目の面積割合と、文字の流し込みを見比べよう"
			hint="青い丸をドラッグして形を変えたり、上のボタンで表示モードを切り替えたりしてみてね"
			width={580}
			height={360}
			onReset={() => {
				setCellSize(26);
			}}
			initialHandles={INITIAL_HANDLES}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex items-center gap-1.5">
						<button
							type="button"
							onClick={() => setMode("strips")}
							className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
								mode === "strips"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① マス目の面積と 4×4 タイル
						</button>
						<button
							type="button"
							onClick={() => setMode("text")}
							className={`rounded-md px-3 py-1.5 font-semibold transition-colors ${
								mode === "text"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② 図形の中への文字流し込み
						</button>
					</div>

					{mode === "strips" && (
						<label className="flex min-w-[180px] flex-col gap-1">
							<span>1マスの拡大サイズ: {cellSize} px</span>
							<input
								type="range"
								min="18"
								max="36"
								step="2"
								value={cellSize}
								onChange={(event) => setCellSize(Number(event.target.value))}
							/>
						</label>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				const polygon = INITIAL_HANDLES.map(
					(handle) => handles[handle.id] ?? { x: handle.x, y: handle.y },
				);

				if (mode === "strips") {
					drawSparseStripsView(helpers, polygon, cellSize);
				} else {
					drawAreaTextView(helpers, polygon);
				}
			}}
			footer={() =>
				mode === "strips" ? (
					<div className="flex flex-wrap items-center gap-4">
						<span className="inline-flex items-center gap-1.5">
							<span className="inline-block size-3 rounded border border-amber-400 bg-amber-400/20" />
							<span>
								オレンジ枠 = 線が通った 4×4 タイル（面積を計算する場所）
							</span>
						</span>
						<span className="inline-flex items-center gap-1.5">
							<span className="inline-block size-3 rounded bg-blue-500/60" />
							<span>中身の 100% マス = 計算いらずのベタ塗り区間</span>
						</span>
						<span className="text-muted-foreground">
							白い外側タイルは何もせずスキップ！
						</span>
					</div>
				) : (
					<div className="flex flex-wrap items-center gap-4">
						<span className="inline-flex items-center gap-1.5">
							<span className="inline-block h-2.5 w-4 rounded bg-emerald-500/30 ring-1 ring-emerald-400" />
							<span>
								緑の帯 = 上端と下端の2本の横線で切り取った「文字を置ける横幅」
							</span>
						</span>
						<span className="text-muted-foreground">
							カドを動かすと、文字の改行位置がリアルタイムに変わります！
						</span>
					</div>
				)
			}
		/>
	);
}

const INITIAL_HANDLES: DraggableHandle[] = [
	{ id: "p0", x: 0, y: 145, label: "0", color: "#3a86ff" },
	{ id: "p1", x: 185, y: 55, label: "1", color: "#3a86ff" },
	{ id: "p2", x: 135, y: -135, label: "2", color: "#3a86ff" },
	{ id: "p3", x: -135, y: -135, label: "3", color: "#3a86ff" },
	{ id: "p4", x: -185, y: 55, label: "4", color: "#3a86ff" },
];

const SAMPLE_TEXT =
	"横線で図形を輪切りにして左端から右端までの幅を測るとどんな形の枠にも文字がぴったり流し込めます！同じ輪切りの考え方がPaplicoの高速な塗りつぶしにも使われています。";

function computePixelCoverage(
	polygon: Vec2[],
	pixelLeft: number,
	pixelBottom: number,
	stepSize: number,
): { coverage: number; touchedByEdge: boolean } {
	const rowBottom = pixelBottom;
	const rowTop = pixelBottom + stepSize;
	const pixelRight = pixelLeft + stepSize;

	let signedArea = 0;
	let touchedByEdge = false;

	for (let index = 0; index < polygon.length; index++) {
		const startPoint = polygon[index];
		const endPoint = polygon[(index + 1) % polygon.length];
		const deltaY = endPoint.y - startPoint.y;
		if (Math.abs(deltaY) < 1e-6) continue;

		const clippedY0 = Math.max(rowBottom, Math.min(rowTop, startPoint.y));
		const clippedY1 = Math.max(rowBottom, Math.min(rowTop, endPoint.y));
		const heightFraction = (clippedY1 - clippedY0) / stepSize;
		if (Math.abs(heightFraction) < 1e-6) continue;

		const ratio0 = (clippedY0 - startPoint.y) / deltaY;
		const ratio1 = (clippedY1 - startPoint.y) / deltaY;
		const lineX0 = startPoint.x + ratio0 * (endPoint.x - startPoint.x);
		const lineX1 = startPoint.x + ratio1 * (endPoint.x - startPoint.x);

		const minLineX = Math.min(lineX0, lineX1);
		const maxLineX = Math.max(lineX0, lineX1);
		if (maxLineX > pixelLeft + 1e-4 && minLineX < pixelRight - 1e-4) {
			touchedByEdge = true;
		}

		const rightWidth0 = Math.max(
			0,
			Math.min(1, (pixelRight - lineX0) / stepSize),
		);
		const rightWidth1 = Math.max(
			0,
			Math.min(1, (pixelRight - lineX1) / stepSize),
		);
		signedArea += 0.5 * (rightWidth0 + rightWidth1) * heightFraction;
	}

	const coverage = Math.max(0, Math.min(1, Math.abs(signedArea)));
	return { coverage, touchedByEdge };
}

function drawSparseStripsView(
	helpers: CanvasHelpers,
	polygon: Vec2[],
	cellSize: number,
) {
	const { ctx, width, height } = helpers;
	const halfWidth = width / 2;
	const halfHeight = height / 2;
	const cols = Math.floor(width / cellSize);
	const rows = Math.floor(height / cellSize);
	const originX = -Math.floor(cols / 2) * cellSize;
	const originY = -Math.floor(rows / 2) * cellSize;

	const touchedTiles = new Set<string>();

	ctx.save();
	// Draw pixel grid and per-pixel area coverage
	for (let row = 0; row < rows; row++) {
		const pixelBottom = originY + row * cellSize;
		for (let col = 0; col < cols; col++) {
			const pixelLeft = originX + col * cellSize;
			const { coverage, touchedByEdge } = computePixelCoverage(
				polygon,
				pixelLeft,
				pixelBottom,
				cellSize,
			);

			const screenTopLeft = helpers.worldToScreen({
				x: pixelLeft,
				y: pixelBottom + cellSize,
			});

			if (touchedByEdge) {
				const tileCol = Math.floor(col / 4);
				const tileRow = Math.floor(row / 4);
				touchedTiles.add(`${tileCol}:${tileRow}`);
			}

			if (coverage > 0.005) {
				ctx.fillStyle = `rgb(59 130 246 / ${(coverage * 0.72).toFixed(3)})`;
				ctx.fillRect(screenTopLeft.x, screenTopLeft.y, cellSize, cellSize);

				if (cellSize >= 22 && coverage < 0.995) {
					const percent = Math.round(coverage * 100);
					ctx.fillStyle =
						coverage > 0.55 ? "#ffffff" : helpers.theme.foreground;
					ctx.font = "600 9px ui-monospace, SFMono-Regular, monospace";
					ctx.textAlign = "center";
					ctx.textBaseline = "middle";
					ctx.fillText(
						`${percent}`,
						screenTopLeft.x + cellSize / 2,
						screenTopLeft.y + cellSize / 2,
					);
				}
			}

			ctx.strokeStyle = "rgb(148 163 184 / 0.16)";
			ctx.lineWidth = 0.75;
			ctx.strokeRect(screenTopLeft.x, screenTopLeft.y, cellSize, cellSize);
		}
	}

	// Draw 4x4 active tile borders (only where edges pass through!)
	ctx.strokeStyle = "#f59e0b";
	ctx.lineWidth = 1.8;
	for (const tileKey of touchedTiles) {
		const [tileColText, tileRowText] = tileKey.split(":");
		const tileCol = Number(tileColText);
		const tileRow = Number(tileRowText);
		const worldLeft = originX + tileCol * 4 * cellSize;
		const worldTop = originY + (tileRow + 1) * 4 * cellSize;
		const screenPos = helpers.worldToScreen({ x: worldLeft, y: worldTop });
		const boxSize = 4 * cellSize;
		if (
			worldLeft >= -halfWidth - boxSize &&
			worldLeft <= halfWidth &&
			worldTop - boxSize >= -halfHeight - boxSize
		) {
			ctx.strokeRect(screenPos.x, screenPos.y, boxSize, boxSize);
		}
	}
	ctx.restore();

	// Draw exact vector outline on top
	helpers.drawPath(polygon, {
		closed: true,
		color: "#e2e8f0",
		width: 2,
	});
}

function scanlineCrossings(polygon: Vec2[], scanY: number): [number, number][] {
	const xs: number[] = [];
	for (let index = 0; index < polygon.length; index++) {
		const pointA = polygon[index];
		const pointB = polygon[(index + 1) % polygon.length];
		if (pointA.y > scanY !== pointB.y > scanY) {
			const ratio = (scanY - pointA.y) / (pointB.y - pointA.y);
			xs.push(pointA.x + ratio * (pointB.x - pointA.x));
		}
	}
	xs.sort((left, right) => left - right);
	const intervals: [number, number][] = [];
	for (let pairIndex = 0; pairIndex + 1 < xs.length; pairIndex += 2) {
		intervals.push([xs[pairIndex], xs[pairIndex + 1]]);
	}
	return intervals;
}

function intersectIntervals(
	listA: [number, number][],
	listB: [number, number][],
): [number, number][] {
	const result: [number, number][] = [];
	for (const [startA, endA] of listA) {
		for (const [startB, endB] of listB) {
			const commonStart = Math.max(startA, startB);
			const commonEnd = Math.min(endA, endB);
			if (commonEnd > commonStart) {
				result.push([commonStart, commonEnd]);
			}
		}
	}
	return result;
}

function drawAreaTextView(helpers: CanvasHelpers, polygon: Vec2[]) {
	helpers.drawAxes({ gridSize: 50 });
	helpers.drawPath(polygon, {
		closed: true,
		color: "#10b981",
		fill: "rgb(16 185 129 / 0.08)",
		width: 2.2,
	});

	const lineHeight = 24;
	const fontSize = 14;
	const inset = 6;
	let charCursor = 0;

	const { ctx } = helpers;
	ctx.save();
	ctx.font = `500 ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
	ctx.textBaseline = "middle";

	for (let topY = 140; topY - lineHeight >= -150; topY -= lineHeight) {
		const bottomY = topY - lineHeight;
		const topSpans = scanlineCrossings(polygon, topY - 1);
		const bottomSpans = scanlineCrossings(polygon, bottomY + 1);
		const safeSpans = intersectIntervals(topSpans, bottomSpans);

		for (const [rawStart, rawEnd] of safeSpans) {
			const spanStart = rawStart + inset;
			const spanEnd = rawEnd - inset;
			if (spanEnd - spanStart < fontSize) continue;

			const screenTopLeft = helpers.worldToScreen({
				x: spanStart,
				y: topY - 2,
			});
			const screenBottomRight = helpers.worldToScreen({
				x: spanEnd,
				y: bottomY + 2,
			});
			ctx.fillStyle = "rgb(16 185 129 / 0.18)";
			ctx.strokeStyle = "rgb(16 185 129 / 0.5)";
			ctx.lineWidth = 1;
			ctx.fillRect(
				screenTopLeft.x,
				screenTopLeft.y,
				screenBottomRight.x - screenTopLeft.x,
				screenBottomRight.y - screenTopLeft.y,
			);
			ctx.strokeRect(
				screenTopLeft.x,
				screenTopLeft.y,
				screenBottomRight.x - screenTopLeft.x,
				screenBottomRight.y - screenTopLeft.y,
			);

			let penX = screenTopLeft.x + 3;
			const centerScreenY = (screenTopLeft.y + screenBottomRight.y) * 0.5;
			ctx.fillStyle = helpers.theme.isDark ? "#ecfdf5" : "#064e3b";
			while (
				charCursor < SAMPLE_TEXT.length &&
				penX + fontSize <= screenBottomRight.x - 2
			) {
				const ch = SAMPLE_TEXT[charCursor];
				ctx.fillText(ch, penX, centerScreenY);
				penX += fontSize + 1;
				charCursor++;
			}
		}
	}
	ctx.restore();
}

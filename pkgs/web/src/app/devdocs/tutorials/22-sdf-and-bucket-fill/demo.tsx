"use client";

import { useState } from "react";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type GridSimulation = {
	barrier: Uint8Array;
	chamferDist: Uint16Array;
	filled: Uint8Array;
	leakedOut: boolean;
	leakCell: { col: number; row: number } | null;
	contourSegments: [Vec2, Vec2][];
};

// lint-unused-ignore
export default function BucketAndSdfDemo() {
	const [gapCloseLevel, setGapCloseLevel] = useState(1);
	const [showDistanceField, setShowDistanceField] = useState(false);
	const [showContour, setShowContour] = useState(true);

	return (
		<InteractiveDemo
			title="すき間のある線画をバケツ塗りして、漏れ発見とすき間閉じを試そう"
			hint="『すき間閉じの強さ』スライダーを動かすか、ピンクの点をドラッグして穴の広さを変えてみてね"
			width={580}
			height={360}
			onReset={() => {
				setGapCloseLevel(1);
				setShowDistanceField(false);
				setShowContour(true);
			}}
			initialHandles={INITIAL_HANDLES}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<label className="flex min-w-[200px] flex-1 flex-col gap-1">
						<span>すき間閉じの強さ: {gapCloseLevel} マス分まで通せんぼ</span>
						<input
							type="range"
							min="0"
							max="5"
							step="1"
							value={gapCloseLevel}
							onChange={(event) => setGapCloseLevel(Number(event.target.value))}
						/>
					</label>
					<div className="flex flex-wrap items-center gap-4">
						<label className="inline-flex cursor-pointer items-center gap-1.5">
							<input
								type="checkbox"
								checked={showDistanceField}
								onChange={(event) => setShowDistanceField(event.target.checked)}
							/>
							<span>距離の等高線を表示</span>
						</label>
						<label className="inline-flex cursor-pointer items-center gap-1.5">
							<input
								type="checkbox"
								checked={showContour}
								onChange={(event) => setShowContour(event.target.checked)}
							/>
							<span>なめらか輪郭線（マーチングスクエア）</span>
						</label>
					</div>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				const gapTip = handles.gapTip ?? { x: 96, y: 18 };
				const sim = runBucketSimulation(gapTip, gapCloseLevel);
				const { ctx } = helpers;

				ctx.save();
				for (let row = 0; row < GRID_ROWS; row++) {
					for (let col = 0; col < GRID_COLS; col++) {
						const cellIdx = row * GRID_COLS + col;
						const worldLeft = ORIGIN_X + col * CELL_PX;
						const worldTop = ORIGIN_Y + (row + 1) * CELL_PX;
						const screenPos = helpers.worldToScreen({
							x: worldLeft,
							y: worldTop,
						});

						if (sim.barrier[cellIdx] === 1) {
							ctx.fillStyle = helpers.theme.foreground;
							ctx.fillRect(screenPos.x, screenPos.y, CELL_PX, CELL_PX);
							continue;
						}

						if (showDistanceField) {
							const distSteps = sim.chamferDist[cellIdx] / 3;
							const band = Math.floor(distSteps) % 2 === 0 ? 0.22 : 0.1;
							const closeness = Math.max(0, 1 - distSteps / 12);
							ctx.fillStyle = `rgb(168 85 247 / ${(band + closeness * 0.35).toFixed(2)})`;
							ctx.fillRect(screenPos.x, screenPos.y, CELL_PX, CELL_PX);
						}

						if (sim.filled[cellIdx] === 1) {
							ctx.fillStyle = sim.leakedOut
								? "rgb(239 68 68 / 0.32)"
								: "rgb(56 189 248 / 0.52)";
							ctx.fillRect(screenPos.x, screenPos.y, CELL_PX, CELL_PX);
						}

						ctx.strokeStyle = "rgb(148 163 184 / 0.08)";
						ctx.lineWidth = 0.5;
						ctx.strokeRect(screenPos.x, screenPos.y, CELL_PX, CELL_PX);
					}
				}
				ctx.restore();

				// Draw Marching Squares vector contour
				if (showContour && !sim.leakedOut) {
					for (const [segStart, segEnd] of sim.contourSegments) {
						helpers.drawLine(segStart, segEnd, {
							color: "#34d399",
							width: 2.6,
						});
					}
				}

				// Seed click marker at center
				helpers.drawPoint(
					{ x: 0, y: -10 },
					{ color: "#facc15", radius: 5, label: "バケツでクリックした位置" },
				);

				// Leak detection red circle indicator
				if (sim.leakedOut && sim.leakCell) {
					const leakWorld = cellCenterToWorld(
						sim.leakCell.col,
						sim.leakCell.row,
					);
					helpers.drawCircle(leakWorld, 18, {
						color: "#ef4444",
						fill: "rgb(239 68 68 / 0.25)",
						width: 2.8,
					});
					helpers.drawText(
						{ x: leakWorld.x + 22, y: leakWorld.y + 14 },
						"ここから塗り漏れ！",
						{ color: "#fca5a5", size: 12 },
					);
				}
			}}
			footer={(handles) => {
				const gapTip = handles.gapTip ?? { x: 96, y: 18 };
				const sim = runBucketSimulation(gapTip, gapCloseLevel);
				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						{sim.leakedOut ? (
							<span className="font-semibold text-rose-700 dark:text-rose-300">
								状態:
								すき間から外へインクが漏れました！（赤い丸がいちばん狭い漏れ口）→
								スライダーを上げてみよう
							</span>
						) : (
							<span className="font-semibold text-emerald-800 dark:text-emerald-300">
								状態:
								すき間を通せんぼして内側だけきれいに塗れました！（緑線がマーチングスクエアの輪郭）
							</span>
						)}
					</div>
				);
			}}
		/>
	);
}

const CELL_PX = 10;
const GRID_COLS = 54;
const GRID_ROWS = 32;
const ORIGIN_X = -(GRID_COLS * CELL_PX) / 2;
const ORIGIN_Y = -(GRID_ROWS * CELL_PX) / 2;

const INITIAL_HANDLES: DraggableHandle[] = [
	{
		id: "gapTip",
		x: 102,
		y: 22,
		label: "すき間の端",
		color: "#ec4899",
	},
];

const MARCHING_CASE_SEGMENTS: Record<
	number,
	[number, number, number, number][]
> = {
	1: [[0, 0.5, 0.5, 0]],
	2: [[0.5, 0, 1, 0.5]],
	3: [[0, 0.5, 1, 0.5]],
	4: [[1, 0.5, 0.5, 1]],
	5: [
		[0, 0.5, 0.5, 1],
		[0.5, 0, 1, 0.5],
	],
	6: [[0.5, 0, 0.5, 1]],
	7: [[0, 0.5, 0.5, 1]],
	8: [[0.5, 1, 0, 0.5]],
	9: [[0.5, 0, 0.5, 1]],
	10: [
		[0, 0.5, 0.5, 0],
		[0.5, 1, 1, 0.5],
	],
	11: [[0.5, 1, 1, 0.5]],
	12: [[0, 0.5, 1, 0.5]],
	13: [[0.5, 0, 1, 0.5]],
	14: [[0, 0.5, 0.5, 0]],
};

function cellCenterToWorld(col: number, row: number): Vec2 {
	return {
		x: ORIGIN_X + (col + 0.5) * CELL_PX,
		y: ORIGIN_Y + (row + 0.5) * CELL_PX,
	};
}

function rasterizeLineBarrier(
	barrier: Uint8Array,
	fromWorld: Vec2,
	toWorld: Vec2,
) {
	const steps = Math.max(
		4,
		Math.ceil(Math.hypot(toWorld.x - fromWorld.x, toWorld.y - fromWorld.y) / 3),
	);
	for (let step = 0; step <= steps; step++) {
		const ratio = step / steps;
		const worldX = fromWorld.x + (toWorld.x - fromWorld.x) * ratio;
		const worldY = fromWorld.y + (toWorld.y - fromWorld.y) * ratio;
		const col = Math.floor((worldX - ORIGIN_X) / CELL_PX);
		const row = Math.floor((worldY - ORIGIN_Y) / CELL_PX);
		if (col >= 0 && col < GRID_COLS && row >= 0 && row < GRID_ROWS) {
			barrier[row * GRID_COLS + col] = 1;
		}
	}
}

function computeChamfer34(barrier: Uint8Array): Uint16Array {
	const total = GRID_COLS * GRID_ROWS;
	const dist = new Uint16Array(total);
	const inf = 30000;
	for (let index = 0; index < total; index++) {
		dist[index] = barrier[index] === 1 ? 0 : inf;
	}

	// Forward pass (bottom-left -> top-right in grid coordinates)
	for (let row = 0; row < GRID_ROWS; row++) {
		for (let col = 0; col < GRID_COLS; col++) {
			const idx = row * GRID_COLS + col;
			if (dist[idx] === 0) continue;
			let best = dist[idx];
			if (col > 0) best = Math.min(best, dist[idx - 1] + 3);
			if (row > 0) {
				best = Math.min(best, dist[idx - GRID_COLS] + 3);
				if (col > 0) best = Math.min(best, dist[idx - GRID_COLS - 1] + 4);
				if (col < GRID_COLS - 1) {
					best = Math.min(best, dist[idx - GRID_COLS + 1] + 4);
				}
			}
			dist[idx] = best;
		}
	}

	// Backward pass
	for (let row = GRID_ROWS - 1; row >= 0; row--) {
		for (let col = GRID_COLS - 1; col >= 0; col--) {
			const idx = row * GRID_COLS + col;
			if (dist[idx] === 0) continue;
			let best = dist[idx];
			if (col < GRID_COLS - 1) best = Math.min(best, dist[idx + 1] + 3);
			if (row < GRID_ROWS - 1) {
				best = Math.min(best, dist[idx + GRID_COLS] + 3);
				if (col < GRID_COLS - 1) {
					best = Math.min(best, dist[idx + GRID_COLS + 1] + 4);
				}
				if (col > 0) best = Math.min(best, dist[idx + GRID_COLS - 1] + 4);
			}
			dist[idx] = best;
		}
	}

	return dist;
}

function runBucketSimulation(
	gapTip: Vec2,
	gapCloseLevel: number,
): GridSimulation {
	const total = GRID_COLS * GRID_ROWS;
	const barrier = new Uint8Array(total);

	// Cat-head speech shape with one adjustable gap on the right wall
	const outlineChain: Vec2[] = [
		{ x: 102, y: -20 },
		{ x: 92, y: -95 },
		{ x: 0, y: -112 },
		{ x: -95, y: -95 },
		{ x: -115, y: 15 },
		{ x: -95, y: 118 },
		{ x: -35, y: 72 },
		{ x: 35, y: 72 },
		{ x: 95, y: 118 },
		gapTip,
	];
	for (let index = 0; index + 1 < outlineChain.length; index++) {
		rasterizeLineBarrier(barrier, outlineChain[index], outlineChain[index + 1]);
	}

	const chamferDist = computeChamfer34(barrier);
	const sealThreshold = gapCloseLevel * 3;

	// Flood fill from seed (center)
	const seedCol = Math.floor((0 - ORIGIN_X) / CELL_PX);
	const seedRow = Math.floor((-10 - ORIGIN_Y) / CELL_PX);
	const seedIdx = seedRow * GRID_COLS + seedCol;

	const filled = new Uint8Array(total);
	const parent = new Int32Array(total).fill(-1);
	const queue = new Int32Array(total);
	let head = 0;
	let tail = 0;

	if (barrier[seedIdx] === 0) {
		filled[seedIdx] = 1;
		queue[tail++] = seedIdx;
	}

	let borderEscapeIdx = -1;
	const neighborOffsets = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1],
	];

	while (head < tail) {
		const currentIdx = queue[head++];
		const col = currentIdx % GRID_COLS;
		const row = (currentIdx - col) / GRID_COLS;
		if (
			borderEscapeIdx === -1 &&
			(col === 0 || col === GRID_COLS - 1 || row === 0 || row === GRID_ROWS - 1)
		) {
			borderEscapeIdx = currentIdx;
		}

		for (const [offsetCol, offsetRow] of neighborOffsets) {
			const nextCol = col + offsetCol;
			const nextRow = row + offsetRow;
			if (
				nextCol < 0 ||
				nextCol >= GRID_COLS ||
				nextRow < 0 ||
				nextRow >= GRID_ROWS
			) {
				continue;
			}
			const nextIdx = nextRow * GRID_COLS + nextCol;
			if (filled[nextIdx] === 1 || barrier[nextIdx] === 1) continue;

			// Virtual gap-closing barrier: block narrow passages when moving into a narrow throat
			if (
				gapCloseLevel > 0 &&
				chamferDist[nextIdx] <= sealThreshold &&
				chamferDist[nextIdx] <= chamferDist[currentIdx]
			) {
				continue;
			}

			filled[nextIdx] = 1;
			parent[nextIdx] = currentIdx;
			queue[tail++] = nextIdx;
		}
	}

	// Expand filled mask by 1 cell into adjacent chamfer-blocked rim so fill reaches the line cleanly
	if (borderEscapeIdx === -1 && gapCloseLevel > 0) {
		for (let pass = 0; pass < gapCloseLevel; pass++) {
			const snapshot = filled.slice();
			for (let row = 1; row < GRID_ROWS - 1; row++) {
				for (let col = 1; col < GRID_COLS - 1; col++) {
					const idx = row * GRID_COLS + col;
					if (snapshot[idx] === 1 || barrier[idx] === 1) continue;
					if (
						snapshot[idx - 1] === 1 ||
						snapshot[idx + 1] === 1 ||
						snapshot[idx - GRID_COLS] === 1 ||
						snapshot[idx + GRID_COLS] === 1
					) {
						if (chamferDist[idx] < chamferDist[seedIdx]) {
							filled[idx] = 1;
						}
					}
				}
			}
		}
	}

	// Find narrowest bottleneck along escape path if leaked
	let leakCell: { col: number; row: number } | null = null;
	if (borderEscapeIdx !== -1) {
		let bestDist = 99999;
		let traceIdx = borderEscapeIdx;
		while (traceIdx !== -1 && traceIdx !== seedIdx) {
			const d = chamferDist[traceIdx];
			if (d < bestDist) {
				bestDist = d;
				const col = traceIdx % GRID_COLS;
				const row = (traceIdx - col) / GRID_COLS;
				leakCell = { col, row };
			}
			traceIdx = parent[traceIdx];
		}
	}

	// Extract Marching Squares contour segments around filled cells
	const contourSegments: [Vec2, Vec2][] = [];
	if (borderEscapeIdx === -1) {
		for (let row = 0; row < GRID_ROWS - 1; row++) {
			for (let col = 0; col < GRID_COLS - 1; col++) {
				const bottomLeft = filled[row * GRID_COLS + col];
				const bottomRight = filled[row * GRID_COLS + (col + 1)];
				const topRight = filled[(row + 1) * GRID_COLS + (col + 1)];
				const topLeft = filled[(row + 1) * GRID_COLS + col];
				const code =
					topLeft * 8 + topRight * 4 + bottomRight * 2 + bottomLeft * 1;
				const segDefs = MARCHING_CASE_SEGMENTS[code];
				if (!segDefs) continue;
				const baseWorld = cellCenterToWorld(col, row);
				for (const [ax, ay, bx, by] of segDefs) {
					contourSegments.push([
						{
							x: baseWorld.x + ax * CELL_PX,
							y: baseWorld.y + ay * CELL_PX,
						},
						{
							x: baseWorld.x + bx * CELL_PX,
							y: baseWorld.y + by * CELL_PX,
						},
					]);
				}
			}
		}
	}

	return {
		barrier,
		chamferDist,
		filled,
		leakedOut: borderEscapeIdx !== -1,
		leakCell,
		contourSegments,
	};
}

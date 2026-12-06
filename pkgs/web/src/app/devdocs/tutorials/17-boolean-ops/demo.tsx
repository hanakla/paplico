"use client";

import { useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type BooleanOperationMode = "union" | "difference" | "intersection" | "xor";
type SecondaryShapeKind = "circle" | "square" | "star";

type SplitEdgePiece = {
	start: Vec2;
	end: Vec2;
	fromShape: "A" | "B";
	insideOther: boolean;
	kept: boolean;
	reversed: boolean;
};

type BooleanAnalysis = {
	intersections: Vec2[];
	pieces: SplitEdgePiece[];
	loops: Vec2[][];
};

// lint-unused-ignore
export default function BooleanOpsDemo() {
	const [operation, setOperation] = useState<BooleanOperationMode>("union");
	const [shapeBKind, setShapeBKind] = useState<SecondaryShapeKind>("circle");
	const [radiusB, setRadiusB] = useState(78);

	const selectUnion = useEventCallback(() => setOperation("union"));
	const selectDifference = useEventCallback(() => setOperation("difference"));
	const selectIntersection = useEventCallback(() =>
		setOperation("intersection"),
	);
	const selectXor = useEventCallback(() => setOperation("xor"));

	return (
		<InteractiveDemo
			title="2つの図形を重ねて、残る辺と消える辺を見比べよう"
			hint="青い中心 A とピンクの中心 B をドラッグして重ね方を変えてみてね"
			width={580}
			height={350}
			onReset={() => {
				setOperation("union");
				setShapeBKind("circle");
				setRadiusB(78);
			}}
			initialHandles={[
				{ id: "centerA", x: -42, y: 6, label: "A", color: "#3a86ff" },
				{ id: "centerB", x: 44, y: -6, label: "B", color: "#e0457b" },
			]}
			controls={
				<div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap gap-1.5">
						<button
							type="button"
							onClick={selectUnion}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								operation === "union"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							Union（合体）
						</button>
						<button
							type="button"
							onClick={selectDifference}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								operation === "difference"
									? "bg-amber-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							Difference（型抜き A − B）
						</button>
						<button
							type="button"
							onClick={selectIntersection}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								operation === "intersection"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							Intersection（共通部分）
						</button>
						<button
							type="button"
							onClick={selectXor}
							className={`rounded-md px-2.5 py-1.5 font-semibold transition-colors ${
								operation === "xor"
									? "bg-purple-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							XOR（重なり抜き）
						</button>
					</div>

					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div className="flex items-center gap-2">
							<span className="text-muted-foreground">図形 B の形:</span>
							{(
								[
									["circle", "丸"],
									["square", "四角"],
									["star", "星"],
								] as const
							).map(([kind, label]) => (
								<button
									key={kind}
									type="button"
									onClick={() => setShapeBKind(kind)}
									className={`rounded border px-2 py-0.5 ${
										shapeBKind === kind
											? "border-pink-500/60 bg-pink-500/15 text-pink-700 dark:text-pink-300"
											: "border-border bg-background text-foreground hover:bg-muted-hover"
									}`}
								>
									{label}
								</button>
							))}
						</div>
						<label className="flex flex-col gap-1">
							<span>図形 B の大きさ: {radiusB} px</span>
							<input
								type="range"
								min="42"
								max="110"
								step="2"
								value={radiusB}
								onChange={(event) => setRadiusB(Number(event.target.value))}
							/>
						</label>
					</div>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const centerA = handles.centerA ?? { x: -42, y: 6 };
				const centerB = handles.centerB ?? { x: 44, y: -6 };

				const polygonA = buildRoundedRectPolygon(centerA, 86, 68, 18);
				const polygonB = buildSecondaryPolygon(centerB, radiusB, shapeBKind);
				const analysis = computePolygonBoolean(polygonA, polygonB, operation);

				// 1. Fill the combined boolean region using Canvas2D nonzero winding
				drawFilledLoops(helpers, analysis.loops, "rgb(42 157 143 / 0.24)");

				// 2. Draw discarded pieces as faint dashed lines
				for (const piece of analysis.pieces) {
					if (piece.kept) continue;
					helpers.drawLine(piece.start, piece.end, {
						color:
							piece.fromShape === "A"
								? "rgb(58 134 255 / 0.28)"
								: "rgb(224 69 123 / 0.28)",
						width: 1.4,
						dash: [4, 4],
					});
				}

				// 3. Draw kept pieces as thick bright edges (with direction arrow if reversed)
				for (const piece of analysis.pieces) {
					if (!piece.kept) continue;
					const edgeStart = piece.reversed ? piece.end : piece.start;
					const edgeEnd = piece.reversed ? piece.start : piece.end;
					const strokeColor = piece.fromShape === "A" ? "#3a86ff" : "#e0457b";
					helpers.drawLine(edgeStart, edgeEnd, {
						color: strokeColor,
						width: 3.2,
					});
					const segmentLength = Math.hypot(
						edgeEnd.x - edgeStart.x,
						edgeEnd.y - edgeStart.y,
					);
					if (piece.reversed && segmentLength > 18) {
						const midPoint = {
							x: (edgeStart.x + edgeEnd.x) * 0.5,
							y: (edgeStart.y + edgeEnd.y) * 0.5,
						};
						const stepForward = {
							x: midPoint.x + ((edgeEnd.x - edgeStart.x) / segmentLength) * 6,
							y: midPoint.y + ((edgeEnd.y - edgeStart.y) / segmentLength) * 6,
						};
						helpers.drawArrow(midPoint, stepForward, {
							color: "#ffbe0b",
							width: 2,
							headSize: 6,
						});
					}
				}

				// 4. Draw white circles at every intersection point
				for (const point of analysis.intersections) {
					const screenPoint = helpers.worldToScreen(point);
					helpers.ctx.save();
					helpers.ctx.beginPath();
					helpers.ctx.arc(screenPoint.x, screenPoint.y, 5, 0, Math.PI * 2);
					helpers.ctx.fillStyle = "#ffffff";
					helpers.ctx.fill();
					helpers.ctx.lineWidth = 2;
					helpers.ctx.strokeStyle = "#1d3557";
					helpers.ctx.stroke();
					helpers.ctx.restore();
				}
			}}
			footer={(handles) => {
				const centerA = handles.centerA ?? { x: -42, y: 6 };
				const centerB = handles.centerB ?? { x: 44, y: -6 };
				const polygonA = buildRoundedRectPolygon(centerA, 86, 68, 18);
				const polygonB = buildSecondaryPolygon(centerB, radiusB, shapeBKind);
				const analysis = computePolygonBoolean(polygonA, polygonB, operation);
				const keptCount = analysis.pieces.filter((piece) => piece.kept).length;
				const droppedCount = analysis.pieces.length - keptCount;

				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span>
							交点（白丸）: <strong>{analysis.intersections.length} 個</strong>
						</span>
						<span>
							採用された辺（太線）:{" "}
							<strong className="text-emerald-800 dark:text-emerald-300">
								{keptCount} 本
							</strong>{" "}
							／ 捨てられた辺（点線）:{" "}
							<strong className="text-muted-foreground">
								{droppedCount} 本
							</strong>
						</span>
					</div>
				);
			}}
		/>
	);
}

function buildRoundedRectPolygon(
	center: Vec2,
	halfWidth: number,
	halfHeight: number,
	cornerRadius: number,
): Vec2[] {
	const points: Vec2[] = [];
	const cornerSteps = 5;
	const corners = [
		{
			centerX: center.x + halfWidth - cornerRadius,
			centerY: center.y - halfHeight + cornerRadius,
			startAngle: -Math.PI / 2,
		},
		{
			centerX: center.x + halfWidth - cornerRadius,
			centerY: center.y + halfHeight - cornerRadius,
			startAngle: 0,
		},
		{
			centerX: center.x - halfWidth + cornerRadius,
			centerY: center.y + halfHeight - cornerRadius,
			startAngle: Math.PI / 2,
		},
		{
			centerX: center.x - halfWidth + cornerRadius,
			centerY: center.y - halfHeight + cornerRadius,
			startAngle: Math.PI,
		},
	];

	for (const corner of corners) {
		for (let step = 0; step <= cornerSteps; step++) {
			const angle = corner.startAngle + (Math.PI / 2) * (step / cornerSteps);
			points.push({
				x: corner.centerX + Math.cos(angle) * cornerRadius,
				y: corner.centerY + Math.sin(angle) * cornerRadius,
			});
		}
	}
	return points;
}

function buildSecondaryPolygon(
	center: Vec2,
	radius: number,
	kind: SecondaryShapeKind,
): Vec2[] {
	if (kind === "square") {
		const side = radius * 0.88;
		return [
			{ x: center.x - side, y: center.y - side },
			{ x: center.x + side, y: center.y - side },
			{ x: center.x + side, y: center.y + side },
			{ x: center.x - side, y: center.y + side },
		];
	}

	if (kind === "star") {
		const spikes = 5;
		const points: Vec2[] = [];
		for (let index = 0; index < spikes * 2; index++) {
			const currentRadius = index % 2 === 0 ? radius * 1.08 : radius * 0.48;
			const angle = (Math.PI * index) / spikes + Math.PI / 2;
			points.push({
				x: center.x + Math.cos(angle) * currentRadius,
				y: center.y + Math.sin(angle) * currentRadius,
			});
		}
		return points;
	}

	const segments = 28;
	const points: Vec2[] = [];
	for (let index = 0; index < segments; index++) {
		const angle = (Math.PI * 2 * index) / segments;
		points.push({
			x: center.x + Math.cos(angle) * radius,
			y: center.y + Math.sin(angle) * radius,
		});
	}
	return points;
}

function intersectLineSegments(
	startA: Vec2,
	endA: Vec2,
	startB: Vec2,
	endB: Vec2,
): { ratioA: number; ratioB: number; point: Vec2 } | null {
	const diffAX = endA.x - startA.x;
	const diffAY = endA.y - startA.y;
	const diffBX = endB.x - startB.x;
	const diffBY = endB.y - startB.y;
	const cross = diffAX * diffBY - diffAY * diffBX;
	if (Math.abs(cross) < 1e-8) return null;

	const offsetX = startB.x - startA.x;
	const offsetY = startB.y - startA.y;
	const ratioA = (offsetX * diffBY - offsetY * diffBX) / cross;
	const ratioB = (offsetX * diffAY - offsetY * diffAX) / cross;

	if (ratioA <= 1e-6 || ratioA >= 1 - 1e-6) return null;
	if (ratioB <= 1e-6 || ratioB >= 1 - 1e-6) return null;

	return {
		ratioA,
		ratioB,
		point: {
			x: startA.x + diffAX * ratioA,
			y: startA.y + diffAY * ratioA,
		},
	};
}

function isPointInsidePolygon(point: Vec2, polygon: Vec2[]): boolean {
	let inside = false;
	for (
		let index = 0, previous = polygon.length - 1;
		index < polygon.length;
		previous = index++
	) {
		const vertexA = polygon[index];
		const vertexB = polygon[previous];
		const crossesY =
			vertexA.y > point.y !== vertexB.y > point.y &&
			point.x <
				((vertexB.x - vertexA.x) * (point.y - vertexA.y)) /
					(vertexB.y - vertexA.y) +
					vertexA.x;
		if (crossesY) {
			inside = !inside;
		}
	}
	return inside;
}

function decidePieceAction(
	fromShape: "A" | "B",
	insideOther: boolean,
	operation: BooleanOperationMode,
): { kept: boolean; reversed: boolean } {
	if (operation === "union") {
		return { kept: !insideOther, reversed: false };
	}
	if (operation === "intersection") {
		return { kept: insideOther, reversed: false };
	}
	if (operation === "difference") {
		if (fromShape === "A") {
			return { kept: !insideOther, reversed: false };
		}
		return { kept: insideOther, reversed: true };
	}
	return { kept: true, reversed: insideOther };
}

function computePolygonBoolean(
	polygonA: Vec2[],
	polygonB: Vec2[],
	operation: BooleanOperationMode,
): BooleanAnalysis {
	const cutsA: number[][] = polygonA.map(() => [0, 1]);
	const cutsB: number[][] = polygonB.map(() => [0, 1]);
	const intersections: Vec2[] = [];

	for (let indexA = 0; indexA < polygonA.length; indexA++) {
		const startA = polygonA[indexA];
		const endA = polygonA[(indexA + 1) % polygonA.length];
		for (let indexB = 0; indexB < polygonB.length; indexB++) {
			const startB = polygonB[indexB];
			const endB = polygonB[(indexB + 1) % polygonB.length];
			const hit = intersectLineSegments(startA, endA, startB, endB);
			if (!hit) continue;
			cutsA[indexA].push(hit.ratioA);
			cutsB[indexB].push(hit.ratioB);
			if (
				!intersections.some(
					(saved) =>
						Math.hypot(saved.x - hit.point.x, saved.y - hit.point.y) < 1.5,
				)
			) {
				intersections.push(hit.point);
			}
		}
	}

	const pieces: SplitEdgePiece[] = [];
	const appendSplitEdges = (
		polygon: Vec2[],
		otherPolygon: Vec2[],
		cuts: number[][],
		fromShape: "A" | "B",
	) => {
		for (let edgeIndex = 0; edgeIndex < polygon.length; edgeIndex++) {
			const edgeStart = polygon[edgeIndex];
			const edgeEnd = polygon[(edgeIndex + 1) % polygon.length];
			const sortedRatios = [...cuts[edgeIndex]].sort(
				(left, right) => left - right,
			);
			for (let cutIdx = 0; cutIdx < sortedRatios.length - 1; cutIdx++) {
				const ratio0 = sortedRatios[cutIdx];
				const ratio1 = sortedRatios[cutIdx + 1];
				if (ratio1 - ratio0 < 1e-5) continue;
				const subStart = {
					x: edgeStart.x + (edgeEnd.x - edgeStart.x) * ratio0,
					y: edgeStart.y + (edgeEnd.y - edgeStart.y) * ratio0,
				};
				const subEnd = {
					x: edgeStart.x + (edgeEnd.x - edgeStart.x) * ratio1,
					y: edgeStart.y + (edgeEnd.y - edgeStart.y) * ratio1,
				};
				const midPoint = {
					x: (subStart.x + subEnd.x) * 0.5,
					y: (subStart.y + subEnd.y) * 0.5,
				};
				const insideOther = isPointInsidePolygon(midPoint, otherPolygon);
				const action = decidePieceAction(fromShape, insideOther, operation);
				pieces.push({
					start: subStart,
					end: subEnd,
					fromShape,
					insideOther,
					kept: action.kept,
					reversed: action.reversed,
				});
			}
		}
	};

	appendSplitEdges(polygonA, polygonB, cutsA, "A");
	appendSplitEdges(polygonB, polygonA, cutsB, "B");

	const directedKept = pieces
		.filter((piece) => piece.kept)
		.map((piece) => ({
			start: piece.reversed ? piece.end : piece.start,
			end: piece.reversed ? piece.start : piece.end,
			reversed: piece.reversed,
		}));

	const loops = chainDirectedSegments(directedKept);
	return { intersections, pieces, loops };
}

function chainDirectedSegments(
	segments: Array<{ start: Vec2; end: Vec2; reversed: boolean }>,
): Vec2[][] {
	const used = new Set<number>();
	const loops: Vec2[][] = [];
	const matchTolerance = 0.5;

	for (let startIdx = 0; startIdx < segments.length; startIdx++) {
		if (used.has(startIdx)) continue;
		used.add(startIdx);
		const firstSeg = segments[startIdx];
		const loop: Vec2[] = [firstSeg.start, firstSeg.end];
		let currentSeg = firstSeg;

		for (let guard = 0; guard < segments.length + 2; guard++) {
			const tail = loop[loop.length - 1];
			if (
				loop.length > 3 &&
				Math.hypot(tail.x - loop[0].x, tail.y - loop[0].y) <= matchTolerance
			) {
				break;
			}
			let chosenIndex = -1;
			let bestDistance = matchTolerance;
			// Prefer alternating reversed/unreversed at degree-4 XOR crossings
			for (const preferOpposite of [true, false]) {
				if (chosenIndex !== -1) break;
				for (
					let candidateIdx = 0;
					candidateIdx < segments.length;
					candidateIdx++
				) {
					if (used.has(candidateIdx)) continue;
					const candidate = segments[candidateIdx];
					if (preferOpposite && candidate.reversed === currentSeg.reversed) {
						continue;
					}
					const distance = Math.hypot(
						candidate.start.x - tail.x,
						candidate.start.y - tail.y,
					);
					if (distance <= bestDistance) {
						bestDistance = distance;
						chosenIndex = candidateIdx;
					}
				}
			}
			if (chosenIndex === -1) break;
			used.add(chosenIndex);
			currentSeg = segments[chosenIndex];
			loop.push(currentSeg.end);
		}
		if (loop.length >= 3) {
			loops.push(loop);
		}
	}
	return loops;
}

function drawFilledLoops(
	helpers: CanvasHelpers,
	loops: Vec2[][],
	fillColor: string,
): void {
	if (loops.length === 0) return;
	const context = helpers.ctx;
	context.save();
	context.fillStyle = fillColor;
	context.beginPath();
	for (const loop of loops) {
		const firstScreen = helpers.worldToScreen(loop[0]);
		context.moveTo(firstScreen.x, firstScreen.y);
		for (let index = 1; index < loop.length; index++) {
			const screenPoint = helpers.worldToScreen(loop[index]);
			context.lineTo(screenPoint.x, screenPoint.y);
		}
		context.closePath();
	}
	context.fill("nonzero");
	context.restore();
}

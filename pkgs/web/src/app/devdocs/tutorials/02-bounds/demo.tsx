"use client";

import {
	AlignCenterVertical,
	AlignLeft,
	AlignStartHorizontal,
	Columns3,
	Grid2x2,
} from "lucide-react";
import { useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type {
	AABB,
	CanvasHelpers,
	Vec2,
} from "../_components/TutorialCanvas2D";

type DemoMode = "canvas" | "atlas";

type ShapeSpec = {
	id: string;
	label: string;
	halfWidth: number;
	halfHeight: number;
	color: string;
	kind: "rect" | "triangle" | "diamond";
};

type PackedEntry = {
	id: string;
	label: string;
	color: string;
	x: number;
	y: number;
	width: number;
	height: number;
};

type FreeRect = {
	x: number;
	y: number;
	width: number;
	height: number;
};

// lint-unused-ignore
export default function BoundsDemo() {
	const [mode, setMode] = useState<DemoMode>("canvas");
	const [alignedHandles, setAlignedHandles] = useState<
		DraggableHandle[] | null
	>(null);
	const [alignVersion, setAlignVersion] = useState(0);
	const [atlasScale, setAtlasScale] = useState(1);
	const latestHandlesRef = useRef<Record<string, Vec2>>(
		handlesArrayToMap(INITIAL_HANDLES),
	);

	const handleReset = useEventCallback(() => {
		latestHandlesRef.current = handlesArrayToMap(INITIAL_HANDLES);
		setAlignedHandles(null);
		setAtlasScale(1);
	});

	const applyAlignment = useEventCallback(
		(alignKind: "left" | "top" | "centerV" | "distributeH") => {
			const current = latestHandlesRef.current;
			const items = SHAPE_SPECS.map((spec) => {
				const center = current[spec.id] ?? { x: 0, y: 0 };
				return {
					spec,
					center,
					bounds: buildShapeBounds(center, spec.halfWidth, spec.halfHeight),
				};
			});

			const totalBox = computeUnionBounds(items.map((item) => item.bounds));
			if (!totalBox) return;

			const nextPositions = new Map<string, Vec2>();
			if (alignKind === "distributeH") {
				const sorted = [...items].sort(
					(first, second) => first.center.x - second.center.x,
				);
				const firstCenterX = sorted[0].center.x;
				const lastCenterX = sorted[sorted.length - 1].center.x;
				const stepX = (lastCenterX - firstCenterX) / (sorted.length - 1);
				for (let index = 0; index < sorted.length; index++) {
					const entry = sorted[index];
					nextPositions.set(entry.spec.id, {
						x: Math.round(firstCenterX + stepX * index),
						y: entry.center.y,
					});
				}
			} else {
				const referenceCenterY = (totalBox.min.y + totalBox.max.y) / 2;
				for (const entry of items) {
					let deltaX = 0;
					let deltaY = 0;
					if (alignKind === "left") {
						deltaX = totalBox.min.x - entry.bounds.min.x;
					} else if (alignKind === "top") {
						deltaY = totalBox.max.y - entry.bounds.max.y;
					} else if (alignKind === "centerV") {
						const itemCenterY = (entry.bounds.min.y + entry.bounds.max.y) / 2;
						deltaY = referenceCenterY - itemCenterY;
					}
					nextPositions.set(entry.spec.id, {
						x: Math.round(entry.center.x + deltaX),
						y: Math.round(entry.center.y + deltaY),
					});
				}
			}

			setAlignVersion((prev) => prev + 1);
			const updatedHandles = INITIAL_HANDLES.map((handle) => {
				const moved = nextPositions.get(handle.id);
				return moved ? { ...handle, x: moved.x, y: moved.y } : handle;
			});
			latestHandlesRef.current = handlesArrayToMap(updatedHandles);
			setAlignedHandles(updatedHandles);
		},
	);

	return (
		<InteractiveDemo
			title="3つの図形を動かして、箱の重なり・整列・箱詰めを見てみよう"
			hint={
				mode === "canvas"
					? "丸い点をドラッグするか、上の整列ボタンを押してみてね"
					: "つまみでサイズ倍率を変えると、1枚のシートへの詰め方が変わるよ"
			}
			width={580}
			height={340}
			initialHandles={mode === "canvas" ? INITIAL_HANDLES : []}
			overrideHandles={mode === "canvas" ? alignedHandles : null}
			overrideVersion={alignVersion}
			onReset={handleReset}
			controls={
				<div className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							onClick={() => setMode("canvas")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								mode === "canvas"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① 箱の重なり・整列・画面外判定
						</button>
						<button
							type="button"
							onClick={() => setMode("atlas")}
							className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition-colors ${
								mode === "atlas"
									? "bg-emerald-700 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							<Grid2x2 size={13} />② 1枚のシートへの箱詰め（アトラス）
						</button>
					</div>

					{mode === "canvas" ? (
						<div className="flex flex-wrap items-center gap-1.5 pt-1">
							<span className="text-muted-foreground">箱を使った整列：</span>
							<button
								type="button"
								onClick={() => applyAlignment("left")}
								className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-foreground hover:bg-muted-hover"
							>
								<AlignLeft size={13} />
								左揃え
							</button>
							<button
								type="button"
								onClick={() => applyAlignment("top")}
								className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-foreground hover:bg-muted-hover"
							>
								<AlignStartHorizontal size={13} />
								上揃え
							</button>
							<button
								type="button"
								onClick={() => applyAlignment("centerV")}
								className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-foreground hover:bg-muted-hover"
							>
								<AlignCenterVertical size={13} />
								上下の中央揃え
							</button>
							<button
								type="button"
								onClick={() => applyAlignment("distributeH")}
								className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-foreground hover:bg-muted-hover"
							>
								<Columns3 size={13} />
								横を等間隔に並べる
							</button>
						</div>
					) : (
						<label className="flex flex-col gap-1 pt-1 sm:max-w-xs">
							<span>
								切り抜きマスクの大きさ倍率: {atlasScale.toFixed(2)} 倍
							</span>
							<input
								type="range"
								min="0.7"
								max="1.35"
								step="0.05"
								value={atlasScale}
								onChange={(event) => setAtlasScale(Number(event.target.value))}
							/>
						</label>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				if (mode === "atlas") {
					drawAtlasScene(helpers, atlasScale);
					return;
				}

				latestHandlesRef.current = handles;
				helpers.drawAxes({ gridSize: 50 });

				// Simulated camera viewport box for viewport culling check
				const viewportBox: AABB = {
					min: { x: -210, y: -125 },
					max: { x: 210, y: 125 },
				};
				helpers.drawAABB(viewportBox, {
					color: "rgb(148 163 184 / 0.55)",
					width: 1.5,
					fill: "rgb(148 163 184 / 0.04)",
				});
				helpers.drawText(
					{ x: viewportBox.min.x + 8, y: viewportBox.max.y - 12 },
					"カメラに映る範囲（この外に出た箱は描画スキップ）",
					{ color: "rgb(148 163 184 / 0.85)", size: 11 },
				);

				const boxes = SHAPE_SPECS.map((spec) => {
					const center = handles[spec.id] ?? { x: 0, y: 0 };
					return {
						spec,
						center,
						bounds: buildShapeBounds(center, spec.halfWidth, spec.halfHeight),
					};
				});

				// Combined bounding box around all shapes
				const combinedBox = computeUnionBounds(
					boxes.map((entry) => entry.bounds),
				);
				if (combinedBox) {
					helpers.drawAABB(combinedBox, {
						color: "#f4a261",
						width: 1.5,
						fill: "rgb(244 162 97 / 0.06)",
					});
					helpers.drawText(
						{ x: combinedBox.max.x - 4, y: combinedBox.max.y + 11 },
						"全体を囲む箱 (unionBounds)",
						{ color: "#f4a261", size: 11, anchor: "end" },
					);
				}

				// Check pairwise overlaps
				const overlappingIds = new Set<string>();
				for (let firstIndex = 0; firstIndex < boxes.length; firstIndex++) {
					for (
						let secondIndex = firstIndex + 1;
						secondIndex < boxes.length;
						secondIndex++
					) {
						const overlapBox = computeIntersectionBox(
							boxes[firstIndex].bounds,
							boxes[secondIndex].bounds,
						);
						if (overlapBox) {
							overlappingIds.add(boxes[firstIndex].spec.id);
							overlappingIds.add(boxes[secondIndex].spec.id);
							helpers.drawAABB(overlapBox, {
								color: "#e0457b",
								width: 2,
								fill: "rgb(224 69 123 / 0.28)",
							});
						}
					}
				}

				// Draw each shape and its AABB
				for (const entry of boxes) {
					const inViewport = checkBoxesOverlap(entry.bounds, viewportBox);
					const isOverlapping = overlappingIds.has(entry.spec.id);
					const strokeColor = !inViewport
						? "rgb(148 163 184 / 0.45)"
						: isOverlapping
							? "#e0457b"
							: entry.spec.color;
					const fillColor = !inViewport
						? "rgb(148 163 184 / 0.1)"
						: isOverlapping
							? "rgb(224 69 123 / 0.16)"
							: `${entry.spec.color}24`;

					drawSampleShape(
						helpers,
						entry.center,
						entry.spec,
						strokeColor,
						fillColor,
					);
					helpers.drawAABB(entry.bounds, {
						color: strokeColor,
						width: isOverlapping ? 2 : 1.5,
					});
					if (!inViewport) {
						helpers.drawText(
							{ x: entry.center.x, y: entry.bounds.min.y - 12 },
							"画面外スキップ！",
							{ color: "#94a3b8", size: 11, anchor: "center" },
						);
					}
				}
			}}
			footer={(handles) => {
				if (mode === "atlas") {
					const { packed, freeRects } = packSampleMasks(atlasScale);
					return (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>
								シートサイズ:{" "}
								<strong className="font-mono">320 × 220 px</strong> ／
								詰められた箱: <strong>{packed.length} 個</strong>
							</span>
							<span className="text-muted-foreground">
								残りの空き長方形（点線）: {freeRects.length} 個
							</span>
						</div>
					);
				}

				const viewportBox: AABB = {
					min: { x: -210, y: -125 },
					max: { x: 210, y: 125 },
				};
				const boxes = SHAPE_SPECS.map((spec) => {
					const center = handles[spec.id] ?? { x: 0, y: 0 };
					return {
						spec,
						bounds: buildShapeBounds(center, spec.halfWidth, spec.halfHeight),
					};
				});
				let overlapCount = 0;
				for (let firstIndex = 0; firstIndex < boxes.length; firstIndex++) {
					for (
						let secondIndex = firstIndex + 1;
						secondIndex < boxes.length;
						secondIndex++
					) {
						if (
							checkBoxesOverlap(
								boxes[firstIndex].bounds,
								boxes[secondIndex].bounds,
							)
						) {
							overlapCount++;
						}
					}
				}
				const visibleCount = boxes.filter((entry) =>
					checkBoxesOverlap(entry.bounds, viewportBox),
				).length;
				const combinedBox = computeUnionBounds(
					boxes.map((entry) => entry.bounds),
				);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-pink-500/30 bg-pink-500/10 p-2">
							<div className="font-semibold text-pink-700 dark:text-pink-300">
								重なっているペア
							</div>
							<div className="font-mono text-sm">
								{overlapCount > 0
									? `${overlapCount} 組が重なり中！`
									: "重なりなし"}
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								全体の箱 (unionBounds)
							</div>
							<div className="font-mono text-sm">
								{combinedBox
									? `${Math.round(combinedBox.max.x - combinedBox.min.x)} × ${Math.round(combinedBox.max.y - combinedBox.min.y)}`
									: "-"}
							</div>
						</div>
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								カメラ内の図形
							</div>
							<div className="font-mono text-sm">
								{visibleCount} / {boxes.length} 個を描画
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

const SHAPE_SPECS: ShapeSpec[] = [
	{
		id: "boxA",
		label: "A",
		halfWidth: 46,
		halfHeight: 34,
		color: "#3a86ff",
		kind: "triangle",
	},
	{
		id: "boxB",
		label: "B",
		halfWidth: 38,
		halfHeight: 44,
		color: "#2a9d8f",
		kind: "diamond",
	},
	{
		id: "boxC",
		label: "C",
		halfWidth: 50,
		halfHeight: 28,
		color: "#a855f7",
		kind: "rect",
	},
];

const INITIAL_HANDLES: DraggableHandle[] = [
	{ id: "boxA", x: -115, y: 35, label: "A", color: "#3a86ff" },
	{ id: "boxB", x: -15, y: -25, label: "B", color: "#2a9d8f" },
	{ id: "boxC", x: 115, y: 20, label: "C", color: "#a855f7" },
];

function handlesArrayToMap(handles: DraggableHandle[]): Record<string, Vec2> {
	const map: Record<string, Vec2> = {};
	for (const handle of handles) {
		map[handle.id] = { x: handle.x, y: handle.y };
	}
	return map;
}

function buildShapeBounds(
	center: Vec2,
	halfWidth: number,
	halfHeight: number,
): AABB {
	return {
		min: { x: center.x - halfWidth, y: center.y - halfHeight },
		max: { x: center.x + halfWidth, y: center.y + halfHeight },
	};
}

function checkBoxesOverlap(boxA: AABB, boxB: AABB): boolean {
	return !(
		boxA.max.x < boxB.min.x ||
		boxA.min.x > boxB.max.x ||
		boxA.max.y < boxB.min.y ||
		boxA.min.y > boxB.max.y
	);
}

function computeIntersectionBox(boxA: AABB, boxB: AABB): AABB | null {
	const minX = Math.max(boxA.min.x, boxB.min.x);
	const maxX = Math.min(boxA.max.x, boxB.max.x);
	const minY = Math.max(boxA.min.y, boxB.min.y);
	const maxY = Math.min(boxA.max.y, boxB.max.y);
	if (minX >= maxX || minY >= maxY) return null;
	return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

function computeUnionBounds(boxes: AABB[]): AABB | null {
	if (boxes.length === 0) return null;
	let minX = boxes[0].min.x;
	let minY = boxes[0].min.y;
	let maxX = boxes[0].max.x;
	let maxY = boxes[0].max.y;
	for (let index = 1; index < boxes.length; index++) {
		minX = Math.min(minX, boxes[index].min.x);
		minY = Math.min(minY, boxes[index].min.y);
		maxX = Math.max(maxX, boxes[index].max.x);
		maxY = Math.max(maxY, boxes[index].max.y);
	}
	return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

function drawSampleShape(
	helpers: CanvasHelpers,
	center: Vec2,
	spec: ShapeSpec,
	strokeColor: string,
	fillColor: string,
) {
	if (spec.kind === "triangle") {
		helpers.drawPath(
			[
				{ x: center.x - spec.halfWidth, y: center.y - spec.halfHeight },
				{ x: center.x + spec.halfWidth, y: center.y - spec.halfHeight + 10 },
				{ x: center.x - 8, y: center.y + spec.halfHeight },
			],
			{ closed: true, color: strokeColor, fill: fillColor, width: 2 },
		);
		return;
	}
	if (spec.kind === "diamond") {
		helpers.drawPath(
			[
				{ x: center.x, y: center.y + spec.halfHeight },
				{ x: center.x + spec.halfWidth, y: center.y },
				{ x: center.x, y: center.y - spec.halfHeight },
				{ x: center.x - spec.halfWidth, y: center.y },
			],
			{ closed: true, color: strokeColor, fill: fillColor, width: 2 },
		);
		return;
	}
	helpers.drawPath(
		[
			{ x: center.x - spec.halfWidth, y: center.y - spec.halfHeight },
			{ x: center.x + spec.halfWidth, y: center.y - spec.halfHeight },
			{ x: center.x + spec.halfWidth - 14, y: center.y + spec.halfHeight },
			{ x: center.x - spec.halfWidth + 14, y: center.y + spec.halfHeight },
		],
		{ closed: true, color: strokeColor, fill: fillColor, width: 2 },
	);
}

function packSampleMasks(scale: number): {
	packed: PackedEntry[];
	freeRects: FreeRect[];
} {
	const atlasWidth = 320;
	const atlasHeight = 220;
	const freeRects: FreeRect[] = [
		{ x: 0, y: 0, width: atlasWidth, height: atlasHeight },
	];
	const requests = [
		{ id: "m1", label: "マスク A", width: 120, height: 90, color: "#3a86ff" },
		{ id: "m2", label: "マスク B", width: 95, height: 110, color: "#2a9d8f" },
		{ id: "m3", label: "マスク C", width: 110, height: 70, color: "#a855f7" },
		{ id: "m4", label: "マスク D", width: 80, height: 65, color: "#f4a261" },
		{ id: "m5", label: "マスク E", width: 70, height: 60, color: "#e0457b" },
	];

	const packed: PackedEntry[] = [];
	for (const request of requests) {
		const itemWidth = Math.round(request.width * scale);
		const itemHeight = Math.round(request.height * scale);
		let bestIndex = -1;
		let bestWaste = Number.POSITIVE_INFINITY;
		for (let index = 0; index < freeRects.length; index++) {
			const candidate = freeRects[index];
			if (itemWidth > candidate.width || itemHeight > candidate.height)
				continue;
			const waste = candidate.width * candidate.height - itemWidth * itemHeight;
			if (waste < bestWaste) {
				bestWaste = waste;
				bestIndex = index;
			}
		}
		if (bestIndex < 0) continue;

		const chosen = freeRects.splice(bestIndex, 1)[0];
		packed.push({
			id: request.id,
			label: request.label,
			color: request.color,
			x: chosen.x,
			y: chosen.y,
			width: itemWidth,
			height: itemHeight,
		});

		const remainingWidth = chosen.width - itemWidth;
		const remainingHeight = chosen.height - itemHeight;
		if (remainingWidth > remainingHeight) {
			if (remainingWidth > 0) {
				freeRects.push({
					x: chosen.x + itemWidth,
					y: chosen.y,
					width: remainingWidth,
					height: chosen.height,
				});
			}
			if (remainingHeight > 0) {
				freeRects.push({
					x: chosen.x,
					y: chosen.y + itemHeight,
					width: itemWidth,
					height: remainingHeight,
				});
			}
		} else {
			if (remainingWidth > 0) {
				freeRects.push({
					x: chosen.x + itemWidth,
					y: chosen.y,
					width: remainingWidth,
					height: itemHeight,
				});
			}
			if (remainingHeight > 0) {
				freeRects.push({
					x: chosen.x,
					y: chosen.y + itemHeight,
					width: chosen.width,
					height: remainingHeight,
				});
			}
		}
	}

	return { packed, freeRects };
}

function drawAtlasScene(helpers: CanvasHelpers, scale: number) {
	const atlasWidth = 320;
	const atlasHeight = 220;
	const originX = -atlasWidth / 2;
	const originTopY = atlasHeight / 2;

	// Sheet outline
	helpers.drawPath(
		[
			{ x: originX, y: originTopY },
			{ x: originX + atlasWidth, y: originTopY },
			{ x: originX + atlasWidth, y: originTopY - atlasHeight },
			{ x: originX, y: originTopY - atlasHeight },
		],
		{
			closed: true,
			color: "#64748b",
			width: 2,
			fill: helpers.theme.isDark
				? "rgb(15 23 42 / 0.45)"
				: "rgb(241 245 249 / 0.92)",
		},
	);
	helpers.drawText(
		{ x: 0, y: originTopY + 18 },
		"1枚の大きなマスク画像シート（MaskAtlasAllocator の箱詰め）",
		{ anchor: "center", color: "#cbd5e1", size: 12 },
	);

	const { packed, freeRects } = packSampleMasks(scale);

	for (const free of freeRects) {
		const box: AABB = {
			min: { x: originX + free.x, y: originTopY - (free.y + free.height) },
			max: { x: originX + free.x + free.width, y: originTopY - free.y },
		};
		helpers.drawAABB(box, {
			color: "rgb(148 163 184 / 0.45)",
			width: 1,
			fill: "rgb(148 163 184 / 0.05)",
		});
	}

	for (const entry of packed) {
		const minX = originX + entry.x + 1;
		const maxX = originX + entry.x + entry.width - 1;
		const maxY = originTopY - entry.y - 1;
		const minY = originTopY - (entry.y + entry.height) + 1;
		helpers.drawPath(
			[
				{ x: minX, y: maxY },
				{ x: maxX, y: maxY },
				{ x: maxX, y: minY },
				{ x: minX, y: minY },
			],
			{
				closed: true,
				color: entry.color,
				width: 2,
				fill: `${entry.color}36`,
			},
		);
		helpers.drawText(
			{ x: (minX + maxX) / 2, y: (minY + maxY) / 2 + 7 },
			entry.label,
			{ anchor: "center", color: entry.color, size: 11 },
		);
		helpers.drawText(
			{ x: (minX + maxX) / 2, y: (minY + maxY) / 2 - 8 },
			`${entry.width}×${entry.height}`,
			{ anchor: "center", color: "#cbd5e1", size: 10 },
		);
	}
}

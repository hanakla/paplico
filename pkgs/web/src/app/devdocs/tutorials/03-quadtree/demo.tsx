"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type {
	AABB,
	CanvasHelpers,
	Vec2,
} from "../_components/TutorialCanvas2D";

type DemoShape = {
	id: string;
	centerX: number;
	centerY: number;
	halfSize: number;
};

type TreeNode = {
	bounds: AABB;
	items: DemoShape[];
	children: TreeNode[] | null;
	depth: number;
};

type QueryStats = {
	foundIds: Set<string>;
	visitedNodes: TreeNode[];
	skippedNodes: TreeNode[];
	boxChecks: number;
};

// lint-unused-ignore
export default function QuadtreeDemo() {
	const [shapes, setShapes] = useState<DemoShape[]>(() =>
		createInitialShapes(),
	);
	const [queryHalfWidth, setQueryHalfWidth] = useState(65);
	const [queryHalfHeight, setQueryHalfHeight] = useState(50);

	const width = 580;
	const height = 350;
	const worldBounds: AABB = {
		min: { x: -width / 2 + 8, y: -height / 2 + 8 },
		max: { x: width / 2 - 8, y: height / 2 - 8 },
	};

	const handleCanvasClick = useEventCallback((worldPoint: Vec2) => {
		const clampedX = Math.max(
			worldBounds.min.x + 12,
			Math.min(worldBounds.max.x - 12, Math.round(worldPoint.x)),
		);
		const clampedY = Math.max(
			worldBounds.min.y + 12,
			Math.min(worldBounds.max.y - 12, Math.round(worldPoint.y)),
		);
		setShapes((prev) => [
			...prev,
			{
				id: `shape-${prev.length + 1}-${Date.now()}`,
				centerX: clampedX,
				centerY: clampedY,
				halfSize: 7,
			},
		]);
	});

	const handleAddRandomBatch = useEventCallback(() => {
		setShapes((prev) => {
			const added: DemoShape[] = [];
			for (let index = 0; index < 15; index++) {
				const seed = prev.length + index + 1;
				const randomX = Math.round(
					(pseudoRandom(seed * 17) - 0.5) * (width - 60),
				);
				const randomY = Math.round(
					(pseudoRandom(seed * 31) - 0.5) * (height - 60),
				);
				added.push({
					id: `batch-${seed}-${Date.now()}`,
					centerX: randomX,
					centerY: randomY,
					halfSize: 6 + (seed % 3) * 2,
				});
			}
			return [...prev, ...added];
		});
	});

	const handleResetShapes = useEventCallback(() => {
		setShapes(createInitialShapes());
	});

	const treeRoot = buildQuadtree(worldBounds, shapes, 4, 5);

	return (
		<InteractiveDemo
			title="キャンバスをクリックして図形を増やし、赤い検索枠を動かそう"
			hint="空いている場所をクリックで図形追加 ／ 赤い点 S をドラッグで検索枠を移動"
			width={width}
			height={height}
			onReset={() => {
				handleResetShapes();
				setQueryHalfWidth(65);
				setQueryHalfHeight(50);
			}}
			initialHandles={[
				{ id: "search", x: 55, y: 30, label: "S", color: "#e0457b" },
			]}
			onCanvasClick={handleCanvasClick}
			controls={
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							onClick={handleAddRandomBatch}
							className="inline-flex items-center gap-1 rounded border border-blue-700 bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-700"
						>
							<Plus size={13} />
							ランダムに15個追加
						</button>
						<button
							type="button"
							onClick={handleResetShapes}
							className="inline-flex items-center gap-1 rounded border border-border bg-background px-2.5 py-1 text-foreground hover:bg-muted-hover"
						>
							<Trash2 size={13} />
							最初の24個に戻す
						</button>
					</div>
					<div className="flex flex-wrap items-center gap-4">
						<label className="flex items-center gap-2">
							<span>検索枠の横幅: {queryHalfWidth * 2}</span>
							<input
								type="range"
								min="30"
								max="140"
								step="5"
								value={queryHalfWidth}
								onChange={(event) =>
									setQueryHalfWidth(Number(event.target.value))
								}
							/>
						</label>
						<label className="flex items-center gap-2">
							<span>検索枠の高さ: {queryHalfHeight * 2}</span>
							<input
								type="range"
								min="25"
								max="110"
								step="5"
								value={queryHalfHeight}
								onChange={(event) =>
									setQueryHalfHeight(Number(event.target.value))
								}
							/>
						</label>
					</div>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				const searchCenter = handles.search ?? { x: 55, y: 30 };
				const searchBox: AABB = {
					min: {
						x: searchCenter.x - queryHalfWidth,
						y: searchCenter.y - queryHalfHeight,
					},
					max: {
						x: searchCenter.x + queryHalfWidth,
						y: searchCenter.y + queryHalfHeight,
					},
				};

				const stats = runInstrumentedQuery(treeRoot, searchBox);

				// Draw skipped rooms in subtle gray
				for (const skipped of stats.skippedNodes) {
					drawSolidRect(helpers, skipped.bounds, {
						stroke: "rgb(148 163 184 / 0.25)",
						fill: "rgb(100 116 139 / 0.08)",
						lineWidth: 1,
					});
				}

				// Draw visited rooms in warm amber
				for (const visited of stats.visitedNodes) {
					drawSolidRect(helpers, visited.bounds, {
						stroke: "rgb(244 162 97 / 0.65)",
						fill: "rgb(244 162 97 / 0.07)",
						lineWidth: 1.2,
					});
				}

				// Draw all shapes (green if found, blue otherwise)
				for (const item of shapes) {
					const itemBox = shapeToAABB(item);
					const isFound = stats.foundIds.has(item.id);
					drawSolidRect(helpers, itemBox, {
						stroke: isFound ? "#10b981" : "#3a86ff",
						fill: isFound ? "rgb(16 185 129 / 0.42)" : "rgb(58 134 255 / 0.22)",
						lineWidth: isFound ? 2 : 1.3,
					});
				}

				// Draw the red search box on top
				helpers.drawAABB(searchBox, {
					color: "#e0457b",
					width: 2.2,
					fill: "rgb(224 69 123 / 0.12)",
				});
			}}
			footer={(handles) => {
				const searchCenter = handles.search ?? { x: 55, y: 30 };
				const searchBox: AABB = {
					min: {
						x: searchCenter.x - queryHalfWidth,
						y: searchCenter.y - queryHalfHeight,
					},
					max: {
						x: searchCenter.x + queryHalfWidth,
						y: searchCenter.y + queryHalfHeight,
					},
				};
				const stats = runInstrumentedQuery(treeRoot, searchBox);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-slate-500/30 bg-slate-500/10 p-2">
							<div className="font-semibold text-slate-700 dark:text-slate-300">
								もし全部を1個ずつ調べたら
							</div>
							<div className="font-mono text-sm">
								{shapes.length} 回チェック
							</div>
							<div className="text-[11px] text-muted-foreground">
								図形が増えるほど毎回重くなる
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								四分木で調べた回数（黄色）
							</div>
							<div className="font-mono text-sm">
								{stats.boxChecks} 回チェック（丸ごとスキップ:{" "}
								{stats.skippedNodes.length} 部屋）
							</div>
							<div className="text-[11px] text-muted-foreground">
								重ならない部屋の中身は見なくてOK！
							</div>
						</div>
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								見つかった図形（緑色）
							</div>
							<div className="font-mono text-sm">
								{stats.foundIds.size} 個ヒット
							</div>
							<div className="text-[11px] text-muted-foreground">
								1つの部屋に5個入ると十字に4分割！
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function pseudoRandom(seed: number): number {
	const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
	return raw - Math.floor(raw);
}

function createInitialShapes(): DemoShape[] {
	const list: DemoShape[] = [];
	const clusterCenters: Vec2[] = [
		{ x: -165, y: 80 },
		{ x: -145, y: 65 },
		{ x: 140, y: -75 },
	];
	for (let index = 0; index < 24; index++) {
		if (index < 12) {
			const cluster = clusterCenters[index % clusterCenters.length];
			const offsetX = Math.round((pseudoRandom(index * 19 + 3) - 0.5) * 90);
			const offsetY = Math.round((pseudoRandom(index * 29 + 7) - 0.5) * 70);
			list.push({
				id: `init-${index}`,
				centerX: cluster.x + offsetX,
				centerY: cluster.y + offsetY,
				halfSize: 7,
			});
		} else {
			const randomX = Math.round((pseudoRandom(index * 41 + 11) - 0.5) * 480);
			const randomY = Math.round((pseudoRandom(index * 53 + 13) - 0.5) * 280);
			list.push({
				id: `init-${index}`,
				centerX: randomX,
				centerY: randomY,
				halfSize: 7,
			});
		}
	}
	return list;
}

function shapeToAABB(shape: DemoShape): AABB {
	return {
		min: {
			x: shape.centerX - shape.halfSize,
			y: shape.centerY - shape.halfSize,
		},
		max: {
			x: shape.centerX + shape.halfSize,
			y: shape.centerY + shape.halfSize,
		},
	};
}

function boxesOverlap(boxA: AABB, boxB: AABB): boolean {
	return !(
		boxA.max.x < boxB.min.x ||
		boxA.min.x > boxB.max.x ||
		boxA.max.y < boxB.min.y ||
		boxA.min.y > boxB.max.y
	);
}

function getQuadrantIndex(nodeBounds: AABB, itemBounds: AABB): number {
	const centerX = (nodeBounds.min.x + nodeBounds.max.x) / 2;
	const centerY = (nodeBounds.min.y + nodeBounds.max.y) / 2;

	const inTopHalf = itemBounds.min.y >= centerY;
	const inBottomHalf = itemBounds.max.y <= centerY;
	const inLeftHalf = itemBounds.max.x <= centerX;
	const inRightHalf = itemBounds.min.x >= centerX;

	if (inTopHalf && inLeftHalf) return 0;
	if (inTopHalf && inRightHalf) return 1;
	if (inBottomHalf && inLeftHalf) return 2;
	if (inBottomHalf && inRightHalf) return 3;
	return -1;
}

function splitNode(node: TreeNode): void {
	const { bounds, depth } = node;
	const centerX = (bounds.min.x + bounds.max.x) / 2;
	const centerY = (bounds.min.y + bounds.max.y) / 2;

	node.children = [
		{
			bounds: {
				min: { x: bounds.min.x, y: centerY },
				max: { x: centerX, y: bounds.max.y },
			},
			items: [],
			children: null,
			depth: depth + 1,
		},
		{
			bounds: {
				min: { x: centerX, y: centerY },
				max: { x: bounds.max.x, y: bounds.max.y },
			},
			items: [],
			children: null,
			depth: depth + 1,
		},
		{
			bounds: {
				min: { x: bounds.min.x, y: bounds.min.y },
				max: { x: centerX, y: centerY },
			},
			items: [],
			children: null,
			depth: depth + 1,
		},
		{
			bounds: {
				min: { x: centerX, y: bounds.min.y },
				max: { x: bounds.max.x, y: centerY },
			},
			items: [],
			children: null,
			depth: depth + 1,
		},
	];
}

function insertIntoTree(
	node: TreeNode,
	shape: DemoShape,
	maxItems: number,
	maxDepth: number,
): void {
	const itemBounds = shapeToAABB(shape);
	if (node.children) {
		const quadrant = getQuadrantIndex(node.bounds, itemBounds);
		if (quadrant !== -1) {
			insertIntoTree(node.children[quadrant], shape, maxItems, maxDepth);
			return;
		}
	}

	node.items.push(shape);

	if (node.items.length > maxItems && node.depth < maxDepth && !node.children) {
		splitNode(node);
		const existingItems = node.items;
		node.items = [];
		for (const existing of existingItems) {
			const quadrant = getQuadrantIndex(node.bounds, shapeToAABB(existing));
			if (quadrant !== -1 && node.children) {
				insertIntoTree(node.children[quadrant], existing, maxItems, maxDepth);
			} else {
				node.items.push(existing);
			}
		}
	}
}

function buildQuadtree(
	worldBounds: AABB,
	shapes: DemoShape[],
	maxItems: number,
	maxDepth: number,
): TreeNode {
	const root: TreeNode = {
		bounds: worldBounds,
		items: [],
		children: null,
		depth: 0,
	};
	for (const shape of shapes) {
		insertIntoTree(root, shape, maxItems, maxDepth);
	}
	return root;
}

function runInstrumentedQuery(root: TreeNode, searchBox: AABB): QueryStats {
	const stats: QueryStats = {
		foundIds: new Set(),
		visitedNodes: [],
		skippedNodes: [],
		boxChecks: 0,
	};

	const walk = (node: TreeNode) => {
		stats.boxChecks++;
		if (!boxesOverlap(node.bounds, searchBox)) {
			stats.skippedNodes.push(node);
			return;
		}
		stats.visitedNodes.push(node);
		for (const item of node.items) {
			stats.boxChecks++;
			if (boxesOverlap(shapeToAABB(item), searchBox)) {
				stats.foundIds.add(item.id);
			}
		}
		if (node.children) {
			for (const child of node.children) {
				walk(child);
			}
		}
	};

	walk(root);
	return stats;
}

function drawSolidRect(
	helpers: CanvasHelpers,
	box: AABB,
	style: { stroke: string; fill: string; lineWidth: number },
) {
	const topLeft = helpers.worldToScreen({ x: box.min.x, y: box.max.y });
	const bottomRight = helpers.worldToScreen({ x: box.max.x, y: box.min.y });
	const rectWidth = bottomRight.x - topLeft.x;
	const rectHeight = bottomRight.y - topLeft.y;
	helpers.ctx.save();
	helpers.ctx.fillStyle = style.fill;
	helpers.ctx.fillRect(topLeft.x, topLeft.y, rectWidth, rectHeight);
	helpers.ctx.strokeStyle = style.stroke;
	helpers.ctx.lineWidth = style.lineWidth;
	helpers.ctx.strokeRect(topLeft.x, topLeft.y, rectWidth, rectHeight);
	helpers.ctx.restore();
}

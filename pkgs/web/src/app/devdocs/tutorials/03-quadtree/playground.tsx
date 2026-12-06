"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Box2D = {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
};

type SampleItem = {
	id: number;
	centerX: number;
	centerY: number;
	halfSize: number;
	colorRatio: number;
	bounds: Box2D;
};

type CpuHarnessOutput = {
	items: SampleItem[];
	searchBox: Box2D;
	roomBoxes: Box2D[];
	foundIds: number[];
	expectedIds: number[];
};

// lint-unused-ignore
export default function Playground() {
	const [cameraX, setCameraX] = useState(0);
	const [cameraY, setCameraY] = useState(0);
	const [viewHalfSize, setViewHalfSize] = useState(125);

	const { instanceData, selectedCount } = useMemo(
		() => buildVisibleInstances(ALL_GPU_ITEMS, cameraX, cameraY, viewHalfSize),
		[cameraX, cameraY, viewHalfSize],
	);

	return (
		<DualCodingSection
			bridgeSummary="木の枝をたどって「どの部屋を見るか・飛ばすか」を判断する条件分岐は CPU が大得意です。一方で、CPU の四分木が選び出した何十個・何百個もの図形を画面に一気に描くのは GPU の「インスタンス描画」が大得意です。CPU が選んだ図形データだけを配列（Float32Array）に詰めて渡し、GPU が1回の描画命令でまとめて描く連携を体験しましょう！"
			cpuContent={
				<AlgorithmRunner
					storageKey="03-quadtree-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					editorHeight={520}
					resultLabel="CPU の実行結果（100個の図形から赤い検索枠に入るものだけを探そう）"
					render={(rawResult, helpers) => {
						const data = rawResult as CpuHarnessOutput | null;
						if (!data) return;

						// Draw quadtree room boundaries
						helpers.ctx.save();
						helpers.ctx.strokeStyle = helpers.theme.border;
						helpers.ctx.lineWidth = 1;
						for (const room of data.roomBoxes) {
							const topLeft = helpers.worldToScreen({
								x: room.minX,
								y: room.maxY,
							});
							const bottomRight = helpers.worldToScreen({
								x: room.maxX,
								y: room.minY,
							});
							helpers.ctx.strokeRect(
								topLeft.x,
								topLeft.y,
								bottomRight.x - topLeft.x,
								bottomRight.y - topLeft.y,
							);
						}
						helpers.ctx.restore();

						const foundSet = new Set(data.foundIds);
						for (const item of data.items) {
							const isFound = foundSet.has(item.id);
							const topLeft = helpers.worldToScreen({
								x: item.bounds.minX,
								y: item.bounds.maxY,
							});
							const bottomRight = helpers.worldToScreen({
								x: item.bounds.maxX,
								y: item.bounds.minY,
							});
							helpers.ctx.save();
							helpers.ctx.fillStyle = isFound
								? "rgb(16 185 129 / 0.5)"
								: "rgb(58 134 255 / 0.22)";
							helpers.ctx.strokeStyle = isFound ? "#10b981" : "#3a86ff";
							helpers.ctx.lineWidth = isFound ? 2 : 1;
							helpers.ctx.fillRect(
								topLeft.x,
								topLeft.y,
								bottomRight.x - topLeft.x,
								bottomRight.y - topLeft.y,
							);
							helpers.ctx.strokeRect(
								topLeft.x,
								topLeft.y,
								bottomRight.x - topLeft.x,
								bottomRight.y - topLeft.y,
							);
							helpers.ctx.restore();
						}

						helpers.drawAABB(
							{
								min: { x: data.searchBox.minX, y: data.searchBox.minY },
								max: { x: data.searchBox.maxX, y: data.searchBox.maxY },
							},
							{
								color: "#e0457b",
								width: 2,
								fill: "rgb(224 69 123 / 0.1)",
							},
						);

						const expectedSet = new Set(data.expectedIds);
						const isExactMatch =
							foundSet.size === expectedSet.size &&
							[...expectedSet].every((id) => foundSet.has(id)) &&
							data.roomBoxes.length > 1;

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							isExactMatch
								? `合格！部屋を ${data.roomBoxes.length} 個に分け、${expectedSet.size} 個すべて見つけたよ`
								: `正解は ${expectedSet.size} 個（現在: ${foundSet.size} 個 / 部屋数: ${data.roomBoxes.length}）`,
							{
								anchor: "center",
								color: isExactMatch ? "#10b981" : "#f4a261",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="03-quadtree-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					vertices={UNIT_QUAD_VERTICES}
					vertexFormats={["float32x2"]}
					instances={instanceData}
					instanceFormats={["float32x4"]}
					resultLabel={`CPU の四分木が全 ${ALL_GPU_ITEMS.length} 個から選んだ ${selectedCount} 個だけを、GPU が1回の命令で一斉に描画！`}
					controls={
						<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>検索枠の横位置: {cameraX}</span>
								<input
									type="range"
									min="-140"
									max="140"
									step="10"
									value={cameraX}
									onChange={(event) => setCameraX(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>検索枠の縦位置: {cameraY}</span>
								<input
									type="range"
									min="-90"
									max="90"
									step="10"
									value={cameraY}
									onChange={(event) => setCameraY(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>検索枠の広さ: {viewHalfSize * 2} px</span>
								<input
									type="range"
									min="60"
									max="230"
									step="10"
									value={viewHalfSize}
									onChange={(event) =>
										setViewHalfSize(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

function pseudoRandom(seed: number): number {
	const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
	return raw - Math.floor(raw);
}

function createGpuSampleItems(count: number): SampleItem[] {
	const items: SampleItem[] = [];
	for (let index = 0; index < count; index++) {
		const centerX = Math.round((pseudoRandom(index * 23 + 5) - 0.5) * 440);
		const centerY = Math.round((pseudoRandom(index * 37 + 9) - 0.5) * 300);
		const halfSize = 5 + (index % 4) * 2;
		items.push({
			id: index,
			centerX,
			centerY,
			halfSize,
			colorRatio: index / Math.max(1, count - 1),
			bounds: {
				minX: centerX - halfSize,
				minY: centerY - halfSize,
				maxX: centerX + halfSize,
				maxY: centerY + halfSize,
			},
		});
	}
	return items;
}

function buildVisibleInstances(
	items: SampleItem[],
	searchCenterX: number,
	searchCenterY: number,
	searchHalfSize: number,
): { instanceData: Float32Array; selectedCount: number } {
	const searchBox: Box2D = {
		minX: searchCenterX - searchHalfSize,
		minY: searchCenterY - searchHalfSize,
		maxX: searchCenterX + searchHalfSize,
		maxY: searchCenterY + searchHalfSize,
	};

	const matched = items.filter(
		(item) =>
			!(
				item.bounds.maxX < searchBox.minX ||
				item.bounds.minX > searchBox.maxX ||
				item.bounds.maxY < searchBox.minY ||
				item.bounds.minY > searchBox.maxY
			),
	);

	if (matched.length === 0) {
		return { instanceData: new Float32Array([0, 0, 0, 0]), selectedCount: 0 };
	}

	const floats = new Float32Array(matched.length * 4);
	for (let index = 0; index < matched.length; index++) {
		const item = matched[index];
		const baseOffset = index * 4;
		floats[baseOffset] = item.centerX;
		floats[baseOffset + 1] = item.centerY;
		floats[baseOffset + 2] = item.halfSize;
		floats[baseOffset + 3] = item.colorRatio;
	}
	return { instanceData: floats, selectedCount: matched.length };
}

const ALL_GPU_ITEMS = createGpuSampleItems(120);

// Two triangles forming a unit square from (-1, -1) to (+1, +1)
const UNIT_QUAD_VERTICES = new Float32Array([
	-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1,
]);

const CPU_STARTER = `// ステップ1 (CPU): 四分木の「図形を入れる insert」と「範囲で探す query」を完成させよう

export type BoundingBox = { minX: number; minY: number; maxX: number; maxY: number };
export type Item = { id: number; bounds: BoundingBox };

export type QuadNode = {
	bounds: BoundingBox;
	items: Item[];
	children: QuadNode[] | null;
	depth: number;
};

function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	return !(
		boxA.maxX < boxB.minX ||
		boxA.minX > boxB.maxX ||
		boxA.maxY < boxB.minY ||
		boxA.minY > boxB.maxY
	);
}

// 4つの子部屋（左上0・右上1・左下2・右下3）のどれにすっぽり入るかを返す（またがる場合は -1）
function getQuadrant(roomBounds: BoundingBox, itemBounds: BoundingBox): number {
	const centerX = (roomBounds.minX + roomBounds.maxX) / 2;
	const centerY = (roomBounds.minY + roomBounds.maxY) / 2;
	const inTop = itemBounds.minY >= centerY;
	const inBottom = itemBounds.maxY <= centerY;
	const inLeft = itemBounds.maxX <= centerX;
	const inRight = itemBounds.minX >= centerX;
	if (inTop && inLeft) return 0;
	if (inTop && inRight) return 1;
	if (inBottom && inLeft) return 2;
	if (inBottom && inRight) return 3;
	return -1;
}

// 部屋を十字に切って4つの子部屋を作るヘルパー関数
function createChildRoom(bounds: BoundingBox, depth: number): QuadNode {
	return { bounds, items: [], children: null, depth };
}

function splitRoom(node: QuadNode): QuadNode[] {
	const { minX, minY, maxX, maxY } = node.bounds;
	const centerX = (minX + maxX) / 2;
	const centerY = (minY + maxY) / 2;
	const nextDepth = node.depth + 1;
	return [
		createChildRoom({ minX, minY: centerY, maxX: centerX, maxY }, nextDepth),
		createChildRoom({ minX: centerX, minY: centerY, maxX, maxY }, nextDepth),
		createChildRoom({ minX, minY, maxX: centerX, maxY: centerY }, nextDepth),
		createChildRoom({ minX: centerX, minY, maxX, maxY: centerY }, nextDepth),
	];
}

export function insertItem(node: QuadNode, item: Item): void {
	// すでに4つの子部屋があるとき、どれか1つにすっぽり入るならその子部屋へ入れる
	if (node.children !== null) {
		const quadrant = getQuadrant(node.bounds, item.bounds);
		if (quadrant !== -1) {
			insertItem(node.children[quadrant], item);
			return;
		}
	}

	// TODO 1: この部屋の配列 node.items に item を追加しよう

	// TODO 2: もし node.items.length > 4 かつ node.depth < 5 かつ node.children === null なら、
	// splitRoom(node) で4つに分け、いまの node.items を子部屋に振り分け直そう
}

export function queryRange(
	node: QuadNode,
	searchBox: BoundingBox,
	results: Item[],
): void {
	// TODO 1: そもそもこの部屋の箱 node.bounds と searchBox が重なっていなければ、すぐ return しよう

	// TODO 2: この部屋に残っている node.items の中で、searchBox と重なるものを results.push しよう

	// TODO 3: 子部屋 node.children があれば、4つの子部屋それぞれに queryRange を呼ぼう
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

export type BoundingBox = { minX: number; minY: number; maxX: number; maxY: number };
export type Item = { id: number; bounds: BoundingBox };

export type QuadNode = {
	bounds: BoundingBox;
	items: Item[];
	children: QuadNode[] | null;
	depth: number;
};

function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	return !(
		boxA.maxX < boxB.minX ||
		boxA.minX > boxB.maxX ||
		boxA.maxY < boxB.minY ||
		boxA.minY > boxB.maxY
	);
}

// 4つの子部屋（左上0・右上1・左下2・右下3）のどれにすっぽり入るかを返す（またがる場合は -1）
function getQuadrant(roomBounds: BoundingBox, itemBounds: BoundingBox): number {
	const centerX = (roomBounds.minX + roomBounds.maxX) / 2;
	const centerY = (roomBounds.minY + roomBounds.maxY) / 2;
	const inTop = itemBounds.minY >= centerY;
	const inBottom = itemBounds.maxY <= centerY;
	const inLeft = itemBounds.maxX <= centerX;
	const inRight = itemBounds.minX >= centerX;
	if (inTop && inLeft) return 0;
	if (inTop && inRight) return 1;
	if (inBottom && inLeft) return 2;
	if (inBottom && inRight) return 3;
	return -1;
}

// 部屋を十字に切って4つの子部屋を作るヘルパー関数
function createChildRoom(bounds: BoundingBox, depth: number): QuadNode {
	return { bounds, items: [], children: null, depth };
}

function splitRoom(node: QuadNode): QuadNode[] {
	const { minX, minY, maxX, maxY } = node.bounds;
	const centerX = (minX + maxX) / 2;
	const centerY = (minY + maxY) / 2;
	const nextDepth = node.depth + 1;
	return [
		createChildRoom({ minX, minY: centerY, maxX: centerX, maxY }, nextDepth),
		createChildRoom({ minX: centerX, minY: centerY, maxX, maxY }, nextDepth),
		createChildRoom({ minX, minY, maxX: centerX, maxY: centerY }, nextDepth),
		createChildRoom({ minX: centerX, minY, maxX, maxY: centerY }, nextDepth),
	];
}

export function insertItem(node: QuadNode, item: Item): void {
	// すでに4つの子部屋があるとき、どれか1つにすっぽり入るならその子部屋へ入れる
	if (node.children !== null) {
		const quadrant = getQuadrant(node.bounds, item.bounds);
		if (quadrant !== -1) {
			insertItem(node.children[quadrant], item);
			return;
		}
	}

	// TODO 1: この部屋の配列 node.items に item を追加しよう
	node.items.push(item);

	// TODO 2: もし node.items.length > 4 かつ node.depth < 5 かつ node.children === null なら、
	// splitRoom(node) で4つに分け、いまの node.items を子部屋に振り分け直そう
	if (node.items.length > 4 && node.depth < 5 && node.children === null) {
		node.children = splitRoom(node);
		const oldItems = node.items;
		node.items = [];
		for (const oldItem of oldItems) {
			const quadrant = getQuadrant(node.bounds, oldItem.bounds);
			if (quadrant !== -1) {
				insertItem(node.children[quadrant], oldItem);
			} else {
				node.items.push(oldItem);
			}
		}
	}
}

export function queryRange(
	node: QuadNode,
	searchBox: BoundingBox,
	results: Item[],
): void {
	// TODO 1: そもそもこの部屋の箱 node.bounds と searchBox が重なっていなければ、すぐ return しよう
	if (!boxesOverlap(node.bounds, searchBox)) {
		return;
	}

	// TODO 2: この部屋に残っている node.items の中で、searchBox と重なるものを results.push しよう
	for (const item of node.items) {
		if (boxesOverlap(item.bounds, searchBox)) {
			results.push(item);
		}
	}

	// TODO 3: 子部屋 node.children があれば、4つの子部屋それぞれに queryRange を呼ぼう
	if (node.children !== null) {
		for (const childNode of node.children) {
			queryRange(childNode, searchBox, results);
		}
	}
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof insertItem !== "function" || typeof queryRange !== "function") {
			self.postMessage({ ok: false, error: "insertItem と queryRange の両方を export してね" });
			return;
		}
		function pseudo(seed) {
			const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
			return raw - Math.floor(raw);
		}
		const items = [];
		for (let index = 0; index < 100; index++) {
			const centerX = Math.round((pseudo(index * 19 + 3) - 0.5) * 440);
			const centerY = Math.round((pseudo(index * 31 + 7) - 0.5) * 300);
			const halfSize = 6;
			items.push({
				id: index,
				centerX,
				centerY,
				halfSize,
				colorRatio: index / 99,
				bounds: {
					minX: centerX - halfSize,
					minY: centerY - halfSize,
					maxX: centerX + halfSize,
					maxY: centerY + halfSize,
				},
			});
		}

		const root = {
			bounds: { minX: -242, minY: -172, maxX: 242, maxY: 172 },
			items: [],
			children: null,
			depth: 0,
		};
		for (const item of items) {
			insertItem(root, item);
		}

		const roomBoxes = [];
		function collectRooms(node) {
			if (!node) return;
			roomBoxes.push(node.bounds);
			if (Array.isArray(node.children)) {
				for (const childNode of node.children) {
					collectRooms(childNode);
				}
			}
		}
		collectRooms(root);

		const searchBox = { minX: -75, minY: -55, maxX: 95, maxY: 85 };
		const found = [];
		queryRange(root, searchBox, found);

		const expectedIds = items
			.filter(
				(item) =>
					!(
						item.bounds.maxX < searchBox.minX ||
						item.bounds.minX > searchBox.maxX ||
						item.bounds.maxY < searchBox.minY ||
						item.bounds.minY > searchBox.maxY
					),
			)
			.map((item) => item.id);

		self.postMessage({
			ok: true,
			result: {
				items,
				searchBox,
				roomBoxes,
				foundIds: found.map((item) => item.id),
				expectedIds,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU インスタンス描画): CPU の四分木が選んだ図形だけを、1回の命令で一斉に描こう！
// cornerOffset : 1つの正方形の角 (-1.0 〜 +1.0)
// instanceData : 図形1個ごとのデータ (x: centerX, y: centerY, z: halfSize, w: colorRatio)

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec4f,
};

@vertex
fn vs(
	@location(0) cornerOffset: vec2f,
	@location(1) instanceData: vec4f,
) -> VsOut {
	let shapeCenter = instanceData.xy;
	let halfSize = instanceData.z;
	let colorRatio = instanceData.w;
	let halfCanvas = uniforms.resolution * 0.5;

	// TODO 1: 角の位置 cornerOffset に halfSize をかけて広げ、shapeCenter を足して worldPos を作ろう
	let worldPos = vec2f(0.0, 0.0);

	// TODO 2: worldPos を画面の半分 halfCanvas で割って、GPUの目盛り ndcPos (-1.0〜+1.0) に直そう
	let ndcPos = vec2f(0.0, 0.0);

	// TODO 3: mix(青色, 緑色, colorRatio) で図形ごとの色 rgbColor を作ろう
	let blueColor = vec3f(0.23, 0.53, 1.0);
	let greenColor = vec3f(0.06, 0.73, 0.51);
	let rgbColor = vec3f(0.0, 0.0, 0.0);

	var output: VsOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
	output.color = vec4f(rgbColor, 0.9);
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	return input.color;
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU インスタンス描画): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec4f,
};

@vertex
fn vs(
	@location(0) cornerOffset: vec2f,
	@location(1) instanceData: vec4f,
) -> VsOut {
	let shapeCenter = instanceData.xy;
	let halfSize = instanceData.z;
	let colorRatio = instanceData.w;
	let halfCanvas = uniforms.resolution * 0.5;

	// TODO 1: 角の位置 cornerOffset に halfSize をかけて広げ、shapeCenter を足して worldPos を作ろう
	let worldPos = shapeCenter + cornerOffset * halfSize;

	// TODO 2: worldPos を画面の半分 halfCanvas で割って、GPUの目盛り ndcPos (-1.0〜+1.0) に直そう
	let ndcPos = worldPos / halfCanvas;

	// TODO 3: mix(青色, 緑色, colorRatio) で図形ごとの色 rgbColor を作ろう
	let blueColor = vec3f(0.23, 0.53, 1.0);
	let greenColor = vec3f(0.06, 0.73, 0.51);
	let rgbColor = mix(blueColor, greenColor, colorRatio);

	var output: VsOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, 0.0, 1.0);
	output.color = vec4f(rgbColor, 0.9);
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	return input.color;
}
`;

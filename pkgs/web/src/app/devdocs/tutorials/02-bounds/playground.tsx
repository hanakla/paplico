"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Point2D = {
	x: number;
	y: number;
};

type BoxResult = {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
};

type CpuTestScene = {
	name: string;
	pointsA: Point2D[];
	pointsB: Point2D[];
	boxA: BoxResult;
	boxB: BoxResult;
	overlaps: boolean;
	expectedOverlap: boolean;
};

type CpuHarnessOutput = {
	scenes: CpuTestScene[];
};

// lint-unused-ignore
export default function Playground() {
	const [boxWidth, setBoxWidth] = useState(190);
	const [boxHeight, setBoxHeight] = useState(140);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では図形の頂点から箱の範囲（boxMin 〜 boxMax）を求めました。GPU（ステップ2）では、CPU が計算したその箱の範囲を受け取り、画面の何十万個ものピクセルがいっせいに「いま塗っている場所 input.world は箱の左から何割・下から何割の位置か（0.0 〜 1.0）」を計算して切り抜きマスクを描きます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="02-bounds-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="CPU の実行結果（2つのテストケースで箱と重なり判定を確かめるよ）"
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuHarnessOutput | null;
						if (!data?.scenes) return;

						for (const scene of data.scenes) {
							const boxAColor = scene.overlaps ? "#e0457b" : "#3a86ff";
							const boxBColor = scene.overlaps ? "#e0457b" : "#2a9d8f";

							helpers.drawPath(scene.pointsA, {
								closed: true,
								color: boxAColor,
								fill: `${boxAColor}22`,
								width: 2,
							});
							helpers.drawPath(scene.pointsB, {
								closed: true,
								color: boxBColor,
								fill: `${boxBColor}22`,
								width: 2,
							});

							if (isValidBox(scene.boxA)) {
								helpers.drawAABB(
									{
										min: { x: scene.boxA.minX, y: scene.boxA.minY },
										max: { x: scene.boxA.maxX, y: scene.boxA.maxY },
									},
									{ color: boxAColor, width: 1.5 },
								);
							}
							if (isValidBox(scene.boxB)) {
								helpers.drawAABB(
									{
										min: { x: scene.boxB.minX, y: scene.boxB.minY },
										max: { x: scene.boxB.maxX, y: scene.boxB.maxY },
									},
									{ color: boxBColor, width: 1.5 },
								);
							}
						}

						const allMatched = data.scenes.every(
							(scene) =>
								hasValidSize(scene.boxA) &&
								hasValidSize(scene.boxB) &&
								scene.overlaps === scene.expectedOverlap,
						);
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							allMatched
								? "合格！左のペアが重なり（ピンク）、右のペアが離れて（青・緑）判定できたよ"
								: "箱の min/max と重なり判定を書いて、左右のペアを正しく見分けよう",
							{
								anchor: "center",
								color: allMatched ? "#2a9d8f" : "#f4a261",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="02-bounds-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					initialPointer={{ x: 0, y: 0 }}
					uniformParams={[boxWidth, boxHeight, 0, 0]}
					resultLabel="GPU の実行結果（キャンバス上でマウスを動かすとマスクの箱がついてくるよ！）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>箱の横幅 (params.x): {boxWidth} px</span>
								<input
									type="range"
									min="80"
									max="320"
									step="10"
									value={boxWidth}
									onChange={(event) => setBoxWidth(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>箱の高さ (params.y): {boxHeight} px</span>
								<input
									type="range"
									min="80"
									max="240"
									step="10"
									value={boxHeight}
									onChange={(event) => setBoxHeight(Number(event.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

function isValidBox(box: BoxResult | undefined): box is BoxResult {
	if (!box) return false;
	return (
		Number.isFinite(box.minX) &&
		Number.isFinite(box.minY) &&
		Number.isFinite(box.maxX) &&
		Number.isFinite(box.maxY)
	);
}

function hasValidSize(box: BoxResult | undefined): boolean {
	if (!isValidBox(box)) return false;
	return box.maxX > box.minX && box.maxY > box.minY;
}

const CPU_STARTER = `// ステップ1 (CPU): 頂点の集まりから箱 (AABB) を作り、2つの箱が重なるか調べよう

type Point = { x: number; y: number };
type BoundingBox = { minX: number; minY: number; maxX: number; maxY: number };

export function computeAABB(points: Point[]): BoundingBox {
	// TODO 1: 最初の点 points[0] の座標で minX, minY, maxX, maxY の初期値を作ろう
	let minX = 0;
	let minY = 0;
	let maxX = 0;
	let maxY = 0;

	// TODO 2: for (const point of points) で全部の点を調べ、
	// Math.min と Math.max で minX, minY, maxX, maxY を更新しよう

	// TODO 3: 完成した箱 { minX, minY, maxX, maxY } を返そう
	return { minX, minY, maxX, maxY };
}

export function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	// TODO 1: 2つの箱が「完全に離れている4つの場合」をそれぞれ書いてみよう
	//   ・separatedLeft:  boxA の右端 (maxX) が boxB の左端 (minX) より左にある
	//   ・separatedRight: boxA の左端 (minX) が boxB の右端 (maxX) より右にある
	//   ・separatedBelow: boxA の上端 (maxY) が boxB の下端 (minY) より下にある
	//   ・separatedAbove: boxA の下端 (minY) が boxB の上端 (maxY) より上にある
	const separatedLeft = false;
	const separatedRight = false;
	const separatedBelow = false;
	const separatedAbove = false;

	// TODO 2: 4つのどれにも当てはまらなければ「重なっている」ので !(...) で返そう
	return false;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };
type BoundingBox = { minX: number; minY: number; maxX: number; maxY: number };

export function computeAABB(points: Point[]): BoundingBox {
	// TODO 1: 最初の点 points[0] の座標で minX, minY, maxX, maxY の初期値を作ろう
	let minX = points[0].x;
	let minY = points[0].y;
	let maxX = points[0].x;
	let maxY = points[0].y;

	// TODO 2: for (const point of points) で全部の点を調べ、
	// Math.min と Math.max で minX, minY, maxX, maxY を更新しよう
	for (const point of points) {
		minX = Math.min(minX, point.x);
		minY = Math.min(minY, point.y);
		maxX = Math.max(maxX, point.x);
		maxY = Math.max(maxY, point.y);
	}

	// TODO 3: 完成した箱 { minX, minY, maxX, maxY } を返そう
	return { minX, minY, maxX, maxY };
}

export function boxesOverlap(boxA: BoundingBox, boxB: BoundingBox): boolean {
	// TODO 1: 2つの箱が「完全に離れている4つの場合」をそれぞれ書いてみよう
	const separatedLeft = boxA.maxX < boxB.minX;
	const separatedRight = boxA.minX > boxB.maxX;
	const separatedBelow = boxA.maxY < boxB.minY;
	const separatedAbove = boxA.minY > boxB.maxY;

	// TODO 2: 4つのどれにも当てはまらなければ「重なっている」ので !(...) で返そう
	return !(separatedLeft || separatedRight || separatedBelow || separatedAbove);
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof computeAABB !== "function" || typeof boxesOverlap !== "function") {
			self.postMessage({ ok: false, error: "computeAABB と boxesOverlap の両方を export してね" });
			return;
		}
		const rawScenes = [
			{
				name: "重なるペア",
				pointsA: [{ x: -195, y: -30 }, { x: -95, y: -55 }, { x: -120, y: 65 }],
				pointsB: [{ x: -140, y: -10 }, { x: -45, y: 20 }, { x: -90, y: 95 }],
				expectedOverlap: true,
			},
			{
				name: "離れているペア",
				pointsA: [{ x: 35, y: 25 }, { x: 115, y: 40 }, { x: 75, y: 110 }],
				pointsB: [{ x: 95, y: -110 }, { x: 195, y: -90 }, { x: 145, y: -15 }],
				expectedOverlap: false,
			},
		];
		const scenes = rawScenes.map((scene) => {
			const boxA = computeAABB(scene.pointsA);
			const boxB = computeAABB(scene.pointsB);
			const overlaps = Boolean(boxesOverlap(boxA, boxB));
			return { ...scene, boxA, boxB, overlaps };
		});
		self.postMessage({ ok: true, result: { scenes } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 箱の範囲から 0.0〜1.0 の割合（UV座標）を計算してグラデーションマスクを描こう！
// uniforms.pointer  : マウスがある絵の世界の座標 (箱の中心)
// uniforms.params.xy: 箱の (横幅, 高さ)

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let boxSize = uniforms.params.xy;
	let halfSize = boxSize * 0.5;

	// TODO 1: 箱の中心 uniforms.pointer から halfSize を引いた左下 boxMin と、
	// 足した右上 boxMax を作ろう
	let boxMin = vec2f(0.0, 0.0);
	let boxMax = vec2f(1.0, 1.0);

	// TODO 2: いま塗っている場所 input.world が、箱の中で左から何割・下から何割にあるか
	// (input.world - boxMin) / (boxMax - boxMin) で割合 boxRatio を計算しよう
	let boxRatio = vec2f(0.0, 0.0);

	// 画像シートは「左上が (0, 0)、右下が (1, 1)」なので縦だけ 1.0 - y でひっくり返す
	let maskUv = vec2f(boxRatio.x, 1.0 - boxRatio.y);

	// TODO 3: maskUv.x と maskUv.y がそれぞれ 0.0 以上 1.0 以下かどうか（箱の中か）を調べよう
	let isInsideX = false;
	let isInsideY = false;
	let isInsideBox = isInsideX && isInsideY;

	// TODO 4: 箱の中の色 insideColor を vec4f(maskUv.x, maskUv.y, 0.85, 1.0) で作ろう
	let insideColor = vec4f(0.0, 0.0, 0.0, 1.0);

	if (isInsideBox) {
		return insideColor;
	}
	return vec4f(0.10, 0.12, 0.17, 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let boxSize = uniforms.params.xy;
	let halfSize = boxSize * 0.5;

	// TODO 1: 箱の中心 uniforms.pointer から halfSize を引いた左下 boxMin と、
	// 足した右上 boxMax を作ろう
	let boxMin = uniforms.pointer - halfSize;
	let boxMax = uniforms.pointer + halfSize;

	// TODO 2: いま塗っている場所 input.world が、箱の中で左から何割・下から何割にあるか
	// (input.world - boxMin) / (boxMax - boxMin) で割合 boxRatio を計算しよう
	let boxRatio = (input.world - boxMin) / (boxMax - boxMin);

	// 画像シートは「左上が (0, 0)、右下が (1, 1)」なので縦だけ 1.0 - y でひっくり返す
	let maskUv = vec2f(boxRatio.x, 1.0 - boxRatio.y);

	// TODO 3: maskUv.x と maskUv.y がそれぞれ 0.0 以上 1.0 以下かどうか（箱の中か）を調べよう
	let isInsideX = maskUv.x >= 0.0 && maskUv.x <= 1.0;
	let isInsideY = maskUv.y >= 0.0 && maskUv.y <= 1.0;
	let isInsideBox = isInsideX && isInsideY;

	// TODO 4: 箱の中の色 insideColor を vec4f(maskUv.x, maskUv.y, 0.85, 1.0) で作ろう
	let insideColor = vec4f(maskUv.x, maskUv.y, 0.85, 1.0);

	if (isInsideBox) {
		return insideColor;
	}
	return vec4f(0.10, 0.12, 0.17, 1.0);
}
`;

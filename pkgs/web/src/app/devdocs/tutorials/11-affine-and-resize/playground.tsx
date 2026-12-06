"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Vec2 = { x: number; y: number };

type CpuResult = {
	originalShape: Vec2[];
	transformedShape: Vec2[];
	restoredShape: Vec2[];
	expectedTransformed: Vec2[];
};

// lint-unused-ignore
export default function Playground() {
	const [spinDeg, setSpinDeg] = useState(25);
	const [globalScale, setGlobalScale] = useState(1.0);

	const storageFloats = useMemo(
		() => buildShapeTransformBuffer(spinDeg, globalScale),
		[spinDeg, globalScale],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では図形の頂点を1つずつ変換しましたが、GPU（ステップ2）では元の星形の頂点データは一切書き換えません。図形ごとに『移動量2個＋回転・拡大の4個＝計6個の数字』だけを Storage 配列に並べておき、@vertex シェーダーが自分の図形番号（shapeIndex）を見て6個の数字を取り出し、6つの星形をいっせいに別々の角度・大きさで描きます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="11-affine-and-resize-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={340}
					worldUnit={1}
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data) return;

						// Original shape (dashed gray)
						helpers.drawPath(data.originalShape, {
							closed: true,
							color: "rgb(148 163 184 / 0.6)",
							fill: "rgb(148 163 184 / 0.1)",
							width: 1.5,
						});

						// Expected target outline (faint blue)
						helpers.drawPath(data.expectedTransformed, {
							closed: true,
							color: "rgb(58 134 255 / 0.35)",
							width: 1.5,
						});

						// Student's composed transform shape
						const composeOk = isSamePolygon(
							data.transformedShape,
							data.expectedTransformed,
						);
						helpers.drawPath(data.transformedShape, {
							closed: true,
							color: composeOk ? "#3a86ff" : "#e0457b",
							fill: composeOk
								? "rgb(58 134 255 / 0.22)"
								: "rgb(224 69 123 / 0.18)",
							width: 2.5,
						});

						// Student's inverted round-trip shape
						const invertOk =
							composeOk &&
							isSamePolygon(data.restoredShape, data.originalShape);
						helpers.drawPath(data.restoredShape, {
							closed: true,
							color: invertOk ? "#2a9d8f" : "#f4a261",
							width: 2.5,
						});

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							invertOk
								? "合格！2段階の合成（青）も、連立方程式での逆変換（緑）もピッタリ一致したよ！"
								: composeOk
									? "composeAffine はバッチリ！次は invertAffine で元の位置（緑）に戻そう"
									: "まずは composeAffine を書いて、青い見本枠に重ねよう",
							{
								anchor: "center",
								color: invertOk ? "#2a9d8f" : "rgb(180 180 190)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="11-affine-and-resize-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={STAR_VERTICES}
					vertexFormats={["float32x2"]}
					instances={SHAPE_COLORS}
					instanceFormats={["float32x4"]}
					storageFloats={storageFloats}
					resultLabel="GPU が1つの星形データから一斉描画した6個の星（スライダーで全員の変換データを更新！）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>全員の追加回転: {spinDeg}°</span>
								<input
									type="range"
									min="-180"
									max="180"
									step="5"
									value={spinDeg}
									onChange={(e) => setSpinDeg(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>全員のサイズ倍率: {globalScale.toFixed(1)} 倍</span>
								<input
									type="range"
									min="0.4"
									max="1.6"
									step="0.1"
									value={globalScale}
									onChange={(e) => setGlobalScale(Number(e.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 2つの変換をつなげる composeAffine と、逆算する invertAffine を作ろう！
// 点 (x, y) を移す式:
//   afterX = a * x + c * y + e
//   afterY = b * x + d * y + f

export type Affine2D = {
	a: number;
	b: number;
	c: number;
	d: number;
	e: number;
	f: number;
};

// firstTransform をかけたあと、続けて secondTransform をかける変換を1つにまとめよう
export function composeAffine(
	secondTransform: Affine2D,
	firstTransform: Affine2D,
): Affine2D {
	// TODO 1: 横の1目盛り (firstTransform.a, firstTransform.b) を secondTransform の回転・拡大に通そう
	const composedA = 1;
	const composedB = 0;

	// TODO 2: 縦の1目盛り (firstTransform.c, firstTransform.d) を secondTransform の回転・拡大に通そう
	const composedC = 0;
	const composedD = 1;

	// TODO 3: 原点の移動先 (firstTransform.e, firstTransform.f) を secondTransform に通して secondTransform.e, f も足そう
	const composedE = 0;
	const composedF = 0;

	return {
		a: composedA,
		b: composedB,
		c: composedC,
		d: composedD,
		e: composedE,
		f: composedF,
	};
}

// 連立方程式を加減法で解いて、変形後の点から変形前の点へ戻す「逆変換」を作ろう
export function invertAffine(transform: Affine2D): Affine2D {
	// TODO 1: 面積の倍率 areaScale = a * d - b * c を求め、絶対値が 1e-9 未満ならそのまま返そう
	const areaScale = 1;
	if (Math.abs(areaScale) < 1e-9) {
		return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
	}

	// TODO 2: 加減法で求めた x, y の係数 (invA, invB, invC, invD) を areaScale で割って計算しよう
	//   ヒント: invA は d / areaScale、invB は -b / areaScale、invC は -c / areaScale、invD は a / areaScale
	const invA = 1;
	const invB = 0;
	const invC = 0;
	const invD = 1;

	// TODO 3: 原点のずれを打ち消す平行移動 (invE, invF) を計算しよう
	//   ヒント: invE = (c * f - d * e) / areaScale、invF = (b * e - a * f) / areaScale
	const invE = 0;
	const invF = 0;

	return {
		a: invA,
		b: invB,
		c: invC,
		d: invD,
		e: invE,
		f: invF,
	};
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例
// 点 (x, y) を移す式:
//   afterX = a * x + c * y + e
//   afterY = b * x + d * y + f

export type Affine2D = {
	a: number;
	b: number;
	c: number;
	d: number;
	e: number;
	f: number;
};

// firstTransform をかけたあと、続けて secondTransform をかける変換を1つにまとめよう
export function composeAffine(
	secondTransform: Affine2D,
	firstTransform: Affine2D,
): Affine2D {
	// TODO 1: 横の1目盛り (firstTransform.a, firstTransform.b) を secondTransform の回転・拡大に通そう
	const composedA =
		secondTransform.a * firstTransform.a +
		secondTransform.c * firstTransform.b;
	const composedB =
		secondTransform.b * firstTransform.a +
		secondTransform.d * firstTransform.b;

	// TODO 2: 縦の1目盛り (firstTransform.c, firstTransform.d) を secondTransform の回転・拡大に通そう
	const composedC =
		secondTransform.a * firstTransform.c +
		secondTransform.c * firstTransform.d;
	const composedD =
		secondTransform.b * firstTransform.c +
		secondTransform.d * firstTransform.d;

	// TODO 3: 原点の移動先 (firstTransform.e, firstTransform.f) を secondTransform に通して secondTransform.e, f も足そう
	const composedE =
		secondTransform.a * firstTransform.e +
		secondTransform.c * firstTransform.f +
		secondTransform.e;
	const composedF =
		secondTransform.b * firstTransform.e +
		secondTransform.d * firstTransform.f +
		secondTransform.f;

	return {
		a: composedA,
		b: composedB,
		c: composedC,
		d: composedD,
		e: composedE,
		f: composedF,
	};
}

// 連立方程式を加減法で解いて、変形後の点から変形前の点へ戻す「逆変換」を作ろう
export function invertAffine(transform: Affine2D): Affine2D {
	// TODO 1: 面積の倍率 areaScale = a * d - b * c を求め、絶対値が 1e-9 未満ならそのまま返そう
	const areaScale = transform.a * transform.d - transform.b * transform.c;
	if (Math.abs(areaScale) < 1e-9) {
		return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
	}

	// TODO 2: 加減法で求めた x, y の係数 (invA, invB, invC, invD) を areaScale で割って計算しよう
	const invA = transform.d / areaScale;
	const invB = -transform.b / areaScale;
	const invC = -transform.c / areaScale;
	const invD = transform.a / areaScale;

	// TODO 3: 原点のずれを打ち消す平行移動 (invE, invF) を計算しよう
	const invE =
		(transform.c * transform.f - transform.d * transform.e) / areaScale;
	const invF =
		(transform.b * transform.e - transform.a * transform.f) / areaScale;

	return {
		a: invA,
		b: invB,
		c: invC,
		d: invD,
		e: invE,
		f: invF,
	};
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof composeAffine !== "function" || typeof invertAffine !== "function") {
			self.postMessage({ ok: false, error: "composeAffine と invertAffine の両方を export してね" });
			return;
		}
		const originalShape = [
			{ x: -115, y: -45 },
			{ x: -45, y: -45 },
			{ x: -45, y: 0 },
			{ x: -60, y: 12 },
			{ x: -60, y: 30 },
			{ x: -74, y: 30 },
			{ x: -74, y: 22 },
			{ x: -80, y: 28 },
			{ x: -115, y: 0 },
		];
		const angle = 0.52;
		const firstTransform = { a: 1.35, b: 0, c: 0, d: 0.85, e: 95, f: 10 };
		const secondTransform = {
			a: Math.cos(angle),
			b: Math.sin(angle),
			c: -Math.sin(angle),
			d: Math.cos(angle),
			e: 65,
			f: 18,
		};
		const apply = (m, point) => ({
			x: m.a * point.x + m.c * point.y + m.e,
			y: m.b * point.x + m.d * point.y + m.f,
		});
		const combined = composeAffine(secondTransform, firstTransform);
		const inverse = invertAffine(combined);
		const expectedTransformed = originalShape.map((point) =>
			apply(secondTransform, apply(firstTransform, point)),
		);
		const transformedShape = originalShape.map((point) => apply(combined, point));
		const restoredShape = transformedShape.map((point) => apply(inverse, point));
		self.postMessage({
			ok: true,
			result: {
				originalShape,
				transformedShape,
				restoredShape,
				expectedTransformed,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): Storage 配列に入った6個ずつの変換データを使って、6つの星形を一気に描こう！
// transformData には、図形1つにつき6個の数字が次の順番で並んでいます（Paplico 本体の ElementTransform と同じ順番！）:
//   [baseOffset + 0]: moveX（横の平行移動）
//   [baseOffset + 1]: moveY（縦の平行移動）
//   [baseOffset + 2]: m00（横1目盛りの x 成分）
//   [baseOffset + 3]: m01（縦1目盛りの x 成分）
//   [baseOffset + 4]: m10（横1目盛りの y 成分）
//   [baseOffset + 5]: m11（縦1目盛りの y 成分）

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> transformData: array<f32>;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec4f,
};

@vertex
fn vs(
	@location(0) rawLocalPos: vec2f,
	@location(1) shapeColor: vec4f,
	@builtin(instance_index) shapeIndex: u32,
) -> VsOut {
	let localPos = rawLocalPos;
	let baseOffset = shapeIndex * 6u;

	// TODO 1: transformData 配列から moveX, moveY, m00, m01, m10, m11 の6個を取り出そう
	let moveX = 0.0;
	let moveY = 0.0;
	let m00 = 1.0;
	let m01 = 0.0;
	let m10 = 0.0;
	let m11 = 1.0;

	// TODO 2: アフィン変換の式で localPos を絵の世界の座標 (worldX, worldY) に変換しよう
	let worldX = localPos.x;
	let worldY = localPos.y;
	let worldPos = vec2f(worldX, worldY);

	// TODO 3: 画面サイズの半分 (uniforms.resolution * 0.5) で割って NDC (-1〜+1) に直そう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.color = shapeColor;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	return in.color;
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> transformData: array<f32>;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec4f,
};

@vertex
fn vs(
	@location(0) rawLocalPos: vec2f,
	@location(1) shapeColor: vec4f,
	@builtin(instance_index) shapeIndex: u32,
) -> VsOut {
	let localPos = rawLocalPos;
	let baseOffset = shapeIndex * 6u;

	// TODO 1: transformData 配列から moveX, moveY, m00, m01, m10, m11 の6個を取り出そう
	let moveX = transformData[baseOffset + 0u];
	let moveY = transformData[baseOffset + 1u];
	let m00 = transformData[baseOffset + 2u];
	let m01 = transformData[baseOffset + 3u];
	let m10 = transformData[baseOffset + 4u];
	let m11 = transformData[baseOffset + 5u];

	// TODO 2: アフィン変換の式で localPos を絵の世界の座標 (worldX, worldY) に変換しよう
	let worldX = m00 * localPos.x + m01 * localPos.y + moveX;
	let worldY = m10 * localPos.x + m11 * localPos.y + moveY;
	let worldPos = vec2f(worldX, worldY);

	// TODO 3: 画面サイズの半分 (uniforms.resolution * 0.5) で割って NDC (-1〜+1) に直そう
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = worldPos / halfCanvas;

	var out: VsOut;
	out.position = vec4f(ndcPos, 0.0, 1.0);
	out.color = shapeColor;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	return in.color;
}
`;

const STAR_VERTICES = createStarTriangles(38, 17);

const SHAPE_COLORS = new Float32Array([
	0.23, 0.53, 1.0, 0.92, 0.16, 0.62, 0.56, 0.92, 0.96, 0.64, 0.38, 0.92, 0.88,
	0.27, 0.48, 0.92, 0.62, 0.45, 0.98, 0.92, 0.25, 0.78, 0.88, 0.92,
]);

function createStarTriangles(
	outerRadius: number,
	innerRadius: number,
): Float32Array {
	const vertices: number[] = [];
	const pointCount = 5;
	const ring: [number, number][] = [];
	for (let i = 0; i < pointCount * 2; i++) {
		const radius = i % 2 === 0 ? outerRadius : innerRadius;
		const angle = (Math.PI * i) / pointCount + Math.PI / 2;
		ring.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
	}
	for (let i = 0; i < ring.length; i++) {
		const [firstX, firstY] = ring[i];
		const [nextX, nextY] = ring[(i + 1) % ring.length];
		vertices.push(0, 0, firstX, firstY, nextX, nextY);
	}
	return new Float32Array(vertices);
}

function buildShapeTransformBuffer(
	spinDeg: number,
	globalScale: number,
): Float32Array {
	const presets = [
		{ x: -155, y: 72, scaleX: 1.05, scaleY: 1.05, baseDeg: 0 },
		{ x: 0, y: 80, scaleX: 1.35, scaleY: 0.75, baseDeg: 25 },
		{ x: 155, y: 72, scaleX: 0.85, scaleY: 1.3, baseDeg: -30 },
		{ x: -155, y: -72, scaleX: -1.1, scaleY: 0.9, baseDeg: 15 },
		{ x: 0, y: -78, scaleX: 1.2, scaleY: 1.2, baseDeg: 45 },
		{ x: 155, y: -72, scaleX: 1.4, scaleY: 0.65, baseDeg: -50 },
	];
	const buffer = new Float32Array(presets.length * 6);
	for (let i = 0; i < presets.length; i++) {
		const item = presets[i];
		const radians = ((item.baseDeg + spinDeg) * Math.PI) / 180;
		const cosAngle = Math.cos(radians);
		const sinAngle = Math.sin(radians);
		const scaledX = item.scaleX * globalScale;
		const scaledY = item.scaleY * globalScale;

		const offset = i * 6;
		buffer[offset + 0] = item.x;
		buffer[offset + 1] = item.y;
		buffer[offset + 2] = cosAngle * scaledX;
		buffer[offset + 3] = -sinAngle * scaledY;
		buffer[offset + 4] = sinAngle * scaledX;
		buffer[offset + 5] = cosAngle * scaledY;
	}
	return buffer;
}

function isSamePolygon(actual: Vec2[], expected: Vec2[]): boolean {
	if (!Array.isArray(actual) || actual.length !== expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		const point = actual[i];
		if (!point || typeof point.x !== "number" || typeof point.y !== "number") {
			return false;
		}
		if (Math.hypot(point.x - expected[i].x, point.y - expected[i].y) > 0.6) {
			return false;
		}
	}
	return true;
}

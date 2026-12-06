"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { AABB, CubicBezier } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuTightBoundsResult = {
	curve: CubicBezier;
	looseBox: AABB;
	userBox: AABB;
	expectedBox: AABB;
	isExact: boolean;
};

// lint-unused-ignore
export default function Playground() {
	const [strokeThickness, setStrokeThickness] = useState(14);

	const ribbonVertices = useMemo(() => buildRibbonUnitVertices(44), []);
	const ribbonInstances = useMemo(
		() => buildRibbonStrokeInstances(strokeThickness),
		[strokeThickness],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では導関数（進む向き）が 0 になる場所を二次方程式の解の公式で解いて、曲線の正確な外枠を求めました。GPU（ステップ2）では、同じ導関数の式を @vertex シェーダーの中で使い、曲線上の各点から『進む向きを 90° 回転させた法線方向』へ左右に太さぶん押し広げることで、なめらかな太いペン線（リボンストローク）を一気に描き出します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="08-bezier-tight-bounds-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={340}
					resultLabel="灰色の点線＝制御点の箱 / 緑の実線＝あなたが計算したぴったりの箱"
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuTightBoundsResult | null;
						if (!data) return;

						helpers.drawAABB(data.looseBox, {
							color: "rgb(148 163 184 / 0.65)",
							width: 1.5,
						});
						helpers.drawBezier(data.curve, {
							color: "#3a86ff",
							width: 3,
							showHandles: true,
						});

						if (data.userBox?.min && data.userBox?.max) {
							const topLeft = helpers.worldToScreen({
								x: data.userBox.min.x,
								y: data.userBox.max.y,
							});
							const bottomRight = helpers.worldToScreen({
								x: data.userBox.max.x,
								y: data.userBox.min.y,
							});
							helpers.ctx.save();
							helpers.ctx.fillStyle = data.isExact
								? "rgb(16 185 129 / 0.12)"
								: "rgb(245 158 11 / 0.10)";
							helpers.ctx.strokeStyle = data.isExact ? "#10b981" : "#f59e0b";
							helpers.ctx.lineWidth = 2.2;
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

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.isExact
								? "合格！二次方程式の解の公式で、曲線に1ミリも隙間のない箱ができたよ"
								: "まだ箱が曲線にフィットしていません — 二次方程式の解の公式を完成させよう",
							{
								anchor: "center",
								color: data.isExact ? "#10b981" : "#f59e0b",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="08-bezier-tight-bounds-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					vertices={ribbonVertices}
					vertexFormats={["float32x2"]}
					instances={ribbonInstances}
					instanceFormats={[
						"float32x2",
						"float32x2",
						"float32x2",
						"float32x2",
						"float32x2",
						"float32x3",
					]}
					resultLabel="GPU が接線と法線を計算して描いた 3 本の入り抜きつきリボンストローク"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									ペン先の最大の太さ（半径）:{" "}
									<strong>{strokeThickness} px</strong>
								</span>
								<input
									type="range"
									min="4"
									max="26"
									step="1"
									value={strokeThickness}
									onChange={(event) =>
										setStrokeThickness(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): 二次方程式の解の公式で、ベジェ曲線の「ぴったりの箱」を求めよう！

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };
type AABB = { min: Vec2; max: Vec2 };

function evaluatePoint(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const oneMinusT3 = oneMinusT2 * oneMinusT;
	const t2 = t * t;
	const t3 = t2 * t;
	return {
		x:
			oneMinusT3 * curve.p0.x +
			3 * oneMinusT2 * t * curve.p1.x +
			3 * oneMinusT * t2 * curve.p2.x +
			t3 * curve.p3.x,
		y:
			oneMinusT3 * curve.p0.y +
			3 * oneMinusT2 * t * curve.p1.y +
			3 * oneMinusT * t2 * curve.p2.y +
			t3 * curve.p3.y,
	};
}

export function solveAxisExtrema(
	val0: number,
	val1: number,
	val2: number,
	val3: number,
): number[] {
	// TODO 1: 導関数を 3 で割った二次方程式 coeffA * t² + coeffB * t + coeffC = 0 の係数を作ろう
	//   coeffA = -val0 + 3 * val1 - 3 * val2 + val3
	//   coeffB = 2 * (val0 - 2 * val1 + val2)
	//   coeffC = val1 - val0
	const coeffA = 0;
	const coeffB = 0;
	const coeffC = 0;

	if (Math.abs(coeffA) < 1e-9) {
		if (Math.abs(coeffB) < 1e-9) return [];
		const linearRoot = -coeffC / coeffB;
		return linearRoot > 0 && linearRoot < 1 ? [linearRoot] : [];
	}

	// TODO 2: ルートの中身 discriminant = coeffB² - 4 * coeffA * coeffC を計算しよう
	const discriminant = -1;
	if (discriminant < 0) {
		return [];
	}

	// TODO 3: 解の公式 (-coeffB ± √discriminant) / (2 * coeffA) で 2 つの解を求めよう
	const sqrtDiscriminant = Math.sqrt(discriminant);
	const root1 = 0;
	const root2 = 0;

	// TODO 4: 0 < t < 1 の範囲に入っている解だけを残して返そう
	return [root1, root2].filter((t) => false);
}

export function tightBezierBounds(curve: CubicBezier): AABB {
	// TODO 5: x 方向と y 方向の折り返し位置 t を集め、始点・終点と一緒に最小・最大を求めよう
	const extremaTs = [
		...solveAxisExtrema(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x),
		...solveAxisExtrema(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y),
	];

	const candidatePoints: Vec2[] = [curve.p0, curve.p3];
	for (const t of extremaTs) {
		candidatePoints.push(evaluatePoint(curve, t));
	}

	const xs = candidatePoints.map((point) => point.x);
	const ys = candidatePoints.map((point) => point.y);
	return {
		min: { x: Math.min(...xs), y: Math.min(...ys) },
		max: { x: Math.max(...xs), y: Math.max(...ys) },
	};
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };
type CubicBezier = { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };
type AABB = { min: Vec2; max: Vec2 };

function evaluatePoint(curve: CubicBezier, t: number): Vec2 {
	const oneMinusT = 1 - t;
	const oneMinusT2 = oneMinusT * oneMinusT;
	const oneMinusT3 = oneMinusT2 * oneMinusT;
	const t2 = t * t;
	const t3 = t2 * t;
	return {
		x:
			oneMinusT3 * curve.p0.x +
			3 * oneMinusT2 * t * curve.p1.x +
			3 * oneMinusT * t2 * curve.p2.x +
			t3 * curve.p3.x,
		y:
			oneMinusT3 * curve.p0.y +
			3 * oneMinusT2 * t * curve.p1.y +
			3 * oneMinusT * t2 * curve.p2.y +
			t3 * curve.p3.y,
	};
}

export function solveAxisExtrema(
	val0: number,
	val1: number,
	val2: number,
	val3: number,
): number[] {
	// TODO 1: 導関数を 3 で割った二次方程式 coeffA * t² + coeffB * t + coeffC = 0 の係数を作ろう
	//   coeffA = -val0 + 3 * val1 - 3 * val2 + val3
	//   coeffB = 2 * (val0 - 2 * val1 + val2)
	//   coeffC = val1 - val0
	const coeffA = -val0 + 3 * val1 - 3 * val2 + val3;
	const coeffB = 2 * (val0 - 2 * val1 + val2);
	const coeffC = val1 - val0;

	if (Math.abs(coeffA) < 1e-9) {
		if (Math.abs(coeffB) < 1e-9) return [];
		const linearRoot = -coeffC / coeffB;
		return linearRoot > 0 && linearRoot < 1 ? [linearRoot] : [];
	}

	// TODO 2: ルートの中身 discriminant = coeffB² - 4 * coeffA * coeffC を計算しよう
	const discriminant = coeffB * coeffB - 4 * coeffA * coeffC;
	if (discriminant < 0) {
		return [];
	}

	// TODO 3: 解の公式 (-coeffB ± √discriminant) / (2 * coeffA) で 2 つの解を求めよう
	const sqrtDiscriminant = Math.sqrt(discriminant);
	const root1 = (-coeffB + sqrtDiscriminant) / (2 * coeffA);
	const root2 = (-coeffB - sqrtDiscriminant) / (2 * coeffA);

	// TODO 4: 0 < t < 1 の範囲に入っている解だけを残して返そう
	return [root1, root2].filter((t) => t > 0 && t < 1);
}

export function tightBezierBounds(curve: CubicBezier): AABB {
	// TODO 5: x 方向と y 方向の折り返し位置 t を集め、始点・終点と一緒に最小・最大を求めよう
	const extremaTs = [
		...solveAxisExtrema(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x),
		...solveAxisExtrema(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y),
	];

	const candidatePoints: Vec2[] = [curve.p0, curve.p3];
	for (const t of extremaTs) {
		candidatePoints.push(evaluatePoint(curve, t));
	}

	const xs = candidatePoints.map((point) => point.x);
	const ys = candidatePoints.map((point) => point.y);
	return {
		min: { x: Math.min(...xs), y: Math.min(...ys) },
		max: { x: Math.max(...xs), y: Math.max(...ys) },
	};
}
`;

const CPU_HARNESS = `
function expectedTightBounds(curve) {
	function solve(v0, v1, v2, v3) {
		const a = -v0 + 3 * v1 - 3 * v2 + v3;
		const b = 2 * (v0 - 2 * v1 + v2);
		const c = v1 - v0;
		if (Math.abs(a) < 1e-9) {
			if (Math.abs(b) < 1e-9) return [];
			const r = -c / b;
			return r > 0 && r < 1 ? [r] : [];
		}
		const d = b * b - 4 * a * c;
		if (d < 0) return [];
		const s = Math.sqrt(d);
		return [(-b + s) / (2 * a), (-b - s) / (2 * a)].filter((t) => t > 0 && t < 1);
	}
	function at(t) {
		const u = 1 - t;
		return {
			x: u ** 3 * curve.p0.x + 3 * u ** 2 * t * curve.p1.x + 3 * u * t ** 2 * curve.p2.x + t ** 3 * curve.p3.x,
			y: u ** 3 * curve.p0.y + 3 * u ** 2 * t * curve.p1.y + 3 * u * t ** 2 * curve.p2.y + t ** 3 * curve.p3.y,
		};
	}
	const pts = [
		curve.p0,
		curve.p3,
		...solve(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x).map(at),
		...solve(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y).map(at),
	];
	return {
		min: { x: Math.min(...pts.map((p) => p.x)), y: Math.min(...pts.map((p) => p.y)) },
		max: { x: Math.max(...pts.map((p) => p.x)), y: Math.max(...pts.map((p) => p.y)) },
	};
}

self.onmessage = () => {
	try {
		if (typeof tightBezierBounds !== "function") {
			self.postMessage({ ok: false, error: "tightBezierBounds 関数を export してね" });
			return;
		}
		const curve = {
			p0: { x: -135, y: -70 },
			p1: { x: -225, y: 145 },
			p2: { x: 225, y: 140 },
			p3: { x: 120, y: -90 },
		};
		const looseBox = {
			min: {
				x: Math.min(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x),
				y: Math.min(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y),
			},
			max: {
				x: Math.max(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x),
				y: Math.max(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y),
			},
		};
		const userBox = tightBezierBounds(curve);
		const expectedBox = expectedTightBounds(curve);
		const error =
			Math.abs(userBox.min.x - expectedBox.min.x) +
			Math.abs(userBox.min.y - expectedBox.min.y) +
			Math.abs(userBox.max.x - expectedBox.max.x) +
			Math.abs(userBox.max.y - expectedBox.max.y);
		self.postMessage({
			ok: true,
			result: {
				curve,
				looseBox,
				userBox,
				expectedBox,
				isExact: error < 0.5,
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 曲線の「進む向き（接線）」を 90° 回転させて、太いリボンを描こう！

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec3f,
	@location(1) lateralSide: f32,
};

@vertex
fn vs(
	@location(0) tAndSide: vec2f,  // x = 割合 t (0..1), y = 左右 (-1 または +1)
	@location(1) point0: vec2f,
	@location(2) point1: vec2f,
	@location(3) point2: vec2f,
	@location(4) point3: vec2f,
	@location(5) widthEnds: vec2f, // (始点の太さ半径, 終点の太さ半径)
	@location(6) curveColor: vec3f,
) -> VsOut {
	let curveT = tAndSide.x;
	let side = tAndSide.y;
	let oneMinusT = 1.0 - curveT;
	let oneMinusT2 = oneMinusT * oneMinusT;
	let oneMinusT3 = oneMinusT2 * oneMinusT;
	let t2 = curveT * curveT;
	let t3 = t2 * curveT;

	let curvePos = oneMinusT3 * point0
		+ 3.0 * oneMinusT2 * curveT * point1
		+ 3.0 * oneMinusT * t2 * point2
		+ t3 * point3;

	// TODO 1: 曲線の進む向き（接線）の3つの項を計算して足し合わせよう
	//   tangent0 = oneMinusT2 * (point1 - point0)
	//   tangent1 = 2.0 * oneMinusT * curveT * (point2 - point1)
	//   tangent2 = t2 * (point3 - point2)
	let tangent0 = vec2f(0.0, 0.0);
	let tangent1 = vec2f(0.0, 0.0);
	let tangent2 = vec2f(0.0, 0.0);
	let tangent = tangent0 + tangent1 + tangent2;

	// TODO 2: tangent を反時計回りに 90° 回転させた vec2f(-tangent.y, tangent.x) を作り、
	//         tangentLength で割って長さ 1 の法線 normalVector にしよう
	let tangentLength = max(length(tangent), 0.0001);
	let normalVector = vec2f(0.0, 0.0);

	// TODO 3: 始点と終点の太さを mix(widthEnds.x, widthEnds.y, curveT) でつなぎ、
	//         curvePos から normalVector * side * halfWidth だけ押し広げた worldPos を作ろう
	let halfWidth = mix(widthEnds.x, widthEnds.y, curveT);
	let worldPos = curvePos;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.color = curveColor;
	out.lateralSide = side;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// リボンのふちを少しだけなめらかにフェードさせる
	let edgeAlpha = smoothstep(1.0, 0.78, abs(in.lateralSide));
	return vec4f(in.color, edgeAlpha);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) color: vec3f,
	@location(1) lateralSide: f32,
};

@vertex
fn vs(
	@location(0) tAndSide: vec2f,  // x = 割合 t (0..1), y = 左右 (-1 または +1)
	@location(1) point0: vec2f,
	@location(2) point1: vec2f,
	@location(3) point2: vec2f,
	@location(4) point3: vec2f,
	@location(5) widthEnds: vec2f, // (始点の太さ半径, 終点の太さ半径)
	@location(6) curveColor: vec3f,
) -> VsOut {
	let curveT = tAndSide.x;
	let side = tAndSide.y;
	let oneMinusT = 1.0 - curveT;
	let oneMinusT2 = oneMinusT * oneMinusT;
	let oneMinusT3 = oneMinusT2 * oneMinusT;
	let t2 = curveT * curveT;
	let t3 = t2 * curveT;

	let curvePos = oneMinusT3 * point0
		+ 3.0 * oneMinusT2 * curveT * point1
		+ 3.0 * oneMinusT * t2 * point2
		+ t3 * point3;

	// TODO 1: 曲線の進む向き（接線）の3つの項を計算して足し合わせよう
	//   tangent0 = oneMinusT2 * (point1 - point0)
	//   tangent1 = 2.0 * oneMinusT * curveT * (point2 - point1)
	//   tangent2 = t2 * (point3 - point2)
	let tangent0 = oneMinusT2 * (point1 - point0);
	let tangent1 = 2.0 * oneMinusT * curveT * (point2 - point1);
	let tangent2 = t2 * (point3 - point2);
	let tangent = tangent0 + tangent1 + tangent2;

	// TODO 2: tangent を反時計回りに 90° 回転させた vec2f(-tangent.y, tangent.x) を作り、
	//         tangentLength で割って長さ 1 の法線 normalVector にしよう
	let tangentLength = max(length(tangent), 0.0001);
	let normalVector = vec2f(-tangent.y, tangent.x) / tangentLength;

	// TODO 3: 始点と終点の太さを mix(widthEnds.x, widthEnds.y, curveT) でつなぎ、
	//         curvePos から normalVector * side * halfWidth だけ押し広げた worldPos を作ろう
	let halfWidth = mix(widthEnds.x, widthEnds.y, curveT);
	let worldPos = curvePos + normalVector * side * halfWidth;

	let halfCanvas = u.resolution * 0.5;
	var out: VsOut;
	out.position = vec4f(worldPos / halfCanvas, 0.0, 1.0);
	out.color = curveColor;
	out.lateralSide = side;
	return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	// リボンのふちを少しだけなめらかにフェードさせる
	let edgeAlpha = smoothstep(1.0, 0.78, abs(in.lateralSide));
	return vec4f(in.color, edgeAlpha);
}
`;

function buildRibbonUnitVertices(steps: number): Float32Array {
	const vertices: number[] = [];
	for (let index = 0; index < steps; index++) {
		const t0 = index / steps;
		const t1 = (index + 1) / steps;
		vertices.push(t0, -1, t0, 1, t1, -1);
		vertices.push(t0, 1, t1, 1, t1, -1);
	}
	return new Float32Array(vertices);
}

function buildRibbonStrokeInstances(maxHalfWidth: number): Float32Array {
	return new Float32Array([
		// Upper sweeping blue-cyan stroke (thick start -> thin end)
		-200,
		45,
		-90,
		155,
		85,
		-35,
		200,
		95,
		maxHalfWidth,
		2.5,
		0.15,
		0.68,
		0.98,
		// Middle coral-pink wave (thin -> thick)
		-195,
		-25,
		-75,
		-135,
		75,
		125,
		195,
		-10,
		3.0,
		maxHalfWidth,
		0.95,
		0.36,
		0.62,
		// Lower emerald flourish
		-175,
		-105,
		-40,
		-25,
		65,
		-155,
		185,
		-80,
		maxHalfWidth * 0.85,
		maxHalfWidth * 0.35,
		0.16,
		0.82,
		0.58,
	]);
}

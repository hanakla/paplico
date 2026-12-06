"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuRoundedStarResult = {
	starVertices: Vec2[];
	roundedPoints: Vec2[];
	isValid: boolean;
};

// lint-unused-ignore
export default function Playground() {
	const [cpuCornerRadius, setCpuCornerRadius] = useState(16);
	const [gpuCircleRadius, setGpuCircleRadius] = useState(135);

	const cpuHarness = useMemo(
		() => buildCpuHarness(cpuCornerRadius),
		[cpuCornerRadius],
	);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では cos / sin と角の二等分線を使って角丸の星形の輪郭パスを作りました。GPU（ステップ2）では、円の内部を塗る『焦点つき円形グラデーション（Paplico の radialGradientT）』に挑戦します。焦点（マウス位置 u.pointer）から各ピクセルへ向かう光線がいつ円周にぶつかるかを @fragment シェーダーで二次方程式として解くことで、立体的な球体スポットライトがリアルタイムに動きます。"
			cpuContent={
				<AlgorithmRunner
					storageKey="10-shapes-and-corner-radius-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={cpuHarness}
					width={500}
					height={340}
					resultLabel="あなたが作った星形と角丸めパス"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									カドを丸める半径 cornerRadius:{" "}
									<strong>{cpuCornerRadius} px</strong>
								</span>
								<input
									type="range"
									min="0"
									max="34"
									step="1"
									value={cpuCornerRadius}
									onChange={(event) =>
										setCpuCornerRadius(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuRoundedStarResult | null;
						if (!data) return;

						if (
							Array.isArray(data.starVertices) &&
							data.starVertices.length >= 3
						) {
							helpers.drawPath(data.starVertices, {
								color: "rgb(148 163 184 / 0.45)",
								width: 1.5,
								closed: true,
							});
						}

						if (
							Array.isArray(data.roundedPoints) &&
							data.roundedPoints.length >= 3
						) {
							helpers.drawPath(data.roundedPoints, {
								color: data.isValid ? "#10b981" : "#3a86ff",
								width: 3,
								closed: true,
								fill: data.isValid
									? "rgb(16 185 129 / 0.16)"
									: "rgb(58 134 255 / 0.12)",
							});
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							data.isValid
								? "合格！星形の頂点配置と、角の二等分線によるカド丸めの両方が完成したよ"
								: "TODO 1〜4 を順番に埋めて、角丸の星形を完成させよう",
							{
								anchor: "center",
								color: data.isValid ? "#10b981" : "#f59e0b",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="10-shapes-and-corner-radius-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={340}
					initialPointer={{ x: -45, y: 40 }}
					uniformParams={[gpuCircleRadius, 0, 0, 0]}
					resultLabel="マウスを動かすと焦点 u.pointer が動く！スポットライト円形グラデーション"
					controls={
						<div className="rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>
									円の半径 circleRadius (u.params.x):{" "}
									<strong>{gpuCircleRadius} px</strong>
								</span>
								<input
									type="range"
									min="80"
									max="155"
									step="5"
									value={gpuCircleRadius}
									onChange={(event) =>
										setGpuCircleRadius(Number(event.target.value))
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

const CPU_STARTER = `// ステップ1 (CPU): cos / sin で星形を作り、角の二等分線でとがったカドを丸めよう！

type Vec2 = { x: number; y: number };

export function createStarVertices(
	pointCount: number,
	outerRadius: number,
	innerRadius: number,
): Vec2[] {
	const vertices: Vec2[] = [];
	const totalVertices = pointCount * 2;

	for (let index = 0; index < totalVertices; index++) {
		// 真上 (Math.PI / 2) からスタートして 1 周 (Math.PI * 2) を等分する
		const angle = Math.PI / 2 + (Math.PI * 2 * index) / totalVertices;

		// TODO 1: 偶数番目 (index % 2 === 0) なら outerRadius、奇数番目なら innerRadius を選び、
		//         cos と sin で円周上の座標 (vertexX, vertexY) を求めよう
		const currentRadius = 0;
		const vertexX = 0;
		const vertexY = 0;
		vertices.push({ x: vertexX, y: vertexY });
	}
	return vertices;
}

// 接点 entryPoint と exitPoint の間を内接円の円弧でつなぐ補助関数（完成済み）
function buildInscribedArcPoints(
	corner: Vec2,
	entryPoint: Vec2,
	exitPoint: Vec2,
	unitPrev: Vec2,
	unitNext: Vec2,
	halfAngle: number,
	actualRadius: number,
): Vec2[] {
	if (actualRadius < 0.3) return [corner];
	const bisectorX = unitPrev.x + unitNext.x;
	const bisectorY = unitPrev.y + unitNext.y;
	const bisectorLength = Math.max(Math.hypot(bisectorX, bisectorY), 1e-6);
	const centerDistance = actualRadius / Math.sin(halfAngle);
	const arcCenter = {
		x: corner.x + (bisectorX / bisectorLength) * centerDistance,
		y: corner.y + (bisectorY / bisectorLength) * centerDistance,
	};
	const startAngle = Math.atan2(
		entryPoint.y - arcCenter.y,
		entryPoint.x - arcCenter.x,
	);
	const endAngle = Math.atan2(
		exitPoint.y - arcCenter.y,
		exitPoint.x - arcCenter.x,
	);
	let sweepAngle = endAngle - startAngle;
	while (sweepAngle > Math.PI) sweepAngle -= Math.PI * 2;
	while (sweepAngle <= -Math.PI) sweepAngle += Math.PI * 2;
	const arcPoints: Vec2[] = [];
	for (let step = 0; step <= 8; step++) {
		const angle = startAngle + (sweepAngle * step) / 8;
		arcPoints.push({
			x: arcCenter.x + Math.cos(angle) * actualRadius,
			y: arcCenter.y + Math.sin(angle) * actualRadius,
		});
	}
	return arcPoints;
}

export function roundPolygonCorners(
	vertices: Vec2[],
	cornerRadius: number,
): Vec2[] {
	const count = vertices.length;
	if (count < 3) return vertices;
	const result: Vec2[] = [];

	for (let index = 0; index < count; index++) {
		const prevVertex = vertices[(index - 1 + count) % count];
		const corner = vertices[index];
		const nextVertex = vertices[(index + 1) % count];

		const prevEdgeLength = Math.max(
			Math.hypot(prevVertex.x - corner.x, prevVertex.y - corner.y),
			1e-6,
		);
		const nextEdgeLength = Math.max(
			Math.hypot(nextVertex.x - corner.x, nextVertex.y - corner.y),
			1e-6,
		);
		const unitPrev = {
			x: (prevVertex.x - corner.x) / prevEdgeLength,
			y: (prevVertex.y - corner.y) / prevEdgeLength,
		};
		const unitNext = {
			x: (nextVertex.x - corner.x) / nextEdgeLength,
			y: (nextVertex.y - corner.y) / nextEdgeLength,
		};

		// TODO 2: unitPrev と unitNext の内積から開き角 Math.acos(dotValue) を出し、その半分 halfAngle を求めよう
		const rawDot = unitPrev.x * unitNext.x + unitPrev.y * unitNext.y;
		const dotValue = Math.max(-1, Math.min(1, rawDot));
		const halfAngle = 0.5;

		// TODO 3: 直角三角形の比 cornerRadius / Math.tan(halfAngle) で理想の削り距離 idealTrim を求め、
		//         両隣の辺の半分 maxAllowedTrim を超えないように Math.min で trimDistance を決めよう
		const idealTrim = 0;
		const maxAllowedTrim = Math.min(prevEdgeLength * 0.5, nextEdgeLength * 0.5);
		const trimDistance = 0;

		// TODO 4: カド corner から unitPrev 方向・unitNext 方向へ trimDistance 進んだ接点を作ろう
		const entryX = corner.x;
		const entryY = corner.y;
		const exitX = corner.x;
		const exitY = corner.y;

		const actualRadius = trimDistance * Math.tan(halfAngle);
		const arcPoints = buildInscribedArcPoints(
			corner,
			{ x: entryX, y: entryY },
			{ x: exitX, y: exitY },
			unitPrev,
			unitNext,
			halfAngle,
			actualRadius,
		);
		result.push(...arcPoints);
	}
	return result;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Vec2 = { x: number; y: number };

export function createStarVertices(
	pointCount: number,
	outerRadius: number,
	innerRadius: number,
): Vec2[] {
	const vertices: Vec2[] = [];
	const totalVertices = pointCount * 2;

	for (let index = 0; index < totalVertices; index++) {
		// 真上 (Math.PI / 2) からスタートして 1 周 (Math.PI * 2) を等分する
		const angle = Math.PI / 2 + (Math.PI * 2 * index) / totalVertices;

		// TODO 1: 偶数番目 (index % 2 === 0) なら outerRadius、奇数番目なら innerRadius を選び、
		//         cos と sin で円周上の座標 (vertexX, vertexY) を求めよう
		const currentRadius = index % 2 === 0 ? outerRadius : innerRadius;
		const vertexX = Math.cos(angle) * currentRadius;
		const vertexY = Math.sin(angle) * currentRadius;
		vertices.push({ x: vertexX, y: vertexY });
	}
	return vertices;
}

// 接点 entryPoint と exitPoint の間を内接円の円弧でつなぐ補助関数（完成済み）
function buildInscribedArcPoints(
	corner: Vec2,
	entryPoint: Vec2,
	exitPoint: Vec2,
	unitPrev: Vec2,
	unitNext: Vec2,
	halfAngle: number,
	actualRadius: number,
): Vec2[] {
	if (actualRadius < 0.3) return [corner];
	const bisectorX = unitPrev.x + unitNext.x;
	const bisectorY = unitPrev.y + unitNext.y;
	const bisectorLength = Math.max(Math.hypot(bisectorX, bisectorY), 1e-6);
	const centerDistance = actualRadius / Math.sin(halfAngle);
	const arcCenter = {
		x: corner.x + (bisectorX / bisectorLength) * centerDistance,
		y: corner.y + (bisectorY / bisectorLength) * centerDistance,
	};
	const startAngle = Math.atan2(
		entryPoint.y - arcCenter.y,
		entryPoint.x - arcCenter.x,
	);
	const endAngle = Math.atan2(
		exitPoint.y - arcCenter.y,
		exitPoint.x - arcCenter.x,
	);
	let sweepAngle = endAngle - startAngle;
	while (sweepAngle > Math.PI) sweepAngle -= Math.PI * 2;
	while (sweepAngle <= -Math.PI) sweepAngle += Math.PI * 2;
	const arcPoints: Vec2[] = [];
	for (let step = 0; step <= 8; step++) {
		const angle = startAngle + (sweepAngle * step) / 8;
		arcPoints.push({
			x: arcCenter.x + Math.cos(angle) * actualRadius,
			y: arcCenter.y + Math.sin(angle) * actualRadius,
		});
	}
	return arcPoints;
}

export function roundPolygonCorners(
	vertices: Vec2[],
	cornerRadius: number,
): Vec2[] {
	const count = vertices.length;
	if (count < 3) return vertices;
	const result: Vec2[] = [];

	for (let index = 0; index < count; index++) {
		const prevVertex = vertices[(index - 1 + count) % count];
		const corner = vertices[index];
		const nextVertex = vertices[(index + 1) % count];

		const prevEdgeLength = Math.max(
			Math.hypot(prevVertex.x - corner.x, prevVertex.y - corner.y),
			1e-6,
		);
		const nextEdgeLength = Math.max(
			Math.hypot(nextVertex.x - corner.x, nextVertex.y - corner.y),
			1e-6,
		);
		const unitPrev = {
			x: (prevVertex.x - corner.x) / prevEdgeLength,
			y: (prevVertex.y - corner.y) / prevEdgeLength,
		};
		const unitNext = {
			x: (nextVertex.x - corner.x) / nextEdgeLength,
			y: (nextVertex.y - corner.y) / nextEdgeLength,
		};

		// TODO 2: unitPrev と unitNext の内積から開き角 Math.acos(dotValue) を出し、その半分 halfAngle を求めよう
		const rawDot = unitPrev.x * unitNext.x + unitPrev.y * unitNext.y;
		const dotValue = Math.max(-1, Math.min(1, rawDot));
		const halfAngle = Math.acos(dotValue) * 0.5;

		// TODO 3: 直角三角形の比 cornerRadius / Math.tan(halfAngle) で理想の削り距離 idealTrim を求め、
		//         両隣の辺の半分 maxAllowedTrim を超えないように Math.min で trimDistance を決めよう
		const idealTrim = cornerRadius / Math.tan(halfAngle);
		const maxAllowedTrim = Math.min(prevEdgeLength * 0.5, nextEdgeLength * 0.5);
		const trimDistance = Math.min(idealTrim, maxAllowedTrim);

		// TODO 4: カド corner から unitPrev 方向・unitNext 方向へ trimDistance 進んだ接点を作ろう
		const entryX = corner.x + unitPrev.x * trimDistance;
		const entryY = corner.y + unitPrev.y * trimDistance;
		const exitX = corner.x + unitNext.x * trimDistance;
		const exitY = corner.y + unitNext.y * trimDistance;

		const actualRadius = trimDistance * Math.tan(halfAngle);
		const arcPoints = buildInscribedArcPoints(
			corner,
			{ x: entryX, y: entryY },
			{ x: exitX, y: exitY },
			unitPrev,
			unitNext,
			halfAngle,
			actualRadius,
		);
		result.push(...arcPoints);
	}
	return result;
}
`;

const WGSL_STARTER = `// ステップ2 (GPU): 焦点 (u.pointer) から円周へ広がる「スポットライト円形グラデーション」を
//                 二次方程式で計算しよう！（Paplico の radialGradientT と同じ仕組みです）

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f, // x = circleRadius
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn computeRadialGradientT(scaledPoint: vec2f, scaledFocal: vec2f) -> f32 {
	// TODO 1: 焦点 scaledFocal からピクセル scaledPoint へ向かう光線 rayDir と、
	//         その長さの2乗 coeffA = dot(rayDir, rayDir) を求めよう
	let rayDir = vec2f(0.0, 0.0);
	let coeffA = dot(rayDir, rayDir);
	if (coeffA < 1e-8) {
		return 0.0;
	}

	// TODO 2: 二次方程式 coeffA * s² + 2 * halfB * s + coeffC = 0 の係数
	//         halfB = dot(scaledFocal, rayDir) と coeffC = dot(scaledFocal, scaledFocal) - 1.0 を求めよう
	let halfB = 0.0;
	let coeffC = -1.0;

	// TODO 3: 解の公式 hitScale = (-halfB + sqrt(halfB * halfB - coeffA * coeffC)) / coeffA を解き、
	//         逆数の 1.0 / hitScale をグラデーション位置 (0.0 〜 1.0) として返そう
	let discriminant = max(halfB * halfB - coeffA * coeffC, 0.0);
	let hitScale = 1.0;
	return 0.5;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let circleRadius = max(u.params.x, 20.0);
	let distFromCenter = length(in.world);

	// 焦点が円の外へ飛び出さないよう、半径の 88% 以内に収める
	let pointerDist = length(u.pointer);
	let maxFocalDist = circleRadius * 0.88;
	var focalPoint = u.pointer;
	if (pointerDist > maxFocalDist) {
		focalPoint = u.pointer * (maxFocalDist / pointerDist);
	}

	let scaledPoint = in.world / circleRadius;
	let scaledFocal = focalPoint / circleRadius;
	let gradientT = clamp(computeRadialGradientT(scaledPoint, scaledFocal), 0.0, 1.0);

	// 焦点のハイライト色から外周のディープブルーへなめらかに変化させる
	let innerColor = vec3f(1.0, 0.96, 0.78);
	let middleColor = vec3f(0.22, 0.68, 0.98);
	let outerColor = vec3f(0.09, 0.16, 0.42);
	let sphereColor = select(
		mix(middleColor, outerColor, (gradientT - 0.45) / 0.55),
		mix(innerColor, middleColor, gradientT / 0.45),
		gradientT < 0.45,
	);

	// 円のふちを 1.5 ピクセル幅できれいに切り抜く
	let circleMask = smoothstep(circleRadius + 1.0, circleRadius - 1.0, distFromCenter);
	let background = vec3f(0.07, 0.08, 0.11);
	return vec4f(mix(background, sphereColor, circleMask), 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f, // x = circleRadius
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn computeRadialGradientT(scaledPoint: vec2f, scaledFocal: vec2f) -> f32 {
	// TODO 1: 焦点 scaledFocal からピクセル scaledPoint へ向かう光線 rayDir と、
	//         その長さの2乗 coeffA = dot(rayDir, rayDir) を求めよう
	let rayDir = scaledPoint - scaledFocal;
	let coeffA = dot(rayDir, rayDir);
	if (coeffA < 1e-8) {
		return 0.0;
	}

	// TODO 2: 二次方程式 coeffA * s² + 2 * halfB * s + coeffC = 0 の係数
	//         halfB = dot(scaledFocal, rayDir) と coeffC = dot(scaledFocal, scaledFocal) - 1.0 を求めよう
	let halfB = dot(scaledFocal, rayDir);
	let coeffC = dot(scaledFocal, scaledFocal) - 1.0;

	// TODO 3: 解の公式 hitScale = (-halfB + sqrt(halfB * halfB - coeffA * coeffC)) / coeffA を解き、
	//         逆数の 1.0 / hitScale をグラデーション位置 (0.0 〜 1.0) として返そう
	let discriminant = max(halfB * halfB - coeffA * coeffC, 0.0);
	let hitScale = (-halfB + sqrt(discriminant)) / coeffA;
	return 1.0 / hitScale;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
	let circleRadius = max(u.params.x, 20.0);
	let distFromCenter = length(in.world);

	// 焦点が円の外へ飛び出さないよう、半径の 88% 以内に収める
	let pointerDist = length(u.pointer);
	let maxFocalDist = circleRadius * 0.88;
	var focalPoint = u.pointer;
	if (pointerDist > maxFocalDist) {
		focalPoint = u.pointer * (maxFocalDist / pointerDist);
	}

	let scaledPoint = in.world / circleRadius;
	let scaledFocal = focalPoint / circleRadius;
	let gradientT = clamp(computeRadialGradientT(scaledPoint, scaledFocal), 0.0, 1.0);

	// 焦点のハイライト色から外周のディープブルーへなめらかに変化させる
	let innerColor = vec3f(1.0, 0.96, 0.78);
	let middleColor = vec3f(0.22, 0.68, 0.98);
	let outerColor = vec3f(0.09, 0.16, 0.42);
	let sphereColor = select(
		mix(middleColor, outerColor, (gradientT - 0.45) / 0.55),
		mix(innerColor, middleColor, gradientT / 0.45),
		gradientT < 0.45,
	);

	// 円のふちを 1.5 ピクセル幅できれいに切り抜く
	let circleMask = smoothstep(circleRadius + 1.0, circleRadius - 1.0, distFromCenter);
	let background = vec3f(0.07, 0.08, 0.11);
	return vec4f(mix(background, sphereColor, circleMask), 1.0);
}
`;

function buildCpuHarness(cornerRadius: number): string {
	return `
self.onmessage = () => {
	try {
		if (typeof createStarVertices !== "function" || typeof roundPolygonCorners !== "function") {
			self.postMessage({
				ok: false,
				error: "createStarVertices と roundPolygonCorners の両方を export してね",
			});
			return;
		}
		const starVertices = createStarVertices(5, 132, 58);
		const roundedPoints = roundPolygonCorners(starVertices, ${cornerRadius});
		const starOk =
			Array.isArray(starVertices) &&
			starVertices.length === 10 &&
			Math.abs(Math.hypot(starVertices[0].x, starVertices[0].y) - 132) < 1 &&
			Math.abs(Math.hypot(starVertices[1].x, starVertices[1].y) - 58) < 1;
		const roundOk =
			starOk &&
			Array.isArray(roundedPoints) &&
			(${cornerRadius} === 0 ? roundedPoints.length >= 10 : roundedPoints.length > 20);
		self.postMessage({
			ok: true,
			result: {
				starVertices,
				roundedPoints,
				isValid: Boolean(roundOk),
			},
		});
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;
}

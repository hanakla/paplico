"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import { WgslRunner } from "../_components/WgslRunner";

type Point2D = {
	x: number;
	y: number;
};

type SampleProbe = {
	point: Point2D;
	inside: boolean;
	expectedInside: boolean;
};

type CpuHarnessOutput = {
	polygon: Point2D[];
	probes: SampleProbe[];
};

// lint-unused-ignore
export default function Playground() {
	const [useWindingRule, setUseWindingRule] = useState(false);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）ではクリックした 1 個の点から右へビームを伸ばして交差回数を数えました。GPU（ステップ2）では、はじめての「コンピュートシェーダー（@compute）」を使います！出力先の画像マス目（width × height 個）それぞれに 1 人ずつ計算係がつき、全員が自分のマス目から右へビームを伸ばして一筆書きの星形の中を一気に塗りつぶします。"
			cpuContent={
				<AlgorithmRunner
					storageKey="05-hit-test-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					editorHeight={480}
					resultLabel="CPU の実行結果（凹んだ多角形の中の点だけが緑色に光れば合格！）"
					render={(rawResult, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = rawResult as CpuHarnessOutput | null;
						if (!data) return;

						helpers.drawPath(data.polygon, {
							closed: true,
							color: "#3a86ff",
							fill: "rgb(58 134 255 / 0.14)",
							width: 2.2,
						});

						let correctCount = 0;
						for (const probe of data.probes) {
							if (probe.inside === probe.expectedInside) {
								correctCount++;
							}
							helpers.drawPoint(probe.point, {
								color: probe.inside ? "#10b981" : "rgb(148 163 184 / 0.45)",
								radius: probe.inside ? 4 : 2.5,
							});
						}

						const allPassed = correctCount === data.probes.length;
						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							allPassed
								? `合格！全 ${data.probes.length} 個のテスト点をすべて正しく内外判定できたよ`
								: `正解数: ${correctCount} / ${data.probes.length} 個（線分の比で交点 intersectionX を求めよう）`,
							{
								anchor: "center",
								color: allPassed ? "#10b981" : "#f4a261",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="05-hit-test-gpu"
					mode="compute"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					initialPointer={{ x: 0, y: 0 }}
					storageFloats={STAR_STORAGE_FLOATS}
					uniformParams={[5, useWindingRule ? 1 : 0, 0, 0]}
					resultLabel="GPU コンピュートシェーダーの実行結果（マウスで星形が動き、下のボタンでまん中の穴が切り替わるよ！）"
					controls={
						<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<span className="text-muted-foreground">
								星形のまん中を見比べてみよう：
							</span>
							<div className="flex gap-2">
								<button
									type="button"
									onClick={() => setUseWindingRule(false)}
									className={`rounded-md px-3 py-1 font-semibold transition-colors ${
										!useWindingRule
											? "bg-emerald-700 text-white shadow-xs"
											: "border border-border bg-background text-foreground hover:bg-muted-hover"
									}`}
								>
									偶奇ルール (params.y = 0)
								</button>
								<button
									type="button"
									onClick={() => setUseWindingRule(true)}
									className={`rounded-md px-3 py-1 font-semibold transition-colors ${
										useWindingRule
											? "bg-amber-600 text-white shadow-xs"
											: "border border-border bg-background text-foreground hover:bg-muted-hover"
									}`}
								>
									巻き数ルール (params.y = 1)
								</button>
							</div>
						</div>
					}
				/>
			}
		/>
	);
}

function buildStarStorageFloats(): Float32Array {
	const order = [0, 2, 4, 1, 3];
	const radius = 125;
	const floats: number[] = [];
	for (const step of order) {
		const angle = (Math.PI * 2 * step) / 5 + Math.PI / 2;
		floats.push(radius * Math.cos(angle), radius * Math.sin(angle));
	}
	return new Float32Array(floats);
}

const STAR_STORAGE_FLOATS = buildStarStorageFloats();

const CPU_STARTER = `// ステップ1 (CPU): 点から右へビームを伸ばし、多角形の中にあるか調べよう（偶奇ルール）

export type Point = { x: number; y: number };

export function pointInPolygon(
	targetPoint: Point,
	polygon: Point[],
): boolean {
	if (polygon.length < 3) return false;

	let isInside = false;

	for (let index = 0; index < polygon.length; index++) {
		const pointA = polygon[index];
		const pointB = polygon[(index + 1) % polygon.length];

		// TODO 1: 辺 AB がビームの高さ targetPoint.y を上下にまたいでいるか調べよう
		// ヒント: (pointA.y > targetPoint.y) !== (pointB.y > targetPoint.y)
		const crossesHeight = false;

		if (crossesHeight) {
			// TODO 2: 中3の「線分の比」を使って、高さ targetPoint.y での交点の x座標を求めよう
			//   1. 縦の進み具合の割合 verticalRatio = (targetPoint.y - pointA.y) / (pointB.y - pointA.y)
			//   2. 交点の x座標 intersectionX = pointA.x + verticalRatio * (pointB.x - pointA.x)
			const verticalRatio = 0;
			const intersectionX = 0;

			// TODO 3: もし交点 intersectionX が targetPoint.x より右側にあれば、
			// isInside = !isInside で「中・外」を反転させよう
		}
	}

	return isInside;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

export type Point = { x: number; y: number };

export function pointInPolygon(
	targetPoint: Point,
	polygon: Point[],
): boolean {
	if (polygon.length < 3) return false;

	let isInside = false;

	for (let index = 0; index < polygon.length; index++) {
		const pointA = polygon[index];
		const pointB = polygon[(index + 1) % polygon.length];

		// TODO 1: 辺 AB がビームの高さ targetPoint.y を上下にまたいでいるか調べよう
		// ヒント: (pointA.y > targetPoint.y) !== (pointB.y > targetPoint.y)
		const crossesHeight = (pointA.y > targetPoint.y) !== (pointB.y > targetPoint.y);

		if (crossesHeight) {
			// TODO 2: 中3の「線分の比」を使って、高さ targetPoint.y での交点の x座標を求めよう
			//   1. 縦の進み具合の割合 verticalRatio = (targetPoint.y - pointA.y) / (pointB.y - pointA.y)
			//   2. 交点の x座標 intersectionX = pointA.x + verticalRatio * (pointB.x - pointA.x)
			const verticalRatio = (targetPoint.y - pointA.y) / (pointB.y - pointA.y);
			const intersectionX = pointA.x + verticalRatio * (pointB.x - pointA.x);

			// TODO 3: もし交点 intersectionX が targetPoint.x より右側にあれば、
			// isInside = !isInside で「中・外」を反転させよう
			if (intersectionX > targetPoint.x) {
				isInside = !isInside;
			}
		}
	}

	return isInside;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof pointInPolygon !== "function") {
			self.postMessage({ ok: false, error: "pointInPolygon を export してね" });
			return;
		}

		const polygon = [
			{ x: -160, y: -105 },
			{ x: 150, y: -105 },
			{ x: 160, y: 105 },
			{ x: 45, y: 105 },
			{ x: 15, y: -25 },
			{ x: -45, y: 95 },
			{ x: -150, y: 85 },
		];

		function refPointInPolygon(targetPoint, poly) {
			let inside = false;
			for (let index = 0; index < poly.length; index++) {
				const pointA = poly[index];
				const pointB = poly[(index + 1) % poly.length];
				if ((pointA.y > targetPoint.y) !== (pointB.y > targetPoint.y)) {
					const ratio = (targetPoint.y - pointA.y) / (pointB.y - pointA.y);
					const crossX = pointA.x + ratio * (pointB.x - pointA.x);
					if (crossX > targetPoint.x) {
						inside = !inside;
					}
				}
			}
			return inside;
		}

		const probes = [];
		for (let gridY = -125; gridY <= 125; gridY += 25) {
			for (let gridX = -195; gridX <= 195; gridX += 30) {
				const point = { x: gridX + 3, y: gridY + 2 };
				probes.push({
					point,
					inside: Boolean(pointInPolygon(point, polygon)),
					expectedInside: refPointInPolygon(point, polygon),
				});
			}
		}

		self.postMessage({ ok: true, result: { polygon, probes } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU コンピュートシェーダー): 全マス目から右へビームを伸ばし、星形を一気に塗ろう！
// starOffsets       : 星形の5つの頂点データ (storage 配列)
// uniforms.pointer  : 星形の中心（マウス位置）
// uniforms.params.x : 頂点の数 (5)
// uniforms.params.y : 0.0 なら偶奇ルール / 1.0 なら巻き数ルール

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> starOffsets: array<vec2f>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) pixelId: vec3u) {
	let canvasWidth = u32(uniforms.resolution.x);
	let canvasHeight = u32(uniforms.resolution.y);
	if (pixelId.x >= canvasWidth || pixelId.y >= canvasHeight) {
		return;
	}

	// 担当マス目 (pixelId.x, pixelId.y) を絵の世界の座標 worldPos に直す
	let worldPos = vec2f(
		f32(pixelId.x) - uniforms.resolution.x * 0.5,
		uniforms.resolution.y * 0.5 - f32(pixelId.y),
	);

	let vertexCount = u32(uniforms.params.x);
	let useWindingRule = uniforms.params.y > 0.5;

	var crossingCount: u32 = 0u;
	var windingNumber: i32 = 0;

	for (var index: u32 = 0u; index < vertexCount; index++) {
		let nextIndex = (index + 1u) % vertexCount;
		let pointA = starOffsets[index] + uniforms.pointer;
		let pointB = starOffsets[nextIndex] + uniforms.pointer;

		// TODO 1: 上向き通過 upward と、下向き通過 downward をそれぞれ判定しよう
		let upward = false;
		let downward = false;

		if (upward || downward) {
			// TODO 2: 線分の比で、高さ worldPos.y での交点の x座標 intersectionX を求めよう
			let verticalRatio = 0.0;
			let intersectionX = 0.0;

			// TODO 3: 交点が worldPos.x より右側なら、crossingCount に 1u を足し、
			// windingNumber に select(-1, 1, upward) を足そう
		}
	}

	let insideEvenOdd = (crossingCount % 2u) == 1u;
	let insideNonZero = windingNumber != 0;
	let isInside = select(insideEvenOdd, insideNonZero, useWindingRule);

	let fillColor = select(
		vec4f(0.16, 0.72, 0.55, 1.0),
		vec4f(0.96, 0.64, 0.38, 1.0),
		useWindingRule,
	);
	let backgroundColor = vec4f(0.08, 0.10, 0.14, 1.0);
	let outColor = select(backgroundColor, fillColor, isInside);

	textureStore(outputTex, vec2u(pixelId.x, pixelId.y), outColor);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU コンピュートシェーダー): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> starOffsets: array<vec2f>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn cs(@builtin(global_invocation_id) pixelId: vec3u) {
	let canvasWidth = u32(uniforms.resolution.x);
	let canvasHeight = u32(uniforms.resolution.y);
	if (pixelId.x >= canvasWidth || pixelId.y >= canvasHeight) {
		return;
	}

	// 担当マス目 (pixelId.x, pixelId.y) を絵の世界の座標 worldPos に直す
	let worldPos = vec2f(
		f32(pixelId.x) - uniforms.resolution.x * 0.5,
		uniforms.resolution.y * 0.5 - f32(pixelId.y),
	);

	let vertexCount = u32(uniforms.params.x);
	let useWindingRule = uniforms.params.y > 0.5;

	var crossingCount: u32 = 0u;
	var windingNumber: i32 = 0;

	for (var index: u32 = 0u; index < vertexCount; index++) {
		let nextIndex = (index + 1u) % vertexCount;
		let pointA = starOffsets[index] + uniforms.pointer;
		let pointB = starOffsets[nextIndex] + uniforms.pointer;

		// TODO 1: 上向き通過 upward と、下向き通過 downward をそれぞれ判定しよう
		let upward = pointA.y <= worldPos.y && pointB.y > worldPos.y;
		let downward = pointA.y > worldPos.y && pointB.y <= worldPos.y;

		if (upward || downward) {
			// TODO 2: 線分の比で、高さ worldPos.y での交点の x座標 intersectionX を求めよう
			let verticalRatio = (worldPos.y - pointA.y) / (pointB.y - pointA.y);
			let intersectionX = pointA.x + verticalRatio * (pointB.x - pointA.x);

			// TODO 3: 交点が worldPos.x より右側なら、crossingCount に 1u を足し、
			// windingNumber に select(-1, 1, upward) を足そう
			if (intersectionX > worldPos.x) {
				crossingCount += 1u;
				windingNumber += select(-1, 1, upward);
			}
		}
	}

	let insideEvenOdd = (crossingCount % 2u) == 1u;
	let insideNonZero = windingNumber != 0;
	let isInside = select(insideEvenOdd, insideNonZero, useWindingRule);

	let fillColor = select(
		vec4f(0.16, 0.72, 0.55, 1.0),
		vec4f(0.96, 0.64, 0.38, 1.0),
		useWindingRule,
	);
	let backgroundColor = vec4f(0.08, 0.10, 0.14, 1.0);
	let outColor = select(backgroundColor, fillColor, isInside);

	textureStore(outputTex, vec2u(pixelId.x, pixelId.y), outColor);
}
`;

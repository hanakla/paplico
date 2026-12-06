"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type IkTestCase = {
	target: Vec2;
	joints: Vec2[];
};

type CpuResult = {
	basePos: Vec2;
	totalReach: number;
	cases: IkTestCase[];
};

// lint-unused-ignore
export default function Playground() {
	const [cameraDistance, setCameraDistance] = useState(320);
	const [focalLength, setFocalLength] = useState(290);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では 3つの関節を順番に回してポーズを決める CCD IK を書きました。GPU（ステップ2）では、回転体（ドーナツ型トーラス）の何百個もの3D頂点を @vertex でいっせいに3D回転させ、中3の相似比『focalLength ÷ depth』で画面に透視投影し、@fragment で面の法線と光の向きの内積から立体的なツヤと陰影を描き出します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="23-3d-extrude-revolve-ik"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					worldUnit={1}
					resultLabel="CCD IK で目標点へ手を伸ばした3関節アーム"
					render={(result, helpers) => {
						helpers.drawAxes({ gridSize: 50 });
						const data = result as CpuResult | null;
						if (!data || !Array.isArray(data.cases)) return;

						helpers.drawCircle(data.basePos, data.totalReach, {
							color: "rgb(148 163 184 / 0.25)",
							dash: [5, 4],
							width: 1.2,
						});

						const caseStyles = [
							{ bone: "#38bdf8", target: "#f472b6", alpha: 1.0 },
							{ bone: "rgb(52 211 153 / 0.55)", target: "#fbbf24", alpha: 0.6 },
						];

						let allReached = true;
						for (let caseIdx = data.cases.length - 1; caseIdx >= 0; caseIdx--) {
							const item = data.cases[caseIdx];
							const style = caseStyles[caseIdx] ?? caseStyles[0];
							if (!Array.isArray(item.joints) || item.joints.length < 2) {
								allReached = false;
								continue;
							}

							for (let idx = 0; idx + 1 < item.joints.length; idx++) {
								helpers.drawLine(item.joints[idx], item.joints[idx + 1], {
									color: style.bone,
									width: caseIdx === 0 ? 7 - idx * 1.2 : 4,
								});
							}
							for (const joint of item.joints) {
								helpers.drawPoint(joint, {
									color: "#f8fafc",
									radius: caseIdx === 0 ? 5 : 3.5,
								});
							}
							helpers.drawCircle(item.target, 9, {
								color: style.target,
								fill: "rgb(244 114 182 / 0.22)",
								width: 2,
							});

							const tip = item.joints[item.joints.length - 1];
							if (
								Math.hypot(tip.x - item.target.x, tip.y - item.target.y) > 2
							) {
								allReached = false;
							}
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 16 },
							allReached
								? "大成功！ 2つの目標どちらにも指先がピタッと届きました！"
								: "関節から見た指先と目標の角度の差を足して、手を伸ばそう",
							{
								anchor: "center",
								color: allReached ? "#34d399" : "#94a3b8",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="23-3d-extrude-revolve-ik-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					vertices={TORUS_MESH.vertices}
					vertexFormats={["float32x3", "float32x3"]}
					indices={TORUS_MESH.indices}
					depthTest={true}
					uniformParams={[cameraDistance, focalLength, 0, 0]}
					initialPointer={{ x: 45, y: -35 }}
					resultLabel="GPU が透視投影＆内積ライティングで描いた3D回転体（マウスでくるくる回せるよ！）"
					controls={
						<div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<label className="flex flex-col gap-1">
								<span>カメラの距離 (cameraDistance): {cameraDistance}</span>
								<input
									type="range"
									min="210"
									max="480"
									step="10"
									value={cameraDistance}
									onChange={(event) =>
										setCameraDistance(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>焦点距離 (focalLength): {focalLength}</span>
								<input
									type="range"
									min="160"
									max="420"
									step="10"
									value={focalLength}
									onChange={(event) =>
										setFocalLength(Number(event.target.value))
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

const TORUS_MESH = buildRevolvedTorusMesh();

function buildRevolvedTorusMesh(): {
	vertices: Float32Array;
	indices: Uint32Array;
} {
	const majorRadius = 76;
	const tubeRadius = 30;
	const sweepRings = 36;
	const tubeSegments = 20;

	const vertexFloats: number[] = [];
	const indexInts: number[] = [];

	for (let ring = 0; ring <= sweepRings; ring++) {
		const theta = (Math.PI * 2 * ring) / sweepRings;
		const cosTheta = Math.cos(theta);
		const sinTheta = Math.sin(theta);

		for (let tube = 0; tube <= tubeSegments; tube++) {
			const phi = (Math.PI * 2 * tube) / tubeSegments;
			const cosPhi = Math.cos(phi);
			const sinPhi = Math.sin(phi);

			const radialDist = majorRadius + tubeRadius * cosPhi;
			const posX = radialDist * cosTheta;
			const posY = tubeRadius * sinPhi;
			const posZ = radialDist * sinTheta;

			const normalX = cosPhi * cosTheta;
			const normalY = sinPhi;
			const normalZ = cosPhi * sinTheta;

			vertexFloats.push(posX, posY, posZ, normalX, normalY, normalZ);
		}
	}

	const stride = tubeSegments + 1;
	for (let ring = 0; ring < sweepRings; ring++) {
		for (let tube = 0; tube < tubeSegments; tube++) {
			const idx00 = ring * stride + tube;
			const idx10 = (ring + 1) * stride + tube;
			const idx11 = (ring + 1) * stride + (tube + 1);
			const idx01 = ring * stride + (tube + 1);
			indexInts.push(idx00, idx10, idx11, idx00, idx11, idx01);
		}
	}

	return {
		vertices: new Float32Array(vertexFloats),
		indices: new Uint32Array(indexInts),
	};
}

const CPU_STARTER = `// ステップ1 (CPU): 手首→ひじ→肩の順に角度を合わせて、指先を目標へ届かせよう (CCD IK)！

type Point = { x: number; y: number };

export function solveArmIK(
	basePos: Point,
	boneLengths: number[],
	targetPos: Point,
	iterations: number,
): Point[] {
	// 最初の関節角度（肩・ひじ・手首）
	const localAngles = [0.6, -0.4, -0.3];

	for (let step = 0; step < iterations; step++) {
		// 先端に近い関節（手首 → ひじ → 肩）から順番に回す
		for (let jointIndex = boneLengths.length - 1; jointIndex >= 0; jointIndex--) {
			const positions = computeJointPositions(basePos, boneLengths, localAngles);
			const jointPos = positions[jointIndex];
			const tipPos = positions[boneLengths.length];

			// TODO 1: いまの関節 jointPos から見た「指先 tipPos の角度」と「目標 targetPos の角度」を求めよう！
			//   Math.atan2(相手.y - jointPos.y, 相手.x - jointPos.x) を使おう
			const angleToTip = 0;
			const angleToTarget = 0;

			// TODO 2: 目標へ向けるために必要な角度の差 angleDelta を引き算で求めよう！
			const angleDelta = 0;

			// TODO 3: いまの関節の角度 localAngles[jointIndex] に angleDelta を足そう！
			localAngles[jointIndex] += 0;
		}
	}

	return computeJointPositions(basePos, boneLengths, localAngles);
}

// 各関節の角度から [肩, ひじ, 手首, 指先] の座標リストを計算するヘルパー
function computeJointPositions(
	basePos: Point,
	boneLengths: number[],
	localAngles: number[],
): Point[] {
	const positions: Point[] = [{ x: basePos.x, y: basePos.y }];
	let worldAngle = 0;
	for (let index = 0; index < boneLengths.length; index++) {
		worldAngle += localAngles[index];
		const prevPoint = positions[index];
		positions.push({
			x: prevPoint.x + boneLengths[index] * Math.cos(worldAngle),
			y: prevPoint.y + boneLengths[index] * Math.sin(worldAngle),
		});
	}
	return positions;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point = { x: number; y: number };

export function solveArmIK(
	basePos: Point,
	boneLengths: number[],
	targetPos: Point,
	iterations: number,
): Point[] {
	// 最初の関節角度（肩・ひじ・手首）
	const localAngles = [0.6, -0.4, -0.3];

	for (let step = 0; step < iterations; step++) {
		// 先端に近い関節（手首 → ひじ → 肩）から順番に回す
		for (let jointIndex = boneLengths.length - 1; jointIndex >= 0; jointIndex--) {
			const positions = computeJointPositions(basePos, boneLengths, localAngles);
			const jointPos = positions[jointIndex];
			const tipPos = positions[boneLengths.length];

			// 1. いまの関節から見た「指先の角度」と「目標の角度」を求める
			const angleToTip = Math.atan2(
				tipPos.y - jointPos.y,
				tipPos.x - jointPos.x,
			);
			const angleToTarget = Math.atan2(
				targetPos.y - jointPos.y,
				targetPos.x - jointPos.x,
			);

			// 2. 目標へ向けるために必要な角度の差を引き算で求める
			const angleDelta = angleToTarget - angleToTip;

			// 3. いまの関節の角度に差を足す
			localAngles[jointIndex] += angleDelta;
		}
	}

	return computeJointPositions(basePos, boneLengths, localAngles);
}

// 各関節の角度から [肩, ひじ, 手首, 指先] の座標リストを計算するヘルパー
function computeJointPositions(
	basePos: Point,
	boneLengths: number[],
	localAngles: number[],
): Point[] {
	const positions: Point[] = [{ x: basePos.x, y: basePos.y }];
	let worldAngle = 0;
	for (let index = 0; index < boneLengths.length; index++) {
		worldAngle += localAngles[index];
		const prevPoint = positions[index];
		positions.push({
			x: prevPoint.x + boneLengths[index] * Math.cos(worldAngle),
			y: prevPoint.y + boneLengths[index] * Math.sin(worldAngle),
		});
	}
	return positions;
}
`;

const CPU_HARNESS = `
self.onmessage = () => {
	try {
		if (typeof solveArmIK !== "function") {
			self.postMessage({ ok: false, error: "solveArmIK 関数を export してね" });
			return;
		}
		const basePos = { x: -115, y: -50 };
		const boneLengths = [90, 75, 55];
		const totalReach = boneLengths.reduce((acc, len) => acc + len, 0);
		const targets = [
			{ x: 55, y: 60 },
			{ x: 45, y: -70 },
		];
		const cases = targets.map((target) => ({
			target,
			joints: solveArmIK(basePos, boneLengths, target, 10),
		}));
		self.postMessage({ ok: true, result: { basePos, totalReach, cases } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU vertex + depthTest): 3D回転体を透視投影して、光の陰影をつけよう！
// マウス位置 (uniforms.pointer) に合わせて、ドーナツ型の回転体が3D空間でくるくる回ります。

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOut {
	@builtin(position) position: vec4f,
	@location(0) worldNormal: vec3f,
};

// 3Dベクトルを Y軸 → X軸 の順に回転させるヘルパー
fn rotate3D(vec: vec3f, angleX: f32, angleY: f32) -> vec3f {
	let cosY = cos(angleY);
	let sinY = sin(angleY);
	let afterY = vec3f(
		vec.x * cosY + vec.z * sinY,
		vec.y,
		-vec.x * sinY + vec.z * cosY,
	);
	let cosX = cos(angleX);
	let sinX = sin(angleX);
	return vec3f(
		afterY.x,
		afterY.y * cosX - afterY.z * sinX,
		afterY.y * sinX + afterY.z * cosX,
	);
}

@vertex
fn vs(
	@location(0) localPos: vec3f,
	@location(1) localNormal: vec3f,
) -> VertexOut {
	let cameraDistance = uniforms.params.x;
	let focalLength = uniforms.params.y;
	let angleY = uniforms.pointer.x * 0.015;
	let angleX = -uniforms.pointer.y * 0.012 + 0.45;

	let rotatedPos = rotate3D(localPos, angleX, angleY);
	let rotatedNormal = rotate3D(localNormal, angleX, angleY);

	// カメラから頂点までの奥行き depth（手前ほど小さく、奥ほど大きい）
	let depth = max(60.0, cameraDistance - rotatedPos.z);

	// TODO 1: 中3の相似比「座標 * focalLength / depth」で画面上のピクセル位置 projectedPos を求めよう！
	let projectedX = 0.0;
	let projectedY = 0.0;
	let projectedPos = vec2f(projectedX, projectedY);

	// TODO 2: 画面の半分のサイズ halfCanvas で割って NDC (-1〜+1) に直そう！
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = vec2f(0.0, 0.0);

	// 手前の面が奥の面を隠せるように、奥行きを 0.0〜1.0 に収めて渡す
	let normalizedDepth = clamp((depth - 50.0) / 700.0, 0.0, 1.0);

	var output: VertexOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, normalizedDepth, 1.0);
	output.worldNormal = rotatedNormal;
	return output;
}

@fragment
fn fs(input: VertexOut) -> @location(0) vec4f {
	let unitNormal = normalize(input.worldNormal);
	let lightDir = normalize(vec3f(0.45, 0.75, 0.65));
	let viewDir = vec3f(0.0, 0.0, 1.0);

	// TODO 3: 面の向き unitNormal と光の向き lightDir の内積 dot をとり、0.0 以上にして diffuse を作ろう！
	let diffuse = 0.0;

	// ツヤ（ハイライト）を加えて立体的に仕上げる
	let halfVec = normalize(lightDir + viewDir);
	let specular = pow(max(dot(unitNormal, halfVec), 0.0), 28.0);
	let baseColor = vec3f(0.20, 0.72, 0.96);
	let litColor = baseColor * (0.22 + 0.78 * diffuse) + vec3f(1.0, 1.0, 1.0) * (0.45 * specular);

	return vec4f(litColor, 1.0);
}
`;

const WGSL_SOLUTION = `// ステップ2 (GPU vertex + depthTest): 解答例

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOut {
	@builtin(position) position: vec4f,
	@location(0) worldNormal: vec3f,
};

// 3Dベクトルを Y軸 → X軸 の順に回転させるヘルパー
fn rotate3D(vec: vec3f, angleX: f32, angleY: f32) -> vec3f {
	let cosY = cos(angleY);
	let sinY = sin(angleY);
	let afterY = vec3f(
		vec.x * cosY + vec.z * sinY,
		vec.y,
		-vec.x * sinY + vec.z * cosY,
	);
	let cosX = cos(angleX);
	let sinX = sin(angleX);
	return vec3f(
		afterY.x,
		afterY.y * cosX - afterY.z * sinX,
		afterY.y * sinX + afterY.z * cosX,
	);
}

@vertex
fn vs(
	@location(0) localPos: vec3f,
	@location(1) localNormal: vec3f,
) -> VertexOut {
	let cameraDistance = uniforms.params.x;
	let focalLength = uniforms.params.y;
	let angleY = uniforms.pointer.x * 0.015;
	let angleX = -uniforms.pointer.y * 0.012 + 0.45;

	let rotatedPos = rotate3D(localPos, angleX, angleY);
	let rotatedNormal = rotate3D(localNormal, angleX, angleY);

	// カメラから頂点までの奥行き depth（手前ほど小さく、奥ほど大きい）
	let depth = max(60.0, cameraDistance - rotatedPos.z);

	// 1. 中3の相似比「座標 * focalLength / depth」で画面上のピクセル位置を求める
	let projectedX = (rotatedPos.x * focalLength) / depth;
	let projectedY = (rotatedPos.y * focalLength) / depth;
	let projectedPos = vec2f(projectedX, projectedY);

	// 2. 画面の半分のサイズ halfCanvas で割って NDC (-1〜+1) に直す
	let halfCanvas = uniforms.resolution * 0.5;
	let ndcPos = projectedPos / halfCanvas;

	// 手前の面が奥の面を隠せるように、奥行きを 0.0〜1.0 に収めて渡す
	let normalizedDepth = clamp((depth - 50.0) / 700.0, 0.0, 1.0);

	var output: VertexOut;
	output.position = vec4f(ndcPos.x, ndcPos.y, normalizedDepth, 1.0);
	output.worldNormal = rotatedNormal;
	return output;
}

@fragment
fn fs(input: VertexOut) -> @location(0) vec4f {
	let unitNormal = normalize(input.worldNormal);
	let lightDir = normalize(vec3f(0.45, 0.75, 0.65));
	let viewDir = vec3f(0.0, 0.0, 1.0);

	// 3. 面の向きと光の向きの内積をとり、0.0 以上にして明るさを作る
	let diffuse = max(dot(unitNormal, lightDir), 0.0);

	// ツヤ（ハイライト）を加えて立体的に仕上げる
	let halfVec = normalize(lightDir + viewDir);
	let specular = pow(max(dot(unitNormal, halfVec), 0.0), 28.0);
	let baseColor = vec3f(0.20, 0.72, 0.96);
	let litColor = baseColor * (0.22 + 0.78 * diffuse) + vec3f(1.0, 1.0, 1.0) * (0.45 * specular);

	return vec4f(litColor, 1.0);
}
`;

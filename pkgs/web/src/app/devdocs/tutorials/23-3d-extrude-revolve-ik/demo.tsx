"use client";

import { useState } from "react";
import {
	type DraggableHandle,
	InteractiveDemo,
} from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type DemoTab = "revolve" | "ik";

type Vec3 = { x: number; y: number; z: number };

type ShadedQuad = {
	screenPts: Vec2[];
	avgDepth: number;
	brightness: number;
	hueTint: "outer" | "cap";
};

// lint-unused-ignore
export default function ThreeDFinaleDemo() {
	const [tab, setTab] = useState<DemoTab>("revolve");
	const [sweepDeg, setSweepDeg] = useState(315);
	const [tiltDeg, setTiltDeg] = useState(24);
	const [spinDeg, setSpinDeg] = useState(-28);
	const [ikIterations, setIkIterations] = useState(8);

	return (
		<div className="my-5">
			<div className="mb-2 flex gap-2">
				<button
					type="button"
					onClick={() => setTab("revolve")}
					className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
						tab === "revolve"
							? "bg-blue-600 text-white shadow-xs"
							: "border border-border bg-background text-foreground hover:bg-muted-hover"
					}`}
				>
					① 2D断面から3D回転体を作る（中1 空間図形 ＋ 中3 透視投影）
				</button>
				<button
					type="button"
					onClick={() => setTab("ik")}
					className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
						tab === "ik"
							? "bg-emerald-700 text-white shadow-xs"
							: "border border-border bg-background text-foreground hover:bg-muted-hover"
					}`}
				>
					② 3関節アームを目標へ伸ばす（逆運動学 CCD IK）
				</button>
			</div>

			{tab === "revolve" ? (
				<InteractiveDemo
					key="revolve-demo"
					title="左側の断面の点を動かして、右側の3D回転体の形を変えよう"
					hint="青い丸をドラッグして花瓶やコップの形を作ってみてね"
					width={580}
					height={360}
					onReset={() => {
						setSweepDeg(315);
						setTiltDeg(24);
						setSpinDeg(-28);
					}}
					initialHandles={REVOLVE_HANDLES}
					controls={
						<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>回転させる角度: {sweepDeg}°</span>
								<input
									type="range"
									min="60"
									max="360"
									step="15"
									value={sweepDeg}
									onChange={(event) => setSweepDeg(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>カメラの縦傾き: {tiltDeg}°</span>
								<input
									type="range"
									min="-45"
									max="55"
									step="1"
									value={tiltDeg}
									onChange={(event) => setTiltDeg(Number(event.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>横の回転角: {spinDeg}°</span>
								<input
									type="range"
									min="-180"
									max="180"
									step="3"
									value={spinDeg}
									onChange={(event) => setSpinDeg(Number(event.target.value))}
								/>
							</label>
						</div>
					}
					draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
						drawRevolveScene(helpers, handles, sweepDeg, tiltDeg, spinDeg);
					}}
					footer={() => (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>
								左側: 回転軸（点線）と2D断面 ／ 右側: 相似比{" "}
								<code className="rounded bg-muted px-1">
									focalLength ÷ depth
								</code>{" "}
								で透視投影した3D回転体
							</span>
							<span className="text-muted-foreground">
								360°未満にすると切り口の断面が見えます！
							</span>
						</div>
					)}
				/>
			) : (
				<InteractiveDemo
					key="ik-demo"
					title="赤い目標ボールを動かして、3つの関節が手を伸ばす様子を見よう"
					hint="赤い『目標』の丸を好きな場所へドラッグしてみてね"
					width={580}
					height={360}
					onReset={() => {
						setIkIterations(8);
					}}
					initialHandles={IK_HANDLES}
					controls={
						<div className="rounded-lg border border-border bg-background p-3 text-xs">
							<label className="flex max-w-xs flex-col gap-1">
								<span>手首→ひじ→肩の調整ループ回数: {ikIterations} 回</span>
								<input
									type="range"
									min="1"
									max="12"
									step="1"
									value={ikIterations}
									onChange={(event) =>
										setIkIterations(Number(event.target.value))
									}
								/>
							</label>
						</div>
					}
					draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
						drawIkScene(
							helpers,
							handles.target ?? { x: 115, y: 75 },
							ikIterations,
						);
					}}
					footer={(handles) => {
						const target = handles.target ?? { x: 115, y: 75 };
						const chain = runDemoCcdIk(target, ikIterations);
						const tip = chain[chain.length - 1];
						const gap = Math.hypot(tip.x - target.x, tip.y - target.y);
						return (
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span>
									指先から目標までの残り距離:{" "}
									<strong className="font-mono text-emerald-800 dark:text-emerald-300">
										{gap.toFixed(1)} px
									</strong>
								</span>
								<span className="text-muted-foreground">
									腕の合計の長さ（240
									px）より遠くへ引っ張ると、目標へ向かってピンと伸びます
								</span>
							</div>
						);
					}}
				/>
			)}
		</div>
	);
}

const PROFILE_AXIS_X = -195;
const PREVIEW_CENTER_X = 95;

const REVOLVE_HANDLES: DraggableHandle[] = [
	{ id: "r0", x: -150, y: -95, label: "底", color: "#3b82f6" },
	{ id: "r1", x: -115, y: -30, label: "胴", color: "#3b82f6" },
	{ id: "r2", x: -158, y: 38, label: "首", color: "#3b82f6" },
	{ id: "r3", x: -125, y: 98, label: "口", color: "#3b82f6" },
];

const IK_HANDLES: DraggableHandle[] = [
	{ id: "target", x: 115, y: 75, label: "目標", color: "#ef4444" },
];

const ARM_BASE: Vec2 = { x: -125, y: -45 };
const ARM_LENGTHS = [95, 80, 65];

function rotateAroundXAndY(
	point: Vec3,
	tiltRad: number,
	spinRad: number,
): Vec3 {
	const cosSpin = Math.cos(spinRad);
	const sinSpin = Math.sin(spinRad);
	const spunX = point.x * cosSpin + point.z * sinSpin;
	const spunY = point.y;
	const spunZ = -point.x * sinSpin + point.z * cosSpin;

	const cosTilt = Math.cos(tiltRad);
	const sinTilt = Math.sin(tiltRad);
	return {
		x: spunX,
		y: spunY * cosTilt - spunZ * sinTilt,
		z: spunY * sinTilt + spunZ * cosTilt,
	};
}

function projectPoint3D(point: Vec3): { pos: Vec2; depth: number } {
	const cameraDistance = 360;
	const focalLength = 310;
	const depth = Math.max(80, cameraDistance - point.z);
	return {
		pos: {
			x: PREVIEW_CENTER_X + (point.x * focalLength) / depth,
			y: (point.y * focalLength) / depth,
		},
		depth,
	};
}

function drawRevolveScene(
	helpers: CanvasHelpers,
	handles: Record<string, Vec2>,
	sweepDeg: number,
	tiltDeg: number,
	spinDeg: number,
) {
	// Divider between 2D profile editor (left) and 3D viewport (right)
	helpers.drawLine(
		{ x: -65, y: -175 },
		{ x: -65, y: 175 },
		{ color: "rgb(148 163 184 / 0.25)", width: 1 },
	);
	helpers.drawText({ x: -175, y: 156 }, "2D 断面（横幅＝半径）", {
		anchor: "center",
		color: "#93c5fd",
	});
	helpers.drawText({ x: PREVIEW_CENTER_X, y: 156 }, "3D 回転体（透視投影）", {
		anchor: "center",
		color: "#6ee7b7",
	});

	// Draw vertical revolution axis on left side
	helpers.drawLine(
		{ x: PROFILE_AXIS_X, y: -135 },
		{ x: PROFILE_AXIS_X, y: 135 },
		{ color: "#f59e0b", width: 1.8, dash: [5, 4] },
	);
	helpers.drawText({ x: PROFILE_AXIS_X, y: -150 }, "回転軸", {
		anchor: "center",
		color: "#fbbf24",
		size: 11,
	});

	const rawProfile = REVOLVE_HANDLES.map((handle) => {
		const current = handles[handle.id] ?? { x: handle.x, y: handle.y };
		return {
			x: Math.max(PROFILE_AXIS_X + 8, Math.min(-80, current.x)),
			y: Math.max(-125, Math.min(125, current.y)),
		};
	});

	// Subdivide profile smoothly for nicer vase silhouette
	const denseProfile: { radius: number; heightY: number }[] = [];
	const subSteps = 4;
	for (
		let segmentIndex = 0;
		segmentIndex < rawProfile.length - 1;
		segmentIndex++
	) {
		const startPoint = rawProfile[segmentIndex];
		const endPoint = rawProfile[segmentIndex + 1];
		const count =
			segmentIndex === rawProfile.length - 2 ? subSteps : subSteps - 1;
		for (let sub = 0; sub <= count; sub++) {
			const ratio = sub / subSteps;
			const smoothRatio = ratio * ratio * (3 - 2 * ratio);
			const interpX = startPoint.x + (endPoint.x - startPoint.x) * smoothRatio;
			const interpY = startPoint.y + (endPoint.y - startPoint.y) * ratio;
			denseProfile.push({
				radius: Math.max(4, interpX - PROFILE_AXIS_X),
				heightY: interpY,
			});
		}
	}

	// Draw 2D closed profile region on the left
	const profilePolygon: Vec2[] = [
		{ x: PROFILE_AXIS_X, y: denseProfile[0].heightY },
		...denseProfile.map((node) => ({
			x: PROFILE_AXIS_X + node.radius,
			y: node.heightY,
		})),
		{
			x: PROFILE_AXIS_X,
			y: denseProfile[denseProfile.length - 1].heightY,
		},
	];
	helpers.drawPath(profilePolygon, {
		closed: true,
		color: "#60a5fa",
		fill: "rgb(59 130 246 / 0.18)",
		width: 2.2,
	});

	// Build 3D revolved quads and sort back-to-front
	const angularSteps = Math.max(8, Math.round((sweepDeg / 360) * 28));
	const sweepRad = (sweepDeg * Math.PI) / 180;
	const tiltRad = (tiltDeg * Math.PI) / 180;
	const spinRad = (spinDeg * Math.PI) / 180;
	const lightDir = normalizeVec3({ x: 0.45, y: 0.72, z: 0.55 });

	const quads: ShadedQuad[] = [];

	for (let stepA = 0; stepA < angularSteps; stepA++) {
		const theta0 = (sweepRad * stepA) / angularSteps;
		const theta1 = (sweepRad * (stepA + 1)) / angularSteps;
		const cos0 = Math.cos(theta0);
		const sin0 = Math.sin(theta0);
		const cos1 = Math.cos(theta1);
		const sin1 = Math.sin(theta1);

		for (let ringIdx = 0; ringIdx < denseProfile.length - 1; ringIdx++) {
			const node0 = denseProfile[ringIdx];
			const node1 = denseProfile[ringIdx + 1];

			const cornersWorld: Vec3[] = [
				{ x: node0.radius * cos0, y: node0.heightY, z: node0.radius * sin0 },
				{ x: node0.radius * cos1, y: node0.heightY, z: node0.radius * sin1 },
				{ x: node1.radius * cos1, y: node1.heightY, z: node1.radius * sin1 },
				{ x: node1.radius * cos0, y: node1.heightY, z: node1.radius * sin0 },
			];

			const rotated = cornersWorld.map((corner) =>
				rotateAroundXAndY(corner, tiltRad, spinRad),
			);
			const projected = rotated.map(projectPoint3D);

			const edgeU = subtractVec3(rotated[1], rotated[0]);
			const edgeV = subtractVec3(rotated[3], rotated[0]);
			const rawNormal = crossVec3(edgeV, edgeU);
			const normal = normalizeVec3(rawNormal);
			const lambert = Math.abs(
				normal.x * lightDir.x + normal.y * lightDir.y + normal.z * lightDir.z,
			);
			const avgDepth =
				(projected[0].depth +
					projected[1].depth +
					projected[2].depth +
					projected[3].depth) *
				0.25;

			quads.push({
				screenPts: projected.map((item) => item.pos),
				avgDepth,
				brightness: 0.25 + 0.75 * lambert,
				hueTint: "outer",
			});
		}
	}

	// Add cut-face end caps when sweepDeg < 360 so the 2D cross-section is clearly visible
	if (sweepDeg < 360) {
		for (const capTheta of [0, sweepRad]) {
			const cosTheta = Math.cos(capTheta);
			const sinTheta = Math.sin(capTheta);
			for (let ringIdx = 0; ringIdx < denseProfile.length - 1; ringIdx++) {
				const node0 = denseProfile[ringIdx];
				const node1 = denseProfile[ringIdx + 1];
				const capQuadWorld: Vec3[] = [
					{ x: 0, y: node0.heightY, z: 0 },
					{
						x: node0.radius * cosTheta,
						y: node0.heightY,
						z: node0.radius * sinTheta,
					},
					{
						x: node1.radius * cosTheta,
						y: node1.heightY,
						z: node1.radius * sinTheta,
					},
					{ x: 0, y: node1.heightY, z: 0 },
				];
				const rotated = capQuadWorld.map((corner) =>
					rotateAroundXAndY(corner, tiltRad, spinRad),
				);
				const projected = rotated.map(projectPoint3D);
				const avgDepth =
					(projected[0].depth +
						projected[1].depth +
						projected[2].depth +
						projected[3].depth) *
					0.25;
				quads.push({
					screenPts: projected.map((item) => item.pos),
					avgDepth,
					brightness: 0.85,
					hueTint: "cap",
				});
			}
		}
	}

	quads.sort((quadA, quadB) => quadB.avgDepth - quadA.avgDepth);

	const { ctx } = helpers;
	ctx.save();
	for (const quad of quads) {
		const screenPoints = quad.screenPts.map((corner) =>
			helpers.worldToScreen(corner),
		);
		const shade = quad.brightness;
		const red = Math.round((quad.hueTint === "cap" ? 245 : 56) * shade + 18);
		const green = Math.round((quad.hueTint === "cap" ? 168 : 189) * shade + 22);
		const blue = Math.round((quad.hueTint === "cap" ? 85 : 248) * shade + 30);

		ctx.fillStyle = `rgb(${red} ${green} ${blue})`;
		ctx.strokeStyle =
			quad.hueTint === "cap"
				? "rgb(254 243 199 / 0.35)"
				: "rgb(255 255 255 / 0.14)";
		ctx.lineWidth = 0.7;
		ctx.beginPath();
		ctx.moveTo(screenPoints[0].x, screenPoints[0].y);
		ctx.lineTo(screenPoints[1].x, screenPoints[1].y);
		ctx.lineTo(screenPoints[2].x, screenPoints[2].y);
		ctx.lineTo(screenPoints[3].x, screenPoints[3].y);
		ctx.closePath();
		ctx.fill();
		ctx.stroke();
	}
	ctx.restore();
}

function subtractVec3(vecA: Vec3, vecB: Vec3): Vec3 {
	return { x: vecA.x - vecB.x, y: vecA.y - vecB.y, z: vecA.z - vecB.z };
}

function crossVec3(vecA: Vec3, vecB: Vec3): Vec3 {
	return {
		x: vecA.y * vecB.z - vecA.z * vecB.y,
		y: vecA.z * vecB.x - vecA.x * vecB.z,
		z: vecA.x * vecB.y - vecA.y * vecB.x,
	};
}

function normalizeVec3(vec: Vec3): Vec3 {
	const len = Math.hypot(vec.x, vec.y, vec.z) || 1;
	return { x: vec.x / len, y: vec.y / len, z: vec.z / len };
}

function forwardArmPositions(localAngles: number[]): Vec2[] {
	const positions: Vec2[] = [{ ...ARM_BASE }];
	let cumulativeAngle = 0;
	for (let boneIdx = 0; boneIdx < ARM_LENGTHS.length; boneIdx++) {
		cumulativeAngle += localAngles[boneIdx];
		const prev = positions[boneIdx];
		positions.push({
			x: prev.x + ARM_LENGTHS[boneIdx] * Math.cos(cumulativeAngle),
			y: prev.y + ARM_LENGTHS[boneIdx] * Math.sin(cumulativeAngle),
		});
	}
	return positions;
}

function runDemoCcdIk(target: Vec2, iterations: number): Vec2[] {
	const localAngles = [0.7, -0.45, -0.35];
	for (let step = 0; step < iterations; step++) {
		for (let jointIdx = ARM_LENGTHS.length - 1; jointIdx >= 0; jointIdx--) {
			const positions = forwardArmPositions(localAngles);
			const jointPos = positions[jointIdx];
			const tipPos = positions[ARM_LENGTHS.length];
			const angleToTip = Math.atan2(
				tipPos.y - jointPos.y,
				tipPos.x - jointPos.x,
			);
			const angleToTarget = Math.atan2(
				target.y - jointPos.y,
				target.x - jointPos.x,
			);
			let delta = angleToTarget - angleToTip;
			while (delta > Math.PI) delta -= Math.PI * 2;
			while (delta < -Math.PI) delta += Math.PI * 2;
			localAngles[jointIdx] += delta;
		}
	}
	return forwardArmPositions(localAngles);
}

function drawIkScene(helpers: CanvasHelpers, target: Vec2, iterations: number) {
	helpers.drawAxes({ gridSize: 50 });

	const totalReach = ARM_LENGTHS.reduce((sum, len) => sum + len, 0);
	helpers.drawCircle(ARM_BASE, totalReach, {
		color: "rgb(148 163 184 / 0.28)",
		dash: [6, 5],
		width: 1.5,
	});

	const joints = runDemoCcdIk(target, iterations);
	const boneColors = ["#3b82f6", "#10b981", "#f59e0b"];
	const jointLabels = ["肩 (根元)", "ひじ", "手首", "指先"];

	for (let boneIdx = 0; boneIdx < ARM_LENGTHS.length; boneIdx++) {
		helpers.drawLine(joints[boneIdx], joints[boneIdx + 1], {
			color: boneColors[boneIdx],
			width: 9 - boneIdx * 1.5,
		});
	}

	for (let idx = 0; idx < joints.length; idx++) {
		helpers.drawPoint(joints[idx], {
			color: idx === joints.length - 1 ? "#fde047" : "#f8fafc",
			radius: idx === 0 ? 7 : 5.5,
			label: jointLabels[idx],
		});
	}
}

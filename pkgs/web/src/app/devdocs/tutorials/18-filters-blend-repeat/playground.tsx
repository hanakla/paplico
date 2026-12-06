"use client";

import { useMemo, useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type CpuCurve = {
	start: Vec2;
	control1: Vec2;
	control2: Vec2;
	end: Vec2;
};

type ShowcaseItem = {
	title: string;
	amount: number;
	offsetX: number;
	original: CpuCurve[];
	student: CpuCurve[];
	passed: boolean;
};

type CpuResult = {
	items: ShowcaseItem[];
};

// lint-unused-ignore
export default function Playground() {
	const [repeatCount, setRepeatCount] = useState(12);
	const [ringRadius, setRingRadius] = useState(96);
	const [sizeGrow, setSizeGrow] = useState(0.55);

	const instanceSlots = useMemo(() => {
		const slots = new Float32Array(repeatCount);
		for (let index = 0; index < repeatCount; index++) {
			slots[index] = index;
		}
		return slots;
	}, [repeatCount]);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）のパンク・膨張は、ベジェ曲線のアンカーとハンドルを書き換えて新しい曲線データを作る処理です。一方、ステップ2の「同じ図形を角度・大きさ・色を変えながら12個〜20個並べる処理」では、CPU から花びら1枚分の頂点データだけを送り、GPU の @vertex シェーダーが @builtin(instance_index)（何番目のコピーか）を使って円周上にいっせいにスタンプ配置します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="18-filters-blend-repeat-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					editorHeight={530}
					render={(rawResult, helpers) => {
						const data = rawResult as CpuResult | null;
						if (!data) return;

						let allPassed = true;
						for (const item of data.items) {
							if (!item.passed) allPassed = false;
							drawShowcaseShape(helpers, item);
						}

						helpers.drawText(
							{ x: 0, y: helpers.height / 2 - 18 },
							allPassed
								? "合格！1つの式で「キラキラの星」と「ぷっくりお花」の両方が完成しました！"
								: "TODO 1〜4 を順番に埋めて、左を星形・右をお花形に変身させよう",
							{
								anchor: "center",
								color: allPassed ? "#2a9d8f" : "rgb(175 175 185)",
							},
						);
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="18-filters-blend-repeat-gpu"
					mode="vertex"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					editorHeight={500}
					vertices={SINGLE_PETAL_VERTICES}
					vertexFormats={["float32x2"]}
					instances={instanceSlots}
					instanceFormats={["float32"]}
					uniformParams={[repeatCount, ringRadius, sizeGrow, 0]}
					resultLabel="1枚分の花びら頂点データから、GPU が instance_index で円周上に一斉配置！"
					controls={
						<div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>並べる個数 (u.params.x): {repeatCount} 個</span>
								<input
									type="range"
									min="4"
									max="20"
									step="1"
									value={repeatCount}
									onChange={(event) =>
										setRepeatCount(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>円の半径 (u.params.y): {ringRadius} px</span>
								<input
									type="range"
									min="40"
									max="125"
									step="5"
									value={ringRadius}
									onChange={(event) =>
										setRingRadius(Number(event.target.value))
									}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>大きさの変化幅 (u.params.z): {sizeGrow.toFixed(2)}</span>
								<input
									type="range"
									min="0"
									max="1"
									step="0.05"
									value={sizeGrow}
									onChange={(event) => setSizeGrow(Number(event.target.value))}
								/>
							</label>
						</div>
					}
				/>
			}
		/>
	);
}

function drawShowcaseShape(helpers: CanvasHelpers, item: ShowcaseItem): void {
	const shift = (point: Vec2): Vec2 => ({
		x: point.x + item.offsetX,
		y: point.y - 6,
	});

	// Draw original pentagon outline faintly
	const origLoop = item.original.map((seg) => shift(seg.start));
	helpers.drawPath(origLoop, {
		closed: true,
		color: "rgb(145 145 160 / 0.3)",
		width: 1.3,
	});

	if (item.student.length > 0) {
		const context = helpers.ctx;
		context.save();
		context.beginPath();
		const firstStart = helpers.worldToScreen(shift(item.student[0].start));
		context.moveTo(firstStart.x, firstStart.y);
		for (const seg of item.student) {
			const cp1 = helpers.worldToScreen(shift(seg.control1));
			const cp2 = helpers.worldToScreen(shift(seg.control2));
			const end = helpers.worldToScreen(shift(seg.end));
			context.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, end.x, end.y);
		}
		context.closePath();
		context.fillStyle = item.passed
			? "rgb(42 157 143 / 0.25)"
			: "rgb(244 162 97 / 0.20)";
		context.fill();
		context.strokeStyle = item.passed ? "#2a9d8f" : "#f4a261";
		context.lineWidth = 2.6;
		context.stroke();
		context.restore();
	}

	helpers.drawPoint(shift({ x: 0, y: 0 }), {
		color: "#3a86ff",
		radius: 3.5,
	});

	helpers.drawText(
		{ x: item.offsetX, y: -118 },
		`${item.passed ? "✓" : "…"} ${item.title}`,
		{
			anchor: "center",
			color: item.passed ? "#2a9d8f" : "rgb(175 175 185)",
			size: 12,
		},
	);
	helpers.drawText({ x: item.offsetX, y: -136 }, `amount = ${item.amount}`, {
		anchor: "center",
		color: "rgb(145 145 160)",
		size: 11,
	});
}

function buildSinglePetalTriangles(): Float32Array {
	const steps = 20;
	const halfLength = 34;
	const halfWidth = 15;
	const ring: Array<[number, number]> = [];
	for (let index = 0; index < steps; index++) {
		const angle = (Math.PI * 2 * index) / steps;
		// Pointed tip along +X so angle = 0 naturally points outward along +X
		const taper = 0.62 + 0.38 * Math.cos(angle);
		const localX = Math.cos(angle) * halfLength;
		const localY = Math.sin(angle) * halfWidth * taper;
		ring.push([localX, localY]);
	}
	const triangles: number[] = [];
	for (let index = 0; index < ring.length; index++) {
		const [ax, ay] = ring[index];
		const [bx, by] = ring[(index + 1) % ring.length];
		triangles.push(0, 0, ax, ay, bx, by);
	}
	return new Float32Array(triangles);
}

const SINGLE_PETAL_VERTICES = buildSinglePetalTriangles();

const CPU_STARTER = `// ステップ1 (CPU): 重心（平均）を使って、多角形を星形やお花形に変身させよう！

type Point2D = { x: number; y: number };

export type CubicCurve = {
	start: Point2D;
	control1: Point2D;
	control2: Point2D;
	end: Point2D;
};

function lerpPoint(
	fromPoint: Point2D,
	toPoint: Point2D,
	ratio: number,
): Point2D {
	// TODO 1: fromPoint から toPoint へ ratio の割合だけ進んだ x と y を計算しよう
	const nextX = fromPoint.x;
	const nextY = fromPoint.y;
	return { x: nextX, y: nextY };
}

export function applyPuckerBloat(
	segments: CubicCurve[],
	amount: number,
): CubicCurve[] {
	if (segments.length === 0) return [];

	// TODO 2: すべての segment.start の x と y を足し合わせ、重心 centerPoint を作ろう
	let sumX = 0;
	let sumY = 0;
	for (const segment of segments) {
		sumX += 0;
		sumY += 0;
	}
	const centerPoint: Point2D = {
		x: sumX / segments.length,
		y: sumY / segments.length,
	};

	const deformedSegments: CubicCurve[] = [];
	for (const segment of segments) {
		// TODO 3: カド（start と end）を lerpPoint で centerPoint へ amount だけ動かそう
		const newStart = segment.start;
		const newEnd = segment.end;

		// TODO 4: ハンドル（control1 と control2）は逆向きの -amount で動かそう
		const newControl1 = segment.control1;
		const newControl2 = segment.control2;

		deformedSegments.push({
			start: newStart,
			control1: newControl1,
			control2: newControl2,
			end: newEnd,
		});
	}

	return deformedSegments;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point2D = { x: number; y: number };

export type CubicCurve = {
	start: Point2D;
	control1: Point2D;
	control2: Point2D;
	end: Point2D;
};

function lerpPoint(
	fromPoint: Point2D,
	toPoint: Point2D,
	ratio: number,
): Point2D {
	// TODO 1: fromPoint から toPoint へ ratio の割合だけ進んだ x と y を計算しよう
	const nextX = fromPoint.x + (toPoint.x - fromPoint.x) * ratio;
	const nextY = fromPoint.y + (toPoint.y - fromPoint.y) * ratio;
	return { x: nextX, y: nextY };
}

export function applyPuckerBloat(
	segments: CubicCurve[],
	amount: number,
): CubicCurve[] {
	if (segments.length === 0) return [];

	// TODO 2: すべての segment.start の x と y を足し合わせ、重心 centerPoint を作ろう
	let sumX = 0;
	let sumY = 0;
	for (const segment of segments) {
		sumX += segment.start.x;
		sumY += segment.start.y;
	}
	const centerPoint: Point2D = {
		x: sumX / segments.length,
		y: sumY / segments.length,
	};

	const deformedSegments: CubicCurve[] = [];
	for (const segment of segments) {
		// TODO 3: カド（start と end）を lerpPoint で centerPoint へ amount だけ動かそう
		const newStart = lerpPoint(segment.start, centerPoint, amount);
		const newEnd = lerpPoint(segment.end, centerPoint, amount);

		// TODO 4: ハンドル（control1 と control2）は逆向きの -amount で動かそう
		const newControl1 = lerpPoint(segment.control1, centerPoint, -amount);
		const newControl2 = lerpPoint(segment.control2, centerPoint, -amount);

		deformedSegments.push({
			start: newStart,
			control1: newControl1,
			control2: newControl2,
			end: newEnd,
		});
	}

	return deformedSegments;
}
`;

const CPU_HARNESS = `
function lerpRef(fromPoint, toPoint, ratio) {
	return {
		x: fromPoint.x + (toPoint.x - fromPoint.x) * ratio,
		y: fromPoint.y + (toPoint.y - fromPoint.y) * ratio,
	};
}

function makeRegularPolygon(sides, radius) {
	const verts = [];
	for (let i = 0; i < sides; i++) {
		const angle = (Math.PI * 2 * i) / sides + Math.PI / 2;
		verts.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
	}
	const curves = [];
	for (let i = 0; i < sides; i++) {
		const start = verts[i];
		const end = verts[(i + 1) % sides];
		curves.push({
			start,
			control1: lerpRef(start, end, 1 / 3),
			control2: lerpRef(start, end, 2 / 3),
			end,
		});
	}
	return curves;
}

function referencePuckerBloat(segments, amount) {
	let sumX = 0;
	let sumY = 0;
	for (const seg of segments) {
		sumX += seg.start.x;
		sumY += seg.start.y;
	}
	const center = { x: sumX / segments.length, y: sumY / segments.length };
	return segments.map((seg) => ({
		start: lerpRef(seg.start, center, amount),
		control1: lerpRef(seg.control1, center, -amount),
		control2: lerpRef(seg.control2, center, -amount),
		end: lerpRef(seg.end, center, amount),
	}));
}

function matchesReference(student, expected) {
	if (!Array.isArray(student) || student.length !== expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		const s = student[i];
		const e = expected[i];
		if (!s || !s.start || !s.control1 || !s.control2 || !s.end) return false;
		const keys = ["start", "control1", "control2", "end"];
		for (const key of keys) {
			if (Math.hypot(s[key].x - e[key].x, s[key].y - e[key].y) > 0.5) {
				return false;
			}
		}
	}
	return true;
}

self.onmessage = () => {
	try {
		if (typeof applyPuckerBloat !== "function") {
			self.postMessage({ ok: false, error: "applyPuckerBloat 関数を export してね" });
			return;
		}
		const basePentagon = makeRegularPolygon(5, 62);
		const configs = [
			{ title: "パンク（星形）", amount: -0.6, offsetX: -125 },
			{ title: "膨張（お花形）", amount: 0.65, offsetX: 125 },
		];
		const items = configs.map((cfg) => {
			const student = applyPuckerBloat(basePentagon, cfg.amount) || [];
			const expected = referencePuckerBloat(basePentagon, cfg.amount);
			return {
				title: cfg.title,
				amount: cfg.amount,
				offsetX: cfg.offsetX,
				original: basePentagon,
				student,
				passed: matchesReference(student, expected),
			};
		});
		self.postMessage({ ok: true, result: { items } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 1枚分の花びら頂点データと instance_index で、円周上に一斉配置しよう！
// u.params.x : 並べる個数 totalCount
// u.params.y : 円の半径 ringRadius
// u.params.z : 大きさの変化幅 sizeGrow

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) orderRatio: f32,
};

@vertex
fn vs(
	@location(0) petalPoint: vec2f,
	@location(1) instanceSlot: f32,
	@builtin(instance_index) instanceIndex: u32,
) -> VsOut {
	let totalCount = u.params.x;
	let ringRadius = u.params.y;
	let sizeGrow = u.params.z;
	let orderRatio = (f32(instanceIndex) + instanceSlot * 0.0) / totalCount;

	// TODO 1: 1周（6.2831853 ラジアン ＝ 2π）に orderRatio をかけて回転角 angle を求めよう
	let angle = 0.0;

	// TODO 2: scaledPoint を cosAngle と sinAngle で回転させた rotatedPoint を計算しよう
	let scale = 0.65 + sizeGrow * orderRatio;
	let scaledPoint = petalPoint * scale;
	let cosAngle = cos(angle);
	let sinAngle = sin(angle);
	let rotatedPoint = vec2f(
		scaledPoint.x,
		scaledPoint.y,
	);

	// TODO 3: 円周上の中心位置 ringOffset = vec2f(cosAngle, sinAngle) * ringRadius を作ろう
	let ringOffset = vec2f(0.0, 0.0);
	let worldPoint = rotatedPoint + ringOffset;

	// TODO 4: worldPoint を画面の半分のサイズ halfScreen で割って NDC に直そう
	let halfScreen = u.resolution * 0.5;
	let ndcPosition = rotatedPoint / halfScreen;

	var output: VsOut;
	output.position = vec4f(ndcPosition, 0.0, 1.0);
	output.orderRatio = orderRatio;
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let startColor = vec3f(0.23, 0.58, 1.0);
	let endColor = vec3f(0.96, 0.36, 0.62);
	let blendedColor = mix(startColor, endColor, input.orderRatio);
	return vec4f(blendedColor, 0.88);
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
	@location(0) orderRatio: f32,
};

@vertex
fn vs(
	@location(0) petalPoint: vec2f,
	@location(1) instanceSlot: f32,
	@builtin(instance_index) instanceIndex: u32,
) -> VsOut {
	let totalCount = u.params.x;
	let ringRadius = u.params.y;
	let sizeGrow = u.params.z;
	let orderRatio = (f32(instanceIndex) + instanceSlot * 0.0) / totalCount;

	// TODO 1: 1周（6.2831853 ラジアン ＝ 2π）に orderRatio をかけて回転角 angle を求めよう
	let angle = 6.2831853 * orderRatio;

	// TODO 2: scaledPoint を cosAngle と sinAngle で回転させた rotatedPoint を計算しよう
	let scale = 0.65 + sizeGrow * orderRatio;
	let scaledPoint = petalPoint * scale;
	let cosAngle = cos(angle);
	let sinAngle = sin(angle);
	let rotatedPoint = vec2f(
		scaledPoint.x * cosAngle - scaledPoint.y * sinAngle,
		scaledPoint.x * sinAngle + scaledPoint.y * cosAngle,
	);

	// TODO 3: 円周上の中心位置 ringOffset = vec2f(cosAngle, sinAngle) * ringRadius を作ろう
	let ringOffset = vec2f(cosAngle, sinAngle) * ringRadius;
	let worldPoint = rotatedPoint + ringOffset;

	// TODO 4: worldPoint を画面の半分のサイズ halfScreen で割って NDC に直そう
	let halfScreen = u.resolution * 0.5;
	let ndcPosition = worldPoint / halfScreen;

	var output: VsOut;
	output.position = vec4f(ndcPosition, 0.0, 1.0);
	output.orderRatio = orderRatio;
	return output;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let startColor = vec3f(0.23, 0.58, 1.0);
	let endColor = vec3f(0.96, 0.36, 0.62);
	let blendedColor = mix(startColor, endColor, input.orderRatio);
	return vec4f(blendedColor, 0.88);
}
`;

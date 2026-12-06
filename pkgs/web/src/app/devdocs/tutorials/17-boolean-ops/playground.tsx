"use client";

import { useState } from "react";
import { AlgorithmRunner } from "../_components/AlgorithmRunner";
import { DualCodingSection } from "../_components/DualCodingSection";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";
import { WgslRunner } from "../_components/WgslRunner";

type BooleanPanelResult = {
	mode: "union" | "difference" | "intersection" | "xor";
	label: string;
	polygonA: Vec2[];
	polygonB: Vec2[];
	selectedPieces: Array<{ start: Vec2; end: Vec2 }>;
	loops: Vec2[][];
	passed: boolean;
};

type CpuResult = {
	panels: BooleanPanelResult[];
};

// lint-unused-ignore
export default function Playground() {
	const [gpuMode, setGpuMode] = useState<0 | 1 | 2 | 3>(0);
	const [circleRadius, setCircleRadius] = useState(66);

	return (
		<DualCodingSection
			bridgeSummary="CPU（ステップ1）では、交点で切り分けたベクターの輪郭ピースを選び出してつなぎ、あとからカドを編集できる1つのパスデータを作ります。一方、GPU（ステップ2）ではパスを組み立てる代わりに、各ピクセルから2つの図形のフチまでの「符号つき距離（内側がマイナス、外側がプラス）」を求め、min や max を1回計算するだけで何十万ピクセルをいっせいにブーリアン描画します。"
			cpuContent={
				<AlgorithmRunner
					storageKey="17-boolean-ops-cpu"
					starter={CPU_STARTER}
					solution={CPU_SOLUTION}
					harness={CPU_HARNESS}
					width={500}
					height={360}
					editorHeight={520}
					render={(rawResult, helpers) => {
						const data = rawResult as CpuResult | null;
						if (!data) return;

						const centers: Vec2[] = [
							{ x: -122, y: 82 },
							{ x: 122, y: 82 },
							{ x: -122, y: -88 },
							{ x: 122, y: -88 },
						];

						helpers.drawLine(
							{ x: 0, y: -helpers.height / 2 },
							{ x: 0, y: helpers.height / 2 },
							{ color: "rgb(127 127 127 / 0.25)", width: 1 },
						);
						helpers.drawLine(
							{ x: -helpers.width / 2, y: -4 },
							{ x: helpers.width / 2, y: -4 },
							{ color: "rgb(127 127 127 / 0.25)", width: 1 },
						);

						data.panels.forEach((panel, index) => {
							const offset = centers[index];
							drawPanel(helpers, panel, offset);
						});
					}}
				/>
			}
			gpuContent={
				<WgslRunner
					storageKey="17-boolean-ops-gpu"
					mode="fragment"
					starter={WGSL_STARTER}
					solution={WGSL_SOLUTION}
					width={500}
					height={360}
					editorHeight={500}
					uniformParams={[gpuMode, circleRadius, 0, 0]}
					initialPointer={{ x: 42, y: 12 }}
					resultLabel="キャンバス上でマウスを動かすと、円 B が動いてリアルタイムに合体・型抜きされるよ！"
					controls={
						<div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/55 p-3 text-xs">
							<div className="flex flex-wrap gap-1.5">
								{(
									[
										[0, "0: Union（合体）"],
										[1, "1: Difference（型抜き）"],
										[2, "2: Intersection（共通部分）"],
										[3, "3: XOR（重なり抜き）"],
									] as const
								).map(([modeValue, label]) => (
									<button
										key={modeValue}
										type="button"
										onClick={() => setGpuMode(modeValue)}
										className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
											gpuMode === modeValue
												? "bg-emerald-700 text-white shadow-xs"
												: "border border-border bg-background text-foreground hover:bg-muted-hover"
										}`}
									>
										{label}
									</button>
								))}
							</div>
							<label className="flex flex-col gap-1">
								<span>
									マウスで動く円の半径 (u.params.y): {circleRadius} px
								</span>
								<input
									type="range"
									min="32"
									max="105"
									step="2"
									value={circleRadius}
									onChange={(event) =>
										setCircleRadius(Number(event.target.value))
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

function shiftPoint(point: Vec2, offset: Vec2): Vec2 {
	return { x: point.x + offset.x, y: point.y + offset.y };
}

function drawPanel(
	helpers: CanvasHelpers,
	panel: BooleanPanelResult,
	offset: Vec2,
): void {
	const shiftedA = panel.polygonA.map((point) => shiftPoint(point, offset));
	const shiftedB = panel.polygonB.map((point) => shiftPoint(point, offset));

	helpers.drawPath(shiftedA, {
		closed: true,
		color: "rgb(58 134 255 / 0.25)",
		width: 1.2,
	});
	helpers.drawPath(shiftedB, {
		closed: true,
		color: "rgb(224 69 123 / 0.25)",
		width: 1.2,
	});

	if (panel.loops.length > 0) {
		const context = helpers.ctx;
		context.save();
		context.fillStyle = panel.passed
			? "rgb(42 157 143 / 0.28)"
			: "rgb(224 69 123 / 0.18)";
		context.beginPath();
		for (const loop of panel.loops) {
			const firstScreen = helpers.worldToScreen(shiftPoint(loop[0], offset));
			context.moveTo(firstScreen.x, firstScreen.y);
			for (let idx = 1; idx < loop.length; idx++) {
				const screenPt = helpers.worldToScreen(shiftPoint(loop[idx], offset));
				context.lineTo(screenPt.x, screenPt.y);
			}
			context.closePath();
		}
		context.fill("nonzero");
		context.restore();
	}

	for (const piece of panel.selectedPieces) {
		helpers.drawLine(
			shiftPoint(piece.start, offset),
			shiftPoint(piece.end, offset),
			{
				color: panel.passed ? "#2a9d8f" : "#f4a261",
				width: 2.6,
			},
		);
	}

	const statusMark = panel.passed ? "✓" : "…";
	helpers.drawText(
		{ x: offset.x, y: offset.y + 68 },
		`${statusMark} ${panel.label}`,
		{
			anchor: "center",
			color: panel.passed ? "#2a9d8f" : "rgb(170 170 180)",
			size: 12,
		},
	);
}

const CPU_STARTER = `// ステップ1 (CPU): 交点で切り分けた辺リストから、残す辺を選ぼう！

type Point2D = { x: number; y: number };

export type SplitPiece = {
	start: Point2D;
	end: Point2D;
	fromShape: "A" | "B";
	insideOther: boolean;
};

export type BooleanMode = "union" | "difference" | "intersection" | "xor";

function reversePiece(piece: SplitPiece): SplitPiece {
	return {
		...piece,
		start: piece.end,
		end: piece.start,
	};
}

export function selectBooleanPieces(
	pieces: SplitPiece[],
	operation: BooleanMode,
): SplitPiece[] {
	const selectedPieces: SplitPiece[] = [];

	for (const piece of pieces) {
		if (operation === "union") {
			// TODO 1: 合体（union）では、相手の外側（!piece.insideOther）にある辺を追加しよう
		} else if (operation === "intersection") {
			// TODO 2: 共通部分（intersection）では、相手の内側（piece.insideOther）にある辺を追加しよう
		} else if (operation === "difference") {
			// TODO 3: 型抜き（difference: A − B）では、
			//   ・図形Aの辺（piece.fromShape === "A"）で相手の外側ならそのまま追加しよう
			//   ・図形Bの辺（piece.fromShape === "B"）で相手の内側なら reversePiece(piece) で追加しよう
		} else if (operation === "xor") {
			// TODO 4: 重なり抜き（xor）では、
			//   ・相手の外側にある辺はそのまま追加しよう
			//   ・相手の内側にある辺は reversePiece(piece) で向きを逆にして追加しよう
		}
	}

	return selectedPieces;
}
`;

const CPU_SOLUTION = `// ステップ1 (CPU): 解答例

type Point2D = { x: number; y: number };

export type SplitPiece = {
	start: Point2D;
	end: Point2D;
	fromShape: "A" | "B";
	insideOther: boolean;
};

export type BooleanMode = "union" | "difference" | "intersection" | "xor";

function reversePiece(piece: SplitPiece): SplitPiece {
	return {
		...piece,
		start: piece.end,
		end: piece.start,
	};
}

export function selectBooleanPieces(
	pieces: SplitPiece[],
	operation: BooleanMode,
): SplitPiece[] {
	const selectedPieces: SplitPiece[] = [];

	for (const piece of pieces) {
		if (operation === "union") {
			// TODO 1: 合体（union）では、相手の外側（!piece.insideOther）にある辺を追加しよう
			if (!piece.insideOther) {
				selectedPieces.push(piece);
			}
		} else if (operation === "intersection") {
			// TODO 2: 共通部分（intersection）では、相手の内側（piece.insideOther）にある辺を追加しよう
			if (piece.insideOther) {
				selectedPieces.push(piece);
			}
		} else if (operation === "difference") {
			// TODO 3: 型抜き（difference: A − B）では、
			//   ・図形Aの辺（piece.fromShape === "A"）で相手の外側ならそのまま追加しよう
			//   ・図形Bの辺（piece.fromShape === "B"）で相手の内側なら reversePiece(piece) で追加しよう
			if (piece.fromShape === "A" && !piece.insideOther) {
				selectedPieces.push(piece);
			} else if (piece.fromShape === "B" && piece.insideOther) {
				selectedPieces.push(reversePiece(piece));
			}
		} else if (operation === "xor") {
			// TODO 4: 重なり抜き（xor）では、
			//   ・相手の外側にある辺はそのまま追加しよう
			//   ・相手の内側にある辺は reversePiece(piece) で向きを逆にして追加しよう
			if (!piece.insideOther) {
				selectedPieces.push(piece);
			} else {
				selectedPieces.push(reversePiece(piece));
			}
		}
	}

	return selectedPieces;
}
`;

const CPU_HARNESS = `
function buildBox(centerX, centerY, halfW, halfH) {
	return [
		{ x: centerX - halfW, y: centerY - halfH },
		{ x: centerX + halfW, y: centerY - halfH },
		{ x: centerX + halfW, y: centerY + halfH },
		{ x: centerX - halfW, y: centerY + halfH },
	];
}

function buildCirclePoly(centerX, centerY, radius, count) {
	const list = [];
	for (let index = 0; index < count; index++) {
		const angle = (Math.PI * 2 * index) / count;
		list.push({
			x: centerX + Math.cos(angle) * radius,
			y: centerY + Math.sin(angle) * radius,
		});
	}
	return list;
}

function intersectSegs(startA, endA, startB, endB) {
	const diffAX = endA.x - startA.x;
	const diffAY = endA.y - startA.y;
	const diffBX = endB.x - startB.x;
	const diffBY = endB.y - startB.y;
	const cross = diffAX * diffBY - diffAY * diffBX;
	if (Math.abs(cross) < 1e-8) return null;
	const offX = startB.x - startA.x;
	const offY = startB.y - startA.y;
	const ratioA = (offX * diffBY - offY * diffBX) / cross;
	const ratioB = (offX * diffAY - offY * diffAX) / cross;
	if (ratioA <= 1e-6 || ratioA >= 1 - 1e-6 || ratioB <= 1e-6 || ratioB >= 1 - 1e-6) {
		return null;
	}
	return { ratioA, ratioB };
}

function insidePoly(point, polygon) {
	let inside = false;
	for (let i = 0, prev = polygon.length - 1; i < polygon.length; prev = i++) {
		const va = polygon[i];
		const vb = polygon[prev];
		const hit =
			va.y > point.y !== vb.y > point.y &&
			point.x < ((vb.x - va.x) * (point.y - va.y)) / (vb.y - va.y) + va.x;
		if (hit) inside = !inside;
	}
	return inside;
}

function splitTwoPolygons(polygonA, polygonB) {
	const cutsA = polygonA.map(() => [0, 1]);
	const cutsB = polygonB.map(() => [0, 1]);
	for (let ia = 0; ia < polygonA.length; ia++) {
		const sa = polygonA[ia];
		const ea = polygonA[(ia + 1) % polygonA.length];
		for (let ib = 0; ib < polygonB.length; ib++) {
			const sb = polygonB[ib];
			const eb = polygonB[(ib + 1) % polygonB.length];
			const hit = intersectSegs(sa, ea, sb, eb);
			if (hit) {
				cutsA[ia].push(hit.ratioA);
				cutsB[ib].push(hit.ratioB);
			}
		}
	}
	const pieces = [];
	function emit(poly, other, cuts, tag) {
		for (let i = 0; i < poly.length; i++) {
			const s = poly[i];
			const e = poly[(i + 1) % poly.length];
			const sorted = [...cuts[i]].sort((a, b) => a - b);
			for (let k = 0; k < sorted.length - 1; k++) {
				const t0 = sorted[k];
				const t1 = sorted[k + 1];
				if (t1 - t0 < 1e-5) continue;
				const p0 = { x: s.x + (e.x - s.x) * t0, y: s.y + (e.y - s.y) * t0 };
				const p1 = { x: s.x + (e.x - s.x) * t1, y: s.y + (e.y - s.y) * t1 };
				const mid = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
				pieces.push({
					start: p0,
					end: p1,
					fromShape: tag,
					insideOther: insidePoly(mid, other),
				});
			}
		}
	}
	emit(polygonA, polygonB, cutsA, "A");
	emit(polygonB, polygonA, cutsB, "B");
	return pieces;
}

function referenceSelect(pieces, mode) {
	const out = [];
	for (const piece of pieces) {
		if (mode === "union") {
			if (!piece.insideOther) out.push(piece);
		} else if (mode === "intersection") {
			if (piece.insideOther) out.push(piece);
		} else if (mode === "difference") {
			if (piece.fromShape === "A" && !piece.insideOther) out.push(piece);
			else if (piece.fromShape === "B" && piece.insideOther) {
				out.push({ ...piece, start: piece.end, end: piece.start });
			}
		} else if (mode === "xor") {
			if (!piece.insideOther) out.push(piece);
			else out.push({ ...piece, start: piece.end, end: piece.start });
		}
	}
	return out;
}

function sameEdgeSet(listA, listB) {
	if (listA.length !== listB.length) return false;
	const used = new Set();
	for (const edgeA of listA) {
		let matched = -1;
		for (let j = 0; j < listB.length; j++) {
			if (used.has(j)) continue;
			const edgeB = listB[j];
			const distStart = Math.hypot(edgeA.start.x - edgeB.start.x, edgeA.start.y - edgeB.start.y);
			const distEnd = Math.hypot(edgeA.end.x - edgeB.end.x, edgeA.end.y - edgeB.end.y);
			if (distStart < 0.2 && distEnd < 0.2) {
				matched = j;
				break;
			}
		}
		if (matched === -1) return false;
		used.add(matched);
	}
	return true;
}

function chainSelected(selected, rawPieces) {
	const tagged = selected.map((piece) => {
		const wasReversed = !rawPieces.some(
			(orig) =>
				Math.hypot(orig.start.x - piece.start.x, orig.start.y - piece.start.y) < 0.2 &&
				Math.hypot(orig.end.x - piece.end.x, orig.end.y - piece.end.y) < 0.2,
		);
		return { start: piece.start, end: piece.end, reversed: wasReversed };
	});
	const used = new Set();
	const loops = [];
	for (let i = 0; i < tagged.length; i++) {
		if (used.has(i)) continue;
		used.add(i);
		let cur = tagged[i];
		const loop = [cur.start, cur.end];
		for (let g = 0; g < tagged.length + 2; g++) {
			const tail = loop[loop.length - 1];
			if (loop.length > 3 && Math.hypot(tail.x - loop[0].x, tail.y - loop[0].y) <= 0.5) break;
			let pick = -1;
			for (const opp of [true, false]) {
				if (pick !== -1) break;
				for (let c = 0; c < tagged.length; c++) {
					if (used.has(c)) continue;
					if (opp && tagged[c].reversed === cur.reversed) continue;
					if (Math.hypot(tagged[c].start.x - tail.x, tagged[c].start.y - tail.y) <= 0.5) {
						pick = c;
						break;
					}
				}
			}
			if (pick === -1) break;
			used.add(pick);
			cur = tagged[pick];
			loop.push(cur.end);
		}
		if (loop.length >= 3) loops.push(loop);
	}
	return loops;
}

self.onmessage = () => {
	try {
		if (typeof selectBooleanPieces !== "function") {
			self.postMessage({ ok: false, error: "selectBooleanPieces 関数を export してね" });
			return;
		}
		const polygonA = buildBox(-18, -4, 42, 34);
		const polygonB = buildCirclePoly(20, -4, 36, 24);
		const splitPieces = splitTwoPolygons(polygonA, polygonB);
		const modes = [
			{ mode: "union", label: "① Union（合体）" },
			{ mode: "intersection", label: "② Intersection（共通）" },
			{ mode: "difference", label: "③ Difference（型抜き）" },
			{ mode: "xor", label: "④ XOR（重なり抜き）" },
		];
		const panels = modes.map(({ mode, label }) => {
			const studentOut = selectBooleanPieces(splitPieces, mode) || [];
			const expectedOut = referenceSelect(splitPieces, mode);
			const passed = sameEdgeSet(studentOut, expectedOut);
			return {
				mode,
				label,
				polygonA,
				polygonB,
				selectedPieces: studentOut,
				loops: chainSelected(studentOut, splitPieces),
				passed,
			};
		});
		self.postMessage({ ok: true, result: { panels } });
	} catch (err) {
		self.postMessage({ ok: false, error: (err && err.stack) || String(err) });
	}
};
`;

const WGSL_STARTER = `// ステップ2 (GPU): 符号つき距離（内側がマイナス・外側がプラス）の min / max で図形を合成しよう！
// u.pointer  : マウスの位置（円 B の中心）
// u.params.x : 演算モード（0=合体, 1=型抜き, 2=共通部分, 3=重なり抜き）
// u.params.y : 円 B の半径

struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn signedDistanceRoundedBox(
	point: vec2f,
	boxCenter: vec2f,
	halfSize: vec2f,
	cornerRadius: f32,
) -> f32 {
	let offset = abs(point - boxCenter) - (halfSize - vec2f(cornerRadius));
	let outsideLength = length(max(offset, vec2f(0.0)));
	let insideDepth = min(max(offset.x, offset.y), 0.0);
	return outsideLength + insideDepth - cornerRadius;
}

fn signedDistanceCircle(point: vec2f, center: vec2f, radius: f32) -> f32 {
	return length(point - center) - radius;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let operationMode = i32(round(u.params.x));
	let circleRadius = u.params.y;

	let boxDistance = signedDistanceRoundedBox(
		input.world,
		vec2f(-24.0, 0.0),
		vec2f(82.0, 64.0),
		16.0,
	);
	let circleDistance = signedDistanceCircle(
		input.world,
		u.pointer,
		circleRadius,
	);

	var combinedDistance = boxDistance;
	if (operationMode == 0) {
		// TODO 1: 合体（Union）の距離 min(boxDistance, circleDistance) を入れよう
		combinedDistance = boxDistance;
	} else if (operationMode == 1) {
		// TODO 2: 型抜き（Difference）の距離 max(boxDistance, -circleDistance) を入れよう
		combinedDistance = boxDistance;
	} else if (operationMode == 2) {
		// TODO 3: 共通部分（Intersection）の距離 max(boxDistance, circleDistance) を入れよう
		combinedDistance = boxDistance;
	} else {
		// TODO 4: 重なり抜き（XOR）は「合体の距離」と「-共通部分の距離」の max を入れよう
		let unionDistance = min(boxDistance, circleDistance);
		let intersectDistance = max(boxDistance, circleDistance);
		combinedDistance = boxDistance;
	}

	// 背景色と、元の2つの図形のうすい点線ガイド
	var pixelColor = vec3f(0.08, 0.09, 0.13);
	if (abs(boxDistance) < 1.2 || abs(circleDistance) < 1.2) {
		pixelColor = vec3f(0.26, 0.30, 0.38);
	}

	// combinedDistance がマイナスなら図形の内側！なめらかに色を塗って白いフチを描く
	let fillMask = 1.0 - smoothstep(-1.0, 1.0, combinedDistance);
	let borderMask = 1.0 - smoothstep(0.5, 2.2, abs(combinedDistance));
	pixelColor = mix(pixelColor, vec3f(0.16, 0.68, 0.60), fillMask * 0.85);
	pixelColor = mix(pixelColor, vec3f(0.96, 0.98, 1.0), borderMask);

	return vec4f(pixelColor, 1.0);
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
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

fn signedDistanceRoundedBox(
	point: vec2f,
	boxCenter: vec2f,
	halfSize: vec2f,
	cornerRadius: f32,
) -> f32 {
	let offset = abs(point - boxCenter) - (halfSize - vec2f(cornerRadius));
	let outsideLength = length(max(offset, vec2f(0.0)));
	let insideDepth = min(max(offset.x, offset.y), 0.0);
	return outsideLength + insideDepth - cornerRadius;
}

fn signedDistanceCircle(point: vec2f, center: vec2f, radius: f32) -> f32 {
	return length(point - center) - radius;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
	let operationMode = i32(round(u.params.x));
	let circleRadius = u.params.y;

	let boxDistance = signedDistanceRoundedBox(
		input.world,
		vec2f(-24.0, 0.0),
		vec2f(82.0, 64.0),
		16.0,
	);
	let circleDistance = signedDistanceCircle(
		input.world,
		u.pointer,
		circleRadius,
	);

	var combinedDistance = boxDistance;
	if (operationMode == 0) {
		// TODO 1: 合体（Union）の距離 min(boxDistance, circleDistance) を入れよう
		combinedDistance = min(boxDistance, circleDistance);
	} else if (operationMode == 1) {
		// TODO 2: 型抜き（Difference）の距離 max(boxDistance, -circleDistance) を入れよう
		combinedDistance = max(boxDistance, -circleDistance);
	} else if (operationMode == 2) {
		// TODO 3: 共通部分（Intersection）の距離 max(boxDistance, circleDistance) を入れよう
		combinedDistance = max(boxDistance, circleDistance);
	} else {
		// TODO 4: 重なり抜き（XOR）は「合体の距離」と「-共通部分の距離」の max を入れよう
		let unionDistance = min(boxDistance, circleDistance);
		let intersectDistance = max(boxDistance, circleDistance);
		combinedDistance = max(unionDistance, -intersectDistance);
	}

	// 背景色と、元の2つの図形のうすい点線ガイド
	var pixelColor = vec3f(0.08, 0.09, 0.13);
	if (abs(boxDistance) < 1.2 || abs(circleDistance) < 1.2) {
		pixelColor = vec3f(0.26, 0.30, 0.38);
	}

	// combinedDistance がマイナスなら図形の内側！なめらかに色を塗って白いフチを描く
	let fillMask = 1.0 - smoothstep(-1.0, 1.0, combinedDistance);
	let borderMask = 1.0 - smoothstep(0.5, 2.2, abs(combinedDistance));
	pixelColor = mix(pixelColor, vec3f(0.16, 0.68, 0.60), fillMask * 0.85);
	pixelColor = mix(pixelColor, vec3f(0.96, 0.98, 1.0), borderMask);

	return vec4f(pixelColor, 1.0);
}
`;

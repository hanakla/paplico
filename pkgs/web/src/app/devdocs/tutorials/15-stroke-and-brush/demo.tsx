"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type ViewMode = "join" | "dab";
type JoinStyle = "miter" | "bevel" | "round";

// lint-unused-ignore
export default function StrokeAndBrushDemo() {
	const [viewMode, setViewMode] = useState<ViewMode>("join");
	const [joinStyle, setJoinStyle] = useState<JoinStyle>("miter");
	const [strokeWidth, setStrokeWidth] = useState(38);
	const [miterLimit, setMiterLimit] = useState(2.8);
	const [showWireframe, setShowWireframe] = useState(true);
	const [taperEnds, setTaperEnds] = useState(false);
	const [dabSpacingRatio, setDabSpacingRatio] = useState(0.32);

	const width = 560;
	const height = 340;

	return (
		<InteractiveDemo
			title="カド B をドラッグして、3種類のカドのつなぎ方とスタンプ並びを見比べよう"
			hint="真ん中の青い点 B を上下左右に動かして、鋭いカドやゆるいカドを作ってみてね！"
			width={width}
			height={height}
			onReset={() => {
				setJoinStyle("miter");
				setStrokeWidth(38);
				setMiterLimit(2.8);
				setShowWireframe(true);
				setTaperEnds(false);
				setDabSpacingRatio(0.32);
			}}
			initialHandles={[
				{ id: "pointA", x: -165, y: -55, label: "A", color: "#3a86ff" },
				{ id: "pointB", x: 10, y: 80, label: "カド B", color: "#f4a261" },
				{ id: "pointC", x: 165, y: -55, label: "C", color: "#3a86ff" },
			]}
			controls={
				<div className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap gap-1.5">
							<button
								type="button"
								onClick={() => setViewMode("join")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									viewMode === "join"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								① 三角形の帯とカドのつなぎ方 (Join)
							</button>
							<button
								type="button"
								onClick={() => setViewMode("dab")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									viewMode === "dab"
										? "bg-emerald-700 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								② ブラシのスタンプ並び (Dab)
							</button>
						</div>

						{viewMode === "join" && (
							<div className="flex items-center gap-1">
								{(["miter", "bevel", "round"] as const).map((style) => (
									<button
										key={style}
										type="button"
										onClick={() => setJoinStyle(style)}
										className={`rounded px-2 py-0.5 font-medium ${
											joinStyle === style
												? "bg-amber-500/25 text-amber-800 dark:text-amber-300 ring-1 ring-amber-500/50"
												: "border border-border bg-background text-foreground hover:bg-muted-hover"
										}`}
									>
										{style === "miter"
											? "Miter (とがらせる)"
											: style === "bevel"
												? "Bevel (面取り)"
												: "Round (丸める)"}
									</button>
								))}
							</div>
						)}
					</div>

					{viewMode === "join" ? (
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>線の太さ: {strokeWidth} px</span>
								<input
									type="range"
									min="16"
									max="56"
									step="2"
									value={strokeWidth}
									onChange={(e) => setStrokeWidth(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>
									Miter の上限倍率 (miterLimit): {miterLimit.toFixed(1)} 倍
								</span>
								<input
									type="range"
									min="1.2"
									max="5.5"
									step="0.2"
									value={miterLimit}
									onChange={(e) => setMiterLimit(Number(e.target.value))}
								/>
							</label>
							<div className="flex flex-col justify-end gap-1">
								<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
									<input
										type="checkbox"
										checked={showWireframe}
										onChange={(e) => setShowWireframe(e.target.checked)}
									/>
									<span>三角形の分割線を表示</span>
								</label>
								<label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
									<input
										type="checkbox"
										checked={taperEnds}
										onChange={(e) => setTaperEnds(e.target.checked)}
									/>
									<span>筆圧の入り抜き（両端を細く）</span>
								</label>
							</div>
						</div>
					) : (
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
							<label className="flex flex-col gap-1">
								<span>スタンプ直径: {strokeWidth} px</span>
								<input
									type="range"
									min="16"
									max="54"
									step="2"
									value={strokeWidth}
									onChange={(e) => setStrokeWidth(Number(e.target.value))}
								/>
							</label>
							<label className="flex flex-col gap-1">
								<span>
									スタンプ間隔: 直径の {Math.round(dabSpacingRatio * 100)}%
								</span>
								<input
									type="range"
									min="0.12"
									max="0.95"
									step="0.03"
									value={dabSpacingRatio}
									onChange={(e) => setDabSpacingRatio(Number(e.target.value))}
								/>
							</label>
							<label className="flex cursor-pointer items-center gap-1.5 self-end pb-1 text-muted-foreground">
								<input
									type="checkbox"
									checked={taperEnds}
									onChange={(e) => setTaperEnds(e.target.checked)}
								/>
								<span>筆圧の入り抜き（端のスタンプを小さく）</span>
							</label>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const pointA = handles.pointA ?? { x: -165, y: -55 };
				const pointB = handles.pointB ?? { x: 10, y: 80 };
				const pointC = handles.pointC ?? { x: 165, y: -55 };

				if (viewMode === "dab") {
					drawDabPreview(
						helpers,
						[pointA, pointB, pointC],
						strokeWidth * 0.5,
						dabSpacingRatio,
						taperEnds,
					);
					helpers.drawPath([pointA, pointB, pointC], {
						color: "rgb(248 250 252 / 0.45)",
						width: 1.2,
					});
					return;
				}

				const halfWidthCenter = strokeWidth * 0.5;
				const halfWidthEnd = taperEnds
					? halfWidthCenter * 0.3
					: halfWidthCenter;
				const mesh = buildTwoSegmentJoinMesh(
					pointA,
					pointB,
					pointC,
					halfWidthEnd,
					halfWidthCenter,
					joinStyle,
					miterLimit,
				);

				for (const tri of mesh.triangles) {
					helpers.drawPath(tri, {
						closed: true,
						fill: "rgb(58 134 255 / 0.28)",
						color: showWireframe
							? "rgb(58 134 255 / 0.85)"
							: "rgb(58 134 255 / 0.15)",
						width: showWireframe ? 1.2 : 0.5,
					});
				}

				// Show clipped miter tip ghost when miterLimit is exceeded
				if (joinStyle === "miter" && mesh.exceededMiterTip && mesh.outerPair) {
					helpers.drawPath(
						[mesh.outerPair[0], mesh.exceededMiterTip, mesh.outerPair[1]],
						{
							color: "#e0457b",
							width: 1.6,
						},
					);
					helpers.drawPoint(mesh.exceededMiterTip, {
						color: "#e0457b",
						radius: 4,
						label: "切り落とされたトゲ先端",
					});
				}

				// Centerline
				helpers.drawPath([pointA, pointB, pointC], {
					color: "#f4a261",
					width: 1.8,
				});
			}}
			footer={(handles) => {
				const pointA = handles.pointA ?? { x: -165, y: -55 };
				const pointB = handles.pointB ?? { x: 10, y: 80 };
				const pointC = handles.pointC ?? { x: 165, y: -55 };
				const halfWidth = strokeWidth * 0.5;
				const info = buildTwoSegmentJoinMesh(
					pointA,
					pointB,
					pointC,
					halfWidth,
					halfWidth,
					joinStyle,
					miterLimit,
				);

				if (viewMode === "dab") {
					return (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								並んだ丸スタンプの数:{" "}
								<strong className="font-mono text-emerald-800 dark:text-emerald-300">
									{countDabs(
										[pointA, pointB, pointC],
										halfWidth,
										dabSpacingRatio,
									)}{" "}
									個
								</strong>
							</div>
							<div className="text-muted-foreground">
								間隔を直径の 25%
								以下まで狭めると、丸がつながって1本の滑らかなブラシ線になります！
							</div>
						</div>
					);
				}

				return (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							作られた三角形:{" "}
							<strong className="font-mono">{info.triangles.length} 枚</strong>{" "}
							／ カドの飛び出し倍率 (miterLength ÷ halfWidth):{" "}
							<strong
								className={`font-mono ${
									info.miterRatio > miterLimit
										? "text-pink-700 dark:text-pink-300"
										: "text-amber-800 dark:text-amber-300"
								}`}
							>
								{info.miterRatio.toFixed(2)} 倍
							</strong>
						</div>
						<div className="text-muted-foreground">
							{joinStyle === "miter" && info.miterRatio > miterLimit
								? `上限 (${miterLimit.toFixed(1)} 倍) を超えたため、自動で Bevel（面取り）に切り替わりました！`
								: "カド B を鋭く折り曲げると飛び出し倍率が急上昇します"}
						</div>
					</div>
				);
			}}
		/>
	);
}

function buildSegmentFrame(from: Vec2, to: Vec2) {
	const diffX = to.x - from.x;
	const diffY = to.y - from.y;
	const length = Math.hypot(diffX, diffY) || 1;
	const dirX = diffX / length;
	const dirY = diffY / length;
	return {
		dirX,
		dirY,
		normalX: -dirY,
		normalY: dirX,
		length,
	};
}

function intersectLines(
	pointA: Vec2,
	dirA: Vec2,
	pointB: Vec2,
	dirB: Vec2,
): Vec2 | null {
	const denom = dirA.x * dirB.y - dirA.y * dirB.x;
	if (Math.abs(denom) < 1e-6) return null;
	const offsetX = pointB.x - pointA.x;
	const offsetY = pointB.y - pointA.y;
	const scale = (offsetX * dirB.y - offsetY * dirB.x) / denom;
	return {
		x: pointA.x + dirA.x * scale,
		y: pointA.y + dirA.y * scale,
	};
}

function buildTwoSegmentJoinMesh(
	pointA: Vec2,
	pointB: Vec2,
	pointC: Vec2,
	endHalfWidth: number,
	centerHalfWidth: number,
	joinStyle: JoinStyle,
	miterLimit: number,
): {
	triangles: [Vec2, Vec2, Vec2][];
	miterRatio: number;
	exceededMiterTip: Vec2 | null;
	outerPair: [Vec2, Vec2] | null;
} {
	const seg1 = buildSegmentFrame(pointA, pointB);
	const seg2 = buildSegmentFrame(pointB, pointC);
	const triangles: [Vec2, Vec2, Vec2][] = [];

	// Segment 1 body quad -> 2 triangles
	const s1Left0 = {
		x: pointA.x + seg1.normalX * endHalfWidth,
		y: pointA.y + seg1.normalY * endHalfWidth,
	};
	const s1Right0 = {
		x: pointA.x - seg1.normalX * endHalfWidth,
		y: pointA.y - seg1.normalY * endHalfWidth,
	};
	const s1Left1 = {
		x: pointB.x + seg1.normalX * centerHalfWidth,
		y: pointB.y + seg1.normalY * centerHalfWidth,
	};
	const s1Right1 = {
		x: pointB.x - seg1.normalX * centerHalfWidth,
		y: pointB.y - seg1.normalY * centerHalfWidth,
	};
	triangles.push([s1Left0, s1Right0, s1Left1], [s1Right0, s1Right1, s1Left1]);

	// Segment 2 body quad -> 2 triangles
	const s2Left0 = {
		x: pointB.x + seg2.normalX * centerHalfWidth,
		y: pointB.y + seg2.normalY * centerHalfWidth,
	};
	const s2Right0 = {
		x: pointB.x - seg2.normalX * centerHalfWidth,
		y: pointB.y - seg2.normalY * centerHalfWidth,
	};
	const s2Left1 = {
		x: pointC.x + seg2.normalX * endHalfWidth,
		y: pointC.y + seg2.normalY * endHalfWidth,
	};
	const s2Right1 = {
		x: pointC.x - seg2.normalX * endHalfWidth,
		y: pointC.y - seg2.normalY * endHalfWidth,
	};
	triangles.push([s2Left0, s2Right0, s2Left1], [s2Right0, s2Right1, s2Left1]);

	const crossTurn = seg1.dirX * seg2.dirY - seg1.dirY * seg2.dirX;
	if (Math.abs(crossTurn) < 1e-5) {
		return {
			triangles,
			miterRatio: 1,
			exceededMiterTip: null,
			outerPair: null,
		};
	}

	// On a left turn (crossTurn > 0), the right side (-normal) is the outside of the corner
	const isLeftTurn = crossTurn > 0;
	const outer1 = isLeftTurn ? s1Right1 : s1Left1;
	const outer2 = isLeftTurn ? s2Right0 : s2Left0;

	const miterHit = intersectLines(
		outer1,
		{ x: seg1.dirX, y: seg1.dirY },
		outer2,
		{ x: seg2.dirX, y: seg2.dirY },
	);
	const miterDist = miterHit
		? Math.hypot(miterHit.x - pointB.x, miterHit.y - pointB.y)
		: centerHalfWidth;
	const miterRatio = miterDist / Math.max(centerHalfWidth, 1);

	let exceededMiterTip: Vec2 | null = null;
	if (joinStyle === "bevel") {
		triangles.push([pointB, outer1, outer2]);
	} else if (joinStyle === "miter") {
		if (miterHit && miterRatio <= miterLimit) {
			triangles.push([pointB, outer1, miterHit], [pointB, miterHit, outer2]);
		} else {
			triangles.push([pointB, outer1, outer2]);
			if (miterHit && miterRatio < 12) {
				exceededMiterTip = miterHit;
			}
		}
	} else {
		// Round fan
		const angle1 = Math.atan2(outer1.y - pointB.y, outer1.x - pointB.x);
		const angle2 = Math.atan2(outer2.y - pointB.y, outer2.x - pointB.x);
		let sweep = angle2 - angle1;
		if (isLeftTurn && sweep < 0) sweep += Math.PI * 2;
		if (!isLeftTurn && sweep > 0) sweep -= Math.PI * 2;
		const fanSteps = Math.max(4, Math.ceil(Math.abs(sweep) / 0.25));
		for (let s = 0; s < fanSteps; s++) {
			const a0 = angle1 + (sweep * s) / fanSteps;
			const a1 = angle1 + (sweep * (s + 1)) / fanSteps;
			triangles.push([
				pointB,
				{
					x: pointB.x + Math.cos(a0) * centerHalfWidth,
					y: pointB.y + Math.sin(a0) * centerHalfWidth,
				},
				{
					x: pointB.x + Math.cos(a1) * centerHalfWidth,
					y: pointB.y + Math.sin(a1) * centerHalfWidth,
				},
			]);
		}
	}

	return {
		triangles,
		miterRatio,
		exceededMiterTip,
		outerPair: [outer1, outer2],
	};
}

function drawDabPreview(
	helpers: CanvasHelpers,
	polyline: Vec2[],
	baseRadius: number,
	spacingRatio: number,
	taperEnds: boolean,
): void {
	const dabs = generatePolylineDabs(
		polyline,
		baseRadius,
		spacingRatio,
		taperEnds,
	);
	for (const dab of dabs) {
		helpers.drawCircle(dab.center, dab.radius, {
			color: "rgb(42 157 143 / 0.85)",
			fill: "rgb(42 157 143 / 0.26)",
			width: 1.2,
		});
	}
}

function countDabs(
	polyline: Vec2[],
	baseRadius: number,
	spacingRatio: number,
): number {
	return generatePolylineDabs(polyline, baseRadius, spacingRatio, false).length;
}

function generatePolylineDabs(
	polyline: Vec2[],
	baseRadius: number,
	spacingRatio: number,
	taperEnds: boolean,
): { center: Vec2; radius: number }[] {
	const stepDist = Math.max(2, baseRadius * 2 * spacingRatio);
	let totalLen = 0;
	for (let i = 1; i < polyline.length; i++) {
		totalLen += Math.hypot(
			polyline[i].x - polyline[i - 1].x,
			polyline[i].y - polyline[i - 1].y,
		);
	}
	if (totalLen < 1e-3) return [];

	const dabs: { center: Vec2; radius: number }[] = [];
	let nextTarget = 0;
	let walked = 0;

	for (let i = 0; i < polyline.length - 1; i++) {
		const start = polyline[i];
		const end = polyline[i + 1];
		const segLen = Math.hypot(end.x - start.x, end.y - start.y);
		if (segLen < 1e-6) continue;

		while (nextTarget <= walked + segLen + 1e-6) {
			const localT = (nextTarget - walked) / segLen;
			const globalT = Math.min(1, nextTarget / totalLen);
			const pressureScale = taperEnds
				? 0.25 + 0.75 * Math.sin(globalT * Math.PI)
				: 1.0;
			dabs.push({
				center: {
					x: start.x + (end.x - start.x) * localT,
					y: start.y + (end.y - start.y) * localT,
				},
				radius: baseRadius * pressureScale,
			});
			nextTarget += stepDist;
		}
		walked += segLen;
	}
	return dabs;
}

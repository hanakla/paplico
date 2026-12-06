"use client";

import { RotateCw } from "lucide-react";
import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type ShapePreset = "star" | "donut" | "concave";
type FillRuleMode = "evenodd" | "nonzero";

type RayHit = {
	intersectionX: number;
	direction: 1 | -1;
};

// lint-unused-ignore
export default function HitTestDemo() {
	const [shapePreset, setShapePreset] = useState<ShapePreset>("star");
	const [fillRule, setFillRule] = useState<FillRuleMode>("nonzero");
	const [reverseInnerRing, setReverseInnerRing] = useState(true);

	const width = 580;
	const height = 350;
	const rings = buildShapeRings(shapePreset, reverseInnerRing);

	return (
		<InteractiveDemo
			key={shapePreset}
			title="判定点 P をドラッグして、右向きビームが辺を何回・どちら向きに横切るか見よう"
			hint="まん中のエリアに P を置いて「偶奇ルール」と「巻き数ルール」を切り替えてみてね！"
			width={width}
			height={height}
			onReset={() => {
				setFillRule("nonzero");
				setReverseInnerRing(true);
			}}
			initialHandles={[
				{
					id: "probe",
					x: shapePreset === "donut" ? -95 : -10,
					y: 5,
					label: "P",
					color: "#f4a261",
				},
			]}
			controls={
				<div className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-muted-foreground">図形の形：</span>
							<button
								type="button"
								onClick={() => setShapePreset("star")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									shapePreset === "star"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								① 一筆書きの星形
							</button>
							<button
								type="button"
								onClick={() => setShapePreset("donut")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									shapePreset === "donut"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								② ドーナツ形（2重の輪）
							</button>
							<button
								type="button"
								onClick={() => setShapePreset("concave")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									shapePreset === "concave"
										? "bg-blue-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								③ 凹んだ多角形
							</button>
						</div>

						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-muted-foreground">塗りつぶしルール：</span>
							<button
								type="button"
								onClick={() => setFillRule("evenodd")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									fillRule === "evenodd"
										? "bg-emerald-700 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								偶奇ルール (even-odd)
							</button>
							<button
								type="button"
								onClick={() => setFillRule("nonzero")}
								className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
									fillRule === "nonzero"
										? "bg-amber-600 text-white shadow-xs"
										: "border border-border bg-background text-foreground hover:bg-muted-hover"
								}`}
							>
								巻き数ルール (non-zero)
							</button>
						</div>
					</div>

					{shapePreset === "donut" && (
						<div className="flex items-center gap-2 pt-1">
							<button
								type="button"
								onClick={() => setReverseInnerRing((prev) => !prev)}
								className="inline-flex items-center gap-1 rounded border border-border bg-purple-500/15 px-2.5 py-1 font-medium text-purple-700 dark:text-purple-300 hover:bg-purple-500/25"
							>
								<RotateCw size={13} />
								内側の輪の向き：
								{reverseInnerRing
									? "外側と逆回り（時計回り）"
									: "外側と同じ回り（反時計回り）"}
							</button>
							<span className="text-muted-foreground">
								※ 同じ回りにすると、巻き数ルールでは真ん中の穴が埋まるよ！
							</span>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });

				const probePoint = handles.probe ?? { x: -10, y: 5 };
				const hits = collectRayHits(probePoint, rings);
				const windingNumber = hits.reduce((sum, hit) => sum + hit.direction, 0);
				const isInside =
					fillRule === "evenodd" ? hits.length % 2 === 1 : windingNumber !== 0;

				// Fill rings using Canvas2D's matching fillRule so interior matches the math
				drawRingsWithFillRule(helpers, rings, fillRule, isInside);

				// Draw horizontal ray toward +x
				const rayRightX = width / 2 - 12;
				helpers.drawArrow(
					probePoint,
					{ x: rayRightX, y: probePoint.y },
					{
						color: "#f4a261",
						width: 2,
						headSize: 8,
						label: "右向きビーム (+x)",
					},
				);

				// Draw crossing markers with index and +1 / -1 direction badge
				for (let index = 0; index < hits.length; index++) {
					const hit = hits[index];
					const hitWorld = { x: hit.intersectionX, y: probePoint.y };
					const badgeColor = hit.direction > 0 ? "#10b981" : "#e0457b";
					const signText = hit.direction > 0 ? "+1↑" : "−1↓";
					const verticalOffset = index % 2 === 0 ? 16 : -18;

					helpers.drawPoint(hitWorld, { color: badgeColor, radius: 5 });
					helpers.drawText(
						{ x: hitWorld.x, y: hitWorld.y + verticalOffset },
						`#${index + 1} (${signText})`,
						{ color: badgeColor, size: 11, anchor: "center" },
					);
				}
			}}
			footer={(handles) => {
				const probePoint = handles.probe ?? { x: -10, y: 5 };
				const hits = collectRayHits(probePoint, rings);
				const windingNumber = hits.reduce((sum, hit) => sum + hit.direction, 0);
				const insideEvenOdd = hits.length % 2 === 1;
				const insideNonZero = windingNumber !== 0;
				const activeInside =
					fillRule === "evenodd" ? insideEvenOdd : insideNonZero;

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								ビームが横切った回数（偶奇ルール）
							</div>
							<div className="font-mono text-sm">
								{hits.length} 回（
								{hits.length % 2 === 1 ? "奇数 → 中" : "偶数 → 外"}）
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								上向き(+1)・下向き(−1)の合計（巻き数）
							</div>
							<div className="font-mono text-sm">
								合計 = {windingNumber > 0 ? `+${windingNumber}` : windingNumber}
								（{windingNumber !== 0 ? "0以外 → 中" : "0 → 外"}）
							</div>
						</div>
						<div
							className={`rounded border p-2 ${
								activeInside
									? "border-blue-500/40 bg-blue-500/15"
									: "border-slate-500/30 bg-slate-500/10"
							}`}
						>
							<div className="font-semibold text-blue-700 dark:text-blue-300">
								いま選んでいるルールでの判定
							</div>
							<div className="text-sm font-bold">
								{activeInside
									? "図形の「中」（塗られる！）"
									: "図形の「外」（塗られない）"}
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function buildShapeRings(
	preset: ShapePreset,
	reverseInnerRing: boolean,
): Vec2[][] {
	if (preset === "star") {
		const starVertices: Vec2[] = [];
		const radius = 130;
		// Connect every second point of a regular pentagon: 0 -> 2 -> 4 -> 1 -> 3
		const order = [0, 2, 4, 1, 3];
		for (const step of order) {
			const angle = (Math.PI * 2 * step) / 5 + Math.PI / 2;
			starVertices.push({
				x: Math.round(radius * Math.cos(angle)),
				y: Math.round(radius * Math.sin(angle)) - 8,
			});
		}
		return [starVertices];
	}

	if (preset === "donut") {
		const outerRing = buildRegularPolygon(16, 125, false);
		const innerRing = buildRegularPolygon(16, 58, reverseInnerRing);
		return [outerRing, innerRing];
	}

	return [
		[
			{ x: -145, y: -95 },
			{ x: 135, y: -95 },
			{ x: 145, y: 95 },
			{ x: 35, y: 95 },
			{ x: 15, y: -25 },
			{ x: -45, y: 85 },
			{ x: -135, y: 75 },
		],
	];
}

function buildRegularPolygon(
	sides: number,
	radius: number,
	clockwise: boolean,
): Vec2[] {
	const ring: Vec2[] = [];
	for (let index = 0; index < sides; index++) {
		const step = clockwise ? -index : index;
		const angle = (Math.PI * 2 * step) / sides;
		ring.push({
			x: Math.round(radius * Math.cos(angle)),
			y: Math.round(radius * Math.sin(angle)),
		});
	}
	return ring;
}

function collectRayHits(probePoint: Vec2, rings: Vec2[][]): RayHit[] {
	const hits: RayHit[] = [];
	for (const ring of rings) {
		for (let index = 0; index < ring.length; index++) {
			const pointA = ring[index];
			const pointB = ring[(index + 1) % ring.length];

			const upwardCrossing =
				pointA.y <= probePoint.y && pointB.y > probePoint.y;
			const downwardCrossing =
				pointA.y > probePoint.y && pointB.y <= probePoint.y;

			if (!upwardCrossing && !downwardCrossing) continue;

			const verticalRatio = (probePoint.y - pointA.y) / (pointB.y - pointA.y);
			const intersectionX = pointA.x + verticalRatio * (pointB.x - pointA.x);

			if (intersectionX > probePoint.x) {
				hits.push({
					intersectionX,
					direction: upwardCrossing ? 1 : -1,
				});
			}
		}
	}
	hits.sort((first, second) => first.intersectionX - second.intersectionX);
	return hits;
}

function drawRingsWithFillRule(
	helpers: CanvasHelpers,
	rings: Vec2[][],
	fillRule: FillRuleMode,
	isProbeInside: boolean,
) {
	const { ctx } = helpers;
	ctx.save();
	ctx.beginPath();
	for (const ring of rings) {
		if (ring.length < 3) continue;
		const startScreen = helpers.worldToScreen(ring[0]);
		ctx.moveTo(startScreen.x, startScreen.y);
		for (let index = 1; index < ring.length; index++) {
			const screenPoint = helpers.worldToScreen(ring[index]);
			ctx.lineTo(screenPoint.x, screenPoint.y);
		}
		ctx.closePath();
	}
	ctx.fillStyle = isProbeInside
		? "rgb(58 134 255 / 0.30)"
		: "rgb(58 134 255 / 0.16)";
	ctx.fill(fillRule);
	ctx.strokeStyle = "#3a86ff";
	ctx.lineWidth = 2;
	ctx.stroke();
	ctx.restore();

	// Draw directional arrows along edges so winding direction is visible
	for (const ring of rings) {
		const stride = ring.length > 8 ? 4 : 1;
		for (let index = 0; index < ring.length; index += stride) {
			const pointA = ring[index];
			const pointB = ring[(index + 1) % ring.length];
			const midPoint = {
				x: (pointA.x + pointB.x) / 2,
				y: (pointA.y + pointB.y) / 2,
			};
			const towardB = {
				x: pointA.x + (pointB.x - pointA.x) * 0.58,
				y: pointA.y + (pointB.y - pointA.y) * 0.58,
			};
			helpers.drawArrow(midPoint, towardB, {
				color: "#60a5fa",
				width: 1.8,
				headSize: 7,
			});
		}
	}
}

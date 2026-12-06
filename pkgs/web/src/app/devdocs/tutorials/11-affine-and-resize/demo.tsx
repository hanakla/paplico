"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

type Affine2D = {
	a: number;
	b: number;
	c: number;
	d: number;
	e: number;
	f: number;
};

type DemoMode = "order" | "obb-resize";
type TransformOrder = "scale-then-rotate" | "rotate-then-scale";

// lint-unused-ignore
export default function AffineDemo() {
	const [demoMode, setDemoMode] = useState<DemoMode>("order");
	const [order, setOrder] = useState<TransformOrder>("scale-then-rotate");
	const [angleDeg, setAngleDeg] = useState(28);
	const [scaleX, setScaleX] = useState(1.5);
	const [scaleY, setScaleY] = useState(0.9);
	const [moveX, setMoveX] = useState(25);
	const [moveY, setMoveY] = useState(10);

	const width = 560;
	const height = 340;

	return (
		<InteractiveDemo
			title="6個の数字で図形を回す・伸ばす・選択枠を引っ張る"
			hint={
				demoMode === "order"
					? "スライダーや順番ボタンを切り替えたり、オレンジの点 P をドラッグして逆算を確かめよう"
					: "オレンジの『選択枠のカド』をドラッグして、傾いたままリサイズしてみよう"
			}
			width={width}
			height={height}
			onReset={() => {
				setOrder("scale-then-rotate");
				setAngleDeg(28);
				setScaleX(1.5);
				setScaleY(0.9);
				setMoveX(25);
				setMoveY(10);
			}}
			initialHandles={[
				{
					id: "handlePoint",
					x: 95,
					y: 65,
					label: "ドラッグ",
					color: "#f4a261",
				},
			]}
			controls={
				<div className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3 text-xs">
					<div className="flex flex-wrap gap-1.5">
						<button
							type="button"
							onClick={() => setDemoMode("order")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								demoMode === "order"
									? "bg-blue-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							① 変換の順番と6個の数字を見る
						</button>
						<button
							type="button"
							onClick={() => setDemoMode("obb-resize")}
							className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
								demoMode === "obb-resize"
									? "bg-amber-600 text-white shadow-xs"
									: "border border-border bg-background text-foreground hover:bg-muted-hover"
							}`}
						>
							② 傾いた選択枠のカドをドラッグして伸ばす
						</button>
					</div>

					{demoMode === "order" ? (
						<>
							<div className="flex flex-wrap items-center gap-2">
								<span className="text-muted-foreground">かける順番:</span>
								<button
									type="button"
									onClick={() => setOrder("scale-then-rotate")}
									className={`rounded px-2 py-0.5 ${
										order === "scale-then-rotate"
											? "bg-emerald-700 font-semibold text-white shadow-xs"
											: "border border-border bg-background text-foreground hover:bg-muted-hover"
									}`}
								>
									先に伸ばす → あとで回す
								</button>
								<button
									type="button"
									onClick={() => setOrder("rotate-then-scale")}
									className={`rounded px-2 py-0.5 ${
										order === "rotate-then-scale"
											? "bg-pink-600 font-semibold text-white shadow-xs"
											: "border border-border bg-background text-foreground hover:bg-muted-hover"
									}`}
								>
									先に回す → あとで横に伸ばす
								</button>
							</div>

							<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
								<label className="flex flex-col gap-1">
									<span>回転角度: {angleDeg}°</span>
									<input
										type="range"
										min="-180"
										max="180"
										step="5"
										value={angleDeg}
										onChange={(e) => setAngleDeg(Number(e.target.value))}
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span>横の倍率: {scaleX.toFixed(1)} 倍</span>
									<input
										type="range"
										min="-2.0"
										max="2.2"
										step="0.1"
										value={scaleX}
										onChange={(e) => setScaleX(Number(e.target.value))}
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span>縦の倍率: {scaleY.toFixed(1)} 倍</span>
									<input
										type="range"
										min="0.4"
										max="2.0"
										step="0.1"
										value={scaleY}
										onChange={(e) => setScaleY(Number(e.target.value))}
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span>
										平行移動: ({moveX}, {moveY})
									</span>
									<input
										type="range"
										min="-100"
										max="100"
										step="5"
										value={moveX}
										onChange={(e) => {
											const nextX = Number(e.target.value);
											setMoveX(nextX);
											setMoveY(Math.round(nextX * 0.3));
										}}
									/>
								</label>
							</div>
						</>
					) : (
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
							<label className="flex flex-col gap-1">
								<span>選択枠の傾き (rotation): {angleDeg}°</span>
								<input
									type="range"
									min="-75"
									max="75"
									step="5"
									value={angleDeg}
									onChange={(e) => setAngleDeg(Number(e.target.value))}
								/>
							</label>
							<div className="flex items-center text-muted-foreground">
								左下の青いピン（固定点）を動かさずに、傾いた軸に沿って縦横の倍率を計算しています。
							</div>
						</div>
					)}
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				helpers.drawAxes({ gridSize: 50 });
				const dragged = handles.handlePoint ?? { x: 95, y: 65 };

				// Draw faint original house around origin for comparison
				const baseHouse = buildHouseOutline();
				helpers.drawPath(baseHouse, {
					closed: true,
					color: "rgb(148 163 184 / 0.45)",
					fill: "rgb(148 163 184 / 0.08)",
					width: 1.5,
				});

				const activeAffine =
					demoMode === "order"
						? buildOrderAffine(order, angleDeg, scaleX, scaleY, moveX, moveY)
						: buildObbResizeAffine(angleDeg, dragged);

				// Draw transformed local frame box
				const boxCorners: Vec2[] = [
					{ x: -55, y: 42 },
					{ x: 55, y: 42 },
					{ x: 55, y: -42 },
					{ x: -55, y: -42 },
				].map((corner) => applyAffine(activeAffine, corner));

				helpers.drawPath(boxCorners, {
					closed: true,
					color: "rgb(58 134 255 / 0.7)",
					width: 1.5,
				});

				// Draw transformed house with chimney
				const transformedHouse = baseHouse.map((point) =>
					applyAffine(activeAffine, point),
				);
				helpers.drawPath(transformedHouse, {
					closed: true,
					color: "#3a86ff",
					fill: "rgb(58 134 255 / 0.22)",
					width: 2.5,
				});

				// Draw unit basis vectors (scaled by 40 world units so they are easy to see)
				const originWorld = applyAffine(activeAffine, { x: 0, y: 0 });
				const unitXWorld = applyAffine(activeAffine, { x: 40, y: 0 });
				const unitYWorld = applyAffine(activeAffine, { x: 0, y: 40 });

				helpers.drawArrow(originWorld, unitXWorld, {
					color: "#e0457b",
					width: 2.5,
					label: "横軸",
				});
				helpers.drawArrow(originWorld, unitYWorld, {
					color: "#2a9d8f",
					width: 2.5,
					label: "縦軸",
				});
				helpers.drawPoint(originWorld, {
					color: "#f4a261",
					radius: 4.5,
					label: "(e, f)",
				});

				if (demoMode === "order") {
					// Inverse-map the dragged probe point back to local space
					const inverse = invertAffine2D(activeAffine);
					const localPoint = applyAffine(inverse, dragged);
					helpers.drawLine(dragged, localPoint, {
						color: "rgb(244 162 97 / 0.55)",
						dash: [4, 4],
					});
					helpers.drawPoint(localPoint, {
						color: "#2a9d8f",
						radius: 5.5,
						label: `逆算した元の点 (${Math.round(localPoint.x)}, ${Math.round(localPoint.y)})`,
					});
				} else {
					// Show the pinned SW corner in OBB resize mode
					const pinnedCorner = boxCorners[3];
					helpers.drawPoint(pinnedCorner, {
						color: "#3a86ff",
						radius: 6,
						label: "固定した反対のカド",
					});
				}
			}}
			footer={(handles) => {
				const dragged = handles.handlePoint ?? { x: 95, y: 65 };
				const currentAffine =
					demoMode === "order"
						? buildOrderAffine(order, angleDeg, scaleX, scaleY, moveX, moveY)
						: buildObbResizeAffine(angleDeg, dragged);
				const areaScale =
					currentAffine.a * currentAffine.d - currentAffine.b * currentAffine.c;

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-pink-500/30 bg-pink-500/10 p-2">
							<div className="font-semibold text-pink-700 dark:text-pink-300">
								横の1目盛りの行き先 (a, b)
							</div>
							<div className="font-mono text-sm">
								({currentAffine.a.toFixed(2)}, {currentAffine.b.toFixed(2)})
							</div>
						</div>
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								縦の1目盛りの行き先 (c, d)
							</div>
							<div className="font-mono text-sm">
								({currentAffine.c.toFixed(2)}, {currentAffine.d.toFixed(2)})
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								原点 (e, f) と面積の倍率
							</div>
							<div className="font-mono text-sm">
								({Math.round(currentAffine.e)}, {Math.round(currentAffine.f)})
								／ 面積 {areaScale.toFixed(2)} 倍
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

function buildHouseOutline(): Vec2[] {
	return [
		{ x: -45, y: -42 },
		{ x: 45, y: -42 },
		{ x: 45, y: 8 },
		{ x: 28, y: 20 },
		{ x: 28, y: 40 },
		{ x: 12, y: 40 },
		{ x: 12, y: 31 },
		{ x: 0, y: 42 },
		{ x: -45, y: 8 },
	];
}

function applyAffine(transform: Affine2D, point: Vec2): Vec2 {
	return {
		x: transform.a * point.x + transform.c * point.y + transform.e,
		y: transform.b * point.x + transform.d * point.y + transform.f,
	};
}

function composeAffine2D(
	secondTransform: Affine2D,
	firstTransform: Affine2D,
): Affine2D {
	return {
		a:
			secondTransform.a * firstTransform.a +
			secondTransform.c * firstTransform.b,
		b:
			secondTransform.b * firstTransform.a +
			secondTransform.d * firstTransform.b,
		c:
			secondTransform.a * firstTransform.c +
			secondTransform.c * firstTransform.d,
		d:
			secondTransform.b * firstTransform.c +
			secondTransform.d * firstTransform.d,
		e:
			secondTransform.a * firstTransform.e +
			secondTransform.c * firstTransform.f +
			secondTransform.e,
		f:
			secondTransform.b * firstTransform.e +
			secondTransform.d * firstTransform.f +
			secondTransform.f,
	};
}

function invertAffine2D(transform: Affine2D): Affine2D {
	const areaScale = transform.a * transform.d - transform.b * transform.c;
	if (Math.abs(areaScale) < 1e-9) {
		return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
	}
	return {
		a: transform.d / areaScale,
		b: -transform.b / areaScale,
		c: -transform.c / areaScale,
		d: transform.a / areaScale,
		e: (transform.c * transform.f - transform.d * transform.e) / areaScale,
		f: (transform.b * transform.e - transform.a * transform.f) / areaScale,
	};
}

function buildOrderAffine(
	order: TransformOrder,
	angleDeg: number,
	scaleX: number,
	scaleY: number,
	moveX: number,
	moveY: number,
): Affine2D {
	const radians = (angleDeg * Math.PI) / 180;
	const cosAngle = Math.cos(radians);
	const sinAngle = Math.sin(radians);

	const scaleAffine: Affine2D = {
		a: scaleX,
		b: 0,
		c: 0,
		d: scaleY,
		e: 0,
		f: 0,
	};
	const rotateAffine: Affine2D = {
		a: cosAngle,
		b: sinAngle,
		c: -sinAngle,
		d: cosAngle,
		e: 0,
		f: 0,
	};
	const moveAffine: Affine2D = {
		a: 1,
		b: 0,
		c: 0,
		d: 1,
		e: moveX,
		f: moveY,
	};

	const linearPart =
		order === "scale-then-rotate"
			? composeAffine2D(rotateAffine, scaleAffine)
			: composeAffine2D(scaleAffine, rotateAffine);
	return composeAffine2D(moveAffine, linearPart);
}

function buildObbResizeAffine(angleDeg: number, draggedWorld: Vec2): Affine2D {
	const radians = (angleDeg * Math.PI) / 180;
	const cosAngle = Math.cos(radians);
	const sinAngle = Math.sin(radians);

	// Keep the bottom-left corner (-55, -42) of the rotated frame anchored at (-65, -50)
	const anchorLocal: Vec2 = { x: -55, y: -42 };
	const anchorWorld: Vec2 = { x: -65, y: -50 };

	// Project the dragged corner onto the tilted axes to measure width and height
	const offsetWorldX = draggedWorld.x - anchorWorld.x;
	const offsetWorldY = draggedWorld.y - anchorWorld.y;
	const tiltedWidth = offsetWorldX * cosAngle + offsetWorldY * sinAngle;
	const tiltedHeight = -offsetWorldX * sinAngle + offsetWorldY * cosAngle;

	const baseWidth = 110;
	const baseHeight = 84;
	const nextScaleX = Math.abs(tiltedWidth) < 6 ? 0.05 : tiltedWidth / baseWidth;
	const nextScaleY =
		Math.abs(tiltedHeight) < 6 ? 0.05 : tiltedHeight / baseHeight;

	const a = cosAngle * nextScaleX;
	const b = sinAngle * nextScaleX;
	const c = -sinAngle * nextScaleY;
	const d = cosAngle * nextScaleY;

	// Adjust translation (e, f) so anchorLocal lands on anchorWorld (keepPointInPlace)
	const e = anchorWorld.x - (a * anchorLocal.x + c * anchorLocal.y);
	const f = anchorWorld.y - (b * anchorLocal.x + d * anchorLocal.y);

	return { a, b, c, d, e, f };
}

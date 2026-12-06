"use client";

import { useState } from "react";
import { InteractiveDemo } from "../_components/InteractiveDemo";
import type { CanvasHelpers, Vec2 } from "../_components/TutorialCanvas2D";

// lint-unused-ignore
export default function CoordinatesDemo() {
	const [zoom, setZoom] = useState(1);
	const [cameraX, setCameraX] = useState(0);
	const [cameraY, setCameraY] = useState(0);

	const width = 540;
	const height = 320;

	return (
		<InteractiveDemo
			title="青い点を動かして、3つの目盛りを見比べよう"
			hint="青い丸をドラッグしたり、ズームのつまみを動かしたりしてみてね"
			width={width}
			height={height}
			onReset={() => {
				setZoom(1);
				setCameraX(0);
				setCameraY(0);
			}}
			initialHandles={[
				{ id: "point", x: 100, y: 60, label: "P", color: "#3a86ff" },
			]}
			controls={
				<div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-background p-3 text-xs sm:grid-cols-3">
					<label className="flex flex-col gap-1">
						<span>拡大率 (zoom): {zoom.toFixed(1)} 倍</span>
						<input
							type="range"
							min="0.5"
							max="2.5"
							step="0.1"
							value={zoom}
							onChange={(e) => setZoom(Number(e.target.value))}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span>カメラの横位置 (viewport.x): {cameraX}</span>
						<input
							type="range"
							min="-120"
							max="120"
							step="10"
							value={cameraX}
							onChange={(e) => setCameraX(Number(e.target.value))}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span>カメラの縦位置 (viewport.y): {cameraY}</span>
						<input
							type="range"
							min="-80"
							max="80"
							step="10"
							value={cameraY}
							onChange={(e) => setCameraY(Number(e.target.value))}
						/>
					</label>
				</div>
			}
			draw={(helpers: CanvasHelpers, handles: Record<string, Vec2>) => {
				const screenOriginWorld = helpers.screenToWorld({ x: 14, y: 14 });
				helpers.drawAxes({ gridSize: Math.max(20, 50 * zoom) });

				// Camera center marker
				helpers.drawPoint(
					{ x: -cameraX * zoom, y: -cameraY * zoom },
					{ color: "#f4a261", radius: 5, label: "World の原点 (0, 0)" },
				);

				// Screen top-left indicator
				helpers.drawPoint(screenOriginWorld, {
					color: "#e0457b",
					radius: 4,
					label: "画面の左上 Screen (0, 0)",
				});

				const targetPoint = handles.point ?? { x: 100, y: 60 };
				helpers.drawLine({ x: 0, y: targetPoint.y }, targetPoint, {
					color: "rgb(58 134 255 / 0.45)",
					dash: [4, 3],
				});
				helpers.drawLine({ x: targetPoint.x, y: 0 }, targetPoint, {
					color: "rgb(58 134 255 / 0.45)",
					dash: [4, 3],
				});
			}}
			footer={(handles) => {
				const canvasPos = handles.point ?? { x: 100, y: 60 };
				const screenX = Math.round(width / 2 + canvasPos.x);
				const screenY = Math.round(height / 2 - canvasPos.y);
				const worldX = ((screenX - width / 2) / zoom + cameraX).toFixed(1);
				const worldY = (-(screenY - height / 2) / zoom + cameraY).toFixed(1);
				const ndcX = ((canvasPos.x / (width / 2)) * 1).toFixed(2);
				const ndcY = ((canvasPos.y / (height / 2)) * 1).toFixed(2);

				return (
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
						<div className="rounded border border-pink-500/30 bg-pink-500/10 p-2">
							<div className="font-semibold text-pink-700 dark:text-pink-300">
								① 画面の目盛り (Screen)
							</div>
							<div className="font-mono text-sm">
								({screenX}, {screenY}) px
							</div>
							<div className="text-[11px] text-muted-foreground">
								左上が (0, 0)・下がプラス
							</div>
						</div>
						<div className="rounded border border-amber-500/30 bg-amber-500/10 p-2">
							<div className="font-semibold text-amber-800 dark:text-amber-300">
								② 絵の世界の目盛り (World)
							</div>
							<div className="font-mono text-sm">
								({worldX}, {worldY})
							</div>
							<div className="text-[11px] text-muted-foreground">
								数学のグラフと同じ・上がプラス
							</div>
						</div>
						<div className="rounded border border-emerald-500/30 bg-emerald-500/10 p-2">
							<div className="font-semibold text-emerald-800 dark:text-emerald-300">
								③ GPU専用の目盛り (NDC)
							</div>
							<div className="font-mono text-sm">
								({ndcX}, {ndcY})
							</div>
							<div className="text-[11px] text-muted-foreground">
								画面の端から端を −1 〜 +1 に圧縮
							</div>
						</div>
					</div>
				);
			}}
		/>
	);
}

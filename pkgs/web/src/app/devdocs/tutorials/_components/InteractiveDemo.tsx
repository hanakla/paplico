"use client";

import { Hand, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	type CanvasHelpers,
	TutorialCanvas2D,
	type Vec2,
} from "./TutorialCanvas2D";

export type DraggableHandle = {
	id: string;
	x: number;
	y: number;
	label?: string;
	color?: string;
};

// lint-unused-ignore
export function InteractiveDemo({
	title = "動かして確かめよう",
	hint = "丸い点をドラッグして動かしてみてね",
	width = 580,
	height = 340,
	worldUnit = 1,
	initialHandles = [],
	overrideHandles,
	overrideVersion = 0,
	onReset,
	draw,
	controls,
	footer,
	onCanvasClick,
	onStrokePoint,
}: {
	title?: string;
	hint?: string;
	width?: number;
	height?: number;
	worldUnit?: number;
	initialHandles?: DraggableHandle[];
	overrideHandles?: DraggableHandle[] | null;
	overrideVersion?: number;
	onReset?: () => void;
	draw: (
		helpers: CanvasHelpers,
		handles: Record<string, Vec2>,
		activeId: string | null,
	) => void;
	controls?: React.ReactNode;
	footer?: (handles: Record<string, Vec2>) => React.ReactNode;
	onCanvasClick?: (world: Vec2, screen: Vec2) => void;
	onStrokePoint?: (world: Vec2, phase: "down" | "move" | "up") => void;
}) {
	const [handles, setHandles] = useState<DraggableHandle[]>(() =>
		cloneHandles(overrideHandles ?? initialHandles),
	);
	const [activeId, setActiveId] = useState<string | null>(null);

	const initialSignature = serializeHandles(initialHandles);
	const overrideSignature = overrideHandles
		? `${overrideVersion}:${serializeHandles(overrideHandles)}`
		: "";

	// Sync handles when initialHandles changes (e.g., switching demo presets/tabs)
	// biome-ignore lint/correctness/useExhaustiveDependencies: synced by serialized value signature
	useEffect(() => {
		setHandles(cloneHandles(initialHandles));
		setActiveId(null);
	}, [initialSignature]);

	// Apply imperative handle updates (e.g., alignment buttons) without mutating initialHandles
	// biome-ignore lint/correctness/useExhaustiveDependencies: synced by serialized value signature
	useEffect(() => {
		if (!overrideHandles) return;
		setHandles(cloneHandles(overrideHandles));
		setActiveId(null);
	}, [overrideSignature]);

	const handleMap: Record<string, Vec2> = {};
	for (const h of handles) {
		handleMap[h.id] = { x: h.x, y: h.y };
	}

	const handleReset = useEventCallback(() => {
		setHandles(cloneHandles(initialHandles));
		setActiveId(null);
		onReset?.();
	});

	const handlePointer = useEventCallback(
		(world: Vec2, screen: Vec2, phase: "down" | "move" | "up") => {
			if (onStrokePoint) {
				onStrokePoint(world, phase);
				return;
			}

			if (phase === "down") {
				const hitRadiusWorld = 18 / worldUnit;
				let bestId: string | null = null;
				let bestDist = hitRadiusWorld;
				for (const h of handles) {
					const d = Math.hypot(h.x - world.x, h.y - world.y);
					if (d <= bestDist) {
						bestDist = d;
						bestId = h.id;
					}
				}
				if (bestId) {
					setActiveId(bestId);
					return;
				}
				onCanvasClick?.(world, screen);
				return;
			}

			if (phase === "move" && activeId) {
				const maxX = width / 2 / worldUnit - 8 / worldUnit;
				const maxY = height / 2 / worldUnit - 8 / worldUnit;
				const nx = Math.max(-maxX, Math.min(maxX, Math.round(world.x)));
				const ny = Math.max(-maxY, Math.min(maxY, Math.round(world.y)));
				setHandles((prev) =>
					prev.map((h) => (h.id === activeId ? { ...h, x: nx, y: ny } : h)),
				);
				return;
			}

			if (phase === "up") {
				setActiveId(null);
			}
		},
	);

	const showResetButton = initialHandles.length > 0 || Boolean(onReset);

	return (
		<div className="my-5 rounded-xl border border-border bg-muted/55 p-4">
			<div className="mb-3 flex flex-wrap items-start justify-between gap-2">
				<div className="flex flex-col gap-0.5">
					<div className="flex items-center gap-2 text-sm font-semibold text-foreground">
						<Hand
							size={16}
							className="shrink-0 text-sky-700 dark:text-sky-300"
						/>
						<span>{title}</span>
					</div>
					{hint && (
						<span className="pl-6 text-xs text-muted-foreground">{hint}</span>
					)}
				</div>
				{showResetButton && (
					<button
						type="button"
						onClick={handleReset}
						className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-muted-hover active:bg-muted-active"
					>
						<RotateCcw size={12} />
						最初の位置に戻す
					</button>
				)}
			</div>

			{controls && <div className="mb-3">{controls}</div>}

			<div className="flex flex-col items-center">
				<TutorialCanvas2D
					width={width}
					height={height}
					worldUnit={worldUnit}
					draw={(helpers) => {
						draw(helpers, handleMap, activeId);
						for (const h of handles) {
							helpers.drawHandle(
								{ x: h.x, y: h.y },
								{
									color: h.color ?? "#2563eb",
									label: h.label,
									active: h.id === activeId,
								},
							);
						}
					}}
					onPointerWorld={handlePointer}
					className={
						activeId
							? "cursor-grabbing"
							: handles.length > 0 || onCanvasClick || onStrokePoint
								? "cursor-pointer"
								: ""
					}
				/>
			</div>

			{footer && (
				<div className="mt-3 rounded-lg border border-border bg-background px-3 py-2.5 text-xs text-foreground">
					{footer(handleMap)}
				</div>
			)}
		</div>
	);
}

function cloneHandles(list: DraggableHandle[]): DraggableHandle[] {
	return list.map((item) => ({ ...item }));
}

function serializeHandles(list: DraggableHandle[]): string {
	return list
		.map((item) => `${item.id}:${item.x},${item.y}:${item.label ?? ""}`)
		.join("|");
}

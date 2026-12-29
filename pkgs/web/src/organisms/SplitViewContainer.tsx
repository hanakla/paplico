"use client";

import type { Paplico } from "@paplico/core";
import { useRef, useState } from "react";
import { ResizeHandle } from "@/components/ResizeHandle";
import { useEventCallback } from "@/utils/hooks";
import { CanvasPane } from "./CanvasPane";

interface SplitViewContainerProps {
	paplico: Paplico;
	primaryTargetId: string;
	direction?: "horizontal" | "vertical";
}

export function SplitViewContainer({
	paplico,
	primaryTargetId,
	direction = "horizontal",
}: SplitViewContainerProps) {
	const [splitRatio, setSplitRatio] = useState(0.5);
	const containerRef = useRef<HTMLDivElement>(null);
	const isDragging = useRef(false);

	const handleDragStart = useEventCallback((e: React.PointerEvent) => {
		isDragging.current = true;
		e.currentTarget.setPointerCapture(e.pointerId);
	});

	const handleDragMove = useEventCallback((e: React.PointerEvent) => {
		if (!isDragging.current || !containerRef.current) return;

		const rect = containerRef.current.getBoundingClientRect();
		const ratio =
			direction === "horizontal"
				? (e.clientX - rect.left) / rect.width
				: (e.clientY - rect.top) / rect.height;

		setSplitRatio(Math.max(0.2, Math.min(0.8, ratio)));
	});

	const handleDragEnd = useEventCallback(() => {
		isDragging.current = false;
	});

	const isHorizontal = direction === "horizontal";
	const firstSize = `${splitRatio * 100}%`;
	const secondSize = `${(1 - splitRatio) * 100}%`;

	return (
		<div
			ref={containerRef}
			className="w-full h-full flex"
			style={{ flexDirection: isHorizontal ? "row" : "column" }}
		>
			<div style={{ [isHorizontal ? "width" : "height"]: firstSize }}>
				<CanvasPane paplico={paplico} targetId={primaryTargetId} isPrimary />
			</div>

			<div
				className={`relative ${isHorizontal ? "w-1" : "h-1"} bg-border/50 shrink-0`}
			>
				<ResizeHandle
					placement={isHorizontal ? "column" : "row"}
					onPointerDown={handleDragStart}
					onPointerMove={handleDragMove}
					onPointerUp={handleDragEnd}
				/>
			</div>

			<div style={{ [isHorizontal ? "width" : "height"]: secondSize }}>
				<CanvasPane paplico={paplico} />
			</div>
		</div>
	);
}

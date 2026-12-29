"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";
import { ResizeHandle } from "./ResizeHandle";

type Direction = "top" | "right" | "bottom" | "left";

const isHorizontal = (dir: Direction) => dir === "left" || dir === "right";

// lint-unused-ignore
export function Resizable({
	dir,
	defaultSize,
	minSize = 80,
	maxSize = 600,
	limit = "size",
	showHandle = true,
	className,
	onSizeChange,
	children,
}: {
	dir: Direction;
	/** null leaves the box to its content until the user drags it */
	defaultSize: number | null;
	minSize?: number;
	maxSize?: number;
	/** "size" pins the box to the dragged value; "max" caps it there, so content
	 *  smaller than the value keeps the size it asks for */
	limit?: "size" | "max";
	/** false leaves only the edge strip to drag, with no pill drawn on it */
	showHandle?: boolean;
	className?: string;
	onSizeChange?: (size: number) => void;
	children: ReactNode;
}) {
	const [size, setSize] = useState(defaultSize);
	const containerRef = useRef<HTMLDivElement>(null);
	const dragRef = useRef<{
		startPos: number;
		startSize: number;
		sign: number;
	} | null>(null);

	// A size restored from persisted settings can land after the first render.
	useEffect(() => {
		if (dragRef.current) return;
		setSize(defaultSize);
	}, [defaultSize]);

	const handlePointerDown = useEventCallback((e: React.PointerEvent) => {
		e.preventDefault();
		e.stopPropagation();

		// The rendered size, not the stored one: under "max" the box can be
		// smaller than the value the drag is nominally continuing from.
		const rect = containerRef.current?.getBoundingClientRect();
		dragRef.current = {
			startPos: isHorizontal(dir) ? e.clientX : e.clientY,
			startSize: (isHorizontal(dir) ? rect?.width : rect?.height) ?? minSize,
			sign: dir === "top" || dir === "left" ? -1 : 1,
		};

		e.currentTarget.setPointerCapture(e.pointerId);
		document.body.style.cursor = isHorizontal(dir)
			? "col-resize"
			: "row-resize";
		document.body.style.userSelect = "none";
	});

	const handlePointerMove = useEventCallback((e: React.PointerEvent) => {
		if (!dragRef.current) return;

		const currentPos = isHorizontal(dir) ? e.clientX : e.clientY;
		const delta =
			(currentPos - dragRef.current.startPos) * dragRef.current.sign;
		const nextSize = Math.max(
			minSize,
			Math.min(maxSize, dragRef.current.startSize + delta),
		);
		setSize(nextSize);
		onSizeChange?.(nextSize);
	});

	const handlePointerUp = useEventCallback((e: React.PointerEvent) => {
		if (!dragRef.current) return;

		dragRef.current = null;
		e.currentTarget.releasePointerCapture(e.pointerId);
		document.body.style.cursor = "";
		document.body.style.userSelect = "";
	});

	const sizeProperty = isHorizontal(dir)
		? limit === "max"
			? "maxWidth"
			: "width"
		: limit === "max"
			? "maxHeight"
			: "height";
	const sizeStyle = size == null ? undefined : { [sizeProperty]: size };

	return (
		<div
			ref={containerRef}
			className={twm("relative", className)}
			style={sizeStyle}
		>
			{children}

			<ResizeHandle
				placement={dir}
				showPill={showHandle}
				onPointerDown={handlePointerDown}
				onPointerMove={handlePointerMove}
				onPointerUp={handlePointerUp}
			/>
		</div>
	);
}

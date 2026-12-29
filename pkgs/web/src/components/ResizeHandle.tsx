import type { PointerEventHandler } from "react";

/** An edge of the resized box, or the divider the handle fills: "column" is a
 *  vertical divider between left and right boxes, "row" a horizontal one */
type Placement = "top" | "right" | "bottom" | "left" | "column" | "row";

const STRIP_CLASSES: Record<Placement, string> = {
	top: "left-0 right-0 top-0 h-1 cursor-row-resize",
	bottom: "left-0 right-0 bottom-0 h-1 cursor-row-resize",
	left: "top-0 bottom-0 left-0 w-1 cursor-col-resize",
	right: "top-0 bottom-0 right-0 w-1 cursor-col-resize",
	column: "inset-0 cursor-col-resize",
	row: "inset-0 cursor-row-resize",
};

const PILL_CLASSES: Record<Placement, string> = {
	top: "left-1/2 -translate-x-1/2 top-0 -translate-y-1/2 w-8 h-1 rounded-full cursor-row-resize",
	bottom:
		"left-1/2 -translate-x-1/2 bottom-0 translate-y-1/2 w-8 h-1 rounded-full cursor-row-resize",
	left: "top-1/2 -translate-y-1/2 left-0 -translate-x-1/2 h-8 w-1 rounded-full cursor-col-resize",
	right:
		"top-1/2 -translate-y-1/2 right-0 translate-x-1/2 h-8 w-1 rounded-full cursor-col-resize",
	column:
		"top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2 h-8 w-1 rounded-full cursor-col-resize",
	row: "left-1/2 -translate-x-1/2 top-1/2 -translate-y-1/2 w-8 h-1 rounded-full cursor-row-resize",
};

/** Draggable strip and pill, positioned inside the nearest positioned ancestor. */
export function ResizeHandle({
	placement,
	showPill = true,
	onPointerDown,
	onPointerMove,
	onPointerUp,
}: {
	placement: Placement;
	showPill?: boolean;
	onPointerDown: PointerEventHandler<HTMLDivElement>;
	onPointerMove: PointerEventHandler<HTMLDivElement>;
	onPointerUp: PointerEventHandler<HTMLDivElement>;
}) {
	return (
		<>
			<div
				className={`absolute touch-none pointer-events-auto ${STRIP_CLASSES[placement]} hover:bg-accent/30 active:bg-accent/50 transition-colors`}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
			/>

			{showPill && (
				<div
					className={`absolute touch-none pointer-events-auto ${PILL_CLASSES[placement]} bg-muted-foreground/40 hover:bg-accent/60 active:bg-accent transition-colors`}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={onPointerUp}
				/>
			)}
		</>
	);
}

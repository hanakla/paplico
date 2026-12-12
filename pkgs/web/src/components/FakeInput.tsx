import { MoveHorizontal } from "lucide-react";
import type React from "react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { tv } from "tailwind-variants";
import { useEventCallback } from "@/utils/hooks";
import { evaluateNumberExpression } from "@/utils/numberExpression";
import { toHalfWidth } from "@/utils/string";
import { Clickable } from "./Clickable";
import { Input } from "./Input";
import { Portal } from "./Portal";
import { Tooltip } from "./Tooltip";

const fakeInputStyles = tv({
	slots: {
		root: "relative cursor-text w-fit text-inherit",
		header: "shrink-0 select-none",
		display: "truncate underline decoration-dotted text-inherit",
		overlay: [
			"absolute top-0 z-10 w-fit h-auto p-1 bg-background text-foreground",
			"border-0 -translate-y-1/4 ring-2 ring-accent rounded shadow-2xl outline-none",
			"animate-overlay-in origin-center",
			"placeholder:text-foreground/40",
		],
	},
	variants: {
		$size: {
			xs: { root: "type-value", overlay: "text-base" },
			sm: { root: "text-xs", overlay: "text-base" },
			md: { root: "text-sm", overlay: "text-base" },
			lg: { root: "text-base", overlay: "text-base" },
		},
		$side: {
			start: { display: "text-left", overlay: "left-0 text-left" },
			end: { display: "text-right", overlay: "right-0 text-right" },
		},
		$number: {
			true: { root: "cursor-ew-resize", display: "select-none" },
		},
		$header: {
			true: { root: "flex items-center gap-1.5", display: "min-w-0" },
		},
	},
	defaultVariants: {
		$size: "md",
	},
});

/** Pixels of horizontal drag per `step` increment when scrubbing a number. */
const SCRUB_PX_PER_STEP = 3;
/** Scrub sensitivity + snap-resolution multiplier while Ctrl is held. */
const SCRUB_FINE_MULTIPLIER = 0.1;
/** Minimum distance kept between the popup editor and the viewport edges. */
const OVERLAY_VIEWPORT_MARGIN = 8;

type FakeInputProps = {
	value?: string | null;
	placeholder?: string;
	onChange: (value: string | undefined) => void;
	/**
	 * Runs after `onChange` when an edit ends: the editor commits a new value,
	 * the pointer is released after a scrub, or a held arrow key is released.
	 */
	onValueCommitted?: (value: string | undefined) => void;
	type?: React.HTMLInputTypeAttribute;
	step?: number | string;
	/** Clamp bounds applied to scrubbing and arrow-key adjustments. */
	min?: number;
	max?: number;
	unit?: string;
	/**
	 * Shown before the value. A numeric field scrubs from it as from the
	 * value, but a press on it never opens the editor.
	 */
	header?: React.ReactNode;
	/** Shown in a tooltip while the pointer rests on the header. */
	headerTooltip?: React.ReactNode;
	disabled?: boolean;
	$size?: "xs" | "sm" | "md" | "lg";
	$behaviour?: "default" | "click";
	$side?: "start" | "end";
	$delay?: number;
	/** Opens the editor when it turns true and commits it when it turns false. */
	editing?: boolean;
	/** Reports the editor opening and closing, including by click and Escape. */
	onEditingChange?: (editing: boolean) => void;
	/** Runs before the built-in keys of the editor. Preventing the default skips them. */
	onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
	className?: string;
	"aria-label"?: string;
};

export const FakeInput = memo(FakeInputRoot);

export namespace FakeInput {
	export type Props = FakeInputProps;
}

function FakeInputRoot({
	value,
	placeholder,
	onChange,
	onValueCommitted,
	type,
	step,
	min,
	max,
	unit,
	header,
	headerTooltip,
	disabled,
	$size,
	$behaviour = "default",
	$side,
	$delay = 500,
	editing,
	onEditingChange,
	onKeyDown,
	className,
	"aria-label": ariaLabel,
}: FakeInputProps) {
	const inputRef = useRef<HTMLInputElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const headerRef = useRef<HTMLSpanElement>(null);
	const displayRef = useRef<HTMLSpanElement>(null);
	const [isEditing, setIsEditingState] = useState(false);
	const setIsEditing = useEventCallback((next: boolean) => {
		setIsEditingState(next);
		onEditingChange?.(next);
	});
	// Screen rect of the root, captured when editing starts. The portal host
	// replicates this box so the overlay's absolute positioning keeps anchoring
	// to the same spot as the inline version did.
	const [overlayRect, setOverlayRect] = useState<{
		top: number;
		left: number;
		width: number;
		height: number;
	} | null>(null);
	const [editValue, setEditValue] = useState(value ?? "");
	const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	// `travel` is the horizontal distance dragged since `value` was read. It is
	// summed from each move because a locked pointer reports no position.
	const scrubStart = useRef<{
		lastX: number;
		y: number;
		travel: number;
		value: number;
		fine: boolean;
	} | null>(null);
	// Where the stand-in cursor is drawn; set only while the pointer is locked.
	const [lockedCursor, setLockedCursor] = useState<{
		x: number;
		y: number;
	} | null>(null);
	const didScrub = useRef(false);
	// The last value a scrub or an arrow key sent, reported when that edit ends
	const uncommitted = useRef<string | null>(null);

	const isNumber = type === "number";

	const displayText = value || placeholder || "";
	const numericValue = value ? Number(value) : Number.NaN;
	// An empty field, such as a mixed selection, has no number to scrub from,
	// so it starts at min, or at 0 when the field has no finite min.
	const scrubBase = Number.isFinite(numericValue)
		? numericValue
		: min !== undefined && Number.isFinite(min)
			? min
			: 0;

	const finishEdit = useEventCallback(() => {
		setIsEditing(false);
		const trimmed = editValue.trim();
		const next = trimmed && isNumber ? resolveNumberInput(trimmed) : trimmed;

		// A numeric field takes numbers only, so a typo like `12px` restores the
		// current value rather than reaching the callback.
		if (next == null) {
			setEditValue(value ?? "");
			return;
		}

		if (next && next !== value) {
			onChange(next);
			onValueCommitted?.(next);
		} else if (!next && value) {
			onChange(undefined);
			onValueCommitted?.(undefined);
		}
		setEditValue(next || value || "");
	});

	const startEdit = useEventCallback(() => {
		// With a header the editor covers the value only.
		const rect = (
			header == null ? rootRef : displayRef
		).current?.getBoundingClientRect();
		if (rect) {
			setOverlayRect({
				top: rect.top,
				left: rect.left,
				width: rect.width,
				height: rect.height,
			});
		}
		setEditValue(value ?? "");
		setIsEditing(true);
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: follows the editing prop only; startEdit and finishEdit are stable (useEventCallback)
	useEffect(() => {
		if (editing === undefined || editing === isEditing) return;
		if (editing) startEdit();
		else finishEdit();
	}, [editing]);

	const clearLongPress = useEventCallback(() => {
		if (longPressTimer.current) {
			clearTimeout(longPressTimer.current);
			longPressTimer.current = null;
		}
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: clearLongPress is stable (useEventCallback)
	useEffect(() => {
		if (disabled && isEditing) {
			setIsEditing(false);
			clearLongPress();
		}
	}, [disabled]);

	const handlePointerDown = useEventCallback(() => {
		clearLongPress();

		longPressTimer.current = setTimeout(() => {
			longPressTimer.current = null;
			startEdit();
		}, $delay);
	});

	// type="number": drag horizontally to scrub the value. A move past the
	// threshold becomes a scrub; a stationary press still opens the editor
	// (long press / double click in default mode, a click in click mode).
	const beginScrub = useEventCallback((e: React.PointerEvent) => {
		if (!isNumber) return;
		scrubStart.current = {
			lastX: e.clientX,
			y: e.clientY,
			travel: 0,
			value: scrubBase,
			fine: e.ctrlKey,
		};
		didScrub.current = false;
		try {
			(e.currentTarget as Element).setPointerCapture(e.pointerId);
		} catch {}
	});

	const handleNumberPointerDown = useEventCallback((e: React.PointerEvent) => {
		beginScrub(e);
		if (!isOnHeader(e)) handlePointerDown();
	});

	const handlePointerMove = useEventCallback((e: React.PointerEvent) => {
		if (!isNumber || !scrubStart.current) return;
		// Holding Ctrl scrubs finer (0.1× sensitivity and snap resolution).
		// Rebase the anchor when Ctrl toggles mid-drag so the value doesn't jump
		// from re-scaling the whole delta.
		const locked = document.pointerLockElement === rootRef.current;
		const moved = locked ? e.movementX : e.clientX - scrubStart.current.lastX;
		if (e.ctrlKey !== scrubStart.current.fine) {
			scrubStart.current = {
				lastX: e.clientX,
				y: scrubStart.current.y,
				travel: 0,
				value: scrubBase,
				fine: e.ctrlKey,
			};
		} else {
			scrubStart.current.lastX = e.clientX;
			scrubStart.current.travel += moved;
		}
		if (locked) {
			setLockedCursor(
				(cursor) =>
					cursor && {
						...cursor,
						x: wrapWithin(cursor.x + moved, window.innerWidth),
					},
			);
		}
		const dx = scrubStart.current.travel;
		if (!didScrub.current && Math.abs(dx) < 3) return;
		if (!didScrub.current && e.pointerType === "mouse") {
			// A mouse scrub locks the pointer so the drag never runs out of
			// screen. A refused lock leaves the scrub following the pointer.
			Promise.resolve(rootRef.current?.requestPointerLock?.()).catch(() => {});
		}
		didScrub.current = true;
		clearLongPress();
		const stepNum = Number(step) || 1;
		const fine = scrubStart.current.fine ? SCRUB_FINE_MULTIPLIER : 1;
		const raw =
			scrubStart.current.value + (dx / SCRUB_PX_PER_STEP) * stepNum * fine;
		const snap = stepNum * fine;
		let next = Math.round(raw / snap) * snap;
		if (min != null) next = Math.max(min, next);
		if (max != null) next = Math.min(max, next);
		const nextValue = String(Number(next.toFixed(6)));
		onChange(nextValue);
		uncommitted.current = nextValue;
	});

	const commitUncommitted = useEventCallback(() => {
		if (uncommitted.current == null) return;
		onValueCommitted?.(uncommitted.current);
		uncommitted.current = null;
	});

	const handleNumberPointerUp = useEventCallback((e: React.PointerEvent) => {
		if (isNumber && scrubStart.current) {
			try {
				(e.currentTarget as Element).releasePointerCapture(e.pointerId);
			} catch {}
			scrubStart.current = null;
		}
		releasePointerLock();
		clearLongPress();
		commitUncommitted();
	});

	const releasePointerLock = useEventCallback(() => {
		setLockedCursor(null);
		if (document.pointerLockElement === rootRef.current) {
			document.exitPointerLock();
		}
	});

	const handlePointerLockChange = useEventCallback(() => {
		if (document.pointerLockElement === rootRef.current) {
			// The lock is granted some time after the request, by when the
			// scrub may already be over.
			if (scrubStart.current) {
				setLockedCursor({
					x: scrubStart.current.lastX,
					y: scrubStart.current.y,
				});
			} else {
				document.exitPointerLock();
			}
			return;
		}
		// The browser can end the lock on its own, as on Escape; the scrub
		// ends there like on a release.
		if (!lockedCursor) return;
		setLockedCursor(null);
		scrubStart.current = null;
		commitUncommitted();
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: the handlers are stable (useEventCallback)
	useEffect(() => {
		if (!isNumber) return;
		document.addEventListener("pointerlockchange", handlePointerLockChange);
		return () => {
			document.removeEventListener(
				"pointerlockchange",
				handlePointerLockChange,
			);
		};
	}, [isNumber]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs on unmount only; releasePointerLock is stable (useEventCallback)
	useEffect(() => releasePointerLock, []);

	const isOnHeader = useEventCallback((e: React.SyntheticEvent) =>
		Boolean(headerRef.current?.contains(e.target as Node)),
	);

	const handleDoubleClick = useEventCallback((e: React.MouseEvent) => {
		e.stopPropagation();
		clearLongPress();
		if (isOnHeader(e)) return;
		startEdit();
	});

	// A click that ended a scrub already changed the value; only a plain
	// click opens the editor.
	const handleClickPointerUp = useEventCallback(
		(e: React.MouseEvent | React.PointerEvent) => {
			e.stopPropagation();
			if (didScrub.current) {
				didScrub.current = false;
				return;
			}
			if (isOnHeader(e)) return;
			startEdit();
		},
	);

	const handleChange = useEventCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			setEditValue(isNumber ? toHalfWidth(e.target.value) : e.target.value);
		},
	);

	const handleInputKeydown = useEventCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			e.stopPropagation();

			onKeyDown?.(e);
			if (e.defaultPrevented) return;
			if (
				isNumber &&
				!e.nativeEvent.isComposing &&
				(e.key === "ArrowUp" || e.key === "ArrowDown")
			) {
				e.preventDefault();
				const resolved = editValue.trim()
					? resolveNumberInput(editValue.trim())
					: String(scrubBase);
				if (resolved == null) return;
				setEditValue(
					stepNumber(
						Number(resolved),
						e.key === "ArrowUp" ? 1 : -1,
						step,
						e.shiftKey,
						min,
						max,
					),
				);
				return;
			}

			if (e.key === "Enter") finishEdit();
			if (e.key === "Escape") {
				setEditValue(value ?? "");
				setIsEditing(false);
			}
		},
	);

	const handleKeydown = useEventCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			e.stopPropagation();
			e.preventDefault();

			if (e.target === inputRef.current) return;
			if (disabled) return;
			if (
				isNumber &&
				!e.nativeEvent.isComposing &&
				(e.key === "ArrowUp" || e.key === "ArrowDown")
			) {
				const nextValue = stepNumber(
					scrubBase,
					e.key === "ArrowUp" ? 1 : -1,
					step,
					e.shiftKey,
					min,
					max,
				);
				onChange(nextValue);
				uncommitted.current = nextValue;
				return;
			}

			if ((!e.nativeEvent.isComposing && e.key === "Enter") || e.key === " ") {
				setEditValue(value ?? "");
				setIsEditing(true);
			}
		},
	);

	const stopPropagation = useEventCallback((e: React.SyntheticEvent) => {
		e.stopPropagation();
	});

	const updateOverlayPosition = useEventCallback(() => {
		const el = inputRef.current;
		if (!el || !overlayRect) return;

		const { shiftX, shiftY } = computeOverlayShift({
			anchorRect: overlayRect,
			inputWidth: el.offsetWidth,
			inputHeight: el.offsetHeight,
			side: $side,
			viewportWidth: window.innerWidth,
			viewportHeight: window.innerHeight,
		});

		if ($side === "end") {
			el.style.right = shiftX !== 0 ? `${-shiftX}px` : "";
			el.style.left = "";
		} else {
			el.style.left = shiftX !== 0 ? `${shiftX}px` : "";
			el.style.right = "";
		}
		el.style.top = shiftY !== 0 ? `${shiftY}px` : "";
	});

	const onInputMount = useEventCallback((el: HTMLInputElement | null) => {
		inputRef.current = el;

		if (!el) return;
		updateOverlayPosition();
		el.focus();
		el.select();
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: repositions whenever the anchor rect, side, or typed text width changes
	useLayoutEffect(() => {
		if (!isEditing) return;
		updateOverlayPosition();
	}, [isEditing, overlayRect, $side, editValue]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: updateOverlayPosition is stable (useEventCallback)
	useEffect(() => {
		if (!isEditing) return;
		window.addEventListener("resize", updateOverlayPosition);
		return () => window.removeEventListener("resize", updateOverlayPosition);
	}, [isEditing]);

	const isClickMode = $behaviour === "click";
	const {
		root,
		header: headerStyle,
		display,
		overlay,
	} = fakeInputStyles({
		$size,
		$side,
		$number: isNumber,
		$header: header != null,
	});

	return (
		<Clickable
			ref={rootRef}
			className={root({ className })}
			role={isNumber ? "spinbutton" : undefined}
			aria-label={ariaLabel}
			aria-valuenow={
				isNumber && Number.isFinite(numericValue) ? numericValue : undefined
			}
			aria-valuemin={isNumber ? min : undefined}
			aria-valuemax={isNumber ? max : undefined}
			onClick={disabled || isClickMode ? handleClickPointerUp : undefined}
			onKeyDown={handleKeydown}
			onKeyUp={commitUncommitted}
			onDoubleClick={disabled || isClickMode ? undefined : handleDoubleClick}
			onPointerDown={
				disabled
					? undefined
					: isClickMode
						? beginScrub
						: handleNumberPointerDown
			}
			onPointerMove={disabled || !isNumber ? undefined : handlePointerMove}
			onPointerUp={disabled ? undefined : handleNumberPointerUp}
			onPointerLeave={disabled || isClickMode ? undefined : clearLongPress}
		>
			{header != null && (
				<Tooltip
					content={headerTooltip}
					side="bottom"
					disabled={headerTooltip == null}
				>
					<span ref={headerRef} className={headerStyle()}>
						{header}
					</span>
				</Tooltip>
			)}
			<span ref={displayRef} className={display()}>
				{displayText}
				{unit && <span className="text-muted-foreground">{unit}</span>}
			</span>

			{isEditing && !disabled && (
				<Portal>
					<div
						className="fixed z-10 pointer-events-none"
						style={overlayRect ?? undefined}
					>
						<Input
							ref={onInputMount}
							type={isNumber ? "text" : type}
							inputMode={isNumber ? "decimal" : undefined}
							step={step}
							min={min}
							max={max}
							unit={unit}
							className={overlay({ className: "pointer-events-auto" })}
							value={editValue}
							placeholder={placeholder}
							onChange={handleChange}
							onBlur={finishEdit}
							onClick={stopPropagation}
							onPointerDown={stopPropagation}
							onKeyDown={handleInputKeydown}
						/>
					</div>
				</Portal>
			)}

			{lockedCursor && (
				<Portal>
					<MoveHorizontal
						size={16}
						className="fixed z-50 -translate-1/2 pointer-events-none text-foreground drop-shadow-sm drop-shadow-background"
						style={{ left: lockedCursor.x, top: lockedCursor.y }}
					/>
				</Portal>
			)}
		</Clickable>
	);
}

/**
 * Turn a numeric field's raw text into the value to commit, so a typed
 * expression like `12*3` lands as its result. Returns null when the text does
 * not read as a number.
 */
function resolveNumberInput(input: string): string | null {
	const evaluated = evaluateNumberExpression(input);
	if (evaluated == null) return null;

	return String(Number(evaluated.toFixed(6)));
}

function stepNumber(
	value: number,
	direction: number,
	step: FakeInputProps["step"],
	shiftKey: boolean,
	min?: number,
	max?: number,
): string {
	let next = value + direction * (Number(step) || 1) * (shiftKey ? 10 : 1);
	if (min != null) next = Math.max(min, next);
	if (max != null) next = Math.min(max, next);
	return String(Number(next.toFixed(6)));
}

/** `value` carried around the range 0..`size`, so leaving one edge enters the other. */
function wrapWithin(value: number, size: number): number {
	return ((value % size) + size) % size;
}

function computeOverlayShift({
	anchorRect,
	inputWidth,
	inputHeight,
	side,
	viewportWidth,
	viewportHeight,
	margin = OVERLAY_VIEWPORT_MARGIN,
}: {
	anchorRect: { top: number; left: number; width: number; height: number };
	inputWidth: number;
	inputHeight: number;
	side: FakeInputProps["$side"];
	viewportWidth: number;
	viewportHeight: number;
	margin?: number;
}): { shiftX: number; shiftY: number } {
	if (
		inputWidth <= 0 ||
		inputHeight <= 0 ||
		viewportWidth <= 0 ||
		viewportHeight <= 0
	) {
		return { shiftX: 0, shiftY: 0 };
	}

	const baseLeft =
		side === "end"
			? anchorRect.left + anchorRect.width - inputWidth
			: anchorRect.left;
	const baseRight = baseLeft + inputWidth;

	let shiftX = 0;
	const maxRight = viewportWidth - margin;
	if (inputWidth > viewportWidth - margin * 2) {
		shiftX = margin - baseLeft;
	} else if (baseLeft < margin) {
		shiftX = margin - baseLeft;
	} else if (baseRight > maxRight) {
		shiftX = maxRight - baseRight;
	}

	// `-translate-y-1/4` shifts the input up by 25% of its own height.
	const baseTop = anchorRect.top - inputHeight * 0.25;
	const baseBottom = baseTop + inputHeight;

	let shiftY = 0;
	const maxBottom = viewportHeight - margin;
	if (inputHeight > viewportHeight - margin * 2) {
		shiftY = margin - baseTop;
	} else if (baseTop < margin) {
		shiftY = margin - baseTop;
	} else if (baseBottom > maxBottom) {
		shiftY = maxBottom - baseBottom;
	}

	return { shiftX, shiftY };
}

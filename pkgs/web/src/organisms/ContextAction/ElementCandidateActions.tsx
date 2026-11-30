import type { AnyArtObject } from "@paplico/core/schema";
import { getFirstFill, getFirstStroke } from "@paplico/core/utils";
import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ColorSwatch } from "@/components/ColorSwatch";
import { usePaplico, usePaplicoStore } from "@/contexts/PaplicoContext";
import { useTranslation } from "@/locales";
import { getElementTypeLabel } from "@/organisms/LayerPanel";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";

/**
 * Elements under a long press of the select tool or eyedropper, front to
 * back. The row under the pointer outlines its element on the canvas. A
 * click or a pen chooses a row at once; a finger first outlines the row and
 * chooses it on a second tap, since a finger hides what it would choose.
 */
export function ElementCandidateActions({
	candidates,
}: {
	candidates: readonly { elementId: string; depth: number }[];
}) {
	const paplico = usePaplico();
	const snap = useSnapshot(usePaplicoStore());
	const [pressedOverId, setPressedOverId] = useState<string | null>(null);
	const [hoveredId, setHoveredId] = useState<string | null>(null);
	const [armedId, setArmedId] = useState<string | null>(null);
	const highlightedId = pressedOverId ?? hoveredId ?? armedId;

	const choose = useEventCallback((elementId: string, pointerType: string) => {
		if (pointerType === "touch" && armedId !== elementId) {
			setArmedId(elementId);
			return;
		}
		paplico.pickElementCandidate(elementId);
	});

	const handleRowLeave = useEventCallback((elementId: string) => {
		setHoveredId((id) => (id === elementId ? null : id));
	});

	useEffect(() => {
		if (!highlightedId) return;
		paplico.setHoveredElement(highlightedId);
		return () => paplico.clearHoveredElement(highlightedId);
	}, [paplico, highlightedId]);

	// The list opens while the press that opened it is still held, so that
	// press can be dragged onto a row and released to choose it. The canvas
	// holds the pointer capture meanwhile, hence the window listeners and the
	// lookup by position.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new candidate list comes from a new press, whose release must be listened for again
	useEffect(() => {
		const rowIdAt = (e: PointerEvent) =>
			document
				.elementFromPoint(e.clientX, e.clientY)
				?.closest<HTMLElement>("[data-element-candidate-id]")?.dataset
				.elementCandidateId ?? null;

		const handleMove = (e: PointerEvent) => {
			setPressedOverId(rowIdAt(e));
		};
		const handleUp = (e: PointerEvent) => {
			window.removeEventListener("pointermove", handleMove, { capture: true });
			setPressedOverId(null);
			const id = rowIdAt(e);
			if (id) choose(id, e.pointerType);
		};

		window.addEventListener("pointermove", handleMove, { capture: true });
		window.addEventListener("pointerup", handleUp, {
			capture: true,
			once: true,
		});
		return () => {
			window.removeEventListener("pointermove", handleMove, { capture: true });
			window.removeEventListener("pointerup", handleUp, { capture: true });
		};
	}, [paplico, candidates]);

	return (
		<div className="flex min-w-40 flex-col py-0.5">
			{candidates.map(({ elementId, depth }) => {
				const element = snap.document.objects[elementId] as
					| AnyArtObject
					| undefined;
				if (!element) return null;

				return (
					<CandidateRow
						key={elementId}
						element={element}
						depth={depth}
						marked={pressedOverId === elementId || armedId === elementId}
						onHover={setHoveredId}
						onLeave={handleRowLeave}
						onChoose={choose}
					/>
				);
			})}
		</div>
	);
}

/** One candidate, indented by how many listed containers hold it. */
function CandidateRow({
	element,
	depth,
	marked,
	onHover,
	onLeave,
	onChoose,
}: {
	element: AnyArtObject;
	depth: number;
	/** Pressed over, or armed by a first tap. */
	marked: boolean;
	onHover: (elementId: string) => void;
	onLeave: (elementId: string) => void;
	onChoose: (elementId: string, pointerType: string) => void;
}) {
	const t = useTranslation();
	const pointerTypeRef = useRef("");

	const handlePointerEnter = useEventCallback((e: React.PointerEvent) => {
		// A finger has no hover; it outlines a row by tapping it.
		if (e.pointerType !== "touch") onHover(element.id);
	});

	const handlePointerLeave = useEventCallback(() => {
		onLeave(element.id);
	});

	// A click carries no pointer type in every browser, so the press records it.
	const handlePointerDown = useEventCallback((e: React.PointerEvent) => {
		pointerTypeRef.current = e.pointerType;
	});

	const handleClick = useEventCallback(() => {
		onChoose(element.id, pointerTypeRef.current);
	});

	return (
		<button
			type="button"
			data-element-candidate-id={element.id}
			className={twm(
				"flex cursor-default items-center gap-2 rounded py-1 pr-3 text-sm text-foreground select-none hover:bg-muted-hover",
				marked && "bg-muted",
			)}
			style={{ paddingLeft: 8 + depth * 16 }}
			onPointerEnter={handlePointerEnter}
			onPointerLeave={handlePointerLeave}
			onPointerDown={handlePointerDown}
			onClick={handleClick}
		>
			<AppearanceSwatch element={element} />
			{element.name || getElementTypeLabel(element, t)}
		</button>
	);
}

/** Fill in the back corner, stroke in the front corner, as in the toolbar swatch. */
function AppearanceSwatch({ element }: { element: AnyArtObject }) {
	return (
		<span className="relative size-5.5 flex-none">
			<ColorSwatch
				color={getFirstFill(element.filters)?.paramData.params.fill ?? null}
				variant="fill"
				size={15}
				className="absolute top-0 left-0 ring-1 ring-border"
			/>
			<ColorSwatch
				color={
					getFirstStroke(element.filters)?.paramData.params.strokeColor ?? null
				}
				variant="stroke"
				size={15}
				className="absolute right-0 bottom-0 ring-1 ring-border"
			/>
		</span>
	);
}

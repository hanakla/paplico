import { useEffect, useState } from "react";
import { usePaplicoMaybe } from "@/contexts/PaplicoContext";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";

export function ShiftButtonOverlay({ className }: { className?: string }) {
	const paplico = usePaplicoMaybe();
	const [pressed, setPressed] = useState(
		() => paplico?.virtualShiftKey ?? false,
	);

	const handlePointerDown = useEventCallback((e: React.PointerEvent) => {
		if (e.button !== 0) return;
		e.stopPropagation();
		e.preventDefault();

		const next = !pressed;
		setPressed(next);
		paplico?.setVirtualShiftKey(next);
	});

	useEffect(() => {
		setPressed(paplico?.virtualShiftKey ?? false);

		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Shift") setPressed(true);
		};
		const handleKeyUp = (e: KeyboardEvent) => {
			if (e.key === "Shift") {
				setPressed(false);
				paplico?.setVirtualShiftKey(false);
			}
		};
		const handleBlur = () => {
			if (!paplico?.virtualShiftKey) {
				setPressed(false);
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("keyup", handleKeyUp);
		window.addEventListener("blur", handleBlur);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("keyup", handleKeyUp);
			window.removeEventListener("blur", handleBlur);
		};
	}, [paplico]);

	return (
		<button
			type="button"
			aria-pressed={pressed}
			className={twm(
				"flex items-center justify-center h-11 w-24",
				"rounded-lg text-base backdrop-liquid drop-shadow-md transition-all duration-150 select-none touch-none pointer-events-auto",
				"outline-4 outline-offset-0 outline-transparent",
				pressed
					? "bg-virtual-shiftkey text-virtual-shiftkey-foreground outline-virtual-shiftkey outline-offset-4"
					: "bg-virtual-shiftkey text-virtual-shiftkey-foreground hover:bg-virtual-shiftkey-hover",
				className,
			)}
			onPointerDown={handlePointerDown}
		>
			SHIFT
		</button>
	);
}

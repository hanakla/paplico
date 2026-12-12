"use client";

import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
	tauriCloseWindow,
	tauriMinimizeWindow,
	tauriSubscribeWindowMaximized,
	tauriToggleMaximizeWindow,
} from "@/infra/windowControls.tauri";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { detectWindowsTauri, IS_TAURI_ENV } from "@/utils/platform";

export function WindowsWindowControls() {
	const t = useTranslation();
	const [isMaximized, setIsMaximized] = useState(false);

	useEffect(() => {
		if (!IS_TAURI_ENV || !detectWindowsTauri()) return;
		return tauriSubscribeWindowMaximized(setIsMaximized);
	}, []);

	const handleMinimize = useEventCallback(() => {
		void tauriMinimizeWindow();
	});
	const handleToggleMaximize = useEventCallback(() => {
		void tauriToggleMaximizeWindow();
	});
	const handleClose = useEventCallback(() => {
		void tauriCloseWindow();
	});

	const maximizeLabel = isMaximized
		? t("menubar.windowRestore")
		: t("menubar.windowMaximize");

	return (
		<div className="hidden tauri-win:flex fixed top-0 right-0 z-[10000] h-10.5 items-stretch overflow-hidden rounded-bl-lg pointer-events-auto">
			<button
				type="button"
				aria-label={t("menubar.windowMinimize")}
				title={t("menubar.windowMinimize")}
				onPointerDown={stopPropagation}
				onMouseDown={stopPropagation}
				onClick={handleMinimize}
				className="flex w-11.5 items-center justify-center text-foreground/80 transition-colors hover:bg-foreground/10 hover:text-foreground active:bg-foreground/15"
			>
				<Minus size={14} strokeWidth={1.75} />
			</button>
			<button
				type="button"
				aria-label={maximizeLabel}
				title={maximizeLabel}
				onPointerDown={stopPropagation}
				onMouseDown={stopPropagation}
				onClick={handleToggleMaximize}
				className="flex w-11.5 items-center justify-center text-foreground/80 transition-colors hover:bg-foreground/10 hover:text-foreground active:bg-foreground/15"
			>
				{isMaximized ? (
					<Copy size={12} strokeWidth={1.75} className="-scale-x-100" />
				) : (
					<Square size={11} strokeWidth={1.75} />
				)}
			</button>
			<button
				type="button"
				aria-label={t("menubar.windowClose")}
				title={t("menubar.windowClose")}
				onPointerDown={stopPropagation}
				onMouseDown={stopPropagation}
				onClick={handleClose}
				className="flex w-11.5 items-center justify-center text-foreground/80 transition-colors hover:bg-[#e81123] hover:text-white active:bg-[#e81123]/80"
			>
				<X size={14} strokeWidth={1.75} />
			</button>
		</div>
	);
}

function stopPropagation(e: React.SyntheticEvent): void {
	e.stopPropagation();
}

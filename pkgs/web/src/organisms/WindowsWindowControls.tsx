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
import { detectWindowsTauri, IS_TAURI_ENV } from "@/utils/platform";

export function WindowsWindowControls() {
	const t = useTranslation();
	const [isMaximized, setIsMaximized] = useState(false);

	useEffect(() => {
		if (!IS_TAURI_ENV || !detectWindowsTauri()) return;
		return tauriSubscribeWindowMaximized(setIsMaximized);
	}, []);

	const maximizeLabel = isMaximized
		? t("menubar.windowRestore")
		: t("menubar.windowMaximize");

	return (
		<div className="hidden tauri-win:flex items-stretch self-stretch ml-2 shrink-0">
			<button
				type="button"
				aria-label={t("menubar.windowMinimize")}
				title={t("menubar.windowMinimize")}
				onClick={() => void tauriMinimizeWindow()}
				className="flex w-11.5 items-center justify-center text-foreground/80 transition-colors hover:bg-foreground/10 hover:text-foreground active:bg-foreground/15"
			>
				<Minus size={14} strokeWidth={1.75} />
			</button>
			<button
				type="button"
				aria-label={maximizeLabel}
				title={maximizeLabel}
				onClick={() => void tauriToggleMaximizeWindow()}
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
				onClick={() => void tauriCloseWindow()}
				className="flex w-11.5 items-center justify-center text-foreground/80 transition-colors hover:bg-[#e81123] hover:text-white active:bg-[#e81123]/80"
			>
				<X size={14} strokeWidth={1.75} />
			</button>
		</div>
	);
}

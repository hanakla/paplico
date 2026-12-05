import type { Paplico } from "@paplico/core";
import {
	confirmCloseApp,
	hasUnsavedAppChanges,
} from "@/dialogs/CloseDocumentDialog";
import {
	tauriCancelQuit,
	tauriCountPendingQuitWindows,
	tauriQuitDiscardingAll,
} from "@/infra/appQuit.tauri";
import { useAsyncEffect, useEventCallback } from "@/utils/hooks";
import { IS_TAURI_ENV } from "@/utils/platform";

/**
 * Prompts before closing the tab or window when either the in-app document or
 * the linked file has unsaved changes.
 */
export function useUnsavedCloseGuard(
	paplico: Paplico | null,
	documentName: string,
): void {
	const confirmClose = useEventCallback(
		(p: Paplico, onDiscardAll?: () => void) =>
			confirmCloseApp(p, documentName, { onDiscardAll }),
	);

	useAsyncEffect(
		async (signal) => {
			let isClosingConfirmed = false;
			let isPrompting = false;

			window.addEventListener(
				"beforeunload",
				(event) => {
					if (isClosingConfirmed || !hasUnsavedAppChanges()) return;
					event.preventDefault();
					event.returnValue = "";
				},
				{ signal },
			);

			if (!IS_TAURI_ENV) return;

			const { getCurrentWindow } = await import("@tauri-apps/api/window");
			if (signal.aborted) return;

			const currentWindow = getCurrentWindow();
			const stop = await currentWindow.onCloseRequested(async (event) => {
				if (isClosingConfirmed) return;
				if (isPrompting) {
					event.preventDefault();
					return;
				}
				if (!paplico || !hasUnsavedAppChanges()) {
					isClosingConfirmed = true;
					return;
				}

				isPrompting = true;
				try {
					// Quitting closes windows in turn, so the prompt may land in a
					// minimized or background window
					await currentWindow.unminimize();
					await currentWindow.show();
					await currentWindow.setFocus();

					const othersPending = (await tauriCountPendingQuitWindows()) > 0;
					const allowed = await confirmClose(
						paplico,
						othersPending ? () => void tauriQuitDiscardingAll() : undefined,
					);
					if (allowed) {
						isClosingConfirmed = true;
					} else {
						event.preventDefault();
						await tauriCancelQuit();
					}
				} finally {
					isPrompting = false;
				}
			});

			if (signal.aborted) {
				stop();
			} else {
				signal.addEventListener("abort", stop);
			}
		},
		[paplico],
	);
}

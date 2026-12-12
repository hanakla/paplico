/** Minimizes the current desktop window. */
export async function tauriMinimizeWindow(): Promise<void> {
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	await getCurrentWindow().minimize();
}

/** Toggles the current desktop window between maximized and restored states. */
export async function tauriToggleMaximizeWindow(): Promise<void> {
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	await getCurrentWindow().toggleMaximize();
}

/**
 * Requests closing the current desktop window. Fires `onCloseRequested`, so
 * the unsaved-changes guard runs the same way as the OS close button.
 */
export async function tauriCloseWindow(): Promise<void> {
	const { getCurrentWindow } = await import("@tauri-apps/api/window");
	await getCurrentWindow().close();
}

/**
 * Reports whether the current desktop window is maximized, initially and on
 * every resize, returning a cleanup function that unsubscribes.
 */
export function tauriSubscribeWindowMaximized(
	onChange: (maximized: boolean) => void,
): () => void {
	let disposed = false;
	let unlisten: (() => void) | undefined;

	const sync = async () => {
		const { getCurrentWindow } = await import("@tauri-apps/api/window");
		if (disposed) return;

		const currentWindow = getCurrentWindow();
		const notify = async () => {
			const maximized = await currentWindow.isMaximized();
			if (!disposed) onChange(maximized);
		};

		await notify();
		if (disposed) return;

		const stop = await currentWindow.onResized(() => {
			void notify();
		});
		if (disposed) {
			stop();
		} else {
			unlisten = stop;
		}
	};

	void sync();

	return () => {
		disposed = true;
		unlisten?.();
	};
}

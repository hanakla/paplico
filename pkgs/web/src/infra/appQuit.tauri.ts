/** Number of windows the desktop app will ask after the one being closed. */
export async function tauriCountPendingQuitWindows(): Promise<number> {
	const { invoke } = await import("@tauri-apps/api/core");
	return invoke<number>("app_quit_pending_count");
}

/** Stops an app quit in progress, keeping the remaining windows open. */
export async function tauriCancelQuit(): Promise<void> {
	const { invoke } = await import("@tauri-apps/api/core");
	await invoke("app_quit_cancel");
}

/** Quits the desktop app right away without asking the remaining windows. */
export async function tauriQuitDiscardingAll(): Promise<void> {
	const { invoke } = await import("@tauri-apps/api/core");
	await invoke("app_quit_discarding_all");
}

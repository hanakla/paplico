export const IS_TAURI_ENV =
	process.env.NODE_ENV === "development"
		? navigator.userAgent.includes("PaplicoDesktop")
		: process.env.IS_TAURI_ENV === "1";

export function detectSafariBrowser(): boolean {
	if (typeof navigator === "undefined") return false;

	const ua = navigator.userAgent;
	const isSafariTokenPresent = ua.includes("Safari/");
	const isExcludedBrowser =
		/Chrome|Chromium|CriOS|Edg|OPR|FxiOS|SamsungBrowser/.test(ua);

	return isSafariTokenPresent && !isExcludedBrowser;
}

/** Tells whether the page runs in Firefox, by its user agent. */
export function detectFirefoxBrowser(): boolean {
	if (typeof navigator === "undefined") return false;

	return navigator.userAgent.includes("Firefox/");
}

/**
 * Tells whether the app runs on a phone or tablet, by its user agent. Safari
 * on iPadOS reports itself as a Mac, so a Mac with a touch screen counts.
 */
export function detectMobileDevice(): boolean {
	if (typeof navigator === "undefined") return false;

	return (
		/iPhone|iPad|Android/.test(navigator.userAgent) ||
		(navigator.platform.startsWith("Mac") && navigator.maxTouchPoints > 1)
	);
}

/**
 * Names this device the way its owner would tell it from their others. Empty
 * when the user agent gives nothing to go by.
 */
export function describeDevice(): string {
	// The desktop build replaces the user agent, so the platform is read too.
	const { userAgent, platform } = navigator;

	if (userAgent.includes("iPhone")) return "iPhone";
	if (userAgent.includes("Android")) return "Android";
	if (userAgent.includes("iPad")) return "iPad";
	if (platform.startsWith("Mac")) {
		// Safari on iPadOS reports itself as a Mac.
		return !detectMacOSTauri() && navigator.maxTouchPoints > 1 ? "iPad" : "Mac";
	}
	if (platform.startsWith("Win") || userAgent.includes("Windows")) {
		return "Windows";
	}
	if (platform.startsWith("Linux") || userAgent.includes("Linux")) {
		return "Linux";
	}

	return "";
}

/** Tells whether the app runs in the iOS or Android Tauri build. */
export function detectTauriMobile(): boolean {
	return IS_TAURI_ENV && /iPhone|iPad|Android/.test(navigator.userAgent);
}

export function detectMacOSTauri(): boolean {
	return (
		navigator.userAgent.includes("PaplicoDesktop") &&
		navigator.platform.startsWith("Mac")
	);
}

export function detectWindowsTauri(): boolean {
	return (
		navigator.userAgent.includes("PaplicoDesktop") &&
		navigator.platform.startsWith("Win")
	);
}

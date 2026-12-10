import { DomLocalFontBackend } from "@paplico/core/infra";
import {
	type FontLoader,
	GoogleFontsLoader,
	type LocalFontBackend,
} from "@paplico/core/typography";
import { E2EEFontLoader } from "@/feats/canvasLink/fonts";
import { IS_TAURI_ENV } from "@/utils/platform";
import { TauriLocalFontBackend } from "./localfonts.tauri";

/**
 * Font loaders the app registers with Paplico: Google Fonts, and the fonts
 * installed on this device read through the platform's own API. In an
 * encrypted room, the latter also asks the host for the fonts it lacks.
 */
export function createFontLoaders(
	googleFontsApiKey: string | undefined,
): FontLoader[] {
	return [
		new GoogleFontsLoader(googleFontsApiKey),
		new E2EEFontLoader(createLocalFontBackend()),
	];
}

/** Reads the fonts installed on this device through the platform's own API. */
export function createLocalFontBackend(): LocalFontBackend {
	return IS_TAURI_ENV ? new TauriLocalFontBackend() : new DomLocalFontBackend();
}

import type { TextElement } from "../schema";
import type { FontManager } from "./fonts/FontManager";

/**
 * Load every font the styles of `texts` name, and wait until each has loaded
 * or failed. The texts that name a font that failed are drawn with the
 * fallback font, so that one is waited for too when any did.
 */
export async function loadTextFonts(
	fonts: Pick<FontManager, "loadFont" | "getFallbackFont">,
	texts: Iterable<Pick<TextElement, "content" | "defaultStyle">>,
): Promise<void> {
	const sources = new Map(
		Iterator.from(texts)
			.flatMap(({ content, defaultStyle }) => [
				defaultStyle.fontSource,
				...content.paragraphs.flatMap((paragraph) =>
					paragraph.runs.map((run) => run.style?.fontSource),
				),
			])
			.filter((source) => source != null)
			.map((source) => [`${source.loaderId}:${source.fontId}`, source]),
	);

	const loaded = await Promise.all(
		sources.values().map((source) =>
			fonts.loadFont(source).catch((err) => {
				console.warn("[loadTextFonts] Font load failed:", source, err);
				return null;
			}),
		),
	);
	if (loaded.every((font) => font !== null)) return;

	await fonts.getFallbackFont().catch((err) => {
		console.warn("[loadTextFonts] Fallback font load failed:", err);
	});
}

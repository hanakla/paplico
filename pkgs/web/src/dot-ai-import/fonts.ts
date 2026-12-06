import type { Document, TextStyle } from "@paplico/core/schema";
import type { FontMetadata } from "@paplico/core/typography";

/**
 * Google Fonts families that publish a font under another name. Both sides
 * are family names in lowercase without spaces.
 */
const GOOGLE_FAMILY_ALIASES: Record<string, string> = {
	sourcehanserif: "notoserifjp",
};

/** Weights by the style name that ends a PostScript name, in lowercase. */
const WEIGHT_BY_STYLE_NAME: Record<string, number> = {
	thin: 100,
	extralight: 200,
	ultralight: 200,
	light: 300,
	l: 300,
	regular: 400,
	r: 400,
	medium: 500,
	m: 500,
	semibold: 600,
	demibold: 600,
	db: 600,
	bold: 700,
	b: 700,
	extrabold: 800,
	ultrabold: 800,
	eb: 800,
	black: 900,
	heavy: 900,
	h: 900,
};

/**
 * Points each text at the best font that can be loaded. A converted text
 * names its fonts by PostScript name, as Illustrator does. A font installed
 * on this device is kept, and one that Google Fonts has is taken from there.
 * Any other keeps the name the file gave it, so the text still names the
 * font it was set in.
 *
 * @param available The fonts of every loader, as `FontManager.queryAllFonts`
 * returns them.
 */
export function resolveFonts(
	document: Document,
	available: readonly FontMetadata[],
): void {
	const installed = available.filter((font) => font.loaderId === "local");
	const installedIds = new Set(installed.map((font) => font.fontId));
	const googleFamilies = new Map(
		available
			.filter((font) => font.loaderId === "google")
			.map((font) => [normalize(font.family), font.family]),
	);

	const resolve = (style: Partial<TextStyle>) => {
		const postScriptName = style.fontSource?.fontId;
		if (postScriptName === undefined || installedIds.has(postScriptName)) {
			return;
		}

		// A named instance of a variable font is listed under the PostScript
		// name of the file's default instance, with the instance as its style.
		const { family, styleName } = splitPostScriptName(postScriptName);
		const instance = installed.find(
			(font) =>
				splitPostScriptName(font.postScriptName).family === family &&
				normalize(font.style) === normalize(styleName),
		);
		if (instance) {
			style.fontSource = { loaderId: "local", fontId: instance.fontId };
			return;
		}

		const familyKey = normalize(family).replace(/variable$/, "");
		const googleFamily = googleFamilies.get(
			GOOGLE_FAMILY_ALIASES[familyKey] ?? familyKey,
		);
		if (!googleFamily) return;
		const weight = style.fontWeight ?? 400;
		style.fontFamily = googleFamily;
		style.fontSource = {
			loaderId: "google",
			// A family without a variable file has one file per weight.
			fontId: weight === 400 ? googleFamily : `${googleFamily}:${weight}`,
		};
	};

	for (const object of Object.values(document.objects)) {
		if (object.type !== "text") continue;
		resolve(object.defaultStyle);
		for (const paragraph of object.content.paragraphs) {
			for (const run of paragraph.runs) resolve(run.style);
		}
	}
}

/** The weight that the style name ending a PostScript name stands for. */
export function weightOfPostScriptName(postScriptName: string): number {
	const { styleName } = splitPostScriptName(postScriptName);
	return WEIGHT_BY_STYLE_NAME[styleName.toLowerCase()] ?? 400;
}

/** Splits `Family-Style` at its last hyphen. A name without one is all family. */
function splitPostScriptName(postScriptName: string): {
	family: string;
	styleName: string;
} {
	const at = postScriptName.lastIndexOf("-");
	return at < 0
		? { family: postScriptName, styleName: "" }
		: {
				family: postScriptName.slice(0, at),
				styleName: postScriptName.slice(at + 1),
			};
}

function normalize(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

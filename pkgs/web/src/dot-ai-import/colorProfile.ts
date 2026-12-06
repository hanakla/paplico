import type { PdfFile } from "./parse/pdfFile";

/**
 * Returns the CMYK profile the file embeds, which Illustrator writes into
 * the PDF part: as the output intent, or as the color space of the page's
 * transparency group or of its resources. Undefined when it embeds none.
 */
export async function readCmykProfile(
	pdf: PdfFile,
): Promise<Uint8Array | undefined> {
	const catalog =
		pdf.root === undefined ? undefined : await pdf.object(pdf.root);
	if (!catalog) return undefined;

	const candidates: string[] = [];
	const intents = await pdf.value(catalog, "OutputIntents");
	if (intents) {
		candidates.push(intents);
		for (const [, objectNumber] of intents.matchAll(/(\d+) 0 R/g)) {
			candidates.push((await pdf.object(Number(objectNumber))) ?? "");
		}
	}

	const page = await firstPage(pdf, catalog);
	if (page) {
		const group = await pdf.value(page, "Group");
		const resources = await pdf.value(page, "Resources");
		const colorSpaces = resources && (await pdf.value(resources, "ColorSpace"));
		candidates.push(page, group ?? "", colorSpaces ?? "");
		for (const [, objectNumber] of (colorSpaces ?? "").matchAll(/(\d+) 0 R/g)) {
			candidates.push((await pdf.object(Number(objectNumber))) ?? "");
		}
	}

	const profileNumbers = candidates.flatMap((text) =>
		[...text.matchAll(/\/(?:ICCBased|DestOutputProfile)\s+(\d+) 0 R/g)].map(
			([, objectNumber]) => Number(objectNumber),
		),
	);
	for (const objectNumber of new Set(profileNumbers)) {
		const profile = await pdf.stream(objectNumber).catch(() => undefined);
		if (profile && isCmykProfile(profile)) return profile;
	}
	return undefined;
}

/** Offset of the data color space in an ICC profile's header. */
const COLOR_SPACE_OFFSET = 16;

function isCmykProfile(profile: Uint8Array): boolean {
	return (
		new TextDecoder("latin1").decode(
			profile.subarray(COLOR_SPACE_OFFSET, COLOR_SPACE_OFFSET + 4),
		) === "CMYK"
	);
}

/** Follows the page tree down its first branch to the first page. */
async function firstPage(
	pdf: PdfFile,
	catalog: string,
): Promise<string | undefined> {
	let node = await pdf.value(catalog, "Pages");
	for (let depth = 0; node && depth < MAX_PAGE_TREE_DEPTH; depth++) {
		if (!/\/Type\s*\/Pages\b/.test(node)) return node;
		const kids = await pdf.value(node, "Kids");
		const first = kids && /(\d+) 0 R/.exec(kids);
		node = first ? await pdf.object(Number(first[1])) : undefined;
	}
	return undefined;
}

/** Deeper page trees than this are taken as broken. */
const MAX_PAGE_TREE_DEPTH = 32;

import type { Document, TextElement } from "@paplico/core/schema";
import type { LoadedFont } from "@paplico/core/typography";
import {
	allowsEmbedding,
	isLocalFontUsedInDocument,
} from "./fontSharingPolicy";

describe("isLocalFontUsedInDocument", () => {
	it("should find a local font a text is set in by default", () => {
		const document = documentWithText({ default: "Hiragino-W3", runs: [] });

		expect(isLocalFontUsedInDocument(document, "Hiragino-W3")).toBe(true);
	});

	it("should find a local font one run of a text is set in", () => {
		const document = documentWithText({
			default: "Hiragino-W3",
			runs: ["Hiragino-W6"],
		});

		expect(isLocalFontUsedInDocument(document, "Hiragino-W6")).toBe(true);
	});

	it("should not find a font no text is set in", () => {
		const document = documentWithText({ default: "Hiragino-W3", runs: [] });

		expect(isLocalFontUsedInDocument(document, "Secret-Font")).toBe(false);
	});

	it("should not find a font of another loader by the same name", () => {
		const document = documentWithText({
			default: "Noto Sans",
			runs: [],
			loaderId: "google",
		});

		expect(isLocalFontUsedInDocument(document, "Noto Sans")).toBe(false);
	});
});

describe("allowsEmbedding", () => {
	it("should allow a font with no restriction", () => {
		expect(allowsEmbedding(fontWithFsType({}))).toBe(true);
	});

	it("should refuse a font marked restricted", () => {
		expect(allowsEmbedding(fontWithFsType({ noEmbedding: true }))).toBe(false);
	});

	it("should allow a restricted font that also allows editable embedding", () => {
		expect(
			allowsEmbedding(fontWithFsType({ noEmbedding: true, editable: true })),
		).toBe(true);
	});

	it("should allow a font that allows preview and print embedding", () => {
		expect(allowsEmbedding(fontWithFsType({ viewOnly: true }))).toBe(true);
	});

	it("should refuse a font that allows only its bitmaps to be embedded", () => {
		expect(allowsEmbedding(fontWithFsType({ bitmapOnly: true }))).toBe(false);
	});
});

function documentWithText({
	default: defaultFont,
	runs,
	loaderId = "local",
}: {
	default: string;
	runs: string[];
	loaderId?: string;
}): Pick<Document, "objects"> {
	const text = {
		id: "text-1",
		type: "text",
		defaultStyle: { fontSource: { loaderId, fontId: defaultFont } },
		content: {
			paragraphs: [
				{
					runs: runs.map((fontId) => ({
						text: "a",
						style: { fontSource: { loaderId, fontId } },
					})),
				},
			],
		},
	} as unknown as TextElement;
	return { objects: { [text.id]: text } };
}

function fontWithFsType(
	flags: Partial<
		Record<"noEmbedding" | "viewOnly" | "editable" | "bitmapOnly", boolean>
	>,
): LoadedFont {
	return {
		fontkit: {
			"OS/2": {
				fsType: {
					noEmbedding: false,
					viewOnly: false,
					editable: false,
					bitmapOnly: false,
					...flags,
				},
			},
		},
	} as unknown as LoadedFont;
}

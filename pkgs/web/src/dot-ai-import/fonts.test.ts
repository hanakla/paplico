import type { Document, TextElement, TextStyle } from "@paplico/core/schema";
import type { FontMetadata } from "@paplico/core/typography";
import { describe, expect, it } from "vitest";
import { resolveFonts, weightOfPostScriptName } from "./fonts";

describe("resolveFonts", () => {
	it("should keep a font installed on this device", () => {
		const document = documentWith("KozGoPr6N-Regular", 400);

		resolveFonts(document, [
			localFont("KozGoPr6N-Regular", "R"),
			googleFamily("Noto Sans JP"),
		]);

		expect(textOf(document).defaultStyle.fontSource).toEqual({
			loaderId: "local",
			fontId: "KozGoPr6N-Regular",
		});
	});

	it("should find an instance of an installed variable font by its style", () => {
		const document = documentWith("PoppinsVariable-ExtraBold", 800);

		resolveFonts(document, [
			localFont("PoppinsVariable-Regular", "Regular"),
			localFont("PoppinsVariable-Regular_ExtraBold", "ExtraBold"),
			googleFamily("Poppins"),
		]);

		expect(textOf(document).defaultStyle).toMatchObject({
			fontSource: {
				loaderId: "local",
				fontId: "PoppinsVariable-Regular_ExtraBold",
			},
			fontWeight: 800,
		});
	});

	it("should take a font that is not installed from Google Fonts at its weight", () => {
		const document = documentWith("ZenMaruGothic-Bold", 700);

		resolveFonts(document, [googleFamily("Zen Maru Gothic")]);

		const text = textOf(document);
		for (const style of [
			text.defaultStyle,
			text.content.paragraphs[0].runs[0].style,
		]) {
			expect(style).toMatchObject({
				fontFamily: "Zen Maru Gothic",
				fontSource: { loaderId: "google", fontId: "Zen Maru Gothic:700" },
			});
		}
	});

	it("should take the regular weight from Google Fonts by the family alone", () => {
		const document = documentWith("RocknRollOne-Regular", 400);

		resolveFonts(document, [googleFamily("RocknRoll One")]);

		expect(textOf(document).defaultStyle.fontSource).toEqual({
			loaderId: "google",
			fontId: "RocknRoll One",
		});
	});

	it("should take a font Google Fonts has under another name", () => {
		const document = documentWith("SourceHanSerif-Heavy", 900);

		resolveFonts(document, [googleFamily("Noto Serif JP")]);

		expect(textOf(document).defaultStyle.fontSource).toEqual({
			loaderId: "google",
			fontId: "Noto Serif JP:900",
		});
	});

	it("should keep the name of a font found nowhere", () => {
		const document = documentWith("Toppan-BunkyuMidashiGoStdN-EB", 800);

		resolveFonts(document, [googleFamily("Noto Sans JP")]);

		expect(textOf(document).defaultStyle).toMatchObject({
			fontFamily: "Toppan-BunkyuMidashiGoStdN-EB",
			fontSource: {
				loaderId: "local",
				fontId: "Toppan-BunkyuMidashiGoStdN-EB",
			},
			fontWeight: 800,
		});
	});
});

describe("weightOfPostScriptName", () => {
	it.each([
		["ZenMaruGothic-Black", 900],
		["rounded-mplus-2p-bold", 700],
		["Toppan-BunkyuMidashiGoStdN-EB", 800],
		["SeuratProN-DB", 600],
		["HiraginoSans-W1", 400],
		["Mitimasu", 400],
	])("should read %s as %d", (postScriptName, weight) => {
		expect(weightOfPostScriptName(postScriptName)).toBe(weight);
	});
});

function documentWith(fontId: string, fontWeight: number): Document {
	const style = (): TextStyle =>
		({
			fontFamily: fontId,
			fontSource: { loaderId: "local", fontId },
			fontWeight,
		}) as TextStyle;
	return {
		objects: {
			text: {
				type: "text",
				defaultStyle: style(),
				content: { paragraphs: [{ runs: [{ text: "漢", style: style() }] }] },
			},
		},
	} as unknown as Document;
}

function textOf(document: Document): TextElement {
	return document.objects.text as TextElement;
}

function localFont(postScriptName: string, style: string): FontMetadata {
	return {
		family: postScriptName,
		fullName: postScriptName,
		postScriptName,
		style,
		weight: 400,
		loaderId: "local",
		fontId: postScriptName,
	};
}

function googleFamily(family: string): FontMetadata {
	return {
		family,
		fullName: family,
		postScriptName: family.replace(/\s+/g, ""),
		style: "Regular",
		weight: 400,
		loaderId: "google",
		fontId: family,
	};
}

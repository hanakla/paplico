import { describe, expect, it, vi } from "vitest";
import type { FontSource } from "../schema";
import {
	createMockFontManager,
	createTestTextElement,
} from "../testUtils/typographyFixtures";
import type { LoadedFont } from "./fonts/FontLoader";
import { loadTextFonts } from "./loadTextFonts";

const FONT_A: FontSource = { loaderId: "local", fontId: "A" };
const FONT_B: FontSource = { loaderId: "local", fontId: "B" };

describe("loadTextFonts", () => {
	it("should load each font once, including the fonts of runs", async () => {
		const fonts = createMockFontManager();
		const loadFont = vi.spyOn(fonts, "loadFont");

		await loadTextFonts(fonts, [
			textIn(FONT_A, FONT_B),
			textIn({ ...FONT_A }, FONT_A),
		]);

		expect(loadFont.mock.calls.map(([source]) => source.fontId)).toEqual([
			"A",
			"B",
		]);
	});

	it("should wait for the other fonts and the fallback font when one fails", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const fonts = createMockFontManager();
		const slow = Promise.withResolvers<null>();
		vi.spyOn(fonts, "loadFont").mockImplementation((source) =>
			source.fontId === "A" ? Promise.reject(new Error("gone")) : slow.promise,
		);
		const fallback = Promise.withResolvers<LoadedFont>();
		fonts.getFallbackFont = () => fallback.promise;
		const onLoaded = vi.fn();

		const loading = loadTextFonts(fonts, [textIn(FONT_A, FONT_B)]).then(
			onLoaded,
		);
		await new Promise((resolve) => setTimeout(resolve));
		expect(onLoaded).not.toHaveBeenCalled();

		slow.resolve(null);
		await new Promise((resolve) => setTimeout(resolve));
		expect(onLoaded).not.toHaveBeenCalled();

		fallback.reject(new Error("offline"));
		await loading;
		expect(onLoaded).toHaveBeenCalledOnce();
		warn.mockRestore();
	});
});

/** A text whose own style names `ownFont` and whose only run names `runFont`. */
function textIn(ownFont: FontSource, runFont: FontSource) {
	const text = createTestTextElement("Hi");
	text.defaultStyle = { ...text.defaultStyle, fontSource: ownFont };
	const [run] = text.content.paragraphs[0].runs;
	run.style = { ...run.style, fontSource: runFont };
	return text;
}

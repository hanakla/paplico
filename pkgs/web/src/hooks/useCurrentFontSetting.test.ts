import {
	createDefaultColor,
	createDefaultTransform,
} from "@paplico/core/document";
import type { TextElement, TextStyle } from "@paplico/core/schema";
import {
	defaultTextEditState,
	type SelectionStyleSummary,
} from "@paplico/core/tools";
import type { FontMetadata } from "@paplico/core/typography";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { proxy, ref } from "valtio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uiState } from "@/stores/uiStore";
import { useActiveFontSettings } from "./useCurrentFontSetting";

let paplico = makePaplico();

vi.mock("@/contexts/PaplicoContext", () => ({
	usePaplico: () => paplico,
}));

beforeEach(() => {
	paplico = makePaplico();
	uiState.textEditState = { ...defaultTextEditState };
});

afterEach(cleanup);

describe("useActiveFontSettings", () => {
	it("shows mixed values when runs in one selected text use different styles", async () => {
		const element = paplico.uiState.document.objects["text-1"];
		const first = element.content.paragraphs[0].runs[0];
		element.content.paragraphs[0].runs.push({
			text: "other",
			style: {
				...first.style,
				fontFamily: "Other",
				fontSize: 48,
				fontWeight: 700,
			},
		});
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		expect(result.current.isMixed).toBe(true);
		expect(result.current.isMixedSize).toBe(true);
		expect(result.current.currentFontWeight).toBeUndefined();
	});
	it("keeps the selected text cloneable after copying its style to the tool", async () => {
		const element = paplico.uiState.document.objects["text-1"];
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		expect(paplico.tools.state.textDefaultStyle.fill).toEqual(
			element.defaultStyle.fill,
		);
		expect(() => structuredClone(element)).not.toThrow();
	});

	it("resolves a selected text's local face by its saved source", async () => {
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		expect(result.current.currentFont?.fontId).toBe("HiraginoSans-W2");
		expect(result.current.isMixed).toBe(false);
	});

	it("shows the name of a font that no loader lists", async () => {
		const element = paplico.uiState.document.objects["text-1"];
		const missing: Pick<TextStyle, "fontFamily" | "fontSource"> = {
			fontFamily: "Toppan-BunkyuMidashiGoStdN-EB",
			fontSource: {
				loaderId: "local",
				fontId: "Toppan-BunkyuMidashiGoStdN-EB",
			},
		};
		Object.assign(element.defaultStyle, missing);
		Object.assign(element.content.paragraphs[0].runs[0].style, missing);
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		expect(result.current.currentFont).toBeUndefined();
		expect(result.current.pickerFont).toMatchObject({
			family: "Toppan-BunkyuMidashiGoStdN-EB",
			loaderId: "local",
			fontId: "Toppan-BunkyuMidashiGoStdN-EB",
		});
	});

	it("resolves the same local face while editing its text", async () => {
		uiState.textEditState = {
			...defaultTextEditState,
			isEditing: true,
			elementId: "text-1",
			selectionStyle: summarize(
				paplico.uiState.document.objects["text-1"].defaultStyle,
			),
		};
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		expect(result.current.currentFont?.fontId).toBe("HiraginoSans-W2");
		expect(result.current.isMixed).toBe(false);
	});

	it("updates the selected element's weight without replacing its other variations", async () => {
		const element = paplico.uiState.document.objects["text-1"];
		element.defaultStyle.fontVariationSettings = { wdth: 80 };
		element.content.paragraphs[0].runs[0].style.fontVariationSettings = {
			wdth: 90,
		};
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		act(() => result.current.handleFontWeightChange(650));

		expect(paplico.commands.updateElement).toHaveBeenCalledWith(
			"layer-1",
			"text-1",
			expect.objectContaining({
				defaultStyle: expect.objectContaining({
					fontWeight: 650,
					fontVariationSettings: { wdth: 80 },
				}),
				content: expect.objectContaining({
					paragraphs: [
						expect.objectContaining({
							runs: [
								expect.objectContaining({
									style: expect.objectContaining({
										fontWeight: 650,
										fontVariationSettings: { wdth: 90 },
									}),
								}),
							],
						}),
					],
				}),
			}),
		);
	});

	it("changes one variation on the selected text without replacing other axes", async () => {
		const element = paplico.uiState.document.objects["text-1"];
		element.defaultStyle.fontVariationSettings = { slnt: 5 };
		element.content.paragraphs[0].runs[0].style.fontVariationSettings = {
			slnt: 10,
		};
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		act(() => result.current.handleFontVariationChange("wdth", 125));

		const updates = paplico.commands.updateElement.mock.calls[0][2];
		expect(updates.defaultStyle.fontVariationSettings).toEqual({
			slnt: 5,
			wdth: 125,
		});
		expect(
			updates.content.paragraphs[0].runs[0].style.fontVariationSettings,
		).toEqual({ slnt: 10, wdth: 125 });
	});

	it("applies the chosen text color to the selected element and its runs", async () => {
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		const fill = { type: "solid" as const, color: createDefaultColor() };

		act(() => result.current.applyTextStyle({ fill }));

		const updates = paplico.commands.updateElement.mock.calls[0][2];
		expect(updates.defaultStyle.fill).toEqual(fill);
		expect(updates.content.paragraphs[0].runs[0].style.fill).toEqual(fill);
	});

	it("changes the static font source together with its weight", async () => {
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		const face = makeFont("W0");

		act(() => result.current.handleFontWeightChange(face.weight, face));

		expect(paplico.commands.updateElement).toHaveBeenCalledWith(
			"layer-1",
			"text-1",
			expect.objectContaining({
				defaultStyle: expect.objectContaining({
					fontWeight: 100,
					fontSource: { loaderId: "local", fontId: "HiraginoSans-W0" },
				}),
			}),
		);
	});

	it("applies weight changes to the text being edited", async () => {
		uiState.textEditState = {
			...defaultTextEditState,
			isEditing: true,
			elementId: "text-1",
			selectionStyle: summarize(
				paplico.uiState.document.objects["text-1"].defaultStyle,
			),
		};
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		act(() => result.current.handleFontWeightChange(650));

		expect(
			paplico.textToolController.getTextTool().applyStyleToSelection,
		).toHaveBeenCalledWith({ fontWeight: 650 });
		expect(paplico.commands.updateElement).not.toHaveBeenCalled();
	});

	it("changes a selected element's font without changing its size", async () => {
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));
		const font = makeFont("W0");

		act(() => result.current.handleFontChange(font));

		expect(paplico.commands.updateElement).toHaveBeenCalledWith(
			"layer-1",
			"text-1",
			expect.objectContaining({
				defaultStyle: expect.objectContaining({
					fontSize: 24,
					fontFamily: font.family,
					fontSource: { loaderId: font.loaderId, fontId: font.fontId },
				}),
			}),
		);
	});

	it("rounds font sizes before applying them to edited text", async () => {
		uiState.textEditState = {
			...defaultTextEditState,
			isEditing: true,
			elementId: "text-1",
			selectionStyle: summarize(
				paplico.uiState.document.objects["text-1"].defaultStyle,
			),
		};
		const { result } = renderHook(() => useActiveFontSettings());
		await waitFor(() => expect(result.current.isLoading).toBe(false));

		act(() => result.current.handleFontSizeChange(24.12345));

		expect(
			paplico.textToolController.getTextTool().applyStyleToSelection,
		).toHaveBeenCalledWith({ fontSize: 24.123 });
	});
});

function makePaplico() {
	const element = makeTextElement();
	const textTool = { applyStyleToSelection: vi.fn() };
	return {
		uiState: proxy({
			selectedElementIds: [element.id],
			currentLayerId: "layer-1",
			// The engine stores this record as a Valtio ref.
			document: { objects: ref({ [element.id]: element }) },
		}),
		tools: {
			state: proxy({
				textDefaultStyle: structuredClone(element.defaultStyle),
				textDefaultAlignment: "left",
				textDefaultWritingMode: "horizontal-tb",
			}),
		},
		commands: { updateElement: vi.fn() },
		textToolController: { getTextTool: () => textTool },
		getTextStyleSource: (text: TextElement) => text,
		fonts: {
			on: vi.fn(),
			queryAllFonts: vi.fn(async () => [makeFont("W0"), makeFont("W2")]),
		},
	};
}

function makeFont(weight: string): FontMetadata {
	return {
		family: "Hiragino Sans",
		fullName: `Hiragino Sans ${weight}`,
		postScriptName: `HiraginoSans-${weight}`,
		style: weight,
		weight: weight === "W0" ? 100 : 200,
		loaderId: "local",
		fontId: `HiraginoSans-${weight}`,
	};
}

function makeTextElement(): TextElement {
	const defaultStyle: TextElement["defaultStyle"] = {
		fontFamily: "HiraginoSans-W2",
		fontSource: { loaderId: "local", fontId: "HiraginoSans-W2" },
		fontSize: 24,
		fontWeight: 200,
		fill: { type: "solid", color: createDefaultColor() },
		underline: false,
		strikethrough: false,
		letterSpacing: 0,
		baselineShift: 0,
	};
	return {
		id: "text-1",
		type: "text",
		x: 0,
		y: 0,
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		defaultStyle,
		content: {
			paragraphs: [
				{
					runs: [{ text: "Text", style: { ...defaultStyle } }],
					alignment: "left",
					lineHeight: 1.2,
					indent: 0,
					spacing: { before: 0, after: 0 },
				},
			],
		},
		layout: {
			writingMode: "horizontal-tb",
			boxWidth: "auto",
			boxHeight: "auto",
			overflow: "visible",
			wordWrap: false,
		},
	};
}

/** A caret summary, where every key holds the run's own value. */
function summarize(style: TextStyle): SelectionStyleSummary {
	return {
		hasSelection: false,
		style: Object.fromEntries(
			Object.entries(style).map(([key, value]) => [
				key,
				{ mixed: false, value },
			]),
		) as SelectionStyleSummary["style"],
		fontVariations: {},
	};
}

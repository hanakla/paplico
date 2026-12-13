import { describe, expect, it } from "vitest";
import {
	parseAppearancePresetJson,
	serializeAppearancePresetJson,
} from "./appearancePresetJson";

const preset = {
	uid: "ap-1",
	name: "Outline",
	filters: [
		{
			uid: "f-1",
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: { version: "1", params: {} },
		},
	],
};

describe("appearancePresetJson", () => {
	it("should round-trip a preset through the JSON envelope", () => {
		const text = serializeAppearancePresetJson(preset);

		expect(JSON.parse(text).format).toBe("paplico-appearance-preset");
		expect(JSON.parse(text).version).toBe(2);
		expect(parseAppearancePresetJson(text)).toEqual(preset);
	});

	it("should backfill opacity and blendMode and migrate legacy fileUid on version 1 files", () => {
		const text = JSON.stringify({
			format: "paplico-appearance-preset",
			version: 1,
			preset: {
				uid: "ap-1",
				name: "Bare",
				filters: [
					{
						uid: "f-1",
						processor: "stroke",
						paramData: {
							version: "1",
							params: {
								brushSettings: {
									tip: {
										kind: "image",
										sources: [
											{ kind: "file", fileUid: "builtin-brush-pencil" },
										],
									},
								},
							},
						},
					},
				],
			},
		});

		const parsed = parseAppearancePresetJson(text);
		expect(parsed.filters[0]).toMatchObject({
			opacity: 1,
			blendMode: "normal",
			paramData: {
				params: {
					brushSettings: {
						tip: {
							sources: [{ kind: "file", resourceUid: "builtin-brush-pencil" }],
						},
					},
				},
			},
		});
	});

	it("should reject text that is not JSON, a wrong format, a wrong version, or a bad shape", () => {
		expect(() => parseAppearancePresetJson("{nope")).toThrow(/not JSON/);
		expect(() =>
			parseAppearancePresetJson(JSON.stringify({ format: "x", version: 1 })),
		).toThrow(/unknown format/);
		expect(() =>
			parseAppearancePresetJson(
				JSON.stringify({ format: "paplico-appearance-preset", version: 3 }),
			),
		).toThrow(/Unsupported/);
		expect(() =>
			parseAppearancePresetJson(
				JSON.stringify({
					format: "paplico-appearance-preset",
					version: 1,
					preset: { uid: "a", name: "b", filters: [{ uid: "x" }] },
				}),
			),
		).toThrow(/shape/);
	});
});

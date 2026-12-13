import {
	resolveBrushTextureUid,
	withStoredBrushSize,
	withTextureResourceUid,
} from "@paplico/core/brush";
import { createDefaultBrushSettings } from "@paplico/core/document";
import { beforeEach, describe, expect, it } from "vitest";
import {
	brushPresetsDB,
	webBrushPresetsRepo,
} from "@/infra/brushPresetsDB.web";
import {
	clonePersistedBrushPreset,
	createBrushPresetDefaults,
	createBuiltinBrushPreviewSource,
	createPersistedBrushPreset,
	createPersistedBrushPreviewSource,
	findMatchingBrushPresetUid,
	getBuiltinBrushPresets,
} from "@/repos/brushPresets";

describe("brushPresets helpers", () => {
	it("should reset randomSeed and keep settings reproducible", () => {
		const defaults = createBrushPresetDefaults(
			withTextureResourceUid(
				{
					...createDefaultBrushSettings(),
					randomSeed: 12345,
					properties: { size: { base: 42 }, flow: { base: 0.35 } },
				},
				"builtin-brush-airbrush",
			),
		);

		expect(defaults.properties.size?.base).toBe(42);
		expect(defaults.properties.flow?.base).toBe(0.35);
		// randomSeed is reset to 0 so the preset renders reproducibly.
		expect(defaults.randomSeed).toBe(0);
		// The flat textureFileUid no longer exists; the source carries the texture.
		expect("textureFileUid" in defaults).toBe(false);
		expect(resolveBrushTextureUid(defaults)).toBe("builtin-brush-airbrush");
	});

	it("should duplicate preset settings and texture payload into a new record", () => {
		const preset = createPersistedBrushPreset({
			uid: "brush-preset-source",
			name: "Soft Grain",
			defaultSettings: createBrushPresetDefaults(createDefaultBrushSettings()),
			file: {
				uid: "file-source",
				type: "file",
				name: "soft-grain.png",
				mimeType: "image/png",
				hash: "soft-grain-hash",
				bin: Uint8Array.from([2, 4, 6, 8]),
			},
			sourceBuiltinUid: "builtin-brush-soft-circle",
			createdAt: 1,
			updatedAt: 1,
		});

		const duplicated = clonePersistedBrushPreset(
			preset,
			"Soft Grain Copy",
			"brush-preset-copy",
		);

		expect(duplicated.uid).toBe("brush-preset-copy");
		expect(duplicated.name).toBe("Soft Grain Copy");
		expect(duplicated.defaultSettings).toEqual(preset.defaultSettings);
		expect(duplicated.textureHash).toBe(preset.textureHash);
		expect(duplicated.textureBin).toEqual(preset.textureBin);
		expect(duplicated.createdAt).not.toBe(preset.createdAt);
	});

	it("should create builtin preview settings with a deterministic random seed", () => {
		const preview = createBuiltinBrushPreviewSource(
			{
				uid: "builtin-brush-airbrush",
				name: "Airbrush",
				settings: {
					version: 2,
					engine: "dab",
					strokeOpacity: 0.8,
					paintMode: "buildup",
					properties: {
						size: { base: 18 },
						spacing: { base: 0.1 },
						flow: { base: 0.5 },
					},
					tip: {
						kind: "image",
						sources: [{ kind: "file", resourceUid: "builtin-brush-airbrush" }],
						selection: "random",
						angleMode: "fixed",
					},
					randomSeed: 0,
				},
			},
			{
				uid: "builtin-brush-airbrush",
				type: "file",
				name: "airbrush.png",
				mimeType: "image/png",
				hash: "builtin-airbrush-hash",
				bin: Uint8Array.from([1, 2, 3]),
			},
		);

		expect(resolveBrushTextureUid(preview.brushSettings)).toBe(
			"builtin-brush-airbrush",
		);
		expect(preview.brushSettings.randomSeed).toBe(0x41c6_4e6d);
		expect(preview.textureFile?.bin).toEqual(Uint8Array.from([1, 2, 3]));
	});

	it("should create persisted preview settings with a deterministic preview texture id", () => {
		const preset = createPersistedBrushPreset({
			uid: "brush-preset-preview",
			name: "Preview Me",
			defaultSettings: createBrushPresetDefaults(createDefaultBrushSettings()),
			file: {
				uid: "source-file",
				type: "file",
				name: "preview.png",
				mimeType: "image/png",
				hash: "preview-hash",
				bin: Uint8Array.from([9, 8, 7]),
			},
		});

		const preview = createPersistedBrushPreviewSource(preset);

		expect(resolveBrushTextureUid(preview.brushSettings)).toBe(
			"brush-preview-texture",
		);
		expect(preview.brushSettings.randomSeed).toBe(0x41c6_4e6d);
		expect(preview.textureFile?.uid).toBe("brush-preview-texture");
		expect(preview.textureFile?.bin).toEqual(Uint8Array.from([9, 8, 7]));
	});
});

describe("findMatchingBrushPresetUid", () => {
	it("should match a builtin preset the brush was widened from", () => {
		const builtinPresets = getBuiltinBrushPresets();
		const preset = builtinPresets[0];

		const matched = findMatchingBrushPresetUid({
			brushSettings: withStoredBrushSize(preset.settings, 137),
			builtinPresets,
			persistedPresets: [],
			documentFiles: [],
		});

		expect(matched).toBe(preset.uid);
	});

	it("should match a persisted preset through the document file holding its texture", () => {
		const textureFile = {
			uid: "file-in-document",
			type: "file" as const,
			name: "grain.png",
			mimeType: "image/png",
			hash: "grain-hash",
			bin: Uint8Array.from([1, 2, 3]),
		};
		const preset = createPersistedBrushPreset({
			uid: "brush-preset-grain",
			name: "Grain",
			defaultSettings: createBrushPresetDefaults(createDefaultBrushSettings()),
			file: { ...textureFile, uid: "file-when-saved" },
		});

		const matched = findMatchingBrushPresetUid({
			brushSettings: withTextureResourceUid(
				preset.defaultSettings,
				textureFile.uid,
			),
			builtinPresets: getBuiltinBrushPresets(),
			persistedPresets: [preset],
			documentFiles: [textureFile],
		});

		expect(matched).toBe(preset.uid);
	});

	it("should match nothing when the brush differs from every preset", () => {
		const builtinPresets = getBuiltinBrushPresets();

		const matched = findMatchingBrushPresetUid({
			brushSettings: {
				...builtinPresets[0].settings,
				strokeOpacity: 0.12345,
			},
			builtinPresets,
			persistedPresets: [],
			documentFiles: [],
		});

		expect(matched).toBeNull();
	});
});

describe("webBrushPresetsRepo", () => {
	beforeEach(async () => {
		await brushPresetsDB.brushPresets.clear();
	});

	it("should save, list, rename, and delete persisted brush presets", async () => {
		const preset = createPersistedBrushPreset({
			uid: "brush-preset-repo",
			name: "Texture One",
			defaultSettings: createBrushPresetDefaults(createDefaultBrushSettings()),
			file: {
				uid: "file-source",
				type: "file",
				name: "texture-one.png",
				mimeType: "image/png",
				hash: "texture-one-hash",
				bin: Uint8Array.from([10, 20, 30]),
			},
		});

		await webBrushPresetsRepo.save(preset);

		expect(await webBrushPresetsRepo.list()).toEqual([preset]);

		await webBrushPresetsRepo.rename(preset.uid, "Texture Prime");
		expect((await webBrushPresetsRepo.get(preset.uid))?.name).toBe(
			"Texture Prime",
		);

		await webBrushPresetsRepo.delete(preset.uid);
		expect(await webBrushPresetsRepo.list()).toEqual([]);
	});
});

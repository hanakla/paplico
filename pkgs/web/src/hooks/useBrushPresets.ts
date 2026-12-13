import {
	readStoredBrushSize,
	resolveBrushTextureUid,
	withStoredBrushSize,
	withTextureResourceUid,
} from "@paplico/core/brush";
import {
	type BinaryDocumentResource,
	type BrushSettings,
	BUILTIN_BRUSH_IDS,
	type BuiltinBrushId,
	type DocumentResource,
	type EmbeddedFile,
	generateUid,
	isBinaryResource,
} from "@paplico/core/schema";
import { createBrushTextureFile } from "@paplico/core/utils";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { usePaplico } from "@/contexts/PaplicoContext";
import { FileSystem } from "@/infra/filesystem";
import { parsePapb, serializePapb } from "@/infra/papb";
import { type LocalizeKeys, useTranslation } from "@/locales";
import {
	brushPresetsRepo,
	clonePersistedBrushPreset,
	createBrushPresetDefaults,
	createBuiltinBrushPreviewSource,
	createEmbeddedFileFromBrushPreset,
	createPersistedBrushPreset,
	createPersistedBrushPreviewSource,
	findMatchingBrushPresetUid,
	getBuiltinBrushFiles,
	getBuiltinBrushPresets,
	isSamePersistedBrushPreset,
	type PersistedBrushPreset,
} from "@/repos/brushPresets";
import { documentManagerState } from "@/stores/documentStore";
import { setSelectedBrushPresetUid, useUIState } from "@/stores/uiStore";
import { useAsyncEffect, useEventCallback } from "@/utils/hooks";

export function useBrushPresets() {
	const t = useTranslation();
	const paplico = usePaplico();
	const tools = paplico.tools;
	const commands = paplico.commands;
	const store = paplico.uiState;

	const docSnap = useSnapshot(store);
	const toolSnap = useSnapshot(tools.state);
	const uiSnap = useUIState();
	const docManagerSnap = useSnapshot(documentManagerState);
	const currentDocumentId = docManagerSnap.currentDocumentId;

	const builtinPresets = useMemo(
		() =>
			getBuiltinBrushPresets().map((preset) => ({
				...preset,
				name: t(BUILTIN_BRUSH_PRESET_NAME_KEYS[preset.uid]),
			})),
		[t],
	);
	const [builtinFiles, setBuiltinFiles] = useState<EmbeddedFile[]>([]);
	const [persistedPresets, setPersistedPresets] = useState<
		PersistedBrushPreset[]
	>([]);

	const migratedDocumentIdRef = useRef<string | null>(null);
	const migratedPresetIdsRef = useRef<Set<string>>(new Set());

	const refreshPersistedPresets = useEventCallback(async () => {
		const presets = await brushPresetsRepo.list();
		setPersistedPresets(presets);
	});

	useAsyncEffect(async (signal) => {
		const files = await getBuiltinBrushFiles();
		if (signal.aborted) return;
		setBuiltinFiles(files);
	}, []);

	useAsyncEffect(async () => {
		await refreshPersistedPresets();
	}, []);

	useEffect(() => {
		if (currentDocumentId == null) {
			setSelectedBrushPresetUid(null);
			return;
		}
		setSelectedBrushPresetUid(null);
	}, [currentDocumentId]);

	useEffect(() => {
		if (migratedDocumentIdRef.current === currentDocumentId) return;
		migratedDocumentIdRef.current = currentDocumentId;
		migratedPresetIdsRef.current = new Set();
	}, [currentDocumentId]);

	useAsyncEffect(
		async (signal) => {
			if (!currentDocumentId || docSnap.document.brushPresets.length === 0) {
				return;
			}

			const builtinFileMap = new Map(
				(await getBuiltinBrushFiles()).map((file) => [file.uid, file]),
			);
			let hasChanges = false;

			// Iterate the store, not the snapshot: the persisted copy takes the
			// settings object as stored.
			for (const docPreset of store.document.brushPresets) {
				if (signal.aborted) return;
				if (migratedPresetIdsRef.current.has(docPreset.uid)) continue;

				const presetSettings = docPreset.settings;
				const presetTextureUid = resolveBrushTextureUid(presetSettings);
				const docResource = presetTextureUid
					? docSnap.document.resources[presetTextureUid]
					: undefined;
				const sourceFile = presetTextureUid
					? (builtinFileMap.get(presetTextureUid) ??
						(docResource && isBinaryResource(docResource)
							? (docResource as BinaryDocumentResource)
							: undefined))
					: undefined;
				migratedPresetIdsRef.current.add(docPreset.uid);
				if (!sourceFile || !presetTextureUid) continue;

				const nextPreset = createPersistedBrushPreset({
					uid: docPreset.uid,
					name: docPreset.name,
					defaultSettings: presetSettings,
					file: sourceFile,
					sourceBuiltinUid: builtinFileMap.has(presetTextureUid)
						? (presetTextureUid as BuiltinBrushId)
						: undefined,
				});
				const existingPreset = await brushPresetsRepo.get(docPreset.uid);

				if (
					existingPreset &&
					isSamePersistedBrushPreset(existingPreset, nextPreset)
				) {
					continue;
				}

				await brushPresetsRepo.save(
					existingPreset
						? {
								...nextPreset,
								uid: generateUid("brush-preset"),
								createdAt: Date.now(),
								updatedAt: Date.now(),
							}
						: nextPreset,
				);
				hasChanges = true;
			}

			if (!signal.aborted && hasChanges) {
				await refreshPersistedPresets();
			}
		},
		[
			currentDocumentId,
			docSnap.document.brushPresets,
			docSnap.document.resources,
			refreshPersistedPresets,
		],
	);

	const binaryResources = useMemo(
		() =>
			Object.values(
				docSnap.document.resources as Readonly<
					Record<string, DocumentResource>
				>,
			).filter(isBinaryResource),
		[docSnap.document.resources],
	);

	const customTextureFiles = useMemo(() => {
		return binaryResources.filter(
			(file) =>
				!isBuiltinTextureUid(file.uid) &&
				file.uid !== BUILTIN_BRUSH_IDS.svg &&
				file.mimeType.startsWith("image/"),
		);
	}, [binaryResources]);

	// Read through the snapshot so this hook re-runs on brush edits; the
	// getter hands back the stored settings object.
	const brushTextureResourceUid = toolSnap.strokeAppearance?.paramData.params
		.brushSettings
		? (resolveBrushTextureUid(tools.storedBrushSettings) ?? undefined)
		: undefined;

	const currentCustomTextureFile = useMemo(() => {
		if (
			!brushTextureResourceUid ||
			isBuiltinTextureUid(brushTextureResourceUid) ||
			brushTextureResourceUid === BUILTIN_BRUSH_IDS.svg
		) {
			return null;
		}

		return (
			customTextureFiles.find((file) => file.uid === brushTextureResourceUid) ??
			null
		);
	}, [customTextureFiles, brushTextureResourceUid]);

	// Settings equal to a preset are that preset, however they got there —
	// picked from the list, synced in from a selected element, or loaded with
	// the document. Only settings matching nothing leave the list showing none.
	const matchedPresetUid = useMemo(
		() =>
			toolSnap.strokeAppearance?.paramData.params.brushSettings
				? findMatchingBrushPresetUid({
						brushSettings: tools.storedBrushSettings,
						builtinPresets,
						persistedPresets,
						documentFiles: binaryResources,
					})
				: null,
		// Read through the snapshot so this re-runs on brush edits; the getter
		// hands back the stored settings object.
		[
			toolSnap.strokeAppearance,
			tools,
			builtinPresets,
			persistedPresets,
			binaryResources,
		],
	);
	const selectedPresetUid = uiSnap.selectedBrushPresetUid ?? matchedPresetUid;

	const activePersistedPreset =
		persistedPresets.find((preset) => preset.uid === selectedPresetUid) ?? null;
	const activeBuiltinPreset =
		builtinPresets.find((preset) => preset.uid === selectedPresetUid) ?? null;
	const builtinPresetPreviewSources = useMemo(() => {
		return new Map(
			builtinPresets.map((preset) => {
				const textureUid = resolveBrushTextureUid(preset.settings);
				return [
					preset.uid,
					createBuiltinBrushPreviewSource(
						preset,
						builtinFiles.find((file) => file.uid === textureUid) ?? null,
					),
				];
			}),
		);
	}, [builtinFiles, builtinPresets]);
	const persistedPresetPreviewSources = useMemo(() => {
		return new Map(
			persistedPresets.map((preset) => [
				preset.uid,
				createPersistedBrushPreviewSource(preset),
			]),
		);
	}, [persistedPresets]);
	const activePresetPreviewSource =
		(activePersistedPreset
			? persistedPresetPreviewSources.get(activePersistedPreset.uid)
			: activeBuiltinPreset
				? builtinPresetPreviewSources.get(activeBuiltinPreset.uid)
				: null) ?? null;

	const applyBrushPreset = useEventCallback(async (presetUid: string) => {
		// A preset carries no width (see withoutStoredBrushSize), so the user's
		// working width is carried over onto the preset's settings.
		const currentSize = readStoredBrushSize(tools.storedBrushSettings);
		const keepWidth = <T>(settings: T): T =>
			currentSize != null
				? withStoredBrushSize(settings, currentSize)
				: settings;

		// Drawing takes its appearance from the selection while one exists, so a
		// preset that only reached the tool settings would not show up on the
		// next stroke.
		const applySettings = (settings: BrushSettings): void => {
			tools.setBrushSettings(settings);
			commands.updateSelectedElementsBrushSettings(tools.storedBrushSettings);
		};

		const builtinPreset = builtinPresets.find(
			(preset) => preset.uid === presetUid,
		);
		if (builtinPreset) {
			// Builtin preset settings already reference their builtin texture source.
			applySettings(keepWidth(builtinPreset.settings));
			setSelectedBrushPresetUid(builtinPreset.uid);
			return;
		}

		const preset =
			persistedPresets.find((item) => item.uid === presetUid) ??
			(await brushPresetsRepo.get(presetUid));
		if (!preset) return;

		const textureResourceUid = materializeBrushPresetTexture({
			preset,
			addEmbeddedFile: (file) => commands.addEmbeddedFile(file),
		});

		applySettings(
			keepWidth(
				withTextureResourceUid(preset.defaultSettings, textureResourceUid),
			),
		);
		setSelectedBrushPresetUid(preset.uid);
	});

	const applyBuiltinTexture = useEventCallback(
		(textureResourceUid: BuiltinBrushId) => {
			tools.setBrushSettings({
				tipSource: { kind: "file", resourceUid: textureResourceUid },
			});
			setSelectedBrushPresetUid(null);
		},
	);

	const importCustomTexture = useEventCallback(async () => {
		const handle = await FileSystem.openFileDialog({
			id: "brush-texture-import",
			types: [
				{
					description: "Image Files",
					accept: { "image/*": [".png", ".jpg", ".jpeg", ".webp"] },
				},
			],
		});
		if (!handle) return;

		const embeddedFile = await createBrushTextureFile(handle.file);
		const textureResourceUid = commands.addEmbeddedFile(embeddedFile);

		tools.setBrushSettings({
			tipSource: { kind: "file", resourceUid: textureResourceUid },
		});
		setSelectedBrushPresetUid(null);
	});

	const saveCurrentBrushPreset = useEventCallback(async (name: string) => {
		const source = await resolveCurrentTextureSource({
			builtinFiles,
			documentResources: store.document.resources,
			textureResourceUid: resolveBrushTextureUid(tools.storedBrushSettings),
		});
		if (!source) return null;

		const preset = createPersistedBrushPreset({
			name,
			defaultSettings: createBrushPresetDefaults(tools.storedBrushSettings),
			file: source.file,
			sourceBuiltinUid: source.sourceBuiltinUid,
		});

		await brushPresetsRepo.save(preset);
		await refreshPersistedPresets();
		setSelectedBrushPresetUid(preset.uid);
		return preset.uid;
	});

	const duplicateBrushPreset = useEventCallback(async (presetUid: string) => {
		const persistedPreset =
			persistedPresets.find((preset) => preset.uid === presetUid) ??
			(await brushPresetsRepo.get(presetUid));
		if (persistedPreset) {
			const nextPreset = clonePersistedBrushPreset(
				persistedPreset,
				createDuplicatedPresetName(
					persistedPreset.name,
					t("toolbar.duplicateSuffix"),
				),
			);
			await brushPresetsRepo.save(nextPreset);
			await refreshPersistedPresets();
			setSelectedBrushPresetUid(nextPreset.uid);
			return nextPreset.uid;
		}

		const builtinPreset = builtinPresets.find(
			(preset) => preset.uid === presetUid,
		);
		if (!builtinPreset) return null;

		const builtinTextureUid = resolveBrushTextureUid(builtinPreset.settings);
		const builtinFilesList = await getBuiltinBrushFiles();
		const builtinFile = builtinFilesList.find(
			(file) => file.uid === builtinTextureUid,
		);
		if (!builtinFile || !builtinTextureUid) return null;

		const nextPreset = createPersistedBrushPreset({
			name: createDuplicatedPresetName(
				builtinPreset.name,
				t("toolbar.duplicateSuffix"),
			),
			defaultSettings: builtinPreset.settings,
			file: builtinFile,
			sourceBuiltinUid: builtinTextureUid as BuiltinBrushId,
		});

		await brushPresetsRepo.save(nextPreset);
		await refreshPersistedPresets();
		setSelectedBrushPresetUid(nextPreset.uid);
		return nextPreset.uid;
	});

	const updateBrushPreset = useEventCallback(async (presetUid: string) => {
		const existingPreset =
			persistedPresets.find((p) => p.uid === presetUid) ??
			(await brushPresetsRepo.get(presetUid));
		if (!existingPreset) return;

		const source = await resolveCurrentTextureSource({
			builtinFiles,
			documentResources: store.document.resources,
			textureResourceUid: resolveBrushTextureUid(tools.storedBrushSettings),
		});
		if (!source) return;

		const updatedPreset = createPersistedBrushPreset({
			uid: existingPreset.uid,
			name: existingPreset.name,
			defaultSettings: createBrushPresetDefaults(tools.storedBrushSettings),
			file: source.file,
			sourceBuiltinUid: source.sourceBuiltinUid,
			createdAt: existingPreset.createdAt,
			updatedAt: Date.now(),
		});

		await brushPresetsRepo.save(updatedPreset);
		await refreshPersistedPresets();
		setSelectedBrushPresetUid(presetUid);
	});

	const renameBrushPreset = useEventCallback(
		async (presetUid: string, name: string) => {
			const trimmedName = name.trim();
			if (!trimmedName) return;
			await brushPresetsRepo.rename(presetUid, trimmedName);
			await refreshPersistedPresets();
		},
	);

	const deleteBrushPreset = useEventCallback(async (presetUid: string) => {
		await brushPresetsRepo.delete(presetUid);
		await refreshPersistedPresets();
		if (selectedPresetUid === presetUid) {
			setSelectedBrushPresetUid(null);
		}
	});

	const importPapbToBrushPresets = useEventCallback(async () => {
		const handle = await FileSystem.openFileDialog({
			id: "papb-import",
			types: [
				{
					description: "Paplico Brush Preset",
					accept: { "application/octet-stream": [".papb"] },
				},
			],
		});
		if (!handle) return null;

		const payload = parsePapb(await handle.file.arrayBuffer());
		const existingPreset = await brushPresetsRepo.get(payload.brushPreset.uid);
		const importedPreset = existingPreset
			? {
					...payload.brushPreset,
					uid: generateUid("brush-preset"),
					createdAt: Date.now(),
					updatedAt: Date.now(),
				}
			: {
					...payload.brushPreset,
					updatedAt: Date.now(),
				};

		await brushPresetsRepo.save(importedPreset);
		await refreshPersistedPresets();
		return importedPreset.uid;
	});

	const exportBrushPresetAsPapb = useEventCallback(
		async (presetUid: string) => {
			const preset =
				persistedPresets.find((item) => item.uid === presetUid) ??
				(await brushPresetsRepo.get(presetUid));
			if (!preset) return;

			const bytes = serializePapb(preset);
			const arrayBuffer = bytes.buffer.slice(
				bytes.byteOffset,
				bytes.byteOffset + bytes.byteLength,
			) as ArrayBuffer;
			const blob = new Blob([arrayBuffer], {
				type: "application/octet-stream",
			});
			await FileSystem.exportFile(
				blob,
				`${preset.name || "brush-preset"}.papb`,
			);
		},
	);

	return {
		builtinFiles,
		builtinPresets,
		persistedPresets,
		customTextureFiles,
		currentCustomTextureFile,
		activePersistedPreset,
		activeBuiltinPreset,
		activePresetPreviewSource,
		selectedBrushPresetUid: selectedPresetUid,
		applyBrushPreset,
		applyBuiltinTexture,
		importCustomTexture,
		saveCurrentBrushPreset,
		updateBrushPreset,
		duplicateBrushPreset,
		renameBrushPreset,
		deleteBrushPreset,
		importPapbToBrushPresets,
		exportBrushPresetAsPapb,
		refreshPersistedPresets,
		getBuiltinPresetPreviewSource: (presetUid: string) =>
			builtinPresetPreviewSources.get(presetUid) ?? null,
		getPersistedPresetPreviewSource: (presetUid: string) =>
			persistedPresetPreviewSources.get(presetUid) ?? null,
	};
}

/** Locale keys of the builtin preset names, keyed by preset uid. */
const BUILTIN_BRUSH_PRESET_NAME_KEYS: Record<string, LocalizeKeys> = {
	[BUILTIN_BRUSH_IDS.svg]: "builtinBrushPreset.pen",
	[BUILTIN_BRUSH_IDS.hardCircle]: "builtinBrushPreset.hardRound",
	[BUILTIN_BRUSH_IDS.calligraphy]: "builtinBrushPreset.calligraphy",
	[BUILTIN_BRUSH_IDS.softCircle]: "builtinBrushPreset.softCircle",
	[BUILTIN_BRUSH_IDS.pencil]: "builtinBrushPreset.pencil",
	[BUILTIN_BRUSH_IDS.airbrush]: "builtinBrushPreset.airbrush",
	[BUILTIN_BRUSH_IDS.bacon]: "builtinBrushPreset.bacon",
	[BUILTIN_BRUSH_IDS.grainy]: "builtinBrushPreset.grainy",
	"builtin-brush-watercolor": "builtinBrushPreset.watercolor",
	"builtin-brush-dry-brush": "builtinBrushPreset.dryBrush",
	"builtin-brush-bleed-watercolor": "builtinBrushPreset.bleedWatercolor",
	"builtin-brush-g-pen": "builtinBrushPreset.gPen",
	"builtin-brush-marker": "builtinBrushPreset.marker",
	"builtin-brush-ink": "builtinBrushPreset.ink",
	"builtin-brush-soft-airbrush": "builtinBrushPreset.softAirbrush",
	"builtin-brush-mixing": "builtinBrushPreset.mixing",
	"builtin-brush-smudge": "builtinBrushPreset.smudge",
	"builtin-brush-blur": "builtinBrushPreset.blur",
	"builtin-brush-scatter-blur": "builtinBrushPreset.scatterBlur",
};

export function materializeBrushPresetTexture({
	preset,
	addEmbeddedFile,
	createResourceUid = () => generateUid("file"),
}: {
	preset: PersistedBrushPreset;
	addEmbeddedFile: (file: EmbeddedFile) => string;
	createResourceUid?: () => string;
}): string {
	return addEmbeddedFile(
		createEmbeddedFileFromBrushPreset(preset, createResourceUid()),
	);
}

async function resolveCurrentTextureSource({
	builtinFiles,
	documentResources,
	textureResourceUid,
}: {
	builtinFiles: EmbeddedFile[];
	documentResources: Readonly<Record<string, DocumentResource>>;
	textureResourceUid: string | null;
}): Promise<{
	file: BinaryDocumentResource;
	sourceBuiltinUid?: BuiltinBrushId;
} | null> {
	if (
		textureResourceUid == null ||
		textureResourceUid === BUILTIN_BRUSH_IDS.svg
	) {
		return null;
	}

	const builtinFile =
		builtinFiles.find((file) => file.uid === textureResourceUid) ??
		(await getBuiltinBrushFiles()).find(
			(file) => file.uid === textureResourceUid,
		);
	if (builtinFile) {
		return {
			file: builtinFile,
			sourceBuiltinUid: builtinFile.uid as BuiltinBrushId,
		};
	}

	const customResource = documentResources[textureResourceUid];
	if (!customResource || !isBinaryResource(customResource)) {
		return null;
	}

	return { file: customResource };
}

function isBuiltinTextureUid(
	textureResourceUid: string,
): textureResourceUid is BuiltinBrushId {
	return Object.values(BUILTIN_BRUSH_IDS).includes(
		textureResourceUid as BuiltinBrushId,
	);
}

function createDuplicatedPresetName(name: string, suffix: string): string {
	return `${name} ${suffix}`.trim();
}

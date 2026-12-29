import { localAppearances } from "@paplico/core/document";
import type { Document } from "@paplico/core/schema";
import { createNullProtoRecord } from "@paplico/core/utils";
import type { Migration } from "../migrations";

const UID_MAP = createNullProtoRecord<string>({
	"builtin-brush-line": "builtin-brush-hard-circle",
	"builtin-brush-solid": "builtin-brush-soft-circle",
});

/**
 * Rename legacy brush UIDs:
 *   builtin-brush-line  → builtin-brush-hard-circle
 *   builtin-brush-solid → builtin-brush-soft-circle
 *
 * Updates textureFileUid in brush settings and embedded file UIDs.
 */
export const migBrushUidRename: Migration = {
	version: 20260304,
	migrate(doc: Document): void {
		const legacyDoc = doc as Document & {
			files?: Array<{ uid: string }>;
		};
		// Rename embedded file UIDs
		const rawResources = legacyDoc.files ?? doc.resources;
		if (Array.isArray(rawResources)) {
			for (const file of rawResources) {
				if (Object.hasOwn(UID_MAP, file.uid)) {
					file.uid = UID_MAP[file.uid]!;
				}
			}
		} else if (rawResources && typeof rawResources === "object") {
			for (const oldUid of Object.keys(rawResources)) {
				const file = rawResources[oldUid];
				if (!file) continue;
				const mapped =
					(Object.hasOwn(UID_MAP, file.uid) ? UID_MAP[file.uid] : undefined) ??
					(Object.hasOwn(UID_MAP, oldUid) ? UID_MAP[oldUid] : undefined);
				if (mapped) {
					file.uid = mapped;
					if (oldUid !== mapped) {
						delete rawResources[oldUid];
						rawResources[mapped] = file;
					}
				}
			}
		}

		// Rename textureFileUid in brush settings on every element
		for (const element of Object.values(doc.objects)) {
			if (!element.filters) continue;

			for (const filter of localAppearances(element.filters)) {
				const params = filter.paramData?.params as Record<string, any>;
				if (!params?.brushSettings?.textureFileUid) continue;

				const mapped = UID_MAP[params.brushSettings.textureFileUid];
				if (mapped) params.brushSettings.textureFileUid = mapped;
			}
		}

		// Rename textureFileUid in document-level brush presets
		// (legacy presets stored a flat `textureFileUid`).
		for (const preset of doc.brushPresets ?? []) {
			const legacy = preset as unknown as { textureFileUid?: string };
			if (
				legacy.textureFileUid != null &&
				Object.hasOwn(UID_MAP, legacy.textureFileUid)
			) {
				legacy.textureFileUid = UID_MAP[legacy.textureFileUid];
			}
			if (Object.hasOwn(UID_MAP, preset.uid)) {
				preset.uid = UID_MAP[preset.uid]!;
			}
		}
	},
};

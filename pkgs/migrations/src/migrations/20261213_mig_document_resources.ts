import {
	normalizeBrushSettingsResourceUids,
	normalizeFiltersResourceUids,
	normalizeLegacyResourceEntry,
	normalizeProofProfileResourceUid,
	normalizeScene3DNodesResourceUids,
} from "@paplico/core/io";
import type { Document, DocumentResource } from "@paplico/core/schema";
import { createNullProtoRecord } from "@paplico/core/utils";
import type { Migration } from "../migrations";

/**
 * Migrates `Document.files` to `Document.resources` (`type: "file" | "linked" | "external"`,
 * `mimeType`) and renames `fileUid` references across `ImageObject`, `BrushArtSource`,
 * `Scene3DNode`, and `ProofProfileRef` to `resourceUid`.
 */
export const migDocumentResources: Migration = {
	version: 20261213,
	migrate(doc: Document): void {
		const legacyDoc = doc as Document & {
			files?: unknown[];
		};
		const rawResources = (doc as { resources?: unknown }).resources;
		const nextResources = createNullProtoRecord<DocumentResource>();

		if (Array.isArray(legacyDoc.files)) {
			for (const entry of legacyDoc.files) {
				const normalized = normalizeLegacyResourceEntry(entry);
				if (normalized) nextResources[normalized.uid] = normalized;
			}
			delete legacyDoc.files;
		}

		if (
			rawResources &&
			typeof rawResources === "object" &&
			!Array.isArray(rawResources)
		) {
			for (const [key, entry] of Object.entries(
				rawResources as Record<string, unknown>,
			)) {
				const normalized = normalizeLegacyResourceEntry(entry, key);
				if (normalized) nextResources[normalized.uid] = normalized;
			}
		}

		doc.resources = nextResources;

		for (const element of Object.values(doc.objects)) {
			if (element.type === "image") {
				const raw = element as unknown as {
					fileUid?: string;
					resourceUid?: string;
				};
				if (raw.resourceUid === undefined && typeof raw.fileUid === "string") {
					raw.resourceUid = raw.fileUid;
				}
				delete raw.fileUid;
			}
			if (element.filters) {
				normalizeFiltersResourceUids(element.filters);
			}
		}

		for (const preset of doc.brushPresets ?? []) {
			normalizeBrushSettingsResourceUids(preset.settings);
		}

		for (const preset of doc.appearancePresets ?? []) {
			normalizeFiltersResourceUids(preset.filters);
		}

		for (const scene of Object.values(doc.scenes3d ?? {})) {
			normalizeScene3DNodesResourceUids(scene.nodes);
		}

		if (doc.colorProfile && "proofProfile" in doc.colorProfile) {
			const normalizedProof = normalizeProofProfileResourceUid(
				doc.colorProfile.proofProfile,
			);
			if (normalizedProof) {
				doc.colorProfile.proofProfile = normalizedProof;
			}
		}
	},
};

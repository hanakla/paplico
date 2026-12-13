import type { ProofProfileRef } from "../../color/types";
import {
	buildBinaryDocumentResource,
	parseExternalProvidedResource,
} from "../../document/resources";
import type {
	BrushSettings,
	Document,
	DocumentResource,
	Filter,
	Scene3DNode,
} from "../../schema";
import { createNullProtoRecord } from "../../utils/lang";
import type { Migration } from "./index";

/**
 * The former document field and Yjs root map that held embedded/linked binary
 * files before they became `Document.resources`.
 */
export const LEGACY_FILES_KEY = "files";

type LegacyEmbeddedFileEntry = {
	uid: string;
	name: string;
	type: string;
	mimeType?: string;
	hash?: string;
	bin?: Uint8Array;
	sourcePath?: string;
	providerId?: string;
	data?: unknown;
};

/**
 * Migrates `Document.files` to `Document.resources` (`type: "file" | "linked" | "external"`,
 * `mimeType`) and renames `fileUid` references across `ImageObject`, `BrushArtSource`,
 * `Scene3DNode`, and `ProofProfileRef` to `resourceUid`.
 */
export const migDocumentResources: Migration = {
	version: 20261213,
	migrate(doc: Document): void {
		const legacyDoc = doc as Document & {
			files?: LegacyEmbeddedFileEntry[];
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
				rewriteFileUidsInPlace(element.filters);
			}
		}

		for (const preset of doc.brushPresets ?? []) {
			rewriteFileUidsInPlace(preset.settings);
		}

		for (const preset of doc.appearancePresets ?? []) {
			rewriteFileUidsInPlace(preset.filters);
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

/**
 * Normalizes legacy `{ kind: "file", fileUid }` references inside standalone
 * persisted `BrushSettings` (e.g. `.papb` v2 files and preset databases).
 */
export function normalizeBrushSettingsResourceUids(
	settings: BrushSettings,
): BrushSettings {
	rewriteFileUidsInPlace(settings);
	return settings;
}

/**
 * Normalizes legacy `{ kind: "file", fileUid }` references inside standalone
 * persisted `Filter[]` stacks (e.g. appearance preset databases).
 */
export function normalizeFiltersResourceUids(filters: Filter[]): Filter[] {
	rewriteFileUidsInPlace(filters);
	return filters;
}

/**
 * Rewrites legacy `fileUid` fields on `figure` / `mesh` `Scene3DNode` entries
 * into `resourceUid` in place and removes leftover `fileUid` keys.
 */
export function normalizeScene3DNodesResourceUids(nodes: Scene3DNode[]): void {
	for (const node of nodes) {
		if (node.kind === "figure" || node.kind === "mesh") {
			const rawNode = node as unknown as {
				fileUid?: string;
				resourceUid?: string;
			};
			if (
				typeof rawNode.resourceUid !== "string" &&
				typeof rawNode.fileUid === "string"
			) {
				rawNode.resourceUid = rawNode.fileUid;
			}
			delete rawNode.fileUid;
		}
	}
}

/**
 * Validates and normalizes a `ProofProfileRef` (upgrading legacy
 * `{ kind: "embedded", fileUid }` to `{ kind: "embedded", resourceUid }`).
 */
export function normalizeProofProfileResourceUid(
	value: unknown,
): ProofProfileRef | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const ref = value as Record<string, unknown>;
	if (ref.kind === "builtin") {
		return ref.id === "srgb" || ref.id === "display-p3"
			? { kind: "builtin", id: ref.id }
			: undefined;
	}
	if (ref.kind === "embedded") {
		const uid =
			typeof ref.resourceUid === "string"
				? ref.resourceUid
				: typeof ref.fileUid === "string"
					? ref.fileUid
					: null;
		return uid !== null ? { kind: "embedded", resourceUid: uid } : undefined;
	}
	return undefined;
}

/**
 * Normalizes an untrusted or legacy resource entry (`files` or `resources`)
 * into a well-formed `DocumentResource`, or `null` if required identity fields
 * are missing.
 */
export function normalizeLegacyResourceEntry(
	raw: unknown,
	fallbackUid?: string,
	overrideSourcePath?: string,
	options?: { allowDirectData?: boolean },
): DocumentResource | null {
	if (raw == null || typeof raw !== "object") return null;
	const entry = raw as Partial<LegacyEmbeddedFileEntry> & {
		dataJson?: unknown;
	};
	if (entry.type === "external") {
		return parseExternalProvidedResource(entry, {
			fallbackUid,
			allowDirectData: options?.allowDirectData,
		});
	}

	const uid =
		typeof entry.uid === "string" && entry.uid.length > 0
			? entry.uid
			: fallbackUid;
	if (!uid) return null;

	const bin =
		entry.bin instanceof Uint8Array
			? entry.bin
			: Array.isArray(entry.bin)
				? new Uint8Array(entry.bin)
				: new Uint8Array(0);
	const sourcePath =
		overrideSourcePath !== undefined
			? overrideSourcePath
			: typeof entry.sourcePath === "string" && entry.sourcePath.length > 0
				? entry.sourcePath
				: undefined;

	return buildBinaryDocumentResource({
		uid,
		name: entry.name,
		mimeType: entry.mimeType,
		legacyType: entry.type,
		hash: entry.hash,
		bin,
		sourcePath,
	});
}

// Helpers

function rewriteFileUidsInPlace(
	value: unknown,
	visited: WeakSet<object> = new WeakSet(),
): void {
	if (value == null || typeof value !== "object") return;
	if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
	if (visited.has(value)) return;
	visited.add(value);

	if (Array.isArray(value)) {
		for (const item of value) rewriteFileUidsInPlace(item, visited);
		return;
	}

	const record = value as Record<string, unknown>;
	if (record.kind === "file" && typeof record.fileUid === "string") {
		if (typeof record.resourceUid !== "string") {
			record.resourceUid = record.fileUid;
		}
		delete record.fileUid;
	}

	for (const child of Object.values(record)) {
		rewriteFileUidsInPlace(child, visited);
	}
}

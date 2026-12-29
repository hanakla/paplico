import type { ProofProfileRef } from "../color/types";
import {
	buildBinaryDocumentResource,
	parseExternalProvidedResource,
} from "../document/resources";
import type {
	BrushSettings,
	CubicBezierSegment,
	DocumentResource,
	FilterEntry,
	Path,
	Scene3DNode,
} from "../schema";
import { measureSegmentsLength } from "../utils/geometry/primitives/strokeRange";

// Former names and shapes that Yjs rooms, papf files and recordings still
// hold. They are read where the storage is read, before any migration runs.

/** The `type` a 3D scene element was stored under before it became "scene3d". */
export const LEGACY_SCENE3D_TYPE = "reference3d";

/**
 * The document field, papf metadata field and Yjs root map that held the
 * shared 3D scene definitions before they became `scenes3d`.
 */
export const LEGACY_SCENES3D_KEY = "references3d";

/**
 * The former document field and Yjs root map that held embedded/linked binary
 * files before they became `Document.resources`.
 */
export const LEGACY_FILES_KEY = "files";

/**
 * The fields a path cut out of a stroke stored before distanceStart and
 * distanceEnd: where it began and ended on that stroke, as ratios of the
 * stroke's length. Absent values meant 0 and 1.
 */
export interface LegacyPathRange {
	pathStart?: number;
	pathEnd?: number;
}

/** Keys of LegacyPathRange, for storage that holds a path field by field. */
export const LEGACY_PATH_RANGE_KEYS = ["pathStart", "pathEnd"] as const;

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
 * The distanceStart and distanceEnd a ratio range stands for on a path of
 * `segments`.
 *
 * The ratios only say which share of the stroke the path covers, so the
 * stroke's length is taken from the path as it is now: its own length
 * divided by that share. A range that covers no share gives no length to
 * work from, and the path becomes a whole stroke.
 */
export function distanceRangeFromLegacy(
	segments: readonly CubicBezierSegment[],
	range: LegacyPathRange,
): Pick<Path, "distanceStart" | "distanceEnd"> {
	const start = Math.max(range.pathStart ?? 0, 0);
	const end = Math.min(range.pathEnd ?? 1, 1);
	// Written this way round so a ratio that is not a number is rejected too.
	if (!(end > start)) return {};

	const strokeLength = measureSegmentsLength(segments) / (end - start);
	return {
		...(start > 0 && { distanceStart: start * strokeLength }),
		...(end < 1 && { distanceEnd: (1 - end) * strokeLength }),
	};
}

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
 * persisted appearance stacks (e.g. appearance preset databases).
 */
export function normalizeFiltersResourceUids<T extends FilterEntry>(
	filters: T[],
): T[] {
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

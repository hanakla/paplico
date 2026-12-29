import type {
	BinaryDocumentResource,
	Document,
	ExternalProvidedFile,
} from "../schema";
import { createNullProtoRecord, safeJSONParse } from "../utils/lang";

interface ParseExternalResourceOptions {
	fallbackUid?: string;
	/**
	 * When false, ignores `raw.data` and only accepts JSON-parsed `raw.dataJson`.
	 * Used on Yjs room extraction so untrusted non-JSON Yjs objects cannot cross
	 * into `ExternalProvidedFile.data`.
	 */
	allowDirectData?: boolean;
	/** Require `raw.name` to be an explicit string instead of falling back to `uid`. */
	requireName?: boolean;
}

interface BinaryResourceInit {
	uid: string;
	name?: unknown;
	mimeType?: unknown;
	legacyType?: unknown;
	hash?: unknown;
	bin: Uint8Array;
	sourcePath?: string;
}

/**
 * Ensures all ID-keyed dictionary maps on `doc` have a `null` prototype so
 * arbitrary IDs (`"toString"`, `"constructor"`, `"__proto__"`) never collide
 * with `Object.prototype`. Mutates `doc` in place and returns it.
 */
export function normalizeDocumentMaps(doc: Document): Document {
	if (doc.objects && Object.getPrototypeOf(doc.objects) !== null) {
		doc.objects = createNullProtoRecord(doc.objects);
	}
	if (
		doc.layerNodes &&
		!Array.isArray(doc.layerNodes) &&
		Object.getPrototypeOf(doc.layerNodes) !== null
	) {
		doc.layerNodes = createNullProtoRecord(doc.layerNodes);
	}
	if (
		doc.resources &&
		!Array.isArray(doc.resources) &&
		Object.getPrototypeOf(doc.resources) !== null
	) {
		doc.resources = createNullProtoRecord(doc.resources);
	}
	if (doc.defs && Object.getPrototypeOf(doc.defs) !== null) {
		doc.defs = createNullProtoRecord(doc.defs);
	}
	if (
		doc.customElementSharedData &&
		Object.getPrototypeOf(doc.customElementSharedData) !== null
	) {
		doc.customElementSharedData = createNullProtoRecord(
			doc.customElementSharedData,
		);
	}
	return doc;
}

/**
 * Validates and normalizes an untrusted external resource descriptor, returning
 * `null` if required identity fields (`uid`, `providerId`, or `name` when
 * `requireName` is set) are missing or empty.
 */
export function parseExternalProvidedResource(
	raw: unknown,
	options?: ParseExternalResourceOptions,
): ExternalProvidedFile | null {
	if (raw == null || typeof raw !== "object") return null;
	const entry = raw as {
		uid?: unknown;
		type?: unknown;
		name?: unknown;
		providerId?: unknown;
		data?: unknown;
		dataJson?: unknown;
	};
	if (entry.type !== "external") return null;
	const uid =
		typeof entry.uid === "string" && entry.uid.length > 0
			? entry.uid
			: options?.fallbackUid;
	if (typeof uid !== "string" || uid.length === 0) return null;
	if (typeof entry.providerId !== "string") return null;
	if (options?.requireName && typeof entry.name !== "string") return null;
	const name = typeof entry.name === "string" ? entry.name : uid;

	const allowDirectData = options?.allowDirectData !== false;
	let data: unknown;
	if (allowDirectData && entry.data !== undefined) {
		data = entry.data;
	} else if (typeof entry.dataJson === "string") {
		const parsed = safeJSONParse(entry.dataJson);
		data = parsed.ok ? parsed.result : null;
	} else {
		data = allowDirectData ? entry.data : null;
	}

	return {
		uid,
		type: "external",
		name,
		providerId: entry.providerId,
		data,
	};
}

/**
 * Builds a normalized `EmbeddedFile` (`type: "file"`) or `LinkedFile`
 * (`type: "linked"`) from manifest/legacy fields and decoded bytes.
 */
export function buildBinaryDocumentResource(
	init: BinaryResourceInit,
): BinaryDocumentResource {
	const name = typeof init.name === "string" ? init.name : init.uid;
	const mimeType =
		typeof init.mimeType === "string" && init.mimeType.length > 0
			? init.mimeType
			: typeof init.legacyType === "string" &&
					init.legacyType.length > 0 &&
					init.legacyType !== "file" &&
					init.legacyType !== "linked" &&
					init.legacyType !== "external"
				? init.legacyType
				: "application/octet-stream";
	const hash = typeof init.hash === "string" ? init.hash : "";

	if (typeof init.sourcePath === "string" && init.sourcePath.length > 0) {
		return {
			uid: init.uid,
			type: "linked",
			name,
			mimeType,
			hash,
			bin: init.bin,
			sourcePath: init.sourcePath,
		};
	}

	return {
		uid: init.uid,
		type: "file",
		name,
		mimeType,
		hash,
		bin: init.bin,
	};
}

/**
 * Serializes `ExternalProvidedFile.data` as JSON. Returns `null` when
 * `JSON.stringify` throws so unserializable values never masquerade as `"null"`.
 */
export function trySerializeExternalResourceData(data: unknown): string | null {
	try {
		return JSON.stringify(data ?? null) ?? "null";
	} catch {
		return null;
	}
}

/**
 * Whether an existing resource record (in-memory `DocumentResource` or Yjs
 * serialized entry carrying `dataJson`) represents the same external resource
 * descriptor as `candidate`.
 */
export function isSameExternalResource(
	existing: {
		type?: unknown;
		name?: unknown;
		providerId?: unknown;
		data?: unknown;
		dataJson?: unknown;
	},
	candidate: ExternalProvidedFile,
): boolean {
	if (
		existing.type !== "external" ||
		existing.name !== candidate.name ||
		existing.providerId !== candidate.providerId
	) {
		return false;
	}
	const nextJson = trySerializeExternalResourceData(candidate.data);
	if (nextJson === null) {
		return (
			typeof existing.dataJson !== "string" &&
			Object.is(existing.data, candidate.data)
		);
	}
	const existingJson =
		typeof existing.dataJson === "string"
			? existing.dataJson
			: trySerializeExternalResourceData(existing.data);
	return existingJson === nextJson;
}

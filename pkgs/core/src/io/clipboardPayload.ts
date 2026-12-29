import { parseExternalProvidedResource } from "../document/resources";
import { DEFAULT_LENGTH_UNIT } from "../document/units";
import type {
	AnyArtObject,
	CustomElementSharedData,
	Document,
	ExternalProvidedFile,
} from "../schema";
import { createNullProtoRecord } from "../utils/lang";
import {
	type DocumentMigrator,
	LATEST_SCHEMA_VERSION,
	migrateDocument,
	UNVERSIONED_SCHEMA_BASELINE,
} from "./documentMigration";

// The "web " prefix marks a custom type for the Chromium Clipboard API; on
// other browsers infra/Clipboard tucks the same bytes into text/html.
/** Clipboard entry carrying Paplico elements together with their schema version. */
export const PAPLICO_ELEMENTS_MIME = "web application/x-paplico-elements-v2";
/** Clipboard entry older clients wrote: a bare element array with no version. */
export const LEGACY_PAPLICO_ELEMENTS_MIME =
	"web application/x-paplico-elements";

/** What a Paplico clipboard entry carries once read. */
export interface ClipboardElements {
	objects: AnyArtObject[];
	/**
	 * Pure-JSON external resource descriptors referenced by `objects`, carried
	 * so cross-document paste preserves external image sources.
	 */
	externalResources?: ExternalProvidedFile[];
	/** Id of the document the elements were copied from. */
	documentId?: string;
	/** The shared data that the custom elements among `objects` point to. */
	customElementSharedData?: CustomElementSharedData[];
	/** World-space top-left corner of the artboard the copied elements ride
	 *  on. Paste in front / back keeps the elements at the same spot relative
	 *  to the focused artboard's corner. Absent when they ride on none. */
	artboardOrigin?: { x: number; y: number };
}

interface ElementsPayload extends ClipboardElements {
	version: number;
}

/** Serialize elements for the clipboard, stamped with this client's schema version. */
export function encodeElementsPayload(
	objects: AnyArtObject[],
	artboardOrigin?: ClipboardElements["artboardOrigin"],
	externalResources?: ExternalProvidedFile[],
	shared?: Pick<ClipboardElements, "documentId" | "customElementSharedData">,
): string {
	return JSON.stringify({
		version: LATEST_SCHEMA_VERSION,
		objects,
		...(externalResources && externalResources.length > 0
			? { externalResources }
			: {}),
		...(shared?.customElementSharedData?.length ? shared : {}),
		artboardOrigin,
	} satisfies ElementsPayload);
}

/**
 * The contents of a Paplico clipboard entry, with its elements brought up to
 * this client's schema. A legacy entry is taken to be at
 * UNVERSIONED_SCHEMA_BASELINE. Returns null for an entry this client cannot
 * read: one written by a newer client, or by an older one without a `migrator`.
 */
export function decodeElementsPayload(
	mime: string,
	json: string,
	migrator: DocumentMigrator | undefined,
): ClipboardElements | null {
	const payload: ElementsPayload =
		mime === LEGACY_PAPLICO_ELEMENTS_MIME
			? { version: UNVERSIONED_SCHEMA_BASELINE, objects: JSON.parse(json) }
			: JSON.parse(json);
	if (payload.version > LATEST_SCHEMA_VERSION) return null;
	const { artboardOrigin } = payload;
	const externalResources = sanitizeExternalResources(
		payload.externalResources,
	);
	const customElementSharedData = sanitizeSharedData(
		payload.customElementSharedData,
	);
	const carried = {
		...(externalResources && { externalResources }),
		...(customElementSharedData && { customElementSharedData }),
		...(typeof payload.documentId === "string" && {
			documentId: payload.documentId,
		}),
		artboardOrigin,
	};
	if (payload.version === LATEST_SCHEMA_VERSION) {
		return { objects: payload.objects, ...carried };
	}

	if (!migrator) return null;

	// Migrations walk a document, so the elements travel through one holding
	// only them. An element a migration drops leaves the paste with it.
	const doc: Document = {
		id: "",
		objects: createNullProtoRecord(
			payload.objects.map((obj) => [obj.id, obj] as const),
		),
		layerNodes: createNullProtoRecord(),
		layerTree: [],
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources: createNullProtoRecord(),
		artboards: [],
		brushPresets: [],
		units: DEFAULT_LENGTH_UNIT,
		schemaVersion: payload.version,
	};
	migrateDocument(doc, migrator);
	const migratedObjects = payload.objects.flatMap(
		(obj) => doc.objects[obj.id] ?? [],
	);
	return { objects: migratedObjects, ...carried };
}

function sanitizeSharedData(
	raw: unknown,
): CustomElementSharedData[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const valid = raw.flatMap((item): CustomElementSharedData[] => {
		const { id, customType, name, data, resourceUids } = item ?? {};
		if (typeof id !== "string" || typeof customType !== "string") return [];
		if (typeof data !== "object" || data === null || Array.isArray(data)) {
			return [];
		}
		return [
			{
				id,
				customType,
				data,
				...(typeof name === "string" && { name }),
				...(Array.isArray(resourceUids) && {
					resourceUids: resourceUids.filter((uid) => typeof uid === "string"),
				}),
			},
		];
	});
	return valid.length > 0 ? valid : undefined;
}

function sanitizeExternalResources(
	raw: unknown,
): ExternalProvidedFile[] | undefined {
	if (!Array.isArray(raw) || raw.length === 0) return undefined;
	const valid: ExternalProvidedFile[] = [];
	for (const item of raw) {
		const parsed = parseExternalProvidedResource(item, { requireName: true });
		if (parsed) valid.push(parsed);
	}
	return valid.length > 0 ? valid : undefined;
}

/**
 * The contents of the first Paplico entry among clipboard items, or null when
 * no item carries elements this client can read.
 */
export async function readClipboardElements(
	items: readonly ClipboardItem[],
	migrator: DocumentMigrator | undefined,
): Promise<ClipboardElements | null> {
	for (const item of items) {
		const mime = [PAPLICO_ELEMENTS_MIME, LEGACY_PAPLICO_ELEMENTS_MIME].find(
			(candidate) => item.types.includes(candidate),
		);
		if (!mime) continue;
		const blob = await item.getType(mime);
		const elements = decodeElementsPayload(mime, await blob.text(), migrator);
		if (elements?.objects.length) return elements;
	}
	return null;
}

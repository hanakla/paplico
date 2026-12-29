/**
 * PAPF (Paplico Packed Format) v1 - Lazy reader.
 *
 * Operates on a Blob (or File) and provides lazy random access to sections
 * via Blob.slice(). Only the header, footer, TOC, and META are read eagerly;
 * embedded files and timelapse data are loaded on demand.
 */

import { decode } from "cbor-x";
import {
	buildBinaryDocumentResource,
	parseExternalProvidedResource,
} from "../../document/resources";
import { DEFAULT_LENGTH_UNIT } from "../../document/units";
import { PaplicoError } from "../../errors";
import {
	type Document,
	type DocumentResource,
	isBleedMargins,
	normalizeAppearanceFields,
} from "../../schema";
import type {
	TimelapseData,
	TimelapseEntry,
	TimelapsePackedBlock,
} from "../../timelapse/types";
import { createNullProtoRecord } from "../../utils/lang";
import { crc32, decompressDeflate } from "../binaryUtils";
import {
	type DocumentMigrator,
	LATEST_SCHEMA_VERSION,
	type MigrationContext,
	migrateDocument,
} from "../documentMigration";
import type { DocumentWithLegacyScenes3D } from "../legacyStorage";
import {
	type Codec,
	Codec as CodecEnum,
	FILE_HEADER_BYTES,
	FOOTER_BYTES,
	MAGIC_FOOTER,
	MAGIC_HEADER,
	MAGIC_SECTION,
	type MetaPayload,
	type ParsedToc,
	type ParsedTocEntry,
	type ResourceManifestEntry,
	SECTION_HEADER_BYTES,
	SectionType,
	type TimelapseManifestPayload,
	TOC_ENTRY_BYTES,
	TOC_HEADER_BYTES,
	TOC_KEY_NONE,
} from "./types";

// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

async function readSlice(
	source: Blob,
	offset: number | bigint,
	length: number,
): Promise<Uint8Array> {
	const start = Number(offset);
	if (start < 0 || length < 0 || start + length > source.size) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: readSlice out of bounds (offset=${start}, length=${length}, sourceSize=${source.size})`,
		);
	}
	const blob = source.slice(start, start + length);
	const buf = await blob.arrayBuffer();
	return new Uint8Array(buf);
}

function magicEquals(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------
// Binary structure parsers
// ---------------------------------------------------------------------------

function parseFileHeader(data: Uint8Array): {
	formatMajor: number;
	formatMinor: number;
	createdAtMs: bigint;
} {
	if (data.length < FILE_HEADER_BYTES) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			"PAPF: file too small to contain a valid header",
		);
	}

	const magic = data.subarray(0, 4);
	if (!magicEquals(magic, MAGIC_HEADER)) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			"PAPF: invalid file header magic",
		);
	}

	const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const formatMajor = dv.getUint16(4, true);
	const formatMinor = dv.getUint16(6, true);
	const headerBytes = dv.getUint32(8, true);

	if (headerBytes !== FILE_HEADER_BYTES) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			`PAPF: unexpected headerBytes ${headerBytes}, expected ${FILE_HEADER_BYTES}`,
		);
	}

	const createdAtMs = dv.getBigUint64(16, true);

	return { formatMajor, formatMinor, createdAtMs };
}

function parseFooter(data: Uint8Array): {
	formatMajor: number;
	formatMinor: number;
	tocSectionOffset: bigint;
	tocSectionBytes: bigint;
	fileBytes: bigint;
	tocPayloadCrc32: number;
} {
	if (data.length < FOOTER_BYTES) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			"PAPF: file too small to contain a valid footer",
		);
	}

	const magic = data.subarray(0, 4);
	if (!magicEquals(magic, MAGIC_FOOTER)) {
		throw new PaplicoError("PAPF_INVALID_FILE", "PAPF: invalid footer magic");
	}

	const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const formatMajor = dv.getUint16(4, true);
	const formatMinor = dv.getUint16(6, true);
	const footerBytes = dv.getUint16(8, true);

	if (footerBytes !== FOOTER_BYTES) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			`PAPF: unexpected footerBytes ${footerBytes}, expected ${FOOTER_BYTES}`,
		);
	}

	const tocSectionOffset = dv.getBigUint64(12, true);
	const tocSectionBytes = dv.getBigUint64(20, true);
	const fileBytes = dv.getBigUint64(28, true);
	const tocPayloadCrc32 = dv.getUint32(36, true);

	return {
		formatMajor,
		formatMinor,
		tocSectionOffset,
		tocSectionBytes,
		fileBytes,
		tocPayloadCrc32,
	};
}

// ---------------------------------------------------------------------------
// TOC parser
// ---------------------------------------------------------------------------

function parseToc(sectionData: Uint8Array): ParsedToc {
	// sectionData starts at the PSEC header of the TOC section.
	// Validate section header magic.
	const secMagic = sectionData.subarray(0, 4);
	if (!magicEquals(secMagic, MAGIC_SECTION)) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			"PAPF: invalid TOC section header magic",
		);
	}

	const secDv = new DataView(
		sectionData.buffer,
		sectionData.byteOffset,
		sectionData.byteLength,
	);
	const secType = secDv.getUint16(4, true);
	if (secType !== SectionType.TOC) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: expected TOC section type 0x00FF, got 0x${secType.toString(16).padStart(4, "0")}`,
		);
	}

	// TOC payload starts after the 16B section header.
	const payload = sectionData.subarray(SECTION_HEADER_BYTES);
	const dv = new DataView(
		payload.buffer,
		payload.byteOffset,
		payload.byteLength,
	);

	// TocHeader (16 bytes)
	if (payload.length < TOC_HEADER_BYTES) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			"PAPF: TOC payload too small for TocHeader",
		);
	}

	const tocMajor = dv.getUint16(0, true);
	if (tocMajor !== 1) {
		throw new PaplicoError(
			"PAPF_UNSUPPORTED_VERSION",
			`PAPF: unsupported TOC major version ${tocMajor}`,
		);
	}

	const entryCount = dv.getUint32(4, true);
	const stringTableBytes = dv.getUint32(8, true);

	const MAX_TOC_ENTRIES = 100_000;
	const MAX_STRING_TABLE_BYTES = 10 * 1024 * 1024; // 10 MB

	if (entryCount > MAX_TOC_ENTRIES) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: TOC entryCount ${entryCount} exceeds maximum ${MAX_TOC_ENTRIES}`,
		);
	}
	if (stringTableBytes > MAX_STRING_TABLE_BYTES) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: TOC stringTableBytes ${stringTableBytes} exceeds maximum ${MAX_STRING_TABLE_BYTES}`,
		);
	}

	const entriesStart = TOC_HEADER_BYTES;
	const entriesEnd = entriesStart + entryCount * TOC_ENTRY_BYTES;
	const stringTableStart = entriesEnd;

	if (payload.length < stringTableStart + stringTableBytes) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			"PAPF: TOC payload too small for declared entries + string table",
		);
	}

	// Decode string table
	const stringTableBuf = payload.subarray(
		stringTableStart,
		stringTableStart + stringTableBytes,
	);
	const stringTable = decodeStringTable(stringTableBuf);

	// Parse entries
	const entries: ParsedTocEntry[] = [];
	const byKey = new Map<string, ParsedTocEntry>();
	const fileByUid = new Map<string, ParsedTocEntry>();
	const timelapseBlocks: ParsedTocEntry[] = [];
	let metaEntry: ParsedTocEntry | null = null;

	for (let i = 0; i < entryCount; i++) {
		const off = entriesStart + i * TOC_ENTRY_BYTES;

		const sectionOffset = dv.getBigUint64(off, true);
		const storedBytes = dv.getUint32(off + 8, true);
		const rawBytes = dv.getUint32(off + 12, true);
		const keyOffset = dv.getUint32(off + 16, true);
		const aux0 = dv.getUint32(off + 20, true);
		const aux1 = dv.getUint32(off + 24, true);
		const sType = dv.getUint16(off + 28, true) as SectionType;
		const codec = payload[off + 30] as Codec;
		const flags = payload[off + 31];

		const key =
			keyOffset !== TOC_KEY_NONE ? (stringTable.get(keyOffset) ?? null) : null;

		const entry: ParsedTocEntry = {
			sectionType: sType,
			codec,
			sectionOffset,
			payloadOffset: sectionOffset + BigInt(SECTION_HEADER_BYTES),
			storedBytes,
			rawBytes: rawBytes === 0 ? null : rawBytes,
			key,
			aux0,
			aux1,
			flags,
		};

		entries.push(entry);

		if (key != null) {
			byKey.set(key, entry);
		}

		if (sType === SectionType.FILE && key != null) {
			fileByUid.set(key, entry);
		} else if (sType === SectionType.TMLB) {
			timelapseBlocks.push(entry);
		} else if (sType === SectionType.META) {
			if (metaEntry != null) {
				throw new PaplicoError(
					"PAPF_CORRUPTED",
					"PAPF: multiple META sections found",
				);
			}
			metaEntry = entry;
		}
	}

	if (metaEntry == null) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			"PAPF: no META section found in TOC",
		);
	}

	// Sort timelapse blocks by aux0 (block index)
	timelapseBlocks.sort((a, b) => a.aux0 - b.aux0);

	return { entries, byKey, fileByUid, timelapseBlocks, metaEntry };
}

/**
 * Decode a NUL-terminated string table into a map from byte offset to string.
 */
function decodeStringTable(buf: Uint8Array): Map<number, string> {
	const result = new Map<number, string>();
	const decoder = new TextDecoder("utf-8");
	let start = 0;

	for (let i = 0; i < buf.length; i++) {
		if (buf[i] === 0) {
			const str = decoder.decode(buf.subarray(start, i));
			result.set(start, str);
			start = i + 1;
		}
	}

	return result;
}

// ---------------------------------------------------------------------------
// Decompression
// ---------------------------------------------------------------------------

async function decompressPayload(
	data: Uint8Array,
	codec: Codec,
): Promise<Uint8Array> {
	if (codec === CodecEnum.None) {
		return data;
	}

	if (codec === CodecEnum.Deflate) {
		return decompressDeflate(data);
	}

	throw new PaplicoError("PAPF_CORRUPTED", `PAPF: unknown codec ${codec}`);
}

// ---------------------------------------------------------------------------
// PapfFile class
// ---------------------------------------------------------------------------

export class PapfFile {
	private readonly source: Blob;
	private readonly _meta: MetaPayload;
	private readonly _toc: ParsedToc;
	private readonly _formatMajor: number;
	private readonly _formatMinor: number;
	private readonly migrator: DocumentMigrator | undefined;

	public constructor(
		source: Blob,
		meta: MetaPayload,
		toc: ParsedToc,
		formatMajor: number,
		formatMinor: number,
		migrator?: DocumentMigrator,
	) {
		this.source = source;
		this._meta = meta;
		this._toc = toc;
		this._formatMajor = formatMajor;
		this._formatMinor = formatMinor;
		this.migrator = migrator;
	}

	public get meta(): MetaPayload {
		return this._meta;
	}

	// lint-unused-ignore: lets tests read the state
	public get toc(): ParsedToc {
		return this._toc;
	}

	private getResourceManifest(): ResourceManifestEntry[] {
		if (this._meta.resourceManifest) return this._meta.resourceManifest;
		return (this._meta.fileManifest ?? []).map(
			(entry): ResourceManifestEntry =>
				typeof entry.sourcePath === "string" && entry.sourcePath.length > 0
					? {
							uid: entry.uid,
							type: "linked",
							name: entry.name,
							mimeType: entry.type,
							hash: entry.hash,
							byteLength: entry.byteLength,
							sourcePath: entry.sourcePath,
						}
					: {
							uid: entry.uid,
							type: "file",
							name: entry.name,
							mimeType: entry.type,
							hash: entry.hash,
							byteLength: entry.byteLength,
						},
		);
	}

	private assertSupportedSchemaVersion(): void {
		const { document: docMeta } = this._meta;
		if ((docMeta.schemaVersion ?? 0) > LATEST_SCHEMA_VERSION) {
			throw new PaplicoError(
				"PAPF_UNSUPPORTED_VERSION",
				`PAPF: document schema version ${docMeta.schemaVersion} is newer than the supported ${LATEST_SCHEMA_VERSION}`,
			);
		}
	}

	/**
	 * Lazy-load a single resource by UID.
	 * External resources resolve from META without a FILE section; binary
	 * resources read and decompress their requested FILE section payload.
	 */
	private async getResource(uid: string): Promise<DocumentResource> {
		this.assertSupportedSchemaVersion();
		const entries = this.getResourceManifest();
		const manifest = entries.find((r) => r.uid === uid);
		if (manifest?.type === "external") {
			const parsed = parseExternalProvidedResource(manifest, {
				requireName: true,
			});
			if (!parsed) {
				throw new PaplicoError(
					"PAPF_CORRUPTED",
					`PAPF: malformed external resource manifest entry for uid "${uid}"`,
				);
			}
			return parsed;
		}

		const tocEntry = this._toc.fileByUid.get(uid);
		if (!tocEntry) {
			const inManifest = manifest !== undefined;
			const detail = inManifest
				? "uid exists in META manifest but has no corresponding FILE section in TOC (possible corruption)"
				: "uid not found in either TOC or META manifest";
			throw new PaplicoError(
				"PAPF_MISSING_FILE_ENTRY",
				`PAPF: no FILE section for uid "${uid}": ${detail}`,
			);
		}

		if (!manifest) {
			throw new PaplicoError(
				"PAPF_MISSING_FILE_ENTRY",
				`PAPF: no resource manifest entry found for uid "${uid}"`,
			);
		}

		const MAX_SECTION_BYTES = 1024 * 1024 * 1024; // 1 GB
		if (tocEntry.storedBytes > MAX_SECTION_BYTES) {
			throw new PaplicoError(
				"PAPF_CORRUPTED",
				`PAPF: FILE section for uid "${uid}" declares ${tocEntry.storedBytes} bytes, exceeding the ${MAX_SECTION_BYTES} byte limit`,
			);
		}

		const compressed = await readSlice(
			this.source,
			tocEntry.payloadOffset,
			tocEntry.storedBytes,
		);
		const bin = await decompressPayload(compressed, tocEntry.codec);

		if (tocEntry.rawBytes != null && bin.byteLength !== tocEntry.rawBytes) {
			throw new PaplicoError(
				"PAPF_CORRUPTED",
				`PAPF: decompressed size mismatch for uid "${uid}" (expected ${tocEntry.rawBytes}, got ${bin.byteLength})`,
			);
		}

		const resolvedUid =
			typeof manifest.uid === "string" && manifest.uid.length > 0
				? manifest.uid
				: uid;
		return buildBinaryDocumentResource({
			uid: resolvedUid,
			name: manifest.name,
			mimeType: manifest.mimeType,
			hash: manifest.hash,
			bin,
			sourcePath: manifest.type === "linked" ? manifest.sourcePath : undefined,
		});
	}

	/**
	 * Read the timelapse recording, or null if this file has none.
	 * Every block but the last stays packed, and playback expands one at a
	 * time. The last block is expanded so a continued recording picks up from
	 * its final timestamp.
	 */
	public async getTimelapseData(): Promise<TimelapseData | null> {
		const tmlhEntry = this._toc.entries.find(
			(e) => e.sectionType === SectionType.TMLH,
		);
		if (!tmlhEntry) return null;

		const tmlhCompressed = await readSlice(
			this.source,
			tmlhEntry.payloadOffset,
			tmlhEntry.storedBytes,
		);
		const tmlhData = await decompressPayload(tmlhCompressed, tmlhEntry.codec);
		const manifest = decode(tmlhData) as TimelapseManifestPayload;

		// Blocks are already sorted by aux0
		const blocks = await Promise.all(
			this._toc.timelapseBlocks.map(
				async (block): Promise<TimelapsePackedBlock> => ({
					count: block.aux1,
					payload: await readSlice(
						this.source,
						block.payloadOffset,
						block.storedBytes,
					),
					codec: block.codec,
					rawBytes: block.rawBytes,
				}),
			),
		);
		const lastBlock = blocks.pop();
		const entries = lastBlock ? await decodeTimelapseBlock(lastBlock) : [];
		const entryCount =
			blocks.reduce((n, block) => n + block.count, 0) + entries.length;

		// A truncated or absent rect list would mis-align with the entries, so
		// it is dropped entirely and rebuilt on first playback.
		const dirtyRects = manifest.dirtyRects;
		const index =
			dirtyRects && dirtyRects.length === entryCount
				? { rects: dirtyRects }
				: undefined;

		// Every entry predates the file's last save, so the stored document
		// version is the newest shape an untracked recording can carry. It has
		// to be pinned now: saving again stamps the document with this build's
		// version.
		const schemaVersions = manifest.schemaVersions ?? [
			{ at: 0, version: this._meta.document.schemaVersion ?? 0 },
		];

		return {
			version: 2,
			packedBlocks: blocks,
			entries,
			index,
			baselines: manifest.baselines,
			schemaVersions,
		};
	}

	/**
	 * Load the Document as the file stores it, before any migration. A file
	 * from a newer build throws, since this build would misread its values.
	 *
	 * All embedded files are loaded eagerly via Promise.all(), which may cause
	 * memory spikes for documents with many or large files. The timelapse stays
	 * packed as getTimelapseData leaves it.
	 */
	public async readUnmigratedDocument(): Promise<DocumentWithLegacyScenes3D> {
		const { document: docMeta } = this._meta;

		// A newer build may have changed what the stored values mean; reading
		// them with this build's rules would silently misplace content.
		this.assertSupportedSchemaVersion();

		// Load all resources
		const manifestEntries = this.getResourceManifest();
		const loadedResources = await Promise.all(
			manifestEntries.map((entry) => this.getResource(entry.uid)),
		);
		const resources: Record<string, DocumentResource> = createNullProtoRecord(
			loadedResources.map((resource) => [resource.uid, resource] as const),
		);

		// Load timelapse
		const timelapse = await this.getTimelapseData();

		const rawLayerNodes = docMeta.layerNodes ?? docMeta.layers;
		const layerNodes = (
			Array.isArray(rawLayerNodes)
				? rawLayerNodes
				: createNullProtoRecord(
						rawLayerNodes as Document["layerNodes"] | undefined,
					)
		) as Document["layerNodes"];

		const scenes3d = docMeta.scenes3d ?? docMeta.references3d;

		return {
			id: docMeta.id,
			schemaVersion: docMeta.schemaVersion ?? 0,
			objects: createNullProtoRecord(docMeta.objects),
			// A file written before layerNodes hands over its list of layers; the
			// migrations key it by id and build the tree from its order.
			layerNodes,
			layerTree: docMeta.layerTree as Document["layerTree"],
			viewport: docMeta.viewport,
			resources,
			artboards: docMeta.artboards,
			brushPresets: docMeta.brushPresets,
			appearancePresets: docMeta.appearancePresets ?? [],
			...(timelapse ? { timelapse } : {}),
			hdr: docMeta.hdr,
			colorProfile: docMeta.colorProfile,
			rasterizationDpi: docMeta.rasterizationDpi,
			units: docMeta.units ?? DEFAULT_LENGTH_UNIT,
			...(isBleedMargins(docMeta.bleed) && { bleed: docMeta.bleed }),
			defs: createNullProtoRecord(docMeta.defs),
			customElementSharedData: createNullProtoRecord(
				docMeta.customElementSharedData,
			),
			...(scenes3d && { scenes3d: createNullProtoRecord(scenes3d) }),
		};
	}

	/**
	 * Load the complete Document, brought up to this build's schema.
	 * `prepareContext` measures on the stored document what the migrations
	 * cannot read off it (see DocumentMigrator.prepareContext); without it
	 * those migrations fall back to their estimates.
	 * @throws PaplicoError for a document of an older schema when the file was
	 * opened without a migrator.
	 */
	public async toDocument(
		prepareContext?: (stored: Document) => Promise<MigrationContext>,
	): Promise<Document> {
		const doc = await this.readUnmigratedDocument();
		migrateDocument(doc, this.migrator, await prepareContext?.(doc));

		// Normalize appearance fields (opacity, blendMode) that may be
		// missing from documents saved before these fields were required.
		for (const element of Object.values(doc.objects)) {
			if (element.filters) normalizeAppearanceFields(element.filters);
		}
		for (const preset of doc.appearancePresets ?? []) {
			normalizeAppearanceFields(preset.filters);
		}

		return doc;
	}
}

// ---------------------------------------------------------------------------
// openPapf - Main entry point
// ---------------------------------------------------------------------------

/**
 * Open a PAPF file for lazy access.
 *
 * Reads the header, footer, TOC, and META sections eagerly.
 * Embedded files and timelapse data are loaded on demand via the returned PapfFile handle.
 * `migrator` is what `PapfFile.toDocument` brings an older document up with.
 */
export async function openPapf(
	source: Blob,
	{ migrator }: { migrator?: DocumentMigrator } = {},
): Promise<PapfFile> {
	const sourceSize = source.size;

	if (sourceSize < FILE_HEADER_BYTES + FOOTER_BYTES) {
		throw new PaplicoError(
			"PAPF_INVALID_FILE",
			"PAPF: file too small to be a valid PAPF file",
		);
	}

	// 1. Read and parse file header (first 32 bytes)
	const headerData = await readSlice(source, 0, FILE_HEADER_BYTES);
	const header = parseFileHeader(headerData);

	// 2. Read and parse footer (last 40 bytes)
	const footerData = await readSlice(
		source,
		sourceSize - FOOTER_BYTES,
		FOOTER_BYTES,
	);
	const footer = parseFooter(footerData);

	// 3. Validate version match between header and footer
	if (
		header.formatMajor !== footer.formatMajor ||
		header.formatMinor !== footer.formatMinor
	) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: version mismatch between header (${header.formatMajor}.${header.formatMinor}) and footer (${footer.formatMajor}.${footer.formatMinor})`,
		);
	}

	// Version-based migration dispatch (uncomment when adding v2)
	// if (header.formatMajor >= 2) {
	//   throw new PaplicoError("PAPF_UNSUPPORTED_VERSION", `PAPF: unsupported format version ${header.formatMajor}.${header.formatMinor}`);
	// }

	// 4. Validate fileBytes matches actual source size
	if (footer.fileBytes !== BigInt(sourceSize)) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: footer declares fileBytes=${footer.fileBytes} but actual size is ${sourceSize}`,
		);
	}

	// 5. Read and parse TOC section
	const tocSectionData = await readSlice(
		source,
		footer.tocSectionOffset,
		Number(footer.tocSectionBytes),
	);
	const toc = parseToc(tocSectionData);

	// 6. Verify CRC-32 of TOC payload (payload = section data minus the 16B header)
	const tocPayload = tocSectionData.subarray(SECTION_HEADER_BYTES);
	const computedCrc = crc32(tocPayload);
	if (computedCrc !== footer.tocPayloadCrc32) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: TOC CRC-32 mismatch (expected 0x${footer.tocPayloadCrc32.toString(16).padStart(8, "0")}, got 0x${computedCrc.toString(16).padStart(8, "0")})`,
		);
	}

	// 7. Read and decode META section
	const metaCompressed = await readSlice(
		source,
		toc.metaEntry.payloadOffset,
		toc.metaEntry.storedBytes,
	);
	const metaRaw = await decompressPayload(metaCompressed, toc.metaEntry.codec);
	const meta = decode(metaRaw) as MetaPayload;

	// 8. Return PapfFile handle
	return new PapfFile(
		source,
		meta,
		toc,
		header.formatMajor,
		header.formatMinor,
		migrator,
	);
}

/** Expand one packed timelapse block into its entries. */
export async function decodeTimelapseBlock(
	block: TimelapsePackedBlock,
): Promise<TimelapseEntry[]> {
	const raw = await decompressPayload(block.payload, block.codec);
	const entries = decode(raw) as TimelapseEntry[];
	if (entries.length !== block.count) {
		throw new PaplicoError(
			"PAPF_CORRUPTED",
			`PAPF: timelapse block holds ${entries.length} entries, expected ${block.count}`,
		);
	}
	return entries.map(({ t, u }) => ({ t, u }));
}

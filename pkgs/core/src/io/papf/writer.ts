/**
 * PAPF (Paplico Packed Format) v1 - Streaming writer.
 *
 * Produces a Blob from a Document by writing sections sequentially:
 *   FileHeader -> META -> FILE* -> TMLH? -> TMLB* -> TOC -> Footer
 */

import { encode } from "cbor-x";
import { resolveLayerTree } from "../../document/layerTree";
import type { Document, DocumentResource } from "../../schema";
import { isBinaryResource, isLayer } from "../../schema";
import type {
	TimelapseData,
	TimelapseEntry,
	TimelapsePackedBlock,
} from "../../timelapse/types";
import { createNullProtoRecord } from "../../utils/lang";
import { compressDeflate, crc32 } from "../binaryUtils";
import { LATEST_SCHEMA_VERSION } from "../documentMigration";
import type { DocumentWithLegacyScenes3D } from "../legacyStorage";
import {
	Codec,
	FILE_HEADER_BYTES,
	FOOTER_BYTES,
	MAGIC_FOOTER,
	MAGIC_HEADER,
	MAGIC_SECTION,
	type MetaPayload,
	type ResourceManifestEntry,
	SECTION_HEADER_BYTES,
	SectionType,
	type TimelapseManifestPayload,
	TOC_ENTRY_BYTES,
	TOC_HEADER_BYTES,
	TOC_KEY_NONE,
} from "./types";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Serialize a Document into PAPF binary format.
 *
 * The function writes sections sequentially into a ChunkSink and returns
 * a Blob suitable for download.
 *
 * Async because section payloads may be compressed via CompressionStream.
 */
export async function serializeDocument(
	doc: Document,
	appData?: Record<string, unknown>,
): Promise<Blob> {
	const sink = new ChunkSink();
	const tocEntries: TocEntryRecord[] = [];

	// 1. FileHeader
	sink.write(encodeFileHeader(Date.now()));

	// 2. META section
	const resourceList = Object.values(doc.resources);
	const resourceManifest = buildResourceManifest(resourceList);
	const metaPayload = buildMetaPayload(doc, resourceManifest, appData);
	const metaCbor = encode(metaPayload);
	const {
		sectionOffset: metaOffset,
		storedBytes: metaStored,
		rawBytes: metaRaw,
	} = await writeSection(sink, SectionType.META, Codec.Deflate, metaCbor);

	tocEntries.push({
		sectionOffset: metaOffset,
		storedBytes: metaStored,
		rawBytes: metaRaw,
		key: null,
		aux0: 0,
		aux1: 0,
		sectionType: SectionType.META,
		codec: Codec.Deflate,
		flags: 0,
	});

	// 3. FILE sections (one per binary resource; external resources live in META only)
	for (const resource of resourceList) {
		if (!isBinaryResource(resource)) continue;
		const codec = chooseCodecForFile(resource.mimeType);
		const { sectionOffset, storedBytes, rawBytes } = await writeSection(
			sink,
			SectionType.FILE,
			codec,
			resource.bin,
		);

		tocEntries.push({
			sectionOffset,
			storedBytes,
			rawBytes,
			key: resource.uid,
			aux0: 0,
			aux1: 0,
			sectionType: SectionType.FILE,
			codec,
			flags: 0,
		});
	}

	// 4. Timelapse sections (TMLH + TMLB blocks)
	const timelapse = doc.timelapse;
	if (timelapse && countTimelapseEntries(timelapse) > 0) {
		// TMLH - manifest
		const tmlhPayload = buildTimelapseManifest(timelapse);
		const {
			sectionOffset: tmlhOffset,
			storedBytes: tmlhStored,
			rawBytes: tmlhRaw,
		} = await writeSection(sink, SectionType.TMLH, Codec.Deflate, tmlhPayload);

		tocEntries.push({
			sectionOffset: tmlhOffset,
			storedBytes: tmlhStored,
			rawBytes: tmlhRaw,
			key: null,
			aux0: 0,
			aux1: 0,
			sectionType: SectionType.TMLH,
			codec: Codec.Deflate,
			flags: 0,
		});

		// TMLB - data blocks. Blocks already packed are written back untouched.
		const blocks = [
			...(timelapse.packedBlocks ?? []),
			...(await packTimelapseEntries(timelapse.entries)),
		];
		for (const [blockIdx, block] of blocks.entries()) {
			const sectionOffset = sink.position;
			sink.write(
				encodeSectionHeader(
					SectionType.TMLB,
					block.codec,
					block.payload.byteLength,
				),
			);
			sink.write(block.payload);

			tocEntries.push({
				sectionOffset,
				storedBytes: block.payload.byteLength,
				rawBytes: block.rawBytes ?? 0,
				key: null,
				aux0: blockIdx,
				aux1: block.count,
				sectionType: SectionType.TMLB,
				codec: block.codec,
				flags: 0,
			});
		}
	}

	// 5. TOC section
	const tocSectionOffset = sink.position;
	const tocPayload = buildTocPayload(tocEntries);
	const tocCrc = crc32(tocPayload);

	// TOC itself is stored uncompressed for simplicity during reading
	sink.write(
		encodeSectionHeader(SectionType.TOC, Codec.None, tocPayload.byteLength),
	);
	sink.write(tocPayload);

	const tocSectionBytes = SECTION_HEADER_BYTES + tocPayload.byteLength;

	// 6. Footer
	const fileBytes = sink.position + FOOTER_BYTES;
	sink.write(
		encodeFooter(
			BigInt(tocSectionOffset),
			BigInt(tocSectionBytes),
			BigInt(fileBytes),
			tocCrc,
		),
	);

	return sink.toBlob();
}

/**
 * Pack timelapse entries into blocks exactly as TMLB sections store them,
 * TIMELAPSE_BLOCK_SIZE entries to a block.
 */
export async function packTimelapseEntries(
	entries: readonly TimelapseEntry[],
): Promise<TimelapsePackedBlock[]> {
	const blocks: TimelapsePackedBlock[] = [];
	for (let start = 0; start < entries.length; start += TIMELAPSE_BLOCK_SIZE) {
		const block = entries
			.slice(start, start + TIMELAPSE_BLOCK_SIZE)
			.map(({ t, u }) => ({ t, u }));
		const raw = encode(block);
		blocks.push({
			count: block.length,
			payload: await compressDeflate(raw, DEFLATE_YIELD_BYTES),
			codec: Codec.Deflate,
			rawBytes: raw.byteLength,
		});
	}
	return blocks;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FORMAT_MAJOR = 1;
const FORMAT_MINOR = 0;
const META_SCHEMA_MAJOR = 1;
const META_SCHEMA_MINOR = 0;
/** Entries per timelapse block. Balances compression ratio vs random-access granularity. */
export const TIMELAPSE_BLOCK_SIZE = 1_000;
/**
 * A timelapse block can hold a whole document. Deflating about this much at
 * a time keeps each stretch on the calling thread near one frame.
 */
const DEFLATE_YIELD_BYTES = 1024 * 1024;

// Pre-compressed MIME types (already use internal compression)
const PRECOMPRESSED_MIMES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"font/woff2",
]);

// ---------------------------------------------------------------------------
// ChunkSink - collects Uint8Array chunks and tracks byte offset
// ---------------------------------------------------------------------------

class ChunkSink {
	private chunks: Uint8Array[] = [];
	public position = 0;

	public write(data: Uint8Array): void {
		this.chunks.push(data);
		this.position += data.byteLength;
	}

	public toBlob(): Blob {
		return new Blob(this.chunks as Uint8Array<ArrayBuffer>[], {
			type: "application/x-paplico",
		});
	}
}

// ---------------------------------------------------------------------------
// Compression
// ---------------------------------------------------------------------------

function chooseCodecForFile(mimeType: string): Codec {
	return PRECOMPRESSED_MIMES.has(mimeType) ? Codec.None : Codec.Deflate;
}

// ---------------------------------------------------------------------------
// Binary encoding helpers
// ---------------------------------------------------------------------------

function encodeFileHeader(createdAtMs: number): Uint8Array {
	const buf = new ArrayBuffer(FILE_HEADER_BYTES);
	const view = new DataView(buf);
	const bytes = new Uint8Array(buf);

	// magic "PAPF"
	bytes.set(MAGIC_HEADER, 0);
	// formatMajor
	view.setUint16(4, FORMAT_MAJOR, true);
	// formatMinor
	view.setUint16(6, FORMAT_MINOR, true);
	// headerBytes
	view.setUint32(8, FILE_HEADER_BYTES, true);
	// fileFlags
	view.setUint32(12, 0, true);
	// createdAtUnixMs
	view.setBigUint64(16, BigInt(createdAtMs), true);
	// reserved
	view.setBigUint64(24, BigInt(0), true);

	return bytes;
}

function encodeSectionHeader(
	type: SectionType,
	codec: Codec,
	storedBytes: number,
): Uint8Array {
	const buf = new ArrayBuffer(SECTION_HEADER_BYTES);
	const view = new DataView(buf);
	const bytes = new Uint8Array(buf);

	// magic "PSEC"
	bytes.set(MAGIC_SECTION, 0);
	// sectionType
	view.setUint16(4, type, true);
	// codec
	view.setUint16(6, codec, true);
	// payloadStoredBytes (u64)
	view.setBigUint64(8, BigInt(storedBytes), true);

	return bytes;
}

function encodeFooter(
	tocOffset: bigint,
	tocBytes: bigint,
	fileBytes: bigint,
	tocCrc32: number,
): Uint8Array {
	const buf = new ArrayBuffer(FOOTER_BYTES);
	const view = new DataView(buf);
	const bytes = new Uint8Array(buf);

	// magic "PEND"
	bytes.set(MAGIC_FOOTER, 0);
	// fileFormatMajor
	view.setUint16(4, FORMAT_MAJOR, true);
	// fileFormatMinor
	view.setUint16(6, FORMAT_MINOR, true);
	// footerBytes
	view.setUint16(8, FOOTER_BYTES, true);
	// footerFlags
	view.setUint16(10, 0, true);
	// tocSectionOffset
	view.setBigUint64(12, tocOffset, true);
	// tocSectionBytes
	view.setBigUint64(20, tocBytes, true);
	// fileBytes (total file size including footer)
	view.setBigUint64(28, fileBytes, true);
	// tocPayloadCrc32
	view.setUint32(36, tocCrc32, true);

	return bytes;
}

// ---------------------------------------------------------------------------
// TOC builder
// ---------------------------------------------------------------------------

type TocEntryRecord = {
	sectionOffset: number;
	storedBytes: number;
	rawBytes: number;
	key: string | null;
	aux0: number;
	aux1: number;
	sectionType: SectionType;
	codec: Codec;
	flags: number;
};

function buildTocPayload(entries: TocEntryRecord[]): Uint8Array {
	// Build string table: collect all non-null keys and encode as NUL-terminated UTF-8
	const encoder = new TextEncoder();
	const keyOffsets = new Map<string, number>();
	const stringParts: Uint8Array[] = [];
	let stringTableSize = 0;

	for (const entry of entries) {
		if (entry.key != null && !keyOffsets.has(entry.key)) {
			keyOffsets.set(entry.key, stringTableSize);
			const encoded = encoder.encode(entry.key);
			stringParts.push(encoded);
			// +1 for NUL terminator
			stringTableSize += encoded.byteLength + 1;
		}
	}

	// Assemble string table bytes
	const stringTable = new Uint8Array(stringTableSize);
	let stOffset = 0;
	for (const part of stringParts) {
		stringTable.set(part, stOffset);
		stOffset += part.byteLength;
		stringTable[stOffset] = 0; // NUL terminator
		stOffset += 1;
	}

	// Total payload size
	const payloadSize =
		TOC_HEADER_BYTES + entries.length * TOC_ENTRY_BYTES + stringTableSize;

	const buf = new ArrayBuffer(payloadSize);
	const view = new DataView(buf);
	const bytes = new Uint8Array(buf);

	// TocHeader (16 bytes)
	view.setUint16(0, 1, true); // tocMajor
	view.setUint16(2, 0, true); // tocMinor
	view.setUint32(4, entries.length, true); // entryCount
	view.setUint32(8, stringTableSize, true); // stringTableBytes
	view.setUint32(12, 0, true); // tocFlags

	// TocEntry[] (32 bytes each)
	let entryOffset = TOC_HEADER_BYTES;
	for (const entry of entries) {
		// sectionOffset (u64)
		view.setBigUint64(entryOffset, BigInt(entry.sectionOffset), true);
		// storedBytes (u32)
		view.setUint32(entryOffset + 8, entry.storedBytes, true);
		// rawBytes (u32)
		view.setUint32(entryOffset + 12, entry.rawBytes, true);
		// keyOffset (u32)
		const kOff =
			entry.key != null
				? (keyOffsets.get(entry.key) ?? TOC_KEY_NONE)
				: TOC_KEY_NONE;
		view.setUint32(entryOffset + 16, kOff, true);
		// aux0 (u32)
		view.setUint32(entryOffset + 20, entry.aux0, true);
		// aux1 (u32)
		view.setUint32(entryOffset + 24, entry.aux1, true);
		// sectionType (u16)
		view.setUint16(entryOffset + 28, entry.sectionType, true);
		// codec (u8)
		view.setUint8(entryOffset + 30, entry.codec);
		// entryFlags (u8)
		view.setUint8(entryOffset + 31, entry.flags);

		entryOffset += TOC_ENTRY_BYTES;
	}

	// String table
	bytes.set(stringTable, entryOffset);

	return bytes;
}

// ---------------------------------------------------------------------------
// META payload builder
// ---------------------------------------------------------------------------

function buildMetaPayload(
	doc: DocumentWithLegacyScenes3D,
	resourceManifest: ResourceManifestEntry[],
	appData: Record<string, unknown> | undefined,
): MetaPayload {
	// Exclude transient layers (e.g. pattern-edit working layers) from persisted
	// output. They are session-local state owned by a single peer and must not
	// be baked into the saved document.
	const persistedLayerNodes = createNullProtoRecord(
		Object.entries(doc.layerNodes).filter(
			([, l]) => !isLayer(l) || l.transientKind === undefined,
		),
	);
	// A document read without migrating still holds its layers as a list, and
	// is written back in the shape it was stored in.
	const layerFields = Array.isArray(doc.layerNodes)
		? { layerNodes: doc.layerNodes, layerTree: doc.layerTree }
		: {
				layerNodes: persistedLayerNodes,
				layerTree: resolveLayerTree(persistedLayerNodes, doc.layerTree),
			};
	const meta: MetaPayload = {
		metaSchemaMajor: META_SCHEMA_MAJOR,
		metaSchemaMinor: META_SCHEMA_MINOR,
		document: {
			id: doc.id,
			// A document read straight off a file keeps that file's version;
			// anything the app built or migrated is at this build's.
			schemaVersion: doc.schemaVersion ?? LATEST_SCHEMA_VERSION,
			objects: doc.objects,
			...layerFields,
			viewport: doc.viewport,
			artboards: doc.artboards,
			brushPresets: doc.brushPresets,
			appearancePresets: doc.appearancePresets,
			hdr: doc.hdr,
			colorProfile: doc.colorProfile,
			rasterizationDpi: doc.rasterizationDpi,
			units: doc.units,
			bleed: doc.bleed,
			defs: doc.defs,
			customElementSharedData: doc.customElementSharedData,
			// Only a document read without migrating still holds them.
			scenes3d: doc.scenes3d,
		},
		resourceManifest,
		...(appData ? { appData } : {}),
	};

	if (doc.timelapse) {
		meta.timelapse = {
			schemaVersion: doc.timelapse.version,
			totalUpdates: countTimelapseEntries(doc.timelapse),
			blockCount: countTimelapseBlocks(doc.timelapse),
		};
	}

	return meta;
}

function buildResourceManifest(
	resources: DocumentResource[],
): ResourceManifestEntry[] {
	return resources.map((r): ResourceManifestEntry => {
		if (r.type === "external") {
			return {
				uid: r.uid,
				type: "external",
				name: r.name,
				providerId: r.providerId,
				data: r.data,
			};
		}
		if (r.type === "linked") {
			return {
				uid: r.uid,
				type: "linked",
				name: r.name,
				mimeType: r.mimeType,
				hash: r.hash,
				byteLength: r.bin.byteLength,
				sourcePath: r.sourcePath,
			};
		}
		return {
			uid: r.uid,
			type: "file",
			name: r.name,
			mimeType: r.mimeType,
			hash: r.hash,
			byteLength: r.bin.byteLength,
		};
	});
}

// ---------------------------------------------------------------------------
// Section write helpers
// ---------------------------------------------------------------------------

async function writeSection(
	sink: ChunkSink,
	type: SectionType,
	codec: Codec,
	rawData: Uint8Array,
): Promise<{ sectionOffset: number; storedBytes: number; rawBytes: number }> {
	const sectionOffset = sink.position;
	const rawBytes = rawData.byteLength;

	const stored =
		codec === Codec.Deflate ? await compressDeflate(rawData) : rawData;
	const storedBytes = stored.byteLength;

	sink.write(encodeSectionHeader(type, codec, storedBytes));
	sink.write(stored);

	return { sectionOffset, storedBytes, rawBytes };
}

// ---------------------------------------------------------------------------
// Timelapse section helpers
// ---------------------------------------------------------------------------

function countTimelapseEntries(timelapse: TimelapseData): number {
	const packed = (timelapse.packedBlocks ?? []).reduce(
		(n, block) => n + block.count,
		0,
	);
	return packed + timelapse.entries.length;
}

function countTimelapseBlocks(timelapse: TimelapseData): number {
	return (
		(timelapse.packedBlocks?.length ?? 0) +
		Math.ceil(timelapse.entries.length / TIMELAPSE_BLOCK_SIZE)
	);
}

function buildTimelapseManifest(timelapse: TimelapseData): Uint8Array {
	const manifest: TimelapseManifestPayload = {
		schemaVersion: timelapse.version,
		totalUpdates: countTimelapseEntries(timelapse),
		blockCount: countTimelapseBlocks(timelapse),
	};
	if (timelapse.index) manifest.dirtyRects = timelapse.index.rects;
	if (timelapse.baselines?.length) manifest.baselines = timelapse.baselines;
	if (timelapse.schemaVersions?.length)
		manifest.schemaVersions = timelapse.schemaVersions;
	return encode(manifest);
}

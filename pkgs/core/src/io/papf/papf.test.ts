import { proxy, snapshot } from "valtio";
import { describe, expect, it, vi } from "vitest";
import { createDefaultLayer } from "../../document/factory";
import {
	isPaplicoError,
	type PaplicoError,
	type PaplicoErrorCode,
} from "../../errors";
import {
	type BinaryDocumentResource,
	type BrushPreset,
	type BrushSettings,
	type Document,
	type EmbeddedFile,
	type ExternalProvidedFile,
	IDENTITY_TRANSFORM,
	isBinaryResource,
	type LinkedFile,
	TRANSIENT_LAYER_KIND,
	type Viewport,
} from "../../schema";
import { flatLayerList } from "../../testUtils/mockElements";
import { expandTimelapseEntries } from "../../testUtils/timelapse";
import type { TimelapseData } from "../../timelapse/types";
import { LATEST_SCHEMA_VERSION } from "../migrations";
import { openPapf, PapfFile } from "./reader";
import { Codec, FOOTER_BYTES, SECTION_HEADER_BYTES } from "./types";
import { packTimelapseEntries, serializeDocument } from "./writer";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultViewport: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

function makeMinimalDoc(overrides: Partial<Document> = {}): Document {
	return {
		id: "test-doc-id",
		objects: {},
		...flatLayerList([]),
		viewport: defaultViewport,
		resources: {},
		artboards: [],
		brushPresets: [],
		units: "px",
		...overrides,
	};
}

function makeFile(
	uid: string,
	data: Uint8Array,
	mime = "application/octet-stream",
): EmbeddedFile {
	return {
		uid,
		type: "file",
		name: `${uid}.bin`,
		mimeType: mime,
		hash: `sha256-${uid}`,
		bin: data,
	};
}

function requireBinaryResource(
	doc: Document,
	uidOrIndex: string | number,
): BinaryDocumentResource {
	const resource =
		typeof uidOrIndex === "number"
			? Object.values(doc.resources)[uidOrIndex]
			: doc.resources[uidOrIndex];
	if (!resource || !isBinaryResource(resource)) {
		throw new Error(`Expected binary resource (${String(uidOrIndex)})`);
	}
	return resource;
}

function makeTimelapse(count: number): TimelapseData {
	return {
		version: 2,
		entries: Array.from({ length: count }, (_, i) => ({
			t: i * 100,
			u: new Uint8Array([i & 0xff, (i >> 8) & 0xff]),
		})),
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("PAPF format", () => {
	/** A file as written before papf stored the document schema version. */
	async function openUnversionedPapf(blob: Blob): Promise<PapfFile> {
		const papf = await openPapf(blob);
		delete papf.meta.document.schemaVersion;
		return papf;
	}

	async function expectPapfErrorCode(
		promise: Promise<unknown>,
		code: PaplicoErrorCode,
	): Promise<void> {
		const error = await promise.then(
			() => null,
			(e: unknown) => e,
		);
		expect(isPaplicoError(error)).toBe(true);
		expect((error as PaplicoError).code).toBe(code);
	}

	describe("roundtrip", () => {
		it("serializes and deserializes a minimal document without files or timelapse", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.id).toBe("test-doc-id");
			expect(restored.layerNodes).toEqual({});
			expect(restored.resources).toEqual({});
			expect(restored.timelapse).toBeUndefined();
		});

		it("should hand the stored document to the context preparation before migrating", async () => {
			const storedVersion = LATEST_SCHEMA_VERSION - 1;
			const blob = await serializeDocument(
				makeMinimalDoc({ schemaVersion: storedVersion }),
			);
			// The migration then stamps the same object, so the version has to
			// be read while the callback runs.
			let seenVersion: number | undefined;
			const prepareContext = async (stored: Document) => {
				seenVersion = stored.schemaVersion;
				return { textLayoutBounds: new Map() };
			};

			const restored = await (await openPapf(blob)).toDocument(prepareContext);

			expect(seenVersion).toBe(storedVersion);
			expect(restored.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
		});

		it("should keep a stored version across a read without migration", async () => {
			const storedVersion = LATEST_SCHEMA_VERSION - 1;
			const blob = await serializeDocument(
				makeMinimalDoc({ schemaVersion: storedVersion }),
			);

			const copy = await serializeDocument(
				await (await openPapf(blob)).readUnmigratedDocument(),
			);

			expect((await openPapf(copy)).meta.document.schemaVersion).toBe(
				storedVersion,
			);
		});

		it("should build the layer tree of a document copied without migration from before the tree", async () => {
			const layer = createDefaultLayer("layer-1", "Layer 1");
			const stored = await serializeDocument({
				...makeMinimalDoc({ schemaVersion: 20261125 }),
				layerNodes: [layer],
				layerTree: undefined,
			} as unknown as Document);

			const copy = await serializeDocument(
				await (await openPapf(stored)).readUnmigratedDocument(),
			);
			const restored = await (await openPapf(copy)).toDocument();

			expect(restored.layerNodes).toEqual({ "layer-1": layer });
			expect(restored.layerTree).toEqual([{ id: "layer-1" }]);
		});

		it("should keep the app data a document was written with", async () => {
			const appData = { host: { schema: 1, flag: false } };

			const blob = await serializeDocument(makeMinimalDoc(), appData);

			expect((await openPapf(blob)).meta.appData).toEqual(appData);
		});

		it("should write no app data when none is given", async () => {
			const blob = await serializeDocument(makeMinimalDoc());

			expect((await openPapf(blob)).meta).not.toHaveProperty("appData");
		});

		it("should keep the source path of a linked file", async () => {
			const linked: LinkedFile = {
				...makeFile("linked", new Uint8Array([1, 2, 3])),
				type: "linked",
				sourcePath: "img/ref.png",
			};
			const embedded = makeFile("embedded", new Uint8Array([4, 5, 6]));
			const blob = await serializeDocument(
				makeMinimalDoc({
					resources: {
						[linked.uid]: linked,
						[embedded.uid]: embedded,
					},
				}),
			);

			const { resources } = await (await openPapf(blob)).toDocument();

			expect(
				Object.values(resources).map((r) =>
					r.type === "linked" ? r.sourcePath : undefined,
				),
			).toEqual(["img/ref.png", undefined]);
		});

		it("should ignore a source path that is not a string", async () => {
			const blob = await serializeDocument(
				makeMinimalDoc({
					resources: {
						linked: {
							...makeFile("linked", new Uint8Array([1, 2, 3])),
							type: "linked",
							sourcePath: 42 as unknown as string,
						},
					},
				}),
			);

			const { resources } = await (await openPapf(blob)).toDocument();

			expect(resources.linked?.type).toBe("file");
			expect("sourcePath" in (resources.linked ?? {})).toBe(false);
		});

		it("should round-trip ExternalProvidedFile metadata without writing a FILE section", async () => {
			const external: ExternalProvidedFile<{ clipId: string; fps: number }> = {
				uid: "ext-video-1",
				type: "external",
				name: "intro.mp4",
				providerId: "polka:video",
				data: { clipId: "clip-42", fps: 60 },
			};
			const embedded = makeFile("embedded", new Uint8Array([9, 8, 7]));
			const blob = await serializeDocument(
				makeMinimalDoc({
					resources: {
						[external.uid]: external,
						[embedded.uid]: embedded,
					},
				}),
			);

			const papf = await openPapf(blob);
			expect(papf.toc.fileByUid.has("ext-video-1")).toBe(false);
			expect(papf.toc.fileByUid.has("embedded")).toBe(true);

			const restored = await papf.toDocument();
			expect(restored.resources).toEqual({
				[external.uid]: external,
				[embedded.uid]: embedded,
			});
		});

		// structuredClone / deepClone on a proxy breaks TypedArrays or throws DataCloneError.
		// Paplico.exportDocument() uses snapshot() to unwrap the proxy first.
		// This test verifies that path works end-to-end.
		it("roundtrips a Valtio-proxied document via snapshot (matches exportDocument path)", async () => {
			const proxyFile = makeFile("proxy-test", new Uint8Array([1, 2, 3]));
			const store = proxy({
				document: makeMinimalDoc({
					resources: { [proxyFile.uid]: proxyFile },
				}),
			});

			const doc = {
				...snapshot(store).document,
				timelapse: undefined,
			};
			const blob = await serializeDocument(doc as Document);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.id).toBe("test-doc-id");
			expect(Object.keys(restored.resources)).toHaveLength(1);
			expect(requireBinaryResource(restored, "proxy-test").bin).toEqual(
				new Uint8Array([1, 2, 3]),
			);
		});

		it("serializes and deserializes a document with embedded files", async () => {
			const fileA = makeFile("file-a", new Uint8Array([1, 2, 3, 4, 5]));
			const fileB = makeFile("file-b", new Uint8Array([10, 20, 30]));
			const doc = makeMinimalDoc({
				resources: { [fileA.uid]: fileA, [fileB.uid]: fileB },
			});

			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(Object.keys(restored.resources)).toHaveLength(2);

			const restoredA = requireBinaryResource(restored, "file-a");
			expect(restoredA.bin).toEqual(new Uint8Array([1, 2, 3, 4, 5]));

			const restoredB = requireBinaryResource(restored, "file-b");
			expect(restoredB.bin).toEqual(new Uint8Array([10, 20, 30]));
		});

		it("serializes and deserializes a document with timelapse data", async () => {
			const timelapse = makeTimelapse(5);
			const doc = makeMinimalDoc({ timelapse });

			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.timelapse).toBeDefined();
			expect(restored.timelapse!.version).toBe(2);
			expect(restored.timelapse!.entries).toHaveLength(5);

			for (let i = 0; i < 5; i++) {
				expect(restored.timelapse!.entries[i].t).toBe(timelapse.entries[i].t);
				expect(restored.timelapse!.entries[i].u).toEqual(
					timelapse.entries[i].u,
				);
			}
		});

		it("should leave every timelapse block but the last packed on read", async () => {
			const timelapse = makeTimelapse(2_500);

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.packedBlocks).toHaveLength(2);
			expect(restored.timelapse!.entries).toEqual(
				timelapse.entries.slice(2_000),
			);
			expect(await expandTimelapseEntries(restored.timelapse!)).toEqual(
				timelapse.entries,
			);
		});

		it("should keep an index that covers packed entries", async () => {
			const timelapse = makeTimelapse(2_500);
			timelapse.index = { rects: timelapse.entries.map(() => null) };

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.index).toEqual(timelapse.index);
		});

		it("should save packed timelapse blocks followed by entries recorded after them", async () => {
			const timelapse = makeTimelapse(2_500);
			const recorded = { t: 999_999, u: new Uint8Array([1, 2, 3]) };

			const first = await (
				await openPapf(await serializeDocument(makeMinimalDoc({ timelapse })))
			).toDocument();
			first.timelapse!.entries.push(recorded);
			const second = await (
				await openPapf(await serializeDocument(first))
			).toDocument();

			expect(await expandTimelapseEntries(second.timelapse!)).toEqual([
				...timelapse.entries,
				recorded,
			]);
		});

		it("should write packed timelapse blocks back without compressing them again", async () => {
			const timelapse = makeTimelapse(3);
			const packedBlocks = await packTimelapseEntries(timelapse.entries);
			const doc = makeMinimalDoc({
				timelapse: { version: 2, packedBlocks, entries: [] },
			});
			let compressions = 0;
			vi.stubGlobal(
				"CompressionStream",
				class extends CompressionStream {
					public constructor(format: CompressionFormat) {
						super(format);
						compressions++;
					}
				},
			);

			const blobs = await Promise.all([
				serializeDocument(doc),
				serializeDocument(doc),
			]).finally(() => vi.unstubAllGlobals());

			// META and TMLH, for each save.
			expect(compressions).toBe(4);
			for (const blob of blobs) {
				const [block] = (await openPapf(blob)).toc.timelapseBlocks;
				const stored = new Uint8Array(
					await blob
						.slice(
							Number(block.payloadOffset),
							Number(block.payloadOffset) + block.storedBytes,
						)
						.arrayBuffer(),
				);
				expect(stored).toEqual(packedBlocks[0].payload);
			}
		});

		it("should pack entries into the blocks a save writes for them", async () => {
			const timelapse = makeTimelapse(2_500);

			const packedBlocks = await packTimelapseEntries(timelapse.entries);
			const restored = await (
				await openPapf(
					await serializeDocument(
						makeMinimalDoc({
							timelapse: { version: 2, packedBlocks, entries: [] },
						}),
					),
				)
			).toDocument();

			expect(packedBlocks.map((block) => block.count)).toEqual([
				1_000, 1_000, 500,
			]);
			expect(await expandTimelapseEntries(restored.timelapse!)).toEqual(
				timelapse.entries,
			);
		});

		it("should round-trip the timelapse dirty-rect index", async () => {
			const timelapse = makeTimelapse(3);
			timelapse.index = {
				rects: [[0, 0, 10, 10], null, [-5, -5, 5, 5]],
			};

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.index).toEqual(timelapse.index);
		});

		it("should round-trip the positions where the recording starts over", async () => {
			const timelapse = makeTimelapse(4);
			timelapse.baselines = [2];

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			// Losing these would replay a switched-away document on top of the
			// current one, stacking every layer twice.
			expect(restored.timelapse!.baselines).toEqual([2]);
		});

		it("should report no starting-over positions for an unbroken recording", async () => {
			const blob = await serializeDocument(
				makeMinimalDoc({ timelapse: makeTimelapse(3) }),
			);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.baselines).toBeUndefined();
		});

		it("should round-trip the schema version each part was recorded in", async () => {
			const timelapse = makeTimelapse(4);
			timelapse.schemaVersions = [
				{ at: 0, version: 1 },
				{ at: 2, version: LATEST_SCHEMA_VERSION },
			];

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.schemaVersions).toEqual(
				timelapse.schemaVersions,
			);
		});

		it("should date an untracked recording by the version the file was saved in", async () => {
			const papf = await openPapf(
				await serializeDocument(
					makeMinimalDoc({ timelapse: makeTimelapse(3) }),
				),
			);
			papf.meta.document.schemaVersion = 1;

			// The document is migrated on load and saved as the newest version
			// afterwards, so this is the only chance to tell how old it is.
			const restored = await papf.toDocument();
			expect(restored.timelapse!.schemaVersions).toEqual([
				{ at: 0, version: 1 },
			]);
		});

		it("should report no index when the recording predates it", async () => {
			const blob = await serializeDocument(
				makeMinimalDoc({ timelapse: makeTimelapse(3) }),
			);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.index).toBeUndefined();
		});

		it("should drop an index whose length disagrees with the entries", async () => {
			const timelapse = makeTimelapse(3);
			timelapse.index = { rects: [[0, 0, 10, 10]] };

			const blob = await serializeDocument(makeMinimalDoc({ timelapse }));
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.timelapse!.index).toBeUndefined();
		});

		it("should round-trip HDR settings through papf", async () => {
			const doc = makeMinimalDoc({
				hdr: { enabled: true, exposure: 1.5 },
			});

			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.hdr).toEqual({ enabled: true, exposure: 1.5 });
		});

		it("should round-trip color profile settings through papf", async () => {
			const doc = makeMinimalDoc({
				colorProfile: {
					workingSpace: "srgb",
					proofProfile: { kind: "builtin", id: "display-p3" },
					proofIntent: "perceptual",
				},
			});

			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.colorProfile).toEqual({
				workingSpace: "srgb",
				proofProfile: { kind: "builtin", id: "display-p3" },
				proofIntent: "perceptual",
			});
		});

		it("serializes and deserializes a document with files and timelapse", async () => {
			const img = makeFile("img", new Uint8Array([0xff, 0xd8]));
			const doc = makeMinimalDoc({
				resources: { [img.uid]: img },
				timelapse: makeTimelapse(3),
			});

			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(Object.keys(restored.resources)).toHaveLength(1);
			expect(restored.timelapse!.entries).toHaveLength(3);
		});

		it("preserves file metadata (name, mimeType, hash) through roundtrip", async () => {
			const file = makeFile("meta-test", new Uint8Array([42]), "image/png");
			file.name = "screenshot.png";
			file.hash = "sha256-deadbeef";

			const doc = makeMinimalDoc({ resources: { [file.uid]: file } });
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			const rf = requireBinaryResource(restored, "meta-test");
			expect(rf.uid).toBe("meta-test");
			expect(rf.type).toBe("file");
			expect(rf.name).toBe("screenshot.png");
			expect(rf.mimeType).toBe("image/png");
			expect(rf.hash).toBe("sha256-deadbeef");
		});
	});

	describe("reader validation", () => {
		it("rejects files that are too small", async () => {
			const tooSmall = new Blob([new Uint8Array(10)]);
			await expect(openPapf(tooSmall)).rejects.toThrow();
		});

		it("rejects files with invalid header magic", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const buf = new Uint8Array(await blob.arrayBuffer());
			buf[0] = 0x00; // corrupt PAPF magic
			const corrupted = new Blob([buf]);
			await expect(openPapf(corrupted)).rejects.toThrow();
		});

		it("rejects files with invalid footer magic", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const buf = new Uint8Array(await blob.arrayBuffer());
			// Footer is at the end, PEND magic is at buf.length - FOOTER_BYTES
			const footerStart = buf.length - FOOTER_BYTES;
			buf[footerStart] = 0x00; // corrupt PEND magic
			const corrupted = new Blob([buf]);
			await expect(openPapf(corrupted)).rejects.toThrow();
		});

		it("rejects files with CRC mismatch", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const buf = new Uint8Array(await blob.arrayBuffer());
			// CRC-32 is at footer offset + 20
			const footerStart = buf.length - FOOTER_BYTES;
			buf[footerStart + 20] ^= 0xff; // flip CRC bits
			const corrupted = new Blob([buf]);
			await expect(openPapf(corrupted)).rejects.toThrow();
		});
	});

	describe("coded errors", () => {
		it("should reject a file with tampered CRC with code PAPF_CORRUPTED", async () => {
			const blob = await serializeDocument(makeMinimalDoc());
			const buf = new Uint8Array(await blob.arrayBuffer());
			// tocPayloadCrc32 lives at footer offset 36
			const footerStart = buf.length - FOOTER_BYTES;
			buf[footerStart + 36] ^= 0xff;

			await expectPapfErrorCode(openPapf(new Blob([buf])), "PAPF_CORRUPTED");
		});

		it("should reject a file with invalid header magic with code PAPF_INVALID_FILE", async () => {
			const blob = await serializeDocument(makeMinimalDoc());
			const buf = new Uint8Array(await blob.arrayBuffer());
			buf[0] = 0x00; // corrupt "PAPF" magic

			await expectPapfErrorCode(openPapf(new Blob([buf])), "PAPF_INVALID_FILE");
		});

		it("should reject a newer TOC major version with code PAPF_UNSUPPORTED_VERSION", async () => {
			const blob = await serializeDocument(makeMinimalDoc());
			const buf = new Uint8Array(await blob.arrayBuffer());
			const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
			// tocSectionOffset lives at footer offset 12; the TOC payload begins
			// after the 16-byte section header, and tocMajor is its first uint16.
			const footerStart = buf.length - FOOTER_BYTES;
			const tocSectionOffset = Number(dv.getBigUint64(footerStart + 12, true));
			dv.setUint16(tocSectionOffset + SECTION_HEADER_BYTES, 2, true);

			await expectPapfErrorCode(
				openPapf(new Blob([buf])),
				"PAPF_UNSUPPORTED_VERSION",
			);
		});
	});

	describe("document schema version", () => {
		it("should stamp the newest schema version and hand it back on load", async () => {
			const papf = await openPapf(await serializeDocument(makeMinimalDoc()));

			expect(papf.meta.document.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
			expect((await papf.toDocument()).schemaVersion).toBe(
				LATEST_SCHEMA_VERSION,
			);
		});

		it("should reject a document written with a newer schema version", async () => {
			const papf = await openPapf(await serializeDocument(makeMinimalDoc()));
			papf.meta.document.schemaVersion = LATEST_SCHEMA_VERSION + 1;

			await expectPapfErrorCode(papf.toDocument(), "PAPF_UNSUPPORTED_VERSION");
		});
	});

	describe("lazy loading", () => {
		it("openPapf returns PapfFile without loading file binaries", async () => {
			const doc = makeMinimalDoc({
				resources: { "lazy-test": makeFile("lazy-test", new Uint8Array(1024)) },
			});
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			expect(papf).toBeInstanceOf(PapfFile);
			expect(papf.meta.resourceManifest).toHaveLength(1);
			expect(papf.meta.resourceManifest![0].uid).toBe("lazy-test");
		});

		it("getEmbeddedFile loads a specific file by UID", async () => {
			const doc = makeMinimalDoc({
				resources: {
					a: makeFile("a", new Uint8Array([1])),
					b: makeFile("b", new Uint8Array([2])),
				},
			});
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			const fileB = await papf.getEmbeddedFile("b");
			expect(fileB.uid).toBe("b");
			expect(fileB.bin).toEqual(new Uint8Array([2]));
		});

		it("getTimelapseData returns null when no timelapse exists", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			const timelapse = await papf.getTimelapseData();
			expect(timelapse).toBeNull();
		});
	});

	describe("compression", () => {
		it("compresses META section with deflate", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			const metaEntry = papf.toc.metaEntry;
			expect(metaEntry.codec).toBe(Codec.Deflate);
		});

		it("does not compress already-compressed file types (png, jpeg)", async () => {
			const doc = makeMinimalDoc({
				resources: {
					img: makeFile(
						"img",
						new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
						"image/png",
					),
				},
			});
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			const fileEntry = papf.toc.fileByUid.get("img")!;
			expect(fileEntry.codec).toBe(Codec.None);
		});

		it("compresses non-compressed file types with deflate", async () => {
			const doc = makeMinimalDoc({
				resources: {
					data: makeFile("data", new Uint8Array([1, 2, 3]), "application/json"),
				},
			});
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);

			const fileEntry = papf.toc.fileByUid.get("data")!;
			expect(fileEntry.codec).toBe(Codec.Deflate);
		});
	});

	describe("error handling", () => {
		it("rejects files with size mismatch in footer", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const buf = new Uint8Array(await blob.arrayBuffer());
			// Corrupt fileBytes field in footer (offset 28 from footer start)
			const footerStart = buf.length - FOOTER_BYTES;
			buf[footerStart + 28] ^= 0x01;
			const corrupted = new Blob([buf]);
			await expect(openPapf(corrupted)).rejects.toThrow("fileBytes");
		});

		it("rejects files with version mismatch between header and footer", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const buf = new Uint8Array(await blob.arrayBuffer());
			// Corrupt formatMajor in footer (offset 4 from footer start)
			const footerStart = buf.length - FOOTER_BYTES;
			buf[footerStart + 4] = 99;
			const corrupted = new Blob([buf]);
			await expect(openPapf(corrupted)).rejects.toThrow("version mismatch");
		});
	});

	describe("edge cases", () => {
		it("handles a document with empty timelapse entries (no TMLB written)", async () => {
			const doc = makeMinimalDoc({
				timelapse: { version: 2, entries: [] },
			});
			const blob = await serializeDocument(doc);
			const papf = await openPapf(blob);
			const restored = await papf.toDocument();

			expect(restored.timelapse).toBeUndefined();
		});
	});

	describe("defs", () => {
		it("roundtrips Document.defs through serialize / open / toDocument", async () => {
			const doc = makeMinimalDoc({
				defs: {
					"def-1": {
						id: "def-1",
						kind: "pattern",
						name: "Stripes",
						rootElementIds: ["p1"],
						tile: { width: 128, height: 64 },
					},
					"def-2": {
						id: "def-2",
						kind: "vector-brush",
						rootElementIds: [],
					},
				},
			});

			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.defs).toEqual(doc.defs);
		});

		it("defaults defs to {} when reading a legacy doc that never had the field", async () => {
			const doc = makeMinimalDoc();
			// makeMinimalDoc does not set defs intentionally.
			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();
			expect(restored.defs).toEqual({});
		});

		it("excludes transient layers (transientKind set) from the persisted output", async () => {
			const doc = makeMinimalDoc({
				...flatLayerList([
					{
						type: "layer",
						id: "layer-real",
						name: "Real",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: [],
					},
					{
						type: "layer",
						id: "layer-transient",
						name: "Pattern Edit",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: [],
						transientKind: TRANSIENT_LAYER_KIND.PATTERN_EDIT,
						ownerClientId: "peer-9",
					},
				]),
			});

			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();
			expect(Object.keys(restored.layerNodes)).toEqual(["layer-real"]);
		});
	});

	describe("object masks", () => {
		it("persists mask content that belongs to no layer", async () => {
			const doc = makeMinimalDoc({
				objects: {
					owner: {
						type: "image",
						id: "owner",
						opacity: 1,
						blendMode: "normal",
						resourceUid: "file-1",
						x: 0,
						y: 0,
						width: 100,
						height: 100,
						transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
						mask: { elementIds: ["mask-shape"], inverted: true },
					},
					"mask-shape": {
						type: "path",
						id: "mask-shape",
						opacity: 1,
						blendMode: "normal",
						segments: [],
						transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
					},
				},
				...flatLayerList([
					{
						type: "layer",
						id: "layer-1",
						name: "Layer 1",
						visible: true,
						locked: false,
						opacity: 1,
						// "mask-shape" is deliberately absent: mask content is
						// reachable only through owner.mask.
						elementIds: ["owner"],
					},
				]),
			});

			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.objects["mask-shape"]).toBeDefined();
			expect(restored.objects.owner?.mask).toEqual({
				elementIds: ["mask-shape"],
				inverted: true,
			});
		});
	});

	describe("scenes3d", () => {
		it("roundtrips Document.scenes3d through serialize / open / toDocument", async () => {
			const doc = makeMinimalDoc({
				scenes3d: {
					"scene-1": {
						id: "scene-1",
						name: "Room",
						nodes: [
							{
								id: "node-box",
								kind: "primitive",
								shape: "box",
								transform: {
									position: [0, 0.5, 0],
									rotation: [0, 0, 0, 1],
									scale: [1, 1, 1],
								},
							},
							{
								id: "node-mesh",
								kind: "mesh",
								resourceUid: "mesh-file",
								transform: {
									position: [0, 0, 0],
									rotation: [0, 0, 0, 1],
									scale: [1, 1, 1],
								},
							},
						],
					},
				},
			});

			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.scenes3d).toEqual(doc.scenes3d);
		});

		it("defaults scenes3d to {} when reading a doc that never had the field", async () => {
			const doc = makeMinimalDoc();
			// makeMinimalDoc does not set scenes3d intentionally.
			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();
			expect(restored.scenes3d).toEqual({});
		});
	});

	describe("appearance presets", () => {
		it("roundtrips Document.appearancePresets and preset refs in element filters", async () => {
			const doc = makeMinimalDoc({
				appearancePresets: [
					{
						uid: "ap-1",
						name: "Outline",
						filters: [
							{
								uid: "f-stroke",
								processor: "stroke",
								opacity: 1,
								blendMode: "normal",
								paramData: { version: "1", params: {} },
							},
						],
					},
				],
			});
			doc.objects["p-1"] = {
				id: "p-1",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				transform: IDENTITY_TRANSFORM,
				segments: [],
				filters: [{ type: "preset", uid: "ref-1", presetUid: "ap-1" }],
			};

			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();

			expect(restored.appearancePresets).toEqual(doc.appearancePresets);
			expect(restored.objects["p-1"]?.filters).toEqual([
				{ type: "preset", uid: "ref-1", presetUid: "ap-1" },
			]);
		});

		it("defaults appearancePresets to [] when reading a doc that never had the field", async () => {
			const doc = makeMinimalDoc();
			const blob = await serializeDocument(doc);
			const restored = await (await openPapf(blob)).toDocument();
			expect(restored.appearancePresets).toEqual([]);
		});
	});

	describe("brush presets", () => {
		it("migrates a union preset to BrushSettings and round-trips it stably", async () => {
			const doc = makeMinimalDoc({
				brushPresets: [
					{
						uid: "brush-preset-v2",
						name: "Pen (SVG)",
						// Pre-v2 stored shape; the reader migrates it.
						settings: {
							type: "stroke",
							size: 4,
							sizeByPressure: 0.5,
							opacity: 1,
							opacityByPressure: 0.3,
							randomSeed: 0,
						} as unknown as BrushSettings,
					},
				],
			});

			const restored = await (
				await openUnversionedPapf(await serializeDocument(doc))
			).toDocument();

			expect(restored.brushPresets).toHaveLength(1);
			const settings = restored.brushPresets[0]!.settings;
			if (!("version" in settings)) throw new Error("expected v2 settings");
			expect(settings.version).toBe(2);
			expect(settings.engine).toBe("geometric");
			expect(settings.properties.size?.base).toBe(4);

			// A second save/load cycle must be a fixed point (idempotent migration).
			const restoredTwice = await (
				await openPapf(await serializeDocument(restored))
			).toDocument();
			expect(restoredTwice.brushPresets[0]).toEqual(restored.brushPresets[0]);
		});

		it("migrates a pre-v2 preset (textureFileUid + defaultSettings) so it survives round-tripping", async () => {
			// Simulates a document saved before the V1BrushSettings union existed.
			// The writer always emits doc.brushPresets verbatim (it doesn't
			// re-shape them), so injecting a pre-v2 record here exercises
			// exactly what the reader's migration must convert.
			const legacyPreset = {
				uid: "brush-preset-legacy",
				name: "Legacy Ink",
				textureFileUid: "builtin-brush-soft-circle",
				defaultSettings: { size: 24, opacity: 0.8, spacing: 0.1, flow: 1 },
			} as unknown as BrushPreset;
			const doc = makeMinimalDoc({ brushPresets: [legacyPreset] });

			const restored = await (
				await openUnversionedPapf(await serializeDocument(doc))
			).toDocument();

			expect(restored.brushPresets).toHaveLength(1);
			const preset = restored.brushPresets[0]!;
			expect(preset.uid).toBe("brush-preset-legacy");
			const settings = preset.settings;
			if (!("version" in settings)) throw new Error("expected v2 settings");
			expect(settings.version).toBe(2);
			expect(settings.engine).toBe("dab");
			expect(settings.properties.size?.base).toBe(24);
			// opacity x flow folds into flow.base (design §13-8).
			expect(settings.properties.flow?.base).toBeCloseTo(0.8, 10);
			if (settings.tip?.kind !== "image") throw new Error("expected image tip");
			expect(settings.tip.sources[0]).toEqual({
				kind: "file",
				resourceUid: "builtin-brush-soft-circle",
			});
			// The pre-v2 flat fields must not survive the migration.
			expect("defaultSettings" in preset).toBe(false);
			expect("textureFileUid" in preset).toBe(false);
		});
	});

	describe("null-prototype ID maps", () => {
		it("should restore Document ID-keyed maps with null prototypes and no Object.prototype collisions", async () => {
			const resourceKey: string = "toString";
			const objectKey: string = "constructor";
			const file = makeFile(resourceKey, new Uint8Array([1, 2, 3]));
			const doc = makeMinimalDoc({
				resources: { [file.uid]: file },
				objects: {
					[objectKey]: {
						id: objectKey,
						type: "image",
						resourceUid: resourceKey,
						x: 0,
						y: 0,
						width: 10,
						height: 10,
						opacity: 1,
						blendMode: "normal",
						transform: IDENTITY_TRANSFORM,
					},
				},
				...flatLayerList([
					{
						type: "layer",
						id: "layer-1",
						name: "Layer 1",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: [objectKey],
					},
				]),
			});

			const papf = await openPapf(await serializeDocument(doc));
			const unmigrated = await papf.readUnmigratedDocument();
			expect(Object.getPrototypeOf(unmigrated.objects)).toBeNull();
			expect(Object.getPrototypeOf(unmigrated.layerNodes)).toBeNull();
			expect(Object.getPrototypeOf(unmigrated.resources)).toBeNull();
			expect(Object.getPrototypeOf(unmigrated.defs)).toBeNull();
			expect(Object.getPrototypeOf(unmigrated.scenes3d)).toBeNull();

			const restored = await papf.toDocument();
			expect(Object.getPrototypeOf(restored.objects)).toBeNull();
			expect(Object.getPrototypeOf(restored.layerNodes)).toBeNull();
			expect(Object.getPrototypeOf(restored.resources)).toBeNull();
			expect(Object.getPrototypeOf(restored.defs)).toBeNull();
			expect(Object.getPrototypeOf(restored.scenes3d)).toBeNull();
			expect("valueOf" in restored.objects).toBe(false);
			expect("valueOf" in restored.resources).toBe(false);
			expect(restored.objects[objectKey]?.id).toBe(objectKey);
			expect(restored.resources[resourceKey]?.uid).toBe(resourceKey);
		});

		it("should reject getEmbeddedFile with PAPF_UNSUPPORTED_VERSION before toDocument on newer-schema files", async () => {
			const file = makeFile("f1", new Uint8Array([1, 2, 3]));
			const doc = makeMinimalDoc({
				resources: { [file.uid]: file },
				schemaVersion: LATEST_SCHEMA_VERSION + 1,
			});

			const papf = await openPapf(await serializeDocument(doc));
			await expect(papf.getEmbeddedFile("f1")).rejects.toMatchObject({
				code: "PAPF_UNSUPPORTED_VERSION",
			});
		});
	});
});

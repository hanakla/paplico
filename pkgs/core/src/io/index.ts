export { compressDeflate, decompressDeflate } from "./binaryUtils";
export {
	encodeElementsPayload,
	PAPLICO_ELEMENTS_MIME,
} from "./clipboardPayload";
export {
	type DocumentMigrator,
	LATEST_SCHEMA_VERSION,
	type MigrationContext,
} from "./documentMigration";
export {
	distanceRangeFromLegacy,
	LEGACY_SCENE3D_TYPE,
	type LegacyPathRange,
	normalizeBrushSettingsResourceUids,
	normalizeFiltersResourceUids,
	normalizeLegacyResourceEntry,
	normalizeProofProfileResourceUid,
	normalizeScene3DNodesResourceUids,
} from "./legacyStorage";
export { findUnusedResourceUids, gcDocument } from "./papf/gc";
export { openPapfContainer, wrapPapfInPdf } from "./papf/pdfContainer";
export { openPapf } from "./papf/reader";
export { serializeDocument } from "./papf/writer";

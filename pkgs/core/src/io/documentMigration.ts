import { normalizeDocumentMaps } from "../document/resources";
import { PaplicoError } from "../errors";
import type { BoundingBox, Document } from "../schema";
import type { FontManager } from "../typography/fonts/FontManager";

/** What a migration needs that the document does not carry. */
export interface MigrationContext {
	/**
	 * Layout bounds of texts laid out with their fonts, keyed by element id,
	 * in the space calculateLocalElementBounds reports. A text missing here
	 * is measured by the synchronous estimate instead.
	 */
	textLayoutBounds: ReadonlyMap<string, BoundingBox>;
}

/**
 * Brings documents stored at an older schema version up to
 * LATEST_SCHEMA_VERSION. The host app passes one in, because the engine
 * itself only knows the current schema. `@paplico/migrations` has the one
 * for every version Paplico has saved.
 */
export interface DocumentMigrator {
	/**
	 * Whether bringing a document up from `fromVersion` reads other elements to
	 * rewrite one, so that it cannot run on an element alone.
	 */
	needsWholeDocumentMigration(fromVersion: number): boolean;
	/** Measures on the stored document what the migrations cannot read off it. */
	prepareContext(doc: Document, fonts: FontManager): Promise<MigrationContext>;
	/** Migrates `doc` in place and stamps it with LATEST_SCHEMA_VERSION. */
	applyMigrations(doc: Document, context?: MigrationContext): void;
}

/** Schema version (YYYYMMDD) of the documents this build writes. */
export const LATEST_SCHEMA_VERSION = 20261230;

/**
 * Schema version a document stored without one is taken to be at. Yjs rooms
 * and clipboard payloads written before they carried a version were all
 * produced by clients at this version.
 */
export const UNVERSIONED_SCHEMA_BASELINE = 20260927;

/**
 * Bring `doc` up to this build's schema in place.
 * @throws PaplicoError for a document of an older schema without a `migrator`.
 */
export function migrateDocument(
	doc: Document,
	migrator: DocumentMigrator | undefined,
	context?: MigrationContext,
): void {
	const version = doc.schemaVersion ?? 0;
	if (version >= LATEST_SCHEMA_VERSION) {
		normalizeDocumentMaps(doc);
		return;
	}
	if (!migrator) {
		throw new PaplicoError(
			"MIGRATOR_REQUIRED",
			`The document is at schema version ${version}, and bringing it up to ${LATEST_SCHEMA_VERSION} needs a migrator`,
		);
	}
	migrator.applyMigrations(doc, context);
}

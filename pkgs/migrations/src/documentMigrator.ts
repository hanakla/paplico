import type { DocumentMigrator } from "@paplico/core/io";
import { prepareMigrationContext } from "./context";
import { applyMigrations, needsWholeDocumentMigration } from "./migrations";

/** Migrates documents of every schema version Paplico has ever saved. */
export const documentMigrator: DocumentMigrator = {
	needsWholeDocumentMigration,
	prepareContext: prepareMigrationContext,
	applyMigrations,
};

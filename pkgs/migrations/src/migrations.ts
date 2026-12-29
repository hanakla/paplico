import { normalizeDocumentMaps } from "@paplico/core/document";
import type { MigrationContext } from "@paplico/core/io";
import type { Document } from "@paplico/core/schema";
import { migAppearanceFilters } from "./migrations/20260221_mig_appearance_filters";
import { migBrushSettings } from "./migrations/20260224_mig_brush_settings";
import { migTiltPoolingDefaults } from "./migrations/20260228_mig_tilt_pooling_defaults";
import { migBrushUidRename } from "./migrations/20260304_mig_brush_uid_rename";
import { migHdrEnabled } from "./migrations/20260331_mig_hdr_enabled";
import { migViewportRotationDegToRad } from "./migrations/20260407_mig_viewport_rotation_deg_to_rad";
import { migColorProfile } from "./migrations/20260613_mig_color_profile";
import { migDefs } from "./migrations/20260617_mig_defs";
import { migRasterizationDpi } from "./migrations/20260705_mig_rasterization_dpi";
import { migGradientStopMidpoint } from "./migrations/20260722_mig_gradient_stop_midpoint";
import { migBrushV2 } from "./migrations/20260803_mig_brush_v2";
import { migAppearancePresets } from "./migrations/20260906_mig_appearance_presets";
import { migUnits } from "./migrations/20260910_mig_units";
import { migFilterBackdropFlag } from "./migrations/20260917_mig_filter_backdrop_flag";
import { migCompoundPathPivot } from "./migrations/20260918_mig_compound_path_pivot";
import { migDropEraseMasks } from "./migrations/20260920_mig_drop_erase_masks";
import { migBlendEasing } from "./migrations/20260921_mig_blend_easing";
import { migSplitStrokeErasure } from "./migrations/20260925_mig_split_stroke_erasure";
import { migFontSourceLoader } from "./migrations/20260927_mig_font_source_loader";
import { migTransformOrigin } from "./migrations/20260929_mig_transform_origin";
import { migCornerRadiusArc } from "./migrations/20261012_mig_corner_radius_arc";
import { migGuideOnAnyElement } from "./migrations/20261112_mig_guide_on_any_element";
import { migDropFontStyle } from "./migrations/20261115_mig_drop_font_style";
import { migPathDistanceRange } from "./migrations/20261125_mig_path_distance_range";
import { migLayerTree } from "./migrations/20261210_mig_layer_tree";
import { migDocumentResources } from "./migrations/20261213_mig_document_resources";
import { migScene3DCustomElement } from "./migrations/20261230_mig_scene3d_custom_element";

export interface Migration {
	/** Schema version date (YYYYMMDD) this migration upgrades TO */
	version: number;
	/**
	 * The migration reads other elements to rewrite one, so it is only right
	 * on a whole document, never on an object lifted out of it.
	 */
	wholeDocument?: true;
	/**
	 * Apply migration to the document. Mutates in place. `context` carries
	 * what the migration cannot read off the document (see MigrationContext).
	 * It is measured only for documents with a `wholeDocument` migration
	 * pending, so a migration that reads it has to be one.
	 */
	migrate(doc: Document, context?: MigrationContext): void;
}

/** All migrations in chronological order (ascending by version) */
const migrations: Migration[] = [
	migAppearanceFilters,
	migBrushSettings,
	migTiltPoolingDefaults,
	migBrushUidRename,
	migHdrEnabled,
	migViewportRotationDegToRad,
	migColorProfile,
	migDefs,
	migRasterizationDpi,
	migGradientStopMidpoint,
	migBrushV2,
	migAppearancePresets,
	migUnits,
	migFilterBackdropFlag,
	migCompoundPathPivot,
	migDropEraseMasks,
	migBlendEasing,
	migSplitStrokeErasure,
	migFontSourceLoader,
	migTransformOrigin,
	migCornerRadiusArc,
	migGuideOnAnyElement,
	migDropFontStyle,
	migPathDistanceRange,
	migLayerTree,
	migDocumentResources,
	migScene3DCustomElement,
];

/** Whether bringing a document up from `fromVersion` runs a whole-document migration. */
export function needsWholeDocumentMigration(fromVersion: number): boolean {
	return migrations.some(
		(mig) => mig.wholeDocument && mig.version > fromVersion,
	);
}

/**
 * Apply all pending migrations to a document.
 * Runs migrations whose version > doc.schemaVersion, then updates schemaVersion.
 */
export function applyMigrations(
	doc: Document,
	context?: MigrationContext,
): void {
	normalizeDocumentMaps(doc);
	// The earlier migrations measure elements with helpers that do not know the
	// former type of a 3D scene, so it has to become a custom element first.
	if ((doc.schemaVersion ?? 0) < migScene3DCustomElement.version) {
		migScene3DCustomElement.migrate(doc);
	}
	for (const mig of migrations) applyMigration(doc, mig, context);
	normalizeDocumentMaps(doc);
}

/** Apply specified migration to a document (testing purpose mainly) */
export function applyMigration(
	doc: Document,
	mig: Migration,
	context?: MigrationContext,
): void {
	const currentVersion = doc.schemaVersion ?? 0;
	if (mig.version <= currentVersion) return;

	mig.migrate(doc, context);
	doc.schemaVersion = mig.version;
}

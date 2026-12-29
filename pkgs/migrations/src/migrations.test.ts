import type { BlurFilter } from "@paplico/core/filters";
import {
	type DocumentWithLegacyScenes3D,
	LATEST_SCHEMA_VERSION,
} from "@paplico/core/io";
import {
	type BlendObject,
	type BrushPreset,
	type BrushSettings,
	type CompoundPath,
	type CustomElement,
	type Document,
	type ElementTransform,
	type FillAppearance,
	type Filter,
	type Group,
	getContainerChildIds,
	getTransform,
	type ImageObject,
	type MeshArtObject,
	type Path,
	type RepeatObject,
	type StrokeAppearance,
	type TextElement,
	type Viewport,
} from "@paplico/core/schema";
import {
	applyCornerRadius,
	composeAncestorTransform,
	composeTransforms,
	createIdentityTransform,
	createTestTextElement,
	legacyPlace,
	rectPath,
} from "@paplico/core/testUtils";
import {
	applyTransformToPoint,
	calculateLocalElementBounds,
} from "@paplico/core/utils";
import { nanoid } from "nanoid";
import { describe, expect, it } from "vitest";
import { applyMigration, applyMigrations } from "./migrations";
import { migAppearanceFilters } from "./migrations/20260221_mig_appearance_filters";
import { migBrushSettings } from "./migrations/20260224_mig_brush_settings";
import { migTiltPoolingDefaults } from "./migrations/20260228_mig_tilt_pooling_defaults";
import { migBrushUidRename } from "./migrations/20260304_mig_brush_uid_rename";
import { migHdrEnabled } from "./migrations/20260331_mig_hdr_enabled";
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

const defaultViewport: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

function makeDoc(
	objects: Record<string, any>,
	schemaVersion?: number,
): Document {
	return {
		id: "test",
		objects,
		layerNodes: {},
		layerTree: [],
		viewport: defaultViewport,
		resources: {},
		artboards: [],
		brushPresets: [],
		units: "px",
		...(schemaVersion != null ? { schemaVersion } : {}),
	};
}

const IDENTITY_TRANSFORM = {
	x: 0,
	y: 0,
	rotation: 0,
	scaleX: 1,
	scaleY: 1,
};

function makeLegacyPath(overrides: Record<string, unknown> = {}) {
	return {
		id: "p1",
		type: "path" as const,
		opacity: 1,
		blendMode: "normal" as const,
		transform: IDENTITY_TRANSFORM,
		width: 3,
		segments: [],
		...overrides,
	};
}

describe("applyMigrations", () => {
	it("should bring a document to the version core writes", () => {
		const doc = makeDoc({}, 0);

		applyMigrations(doc);

		expect(doc.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
	});

	it("updates schemaVersion after migration", () => {
		const doc = makeDoc(
			{
				p1: makeLegacyPath({
					fill: {
						type: "solid" as const,
						color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
					},
				}),
			},
			0,
		);

		expect(doc.schemaVersion).toBe(0);
		applyMigrations(doc);
		expect(doc.schemaVersion).not.toBe(0);
	});

	it("skips migration when schemaVersion is already current", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const doc = makeDoc(
			{ p1: makeLegacyPath({ fill }) },
			20260228, // already migrated
		);

		applyMigrations(doc);

		// Legacy fill should still be there (migration was skipped)
		expect((doc.objects.p1 as any).fill).toEqual(fill);
	});

	it("skips migration when schemaVersion is newer", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const doc = makeDoc({ p1: makeLegacyPath({ fill }) }, 99999999);

		applyMigrations(doc);

		expect((doc.objects.p1 as any).fill).toEqual(fill);
		expect(doc.schemaVersion).toBe(99999999);
	});
});

describe("migAppearanceFilters (20260221)", () => {
	it("converts legacy fill into FillAppearance filter", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ fill }),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		expect(el.fill).toBeUndefined();
		expect(el.filters).toHaveLength(1);

		const f = el.filters[0] as FillAppearance;
		expect(f.processor).toBe("fill");
		expect(f.paramData.version).toBe("1");
		expect(f.paramData.params.fill).toEqual(fill);
	});

	it("converts legacy strokeColor into StrokeAppearance filter", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 1, a: 1 },
		};
		const brushSettings = {
			textureFileUid: "tex-1",
			size: 10,
			opacity: 1,
			spacing: 0.2,
			randomSeed: 42,
			sizeByPressure: 0,
			opacityByPressure: 0,
			flow: 1,
			stampRotation: "none" as const,
			rotationByTilt: 0,
			aspectRatioByTilt: 0,
			sizeBySpeed: 0,
			pooling: 0,
			poolingSizeRatio: 0,
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ strokeColor, brushSettings, width: 5 }),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		expect(el.strokeColor).toBeUndefined();
		expect(el.brushSettings).toBeUndefined();
		expect(el.filters).toHaveLength(1);

		const f = el.filters[0] as StrokeAppearance;
		expect(f.processor).toBe("stroke");
		expect(f.paramData.version).toBe("1");
		expect(f.paramData.params.strokeColor).toEqual(strokeColor);
		expect(f.paramData.params.brushSettings).toEqual(brushSettings);
	});

	it("converts both fill and stroke, fill first in array", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 1, b: 0, a: 1 },
		};
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ fill, strokeColor, width: 2 }),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		expect(el.filters).toHaveLength(2);
		expect(el.filters[0].processor).toBe("fill");
		expect(el.filters[1].processor).toBe("stroke");
	});

	it("preserves existing non-appearance filters", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const blur: BlurFilter = {
			uid: nanoid(),
			processor: "blur",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: { version: "1", params: { radius: 5 } },
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ fill, filters: [blur] }),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		expect(el.filters).toHaveLength(2);
		// Fill is unshifted (prepended), blur stays in place
		expect(el.filters[0].processor).toBe("fill");
		expect(el.filters[1].processor).toBe("blur");
	});

	it("skips element if FillAppearance already exists", () => {
		const fill = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const existingFill: FillAppearance = {
			uid: nanoid(),
			processor: "fill",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb" as const, r: 0, g: 1, b: 0, a: 1 },
					},
				},
			},
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ fill, filters: [existingFill] }),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		// Should keep the existing one, not add duplicate
		expect(el.filters).toHaveLength(1);
		expect(el.filters[0].paramData.params.fill.color.g).toBe(1);
	});

	it("skips elements without legacy properties", () => {
		const doc = makeDoc({
			p1: makeLegacyPath(),
		});

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.p1 as any;
		expect(el.filters).toBeUndefined();
	});

	it("defaults stroke width to 1 when element has no width", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		// Group element has no width property
		const group = {
			id: "g1",
			type: "group" as const,
			opacity: 1,
			blendMode: "normal" as const,
			transform: IDENTITY_TRANSFORM,
			childIds: [],
			strokeColor,
		};
		const doc = makeDoc({ g1: group });

		applyMigration(doc, migAppearanceFilters);

		const el = doc.objects.g1 as any;
		const f = el.filters[0] as StrokeAppearance;
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(1);
	});

	it("migrates multiple elements in doc.objects", () => {
		const fill1 = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
		};
		const fill2 = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 1, b: 0, a: 1 },
		};
		const doc = makeDoc({
			p1: makeLegacyPath({ id: "p1", fill: fill1 }),
			p2: makeLegacyPath({ id: "p2", fill: fill2 }),
		});

		applyMigration(doc, migAppearanceFilters);

		expect(
			(doc.objects.p1 as any).filters[0].paramData.params.fill.color.r,
		).toBe(1);
		expect(
			(doc.objects.p2 as any).filters[0].paramData.params.fill.color.g,
		).toBe(1);
	});
});

describe("migBrushSettings (20260224)", () => {
	it("backfills missing brushSettings using element.width", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const stroke: StrokeAppearance = {
			uid: nanoid(),
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: { strokeColor },
			},
		};
		// makeLegacyPath has width:3 by default → should be used as size
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [stroke] } },
			20260221,
		);

		applyMigration(doc, migBrushSettings);

		const el = doc.objects.p1 as any;
		expect(el.width).toBeUndefined();
		const f = el.filters[0] as StrokeAppearance;
		expect(f.paramData.params.brushSettings).toBeDefined();
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(3);
	});

	it("backfills missing brushSettings with 1px when no element.width", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const stroke: StrokeAppearance = {
			uid: nanoid(),
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: { strokeColor },
			},
		};
		// Element without width field
		const doc = makeDoc(
			{
				p1: {
					...makeLegacyPath(),
					filters: [stroke],
					width: undefined,
				},
			},
			20260221,
		);
		delete (doc.objects.p1 as any).width;

		applyMigration(doc, migBrushSettings);

		const f = (doc.objects.p1 as any).filters[0] as StrokeAppearance;
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(1);
	});

	it("uses legacy element.width when backfilling missing brushSettings", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const stroke: StrokeAppearance = {
			uid: nanoid(),
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: { strokeColor },
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath({ width: 7 }), filters: [stroke] } },
			20260221,
		);

		applyMigration(doc, migBrushSettings);

		const el = doc.objects.p1 as any;
		expect(el.width).toBeUndefined();
		const f = el.filters[0] as StrokeAppearance;
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(7);
	});

	it("does not overwrite existing brushSettings.size with element.width", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const stroke: StrokeAppearance = {
			uid: nanoid(),
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: {
					strokeColor,
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 3,
						sizeByPressure: 0,
						opacity: 1,
						opacityByPressure: 0,
						spacing: 0.15,
						flow: 1,
						stampRotation: "none" as const,
						randomSeed: 0,
						rotationByTilt: 0,
						aspectRatioByTilt: 0,
						sizeBySpeed: 0,
						pooling: 0,
						poolingSizeRatio: 0,
					} as unknown as BrushSettings,
				},
			},
		};
		// element.width=9 must NOT overwrite the already-correct brushSettings.size=3
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath({ width: 9 }), filters: [stroke] } },
			20260221,
		);

		applyMigration(doc, migBrushSettings);

		const el = doc.objects.p1 as any;
		expect(el.width).toBeUndefined();
		const f = el.filters[0] as StrokeAppearance;
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(3);
		expect((f.paramData.params.brushSettings as any)?.textureFileUid).toBe(
			"builtin-brush-solid",
		);
	});

	it("keeps element.width when no StrokeAppearance exists to absorb it", () => {
		// fill-only element: has width but no stroke filter
		const fill: FillAppearance = {
			uid: nanoid(),
			processor: "fill",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath({ width: 5 }), filters: [fill] } },
			20260221,
		);

		applyMigration(doc, migBrushSettings);

		// width must be preserved — no StrokeAppearance could absorb it
		expect((doc.objects.p1 as any).width).toBe(5);
	});

	it("leaves existing brushSettings intact when no element.width", () => {
		const strokeColor = {
			type: "solid" as const,
			color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
		};
		const stroke: StrokeAppearance = {
			uid: nanoid(),
			processor: "stroke",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: {
					strokeColor,
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 8,
						sizeByPressure: 0.5,
						opacity: 1,
						opacityByPressure: 0.2,
						spacing: 0.15,
						flow: 1,
						stampRotation: "none" as const,
						randomSeed: 0,
						rotationByTilt: 0,
						aspectRatioByTilt: 0,
						sizeBySpeed: 0,
						pooling: 0,
						poolingSizeRatio: 0,
					} as unknown as BrushSettings,
				},
			},
		};
		// No width field → brushSettings.size must not be overwritten
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [stroke] } },
			20260221,
		);
		delete (doc.objects.p1 as any).width;

		applyMigration(doc, migBrushSettings);

		const f = (doc.objects.p1 as any).filters[0] as StrokeAppearance;
		expect(preV2BrushSize(f.paramData.params.brushSettings)).toBe(8);
		expect((f.paramData.params.brushSettings as any)?.textureFileUid).toBe(
			"builtin-brush-solid",
		);
	});

	it("skips filters that are not stroke", () => {
		const fill: FillAppearance = {
			uid: nanoid(),
			processor: "fill",
			opacity: 1,
			blendMode: "normal" as const,
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [fill] } },
			20260221,
		);

		applyMigration(doc, migBrushSettings);

		const f = (doc.objects.p1 as any).filters[0] as FillAppearance;
		expect(f.processor).toBe("fill");
		expect((f as any).paramData?.params?.brushSettings).toBeUndefined();
	});
});

describe("migTiltPoolingDefaults (20260228)", () => {
	it("backfills tilt/deltaTime defaults on segments", () => {
		const stroke: StrokeAppearance = {
			uid: "s1",
			processor: "stroke",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "solid",
						color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 5,
						sizeByPressure: 0,
						opacity: 1,
						opacityByPressure: 0,
						spacing: 0.15,
						flow: 1,
						stampRotation: "none" as const,
						randomSeed: 0,
						rotationByTilt: 0,
						aspectRatioByTilt: 0,
						sizeBySpeed: 0,
						pooling: 0,
						poolingSizeRatio: 0,
					} as unknown as BrushSettings,
				},
			},
		};
		const doc = makeDoc(
			{
				p1: {
					...makeLegacyPath(),
					filters: [stroke],
					segments: [
						{
							cp1: { x: 10, y: 0 },
							cp2: { x: -10, y: 0 },
							end: { x: 100, y: 0 },
							isMoved: true,
						},
					],
				},
			},
			20260224,
		);

		applyMigration(doc, migTiltPoolingDefaults);

		const seg = (doc.objects.p1 as any).segments[0];
		expect(seg.startTiltX).toBe(0);
		expect(seg.startTiltY).toBe(0);
		expect(seg.endTiltX).toBe(0);
		expect(seg.endTiltY).toBe(0);
		expect(seg.startDeltaTime).toBe(0);
		expect(seg.endDeltaTime).toBe(0);
	});

	it("backfills brush settings tilt/pooling/speed defaults", () => {
		const stroke: StrokeAppearance = {
			uid: "s1",
			processor: "stroke",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "solid",
						color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 5,
						sizeByPressure: 0.5,
						opacity: 1,
						opacityByPressure: 0,
						spacing: 0.15,
						flow: 1,
						stampRotation: "none" as const,
						randomSeed: 0,
						rotationByTilt: 0,
						aspectRatioByTilt: 0,
						sizeBySpeed: 0,
						pooling: 0,
						poolingSizeRatio: 0.5,
					} as unknown as BrushSettings,
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [stroke] } },
			20260224,
		);

		applyMigration(doc, migTiltPoolingDefaults);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings;
		expect(bs.rotationByTilt).toBe(0);
		expect(bs.aspectRatioByTilt).toBe(0);
		expect(bs.sizeBySpeed).toBe(0);
		expect(bs.pooling).toBe(0);
		expect(bs.poolingSizeRatio).toBe(0.5);
	});

	it("does not overwrite existing tilt/pooling values", () => {
		const stroke: StrokeAppearance = {
			uid: "s1",
			processor: "stroke",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "solid",
						color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
					},
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 5,
						sizeByPressure: 0,
						opacity: 1,
						opacityByPressure: 0,
						spacing: 0.15,
						flow: 1,
						stampRotation: "none" as const,
						randomSeed: 0,
						rotationByTilt: 0.8,
						aspectRatioByTilt: 0,
						sizeBySpeed: 0,
						pooling: 0.6,
						poolingSizeRatio: 0.5,
					} as unknown as BrushSettings,
				},
			},
		};
		const doc = makeDoc(
			{
				p1: {
					...makeLegacyPath(),
					filters: [stroke],
					segments: [
						{
							cp1: { x: 10, y: 0 },
							cp2: { x: -10, y: 0 },
							end: { x: 100, y: 0 },
							startTiltX: 45,
							isMoved: true,
						},
					],
				},
			},
			20260224,
		);

		applyMigration(doc, migTiltPoolingDefaults);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings;
		expect(bs.rotationByTilt).toBe(0.8);
		expect(bs.pooling).toBe(0.6);
		// Backfilled fields
		expect(bs.aspectRatioByTilt).toBe(0);
		expect(bs.sizeBySpeed).toBe(0);
		expect(bs.poolingSizeRatio).toBe(0.5);

		const seg = (doc.objects.p1 as any).segments[0];
		expect(seg.startTiltX).toBe(45);
		// Backfilled fields
		expect(seg.startTiltY).toBe(0);
		expect(seg.endTiltX).toBe(0);
	});

	it("backfills brush preset defaults", () => {
		const doc = makeDoc({}, 20260224);
		doc.brushPresets = [
			{
				uid: "bp1",
				name: "Test",
				textureFileUid: "builtin-brush-solid",
				defaultSettings: {
					size: 10,
					sizeByPressure: 0.5,
					opacity: 1,
					opacityByPressure: 0,
					spacing: 0.15,
					flow: 1,
					stampRotation: "none",
				} as any,
			} as unknown as BrushPreset,
		];

		applyMigration(doc, migTiltPoolingDefaults);

		const ds = (doc.brushPresets[0] as any).defaultSettings as any;
		expect(ds.rotationByTilt).toBe(0);
		expect(ds.aspectRatioByTilt).toBe(0);
		expect(ds.sizeBySpeed).toBe(0);
		expect(ds.pooling).toBe(0);
		expect(ds.poolingSizeRatio).toBe(0.5);
	});
});

describe("migBrushUidRename (20260304)", () => {
	it("should rename builtin-brush-line to builtin-brush-hard-circle in brushSettings", () => {
		const doc = makeDoc(
			{
				p1: {
					id: "p1",
					type: "path",
					segments: [],
					filters: [
						{
							id: "s1",
							processor: "stroke",
							enabled: true,
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: 1,
								params: {
									strokeColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
									brushSettings: {
										textureFileUid: "builtin-brush-line",
										size: 5,
										sizeByPressure: 0,
										opacity: 1,
										opacityByPressure: 0,
										spacing: 0.02,
										flow: 1,
										stampRotation: "none",
										randomSeed: 0,
										rotationByTilt: 0,
										aspectRatioByTilt: 0,
										sizeBySpeed: 0,
										pooling: 0,
										poolingSizeRatio: 0.5,
									},
								},
							},
						},
					],
				},
			},
			20260301,
		);

		applyMigration(doc, migBrushUidRename);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings;
		expect(bs.textureFileUid).toBe("builtin-brush-hard-circle");
	});

	it("should rename builtin-brush-solid to builtin-brush-soft-circle in brushSettings", () => {
		const doc = makeDoc(
			{
				p1: {
					id: "p1",
					type: "path",
					segments: [],
					filters: [
						{
							id: "s1",
							processor: "stroke",
							enabled: true,
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: 1,
								params: {
									strokeColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
									brushSettings: {
										textureFileUid: "builtin-brush-solid",
										size: 10,
										sizeByPressure: 0.5,
										opacity: 1,
										opacityByPressure: 0.3,
										spacing: 0.15,
										flow: 1,
										stampRotation: "none",
										randomSeed: 0,
										rotationByTilt: 0,
										aspectRatioByTilt: 0,
										sizeBySpeed: 0,
										pooling: 0,
										poolingSizeRatio: 0.5,
									},
								},
							},
						},
					],
				},
			},
			20260301,
		);

		applyMigration(doc, migBrushUidRename);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings;
		expect(bs.textureFileUid).toBe("builtin-brush-soft-circle");
	});

	it("should rename embedded file UIDs", () => {
		const doc = makeDoc({}, 20260301);
		const legacyDoc = doc as unknown as {
			files: Array<{
				uid: string;
				name: string;
				type: string;
				hash: string;
				bin: Uint8Array;
			}>;
		};
		legacyDoc.files = [
			{
				uid: "builtin-brush-line",
				name: "Line",
				type: "image/png",
				hash: "abc",
				bin: new Uint8Array(),
			},
			{
				uid: "builtin-brush-solid",
				name: "Soft",
				type: "image/png",
				hash: "def",
				bin: new Uint8Array(),
			},
		];

		applyMigration(doc, migBrushUidRename);

		expect(legacyDoc.files[0].uid).toBe("builtin-brush-hard-circle");
		expect(legacyDoc.files[1].uid).toBe("builtin-brush-soft-circle");
	});

	it("should rename brush preset UIDs and textureFileUids", () => {
		const doc = makeDoc({}, 20260301);
		doc.brushPresets = [
			{
				uid: "builtin-brush-line",
				name: "Line",
				textureFileUid: "builtin-brush-line",
				defaultSettings: { size: 5 } as any,
			} as unknown as BrushPreset,
			{
				uid: "builtin-brush-solid",
				name: "Soft",
				textureFileUid: "builtin-brush-solid",
				defaultSettings: { size: 10 } as any,
			} as unknown as BrushPreset,
		];

		applyMigration(doc, migBrushUidRename);

		expect(doc.brushPresets[0].uid).toBe("builtin-brush-hard-circle");
		expect((doc.brushPresets[0] as any).textureFileUid).toBe(
			"builtin-brush-hard-circle",
		);
		expect(doc.brushPresets[1].uid).toBe("builtin-brush-soft-circle");
		expect((doc.brushPresets[1] as any).textureFileUid).toBe(
			"builtin-brush-soft-circle",
		);
	});

	it("should not modify non-builtin brush UIDs", () => {
		const doc = makeDoc(
			{
				p1: {
					id: "p1",
					type: "path",
					segments: [],
					filters: [
						{
							id: "s1",
							processor: "stroke",
							enabled: true,
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: 1,
								params: {
									strokeColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
									brushSettings: {
										textureFileUid: "custom-brush-123",
										size: 10,
									},
								},
							},
						},
					],
				},
			},
			20260301,
		);

		applyMigration(doc, migBrushUidRename);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings;
		expect(bs.textureFileUid).toBe("custom-brush-123");
	});

	it("should not collide with Object.prototype keys in resources map", () => {
		const doc = makeDoc({}, 20260301);
		const key: string = "toString";
		doc.resources = {
			[key]: {
				uid: "toString",
				type: "file",
				name: "proto.png",
				mimeType: "image/png",
				hash: "h",
				bin: new Uint8Array([1]),
			},
		};

		applyMigration(doc, migBrushUidRename);

		expect(doc.resources[key]?.uid).toBe("toString");
	});
});

describe("migHdrEnabled (20260331)", () => {
	it("should add default hdr settings to legacy document", () => {
		const doc = makeDoc({}, 20260304);

		expect(doc.hdr).toBeUndefined();

		applyMigration(doc, migHdrEnabled);

		expect(doc.hdr).toEqual({ enabled: false, exposure: 0 });
	});
});

describe("migColorProfile (20260613)", () => {
	it("should add default color profile settings to legacy document", () => {
		const doc = makeDoc({}, 20260407);

		expect(doc.colorProfile).toBeUndefined();

		applyMigration(doc, migColorProfile);

		expect(doc.colorProfile).toEqual({ workingSpace: "display-p3" });
	});

	it("should keep existing color profile settings", () => {
		const doc = makeDoc({}, 20260407);
		doc.colorProfile = { workingSpace: "srgb", proofIntent: "perceptual" };

		applyMigration(doc, migColorProfile);

		expect(doc.colorProfile).toEqual({
			workingSpace: "srgb",
			proofIntent: "perceptual",
		});
	});
});

describe("migDefs (20260617)", () => {
	it("should add empty defs map to legacy document", () => {
		const doc = makeDoc({}, 20260613);

		expect(doc.defs).toBeUndefined();

		applyMigration(doc, migDefs);

		expect(doc.defs).toEqual({});
	});

	it("should keep existing defs map", () => {
		const doc = makeDoc({}, 20260613);
		doc.defs = {
			"def-1": {
				id: "def-1",
				kind: "pattern",
				rootElementIds: ["p1"],
				tile: { width: 100, height: 100 },
			},
		};

		applyMigration(doc, migDefs);

		expect(doc.defs).toEqual({
			"def-1": {
				id: "def-1",
				kind: "pattern",
				rootElementIds: ["p1"],
				tile: { width: 100, height: 100 },
			},
		});
	});
});

describe("migRasterizationDpi (20260705)", () => {
	it("should add default rasterization dpi to legacy document", () => {
		const doc = makeDoc({}, 20260617);

		expect(doc.rasterizationDpi).toBeUndefined();

		applyMigration(doc, migRasterizationDpi);

		expect(doc.rasterizationDpi).toBe(72);
	});

	it("should keep existing rasterization dpi", () => {
		const doc = makeDoc({}, 20260617);
		doc.rasterizationDpi = 144;

		applyMigration(doc, migRasterizationDpi);

		expect(doc.rasterizationDpi).toBe(144);
	});
});

describe("migGradientStopMidpoint (20260722)", () => {
	function makeLegacyStops() {
		return [
			{ offset: 0, color: { type: "rgb" as const, r: 1, g: 0, b: 0, a: 1 } },
			{ offset: 1, color: { type: "rgb" as const, r: 0, g: 0, b: 1, a: 1 } },
		];
	}

	it("sets midpoint on linear gradient fill stops", () => {
		const fill: FillAppearance = {
			uid: "f1",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "linear",
						x1: 0,
						y1: 0,
						x2: 1,
						y2: 0,
						stops: makeLegacyStops(),
					} as any,
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [fill] } },
			20260705,
		);

		applyMigration(doc, migGradientStopMidpoint);

		const stops = (doc.objects.p1 as any).filters[0].paramData.params.fill
			.stops;
		expect(stops[0].midpoint).toBe(0.5);
		expect(stops[1].midpoint).toBe(0.5);
	});

	it("sets midpoint on radial gradient fill stops", () => {
		const fill: FillAppearance = {
			uid: "f1",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "radial",
						cx: 0.5,
						cy: 0.5,
						radiusX: 0.5,
						radiusY: 0.5,
						rotation: 0,
						stops: makeLegacyStops(),
					} as any,
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [fill] } },
			20260705,
		);

		applyMigration(doc, migGradientStopMidpoint);

		const stops = (doc.objects.p1 as any).filters[0].paramData.params.fill
			.stops;
		expect(stops[0].midpoint).toBe(0.5);
		expect(stops[1].midpoint).toBe(0.5);
	});

	it("sets midpoint on stroke-gradient stops", () => {
		const stroke: StrokeAppearance = {
			uid: "s1",
			processor: "stroke",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					strokeColor: {
						type: "stroke-gradient",
						mode: "within",
						gradient: {
							type: "linear",
							x1: 0,
							y1: 0,
							x2: 1,
							y2: 0,
							stops: makeLegacyStops(),
						},
					} as any,
					brushSettings: {
						textureFileUid: "builtin-brush-solid",
						size: 5,
					} as any,
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [stroke] } },
			20260705,
		);

		applyMigration(doc, migGradientStopMidpoint);

		const stops = (doc.objects.p1 as any).filters[0].paramData.params
			.strokeColor.gradient.stops;
		expect(stops[0].midpoint).toBe(0.5);
		expect(stops[1].midpoint).toBe(0.5);
	});

	it("does not overwrite existing midpoint values", () => {
		const fill: FillAppearance = {
			uid: "f1",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "linear",
						x1: 0,
						y1: 0,
						x2: 1,
						y2: 0,
						stops: [
							{
								offset: 0,
								color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
								midpoint: 0.3,
							},
							{
								offset: 1,
								color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
							},
						] as any,
					},
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [fill] } },
			20260705,
		);

		applyMigration(doc, migGradientStopMidpoint);

		const stops = (doc.objects.p1 as any).filters[0].paramData.params.fill
			.stops;
		expect(stops[0].midpoint).toBe(0.3);
		expect(stops[1].midpoint).toBe(0.5);
	});

	it("leaves non-gradient fills untouched", () => {
		const fill: FillAppearance = {
			uid: "f1",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
					},
				},
			},
		};
		const doc = makeDoc(
			{ p1: { ...makeLegacyPath(), filters: [fill] } },
			20260705,
		);

		applyMigration(doc, migGradientStopMidpoint);

		expect((doc.objects.p1 as any).filters[0].paramData.params.fill).toEqual({
			type: "solid",
			color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
		});
	});

	it("updates schemaVersion to the latest migration via applyMigrations", () => {
		const doc = makeDoc({}, 20260705);

		applyMigrations(doc);

		expect(doc.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
	});
});

describe("migBrushV2 (20260803)", () => {
	function makeV1ScatterSettings(): Record<string, unknown> {
		return {
			type: "scatter",
			size: 20,
			sizeByPressure: 0.5,
			opacity: 0.8,
			opacityByPressure: 0.3,
			randomSeed: 7,
			source: { kind: "file", fileUid: "tex-1" },
			spacing: 0.12,
			flow: 0.6,
			stampRotation: "none",
			rotationByTilt: 0,
			aspectRatioByTilt: 0,
			sizeBySpeed: 0,
			pooling: 0,
			poolingSizeRatio: 0.5,
			wetInk: {
				enabled: true,
				bleedWidth: 0.5,
				edgeDarkening: 0.4,
				edgeRoughness: 0.3,
				paperGrain: 0.2,
				paperScale: 1,
				directionality: 0.4,
				speedInfluence: 0.5,
				accelInfluence: 0.3,
				wetness: 0.7,
				pigmentLoad: 0.85,
				absorption: 0.35,
				granulation: 0.25,
				pickupUnderlyingColor: true,
				pickupStrength: 0.35,
			},
		};
	}

	function makeBrushDoc(): Document {
		const doc = makeDoc({
			p1: makeLegacyPath({
				filters: [
					{
						enabled: true,
						processor: "stroke",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							params: {
								strokeColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
								brushSettings: makeV1ScatterSettings(),
							},
						},
					},
				],
			}),
		});
		doc.brushPresets = [
			{
				uid: "preset-1",
				name: "Preset 1",
				settings: {
					type: "stroke",
					size: 4,
					sizeByPressure: 0,
					opacity: 1,
					opacityByPressure: 0,
					randomSeed: 0,
				} as unknown as BrushSettings,
			},
		];
		return doc;
	}

	it("migrates element filters and document presets to v2 simultaneously", () => {
		const doc = makeBrushDoc();

		applyMigration(doc, migBrushV2);

		const filterParams = (doc.objects.p1 as any).filters[0].paramData
			.params as Record<string, any>;
		expect(filterParams.brushSettings.version).toBe(2);
		expect(filterParams.brushSettings.engine).toBe("dab");
		expect((doc.brushPresets?.[0]?.settings as any).version).toBe(2);
		expect((doc.brushPresets?.[0]?.settings as any).engine).toBe("geometric");
	});

	it("converts wet ink settings into the v2 wet layer", () => {
		const doc = makeBrushDoc();

		applyMigration(doc, migBrushV2);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings as Record<string, any>;
		expect(bs.wet?.enabled).toBe(true);
		expect(bs.wet?.bleedRadius).toBeCloseTo(0.5, 10);
		// The modulatable half lands in properties, not in WetConfig.
		expect(bs.properties?.wetness?.base).toBeGreaterThan(0);
	});

	it("carries buildup strokes as full-coverage flow without a pressure fold", () => {
		const settings = makeV1ScatterSettings();
		delete settings.wetInk;
		const doc = makeDoc({
			p1: makeLegacyPath({
				filters: [
					{
						enabled: true,
						processor: "stroke",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							params: {
								strokeColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
								brushSettings: settings,
							},
						},
					},
				],
			}),
		});

		applyMigration(doc, migBrushV2);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings as Record<string, any>;
		expect(bs.properties.flow.base).toBe(1);
		expect(bs.properties.flow.curves).toBeUndefined();
	});

	it("keeps the opacity fold for wet-ink strokes (wash paints flow directly)", () => {
		const doc = makeBrushDoc();

		applyMigration(doc, migBrushV2);

		const bs = (doc.objects.p1 as any).filters[0].paramData.params
			.brushSettings as Record<string, any>;
		expect(bs.paintMode).toBe("wash");
		expect(bs.properties.flow.base).toBeCloseTo(0.8 * 0.6, 10);
		expect(bs.properties.flow.curves?.[0]?.input).toBe("pressure");
	});

	it("keeps the opacity fold for presets", () => {
		const doc = makeDoc({});
		doc.brushPresets = [
			{
				uid: "preset-scatter",
				name: "Scatter",
				settings: (() => {
					const s = makeV1ScatterSettings();
					delete s.wetInk;
					return s;
				})() as unknown as BrushSettings,
			},
		];

		applyMigration(doc, migBrushV2);

		const settings = (doc.brushPresets?.[0] as any).settings;
		expect(settings.properties.flow.base).toBeCloseTo(0.8 * 0.6, 10);
	});

	it("converts a legacy flat preset shape (defaultSettings + textureFileUid)", () => {
		const doc = makeDoc({});
		doc.brushPresets = [
			{
				uid: "legacy-1",
				name: "Legacy",
				defaultSettings: { size: 9 },
				textureFileUid: "builtin-brush-soft-circle",
			} as unknown as BrushPreset,
		];

		applyMigration(doc, migBrushV2);

		const settings = (doc.brushPresets?.[0] as any).settings;
		expect(settings.version).toBe(2);
		expect(settings.engine).toBe("dab");
		expect(settings.properties.size.base).toBe(9);
	});

	it("is idempotent when applied twice", () => {
		const doc = makeBrushDoc();

		applyMigration(doc, migBrushV2);
		const once = structuredClone(doc);
		doc.schemaVersion = undefined;
		applyMigration(doc, migBrushV2);
		doc.schemaVersion = once.schemaVersion;

		expect(doc).toEqual(once);
	});
});

/**
 * These migrations run before the brush-v2 one and therefore still emit the
 * flat pre-v2 shape; the v2 readers cannot see into it.
 */
function preV2BrushSize(brushSettings: unknown): number | undefined {
	const size = (brushSettings as { size?: unknown } | null)?.size;
	return typeof size === "number" ? size : undefined;
}

describe("migAppearancePresets (20260906)", () => {
	it("should add an empty appearancePresets list to a legacy document", () => {
		const doc = makeDoc({}, 20260803);

		expect(doc.appearancePresets).toBeUndefined();

		applyMigration(doc, migAppearancePresets);

		expect(doc.appearancePresets).toEqual([]);
	});

	it("should keep existing appearancePresets", () => {
		const doc = makeDoc({}, 20260803);
		doc.appearancePresets = [{ uid: "ap-1", name: "Outline", filters: [] }];

		applyMigration(doc, migAppearancePresets);

		expect(doc.appearancePresets).toEqual([
			{ uid: "ap-1", name: "Outline", filters: [] },
		]);
	});
});

describe("migUnits (20260910)", () => {
	it("should give a legacy document px units", () => {
		const doc = makeDoc({}, 20260906);
		Reflect.deleteProperty(doc, "units");

		expect(doc.units).toBeUndefined();

		applyMigration(doc, migUnits);

		expect(doc.units).toBe("px");
	});

	it("should keep existing units", () => {
		const doc = makeDoc({}, 20260906);
		doc.units = "mm";

		applyMigration(doc, migUnits);

		expect(doc.units).toBe("mm");
	});
});

describe("migFilterBackdropFlag (20260917)", () => {
	it("should move a per-filter applyToBackdrop onto the common flag", () => {
		const doc = makeDoc(
			{
				p1: makeLegacyPath({
					filters: [
						legacyBackdropFilter("pixelate", true),
						legacyBackdropFilter("hk:pixel-sort", false),
					],
				}),
			},
			20260910,
		);

		applyMigration(doc, migFilterBackdropFlag);

		const [pixelate, pixelSort] = doc.objects.p1.filters as Filter[];
		expect(pixelate.applyToBackdrop).toBe(true);
		expect(pixelate.paramData.params).toEqual({ blockWidth: 8 });
		expect(pixelSort.applyToBackdrop).toBeUndefined();
		expect(pixelSort.paramData.params).toEqual({ blockWidth: 8 });
	});

	it("should migrate sub-filters and appearance presets", () => {
		const doc = makeDoc(
			{
				p1: makeLegacyPath({
					filters: [
						{
							...legacyBackdropFilter("fill", false),
							subFilters: [legacyBackdropFilter("hk:pixel-sort", true)],
						},
					],
				}),
			},
			20260910,
		);
		doc.appearancePresets = [
			{
				uid: "ap-1",
				name: "Mosaic",
				filters: [legacyBackdropFilter("pixelate", true)],
			},
		];

		applyMigration(doc, migFilterBackdropFlag);

		const [fill] = doc.objects.p1.filters as Filter[];
		expect(fill.subFilters?.[0].applyToBackdrop).toBe(true);
		expect(doc.appearancePresets[0].filters[0].applyToBackdrop).toBe(true);
	});
});

describe("migCompoundPathPivot (20260918)", () => {
	it("should keep a rotated compound path where it was drawn", () => {
		// base spans x -50..50, cutter x 0..100: the sources' union is centered
		// at x = 25, the remaining face (x -50..0) at x = -25.
		const transform = {
			...createIdentityTransform(),
			x: 10,
			y: 20,
			rotation: Math.PI / 2,
		};
		const doc = makeDoc(
			{
				base: makeSquarePath("base", 0),
				cutter: makeSquarePath("cutter", 50),
				cp: {
					type: "compound-path",
					id: "cp",
					sources: [
						{ id: "base", op: "union" },
						{ id: "cutter", op: "subtract" },
					],
					opacity: 1,
					blendMode: "normal",
					transform: { ...transform },
				},
			},
			20260917,
		);
		const corner = { x: -50, y: -50 };
		const before = legacyPlace(corner, transform, { x: 25, y: 0 });

		applyMigration(doc, migCompoundPathPivot);

		const after = legacyPlace(corner, getTransform(doc.objects.cp), {
			x: -25,
			y: 0,
		});
		expect(after.x).toBeCloseTo(before.x);
		expect(after.y).toBeCloseTo(before.y);
	});

	it("should leave an untransformed compound path alone", () => {
		const doc = makeDoc(
			{
				base: makeSquarePath("base", 0),
				cutter: makeSquarePath("cutter", 50),
				cp: {
					type: "compound-path",
					id: "cp",
					sources: [
						{ id: "base", op: "union" },
						{ id: "cutter", op: "subtract" },
					],
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
				},
			},
			20260917,
		);

		applyMigration(doc, migCompoundPathPivot);

		expect(getTransform(doc.objects.cp)).toEqual(createIdentityTransform());
	});
});

describe("migDropEraseMasks (20260920)", () => {
	it("should remove erase masks from paths", () => {
		const doc = makeDoc(
			{ p1: makeLegacyPath({ eraseMasks: [{ uid: "m1", segments: [] }] }) },
			20260918,
		);

		applyMigration(doc, migDropEraseMasks);

		expect(doc.objects.p1).not.toHaveProperty("eraseMasks");
	});
});

describe("migBlendEasing (20260921)", () => {
	it("should fill both easings of a blend with linear", () => {
		const doc = makeDoc({ b1: makeLegacyBlend() }, 20260920);

		applyMigration(doc, migBlendEasing);

		expect(doc.objects.b1).toMatchObject({
			placementEasing: { type: "linear" },
			appearanceEasing: { type: "linear" },
		});
	});

	it("should keep easings a blend already has", () => {
		const doc = makeDoc(
			{
				b1: makeLegacyBlend({
					placementEasing: { type: "ease-in" },
					appearanceEasing: { type: "ease-out" },
				}),
			},
			20260920,
		);

		applyMigration(doc, migBlendEasing);

		expect(doc.objects.b1).toMatchObject({
			placementEasing: { type: "ease-in" },
			appearanceEasing: { type: "ease-out" },
		});
	});

	it("should leave non-blend elements untouched", () => {
		const doc = makeDoc({ p1: makeLegacyPath() }, 20260920);

		applyMigration(doc, migBlendEasing);

		expect(doc.objects.p1).not.toHaveProperty("placementEasing");
		expect(doc.objects.p1).not.toHaveProperty("appearanceEasing");
	});
});

describe("migSplitStrokeErasure (20260925)", () => {
	const profile = [{ t: 0.5, side1: -0.25, side2: 1 }];

	it("should move a profile that was not baked into strokeErasure", () => {
		const doc = makeDoc(
			{ p1: makeLegacyPath({ strokeWidths: profile }) },
			20260921,
		);

		applyMigration(doc, migSplitStrokeErasure);

		expect(doc.objects.p1).not.toHaveProperty("strokeWidths");
		expect(doc.objects.p1).toHaveProperty("strokeErasure", profile);
	});

	it("should keep a baked profile as the width", () => {
		const doc = makeDoc(
			{
				p1: makeLegacyPath({ strokeWidths: profile, strokeWidthsBaked: true }),
			},
			20260921,
		);

		applyMigration(doc, migSplitStrokeErasure);

		expect(doc.objects.p1).toHaveProperty("strokeWidths", profile);
		expect(doc.objects.p1).not.toHaveProperty("strokeErasure");
	});
});

describe("migFontSourceLoader (20260927)", () => {
	it("should rewrite the default style and every run to loader sources", () => {
		const doc = makeDoc(
			{
				t1: makeLegacyText(
					{ type: "local", postScriptName: "HiraginoSans-W3" },
					[{ type: "embedded", fileUid: "file-1" }],
				),
			},
			20260925,
		);

		applyMigration(doc, migFontSourceLoader);

		expect(doc.objects.t1).toMatchObject({
			defaultStyle: {
				fontSource: { loaderId: "local", fontId: "HiraginoSans-W3" },
			},
			content: {
				paragraphs: [
					{
						runs: [
							{
								style: {
									fontSource: { loaderId: "embedded", fontId: "file-1" },
								},
							},
						],
					},
				],
			},
		});
	});

	it("should keep a Google family as the fontId when it loaded the regular file", () => {
		const doc = makeDoc(
			{
				t1: makeLegacyText({
					type: "google",
					family: "Noto Sans JP",
					variants: ["100", "regular", "700"],
				}),
			},
			20260925,
		);

		applyMigration(doc, migFontSourceLoader);

		expect(doc.objects.t1).toMatchObject({
			defaultStyle: {
				fontSource: { loaderId: "google", fontId: "Noto Sans JP" },
			},
		});
	});

	it("should carry the loaded weight in the fontId of a Google source without regular", () => {
		const doc = makeDoc(
			{
				t1: makeLegacyText({
					type: "google",
					family: "Inter",
					variants: ["700"],
				}),
			},
			20260925,
		);

		applyMigration(doc, migFontSourceLoader);

		expect(doc.objects.t1).toMatchObject({
			defaultStyle: { fontSource: { loaderId: "google", fontId: "Inter:700" } },
		});
	});
});

describe("migTransformOrigin (20260929)", () => {
	const turned: ElementTransform = {
		x: 30,
		y: -20,
		rotation: 0.7,
		scaleX: 1.5,
		scaleY: 0.8,
	};
	const tilted: ElementTransform = {
		...createIdentityTransform(),
		x: 5,
		rotation: 0.3,
	};

	it("should turn a path around the centre of its bounds", () => {
		const doc = makeDoc(
			{ p: squareAt("p", { x: 100, y: 40 }, turned) },
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "p", corners(100, 40), (p) =>
			legacyPlace(p, turned, { x: 100, y: 40 }),
		);
	});

	it("should turn an image around its rect centre", () => {
		const doc = makeDoc(
			{ i: makeImage("i", { x: 60, y: -30, width: 80, height: 40 }, turned) },
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"i",
			[
				{ x: 20, y: -50 },
				{ x: 100, y: -50 },
				{ x: 100, y: -10 },
				{ x: 20, y: -10 },
			],
			(p) => legacyPlace(p, turned, { x: 60, y: -30 }),
		);
	});

	it("should turn a free-transformed image around its rect centre, not its corners", () => {
		const corners: ImageObject["corners"] = [
			[0, 0],
			[100, 10],
			[90, -60],
			[-10, -50],
		];
		const doc = makeDoc(
			{
				i: {
					...makeImage("i", { x: 40, y: -20, width: 80, height: 40 }, turned),
					corners,
				},
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"i",
			corners.map(([x, y]) => ({ x, y })),
			(p) => legacyPlace(p, turned, { x: 40, y: -20 }),
		);
	});

	it("should turn a custom element around its rect centre", () => {
		const reference: CustomElement = {
			type: "custom",
			customType: "example/chart",
			data: {},
			id: "r",
			x: 10,
			y: 10,
			width: 200,
			height: 100,
			opacity: 1,
			blendMode: "normal",
			transform: turned,
		};
		const doc = makeDoc({ r: reference }, 20260928);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"r",
			[
				{ x: -90, y: -40 },
				{ x: 110, y: 60 },
			],
			(p) => legacyPlace(p, turned, { x: 10, y: 10 }),
		);
	});

	it("should turn a text around the centre of its measured layout", () => {
		const text = {
			...createTestTextElement("Hello", { id: "t", x: 20, y: 30 }),
			transform: turned,
		};
		const measured = {
			minX: 20,
			minY: -10,
			maxX: 220,
			maxY: 50,
			width: 200,
			height: 60,
		};
		const doc = makeDoc({ t: text }, 20260928);

		applyMigration(doc, migTransformOrigin, {
			textLayoutBounds: new Map([["t", measured]]),
		});

		expectPlacedLikeLegacy(
			doc,
			"t",
			[
				{ x: 20, y: -10 },
				{ x: 220, y: 50 },
			],
			(p) => legacyPlace(p, turned, { x: 120, y: 20 }),
		);
	});

	it("should turn a text around the centre of its estimate when it was not measured", () => {
		const text = {
			...createTestTextElement("Hello", { id: "t", x: 20, y: 30 }),
			transform: turned,
		};
		const doc = makeDoc({ t: text }, 20260928);
		const pivot = centreOf(calculateLocalElementBounds(text));

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"t",
			[
				{ x: 20, y: 30 },
				{ x: 80, y: 10 },
			],
			(p) => legacyPlace(p, turned, pivot),
		);
	});

	it("should turn a path-bound text around its estimate even when it was measured", () => {
		const text: TextElement = {
			...createTestTextElement("Hello", {
				id: "t",
				x: 20,
				y: 30,
				axisBinding: {
					mode: "onPath",
					pathObjectId: "axis",
					startOffset: 0,
					alignment: "left",
					offsetDistance: 0,
					orientation: "upright",
				},
			}),
			transform: turned,
		};
		const doc = makeDoc(
			{ t: text, axis: squareAt("axis", { x: 300, y: 300 }) },
			20260928,
		);
		const pivot = centreOf(calculateLocalElementBounds(text));

		applyMigration(doc, migTransformOrigin, {
			textLayoutBounds: new Map([
				[
					"t",
					{
						minX: 250,
						minY: 250,
						maxX: 350,
						maxY: 350,
						width: 100,
						height: 100,
					},
				],
			]),
		});

		expectPlacedLikeLegacy(
			doc,
			"t",
			[
				{ x: 20, y: 30 },
				{ x: 80, y: 10 },
			],
			(p) => legacyPlace(p, turned, pivot),
		);
	});

	it("should keep a turned source of a turned compound path where it was drawn", () => {
		// The source, a 100×20 box turned a quarter, fills x 40..60 and y
		// -50..50 inside the compound, so the compound pivots on (50, 0).
		const quarter = { ...createIdentityTransform(), rotation: Math.PI / 2 };
		const base = {
			...rectPath("base", { x: 50, y: 0 }, 100, 20, []),
			transform: quarter,
		};
		const compound: CompoundPath = {
			type: "compound-path",
			id: "cp",
			sources: [{ id: "base", op: "union" }],
			opacity: 1,
			blendMode: "normal",
			transform: turned,
		};
		const doc = makeDoc({ base, cp: compound }, 20260928);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"base",
			[
				{ x: 0, y: -10 },
				{ x: 100, y: 10 },
			],
			(p) =>
				legacyPlace(legacyPlace(p, quarter, { x: 50, y: 0 }), turned, {
					x: 50,
					y: 0,
				}),
		);
	});

	it("should turn a blend around the centre of its spine", () => {
		const blend: BlendObject = {
			type: "blend",
			id: "b",
			objectIds: ["k1", "k2"],
			spineSourceId: "spine",
			spacing: { type: "steps", count: 3 },
			placementEasing: { type: "linear" },
			appearanceEasing: { type: "linear" },
			opacity: 1,
			blendMode: "normal",
			transform: turned,
		};
		const doc = makeDoc(
			{
				b: blend,
				k1: rectPath("k1", { x: 0, y: 0 }, 40, 40, []),
				k2: rectPath("k2", { x: 200, y: 0 }, 40, 40, []),
				spine: linePath("spine", { x: 0, y: 0 }, { x: 200, y: 0 }),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		for (const key of ["k1", "k2"]) {
			const centre = key === "k1" ? 0 : 200;
			expectPlacedLikeLegacy(
				doc,
				key,
				[
					{ x: centre - 20, y: -20 },
					{ x: centre + 20, y: 20 },
				],
				(p) => legacyPlace(p, turned, { x: 100, y: 0 }),
			);
		}
	});

	it("should turn a repeat around the centre of its sources", () => {
		const repeat: RepeatObject = {
			type: "repeat",
			id: "r",
			sourceIds: ["s"],
			mode: "grid",
			grid: { width: 200, height: 200, spacingX: 10, spacingY: 10 },
			radial: {
				count: 6,
				radius: 100,
				startAngle: 0,
				sweep: Math.PI * 2,
				rotateInstances: true,
			},
			mirror: { axisAngle: 0, offset: 0 },
			opacity: 1,
			blendMode: "normal",
			transform: turned,
		};
		const doc = makeDoc(
			{ r: repeat, s: rectPath("s", { x: 30, y: 10 }, 40, 40, []) },
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "s", corners(30, 10, 20), (p) =>
			legacyPlace(p, turned, { x: 30, y: 10 }),
		);
	});

	it("should turn a mesh and its child each around their own centre", () => {
		const cage = [
			{ x: 0, y: 0 },
			{ x: 100, y: 0 },
			{ x: 100, y: 100 },
			{ x: 0, y: 100 },
		];
		const mesh: MeshArtObject = {
			type: "mesh",
			id: "m",
			childIds: ["c"],
			vertices: cage.map((v) => ({ ...v, src: { ...v }, handles: {} })),
			faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
			opacity: 1,
			blendMode: "normal",
			transform: turned,
		};
		const doc = makeDoc(
			{ m: mesh, c: squareAt("c", { x: 50, y: 50 }, tilted, 20) },
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "c", corners(50, 50, 10), (p) =>
			legacyPlace(legacyPlace(p, tilted, { x: 50, y: 50 }), turned, {
				x: 50,
				y: 50,
			}),
		);
	});

	it("should keep the child of a turned group where the group drew it", () => {
		const doc = makeDoc(
			{
				p: squareAt("p", { x: 100, y: 40 }, tilted),
				g: makeGroup("g", ["p"], turned),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expect(getTransform(doc.objects.g)).toEqual(turned);
		expectPlacedLikeLegacy(doc, "p", corners(100, 40), (p) =>
			legacyPlace(p, composeTransforms(turned, tilted), { x: 100, y: 40 }),
		);
	});

	it("should keep the children of nested turned groups where they were drawn", () => {
		const inner = {
			...createIdentityTransform(),
			x: -30,
			rotation: -0.6,
			scaleX: 0.7,
		};
		const outer = {
			...createIdentityTransform(),
			x: 50,
			y: 10,
			rotation: 0.9,
			scaleY: 1.4,
		};
		const doc = makeDoc(
			{
				p: squareAt("p", { x: 120, y: 0 }, tilted),
				inner: makeGroup("inner", ["p"], inner),
				outer: makeGroup("outer", ["inner"], outer),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "p", corners(120, 0), (p) =>
			legacyPlace(
				p,
				composeTransforms(outer, composeTransforms(inner, tilted)),
				{ x: 120, y: 0 },
			),
		);
	});

	it("should leave a translated group and its child alone", () => {
		const translated = { ...createIdentityTransform(), x: 40, y: -20 };
		const doc = makeDoc(
			{
				p: makeSquarePath("p", 0),
				g: makeGroup("g", ["p"], translated),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expect(getTransform(doc.objects.g)).toEqual(translated);
		expect(getTransform(doc.objects.p)).toEqual(createIdentityTransform());
	});

	it("should keep mask content where a turned owner drew it", () => {
		const doc = makeDoc(
			{
				owner: {
					...makeImage(
						"owner",
						{ x: 60, y: -30, width: 100, height: 100 },
						turned,
					),
					mask: { elementIds: ["m"] },
				},
				m: squareAt("m", { x: 30, y: 30 }, tilted),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "m", corners(30, 30), (p) =>
			legacyPlace(p, composeTransforms(turned, tilted), { x: 30, y: 30 }),
		);
	});

	it("should keep a group inside a mask where the owner drew its child", () => {
		const doc = makeDoc(
			{
				owner: {
					...makeImage(
						"owner",
						{ x: 60, y: -30, width: 100, height: 100 },
						turned,
					),
					mask: { elementIds: ["mg"] },
				},
				mg: makeGroup("mg", ["mp"], tilted),
				mp: squareAt("mp", { x: 30, y: 30 }, tilted),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "mp", corners(30, 30), (p) =>
			legacyPlace(
				p,
				composeTransforms(turned, composeTransforms(tilted, tilted)),
				{ x: 30, y: 30 },
			),
		);
	});

	it("should keep mask content where a nested owner drew it", () => {
		const doc = makeDoc(
			{
				g: makeGroup("g", ["owner"], turned),
				owner: {
					...makeImage(
						"owner",
						{ x: 60, y: -30, width: 100, height: 100 },
						tilted,
					),
					mask: { elementIds: ["m"] },
				},
				m: squareAt("m", { x: 30, y: 30 }, tilted),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(doc, "m", corners(30, 30), (p) =>
			legacyPlace(
				p,
				composeTransforms(turned, composeTransforms(tilted, tilted)),
				{ x: 30, y: 30 },
			),
		);
	});

	it("should place a flattened owner without breaking its mask content", () => {
		const flattened = { ...turned, scaleX: 0 };
		const doc = makeDoc(
			{
				owner: {
					...makeImage(
						"owner",
						{ x: 60, y: -30, width: 100, height: 100 },
						flattened,
					),
					mask: { elementIds: ["m"] },
				},
				m: squareAt("m", { x: 30, y: 30 }, tilted),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		expectPlacedLikeLegacy(
			doc,
			"owner",
			[
				{ x: 10, y: -80 },
				{ x: 110, y: 20 },
			],
			(p) => legacyPlace(p, flattened, { x: 60, y: -30 }),
		);
		const content = getTransform(doc.objects.m);
		expect(Number.isFinite(content.x)).toBe(true);
		expect(Number.isFinite(content.y)).toBe(true);
	});

	it("should write the translations the placement rules give", () => {
		// The values are worked out by hand from the rules in legacyPlacement.ts,
		// so a change in the bounds code cannot quietly move migrated documents.
		const quarter = { ...createIdentityTransform(), rotation: Math.PI / 2 };
		const doc = makeDoc(
			{
				p: squareAt("p", { x: 100, y: 0 }, quarter),
				g: makeGroup("g", ["p"], quarter),
				i: makeImage(
					"i",
					{ x: 40, y: -20, width: 10, height: 10 },
					{ ...quarter, x: 5, y: 5 },
				),
			},
			20260928,
		);

		applyMigration(doc, migTransformOrigin);

		const child = getTransform(doc.objects.p);
		expect(child.x).toBeCloseTo(0);
		expect(child.y).toBeCloseTo(-200);
		expect(child.rotation).toBe(Math.PI / 2);
		expect(getTransform(doc.objects.g)).toEqual(quarter);
		const image = getTransform(doc.objects.i);
		expect(image.x).toBeCloseTo(25);
		expect(image.y).toBeCloseTo(-55);
	});
});

describe("migGuideOnAnyElement (20261112)", () => {
	it("should raise the version and leave the objects as they are", () => {
		const group = {
			id: "g1",
			type: "group",
			isGuide: true,
			childIds: ["p1"],
		};
		const path = makeLegacyPath({ filters: [] });
		const doc = makeDoc({ g1: group, p1: path }, 20261012);
		const before = structuredClone(doc.objects);

		applyMigration(doc, migGuideOnAnyElement);

		expect(doc.schemaVersion).toBe(20261112);
		expect(doc.objects).toEqual(before);
	});
});

describe("migDropFontStyle (20261115)", () => {
	it("moves an italic style into the ital axis and removes fontStyle", () => {
		const text = {
			id: "t1",
			type: "text",
			defaultStyle: {
				fontFamily: "Test",
				fontStyle: "italic",
				fontVariationSettings: { wdth: 80 },
			},
			content: {
				paragraphs: [
					{
						runs: [
							{ text: "a", style: { fontFamily: "Test" } },
							{ text: "b", style: { fontFamily: "Test", fontStyle: "normal" } },
							{
								text: "c",
								style: {
									fontFamily: "Test",
									fontStyle: "italic",
									fontVariationSettings: { ital: 0 },
								},
							},
						],
					},
				],
			},
		};
		const doc = makeDoc({ t1: text }, 20261112);

		applyMigration(doc, migDropFontStyle);

		expect(doc.schemaVersion).toBe(20261115);
		expect(text.defaultStyle).toEqual({
			fontFamily: "Test",
			fontVariationSettings: { wdth: 80, ital: 1 },
		});
		expect(text.content.paragraphs[0].runs.map((run) => run.style)).toEqual([
			{ fontFamily: "Test", fontVariationSettings: { wdth: 80, ital: 1 } },
			{ fontFamily: "Test" },
			{ fontFamily: "Test", fontVariationSettings: { ital: 0 } },
		]);
	});
});

describe("migPathDistanceRange (20261125)", () => {
	// 100 units along y=0.
	const line = [
		{
			start: { x: 0, y: 0 },
			cp1: { x: 33, y: 0 },
			cp2: { x: -33, y: 0 },
			end: { x: 100, y: 0 },
		},
	];
	const migrated = (range: { pathStart?: number; pathEnd?: number }) => {
		const doc = makeDoc(
			{ p1: makeLegacyPath({ segments: line, ...range }) },
			20261122,
		);
		applyMigration(doc, migPathDistanceRange);
		return doc.objects.p1 as Path & { pathStart?: number; pathEnd?: number };
	};

	it("should turn a middle piece's ratios into the lengths before and after it", () => {
		// The piece is the 0.25–0.5 share of a stroke, so the stroke was 400 long.
		const path = migrated({ pathStart: 0.25, pathEnd: 0.5 });

		expect(path.distanceStart).toBeCloseTo(100, 6);
		expect(path.distanceEnd).toBeCloseTo(200, 6);
		expect(path).not.toHaveProperty("pathStart");
		expect(path).not.toHaveProperty("pathEnd");
	});

	it("should leave the stroke's own end without a distance", () => {
		const head = migrated({ pathEnd: 0.5 });
		const tail = migrated({ pathStart: 0.5 });

		expect(head.distanceStart).toBeUndefined();
		expect(head.distanceEnd).toBeCloseTo(100, 6);
		expect(tail.distanceStart).toBeCloseTo(100, 6);
		expect(tail.distanceEnd).toBeUndefined();
	});

	it("should make a path whose range covers no share of the stroke a whole stroke", () => {
		const path = migrated({ pathStart: 0.6, pathEnd: 0.6 });

		expect(path.distanceStart).toBeUndefined();
		expect(path.distanceEnd).toBeUndefined();
		expect(path).not.toHaveProperty("pathStart");
		expect(path).not.toHaveProperty("pathEnd");
	});

	it("should make a path whose range is not a number a whole stroke", () => {
		const path = migrated({ pathStart: Number.NaN, pathEnd: 0.5 });

		expect(path.distanceStart).toBeUndefined();
		expect(path.distanceEnd).toBeUndefined();
	});

	it("should leave a path that was never cut untouched", () => {
		const path = migrated({});

		expect(path.distanceStart).toBeUndefined();
		expect(path.distanceEnd).toBeUndefined();
	});
});

describe("migLayerTree (20261210)", () => {
	const legacyLayer = (id: string, extra: Record<string, unknown> = {}) => ({
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		elementIds: [],
		...extra,
	});
	const migrated = (layers: Record<string, unknown>[]) => {
		const doc = {
			...makeDoc({}, 20261125),
			layerNodes: layers,
			layerTree: undefined,
		} as unknown as Document;
		applyMigration(doc, migLayerTree);
		return doc;
	};

	it("should mark every layer stored before folders as a layer", () => {
		const doc = migrated([legacyLayer("layer-1")]);

		expect(doc.layerNodes).toEqual({
			"layer-1": { ...legacyLayer("layer-1"), type: "layer" },
		});
	});

	it("should write the order of the stored layers as the tree", () => {
		const doc = migrated([legacyLayer("bottom"), legacyLayer("top")]);

		expect(doc.layerTree).toEqual([{ id: "bottom" }, { id: "top" }]);
	});

	it("should leave layers already keyed by id as they are", () => {
		const doc = makeDoc({}, 20261125);
		doc.layerNodes = {
			kept: { ...legacyLayer("kept"), type: "layer" },
		};
		doc.layerTree = [{ id: "kept" }];

		applyMigration(doc, migLayerTree);

		expect(Object.keys(doc.layerNodes)).toEqual(["kept"]);
		expect(doc.layerTree).toEqual([{ id: "kept" }]);
	});
});

describe("migCornerRadiusArc (20261012)", () => {
	it("turns a stored edge distance into the radius of the arc", () => {
		// The path turns 120° at the vertex, so the arc's radius is d / tan(60°)
		const path = makeCornerPath((120 * Math.PI) / 180, 30);
		applyMigration(makeDoc({ p1: path }, 20261011), migCornerRadiusArc);

		expect(path.segments[0].cornerRadius).toBeCloseTo(
			30 / Math.tan(Math.PI / 3),
			6,
		);
	});

	it("keeps the rounding starting where it did", () => {
		const path = makeCornerPath((144 * Math.PI) / 180, 30);
		applyMigration(makeDoc({ p1: path }, 20261011), migCornerRadiusArc);

		const fillet = applyCornerRadius(path.segments)[1];
		expect(Math.hypot(fillet.start!.x, fillet.start!.y)).toBeCloseTo(30, 4);
	});

	it("keeps a right angle's value", () => {
		const path = makeCornerPath(Math.PI / 2, 30);
		applyMigration(makeDoc({ p1: path }, 20261011), migCornerRadiusArc);

		expect(path.segments[0].cornerRadius).toBeCloseTo(30, 6);
	});

	it("leaves the open end of a path untouched", () => {
		const path = makeCornerPath((120 * Math.PI) / 180, 30);
		path.segments[1].cornerRadius = 30;
		applyMigration(makeDoc({ p1: path }, 20261011), migCornerRadiusArc);

		expect(path.segments[1].cornerRadius).toBe(30);
	});
});

describe("20261213_mig_document_resources", () => {
	it("should migrate Document.files to Document.resources and rename fileUid references across objects, brushes, scenes3d, and proof profiles", () => {
		const doc = makeDoc(
			{
				img1: {
					id: "img1",
					type: "image",
					fileUid: "file-embedded",
					x: 0,
					y: 0,
					width: 100,
					height: 100,
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
				},
				path1: {
					id: "path1",
					type: "path",
					segments: [],
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
					filters: [
						{
							uid: "stroke-1",
							processor: "stroke",
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: "1",
								params: {
									brushSettings: {
										version: 2,
										engine: "dab",
										strokeOpacity: 1,
										paintMode: "buildup",
										properties: { size: { base: 10 } },
										tip: {
											kind: "image",
											sources: [
												{ kind: "file", fileUid: "file-brush" },
												{ kind: "def", defId: "def-1" },
											],
											startSource: { kind: "file", fileUid: "file-start" },
											selection: "random",
											angleMode: "fixed",
										},
										grain: {
											source: { kind: "file", fileUid: "file-grain" },
											scale: 1,
											mode: "multiply",
											randomOffsetPerStroke: false,
										},
										randomSeed: 0,
									},
								},
							},
						},
					],
				},
			},
			20261210,
		);
		const legacyDoc = doc as unknown as Record<string, unknown>;
		delete legacyDoc.resources;
		legacyDoc.files = [
			{
				uid: "file-embedded",
				name: "photo.png",
				type: "image/png",
				hash: "hash-photo",
				bin: new Uint8Array([1, 2, 3]),
			},
			{
				uid: "file-linked",
				name: "ref.png",
				type: "image/png",
				hash: "hash-ref",
				bin: new Uint8Array([4, 5, 6]),
				sourcePath: "assets/ref.png",
			},
		];
		doc.brushPresets = [
			{
				uid: "preset-1",
				name: "Ribbon",
				settings: {
					version: 2,
					engine: "ribbon",
					strokeOpacity: 1,
					paintMode: "buildup",
					properties: { size: { base: 12 } },
					ribbon: {
						source: { kind: "file", fileUid: "file-ribbon" },
						uvMode: "repeat",
						tileScale: 1,
						tileSpacing: 0,
					},
					randomSeed: 0,
				} as unknown as BrushSettings,
			},
		];
		doc.appearancePresets = [
			{
				uid: "ap-1",
				name: "Textured",
				filters: [
					{
						uid: "f-ap",
						processor: "stroke",
						opacity: 1,
						blendMode: "normal",
						paramData: {
							version: "1",
							params: {
								brushSettings: {
									tipSource: { kind: "file", fileUid: "file-ap" },
								},
							},
						},
					},
				],
			},
		];
		doc.colorProfile = {
			workingSpace: "display-p3",
			proofProfile: {
				kind: "embedded",
				fileUid: "file-icc",
			} as unknown as NonNullable<Document["colorProfile"]>["proofProfile"],
		};

		applyMigration(doc, migDocumentResources);

		expect("files" in doc).toBe(false);
		expect(doc.resources).toEqual({
			"file-embedded": {
				uid: "file-embedded",
				type: "file",
				name: "photo.png",
				mimeType: "image/png",
				hash: "hash-photo",
				bin: new Uint8Array([1, 2, 3]),
			},
			"file-linked": {
				uid: "file-linked",
				type: "linked",
				name: "ref.png",
				mimeType: "image/png",
				hash: "hash-ref",
				bin: new Uint8Array([4, 5, 6]),
				sourcePath: "assets/ref.png",
			},
		});

		const img1 = doc.objects.img1 as ImageObject & { fileUid?: unknown };
		expect(img1.resourceUid).toBe("file-embedded");
		expect("fileUid" in img1).toBe(false);

		const strokeBs = (doc.objects.path1 as Path).filters?.[0];
		const params = (strokeBs as StrokeAppearance | undefined)?.paramData.params
			.brushSettings;
		if (params?.tip?.kind !== "image") throw new Error("expected image tip");
		expect(params.tip.sources).toEqual([
			{ kind: "file", resourceUid: "file-brush" },
			{ kind: "def", defId: "def-1" },
		]);
		expect(params.tip.startSource).toEqual({
			kind: "file",
			resourceUid: "file-start",
		});
		expect(params.grain?.source).toEqual({
			kind: "file",
			resourceUid: "file-grain",
		});

		expect(doc.brushPresets[0]?.settings.ribbon?.source).toEqual({
			kind: "file",
			resourceUid: "file-ribbon",
		});
		const apSource = (
			doc.appearancePresets?.[0]?.filters[0] as Filter | undefined
		)?.paramData.params as { brushSettings?: { tipSource?: unknown } };
		expect(apSource.brushSettings?.tipSource).toEqual({
			kind: "file",
			resourceUid: "file-ap",
		});

		expect(doc.colorProfile?.proofProfile).toEqual({
			kind: "embedded",
			resourceUid: "file-icc",
		});
		expect(Object.getPrototypeOf(doc.resources)).toBeNull();
	});

	it("should normalize Document ID-keyed maps to null-prototype objects in applyMigrations", () => {
		const doc = makeDoc({ p1: makeLegacyPath() }, 20261210);
		doc.defs = {};
		doc.customElementSharedData = {};

		applyMigrations(doc);

		expect(Object.getPrototypeOf(doc.objects)).toBeNull();
		expect(Object.getPrototypeOf(doc.layerNodes)).toBeNull();
		expect(Object.getPrototypeOf(doc.resources)).toBeNull();
		expect(Object.getPrototypeOf(doc.defs)).toBeNull();
		expect(Object.getPrototypeOf(doc.customElementSharedData)).toBeNull();
	});

	it("should drop malformed external resource entries instead of falling through to zero-byte embedded files", () => {
		const doc = makeDoc({}, 20261210) as Document & { files?: unknown[] };
		doc.files = [
			{ uid: "missing-provider", type: "external", name: "Broken" },
			{
				uid: "",
				type: "external",
				name: "EmptyUid",
				providerId: "polka:video",
			},
		];

		applyMigration(doc, migDocumentResources);

		expect(Object.keys(doc.resources)).toEqual([]);
	});
});

interface Point {
	x: number;
	y: number;
}

/** The corners of a `2·half` square centred on (cx, cy). */
function corners(cx: number, cy: number, half = 50): Point[] {
	return [
		{ x: cx - half, y: cy - half },
		{ x: cx + half, y: cy - half },
		{ x: cx + half, y: cy + half },
		{ x: cx - half, y: cy + half },
	];
}

function centreOf(bounds: {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}): Point {
	return {
		x: (bounds.minX + bounds.maxX) / 2,
		y: (bounds.minY + bounds.maxY) / 2,
	};
}

/**
 * Check that the element's local `points` land where `legacy` drew them,
 * placed through every ancestor under the current rule.
 */
function expectPlacedLikeLegacy(
	doc: Document,
	id: string,
	points: Point[],
	legacy: (point: Point) => Point,
): void {
	const elementsMap = new Map(Object.entries(doc.objects));
	const parentOf = new Map<string, string>();
	for (const element of elementsMap.values()) {
		for (const childId of [
			...(getContainerChildIds(element) ?? []),
			...(element.mask?.elementIds ?? []),
		]) {
			parentOf.set(childId, element.id);
		}
	}
	const placement = composeAncestorTransform(
		doc.objects[id],
		elementsMap,
		parentOf,
	);
	for (const point of points) {
		const before = legacy(point);
		const after = applyTransformToPoint(point.x, point.y, placement);
		expect(after.x).toBeCloseTo(before.x);
		expect(after.y).toBeCloseTo(before.y);
	}
}

/** A closed square of side `2·half` centred on `centre` in its own space. */
function squareAt(
	id: string,
	centre: Point,
	transform: ElementTransform = createIdentityTransform(),
	half = 50,
): Path {
	return { ...rectPath(id, centre, half * 2, half * 2, []), transform };
}

/** An open straight path from `from` to `to`. */
function linePath(id: string, from: Point, to: Point): Path {
	const line = rectPath(id, from, 0, 0, []);
	return {
		...line,
		segments: [{ ...line.segments[0], start: from, end: to, isMoved: true }],
	};
}

function makeImage(
	id: string,
	rect: { x: number; y: number; width: number; height: number },
	transform: ElementTransform,
): ImageObject {
	return {
		type: "image",
		id,
		resourceUid: "file",
		...rect,
		opacity: 1,
		blendMode: "normal",
		transform,
	};
}

/** A closed 100×100 square centered on the origin, moved right by `x`. */
function makeSquarePath(id: string, x: number): Path {
	const corners = [
		{ x: 50, y: -50 },
		{ x: 50, y: 50 },
		{ x: -50, y: 50 },
		{ x: -50, y: -50 },
	];
	return {
		type: "path",
		id,
		segments: corners.map((end, i) => ({
			...(i === 0 ? { start: { x: -50, y: -50 } } : {}),
			cp1: { x: 0, y: 0 },
			cp2: { x: 0, y: 0 },
			end,
			isMoved: i === 0,
			...(i === corners.length - 1 ? { isClosed: true } : {}),
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
		})),
		opacity: 1,
		blendMode: "normal",
		transform: { ...createIdentityTransform(), x },
	};
}

function makeLegacyBlend(overrides: Record<string, unknown> = {}) {
	return {
		id: "b1",
		type: "blend" as const,
		opacity: 1,
		blendMode: "normal" as const,
		transform: IDENTITY_TRANSFORM,
		objectIds: ["p1", "p2"],
		spacing: { type: "steps", count: 3 },
		...overrides,
	};
}

function legacyBackdropFilter(processor: string, applyToBackdrop: boolean) {
	return {
		uid: `f-${processor}`,
		processor,
		opacity: 1,
		blendMode: "normal" as const,
		paramData: { version: "1", params: { blockWidth: 8, applyToBackdrop } },
	};
}

function makeLegacyText(
	defaultSource: Record<string, unknown>,
	runSources: Record<string, unknown>[] = [],
) {
	return {
		id: "t1",
		type: "text" as const,
		opacity: 1,
		blendMode: "normal" as const,
		defaultStyle: { fontFamily: "Test", fontSource: defaultSource },
		content: {
			paragraphs: [
				{
					runs: runSources.map((fontSource) => ({
						text: "a",
						style: { fontFamily: "Test", fontSource },
					})),
				},
			],
		},
	};
}

function makeGroup(
	id: string,
	childIds: string[],
	transform: ElementTransform,
): Group {
	return {
		type: "group",
		id,
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform,
	};
}

/**
 * An open two-line path through a vertex at the origin, turning `turnAngle`
 * radians there, with `cornerRadius` stored on that vertex.
 */
function makeCornerPath(turnAngle: number, cornerRadius: number): Path {
	const line = (start: Point | undefined, from: Point, end: Point) => ({
		...(start ? { start } : {}),
		cp1: { x: (end.x - from.x) / 3, y: (end.y - from.y) / 3 },
		cp2: { x: (from.x - end.x) / 3, y: (from.y - end.y) / 3 },
		end,
		isMoved: start != null,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
	});
	const from = { x: -100, y: 0 };
	const vertex = { x: 0, y: 0 };
	const to = {
		x: 100 * Math.cos(turnAngle),
		y: 100 * Math.sin(turnAngle),
	};
	return {
		type: "path",
		id: "p1",
		segments: [
			{ ...line(from, from, vertex), cornerRadius },
			line(undefined, vertex, to),
		],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

describe("migScene3DCustomElement (20261230)", () => {
	const camera = {
		projection: "perspective",
		position: [0, 0, 5],
		target: [0, 0, 0],
		fovDeg: 45,
	};
	const legacyScene = (type = "scene3d", overrides = {}) => ({
		id: "s1",
		type,
		sceneId: "scene",
		camera,
		displayMode: "flat",
		x: 10,
		y: 10,
		width: 200,
		height: 100,
		transform: { ...IDENTITY_TRANSFORM, rotation: 0.5 },
		...overrides,
	});
	const nodeTransform = {
		position: [0, 0, 0],
		rotation: [0, 0, 0, 1],
		scale: [1, 1, 1],
	};
	const withScenes = (doc: Document): DocumentWithLegacyScenes3D =>
		Object.assign(doc, {
			scenes3d: {
				scene: {
					id: "scene",
					name: "Room",
					nodes: [
						{ id: "box", kind: "primitive", transform: nodeTransform },
						{
							id: "a",
							kind: "figure",
							fileUid: "vrm",
							transform: nodeTransform,
						},
						{
							id: "b",
							kind: "mesh",
							resourceUid: "glb",
							transform: nodeTransform,
						},
					],
				},
			},
		});

	it("should turn a 3D scene and what it shows into custom data", () => {
		const doc = withScenes(makeDoc({ s1: legacyScene() }, 20261213));

		applyMigration(doc, migScene3DCustomElement);

		expect(doc.objects.s1).toEqual({
			id: "s1",
			type: "custom",
			customType: "paplico/scene3d",
			sharedDataId: "scene",
			data: { camera, displayMode: "flat" },
			excludeFromExport: true,
			x: 10,
			y: 10,
			width: 200,
			height: 100,
			transform: { ...IDENTITY_TRANSFORM, rotation: 0.5 },
		});
		expect("scenes3d" in doc).toBe(false);
		expect(doc.customElementSharedData?.scene).toEqual({
			id: "scene",
			customType: "paplico/scene3d",
			name: "Room",
			data: {
				nodes: [
					{ id: "box", kind: "primitive", transform: nodeTransform },
					{
						id: "a",
						kind: "figure",
						resourceUid: "vrm",
						transform: nodeTransform,
					},
					{
						id: "b",
						kind: "mesh",
						resourceUid: "glb",
						transform: nodeTransform,
					},
				],
			},
			resourceUids: ["vrm", "glb"],
		});
	});

	it("should keep a scene in exports that showed it before", () => {
		const doc = makeDoc(
			{ s1: legacyScene("scene3d", { includeInExport: true }) },
			20261213,
		);

		applyMigration(doc, migScene3DCustomElement);

		expect(doc.objects.s1).not.toHaveProperty("excludeFromExport");
		expect(doc.objects.s1).not.toHaveProperty("includeInExport");
	});

	it("should convert the element before the migrations that measure it run", () => {
		const stored = makeDoc(
			{ s1: legacyScene("reference3d") },
			migTransformOrigin.version - 1,
		);

		applyMigrations(stored);

		// The transform origin migration turns the scene around its rect centre,
		// which it can only find on an element it knows the type of.
		expect(stored.objects.s1.type).toBe("custom");
		expect(stored.objects.s1.transform).not.toEqual(legacyScene().transform);
	});
});

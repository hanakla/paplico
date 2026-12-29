import type * as Y from "yjs";
import type { RenderingIntent } from "../color/types";
import { createIdentityTransform } from "../document/factory";
import { resolveLayerTree } from "../document/layerTree";
import { DEFAULT_LENGTH_UNIT, isLengthUnit } from "../document/units";
import {
	type DocumentWithLegacyScenes3D,
	distanceRangeFromLegacy,
	LEGACY_FILES_KEY,
	LEGACY_PATH_RANGE_KEYS,
	LEGACY_SCENES3D_KEYS,
	type LegacyScene3DDef,
	type LegacyScene3DElement,
	normalizeBrushSettingsResourceUids,
	normalizeFiltersResourceUids,
	normalizeLegacyResourceEntry,
	normalizeProofProfileResourceUid,
} from "../io/legacyStorage";
import {
	type AnyArtObject,
	type AppearancePreset,
	type Artboard,
	type BlendMode,
	type BlendObject,
	type BrushPreset,
	type ColorProfileSettings,
	type CompositionMode,
	type CompoundPath,
	type CubicBezierSegment,
	type CustomElement,
	type CustomElementSharedData,
	type DefEntry,
	type DefKind,
	type Document,
	type DocumentResource,
	type ElementTransform,
	type Filter,
	type Group,
	type ImageObject,
	isBleedMargins,
	isTransientLayerKind,
	type LayerNode,
	type LayerTreeNode,
	type MeshArtObject,
	normalizeAppearanceFields,
	type ObjectMask,
	type Path,
	type RepeatObject,
	type TextElement,
} from "../schema";
import { createNullProtoRecord, safeJSONParse } from "../utils/lang";
import { decodeSegments, decodeStrokeWidths } from "./pathFieldCodec";

/** Serializable representation of `DocumentResource` in Yjs storage. */
export type SerializedResource =
	| {
			uid: string;
			type: "file";
			name: string;
			mimeType: string;
			hash: string;
			bin: Uint8Array | number[];
	  }
	| {
			uid: string;
			type: "external";
			name: string;
			providerId: string;
			dataJson: string;
	  };

type SerializedResourceEntry =
	| SerializedResource
	| {
			/** Legacy pre-20261213 entry stored in `ydoc.getMap("files")`. */
			uid: string;
			name: string;
			type: string;
			mimeType?: undefined;
			hash: string;
			bin: Uint8Array | number[];
	  };

/** Prefix of the Y.Map keys that hold the top-level keys of the `data` of a
 *  custom element and of `CustomElementSharedData`. */
export const CUSTOM_ELEMENT_DATA_KEY_PREFIX = "data.";

/**
 * Convert a Y.Map<unknown> to an AnyArtObject, deserializing by its `type`.
 *
 * `segments` and `strokeWidths` are decoded through pathFieldCodec; the other
 * complex fields (childIds, sources, filters, content, defaultStyle, layout,
 * axisBinding, flow, …) are parsed from JSON strings.
 */
export function yMapToObject(yMap: Y.Map<unknown>): AnyArtObject {
	const type = yMap.get("type") as string;

	const base = {
		id: yMap.get("id") as string,
		opacity: (yMap.get("opacity") as number) ?? 1,
		blendMode: (yMap.get("blendMode") as BlendMode | undefined) ?? "normal",
		compositionMode: yMap.get("compositionMode") as CompositionMode | undefined,
		visible: yMap.get("visible") as boolean | undefined,
		locked: yMap.get("locked") as boolean | undefined,
		isGuide: yMap.get("isGuide") as boolean | undefined,
		filters: yMap.has("filters")
			? normalizeFiltersResourceUids(
					normalizeAppearanceFields(
						JSON.parse(yMap.get("filters") as string),
					) as Filter[],
				)
			: undefined,
		transform: (yMap.has("transform")
			? JSON.parse(yMap.get("transform") as string)
			: createIdentityTransform()) as ElementTransform,
		mask: yMap.has("mask")
			? (JSON.parse(yMap.get("mask") as string) as ObjectMask)
			: undefined,
	};

	switch (type) {
		case "path": {
			const segments = decodeSegments(yMap.get("segments"));
			return {
				...base,
				type: "path",
				segments,
				strokeWidths: yMap.has("strokeWidths")
					? decodeStrokeWidths(yMap.get("strokeWidths"))
					: undefined,
				strokeWidthsBaked: yMap.get("strokeWidthsBaked") as boolean | undefined,
				strokeErasure: yMap.has("strokeErasure")
					? JSON.parse(yMap.get("strokeErasure") as string)
					: undefined,
				...storedDistanceRange(yMap, segments),
			} satisfies Path;
		}

		case "group":
			return {
				...base,
				type: "group",
				childIds: JSON.parse(yMap.get("childIds") as string),
				name: yMap.get("name") as string | undefined,
				collapsed: yMap.get("collapsed") as boolean | undefined,
				clipPathId: yMap.get("clipPathId") as string | null | undefined,
				isolated: yMap.get("isolated") as boolean | undefined,
			} satisfies Group;

		case "image":
			return {
				...base,
				type: "image",
				resourceUid: (yMap.get("resourceUid") ?? yMap.get("fileUid")) as string,
				x: yMap.get("x") as number,
				y: yMap.get("y") as number,
				width: yMap.get("width") as number,
				height: yMap.get("height") as number,
				corners: yMap.has("corners")
					? JSON.parse(yMap.get("corners") as string)
					: undefined,
				cornerRadius: yMap.has("cornerRadius")
					? JSON.parse(yMap.get("cornerRadius") as string)
					: undefined,
				cornerSuperellipseN: yMap.has("cornerSuperellipseN")
					? JSON.parse(yMap.get("cornerSuperellipseN") as string)
					: undefined,
			} satisfies ImageObject;

		case "compound-path":
			return {
				...base,
				type: "compound-path",
				sources: JSON.parse(yMap.get("sources") as string),
			} satisfies CompoundPath;

		case "text":
			return {
				...base,
				type: "text",
				x: yMap.get("x") as number,
				y: yMap.get("y") as number,
				content: JSON.parse(yMap.get("content") as string),
				defaultStyle: JSON.parse(yMap.get("defaultStyle") as string),
				layout: JSON.parse(yMap.get("layout") as string),
				axisBinding: yMap.has("axisBinding")
					? JSON.parse(yMap.get("axisBinding") as string)
					: undefined,
				flow: yMap.has("flow")
					? JSON.parse(yMap.get("flow") as string)
					: undefined,
				clipPathId: yMap.get("clipPathId") as string | null | undefined,
			} satisfies TextElement;

		case "mesh":
			return {
				...base,
				type: "mesh",
				name: yMap.get("name") as string | undefined,
				childIds: JSON.parse(yMap.get("childIds") as string),
				vertices: JSON.parse(yMap.get("vertices") as string),
				faces: JSON.parse(yMap.get("faces") as string),
				outlineOnRelease: yMap.get("outlineOnRelease") as boolean | undefined,
			} satisfies MeshArtObject;

		case "blend": {
			const renderOrderRaw = yMap.get("renderOrder") as string | undefined;
			return {
				...base,
				type: "blend",
				objectIds: JSON.parse(yMap.get("objectIds") as string),
				renderOrder: renderOrderRaw ? JSON.parse(renderOrderRaw) : undefined,
				spacing: JSON.parse(yMap.get("spacing") as string),
				placementEasing: JSON.parse(yMap.get("placementEasing") as string),
				appearanceEasing: JSON.parse(yMap.get("appearanceEasing") as string),
				spineSourceId: yMap.get("spineSourceId") as string | undefined,
				tiltToSpine: yMap.get("tiltToSpine") as boolean | undefined,
			} satisfies BlendObject;
		}

		// A room or a timelapse recorded before 3D scenes became custom elements.
		// A migration turns it into one.
		case "reference3d":
		case "scene3d":
			return {
				...base,
				type,
				sceneId: yMap.get("sceneId") as string,
				x: yMap.get("x") as number,
				y: yMap.get("y") as number,
				width: yMap.get("width") as number,
				height: yMap.get("height") as number,
				displayMode: yMap.get("displayMode") as string,
				camera: JSON.parse(yMap.get("camera") as string),
				lineart: yMap.has("lineart")
					? JSON.parse(yMap.get("lineart") as string)
					: undefined,
				lightDir: yMap.has("lightDir")
					? JSON.parse(yMap.get("lightDir") as string)
					: undefined,
				includeInExport: yMap.get("includeInExport") as boolean | undefined,
			} satisfies LegacyScene3DElement as unknown as AnyArtObject;

		case "custom":
			return {
				...base,
				type: "custom",
				customType: yMap.get("customType") as string,
				x: yMap.get("x") as number,
				y: yMap.get("y") as number,
				width: yMap.get("width") as number,
				height: yMap.get("height") as number,
				data: readCustomElementData(yMap),
				resourceUids: yMap.has("resourceUids")
					? JSON.parse(yMap.get("resourceUids") as string)
					: undefined,
				sharedDataId: yMap.get("sharedDataId") as string | undefined,
				excludeFromExport: yMap.get("excludeFromExport") as boolean | undefined,
			} satisfies CustomElement;

		case "repeat":
			return {
				...base,
				type: "repeat",
				sourceIds: JSON.parse(yMap.get("sourceIds") as string),
				mode: yMap.get("mode") as RepeatObject["mode"],
				grid: JSON.parse(yMap.get("grid") as string),
				radial: JSON.parse(yMap.get("radial") as string),
				mirror: JSON.parse(yMap.get("mirror") as string),
			} satisfies RepeatObject;

		default:
			throw new Error(`Unknown element type: ${type}`);
	}
}

/** Read the data of a custom element, or data that custom elements share. */
function readCustomElementData(yMap: Y.Map<unknown>): CustomElement["data"] {
	return Object.fromEntries(
		[...yMap.entries()]
			.filter(([key]) => key.startsWith(CUSTOM_ELEMENT_DATA_KEY_PREFIX))
			.map(([key, json]) => [
				key.slice(CUSTOM_ELEMENT_DATA_KEY_PREFIX.length),
				JSON.parse(json as string),
			]),
	);
}

/**
 * Y.Doc から Document オブジェクトを抽出する。
 * YjsProvider.syncYjsToValtio() と TimelapsePlayer の両方で使用される共有ユーティリティ。
 *
 * 正規化データモデル:
 *   objects: Y.Map<Y.Map<unknown>>  -- 全 ArtObject を ID でフラットに格納
 *   layers[i].elementIds: Y.Array<string>  -- ID 参照のみ
 *
 * viewport はデフォルト値を返す（呼び出し元がローカル値で上書きする想定）。
 *
 * @param options.skipUnreadableObjects Leave out objects that fail to decode
 *   instead of throwing. A replayed update stream can carry objects that were
 *   never whole in the live document.
 * @param options.sourcePaths LinkedFile.sourcePath by resource uid. The Y.Doc
 *   does not hold them.
 *
 * Returns `Omit<Document, "timelapse">` because timelapse history is owned by
 * `TimelapseRecorder` rather than stored in Yjs (and keeping it off the synced
 * Valtio store prevents in-place proxying from breaking worker `postMessage`).
 */
export function extractDocumentFromYDoc(
	ydoc: Y.Doc,
	{
		skipUnreadableObjects = false,
		sourcePaths,
	}: {
		skipUnreadableObjects?: boolean;
		sourcePaths?: ReadonlyMap<string, string>;
	} = {},
): Omit<DocumentWithLegacyScenes3D, "timelapse"> {
	const yObjects = ydoc.getMap<Y.Map<unknown>>("objects");
	const yMeta = ydoc.getMap("meta");
	const yArtboards = ydoc.getArray<Artboard>("artboards");
	const yLegacyFiles = ydoc.getMap<SerializedResourceEntry>(LEGACY_FILES_KEY);
	const yResources = ydoc.getMap<SerializedResourceEntry>("resources");
	const yBrushPresets = ydoc.getMap<Y.Map<unknown>>("brushPresets");
	const yAppearancePresets = ydoc.getMap<Y.Map<unknown>>("appearancePresets");
	const yDefs = ydoc.getMap<Y.Map<unknown>>("defs");
	const yCustomElementSharedData = ydoc.getMap<Y.Map<unknown>>(
		"customElementSharedData",
	);

	// objects: Y.Map<Y.Map<unknown>> → Record<string, AnyArtObject>
	const objects = createNullProtoRecord<AnyArtObject>();
	for (const [id, yMap] of yObjects.entries()) {
		try {
			objects[id] = yMapToObject(yMap as Y.Map<unknown>);
		} catch (error) {
			if (!skipUnreadableObjects) throw error;
		}
	}

	const { layerNodes, layerTree } = extractLayersFromYDoc(ydoc);

	// artboards
	const artboards: Artboard[] = yArtboards.toArray();

	// resources: legacy `files` + `resources` Y.Maps → Record<string, DocumentResource>
	const resources = createNullProtoRecord<DocumentResource>();
	for (const [uid, serialized] of [
		...yLegacyFiles.entries(),
		...yResources.entries(),
	]) {
		if (serialized == null || typeof serialized !== "object") continue;
		if (serialized.type !== "external" && !("bin" in serialized)) continue;
		const normalized = normalizeLegacyResourceEntry(
			serialized,
			uid,
			sourcePaths?.get(uid) ?? "",
			{ allowDirectData: false },
		);
		if (normalized) {
			resources[normalized.uid] = normalized;
		}
	}

	// brushPresets: Y.Map<Y.Map<unknown>> → BrushPreset[]
	const brushPresets: BrushPreset[] = [];
	for (const [_uid, yPreset] of yBrushPresets.entries()) {
		const rawSettings = yPreset.get("settings");
		const parsedSettings =
			typeof rawSettings === "string" ? JSON.parse(rawSettings) : rawSettings;
		brushPresets.push({
			uid: String(yPreset.get("uid")),
			name: String(yPreset.get("name")),
			settings: normalizeBrushSettingsResourceUids(parsedSettings),
		});
	}

	// appearancePresets: Y.Map<Y.Map<unknown>> → AppearancePreset[]
	const appearancePresets: AppearancePreset[] = [];
	for (const [_uid, yPreset] of yAppearancePresets.entries()) {
		const preset = yMapToAppearancePreset(yPreset);
		if (preset) appearancePresets.push(preset);
	}

	// defs: Y.Map<Y.Map<unknown>> → Record<string, DefEntry>
	const defs = createNullProtoRecord<DefEntry>();
	for (const [defId, yDef] of yDefs.entries()) {
		const entry = yMapToDefEntry(yDef);
		if (entry) defs[defId] = entry;
	}

	// customElementSharedData: Y.Map<Y.Map<unknown>> → Record<string, CustomElementSharedData>
	const customElementSharedData =
		createNullProtoRecord<CustomElementSharedData>();
	for (const [id, yShared] of yCustomElementSharedData.entries()) {
		const shared = yMapToCustomElementSharedData(id, yShared);
		if (shared) customElementSharedData[id] = shared;
	}
	const scenes3d = readLegacyScenes3D(ydoc);

	const hdr = yMeta.has("hdr")
		? (() => {
				const parsed = safeJSONParse(String(yMeta.get("hdr") ?? ""));
				if (!parsed.ok) return { enabled: false, exposure: 0 };
				return {
					enabled:
						typeof parsed.result.enabled === "boolean"
							? parsed.result.enabled
							: false,
					exposure:
						typeof parsed.result.exposure === "number" &&
						Number.isFinite(parsed.result.exposure)
							? parsed.result.exposure
							: 0,
				};
			})()
		: { enabled: false, exposure: 0 };

	const colorProfile: ColorProfileSettings | undefined = yMeta.has(
		"colorProfile",
	)
		? (() => {
				const parsed = safeJSONParse(String(yMeta.get("colorProfile") ?? ""));
				if (!parsed.ok) return undefined;
				const { workingSpace, proofProfile, proofIntent } =
					parsed.result as ColorProfileSettings;
				if (workingSpace !== "srgb" && workingSpace !== "display-p3")
					return undefined;
				const normalizedProof = normalizeProofProfileResourceUid(proofProfile);
				return {
					workingSpace,
					...(normalizedProof ? { proofProfile: normalizedProof } : {}),
					...(isValidProofIntent(proofIntent) ? { proofIntent } : {}),
				} satisfies ColorProfileSettings;
			})()
		: undefined;

	const rawRasterizationDpi = yMeta.get("rasterizationDpi");
	const rasterizationDpi =
		typeof rawRasterizationDpi === "number" &&
		Number.isFinite(rawRasterizationDpi) &&
		rawRasterizationDpi > 0
			? rawRasterizationDpi
			: 72;

	const rawUnits = yMeta.get("units");
	const units = isLengthUnit(rawUnits) ? rawUnits : DEFAULT_LENGTH_UNIT;

	const parsedBleed = safeJSONParse(String(yMeta.get("bleed") ?? ""));
	const bleed =
		parsedBleed.ok && isBleedMargins(parsedBleed.result)
			? parsedBleed.result
			: undefined;

	const rawSchemaVersion = yMeta.get("schemaVersion");

	return {
		id: (yMeta.get("id") as string) ?? "",
		...(typeof rawSchemaVersion === "number" && {
			schemaVersion: rawSchemaVersion,
		}),
		objects,
		layerNodes,
		layerTree,
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources,
		artboards,
		brushPresets,
		appearancePresets,
		hdr,
		colorProfile,
		rasterizationDpi,
		units,
		...(bleed != null && { bleed }),
		defs,
		customElementSharedData,
		...(scenes3d && { scenes3d }),
	};
}

/**
 * Extract only the layers, the folders and their tree from Y.Doc. Used for
 * layer-only sync (reorder, visibility toggle, etc.) to avoid re-extracting
 * all objects.
 */
export function extractLayersFromYDoc(
	ydoc: Y.Doc,
): Pick<Document, "layerNodes" | "layerTree"> {
	const layerNodes: Document["layerNodes"] = createNullProtoRecord();
	for (const yLayer of ydoc.getArray<Y.Map<unknown>>("layers")) {
		const node = yMapToLayerNode(yLayer);
		// Two clients that add the same layer leave it in the list twice; the
		// first copy is the one deduplicateLayers keeps.
		layerNodes[node.id] ??= node;
	}
	return {
		layerNodes,
		layerTree: resolveLayerTree(
			layerNodes,
			ydoc
				.getArray<Y.Map<unknown>>("layerTree")
				.toArray()
				.map(yMapToLayerTreeNode),
		),
	};
}

/** Deserialize a stored tree entry. Anything but an array under "children" reads as no children. */
function yMapToLayerTreeNode(yNode: Y.Map<unknown>): LayerTreeNode {
	const id = yNode.get("id") as string;
	const yChildren = yNode.get("children") as
		| Y.Array<Y.Map<unknown>>
		| undefined;
	return typeof yChildren?.toArray === "function"
		? { id, children: yChildren.toArray().map(yMapToLayerTreeNode) }
		: { id };
}

/**
 * A stored path's distanceStart and distanceEnd. A path written before those
 * fields holds a ratio range in their place, which is read as the distances
 * it stands for; the distances win where a path holds both.
 */
function storedDistanceRange(
	yMap: Y.Map<unknown>,
	segments: CubicBezierSegment[],
): Pick<Path, "distanceStart" | "distanceEnd"> {
	if (yMap.has("distanceStart") || yMap.has("distanceEnd")) {
		return {
			distanceStart: yMap.get("distanceStart") as number | undefined,
			distanceEnd: yMap.get("distanceEnd") as number | undefined,
		};
	}
	const [pathStart, pathEnd] = LEGACY_PATH_RANGE_KEYS.map((key) =>
		yMap.get(key),
	);
	if (typeof pathStart !== "number" && typeof pathEnd !== "number") return {};
	return distanceRangeFromLegacy(segments, {
		pathStart: typeof pathStart === "number" ? pathStart : undefined,
		pathEnd: typeof pathEnd === "number" ? pathEnd : undefined,
	});
}

function isValidProofIntent(value: unknown): value is RenderingIntent {
	return (
		value === "perceptual" ||
		value === "relative-colorimetric" ||
		value === "saturation" ||
		value === "absolute-colorimetric"
	);
}

/**
 * Deserialize a Yjs layer entry into a layer or a folder. An entry stored
 * before folders has no type and is read as a layer; the room migration
 * stamps the type on it.
 */
function yMapToLayerNode(yLayer: Y.Map<unknown>): LayerNode {
	const common = {
		id: yLayer.get("id") as string,
		name: yLayer.get("name") as string,
		visible: yLayer.get("visible") as boolean,
		locked: yLayer.get("locked") as boolean,
	};
	if (yLayer.get("type") === "folder") return { type: "folder", ...common };

	const yElementIds = yLayer.get("elementIds") as Y.Array<string>;
	const elementIds: string[] = yElementIds ? yElementIds.toArray() : [];
	const transientKind = yLayer.get("transientKind");
	const ownerClientId = yLayer.get("ownerClientId");
	return {
		type: "layer",
		...common,
		opacity: yLayer.get("opacity") as number,
		blendMode: (yLayer.get("blendMode") as BlendMode) ?? "normal",
		elementIds,
		// Every kind, not a hand-listed one: a kind that survives the write but
		// not the read comes back as an ordinary layer, and a working layer read
		// as ordinary puts its contents on the canvas as ordinary objects.
		...(isTransientLayerKind(transientKind) ? { transientKind } : {}),
		...(typeof ownerClientId === "string" ? { ownerClientId } : {}),
	};
}

/**
 * Deserialize a Yjs def entry. Returns null if required fields (id, kind,
 * rootElementIds) are missing or malformed.
 */
function yMapToDefEntry(yDef: Y.Map<unknown>): DefEntry | null {
	const id = yDef.get("id");
	const kind = yDef.get("kind");
	if (typeof id !== "string" || !isValidDefKind(kind)) return null;
	const yRoots = yDef.get("rootElementIds") as Y.Array<string> | undefined;
	const rootElementIds: string[] = yRoots ? yRoots.toArray() : [];
	const name = yDef.get("name");
	const tileRaw = yDef.get("tile");
	let tile: { width: number; height: number } | undefined;
	if (typeof tileRaw === "string") {
		const parsed = safeJSONParse(tileRaw);
		if (
			parsed.ok &&
			typeof parsed.result?.width === "number" &&
			typeof parsed.result?.height === "number"
		) {
			tile = { width: parsed.result.width, height: parsed.result.height };
		}
	}
	return {
		id,
		kind,
		rootElementIds,
		...(typeof name === "string" ? { name } : {}),
		...(tile ? { tile } : {}),
	};
}

function yMapToAppearancePreset(
	yPreset: Y.Map<unknown>,
): AppearancePreset | null {
	const uid = yPreset.get("uid");
	const name = yPreset.get("name");
	const rawFilters = yPreset.get("filters");
	if (typeof uid !== "string" || typeof name !== "string") return null;
	if (typeof rawFilters !== "string") return null;
	const parsed = safeJSONParse(rawFilters);
	if (!parsed.ok || !Array.isArray(parsed.result)) return null;
	return {
		uid,
		name,
		filters: normalizeFiltersResourceUids(
			normalizeAppearanceFields(parsed.result as Filter[]),
		),
	};
}

function isValidDefKind(value: unknown): value is DefKind {
	return value === "pattern" || value === "vector-brush";
}

/** Returns null when the entry is malformed. */
function yMapToCustomElementSharedData(
	id: string,
	yShared: Y.Map<unknown>,
): CustomElementSharedData | null {
	const customType = yShared.get("customType");
	if (typeof customType !== "string") return null;
	const name = yShared.get("name");
	const resourceUids = yShared.get("resourceUids");
	try {
		return {
			id,
			customType,
			...(typeof name === "string" && { name }),
			data: readCustomElementData(yShared),
			...(typeof resourceUids === "string" && {
				resourceUids: JSON.parse(resourceUids),
			}),
		};
	} catch {
		return null;
	}
}

/** The 3D scenes of a room or a timelapse from before `Document.customElementSharedData`.
 *  Undefined when there are none. */
function readLegacyScenes3D(
	ydoc: Y.Doc,
): Record<string, LegacyScene3DDef> | undefined {
	const scenes = createNullProtoRecord<LegacyScene3DDef>();
	for (const key of LEGACY_SCENES3D_KEYS) {
		for (const [id, yScene] of ydoc.getMap<Y.Map<unknown>>(key).entries()) {
			const nodes = safeJSONParse(String(yScene.get("nodes") ?? ""));
			if (!nodes.ok || !Array.isArray(nodes.result)) continue;
			const name = yScene.get("name");
			scenes[id] = {
				id,
				nodes: nodes.result,
				...(typeof name === "string" && { name }),
			};
		}
	}
	return Object.keys(scenes).length > 0 ? scenes : undefined;
}

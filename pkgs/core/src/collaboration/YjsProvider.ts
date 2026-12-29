import * as Y from "yjs";
import { UndoManager } from "yjs";
import { createIdentityTransform } from "../document/factory";
import {
	collectLayersInDrawOrder,
	findLayer,
	findLayerTreeNode,
	type LayerListView,
	type LayerNodePlacement,
	type LayerTreeNodeView,
	listLayerTreeChildren,
	moveLayerTreeNode,
	resolveLayerTree,
} from "../document/layerTree";
import type { ObjectsChangeDelta } from "../document/objectsChangeDelta";
import {
	isSameExternalResource,
	trySerializeExternalResourceData,
} from "../document/resources";
import type { LengthUnit } from "../document/units";
import {
	type DocumentMigrator,
	LATEST_SCHEMA_VERSION,
	type MigrationContext,
	migrateDocument,
	UNVERSIONED_SCHEMA_BASELINE,
} from "../io/documentMigration";
import {
	LEGACY_FILES_KEY,
	LEGACY_PATH_RANGE_KEYS,
	LEGACY_SCENE3D_TYPE,
	LEGACY_SCENES3D_KEY,
} from "../io/legacyStorage";
import {
	type AnyArtObject,
	type AppearancePreset,
	type Artboard,
	type ArtObject,
	type BinaryDocumentResource,
	type BleedMargins,
	type BlendObject,
	type BrushPreset,
	type ColorProfileSettings,
	type CompoundPath,
	type CustomElement,
	createDefaultContentAppearance,
	type DefEntry,
	type Document,
	type DocumentResource,
	type ElementTransform,
	type Group,
	getContainerChildIds,
	isIdentityTransform,
	isLayerFolder,
	type Layer,
	type LayerNode,
	type MeshArtObject,
	type Path,
	type RepeatObject,
	type Scene3DDef,
	type Scene3DNode,
} from "../schema";
import { Emitter } from "../utils/emitter";
import {
	createPathsFromRuns,
	type PathRun,
} from "../utils/geometry/generate/pathOps";
import {
	mergePathsAtEndpoints,
	splitPathAtAnchor,
} from "../utils/geometry/reshape/pathSplit";
import { composeTransforms } from "../utils/geometry/space/coordinates";
import { createNullProtoRecord, neverReached } from "../utils/lang";
import {
	CUSTOM_DATA_KEY_PREFIX,
	extractDocumentFromYDoc,
	extractLayersFromYDoc,
	type SerializedResource,
	yMapToObject,
} from "./extractDocumentFromYDoc";
import { encodeSegments, encodeStrokeWidths } from "./pathFieldCodec";
import {
	beginUndoGroup,
	endUndoGroup,
	stopUndoCapture,
	UNDO_CAPTURE_TIMEOUT_MS,
} from "./undoGroup";

/** Origin of the rewrite migrateRoomSchema makes, kept out of the undo history. */
const ROOM_SCHEMA_MIGRATION_ORIGIN = Symbol("room-schema-migration");

// --- Y.Map serialization constants ---

/**
 * Scalar fields stored as direct Y.Map keys.
 *
 * These sets and BINARY_FIELDS are what `writeElementUpdates` matches mutated
 * keys against, and a key in none of them is dropped without a word. They
 * therefore have to cover everything `objectToStoredFields` can write —
 * `yjsFieldCoverage.test.ts` holds them to it.
 */
export const SCALAR_FIELDS = new Set([
	"id",
	"type",
	"opacity",
	"blendMode",
	"compositionMode",
	"visible",
	"locked",
	"width",
	"height",
	"x",
	"y",
	"name",
	"resourceUid",
	"operation",
	"collapsed",
	"clipPathId",
	"isolated",
	"distanceStart",
	"distanceEnd",
	"strokeWidthsBaked",
	"isGuide",
	"spineSourceId",
	"tiltToSpine",
	"sceneId",
	"displayMode",
	"includeInExport",
	"customType",
	"excludeFromExport",
	"mode",
	"outlineOnRelease",
]);

/** Complex fields stored as JSON strings. @see SCALAR_FIELDS */
export const JSON_FIELDS = new Set([
	"filters",
	"childIds",
	"sources",
	"content",
	"defaultStyle",
	"layout",
	"axisBinding",
	"flow",
	"transform",
	"mask",
	"strokeErasure",
	"vertices",
	"faces",
	"corners",
	"cornerRadius",
	"cornerSuperellipseN",
	"objectIds",
	"renderOrder",
	"spacing",
	"placementEasing",
	"appearanceEasing",
	"camera",
	"lineart",
	"lightDir",
	"resourceUids",
	"sourceIds",
	"grid",
	"radial",
	"mirror",
]);

/** Fields stored as binary through pathFieldCodec, with their encoders. */
const BINARY_FIELD_ENCODERS = {
	segments: encodeSegments,
	strokeWidths: encodeStrokeWidths,
} satisfies Partial<Record<keyof Path, (value: never) => Uint8Array>>;

/** Fields stored as binary. @see SCALAR_FIELDS */
export const BINARY_FIELDS: ReadonlySet<string> = new Set(
	Object.keys(BINARY_FIELD_ENCODERS),
);

type YLayerValue = string | number | boolean | Y.Array<string>;
type YLayerMap = Y.Map<YLayerValue>;
/** A stored entry of the "layerTree" array: an id, and for a folder a "children" array of the same entries. */
type YLayerTreeNode = Y.Map<string | Y.Array<YLayerTreeNode>>;
type YObjectValue = string | number | boolean | Uint8Array | null | undefined;
type YObjectMap = Y.Map<YObjectValue>;
type YDocumentMetaValue = string | number;
type YDocumentMetaMap = Y.Map<YDocumentMetaValue>;
type StoredObjectFields = Record<string, YObjectValue>;

export interface YjsSyncAppliedMeta {
	syncKind: "full" | "delta";
	undoRedo: boolean;
}

export interface YjsProviderCallbacks {
	/**
	 * Full document state synced from Yjs. Omits `timelapse` because timelapse
	 * history is not stored in Yjs (owned by `TimelapseRecorder`) and keeping it
	 * off the synced Valtio store avoids in-place proxying that breaks worker
	 * `postMessage` structured cloning.
	 */
	onDocumentUpdate: (document: Omit<Document, "timelapse">) => void;
	/** Delta callback for changed objects. Runs after onLayersUpdate when both changed. */
	onObjectsChange?: (delta: ObjectsChangeDelta) => void;
	onLayersUpdate: (
		layerList: Pick<Document, "layerNodes" | "layerTree">,
	) => void;
	onSyncApplied?: (meta: YjsSyncAppliedMeta) => void;
	getCurrentLayerId: () => string | null;
	setCurrentLayerId: (layerId: string) => void;
	onUndoRedoStateChange?: (canUndo: boolean, canRedo: boolean) => void;
	/**
	 * The artboards after a transaction that changed them. A full sync carries
	 * them in onDocumentUpdate instead.
	 */
	onArtboardsUpdate?: (artboards: Artboard[]) => void;
	/**
	 * Fired when undo/redo pops a stack item carrying stashed UndoStackMeta
	 * (see stashUndoMeta) so destroyed state (selection etc.) can be restored.
	 */
	onUndoStackMetaPopped?: (meta: UndoStackMeta, type: "undo" | "redo") => void;
	/**
	 * Fired after undo/redo has been applied and synced, with every object id
	 * it added, updated or deleted, plus ids it put back into a layer or a
	 * container. Not fired when no object was involved.
	 */
	onUndoRedoObjectsChanged?: (objectIds: ReadonlySet<string>) => void;
	/**
	 * Optional pre-write interceptor for element mutations (used by stacked
	 * `DocumentEvaluator`s to route or inverse-transform updates before Y.Doc).
	 * Returning `null` or an empty object skips the Y.Doc write for that element.
	 */
	interceptElementMutation?: (
		elementId: string,
		updates: Partial<AnyArtObject>,
	) => Partial<AnyArtObject> | null;
}

/**
 * Typed metadata attached to undo stack items. Each key holds state that the
 * captured mutation destroys; popping the item replays it through
 * onUndoStackMetaPopped so the owner can restore it. Add keys here as more
 * commands need undo-time restoration.
 */
interface UndoStackMeta {
	/** Path-edit anchor handle keys destroyed by a vertex deletion. */
	pathEditSelection?: string[];
	/** Local LinkedFile.sourcePath transitions tied to a resource replacement. */
	fileSourcePathChanges?: Array<{
		uid: string;
		before: string | null;
		after: string | null;
	}>;
}

/** Single stack-item meta key under which the UndoStackMeta object is stored. */
const UNDO_META_KEY = "undoStackMeta";

/** Y.Map keys of an object that getContainerChildIds reads its children from. */
const CONTAINER_CHILD_LIST_KEYS: ReadonlySet<string> = new Set([
	"childIds",
	"sources",
	"objectIds",
	"spineSourceId",
	"sourceIds",
] satisfies Exclude<
	| keyof Group
	| keyof MeshArtObject
	| keyof CompoundPath
	| keyof BlendObject
	| keyof RepeatObject,
	keyof ArtObject
>[]);

interface YjsProviderOptions {
	callbacks: YjsProviderCallbacks;
	/** Brings the document of a room at an older schema up to this client's. */
	migrator?: DocumentMigrator;
}

type YjsProviderEventMap = {
	/**
	 * Every Yjs update applied to the current Y.Doc, delivered after the
	 * provider has synced it to Valtio. Subscriptions outlive
	 * resetWithFreshDoc, unlike a listener attached to `ydoc` directly.
	 */
	update: Uint8Array;
};

/**
 * Yjs Collaboration Provider
 * Manages document state with Yjs CRDT
 *
 * Normalized data model:
 * - yObjects: Y.Map<YObjectMap> — All ArtObjects stored by ID, each as individual Y.Map
 * - layer.elementIds: Y.Array<string> — Layers hold only ordered ID lists
 * - Group.childIds — Groups reference children by ID (children NOT in layer.elementIds)
 *
 * Room connection flow — 3 scenarios:
 *
 * 1. Publish new room (handlePublishRoom):
 *    Local Y.Doc → WebSocket → synced to remote.
 *    Save reconnectInfo for future tab-reload reconnection.
 *
 * 2. Connect to existing room (no reconnectInfo for this room):
 *    Confirm document discard → resetWithFreshDoc() → WebSocket connect.
 *    Remote state is adopted entirely (fresh doc has no state to merge).
 *    Save reconnectInfo.
 *
 * 3. Reconnect to last-connected room (reconnectInfo matches):
 *    Keep local Y.Doc → WebSocket connect → Yjs CRDT merge.
 *    After sync, deduplicateLayers() merges any duplicate layers
 *    caused by Y.Array append-both-sides merge.
 *    yObjects (Y.Map) auto-deduplicates via last-write-wins.
 *
 * Disconnect: Toast with reconnect action.
 * Explicit leave (handleDisconnectRoom): clears reconnectInfo.
 */
export class YjsProvider extends Emitter<YjsProviderEventMap> {
	public ydoc: Y.Doc;
	// Bound by bindSharedTypes() (constructor + resetWithFreshDoc).
	private yLayers!: Y.Array<YLayerMap>;
	private yLayerTree!: Y.Array<YLayerTreeNode>;
	private yObjects!: Y.Map<YObjectMap>;
	private yMeta!: YDocumentMetaMap;
	private yArtboards!: Y.Array<Artboard>;
	private yResources!: Y.Map<SerializedResource>;
	private yLegacyFiles!: Y.Map<Record<string, unknown>>;
	/**
	 * LinkedFile.sourcePath by resource uid. Held outside the Y.Doc: a path names
	 * a place on this device, so sharing it would hand collaborators the user's
	 * folder names, and accepting one from them would make this device read
	 * whatever path they chose.
	 */
	private readonly fileSourcePaths = new Map<string, string>();
	private yBrushPresets!: Y.Map<Y.Map<unknown>>;
	private yAppearancePresets!: Y.Map<Y.Map<unknown>>;
	private yDefs!: Y.Map<Y.Map<unknown>>;
	private yScenes3d!: Y.Map<Y.Map<unknown>>;
	private callbacks: YjsProviderCallbacks;
	private readonly migrator: DocumentMigrator | undefined;
	/** Meta stash consumed by the next captured undo stack item. */
	private pendingUndoMeta: UndoStackMeta | null = null;

	/**
	 * Delta sync tracking: accumulates changes within the current transaction.
	 * yLayers changes → layer sync via onLayersUpdate.
	 * yObjects changes → delta patch via onObjectsChange.
	 * yArtboards changes → artboard sync via onArtboardsUpdate.
	 * files / brushPresets / defs / meta changes → full sync via onDocumentUpdate.
	 */
	private pendingObjectChanges: ObjectsChangeDelta | null = null;
	private needsFullSync = false;
	private needsLayerSync = false;
	private needsArtboardSync = false;

	/** Suppress object tracking during replaceDocument to avoid wasted yMapToObject calls */
	private suppressObjectTracking = false;
	/** Suppress syncYjsToValtio during replaceDocument (caller handles sync directly) */
	private suppressSync = false;

	private isUndoRedoInProgress = false;
	/**
	 * Ids the running undo/redo touched. Yjs only computes event details
	 * inside the observers, so they are gathered there and reported once the
	 * step finishes. Null outside undo/redo.
	 */
	private undoRedoChangedIds: Set<string> | null = null;

	// Undo/Redo manager
	public undoManager: UndoManager;
	private objectsSnapshot: Record<string, AnyArtObject> | null = null;
	private layerElementIdsSnapshot: Record<string, string[]> | null = null;

	public constructor(options: YjsProviderOptions) {
		super();
		this.callbacks = options.callbacks;
		this.migrator = options.migrator;
		try {
			this.ydoc = new Y.Doc();
			this.bindSharedTypes();

			this.attachObservers();
			this.undoManager = this.createUndoManager();
		} catch (error) {
			console.error("Error in YjsProvider constructor:", error);
			if (error instanceof Error) {
				console.error("Stack trace:", error.stack);
			}
			throw error;
		}
	}

	private attachObservers(): void {
		// Delta detection: track nested updates within yObjects
		this.yObjects.observeDeep((events) => {
			forEachObjectChange(events, (objectId, action) => {
				if (action === "add") {
					this.trackObjectAdded(objectId);
				} else if (action === "update") {
					this.trackObjectUpdated(objectId);
				} else {
					this.trackObjectDeleted(objectId);
				}
			});
			if (!this.undoRedoChangedIds) return;
			for (const id of collectHistoryChangedIds(events)) {
				this.undoRedoChangedIds.add(id);
			}
		});

		// Layer/artboard changes use layer-only sync.
		// observeDeep: also detects nested Y.Array changes (e.g. elementIds)
		this.yLayers.observeDeep((events) => {
			this.needsLayerSync = true;
			if (!this.undoRedoChangedIds) return;
			// Element ids inserted into a layer's elementIds.
			for (const event of events) {
				for (const { insert } of event.changes.delta) {
					if (!Array.isArray(insert)) continue;
					for (const id of insert) {
						if (typeof id === "string") this.undoRedoChangedIds.add(id);
					}
				}
			}
		});
		this.yLayerTree.observeDeep(() => {
			this.needsLayerSync = true;
		});
		this.yArtboards.observe(() => {
			this.needsArtboardSync = true;
		});
		this.yResources.observe(() => {
			this.needsFullSync = true;
		});
		this.yLegacyFiles.observe(() => {
			this.needsFullSync = true;
		});
		this.yBrushPresets.observe(() => {
			this.needsFullSync = true;
		});
		this.yAppearancePresets.observe(() => {
			this.needsFullSync = true;
		});
		this.yDefs.observeDeep(() => {
			// def CRUD is rare; route through the full-sync path (same flow as
			// yMeta). Element-level edits to def members live in
			// yObjects and continue to use the per-object delta path.
			this.needsFullSync = true;
		});
		this.yScenes3d.observeDeep(() => {
			// Scene definition edits are committed on pointer-up (drag previews
			// bypass Yjs), so the full-sync path is cheap enough here.
			this.needsFullSync = true;
		});
		this.yMeta.observe(() => {
			this.needsFullSync = true;
		});

		// Listen to Yjs changes and sync to Valtio
		this.ydoc.on("update", (update: Uint8Array) => {
			try {
				// Sync all updates to Valtio (both local and remote)
				// No circular update risk since Valtio->Yjs sync is disabled
				this.syncYjsToValtio();
			} catch (error) {
				console.error("Error in update handler:", error);
				if (error instanceof Error) {
					console.error("Stack trace:", error.stack);
				}
			}
			this.emit("update", update);
		});
	}

	/**
	 * Stash metadata for the next captured undo stack item — state that the
	 * upcoming mutation destroys and that should be restored when the item is
	 * popped (see UndoStackMeta / onUndoStackMetaPopped).
	 */
	public stashUndoMeta<K extends keyof UndoStackMeta>(
		key: K,
		value: UndoStackMeta[K],
	): void {
		this.pendingUndoMeta = { ...this.pendingUndoMeta, [key]: value };
	}

	private createUndoManager(): UndoManager {
		const undoManager = new UndoManager(
			[
				this.yObjects,
				this.yLayers,
				this.yLayerTree,
				this.yArtboards,
				this.yDefs,
				this.yScenes3d,
				this.yAppearancePresets,
			],
			{
				captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
			},
		);

		// The mutation may merge into the previous stack item (captureTimeout),
		// in which case only "stack-item-updated" fires. When undo/redo moves an
		// item to the opposite stack, carry its existing meta forward.
		const attachPendingMeta = (event: {
			stackItem: { meta: Map<unknown, unknown> };
		}) => {
			const popped = (
				undoManager as unknown as {
					currStackItem?: { meta: Map<unknown, unknown> } | null;
				}
			).currStackItem;
			const carried =
				popped && popped !== event.stackItem
					? (popped.meta.get(UNDO_META_KEY) as UndoStackMeta | undefined)
					: undefined;
			if (!this.pendingUndoMeta && !carried) return;
			const existing = event.stackItem.meta.get(UNDO_META_KEY) as
				| UndoStackMeta
				| undefined;
			event.stackItem.meta.set(UNDO_META_KEY, {
				...existing,
				...carried,
				...this.pendingUndoMeta,
			});
			this.pendingUndoMeta = null;
		};

		undoManager.on("stack-item-added", (event) => {
			attachPendingMeta(event);
			this.notifyUndoRedoStateChange();
		});
		undoManager.on("stack-item-updated", attachPendingMeta);
		undoManager.on("stack-item-popped", (event) => {
			const stored = event.stackItem.meta.get(UNDO_META_KEY) as
				| UndoStackMeta
				| undefined;
			if (stored?.fileSourcePathChanges) {
				const changes =
					event.type === "undo"
						? [...stored.fileSourcePathChanges].reverse()
						: stored.fileSourcePathChanges;
				let mutated = false;
				for (const change of changes) {
					const target = event.type === "undo" ? change.before : change.after;
					if ((this.fileSourcePaths.get(change.uid) ?? null) === target) {
						continue;
					}
					if (target === null) this.fileSourcePaths.delete(change.uid);
					else this.fileSourcePaths.set(change.uid, target);
					mutated = true;
				}
				if (mutated) this.syncFileSourcePaths();
			}
			if (stored) {
				this.callbacks.onUndoStackMetaPopped?.(stored, event.type);
			}
			this.notifyUndoRedoStateChange();
		});

		return undoManager;
	}

	// --- Y.Map helpers ---

	/** Convert AnyArtObject to Y.Map for storage */
	private objectToYMap(element: AnyArtObject): YObjectMap {
		const yMap = new Y.Map<YObjectValue>();
		const fields = this.objectToStoredFields(element);
		for (const [key, value] of Object.entries(fields)) {
			yMap.set(key, value);
		}
		return yMap;
	}

	private objectToStoredFields(element: AnyArtObject): StoredObjectFields {
		return objectToStoredFields(element);
	}

	/**
	 * Write a container's child list. Every write goes through here so the list
	 * keeps its one invariant: an element appears in it once. See uniqueIds.
	 */
	private setChildIds(yContainer: YObjectMap, childIds: string[]): void {
		yContainer.set("childIds", JSON.stringify(uniqueIds(childIds)));
	}

	/**
	 * Point the current layer at the first drawable layer when it names none,
	 * so tools never draw into a folder or into a layer that is gone.
	 */
	private ensureCurrentLayer(layerList: LayerListView): void {
		if (findLayer(layerList.layerNodes, this.callbacks.getCurrentLayerId())) {
			return;
		}
		const first = collectLayersInDrawOrder(layerList).at(0);
		if (first) this.callbacks.setCurrentLayerId(first.id);
	}

	/** Find a yLayer Y.Map by layer ID */
	private findYLayer(layerId: string): YLayerMap | null {
		for (let i = 0; i < this.yLayers.length; i++) {
			const yLayer = this.yLayers.get(i);
			if (yLayer?.get("id") === layerId) return yLayer;
		}
		return null;
	}

	/** Get the elementIds Y.Array from a yLayer */
	private getYElementIds(yLayer: YLayerMap): Y.Array<string> {
		return yLayer.get("elementIds") as Y.Array<string>;
	}

	/** Ensure pending object change container exists */
	private ensurePendingObjectChanges(): ObjectsChangeDelta {
		if (!this.pendingObjectChanges) {
			this.pendingObjectChanges = {
				added: new Map(),
				updated: new Map(),
				deleted: new Set(),
			};
		}
		return this.pendingObjectChanges;
	}

	/** Track object add in current transaction */
	private trackObjectAdded(objectId: string): void {
		if (this.suppressObjectTracking) return;
		const yMap = this.yObjects.get(objectId);
		if (!yMap) return;

		const changes = this.ensurePendingObjectChanges();
		changes.deleted.delete(objectId);
		changes.updated.delete(objectId);
		changes.added.set(objectId, yMapToObject(yMap as Y.Map<unknown>));
	}

	/** Track object update in current transaction */
	private trackObjectUpdated(objectId: string): void {
		if (this.suppressObjectTracking) return;
		const yMap = this.yObjects.get(objectId);
		if (!yMap) return;

		const changes = this.ensurePendingObjectChanges();
		if (changes.deleted.has(objectId)) return;
		if (changes.added.has(objectId)) {
			changes.added.set(objectId, yMapToObject(yMap as Y.Map<unknown>));
			return;
		}
		changes.updated.set(objectId, yMapToObject(yMap as Y.Map<unknown>));
	}

	/** Track object delete in current transaction */
	private trackObjectDeleted(objectId: string): void {
		if (this.suppressObjectTracking) return;
		const changes = this.ensurePendingObjectChanges();
		changes.added.delete(objectId);
		changes.updated.delete(objectId);
		changes.deleted.add(objectId);
	}

	// --- Sync ---

	/**
	 * Sync Yjs state to Valtio rendererState
	 */
	private syncYjsToValtio(): void {
		if (this.suppressSync) return;

		try {
			const objectChanges = this.pendingObjectChanges;
			const needsFull = this.needsFullSync;
			const needsLayers = this.needsLayerSync;
			const needsArtboards = this.needsArtboardSync;
			const undoRedo = this.isUndoRedoInProgress;

			// Reset pending state
			this.pendingObjectChanges = null;
			this.needsFullSync = false;
			this.needsLayerSync = false;
			this.needsArtboardSync = false;

			if (needsFull) {
				const document = extractDocumentFromYDoc(this.ydoc, {
					sourcePaths: this.fileSourcePaths,
				});
				this.callbacks.onDocumentUpdate(document);

				this.ensureCurrentLayer(document);

				this.callbacks.onSyncApplied?.({ syncKind: "full", undoRedo });
				return;
			}

			// Layers go first so the object delta resolves each element's layer
			// against the post-transaction layer membership.
			if (needsLayers) {
				const layerList = extractLayersFromYDoc(this.ydoc);
				this.callbacks.onLayersUpdate(layerList);

				this.ensureCurrentLayer(layerList);
			}

			if (needsArtboards) {
				this.callbacks.onArtboardsUpdate?.(this.yArtboards.toArray());
			}

			const hasObjectChanges =
				objectChanges &&
				this.callbacks.onObjectsChange &&
				(objectChanges.added.size > 0 ||
					objectChanges.updated.size > 0 ||
					objectChanges.deleted.size > 0);

			if (hasObjectChanges) this.callbacks.onObjectsChange!(objectChanges);

			if (needsLayers || needsArtboards || hasObjectChanges) {
				this.callbacks.onSyncApplied?.({ syncKind: "delta", undoRedo });
			}
		} catch (error) {
			console.error(
				"syncYjsToValtio threw — spatial index may be corrupt",
				error,
			);
		}
	}

	// --- Element Operations ---

	/**
	 * Add an element to a layer
	 */
	public addElement(
		layerId: string,
		element: AnyArtObject,
		origin?: unknown,
		insertIndex?: number,
	): void {
		this.ydoc.transact(() => {
			// Store object in yObjects
			this.yObjects.set(element.id, this.objectToYMap(element));

			// Add ID to layer's elementIds
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) {
				console.warn("addElement: layer not found in Yjs", layerId);
				return;
			}

			const yElementIds = this.getYElementIds(yLayer);
			if (yElementIds) {
				if (insertIndex === undefined) {
					yElementIds.push([element.id]);
				} else {
					yElementIds.insert(
						Math.max(0, Math.min(insertIndex, yElementIds.length)),
						[element.id],
					);
				}
			}
		}, origin);
	}

	/** Add an object to the document's object map without inserting it into any layer. */
	public addObjectOnly(element: AnyArtObject, origin?: unknown): void {
		this.ydoc.transact(() => {
			this.yObjects.set(element.id, this.objectToYMap(element));
		}, origin);
	}

	/**
	 * Write `objects` under their ids, replacing any object already stored
	 * there, and move the `transforms` elements, as one undoable step. An
	 * object that keeps a replaced element's id also keeps its place in the
	 * parent.
	 */
	public replaceObjects(
		objects: readonly AnyArtObject[],
		transforms: ReadonlyMap<string, ElementTransform>,
		origin?: unknown,
	): void {
		const effectiveTransforms = this.resolveEffectiveTransforms(transforms);
		this.ydoc.transact(() => {
			for (const object of objects) {
				this.yObjects.set(object.id, this.objectToYMap(object));
			}
			this.writeResolvedElementUpdates(effectiveTransforms);
		}, origin);
	}

	/**
	 * Delete elements from layers in a single transaction.
	 * @param elementsByLayer - Map of layerId to array of elementIds to delete
	 */
	public deleteElements(
		elementsByLayer: Record<string, string[]>,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const allDeletedIds: string[] = [];

			for (const ids of Object.values(elementsByLayer)) {
				for (const id of ids) {
					this.yObjects.delete(id);
					allDeletedIds.push(id);
				}
			}

			for (const [layerId, ids] of Object.entries(elementsByLayer)) {
				const yLayer = this.findYLayer(layerId);
				if (!yLayer) continue;

				const yElementIds = this.getYElementIds(yLayer);
				if (!yElementIds) continue;

				const deleteSet = new Set(ids);
				for (let i = yElementIds.length - 1; i >= 0; i--) {
					if (deleteSet.has(yElementIds.get(i))) {
						yElementIds.delete(i, 1);
					}
				}
			}
		}, origin);
	}

	/**
	 * Reorder elements in a layer
	 */
	public reorderElements(
		layerId: string,
		oldIndex: number,
		newIndex: number,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const yElementIds = this.getYElementIds(yLayer);
			if (!yElementIds) return;

			const id = yElementIds.get(oldIndex);
			if (id == null) return;

			yElementIds.delete(oldIndex, 1);
			yElementIds.insert(newIndex, [id]);
		}, origin);
	}

	/**
	 * Move an element from one layer to another (by ID)
	 */
	public moveElementToLayer(
		sourceLayerId: string,
		elementId: string,
		targetLayerId: string,
		targetIndex?: number,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const sourceYLayer = this.findYLayer(sourceLayerId);
			const targetYLayer = this.findYLayer(targetLayerId);
			if (!sourceYLayer || !targetYLayer) {
				console.error("Source or target layer not found");
				return;
			}

			const sourceIds = this.getYElementIds(sourceYLayer);
			const targetIds = this.getYElementIds(targetYLayer);
			if (!sourceIds || !targetIds) {
				console.error("Source or target elementIds array not found");
				return;
			}

			// Remove from source
			for (let i = 0; i < sourceIds.length; i++) {
				if (sourceIds.get(i) === elementId) {
					sourceIds.delete(i, 1);
					break;
				}
			}

			// Insert into target
			if (targetIndex !== undefined && targetIndex >= 0) {
				targetIds.insert(targetIndex, [elementId]);
			} else {
				targetIds.push([elementId]);
			}
			// Object stays in yObjects unchanged
		}, origin);
	}

	/**
	 * Initialize Yjs from a complete Document (objects + layers).
	 * Used for local-only mode to sync the initial document into Yjs in a single transaction.
	 */
	public initializeDocument(doc: Document): void {
		this.ydoc.transact(() => {
			this.populateYjsFromDocument(doc);
		});
	}

	/**
	 * Replace all Yjs document data with a new Document in a single transaction.
	 * Clears existing data, populates new data, and resets undo history.
	 * Used by importDocument to keep Yjs in sync with Valtio.
	 */
	public replaceDocument(incoming: Document): void {
		// Timelapse is not stored in Yjs (TimelapseRecorder owns it); strip it
		// before passing the shell to onDocumentUpdate so Valtio never proxies it.
		const { timelapse: _timelapse, ...incomingWithoutTimelapse } = incoming;
		const doc: Omit<Document, "timelapse"> = {
			...incomingWithoutTimelapse,
			layerTree: resolveLayerTree(incoming.layerNodes, incoming.layerTree),
		};
		// A fresh Y.Doc holds nothing but the incoming document. Deleting the
		// old entries in place would keep their content alive: the UndoManager
		// captures the deletes and pins the deleted items against GC, so every
		// later encodeStateAsUpdate (timelapse baseline, export) would still
		// carry the previous document.
		this.resetWithFreshDoc();

		// Suppress object tracking and syncYjsToValtio during the transaction.
		// The caller already has the Document — re-extracting from Yjs is redundant.
		this.suppressObjectTracking = true;
		this.suppressSync = true;

		this.ydoc.transact(() => {
			this.populateYjsFromDocument(doc);
		});

		this.suppressObjectTracking = false;
		this.suppressSync = false;

		// Discard any accumulated state from observers that fired before guards took effect
		this.pendingObjectChanges = null;
		this.needsFullSync = false;
		this.needsArtboardSync = false;

		// Directly sync the document to Valtio (bypassing extractDocumentFromYDoc)
		this.callbacks.onDocumentUpdate(doc);

		this.ensureCurrentLayer(doc);

		this.callbacks.onSyncApplied?.({ syncKind: "full", undoRedo: false });

		this.clearUndoHistory();
	}

	private populateYjsFromDocument(doc: Document): void {
		populateYDocFromDocument(this.ydoc, doc);

		this.fileSourcePaths.clear();
		for (const resource of Object.values(doc.resources)) {
			if (resource.type === "linked") {
				this.fileSourcePaths.set(resource.uid, resource.sourcePath);
			}
		}
	}

	/** Add a layer or a folder at `placement`, or at the top of the top level. */
	public addLayer(layer: LayerNode, placement?: LayerNodePlacement): void {
		this.ydoc.transact(() => {
			this.yLayers.push([layerNodeToYMap(layer)]);
			this.insertYLayerTreeNode(
				layerTreeNodeToYMap(
					isLayerFolder(layer)
						? { id: layer.id, children: [] }
						: { id: layer.id },
				),
				placement,
			);
		});
	}

	/**
	 * Delete a layer or a folder by ID. What a folder holds leaves the tree
	 * with it, and the caller deletes those entries too.
	 */
	public deleteLayer(
		layerId: string,
		options?: { deleteObjects?: boolean },
		origin?: unknown,
	): void {
		const shouldDeleteObjects = options?.deleteObjects !== false;
		this.ydoc.transact(() => {
			this.removeYLayerTreeNodes(layerId);
			for (let i = 0; i < this.yLayers.length; i++) {
				const yLayer = this.yLayers.get(i);
				if (yLayer && yLayer.get("id") === layerId) {
					// Also remove all objects referenced by this layer's elementIds
					if (shouldDeleteObjects) {
						const yElementIds = this.getYElementIds(yLayer);
						if (yElementIds) {
							for (let j = 0; j < yElementIds.length; j++) {
								const objId = yElementIds.get(j);
								if (objId) this.yObjects.delete(objId);
							}
						}
					}

					this.yLayers.delete(i, 1);
					return;
				}
			}
		}, origin);
	}

	/**
	 * Move the tree entry of the layer or folder `nodeId`, with everything
	 * inside it, to `placement`. Only the tree is rewritten: the layers
	 * themselves stay as they are, so an edit another client makes to one of
	 * them at the same moment is kept.
	 */
	public moveLayerNode(nodeId: string, placement: LayerNodePlacement): void {
		this.ydoc.transact(() => {
			const { layerTree } = extractLayersFromYDoc(this.ydoc);
			const moved = findLayerTreeNode(layerTree, nodeId);
			if (!moved || !moveLayerTreeNode(layerTree, nodeId, placement)) return;
			this.removeYLayerTreeNodes(nodeId);
			this.insertYLayerTreeNode(layerTreeNodeToYMap(moved), placement);
		});
	}

	/**
	 * Put `yNode` among the stored entries of the folder `placement.parentId`
	 * so that it reads at `placement.index` of the resolved tree. The stored
	 * list can hold entries the resolved tree leaves out, so the place is
	 * found by the entry that follows it there.
	 */
	private insertYLayerTreeNode(
		yNode: YLayerTreeNode,
		placement?: LayerNodePlacement,
	): void {
		const ySiblings =
			placement?.parentId === undefined
				? this.yLayerTree
				: findYLayerTreeChildren(this.yLayerTree, placement.parentId);
		if (!ySiblings) {
			this.yLayerTree.push([yNode]);
			return;
		}
		if (!placement) {
			ySiblings.push([yNode]);
			return;
		}

		const { layerTree } = extractLayersFromYDoc(this.ydoc);
		const followingId = listLayerTreeChildren(layerTree, placement.parentId)
			.filter((node) => node.id !== yNode.get("id"))
			.at(Math.max(placement.index, 0))?.id;
		const followingIndex = ySiblings
			.toArray()
			.findIndex((ySibling) => ySibling.get("id") === followingId);
		if (followingIndex < 0) ySiblings.push([yNode]);
		else ySiblings.insert(followingIndex, [yNode]);
	}

	/** Remove every stored tree entry that names `nodeId`, at any depth. */
	private removeYLayerTreeNodes(nodeId: string): void {
		const remove = (ySiblings: Y.Array<YLayerTreeNode>): void => {
			for (let i = ySiblings.length - 1; i >= 0; i--) {
				const yNode = ySiblings.get(i);
				if (yNode.get("id") === nodeId) {
					ySiblings.delete(i, 1);
					continue;
				}
				const yChildren = yNode.get("children");
				if (yChildren instanceof Y.Array) remove(yChildren);
			}
		};
		remove(this.yLayerTree);
	}

	/**
	 * Update layer attributes (name, visible, locked, opacity)
	 */
	public updateLayerAttributes(
		layerId: string,
		updates: Partial<
			Pick<Layer, "name" | "visible" | "locked" | "opacity" | "blendMode">
		>,
	): void {
		this.ydoc.transact(() => {
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) {
				console.warn(`Layer not found for attribute update: ${layerId}`);
				return;
			}

			for (const [key, value] of Object.entries(updates)) {
				yLayer.set(key, value);
			}
		});
	}

	/**
	 * Update an element's properties
	 */
	public updateElement(
		_layerId: string,
		elementId: string,
		updates: Partial<AnyArtObject>,
		origin?: unknown,
	): void {
		const effectiveUpdates = this.resolveEffectiveElementUpdates(
			elementId,
			updates,
		);
		if (!effectiveUpdates) return;

		this.ydoc.transact(() => {
			const yObj = this.yObjects.get(elementId);
			if (!yObj) {
				console.warn(`Object not found in yObjects: ${elementId}`);
				return;
			}

			writeElementUpdates(yObj, effectiveUpdates);
		}, origin);
	}

	/**
	 * Batch update multiple elements in a single Yjs transaction.
	 * Used to ensure multi-element operations (move, rotate) are sent atomically to collaborators.
	 */
	public batchUpdateElements(
		elementUpdates: Array<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}>,
		origin?: unknown,
	): void {
		const effectiveList =
			this.resolveEffectiveElementUpdateList(elementUpdates);
		if (effectiveList.length === 0) return;

		this.ydoc.transact(() => {
			this.writeResolvedElementUpdates(effectiveList);
		}, origin);
	}

	/**
	 * Split a path at a specific anchor point
	 * Deletes the original path and creates two new paths
	 */
	public splitPath(
		pathId: string,
		segmentIndex: number,
		pointType: "start" | "end",
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			// Get path object from yObjects
			const yPath = this.yObjects.get(pathId);
			if (!yPath) {
				console.warn(`Path not found in yObjects: ${pathId}`);
				return;
			}

			const path = yMapToObject(yPath) as Path;
			if (path.type !== "path") {
				console.warn(`Object ${pathId} is not a path`);
				return;
			}

			// Split the path
			const result = splitPathAtAnchor(path, segmentIndex, pointType);
			if (!result) {
				console.warn(
					`Cannot split path at segment ${segmentIndex} (${pointType})`,
				);
				return;
			}

			const [firstPath, secondPath] = result;

			// Add both new paths to yObjects
			this.yObjects.set(firstPath.id, this.objectToYMap(firstPath));
			this.yObjects.set(secondPath.id, this.objectToYMap(secondPath));

			this.replacePathElementIds(pathId, [firstPath.id, secondPath.id]);

			// Remove old path from yObjects
			this.yObjects.delete(pathId);
		}, origin);
	}

	/**
	 * Replace a path element with several new paths built from the given
	 * segment runs (style copied from the original). Used when break-deleting
	 * anchors, which can cut one path into multiple.
	 */
	public replacePathWithPaths(
		pathId: string,
		runs: PathRun[],
		origin?: unknown,
	): void {
		if (runs.length === 0) return;
		this.ydoc.transact(() => {
			const yPath = this.yObjects.get(pathId);
			if (!yPath) {
				console.warn(`Path not found in yObjects: ${pathId}`);
				return;
			}

			const path = yMapToObject(yPath) as Path;
			if (path.type !== "path") {
				console.warn(`Object ${pathId} is not a path`);
				return;
			}

			const newPaths = createPathsFromRuns(path, runs);
			for (const newPath of newPaths) {
				this.yObjects.set(newPath.id, this.objectToYMap(newPath));
			}

			this.replacePathElementIds(
				pathId,
				newPaths.map((p) => p.id),
			);

			this.yObjects.delete(pathId);
		}, origin);
	}

	/**
	 * Swap pathId for newIds in whichever layer's elementIds holds it and in any
	 * group childIds. The layer is looked up rather than taken from the caller,
	 * because the current layer need not be the one the path sits in.
	 */
	private replacePathElementIds(pathId: string, newIds: string[]): void {
		for (let i = 0; i < this.yLayers.length; i++) {
			const yLayer = this.yLayers.get(i);
			const yElementIds = yLayer && this.getYElementIds(yLayer);
			const index = yElementIds?.toArray().indexOf(pathId) ?? -1;
			if (!yElementIds || index < 0) continue;
			yElementIds.delete(index, 1);
			yElementIds.insert(index, [...newIds]);
			break;
		}

		// Check if path is in any group's childIds and update
		for (const [_id, yObj] of this.yObjects.entries()) {
			const childIdsJson =
				yObj.get("type") === "group"
					? (yObj.get("childIds") as string | undefined)
					: undefined;
			if (childIdsJson) {
				const childIds = JSON.parse(childIdsJson) as string[];
				const idx = childIds.indexOf(pathId);
				if (idx !== -1) {
					childIds.splice(idx, 1, ...newIds);
					this.setChildIds(yObj, childIds);
				}
			}

			// A clip mask that got replaced keeps clipping through its leading
			// run; the remaining runs become ordinary siblings. Without this the
			// reference dangles and the clip silently stops applying.
			if (yObj.get("clipPathId") === pathId) {
				yObj.set("clipPathId", newIds[0]);
			}
		}
	}

	/**
	 * Merge two paths at their endpoints into a single continuous path.
	 * Deletes both original paths and creates one merged path.
	 */
	public mergePaths(
		layerId: string,
		pathIdA: string,
		endpointA: "start" | "end",
		pathIdB: string,
		endpointB: "start" | "end",
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yPathA = this.yObjects.get(pathIdA);
			const yPathB = this.yObjects.get(pathIdB);
			if (!yPathA || !yPathB) {
				console.warn(
					`Path not found in yObjects: ${!yPathA ? pathIdA : pathIdB}`,
				);
				return;
			}

			const pathA = yMapToObject(yPathA) as Path;
			const pathB = yMapToObject(yPathB) as Path;
			if (pathA.type !== "path" || pathB.type !== "path") {
				console.warn("One or both objects are not paths");
				return;
			}

			// Determine which path is frontmost (higher index = rendered on top)
			const yLayer = this.findYLayer(layerId);
			let frontmostPath: Path | undefined;
			let frontId: string | undefined;
			let backId: string | undefined;

			if (yLayer) {
				const yElementIds = this.getYElementIds(yLayer);
				if (yElementIds) {
					let idxA = -1;
					let idxB = -1;
					for (let i = 0; i < yElementIds.length; i++) {
						const eid = yElementIds.get(i);
						if (eid === pathIdA) idxA = i;
						if (eid === pathIdB) idxB = i;
					}
					if (idxA >= 0 && idxB >= 0) {
						frontmostPath = idxA > idxB ? pathA : pathB;
						frontId = idxA > idxB ? pathIdA : pathIdB;
						backId = idxA > idxB ? pathIdB : pathIdA;
					}
				}
			}

			const merged = mergePathsAtEndpoints(
				pathA,
				endpointA,
				pathB,
				endpointB,
				frontmostPath,
			);

			// Add merged path to yObjects
			this.yObjects.set(merged.id, this.objectToYMap(merged));

			// Place merged path at the frontmost path's position in elementIds
			if (yLayer) {
				const yElementIds = this.getYElementIds(yLayer);
				if (yElementIds) {
					const replaceId = frontId ?? pathIdA;
					const removeId = backId ?? pathIdB;

					// Replace frontmost with merged
					for (let i = 0; i < yElementIds.length; i++) {
						if (yElementIds.get(i) === replaceId) {
							yElementIds.delete(i, 1);
							yElementIds.insert(i, [merged.id]);
							break;
						}
					}
					// Remove the other path
					for (let i = 0; i < yElementIds.length; i++) {
						if (yElementIds.get(i) === removeId) {
							yElementIds.delete(i, 1);
							break;
						}
					}
				}
			}

			// Update group childIds for both paths
			const replaceInGroupId = frontId ?? pathIdA;
			const removeFromGroupId = backId ?? pathIdB;
			for (const [_id, yObj] of this.yObjects.entries()) {
				if (yObj.get("type") === "group") {
					const childIdsJson = yObj.get("childIds") as string | undefined;
					if (!childIdsJson) continue;

					const childIds = JSON.parse(childIdsJson) as string[];
					const idxReplace = childIds.indexOf(replaceInGroupId);
					const idxRemove = childIds.indexOf(removeFromGroupId);

					if (idxReplace !== -1 || idxRemove !== -1) {
						if (idxReplace !== -1) {
							childIds[idxReplace] = merged.id;
						}
						if (idxRemove !== -1) {
							childIds.splice(idxRemove, 1);
						}
						this.setChildIds(yObj, childIds);
					}
				}
			}

			// Remove both original paths
			this.yObjects.delete(pathIdA);
			this.yObjects.delete(pathIdB);
		}, origin);
	}

	// --- Group Operations ---

	/**
	 * Create a group from elements in a layer or parent group.
	 * Normalized: children are removed from their parent and stored in group.childIds.
	 */
	public groupElements(
		parentId: string,
		elementIds: string[],
		origin?: unknown,
	): string | null {
		let groupId: string | null = null;

		this.ydoc.transact(() => {
			const yLayer = this.findYLayer(parentId);
			const yElementIds = yLayer ? this.getYElementIds(yLayer) : null;
			const yParent = yLayer ? undefined : this.yObjects.get(parentId);
			const childIdsJson = yParent?.get("childIds") as string | undefined;
			const childIds = yElementIds
				? yElementIds.toArray()
				: childIdsJson
					? (JSON.parse(childIdsJson) as string[])
					: null;
			if (!childIds || elementIds.length < 2) return;

			const selectedSet = new Set(
				elementIds.filter((id) => this.yObjects.has(id)),
			);
			if (selectedSet.size < 2) return;
			const indicesToRemove = childIds
				.map((id, index) => (selectedSet.has(id) ? index : -1))
				.filter((index) => index !== -1);
			if (indicesToRemove.length < 2) return;
			const minIndex = indicesToRemove.at(0);
			if (minIndex == null) return;

			const groupedChildIds = elementIds.filter((id) => selectedSet.has(id));
			groupId = `group-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
			const group: Group = {
				type: "group",
				id: groupId,
				childIds: groupedChildIds,
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				filters: [createDefaultContentAppearance()],
			};
			this.yObjects.set(groupId, this.objectToYMap(group));

			const deletedBefore = indicesToRemove.filter(
				(index) => index < minIndex,
			).length;
			const insertAt = minIndex - deletedBefore;

			if (yElementIds) {
				for (const index of indicesToRemove.toReversed()) {
					yElementIds.delete(index, 1);
				}
				yElementIds.insert(insertAt, [groupId]);
				return;
			}

			const remainingIds = childIds.filter(
				(_, index) => !indicesToRemove.includes(index),
			);
			remainingIds.splice(insertAt, 0, groupId);
			if (!yParent) return;
			this.setChildIds(yParent, remainingIds);
		}, origin);

		return groupId;
	}

	/**
	 * Convert a text element into an outlined group in a single transaction.
	 * Adds all paths to yObjects (not layer.elementIds), creates the group,
	 * hides the original text element, and replaces the text element's position
	 * in the layer with the group.
	 */
	public outlineTextElement(
		layerId: string,
		textElementId: string,
		paths: AnyArtObject[],
		group: Group,
	): void {
		this.ydoc.transact(() => {
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const yElementIds = this.getYElementIds(yLayer);
			if (!yElementIds) return;

			// Find text element's index in layer
			let textIndex = -1;
			for (let i = 0; i < yElementIds.length; i++) {
				if (yElementIds.get(i) === textElementId) {
					textIndex = i;
					break;
				}
			}
			if (textIndex === -1) return;

			// Add all paths to yObjects (NOT to layer.elementIds)
			for (const path of paths) {
				this.yObjects.set(path.id, this.objectToYMap(path));
			}

			// Add group to yObjects
			this.yObjects.set(group.id, this.objectToYMap(group));

			// Hide original text element
			const yText = this.yObjects.get(textElementId);
			if (yText) {
				yText.set("visible", false);
			}

			// Replace text element in layer.elementIds with group
			yElementIds.delete(textIndex, 1);
			yElementIds.insert(textIndex, [group.id]);
		});
	}

	/**
	 * Ungroup a group in a layer or parent group.
	 * Normalized: children replace the group in its parent's elementIds or childIds.
	 */
	public ungroupElements(parentId: string, groupId: string): void {
		this.ydoc.transact(() => {
			const yGroup = this.yObjects.get(groupId);
			if (!yGroup) return;

			const childIdsJson = yGroup.get("childIds") as string | undefined;
			const childIds: string[] = childIdsJson ? JSON.parse(childIdsJson) : [];

			const yLayer = this.findYLayer(parentId);
			if (yLayer) {
				const yElementIds = this.getYElementIds(yLayer);
				if (!yElementIds) return;

				const groupIndex = yElementIds.toArray().indexOf(groupId);
				if (groupIndex === -1) return;

				yElementIds.delete(groupIndex, 1);
				if (childIds.length > 0) {
					yElementIds.insert(groupIndex, childIds);
				}
			} else {
				const yParent = this.yObjects.get(parentId);
				const parentChildIdsJson = yParent?.get("childIds") as
					| string
					| undefined;
				if (!yParent || !parentChildIdsJson) return;

				const parentChildIds: string[] = JSON.parse(parentChildIdsJson);
				const groupIndex = parentChildIds.indexOf(groupId);
				if (groupIndex === -1) return;

				parentChildIds.splice(groupIndex, 1, ...childIds);
				this.setChildIds(yParent, parentChildIds);
			}

			this.yObjects.delete(groupId);
		});
	}

	/**
	 * Extract a child element from a group and add it back to layer elementIds.
	 */
	public extractChildFromGroup(
		groupId: string,
		childId: string,
		layerId: string,
		insertIndex?: number,
	): void {
		this.ydoc.transact(() => {
			const yGroup = this.yObjects.get(groupId);
			if (!yGroup) return;

			const childIdsJson = yGroup.get("childIds") as string | undefined;
			const childIds: string[] = childIdsJson ? JSON.parse(childIdsJson) : [];
			const newChildIds = childIds.filter((id) => id !== childId);
			this.setChildIds(yGroup, newChildIds);

			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const elementIds = this.getYElementIds(yLayer);
			if (!elementIds) return;

			if (insertIndex != null) {
				elementIds.insert(insertIndex, [childId]);
			} else {
				elementIds.push([childId]);
			}
		});
	}

	/**
	 * Reorder children within a group's childIds.
	 */
	public reorderGroupChildren(
		groupId: string,
		fromIndex: number,
		toIndex: number,
	): void {
		this.ydoc.transact(() => {
			const yGroup = this.yObjects.get(groupId);
			if (!yGroup) return;

			const childIdsJson = yGroup.get("childIds") as string | undefined;
			const childIds: string[] = childIdsJson ? JSON.parse(childIdsJson) : [];
			if (fromIndex < 0 || fromIndex >= childIds.length) return;
			if (toIndex < 0 || toIndex >= childIds.length) return;

			const [moved] = childIds.splice(fromIndex, 1);
			childIds.splice(toIndex, 0, moved);
			this.setChildIds(yGroup, childIds);
		});
	}

	/**
	 * Extract a source out of a blend and restore it into a layer's elementIds.
	 * The caller guarantees >= 2 sources remain (otherwise it uses releaseBlend
	 * instead). Bakes the blend's transform into the extracted source only when
	 * non-identity, mirroring releaseBlend, so it lands where it was drawn.
	 */
	public extractChildFromBlend(
		blendId: string,
		childId: string,
		layerId: string,
		insertIndex?: number,
	): void {
		this.ydoc.transact(() => {
			const yBlend = this.yObjects.get(blendId);
			if (!yBlend) return;

			const objectIdsJson = yBlend.get("objectIds") as string | undefined;
			const objectIds: string[] = objectIdsJson
				? JSON.parse(objectIdsJson)
				: [];
			const newObjectIds = objectIds.filter((id) => id !== childId);
			if (newObjectIds.length === objectIds.length) return;
			yBlend.set("objectIds", JSON.stringify(newObjectIds));

			// Keep the paint order (renderOrder) in sync when present.
			const renderOrderJson = yBlend.get("renderOrder") as string | undefined;
			if (renderOrderJson) {
				const renderOrder: string[] = JSON.parse(renderOrderJson);
				yBlend.set(
					"renderOrder",
					JSON.stringify(renderOrder.filter((id) => id !== childId)),
				);
			}

			const blendTransform = yBlend.has("transform")
				? (JSON.parse(yBlend.get("transform") as string) as ElementTransform)
				: null;
			if (blendTransform && !isIdentityTransform(blendTransform)) {
				const yObj = this.yObjects.get(childId);
				if (yObj) {
					const st = yObj.has("transform")
						? (JSON.parse(yObj.get("transform") as string) as ElementTransform)
						: createIdentityTransform();
					yObj.set(
						"transform",
						JSON.stringify(composeTransforms(blendTransform, st)),
					);
				}
			}

			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;
			const elementIds = this.getYElementIds(yLayer);
			if (!elementIds) return;
			if (insertIndex != null) {
				elementIds.insert(insertIndex, [childId]);
			} else {
				elementIds.push([childId]);
			}
		});
	}

	/**
	 * Reorder a blend's front-to-back paint order (renderOrder). Only the paint
	 * stacking changes; objectIds (the morph chain, key positions and intermediate
	 * geometry) is untouched. renderOrder defaults to objectIds order when unset.
	 */
	public reorderBlendChildren(
		blendId: string,
		fromIndex: number,
		toIndex: number,
	): void {
		this.ydoc.transact(() => {
			const yBlend = this.yObjects.get(blendId);
			if (!yBlend) return;

			const objectIdsJson = yBlend.get("objectIds") as string | undefined;
			const objectIds: string[] = objectIdsJson
				? JSON.parse(objectIdsJson)
				: [];
			const renderOrderJson = yBlend.get("renderOrder") as string | undefined;
			const order: string[] = renderOrderJson
				? JSON.parse(renderOrderJson)
				: [...objectIds];
			if (fromIndex < 0 || fromIndex >= order.length) return;
			if (toIndex < 0 || toIndex >= order.length) return;

			const [moved] = order.splice(fromIndex, 1);
			order.splice(toIndex, 0, moved);
			yBlend.set("renderOrder", JSON.stringify(order));
		});
	}

	/**
	 * Add element to a group's childIds and remove from layer elementIds
	 */
	public addElementToGroup(
		layerId: string,
		groupId: string,
		elementId: string,
		origin?: unknown,
		insertIndex?: number,
	): void {
		this.ydoc.transact(() => {
			// Update group's childIds
			const yGroup = this.yObjects.get(groupId);
			if (!yGroup) return;

			const childIdsJson = yGroup.get("childIds") as string | undefined;
			const childIds: string[] = childIdsJson ? JSON.parse(childIdsJson) : [];
			if (insertIndex === undefined) {
				childIds.push(elementId);
			} else {
				childIds.splice(
					Math.max(0, Math.min(insertIndex, childIds.length)),
					0,
					elementId,
				);
			}
			this.setChildIds(yGroup, childIds);

			// Remove elementId from layer's elementIds
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const yElementIds = this.getYElementIds(yLayer);
			if (!yElementIds) return;

			for (let i = 0; i < yElementIds.length; i++) {
				if (yElementIds.get(i) === elementId) {
					yElementIds.delete(i, 1);
					break;
				}
			}
		}, origin);
	}

	/**
	 * Add an element as a source to a CompoundPath.
	 * Inserts into sources (appends without insertIndex) with default op="union"
	 * and removes the element from the layer's elementIds.
	 */
	public addSourceToCompoundPath(
		layerId: string,
		compoundPathId: string,
		elementId: string,
		op: string = "union",
		origin?: unknown,
		insertIndex?: number,
	): void {
		this.ydoc.transact(() => {
			const yCompound = this.yObjects.get(compoundPathId);
			if (!yCompound) return;

			const sourcesJson = yCompound.get("sources") as string | undefined;
			const sources: Array<{ id: string; op: string }> = sourcesJson
				? JSON.parse(sourcesJson)
				: [];
			sources.splice(
				Math.max(0, Math.min(insertIndex ?? sources.length, sources.length)),
				0,
				{ id: elementId, op },
			);
			yCompound.set("sources", JSON.stringify(sources));

			// Remove elementId from layer's elementIds
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const yElementIds = this.getYElementIds(yLayer);
			if (!yElementIds) return;

			for (let i = 0; i < yElementIds.length; i++) {
				if (yElementIds.get(i) === elementId) {
					yElementIds.delete(i, 1);
					break;
				}
			}
		}, origin);
	}

	/**
	 * Extract a source from a CompoundPath back to the layer's top-level elements.
	 * Unlike removeSourceFromCompoundPath, this preserves the element in yObjects.
	 */
	public extractSourceFromCompoundPath(
		compoundPathId: string,
		elementId: string,
		layerId: string,
		insertIndex?: number,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yCompound = this.yObjects.get(compoundPathId);
			if (!yCompound) return;

			const sourcesJson = yCompound.get("sources") as string | undefined;
			const sources: Array<{ id: string; op: string }> = sourcesJson
				? JSON.parse(sourcesJson)
				: [];
			const filtered = sources.filter((s) => s.id !== elementId);
			yCompound.set("sources", JSON.stringify(filtered));
			yCompound.set("computedSegments", "[]");

			// Add element back to layer's elementIds
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;

			const elementIds = this.getYElementIds(yLayer);
			if (!elementIds) return;

			if (insertIndex != null) {
				elementIds.insert(insertIndex, [elementId]);
			} else {
				elementIds.push([elementId]);
			}
		}, origin);
	}

	/**
	 * Reorder sources in a CompoundPath by swapping two indices.
	 */
	public reorderCompoundPathSource(
		compoundPathId: string,
		fromIndex: number,
		toIndex: number,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yCompound = this.yObjects.get(compoundPathId);
			if (!yCompound) return;

			const sourcesJson = yCompound.get("sources") as string | undefined;
			const sources: Array<{ id: string; op: string }> = sourcesJson
				? JSON.parse(sourcesJson)
				: [];

			if (
				fromIndex < 0 ||
				fromIndex >= sources.length ||
				toIndex < 0 ||
				toIndex >= sources.length
			)
				return;

			const temp = sources[fromIndex];
			sources[fromIndex] = sources[toIndex];
			sources[toIndex] = temp;
			yCompound.set("sources", JSON.stringify(sources));
		}, origin);
	}

	/**
	 * Set clip path for a group
	 */
	public setClipPath(
		_layerId: string,
		groupId: string,
		clipPathId: string | null,
	): void {
		this.ydoc.transact(() => {
			const yGroup = this.yObjects.get(groupId);
			if (!yGroup) return;

			if (clipPathId === null) {
				yGroup.delete("clipPathId");
			} else {
				yGroup.set("clipPathId", clipPathId);
			}
		});
	}

	// --- Compound Path Operations ---

	/**
	 * Create a compound path. Absorbs its sources from their parent container
	 * (a layer id or a group id) and inserts the compound at the topmost
	 * absorbed element's position.
	 */
	public createCompoundPath(
		parentId: string,
		compoundPath: CompoundPath,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			this.yObjects.set(compoundPath.id, this.objectToYMap(compoundPath));
			this.absorbIntoContainer(
				parentId,
				new Set(compoundPath.sources.map((s) => s.id)),
				compoundPath.id,
			);
		}, origin);
	}

	// --- Blend Operations ---

	/**
	 * Create a blend. Absorbs source objects (and an optional spine source) from
	 * their parent container — they stay in yObjects so release can restore them —
	 * and inserts the blend at the topmost absorbed element's position. `parentId`
	 * is either a layer id (sources are top-level) or a group id (sources are that
	 * group's children).
	 */
	public createBlend(parentId: string, blend: BlendObject): void {
		this.ydoc.transact(() => {
			this.yObjects.set(blend.id, this.objectToYMap(blend));

			const absorbed = new Set<string>(blend.objectIds);
			if (blend.spineSourceId) absorbed.add(blend.spineSourceId);
			this.absorbIntoContainer(parentId, absorbed, blend.id);
		});
	}

	/**
	 * Splice `absorbed` out of the parent container (layer elementIds Y.Array or
	 * group childIds JSON scalar) and insert `containerId` at the first absorbed
	 * slot. `parentId` is the validated common container. Shared by blend/repeat.
	 */
	private absorbIntoContainer(
		parentId: string,
		absorbed: ReadonlySet<string>,
		containerId: string,
	): void {
		const yLayer = this.findYLayer(parentId);
		if (yLayer) {
			const yElementIds = this.getYElementIds(yLayer);
			if (yElementIds)
				spliceAbsorbedIntoYArray(yElementIds, absorbed, containerId);
			return;
		}

		const yGroup = this.yObjects.get(parentId);
		if (!yGroup) return;
		const childIds: string[] = JSON.parse(
			(yGroup.get("childIds") as string | undefined) ?? "[]",
		);
		yGroup.set(
			"childIds",
			JSON.stringify(spliceAbsorbedIntoArray(childIds, absorbed, containerId)),
		);
	}

	/**
	 * Absorb the source elements into a Repeat and add it, mirroring createBlend.
	 * The sources stay in document.objects but leave the parent container, so the
	 * repeat is the only thing that renders them.
	 */
	public createRepeat(parentId: string, repeat: RepeatObject): void {
		this.ydoc.transact(() => {
			this.yObjects.set(repeat.id, this.objectToYMap(repeat));
			this.absorbIntoContainer(parentId, new Set(repeat.sourceIds), repeat.id);
		});
	}

	/** Create a mesh warp container: absorb its children and insert it in their place. */
	public createMeshWarp(parentId: string, mesh: MeshArtObject): void {
		this.ydoc.transact(() => {
			this.yObjects.set(mesh.id, this.objectToYMap(mesh));
			this.absorbIntoContainer(parentId, new Set(mesh.childIds), mesh.id);
		});
	}

	/**
	 * Replace `shapeId` in `parentId` with `mesh`, absorbing `mesh.childIds` as
	 * its content. A shape that is itself a mesh warp hands its former children
	 * back to the parent, right before the new mesh and untouched by the warp;
	 * `restoredTransforms` are their transforms in the parent's space, solved
	 * by the caller through the shape's transform. Returns false without writing when
	 * the parent, the shape or any content element is missing.
	 */
	public replaceShapeWithMeshWarp(
		parentId: string,
		shapeId: string,
		mesh: MeshArtObject,
		restoredTransforms: ReadonlyMap<string, ElementTransform>,
		origin?: unknown,
	): boolean {
		const yShape = this.yObjects.get(shapeId);
		const yLayer = this.findYLayer(parentId);
		const yGroup = yLayer ? null : this.yObjects.get(parentId);
		if (!yShape || (!yLayer && !yGroup)) return false;
		if (!mesh.childIds.every((id) => this.yObjects.has(id))) return false;

		const parentIds: string[] = yLayer
			? this.getYElementIds(yLayer).toArray()
			: JSON.parse((yGroup?.get("childIds") as string | undefined) ?? "[]");
		if (!parentIds.includes(shapeId)) return false;

		const content = new Set(mesh.childIds);
		const restoreIds: string[] =
			yShape.get("type") === "mesh"
				? JSON.parse((yShape.get("childIds") as string | undefined) ?? "[]")
				: [];
		const replacement = [...restoreIds, mesh.id];

		const effectiveTransforms =
			this.resolveEffectiveTransforms(restoredTransforms);
		this.ydoc.transact(() => {
			this.writeResolvedElementUpdates(effectiveTransforms);
			this.yObjects.set(mesh.id, this.objectToYMap(mesh));
			if (yLayer) {
				const yElementIds = this.getYElementIds(yLayer);
				for (let i = yElementIds.length - 1; i >= 0; i--) {
					const id = yElementIds.get(i);
					if (id === shapeId) {
						yElementIds.delete(i, 1);
						yElementIds.insert(i, replacement);
					} else if (content.has(id)) {
						yElementIds.delete(i, 1);
					}
				}
			} else if (yGroup) {
				this.setChildIds(
					yGroup,
					parentIds.flatMap((id) =>
						id === shapeId ? replacement : content.has(id) ? [] : [id],
					),
				);
			}
			this.yObjects.delete(shapeId);
		}, origin);
		return true;
	}

	/**
	 * Release a mesh warp container: restore its absorbed children (untouched —
	 * the warp is non-destructive) and delete the container, mirroring
	 * releaseRepeat. `childTransforms` are the children's transforms in the
	 * parent's space, solved by the caller through the mesh's transform. `outline`,
	 * already in the parent's space, is registered and placed right below the
	 * children.
	 */
	public releaseMeshWarp(
		meshId: string,
		childTransforms: ReadonlyMap<string, ElementTransform>,
		outline?: Path,
	): void {
		const effectiveTransforms =
			this.resolveEffectiveTransforms(childTransforms);
		this.ydoc.transact(() => {
			const yMesh = this.yObjects.get(meshId);
			if (!yMesh) return;
			const childIdsRaw = yMesh.get("childIds") as string | undefined;
			const restoreIds: string[] = childIdsRaw ? JSON.parse(childIdsRaw) : [];
			this.writeResolvedElementUpdates(effectiveTransforms);
			if (outline) this.yObjects.set(outline.id, this.objectToYMap(outline));
			this.restoreAbsorbedAndDeleteContainer(
				meshId,
				outline ? [outline.id, ...restoreIds] : restoreIds,
				null,
			);
		});
	}

	/**
	 * Release a repeat: restore its absorbed source objects at the repeat's
	 * position and delete the repeat, mirroring releaseBlend.
	 */
	public releaseRepeat(repeatId: string): void {
		this.ydoc.transact(() => {
			const yRepeat = this.yObjects.get(repeatId);
			if (!yRepeat) return;
			const sourceIdsRaw = yRepeat.get("sourceIds") as string | undefined;
			const restoreIds: string[] = sourceIdsRaw ? JSON.parse(sourceIdsRaw) : [];
			const repeatTransform = yRepeat.has("transform")
				? (JSON.parse(yRepeat.get("transform") as string) as ElementTransform)
				: null;
			this.restoreAbsorbedAndDeleteContainer(
				repeatId,
				restoreIds,
				repeatTransform,
			);
		});
	}

	/**
	 * Release a blend: delete the blend object and restore its absorbed source
	 * objects (and spine source) at the blend's position, into whichever container
	 * holds the blend (layer elementIds or group childIds).
	 */
	public releaseBlend(blendId: string): void {
		this.ydoc.transact(() => {
			const yBlend = this.yObjects.get(blendId);
			if (!yBlend) return;
			const objectIdsRaw = yBlend.get("objectIds") as string | undefined;
			const spineSourceId = yBlend.get("spineSourceId") as string | undefined;
			const objectIds: string[] = objectIdsRaw ? JSON.parse(objectIdsRaw) : [];
			const restoreIds = spineSourceId
				? [...objectIds, spineSourceId]
				: objectIds;
			const blendTransform = yBlend.has("transform")
				? (JSON.parse(yBlend.get("transform") as string) as ElementTransform)
				: null;
			this.restoreAbsorbedAndDeleteContainer(
				blendId,
				restoreIds,
				blendTransform,
			);
		});
	}

	private resolveEffectiveElementUpdates(
		elementId: string,
		updates: Partial<AnyArtObject>,
	): Partial<AnyArtObject> | null {
		let candidate: Partial<AnyArtObject> | null = updates;
		const intercept = this.callbacks.interceptElementMutation;
		if (intercept) {
			try {
				candidate = intercept(elementId, updates);
			} catch (error) {
				console.error("interceptElementMutation threw:", error);
			}
		}
		return candidate && Object.keys(candidate).length > 0 ? candidate : null;
	}

	private resolveEffectiveElementUpdateList(
		elementUpdates: ReadonlyArray<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}>,
	): Array<{
		elementId: string;
		updates: Partial<AnyArtObject>;
	}> {
		const effective: Array<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}> = [];
		for (const { elementId, updates } of elementUpdates) {
			const next = this.resolveEffectiveElementUpdates(elementId, updates);
			if (next) effective.push({ elementId, updates: next });
		}
		return effective;
	}

	private resolveEffectiveTransforms(
		transforms: ReadonlyMap<string, ElementTransform>,
	): Array<{
		elementId: string;
		updates: Partial<AnyArtObject>;
	}> {
		const effective: Array<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}> = [];
		for (const [elementId, transform] of transforms) {
			const next = this.resolveEffectiveElementUpdates(elementId, {
				transform,
			});
			if (next) effective.push({ elementId, updates: next });
		}
		return effective;
	}

	private writeResolvedElementUpdates(
		effectiveList: ReadonlyArray<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}>,
	): void {
		for (const { elementId, updates } of effectiveList) {
			const yObj = this.yObjects.get(elementId);
			if (!yObj) continue;
			writeElementUpdates(yObj, updates);
		}
	}

	/**
	 * Restore a container's absorbed source objects at the container's slot in
	 * whichever parent holds it (layer elementIds Y.Array or group childIds JSON
	 * scalar), then delete the container. Shared by releaseBlend/releaseRepeat.
	 *
	 * `containerTransform` is baked into the restored sources so they land where
	 * the container was drawn: the container's transform is applied at render time
	 * (via its transform index or, for repeat, its instance blit), but the
	 * absorbed sources' stored transforms do not include it — without this,
	 * releasing a moved container snaps the sources back to their pre-absorb spot.
	 */
	private restoreAbsorbedAndDeleteContainer(
		containerId: string,
		restoreIds: string[],
		containerTransform: ElementTransform | null,
	): void {
		if (containerTransform && !isIdentityTransform(containerTransform)) {
			for (const id of restoreIds) {
				const yObj = this.yObjects.get(id);
				if (!yObj) continue;
				const st = yObj.has("transform")
					? (JSON.parse(yObj.get("transform") as string) as ElementTransform)
					: createIdentityTransform();
				yObj.set(
					"transform",
					JSON.stringify(composeTransforms(containerTransform, st)),
				);
			}
		}

		// Layer parent: restore into elementIds (Y.Array).
		for (let li = 0; li < this.yLayers.length; li++) {
			const yLayer = this.yLayers.get(li);
			const yElementIds = yLayer ? this.getYElementIds(yLayer) : null;
			if (!yElementIds) continue;
			for (let i = 0; i < yElementIds.length; i++) {
				if (yElementIds.get(i) === containerId) {
					yElementIds.delete(i, 1);
					yElementIds.insert(i, restoreIds);
					this.yObjects.delete(containerId);
					return;
				}
			}
		}

		// Group parent: restore into childIds (JSON scalar). Locate first,
		// then mutate, to avoid editing yObjects mid-iteration.
		let targetGroup: YObjectMap | null = null;
		let targetChildIds: string[] | null = null;
		let targetIndex = -1;
		for (const [, yObj] of this.yObjects.entries()) {
			if (yObj.get("type") !== "group") continue;
			const childIds: string[] = JSON.parse(
				(yObj.get("childIds") as string | undefined) ?? "[]",
			);
			const idx = childIds.indexOf(containerId);
			if (idx !== -1) {
				targetGroup = yObj;
				targetChildIds = childIds;
				targetIndex = idx;
				break;
			}
		}
		if (targetGroup && targetChildIds && targetIndex !== -1) {
			targetChildIds.splice(targetIndex, 1, ...restoreIds);
			this.setChildIds(targetGroup, targetChildIds);
			this.yObjects.delete(containerId);
		}
	}

	/**
	 * Replace a blend's spine. Absorbs the new spine source from the layer and
	 * drops the previous spine (an absorbed guide — restoring it to the layer
	 * would draw it as content; keeping it would accumulate orphans on re-replace).
	 */
	public replaceBlendSpine(
		layerId: string,
		blendId: string,
		newSpineSourceId: string,
	): void {
		this.ydoc.transact(() => {
			const yBlend = this.yObjects.get(blendId);
			if (!yBlend) return;

			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;
			const yElementIds = this.getYElementIds(yLayer);
			if (!yElementIds) return;

			const previousSpineSourceId = yBlend.get("spineSourceId") as
				| string
				| undefined;

			for (let i = 0; i < yElementIds.length; i++) {
				if (yElementIds.get(i) === newSpineSourceId) {
					yElementIds.delete(i, 1);
					break;
				}
			}

			if (previousSpineSourceId && previousSpineSourceId !== newSpineSourceId) {
				this.yObjects.delete(previousSpineSourceId);
			}

			yBlend.set("spineSourceId", newSpineSourceId);
		});
	}

	// --- Undo/Redo ---

	/**
	 * Undo the last change
	 */
	public undo(): void {
		this.runUndoRedo(() => this.undoManager.undo());
	}

	/**
	 * Redo the last undone change
	 */
	public redo(): void {
		this.runUndoRedo(() => this.undoManager.redo());
	}

	private runUndoRedo(step: () => void): void {
		this.isUndoRedoInProgress = true;
		const changedIds = new Set<string>();
		this.undoRedoChangedIds = changedIds;
		try {
			step();
		} finally {
			this.undoRedoChangedIds = null;
			queueMicrotask(() => {
				this.isUndoRedoInProgress = false;
			});
		}
		if (changedIds.size > 0) {
			this.callbacks.onUndoRedoObjectsChanged?.(changedIds);
		}
	}

	/**
	 * Stop undo capture grouping so subsequent edits become a new stack item.
	 */
	public stopUndoCapture(): void {
		stopUndoCapture(this.undoManager);
	}

	/** Merge every edit until endUndoGroup into one history entry. */
	public beginUndoGroup(): void {
		beginUndoGroup(this.undoManager);
	}

	/** Close the group beginUndoGroup opened. */
	public endUndoGroup(): void {
		endUndoGroup(this.undoManager);
	}

	/**
	 * Check if undo is available
	 */
	public canUndo(): boolean {
		return this.undoManager.canUndo();
	}

	/**
	 * Check if redo is available
	 */
	public canRedo(): boolean {
		return this.undoManager.canRedo();
	}

	/**
	 * Clear undo/redo history
	 */
	public clearUndoHistory(): void {
		this.undoManager.clear();
		this.notifyUndoRedoStateChange();
	}

	/**
	 * Build a session-scoped UndoManager that tracks only the supplied origin
	 * markers and ignores `null`-origin (main-document) operations. The main
	 * UndoManager — which only tracks `null` — therefore never records the
	 * session's edits, and the returned manager never records edits outside
	 * the session.
	 *
	 * Used by PaplicoPatternEdit: every transient operation runs under
	 * `PATTERN_EDIT_ORIGIN`, this manager observes them, and gets destroyed
	 * (clear()'d) on commit / cancel.
	 */
	public createSessionUndoManager(
		trackedOrigins: ReadonlySet<unknown>,
	): UndoManager {
		return new UndoManager(
			[
				this.yObjects,
				this.yLayers,
				this.yLayerTree,
				this.yArtboards,
				this.yDefs,
			],
			{
				captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
				trackedOrigins: new Set(trackedOrigins),
			},
		);
	}

	/**
	 * Notify callback of undo/redo state change
	 */
	private notifyUndoRedoStateChange(): void {
		this.callbacks.onUndoRedoStateChange?.(this.canUndo(), this.canRedo());
	}

	// --- Artboard Operations ---

	/**
	 * Add an artboard
	 */
	public addArtboard(artboard: Artboard): void {
		this.ydoc.transact(() => {
			this.yArtboards.push([artboard]);
		});
	}

	/**
	 * Update an artboard
	 */
	public updateArtboard(id: string, updates: Partial<Artboard>): void {
		this.ydoc.transact(() => {
			if (!writeArtboardUpdates(this.yArtboards, id, updates)) {
				console.warn(`Artboard not found: ${id}`);
			}
		});
	}

	/**
	 * Commit artboard move + element moves in a single Yjs transaction.
	 * Used by ArtboardTool on pointer up to batch all changes at once.
	 */
	public commitArtboardMove(
		artboardId: string,
		artboardUpdates: Partial<Artboard>,
		elementMoves: Array<{
			elementId: string;
			updates: Partial<AnyArtObject>;
		}>,
	): void {
		const effectiveMoves = this.resolveEffectiveElementUpdateList(elementMoves);

		this.ydoc.transact(() => {
			writeArtboardUpdates(this.yArtboards, artboardId, artboardUpdates);
			this.writeResolvedElementUpdates(effectiveMoves);
		}, undefined);
	}

	/**
	 * Delete an artboard
	 */
	public deleteArtboard(id: string): void {
		this.ydoc.transact(() => {
			const artboards = this.yArtboards.toArray();
			const index = artboards.findIndex((a) => a.id === id);
			if (index !== -1) {
				this.yArtboards.delete(index, 1);
			} else {
				console.warn(`Artboard not found for deletion: ${id}`);
			}
		});
	}

	// --- File Operations ---

	/**
	 * Add a document resource (`file`, `linked`, or `external`). For binary
	 * resources, returns the uid of a resource already holding the same bytes
	 * with the same link, or the new uid. A linked file and an embedded one
	 * stay apart even when their bytes match, so adding one never changes what
	 * the other is linked to.
	 */
	public addResource(resource: DocumentResource): string {
		if (resource.type === "external") {
			const existing = this.yResources.get(resource.uid);
			if (
				existing &&
				typeof existing === "object" &&
				isSameExternalResource(existing, resource)
			) {
				return resource.uid;
			}
			if (this.fileSourcePaths.delete(resource.uid)) {
				this.syncFileSourcePaths();
			}
			writeDocumentResource(this.yResources, resource);
			return resource.uid;
		}

		const sourcePath =
			resource.type === "linked" ? resource.sourcePath : undefined;
		for (const [uid, existing] of this.yResources.entries()) {
			if (
				existing &&
				typeof existing === "object" &&
				existing.type === "file" &&
				existing.hash === resource.hash &&
				this.fileSourcePaths.get(uid) === sourcePath
			) {
				return uid;
			}
		}

		writeDocumentResource(this.yResources, resource);
		if (sourcePath) {
			this.fileSourcePaths.set(resource.uid, sourcePath);
			this.syncFileSourcePaths();
		}
		return resource.uid;
	}

	/** Where a binary resource is linked from on this device, or `null`. */
	public getFileSourcePath(uid: string): string | null {
		return this.fileSourcePaths.get(uid) ?? null;
	}

	/** Sets where a binary resource is linked from. `null` unlinks it. */
	public setFileSourcePath(uid: string, sourcePath: string | null): void {
		if ((this.fileSourcePaths.get(uid) ?? null) === sourcePath) return;

		if (sourcePath === null) this.fileSourcePaths.delete(uid);
		else this.fileSourcePaths.set(uid, sourcePath);
		this.syncFileSourcePaths();
	}

	/** Removes resources along with their links. */
	public removeFiles(uids: readonly string[]): void {
		if (uids.length === 0) return;

		// The sync the resource removal triggers reads the links, so they go first.
		for (const uid of uids) this.fileSourcePaths.delete(uid);
		this.ydoc.transact(() => {
			for (const uid of uids) {
				this.yResources.delete(uid);
				this.yLegacyFiles.delete(uid);
			}
		});
	}

	/** Forgets every link, for a document that came from somewhere else. */
	public clearFileSourcePaths(): void {
		if (this.fileSourcePaths.size === 0) return;

		this.fileSourcePaths.clear();
		this.syncFileSourcePaths();
	}

	/**
	 * Carries a source path change to the document the UI reads. The paths
	 * live outside the Y.Doc, so no Yjs update announces them: outside a
	 * transaction the sync runs here, and inside one it runs when the
	 * transaction ends without having changed the Y.Doc.
	 */
	private syncFileSourcePaths(): void {
		this.needsFullSync = true;
		if (!this.ydoc._transaction) {
			this.syncYjsToValtio();
			return;
		}

		this.ydoc.once("afterAllTransactions", () => {
			if (this.needsFullSync) this.syncYjsToValtio();
		});
	}

	public addSvgImport(
		layerId: string,
		objects: Map<string, AnyArtObject>,
		files: BinaryDocumentResource[],
		topLevelIds: string[],
		defs: DefEntry[],
	): void {
		if (topLevelIds.length === 0) return;
		this.ydoc.transact(() => {
			for (const file of files) writeDocumentResource(this.yResources, file);
			for (const [, obj] of objects) {
				this.yObjects.set(obj.id, this.objectToYMap(obj));
			}
			// Pattern defs materialized from <pattern>. Their member elements are
			// already written to yObjects above (createDef's precondition), so
			// register the DefEntry metadata directly within this transaction.
			for (const def of defs) {
				this.yDefs.set(def.id, this.defEntryToYMap(def));
			}
			const yLayer = this.findYLayer(layerId);
			if (!yLayer) return;
			const yElementIds = this.getYElementIds(yLayer);
			if (yElementIds) {
				yElementIds.push(topLevelIds);
			}
		});
	}

	// --- Brush Preset Operations ---

	public addBrushPreset(preset: BrushPreset): void {
		this.ydoc.transact(() => {
			const yPreset = new Y.Map<unknown>();
			yPreset.set("uid", preset.uid);
			yPreset.set("name", preset.name);
			yPreset.set("settings", JSON.stringify(preset.settings));
			this.yBrushPresets.set(preset.uid, yPreset);
		});
	}

	// --- Appearance Preset Operations ---

	/** Add or replace a document appearance preset (keyed by uid). */
	public setAppearancePreset(preset: AppearancePreset, origin?: unknown): void {
		this.ydoc.transact(() => {
			this.yAppearancePresets.set(preset.uid, appearancePresetToYMap(preset));
		}, origin);
	}

	public deleteAppearancePreset(uid: string, origin?: unknown): void {
		this.ydoc.transact(() => {
			this.yAppearancePresets.delete(uid);
		}, origin);
	}

	/** Wrap multiple operations in a single undo step. */
	public transact(fn: () => void, origin?: unknown): void {
		this.ydoc.transact(fn, origin);
	}

	/**
	 * (Re)bind every shared Y structure to the current Y.Doc. Called from the
	 * constructor and resetWithFreshDoc — a structure bound in only one of
	 * the two would keep pointing at the destroyed doc after a guest-join
	 * reset, silently dropping its writes and remote updates.
	 */
	private bindSharedTypes(): void {
		this.yLayers = this.ydoc.getArray("layers");
		this.yLayerTree = this.ydoc.getArray("layerTree");
		this.yObjects = this.ydoc.getMap("objects");
		this.yMeta = this.ydoc.getMap("meta");
		this.yArtboards = this.ydoc.getArray("artboards");
		this.yResources = this.ydoc.getMap("resources");
		this.yLegacyFiles = this.ydoc.getMap(LEGACY_FILES_KEY);
		this.yBrushPresets = this.ydoc.getMap("brushPresets");
		this.yAppearancePresets = this.ydoc.getMap("appearancePresets");
		this.yDefs = this.ydoc.getMap("defs");
		this.yScenes3d = this.ydoc.getMap("scenes3d");
	}

	/**
	 * Replace the current Y.Doc with a fresh, empty one. Every document swap
	 * goes through here: joining an existing room (so the Yjs merge produces
	 * no duplicates) and replaceDocument / loadYjsState (so nothing of the
	 * outgoing document survives in the encoded state). `update` subscriptions
	 * on the provider carry over; listeners on the old `ydoc` do not.
	 */
	public resetWithFreshDoc(): Y.Doc {
		// Tear down old state
		this.objectsSnapshot = null;
		this.layerElementIdsSnapshot = null;
		this.undoManager.destroy();
		this.ydoc.destroy();

		// Create fresh Y.Doc
		this.ydoc = new Y.Doc();
		this.bindSharedTypes();

		// Reset pending sync state
		this.pendingObjectChanges = null;
		this.needsFullSync = false;
		this.needsLayerSync = false;
		this.needsArtboardSync = false;
		this.suppressObjectTracking = false;
		this.suppressSync = false;

		// Re-attach observers and recreate UndoManager
		this.attachObservers();
		this.undoManager = this.createUndoManager();

		return this.ydoc;
	}

	/**
	 * Merge duplicate layers that result from Yjs Y.Array CRDT merge on reconnect.
	 * For each duplicate layer.id, merge elementIds into the first occurrence
	 * and delete subsequent duplicates.
	 * Must be called after sync completes.
	 * @returns true if any duplicates were found and merged
	 */
	/**
	 * Bring a room's document up to this client's schema. A room stored
	 * without a version is taken to be at UNVERSIONED_SCHEMA_BASELINE.
	 * `prepareContext` measures on the room's document what the migrations
	 * cannot read off it (see DocumentMigrator.prepareContext). `keep` names objects
	 * already at this client's schema, the local document merged into the
	 * room (see attachCollaboration): they are kept out of what the
	 * migrations read, and nothing but a field stored under a former name
	 * is rewritten on them. The objects a migration changes are
	 * rewritten field by field in one transaction the undo history does not
	 * track, then the version is stamped. A room written by a newer client is
	 * left alone and reported as "newer".
	 *
	 * Measuring takes a while. A peer may migrate the room meanwhile, which
	 * starts the migration over, and the connection the migration serves may
	 * be dropped meanwhile, which `signal` reports: the migration is then
	 * abandoned and reported as "abandoned".
	 */
	public async migrateRoomSchema(
		prepareContext?: (doc: Document) => Promise<MigrationContext>,
		keep: ReadonlySet<string> = new Set(),
		signal?: AbortSignal,
	): Promise<"current" | "migrated" | "newer" | "abandoned"> {
		const version = this.storedSchemaVersion();
		if (version > LATEST_SCHEMA_VERSION) return "newer";
		if (version === LATEST_SCHEMA_VERSION) return "current";

		const roomDocument = (): Document => {
			const document = extractDocumentFromYDoc(this.ydoc);
			return {
				...document,
				objects: createNullProtoRecord(
					Object.entries(document.objects).filter(([id]) => !keep.has(id)),
				),
				schemaVersion: version,
			};
		};
		const context = await prepareContext?.(roomDocument());
		if (signal?.aborted) return "abandoned";
		if (this.storedSchemaVersion() !== version) {
			return this.migrateRoomSchema(prepareContext, keep, signal);
		}

		// Peers may have edited the room while the context was measured, so
		// the rewrite reads it afresh.
		const before = extractDocumentFromYDoc(this.ydoc);
		const after = roomDocument();
		// A room without a stamp that holds nothing but the kept objects is new:
		// attachCollaboration dropped the stamp, and nothing in it is older. A
		// host without a migrator can still publish it.
		if (
			!this.migrator &&
			!this.yMeta.has("schemaVersion") &&
			Object.keys(after.objects).length === 0
		) {
			after.schemaVersion = LATEST_SCHEMA_VERSION;
		}
		migrateDocument(after, this.migrator, context);

		this.ydoc.transact(() => {
			for (const [id, yObj] of this.yObjects.entries()) {
				if (keep.has(id)) continue;
				const migrated = after.objects[id];
				if (!migrated) {
					this.yObjects.delete(id);
					continue;
				}
				writeStoredFieldChanges(
					yObj,
					objectToStoredFields(before.objects[id]),
					objectToStoredFields(migrated),
				);
			}
			for (const [id, obj] of Object.entries(after.objects)) {
				if (this.yObjects.has(id)) continue;
				this.yObjects.set(id, storedFieldsToYMap(objectToStoredFields(obj)));
			}
			renameLegacyScene3DStorage(this.ydoc);
			rewriteLegacyPathRanges(this.ydoc);
			writeLegacyLayerTree(this.ydoc);
			rewriteLegacyResourcesStorage(this.ydoc, after);
			this.yMeta.set("schemaVersion", LATEST_SCHEMA_VERSION);
		}, ROOM_SCHEMA_MIGRATION_ORIGIN);
		return "migrated";
	}

	/**
	 * The schema version stamped on the room; a room stored without one is
	 * taken to be at UNVERSIONED_SCHEMA_BASELINE.
	 */
	private storedSchemaVersion(): number {
		const stored = this.yMeta.get("schemaVersion");
		return typeof stored === "number" ? stored : UNVERSIONED_SCHEMA_BASELINE;
	}

	/** The ids of every object in the document. */
	public getObjectIds(): string[] {
		return [...this.yObjects.keys()];
	}

	/**
	 * Drop the schema version stamp, so a room this document merges into
	 * keeps its own stamp (see attachCollaboration).
	 */
	public clearSchemaVersion(): void {
		this.yMeta.delete("schemaVersion");
	}

	/** Write documentId into yMeta so the server-side Y.Doc exposes it via HTTP API. */
	public setDocumentId(documentId: string): void {
		this.yMeta.set("documentId", documentId);
	}

	/** Update the HDR settings on the document. */
	public setHdr(hdr: { enabled: boolean; exposure: number }): void {
		this.yMeta.set("hdr", JSON.stringify(hdr));
	}

	/** Update the color profile settings on the document. */
	public setColorProfile(settings: ColorProfileSettings): void {
		this.yMeta.set("colorProfile", JSON.stringify(settings));
	}

	/** Update the filter rasterization DPI on the document. */
	public setRasterizationDpi(dpi: number): void {
		this.yMeta.set("rasterizationDpi", dpi);
	}

	/** Update the display length unit on the document. */
	public setUnits(units: LengthUnit): void {
		this.yMeta.set("units", units);
	}

	/** Update the document's bleed margins. */
	public setBleed(bleed: BleedMargins): void {
		this.yMeta.set("bleed", JSON.stringify(bleed));
	}

	// --- Defs (off-canvas ArtObject definitions) ---
	//
	// yDefs holds DefEntry metadata (id, kind, name, tile, rootElementIds). The
	// def's member elements live in yObjects under the IDs in rootElementIds —
	// same absorbed-reference pattern as BlendObject.spineSourceId. Element
	// edits to def members continue to flow through the per-object delta path
	// in yObjects; only structural CRUD of DefEntry routes through yDefs.

	/** Serialize a DefEntry into a Y.Map with rootElementIds as Y.Array. */
	private defEntryToYMap(entry: DefEntry): Y.Map<unknown> {
		return defEntryToYMap(entry);
	}

	/** Create a new def entry. Member elements must already exist in yObjects. */
	public createDef(entry: DefEntry, origin?: unknown): void {
		this.ydoc.transact(() => {
			this.yDefs.set(entry.id, this.defEntryToYMap(entry));
		}, origin);
	}

	/**
	 * Delete a def entry and recursively delete all elements it owns (its
	 * rootElementIds plus all descendants reachable via getContainerChildIds).
	 * Mirrors how deleteElements cascades through containers.
	 */
	public deleteDef(defId: string, origin?: unknown): void {
		this.ydoc.transact(() => {
			const yDef = this.yDefs.get(defId);
			if (!yDef) return;
			const yRoots = yDef.get("rootElementIds") as Y.Array<string> | undefined;
			const roots: string[] = yRoots ? yRoots.toArray() : [];

			// Cascade-delete all member elements and their descendants.
			const stack = [...roots];
			const visited = new Set<string>();
			while (stack.length > 0) {
				const id = stack.pop()!;
				if (visited.has(id)) continue;
				visited.add(id);
				const yObj = this.yObjects.get(id);
				if (!yObj) continue;
				// childIds (group/clip), sources (compound-path), objectIds (blend), spineSourceId (blend), sourceIds (repeat)
				const childIdsRaw = yObj.get("childIds") as string | undefined;
				if (childIdsRaw) {
					try {
						for (const c of JSON.parse(childIdsRaw) as string[]) stack.push(c);
					} catch {}
				}
				const clipPathId = yObj.get("clipPathId") as string | undefined;
				if (clipPathId) stack.push(clipPathId);
				const sourcesRaw = yObj.get("sources") as string | undefined;
				if (sourcesRaw) {
					try {
						for (const s of JSON.parse(sourcesRaw) as { id: string }[]) {
							stack.push(s.id);
						}
					} catch {}
				}
				const objectIdsRaw = yObj.get("objectIds") as string | undefined;
				if (objectIdsRaw) {
					try {
						for (const c of JSON.parse(objectIdsRaw) as string[]) stack.push(c);
					} catch {}
				}
				const spineSourceId = yObj.get("spineSourceId") as string | undefined;
				if (spineSourceId) stack.push(spineSourceId);
				const sourceIdsRaw = yObj.get("sourceIds") as string | undefined;
				if (sourceIdsRaw) {
					try {
						for (const c of JSON.parse(sourceIdsRaw) as string[]) stack.push(c);
					} catch {}
				}
				this.yObjects.delete(id);
			}

			this.yDefs.delete(defId);
		}, origin);
	}

	/** Update non-structural def metadata (name / tile / kind). */
	public updateDefMeta(
		defId: string,
		patch: Partial<Pick<DefEntry, "name" | "tile" | "kind">>,
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yDef = this.yDefs.get(defId);
			if (!yDef) return;
			if (patch.kind !== undefined) yDef.set("kind", patch.kind);
			if (patch.name !== undefined) yDef.set("name", patch.name);
			if (patch.tile !== undefined) {
				yDef.set("tile", JSON.stringify(patch.tile));
			}
		}, origin);
	}

	/**
	 * Replace the rootElementIds list of a def. Does not add or remove the
	 * underlying yObjects entries — the caller is responsible for any
	 * orphan cleanup, the same way createBlend / releaseBlend handle their
	 * absorbed-element lifecycle.
	 */
	public replaceDefElements(
		defId: string,
		newRootElementIds: string[],
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yDef = this.yDefs.get(defId);
			if (!yDef) return;
			const yRoots = yDef.get("rootElementIds") as Y.Array<string> | undefined;
			if (!yRoots) return;
			if (yRoots.length > 0) yRoots.delete(0, yRoots.length);
			if (newRootElementIds.length > 0) yRoots.push(newRootElementIds);
		}, origin);
	}

	// --- Scenes3D (shared 3D scene definitions) ---
	//
	// yScenes3d holds Scene3DDef entries keyed by scene id. Nodes are stored
	// as a single JSON string per scene (scene-level last-write-wins). If
	// concurrent node edits become a real problem, the upgrade path is to
	// store nodes as per-node Y.Maps — same granularity shift yObjects made.

	/** Serialize a Scene3DDef into a Y.Map (nodes as JSON string). */
	private scene3DDefToYMap(def: Scene3DDef): Y.Map<unknown> {
		return scene3DDefToYMap(def);
	}

	/** Create or replace a shared 3D scene definition. */
	public setScene3D(def: Scene3DDef, origin?: unknown): void {
		this.ydoc.transact(() => {
			this.yScenes3d.set(def.id, this.scene3DDefToYMap(def));
		}, origin);
	}

	/** Replace the node list of an existing scene definition. */
	public updateScene3DNodes(
		sceneId: string,
		nodes: readonly Scene3DNode[],
		origin?: unknown,
	): void {
		this.ydoc.transact(() => {
			const yScene = this.yScenes3d.get(sceneId);
			if (!yScene) return;
			yScene.set("nodes", JSON.stringify(nodes));
		}, origin);
	}

	public deduplicateLayers(): boolean {
		const seenIds = new Map<string, number>();
		const duplicateIndices: number[] = [];

		// First pass: identify duplicates
		for (let i = 0; i < this.yLayers.length; i++) {
			const yLayer = this.yLayers.get(i);
			const layerId = yLayer?.get("id");
			if (typeof layerId !== "string") continue;

			if (seenIds.has(layerId)) {
				duplicateIndices.push(i);
			} else {
				seenIds.set(layerId, i);
			}
		}

		if (duplicateIndices.length === 0) return false;

		this.ydoc.transact(() => {
			// Merge elementIds from duplicates into first occurrences
			for (const dupIdx of duplicateIndices) {
				const yLayer = this.yLayers.get(dupIdx);
				const layerId = yLayer?.get("id");
				if (typeof layerId !== "string") continue;

				const firstIdx = seenIds.get(layerId)!;
				const firstYLayer = this.yLayers.get(firstIdx);
				const firstElementIds = this.getYElementIds(firstYLayer);
				const dupElementIds = this.getYElementIds(yLayer);

				if (firstElementIds && dupElementIds) {
					const existingIds = new Set(firstElementIds.toArray());
					const newIds: string[] = [];
					for (const id of dupElementIds.toArray()) {
						if (!existingIds.has(id)) {
							newIds.push(id);
						}
					}
					if (newIds.length > 0) {
						firstElementIds.push(newIds);
					}
				}
			}

			// Delete duplicates in reverse order to preserve indices
			for (let i = duplicateIndices.length - 1; i >= 0; i--) {
				this.yLayers.delete(duplicateIndices[i], 1);
			}
		});

		return true;
	}

	/**
	 * Disconnect and cleanup
	 */
	public destroy(): void {
		this.objectsSnapshot = null;
		this.layerElementIdsSnapshot = null;
		this.undoManager.destroy();
		this.ydoc.destroy();
	}
}

/**
 * Write a Document into a Y.Doc's shared types. The inverse of
 * extractDocumentFromYDoc, and the single description of how a Document is
 * laid out in Yjs — YjsProvider populates through here too.
 */
function populateYDocFromDocument(ydoc: Y.Doc, doc: Document): void {
	const yObjects = ydoc.getMap<YObjectMap>("objects");
	for (const [id, obj] of Object.entries(doc.objects)) {
		yObjects.set(
			id,
			storedFieldsToYMap(objectToStoredFields(withUniqueChildIds(obj))),
		);
	}

	ydoc
		.getArray<YLayerMap>("layers")
		.push(Object.values(doc.layerNodes).map(layerNodeToYMap));
	ydoc
		.getArray<YLayerTreeNode>("layerTree")
		.push(
			resolveLayerTree(doc.layerNodes, doc.layerTree).map(layerTreeNodeToYMap),
		);

	const yArtboards = ydoc.getArray<Artboard>("artboards");
	for (const artboard of doc.artboards) yArtboards.push([artboard]);

	const yResources = ydoc.getMap<SerializedResource>("resources");
	for (const resource of Object.values(doc.resources)) {
		writeDocumentResource(yResources, resource);
	}

	const yBrushPresets = ydoc.getMap<Y.Map<unknown>>("brushPresets");
	for (const preset of doc.brushPresets) {
		const yPreset = new Y.Map<unknown>();
		yPreset.set("uid", preset.uid);
		yPreset.set("name", preset.name);
		yPreset.set("settings", JSON.stringify(preset.settings));
		yBrushPresets.set(preset.uid, yPreset);
	}

	const yAppearancePresets = ydoc.getMap<Y.Map<unknown>>("appearancePresets");
	for (const preset of doc.appearancePresets ?? []) {
		yAppearancePresets.set(preset.uid, appearancePresetToYMap(preset));
	}

	const yDefs = ydoc.getMap<Y.Map<unknown>>("defs");
	for (const [defId, entry] of Object.entries(doc.defs ?? {})) {
		yDefs.set(defId, defEntryToYMap(entry));
	}

	const yScenes3d = ydoc.getMap<Y.Map<unknown>>("scenes3d");
	for (const [sceneId, def] of Object.entries(doc.scenes3d ?? {})) {
		yScenes3d.set(sceneId, scene3DDefToYMap(def));
	}

	const yMeta = ydoc.getMap<YDocumentMetaValue>("meta");
	yMeta.set("hdr", JSON.stringify(doc.hdr ?? { enabled: false, exposure: 0 }));
	yMeta.set(
		"colorProfile",
		JSON.stringify(doc.colorProfile ?? { workingSpace: "display-p3" }),
	);
	yMeta.set("rasterizationDpi", doc.rasterizationDpi ?? 72);
	yMeta.set("units", doc.units);
	if (doc.bleed != null) yMeta.set("bleed", JSON.stringify(doc.bleed));
	yMeta.set("schemaVersion", doc.schemaVersion ?? LATEST_SCHEMA_VERSION);
}

function defEntryToYMap(entry: DefEntry): Y.Map<unknown> {
	const yMap = new Y.Map<unknown>();
	yMap.set("id", entry.id);
	yMap.set("kind", entry.kind);
	if (entry.name !== undefined) yMap.set("name", entry.name);
	if (entry.tile !== undefined) yMap.set("tile", JSON.stringify(entry.tile));
	const yRoots = new Y.Array<string>();
	for (const id of entry.rootElementIds) yRoots.push([id]);
	yMap.set("rootElementIds", yRoots);
	return yMap;
}

function scene3DDefToYMap(def: Scene3DDef): Y.Map<unknown> {
	const yMap = new Y.Map<unknown>();
	yMap.set("id", def.id);
	if (def.name !== undefined) yMap.set("name", def.name);
	yMap.set("nodes", JSON.stringify(def.nodes));
	return yMap;
}

/** The Yjs entry of a layer or a folder in the "layers" array. */
function layerNodeToYMap(layer: LayerNode): YLayerMap {
	const yLayer = new Y.Map<YLayerValue>();
	yLayer.set("type", layer.type);
	yLayer.set("id", layer.id);
	yLayer.set("name", layer.name);
	yLayer.set("visible", layer.visible);
	yLayer.set("locked", layer.locked);
	if (isLayerFolder(layer)) return yLayer;

	yLayer.set("opacity", layer.opacity);
	yLayer.set("blendMode", layer.blendMode ?? "normal");
	if (layer.transientKind !== undefined) {
		yLayer.set("transientKind", layer.transientKind);
	}
	if (layer.ownerClientId !== undefined) {
		yLayer.set("ownerClientId", layer.ownerClientId);
	}
	yLayer.set("elementIds", Y.Array.from(uniqueIds(layer.elementIds)));
	return yLayer;
}

/** The stored tree entry of `node`, with everything inside it. */
function layerTreeNodeToYMap(node: LayerTreeNodeView): YLayerTreeNode {
	const yNode: YLayerTreeNode = new Y.Map();
	yNode.set("id", node.id);
	if (node.children) {
		yNode.set("children", Y.Array.from(node.children.map(layerTreeNodeToYMap)));
	}
	return yNode;
}

/** The stored "children" array of the folder `folderId`, at any depth. */
function findYLayerTreeChildren(
	ySiblings: Y.Array<YLayerTreeNode>,
	folderId: string,
): Y.Array<YLayerTreeNode> | undefined {
	for (const yNode of ySiblings) {
		const yChildren = yNode.get("children");
		if (!(yChildren instanceof Y.Array)) continue;
		if (yNode.get("id") === folderId) return yChildren;
		const found = findYLayerTreeChildren(yChildren, folderId);
		if (found) return found;
	}
	return undefined;
}

/**
 * Give a room stored before folders what they need: `type: "layer"` on every
 * layer, and a tree listing the layers in their stored order. The extraction
 * already reads such a room this way, so comparing extracted documents finds
 * nothing to rewrite here.
 */
function writeLegacyLayerTree(ydoc: Y.Doc): void {
	for (const yLayer of ydoc.getArray<YLayerMap>("layers")) {
		if (!yLayer.has("type")) yLayer.set("type", "layer");
	}
	const yLayerTree = ydoc.getArray<YLayerTreeNode>("layerTree");
	if (yLayerTree.length > 0) return;
	yLayerTree.push(
		extractLayersFromYDoc(ydoc).layerTree.map(layerTreeNodeToYMap),
	);
}

/**
 * Store the distances a room's paths hold as the ratio range distanceStart
 * and distanceEnd replaced, and remove that range. The extraction already
 * reads the range as the distances, so comparing extracted documents finds
 * nothing to rewrite here.
 */
function rewriteLegacyPathRanges(ydoc: Y.Doc): void {
	for (const yObj of ydoc.getMap<Y.Map<unknown>>("objects").values()) {
		if (!LEGACY_PATH_RANGE_KEYS.some((key) => yObj.has(key))) continue;
		const path = yMapToObject(yObj) as Path;
		for (const key of LEGACY_PATH_RANGE_KEYS) yObj.delete(key);
		if (path.distanceStart !== undefined) {
			yObj.set("distanceStart", path.distanceStart);
		}
		if (path.distanceEnd !== undefined) {
			yObj.set("distanceEnd", path.distanceEnd);
		}
	}
}

/**
 * Move what a room stored under the former 3D scene names to the current
 * ones. The extraction already reads the former names as the current ones,
 * so comparing extracted documents finds nothing to rewrite here.
 */
function renameLegacyScene3DStorage(ydoc: Y.Doc): void {
	for (const yObj of ydoc.getMap<Y.Map<unknown>>("objects").values()) {
		if (yObj.get("type") === LEGACY_SCENE3D_TYPE) yObj.set("type", "scene3d");
	}

	const yLegacyScenes3d = ydoc.getMap<Y.Map<unknown>>(LEGACY_SCENES3D_KEY);
	const yScenes3d = ydoc.getMap<Y.Map<unknown>>("scenes3d");
	for (const [sceneId, yScene] of [...yLegacyScenes3d.entries()]) {
		// A Y.Map cannot move between parents, so the scene is written anew.
		if (!yScenes3d.has(sceneId)) {
			yScenes3d.set(sceneId, new Y.Map(yScene.entries()));
		}
		yLegacyScenes3d.delete(sceneId);
	}
}

/**
 * Migrate a room's legacy `files` map and `fileUid` references across objects,
 * presets, 3D scenes, and color profile into `resources` / `resourceUid`.
 */
function rewriteLegacyResourcesStorage(ydoc: Y.Doc, migrated: Document): void {
	for (const [id, yObj] of ydoc.getMap<Y.Map<unknown>>("objects").entries()) {
		if (yObj.get("type") === "image" && yObj.has("fileUid")) {
			const fileUid = yObj.get("fileUid");
			if (!yObj.has("resourceUid") && typeof fileUid === "string") {
				yObj.set("resourceUid", fileUid);
			}
			yObj.delete("fileUid");
		}
		const migratedObj = migrated.objects[id];
		if (migratedObj?.filters && yObj.has("filters")) {
			const nextFiltersJson = JSON.stringify(migratedObj.filters);
			if (yObj.get("filters") !== nextFiltersJson) {
				yObj.set("filters", nextFiltersJson);
			}
		}
	}

	const yLegacyFiles = ydoc.getMap<Record<string, unknown>>(LEGACY_FILES_KEY);
	const yResources = ydoc.getMap<SerializedResource>("resources");
	for (const [uid] of [...yLegacyFiles.entries()]) {
		yLegacyFiles.delete(uid);
	}
	for (const resource of Object.values(migrated.resources)) {
		if (!yResources.has(resource.uid)) {
			writeDocumentResource(yResources, resource);
		}
	}

	const yBrushPresets = ydoc.getMap<Y.Map<unknown>>("brushPresets");
	for (const preset of migrated.brushPresets) {
		const yPreset = yBrushPresets.get(preset.uid);
		if (!yPreset) continue;
		const nextJson = JSON.stringify(preset.settings);
		if (yPreset.get("settings") !== nextJson) {
			yPreset.set("settings", nextJson);
		}
	}

	const yAppearancePresets = ydoc.getMap<Y.Map<unknown>>("appearancePresets");
	for (const preset of migrated.appearancePresets ?? []) {
		const yPreset = yAppearancePresets.get(preset.uid);
		if (!yPreset) continue;
		const nextJson = JSON.stringify(preset.filters);
		if (yPreset.get("filters") !== nextJson) {
			yPreset.set("filters", nextJson);
		}
	}

	const yScenes3d = ydoc.getMap<Y.Map<unknown>>("scenes3d");
	for (const [sceneId, def] of Object.entries(migrated.scenes3d ?? {})) {
		const yScene = yScenes3d.get(sceneId);
		if (!yScene) continue;
		const nextJson = JSON.stringify(def.nodes);
		if (yScene.get("nodes") !== nextJson) {
			yScene.set("nodes", nextJson);
		}
	}

	const yMeta = ydoc.getMap<YDocumentMetaValue>("meta");
	if (migrated.colorProfile) {
		const nextJson = JSON.stringify(migrated.colorProfile);
		if (yMeta.get("colorProfile") !== nextJson) {
			yMeta.set("colorProfile", nextJson);
		}
	}
}

/** Write the keys in `updates` and leave the other keys of the data as they
 *  are, so the keys a peer changed meanwhile keep the peer's values. */
function writeCustomDataUpdates(
	yObj: YObjectMap,
	updates: CustomElement["data"],
): void {
	for (const [key, value] of Object.entries(updates)) {
		const json = JSON.stringify(value);
		if (json === undefined) yObj.delete(CUSTOM_DATA_KEY_PREFIX + key);
		else yObj.set(CUSTOM_DATA_KEY_PREFIX + key, json);
	}
}

function appearancePresetToYMap(preset: AppearancePreset): Y.Map<unknown> {
	const yPreset = new Y.Map<unknown>();
	yPreset.set("uid", preset.uid);
	yPreset.set("name", preset.name);
	yPreset.set("filters", JSON.stringify(preset.filters));
	return yPreset;
}

function storedFieldsToYMap(fields: StoredObjectFields): YObjectMap {
	const yMap = new Y.Map<YObjectValue>();
	for (const [key, value] of Object.entries(fields)) yMap.set(key, value);
	return yMap;
}

/**
 * Write a partial element update onto its Y.Map. JSON fields are stored as
 * strings, binary fields as bytes, scalar fields as is, and a missing value
 * deletes the key. `id` and `type` never change, and keys in no field set are
 * dropped. The `data` of a custom element is written key by key.
 */
function writeElementUpdates(
	yObj: YObjectMap,
	updates: Partial<AnyArtObject>,
): void {
	for (const [key, value] of Object.entries(updates)) {
		if (key === "id" || key === "type") continue;

		if (key === "data") {
			if (value) writeCustomDataUpdates(yObj, value);
		} else if (JSON_FIELDS.has(key)) {
			if (value === undefined || value === null) {
				yObj.delete(key);
			} else {
				yObj.set(key, JSON.stringify(value));
			}
		} else if (BINARY_FIELDS.has(key)) {
			if (value === undefined || value === null) {
				yObj.delete(key);
			} else {
				yObj.set(
					key,
					BINARY_FIELD_ENCODERS[key as keyof typeof BINARY_FIELD_ENCODERS](
						value,
					),
				);
			}
		} else if (SCALAR_FIELDS.has(key)) {
			if (value === undefined) {
				yObj.delete(key);
			} else {
				yObj.set(key, value);
			}
		}
	}
}

/**
 * Artboards are stored as plain objects in a Y.Array, so an update replaces
 * the whole entry at its index. Returns false when no artboard has the id.
 */
function writeArtboardUpdates(
	yArtboards: Y.Array<Artboard>,
	id: string,
	updates: Partial<Artboard>,
): boolean {
	const index = yArtboards.toArray().findIndex((a) => a.id === id);
	if (index === -1) return false;

	const updated = { ...yArtboards.get(index), ...updates };
	yArtboards.delete(index, 1);
	yArtboards.insert(index, [updated]);
	return true;
}

/**
 * Write only what changed between two stored field records onto a Y.Map:
 * keys whose value differs are set, keys that disappeared are deleted. Stored
 * values are scalars, JSON strings or bytes, so equality is a plain or a
 * byte-wise comparison.
 */
function writeStoredFieldChanges(
	yObj: YObjectMap,
	before: StoredObjectFields,
	after: StoredObjectFields,
): void {
	for (const key of Object.keys(before)) {
		if (!(key in after)) yObj.delete(key);
	}
	for (const [key, value] of Object.entries(after)) {
		if (!storedValuesEqual(before[key], value)) yObj.set(key, value);
	}
}

function storedValuesEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * An element belongs to exactly one slot in exactly one list, so a repeated id
 * is corruption: it paints the element twice and gives the layer panel two rows
 * carrying the same identity. Keep the first occurrence, which is the position
 * the element is painted at.
 */
function uniqueIds(ids: readonly string[]): string[] {
	return [...new Set(ids)];
}

/** Repair a container whose child list carries the same element more than once. */
function withUniqueChildIds(element: AnyArtObject): AnyArtObject {
	if (!("childIds" in element)) return element;
	const childIds = element.childIds as string[];
	if (new Set(childIds).size === childIds.length) return element;
	return { ...element, childIds: uniqueIds(childIds) };
}

/** Convert AnyArtObject to serializable key/value fields for Y.Map storage */
export function objectToStoredFields(
	element: AnyArtObject,
): StoredObjectFields {
	const fields: StoredObjectFields = {};

	// Common ArtObject fields
	fields.id = element.id;
	fields.type = element.type;
	fields.opacity = element.opacity;
	fields.blendMode = element.blendMode;
	if (element.compositionMode !== undefined)
		fields.compositionMode = element.compositionMode;
	if (element.visible !== undefined) fields.visible = element.visible;
	if (element.locked !== undefined) fields.locked = element.locked;
	if (element.isGuide !== undefined) fields.isGuide = element.isGuide;
	if (element.filters?.length) fields.filters = JSON.stringify(element.filters);
	if (element.transform) fields.transform = JSON.stringify(element.transform);
	if (element.mask) fields.mask = JSON.stringify(element.mask);

	// Type-specific fields
	switch (element.type) {
		case "path":
			fields.segments = encodeSegments(element.segments);
			if (element.strokeWidths?.length)
				fields.strokeWidths = encodeStrokeWidths(element.strokeWidths);
			if (element.strokeWidthsBaked !== undefined)
				fields.strokeWidthsBaked = element.strokeWidthsBaked;
			if (element.strokeErasure?.length)
				fields.strokeErasure = JSON.stringify(element.strokeErasure);
			if (element.distanceStart !== undefined)
				fields.distanceStart = element.distanceStart;
			if (element.distanceEnd !== undefined)
				fields.distanceEnd = element.distanceEnd;
			break;
		case "group":
			fields.childIds = JSON.stringify(element.childIds);
			if (element.name) fields.name = element.name;
			if (element.collapsed !== undefined) fields.collapsed = element.collapsed;
			if (element.clipPathId !== undefined)
				fields.clipPathId = element.clipPathId;
			if (element.isolated !== undefined) fields.isolated = element.isolated;
			break;
		case "image":
			fields.resourceUid = element.resourceUid;
			fields.x = element.x;
			fields.y = element.y;
			fields.width = element.width;
			fields.height = element.height;
			if (element.corners) fields.corners = JSON.stringify(element.corners);
			if (element.cornerRadius)
				fields.cornerRadius = JSON.stringify(element.cornerRadius);
			if (element.cornerSuperellipseN)
				fields.cornerSuperellipseN = JSON.stringify(
					element.cornerSuperellipseN,
				);
			break;
		case "compound-path":
			fields.sources = JSON.stringify(element.sources);
			break;
		case "text":
			fields.x = element.x;
			fields.y = element.y;
			fields.content = JSON.stringify(element.content);
			fields.defaultStyle = JSON.stringify(element.defaultStyle);
			fields.layout = JSON.stringify(element.layout);
			if (element.axisBinding)
				fields.axisBinding = JSON.stringify(element.axisBinding);
			if (element.flow) fields.flow = JSON.stringify(element.flow);
			if (element.clipPathId !== undefined)
				fields.clipPathId = element.clipPathId;
			break;
		case "mesh":
			fields.childIds = JSON.stringify(element.childIds);
			fields.vertices = JSON.stringify(element.vertices);
			fields.faces = JSON.stringify(element.faces);
			fields.outlineOnRelease = element.outlineOnRelease;
			if (element.name) fields.name = element.name;
			break;
		case "blend":
			fields.objectIds = JSON.stringify(element.objectIds);
			if (element.renderOrder !== undefined)
				fields.renderOrder = JSON.stringify(element.renderOrder);
			fields.spacing = JSON.stringify(element.spacing);
			fields.placementEasing = JSON.stringify(element.placementEasing);
			fields.appearanceEasing = JSON.stringify(element.appearanceEasing);
			if (element.spineSourceId !== undefined)
				fields.spineSourceId = element.spineSourceId;
			if (element.tiltToSpine !== undefined)
				fields.tiltToSpine = element.tiltToSpine;
			break;
		case "scene3d":
			fields.sceneId = element.sceneId;
			fields.x = element.x;
			fields.y = element.y;
			fields.width = element.width;
			fields.height = element.height;
			fields.displayMode = element.displayMode;
			fields.camera = JSON.stringify(element.camera);
			if (element.lineart) fields.lineart = JSON.stringify(element.lineart);
			if (element.lightDir) fields.lightDir = JSON.stringify(element.lightDir);
			if (element.includeInExport !== undefined)
				fields.includeInExport = element.includeInExport;
			break;
		case "custom":
			fields.customType = element.customType;
			fields.x = element.x;
			fields.y = element.y;
			fields.width = element.width;
			fields.height = element.height;
			for (const [key, value] of Object.entries(element.data)) {
				const json = JSON.stringify(value);
				if (json !== undefined) fields[CUSTOM_DATA_KEY_PREFIX + key] = json;
			}
			if (element.resourceUids)
				fields.resourceUids = JSON.stringify(element.resourceUids);
			if (element.excludeFromExport !== undefined)
				fields.excludeFromExport = element.excludeFromExport;
			break;
		case "repeat":
			fields.sourceIds = JSON.stringify(element.sourceIds);
			fields.mode = element.mode;
			fields.grid = JSON.stringify(element.grid);
			fields.radial = JSON.stringify(element.radial);
			fields.mirror = JSON.stringify(element.mirror);
			break;
		default:
			// An element type added without a case here would sync and persist
			// as its common fields alone, losing everything type-specific.
			neverReached(element, "unhandled element type in Yjs serializer");
	}

	return fields;
}

/**
 * Remove every `absorbed` id from a layer's elementIds Y.Array and insert
 * `containerId` at the first absorbed slot (or append when none were present).
 * Shared by blend and repeat absorption.
 */
function spliceAbsorbedIntoYArray(
	yArr: Y.Array<string>,
	absorbed: ReadonlySet<string>,
	containerId: string,
): void {
	let minIndex = -1;
	const indicesToRemove: number[] = [];
	for (let i = 0; i < yArr.length; i++) {
		if (absorbed.has(yArr.get(i))) {
			indicesToRemove.push(i);
			if (minIndex === -1) minIndex = i;
		}
	}
	if (minIndex === -1) {
		yArr.push([containerId]);
		return;
	}
	for (let i = indicesToRemove.length - 1; i >= 0; i--) {
		yArr.delete(indicesToRemove[i], 1);
	}
	// minIndex is the smallest absorbed index, so no absorbed element precedes
	// it; inserting at minIndex restores the container to that slot.
	yArr.insert(minIndex, [containerId]);
}

/**
 * Plain-array counterpart of spliceAbsorbedIntoYArray for a group's childIds
 * (stored as a JSON scalar): returns a new order with `absorbed` removed and
 * `containerId` placed at the first absorbed slot (or appended).
 */
function spliceAbsorbedIntoArray(
	ids: readonly string[],
	absorbed: ReadonlySet<string>,
	containerId: string,
): string[] {
	const firstIndex = ids.findIndex((id) => absorbed.has(id));
	const kept = ids.filter((id) => !absorbed.has(id));
	if (firstIndex === -1) {
		kept.push(containerId);
		return kept;
	}
	kept.splice(firstIndex, 0, containerId);
	return kept;
}

/**
 * Walk a deep-event batch on yObjects and report each object id it touched.
 * Edits nested inside an object's Y.Map report as an "update" of that object.
 * Event paths must be relative to yObjects.
 */
function forEachObjectChange(
	events: Y.YEvent<Y.AbstractType<unknown>>[],
	onChange: (objectId: string, action: "add" | "update" | "delete") => void,
): void {
	for (const event of events) {
		// Multiple bundled Yjs instances can make `instanceof` brittle.
		if (!("path" in event) || !("changes" in event)) continue;
		const mapEvent = event as Y.YMapEvent<unknown>;

		// path=[]: top-level yObjects key changes (add/update/delete)
		if (mapEvent.path.length === 0) {
			for (const [key, change] of mapEvent.changes.keys) {
				if (typeof key !== "string") continue;
				onChange(key, change.action);
			}
			continue;
		}

		// path=[objectId, ...]: nested update within an individual object
		const objectId = mapEvent.path[0];
		if (typeof objectId !== "string") continue;
		onChange(objectId, "update");
	}
}

/**
 * Ids of the objects an undo or redo step changed, for the selection that
 * follows it. A container whose change is only its child list is left out:
 * the children that entered it are reported in its place, and a child that
 * left it is either deleted or reported where it went.
 */
function collectHistoryChangedIds(
	events: Y.YEvent<Y.AbstractType<unknown>>[],
): Set<string> {
	const changedIds = new Set<string>();
	for (const event of events) {
		if (event.path.length !== 1) continue;
		const mapEvent = event as Y.YMapEvent<unknown>;
		const childIds = readContainerChildIdsAround(mapEvent);
		if (!childIds) continue;
		const previousIds = new Set(childIds.before);
		for (const id of childIds.after) {
			if (!previousIds.has(id)) changedIds.add(id);
		}
	}
	forEachObjectChange(events, (objectId) => changedIds.add(objectId));
	for (const event of events) {
		if (event.path.length !== 1) continue;
		const objectId = event.path[0];
		if (typeof objectId !== "string") continue;
		if (changesOnlyChildList(events, objectId)) changedIds.delete(objectId);
	}
	return changedIds;
}

/**
 * Whether every change the events make to the object rewrites which children
 * its container holds, or their order, and nothing else.
 */
function changesOnlyChildList(
	events: Y.YEvent<Y.AbstractType<unknown>>[],
	objectId: string,
): boolean {
	return events.every((event) => {
		if (event.path.length === 0) {
			return !(event as Y.YMapEvent<unknown>).changes.keys.has(objectId);
		}
		if (event.path[0] !== objectId) return true;
		if (event.path.length !== 1) return false;

		const mapEvent = event as Y.YMapEvent<unknown>;
		const childIds = readContainerChildIdsAround(mapEvent);
		if (!childIds) return false;
		return (
			[...mapEvent.changes.keys.keys()].every((key) =>
				CONTAINER_CHILD_LIST_KEYS.has(key),
			) &&
			(childIds.before.length !== childIds.after.length ||
				childIds.before.some((id, index) => id !== childIds.after[index]))
		);
	});
}

/**
 * The container child list of one object before and after a change to its
 * Y.Map, or null when the object holds no children. Must run inside the
 * observer, where Yjs still hands out old values.
 */
function readContainerChildIdsAround(
	mapEvent: Y.YMapEvent<unknown>,
): { before: string[]; after: string[] } | null {
	const yMap = mapEvent.target;
	const after = getContainerChildIds(yMapToObject(yMap));
	if (!after) return null;

	// yMapToObject reads only get/has, so a view that answers with the
	// pre-change values decodes the object as it was before this change.
	const { keys } = mapEvent.changes;
	const previous = {
		get: (key: string) =>
			keys.has(key) ? keys.get(key)?.oldValue : yMap.get(key),
		has: (key: string) =>
			keys.has(key) ? keys.get(key)?.action !== "add" : yMap.has(key),
	} as unknown as Y.Map<unknown>;
	return {
		before: getContainerChildIds(yMapToObject(previous)) ?? [],
		after,
	};
}

/** Writes one resource into the shared `resources` map. */
function writeDocumentResource(
	yResources: Y.Map<SerializedResource>,
	resource: DocumentResource,
): void {
	if (resource.type === "external") {
		yResources.set(resource.uid, {
			uid: resource.uid,
			type: "external",
			name: resource.name,
			providerId: resource.providerId,
			dataJson: safeJsonStringifyData(resource.data),
		});
		return;
	}
	yResources.set(resource.uid, {
		uid: resource.uid,
		type: "file",
		name: resource.name,
		mimeType: resource.mimeType,
		hash: resource.hash,
		// A detached copy, so later mutation of the caller's bytes cannot reach
		// the Yjs payload
		bin: new Uint8Array(resource.bin),
	});
}

function safeJsonStringifyData(data: unknown): string {
	return trySerializeExternalResourceData(data) ?? "null";
}

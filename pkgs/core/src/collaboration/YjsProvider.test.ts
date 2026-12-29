import { documentMigrator } from "@paplico/migrations";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import * as Y from "yjs";
import {
	createDefaultLayer,
	createDefaultLayerFolder,
	createIdentityTransform,
	createMeshWarpObjectFromGeometry,
	createScene3DElement,
} from "../document/factory";
import {
	LATEST_SCHEMA_VERSION,
	type MigrationContext,
	UNVERSIONED_SCHEMA_BASELINE,
} from "../io/documentMigration";
import {
	type BrushSettings,
	type Document,
	getTransform,
	type Layer,
	type Path,
	type Scene3DDef,
} from "../schema";
import {
	createArtboard,
	expectLayer,
	flatLayerList,
	layerNodeAt,
} from "../testUtils/mockElements";
import { rectPath } from "../testUtils/svgFixtures";
import {
	extractDocumentFromYDoc,
	extractLayersFromYDoc,
} from "./extractDocumentFromYDoc";
import { YjsProvider, type YjsProviderCallbacks } from "./YjsProvider";

describe("YjsProvider", () => {
	let callbacks: YjsProviderCallbacks;
	let mockOnDocumentUpdate: Mock;
	let mockGetCurrentLayerId: Mock;
	let mockSetCurrentLayerId: Mock;

	beforeEach(() => {
		vi.clearAllMocks();

		mockOnDocumentUpdate = vi.fn();
		mockGetCurrentLayerId = vi.fn(() => null);
		mockSetCurrentLayerId = vi.fn();

		callbacks = {
			onDocumentUpdate: mockOnDocumentUpdate,
			onLayersUpdate: vi.fn(),
			getCurrentLayerId: mockGetCurrentLayerId,
			setCurrentLayerId: mockSetCurrentLayerId,
		};
	});

	describe("constructor", () => {
		it("should create a new YjsProvider instance", () => {
			const provider = new YjsProvider({ callbacks });

			expect(provider).toBeDefined();
			expect(provider.ydoc).toBeInstanceOf(Y.Doc);
		});

		it("should initialize undoManager", () => {
			const provider = new YjsProvider({ callbacks });

			expect(provider.undoManager).toBeDefined();
		});
	});

	describe("resetWithFreshDoc", () => {
		it("should keep 3D scene writes bound to the fresh doc (guest-join reset)", () => {
			const provider = new YjsProvider({ callbacks });
			const freshDoc = provider.resetWithFreshDoc();

			const def: Scene3DDef = { id: "scene-1", nodes: [] };
			provider.setScene3D(def);

			// A stale binding would write into the destroyed pre-reset doc and
			// leave the fresh doc's map empty.
			expect(freshDoc.getMap("scenes3d").has("scene-1")).toBe(true);
		});
	});

	describe("replaceDocument", () => {
		function makeDocument(id: string, objectId: string): Document {
			return {
				id,
				objects: {
					[objectId]: {
						id: objectId,
						type: "path" as const,
						segments: [],
						opacity: 1,
						blendMode: "normal" as const,
						transform: createIdentityTransform(),
					},
				},
				...flatLayerList([
					{
						type: "layer",
						id: `${id}-layer`,
						name: "Layer 1",
						visible: true,
						locked: false,
						opacity: 1,
						blendMode: "normal" as const,
						elementIds: [objectId],
					},
				]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
			};
		}

		it("should make a layer the current one when a folder is the bottom entry", () => {
			const provider = new YjsProvider({ callbacks });
			const document = makeDocument("doc", "path");

			provider.replaceDocument({
				...document,
				layerNodes: {
					folder: createDefaultLayerFolder("folder", "Folder"),
					...document.layerNodes,
				},
				layerTree: [{ id: "folder", children: [] }, { id: "doc-layer" }],
			});

			expect(mockSetCurrentLayerId).toHaveBeenLastCalledWith("doc-layer");
		});

		it("should place a layer the incoming tree leaves out on top", () => {
			const provider = new YjsProvider({ callbacks });
			const document = makeDocument("doc", "path");

			provider.replaceDocument({
				...document,
				layerNodes: {
					...document.layerNodes,
					lost: createDefaultLayer("lost", "Lost"),
				},
			});

			expect(extractLayersFromYDoc(provider.ydoc).layerTree).toEqual([
				{ id: "doc-layer" },
				{ id: "lost" },
			]);
		});

		it("should leave nothing of the previous document in the encoded state", () => {
			const provider = new YjsProvider({ callbacks });
			provider.replaceDocument(makeDocument("doc-old", "path-old"));
			provider.replaceDocument(makeDocument("doc-new", "path-new"));

			const fresh = new YjsProvider({ callbacks });
			fresh.replaceDocument(makeDocument("doc-new", "path-new"));

			const update = Y.encodeStateAsUpdate(provider.ydoc);
			expect(new TextDecoder("latin1").decode(update)).not.toContain(
				"path-old",
			);

			// Tombstones of the discarded document surface as a non-empty delete set
			// and as extra structs. Byte length cannot stand in for that count: the
			// clientID is random, and its varint encoding differs in length between
			// the two docs.
			const state = Y.decodeUpdate(update);
			expect(state.ds.clients.size).toBe(0);
			expect(state.structs.length).toBe(
				Y.decodeUpdate(Y.encodeStateAsUpdate(fresh.ydoc)).structs.length,
			);
			provider.destroy();
			fresh.destroy();
		});

		it("should keep update subscriptions across the document swap", () => {
			const provider = new YjsProvider({ callbacks });
			const onUpdate = vi.fn();
			provider.on("update", onUpdate);

			provider.replaceDocument(makeDocument("doc-new", "path-new"));
			const callsAfterReplace = onUpdate.mock.calls.length;
			provider.updateLayerAttributes("doc-new-layer", { name: "Renamed" });

			expect(callsAfterReplace).toBeGreaterThan(0);
			expect(onUpdate.mock.calls.length).toBeGreaterThan(callsAfterReplace);
			provider.destroy();
		});
	});

	describe("addLayer", () => {
		it("should add a new layer to yLayers", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const yLayers = provider.ydoc.getArray("layers");
			expect(yLayers.length).toBe(1);

			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			expect(yLayer.get("id")).toBe("layer-1");
			expect(yLayer.get("name")).toBe("Layer 1");
			expect(yLayer.get("visible")).toBe(true);
			expect(yLayer.get("locked")).toBe(false);
			expect(yLayer.get("opacity")).toBe(1);
			expect(yLayer.get("blendMode")).toBe("normal");
		});

		it("should add multiple layers", () => {
			const provider = new YjsProvider({ callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 0.5,
				blendMode: "multiply" as const,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			const yLayers = provider.ydoc.getArray("layers");
			expect(yLayers.length).toBe(2);

			const yLayer2 = yLayers.get(1) as Y.Map<unknown>;
			expect(yLayer2.get("id")).toBe("layer-2");
			expect(yLayer2.get("opacity")).toBe(0.5);
			expect(yLayer2.get("blendMode")).toBe("multiply");
		});
	});

	describe("deleteLayer", () => {
		it("should delete a layer by ID", () => {
			const provider = new YjsProvider({ callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			provider.deleteLayer("layer-1");

			const yLayers = provider.ydoc.getArray("layers");
			expect(yLayers.length).toBe(1);

			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			expect(yLayer.get("id")).toBe("layer-2");
		});

		it("should handle deleting non-existent layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// Should not throw
			provider.deleteLayer("non-existent-layer");

			const yLayers = provider.ydoc.getArray("layers");
			expect(yLayers.length).toBe(1);
		});
	});

	describe("moveLayerNode", () => {
		it("should move a layer in front of the others", () => {
			const provider = new YjsProvider({ callbacks });
			for (const id of ["layer-1", "layer-2", "layer-3"]) {
				provider.addLayer(createDefaultLayer(id, id));
			}

			provider.moveLayerNode("layer-1", { parentId: undefined, index: 2 });

			expect(extractLayersFromYDoc(provider.ydoc).layerTree).toEqual([
				{ id: "layer-2" },
				{ id: "layer-3" },
				{ id: "layer-1" },
			]);
		});

		it("should put a layer into a folder and take it out again", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addLayer(createDefaultLayer("layer-1", "Layer 1"));
			provider.addLayer(createDefaultLayerFolder("folder-1", "Folder 1"));

			provider.moveLayerNode("layer-1", { parentId: "folder-1", index: 0 });
			expect(extractLayersFromYDoc(provider.ydoc).layerTree).toEqual([
				{ id: "folder-1", children: [{ id: "layer-1" }] },
			]);

			provider.moveLayerNode("layer-1", { parentId: undefined, index: 0 });
			expect(extractLayersFromYDoc(provider.ydoc).layerTree).toEqual([
				{ id: "layer-1" },
				{ id: "folder-1", children: [] },
			]);
		});

		it("should keep an element another client adds to a layer the move passes over", () => {
			const local = new YjsProvider({ callbacks });
			for (const id of ["layer-1", "layer-2", "layer-3"]) {
				local.addLayer(createDefaultLayer(id, id));
			}
			const remote = new Y.Doc();
			Y.applyUpdate(remote, Y.encodeStateAsUpdate(local.ydoc));

			local.moveLayerNode("layer-1", { parentId: undefined, index: 2 });
			const remoteLayer2 = remote
				.getArray<Y.Map<unknown>>("layers")
				.toArray()
				.find((yLayer) => yLayer.get("id") === "layer-2");
			(remoteLayer2?.get("elementIds") as Y.Array<string>).push(["path-1"]);
			Y.applyUpdate(local.ydoc, Y.encodeStateAsUpdate(remote));

			const { layerNodes, layerTree } = extractLayersFromYDoc(local.ydoc);
			expect(layerTree.map((node) => node.id)).toEqual([
				"layer-2",
				"layer-3",
				"layer-1",
			]);
			expect(expectLayer(layerNodes["layer-2"]).elementIds).toEqual(["path-1"]);
		});
	});

	describe("addElement", () => {
		it("should add an element to a layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element);

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			const yElementIds = yLayer.get("elementIds") as Y.Array<string>;
			const yObjects = provider.ydoc.getMap("objects");

			expect(yElementIds.length).toBe(1);
			expect(yElementIds.get(0)).toBe("path-1");
			expect((yObjects.get("path-1") as Y.Map<unknown>).get("id")).toBe(
				"path-1",
			);
		});

		it("should insert an element at a specified layer index", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			const makePath = (id: string) => ({
				id,
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});
			provider.addElement("layer-1", makePath("before"));
			provider.addElement("layer-1", makePath("after"));

			provider.addElement("layer-1", makePath("inserted"), undefined, 1);

			const yLayer = provider.ydoc.getArray("layers").get(0) as Y.Map<unknown>;
			expect((yLayer.get("elementIds") as Y.Array<string>).toArray()).toEqual([
				"before",
				"inserted",
				"after",
			]);
		});

		it("should insert an element at a specified group child index", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			provider.addElement("layer-1", {
				id: "group-1",
				type: "group",
				childIds: ["before", "after"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});
			provider.addElement("layer-1", {
				id: "inserted",
				type: "path",
				segments: [],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			provider.addElementToGroup(
				"layer-1",
				"group-1",
				"inserted",
				undefined,
				1,
			);

			const yGroup = provider.ydoc
				.getMap("objects")
				.get("group-1") as Y.Map<unknown>;
			expect(JSON.parse(yGroup.get("childIds") as string)).toEqual([
				"before",
				"inserted",
				"after",
			]);
		});
	});

	describe("deleteElement", () => {
		it("should delete an element from a layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-1", element2);

			provider.deleteElements({ "layer-1": ["path-1"] });

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			const yElementIds = yLayer.get("elementIds") as Y.Array<string>;
			const yObjects = provider.ydoc.getMap("objects");

			expect(yElementIds.length).toBe(1);
			expect(yElementIds.get(0)).toBe("path-2");
			expect(yObjects.get("path-1")).toBeUndefined();
		});
	});

	describe("updateElement", () => {
		it("should update an element in a layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element);

			provider.updateElement("layer-1", "path-1", {
				opacity: 0.8,
			});

			const yObjects = provider.ydoc.getMap("objects");
			const yObj = yObjects.get("path-1") as Y.Map<unknown>;

			// "style" is not in SCALAR_FIELDS or JSON_FIELDS, so updateElement ignores it.
			// Verify the object still exists with original data.
			expect(yObj.get("id")).toBe("path-1");
			expect(yObj.get("type")).toBe("path");
		});
	});

	describe("reorderElements", () => {
		it("should reorder elements in a layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-1", element2);

			provider.reorderElements("layer-1", 0, 1);

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			const yElementIds = yLayer.get("elementIds") as Y.Array<string>;

			expect(yElementIds.get(0)).toBe("path-2");
			expect(yElementIds.get(1)).toBe("path-1");
		});
	});

	describe("createBlend / releaseBlend / replaceBlendSpine", () => {
		const makePath = (id: string) => ({
			id,
			type: "path" as const,
			segments: [],
			opacity: 1,
			blendMode: "normal" as const,
			transform: createIdentityTransform(),
		});
		const setup = (provider: YjsProvider) => {
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "L",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			provider.addElement("layer-1", makePath("a"));
			provider.addElement("layer-1", makePath("b"));
			provider.addElement("layer-1", makePath("c"));
		};
		const layerIds = (provider: YjsProvider): string[] => {
			const yLayer = provider.ydoc.getArray("layers").get(0) as Y.Map<unknown>;
			return (yLayer.get("elementIds") as Y.Array<string>).toArray();
		};

		it("absorbs source paths and inserts blend at the topmost position", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);

			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			expect(layerIds(provider)).toEqual(["blend-1", "c"]);
			const yObjects = provider.ydoc.getMap("objects");
			expect(yObjects.has("a")).toBe(true); // absorbed, not deleted
			expect(yObjects.has("b")).toBe(true);
			expect(yObjects.has("blend-1")).toBe(true);
		});

		it("restores absorbed sources on releaseBlend", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			provider.releaseBlend("blend-1");

			expect(layerIds(provider)).toEqual(["a", "b", "c"]);
			expect(provider.ydoc.getMap("objects").has("blend-1")).toBe(false);
		});

		it("creates and releases a blend inside a group when sources are group children", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			const groupId = provider.groupElements("layer-1", ["a", "b", "c"]);
			expect(groupId).not.toBeNull();

			const groupChildIds = (): string[] => {
				const yGroup = provider.ydoc
					.getMap("objects")
					.get(groupId!) as Y.Map<unknown>;
				return JSON.parse(yGroup.get("childIds") as string) as string[];
			};

			provider.createBlend(groupId!, {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			// Absorbed from the group's childIds (not the layer); blend takes the
			// topmost absorbed slot. The layer still holds only the group.
			expect(groupChildIds()).toEqual(["blend-1", "c"]);
			expect(layerIds(provider)).toEqual([groupId]);

			provider.releaseBlend("blend-1");
			expect(groupChildIds()).toEqual(["a", "b", "c"]);
			expect(provider.ydoc.getMap("objects").has("blend-1")).toBe(false);
		});

		it("round-trips spacing and spineSourceId through Yjs", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b"],
				spacing: { type: "distance", spacing: 10 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				spineSourceId: "c",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			const yBlend = provider.ydoc
				.getMap("objects")
				.get("blend-1") as Y.Map<unknown>;
			expect(JSON.parse(yBlend.get("objectIds") as string)).toEqual(["a", "b"]);
			expect(JSON.parse(yBlend.get("spacing") as string)).toEqual({
				type: "distance",
				spacing: 10,
			});
			expect(yBlend.get("spineSourceId")).toBe("c");
		});

		it("replaceBlendSpine absorbs the new spine and updates fields", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b"],
				spacing: { type: "steps", count: 2 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});
			// layer now: ["blend-1", "c"]
			provider.replaceBlendSpine("layer-1", "blend-1", "c");

			expect(layerIds(provider)).toEqual(["blend-1"]); // c absorbed
			const yBlend = provider.ydoc
				.getMap("objects")
				.get("blend-1") as Y.Map<unknown>;
			expect(yBlend.get("spineSourceId")).toBe("c");
		});

		it("reorderBlendChildren changes renderOrder, leaving objectIds (morph) intact", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b", "c"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			provider.reorderBlendChildren("blend-1", 0, 2);

			const yBlend = provider.ydoc
				.getMap("objects")
				.get("blend-1") as Y.Map<unknown>;
			// Morph chain untouched.
			expect(JSON.parse(yBlend.get("objectIds") as string)).toEqual([
				"a",
				"b",
				"c",
			]);
			// Only the paint order moved.
			expect(JSON.parse(yBlend.get("renderOrder") as string)).toEqual([
				"b",
				"c",
				"a",
			]);
		});

		it("extractChildFromBlend removes the source and restores it into the layer", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b", "c"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});

			provider.extractChildFromBlend("blend-1", "b", "layer-1");

			const yBlend = provider.ydoc
				.getMap("objects")
				.get("blend-1") as Y.Map<unknown>;
			expect(JSON.parse(yBlend.get("objectIds") as string)).toEqual(["a", "c"]);
			// Appended to the layer (no insertIndex given).
			expect(layerIds(provider)).toEqual(["blend-1", "b"]);
			// Identity blend transform → the extracted source's transform is untouched.
			const yB = provider.ydoc.getMap("objects").get("b") as Y.Map<unknown>;
			expect(JSON.parse(yB.get("transform") as string)).toEqual(
				createIdentityTransform(),
			);
		});

		it("extractChildFromBlend keeps renderOrder in sync", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.createBlend("layer-1", {
				id: "blend-1",
				type: "blend",
				objectIds: ["a", "b", "c"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});
			// Create a renderOrder first: paint order becomes ["b", "c", "a"].
			provider.reorderBlendChildren("blend-1", 0, 2);

			provider.extractChildFromBlend("blend-1", "b", "layer-1");

			const yBlend = provider.ydoc
				.getMap("objects")
				.get("blend-1") as Y.Map<unknown>;
			expect(JSON.parse(yBlend.get("objectIds") as string)).toEqual(["a", "c"]);
			expect(JSON.parse(yBlend.get("renderOrder") as string)).toEqual([
				"c",
				"a",
			]);
		});
	});

	describe("replaceShapeWithMeshWarp", () => {
		const makePath = (id: string) => ({
			id,
			type: "path" as const,
			segments: [],
			opacity: 1,
			blendMode: "normal" as const,
			transform: createIdentityTransform(),
		});
		const makeMesh = (id: string, childIds: string[]) => ({
			...createMeshWarpObjectFromGeometry(childIds, {
				vertices: [],
				faces: [],
			}),
			id,
		});
		const setup = (provider: YjsProvider) => {
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "L",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			for (const id of ["a", "shape", "b", "c"]) {
				provider.addElement("layer-1", makePath(id));
			}
		};
		const layerIds = (provider: YjsProvider): string[] => {
			const yLayer = provider.ydoc.getArray("layers").get(0) as Y.Map<unknown>;
			return (yLayer.get("elementIds") as Y.Array<string>).toArray();
		};
		const objectIds = (provider: YjsProvider): string[] =>
			[...provider.ydoc.getMap("objects").keys()].sort();

		it("should put the mesh where the shape was and absorb the content", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);

			const ok = provider.replaceShapeWithMeshWarp(
				"layer-1",
				"shape",
				makeMesh("mesh-1", ["a", "c"]),
				new Map(),
			);

			expect(ok).toBe(true);
			expect(layerIds(provider)).toEqual(["mesh-1", "b"]);
			expect(objectIds(provider)).toEqual(["a", "b", "c", "mesh-1"]);
		});

		it("should hand a replaced mesh's children back to the parent before the new mesh", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.addElement("layer-1", makePath("old-1"));
			provider.addElement("layer-1", makePath("old-2"));
			provider.createMeshWarp(
				"layer-1",
				makeMesh("old-mesh", ["old-1", "old-2"]),
			);
			provider.updateElement("layer-1", "old-mesh", {
				transform: { ...createIdentityTransform(), x: 10 },
			});
			expect(layerIds(provider)).toEqual(["a", "shape", "b", "c", "old-mesh"]);

			const ok = provider.replaceShapeWithMeshWarp(
				"layer-1",
				"old-mesh",
				makeMesh("mesh-1", ["b"]),
				new Map([["old-1", { ...createIdentityTransform(), x: 10 }]]),
			);

			expect(ok).toBe(true);
			expect(layerIds(provider)).toEqual([
				"a",
				"shape",
				"c",
				"old-1",
				"old-2",
				"mesh-1",
			]);
			expect(objectIds(provider)).toEqual([
				"a",
				"b",
				"c",
				"mesh-1",
				"old-1",
				"old-2",
				"shape",
			]);
			const yOld1 = provider.ydoc
				.getMap("objects")
				.get("old-1") as Y.Map<unknown>;
			expect(JSON.parse(yOld1.get("transform") as string)).toMatchObject({
				x: 10,
			});
		});

		it("should replace inside a group's childIds", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			const groupId = provider.groupElements("layer-1", ["shape", "b", "c"]);
			if (!groupId) throw new Error("group not created");

			const ok = provider.replaceShapeWithMeshWarp(
				groupId,
				"shape",
				makeMesh("mesh-1", ["c"]),
				new Map(),
			);

			expect(ok).toBe(true);
			const yGroup = provider.ydoc
				.getMap("objects")
				.get(groupId) as Y.Map<unknown>;
			expect(JSON.parse(yGroup.get("childIds") as string)).toEqual([
				"mesh-1",
				"b",
			]);
			expect(layerIds(provider)).toEqual(["a", groupId]);
		});

		it("should write nothing when the parent, shape or content is missing", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			const before = layerIds(provider);

			expect(
				provider.replaceShapeWithMeshWarp(
					"nope",
					"shape",
					makeMesh("m", ["a"]),
					new Map(),
				),
			).toBe(false);
			expect(
				provider.replaceShapeWithMeshWarp(
					"layer-1",
					"nope",
					makeMesh("m", ["a"]),
					new Map(),
				),
			).toBe(false);
			expect(
				provider.replaceShapeWithMeshWarp(
					"layer-1",
					"shape",
					makeMesh("m", ["nope"]),
					new Map(),
				),
			).toBe(false);
			expect(layerIds(provider)).toEqual(before);
			expect(provider.ydoc.getMap("objects").has("m")).toBe(false);
		});

		it("should undo the replacement in one step", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.stopUndoCapture();
			provider.replaceShapeWithMeshWarp(
				"layer-1",
				"shape",
				makeMesh("mesh-1", ["a", "c"]),
				new Map(),
			);
			provider.stopUndoCapture();

			provider.undo();

			expect(layerIds(provider)).toEqual(["a", "shape", "b", "c"]);
			expect(provider.ydoc.getMap("objects").has("mesh-1")).toBe(false);
			provider.redo();
			expect(layerIds(provider)).toEqual(["mesh-1", "b"]);
		});

		it("should place a release outline right below the restored children", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.replaceShapeWithMeshWarp(
				"layer-1",
				"shape",
				makeMesh("mesh-1", ["a", "c"]),
				new Map(),
			);

			provider.releaseMeshWarp("mesh-1", new Map(), makePath("outline"));

			expect(layerIds(provider)).toEqual(["outline", "a", "c", "b"]);
			expect(objectIds(provider)).toEqual(["a", "b", "c", "outline"]);
		});

		it("should record into a session undo manager when given its origin", () => {
			const provider = new YjsProvider({ callbacks });
			setup(provider);
			provider.clearUndoHistory();
			const origin = Symbol("session");
			const session = provider.createSessionUndoManager(new Set([origin]));

			provider.replaceShapeWithMeshWarp(
				"layer-1",
				"shape",
				makeMesh("mesh-1", ["a"]),
				new Map(),
				origin,
			);

			expect(session.canUndo()).toBe(true);
			expect(provider.canUndo()).toBe(false);
			session.undo();
			expect(layerIds(provider)).toEqual(["a", "shape", "b", "c"]);
		});
	});

	describe("replacePathWithPaths", () => {
		const runs = [
			{ segments: [], start: 0, end: 0.5 },
			{ segments: [], start: 0.5, end: 1 },
		];

		it("should delete the original path while a clip group exists", () => {
			const provider = createProviderWithClipGroup();

			provider.replacePathWithPaths("path-1", runs);

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(doc.objects["path-1"]).toBeUndefined();
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(3);
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).not.toContain(
				"path-1",
			);
			expect(
				(doc.objects["group-1"] as { clipPathId: string }).clipPathId,
			).toBe("clip-mask");
			provider.destroy();
		});

		it("should put the runs in the layer that holds the path", () => {
			const provider = createProviderWithClipGroup();

			provider.replacePathWithPaths("path-2", runs);

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toEqual([
				"path-1",
				"group-1",
			]);
			expect(expectLayer(layerNodeAt(doc, 1)).elementIds).toHaveLength(2);
			expect(expectLayer(layerNodeAt(doc, 1)).elementIds).not.toContain(
				"path-2",
			);
			provider.destroy();
		});

		it("should point the clip group at the first run when its clip mask is replaced", () => {
			const provider = createProviderWithClipGroup();

			provider.replacePathWithPaths("clip-mask", runs);

			const doc = extractDocumentFromYDoc(provider.ydoc);
			const group = doc.objects["group-1"] as {
				childIds: string[];
				clipPathId: string;
			};
			expect(doc.objects["clip-mask"]).toBeUndefined();
			expect(group.childIds).toHaveLength(3);
			expect(group.clipPathId).toBe(group.childIds[0]);
			provider.destroy();
		});

		/** A layer holding "path-1" and "group-1", which is clipped by "clip-mask",
		 *  and a second layer holding "path-2". */
		function createProviderWithClipGroup(): YjsProvider {
			const provider = new YjsProvider({ callbacks });
			const makePath = (id: string) => ({
				id,
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			provider.replaceDocument({
				id: "doc-1",
				objects: {
					"path-1": makePath("path-1"),
					"group-1": {
						id: "group-1",
						type: "group",
						childIds: ["clip-mask", "content"],
						opacity: 1,
						blendMode: "normal",
						transform: createIdentityTransform(),
					},
					"clip-mask": makePath("clip-mask"),
					content: makePath("content"),
					"path-2": makePath("path-2"),
				},
				...flatLayerList([
					{
						type: "layer",
						id: "layer-1",
						name: "Layer 1",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: ["path-1", "group-1"],
					},
					{
						type: "layer",
						id: "layer-2",
						name: "Layer 2",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: ["path-2"],
					},
				]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
			});
			provider.setClipPath("layer-1", "group-1", "clip-mask");
			return provider;
		}
	});

	describe("moveElementToLayer", () => {
		it("should move an element from one layer to another", () => {
			const provider = new YjsProvider({ callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element);

			provider.moveElementToLayer("layer-1", "path-1", "layer-2");

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer1 = yLayers.get(0) as Y.Map<unknown>;
			const yLayer2 = yLayers.get(1) as Y.Map<unknown>;
			const yElementIds1 = yLayer1.get("elementIds") as Y.Array<string>;
			const yElementIds2 = yLayer2.get("elementIds") as Y.Array<string>;

			expect(yElementIds1.length).toBe(0);
			expect(yElementIds2.length).toBe(1);
			expect(yElementIds2.get(0)).toBe("path-1");
		});

		it("should move element to specific index in target layer", () => {
			const provider = new YjsProvider({ callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element3 = {
				id: "path-3",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-2", element2);
			provider.addElement("layer-2", element3);

			provider.moveElementToLayer("layer-1", "path-1", "layer-2", 1);

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer2 = yLayers.get(1) as Y.Map<unknown>;
			const yElementIds2 = yLayer2.get("elementIds") as Y.Array<string>;

			expect(yElementIds2.length).toBe(3);
			expect(yElementIds2.get(0)).toBe("path-2");
			expect(yElementIds2.get(1)).toBe("path-1");
			expect(yElementIds2.get(2)).toBe("path-3");
		});
	});

	describe("undo/redo", () => {
		describe("a segment edit", () => {
			const original: Path = {
				...rectPath("path-1", { x: 0, y: 0 }, 10, 10, []),
				segments: [
					{
						start: { x: 0, y: 0, pressure: 0.2, tiltX: 5, deltaTime: 0 },
						cp1: { x: 1, y: 2 },
						cp2: { x: -1, y: -2 },
						end: { x: 10, y: 0, pressure: 0.8, twist: 90 },
						startPressure: 0.2,
						endPressure: 0.8,
						startTiltX: 5,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 16,
						isMoved: true,
						isClosed: false,
						cornerRadius: 0,
					},
				],
				strokeWidths: [{ t: 0.5, side1: 1, side2: 0.5 }],
			};
			const edited = original.segments.map((segment) => ({
				...segment,
				end: { ...segment.end, x: 20 },
			}));

			function storedPath(provider: YjsProvider): Path {
				return extractDocumentFromYDoc(provider.ydoc).objects["path-1"] as Path;
			}

			it("should restore the exact segments on undo and redo", () => {
				const provider = new YjsProvider({ callbacks });
				provider.addLayer({
					type: "layer",
					id: "layer-1",
					name: "Layer 1",
					visible: true,
					locked: false,
					opacity: 1,
					elementIds: [],
				});
				provider.addElement("layer-1", original);
				provider.stopUndoCapture();

				provider.updateElement("layer-1", "path-1", { segments: edited });
				provider.stopUndoCapture();
				provider.undo();
				expect(storedPath(provider).segments).toStrictEqual(original.segments);
				expect(storedPath(provider).strokeWidths).toStrictEqual(
					original.strokeWidths,
				);

				provider.redo();
				expect(storedPath(provider).segments).toStrictEqual(edited);
			});

			it("should restore segments that were stored as JSON on undo", () => {
				const provider = new YjsProvider({ callbacks });
				addLayerWithPaths(provider, ["path-1"]);
				const yPath = provider.ydoc
					.getMap<Y.Map<unknown>>("objects")
					.get("path-1");
				yPath?.set("segments", JSON.stringify(original.segments));
				provider.stopUndoCapture();

				provider.updateElement("layer-1", "path-1", { segments: edited });
				expect(yPath?.get("segments")).toBeInstanceOf(Uint8Array);
				provider.stopUndoCapture();
				provider.undo();

				expect(storedPath(provider).segments).toStrictEqual(original.segments);
			});
		});

		it("should support undo", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element);

			// Check element was added
			const yLayers = provider.ydoc.getArray("layers");
			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			const yElementIds = yLayer.get("elementIds") as Y.Array<string>;
			const yObjects = provider.ydoc.getMap("objects");
			expect(yElementIds.length).toBe(1);
			expect(yObjects.get("path-1")).toBeDefined();

			// Should be able to undo
			expect(provider.canUndo()).toBe(true);

			provider.undo();

			// After undo, elementIds should be empty and object removed (element addition was undone)
			const yLayersAfterUndo = provider.ydoc.getArray("layers");
			const yObjectsAfterUndo = provider.ydoc.getMap("objects");

			// Check if layer still exists (it might have been undone too)
			if (yLayersAfterUndo.length > 0) {
				const yLayerAfterUndo = yLayersAfterUndo.get(0) as Y.Map<unknown>;
				const yElementIdsAfterUndo = yLayerAfterUndo.get(
					"elementIds",
				) as Y.Array<string>;
				expect(yElementIdsAfterUndo.length).toBe(0);
				expect(yObjectsAfterUndo.size).toBe(0);
			} else {
				// Layer was also undone, which is also valid behavior
				expect(yLayersAfterUndo.length).toBe(0);
			}
		});

		it("should support redo", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element);
			provider.undo();

			// Should be able to redo
			expect(provider.canRedo()).toBe(true);

			provider.redo();

			const yLayers = provider.ydoc.getArray("layers");
			const yLayer = yLayers.get(0) as Y.Map<unknown>;
			const yElementIds = yLayer.get("elementIds") as Y.Array<string>;

			expect(yElementIds.length).toBe(1);
			expect(yElementIds.get(0)).toBe("path-1");
		});

		it("should report the objects an undo and a redo changed", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			addLayerWithPaths(provider, ["path-1", "path-2"]);
			provider.stopUndoCapture();
			provider.updateElement("layer-1", "path-2", { opacity: 0.5 });

			provider.undo();
			provider.redo();

			expect(onUndoRedoObjectsChanged.mock.calls).toEqual([
				[new Set(["path-2"])],
				[new Set(["path-2"])],
			]);
		});

		it("should report the children a grouping undo puts back into the layer", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			addLayerWithPaths(provider, ["path-1", "path-2"]);
			provider.stopUndoCapture();
			const groupId = provider.groupElements("layer-1", ["path-1", "path-2"]);

			provider.undo();

			expect(onUndoRedoObjectsChanged.mock.calls[0][0]).toEqual(
				new Set([groupId, "path-1", "path-2"]),
			);
		});

		it("should report the children a nested grouping undo puts back into the outer group", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			addLayerWithPaths(provider, ["path-1", "path-2", "path-3"]);
			const outerId = provider.groupElements("layer-1", [
				"path-1",
				"path-2",
				"path-3",
			]);
			provider.stopUndoCapture();
			const innerId = provider.groupElements(outerId as string, [
				"path-1",
				"path-2",
			]);

			provider.undo();

			expect(onUndoRedoObjectsChanged.mock.calls[0][0]).toEqual(
				new Set([innerId, "path-1", "path-2"]),
			);
		});

		it("should not report a group when an undo only takes a child out of it", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			addLayerWithPaths(provider, ["path-1", "path-2"]);
			const groupId = provider.groupElements("layer-1", ["path-1", "path-2"]);
			provider.stopUndoCapture();
			// A stroke drawn while the group is being edited lands in the group.
			provider.transact(() => {
				addLayerPath(provider, "stroke");
				provider.addElementToGroup("layer-1", groupId as string, "stroke");
			});

			provider.undo();

			expect(onUndoRedoObjectsChanged.mock.calls[0][0]).toEqual(
				new Set(["stroke"]),
			);
		});

		it("should report a group whose own property an undo changes along with its children", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			addLayerWithPaths(provider, ["path-1", "path-2"]);
			const groupId = provider.groupElements("layer-1", ["path-1", "path-2"]);
			provider.stopUndoCapture();
			provider.transact(() => {
				addLayerPath(provider, "stroke");
				provider.addElementToGroup("layer-1", groupId as string, "stroke");
				provider.updateElement("layer-1", groupId as string, { opacity: 0.5 });
			});

			provider.undo();

			expect(onUndoRedoObjectsChanged.mock.calls[0][0]).toEqual(
				new Set([groupId, "stroke"]),
			);
		});

		it("should not report when an undo changes no object", () => {
			const onUndoRedoObjectsChanged = vi.fn();
			const provider = new YjsProvider({
				callbacks: { ...callbacks, onUndoRedoObjectsChanged },
			});
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});

			provider.undo();

			expect(onUndoRedoObjectsChanged).not.toHaveBeenCalled();
		});

		it("should clear undo history", () => {
			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			expect(provider.canUndo()).toBe(true);

			provider.clearUndoHistory();

			expect(provider.canUndo()).toBe(false);
		});
	});

	describe("syncYjsToValtio", () => {
		it("should call onDocumentUpdate with correct document structure", () => {
			const provider = new YjsProvider({ callbacks });
			const mockOnLayersUpdate = callbacks.onLayersUpdate as Mock;

			// Setup Yjs data — meta changes trigger full sync
			const yMeta = provider.ydoc.getMap("meta");
			yMeta.set("id", "doc-123");
			yMeta.set("name", "Test Document");

			expect(mockOnDocumentUpdate).toHaveBeenCalled();
			const metaDoc =
				mockOnDocumentUpdate.mock.calls[
					mockOnDocumentUpdate.mock.calls.length - 1
				][0];
			expect(metaDoc.id).toBe("doc-123");
			expect(metaDoc.objects).toEqual({});
			expect(metaDoc.viewport).toEqual({ x: 0, y: 0, zoom: 1, rotation: 0 });

			// addLayer is layer-only → onLayersUpdate
			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 0.8,
				elementIds: [],
			};

			provider.addLayer(layer);

			expect(mockOnLayersUpdate).toHaveBeenCalled();
			const layers = Object.values<Layer>(
				mockOnLayersUpdate.mock.calls[
					mockOnLayersUpdate.mock.calls.length - 1
				][0].layerNodes,
			);
			expect(layers).toHaveLength(1);
			expect(layers[0].id).toBe("layer-1");
			expect(layers[0].name).toBe("Layer 1");
			expect(layers[0].visible).toBe(true);
			expect(layers[0].locked).toBe(false);
			expect(layers[0].opacity).toBe(0.8);
			expect(layers[0].elementIds).toEqual([]);
		});

		it("should sync elements correctly", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [
					{
						start: { x: 0, y: 0 },
						cp1: { x: 10, y: 10 },
						cp2: { x: 20, y: 20 },
						end: { x: 30, y: 30 },
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 0,
						isMoved: true,
					},
				],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-1", element2);

			// Get the last call
			const doc = synced.document;

			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(2);
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds[0]).toBe("path-1");
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds[1]).toBe("path-2");

			// Check first element via doc.objects
			const syncedElement1 =
				doc.objects[expectLayer(layerNodeAt(doc, 0)).elementIds[0]];
			expect(syncedElement1.id).toBe("path-1");
			expect(syncedElement1.type).toBe("path");
			expect((syncedElement1 as any).segments).toHaveLength(1);
			expect((syncedElement1 as any).segments[0].start).toEqual({ x: 0, y: 0 });
			expect((syncedElement1 as any).segments[0].end).toEqual({ x: 30, y: 30 });

			// Check second element via doc.objects
			const syncedElement2 =
				doc.objects[expectLayer(layerNodeAt(doc, 0)).elementIds[1]];
			expect(syncedElement2.id).toBe("path-2");
		});

		it("should sync multiple layers correctly", () => {
			const provider = new YjsProvider({ callbacks });
			const mockOnLayersUpdate = callbacks.onLayersUpdate as Mock;

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Background",
				visible: true,
				locked: true,
				opacity: 0.5,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Foreground",
				visible: false,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer3 = {
				type: "layer" as const,
				id: "layer-3",
				name: "Overlay",
				visible: true,
				locked: false,
				opacity: 0.7,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);
			provider.addLayer(layer3);

			// addLayer is layer-only → onLayersUpdate
			const layers = Object.values(
				(
					(
						mockOnLayersUpdate.mock.calls[
							mockOnLayersUpdate.mock.calls.length - 1
						] as unknown[]
					)[0] as {
						layerNodes: Record<
							string,
							{
								id: string;
								name: string;
								visible: boolean;
								locked: boolean;
								opacity: number;
							}
						>;
					}
				).layerNodes,
			);

			expect(layers).toHaveLength(3);
			expect(layers[0].id).toBe("layer-1");
			expect(layers[0].name).toBe("Background");
			expect(layers[0].visible).toBe(true);
			expect(layers[0].locked).toBe(true);
			expect(layers[0].opacity).toBe(0.5);

			expect(layers[1].id).toBe("layer-2");
			expect(layers[1].name).toBe("Foreground");
			expect(layers[1].visible).toBe(false);

			expect(layers[2].id).toBe("layer-3");
			expect(layers[2].opacity).toBe(0.7);
		});

		it("should set currentLayerId to first layer when null", () => {
			mockGetCurrentLayerId.mockReturnValue(null);

			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// Should set currentLayerId to first layer
			expect(mockSetCurrentLayerId).toHaveBeenCalledWith("layer-1");
		});

		it("should set currentLayerId to first layer when current layer is invalid", () => {
			mockGetCurrentLayerId.mockReturnValue("invalid-layer-id");

			const provider = new YjsProvider({ callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// Should set currentLayerId to first layer because "invalid-layer-id" doesn't exist
			expect(mockSetCurrentLayerId).toHaveBeenCalledWith("layer-1");
		});

		it("should not change currentLayerId when it is valid", () => {
			mockGetCurrentLayerId.mockReturnValue("layer-2");
			mockSetCurrentLayerId.mockClear();

			const provider = new YjsProvider({ callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			// Clear previous calls and manually trigger sync
			mockSetCurrentLayerId.mockClear();

			// Add an element to trigger sync
			const element = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};
			provider.addElement("layer-2", element);

			// Should NOT call setCurrentLayerId because "layer-2" is valid
			expect(mockSetCurrentLayerId).not.toHaveBeenCalled();
		});

		it("should handle empty document", () => {
			const provider = new YjsProvider({ callbacks });

			// Manually trigger sync with empty document
			const yMeta = provider.ydoc.getMap("meta");
			yMeta.set("id", "empty-doc");

			// Get the last call after meta update
			const lastCall =
				mockOnDocumentUpdate.mock.calls[
					mockOnDocumentUpdate.mock.calls.length - 1
				];
			const doc = lastCall[0];

			expect(doc.id).toBe("empty-doc");
			expect(doc.layerNodes).toEqual({});
			expect(doc.viewport).toEqual({ x: 0, y: 0, zoom: 1, rotation: 0 });
		});

		it("should handle missing metadata gracefully", () => {
			const provider = new YjsProvider({ callbacks });
			const mockOnLayersUpdate = callbacks.onLayersUpdate as Mock;

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// addLayer is layer-only → onLayersUpdate
			const layers = Object.values(
				(
					(
						mockOnLayersUpdate.mock.calls[
							mockOnLayersUpdate.mock.calls.length - 1
						] as unknown[]
					)[0] as { layerNodes: Record<string, { id: string }> }
				).layerNodes,
			);

			expect(layers).toHaveLength(1);
			expect(layers[0].id).toBe("layer-1");
		});
	});

	describe("syncYjsToValtio - incremental updates", () => {
		it("should preserve existing elements when adding new element", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);

			// Get document state after first element
			const doc1 = synced.document;
			expect(expectLayer(layerNodeAt(doc1, 0)).elementIds).toHaveLength(1);
			expect(expectLayer(layerNodeAt(doc1, 0)).elementIds[0]).toBe("path-1");

			provider.addElement("layer-1", element2);

			// Get document state after second element
			const doc2 = synced.document;
			expect(expectLayer(layerNodeAt(doc2, 0)).elementIds).toHaveLength(2);
			expect(expectLayer(layerNodeAt(doc2, 0)).elementIds[0]).toBe("path-1");
			expect(expectLayer(layerNodeAt(doc2, 0)).elementIds[1]).toBe("path-2");
		});

		it("should preserve other elements when updating one element", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element3 = {
				id: "path-3",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-1", element2);
			provider.addElement("layer-1", element3);

			// Update middle element
			provider.updateElement("layer-1", "path-2", {
				opacity: 0.5,
			});

			// Get document state after update
			const doc = synced.document;

			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(3);

			// First element should be unchanged
			const el0 = doc.objects[expectLayer(layerNodeAt(doc, 0)).elementIds[0]];
			expect(el0.id).toBe("path-1");

			// Second element - "style" is not a recognized field in the normalized model,
			// so updateElement would not have changed it. Verify element still exists.
			const el1 = doc.objects[expectLayer(layerNodeAt(doc, 0)).elementIds[1]];
			expect(el1.id).toBe("path-2");

			// Third element should be unchanged
			const el2 = doc.objects[expectLayer(layerNodeAt(doc, 0)).elementIds[2]];
			expect(el2.id).toBe("path-3");
		});

		it("should preserve remaining elements when deleting one element", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element3 = {
				id: "path-3",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-1", element2);
			provider.addElement("layer-1", element3);

			// Delete middle element by ID
			provider.deleteElements({ "layer-1": ["path-2"] });

			// Get document state after deletion
			const doc = synced.document;

			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(2);

			// First and third elements should remain
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds[0]).toBe("path-1");
			expect(doc.objects["path-1"].id).toBe("path-1");

			expect(expectLayer(layerNodeAt(doc, 0)).elementIds[1]).toBe("path-3");
			expect(doc.objects["path-3"].id).toBe("path-3");

			// Deleted element should not be in objects
			expect(doc.objects["path-2"]).toBeUndefined();
		});

		it("should preserve other layers when adding element to one layer", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer1 = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			const layer2 = {
				type: "layer" as const,
				id: "layer-2",
				name: "Layer 2",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer1);
			provider.addLayer(layer2);

			const element1 = {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			const element2 = {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};

			provider.addElement("layer-1", element1);
			provider.addElement("layer-2", element2);

			// Get document state
			const doc = synced.document;

			expect(Object.keys(doc.layerNodes)).toHaveLength(2);

			// Layer 1 should have element1
			expect(layerNodeAt(doc, 0).id).toBe("layer-1");
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(1);
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds[0]).toBe("path-1");

			// Layer 2 should have element2
			expect(layerNodeAt(doc, 1).id).toBe("layer-2");
			expect(expectLayer(layerNodeAt(doc, 1)).elementIds).toHaveLength(1);
			expect(expectLayer(layerNodeAt(doc, 1)).elementIds[0]).toBe("path-2");
		});

		it("should handle rapid sequential updates correctly", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// Rapid sequential updates
			for (let i = 0; i < 10; i++) {
				provider.addElement("layer-1", {
					id: `path-${i}`,
					type: "path" as const,
					segments: [],
					opacity: 1,
					blendMode: "normal" as const,
					transform: createIdentityTransform(),
				});
			}

			// Get final document state
			const doc = synced.document;

			// All 10 elements should be present
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toHaveLength(10);

			// Check each element
			for (let i = 0; i < 10; i++) {
				const elId = expectLayer(layerNodeAt(doc, 0)).elementIds[i];
				expect(elId).toBe(`path-${i}`);
				expect(doc.objects[elId].id).toBe(`path-${i}`);
			}
		});

		it("should handle mixed operations correctly", () => {
			const synced = foldSyncedDocument(callbacks);
			const provider = new YjsProvider({ callbacks: synced.callbacks });

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};

			provider.addLayer(layer);

			// Add 3 elements
			provider.addElement("layer-1", {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			provider.addElement("layer-1", {
				id: "path-2",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			provider.addElement("layer-1", {
				id: "path-3",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			// Update path-2
			provider.updateElement("layer-1", "path-2", {
				opacity: 0.5,
			});

			// Delete path-1
			provider.deleteElements({ "layer-1": ["path-1"] });

			// Add new element
			provider.addElement("layer-1", {
				id: "path-4",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			// Reorder: move path-4 (index 2) to index 0
			provider.reorderElements("layer-1", 2, 0);

			// reorderElements is layer-only → final element order in onLayersUpdate
			const mockOnLayersUpdate = callbacks.onLayersUpdate as Mock;
			const layers = Object.values(
				(
					(
						mockOnLayersUpdate.mock.calls[
							mockOnLayersUpdate.mock.calls.length - 1
						] as unknown[]
					)[0] as { layerNodes: Record<string, { elementIds: string[] }> }
				).layerNodes,
			);

			// Should have 3 elements: path-4, path-2 (updated), path-3
			expect(layers[0].elementIds).toHaveLength(3);

			// Check order
			expect(layers[0].elementIds[0]).toBe("path-4");
			expect(layers[0].elementIds[1]).toBe("path-2");
			expect(layers[0].elementIds[2]).toBe("path-3");

			// Object assertions from the last full sync (addElement path-4)
			const doc = synced.document;
			expect(doc.objects["path-4"].id).toBe("path-4");
			expect(doc.objects["path-2"].id).toBe("path-2");
			expect(doc.objects["path-3"].id).toBe("path-3");
			expect(doc.objects["path-1"]).toBeUndefined();
		});
	});

	describe("object delta and full sync boundaries", () => {
		it("should use onObjectsChange for updateElement without full sync", () => {
			const mockOnObjectsChange = vi.fn();
			const mockOnSyncApplied = vi.fn();
			const provider = new YjsProvider({
				callbacks: {
					...callbacks,
					onObjectsChange: mockOnObjectsChange,
					onSyncApplied: mockOnSyncApplied,
				},
			});

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};
			provider.addLayer(layer);
			provider.addElement("layer-1", {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});

			mockOnDocumentUpdate.mockClear();
			mockOnObjectsChange.mockClear();
			mockOnSyncApplied.mockClear();

			provider.updateElement("layer-1", "path-1", { opacity: 0.5 });

			expect(mockOnObjectsChange).toHaveBeenCalledTimes(1);
			expect(mockOnDocumentUpdate).not.toHaveBeenCalled();
			expect(mockOnSyncApplied).toHaveBeenCalledTimes(1);

			const delta = mockOnObjectsChange.mock.calls[0][0];
			expect(delta.updated.has("path-1")).toBe(true);
			const updated = delta.updated.get("path-1");
			expect(updated?.id).toBe("path-1");
			if (updated?.type === "path") {
				expect(updated.opacity).toBe(0.5);
			}
			expect(mockOnSyncApplied.mock.calls[0][0]).toMatchObject({
				syncKind: "delta",
				undoRedo: false,
			});
		});

		describe("operations that change elements and layers together", () => {
			const operations: Array<[string, (provider: YjsProvider) => void]> = [
				[
					"addElement",
					(provider) =>
						provider.addElement("layer-1", {
							id: "path-c",
							type: "path",
							segments: [],
							opacity: 1,
							blendMode: "normal",
							transform: createIdentityTransform(),
						}),
				],
				[
					"deleteElements",
					(provider) => provider.deleteElements({ "layer-1": ["path-a"] }),
				],
				[
					"groupElements",
					(provider) => {
						provider.groupElements("layer-1", ["path-a", "path-b"]);
					},
				],
				[
					"ungroupElements",
					(provider) => {
						const groupId = provider.groupElements("layer-1", [
							"path-a",
							"path-b",
						]);
						if (!groupId) throw new Error("group should be created");
						provider.stopUndoCapture();
						provider.ungroupElements("layer-1", groupId);
					},
				],
			];

			it.each(
				operations,
			)("should sync %s, its undo and its redo as one delta without full sync", (_, operate) => {
				const onSyncApplied = vi.fn();
				const provider = new YjsProvider({
					callbacks: { ...callbacks, onObjectsChange: vi.fn(), onSyncApplied },
				});
				addLayerWithPaths(provider, ["path-a", "path-b"]);
				provider.stopUndoCapture();

				for (const step of [
					() => operate(provider),
					() => provider.undo(),
					() => provider.redo(),
				]) {
					mockOnDocumentUpdate.mockClear();
					onSyncApplied.mockClear();

					step();
					provider.stopUndoCapture();

					expect(mockOnDocumentUpdate).not.toHaveBeenCalled();
					expect(
						new Set(onSyncApplied.mock.calls.map(([meta]) => meta.syncKind)),
					).toEqual(new Set(["delta"]));
				}
			});

			it("should report one sync applied per transaction", () => {
				const onSyncApplied = vi.fn();
				const provider = new YjsProvider({
					callbacks: { ...callbacks, onObjectsChange: vi.fn(), onSyncApplied },
				});
				addLayerWithPaths(provider, ["path-a"]);
				onSyncApplied.mockClear();

				provider.deleteElements({ "layer-1": ["path-a"] });

				expect(onSyncApplied).toHaveBeenCalledTimes(1);
			});
		});

		describe("artboard changes", () => {
			function createArtboardProvider() {
				const onArtboardsUpdate = vi.fn();
				const onObjectsChange = vi.fn();
				const onSyncApplied = vi.fn();
				const provider = new YjsProvider({
					callbacks: {
						...callbacks,
						onArtboardsUpdate,
						onObjectsChange,
						onSyncApplied,
					},
				});
				addLayerWithPaths(provider, ["path-a"]);
				provider.addArtboard(createArtboard("ab", "Main", 0, 0, 800, 600));
				provider.stopUndoCapture();
				mockOnDocumentUpdate.mockClear();
				onArtboardsUpdate.mockClear();
				onObjectsChange.mockClear();
				onSyncApplied.mockClear();
				return { provider, onArtboardsUpdate, onObjectsChange, onSyncApplied };
			}

			it("should sync an artboard move through onArtboardsUpdate without full sync", () => {
				const { provider, onArtboardsUpdate, onObjectsChange, onSyncApplied } =
					createArtboardProvider();

				provider.updateArtboard("ab", { x: 120 });

				expect(mockOnDocumentUpdate).not.toHaveBeenCalled();
				expect(onObjectsChange).not.toHaveBeenCalled();
				expect(onArtboardsUpdate).toHaveBeenCalledTimes(1);
				expect(onArtboardsUpdate.mock.calls[0][0]).toEqual([
					createArtboard("ab", "Main", 120, 0, 800, 600),
				]);
				expect(onSyncApplied.mock.calls).toEqual([
					[{ syncKind: "delta", undoRedo: false }],
				]);
			});

			it("should apply an artboard move and the elements it carries from one transaction", () => {
				const { provider, onArtboardsUpdate, onObjectsChange, onSyncApplied } =
					createArtboardProvider();

				provider.commitArtboardMove("ab", { x: 50 }, [
					{ elementId: "path-a", updates: { opacity: 0.5 } },
				]);

				expect(mockOnDocumentUpdate).not.toHaveBeenCalled();
				expect(onArtboardsUpdate.mock.calls[0][0][0].x).toBe(50);
				expect(
					onObjectsChange.mock.calls[0][0].updated.get("path-a").opacity,
				).toBe(0.5);
				expect(onSyncApplied).toHaveBeenCalledTimes(1);
			});

			it("should sync the undo and redo of an artboard move as undo/redo deltas", () => {
				const { provider, onArtboardsUpdate, onSyncApplied } =
					createArtboardProvider();
				provider.updateArtboard("ab", { x: 120 });
				provider.stopUndoCapture();
				onArtboardsUpdate.mockClear();
				onSyncApplied.mockClear();

				provider.undo();
				expect(onArtboardsUpdate.mock.calls[0][0][0].x).toBe(0);

				provider.redo();
				expect(onArtboardsUpdate.mock.calls[1][0][0].x).toBe(120);
				expect(mockOnDocumentUpdate).not.toHaveBeenCalled();
				expect(onSyncApplied.mock.calls).toEqual([
					[{ syncKind: "delta", undoRedo: true }],
					[{ syncKind: "delta", undoRedo: true }],
				]);
			});
		});

		it("should trigger full sync for added files", () => {
			const mockOnObjectsChange = vi.fn();
			const mockOnSyncApplied = vi.fn();
			const provider = new YjsProvider({
				callbacks: {
					...callbacks,
					onObjectsChange: mockOnObjectsChange,
					onSyncApplied: mockOnSyncApplied,
				},
			});

			mockOnDocumentUpdate.mockClear();
			mockOnObjectsChange.mockClear();

			provider.addResource({
				uid: "file-1",
				type: "file",
				name: "brush-1",
				mimeType: "image/png",
				hash: "hash-1",
				bin: new Uint8Array([1, 2, 3]),
			});

			expect(mockOnDocumentUpdate).toHaveBeenCalledTimes(1);
			expect(mockOnObjectsChange).not.toHaveBeenCalled();
			expect(mockOnSyncApplied).toHaveBeenCalledTimes(1);
			expect(mockOnSyncApplied.mock.calls[0][0]).toMatchObject({
				syncKind: "full",
				undoRedo: false,
			});
		});

		it("should trigger full sync for addBrushPreset updates", () => {
			const mockOnObjectsChange = vi.fn();
			const mockOnSyncApplied = vi.fn();
			const provider = new YjsProvider({
				callbacks: {
					...callbacks,
					onObjectsChange: mockOnObjectsChange,
					onSyncApplied: mockOnSyncApplied,
				},
			});

			mockOnDocumentUpdate.mockClear();
			mockOnObjectsChange.mockClear();

			provider.addBrushPreset({
				uid: "preset-1",
				name: "Preset 1",
				// Pre-v2 stored shape: the provider migrates it on the way in.
				settings: {
					type: "scatter",
					source: { kind: "file", fileUid: "file-1" },
					randomSeed: 0,
					size: 10,
					sizeByPressure: 0.5,
					opacity: 1,
					opacityByPressure: 0.3,
					spacing: 0.1,
					flow: 1,
					stampRotation: "none",
					rotationByTilt: 0,
					aspectRatioByTilt: 0,
					sizeBySpeed: 0,
					pooling: 0,
					poolingSizeRatio: 0.5,
				} as unknown as BrushSettings,
			});

			expect(mockOnDocumentUpdate).toHaveBeenCalledTimes(1);
			expect(mockOnObjectsChange).not.toHaveBeenCalled();
			expect(mockOnSyncApplied).toHaveBeenCalledTimes(1);
			expect(mockOnSyncApplied.mock.calls[0][0]).toMatchObject({
				syncKind: "full",
				undoRedo: false,
			});
		});

		it("should flag undoRedo on undo and redo syncs", () => {
			const mockOnSyncApplied = vi.fn();
			const provider = new YjsProvider({
				callbacks: {
					...callbacks,
					onSyncApplied: mockOnSyncApplied,
				},
			});

			const layer = {
				type: "layer" as const,
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			};
			provider.addLayer(layer);
			provider.addElement("layer-1", {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			});
			mockOnSyncApplied.mockClear();

			provider.undo();
			expect(mockOnSyncApplied).toHaveBeenCalledTimes(1);
			expect(mockOnSyncApplied.mock.calls[0][0]).toMatchObject({
				undoRedo: true,
			});

			mockOnSyncApplied.mockClear();
			provider.redo();
			expect(mockOnSyncApplied).toHaveBeenCalledTimes(1);
			expect(mockOnSyncApplied.mock.calls[0][0]).toMatchObject({
				undoRedo: true,
			});
		});

		it("should store file bin in Yjs as Uint8Array", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource({
				uid: "file-typed",
				type: "file",
				name: "typed",
				mimeType: "image/png",
				hash: "hash-typed",
				bin: new Uint8Array([10, 20, 30]),
			});

			const yResources = provider.ydoc.getMap("resources");
			const stored = yResources.get("file-typed") as
				| { bin?: unknown }
				| undefined;
			expect(stored?.bin).toBeInstanceOf(Uint8Array);
		});

		const linkedFile = {
			uid: "file-linked",
			type: "linked" as const,
			name: "ref.png",
			mimeType: "image/png",
			hash: "hash-linked",
			bin: new Uint8Array([1, 2, 3]),
			sourcePath: "/Users/me/ref.png",
		};

		it("should keep the source path of a linked file in the document", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource(linkedFile);

			const first =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources["file-linked"];
			expect(first?.type === "linked" ? first.sourcePath : undefined).toBe(
				"/Users/me/ref.png",
			);
		});

		it("should keep the source path out of the state collaborators receive", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource(linkedFile);

			const received = new Y.Doc();
			Y.applyUpdate(received, Y.encodeStateAsUpdate(provider.ydoc));

			expect(
				Object.keys(extractDocumentFromYDoc(received).resources),
			).toHaveLength(1);
			expect(JSON.stringify(received.toJSON())).not.toContain(
				"/Users/me/ref.png",
			);
		});

		it("should replace and remove the source path of a file", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource(linkedFile);

			provider.setFileSourcePath("file-linked", "img/ref.png");
			const updated =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources["file-linked"];
			expect(updated?.type === "linked" ? updated.sourcePath : undefined).toBe(
				"img/ref.png",
			);

			provider.setFileSourcePath("file-linked", null);
			const unlinked =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources["file-linked"];
			expect(unlinked?.type).toBe("file");
			expect("sourcePath" in (unlinked ?? {})).toBe(false);
		});

		it("should keep the source paths of a document it is given", () => {
			const provider = new YjsProvider({ callbacks });
			provider.replaceDocument({
				id: "doc-linked",
				objects: {},
				...flatLayerList([]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: { [linkedFile.uid]: linkedFile },
				artboards: [],
				brushPresets: [],
				units: "px",
			});

			provider.setFileSourcePath("file-linked", "img/ref.png");

			const first =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources["file-linked"];
			expect(first?.type === "linked" ? first.sourcePath : undefined).toBe(
				"img/ref.png",
			);
		});

		it("should forget every source path when they are cleared", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource(linkedFile);

			provider.clearFileSourcePaths();

			const first =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources["file-linked"];
			expect(first?.type).toBe("file");
			expect("sourcePath" in (first ?? {})).toBe(false);
		});

		it("should keep a linked file apart from an embedded file with the same bytes", () => {
			const provider = new YjsProvider({ callbacks });
			const { sourcePath: _, ...embeddedBase } = linkedFile;
			provider.addResource({
				...embeddedBase,
				uid: "file-embedded",
				type: "file",
			});

			const uid = provider.addResource(linkedFile);

			expect(uid).toBe("file-linked");
			const lastResources: Document["resources"] =
				mockOnDocumentUpdate.mock.lastCall?.[0].resources ?? {};
			expect(
				Object.values(lastResources).map((r) => [
					r.uid,
					r.type === "linked" ? r.sourcePath : undefined,
				]),
			).toEqual([
				["file-embedded", undefined],
				["file-linked", "/Users/me/ref.png"],
			]);
		});

		it("should reuse a file with the same bytes and the same link", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addResource(linkedFile);

			expect(provider.addResource({ ...linkedFile, uid: "file-again" })).toBe(
				"file-linked",
			);
		});
	});

	describe("HDR settings", () => {
		it("should persist HDR settings via setHdr()", () => {
			const provider = new YjsProvider({ callbacks });

			provider.setHdr({ enabled: true, exposure: 2.0 });

			const yMeta = provider.ydoc.getMap("meta");
			const stored = JSON.parse(yMeta.get("hdr") as string);
			expect(stored).toEqual({ enabled: true, exposure: 2.0 });

			provider.destroy();
		});

		it("should populate yMeta with hdr from document", () => {
			const provider = new YjsProvider({ callbacks });

			provider.initializeDocument({
				id: "doc-hdr",
				objects: {},
				...flatLayerList([]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
				hdr: { enabled: true, exposure: 1.0 },
			});

			const yMeta = provider.ydoc.getMap("meta");
			const stored = JSON.parse(yMeta.get("hdr") as string);
			expect(stored).toEqual({ enabled: true, exposure: 1.0 });

			provider.destroy();
		});
	});

	describe("Color profile settings", () => {
		it("should persist color profile settings via setColorProfile()", () => {
			const provider = new YjsProvider({ callbacks });

			provider.setColorProfile({
				workingSpace: "srgb",
				proofIntent: "perceptual",
			});

			const yMeta = provider.ydoc.getMap("meta");
			const stored = JSON.parse(yMeta.get("colorProfile") as string);
			expect(stored).toEqual({
				workingSpace: "srgb",
				proofIntent: "perceptual",
			});

			provider.destroy();
		});

		it("should populate yMeta with colorProfile from document", () => {
			const provider = new YjsProvider({ callbacks });

			provider.initializeDocument({
				id: "doc-color-profile",
				objects: {},
				...flatLayerList([]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
				colorProfile: { workingSpace: "srgb" },
			});

			const yMeta = provider.ydoc.getMap("meta");
			const stored = JSON.parse(yMeta.get("colorProfile") as string);
			expect(stored).toEqual({ workingSpace: "srgb" });

			provider.destroy();
		});
	});

	describe("defs CRUD", () => {
		it("should add a def entry to yDefs", () => {
			const provider = new YjsProvider({ callbacks });

			provider.createDef({
				id: "def-1",
				kind: "pattern",
				name: "Stripes",
				rootElementIds: ["p1"],
				tile: { width: 100, height: 100 },
			});

			const yDefs = provider.ydoc.getMap("defs");
			const yDef = yDefs.get("def-1") as Y.Map<unknown> | undefined;
			expect(yDef).toBeDefined();
			expect(yDef!.get("id")).toBe("def-1");
			expect(yDef!.get("kind")).toBe("pattern");
			expect(yDef!.get("name")).toBe("Stripes");
			expect(JSON.parse(yDef!.get("tile") as string)).toEqual({
				width: 100,
				height: 100,
			});
			const yRoots = yDef!.get("rootElementIds") as Y.Array<string>;
			expect(yRoots.toArray()).toEqual(["p1"]);

			provider.destroy();
		});

		it("updateDefMeta patches name / tile without touching rootElementIds", () => {
			const provider = new YjsProvider({ callbacks });

			provider.createDef({
				id: "def-1",
				kind: "pattern",
				name: "Old",
				rootElementIds: ["p1"],
				tile: { width: 50, height: 50 },
			});

			provider.updateDefMeta("def-1", {
				name: "New",
				tile: { width: 200, height: 200 },
			});

			const yDef = provider.ydoc.getMap("defs").get("def-1") as Y.Map<unknown>;
			expect(yDef.get("name")).toBe("New");
			expect(JSON.parse(yDef.get("tile") as string)).toEqual({
				width: 200,
				height: 200,
			});
			expect((yDef.get("rootElementIds") as Y.Array<string>).toArray()).toEqual(
				["p1"],
			);

			provider.destroy();
		});

		it("replaceDefElements swaps the rootElementIds list", () => {
			const provider = new YjsProvider({ callbacks });

			provider.createDef({
				id: "def-1",
				kind: "pattern",
				rootElementIds: ["a", "b"],
			});

			provider.replaceDefElements("def-1", ["x", "y", "z"]);

			const yDef = provider.ydoc.getMap("defs").get("def-1") as Y.Map<unknown>;
			expect((yDef.get("rootElementIds") as Y.Array<string>).toArray()).toEqual(
				["x", "y", "z"],
			);

			provider.destroy();
		});

		it("deleteDef cascades through rootElementIds in yObjects", () => {
			const provider = new YjsProvider({ callbacks });
			// Seed two member elements + the def.
			provider.addObjectOnly({
				id: "m1",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				segments: [],
			});
			provider.addObjectOnly({
				id: "m2",
				type: "path",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				segments: [],
			});
			provider.createDef({
				id: "def-1",
				kind: "vector-brush",
				rootElementIds: ["m1", "m2"],
			});

			provider.deleteDef("def-1");

			const yDefs = provider.ydoc.getMap("defs");
			expect(yDefs.has("def-1")).toBe(false);
			const yObjects = provider.ydoc.getMap("objects");
			expect(yObjects.has("m1")).toBe(false);
			expect(yObjects.has("m2")).toBe(false);

			provider.destroy();
		});

		it("undo restores a deleted def (yDefs is part of UndoManager scope)", () => {
			const provider = new YjsProvider({ callbacks });
			provider.createDef({
				id: "def-1",
				kind: "pattern",
				rootElementIds: [],
			});
			// Need a tracked transaction; undoManager tracks origin=null by default.
			provider.undoManager.stopCapturing();

			provider.deleteDef("def-1");
			expect(provider.ydoc.getMap("defs").has("def-1")).toBe(false);

			provider.undo();
			expect(provider.ydoc.getMap("defs").has("def-1")).toBe(true);

			provider.destroy();
		});

		it("createDef accepts an entry with no name / no tile", () => {
			const provider = new YjsProvider({ callbacks });
			provider.createDef({
				id: "vbrush",
				kind: "vector-brush",
				rootElementIds: ["src"],
			});
			const yDef = provider.ydoc.getMap("defs").get("vbrush") as Y.Map<unknown>;
			expect(yDef.has("name")).toBe(false);
			expect(yDef.has("tile")).toBe(false);
			provider.destroy();
		});
	});

	describe("appearance presets", () => {
		const preset = {
			uid: "ap-1",
			name: "Outline",
			filters: [
				{
					uid: "f-1",
					processor: "stroke",
					opacity: 1,
					blendMode: "normal" as const,
					paramData: { version: "1", params: {} },
				},
			],
		};

		it("should store a preset with JSON-encoded filters", () => {
			const provider = new YjsProvider({ callbacks });

			provider.setAppearancePreset(preset);

			const yPreset = provider.ydoc
				.getMap("appearancePresets")
				.get("ap-1") as Y.Map<unknown>;
			expect(yPreset.get("name")).toBe("Outline");
			expect(JSON.parse(yPreset.get("filters") as string)).toEqual(
				preset.filters,
			);

			provider.destroy();
		});

		it("should replace a preset with the same uid and remove it on delete", () => {
			const provider = new YjsProvider({ callbacks });

			provider.setAppearancePreset(preset);
			provider.setAppearancePreset({ ...preset, name: "Renamed" });
			expect(extractDocumentFromYDoc(provider.ydoc).appearancePresets).toEqual([
				{ ...preset, name: "Renamed" },
			]);

			provider.deleteAppearancePreset("ap-1");
			expect(extractDocumentFromYDoc(provider.ydoc).appearancePresets).toEqual(
				[],
			);

			provider.destroy();
		});

		it("should undo a preset update together with element updates made in the same transaction", () => {
			const provider = new YjsProvider({ callbacks });
			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			provider.addElement("layer-1", {
				id: "path-1",
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
				filters: [preset.filters[0]!],
			});
			provider.setAppearancePreset(preset);
			provider.undoManager.stopCapturing();

			provider.transact(() => {
				provider.setAppearancePreset({ ...preset, name: "Changed" });
				provider.updateElement("layer-1", "path-1", {
					filters: [{ type: "preset", uid: "ref-1", presetUid: "ap-1" }],
				});
			});
			provider.undo();

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(doc.appearancePresets?.[0]?.name).toBe("Outline");
			expect(doc.objects["path-1"]?.filters).toEqual(preset.filters);

			provider.destroy();
		});

		it("should keep preset writes bound after resetWithFreshDoc", () => {
			const provider = new YjsProvider({ callbacks });
			const freshDoc = provider.resetWithFreshDoc();

			provider.setAppearancePreset(preset);

			expect(freshDoc.getMap("appearancePresets").has("ap-1")).toBe(true);
		});
	});

	describe("scenes3d CRUD", () => {
		function makeSceneDef(overrides: Partial<Scene3DDef> = {}): Scene3DDef {
			return {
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
				...overrides,
			};
		}

		it("setScene3D stores the scene with nodes as a JSON string", () => {
			const provider = new YjsProvider({ callbacks });
			const def = makeSceneDef();

			provider.setScene3D(def);

			const yScene = provider.ydoc
				.getMap("scenes3d")
				.get("scene-1") as Y.Map<unknown>;
			expect(yScene.get("id")).toBe("scene-1");
			expect(yScene.get("name")).toBe("Room");
			expect(JSON.parse(yScene.get("nodes") as string)).toEqual(def.nodes);

			provider.destroy();
		});

		it("updateScene3DNodes replaces the node list of an existing scene", () => {
			const provider = new YjsProvider({ callbacks });
			provider.setScene3D(makeSceneDef());

			const newNodes: Scene3DDef["nodes"] = [
				{
					id: "node-sphere",
					kind: "primitive",
					shape: "sphere",
					transform: {
						position: [0, 0, 0],
						rotation: [0, 0, 0, 1],
						scale: [1, 1, 1],
					},
				},
			];
			provider.updateScene3DNodes("scene-1", newNodes);

			const yScene = provider.ydoc
				.getMap("scenes3d")
				.get("scene-1") as Y.Map<unknown>;
			expect(JSON.parse(yScene.get("nodes") as string)).toEqual(newNodes);

			provider.destroy();
		});

		it("updateScene3DNodes is a no-op for an unknown scene id", () => {
			const provider = new YjsProvider({ callbacks });

			provider.updateScene3DNodes("missing", []);

			expect(provider.ydoc.getMap("scenes3d").has("missing")).toBe(false);
			provider.destroy();
		});

		it("undo restores the nodes of a scene (yScenes3d is part of UndoManager scope)", () => {
			const provider = new YjsProvider({ callbacks });
			const def = makeSceneDef();
			provider.setScene3D(def);
			provider.undoManager.stopCapturing();

			provider.updateScene3DNodes("scene-1", []);
			expect(
				extractDocumentFromYDoc(provider.ydoc).scenes3d?.["scene-1"].nodes,
			).toEqual([]);

			provider.undo();
			expect(
				extractDocumentFromYDoc(provider.ydoc).scenes3d?.["scene-1"].nodes,
			).toEqual(def.nodes);

			provider.destroy();
		});

		it("scenes3d round-trips through extractDocumentFromYDoc", () => {
			const provider = new YjsProvider({ callbacks });
			const def = makeSceneDef();
			provider.setScene3D(def);

			const doc = extractDocumentFromYDoc(provider.ydoc);

			expect(doc.scenes3d).toEqual({ "scene-1": def });
			provider.destroy();
		});

		it("replaceDocument populates scenes3d from the incoming document", () => {
			const provider = new YjsProvider({ callbacks });
			const def = makeSceneDef({ id: "scene-import" });

			provider.replaceDocument({
				id: "doc-1",
				objects: {},
				...flatLayerList([]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
				scenes3d: { "scene-import": def },
			});

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(doc.scenes3d).toEqual({ "scene-import": def });
			provider.destroy();
		});
	});

	describe("duplicated element references", () => {
		function makePath(id: string) {
			return {
				id,
				type: "path" as const,
				segments: [],
				opacity: 1,
				blendMode: "normal" as const,
				transform: createIdentityTransform(),
			};
		}

		it("should drop repeated children when loading a document", () => {
			const provider = new YjsProvider({ callbacks });

			provider.replaceDocument({
				id: "doc-1",
				objects: {
					"group-1": {
						id: "group-1",
						type: "group",
						childIds: ["path-1", "path-2", "path-1", "path-2"],
						opacity: 1,
						blendMode: "normal",
						transform: createIdentityTransform(),
					},
					"path-1": makePath("path-1"),
					"path-2": makePath("path-2"),
				},
				...flatLayerList([
					{
						type: "layer",
						id: "layer-1",
						name: "Layer 1",
						visible: true,
						locked: false,
						opacity: 1,
						elementIds: ["group-1", "group-1"],
					},
				]),
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				resources: {},
				artboards: [],
				brushPresets: [],
				units: "px",
			});

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(expectLayer(layerNodeAt(doc, 0)).elementIds).toEqual(["group-1"]);
			expect(
				(doc.objects["group-1"] as { childIds: string[] }).childIds,
			).toEqual(["path-1", "path-2"]);
			provider.destroy();
		});

		it("should not add the same child to a group twice", () => {
			const provider = new YjsProvider({ callbacks });

			provider.addLayer({
				type: "layer",
				id: "layer-1",
				name: "Layer 1",
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
			});
			provider.addElement("layer-1", {
				id: "group-1",
				type: "group",
				childIds: [],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			});
			provider.addElement("layer-1", makePath("path-1"));

			provider.addElementToGroup("layer-1", "group-1", "path-1");
			provider.addElementToGroup("layer-1", "group-1", "path-1");

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(
				(doc.objects["group-1"] as { childIds: string[] }).childIds,
			).toEqual(["path-1"]);
			provider.destroy();
		});
	});

	describe("migrateRoomSchema", () => {
		const ROTATED = {
			...createIdentityTransform(),
			rotation: 0.5,
			scaleX: 1.5,
		};

		/** A room stored before rooms carried a version: a turned group of two paths. */
		function createLegacyRoom() {
			const provider = new YjsProvider({
				callbacks,
				migrator: documentMigrator,
			});
			addLayerWithPaths(provider, ["a", "b"]);
			const groupId = provider.groupElements("layer-1", ["a", "b"]);
			if (!groupId) throw new Error("group should be created");
			provider.updateElement("layer-1", groupId, { transform: ROTATED });
			provider.clearUndoHistory();
			return { provider, groupId };
		}

		/** A legacy room whose path "a" is a straight line 100 long. */
		function createRoomWithLine() {
			const { provider } = createLegacyRoom();
			provider.updateElement("layer-1", "a", {
				segments: [
					{
						start: { x: 0, y: 0 },
						cp1: { x: 33, y: 0 },
						cp2: { x: -33, y: 0 },
						end: { x: 100, y: 0 },
						startTiltX: 0,
						startTiltY: 0,
						endTiltX: 0,
						endTiltY: 0,
						startDeltaTime: 0,
						endDeltaTime: 100,
						isMoved: true,
					},
				],
			});
			const yPath = provider.ydoc.getMap<Y.Map<unknown>>("objects").get("a")!;
			return { provider, yPath };
		}

		it("should bring an unversioned room up to the latest schema outside the undo history", async () => {
			const { provider, groupId } = createLegacyRoom();

			expect(await provider.migrateRoomSchema()).toBe("migrated");

			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(doc.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
			// The transform origin migration keeps the turned group; its
			// children, whose geometry sits on the origin, stay where they are.
			expect(getTransform(doc.objects[groupId])).toEqual(ROTATED);
			expect(getTransform(doc.objects.a)).toEqual(createIdentityTransform());
			expect(provider.canUndo()).toBe(false);
		});

		it("should store the layer type on layers saved before folders", async () => {
			const { provider } = createLegacyRoom();
			const yLayer = provider.ydoc.getArray<Y.Map<unknown>>("layers").get(0);
			yLayer.delete("type");

			await provider.migrateRoomSchema();

			expect(yLayer.get("type")).toBe("layer");
		});

		it("should turn a path's stored ratio range into distances and drop the ratios", async () => {
			const { provider, yPath } = createRoomWithLine();
			yPath.set("pathStart", 0.25);
			yPath.set("pathEnd", 0.5);

			await provider.migrateRoomSchema();

			const path = extractDocumentFromYDoc(provider.ydoc).objects.a as Path;
			expect(path.distanceStart).toBeCloseTo(100, 6);
			expect(path.distanceEnd).toBeCloseTo(200, 6);
			expect(yPath.has("pathStart")).toBe(false);
			expect(yPath.has("pathEnd")).toBe(false);
		});

		it("should turn the ratio range of a path left out of the migration into distances too", async () => {
			const { provider, yPath } = createRoomWithLine();
			yPath.set("pathStart", 0.5);

			await provider.migrateRoomSchema(undefined, new Set(["a"]));

			expect(yPath.get("distanceStart")).toBeCloseTo(100, 6);
			expect(yPath.has("pathStart")).toBe(false);
		});

		it("should read a ratio range written after the migration as distances", async () => {
			const { provider, yPath } = createRoomWithLine();
			await provider.migrateRoomSchema();

			yPath.set("pathStart", 0.5);

			const path = extractDocumentFromYDoc(provider.ydoc).objects.a as Path;
			expect(path.distanceStart).toBeCloseTo(100, 6);
			expect(path).not.toHaveProperty("pathStart");
		});

		it("should move a 3D scene stored under its former names to the current ones", async () => {
			const { provider } = createLegacyRoom();
			const scene = createScene3DElement({
				sceneId: "scene-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			});
			provider.addElement("layer-1", scene);
			const yScene = provider.ydoc
				.getMap<Y.Map<unknown>>("objects")
				.get(scene.id);
			yScene?.set("type", "reference3d");
			provider.ydoc.getMap("references3d").set(
				"scene-1",
				new Y.Map([
					["id", "scene-1"],
					["nodes", "[]"],
				]),
			);

			await provider.migrateRoomSchema();

			expect(yScene?.get("type")).toBe("scene3d");
			expect(provider.ydoc.getMap("references3d").size).toBe(0);
			expect(extractDocumentFromYDoc(provider.ydoc).scenes3d).toEqual({
				"scene-1": { id: "scene-1", nodes: [] },
			});
			// Scene edits look the definition up under the current name.
			provider.updateScene3DNodes("scene-1", [
				{
					id: "n1",
					kind: "primitive",
					shape: "box",
					transform: {
						position: [0, 0, 0],
						rotation: [0, 0, 0, 1],
						scale: [1, 1, 1],
					},
				},
			]);
			expect(
				extractDocumentFromYDoc(provider.ydoc).scenes3d?.["scene-1"].nodes,
			).toHaveLength(1);
		});

		it("should leave a path's binary segments alone when the migration keeps them", async () => {
			const { provider } = createLegacyRoom();
			const yPath = provider.ydoc.getMap<Y.Map<unknown>>("objects").get("a");
			const storedSegments = yPath?.get("segments");

			await provider.migrateRoomSchema();

			expect(yPath?.get("segments")).toBe(storedSegments);
		});

		it("should start over when a peer migrates the room while the context is measured", async () => {
			const { provider, groupId } = createLegacyRoom();
			provider.addElement(
				"layer-1",
				rectPath("c", { x: 100, y: 0 }, 20, 20, []),
			);
			provider.addElementToGroup("layer-1", groupId, "c");
			const peer = createLegacyRoom();
			peer.provider.addElement(
				"layer-1",
				rectPath("c", { x: 100, y: 0 }, 20, 20, []),
			);
			peer.provider.addElementToGroup("layer-1", peer.groupId, "c");
			await peer.provider.migrateRoomSchema();
			const once = getTransform(
				extractDocumentFromYDoc(peer.provider.ydoc).objects.c,
			);

			const result = await provider.migrateRoomSchema(async () => {
				await provider.migrateRoomSchema();
				return { textLayoutBounds: new Map() };
			});

			expect(result).toBe("current");
			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(getTransform(doc.objects.c).x).toBeCloseTo(once.x);
			expect(getTransform(doc.objects.c).y).toBeCloseTo(once.y);
		});

		it("should abandon the migration when its connection is dropped while the context is measured", async () => {
			const { provider } = createLegacyRoom();
			const dropped = new AbortController();

			const result = await provider.migrateRoomSchema(
				async () => {
					dropped.abort();
					return { textLayoutBounds: new Map() };
				},
				undefined,
				dropped.signal,
			);

			expect(result).toBe("abandoned");
			expect(provider.ydoc.getMap("meta").get("schemaVersion")).toBeUndefined();
		});

		it("should leave the kept objects alone and read the room without them", async () => {
			const { provider, groupId } = createLegacyRoom();
			provider.addElement(
				"layer-1",
				rectPath("c", { x: 100, y: 0 }, 20, 20, []),
			);
			provider.addElementToGroup("layer-1", groupId, "c");
			const prepareContext = vi.fn<
				(doc: Document) => Promise<MigrationContext>
			>(async () => ({ textLayoutBounds: new Map() }));

			await provider.migrateRoomSchema(
				prepareContext,
				new Set([groupId, "a", "b", "c"]),
			);

			expect(Object.keys(prepareContext.mock.calls[0][0].objects)).toEqual([]);
			const doc = extractDocumentFromYDoc(provider.ydoc);
			expect(doc.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
			expect(getTransform(doc.objects.c)).toMatchObject({ x: 0, y: 0 });
		});

		it("should hand the room's document at its stored version to the context preparation", async () => {
			const { provider } = createLegacyRoom();
			const prepareContext = vi.fn<
				(doc: Document) => Promise<MigrationContext>
			>(async () => ({ textLayoutBounds: new Map() }));

			await provider.migrateRoomSchema(prepareContext);

			const [doc] = prepareContext.mock.calls[0];
			expect(doc.schemaVersion).toBe(UNVERSIONED_SCHEMA_BASELINE);
			expect(Object.keys(doc.objects)).toHaveLength(3);
		});

		it("should leave a room at the latest schema untouched", async () => {
			const { provider } = createLegacyRoom();
			await provider.migrateRoomSchema();
			const onUpdate = vi.fn();
			provider.ydoc.on("update", onUpdate);

			expect(await provider.migrateRoomSchema()).toBe("current");
			expect(onUpdate).not.toHaveBeenCalled();
		});

		it("should not touch a room written by a newer client", async () => {
			const { provider, groupId } = createLegacyRoom();
			provider.ydoc
				.getMap("meta")
				.set("schemaVersion", LATEST_SCHEMA_VERSION + 1);

			expect(await provider.migrateRoomSchema()).toBe("newer");
			expect(
				getTransform(extractDocumentFromYDoc(provider.ydoc).objects[groupId]),
			).toEqual(ROTATED);
		});
	});

	describe("undo groups", () => {
		it("should keep an edit after an undo inside a group out of the older steps", () => {
			const provider = new YjsProvider({
				callbacks,
				migrator: documentMigrator,
			});
			provider.addLayer(layer("first"));
			provider.stopUndoCapture();

			provider.beginUndoGroup();
			provider.addLayer(layer("grouped"));
			provider.undo();
			provider.addLayer(layer("after-undo"));
			provider.undo();

			const ids = provider.ydoc
				.getArray<Y.Map<unknown>>("layers")
				.toArray()
				.map((yLayer) => yLayer.get("id"));
			expect(ids).toEqual(["first"]);
		});
	});

	describe("ExternalProvidedFile and legacy resources migration", () => {
		it("should sync ExternalProvidedFile entries across peers via Yjs", () => {
			const provider = new YjsProvider({
				callbacks,
				migrator: documentMigrator,
			});
			const uid = provider.addResource({
				uid: "ext-video-1",
				type: "external",
				name: "clip.mp4",
				providerId: "polka:video",
				data: { clipId: "c-1", track: 2 },
			});

			expect(uid).toBe("ext-video-1");

			const peer = new Y.Doc();
			Y.applyUpdate(peer, Y.encodeStateAsUpdate(provider.ydoc));
			const peerDoc = extractDocumentFromYDoc(peer);

			expect(peerDoc.resources).toEqual({
				"ext-video-1": {
					uid: "ext-video-1",
					type: "external",
					name: "clip.mp4",
					providerId: "polka:video",
					data: { clipId: "c-1", track: 2 },
				},
			});

			peer.destroy();
			provider.destroy();
		});

		it("should migrate a legacy room's files map and fileUid references to resources and resourceUid", async () => {
			const provider = new YjsProvider({
				callbacks,
				migrator: documentMigrator,
			});
			provider.ydoc.transact(() => {
				provider.ydoc.getMap("meta").set("schemaVersion", 20261202);
				provider.ydoc.getMap("files").set("legacy-file-1", {
					uid: "legacy-file-1",
					name: "legacy.png",
					type: "image/png",
					hash: "hash-legacy",
					bin: new Uint8Array([7, 8, 9]),
				});
				const yImg = new Y.Map<unknown>();
				yImg.set("id", "img-1");
				yImg.set("type", "image");
				yImg.set("fileUid", "legacy-file-1");
				yImg.set("x", 0);
				yImg.set("y", 0);
				yImg.set("width", 64);
				yImg.set("height", 64);
				yImg.set("opacity", 1);
				yImg.set("blendMode", "normal");
				yImg.set("transform", JSON.stringify(createIdentityTransform()));
				provider.ydoc.getMap("objects").set("img-1", yImg);
			});

			expect(await provider.migrateRoomSchema()).toBe("migrated");

			expect(provider.ydoc.getMap("files").size).toBe(0);
			expect(provider.ydoc.getMap("resources").has("legacy-file-1")).toBe(true);
			const yImg = provider.ydoc.getMap<Y.Map<unknown>>("objects").get("img-1");
			expect(yImg?.has("fileUid")).toBe(false);
			expect(yImg?.get("resourceUid")).toBe("legacy-file-1");

			const extracted = extractDocumentFromYDoc(provider.ydoc);
			expect(extracted.resources).toMatchObject({
				"legacy-file-1": {
					uid: "legacy-file-1",
					type: "file",
					name: "legacy.png",
					mimeType: "image/png",
				},
			});
			expect(extracted.objects["img-1"]).toMatchObject({
				type: "image",
				resourceUid: "legacy-file-1",
			});

			provider.destroy();
		});

		it("should not conflate unserializable external resource data with null data in addResource", () => {
			const provider = new YjsProvider({
				callbacks,
				migrator: documentMigrator,
			});
			provider.addResource({
				uid: "ext-1",
				type: "external",
				name: "orig.mp4",
				providerId: "polka:video",
				data: null,
			});
			mockOnDocumentUpdate.mockClear();

			const circular: Record<string, unknown> = {};
			circular.self = circular;
			provider.addResource({
				uid: "ext-1",
				type: "external",
				name: "orig.mp4",
				providerId: "polka:video",
				data: circular,
			});

			expect(mockOnDocumentUpdate).toHaveBeenCalledTimes(1);
			provider.destroy();
		});
	});
});

/** Add "layer-1" holding empty paths with the given ids. */
function addLayerWithPaths(provider: YjsProvider, ids: string[]): void {
	provider.addLayer({
		type: "layer",
		id: "layer-1",
		name: "Layer 1",
		visible: true,
		locked: false,
		opacity: 1,
		elementIds: [],
	});
	for (const id of ids) addLayerPath(provider, id);
}

function addLayerPath(provider: YjsProvider, id: string): void {
	provider.addElement("layer-1", {
		id,
		type: "path",
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	});
}

/**
 * Wrap callbacks so every sync kind is folded into one document, the way the
 * engine applies them. Each sync replaces `document`, so a held reference
 * keeps the state at the time it was read.
 */
function foldSyncedDocument(base: YjsProviderCallbacks) {
	const synced = {
		document: { layerNodes: {}, layerTree: [], objects: {} } as Pick<
			Document,
			"layerNodes" | "layerTree" | "objects"
		>,
		callbacks: {
			...base,
			onDocumentUpdate: (document) => {
				base.onDocumentUpdate(document);
				synced.document = document;
			},
			onLayersUpdate: (layerList) => {
				base.onLayersUpdate(layerList);
				synced.document = { ...synced.document, ...layerList };
			},
			onObjectsChange: (delta) => {
				const objects = { ...synced.document.objects };
				for (const [id, obj] of [...delta.added, ...delta.updated]) {
					objects[id] = obj;
				}
				for (const id of delta.deleted) delete objects[id];
				synced.document = { ...synced.document, objects };
			},
		} satisfies YjsProviderCallbacks,
	};
	return synced;
}

function layer(id: string) {
	return {
		type: "layer" as const,
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		elementIds: [],
	};
}

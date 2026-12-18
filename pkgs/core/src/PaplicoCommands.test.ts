import { describe, expect, it, vi } from "vitest";
import { readStoredBrushSize } from "./brush/access";
import { extractDocumentFromYDoc } from "./collaboration/extractDocumentFromYDoc";
import {
	YjsProvider,
	type YjsProviderCallbacks,
} from "./collaboration/YjsProvider";
import { localAppearances } from "./document/appearancePresets";
import { DocumentEvaluatorStack } from "./document/DocumentEvaluatorStack";
import type { EditingScope } from "./document/editingScope";
import {
	createDefaultBrushSettings,
	createDefaultDocument,
	createDefaultLayerFolder,
	createIdentityTransform,
} from "./document/factory";
import { SpatialIndex } from "./document/SpatialIndex";
import { PaplicoCommands } from "./PaplicoCommands";
import type { PaplicoSelection } from "./PaplicoSelection";
import type { RendererState } from "./renderer/types";
import type {
	AnyArtObject,
	AppearancePreset,
	Artboard,
	BlendObject,
	BrushSettings,
	CompoundPath,
	Document,
	ElementTransform,
	FillAppearance,
	Filter,
	FilterEntry,
	Group,
	ImageObject,
	Layer,
	LinearGradient,
	MeshArtObject,
	MeshGradient,
	ObjectMask,
	Path,
	RadialGradient,
	StrokeAppearance,
	TextElement,
	Vec2,
} from "./schema";
import {
	BUILTIN_PAPER_IDS,
	expandArtboardToBleed,
	getArtboardBounds,
	getTransform,
	resolveArtboardBleed,
	toRGBColor,
} from "./schema";
import {
	expectLayer,
	flatLayerList,
	layerNodeAt,
	listTopLevelLayerNodes,
} from "./testUtils/mockElements";
import {
	createMockFontManager,
	createTestTextElement,
} from "./testUtils/typographyFixtures";
import type { ToolSettings } from "./tools/toolSettings";
import { TextLayoutEngine } from "./typography/TextLayoutEngine";
import { TextRenderer } from "./typography/TextRenderer";
import {
	calculateElementBounds,
	calculateLocalElementBounds,
} from "./utils/geometry/elementBounds";
import {
	brandLocalBBox,
	brandWorldBBox,
} from "./utils/geometry/primitives/box";
import {
	applyTransformToPoint,
	composeTransforms,
	transformLinearMatrix,
} from "./utils/geometry/space/coordinates";
import { worldFrame } from "./utils/geometry/space/selectionFrame";

describe("PaplicoCommands", () => {
	describe("createClipGroupFromTopmost", () => {
		it("uses the frontmost selected element as the clip path, keeps it on top, and strips its appearance", () => {
			const back = createPath("back");
			const front = createPath("front");
			const layer = createLayer("layer-1", [back.id, front.id]);
			const groupElements = vi.fn<YjsProvider["groupElements"]>(
				() => "group-1",
			);
			const setClipPath = vi.fn<YjsProvider["setClipPath"]>();
			const updateElement = vi.fn<YjsProvider["updateElement"]>();
			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [front.id, back.id],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { [back.id]: back, [front.id]: front },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					groupElements,
					setClipPath,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: { isElementLocked: () => false } as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			expect(commands.createClipGroupFromTopmost()).toBe("group-1");
			expect(groupElements.mock.calls[0][1]).toEqual([back.id, front.id]);
			expect(setClipPath.mock.calls[0][2]).toBe(front.id);
			// The clip path keeps only its shape.
			expect(updateElement.mock.calls[0][1]).toBe(front.id);
			expect(updateElement.mock.calls[0][2]).toEqual({ filters: [] });
		});

		it("clips inside the selection's own parent group when it sits deeper than the editing scope", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			for (const id of ["back", "front", "other"]) {
				provider.addElement("layer", createPath(id));
			}
			sync();
			const innerId = provider.groupElements("layer", ["back", "front"]);
			if (!innerId) throw new Error("group should be created");
			sync();
			const outerId = provider.groupElements("layer", [innerId, "other"]);
			if (!outerId) throw new Error("group should be created");
			sync();
			store.editingScopeStack = [{ kind: "element", id: outerId }];
			store.selectedElementIds = ["front", "back"];

			const groupId = commands.createClipGroupFromTopmost();
			sync();

			const inner = store.document.objects[innerId];
			expect(inner.type === "group" && inner.childIds).toEqual([groupId]);
			const clipGroup = groupId ? store.document.objects[groupId] : undefined;
			expect(clipGroup?.type === "group" && clipGroup.childIds).toEqual([
				"back",
				"front",
			]);
			expect(clipGroup?.type === "group" && clipGroup.clipPathId).toBe("front");
		});
	});

	describe("convertToClipObject", () => {
		it("inserts a rectangle sharing the element's appearance, groups them, and clips to the original element", () => {
			const path = createPath("orig");
			path.filters = [
				{
					uid: "fill-1",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: { version: "1", params: {} },
				} as unknown as FilterEntry,
			];
			const layer = createLayer("layer-1", [path.id]);
			const addElement = vi.fn<YjsProvider["addElement"]>();
			const groupElements = vi.fn<YjsProvider["groupElements"]>(
				() => "group-1",
			);
			const setClipPath = vi.fn<YjsProvider["setClipPath"]>();
			const updateElement = vi.fn<YjsProvider["updateElement"]>();
			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [path.id],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { [path.id]: path },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					groupElements,
					setClipPath,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: { isElementLocked: () => false } as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			expect(commands.convertToClipObject(path.id)).toBe("group-1");

			// The rectangle is inserted right before the original element.
			expect(addElement.mock.calls[0][0]).toBe(layer.id);
			const rect = addElement.mock.calls[0][1] as Path;
			expect(rect.type).toBe("path");
			expect(rect.filters).toEqual(path.filters);
			expect(addElement.mock.calls[0][3]).toBe(0);

			// The two are grouped with the original on top, and it becomes the clip path.
			expect(groupElements.mock.calls[0][1]).toEqual([rect.id, path.id]);
			expect(setClipPath.mock.calls[0][2]).toBe(path.id);
			expect(updateElement.mock.calls[0][1]).toBe(path.id);
			expect(updateElement.mock.calls[0][2]).toEqual({ filters: [] });
		});

		it("groups inside the element's own parent group when it sits deeper than the editing scope", () => {
			const path = createPath("orig");
			const parentGroup = createGroup("inner-1", [path.id]);
			const clip = createPath("clip");
			const clipGroup = {
				...createGroup("clip-group-1", [parentGroup.id, clip.id]),
				clipPathId: clip.id,
			};
			const layer = createLayer("layer-1", [clipGroup.id]);
			const addObjectOnly = vi.fn<YjsProvider["addObjectOnly"]>();
			const addElementToGroup = vi.fn<YjsProvider["addElementToGroup"]>();
			const groupElements = vi.fn<YjsProvider["groupElements"]>(
				() => "group-2",
			);
			const setClipPath = vi.fn<YjsProvider["setClipPath"]>();
			const updateElement = vi.fn<YjsProvider["updateElement"]>();
			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [path.id],
				editingScopeStack: [{ kind: "element", id: clipGroup.id }],
				document: {
					...flatLayerList([layer]),
					objects: {
						[path.id]: path,
						[parentGroup.id]: parentGroup,
						[clip.id]: clip,
						[clipGroup.id]: clipGroup,
					},
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addObjectOnly,
					addElementToGroup,
					groupElements,
					setClipPath,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: { isElementLocked: () => false } as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			expect(commands.convertToClipObject(path.id)).toBe("group-2");

			const rect = addObjectOnly.mock.calls[0][0] as Path;
			expect(addElementToGroup.mock.calls[0]).toEqual([
				layer.id,
				parentGroup.id,
				rect.id,
				undefined,
				0,
			]);
			expect(groupElements.mock.calls[0][1]).toEqual([rect.id, path.id]);
			expect(setClipPath.mock.calls[0][2]).toBe(path.id);
		});
	});

	it("copy/paste keeps cp offsets while translating only anchors", () => {
		const sourcePath = createPath("path-1");
		const layer = createLayer("layer-1", [sourcePath.id]);
		const addElement = vi.fn();
		const insertElement = vi.fn();

		const store = {
			currentLayerId: layer.id,
			selectedElementIds: [sourcePath.id],
			editingScopeStack: [],

			document: {
				...flatLayerList([layer]),
				objects: {
					[sourcePath.id]: sourcePath,
				},
			},
		} as unknown as RendererState;

		const commands = new PaplicoCommands({
			store,
			yjsProvider: {
				addElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				insertElement,
				isElementLocked: () => false,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
		});

		const pastedIds = commands.pasteElements([sourcePath], {
			viewport: { x: 200, y: 300 },
		});
		expect(pastedIds).toHaveLength(1);
		expect(addElement).toHaveBeenCalledTimes(1);
		expect(store.selectedElementIds).toEqual(pastedIds);

		const [layerId, pastedPath] = addElement.mock.calls[0] as [
			string,
			Path,
			unknown,
		];
		expect(layerId).toBe(layer.id);
		expect(pastedPath.type).toBe("path");
		expect(pastedPath.id).toBe(pastedIds[0]);

		const originalSegments = sourcePath.segments;
		const translatedSegments = pastedPath.segments;
		expect(translatedSegments).toHaveLength(originalSegments.length);

		const originalStart = originalSegments[0].start;
		const translatedStart = translatedSegments[0].start;
		if (!originalStart || !translatedStart)
			throw new Error("first segment must have start");

		const deltaX = translatedStart.x - originalStart.x;
		const deltaY = translatedStart.y - originalStart.y;

		for (let i = 0; i < originalSegments.length; i++) {
			const original = originalSegments[i];
			const translated = translatedSegments[i];
			expect(translated.cp1).toEqual(original.cp1);
			expect(translated.cp2).toEqual(original.cp2);

			if (original.start) {
				expect(translated.start).toEqual({
					...original.start,
					x: original.start.x + deltaX,
					y: original.start.y + deltaY,
				});
			} else {
				expect(translated.start).toBeUndefined();
			}

			expect(translated.end.x - original.end.x).toBe(deltaX);
			expect(translated.end.y - original.end.y).toBe(deltaY);
		}
	});

	it("skips brush-setting updates when selected paths already hold the same settings", () => {
		// Touching the panel must not rewrite every stroke that already carries
		// the same brush.
		const storedBrushSettings = {
			...createDefaultBrushSettings(),
			randomSeed: 0,
		};
		const brushSettings = structuredClone(storedBrushSettings);
		const path = {
			...createPath("path-1"),
			filters: [
				{
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
							},
							brushSettings: storedBrushSettings,
						},
					},
				},
			],
		} as Path;
		const layer = createLayer("layer-1", [path.id]);
		const updateElement = vi.fn();

		const commands = new PaplicoCommands({
			store: {
				currentLayerId: layer.id,
				selectedElementIds: [path.id],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { [path.id]: path },
				},
			} as unknown as RendererState,
			yjsProvider: {
				updateElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				isElementLocked: () => false,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
		});

		commands.updateSelectedElementsBrushSettings(brushSettings);

		expect(updateElement).not.toHaveBeenCalled();
	});

	// Writing the panel's settings to a selected stroke has to carry mixing
	// and curves, or every mixing and wet value silently reverts the moment
	// the stroke is selected.
	it("keeps mixing and curves when writing settings to the selection", () => {
		const path = {
			...createPath("path-1"),
			filters: [
				{
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
							},
							brushSettings: createDefaultBrushSettings(),
						},
					},
				},
			],
		} as Path;
		const layer = createLayer("layer-1", [path.id]);
		const updateElement = vi.fn();

		const commands = new PaplicoCommands({
			store: {
				currentLayerId: layer.id,
				selectedElementIds: [path.id],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { [path.id]: path },
				},
			} as unknown as RendererState,
			yjsProvider: {
				updateElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				isElementLocked: () => false,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
		});

		commands.updateSelectedElementsBrushSettings({
			version: 2,
			engine: "dab",
			strokeOpacity: 1,
			paintMode: "buildup",
			properties: {
				size: { base: 24 },
				colorRate: {
					base: 0,
					curves: [
						{
							input: "pressure",
							points: [
								[0, 0],
								[1, 0.5],
							],
						},
					],
				},
			},
			tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
			mixing: {
				enabled: true,
				mode: "dulling",
				sampleRadius: 2,
				sampleTrail: 0,
				blendStyle: 1,
			},
			randomSeed: 5,
		});

		expect(updateElement).toHaveBeenCalledTimes(1);
		const [, , patch] = updateElement.mock.calls[0] as [
			string,
			string,
			{ filters: Filter[] },
		];
		const written = (
			patch.filters[0] as unknown as {
				paramData: { params: { brushSettings: BrushSettings } };
			}
		).paramData.params.brushSettings;
		expect(written.mixing?.enabled).toBe(true);
		expect(written.mixing?.sampleRadius).toBe(2);
		expect(written.properties.colorRate?.curves?.[0].input).toBe("pressure");
	});

	// Two settings that differ only in mixing must not read as the same, or
	// the write carrying them to the element is skipped and the change is
	// lost the moment the stroke is selected again.
	it("writes a change that differs only in mixing", () => {
		const base = {
			version: 2,
			engine: "dab",
			strokeOpacity: 1,
			paintMode: "wash",
			properties: { size: { base: 20 } },
			tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
			wet: {
				enabled: true,
				bleedRadius: 0.8,
				pigmentLoad: 1,
				grainScale: 1,
				scatter: 0.4,
			},
			randomSeed: 1,
		};
		const path = {
			...createPath("path-1"),
			filters: [
				{
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
							},
							brushSettings: base,
						},
					},
				},
			],
		} as unknown as Path;
		const layer = createLayer("layer-1", [path.id]);
		const updateElement = vi.fn();

		const commands = new PaplicoCommands({
			store: {
				currentLayerId: layer.id,
				selectedElementIds: [path.id],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { [path.id]: path },
				},
			} as unknown as RendererState,
			yjsProvider: {
				updateElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				isElementLocked: () => false,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
		});

		commands.updateSelectedElementsBrushSettings({
			...base,
			wet: { ...base.wet, scatter: 2.5 },
		} as unknown as BrushSettings);

		expect(updateElement).toHaveBeenCalledTimes(1);
		const [, , patch] = updateElement.mock.calls[0] as [
			string,
			string,
			{ filters: Filter[] },
		];
		const written = (
			patch.filters[0] as unknown as {
				paramData: { params: { brushSettings: BrushSettings } };
			}
		).paramData.params.brushSettings;
		expect(written.wet?.scatter).toBe(2.5);
	});

	describe("deleteElements", () => {
		const createDeleteHarness = (
			layerElementIds: string[],
			objects: Record<string, AnyArtObject>,
		) => {
			const layer = createLayer("layer-1", layerElementIds);
			const deleteElements = vi.fn();
			const updateElement = vi.fn();
			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [],
				editingScopeStack: [],
				document: { ...flatLayerList([layer]), objects },
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					deleteElements,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});
			return { commands, deleteElements, updateElement };
		};

		it("deletes a group's whole subtree so no grandchild is left behind as an orphan", () => {
			const grandchild = createPath("gc-1");
			const sibling = createPath("sib-1");
			const inner = createGroup("inner-1", ["gc-1"]);
			const outer = createGroup("outer-1", ["inner-1", "sib-1"]);
			const { commands, deleteElements, updateElement } = createDeleteHarness(
				["outer-1"],
				{
					"outer-1": outer,
					"inner-1": inner,
					"gc-1": grandchild,
					"sib-1": sibling,
				},
			);

			commands.deleteElements(["outer-1"]);

			const [byLayer] = deleteElements.mock.calls[0] as [
				Record<string, string[]>,
			];
			expect(Object.values(byLayer).flat().sort()).toEqual([
				"gc-1",
				"inner-1",
				"outer-1",
				"sib-1",
			]);
			// The inner group is going away too, so its childIds need no edit.
			expect(updateElement).not.toHaveBeenCalled();
		});

		it("deletes an element's mask content along with the element", () => {
			const owner = {
				...createPath("owner"),
				mask: { elementIds: ["mask-shape"] },
			};
			const maskShape = createPath("mask-shape");
			const { commands, deleteElements } = createDeleteHarness(["owner"], {
				owner: owner as AnyArtObject,
				"mask-shape": maskShape,
			});

			commands.deleteElements(["owner"]);

			const [byLayer] = deleteElements.mock.calls[0] as [
				Record<string, string[]>,
			];
			expect(Object.values(byLayer).flat().sort()).toEqual([
				"mask-shape",
				"owner",
			]);
		});
	});

	describe("deleteElements on container children", () => {
		it("should drop a deleted source from its compound path", () => {
			const { store, commands, sync, compoundId } = createCompoundCommands();

			commands.deleteElements(["a"]);
			sync();

			const compound = store.document.objects[compoundId] as CompoundPath;
			expect(compound.sources.map((s) => s.id)).toEqual(["b"]);
			expect(store.document.objects.a).toBeUndefined();
		});

		it("should drop a deleted child from its mesh", () => {
			const { store, commands, sync, meshId } = createMeshCommands();

			commands.deleteElements(["a"]);
			sync();

			const mesh = store.document.objects[meshId] as MeshArtObject;
			expect(mesh.childIds).toEqual(["b"]);
			expect(store.document.objects.a).toBeUndefined();
		});
	});

	describe("deleteLayer", () => {
		it("should delete the children of the layer's groups along with the layer", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			provider.addObjectOnly(createPath("child"));
			provider.addElement("layer", {
				id: "group",
				type: "group",
				childIds: ["child"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as Group);
			sync();

			commands.deleteLayer("layer");
			sync();

			expect(store.document.layerNodes).toEqual({});
			expect(store.document.objects).toEqual({});
		});

		it("should delete everything inside a folder and bring it back in one undo", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			provider.addLayer(createDefaultLayerFolder("folder", "Folder"));
			provider.addLayer(createDefaultLayerFolder("sub", "Sub"), {
				parentId: "folder",
				index: 0,
			});
			provider.addLayer(createLayer("inner", []), {
				parentId: "sub",
				index: 0,
			});
			provider.addElement("inner", createPath("p"));
			provider.undoManager.clear();
			sync();
			store.currentLayerId = "inner";

			commands.deleteLayer("folder");
			sync();

			expect(Object.keys(store.document.layerNodes)).toEqual(["layer"]);
			expect(store.document.layerTree).toEqual([{ id: "layer" }]);
			expect(store.document.objects).toEqual({});
			expect(store.currentLayerId).toBe("layer");

			provider.undo();
			sync();

			expect(Object.keys(store.document.layerNodes).sort()).toEqual([
				"folder",
				"inner",
				"layer",
				"sub",
			]);
			expect(store.document.layerTree).toEqual([
				{ id: "layer" },
				{
					id: "folder",
					children: [{ id: "sub", children: [{ id: "inner" }] }],
				},
			]);
			expect(store.document.objects.p).toBeDefined();
		});
	});

	describe("moveLayerNode", () => {
		it("should leave the layers as they are when a folder is dropped into a folder inside it", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			provider.addLayer(createDefaultLayerFolder("folder", "Folder"));
			provider.addLayer(createDefaultLayerFolder("sub", "Sub"), {
				parentId: "folder",
				index: 0,
			});
			sync();
			const before = store.document.layerTree;

			commands.moveLayerNode("folder", { parentId: "sub", index: 0 });
			sync();

			expect(store.document.layerTree).toEqual(before);
		});
	});

	describe("layers inside a locked folder", () => {
		it("should not add a path to a layer whose folder is locked", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			provider.addLayer({
				...createDefaultLayerFolder("folder", "Folder"),
				locked: true,
			});
			sync();
			commands.moveLayerNode("layer", { parentId: "folder", index: 0 });
			sync();
			expect(store.document.layerTree).toEqual([
				{ id: "folder", children: [{ id: "layer" }] },
			]);

			commands.addPath(createPath("p"));
			sync();

			expect(store.document.objects.p).toBeUndefined();
		});
	});

	describe("addPathsToContainer", () => {
		it("should insert paths into a compound path's sources with the given operation", () => {
			const { store, commands, sync, compoundId } = createCompoundCommands();

			commands.addPathsToContainer(
				[createPath("p1"), createPath("p2")],
				compoundId,
				1,
				"layer",
				"subtract",
			);
			sync();

			const compound = store.document.objects[compoundId] as CompoundPath;
			expect(compound.sources.map(({ id, op }) => [id, op])).toEqual([
				["a", "union"],
				["p1", "subtract"],
				["p2", "subtract"],
				["b", "union"],
			]);
			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				compoundId,
			]);
		});

		it("should insert paths into a mesh's children", () => {
			const { store, commands, sync, meshId } = createMeshCommands();

			commands.addPathsToContainer(
				[createPath("p1"), createPath("p2")],
				meshId,
				1,
				"layer",
			);
			sync();

			const mesh = store.document.objects[meshId] as MeshArtObject;
			expect(mesh.childIds).toEqual(["a", "p1", "p2", "b"]);
			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				meshId,
			]);
		});
	});

	describe("moveElementForward / moveElementBackward", () => {
		it("reorders a group member among its siblings while the group is being edited", () => {
			const first = createPath("child-1");
			const second = createPath("child-2");
			const group = {
				id: "group-1",
				type: "group",
				childIds: ["child-1", "child-2"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["group-1"]);
			const reorderElements = vi.fn();
			const reorderGroupChildren = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["child-1"],
				editingScopeStack: [{ kind: "element", id: "group-1" }],
				document: {
					...flatLayerList([layer]),
					objects: { "group-1": group, "child-1": first, "child-2": second },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					reorderElements,
					reorderGroupChildren,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			commands.moveElementForward("child-1");

			expect(reorderElements).not.toHaveBeenCalled();
			const [groupId, fromIndex, toIndex] = reorderGroupChildren.mock
				.calls[0] as [string, number, number];
			expect(groupId).toBe("group-1");
			expect(fromIndex).toBe(0);
			expect(toIndex).toBe(1);

			commands.moveElementBackward("child-2");
			const [, backFrom, backTo] = reorderGroupChildren.mock.calls[1] as [
				string,
				number,
				number,
			];
			expect(backFrom).toBe(1);
			expect(backTo).toBe(0);
		});
	});

	describe("pasteElements", () => {
		it("pastes in place when no position is given (offset = 0,0)", () => {
			const sourcePath = createPath("path-1");
			const layer = createLayer("layer-1", [sourcePath.id]);
			const { commands, addElement } = createCommands(
				layer,
				{ [sourcePath.id]: sourcePath },
				[sourcePath.id],
			);

			const pastedIds = commands.pasteElements([sourcePath]);
			expect(pastedIds).toHaveLength(1);

			const [, pastedPath] = addElement.mock.calls[0] as [
				string,
				Path,
				unknown,
			];
			// anchor positions must be identical to source (offset zero)
			expect(pastedPath.segments[0].start).toEqual(
				sourcePath.segments[0].start,
			);
			expect(pastedPath.segments[1].end).toEqual(sourcePath.segments[1].end);
		});

		it("pastes centered at given world position when coords are provided", () => {
			const sourcePath = createPath("path-1");
			const layer = createLayer("layer-1", [sourcePath.id]);
			const { commands, addElement } = createCommands(
				layer,
				{ [sourcePath.id]: sourcePath },
				[sourcePath.id],
			);

			const pastedIds = commands.pasteElements([sourcePath], {
				viewport: { x: 200, y: 300 },
			});
			expect(pastedIds).toHaveLength(1);

			const [, pastedPath] = addElement.mock.calls[0] as [
				string,
				Path,
				unknown,
			];
			// anchor positions must differ from source (offset applied)
			const sourceStart = sourcePath.segments[0].start;
			const pastedStart = pastedPath.segments[0].start;
			if (!sourceStart || !pastedStart)
				throw new Error("first segment must have start");

			const deltaX = pastedStart.x - sourceStart.x;
			const deltaY = pastedStart.y - sourceStart.y;
			expect(deltaX).not.toBe(0);
			expect(deltaY).not.toBe(0);
			// cp offsets must be unchanged
			expect(pastedPath.segments[0].cp1).toEqual(sourcePath.segments[0].cp1);
		});

		it('placement "back" puts the paste right behind the selected element', () => {
			const below = createPath("below");
			const selected = createPath("selected");
			const above = createPath("above");
			const layer = createLayer("layer-1", [below.id, selected.id, above.id]);
			const { commands, reorderElements } = createCommands(
				layer,
				{ [below.id]: below, [selected.id]: selected, [above.id]: above },
				[selected.id],
			);

			const pastedIds = commands.pasteElements([selected], {
				placement: "back",
			});
			expect(pastedIds).toHaveLength(1);

			expect(reorderElements).toHaveBeenCalledTimes(1);
			const [layerId, fromIndex, toIndex] = reorderElements.mock.calls[0] as [
				string,
				number,
				number,
			];
			expect(layerId).toBe(layer.id);
			expect(fromIndex).toBe(3);
			expect(toIndex).toBe(1);
		});

		it('placement "back" goes behind everything when nothing is selected', () => {
			const existing = createPath("existing");
			const sourcePath = createPath("path-1");
			const layer = createLayer("layer-1", [existing.id]);
			const { commands, reorderElements } = createCommands(
				layer,
				{ [existing.id]: existing },
				[],
			);

			commands.pasteElements([sourcePath], { placement: "back" });

			const [, fromIndex, toIndex] = reorderElements.mock.calls[0] as [
				string,
				number,
				number,
			];
			expect(fromIndex).toBe(1);
			expect(toIndex).toBe(0);
		});

		it('placement "front" puts the paste right in front of the selected element', () => {
			const selected = createPath("selected");
			const above = createPath("above");
			const layer = createLayer("layer-1", [selected.id, above.id]);
			const { commands, reorderElements } = createCommands(
				layer,
				{ [selected.id]: selected, [above.id]: above },
				[selected.id],
			);

			commands.pasteElements([selected], { placement: "front" });

			const [, fromIndex, toIndex] = reorderElements.mock.calls[0] as [
				string,
				number,
				number,
			];
			expect(fromIndex).toBe(2);
			expect(toIndex).toBe(1);
		});

		it('placement "back" goes right behind the member selected in the group being edited', () => {
			const below = createPath("below");
			const existing = createPath("existing");
			const sourcePath = createPath("path-1");
			const group = {
				id: "group-1",
				type: "group",
				childIds: ["below", "existing"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["group-1"]);
			const reorderElements = vi.fn();
			const reorderGroupChildren = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["existing"],
				editingScopeStack: [{ kind: "element", id: "group-1" }],
				document: {
					...flatLayerList([layer]),
					objects: { "group-1": group, below, existing, "path-1": sourcePath },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement: vi.fn(),
					addElementToGroup: vi.fn(),
					reorderElements,
					reorderGroupChildren,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
					getParentGroupId: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const pastedIds = commands.pasteElements([sourcePath], {
				placement: "back",
			});
			expect(pastedIds).toHaveLength(1);

			expect(reorderElements).not.toHaveBeenCalled();
			const [groupId, fromIndex, toIndex] = reorderGroupChildren.mock
				.calls[0] as [string, number, number];
			expect(groupId).toBe("group-1");
			expect(fromIndex).toBe(2);
			expect(toIndex).toBe(1);
		});

		it('placement "front" pulls the paste into the group of a member selected without entering it', () => {
			const {
				commands,
				addElementToGroup,
				reorderElements,
				reorderGroupChildren,
			} = createGroupPasteCommands({
				selectedElementIds: ["below"],
				editingScopeStack: [],
			});

			const pastedIds = commands.pasteElements([createPath("path-1")], {
				placement: "front",
			});
			expect(pastedIds).toHaveLength(1);

			const [, groupId, movedId] = addElementToGroup.mock.calls[0] as [
				string,
				string,
				string,
			];
			expect(groupId).toBe("group-1");
			expect(movedId).toBe(pastedIds[0]);
			expect(reorderElements).not.toHaveBeenCalled();
			const [reorderedGroupId, fromIndex, toIndex] = reorderGroupChildren.mock
				.calls[0] as [string, number, number];
			expect(reorderedGroupId).toBe("group-1");
			expect(fromIndex).toBe(2);
			expect(toIndex).toBe(1);
		});

		it("lands on top of the group entered with the select tool when nothing is selected", () => {
			const {
				commands,
				addElementToGroup,
				reorderElements,
				reorderGroupChildren,
			} = createGroupPasteCommands({
				selectedElementIds: [],
				editingScopeStack: [{ kind: "element", id: "group-1" }],
			});

			const pastedIds = commands.pasteElements([createPath("path-1")]);
			expect(pastedIds).toHaveLength(1);

			const [, groupId, movedId] = addElementToGroup.mock.calls[0] as [
				string,
				string,
				string,
			];
			expect(groupId).toBe("group-1");
			expect(movedId).toBe(pastedIds[0]);
			expect(reorderElements).not.toHaveBeenCalled();
			expect(reorderGroupChildren).not.toHaveBeenCalled();
		});

		it('placement "front" goes right in front of the member selected in the group entered with the select tool', () => {
			const {
				commands,
				addElementToGroup,
				reorderElements,
				reorderGroupChildren,
			} = createGroupPasteCommands({
				selectedElementIds: ["below"],
				editingScopeStack: [{ kind: "element", id: "group-1" }],
			});

			const pastedIds = commands.pasteElements([createPath("path-1")], {
				placement: "front",
			});
			expect(pastedIds).toHaveLength(1);

			const [, groupId] = addElementToGroup.mock.calls[0] as [string, string];
			expect(groupId).toBe("group-1");
			expect(reorderElements).not.toHaveBeenCalled();
			const [reorderedGroupId, fromIndex, toIndex] = reorderGroupChildren.mock
				.calls[0] as [string, number, number];
			expect(reorderedGroupId).toBe("group-1");
			expect(fromIndex).toBe(2);
			expect(toIndex).toBe(1);
		});

		it("selects every pasted object through the selection so its bounds follow", () => {
			const first = createPath("path-1");
			const second = createPath("path-2");
			const layer = createLayer("layer-1", []);
			const selectMultiple = vi.fn();
			const commands = new PaplicoCommands({
				store: {
					currentLayerId: "layer-1",
					selectedElementIds: [],
					editingScopeStack: [],
					document: { ...flatLayerList([layer]), objects: {} },
				} as unknown as RendererState,
				yjsProvider: {
					addElement: vi.fn(),
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
					getParentGroupId: () => null,
				} as unknown as SpatialIndex,
				selection: { selectMultiple } as unknown as PaplicoSelection,
				isReadonly: () => false,
			});

			const pastedIds = commands.pasteElements([first, second]);
			expect(pastedIds).toHaveLength(2);

			const [selectedIds] = selectMultiple.mock.calls[0] as [string[]];
			expect(selectedIds).toEqual(pastedIds);
		});

		it('placement "front" does not call reorderElements', () => {
			const sourcePath = createPath("path-1");
			const layer = createLayer("layer-1", [sourcePath.id]);
			const { commands, reorderElements } = createCommands(
				layer,
				{ [sourcePath.id]: sourcePath },
				[sourcePath.id],
			);

			commands.pasteElements([sourcePath]);
			expect(reorderElements).not.toHaveBeenCalled();
		});

		it("returns empty array when elements are empty", () => {
			const layer = createLayer("layer-1", []);
			const { commands } = createCommands(layer, {}, []);

			const result = commands.pasteElements([]);
			expect(result).toEqual([]);
		});
	});

	describe("duplicating a Blend object", () => {
		it("clones the blend's sources with fresh ids so the copy is independent", () => {
			const s0 = createPath("s0");
			const s1 = createPath("s1");
			const blend = {
				id: "blend-1",
				type: "blend",
				objectIds: ["s0", "s1"],
				spacing: { type: "steps", count: 3 },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			// Sources are absorbed: only the blend is in the layer.
			const layer = createLayer("layer-1", ["blend-1"]);
			const addElement = vi.fn();
			const createBlend = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["blend-1"],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { "blend-1": blend, s0, s1 },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					createBlend,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newIds = commands.duplicateElements();
			expect(newIds).toHaveLength(1);

			// The copy's blend references freshly-cloned sources, not the originals.
			expect(createBlend).toHaveBeenCalledTimes(1);
			const [, clonedBlend] = createBlend.mock.calls[0] as [
				string,
				BlendObject,
			];
			expect(clonedBlend.id).toBe(newIds[0]);
			expect(clonedBlend.objectIds).toHaveLength(2);
			expect(clonedBlend.objectIds).not.toContain("s0");
			expect(clonedBlend.objectIds).not.toContain("s1");

			// Those fresh sources were actually added to the document.
			const addedIds = addElement.mock.calls.map(
				(c) => (c[1] as AnyArtObject).id,
			);
			expect(addedIds).toEqual(expect.arrayContaining(clonedBlend.objectIds));
			expect(addedIds).not.toContain("s0");
			expect(addedIds).not.toContain("s1");
		});

		it("keeps the copy of a blend inside the moved group being edited", () => {
			const groupT = { ...createIdentityTransform(), x: 300 };
			const parentOf = (id: string) =>
				Object.values(fixture.store.document.objects).find(
					(o): o is Group => o.type === "group" && o.childIds.includes(id),
				);
			const fixture = createProviderCommands({
				getAncestorTransform: (id) => (parentOf(id) ? groupT : null),
				// The group sits in the layer, so it places its children under its
				// own transform.
				getChildrenMatrix: () => groupT,
				getParentGroupId: (id) => parentOf(id)?.id ?? null,
			});
			const { provider, store, commands, sync } = fixture;
			for (const id of ["s0", "s1", "other"]) {
				provider.addElement("layer", createPath(id));
			}
			const blend = {
				id: "blend-1",
				type: "blend",
				objectIds: ["s0", "s1"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as BlendObject;
			provider.createBlend("layer", blend);
			const groupId = provider.groupElements("layer", ["blend-1", "other"]);
			if (!groupId) throw new Error("group should be created");
			provider.updateElement("layer", groupId, { transform: groupT });
			sync();
			store.editingScopeStack = [{ kind: "element", id: groupId }];
			store.selectedElementIds = ["blend-1"];

			const [copyId] = commands.duplicateElements();
			sync();

			const group = store.document.objects[groupId] as Group;
			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				groupId,
			]);
			expect(group.childIds).toContain(copyId);
			expect(getTransform(store.document.objects[copyId]!).x).toBeCloseTo(0);
		});
	});

	describe("pasting a compound path at a viewport position", () => {
		it("should move the compound path's transform and leave its sources in place", () => {
			const { store, commands, sync, compoundId } = createCompoundCommands();
			const objects = store.document.objects;
			const compound = objects[compoundId] as CompoundPath;
			const payload = [compound, objects.a!, objects.b!];
			const bounds = calculateElementBounds(
				compound,
				new Map(payload.map((el) => [el.id, el])),
			);

			const [pastedId] = commands.pasteElements(payload, {
				viewport: { x: 200, y: 300 },
			});
			sync();

			const pasted = store.document.objects[pastedId] as CompoundPath;
			expect(pasted.transform?.x).toBeCloseTo(
				200 - (bounds.minX + bounds.maxX) / 2,
			);
			expect(pasted.transform?.y).toBeCloseTo(
				300 - (bounds.minY + bounds.maxY) / 2,
			);
			for (const [i, source] of pasted.sources.entries()) {
				const pastedSource = store.document.objects[source.id] as Path;
				expect(pastedSource.segments).toEqual(
					(payload[i + 1] as Path).segments,
				);
			}
		});
	});

	describe("duplicating a group that holds a compound path", () => {
		it("should clone the compound path's sources so the copy is self-contained", () => {
			const { provider, store, commands, sync, compoundId } =
				createCompoundCommands();
			provider.addElement("layer", createPath("c"));
			sync();
			const groupId = provider.groupElements("layer", [compoundId, "c"]);
			if (!groupId) throw new Error("group should be created");
			sync();
			store.selectedElementIds = [groupId];

			const [newGroupId] = commands.duplicateElements();
			sync();

			const newGroup = store.document.objects[newGroupId] as Group;
			const newCompound = newGroup.childIds
				.map((id) => store.document.objects[id])
				.find((el) => el?.type === "compound-path") as CompoundPath;
			const sourceIds = newCompound.sources.map((s) => s.id);
			expect(sourceIds).toHaveLength(2);
			expect(sourceIds).not.toContain("a");
			expect(sourceIds).not.toContain("b");
			for (const id of sourceIds) {
				expect(store.document.objects[id]?.type).toBe("path");
			}
		});
	});

	describe("createBlendFromSelection", () => {
		it("orders objectIds by the layer's stacking (z) order, not the selection order", () => {
			const a = createPathAt("a", 0, 0, 10, 10);
			const b = createPathAt("b", 40, 0, 50, 10);
			const c = createPathAt("c", 80, 0, 90, 10);
			// Layer z-order: a (bottom) -> b -> c (top).
			const layer = createLayer("layer-1", ["a", "b", "c"]);
			const createBlend = vi.fn();
			const addObjectOnly = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				// Selection order scrambled vs. z-order (mimics a marquee selection
				// returning quadtree traversal order).
				selectedElementIds: ["c", "a", "b"],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { a, b, c },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					createBlend,
					addObjectOnly,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const result = commands.createBlendFromSelection();
			expect(result.ok).toBe(true);
			expect(createBlend).toHaveBeenCalledTimes(1);
			const [parentId, blend] = createBlend.mock.calls[0] as [
				string,
				BlendObject,
			];
			expect(parentId).toBe("layer-1");
			expect(blend.objectIds).toEqual(["a", "b", "c"]);
		});
	});

	describe("createCompoundPathFromSelection", () => {
		it("should replace layer-root sources with the compound at their position", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			for (const id of ["below", "a", "b", "above"]) {
				provider.addElement("layer", createPath(id));
			}
			sync();

			store.selectedElementIds = ["a", "b"];
			const compoundId = commands.createCompoundPathFromSelection("union");
			sync();

			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				"below",
				compoundId,
				"above",
			]);
		});

		it("should subtract the front paths from the back one with its look whatever the selection order", () => {
			const { store, commands, sync } = createStackedPathCommands();

			store.selectedElementIds = ["middle", "front", "back"];
			const compoundId = commands.createCompoundPathFromSelection("subtract");
			sync();

			const compound = store.document.objects[compoundId ?? ""] as CompoundPath;
			expect(compound.sources.map((s) => s.id)).toEqual([
				"back",
				"middle",
				"front",
			]);
			expect(compound.opacity).toBe(0.25);
		});

		it("should take the look of the frontmost path for a union whatever the selection order", () => {
			const { store, commands, sync } = createStackedPathCommands();

			store.selectedElementIds = ["middle", "front", "back"];
			const compoundId = commands.createCompoundPathFromSelection("union");
			sync();

			const compound = store.document.objects[compoundId ?? ""] as CompoundPath;
			expect(compound.opacity).toBe(0.75);
		});

		it("should make the compound the new clip when uniting a clip group's clip path with a child path", () => {
			const { store, commands, sync, groupId } = createClipGroupCommands();

			store.editingScopeStack = [{ kind: "element", id: groupId }];
			store.selectedElementIds = ["clip", "a"];
			const compoundId = commands.createCompoundPathFromSelection("union");
			sync();

			const group = store.document.objects[groupId] as Group;
			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				groupId,
			]);
			expect(group.childIds).toEqual([compoundId, "other"]);
			expect(group.clipPathId).toBe(compoundId);
		});

		it("should keep the clip path when uniting only non-clip children", () => {
			const { store, commands, sync, groupId } = createClipGroupCommands();

			store.editingScopeStack = [{ kind: "element", id: groupId }];
			store.selectedElementIds = ["a", "other"];
			const compoundId = commands.createCompoundPathFromSelection("union");
			sync();

			const group = store.document.objects[groupId] as Group;
			expect(group.childIds).toEqual(["clip", compoundId]);
			expect(group.clipPathId).toBe("clip");
		});

		it("should combine an existing compound path with another path as a nested source", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			for (const id of ["a", "b", "c"]) {
				provider.addElement("layer", createPath(id));
			}
			sync();

			store.selectedElementIds = ["a", "b"];
			const innerId = commands.createCompoundPathFromSelection("union");
			sync();
			expect(innerId).not.toBeNull();

			store.selectedElementIds = [innerId!, "c"];
			const outerId = commands.createCompoundPathFromSelection("subtract");
			sync();

			const outer = store.document.objects[outerId ?? ""] as CompoundPath;
			expect(outer.sources.map((s) => s.id)).toEqual([innerId, "c"]);
		});
	});

	describe("extractChildFromBlend / reorderBlendChildren", () => {
		function makeBlendStore(objectIds: string[], spineSourceId?: string) {
			const blend = {
				id: "b-1",
				type: "blend",
				objectIds,
				spacing: { type: "steps", count: 5 },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				spineSourceId,
			} as unknown as AnyArtObject;
			const objects: Record<string, AnyArtObject> = { "b-1": blend };
			for (const id of objectIds) objects[id] = createPath(id);
			const layer = createLayer("layer-1", ["b-1"]);
			const extractChildFromBlend = vi.fn();
			const reorderBlendChildren = vi.fn();
			const releaseBlend = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["b-1"],
				editingScopeStack: [],
				document: { ...flatLayerList([layer]), objects },
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					extractChildFromBlend,
					reorderBlendChildren,
					releaseBlend,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});
			return {
				commands,
				extractChildFromBlend,
				reorderBlendChildren,
				releaseBlend,
			};
		}

		it("delegates extraction to YjsProvider when >= 2 sources remain", () => {
			const { commands, extractChildFromBlend, releaseBlend } = makeBlendStore([
				"a",
				"b",
				"c",
			]);

			commands.extractChildFromBlend("b-1", "b", "layer-1", 2);

			expect(extractChildFromBlend).toHaveBeenCalledWith(
				"b-1",
				"b",
				"layer-1",
				2,
			);
			expect(releaseBlend).not.toHaveBeenCalled();
		});

		it("releases the blend instead of extracting when it would drop below 2 sources", () => {
			const { commands, extractChildFromBlend, releaseBlend } = makeBlendStore([
				"a",
				"b",
			]);

			commands.extractChildFromBlend("b-1", "b", "layer-1");

			expect(releaseBlend).toHaveBeenCalledWith("b-1");
			expect(extractChildFromBlend).not.toHaveBeenCalled();
		});

		it("does nothing when asked to extract the spine", () => {
			const { commands, extractChildFromBlend, releaseBlend } = makeBlendStore(
				["a", "b"],
				"sp",
			);

			commands.extractChildFromBlend("b-1", "sp", "layer-1");

			expect(extractChildFromBlend).not.toHaveBeenCalled();
			expect(releaseBlend).not.toHaveBeenCalled();
		});

		it("delegates reordering to YjsProvider", () => {
			const { commands, reorderBlendChildren } = makeBlendStore([
				"a",
				"b",
				"c",
			]);

			commands.reorderBlendChildren("b-1", 0, 2);

			expect(reorderBlendChildren).toHaveBeenCalledWith("b-1", 0, 2);
		});
	});

	describe("rebuildBlendSpineIfKey", () => {
		function createBlendCommands() {
			const fixture = createProviderCommands();
			const { provider, sync } = fixture;
			provider.addElement("layer", createPathAt("key-a", 0, 0, 10, 0));
			provider.addElement("layer", createPathAt("key-b", 100, 0, 110, 0));
			// Off the line through the key centers, so a rebuild always shows.
			provider.addElement("layer", createPathAt("spine", 5, 20, 105, 20));
			provider.addElement("layer", createPathAt("other", 0, 50, 10, 50));
			provider.addElement("layer", {
				id: "blend",
				type: "blend",
				objectIds: ["key-a", "key-b"],
				spineSourceId: "spine",
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject);
			sync();
			return fixture;
		}

		function spineOf(store: RendererState): Path {
			return store.document.objects.spine as Path;
		}

		it("should run the spine through a blend key that moved", () => {
			const { provider, store, commands, sync } = createBlendCommands();
			provider.updateElement("layer", "key-b", {
				transform: { ...createIdentityTransform(), y: 80 },
			});
			sync();

			commands.rebuildBlendSpineIfKey("key-b");
			sync();

			expect(spineOf(store).segments.at(-1)?.end.y).toBeCloseTo(80);
			expect(getTransform(spineOf(store))).toEqual(createIdentityTransform());
		});

		it("should leave the spine alone when the moved element is no blend key", () => {
			const { provider, store, commands, sync } = createBlendCommands();
			const before = spineOf(store).segments;
			provider.updateElement("layer", "other", {
				transform: { ...createIdentityTransform(), y: 80 },
			});
			sync();

			commands.rebuildBlendSpineIfKey("other");
			sync();

			expect(spineOf(store).segments).toEqual(before);
		});
	});

	describe("duplicateElementsByIds (shared alt-drag / copy path)", () => {
		it("should move a turned path by the offset in world space", () => {
			const { commands, provider, store, sync } = createProviderCommands({
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			provider.addElement("layer", {
				...createPath("p1"),
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			});
			sync();

			const [copyId] = commands.duplicateElementsByIds(["p1"], {
				x: 0,
				y: -300,
			});
			sync();

			expect(worldStartOf(store, copyId)).toEqual(
				expectedShifted(worldStartOf(store, "p1"), 0, -300),
			);
		});

		it("should move a turned group by the offset in world space", () => {
			const { commands, provider, store, sync } = createProviderCommands({
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			provider.addElement("layer", {
				...createGroup("g1", []),
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			});
			provider.addElement("layer", {
				...createPath("child"),
				transform: { ...createIdentityTransform(), rotation: Math.PI / 4 },
			});
			provider.addElementToGroup("layer", "g1", "child");
			sync();

			const [copyId] = commands.duplicateElementsByIds(["g1"], {
				x: 0,
				y: -300,
			});
			sync();

			const copy = store.document.objects[copyId] as Group;
			expect(worldStartOf(store, copy.childIds[0], copyId)).toEqual(
				expectedShifted(worldStartOf(store, "child", "g1"), 0, -300),
			);
		});

		it("stacks the copies right in front of the frontmost source, not the selection", () => {
			const a = createPath("a");
			const b = createPath("b");
			const c = createPath("c");
			const layer = createLayer("layer-1", ["a", "b", "c"]);
			// The path edit tool keeps only one of its paths in the selection.
			const { commands, reorderElements } = createCommands(layer, { a, b, c }, [
				"a",
			]);

			commands.duplicateElementsByIds(["a", "b"], { x: 0, y: 0 });

			const moves = reorderElements.mock.calls.map((call) => call.slice(1, 3));
			expect(moves).toEqual([
				[3, 2],
				[4, 3],
			]);
		});

		it("clones a group's children with fresh ids and re-links them", () => {
			const child = createPath("child-1");
			const group = {
				id: "group-1",
				type: "group",
				childIds: ["child-1"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["group-1"]);
			const addElement = vi.fn();
			const addElementToGroup = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["group-1"],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { "group-1": group, "child-1": child },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addElementToGroup,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
					getParentGroupId: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newIds = commands.duplicateElementsByIds(["group-1"], {
				x: 0,
				y: 0,
			});
			expect(newIds).toHaveLength(1);

			const groupAdd = addElement.mock.calls.find(
				(c) => (c[1] as AnyArtObject).type === "group",
			);
			const clonedGroup = groupAdd?.[1] as Group;
			expect(clonedGroup.childIds).toHaveLength(1);
			expect(clonedGroup.childIds).not.toContain("child-1");

			const childAdd = addElement.mock.calls.find(
				(c) => (c[1] as AnyArtObject).type === "path",
			);
			expect((childAdd?.[1] as Path).id).not.toBe("child-1");
			expect((childAdd?.[1] as Path).id).toBe(clonedGroup.childIds[0]);
			expect(addElementToGroup).toHaveBeenCalled();
		});

		it("clones a nested group's members so the copy owns its grandchildren", () => {
			const grandchild = createPath("grandchild-1");
			const inner = {
				id: "inner-1",
				type: "group",
				childIds: ["grandchild-1"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const outer = {
				id: "outer-1",
				type: "group",
				childIds: ["inner-1"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["outer-1"]);
			const addElement = vi.fn();
			const addElementToGroup = vi.fn();
			const addObjectOnly = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["outer-1"],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: {
						"outer-1": outer,
						"inner-1": inner,
						"grandchild-1": grandchild,
					},
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addElementToGroup,
					addObjectOnly,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			commands.duplicateElements();

			// The outer clone is added first, then its direct children.
			const [, innerAdd] = addElement.mock.calls.filter(
				(c) => (c[1] as AnyArtObject).type === "group",
			);
			const clonedInner = innerAdd?.[1] as Group;
			expect(clonedInner.id).not.toBe("inner-1");
			expect(clonedInner.childIds).toHaveLength(1);
			expect(clonedInner.childIds).not.toContain("grandchild-1");

			// The grandchild is absorbed by the inner group: registered as an
			// object under the inner clone's fresh id, never in a layer.
			const grandchildAdd = addObjectOnly.mock.calls.find(
				(c) => (c[0] as AnyArtObject).type === "path",
			);
			expect((grandchildAdd?.[0] as Path).id).toBe(clonedInner.childIds[0]);
		});

		it("clones a mesh container's children with fresh ids and re-links them", () => {
			const child = createPath("child-1");
			const mesh = {
				id: "mesh-1",
				type: "mesh",
				childIds: ["child-1"],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				vertices: [
					{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
					{ x: 100, y: 0, src: { x: 100, y: 0 }, handles: {} },
					{ x: 100, y: 100, src: { x: 100, y: 100 }, handles: {} },
					{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
				],
				faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["mesh-1"]);
			const addElement = vi.fn();
			const addObjectOnly = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["mesh-1"],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: { "mesh-1": mesh, "child-1": child },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addObjectOnly,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
					getParentGroupId: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newIds = commands.duplicateElementsByIds(["mesh-1"], {
				x: 0,
				y: 0,
			});
			expect(newIds).toHaveLength(1);

			// The clone gets its own child — sharing it with the original would
			// make edits inside one container repaint the other.
			const meshAdd = addElement.mock.calls.find(
				(c) => (c[1] as AnyArtObject).type === "mesh",
			);
			const clonedMesh = meshAdd?.[1] as { childIds: string[] };
			expect(clonedMesh.childIds).toHaveLength(1);
			expect(clonedMesh.childIds).not.toContain("child-1");

			// The child is absorbed: registered as an object, never in a layer.
			const childAdd = addObjectOnly.mock.calls.find(
				(c) => (c[0] as AnyArtObject).type === "path",
			);
			expect((childAdd?.[0] as Path).id).not.toBe("child-1");
			expect((childAdd?.[0] as Path).id).toBe(clonedMesh.childIds[0]);
		});

		it("duplicates a group child at its original world position while editing the group", () => {
			// The child is stored in group-local coordinates; the group itself
			// is translated in world space. Duplicating the child while editing
			// the group must keep the copy at the same world position instead of
			// re-applying the group's inverse transform to local coordinates.
			const groupTransform = {
				x: 100,
				y: 50,
				rotation: 0,
				scaleX: 1,
				scaleY: 1,
			};
			const child = {
				...createPath("child-1"),
				transform: { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 },
			};
			const group = {
				id: "group-1",
				type: "group",
				childIds: ["child-1"],
				opacity: 1,
				blendMode: "normal",
				transform: groupTransform,
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["group-1"]);
			const addElement = vi.fn();
			const addElementToGroup = vi.fn();
			const updateElement = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: ["child-1"],
				editingScopeStack: [{ kind: "element", id: "group-1" }],
				document: {
					...flatLayerList([layer]),
					objects: { "group-1": group, "child-1": child },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addElementToGroup,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					// Only the group's child has an ancestor chain; the group is
					// a layer-root element.
					getAncestorTransform: (id: string) =>
						id === "child-1" ? groupTransform : null,
					getChildrenMatrix: (id: string) =>
						id === "group-1" ? groupTransform : null,
					getParentGroupId: (id: string) =>
						id === "child-1" ? "group-1" : null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newIds = commands.duplicateElementsByIds(["child-1"], {
				x: 0,
				y: 0,
			});
			expect(newIds).toHaveLength(1);

			// The clone is world-normalized on collection:
			// group(100,50) ∘ local(10,20) = world(110,70)
			const [, addedPath] = addElement.mock.calls[0] as [string, Path];
			expect(addedPath.transform).toMatchObject({ x: 110, y: 70 });

			// moveIntoEditingScope compensates it back into group-local
			// coordinates, so it renders at the same world spot as the source:
			// G⁻¹ ∘ world(110,70) = local(10,20)
			const compensation = updateElement.mock.calls.find(
				(c) => c[1] === newIds[0],
			);
			expect(
				(compensation?.[2] as { transform: unknown }).transform,
			).toMatchObject({ x: 10, y: 20 });
			expect(addElementToGroup).toHaveBeenCalledTimes(1);
			expect(addElementToGroup.mock.calls[0].slice(0, 3)).toEqual([
				"layer-1",
				"group-1",
				newIds[0],
			]);
		});

		it("clipboard paste resolves a blend's sources from the pasted array, not the document", () => {
			// Simulates pasting clipboard data whose source paths are NOT in the
			// current document (e.g. a different document, or originals deleted):
			// the sources travel in the pasted array and must still be cloned.
			const s0 = createPath("s0");
			const s1 = createPath("s1");
			const blend = {
				id: "blend-1",
				type: "blend",
				objectIds: ["s0", "s1"],
				spacing: { type: "steps", count: 3 },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", []);
			const addElement = vi.fn();
			const createBlend = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: [],
				editingScopeStack: [],
				// Document does NOT contain the blend or its sources.
				document: { ...flatLayerList([layer]), objects: {} },
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					createBlend,
					transact: vi.fn((fn: () => void) => fn()),
					reorderElements: vi.fn(),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newIds = commands.pasteElements([blend, s0, s1]);
			expect(newIds).toHaveLength(1);

			expect(createBlend).toHaveBeenCalledTimes(1);
			const [, clonedBlend] = createBlend.mock.calls[0] as [
				string,
				BlendObject,
			];
			expect(clonedBlend.objectIds).toHaveLength(2);
			expect(clonedBlend.objectIds).not.toContain("s0");
			expect(clonedBlend.objectIds).not.toContain("s1");
			const addedIds = addElement.mock.calls.map(
				(c) => (c[1] as AnyArtObject).id,
			);
			expect(addedIds).toEqual(expect.arrayContaining(clonedBlend.objectIds));
		});
	});

	describe("addPath in a single-element editing scope", () => {
		it("adds new elements to the scoped element's parent group with compensation", () => {
			const groupTransform = {
				x: 100,
				y: 50,
				rotation: 0,
				scaleX: 1,
				scaleY: 1,
			};
			const child = createPath("child-1");
			const group = {
				id: "group-1",
				type: "group",
				childIds: ["child-1"],
				opacity: 1,
				blendMode: "normal",
				transform: groupTransform,
			} as unknown as AnyArtObject;
			const layer = createLayer("layer-1", ["group-1"]);
			const addElement = vi.fn();
			const addElementToGroup = vi.fn();
			const updateElement = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: [],
				// Nested single-element scope: group-1 -> child-1
				editingScopeStack: [
					{ kind: "element", id: "group-1" },
					{ kind: "element", id: "child-1" },
				],
				document: {
					...flatLayerList([layer]),
					objects: { "group-1": group, "child-1": child },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addElementToGroup,
					updateElement,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getParentGroupId: (id: string) =>
						id === "child-1" ? "group-1" : null,
					// group-1 is a layer-root element with no ancestors, so it places
					// its children under its own transform.
					getAncestorTransform: () => null,
					getChildrenMatrix: (id: string) =>
						id === "group-1" ? groupTransform : null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			const newPath = createPath("new-path");
			commands.addPath(newPath);

			// The new element reparents to the scoped element's parent group.
			expect(addElementToGroup).toHaveBeenCalledTimes(1);
			expect(addElementToGroup.mock.calls[0].slice(0, 3)).toEqual([
				"layer-1",
				"group-1",
				"new-path",
			]);
			// World position is preserved by compensating the group transform:
			// G⁻¹ ∘ world(0,0) = local(-100,-50)
			const compensation = updateElement.mock.calls.find(
				(c) => c[1] === "new-path",
			);
			expect(
				(compensation?.[2] as { transform: unknown }).transform,
			).toMatchObject({ x: -100, y: -50 });
		});

		it("keeps new elements at the layer root when the scoped element is top-level", () => {
			const scoped = createPath("scoped-path");
			const layer = createLayer("layer-1", ["scoped-path"]);
			const addElement = vi.fn();
			const addElementToGroup = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: [],
				editingScopeStack: [{ kind: "element", id: "scoped-path" }],
				document: {
					...flatLayerList([layer]),
					objects: { "scoped-path": scoped },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					addElement,
					addElementToGroup,
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
					getParentGroupId: () => null,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			commands.addPath(createPath("new-path"));

			// addElement already placed it at the layer root; nothing to move.
			expect(addElement).toHaveBeenCalledTimes(1);
			expect(addElementToGroup).not.toHaveBeenCalled();
		});
	});

	describe("bakePathToWorld", () => {
		it("should store a grouped path's drawn geometry and cancel the group transform", () => {
			const groupTransform = { ...createIdentityTransform(), x: 200, y: 30 };
			const { commands, updateElement } = createBakeCommands(groupTransform);

			commands.bakePathToWorld("child-1");

			const updates = updateElement.mock.calls[0][2] as Pick<
				Path,
				"segments" | "transform"
			>;
			expect(updates.segments[0].start).toEqual({ x: 200, y: 30 });
			expect(updates.segments.at(-1)?.end).toEqual({ x: 350, y: 70 });
			expect(updates.transform).toMatchObject({ x: -200, y: -30 });
		});

		it("should leave a path that is already drawn at its stored coordinates", () => {
			const { commands, updateElement } = createBakeCommands(null);

			commands.bakePathToWorld("child-1");

			expect(updateElement).not.toHaveBeenCalled();
		});

		function createBakeCommands(groupTransform: ElementTransform | null) {
			const updateElement = vi.fn();
			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: [],
				editingScopeStack: [],
				document: {
					...flatLayerList([createLayer("layer-1", ["child-1"])]),
					objects: { "child-1": createPath("child-1") },
				},
			} as unknown as RendererState;
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					updateElement,
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
					getAncestorTransform: () => groupTransform,
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});
			return { commands, updateElement };
		}
	});

	describe("collectElementsByIds ordering (selection order vs layer z-order)", () => {
		it("duplicateElementsByIds preserves layer z-order regardless of the ids argument order", () => {
			const a = createPathAt("a", 0, 0, 10, 10);
			const b = createPathAt("b", 40, 0, 50, 10);
			const c = createPathAt("c", 80, 0, 90, 10);
			// Layer z-order: a (bottom) -> b -> c (top).
			const layer = createLayer("layer-1", ["a", "b", "c"]);
			const { commands, addElement } = createCommands(layer, { a, b, c }, []);

			// Requested ids scrambled vs. z-order (mimics a marquee selection
			// returning quadtree traversal order).
			const newIds = commands.duplicateElementsByIds(["c", "a", "b"], {
				x: 0,
				y: 0,
			});
			expect(newIds).toHaveLength(3);

			// addElement must have been called in z-order (a, b, c), not the
			// requested-ids order (c, a, b). Match by geometry since pasted ids
			// are freshly minted.
			const pastedStarts = addElement.mock.calls.map(
				(call) => (call[1] as Path).segments[0].start,
			);
			expect(pastedStarts).toEqual([
				a.segments[0].start,
				b.segments[0].start,
				c.segments[0].start,
			]);
		});

		it("duplicateElements (via collectSelectedElements) preserves layer z-order regardless of selection order", () => {
			const a = createPathAt("a", 0, 0, 10, 10);
			const b = createPathAt("b", 40, 0, 50, 10);
			const c = createPathAt("c", 80, 0, 90, 10);
			const layer = createLayer("layer-1", ["a", "b", "c"]);
			// Selection order scrambled vs. z-order (e.g. shift-click order).
			const { commands, addElement } = createCommands(layer, { a, b, c }, [
				"c",
				"a",
				"b",
			]);

			const newIds = commands.duplicateElements();
			expect(newIds).toHaveLength(3);

			const pastedStarts = addElement.mock.calls.map(
				(call) => (call[1] as Path).segments[0].start,
			);
			expect(pastedStarts).toEqual([
				a.segments[0].start,
				b.segments[0].start,
				c.segments[0].start,
			]);
		});
	});

	describe("getMutationOrigin wiring", () => {
		it("should tag Yjs mutations with the origin returned by ctx.getMutationOrigin", () => {
			const reorderElements = vi.fn();
			const SESSION_ORIGIN = Symbol("session-origin");

			const commands = new PaplicoCommands({
				store: {
					currentLayerId: "layer-1",
					selectedElementIds: [],
					editingScopeStack: [],
					document: { ...flatLayerList([]), objects: {} },
				} as unknown as RendererState,
				yjsProvider: {
					reorderElements,
				} as unknown as YjsProvider,
				spatial: {} as unknown as SpatialIndex,
				isReadonly: () => false,
				getMutationOrigin: () => SESSION_ORIGIN,
			});

			commands.reorderElements("layer-1", 0, 1);

			expect(reorderElements).toHaveBeenCalledWith(
				"layer-1",
				0,
				1,
				SESSION_ORIGIN,
			);
		});

		it("should default to undefined origin when ctx.getMutationOrigin is not provided", () => {
			const reorderElements = vi.fn();

			const commands = new PaplicoCommands({
				store: {
					currentLayerId: "layer-1",
					selectedElementIds: [],
					editingScopeStack: [],
					document: { ...flatLayerList([]), objects: {} },
				} as unknown as RendererState,
				yjsProvider: {
					reorderElements,
				} as unknown as YjsProvider,
				spatial: {} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			commands.reorderElements("layer-1", 0, 1);

			expect(reorderElements).toHaveBeenCalledWith("layer-1", 0, 1, undefined);
		});
	});

	describe("collectElementMoveUpdates", () => {
		it("should move a child of a rotated, scaled container by the world delta", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			const layer = createLayer("l1", [path.id]);
			const ancestorT = {
				...createIdentityTransform(),
				rotation: Math.PI / 2,
				scaleX: 2,
			};
			const { commands } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{ getAncestorTransform: () => ancestorT },
			);

			const [move] = commands.collectElementMoveUpdates(
				[{ layerId: layer.id, elementId: path.id }],
				100,
				0,
			);

			const before = composeTransforms(ancestorT, path.transform);
			const after = composeTransforms(
				ancestorT,
				(move.updates as Path).transform,
			);
			expect(after.x - before.x).toBeCloseTo(100);
			expect(after.y - before.y).toBeCloseTo(0);
		});
	});

	describe("moveElements", () => {
		it("should carry a blend's locked source along with the blend", () => {
			const { provider, store, commands, sync } = createProviderCommands({
				isElementLocked: (id: string) => id === "s0",
			});
			for (const id of ["s0", "s1"]) {
				provider.addElement("layer", createPath(id));
			}
			provider.createBlend("layer", {
				id: "blend-1",
				type: "blend",
				objectIds: ["s0", "s1"],
				spacing: { type: "steps", count: 3 },
				placementEasing: { type: "linear" },
				appearanceEasing: { type: "linear" },
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as BlendObject);
			sync();

			commands.moveElements(
				[{ layerId: "layer", elementId: "blend-1" }],
				50,
				-20,
			);
			sync();

			for (const id of ["s0", "s1"]) {
				const moved = getTransform(store.document.objects[id]!);
				expect(moved.x).toBeCloseTo(50);
				expect(moved.y).toBeCloseTo(-20);
			}
		});

		it("should carry a text's locked axis path along with the text", () => {
			const path = createPathAt("axis", 0, 0, 100, 100);
			const text = createTestTextElement("hi", {
				id: "text",
				axisBinding: {
					mode: "onPath",
					pathObjectId: path.id,
					startOffset: 0,
					alignment: "left",
					offsetDistance: 0,
					orientation: "rotate",
				},
			});
			const layer = createLayer("l1", [path.id, text.id]);
			const { commands, store } = createRotateCommands(
				layer,
				{ [path.id]: path, [text.id]: text },
				{ isElementLocked: (id: string) => id === path.id },
			);

			commands.moveElements([{ layerId: layer.id, elementId: text.id }], 30, 0);

			expect(getTransform(store.document.objects[path.id]!).x).toBeCloseTo(30);
		});

		it("should leave a locked element where it is", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			const layer = createLayer("l1", [path.id]);
			const { commands, batchUpdateElements } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{ isElementLocked: () => true },
			);

			commands.moveElements([{ layerId: layer.id, elementId: path.id }], 30, 0);

			expect(batchUpdateElements).not.toHaveBeenCalled();
		});

		it("should move a child selected together with its group only once", () => {
			const child = createPathAt("child", 0, 0, 100, 100);
			const group = createGroup("g1", [child.id]);
			const layer = createLayer("l1", [group.id]);
			const { commands, store } = createRotateCommands(layer, {
				[group.id]: group,
				[child.id]: child,
			});

			commands.moveElements(
				[
					{ layerId: layer.id, elementId: group.id },
					{ layerId: layer.id, elementId: child.id },
				],
				30,
				0,
			);

			expect(getTransform(store.document.objects[group.id]!).x).toBeCloseTo(30);
			expect(getTransform(store.document.objects[child.id]!).x).toBeCloseTo(0);
		});
	});

	describe("alignSelectedElements with a single element", () => {
		function createSingleAlignCommands(artboard: Artboard | null) {
			const fixture = createProviderCommands({
				getWorldBounds: () =>
					brandWorldBBox({
						minX: 0,
						minY: 0,
						maxX: 10,
						maxY: 10,
						width: 10,
						height: 10,
					}),
				findArtboardOfElement: () => artboard,
				invalidateBounds: () => {},
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			fixture.provider.addElement("layer", createPathAt("p1", 0, 0, 10, 10));
			fixture.sync();
			fixture.store.selectedElementIds = ["p1"];
			return fixture;
		}

		it("should center the element on the artboard it rides on", () => {
			const { commands, store, sync } = createSingleAlignCommands(
				createTestArtboard("ab-1", 200, 0),
			);

			const moved = commands.alignSelectedElements("centerH");
			sync();

			const path = store.document.objects["p1"] as Path;
			expect(moved).toBe(true);
			expect(getTransform(path).x).toBe(195);
		});

		it("should do nothing when the element rides on no artboard", () => {
			const { commands, store, sync } = createSingleAlignCommands(null);

			const moved = commands.alignSelectedElements("centerH");
			sync();

			const path = store.document.objects["p1"] as Path;
			expect(moved).toBe(false);
			expect(getTransform(path).x).toBe(0);
		});
	});

	describe("paste in front after copying from an artboard", () => {
		function copyFromArtboard() {
			const fixture = createProviderCommands({
				findArtboardOfElement: (id: string) =>
					id === "p1" ? createTestArtboard("ab-1", 0, 0) : null,
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			const { provider, store, sync } = fixture;
			provider.addArtboard(createTestArtboard("ab-1", 0, 0));
			provider.addArtboard(createTestArtboard("ab-2", 300, 50));
			provider.addElement("layer", createPathAt("p1", 10, 10, 20, 20));
			sync();
			store.selectedElementIds = ["p1"];

			const written: ClipboardItem[] = [];
			vi.spyOn(navigator.clipboard, "write").mockImplementation(
				async (items) => {
					written.push(...items);
				},
			);
			vi.spyOn(navigator.clipboard, "read").mockImplementation(
				async () => written,
			);
			return fixture;
		}

		function pastedStart(store: RendererState, ids: string[]) {
			const pasted = store.document.objects[ids[0]!] as Path;
			return pasted.segments[0]!.start;
		}

		it("should keep the spot relative to the top-left corner of the focused artboard", async () => {
			const { commands, store, sync } = copyFromArtboard();
			await commands.copySelectedToClipboard();
			store.focusedArtboardId = "ab-2";

			const ids = await commands.pasteFromSystemClipboard({
				placement: "front",
			});
			sync();

			expect(pastedStart(store, ids)).toEqual({ x: 310, y: 60 });
		});

		it("should paste in place when no artboard is focused", async () => {
			const { commands, store, sync } = copyFromArtboard();
			await commands.copySelectedToClipboard();
			store.focusedArtboardId = null;

			const ids = await commands.pasteFromSystemClipboard({
				placement: "front",
			});
			sync();

			expect(pastedStart(store, ids)).toEqual({ x: 10, y: 10 });
		});
	});

	describe("bleed", () => {
		const documentBleed = { top: 12, right: 12, bottom: 12, left: 12 };
		const ownBleed = { top: 30, right: 0, bottom: 5, left: 0 };

		function createBleedCommands() {
			const fixture = createProviderCommands({} as Partial<SpatialIndex>);
			fixture.provider.addArtboard(createTestArtboard("ab-1", 0, 0));
			fixture.commands.setBleed(documentBleed);
			fixture.sync();
			return fixture;
		}

		function bleedOfArtboard(store: { document: Document }) {
			return resolveArtboardBleed(
				store.document.artboards[0],
				store.document.bleed,
			);
		}

		it("should give an artboard without its own bleed the document's", () => {
			const { store } = createBleedCommands();

			expect(bleedOfArtboard(store)).toEqual(documentBleed);
		});

		it("should let an artboard's own bleed take the place of the document's", () => {
			const { commands, store, sync } = createBleedCommands();

			commands.updateArtboard("ab-1", { bleed: ownBleed });
			sync();

			expect(bleedOfArtboard(store)).toEqual(ownBleed);
		});

		it("should return an artboard to the document's bleed when its own is cleared", () => {
			const { commands, store, sync } = createBleedCommands();

			commands.updateArtboard("ab-1", { bleed: ownBleed });
			commands.updateArtboard("ab-1", { bleed: undefined });
			sync();

			expect(bleedOfArtboard(store)).toEqual(documentBleed);
		});

		it("should grow the artboard toward each side by that side's margin", () => {
			const { commands, store, sync } = createBleedCommands();

			commands.updateArtboard("ab-1", { bleed: ownBleed });
			sync();

			const artboard = store.document.artboards[0];
			const trim = getArtboardBounds(artboard);
			expect(
				getArtboardBounds(
					expandArtboardToBleed(artboard, store.document.bleed),
				),
			).toMatchObject({
				minX: trim.minX,
				maxX: trim.maxX,
				minY: trim.minY - 5,
				maxY: trim.maxY + 30,
			});
		});
	});

	describe("duplicateArtboard", () => {
		function createArtboardDuplicateCommands() {
			const riding = [
				{ layerId: "layer", elementId: "p1" },
				{ layerId: "layer-2", elementId: "p2" },
			];
			const fixture = createProviderCommands({
				findElementsOverlappingArtboard: () => riding,
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			const { provider, sync } = fixture;
			provider.addLayer(createLayer("layer-2", []));
			provider.addElement("layer", createPath("p1"));
			provider.addElement("layer-2", createPath("p2"));
			provider.addArtboard(createTestArtboard("ab-1", 0, 0));
			sync();
			provider.undoManager.clear();
			return fixture;
		}

		it("should place the copy to the right when nothing is there", () => {
			const { commands, store, sync } = createArtboardDuplicateCommands();

			const copyId = commands.duplicateArtboard("ab-1");
			sync();

			const copy = store.document.artboards.find((a) => a.id === copyId);
			expect(copy).toMatchObject({ x: 120, y: 0, width: 100, height: 100 });
		});

		it("should place the copy below when a neighbour pushes the right slot farther away", () => {
			const { commands, provider, store, sync } =
				createArtboardDuplicateCommands();
			provider.addArtboard(createTestArtboard("ab-2", 130, 0));
			sync();

			const copyId = commands.duplicateArtboard("ab-1");
			sync();

			const copy = store.document.artboards.find((a) => a.id === copyId);
			expect(copy).toMatchObject({ x: 0, y: -120 });
		});

		it("should copy the elements on the artboard into their own layers", () => {
			const { commands, store, sync } = createArtboardDuplicateCommands();

			commands.duplicateArtboard("ab-1", { x: 0, y: -300 });
			sync();

			const [layer, layer2] = listTopLevelLayerNodes(store.document);
			expect(expectLayer(layer).elementIds).toHaveLength(2);
			expect(expectLayer(layer2).elementIds).toHaveLength(2);
			const copy = store.document.objects[
				expectLayer(layer2).elementIds[1]
			] as Path;
			expect(copy.segments[0].start).toEqual({ x: 0, y: -300 });
			expect(store.selectedElementIds).toEqual([]);
		});

		it("should stack the copies in another layer like their sources", () => {
			const { commands, provider, store, sync } = createProviderCommands({
				findElementsOverlappingArtboard: () => [
					{ layerId: "layer-2", elementId: "front" },
					{ layerId: "layer-2", elementId: "back" },
				],
				getParentGroupId: () => null,
			} as Partial<SpatialIndex>);
			provider.addLayer(createLayer("layer-2", []));
			provider.addElement("layer-2", createPathAt("back", 0, 0, 10, 10));
			provider.addElement("layer-2", createPathAt("front", 50, 0, 60, 10));
			provider.addArtboard(createTestArtboard("ab-1", 0, 0));
			sync();

			commands.duplicateArtboard("ab-1", { x: 0, y: -300 });
			sync();

			const copyStartXs = expectLayer(layerNodeAt(store.document, 1))
				.elementIds.slice(2)
				.map((id) => (store.document.objects[id] as Path).segments[0].start!.x);
			expect(copyStartXs).toEqual([0, 50]);
		});

		it("should undo the artboard and its elements in one step", () => {
			const { commands, provider, store, sync } =
				createArtboardDuplicateCommands();

			commands.duplicateArtboard("ab-1");
			provider.undo();
			sync();

			expect(store.document.artboards.map((a) => a.id)).toEqual(["ab-1"]);
			expect(
				listTopLevelLayerNodes(store.document).map(
					(l) => expectLayer(l).elementIds,
				),
			).toEqual([["p1"], ["p2"]]);
		});
	});

	describe("commitArtboardMove", () => {
		it("should move a child riding on the artboard with its group only once", () => {
			const child = createPathAt("child", 0, 0, 100, 100);
			const group = createGroup("g1", [child.id]);
			const layer = createLayer("l1", [group.id]);
			const { commands, commitArtboardMove } = createRotateCommands(layer, {
				[group.id]: group,
				[child.id]: child,
			});

			commands.commitArtboardMove(
				"ab1",
				{ x: 30 },
				[
					{ layerId: layer.id, elementId: group.id },
					{ layerId: layer.id, elementId: child.id },
				],
				30,
				0,
			);

			const elementMoves = commitArtboardMove.mock.calls[0][2];
			expect(elementMoves.map((m) => m.elementId)).toEqual([group.id]);
		});
	});

	describe("rotateElements", () => {
		it("should turn a child of a mirrored container the way the pointer turns", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			const layer = createLayer("l1", [path.id]);
			const ancestorT = { ...createIdentityTransform(), scaleX: -1 };
			const { commands, store } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{ getAncestorTransform: () => ancestorT },
			);
			const before = transformLinearMatrix(
				composeTransforms(ancestorT, path.transform),
			);

			commands.rotateElements([path.id], 90, 0, 0);

			const after = transformLinearMatrix(
				composeTransforms(
					ancestorT,
					(store.document.objects[path.id] as Path).transform,
				),
			);
			// World rotation by +90deg: R = [[0,-1],[1,0]] applied before `before`.
			expect(after.m00).toBeCloseTo(-before.m10);
			expect(after.m01).toBeCloseTo(-before.m11);
			expect(after.m10).toBeCloseTo(before.m00);
			expect(after.m11).toBeCloseTo(before.m01);
		});

		it("should turn a path about the centre of its bounds when that is the pivot", () => {
			const path = createPathAt("p1", 100, 100, 200, 200);
			const layer = createLayer("l1", [path.id]);
			const { commands, store } = createRotateCommands(layer, {
				[path.id]: path,
			});

			const bounds = calculateElementBounds(
				path,
				new Map(Object.entries(store.document.objects)) as ReadonlyMap<
					string,
					AnyArtObject
				>,
			);
			const cx = (bounds.minX + bounds.maxX) / 2;
			const cy = (bounds.minY + bounds.maxY) / 2;

			commands.rotateElements([path.id], 45, cx, cy);

			const updated = store.document.objects[path.id] as Path;
			const center = applyTransformToPoint(cx, cy, updated.transform);
			expect(center.x).toBeCloseTo(cx);
			expect(center.y).toBeCloseTo(cy);
			expect(updated.transform.rotation).toBeCloseTo((45 * Math.PI) / 180);
		});

		it("should preserve existing rotation", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			path.transform.rotation = Math.PI / 4;
			const layer = createLayer("l1", [path.id]);
			const { commands, store } = createRotateCommands(layer, {
				[path.id]: path,
			});

			commands.rotateElements([path.id], 90, 50, 50);

			const updated = store.document.objects[path.id] as Path;
			expect(updated.transform.rotation).toBeCloseTo(Math.PI / 4 + Math.PI / 2);
		});

		it("should rotate each element's visual center around the group center", () => {
			// Two elements side by side:
			// A: localBounds (0,0)-(100,100), transform=(0,0) → visualCenter=(50,50)
			// B: localBounds (0,0)-(100,100), transform=(200,0) → visualCenter=(250,50)
			const pathA = createPathAt("a", 0, 0, 100, 100);
			const pathB = createPathAt("b", 0, 0, 100, 100);
			pathB.transform.x = 200;

			const layer = createLayer("l1", [pathA.id, pathB.id]);
			const { commands, store } = createRotateCommands(layer, {
				[pathA.id]: pathA,
				[pathB.id]: pathB,
			});

			// Group BB center: visualCenter A=(50,50), B=(250,50) → groupCenter=(150,50)
			commands.rotateElements([pathA.id, pathB.id], 90, 150, 50);

			const a = store.document.objects[pathA.id] as Path;
			const b = store.document.objects[pathB.id] as Path;

			// A's centre (50,50) turns 90° around (150,50) to (150,-50).
			const centerA = applyTransformToPoint(50, 50, a.transform);
			expect(centerA.x).toBeCloseTo(150);
			expect(centerA.y).toBeCloseTo(-50);
			expect(a.transform.rotation).toBeCloseTo(Math.PI / 2);

			// B's centre (250,50) turns 90° around (150,50) to (150,150).
			const centerB = applyTransformToPoint(50, 50, b.transform);
			expect(centerB.x).toBeCloseTo(150);
			expect(centerB.y).toBeCloseTo(150);
			expect(b.transform.rotation).toBeCloseTo(Math.PI / 2);
		});

		it("should not move elements when rotated by 360 degrees", () => {
			const pathA = createPathAt("a", 50, 50, 150, 150);
			pathA.transform.x = 10;
			pathA.transform.y = 20;
			const layer = createLayer("l1", [pathA.id]);
			const { commands, store } = createRotateCommands(layer, {
				[pathA.id]: pathA,
			});

			commands.rotateElements([pathA.id], 360, 0, 0);

			const a = store.document.objects[pathA.id] as Path;
			expect(a.transform.x).toBeCloseTo(10);
			expect(a.transform.y).toBeCloseTo(20);
		});

		it("should handle elements with non-zero transform offset", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			path.transform.x = 30;
			path.transform.y = 40;
			// Visual center = localCenter(50,50) + transform(30,40) = (80,90)
			const layer = createLayer("l1", [path.id]);
			const { commands, store } = createRotateCommands(layer, {
				[path.id]: path,
			});

			// Rotate 180° around (80, 90) — the visual centre stays put.
			commands.rotateElements([path.id], 180, 80, 90);

			const updated = store.document.objects[path.id] as Path;
			const center = applyTransformToPoint(50, 50, updated.transform);
			expect(center.x).toBeCloseTo(80);
			expect(center.y).toBeCloseTo(90);
			expect(updated.transform.rotation).toBeCloseTo(Math.PI);
		});

		it("should keep the centre of a child in place when its rotation is edited", () => {
			// A 100×100 path centred on (50,50) inside a turned, scaled group.
			const path = createPathAt("p1", 0, 0, 100, 100);
			path.transform = { ...createIdentityTransform(), x: 20, y: -10 };
			const layer = createLayer("l1", [path.id]);
			const ancestorT = {
				...createIdentityTransform(),
				rotation: 0.6,
				scaleX: 1.5,
				scaleY: 0.5,
			};
			const { commands, store, updateElement } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{
					getAncestorTransform: () => ancestorT,
					getLocalBounds: () => calculateLocalElementBounds(path),
				},
			);
			const before = applyTransformToPoint(
				50,
				50,
				composeTransforms(ancestorT, path.transform),
			);

			commands.updateElementTransforms([
				{
					elementId: path.id,
					transform: { ...path.transform, rotation: 1.1, skewX: 0.2 },
				},
			]);

			const updated = (store.document.objects[path.id] as Path).transform;
			expect(updated.rotation).toBeCloseTo(1.1);
			expect(updated.skewX).toBeCloseTo(0.2);
			const after = applyTransformToPoint(
				50,
				50,
				composeTransforms(ancestorT, updated),
			);
			expect(after.x).toBeCloseTo(before.x);
			expect(after.y).toBeCloseTo(before.y);
			expect(updateElement).toHaveBeenCalledTimes(1);
		});

		it("should move an element by the change of x and y in a transform edit", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			path.transform = { ...createIdentityTransform(), x: 20, y: -10 };
			const layer = createLayer("l1", [path.id]);
			const { commands, store } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{ getLocalBounds: () => calculateLocalElementBounds(path) },
			);

			commands.updateElementTransforms([
				{ elementId: path.id, transform: { ...path.transform, x: 50, y: 30 } },
			]);

			expect(getTransform(store.document.objects[path.id]!)).toMatchObject({
				x: 50,
				y: 30,
				rotation: 0,
			});
		});

		it("should turn an element around its centre and then move it by the change of x and y", () => {
			// A 100×100 path centred on (50,50), drawn with its centre at (70,40).
			const path = createPathAt("p1", 0, 0, 100, 100);
			path.transform = { ...createIdentityTransform(), x: 20, y: -10 };
			const layer = createLayer("l1", [path.id]);
			const { commands, store } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{ getLocalBounds: () => calculateLocalElementBounds(path) },
			);

			commands.updateElementTransforms([
				{
					elementId: path.id,
					transform: { ...path.transform, rotation: Math.PI / 2, x: 30, y: 0 },
				},
			]);

			// The centre turns in place, then moves by (+10, +10).
			const updated = getTransform(store.document.objects[path.id]!);
			const center = applyTransformToPoint(50, 50, updated);
			expect(center.x).toBeCloseTo(80);
			expect(center.y).toBeCloseTo(50);
			expect(updated.rotation).toBeCloseTo(Math.PI / 2);
		});

		it("should keep a text's measured layout through a transform edit", () => {
			const text = createTestTextElement("Hello", { id: "t", x: 20, y: 30 });
			const layer = createLayer("l1", [text.id]);
			const measured = brandLocalBBox({
				minX: 20,
				minY: -10,
				maxX: 220,
				maxY: 50,
				width: 200,
				height: 60,
			});
			const setMeasuredTextBounds = vi.fn();
			const { commands } = createRotateCommands(
				layer,
				{ [text.id]: text },
				{ getLocalBounds: () => measured, setMeasuredTextBounds },
			);
			const turned = { ...createIdentityTransform(), rotation: Math.PI / 2 };

			commands.updateElement("l1", text.id, { transform: turned });

			const [updated, localBounds] = setMeasuredTextBounds.mock.calls[0];
			expect(updated.transform.rotation).toBeCloseTo(Math.PI / 2);
			expect(localBounds).toEqual(measured);
		});

		it("should move a text's measured layout with its anchor", () => {
			const text = createTestTextElement("Hello", { id: "t", x: 20, y: 30 });
			const layer = createLayer("l1", [text.id]);
			const measured = brandLocalBBox({
				minX: 20,
				minY: -10,
				maxX: 220,
				maxY: 50,
				width: 200,
				height: 60,
			});
			const setMeasuredTextBounds = vi.fn();
			const { commands } = createRotateCommands(
				layer,
				{ [text.id]: text },
				{ getLocalBounds: () => measured, setMeasuredTextBounds },
			);

			commands.updateElement("l1", text.id, { x: 50, y: 40 });

			const [, localBounds] = setMeasuredTextBounds.mock.calls[0];
			expect(localBounds).toMatchObject({
				minX: 50,
				minY: 0,
				maxX: 250,
				maxY: 60,
			});
		});

		it("should skip locked elements when editing transforms", () => {
			const path = createPathAt("p1", 0, 0, 100, 100);
			const layer = createLayer("l1", [path.id]);
			const { commands, updateElement } = createRotateCommands(
				layer,
				{ [path.id]: path },
				{
					isElementLocked: () => true,
					getLocalBounds: () => calculateLocalElementBounds(path),
				},
			);

			commands.updateElementTransforms([
				{ elementId: path.id, transform: { ...path.transform, rotation: 1 } },
			]);

			expect(updateElement).not.toHaveBeenCalled();
		});

		it("should turn a group through its own transform and leave its children alone", () => {
			// Child A: localBounds (0,0)-(100,100), center=(50,50)
			// Child B: localBounds (200,0)-(300,100), center=(250,50)
			const childA = createPathAt("childA", 0, 0, 100, 100);
			const childB = createPathAt("childB", 200, 0, 300, 100);
			const group = createGroup("g1", ["childA", "childB"]);
			const layer = createLayer("l1", [group.id]);
			const { commands, store } = createRotateCommands(layer, {
				[childA.id]: childA,
				[group.id]: group,
				[childB.id]: childB,
			});

			// Rotate 90° around the group's visual center (150,50).
			commands.rotateElements([group.id], 90, 150, 50);

			// The group pivots on its local origin (0,0), which turns around
			// (150,50) to (200,-100).
			const groupT = getTransform(store.document.objects[group.id]!);
			expect(groupT.x).toBeCloseTo(200);
			expect(groupT.y).toBeCloseTo(-100);
			expect(groupT.rotation).toBeCloseTo(Math.PI / 2);
			expect(getTransform(store.document.objects[childA.id]!)).toEqual(
				createIdentityTransform(),
			);
			expect(getTransform(store.document.objects[childB.id]!)).toEqual(
				createIdentityTransform(),
			);

			// Each child's center turns around (150,50) with the group:
			// A (50,50) → (150,-50), B (250,50) → (150,150).
			const place = (x: number, y: number) =>
				applyTransformToPoint(x, y, groupT);
			expect(place(50, 50).x).toBeCloseTo(150);
			expect(place(50, 50).y).toBeCloseTo(-50);
			expect(place(250, 50).x).toBeCloseTo(150);
			expect(place(250, 50).y).toBeCloseTo(150);
		});
	});

	describe("scene3d commands", () => {
		function createScene3DCommands(options: { readonly?: boolean } = {}) {
			const layer = createLayer("layer-1", []);
			const setScene3D = vi.fn();
			const addElement = vi.fn();
			const updateScene3DNodes = vi.fn();

			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [],
				editingScopeStack: [],
				document: {
					...flatLayerList([layer]),
					objects: {},
					scenes3d: {
						"scene-1": {
							id: "scene-1",
							nodes: [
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
							],
						},
					},
				},
			} as unknown as RendererState;

			const addResource = vi.fn(() => "file-dedup-uid");
			const commands = new PaplicoCommands({
				store,
				yjsProvider: {
					setScene3D,
					addElement,
					addResource,
					updateScene3DNodes,
					transact: vi.fn((fn: () => void) => fn()),
				} as unknown as YjsProvider,
				spatial: {
					insertElement: vi.fn(),
					isElementLocked: () => false,
				} as unknown as SpatialIndex,
				isReadonly: () => options.readonly ?? false,
			});

			return {
				commands,
				setScene3D,
				addElement,
				addResource,
				updateScene3DNodes,
			};
		}

		it("should create a shared scene (box) and a viewing element in one transaction", () => {
			const { commands, setScene3D, addElement } = createScene3DCommands();

			const element = commands.createScene3D(120, -40);

			expect(element).not.toBeNull();
			expect(setScene3D).toHaveBeenCalledOnce();
			const def = setScene3D.mock.calls[0][0];
			expect(def.nodes.map((n: { kind: string }) => n.kind)).toEqual([
				"primitive",
			]);

			expect(addElement).toHaveBeenCalledOnce();
			const [layerId, added] = addElement.mock.calls[0];
			expect(layerId).toBe("layer-1");
			expect(added.type).toBe("scene3d");
			expect(added.sceneId).toBe(def.id);
			expect(added.x).toBe(120);
			expect(added.y).toBe(-40);
		});

		it("should append a node via scene3dAddNode keeping existing nodes", () => {
			const { commands, updateScene3DNodes } = createScene3DCommands();

			commands.scene3dAddNode("scene-1", {
				id: "node-new",
				kind: "primitive",
				shape: "sphere",
				transform: {
					position: [1, 0.5, 0],
					rotation: [0, 0, 0, 1],
					scale: [1, 1, 1],
				},
			});

			const [sceneId, nodes] = updateScene3DNodes.mock.calls[0];
			expect(sceneId).toBe("scene-1");
			expect(nodes.map((n: { id: string }) => n.id)).toEqual([
				"node-mesh",
				"node-box",
				"node-new",
			]);
		});

		it("should patch only the targeted node via scene3dCommitNode", () => {
			const { commands, updateScene3DNodes } = createScene3DCommands();

			commands.scene3dCommitNode("scene-1", "node-box", {
				transform: {
					position: [2, 0.5, -1],
					rotation: [0, 0, 0, 1],
					scale: [1, 1, 1],
				},
			});

			const [, nodes] = updateScene3DNodes.mock.calls[0];
			const box = nodes.find((n: { id: string }) => n.id === "node-box");
			expect(box.transform.position).toEqual([2, 0.5, -1]);
			const mesh = nodes.find((n: { id: string }) => n.id === "node-mesh");
			expect(mesh.transform.position).toEqual([0, 0, 0]);
		});

		it("should reject all scene3d mutations while readonly", () => {
			const { commands, setScene3D, updateScene3DNodes } =
				createScene3DCommands({ readonly: true });

			expect(commands.createScene3D(0, 0)).toBeNull();
			commands.scene3dAddNode("scene-1", {
				id: "n",
				kind: "primitive",
				shape: "box",
				transform: {
					position: [0, 0, 0],
					rotation: [0, 0, 0, 1],
					scale: [1, 1, 1],
				},
			});
			commands.scene3dCommitNode("scene-1", "node-box", {});

			expect(setScene3D).not.toHaveBeenCalled();
			expect(updateScene3DNodes).not.toHaveBeenCalled();
		});

		it("should remove a node via scene3dRemoveNode keeping the others", () => {
			const { commands, updateScene3DNodes } = createScene3DCommands();

			commands.scene3dRemoveNode("scene-1", "node-box");

			const [sceneId, nodes] = updateScene3DNodes.mock.calls[0];
			expect(sceneId).toBe("scene-1");
			expect(nodes.map((n: { id: string }) => n.id)).toEqual(["node-mesh"]);
		});

		it("should not write when removing an unknown node", () => {
			const { commands, updateScene3DNodes } = createScene3DCommands();

			commands.scene3dRemoveNode("scene-1", "missing");

			expect(updateScene3DNodes).not.toHaveBeenCalled();
		});

		it("should duplicate a node with a new id and a position offset", () => {
			const { commands, updateScene3DNodes } = createScene3DCommands();

			const duplicate = commands.scene3dDuplicateNode("scene-1", "node-box");

			expect(duplicate).not.toBeNull();
			expect(duplicate!.id).not.toBe("node-box");
			expect(duplicate).toMatchObject({ kind: "primitive", shape: "box" });
			if (duplicate!.kind === "primitive") {
				expect(duplicate!.transform.position).toEqual([0.3, 0.5, 0.3]);
			}
			const [, nodes] = updateScene3DNodes.mock.calls[0];
			expect(nodes.at(-1)).toBe(duplicate);
			expect(nodes).toHaveLength(3);
		});

		it("should store a GLB file and append a static mesh node", () => {
			const { commands, addResource, updateScene3DNodes } =
				createScene3DCommands();

			const node = commands.scene3dAddMesh("scene-1", {
				uid: "file-original-uid",
				type: "file",
				name: "prop.glb",
				mimeType: "model/gltf-binary",
				hash: "sha256-prop",
				bin: new Uint8Array([1, 2, 3]),
			});

			expect(node).not.toBeNull();
			expect(addResource).toHaveBeenCalledOnce();
			expect(node).toMatchObject({
				kind: "mesh",
				resourceUid: "file-dedup-uid",
			});
			const [, nodes] = updateScene3DNodes.mock.calls[0];
			expect(nodes.at(-1)).toBe(node);
		});

		it("should store the VRM file (hash-deduplicated) and append a rest-pose figure node", () => {
			const { commands, addResource, updateScene3DNodes } =
				createScene3DCommands();

			const node = commands.scene3dAddFigure("scene-1", {
				uid: "file-original-uid",
				type: "file",
				name: "model.vrm",
				mimeType: "model/gltf-binary",
				hash: "sha256-model",
				bin: new Uint8Array([1, 2, 3]),
			});

			expect(node).not.toBeNull();
			expect(addResource).toHaveBeenCalledOnce();
			// The node references the deduplicated uid returned by addResource.
			expect(node).toMatchObject({
				kind: "figure",
				resourceUid: "file-dedup-uid",
				pose: { bones: {} },
			});
			const [, nodes] = updateScene3DNodes.mock.calls[0];
			expect(nodes.at(-1)).toBe(node);
		});
	});

	describe("updateFilterForSelectedElement", () => {
		it("should merge params updates into paramData.params even when keys collide with filter-level fields", () => {
			const { commands, updateElement } = createFilterCommands({
				uid: "filter-1",
				processor: "hk:chromatic-aberration",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: { opacity: 1, blendMode: "over", strength: 5 },
				},
			});

			commands.updateFilterForSelectedElement(0, {
				params: { opacity: 0.5, blendMode: "under" },
			});

			const [, , updates] = updateElement.mock.calls[0];
			if (!updates.filters) throw new Error("updates must contain filters");
			const updated = localAppearances(updates.filters)[0];
			expect(updated.paramData.params).toEqual({
				opacity: 0.5,
				blendMode: "under",
				strength: 5,
			});
			expect(updated.opacity).toBe(1);
			expect(updated.blendMode).toBe("normal");
			expect(updated.paramData.version).toBe("1");
		});

		it("should apply filter-level updates without touching paramData.params", () => {
			const { commands, updateElement } = createFilterCommands({
				uid: "filter-1",
				processor: "hk:chromatic-aberration",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: { opacity: 1, blendMode: "over", strength: 5 },
				},
			});

			commands.updateFilterForSelectedElement(0, {
				enabled: false,
				opacity: 0.25,
			});

			const [, , updates] = updateElement.mock.calls[0];
			if (!updates.filters) throw new Error("updates must contain filters");
			const updated = localAppearances(updates.filters)[0];
			expect(updated.enabled).toBe(false);
			expect(updated.opacity).toBe(0.25);
			expect(updated.paramData.params).toEqual({
				opacity: 1,
				blendMode: "over",
				strength: 5,
			});
		});

		it("should set applyToBackdrop at the filter root without touching paramData", () => {
			const { commands, updateElement } = createFilterCommands({
				uid: "filter-1",
				processor: "blur",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { radius: 4 } },
			});

			commands.updateFilterForSelectedElement(0, { applyToBackdrop: true });

			const [, , updates] = updateElement.mock.calls[0];
			if (!updates.filters) throw new Error("updates must contain filters");
			const updated = localAppearances(updates.filters)[0];
			expect(updated.applyToBackdrop).toBe(true);
			expect(updated.paramData).toEqual({
				version: "1",
				params: { radius: 4 },
			});
		});
	});

	describe("removeFilterFromSelectedElement", () => {
		it("should not delete the content appearance", () => {
			const { commands, updateElement } = createFilterCommands({
				uid: "app-content",
				processor: "content",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: {} },
			});

			commands.removeFilterFromSelectedElement(0);

			expect(updateElement).not.toHaveBeenCalled();
		});

		it("should delete a non-content appearance", () => {
			const { commands, updateElement } = createFilterCommands({
				uid: "app-fill",
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: {} },
			});

			commands.removeFilterFromSelectedElement(0);

			const [, , updates] = updateElement.mock.calls[0];
			expect(updates.filters).toEqual([]);
		});
	});

	describe("a rotated and scaled group", () => {
		const GROUP_TRANSFORM: ElementTransform = {
			...createIdentityTransform(),
			x: 40,
			y: -20,
			rotation: 0.7,
			scaleX: 1.5,
			scaleY: 0.6,
		};

		it("ungroupElements should keep each child drawn where it was", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			const groupId = addTransformedGroup(provider, sync, ["a", "b"]);
			const before = ["a", "b"].map((id) => drawnOutline(store, id));

			commands.ungroupElements(groupId);
			sync();

			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				"a",
				"b",
			]);
			expectSameOutlines(
				["a", "b"].map((id) => drawnOutline(store, id)),
				before,
			);
		});

		it("ungroupElements should keep a locked child drawn where it was", () => {
			const { provider, store, commands, sync } = createProviderCommands({
				isElementLocked: (id: string) => id === "a",
			});
			const groupId = addTransformedGroup(provider, sync, ["a", "b"]);
			const before = drawnOutline(store, "a");

			commands.ungroupElements(groupId);
			sync();

			expectSameOutlines([drawnOutline(store, "a")], [before]);
		});

		it("ungroupElements should put the children of a nested group into the group being edited", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			const innerId = addTransformedGroup(provider, sync, ["a", "b"]);
			provider.addElement("layer", createPath("c"));
			sync();
			const outerId = provider.groupElements("layer", [innerId, "c"]);
			if (!outerId) throw new Error("group should be created");
			sync();
			store.editingScopeStack = [{ kind: "element", id: outerId }];

			commands.ungroupElements(innerId);
			sync();

			const outer = store.document.objects[outerId];
			expect(outer.type === "group" && outer.childIds).toEqual(["a", "b", "c"]);
			expect(store.document.objects[innerId]).toBeUndefined();
		});

		it("ungroupElements should put the children of a nested group into its own parent when no group is being edited", () => {
			const { provider, store, commands, sync } = createProviderCommands();
			const innerId = addTransformedGroup(provider, sync, ["a", "b"]);
			provider.addElement("layer", createPath("c"));
			sync();
			const outerId = provider.groupElements("layer", [innerId, "c"]);
			if (!outerId) throw new Error("group should be created");
			sync();
			const before = ["a", "b"].map((id) => drawnOutline(store, id));

			commands.ungroupElements(innerId);
			sync();

			const outer = store.document.objects[outerId];
			expect(outer.type === "group" && outer.childIds).toEqual(["a", "b", "c"]);
			expectSameOutlines(
				["a", "b"].map((id) => drawnOutline(store, id)),
				before,
			);
		});

		it("extractChildFromGroup should keep the child drawn where it was, out of nested groups", () => {
			const fixture = createProviderCommands({
				getAncestorTransform: (id: string) =>
					indexOf(fixture.store).getAncestorTransform(id),
			});
			const { provider, store, commands, sync } = fixture;
			const innerId = addTransformedGroup(provider, sync, ["a", "b"]);
			provider.addElement("layer", createPath("c"));
			sync();
			const outerId = provider.groupElements("layer", [innerId, "c"]);
			if (!outerId) throw new Error("group should be created");
			provider.updateElement("layer", outerId, {
				transform: { ...createIdentityTransform(), x: -30, rotation: -0.4 },
			});
			sync();
			const before = drawnOutline(store, "a");

			commands.extractChildFromGroup(innerId, "a", "layer");
			sync();

			expect(expectLayer(layerNodeAt(store.document, 0)).elementIds).toEqual([
				outerId,
				"a",
			]);
			expectSameOutlines([drawnOutline(store, "a")], [before]);
		});

		it("bakePathToWorld should keep a path drawn where it was", () => {
			const fixture = createProviderCommands({
				getAncestorTransform: (id: string) =>
					indexOf(fixture.store).getAncestorTransform(id),
			});
			const { provider, store, commands, sync } = fixture;
			addTransformedGroup(provider, sync, ["a", "b"]);
			const before = drawnOutline(store, "a");

			commands.bakePathToWorld("a");
			sync();

			expectSameOutlines([drawnOutline(store, "a")], [before]);
		});

		it("resizeElements should map a child path's drawn outline through the resize", () => {
			const fixture = createProviderCommands({
				getAncestorTransform: (id: string) =>
					indexOf(fixture.store).getAncestorTransform(id),
				getElementWorldMatrix: (id: string) =>
					indexOf(fixture.store).getElementWorldMatrix(id),
				getLocalBounds: (id: string) =>
					indexOf(fixture.store).getLocalBounds(id),
			});
			const { provider, store, commands, sync } = fixture;
			addTransformedGroup(provider, sync, ["a", "b"]);
			const before = drawnOutline(store, "a");
			const original = { minX: -200, minY: -200, maxX: 200, maxY: 200 };
			const resized = { minX: -100, minY: -300, maxX: 500, maxY: 100 };

			commands.resizeElements(
				["a"],
				worldFrame({ ...original, width: 400, height: 400 }),
				{ ...resized, width: 600, height: 400 },
			);
			sync();

			// The resize maps world x by 1.5 and y by 1 around the boxes' corners.
			const mapped = before.map((segment) => ({
				...segment,
				...(segment.start && {
					start: {
						x: -100 + (segment.start.x + 200) * 1.5,
						y: segment.start.y - 100,
					},
				}),
				end: { x: -100 + (segment.end.x + 200) * 1.5, y: segment.end.y - 100 },
				cp1: { x: segment.cp1.x * 1.5, y: segment.cp1.y },
				cp2: { x: segment.cp2.x * 1.5, y: segment.cp2.y },
			}));
			expectSameOutlines([drawnOutline(store, "a")], [mapped]);
		});

		it("resizeElements should map a child compound path's drawn shape through the resize", () => {
			const fixture = createProviderCommands({
				getAncestorTransform: (id: string) =>
					indexOf(fixture.store).getAncestorTransform(id),
				getElementWorldMatrix: (id: string) =>
					indexOf(fixture.store).getElementWorldMatrix(id),
				getLocalBounds: (id: string) =>
					indexOf(fixture.store).getLocalBounds(id),
			});
			const { provider, store, commands, sync } = fixture;
			for (const id of ["s0", "s1"]) {
				provider.addElement("layer", {
					...createPath(id),
					transform: { ...createIdentityTransform(), x: id === "s1" ? 60 : 0 },
				});
			}
			sync();
			store.selectedElementIds = ["s0", "s1"];
			const compoundId = commands.createCompoundPathFromSelection("union");
			if (!compoundId) throw new Error("compound path should be created");
			provider.addElement("layer", createPath("b"));
			sync();
			const groupId = provider.groupElements("layer", [compoundId, "b"]);
			if (!groupId) throw new Error("group should be created");
			provider.updateElement("layer", groupId, { transform: GROUP_TRANSFORM });
			sync();
			const before = indexOf(store).getWorldGeometryBounds(compoundId)!;

			commands.resizeElements(
				[compoundId],
				worldFrame({
					minX: -200,
					minY: -200,
					maxX: 200,
					maxY: 200,
					width: 400,
					height: 400,
				}),
				{
					minX: -100,
					minY: -300,
					maxX: 500,
					maxY: 100,
					width: 600,
					height: 400,
				},
			);
			sync();

			const after = indexOf(store).getWorldGeometryBounds(compoundId)!;
			expect(after.minX).toBeCloseTo(-100 + (before.minX + 200) * 1.5, 4);
			expect(after.maxX).toBeCloseTo(-100 + (before.maxX + 200) * 1.5, 4);
			expect(after.minY).toBeCloseTo(before.minY - 100, 4);
			expect(after.maxY).toBeCloseTo(before.maxY - 100, 4);
		});

		function addTransformedGroup(
			provider: YjsProvider,
			sync: () => void,
			childIds: string[],
		): string {
			for (const id of childIds) {
				provider.addElement("layer", {
					...createPath(id),
					transform: { ...createIdentityTransform(), x: 15, rotation: 0.3 },
				});
			}
			sync();
			const groupId = provider.groupElements("layer", childIds);
			if (!groupId) throw new Error("group should be created");
			provider.updateElement("layer", groupId, { transform: GROUP_TRANSFORM });
			sync();
			return groupId;
		}
	});

	describe("object mask commands", () => {
		it("should attach an empty mask", () => {
			const { commands, updateElement } = createMaskCommands();

			commands.addMaskToElement("owner");

			const [, , updates] = updateElement.mock.calls[0];
			expect(updates.mask).toEqual({ elementIds: [] });
		});

		it("should not overwrite a mask the element already has", () => {
			const { commands, updateElement } = createMaskCommands({
				mask: { elementIds: ["m1"] },
			});

			commands.addMaskToElement("owner");

			expect(updateElement).not.toHaveBeenCalled();
		});

		it("should promote the mask content just above the element it masked", () => {
			const { commands, updateElement, addElement } = createMaskCommands({
				mask: { elementIds: ["m1", "m2"] },
				maskContent: ["m1", "m2"],
			});

			commands.removeMaskFromElement("owner");

			const [, , updates] = updateElement.mock.calls[0];
			expect(updates.mask).toBeNull();
			// Layer is [under, owner], so the content lands at 2 and 3 — above the
			// owner, in the order it had inside the mask.
			expect(
				addElement.mock.calls.map(([, element, , index]) => [
					element.id,
					index,
				]),
			).toEqual([
				["m1", 2],
				["m2", 3],
			]);
		});

		it("should leave promoted content where it appeared under the mask", () => {
			const { commands, addElement } = createMaskCommands({
				mask: { elementIds: ["m1"] },
				maskContent: ["m1"],
				// The owner is offset and scaled; the mask shape sat at its origin.
				ownerTransform: { x: 40, y: 25, rotation: 0, scaleX: 2, scaleY: 2 },
			});

			commands.removeMaskFromElement("owner");

			// Sitting at the owner's origin means inheriting the owner's placement.
			const [, promoted] = addElement.mock.calls[0];
			expect(promoted.transform).toEqual({
				x: 40,
				y: 25,
				rotation: 0,
				scaleX: 2,
				scaleY: 2,
			});
		});

		it("should offset promoted content by its position inside the mask", () => {
			const { commands, addElement } = createMaskCommands({
				mask: { elementIds: ["m1"] },
				maskContent: ["m1"],
				ownerTransform: { x: 40, y: 25, rotation: 0, scaleX: 2, scaleY: 2 },
				contentTransform: { x: 10, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});

			commands.removeMaskFromElement("owner");

			// 10 to the right in the owner's space, which the owner doubles.
			const [, promoted] = addElement.mock.calls[0];
			expect(promoted.transform.x).toBe(60);
			expect(promoted.transform.y).toBe(25);
		});

		it("should keep the drawn content when the mask is only disabled", () => {
			const { commands, updateElement, addElement } = createMaskCommands({
				mask: { elementIds: ["m1"] },
				maskContent: ["m1"],
			});

			commands.setMaskEnabled("owner", false);

			const [, , updates] = updateElement.mock.calls[0];
			expect(updates.mask).toEqual({ elementIds: ["m1"], enabled: false });
			expect(addElement).not.toHaveBeenCalled();
		});

		it("should flip the mask without touching its content", () => {
			const { commands, updateElement } = createMaskCommands({
				mask: { elementIds: ["m1"], enabled: true },
			});

			commands.setMaskInverted("owner", true);

			const [, , updates] = updateElement.mock.calls[0];
			expect(updates.mask).toEqual({
				elementIds: ["m1"],
				enabled: true,
				inverted: true,
			});
		});

		it("should give a copied element its own mask content", () => {
			const owner = {
				...createPath("owner"),
				mask: { elementIds: ["m1"] },
			};
			const maskShape = createPath("m1");
			const layer = createLayer("layer-1", [owner.id]);
			const addElement = vi.fn<YjsProvider["addElement"]>();
			const addObjectOnly = vi.fn<YjsProvider["addObjectOnly"]>();

			const commands = new PaplicoCommands({
				store: {
					currentLayerId: layer.id,
					selectedElementIds: [owner.id],
					editingScopeStack: [],
					animationMode: false,
					document: {
						...flatLayerList([layer]),
						objects: { owner, m1: maskShape },
					},
				} as unknown as RendererState,
				yjsProvider: {
					addElement,
					addObjectOnly,
					addElementToGroup: vi.fn(),
					transact: vi.fn((fn: () => void) => fn()),
					isAnimationUndoMode: vi.fn(() => false),
				} as unknown as YjsProvider,
				spatial: {
					isElementLocked: () => false,
					getAncestorTransform: () => null,
					getChildrenMatrix: () => null,
					insertElement: vi.fn(),
				} as unknown as SpatialIndex,
				isReadonly: () => false,
			});

			commands.pasteElements([owner, maskShape], { offset: { x: 50, y: 0 } });

			// The copy must not point back at the original's shape: sharing it
			// makes one mask serve two elements, and moving either drags the
			// other's mask with it.
			const [, pastedOwner] = addElement.mock.calls[0];
			const [pastedMaskShape] = addObjectOnly.mock.calls[0];
			expect(pastedMaskShape.id).not.toBe("m1");
			expect(pastedOwner.mask?.elementIds).toEqual([pastedMaskShape.id]);
			// Mask content is never listed in a layer.
			expect(
				addElement.mock.calls.map(([, element]) => element.id),
			).not.toContain(pastedMaskShape.id);
		});

		it("should do nothing when the element has no mask", () => {
			const { commands, updateElement } = createMaskCommands();

			commands.setMaskInverted("owner", true);

			expect(updateElement).not.toHaveBeenCalled();
		});
	});

	describe("updateSelectedElementsStrokeColor", () => {
		it("should keep the existing appearance's opacity, blend mode and sub-filters", () => {
			const { commands, updateElement } = createSelectedPathCommands([
				existingStrokeAppearance(),
			]);

			commands.updateSelectedElementsStrokeColor({
				type: "solid",
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 0.5 }),
			});

			const filters = updateElement.mock.calls[0][2].filters as Filter[];
			const stroke = filters[0] as StrokeAppearance;
			expect(stroke.uid).toBe("app-stroke");
			expect(stroke.opacity).toBe(0.3);
			expect(stroke.blendMode).toBe("multiply");
			expect(stroke.subFilters).toHaveLength(1);
			expect(stroke.paramData.params.strokeColor).toEqual({
				type: "solid",
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 0.5 }),
			});
		});

		it("should recolor the stroke painted last when there are several", () => {
			const { commands, updateElement } = createSelectedPathCommands([
				{ ...existingStrokeAppearance(), uid: "stroke-bottom" },
				{ ...existingStrokeAppearance(), uid: "stroke-top" },
			]);
			const red = {
				type: "solid",
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
			} as const;

			commands.updateSelectedElementsStrokeColor(red);

			const [bottom, top] = updateElement.mock.calls[0][2]
				.filters as StrokeAppearance[];
			expect(top.paramData.params.strokeColor).toEqual(red);
			expect(bottom.paramData.params.strokeColor).toEqual(
				existingStrokeAppearance().paramData.params.strokeColor,
			);
		});
	});

	describe("updateSelectedElementsFill", () => {
		it("should recolor the fill painted last when there are several", () => {
			const { commands, updateElement } = createSelectedPathCommands([
				solidFillAppearance("fill-bottom"),
				solidFillAppearance("fill-top"),
			]);
			const red = {
				type: "solid",
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
			} as const;

			commands.updateSelectedElementsFill(red);

			const [bottom, top] = updateElement.mock.calls[0][2]
				.filters as FillAppearance[];
			expect(top.uid).toBe("fill-top");
			expect(top.paramData.params.fill).toEqual(red);
			expect(bottom.paramData.params.fill).toEqual(
				solidFillAppearance("fill-bottom").paramData.params.fill,
			);
		});
	});

	describe("startAdjustColorSession", () => {
		it("should evaluate previews without mutating Yjs until apply(), and never undo unrelated history on cancel()", () => {
			const child = createPath("child");
			child.filters = [
				{
					uid: "app-fill",
					processor: "fill",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "solid",
								color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
							},
						},
					},
				} as FillAppearance,
			];
			const mesh: MeshArtObject = {
				type: "mesh",
				id: "mesh",
				childIds: [child.id],
				vertices: [],
				faces: [],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			};
			const batchUpdateElements = vi.fn<YjsProvider["batchUpdateElements"]>();
			const undo = vi.fn<YjsProvider["undo"]>();
			const doc = {
				...createDefaultDocument("doc-1"),
				...flatLayerList([]),
				objects: { [mesh.id]: mesh, [child.id]: child },
			};
			const registeredEvaluators: Array<
				Parameters<
					NonNullable<
						ConstructorParameters<
							typeof PaplicoCommands
						>[0]["addDocumentEvaluator"]
					>
				>[0]
			> = [];
			let invalidatedCount = 0;
			let disposedCount = 0;
			const commands = new PaplicoCommands({
				store: {
					selectedElementIds: [mesh.id],
					editingScopeStack: [],
					document: doc,
				} as unknown as RendererState,
				yjsProvider: {
					batchUpdateElements,
					stopUndoCapture: vi.fn(),
					undo,
				} as unknown as YjsProvider,
				spatial: { isElementLocked: () => false } as unknown as SpatialIndex,
				isReadonly: () => false,
				addDocumentEvaluator: (evaluator) => {
					registeredEvaluators.push(evaluator);
					return {
						invalidate: () => {
							invalidatedCount += 1;
						},
						dispose: () => {
							disposedCount += 1;
						},
					};
				},
			});
			const blue = toRGBColor({ r: 0, g: 0, b: 1, a: 1 });

			// Cancel without previewing must never write or undo
			const cancelledSession = commands.startAdjustColorSession();
			cancelledSession?.cancel();
			expect(batchUpdateElements).not.toHaveBeenCalled();
			expect(undo).not.toHaveBeenCalled();
			expect(disposedCount).toBe(1);

			// Preview updates via DocumentEvaluator only; apply() commits once to Yjs
			const session = commands.startAdjustColorSession();
			session?.preview(() => blue);
			expect(batchUpdateElements).not.toHaveBeenCalled();
			expect(invalidatedCount).toBe(1);

			const patch = registeredEvaluators.at(-1)?.evaluate(doc);
			const previewFill = (patch?.objects?.get(child.id)?.filters?.[0] ??
				null) as FillAppearance | null;
			expect(previewFill?.paramData.params.fill).toEqual({
				type: "solid",
				color: blue,
			});
			expect(patch?.volatileIds?.has(child.id)).toBe(true);

			session?.apply();
			expect(batchUpdateElements).toHaveBeenCalledTimes(1);
			const childUpdate = batchUpdateElements.mock.calls[0][0].find(
				(update) => update.elementId === child.id,
			);
			const fill = childUpdate?.updates.filters?.[0] as FillAppearance;
			expect(fill.paramData.params.fill).toEqual({
				type: "solid",
				color: blue,
			});

			// Deleted elements must not be resurrected by an open AdjustColorSession
			const sessionOnDeleted = commands.startAdjustColorSession();
			sessionOnDeleted?.preview(() => blue);
			const docWithoutChild = {
				...doc,
				objects: { [mesh.id]: mesh },
			};
			const deletedPatch = registeredEvaluators
				.at(-1)
				?.evaluate(docWithoutChild);
			expect(deletedPatch?.objects?.has(child.id) ?? false).toBe(false);
			sessionOnDeleted?.cancel();
		});

		it("should preserve child transform compensation when addPath runs inside a transformed editing-scope group", () => {
			const groupTransform = {
				...createIdentityTransform(),
				x: 100,
				y: 50,
				scaleX: 2,
				scaleY: 2,
			};
			const group: Group = {
				type: "group",
				id: "group-1",
				childIds: [],
				opacity: 1,
				blendMode: "normal",
				transform: groupTransform,
				filters: [],
			};
			const layer = createLayer("layer-1", [group.id]);
			const initialDoc: Document = {
				...createDefaultDocument("doc-scope"),
				...flatLayerList([layer]),
				objects: { [group.id]: group },
			};
			const stack = new DocumentEvaluatorStack(initialDoc);
			let currentLayerId = layer.id;
			const provider = new YjsProvider({
				callbacks: {
					onDocumentUpdate: (doc) => {
						stack.setAuthoringDocument(doc as Document);
					},
					onLayersUpdate: ({ layerNodes, layerTree }) => {
						stack.setAuthoringLayers(layerNodes, layerTree);
					},
					onObjectsChange: (delta) => {
						stack.applyAuthoringObjectsDelta(delta);
					},
					getCurrentLayerId: () => currentLayerId,
					setCurrentLayerId: (id) => {
						currentLayerId = id ?? layer.id;
					},
					interceptElementMutation: (id, updates) =>
						stack.interceptMutation(id, updates),
				},
			});
			provider.replaceDocument(initialDoc);

			// Add an active evaluator too so both 0-stage and N-stage paths are exercised
			stack.addEvaluator({
				evaluate: () => null,
			});

			const store = {
				currentLayerId: layer.id,
				selectedElementIds: [],
				editingScopeStack: [{ kind: "group", id: group.id }],
				animationMode: false,
				document: stack.getEvaluatedDocument(),
			} as unknown as RendererState;
			const spatial = new SpatialIndex(store);
			spatial.rebuildAllIndices();

			const commands = new PaplicoCommands({
				store,
				yjsProvider: provider,
				spatial,
				isReadonly: () => false,
				getAuthoringDocument: () => stack.getAuthoringDocument(),
				getPreOverrideDocument: () => stack.getPreOverrideDocument(),
			});

			const drawnPath: Path = {
				...createPath("drawn-1"),
				transform: {
					...createIdentityTransform(),
					x: 140,
					y: 90,
				},
			};
			commands.addPath(drawnPath);

			const persisted = extractDocumentFromYDoc(provider.ydoc);
			const savedPath = persisted.objects["drawn-1"];
			expect(savedPath).toBeDefined();
			expect((persisted.objects[group.id] as Group).childIds).toContain(
				"drawn-1",
			);
			// World (140, 90) under group translate (100, 50) + scale (2, 2) -> local (20, 20), scale (0.5, 0.5)
			expect(savedPath.transform.x).toBeCloseTo(20, 6);
			expect(savedPath.transform.y).toBeCloseTo(20, 6);
			expect(savedPath.transform.scaleX).toBeCloseTo(0.5, 6);
			expect(savedPath.transform.scaleY).toBeCloseTo(0.5, 6);
		});

		it("should duplicate from the authoring document without materializing virtual elements or uncommitted evaluator colors", () => {
			const red = toRGBColor({ r: 1, g: 0, b: 0, a: 1 });
			const blue = toRGBColor({ r: 0, g: 0, b: 1, a: 1 });
			const authoredPath: Path = {
				...createPath("p-auth"),
				filters: [
					{
						uid: "fill-1",
						processor: "fill",
						paramData: {
							version: "1",
							params: { fill: { type: "solid", color: red } },
						},
					} as FillAppearance,
				],
			};
			const virtualPath: Path = {
				...createPath("p-virtual"),
			};
			const evaluatedPath: Path = {
				...authoredPath,
				filters: [
					{
						uid: "fill-1",
						processor: "fill",
						paramData: {
							version: "1",
							params: { fill: { type: "solid", color: blue } },
						},
					} as FillAppearance,
				],
			};
			const authoringLayer = createLayer("layer-1", [authoredPath.id]);
			const evaluatedLayer = createLayer("layer-1", [
				authoredPath.id,
				virtualPath.id,
			]);
			const authoringDoc: Document = {
				...createDefaultDocument("doc-dup"),
				...flatLayerList([authoringLayer]),
				objects: { [authoredPath.id]: authoredPath },
			};
			const evaluatedDoc: Document = {
				...authoringDoc,
				...flatLayerList([evaluatedLayer]),
				objects: {
					[authoredPath.id]: evaluatedPath,
					[virtualPath.id]: virtualPath,
				},
			};

			let currentLayerId = "layer-1";
			const provider = new YjsProvider({
				callbacks: {
					onDocumentUpdate: () => {},
					onLayersUpdate: () => {},
					getCurrentLayerId: () => currentLayerId,
					setCurrentLayerId: (id) => {
						currentLayerId = id ?? "layer-1";
					},
				},
			});
			provider.replaceDocument(authoringDoc);

			const store = {
				currentLayerId: "layer-1",
				selectedElementIds: [authoredPath.id, virtualPath.id],
				editingScopeStack: [],
				animationMode: false,
				document: evaluatedDoc,
			} as unknown as RendererState;
			const spatial = new SpatialIndex(store);
			spatial.rebuildAllIndices();

			const commands = new PaplicoCommands({
				store,
				yjsProvider: provider,
				spatial,
				isReadonly: () => false,
				getAuthoringDocument: () => authoringDoc,
			});

			commands.duplicateElements();

			const persisted = extractDocumentFromYDoc(provider.ydoc);
			const allIds = Object.keys(persisted.objects);
			expect(allIds).toHaveLength(2);
			const clonedId = allIds.find((id) => id !== authoredPath.id)!;
			const clonedFill = persisted.objects[clonedId]?.filters?.[0] as
				| FillAppearance
				| undefined;
			expect(clonedFill?.paramData.params.fill).toEqual({
				type: "solid",
				color: red,
			});

			// Grouping one real element + one virtual element must not create a dangling childId in Y.Doc
			expect(
				provider.groupElements("layer-1", [authoredPath.id, virtualPath.id]),
			).toBeNull();
		});
	});
});

/** Stroke appearance the user has already customized beyond its color. */
describe("PaplicoCommands.replaceEmbeddedFile", () => {
	const linkedFile = {
		uid: "file-old",
		type: "linked" as const,
		name: "ref.png",
		mimeType: "image/png",
		hash: "hash-old",
		bin: new Uint8Array([1, 2, 3]),
		sourcePath: "img/ref.png",
	};
	const replacement = {
		...linkedFile,
		uid: "file-new",
		hash: "hash-new",
		bin: new Uint8Array([4, 5, 6]),
	};

	function createImageCommands() {
		const context = createProviderCommands();
		context.commands.addEmbeddedFile(linkedFile);
		context.provider.addElement("layer", {
			id: "image",
			type: "image",
			resourceUid: "file-old",
			x: 0,
			y: 0,
			width: 100,
			height: 50,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as ImageObject);
		context.provider.undoManager.stopCapturing();
		context.sync();
		return context;
	}

	it("should point the image at the replacement at the size it was placed at", () => {
		const { store, commands, sync } = createImageCommands();

		commands.replaceEmbeddedFile("file-old", replacement);
		sync();

		expect(store.document.objects.image).toMatchObject({
			resourceUid: "file-new",
			width: 100,
			height: 50,
		});
	});

	it("should move the link to the source over to the replacement", () => {
		const { store, commands } = createImageCommands();

		commands.replaceEmbeddedFile("file-old", replacement);

		expect(
			Object.fromEntries(
				Object.values(store.document.resources).map((r) => [
					r.uid,
					r.type === "linked" ? r.sourcePath : undefined,
				]),
			),
		).toEqual({ "file-old": undefined, "file-new": "img/ref.png" });
	});

	it("should only hand its link to the file when the replacement holds the same bytes", () => {
		const { store, commands } = createImageCommands();

		commands.replaceEmbeddedFile("file-old", {
			...linkedFile,
			uid: "file-same",
			sourcePath: "other/ref.png",
		});

		expect(
			Object.values(store.document.resources).map((r) => [
				r.uid,
				r.type === "linked" ? r.sourcePath : undefined,
			]),
		).toEqual([["file-old", "other/ref.png"]]);
	});

	it("should put the image back on the former file and restore its sourcePath link on undo and redo", () => {
		const { store, commands } = createImageCommands();
		commands.replaceEmbeddedFile("file-old", replacement);

		commands.undo();

		expect(store.document.objects.image).toMatchObject({
			resourceUid: "file-old",
		});
		expect(store.document.resources["file-old"]).toMatchObject({
			type: "linked",
			sourcePath: "img/ref.png",
		});
		expect(store.document.resources["file-new"]).toMatchObject({
			type: "file",
		});

		commands.redo();

		expect(store.document.objects.image).toMatchObject({
			resourceUid: "file-new",
		});
		expect(store.document.resources["file-old"]).toMatchObject({
			type: "file",
		});
		expect(store.document.resources["file-new"]).toMatchObject({
			type: "linked",
			sourcePath: "img/ref.png",
		});
	});

	it("should unlink a linked file when replaced with an embedded file holding the same bytes", () => {
		const { store, commands } = createImageCommands();

		commands.replaceResource("file-old", {
			uid: "file-old",
			type: "file",
			name: linkedFile.name,
			mimeType: linkedFile.mimeType,
			hash: linkedFile.hash,
			bin: linkedFile.bin,
		});

		expect(store.document.resources["file-old"]).toMatchObject({
			type: "file",
		});
		expect("sourcePath" in store.document.resources["file-old"]!).toBe(false);
	});

	it("should resolve replaceResource targets from authoringDocument when store.document is evaluator-patched", () => {
		const context = createImageCommands();
		const authoringDoc = structuredClone(context.store.document);
		(context.store.document.objects.image as ImageObject).resourceUid =
			"evaluator-override-uid";
		const commandsWithAuthoring = new PaplicoCommands({
			store: context.store,
			yjsProvider: context.provider,
			spatial: indexOf(context.store),
			isReadonly: () => false,
			getAuthoringDocument: () => authoringDoc,
		});

		commandsWithAuthoring.replaceResource("file-old", replacement);
		context.sync();

		expect(context.store.document.objects.image).toMatchObject({
			resourceUid: "file-new",
		});
	});

	it("should preserve Object.prototype-named external resource UIDs and emit a single Yjs transaction on pasteElements", () => {
		const context = createProviderCommands();
		let yjsUpdates = 0;
		context.provider.ydoc.on("update", () => {
			yjsUpdates++;
		});
		const protoUid: string = "toString";
		const pastedImage: ImageObject = {
			id: "img-proto",
			type: "image",
			resourceUid: protoUid,
			x: 0,
			y: 0,
			width: 40,
			height: 40,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const pastedIds = context.commands.pasteElements([pastedImage], {
			externalResources: [
				{
					uid: protoUid,
					type: "external",
					name: "proto.mp4",
					providerId: "polka:video",
					data: { clip: 1 },
				},
			],
		});
		context.sync();

		expect(yjsUpdates).toBe(1);
		const pasted = context.store.document.objects[pastedIds[0]!] as ImageObject;
		expect(pasted.resourceUid).toBe("toString");
		expect(context.store.document.resources[protoUid]).toMatchObject({
			uid: "toString",
			type: "external",
			providerId: "polka:video",
		});
	});

	it("should replace an external resource and restore the former resource on undo via replaceResource", () => {
		const context = createProviderCommands();
		context.commands.addResource({
			uid: "ext-1",
			type: "external",
			name: "clip-1.mp4",
			providerId: "polka:video",
			data: { clipId: "c1" },
		});
		context.provider.addElement("layer", {
			id: "ext-image",
			type: "image",
			resourceUid: "ext-1",
			x: 0,
			y: 0,
			width: 120,
			height: 80,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as ImageObject);
		context.provider.undoManager.stopCapturing();
		context.sync();

		context.commands.replaceResource("ext-1", {
			uid: "ext-2",
			type: "external",
			name: "clip-2.mp4",
			providerId: "polka:video",
			data: { clipId: "c2" },
		});
		context.sync();

		expect(context.store.document.objects["ext-image"]).toMatchObject({
			resourceUid: "ext-2",
		});

		context.commands.undo();
		context.sync();

		expect(context.store.document.objects["ext-image"]).toMatchObject({
			resourceUid: "ext-1",
		});
	});
});

describe("PaplicoCommands.removeUnusedFiles", () => {
	const shownFile = {
		uid: "file-shown",
		type: "file" as const,
		name: "shown.png",
		mimeType: "image/png",
		hash: "hash-shown",
		bin: new Uint8Array([1, 2, 3]),
	};
	const unusedFile = {
		uid: "file-unused",
		type: "linked" as const,
		name: "unused.png",
		mimeType: "image/png",
		hash: "hash-unused",
		bin: new Uint8Array([4, 5, 6]),
		sourcePath: "img/unused.png",
	};

	function createCommandsWithFiles(
		files: Array<typeof shownFile | typeof unusedFile>,
	) {
		const context = createProviderCommands();
		for (const file of files) context.commands.addEmbeddedFile(file);
		context.provider.addElement("layer", {
			id: "image",
			type: "image",
			resourceUid: "file-shown",
			x: 0,
			y: 0,
			width: 100,
			height: 50,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as ImageObject);
		context.sync();
		return context;
	}

	it("should remove the files nothing uses and keep the ones an image shows", () => {
		const { store, commands } = createCommandsWithFiles([
			shownFile,
			unusedFile,
		]);

		const removedCount = commands.removeUnusedFiles();

		const uids = Object.keys(store.document.resources);
		expect(removedCount).toBe(1);
		expect(uids).toContain("file-shown");
		expect(uids).not.toContain("file-unused");
	});

	it("should keep the built-in textures nothing uses yet", () => {
		const { store, commands } = createCommandsWithFiles([
			shownFile,
			{
				...shownFile,
				uid: BUILTIN_PAPER_IDS.finePaper,
				hash: "hash-paper",
			},
		]);

		commands.removeUnusedFiles();

		expect(Object.keys(store.document.resources)).toContain(
			BUILTIN_PAPER_IDS.finePaper,
		);
	});

	it("should clear the undo history", () => {
		const { commands, provider } = createCommandsWithFiles([
			shownFile,
			unusedFile,
		]);

		commands.removeUnusedFiles();

		expect(provider.canUndo()).toBe(false);
	});

	it("should keep the undo history when every file is in use", () => {
		const { commands, provider } = createCommandsWithFiles([shownFile]);

		commands.removeUnusedFiles();

		expect(provider.canUndo()).toBe(true);
	});
});

function solidFillAppearance(uid: string): FillAppearance {
	return {
		uid,
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: { type: "solid", color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }) },
			},
		},
	};
}

/** Commands with one path selected, carrying `filters`, on an unlocked layer. */
function createSelectedPathCommands(filters: Filter[]) {
	const path = createPath("path-1");
	path.filters = filters;
	const layer = createLayer("layer-1", [path.id]);
	const updateElement = vi.fn();

	const commands = new PaplicoCommands({
		store: {
			currentLayerId: layer.id,
			selectedElementIds: [path.id],
			editingScopeStack: [],
			document: { ...flatLayerList([layer]), objects: { [path.id]: path } },
		} as unknown as RendererState,
		yjsProvider: {
			updateElement,
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			isElementLocked: () => false,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});
	return { commands, updateElement };
}

function existingStrokeAppearance(): StrokeAppearance {
	return {
		uid: "app-stroke",
		processor: "stroke",
		opacity: 0.3,
		blendMode: "multiply",
		subFilters: [
			{
				uid: "sub-blur",
				processor: "blur",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: {} },
			},
		],
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: toRGBColor({ r: 0, g: 0, b: 0, a: 1 }),
				},
				brushSettings: createDefaultBrushSettings(),
			},
		},
	};
}

describe("cut/copy of axis-bound texts", () => {
	const createBoundText = (
		id: string,
		pathObjectId: string,
		next?: string,
	): AnyArtObject =>
		({
			type: "text",
			id,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			x: 0,
			y: 0,
			content: { paragraphs: [{ runs: [{ text: "hi", style: {} }] }] },
			defaultStyle: {},
			layout: {},
			axisBinding: {
				mode: "onPath",
				pathObjectId,
			},
			flow: next ? { nextTextElementId: next } : undefined,
		}) as unknown as AnyArtObject;

	const createCutHarness = (
		objects: Record<string, AnyArtObject>,
		selectedIds: string[],
	) => {
		const layer = createLayer("layer-1", Object.keys(objects));
		const deleteElements = vi.fn();
		const updateElement = vi.fn();
		const onClipboardWriteFailed = vi.fn();

		const store = {
			currentLayerId: layer.id,
			selectedElementIds: [...selectedIds],
			editingScopeStack: [],
			document: { ...flatLayerList([layer]), objects },
		} as unknown as RendererState;

		const commands = new PaplicoCommands({
			store,
			yjsProvider: {
				deleteElements,
				updateElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				isElementLocked: () => false,
				getAncestorTransform: () => null,
				getChildrenMatrix: () => null,
				findArtboardOfElement: () => null,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
			onClipboardWriteFailed,
		});

		return {
			commands,
			deleteElements,
			onClipboardWriteFailed,
			layerId: layer.id,
		};
	};

	it("cut deletes nothing and reports the error when the clipboard write fails", async () => {
		const error = new Error("write denied");
		vi.spyOn(navigator.clipboard, "write").mockRejectedValueOnce(error);
		const { commands, deleteElements, onClipboardWriteFailed } =
			createCutHarness({ pA: createPath("pA") }, ["pA"]);

		await commands.cutSelectedToClipboard();

		expect(deleteElements).not.toHaveBeenCalled();
		expect(onClipboardWriteFailed.mock.calls[0][0]).toBe(error);
	});

	it("cut deletes chain texts together with their exclusively-bound axis paths", async () => {
		const pA = createPath("pA");
		const pB = createPath("pB");
		const tA = createBoundText("tA", "pA", "tB");
		const tB = createBoundText("tB", "pB");
		const { commands, deleteElements, layerId } = createCutHarness(
			{ pA, pB, tA, tB },
			["tA", "tB"],
		);

		await commands.cutSelectedToClipboard();

		expect(deleteElements).toHaveBeenCalledTimes(1);
		const byLayer = deleteElements.mock.calls[0][0] as Record<string, string[]>;
		expect([...byLayer[layerId]].sort()).toEqual(["pA", "pB", "tA", "tB"]);
	});

	it("cut keeps an axis path still bound by a surviving text", async () => {
		const pShared = createPath("pShared");
		const tA = createBoundText("tA", "pShared");
		const tOther = createBoundText("tOther", "pShared");
		const { commands, deleteElements, layerId } = createCutHarness(
			{ pShared, tA, tOther },
			["tA"],
		);

		await commands.cutSelectedToClipboard();

		const byLayer = deleteElements.mock.calls[0][0] as Record<string, string[]>;
		expect(byLayer[layerId]).toEqual(["tA"]);
	});

	it("duplicate carries the axis path and rebinds the clone to it", () => {
		const pA = createPath("pA");
		const tA = createBoundText("tA", "pA");
		const layer = createLayer("layer-1", ["pA", "tA"]);
		const { commands, addElement } = createCommands(
			layer,
			{ pA, tA } as Record<string, ReturnType<typeof createPath>>,
			["tA"],
		);

		commands.duplicateElements();

		const added = addElement.mock.calls.map((c) => c[1] as AnyArtObject);
		const addedText = added.find((el) => el.type === "text") as TextElement;
		const addedPath = added.find((el) => el.type === "path");
		expect(addedPath).toBeDefined();
		expect(addedPath!.id).not.toBe("pA");
		expect(addedText.axisBinding?.pathObjectId).toBe(addedPath!.id);
	});
});

describe("flow-aware cut of chain members", () => {
	const regionLayout = {
		boxWidth: 40,
		boxHeight: 30,
		wordWrap: true,
		overflow: "hidden",
	} as const;

	const createFlowHarness = (
		objects: Record<string, TextElement>,
		selectedIds: string[],
	) => {
		const renderer = new TextRenderer(
			new TextLayoutEngine(createMockFontManager()),
		);
		renderer.setDocumentResolver({
			getElementById: (id) => objects[id] ?? null,
			getWorldSegments: () => null,
			getGeometryRevision: () => 0,
			findFlowSource: (textId) =>
				Object.values(objects).find(
					(el) => el.flow?.nextTextElementId === textId,
				) ?? null,
		});

		const layer = createLayer("layer-1", Object.keys(objects));
		const deleteElements = vi.fn();
		const updateElement = vi.fn();

		const store = {
			currentLayerId: layer.id,
			selectedElementIds: [...selectedIds],
			editingScopeStack: [],
			document: { ...flatLayerList([layer]), objects },
		} as unknown as RendererState;

		const commands = new PaplicoCommands({
			store,
			yjsProvider: {
				deleteElements,
				updateElement,
				transact: vi.fn((fn: () => void) => fn()),
				isAnimationUndoMode: vi.fn(() => false),
			} as unknown as YjsProvider,
			spatial: {
				isElementLocked: () => false,
				getAncestorTransform: () => null,
				getChildrenMatrix: () => null,
				findArtboardOfElement: () => null,
			} as unknown as SpatialIndex,
			isReadonly: () => false,
			getTextRenderer: () => renderer,
		});

		return { commands, deleteElements, updateElement, layerId: layer.id };
	};

	it("cutting the tail takes its flowed-in text along", async () => {
		// 8 chars at 10px in a 40px-wide single-line region: 4 stay on the
		// head, 4 flow into the tail
		const head = createTestTextElement("aaaaaaaa", {
			id: "head",
			layout: regionLayout,
			flow: { nextTextElementId: "tail" },
		});
		const tail = createTestTextElement("", {
			id: "tail",
			y: -100,
			layout: regionLayout,
		});
		const { commands, deleteElements, updateElement, layerId } =
			createFlowHarness({ head, tail }, ["tail"]);

		await commands.cutSelectedToClipboard();

		const truncation = updateElement.mock.calls.find((c) => c[1] === "head");
		const content = truncation?.[2].content as TextElement["content"];
		expect(content.paragraphs[0].runs[0].text).toBe("aaaa");
		expect(deleteElements.mock.calls[0][0][layerId]).toEqual(["tail"]);
	});

	it("cutting a middle region splices the flow and keeps the content", async () => {
		const a = createTestTextElement("aaaaaaaa", {
			id: "a",
			layout: regionLayout,
			flow: { nextTextElementId: "b" },
		});
		const b = createTestTextElement("", {
			id: "b",
			layout: regionLayout,
			flow: { nextTextElementId: "c" },
		});
		const c = createTestTextElement("", { id: "c", layout: regionLayout });
		const { commands, updateElement } = createFlowHarness({ a, b, c }, ["b"]);

		await commands.cutSelectedToClipboard();

		const spliced = updateElement.mock.calls.find((call) => call[1] === "a");
		expect(spliced?.[2].flow).toEqual({ nextTextElementId: "c" });
		// No content truncation for a middle cut
		expect(
			updateElement.mock.calls.some((call) => call[2].content != null),
		).toBe(false);
	});
});

describe("undo/redo routing", () => {
	function makeCommands(
		session: {
			undo: () => boolean;
			redo: () => boolean;
			stopCapture: () => void;
			beginUndoGroup: () => void;
			endUndoGroup: () => void;
		} | null,
	) {
		const providerUndo = vi.fn();
		const providerRedo = vi.fn();
		const commands = new PaplicoCommands({
			store: {
				document: { ...flatLayerList([]), objects: {} },
			} as unknown as RendererState,
			yjsProvider: {
				undo: providerUndo,
				redo: providerRedo,
			} as unknown as YjsProvider,
			spatial: {} as unknown as SpatialIndex,
			isReadonly: () => false,
			getSessionHistory: () => session,
		});
		return { commands, providerUndo, providerRedo };
	}

	it("should undo the document when no editing session is open", () => {
		const { commands, providerUndo } = makeCommands(null);

		commands.undo();

		expect(providerUndo).toHaveBeenCalledTimes(1);
	});

	it("should undo the session, not the document, while one is open", () => {
		// A session's edits carry an origin the main UndoManager does not track,
		// so sending undo to the document would skip past them and revert an
		// unrelated earlier edit instead.
		const session = {
			undo: vi.fn(() => true),
			redo: vi.fn(() => true),
			stopCapture: vi.fn(),
			beginUndoGroup: vi.fn(),
			endUndoGroup: vi.fn(),
		};
		const { commands, providerUndo } = makeCommands(session);

		commands.undo();

		expect(session.undo).toHaveBeenCalledTimes(1);
		expect(providerUndo).not.toHaveBeenCalled();
	});

	it("should redo the session, not the document, while one is open", () => {
		const session = {
			undo: vi.fn(() => true),
			redo: vi.fn(() => true),
			stopCapture: vi.fn(),
			beginUndoGroup: vi.fn(),
			endUndoGroup: vi.fn(),
		};
		const { commands, providerRedo } = makeCommands(session);

		commands.redo();

		expect(session.redo).toHaveBeenCalledTimes(1);
		expect(providerRedo).not.toHaveBeenCalled();
	});
});

describe("undo groups", () => {
	it("should close a group in the session history it opened in after the session ended", () => {
		const session = {
			undo: vi.fn(() => true),
			redo: vi.fn(() => true),
			stopCapture: vi.fn(),
			beginUndoGroup: vi.fn(),
			endUndoGroup: vi.fn(),
		};
		let openSession: typeof session | null = session;
		const { commands, provider } = makeGroupCommands(() => openSession);

		commands.beginUndoGroup();
		openSession = null;
		commands.endUndoGroup();

		expect(session.beginUndoGroup).toHaveBeenCalledOnce();
		expect(session.endUndoGroup).toHaveBeenCalledOnce();
		expect(provider.endUndoGroup).not.toHaveBeenCalled();
	});

	it("should close the open group before opening another", () => {
		const { commands, provider } = makeGroupCommands(() => null);

		commands.beginUndoGroup();
		commands.beginUndoGroup();

		expect(provider.endUndoGroup).toHaveBeenCalledOnce();
		expect(provider.beginUndoGroup).toHaveBeenCalledTimes(2);
	});

	it("should do nothing when no group is open", () => {
		const { commands, provider } = makeGroupCommands(() => null);

		commands.endUndoGroup();

		expect(provider.endUndoGroup).not.toHaveBeenCalled();
	});

	function makeGroupCommands(
		getSessionHistory: ConstructorParameters<
			typeof PaplicoCommands
		>[0]["getSessionHistory"],
	) {
		const provider = { beginUndoGroup: vi.fn(), endUndoGroup: vi.fn() };
		const commands = new PaplicoCommands({
			store: {
				document: { ...flatLayerList([]), objects: {} },
			} as unknown as RendererState,
			yjsProvider: provider as unknown as YjsProvider,
			spatial: {} as unknown as SpatialIndex,
			isReadonly: () => false,
			getSessionHistory,
		});
		return { commands, provider };
	}
});

describe("deleteSelectedGradientStop", () => {
	it("deletes a linear-gradient stop at the selected index", () => {
		const filter = createLinearGradientFilter([
			{
				offset: 0,
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
				midpoint: 0.5,
			},
			{
				offset: 0.5,
				color: toRGBColor({ r: 0, g: 1, b: 0, a: 1 }),
				midpoint: 0.5,
			},
			{
				offset: 1,
				color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }),
				midpoint: 0.5,
			},
		]);
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: null,
			gradientSelectedStopIndex: 1,
		} as ToolSettings);

		const result = commands.deleteSelectedGradientStop();

		expect(result).toBe(true);
		expect(updateElement).toHaveBeenCalledTimes(1);
		const [, , patch] = updateElement.mock.calls[0];
		const updatedFilter = (patch as { filters: FillAppearance[] }).filters[0];
		const updatedFill = updatedFilter.paramData.params.fill as LinearGradient;
		expect(updatedFill.stops.map((s) => s.offset)).toEqual([0, 1]);
	});

	it("refuses to delete a linear-gradient stop when only two remain", () => {
		const filter = createLinearGradientFilter([
			{
				offset: 0,
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
				midpoint: 0.5,
			},
			{
				offset: 1,
				color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }),
				midpoint: 0.5,
			},
		]);
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: null,
			gradientSelectedStopIndex: 0,
		} as ToolSettings);

		const result = commands.deleteSelectedGradientStop();

		expect(result).toBe(false);
		expect(updateElement).not.toHaveBeenCalled();
	});

	it("refuses to delete when no gradient stop is selected", () => {
		const filter = createLinearGradientFilter([
			{
				offset: 0,
				color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
				midpoint: 0.5,
			},
			{
				offset: 0.5,
				color: toRGBColor({ r: 0, g: 1, b: 0, a: 1 }),
				midpoint: 0.5,
			},
			{
				offset: 1,
				color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }),
				midpoint: 0.5,
			},
		]);
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: null,
			gradientSelectedStopIndex: null,
		} as ToolSettings);

		const result = commands.deleteSelectedGradientStop();

		expect(result).toBe(false);
		expect(updateElement).not.toHaveBeenCalled();
	});

	it("deletes a radial-gradient stop at the selected index", () => {
		const filter: FillAppearance = {
			uid: "fill-app",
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
						stops: [
							{
								offset: 0,
								color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
								midpoint: 0.5,
							},
							{
								offset: 0.5,
								color: toRGBColor({ r: 0, g: 1, b: 0, a: 1 }),
								midpoint: 0.5,
							},
							{
								offset: 1,
								color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }),
								midpoint: 0.5,
							},
						],
					} satisfies RadialGradient,
				},
			},
		};
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: null,
			gradientSelectedStopIndex: 1,
		} as ToolSettings);

		const result = commands.deleteSelectedGradientStop();

		expect(result).toBe(true);
		const [, , patch] = updateElement.mock.calls[0];
		const updatedFilter = (patch as { filters: FillAppearance[] }).filters[0];
		const updatedFill = updatedFilter.paramData.params.fill as RadialGradient;
		expect(updatedFill.stops.map((s) => s.offset)).toEqual([0, 1]);
	});

	it("refuses to delete an implicit mesh-gradient vertex", () => {
		const fill = {
			type: "mesh",
			vertices: [
				{
					x: 0,
					y: 0,
					color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }),
					colorMode: "explicit",
					handles: {},
				},
				{
					x: 1,
					y: 0,
					color: toRGBColor({ r: 0, g: 1, b: 0, a: 1 }),
					colorMode: "explicit",
					handles: {},
				},
				{
					x: 1,
					y: 1,
					color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }),
					colorMode: "explicit",
					handles: {},
				},
				{
					x: 0,
					y: 1,
					color: toRGBColor({ r: 1, g: 1, b: 1, a: 1 }),
					colorMode: "explicit",
					handles: {},
				},
				{
					x: 0.5,
					y: 0,
					color: toRGBColor({ r: 0.5, g: 0.5, b: 0, a: 1 }),
					colorMode: "derived",
					colorSource: { kind: "edge", edgeVerts: [0, 1], t: 0.5 },
					positionSource: { edgeVerts: [0, 1], t: 0.5 },
					meshSource: { edgeVerts: [0, 1], t: 0.5 },
					handles: {},
				},
			],
			faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
		} satisfies MeshGradient;
		const filter: FillAppearance = {
			uid: "fill-app",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: { fill } },
		};
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: "mesh-vertex:4",
			gradientSelectedStopIndex: null,
		} as ToolSettings);

		expect(commands.deleteSelectedGradientStop()).toBe(false);
		expect(updateElement).not.toHaveBeenCalled();
	});

	it("deletes an added mesh-gradient stop even when a later subdivision exists", () => {
		const color = toRGBColor({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
		const fill = {
			type: "mesh",
			vertices: [
				{ x: 0, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 1, color, colorMode: "explicit", handles: {} },
				{ x: 0, y: 1, color, colorMode: "explicit", handles: {} },
				{
					x: 0.5,
					y: 0.5,
					color,
					colorMode: "explicit",
					handles: {},
					subdivisionId: 1,
					subdivisionSource: {
						id: 1,
						vertexCount: 4,
						faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
					},
				},
				{
					x: 0.5,
					y: 0,
					color,
					colorMode: "derived",
					handles: {},
					splitLineId: 1,
					subdivisionId: 2,
				},
				{
					x: 1,
					y: 0.5,
					color,
					colorMode: "derived",
					handles: {},
					splitLineId: 2,
				},
				{
					x: 0.5,
					y: 1,
					color,
					colorMode: "derived",
					handles: {},
					splitLineId: 1,
				},
				{
					x: 0,
					y: 0.5,
					color,
					colorMode: "derived",
					handles: {},
					splitLineId: 2,
				},
			],
			faces: [
				{ type: "quad", verts: [0, 5, 4, 8] },
				{ type: "quad", verts: [5, 1, 6, 4] },
				{ type: "quad", verts: [4, 6, 2, 7] },
				{ type: "quad", verts: [8, 4, 7, 3] },
			],
		} satisfies MeshGradient;
		const filter: FillAppearance = {
			uid: "fill-app",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: { fill } },
		};
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: "mesh-vertex:4",
			gradientSelectedStopIndex: null,
		} as ToolSettings);

		expect(commands.deleteSelectedGradientStop()).toBe(true);
		expect(updateElement).toHaveBeenCalledOnce();
		const [, , patch] = updateElement.mock.calls[0];
		const updatedFilter = (patch as { filters: FillAppearance[] }).filters[0];
		const updatedFill = updatedFilter.paramData.params.fill as MeshGradient;
		expect(
			updatedFill.vertices.filter((vertex) => vertex.colorMode === "explicit"),
		).toHaveLength(4);
		expect(updatedFill.faces.length).toBeGreaterThan(0);
	});

	it("deletes the whole split line when deleting a derived mesh vertex", () => {
		const color = toRGBColor({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
		const fill = {
			type: "mesh",
			vertices: [
				{ x: 0, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 1, color, colorMode: "explicit", handles: {} },
				{ x: 0, y: 1, color, colorMode: "explicit", handles: {} },
				// One inserted cut: a derived vertex on the bottom edge and its
				// sibling on the top edge, sharing the split line.
				{
					x: 0.5,
					y: 0,
					color,
					colorMode: "derived",
					positionSource: { edgeVerts: [0, 1], t: 0.5 },
					handles: {},
					splitLineId: 1,
					subdivisionId: 1,
				},
				{
					x: 0.5,
					y: 1,
					color,
					colorMode: "derived",
					positionSource: { edgeVerts: [3, 2], t: 0.5 },
					handles: {},
					splitLineId: 1,
					subdivisionId: 1,
				},
			],
			faces: [
				{ type: "quad", verts: [0, 4, 5, 3] },
				{ type: "quad", verts: [4, 1, 2, 5] },
			],
		} satisfies MeshGradient;
		const filter: FillAppearance = {
			uid: "fill-app",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: { fill } },
		};
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: "mesh-vertex:4",
			gradientSelectedStopIndex: null,
		} as ToolSettings);

		expect(commands.deleteSelectedGradientStop()).toBe(true);
		const [, , patch] = updateElement.mock.calls[0];
		const updatedFilter = (patch as { filters: FillAppearance[] }).filters[0];
		const updatedFill = updatedFilter.paramData.params.fill as MeshGradient;
		// Both line vertices go, and the two faces merge back into one quad.
		expect(updatedFill.vertices).toHaveLength(4);
		expect(updatedFill.faces).toHaveLength(1);
		expect(updatedFill.faces[0].type).toBe("quad");
	});

	it("returns a color-promoted mesh-gradient vertex to derived instead of removing it", () => {
		const color = toRGBColor({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
		const fill = {
			type: "mesh",
			vertices: [
				{ x: 0, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 0, color, colorMode: "explicit", handles: {} },
				{ x: 1, y: 1, color, colorMode: "explicit", handles: {} },
				{ x: 0, y: 1, color, colorMode: "explicit", handles: {} },
				// Cut on the bottom edge, then given a color of its own.
				{
					x: 0.5,
					y: 0,
					color,
					colorMode: "explicit",
					handles: {},
					subdivisionId: 1,
				},
				{
					x: 0.5,
					y: 1,
					color,
					colorMode: "derived",
					handles: {},
					splitLineId: 1,
				},
			],
			faces: [
				{ type: "quad", verts: [0, 4, 5, 3] },
				{ type: "quad", verts: [4, 1, 2, 5] },
			],
		} satisfies MeshGradient;
		const filter: FillAppearance = {
			uid: "fill-app",
			processor: "fill",
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params: { fill } },
		};
		const { commands, updateElement } = createFilterCommands(filter, {
			gradientSelectedStopId: "mesh-vertex:4",
			gradientSelectedStopIndex: null,
		} as ToolSettings);

		expect(commands.deleteSelectedGradientStop()).toBe(true);
		const [, , patch] = updateElement.mock.calls[0];
		const updatedFilter = (patch as { filters: FillAppearance[] }).filters[0];
		const updatedFill = updatedFilter.paramData.params.fill as MeshGradient;
		// The vertex stays, bound to the bottom edge again.
		expect(updatedFill.vertices).toHaveLength(6);
		expect(updatedFill.faces).toHaveLength(2);
		expect(updatedFill.vertices[4].colorMode).toBe("derived");
		expect(updatedFill.vertices[4].positionSource?.edgeVerts).toEqual([0, 1]);
	});

	it("deletes the stop from the fill the gradient tool targets", () => {
		const first = createLinearGradientFilter(createThreeStops());
		const second = {
			...createLinearGradientFilter(createThreeStops()),
			uid: "fill-app-2",
		};
		const { commands, updateElement } = createFilterCommands([first, second], {
			gradientTargetFillUid: "fill-app-2",
			gradientSelectedStopId: null,
			gradientSelectedStopIndex: 1,
		} as ToolSettings);

		expect(commands.deleteSelectedGradientStop()).toBe(true);
		const [, , patch] = updateElement.mock.calls[0];
		const [updatedFirst, updatedSecond] = (
			patch as { filters: FillAppearance[] }
		).filters;
		expect(updatedFirst).toEqual(first);
		const updatedFill = updatedSecond.paramData.params.fill as LinearGradient;
		expect(updatedFill.stops.map((s) => s.offset)).toEqual([0, 1]);
	});
});

describe("updateGradientTargetFill", () => {
	it("should write the fill to the appearance the gradient tool targets", () => {
		const first = createLinearGradientFilter(createThreeStops());
		const second = {
			...createLinearGradientFilter(createThreeStops()),
			uid: "fill-app-2",
			opacity: 0.5,
		};
		const { commands, updateElement } = createFilterCommands([first, second], {
			gradientTargetFillUid: "fill-app-2",
		} as ToolSettings);
		const nextFill: LinearGradient = {
			...(second.paramData.params.fill as LinearGradient),
			x1: 0.25,
		};

		commands.updateGradientTargetFill(nextFill);

		const [, , patch] = updateElement.mock.calls[0];
		const [updatedFirst, updatedSecond] = (
			patch as { filters: FillAppearance[] }
		).filters;
		expect(updatedFirst).toEqual(first);
		expect(updatedSecond.paramData.params.fill).toEqual(nextFill);
		expect(updatedSecond.opacity).toBe(0.5);
	});

	it("should write to the first gradient fill when no fill carries the target uid", () => {
		const solid: FillAppearance = {
			...createLinearGradientFilter(createThreeStops()),
			uid: "solid-app",
			paramData: {
				version: "1",
				params: {
					fill: {
						type: "solid",
						color: toRGBColor({ r: 1, g: 1, b: 1, a: 1 }),
					},
				},
			},
		};
		const gradient = createLinearGradientFilter(createThreeStops());
		const { commands, updateElement } = createFilterCommands(
			[solid, gradient],
			{ gradientTargetFillUid: "gone" } as ToolSettings,
		);
		const nextFill: LinearGradient = {
			...(gradient.paramData.params.fill as LinearGradient),
			x1: 0.25,
		};

		commands.updateGradientTargetFill(nextFill);

		const [, , patch] = updateElement.mock.calls[0];
		const [updatedSolid, updatedGradient] = (
			patch as { filters: FillAppearance[] }
		).filters;
		expect(updatedSolid).toEqual(solid);
		expect(updatedGradient.paramData.params.fill).toEqual(nextFill);
	});
});

describe("appearance presets", () => {
	const content: Filter = {
		uid: "content-1",
		processor: "content",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
	const stroke: Filter = {
		uid: "stroke-1",
		processor: "stroke",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
	const blur: Filter = {
		uid: "blur-1",
		processor: "blur",
		opacity: 0.5,
		blendMode: "normal",
		paramData: { version: "1", params: { radius: 3 } },
	};

	describe("createAppearancePresetFromElement", () => {
		it("should capture non-content filters and replace them with one ref in the element", () => {
			const { commands, setAppearancePreset, batchUpdateElements } =
				createPresetCommands({ "path-1": [content, stroke, blur] });

			const uid = commands.createAppearancePresetFromElement("path-1", "Soft");

			const preset = setAppearancePreset.mock.calls[0]![0];
			expect(preset.uid).toBe(uid);
			expect(preset.name).toBe("Soft");
			expect(preset.filters.map((f) => f.processor)).toEqual([
				"stroke",
				"blur",
			]);
			expect(preset.filters[0]?.uid).not.toBe("stroke-1");

			const filters =
				batchUpdateElements.mock.calls[0]![0][0]!.updates.filters!;
			expect(filters).toHaveLength(2);
			expect(filters[0]).toBe(content);
			expect(filters[1]).toMatchObject({ type: "preset", presetUid: uid });
		});

		it("should return null and write nothing when the element only has content", () => {
			const { commands, setAppearancePreset } = createPresetCommands({
				"path-1": [content],
			});

			expect(commands.createAppearancePresetFromElement("path-1", "x")).toBe(
				null,
			);
			expect(setAppearancePreset).not.toHaveBeenCalled();
		});
	});

	describe("insertAppearancePresetRefToSelectedElements", () => {
		it("should append a ref when no index is given and insert at the index otherwise", () => {
			const { commands, batchUpdateElements } = createPresetCommands(
				{ "path-1": [content, blur] },
				[{ uid: "ap-1", name: "Soft", filters: [stroke] }],
			);

			commands.insertAppearancePresetRefToSelectedElements("ap-1");
			commands.insertAppearancePresetRefToSelectedElements("ap-1", 1);

			const appended =
				batchUpdateElements.mock.calls[0]![0][0]!.updates.filters!;
			expect(appended.map((e) => ("type" in e ? e.type : e.processor))).toEqual(
				["content", "blur", "preset"],
			);
			const inserted =
				batchUpdateElements.mock.calls[1]![0][0]!.updates.filters!;
			expect(inserted.map((e) => ("type" in e ? e.type : e.processor))).toEqual(
				["content", "preset", "blur"],
			);
		});

		it("should do nothing for an unknown preset", () => {
			const { commands, batchUpdateElements } = createPresetCommands({
				"path-1": [content],
			});

			commands.insertAppearancePresetRefToSelectedElements("missing");

			expect(batchUpdateElements).not.toHaveBeenCalled();
		});
	});

	describe("expandAppearancePresetRef", () => {
		it("should replace the ref with fresh clones of the preset filters", () => {
			const ref = { type: "preset" as const, uid: "ref-1", presetUid: "ap-1" };
			const { commands, batchUpdateElements } = createPresetCommands(
				{ "path-1": [content, ref] },
				[{ uid: "ap-1", name: "Soft", filters: [stroke, blur] }],
			);

			commands.expandAppearancePresetRef("path-1", 1);

			const filters =
				batchUpdateElements.mock.calls[0]![0][0]!.updates.filters!;
			expect(filters.map((e) => ("type" in e ? e.type : e.processor))).toEqual([
				"content",
				"stroke",
				"blur",
			]);
			expect((filters[1] as Filter).uid).not.toBe("stroke-1");
		});

		it("should ignore an index that is not a ref", () => {
			const { commands, batchUpdateElements } = createPresetCommands({
				"path-1": [content, blur],
			});

			commands.expandAppearancePresetRef("path-1", 1);

			expect(batchUpdateElements).not.toHaveBeenCalled();
		});
	});

	describe("deleteAppearancePreset", () => {
		it("should expand refs in every element before deleting the preset", () => {
			const ref = { type: "preset" as const, uid: "ref-1", presetUid: "ap-1" };
			const {
				commands,
				batchUpdateElements,
				deleteAppearancePreset,
				transact,
			} = createPresetCommands(
				{
					"path-1": [content, ref],
					"path-2": [content],
					"path-3": [ref, blur],
				},
				[{ uid: "ap-1", name: "Soft", filters: [stroke] }],
			);

			commands.deleteAppearancePreset("ap-1");

			expect(transact).toHaveBeenCalledTimes(1);
			const updates = batchUpdateElements.mock.calls[0]![0];
			expect(updates.map((u) => u.elementId)).toEqual(["path-1", "path-3"]);
			expect(
				updates[1]!.updates.filters!.map((e) =>
					"type" in e ? e.type : e.processor,
				),
			).toEqual(["stroke", "blur"]);
			expect(deleteAppearancePreset.mock.calls[0]![0]).toBe("ap-1");
		});
	});

	describe("addAppearancePreset", () => {
		it("should reuse a document preset with the same uid instead of adding another", () => {
			const existing = { uid: "ap-1", name: "Soft", filters: [stroke] };
			const { commands, setAppearancePreset } = createPresetCommands(
				{ "path-1": [content] },
				[existing],
			);

			expect(commands.addAppearancePreset({ ...existing, name: "Again" })).toBe(
				"ap-1",
			);
			expect(setAppearancePreset).not.toHaveBeenCalled();

			expect(commands.addAppearancePreset({ ...existing, uid: "ap-2" })).toBe(
				"ap-2",
			);
			expect(setAppearancePreset.mock.calls[0]![0].uid).toBe("ap-2");
		});
	});

	describe("appearancePresetFilterStack", () => {
		it("should apply stack operations to the preset instead of the element", () => {
			const { commands, setAppearancePreset, updateElement } =
				createPresetCommands({ "path-1": [content] }, [
					{ uid: "ap-1", name: "Soft", filters: [stroke, blur] },
				]);

			const stack = commands.appearancePresetFilterStack("ap-1");
			stack.updateFilter(1, { opacity: 0.1 });
			stack.reorderFilter(0, 1);
			stack.addFilter({ ...blur, uid: "blur-2" });
			stack.removeFilter(0);

			expect(updateElement).not.toHaveBeenCalled();
			const written = setAppearancePreset.mock.calls.map((c) =>
				c[0].filters.map((f) => f.uid),
			);
			expect(written).toEqual([
				["stroke-1", "blur-1"],
				["blur-1", "stroke-1"],
				["stroke-1", "blur-1", "blur-2"],
				["blur-1"],
			]);
			expect(setAppearancePreset.mock.calls[0]![0].filters[1]?.opacity).toBe(
				0.1,
			);
		});

		it("should do nothing for an unknown preset", () => {
			const { commands, setAppearancePreset } = createPresetCommands(
				{ "path-1": [content] },
				[{ uid: "ap-1", name: "Soft", filters: [stroke] }],
			);

			commands.appearancePresetFilterStack("missing").addFilter(blur);

			expect(setAppearancePreset).not.toHaveBeenCalled();
		});
	});

	describe("updateFilterForSelectedElement on a preset ref", () => {
		it("should only apply the enabled flag to a ref", () => {
			const ref = { type: "preset" as const, uid: "ref-1", presetUid: "ap-1" };
			const { commands, batchUpdateElements, updateElement } =
				createPresetCommands({ "path-1": [ref] }, [
					{ uid: "ap-1", name: "Soft", filters: [stroke] },
				]);

			commands.updateFilterForSelectedElement(0, {
				enabled: false,
				opacity: 0.2,
				params: { radius: 9 },
			});

			expect(batchUpdateElements).not.toHaveBeenCalled();
			const [, , updates] = updateElement.mock.calls[0]!;
			expect(updates.filters).toEqual([{ ...ref, enabled: false }]);
		});
	});
});

describe("computePerspectiveWarpUpdates (vertex bake)", () => {
	// A 100×100 quad in TL, TR, BR, BL order.
	const SOURCE: [Vec2, Vec2, Vec2, Vec2] = [
		[0, 100],
		[100, 100],
		[100, 0],
		[0, 0],
	];
	// Pull the TR corner outward — a genuine projective (non-affine) warp.
	const TARGET: [Vec2, Vec2, Vec2, Vec2] = [
		[0, 100],
		[150, 150],
		[100, 0],
		[0, 0],
	];

	it("should bake projected segments into a path and leave its transform alone", () => {
		const path = createPathAt("path-1", 0, 0, 100, 100);
		const layer = createLayer("layer-1", [path.id]);
		const { commands } = createCommands(layer, { [path.id]: path }, [path.id]);

		const updates = commands.computePerspectiveWarpUpdates(
			[path.id],
			TARGET,
			SOURCE,
		);

		expect(updates).toHaveLength(1);
		const patch = updates[0].updates as Partial<Path>;
		expect(patch.segments).toBeDefined();
		if (!patch.segments) return;
		// The anchor that sat on the source TR corner (100, 100) lands on the
		// dragged target corner. Adaptive subdivision may add segments, so
		// search all anchors.
		const anchors: Array<{ x: number; y: number }> = [];
		for (const seg of patch.segments) {
			if (seg.start) anchors.push(seg.start);
			anchors.push(seg.end);
		}
		expect(
			anchors.some(
				(a) => Math.abs(a.x - 150) < 1e-4 && Math.abs(a.y - 150) < 1e-4,
			),
		).toBe(true);
		// Control-point re-fitting keeps the vertex count sane: a warped
		// 4-segment rectangle must not explode into subdivision leaves.
		expect(patch.segments.length).toBeLessThanOrEqual(8);
		// The warp is baked into the local geometry.
		expect(patch.transform).toBeUndefined();
	});

	it("should warp a locked child of a warped group", () => {
		const childA = createPathAt("a", 0, 0, 50, 100);
		const childB = createPathAt("b", 50, 0, 100, 100);
		const group = createGroup("g1", [childA.id, childB.id]);
		const layer = createLayer("layer-1", [group.id]);
		const { commands } = createRotateCommands(
			layer,
			{ [group.id]: group, [childA.id]: childA, [childB.id]: childB },
			{ isElementLocked: (id: string) => id === childA.id },
		);

		const updates = commands.computePerspectiveWarpUpdates(
			[group.id],
			TARGET,
			SOURCE,
		);

		expect(updates.map((u) => u.elementId)).toEqual([childA.id, childB.id]);
	});

	it("should leave a locked element out of the warp", () => {
		const path = createPathAt("path-1", 0, 0, 100, 100);
		const layer = createLayer("layer-1", [path.id]);
		const { commands } = createRotateCommands(
			layer,
			{ [path.id]: path },
			{ isElementLocked: () => true },
		);

		expect(
			commands.computePerspectiveWarpUpdates([path.id], TARGET, SOURCE),
		).toEqual([]);
	});

	it("should scale stroke widths by the warp's uniform area scale", () => {
		// 2x uniform enlargement of the source quad: area ratio 4, width scale 2.
		const scaled2x: [Vec2, Vec2, Vec2, Vec2] = [
			[0, 200],
			[200, 200],
			[200, 0],
			[0, 0],
		];
		const path = {
			...createPathAt("path-1", 0, 0, 100, 100),
			filters: [existingStrokeAppearance()],
		};
		const layer = createLayer("layer-1", [path.id]);
		const { commands } = createCommands(layer, { [path.id]: path }, [path.id]);

		const updates = commands.computePerspectiveWarpUpdates(
			[path.id],
			scaled2x,
			SOURCE,
		);

		const stroke = (updates[0].updates as Partial<Path>)
			.filters?.[0] as StrokeAppearance;
		expect(
			readStoredBrushSize(stroke.paramData.params.brushSettings),
		).toBeCloseTo(
			(createDefaultBrushSettings().properties.size?.base ?? 0) * 2,
			6,
		);
	});

	it("should keep stroke widths under an area-preserving shear", () => {
		// Horizontal shear of the top edge: a parallelogram with unchanged area.
		const sheared: [Vec2, Vec2, Vec2, Vec2] = [
			[50, 100],
			[150, 100],
			[100, 0],
			[0, 0],
		];
		const path = {
			...createPathAt("path-1", 0, 0, 100, 100),
			filters: [existingStrokeAppearance()],
		};
		const layer = createLayer("layer-1", [path.id]);
		const { commands } = createCommands(layer, { [path.id]: path }, [path.id]);

		const updates = commands.computePerspectiveWarpUpdates(
			[path.id],
			sheared,
			SOURCE,
		);

		const stroke = (updates[0].updates as Partial<Path>)
			.filters?.[0] as StrokeAppearance;
		expect(
			readStoredBrushSize(stroke.paramData.params.brushSettings),
		).toBeCloseTo(createDefaultBrushSettings().properties.size?.base ?? 0, 6);
	});

	it("should bake warped corner vertices into an image", () => {
		const image = {
			type: "image",
			id: "img-1",
			resourceUid: "file-1",
			x: 50,
			y: 50,
			width: 100,
			height: 100,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as unknown as ReturnType<typeof createPath>;
		const layer = createLayer("layer-1", ["img-1"]);
		const { commands } = createCommands(layer, { "img-1": image }, ["img-1"]);

		const updates = commands.computePerspectiveWarpUpdates(
			["img-1"],
			TARGET,
			SOURCE,
		);

		expect(updates).toHaveLength(1);
		const corners = (
			updates[0].updates as { corners: [Vec2, Vec2, Vec2, Vec2] }
		).corners;
		expect(corners[1][0]).toBeCloseTo(150, 4);
		expect(corners[1][1]).toBeCloseTo(150, 4);
		expect(corners[3][0]).toBeCloseTo(0, 4);
		expect(corners[3][1]).toBeCloseTo(0, 4);
	});

	it("should compose a re-warp on an image's existing corners", () => {
		const image = {
			type: "image",
			id: "img-1",
			resourceUid: "file-1",
			x: 50,
			y: 50,
			width: 100,
			height: 100,
			// Previously baked warp equal to the source quad: a re-warp maps the
			// stored corners exactly onto the new target quad.
			corners: SOURCE,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as unknown as ReturnType<typeof createPath>;
		const layer = createLayer("layer-1", ["img-1"]);
		const { commands } = createCommands(layer, { "img-1": image }, ["img-1"]);

		const updates = commands.computePerspectiveWarpUpdates(
			["img-1"],
			TARGET,
			SOURCE,
		);

		const corners = (
			updates[0].updates as { corners: [Vec2, Vec2, Vec2, Vec2] }
		).corners;
		for (let i = 0; i < 4; i++) {
			expect(corners[i][0]).toBeCloseTo(TARGET[i][0], 4);
			expect(corners[i][1]).toBeCloseTo(TARGET[i][1], 4);
		}
	});

	it("should warp a mesh cage's vertices and handles while leaving src alone", () => {
		const mesh = {
			type: "mesh",
			id: "mesh-1",
			childIds: [],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			vertices: [
				{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
				{
					x: 100,
					y: 0,
					src: { x: 100, y: 0 },
					handles: { 2: { x: 100, y: 33 } },
				},
				{ x: 100, y: 100, src: { x: 100, y: 100 }, handles: {} },
				{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
			],
			faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
		} as unknown as ReturnType<typeof createPath>;
		const layer = createLayer("layer-1", ["mesh-1"]);
		const { commands } = createCommands(layer, { "mesh-1": mesh }, ["mesh-1"]);

		const updates = commands.computePerspectiveWarpUpdates(
			["mesh-1"],
			TARGET,
			SOURCE,
		);

		expect(updates).toHaveLength(1);
		const patch = updates[0].updates as {
			vertices: Array<{
				x: number;
				y: number;
				src: { x: number; y: number };
				handles: Record<number, { x: number; y: number }>;
			}>;
			width?: number;
			height?: number;
		};
		// The dragged TR corner carries the cage vertex that sat on it.
		expect(patch.vertices[2].x).toBeCloseTo(150, 4);
		expect(patch.vertices[2].y).toBeCloseTo(150, 4);
		// Handles ride along...
		expect(patch.vertices[1].handles[2].x).toBeGreaterThan(100);
		// ...but the immutable source parametrization never moves — the
		// children's warp is measured against it.
		for (let i = 0; i < 4; i++) {
			expect(patch.vertices[i].src).toEqual(
				(mesh as unknown as { vertices: Array<{ src: unknown }> }).vertices[i]
					.src,
			);
		}
		// The container model has no width/height; writing them would go
		// straight past Yjs serialization and desync collaborators.
		expect("width" in patch).toBe(false);
		expect("height" in patch).toBe(false);
	});

	it("should skip text elements (the tool outlines them first)", () => {
		const text = {
			type: "text",
			id: "text-1",
			x: 0,
			y: 0,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		} as unknown as ReturnType<typeof createPath>;
		const layer = createLayer("layer-1", ["text-1"]);
		const { commands } = createCommands(layer, { "text-1": text }, ["text-1"]);

		const updates = commands.computePerspectiveWarpUpdates(
			["text-1"],
			TARGET,
			SOURCE,
		);

		expect(updates).toHaveLength(0);
	});
});

function createThreeStops(): LinearGradient["stops"] {
	return [
		{ offset: 0, color: toRGBColor({ r: 1, g: 0, b: 0, a: 1 }), midpoint: 0.5 },
		{
			offset: 0.5,
			color: toRGBColor({ r: 0, g: 1, b: 0, a: 1 }),
			midpoint: 0.5,
		},
		{ offset: 1, color: toRGBColor({ r: 0, g: 0, b: 1, a: 1 }), midpoint: 0.5 },
	];
}

function createLinearGradientFilter(
	stops: LinearGradient["stops"],
): FillAppearance {
	return {
		uid: "fill-app",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "linear",
					x1: 0,
					y1: 0.5,
					x2: 1,
					y2: 0.5,
					stops,
				} satisfies LinearGradient,
			},
		},
	};
}

function createPathAt(
	id: string,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): Path {
	return {
		type: "path",
		id,
		segments: [
			{
				start: { x: x1, y: y1 },
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: x2, y: y1 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
			{
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: x2, y: y2 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
			{
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: x1, y: y2 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
			{
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: x1, y: y1 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
				isClosed: true,
			},
		],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

function createRotateCommands(
	layer: Layer,
	objects: Record<string, AnyArtObject>,
	spatialOverrides: Partial<SpatialIndex> = {},
) {
	const updateElement = vi.fn(
		(_layerId: string, elementId: string, updates: Partial<AnyArtObject>) => {
			const obj = store.document.objects[elementId];
			if (obj) Object.assign(obj, { ...obj, ...updates });
		},
	);
	const batchUpdateElements = vi.fn(
		(
			elementUpdates: Array<{
				elementId: string;
				updates: Partial<AnyArtObject>;
			}>,
		) => {
			for (const { elementId, updates } of elementUpdates) {
				const obj = store.document.objects[elementId];
				if (obj) Object.assign(obj, { ...obj, ...updates });
			}
		},
	);

	const commitArtboardMove = vi.fn(
		(
			_artboardId: string,
			_artboardUpdates: Partial<Artboard>,
			_elementMoves: Array<{
				elementId: string;
				updates: Partial<AnyArtObject>;
			}>,
		) => {},
	);

	const store = {
		currentLayerId: layer.id,
		selectedElementIds: Object.keys(objects),
		editingScopeStack: [],
		animationMode: false,
		document: {
			...flatLayerList([layer]),
			objects: { ...objects },
		},
	} as unknown as RendererState;

	const commands = new PaplicoCommands({
		store,
		yjsProvider: {
			updateElement,
			batchUpdateElements,
			commitArtboardMove,
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			invalidateBounds: vi.fn(),
			isElementLocked: () => false,
			insertElement: vi.fn(),
			removeElement: vi.fn(),
			getBounds: vi.fn(() => null),
			getAncestorTransform: vi.fn(() => null),
			getParentGroupId: vi.fn(() => null),
			...spatialOverrides,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	return {
		commands,
		store,
		updateElement,
		batchUpdateElements,
		commitArtboardMove,
	};
}

function createPath(id: string): Path {
	return {
		type: "path",
		id,
		segments: [
			{
				start: { x: 0, y: 0 },
				cp1: { x: 10, y: 5 },
				cp2: { x: -8, y: -4 },
				end: { x: 100, y: 0 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
			{
				cp1: { x: 20, y: 12 },
				cp2: { x: -15, y: 8 },
				end: { x: 150, y: 40 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: false,
			},
		],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

function createGroup(id: string, childIds: string[]): Group {
	return {
		type: "group",
		id,
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	} as Group;
}

/** World position of a path's first point, under its group when given. */
function worldStartOf(store: RendererState, pathId: string, groupId?: string) {
	const { objects } = store.document;
	const path = objects[pathId] as Path;
	const own = getTransform(path);
	const t = groupId
		? composeTransforms(getTransform(objects[groupId]), own)
		: own;
	const { x, y } = path.segments[0].start!;
	const world = applyTransformToPoint(x, y, t);
	return { x: Math.round(world.x), y: Math.round(world.y) };
}

function expectedShifted(p: { x: number; y: number }, dx: number, dy: number) {
	return { x: p.x + dx, y: p.y + dy };
}

function createTestArtboard(id: string, x: number, y: number): Artboard {
	return { id, name: id, x, y, width: 100, height: 100 };
}

function createLayer(id: string, elementIds: string[]): Layer {
	return {
		type: "layer",
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal",
		elementIds,
	};
}

/** Commands backed by a real YjsProvider holding one empty layer "layer". */
function createProviderCommands(spatialOverrides: Partial<SpatialIndex> = {}) {
	let store!: RendererState;
	const callbacks: YjsProviderCallbacks = {
		onDocumentUpdate: (doc) => {
			store.document = doc;
		},
		onLayersUpdate: () => {},
		getCurrentLayerId: () => store.currentLayerId,
		setCurrentLayerId: (id) => {
			store.currentLayerId = id;
		},
	};
	const provider = new YjsProvider({ callbacks });
	store = {
		currentLayerId: "layer",
		editingScopeStack: [] as EditingScope[],
		selectedElementIds: [] as string[],
		document: extractDocumentFromYDoc(provider.ydoc),
	} as unknown as RendererState;
	const sync = () => {
		store.document = extractDocumentFromYDoc(provider.ydoc);
	};
	const commands = new PaplicoCommands({
		store,
		yjsProvider: provider,
		spatial: {
			isElementLocked: () => false,
			getAncestorTransform: () => null,
			getChildrenMatrix: () => null,
			...spatialOverrides,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	provider.addLayer(createLayer("layer", []));
	return { provider, store, commands, sync };
}

/** Layer holding "back", "middle" and "front" in that stacking order, each with its own opacity. */
function createStackedPathCommands() {
	const fixture = createProviderCommands();
	const opacities = { back: 0.25, middle: 0.5, front: 0.75 };
	for (const [id, opacity] of Object.entries(opacities)) {
		fixture.provider.addElement("layer", { ...createPath(id), opacity });
	}
	fixture.sync();
	return fixture;
}

/** A clip group of "clip" (its clip path), "a" and "other" in layer "layer". */
function createClipGroupCommands() {
	const fixture = createProviderCommands();
	const { provider, sync } = fixture;
	for (const id of ["clip", "a", "other"]) {
		provider.addElement("layer", createPath(id));
	}
	sync();
	const groupId = provider.groupElements("layer", ["clip", "a", "other"]);
	if (!groupId) throw new Error("group should be created");
	provider.setClipPath("layer", groupId, "clip");
	sync();
	return { ...fixture, groupId };
}

/** A compound path of sources "a" and "b" in layer "layer". */
function createCompoundCommands() {
	const fixture = createProviderCommands();
	const { provider, store, commands, sync } = fixture;
	for (const id of ["a", "b"]) {
		provider.addElement("layer", createPath(id));
	}
	sync();
	store.selectedElementIds = ["a", "b"];
	const compoundId = commands.createCompoundPathFromSelection("union");
	if (!compoundId) throw new Error("compound path should be created");
	sync();
	return { ...fixture, compoundId };
}

/** A mesh holding "a" and "b" in layer "layer". */
function createMeshCommands() {
	const fixture = createProviderCommands();
	const { provider, sync } = fixture;
	const mesh: MeshArtObject = {
		type: "mesh",
		id: "mesh",
		childIds: ["a", "b"],
		vertices: [],
		faces: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
	for (const id of mesh.childIds) {
		provider.addObjectOnly(createPath(id));
	}
	provider.addElement("layer", mesh);
	sync();
	return { ...fixture, meshId: mesh.id };
}

function createCommands(
	layer: Layer,
	objects: Record<string, ReturnType<typeof createPath>>,
	selectedIds: string[],
) {
	const addElement = vi.fn();
	const reorderElements = vi.fn();
	const insertElement = vi.fn();

	const store = {
		currentLayerId: layer.id,
		selectedElementIds: [...selectedIds],
		editingScopeStack: [],
		animationMode: false,
		document: {
			...flatLayerList([layer]),
			objects,
		},
	} as unknown as RendererState;

	const commands = new PaplicoCommands({
		store,
		yjsProvider: {
			addElement,
			reorderElements,
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			insertElement,
			isElementLocked: () => false,
			getAncestorTransform: () => null,
			getChildrenMatrix: () => null,
			getParentGroupId: () => null,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	return { commands, store, addElement, reorderElements, insertElement };
}

/**
 * Commands over a layer holding one group with members "below" and "above",
 * for paste tests that vary the selection and the editing scope.
 */
function createGroupPasteCommands({
	selectedElementIds,
	editingScopeStack,
}: {
	selectedElementIds: string[];
	editingScopeStack: EditingScope[];
}) {
	const below = createPath("below");
	const above = createPath("above");
	const childIds = ["below", "above"];
	const group = {
		id: "group-1",
		type: "group",
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	} as unknown as AnyArtObject;
	const layer = createLayer("layer-1", ["group-1"]);
	const addElementToGroup = vi.fn();
	const reorderElements = vi.fn();
	const reorderGroupChildren = vi.fn();
	const store = {
		currentLayerId: "layer-1",
		selectedElementIds,
		editingScopeStack,
		document: {
			...flatLayerList([layer]),
			objects: { "group-1": group, below, above },
		},
	} as unknown as RendererState;
	const commands = new PaplicoCommands({
		store,
		yjsProvider: {
			addElement: vi.fn(),
			addElementToGroup,
			reorderElements,
			reorderGroupChildren,
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			insertElement: vi.fn(),
			isElementLocked: () => false,
			getAncestorTransform: () => null,
			getChildrenMatrix: () => null,
			getParentGroupId: (id: string) =>
				childIds.includes(id) ? "group-1" : null,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	return { commands, addElementToGroup, reorderElements, reorderGroupChildren };
}

function createFilterCommands(
	filter: Filter | Filter[],
	toolSettings?: ToolSettings,
) {
	const path = { ...createPath("path-1"), filters: [filter].flat() };
	const layer = createLayer("layer-1", [path.id]);
	const updateElement = vi.fn<YjsProvider["updateElement"]>();

	const commands = new PaplicoCommands({
		store: {
			currentLayerId: layer.id,
			selectedElementIds: [path.id],
			editingScopeStack: [],
			animationMode: false,
			document: {
				...flatLayerList([layer]),
				objects: { [path.id]: path },
			},
		} as unknown as RendererState,
		yjsProvider: {
			updateElement,
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			isElementLocked: () => false,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
		toolSettings,
	});

	return { commands, updateElement };
}

function createPresetCommands(
	stacks: Record<string, FilterEntry[]>,
	appearancePresets: AppearancePreset[] = [],
) {
	const paths = Object.entries(stacks).map(([id, filters]) => ({
		...createPath(id),
		filters,
	}));
	const layer = createLayer(
		"layer-1",
		paths.map((p) => p.id),
	);
	const updateElement = vi.fn<YjsProvider["updateElement"]>();
	const batchUpdateElements = vi.fn<YjsProvider["batchUpdateElements"]>();
	const setAppearancePreset = vi.fn<YjsProvider["setAppearancePreset"]>();
	const deleteAppearancePreset = vi.fn<YjsProvider["deleteAppearancePreset"]>();
	const transact = vi.fn((fn: () => void) => fn());

	const store = {
		currentLayerId: layer.id,
		selectedElementIds: [paths[0]!.id],
		editingScopeStack: [],
		animationMode: false,
		document: {
			...flatLayerList([layer]),
			objects: Object.fromEntries(paths.map((p) => [p.id, p])),
			appearancePresets,
		},
	} as unknown as RendererState;
	const commands = new PaplicoCommands({
		store,
		yjsProvider: {
			updateElement,
			batchUpdateElements,
			setAppearancePreset,
			deleteAppearancePreset,
			transact,
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			isElementLocked: () => false,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	return {
		commands,
		store,
		updateElement,
		batchUpdateElements,
		setAppearancePreset,
		deleteAppearancePreset,
		transact,
	};
}

function createMaskCommands(
	options: {
		mask?: ObjectMask;
		/** Ids to materialise as mask content paths. */
		maskContent?: string[];
		ownerTransform?: Path["transform"];
		contentTransform?: Path["transform"];
	} = {},
) {
	const owner = {
		...createPath("owner"),
		mask: options.mask,
		...(options.ownerTransform ? { transform: options.ownerTransform } : {}),
	};
	const objects: Record<string, AnyArtObject> = { [owner.id]: owner };
	for (const id of options.maskContent ?? []) {
		objects[id] = {
			...createPath(id),
			...(options.contentTransform
				? { transform: options.contentTransform }
				: {}),
		};
	}
	// "under" gives the owner a non-zero index, so a promotion landing above it
	// is distinguishable from one landing at the top of the layer.
	objects.under = createPath("under");
	const layer = createLayer("layer-1", ["under", owner.id]);

	const updateElement = vi.fn<YjsProvider["updateElement"]>();
	const addElement = vi.fn<YjsProvider["addElement"]>();

	const commands = new PaplicoCommands({
		store: {
			currentLayerId: layer.id,
			selectedElementIds: [owner.id],
			editingScopeStack: [],
			animationMode: false,
			document: { ...flatLayerList([layer]), objects },
		} as unknown as RendererState,
		yjsProvider: {
			updateElement,
			addElement,
			addElementToGroup: vi.fn(),
			transact: vi.fn((fn: () => void) => fn()),
			isAnimationUndoMode: vi.fn(() => false),
		} as unknown as YjsProvider,
		spatial: {
			isElementLocked: () => false,
			getAncestorTransform: () => null,
			getChildrenMatrix: () => null,
		} as unknown as SpatialIndex,
		isReadonly: () => false,
	});

	return { commands, updateElement, addElement };
}

function indexOf(store: RendererState): SpatialIndex {
	const idx = new SpatialIndex(store);
	idx.rebuildAllIndices();
	return idx;
}

/** World-space outline of a path as the renderer draws it. */
function drawnOutline(store: RendererState, id: string): Path["segments"] {
	const path = indexOf(store).getElementWorldPath(id);
	if (!path) throw new Error(`${id} should have an outline`);
	return path.segments;
}

function expectSameOutlines(
	actual: Path["segments"][],
	expected: Path["segments"][],
): void {
	const points = (outlines: Path["segments"][]) =>
		outlines.flatMap((segments) =>
			segments.flatMap((s) =>
				[s.start, s.cp1, s.cp2, s.end].flatMap((p) => (p ? [p.x, p.y] : [])),
			),
		);
	const actualPoints = points(actual);
	const expectedPoints = points(expected);
	expect(actualPoints).toHaveLength(expectedPoints.length);
	actualPoints.forEach((value, i) => {
		expect(value).toBeCloseTo(expectedPoints[i], 6);
	});
}

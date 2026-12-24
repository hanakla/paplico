import { describe, expect, it, vi } from "vitest";
import { createDefaultLayer } from "./document/factory";
import type { ExportContext, IExporter } from "./io/export/types";
import { serializeDocument } from "./io/papf/writer";
import { Paplico } from "./Paplico";
import type { Document } from "./schema";
import { createTestTextElement } from "./testUtils/typographyFixtures";
import type { TimelapseData } from "./timelapse/types";
import { FontLoader } from "./typography/fonts/FontLoader";

type PaplicoOptions = Parameters<typeof Paplico.create>[1];

describe("Paplico.exportDocument", () => {
	it("should pass a structured-cloneable document to serializeDocument after importing a document with timelapse", async () => {
		const receivedDocs: Document[] = [];
		const paplico = createTestPaplico({
			serializeDocument: async (doc, appData) => {
				// Mirrors worker.postMessage, which throws DataCloneError if a Valtio
				// proxy leaks into the document or its timelapse data.
				receivedDocs.push(structuredClone(doc));
				return serializeDocument(doc, appData);
			},
		});

		const incoming = createDocumentWithTimelapse();
		await paplico.importDocument(incoming);
		const exported = await paplico.exportDocument();

		expect(exported).toBeInstanceOf(Blob);
		expect(receivedDocs).toHaveLength(1);
		expect(receivedDocs[0].timelapse?.packedBlocks).toHaveLength(1);
		expect(receivedDocs[0].timelapse?.entries).toHaveLength(2);
		expect(receivedDocs[0].timelapse?.schemaVersions?.[0]).toEqual({
			at: 0,
			version: 20260405,
		});
		expect("timelapse" in paplico.uiState.document).toBe(false);
	});

	it("should export and snapshot the authoring document without DocumentEvaluator patches or Valtio proxies", async () => {
		const receivedDocs: Document[] = [];
		const paplico = createTestPaplico({
			serializeDocument: async (doc, appData) => {
				receivedDocs.push(structuredClone(doc));
				return serializeDocument(doc, appData);
			},
		});

		const incoming = createDocumentWithTimelapse();
		await paplico.importDocument(incoming);

		paplico.addDocumentEvaluator({
			evaluate: (doc) => ({
				layerNodes: {
					...doc.layerNodes,
					"layer-1": {
						...doc.layerNodes["layer-1"],
						visible: false,
					},
				},
				artboards: [
					{
						id: "virtual-ab",
						name: "Stage",
						x: 0,
						y: 0,
						width: 1920,
						height: 1080,
						backgroundColor: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
					},
				],
			}),
		});

		expect(paplico.uiState.document.layerNodes["layer-1"].visible).toBe(false);
		expect(paplico.uiState.document.artboards).toHaveLength(1);

		const snap = paplico.getDocumentSnapshot();
		expect(snap.layerNodes["layer-1"].visible).toBe(true);
		expect(snap.artboards).toHaveLength(0);

		await paplico.exportDocument();
		expect(receivedDocs).toHaveLength(1);
		expect(receivedDocs[0].layerNodes["layer-1"].visible).toBe(true);
		expect(receivedDocs[0].artboards).toHaveLength(0);

		let artboardExportContext: ExportContext | null = null;
		const probeExporter: IExporter = {
			export: async (ctx) => {
				artboardExportContext = ctx;
				return null;
			},
		};
		await paplico.exportArtboard(probeExporter, "virtual-ab");
		const captured = artboardExportContext as ExportContext | null;
		expect(captured).not.toBeNull();
		expect(captured?.document.layerNodes["layer-1"].visible).toBe(true);
		expect(captured?.document.artboards).toHaveLength(0);
	});

	it("should preserve null-prototype maps on getDocumentSnapshot and coalesce external provider invalidations without untracked document wipes", async () => {
		let notifyProvider = null as (() => void) | null;
		const unsubscribe = vi.fn();
		const paplico = createTestPaplico();
		const internals = paplico as unknown as TestPaplicoInternals & {
			markDirty: (reason: string, changes?: unknown) => void;
			renderer: TestPaplicoInternals["renderer"] & {
				evictExternalSourceProvider: ReturnType<typeof vi.fn>;
			};
		};
		internals.renderer.evictExternalSourceProvider = vi.fn();

		const doc = createDocumentWithTimelapse();
		doc.resources = {
			"ext-def": {
				uid: "ext-def",
				type: "external",
				name: "tile.mp4",
				providerId: "polka:video",
				data: { clip: 1 },
			},
		};
		doc.objects = {
			"img-in-def": {
				id: "img-in-def",
				type: "image",
				resourceUid: "ext-def",
				x: 0,
				y: 0,
				width: 32,
				height: 32,
				opacity: 1,
				blendMode: "normal",
				transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			},
		};
		doc.defs = {
			"pat-1": {
				id: "pat-1",
				kind: "pattern",
				name: "Tile",
				tile: { width: 32, height: 32 },
				rootElementIds: ["img-in-def"],
			},
		};
		await paplico.importDocument(doc);

		const snap = paplico.getDocumentSnapshot();
		expect(Object.getPrototypeOf(snap.objects)).toBeNull();
		expect(Object.getPrototypeOf(snap.layerNodes)).toBeNull();
		expect(Object.getPrototypeOf(snap.resources)).toBeNull();
		expect(Object.getPrototypeOf(snap.defs)).toBeNull();

		paplico.registerExternalSourceProvider({
			id: "polka:video",
			resolve: () => null,
			subscribe: (listener) => {
				notifyProvider = listener;
				return unsubscribe;
			},
		});
		await Promise.resolve();

		const dirtySpy = vi.spyOn(internals, "markDirty");
		notifyProvider?.();
		notifyProvider?.();
		notifyProvider?.();
		await Promise.resolve();

		expect(dirtySpy).toHaveBeenCalledTimes(1);
		expect(dirtySpy.mock.calls[0]?.[0]).toBe("render");

		expect(paplico.unregisterExternalSourceProvider("polka:video")).toBe(true);
		expect(paplico.unregisterExternalSourceProvider("polka:video")).toBe(false);
		expect(unsubscribe).toHaveBeenCalledOnce();
		expect(internals.renderer.evictExternalSourceProvider).toHaveBeenCalledWith(
			"polka:video",
		);

		const docWithUncloneable = createDocumentWithTimelapse();
		docWithUncloneable.resources = {
			"ext-uncloneable": {
				uid: "ext-uncloneable",
				type: "external",
				name: "bad.mp4",
				providerId: "polka:video",
				data: () => "live-closure",
			},
		};
		await paplico.importDocument(docWithUncloneable);
		const evaluatedBad = paplico.uiState.document.resources["ext-uncloneable"];
		expect(evaluatedBad?.type).toBe("external");
		if (evaluatedBad?.type === "external") {
			expect(evaluatedBad.data).toBeNull();
		}
	});
});

describe("Paplico.importDocument", () => {
	it("should keep the current document until the fonts of the new one have loaded", async () => {
		const font = Promise.withResolvers<null>();
		const paplico = createTestPaplico({
			fontLoaders: [new PendingFontLoader(font.promise)],
		});
		const outgoingId = paplico.uiState.document.id;

		const importing = paplico.importDocument(createDocumentWithText());
		await new Promise((resolve) => setTimeout(resolve));
		expect(paplico.uiState.document.id).toBe(outgoingId);

		font.resolve(null);
		await importing;
		expect(paplico.uiState.document.id).toBe("doc-with-text");
	});

	it("should leave a transport attached while the fonts load connected", async () => {
		const font = Promise.withResolvers<null>();
		const paplico = createTestPaplico({
			fontLoaders: [new PendingFontLoader(font.promise)],
		});
		const outgoingId = paplico.uiState.document.id;
		const transport = { destroy: vi.fn() };

		const importing = paplico.importDocument(createDocumentWithText());
		(paplico as unknown as TestPaplicoInternals).collaboration = transport;
		font.resolve(null);

		await expect(importing).rejects.toMatchObject({
			code: "DOCUMENT_OPEN_WHILE_CONNECTED",
		});
		expect(transport.destroy).not.toHaveBeenCalled();
		expect(paplico.uiState.document.id).toBe(outgoingId);
	});
});

/** Offers one font whose file arrives when `file` settles. */
class PendingFontLoader extends FontLoader {
	public readonly id = "pending";
	public readonly label = "Pending";

	public constructor(private readonly file: Promise<null>) {
		super();
	}

	public async queryFonts() {
		return [];
	}

	protected fetchFont() {
		return this.file;
	}
}

interface TestPaplicoInternals {
	collaboration: { destroy: ReturnType<typeof vi.fn> } | null;
	initYjsProvider(): void;
	renderer: {
		setColorSpace: ReturnType<typeof vi.fn>;
		setHdrEnabled: ReturnType<typeof vi.fn>;
		dropDocumentCaches: ReturnType<typeof vi.fn>;
		trimIdle: ReturnType<typeof vi.fn>;
	};
	selection: {
		clear: ReturnType<typeof vi.fn>;
		updateSelectionBounds: ReturnType<typeof vi.fn>;
	};
	commands: { updateUndoRedoState: ReturnType<typeof vi.fn> };
	patternEdit: { refreshSessionVisuals: ReturnType<typeof vi.fn> };
	spatialIndex: {
		applyObjectsDelta: ReturnType<typeof vi.fn>;
		adoptObjectsRecord: ReturnType<typeof vi.fn>;
		getElementBounds: ReturnType<typeof vi.fn>;
		getWorldBounds: ReturnType<typeof vi.fn>;
		rebuild: ReturnType<typeof vi.fn>;
		rebuildArtboardIndex: ReturnType<typeof vi.fn>;
		syncLayerIndices: ReturnType<typeof vi.fn>;
	};
	refreshSelectionUIForCurrentTool: ReturnType<typeof vi.fn>;
	createTool: ReturnType<typeof vi.fn>;
	startRendering: ReturnType<typeof vi.fn>;
	stopRendering: ReturnType<typeof vi.fn>;
	setupBrushSettingsSubscription: ReturnType<typeof vi.fn>;
	syncSoftProofToDocument: ReturnType<typeof vi.fn>;
	requestScene3DServiceIfDocumentNeedsIt: ReturnType<typeof vi.fn>;
	refreshGuideOverlay: ReturnType<typeof vi.fn>;
}

function createTestPaplico(overrides: Partial<PaplicoOptions> = {}): Paplico {
	const PaplicoCtor = Paplico as unknown as new (
		options: PaplicoOptions,
	) => Paplico;
	const paplico = new PaplicoCtor({
		fontLoaders: [],
		fallbackFontUrl: "",
		getBuiltinProfileBytes: async () => new Uint8Array(),
		...overrides,
	});
	const internals = paplico as unknown as TestPaplicoInternals;
	internals.renderer = {
		setColorSpace: vi.fn(),
		setHdrEnabled: vi.fn(async () => {}),
		dropDocumentCaches: vi.fn(),
		trimIdle: vi.fn(),
	};
	internals.selection = {
		clear: vi.fn(),
		updateSelectionBounds: vi.fn(),
	};
	internals.commands = { updateUndoRedoState: vi.fn() };
	internals.patternEdit = { refreshSessionVisuals: vi.fn() };
	internals.spatialIndex = {
		applyObjectsDelta: vi.fn(),
		adoptObjectsRecord: vi.fn(),
		getElementBounds: vi.fn(() => null),
		getWorldBounds: vi.fn(() => null),
		rebuild: vi.fn(),
		rebuildArtboardIndex: vi.fn(),
		syncLayerIndices: vi.fn(),
	};
	internals.refreshSelectionUIForCurrentTool = vi.fn();
	internals.createTool = vi.fn();
	internals.startRendering = vi.fn();
	internals.stopRendering = vi.fn();
	internals.setupBrushSettingsSubscription = vi.fn();
	internals.syncSoftProofToDocument = vi.fn();
	internals.requestScene3DServiceIfDocumentNeedsIt = vi.fn();
	internals.refreshGuideOverlay = vi.fn();
	internals.initYjsProvider();
	return paplico;
}

function createDocumentWithTimelapse(): Document {
	const layer = createDefaultLayer("layer-1", "Layer 1");
	const timelapse: TimelapseData = {
		version: 2,
		packedBlocks: [
			{
				payload: new Uint8Array([1, 2, 3]),
				count: 1,
				rawBytes: 3,
				codec: 0,
			},
		],
		entries: [{ t: 100, u: new Uint8Array([4, 5, 6]) }],
		index: { rects: [[0, 0, 10, 10], null] },
		baselines: [0],
		schemaVersions: [{ at: 0, version: 20260405 }],
	};
	return {
		id: "doc-with-timelapse",
		objects: {},
		layerNodes: { [layer.id]: layer },
		layerTree: [{ id: layer.id }],
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources: {},
		artboards: [],
		brushPresets: [],
		appearancePresets: [],
		units: "px",
		timelapse,
	};
}

function createDocumentWithText(): Document {
	const text = createTestTextElement("Hi", { id: "text" });
	text.defaultStyle = {
		...text.defaultStyle,
		fontSource: { loaderId: "pending", fontId: "font" },
	};
	const layer = {
		...createDefaultLayer("layer-1", "Layer 1"),
		elementIds: [text.id],
	};
	return {
		...createDocumentWithTimelapse(),
		id: "doc-with-text",
		objects: { [text.id]: text },
		layerNodes: { [layer.id]: layer },
		timelapse: undefined,
	};
}

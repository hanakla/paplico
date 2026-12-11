import { describe, expect, it, vi } from "vitest";
import { createDefaultLayer } from "./document/factory";
import { serializeDocument } from "./io/papf/writer";
import { Paplico } from "./Paplico";
import type { Document } from "./schema";
import type { TimelapseData } from "./timelapse/types";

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
});

interface TestPaplicoInternals {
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
		rebuild: ReturnType<typeof vi.fn>;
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
		rebuild: vi.fn(),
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
		files: [],
		artboards: [],
		brushPresets: [],
		appearancePresets: [],
		units: "px",
		timelapse,
	};
}

import { nanoid } from "nanoid";
import { proxy, ref } from "valtio";
import { createDefaultLayer } from "../document/factory";
import type { AnyArtObject } from "../schema";
import { createNullProtoRecord } from "../utils/lang";
import type { RendererState } from "./types";

/**
 * Create a new RendererState instance as Valtio proxy.
 * Called by Paplico.create() to create the store.
 */
export function createRendererState(): RendererState {
	const initialLayer = createDefaultLayer(nanoid(), "Layer 1");
	const store = proxy<RendererState>({
		document: {
			id: nanoid(),
			objects: ref(createNullProtoRecord<AnyArtObject>()),
			layerNodes: createNullProtoRecord({ [initialLayer.id]: initialLayer }),
			layerTree: [{ id: initialLayer.id }],
			viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
			resources: createNullProtoRecord(),
			artboards: [],
			brushPresets: [],
			appearancePresets: [],
			units: "px",
		},
		currentLayerId: initialLayer.id,
		canUndo: false,
		canRedo: false,
		transientElements: ref(new Map()),
		selectedElementIds: [],
		selectionBounds: null,
		keyObjectId: null,
		uiOverlayState: {
			overlays: {},
		},
		patternEditSession: null,
		maskEditSession: null,
		toolSession: null,
		scene3dEditingElementId: null,
		scene3dSelectedNodeId: null,
		scene3dEditorCamera: null,
		editingScopeStack: [],
		selectedArtboardId: null,
		focusedArtboardId: null,
		hdrSupported: false,
		viewports: {},
	});

	return store;
}

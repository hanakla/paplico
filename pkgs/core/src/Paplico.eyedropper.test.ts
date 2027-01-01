import { describe, expect, it, vi } from "vitest";
import {
	createDefaultLayer,
	createIdentityTransform,
} from "./document/factory";
import { Paplico } from "./Paplico";
import type { AnyArtObject, FillAppearance } from "./schema";
import { mockPath } from "./testUtils/mockElements";

type PaplicoOptions = Parameters<typeof Paplico.create>[1];

describe("Paplico eyedropper", () => {
	it("should turn a copied gradient as far as the source is turned", async () => {
		const { apply } = await setup({
			source: element("source", gradient, {
				transform: { ...createIdentityTransform(), rotation: Math.PI / 2 },
			}),
			target: element("target", solid),
		});

		const fill = apply("source", ["target"]).target
			.filters?.[0] as FillAppearance;

		expect(fill.paramData.params.fill).toMatchObject({
			x1: expect.closeTo(0.5),
			x2: expect.closeTo(0.5),
		});
	});

	it("should leave a locked element as it is", async () => {
		const { apply } = await setup({
			source: element("source", gradient),
			target: element("target", solid, { locked: true }),
		});

		const fill = apply("source", ["target"]).target
			.filters?.[0] as FillAppearance;

		expect(fill.paramData.params.fill.type).toBe("solid");
	});
});

const solid = {
	type: "solid" as const,
	color: { type: "rgb" as const, r: 0, g: 1, b: 0, a: 1 },
};

const gradient = {
	type: "linear" as const,
	x1: 0,
	y1: 0.5,
	x2: 1,
	y2: 0.5,
	stops: [],
};

async function setup(objects: Record<string, AnyArtObject>) {
	const PaplicoCtor = Paplico as unknown as new (
		options: PaplicoOptions,
	) => Paplico;
	const paplico = new PaplicoCtor({
		fontLoaders: [],
		fallbackFontUrl: "",
		getBuiltinProfileBytes: async () => new Uint8Array(),
	});
	const internals = paplico as unknown as {
		[key: string]: unknown;
		initYjsProvider: () => void;
		applyEyedropperToSelection: (
			target: AnyArtObject,
			selectedIds: string[],
		) => void;
		rendererStore: { document: { objects: Record<string, AnyArtObject> } };
	};
	internals.renderer = {
		setColorSpace: vi.fn(),
		setHdrEnabled: vi.fn(async () => {}),
		dropDocumentCaches: vi.fn(),
		trimIdle: vi.fn(),
	};
	internals.selection = { clear: vi.fn(), updateSelectionBounds: vi.fn() };
	internals.commands = {
		updateUndoRedoState: vi.fn(),
		clearLastTransform: vi.fn(),
	};
	internals.patternEdit = { refreshSessionVisuals: vi.fn() };
	internals.spatialIndex = {
		applyObjectsDelta: vi.fn(),
		adoptObjectsRecord: vi.fn(),
		updateElement: vi.fn(),
		clearBoundsCacheWithAncestors: vi.fn(),
		refreshContainerMappings: vi.fn(),
		rebuild: vi.fn(),
		rebuildArtboardIndex: vi.fn(),
		syncLayerIndices: vi.fn(),
		getElementBounds: vi.fn(() => null),
		getWorldBounds: vi.fn(() => null),
		getLocalBounds: vi.fn(() => null),
		isElementLocked: vi.fn(
			(id: string) => internals.rendererStore.document.objects[id].locked,
		),
		resolveElementWorldTransform: vi.fn(
			(_id: string, e: AnyArtObject) => e.transform,
		),
	};
	internals.refreshSelectionUIForCurrentTool = vi.fn();
	internals.createTool = vi.fn();
	internals.startRendering = vi.fn();
	internals.stopRendering = vi.fn();
	internals.setupBrushSettingsSubscription = vi.fn();
	internals.syncSoftProofToDocument = vi.fn();
	internals.refreshGuideOverlay = vi.fn();
	internals.initYjsProvider();

	const layer = {
		...createDefaultLayer("layer-1", "Layer 1"),
		elementIds: Object.keys(objects),
	};
	await paplico.importDocument({
		id: "doc",
		objects,
		layerNodes: { [layer.id]: layer },
		layerTree: [{ id: layer.id }],
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources: {},
		artboards: [],
		brushPresets: [],
		appearancePresets: [],
		units: "px",
	});

	const apply = (sourceId: string, selectedIds: string[]) => {
		internals.applyEyedropperToSelection(
			internals.rendererStore.document.objects[sourceId],
			selectedIds,
		);
		return internals.rendererStore.document.objects;
	};

	return { apply };
}

function element(
	id: string,
	fill: typeof solid | typeof gradient,
	overrides: Partial<AnyArtObject> = {},
): AnyArtObject {
	const corner = (x: number, y: number) => ({
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x, y },
	});
	return {
		...mockPath(id),
		segments: [
			{ start: { x: -50, y: -50 }, ...corner(50, -50) },
			corner(50, 50),
			corner(-50, 50),
			corner(-50, -50),
		],
		filters: [
			{
				uid: `${id}-fill`,
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { fill } },
			},
		],
		...overrides,
	} as AnyArtObject;
}

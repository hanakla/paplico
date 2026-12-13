import { describe, expect, it, vi } from "vitest";
import type { EditingScope } from "./document/editingScope";
import { createIdentityTransform } from "./document/factory";
import { SpatialIndex } from "./document/SpatialIndex";
import { PaplicoSelection } from "./PaplicoSelection";
import { createRendererState } from "./renderer/rendererState";
import type { RendererState } from "./renderer/types";
import type { AnyArtObject } from "./schema";
import { flatLayerList } from "./testUtils/mockElements";

/**
 * A session lends the tools a working layer and pushes it onto the editing
 * scope stack. Every route out of a scope has to let the session close itself
 * first — popping its entry from underneath leaves it believing it is open,
 * with its layer stranded in the document.
 */
describe("PaplicoSelection: leaving a scope a session owns", () => {
	it("should let the session close itself when exiting one level", () => {
		const { selection, closeSession, store } = setup(["group-1", "session-1"]);

		selection.exitEditingScopeOneLevel();

		expect(closeSession).toHaveBeenCalledWith("session-1");
		// The session popped its own entry; the caller must not pop a second.
		expect(scopeIds(store)).toEqual(["group-1"]);
	});

	it("should pop normally when no session owns the entry", () => {
		const { selection, closeSession, store } = setup(["group-1", "group-2"]);

		selection.exitEditingScopeOneLevel();

		expect(closeSession).toHaveBeenCalledWith("group-2");
		expect(scopeIds(store)).toEqual(["group-1"]);
	});

	it("should let the session close itself when exiting every level", () => {
		const { selection, closeSession, store } = setup(["group-1", "session-1"]);

		selection.exitEditingScope();

		expect(closeSession).toHaveBeenCalledWith("session-1");
		expect(scopeIds(store)).toEqual([]);
	});

	it("should let the session close itself when the breadcrumb jumps below it", () => {
		const { selection, closeSession, store } = setup(["group-1", "session-1"]);

		selection.navigateToScopeLevel("group-1");

		expect(closeSession).toHaveBeenCalledWith("session-1");
		expect(scopeIds(store)).toEqual(["group-1"]);
	});

	it("should leave a scope the breadcrumb keeps alone", () => {
		const { selection, closeSession, store } = setup([
			"group-1",
			"group-2",
			"session-1",
		]);

		selection.navigateToScopeLevel("group-2");

		expect(closeSession).toHaveBeenCalledWith("session-1");
		expect(scopeIds(store)).toEqual(["group-1", "group-2"]);
	});
});

/**
 * Undo / redo selects what it changed so the user can see the effect of the
 * step, the same way a fresh edit leaves its result selected.
 */
describe("PaplicoSelection: editing a repeat on one of its copies", () => {
	function setupRepeat() {
		const { selection, store } = setupDocument();
		store.document.objects.repeat = {
			...store.document.objects.a1,
			id: "repeat",
			type: "repeat",
			sourceIds: ["a2"],
		} as AnyArtObject;
		return { selection, store };
	}

	it("should enter a repeat on the given copy", () => {
		const { selection, store } = setupRepeat();

		selection.enterEditingScope("repeat", 2);

		expect(store.editingScopeStack).toEqual([
			{ kind: "repeatInstance", id: "repeat", instanceIndex: 2 },
		]);
	});

	it("should move editing to another copy without stacking the repeat twice", () => {
		const { selection, store } = setupRepeat();
		selection.enterEditingScope("repeat", 2);

		selection.enterEditingScope("repeat", 1);

		expect(store.editingScopeStack).toEqual([
			{ kind: "repeatInstance", id: "repeat", instanceIndex: 1 },
		]);
	});
});

describe("PaplicoSelection: selecting what an undo or redo changed", () => {
	it("should select the changed objects", () => {
		const { selection, store } = setupDocument();

		selection.selectChangedByHistory(new Set(["a1", "a2"]));

		expect(store.selectedElementIds).toEqual(["a1", "a2"]);
	});

	it("should select a changed child itself instead of its group", () => {
		const { selection, store } = setupDocument();

		// Restoring a deleted child also rewrites the group's child list.
		selection.selectChangedByHistory(new Set(["group", "child"]));

		expect(store.selectedElementIds).toEqual(["child"]);
	});

	it("should switch to the frontmost layer the changes span", () => {
		const { selection, store } = setupDocument();

		selection.selectChangedByHistory(new Set(["a1", "b1"]));

		expect(store.currentLayerId).toBe("layer-b");
		expect(store.selectedElementIds).toEqual(["a1", "b1"]);
	});

	it("should clear the selection when every changed object was deleted", () => {
		const { selection, store } = setupDocument();
		store.selectedElementIds = ["a1"];

		selection.selectChangedByHistory(new Set(["deleted"]));

		expect(store.selectedElementIds).toEqual([]);
	});

	it("should skip changed objects that are locked or hidden", () => {
		const { selection, store } = setupDocument();

		selection.selectChangedByHistory(new Set(["a1", "locked", "hidden"]));

		expect(store.selectedElementIds).toEqual(["a1"]);
	});
});

describe("PaplicoSelection: the current layer follows the selection", () => {
	it("should switch to the layer of a selected element", () => {
		const { selection, store } = setupDocument();

		selection.selectElement("b1");

		expect(store.currentLayerId).toBe("layer-b");
	});

	it("should switch to the layer of a group's child", () => {
		const { selection, store } = setupDocument();
		store.currentLayerId = "layer-b";

		selection.selectElement("child");

		expect(store.currentLayerId).toBe("layer-a");
	});

	it("should switch to the layer of an element added with a toggle", () => {
		const { selection, store } = setupDocument();
		selection.selectElement("a1");

		selection.toggleElement("b1", {
			minX: 0,
			minY: 0,
			maxX: 0,
			maxY: 0,
			width: 0,
			height: 0,
		});

		expect(store.currentLayerId).toBe("layer-b");
	});

	it("should switch to the frontmost layer a multi-selection spans", () => {
		const { selection, store } = setupDocument();

		selection.selectMultiple(["a1", "b1"]);

		expect(store.currentLayerId).toBe("layer-b");
	});
});

describe("PaplicoSelection: selecting one element", () => {
	it("should frame a child of a moved group where the group draws it", () => {
		const store = createRendererState();
		store.document.objects = {
			group: {
				type: "group",
				id: "group",
				childIds: ["child"],
				opacity: 1,
				blendMode: "normal",
				transform: { ...createIdentityTransform(), x: 300 },
			},
			child: {
				type: "image",
				id: "child",
				resourceUid: "file-1",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			},
		} as Record<string, AnyArtObject>;
		Object.assign(
			store.document,
			flatLayerList([
				{
					type: "layer",
					id: "layer",
					name: "layer",
					visible: true,
					locked: false,
					opacity: 1,
					blendMode: "normal",
					elementIds: ["group"],
				},
			]),
		);
		const spatial = new SpatialIndex(store);
		spatial.rebuildAllIndices();
		const selection = new PaplicoSelection(store, spatial);

		selection.selectElement("child");

		expect(store.selectionBounds).toMatchObject({ minX: 250, maxX: 350 });
	});
});

describe("PaplicoSelection: selecting an element at any depth", () => {
	it("should enter the group holding a child and select the child", () => {
		const { selection, store } = setupDocument();

		selection.selectElementInScope("child");

		expect(scopeIds(store)).toEqual(["group"]);
		expect(store.selectedElementIds).toEqual(["child"]);
	});

	it("should leave the editing scope to select a top-level element", () => {
		const { selection, store } = setupDocument();
		selection.enterEditingScope("group");

		selection.selectElementInScope("a1");

		expect(scopeIds(store)).toEqual([]);
		expect(store.selectedElementIds).toEqual(["a1"]);
	});

	it("should keep the layer scope an editing session opened", () => {
		const { selection, store } = setupDocument();
		store.editingScopeStack = [{ kind: "layer", id: "layer-a" }];

		selection.selectElementInScope("child");

		expect(scopeIds(store)).toEqual(["layer-a", "group"]);
	});

	it("should leave the scope alone for an element that is gone", () => {
		const { selection, store } = setupDocument();
		selection.enterEditingScope("group");

		selection.selectElementInScope("deleted");

		expect(scopeIds(store)).toEqual(["group"]);
	});

	it("should enter the group on another layer than the current one", () => {
		const { selection, store } = setupDocument();
		store.currentLayerId = "layer-b";

		selection.selectElementInScope("child");

		expect(store.currentLayerId).toBe("layer-a");
		expect(scopeIds(store)).toEqual(["group"]);
	});
});

/** `session-*` ids stand for layer scopes a session owns: closing one pops
 *  its own entry, exactly as the real sessions' teardown does. */
function setup(stack: string[]) {
	const store = {
		editingScopeStack: stack.map(
			(id): EditingScope => ({
				kind: id.startsWith("session-") ? "layer" : "element",
				id,
			}),
		),
		selectedElementIds: [],
		selectionBounds: null,
		// clear() writes the selection overlay through this channel.
		uiOverlayState: { overlays: {} },
		document: { ...flatLayerList([]), objects: {} },
	} as unknown as RendererState;

	const closeSession = vi.fn((scopeId: string) => {
		if (!scopeId.startsWith("session-")) return false;
		const idx = store.editingScopeStack.findLastIndex(
			(scope) => scope.id === scopeId,
		);
		if (idx >= 0) store.editingScopeStack.splice(idx, 1);
		return true;
	});

	const selection = new PaplicoSelection(
		store,
		{} as unknown as SpatialIndex,
		closeSession,
	);
	return { selection, closeSession, store };
}

/** Back layer "layer-a" holds a1, a2, a group with one child, and a locked and
 *  a hidden path. Front layer "layer-b" holds b1. */
function setupDocument() {
	const store = createRendererState();
	const path = (id: string, extra?: object) =>
		({
			type: "path",
			id,
			opacity: 1,
			visible: true,
			blendMode: "normal",
			segments: [],
			filters: [],
			transform: createIdentityTransform(),
			...extra,
		}) as unknown as AnyArtObject;
	const layer = (id: string, elementIds: string[]) => ({
		type: "layer" as const,
		id,
		name: id,
		visible: true,
		locked: false,
		opacity: 1,
		blendMode: "normal" as const,
		elementIds,
	});
	store.document.objects = {
		a1: path("a1"),
		a2: path("a2"),
		child: path("child"),
		group: { ...path("group"), type: "group", childIds: ["child"] },
		locked: path("locked", { locked: true }),
		hidden: path("hidden", { visible: false }),
		b1: path("b1"),
	} as Record<string, AnyArtObject>;
	Object.assign(
		store.document,
		flatLayerList([
			layer("layer-a", ["a1", "a2", "group", "locked", "hidden"]),
			layer("layer-b", ["b1"]),
		]),
	);
	store.currentLayerId = "layer-a";

	const spatial = new SpatialIndex(store);
	spatial.rebuildAllIndices();
	return { selection: new PaplicoSelection(store, spatial), store };
}

function scopeIds(store: RendererState): string[] {
	return store.editingScopeStack.map((scope) => scope.id);
}

import type { DragEndEvent, DragOverEvent } from "@dnd-kit/core";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	type FilterVisualRow,
	STACK_DROP_ID,
	useFilterPanelDragDrop,
} from "./useFilterPanelDragDrop";

const DEFAULT_ROWS: FilterVisualRow[] = [
	{
		kind: "top",
		id: "f-b",
		filterIndex: 1,
		isAppearance: false,
		canBeSubFilter: true,
	},
	{
		kind: "top",
		id: "f-a",
		filterIndex: 0,
		isAppearance: false,
		canBeSubFilter: true,
	},
];

function setup(visualRows: readonly FilterVisualRow[] = DEFAULT_ROWS) {
	const commands = {
		reorderFilter: vi.fn(),
		reorderSubFilter: vi.fn(),
		moveSubFilter: vi.fn(),
		promoteSubFilter: vi.fn(),
		demoteFilterToSubFilter: vi.fn(),
		insertAppearancePresetRef: vi.fn(),
	};
	const addLibraryPresetToDocument = vi.fn(() => "doc-uid");
	const uidToIndex = new Map<string, number>();
	for (const row of visualRows) {
		if (row.kind === "top") uidToIndex.set(row.id, row.filterIndex);
	}
	const hook = renderHook(() =>
		useFilterPanelDragDrop({
			commands,
			addLibraryPresetToDocument,
			uidToIndex,
			visualRows,
			selectedFilterIndex: null,
			setSelectedFilterIndex: vi.fn(),
		}),
	);
	return { commands, addLibraryPresetToDocument, hook };
}

function dragOver(
	activeId: string,
	overId: string,
	activeTop: number,
	deltaX = 0,
) {
	return {
		active: {
			id: activeId,
			rect: { current: { translated: { top: activeTop, height: 20 } } },
		},
		over: { id: overId, rect: { top: 100, height: 20 } },
		delta: { x: deltaX, y: 0 },
	} as unknown as DragOverEvent;
}

function dragEnd(activeId: string, overId: string | null, deltaX = 0) {
	return {
		active: { id: activeId },
		over: overId ? { id: overId } : null,
		delta: { x: deltaX, y: 0 },
	} as unknown as DragEndEvent;
}

describe("useFilterPanelDragDrop preset drags", () => {
	it("should insert a document preset ref after the row in the array when dropped above its center", () => {
		const { commands, hook } = setup();

		act(() =>
			hook.result.current.handleDragOver(dragOver("preset:ap-1", "f-b", 80)),
		);
		act(() => hook.result.current.handleDragEnd(dragEnd("preset:ap-1", "f-b")));

		expect(commands.insertAppearancePresetRef.mock.calls[0]).toEqual([
			"ap-1",
			2,
		]);
	});

	it("should insert before the row in the array when dropped below its center", () => {
		const { commands, hook } = setup();

		act(() =>
			hook.result.current.handleDragOver(dragOver("preset:ap-1", "f-a", 120)),
		);
		act(() => hook.result.current.handleDragEnd(dragEnd("preset:ap-1", "f-a")));

		expect(commands.insertAppearancePresetRef.mock.calls[0]).toEqual([
			"ap-1",
			0,
		]);
	});

	it("should copy a library preset into the document before inserting it", () => {
		const { commands, addLibraryPresetToDocument, hook } = setup();

		act(() =>
			hook.result.current.handleDragOver(
				dragOver("libpreset:lib-1", "f-a", 80),
			),
		);
		act(() =>
			hook.result.current.handleDragEnd(dragEnd("libpreset:lib-1", "f-a")),
		);

		expect(addLibraryPresetToDocument.mock.calls[0]).toEqual(["lib-1"]);
		expect(commands.insertAppearancePresetRef.mock.calls[0]).toEqual([
			"doc-uid",
			1,
		]);
	});

	it("should append the preset when dropped on the stack itself", () => {
		const { commands, hook } = setup();

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("preset:ap-1", STACK_DROP_ID)),
		);

		expect(commands.insertAppearancePresetRef.mock.calls[0]).toEqual([
			"ap-1",
			2,
		]);
	});

	it("should do nothing when a preset is dropped outside the stack", () => {
		const { commands, hook } = setup();

		act(() => hook.result.current.handleDragEnd(dragEnd("preset:ap-1", null)));
		act(() =>
			hook.result.current.handleDragEnd(dragEnd("preset:ap-1", "preset:ap-2")),
		);

		expect(commands.insertAppearancePresetRef).not.toHaveBeenCalled();
		expect(commands.reorderFilter).not.toHaveBeenCalled();
	});
});

describe("useFilterPanelDragDrop X-position nesting", () => {
	// Visual order (top to bottom):
	//   fill (index 2)
	//     sf:blur (subIndex 0)
	//   stroke (index 1)
	//   shadow (index 0, top-level nestable)
	const NESTED_ROWS: FilterVisualRow[] = [
		{
			kind: "top",
			id: "fill",
			filterIndex: 2,
			isAppearance: true,
			canBeSubFilter: false,
		},
		{ kind: "sub", id: "sf:blur", filterIndex: 2, subIndex: 0 },
		{
			kind: "top",
			id: "stroke",
			filterIndex: 1,
			isAppearance: true,
			canBeSubFilter: false,
		},
		{
			kind: "top",
			id: "shadow",
			filterIndex: 0,
			isAppearance: false,
			canBeSubFilter: true,
		},
	];

	it("should move a sub-filter into another empty appearance when kept indented", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragOver(dragOver("sf:blur", "stroke", 120, 0)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "stroke",
			position: "after",
			depth: 1,
			targetAppearanceUid: "stroke",
		});

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("sf:blur", "stroke", 0)),
		);
		expect(commands.moveSubFilter.mock.calls[0]).toEqual([2, 0, 1, 0]);
	});

	it("should promote a sub-filter to top-level below another appearance when dragged left", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragOver(
				dragOver("sf:blur", "stroke", 120, -16),
			),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "stroke",
			position: "after",
			depth: 0,
		});

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("sf:blur", "stroke", -16)),
		);
		expect(commands.promoteSubFilter.mock.calls[0]).toEqual([2, 0, 1]);
	});

	it("should promote a sub-filter to top-level above its own appearance", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragOver(dragOver("sf:blur", "fill", 80, 0)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "fill",
			position: "before",
			depth: 0,
		});

		act(() => hook.result.current.handleDragEnd(dragEnd("sf:blur", "fill", 0)));
		expect(commands.promoteSubFilter.mock.calls[0]).toEqual([2, 0, 3]);
	});

	it("should promote a sub-filter when dragged straight left on itself", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragMove(
				dragOver("sf:blur", "sf:blur", 100, -16),
			),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "sf:blur",
			position: "after",
			depth: 0,
		});

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("sf:blur", "sf:blur", -16)),
		);
		expect(commands.promoteSubFilter.mock.calls[0]).toEqual([2, 0, 2]);
	});

	it("should demote a top-level nestable filter into an appearance when dragged right", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragMove(dragOver("shadow", "stroke", 120, 16)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "stroke",
			position: "after",
			depth: 1,
			targetAppearanceUid: "stroke",
		});

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("shadow", "stroke", 16)),
		);
		expect(commands.demoteFilterToSubFilter.mock.calls[0]).toEqual([0, 1, 0]);
	});

	it("should demote a top-level filter into the appearance above it when dragged straight right on itself", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragMove(dragOver("shadow", "shadow", 100, 16)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "stroke",
			position: "after",
			depth: 1,
			targetAppearanceUid: "stroke",
		});

		act(() =>
			hook.result.current.handleDragEnd(dragEnd("shadow", "shadow", 16)),
		);
		expect(commands.demoteFilterToSubFilter.mock.calls[0]).toEqual([0, 1, 0]);
	});

	it("should keep a top-level filter at top-level when dragged vertically without indent", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragOver(dragOver("shadow", "fill", 80, 0)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "fill",
			position: "before",
			depth: 0,
		});

		act(() => hook.result.current.handleDragEnd(dragEnd("shadow", "fill", 0)));
		expect(commands.reorderFilter.mock.calls[0]).toEqual([0, 2]);
		expect(commands.demoteFilterToSubFilter).not.toHaveBeenCalled();
	});

	it("should never demote a non-nestable filter even when dragged right", () => {
		const { commands, hook } = setup(NESTED_ROWS);

		act(() =>
			hook.result.current.handleDragOver(dragOver("stroke", "fill", 120, 24)),
		);
		// Dropping stroke right below fill is a no-op because stroke is already below fill
		expect(hook.result.current.dropIndicator).toBeNull();

		act(() => hook.result.current.handleDragEnd(dragEnd("stroke", "fill", 24)));
		expect(commands.demoteFilterToSubFilter).not.toHaveBeenCalled();
		expect(commands.reorderFilter).not.toHaveBeenCalled();
	});

	it("should insert at the top (highest draw order) of a populated appearance when dropped onto its header", () => {
		// fill has subFilters: [sf:first (0), sf:second (1)] -> visual order: sf:second, sf:first
		const POPULATED_ROWS: FilterVisualRow[] = [
			{
				kind: "top",
				id: "fill",
				filterIndex: 1,
				isAppearance: true,
				canBeSubFilter: false,
			},
			{ kind: "sub", id: "sf:second", filterIndex: 1, subIndex: 1 },
			{ kind: "sub", id: "sf:first", filterIndex: 1, subIndex: 0 },
			{
				kind: "top",
				id: "shadow",
				filterIndex: 0,
				isAppearance: false,
				canBeSubFilter: true,
			},
		];
		const { commands, hook } = setup(POPULATED_ROWS);

		// Dropping on upper half of fill while indented right still targets top of fill (toSubIndex = 2)
		act(() =>
			hook.result.current.handleDragMove(dragOver("shadow", "fill", 80, 16)),
		);
		expect(hook.result.current.dropIndicator).toEqual({
			overId: "fill",
			position: "after",
			depth: 1,
			targetAppearanceUid: "fill",
		});

		act(() => hook.result.current.handleDragEnd(dragEnd("shadow", "fill", 16)));
		expect(commands.demoteFilterToSubFilter.mock.calls[0]).toEqual([0, 1, 2]);
	});

	it("should reorder sub-filters in reversed (topmost-painted first) visual order", () => {
		const POPULATED_ROWS: FilterVisualRow[] = [
			{
				kind: "top",
				id: "fill",
				filterIndex: 0,
				isAppearance: true,
				canBeSubFilter: false,
			},
			{ kind: "sub", id: "sf:second", filterIndex: 0, subIndex: 1 },
			{ kind: "sub", id: "sf:first", filterIndex: 0, subIndex: 0 },
		];
		const { commands, hook } = setup(POPULATED_ROWS);

		// Drag sf:first (0) above sf:second (1) -> reorderSubFilter(0, 0, 1)
		act(() =>
			hook.result.current.handleDragOver(
				dragOver("sf:first", "sf:second", 80, 0),
			),
		);
		act(() =>
			hook.result.current.handleDragEnd(dragEnd("sf:first", "sf:second", 0)),
		);
		expect(commands.reorderSubFilter.mock.calls[0]).toEqual([0, 0, 1]);
	});
});

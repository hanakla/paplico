import {
	type CollisionDetection,
	closestCenter,
	type DragEndEvent,
	type DragMoveEvent,
	type DragOverEvent,
	KeyboardSensor,
	type Modifier,
	MouseSensor,
	pointerWithin,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useMemo, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import {
	LIBRARY_PRESET_DRAG_PREFIX,
	PRESET_DRAG_PREFIX,
} from "./AppearancePresetList";
import type { FilterDropIndicator } from "./types";

/**
 * Droppable id of the whole stack. A preset dropped here lands at the end,
 * which is the only way in when the stack has no rows to aim at.
 */
export const STACK_DROP_ID = "drop:stack";

/** Matches Tailwind `pl-4` sub-filter indent. */
const SUB_FILTER_INDENT_PX = 16;
const SUB_FILTER_INDENT_THRESHOLD_PX = SUB_FILTER_INDENT_PX / 2;

export type FilterVisualRow =
	| {
			kind: "top";
			id: string;
			filterIndex: number;
			isAppearance: boolean;
			canBeSubFilter: boolean;
	  }
	| {
			kind: "sub";
			id: string;
			filterIndex: number;
			subIndex: number;
	  };

type DropAction =
	| { type: "reorderFilter"; fromIndex: number; toIndex: number }
	| {
			type: "reorderSubFilter";
			filterIndex: number;
			fromSubIndex: number;
			toSubIndex: number;
	  }
	| {
			type: "moveSubFilter";
			fromFilterIndex: number;
			fromSubIndex: number;
			toFilterIndex: number;
			toSubIndex: number;
	  }
	| {
			type: "promoteSubFilter";
			fromFilterIndex: number;
			fromSubIndex: number;
			toFilterIndex: number;
	  }
	| {
			type: "demoteFilterToSubFilter";
			fromFilterIndex: number;
			toFilterIndex: number;
			toSubIndex: number;
	  };

type ResolvedDropPlan = {
	action: DropAction;
	indicator: NonNullable<FilterDropIndicator>;
};

export function useFilterPanelDragDrop(deps: {
	commands: {
		reorderFilter: (fromIndex: number, toIndex: number) => void;
		reorderSubFilter: (
			filterIndex: number,
			fromSubIndex: number,
			toSubIndex: number,
		) => void;
		moveSubFilter: (
			sourceFilterIndex: number,
			sourceSubIndex: number,
			targetFilterIndex: number,
			targetSubIndex?: number,
		) => void;
		promoteSubFilter: (
			sourceFilterIndex: number,
			sourceSubIndex: number,
			targetFilterIndex: number,
		) => void;
		demoteFilterToSubFilter: (
			sourceFilterIndex: number,
			targetFilterIndex: number,
			targetSubIndex?: number,
		) => void;
		insertAppearancePresetRef: (presetUid: string, index: number) => void;
	};
	/** Copies a library preset into the document; returns the document uid. */
	addLibraryPresetToDocument: (libraryUid: string) => string | null;
	uidToIndex: Map<string, number>;
	visualRows: readonly FilterVisualRow[];
	selectedFilterIndex: number | null;
	setSelectedFilterIndex: (i: number | null) => void;
}) {
	const [dropIndicator, setDropIndicator] =
		useState<FilterDropIndicator | null>(null);

	const customCollision = useMemo<CollisionDetection>(
		() => (args) => {
			const activeId = String(args.active.id);

			// A preset row drops between top-level rows, and onto the stack
			// itself when there is no row to aim at.
			if (isPresetDragId(activeId)) {
				const rows = closestCenter({
					...args,
					droppableContainers: args.droppableContainers.filter(
						(c) =>
							!isPresetDragId(String(c.id)) && !isSecondaryDropId(String(c.id)),
					),
				});
				if (rows.length > 0) return rows;
				return pointerWithin({
					...args,
					droppableContainers: args.droppableContainers.filter(
						(c) => c.id === STACK_DROP_ID,
					),
				});
			}

			const isNestable =
				activeId.startsWith("sf:") ||
				Boolean(args.active.data.current?.nestable);

			if (isNestable) {
				return closestCenter({
					...args,
					droppableContainers: args.droppableContainers.filter((c) => {
						const id = String(c.id);
						return !isPresetDragId(id) && !id.startsWith("drop:");
					}),
				});
			}

			return closestCenter({
				...args,
				droppableContainers: args.droppableContainers.filter((c) => {
					const id = String(c.id);
					return !isPresetDragId(id) && !isSecondaryDropId(id);
				}),
			});
		},
		[],
	);

	const updateDropIndicator = useEventCallback(
		(event: DragOverEvent | DragMoveEvent) => {
			const { over, active, delta } = event;
			if (!over) {
				setDropIndicator(null);
				return;
			}

			const activeId = String(active.id);
			const overId = String(over.id);

			if (overId.startsWith("drop:")) {
				setDropIndicator(null);
				return;
			}

			const activeRect = active.rect.current.translated;
			const overRect = over.rect;
			if (!activeRect || !overRect) {
				setDropIndicator(null);
				return;
			}

			const activeCenterY = activeRect.top + activeRect.height / 2;
			const overCenterY = overRect.top + overRect.height / 2;
			const position = activeCenterY < overCenterY ? "before" : "after";

			if (isPresetDragId(activeId)) {
				if (activeId === overId) {
					setDropIndicator(null);
					return;
				}
				setDropIndicator({ overId, position, depth: 0 });
				return;
			}

			const plan = resolveFilterDrop(
				deps.visualRows,
				activeId,
				overId,
				position,
				delta?.x ?? 0,
			);
			setDropIndicator(plan?.indicator ?? null);
		},
	);

	const handleDragEnd = useEventCallback((event: DragEndEvent) => {
		const landedIndicator = dropIndicator;
		setDropIndicator(null);

		const { active, over, delta } = event;
		if (!over) return;

		const activeId = String(active.id);
		const overId = String(over.id);

		// Preset row drag: insert a ref before / after the row it landed on,
		// or at the end when it landed on the stack itself
		if (isPresetDragId(activeId)) {
			if (activeId === overId) return;
			const index = presetDropIndex(overId, landedIndicator, deps.uidToIndex);
			if (index == null) return;
			const presetUid = activeId.startsWith(LIBRARY_PRESET_DRAG_PREFIX)
				? deps.addLibraryPresetToDocument(
						activeId.slice(LIBRARY_PRESET_DRAG_PREFIX.length),
					)
				: activeId.slice(PRESET_DRAG_PREFIX.length);
			if (!presetUid) return;
			deps.commands.insertAppearancePresetRef(presetUid, index);
			return;
		}

		const activeRect = active.rect?.current?.translated;
		const overRect = over.rect;
		const position: "before" | "after" =
			landedIndicator?.overId === overId
				? landedIndicator.position
				: activeRect && overRect
					? activeRect.top + activeRect.height / 2 <
						overRect.top + overRect.height / 2
						? "before"
						: "after"
					: "after";

		const plan = resolveFilterDrop(
			deps.visualRows,
			activeId,
			overId,
			position,
			delta?.x ?? 0,
		);
		if (!plan) return;

		switch (plan.action.type) {
			case "reorderFilter": {
				const { fromIndex, toIndex } = plan.action;
				deps.commands.reorderFilter(fromIndex, toIndex);
				if (deps.selectedFilterIndex === fromIndex) {
					deps.setSelectedFilterIndex(toIndex);
				} else if (deps.selectedFilterIndex !== null) {
					if (
						fromIndex < deps.selectedFilterIndex &&
						toIndex >= deps.selectedFilterIndex
					) {
						deps.setSelectedFilterIndex(deps.selectedFilterIndex - 1);
					} else if (
						fromIndex > deps.selectedFilterIndex &&
						toIndex <= deps.selectedFilterIndex
					) {
						deps.setSelectedFilterIndex(deps.selectedFilterIndex + 1);
					}
				}
				break;
			}
			case "reorderSubFilter":
				deps.commands.reorderSubFilter(
					plan.action.filterIndex,
					plan.action.fromSubIndex,
					plan.action.toSubIndex,
				);
				break;
			case "moveSubFilter":
				deps.commands.moveSubFilter(
					plan.action.fromFilterIndex,
					plan.action.fromSubIndex,
					plan.action.toFilterIndex,
					plan.action.toSubIndex,
				);
				break;
			case "promoteSubFilter": {
				const { fromFilterIndex, fromSubIndex, toFilterIndex } = plan.action;
				deps.commands.promoteSubFilter(
					fromFilterIndex,
					fromSubIndex,
					toFilterIndex,
				);
				if (
					deps.selectedFilterIndex !== null &&
					deps.selectedFilterIndex >= toFilterIndex
				) {
					deps.setSelectedFilterIndex(deps.selectedFilterIndex + 1);
				}
				break;
			}
			case "demoteFilterToSubFilter": {
				const { fromFilterIndex, toFilterIndex, toSubIndex } = plan.action;
				deps.commands.demoteFilterToSubFilter(
					fromFilterIndex,
					toFilterIndex,
					toSubIndex,
				);
				if (deps.selectedFilterIndex === fromFilterIndex) {
					deps.setSelectedFilterIndex(null);
				} else if (
					deps.selectedFilterIndex !== null &&
					deps.selectedFilterIndex > fromFilterIndex
				) {
					deps.setSelectedFilterIndex(deps.selectedFilterIndex - 1);
				}
				break;
			}
		}
	});

	const clearDropIndicator = useEventCallback(() => setDropIndicator(null));

	return {
		handleDragOver: updateDropIndicator,
		handleDragMove: updateDropIndicator,
		handleDragEnd,
		dropIndicator,
		customCollision,
		clearDropIndicator,
	};
}

export function resolveFilterDrop(
	visualRows: readonly FilterVisualRow[],
	activeId: string,
	overId: string,
	position: "before" | "after",
	deltaX: number,
): ResolvedDropPlan | null {
	const activeIdx = visualRows.findIndex((r) => r.id === activeId);
	const overIdx = visualRows.findIndex((r) => r.id === overId);
	if (activeIdx === -1 || overIdx === -1) return null;

	const activeRow = visualRows[activeIdx];
	const initialDepth: 0 | 1 = activeRow.kind === "sub" ? 1 : 0;
	const isNestable = activeRow.kind === "sub" || activeRow.canBeSubFilter;

	const projectedX = initialDepth * SUB_FILTER_INDENT_PX + deltaX;
	const desiredDepth: 0 | 1 =
		isNestable && projectedX >= SUB_FILTER_INDENT_THRESHOLD_PX ? 1 : 0;

	// Horizontal-only drag on the active row itself: allow un-nesting left or
	// nesting right into the immediately preceding appearance.
	const overRow = visualRows[overIdx];
	const dropIntoOverAppearance =
		activeId !== overId &&
		isNestable &&
		desiredDepth === 1 &&
		overRow.kind === "top" &&
		overRow.isAppearance &&
		!(
			activeRow.kind === "sub" &&
			activeRow.filterIndex === overRow.filterIndex &&
			position === "before"
		);

	let gapIndex = dropIntoOverAppearance
		? overIdx + 1
		: position === "before"
			? overIdx
			: overIdx + 1;
	let indicatorOverId = overId;
	let indicatorPosition: "before" | "after" = dropIntoOverAppearance
		? "after"
		: position;

	if (activeId === overId) {
		if (desiredDepth === initialDepth) return null;
		if (initialDepth === 1 && desiredDepth === 0) {
			gapIndex = overIdx + 1;
			indicatorOverId = overId;
			indicatorPosition = "after";
		} else {
			gapIndex = overIdx;
			const prev = visualRows[gapIndex - 1];
			if (!prev) return null;
			indicatorOverId = prev.id;
			indicatorPosition = "after";
		}
	}

	const prevRow = visualRows[gapIndex - 1];
	const nextRow = visualRows[gapIndex];

	let targetDepth: 0 | 1;
	let targetAppearanceIndex: number | null = null;

	if (!isNestable) {
		targetDepth = 0;
	} else {
		const minDepth: 0 | 1 = nextRow?.kind === "sub" ? 1 : 0;
		targetAppearanceIndex = prevRow
			? prevRow.kind === "sub"
				? prevRow.filterIndex
				: prevRow.isAppearance
					? prevRow.filterIndex
					: null
			: null;
		const maxDepth: 0 | 1 = targetAppearanceIndex !== null ? 1 : 0;
		targetDepth = Math.min(maxDepth, Math.max(minDepth, desiredDepth)) as 0 | 1;
	}

	if (targetDepth === 1) {
		if (targetAppearanceIndex === null || !prevRow) return null;
		// Sub-filters are displayed reversed (last-applied / topmost first), so:
		// - directly under the appearance header inserts at the end (highest draw order)
		// - below a sub-filter inserts right before it in the underlying array
		const toSubIndex =
			prevRow.kind === "sub"
				? prevRow.subIndex
				: nextRow?.kind === "sub" &&
						nextRow.filterIndex === targetAppearanceIndex
					? nextRow.subIndex + 1
					: 0;
		const targetAppearanceUid = visualRows.find(
			(r) => r.kind === "top" && r.filterIndex === targetAppearanceIndex,
		)?.id;

		if (
			activeRow.kind === "sub" &&
			activeRow.filterIndex === targetAppearanceIndex
		) {
			const finalSubIndex =
				activeRow.subIndex < toSubIndex ? toSubIndex - 1 : toSubIndex;
			if (finalSubIndex === activeRow.subIndex) return null;
			return {
				action: {
					type: "reorderSubFilter",
					filterIndex: targetAppearanceIndex,
					fromSubIndex: activeRow.subIndex,
					toSubIndex: finalSubIndex,
				},
				indicator: {
					overId: indicatorOverId,
					position: indicatorPosition,
					depth: 1,
					targetAppearanceUid,
				},
			};
		}

		if (activeRow.kind === "sub") {
			return {
				action: {
					type: "moveSubFilter",
					fromFilterIndex: activeRow.filterIndex,
					fromSubIndex: activeRow.subIndex,
					toFilterIndex: targetAppearanceIndex,
					toSubIndex,
				},
				indicator: {
					overId: indicatorOverId,
					position: indicatorPosition,
					depth: 1,
					targetAppearanceUid,
				},
			};
		}

		return {
			action: {
				type: "demoteFilterToSubFilter",
				fromFilterIndex: activeRow.filterIndex,
				toFilterIndex: targetAppearanceIndex,
				toSubIndex,
			},
			indicator: {
				overId: indicatorOverId,
				position: indicatorPosition,
				depth: 1,
				targetAppearanceUid,
			},
		};
	}

	// Top-level (depth 0): filters are displayed reversed, so the next top-level
	// row below this gap sits one slot earlier in the underlying array.
	const nextTopRow = visualRows
		.slice(gapIndex)
		.find(
			(r): r is Extract<FilterVisualRow, { kind: "top" }> => r.kind === "top",
		);
	const insertIndex = nextTopRow ? nextTopRow.filterIndex + 1 : 0;

	if (activeRow.kind === "sub") {
		return {
			action: {
				type: "promoteSubFilter",
				fromFilterIndex: activeRow.filterIndex,
				fromSubIndex: activeRow.subIndex,
				toFilterIndex: insertIndex,
			},
			indicator: {
				overId: indicatorOverId,
				position: indicatorPosition,
				depth: 0,
			},
		};
	}

	const fromIndex = activeRow.filterIndex;
	const toIndex = fromIndex < insertIndex ? insertIndex - 1 : insertIndex;
	if (toIndex === fromIndex) return null;

	return {
		action: {
			type: "reorderFilter",
			fromIndex,
			toIndex,
		},
		indicator: {
			overId: indicatorOverId,
			position: indicatorPosition,
			depth: 0,
		},
	};
}

function presetDropIndex(
	overId: string,
	landedIndicator: FilterDropIndicator | null,
	uidToIndex: Map<string, number>,
): number | null {
	if (overId === STACK_DROP_ID) return uidToIndex.size;
	const overIndex = uidToIndex.get(overId);
	if (overIndex == null) return null;
	// The stack is drawn last-applied first, so the slot above a row comes
	// after it in the array and the slot below comes before it.
	return landedIndicator?.overId === overId &&
		landedIndicator.position === "after"
		? overIndex
		: overIndex + 1;
}

function isPresetDragId(id: string): boolean {
	return (
		id.startsWith(PRESET_DRAG_PREFIX) ||
		id.startsWith(LIBRARY_PRESET_DRAG_PREFIX)
	);
}

function isSecondaryDropId(id: string): boolean {
	return id.startsWith("sf:") || id.startsWith("drop:");
}

export const restrictFilterDragToVertical: Modifier = ({
	active,
	transform,
}) => {
	if (active?.data.current?.nestable || String(active?.id).startsWith("sf:")) {
		return transform;
	}
	return { ...transform, x: 0 };
};

export const FILTER_DND_MODIFIERS = [restrictFilterDragToVertical];

export function useFilterPanelSensors() {
	return useSensors(
		useSensor(MouseSensor, {
			activationConstraint: { distance: 5 },
		}),
		useSensor(TouchSensor, {
			activationConstraint: { delay: 150, tolerance: 5 },
		}),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);
}

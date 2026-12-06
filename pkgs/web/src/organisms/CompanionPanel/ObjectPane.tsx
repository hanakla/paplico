import { closestCenter, DndContext, type DragEndEvent } from "@dnd-kit/core";
import {
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BlendMode, CompositionMode, Filter } from "@paplico/core/schema";
import {
	Bookmark,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	GripVertical,
	Plus,
	Trash2,
} from "lucide-react";
import { memo, useState } from "react";
import { Drawer } from "@/components/Drawer";
import { SimpleSelect } from "@/components/SimpleSelect";
import { Switch } from "@/components/Switch";
import {
	type CompanionAppearance,
	type CompanionCommand,
	type CompanionState,
	isCompanionPresetRef,
} from "@/feats/companion/companionProtocol";
import { useBlendModeItems } from "@/hooks/useBlendModeItems";
import { useCompositionModeItems } from "@/hooks/useCompositionModeItems";
import { type LocalizeKeys, useTranslation } from "@/locales";
import { AddFilterSheet } from "@/organisms/FilterPanel/AddFilterSheet";
import {
	FILTER_TEXT_KEYS,
	getFilterIcon,
} from "@/organisms/FilterPanel/constants";
import { FilterEffectControls } from "@/organisms/FilterPanel/FilterEffectControls";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";
import { SliderRow } from "./SliderRow";
import { DND_MODIFIERS, useCompanionSortSensors } from "./sortable";

/**
 * The appearance of whatever is selected on the host — the three blend settings
 * its own appearance panel offers, and the list of appearances stacked on it,
 * since those are the ones worth reaching for without the object in front of
 * you.
 */
export const ObjectPane = memo(function ObjectPane({
	state,
	onCommand,
}: {
	state: CompanionState;
	onCommand: (command: CompanionCommand) => void;
}) {
	const t = useTranslation();
	const blendModeItems = useBlendModeItems();
	const compositionModeItems = useCompositionModeItems();
	const [addSheetOpen, setAddSheetOpen] = useState(false);
	const sensors = useCompanionSortSensors();

	const handleOpacityChange = useEventCallback((value: number) => {
		onCommand({ type: "setElementOpacity", value });
	});

	const handleBlendModeChange = useEventCallback((value: string) => {
		onCommand({ type: "setElementBlendMode", blendMode: value as BlendMode });
	});

	const handleCompositionModeChange = useEventCallback((value: string) => {
		onCommand({
			type: "setElementCompositionMode",
			compositionMode: value as CompositionMode,
		});
	});

	const handleOpenAddSheet = useEventCallback(() => {
		setAddSheetOpen(true);
	});

	const handleAddFilter = useEventCallback((processor: string) => {
		setAddSheetOpen(false);
		onCommand({ type: "addFilter", processor });
	});

	const handleDragEnd = useEventCallback((event: DragEndEvent) => {
		const { active, over } = event;
		if (!over || active.id === over.id) return;

		const filters = state.selection?.filters;
		if (!filters) return;

		// Looked up in the array itself: moving to the dropped row's array index
		// lands on the same screen slot whichever way the list is drawn.
		const toIndex = filters.findIndex((filter) => filter.uid === over.id);
		if (toIndex === -1) return;

		onCommand({ type: "moveFilter", filterUid: String(active.id), toIndex });
	});

	const { selection } = state;
	if (!selection) {
		return (
			<p className="p-4 type-label text-muted-foreground text-center">
				{t("companion.nothingSelected")}
			</p>
		);
	}

	// selection.filters arrives first-applied first. The host's appearance panel
	// draws the topmost-painted one first, and a remote that disagreed with the
	// screen next to it would move the wrong row.
	const displayedFilters = selection.filters.toReversed();

	return (
		<div className="flex flex-col gap-4 p-3">
			<p className="type-label text-muted-foreground">
				{t("companion.selectedCount", { count: selection.count })}
			</p>

			<SliderRow
				label={t("filterPanel.opacity")}
				value={selection.opacity}
				display={`${Math.round(selection.opacity * 100)}%`}
				min={0}
				max={1}
				step={0.01}
				onValueChange={handleOpacityChange}
			/>

			<div className="flex flex-col gap-1">
				<span className="type-label text-muted-foreground">
					{t("filterPanel.blendMode")}
				</span>
				<SimpleSelect
					items={blendModeItems}
					value={selection.blendMode}
					onValueChange={handleBlendModeChange}
					className="h-11"
				/>
			</div>

			<div className="flex flex-col gap-1">
				<span className="type-label text-muted-foreground">
					{t("filterPanel.compositionMode")}
				</span>
				<SimpleSelect
					items={compositionModeItems}
					value={selection.compositionMode}
					onValueChange={handleCompositionModeChange}
					className="h-11"
				/>
			</div>

			<section className="flex flex-col gap-2">
				<h2 className="type-section text-muted-foreground">
					{t("companion.appearances")}
				</h2>

				{selection.filters.length === 0 ? (
					<p className="type-label text-muted-foreground py-2">
						{t("companion.noAppearances")}
					</p>
				) : (
					<DndContext
						sensors={sensors}
						collisionDetection={closestCenter}
						modifiers={DND_MODIFIERS}
						onDragEnd={handleDragEnd}
					>
						<SortableContext
							items={displayedFilters.map((filter) => filter.uid)}
							strategy={verticalListSortingStrategy}
						>
							<ul className="flex flex-col gap-2">
								{displayedFilters.map((entry, index) => (
									<AppearanceRow
										key={entry.uid}
										entry={entry}
										displayIndex={index}
										displayCount={displayedFilters.length}
										onCommand={onCommand}
									/>
								))}
							</ul>
						</SortableContext>
					</DndContext>
				)}

				<button
					type="button"
					onClick={handleOpenAddSheet}
					className="flex items-center gap-2 min-h-11 px-3 rounded-lg border border-border bg-muted/30 text-sm"
				>
					<Plus size={16} />
					{t("companion.addAppearance")}
				</button>

				{/* The host's own catalog sheet, in the bottom drawer the host uses for
				    it on a phone. The remote edits appearances on an element, never on
				    another appearance, hence isSubFilter={false}. */}
				<Drawer.Root
					open={addSheetOpen}
					swipeDirection="down"
					onOpenChange={setAddSheetOpen}
				>
					<Drawer.Content mode="bottom">
						{/* The catalog scrolls within the drawer; the pane behind it
						    must not grow to fit the list. */}
						<div className="flex flex-1 min-h-0 flex-col overflow-y-auto overscroll-contain">
							<AddFilterSheet isSubFilter={false} onAdd={handleAddFilter} />
						</div>
					</Drawer.Content>
				</Drawer.Root>
			</section>

			<AppearancePresetSection
				presets={state.appearancePresets}
				onCommand={onCommand}
			/>
		</div>
	);
});

/**
 * The document's presets, below the stack as on the host's appearance panel.
 * A tap puts a ref to the preset at the end of the stack, as a click there does.
 */
const AppearancePresetSection = memo(function AppearancePresetSection({
	presets,
	onCommand,
}: {
	presets: CompanionState["appearancePresets"];
	onCommand: (command: CompanionCommand) => void;
}) {
	const t = useTranslation();

	return (
		<section className="flex flex-col gap-2">
			<h2 className="type-section text-muted-foreground">
				{t("filterPanel.presetList")}
			</h2>

			{presets.length === 0 ? (
				<p className="type-label text-muted-foreground py-2">
					{t("filterPanel.presetNone")}
				</p>
			) : (
				<ul className="flex flex-col gap-2">
					{presets.map((preset) => (
						<AppearancePresetRow
							key={preset.uid}
							preset={preset}
							onCommand={onCommand}
						/>
					))}
				</ul>
			)}
		</section>
	);
});

const AppearancePresetRow = memo(function AppearancePresetRow({
	preset,
	onCommand,
}: {
	preset: CompanionState["appearancePresets"][number];
	onCommand: (command: CompanionCommand) => void;
}) {
	const handleClick = useEventCallback(() => {
		onCommand({ type: "addAppearancePresetRef", presetUid: preset.uid });
	});

	return (
		<li>
			<button
				type="button"
				onClick={handleClick}
				className="flex w-full items-center gap-2 min-h-11 px-3 rounded-lg border border-border bg-muted/30 text-sm"
			>
				<Bookmark size={16} className="shrink-0 text-accent" />
				<span className="truncate">{preset.name}</span>
			</button>
		</li>
	);
});

/**
 * One row of the stack. A preset ref gets the same switch, removal and moves as
 * a filter, but no controls: its filters belong to the preset, not the object.
 */
const AppearanceRow = memo(function AppearanceRow({
	entry,
	displayIndex,
	displayCount,
	onCommand,
}: {
	entry: CompanionAppearance;
	displayIndex: number;
	displayCount: number;
	onCommand: (command: CompanionCommand) => void;
}) {
	const t = useTranslation();
	const [expanded, setExpanded] = useState(false);
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id: entry.uid });

	const canMoveUp = displayIndex > 0;
	const canMoveDown = displayIndex < displayCount - 1;

	const handleToggleExpanded = useEventCallback(() => {
		setExpanded((prev) => !prev);
	});

	const handleEnabledChange = useEventCallback((enabled: boolean) => {
		onCommand({ type: "updateFilter", filterUid: entry.uid, enabled });
	});

	const handleRemove = useEventCallback(() => {
		onCommand({ type: "removeFilter", filterUid: entry.uid });
	});

	// Display index → array index: the list is drawn last-applied first, so a
	// step up the screen is a step forward through the array and a step down is
	// a step back.
	const arrayIndex = displayCount - 1 - displayIndex;

	const handleMoveUp = useEventCallback(() => {
		onCommand({
			type: "moveFilter",
			filterUid: entry.uid,
			toIndex: arrayIndex + 1,
		});
	});

	const handleMoveDown = useEventCallback(() => {
		onCommand({
			type: "moveFilter",
			filterUid: entry.uid,
			toIndex: arrayIndex - 1,
		});
	});

	const handleParamsUpdate = useEventCallback(
		(params: Record<string, unknown>) => {
			onCommand({ type: "updateFilter", filterUid: entry.uid, params });
		},
	);

	const presetRef = isCompanionPresetRef(entry) ? entry : null;
	// The controls read the host's own filter shape, and paramData crossed the
	// wire whole precisely so it still is one. Only its static type was widened
	// on the way, because the protocol cannot name every processor's params.
	const schemaFilter = presetRef ? null : (entry as unknown as Filter);

	return (
		<li
			ref={setNodeRef}
			style={{
				transform: CSS.Transform.toString(transform),
				transition,
				opacity: isDragging ? 0.5 : 1,
			}}
			className="rounded-lg border border-border bg-muted/30"
		>
			<div className="flex items-center">
				{/* The row itself opens the appearance's controls, so dragging starts
				    from a grip of its own rather than from the row surface. */}
				<button
					type="button"
					aria-label={t("companion.dragToReorder")}
					{...attributes}
					{...listeners}
					className="size-11 flex items-center justify-center shrink-0 text-muted-foreground touch-none cursor-grab active:cursor-grabbing"
				>
					<GripVertical size={16} />
				</button>
				<button
					type="button"
					onClick={handleToggleExpanded}
					className="flex-1 min-w-0 min-h-11 flex items-center gap-2 px-3 text-sm text-left"
				>
					{expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
					{presetRef && <Bookmark size={16} className="shrink-0 text-accent" />}
					<span
						className={twm(
							"truncate",
							presetRef?.name === null && "text-muted-foreground",
						)}
					>
						{getAppearanceName(entry, t)}
					</span>
				</button>
				<div className="size-11 flex items-center justify-center shrink-0">
					<Switch
						aria-label={t("companion.toggleAppearance")}
						checked={entry.enabled}
						onCheckedChange={handleEnabledChange}
					/>
				</div>
				<button
					type="button"
					aria-label={t("companion.removeAppearance")}
					onClick={handleRemove}
					className="size-11 flex items-center justify-center shrink-0 text-muted-foreground"
				>
					<Trash2 size={16} />
				</button>
			</div>

			{expanded && (
				<div className="flex items-center px-3">
					<button
						type="button"
						aria-label={t("companion.moveUp")}
						onClick={handleMoveUp}
						disabled={!canMoveUp}
						className="size-11 flex items-center justify-center shrink-0 text-muted-foreground disabled:opacity-30"
					>
						<ChevronUp size={16} />
					</button>
					<button
						type="button"
						aria-label={t("companion.moveDown")}
						onClick={handleMoveDown}
						disabled={!canMoveDown}
						className="size-11 flex items-center justify-center shrink-0 text-muted-foreground disabled:opacity-30"
					>
						<ChevronDown size={16} />
					</button>
				</div>
			)}

			{/* What the preset holds, topmost-painted first as the host's peek
			    lists it. */}
			{expanded && presetRef && presetRef.processors.length > 0 && (
				<ul className="px-3 pb-3 flex flex-col gap-1">
					{presetRef.processors.toReversed().map((processor, index) => (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: the list is read-only and redrawn whole, and one preset can hold the same filter twice
							key={index}
							className="flex items-center gap-2 min-h-8 type-label text-muted-foreground"
						>
							{getFilterIcon(processor)}
							<span className="truncate">{getFilterName(processor, t)}</span>
						</li>
					))}
				</ul>
			)}

			{expanded && schemaFilter && (
				<div
					className={twm(
						"px-3 pb-3 space-y-2 overflow-x-auto",
						!entry.enabled && "opacity-50",
					)}
				>
					<FilterEffectControls
						filter={schemaFilter}
						onUpdate={handleParamsUpdate}
					/>
				</div>
			)}
		</li>
	);
});

/** The label the host's appearance panel gives the same row. */
function getAppearanceName(
	entry: CompanionAppearance,
	t: ReturnType<typeof useTranslation>,
): string {
	if (isCompanionPresetRef(entry)) {
		return entry.name ?? t("filterPanel.presetMissing");
	}

	return getFilterName(entry.processor, t);
}

/** The same processor→name mapping the host's filter panel labels its rows
 *  with, falling back to the processor for one this build has no name for. */
function getFilterName(
	processor: string,
	t: ReturnType<typeof useTranslation>,
): string {
	const nameKey: LocalizeKeys | undefined =
		FILTER_TEXT_KEYS[processor as keyof typeof FILTER_TEXT_KEYS];
	return nameKey ? t(nameKey) : processor;
}

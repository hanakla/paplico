import { type DragEndEvent, useDndMonitor } from "@dnd-kit/core";
import {
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { SvgFilterGraphFilter } from "@paplico/core/filters";
import type {
	FillAppearance,
	Filter as FilterType,
	StrokeAppearance,
} from "@paplico/core/schema";
import { Eye, EyeOff, Trash2 } from "lucide-react";
import {
	type CSSProperties,
	memo,
	type ReactNode,
	useMemo,
	useRef,
} from "react";
import { ColorSwatch } from "@/components/ColorSwatch";
import { IconButton } from "@/components/IconButton";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";
import {
	AppearanceBaseControls,
	FillAppearanceControls,
	StrokeAppearanceControls,
} from "./AppearanceControls";
import { FilterInlineControls } from "./AppearanceInlineControls";
import { AppearanceSurface } from "./AppearanceSurface";
import { SvgFilterGraphControls } from "./ControlsSvgFilter";
import {
	FILTER_TEXT_KEYS,
	getAppearanceColor,
	getFilterIcon,
} from "./constants";
import { FilterBackdropToggle } from "./FilterBackdropToggle";
import { FilterEffectControls } from "./FilterEffectControls";
import { useFilterStack } from "./FilterStackContext";
import { SvgPrimitiveControls } from "./SvgPrimitiveControls";
import type { FilterDropIndicator } from "./types";

export const FilterItem = memo(function FilterItem({
	filter,
	index,
	sortableId,
	canBeSubFilter,
	isSelected,
	isOpen,
	selectedSubFilterUid,
	surfaceOpen,
	onSelect,
	onSelectSubFilter,
	onCloseSurface,
	dropIndicator,
}: {
	filter: FilterType;
	index: number;
	sortableId: string;
	canBeSubFilter: boolean;
	isSelected: boolean;
	isOpen: boolean;
	selectedSubFilterUid: string | null;
	surfaceOpen: boolean;
	onSelect: (index: number) => void;
	onSelectSubFilter: (uid: string) => void;
	onCloseSurface: () => void;
	dropIndicator: FilterDropIndicator;
}) {
	const stack = useFilterStack();
	const t = useTranslation();
	const { attributes, listeners, setNodeRef, transform, isDragging } =
		useSortable({ id: sortableId, data: { nestable: canBeSubFilter } });

	// The mouseup that drops this row also fires a click on it. Selecting on
	// that click would toggle the surface as if the row had been tapped.
	const skipNextClickRef = useRef(false);
	const markDropClick = useEventCallback(
		({ active, activatorEvent }: DragEndEvent) => {
			if (active.id !== sortableId) return;
			skipNextClickRef.current = activatorEvent instanceof MouseEvent;
		},
	);
	useDndMonitor({ onDragEnd: markDropClick, onDragCancel: markDropClick });

	const handleSelect = useEventCallback((e: React.MouseEvent) => {
		if (skipNextClickRef.current) {
			skipNextClickRef.current = false;
			return;
		}
		if (
			e.target instanceof Node &&
			e.currentTarget instanceof Node &&
			!e.currentTarget.contains(e.target)
		) {
			return;
		}
		onSelect(index);
	});

	const filterTextKey =
		FILTER_TEXT_KEYS[filter.processor as keyof typeof FILTER_TEXT_KEYS];
	const filterLabel = filterTextKey ? t(filterTextKey) : filter.processor;

	const dragStyle = {
		transform: isDragging ? CSS.Transform.toString(transform) : undefined,
		zIndex: isDragging ? 1 : undefined,
		opacity: isDragging ? 0.5 : undefined,
	} satisfies CSSProperties;

	const showIndicatorBefore =
		dropIndicator != null &&
		dropIndicator.overId === sortableId &&
		dropIndicator.position === "before";
	const showIndicatorAfter =
		dropIndicator != null &&
		dropIndicator.overId === sortableId &&
		dropIndicator.position === "after";
	const isAppearance =
		filter.processor === "fill" || filter.processor === "stroke";
	// Topmost-painted first, matching top-level displayedFilters
	const displayedSubFilters = useMemo(
		() =>
			((filter.subFilters ?? []) as FilterType[])
				.map((sf, si) => ({ subFilter: sf, originalIndex: si }))
				.toReversed(),
		[filter.subFilters],
	);
	const showNestedIndicatorAfterHeader =
		showIndicatorAfter && isAppearance && dropIndicator.depth === 1;
	const showTopIndicatorAfter =
		showIndicatorAfter && !showNestedIndicatorAfterHeader;
	const isNestTarget =
		isAppearance && dropIndicator?.targetAppearanceUid === filter.uid;
	const appearanceColor = isAppearance
		? getAppearanceColor(filter as FillAppearance | StrokeAppearance)
		: null;
	const showsInlineControls = isAppearance || filter.processor === "content";

	const updateFilter = useEventCallback((params: Record<string, unknown>) =>
		stack.updateFilter(index, { params }),
	);

	const paramsContent = (
		<div className="space-y-2">
			<FilterBackdropToggle filter={filter} filterIndex={index} />

			{filter.processor === "fill" && (
				<FillAppearanceControls
					filter={filter as FillAppearance}
					index={index}
				/>
			)}

			{filter.processor === "stroke" && (
				<StrokeAppearanceControls
					filter={filter as StrokeAppearance}
					index={index}
				/>
			)}

			{filter.processor === "content" && (
				<AppearanceBaseControls filter={filter} index={index} />
			)}

			<FilterEffectControls filter={filter} onUpdate={updateFilter} />

			{filter.processor === "svg:filter" ? (
				<SvgFilterGraphControls
					filter={filter as SvgFilterGraphFilter}
					onUpdate={updateFilter}
				/>
			) : (
				filter.processor.startsWith("svg:") && (
					<SvgPrimitiveControls filter={filter} onUpdate={updateFilter} />
				)
			)}
		</div>
	);

	return (
		<>
			{showIndicatorBefore && (
				<div
					className={twm(
						"h-0.5 bg-accent rounded-full",
						dropIndicator.depth === 1 ? "ml-5 mr-1" : "mx-1",
					)}
				/>
			)}
			<div
				className={twm(
					"rounded transition-colors",
					isNestTarget ? "bg-accent/15 ring-1 ring-accent/30" : "",
				)}
			>
				<AppearanceSurface.Root
					open={isOpen && !isDragging}
					onSheetDismiss={onCloseSurface}
				>
					{/* biome-ignore lint/a11y/useKeyWithClickEvents: dnd-kit sortable item */}
					{/* biome-ignore lint/a11y/noStaticElementInteractions: dnd-kit sortable item */}
					<div
						ref={setNodeRef}
						style={dragStyle}
						{...attributes}
						{...listeners}
						onClick={handleSelect}
						className="relative rounded"
					>
						<AppearanceSurface.Trigger>
							<div
								className={`flex h-6 items-center justify-between rounded px-2 transition-colors text-foreground ${
									isSelected ? "bg-accent/30" : "hover:bg-accent/20"
								}`}
							>
								<div className="flex min-w-0 items-center gap-1.5">
									{getFilterIcon(filter.processor)}

									<span className="truncate text-xs font-medium">
										{filterLabel}
									</span>

									{appearanceColor && (
										<ColorSwatch
											color={appearanceColor.color}
											variant={appearanceColor.variant}
											size={14}
											className="ml-0.5"
										/>
									)}
								</div>

								<div
									className="flex shrink-0 items-center gap-0.5"
									onPointerDown={(e) => e.stopPropagation()}
								>
									<IconButton
										$size="xs"
										$variant="ghost"
										onClick={() =>
											stack.updateFilter(index, {
												enabled: filter.enabled === false,
											})
										}
									>
										{filter.enabled === false ? (
											<EyeOff size={12} />
										) : (
											<Eye size={12} />
										)}
									</IconButton>
									{filter.processor !== "content" && (
										<IconButton
											$size="xs"
											$variant="ghost"
											onClick={() => stack.removeFilter(index)}
										>
											<Trash2 size={12} />
										</IconButton>
									)}
								</div>
							</div>
						</AppearanceSurface.Trigger>
					</div>
					{showsInlineControls && (
						<div
							className={twm("mt-0.5 pl-6.5 pr-2", isDragging && "invisible")}
						>
							<FilterInlineControls filter={filter} index={index} />
						</div>
					)}
					<AppearanceSurface.Content
						title={
							<>
								{getFilterIcon(filter.processor)}
								<span className="truncate">{filterLabel}</span>
							</>
						}
					>
						{paramsContent}
					</AppearanceSurface.Content>
				</AppearanceSurface.Root>

				{/* Sub-filter rows: sortable within and across appearances */}
				{isAppearance && (
					<SubFilterDropZone hasSubFilters={!!filter.subFilters?.length}>
						{showNestedIndicatorAfterHeader && (
							<div className="h-0.5 bg-accent rounded-full mx-1" />
						)}
						<SortableContext
							items={displayedSubFilters.map(
								({ subFilter }) => `sf:${subFilter.uid}`,
							)}
							strategy={verticalListSortingStrategy}
						>
							{displayedSubFilters.map(({ subFilter, originalIndex }) => (
								<SubFilterRow
									key={subFilter.uid}
									subFilter={subFilter}
									parentFilterIndex={index}
									subFilterIndex={originalIndex}
									isSelected={selectedSubFilterUid === subFilter.uid}
									isOpen={surfaceOpen && selectedSubFilterUid === subFilter.uid}
									onSelect={onSelectSubFilter}
									onCloseSurface={onCloseSurface}
									dropIndicator={dropIndicator}
								/>
							))}
						</SortableContext>
					</SubFilterDropZone>
				)}
			</div>
			{showTopIndicatorAfter && (
				<div className="h-0.5 bg-accent rounded-full mx-1" />
			)}
		</>
	);
});

function SubFilterDropZone({
	hasSubFilters,
	children,
}: {
	hasSubFilters: boolean;
	children: ReactNode;
}) {
	return (
		<div
			className={twm(
				"space-y-0.5 rounded transition-colors",
				hasSubFilters ? "pl-4 py-1" : "pl-4",
			)}
		>
			{children}
		</div>
	);
}

export const SubFilterRow = memo(function SubFilterRow({
	subFilter,
	parentFilterIndex,
	subFilterIndex,
	isSelected,
	isOpen,
	onSelect,
	onCloseSurface,
	dropIndicator,
}: {
	subFilter: FilterType;
	parentFilterIndex: number;
	subFilterIndex: number;
	isSelected: boolean;
	isOpen: boolean;
	onSelect: (uid: string) => void;
	onCloseSurface: () => void;
	dropIndicator: FilterDropIndicator;
}) {
	const stack = useFilterStack();
	const t = useTranslation();
	const uid = subFilter.uid;
	const sortableId = `sf:${uid}`;
	const { attributes, listeners, setNodeRef, transform, isDragging } =
		useSortable({ id: sortableId, data: { nestable: true } });

	const skipNextClickRef = useRef(false);
	const markDropClick = useEventCallback(
		({ active, activatorEvent }: DragEndEvent) => {
			if (active.id !== sortableId) return;
			skipNextClickRef.current = activatorEvent instanceof MouseEvent;
		},
	);
	useDndMonitor({ onDragEnd: markDropClick, onDragCancel: markDropClick });

	const handleSelect = useEventCallback((e: React.MouseEvent) => {
		if (skipNextClickRef.current) {
			skipNextClickRef.current = false;
			return;
		}
		if (
			e.target instanceof Node &&
			e.currentTarget instanceof Node &&
			!e.currentTarget.contains(e.target)
		) {
			return;
		}
		onSelect(uid);
	});

	const updateSubFilterParams = useEventCallback(
		(params: Record<string, unknown>) =>
			stack.updateSubFilterParams(parentFilterIndex, subFilterIndex, params),
	);

	const style = {
		transform: isDragging ? CSS.Transform.toString(transform) : undefined,
		zIndex: isDragging ? 1 : undefined,
		opacity: isDragging ? 0.5 : undefined,
	} satisfies CSSProperties;

	const showIndicatorBefore =
		dropIndicator != null &&
		dropIndicator.overId === sortableId &&
		dropIndicator.position === "before";
	const showIndicatorAfter =
		dropIndicator != null &&
		dropIndicator.overId === sortableId &&
		dropIndicator.position === "after";

	const filterTextKey =
		FILTER_TEXT_KEYS[subFilter.processor as keyof typeof FILTER_TEXT_KEYS];
	const subFilterLabel = filterTextKey ? t(filterTextKey) : subFilter.processor;

	return (
		<div ref={setNodeRef} style={style}>
			{showIndicatorBefore && (
				<div
					className={twm(
						"h-0.5 bg-accent rounded-full",
						dropIndicator.depth === 0 ? "-ml-3 mr-1" : "mx-1",
					)}
				/>
			)}
			<AppearanceSurface.Root
				open={isOpen && !isDragging}
				onSheetDismiss={onCloseSurface}
			>
				<AppearanceSurface.Trigger>
					{/* biome-ignore lint/a11y/useKeyWithClickEvents: dnd-kit sortable item */}
					{/* biome-ignore lint/a11y/noStaticElementInteractions: dnd-kit sortable item */}
					<div
						{...attributes}
						{...listeners}
						onClick={handleSelect}
						className={twm(
							"flex h-6 items-center justify-between px-2 rounded transition-colors text-foreground",
							isSelected ? "bg-accent/30 font-medium" : "hover:bg-accent/20",
							subFilter.enabled === false ? "opacity-50" : "",
						)}
					>
						<div className="flex min-w-0 items-center gap-1.5">
							{getFilterIcon(subFilter.processor)}
							<span className="truncate type-value">{subFilterLabel}</span>
						</div>
						<div
							className="flex shrink-0 items-center gap-0.5"
							onPointerDown={(e) => e.stopPropagation()}
						>
							<IconButton
								$size="xs"
								$variant="ghost"
								onClick={(e) => {
									e.stopPropagation();
									stack.updateSubFilter(parentFilterIndex, subFilterIndex, {
										enabled: subFilter.enabled === false,
									});
								}}
							>
								{subFilter.enabled === false ? (
									<EyeOff size={12} />
								) : (
									<Eye size={12} />
								)}
							</IconButton>
							<IconButton
								$size="xs"
								$variant="ghost"
								onClick={(e) => {
									e.stopPropagation();
									stack.removeSubFilter(parentFilterIndex, subFilterIndex);
								}}
							>
								<Trash2 size={12} />
							</IconButton>
						</div>
					</div>
				</AppearanceSurface.Trigger>
				<AppearanceSurface.Content
					title={
						<>
							{getFilterIcon(subFilter.processor)}
							<span className="truncate">{subFilterLabel}</span>
						</>
					}
				>
					<div className="space-y-2">
						<FilterEffectControls
							filter={subFilter}
							onUpdate={updateSubFilterParams}
						/>
					</div>
				</AppearanceSurface.Content>
			</AppearanceSurface.Root>
			{showIndicatorAfter && (
				<div
					className={twm(
						"h-0.5 bg-accent rounded-full",
						dropIndicator.depth === 0 ? "-ml-3 mr-1" : "mx-1",
					)}
				/>
			)}
		</div>
	);
});

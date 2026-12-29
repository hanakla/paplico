import { Menu as BUIMenu } from "@base-ui/react/menu";
import {
	closestCenter,
	DndContext,
	type DragEndEvent,
	type DragMoveEvent,
	type DragOverEvent,
	KeyboardSensor,
	type Modifier,
	MouseSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	hasSortableData,
	SortableContext,
	type SortingStrategy,
	sortableKeyboardCoordinates,
	useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { PaplicoSelection } from "@paplico/core";
import {
	collectLayerDescendantIds,
	createDefaultLayer,
	createDefaultLayerFolder,
	findLayerParentId,
	type LayerListView,
	type LayerNodePlacement,
	type LayerTreeView,
	listLayerTreeChildren,
	placementBesideLayerNode,
} from "@paplico/core/document";
import type { CustomElement } from "@paplico/core/schema";
import {
	type AnyArtObject,
	type BlendMode,
	type Group,
	getContainerChildIds,
	isBlend,
	isCompoundPath,
	isGroup,
	isLayer,
	isLayerFolder,
	isMesh,
	type LayerNode,
	TRANSIENT_LAYER_KIND,
} from "@paplico/core/schema";
import { calculateElementBounds } from "@paplico/core/utils";
import { isScene3DElement, SCENE3D_TYPE } from "@paplico/ext-scene3d";
import {
	ArrowLeft,
	Blend,
	Box,
	Check,
	ChevronDown,
	ChevronRight,
	Combine,
	Crop,
	Eclipse,
	Ellipsis,
	Eye,
	EyeOff,
	Folder,
	FolderPlus,
	FunnelX,
	Grid3x3,
	Group as GroupIcon,
	Image as ImageIcon,
	Layers,
	List,
	ListTree,
	Lock,
	LockOpen,
	type LucideIcon,
	PenTool,
	Plus,
	Puzzle,
	Repeat2,
	Spline,
	Squircle,
	Trash2,
	Type,
	X,
} from "lucide-react";
import {
	memo,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type Snapshot, useSnapshot } from "valtio";
import { FakeInput } from "@/components/FakeInput";
import { FakeSelect } from "@/components/FakeSelect";
import { IconButton } from "@/components/IconButton";
import { Menu } from "@/components/Menu";
import { Tooltip } from "@/components/Tooltip";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useArtObject } from "@/hooks/paplico/useArtObject";
import { useIsElementSelected } from "@/hooks/paplico/useIsElementSelected";
import { setLayerPanelMode, useAppConfig } from "@/hooks/useAppConfig";
import { useBlendModeItems } from "@/hooks/useBlendModeItems";
import { type LocalizeKeys, useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";

/**
 * Keeps every row still during a drag, the dragged row's own space included.
 * A drop is judged by where the rows were measured, so a row that slid away
 * to preview the new order could not be dropped into where it is seen.
 */
const keepRowsStill: SortingStrategy = () => null;

export function LayerPanel() {
	const paplico = usePaplico();
	const { uiState: store, commands } = paplico;
	const isReadonly = paplico.isReadonly;

	const snap = useSnapshot(store);
	const t = useTranslation();
	const appSnap = useAppConfig();
	const isSimpleMode = appSnap.layerPanelMode === "simple";

	const {
		updateDropIndicator,
		handleDragEnd,
		dropIndicator,
		clearDropIndicator,
	} = useLayerPanelDragDrop({
		commands,
		document: {
			layerNodes: snap.document.layerNodes,
			layerTree: snap.document.layerTree,
			objects: snap.document.objects as Record<string, AnyArtObject>,
		},
	});

	const {
		handleAddLayer,
		handleAddFolder,
		handleSelectLayer,
		handleSelectElement,
		handleRenameLayer,
		handleUpdateBlendMode,
		handleUpdateOpacity,
		blendTarget,
	} = useLayerPanelOperations({
		commands,
		selection: paplico.selection,
		document: {
			layerNodes: snap.document.layerNodes,
			objects: snap.document.objects as Record<string, AnyArtObject>,
		},
		selectedElementIds: snap.selectedElementIds,
		currentLayerId: snap.currentLayerId,
		t,
	});

	const [expandedLayerIds, setExpandedLayerIds] = useState<Set<string>>(
		() => new Set(snap.currentLayerId ? [snap.currentLayerId] : []),
	);
	const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
	const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(
		() => new Set(),
	);

	const snappedObjects = snap.document.objects as Record<string, AnyArtObject>;
	const drawableLayers = useMemo(
		() => Object.values(snap.document.layerNodes).filter(isLayer),
		[snap.document.layerNodes],
	);

	const scrollContainerRef = useRef<HTMLDivElement>(null);

	// Depend on the first selected id's VALUE, not the snapshot array: document
	// mutations (e.g. visibility toggles) recreate the array with identical
	// contents, and scrolling on those would yank the panel back to the
	// selection even though it didn't change.
	const firstSelectedId = snap.selectedElementIds[0] as string | undefined;

	// Rows the panel opened by itself to show the selected element. They close
	// again when the selection moves on; a row the user toggles leaves the set,
	// so the user's own choice stays.
	const autoOpenedRowIds = useRef({
		layerIds: new Set<string>(),
		folderIds: new Set<string>(),
		containerIds: new Set<string>(),
	});

	const openRowsLeadingToSelection = useEventCallback(() => {
		const path = firstSelectedId
			? findRowsLeadingToElement(
					{
						roots: drawableLayers,
						layerTree: snap.document.layerTree,
						objects: snappedObjects,
					},
					firstSelectedId,
				)
			: null;
		const layerIds = new Set(path ? [path.layerId] : []);
		const folderIds = new Set(path?.folderIds);
		const containerIds = new Set(path?.containerIds);
		const previous = autoOpenedRowIds.current;

		autoOpenedRowIds.current = {
			layerIds: layerIds
				.difference(expandedLayerIds)
				.union(previous.layerIds.intersection(layerIds)),
			folderIds: folderIds
				.intersection(collapsedFolderIds)
				.union(previous.folderIds.intersection(folderIds)),
			containerIds: containerIds
				.difference(expandedGroups)
				.union(previous.containerIds.intersection(containerIds)),
		};
		setExpandedLayerIds((current) =>
			current.difference(previous.layerIds).union(layerIds),
		);
		setCollapsedFolderIds((current) =>
			current.union(previous.folderIds).difference(folderIds),
		);
		setExpandedGroups((current) =>
			current.difference(previous.containerIds).union(containerIds),
		);
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: openRowsLeadingToSelection is stable (useEventCallback)
	useEffect(() => {
		openRowsLeadingToSelection();
		if (!firstSelectedId || !scrollContainerRef.current) return;

		const container = scrollContainerRef.current;
		const raf = requestAnimationFrame(() => {
			const target = container.querySelector(
				`[data-element-id="${globalThis.CSS.escape(firstSelectedId)}"]`,
			);
			target?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(raf);
	}, [firstSelectedId]);

	const handleRenameBlendTarget = useEventCallback(
		(name: string | undefined) => {
			handleRenameLayer(name ?? "");
		},
	);

	const handleBlendModeSelect = useEventCallback((value: string) => {
		handleUpdateBlendMode(value as BlendMode);
	});

	const handleOpacityInput = useEventCallback((val: string | undefined) => {
		if (val == null) return;
		const parsed = Number.parseFloat(val.trim());
		if (Number.isNaN(parsed)) return;
		handleUpdateOpacity(Math.min(100, Math.max(0, parsed)) / 100);
	});

	const toggleGroup = useEventCallback((groupId: string) => {
		autoOpenedRowIds.current.containerIds.delete(groupId);
		setExpandedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(groupId)) {
				next.delete(groupId);
			} else {
				next.add(groupId);
			}
			return next;
		});
	});

	const sensors = useLayerPanelSensors();

	const handleDeleteLayer = useEventCallback((layerId: string) =>
		commands.deleteLayer(layerId),
	);
	const handleToggleLayerVisibility = useEventCallback((layerId: string) =>
		commands.toggleLayerVisibility(layerId),
	);
	const handleToggleLayerLock = useEventCallback((layerId: string) =>
		commands.toggleLayerLock(layerId),
	);
	const handleToggleElementVisibility = useEventCallback(
		(layerId: string, elementId: string) =>
			commands.toggleElementVisibility(layerId, elementId),
	);
	const handleToggleElementLock = useEventCallback(
		(layerId: string, elementId: string) =>
			commands.toggleElementLock(layerId, elementId),
	);
	const handleRenameElement = useEventCallback(
		(layerId: string, elementId: string, name: string | undefined) =>
			commands.updateElement(layerId, elementId, { name }),
	);
	const handleRenameLayerById = useEventCallback(
		(layerId: string, name: string | undefined) =>
			commands.renameLayer(layerId, name ?? ""),
	);

	const toggleFolderExpansion = useEventCallback((folderId: string) => {
		autoOpenedRowIds.current.folderIds.delete(folderId);
		setCollapsedFolderIds((prev) =>
			prev.symmetricDifference(new Set([folderId])),
		);
	});

	const toggleLayerExpansion = useEventCallback((layerId: string) => {
		autoOpenedRowIds.current.layerIds.delete(layerId);
		setExpandedLayerIds((prev) => {
			const next = new Set(prev);
			if (next.has(layerId)) {
				next.delete(layerId);
			} else {
				next.add(layerId);
			}
			return next;
		});
	});

	const editingScopeId = snap.editingScopeStack.at(-1)?.id ?? null;
	const scopeElement = editingScopeId
		? (snap.document.objects[editingScopeId] as AnyArtObject | undefined)
		: null;

	// While a mask is being edited the panel narrows to that mask's working
	// layer: everything else is dimmed out on the canvas and out of the tools'
	// reach, so listing it would only offer rows that do nothing.
	const maskEditOwnerId = snap.maskEditSession?.ownerId ?? null;
	const isMaskSession = maskEditOwnerId != null;
	const showsElementRows = !isSimpleMode || isMaskSession || !!scopeElement;

	const [filter, setFilter] = useState<LayerPanelFilter>(EMPTY_LAYER_FILTER);
	const isFiltering = filter.locked || filter.hidden;
	const filtered = useMemo(
		() =>
			isFiltering
				? filterLayerList(
						{
							roots: scopeElement
								? [
										{
											id: scopeElement.id,
											elementIds: getListedChildIds(scopeElement),
										},
									]
								: drawableLayers,
							layerList: scopeElement
								? undefined
								: (snap.document as LayerListView),
							objects: snappedObjects,
						},
						filter,
						showsElementRows,
					)
				: null,
		[
			isFiltering,
			scopeElement,
			drawableLayers,
			snap.document,
			snappedObjects,
			filter,
			showsElementRows,
		],
	);

	const openPathsToMatches = useEventCallback(() => {
		if (!filtered) return;
		// The editing scope's own row is the root there, and entering the scope
		// opens it already.
		if (!scopeElement) {
			setExpandedLayerIds((prev) => prev.union(filtered.openRootIds));
			setCollapsedFolderIds((prev) => prev.difference(filtered.openRootIds));
		}
		setExpandedGroups((prev) => prev.union(filtered.openElementIds));
	});

	// Opens the way down to every match when the conditions, the drawn rows or
	// the editing scope change, but not on document edits, so the rows stay
	// foldable afterwards.
	// biome-ignore lint/correctness/useExhaustiveDependencies: filter, showsElementRows and editingScopeId are the triggers; openPathsToMatches is stable (useEventCallback)
	useEffect(() => {
		openPathsToMatches();
	}, [filter, showsElementRows, editingScopeId]);

	const handleClearFilter = useEventCallback(() => {
		setFilter(EMPTY_LAYER_FILTER);
	});

	const clearFilterButton = isFiltering && (
		<Tooltip content={t("layerPanel.clearFilter")}>
			<IconButton $size="xs" $variant="ghost" onClick={handleClearFilter}>
				<FunnelX size={14} />
			</IconButton>
		</Tooltip>
	);

	// Rows grouped under the folder they sit in, topmost first. The tree lists
	// its entries bottom first, so each level is read backwards.
	const listedChildren = useMemo(() => {
		const isListed = (node: (typeof snap.document.layerNodes)[string]) =>
			(!maskEditOwnerId ||
				(isLayer(node) &&
					node.transientKind === TRANSIENT_LAYER_KIND.MASK_EDIT)) &&
			(!filtered || filtered.shownIds.has(node.id));
		const listed = new Map<
			string | undefined,
			(typeof snap.document.layerNodes)[string][]
		>();
		const listLevel = (
			parentId: string | undefined,
			level: LayerTreeView,
		): void => {
			listed.set(
				parentId,
				level
					.toReversed()
					.flatMap(({ id }) => snap.document.layerNodes[id] ?? [])
					.filter(isListed),
			);
			for (const { id, children } of level) {
				if (children) listLevel(id, children);
			}
		};
		listLevel(undefined, snap.document.layerTree);
		return listed;
	}, [
		snap.document.layerNodes,
		snap.document.layerTree,
		maskEditOwnerId,
		filtered,
	]);

	const canDeleteLayerNode = (nodeId: string) => {
		const removedIds = collectLayerDescendantIds(
			snap.document.layerTree,
			nodeId,
		);
		return drawableLayers.some(
			(layer) => layer.id !== nodeId && !removedIds.has(layer.id),
		);
	};

	const handleExitEditingScope = useEventCallback(() => {
		paplico.selection.exitEditingScopeOneLevel();
	});

	// Editing a group implies looking at its contents, so it starts expanded.
	// A plain state update (not disabling the toggle) keeps it foldable like
	// any other group.
	useEffect(() => {
		if (!editingScopeId) return;
		setExpandedGroups((prev) =>
			prev.has(editingScopeId) ? prev : new Set(prev).add(editingScopeId),
		);
	}, [editingScopeId]);

	const renderLayerSection = (
		layer: (typeof snap.document.layerNodes)[string] & {
			type: "layer";
		},
	) => {
		// In normalized model, elementIds contains top-level element IDs
		const topLevelElements = layer.elementIds
			.map((id) => snappedObjects[id])
			.filter((el): el is AnyArtObject => el != null);
		const reversedTopLevel = topLevelElements
			.filter((el) => !filtered || filtered.shownIds.has(el.id))
			.reverse();

		return (
			<SortableLayerSection
				key={layer.id}
				layerId={layer.id}
				layerName={
					layer.transientKind === TRANSIENT_LAYER_KIND.MASK_EDIT
						? t("maskEdit.layerName")
						: layer.name
				}
				isActive={snap.currentLayerId === layer.id}
				isVisible={layer.visible}
				isLocked={layer.locked}
				isExpanded={expandedLayerIds.has(layer.id)}
				onToggleExpansion={toggleLayerExpansion}
				onSelect={handleSelectLayer}
				onDelete={handleDeleteLayer}
				onToggleVisibility={handleToggleLayerVisibility}
				onToggleLock={handleToggleLayerLock}
				onRename={handleRenameLayerById}
				canDelete={canDeleteLayerNode(layer.id)}
				dropIndicator={dropIndicator}
				isReadonly={isReadonly}
				hideExpansionToggle={isSimpleMode && !isMaskSession}
			>
				{/* A mask session overrides both the panel mode and the
										    expansion state: it narrows the panel to this one layer
										    precisely so its contents can be worked on, and simple mode
										    draws no element rows at all, so obeying either would leave
										    a header with nothing under it. */}
				{showsElementRows &&
					(expandedLayerIds.has(layer.id) || isMaskSession) &&
					reversedTopLevel.length > 0 && (
						<div className="ml-3 space-y-0.5">
							<SortableContext
								items={reversedTopLevel.map((el) => el.id)}
								strategy={keepRowsStill}
							>
								{reversedTopLevel.map((element) => {
									const originalIndex = topLevelElements.findIndex(
										(el) => el.id === element.id,
									);
									return (
										<SortableElementItem
											key={element.id}
											elementId={element.id}
											index={originalIndex}
											layerId={layer.id}
											onSelectFromList={handleSelectElement}
											onToggleVisibility={handleToggleElementVisibility}
											onToggleLock={handleToggleElementLock}
											depth={0}
											expandedGroups={expandedGroups}
											onToggleGroup={toggleGroup}
											dropIndicator={dropIndicator}
											onRenameElement={handleRenameElement}
										/>
									);
								})}
							</SortableContext>
						</div>
					)}
			</SortableLayerSection>
		);
	};

	const renderFolderSection = (
		folder: (typeof snap.document.layerNodes)[string] & { type: "folder" },
	) => {
		const isExpanded = !collapsedFolderIds.has(folder.id);
		return (
			<SortableLayerSection
				key={folder.id}
				layerId={folder.id}
				layerName={folder.name}
				isFolder
				isActive={false}
				isVisible={folder.visible}
				isLocked={folder.locked}
				isExpanded={isExpanded}
				onToggleExpansion={toggleFolderExpansion}
				onDelete={handleDeleteLayer}
				onToggleVisibility={handleToggleLayerVisibility}
				onToggleLock={handleToggleLayerLock}
				onRename={handleRenameLayerById}
				canDelete={canDeleteLayerNode(folder.id)}
				dropIndicator={dropIndicator}
				isReadonly={isReadonly}
			>
				{isExpanded && (
					<div className="ml-3 space-y-0.5">{renderLayerNodes(folder.id)}</div>
				)}
			</SortableLayerSection>
		);
	};

	const renderLayerNodes = (parentId: string | undefined): ReactNode => {
		const nodes = listedChildren.get(parentId) ?? [];
		return (
			<SortableContext
				key={`layers-${parentId ?? "root"}`}
				items={nodes.map((node) => `layer-sort-${node.id}`)}
				strategy={keepRowsStill}
			>
				{nodes.map((node) =>
					node.type === "layer"
						? renderLayerSection(node)
						: renderFolderSection(node),
				)}
			</SortableContext>
		);
	};

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={DND_MODIFIERS}
			// The position within a row changes without the row under the drag changing.
			onDragMove={updateDropIndicator}
			onDragOver={updateDropIndicator}
			onDragEnd={handleDragEnd}
			onDragCancel={clearDropIndicator}
		>
			<div className="w-52 bg-background/80 backdrop-liquid rounded-lg shadow-lg flex flex-col overflow-hidden">
				<div className="px-3 py-1 border-b border-border flex items-center justify-between shrink-0">
					{scopeElement ? (
						<>
							<EditingScopeHeader
								scopeElement={scopeElement}
								onExit={handleExitEditingScope}
							/>
							<div className="flex items-center gap-0.5">
								{clearFilterButton}
								<LayerFilterMenu filter={filter} onChange={setFilter} />
							</div>
						</>
					) : (
						<>
							<div className="flex items-center gap-0.5">
								<span className="type-panel-title leading-none text-muted-foreground">
									{t("layerPanel.layers")}
								</span>
								<Tooltip
									content={
										isSimpleMode
											? t("layerPanel.detailedMode")
											: t("layerPanel.simpleMode")
									}
								>
									<IconButton
										$size="xs"
										$variant="ghost"
										aria-label={
											isSimpleMode
												? t("layerPanel.detailedMode")
												: t("layerPanel.simpleMode")
										}
										onClick={() =>
											setLayerPanelMode(isSimpleMode ? "detailed" : "simple")
										}
									>
										{isSimpleMode ? <List size={14} /> : <ListTree size={14} />}
									</IconButton>
								</Tooltip>
								{clearFilterButton}
							</div>
							<div className="flex items-center gap-0.5">
								{!isReadonly && (
									<>
										<IconButton
											$size="xs"
											$variant="ghost"
											aria-label={t("layerPanel.addFolder")}
											onClick={handleAddFolder}
										>
											<FolderPlus size={14} />
										</IconButton>
										<IconButton
											$size="xs"
											$variant="ghost"
											aria-label={t("layerPanel.addLayer")}
											onClick={handleAddLayer}
										>
											<Plus size={14} />
										</IconButton>
									</>
								)}
								<LayerFilterMenu filter={filter} onChange={setFilter} />
							</div>
						</>
					)}
				</div>

				<div
					ref={scrollContainerRef}
					className="flex-1 overflow-y-auto p-1.5 space-y-0.5"
				>
					{scopeElement ? (
						// The scope element's own container row. Its children render
						// as a nested, indented list via SortableElementItem's own
						// expand machinery (same as expanding any other group in the
						// normal layer list) — no separate flat list needed here.
						<SortableElementItem
							key={scopeElement.id}
							elementId={scopeElement.id}
							index={0}
							layerId={snap.currentLayerId ?? ""}
							onSelectFromList={handleSelectElement}
							onToggleVisibility={handleToggleElementVisibility}
							onToggleLock={handleToggleElementLock}
							depth={0}
							expandedGroups={expandedGroups}
							onToggleGroup={toggleGroup}
							dropIndicator={dropIndicator}
							onRenameElement={handleRenameElement}
							disableDrag
							shownChildIds={filtered?.shownIds}
						/>
					) : (
						renderLayerNodes(undefined)
					)}
				</div>

				{blendTarget && (
					<LayerBlendFooter
						name={blendTarget.name}
						opacity={blendTarget.opacity}
						blendMode={blendTarget.blendMode}
						isReadonly={isReadonly}
						onRename={handleRenameBlendTarget}
						onOpacityInput={handleOpacityInput}
						onBlendModeChange={handleBlendModeSelect}
					/>
				)}
			</div>
		</DndContext>
	);
}

const LayerBlendFooter = memo(function LayerBlendFooter({
	name,
	opacity,
	blendMode,
	isReadonly,
	onRename,
	onOpacityInput,
	onBlendModeChange,
}: {
	name: string;
	opacity: number;
	blendMode: BlendMode;
	isReadonly: boolean;
	onRename: (name: string | undefined) => void;
	onOpacityInput: (value: string | undefined) => void;
	onBlendModeChange: (value: string) => void;
}) {
	const layerBlendModeItems = useBlendModeItems();

	return (
		<div className="border-t border-border px-3 py-1.5 space-y-0.5 shrink-0">
			<FakeInput
				value={name}
				onChange={onRename}
				disabled={isReadonly}
				$size="xs"
				className="max-w-full font-medium text-foreground cursor-text"
			/>
			<div className="flex h-5 items-center gap-2 text-muted-foreground">
				<FakeInput
					type="number"
					step={1}
					min={0}
					max={100}
					unit="%"
					$side="end"
					$size="xs"
					disabled={isReadonly}
					value={`${Math.round(opacity * 100)}`}
					onChange={onOpacityInput}
				/>
				<FakeSelect
					$size="xs"
					className="min-w-0"
					disabled={isReadonly}
					items={layerBlendModeItems}
					value={blendMode}
					onValueChange={onBlendModeChange}
				/>
			</div>
		</div>
	);
});

interface SortableElementItemProps {
	elementId: string;
	index: number;
	layerId: string;
	onSelectFromList: (
		element: AnyArtObject,
		layerId: string,
		event: MouseEvent,
	) => void;
	onToggleVisibility: (layerId: string, elementId: string) => void;
	onToggleLock: (layerId: string, elementId: string) => void;
	depth?: number;
	expandedGroups: Set<string>;
	onToggleGroup: (groupId: string) => void;
	isClipPath?: boolean;
	isSpine?: boolean;
	parentContainerId?: string;
	dropIndicator: DropIndicator;
	onRenameElement: (
		layerId: string,
		elementId: string,
		name: string | undefined,
	) => void;
	/** Disables drag-and-drop reordering (used for the editing group's own container row) */
	disableDrag?: boolean;
	/** Lists only these children when given (used by the panel filter on the editing group's own container row) */
	shownChildIds?: ReadonlySet<string>;
}

type DropIndicator = {
	overId: string;
	position: DropPosition;
} | null;

/** Where a dragged row lands against the row it is over: above it, below it, or into it when that row is a folder. */
type DropPosition = "before" | "after" | "inside";

/** The layers and folders as the panel's drag logic reads them. */
type PanelLayerList = Readonly<
	Record<
		string,
		| {
				readonly type: "layer";
				readonly id: string;
				readonly elementIds: readonly string[];
		  }
		| { readonly type: "folder"; readonly id: string }
	>
>;

export type DragEndAction =
	| { type: "moveLayerNode"; nodeId: string; placement: LayerNodePlacement }
	| {
			type: "reorderElements";
			layerId: string;
			oldIndex: number;
			newIndex: number;
	  }
	| {
			type: "moveElementToLayer";
			sourceLayerId: string;
			elementIndex: number;
			targetLayerId: string;
			targetIndex?: number;
	  }
	| {
			type: "extractSourceFromCompoundPath";
			compoundPathId: string;
			sourceId: string;
			targetLayerId: string;
			targetIndex?: number;
	  }
	| {
			type: "reorderCompoundPathSource";
			compoundPathId: string;
			fromIndex: number;
			toIndex: number;
	  }
	| {
			type: "extractChildFromGroup";
			groupId: string;
			childId: string;
			targetLayerId: string;
			targetIndex?: number;
	  }
	| {
			type: "reorderGroupChildren";
			groupId: string;
			fromIndex: number;
			toIndex: number;
	  }
	| {
			type: "extractChildFromBlend";
			blendId: string;
			childId: string;
			targetLayerId: string;
			targetIndex?: number;
	  }
	| {
			type: "reorderBlendChildren";
			blendId: string;
			fromIndex: number;
			toIndex: number;
	  };

type LayerSortData = { type: "layer"; layerId: string };
type ElementSortData = {
	type: "element";
	layerId: string;
	index: number;
	parentContainerId?: string;
};
type SortData = LayerSortData | ElementSortData;

export function resolveDragEndAction(
	event: Pick<DragEndEvent, "active" | "over">,
	document: {
		layerNodes: PanelLayerList;
		layerTree: LayerTreeView;
		objects: Readonly<Record<string, AnyArtObject>>;
	},
): DragEndAction | null {
	const { active, over } = event;
	if (!over || active.id === over.id) return null;

	const activeData = active.data.current as SortData | undefined;
	const overData = over.data.current as SortData | undefined;
	if (!activeData) return null;

	// Layer or folder move
	if (activeData.type === "layer") {
		const nodeId = activeData.layerId;
		const targetId =
			overData?.type === "layer" || overData?.type === "element"
				? overData.layerId
				: null;
		if (
			!targetId ||
			nodeId === targetId ||
			collectLayerDescendantIds(document.layerTree, nodeId).has(targetId)
		) {
			return null;
		}

		const position =
			overData?.type === "layer"
				? resolveDropPosition(
						event,
						isPanelFolder(document.layerNodes, targetId),
					)
				: null;
		if (position === "inside") {
			const index = listLayerTreeChildren(document.layerTree, targetId).filter(
				({ id }) => id !== nodeId,
			).length;
			return {
				type: "moveLayerNode",
				nodeId,
				placement: { parentId: targetId, index },
			};
		}

		const side =
			position ??
			resolvePositionByListOrder(document.layerTree, nodeId, targetId);
		return {
			type: "moveLayerNode",
			nodeId,
			placement: placementBesideLayerNode(
				document.layerTree,
				nodeId,
				targetId,
				side === "before" ? "above" : "below",
			),
		};
	}

	if (activeData.type !== "element") return null;
	// A folder holds no elements of its own.
	if (
		overData?.type === "layer" &&
		isPanelFolder(document.layerNodes, overData.layerId)
	) {
		return null;
	}

	const sourceLayerId = activeData.layerId;
	const elementIndex = activeData.index;

	const activeParent = activeData.parentContainerId
		? document.objects[activeData.parentContainerId]
		: undefined;
	const overParent =
		overData?.type === "element" && overData.parentContainerId
			? document.objects[overData.parentContainerId]
			: undefined;

	// Blend child: a key can be reordered within its blend (draw order) or
	// extracted out to a layer. The spine is display-only (not a reorderable
	// key), so it is never draggable.
	if (activeParent && isBlend(activeParent)) {
		const blendId = activeData.parentContainerId;
		if (!blendId) return null;
		if (String(active.id) === activeParent.spineSourceId) return null;

		// → Layer header: extract to the end of the layer.
		if (overData?.type === "layer") {
			return {
				type: "extractChildFromBlend",
				blendId,
				childId: String(active.id),
				targetLayerId: overData.layerId,
			};
		}

		if (overData?.type === "element") {
			// Same blend → reorder paint order (renderOrder, defaults to objectIds).
			if (overData.parentContainerId === blendId) {
				const order = activeParent.renderOrder ?? activeParent.objectIds;
				const fromIndex = order.indexOf(String(active.id));
				const toIndex = order.indexOf(String(over.id));
				if (fromIndex !== -1 && toIndex !== -1) {
					return { type: "reorderBlendChildren", blendId, fromIndex, toIndex };
				}
				return null;
			}
			// Out to a top-level element → extract at that position.
			if (!overData.parentContainerId) {
				const layer = findPanelLayer(document.layerNodes, overData.layerId);
				if (!layer) return null;
				const overIdx = layer.elementIds.indexOf(String(over.id));
				return {
					type: "extractChildFromBlend",
					blendId,
					childId: String(active.id),
					targetLayerId: overData.layerId,
					targetIndex: overIdx !== -1 ? overIdx : undefined,
				};
			}
		}
		// Onto another container's child, or anything else → no-op.
		return null;
	}

	// Dropping a foreign element onto a blend child is not supported.
	if (overParent && isBlend(overParent)) return null;

	// Element → Layer header
	if (overData?.type === "layer") {
		const targetLayerId = overData.layerId;
		const activeContainerId = activeData.parentContainerId;

		if (activeContainerId) {
			const container = document.objects[activeContainerId];
			if (container && isCompoundPath(container)) {
				return {
					type: "extractSourceFromCompoundPath",
					compoundPathId: activeContainerId,
					sourceId: String(active.id),
					targetLayerId,
				};
			}
			if (container && (isGroup(container) || isMesh(container))) {
				// A mesh container stores its children in childIds exactly like a
				// group, and the group commands operate on childIds generically.
				return {
					type: "extractChildFromGroup",
					groupId: activeContainerId,
					childId: String(active.id),
					targetLayerId,
				};
			}
		}

		if (sourceLayerId !== targetLayerId) {
			return {
				type: "moveElementToLayer",
				sourceLayerId,
				elementIndex,
				targetLayerId,
			};
		}
		return null;
	}

	// Element → Element
	if (overData?.type === "element") {
		const targetLayerId = overData.layerId;
		const activeContainerId = activeData.parentContainerId;
		const overContainerId = overData.parentContainerId;

		// Same container → reorder children
		if (activeContainerId && activeContainerId === overContainerId) {
			const container = document.objects[activeContainerId];
			if (container && isCompoundPath(container)) {
				const cp = container;
				const fromIndex = cp.sources.findIndex(
					(s) => s.id === String(active.id),
				);
				const toIndex = cp.sources.findIndex((s) => s.id === String(over.id));
				if (fromIndex !== -1 && toIndex !== -1) {
					return {
						type: "reorderCompoundPathSource",
						compoundPathId: activeContainerId,
						fromIndex,
						toIndex,
					};
				}
			}
			if (container && (isGroup(container) || isMesh(container))) {
				const g = container;
				const fromIndex = g.childIds.indexOf(String(active.id));
				const toIndex = g.childIds.indexOf(String(over.id));
				if (fromIndex !== -1 && toIndex !== -1) {
					return {
						type: "reorderGroupChildren",
						groupId: activeContainerId,
						fromIndex,
						toIndex,
					};
				}
			}
			return null;
		}

		// Drag out of container to top-level
		if (activeContainerId && !overContainerId) {
			const container = document.objects[activeContainerId];
			if (container && isCompoundPath(container)) {
				const layer = findPanelLayer(document.layerNodes, targetLayerId);
				if (!layer) return null;

				const overIdx = layer.elementIds.indexOf(String(over.id));
				return {
					type: "extractSourceFromCompoundPath",
					compoundPathId: activeContainerId,
					sourceId: String(active.id),
					targetLayerId,
					targetIndex: overIdx !== -1 ? overIdx : undefined,
				};
			}
			if (container && (isGroup(container) || isMesh(container))) {
				const layer = findPanelLayer(document.layerNodes, targetLayerId);
				if (!layer) return null;

				const overIdx = layer.elementIds.indexOf(String(over.id));
				return {
					type: "extractChildFromGroup",
					groupId: activeContainerId,
					childId: String(active.id),
					targetLayerId,
					targetIndex: overIdx !== -1 ? overIdx : undefined,
				};
			}
			return null;
		}

		// Same layer → reorder elements
		if (sourceLayerId === targetLayerId) {
			const layer = findPanelLayer(document.layerNodes, sourceLayerId);
			if (!layer) return null;

			const oldIndex = layer.elementIds.indexOf(String(active.id));
			const newIndex = layer.elementIds.indexOf(String(over.id));
			if (oldIndex !== -1 && newIndex !== -1) {
				return {
					type: "reorderElements",
					layerId: sourceLayerId,
					oldIndex,
					newIndex,
				};
			}
			return null;
		}

		// Cross-layer move
		const targetLayer = findPanelLayer(document.layerNodes, targetLayerId);
		if (!targetLayer) return null;

		const targetIndex = targetLayer.elementIds.indexOf(String(over.id));
		if (targetIndex !== -1) {
			return {
				type: "moveElementToLayer",
				sourceLayerId,
				elementIndex,
				targetLayerId,
				targetIndex,
			};
		}
	}

	return null;
}

/**
 * Where the panel marks the landing place of the row being dragged, matching
 * what resolveDragEndAction does with a drop there. Null when the drop would
 * do nothing, and for an element over a layer row, which that row marks itself.
 */
export function resolveDropIndicator(
	event: Pick<DragEndEvent, "active" | "over">,
	document: Parameters<typeof resolveDragEndAction>[1],
): DropIndicator {
	const { active, over } = event;
	if (!over || !resolveDragEndAction(event, document)) return null;

	const activeData = active.data.current as SortData;
	const overData = over.data.current as SortData;
	const overId = String(over.id);

	if (activeData.type === "layer") {
		// A layer dropped on an element row lands beside the layer holding it.
		if (overData.type === "element") {
			return {
				overId: `layer-sort-${overData.layerId}`,
				position: resolvePositionByListOrder(
					document.layerTree,
					activeData.layerId,
					overData.layerId,
				),
			};
		}
		const position = resolveDropPosition(
			event,
			isPanelFolder(document.layerNodes, overData.layerId),
		);
		return position && { overId, position };
	}

	if (overData.type === "layer") return null;

	// An element takes the place of the row it is over. That row moves down for
	// one dragged up its own list, and up for any other.
	const isDraggedUp =
		hasSortableData(active) &&
		hasSortableData(over) &&
		active.data.current.sortable.containerId ===
			over.data.current.sortable.containerId &&
		active.data.current.sortable.index > over.data.current.sortable.index;
	return { overId, position: isDraggedUp ? "before" : "after" };
}

/** The side of `targetId` a layer or folder lands on without a measured position: over it when dragged up the list, under it when dragged down. */
function resolvePositionByListOrder(
	tree: LayerTreeView,
	nodeId: string,
	targetId: string,
): "before" | "after" {
	const drawOrder = listLayerTreeIds(tree);
	return drawOrder.indexOf(nodeId) < drawOrder.indexOf(targetId)
		? "before"
		: "after";
}

/**
 * Where the dragged row lands against the row it is over, from where its
 * center sits on that row: the middle half of a folder row drops into the
 * folder. Null when the rows have not been measured.
 */
function resolveDropPosition(
	event: Pick<DragEndEvent, "active" | "over">,
	allowInside: boolean,
): DropPosition | null {
	const activeRect = event.active.rect.current.translated;
	const overRect = event.over?.rect;
	if (!activeRect || !overRect) return null;

	const activeCenterY = activeRect.top + activeRect.height / 2;
	const offset = (activeCenterY - overRect.top) / overRect.height;
	if (allowInside && offset > 0.25 && offset < 0.75) return "inside";
	return offset < 0.5 ? "before" : "after";
}

function isPanelFolder(layers: PanelLayerList, id: string): boolean {
	const node = layers[id];
	return node !== undefined && isLayerFolder(node);
}

function findPanelLayer(layers: PanelLayerList, id: string) {
	const node = layers[id];
	return node && isLayer(node) ? node : undefined;
}

/** Every id in the tree bottom first, the reverse of the panel's rows: each folder after what it holds. */
function listLayerTreeIds(tree: LayerTreeView): string[] {
	return tree.flatMap(({ id, children }) => [
		...(children ? listLayerTreeIds(children) : []),
		id,
	]);
}

/** Flags the panel narrows its list to; entries matching any enabled flag stay listed. */
export type LayerPanelFilter = { locked: boolean; hidden: boolean };

const EMPTY_LAYER_FILTER: LayerPanelFilter = { locked: false, hidden: false };

/**
 * Narrows the layer list to the rows that lead to a locked / hidden entry.
 * The roots are the rows whose children get narrowed: the layers, or the
 * element of the editing scope. Only the roots and their direct children are
 * dropped: a container that leads to a match keeps all its children, so
 * every level on the way down shows its siblings. `includeElements: false`
 * matches the roots by their own flags only, for the mode that draws no
 * element rows. `layerList`, the document's layers and folders, adds its
 * folders: a folder stays listed when it matches itself or holds a listed
 * row, and a folder holding a listed row is opened like a root.
 */
export function filterLayerList(
	list: {
		roots: readonly {
			readonly id: string;
			readonly locked?: boolean;
			readonly visible?: boolean;
			readonly elementIds: readonly string[];
		}[];
		layerList?: LayerListView;
		objects: Readonly<Record<string, AnyArtObject>>;
	},
	filter: LayerPanelFilter,
	includeElements: boolean,
): {
	/** Roots and their direct children to keep listed */
	shownIds: Set<string>;
	/** Roots holding a match, to be expanded so the match is visible */
	openRootIds: Set<string>;
	/** Containers holding a match, to be expanded so the match is visible */
	openElementIds: Set<string>;
} {
	const shownIds = new Set<string>();
	const openRootIds = new Set<string>();
	const openElementIds = new Set<string>();

	const matches = (entry: { locked?: boolean; visible?: boolean }) =>
		(filter.locked && entry.locked === true) ||
		(filter.hidden && entry.visible === false);

	// Visits every child (no short-circuit) so each container on a path to a
	// match gets opened, not only the first one found.
	const leadsToMatch = (id: string): boolean => {
		const element = list.objects[id];
		if (!element) return false;

		const holdsMatch = getListedChildIds(element)
			.map(leadsToMatch)
			.includes(true);
		if (holdsMatch) openElementIds.add(id);
		return holdsMatch || matches(element);
	};

	for (const root of list.roots) {
		const shownElementIds = includeElements
			? root.elementIds.filter(leadsToMatch)
			: [];
		for (const id of shownElementIds) shownIds.add(id);
		if (shownElementIds.length > 0) openRootIds.add(root.id);
		if (shownElementIds.length > 0 || matches(root)) shownIds.add(root.id);
	}

	const layerTree = list.layerList?.layerTree ?? [];
	const folders = Object.values(list.layerList?.layerNodes ?? {}).filter(
		isLayerFolder,
	);
	for (const folder of folders) {
		if (matches(folder)) shownIds.add(folder.id);
	}
	for (const folder of folders) {
		const holdsShown = collectLayerDescendantIds(layerTree, folder.id)
			.values()
			.some((id) => shownIds.has(id));
		if (!holdsShown) continue;
		shownIds.add(folder.id);
		openRootIds.add(folder.id);
	}

	return { shownIds, openRootIds, openElementIds };
}

/**
 * The rows to open so the element's own row is drawn: the layer holding it,
 * the folders around that layer, and the containers between the layer and
 * the element. null when no layer holds the element.
 */
export function findRowsLeadingToElement(
	list: {
		roots: readonly {
			readonly id: string;
			readonly elementIds: readonly string[];
		}[];
		layerTree: LayerTreeView;
		objects: Readonly<Record<string, AnyArtObject>>;
	},
	elementId: string,
): { layerId: string; folderIds: string[]; containerIds: string[] } | null {
	const findContainersAbove = (ids: readonly string[]): string[] | null => {
		for (const id of ids) {
			if (id === elementId) return [];
			const element = list.objects[id];
			const below = element && findContainersAbove(getListedChildIds(element));
			if (below) return [id, ...below];
		}
		return null;
	};

	for (const root of list.roots) {
		const containerIds = findContainersAbove(root.elementIds);
		if (!containerIds) continue;

		const folderIds: string[] = [];
		for (
			let folderId = findLayerParentId(list.layerTree, root.id);
			folderId != null;
			folderId = findLayerParentId(list.layerTree, folderId)
		) {
			folderIds.push(folderId);
		}
		return { layerId: root.id, folderIds, containerIds };
	}
	return null;
}

type ConfirmDeleteButtonProps = {
	label: string;
	onConfirm: () => void;
	confirmLabel?: string;
	timeoutMs?: number;
	icon: ReactNode;
	disabled?: boolean;
	className?: string;
	isActive: boolean;
};

const ConfirmDeleteButton = memo(function ConfirmDeleteButton({
	label,
	onConfirm,
	confirmLabel = "削除する",
	timeoutMs = 2500,
	icon,
	disabled,
	className,
	isActive,
}: ConfirmDeleteButtonProps) {
	const [state, setState] = useState<"idle" | "confirming">("idle");
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const buttonRef = useRef<HTMLButtonElement | null>(null);

	const clearTimer = () => {
		if (timerRef.current != null) {
			clearTimeout(timerRef.current);
			timerRef.current = null;
		}
	};

	const resetToIdle = useEventCallback(() => {
		clearTimer();
		setState("idle");
	});

	const handleClick = useEventCallback((e: React.MouseEvent) => {
		e.stopPropagation();
		if (state === "idle") {
			setState("confirming");
			timerRef.current = setTimeout(resetToIdle, timeoutMs);
		} else {
			clearTimer();
			setState("idle");
			onConfirm();
		}
	});

	useEffect(() => {
		if (state !== "confirming") return;
		const handlePointerDown = (e: PointerEvent) => {
			if (!buttonRef.current?.contains(e.target as Node)) resetToIdle();
		};
		document.addEventListener("pointerdown", handlePointerDown);
		return () => document.removeEventListener("pointerdown", handlePointerDown);
	}, [state, resetToIdle]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: clearTimer is stable (only uses a ref)
	useEffect(() => () => clearTimer(), []);

	const isConfirming = state === "confirming";

	return (
		<div className="relative inline-grid place-items-center size-5 align-bottom">
			<button
				ref={buttonRef}
				type="button"
				aria-label={label}
				disabled={disabled}
				onClick={handleClick}
				className={twm(
					"absolute right-0 inline-flex items-center size-5 px-1 py-1 justify-center gap-1 rounded-sm shrink-0",
					"transition-[width,background-color,color,padding] duration-150",
					"disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap",
					isActive
						? "text-accent-foreground hover:bg-accent"
						: "text-muted-foreground hover:text-accent-foreground hover:bg-accent",
					isConfirming &&
						"flex-row-reverse bg-danger text-danger-foreground hover:bg-danger-hover w-fit",
					className,
				)}
			>
				{icon}
				{isConfirming && (
					<span className="text-[11px] leading-none font-semibold">
						{confirmLabel}
					</span>
				)}
			</button>
		</div>
	);
});

const SortableElementItem = memo(function SortableElementItem({
	elementId,
	index,
	layerId,
	onSelectFromList,
	onToggleVisibility,
	onToggleLock,
	depth = 0,
	expandedGroups,
	onToggleGroup,
	isClipPath,
	isSpine,
	parentContainerId,
	dropIndicator,
	onRenameElement,
	disableDrag,
	shownChildIds,
}: SortableElementItemProps) {
	const paplico = usePaplico();
	// Each row reads its own element and selection flag, so a document change
	// re-renders only the rows it touches instead of the whole list.
	const element = useArtObject(paplico.uiState, elementId);
	const isSelected = useIsElementSelected(paplico.uiState, elementId);
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({
		id: elementId,
		disabled: disableDrag,
		data: {
			type: "element",
			layerId,
			index,
			parentContainerId,
		},
	});

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
		opacity: isDragging ? 0.5 : 1,
	};

	const handlePointerEnter = useEventCallback(() => {
		if (isDragging) return;
		paplico.setHoveredElement(elementId);
	});

	const handlePointerLeave = useEventCallback(() => {
		paplico.clearHoveredElement(elementId);
	});

	// A reorder drag or an unmount (deletion, list rebuild) ends the hover
	// without a pointerleave, which would leave the highlight on canvas forever.
	useEffect(() => {
		if (isDragging) paplico.clearHoveredElement(elementId);
		return () => paplico.clearHoveredElement(elementId);
	}, [paplico, elementId, isDragging]);

	// An id with nothing behind it is mid-edit bookkeeping; there is no row to draw.
	if (!element) return null;

	const showIndicatorBefore =
		dropIndicator?.overId === element.id && dropIndicator.position === "before";
	const showIndicatorAfter =
		dropIndicator?.overId === element.id && dropIndicator.position === "after";

	// useSortable re-renders every row of a list whenever an item joins it, so
	// this shell stays thin and the memoized content below skips those renders.
	return (
		<>
			{showIndicatorBefore && (
				<div className="h-0.5 bg-accent rounded-full mx-1" />
			)}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: TODO */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: TODO */}
			<div
				ref={setNodeRef}
				data-element-id={element.id}
				style={{ ...style, paddingLeft: `${depth * 12}px` }}
				{...attributes}
				{...listeners}
				className={`w-full text-left rounded py-1 pr-2 text-xs transition-colors ${
					disableDrag ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
				} ${
					isSelected
						? "bg-accent/30 text-accent-foreground"
						: "text-muted-foreground hover:bg-accent/20"
				}`}
				onClick={(e) => onSelectFromList(element, layerId, e.nativeEvent)}
				onPointerEnter={handlePointerEnter}
				onPointerLeave={handlePointerLeave}
			>
				<ElementRowContent
					element={element}
					layerId={layerId}
					isSelected={isSelected}
					isDragging={isDragging}
					isClipPath={isClipPath}
					isSpine={isSpine}
					expandedGroups={expandedGroups}
					onToggleGroup={onToggleGroup}
					onToggleVisibility={onToggleVisibility}
					onToggleLock={onToggleLock}
					onRenameElement={onRenameElement}
				/>
			</div>
			<ElementChildRows
				element={element}
				layerId={layerId}
				depth={depth}
				expandedGroups={expandedGroups}
				shownChildIds={shownChildIds}
				onSelectFromList={onSelectFromList}
				onToggleVisibility={onToggleVisibility}
				onToggleLock={onToggleLock}
				onToggleGroup={onToggleGroup}
				dropIndicator={dropIndicator}
				onRenameElement={onRenameElement}
			/>
			{showIndicatorAfter && (
				<div className="h-0.5 bg-accent rounded-xl mx-1" />
			)}
		</>
	);
});

/** The name, badges and buttons inside an element row. */
const ElementRowContent = memo(function ElementRowContent({
	element,
	layerId,
	isSelected,
	isDragging,
	isClipPath,
	isSpine,
	expandedGroups,
	onToggleGroup,
	onToggleVisibility,
	onToggleLock,
	onRenameElement,
}: {
	element: AnyArtObject;
	layerId: string;
	isSelected: boolean;
	isDragging: boolean;
	isClipPath?: boolean;
	isSpine?: boolean;
	expandedGroups: Set<string>;
	onToggleGroup: SortableElementItemProps["onToggleGroup"];
	onToggleVisibility: SortableElementItemProps["onToggleVisibility"];
	onToggleLock: SortableElementItemProps["onToggleLock"];
	onRenameElement: SortableElementItemProps["onRenameElement"];
}) {
	const paplico = usePaplico();
	const { commands } = paplico;
	const isReadonly = paplico.isReadonly;
	const t = useTranslation();

	const handleToggleVisibility = useEventCallback((e: React.MouseEvent) => {
		e.stopPropagation();
		onToggleVisibility(layerId, element.id);
	});

	const handleToggleLock = useEventCallback((e: React.MouseEvent) => {
		e.stopPropagation();
		onToggleLock(layerId, element.id);
	});

	const isExpandable = isExpandableRow(element);
	const isExpanded = isExpandable && expandedGroups.has(element.id);
	const TypeIcon = getElementTypeIcon(element);

	return (
		<div className="flex items-center gap-1">
			<div className="flex-1 truncate">
				<div className="flex items-center gap-1">
					{isExpandable ? (
						<button
							type="button"
							className="flex w-4 shrink-0 justify-center py-0.5"
							onClick={(e) => {
								e.stopPropagation();
								onToggleGroup(element.id);
							}}
						>
							{isExpanded ? (
								<ChevronDown size={10} />
							) : (
								<ChevronRight size={10} />
							)}
						</button>
					) : (
						// Keeps the type icons of sibling rows in one column.
						<span className="w-4 shrink-0" />
					)}

					{isClipPath && <Eclipse size={10} />}
					{isSpine && <Spline size={10} />}
					{element.mask && (
						<Tooltip content={t("layerPanel.hasMask")}>
							<Squircle size={10} />
						</Tooltip>
					)}

					<TypeIcon size={12} className="shrink-0" />
					<FakeInput
						value={element.name}
						placeholder={getElementTypeLabel(element, t)}
						onChange={(n) => onRenameElement(layerId, element.id, n)}
						disabled={isDragging}
						$size="xs"
						className={twm(
							"min-w-0 flex-1 truncate cursor-text",
							isSelected && "font-medium",
						)}
					/>

					{isExpandable && (
						<span className="type-label text-muted-foreground">
							(
							{isGroup(element)
								? element.childIds.length
								: isCompoundPath(element)
									? element.sources.length
									: isBlend(element)
										? element.objectIds.length
										: 0}
							)
						</span>
					)}
				</div>
			</div>
			<div className="flex shrink-0">
				{!isReadonly && (
					<IconButton
						$size="xs"
						$variant="ghost"
						aria-label={t("companion.toggleElementLock")}
						onClick={handleToggleLock}
					>
						{element.locked ? (
							<Lock size={10} className="text-muted-foreground" />
						) : (
							<LockOpen
								size={10}
								className="text-muted-foreground opacity-80"
							/>
						)}
					</IconButton>
				)}
				<IconButton
					$size="xs"
					$variant="ghost"
					aria-label={t("companion.toggleElementVisibility")}
					onClick={handleToggleVisibility}
				>
					{element.visible !== false ? (
						<Eye size={10} className="text-muted-foreground" />
					) : (
						<EyeOff size={10} className="text-muted-foreground opacity-80" />
					)}
				</IconButton>
				{!isReadonly && (
					<ConfirmDeleteButton
						label={t("contextActions.delete")}
						icon={<X size={10} />}
						onConfirm={() => commands.deleteElements([element.id])}
						isActive={isSelected}
					/>
				)}
			</div>
		</div>
	);
});

/** The nested rows under an expanded container row. */
const ElementChildRows = memo(function ElementChildRows({
	element,
	layerId,
	depth,
	expandedGroups,
	shownChildIds,
	onSelectFromList,
	onToggleVisibility,
	onToggleLock,
	onToggleGroup,
	dropIndicator,
	onRenameElement,
}: {
	element: AnyArtObject;
	layerId: string;
	depth: number;
	expandedGroups: Set<string>;
	shownChildIds?: ReadonlySet<string>;
	onSelectFromList: SortableElementItemProps["onSelectFromList"];
	onToggleVisibility: SortableElementItemProps["onToggleVisibility"];
	onToggleLock: SortableElementItemProps["onToggleLock"];
	onToggleGroup: SortableElementItemProps["onToggleGroup"];
	dropIndicator: DropIndicator;
	onRenameElement: SortableElementItemProps["onRenameElement"];
}) {
	if (!isExpandableRow(element) || !expandedGroups.has(element.id)) return null;

	const ownClipPathId = isGroup(element) ? element.clipPathId : null;
	const ownSpineId = isBlend(element) ? element.spineSourceId : null;
	const childIds =
		isGroup(element) || isMesh(element)
			? [...element.childIds].reverse()
			: isCompoundPath(element)
				? [...element.sources].reverse().map((s) => s.id)
				: isBlend(element)
					? [
							// Reverse so the front-most (last-painted) key sits at the top of
							// the panel, matching the top-level list (reversedTopLevel) and the
							// canvas z-order. renderOrder/objectIds index 0 is the back-most,
							// painted first. The spine guide stays at the bottom.
							...[...(element.renderOrder ?? element.objectIds)].reverse(),
							...(element.spineSourceId ? [element.spineSourceId] : []),
						]
					: [];
	const shownChildElementIds = shownChildIds
		? childIds.filter((id) => shownChildIds.has(id))
		: childIds;

	return (
		<SortableContext items={shownChildElementIds} strategy={keepRowsStill}>
			<div className="space-y-0.5">
				{shownChildElementIds.map((childId, childIndex) => (
					<SortableElementItem
						key={childId}
						elementId={childId}
						index={childIndex}
						layerId={layerId}
						onSelectFromList={onSelectFromList}
						onToggleVisibility={onToggleVisibility}
						onToggleLock={onToggleLock}
						depth={depth + 1}
						expandedGroups={expandedGroups}
						onToggleGroup={onToggleGroup}
						isClipPath={ownClipPathId === childId}
						isSpine={ownSpineId === childId}
						parentContainerId={element.id}
						dropIndicator={dropIndicator}
						onRenameElement={onRenameElement}
					/>
				))}
			</div>
		</SortableContext>
	);
});

interface DroppableLayerHeaderProps {
	layerName: string;
	isFolder?: boolean;
	isActive: boolean;
	isVisible: boolean;
	isExpanded: boolean;
	onToggleExpansion: () => void;
	onSelect?: () => void;
	onDelete: () => void;
	onToggleVisibility: () => void;
	onToggleLock: () => void;
	isLocked: boolean;
	onRename: (name: string | undefined) => void;
	canDelete: boolean;
	isOver: boolean;
	isReadonly?: boolean;
	hideExpansionToggle?: boolean;
	disableRename?: boolean;
}

const DroppableLayerHeader = memo(function DroppableLayerHeader({
	layerName,
	isFolder,
	isActive,
	isVisible,
	isExpanded,
	onToggleExpansion,
	onSelect,
	onDelete,
	onToggleVisibility,
	onToggleLock,
	isLocked,
	onRename,
	canDelete,
	isOver,
	isReadonly,
	hideExpansionToggle,
	disableRename,
}: DroppableLayerHeaderProps) {
	const t = useTranslation();

	return (
		<div
			className={twm(
				"flex items-center rounded transition-colors text-accent-foreground",
				isActive
					? "bg-accent-strong"
					: "text-muted-foreground hover:bg-accent/20",
				isOver ? "ring-1 ring-accent" : "",
			)}
		>
			{!hideExpansionToggle && (
				<IconButton
					$size="xs"
					$variant="ghost"
					aria-label={t("companion.toggleLayerElements")}
					aria-expanded={isExpanded}
					onClick={onToggleExpansion}
					// The row paints the highlight and sets the text color.
					className="w-4 shrink-0 text-inherit hover:bg-transparent"
				>
					{isExpanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
				</IconButton>
			)}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: layer row with click/dblclick */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: TODO */}
			<div
				onClick={onSelect}
				onDoubleClick={onToggleExpansion}
				className="min-w-0 flex-1 py-1 pr-1 text-left text-xs cursor-pointer"
			>
				<div className="flex items-center gap-1 pl-1">
					{isFolder ? (
						<Folder size={12} className="shrink-0" />
					) : (
						<Layers size={12} className="shrink-0" />
					)}
					<FakeInput
						value={layerName}
						onChange={(n) => onRename(n)}
						disabled={disableRename}
						$size="xs"
						className={twm(
							"min-w-0 flex-1 truncate pl-0.5 cursor-text",
							isActive ? "font-medium text-accent-foreground" : "",
						)}
					/>
					<div className="flex shrink-0">
						{!isReadonly && (
							<IconButton
								$size="xs"
								$variant="ghost"
								className={twm(
									"rounded",
									isActive
										? "text-accent-foreground hover:bg-accent"
										: "text-muted-foreground hover:text-accent-foreground hover:bg-accent",
								)}
								aria-label={t("companion.toggleLayerLock")}
								onClick={onToggleLock}
							>
								{isLocked ? (
									<Lock size={10} />
								) : (
									<LockOpen size={10} className="opacity-80" />
								)}
							</IconButton>
						)}
						<IconButton
							$size="xs"
							$variant="ghost"
							className={twm(
								"rounded",
								isActive
									? "text-accent-foreground hover:bg-accent"
									: "text-muted-foreground hover:text-accent-foreground hover:bg-accent",
							)}
							aria-label={t("companion.toggleLayerVisibility")}
							onClick={onToggleVisibility}
						>
							{isVisible ? (
								<Eye size={10} />
							) : (
								<EyeOff size={10} className="opacity-80" />
							)}
						</IconButton>
						{!isReadonly && (
							<ConfirmDeleteButton
								label={t("contextActions.delete")}
								icon={<Trash2 size={10} />}
								isActive={isActive}
								onConfirm={onDelete}
								disabled={!canDelete}
							/>
						)}
					</div>
				</div>
			</div>
		</div>
	);
});

interface SortableLayerSectionProps
	extends Omit<
		DroppableLayerHeaderProps,
		| "isOver"
		| "onToggleExpansion"
		| "onSelect"
		| "onDelete"
		| "onToggleVisibility"
		| "onToggleLock"
		| "onRename"
	> {
	layerId: string;
	children?: ReactNode;
	dropIndicator: DropIndicator;
	onToggleExpansion: (layerId: string) => void;
	onSelect?: (layerId: string) => void;
	onDelete: (layerId: string) => void;
	onToggleVisibility: (layerId: string) => void;
	onToggleLock: (layerId: string) => void;
	onRename: (layerId: string, name: string | undefined) => void;
}

const SortableLayerSection = memo(function SortableLayerSection({
	layerId,
	children,
	dropIndicator,
	onToggleExpansion,
	onSelect,
	onDelete,
	onToggleVisibility,
	onToggleLock,
	onRename,
	...headerProps
}: SortableLayerSectionProps) {
	const {
		attributes,
		listeners,
		setNodeRef,
		transform,
		transition,
		isDragging,
		isOver,
		active,
	} = useSortable({
		id: `layer-sort-${layerId}`,
		data: {
			type: "layer",
			layerId,
		},
	});

	const style = {
		transform: CSS.Transform.toString(transform),
		transition,
		opacity: isDragging ? 0.5 : 1,
	};

	const sortId = `layer-sort-${layerId}`;
	const showIndicatorBefore =
		dropIndicator?.overId === sortId && dropIndicator.position === "before";
	const showIndicatorAfter =
		dropIndicator?.overId === sortId && dropIndicator.position === "after";
	// A dragged layer lands in a folder only at the middle of its row, while a
	// dragged element lands in a layer anywhere on its row and never in a folder.
	const isDropTarget =
		active?.data.current?.type === "layer"
			? dropIndicator?.overId === sortId && dropIndicator.position === "inside"
			: isOver && !headerProps.isFolder;

	const handleToggleExpansion = useEventCallback(() =>
		onToggleExpansion(layerId),
	);
	const handleSelect = useEventCallback(() => onSelect?.(layerId));
	const handleDelete = useEventCallback(() => onDelete(layerId));
	const handleToggleVisibility = useEventCallback(() =>
		onToggleVisibility(layerId),
	);
	const handleToggleLock = useEventCallback(() => onToggleLock(layerId));
	const handleRename = useEventCallback((name: string | undefined) =>
		onRename(layerId, name),
	);

	return (
		<>
			{showIndicatorBefore && (
				<div className="h-0.5 bg-accent rounded-full mx-1" />
			)}
			<div style={style} className="space-y-0.5">
				<div ref={setNodeRef} {...attributes} {...listeners}>
					<DroppableLayerHeader
						{...headerProps}
						onToggleExpansion={handleToggleExpansion}
						onSelect={handleSelect}
						onDelete={handleDelete}
						onToggleVisibility={handleToggleVisibility}
						onToggleLock={handleToggleLock}
						onRename={handleRename}
						isOver={isDropTarget}
						disableRename={isDragging}
					/>
				</div>
				{children}
			</div>
			{showIndicatorAfter && (
				<div className="h-0.5 bg-accent rounded-full mx-1" />
			)}
		</>
	);
});

interface EditingScopeHeaderProps {
	scopeElement: AnyArtObject;
	onExit: () => void;
}

const EditingScopeHeader = memo(function EditingScopeHeader({
	scopeElement,
	onExit,
}: EditingScopeHeaderProps) {
	const t = useTranslation();

	const scopeName = scopeElement.name || getElementTypeLabel(scopeElement, t);

	return (
		<>
			<IconButton $size="xs" $variant="ghost" onClick={onExit}>
				<ArrowLeft size={14} />
			</IconButton>
			<span className="text-xs/none font-medium text-foreground truncate flex-1 ml-1">
				{scopeName}
			</span>
		</>
	);
});

/** `…` menu of the panel header: narrows the list to locked / hidden entries. */
const LayerFilterMenu = memo(function LayerFilterMenu({
	filter,
	onChange,
}: {
	filter: LayerPanelFilter;
	onChange: (filter: LayerPanelFilter) => void;
}) {
	const t = useTranslation();

	return (
		<Menu.Root>
			<BUIMenu.Trigger
				render={
					<IconButton
						$size="xs"
						$variant="ghost"
						title={t("layerPanel.filter")}
					>
						<Ellipsis size={14} />
					</IconButton>
				}
			/>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup>
						<Menu.Group>
							<Menu.GroupLabel>{t("layerPanel.filter")}</Menu.GroupLabel>
							<Menu.CheckboxItem
								checked={filter.locked}
								closeOnClick
								onCheckedChange={(locked) => onChange({ ...filter, locked })}
							>
								<Menu.CheckboxItemIndicator
									keepMounted
									className="data-unchecked:invisible"
								>
									<Check size={12} />
								</Menu.CheckboxItemIndicator>
								{t("layerPanel.filterLocked")}
							</Menu.CheckboxItem>
							<Menu.CheckboxItem
								checked={filter.hidden}
								closeOnClick
								onCheckedChange={(hidden) => onChange({ ...filter, hidden })}
							>
								<Menu.CheckboxItemIndicator
									keepMounted
									className="data-unchecked:invisible"
								>
									<Check size={12} />
								</Menu.CheckboxItemIndicator>
								{t("layerPanel.filterHidden")}
							</Menu.CheckboxItem>
						</Menu.Group>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
});

function useLayerPanelDragDrop(deps: {
	commands: {
		moveLayerNode: (nodeId: string, placement: LayerNodePlacement) => void;
		reorderElements: (
			layerId: string,
			oldIndex: number,
			newIndex: number,
		) => void;
		moveElementToLayer: (
			sourceLayerId: string,
			elementIndex: number,
			targetLayerId: string,
			targetIndex?: number,
		) => void;
		extractSourceFromCompoundPath: (
			compoundPathId: string,
			sourceId: string,
			targetLayerId: string,
			targetIndex?: number,
		) => void;
		reorderCompoundPathSource: (
			compoundPathId: string,
			fromIndex: number,
			toIndex: number,
		) => void;
		extractChildFromGroup: (
			groupId: string,
			childId: string,
			layerId: string,
			insertIndex?: number,
		) => void;
		reorderGroupChildren: (
			groupId: string,
			fromIndex: number,
			toIndex: number,
		) => void;
		extractChildFromBlend: (
			blendId: string,
			childId: string,
			layerId: string,
			insertIndex?: number,
		) => void;
		reorderBlendChildren: (
			blendId: string,
			fromIndex: number,
			toIndex: number,
		) => void;
	};
	document: {
		layerNodes: PanelLayerList;
		layerTree: LayerTreeView;
		objects: Readonly<Record<string, AnyArtObject>>;
	};
}) {
	const [dropIndicator, setDropIndicator] = useState<DropIndicator>(null);

	const updateDropIndicator = useEventCallback(
		(event: DragMoveEvent | DragOverEvent) => {
			const next = resolveDropIndicator(event, deps.document);
			// Returning the same object skips rendering the panel on every move.
			setDropIndicator((prev) =>
				prev?.overId === next?.overId && prev?.position === next?.position
					? prev
					: next,
			);
		},
	);

	const handleDragEnd = useEventCallback((event: DragEndEvent) => {
		setDropIndicator(null);

		const action = resolveDragEndAction(event, deps.document);
		if (!action) return;

		const { commands } = deps;
		switch (action.type) {
			case "moveLayerNode":
				commands.moveLayerNode(action.nodeId, action.placement);
				break;
			case "reorderElements":
				commands.reorderElements(
					action.layerId,
					action.oldIndex,
					action.newIndex,
				);
				break;
			case "moveElementToLayer":
				commands.moveElementToLayer(
					action.sourceLayerId,
					action.elementIndex,
					action.targetLayerId,
					action.targetIndex,
				);
				break;
			case "extractSourceFromCompoundPath":
				commands.extractSourceFromCompoundPath(
					action.compoundPathId,
					action.sourceId,
					action.targetLayerId,
					action.targetIndex,
				);
				break;
			case "reorderCompoundPathSource":
				commands.reorderCompoundPathSource(
					action.compoundPathId,
					action.fromIndex,
					action.toIndex,
				);
				break;
			case "extractChildFromGroup":
				commands.extractChildFromGroup(
					action.groupId,
					action.childId,
					action.targetLayerId,
					action.targetIndex,
				);
				break;
			case "reorderGroupChildren":
				commands.reorderGroupChildren(
					action.groupId,
					action.fromIndex,
					action.toIndex,
				);
				break;
			case "extractChildFromBlend":
				commands.extractChildFromBlend(
					action.blendId,
					action.childId,
					action.targetLayerId,
					action.targetIndex,
				);
				break;
			case "reorderBlendChildren":
				commands.reorderBlendChildren(
					action.blendId,
					action.fromIndex,
					action.toIndex,
				);
				break;
		}
	});

	const clearDropIndicator = useEventCallback(() => setDropIndicator(null));

	return {
		updateDropIndicator,
		handleDragEnd,
		dropIndicator,
		clearDropIndicator,
	};
}

function useLayerPanelOperations(deps: {
	commands: {
		addLayer: (layer: LayerNode) => void;
		renameLayer: (layerId: string, name: string) => void;
		updateLayerBlendMode: (layerId: string, blendMode: BlendMode) => void;
		updateLayerOpacity: (layerId: string, opacity: number) => void;
	};
	selection: Pick<
		PaplicoSelection,
		"setCurrentLayer" | "selectElement" | "toggleElement" | "selectMultiple"
	>;
	document: {
		layerNodes: Readonly<Record<string, Snapshot<LayerNode>>>;
		objects: Readonly<Record<string, AnyArtObject>>;
	};
	selectedElementIds: readonly string[];
	currentLayerId: string | null;
	t: (key: string) => string;
}) {
	const selectedNode = deps.currentLayerId
		? deps.document.layerNodes[deps.currentLayerId]
		: undefined;
	const selectedLayer =
		selectedNode && isLayer(selectedNode) ? selectedNode : undefined;

	const blendTarget = selectedLayer
		? {
				id: selectedLayer.id,
				name: selectedLayer.name,
				label: `${deps.t("common.layer")}: ${selectedLayer.name}`,
				blendMode: selectedLayer.blendMode ?? ("normal" as BlendMode),
				opacity: selectedLayer.opacity,
			}
		: null;

	const handleAddLayer = useEventCallback(() => {
		const layerCount = Object.values(deps.document.layerNodes).filter(
			isLayer,
		).length;
		const newLayerId = `layer-${Date.now()}`;
		const newLayerName = `Layer ${layerCount + 1}`;
		const newLayer = createDefaultLayer(newLayerId, newLayerName);
		deps.commands.addLayer(newLayer);
		deps.selection.setCurrentLayer(newLayerId);
	});

	const handleAddFolder = useEventCallback(() => {
		const folderCount = Object.values(deps.document.layerNodes).filter(
			isLayerFolder,
		).length;
		deps.commands.addLayer(
			createDefaultLayerFolder(
				`folder-${Date.now()}`,
				`${deps.t("layerPanel.folder")} ${folderCount + 1}`,
			),
		);
	});

	const handleSelectLayer = useEventCallback((layerId: string) => {
		deps.selection.setCurrentLayer(layerId);
	});

	const handleSelectElement = useEventCallback(
		(element: AnyArtObject, layerId: string, event: MouseEvent) => {
			const isMetaOrCtrl = event.metaKey || event.ctrlKey;
			const isShift = event.shiftKey;

			if (isMetaOrCtrl) {
				const bounds = calculateElementBounds(element);
				deps.selection.toggleElement(element.id, bounds);
			} else if (isShift && deps.selectedElementIds.length > 0) {
				const layer = deps.document.layerNodes[layerId];
				if (!layer || !isLayer(layer)) return;
				// Reverse to match display order (last = top)
				const displayIds = [...layer.elementIds].reverse();
				const lastSelectedId = deps.selectedElementIds.at(-1);
				if (!lastSelectedId) return;
				const anchorIdx = displayIds.indexOf(lastSelectedId);
				const targetIdx = displayIds.indexOf(element.id);
				if (anchorIdx < 0 || targetIdx < 0) return;
				const [from, to] =
					anchorIdx < targetIdx
						? [anchorIdx, targetIdx]
						: [targetIdx, anchorIdx];
				const rangeIds = displayIds.slice(from, to + 1);
				deps.selection.selectMultiple(rangeIds);
			} else {
				deps.selection.selectElement(element.id);
			}
		},
	);

	const handleRenameLayer = useEventCallback((name: string) => {
		if (!blendTarget) return;
		deps.commands.renameLayer(blendTarget.id, name);
	});

	const handleUpdateBlendMode = useEventCallback((value: BlendMode) => {
		if (!blendTarget) return;
		deps.commands.updateLayerBlendMode(blendTarget.id, value);
	});

	const handleUpdateOpacity = useEventCallback((value: number) => {
		if (!blendTarget) return;
		deps.commands.updateLayerOpacity(blendTarget.id, value);
	});

	return {
		handleAddLayer,
		handleAddFolder,
		handleSelectLayer,
		handleSelectElement,
		handleRenameLayer,
		handleUpdateBlendMode,
		handleUpdateOpacity,
		blendTarget,
	};
}

// --- Helper functions ---

const restrictLayerDragToVertical: Modifier = ({ active, transform }) => {
	if (active?.data?.current?.type !== "layer") return transform;
	return {
		...transform,
		x: 0,
	};
};

function useLayerPanelSensors() {
	return useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, {
			activationConstraint: { delay: 200, tolerance: 8 },
		}),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);
}
const DND_MODIFIERS = [restrictLayerDragToVertical];

/** Whether the panel lists the element's children under a foldable row. */
function isExpandableRow(element: AnyArtObject): boolean {
	return (
		isGroup(element) ||
		isCompoundPath(element) ||
		isBlend(element) ||
		isMesh(element)
	);
}

/** Child ids the panel lists under the element's row, empty for a row that does not expand. */
function getListedChildIds(element: AnyArtObject): readonly string[] {
	return isExpandableRow(element) ? (getContainerChildIds(element) ?? []) : [];
}

/** The icon that stands for the element's kind on its row, told apart the same way as getElementTypeLabel. */
function getElementTypeIcon(element: AnyArtObject): LucideIcon {
	switch (element.type) {
		case "path":
			return PenTool;
		case "image":
			return ImageIcon;
		case "group":
			return element.clipPathId ? Crop : GroupIcon;
		case "text":
			return Type;
		case "compound-path":
			return Combine;
		case "blend":
			return Blend;
		case "mesh":
			return Grid3x3;
		case "custom":
			return isScene3DElement(element) ? Box : Puzzle;
		case "repeat":
			return Repeat2;
	}
}

export function getElementTypeLabel(
	element: Pick<AnyArtObject, "type">,
	t: (key: LocalizeKeys) => string,
): string {
	switch (element.type) {
		case "path":
			return t("common.path");
		case "image":
			return t("common.image");
		case "group":
			if ((element as Group).clipPathId) return t("common.clipGroup");
			return t("common.group");
		case "text":
			return t("common.text");
		case "compound-path":
			return t("common.compoundPath");
		case "blend":
			return t("common.blend");
		case "mesh":
			return t("common.meshWarp");
		case "custom":
			return (element as Partial<CustomElement>).customType === SCENE3D_TYPE
				? t("common.scene3d")
				: t("common.customElement");
		default:
			return t("common.element");
	}
}

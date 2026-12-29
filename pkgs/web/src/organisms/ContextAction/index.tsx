import {
	canBecomeGuide,
	canOutlineStrokes,
	localAppearances,
} from "@paplico/core/document";
import { getArtboardBounds } from "@paplico/core/schema";
import { worldToScreen } from "@paplico/core/utils";
import { isScene3DElement } from "@paplico/ext-scene3d";
import { Copy, SquareDashed, Trash2 } from "lucide-react";
import { useDeferredValue, useEffect, useRef } from "react";
import { useSnapshot } from "valtio";
import { FillStrokeSwatchPicker } from "@/components/FillStrokeSwatchPicker";
import { IconButton } from "@/components/IconButton";
import { Separator } from "@/components/Separator";
import { Tooltip } from "@/components/Tooltip";
import {
	usePaplico,
	usePaplicoCommands,
	usePaplicoMaybe,
	usePaplicoSelection,
	usePaplicoStore,
} from "@/contexts/PaplicoContext";
import { useTargetViewport } from "@/contexts/ViewIdContext";
import { useSelectedElements } from "@/hooks/paplico/useSelectedElements";
import { useSelectedScene3DNodeId } from "@/hooks/useScene3DTool";
import { useTranslation } from "@/locales";
import { PathEditCutModeToggle } from "@/organisms/PathEditCutModeToggle";
import { PathEditSculptModeToggle } from "@/organisms/PathEditSculptModeToggle";
import { TextCharTouchModeToggle } from "@/organisms/TextControls/TextCharTouchModeToggle";
import { uiState } from "@/stores/uiStore";
import { useEventCallback } from "@/utils/hooks";
import { AdjustColorAction } from "./AdjustColorAction";
import { CharTouchAdjustControls } from "./CharTouchControls";
import { ContextActionsBar } from "./ContextActionsBar";
import { ElementActions } from "./ElementActions";
import { ElementCandidateActions } from "./ElementCandidateActions";
import { GradientStopActions } from "./GradientStopActions";
import { GradientTargetFillActions } from "./GradientTargetFillActions";
import { MoreActionsMenu } from "./MoreActionsMenu";
import { Scene3DNodeActions } from "./Scene3DNodeActions";
import { SkewPivotToggle } from "./SkewPivotToggle";
import { StrokeWidthEditTargetToggle } from "./StrokeWidthEditTargetToggle";
import { TextEditActions } from "./TextEditActions";
import { TextStyleActions } from "./TextStyleActions";

interface SelectionMenuOverlayProps {
	canvasWidth: number;
	canvasHeight: number;
}

export function ContextActionsOverlay({
	canvasWidth,
	canvasHeight,
}: SelectionMenuOverlayProps) {
	const paplico = usePaplicoMaybe();
	if (!paplico) return null;

	return (
		<ContextActionsOverlayInner
			canvasWidth={canvasWidth}
			canvasHeight={canvasHeight}
		/>
	);
}

function ContextActionsOverlayInner({
	canvasWidth,
	canvasHeight,
}: SelectionMenuOverlayProps) {
	const t = useTranslation();
	const paplico = usePaplico();
	const store = usePaplicoStore();
	const commands = usePaplicoCommands();
	const selection = usePaplicoSelection();
	const snap = useSnapshot(store);
	const uiSnap = useSnapshot(uiState);
	const viewport = useTargetViewport();

	const selectedIds = snap.selectedElementIds;
	const elementBounds = snap.selectionBounds;
	// Node selected inside an edited 3D scene: the bar anchors to the scene
	// element and shows node actions only.
	const scene3dSelectedNodeId = useSelectedScene3DNodeId();
	const scene3dNode =
		snap.isolatedEdit && scene3dSelectedNodeId != null
			? snap.document.objects[snap.isolatedEdit.elementId]
			: null;
	const scene3dNodeBounds = isScene3DElement(scene3dNode)
		? {
				minX: scene3dNode.x - scene3dNode.width / 2,
				minY: scene3dNode.y - scene3dNode.height / 2,
				maxX: scene3dNode.x + scene3dNode.width / 2,
				maxY: scene3dNode.y + scene3dNode.height / 2,
			}
		: null;
	const selectedArtboardId = snap.selectedArtboardId;
	const selectedArtboard = selectedArtboardId
		? (snap.document.artboards.find((a) => a.id === selectedArtboardId) ?? null)
		: null;
	const artboardBounds = selectedArtboard
		? getArtboardBounds(selectedArtboard)
		: null;
	const isTextEditing = uiSnap.textEditState.isEditing;
	const isScene3DNodeContext = scene3dNodeBounds != null;

	// While a scene node is selected, the bar shows node actions only — the
	// general element actions are suppressed even if a selection lingers.
	const hasElementSelection =
		!isScene3DNodeContext && selectedIds.length > 0 && elementBounds != null;
	const hasArtboardSelection =
		!isScene3DNodeContext && selectedArtboardId && artboardBounds;
	const hasSingleSelection = !isScene3DNodeContext && selectedIds.length === 1;
	const selectedElements = useSelectedElements(store);
	const toolSnap = useSnapshot(paplico.tools.state);
	// The gradient tool's bar stays on gradient editing: arranging, duplicating,
	// deselecting, deleting and the overflow menu are left out.
	const isGradientTool = toolSnap.currentTool === "gradient";
	// Gradient tool with a single element selected: the stop-scoped actions
	// stay visible for the whole session.
	const isGradientToolContext =
		!isScene3DNodeContext &&
		!isTextEditing &&
		isGradientTool &&
		hasSingleSelection;
	// Cutting reaches any editable path, not only the selected one, so it needs
	// no selection of its own beyond what already keeps the bar on screen.
	const isPathEditToolContext =
		!isScene3DNodeContext &&
		!isTextEditing &&
		toolSnap.currentTool === "path-edit";
	const isStrokeWidthEditToolContext =
		!isScene3DNodeContext &&
		!isTextEditing &&
		toolSnap.currentTool === "stroke-width-edit" &&
		hasSingleSelection;
	// A single element shears in its own space under either pivot, so the
	// pivot only matters for several.
	const isSkewToolContext =
		!isScene3DNodeContext &&
		!isTextEditing &&
		toolSnap.currentTool === "skew" &&
		hasElementSelection &&
		selectedIds.length > 1;
	const hasFillOrStrokeInSelection =
		!isScene3DNodeContext &&
		selectedElements.some((el) =>
			localAppearances(el.filters).some(
				(f) => f.processor === "fill" || f.processor === "stroke",
			),
		);
	// An element inside a guide container is a guide without the mark.
	const isGuide = (el: (typeof selectedElements)[number]) =>
		selection.findGuideOwnerId(el.id) !== null;
	const hasOutlinableInSelection =
		!isScene3DNodeContext &&
		selectedElements.some(
			(el) => !isGuide(el) && (el.type === "text" || canOutlineStrokes(el)),
		);
	const hasArtworkInSelection = selectedElements.some(
		(el) => !isGuide(el) && canBecomeGuide(el),
	);
	const hasGuideInSelection = selectedElements.some(isGuide);
	const meshWarpIdsInSelection = selectedElements
		.filter((el) => el.type === "mesh")
		.map((el) => el.id);
	// Only offered for a lone element that has none: with one already there,
	// the bar shows the button that opens it instead.
	const maskTargetId =
		selectedElements.length === 1 && !selectedElements[0].mask
			? selectedElements[0].id
			: null;
	const singleSelectedId = hasSingleSelection ? selectedIds[0] : null;

	const handleDeselectAll = useEventCallback(() => {
		paplico.shortcuts.executeCommand("paplico.deselectAll");
	});

	const handleDuplicateArtboard = useEventCallback(() => {
		if (!selectedArtboardId) return;
		const copyId = commands.duplicateArtboard(selectedArtboardId);
		if (copyId) selection.selectArtboard(copyId);
	});

	const handleDelete = useEventCallback(() => {
		if (hasArtboardSelection) {
			commands.deleteArtboard(selectedArtboardId);
		} else {
			commands.deleteElements([...selectedIds]);
			selection.clear();
		}
	});

	useEffect(() => {
		const isContextActionsTarget = (target: EventTarget | null): boolean => {
			if (!(target instanceof Element)) return false;
			return (
				target.closest("[data-context-actions-root]") !== null ||
				target.closest("[data-context-actions-popover]") !== null
			);
		};

		const blockNativeWheelZoom = (event: WheelEvent) => {
			if (!event.ctrlKey) return;
			if (!isContextActionsTarget(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
		};

		const blockNativeGesture = (event: Event) => {
			if (!isContextActionsTarget(event.target)) return;
			event.preventDefault();
			event.stopPropagation();
		};

		window.addEventListener("wheel", blockNativeWheelZoom, {
			capture: true,
			passive: false,
		});
		window.addEventListener("gesturestart", blockNativeGesture, {
			capture: true,
		});
		window.addEventListener("gesturechange", blockNativeGesture, {
			capture: true,
		});
		window.addEventListener("gestureend", blockNativeGesture, {
			capture: true,
		});
		return () => {
			window.removeEventListener("wheel", blockNativeWheelZoom, {
				capture: true,
			});
			window.removeEventListener("gesturestart", blockNativeGesture, {
				capture: true,
			});
			window.removeEventListener("gesturechange", blockNativeGesture, {
				capture: true,
			});
			window.removeEventListener("gestureend", blockNativeGesture, {
				capture: true,
			});
		};
	}, []);

	const bounds = scene3dNodeBounds
		? scene3dNodeBounds
		: hasArtboardSelection
			? artboardBounds
			: hasElementSelection
				? elementBounds
				: null;

	// Defer the bar's first mount so the discrete selection event's sync
	// render stays cheap; hiding (bounds gone) still takes effect instantly.
	const deferredShowBar = useDeferredValue(bounds != null);

	// While editing, anchor the bar where the edit began (the caret's region)
	// instead of the selection bounds — the selection pins to the chain head,
	// which sits elsewhere when editing a downstream flow region. The anchor
	// survives the edit → touch-type transition so toggling the mode from the
	// bar doesn't jump the bar itself.
	const charTouchMode = toolSnap.textCharTouchMode;
	const editAnchorRef = useRef<{ x: number; y: number } | null>(null);
	if (isTextEditing) {
		editAnchorRef.current ??= {
			x: uiSnap.textEditState.cursorX,
			y: uiSnap.textEditState.cursorY,
		};
	} else if (!charTouchMode) {
		editAnchorRef.current = null;
	}

	// Element candidates: a pick list of their own at the pressed point,
	// with or without a selection.
	const toolSession = snap.toolSession;
	if (toolSession?.type === "element-candidates") {
		const pressed = worldToScreen(
			toolSession.point.x,
			toolSession.point.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		// The bar hangs above its anchor; the gap keeps a finger or pen tip
		// from covering the first row.
		return (
			<ContextActionsBar anchor={{ x: pressed.x, y: pressed.y - 16 }}>
				<ElementCandidateActions candidates={toolSession.candidates} />
			</ContextActionsBar>
		);
	}

	if (!bounds || !deferredShowBar) return null;

	const worldOffsetY = 40 / viewport.zoom;
	const editAnchor =
		isTextEditing || charTouchMode ? editAnchorRef.current : null;
	const barAnchor = worldToScreen(
		editAnchor ? editAnchor.x : (bounds.minX + bounds.maxX) / 2,
		(editAnchor ? editAnchor.y : bounds.maxY) + worldOffsetY,
		viewport,
		canvasWidth,
		canvasHeight,
	);

	// Touch-type mode: dedicated per-char adjustments only — the standard
	// element actions (cut/copy/paste etc.) don't apply to char selections
	if (charTouchMode) {
		return (
			<ContextActionsBar anchor={barAnchor}>
				<CharTouchAdjustControls />
				<TextCharTouchModeToggle />
			</ContextActionsBar>
		);
	}

	return (
		<ContextActionsBar anchor={barAnchor}>
			{isPathEditToolContext && (
				<>
					<PathEditCutModeToggle $size="md" />
					<PathEditSculptModeToggle />
					<Separator orientation="vertical" className="mx-0.5 h-5" />
				</>
			)}
			{isStrokeWidthEditToolContext && (
				<>
					<StrokeWidthEditTargetToggle />
					<Separator orientation="vertical" className="mx-0.5 h-5" />
				</>
			)}
			{isSkewToolContext && (
				<>
					<SkewPivotToggle />
					<Separator orientation="vertical" className="mx-0.5 h-5" />
				</>
			)}
			{isGradientToolContext && (
				<>
					<GradientStopActions />
					<GradientTargetFillActions />
				</>
			)}
			{!isTextEditing && hasElementSelection && hasFillOrStrokeInSelection && (
				<FillStrokeSwatchPicker
					className="h-9 w-9 flex-none"
					popoverSide="top"
					popoverSideOffset={12}
					popoverAlign="start"
					popoverPositionMethod="absolute"
					popoverContentWrapperProps={{
						"data-context-actions-popover": "",
					}}
				/>
			)}
			{isScene3DNodeContext && <Scene3DNodeActions />}
			{!isScene3DNodeContext && isTextEditing && <TextEditActions />}
			{!isScene3DNodeContext &&
				!isTextEditing &&
				!isGradientTool &&
				hasElementSelection &&
				selectedElements.length === selectedIds.length &&
				selectedElements.every((element) => element.type === "text") && (
					<TextStyleActions />
				)}
			{!isScene3DNodeContext && !isTextEditing && (
				<ElementActions
					selectedIds={selectedIds}
					selectedElements={selectedElements}
					hasElementSelection={hasElementSelection}
					hideArrangeAndDuplicate={
						isGradientTool || Boolean(hasArtboardSelection)
					}
				/>
			)}
			{!isTextEditing && hasArtboardSelection && (
				<Tooltip content={t("contextActions.duplicate")} side="bottom">
					<IconButton
						$size="md"
						$variant="ghost"
						className="text-foreground"
						onClick={handleDuplicateArtboard}
					>
						<Copy size={18} />
					</IconButton>
				</Tooltip>
			)}
			{!isTextEditing && hasElementSelection && !isGradientTool && (
				<Tooltip content={t("contextActions.deselectAll")} side="bottom">
					<IconButton
						$size="md"
						$variant="ghost"
						className="text-foreground"
						onClick={handleDeselectAll}
					>
						<SquareDashed size={18} />
					</IconButton>
				</Tooltip>
			)}
			{!isTextEditing && hasElementSelection && <AdjustColorAction />}
			{!isTextEditing && hasElementSelection && !isGradientTool && (
				<MoreActionsMenu
					selectedIds={selectedIds}
					hasOutlinableInSelection={hasOutlinableInSelection}
					hasArtworkInSelection={hasArtworkInSelection}
					hasGuideInSelection={hasGuideInSelection}
					maskTargetId={maskTargetId}
					singleSelectedId={singleSelectedId}
					meshWarpIdsInSelection={meshWarpIdsInSelection}
				/>
			)}
			{!isScene3DNodeContext && !isTextEditing && !isGradientTool && (
				<Tooltip content={t("contextActions.delete")} side="bottom">
					<IconButton
						$size="md"
						$variant="ghost"
						className="text-danger"
						onClick={handleDelete}
					>
						<Trash2 size={18} />
					</IconButton>
				</Tooltip>
			)}
		</ContextActionsBar>
	);
}

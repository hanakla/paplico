import { createDefaultColor } from "@paplico/core/document";
import type { Color } from "@paplico/core/schema";
import {
	BucketFillTool,
	isSameShape,
	SHAPE_PRESETS,
	type ShapeOption,
	type ToolType,
} from "@paplico/core/tools";
import { SCENE3D_TYPE } from "@paplico/ext-scene3d";
import { debounce } from "es-toolkit";
import {
	ArrowUpDown,
	Box,
	Circle,
	Eraser,
	FlipHorizontal2,
	Frame,
	Grid3x3,
	GripVertical,
	Italic,
	Menu as MenuIcon,
	MousePointer,
	PaintBucket,
	Pen,
	PenTool,
	Pentagon,
	Pipette,
	Redo,
	Route,
	Scaling,
	Slash,
	Spline,
	Square,
	Star,
	Triangle,
	Type,
	Undo,
	X as XIcon,
} from "lucide-react";
import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useSnapshot } from "valtio";
import { Button } from "@/components/Button";
import { ColorPickerThin } from "@/components/ColorPicker2";
import { FillStrokeSwatchPicker } from "@/components/FillStrokeSwatchPicker";
import { IconButton } from "@/components/IconButton";
import { Popover } from "@/components/Popover";
import { Portal } from "@/components/Portal";
import { Resizable } from "@/components/Resizable";
import { Separator } from "@/components/Separator";
import { Slider } from "@/components/Slider";
import { Tooltip } from "@/components/Tooltip";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useActiveColors } from "@/hooks/useActiveColors";
import { useCanvasObstacle } from "@/hooks/useCanvasObstacle";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useTranslation } from "@/locales";
import {
	BRUSH_DESIGNER_PANEL_MAX_WIDTH,
	BRUSH_DESIGNER_PANEL_MIN_WIDTH,
	setBrushDesignerPanelOpen,
	setBrushDesignerPanelWidth,
	setBrushPanelOpen,
	toggleBrushPanel,
	uiState,
	useUIState,
} from "@/stores/uiStore";
import { useEventCallback } from "@/utils/hooks";
import { twm } from "@/utils/tailwind";
import { MobileMenuSheet } from "../MobileMenuSheet";
import { BrushDesignerPanel, BrushSettingsPanel } from "./BrushTools";

/** The tools the "変形" (Transform) group holds. */
type TransformToolType = Extract<
	ToolType,
	"free-transform" | "mesh-deform" | "skew" | "reflect"
>;

/** How long a flyout stays open when it peeks after a keyboard change. */
const PANEL_PEEK_MS = 800;

export function Toolbar({
	className,
	side = "left",
	mobileMenuProps,
	adjacentPanel,
	edgeAccessory,
}: {
	className?: string;
	side?: "left" | "right";
	mobileMenuProps?: MobileMenuSheet.Props;
	/** Floats just outside the toolbar, or outside the docked panel while one is open. */
	edgeAccessory?: ReactNode;
	/** Panel docked next to the toolbar; the toolbar owns its frame and resizing. */
	adjacentPanel?: {
		desktop: ReactNode;
		mobile?: ReactNode;
		width: number;
		minWidth: number;
		maxWidth: number;
		onWidthChange: (width: number) => void;
	};
}) {
	const t = useTranslation();
	const layoutMode = useLayoutMode();
	const railObstacleRef = useCanvasObstacle("toolbar");
	const [menuSheetOpen, setMenuSheetOpen] = useState(false);
	const paplico = usePaplico();
	const tools = paplico.tools;
	const commands = paplico.commands;
	const store = paplico.uiState;
	const isReadonly = paplico.isReadonly;

	const snap = useSnapshot(tools.state);
	const docSnap = useSnapshot(store);
	const uiSnap = useUIState();

	// Everything anchored to the toolbar opens toward the canvas.
	const outwardSide = side === "left" ? "right" : "left";

	// Toggle brush panel with B key when pen tool is active or brush panel is open
	// biome-ignore lint/correctness/useExhaustiveDependencies: stable ref via useEventCallback
	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if (e.code !== "KeyB") return;
			// If brush panel is open, always close it (even if focus is inside the panel's input, e.g. size slider)
			if (uiState.brushPanelOpen) {
				e.preventDefault();
				e.stopPropagation();
				setBrushPanelOpen(false);
				return;
			}
			// Toggle open when pen tool is active and focus is not in a text input
			if (
				tools.state.currentTool === "pen" &&
				!(e.target instanceof HTMLInputElement) &&
				!(e.target instanceof HTMLTextAreaElement)
			) {
				e.preventDefault();
				e.stopPropagation();
				toggleBrushPanel();
			}
		};
		window.addEventListener("keydown", handler, { capture: true });

		return () =>
			window.removeEventListener("keydown", handler, { capture: true });
	}, []);

	const { currentFill } = useActiveColors();

	// Pen tool button behavior:
	// - Short press + other tool active: switch to pen tool
	// - Short press + pen tool active: toggle brush panel
	// - Long press + other tool active: switch to pen tool + open brush panel
	// - Long press + pen tool active: open brush panel
	const penButtonRef = useRef<HTMLButtonElement>(null);
	const brushPanelRef = useRef<HTMLDivElement>(null);
	const penLongPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const penLongPressed = useRef(false);
	const brushDesignerPanelOpen = uiSnap.brushDesignerPanelOpen;
	const designerInitialPresetUidRef = useRef<string | null>(null);

	const handleOpenMenuSheet = useEventCallback(() => {
		setMenuSheetOpen(true);
	});
	const handleCloseMenuSheet = useEventCallback(() => {
		setMenuSheetOpen(false);
	});

	const openBrushDesignerPanel = useEventCallback(() => {
		designerInitialPresetUidRef.current = uiState.selectedBrushPresetUid;
		setBrushPanelOpen(false);
		setBrushDesignerPanelOpen(true);
	});

	const closeBrushDesignerPanel = useEventCallback(() => {
		setBrushDesignerPanelOpen(false);
	});

	const handleBrushPresetSaved = useEventCallback(() => {
		setBrushPanelOpen(true);
	});

	const handlePenToolPointerDown = useEventCallback(() => {
		penLongPressed.current = false;
		penLongPressTimer.current = setTimeout(() => {
			penLongPressed.current = true;
			penLongPressTimer.current = null;
			// Long press: activate pen tool + open brush panel
			tools.setCurrentTool("pen");
			setBrushDesignerPanelOpen(false);
			setBrushPanelOpen(true);
		}, 300);
	});

	const handlePenToolPointerUp = useEventCallback(() => {
		if (penLongPressed.current) return;

		if (penLongPressTimer.current !== null) {
			clearTimeout(penLongPressTimer.current);
			penLongPressTimer.current = null;
		}

		// Short press
		if (snap.currentTool === "pen") {
			if (brushDesignerPanelOpen) {
				setBrushDesignerPanelOpen(false);
				setBrushPanelOpen(true);
				return;
			}

			setBrushPanelOpen(!uiSnap.brushPanelOpen);
		} else {
			tools.setCurrentTool("pen");
			setBrushDesignerPanelOpen(false);
		}
	});

	// Close brush panel on outside click
	useEffect(() => {
		if (!uiSnap.brushPanelOpen) return;

		const handler = (e: PointerEvent) => {
			const target = e.target as Node;
			if (penButtonRef.current?.contains(target)) return;
			if (brushPanelRef.current?.contains(target)) return;
			setBrushPanelOpen(false);
		};

		document.addEventListener("pointerdown", handler);
		return () => document.removeEventListener("pointerdown", handler);
	}, [uiSnap.brushPanelOpen]);

	const ShapeIcon = getShapeIcon(snap.shapeOption);

	// Shape tool button behavior:
	// - Short press + other tool active: switch to shape tool
	// - Short press + shape tool active: toggle shape panel
	// - Long press + other tool active: switch to shape tool + open shape panel
	// - Long press + shape tool active: open shape panel
	const shapeButtonRef = useRef<HTMLButtonElement>(null);
	const shapePanelRef = useRef<HTMLDivElement>(null);
	const shapeLongPressTimer = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const shapeLongPressed = useRef(false);
	const [shapePanelOpen, setShapePanelOpen] = useState(false);

	const handleShapeToolPointerDown = useEventCallback(() => {
		clearShapePeek();
		shapeLongPressed.current = false;
		shapeLongPressTimer.current = setTimeout(() => {
			shapeLongPressed.current = true;
			shapeLongPressTimer.current = null;
			tools.setCurrentTool("shape");
			setShapePanelOpen(true);
		}, 300);
	});

	const handleShapeToolPointerUp = useEventCallback(() => {
		if (shapeLongPressed.current) return;

		if (shapeLongPressTimer.current !== null) {
			clearTimeout(shapeLongPressTimer.current);
			shapeLongPressTimer.current = null;
		}

		if (snap.currentTool === "shape") {
			setShapePanelOpen(!shapePanelOpen);
		} else {
			tools.setCurrentTool("shape");
		}
	});

	// Peek the shape panel when M / L picks another preset, so the newly picked
	// shape is visible. A side count that matches no preset has nothing to show.
	const clearShapePeek = usePanelPeek(
		SHAPE_PRESETS.find((shape) => isSameShape(shape, snap.shapeOption)) ?? null,
		shapePanelOpen,
		setShapePanelOpen,
	);

	// Close shape panel on outside click
	useEffect(() => {
		if (!shapePanelOpen) return;

		const handler = (e: PointerEvent) => {
			const target = e.target as Node;
			if (shapeButtonRef.current?.contains(target)) return;
			if (shapePanelRef.current?.contains(target)) return;
			setShapePanelOpen(false);
		};

		document.addEventListener("pointerdown", handler);
		return () => document.removeEventListener("pointerdown", handler);
	}, [shapePanelOpen]);

	// Transform group, mirrors the shape group. Unlike shape (one id +
	// sub-type), these are sibling ToolTypes, so the flyout
	// switches currentTool and the group remembers the last-used member.
	const transformButtonRef = useRef<HTMLButtonElement>(null);
	const transformPanelRef = useRef<HTMLDivElement>(null);
	const transformLongPressTimer = useRef<ReturnType<typeof setTimeout> | null>(
		null,
	);
	const transformLongPressed = useRef(false);
	const [transformPanelOpen, setTransformPanelOpen] = useState(false);
	// Starting from the active tool keeps a remount from counting as a change,
	// which would peek the flyout.
	const [lastTransformTool, setLastTransformTool] = useState(() =>
		isTransformToolType(tools.state.currentTool)
			? tools.state.currentTool
			: "free-transform",
	);

	const isTransformTool = isTransformToolType(snap.currentTool);

	// Track group membership changed outside the flyout too (keyboard cycle),
	// so the group button's icon and re-entry target follow the active tool.
	useEffect(() => {
		if (isTransformToolType(snap.currentTool)) {
			setLastTransformTool(snap.currentTool);
		}
	}, [snap.currentTool]);

	// Peek the flyout when D steps to another member, so the active member is
	// visible.
	const clearTransformPeek = usePanelPeek(
		lastTransformTool,
		transformPanelOpen,
		setTransformPanelOpen,
	);

	const handleTransformToolPointerDown = useEventCallback(() => {
		clearTransformPeek();
		transformLongPressed.current = false;
		transformLongPressTimer.current = setTimeout(() => {
			transformLongPressed.current = true;
			transformLongPressTimer.current = null;
			tools.setCurrentTool(lastTransformTool);
			setTransformPanelOpen(true);
		}, 300);
	});

	const handleTransformToolPointerUp = useEventCallback(() => {
		if (transformLongPressed.current) return;
		if (transformLongPressTimer.current !== null) {
			clearTimeout(transformLongPressTimer.current);
			transformLongPressTimer.current = null;
		}
		if (isTransformTool) {
			setTransformPanelOpen(!transformPanelOpen);
		} else {
			tools.setCurrentTool(lastTransformTool);
		}
	});

	const handleTransformToolSelect = useEventCallback(
		(type: TransformToolType) => {
			clearTransformPeek();
			setLastTransformTool(type);
			tools.setCurrentTool(type);
			setTransformPanelOpen(false);
		},
	);

	useEffect(() => {
		if (!transformPanelOpen) return;

		const handler = (e: PointerEvent) => {
			const target = e.target as Node;
			if (transformButtonRef.current?.contains(target)) return;
			if (transformPanelRef.current?.contains(target)) return;
			setTransformPanelOpen(false);
		};

		document.addEventListener("pointerdown", handler);
		return () => document.removeEventListener("pointerdown", handler);
	}, [transformPanelOpen]);

	const handleScene3DToolClick = useEventCallback(() => {
		tools.setCurrentTool(SCENE3D_TYPE);
	});

	return (
		<div className="relative h-full isolate overflow-visible">
			<div
				ref={railObstacleRef}
				className={twm(
					"relative min-w-12 w-fit h-full",
					// On desktop the glass is ChromeGlass, shared with the menu bar
					layoutMode !== "desktop" && "bg-background/80 backdrop-liquid",
					"flex flex-col items-center gap-1 overflow-y-auto z-[10]",
					"pt-notch-top pb-notch-bottom transition-[padding] duration-100",
					side === "left" ? "pl-notch-left" : "pr-notch-right",
					className,
				)}
			>
				{isReadonly && (
					<span className="text-[9px] font-semibold text-muted-foreground px-1 pb-1">
						Read-only
					</span>
				)}
				{mobileMenuProps && layoutMode != null && layoutMode !== "desktop" && (
					<>
						<IconButton
							$size="md"
							$variant="ghost"
							className="flex-none"
							aria-label={t("toolbar.openMenu")}
							onClick={handleOpenMenuSheet}
						>
							<MenuIcon size={16} />
						</IconButton>
						<Separator orientation="horizontal" />
					</>
				)}
				<div
					className={twm(
						"flex flex-col items-center gap-1",
						isReadonly && "opacity-40 pointer-events-none",
					)}
				>
					<Popover.Root open={uiSnap.brushPanelOpen}>
						<Tooltip content={t("toolbar.penTool")} side={outwardSide}>
							<IconButton
								aria-label={t("toolbar.penTool")}
								ref={penButtonRef}
								$size="md"
								$variant="ghost"
								$pressed={snap.currentTool === "pen"}
								className="flex-none"
								onPointerDown={handlePenToolPointerDown}
								onPointerUp={handlePenToolPointerUp}
							>
								<Pen size={16} />
							</IconButton>
						</Tooltip>
						<Popover.Content
							side={outwardSide}
							sideOffset={8}
							align="start"
							anchor={penButtonRef}
						>
							<div ref={brushPanelRef}>
								<BrushSettingsPanel onOpenDesigner={openBrushDesignerPanel} />
							</div>
						</Popover.Content>
					</Popover.Root>

					<Tooltip content={t("toolbar.eraserTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.eraserTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "eraser"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("eraser")}
						>
							<Eraser size={16} />
						</IconButton>
					</Tooltip>

					<Tooltip content={t("toolbar.eyedropperTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.eyedropperTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "eyedropper"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("eyedropper")}
						>
							<Pipette size={16} />
						</IconButton>
					</Tooltip>

					<Tooltip content={t("toolbar.selectTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.selectTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "select"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("select")}
						>
							<MousePointer size={16} />
						</IconButton>
					</Tooltip>

					<Tooltip content={t("toolbar.pathTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.pathTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "path"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("path")}
						>
							<PenTool size={16} />
						</IconButton>
					</Tooltip>

					<Popover.Root open={shapePanelOpen}>
						<Tooltip content={t("toolbar.shapeTool")} side={outwardSide}>
							<IconButton
								aria-label={t("toolbar.shapeTool")}
								ref={shapeButtonRef}
								$size="md"
								$variant="ghost"
								$pressed={snap.currentTool === "shape"}
								className="flex-none"
								onPointerDown={handleShapeToolPointerDown}
								onPointerUp={handleShapeToolPointerUp}
							>
								<ShapeIcon size={16} />
							</IconButton>
						</Tooltip>
						<Popover.Content
							side={outwardSide}
							sideOffset={8}
							align="center"
							anchor={shapeButtonRef}
						>
							<div ref={shapePanelRef}>
								<ShapeSettingsPanel tooltipSide={outwardSide} />
							</div>
						</Popover.Content>
					</Popover.Root>

					<Tooltip content={t("toolbar.textTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.textTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "text"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("text")}
						>
							<Type size={16} />
						</IconButton>
					</Tooltip>

					<Separator orientation="horizontal" />

					<Popover.Root open={snap.currentTool === "bucket-fill"}>
						<Tooltip content={t("toolbar.bucketFillTool")} side={outwardSide}>
							<Popover.Trigger>
								<IconButton
									aria-label={t("toolbar.bucketFillTool")}
									$size="md"
									$variant="ghost"
									$pressed={snap.currentTool === "bucket-fill"}
									onClick={() => {
										if (currentFill) {
											tools.setFillColor(currentFill);
										}
										tools.setCurrentTool("bucket-fill");
									}}
								>
									<PaintBucket size={16} />
								</IconButton>
							</Popover.Trigger>
						</Tooltip>
						<Popover.Content side={outwardSide} sideOffset={8} align="center">
							<BucketFillPanel />
						</Popover.Content>
					</Popover.Root>

					<Tooltip content={t("toolbar.pathEditTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.pathEditTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "path-edit"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("path-edit")}
						>
							<Route size={16} />
						</IconButton>
					</Tooltip>

					<Popover.Root open={transformPanelOpen}>
						<Tooltip content={t("toolbar.transformTool")} side={outwardSide}>
							<IconButton
								aria-label={t("toolbar.transformTool")}
								ref={transformButtonRef}
								$size="md"
								$variant="ghost"
								$pressed={isTransformTool}
								className="flex-none"
								onPointerDown={handleTransformToolPointerDown}
								onPointerUp={handleTransformToolPointerUp}
							>
								{lastTransformTool === "skew" ? (
									<Italic size={16} />
								) : lastTransformTool === "reflect" ? (
									<FlipHorizontal2 size={16} />
								) : lastTransformTool === "mesh-deform" ? (
									<Grid3x3 size={16} />
								) : (
									<Scaling size={16} />
								)}
							</IconButton>
						</Tooltip>
						<Popover.Content
							side={outwardSide}
							sideOffset={8}
							align="center"
							anchor={transformButtonRef}
						>
							<div ref={transformPanelRef}>
								<TransformSettingsPanel
									tooltipSide={outwardSide}
									onSelect={handleTransformToolSelect}
								/>
							</div>
						</Popover.Content>
					</Popover.Root>

					<Tooltip content={t("toolbar.gradientTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.gradientTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "gradient"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("gradient")}
						>
							<div className="size-4 border rounded-sm border-foreground bg-[linear-gradient(to_right,var(--background),var(--foreground))]" />
						</IconButton>
					</Tooltip>

					<Tooltip
						content={t("toolbar.strokeWidthEditTool")}
						side={outwardSide}
					>
						<IconButton
							aria-label={t("toolbar.strokeWidthEditTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "stroke-width-edit"}
							className="flex-none"
							onClick={() => tools.setCurrentTool("stroke-width-edit")}
						>
							<GripVertical size={16} />
						</IconButton>
					</Tooltip>

					<Tooltip content={t("toolbar.scene3dTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.scene3dTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === SCENE3D_TYPE}
							className="flex-none"
							onClick={handleScene3DToolClick}
						>
							<Box size={16} />
						</IconButton>
					</Tooltip>

					<Separator orientation="horizontal" />

					<Tooltip content={t("toolbar.artboardTool")} side={outwardSide}>
						<IconButton
							aria-label={t("toolbar.artboardTool")}
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === "artboard"}
							onClick={() => tools.setCurrentTool("artboard")}
						>
							<Frame size={16} />
						</IconButton>
					</Tooltip>

					<Separator orientation="horizontal" />

					{/* Undo/Redo */}
					<div className="flex flex-col gap-2">
						<Tooltip content={t("toolbar.undoTooltip")} side={outwardSide}>
							<IconButton
								aria-label={t("toolbar.undoTooltip")}
								$size="md"
								$variant="ghost"
								className="flex-none"
								onClick={() => commands.undo()}
								disabled={!docSnap.canUndo}
							>
								<Undo size={16} />
							</IconButton>
						</Tooltip>

						<Tooltip content={t("toolbar.redoTooltip")} side={outwardSide}>
							<IconButton
								aria-label={t("toolbar.redoTooltip")}
								$size="md"
								$variant="ghost"
								className="flex-none"
								onClick={() => commands.redo()}
								disabled={!docSnap.canRedo}
							>
								<Redo size={16} />
							</IconButton>
						</Tooltip>
					</div>

					<Separator orientation="horizontal" />

					<div className="relative py-2">
						<FillStrokeSwatchPicker className="w-10 h-10 mx-auto" />

						{/* Swap fill ↔ stroke colors */}
						<Tooltip content={t("toolbar.swapColors")} side={outwardSide}>
							<button
								aria-label={t("toolbar.swapColors")}
								type="button"
								className="mx-auto mt-1 flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
								onClick={() => {
									tools.swapColors();
									if (store.selectedElementIds.length > 0) {
										commands.swapSelectedElementsColors();
									}
								}}
							>
								<ArrowUpDown size={12} />
							</button>
						</Tooltip>
					</div>
				</div>
			</div>

			{brushDesignerPanelOpen ? (
				<ToolbarAdjacentPanel
					// Remounts on switch so the frame picks up this panel's own width.
					key="brush-designer"
					side={side}
					width={uiSnap.brushDesignerPanelWidth}
					minWidth={BRUSH_DESIGNER_PANEL_MIN_WIDTH}
					maxWidth={BRUSH_DESIGNER_PANEL_MAX_WIDTH}
					onWidthChange={setBrushDesignerPanelWidth}
					edgeAccessory={edgeAccessory}
					mobile={
						<BrushDesignerPanel
							variant="mobile"
							onClose={closeBrushDesignerPanel}
							onSaved={handleBrushPresetSaved}
							initialPresetUid={designerInitialPresetUidRef.current}
						/>
					}
					desktop={
						<BrushDesignerPanel
							side={side}
							onClose={closeBrushDesignerPanel}
							onSaved={handleBrushPresetSaved}
							initialPresetUid={designerInitialPresetUidRef.current}
						/>
					}
				/>
			) : adjacentPanel ? (
				<ToolbarAdjacentPanel
					key="adjacent"
					side={side}
					width={adjacentPanel.width}
					minWidth={adjacentPanel.minWidth}
					maxWidth={adjacentPanel.maxWidth}
					onWidthChange={adjacentPanel.onWidthChange}
					edgeAccessory={edgeAccessory}
					mobile={adjacentPanel.mobile ?? adjacentPanel.desktop}
					desktop={adjacentPanel.desktop}
				/>
			) : (
				<ToolbarEdgeSlot side={side}>{edgeAccessory}</ToolbarEdgeSlot>
			)}

			{mobileMenuProps && menuSheetOpen && (
				<Portal>
					<div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-md flex flex-col pointer-events-auto pl-safe-left pr-safe-right">
						<div className="flex items-center justify-between px-4 pt-safe-top pb-3 border-b border-border min-h-12">
							<span className="text-sm font-semibold">Menu</span>
							<IconButton
								$size="md"
								$variant="ghost"
								onClick={handleCloseMenuSheet}
							>
								<XIcon size={16} />
							</IconButton>
						</div>
						<div className="flex-1 overflow-y-auto py-2 pb-safe-bottom">
							<MobileMenuSheet
								{...mobileMenuProps}
								onClose={handleCloseMenuSheet}
							/>
						</div>
					</div>
				</Portal>
			)}
		</div>
	);
}

/**
 * Opens a toolbar flyout briefly when `value` changes while it is closed, so a
 * change made from the keyboard shows where it landed. Repeated changes during
 * a peek extend it. A flyout the user opened, or just closed by picking from
 * it, is left alone. `null` has nothing to show.
 * @returns Stops a running peek without closing the flyout.
 */
function usePanelPeek<T>(
	value: T | null,
	open: boolean,
	setOpen: (open: boolean) => void,
) {
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const prevValue = useRef(value);
	const prevOpen = useRef(open);

	const clearPeek = useEventCallback(() => {
		if (timer.current === null) return;
		clearTimeout(timer.current);
		timer.current = null;
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: useEventCallback keeps a stable reference
	useEffect(() => {
		const wasOpen = prevOpen.current;
		prevOpen.current = open;
		if (prevValue.current === value) return;
		prevValue.current = value;
		if (value === null) return;
		if ((open || wasOpen) && timer.current === null) return;

		clearPeek();
		setOpen(true);
		timer.current = setTimeout(() => {
			timer.current = null;
			setOpen(false);
		}, PANEL_PEEK_MS);
	}, [value, open]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: useEventCallback keeps a stable reference
	useEffect(() => clearPeek, []);

	return clearPeek;
}

/**
 * Frame for the panel docked next to the toolbar. On desktop it expands from the
 * toolbar edge and can be resized by its inner edge; on mobile it takes over the
 * screen, staying clear of the notch and the home indicator.
 */
function ToolbarAdjacentPanel({
	side,
	width,
	minWidth,
	maxWidth,
	onWidthChange,
	edgeAccessory,
	mobile,
	desktop,
}: {
	side: "left" | "right";
	width: number;
	minWidth: number;
	maxWidth: number;
	onWidthChange: (width: number) => void;
	edgeAccessory: ReactNode;
	mobile: ReactNode;
	desktop: ReactNode;
}) {
	const layoutMode = useLayoutMode();
	const panelObstacleRef = useCanvasObstacle("dockedPanel");

	const handlePointerDown = useEventCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			event.stopPropagation();
		},
	);

	if (layoutMode != null && layoutMode !== "desktop") {
		return (
			<>
				<Portal>
					{/* The background covers the whole screen; the panel inside it does not. */}
					<div
						className="fixed inset-0 z-50 bg-background pointer-events-auto flex flex-col pt-safe-top pr-safe-right pb-safe-bottom pl-safe-left"
						onPointerDown={handlePointerDown}
					>
						{mobile}
					</div>
				</Portal>
				<ToolbarEdgeSlot side={side}>{edgeAccessory}</ToolbarEdgeSlot>
			</>
		);
	}

	return (
		<div
			ref={panelObstacleRef}
			className={twm(
				"absolute inset-y-0 z-0 h-full pointer-events-auto",
				side === "left"
					? "left-full animate-panel-expand"
					: "right-full animate-panel-expand-rtl",
			)}
			onPointerDown={handlePointerDown}
		>
			<Resizable
				dir={side === "left" ? "right" : "left"}
				defaultSize={width}
				minSize={minWidth}
				maxSize={maxWidth}
				onSizeChange={onWidthChange}
				className="h-full max-w-[calc(100vw-4rem)]"
			>
				{desktop}
			</Resizable>
			<ToolbarEdgeSlot side={side}>{edgeAccessory}</ToolbarEdgeSlot>
		</div>
	);
}

/** Anchors its child to the outer edge of whatever it is placed in. */
function ToolbarEdgeSlot({
	side,
	children,
}: {
	side: "left" | "right";
	children: ReactNode;
}) {
	return (
		<div
			className={twm(
				"absolute bottom-16 pointer-events-none",
				side === "left" ? "left-full ml-4" : "right-full mr-4",
			)}
		>
			{children}
		</div>
	);
}

/** Fill swatch button that shows solid color or gradient preview */
function ShapeSettingsPanel({
	tooltipSide,
}: {
	tooltipSide: "left" | "right";
}) {
	const t = useTranslation();
	const { tools } = usePaplico();
	const snap = useSnapshot(tools.state);

	const handleShapeChange = useEventCallback((shape: ShapeOption) => {
		tools.setShapeOption(shape);
	});

	return (
		<div className="flex flex-col gap-2">
			<div className="grid grid-cols-1">
				{SHAPE_PRESETS.map((shape) => {
					const Icon = getShapeIcon(shape);
					const label = getShapeLabel(shape, t);
					return (
						<Tooltip key={label} content={label} side={tooltipSide}>
							<IconButton
								$size="md"
								$variant="ghost"
								$pressed={isSameShape(snap.shapeOption, shape)}
								onClick={() => handleShapeChange(shape)}
								$clickOnPointerUpOnly
							>
								<Icon size={16} />
							</IconButton>
						</Tooltip>
					);
				})}
			</div>
		</div>
	);
}

/** Polygons other than the triangle and rectangle the presets hold show a pentagon. */
function getShapeIcon(shape: ShapeOption): typeof Square {
	switch (shape.type) {
		case "polygon":
			if (shape.sides === 3) return Triangle;
			if (shape.sides === 4) return Square;
			return Pentagon;
		case "ellipse":
			return Circle;
		case "line":
			return Slash;
		case "star":
			return Star;
		case "spiral":
			return Spline;
	}
}

/** Name of a shape preset; the presets hold only 3- and 4-sided polygons. */
function getShapeLabel(
	shape: ShapeOption,
	t: ReturnType<typeof useTranslation>,
): string {
	switch (shape.type) {
		case "polygon":
			return shape.sides === 3 ? t("toolbar.triangle") : t("toolbar.rectangle");
		case "ellipse":
			return t("toolbar.ellipse");
		case "line":
			return t("toolbar.line");
		case "star":
			return t("toolbar.star");
		case "spiral":
			return t("toolbar.spiral");
	}
}

/** Flyout for the "変形" (Transform) group: pick one of its tools. */
function TransformSettingsPanel({
	tooltipSide,
	onSelect,
}: {
	tooltipSide: "left" | "right";
	onSelect: (type: TransformToolType) => void;
}) {
	const t = useTranslation();
	const { tools } = usePaplico();
	const snap = useSnapshot(tools.state);

	const options: Array<{
		type: TransformToolType;
		icon: typeof Square;
		label: string;
	}> = [
		{
			type: "free-transform",
			icon: Scaling,
			label: t("toolbar.freeTransformTool"),
		},
		{ type: "mesh-deform", icon: Grid3x3, label: t("toolbar.meshDeformTool") },
		{ type: "skew", icon: Italic, label: t("toolbar.skewTool") },
		{
			type: "reflect",
			icon: FlipHorizontal2,
			label: t("toolbar.reflectTool"),
		},
	];

	return (
		<div className="flex flex-col gap-2">
			<div className="grid grid-cols-1">
				{options.map(({ type, icon: Icon, label }) => (
					<Tooltip key={type} content={label} side={tooltipSide}>
						<IconButton
							$size="md"
							$variant="ghost"
							$pressed={snap.currentTool === type}
							onClick={() => onSelect(type)}
							$clickOnPointerUpOnly
						>
							<Icon size={16} />
						</IconButton>
					</Tooltip>
				))}
			</div>
		</div>
	);
}

function BucketFillPanel() {
	const t = useTranslation();
	const paplico = usePaplico();
	const snap = useSnapshot(paplico.tools.state);

	const fill = snap.fillAppearance?.paramData.params.fill;
	const fillColor: Color =
		fill?.type === "solid" ? (fill.color as Color) : createDefaultColor();

	const handleColorChange = useEventCallback((color: Color) => {
		paplico.tools.setFillColor({ type: "solid", color });
	});

	const handleConfirm = useEventCallback(() => {
		const tool = paplico.tools.getCurrentTool();
		if (!(tool instanceof BucketFillTool)) return;
		tool.confirmFill({ type: "solid", color: fillColor });
		paplico.tools.setCurrentTool("select");
	});

	const handleSealFill = useEventCallback(() => {
		const tool = paplico.tools.getCurrentTool();
		if (!(tool instanceof BucketFillTool)) return;
		tool.confirmSealedFill({ type: "solid", color: fillColor });
		paplico.tools.setCurrentTool("select");
	});

	const handleCancel = useEventCallback(() => {
		paplico.tools.getCurrentTool()?.onCancel();
	});

	const recompute = useEventCallback(() => {
		const tool = paplico.tools.getCurrentTool();
		if (tool instanceof BucketFillTool) {
			tool.recomputeAllAreas();
		}
	});

	const debouncedRecompute = useMemo(
		() => debounce(recompute, 200),
		[recompute],
	);

	const handleGapClosingChange = useEventCallback((v: number) => {
		paplico.tools.setBucketFillGapClosing(v);

		const tool = paplico.tools.getCurrentTool();
		if (tool instanceof BucketFillTool) {
			tool.gapClosing = v;
		}
		debouncedRecompute();
	});

	const handleToleranceChange = useEventCallback((v: number) => {
		paplico.tools.setBucketFillTolerance(v);

		const tool = paplico.tools.getCurrentTool();
		if (tool instanceof BucketFillTool) {
			tool.tolerance = v;
		}
		debouncedRecompute();
	});

	return (
		<div className="flex flex-col gap-2">
			<ColorPickerThin color={fillColor} onColorChange={handleColorChange} />

			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between">
					<span className="type-label text-muted-foreground">
						{t("toolbar.bucketFillTolerance")}
					</span>
					<span className="type-value text-foreground font-mono tabular-nums">
						{snap.bucketFillTolerance}
					</span>
				</div>
				<Slider
					min={0}
					max={255}
					step={1}
					value={snap.bucketFillTolerance}
					onValueChange={handleToleranceChange}
				/>
			</div>

			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between">
					<span className="type-label text-muted-foreground">
						{t("toolbar.bucketFillGapClosing")}
					</span>
					<span className="type-value text-foreground font-mono tabular-nums">
						{snap.bucketFillGapClosing}px
					</span>
				</div>
				<Slider
					min={0}
					max={20}
					step={1}
					value={snap.bucketFillGapClosing}
					onValueChange={handleGapClosingChange}
				/>
			</div>

			{snap.bucketFillLeaks && (
				<div className="flex flex-col gap-1">
					<span className="text-xs text-red-400">
						{snap.bucketFillLeaks.noBarriers
							? t("toolbar.bucketFillNoBarriers")
							: snap.bucketFillLeaks.spill
								? t("toolbar.bucketFillArtboardSpill")
								: t("toolbar.bucketFillUnboundedLeaks")}
					</span>
					{snap.bucketFillLeaks.canSealFill && (
						<Button $size="sm" $variant="default" onClick={handleSealFill}>
							{t("toolbar.bucketFillSealAndFill")}
						</Button>
					)}
				</div>
			)}

			<div className="flex gap-1">
				<Button
					$size="sm"
					$variant="default"
					className="flex-1"
					onClick={handleConfirm}
				>
					{t("toolbar.confirmBucketFill")}
				</Button>
				<Button
					$size="sm"
					$variant="ghost"
					className="flex-1"
					onClick={handleCancel}
				>
					{t("toolbar.cancelBucketFill")}
				</Button>
			</div>
		</div>
	);
}

function isTransformToolType(tool: ToolType): tool is TransformToolType {
	return (
		tool === "free-transform" ||
		tool === "mesh-deform" ||
		tool === "skew" ||
		tool === "reflect"
	);
}

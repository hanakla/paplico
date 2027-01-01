"use client";

import type { Paplico } from "@paplico/core";
import {
	AppWindow,
	Bot,
	Check,
	ClipboardCopy,
	ClipboardPaste,
	Copy,
	FileDown,
	FilePlus,
	FileUp,
	FolderOpen,
	FolderSearch,
	Gamepad2,
	Gauge,
	Grid2x2,
	Group,
	House,
	ImageDown,
	ImagePlus,
	Link,
	Lock,
	MonitorSmartphone,
	PanelLeftClose,
	Redo,
	Repeat,
	RotateCcw,
	Save,
	Scissors,
	ScrollText,
	Settings,
	Share2,
	Spline,
	SquareDashed,
	Timer,
	Undo,
	Ungroup,
	Unplug,
	Upload,
	X as XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { proxy, useSnapshot } from "valtio";
import { AutoSaveRing } from "@/components/AutoSaveRing";
import { Menu } from "@/components/Menu";
import { Menubar } from "@/components/Menubar";
import { Popover } from "@/components/Popover";
import { useCanvasObstacle } from "@/hooks/useCanvasObstacle";
import { useIsEncryptedRoomGuest } from "@/hooks/useCollab";
import { useCurrentCanvasTargetResolver } from "@/hooks/useCurrentCanvasTarget";
import { useCurrentDocumentName } from "@/hooks/useDocumentQueries";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useMenuActions } from "@/hooks/useMenuActions";
import { useShortcutBinding } from "@/hooks/useShortcutBinding";
import { tauriRevealFileInFolder } from "@/infra/filesystem";
import { tauriOpenNewWindow } from "@/infra/newWindow.tauri";
import { tauriToggleMaximizeWindow } from "@/infra/windowControls.tauri";
import { useTranslation } from "@/locales";
import { RoomParticipants } from "@/organisms/RoomParticipants";
import { UserMenu } from "@/organisms/UserMenu";
import { documentSessionState } from "@/stores/documentSessionStore";
import { useUIState } from "@/stores/uiStore";
import { useEventCallback } from "@/utils/hooks";
import {
	detectMacOSTauri,
	detectWindowsTauri,
	IS_TAURI_ENV,
} from "@/utils/platform";
import { twm } from "@/utils/tailwind";

export function DesktopMenuBar({
	paplico,
	connectedRoomId,
	canReplaceDocument,
	replaceDocument,
	isRoomOwner,
	isEncryptedRoom,
	onOpenExportDialog,
	onOpenDocumentSettingsDialog,
	onCloseRoom,
	onStopDeviceSharing,
	onOpenPublishRoomDialog,
	onOpenConnectOtherDevicesDialog,
	onOpenCompanionDialog,
	onOpenCompanionPanel,
	onOpenConnectRoomDialog,
	onOpenPreferencesDialog,
	onOpenAutomationDialog,
	onOpenDocumentListDialog,
	onNewDocument,
	onOpenTimelapseDialog,
	onSaveRevision,
	isSplitView,
	onToggleSplitView,
	onShowHomeDialog,
}: {
	paplico: Paplico | null;
	connectedRoomId: string | null;
	canReplaceDocument: boolean;
	replaceDocument: Paplico["importDocument"];
	isRoomOwner: boolean;
	isEncryptedRoom: boolean;
	onOpenExportDialog: () => void;
	onOpenDocumentSettingsDialog: () => void;
	onCloseRoom: () => void;
	onStopDeviceSharing: () => void;
	onOpenPublishRoomDialog: () => void;
	onOpenConnectOtherDevicesDialog: () => void;
	onOpenCompanionDialog: () => void;
	onOpenCompanionPanel: () => void;
	onOpenConnectRoomDialog: () => void;
	onOpenPreferencesDialog: () => void;
	onOpenAutomationDialog: () => void;
	onOpenDocumentListDialog: () => void;
	onNewDocument: () => void;
	onOpenTimelapseDialog: () => void;
	onSaveRevision: () => void;

	isSplitView: boolean;
	onToggleSplitView: () => void;
	/** Opens the dialog a launch with no document starts from. */
	onShowHomeDialog: () => void;
}) {
	const layoutMode = useLayoutMode();
	const menuBarObstacleRef = useCanvasObstacle("menubar");
	const t = useTranslation();
	const isEncryptedRoomGuest = useIsEncryptedRoomGuest();
	const { getCurrentCanvasTarget } = useCurrentCanvasTargetResolver();

	// Subscribe to uiState so canUndo/canRedo/selectedElementIds drive
	// menu disabled state. Fall back to an empty proxy when paplico is not yet
	// initialised so the hook order stays stable.
	const fallbackUiState = useMemo(
		() =>
			proxy({
				canUndo: false,
				canRedo: false,
				selectedElementIds: [] as string[],
			}),
		[],
	);
	const uiState = useSnapshot(paplico?.uiState ?? fallbackUiState);
	const { fileHandle } = useSnapshot(documentSessionState);
	const documentName = useCurrentDocumentName();
	const appUiState = useUIState();

	const undoShortcut = useShortcutBinding("paplico.undo");
	const redoShortcut = useShortcutBinding("paplico.redo");
	const transformAgainShortcut = useShortcutBinding("paplico.transformAgain");
	const copyShortcut = useShortcutBinding("paplico.copy");
	const cutShortcut = useShortcutBinding("paplico.cut");
	const pasteShortcut = useShortcutBinding("paplico.paste");
	const pasteToFrontShortcut = useShortcutBinding("paplico.pasteToFront");
	const pasteToBackShortcut = useShortcutBinding("paplico.pasteToBack");
	const deselectAllShortcut = useShortcutBinding("paplico.deselectAll");
	const groupShortcut = useShortcutBinding("paplico.group");
	const ungroupShortcut = useShortcutBinding("paplico.ungroup");
	const resetZoomShortcut = useShortcutBinding("paplico.resetZoom");

	const paplicoRef = useRef<Paplico | null>(paplico);
	useEffect(() => {
		paplicoRef.current = paplico;
	}, [paplico]);

	const {
		handleUndo,
		handleRedo,
		handleTransformAgain,
		handleCopy,
		handleCut,
		handlePaste,
		handlePasteToFront,
		handlePasteToBack,
		handleDeselectAll,
		handleGroup,
		handleUngroup,
		handleImport,
		handleSaveCopy,
		handleSave,
		handleLoadImageToDocument,
		handleTogglePixelPreview,
		handleToggleOutlineView,
		handleToggleGuidesLocked,
		handleOpenLicensesDialog,
		handleReloadApp,
		handleEmulateDisconnect,
		handleRunPerfCheck,
		handleCopyLastStroke,
		handleSendLastStroke,
	} = useMenuActions(paplicoRef, {
		setExportDialogOpen: () => onOpenExportDialog(),
		setDocumentSettingsDialogOpen: () => onOpenDocumentSettingsDialog(),
		replaceDocument,
	});

	const [fileLocationPopoverOpen, setFileLocationPopoverOpen] = useState(false);
	const handleRevealFileInFolder = useEventCallback(() => {
		if (!fileHandle) return;
		setFileLocationPopoverOpen(false);
		tauriRevealFileInFolder(fileHandle).catch((error) => {
			console.error("Failed to reveal the document file", error);
		});
	});
	const handleDragRegionDoubleClick = useEventCallback(
		(e: React.MouseEvent<HTMLDivElement>) => {
			if (e.target === e.currentTarget && detectWindowsTauri()) {
				void tauriToggleMaximizeWindow();
			}
		},
	);

	if (layoutMode !== "desktop") return null;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Window drag region supports double-click to maximize on Windows
		<div
			ref={menuBarObstacleRef}
			data-tauri-drag-region
			onDoubleClick={handleDragRegionDoubleClick}
			className={twm(
				"relative min-h-10.5 flex items-center pl-1.25 pr-3 pointer-events-auto pt-safe-top",
				"tauri-mac:pl-22 tauri-win:pr-36",
			)}
		>
			<Menubar.Root>
				<Menubar.Menu
					trigger={
						<span className="text-foreground font-semibold text-sm">
							Paplico
						</span>
					}
				>
					<Menubar.Item onClick={onShowHomeDialog} disabled={!paplico}>
						<House size={16} />
						{t("menubar.home")}
					</Menubar.Item>
					<Menubar.Separator />
					{IS_TAURI_ENV && (
						<>
							<Menubar.Item onClick={tauriOpenNewWindow}>
								<AppWindow size={16} />
								{t("menubar.newWindow")}
							</Menubar.Item>
							<Menubar.Separator />
						</>
					)}
					{/* Reaching your own other devices */}
					<Menubar.Item
						onClick={onOpenConnectOtherDevicesDialog}
						disabled={connectedRoomId !== null && !isRoomOwner}
					>
						<MonitorSmartphone size={16} />
						{t("connectRoomDialog.connectOtherDevices")}
					</Menubar.Item>
					{isEncryptedRoom && (
						<Menubar.Item onClick={onStopDeviceSharing}>
							<Unplug size={16} />
							{t("connectRoomDialog.stopConnecting")}
						</Menubar.Item>
					)}

					{/* Turning another device into a remote for this one. */}
					<Menubar.Item onClick={onOpenCompanionDialog}>
						<Gamepad2 size={16} />
						{t("companion.title")}
					</Menubar.Item>
					{/* The other way round: this device is the remote. Only offered
					    while connected to someone else's session, since the remote
					    needs a host to point at. */}
					{isEncryptedRoom && !isRoomOwner && (
						<Menubar.Item onClick={onOpenCompanionPanel}>
							<Gamepad2 size={16} />
							{t("companion.useAsCompanion")}
						</Menubar.Item>
					)}

					<Menubar.Separator />
					<Menubar.Item
						onClick={onOpenPublishRoomDialog}
						disabled={connectedRoomId !== null && !isRoomOwner}
					>
						<Share2 size={16} />
						{t("connectRoomDialog.publishRoom")}
					</Menubar.Item>
					<Menubar.Item onClick={onOpenConnectRoomDialog}>
						<Link size={16} />
						{t("connectRoomDialog.connectToRoom")}
					</Menubar.Item>
					{isRoomOwner && !isEncryptedRoom && (
						<Menubar.Item onClick={onCloseRoom}>
							<XIcon size={16} />
							{t("connectRoomDialog.closeRoom")}
						</Menubar.Item>
					)}
					<Menubar.Separator />
					<Menubar.Item onClick={onOpenPreferencesDialog} shortcut="⌘,">
						<Settings size={16} />
						{t("preferences.title")}
					</Menubar.Item>
					<Menubar.Item onClick={onOpenAutomationDialog}>
						<Bot size={16} />
						{t("automation.title")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleOpenLicensesDialog}>
						<ScrollText size={16} />
						{t("licenses.title")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleReloadApp}>
						<Undo size={16} />
						Reload App
					</Menubar.Item>
				</Menubar.Menu>

				<Menubar.Menu trigger={t("menubar.fileMenu")}>
					<Menubar.Item
						onClick={onNewDocument}
						shortcut="⌘N"
						disabled={!canReplaceDocument}
					>
						<FilePlus size={16} />
						{t("menubar.new")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item
						onClick={onOpenDocumentListDialog}
						disabled={!canReplaceDocument}
					>
						<FolderOpen size={16} />
						{t("documentList.title")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handleImport}
						shortcut="⌘O"
						disabled={!canReplaceDocument}
					>
						<FileUp size={16} />
						{t("menubar.openDocument")}
					</Menubar.Item>
					<Menubar.Item onClick={handleSave} shortcut="⌘S">
						<Save size={16} />
						{isEncryptedRoomGuest
							? t("menubar.saveToFileOnHost")
							: t("menubar.saveToFile")}
					</Menubar.Item>
					<Menubar.Item onClick={handleSaveCopy} shortcut="⇧⌘S">
						<FileDown size={16} />
						{IS_TAURI_ENV ? t("menubar.saveCopyAs") : t("menubar.downloadFile")}
					</Menubar.Item>
					<Menubar.Item onClick={onOpenExportDialog} shortcut="⇧⌘E">
						<ImageDown size={16} />
						{t("menubar.exportPng")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleLoadImageToDocument}>
						<ImagePlus size={16} />
						{t("menubar.loadImage")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={onOpenDocumentSettingsDialog}>
						<Settings size={16} />
						{t("menubar.documentSettings")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={onOpenTimelapseDialog}>
						<Timer size={16} />
						{t("menubar.timelapse")}
					</Menubar.Item>
				</Menubar.Menu>

				<Menubar.Menu trigger={t("menubar.editMenu")}>
					<Menubar.Item
						onClick={handleUndo}
						shortcut={undoShortcut}
						disabled={!uiState.canUndo}
					>
						<Undo size={16} />
						{t("menubar.undo")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handleRedo}
						shortcut={redoShortcut}
						disabled={!uiState.canRedo}
					>
						<Redo size={16} />
						{t("menubar.redo")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item
						onClick={handleCopy}
						shortcut={copyShortcut}
						disabled={!paplico || uiState.selectedElementIds.length === 0}
					>
						<Copy size={16} />
						{t("menubar.copy")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handleCut}
						shortcut={cutShortcut}
						disabled={!paplico || uiState.selectedElementIds.length === 0}
					>
						<Scissors size={16} />
						{t("menubar.cut")}
					</Menubar.Item>
					<Menubar.Item onClick={handlePaste} shortcut={pasteShortcut}>
						<ClipboardPaste size={16} />
						{t("menubar.paste")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handlePasteToFront}
						shortcut={pasteToFrontShortcut}
					>
						<ClipboardPaste size={16} />
						{t("menubar.pasteToFront")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handlePasteToBack}
						shortcut={pasteToBackShortcut}
					>
						<ClipboardPaste size={16} />
						{t("menubar.pasteToBack")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item
						onClick={handleDeselectAll}
						shortcut={deselectAllShortcut}
						disabled={!paplico || uiState.selectedElementIds.length === 0}
					>
						<SquareDashed size={16} />
						{t("menubar.deselectAll")}
					</Menubar.Item>
					<Menubar.Item
						onClick={handleTransformAgain}
						shortcut={transformAgainShortcut}
						disabled={!paplico || uiState.selectedElementIds.length === 0}
					>
						<Repeat size={16} />
						{t("menubar.transformAgain")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleGroup} shortcut={groupShortcut}>
						<Group size={16} />
						{t("menubar.group")}
					</Menubar.Item>
					<Menubar.Item onClick={handleUngroup} shortcut={ungroupShortcut}>
						<Ungroup size={16} />
						{t("menubar.ungroup")}
					</Menubar.Item>
				</Menubar.Menu>
				<Menubar.Menu trigger={t("menubar.viewMenu")}>
					<Menubar.Item
						onClick={() => {
							const target = paplico ? getCurrentCanvasTarget(paplico) : null;
							if (target) {
								target.setViewport({ zoom: 1.0, rotation: 0 });
							}
						}}
						shortcut={resetZoomShortcut}
						disabled={!paplico}
					>
						<RotateCcw size={16} />
						{t("menubar.resetRotationAndZoom")}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleTogglePixelPreview} disabled={!paplico}>
						<Grid2x2 size={16} />
						{t("menubar.pixelPreview")}
						{appUiState.pixelPreviewEnabled && <Check size={16} />}
					</Menubar.Item>
					<Menubar.Item onClick={handleToggleOutlineView} disabled={!paplico}>
						<Spline size={16} />
						{t("menubar.outlineView")}
						{appUiState.outlineViewEnabled && <Check size={16} />}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item onClick={handleToggleGuidesLocked} disabled={!paplico}>
						<Lock size={16} />
						{t("menubar.lockGuides")}
						{appUiState.guidesLocked && <Check size={16} />}
					</Menubar.Item>
					<Menubar.Separator />
					<Menubar.Item
						onClick={onToggleSplitView}
						shortcut="⌘\"
						disabled={!paplico}
					>
						<PanelLeftClose size={16} />
						{t("menubar.splitView")}
						{isSplitView && <Check size={16} />}
					</Menubar.Item>
				</Menubar.Menu>
				{process.env.NODE_ENV === "development" && (
					<Menubar.Menu trigger={t("menubar.devMenu")}>
						<Menu.SubmenuRoot>
							<Menu.SubmenuTrigger disabled={connectedRoomId == null}>
								{t("menubar.chatSubmenu")}
							</Menu.SubmenuTrigger>
							<Menu.Portal>
								<Menu.Positioner sideOffset={4}>
									<Menu.Popup>
										<Menu.Item onClick={handleEmulateDisconnect}>
											{t("menubar.emulateDisconnect")}
										</Menu.Item>
									</Menu.Popup>
								</Menu.Positioner>
							</Menu.Portal>
						</Menu.SubmenuRoot>
						<Menubar.Item onClick={handleRunPerfCheck} disabled={!paplico}>
							<Gauge size={16} />
							{t("menubar.runPerfCheck")}
						</Menubar.Item>
						<Menubar.Item onClick={handleCopyLastStroke} disabled={!paplico}>
							<ClipboardCopy size={16} />
							{t("menubar.copyLastStroke")}
						</Menubar.Item>
						<Menubar.Item onClick={handleSendLastStroke} disabled={!paplico}>
							<Upload size={16} />
							{t("menubar.sendLastStroke")}
						</Menubar.Item>
					</Menubar.Menu>
				)}
			</Menubar.Root>

			<div className="flex items-center gap-2 ml-auto shrink-0 self-center">
				{IS_TAURI_ENV ? (
					<Popover.Root
						open={fileLocationPopoverOpen}
						onOpenChange={setFileLocationPopoverOpen}
					>
						<Popover.Trigger>
							<button
								type="button"
								className="max-w-48 truncate rounded px-1 text-xs text-muted-foreground transition-colors cursor-pointer hover:bg-foreground/10 hover:text-foreground"
							>
								{documentName}
							</button>
						</Popover.Trigger>
						<Popover.Content className="w-auto">
							<button
								type="button"
								onClick={handleRevealFileInFolder}
								disabled={fileHandle == null}
								className="flex w-full items-center gap-2 rounded px-3 py-1.5 text-xs text-foreground cursor-pointer outline-none hover:bg-muted focus:bg-muted disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
							>
								<FolderSearch size={14} />
								{detectMacOSTauri()
									? t("menubar.revealInFinder")
									: t("menubar.openFileLocation")}
							</button>
						</Popover.Content>
					</Popover.Root>
				) : (
					<span className="max-w-48 truncate px-1 text-xs text-muted-foreground">
						{documentName}
					</span>
				)}
				<AutoSaveRing onSave={onSaveRevision} />
				<RoomParticipants
					connectedRoomId={connectedRoomId}
					isOwner={isRoomOwner}
				/>
				<UserMenu
					roomRole={
						connectedRoomId != null
							? isRoomOwner
								? "owner"
								: "member"
							: undefined
					}
				/>
			</div>
		</div>
	);
}

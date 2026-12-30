"use client";

import {
	defaultShortcutCommands as Cmds,
	Paplico,
	registerForHotReload,
} from "@paplico/core";
import {
	buildDeepLinkUrl,
	type InviteTarget,
	parseInvite,
	parseSessionCode,
	readKeyFromFragment,
} from "@paplico/core/collaboration";
import {
	createEmbeddedImageFile,
	createImageObject,
} from "@paplico/core/document";
import type { Artboard } from "@paplico/core/schema";
import { TextToolController } from "@paplico/core/tools";
import {
	connectScene3DPerspectiveGuides,
	createScene3DElement,
} from "@paplico/ext-scene3d";
import { documentMigrator } from "@paplico/migrations";
import dynamic from "next/dynamic";
import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { useSnapshot } from "valtio";
import type { TauriFileDropDetail } from "@/app/TauriInit";
import { ToastContainer } from "@/app/ToastContainer";
import { ConfirmDialog } from "@/components/AlertDialog";
import { Resizable } from "@/components/Resizable";
import { ScrollArea } from "@/components/ScrollArea";
import { toastManager, waitForToastDisplay } from "@/components/Toast";
import { PaplicoProvider } from "@/contexts/PaplicoContext";
import {
	CloseDocumentDialog,
	confirmCloseDocument,
} from "@/dialogs/CloseDocumentDialog";
import { CompanionDialog } from "@/dialogs/CompanionDialog";
import { ConnectRoomDialog } from "@/dialogs/ConnectRoomDialog";
import { DisconnectedDialog } from "@/dialogs/DisconnectedDialog";
import { DocumentListDialog } from "@/dialogs/DocumentListDialog";
import { DocumentSettingsDialog } from "@/dialogs/DocumentSettingsDialog";
import { ExportDialog } from "@/dialogs/ExportDialog";
import { HomeDialog, type HomeDialogResult } from "@/dialogs/HomeDialog";
import { LicensesDialog } from "@/dialogs/LicensesDialog";
import {
	NewDocumentDialog,
	type NewDocumentDialogResult,
} from "@/dialogs/NewDocumentDialog";
import { PreferencesDialog } from "@/dialogs/PreferencesDialog";
import { PublishRoomDialog } from "@/dialogs/PublishRoomDialog";
import { SaveOptionsDialog } from "@/dialogs/SaveOptionsDialog";
import { ScanInviteDialog } from "@/dialogs/ScanInviteDialog";
import { SignInDialog } from "@/dialogs/SignInDialog";
import { SpinnerDialog } from "@/dialogs/SpinnerDialog";
import { TimelapseDialog } from "@/dialogs/TimelapseDialog";
import { createAutomationScriptRepository } from "@/feats/automation/repository";
import type { AutomationRuntimeFactory } from "@/feats/automation/types";
import { openableDocumentExtension } from "@/feats/documentImport";
import { serializeDocumentOnWorker } from "@/feats/documentSerialize";
import { createPaplicoAutomationRuntime } from "@/feats/scripting/runtime";
import {
	appConfig,
	applyThemeToDOM,
	initAppConfig,
	resolveTouchDrawOffsetScale,
	SIDE_PANEL_MAX_HEIGHT,
	SIDE_PANEL_MIN_HEIGHT,
	SIDE_PANELS_MAX_WIDTH,
	SIDE_PANELS_MIN_WIDTH,
	type SidePanelId,
	setLastDocumentId,
	setShortcutOverrides,
	setSidePanelHeight,
	setSidePanelsWidth,
	useAppConfig,
} from "@/hooks/useAppConfig";
import { useAutoSave } from "@/hooks/useAutoSave";
import { useCanvasObstacle } from "@/hooks/useCanvasObstacle";
import { getEncryptedRoomCredentials, useCollab } from "@/hooks/useCollab";
import { useDeviceLobbyHost } from "@/hooks/useDeviceLobby";
import { useCurrentDocumentName } from "@/hooks/useDocumentQueries";
import { useDocumentSave } from "@/hooks/useDocumentSave";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useLinkedFileWatcher } from "@/hooks/useLinkedFileWatcher";
import { useMenuActions } from "@/hooks/useMenuActions";
import { useRoomFontSharing } from "@/hooks/useRoomFontSharing";
import { useUnsavedCloseGuard } from "@/hooks/useUnsavedCloseGuard";
import { useUserSession } from "@/hooks/useUserSession";
import { createAutomationFileSystem } from "@/infra/automationFileSystem";
import { getBuiltinProfileBytes } from "@/infra/builtinIccProfiles";
import { db } from "@/infra/documentDB.web";
import {
	type FileHandle,
	FileSystem,
	tauriFileHandleFromPath,
} from "@/infra/filesystem";
import { createFontLoaders } from "@/infra/fontLoaders";
import { runIndexedDBMigrations } from "@/infra/indexedDBMigrations";
import { tauriSetWindowTitle } from "@/infra/windowTitle";
import { useTranslation } from "@/locales";
import { ActionsPanel } from "@/organisms/ActionsPanel";
import { AssetPanel } from "@/organisms/AssetPanel";
import { CanvasPane } from "@/organisms/CanvasPane";
import { ChromeGlass } from "@/organisms/ChromeGlass";
import { CompanionHost } from "@/organisms/CompanionHost";
import {
	CompanionRemoteModal,
	openCompanionRemote,
	openCompanionRemoteWithSecret,
	waitForCompanionRemoteClose,
} from "@/organisms/CompanionRemoteModal";
import { DesktopMenuBar } from "@/organisms/DesktopMenuBar";
import { EditingScopeBreadcrumb } from "@/organisms/EditingScopeBreadcrumb";
import { FatalErrorOverlay } from "@/organisms/FatalErrorOverlay";
import { FilterPanel } from "@/organisms/FilterPanel";
import { LayerPanel } from "@/organisms/LayerPanel";
import { MobilePanels } from "@/organisms/MobilePanels";
import { NotificationBannerHost } from "@/organisms/NotificationBannerHost";
import { ShiftButtonOverlay } from "@/organisms/ShiftButtonOverlay";
import { SplitViewContainer } from "@/organisms/SplitViewContainer";
import { Toolbar } from "@/organisms/Toolbar";
import {
	documentSessionState,
	openDocumentFile,
	saveCurrentDocument,
	setInternalDocumentSession,
	watchUnsavedFileChanges,
} from "@/stores/documentSessionStore";
import {
	createDocument,
	documentManagerState,
	loadDocumentData,
} from "@/stores/documentStore";
import { placeDroppedImages } from "@/stores/linkedFilesStore";
import {
	AUTOMATION_PANEL_MAX_WIDTH,
	AUTOMATION_PANEL_MIN_WIDTH,
	setAutomationPanelWidth,
	setBrushDesignerPanelOpen,
	setCurrentTargetId,
	toggleActiveColorTarget,
	uiState,
	useUIState,
	whileLoadingDocument,
} from "@/stores/uiStore";
import { codeFromError, reportError } from "@/utils/errorReporting";
import { useEventCallback, useNotchSide } from "@/utils/hooks";
import { resolveDefaultFontForLanguage } from "@/utils/paplico";
import {
	detectFirefoxBrowser,
	detectMacOSTauri,
	detectMobileDevice,
	detectSafariBrowser,
	detectWindowsTauri,
	IS_TAURI_ENV,
} from "@/utils/platform";
import { twm } from "@/utils/tailwind";

const AutomationPanel = dynamic(() => import("@/dialogs/AutomationDialog"), {
	ssr: false,
});
const automationScriptRepository = createAutomationScriptRepository();

export default function Page() {
	const [paplico, setPaplico] = useState<Paplico | null>(null);
	const paplicoRef = useRef<Paplico | null>(null);
	const autoSaveToastIdRef = useRef<string | null>(null);
	const [primaryTargetId, setPrimaryTargetId] = useState<string | null>(null);
	const [isSplitView, setIsSplitView] = useState(false);
	const initializedRef = useRef(false);
	const [exportDialogOpen, setExportDialogOpen] = useState(false);
	const [documentSettingsDialogOpen, setDocumentSettingsDialogOpen] =
		useState(false);
	const [timelapseDialogOpen, setTimelapseDialogOpen] = useState(false);
	const [connectRoomDialogOpen, setConnectRoomDialogOpen] = useState(false);
	const [preferencesDialogOpen, setPreferencesDialogOpen] = useState(false);
	const [documentListDialogOpen, setDocumentListDialogOpen] = useState(false);
	const [automationDialogOpen, setAutomationDialogOpen] = useState(false);
	const [initialRoomId, setInitialRoomId] = useState<string | null>(null);
	/** Invite carrying a key: connects on its own, no dialog to fill in. */
	const [pendingInvite, setPendingInvite] = useState<InviteTarget | null>(null);
	const [isConnectingDevice, setIsConnectingDevice] = useState(false);

	const appSnap = useAppConfig();
	const uiSnap = useUIState();
	const documentSessionSnap = useSnapshot(documentSessionState);
	const layoutMode = useLayoutMode();
	const sidePanelsObstacleRef = useCanvasObstacle("sidePanels");
	// The side panel column sits next to the toolbar, so anything floating
	// beside the toolbar has to clear the column's width as well.
	const sidePanelsBesideToolbar =
		layoutMode === "desktop" && appSnap.panelLayout === "together";
	const notchSide = useNotchSide();
	const t = useTranslation();
	const handleAutoSaveStart = useEventCallback(async () => {
		const toastId = toastManager.add({
			title: t("autoSave.saving"),
			type: "loading",
		});
		autoSaveToastIdRef.current = toastId;
		await waitForToastDisplay(toastId);
	});
	const handleAutoSaveEnd = useEventCallback(() => {
		if (!autoSaveToastIdRef.current) return;
		toastManager.close(autoSaveToastIdRef.current);
		autoSaveToastIdRef.current = null;
	});
	const autoSave = useAutoSave(paplico, {
		onSaveEnd: handleAutoSaveEnd,
		onSaveStart: handleAutoSaveStart,
	});

	// A guest's save reaches this host as a message, not a click, so it only
	// overwrites the file already open here: asking where to save, or starting
	// a download, is not for another device to set off. Requests that arrive
	// while one is saving are dropped, or the saves would write the same file
	// at once.
	const documentSave = useDocumentSave(paplicoRef);
	const hostSaveRunningRef = useRef(false);
	const handleHostSaveRequested = useEventCallback(async () => {
		if (hostSaveRunningRef.current) return;
		hostSaveRunningRef.current = true;
		try {
			await documentSave.handleSaveToOpenFile();
		} finally {
			hostSaveRunningRef.current = false;
		}
	});
	const collab = useCollab(paplicoRef, {
		onHostSaveRequested: handleHostSaveRequested,
	});
	const currentDocumentName = useCurrentDocumentName();
	const hostedDocumentName =
		documentSessionSnap.source.kind === "initial" ||
		documentSessionSnap.source.kind === "room"
			? undefined
			: currentDocumentName;
	const lobby = useDeviceLobbyHost(collab.inviteUrl, hostedDocumentName);
	useRoomFontSharing(paplico, lobby, collab);

	// A signed-in device starts hosting an encrypted room for the open document
	// once on sign-in, which is what the account's other devices find in the
	// lobby. Signing out does not close it, and disconnecting must not
	// immediately re-open another room.
	const { isSignedIn } = useUserSession();
	// biome-ignore lint/correctness/useExhaustiveDependencies: auto-hosts once per sign-in, not after disconnecting
	useEffect(() => {
		if (!paplico || !isSignedIn || collab.connectedRoomId != null) return;
		void collab.handlePublishRoom(true, { quiet: true });
	}, [paplico, isSignedIn]);

	useEffect(() => {
		if (!paplico) return;
		return watchUnsavedFileChanges(paplico);
	}, [paplico]);

	useEffect(() => {
		if (documentSessionSnap.source.kind === "initial") return;
		HomeDialog.end({ action: "cancel" });
		NewDocumentDialog.end({ action: "cancel" });
	}, [documentSessionSnap.source.kind]);

	useEffect(() => {
		document.documentElement.classList.toggle("safari", detectSafariBrowser());
		document.documentElement.classList.toggle(
			"firefox",
			detectFirefoxBrowser(),
		);
		document.documentElement.classList.toggle("tauri-mac", detectMacOSTauri());
		document.documentElement.classList.toggle(
			"tauri-win",
			detectWindowsTauri(),
		);
	}, []);

	useEffect(() => {
		const el = document.documentElement;
		el.classList.toggle("notch-left", notchSide === "left");
		el.classList.toggle("notch-right", notchSide === "right");
	}, [notchSide]);

	useUnsavedCloseGuard(paplico, currentDocumentName);

	const windowTitle = `${currentDocumentName}￤Paplico`;
	useEffect(() => {
		if (IS_TAURI_ENV) void tauriSetWindowTitle(windowTitle);
	}, [windowTitle]);

	/**
	 * Enters the room an invite names. One with a key connects straight away;
	 * one without goes through the dialog, which asks what such a room needs.
	 */
	const openInvite = useEventCallback((invite: InviteTarget) => {
		if (invite.encodedKey) {
			setPendingInvite(invite);
			return;
		}

		setInitialRoomId(invite.roomId);
		setConnectRoomDialogOpen(true);
	});

	// Handle ?room=xxx URL parameter - open connect dialog with prefilled room ID
	// biome-ignore lint/correctness/useExhaustiveDependencies: useEventCallback keeps a stable reference
	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const roomParam = params.get("room");
		if (!roomParam) return;

		const encodedRoomKey = readKeyFromFragment(window.location.hash);
		// The room key must not stay in the address bar, where history, error
		// reports and session replays would pick it up.
		if (encodedRoomKey) {
			history.replaceState(
				null,
				"",
				window.location.pathname + window.location.search,
			);
		}

		// Hand an encrypted invite over to the installed app when one is there.
		// If no handler claims the scheme the page simply stays put and the web
		// build takes the session instead.
		if (!IS_TAURI_ENV && encodedRoomKey) {
			window.location.href = buildDeepLinkUrl({
				roomId: roomParam,
				encodedKey: encodedRoomKey,
			});
		}

		openInvite({ roomId: roomParam, encodedKey: encodedRoomKey ?? undefined });
	}, []);

	const handleJoinRoomDeepLink = useEventCallback((e: Event) => {
		const invite = parseInvite((e as CustomEvent<string>).detail);
		if (invite) openInvite(invite);
	});

	const connectPendingInvite = useEventCallback(async () => {
		if (!pendingInvite) return;

		const invite = pendingInvite;
		setPendingInvite(null);
		setIsConnectingDevice(true);

		// No display name is asked for: the link exists to reach the sender's own
		// other device, so a name prompt would be a question with no answer.
		const result = await collab.handleConnectRoom(
			invite.roomId,
			"",
			invite.encodedKey,
		);
		setIsConnectingDevice(false);

		if (!result?.error) return;

		// Falling back to the manual dialog keeps a failed link recoverable, but
		// only after saying what went wrong — the dialog alone would just look
		// like the app asking a question it never asked before.
		await DisconnectedDialog.call({
			title: t("connectRoomDialog.connectFailedTitle"),
			description: result.error,
		});
		setInitialRoomId(invite.roomId);
		setConnectRoomDialogOpen(true);
	});

	// Waits for the engine: connecting before it exists silently does nothing.
	// biome-ignore lint/correctness/useExhaustiveDependencies: useEventCallback keeps a stable reference
	useEffect(() => {
		if (!paplico || !pendingInvite) return;
		connectPendingInvite();
	}, [paplico, pendingInvite]);

	// Dispatched by TauriInit when the app is opened through a paplico://join link
	// biome-ignore lint/correctness/useExhaustiveDependencies: useEventCallback keeps a stable reference
	useEffect(() => {
		window.addEventListener("paplico-join-room", handleJoinRoomDeepLink);
		return () =>
			window.removeEventListener("paplico-join-room", handleJoinRoomDeepLink);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		initAppConfig();
		// Best-effort storage is evicted as a whole under disk pressure, taking
		// every locally saved document with it; persistent storage is not.
		navigator.storage.persist();
		// The desktop build keeps its documents in SQLite and never reads IndexedDB.
		if (!IS_TAURI_ENV) runIndexedDBMigrations(db);
	}, []);

	const createDocumentWithArtboard = useEventCallback(
		async (
			size: { width: number; height: number } | null,
			imageFile?: File,
		) => {
			setDocumentListDialogOpen(false);

			const p = paplicoRef.current;
			if (!p) return;

			await saveCurrentDocument(p);

			const newId = await createDocument("Untitled");
			const data = await loadDocumentData(newId);
			if (!data) return;

			await collab.replaceDocument(data.document);
			documentManagerState.currentDocumentId = newId;
			setInternalDocumentSession(newId);
			setLastDocumentId(newId);

			if (size) {
				const artboard: Artboard = {
					id: `artboard-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
					name: "Artboard 1",
					x: 0,
					y: 0,
					width: size.width,
					height: size.height,
				};

				p.commands.addArtboard(artboard);
			}

			if (imageFile && size) {
				const embeddedFile = await createEmbeddedImageFile(imageFile);
				const resourceUid = p.commands.addEmbeddedFile(embeddedFile);

				p.commands.addImage(
					createImageObject({
						resourceUid,
						x: 0,
						y: 0,
						width: size.width,
						height: size.height,
					}),
				);
			}
		},
	);

	/**
	 * Loads a document the user picked out of the filesystem. `load` runs
	 * behind the loading dialog, so reading the file counts as loading too.
	 */
	const handleOpenDocumentFile = useEventCallback(
		async (load: () => Promise<File | FileHandle>) => {
			const p = paplicoRef.current;
			if (!p) return;

			try {
				await whileLoadingDocument(async () =>
					openDocumentFile(p, await load(), collab.replaceDocument),
				);
			} catch (error) {
				reportError({
					code: codeFromError(error, "DOCUMENT_OPEN_FAILED"),
					cause: error,
				});
			}
		},
	);

	/** Applies what the new document dialog was closed for. */
	const applyNewDocumentResult = useEventCallback(
		async (result: NewDocumentDialogResult) => {
			const p = paplicoRef.current;
			if (!p) return;

			if (result.action === "openRecents") {
				setDocumentListDialogOpen(true);
				return;
			}

			if (result.action === "openFile") {
				await handleOpenDocumentFile(async () => result.handle);
				return;
			}

			if (result.action === "cancel") return;

			await createDocumentWithArtboard(result.size, result.imageFile);

			if (result.hdr?.enabled) {
				p.commands.setHdr({ enabled: true });
			}
			if (result.units) {
				p.commands.setUnits(result.units);
			}
		},
	);

	const handleNewDocument = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p) return;
		if (!(await confirmCloseDocument(p))) return;

		const result = await NewDocumentDialog.call({
			hdrSupported: p.uiState.hdrSupported,
		});

		try {
			await applyNewDocumentResult(result);
		} catch (cause) {
			reportError({ code: "DOCUMENT_CREATE_FAILED", cause });
		}
	});

	/**
	 * Applies what the home dialog was closed for. Resolves to true when the
	 * choice now rests with another dialog or a connection under way, neither
	 * of which the home dialog should talk over.
	 */
	const applyHomeResult = useEventCallback(
		async (result: HomeDialogResult, p: Paplico): Promise<boolean> => {
			if (result.action === "newDocument") {
				const created = await NewDocumentDialog.call({
					hdrSupported: p.uiState.hdrSupported,
				});
				await applyNewDocumentResult(created);
				return created.action === "openRecents";
			}

			if (result.action === "openRecents") {
				setDocumentListDialogOpen(true);
				return true;
			}

			if (result.action === "openFile") {
				await menuActions.handleImport();
				return false;
			}

			if (result.action === "scanCode") return handleScanInviteCode();

			if (result.action === "connectRoom") {
				setPendingInvite(result.secret);
				return true;
			}

			if (result.action === "connectCompanion") {
				await openCompanionSession(result.secret);
				return false;
			}

			if (result.action === "showCompanionCode") {
				await CompanionDialog.call({});
				return false;
			}

			if (result.action === "joinRoom") {
				return enterSessionFromText(result.invite, {
					acceptBareRoomId: true,
					unreadableMessage: t("homeDialog.joinUnreadable"),
				});
			}

			return false;
		},
	);

	const handlePrimaryCanvasReady = useEventCallback(
		async (canvas: HTMLCanvasElement) => {
			if (initializedRef.current) return;
			initializedRef.current = true;

			const textToolController = new TextToolController(uiState.textEditState);

			try {
				const p = await Paplico.create(canvas, {
					textToolController,
					fontLoaders: createFontLoaders(
						process.env.NEXT_PUBLIC_GOOGLE_FONTS_API_KEY,
					),
					fallbackFontUrl: "/assets/fonts/NotoSansJP-VariableFont_wght.ttf",
					getBuiltinProfileBytes,
					migrator: documentMigrator,
					customElements: [createScene3DElement()],
					serializeDocument: serializeDocumentOnWorker,
					filterShortcutEvents: ignoreShortcutsInOptedOutSubtree,
					// A phone or tablet ends a page at far less memory than a
					// desktop does. Every view-sized texture grows by the margin, and
					// nearly all of the renderer's textures scale with the
					// document's pixels.
					panMarginPx: detectMobileDevice() ? 64 : undefined,
					documentResolutionScale: detectMobileDevice() ? 0.75 : undefined,
				});
				paplicoRef.current = p;
				window.__paplico = p;
				registerForHotReload(p);
				// Safari keeps a closing page's GPU textures until a later garbage
				// collection, so a reload would start on top of the old page's memory.
				window.addEventListener("pagehide", (event) => {
					if (!event.persisted) p.destroy();
				});
				p.startRendering();
				connectScene3DPerspectiveGuides(p);
				if (uiState.pixelPreviewEnabled) p.setPixelPreview(true);
				if (uiState.outlineViewEnabled) p.setOutlineView(true);
				if (uiState.guidesLocked) p.setGuidesLocked(true);
				applyThemeToDOM(appConfig.theme);

				const devDoc = await loadDevDocument();
				if (devDoc) await p.importDocument(devDoc);

				if (appConfig.shortcutOverrides) {
					p.shortcuts.importConfig(appConfig.shortcutOverrides);
				}

				Object.assign(
					p.tools.state.textDefaultStyle,
					resolveDefaultFontForLanguage(appConfig.language),
				);
				p.tools.state.selectStrokeAfterDraw = appConfig.selectStrokeAfterDraw;
				p.tools.state.selectSelectionMode = appConfig.selectSelectionMode;
				p.tools.setSelectCurrentLayerOnly(appConfig.selectCurrentLayerOnly);
				p.tools.state.pathEditSelectionMode = appConfig.pathEditSelectionMode;
				p.tools.setPressureCurve(appConfig.pressureCurvePoints);
				p.tools.setTouchDrawOffsetScale(resolveTouchDrawOffsetScale());
				p.tools.setMaxZoomScale(appConfig.maxZoomScale);

				// Skip new document dialog when joining a room via URL parameter
				const roomParam = new URLSearchParams(window.location.search).get(
					"room",
				);

				const primary = p.getPrimaryTarget();
				if (primary) setPrimaryTargetId(primary.id);

				// Before the home dialog, because connecting from it needs the
				// engine in place: a companion code and a joined room both do.
				setPaplico(p);

				if (!roomParam && !devDoc) {
					// Show the home dialog repeatedly until a document is loaded,
					// here or by a file the OS handed to the app
					while (
						!documentManagerState.currentDocumentId &&
						documentSessionState.source.kind === "initial"
					) {
						const result = await HomeDialog.call({
							canReplaceDocument: true,
							dismissible: false,
						});

						try {
							if (await applyHomeResult(result, p)) break;
						} catch (cause) {
							// The loop re-opens the dialog while no document is loaded
							reportError({ code: "DOCUMENT_CREATE_FAILED", cause });
						}
					}
				}
			} catch (err) {
				reportError({
					code: codeFromError(err, "PAPLICO_INIT_FAILED"),
					channel: "fatal",
					cause: err,
				});
			}
		},
	);

	// Artboards list for ExportDialog (read directly, not reactive - dialog is opened by user action)
	const artboards = paplico?.uiState.document.artboards ?? [];

	useLinkedFileWatcher(paplico);

	const menuActions = useMenuActions(paplicoRef, {
		setExportDialogOpen,
		setDocumentSettingsDialogOpen,
		replaceDocument: collab.replaceDocument,
	});

	const handlePublishRoom = useEventCallback(async (readonly: boolean) => {
		collab.setPublishedReadonly(readonly);
		return collab.handlePublishRoom(false);
	});

	const handleConnectOtherDevices = useEventCallback(
		async (readonly: boolean) => {
			collab.setPublishedReadonly(readonly);
			return collab.handlePublishRoom(true);
		},
	);

	/**
	 * The room this device hosts, for the dialog that publishes rooms of one
	 * kind. A signed-in device hosts an encrypted room all along, which the
	 * dialog for rooms kept on a server must not show as its own.
	 */
	const publishedRoomOfKind = (encrypted: boolean) =>
		collab.isEncryptedRoom === encrypted
			? { publishedRoomId: collab.publishedRoomId, inviteUrl: collab.inviteUrl }
			: { publishedRoomId: null, inviteUrl: null };

	const handleOpenPublishRoomDialog = useEventCallback(() => {
		PublishRoomDialog.call({
			encrypted: false,
			...publishedRoomOfKind(false),
			onPublish: handlePublishRoom,
		});
	});

	const handleOpenConnectOtherDevicesDialog = useEventCallback(() => {
		PublishRoomDialog.call({
			encrypted: true,
			...publishedRoomOfKind(true),
			onPublish: handleConnectOtherDevices,
			onScanCode: handleScanInviteCode,
			onConnectSession: setPendingInvite,
		});
	});

	/**
	 * Enters the session a scanned or typed text names, saying so when it names
	 * none. Resolves to true when it is taking this device into a room.
	 */
	const enterSessionFromText = useEventCallback(
		async (
			text: string,
			{
				acceptBareRoomId,
				unreadableMessage,
			}: { acceptBareRoomId: boolean; unreadableMessage: string },
		): Promise<boolean> => {
			// An invite link with a key is what parseSessionCode reads. What it
			// will not read is an invite to a room with no key, handled below.
			const code = parseSessionCode(text);
			if (code?.kind === "room") {
				setPendingInvite({ roomId: code.roomId, encodedKey: code.encodedKey });
				return true;
			}
			// A companion code makes this device a remote, which opens no room.
			if (code?.kind === "companion" && (await openCompanionSession(code))) {
				return false;
			}

			const invite =
				!code && (acceptBareRoomId || URL.canParse(text))
					? parseInvite(text)
					: null;
			if (!invite) {
				await DisconnectedDialog.call({
					title: t("connectRoomDialog.connectFailedTitle"),
					description: unreadableMessage,
				});
				return false;
			}

			openInvite(invite);
			return true;
		},
	);

	/**
	 * Turns this device into the remote of a companion session and waits for
	 * the remote to close, so the dialog the caller shows next does not land on
	 * top of it. Resolves to false when the key is not one.
	 */
	const openCompanionSession = useEventCallback(
		async (
			secret: Parameters<typeof openCompanionRemoteWithSecret>[0],
		): Promise<boolean> => {
			if (!(await openCompanionRemoteWithSecret(secret))) return false;

			await waitForCompanionRemoteClose();
			return true;
		},
	);

	/** Resolves to true when what was read is taking this device into a room. */
	const handleScanInviteCode = useEventCallback(async (): Promise<boolean> => {
		const scanned = await ScanInviteDialog.call({});
		if (!scanned) return false;

		// A camera reads anything, so only a real invite URL may pass — the bare
		// room id fallback of parseInvite would turn a random QR into garbage.
		return enterSessionFromText(scanned, {
			acceptBareRoomId: false,
			unreadableMessage: t("connectRoomDialog.scanNotInviteCode"),
		});
	});
	const handleOpenCompanionDialog = useEventCallback(() => {
		CompanionDialog.call({});
	});
	const handleOpenCompanionPanel = useEventCallback(() => {
		const credentials = getEncryptedRoomCredentials();
		if (credentials) openCompanionRemote(credentials);
	});
	const handleOpenConnectRoomDialog = useEventCallback(() => {
		setConnectRoomDialogOpen(true);
	});
	const handleOpenPreferencesDialog = useEventCallback(() => {
		setPreferencesDialogOpen(true);
	});
	const handleOpenAutomationDialog = useEventCallback(() => {
		setBrushDesignerPanelOpen(false);
		setAutomationDialogOpen(true);
	});
	const handleCloseAutomationDialog = useEventCallback(() => {
		setAutomationDialogOpen(false);
	});
	const handleCreateAutomationRuntime: AutomationRuntimeFactory =
		useEventCallback(async ({ onLog, onPrompt }) => {
			if (!paplico) throw new Error("Paplico is not initialized");

			const fileSystem = await createAutomationFileSystem(
				documentSessionState.fileHandle,
			);
			const runtime = createPaplicoAutomationRuntime({
				paplico,
				fileSystem,
				stdout: onLog,
				prompt: onPrompt,
			});

			return {
				run: async (source) => {
					const result = await runtime.run(source);
					return {
						diagnostics: result.diagnostics.map((diagnostic) => {
							const precedingSource = source.slice(0, diagnostic.span.start);
							const precedingLines = precedingSource.split("\n");
							return {
								message: diagnostic.message,
								severity: diagnostic.severity,
								line: precedingLines.length,
								column: (precedingLines.at(-1)?.length ?? 0) + 1,
							};
						}),
					};
				},
				stop: () => runtime.stop(),
				dispose: async () => {
					runtime.dispose();
					await fileSystem?.dispose();
				},
			};
		});
	const handleOpenDocumentListDialog = useEventCallback(() => {
		setDocumentListDialogOpen(true);
	});
	const handleOpenTimelapseDialog = useEventCallback(() => {
		setTimelapseDialogOpen(true);
	});
	const handleShowHomeDialog = useEventCallback(async () => {
		if (!paplico) return;

		const result = await HomeDialog.call({
			canReplaceDocument: collab.canReplaceDocument,
			dismissible: true,
		});
		// A document may be open here, unlike at launch, and making a new one
		// asks about it first.
		if (result.action === "newDocument") {
			await handleNewDocument();
			return;
		}

		await applyHomeResult(result, paplico);
	});

	const handleToggleSplitView = useEventCallback(() => {
		setIsSplitView((prev) => !prev);
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: documentSave.handleSave is stable (useEventCallback)
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key === "s") {
				e.preventDefault();
				void documentSave.handleSave();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const handleWindowDragOver = useEventCallback((e: React.DragEvent) => {
		const files = Array.from(e.dataTransfer.items);
		if (files.some((item) => item.kind === "file")) {
			e.preventDefault();
			e.dataTransfer.dropEffect = "copy";
		}
	});

	/**
	 * Confirms closing the current document, then opens the dropped one. The
	 * file is read only after the confirmation so the confirmation shows at once.
	 */
	const openDroppedDocument = useEventCallback(
		async (loadDocument: () => Promise<File | FileHandle>) => {
			if (!collab.canReplaceDocument) {
				reportError({ code: "DOCUMENT_OPEN_WHILE_CONNECTED", capture: false });
				return;
			}

			const p = paplicoRef.current;
			if (!p || !(await confirmCloseDocument(p))) return;

			await handleOpenDocumentFile(loadDocument);
		},
	);

	const handleWindowDrop = useEventCallback(async (e: React.DragEvent) => {
		const items = Array.from(e.dataTransfer.items);
		const files = Array.from(e.dataTransfer.files);
		const documentIndex = files.findIndex((f) =>
			openableDocumentExtension(f.name),
		);

		if (documentIndex === -1) return;
		e.preventDefault();

		const fileHandle = await FileSystem.fileHandleFromDrop(
			items[documentIndex],
			files[documentIndex],
		);
		openDroppedDocument(async () => fileHandle ?? files[documentIndex]);
	});

	// Handle file drops from Tauri (native drag-drop bypasses browser events)
	useEffect(() => {
		const handler = (e: Event) => {
			const { paths, position } = (e as CustomEvent<TauriFileDropDetail>)
				.detail;
			const path = paths.find((p) => openableDocumentExtension(p));
			if (path) {
				openDroppedDocument(() => tauriFileHandleFromPath(path));
				return;
			}

			const p = paplicoRef.current;
			if (p && position) void placeDroppedImages(p, paths, position);
		};

		window.addEventListener("tauri-file-drop", handler);
		return () => window.removeEventListener("tauri-file-drop", handler);
	}, [openDroppedDocument]);

	// Documents the OS opened through the .papf association. Before anything
	// is loaded there is nothing to confirm closing, and the startup dialog
	// gives way to the file.
	useEffect(() => {
		const handler = async (e: Event) => {
			const { paths } = (e as CustomEvent<TauriFileDropDetail>).detail;
			const path = paths.find((p) => p.endsWith(".papf"));
			if (!path) return;

			if (documentSessionState.source.kind !== "initial") {
				openDroppedDocument(() => tauriFileHandleFromPath(path));
				return;
			}

			await handleOpenDocumentFile(() => tauriFileHandleFromPath(path));
		};

		window.addEventListener("tauri-open-files", handler);
		return () => window.removeEventListener("tauri-open-files", handler);
	}, [openDroppedDocument, handleOpenDocumentFile]);

	// Menu commands act on the view the engine treats as active
	useEffect(() => {
		if (!paplico) return;
		return paplico.on("activeCanvasTargetChange", ({ targetId }) => {
			setCurrentTargetId(targetId);
		});
	}, [paplico]);

	// Persist shortcut overrides to appConfig on change
	useEffect(() => {
		if (!paplico) return;
		return paplico.shortcuts.on("change", () => {
			const config = paplico.shortcuts.exportConfig();
			setShortcutOverrides(config.keybindings.length > 0 ? config : null);
		});
	}, [paplico]);

	// Register app-level shortcut commands that need React/store closures
	useEffect(() => {
		if (!paplico) return;

		const s = paplico.shortcuts;

		s.registerCommand(Cmds["paplico.toggleColorTarget"], "Color", () => {
			toggleActiveColorTarget();
			return true;
		});
		s.registerDefaultKeybinding(
			Cmds["paplico.toggleColorTarget"],
			{
				code: "KeyX",
			},
			{ canvasFocused: true },
		);

		s.registerCommand(Cmds["paplico.swapColors"], "Color", () => {
			paplico.tools.swapColors();
			if (paplico.uiState.selectedElementIds.length > 0) {
				paplico.commands.swapSelectedElementsColors();
			}
			return true;
		});
		s.registerDefaultKeybinding(
			Cmds["paplico.swapColors"],
			{
				code: "KeyX",
				shift: true,
			},
			{ canvasFocused: true },
		);

		s.registerCommand(Cmds["paplico.clearActiveColor"], "Color", () => {
			const target = uiState.activeColorTarget;
			if (target === "stroke") {
				paplico.tools.setStrokeColor(null);
				if (paplico.uiState.selectedElementIds.length > 0) {
					paplico.commands.updateSelectedElementsStrokeColor(null);
				}
			} else {
				paplico.tools.setFillColor(null);
				if (paplico.uiState.selectedElementIds.length > 0) {
					paplico.commands.updateSelectedElementsFillColor(null);
				}
			}
			return true;
		});
		s.registerDefaultKeybinding(
			Cmds["paplico.clearActiveColor"],
			{
				code: "Slash",
			},
			{ canvasFocused: true },
		);

		s.registerCommand(Cmds["paplico.toggleSplitView"], "View", () => {
			setIsSplitView((prev) => !prev);
			return true;
		});
		s.registerDefaultKeybinding(Cmds["paplico.toggleSplitView"], {
			code: "Backslash",
			ctrlOrMeta: true,
		});

		return () => {
			s.unregisterCommand(Cmds["paplico.toggleColorTarget"]);
			s.unregisterCommand(Cmds["paplico.swapColors"]);
			s.unregisterCommand(Cmds["paplico.clearActiveColor"]);
			s.unregisterCommand(Cmds["paplico.toggleSplitView"]);
		};
	}, [paplico]);

	// Eyedropper pick event: sync picked colors to uiStore
	useEffect(() => {
		if (!paplico) return;
		return paplico.on(
			"eyedropperPick",
			({ strokeColor, fillColor, pixelPick }) => {
				if (pixelPick) {
					if (uiState.activeColorTarget === "stroke") {
						paplico.tools.setStrokeColor(strokeColor);
						paplico.commands.updateSelectedElementsStrokeColor(strokeColor);
					} else {
						paplico.tools.setFillColor(fillColor);
						paplico.commands.updateSelectedElementsFill(fillColor);
					}
				} else {
					paplico.tools.setStrokeColor(strokeColor);
					paplico.tools.setFillColor(fillColor);
				}
			},
		);
	}, [paplico]);

	// Workaround for Safari PWA bug: switching vh→dvh forces relayout and fixes the
	// incorrect bottom whitespace caused by dvh being computed before tab bar settles.
	// https://bugs.webkit.org/show_bug.cgi?id=261185
	useEffect(() => {
		if (!detectSafariBrowser()) return;
		document.documentElement.style.height = "100vh";

		setTimeout(() => {
			document.documentElement.style.height = "";
		}, 100);
	}, []);

	useEffect(() => {
		const handler = (e: MouseEvent) => {
			if ((e.target as Element).matches("input, textarea")) return;
			e.preventDefault();
		};
		window.addEventListener("contextmenu", handler);

		return () => {
			window.removeEventListener("contextmenu", handler);
		};
	}, []);

	return (
		<PaplicoProvider paplico={paplico}>
			<title>{windowTitle}</title>
			<ToastContainer>
				<div
					role="application"
					className="w-dvw h-dvh relative overscroll-none"
					onDragOver={handleWindowDragOver}
					onDrop={handleWindowDrop}
				>
					{/* Canvas - Full screen background */}
					<div className="absolute inset-0">
						{paplico && primaryTargetId && isSplitView ? (
							<SplitViewContainer
								paplico={paplico}
								primaryTargetId={primaryTargetId}
							/>
						) : (
							<CanvasPane
								paplico={paplico}
								targetId={primaryTargetId ?? undefined}
								isPrimary
								onCanvasReady={!paplico ? handlePrimaryCanvasReady : undefined}
							/>
						)}
					</div>

					<div className="absolute top-0 left-0 right-0 bottom-0 flex flex-col pointer-events-none">
						{layoutMode === "desktop" && (
							<ChromeGlass side={appSnap.toolbarSide} />
						)}
						<DesktopMenuBar
							paplico={paplico}
							connectedRoomId={collab.connectedRoomId}
							canReplaceDocument={collab.canReplaceDocument}
							replaceDocument={collab.replaceDocument}
							isRoomOwner={collab.isRoomOwner}
							isEncryptedRoom={collab.isEncryptedRoom}
							onOpenExportDialog={menuActions.handleOpenExportDialog}
							onOpenDocumentSettingsDialog={
								menuActions.handleOpenDocumentSettingsDialog
							}
							onCloseRoom={collab.handleCloseRoom}
							onStopDeviceSharing={collab.handleStopDeviceSharing}
							onOpenPublishRoomDialog={handleOpenPublishRoomDialog}
							onOpenConnectOtherDevicesDialog={
								handleOpenConnectOtherDevicesDialog
							}
							onOpenCompanionDialog={handleOpenCompanionDialog}
							onOpenCompanionPanel={handleOpenCompanionPanel}
							onOpenConnectRoomDialog={handleOpenConnectRoomDialog}
							onOpenPreferencesDialog={handleOpenPreferencesDialog}
							onOpenAutomationDialog={handleOpenAutomationDialog}
							onOpenDocumentListDialog={handleOpenDocumentListDialog}
							onNewDocument={handleNewDocument}
							onOpenTimelapseDialog={handleOpenTimelapseDialog}
							onSaveRevision={autoSave.save}
							isSplitView={isSplitView}
							onToggleSplitView={handleToggleSplitView}
							onShowHomeDialog={handleShowHomeDialog}
						/>

						<div className="relative flex-1">
							{/* Main workspace - fills remaining space below menubar */}
							<div className="flex-1">
								{/* Toolbar - Floating left or right depending on settings */}
								{paplico && (
									<div
										className={twm(
											"absolute top-0 bottom-0 pointer-events-none",
											appSnap.toolbarSide === "left" ? "left-0" : "right-0",
										)}
									>
										<Toolbar
											className="pointer-events-auto"
											side={appSnap.toolbarSide}
											edgeAccessory={
												sidePanelsBesideToolbar ? undefined : (
													<ShiftButtonOverlay />
												)
											}
											adjacentPanel={
												automationDialogOpen
													? {
															desktop: (
																<AutomationPanel
																	onClose={handleCloseAutomationDialog}
																	repository={automationScriptRepository}
																	createRuntime={handleCreateAutomationRuntime}
																	runtimeKey={documentSessionSnap.identity}
																	side={appSnap.toolbarSide}
																/>
															),
															mobile: (
																<AutomationPanel
																	variant="mobile"
																	onClose={handleCloseAutomationDialog}
																	repository={automationScriptRepository}
																	createRuntime={handleCreateAutomationRuntime}
																	runtimeKey={documentSessionSnap.identity}
																/>
															),
															width: uiSnap.automationPanelWidth,
															minWidth: AUTOMATION_PANEL_MIN_WIDTH,
															maxWidth: AUTOMATION_PANEL_MAX_WIDTH,
															onWidthChange: setAutomationPanelWidth,
														}
													: undefined
											}
											mobileMenuProps={{
												paplico,
												connectedRoomId: collab.connectedRoomId,
												canReplaceDocument: collab.canReplaceDocument,
												replaceDocument: collab.replaceDocument,
												isRoomOwner: collab.isRoomOwner,
												isEncryptedRoom: collab.isEncryptedRoom,
												onOpenExportDialog: menuActions.handleOpenExportDialog,
												onOpenDocumentSettingsDialog:
													menuActions.handleOpenDocumentSettingsDialog,
												onCloseRoom: collab.handleCloseRoom,
												onStopDeviceSharing: collab.handleStopDeviceSharing,
												onOpenPublishRoomDialog: handleOpenPublishRoomDialog,
												onOpenConnectOtherDevicesDialog:
													handleOpenConnectOtherDevicesDialog,
												onOpenCompanionDialog: handleOpenCompanionDialog,
												onOpenCompanionPanel: handleOpenCompanionPanel,
												onOpenConnectRoomDialog: handleOpenConnectRoomDialog,
												onOpenPreferencesDialog: handleOpenPreferencesDialog,
												onOpenAutomationDialog: handleOpenAutomationDialog,
												onOpenDocumentListDialog: handleOpenDocumentListDialog,
												onNewDocument: handleNewDocument,
												onOpenTimelapseDialog: handleOpenTimelapseDialog,
												isSplitView,
												onToggleSplitView: handleToggleSplitView,
												onShowHomeDialog: handleShowHomeDialog,
											}}
										/>
									</div>
								)}
							</div>

							{/* Side panels - desktop only */}
							{paplico &&
								layoutMode === "desktop" &&
								(() => {
									const isToolbarLeft = appSnap.toolbarSide === "left";
									const isTogether = sidePanelsBesideToolbar;

									// together: panels on the same side as toolbar (next to it)
									// split: panels on the opposite side from toolbar (spread to both ends)
									// Both panels docked next to the toolbar are resizable, so the
									// offset they impose on the side panels resolves at runtime.
									const adjacentPanelWidth = uiSnap.brushDesignerPanelOpen
										? uiSnap.brushDesignerPanelWidth
										: automationDialogOpen
											? uiSnap.automationPanelWidth
											: 0;
									const panelSideCls = isTogether
										? undefined
										: isToolbarLeft
											? twm("right-[max(0.75rem,var(--spacing-safe-right))]")
											: twm("left-3");
									const panelSideStyle = isTogether
										? isToolbarLeft
											? {
													left: `calc(3rem + var(--panel-gap) + ${adjacentPanelWidth}px + var(--notch-left))`,
												}
											: {
													right: `calc(3rem + var(--panel-gap) + ${adjacentPanelWidth}px + var(--notch-right))`,
												}
										: undefined;
									const panelWidthStyle = {
										"--side-panels-width": `${appSnap.sidePanelsWidth}px`,
									} as CSSProperties;
									const colCls = twm(
										"absolute top-(--panel-gap) bottom-[max(0.75rem,var(--spacing-safe-bottom))] flex flex-col gap-3 pointer-events-none",
									);

									return (
										<div
											ref={sidePanelsObstacleRef}
											className={twm(colCls, panelSideCls)}
											style={{ ...panelSideStyle, ...panelWidthStyle }}
										>
											<Resizable
												// The handle sits on the edge that faces the canvas.
												dir={
													(isTogether ? isToolbarLeft : !isToolbarLeft)
														? "right"
														: "left"
												}
												defaultSize={appSnap.sidePanelsWidth}
												minSize={SIDE_PANELS_MIN_WIDTH}
												maxSize={SIDE_PANELS_MAX_WIDTH}
												onSizeChange={setSidePanelsWidth}
												showHandle={false}
												className="flex min-h-0 flex-1 flex-col gap-3"
											>
												<div className="contents pointer-events-auto">
													<EditingScopeBreadcrumb />
												</div>
												{/* Only the panels scroll. The breadcrumb and the shift
											    button deliberately reach outside the column's width,
											    which a scroll container would clip. Padding leaves
											    room for panel shadows and resize handles. */}
												<ScrollArea.Root className="-mx-4 -mt-(--panel-gap) min-h-0 flex-1">
													<ScrollArea.Viewport contentClassName="flex flex-col gap-3 px-4 pt-(--panel-gap) pb-4">
														<ResizableSidePanel
															id="actions"
															height={appSnap.sidePanelHeights.actions ?? null}
														>
															<ActionsPanel />
														</ResizableSidePanel>
														<ResizableSidePanel
															id="layers"
															height={appSnap.sidePanelHeights.layers ?? null}
															// Default limit: the layer list has to leave room
															// for the panels under it.
															className="max-h-[30dvh]"
														>
															<LayerPanel />
														</ResizableSidePanel>
														<ResizableSidePanel
															id="filters"
															height={appSnap.sidePanelHeights.filters ?? null}
														>
															<FilterPanel />
														</ResizableSidePanel>
														<ResizableSidePanel
															id="assets"
															height={appSnap.sidePanelHeights.assets ?? null}
															// Default limit: a long file list scrolls inside
															// the panel instead of stretching the column.
															className="max-h-[30dvh]"
														>
															<AssetPanel />
														</ResizableSidePanel>
													</ScrollArea.Viewport>
												</ScrollArea.Root>
											</Resizable>
											{isTogether && (
												<ShiftButtonOverlay
													className={twm(
														"absolute bottom-13",
														isToolbarLeft
															? "left-full ml-4"
															: "right-full mr-4",
													)}
												/>
											)}
										</div>
									);
								})()}

							{/* Mobile panels (portrait / landscape-compact) */}
							{paplico && <MobilePanels />}
						</div>
					</div>

					{/* Export Dialog */}
					<ExportDialog
						open={exportDialogOpen}
						onOpenChange={setExportDialogOpen}
						artboards={artboards}
						paplico={paplico ?? null}
						isHdrEnabled={!!paplico?.uiState.document.hdr?.enabled}
					/>

					{/* Document Settings Dialog */}
					<DocumentSettingsDialog
						open={documentSettingsDialogOpen}
						onOpenChange={setDocumentSettingsDialogOpen}
						paplico={paplico ?? null}
					/>

					<HomeDialog.Root />
					{/* New Document Dialog */}
					<NewDocumentDialog.Root />
					<ConfirmDialog.Root />
					<CloseDocumentDialog.Root />
					<SaveOptionsDialog.Root />
					<LicensesDialog.Root />

					{/* Stays up until the document lands, not just until the socket
					    opens: an empty canvas and a synced one look the same, so
					    letting go earlier would look like the drawing never came. */}
					<SpinnerDialog
						open={isConnectingDevice || collab.isSyncing}
						message={
							collab.receiveProgress
								? t("connectRoomDialog.receiving")
								: t("connectRoomDialog.connectingToDevice")
						}
						progressPercent={collab.receiveProgress?.percent}
						detail={
							collab.receiveProgress && formatTransfer(collab.receiveProgress)
						}
						// Before the room is joined there is nothing to leave.
						onCancel={
							collab.isSyncing ? collab.handleDisconnectRoom : undefined
						}
					/>
					<SpinnerDialog
						open={uiSnap.isLoadingDocument}
						message={t("page.loadingDocument")}
					/>

					{/* Timelapse Dialog */}
					<TimelapseDialog
						open={timelapseDialogOpen}
						onOpenChange={setTimelapseDialogOpen}
					/>

					{/* Preferences Dialog */}
					<PreferencesDialog
						open={preferencesDialogOpen}
						onOpenChange={setPreferencesDialogOpen}
					/>

					{/* Document List Dialog */}
					<DocumentListDialog
						open={documentListDialogOpen}
						onOpenChange={setDocumentListDialogOpen}
						paplico={paplico}
						replaceDocument={collab.replaceDocument}
						onRequestNewDocument={handleNewDocument}
					/>

					{/* Connect Room Dialog */}
					<ConnectRoomDialog
						open={connectRoomDialogOpen}
						onOpenChange={setConnectRoomDialogOpen}
						defaultRoomId={initialRoomId ?? undefined}
						onConnect={collab.handleConnectRoom}
						onDisconnect={
							collab.isEncryptedRoom
								? collab.handleStopDeviceSharing
								: collab.handleDisconnectRoom
						}
						onScanCode={handleScanInviteCode}
						isConnected={collab.connectedRoomId !== null}
						currentRoomId={collab.connectedRoomId}
						defaultUserName={appConfig.collaborationUserName}
					/>

					<PublishRoomDialog.Root />
					<ScanInviteDialog.Root />
					<CompanionDialog.Root />
					<DisconnectedDialog.Root />

					{/* Sign In Dialog (cloud mode only) */}
					{process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud" && (
						<SignInDialog
							open={collab.signInDialogOpen}
							onOpenChange={(open) => {
								collab.setSignInDialogOpen(open);
								if (!open) collab.setPendingRoomId(null);
							}}
							onSignInComplete={collab.handleSignInComplete}
						/>
					)}
				</div>
			</ToastContainer>

			{/* Answers companion devices, and the remote this device can become */}
			<CompanionHost
				isEncryptedRoom={collab.isEncryptedRoom}
				isRoomOwner={collab.isRoomOwner}
			/>
			<CompanionRemoteModal />

			{/* Global error notification hosts */}
			<NotificationBannerHost />
			<FatalErrorOverlay />
		</PaplicoProvider>
	);
}

/**
 * Slot in the desktop side panel column. The height dragged on its bottom edge
 * is a limit rather than a fixed size, so a panel holding less than that keeps
 * the height its content asks for.
 */
function ResizableSidePanel({
	id,
	height,
	className,
	children,
}: {
	id: SidePanelId;
	height: number | null;
	className?: string;
	children: ReactNode;
}) {
	return (
		<Resizable
			dir="bottom"
			limit="max"
			defaultSize={height}
			minSize={SIDE_PANEL_MIN_HEIGHT}
			maxSize={SIDE_PANEL_MAX_HEIGHT}
			onSizeChange={(size) => setSidePanelHeight(id, size)}
			// Panels size themselves for the default column, so the slot
			// sets its panel to the width the column was dragged to.
			className={twm(
				"flex shrink-0 flex-col pointer-events-auto [&>div:first-child]:w-(--side-panels-width)!",
				className,
			)}
		>
			{children}
		</Resizable>
	);
}

/**
 * Suppresses app shortcuts while the event originates inside a subtree marked
 * with `data-app-shortcuts="off"`. Editors that own their own keybindings
 * (Monaco) receive keys through elements the engine cannot recognize as text
 * inputs, so they opt out explicitly.
 */
function ignoreShortcutsInOptedOutSubtree(
	event: KeyboardEvent,
): false | undefined {
	if (!(event.target instanceof HTMLElement)) return undefined;
	return event.target.closest('[data-app-shortcuts="off"]') ? false : undefined;
}

/** Fetches the fixture document served by the dev-only API route. */
async function loadDevDocument(): Promise<Blob | null> {
	if (process.env.NODE_ENV !== "development") return null;

	const res = await fetch("/api/dev/test-document");
	return res.blob();
}

/** The size being received and how fast it arrives, e.g. "41.9 MB · 2.1 MB/s". */
function formatTransfer({
	totalBytes,
	bytesPerSecond,
}: {
	totalBytes: number;
	bytesPerSecond: number | null;
}): string {
	const size = `${(totalBytes / 1_000_000).toFixed(1)} MB`;
	if (bytesPerSecond === null) return size;
	return `${size} · ${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`;
}

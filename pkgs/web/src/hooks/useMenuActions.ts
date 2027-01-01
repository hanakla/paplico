import type { Paplico } from "@paplico/core";
import {
	createEmbeddedImageFile,
	createImageObject,
} from "@paplico/core/document";
import { isGroup } from "@paplico/core/schema";
import type React from "react";
import { confirmCloseDocument } from "@/dialogs/CloseDocumentDialog";
import { LicensesDialog } from "@/dialogs/LicensesDialog";
import { openableDocumentExtensions } from "@/feats/documentImport";
import { useDocumentSave } from "@/hooks/useDocumentSave";
import { FileSystem } from "@/infra/filesystem";
import { useTranslation } from "@/locales";
import { openDocumentFile } from "@/stores/documentSessionStore";
import {
	setGuidesLocked,
	setOutlineViewEnabled,
	setPixelPreviewEnabled,
	uiState,
	whileLoadingDocument,
} from "@/stores/uiStore";
import { codeFromError, reportError } from "@/utils/errorReporting";
import { useEventCallback } from "@/utils/hooks";

type MenuActions = ReturnType<typeof useDocumentSave> & {
	handleUndo: () => void;
	handleRedo: () => void;
	handleTransformAgain: () => void;
	handleCopy: () => void;
	handleCut: () => void;
	handlePaste: () => void;
	handlePasteToFront: () => void;
	handlePasteToBack: () => void;
	handleDeselectAll: () => void;
	handleGroup: () => void;
	handleUngroup: () => void;
	handleImport: () => Promise<void>;
	handleLoadImageToDocument: () => Promise<void>;
	handleOpenExportDialog: () => void;
	handleOpenDocumentSettingsDialog: () => void;
	handleTogglePixelPreview: () => void;
	handleToggleOutlineView: () => void;
	handleToggleGuidesLocked: () => void;
	handleOpenLicensesDialog: () => void;
	handleReloadApp: () => void;
	handleEmulateDisconnect: () => void;
	handleRunPerfCheck: () => Promise<void>;
	handleCopyLastStroke: () => Promise<void>;
	handleSendLastStroke: () => Promise<void>;
};

export function useMenuActions(
	paplicoRef: React.RefObject<Paplico | null>,
	dialogs: {
		setExportDialogOpen: (v: boolean) => void;
		setDocumentSettingsDialogOpen: (v: boolean) => void;
		replaceDocument: Paplico["importDocument"];
	},
): MenuActions {
	const t = useTranslation();
	const documentSave = useDocumentSave(paplicoRef);

	const handleUndo = useEventCallback(() => {
		paplicoRef.current?.commands.undo();
	});

	const handleRedo = useEventCallback(() => {
		paplicoRef.current?.commands.redo();
	});

	const handleTransformAgain = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.transformAgain");
	});

	const handleCopy = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.copy");
	});

	const handleCut = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.cut");
	});

	// Menu-triggered paste cannot rely on the browser `paste` event,
	// so it routes to the same command as Paste to Front.
	const handlePaste = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.pasteToFront");
	});

	const handlePasteToFront = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.pasteToFront");
	});

	const handlePasteToBack = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.pasteToBack");
	});

	const handleDeselectAll = useEventCallback(() => {
		paplicoRef.current?.shortcuts.executeCommand("paplico.deselectAll");
	});

	const handleGroup = useEventCallback(() => {
		const p = paplicoRef.current;
		if (!p) return;
		const selectedIds = p.uiState.selectedElementIds;
		if (selectedIds.length >= 2) {
			p.commands.groupSelectedElements(selectedIds);
		}
	});

	const handleUngroup = useEventCallback(() => {
		const p = paplicoRef.current;
		if (!p) return;
		const selectedIds = p.uiState.selectedElementIds;
		if (selectedIds.length !== 1) return;

		const layerId = p.uiState.currentLayerId;
		if (!layerId) return;

		const layer = p.uiState.document.layerNodes[layerId];
		if (!layer) return;

		const element = p.uiState.document.objects[selectedIds[0]];
		if (element && isGroup(element)) {
			p.commands.ungroupElements(element.id);
		}
	});

	const handleImport = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p || !(await confirmCloseDocument(p))) return;

		const result = await FileSystem.openFileDialog({
			id: "papf-open",
			types: [
				{
					description: "Paplico",
					accept: { "application/octet-stream": openableDocumentExtensions() },
				},
			],
		});
		if (!result) return;

		try {
			await whileLoadingDocument(() =>
				openDocumentFile(p, result, dialogs.replaceDocument),
			);
		} catch (error) {
			reportError({
				code: codeFromError(error, "IMPORT_FAILED"),
				cause: error,
			});
		}
	});

	const handleLoadImageToDocument = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p) return;

		const handle = await FileSystem.openFileDialog({
			id: "document-image-import",
			types: [
				{
					description: "Image Files",
					accept: { "image/*": [".png", ".jpg", ".jpeg", ".webp"] },
				},
			],
		});
		if (!handle) return;

		const bitmap = await createImageBitmap(handle.file);
		const { width, height } = bitmap;
		bitmap.close();

		const embeddedFile = await createEmbeddedImageFile(handle.file);
		const resourceUid = p.commands.addEmbeddedFile(embeddedFile);

		p.commands.addImage(
			createImageObject({ resourceUid, x: 0, y: 0, width, height }),
		);
	});

	const handleOpenExportDialog = useEventCallback(() => {
		const p = paplicoRef.current;
		if (!p) return;
		if (p.uiState.document.artboards.length === 0) {
			alert(t("page.noArtboardsAlert"));
			return;
		}
		dialogs.setExportDialogOpen(true);
	});

	const handleOpenDocumentSettingsDialog = useEventCallback(() => {
		dialogs.setDocumentSettingsDialogOpen(true);
	});

	const handleTogglePixelPreview = useEventCallback(() => {
		const next = !uiState.pixelPreviewEnabled;
		setPixelPreviewEnabled(next);
		paplicoRef.current?.setPixelPreview(next);
	});

	const handleToggleOutlineView = useEventCallback(() => {
		const next = !uiState.outlineViewEnabled;
		setOutlineViewEnabled(next);
		paplicoRef.current?.setOutlineView(next);
	});

	const handleToggleGuidesLocked = useEventCallback(() => {
		const next = !uiState.guidesLocked;
		setGuidesLocked(next);
		paplicoRef.current?.setGuidesLocked(next);
	});

	const handleOpenLicensesDialog = useEventCallback(() => {
		LicensesDialog.call();
	});

	const handleReloadApp = useEventCallback(() => {
		globalThis.location?.reload();
	});

	const handleEmulateDisconnect = useEventCallback(() => {
		paplicoRef.current?.getCollaboration()?.simulateDisconnect();
	});

	const handleRunPerfCheck = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p) return;
		// Dynamic import keeps the dev profiler out of the production bundle.
		const { runPerfCheck } = await import("@/feats/devtools/perfCheck");
		const result = await runPerfCheck(p);
		if (!result) return;
		try {
			const res = await fetch("/api/dev/perf-result", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(result),
			});
			const { saved } = await res.json();
			console.log(`[perf] result sent: ${saved}`);
		} catch (e) {
			console.error("[perf] failed to send result:", e);
		}
	});

	const handleCopyLastStroke = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p) return;
		// Dynamic import keeps the dev-only capture out of the production bundle.
		const { copyLastStrokeToClipboard } = await import(
			"@/feats/devtools/copyLastStroke"
		);
		const copied = await copyLastStrokeToClipboard(p);
		console.log(
			copied
				? "[devtools] last stroke copied to clipboard"
				: "[devtools] no pen stroke to copy",
		);
	});

	const handleSendLastStroke = useEventCallback(async () => {
		const p = paplicoRef.current;
		if (!p) return;
		// Dynamic import keeps the dev-only capture out of the production bundle.
		const { sendLastStrokeToServer } = await import(
			"@/feats/devtools/strokeRecorder"
		);
		try {
			const saved = await sendLastStrokeToServer(p);
			console.log(
				saved
					? `[stroke] recorded: ${saved}`
					: "[stroke] no pen stroke to record",
			);
		} catch (error) {
			console.error("[stroke] failed to record:", error);
		}
	});

	return {
		...documentSave,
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
		handleLoadImageToDocument,
		handleOpenExportDialog,
		handleOpenDocumentSettingsDialog,
		handleTogglePixelPreview,
		handleToggleOutlineView,
		handleToggleGuidesLocked,
		handleOpenLicensesDialog,
		handleReloadApp,
		handleEmulateDisconnect,
		handleRunPerfCheck,
		handleCopyLastStroke,
		handleSendLastStroke,
	};
}

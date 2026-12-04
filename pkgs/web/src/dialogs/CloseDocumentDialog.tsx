import type { Paplico } from "@paplico/core";
import { createCallable } from "react-call";
import { AlertDialog } from "@/components/AlertDialog";
import { Button } from "@/components/Button";
import { toastManager } from "@/components/Toast";
import { translateStatic, useTranslation } from "@/locales";
import { autoSaveState } from "@/stores/autoSave";
import {
	documentSessionState,
	overwriteDocumentFile,
} from "@/stores/documentSessionStore";
import { documentManagerState, saveDocument } from "@/stores/documentStore";
import { reportError } from "@/utils/errorReporting";
import { useEventCallback } from "@/utils/hooks";

type CloseDocumentChoice = "save" | "discard" | "discardAll" | "cancel";
type CloseDocumentMode = "file" | "inApp" | "both";

export function getUnsavedAppChanges(): { inApp: boolean; file: boolean } {
	const isRoom = documentSessionState.source.kind === "room";
	const inApp =
		!isRoom &&
		documentManagerState.currentDocumentId !== null &&
		(autoSaveState.hasUnsavedChanges || autoSaveState.isSaving);
	const file =
		documentSessionState.fileHandle !== null &&
		documentSessionState.hasUnsavedFileChanges;
	return { inApp, file };
}

export function hasUnsavedAppChanges(): boolean {
	const { inApp, file } = getUnsavedAppChanges();
	return inApp || file;
}

/**
 * Settles whether the open document may be closed. The app keeps its own copy
 * either way, so the user is asked only when the file is behind the edits.
 */
export async function confirmCloseDocument(paplico: Paplico): Promise<boolean> {
	const { fileHandle, hasUnsavedFileChanges } = documentSessionState;
	if (!fileHandle || !hasUnsavedFileChanges) return true;

	const fileName = fileHandle.file.name;
	const choice = await CloseDocumentDialog.call({ fileName });
	if (choice !== "save") return choice === "discard";

	try {
		await overwriteDocumentFile(paplico, fileHandle);
		toastManager.add({
			title: translateStatic("menubar.documentSaved", { name: fileName }),
			type: "success",
		});
		return true;
	} catch (cause) {
		reportError({ code: "SAVE_FAILED", cause });
		return false;
	}
}

/**
 * Settles whether the app window may be closed. Prompts when either the linked
 * file or the in-app copy has unsaved edits. `onDiscardAll` offers a choice to
 * quit without asking the other windows.
 */
export async function confirmCloseApp(
	paplico: Paplico,
	documentName: string,
	{ onDiscardAll }: { onDiscardAll?: () => void } = {},
): Promise<boolean> {
	const { inApp, file } = getUnsavedAppChanges();
	if (!inApp && !file) return true;

	const { fileHandle } = documentSessionState;
	const mode: CloseDocumentMode =
		file && inApp ? "both" : file ? "file" : "inApp";
	const displayName = file && fileHandle ? fileHandle.file.name : documentName;

	const choice = await CloseDocumentDialog.call({
		fileName: displayName,
		mode,
		canDiscardAll: onDiscardAll != null,
	});
	if (choice === "discardAll") onDiscardAll?.();
	if (choice !== "save") return choice !== "cancel";

	try {
		if (file && fileHandle) {
			await overwriteDocumentFile(paplico, fileHandle);
		}
		if (inApp) {
			await saveInAppDocument(paplico);
		}
		return true;
	} catch (cause) {
		reportError({ code: "SAVE_FAILED", cause });
		return false;
	}
}

export const CloseDocumentDialog = createCallable<
	{ fileName: string; mode?: CloseDocumentMode; canDiscardAll?: boolean },
	CloseDocumentChoice
>(({ call, fileName, mode = "file", canDiscardAll = false }) => {
	const t = useTranslation();

	const handleSave = useEventCallback(() => call.end("save"));
	const handleDiscard = useEventCallback(() => call.end("discard"));
	const handleDiscardAll = useEventCallback(() => call.end("discardAll"));
	const handleCancel = useEventCallback(() => call.end("cancel"));
	const handleOpenChange = useEventCallback((open: boolean) => {
		if (!open) call.end("cancel");
	});

	const descriptionKey =
		mode === "both"
			? "closeDocumentDialog.descriptionBoth"
			: mode === "inApp"
				? "closeDocumentDialog.descriptionInApp"
				: "closeDocumentDialog.description";
	const saveKey =
		mode === "inApp"
			? "closeDocumentDialog.saveInApp"
			: "closeDocumentDialog.save";

	return (
		<AlertDialog.Root open onOpenChange={handleOpenChange}>
			<AlertDialog.Portal>
				<AlertDialog.Backdrop />
				<AlertDialog.Popup>
					<AlertDialog.Title>
						{t("closeDocumentDialog.title", { name: fileName })}
					</AlertDialog.Title>
					<AlertDialog.Description>{t(descriptionKey)}</AlertDialog.Description>
					<div className="flex items-center gap-2">
						<div className="mr-auto flex items-center gap-2">
							<Button $variant="ghost" $size="sm" onClick={handleDiscard}>
								{t("closeDocumentDialog.discard")}
							</Button>
							{canDiscardAll && (
								<Button $variant="ghost" $size="sm" onClick={handleDiscardAll}>
									{t("closeDocumentDialog.discardAll")}
								</Button>
							)}
						</div>
						<Button $variant="ghost" $size="sm" onClick={handleCancel}>
							{t("common.cancel")}
						</Button>
						<Button $variant="default" $size="sm" onClick={handleSave}>
							{t(saveKey)}
						</Button>
					</div>
				</AlertDialog.Popup>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
});

async function saveInAppDocument(paplico: Paplico): Promise<void> {
	const documentId = documentManagerState.currentDocumentId;
	if (!documentId) return;

	// Cleared before exporting so edits made during the write mark it again
	autoSaveState.hasUnsavedChanges = false;
	try {
		await saveDocument(documentId, await paplico.exportDocument());
	} catch (error) {
		autoSaveState.hasUnsavedChanges = true;
		throw error;
	}
}

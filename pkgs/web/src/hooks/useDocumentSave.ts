import type { Paplico } from "@paplico/core";
import type React from "react";
import { useRef } from "react";
import { toastManager, waitForToastDisplay } from "@/components/Toast";
import { SaveOptionsDialog } from "@/dialogs/SaveOptionsDialog";
import { isEncryptedRoomGuest, requestHostSave } from "@/hooks/useCollab";
import { type FileHandle, FileSystem, nativePathOf } from "@/infra/filesystem";
import { useTranslation } from "@/locales";
import {
	DEFAULT_SAVE_OPTIONS,
	type DocumentSaveOptions,
	documentSessionState,
	exportDocumentCopy,
	overwriteDocumentFile,
	rememberSaveOptions,
	setDocumentFileHandle,
} from "@/stores/documentSessionStore";
import { reportError } from "@/utils/errorReporting";
import { useEventCallback } from "@/utils/hooks";

/**
 * Saving the open document to a file. A guest of an encrypted room saves on
 * the host, where the file the document came from is.
 */
export function useDocumentSave(paplicoRef: React.RefObject<Paplico | null>): {
	handleSave: () => Promise<void>;
	handleSaveCopy: () => Promise<void>;
	/**
	 * Overwrites the file the document was opened from, and never asks where
	 * to save. Resolves false when no file is open or writing it failed.
	 */
	handleSaveToOpenFile: () => Promise<boolean>;
} {
	const t = useTranslation();

	/**
	 * Saves the document to a file the user picks. Only a save that is not a
	 * copy makes that file, and the options chosen for it, the document's own.
	 */
	const saveToPickedFile = useEventCallback(async (asCopy: boolean) => {
		try {
			const p = paplicoRef.current;
			if (!p) return;

			const target = await pickSaveTarget(!asCopy);
			if (!target) return;

			const { handle, saveOptions, filename } = target;
			if (!handle) {
				await FileSystem.exportFile(
					await exportDocumentCopy(p, saveOptions, null),
					filename,
				);
				if (!asCopy) rememberSaveOptions(saveOptions);
				return;
			}

			if (asCopy) {
				await FileSystem.overwrite(
					handle,
					await exportDocumentCopy(p, saveOptions, nativePathOf(handle)),
				);
			} else {
				await overwriteDocumentFile(p, handle, saveOptions);
				setDocumentFileHandle(handle, saveOptions);
			}
			toastManager.add({
				title: t("menubar.documentSaved", { name: handle.file.name }),
				type: "success",
			});
		} catch (cause) {
			reportError({
				code: "SAVE_FAILED",
				cause,
				action: {
					labelKey: "errors.retryAction",
					onClick: () => saveToPickedFile(asCopy),
				},
			});
		}
	});

	const handleSaveCopy = useEventCallback(() => saveToPickedFile(true));

	const handleSave = useEventCallback(async () => {
		if (isEncryptedRoomGuest()) {
			try {
				await requestHostSave();
				toastManager.add({ title: t("menubar.hostSaveRequested") });
			} catch (cause) {
				reportError({ code: "SAVE_FAILED", cause });
			}
			return;
		}

		if (!paplicoRef.current) return;
		if (await handleSaveToOpenFile()) return;
		await saveToPickedFile(false);
	});

	const openFileSaveRef = useRef<Promise<boolean> | null>(null);

	const handleSaveToOpenFile = useEventCallback(() => {
		if (openFileSaveRef.current) return openFileSaveRef.current;

		const p = paplicoRef.current;
		const handle = documentSessionState.fileHandle;
		if (!p || !handle) return Promise.resolve(false);

		const promise = (async () => {
			const toastId = toastManager.add({
				title: t("menubar.savingDocument"),
				type: "loading",
			});

			try {
				await waitForToastDisplay(toastId);
				if (
					paplicoRef.current !== p ||
					documentSessionState.fileHandle !== handle
				) {
					toastManager.close(toastId);
					return false;
				}
				await overwriteDocumentFile(p, handle);
				toastManager.update(toastId, {
					title: t("menubar.documentSaved", { name: handle.file.name }),
					type: "success",
				});
				return true;
			} catch (error) {
				toastManager.close(toastId);
				reportError({ code: "SAVE_FAILED", cause: error });
				return false;
			} finally {
				openFileSaveRef.current = null;
			}
		})();

		openFileSaveRef.current = promise;
		return promise;
	});

	return { handleSave, handleSaveCopy, handleSaveToOpenFile };
}

/**
 * Lets the user pick where the document goes and what the file holds.
 * `handle` is `null` where the platform only hands files over as a
 * download, under `filename`. There, `reuseSaveOptions` downloads with the
 * options the document already has instead of asking again. `null` means
 * the user called it off.
 */
async function pickSaveTarget(reuseSaveOptions: boolean): Promise<{
	handle: FileHandle | null;
	saveOptions: DocumentSaveOptions;
	filename: string;
} | null> {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const filename = `paplico-${timestamp}.papf`;

	if (!FileSystem.canRequestSaveFile()) {
		const known = reuseSaveOptions ? documentSessionState.saveOptions : null;
		const saveOptions = known ?? (await askSaveOptions());
		return saveOptions && { handle: null, saveOptions, filename };
	}

	const handle = await FileSystem.requestSaveFile(filename);
	if (!handle) return null;

	const saveOptions = await askSaveOptions();
	return saveOptions && { handle, saveOptions, filename };
}

/** Asks for save options, starting from the ones the document has. */
function askSaveOptions(): Promise<DocumentSaveOptions | null> {
	return SaveOptionsDialog.call({
		saveOptions: documentSessionState.saveOptions ?? DEFAULT_SAVE_OPTIONS,
	});
}

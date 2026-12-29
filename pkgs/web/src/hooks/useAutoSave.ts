import type { Paplico } from "@paplico/core";
import { useEffect, useRef } from "react";
import { useSnapshot } from "valtio";
import { AUTO_SAVE_SLOW_INTERVAL_MS } from "@/configs";
import { autoSaveState, shouldExtendInterval } from "@/stores/autoSave";
import {
	documentSessionState,
	overwriteDocumentFile,
} from "@/stores/documentSessionStore";
import {
	documentManagerState,
	saveDocument,
	saveRevision,
} from "@/stores/documentStore";
import { resolveBanner } from "@/stores/notificationStore";
import { reportError } from "@/utils/errorReporting";
import { generateDocumentThumbnail } from "@/utils/generateDocumentThumbnail";
import { useEventCallback } from "@/utils/hooks";
import { IS_TAURI_ENV } from "@/utils/platform";

/**
 * Saves the current document and a revision of it on a timer, when it was
 * edited since the last save.
 * Takes `paplico` as an argument because the page that calls it renders
 * PaplicoProvider itself, so the context is not available there.
 */
export type UseAutoSaveOptions = {
	onSaveEnd?: () => void;
	onSaveStart?: () => Promise<void> | void;
};

export function useAutoSave(
	paplico: Paplico | null,
	{ onSaveEnd, onSaveStart }: UseAutoSaveOptions = {},
): { save: () => void } {
	const { currentDocumentId } = useSnapshot(documentManagerState);
	const { source } = useSnapshot(documentSessionState);
	// A room's document is not the one the current id names, so it has no
	// record to be saved under.
	const documentId = source.kind === "room" ? null : currentDocumentId;
	const sessionGenerationRef = useRef(0);

	const saveRevisionNow = useEventCallback(async () => {
		if (!paplico || !documentId || autoSaveState.isSaving) return;
		if (!autoSaveState.hasUnsavedChanges) {
			markSaveAttempted();
			return;
		}

		const generation = sessionGenerationRef.current;
		const isSuperseded = () =>
			generation !== sessionGenerationRef.current ||
			activeSaveDocumentId() !== documentId;
		autoSaveState.isSaving = true;

		try {
			await onSaveStart?.();
			if (isSuperseded() || !autoSaveState.hasUnsavedChanges) return;

			// Cleared right before exporting so edits made while the toast was
			// appearing are included, while edits during the export mark the next one
			autoSaveState.hasUnsavedChanges = false;
			const start = performance.now();

			if (IS_TAURI_ENV) await saveToFile(paplico);
			// Writing the file takes long enough for another document to take over
			if (isSuperseded()) return;

			await storeRecordAndRevision(paplico, documentId);
			extendIntervalIfSlow(performance.now() - start);
			autoSaveState.saveCount++;
			resolveBanner("REVISION_SAVE_FAILED");
		} catch (cause) {
			autoSaveState.hasUnsavedChanges = true;
			reportError({ code: "REVISION_SAVE_FAILED", channel: "banner", cause });
		} finally {
			autoSaveState.isSaving = false;
			markSaveAttempted();
			onSaveEnd?.();
		}
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: saveRevisionNow is stable (useEventCallback)
	useEffect(() => {
		autoSaveState.hasUnsavedChanges = false;
		if (!paplico || !documentId) return;

		const now = Date.now();
		autoSaveState.lastSaveTimestamp = now;
		autoSaveState.nextSaveAt = now + autoSaveState.intervalMs;

		let intervalTimer: ReturnType<typeof setTimeout> | null = null;

		const unsubscribe = paplico.getYjsProvider().on("update", () => {
			autoSaveState.hasUnsavedChanges = true;
		});

		const scheduleNext = () => {
			intervalTimer = setTimeout(async () => {
				await saveRevisionNow();
				scheduleNext();
			}, autoSaveState.intervalMs);
		};

		scheduleNext();

		return () => {
			sessionGenerationRef.current++;
			unsubscribe();
			autoSaveState.hasUnsavedChanges = false;

			if (intervalTimer != null) {
				clearTimeout(intervalTimer);
				intervalTimer = null;
			}
		};
	}, [paplico, documentId]);

	return { save: saveRevisionNow };
}

/** Writes the file manual saves target, if the document has one. */
async function saveToFile(paplico: Paplico): Promise<void> {
	const { fileHandle } = documentSessionState;
	if (!fileHandle) return;

	await overwriteDocumentFile(paplico, fileHandle);
	autoSaveState.saveCount++;
}

/** Stores the document as its record and as a new revision of it. */
async function storeRecordAndRevision(
	paplico: Paplico,
	documentId: string,
): Promise<void> {
	const [doc, thumbnail] = await Promise.all([
		paplico.exportDocument(),
		generateDocumentThumbnail(paplico),
	]);

	// The record a reload opens is written first, so a failed revision
	// still leaves the latest content in it.
	try {
		await saveDocument(documentId, doc);
		resolveBanner("AUTOSAVE_FAILED");
	} catch (cause) {
		autoSaveState.hasUnsavedChanges = true;
		reportError({ code: "AUTOSAVE_FAILED", channel: "banner", cause });
	}
	await saveRevision(documentId, doc, thumbnail);
}

/** Spaces auto saves out once one has taken long. */
function extendIntervalIfSlow(elapsed: number): void {
	if (!shouldExtendInterval(elapsed) || autoSaveState.isSlowDocument) return;

	autoSaveState.isSlowDocument = true;
	autoSaveState.intervalMs = AUTO_SAVE_SLOW_INTERVAL_MS;
}

/** Reschedule the next auto-save; runs after every attempt, success or failure. */
function markSaveAttempted(): void {
	const now = Date.now();
	autoSaveState.lastSaveTimestamp = now;
	autoSaveState.nextSaveAt = now + autoSaveState.intervalMs;
}

function activeSaveDocumentId(): string | null {
	return documentSessionState.source.kind === "room"
		? null
		: documentManagerState.currentDocumentId;
}

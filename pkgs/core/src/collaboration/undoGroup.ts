import type { UndoManager } from "yjs";

/** How close in time two edits have to be to share a history entry. */
export const UNDO_CAPTURE_TIMEOUT_MS = 500;

/**
 * Close the open history entry and merge every following edit into the next
 * one, however far apart in time, until {@link endUndoGroup}. An entry exists
 * only once an edit arrives, so a group with no edits leaves none.
 */
export function beginUndoGroup(undoManager: UndoManager): void {
	undoManager.stopCapturing();
	undoManager.captureTimeout = Number.POSITIVE_INFINITY;
}

/** Close the group {@link beginUndoGroup} opened. No-op when none is open. */
export function endUndoGroup(undoManager: UndoManager): void {
	if (!isUndoGroupOpen(undoManager)) return;
	undoManager.captureTimeout = UNDO_CAPTURE_TIMEOUT_MS;
	undoManager.stopCapturing();
}

/**
 * Close the open history entry so the next edit starts a new one, unless a
 * group is open: the group decides where its entry ends.
 */
export function stopUndoCapture(undoManager: UndoManager): void {
	if (isUndoGroupOpen(undoManager)) return;
	undoManager.stopCapturing();
}

/** A group is open while edits merge without a time limit. */
function isUndoGroupOpen(undoManager: UndoManager): boolean {
	return undoManager.captureTimeout === Number.POSITIVE_INFINITY;
}

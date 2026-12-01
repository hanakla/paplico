import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
	beginUndoGroup,
	endUndoGroup,
	stopUndoCapture,
	UNDO_CAPTURE_TIMEOUT_MS,
} from "./undoGroup";

describe("undo groups", () => {
	it("should make edits far apart in time one undo step", async () => {
		const { map, undoManager } = createHistory();

		beginUndoGroup(undoManager);
		map.set("a", 1);
		await waitPastCaptureTimeout();
		map.set("b", 2);
		endUndoGroup(undoManager);
		undoManager.undo();

		expect(map.toJSON()).toEqual({});
	});

	it("should keep the edits around a group out of it", () => {
		const { map, undoManager } = createHistory();

		map.set("before", 1);
		beginUndoGroup(undoManager);
		map.set("inside", 2);
		endUndoGroup(undoManager);
		map.set("after", 3);

		undoManager.undo();
		expect(map.toJSON()).toEqual({ before: 1, inside: 2 });
		undoManager.undo();
		expect(map.toJSON()).toEqual({ before: 1 });
	});

	it("should leave no undo step for a group with no edits", () => {
		const { map, undoManager } = createHistory();

		map.set("before", 1);
		beginUndoGroup(undoManager);
		endUndoGroup(undoManager);

		expect(undoManager.undoStack).toHaveLength(1);
	});

	it("should keep a group whole when the capture is stopped inside it", () => {
		const { map, undoManager } = createHistory();

		beginUndoGroup(undoManager);
		map.set("a", 1);
		stopUndoCapture(undoManager);
		map.set("b", 2);
		endUndoGroup(undoManager);

		expect(undoManager.undoStack).toHaveLength(1);
	});

	it("should go back to merging only close edits after the group", async () => {
		const { map, undoManager } = createHistory();

		beginUndoGroup(undoManager);
		map.set("inside", 1);
		endUndoGroup(undoManager);
		map.set("a", 2);
		await waitPastCaptureTimeout();
		map.set("b", 3);

		expect(undoManager.undoStack).toHaveLength(3);
	});
});

function createHistory() {
	const doc = new Y.Doc();
	const map = doc.getMap<number>("map");
	const undoManager = new Y.UndoManager(map, {
		captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
	});
	return { map, undoManager };
}

function waitPastCaptureTimeout() {
	return new Promise((resolve) =>
		setTimeout(resolve, UNDO_CAPTURE_TIMEOUT_MS + 50),
	);
}

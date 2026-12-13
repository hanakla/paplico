import type { Paplico } from "@paplico/core";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUnsavedCloseGuard } from "@/hooks/useUnsavedCloseGuard";
import type { FileHandle } from "@/infra/filesystem";
import { autoSaveState } from "@/stores/autoSave";
import {
	documentSessionState,
	setExternalDocumentSession,
	setInternalDocumentSession,
	setRoomDocumentSession,
} from "@/stores/documentSessionStore";
import { documentManagerState } from "@/stores/documentStore";

describe("useUnsavedCloseGuard", () => {
	beforeEach(() => {
		autoSaveState.hasUnsavedChanges = false;
		autoSaveState.isSaving = false;
		documentManagerState.currentDocumentId = "doc-a";
		setInternalDocumentSession("doc-a");
	});

	afterEach(() => {
		autoSaveState.hasUnsavedChanges = false;
		autoSaveState.isSaving = false;
		documentManagerState.currentDocumentId = null;
	});

	it("should allow unload when there are no unsaved changes", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "Untitled"));

		expect(dispatchBeforeUnload()).toBe(false);
	});

	it("should prevent unload when there are unsaved in-app changes", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "Untitled"));
		autoSaveState.hasUnsavedChanges = true;

		expect(dispatchBeforeUnload()).toBe(true);
	});

	it("should prevent unload while an in-app auto-save is in progress", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "Untitled"));
		autoSaveState.isSaving = true;

		expect(dispatchBeforeUnload()).toBe(true);
	});

	it("should prevent unload when a linked file has unsaved changes", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "drawing.papf"));
		setExternalDocumentSession(createFileHandle("drawing.papf"));
		documentSessionState.hasUnsavedFileChanges = true;

		expect(dispatchBeforeUnload()).toBe(true);
	});

	it("should allow unload for an unlinked document when in-app changes are saved", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "Untitled"));
		documentSessionState.hasUnsavedFileChanges = true;

		expect(dispatchBeforeUnload()).toBe(false);
	});

	it("should allow unload in a collaboration room when no file is linked", () => {
		renderHook(() => useUnsavedCloseGuard(createPaplico(), "Room"));
		setRoomDocumentSession();
		autoSaveState.hasUnsavedChanges = true;

		expect(dispatchBeforeUnload()).toBe(false);
	});
});

function dispatchBeforeUnload(): boolean {
	const event = new Event("beforeunload", { cancelable: true });
	window.dispatchEvent(event);
	return event.defaultPrevented;
}

function createFileHandle(name: string): FileHandle {
	return {
		handle: `/documents/${name}`,
		file: new File([], name),
	} as FileHandle;
}

function createPaplico(): Paplico {
	return {
		exportDocument: async () => new Blob(),
		exportDocumentFile: async () => new Blob(),
		uiState: { document: { resources: {} } },
	} as unknown as Paplico;
}

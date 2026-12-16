import type { Paplico } from "@paplico/core";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toastManager, waitForToastDisplay } from "@/components/Toast";
import { useDocumentSave } from "@/hooks/useDocumentSave";
import type { FileHandle } from "@/infra/filesystem";
import {
	DEFAULT_SAVE_OPTIONS,
	documentSessionState,
	overwriteDocumentFile,
	setDocumentFileHandle,
	setInternalDocumentSession,
} from "@/stores/documentSessionStore";

vi.mock("@/components/Toast", () => ({
	toastManager: {
		add: vi.fn(() => "toast-save"),
		update: vi.fn(),
		close: vi.fn(),
	},
	waitForToastDisplay: vi.fn(async () => {}),
}));

vi.mock("@/stores/documentSessionStore", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stores/documentSessionStore")>()),
	overwriteDocumentFile: vi.fn(async () => {}),
}));

describe("useDocumentSave", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setInternalDocumentSession("doc-a");
		setDocumentFileHandle(
			createStubFileHandle("drawing.papf"),
			DEFAULT_SAVE_OPTIONS,
		);
	});

	it("should wait for the loading toast to display before overwriting the open file", async () => {
		const toastDisplayed = Promise.withResolvers<void>();
		vi.mocked(waitForToastDisplay).mockReturnValueOnce(toastDisplayed.promise);
		const paplicoRef = { current: {} as Paplico };
		const { result } = renderHook(() => useDocumentSave(paplicoRef));

		const savePromise = result.current.handleSaveToOpenFile();
		await Promise.resolve();

		expect(toastManager.add).toHaveBeenCalledOnce();
		expect(waitForToastDisplay).toHaveBeenCalledOnce();
		expect(vi.mocked(waitForToastDisplay).mock.calls[0][0]).toBe("toast-save");
		expect(overwriteDocumentFile).not.toHaveBeenCalled();

		toastDisplayed.resolve();
		expect(await savePromise).toBe(true);
		expect(overwriteDocumentFile).toHaveBeenCalledOnce();
		expect(toastManager.update).toHaveBeenCalledOnce();
	});

	it("should deduplicate concurrent saves to the open file while the toast is appearing", async () => {
		const toastDisplayed = Promise.withResolvers<void>();
		vi.mocked(waitForToastDisplay).mockReturnValueOnce(toastDisplayed.promise);
		const paplicoRef = { current: {} as Paplico };
		const { result } = renderHook(() => useDocumentSave(paplicoRef));

		const firstSave = result.current.handleSaveToOpenFile();
		const secondSave = result.current.handleSaveToOpenFile();
		toastDisplayed.resolve();

		expect(await Promise.all([firstSave, secondSave])).toEqual([true, true]);
		expect(toastManager.add).toHaveBeenCalledOnce();
		expect(overwriteDocumentFile).toHaveBeenCalledOnce();
	});

	it("should close the loading toast without writing when the open file changes while waiting", async () => {
		const toastDisplayed = Promise.withResolvers<void>();
		vi.mocked(waitForToastDisplay).mockReturnValueOnce(toastDisplayed.promise);
		const paplicoRef = { current: {} as Paplico };
		const { result } = renderHook(() => useDocumentSave(paplicoRef));

		const savePromise = result.current.handleSaveToOpenFile();
		await Promise.resolve();
		documentSessionState.fileHandle = null;
		toastDisplayed.resolve();

		expect(await savePromise).toBe(false);
		expect(overwriteDocumentFile).not.toHaveBeenCalled();
		expect(toastManager.close).toHaveBeenCalledOnce();
	});
});

function createStubFileHandle(name: string): FileHandle {
	return {
		file: new File(["papf"], name),
		handle: {} as FileSystemFileHandle,
	} as FileHandle;
}

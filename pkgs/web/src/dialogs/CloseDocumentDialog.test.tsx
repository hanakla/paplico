import type { Paplico } from "@paplico/core";
import { fireEvent, render } from "@testing-library/react";
import { setLanguage } from "@/hooks/useAppConfig";
import { type FileHandle, FileSystem } from "@/infra/filesystem";
import { autoSaveState } from "@/stores/autoSave";
import {
	documentSessionState,
	setExternalDocumentSession,
	setInternalDocumentSession,
	setRoomDocumentSession,
} from "@/stores/documentSessionStore";
import { documentManagerState, saveDocument } from "@/stores/documentStore";
import {
	CloseDocumentDialog,
	confirmCloseApp,
	confirmCloseDocument,
} from "./CloseDocumentDialog";

vi.mock("@/infra/filesystem", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/infra/filesystem")>()),
	FileSystem: { overwrite: vi.fn() },
}));

vi.mock("@/stores/documentStore", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stores/documentStore")>()),
	saveDocument: vi.fn(async () => {}),
}));

describe("confirmCloseDocument", () => {
	beforeEach(() => {
		setLanguage("en");
		vi.mocked(FileSystem.overwrite).mockReset();
	});

	it("should close a document without a file without asking", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		setInternalDocumentSession("internal-document");
		documentSessionState.hasUnsavedFileChanges = true;

		expect(await confirmCloseDocument(createPaplico())).toBe(true);
		expect(view.queryByText("Close Without Saving")).toBeNull();
	});

	it("should close a document whose file is up to date without asking", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		setExternalDocumentSession(createFileHandle("drawing.papf"));

		expect(await confirmCloseDocument(createPaplico())).toBe(true);
		expect(view.queryByText("Close Without Saving")).toBeNull();
	});

	it("should keep the document open when the user cancels", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		openEditedFile("drawing.papf");

		const closing = confirmCloseDocument(createPaplico());
		await view.findByText("Save changes to drawing.papf?");
		fireEvent.click(view.getByText("Cancel"));

		expect(await closing).toBe(false);
		expect(FileSystem.overwrite).not.toHaveBeenCalled();
	});

	it("should close without writing the file when the user declines to save", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		openEditedFile("drawing.papf");

		const closing = confirmCloseDocument(createPaplico());
		fireEvent.click(await view.findByText("Close Without Saving"));

		expect(await closing).toBe(true);
		expect(FileSystem.overwrite).not.toHaveBeenCalled();
	});

	it("should write the file before closing when the user saves", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		const handle = openEditedFile("drawing.papf");

		const closing = confirmCloseDocument(createPaplico());
		fireEvent.click(await view.findByText("Save and Close"));

		expect(await closing).toBe(true);
		expect(vi.mocked(FileSystem.overwrite).mock.calls[0][0]).toBe(handle);
		expect(documentSessionState.hasUnsavedFileChanges).toBe(false);
	});

	it("should keep the document open when writing the file fails", async () => {
		vi.mocked(FileSystem.overwrite).mockRejectedValue(new Error("denied"));
		const view = render(<CloseDocumentDialog.Root />);
		openEditedFile("drawing.papf");

		const closing = confirmCloseDocument(createPaplico());
		fireEvent.click(await view.findByText("Save and Close"));

		expect(await closing).toBe(false);
		expect(FileSystem.overwrite).toHaveBeenCalledOnce();
		expect(documentSessionState.hasUnsavedFileChanges).toBe(true);
	});
});

describe("confirmCloseApp", () => {
	beforeEach(() => {
		setLanguage("en");
		vi.mocked(FileSystem.overwrite).mockReset();
		vi.mocked(saveDocument).mockReset();
		autoSaveState.hasUnsavedChanges = false;
		autoSaveState.isSaving = false;
		documentManagerState.currentDocumentId = "internal-document";
		setInternalDocumentSession("internal-document");
	});

	afterEach(() => {
		autoSaveState.hasUnsavedChanges = false;
		autoSaveState.isSaving = false;
		documentManagerState.currentDocumentId = null;
	});

	it("should close without asking when there are no unsaved changes", async () => {
		const view = render(<CloseDocumentDialog.Root />);

		expect(await confirmCloseApp(createPaplico(), "Untitled")).toBe(true);
		expect(view.queryByText("Close Without Saving")).toBeNull();
	});

	it("should ignore in-app unsaved changes while in a collaboration room", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		setRoomDocumentSession();
		autoSaveState.hasUnsavedChanges = true;

		expect(await confirmCloseApp(createPaplico(), "Room")).toBe(true);
		expect(view.queryByText("Close Without Saving")).toBeNull();
	});

	it("should prompt and save in-app changes when closing with only in-app edits", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "My Drawing");
		await view.findByText("Save changes to My Drawing?");
		fireEvent.click(await view.findByText("Save in App and Close"));

		expect(await closing).toBe(true);
		expect(saveDocument).toHaveBeenCalledOnce();
		expect(vi.mocked(saveDocument).mock.calls[0][0]).toBe("internal-document");
		expect(FileSystem.overwrite).not.toHaveBeenCalled();
		expect(autoSaveState.hasUnsavedChanges).toBe(false);
	});

	it("should keep open when saving in-app changes fails", async () => {
		vi.mocked(saveDocument).mockRejectedValue(new Error("disk full"));
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "My Drawing");
		fireEvent.click(await view.findByText("Save in App and Close"));

		expect(await closing).toBe(false);
		expect(autoSaveState.hasUnsavedChanges).toBe(true);
	});

	it("should save both file and in-app document when both have unsaved changes", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		const handle = openEditedFile("drawing.papf");
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "drawing.papf");
		await view.findByText("Save changes to drawing.papf?");
		fireEvent.click(await view.findByText("Save and Close"));

		expect(await closing).toBe(true);
		expect(vi.mocked(FileSystem.overwrite).mock.calls[0][0]).toBe(handle);
		expect(saveDocument).toHaveBeenCalledOnce();
		expect(documentSessionState.hasUnsavedFileChanges).toBe(false);
		expect(autoSaveState.hasUnsavedChanges).toBe(false);
	});

	it("should discard changes without saving when the user chooses to close without saving", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "My Drawing");
		fireEvent.click(await view.findByText("Close Without Saving"));

		expect(await closing).toBe(true);
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("should keep open when the user cancels", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "My Drawing");
		await view.findByText("Save changes to My Drawing?");
		fireEvent.click(view.getByText("Cancel"));

		expect(await closing).toBe(false);
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("should not offer quitting without saving any when no other window is asked", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;

		const closing = confirmCloseApp(createPaplico(), "My Drawing");
		await view.findByText("Save changes to My Drawing?");

		expect(view.queryByText("Quit Without Saving Any")).toBeNull();
		fireEvent.click(view.getByText("Cancel"));
		await closing;
	});

	it("should quit without saving any when the user chooses it", async () => {
		const view = render(<CloseDocumentDialog.Root />);
		autoSaveState.hasUnsavedChanges = true;
		const onDiscardAll = vi.fn();

		const closing = confirmCloseApp(createPaplico(), "My Drawing", {
			onDiscardAll,
		});
		fireEvent.click(await view.findByText("Quit Without Saving Any"));

		expect(await closing).toBe(true);
		expect(onDiscardAll).toHaveBeenCalledOnce();
		expect(saveDocument).not.toHaveBeenCalled();
	});
});

function openEditedFile(name: string): FileHandle {
	const handle = createFileHandle(name);
	setExternalDocumentSession(handle);
	documentSessionState.hasUnsavedFileChanges = true;
	return handle;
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

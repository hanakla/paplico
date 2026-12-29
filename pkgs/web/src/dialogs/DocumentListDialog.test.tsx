import type { Paplico } from "@paplico/core";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { setLanguage } from "@/hooks/useAppConfig";
import {
	documentSessionState,
	setInternalDocumentSession,
} from "@/stores/documentSessionStore";
import { documentManagerState, saveDocument } from "@/stores/documentStore";
import { DocumentListDialog } from "./DocumentListDialog";

const snapshot = { id: "other-revision", documentId: "other", createdAt: 0 };

vi.mock("@/stores/documentStore", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stores/documentStore")>()),
	saveDocument: vi.fn(async () => {}),
	listDocumentMetas: vi.fn(async () => [
		{ id: "other", name: "Other", createdAt: 0, updatedAt: 0 },
	]),
	countDocumentRevisions: vi.fn(async () => ({ other: 1 })),
	listDocumentRevisions: vi.fn(async () => [snapshot]),
	getCurrentSnapshotMeta: vi.fn(async () => null),
	loadDocumentRevision: vi.fn(async () => ({
		...snapshot,
		document: new Blob(["old"]),
		thumbnail: null,
	})),
}));

describe("DocumentListDialog", () => {
	it("should save a revision of another document to that document", async () => {
		setLanguage("en");
		documentManagerState.currentDocumentId = "open";
		setInternalDocumentSession("open");
		const replaceDocument = vi.fn(async () => null);
		const view = render(
			<DocumentListDialog
				open
				onOpenChange={() => {}}
				paplico={
					{
						exportDocument: vi.fn(async () => new Blob()),
					} as unknown as Paplico
				}
				replaceDocument={replaceDocument}
			/>,
		);

		// The name is an input of its own, so the row opens from the line under it
		fireEvent.click(await view.findByText(/Last edited/));
		fireEvent.click(await view.findByText("Rev.1"));

		await waitFor(() =>
			expect(documentSessionState.source).toEqual({ kind: "snapshot" }),
		);
		expect(vi.mocked(saveDocument).mock.calls[0][0]).toBe("open");
		expect(documentManagerState.currentDocumentId).toBe("other");
	});
});

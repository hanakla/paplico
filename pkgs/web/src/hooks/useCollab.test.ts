import type { Paplico } from "@paplico/core";
import { act, renderHook } from "@testing-library/react";
import { EncryptedRoomSession } from "@/feats/canvasLink/room/EncryptedRoomSession";
import {
	documentSessionState,
	setInternalDocumentSession,
} from "@/stores/documentSessionStore";
import {
	documentManagerState,
	loadDocumentData,
	saveDocument,
} from "@/stores/documentStore";
import { setReconnectInfo } from "@/stores/sessionStore";
import { useCollab } from "./useCollab";

vi.mock("@/stores/documentStore", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/stores/documentStore")>()),
	saveDocument: vi.fn(async () => {}),
	loadDocumentData: vi.fn(),
}));
vi.mock("@/hooks/useUserSession", () => ({
	useUserSession: () => ({ isSignedIn: false, getToken: async () => null }),
}));

describe("useCollab", () => {
	it("should reopen the previous document when the room is left before its document arrives", async () => {
		const stored = new Blob(["mine"]);
		vi.mocked(loadDocumentData).mockResolvedValue({
			id: "mine",
			document: stored,
			thumbnail: null,
			createdAt: 0,
		});
		vi.spyOn(EncryptedRoomSession, "fromInvite").mockResolvedValue({
			join: () => {},
		} as unknown as EncryptedRoomSession);
		documentManagerState.currentDocumentId = "mine";
		setInternalDocumentSession("mine");
		const paplico = {
			exportDocument: vi.fn(async () => new Blob()),
			importDocument: vi.fn(async () => null),
			clearCollaboration: vi.fn(),
			getCollaboration: () => null,
		} as unknown as Paplico;
		const { result } = renderHook(() =>
			useCollab({ current: paplico }, { onHostSaveRequested: () => {} }),
		);

		await act(async () => {
			await result.current.handleConnectRoom("room", "", "key");
		});
		await act(async () => result.current.handleDisconnectRoom());

		expect(vi.mocked(saveDocument).mock.calls.length).toBe(1);
		expect(vi.mocked(paplico.importDocument).mock.calls[0][0]).toBe(stored);
		expect(documentSessionState.source).toEqual({
			kind: "internal",
			documentId: "mine",
		});
	});

	it("should drop the local document when the reconnect record outlives the room's", async () => {
		const join = vi.fn();
		vi.spyOn(EncryptedRoomSession, "fromInvite").mockResolvedValue({
			join,
		} as unknown as EncryptedRoomSession);
		documentManagerState.currentDocumentId = "mine";
		setInternalDocumentSession("mine");
		setReconnectInfo({ roomId: "room", documentId: "mine" });
		const paplico = {
			exportDocument: vi.fn(async () => new Blob()),
		} as unknown as Paplico;
		const { result } = renderHook(() =>
			useCollab({ current: paplico }, { onHostSaveRequested: () => {} }),
		);

		await act(async () => {
			await result.current.handleConnectRoom("room", "", "key");
		});

		expect(join.mock.calls[0][0]).toEqual({ keepDocument: false });
		expect(documentSessionState.source).toEqual({ kind: "room" });
	});
});

import { InMemoryRelay } from "@paplico/core/testUtils";
import * as Y from "yjs";
import {
	E2EECollaboration,
	type E2EECollaborationConfig,
} from "./E2EECollaboration";
import { encryptMessage, generateRoomKey } from "./roomCrypto";

describe("E2EECollaboration", () => {
	let relay: InMemoryRelay;
	let roomKey: CryptoKey;

	beforeEach(async () => {
		relay = new InMemoryRelay();
		roomKey = await generateRoomKey();
	});

	// A peer left running keeps its sync timer alive, which then fires inside
	// whichever test comes next.
	afterEach(() => {
		for (const peer of livePeers.splice(0)) peer.collab.destroy();
	});

	describe("document sync", () => {
		it("should deliver the host's edits to a guest", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			host.ydoc.getMap("doc").set("title", "shared canvas");

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("shared canvas");
			});
		});

		it("should hand the existing document to a guest that joins later", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "drawn before joining");

			const guest = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe(
					"drawn before joining",
				);
			});
		});

		it("should propagate a guest's edits back to the host", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			guest.ydoc.getMap("doc").set("note", "from the iPad");

			await vi.waitFor(() => {
				expect(host.ydoc.getMap("doc").get("note")).toBe("from the iPad");
			});
		});

		it("should keep applying edits after a malformed message", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const onRejected = vi.fn();
			guest.collab.on("messageRejected", onRejected);

			// A key holder sending an Update whose body Yjs cannot decode.
			relay
				.createSocket()
				.send(
					await encryptMessage(roomKey, new Uint8Array([0, 0xff, 0xff, 0xff])),
				);
			await relay.settle();
			host.ydoc.getMap("doc").set("title", "after the bad message");

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe(
					"after the bad message",
				);
			});
			expect(onRejected).toHaveBeenCalledTimes(1);
			expect(onRejected.mock.calls[0][0].cause).toBeInstanceOf(Error);
			errorSpy.mockRestore();
		});

		it("should leave a guest without the document once the host is gone", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "only the host has this");

			const guest = createPeer(relay, roomKey, { isOwner: false });
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe(
					"only the host has this",
				);
			});

			host.collab.destroy();

			// The guest holds the document but must not answer for it, so a
			// latecomer arriving after the host left gets nothing.
			const latecomer = createPeer(relay, roomKey, { isOwner: false });
			await relay.settle();

			expect(latecomer.ydoc.getMap("doc").get("title")).toBeUndefined();
		});

		it("should report synced once the document has arrived", async () => {
			createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			const onSynced = vi.fn();
			guest.collab.on("synced", onSynced);

			await vi.waitFor(() => {
				expect(onSynced).toHaveBeenCalledWith(true);
			});
		});
	});

	describe("waiting for the document", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it("should give up when nobody offers the document", async () => {
			vi.useFakeTimers();

			const guest = createPeer(relay, roomKey, { isOwner: false });
			const onSyncTimeout = vi.fn();
			guest.collab.on("syncTimeout", onSyncTimeout);

			await vi.advanceTimersByTimeAsync(30_000);

			expect(onSyncTimeout).toHaveBeenCalled();
		});

		it("should stop waiting once the document has arrived", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "arrived in time");
			const guest = createPeer(relay, roomKey, { isOwner: false });

			// Real timers until the document lands: decryption is genuinely
			// asynchronous, and fake ones would race past it rather than let it
			// finish, which is a race the 15s budget never sees in practice.
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("arrived in time");
			});

			const onSyncTimeout = vi.fn();
			guest.collab.on("syncTimeout", onSyncTimeout);

			vi.useFakeTimers();
			await vi.advanceTimersByTimeAsync(30_000);

			expect(onSyncTimeout).not.toHaveBeenCalled();
		});

		it("should not give up on a host, which has the document already", async () => {
			vi.useFakeTimers();

			const host = createPeer(relay, roomKey, { isOwner: true });
			const onSyncTimeout = vi.fn();
			host.collab.on("syncTimeout", onSyncTimeout);

			await vi.advanceTimersByTimeAsync(30_000);

			expect(onSyncTimeout).not.toHaveBeenCalled();
		});
	});

	describe("confidentiality", () => {
		it("should never expose document text to the relay", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			host.ydoc.getMap("doc").set("title", "confidential artwork");

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe(
					"confidential artwork",
				);
			});

			expect(relay.transmitted.length).toBeGreaterThan(0);
			expect(relay.transmittedAsText()).not.toContain("confidential artwork");
			expect(relay.transmittedAsText()).not.toContain("title");
		});

		it("should never expose cursor positions or user names to the relay", async () => {
			const host = createPeer(relay, roomKey, {
				isOwner: true,
				user: { name: "Hanakla" },
			});
			const guest = createPeer(relay, roomKey, { isOwner: false });

			host.collab.updateCursor(1234, 5678);

			await vi.waitFor(() => {
				expect(guest.collab.getAwarenessStates().size).toBeGreaterThan(1);
			});

			expect(relay.transmittedAsText()).not.toContain("Hanakla");
			expect(relay.transmittedAsText()).not.toContain("cursor");
		});

		it("should ignore peers holding a different key", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const outsider = createPeer(relay, await generateRoomKey(), {
				isOwner: false,
			});

			host.ydoc.getMap("doc").set("title", "not for outsiders");
			await relay.settle();

			expect(outsider.ydoc.getMap("doc").get("title")).toBeUndefined();
		});
	});

	describe("awareness", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it("should say nothing more of itself while it is alone in the room", async () => {
			vi.useFakeTimers();
			const host = createPeer(relay, roomKey, { isOwner: true });
			await vi.advanceTimersByTimeAsync(0);

			host.collab.updateCursor(1, 2);
			host.collab.updateCursor(3, 4);
			await vi.advanceTimersByTimeAsync(60_000);
			vi.useRealTimers();
			await relay.settle();

			// Naming its connection, announcing its arrival and introducing
			// itself, all on connecting.
			expect(relay.transmitted.length).toBe(3);
		});

		it("should introduce an idle host to a guest that joins", async () => {
			const host = createPeer(relay, roomKey, {
				isOwner: true,
				user: { name: "Host" },
			});
			await relay.settle();
			const guest = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				const state = guest.collab
					.getAwarenessStates()
					.get(host.collab.localClientId) as
					| { user?: { name: string } }
					| undefined;
				expect(state?.user?.name).toBe("Host");
			});
		});

		it("should send the cursor at most once per 300ms, ending on the newest position", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });
			await vi.waitFor(() => {
				expect(host.collab.getAwarenessStates().size).toBe(2);
			});
			await relay.settle();
			const sentBefore = relay.transmitted.length;

			for (let x = 1; x <= 20; x++) host.collab.updateCursor(x, 0);
			await relay.settle();
			expect(relay.transmitted.length - sentBefore).toBe(1);

			await vi.waitFor(() => {
				const state = guest.collab
					.getAwarenessStates()
					.get(host.collab.localClientId) as { cursor?: unknown } | undefined;
				expect(state?.cursor).toEqual({ x: 20, y: 0 });
			});
			expect(relay.transmitted.length - sentBefore).toBe(2);
		});

		it("should keep idle peers known to each other", async () => {
			vi.useFakeTimers();
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			for (let elapsed = 0; elapsed < 120_000; elapsed += 5_000) {
				await vi.advanceTimersByTimeAsync(5_000);
				await finishPendingCrypto();
			}

			expect(
				guest.collab.getAwarenessStates().has(host.collab.localClientId),
			).toBe(true);
			expect(
				host.collab.getAwarenessStates().has(guest.collab.localClientId),
			).toBe(true);
		});

		it("should share the cursor position with other peers", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			host.collab.updateCursor(42, 99);

			await vi.waitFor(() => {
				const state = guest.collab
					.getAwarenessStates()
					.get(host.collab.localClientId) as { cursor?: unknown } | undefined;
				expect(state?.cursor).toEqual({ x: 42, y: 99 });
			});
		});
	});

	describe("switching documents", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it("should hold the document back until a deferring host begins serving", async () => {
			const host = createPeer(relay, roomKey, {
				isOwner: true,
				deferServing: true,
			});
			host.ydoc.getMap("doc").set("title", "not ready");
			const guest = createPeer(relay, roomKey, { awaitingHost: true });
			const onSynced = vi.fn(() => guest.ydoc.getMap("doc").get("title"));
			guest.collab.on("synced", onSynced);
			await relay.settle();
			expect(onSynced).not.toHaveBeenCalled();

			host.ydoc.getMap("doc").set("title", "ready");
			host.collab.beginServing();

			await vi.waitFor(() => {
				expect(onSynced).toHaveBeenCalled();
			});
			expect(onSynced.mock.results[0].value).toBe("ready");
		});

		it("should hand the new document to a guest that rejoined before the host", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "document A");
			const onHostSwitching = vi.fn();
			const guest = createPeer(relay, roomKey, { onHostSwitching });
			const onRoomClosed = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("document A");
			});

			await host.collab.announceDocumentSwitch();
			host.collab.destroy();
			await vi.waitFor(() => {
				expect(onHostSwitching).toHaveBeenCalled();
			});
			await relay.settle();
			expect(onRoomClosed).not.toHaveBeenCalled();

			guest.collab.destroy();
			const rejoined = createPeer(relay, roomKey, { awaitingHost: true });
			const onSyncTimeout = vi.fn();
			rejoined.collab.on("syncTimeout", onSyncTimeout);
			await relay.settle();

			// The host comes back holding the document, and its first edit leaves
			// before it has announced itself.
			const documentB = new Y.Doc();
			documentB.getMap("doc").set("title", "document B");
			const returned = createPeer(relay, roomKey, { isOwner: true }, documentB);
			const onSynced = vi.fn(() => rejoined.ydoc.getMap("doc").get("title"));
			rejoined.collab.on("synced", onSynced);
			returned.ydoc.getMap("doc").set("edited", true);

			await vi.waitFor(() => {
				expect(rejoined.ydoc.getMap("doc").get("title")).toBe("document B");
			});
			expect(onSynced.mock.results[0].value).toBe("document B");
			expect(onSyncTimeout).not.toHaveBeenCalled();
		});

		it("should hand the new document to a guest that rejoined after the host", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, {});
			await relay.settle();

			await host.collab.announceDocumentSwitch();
			host.collab.destroy();
			const returned = createPeer(relay, roomKey, { isOwner: true });
			returned.ydoc.getMap("doc").set("title", "document B");
			await relay.settle();

			guest.collab.destroy();
			const rejoined = createPeer(relay, roomKey, { awaitingHost: true });

			await vi.waitFor(() => {
				expect(rejoined.ydoc.getMap("doc").get("title")).toBe("document B");
			});
		});

		it("should wait longer for a host that is switching than for one never seen", async () => {
			vi.useFakeTimers();

			const rejoined = createPeer(relay, roomKey, { awaitingHost: true });
			const onSyncTimeout = vi.fn();
			rejoined.collab.on("syncTimeout", onSyncTimeout);

			await vi.advanceTimersByTimeAsync(30_000);
			expect(onSyncTimeout).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(60_000);
			expect(onSyncTimeout).toHaveBeenCalled();
		});
	});

	describe("owner actions", () => {
		it("should notify other peers when the room is closed", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			const onRoomClosed = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);

			host.collab.closeRoom();

			await vi.waitFor(() => {
				expect(onRoomClosed).toHaveBeenCalled();
			});
		});

		it("should tell a guest when the host drops without closing the room", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "sent by the host");

			const guest = createPeer(relay, roomKey, { isOwner: false });
			// The host names its connection before answering with the document, so
			// receiving the document means the guest knows whose connection to
			// watch. Waiting on a fixed number of ticks would not say that.
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("sent by the host");
			});

			const onRoomClosed = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);

			// destroy() closes the socket without sending anything, which is what
			// a crashed or backgrounded device looks like from here.
			host.collab.destroy();

			await vi.waitFor(() => {
				expect(onRoomClosed).toHaveBeenCalled();
			});
		});

		it("should not report the room closed when a guest leaves", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const staying = createPeer(relay, roomKey, { isOwner: false });
			const leaving = createPeer(relay, roomKey, { isOwner: false });
			await relay.settle();

			const onRoomClosed = vi.fn();
			const onHostRoomClosed = vi.fn();
			staying.collab.on("roomClosed", onRoomClosed);
			host.collab.on("roomClosed", onHostRoomClosed);

			leaving.collab.destroy();
			await relay.settle();

			expect(onRoomClosed).not.toHaveBeenCalled();
			expect(onHostRoomClosed).not.toHaveBeenCalled();
		});

		it("should only notify the peer that was kicked", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const kicked = createPeer(relay, roomKey, { isOwner: false });
			const bystander = createPeer(relay, roomKey, { isOwner: false });

			const onKicked = vi.fn();
			const onBystanderKicked = vi.fn();
			kicked.collab.on("kicked", onKicked);
			bystander.collab.on("kicked", onBystanderKicked);

			host.collab.kickUser(kicked.collab.localClientId);

			await vi.waitFor(() => {
				expect(onKicked).toHaveBeenCalled();
			});
			expect(onBystanderKicked).not.toHaveBeenCalled();
		});
	});

	describe("saving on the host", () => {
		it("should ask only the host to save when a guest saves", async () => {
			const onHostSaveRequested = vi.fn();
			const onGuestSaveRequested = vi.fn();
			createPeer(relay, roomKey, {
				isOwner: true,
				onSaveRequested: onHostSaveRequested,
			});
			const guest = createPeer(relay, roomKey, { isOwner: false });
			createPeer(relay, roomKey, {
				isOwner: false,
				onSaveRequested: onGuestSaveRequested,
			});
			await relay.settle();

			await guest.collab.requestHostSave();

			await vi.waitFor(() => {
				expect(onHostSaveRequested).toHaveBeenCalledTimes(1);
			});
			expect(onGuestSaveRequested).not.toHaveBeenCalled();
		});
	});
});

type Peer = {
	ydoc: Y.Doc;
	collab: E2EECollaboration;
};

/** Everything createPeer handed out, so afterEach can shut it all down. */
const livePeers: Peer[] = [];

/**
 * Encryption does not run on timers, so fake ones cannot advance it. Waiting
 * on other crypto work lets what was queued before it finish.
 */
async function finishPendingCrypto(): Promise<void> {
	for (let i = 0; i < 20; i++) {
		await crypto.subtle.digest("SHA-256", new Uint8Array(1));
	}
}

function createPeer(
	relay: InMemoryRelay,
	roomKey: CryptoKey,
	overrides: Partial<E2EECollaborationConfig>,
	ydoc = new Y.Doc(),
): Peer {
	const collab = new E2EECollaboration(
		ydoc,
		{
			roomId: "test-room",
			wsUrl: "unused",
			roomKey,
			awarenessSendIntervalMs: 300,
			...overrides,
		},
		() => relay.createSocket(),
	);

	const peer = { ydoc, collab };
	livePeers.push(peer);
	return peer;
}

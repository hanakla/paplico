import { InMemoryRelay } from "@paplico/core/testUtils";
import * as Y from "yjs";
import { RtcStarTransport } from "@/feats/canvasLink/rtc/RtcStarTransport";
import { InMemoryRtcNetwork } from "@/feats/canvasLink/rtc/testRtcPeers";
import {
	E2EECollaboration,
	type E2EECollaborationConfig,
} from "./E2EECollaboration";
import { generateRoomKey } from "./roomCrypto";

describe("E2EECollaboration", () => {
	let relay: InMemoryRelay;
	let rtcNetwork: InMemoryRtcNetwork;
	let roomKey: CryptoKey;

	beforeEach(async () => {
		relay = new InMemoryRelay();
		rtcNetwork = new InMemoryRtcNetwork();
		roomKey = await generateRoomKey();
	});

	// A peer left running keeps its sync timer alive, which then fires inside
	// whichever test comes next.
	afterEach(() => {
		vi.useRealTimers();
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

		it("should propagate a guest's edits back to the host and other guests", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guestA = createPeer(relay, roomKey, { isOwner: false });
			const guestB = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(guestA.collab.getAwarenessStates().size).toBeGreaterThanOrEqual(
					2,
				);
				expect(guestB.collab.getAwarenessStates().size).toBeGreaterThanOrEqual(
					2,
				);
			});

			guestA.ydoc.getMap("doc").set("note", "from the iPad");

			await vi.waitFor(() => {
				expect(host.ydoc.getMap("doc").get("note")).toBe("from the iPad");
				expect(guestB.ydoc.getMap("doc").get("note")).toBe("from the iPad");
			});
		});

		it("should keep applying edits after a malformed message", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });
			await vi.waitFor(() => {
				expect(guest.collab.getAwarenessStates().size).toBe(2);
			});

			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const onRejected = vi.fn();
			host.collab.on("messageRejected", onRejected);

			// A connected WebRTC peer sending an Update whose body Yjs cannot decode.
			const rogue = new RtcStarTransport({
				role: "guest",
				roomKey,
				createSocket: () => relay.createSocket(),
				createPeerConnection: rtcNetwork.createPeerConnection,
			});
			await vi.waitFor(() => {
				expect(rogue.connectedPeerCount).toBe(1);
			});
			await rogue.broadcast(new Uint8Array([0, 0xff, 0xff, 0xff]));
			rogue.destroy();

			await vi.waitFor(() => {
				expect(onRejected).toHaveBeenCalledTimes(1);
			});
			host.ydoc.getMap("doc").set("title", "after the bad message");

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe(
					"after the bad message",
				);
			});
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

		it("should keep waiting while a large document is still arriving", async () => {
			vi.useFakeTimers();
			rtcNetwork.isHoldingFrames = true;
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("image", new Uint8Array(300_000));
			const guest = createPeer(relay, roomKey, { isOwner: false });
			const onProgress = vi.fn();
			const onSyncTimeout = vi.fn();
			guest.collab.on("receiveProgress", onProgress);
			guest.collab.on("syncTimeout", onSyncTimeout);

			await deliverFramesSlowly(
				rtcNetwork,
				() => guest.ydoc.getMap("doc").get("image") !== undefined,
			);

			expect(guest.ydoc.getMap("doc").get("image")).toBeDefined();
			expect(onSyncTimeout).not.toHaveBeenCalled();
			const received = onProgress.mock.calls.flatMap(([progress]) =>
				progress ? [progress.receivedBytes] : [],
			);
			expect(received.length).toBeGreaterThan(1);
			expect(received).toEqual([...received].sort((a, b) => a - b));
			expect(onProgress.mock.calls.at(-1)?.[0]).toBeNull();
			const { totalBytes } = onProgress.mock.calls[0][0];
			expect(totalBytes).toBeGreaterThanOrEqual(300_000);
			expect(received.at(-1)).toBeLessThan(totalBytes);
		});

		it("should give up when a large document stops arriving midway", async () => {
			vi.useFakeTimers();
			rtcNetwork.isHoldingFrames = true;
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("image", new Uint8Array(300_000));
			const guest = createPeer(relay, roomKey, { isOwner: false });
			const onProgress = vi.fn();
			const onSyncTimeout = vi.fn();
			guest.collab.on("receiveProgress", onProgress);
			guest.collab.on("syncTimeout", onSyncTimeout);

			await deliverFramesSlowly(
				rtcNetwork,
				() => onProgress.mock.calls.length > 0,
			);
			await vi.advanceTimersByTimeAsync(15_000);

			expect(onSyncTimeout).toHaveBeenCalled();
		});

		it("should drop the progress when the host is lost midway", async () => {
			vi.useFakeTimers();
			rtcNetwork.isHoldingFrames = true;
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("image", new Uint8Array(300_000));
			const guest = createPeer(relay, roomKey, { isOwner: false });
			const onProgress = vi.fn();
			guest.collab.on("receiveProgress", onProgress);
			await deliverFramesSlowly(
				rtcNetwork,
				() => onProgress.mock.calls.length > 0,
			);

			host.collab.destroy();
			await deliverFramesSlowly(
				rtcNetwork,
				() => onProgress.mock.calls.at(-1)?.[0] === null,
			);

			expect(onProgress.mock.calls.at(-1)?.[0]).toBeNull();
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
		it("should say nothing more of itself while it is alone in the room", async () => {
			vi.useFakeTimers();
			const host = createPeer(relay, roomKey, { isOwner: true });
			await vi.advanceTimersByTimeAsync(0);

			host.collab.updateCursor(1, 2);
			host.collab.updateCursor(3, 4);
			await vi.advanceTimersByTimeAsync(60_000);
			vi.useRealTimers();
			await relay.settle();

			// Only the encrypted hostReady signaling announcement on connect; zero
			// cursor or document messages ever touch the relay or WebRTC while alone.
			expect(relay.transmitted.length).toBe(1);
			expect(rtcNetwork.sentFrames.length).toBe(0);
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
			const relayBefore = relay.transmitted.length;
			const rtcBefore = rtcNetwork.sentFrames.length;

			for (let x = 1; x <= 20; x++) host.collab.updateCursor(x, 0);
			await relay.settle();
			expect(relay.transmitted.length - relayBefore).toBe(0);
			expect(rtcNetwork.sentFrames.length - rtcBefore).toBe(1);

			await vi.waitFor(() => {
				const state = guest.collab
					.getAwarenessStates()
					.get(host.collab.localClientId) as { cursor?: unknown } | undefined;
				expect(state?.cursor).toEqual({ x: 20, y: 0 });
			});
			expect(relay.transmitted.length - relayBefore).toBe(0);
			expect(rtcNetwork.sentFrames.length - rtcBefore).toBe(2);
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
			await relay.settle();

			const onRoomClosed = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);

			await host.collab.closeRoom();
			host.collab.destroy();

			await vi.waitFor(() => {
				expect(onRoomClosed).toHaveBeenCalledTimes(1);
			});
		});

		it("should tell a guest when the host drops without closing the room after the grace period", async () => {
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
			const onStatus = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);
			guest.collab.on("status", onStatus);

			vi.useFakeTimers();
			// destroy() closes the socket without sending anything, which is what
			// a crashed or backgrounded device looks like from here.
			host.collab.destroy();
			await vi.advanceTimersByTimeAsync(0);

			expect(onStatus).toHaveBeenCalledWith("disconnected");
			expect(onRoomClosed).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(15_000);
			expect(onRoomClosed).toHaveBeenCalledTimes(1);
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

		it("should ignore host-only control messages sent by a rogue guest", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });
			await vi.waitFor(() => {
				expect(guest.collab.getAwarenessStates().size).toBe(2);
			});

			const onHostRoomClosed = vi.fn();
			const onHostKicked = vi.fn();
			host.collab.on("roomClosed", onHostRoomClosed);
			host.collab.on("kicked", onHostKicked);

			const rogue = new RtcStarTransport({
				role: "guest",
				roomKey,
				createSocket: () => relay.createSocket(),
				createPeerConnection: rtcNetwork.createPeerConnection,
			});
			await vi.waitFor(() => {
				expect(rogue.connectedPeerCount).toBe(1);
			});

			// Send RoomClosed (3), HostSwitching (6), and Kick targeting host (4)
			const kickHost = new Uint8Array(5);
			kickHost[0] = 4;
			new DataView(kickHost.buffer).setUint32(1, host.collab.localClientId);
			await rogue.broadcast(new Uint8Array([3]));
			await rogue.broadcast(new Uint8Array([6]));
			await rogue.broadcast(kickHost);
			rogue.destroy();

			host.ydoc.getMap("doc").set("stillAlive", "yes");
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("stillAlive")).toBe("yes");
			});
			expect(onHostRoomClosed).not.toHaveBeenCalled();
			expect(onHostKicked).not.toHaveBeenCalled();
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

	describe("reconnection", () => {
		it("should sync both sides' offline edits and report connected once without re-emitting synced", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("initial", "v1");
			const guest = createPeer(relay, roomKey, { isOwner: false });

			const onSynced = vi.fn();
			const onStatus = vi.fn();
			guest.collab.on("synced", onSynced);
			guest.collab.on("status", onStatus);

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("initial")).toBe("v1");
			});
			expect(onSynced).toHaveBeenCalledTimes(1);
			expect(onStatus).not.toHaveBeenCalled();

			guest.collab.simulateDisconnect();
			await relay.settle();
			expect(onStatus).toHaveBeenCalledWith("disconnected");

			// Both sides edit while the guest is offline.
			host.ydoc.getMap("doc").set("fromHost", "while guest offline");
			guest.ydoc.getMap("doc").set("fromGuest", "while guest offline");
			await relay.settle();
			expect(host.ydoc.getMap("doc").get("fromGuest")).toBeUndefined();
			expect(guest.ydoc.getMap("doc").get("fromHost")).toBeUndefined();

			guest.collab.reconnect();

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("fromHost")).toBe(
					"while guest offline",
				);
				expect(host.ydoc.getMap("doc").get("fromGuest")).toBe(
					"while guest offline",
				);
			});

			expect(onStatus).toHaveBeenCalledWith("connected");
			expect(onSynced).toHaveBeenCalledTimes(1);
		});

		it("should time out and never report connected when the guest reconnects to an empty relay", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "before drop");
			const guest = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("before drop");
			});

			const onStatus = vi.fn();
			const onSyncTimeout = vi.fn();
			guest.collab.on("status", onStatus);
			guest.collab.on("syncTimeout", onSyncTimeout);

			// Guest drops first, then host leaves while the guest is away.
			guest.collab.simulateDisconnect();
			await relay.settle();
			host.collab.destroy();
			await relay.settle();

			vi.useFakeTimers();
			guest.collab.reconnect();
			await vi.advanceTimersByTimeAsync(15_000);

			expect(onStatus).not.toHaveBeenCalledWith("connected");
			expect(onSyncTimeout).toHaveBeenCalledTimes(1);
		});

		it("should keep the session and sync both ways when the host drops briefly and returns", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "initial");
			const guest = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("initial");
			});

			const onRoomClosed = vi.fn();
			const onStatus = vi.fn();
			const onSynced = vi.fn();
			guest.collab.on("roomClosed", onRoomClosed);
			guest.collab.on("status", onStatus);
			guest.collab.on("synced", onSynced);

			// Host drops briefly without closing the room.
			host.collab.simulateDisconnect();
			await relay.settle();
			expect(onStatus).toHaveBeenCalledWith("disconnected");
			expect(onRoomClosed).not.toHaveBeenCalled();

			// Both sides edit during the blip.
			host.ydoc.getMap("doc").set("hostEdit", "during blip");
			guest.ydoc.getMap("doc").set("guestEdit", "during blip");
			await relay.settle();

			// Host reconnects within the grace period.
			host.collab.reconnect();

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("hostEdit")).toBe("during blip");
				expect(host.ydoc.getMap("doc").get("guestEdit")).toBe("during blip");
			});

			expect(onRoomClosed).not.toHaveBeenCalled();
			expect(onStatus).toHaveBeenCalledWith("connected");
			expect(onSynced).not.toHaveBeenCalled();
		});

		it("should still time out when manual reconnect fails while offline", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "initial");

			let failReconnect = false;
			let statusHandler:
				| ((status: "connected" | "disconnected") => void)
				| null = null;
			const baseSocket = relay.createSocket();
			const flakySocket = {
				...baseSocket,
				onStatusChange: (
					handler: (status: "connected" | "disconnected") => void,
				) => {
					statusHandler = handler;
					baseSocket.onStatusChange(handler);
				},
				reconnect: () => {
					if (failReconnect) {
						statusHandler?.("disconnected");
						return;
					}
					baseSocket.reconnect();
				},
			};

			const ydoc = new Y.Doc();
			const collab = new E2EECollaboration(
				ydoc,
				{
					roomId: "test-room",
					wsUrl: "unused",
					roomKey,
					awarenessSendIntervalMs: 300,
					isOwner: false,
					createPeerConnection: rtcNetwork.createPeerConnection,
				},
				() => flakySocket,
			);
			livePeers.push({ ydoc, collab });

			await vi.waitFor(() => {
				expect(ydoc.getMap("doc").get("title")).toBe("initial");
			});

			const onSyncTimeout = vi.fn();
			collab.on("syncTimeout", onSyncTimeout);

			failReconnect = true;
			collab.simulateDisconnect();
			await relay.settle();

			vi.useFakeTimers();
			collab.reconnect();
			await vi.advanceTimersByTimeAsync(15_000);

			expect(onSyncTimeout).toHaveBeenCalledTimes(1);
		});

		it("should not mark a joining guest synced on another guest's state response", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "full document");
			const caughtUp = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(caughtUp.ydoc.getMap("doc").get("title")).toBe("full document");
			});

			// A fresh guest joins while the caught-up guest reconnects at the
			// same time; each guest must only complete sync on its own response.
			caughtUp.collab.simulateDisconnect();
			await relay.settle();

			const newcomer = createPeer(relay, roomKey, { isOwner: false });
			const onNewcomerSynced = vi.fn(() =>
				newcomer.ydoc.getMap("doc").get("title"),
			);
			newcomer.collab.on("synced", onNewcomerSynced);

			caughtUp.collab.reconnect();

			await vi.waitFor(() => {
				expect(onNewcomerSynced).toHaveBeenCalledTimes(1);
			});
			expect(onNewcomerSynced.mock.results[0].value).toBe("full document");
		});

		it("should reject a malformed StateRequest without breaking subsequent syncs", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "still servable");
			await relay.settle();

			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const onRejected = vi.fn();
			host.collab.on("messageRejected", onRejected);

			// Kind 2 = StateRequest, followed by a 4-byte clientId and truncated state vector.
			const rogue = new RtcStarTransport({
				role: "guest",
				roomKey,
				createSocket: () => relay.createSocket(),
				createPeerConnection: rtcNetwork.createPeerConnection,
			});
			await vi.waitFor(() => {
				expect(rogue.connectedPeerCount).toBe(1);
			});
			await rogue.broadcast(new Uint8Array([2, 0, 0, 0, 1, 0xff, 0xff, 0xff]));
			rogue.destroy();

			await vi.waitFor(() => {
				expect(onRejected).toHaveBeenCalledTimes(1);
			});

			const guest = createPeer(relay, roomKey, { isOwner: false });
			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("still servable");
			});
			errorSpy.mockRestore();
		});

		it("should not push local edits from a readonly guest back to the host on reconnect", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			host.ydoc.getMap("doc").set("title", "host doc");
			const guest = createPeer(relay, roomKey, {
				isOwner: false,
				roomReadonly: true,
			});

			await vi.waitFor(() => {
				expect(guest.ydoc.getMap("doc").get("title")).toBe("host doc");
			});

			guest.collab.simulateDisconnect();
			await relay.settle();

			guest.ydoc.getMap("doc").set("unauthorized", "should stay local");
			await relay.settle();
			guest.collab.reconnect();
			await relay.settle();

			expect(host.ydoc.getMap("doc").get("unauthorized")).toBeUndefined();
		});

		it("should reject updates sent directly by a rogue guest when roomReadonly is true on the host", async () => {
			const host = createPeer(relay, roomKey, {
				isOwner: true,
				roomReadonly: true,
			});
			host.ydoc.getMap("doc").set("title", "protected");

			const rogue = new RtcStarTransport({
				role: "guest",
				roomKey,
				createSocket: () => relay.createSocket(),
				createPeerConnection: rtcNetwork.createPeerConnection,
			});
			await vi.waitFor(() => {
				expect(rogue.connectedPeerCount).toBe(1);
			});

			const forgedDoc = new Y.Doc();
			forgedDoc.getMap("doc").set("title", "forged");
			const forgedUpdate = Y.encodeStateAsUpdate(forgedDoc);
			const packet = new Uint8Array(1 + forgedUpdate.length);
			packet[0] = 0; // Update
			packet.set(forgedUpdate, 1);
			await rogue.broadcast(packet);
			rogue.destroy();

			await relay.settle();
			expect(host.ydoc.getMap("doc").get("title")).toBe("protected");
		});
	});

	describe("transient messages", () => {
		it("should relay encrypted transient messages from a guest through the host to other guests", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guestA = createPeer(relay, roomKey, { isOwner: false });
			const guestB = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(guestA.collab.getAwarenessStates().size).toBe(3);
				expect(guestB.collab.getAwarenessStates().size).toBe(3);
			});

			const hostReceived: Array<{ clientId: number; payload: Uint8Array }> = [];
			const guestBReceived: Array<{ clientId: number; payload: Uint8Array }> =
				[];
			host.collab.on("transientMessage", (msg) => hostReceived.push(msg));
			guestB.collab.on("transientMessage", (msg) => guestBReceived.push(msg));

			const payload = new Uint8Array([1, 2, 3, 4]);
			guestA.collab.sendTransientMessage(payload);

			await vi.waitFor(() => {
				expect(hostReceived).toHaveLength(1);
				expect(guestBReceived).toHaveLength(1);
			});
			expect(hostReceived[0].clientId).toBe(guestA.collab.localClientId);
			expect(Array.from(hostReceived[0].payload)).toEqual([1, 2, 3, 4]);
			expect(guestBReceived[0].clientId).toBe(guestA.collab.localClientId);
			expect(Array.from(guestBReceived[0].payload)).toEqual([1, 2, 3, 4]);
		});

		it("should drop transient messages when roomReadonly is true", async () => {
			const host = createPeer(relay, roomKey, {
				isOwner: true,
				roomReadonly: true,
			});
			const guest = createPeer(relay, roomKey, {
				isOwner: false,
				roomReadonly: true,
			});

			await vi.waitFor(() => {
				expect(guest.collab.getAwarenessStates().size).toBe(2);
			});

			const hostReceived = vi.fn();
			host.collab.on("transientMessage", hostReceived);
			guest.collab.sendTransientMessage(new Uint8Array([9, 9]));
			await finishPendingCrypto();
			await relay.settle();

			expect(hostReceived).not.toHaveBeenCalled();
		});

		it("should drop transient messages from an unannounced peer spoofing another clientId", async () => {
			const host = createPeer(relay, roomKey, { isOwner: true });
			const guest = createPeer(relay, roomKey, { isOwner: false });

			await vi.waitFor(() => {
				expect(host.collab.getAwarenessStates().size).toBe(2);
			});

			const hostReceived = vi.fn();
			host.collab.on("transientMessage", hostReceived);

			const rogue = new RtcStarTransport({
				role: "guest",
				roomKey,
				createSocket: () => relay.createSocket(),
				createPeerConnection: rtcNetwork.createPeerConnection,
			});
			await vi.waitFor(() => {
				expect(rogue.connectedPeerCount).toBe(1);
			});

			// Kind 10 = RtcMessage.Transient, spoofing guest.collab.localClientId without announcing awareness
			const packet = new Uint8Array(1 + 4 + 2);
			packet[0] = 10;
			new DataView(packet.buffer, 1, 4).setUint32(
				0,
				guest.collab.localClientId,
			);
			packet.set([7, 8], 5);
			await rogue.broadcast(packet);
			rogue.destroy();

			await finishPendingCrypto();
			await relay.settle();

			expect(hostReceived).not.toHaveBeenCalled();
		});
	});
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
				createPeerConnection: rtcNetwork.createPeerConnection,
				...overrides,
			},
			() => relay.createSocket(),
		);

		const peer = { ydoc, collab };
		livePeers.push(peer);
		return peer;
	}
});

type Peer = {
	ydoc: Y.Doc;
	collab: E2EECollaboration;
};

/** Everything createPeer handed out, so afterEach can shut it all down. */
const livePeers: Peer[] = [];

/** Lets one held frame through every two seconds until `isDone`. */
async function deliverFramesSlowly(
	network: InMemoryRtcNetwork,
	isDone: () => boolean,
): Promise<void> {
	for (let i = 0; i < 60 && !isDone(); i++) {
		await vi.advanceTimersByTimeAsync(2_000);
		await finishPendingCrypto();
		network.deliverNextFrame();
		await finishPendingCrypto();
	}
}

/**
 * Encryption does not run on timers, so fake ones cannot advance it. Waiting
 * on other crypto work lets what was queued before it finish.
 */
async function finishPendingCrypto(): Promise<void> {
	for (let i = 0; i < 20; i++) {
		await crypto.subtle.digest("SHA-256", new Uint8Array(1));
	}
}

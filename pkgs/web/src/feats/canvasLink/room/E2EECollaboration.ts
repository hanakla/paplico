/**
 * E2EECollaboration - end-to-end encrypted collaboration over a dumb relay
 *
 * Every byte that leaves this class is encrypted with the room key, so the
 * relay can only forward opaque payloads between participants. That also means
 * the relay cannot merge document state: it holds nothing, and a joining peer
 * has to ask the peers already in the room for the current document.
 *
 * A consequence worth stating plainly: a peer that holds the document must stay
 * online. When the last such peer leaves, the session is gone.
 */

import {
	CollaborationBase,
	type CollaborationConfig,
	createPartyRelaySocket,
	type RelaySocket,
	USER_COLORS,
} from "@paplico/core/collaboration";
import {
	Awareness,
	applyAwarenessUpdate,
	encodeAwarenessUpdate,
	removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { decryptMessage, encryptMessage } from "./roomCrypto";

/**
 * The room key is never sent to the relay. It travels in the invite URL
 * fragment and stays on the participating devices.
 */
export type E2EECollaborationConfig = CollaborationConfig & {
	roomKey: CryptoKey;
	/**
	 * Joining a room whose host left to come back with another document. The
	 * wait for the document lasts longer, since the host may still be away.
	 */
	awaitingHost?: boolean;
	/**
	 * The host is about to leave and come back to this room with another
	 * document. What this peer holds is the old one, so it has to rejoin.
	 */
	onHostSwitching?: () => void;
	/** A guest asked the host to save the document to its file. */
	onSaveRequested?: () => void;
	/**
	 * For a host whose document is not ready to hand out when it connects.
	 * Requests for the document go unanswered until `beginServing` is called.
	 */
	deferServing?: boolean;
	/**
	 * The shortest time between two sends of this peer's awareness. A pointer
	 * reports far more positions than a peer can make use of, and every message
	 * wakes the relay.
	 */
	awarenessSendIntervalMs: number;
};

/**
 * Message kinds carried *inside* the encrypted payload. The relay never sees
 * these — it cannot tell a cursor move from a document edit.
 */
const RelayMessage = {
	Update: 0,
	Awareness: 1,
	StateRequest: 2,
	RoomClosed: 3,
	Kick: 4,
	/** The host naming its relay connection, so peers can notice it leaving. */
	HostConnection: 5,
	/** The host is leaving to come back with another document. */
	HostSwitching: 6,
	/** The host connected, which a peer still waiting for the document acts on. */
	HostArrived: 7,
	/** The host's targeted state sync answer (host state vector + missing update). */
	StateResponse: 8,
	/** A guest asking the host to save the document to its file. */
	SaveRequest: 9,
} as const;

/**
 * How long a joining peer waits for the host to hand over the document. The
 * relay reports neither who is present nor that nobody is, so waiting is the
 * only way to find out, and without a limit the wait never ends.
 */
const SYNC_TIMEOUT_MS = 15_000;

/**
 * How long a peer waits for a host that left to switch documents. Reading a
 * large file takes the host longer than answering a request does.
 */
const HOST_SWITCH_TIMEOUT_MS = 60_000;

/**
 * How long a guest waits for a host whose relay socket dropped without closing
 * the room. Covers brief network blips while still ending the session when the
 * host actually went away.
 */
const HOST_RECONNECT_GRACE_MS = 15_000;

/** Length of an empty Yjs v1 update (`[0, 0]`: zero structs, zero deletes). */
const EMPTY_YJS_UPDATE_BYTES = 2;

export class E2EECollaboration extends CollaborationBase {
	public readonly awareness: Awareness;
	public readonly isOwner: boolean;
	public readonly isReadonly: boolean;

	private ydoc: Y.Doc;
	private roomKey: CryptoKey;
	private socket: RelaySocket;
	private userId: string;
	/** Marks locally applied remote changes so they are not echoed back. */
	private readonly remoteOrigin = Symbol("e2ee-remote");
	private destroyed = false;
	private synced = false;
	private hasSyncedOnce = false;
	/** A manual reconnect is in progress; keep its sync timeout across socket retries. */
	private reconnecting = false;
	private connectionStatus: "connecting" | "connected" | "disconnected" =
		"connecting";
	private syncTimer: ReturnType<typeof setTimeout> | null = null;
	private hostReconnectTimer: ReturnType<typeof setTimeout> | null = null;
	/** Relay connection the host is on, learned from the host itself. */
	private hostConnectionId: string | null = null;
	private readonly awaitingHost: boolean;
	private readonly onHostSwitching: (() => void) | undefined;
	private readonly onSaveRequested: (() => void) | undefined;
	/** The host said it is switching documents, so its leaving ends nothing. */
	private hostSwitching = false;
	/** Whether this host hands the document to the peers that ask for it. */
	private serving: boolean;
	/** Serializes decryption so messages are acted on in arrival order. */
	private receiveChain: Promise<void> = Promise.resolve();
	/** Clients whose awareness changed while the send interval was running. */
	private readonly awarenessSendIntervalMs: number;
	private readonly pendingAwareness = new Set<number>();
	private awarenessTimer: ReturnType<typeof setTimeout> | null = null;

	public constructor(
		ydoc: Y.Doc,
		config: E2EECollaborationConfig,
		createSocket: (config: E2EECollaborationConfig) => RelaySocket = (
			config,
		) => {
			if (!config.relayHost) {
				throw new Error("E2EECollaboration requires a relay host");
			}
			return createPartyRelaySocket(config.roomId, config.relayHost);
		},
	) {
		super();

		this.ydoc = ydoc;
		this.roomKey = config.roomKey;
		this.awaitingHost = config.awaitingHost ?? false;
		this.onHostSwitching = config.onHostSwitching;
		this.onSaveRequested = config.onSaveRequested;
		this.serving = !config.deferServing;
		this.awarenessSendIntervalMs = config.awarenessSendIntervalMs;

		const color =
			config.user?.color ??
			USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
		this.userId = `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
		const name = config.user?.name || `User ${this.userId.slice(-5)}`;

		this.isOwner = config.isOwner ?? false;
		// Owner is never readonly; non-owner inherits the room-level flag. The
		// relay cannot enforce this, so it is an agreement between clients.
		this.isReadonly = !this.isOwner && (config.roomReadonly ?? false);

		this.awareness = new Awareness(ydoc);
		this.awareness.setLocalStateField("user", {
			name,
			color,
			id: this.userId,
		});
		this.awareness.setLocalStateField("readonly", this.isReadonly);

		this.ydoc.on("update", this.handleLocalUpdate);
		this.awareness.on("update", this.handleLocalAwarenessUpdate);

		this.socket = createSocket(config);
		this.socket.onMessage(this.handleRelayMessage);
		this.socket.onPeerLeft(this.handlePeerLeft);
		this.socket.onStatusChange(this.handleStatusChange);
	}

	// --- Awareness / Cursor ---

	public get localClientId(): number {
		return this.awareness.clientID;
	}

	public updateCursor(x: number, y: number): void {
		this.awareness.setLocalStateField("cursor", { x, y });
	}

	public clearCursor(): void {
		this.awareness.setLocalStateField("cursor", null);
	}

	public getAwarenessStates(): Map<number, unknown> {
		return this.awareness.getStates();
	}

	// --- Owner actions ---

	/**
	 * Asks the target peer to leave. The relay holds no authority here, so this
	 * is a request the peer's client honours rather than an enforced eviction.
	 */
	public kickUser(clientId: number): void {
		const body = new Uint8Array(4);
		new DataView(body.buffer).setUint32(0, clientId);
		void this.sendEncrypted(RelayMessage.Kick, body);
	}

	/**
	 * Tells the other peers the session is over. Resolves once sent so callers
	 * can close the transport right after without dropping the notice.
	 */
	public closeRoom(): Promise<void> {
		return this.sendEncrypted(RelayMessage.RoomClosed, new Uint8Array(0));
	}

	/**
	 * Tells the other peers this host is leaving to come back with another
	 * document. Resolves once it is sent, so the host can leave right after.
	 */
	public announceDocumentSwitch(): Promise<void> {
		return this.sendEncrypted(RelayMessage.HostSwitching, new Uint8Array(0));
	}

	/**
	 * Starts handing the document out, for a host created with `deferServing`.
	 * The peers that asked before this are told to ask again.
	 */
	public beginServing(): void {
		this.serving = true;
		void this.sendEncrypted(RelayMessage.HostArrived, new Uint8Array(0));
	}

	// --- Guest actions ---

	/**
	 * Asks the host to save the document to its file. The document a guest
	 * holds came from the host, and the file it was opened from is there.
	 */
	public requestHostSave(): Promise<void> {
		return this.sendEncrypted(RelayMessage.SaveRequest, new Uint8Array(0));
	}

	// --- Lifecycle ---

	public disconnect(): void {
		this.reconnecting = false;
		this.resetDisconnected({ clearSyncTimer: true });
		removeAwarenessStates(this.awareness, [this.awareness.clientID], "local");
		this.socket.close();
	}

	public reconnect(): void {
		// The relay kept no state, so reconnecting re-runs the join handshake and
		// reconciles the document with the host.
		this.clearHostReconnectTimeout();
		if (!this.isOwner) {
			this.synced = false;
			this.reconnecting = true;
			// Start the timeout now and keep it across socket close events so
			// retrying while offline fails instead of hanging indefinitely.
			if (this.syncTimer == null) this.startSyncTimeout(SYNC_TIMEOUT_MS);
		}
		this.socket.reconnect();
	}

	public simulateDisconnect(): void {
		this.reconnecting = false;
		this.resetDisconnected({ clearSyncTimer: true });
		this.socket.close();
	}

	public destroy(): void {
		if (this.destroyed) return;

		this.destroyed = true;
		this.reconnecting = false;
		this.clearSyncTimeout();
		this.clearHostReconnectTimeout();
		if (this.awarenessTimer !== null) clearTimeout(this.awarenessTimer);
		this.offAll();
		this.ydoc.off("update", this.handleLocalUpdate);
		this.awareness.off("update", this.handleLocalAwarenessUpdate);
		this.awareness.destroy();
		this.socket.close();
	}

	// --- Protocol ---

	private handleStatusChange = (status: "connected" | "disconnected"): void => {
		if (this.destroyed) return;

		if (status !== "connected") {
			this.resetDisconnected({ clearSyncTimer: !this.reconnecting });
			return;
		}

		if (this.isOwner) {
			// The host already holds the document, so there is nothing to wait for.
			this.connectionStatus = "connected";
			this.emit("status", "connected");
			this.markSynced();
			void this.announceHostConnection();
			if (this.serving) {
				void this.sendEncrypted(RelayMessage.HostArrived, new Uint8Array(0));
			}
		} else {
			// Wait for the host to answer before reporting connected: reaching
			// the relay alone does not mean the host is still there.
			this.synced = false;
			this.requestState(
				this.awaitingHost && !this.hasSyncedOnce
					? HOST_SWITCH_TIMEOUT_MS
					: SYNC_TIMEOUT_MS,
			);
		}

		this.broadcastAwareness([this.awareness.clientID]);
	};

	private handleLocalUpdate = (update: Uint8Array, origin: unknown): void => {
		if (origin === this.remoteOrigin || this.isReadonly) return;
		void this.sendEncrypted(RelayMessage.Update, update);
	};

	private handleLocalAwarenessUpdate = (
		changes: { added: number[]; updated: number[]; removed: number[] },
		origin: unknown,
	): void => {
		if (origin === this.remoteOrigin) {
			// A peer that just arrived knows nobody, and this peer says nothing
			// of itself while it believes it is alone, so it introduces itself.
			if (changes.added.length > 0) {
				this.broadcastAwareness([this.awareness.clientID]);
			}
			return;
		}

		// Nobody is there to read it, and each message wakes the relay.
		if (!this.hasPeers()) return;

		this.queueAwareness([
			...changes.added,
			...changes.updated,
			...changes.removed,
		]);
	};

	/**
	 * Sends at once when nothing was sent within the interval. Otherwise the
	 * changes wait and go out together, as they stand when the interval ends.
	 */
	private queueAwareness(clients: number[]): void {
		for (const clientId of clients) this.pendingAwareness.add(clientId);
		if (this.awarenessTimer !== null) return;

		this.broadcastAwareness([...this.pendingAwareness]);
		this.pendingAwareness.clear();
		this.awarenessTimer = setTimeout(() => {
			this.awarenessTimer = null;
			if (this.pendingAwareness.size > 0) this.queueAwareness([]);
		}, this.awarenessSendIntervalMs);
	}

	private hasPeers(): boolean {
		return this.awareness
			.getStates()
			.keys()
			.some((clientId) => clientId !== this.awareness.clientID);
	}

	private broadcastAwareness(clients: number[]): void {
		if (clients.length === 0) return;
		void this.sendEncrypted(
			RelayMessage.Awareness,
			encodeAwarenessUpdate(this.awareness, clients),
		);
	}

	/**
	 * Decryption is asynchronous, so handling arrivals as they come would let a
	 * short message overtake a long one. Yjs updates survive that, but the
	 * control messages around them do not: a host naming its connection after
	 * the document it came with would be read the wrong way round.
	 */
	private handleRelayMessage = (data: Uint8Array): void => {
		// One message that fails to apply must not reject the chain, or every
		// message after it would be skipped.
		this.receiveChain = this.receiveChain
			.then(() => this.receive(data))
			.catch((error) => {
				console.error("Failed to apply an E2EE relay message:", error);
				this.emit("messageRejected", { cause: error });
			});
	};

	/**
	 * A departure the relay reports is only worth acting on when it is the
	 * host's: peers hold the document but do not serve it, so losing the host
	 * is what ends the session. A host that closed the room deliberately has
	 * already said so, and this arrives afterwards with nothing left to end.
	 */
	private handlePeerLeft = (connectionId: string): void => {
		// Queued behind the messages still being decrypted, so what the host
		// said before it left is known by the time its leaving is judged.
		this.receiveChain = this.receiveChain.then(() => {
			if (this.destroyed) return;
			if (connectionId !== this.hostConnectionId) return;

			this.hostConnectionId = null;
			if (this.hostSwitching) return;
			this.waitForHostReconnect();
		});
	};

	/**
	 * The newcomer joined after the host first announced itself, so it is told
	 * again — without that it could not tell the host leaving from any other
	 * peer leaving. Naming the connection goes first and is awaited, so the
	 * newcomer knows who answered before the answer itself arrives.
	 *
	 * The response carries the target client id, this host's state vector, and
	 * the update the requester is missing in a single message so concurrent
	 * guests cannot mistake another guest's delta for their own snapshot.
	 */
	private async answerStateRequest(body: Uint8Array): Promise<void> {
		if (body.length < 4) {
			throw new Error("Malformed StateRequest payload");
		}
		const targetClientId = new DataView(body.buffer, body.byteOffset).getUint32(
			0,
		);
		const guestStateVector = body.subarray(4);
		// Compute the delta before sending anything so a malformed state vector
		// rejects cleanly inside receiveChain instead of leaving partial frames.
		const update =
			guestStateVector.length > 0
				? Y.encodeStateAsUpdate(this.ydoc, guestStateVector)
				: Y.encodeStateAsUpdate(this.ydoc);
		const hostStateVector = Y.encodeStateVector(this.ydoc);

		const response = new Uint8Array(8 + hostStateVector.length + update.length);
		const view = new DataView(response.buffer);
		view.setUint32(0, targetClientId);
		view.setUint32(4, hostStateVector.length);
		response.set(hostStateVector, 8);
		response.set(update, 8 + hostStateVector.length);

		await this.announceHostConnection();
		await this.sendEncrypted(RelayMessage.StateResponse, response);
	}

	private announceHostConnection(): Promise<void> {
		return this.sendEncrypted(
			RelayMessage.HostConnection,
			new TextEncoder().encode(this.socket.id),
		);
	}

	private async receive(data: Uint8Array): Promise<void> {
		const plaintext = await decryptMessage(this.roomKey, data);
		// A payload we cannot decrypt is not ours to act on. The relay is open, so
		// dropping it silently is the expected outcome, not an error.
		if (!plaintext || plaintext.length < 1) return;
		if (this.destroyed) return;

		const kind = plaintext[0];
		const body = plaintext.subarray(1);

		switch (kind) {
			case RelayMessage.Update:
				Y.applyUpdate(this.ydoc, body, this.remoteOrigin);
				break;

			case RelayMessage.Awareness:
				applyAwarenessUpdate(this.awareness, body, this.remoteOrigin);
				break;

			case RelayMessage.StateRequest:
				// Only the host answers. Every peer answering meant one full
				// snapshot per participant on the wire, and the document can run to
				// megabytes once images are embedded in it.
				//
				// The cost is that a session outlives its host only as far as the
				// peers already in it: once the host is gone nobody hands the
				// document to a newcomer, and the request times out.
				if (this.isOwner && this.serving) await this.answerStateRequest(body);
				this.broadcastAwareness([this.awareness.clientID]);
				break;

			case RelayMessage.HostConnection:
				this.hostConnectionId = new TextDecoder().decode(body);
				this.clearHostReconnectTimeout();
				break;

			case RelayMessage.RoomClosed:
				this.reconnecting = false;
				this.clearSyncTimeout();
				this.clearHostReconnectTimeout();
				this.emit("roomClosed");
				break;

			case RelayMessage.HostSwitching:
				this.clearHostReconnectTimeout();
				this.hostSwitching = true;
				this.onHostSwitching?.();
				break;

			case RelayMessage.StateResponse: {
				if (this.isOwner || body.length < 8) return;
				const view = new DataView(body.buffer, body.byteOffset);
				const targetClientId = view.getUint32(0);
				if (targetClientId !== this.awareness.clientID) return;

				const hostStateVectorLength = view.getUint32(4);
				if (8 + hostStateVectorLength > body.length) {
					throw new Error("Malformed StateResponse payload");
				}
				const hostStateVector = body.subarray(8, 8 + hostStateVectorLength);
				const update = body.subarray(8 + hostStateVectorLength);

				// Compute what the host is missing before applying the host's
				// update and before marking synced, so malformed vectors reject
				// without advancing handshake state.
				const missing =
					!this.isReadonly && hostStateVector.length > 0
						? Y.encodeStateAsUpdate(this.ydoc, hostStateVector)
						: null;
				Y.applyUpdate(this.ydoc, update, this.remoteOrigin);
				if (missing && missing.length > EMPTY_YJS_UPDATE_BYTES) {
					void this.sendEncrypted(RelayMessage.Update, missing);
				}
				this.markSynced();
				break;
			}

			case RelayMessage.HostArrived:
				this.clearHostReconnectTimeout();
				// A request sent while the host was away reached nobody.
				if (!this.isOwner && !this.synced) {
					this.requestState(SYNC_TIMEOUT_MS);
				}
				break;

			case RelayMessage.SaveRequest:
				if (this.isOwner) this.onSaveRequested?.();
				break;

			case RelayMessage.Kick:
				if (body.length < 4) return;
				if (
					new DataView(body.buffer, body.byteOffset).getUint32(0) ===
					this.awareness.clientID
				) {
					this.emit("kicked");
				}
				break;
		}
	}

	private markSynced(): void {
		this.reconnecting = false;
		this.clearSyncTimeout();
		this.clearHostReconnectTimeout();
		if (this.synced) return;
		this.synced = true;

		if (!this.hasSyncedOnce) {
			this.hasSyncedOnce = true;
			this.connectionStatus = "connected";
			this.emit("synced", true);
			return;
		}

		// Reconnection after an earlier sync: report connected once the host
		// has actually responded, without re-firing the initial synced event.
		if (!this.isOwner) {
			this.connectionStatus = "connected";
			this.emit("status", "connected");
		}
	}

	private resetDisconnected({
		clearSyncTimer,
	}: {
		clearSyncTimer: boolean;
	}): void {
		if (clearSyncTimer) this.clearSyncTimeout();
		this.clearHostReconnectTimeout();
		if (!this.isOwner) this.synced = false;
		if (this.connectionStatus === "disconnected") return;
		this.connectionStatus = "disconnected";
		this.emit("status", "disconnected");
	}

	private requestState(timeoutMs: number): void {
		const stateVector = Y.encodeStateVector(this.ydoc);
		const body = new Uint8Array(4 + stateVector.length);
		new DataView(body.buffer).setUint32(0, this.awareness.clientID);
		body.set(stateVector, 4);
		void this.sendEncrypted(RelayMessage.StateRequest, body);
		this.startSyncTimeout(timeoutMs);
	}

	private waitForHostReconnect(): void {
		this.resetDisconnected({ clearSyncTimer: !this.reconnecting });
		this.hostReconnectTimer = setTimeout(() => {
			this.hostReconnectTimer = null;
			if (this.destroyed || this.synced) return;
			this.emit("roomClosed");
		}, HOST_RECONNECT_GRACE_MS);
	}

	private startSyncTimeout(timeoutMs: number): void {
		this.clearSyncTimeout();
		this.syncTimer = setTimeout(() => {
			this.syncTimer = null;
			this.reconnecting = false;
			if (this.synced || this.destroyed) return;
			this.emit("syncTimeout");
		}, timeoutMs);
	}

	private clearSyncTimeout(): void {
		if (this.syncTimer == null) return;
		clearTimeout(this.syncTimer);
		this.syncTimer = null;
	}

	private clearHostReconnectTimeout(): void {
		if (this.hostReconnectTimer == null) return;
		clearTimeout(this.hostReconnectTimer);
		this.hostReconnectTimer = null;
	}

	private async sendEncrypted(
		kind: (typeof RelayMessage)[keyof typeof RelayMessage],
		body: Uint8Array,
	): Promise<void> {
		if (this.destroyed) return;

		const plaintext = new Uint8Array(1 + body.length);
		plaintext[0] = kind;
		plaintext.set(body, 1);

		this.socket.send(await encryptMessage(this.roomKey, plaintext));
	}
}

/**
 * E2EECollaboration - end-to-end encrypted collaboration over WebRTC DataChannels
 *
 * The relay only carries AES-GCM-encrypted WebRTC offers, answers, and host
 * arrival signals during connection setup; once a guest's DataChannel opens, it
 * closes its relay socket and every Yjs update, snapshot, and awareness frame
 * travels directly between peers (or via TURN when NAT blocks direct routes) in
 * a host-centered star topology.
 *
 * A consequence worth stating plainly: the host that holds the document must
 * stay online. When it leaves, the session is gone.
 */

import {
	CollaborationBase,
	type CollaborationConfig,
	createPartyRelaySocket,
	MAX_TRANSIENT_MESSAGE_BYTES,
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
import type { ReceiveProgress } from "@/feats/canvasLink/rtc/framing";
import {
	type PeerConnectionLike,
	RtcStarTransport,
} from "@/feats/canvasLink/rtc/RtcStarTransport";

/**
 * The room key is never sent to the relay. It travels in the invite URL
 * fragment (or ECDH-wrapped through the account lobby) and encrypts WebRTC
 * signaling so only key holders can establish a DataChannel.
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
	 * reports far more positions than a peer can make use of.
	 */
	awarenessSendIntervalMs: number;
	getIceServers?: () => Promise<RTCIceServer[]>;
	createPeerConnection?: (config: RTCConfiguration) => PeerConnectionLike;
};

type RemoteAwarenessOrigin = {
	readonly kind: "e2ee-remote-awareness";
	readonly peerId: string;
};

const RtcMessage = {
	Update: 0,
	Awareness: 1,
	StateRequest: 2,
	RoomClosed: 3,
	Kick: 4,
	/** The host is leaving to come back with another document. */
	HostSwitching: 6,
	/** The host finished settling its document, so waiting peers can ask again. */
	HostArrived: 7,
	/** The host's targeted state sync answer (host state vector + missing update). */
	StateResponse: 8,
	/** A guest asking the host to save the document to its file. */
	SaveRequest: 9,
	/** Unpersisted transient peer message (e.g. live stroke preview). */
	Transient: 10,
} as const;

/**
 * How long a joining peer waits for the host to establish WebRTC and hand over
 * the document before giving up.
 */
const SYNC_TIMEOUT_MS = 15_000;

/**
 * How long a peer waits for a host that left to switch documents. Reading a
 * large file takes the host longer than answering a request does.
 */
const HOST_SWITCH_TIMEOUT_MS = 60_000;

/**
 * How long a guest waits for a host whose WebRTC channel dropped without
 * closing the room. Covers brief network blips while still ending the session
 * when the host actually went away.
 */
const HOST_RECONNECT_GRACE_MS = 15_000;

/** Length of an empty Yjs v1 update (`[0, 0]`: zero structs, zero deletes). */
const EMPTY_YJS_UPDATE_BYTES = 2;

export class E2EECollaboration extends CollaborationBase {
	public readonly awareness: Awareness;
	public readonly isOwner: boolean;
	public readonly isReadonly: boolean;

	private readonly roomReadonly: boolean;
	private readonly ydoc: Y.Doc;
	private readonly rtc: RtcStarTransport;
	private readonly userId: string;
	/** Marks locally applied remote changes so they are not echoed back. */
	private readonly remoteOrigin = Symbol("e2ee-remote");
	private readonly peerLeftOrigin = Symbol("e2ee-peer-left");
	private readonly peerAwarenessClients = new Map<string, Set<number>>();
	private readonly kickedClientIds = new Set<number>();
	private readonly awaitingHost: boolean;
	private readonly onHostSwitching: (() => void) | undefined;
	private readonly onSaveRequested: (() => void) | undefined;
	private readonly awarenessSendIntervalMs: number;
	private readonly pendingAwareness = new Set<number>();

	private destroyed = false;
	private synced = false;
	private hasSyncedOnce = false;
	/** A manual reconnect is in progress; keep its sync timeout across retries. */
	private reconnecting = false;
	private connectionStatus: "connecting" | "connected" | "disconnected" =
		"connecting";
	private syncTimer: ReturnType<typeof setTimeout> | null = null;
	private hostReconnectTimer: ReturnType<typeof setTimeout> | null = null;
	/** The host said it is switching documents, so its leaving ends nothing. */
	private hostSwitching = false;
	/** The host closed the room or evicted this peer, so channel close is final. */
	private closedByHost = false;
	/** Whether this host hands the document to the peers that ask for it. */
	private serving: boolean;
	/** Serializes incoming messages so state sync and control notices keep order. */
	private receiveChain: Promise<void> = Promise.resolve();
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
		this.roomReadonly = config.roomReadonly ?? false;
		this.isReadonly = !this.isOwner && this.roomReadonly;

		this.awareness = new Awareness(ydoc);
		this.awareness.setLocalStateField("user", {
			name,
			color,
			id: this.userId,
		});
		this.awareness.setLocalStateField("readonly", this.isReadonly);

		this.ydoc.on("update", this.handleLocalUpdate);
		this.awareness.on("update", this.handleLocalAwarenessUpdate);

		if (!this.isOwner) {
			this.startSyncTimeout(
				this.awaitingHost ? HOST_SWITCH_TIMEOUT_MS : SYNC_TIMEOUT_MS,
			);
		}

		this.rtc = new RtcStarTransport({
			role: this.isOwner ? "host" : "guest",
			roomKey: config.roomKey,
			createSocket: () => createSocket(config),
			getIceServers: config.getIceServers,
			createPeerConnection: config.createPeerConnection,
			onPeerConnected: this.handlePeerConnected,
			onPeerDisconnected: this.handlePeerDisconnected,
			onMessage: this.handlePeerMessage,
			onReceiveProgress: this.handleReceiveProgress,
			onSignalingStatusChange: this.handleSignalingStatusChange,
		});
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

	public override sendTransientMessage(payload: Uint8Array): void {
		if (
			this.destroyed ||
			this.isReadonly ||
			this.rtc.connectedPeerCount === 0 ||
			payload.byteLength > MAX_TRANSIENT_MESSAGE_BYTES
		) {
			return;
		}
		const body = new Uint8Array(4 + payload.byteLength);
		new DataView(body.buffer).setUint32(0, this.localClientId);
		body.set(payload, 4);
		void this.broadcastPacket(RtcMessage.Transient, body);
	}

	public getAwarenessStates(): Map<number, unknown> {
		return this.awareness.getStates();
	}

	// --- Owner actions ---

	public kickUser(clientId: number): void {
		this.kickedClientIds.add(clientId);
		void this.broadcastPacket(RtcMessage.Kick, encodeClientId(clientId));
	}

	public async closeRoom(): Promise<void> {
		await this.broadcastPacket(RtcMessage.RoomClosed, new Uint8Array(0));
		await this.rtc.flush();
	}

	public async announceDocumentSwitch(): Promise<void> {
		await this.broadcastPacket(RtcMessage.HostSwitching, new Uint8Array(0));
		await this.rtc.flush();
	}

	public beginServing(): void {
		this.serving = true;
		void this.broadcastPacket(RtcMessage.HostArrived, new Uint8Array(0));
	}

	// --- Guest actions ---

	public requestHostSave(): Promise<void> {
		return this.broadcastPacket(RtcMessage.SaveRequest, new Uint8Array(0));
	}

	// --- Lifecycle ---

	public disconnect(): void {
		this.reconnecting = false;
		this.resetDisconnected({ clearSyncTimer: true });
		removeAwarenessStates(this.awareness, [this.awareness.clientID], "local");
		this.rtc.disconnect();
	}

	public reconnect(): void {
		this.closedByHost = false;
		this.clearHostReconnectTimeout();
		if (!this.isOwner) {
			this.synced = false;
			this.reconnecting = true;
			if (this.syncTimer == null) this.startSyncTimeout(SYNC_TIMEOUT_MS);
		}
		this.rtc.reconnect();
	}

	public simulateDisconnect(): void {
		this.reconnecting = false;
		this.resetDisconnected({ clearSyncTimer: true });
		this.rtc.disconnect();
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
		this.rtc.destroy();
	}

	// --- Transport events ---

	private handleSignalingStatusChange = (
		status: "connected" | "disconnected",
	): void => {
		if (this.destroyed) return;

		if (status !== "connected") {
			if (
				this.rtc.connectedPeerCount === 0 &&
				this.hostReconnectTimer == null
			) {
				this.resetDisconnected({
					clearSyncTimer: this.isOwner ? true : !this.reconnecting,
				});
			}
			return;
		}

		if (this.isOwner) {
			this.connectionStatus = "connected";
			this.emit("status", "connected");
			this.markSynced();
		}
	};

	private handlePeerConnected = (peerId: string): void => {
		if (this.destroyed) return;

		if (this.isOwner) {
			for (const kickedId of this.kickedClientIds) {
				void this.sendPacketTo(
					peerId,
					RtcMessage.Kick,
					encodeClientId(kickedId),
				);
			}
			this.sendAwarenessToPeer(peerId, [...this.awareness.getStates().keys()]);
			return;
		}

		this.clearHostReconnectTimeout();
		this.synced = false;
		this.sendAwarenessToPeer(peerId, [this.awareness.clientID]);
		this.requestStateFromHost(
			peerId,
			this.awaitingHost && !this.hasSyncedOnce
				? HOST_SWITCH_TIMEOUT_MS
				: SYNC_TIMEOUT_MS,
		);
	};

	private handleReceiveProgress = (progress: ReceiveProgress): void => {
		if (this.destroyed || this.syncTimer == null) return;
		// A large document takes longer than the timeout to arrive, so only
		// silence counts against it.
		this.startSyncTimeout(SYNC_TIMEOUT_MS);
		this.emit("receiveProgress", progress);
	};

	private handlePeerDisconnected = (peerId: string): void => {
		this.receiveChain = this.receiveChain.then(() => {
			if (this.destroyed) return;

			const clients = this.peerAwarenessClients.get(peerId);
			this.peerAwarenessClients.delete(peerId);
			if (clients && clients.size > 0) {
				removeAwarenessStates(
					this.awareness,
					[...clients],
					this.peerLeftOrigin,
				);
			}

			if (this.isOwner || this.hostSwitching || this.closedByHost) return;
			this.waitForHostReconnect();
		});
	};

	private handlePeerMessage = (fromPeerId: string, data: Uint8Array): void => {
		this.receiveChain = this.receiveChain
			.then(() => this.receiveFromPeer(fromPeerId, data))
			.catch((error) => {
				console.error("Failed to apply an E2EE WebRTC message:", error);
				this.emit("messageRejected", { cause: error });
			});
	};

	// --- Protocol ---

	private handleLocalUpdate = (update: Uint8Array, origin: unknown): void => {
		if (origin === this.remoteOrigin || this.isReadonly) return;
		if (this.isOwner && !this.serving) return;
		if (this.rtc.connectedPeerCount === 0) return;
		void this.broadcastPacket(RtcMessage.Update, update);
	};

	private handleLocalAwarenessUpdate = (
		changes: { added: number[]; updated: number[]; removed: number[] },
		origin: unknown,
	): void => {
		if (isRemoteAwarenessOrigin(origin)) {
			this.recordPeerAwareness(origin.peerId, changes);
			return;
		}
		if (origin === this.remoteOrigin) return;

		if (this.rtc.connectedPeerCount === 0) return;

		this.queueAwareness([
			...changes.added,
			...changes.updated,
			...changes.removed,
		]);
	};

	private recordPeerAwareness(
		peerId: string,
		changes: { added: number[]; updated: number[]; removed: number[] },
	): void {
		let set = this.peerAwarenessClients.get(peerId);
		if (!set) {
			set = new Set();
			this.peerAwarenessClients.set(peerId, set);
		}
		for (const id of changes.added) {
			if (id !== this.awareness.clientID) set.add(id);
		}
		for (const id of changes.updated) {
			if (id !== this.awareness.clientID) set.add(id);
		}
		for (const id of changes.removed) {
			set.delete(id);
		}
	}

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

	private broadcastAwareness(clients: number[]): void {
		if (clients.length === 0 || this.rtc.connectedPeerCount === 0) return;
		void this.broadcastPacket(
			RtcMessage.Awareness,
			encodeAwarenessUpdate(this.awareness, clients),
		);
	}

	private sendAwarenessToPeer(peerId: string, clients: number[]): void {
		if (clients.length === 0) return;
		void this.sendPacketTo(
			peerId,
			RtcMessage.Awareness,
			encodeAwarenessUpdate(this.awareness, clients),
		);
	}

	private async answerStateRequest(
		fromPeerId: string,
		body: Uint8Array,
	): Promise<void> {
		if (body.length < 4) {
			throw new Error("Malformed StateRequest payload");
		}
		const targetClientId = new DataView(
			body.buffer,
			body.byteOffset,
			body.byteLength,
		).getUint32(0);
		const guestStateVector = body.subarray(4);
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

		await this.sendPacketTo(fromPeerId, RtcMessage.StateResponse, response);
	}

	private async receiveFromPeer(
		fromPeerId: string,
		packet: Uint8Array,
	): Promise<void> {
		if (this.destroyed || packet.length < 1) return;

		const kind = packet[0];
		const body = packet.subarray(1);

		switch (kind) {
			case RtcMessage.Update:
				if (this.isOwner && this.roomReadonly) return;
				Y.applyUpdate(this.ydoc, body, this.remoteOrigin);
				if (this.isOwner) {
					void this.rtc.broadcast(packet, fromPeerId);
				}
				break;

			case RtcMessage.Awareness:
				applyAwarenessUpdate(this.awareness, body, {
					kind: "e2ee-remote-awareness",
					peerId: fromPeerId,
				} satisfies RemoteAwarenessOrigin);
				if (this.isOwner) {
					void this.rtc.broadcast(packet, fromPeerId);
				}
				break;

			case RtcMessage.Transient: {
				if (this.isOwner && this.roomReadonly) return;
				if (
					body.byteLength < 4 ||
					body.byteLength > MAX_TRANSIENT_MESSAGE_BYTES
				)
					return;
				const clientId = new DataView(
					body.buffer,
					body.byteOffset,
					body.byteLength,
				).getUint32(0);
				if (this.isOwner) {
					const peerClients = this.peerAwarenessClients.get(fromPeerId);
					if (!peerClients?.has(clientId)) return;
				}
				if (clientId !== this.localClientId) {
					this.emit("transientMessage", {
						clientId,
						payload: body.subarray(4),
					});
				}
				if (this.isOwner) {
					void this.rtc.broadcast(packet, fromPeerId);
				}
				break;
			}

			case RtcMessage.StateRequest:
				if (this.isOwner && this.serving) {
					await this.answerStateRequest(fromPeerId, body);
				}
				this.sendAwarenessToPeer(fromPeerId, [
					...this.awareness.getStates().keys(),
				]);
				break;

			case RtcMessage.RoomClosed:
				if (this.isOwner) return;
				this.closedByHost = true;
				this.reconnecting = false;
				this.clearSyncTimeout();
				this.clearHostReconnectTimeout();
				this.rtc.disconnect();
				this.emit("roomClosed");
				break;

			case RtcMessage.HostSwitching:
				if (this.isOwner) return;
				this.clearHostReconnectTimeout();
				this.hostSwitching = true;
				this.rtc.disconnect();
				this.onHostSwitching?.();
				break;

			case RtcMessage.StateResponse: {
				if (this.isOwner || body.length < 8) return;
				const view = new DataView(
					body.buffer,
					body.byteOffset,
					body.byteLength,
				);
				const targetClientId = view.getUint32(0);
				if (targetClientId !== this.awareness.clientID) return;

				const hostStateVectorLength = view.getUint32(4);
				if (8 + hostStateVectorLength > body.length) {
					throw new Error("Malformed StateResponse payload");
				}
				const hostStateVector = body.subarray(8, 8 + hostStateVectorLength);
				const update = body.subarray(8 + hostStateVectorLength);

				const missing =
					!this.isReadonly && hostStateVector.length > 0
						? Y.encodeStateAsUpdate(this.ydoc, hostStateVector)
						: null;
				Y.applyUpdate(this.ydoc, update, this.remoteOrigin);
				if (missing && missing.length > EMPTY_YJS_UPDATE_BYTES) {
					void this.sendPacketTo(fromPeerId, RtcMessage.Update, missing);
				}
				this.markSynced();
				break;
			}

			case RtcMessage.HostArrived:
				this.clearHostReconnectTimeout();
				if (!this.isOwner && !this.synced) {
					this.requestStateFromHost(fromPeerId, SYNC_TIMEOUT_MS);
				}
				break;

			case RtcMessage.SaveRequest:
				if (this.isOwner) this.onSaveRequested?.();
				break;

			case RtcMessage.Kick:
				if (this.isOwner || body.length < 4) return;
				if (
					new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(
						0,
					) === this.awareness.clientID
				) {
					this.closedByHost = true;
					this.rtc.disconnect();
					this.emit("kicked");
				}
				break;
		}
	}

	private markSynced(): void {
		this.reconnecting = false;
		this.clearSyncTimeout();
		this.clearHostReconnectTimeout();
		this.emit("receiveProgress", null);
		if (this.synced) return;
		this.synced = true;

		if (!this.hasSyncedOnce) {
			this.hasSyncedOnce = true;
			this.connectionStatus = "connected";
			this.emit("synced", true);
			return;
		}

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
		this.emit("receiveProgress", null);
		if (!this.isOwner) this.synced = false;
		if (this.connectionStatus === "disconnected") return;
		if (!this.isOwner && !this.hasSyncedOnce) return;
		this.connectionStatus = "disconnected";
		this.emit("status", "disconnected");
	}

	private requestStateFromHost(hostPeerId: string, timeoutMs: number): void {
		const stateVector = Y.encodeStateVector(this.ydoc);
		const body = new Uint8Array(4 + stateVector.length);
		new DataView(body.buffer).setUint32(0, this.awareness.clientID);
		body.set(stateVector, 4);
		void this.sendPacketTo(hostPeerId, RtcMessage.StateRequest, body);
		if (this.syncTimer == null) {
			this.startSyncTimeout(timeoutMs);
		}
	}

	private waitForHostReconnect(): void {
		this.resetDisconnected({ clearSyncTimer: !this.reconnecting });
		this.hostReconnectTimer = setTimeout(() => {
			this.hostReconnectTimer = null;
			if (this.destroyed || this.synced) return;
			this.closedByHost = true;
			this.rtc.disconnect();
			this.emit("roomClosed");
		}, HOST_RECONNECT_GRACE_MS);
	}

	private startSyncTimeout(timeoutMs: number): void {
		this.clearSyncTimeout();
		this.syncTimer = setTimeout(() => {
			this.syncTimer = null;
			this.reconnecting = false;
			if (this.synced || this.destroyed) return;
			this.rtc.disconnect();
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

	private sendPacketTo(
		peerId: string,
		kind: (typeof RtcMessage)[keyof typeof RtcMessage],
		body: Uint8Array,
	): Promise<void> {
		if (this.destroyed) return Promise.resolve();
		return this.rtc.sendTo(peerId, buildPacket(kind, body));
	}

	private broadcastPacket(
		kind: (typeof RtcMessage)[keyof typeof RtcMessage],
		body: Uint8Array,
	): Promise<void> {
		if (this.destroyed) return Promise.resolve();
		return this.rtc.broadcast(buildPacket(kind, body));
	}
}

function buildPacket(
	kind: (typeof RtcMessage)[keyof typeof RtcMessage],
	body: Uint8Array,
): Uint8Array {
	const packet = new Uint8Array(1 + body.length);
	packet[0] = kind;
	packet.set(body, 1);
	return packet;
}

function encodeClientId(clientId: number): Uint8Array {
	const body = new Uint8Array(4);
	new DataView(body.buffer).setUint32(0, clientId);
	return body;
}

function isRemoteAwarenessOrigin(
	origin: unknown,
): origin is RemoteAwarenessOrigin {
	return (
		typeof origin === "object" &&
		origin !== null &&
		(origin as { kind?: unknown }).kind === "e2ee-remote-awareness"
	);
}

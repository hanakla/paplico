/**
 * End-to-end encrypted WebRTC DataChannel between a companion device and the
 * host it controls.
 *
 * The relay only carries AES-GCM-encrypted SDP offers and answers on a separate
 * signaling room (`companion-${roomId}`), so companion signaling never wakes or
 * mixes with the canvas room's signaling. Once connected, every state snapshot
 * and command travels directly over the WebRTC DataChannel.
 */

import {
	createPartyRelaySocket,
	type RelaySocket,
} from "@paplico/core/collaboration";
import { Emitter } from "@paplico/core/utils";
import { PARTYSERVER_HOST } from "@/configs";
import {
	type PeerConnectionLike,
	RtcStarTransport,
} from "@/feats/canvasLink/rtc/RtcStarTransport";
import {
	type CompanionMessage,
	companionRelayRoom,
	decodeCompanionMessage,
	encodeCompanionMessage,
} from "./companionProtocol";

type CompanionChannelEventMap = {
	message: CompanionMessage;
	status: "connected" | "disconnected";
	peerLeft: undefined;
};

/** How long a client waits for an initial WebRTC DataChannel before reporting disconnected. */
const CLIENT_CONNECT_TIMEOUT_MS = 15_000;

export class CompanionChannel extends Emitter<CompanionChannelEventMap> {
	private readonly role: "host" | "client";
	private readonly rtc: RtcStarTransport;
	/** Buffers messages handed to `send()` before the initial DataChannel opens. */
	private readonly pendingInitialPayloads: Uint8Array[] = [];
	private hasConnectedOnce = false;
	private destroyed = false;
	private endedByHost = false;
	private connectTimer: ReturnType<typeof setTimeout> | null = null;
	private receiveChain: Promise<void> = Promise.resolve();
	private sendChain: Promise<void> = Promise.resolve();

	public constructor({
		roomId,
		roomKey,
		role,
		getIceServers,
		createPeerConnection,
		createSocket = (relayRoom) =>
			createPartyRelaySocket(relayRoom, PARTYSERVER_HOST),
	}: {
		roomId: string;
		roomKey: CryptoKey;
		role: "host" | "client";
		getIceServers?: () => Promise<RTCIceServer[]>;
		createPeerConnection?: (config: RTCConfiguration) => PeerConnectionLike;
		/** Seam so tests can drive the protocol without a real relay. */
		createSocket?: (relayRoom: string) => RelaySocket;
	}) {
		super();

		this.role = role;
		if (role === "client") {
			this.startConnectTimeout();
		}

		const relayRoom = companionRelayRoom(roomId);
		this.rtc = new RtcStarTransport({
			role: role === "host" ? "host" : "guest",
			roomKey,
			createSocket: () => createSocket(relayRoom),
			getIceServers,
			createPeerConnection,
			onPeerConnected: this.handlePeerConnected,
			onPeerDisconnected: this.handlePeerDisconnected,
			onMessage: this.handleDataChannelMessage,
			onSignalingStatusChange: (status) => {
				if (this.destroyed || this.role !== "host") return;
				this.emit("status", status);
			},
		});
	}

	public send(message: CompanionMessage): void {
		this.sendChain = this.sendChain.then(() => this.dispatchMessage(message));
		this.sendChain = isolate(this.sendChain);
	}

	/**
	 * Refreshes state when already connected, or restarts WebRTC signaling after
	 * waking from background suspension or network loss.
	 */
	public reconnect(): void {
		if (this.destroyed || this.endedByHost || this.role !== "client") return;
		if (this.rtc.connectedPeerCount > 0) {
			this.send({ type: "hello" });
			return;
		}
		this.startConnectTimeout();
		this.rtc.reconnect();
	}

	public destroy(): void {
		if (this.destroyed) return;

		this.destroyed = true;
		this.clearConnectTimeout();
		this.pendingInitialPayloads.length = 0;
		this.offAll();
		this.rtc.destroy();
	}

	/**
	 * Closes only once what has already been handed to `send` has drained out of
	 * the DataChannel buffer, so a farewell (`ended`) reaches the remote peer.
	 */
	public async destroyAfterFlush(): Promise<void> {
		await this.sendChain;
		await this.rtc.flush();
		this.destroy();
	}

	private handlePeerConnected = (): void => {
		if (this.destroyed) return;

		if (this.role === "client") {
			this.hasConnectedOnce = true;
			this.clearConnectTimeout();
			if (this.pendingInitialPayloads.length > 0) {
				const queued = this.pendingInitialPayloads.splice(0);
				for (const payload of queued) {
					this.sendChain = isolate(
						this.sendChain.then(() => this.rtc.broadcast(payload)),
					);
				}
			}
			this.emit("status", "connected");
		}
	};

	private handlePeerDisconnected = (): void => {
		if (this.destroyed || this.endedByHost) return;

		if (this.role === "host") {
			if (this.rtc.connectedPeerCount === 0) {
				this.emit("peerLeft", undefined);
			}
			return;
		}

		this.pendingInitialPayloads.length = 0;
		this.emit("status", "disconnected");
	};

	private handleDataChannelMessage = (
		_peerId: string,
		data: Uint8Array,
	): void => {
		this.receiveChain = isolate(
			this.receiveChain.then(() => {
				if (this.destroyed) return;
				const message = decodeCompanionMessage(data);
				if (!message) return;

				if (this.role === "client" && message.type === "ended") {
					this.endedByHost = true;
					this.clearConnectTimeout();
					this.rtc.disconnect();
				}
				this.emit("message", message);
			}),
		);
	};

	private async dispatchMessage(message: CompanionMessage): Promise<void> {
		if (this.destroyed) return;
		const encoded = encodeCompanionMessage(message);

		if (this.role === "client" && this.rtc.connectedPeerCount === 0) {
			// Buffer pre-connect calls, but drop commands tapped after a disconnect
			// so stale offline edits never replay in a burst when the link returns.
			if (!this.hasConnectedOnce) {
				this.pendingInitialPayloads.push(encoded);
			}
			return;
		}

		await this.rtc.broadcast(encoded);
	}

	private startConnectTimeout(): void {
		this.clearConnectTimeout();
		this.connectTimer = setTimeout(() => {
			this.connectTimer = null;
			if (
				this.destroyed ||
				this.endedByHost ||
				this.rtc.connectedPeerCount > 0
			) {
				return;
			}
			this.emit("status", "disconnected");
		}, CLIENT_CONNECT_TIMEOUT_MS);
	}

	private clearConnectTimeout(): void {
		if (this.connectTimer === null) return;
		clearTimeout(this.connectTimer);
		this.connectTimer = null;
	}
}

function isolate(chain: Promise<void>): Promise<void> {
	return chain.catch((error) => {
		console.error("CompanionChannel failed to handle a message:", error);
	});
}

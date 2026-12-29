/**
 * Host-centered star WebRTC DataChannel transport, signaled over an encrypted
 * dumb relay socket.
 *
 * The relay carries only AES-GCM-encrypted SDP offers, answers, and host
 * arrival notices. Once a guest's DataChannel opens, the guest closes its
 * relay socket altogether so active sessions generate zero relay traffic and
 * keep no guest sockets open on the Durable Object.
 */

import type { RelaySocket } from "@paplico/core/collaboration";
import { z } from "zod";
import {
	decryptMessage,
	encryptMessage,
} from "@/feats/canvasLink/room/roomCrypto";
import {
	DataChannelAssembler,
	type DataChannelLike,
	flushChannelBuffer,
	gatherLocalSdp,
	type ReceiveProgress,
	sendFramedOnChannel,
	waitForChannelOpen,
} from "./framing";

export interface PeerConnectionLike {
	readonly connectionState: RTCPeerConnectionState;
	readonly iceGatheringState: RTCIceGatheringState;
	readonly localDescription:
		| RTCSessionDescription
		| RTCSessionDescriptionInit
		| null;
	createDataChannel(
		label: string,
		dataChannelDict?: RTCDataChannelInit,
	): DataChannelLike;
	createOffer(): Promise<RTCSessionDescriptionInit>;
	createAnswer(): Promise<RTCSessionDescriptionInit>;
	setLocalDescription(description?: RTCSessionDescriptionInit): Promise<void>;
	setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void>;
	close(): void;
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
}

export type RtcStarTransportOptions = {
	role: "host" | "guest";
	roomKey: CryptoKey;
	createSocket: () => RelaySocket;
	getIceServers?: () => Promise<RTCIceServer[]>;
	createPeerConnection?: (config: RTCConfiguration) => PeerConnectionLike;
	onPeerConnected?: (peerId: string) => void;
	onPeerDisconnected?: (peerId: string) => void;
	onMessage?: (peerId: string, payload: Uint8Array) => void;
	/** Fired per chunk of a message too large for one frame, until its last one. */
	onReceiveProgress?: (progress: ReceiveProgress) => void;
	/** Fired when the signaling socket changes status (excluding guest parking). */
	onSignalingStatusChange?: (status: "connected" | "disconnected") => void;
};

type ActivePeer = {
	peerId: string;
	connectionId: string;
	peer: PeerConnectionLike;
	channel: DataChannelLike;
	assembler: DataChannelAssembler;
	sendChain: Promise<void>;
};

type GuestOfferAttempt = {
	id: number;
	connectionId: string;
	peer: PeerConnectionLike;
	channel: DataChannelLike;
	offerSdp: string | null;
	answerTimer: ReturnType<typeof setTimeout> | null;
};

const DATA_CHANNEL_LABEL = "paplico-rtc";
const DATA_CHANNEL_ID = 0;
const CHANNEL_OPEN_TIMEOUT_MS = 10_000;
const ANSWER_TIMEOUT_MS = 10_000;

const rtcSignalSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("hostReady"),
		hostId: z.string(),
	}),
	z.object({
		type: z.literal("offer"),
		connectionId: z.string(),
		guestId: z.string(),
		toHostId: z.string().optional(),
		sdp: z.string(),
	}),
	z.object({
		type: z.literal("answer"),
		connectionId: z.string(),
		guestId: z.string(),
		hostId: z.string(),
		sdp: z.string(),
	}),
]);

type RtcSignal = z.infer<typeof rtcSignalSchema>;

export class RtcStarTransport {
	private readonly options: RtcStarTransportOptions;
	private readonly selfId = crypto.randomUUID();
	private readonly socket: RelaySocket;
	private readonly peers = new Map<string, ActivePeer>();
	/** Offer connectionId currently being answered per guestId; cleared on settle. */
	private readonly inFlightGuestOffers = new Map<string, string>();

	private receiveSignalChain: Promise<void> = Promise.resolve();
	private guestAttempt: GuestOfferAttempt | null = null;
	private latestAttemptId = 0;
	private loadingGuestIce = false;
	private pendingHostId: string | null = null;
	private signalingConnected = false;
	/** Set while the guest intentionally closed its signaling socket after connecting via WebRTC. */
	private signalingParked = false;
	private paused = false;
	private destroyed = false;

	public constructor(options: RtcStarTransportOptions) {
		this.options = options;
		this.socket = options.createSocket();
		this.socket.onMessage(this.handleRelayMessage);
		this.socket.onStatusChange(this.handleSocketStatus);
	}

	public get connectedPeerCount(): number {
		let count = 0;
		for (const entry of this.peers.values()) {
			if (entry.channel.readyState === "open") count++;
		}
		return count;
	}

	public sendTo(peerId: string, payload: Uint8Array): Promise<void> {
		const entry = this.peers.get(peerId);
		if (!entry || entry.channel.readyState !== "open") {
			return Promise.resolve();
		}
		const next = entry.sendChain.then(() =>
			sendFramedOnChannel(entry.channel, payload),
		);
		entry.sendChain = next.catch(() => {});
		return next;
	}

	public async broadcast(
		payload: Uint8Array,
		excludePeerId?: string,
	): Promise<void> {
		const sends: Promise<void>[] = [];
		for (const [peerId, entry] of this.peers.entries()) {
			if (peerId === excludePeerId) continue;
			if (entry.channel.readyState !== "open") continue;
			sends.push(this.sendTo(peerId, payload));
		}
		await Promise.all(sends);
	}

	/**
	 * Waits for every queued send and SCTP buffer across open peers to drain so
	 * farewell packets reach the wire before `disconnect()` or `destroy()`.
	 */
	public async flush(): Promise<void> {
		const drains: Promise<void>[] = [];
		for (const entry of this.peers.values()) {
			if (entry.channel.readyState !== "open") continue;
			drains.push(
				entry.sendChain.then(() => flushChannelBuffer(entry.channel)),
			);
		}
		await Promise.all(drains);
	}

	public disconnect(): void {
		if (this.destroyed) return;
		this.paused = true;
		this.signalingParked = false;
		this.cancelGuestAttempt();
		this.closeAllPeers({ notify: false });
		this.socket.close();
	}

	public reconnect(): void {
		if (this.destroyed) return;
		this.paused = false;
		this.signalingParked = false;
		this.cancelGuestAttempt();
		this.socket.reconnect();
	}

	public destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.paused = true;
		this.signalingParked = false;
		this.cancelGuestAttempt();
		this.closeAllPeers({ notify: false });
		this.socket.close();
	}

	private handleSocketStatus = (status: "connected" | "disconnected"): void => {
		if (this.destroyed) return;

		if (status !== "connected") {
			this.signalingConnected = false;
			if (!this.signalingParked) {
				this.cancelGuestAttempt();
				this.options.onSignalingStatusChange?.("disconnected");
			}
			return;
		}

		this.signalingConnected = true;
		this.options.onSignalingStatusChange?.("connected");
		if (this.paused) return;

		if (this.options.role === "host") {
			void this.sendSignal({ type: "hostReady", hostId: this.selfId });
			return;
		}

		if (this.peers.size > 0) return;

		if (!this.guestAttempt && !this.loadingGuestIce) {
			void this.startGuestOfferAttempt();
		} else if (this.guestAttempt?.offerSdp != null) {
			void this.sendGuestOffer(this.guestAttempt);
		}
	};

	private handleRelayMessage = (data: Uint8Array): void => {
		this.receiveSignalChain = this.receiveSignalChain
			.then(() => this.receiveSignal(data))
			.catch(() => {});
	};

	private async receiveSignal(data: Uint8Array): Promise<void> {
		if (this.destroyed || this.paused) return;

		const plaintext = await decryptMessage(this.options.roomKey, data);
		if (!plaintext) return;
		if (this.destroyed || this.paused) return;

		const parsed = parseSignal(plaintext);
		if (!parsed) return;

		if (this.options.role === "host") {
			if (parsed.type !== "offer") return;
			if (parsed.toHostId !== undefined && parsed.toHostId !== this.selfId) {
				return;
			}
			void this.answerGuestOffer(parsed);
			return;
		}

		if (parsed.type === "hostReady") {
			if (this.peers.size > 0) return;
			this.pendingHostId = parsed.hostId;
			if (!this.guestAttempt && !this.loadingGuestIce) {
				void this.startGuestOfferAttempt(parsed.hostId);
			} else if (this.guestAttempt?.offerSdp != null) {
				void this.sendGuestOffer(this.guestAttempt, parsed.hostId);
			}
			return;
		}

		if (parsed.type === "answer") {
			if (parsed.guestId !== this.selfId) return;
			if (this.peers.size > 0) return;
			if (this.guestAttempt?.connectionId !== parsed.connectionId) return;
			void this.completeGuestOfferAttempt(this.guestAttempt, parsed);
		}
	}

	private async startGuestOfferAttempt(targetHostId?: string): Promise<void> {
		this.cancelGuestAttempt();

		const attemptId = ++this.latestAttemptId;
		this.pendingHostId = targetHostId ?? null;
		this.loadingGuestIce = true;

		const iceServers = await this.loadIceServers();
		this.loadingGuestIce = false;

		if (
			this.destroyed ||
			this.paused ||
			this.peers.size > 0 ||
			this.latestAttemptId !== attemptId
		) {
			return;
		}

		const connectionId = crypto.randomUUID();
		const peer = this.makePeerConnection({ iceServers });
		const channel = createNegotiatedChannel(peer);
		const attempt: GuestOfferAttempt = {
			id: attemptId,
			connectionId,
			peer,
			channel,
			offerSdp: null,
			answerTimer: null,
		};
		this.guestAttempt = attempt;

		try {
			await peer.setLocalDescription(await peer.createOffer());
			const offerSdp = await gatherLocalSdp(peer);
			if (
				this.destroyed ||
				this.paused ||
				this.guestAttempt?.id !== attemptId
			) {
				peer.close();
				return;
			}
			attempt.offerSdp = offerSdp;
			if (this.signalingConnected) {
				await this.sendGuestOffer(attempt, this.pendingHostId ?? undefined);
			}
		} catch {
			if (this.guestAttempt?.id === attemptId) {
				this.clearAttemptTimer(attempt);
				this.guestAttempt = null;
			}
			peer.close();
		}
	}

	private sendGuestOffer(
		attempt: GuestOfferAttempt,
		toHostId?: string,
	): Promise<void> {
		if (attempt.offerSdp === null) return Promise.resolve();
		this.armAnswerTimeout(attempt);
		return this.sendSignal({
			type: "offer",
			connectionId: attempt.connectionId,
			guestId: this.selfId,
			toHostId,
			sdp: attempt.offerSdp,
		});
	}

	private armAnswerTimeout(attempt: GuestOfferAttempt): void {
		this.clearAttemptTimer(attempt);
		attempt.answerTimer = setTimeout(() => {
			attempt.answerTimer = null;
			if (
				this.destroyed ||
				this.paused ||
				this.peers.size > 0 ||
				this.guestAttempt?.id !== attempt.id
			) {
				return;
			}
			this.cancelGuestAttempt();
			if (this.signalingConnected) {
				void this.startGuestOfferAttempt();
			}
		}, ANSWER_TIMEOUT_MS);
	}

	private clearAttemptTimer(attempt: GuestOfferAttempt): void {
		if (attempt.answerTimer === null) return;
		clearTimeout(attempt.answerTimer);
		attempt.answerTimer = null;
	}

	private async completeGuestOfferAttempt(
		attempt: GuestOfferAttempt,
		answer: Extract<RtcSignal, { type: "answer" }>,
	): Promise<void> {
		this.clearAttemptTimer(attempt);

		try {
			await attempt.peer.setRemoteDescription({
				type: "answer",
				sdp: answer.sdp,
			});
			await waitForChannelOpen(attempt.channel, CHANNEL_OPEN_TIMEOUT_MS);
			if (
				this.destroyed ||
				this.paused ||
				this.guestAttempt?.id !== attempt.id
			) {
				attempt.peer.close();
				return;
			}

			this.guestAttempt = null;
			this.registerActivePeer({
				peerId: answer.hostId,
				connectionId: attempt.connectionId,
				peer: attempt.peer,
				channel: attempt.channel,
			});

			// The direct channel carries everything from here on; keeping the relay
			// socket open would hold an idle connection on the server for nothing.
			this.signalingParked = true;
			this.socket.close();

			this.options.onPeerConnected?.(answer.hostId);
		} catch {
			if (this.guestAttempt?.id === attempt.id) {
				this.guestAttempt = null;
			}
			attempt.peer.close();
			if (!this.destroyed && !this.paused && this.signalingConnected) {
				void this.startGuestOfferAttempt();
			}
		}
	}

	private async answerGuestOffer(
		offer: Extract<RtcSignal, { type: "offer" }>,
	): Promise<void> {
		if (
			this.inFlightGuestOffers.get(offer.guestId) === offer.connectionId ||
			this.peers.get(offer.guestId)?.connectionId === offer.connectionId
		) {
			return;
		}
		this.inFlightGuestOffers.set(offer.guestId, offer.connectionId);

		try {
			const iceServers = await this.loadIceServers();
			if (
				this.destroyed ||
				this.paused ||
				this.inFlightGuestOffers.get(offer.guestId) !== offer.connectionId
			) {
				return;
			}

			const peer = this.makePeerConnection({ iceServers });
			const channel = createNegotiatedChannel(peer);

			try {
				await peer.setRemoteDescription({ type: "offer", sdp: offer.sdp });
				await peer.setLocalDescription(await peer.createAnswer());
				const answerSdp = await gatherLocalSdp(peer);
				if (
					this.destroyed ||
					this.paused ||
					this.inFlightGuestOffers.get(offer.guestId) !== offer.connectionId
				) {
					peer.close();
					return;
				}

				await this.sendSignal({
					type: "answer",
					connectionId: offer.connectionId,
					guestId: offer.guestId,
					hostId: this.selfId,
					sdp: answerSdp,
				});

				await waitForChannelOpen(channel, CHANNEL_OPEN_TIMEOUT_MS);
				if (
					this.destroyed ||
					this.paused ||
					this.inFlightGuestOffers.get(offer.guestId) !== offer.connectionId
				) {
					peer.close();
					return;
				}

				const previous = this.peers.get(offer.guestId);
				if (previous) {
					this.removePeer(offer.guestId, previous.connectionId, {
						notify: false,
					});
				}

				this.registerActivePeer({
					peerId: offer.guestId,
					connectionId: offer.connectionId,
					peer,
					channel,
				});
				this.options.onPeerConnected?.(offer.guestId);
			} catch {
				peer.close();
			}
		} finally {
			if (this.inFlightGuestOffers.get(offer.guestId) === offer.connectionId) {
				this.inFlightGuestOffers.delete(offer.guestId);
			}
		}
	}

	private registerActivePeer({
		peerId,
		connectionId,
		peer,
		channel,
	}: {
		peerId: string;
		connectionId: string;
		peer: PeerConnectionLike;
		channel: DataChannelLike;
	}): void {
		const assembler = new DataChannelAssembler();
		const entry: ActivePeer = {
			peerId,
			connectionId,
			peer,
			channel,
			assembler,
			sendChain: Promise.resolve(),
		};
		this.peers.set(peerId, entry);

		channel.addEventListener("message", (event) => {
			if (this.peers.get(peerId)?.connectionId !== connectionId) return;
			const bytes = toUint8Array((event as MessageEvent).data);
			if (!bytes) return;
			const complete = assembler.push(bytes);
			const progress = assembler.receiveProgress;
			if (progress) this.options.onReceiveProgress?.(progress);
			if (!complete) return;
			this.options.onMessage?.(peerId, complete);
		});

		const handleClosed = () => {
			if (this.peers.get(peerId)?.connectionId !== connectionId) return;
			this.removePeer(peerId, connectionId, { notify: true });

			// A guest whose host vanished re-opens signaling so it can catch the
			// host returning within the grace window.
			if (
				this.options.role === "guest" &&
				!this.destroyed &&
				!this.paused &&
				this.peers.size === 0
			) {
				this.signalingParked = false;
				this.socket.reconnect();
			}
		};

		channel.addEventListener("close", handleClosed);
		peer.addEventListener("connectionstatechange", () => {
			// Ignore transient "disconnected" so ICE can self-heal brief packet loss;
			// only tear down on terminal "failed" or "closed".
			if (
				peer.connectionState === "failed" ||
				peer.connectionState === "closed"
			) {
				queueMicrotask(handleClosed);
			}
		});
	}

	private removePeer(
		peerId: string,
		connectionId: string,
		{ notify }: { notify: boolean },
	): void {
		const entry = this.peers.get(peerId);
		if (!entry || entry.connectionId !== connectionId) return;

		this.peers.delete(peerId);
		entry.assembler.clear();
		entry.channel.close();
		entry.peer.close();

		if (notify && !this.destroyed) {
			this.options.onPeerDisconnected?.(peerId);
		}
	}

	private closeAllPeers({ notify }: { notify: boolean }): void {
		for (const [peerId, entry] of [...this.peers.entries()]) {
			this.removePeer(peerId, entry.connectionId, { notify });
		}
	}

	private cancelGuestAttempt(): void {
		this.latestAttemptId++;
		this.loadingGuestIce = false;
		this.pendingHostId = null;
		if (!this.guestAttempt) return;
		const prev = this.guestAttempt;
		this.clearAttemptTimer(prev);
		this.guestAttempt = null;
		prev.channel.close();
		prev.peer.close();
	}

	private async loadIceServers(): Promise<RTCIceServer[]> {
		if (!this.options.getIceServers) return [];
		try {
			return await this.options.getIceServers();
		} catch {
			return [];
		}
	}

	private makePeerConnection(config: RTCConfiguration): PeerConnectionLike {
		if (this.options.createPeerConnection) {
			return this.options.createPeerConnection(config);
		}
		return new RTCPeerConnection(config);
	}

	private async sendSignal(signal: RtcSignal): Promise<void> {
		if (this.destroyed || this.paused) return;
		const plaintext = new TextEncoder().encode(JSON.stringify(signal));
		const encrypted = await encryptMessage(this.options.roomKey, plaintext);
		if (this.destroyed || this.paused) return;
		this.socket.send(encrypted);
	}
}

function createNegotiatedChannel(peer: PeerConnectionLike): DataChannelLike {
	const channel = peer.createDataChannel(DATA_CHANNEL_LABEL, {
		ordered: true,
		negotiated: true,
		id: DATA_CHANNEL_ID,
	});
	channel.binaryType = "arraybuffer";
	return channel;
}

function parseSignal(plaintext: Uint8Array): RtcSignal | null {
	try {
		const decoded = JSON.parse(new TextDecoder().decode(plaintext));
		return rtcSignalSchema.safeParse(decoded).data ?? null;
	} catch {
		return null;
	}
}

function toUint8Array(data: unknown): Uint8Array | null {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) {
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	}
	return null;
}

/**
 * In-memory WebRTC PeerConnection + negotiated DataChannel pair for tests.
 *
 * Mirrors browser SCTP ordering: payloads written with `send()` before `close()`
 * land on the remote channel before its `close` event fires.
 */

import type { DataChannelLike } from "./framing";
import type { PeerConnectionLike } from "./RtcStarTransport";

export class InMemoryRtcNetwork {
	public readonly sentFrames: Uint8Array[] = [];
	/** While set, sent frames wait for `deliverNextFrame` as on a slow link. */
	public isHoldingFrames = false;
	public readonly heldFrames: (() => void)[] = [];
	private readonly peers = new Map<string, FakeRtcPeerConnection>();

	public readonly createPeerConnection = (): PeerConnectionLike => {
		const id = crypto.randomUUID();
		const peer = new FakeRtcPeerConnection(this, id);
		this.peers.set(id, peer);
		return peer;
	};

	public deliverNextFrame(): void {
		this.heldFrames.shift()?.();
	}

	public findPeer(id: string): FakeRtcPeerConnection | undefined {
		return this.peers.get(id);
	}
}

class FakeRtcDataChannel implements DataChannelLike {
	public readonly label: string;
	public readyState: RTCDataChannelState = "connecting";
	public bufferedAmount = 0;
	public bufferedAmountLowThreshold = 0;
	public binaryType: BinaryType = "arraybuffer";
	public counterpart: FakeRtcDataChannel | null = null;
	/** Optional test hook to inject transient `send()` failures. */
	public failNextSend: Error | null = null;

	private readonly network: InMemoryRtcNetwork;
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

	public constructor(network: InMemoryRtcNetwork, label: string) {
		this.network = network;
		this.label = label;
	}

	public open(): void {
		if (this.readyState !== "connecting") return;
		this.readyState = "open";
		this.emit("open", new Event("open"));
	}

	public send(data: ArrayBufferView | ArrayBuffer): void {
		if (this.failNextSend) {
			const err = this.failNextSend;
			this.failNextSend = null;
			throw err;
		}
		if (this.readyState !== "open") {
			throw new Error("DataChannel is not open");
		}

		const copy = ArrayBuffer.isView(data)
			? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
			: new Uint8Array(data).slice();
		this.network.sentFrames.push(copy);

		const target = this.counterpart;
		const deliver = () => {
			if (target?.readyState !== "open") return;
			target.emit(
				"message",
				new MessageEvent("message", { data: copy.buffer }),
			);
		};
		if (this.network.isHoldingFrames) {
			this.network.heldFrames.push(deliver);
		} else {
			queueMicrotask(deliver);
		}
	}

	public close(): void {
		if (this.readyState === "closed" || this.readyState === "closing") return;
		this.readyState = "closing";
		const target = this.counterpart;
		queueMicrotask(() => {
			this.shut();
			target?.shut();
		});
	}

	public addEventListener(
		type: string,
		listener: (event: unknown) => void,
	): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	public removeEventListener(
		type: string,
		listener: (event: unknown) => void,
	): void {
		this.listeners.get(type)?.delete(listener);
	}

	public shut(): void {
		if (this.readyState === "closed") return;
		this.readyState = "closed";
		this.emit("close", new Event("close"));
	}

	private emit(type: string, event: unknown): void {
		const set = this.listeners.get(type);
		if (!set) return;
		for (const listener of [...set]) listener(event);
	}
}

export class FakeRtcPeerConnection implements PeerConnectionLike {
	public connectionState: RTCPeerConnectionState = "new";
	public readonly iceGatheringState: RTCIceGatheringState = "complete";
	public localDescription: RTCSessionDescriptionInit | null = null;
	public readonly channels = new Map<number, FakeRtcDataChannel>();

	private readonly network: InMemoryRtcNetwork;
	private readonly id: string;
	private remotePeer: FakeRtcPeerConnection | null = null;
	private readonly listeners = new Map<string, Set<() => void>>();

	public constructor(network: InMemoryRtcNetwork, id: string) {
		this.network = network;
		this.id = id;
	}

	public createDataChannel(
		label: string,
		dict?: RTCDataChannelInit,
	): DataChannelLike {
		const channelId = dict?.id ?? this.channels.size;
		const channel = new FakeRtcDataChannel(this.network, label);
		this.channels.set(channelId, channel);
		return channel;
	}

	public async createOffer(): Promise<RTCSessionDescriptionInit> {
		return { type: "offer", sdp: `fake-offer:${this.id}` };
	}

	public async createAnswer(): Promise<RTCSessionDescriptionInit> {
		return { type: "answer", sdp: `fake-answer:${this.id}` };
	}

	public async setLocalDescription(
		description?: RTCSessionDescriptionInit,
	): Promise<void> {
		this.localDescription = description ?? null;
	}

	public async setRemoteDescription(
		description: RTCSessionDescriptionInit,
	): Promise<void> {
		const remoteId = description.sdp?.split(":")[1];
		if (!remoteId) return;
		const remote = this.network.findPeer(remoteId);
		if (!remote || remote.connectionState === "closed") return;

		this.remotePeer = remote;
		remote.remotePeer = this;

		if (description.type === "answer") {
			this.linkChannelsWith(remote);
		}
	}

	public close(): void {
		if (this.connectionState === "closed") return;
		this.connectionState = "closed";
		for (const channel of this.channels.values()) channel.close();

		const remote = this.remotePeer;
		this.remotePeer = null;

		queueMicrotask(() => {
			this.emit("connectionstatechange");
			if (remote && remote.connectionState !== "closed") {
				remote.close();
			}
		});
	}

	public addEventListener(type: string, listener: () => void): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	public simulateConnectionState(state: RTCPeerConnectionState): void {
		this.connectionState = state;
		this.emit("connectionstatechange");
	}

	public removeEventListener(type: string, listener: () => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	private linkChannelsWith(other: FakeRtcPeerConnection): void {
		this.connectionState = "connected";
		other.connectionState = "connected";

		for (const [channelId, channel] of this.channels.entries()) {
			const counterpart = other.channels.get(channelId);
			if (!counterpart) continue;
			channel.counterpart = counterpart;
			counterpart.counterpart = channel;
			queueMicrotask(() => {
				channel.open();
				counterpart.open();
			});
		}
	}

	private emit(type: string): void {
		const set = this.listeners.get(type);
		if (!set) return;
		for (const listener of [...set]) listener();
	}
}

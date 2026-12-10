import type { FontDataChannel } from "./fontChannel";
import type { PeerSetupOptions } from "./peerSetup";

/**
 * Creates the two ends of one open data channel, for tests of the code that
 * talks over it. Each end delivers what it sends to the other in order, like
 * an ordered data channel.
 */
export function createChannelPair(
	label = "",
): [FakeDataChannel, FakeDataChannel] {
	const left = new FakeDataChannel(label);
	const right = new FakeDataChannel(label);
	left.other = right;
	right.other = left;
	return [left, right];
}

/**
 * Creates a lobby whose other devices the test plays. `onSend` sees each
 * signal this device sends, and `receive` hands this device a signal.
 */
export function createLobby(onSend: (payload: string) => void = () => {}) {
	let deliver: ((signal: { from: string; payload: string }) => void) | null =
		null;
	const sent: { payload: string; to: string | undefined }[] = [];

	const lobby = {
		on: (
			_event: "rtcSignal",
			handler: (signal: { from: string; payload: string }) => void,
		) => {
			deliver = handler;
			return () => {
				deliver = null;
			};
		},
		sendRtcSignal: (payload: string, to?: string) => {
			sent.push({ payload, to });
			onSend(payload);
		},
	} as unknown as PeerSetupOptions["lobby"];

	return {
		lobby,
		sent,
		receive(from: string, payload: string) {
			deliver?.({ from, payload });
		},
	};
}

/** One end of an open data channel made by `createChannelPair`. */
export class FakeDataChannel extends EventTarget implements FontDataChannel {
	public readonly label: string;
	public other: FakeDataChannel | null = null;
	public readonly sent: unknown[] = [];
	public readyState: RTCDataChannelState = "open";
	public bufferedAmount = 0;
	public bufferedAmountLowThreshold = 0;
	public binaryType: BinaryType = "arraybuffer";

	public constructor(label: string) {
		super();
		this.label = label;
	}

	public send(data: string | ArrayBufferView | ArrayBuffer | Blob): void {
		this.sent.push(data);
		const payload = ArrayBuffer.isView(data)
			? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
			: data;
		queueMicrotask(() => {
			if (this.other?.readyState !== "open") return;
			this.other.dispatchEvent(new MessageEvent("message", { data: payload }));
		});
	}

	public close(): void {
		if (this.readyState !== "open") return;
		this.readyState = "closing";
		// Queued behind the messages already sent, as a real channel delivers them first.
		queueMicrotask(() => {
			this.shut();
			this.other?.shut();
		});
	}

	private shut(): void {
		if (this.readyState === "closed") return;
		this.readyState = "closed";
		this.dispatchEvent(new Event("close"));
	}
}

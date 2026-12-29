/**
 * Framing, backpressure control, and shared channel/ICE lifecycle helpers for
 * WebRTC PeerConnections and ordered DataChannels.
 *
 * Browser SCTP stacks cap a single `RTCDataChannel.send()` message (16 KB is
 * safe across engines), while Yjs snapshots and brush presets can run to
 * megabytes. Payloads that exceed the cap are split into numbered chunks and
 * reassembled in order on the other end.
 */

import type { CollaborationEventMap } from "@paplico/core/collaboration";

type ChannelLifecycleTarget = {
	readonly readyState: RTCDataChannelState;
	readonly bufferedAmount: number;
	bufferedAmountLowThreshold: number;
	addEventListener(
		type: string,
		listener: (event: unknown) => void,
		options?: boolean | AddEventListenerOptions,
	): void;
	removeEventListener(
		type: string,
		listener: (event: unknown) => void,
		options?: boolean | EventListenerOptions,
	): void;
};

export interface DataChannelLike extends ChannelLifecycleTarget {
	binaryType: BinaryType;
	send(data: ArrayBufferView | ArrayBuffer): void;
	close(): void;
}

type IceGatheringTarget = {
	readonly iceGatheringState: RTCIceGatheringState;
	readonly localDescription:
		| RTCSessionDescription
		| RTCSessionDescriptionInit
		| null;
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
};

export type ReceiveProgress = NonNullable<
	CollaborationEventMap["receiveProgress"]
>;

export const MAX_SCTP_PAYLOAD_BYTES = 16_000;

const WHOLE_FRAME_TAG = 1;
const CHUNK_FRAME_TAG = 2;
/** 1-byte tag + 4-byte sequenceId + 2-byte chunkIndex + 2-byte totalChunks. */
const CHUNK_HEADER_BYTES = 9;
const BUFFER_HIGH_WATERMARK = 256_000;
const BUFFER_LOW_WATERMARK = 64_000;
/** Hard cap on a single reassembled message (128 MiB) to bound memory growth. */
const MAX_ASSEMBLED_BYTES = 128 * 1024 * 1024;
const ICE_GATHERING_LIMIT_MS = 3_000;
const FLUSH_DRAIN_TIMEOUT_MS = 1_000;

let nextSequenceId = 1;

export class DataChannelAssembler {
	private inFlight: {
		sequenceId: number;
		totalChunks: number;
		nextIndex: number;
		chunks: Uint8Array[];
		totalBytes: number;
	} | null = null;

	/**
	 * Bytes of the chunked message received so far; null between messages. The
	 * total is estimated from the chunk count, as the last chunk is shorter.
	 */
	public get receiveProgress(): ReceiveProgress | null {
		if (!this.inFlight) return null;
		const { chunks, totalBytes, totalChunks } = this.inFlight;
		return {
			receivedBytes: totalBytes,
			totalBytes: chunks[0].byteLength * totalChunks,
		};
	}

	public push(frame: Uint8Array): Uint8Array | null {
		if (frame.byteLength < 1) {
			this.inFlight = null;
			return null;
		}
		const tag = frame[0];

		if (tag === WHOLE_FRAME_TAG) {
			// Ordered sender serialization never interleaves a whole frame inside a
			// multi-chunk sequence unless the earlier sequence aborted mid-flight.
			this.inFlight = null;
			return frame.subarray(1);
		}
		if (tag !== CHUNK_FRAME_TAG || frame.byteLength < CHUNK_HEADER_BYTES) {
			this.inFlight = null;
			return null;
		}

		const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
		const sequenceId = view.getUint32(1);
		const chunkIndex = view.getUint16(5);
		const totalChunks = view.getUint16(7);
		if (totalChunks === 0 || chunkIndex >= totalChunks) {
			this.inFlight = null;
			return null;
		}

		const body = frame.subarray(CHUNK_HEADER_BYTES);

		if (chunkIndex === 0) {
			if (body.byteLength > MAX_ASSEMBLED_BYTES) {
				this.inFlight = null;
				return null;
			}
			this.inFlight = {
				sequenceId,
				totalChunks,
				nextIndex: 1,
				chunks: [body],
				totalBytes: body.byteLength,
			};
		} else {
			if (
				!this.inFlight ||
				this.inFlight.sequenceId !== sequenceId ||
				this.inFlight.totalChunks !== totalChunks ||
				this.inFlight.nextIndex !== chunkIndex ||
				this.inFlight.totalBytes + body.byteLength > MAX_ASSEMBLED_BYTES
			) {
				this.inFlight = null;
				return null;
			}
			this.inFlight.chunks.push(body);
			this.inFlight.totalBytes += body.byteLength;
			this.inFlight.nextIndex++;
		}

		if (this.inFlight.nextIndex < totalChunks) {
			return null;
		}

		const assembled = new Uint8Array(this.inFlight.totalBytes);
		let offset = 0;
		for (const part of this.inFlight.chunks) {
			assembled.set(part, offset);
			offset += part.byteLength;
		}
		this.inFlight = null;
		return assembled;
	}

	public clear(): void {
		this.inFlight = null;
	}
}

export async function sendFramedOnChannel(
	channel: DataChannelLike,
	payload: Uint8Array,
): Promise<void> {
	if (channel.readyState !== "open") return;
	channel.bufferedAmountLowThreshold = BUFFER_LOW_WATERMARK;
	const frames = splitIntoSctpFrames(payload);

	for (const frame of frames) {
		if (channel.readyState !== "open") return;
		if (channel.bufferedAmount > BUFFER_HIGH_WATERMARK) {
			await waitForChannelDrain(channel, BUFFER_LOW_WATERMARK);
			if (channel.readyState !== "open") return;
		}
		channel.send(frame);
	}
}

/**
 * Waits for queued SCTP bytes on `channel` to drain to zero (bounded by a
 * timeout) so `RTCPeerConnection.close()` does not abort farewell frames.
 */
export function flushChannelBuffer(
	channel: ChannelLifecycleTarget,
	timeoutMs = FLUSH_DRAIN_TIMEOUT_MS,
): Promise<void> {
	if (channel.readyState !== "open" || channel.bufferedAmount === 0) {
		return Promise.resolve();
	}
	channel.bufferedAmountLowThreshold = 0;

	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			channel.removeEventListener("bufferedamountlow", handleLow);
			channel.removeEventListener("close", done);
			channel.removeEventListener("error", done);
			resolve();
		};
		const handleLow = () => {
			if (channel.bufferedAmount === 0) done();
		};
		const timer = setTimeout(done, timeoutMs);

		channel.addEventListener("bufferedamountlow", handleLow);
		channel.addEventListener("close", done);
		channel.addEventListener("error", done);
	});
}

export function waitForChannelOpen(
	channel: ChannelLifecycleTarget,
	timeoutMs?: number,
): Promise<void> {
	if (channel.readyState === "open") return Promise.resolve();
	if (channel.readyState !== "connecting") {
		return Promise.reject(new Error("Data channel closed before opening"));
	}

	return new Promise((resolve, reject) => {
		const cleanup = () => {
			if (timer !== null) clearTimeout(timer);
			channel.removeEventListener("open", handleOpen);
			channel.removeEventListener("close", handleClose);
			channel.removeEventListener("error", handleClose);
		};
		const handleOpen = () => {
			cleanup();
			resolve();
		};
		const handleClose = () => {
			cleanup();
			reject(new Error("Data channel closed before opening"));
		};
		const timer =
			timeoutMs !== undefined
				? setTimeout(() => {
						cleanup();
						reject(new Error("Timed out waiting for data channel to open"));
					}, timeoutMs)
				: null;

		channel.addEventListener("open", handleOpen);
		channel.addEventListener("close", handleClose);
		channel.addEventListener("error", handleClose);
	});
}

export function waitForChannelDrain(
	channel: ChannelLifecycleTarget,
	lowWatermark: number,
): Promise<void> {
	if (channel.readyState !== "open" || channel.bufferedAmount <= lowWatermark) {
		return Promise.resolve();
	}

	return new Promise((resolve) => {
		const done = () => {
			channel.removeEventListener("bufferedamountlow", done);
			channel.removeEventListener("close", done);
			channel.removeEventListener("error", done);
			resolve();
		};
		channel.addEventListener("bufferedamountlow", done);
		channel.addEventListener("close", done);
		channel.addEventListener("error", done);
	});
}

export async function gatherLocalSdp(
	peer: IceGatheringTarget,
): Promise<string> {
	await waitForIceGathering(peer);
	return peer.localDescription?.sdp ?? "";
}

function waitForIceGathering(peer: IceGatheringTarget): Promise<void> {
	if (peer.iceGatheringState === "complete") return Promise.resolve();

	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			peer.removeEventListener("icegatheringstatechange", handleChange);
			resolve();
		};
		const handleChange = () => {
			if (peer.iceGatheringState === "complete") done();
		};
		const timer = setTimeout(done, ICE_GATHERING_LIMIT_MS);
		peer.addEventListener("icegatheringstatechange", handleChange);
	});
}

function splitIntoSctpFrames(payload: Uint8Array): Uint8Array[] {
	const maxSingleBody = MAX_SCTP_PAYLOAD_BYTES - 1;
	if (payload.byteLength <= maxSingleBody) {
		const single = new Uint8Array(1 + payload.byteLength);
		single[0] = WHOLE_FRAME_TAG;
		single.set(payload, 1);
		return [single];
	}

	const maxChunkBody = MAX_SCTP_PAYLOAD_BYTES - CHUNK_HEADER_BYTES;
	const totalChunks = Math.ceil(payload.byteLength / maxChunkBody);
	if (totalChunks > 0xffff) {
		throw new Error(
			`Payload too large for SCTP framing: ${payload.byteLength}`,
		);
	}

	const sequenceId = nextSequenceId;
	nextSequenceId = (nextSequenceId + 1) >>> 0 || 1;

	const frames: Uint8Array[] = [];
	for (let index = 0; index < totalChunks; index++) {
		const start = index * maxChunkBody;
		const end = Math.min(start + maxChunkBody, payload.byteLength);
		const slice = payload.subarray(start, end);

		const frame = new Uint8Array(CHUNK_HEADER_BYTES + slice.byteLength);
		frame[0] = CHUNK_FRAME_TAG;
		const view = new DataView(frame.buffer);
		view.setUint32(1, sequenceId);
		view.setUint16(5, index);
		view.setUint16(7, totalChunks);
		frame.set(slice, CHUNK_HEADER_BYTES);
		frames.push(frame);
	}
	return frames;
}

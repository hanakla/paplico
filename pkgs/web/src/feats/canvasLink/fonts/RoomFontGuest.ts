/**
 * RoomFontGuest - asks the device hosting a room for the fonts of its
 * document that this device lacks
 *
 * The fonts travel over a direct WebRTC connection, never through the collab
 * server, which is billed for what passes through it. Each font arrives on a
 * data channel of its own, opened by this device and named by the font's id.
 */

import type { FontFile } from "@paplico/core/typography";
import {
	gatherLocalSdp,
	waitForChannelOpen,
} from "@/feats/canvasLink/rtc/framing";
import { receiveFontFile } from "./fontChannel";
import {
	CONTROL_CHANNEL_LABEL,
	decryptSignal,
	encryptSignal,
	type PeerSetupOptions,
} from "./peerSetup";

type HostConnection = {
	peer: RTCPeerConnection;
	/** Open for as long as the connection works. */
	control: RTCDataChannel;
};

type ConnectionState =
	| { status: "idle" }
	| { status: "connecting"; attempt: Promise<HostConnection | null> }
	| { status: "open"; connection: HostConnection }
	/** No host answered or the connection never opened, at `failedAt`. */
	| { status: "failed"; failedAt: number };

/**
 * How long this device waits for the host to answer its offer. Nobody answers
 * when the host is signed out or signed in to another account, and text waits
 * for this before it falls back to the built-in font.
 */
const ANSWER_TIMEOUT_MS = 6_000;
/** How long this device waits for the answered connection to open. */
const CONNECT_TIMEOUT_MS = 15_000;
/**
 * How long this device stops asking after a failed attempt, so text laid out
 * meanwhile falls back at once instead of waiting again.
 */
const RETRY_COOLDOWN_MS = 60_000;
/** How long this device waits for one font, including the time it takes to arrive. */
const REQUEST_TIMEOUT_MS = 60_000;

export class RoomFontGuest {
	private readonly options: PeerSetupOptions;
	private readonly offSignal: () => void;
	private state: ConnectionState = { status: "idle" };
	/** The answer the attempt in progress waits for. */
	private pendingAnswer: {
		connectionId: string;
		resolve: (sdp: string) => void;
	} | null = null;
	private destroyed = false;

	public constructor(options: PeerSetupOptions) {
		this.options = options;
		this.offSignal = options.lobby.on("rtcSignal", this.handleSignal);
	}

	/**
	 * The file of a font the host's document uses. Null when the host cannot be
	 * reached in time or will not hand it over.
	 */
	public async requestFont(fontId: string): Promise<FontFile | null> {
		if (this.destroyed) return null;

		const connection = await this.openConnection();
		if (!connection) return null;

		const channel = connection.peer.createDataChannel(fontId);
		return withTimeout(receiveFontFile(channel), REQUEST_TIMEOUT_MS).catch(
			(error: unknown) => {
				console.warn(
					`Failed to receive the font "${fontId}" from the room's host:`,
					error,
				);
				channel.close();
				return null;
			},
		);
	}

	/** Closes the connection, so nothing is asked for after this. */
	public destroy(): void {
		if (this.destroyed) return;

		this.destroyed = true;
		this.offSignal();
		if (this.state.status === "open") this.state.connection.peer.close();
	}

	private handleSignal = ({ payload }: { payload: string }): void => {
		void decryptSignal(this.options.roomKey, payload).then((signal) => {
			if (signal?.kind !== "answer") return;
			if (signal.connectionId !== this.pendingAnswer?.connectionId) return;
			this.pendingAnswer.resolve(signal.sdp);
		});
	};

	/**
	 * The connection to the host, set up on the first request. Requests made
	 * meanwhile share the attempt. A lost connection is set up again. A failed
	 * one is tried again after the cooldown, since the host may have arrived by
	 * then.
	 */
	private openConnection(): Promise<HostConnection | null> {
		switch (this.state.status) {
			case "idle":
				return this.connect();
			case "connecting":
				return this.state.attempt;
			case "open": {
				const { connection } = this.state;
				if (connection.control.readyState === "open") {
					return Promise.resolve(connection);
				}
				connection.peer.close();
				return this.connect();
			}
			case "failed":
				if (performance.now() - this.state.failedAt < RETRY_COOLDOWN_MS) {
					return Promise.resolve(null);
				}
				return this.connect();
		}
	}

	private connect(): Promise<HostConnection | null> {
		const attempt = this.connectToHost().then((connection) => {
			this.state = connection
				? { status: "open", connection }
				: { status: "failed", failedAt: performance.now() };
			return connection;
		});
		this.state = { status: "connecting", attempt };
		return attempt;
	}

	/** Offers a connection to whichever device hosts the room. */
	private async connectToHost(): Promise<HostConnection | null> {
		const iceServers = await this.options.getIceServers();
		if (this.destroyed) return null;

		const peer = new RTCPeerConnection({ iceServers });
		const control = peer.createDataChannel(CONTROL_CHANNEL_LABEL);
		const connectionId = crypto.randomUUID();
		const answer = Promise.withResolvers<string>();
		this.pendingAnswer = { connectionId, resolve: answer.resolve };

		try {
			await peer.setLocalDescription(await peer.createOffer());
			const offer = await encryptSignal(this.options.roomKey, {
				connectionId,
				kind: "offer",
				sdp: await gatherLocalSdp(peer),
			});
			if (this.destroyed) throw new Error("Font sharing ended");
			this.options.lobby.sendRtcSignal(offer);

			const sdp = await withTimeout(answer.promise, ANSWER_TIMEOUT_MS);
			await peer.setRemoteDescription({ type: "answer", sdp });
			await waitForChannelOpen(control, CONNECT_TIMEOUT_MS);
			if (this.destroyed) throw new Error("Font sharing ended");

			return { peer, control };
		} catch (error) {
			// Also where a room without a signed-in host of this account ends up.
			console.warn("Failed to connect to the room's host for fonts:", error);
			peer.close();
			return null;
		} finally {
			this.pendingAnswer = null;
		}
	}
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(
		() => timeout.reject(new Error("Timed out")),
		timeoutMs,
	);
	return Promise.race([promise, timeout.promise]).finally(() =>
		clearTimeout(timer),
	);
}

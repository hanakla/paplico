/**
 * What the host and a guest of a room share to set up the WebRTC connection
 * fonts travel on.
 *
 * The offer and the answer go through the account's lobby, which only the
 * account's own devices can enter, so a device signed in to another account
 * never reaches the host. Each one is also encrypted with the room key, so of
 * those devices only the ones in this room can act on it.
 */

import { z } from "zod";
import type { DeviceLobby } from "@/feats/canvasLink/lobby/DeviceLobby";
import { fromBase64, toBase64 } from "@/feats/canvasLink/lobby/keyExchange";
import {
	decryptMessage,
	encryptMessage,
} from "@/feats/canvasLink/room/roomCrypto";
import { parseJson } from "./fontChannel";

/**
 * The label of the channel a guest opens before its offer. An offer without a
 * channel carries no data section, and its opening tells the guest the
 * connection works. Every other channel carries one font, named by its label.
 */
export const CONTROL_CHANNEL_LABEL = "control";

/**
 * How long a device gathers routes before it sends them. Each route sent on
 * its own would be one more message for the lobby, which is billed per message.
 */
const ICE_GATHERING_LIMIT_MS = 3_000;

/** What the host and a guest both need to set up their connection. */
export type PeerSetupOptions = {
	lobby: Pick<DeviceLobby, "on" | "sendRtcSignal">;
	roomKey: CryptoKey;
	getIceServers: () => Promise<RTCIceServer[]>;
};

const signalSchema = z.object({
	/** Tells one guest's connection attempt from another's. */
	connectionId: z.string(),
	kind: z.enum(["offer", "answer"]),
	sdp: z.string(),
});

export type PeerSignal = z.infer<typeof signalSchema>;

/** The lobby payload carrying `signal`. */
export async function encryptSignal(
	roomKey: CryptoKey,
	signal: PeerSignal,
): Promise<string> {
	const encrypted = await encryptMessage(
		roomKey,
		new TextEncoder().encode(JSON.stringify(signal)),
	);
	return toBase64(encrypted);
}

/**
 * The signal a lobby payload carries. Null for a signal of another room, or
 * anything else this room's key cannot read.
 */
export async function decryptSignal(
	roomKey: CryptoKey,
	payload: string,
): Promise<PeerSignal | null> {
	const plaintext = await decryptMessage(roomKey, fromBase64(payload)).catch(
		() => null,
	);
	if (!plaintext) return null;

	return (
		signalSchema.safeParse(parseJson(new TextDecoder().decode(plaintext)))
			.data ?? null
	);
}

/**
 * The description of `peer` with every route gathered, or with what there is
 * once the limit passes.
 */
export async function gatherLocalSdp(peer: RTCPeerConnection): Promise<string> {
	await waitForIceGathering(peer);
	return peer.localDescription?.sdp ?? "";
}

export function waitForOpen(channel: RTCDataChannel): Promise<void> {
	if (channel.readyState === "open") return Promise.resolve();
	// A closed channel fires no more events, so waiting on one would never end.
	if (channel.readyState !== "connecting") {
		return Promise.reject(new Error("Data channel closed before it opened"));
	}

	return new Promise((resolve, reject) => {
		channel.addEventListener("open", () => resolve(), { once: true });
		channel.addEventListener(
			"close",
			() => reject(new Error("Data channel closed before it opened")),
			{ once: true },
		);
	});
}

function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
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

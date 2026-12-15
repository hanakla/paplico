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

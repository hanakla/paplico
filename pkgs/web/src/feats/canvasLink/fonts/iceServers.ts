/**
 * The servers two devices of one account use to find a direct route to each
 * other. The TURN entries relay the connection where no direct route exists,
 * and only a signed-in device is given them.
 */

import { z } from "zod";
import { PARTYSERVER_HOST } from "@/configs";
import { lobbyServerOrigin } from "@/feats/canvasLink/lobby/lobbySocket";

/**
 * Used when the server offers no TURN, as a local one without the key does.
 * Devices behind networks that block direct routes then stay unconnected.
 */
const STUN_ONLY: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

const responseSchema = z.object({
	iceServers: z.array(
		z.object({
			urls: z.union([z.string(), z.array(z.string())]),
			username: z.string().optional(),
			credential: z.string().optional(),
		}),
	),
});

export async function fetchIceServers(
	getToken: () => Promise<string | null>,
): Promise<RTCIceServer[]> {
	const token = await getToken();
	if (!token) return STUN_ONLY;

	try {
		const response = await fetch(
			`${lobbyServerOrigin(PARTYSERVER_HOST)}/turn-credentials`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!response.ok) return STUN_ONLY;

		return (
			responseSchema.safeParse(await response.json()).data?.iceServers ??
			STUN_ONLY
		);
	} catch {
		return STUN_ONLY;
	}
}

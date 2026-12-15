/**
 * ICE (STUN / Cloudflare Realtime TURN) server resolution for WebRTC sessions
 * (CanvasLink rooms, Companion remotes, and local font sharing).
 *
 * TURN credentials issued by `/turn-credentials` carry a 24-hour TTL, so
 * resolved servers are cached in memory per access token to avoid blocking
 * every peer offer/answer on a fresh Worker round-trip.
 */

import { z } from "zod";
import { PARTYSERVER_HOST } from "@/configs";
import { lobbyServerOrigin } from "@/feats/canvasLink/lobby/lobbySocket";

/**
 * Fallback when signed out or when the collab server has no TURN key configured.
 * Devices behind networks that block direct STUN routes cannot connect without TURN.
 */
const STUN_ONLY: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

/** Re-fetch well before the Worker's 24h TURN credential TTL expires. */
const CACHE_TTL_MS = 30 * 60 * 1_000;

const responseSchema = z.object({
	iceServers: z.array(
		z.object({
			urls: z.union([z.string(), z.array(z.string())]),
			username: z.string().optional(),
			credential: z.string().optional(),
		}),
	),
});

let cachedEntry: {
	token: string;
	expiresAt: number;
	promise: Promise<RTCIceServer[]>;
} | null = null;

export async function fetchIceServers(
	getToken: () => Promise<string | null>,
): Promise<RTCIceServer[]> {
	let token: string | null = null;
	try {
		token = await getToken();
	} catch {
		return STUN_ONLY;
	}
	if (!token) return STUN_ONLY;

	const now = Date.now();
	if (
		cachedEntry &&
		cachedEntry.token === token &&
		now < cachedEntry.expiresAt
	) {
		return cachedEntry.promise;
	}

	const requestPromise = requestTurnIceServers(token).then((servers) => {
		// Do not cache a transient failure so the next connection attempt retries.
		if (servers === STUN_ONLY && cachedEntry?.promise === requestPromise) {
			cachedEntry = null;
		}
		return servers;
	});
	cachedEntry = {
		token,
		expiresAt: now + CACHE_TTL_MS,
		promise: requestPromise,
	};
	return requestPromise;
}

async function requestTurnIceServers(token: string): Promise<RTCIceServer[]> {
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

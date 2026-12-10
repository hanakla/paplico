/**
 * Transport to the lobby party, where the devices signed in to one account
 * find each other. Only the account's own session token opens it.
 */

import type { RelaySocket } from "@paplico/core/collaboration";
import PartySocket from "partysocket";

/**
 * The lobby announces a departure as a string naming the connection that went
 * away. Devices only ever send binary, so a string is the lobby speaking.
 */
const PEER_LEFT_PREFIX = "left:";

const LOCALHOST_PATTERN =
	/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::(\d+))?\/?$/;

/**
 * `getToken` is asked again on every reconnect, because a token read once
 * expires under a long-lived socket.
 */
export function createLobbySocket(
	userId: string,
	host: string,
	getToken: () => Promise<string | null>,
): RelaySocket {
	const lobbyHost = resolveLobbyHost(host);
	const socket = new PartySocket({
		host: lobbyHost,
		party: "lobby",
		room: userId,
		query: async () => ({ token: (await getToken()) ?? undefined }),
		protocol: isPlainTextAllowed(lobbyHost) ? "ws" : "wss",
	});
	socket.binaryType = "arraybuffer";

	return {
		get id() {
			return socket.id;
		},
		send: (data) => socket.send(new Uint8Array(data)),
		close: () => socket.close(),
		reconnect: () => socket.reconnect(),
		onMessage: (handler) => {
			socket.addEventListener("message", (event) => {
				if (!(event.data instanceof ArrayBuffer)) return;
				handler(new Uint8Array(event.data));
			});
		},
		onPeerLeft: (handler) => {
			socket.addEventListener("message", (event) => {
				if (typeof event.data !== "string") return;
				if (!event.data.startsWith(PEER_LEFT_PREFIX)) return;
				handler(event.data.slice(PEER_LEFT_PREFIX.length));
			});
		},
		onStatusChange: (handler) => {
			socket.addEventListener("open", () => handler("connected"));
			socket.addEventListener("close", () => handler("disconnected"));
		},
	};
}

/** The HTTP origin of the server the lobby runs on, for its plain requests. */
export function lobbyServerOrigin(host: string): string {
	const lobbyHost = resolveLobbyHost(host);
	return `${isPlainTextAllowed(lobbyHost) ? "http" : "https"}://${lobbyHost}`;
}

/**
 * The session token travels with every request to the lobby's server, so it
 * only goes without TLS to this very machine, and only when the page itself
 * has none: a plain request from an https:// page is blocked as mixed content.
 */
function isPlainTextAllowed(lobbyHost: string): boolean {
	return (
		LOCALHOST_PATTERN.test(lobbyHost) &&
		globalThis.location?.protocol !== "https:"
	);
}

/**
 * A host configured as localhost is only right for the machine that built the
 * page. Another device reached this page over the network, and the lobby is
 * served beside it, so follow the address the page came from.
 */
function resolveLobbyHost(configured: string): string {
	const local = LOCALHOST_PATTERN.exec(configured);
	if (!local) return configured;

	const hostname = globalThis.location?.hostname;
	if (!hostname || LOCALHOST_PATTERN.test(hostname)) return configured;

	return `${hostname}:${local[1] ?? "1999"}`;
}

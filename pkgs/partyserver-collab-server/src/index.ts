/**
 * Worker entry for Paplico collaboration (cloud mode).
 *
 * Routes /parties/main/:room to the document server, /parties/relay/:room to
 * the end-to-end encrypted relay and /parties/lobby/:user to the lobby of one
 * account's devices. The document server and the lobby authenticate at the
 * edge; the relay is gated by the room key its clients hold. /turn-credentials
 * hands a signed-in device the TURN servers to reach its other devices with.
 */

import { routePartykitRequest } from "partyserver";
import { DocumentServer } from "./document";
import { LobbyServer } from "./lobby";
import { handleTurnCredentialsRequest } from "./turnCredentials";

export { DocumentServer } from "./document";
export { LobbyServer } from "./lobby";
export { RelayServer } from "./relay";

export default {
	async fetch(request, env) {
		if (new URL(request.url).pathname === "/turn-credentials") {
			return handleTurnCredentialsRequest(request, env);
		}

		return (
			(await routePartykitRequest(request, env, {
				onBeforeConnect: (req, lobby) => {
					if (lobby.className === "Main") {
						return DocumentServer.onBeforeConnect(req, lobby.name, env);
					}
					if (lobby.className === "Lobby") {
						return LobbyServer.onBeforeConnect(req, lobby.name, env);
					}
				},
				onBeforeRequest: (req, lobby) => {
					// Devices only ever reach the lobby over a socket, and a plain
					// request would wake a lobby up without proving whose it is.
					if (lobby.className === "Lobby") {
						return new Response("Not Found", { status: 404 });
					}
				},
			})) ?? new Response("Not Found", { status: 404 })
		);
	},
} satisfies ExportedHandler<Env>;

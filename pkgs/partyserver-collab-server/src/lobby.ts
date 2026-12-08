/**
 * Lobby party where one account's devices find each other.
 *
 * The room is named after the user, and only that user's session token opens
 * it. What the devices say to each other is theirs to define: they announce
 * the sessions they host and trade public keys, and a session's key crosses
 * only wrapped for the device that asked. Like the relay, nothing is stored.
 */

import { authenticateRequest } from "./auth";
import { RelayServer } from "./relay";

export class LobbyServer extends RelayServer {
	public static async onBeforeConnect(
		request: Request,
		roomId: string,
		env: Env,
	): Promise<Request | Response> {
		const user = await authenticateRequest(request, env);
		if (user instanceof Response) return user;

		if (user.userId !== roomId) {
			return new Response("Not your lobby", { status: 403 });
		}

		return request;
	}
}

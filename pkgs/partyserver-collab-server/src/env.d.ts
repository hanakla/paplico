declare namespace Cloudflare {
	interface Env {
		Main: DurableObjectNamespace<import("./document").DocumentServer>;
		Relay: DurableObjectNamespace<import("./relay").RelayServer>;
		Lobby: DurableObjectNamespace<import("./lobby").LobbyServer>;
		SUPABASE_URL?: string;
		ROOM_SIGNING_SECRET?: string;
		TURN_KEY_ID?: string;
		TURN_KEY_API_TOKEN?: string;
	}
}

type Env = Cloudflare.Env;

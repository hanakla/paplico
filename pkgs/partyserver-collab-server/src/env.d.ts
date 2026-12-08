declare namespace Cloudflare {
	interface Env {
		Main: DurableObjectNamespace<import("./document").DocumentServer>;
		Relay: DurableObjectNamespace<import("./relay").RelayServer>;
		Lobby: DurableObjectNamespace<import("./lobby").LobbyServer>;
		SUPABASE_URL?: string;
		ROOM_SIGNING_SECRET?: string;
	}
}

type Env = Cloudflare.Env;

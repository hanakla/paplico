/**
 * Issues short-lived Cloudflare TURN credentials to a signed-in user.
 *
 * Devices of one account connect to each other directly over WebRTC, and the
 * TURN servers relay that connection only when the two networks cannot reach
 * each other. The TURN key stays on this Worker: anyone holding it could relay
 * traffic billed to this account.
 */

import { authenticateRequest } from "./auth";

/** Long enough to outlast a session in which fonts are handed over. */
const CREDENTIAL_TTL_SECONDS = 86_400;

export async function handleTurnCredentialsRequest(
	request: Request,
	env: Env,
): Promise<Response> {
	const corsHeaders = {
		"Access-Control-Allow-Origin": request.headers.get("Origin") ?? "*",
		"Access-Control-Allow-Methods": "GET, OPTIONS",
		"Access-Control-Allow-Headers": "Authorization",
	};

	if (request.method === "OPTIONS") {
		return new Response(null, { status: 204, headers: corsHeaders });
	}
	if (request.method !== "GET") {
		return new Response("Method not allowed", {
			status: 405,
			headers: corsHeaders,
		});
	}

	const user = await authenticateRequest(request, env);
	if (user instanceof Response) {
		return new Response(user.body, {
			status: user.status,
			headers: corsHeaders,
		});
	}

	// Without a key the devices still connect wherever STUN alone gets through.
	if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
		return new Response("TURN is not configured", {
			status: 404,
			headers: corsHeaders,
		});
	}

	const upstream = await fetch(
		`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ ttl: CREDENTIAL_TTL_SECONDS }),
		},
	);
	if (!upstream.ok) {
		console.error("TURN credential generation failed:", upstream.status);
		return new Response("Failed to generate TURN credentials", {
			status: 502,
			headers: corsHeaders,
		});
	}

	return new Response(await upstream.text(), {
		headers: { ...corsHeaders, "Content-Type": "application/json" },
	});
}

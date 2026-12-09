/**
 * Supabase session verification at the edge, shared by every party that only
 * signed-in users may reach.
 */

import { createRemoteJWKSet, jwtVerify } from "jose";

interface VerifiedUser {
	userId: string;
}

/**
 * Kept across requests so jose's key cache saves a JWKS fetch per connection.
 * SUPABASE_URL is only readable from env, so it is created on first use.
 */
let supabaseJwks: ReturnType<typeof createRemoteJWKSet> | undefined;

/**
 * Reads the session token off the `Authorization` header, or the `token` query
 * parameter for a socket, which cannot set headers. Returns the user it names,
 * or the response that turns the request away.
 */
export async function authenticateRequest(
	request: Request,
	env: Env,
): Promise<VerifiedUser | Response> {
	const token =
		request.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1] ??
		new URL(request.url).searchParams.get("token");

	if (!token) {
		return new Response("Authentication required", { status: 401 });
	}

	if (!env.SUPABASE_URL) {
		console.error("SUPABASE_URL is not set");
		return new Response("Server misconfigured", { status: 500 });
	}

	supabaseJwks ??= createRemoteJWKSet(
		new URL("/auth/v1/.well-known/jwks.json", env.SUPABASE_URL),
	);

	try {
		// Supabase signs every key it hands out with the same keys, and only a
		// signed-in user's session names this audience.
		const { payload } = await jwtVerify(token, supabaseJwks, {
			audience: "authenticated",
		});
		if (!payload.sub) throw new Error("Token names no user");

		return { userId: payload.sub };
	} catch (e) {
		console.error("JWT verification failed:", e);
		return new Response("Invalid authentication token", { status: 403 });
	}
}

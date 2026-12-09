import { isAuthApiError } from "@supabase/supabase-js";
import { z } from "zod";
import { createPublishableClient } from "@/infra/supabase/server";
import { apiHandler } from "@/utils/nextjs";
import { createRateLimiter } from "@/utils/rateLimit";

const bodySchema = z.object({ refresh_token: z.string().min(1) });

/** Supabase error codes that mean the refresh token can never work again. */
const DEAD_SESSION_CODES = new Set([
	"refresh_token_not_found",
	"refresh_token_already_used",
	"session_expired",
	"session_not_found",
	"user_banned",
	"user_not_found",
]);

/**
 * A session renews about once an hour. The limit leaves room for many people
 * behind one address while keeping a loop from spending Supabase's own
 * per-address refresh quota, which every visitor shares through this route.
 */
const isWithinRateLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });

/**
 * Exchanges a refresh token for a new access token and refresh token.
 * Answers 401 when Supabase rejects the refresh token, so the client can tell
 * a dead session apart from a failure worth retrying.
 */
export const { POST, dynamic } = apiHandler({}, async (request) => {
	if (!isWithinRateLimit(request)) {
		return Response.json({ error: "Rate limit exceeded" }, { status: 429 });
	}

	const parsed = bodySchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return Response.json({ error: "Missing refresh_token" }, { status: 400 });
	}

	const { data, error } = await createPublishableClient().auth.refreshSession(
		parsed.data,
	);

	if (error || !data.session) {
		const isRejected =
			isAuthApiError(error) && DEAD_SESSION_CODES.has(error.code ?? "");
		return Response.json(
			{ error: error?.message ?? "Failed to refresh session" },
			{ status: isRejected ? 401 : 502 },
		);
	}

	return Response.json(
		{
			access_token: data.session.access_token,
			refresh_token: data.session.refresh_token,
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
});

import type { NextRequest } from "next/server";

/**
 * Creates a per-IP limiter for one API route: `limit` requests per `windowMs`.
 * The returned function answers whether the request may go ahead. Counts live
 * in memory, so they reset when the server restarts.
 */
export function createRateLimiter({
	limit,
	windowMs,
}: {
	limit: number;
	windowMs: number;
}): (request: NextRequest) => boolean {
	const entries = new Map<string, { count: number; resetAt: number }>();

	return (request) => {
		const ip =
			request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
			"unknown";
		const now = Date.now();
		const entry = entries.get(ip);

		if (!entry || now >= entry.resetAt) {
			entries.set(ip, { count: 1, resetAt: now + windowMs });
			return true;
		}

		if (entry.count >= limit) return false;
		entry.count++;
		return true;
	};
}

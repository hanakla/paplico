/**
 * sessionStore — The signed-in session kept in localStorage: a Supabase access
 * token and the refresh token that renews it.
 */

import { webOrigin } from "@/configs";

type JwtPayload = {
	sub?: string;
	email?: string;
	exp?: number;
	user_metadata?: {
		full_name?: string;
		avatar_url?: string;
		user_name?: string;
		preferred_username?: string;
	};
};

const ACCESS_TOKEN_KEY = "paplico_auth_token";
const REFRESH_TOKEN_KEY = "paplico_auth_refresh_token";
const REFRESH_LOCK_NAME = "paplico_auth_refresh";
/** How long before expiry the access token is renewed. */
const REFRESH_MARGIN_SECONDS = 300;

export function getAccessToken(): string | null {
	return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
	return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function storeAuthTokens(
	accessToken: string,
	refreshToken: string | null,
): void {
	if (refreshToken) {
		localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
	} else {
		localStorage.removeItem(REFRESH_TOKEN_KEY);
	}
	localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
	notifyAuthTokensChanged();
}

export function clearAuthTokens(): void {
	localStorage.removeItem(REFRESH_TOKEN_KEY);
	localStorage.removeItem(ACCESS_TOKEN_KEY);
	notifyAuthTokensChanged();
}

/**
 * Calls `onChange` when the stored tokens change, in this tab or another one.
 * The access token is always written last, so both tokens are in place by then.
 */
export function subscribeAuthTokens(onChange: () => void): () => void {
	const handler = (e: StorageEvent) => {
		// The key is null when the whole storage was cleared.
		if (e.key === ACCESS_TOKEN_KEY || e.key === null) onChange();
	};
	window.addEventListener("storage", handler);
	return () => window.removeEventListener("storage", handler);
}

/**
 * Whether the stored tokens make a session. A refresh token keeps the session
 * alive after its access token has expired.
 */
export function isSessionUsable(
	accessToken: string | null,
	refreshToken: string | null,
): boolean {
	return (
		accessToken !== null &&
		(refreshToken !== null || !isJwtExpired(accessToken))
	);
}

/**
 * Returns an access token that is not about to expire, renewing it first when
 * needed. Returns null when there is no usable session.
 */
export async function getFreshAccessToken(): Promise<string | null> {
	const token = getAccessToken();
	if (token && !isJwtExpired(token, REFRESH_MARGIN_SECONDS)) return token;
	if (!getRefreshToken()) return unexpiredOrNull(token);

	// Supabase rotates the refresh token on use, so two refreshes racing with
	// the same token would invalidate one of them. The lock spans tabs. It is
	// missing on insecure origins, where the renewal runs without it.
	return navigator.locks
		? navigator.locks.request(REFRESH_LOCK_NAME, renewAccessToken)
		: renewAccessToken();
}

export function decodeJwtPayload(token: string): JwtPayload | null {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) return null;
		return JSON.parse(decodeBase64Url(parts[1]));
	} catch {
		return null;
	}
}

/** Whether the token is expired, or will be within `marginSeconds`. */
export function isJwtExpired(token: string, marginSeconds = 0): boolean {
	const payload = decodeJwtPayload(token);
	if (!payload) return true;
	if (typeof payload.exp !== "number") return false;
	return payload.exp - marginSeconds < Date.now() / 1000;
}

async function renewAccessToken(): Promise<string | null> {
	const current = getAccessToken();
	if (current && !isJwtExpired(current, REFRESH_MARGIN_SECONDS)) {
		return current;
	}

	const refreshToken = getRefreshToken();
	if (!refreshToken) return unexpiredOrNull(current);

	const res = await fetch(`${webOrigin()}/api/auth/refresh`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ refresh_token: refreshToken }),
	}).catch(() => null);

	// A sign-out or a new sign-in during the request owns the storage now.
	if (getRefreshToken() !== refreshToken) {
		return unexpiredOrNull(getAccessToken());
	}

	if (res?.status === 401) {
		clearAuthTokens();
		return null;
	}
	if (!res?.ok) return unexpiredOrNull(current);

	const renewed: unknown = await res.json().catch(() => null);
	if (!isTokenPair(renewed)) return unexpiredOrNull(current);

	storeAuthTokens(renewed.access_token, renewed.refresh_token);
	return renewed.access_token;
}

function isTokenPair(
	value: unknown,
): value is { access_token: string; refresh_token: string } {
	return (
		typeof value === "object" &&
		value !== null &&
		"access_token" in value &&
		typeof value.access_token === "string" &&
		"refresh_token" in value &&
		typeof value.refresh_token === "string"
	);
}

function unexpiredOrNull(token: string | null): string | null {
	return token && !isJwtExpired(token) ? token : null;
}

function notifyAuthTokensChanged(): void {
	// StorageEvent doesn't fire in the tab that wrote the value.
	window.dispatchEvent(new StorageEvent("storage", { key: ACCESS_TOKEN_KEY }));
}

function decodeBase64Url(base64url: string): string {
	const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
	const padding = (4 - (base64.length % 4)) % 4;
	const padded = base64 + "=".repeat(padding);
	const binary = atob(padded);
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	return new TextDecoder().decode(bytes);
}

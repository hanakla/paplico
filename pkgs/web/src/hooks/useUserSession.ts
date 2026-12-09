"use client";

/**
 * useUserSession - Application abstraction layer for auth state.
 *
 * All auth operations go through API routes — no direct Supabase client usage.
 *
 * Environment routing:
 * - Cloud → useUserSessionCloud. Sign-in opens the system browser in Tauri
 *   (OAuth via deep link) and a popup in the browser (OAuth via API routes)
 * - Non-cloud → useUserSessionLocal (no-op)
 */

import { useMemo, useSyncExternalStore } from "react";
import { webOrigin } from "@/configs";
import type { OAuthStrategy } from "@/feats/auth/oauthProviders";
import {
	clearAuthTokens,
	decodeJwtPayload,
	getAccessToken,
	getFreshAccessToken,
	getRefreshToken,
	isSessionUsable,
	storeAuthTokens,
	subscribeAuthTokens,
} from "@/feats/auth/sessionStore";
import { clearPending, tauriAuthenticate } from "@/feats/auth/tauriAuth";
import { IS_TAURI_ENV } from "@/utils/platform";

const isCloudMode = process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud";

type UserSession = {
	isSignedIn: boolean;
	user: {
		id: string | null;
		fullName: string | null;
		username: string | null;
		imageUrl: string | null;
		primaryEmail: string | null;
	} | null;
	signOut: () => Promise<void>;
	getToken: () => Promise<string | null>;
	authenticate: (strategy: OAuthStrategy) => Promise<void>;
	deleteAccount: () => Promise<void>;
};

const NOOP_ASYNC = () => Promise.resolve();

const EMPTY_SESSION: UserSession = {
	isSignedIn: false,
	user: null,
	signOut: NOOP_ASYNC,
	getToken: () => Promise.resolve(null),
	authenticate: NOOP_ASYNC,
	deleteAccount: NOOP_ASYNC,
};

function useUserSessionCloud(): UserSession {
	const { isSignedIn, user } = useStoredSession();

	return useMemo(
		(): UserSession => ({
			isSignedIn,
			user,
			signOut,
			getToken: getFreshAccessToken,
			authenticate: IS_TAURI_ENV
				? authenticateInSystemBrowser
				: authenticateInPopup,
			deleteAccount,
		}),
		[isSignedIn, user],
	);
}

function useUserSessionLocal(): UserSession {
	return EMPTY_SESSION;
}

export const useUserSession: () => UserSession = isCloudMode
	? useUserSessionCloud
	: useUserSessionLocal;

/** The stored session as React state. */
function useStoredSession(): Pick<UserSession, "isSignedIn" | "user"> {
	const token = useSyncExternalStore(
		subscribeAuthTokens,
		getAccessToken,
		() => null,
	);
	const refreshToken = useSyncExternalStore(
		subscribeAuthTokens,
		getRefreshToken,
		() => null,
	);

	const isSignedIn = isSessionUsable(token, refreshToken);
	const user = useMemo(
		() => (isSignedIn && token ? decodeJwtUser(token) : null),
		[isSignedIn, token],
	);

	return { isSignedIn, user };
}

async function signOut(): Promise<void> {
	const token = await getFreshAccessToken();
	clearPending();
	clearAuthTokens();
	if (!token) return;

	// Ends the session on the server so its refresh token stops working. The
	// user is signed out here either way.
	await fetch(`${webOrigin()}/api/auth/sign-out`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}` },
	}).catch(() => null);
}

async function deleteAccount(): Promise<void> {
	const token = await getFreshAccessToken();
	if (!token) throw new Error("No usable session to delete the account with");
	await fetch(`${webOrigin()}/api/auth/delete-account`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}` },
	});
	clearAuthTokens();
}

function decodeJwtUser(token: string): UserSession["user"] {
	const payload = decodeJwtPayload(token);
	if (!payload?.sub) return null;

	const meta = payload.user_metadata;
	return {
		id: payload.sub,
		fullName: meta?.full_name ?? null,
		username: meta?.preferred_username ?? meta?.user_name ?? payload.sub,
		imageUrl: `${webOrigin()}/api/user/${payload.sub}/avatar`,
		primaryEmail: payload.email ?? null,
	};
}

async function authenticateInPopup(strategy: OAuthStrategy): Promise<void> {
	if (isSessionUsable(getAccessToken(), getRefreshToken())) return;

	const origin = window.location.origin;

	// Open popup synchronously in click handler to avoid popup blockers
	const popup = window.open("", "_blank", "width=500,height=600");
	if (!popup) return;

	const res = await fetch(
		`/api/auth/oauth?provider=${strategy}&callback=popup&state=browser`,
	);

	if (!res.ok) {
		popup.close();
		return;
	}

	const { url } = (await res.json()) as { url: string };
	if (!url) {
		popup.close();
		return;
	}

	popup.location = url;

	await new Promise<void>((resolve, reject) => {
		const closedPoll = setInterval(() => {
			if (popup.closed) {
				clearInterval(closedPoll);
				window.removeEventListener("message", handler);
				reject(new Error("Popup closed by user"));
			}
		}, 500);

		const handler = (e: MessageEvent) => {
			if (e.origin === origin && e.data?.type === "supabase-auth-complete") {
				clearInterval(closedPoll);
				window.removeEventListener("message", handler);
				const authToken = e.data.token as string | undefined;
				if (authToken) {
					storeAuthTokens(
						authToken,
						(e.data.refreshToken as string | null | undefined) ?? null,
					);
				}
				resolve();
			}
		};
		window.addEventListener("message", handler);
	}).catch(() => {
		// User closed the popup before completing auth
	});
}

async function authenticateInSystemBrowser(
	strategy: OAuthStrategy,
): Promise<void> {
	await tauriAuthenticate(strategy, webOrigin());
}

"use client";

/**
 * The lobby of the signed-in account, as the app sees it: which other devices
 * host a session, and a way in to one of them.
 *
 * `useDeviceLobbyHost` owns the connection and runs once, at the page. It stays
 * connected for as long as the account is signed in.
 */

import { parseSessionCode } from "@paplico/core/collaboration";
import { useEffect, useRef, useState } from "react";
import { proxy, useSnapshot } from "valtio";
import {
	DeviceLobby,
	type LobbyDevice,
} from "@/feats/canvasLink/lobby/DeviceLobby";
import type { SessionSecret } from "@/feats/canvasLink/lobby/keyExchange";
import type { SessionKind } from "@/feats/canvasLink/lobby/lobbyProtocol";
import { useUserSession } from "@/hooks/useUserSession";
import { companionHostState } from "@/organisms/CompanionHost";
import { describeDevice } from "@/utils/platform";

/** A session another device of the account hosts, as one row of a list. */
export type LobbySession = {
	deviceId: string;
	deviceName: string;
	documentName?: string;
	kind: SessionKind;
};

const lobbyState = proxy({
	devices: [] as LobbyDevice[],
});

let activeLobby: DeviceLobby | null = null;

/**
 * Keeps this device in the account's lobby while signed in, and returns the
 * lobby, which is null while signed out.
 * `roomInviteUrl` is the invite of the encrypted session this device hosts.
 */
export function useDeviceLobbyHost(
	roomInviteUrl: string | null,
	documentName?: string,
): DeviceLobby | null {
	const session = useUserSession();
	const { adhocUrl } = useSnapshot(companionHostState);

	const userId = session.isSignedIn ? (session.user?.id ?? null) : null;

	// Read when the socket reconnects, long after the render that created it.
	const getTokenRef = useRef(session.getToken);
	getTokenRef.current = session.getToken;

	const [lobby, setLobby] = useState<DeviceLobby | null>(null);

	useEffect(() => {
		if (!userId) return;

		const created = new DeviceLobby({
			userId,
			getToken: () => getTokenRef.current(),
			deviceName: describeDevice(),
		});
		created.on("devices", (devices) => {
			lobbyState.devices = devices;
		});
		activeLobby = created;
		setLobby(created);

		return () => {
			created.destroy();
			activeLobby = null;
			setLobby(null);
			lobbyState.devices = [];
		};
	}, [userId]);

	useEffect(() => {
		lobby?.setHostedSessions(
			{
				room: sessionSecret(roomInviteUrl, "room") ?? undefined,
				companion: sessionSecret(adhocUrl, "companion") ?? undefined,
			},
			documentName,
		);
	}, [lobby, roomInviteUrl, adhocUrl, documentName]);

	return lobby;
}

/** The sessions of the given kinds that other devices of the account host. */
export function useLobbySessions(
	kinds: readonly SessionKind[],
): LobbySession[] {
	const { devices } = useSnapshot(lobbyState);

	return devices.flatMap((device) =>
		device.kinds
			.filter((kind) => kinds.includes(kind))
			.map((kind) => ({
				deviceId: device.id,
				deviceName: device.name,
				documentName: device.documentName,
				kind,
			})),
	);
}

/** Asks the device hosting a listed session for the way in. */
export async function requestLobbySessionSecret(
	session: LobbySession,
): Promise<SessionSecret | null> {
	return (
		(await activeLobby?.requestSecret(session.deviceId, session.kind)) ?? null
	);
}

/** The room and key a session's link carries, when it is of the given kind. */
function sessionSecret(
	url: string | null,
	kind: SessionKind,
): SessionSecret | null {
	const code = url ? parseSessionCode(url) : null;
	if (code?.kind !== kind) return null;

	return { roomId: code.roomId, encodedKey: code.encodedKey };
}

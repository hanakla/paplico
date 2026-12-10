"use client";

/**
 * Runs room font sharing for the encrypted room this device is in, as its
 * host or as a guest.
 *
 * It runs only while this device is signed in, since the account's lobby is
 * what proves the other device belongs to the same account.
 */

import type { Paplico } from "@paplico/core";
import { useEffect, useRef } from "react";
import { startRoomFontSharing } from "@/feats/canvasLink/fonts";
import type { DeviceLobby } from "@/feats/canvasLink/lobby/DeviceLobby";
import { getEncryptedRoomCredentials } from "@/hooks/useCollab";
import { useUserSession } from "@/hooks/useUserSession";

export function useRoomFontSharing(
	paplico: Paplico | null,
	lobby: DeviceLobby | null,
	room: {
		connectedRoomId: string | null;
		isRoomOwner: boolean;
		isEncryptedRoom: boolean;
	},
): void {
	const session = useUserSession();
	// Read whenever credentials are fetched, long after this render.
	const getTokenRef = useRef(session.getToken);
	getTokenRef.current = session.getToken;

	const { connectedRoomId, isRoomOwner, isEncryptedRoom } = room;

	useEffect(() => {
		if (!paplico || !lobby || !connectedRoomId || !isEncryptedRoom) return;
		const credentials = getEncryptedRoomCredentials();
		if (credentials?.roomId !== connectedRoomId) return;

		return startRoomFontSharing({
			paplico,
			lobby,
			roomKey: credentials.roomKey,
			isHost: isRoomOwner,
			getToken: () => getTokenRef.current(),
		});
	}, [paplico, lobby, connectedRoomId, isRoomOwner, isEncryptedRoom]);
}

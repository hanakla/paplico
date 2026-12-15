/**
 * Hands the fonts of an encrypted room's document between the account's own
 * devices in it: the host hands them out, and a guest asks for those it lacks.
 */

import type { Paplico } from "@paplico/core";
import type { DeviceLobby } from "@/feats/canvasLink/lobby/DeviceLobby";
import { fetchIceServers } from "@/feats/canvasLink/rtc/iceServers";
import { E2EEFontLoader } from "./E2EEFontLoader";
import { RoomFontGuest } from "./RoomFontGuest";
import { RoomFontHost } from "./RoomFontHost";

export { E2EEFontLoader } from "./E2EEFontLoader";

/**
 * Starts handing fonts over in the room `roomKey` encrypts, as its host or as
 * a guest. Returns the function that stops it.
 */
export function startRoomFontSharing({
	paplico,
	lobby,
	roomKey,
	isHost,
	getToken,
}: {
	paplico: Paplico;
	/** The account's lobby, which only the account's own devices can enter. */
	lobby: DeviceLobby;
	roomKey: CryptoKey;
	isHost: boolean;
	/** The signed-in session's token, which the TURN credentials are issued for. */
	getToken: () => Promise<string | null>;
}): () => void {
	const peerSetup = {
		lobby,
		roomKey,
		getIceServers: () => fetchIceServers(getToken),
	};

	if (isHost) {
		const host = new RoomFontHost({
			...peerSetup,
			getDocument: () => paplico.uiState.document,
			loadLocalFont: (fontId) =>
				paplico.fonts.loadFont({ loaderId: "local", fontId }),
		});
		return () => host.destroy();
	}

	const guest = new RoomFontGuest(peerSetup);
	const loader = paplico.fonts.loaders.get("local");
	if (loader instanceof E2EEFontLoader) loader.setRoomFontSource(guest);

	return () => {
		if (loader instanceof E2EEFontLoader) loader.setRoomFontSource(null);
		guest.destroy();
	};
}

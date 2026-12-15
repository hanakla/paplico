/**
 * RoomFontHost - hands the fonts of the document this device hosts to the
 * account's other devices in the room
 *
 * The fonts travel over a direct WebRTC connection, never through the collab
 * server, which is billed for what passes through it. A guest opens one data
 * channel per font, named by the font's id, and this device answers on it.
 */

import type { Document } from "@paplico/core/schema";
import type { FontFile, LoadedFont } from "@paplico/core/typography";
import {
	gatherLocalSdp,
	waitForChannelOpen,
} from "@/feats/canvasLink/rtc/framing";
import { sendFontFile } from "./fontChannel";
import {
	allowsEmbedding,
	isLocalFontUsedInDocument,
} from "./fontSharingPolicy";
import {
	CONTROL_CHANNEL_LABEL,
	decryptSignal,
	encryptSignal,
	type PeerSetupOptions,
	type PeerSignal,
} from "./peerSetup";

type RoomFontHostOptions = PeerSetupOptions & {
	getDocument: () => Pick<Document, "objects">;
	/** Loads a font installed on this device. */
	loadLocalFont: (fontId: string) => Promise<LoadedFont | null>;
};

export class RoomFontHost {
	private readonly options: RoomFontHostOptions;
	private readonly offSignal: () => void;
	/** One connection per guest that set one up. */
	private readonly peers = new Set<RTCPeerConnection>();
	private destroyed = false;

	public constructor(options: RoomFontHostOptions) {
		this.options = options;
		this.offSignal = options.lobby.on("rtcSignal", this.handleSignal);
	}

	/** Closes every connection, so nothing is handed over after this. */
	public destroy(): void {
		if (this.destroyed) return;

		this.destroyed = true;
		this.offSignal();
		for (const peer of this.peers) peer.close();
		this.peers.clear();
	}

	private handleSignal = ({
		from,
		payload,
	}: {
		from: string;
		payload: string;
	}): void => {
		void decryptSignal(this.options.roomKey, payload).then((signal) => {
			if (signal?.kind !== "offer" || this.destroyed) return;
			return this.answerGuest(from, signal);
		});
	};

	/** Accepts a guest's offer and serves the fonts it asks for. */
	private async answerGuest(
		guestDevice: string,
		offer: PeerSignal,
	): Promise<void> {
		const iceServers = await this.options.getIceServers();
		if (this.destroyed) return;

		const peer = new RTCPeerConnection({ iceServers });
		this.peers.add(peer);
		peer.addEventListener("connectionstatechange", () => {
			if (
				peer.connectionState !== "failed" &&
				peer.connectionState !== "closed"
			) {
				return;
			}
			peer.close();
			this.peers.delete(peer);
		});

		// One font at a time, so a guest asking for several does not have
		// every one of them read into memory at once.
		let serving = Promise.resolve();
		peer.addEventListener("datachannel", ({ channel }) => {
			if (channel.label === CONTROL_CHANNEL_LABEL) return;
			serving = serving.then(() => this.serveFont(channel));
		});

		try {
			await peer.setRemoteDescription({ type: "offer", sdp: offer.sdp });
			await peer.setLocalDescription(await peer.createAnswer());
			const answer = await encryptSignal(this.options.roomKey, {
				connectionId: offer.connectionId,
				kind: "answer",
				sdp: await gatherLocalSdp(peer),
			});
			if (this.destroyed) return;
			this.options.lobby.sendRtcSignal(answer, guestDevice);
		} catch (error) {
			console.error("Failed to answer a room guest's font connection:", error);
			peer.close();
			this.peers.delete(peer);
		}
	}

	/** Answers on a channel the guest opened for the font its label names. */
	private async serveFont(channel: RTCDataChannel): Promise<void> {
		if (this.destroyed) return;

		try {
			await waitForChannelOpen(channel, 10_000);
			await sendFontFile(channel, await this.loadServableFont(channel.label));
		} catch (error) {
			// The guest gives up on this font on its own once it waited long enough.
			console.error(
				`Failed to hand the font "${channel.label}" to a room guest:`,
				error,
			);
		}
	}

	/** The file of a font this device may hand over, or null. */
	private async loadServableFont(fontId: string): Promise<FontFile | null> {
		// Checked at every request: the guest may ask for any name, and only
		// the fonts the document is set in are the room's business.
		if (!isLocalFontUsedInDocument(this.options.getDocument(), fontId)) {
			return null;
		}

		// Answering null lets the guest fall back at once instead of waiting
		// out its timeout.
		const font = await this.options
			.loadLocalFont(fontId)
			.catch((error: unknown) => {
				console.error(
					`Failed to load the font "${fontId}" a room guest asked for:`,
					error,
				);
				return null;
			});
		if (!font || !allowsEmbedding(font)) return null;

		return {
			data: font.data,
			metadata: {
				family: font.metadata.family,
				fullName: font.metadata.fullName,
				postScriptName: font.metadata.postScriptName,
				style: font.metadata.style,
				weight: font.metadata.weight,
			},
			// The name LocalFontsLoader registers each face under.
			cssFamily: font.metadata.postScriptName,
		};
	}
}

import type { FontFile } from "@paplico/core/typography";
import { generateRoomKey } from "@/feats/canvasLink/room/roomCrypto";
import { sendFontFile } from "./fontChannel";
import {
	CONTROL_CHANNEL_LABEL,
	decryptSignal,
	encryptSignal,
	type PeerSetupOptions,
} from "./peerSetup";
import { RoomFontGuest } from "./RoomFontGuest";
import {
	createChannelPair,
	createLobby,
	type FakeDataChannel,
} from "./testPeers";

/** Font channels a test has already played the host on. */
const servedChannels = new WeakSet<FakeDataChannel>();

describe("RoomFontGuest", () => {
	let roomKey: CryptoKey;

	beforeEach(async () => {
		roomKey = await generateRoomKey();
		FakePeerConnection.created = [];
		vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("should receive a font the host hands over on a channel named by its id", async () => {
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		const received = guest.requestFont("NotoSansJP-Regular");
		const channel = await nextFontChannel();
		await serveFont(channel, fontFile("NotoSansJP-Regular"));

		const file = await received;
		expect(channel.label).toBe("NotoSansJP-Regular");
		expect(file?.metadata.postScriptName).toBe("NotoSansJP-Regular");
		expect(new Uint8Array(file?.data ?? new ArrayBuffer(0))).toEqual(
			new Uint8Array(fontFile("NotoSansJP-Regular").data),
		);
	});

	it("should return null when the host will not hand the font over", async () => {
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		const received = guest.requestFont("NotoSansJP-Regular");
		await serveFont(await nextFontChannel(), null);

		expect(await received).toBeNull();
	});

	it("should share one connection among fonts asked for at once", async () => {
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		const first = guest.requestFont("Font-A");
		const second = guest.requestFont("Font-B");
		await serveFont(await nextFontChannel("Font-A"), fontFile("Font-A"));
		await serveFont(await nextFontChannel("Font-B"), fontFile("Font-B"));

		expect((await first)?.metadata.postScriptName).toBe("Font-A");
		expect((await second)?.metadata.postScriptName).toBe("Font-B");
		expect(host.offers).toHaveLength(1);
		expect(FakePeerConnection.created).toHaveLength(1);
	});

	it("should give up when no host answers", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = createHost(roomKey, { answerKey: null });
		const guest = new RoomFontGuest(host.options);

		const received = guest.requestFont("Font-A");
		await vi.waitFor(() => expect(host.offers).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(6_000);

		expect(await received).toBeNull();
		expect(host.offers).toHaveLength(1);
	});

	it("should ignore an answer that another room's key encrypted", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = createHost(roomKey, { answerKey: await generateRoomKey() });
		const guest = new RoomFontGuest(host.options);

		const received = guest.requestFont("Font-A");
		await vi.waitFor(() => expect(host.offers).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(6_000);

		expect(await received).toBeNull();
	});

	it("should not ask the host again until a minute has passed since it failed", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = createHost(roomKey, { answerKey: null });
		const guest = new RoomFontGuest(host.options);

		const failed = guest.requestFont("Font-A");
		await vi.waitFor(() => expect(host.offers).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(6_000);
		await failed;

		expect(await guest.requestFont("Font-A")).toBeNull();
		expect(host.offers).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(60_000);
		void guest.requestFont("Font-A");
		await vi.waitFor(() => expect(host.offers).toHaveLength(2));
	});

	it("should connect again when the connection to the host was lost", async () => {
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		const first = guest.requestFont("Font-A");
		await serveFont(await nextFontChannel(), fontFile("Font-A"));
		await first;
		FakePeerConnection.created[0].close();

		const second = guest.requestFont("Font-A");
		await serveFont(await nextFontChannel(), fontFile("Font-A"));

		expect((await second)?.metadata.postScriptName).toBe("Font-A");
		expect(host.offers).toHaveLength(2);
		expect(FakePeerConnection.created).toHaveLength(2);
	});

	it("should give up on a font the host never sends", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		const received = guest.requestFont("Font-A");
		const channel = await nextFontChannel();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(await received).toBeNull();
		expect(channel.readyState).toBe("closed");
	});

	it("should not ask for anything once destroyed", async () => {
		const host = createHost(roomKey, { answerKey: roomKey });
		const guest = new RoomFontGuest(host.options);

		guest.destroy();

		expect(await guest.requestFont("Font-A")).toBeNull();
		expect(host.offers).toHaveLength(0);
	});
});

/**
 * Plays the host's side of the lobby: answers each offer the guest sends with
 * an answer encrypted by `answerKey`, or stays silent when it is null.
 */
function createHost(
	roomKey: CryptoKey,
	{ answerKey }: { answerKey: CryptoKey | null },
) {
	const host = createLobby((payload) => {
		if (!answerKey) return;
		void decryptSignal(roomKey, payload).then(async (offer) => {
			if (!offer) return;
			const answer = await encryptSignal(answerKey, {
				connectionId: offer.connectionId,
				kind: "answer",
				sdp: "host-answer",
			});
			host.receive("host-device", answer);
		});
	});

	return {
		offers: host.sent,
		options: {
			lobby: host.lobby,
			roomKey,
			getIceServers: async () => [],
		} satisfies PeerSetupOptions,
	};
}

/** The channel the guest opened for a font, once it has opened one. */
async function nextFontChannel(label?: string): Promise<FakeDataChannel> {
	return vi.waitFor(() => {
		const channel = FakePeerConnection.created
			.flatMap((peer) => peer.channels)
			.find(
				(candidate) =>
					candidate.label !== CONTROL_CHANNEL_LABEL &&
					!servedChannels.has(candidate) &&
					(label === undefined || candidate.label === label),
			);
		if (!channel) throw new Error("The guest opened no font channel yet");
		servedChannels.add(channel);
		return channel;
	});
}

/** Sends `file` to the guest's channel from the host's end of it. */
async function serveFont(
	channel: FakeDataChannel,
	file: FontFile | null,
): Promise<void> {
	if (!channel.other) throw new Error("The channel has no host end");
	await sendFontFile(channel.other, file);
}

function fontFile(postScriptName: string): FontFile {
	return {
		data: new Uint8Array([1, 2, 3, 4, 5]).buffer,
		metadata: {
			family: postScriptName,
			fullName: postScriptName,
			postScriptName,
			style: "Regular",
			weight: 400,
		},
		cssFamily: postScriptName,
	};
}

/** Stands in for the guest's connection to the host, whose channels open at once. */
class FakePeerConnection {
	public static created: FakePeerConnection[] = [];

	public readonly channels: FakeDataChannel[] = [];
	public readonly iceGatheringState = "complete";
	public localDescription: RTCSessionDescriptionInit | null = null;

	public constructor() {
		FakePeerConnection.created.push(this);
	}

	public createDataChannel(label: string): FakeDataChannel {
		const [guestEnd] = createChannelPair(label);
		this.channels.push(guestEnd);
		return guestEnd;
	}

	public async createOffer(): Promise<RTCSessionDescriptionInit> {
		return { type: "offer", sdp: "guest-offer" };
	}

	public async setLocalDescription(
		description: RTCSessionDescriptionInit,
	): Promise<void> {
		this.localDescription = description;
	}

	public async setRemoteDescription(): Promise<void> {}

	public close(): void {
		for (const channel of this.channels) channel.close();
	}

	public addEventListener(): void {}

	public removeEventListener(): void {}
}

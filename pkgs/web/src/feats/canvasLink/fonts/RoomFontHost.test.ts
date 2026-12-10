import type { Document } from "@paplico/core/schema";
import type { LoadedFont } from "@paplico/core/typography";
import { generateRoomKey } from "@/feats/canvasLink/room/roomCrypto";
import { receiveFontFile } from "./fontChannel";
import { decryptSignal, encryptSignal } from "./peerSetup";
import { RoomFontHost } from "./RoomFontHost";
import { createChannelPair, createLobby } from "./testPeers";

describe("RoomFontHost", () => {
	let roomKey: CryptoKey;

	beforeEach(async () => {
		roomKey = await generateRoomKey();
		FakePeerConnection.created = [];
		vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("should answer a guest's offer only to that guest", async () => {
		const lobby = createLobby();
		new RoomFontHost(hostOptions(lobby, roomKey));

		await sendOffer(lobby, "guest-device", roomKey, "connection-1");

		const [sent] = await vi.waitFor(() => {
			expect(lobby.sent).toHaveLength(1);
			return lobby.sent;
		});
		const answer = await decryptSignal(roomKey, sent.payload);
		expect(sent.to).toBe("guest-device");
		expect(answer?.kind).toBe("answer");
		expect(answer?.connectionId).toBe("connection-1");
	});

	it("should ignore an offer that another room's key encrypted", async () => {
		const lobby = createLobby();
		new RoomFontHost(hostOptions(lobby, roomKey));

		await sendOffer(
			lobby,
			"guest-device",
			await generateRoomKey(),
			"connection-1",
		);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(lobby.sent).toHaveLength(0);
		expect(FakePeerConnection.created).toHaveLength(0);
	});

	it("should hand over a font the document uses", async () => {
		const lobby = createLobby();
		new RoomFontHost(
			hostOptions(lobby, roomKey, {
				loadLocalFont: async (fontId) => installedFont(fontId),
			}),
		);

		const peer = await connectGuest(lobby, roomKey);
		const file = await askForFont(peer, "UsedFont-Regular");

		expect(file?.metadata.postScriptName).toBe("UsedFont-Regular");
		expect(file?.cssFamily).toBe("UsedFont-Regular");
		expect(new Uint8Array(file?.data ?? new ArrayBuffer(0))).toEqual(
			new Uint8Array([1, 2, 3, 4, 5]),
		);
	});

	it("should not even load a font the document does not use", async () => {
		const lobby = createLobby();
		const loadLocalFont = vi.fn(async (fontId: string) =>
			installedFont(fontId),
		);
		new RoomFontHost(hostOptions(lobby, roomKey, { loadLocalFont }));

		const peer = await connectGuest(lobby, roomKey);

		expect(await askForFont(peer, "SomeOtherFont")).toBeNull();
		expect(loadLocalFont).not.toHaveBeenCalled();
	});

	it("should refuse a font whose license forbids embedding", async () => {
		const lobby = createLobby();
		new RoomFontHost(
			hostOptions(lobby, roomKey, {
				loadLocalFont: async (fontId) =>
					installedFont(fontId, { noEmbedding: true }),
			}),
		);

		const peer = await connectGuest(lobby, roomKey);

		expect(await askForFont(peer, "UsedFont-Regular")).toBeNull();
	});

	it("should answer null and log when the font cannot be loaded", async () => {
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
		const lobby = createLobby();
		new RoomFontHost(
			hostOptions(lobby, roomKey, {
				loadLocalFont: async () => {
					throw new Error("Font not found");
				},
			}),
		);

		const peer = await connectGuest(lobby, roomKey);

		expect(await askForFont(peer, "UsedFont-Regular")).toBeNull();
		expect(consoleError).toHaveBeenCalled();
	});

	it("should load the next font only after the previous one was handed over", async () => {
		const lobby = createLobby();
		const loading = Promise.withResolvers<LoadedFont>();
		const loadLocalFont = vi
			.fn<(fontId: string) => Promise<LoadedFont | null>>()
			.mockReturnValueOnce(loading.promise)
			.mockImplementation(async (fontId) => installedFont(fontId));
		new RoomFontHost(hostOptions(lobby, roomKey, { loadLocalFont }));

		const peer = await connectGuest(lobby, roomKey);
		const first = askForFont(peer, "UsedFont-Regular");
		const second = askForFont(peer, "UsedFont-Bold");
		await vi.waitFor(() => expect(loadLocalFont).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(loadLocalFont).toHaveBeenCalledTimes(1);

		loading.resolve(installedFont("UsedFont-Regular"));

		expect((await first)?.metadata.postScriptName).toBe("UsedFont-Regular");
		expect((await second)?.metadata.postScriptName).toBe("UsedFont-Bold");
	});

	it("should close every connection and answer no offer once destroyed", async () => {
		const lobby = createLobby();
		const host = new RoomFontHost(hostOptions(lobby, roomKey));
		const peer = await connectGuest(lobby, roomKey);

		host.destroy();
		await sendOffer(lobby, "another-guest", roomKey, "connection-2");
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(peer.closed).toBe(true);
		expect(lobby.sent).toHaveLength(1);
	});
});

/** Sends the host an offer that `key` encrypts, as a guest does. */
async function sendOffer(
	lobby: ReturnType<typeof createLobby>,
	from: string,
	key: CryptoKey,
	connectionId: string,
) {
	const payload = await encryptSignal(key, {
		connectionId,
		kind: "offer",
		sdp: "guest-offer",
	});
	lobby.receive(from, payload);
}

function hostOptions(
	{ lobby }: ReturnType<typeof createLobby>,
	roomKey: CryptoKey,
	{
		loadLocalFont = async (fontId) => installedFont(fontId),
	}: {
		loadLocalFont?: (fontId: string) => Promise<LoadedFont | null>;
	} = {},
) {
	return {
		lobby,
		roomKey,
		getIceServers: async () => [],
		getDocument: () => documentUsing(["UsedFont-Regular", "UsedFont-Bold"]),
		loadLocalFont,
	};
}

/** Offers a connection as a guest and waits for the host to answer it. */
async function connectGuest(
	lobby: ReturnType<typeof createLobby>,
	roomKey: CryptoKey,
): Promise<FakePeerConnection> {
	await sendOffer(lobby, "guest-device", roomKey, "connection-1");
	await vi.waitFor(() => expect(lobby.sent).toHaveLength(1));
	return FakePeerConnection.created[0];
}

/** Opens a channel named by `fontId`, as a guest does, and reads the reply. */
function askForFont(peer: FakePeerConnection, fontId: string) {
	const [hostEnd, guestEnd] = createChannelPair(fontId);
	const received = receiveFontFile(guestEnd);
	peer.dispatchEvent(
		Object.assign(new Event("datachannel"), { channel: hostEnd }),
	);
	return received;
}

function documentUsing(fontIds: string[]): Pick<Document, "objects"> {
	const text = {
		id: "text-1",
		type: "text",
		defaultStyle: { fontSource: { loaderId: "local", fontId: fontIds[0] } },
		content: {
			paragraphs: [
				{
					runs: fontIds.map((fontId) => ({
						text: "a",
						style: { fontSource: { loaderId: "local", fontId } },
					})),
				},
			],
		},
	};
	return { objects: { [text.id]: text } } as unknown as Pick<
		Document,
		"objects"
	>;
}

function installedFont(
	postScriptName: string,
	fsType: { noEmbedding?: boolean } = {},
): LoadedFont {
	return {
		data: new Uint8Array([1, 2, 3, 4, 5]).buffer,
		metadata: {
			family: postScriptName,
			fullName: postScriptName,
			postScriptName,
			style: "Regular",
			weight: 400,
		},
		fontkit: {
			"OS/2": {
				fsType: {
					noEmbedding: false,
					viewOnly: false,
					editable: false,
					bitmapOnly: false,
					...fsType,
				},
			},
		},
	} as unknown as LoadedFont;
}

/** Stands in for the host's connection to one guest. */
class FakePeerConnection extends EventTarget {
	public static created: FakePeerConnection[] = [];

	public readonly iceGatheringState = "complete";
	public localDescription: RTCSessionDescriptionInit | null = null;
	public closed = false;

	public constructor() {
		super();
		FakePeerConnection.created.push(this);
	}

	public async setRemoteDescription(): Promise<void> {}

	public async createAnswer(): Promise<RTCSessionDescriptionInit> {
		return { type: "answer", sdp: "host-answer" };
	}

	public async setLocalDescription(
		description: RTCSessionDescriptionInit,
	): Promise<void> {
		this.localDescription = description;
	}

	public close(): void {
		this.closed = true;
	}
}

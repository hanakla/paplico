import { InMemoryRelay } from "@paplico/core/testUtils";
import { DeviceLobby, type LobbyDevice } from "./DeviceLobby";
import { encodeLobbyMessage } from "./lobbyProtocol";

const roomSecret = { roomId: "room-a", encodedKey: "key-a" };

describe("DeviceLobby", () => {
	let relay: InMemoryRelay;
	let liveLobbies: DeviceLobby[];

	beforeEach(() => {
		relay = new InMemoryRelay();
		liveLobbies = [];
	});

	afterEach(() => {
		for (const lobby of liveLobbies) lobby.destroy();
	});

	it("should list a device that hosts a session", async () => {
		const tablet = createLobby("Tablet");
		const seen = collectDevices(createLobby("Laptop"));

		tablet.setHostedSessions({ room: roomSecret });

		await vi.waitFor(() => {
			expect(seen.at(-1)).toEqual([
				{ id: expect.any(String), name: "Tablet", kinds: ["room"] },
			]);
		});
	});

	it("should list a device that was hosting before this one arrived", async () => {
		createLobby("Tablet").setHostedSessions({ companion: roomSecret });
		await relay.settle();

		const seen = collectDevices(createLobby("Laptop"));

		await vi.waitFor(() => {
			expect(seen.at(-1)?.[0]).toMatchObject({
				name: "Tablet",
				kinds: ["companion"],
			});
		});
	});

	it("should drop a device once it stops hosting", async () => {
		const tablet = createLobby("Tablet");
		const seen = collectDevices(createLobby("Laptop"));
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		tablet.setHostedSessions({});

		await vi.waitFor(() => expect(seen.at(-1)).toEqual([]));
	});

	it("should drop a device that left the lobby", async () => {
		const tablet = createLobby("Tablet");
		const seen = collectDevices(createLobby("Laptop"));
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		tablet.destroy();

		await vi.waitFor(() => expect(seen.at(-1)).toEqual([]));
	});

	it("should hand a hosted session's secret to the device that asks", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		const secret = await laptop.requestSecret(
			seen.at(-1)?.[0].id ?? "",
			"room",
		);

		expect(secret).toEqual(roomSecret);
	});

	it("should not let the lobby read the room or the key", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		await laptop.requestSecret(seen.at(-1)?.[0].id ?? "", "room");

		expect(relay.transmittedAsText()).not.toContain("room-a");
		expect(relay.transmittedAsText()).not.toContain("key-a");
	});

	it("should resolve to null when asking for a kind the device does not host", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop", 20);
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		const secret = await laptop.requestSecret(
			seen.at(-1)?.[0].id ?? "",
			"companion",
		);

		expect(secret).toBeNull();
	});

	it("should not hand an answer to a third device", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const phone = createLobby("Phone", 20);
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));
		const tabletId = seen.at(-1)?.[0].id ?? "";

		// The phone's request goes to a device that does not exist, so the only
		// answer in the lobby is the one meant for the laptop.
		const [forLaptop, forPhone] = await Promise.all([
			laptop.requestSecret(tabletId, "room"),
			phone.requestSecret("nobody", "room"),
		]);

		expect(forLaptop).toEqual(roomSecret);
		expect(forPhone).toBeNull();
	});

	it("should give up at once when the device asked leaves the lobby", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));

		// The tablet hosts no companion session, so it never answers this.
		const pending = laptop.requestSecret(
			seen.at(-1)?.[0].id ?? "",
			"companion",
		);
		await vi.waitFor(() => {
			expect(relay.transmittedAsText()).toContain("keyRequest");
		});
		tablet.destroy();

		expect(await pending).toBeNull();
	});

	it("should keep waiting when an answer cannot be read", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const seen = collectDevices(laptop);
		tablet.setHostedSessions({ room: roomSecret });
		await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));
		const tabletId = seen.at(-1)?.[0].id ?? "";
		const laptopId = await idOf(laptop, tablet);

		let settled = false;
		const pending = laptop
			.requestSecret(tabletId, "companion")
			.then((secret) => {
				settled = true;
				return secret;
			});
		await vi.waitFor(() => {
			expect(relay.transmittedAsText()).toContain("keyRequest");
		});
		const stranger = relay.createSocket("user-a");
		stranger.send(
			encodeLobbyMessage({
				type: "keyResponse",
				from: tabletId,
				to: laptopId,
				kind: "companion",
				publicKey: "AAAA",
				wrapped: "AAAA",
			}),
		);
		await relay.settle();

		expect(settled).toBe(false);

		tablet.destroy();
		expect(await pending).toBeNull();
		stranger.close();
	});

	it("should hand a signal sent to nobody in particular to every other device", async () => {
		const tablet = createLobby("Tablet");
		const laptopSignals = collectSignals(createLobby("Laptop"));
		const phoneSignals = collectSignals(createLobby("Phone"));
		const tabletSignals = collectSignals(tablet);
		await relay.settle();

		tablet.sendRtcSignal("offer");
		await relay.settle();

		expect(laptopSignals.map((signal) => signal.payload)).toEqual(["offer"]);
		expect(phoneSignals.map((signal) => signal.payload)).toEqual(["offer"]);
		expect(tabletSignals).toEqual([]);
	});

	it("should hand a signal sent to one device to that device alone", async () => {
		const tablet = createLobby("Tablet");
		const laptop = createLobby("Laptop");
		const phoneSignals = collectSignals(createLobby("Phone"));
		const laptopSignals = collectSignals(laptop);
		const tabletId = await idOf(tablet, laptop);
		const tabletSignals = collectSignals(tablet);

		laptop.sendRtcSignal("answer", tabletId);
		await relay.settle();

		expect(tabletSignals).toEqual([
			{ from: expect.any(String), payload: "answer" },
		]);
		expect(phoneSignals).toEqual([]);
		expect(laptopSignals).toEqual([]);
	});

	it("should share and update the name of the document the host has open", async () => {
		const tablet = createLobby("Tablet");
		const seen = collectDevices(createLobby("Laptop"));

		tablet.setHostedSessions({ room: roomSecret }, "character_sketch");

		await vi.waitFor(() => {
			expect(seen.at(-1)).toEqual([
				{
					id: expect.any(String),
					name: "Tablet",
					documentName: "character_sketch",
					kinds: ["room"],
				},
			]);
		});

		tablet.setHostedSessions({ room: roomSecret }, "cover_illustration");

		await vi.waitFor(() => {
			expect(seen.at(-1)?.[0]).toMatchObject({
				name: "Tablet",
				documentName: "cover_illustration",
				kinds: ["room"],
			});
		});
	});

	it("should stay quiet when document name changes while hosting nothing", async () => {
		const tablet = createLobby("Tablet");
		createLobby("Laptop");
		await relay.settle();
		const before = relay.transmitted.length;

		tablet.setHostedSessions({}, "local_draft");
		await relay.settle();

		expect(relay.transmitted.length).toBe(before);
	});

	function createLobby(deviceName: string, requestTimeoutMs?: number) {
		const lobby = new DeviceLobby({
			userId: "user-a",
			getToken: async () => "token",
			deviceName,
			createSocket: () => relay.createSocket("user-a"),
			requestTimeoutMs,
		});
		liveLobbies.push(lobby);
		return lobby;
	}
});

/** The lobby id of `lobby`, as `observer` sees it once it hosts a session. */
async function idOf(
	lobby: DeviceLobby,
	observer: DeviceLobby,
): Promise<string> {
	const seen = collectDevices(observer);
	lobby.setHostedSessions({ companion: roomSecret });
	await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(1));
	lobby.setHostedSessions({});

	return seen.at(-1)?.[0].id ?? "";
}

function collectDevices(lobby: DeviceLobby): LobbyDevice[][] {
	const seen: LobbyDevice[][] = [];
	lobby.on("devices", (devices) => {
		seen.push(devices);
	});
	return seen;
}

function collectSignals(
	lobby: DeviceLobby,
): { from: string; payload: string }[] {
	const seen: { from: string; payload: string }[] = [];
	lobby.on("rtcSignal", (signal) => {
		seen.push(signal);
	});
	return seen;
}

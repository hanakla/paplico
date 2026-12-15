import { InMemoryRelay } from "@paplico/core/testUtils";
import { generateRoomKey } from "@/feats/canvasLink/room/roomCrypto";
import {
	type FakeRtcPeerConnection,
	InMemoryRtcNetwork,
} from "@/feats/canvasLink/rtc/testRtcPeers";
import { CompanionChannel } from "./CompanionChannel";
import type { CompanionMessage } from "./companionProtocol";

describe("CompanionChannel", () => {
	let relay: InMemoryRelay;
	let rtcNetwork: InMemoryRtcNetwork;
	let roomKey: CryptoKey;
	let liveChannels: CompanionChannel[];

	beforeEach(async () => {
		relay = new InMemoryRelay();
		rtcNetwork = new InMemoryRtcNetwork();
		roomKey = await generateRoomKey();
		liveChannels = [];
	});

	afterEach(() => {
		vi.useRealTimers();
		for (const channel of liveChannels) channel.destroy();
	});

	it("should keep the room the document travels in free of companion traffic", () => {
		createChannel(roomKey, "host", "room-a");

		expect(relay.joinedRooms).not.toContain("room-a");
		expect(relay.joinedRooms).toHaveLength(1);
	});

	it("should deliver a message over WebRTC without touching the relay after setup", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received = collect(host);

		companion.send({ type: "hello" });

		await vi.waitFor(() => {
			expect(received).toEqual([{ type: "hello" }]);
		});

		await relay.settle();
		const relayAtHandshake = relay.transmitted.length;

		companion.send({
			type: "command",
			command: { type: "setBrushSize", size: 42 },
		});
		await vi.waitFor(() => {
			expect(received).toHaveLength(2);
		});
		expect(relay.transmitted.length).toBe(relayAtHandshake);
	});

	it("should not let the relay read what was said or any SDP", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received = collect(host);

		companion.send({
			type: "command",
			command: { type: "setBrushSize", size: 42 },
		});
		await vi.waitFor(() => {
			expect(received).toHaveLength(1);
		});

		expect(relay.transmittedAsText()).not.toContain("setBrushSize");
		expect(relay.transmittedAsText()).not.toContain("42");
		expect(relay.transmittedAsText()).not.toContain("fake-offer");
		expect(relay.transmittedAsText()).not.toContain("fake-answer");
	});

	it("should drop a peer holding a different key", async () => {
		const host = createChannel(roomKey, "host");
		const stranger = createChannel(await generateRoomKey(), "client");
		const received = collect(host);

		stranger.send({ type: "hello" });
		await relay.settle();

		expect(received).toEqual([]);
	});

	it("should report disconnected when no host answers within the connect timeout", async () => {
		vi.useFakeTimers();
		const companion = createChannel(roomKey, "client");
		const statuses: string[] = [];
		companion.on("status", (s) => statuses.push(s));

		await vi.advanceTimersByTimeAsync(15_000);

		expect(statuses).toContain("disconnected");
	});

	it("should report disconnected and drop stale offline commands when the host vanishes", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const hostReceived = collect(host);
		const statuses: string[] = [];
		companion.on("status", (s) => statuses.push(s));

		companion.send({ type: "hello" });
		await vi.waitFor(() => {
			expect(hostReceived).toEqual([{ type: "hello" }]);
		});

		host.destroy();
		await vi.waitFor(() => {
			expect(statuses.at(-1)).toBe("disconnected");
		});

		// Commands tapped while disconnected must not accumulate for later replay.
		companion.send({ type: "command", command: { type: "undo" } });

		const newHost = createChannel(roomKey, "host");
		const newHostReceived = collect(newHost);
		companion.reconnect();

		await vi.waitFor(() => {
			expect(statuses.at(-1)).toBe("connected");
		});
		await relay.settle();
		expect(newHostReceived).toEqual([]);
	});

	it("should hand over messages in the order they were sent, including multi-chunk payloads", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received = collect(host);

		companion.send({
			type: "command",
			command: { type: "applyBrushPreset", presetUid: "x".repeat(50_000) },
		});
		companion.send({ type: "command", command: { type: "undo" } });

		await vi.waitFor(() => {
			expect(received).toHaveLength(2);
		});
		expect(received[0]).toEqual({
			type: "command",
			command: { type: "applyBrushPreset", presetUid: "x".repeat(50_000) },
		});
		expect(received[1]).toEqual({
			type: "command",
			command: { type: "undo" },
		});
	});

	it("should report that a peer went away when its WebRTC channel closes", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received = collect(host);
		let left = 0;
		host.on("peerLeft", () => {
			left++;
		});

		companion.send({ type: "hello" });
		await vi.waitFor(() => {
			expect(received).toHaveLength(1);
		});

		companion.destroy();

		await vi.waitFor(() => {
			expect(left).toBe(1);
		});
	});

	it("should keep delivering after a handler throws", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received: CompanionMessage[] = [];
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		host.on("message", (message) => {
			received.push(message);
			if (received.length === 1) throw new Error("handler blew up");
		});

		companion.send({ type: "hello" });
		await vi.waitFor(() => {
			expect(received).toHaveLength(1);
		});
		companion.send({ type: "command", command: { type: "undo" } });

		await vi.waitFor(() => {
			expect(received).toHaveLength(2);
		});
		errorSpy.mockRestore();
	});

	it("should still say goodbye after a send has failed", async () => {
		const hostPeers: FakeRtcPeerConnection[] = [];
		const host = new CompanionChannel({
			roomId: "room-a",
			roomKey,
			role: "host",
			createSocket: (relayRoom) => relay.createSocket(relayRoom),
			createPeerConnection: () => {
				const peer = rtcNetwork.createPeerConnection() as FakeRtcPeerConnection;
				hostPeers.push(peer);
				return peer;
			},
		});
		liveChannels.push(host);

		const companion = createChannel(roomKey, "client");
		const clientReceived = collect(companion);
		const hostReceived = collect(host);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		companion.send({ type: "hello" });
		await vi.waitFor(() => {
			expect(hostReceived).toEqual([{ type: "hello" }]);
		});

		const hostDataChannel = hostPeers[0]?.channels.get(0);
		if (!hostDataChannel) throw new Error("Expected open host DataChannel");
		hostDataChannel.failNextSend = new Error("transient SCTP buffer error");

		host.send({ type: "ended" });
		host.send({ type: "ended" });
		await host.destroyAfterFlush();

		await vi.waitFor(() => {
			expect(clientReceived).toEqual([{ type: "ended" }]);
		});
		errorSpy.mockRestore();
	});

	it("should stay silent once destroyed", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const received = collect(host);

		host.destroy();
		companion.send({ type: "hello" });
		await relay.settle();

		expect(received).toEqual([]);
	});

	it("should report disconnected when no host answers within the connect timeout", async () => {
		vi.useFakeTimers();
		const companion = createChannel(roomKey, "client");
		const statuses: string[] = [];
		companion.on("status", (s) => statuses.push(s));

		await vi.advanceTimersByTimeAsync(15_000);

		expect(statuses).toContain("disconnected");
	});

	it("should report disconnected and drop stale offline commands when the host vanishes", async () => {
		const host = createChannel(roomKey, "host");
		const companion = createChannel(roomKey, "client");
		const hostReceived = collect(host);
		const statuses: string[] = [];
		companion.on("status", (s) => statuses.push(s));

		companion.send({ type: "hello" });
		await vi.waitFor(() => {
			expect(hostReceived).toEqual([{ type: "hello" }]);
		});

		host.destroy();
		await vi.waitFor(() => {
			expect(statuses.at(-1)).toBe("disconnected");
		});

		// Commands tapped while disconnected must not accumulate for later replay.
		companion.send({ type: "command", command: { type: "undo" } });

		const newHost = createChannel(roomKey, "host");
		const newHostReceived = collect(newHost);
		companion.reconnect();

		await vi.waitFor(() => {
			expect(statuses.at(-1)).toBe("connected");
		});
		await relay.settle();
		expect(newHostReceived).toEqual([]);
	});

	function createChannel(
		key: CryptoKey,
		role: "host" | "client",
		roomId = "room-a",
	): CompanionChannel {
		const channel = new CompanionChannel({
			roomId,
			roomKey: key,
			role,
			createSocket: (relayRoom) => relay.createSocket(relayRoom),
			createPeerConnection: rtcNetwork.createPeerConnection,
		});
		liveChannels.push(channel);
		return channel;
	}
});

function collect(channel: CompanionChannel): CompanionMessage[] {
	const received: CompanionMessage[] = [];
	channel.on("message", (message) => {
		received.push(message);
	});
	return received;
}

import { InMemoryRelay } from "@paplico/core/testUtils";
import { generateRoomKey } from "@/feats/canvasLink/room/roomCrypto";
import { DataChannelAssembler, MAX_SCTP_PAYLOAD_BYTES } from "./framing";
import {
	RtcStarTransport,
	type RtcStarTransportOptions,
} from "./RtcStarTransport";
import { type FakeRtcPeerConnection, InMemoryRtcNetwork } from "./testRtcPeers";

describe("RtcStarTransport", () => {
	let relay: InMemoryRelay;
	let rtcNetwork: InMemoryRtcNetwork;
	let roomKey: CryptoKey;
	let liveTransports: RtcStarTransport[];

	beforeEach(async () => {
		relay = new InMemoryRelay();
		rtcNetwork = new InMemoryRtcNetwork();
		roomKey = await generateRoomKey();
		liveTransports = [];
	});

	afterEach(() => {
		for (const transport of liveTransports) transport.destroy();
	});

	it("should establish a WebRTC DataChannel and stop using the relay afterwards", async () => {
		const hostReceived: Uint8Array[] = [];
		createTransport({
			role: "host",
			onMessage: (_peerId, payload) => hostReceived.push(payload),
		});
		const guest = createTransport({ role: "guest" });

		await vi.waitFor(() => {
			expect(guest.connectedPeerCount).toBe(1);
		});
		await relay.settle();
		const relayMessagesAtHandshake = relay.transmitted.length;

		await guest.broadcast(new TextEncoder().encode("direct-over-webrtc"));

		await vi.waitFor(() => {
			expect(hostReceived).toHaveLength(1);
		});
		expect(new TextDecoder().decode(hostReceived[0])).toBe(
			"direct-over-webrtc",
		);
		// Not a single byte of data traffic went through the Cloudflare relay.
		expect(relay.transmitted.length).toBe(relayMessagesAtHandshake);
	});

	it("should connect even when the guest arrives on the relay before the host", async () => {
		const guestConnected = vi.fn();
		const guest = createTransport({
			role: "guest",
			onPeerConnected: guestConnected,
		});
		await relay.settle();
		expect(guestConnected).not.toHaveBeenCalled();

		const host = createTransport({ role: "host" });

		await vi.waitFor(() => {
			expect(guestConnected).toHaveBeenCalledTimes(1);
			expect(guest.connectedPeerCount).toBe(1);
			expect(host.connectedPeerCount).toBe(1);
		});
	});

	it("should fragment and reassemble payloads larger than the SCTP frame cap", async () => {
		const largePayload = new Uint8Array(MAX_SCTP_PAYLOAD_BYTES * 4 + 321);
		for (let i = 0; i < largePayload.byteLength; i++) {
			largePayload[i] = (i * 31) & 0xff;
		}

		const received: Uint8Array[] = [];
		const host = createTransport({ role: "host" });
		const guest = createTransport({
			role: "guest",
			onMessage: (_peerId, payload) => received.push(payload),
		});

		await vi.waitFor(() => {
			expect(host.connectedPeerCount).toBe(1);
			expect(guest.connectedPeerCount).toBe(1);
		});

		await host.broadcast(largePayload);

		await vi.waitFor(() => {
			expect(received).toHaveLength(1);
		});
		expect(received[0]).toEqual(largePayload);
		expect(rtcNetwork.sentFrames.length).toBeGreaterThanOrEqual(5);
	});

	it("should never expose SDP or ICE details in plaintext on the relay", async () => {
		createTransport({ role: "host" });
		const guest = createTransport({ role: "guest" });

		await vi.waitFor(() => {
			expect(guest.connectedPeerCount).toBe(1);
		});

		expect(relay.transmittedAsText()).not.toContain("fake-offer");
		expect(relay.transmittedAsText()).not.toContain("fake-answer");
		expect(relay.transmittedAsText()).not.toContain("hostReady");
	});

	it("should survive transient WebRTC 'disconnected' states and only tear down on 'failed'", async () => {
		const guestPeers: FakeRtcPeerConnection[] = [];
		const onDisconnected = vi.fn();
		createTransport({ role: "host" });
		const guest = new RtcStarTransport({
			role: "guest",
			roomKey,
			createSocket: () => relay.createSocket(),
			createPeerConnection: () => {
				const peer = rtcNetwork.createPeerConnection() as FakeRtcPeerConnection;
				guestPeers.push(peer);
				return peer;
			},
			onPeerDisconnected: onDisconnected,
		});
		liveTransports.push(guest);

		await vi.waitFor(() => {
			expect(guest.connectedPeerCount).toBe(1);
		});

		guestPeers[0].simulateConnectionState("disconnected");
		await relay.settle();
		expect(guest.connectedPeerCount).toBe(1);
		expect(onDisconnected).not.toHaveBeenCalled();

		guestPeers[0].simulateConnectionState("failed");
		await vi.waitFor(() => {
			expect(onDisconnected).toHaveBeenCalledTimes(1);
		});
	});

	it("should discard abandoned in-flight chunks when a whole frame arrives", () => {
		const assembler = new DataChannelAssembler();
		// Chunk 0 of 2 for sequenceId 99
		const chunk0 = new Uint8Array([2, 0, 0, 0, 99, 0, 0, 0, 2, 0xaa, 0xbb]);
		expect(assembler.push(chunk0)).toBeNull();

		// Whole frame interrupts the aborted multi-chunk sequence
		const whole = new Uint8Array([1, 0x42]);
		expect(assembler.push(whole)).toEqual(new Uint8Array([0x42]));

		// Orphan chunk 1 of 2 from sequenceId 99 must now be rejected
		const chunk1 = new Uint8Array([2, 0, 0, 0, 99, 0, 1, 0, 2, 0xcc]);
		expect(assembler.push(chunk1)).toBeNull();
	});

	function createTransport(
		overrides: Omit<
			RtcStarTransportOptions,
			"roomKey" | "createSocket" | "createPeerConnection"
		> & { roomKey?: CryptoKey },
	): RtcStarTransport {
		const transport = new RtcStarTransport({
			...overrides,
			roomKey: overrides.roomKey ?? roomKey,
			createSocket: () => relay.createSocket(),
			createPeerConnection: rtcNetwork.createPeerConnection,
		});
		liveTransports.push(transport);
		return transport;
	}
});

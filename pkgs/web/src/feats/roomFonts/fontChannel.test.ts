import type { FontFile } from "@paplico/core/typography";
import {
	type FontDataChannel,
	receiveFontFile,
	sendFontFile,
} from "./fontChannel";

describe("fontChannel", () => {
	it("should hand a font over in pieces and rebuild it on the other side", async () => {
		const [sender, receiver] = createChannelPair();
		const data = new Uint8Array(50_000);
		for (let index = 0; index < data.length; index++) data[index] = index % 251;
		const file: FontFile = {
			data: data.buffer,
			metadata: {
				family: "Hiragino Sans",
				fullName: "Hiragino Sans W3",
				postScriptName: "HiraginoSans-W3",
				style: "W3",
				weight: 300,
			},
			cssFamily: "HiraginoSans-W3",
		};

		const received = receiveFontFile(receiver);
		await sendFontFile(sender, file);

		const result = await received;
		expect(result?.metadata).toEqual(file.metadata);
		expect(result?.cssFamily).toBe("HiraginoSans-W3");
		expect(new Uint8Array(result?.data ?? new ArrayBuffer(0))).toEqual(data);
		expect(
			sender.sent.filter((message) => typeof message !== "string").length,
		).toBeGreaterThan(1);
	});

	it("should resolve to null when the sender will not hand the font over", async () => {
		const [sender, receiver] = createChannelPair();

		const received = receiveFontFile(receiver);
		await sendFontFile(sender, null);

		expect(await received).toBeNull();
	});

	it("should reject when the channel closes before every byte arrived", async () => {
		const [sender, receiver] = createChannelPair();

		const received = receiveFontFile(receiver);
		sender.send(
			JSON.stringify({
				byteLength: 10,
				metadata: {
					family: "A",
					fullName: "A",
					postScriptName: "A",
					style: "Regular",
					weight: 400,
				},
			}),
		);
		sender.close();

		await expect(received).rejects.toThrow(/closed before it ended/);
	});

	it("should reject a header it cannot read", async () => {
		const [sender, receiver] = createChannelPair();

		const received = receiveFontFile(receiver);
		sender.send("not json");

		await expect(received).rejects.toThrow(/no header/);
	});
});

type FakeChannel = FontDataChannel & { sent: unknown[] };

/** Two ends of an in-memory channel that deliver in order, like an ordered data channel. */
function createChannelPair(): [FakeChannel, FakeChannel] {
	const left = createEnd();
	const right = createEnd();
	left.connect(right);
	right.connect(left);
	return [left.channel, right.channel];
}

function createEnd() {
	const target = new EventTarget();
	let peer: ReturnType<typeof createEnd> | null = null;
	let readyState: RTCDataChannelState = "open";

	const channel: FakeChannel = {
		sent: [],
		get readyState() {
			return readyState;
		},
		bufferedAmount: 0,
		bufferedAmountLowThreshold: 0,
		binaryType: "arraybuffer",
		send(data: string | ArrayBufferView | ArrayBuffer | Blob) {
			channel.sent.push(data);
			const payload =
				typeof data === "string"
					? data
					: ArrayBuffer.isView(data)
						? data.buffer.slice(
								data.byteOffset,
								data.byteOffset + data.byteLength,
							)
						: data;
			queueMicrotask(() => peer?.deliver(payload));
		},
		close() {
			if (readyState === "closed") return;
			queueMicrotask(() => {
				end.shut();
				peer?.shut();
			});
		},
		addEventListener: target.addEventListener.bind(target),
		removeEventListener: target.removeEventListener.bind(target),
	} as FakeChannel;

	const end = {
		channel,
		connect(other: ReturnType<typeof createEnd>) {
			peer = other;
		},
		deliver(data: unknown) {
			if (readyState !== "open") return;
			target.dispatchEvent(new MessageEvent("message", { data }));
		},
		shut() {
			if (readyState === "closed") return;
			readyState = "closed";
			target.dispatchEvent(new Event("close"));
		},
	};
	return end;
}

import type { FontFile } from "@paplico/core/typography";
import { receiveFontFile, sendFontFile } from "./fontChannel";
import { createChannelPair } from "./testPeers";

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

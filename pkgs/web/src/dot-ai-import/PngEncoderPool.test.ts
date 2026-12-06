import { describe, expect, it } from "vitest";
import type { AiImagePixels } from "./artParser";
import type { EncodeResult } from "./encodeWorker";
import { PngEncoderPool } from "./PngEncoderPool";

describe("PngEncoderPool", () => {
	it("should resolve with the PNG its worker answers with", async () => {
		const pool = poolAnswering(() => ({ png: new Uint8Array([1, 2, 3]) }));

		await expect(pool.encode(pixels())).resolves.toEqual(
			new Uint8Array([1, 2, 3]),
		);
	});

	it("should reject when its worker fails to encode the image", async () => {
		const pool = poolAnswering(() => ({ error: "out of memory" }));

		await expect(pool.encode(pixels())).rejects.toThrow("out of memory");
	});

	it("should encode the next image on a worker whose last image failed", async () => {
		const answers: EncodeResult[] = [
			{ error: "out of memory" },
			{ png: new Uint8Array([4]) },
		];
		const pool = poolAnswering(
			() => answers.shift() ?? { error: "no answer left" },
		);

		await expect(pool.encode(pixels())).rejects.toThrow();
		await expect(pool.encode(pixels())).resolves.toEqual(new Uint8Array([4]));
	});
});

/** A pool of one worker that answers every image with what `answer` returns. */
function poolAnswering(answer: () => EncodeResult): PngEncoderPool {
	const { port1, port2 } = new MessageChannel();
	port1.onmessage = ({ data }: MessageEvent) => {
		// The first message is the setup, which takes no answer.
		if ("color" in data) port1.postMessage(answer());
	};
	return new PngEncoderPool([port2], { cmykProfiles: undefined });
}

function pixels(): AiImagePixels {
	return { width: 1, height: 1, channels: 3, color: new Uint8Array(3) };
}

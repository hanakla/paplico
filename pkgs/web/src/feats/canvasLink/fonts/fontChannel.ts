/**
 * How one font crosses a data channel opened for that font alone.
 *
 * The sender writes a header naming the font and its size, then the bytes in
 * pieces. A header of `null` says the sender will not hand this font over.
 * The receiver closes the channel once it holds every byte, so the sender
 * never has to guess when its buffered pieces have gone out.
 */

import type { FontFile } from "@paplico/core/typography";
import { z } from "zod";

/** The part of a data channel this file uses, so tests can stand in for one. */
export type FontDataChannel = Pick<
	RTCDataChannel,
	| "send"
	| "close"
	| "readyState"
	| "bufferedAmount"
	| "bufferedAmountLowThreshold"
	| "binaryType"
	| "addEventListener"
	| "removeEventListener"
>;

/** Safe across browsers; larger pieces are split differently by each. */
const CHUNK_BYTES = 16 * 1024;
/** Sending pauses above this, so a large font never sits in memory twice. */
const BUFFER_HIGH_BYTES = 4 * 1024 * 1024;
const BUFFER_LOW_BYTES = 1024 * 1024;

const headerSchema = z
	.object({
		byteLength: z.number().int().positive(),
		cssFamily: z.string().optional(),
		metadata: z.object({
			family: z.string(),
			fullName: z.string(),
			postScriptName: z.string(),
			style: z.string(),
			weight: z.number(),
		}),
	})
	.nullable();

/** Hands `file` over, or says there is none when it is null. */
export async function sendFontFile(
	channel: FontDataChannel,
	file: FontFile | null,
): Promise<void> {
	if (!file) {
		channel.send(JSON.stringify(null));
		return;
	}

	const bytes = new Uint8Array(file.data);
	channel.send(
		JSON.stringify({
			byteLength: bytes.byteLength,
			cssFamily: file.cssFamily,
			metadata: {
				family: file.metadata.family,
				fullName: file.metadata.fullName,
				postScriptName: file.metadata.postScriptName,
				style: file.metadata.style,
				weight: file.metadata.weight,
			},
		}),
	);

	channel.bufferedAmountLowThreshold = BUFFER_LOW_BYTES;
	for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
		if (channel.bufferedAmount > BUFFER_HIGH_BYTES) {
			await waitForBufferDrain(channel);
		}
		// The receiver closed the channel, so nobody reads the rest.
		if (channel.readyState !== "open") return;
		channel.send(bytes.slice(offset, offset + CHUNK_BYTES));
	}
}

/**
 * The font the sender hands over, or null when it says it has none. Rejects
 * when the channel closes first or carries something else.
 */
export function receiveFontFile(
	channel: FontDataChannel,
): Promise<FontFile | null> {
	channel.binaryType = "arraybuffer";

	return new Promise((resolve, reject) => {
		let header: z.infer<typeof headerSchema> | undefined;
		let bytes: Uint8Array<ArrayBuffer> | null = null;
		let received = 0;

		const finish = (result: { file: FontFile | null } | { error: Error }) => {
			channel.removeEventListener("message", handleMessage);
			channel.removeEventListener("close", handleClose);
			channel.close();
			if ("error" in result) reject(result.error);
			else resolve(result.file);
		};

		const handleMessage = (event: MessageEvent) => {
			if (header === undefined) {
				const parsed =
					typeof event.data === "string"
						? headerSchema.safeParse(parseJson(event.data))
						: null;
				if (!parsed?.success) {
					finish({ error: new Error("Font transfer sent no header") });
					return;
				}
				header = parsed.data;
				if (!header) {
					finish({ file: null });
					return;
				}
				bytes = new Uint8Array(header.byteLength);
				return;
			}

			if (!header || !bytes || !(event.data instanceof ArrayBuffer)) return;
			if (received + event.data.byteLength > bytes.byteLength) {
				finish({ error: new Error("Font transfer sent too many bytes") });
				return;
			}
			bytes.set(new Uint8Array(event.data), received);
			received += event.data.byteLength;
			if (received < bytes.byteLength) return;

			finish({
				file: {
					data: bytes.buffer,
					metadata: header.metadata,
					cssFamily: header.cssFamily,
				},
			});
		};

		const handleClose = () => {
			finish({ error: new Error("Font transfer closed before it ended") });
		};

		channel.addEventListener("message", handleMessage);
		channel.addEventListener("close", handleClose);
	});
}

/** Resolves once the buffer runs low, or the channel closes and never will. */
function waitForBufferDrain(channel: FontDataChannel): Promise<void> {
	return new Promise((resolve) => {
		channel.addEventListener("bufferedamountlow", () => resolve(), {
			once: true,
		});
		channel.addEventListener("close", () => resolve(), { once: true });
	});
}

/** The value `text` holds, or undefined when it is not JSON. A peer can send anything. */
export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

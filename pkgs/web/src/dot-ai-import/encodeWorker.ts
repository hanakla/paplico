import {
	type CmykToRgbConverter,
	createCmykToRgbConverter,
} from "@paplico/core/color";
import type { AiImagePixels } from "./artParser";
import { toRgba } from "./color";
import { encodePng } from "./pngEncoder";

/**
 * Sent on the port before any pixels: the profiles a CMYK image converts
 * through, or none to approximate a press.
 */
export interface EncoderSetup {
	cmykProfiles: Parameters<typeof createCmykToRgbConverter>[0];
}

/** What the worker answers the pixels of an image with. */
export type EncodeResult = { png: Uint8Array<ArrayBuffer> } | { error: string };

// The page starts this worker and hands it the port its requests arrive on,
// which lets another worker be the one that sends them.
addEventListener("message", ({ data: port }: MessageEvent<MessagePort>) => {
	let cmykToRgb: Promise<CmykToRgbConverter> | undefined;
	port.onmessage = async ({
		data,
	}: MessageEvent<EncoderSetup | AiImagePixels>) => {
		if (!("color" in data)) {
			cmykToRgb = createCmykToRgbConverter(data.cmykProfiles);
			return;
		}
		let result: EncodeResult;
		try {
			cmykToRgb ??= createCmykToRgbConverter();
			const rgba = toRgba(data, await cmykToRgb);
			result = { png: await encodePng(rgba, data.width, data.height) };
		} catch (error) {
			result = {
				error: error instanceof Error ? error.message : String(error),
			};
		}
		port.postMessage(result, "png" in result ? [result.png.buffer] : []);
	};
});

import type { AiImageEncoder, AiImagePixels } from "./artParser";
import type { EncodeResult, EncoderSetup } from "./encodeWorker";

/**
 * Encodes images to PNG on a fixed set of encode workers, one image per
 * worker at a time. Images are independent of each other, so the encoding,
 * the slowest part of converting a file with many images, spreads across the
 * cores. The pixels are laid out as RGBA there as well, and a CMYK image's
 * inks are converted.
 */
export class PngEncoderPool {
	public readonly size: number;

	private readonly idle: MessagePort[];
	private readonly waiting: ((port: MessagePort) => void)[] = [];

	/** @param ports One port per encode worker. */
	public constructor(ports: MessagePort[], setup: EncoderSetup) {
		this.size = ports.length;
		this.idle = [...ports];
		for (const port of ports) port.postMessage(setup);
	}

	public readonly encode: AiImageEncoder = async (pixels) => {
		const port =
			this.idle.pop() ??
			(await new Promise<MessagePort>((resolve) => this.waiting.push(resolve)));
		try {
			return await requestEncode(port, pixels);
		} finally {
			const next = this.waiting.shift();
			if (next) next(port);
			else this.idle.push(port);
		}
	};
}

function requestEncode(
	port: MessagePort,
	pixels: AiImagePixels,
): Promise<Uint8Array<ArrayBuffer>> {
	return new Promise((resolve, reject) => {
		port.onmessage = ({ data }: MessageEvent<EncodeResult>) => {
			if ("error" in data) reject(new Error(data.error));
			else resolve(data.png);
		};
		port.postMessage(pixels, [
			pixels.color.buffer,
			...(pixels.alpha ? [pixels.alpha.buffer] : []),
		]);
	});
}

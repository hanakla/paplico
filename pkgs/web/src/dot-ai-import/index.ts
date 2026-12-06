import type { Paplico } from "@paplico/core";
import type { Document } from "@paplico/core/schema";
import type { ResolvePlacedImage } from "@/documentImport";
import { getBuiltinProfileBytes } from "@/infra/builtinIccProfiles";
import type { ConvertRequest, ConvertResult } from "./convertWorker";
import { resolveFonts } from "./fonts";

/** Cores left to the page and to the worker that reads the file. */
const RESERVED_CORES = 2;

const MAX_ENCODE_WORKERS = 8;

/**
 * Converts an Adobe Illustrator (.ai) file into a Paplico document. The work
 * runs on workers, so the page stays responsive while a large file converts:
 * one reads the file, the others encode its images.
 *
 * @param fonts Lists the fonts the converted text can be set in.
 */
export async function convertAiToDocument(
	file: Blob,
	fonts: Paplico["fonts"],
	resolvePlacedImage: ResolvePlacedImage | null = null,
): Promise<Document> {
	// Asked first, while the gesture that opened the file still allows the
	// browser's permission prompt.
	const availableFonts = fonts.queryAllFonts();
	// A new document's colors are sRGB.
	const rgbProfileBytes = await getBuiltinProfileBytes("srgb");
	const converter = new Worker(new URL("./convertWorker.ts", import.meta.url), {
		type: "module",
	});
	const encoders = Array.from(
		{
			length: Math.max(
				1,
				Math.min(
					MAX_ENCODE_WORKERS,
					navigator.hardwareConcurrency - RESERVED_CORES,
				),
			),
		},
		() =>
			new Worker(new URL("./encodeWorker.ts", import.meta.url), {
				type: "module",
			}),
	);

	const document = await new Promise<Document>((resolve, reject) => {
		const fail = (event: ErrorEvent) => reject(new Error(event.message));
		converter.onerror = fail;
		converter.onmessage = async ({ data }: MessageEvent<ConvertResult>) => {
			if ("imagePath" in data) {
				const image = await resolvePlacedImage?.(data.imagePath).catch(
					() => null,
				);
				converter.postMessage({ imageId: data.imageId, image: image ?? null });
				return;
			}
			if ("error" in data) reject(new Error(data.error));
			else resolve(data.document);
		};

		// A worker cannot start workers of its own in every browser, so the
		// page starts the encoders and wires each one to the converter.
		const encoderPorts = encoders.map((encoder) => {
			const { port1, port2 } = new MessageChannel();
			encoder.onerror = fail;
			encoder.postMessage(port1, [port1]);
			return port2;
		});
		const request: ConvertRequest = {
			file,
			encoderPorts,
			rgbProfileBytes,
			resolvePlacedImages: resolvePlacedImage !== null,
		};
		converter.postMessage(request, encoderPorts);
	}).finally(() => {
		for (const worker of [converter, ...encoders]) worker.terminate();
	});
	resolveFonts(document, await availableFonts);
	return document;
}

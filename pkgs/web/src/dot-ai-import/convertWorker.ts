import { createCmykToRgbConverter } from "@paplico/core/color";
import type { Document } from "@paplico/core/schema";
import type { ResolvePlacedImage } from "@/documentImport";
import { AiArtParser } from "./artParser";
import { readCmykProfile } from "./colorProfile";
import { PngEncoderPool } from "./PngEncoderPool";
import { PdfFile } from "./parse/pdfFile";
import { readAiPrivateData } from "./parse/privateData";

/** The file to convert, one port per encode worker, and the profile documents use. */
export interface ConvertRequest {
	file: Blob;
	encoderPorts: MessagePort[];
	resolvePlacedImages: boolean;
	/** CMYK the file embeds a profile for is converted into this RGB profile. */
	rgbProfileBytes: Uint8Array;
}

/** What the worker answers a request with. */
export type ConvertResult =
	| { document: Document }
	| { error: string }
	| { imageId: number; imagePath: string };

interface PlacedImageReply {
	imageId: number;
	image: Awaited<ReturnType<ResolvePlacedImage>>;
}

let nextImageId = 0;

const resolvePlacedImage: ResolvePlacedImage = (imagePath) =>
	new Promise((resolve) => {
		const imageId = nextImageId++;
		const receive = ({ data }: MessageEvent<PlacedImageReply>) => {
			if (data.imageId !== imageId) return;
			removeEventListener("message", receive);
			resolve(data.image);
		};
		addEventListener("message", receive);
		postMessage({ imageId, imagePath } satisfies ConvertResult);
	});

/** Images in the encoder at once, per encode worker. */
const QUEUED_IMAGES_PER_WORKER = 2;

addEventListener(
	"message",
	async (event: MessageEvent<ConvertRequest | PlacedImageReply>) => {
		if ("imageId" in event.data) return;
		let result: ConvertResult;
		try {
			result = { document: await convert(event.data) };
		} catch (error) {
			result = {
				error: error instanceof Error ? error.message : String(error),
			};
		}
		postMessage(result, {
			transfer:
				"document" in result
					? result.document.files.map((file) => file.bin.buffer)
					: [],
		});
	},
);

async function convert({
	file,
	encoderPorts,
	rgbProfileBytes,
	resolvePlacedImages,
}: ConvertRequest): Promise<Document> {
	const pdf = await PdfFile.open(file);
	const cmykProfileBytes = await readCmykProfile(pdf);
	const cmykProfiles = cmykProfileBytes && {
		cmykProfileBytes,
		rgbProfileBytes,
		// What Illustrator converts with unless the document says otherwise.
		intent: "relative-colorimetric" as const,
	};
	const cmykToRgb = await createCmykToRgbConverter(cmykProfiles);

	const pool = new PngEncoderPool(encoderPorts, { cmykProfiles });
	const parser = new AiArtParser(
		pool.encode,
		cmykToRgb,
		pool.size * QUEUED_IMAGES_PER_WORKER,
		resolvePlacedImages ? resolvePlacedImage : null,
	);
	// The file is decompressed on this worker too. A worker of its own for
	// that would not shorten the conversion: the encode workers take longer
	// over the images than this worker takes to decompress and read them, and
	// the reading waits for them.
	await readAiPrivateData(pdf, parser);
	return parser.finish();
}

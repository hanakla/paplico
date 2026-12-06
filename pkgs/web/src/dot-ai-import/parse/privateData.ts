import { ZSTDDecoder } from "zstddec/stream";
import { PdfFile, readText } from "./pdfFile";
import { AiSyntaxParser, type SyntaxNode } from "./syntax";

export interface AiPrivateData {
	nodes: SyntaxNode[];
	diagnostics: Readonly<Record<string, number>>;
}

/** Reads the native data into a retained syntax tree, including binary data. */
export async function parseAiPrivateData(file: Blob): Promise<AiPrivateData> {
	const parser = new AiSyntaxParser();
	await readAiPrivateData(await PdfFile.open(file), {
		write: (chunk) => parser.write(chunk),
		flush: async () => {},
	});
	const nodes = parser.end();
	return { nodes, diagnostics: parser.diagnostics };
}

interface Decoder {
	write(chunk: Uint8Array<ArrayBuffer>): void | Promise<void>;
	close(): void | Promise<void>;
}

/** How far the plain-text header may run before the data counts as uncompressed. */
const MAX_HEADER_LENGTH = 1_000_000;

/** Bytes of the file searched at a time for the private data references. */
const SEARCH_WINDOW = 4_000_000;

/** Longest reference text, kept between windows so a split one is still found. */
const REFERENCE_OVERLAP = 64;

/**
 * Markers that introduce the compressed block, with the codec that follows.
 * The zlib one is a prefix of `%AI12_CompressedDatax`, whose trailing `x` is
 * the first byte of the zlib stream.
 */
const COMPRESSED_BLOCKS: {
	marker: Uint8Array;
	open(onData: (chunk: Uint8Array) => void): Decoder;
}[] = [
	{
		marker: new TextEncoder().encode("%AI24_ZStandard_Data"),
		open: openZstdDecoder,
	},
	{
		marker: new TextEncoder().encode("%AI12_CompressedData"),
		open: (onData) => {
			const stream = new DecompressionStream("deflate");
			const writer = stream.writable.getWriter();
			const reader = stream.readable.getReader();
			const drained = (async () => {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) return;
					onData(value);
				}
			})();
			return {
				// Awaiting each write keeps the inflated backlog bounded.
				write: (chunk) => writer.write(chunk),
				close: async () => {
					await writer.close();
					await drained;
				},
			};
		},
	},
];

/** Outputs of nothing in a row after which the Zstandard stream counts as over. */
const MAX_EMPTY_ZSTD_OUTPUTS = 1000;

/**
 * Reads the Illustrator-native data out of an .ai file and writes it to `sink`
 * decompressed, a chunk at a time. `sink.flush` is awaited between reads of
 * the file, which lets the sink finish work it does not do synchronously.
 *
 * An .ai file is a PDF whose page carries the native data split across
 * `AIPrivateData<n>` streams. Their concatenation is a plain-text header
 * followed by one compressed block. Neither the file nor the decompressed
 * data is held as a whole, since a large document runs to gigabytes.
 *
 * @throws Error when the file carries no native data.
 */
export async function readAiPrivateData(
	pdf: PdfFile,
	sink: {
		write(chunk: Uint8Array): void;
		flush(): Promise<void>;
	},
): Promise<void> {
	const onData = (chunk: Uint8Array) => sink.write(chunk);
	const objectNumbers = await findPrivateDataObjects(pdf.blob);
	if (objectNumbers.length === 0) {
		throw new Error("AI: the file carries no Illustrator-native data");
	}

	// Bytes read so far while the compressed block's marker is still unseen.
	let head: Uint8Array<ArrayBuffer> | undefined = new Uint8Array(0);
	let decoder: Decoder | undefined;

	for (const objectNumber of objectNumbers) {
		const chunk = await pdf.stream(objectNumber);
		if (decoder) {
			await decoder.write(chunk);
			await sink.flush();
			continue;
		}
		if (!head) {
			onData(chunk);
			continue;
		}

		head = concatBytes([head, chunk]);
		const block = findCompressedBlock(head);
		if (block) {
			onData(head.subarray(0, block.at));
			decoder = block.open(onData);
			await decoder.write(head.subarray(block.end));
			head = undefined;
		} else if (head.length > MAX_HEADER_LENGTH) {
			onData(head);
			head = undefined;
		}
	}

	if (head) onData(head);
	await decoder?.close();
}

/**
 * Decompresses a Zstandard stream as its chunks arrive.
 *
 * The decoder is a generator that pulls its input from an iterable, where
 * this reader gets chunks pushed at it. The generator pulls at most one chunk
 * between two outputs, so it is advanced only while a chunk is waiting: it
 * then never finds the input empty before the stream has ended.
 */
function openZstdDecoder(onData: (chunk: Uint8Array) => void): Decoder {
	const decoder = new ZSTDDecoder();
	const ready = decoder.init();
	const waiting: Uint8Array[] = [];
	let output: Generator<Uint8Array> | undefined;
	let emptyOutputs = 0;

	const advance = (): boolean => {
		output ??= decoder.decodeStreaming({
			[Symbol.iterator]: () => ({
				next: () => {
					const value = waiting.shift();
					return value ? { value } : { value: undefined, done: true };
				},
			}),
		});
		const { value, done } = output.next();
		if (done) return false;
		emptyOutputs = value.length === 0 ? emptyOutputs + 1 : 0;
		// Bytes after the end of the stream make the decoder stop consuming
		// its input while it keeps answering with nothing.
		if (emptyOutputs > MAX_EMPTY_ZSTD_OUTPUTS) return false;
		onData(value);
		return true;
	};

	return {
		write: async (chunk) => {
			await ready;
			// An empty chunk would make the generator pull twice in one step.
			if (chunk.length === 0) return;
			waiting.push(chunk);
			while (waiting.length > 0 && advance());
		},
		close: async () => {
			await ready;
			while (advance());
		},
	};
}

function findCompressedBlock(head: Uint8Array) {
	for (const { marker, open } of COMPRESSED_BLOCKS) {
		const at = indexOfBytes(head, marker);
		if (at !== -1) return { at, end: at + marker.length, open };
	}
	return undefined;
}

/**
 * Returns the object numbers of the private data streams in index order. The
 * dictionary that lists them sits before the streams, so the search stops at
 * the first window past it.
 */
async function findPrivateDataObjects(file: Blob): Promise<number[]> {
	const found = new Map<number, number>();
	let overlap = "";
	for (let at = 0; at < file.size; at += SEARCH_WINDOW) {
		const text = overlap + (await readText(file, at, at + SEARCH_WINDOW));
		const references = [...text.matchAll(/\/AIPrivateData(\d+) (\d+) 0 R/g)];
		if (found.size > 0 && references.length === 0) break;
		for (const [, index, objectNumber] of references) {
			found.set(Number(index), Number(objectNumber));
		}
		overlap = text.slice(-REFERENCE_OVERLAP);
	}
	return [...found.entries()]
		.toSorted(([a], [b]) => a - b)
		.map(([, objectNumber]) => objectNumber);
}

function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
	const last = haystack.length - needle.length;
	for (let i = 0; i <= last; i++) {
		if (needle.every((byte, offset) => haystack[i + offset] === byte)) return i;
	}
	return -1;
}

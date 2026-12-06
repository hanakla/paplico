import { decompressDeflate } from "@paplico/core/io";

/**
 * Reads objects out of the PDF an .ai file is, by byte range, so that a file
 * of any size is never held whole. It knows the classic cross-reference
 * table only, which is what Illustrator writes.
 */
export class PdfFile {
	public readonly blob: Blob;
	/** Object number of the document catalog, when the trailer names it. */
	public readonly root: number | undefined;

	private readonly offsets: Map<number, number>;

	private constructor(
		blob: Blob,
		offsets: Map<number, number>,
		root: number | undefined,
	) {
		this.blob = blob;
		this.offsets = offsets;
		this.root = root;
	}

	/** @throws Error when the file has no readable cross-reference table. */
	public static async open(blob: Blob): Promise<PdfFile> {
		const offsets = new Map<number, number>();
		let root: number | undefined;
		const tail = await readText(blob, Math.max(0, blob.size - 1024), blob.size);
		let tableAt = Number(/startxref\s+(\d+)\s*%%EOF\s*$/.exec(tail)?.[1]);

		const readTables = new Set<number>();
		while (Number.isFinite(tableAt)) {
			if (readTables.has(tableAt)) {
				throw new Error(
					"AI: the cross-reference tables point back at each other",
				);
			}
			readTables.add(tableAt);
			let at = tableAt;
			let prefix = "xref\\s+";
			for (;;) {
				const header = new RegExp(`^${prefix}(\\d+)\\s+(\\d+)\\s+`).exec(
					await readText(blob, at, at + 64),
				);
				if (!header) break;
				const first = Number(header[1]);
				const count = Number(header[2]);
				at += header[0].length;
				if (at + count * XREF_ENTRY_LENGTH > blob.size) {
					throw new Error("AI: a cross-reference table runs past the file");
				}

				const entries = await readText(
					blob,
					at,
					at + count * XREF_ENTRY_LENGTH,
				);
				for (let i = 0; i < count; i++) {
					const entry = entries.slice(
						i * XREF_ENTRY_LENGTH,
						(i + 1) * XREF_ENTRY_LENGTH,
					);
					// A later table supersedes the earlier ones it points back to.
					if (entry[17] === "n" && !offsets.has(first + i)) {
						offsets.set(first + i, Number(entry.slice(0, 10)));
					}
				}
				at += count * XREF_ENTRY_LENGTH;
				prefix = "";
			}
			if (at === tableAt) {
				throw new Error("AI: the file has no readable cross-reference table");
			}
			const trailer = await readText(blob, at, at + 2048);
			root ??= numberAfter(trailer, "Root");
			tableAt = Number(/^trailer\s*<<.*?\/Prev (\d+)/s.exec(trailer)?.[1]);
		}
		return new PdfFile(blob, offsets, root);
	}

	/**
	 * Returns the text of an object that is not a stream, such as a
	 * dictionary or an array, or the dictionary of a stream.
	 */
	public async object(objectNumber: number): Promise<string | undefined> {
		const offset = this.offsets.get(objectNumber);
		if (offset === undefined) return undefined;
		const text = await readText(this.blob, offset, offset + MAX_OBJECT_LENGTH);
		const body = /^\d+ 0 obj\s*([\s\S]*?)\s*(?:endobj|stream\r?\n)/.exec(text);
		return body?.[1];
	}

	/**
	 * Returns the value of `key` in a dictionary's text: the text of a direct
	 * dictionary or array, or the text of the object a reference points to.
	 */
	public async value(
		dictionary: string,
		key: string,
	): Promise<string | undefined> {
		const at = dictionary.search(new RegExp(`/${key}(?![\\w])`));
		if (at === -1) return undefined;
		const rest = dictionary.slice(at + key.length + 1).trimStart();
		const reference = /^(\d+) 0 R/.exec(rest);
		if (reference) return this.object(Number(reference[1]));
		return enclosedValue(rest);
	}

	/** Returns the decoded content of the stream object `objectNumber`. */
	public async stream(objectNumber: number): Promise<Uint8Array<ArrayBuffer>> {
		const offset = this.offsets.get(objectNumber);
		const header =
			offset === undefined
				? null
				: /^\d+ 0 obj\s*<<(.*?)>>\s*stream\r?\n/s.exec(
						await readText(this.blob, offset, offset + 1024),
					);
		if (offset === undefined || !header) {
			throw new Error(`AI: stream object ${objectNumber} is missing`);
		}

		const length = /\/Length (\d+)( 0 R)?/.exec(header[1]);
		if (!length) {
			throw new Error(`AI: stream object ${objectNumber} has no length`);
		}
		const byteLength = length[2]
			? Number(await this.object(Number(length[1])))
			: Number(length[1]);

		const start = offset + header[0].length;
		const content = new Uint8Array(
			await this.blob.slice(start, start + byteLength).arrayBuffer(),
		);
		return header[1].includes("/FlateDecode")
			? decompressDeflate(content)
			: content;
	}
}

const XREF_ENTRY_LENGTH = 20;

/** Longest object text read; dictionaries and arrays are far shorter. */
const MAX_OBJECT_LENGTH = 65_536;

/** Reads a byte range as Latin-1, so string offsets are byte offsets. */
export async function readText(
	blob: Blob,
	start: number,
	end: number,
): Promise<string> {
	return new TextDecoder("latin1").decode(
		await blob.slice(start, end).arrayBuffer(),
	);
}

/** The object number `/key n 0 R` refers to, in a dictionary's text. */
function numberAfter(text: string, key: string): number | undefined {
	const match = new RegExp(`/${key}\\s+(\\d+) 0 R`).exec(text);
	return match ? Number(match[1]) : undefined;
}

/** The dictionary or array `text` starts with, up to its matching end. */
function enclosedValue(text: string): string | undefined {
	const open = text.startsWith("<<") ? "<<" : text.startsWith("[") ? "[" : "";
	if (!open) return undefined;
	const close = open === "<<" ? ">>" : "]";
	let depth = 0;
	for (let at = 0; at < text.length; at++) {
		if (text.startsWith(open, at)) {
			depth++;
			at += open.length - 1;
		} else if (text.startsWith(close, at)) {
			depth--;
			if (depth === 0) return text.slice(0, at + close.length);
			at += close.length - 1;
		}
	}
	return undefined;
}

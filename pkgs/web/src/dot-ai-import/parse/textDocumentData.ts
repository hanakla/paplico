/**
 * The text document of a file, as its text engine writes it: a dictionary
 * syntax of `<< /key value >>`, encoded as ASCII85. Keys are numbers for
 * names.
 */
export type TextDocumentNode =
	| number
	| boolean
	| string
	| { name: string }
	| TextDocumentNode[]
	| TextDocumentDictionary;

export interface TextDocumentDictionary {
	[key: string]: TextDocumentNode;
}

const LESS_THAN = 0x3c;
const GREATER_THAN = 0x3e;
const BRACKET_OPEN = 0x5b;
const BRACKET_CLOSE = 0x5d;
const PAREN_OPEN = 0x28;
const PAREN_CLOSE = 0x29;
const SLASH = 0x2f;
const BACKSLASH = 0x5c;
const SPACES = new Set([0x00, 0x09, 0x0a, 0x0d, 0x20]);
const WORD_ENDS = new Set([...SPACES, BRACKET_CLOSE, GREATER_THAN]);

const FIRST_DIGIT = 0x21;
const LAST_DIGIT = 0x75;
/** Stands for four zero bytes. */
const LETTER_Z = 0x7a;
/** Starts the end marker `~>`. */
const TILDE = 0x7e;

type Node = TextDocumentNode;
type Dictionary = TextDocumentDictionary;

/** Decodes the text document from the lines of ASCII85 the file writes. */
export function readTextDocument(lines: string[]): Dictionary {
	return new DictionaryParser(decodeAscii85(lines)).parse();
}

/** `node` as a dictionary, or an empty one when it is something else. */
export function dictionary(node: Node | undefined): Dictionary {
	return typeof node === "object" && !Array.isArray(node) && !("name" in node)
		? (node as Dictionary)
		: {};
}

/** `node` as a list, or an empty one when it is something else. */
export function list(node: Node | undefined): Node[] {
	return Array.isArray(node) ? node : [];
}

/** `node` as a number, or `fallback` when it is something else. */
export function number(node: Node | undefined, fallback: number): number {
	return typeof node === "number" ? node : fallback;
}

/** `node` as a list of numbers, or `fallback` when it is something else. */
export function numbers(node: Node | undefined, fallback: number[]): number[] {
	return Array.isArray(node) && node.every((item) => typeof item === "number")
		? (node as number[])
		: fallback;
}

/** Parses the dictionary syntax of the text engine: `<< /key value >>`. */
class DictionaryParser {
	private at = 0;
	private readonly bytes: Uint8Array;

	public constructor(bytes: Uint8Array) {
		this.bytes = bytes;
	}

	/** Parses the whole input, whose top level is the body of a dictionary. */
	public parse(): Dictionary {
		return this.dictionaryBody(() => this.at >= this.bytes.length);
	}

	private value(): Node {
		this.skipSpace();
		const byte = this.bytes[this.at];
		if (byte === LESS_THAN && this.bytes[this.at + 1] === LESS_THAN) {
			this.at += 2;
			const body = this.dictionaryBody(
				() => this.bytes[this.at] === GREATER_THAN,
			);
			this.at += 2;
			return body;
		}
		if (byte === BRACKET_OPEN) {
			this.at++;
			const items: Node[] = [];
			for (;;) {
				this.skipSpace();
				if (this.at >= this.bytes.length) return items;
				if (this.bytes[this.at] === BRACKET_CLOSE) break;
				const itemAt = this.at;
				items.push(this.value());
				// A byte no value starts with would be read again forever.
				if (this.at === itemAt) {
					throw new Error("AI: the text data holds an unreadable array");
				}
			}
			this.at++;
			return items;
		}
		if (byte === PAREN_OPEN) return this.string();
		if (byte === SLASH) {
			this.at++;
			return { name: this.word() };
		}
		const word = this.word();
		if (word === "true" || word === "false") return word === "true";
		return Number(word);
	}

	private dictionaryBody(isEnd: () => boolean): Dictionary {
		const body: Dictionary = {};
		for (;;) {
			this.skipSpace();
			if (this.at >= this.bytes.length || isEnd()) return body;
			// Step over the slash of the key.
			this.at++;
			const key = this.word();
			body[key] = this.value();
		}
	}

	/** Reads a string, which is UTF-16 when it starts with a byte order mark. */
	private string(): string {
		const out: number[] = [];
		this.at++;
		while (this.at < this.bytes.length && this.bytes[this.at] !== PAREN_CLOSE) {
			if (this.bytes[this.at] === BACKSLASH) this.at++;
			out.push(this.bytes[this.at++]);
		}
		this.at++;
		const bytes = Uint8Array.from(out);
		return bytes[0] === 0xfe && bytes[1] === 0xff
			? new TextDecoder("utf-16be").decode(bytes.subarray(2))
			: new TextDecoder("latin1").decode(bytes);
	}

	private word(): string {
		const start = this.at;
		while (this.at < this.bytes.length && !WORD_ENDS.has(this.bytes[this.at])) {
			this.at++;
		}
		return new TextDecoder("latin1").decode(
			this.bytes.subarray(start, this.at),
		);
	}

	private skipSpace(): void {
		while (this.at < this.bytes.length && SPACES.has(this.bytes[this.at])) {
			this.at++;
		}
	}
}

/** Decodes ASCII85, in which five characters stand for four bytes. */
function decodeAscii85(lines: string[]): Uint8Array {
	// Every character yields at most four bytes: `z` does, alone.
	const length = lines.reduce((sum, line) => sum + line.length, 0);
	const out = new Uint8Array(length * 4);
	let size = 0;
	let group = 0;
	let count = 0;
	const flush = (digits: number) => {
		// A short last group is padded with the highest digit.
		for (let i = digits; i < 5; i++) group = group * 85 + 84;
		for (let i = 0; i < digits - 1; i++) {
			out[size++] = Math.trunc(group / 256 ** (3 - i)) & 0xff;
		}
		group = 0;
		count = 0;
	};
	// The document ends at its `~>` marker; more data may follow in the block.
	decoding: for (const line of lines) {
		for (let i = 0; i < line.length; i++) {
			const code = line.charCodeAt(i);
			if (code === TILDE) break decoding;
			if (code === LETTER_Z && count === 0) {
				size += 4;
			} else if (code >= FIRST_DIGIT && code <= LAST_DIGIT) {
				group = group * 85 + (code - FIRST_DIGIT);
				if (++count === 5) flush(5);
			}
		}
	}
	if (count > 1) flush(count);
	return out.subarray(0, size);
}

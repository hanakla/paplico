/**
 * Takes the tokens of the operator stream in the order they are written.
 * `level` is how many `%_` the token is written behind: art newer versions
 * read is written one `%_` deeper than the art older versions read.
 */
export interface TokenSink {
	readonly capturesOperandSources?: boolean;
	number(value: number, level: number, source?: string): void;
	string(
		value: string,
		level: number,
		source?: Uint8Array,
		form?: "literal" | "hex",
		complete?: boolean,
		raw?: Uint8Array,
	): void;
	/** A `/Name`, without its slash. */
	name(value: string, level: number, source?: Uint8Array): void;
	operator(value: string, level: number, source?: Uint8Array): void;
	/** A `%` comment that is not a `%_`, without its first `%`. */
	comment(text: string, level: number, source?: Uint8Array): void;
	/** Data written as text in comment lines: ASCII85, hexadecimal or a text document. */
	text(value: string, level: number, complete?: boolean): void;
	/** A piece of binary data. The pieces of one run come in order, then `endBytes`. */
	bytes(chunk: Uint8Array, level: number): void;
	endBytes(complete?: boolean): void;
}

const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const PERCENT = 0x25;
const UNDERSCORE = 0x5f;
const OPEN_PAREN = 0x28;
const CLOSE_PAREN = 0x29;
const BACKSLASH = 0x5c;
const LESS = 0x3c;
const GREATER = 0x3e;
const SLASH = 0x2f;
const TILDE = 0x7e;
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

/** Bytes that end a regular token or a name. */
const DELIMITER = new Uint8Array(256);
for (const byte of [
	0,
	9,
	LF,
	12,
	CR,
	SPACE,
	...Array.from("()<>[]{}/%", (c) => c.charCodeAt(0)),
]) {
	DELIMITER[byte] = 1;
}
/** Bytes that are a token by themselves. */
const SINGLE = new Uint8Array(256);
for (const c of "[]{}") SINGLE[c.charCodeAt(0)] = 1;

/** What the bytes being read are. */
const MODE_TOKENS = 0;
const MODE_BINARY = 1;
/** Comment lines of ASCII85 up to `~>`. */
const MODE_ASCII85 = 2;
/** Comment lines of hexadecimal digits, a known number of them. */
const MODE_HEX = 3;
/** The size line of a placed image's preview, then its rows. */
const MODE_PREVIEW = 5;

/** The token being read. */
const TOKEN_NONE = 0;
const TOKEN_REGULAR = 1;
const TOKEN_NAME = 2;
const TOKEN_STRING = 3;
const TOKEN_HEX_STRING = 4;
const TOKEN_COMMENT = 5;
/** A `%` whose next byte tells a comment from a `%_`. */
const TOKEN_PERCENT = 6;

/**
 * Splits the decompressed native data into tokens, fed in chunks of any size.
 *
 * The data is PostScript-like: operands, then the operator that takes them,
 * separated by white space. Line breaks are white space, except that a `%`
 * comment runs to the end of its line. A `%_` is not a comment to the
 * versions that read it: the rest of its line is tokens one level deeper.
 *
 * Data that is not tokens comes where the grammar says, so the parser tells
 * the lexer through the `expect` methods while it takes the token before it.
 * The data starts on the next line, except for an image's preview rows.
 */
export class AiLexer {
	private readonly sink: TokenSink;
	private mode = MODE_TOKENS;
	/** The mode that starts at the next line, with what it needs. */
	private pending: (() => void) | undefined;

	private level = 0;
	/** How many line breaks have been read, which tells tokens on one line apart from those on another. */
	public line = 0;
	private afterCarriageReturn = false;
	private isLineStart = true;

	private token = TOKEN_NONE;
	private buffer = new Uint8Array(256);
	private length = 0;
	private stringDepth = 0;
	private isEscaped = false;
	private stringAfterCarriageReturn = false;
	private tokenIncomplete = false;

	/** Bytes of binary, or hexadecimal digits, still to come. */
	private remaining = 0;
	private binaryStarted = false;
	/** Text data read so far, as lines. */
	private lines: string[] = [];
	private previewNumbers: number[] = [];

	private readonly decoder = new TextDecoder();

	public constructor(sink: TokenSink) {
		this.sink = sink;
	}

	/** Takes `length` bytes of binary after the current line. */
	public expectBinary(length: number): void {
		this.pending = () => {
			if (length === 0) {
				this.sink.bytes(new Uint8Array(0), this.level);
				this.sink.endBytes();
				return;
			}
			this.mode = MODE_BINARY;
			this.remaining = length;
			this.binaryStarted = false;
		};
	}

	/** Takes comment lines of ASCII85 after the current line, up to `~>`. */
	public expectAscii85(): void {
		this.pending = () => {
			this.mode = MODE_ASCII85;
		};
	}

	/** Takes comment lines holding `byteLength` bytes in hexadecimal after the current line. */
	public expectHex(byteLength: number): void {
		this.pending = () => {
			this.mode = MODE_HEX;
			this.remaining = byteLength * 2;
		};
	}

	/**
	 * Takes a placed image's preview after the current line: a line of width,
	 * height, bytes per row, bits per pixel and a flag, then the rows, with
	 * nothing announcing where they end. The numbers come as number tokens.
	 */
	public expectPreview(): void {
		this.pending = () => {
			this.mode = MODE_PREVIEW;
			this.previewNumbers = [];
			this.length = 0;
		};
	}

	public write(chunk: Uint8Array): void {
		let at = 0;
		while (at < chunk.length) {
			if (this.afterCarriageReturn) {
				this.afterCarriageReturn = false;
				if (chunk[at] === LF) {
					at++;
					continue;
				}
			}
			if (this.mode === MODE_BINARY) {
				const taken = Math.min(this.remaining, chunk.length - at);
				this.binaryStarted = true;
				this.sink.bytes(chunk.subarray(at, at + taken), this.level);
				this.remaining -= taken;
				at += taken;
				if (this.remaining === 0) this.endBinary();
				continue;
			}
			const byte = chunk[at++];
			if (this.mode === MODE_TOKENS) this.readToken(byte);
			else if (this.mode === MODE_PREVIEW) this.readPreview(byte);
			else this.readDataLine(byte);
		}
	}

	/** Ends the data: the last token is ended as if a line break followed. */
	public end(): void {
		if (this.mode === MODE_TOKENS && this.token === TOKEN_PERCENT) {
			this.sink.comment(
				"",
				this.level,
				this.sink.capturesOperandSources ? new Uint8Array(0) : undefined,
			);
			this.token = TOKEN_NONE;
		} else if (this.mode === MODE_TOKENS) {
			this.tokenIncomplete =
				this.token === TOKEN_STRING || this.token === TOKEN_HEX_STRING;
			this.endToken();
		} else if (this.mode === MODE_BINARY) {
			if (!this.binaryStarted) this.sink.bytes(new Uint8Array(0), this.level);
			this.sink.endBytes(false);
		} else if (this.mode !== MODE_PREVIEW) {
			if (this.length > 0) this.endDataLine();
			this.endTextData(false);
		}
	}

	private readToken(byte: number): void {
		switch (this.token) {
			case TOKEN_STRING:
				this.readStringByte(byte);
				return;
			case TOKEN_HEX_STRING:
				if (byte === GREATER) this.endToken();
				else this.push(byte);
				return;
			case TOKEN_COMMENT:
				if (byte === LF || byte === CR) this.lineBreak(byte);
				else this.push(byte);
				return;
			case TOKEN_PERCENT:
				this.token = TOKEN_NONE;
				if (byte === UNDERSCORE) {
					this.level++;
					return;
				}
				this.token = TOKEN_COMMENT;
				this.length = 0;
				this.readToken(byte);
				return;
		}
		if (this.token !== TOKEN_NONE && !DELIMITER[byte]) {
			this.push(byte);
			return;
		}
		this.endToken();
		if (byte === LF || byte === CR) {
			this.lineBreak(byte);
			return;
		}
		this.isLineStart = false;
		if (SINGLE[byte]) {
			this.sink.operator(String.fromCharCode(byte), this.level);
		} else if (byte === PERCENT) {
			this.token = TOKEN_PERCENT;
		} else if (byte === OPEN_PAREN) {
			this.begin(TOKEN_STRING);
			this.stringDepth = 0;
			this.isEscaped = false;
			this.stringAfterCarriageReturn = false;
		} else if (byte === LESS) {
			this.begin(TOKEN_HEX_STRING);
		} else if (byte === SLASH) {
			this.begin(TOKEN_NAME);
		} else if (byte === CLOSE_PAREN || byte === GREATER) {
			this.sink.operator(String.fromCharCode(byte), this.level);
		} else if (!DELIMITER[byte]) {
			this.begin(TOKEN_REGULAR);
			this.push(byte);
		}
	}

	/** Reads a byte of a `( … )` string. Balanced parentheses belong to it. */
	private readStringByte(byte: number): void {
		if (byte === CR) this.line++;
		else if (byte === LF && !this.stringAfterCarriageReturn) this.line++;
		this.stringAfterCarriageReturn = byte === CR;
		if (this.isEscaped) {
			this.isEscaped = false;
			this.push(byte);
			return;
		}
		if (byte === BACKSLASH) this.isEscaped = true;
		else if (byte === OPEN_PAREN) this.stringDepth++;
		else if (byte === CLOSE_PAREN) {
			if (this.stringDepth === 0) {
				this.endToken();
				return;
			}
			this.stringDepth--;
		}
		this.push(byte);
	}

	private begin(token: number): void {
		this.token = token;
		this.length = 0;
		this.tokenIncomplete = false;
	}

	private push(byte: number): void {
		if (this.length === this.buffer.length) {
			const grown = new Uint8Array(this.buffer.length * 2);
			grown.set(this.buffer);
			this.buffer = grown;
		}
		this.buffer[this.length++] = byte;
	}

	private endToken(): void {
		const { token, level } = this;
		if (token === TOKEN_NONE || token === TOKEN_PERCENT) return;
		this.token = TOKEN_NONE;
		const bytes = this.buffer.subarray(0, this.length);
		switch (token) {
			case TOKEN_REGULAR: {
				const text = this.decode(bytes);
				const first = bytes[0];
				const startsNumber =
					(first >= DIGIT_0 && first <= DIGIT_9) ||
					first === 0x2d ||
					first === 0x2b ||
					first === 0x2e;
				const value = startsNumber ? Number(text) : Number.NaN;
				if (Number.isNaN(value))
					this.sink.operator(
						text,
						level,
						this.sink.capturesOperandSources ? bytes.slice() : undefined,
					);
				else
					this.sink.number(
						value,
						level,
						this.sink.capturesOperandSources ? text : undefined,
					);
				return;
			}
			case TOKEN_NAME:
				this.sink.name(
					this.decode(bytes),
					level,
					this.sink.capturesOperandSources ? bytes.slice() : undefined,
				);
				return;
			case TOKEN_STRING: {
				const value = unescapeString(bytes);
				this.sink.string(
					this.decode(value),
					level,
					this.sink.capturesOperandSources ? value : undefined,
					"literal",
					!this.tokenIncomplete,
					this.sink.capturesOperandSources ? bytes.slice() : undefined,
				);
				return;
			}
			case TOKEN_HEX_STRING: {
				const value = unhex(bytes);
				this.sink.string(
					this.decode(value),
					level,
					this.sink.capturesOperandSources ? value : undefined,
					"hex",
					!this.tokenIncomplete,
					this.sink.capturesOperandSources ? bytes.slice() : undefined,
				);
				return;
			}
			case TOKEN_COMMENT:
				this.sink.comment(
					this.decode(bytes),
					level,
					this.sink.capturesOperandSources ? bytes.slice() : undefined,
				);
				return;
		}
	}

	/** Ends the line at a line break. The data the parser asked for starts after it. */
	private lineBreak(byte: number): void {
		this.endToken();
		this.afterCarriageReturn = byte === CR;
		this.level = 0;
		this.line++;
		this.isLineStart = true;
		const pending = this.pending;
		this.pending = undefined;
		pending?.();
	}

	/** Reads a byte of a comment line of text data. */
	private readDataLine(byte: number): void {
		if (byte === LF || byte === CR) {
			this.afterCarriageReturn = byte === CR;
			this.line++;
			this.endDataLine();
			return;
		}
		if (this.isLineStart) {
			this.isLineStart = false;
			this.length = 0;
			// Anything but a comment line ends the data before it.
			if (byte !== PERCENT) {
				this.endTextData(false);
				this.readToken(byte);
				return;
			}
			return;
		}
		if (
			this.mode === MODE_ASCII85 &&
			byte === GREATER &&
			this.buffer[this.length - 1] === TILDE
		) {
			this.length--;
			this.lines.push(this.decode(this.buffer.subarray(0, this.length)));
			this.endTextData();
			return;
		}
		this.push(byte);
		if (
			this.mode === MODE_HEX &&
			((byte >= DIGIT_0 && byte <= DIGIT_9) ||
				(byte >= 0x41 && byte <= 0x46) ||
				(byte >= 0x61 && byte <= 0x66)) &&
			--this.remaining === 0
		) {
			this.lines.push(this.decode(this.buffer.subarray(0, this.length)));
			this.endTextData();
		}
	}

	private endDataLine(): void {
		this.lines.push(this.decode(this.buffer.subarray(0, this.length)));
		this.isLineStart = true;
		this.length = 0;
	}

	/** Hands over the text data read, and goes back to tokens on the same line. */
	private endTextData(complete = true): void {
		this.sink.text(this.lines.join("\n"), this.level, complete);
		this.lines = [];
		this.length = 0;
		this.mode = MODE_TOKENS;
		this.token = TOKEN_NONE;
	}

	private readPreview(byte: number): void {
		const numbers = this.previewNumbers;
		// The size line of a newer version's preview is written behind `%_`.
		if (
			numbers.length === 0 &&
			this.length === 0 &&
			(byte === PERCENT || byte === UNDERSCORE)
		) {
			if (byte === UNDERSCORE) this.level++;
			return;
		}
		if (byte >= DIGIT_0 && byte <= DIGIT_9) {
			this.push(byte);
			return;
		}
		if (byte === SPACE && this.length > 0) {
			const source = this.decode(this.buffer.subarray(0, this.length));
			numbers.push(Number(source));
			this.length = 0;
			this.sink.number(
				numbers.at(-1)!,
				this.level,
				this.sink.capturesOperandSources ? source : undefined,
			);
			if (numbers.length < 5) return;
			const [width, height, rowBytes] = numbers;
			if (width * height > 0 && rowBytes * height > 0) {
				this.mode = MODE_BINARY;
				this.remaining = rowBytes * height;
				this.binaryStarted = false;
				return;
			}
		} else if (byte === SPACE) return;
		// A preview not in this form has no rows to step over.
		this.mode = MODE_TOKENS;
		this.length = 0;
		this.readToken(byte);
	}

	private endBinary(): void {
		this.mode = MODE_TOKENS;
		this.isLineStart = false;
		this.sink.endBytes();
	}

	private decode(bytes: Uint8Array): string {
		return this.decoder.decode(bytes);
	}
}

/** The bytes of a `( … )` string with its escapes resolved, as PostScript reads them. */
function unescapeString(bytes: Uint8Array): Uint8Array {
	if (!bytes.includes(BACKSLASH)) return bytes.slice();
	const out = new Uint8Array(bytes.length);
	let length = 0;
	for (let i = 0; i < bytes.length; i++) {
		const byte = bytes[i];
		if (byte !== BACKSLASH || i + 1 === bytes.length) {
			out[length++] = byte;
			continue;
		}
		const next = bytes[++i];
		if (next >= DIGIT_0 && next <= 0x37) {
			let code = next - DIGIT_0;
			for (
				let n = 1;
				n < 3 && bytes[i + 1] >= DIGIT_0 && bytes[i + 1] <= 0x37;
				n++
			) {
				code = code * 8 + bytes[++i] - DIGIT_0;
			}
			out[length++] = code & 0xff;
		} else if (next === LF || next === CR) {
			if (next === CR && bytes[i + 1] === LF) i++;
		} else {
			out[length++] = ESCAPES[next] || next;
		}
	}
	return out.subarray(0, length);
}

const ESCAPES: Record<number, number> = {
	110: LF,
	114: CR,
	116: 9,
	98: 8,
	102: 12,
};

/** The bytes of a `< … >` string. */
function unhex(digits: Uint8Array): Uint8Array {
	const text = new TextDecoder().decode(digits).replace(/\s+/g, "");
	const out = new Uint8Array((text.length + 1) >> 1);
	for (let i = 0; i < out.length; i++) {
		out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2).padEnd(2, "0"), 16);
	}
	return out;
}

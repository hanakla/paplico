import { AiLexer, type TokenSink } from "./lexer";
import { rasterHeaderIndex } from "./raster";

/** A value an operator takes. */
export type SyntaxOperand = number | string | SyntaxName | SyntaxOperand[];

/** The original level and representation of an operand. */
export type OperandSource =
	| { level: number; form: "number"; text: string }
	| {
			level: number;
			form: "literal" | "hex" | "name";
			bytes: Uint8Array;
			raw?: Uint8Array;
			incomplete?: boolean;
	  }
	| {
			level: number;
			form: "array" | "procedure";
			items: OperandSource[];
			close: string;
			closeLevel: number;
	  };

/** A `/Name`, kept apart from a `( … )` string. */
export interface SyntaxName {
	name: string;
}

/**
 * A node of the syntax tree. `level` is how many `%_` it is written behind.
 */
export type SyntaxNode =
	| OperatorNode
	| SectionNode
	| CommentNode
	| DataNode
	| OperandNode;

/** A value at the end of the stream that no operator consumes. */
export interface OperandNode {
	kind: "operand";
	level: number;
	value: SyntaxOperand;
	source?: OperandSource;
}

/**
 * An operator with the operands written before it. An operator that opens a
 * pair, such as `u` of a group or `:` of a dictionary, holds what is written
 * up to the operator that closes it.
 */
export interface OperatorNode {
	kind: "operator";
	level: number;
	operator: string;
	bytes?: Uint8Array;
	operands: SyntaxOperand[];
	/** Source information in the same order as `operands`, when the tree is retained. */
	operandSources?: OperandSource[];
	children?: SyntaxNode[];
	close?: OperatorNode;
}

/**
 * What is written between a `%…Begin…` comment and its `%…End…` comment.
 * Content written for versions above a number has the content older versions
 * read in its place in `alternate`.
 */
export interface SectionNode {
	kind: "section";
	level: number;
	/** The comment that begins the section, without its first `%`. */
	begin: string;
	beginBytes?: Uint8Array;
	children: SyntaxNode[];
	alternate?: SyntaxNode[];
	alternateMarker?: CommentNode;
	end?: string;
	endLevel?: number;
	endBytes?: Uint8Array;
	/** Values written inside the section that no operator took, such as a linked file's relative path. */
	operands?: SyntaxOperand[];
	operandSources?: OperandSource[];
}

export interface CommentNode {
	kind: "comment";
	level: number;
	comment: string;
	bytes?: Uint8Array;
}

/**
 * Data written where the grammar says, with the operands written before it.
 * `data` is the text of data written as text, or the byte count of binary.
 * A retained tree includes the binary bytes. A streaming reader receives
 * them through the parser's `onBytes` callback instead.
 */
export interface DataNode {
	kind: "data";
	level: number;
	encoding: "binary" | "ascii85" | "hex";
	operands: SyntaxOperand[];
	operandSources?: OperandSource[];
	data: string | number;
	/** The bytes of binary data when the parser retains the tree. */
	bytes?: Uint8Array;
	/** Whether the text or binary data ended before its expected terminator. */
	incomplete?: boolean;
	/** For binary that `%%BeginData` announces, all of its bytes, those that follow unannounced included. */
	length?: number;
}

/** The operators that open a pair, with the operator that closes it. */
const PAIRS = new Map([
	["u", "U"],
	["q", "Q"],
	["*u", "*U"],
	["Lb", "LB"],
	["Bb", "BB"],
	[":", ";"],
	["X=", "X+"],
	["Bd", "BD"],
]);
const CLOSERS = new Set(PAIRS.values());

/**
 * The operators that take the values back to the innermost `[` mark and
 * close it: an encoding, a font and a pattern. A gradient's `BD` closes the
 * marks its ramp and its stops are written in, as it closes its `Bd`.
 */
const MARK_CLOSERS = new Set(["TE", "TZ", "E"]);

/** A `%…Begin…` or `%…End…` comment, with the name that pairs them. */
const SECTION = /^(?:%|AI\d+_)(Begin|End)_?([A-Za-z]+)/;

/** The comment that switches versioned content to what older versions read. */
const ALTERNATE = /^AI\d+_Alternate_Content/;

/** Versioned content begins as `Content_if_version_gt` and ends as `Versioned_Content`. */
const VERSIONED_BEGIN = "Content";
const VERSIONED_END = "Versioned";

/** Bytes that may come between `%%BeginData` and an image's first pixel. */
const MAX_RASTER_PREAMBLE = 8;

/** An open pair, section or mark, with where its contents go. */
interface Frame {
	node: OperatorNode | SectionNode | undefined;
	children: SyntaxNode[];
	/** For a section, the name its end comment gives. */
	section?: string;
	/** For a section, how many operands were waiting when it began. */
	operandCount?: number;
	/** The operand stack shared by the two branches of versioned content. */
	versionedOperands?: SyntaxOperand[];
	/**
	 * For a `[` mark, the operands written before it, and whether an
	 * operator was written inside it, which makes it a node rather than an
	 * array.
	 */
	mark?: {
		before: SyntaxOperand[];
		beforeLevels: number[];
		beforeLines: number[];
		beforeSources: OperandSource[];
		hasOperators: boolean;
	};
}

/**
 * Parses the decompressed native data into a syntax tree, fed in chunks of
 * any size. All levels are read as one stream, the way the newest version
 * reads it, and each node keeps the level it is written at.
 *
 * Pairs nest: operator pairs such as `u` and `U`, and comment pairs such as
 * `%AI5_BeginLayer` and `%AI5_EndLayer`. A closer that does not close the
 * innermost open pair is kept as a plain node and counted in `diagnostics`.
 */
export class AiSyntaxParser implements TokenSink {
	/** What went against the grammar, counted by kind. */
	public readonly diagnostics: Record<string, number> = {};

	private readonly lexer = new AiLexer(this);
	private readonly frames: Frame[] = [{ node: undefined, children: [] }];
	/** The operands written since the last operator or mark that took them. */
	private operands: SyntaxOperand[] = [];
	/** The level each of those operands is written at. */
	private operandLevels: number[] = [];
	/** The line each of those operands is written on. */
	private operandLines: number[] = [];
	private operandSources: OperandSource[] = [];
	private takenSources: OperandSource[] = [];
	/** The binary run being read. */
	private binary: DataNode | undefined;
	private binaryChunks: Uint8Array[] = [];
	/** The level of the token that announced the data to come. */
	private dataLevel = 0;
	private textEncoding: "ascii85" | "hex" = "ascii85";
	/** The bytes of the binary `%%BeginData` announced. */
	private binaryLength: number | undefined;

	private readonly onNode:
		| ((node: SyntaxNode, depth: number) => void)
		| undefined;
	private readonly onBytes:
		| ((node: DataNode, chunk: Uint8Array) => void)
		| undefined;
	private readonly keepsTop: boolean;

	public get capturesOperandSources(): boolean {
		return this.keepsTop;
	}

	/**
	 * @param onNode Takes each node once it is complete, with how many pairs
	 * and sections it is inside.
	 * @param onBytes Takes the bytes of binary data as they come.
	 * @param keepsTop Whether the nodes at the top are kept for `end` to
	 * return. A reader that takes them from `onNode` leaves them out, which
	 * keeps a large file's tree from being held as a whole.
	 */
	public constructor(
		onNode?: (node: SyntaxNode, depth: number) => void,
		onBytes?: (node: DataNode, chunk: Uint8Array) => void,
		keepsTop = true,
	) {
		this.onNode = onNode;
		this.onBytes = onBytes;
		this.keepsTop = keepsTop;
	}

	public write(chunk: Uint8Array): void {
		this.lexer.write(chunk);
	}

	/** Ends the data and returns the nodes at the top. Pairs left open are closed and counted. */
	public end(): SyntaxNode[] {
		this.lexer.end();
		while (this.frames.length > 1) {
			this.count(`unclosed ${this.describe(this.frames.at(-1)!)}`);
			this.closeFrame();
		}
		if (this.operands.length > 0) {
			this.count("operands without an operator");
			this.keepOperands(0);
		}
		return this.frames[0].children;
	}

	public number(value: number, level: number, source?: string): void {
		this.operand(
			value,
			level,
			this.keepsTop
				? { level, form: "number", text: source ?? String(value) }
				: undefined,
		);
	}

	public string(
		value: string,
		level: number,
		bytes?: Uint8Array,
		form: "literal" | "hex" = "literal",
		complete = true,
		raw?: Uint8Array,
	): void {
		if (!complete) this.count("incomplete string");
		this.operand(
			value,
			level,
			this.keepsTop
				? {
						level,
						form,
						bytes: bytes ?? new TextEncoder().encode(value),
						...(raw && { raw }),
						...(!complete && { incomplete: true }),
					}
				: undefined,
		);
	}

	public name(value: string, level: number, bytes?: Uint8Array): void {
		this.operand(
			{ name: value },
			level,
			this.keepsTop
				? {
						level,
						form: "name",
						bytes: bytes ?? new TextEncoder().encode(value),
					}
				: undefined,
		);
	}

	public operator(value: string, level: number, bytes?: Uint8Array): void {
		if (value === "[" || value === "{") {
			this.openMark(value, level);
			return;
		}
		if (value === "]" || value === "}") {
			this.closeMark(value, level);
			return;
		}
		const operands = this.takeOperands(level);
		const node: OperatorNode = {
			kind: "operator",
			level,
			operator: value,
			...(bytes && { bytes }),
			operands,
			...(this.keepsTop && { operandSources: this.takenSources }),
		};
		if (MARK_CLOSERS.has(value) && this.frames.at(-1)!.mark) {
			this.closeMark(node, level);
		} else if (PAIRS.has(value) || isMeshStart(node)) {
			this.add(node);
			node.children = [];
			this.frames.push({ node, children: node.children });
		} else if (CLOSERS.has(value) || isMeshEnd(node)) {
			this.close(node);
		} else {
			this.add(node);
			this.emit(node);
		}
		this.expectData(node);
	}

	public comment(text: string, level: number, bytes?: Uint8Array): void {
		const data = /^%BeginData: (\d+)/.exec(text);
		if (data) {
			this.dataLevel = level;
			this.binaryLength =
				Number(data[1]) +
				unannouncedBytes(
					this.operands,
					Number(data[1]),
					this.frames.some((frame) => frame.section === "Raster"),
				);
			this.lexer.expectBinary(this.binaryLength);
		}
		if (ALTERNATE.test(text)) {
			const frame = this.frames.at(-1)!;
			if (
				frame.section === VERSIONED_BEGIN &&
				frame.node?.kind === "section" &&
				frame.node.alternate === undefined
			) {
				const start = frame.operandCount ?? 0;
				if (this.operands.length > start) this.keepOperands(start);
				frame.node.alternate = [];
				frame.node.alternateMarker = {
					kind: "comment",
					level,
					comment: text,
					...(bytes && { bytes }),
				};
				frame.children = frame.node.alternate;
			} else {
				this.count("unexpected alternate content marker");
				const node: CommentNode = {
					kind: "comment",
					level,
					comment: text,
					...(bytes && { bytes }),
				};
				this.add(node);
				this.emit(node);
			}
			return;
		}
		const section = SECTION.exec(text);
		// The header comments have no comment that begins them.
		if (!section || text.startsWith("%EndComments")) {
			const node: CommentNode = {
				kind: "comment",
				level,
				comment: text,
				...(bytes && { bytes }),
			};
			this.add(node);
			this.emit(node);
			return;
		}
		const [, side, name] = section;
		if (side === "Begin") {
			const node: SectionNode = {
				kind: "section",
				level,
				begin: text,
				...(bytes && { beginBytes: bytes }),
				children: [],
			};
			this.add(node);
			this.frames.push({
				node,
				children: node.children,
				section: name,
				operandCount: this.operands.length,
				...(name === VERSIONED_BEGIN && { versionedOperands: this.operands }),
			});
			if (text.startsWith("AI26_BeginPlacedObjectPreview")) {
				this.dataLevel = level;
				this.lexer.expectPreview();
			}
			return;
		}
		this.endSection(
			name === VERSIONED_END ? VERSIONED_BEGIN : name,
			text,
			level,
			bytes,
		);
	}

	public text(value: string, level: number, complete = true): void {
		const dataLevel = Math.max(level, this.dataLevel);
		const operands = this.takeOperands(dataLevel);
		const node: DataNode = {
			kind: "data",
			level: dataLevel,
			encoding: this.textEncoding,
			...(!complete && { incomplete: true }),
			operands,
			...(this.keepsTop && { operandSources: this.takenSources }),
			data: value,
		};
		if (!complete) this.count("incomplete text data");
		this.add(node);
		this.emit(node);
	}

	public bytes(chunk: Uint8Array, level: number): void {
		if (!this.binary) {
			const dataLevel = Math.max(level, this.dataLevel);
			const operands = this.takeOperands(dataLevel);
			this.binary = {
				kind: "data",
				level: dataLevel,
				encoding: "binary",
				operands,
				...(this.keepsTop && { operandSources: this.takenSources }),
				data: 0,
				...(this.binaryLength !== undefined && { length: this.binaryLength }),
			};
			this.binaryLength = undefined;
			this.add(this.binary);
		}
		(this.binary.data as number) += chunk.length;
		if (this.keepsTop) this.binaryChunks.push(chunk.slice());
		this.onBytes?.(this.binary, chunk);
	}

	public endBytes(complete = true): void {
		const node = this.binary;
		this.binary = undefined;
		if (!complete) this.count("incomplete binary data");
		if (!node) return;
		if (!complete) node.incomplete = true;
		if (this.keepsTop) {
			const bytes = new Uint8Array(node.data as number);
			let offset = 0;
			for (const chunk of this.binaryChunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			node.bytes = bytes;
			this.binaryChunks = [];
		}
		this.emit(node);
	}

	/** Asks the lexer for the data an operator announces on the lines after it. */
	private expectData(node: OperatorNode): void {
		const { operator, operands, level } = node;
		if (operator === "XP") {
			const length = operands.at(-1);
			if (typeof length === "number" && length > 0) {
				this.dataLevel = level;
				this.textEncoding = "hex";
				this.lexer.expectHex(length);
			}
			return;
		}
		// `/Binary : /ASCII85Decode ,` and `/Data ,` give ASCII85 for the value.
		if (operator !== "," || operands.length !== 1) return;
		const [only] = operands;
		if (isName(only, "ASCII85Decode") || isName(only, "Data")) {
			this.dataLevel = level;
			this.textEncoding = "ascii85";
			this.lexer.expectAscii85();
		}
	}

	/**
	 * Opens a `[` mark. It becomes an array of the operands written up to
	 * `]`, or a node holding the operators written up to its closer.
	 */
	private openMark(operator: string, level: number): void {
		const node: OperatorNode = {
			kind: "operator",
			level,
			operator,
			operands: [],
			children: [],
		};
		this.frames.push({
			node,
			children: node.children!,
			mark: {
				before: this.operands,
				beforeLevels: this.operandLevels,
				beforeLines: this.operandLines,
				beforeSources: this.operandSources,
				hasOperators: false,
			},
		});
		this.operands = [];
		this.operandLevels = [];
		this.operandLines = [];
		this.operandSources = [];
	}

	/**
	 * Closes the innermost mark with `]`, `}` or an operator that takes the
	 * values back to it, or as the pair around it closes, when `closer` is
	 * undefined. A mark closed by `]` or `}` with no operator inside is an
	 * array operand.
	 */
	private closeMark(
		closer: string | OperatorNode | undefined,
		level: number,
	): void {
		const frame = this.frames.at(-1)!;
		if (!frame.mark) {
			if (closer === undefined) return;
			const name = typeof closer === "string" ? closer : closer.operator;
			this.count(`${name} without its mark`);
			const node: OperatorNode =
				typeof closer === "string"
					? { kind: "operator", level, operator: closer, operands: [] }
					: closer;
			this.add(node);
			this.emit(node);
			return;
		}
		this.frames.pop();
		const node = frame.node as OperatorNode;
		const inside = this.takeOperands();
		const insideSources = this.takenSources;
		this.operands = frame.mark.before;
		this.operandLevels = frame.mark.beforeLevels;
		this.operandLines = frame.mark.beforeLines;
		this.operandSources = frame.mark.beforeSources;
		if (!frame.mark.hasOperators && typeof closer === "string") {
			if ((node.operator === "[" ? "]" : "}") !== closer) {
				this.count(`${closer} not closing ${node.operator}`);
			}
			this.operand(
				inside,
				level,
				this.keepsTop
					? {
							level: node.level,
							form: node.operator === "[" ? "array" : "procedure",
							items: insideSources,
							close: closer,
							closeLevel: level,
						}
					: undefined,
			);
			return;
		}
		if (typeof closer === "object") {
			node.close = {
				...closer,
				operands: [...inside, ...closer.operands],
				...(this.keepsTop && {
					operandSources: [...insideSources, ...(closer.operandSources ?? [])],
				}),
			};
		} else {
			node.operands = inside;
			if (this.keepsTop) node.operandSources = insideSources;
			if (closer)
				node.close = {
					kind: "operator",
					level,
					operator: closer,
					operands: [],
				};
		}
		this.attach(frame);
		this.emit(node);
	}

	private operand(
		value: SyntaxOperand,
		level: number,
		source?: OperandSource,
	): void {
		this.operands.push(value);
		this.operandLevels.push(level);
		this.operandLines.push(this.lexer.line);
		if (source) this.operandSources.push(source);
	}

	/** Keeps values that do not belong to an operator in the current branch. */
	private keepOperands(start: number): void {
		for (let i = start; i < this.operands.length; i++) {
			const node: OperandNode = {
				kind: "operand",
				level: this.operandLevels[i],
				value: this.operands[i],
				...(this.keepsTop && { source: this.operandSources[i] }),
			};
			this.add(node);
			this.emit(node);
		}
		this.operands.length = start;
		this.operandLevels.length = start;
		this.operandLines.length = start;
		this.operandSources.length = this.keepsTop ? start : 0;
	}

	/**
	 * Takes the operands an operator at `level` takes. Operands written at
	 * its level or deeper after shallower ones are its own; the shallower
	 * ones stay for the shallower operator that takes them, which versions
	 * that read only their level see next to them. With none at its level,
	 * it takes those written on its own line before the `%_` it is behind,
	 * as `1 2 %_BS` gives `BS` the values older versions read as dangling.
	 */
	private takeOperands(level = 0): SyntaxOperand[] {
		const levels = this.operandLevels;
		const lines = this.operandLines;
		const floor =
			this.frames.findLast((frame) => frame.versionedOperands === this.operands)
				?.operandCount ?? 0;
		let start = levels.length;
		while (start > floor && levels[start - 1] >= level) start--;
		if (start === levels.length) {
			const line = this.lexer.line;
			while (start > floor && lines[start - 1] === line) start--;
		}
		const operands = this.operands.slice(start);
		this.takenSources = this.operandSources.slice(start);
		this.operands.length = start;
		levels.length = start;
		lines.length = start;
		this.operandSources.length = this.keepsTop ? start : 0;
		return operands;
	}

	private add(node: SyntaxNode): void {
		const frame = this.frames.at(-1)!;
		if (frame.mark && !frame.mark.hasOperators) this.attach(frame);
		if (this.frames.length > 1 || this.keepsTop) frame.children.push(node);
	}

	/** Puts a mark that turned out to hold operators where it was opened. */
	private attach(frame: Frame): void {
		if (!frame.mark || frame.mark.hasOperators) return;
		frame.mark.hasOperators = true;
		const parent =
			this.frames[this.frames.indexOf(frame) - 1] ?? this.frames.at(-1)!;
		this.attach(parent);
		if (parent !== this.frames[0] || this.keepsTop) {
			parent.children.push(frame.node!);
		}
	}

	private emit(node: SyntaxNode): void {
		this.onNode?.(node, this.frames.length - 1);
	}

	/** Closes the innermost pair with `closer`, or keeps `closer` as a plain node when it does not close it. */
	private close(closer: OperatorNode): void {
		const at = this.frames.findLastIndex(({ mark }) => !mark);
		const frame = this.frames[at];
		const opener = frame.node;
		const closes =
			opener?.kind === "operator" &&
			(PAIRS.get(opener.operator) === closer.operator ||
				(isMeshStart(opener) && isMeshEnd(closer)));
		if (!closes) {
			this.count(`${closer.operator} not closing ${this.describe(frame)}`);
			this.add(closer);
			this.emit(closer);
			return;
		}
		while (this.frames.length - 1 > at) this.closeMark(undefined, closer.level);
		opener.close = closer;
		this.closeFrame();
	}

	/** Ends the section named `name`, closing what is still open inside it. */
	private endSection(
		name: string,
		text: string,
		level: number,
		bytes?: Uint8Array,
	): void {
		const at = this.frames.findLastIndex((frame) => frame.section === name);
		if (at < 0) {
			this.count(`end of ${name} without its begin`);
			const node: CommentNode = {
				kind: "comment",
				level,
				comment: text,
				...(bytes && { bytes }),
			};
			this.add(node);
			this.emit(node);
			return;
		}
		while (this.frames.length - 1 > at) {
			this.count(
				`${this.describe(this.frames.at(-1)!)} open at the end of ${name}`,
			);
			this.closeFrame();
		}
		const frame = this.frames.at(-1)!;
		const section = frame.node as SectionNode;
		section.end = text;
		section.endLevel = level;
		if (bytes) section.endBytes = bytes;
		const start = frame.operandCount ?? 0;
		if (this.operands.length > start) {
			if (frame.section === VERSIONED_BEGIN) {
				this.keepOperands(start);
			} else {
				section.operands = this.operands.splice(start);
				if (this.keepsTop)
					section.operandSources = this.operandSources.splice(start);
				this.operandLevels.length = start;
				this.operandLines.length = start;
			}
		}
		this.closeFrame();
	}

	private closeFrame(): void {
		const frame = this.frames.at(-1)!;
		if (frame.mark) {
			this.closeMark(undefined, frame.node!.level);
			return;
		}
		this.frames.pop();
		if (frame.node) this.emit(frame.node);
	}

	private describe(frame: Frame): string {
		const { node } = frame;
		if (!node) return "the top";
		return node.kind === "section" ? `section ${frame.section}` : node.operator;
	}

	private count(diagnostic: string): void {
		this.diagnostics[diagnostic] = (this.diagnostics[diagnostic] ?? 0) + 1;
	}
}

function isName(operand: SyntaxOperand | undefined, name: string): boolean {
	return (
		typeof operand === "object" &&
		!Array.isArray(operand) &&
		operand.name === name
	);
}

/** `/Mesh X!` opens a gradient mesh, and `/End X!` closes it. */
function isMeshStart({ operator, operands }: OperatorNode): boolean {
	return operator === "X!" && isName(operands[0], "Mesh");
}

function isMeshEnd({ operator, operands }: OperatorNode): boolean {
	return operator === "X!" && isName(operands[0], "End");
}

/**
 * The bytes of an embedded image that follow its announced data without
 * being announced: its alpha planes. The operands before `%%BeginData`
 * describe it as a matrix, four bounds, then width, height, bits per
 * channel, color channels and alpha channels.
 */
function unannouncedBytes(
	operands: SyntaxOperand[],
	announced: number,
	inRaster: boolean,
): number {
	const index = rasterHeaderIndex(operands);
	if (index < 0 || (index > 0 && !inRaster)) return 0;
	const [matrix, , , , , width, height, bits, channels, alphaChannels] =
		operands.slice(index);
	if (
		!Array.isArray(matrix) ||
		typeof width !== "number" ||
		typeof height !== "number" ||
		bits !== 8 ||
		typeof channels !== "number" ||
		typeof alphaChannels !== "number"
	) {
		return 0;
	}
	const preamble = announced - width * height * channels;
	if (preamble < 0 || preamble > MAX_RASTER_PREAMBLE) return 0;
	return width * height * alphaChannels;
}

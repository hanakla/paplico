import { isDictionary, operatorsOf } from "./artTree";
import {
	numbersOf,
	type Operand,
	type Operation,
	operationOf,
	stringOf,
} from "./operators";
import type { OperatorNode, SectionNode, SyntaxNode } from "./syntax";

/** A gradient as the setup defines it, its stop colors as the file writes them. */
export interface AiGradientDefinition {
	kind: "linear" | "radial";
	stops: AiGradientStop[];
}

export interface AiGradientStop {
	/** Position along the ramp, 0 to 1. */
	offset: number;
	/** Where the blend toward the next stop is half done, 0 to 1. */
	midpoint: number;
	/** Color components by their count: 1 gray, 3 RGB, 4 CMYK, 7 CMYK and RGB. */
	components: number[];
	opacity: number;
}

export interface AiPattern {
	/** The tile rectangle in the pattern's own coordinates. */
	left: number;
	bottom: number;
	right: number;
	top: number;
	/** The operators that draw the tile. */
	operators: OperatorNode[];
}

/**
 * A named art style as the setup writes it: the paint operators of a simple
 * style, or the filters an active style is built from.
 */
export type AiStyleDefinition =
	| { kind: "simple"; operations: Operation[] }
	| { kind: "filters"; filter: AiStyleFilter };

/** A filter of an art style, which holds other filters or paints one part. */
export interface AiStyleFilter {
	name?: string;
	isVisible: boolean;
	children: AiStyleFilter[];
	paint?: { kind: "fill" | "stroke"; operations: Operation[] };
	blend?: { opacity: number; blendMode: number };
	/** Settings of an effect, by the names the file gives them. */
	settings: Map<string, number>;
	arrays?: Map<string, number[]>;
	/** Text entries of an effect, by the names the file gives them. */
	texts: Map<string, string>;
	/** The operands of the color an effect paints with. */
	colorOperands?: Operand[];
}

/** An artboard's corners relative to the ruler origin, y running up. */
export interface AiArtboardBox {
	name?: string;
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/** Operators that set the fill color. */
const COLOR_OPERATORS = new Set(["g", "k", "x", "Xa", "Xx"]);

/** Operators of a style's fill or stroke that the art's paint also takes. */
const STYLE_PAINT_OPERATORS = new Set([
	...COLOR_OPERATORS,
	"p",
	"G",
	"K",
	"X",
	"XA",
	"XX",
	"P",
	"Bg",
	"Xm",
	"Bm",
	"Bh",
	"w",
	"J",
	"j",
	"M",
	"d",
]);

/**
 * Reads what the header and setup sections define for the art that follows:
 * artboards, gradients, patterns, art styles and the text document, as the
 * file writes them.
 */
export class AiSetupReader {
	public readonly gradients = new Map<string, AiGradientDefinition>();
	public readonly patterns = new Map<string, AiPattern>();
	public readonly styles = new Map<string, AiStyleDefinition>();
	/** The text document as written: lines of ASCII85. */
	public textDocumentLines: string[] = [];
	/**
	 * Where the art's origin sits on Illustrator's canvas, whose y axis runs
	 * down. The text document places its frames on that canvas.
	 */
	public canvasOrigin: { x: number; y: number } | undefined;
	/** The artboards in file order. */
	public readonly artboards: AiArtboardBox[] = [];
	/** The crop box of a file that predates artboards: left, bottom, right, top. */
	public cropmarks: number[] | undefined;

	/** The name of the style being read. */
	private styleName: string | undefined;
	/** The filters of the style being read that are still open, outermost first. */
	private styleFilters: AiStyleFilter[] = [];
	/** The fill or stroke of a style filter being read. */
	private stylePaint: AiStyleFilter["paint"];
	private isReadingStyleBlend = false;
	/** The paint operators of the simple style being read, up to its `/Paint ;`. */
	private simpleStyle: Operation[] | undefined;

	/**
	 * Reads a node of the header or the setup: the sections that define
	 * gradients, patterns, art styles and the text document, the crop marks,
	 * and the dictionaries that place the artboards.
	 */
	public read(node: SyntaxNode): void {
		if (node.kind === "comment") {
			if (node.comment.startsWith("AI3_Cropmarks:")) {
				this.cropmarks = node.comment.slice(14).trim().split(/\s+/).map(Number);
			}
			return;
		}
		if (node.kind === "section") {
			this.readSection(node);
			return;
		}
		if (node.kind === "operator" && node.operator === ":") {
			this.readArtboardDictionary(node, {});
		}
	}

	private readSection(section: SectionNode): void {
		const { begin, children } = section;
		if (begin.startsWith("AI5_BeginGradient")) this.readGradient(children);
		else if (begin.startsWith("AI3_BeginPattern")) this.readPattern(children);
		else if (begin.startsWith("AI9_BeginArtStyles")) {
			// The art styles older versions read; newer ones are the same, behind `%_`.
			const operators = operatorsOf(children).filter(
				({ level }) => level === section.level,
			);
			for (const [index, node] of operators.entries()) {
				if (isDictionary(node, "Array")) {
					const entries = node.children ?? [];
					const after =
						node.close &&
						operators[operators.indexOf(node.close, index + 1) + 1];
					const key =
						after?.operator === "," && typeof after.operands[0] === "string"
							? after.operands[0]
							: undefined;
					const filter = this.styleFilters.at(-1);
					if (
						key !== undefined &&
						filter &&
						entries.every(
							(entry) =>
								entry.kind === "operator" &&
								entry.operator === "," &&
								typeof entry.operands[0] === "number",
						)
					) {
						filter.arrays ??= new Map();
						filter.arrays.set(
							key,
							entries.map((entry) =>
								entry.kind === "operator" ? Number(entry.operands[0]) : NaN,
							),
						);
					}
				}
				this.readStyle(operationOf(node));
			}
		} else if (begin.startsWith("AI11_BeginTextDocument")) {
			// The block goes on with other data after the document's own.
			const document = children.find((child) =>
				isDictionary(child, "AI11TextDocument"),
			);
			const [data] = textDataIn(document ? [document] : []);
			this.textDocumentLines = data?.split("\n") ?? [];
		} else {
			for (const child of children) this.read(child);
		}
	}

	/**
	 * Reads a gradient: `Bd` names it, then each stop follows twice, as `BS`
	 * with its opacity and as `Bs` without. A gradient with no `BS` has only
	 * the `Bs` stops.
	 */
	private readGradient(children: SyntaxNode[]): void {
		let gradient: AiGradientDefinition | undefined;
		const withOpacity: AiGradientStop[] = [];
		const withoutOpacity: AiGradientStop[] = [];
		for (const node of operatorsOf(children)) {
			const { operator, operands } = operationOf(node);
			const numbers = numbersOf(operands);
			const name = stringOf(operands);
			if (operator === "Bd" && name !== undefined) {
				gradient = { kind: numbers[0] === 1 ? "radial" : "linear", stops: [] };
				this.gradients.set(name, gradient);
			} else if (operator === "BS" || operator === "Bs") {
				// Both end in the midpoint and the position along the ramp, in
				// percent. `BS` has an opacity and two more values before them.
				const trailing = operator === "BS" ? 5 : 3;
				(operator === "BS" ? withOpacity : withoutOpacity).push({
					offset: (numbers.at(-1) ?? 0) / 100,
					midpoint: (numbers.at(-2) ?? 50) / 100,
					components: numbers.slice(0, -trailing),
					opacity: operator === "BS" ? (numbers.at(-4) ?? 1) : 1,
				});
			}
		}
		if (!gradient) return;
		gradient.stops = (
			withOpacity.length > 0 ? withOpacity : withoutOpacity
		).sort((a, b) => a.offset - b.offset);
	}

	private readStyle(operation: Operation): void {
		const { operator, operands, name } = operation;
		const text = stringOf(operands);
		if (operator === "," && name === "Name" && text !== undefined) {
			this.styleName = text;
			this.styleFilters = [];
			this.stylePaint = undefined;
			this.isReadingStyleBlend = false;
			this.simpleStyle = undefined;
			return;
		}
		if (this.styleName === undefined) return;
		if (operator === ":" && name === "SimpleStyle") {
			this.simpleStyle = [];
		} else if (operator === ";" && name === "Paint" && this.simpleStyle) {
			this.styles.set(this.styleName, {
				kind: "simple",
				operations: this.simpleStyle,
			});
			this.simpleStyle = undefined;
		} else if (this.simpleStyle) {
			this.simpleStyle.push(operation);
		} else {
			this.readStyleFilter(operation, this.styleName);
		}
	}

	/** Follows the filters a style is built from. */
	private readStyleFilter(operation: Operation, styleName: string): void {
		const { operator, operands, name } = operation;
		const filter = this.styleFilters.at(-1);

		if (
			operator === ":" &&
			(name === "CompoundFilter" || name === "BasicFilter")
		) {
			this.styleFilters.push({
				isVisible: true,
				children: [],
				settings: new Map(),
				texts: new Map(),
			});
		} else if (operator === ";" && name === "Execution") {
			const [outermost] = this.styleFilters;
			if (outermost) {
				this.styles.set(styleName, { kind: "filters", filter: outermost });
			}
			this.styleFilters = [];
		} else if (!filter) {
		} else if (COLOR_OPERATORS.has(operator)) {
			filter.colorOperands ??= operands;
			if (this.stylePaint) this.stylePaint.operations.push(operation);
		} else if (operator === "," && name === "Filter") {
			filter.name ??= stringOf(operands);
		} else if (operator === "," && name === "Visible") {
			filter.isVisible = numbersOf(operands)[0] !== 0;
		} else if (
			operator === "," &&
			(name === "Real" || name === "Int" || name === "Bool")
		) {
			const key = stringOf(operands);
			const [value] = numbersOf(operands);
			if (key !== undefined && value !== undefined) {
				filter.settings.set(key, value);
			}
		} else if (operator === "," && name === "UnicodeString") {
			// The value comes before the name it is filed under.
			const [value, key] = operands.filter(
				(operand) => typeof operand === "string",
			);
			if (key !== undefined) filter.texts.set(key, value);
		} else if (operator === "," && name === "Part") {
			this.styleFilters.pop();
			this.styleFilters.at(-1)?.children.push(filter);
		} else if (operator === ":" && name === "FillStyle") {
			this.stylePaint = { kind: "fill", operations: [] };
		} else if (operator === ":" && name === "StrokeStyle") {
			this.stylePaint = { kind: "stroke", operations: [] };
		} else if (operator === ":" && name === "BlendStyle") {
			this.isReadingStyleBlend = true;
		} else if (operator === ";" && name === "Def") {
			filter.paint ??= this.stylePaint;
			this.stylePaint = undefined;
			this.isReadingStyleBlend = false;
		} else if (operator === "Xy" && this.isReadingStyleBlend) {
			const [blendMode = 0, opacity = 1] = numbersOf(operands);
			filter.blend = { opacity, blendMode };
		} else if (this.stylePaint && STYLE_PAINT_OPERATORS.has(operator)) {
			this.stylePaint.operations.push(operation);
		}
	}

	/**
	 * Reads a pattern: the art of its tile, written for newer versions, then
	 * `E`, which takes its name and its tile rectangle.
	 */
	private readPattern(children: SyntaxNode[]): void {
		const operators = operatorsOf(children);
		const end = operators.findLast(({ operator }) => operator === "E");
		if (!end) return;
		const [name, left, bottom, right, top] = end.operands;
		if (
			typeof name !== "string" ||
			typeof left !== "number" ||
			typeof bottom !== "number" ||
			typeof right !== "number" ||
			typeof top !== "number"
		) {
			return;
		}
		this.patterns.set(name, {
			left,
			bottom,
			right,
			top,
			operators: operators.filter(({ level }) => level === end.level + 1),
		});
	}

	/**
	 * Reads the entries of a dictionary that may place an artboard into
	 * `board`: its corners relative to the ruler origin, its corner on the
	 * canvas and its name. A dictionary with both corners is an artboard.
	 */
	private readArtboardDictionary(
		dictionary: OperatorNode,
		board: {
			topLeft?: number[];
			bottomRight?: number[];
			canvasTopLeft?: number[];
			name?: string;
		},
	): void {
		for (const node of dictionary.children ?? []) {
			if (node.kind !== "operator") continue;
			if (node.operator === ":") {
				this.readArtboardDictionary(node, board);
				continue;
			}
			if (node.operator !== ",") continue;
			const { operands, name } = operationOf(node);
			const [x, y] = numbersOf(operands);
			const key = operands.at(-1);
			if (name === "RealPointRelToROrigin" && key === "PositionPoint1") {
				board.topLeft = [x, y];
			} else if (name === "RealPointRelToROrigin" && key === "PositionPoint2") {
				board.bottomRight = [x, y];
			} else if (name === "RealPoint" && key === "RulerOrigin") {
				board.canvasTopLeft = [x, y];
			} else if (name === "UnicodeString" && key === "Name") {
				board.name = stringOf(operands);
			}
		}
		const { topLeft, bottomRight, canvasTopLeft, name } = board;
		// The entries of nested dictionaries add up to one artboard, which
		// the dictionary that completes it ends.
		for (const key of Object.keys(board))
			delete board[key as keyof typeof board];
		if (!topLeft || !bottomRight) return;
		this.artboards.push({
			name,
			left: topLeft[0],
			top: topLeft[1],
			right: bottomRight[0],
			bottom: bottomRight[1],
		});
		// An artboard's corner is written in both spaces, which gives the offset.
		if (canvasTopLeft) {
			this.canvasOrigin ??= {
				x: canvasTopLeft[0] - topLeft[0],
				y: canvasTopLeft[1] + topLeft[1],
			};
		}
	}
}

/** The text data written in `nodes`, such as a text document's ASCII85, in order. */
function textDataIn(nodes: SyntaxNode[]): string[] {
	return nodes.flatMap((node) => {
		if (node.kind === "data")
			return typeof node.data === "string" ? [node.data] : [];
		if (node.kind === "section") return textDataIn(node.children);
		if (node.kind === "operator") return textDataIn(node.children ?? []);
		return [];
	});
}

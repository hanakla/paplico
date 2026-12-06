import {
	createDefaultContentAppearance,
	type FillColor,
	generateUid,
	type SolidColor,
	type TextElement,
	type TextParagraph,
	type TextStyle,
} from "@paplico/core/schema";
import { linearMatrixToTransform } from "@paplico/core/utils";
import type { AiColors } from "./color";
import { weightOfPostScriptName } from "./fonts";
import {
	type TextDocumentDictionary as Dictionary,
	dictionary,
	list,
	type TextDocumentNode as Node,
	number,
	numbers,
	readTextDocument,
} from "./parse/textDocumentData";

/**
 * Keys of the text document. Illustrator writes its text engine's data with
 * numbers for names; these are the ones read here, named after what they hold.
 */
const KEY = {
	resources: "0",
	document: "1",
	fonts: "1",
	frames: "8",
	list: "0",
	entry: "0",
	stories: "1",
	defaultCharacter: "2",
	defaultParagraph: "3",
	model: "0",
	view: "1",
	text: "0",
	paragraphRuns: "5",
	styleRuns: "6",
	runLength: "1",
	paragraphFeatures: "5",
	characterFeatures: "6",
	viewColumns: "2",
	children: "6",
	frameIndex: "10",
	nodeKind: "99",
	segmentStart: "20",
	glyphs: "6",
	glyphAdjustments: "0",
	glyphAdjustmentLengths: "1",
	glyphLead: "2",
	glyphTrail: "3",
	glyphKerning: "7",
	glyphCharacters: "10",
	characterOffset: "0",
	framePoint: "0",
	framePath: "1",
	frameData: "2",
	frameType: "0",
	frameRange: "6",
	frameDirection: "1",
	frameMatrix: "2",
	fontName: "0",
	fontAxes: "4",
	// Character features
	font: "0",
	fontSize: "1",
	autoLeading: "4",
	leading: "5",
	horizontalScale: "6",
	verticalScale: "7",
	tracking: "8",
	kerningMethod: "11",
	baselineDirection: "35",
	fillPaint: "53",
	strokePaint: "54",
	fillEnabled: "56",
	strokeEnabled: "57",
	strokeWidth: "63",
	paintStyleName: "5",
	paintData: "0",
	paintKind: "0",
	paintValues: "1",
	// Paragraph features
	justification: "0",
	autoLeadingRatio: "7",
	leadingType: "8",
} as const;

/** `leadingType` of a paragraph whose leading runs from line top to line top. */
const TOP_TO_TOP = 1;

/** Auto leading, as a ratio to the font size, when a paragraph names none. */
const AUTO_LEADING = 1.2;

/**
 * How far the baseline sits below the top of the em box, in ems. Fonts with
 * Japanese share this em box.
 */
const EM_BOX_ASCENT = 0.88;

/** `baselineDirection` of characters set across a vertical line, side by side. */
const TATE_CHU_YOKO = 3;

/**
 * `nodeKind` of glyph runs a segment sets across its line as one cell, such as
 * tate-chu-yoko. It holds glyph runs in the segment's place.
 */
const GLYPH_GROUP = "GG";

/** `kerningMethod` of characters spaced by the shapes of their glyphs. */
const OPTICAL_KERNING = 2;

/** Smallest adjustment kept, in ems. Smaller ones are rounding of the file's numbers. */
const MIN_KERNING_ADJUST = 0.0005;

/** `nodeKind` of a stretch of a composed line, which holds glyph runs. */
const SEGMENT = "S";

/** `paintKind` of a paint that only refers to a named art style. */
const STYLE_PAINT = 0;

/** `frameType` of a frame whose text runs along its path. */
const ON_PATH = 2;

/** How far apart two frame coordinates may be and still be the same, in points. */
const EPSILON = 0.01;

/** `frameDirection` of a frame whose lines run top to bottom. */
const VERTICAL = 2;

/** Ends a paragraph. */
const PARAGRAPH_BREAK = "\r";
/** Breaks the line without ending the paragraph. */
const LINE_BREAK = "\u0003";

const ALIGNMENTS: TextParagraph["alignment"][] = ["left", "right", "center"];

/** A text element built from a frame of a story. */
interface AiText {
	element: TextElement;
	/**
	 * Where a text on a path starts on its path: the whole part counts the
	 * path's curves before it, the fraction runs along the curve it is on.
	 */
	pathStart?: number;
	/** Whether the text flows inside a frame that is not a rectangle. */
	isShaped?: boolean;
}

/**
 * The text of an Illustrator file. Text objects in the art only point into
 * this document, which holds every story's characters, their styles and the
 * frames they are set in.
 */
export class AiTextDocument {
	private readonly root: Dictionary;
	private readonly canvasOrigin: { x: number; y: number };
	private readonly colors: AiColors;
	private readonly styleFill: (styleName: string) => FillColor | undefined;

	/**
	 * @param lines The document as the file writes it: lines of ASCII85.
	 * @param canvasOrigin Where the art's origin sits on the canvas the frames
	 * are placed on.
	 * @param styleFill Gives the fill of a named art style, which a run of
	 * text may refer to instead of carrying a color.
	 */
	public constructor(
		lines: string[],
		canvasOrigin: { x: number; y: number },
		colors: AiColors,
		styleFill: (styleName: string) => FillColor | undefined,
	) {
		this.root = readTextDocument(lines);
		this.canvasOrigin = canvasOrigin;
		this.colors = colors;
		this.styleFill = styleFill;
	}

	/**
	 * Builds the text element of one frame of a story, or undefined when it
	 * has no text or no such frame. The first frame holds the story's text;
	 * the others only receive what flows into them.
	 */
	public createElement(
		storyIndex: number,
		frameIndex: number,
	): AiText | undefined {
		const document = dictionary(this.root[KEY.document]);
		const story = dictionary(list(document[KEY.stories])[storyIndex]);
		const model = dictionary(story[KEY.model]);
		const text = model[KEY.text];
		const frame = this.frameOf(story, frameIndex);
		if (typeof text !== "string" || !frame) return undefined;

		const data = dictionary(frame[KEY.frameData]);
		const vertical = data[KEY.frameDirection] === VERTICAL;
		const paragraphs = this.paragraphs(
			text,
			model,
			document,
			composedGaps(story[KEY.view]),
		);
		// Vertical text in Illustrator lays Latin and the like on its side.
		if (vertical) {
			for (const { runs } of paragraphs) {
				for (const { style } of runs) style.textOrientation = "mixed";
			}
		}
		const firstStyle = paragraphs.at(0)?.runs.at(0)?.style;
		if (!firstStyle) return undefined;

		const [a, b, c, d, tx, ty] = numbers(
			data[KEY.frameMatrix],
			[1, 0, 0, 1, 0, 0],
		);
		const path = numbers(dictionary(frame[KEY.framePath])[KEY.list], []);
		const isOnPath = data[KEY.frameType] === ON_PATH;
		// An area frame is its path; a point frame has a point instead, and a
		// text on a path starts from the path's first point. An area frame
		// drawn as a single point sets its text as from a point.
		const area = frame[KEY.framePoint] || isOnPath ? undefined : boxOf(path);
		const box =
			area && (area.width > EPSILON || area.height > EPSILON)
				? area
				: undefined;
		const [px, py] = box
			? [box.left, box.top]
			: numbers(frame[KEY.framePoint], path.slice(0, 2));
		if (px === undefined || py === undefined) return undefined;

		// The canvas runs down, the art up.
		const x = a * px + c * py + tx - this.canvasOrigin.x;
		const y = this.canvasOrigin.y - (b * px + d * py + ty);
		// The frame's matrix between spaces whose y axis runs down. A text on a
		// path takes its turn from the path, which the art writes turned.
		const linear = isOnPath
			? { m00: 1, m01: 0, m10: 0, m11: 1 }
			: { m00: a, m01: -c, m10: -b, m11: d };
		const element: TextElement = {
			type: "text",
			id: generateUid("obj"),
			// A vertical line is centred on the frame's point and starts at the
			// top of its first em box; the layout puts the glyphs' left edge
			// and the first glyph's baseline there.
			x: vertical && !box ? x - firstStyle.fontSize / 2 : x,
			y: vertical && !box ? y - firstStyle.fontSize * EM_BOX_ASCENT : y,
			// A transform turns, scales and skews its element around the canvas
			// origin, so the translation brings the frame's point back to where
			// it was.
			transform: linearMatrixToTransform(
				linear,
				x - (linear.m00 * x + linear.m01 * y),
				y - (linear.m10 * x + linear.m11 * y),
			),
			opacity: 1,
			blendMode: "normal",
			content: { paragraphs: frameIndex === 0 ? paragraphs : [] },
			defaultStyle: firstStyle,
			layout: {
				writingMode: vertical ? "vertical-rl" : "horizontal-tb",
				boxWidth: box?.width ?? "auto",
				boxHeight: box?.height ?? "auto",
				overflow: box ? "hidden" : "visible",
				wordWrap: box !== undefined,
			},
			filters: [createDefaultContentAppearance()],
		};
		const [pathStart] = numbers(data[KEY.frameRange], []);
		return {
			element,
			...(isOnPath && { pathStart: pathStart ?? 0 }),
			...(box && !isRectangle(path, box) && { isShaped: true }),
		};
	}

	/** The frame of the story at `frameIndex`, in the order its text runs through them. */
	private frameOf(
		story: Dictionary,
		frameIndex: number,
	): Dictionary | undefined {
		const column = dictionary(
			list(dictionary(story[KEY.view])[KEY.viewColumns])[0],
		);
		const index = dictionary(list(column[KEY.children])[frameIndex])[
			KEY.frameIndex
		];
		if (typeof index !== "number") return undefined;
		const resources = dictionary(this.root[KEY.resources]);
		const frames = list(dictionary(resources[KEY.frames])[KEY.list]);
		return dictionary(dictionary(frames[index])[KEY.entry]);
	}

	private paragraphs(
		text: string,
		model: Dictionary,
		document: Dictionary,
		gaps: Map<number, ComposedGap>,
	): TextParagraph[] {
		// A story set entirely in the default style writes no style runs.
		const writtenRuns = runs(model[KEY.styleRuns], KEY.characterFeatures);
		const styleRuns =
			writtenRuns.length > 0
				? writtenRuns
				: [{ features: {}, end: text.length }];
		const paragraphRuns = runs(model[KEY.paragraphRuns], KEY.paragraphFeatures);
		const defaultCharacter = dictionary(document[KEY.defaultCharacter]);
		const defaultParagraph = dictionary(document[KEY.defaultParagraph]);

		const paragraphs: TextParagraph[] = [];
		let current: TextParagraph["runs"] = [];
		/** The line just ended: its largest leading and font size, in points. */
		let previous: { leading: number; fontSize: number } | undefined;
		const characterFeaturesAt = (at: number) => ({
			...defaultCharacter,
			...styleRuns.find((run) => at < run.end)?.features,
		});
		// What the composed line puts in front of the character at `at`, in
		// points, on top of what the layout spaces characters by itself.
		const spaceBefore = (at: number): number => {
			const gap = gaps.get(at);
			if (!gap) return 0;
			if (gap.previous === undefined) return gap.lead;
			const before = characterFeaturesAt(gap.previous);
			const tracking =
				(number(before[KEY.tracking], 0) / 1000) *
				number(before[KEY.fontSize], 12);
			// The layout kerns by the font. Optical kerning comes from the
			// glyphs' shapes, which only the composed line records.
			const fontKerning =
				before[KEY.kerningMethod] === OPTICAL_KERNING ? 0 : gap.kerning;
			return gap.trail - tracking - fontKerning + gap.lead;
		};
		const paragraphFeaturesAt = (at: number) => ({
			...defaultParagraph,
			...paragraphRuns.find((run) => at < run.end)?.features,
		});
		const endParagraph = (at: number) => {
			if (current.length > 0) {
				const features = paragraphFeaturesAt(at);
				const justification = features[KEY.justification];
				const line = {
					leading: Math.max(
						...current.map(
							({ style }) =>
								(style.lineHeight ?? AUTO_LEADING) * style.fontSize,
						),
					),
					fontSize: Math.max(...current.map(({ style }) => style.fontSize)),
				};
				// Top-to-top leading measures from the top of the line above. The
				// layout measures from its baseline, so a line takes the leading
				// that puts its baseline where the top-to-top leading does.
				if (
					previous &&
					features[KEY.leadingType] === TOP_TO_TOP &&
					current.every(({ style }) => style.fontSize > 0)
				) {
					const baselineAdvance =
						previous.leading +
						EM_BOX_ASCENT * (line.fontSize - previous.fontSize);
					current = current.map((run) => ({
						...run,
						style: {
							...run.style,
							lineHeight: baselineAdvance / run.style.fontSize,
						},
					}));
				}
				previous = line;
				paragraphs.push({
					runs: current,
					alignment:
						(typeof justification === "number"
							? ALIGNMENTS[justification]
							: undefined) ?? "justify",
					// The layout spaces lines by the leading of their characters;
					// the paragraph keeps its first character's.
					lineHeight: current[0].style.lineHeight ?? AUTO_LEADING,
					indent: 0,
					spacing: { before: 0, after: 0 },
				});
			}
			current = [];
		};

		let start = 0;
		for (const run of styleRuns) {
			const features = { ...defaultCharacter, ...run.features };
			const style = this.style(features);
			const scale = {
				scaleX: number(features[KEY.horizontalScale], 1),
				scaleY: number(features[KEY.verticalScale], 1),
			};
			const isScaled = scale.scaleX !== 1 || scale.scaleY !== 1;
			const fixedLeading =
				features[KEY.autoLeading] === false
					? number(features[KEY.leading], 0) / style.fontSize || undefined
					: undefined;
			let at = start;
			for (const part of text.slice(start, run.end).split(BREAKS)) {
				if (part === PARAGRAPH_BREAK || part === LINE_BREAK) endParagraph(at);
				else if (part !== "") {
					// Each character carries its own leading, the distance from the
					// line above to its baseline.
					const lineHeight =
						fixedLeading ??
						number(paragraphFeaturesAt(at)[KEY.autoLeadingRatio], AUTO_LEADING);
					const partStart = at;
					const charOverrides = Array.from(part, (_, charIndex) => ({
						charIndex,
						kerningAdjust: spaceBefore(partStart + charIndex) / style.fontSize,
						...(isScaled && scale),
					})).filter(
						({ kerningAdjust }) =>
							Math.abs(kerningAdjust) > MIN_KERNING_ADJUST || isScaled,
					);
					current.push({
						text: part,
						style: { ...style, lineHeight },
						...(charOverrides.length > 0 && { charOverrides }),
					});
				}
				at += part.length;
			}
			start = run.end;
		}
		endParagraph(text.length);
		return paragraphs;
	}

	private style(features: Dictionary): TextStyle {
		const resources = dictionary(this.root[KEY.resources]);
		const fonts = list(dictionary(resources[KEY.fonts])[KEY.list]);
		const font = dictionary(
			dictionary(fonts[number(features[KEY.font], 0)])[KEY.entry],
		);
		const fontEntry = dictionary(font[KEY.entry]);
		const fontName = fontEntry[KEY.fontName];
		const postScriptName = typeof fontName === "string" ? fontName : "";
		// An instance of a variable font carries the value of each axis in
		// 16.16 fixed point, the weight first.
		const [axisWeight] = numbers(fontEntry[KEY.fontAxes], []);

		const fillPaint = dictionary(features[KEY.fillPaint]);
		const paintData = dictionary(fillPaint[KEY.paintData]);
		const styleName = fillPaint[KEY.paintStyleName];
		const styleFill =
			paintData[KEY.paintValues] === undefined &&
			paintData[KEY.paintKind] === STYLE_PAINT &&
			typeof styleName === "string"
				? this.styleFill(styleName)
				: undefined;
		return {
			fontFamily: postScriptName,
			// A local font is addressed by its PostScript name, which is what
			// Illustrator stores.
			fontSource: { loaderId: "local", fontId: postScriptName },
			fontSize: number(features[KEY.fontSize], 12),
			fontWeight:
				axisWeight === undefined
					? weightOfPostScriptName(postScriptName)
					: axisWeight / 65_536,
			fill:
				features[KEY.fillEnabled] === false
					? null
					: (styleFill ?? this.paintColor(fillPaint)),
			...(features[KEY.strokeEnabled] === true && {
				stroke: this.paintColor(dictionary(features[KEY.strokePaint])),
				strokeWidth: number(features[KEY.strokeWidth], 1),
			}),
			underline: false,
			strikethrough: false,
			letterSpacing: number(features[KEY.tracking], 0) / 1000,
			baselineShift: 0,
			...(features[KEY.baselineDirection] === TATE_CHU_YOKO && {
				tateChuYoko: true,
			}),
		};
	}

	/** The color a character's fill or stroke paint carries. */
	private paintColor(paint: Dictionary): SolidColor {
		// The values are an alpha followed by the color's components.
		const [alpha, ...components] = numbers(
			dictionary(paint[KEY.paintData])[KEY.paintValues],
			[1, 0],
		);
		return {
			type: "solid",
			color: this.colors.fromComponents(components, alpha),
		};
	}
}

const BREAKS = new RegExp(`(${PARAGRAPH_BREAK}|${LINE_BREAK})`);

/** Whether every point of `path` is a corner of `box`, its bounds. */
function isRectangle(
	path: number[],
	box: { left: number; top: number; width: number; height: number },
): boolean {
	const onEdge = (value: number, low: number, size: number) =>
		Math.abs(value - low) < EPSILON || Math.abs(value - low - size) < EPSILON;
	for (let i = 0; i < path.length; i += 2) {
		if (
			!onEdge(path[i], box.left, box.width) ||
			!onEdge(path[i + 1], box.top, box.height)
		) {
			return false;
		}
	}
	return true;
}

/** The box around a frame's path, whose numbers are pairs of x and y. */
function boxOf(
	path: number[],
): { left: number; top: number; width: number; height: number } | undefined {
	if (path.length === 0) return undefined;
	const xs = path.filter((_, i) => i % 2 === 0);
	const ys = path.filter((_, i) => i % 2 === 1);
	const left = Math.min(...xs);
	const top = Math.min(...ys);
	return {
		left,
		top,
		width: Math.max(...xs) - left,
		height: Math.max(...ys) - top,
	};
}

/**
 * What a composed line puts between a character and the one before it, in
 * points. The line records each character's spacing with the character.
 */
interface ComposedGap {
	/** Offset of the character before the gap; a line's first has none. */
	previous?: number;
	/** What follows the character before: its tracking, kerning and trimming. */
	trail: number;
	/** The kerning within `trail`. */
	kerning: number;
	/** What leads the character itself. */
	lead: number;
}

/**
 * The gaps the composed lines under `node` put in front of characters, by the
 * character's offset in the story.
 */
function composedGaps(
	node: Node | undefined,
	gaps = new Map<number, ComposedGap>(),
): Map<number, ComposedGap> {
	if (Array.isArray(node)) {
		for (const item of node) composedGaps(item, gaps);
		return gaps;
	}
	const entries = dictionary(node);
	if (nodeKindOf(entries) !== SEGMENT) {
		for (const child of Object.values(entries)) composedGaps(child, gaps);
		return gaps;
	}

	const gapAt = (at: number) => {
		const gap = gaps.get(at) ?? { trail: 0, kerning: 0, lead: 0 };
		gaps.set(at, gap);
		return gap;
	};
	const start = number(entries[KEY.segmentStart], 0);
	let at = start;
	for (const glyphRun of glyphRuns(list(entries[KEY.children]))) {
		// A run without adjustments still covers characters, so each run
		// starts at the offset it writes, which the file leaves out when 0.
		const [firstCharacter] = list(
			dictionary(dictionary(glyphRun)[KEY.glyphCharacters])[KEY.list],
		);
		if (firstCharacter) {
			at = start + number(dictionary(firstCharacter)[KEY.characterOffset], 0);
		}
		const glyphs = dictionary(dictionary(glyphRun)[KEY.glyphs]);
		// Characters in a row with the same adjustment share one entry.
		const lengths = numbers(glyphs[KEY.glyphAdjustmentLengths], []);
		for (const [i, node] of list(glyphs[KEY.glyphAdjustments]).entries()) {
			const adjustment = dictionary(node);
			for (const end = at + (lengths[i] ?? 1); at < end; at++) {
				gapAt(at).lead = number(adjustment[KEY.glyphLead], 0);
				Object.assign(gapAt(at + 1), {
					previous: at,
					trail: number(adjustment[KEY.glyphTrail], 0),
					kerning: number(adjustment[KEY.glyphKerning], 0),
				});
			}
		}
	}
	return gaps;
}

/** The glyph runs of a segment in text order, with each group's runs in its place. */
function glyphRuns(nodes: Node[]): Node[] {
	return nodes.flatMap((node) => {
		const entries = dictionary(node);
		return nodeKindOf(entries) === GLYPH_GROUP
			? glyphRuns(list(entries[KEY.children]))
			: [node];
	});
}

function nodeKindOf(entries: Dictionary): string | undefined {
	const kind = entries[KEY.nodeKind];
	if (typeof kind !== "object" || !("name" in kind)) return undefined;
	return typeof kind.name === "string" ? kind.name : undefined;
}

/** Reads a list of runs into their features and the offset each ends at. */
function runs(
	node: Node | undefined,
	featuresKey: string,
): { end: number; features: Dictionary }[] {
	let end = 0;
	return list(dictionary(node)[KEY.list]).map((run) => {
		const sheet = dictionary(dictionary(dictionary(run)[KEY.entry])[KEY.entry]);
		end += number(dictionary(run)[KEY.runLength], 0);
		return { end, features: dictionary(sheet[featuresKey]) };
	});
}

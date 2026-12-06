import type { OperatorNode, SectionNode, SyntaxNode } from "./syntax";

/**
 * An object of the art, read from the syntax tree: the objects older
 * versions read, each with the art newer versions read in its place. It is
 * plain data, so a page can be written out as JSON and looked at as a whole.
 */
export type ArtNode =
	| PathNode
	| TextNode
	| ImageNode
	| MeshNode
	| ContainerNode
	| RepeatNode
	| PluginNode
	| NewerArtNode
	| StateNode;

/** The part every object older versions read has. */
interface ObjectBase {
	/**
	 * The object's own operators: the state set before it, then its opening
	 * operator, or for a path or a text all of its operators.
	 */
	operators: OperatorNode[];
	/** The art dictionary written after the object. */
	dictionary?: ArtDictionary;
	/** The state set after the object and the `XW` that gives it its art style. */
	style: OperatorNode[];
	/** The art newer versions read in place of this object. */
	newer?: ArtNode[];
	/** The state and `XW` written after the newer-version art, which style that art. */
	newerStyle?: OperatorNode[];
}

export interface PathNode extends ObjectBase {
	kind: "path";
}

export interface TextNode extends ObjectBase {
	kind: "text";
}

export interface ImageNode extends ObjectBase {
	kind: "image";
	/** The section that holds the image. */
	block: SectionNode;
}

export interface MeshNode extends ObjectBase {
	kind: "mesh";
	/** The `/Mesh X!` node that holds the mesh's entries. */
	block: OperatorNode;
}

/** A group, a clip group or a compound path: the objects between its operator pair. */
export interface ContainerNode extends ObjectBase {
	kind: "group" | "clip" | "compound";
	children: ArtNode[];
	close?: OperatorNode;
	/**
	 * Whether a newer-version text written after this group stands in its
	 * place. The text is built where it is written, after the path it runs
	 * along or flows in, and this group is not built.
	 */
	isReplaced?: boolean;
}

export interface RepeatNode extends ObjectBase {
	kind: "repeat";
	children: ArtNode[];
	close?: OperatorNode;
	/** The setting entries written inside it. */
	entries: OperatorNode[];
}

/**
 * A plugin group: the result it writes, which starts with `Ap`, then the
 * `XP` that closes it. It writes no operator of its own before its art.
 */
export interface PluginNode extends ObjectBase {
	kind: "plugin";
	result: ArtNode;
	/**
	 * The source art newer versions write before the result: the one object
	 * just before it, or for a deform effect its envelope and the art it
	 * deforms. Older versions do not read it.
	 */
	source: ArtNode[];
	close: OperatorNode;
}

/** Art newer versions read where it is written, in place of no object. */
export interface NewerArtNode {
	kind: "newer";
	art: ArtNode[];
	/** The state and `XW` written after the art, which style it. */
	style: OperatorNode[];
}

/** Operators that set state for all that follows, such as a layer's start and end. */
export interface StateNode {
	kind: "state";
	operators: OperatorNode[];
}

/** An object older versions read, which a dictionary, a style or newer art goes with. */
export type ObjectNode = Exclude<ArtNode, NewerArtNode | StateNode>;

export type ContainerKind = ContainerNode["kind"] | RepeatNode["kind"];

/**
 * An art dictionary, with the art written inside it in the order it is
 * written: each `X=` entry's art, and the art a mask writes bare.
 */
export interface ArtDictionary {
	node: OperatorNode;
	arts: ArtNode[][];
}

/**
 * Reads the art of a syntax node, at `level`, into objects. Nodes written
 * one level deeper after an object are the art newer versions read in its
 * place, which is read one level deeper in turn.
 */
export function artNodesOf(nodes: SyntaxNode[], level = 0): ArtNode[] {
	const reader = new ArtNodeReader(level);
	for (const node of nodes) reader.read(node);
	return reader.end();
}

/** The operator nodes of `nodes` in the order they are written, containers opened. */
export function operatorsOf(nodes: SyntaxNode[]): OperatorNode[] {
	const out: OperatorNode[] = [];
	const visit = (node: SyntaxNode) => {
		if (node.kind === "section") {
			for (const child of node.children) visit(child);
			return;
		}
		if (node.kind !== "operator") return;
		out.push(node);
		for (const child of node.children ?? []) visit(child);
		if (node.close) out.push(node.close);
	};
	for (const node of nodes) visit(node);
	return out;
}

/** Whether `node` is the `:` that opens a dictionary named `name`. */
export function isDictionary(node: SyntaxNode, name: string): boolean {
	return (
		node.kind === "operator" &&
		node.operator === ":" &&
		node.operands.some(
			(operand) =>
				typeof operand === "object" &&
				!Array.isArray(operand) &&
				operand.name === name,
		)
	);
}

/**
 * Whether a node inside a dictionary is one of its entries, not art: an
 * entry, a nested dictionary or its end, an `X=` art entry, or data.
 */
export function isEntry(node: SyntaxNode): boolean {
	if (node.kind === "operator") return ENTRY_OPERATORS.has(node.operator);
	return node.kind !== "section";
}

/**
 * What the reader is in the middle of: nothing, a path between its `m` and
 * the operator that paints it, or a run of art written for newer versions.
 */
type Reading =
	| { kind: "idle" }
	| { kind: "path"; node: PathNode }
	| { kind: "newer"; run: SyntaxNode[] };

/** A container being read, with what is read into it. */
interface OpenContainer {
	children: ArtNode[];
	/** For a repeat object, where its setting entries go. */
	entries?: OperatorNode[];
	/** Newer-version art that is the source of the plugin group that follows. */
	pluginSource?: ArtNode[];
}

class ArtNodeReader {
	/** The containers open, innermost last. The bottom one holds the nodes read at the top. */
	private readonly open: OpenContainer[] = [{ children: [] }];
	/** State operators read since the last node, which come before the next one. */
	private pending: OperatorNode[] = [];
	private reading: Reading = { kind: "idle" };
	/** The node read last, which a dictionary, a style or newer art goes with. */
	private last: ArtNode | undefined;
	private readonly level: number;

	public constructor(level: number) {
		this.level = level;
	}

	public read(node: SyntaxNode): void {
		if (node.level > this.level) {
			this.readDeeper(node);
			return;
		}
		this.endNewer(node);
		this.readOwn(node);
	}

	public end(): ArtNode[] {
		this.endNewer();
		this.finishPath();
		if (this.pending.length > 0) this.add(this.stateNode([]));
		return this.open[0].children;
	}

	/** Reads a node written for newer versions than this reader's. */
	private readDeeper(node: SyntaxNode): void {
		if (this.reading.kind === "newer") {
			this.reading.run.push(node);
			return;
		}
		if (isDictionary(node, "ArtDictionary")) {
			this.readOwn(node);
			return;
		}
		// A repeat object's settings may be written inside the art it repeats.
		const entries = this.open.findLast((each) => each.entries)?.entries;
		if (entries && node.kind === "operator" && isSetting(node)) {
			entries.push(node);
			return;
		}
		this.finishPath();
		this.reading = { kind: "newer", run: [node] };
	}

	private readOwn(node: SyntaxNode): void {
		if (
			node.kind === "comment" ||
			node.kind === "data" ||
			node.kind === "operand"
		)
			return;
		if (node.kind === "section") {
			this.readSection(node);
			return;
		}
		const { operator } = node;
		if (operator === ":") {
			this.readDictionary(node);
			return;
		}
		if (operator === "X!" && node.children) {
			this.finishPath();
			this.add({ kind: "mesh", ...this.objectStart(), block: node });
			return;
		}
		const kind = CONTAINERS.get(operator);
		if (kind) {
			this.readContainer(kind, node);
			return;
		}
		if (node.children) {
			// A layer and a gradient block hold the art written inside them.
			this.readOpened(node);
			return;
		}
		this.readOperator(node);
	}

	private readSection(section: SectionNode): void {
		if (IMAGE_SECTIONS.some((begin) => section.begin.startsWith(begin))) {
			this.finishPath();
			this.add({ kind: "image", ...this.objectStart(), block: section });
			return;
		}
		// What older versions read in place of versioned content is left out.
		for (const child of section.children) this.read(child);
	}

	private readDictionary(node: OperatorNode): void {
		if (isDictionary(node, "ArtDictionary")) {
			this.finishPath();
			const object = this.lastObject();
			// A layer's dictionary says nothing about the art.
			if (object) object.dictionary = dictionaryOf(node);
			return;
		}
		if (isDictionary(node, "AI11Text")) {
			this.finishPath();
			this.add({
				kind: "text",
				operators: [...this.takePending(), ...operatorsOf([node])],
				style: [],
			});
			return;
		}
		if (
			isDictionary(node, "GridRepeatObject") ||
			isDictionary(node, "RadialRepeatObject")
		) {
			this.readContainer("repeat", node);
			return;
		}
		// Other dictionaries, such as a repeat's art entry, hold the art written inside them.
		this.readOpened(node);
	}

	/**
	 * Reads a pair's opener, the art inside it and its closer as they come. A
	 * gradient block that paints the path being read ends with that path, so
	 * its closer goes to the path and not to what follows.
	 */
	private readOpened(node: OperatorNode): void {
		const painted =
			node.operator === "Bb" && this.reading.kind === "path"
				? this.reading.node
				: undefined;
		this.readOperator(bare(node));
		for (const child of node.children ?? []) this.read(child);
		if (!node.close) return;
		if (painted && this.last === painted && this.reading.kind === "idle") {
			painted.operators.push(node.close);
		} else this.read(node.close);
	}

	private readContainer(kind: ContainerKind, opener: OperatorNode): void {
		this.finishPath();
		const start = this.objectStart(bare(opener));
		const container: OpenContainer = {
			children: [],
			...(kind === "repeat" && { entries: [] }),
		};
		this.open.push(container);
		for (const child of opener.children ?? []) this.read(child);
		this.endNewer();
		this.finishPath();
		// State set at the end of a container is set before the container closes.
		if (this.pending.length > 0) this.add(this.stateNode([]));
		this.open.pop();
		const { children } = container;
		this.add(
			kind === "repeat"
				? {
						kind,
						...start,
						children,
						close: opener.close,
						entries: container.entries ?? [],
					}
				: { kind, ...start, children, close: opener.close },
		);
	}

	private readOperator(node: OperatorNode): void {
		const { operator } = node;
		if (LAYER_OPERATORS.has(operator)) {
			this.finishPath();
			this.add(this.stateNode([node]));
			return;
		}
		if (operator === "XP") {
			this.finishPath();
			this.closePluginGroup(node);
			return;
		}
		if (operator === "XW") {
			this.finishPath();
			this.readStyle(node);
			return;
		}
		// An image ends with a paint operator of no path.
		const { last } = this;
		if (
			this.reading.kind !== "path" &&
			PAINT_OPERATORS.has(operator) &&
			last?.kind === "image" &&
			this.open.at(-1)!.children.at(-1) === last
		) {
			last.operators.push(node);
			return;
		}
		if (PATH_OPERATORS.has(operator)) {
			if (this.reading.kind !== "path") {
				this.reading = {
					kind: "path",
					node: { kind: "path", ...this.objectStart() },
				};
			}
			this.reading.node.operators.push(node);
			if (PAINT_OPERATORS.has(operator)) this.finishPath();
			return;
		}
		// The state set for what comes next.
		if (this.reading.kind === "path") this.reading.node.operators.push(node);
		else this.pending.push(node);
	}

	/** Gives an `XW` and the state before it to what it styles: the last object or the newer art after it. */
	private readStyle(node: OperatorNode): void {
		const { last } = this;
		if (!last || last.kind === "state") {
			this.pending.push(node);
			return;
		}
		const operators = [...this.takePending(), node];
		if (last.kind === "newer") last.style.push(...operators);
		else if (last.newer) {
			last.newerStyle ??= [];
			last.newerStyle.push(...operators);
		} else last.style.push(...operators);
	}

	/**
	 * Gives the newer-version art read after the last node to that node.
	 * When `next`, the node that ends it, starts a plugin group's result,
	 * the art is the group's source instead.
	 */
	private endNewer(next?: SyntaxNode): void {
		if (this.reading.kind !== "newer") return;
		const { run } = this.reading;
		this.reading = { kind: "idle" };
		const nodes = artNodesOf(run, this.level + 1);
		if (nodes.length === 0) return;
		// A deform effect's envelope, with the art it deforms in its
		// dictionary, comes before the plugin group older versions read.
		if (
			nodes.some(isDeformEnvelope) ||
			(next?.kind === "operator" && next.operator === "Ap")
		) {
			this.open.at(-1)!.pluginSource = nodes;
			return;
		}
		// A text's older version is the group of art written in its place,
		// which the path it runs along or flows in may follow. The text is
		// built where it is written.
		if (nodes.every(({ kind }) => kind === "text")) {
			const standIn = textStandIn(this.open.at(-1)!.children);
			if (standIn) standIn.isReplaced = true;
		} else {
			const object = this.lastObject();
			if (object && !object.newer) {
				object.newer = nodes;
				return;
			}
		}
		this.add({ kind: "newer", art: nodes, style: [] });
	}

	/**
	 * Makes a plugin group of the result `closer` ends: the last object read,
	 * or the one that starts with `Ap`. Newer versions write the group's
	 * source art as the one object just before its result; older versions
	 * read the result alone, and the source art newer versions write before
	 * it was read as `pluginSource`.
	 */
	private closePluginGroup(closer: OperatorNode): void {
		const container = this.open.at(-1)!;
		const siblings = container.children;
		const marked = siblings.findLastIndex(
			(node) =>
				node.kind !== "newer" &&
				node.operators.some(({ operator }) => operator === "Ap"),
		);
		const at = marked === -1 ? siblings.length - 1 : marked;
		const result = siblings[at];
		if (!result) {
			this.pending.push(closer);
			return;
		}
		const source = [...(container.pluginSource ?? [])];
		container.pluginSource = undefined;
		const hasSourceBefore = this.level > 0 && at > 0;
		if (hasSourceBefore) source.push(siblings[at - 1]);
		siblings.splice(hasSourceBefore ? at - 1 : at);
		this.add({
			kind: "plugin",
			operators: [],
			result,
			source,
			close: closer,
			style: [],
		});
	}

	/** The fields an object starts with: the state read before it, then its opener. */
	private objectStart(opener?: OperatorNode): {
		operators: OperatorNode[];
		style: OperatorNode[];
	} {
		const operators = this.takePending();
		if (opener) operators.push(opener);
		return { operators, style: [] };
	}

	private stateNode(operators: OperatorNode[]): StateNode {
		return { kind: "state", operators: [...this.takePending(), ...operators] };
	}

	private finishPath(): void {
		if (this.reading.kind !== "path") return;
		const { node } = this.reading;
		this.reading = { kind: "idle" };
		this.add(node);
	}

	/** The object read last, when the last node is one. */
	private lastObject(): ObjectNode | undefined {
		const { last } = this;
		return last && last.kind !== "state" && last.kind !== "newer"
			? last
			: undefined;
	}

	private add(node: ArtNode): void {
		this.open.at(-1)!.children.push(node);
		this.last = node;
	}

	private takePending(): OperatorNode[] {
		const pending = this.pending;
		this.pending = [];
		return pending;
	}
}

const ENTRY_OPERATORS = new Set([",", ":", ";", "X=", "X+"]);

/** Sections that hold an image: an embedded one and a linked one. */
const IMAGE_SECTIONS = ["AI5_BeginRaster", "AI5_BeginPlace"];

const CONTAINERS = new Map<string, ContainerNode["kind"]>([
	["u", "group"],
	["*u", "compound"],
	["q", "clip"],
]);

/** The operators that start, name and end a layer. */
const LAYER_OPERATORS = new Set(["Lb", "Ln", "LB"]);

/** The operators that end a path. A guide ends with `*`, after the operator that would paint it. */
const PAINT_OPERATORS = new Set(["n", "N", "f", "F", "s", "S", "b", "B", "*"]);

const PATH_OPERATORS = new Set([
	...PAINT_OPERATORS,
	"m",
	"l",
	"L",
	"c",
	"C",
	"v",
	"V",
	"y",
	"Y",
	"h",
	"H",
	"W",
]);

/** `node` without what it holds, to stand for its opener among an object's operators. */
function bare({ kind, level, operator, operands }: OperatorNode): OperatorNode {
	return { kind, level, operator, operands };
}

/** A numeric setting entry, such as a repeat object's. */
function isSetting(node: OperatorNode): boolean {
	if (node.operator !== ",") return false;
	const kind = node.operands.find(
		(operand) => typeof operand === "object" && !Array.isArray(operand),
	);
	return (
		kind !== undefined &&
		["Real", "Int", "Bool"].includes((kind as { name: string }).name) &&
		typeof node.operands[0] === "number"
	);
}

/** The dictionary `node` opens, with the art written inside it read. */
function dictionaryOf(node: OperatorNode): ArtDictionary {
	const arts: ArtNode[][] = [];
	const visit = (dictionary: OperatorNode) => {
		const isMask = isDictionary(dictionary, "Mask");
		let bare: SyntaxNode[] | undefined;
		const endBare = () => {
			if (bare) arts.push(artNodesOf(bare, bare[0].level));
			bare = undefined;
		};
		for (const child of dictionary.children ?? []) {
			// A mask may write its art with no `X=` and `X+` around it.
			if (isMask && !isEntry(child)) {
				bare ??= [];
				bare.push(child);
				continue;
			}
			endBare();
			if (child.kind !== "operator") continue;
			if (child.operator === "X=") {
				arts.push(artNodesOf(child.children ?? [], child.level));
			} else if (child.operator === ":") visit(child);
		}
		endBare();
	};
	visit(node);
	return { node, arts };
}

/** Whether `node` holds a deform effect's envelope: a mesh, with source art in its dictionary. */
function isDeformEnvelope(node: ArtNode): boolean {
	return (
		isContainer(node) &&
		node.children.some(({ kind }) => kind === "mesh") &&
		(node.dictionary?.arts.length ?? 0) > 0
	);
}

/** Whether `node` holds other objects between an operator pair. */
export function isContainer(node: ArtNode): node is ContainerNode | RepeatNode {
	return (
		node.kind === "group" ||
		node.kind === "clip" ||
		node.kind === "compound" ||
		node.kind === "repeat"
	);
}

/**
 * The group older versions read in place of a newer text: past the
 * unpainted paths a text runs along or flows in, the outermost group along
 * the last children that holds a text and no clip group. A clip group is
 * art of its own, since what stands in for a text never clips.
 */
function textStandIn(siblings: ArtNode[]): ContainerNode | undefined {
	let at = siblings.length - 1;
	while (at >= 0 && isUnpaintedPath(siblings[at])) at--;
	for (
		let node: ArtNode | undefined = siblings[at];
		node && isContainer(node);
		node = node.children.at(-1)
	) {
		if (node.kind === "group" && holdsText(node) && !holdsClip(node)) {
			return node;
		}
	}
	return undefined;
}

/** Whether `node` holds a text older versions read. */
function holdsText(node: ContainerNode | RepeatNode): boolean {
	return node.children.some(
		(child) =>
			child.kind === "text" || (isContainer(child) && holdsText(child)),
	);
}

/** Whether `node` holds a clip group. */
function holdsClip(node: ContainerNode | RepeatNode): boolean {
	return node.children.some(
		(child) =>
			child.kind === "clip" || (isContainer(child) && holdsClip(child)),
	);
}

/** Whether `node` is a path written without paint. */
function isUnpaintedPath(node: ArtNode): boolean {
	if (node.kind !== "path") return false;
	const paint = node.operators.findLast(({ operator }) =>
		PAINT_OPERATORS.has(operator),
	)?.operator;
	return paint === "n" || paint === "N";
}

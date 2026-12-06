import type { CmykToRgbConverter } from "@paplico/core/color";
import {
	createDefaultDocument,
	createEmbeddedFileFromBytes,
	createEmbeddedImageFile,
	createImageObject,
} from "@paplico/core/document";
import {
	type Document,
	generateUid,
	type ImageObject,
} from "@paplico/core/schema";
import type { ResolvePlacedImage } from "@/documentImport";
import { ArtBuilder } from "./artBuilder";
import { AiColors } from "./color";
import {
	type ArtDictionary,
	type ArtNode,
	artNodesOf,
	type ContainerNode,
	isContainer,
	isDictionary,
	isEntry,
	type MeshNode,
	type ObjectNode,
	type PluginNode,
	type RepeatNode,
} from "./parse/artTree";
import { type AiMesh, AiMeshReader } from "./parse/mesh";
import { numbersOf, type Operation, operationOf } from "./parse/operators";
import { rasterHeaderIndex } from "./parse/raster";
import { AiSetupReader } from "./parse/setup";
import {
	AiSyntaxParser,
	type DataNode,
	type OperatorNode,
	type SectionNode,
	type SyntaxNode,
	type SyntaxOperand,
} from "./parse/syntax";
import { AiResources } from "./resources";

/** Mask settings an opacity mask's dictionary gives as `Bool` entries. */
const MASK_FLAGS = ["Disabled", "Clipping", "Inverted"] as const;

/** Most bytes the announced image data may hold before its first pixel. */
const MAX_RASTER_PREAMBLE = 8;

/** Largest image read, in pixels. A canvas cannot encode a larger one. */
const MAX_IMAGE_PIXELS = 268_000_000;

/** The operators that draw the outline of a path. */
const GEOMETRY_OPERATORS = new Set([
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
]);

/** The operators that paint a path with its fill or its stroke. */
const PAINTING_OPERATORS = new Set(["f", "F", "s", "S", "b", "B"]);

/**
 * The pixels of one image as the file writes them, for the encoder to lay
 * out as RGBA along with the encoding. The reader only copies them, since it
 * is the one thread every image passes through.
 */
export interface AiImagePixels {
	width: number;
	height: number;
	/** Color channels per pixel: 1 gray, 3 RGB, 4 CMYK. */
	channels: 1 | 3 | 4;
	/** The color of each pixel, its channels in a row. */
	color: Uint8Array<ArrayBuffer>;
	/** The straight alpha of each pixel. Absent for an opaque image. */
	alpha?: Uint8Array<ArrayBuffer>;
}

/** Encodes the pixels of an image into the bytes of a PNG file. */
export type AiImageEncoder = (
	pixels: AiImagePixels,
) => Promise<Uint8Array<ArrayBuffer>>;

/**
 * Builds a Paplico document from decompressed Illustrator-native data, fed in
 * chunks of any size. The data of a large file runs to gigabytes, most of it
 * image bytes, so it is never held as a whole.
 *
 * The data is parsed into a syntax tree, one node at the top at a time: the
 * header and the setup, then the layers. Its coordinates are y-up points,
 * which is also what world space uses, so they are taken as they are. Each
 * layer is read into the objects older versions read, each with the art
 * newer versions read in its place. The newer version of an object is built
 * when there is one, and live effects the filters cannot do are left out of
 * it. A linked image uses its source when available, then its preview or a
 * placeholder.
 */
export class AiArtParser {
	private readonly doc: Document;
	private readonly encodeImage: AiImageEncoder;
	private readonly setup = new AiSetupReader();
	private readonly resources: AiResources;
	private readonly art: ArtBuilder;
	private readonly syntax: AiSyntaxParser;

	private inArt = false;
	private readonly pendingLinks: Promise<void>[] = [];
	private readonly pendingNodes: SyntaxNode[] = [];
	/** The images read, by the section that holds each. */
	private readonly images = new Map<SectionNode, Block>();
	/** The pixels of the images being read, by the data node of their bytes. */
	private readonly rasters = new Map<DataNode, RasterPixels>();
	private readonly previews = new Map<DataNode, PlacedPreview>();
	/** Images still being encoded. One that failed stays, so the next wait rejects. */
	private readonly encoding = new Set<Promise<void>>();
	private readonly maxEncoding: number;
	private readonly fileUidsByHash = new Map<string, string>();

	/**
	 * @param cmykToRgb Converts the file's CMYK colors and images, through the
	 * file's own profile when it has one.
	 * @param maxEncoding How many images may be in the encoder at once before
	 * `flush` holds the reading back. Their pixels are all in memory meanwhile.
	 */
	public constructor(
		encodeImage: AiImageEncoder,
		cmykToRgb: CmykToRgbConverter,
		maxEncoding = 1,
		private readonly resolvePlacedImage: ResolvePlacedImage | null = null,
	) {
		this.encodeImage = encodeImage;
		this.resources = new AiResources(this.setup, new AiColors(cmykToRgb));
		this.maxEncoding = maxEncoding;
		this.doc = createDefaultDocument(generateUid("doc"));
		this.doc.layers = [];
		this.art = new ArtBuilder(this.doc, this.resources);
		this.syntax = new AiSyntaxParser(
			(node, depth) => this.readNode(node, depth),
			(node, chunk) => this.readBytes(node, chunk),
			false,
		);
	}

	public write(chunk: Uint8Array): void {
		this.syntax.write(chunk);
	}

	/**
	 * Resolves once the encoder has room for another image. Awaiting it
	 * between writes keeps the pixels of unencoded images from piling up.
	 */
	public async flush(): Promise<void> {
		if (this.pendingLinks.length > 0) {
			await Promise.all(this.pendingLinks);
			this.pendingLinks.length = 0;
			for (const node of this.pendingNodes) this.readTopNode(node);
			this.pendingNodes.length = 0;
		}
		while (this.encoding.size >= this.maxEncoding) {
			await Promise.race(this.encoding);
		}
	}

	/** Returns the document once all data has been written. */
	public async finish(): Promise<Document> {
		this.syntax.end();
		await this.flush();
		await Promise.all(this.encoding);
		this.art.finish();
		// The image read for the version of an object that was not built is
		// dropped while its pixels are still being encoded.
		const usedFiles = new Set(
			Object.values(this.doc.objects).map((object) =>
				object.type === "image" ? object.fileUid : undefined,
			),
		);
		this.doc.files = this.doc.files.filter(({ uid }) => usedFiles.has(uid));

		this.doc.artboards = this.resources.artboards();
		const focus = this.doc.artboards.at(0);
		if (focus) {
			this.doc.viewport = { ...this.doc.viewport, x: focus.x, y: focus.y };
		}
		return this.doc;
	}

	/**
	 * Takes a node of the syntax tree once it is complete. An image is read
	 * wherever it is. A node at the top is the setup's until `%%EndSetup`,
	 * and art after it.
	 */
	private readNode(node: SyntaxNode, depth: number): void {
		if (node.kind === "section" && IMAGE_SECTIONS.has(sectionName(node))) {
			const image = this.imageOf(node);
			if (image) this.images.set(node, image);
		}
		if (depth > 0) return;
		if (this.pendingLinks.length > 0) this.pendingNodes.push(node);
		else this.readTopNode(node);
	}

	private readTopNode(node: SyntaxNode): void {
		if (this.inArt) {
			this.buildNodes(artNodesOf([node]));
			return;
		}
		if (node.kind === "comment" && node.comment.startsWith("%EndSetup")) {
			this.inArt = true;
			return;
		}
		this.setup.read(node);
		this.inArt =
			node.kind === "section" && node.begin.startsWith("%BeginSetup");
	}

	/** Takes the bytes of an embedded image's pixels or a linked image's preview. */
	private readBytes(node: DataNode, chunk: Uint8Array): void {
		if (node.data === chunk.length) {
			const header = readRasterHeader(node.operands);
			const pixels =
				header && node.length !== undefined
					? new RasterPixels(header, node.length)
					: undefined;
			// Bytes that do not add up to the described pixels are in a layout
			// this reader does not know.
			if (pixels?.hasKnownLayout) this.rasters.set(node, pixels);
			const preview = readPreviewHeader(node.operands);
			if (preview) this.previews.set(node, new PlacedPreview(preview));
		}
		this.rasters.get(node)?.write(chunk);
		this.previews.get(node)?.write(chunk);
	}

	/** The image a raster or a linked image's section holds, whose encoding starts now. */
	private imageOf(section: SectionNode): Block | undefined {
		const data = dataNodesIn(section.children);
		if (sectionName(section) === "Raster") {
			const node = data.find((each) => this.rasters.has(each));
			const pixels = node && this.rasters.get(node);
			if (!node || !pixels?.isComplete) return undefined;
			this.rasters.delete(node);
			return this.imageBlock(pixels.header, {
				width: pixels.header.width,
				height: pixels.header.height,
				channels: pixels.header.channels,
				color: pixels.color,
				...(pixels.alpha && { alpha: pixels.alpha }),
			});
		}
		const operators = operatorNodesIn(section.children);
		const placement = operators
			.map(({ operands }) => readPlacedHeader(operands))
			.find(Boolean);
		if (!placement) return undefined;
		const paths = [
			...operators.flatMap(({ operands }) => operands),
			...(section.operands ?? []),
		]
			.filter((operand): operand is string => typeof operand === "string")
			.sort(
				(a, b) =>
					Number(isAbsoluteImagePath(b)) - Number(isAbsoluteImagePath(a)),
			);

		const node = data.find((each) => this.previews.has(each));
		const pixels = node && this.previews.get(node)?.toPixels();
		if (node) this.previews.delete(node);
		const fallback = () =>
			pixels
				? this.imageBlock(placement, pixels)
				: { kind: "missing" as const, corners: placementCorners(placement) };
		if (!this.resolvePlacedImage || paths.length === 0) return fallback();
		this.pendingLinks.push(
			this.linkedImage(placement, paths).then((image) => {
				this.images.set(section, image ?? fallback());
			}),
		);
		return undefined;
	}

	private async linkedImage(
		placement: ImagePlacement,
		paths: string[],
	): Promise<Block | undefined> {
		for (const path of new Set(paths)) {
			const source = await this.resolvePlacedImage?.(path).catch(() => null);
			if (!source) continue;
			const file = await createEmbeddedImageFile(source.file);
			const image = this.placedImage(placement);
			const existing = this.doc.files.find(
				(candidate) =>
					candidate.sourcePath === source.sourcePath &&
					candidate.hash === file.hash,
			);
			if (!existing)
				this.doc.files.push({ ...file, sourcePath: source.sourcePath });
			image.fileUid = (existing ?? file).uid;
			return { kind: "image", image };
		}
		return undefined;
	}

	private placedImage(placement: ImagePlacement): ImageObject {
		const { a, b, c, d, width, height } = placement;
		const [topLeft, topRight, bottomRight, bottomLeft] =
			placementCorners(placement);
		return createImageObject({
			fileUid: "",
			x: (topLeft[0] + bottomRight[0]) / 2,
			y: (topLeft[1] + bottomRight[1]) / 2,
			width: Math.hypot(a, b) * width,
			height: Math.hypot(c, d) * height,
			...((b !== 0 || c !== 0) && {
				corners: [topLeft, topRight, bottomRight, bottomLeft],
			}),
		});
	}

	/** Starts encoding an embedded image or preview. */
	private imageBlock(placement: ImagePlacement, pixels: AiImagePixels): Block {
		const image = this.placedImage(placement);
		const embedding = this.embed(image, pixels).then(() => {
			this.encoding.delete(embedding);
		});
		this.encoding.add(embedding);
		return { kind: "image", image };
	}

	/** Stores the pixels as an embedded file and points `image` at it. */
	private async embed(
		image: ImageObject,
		pixels: AiImagePixels,
	): Promise<void> {
		const file = await createEmbeddedFileFromBytes(
			await this.encodeImage(pixels),
			`${image.id}.png`,
			"image/png",
		);
		const existingUid = this.fileUidsByHash.get(file.hash);
		if (existingUid === undefined) {
			this.fileUidsByHash.set(file.hash, file.uid);
			this.doc.files.push(file);
		}
		image.fileUid = existingUid ?? file.uid;
	}

	private run(operators: OperatorNode[]): void {
		this.art.runAll(operators.map(operationOf));
	}

	/**
	 * Builds nodes in order, leaving out a group that only shows what the
	 * path after it draws by its art style: its expanded variable-width
	 * stroke, or the images of its effects.
	 */
	private buildNodes(nodes: ArtNode[]): void {
		for (const [index, node] of nodes.entries()) {
			const next = nodes[index + 1];
			if (next && this.isExpandedCopy(node, next)) {
				this.runForState([node]);
				continue;
			}
			if (
				node.kind === "group" &&
				!node.newer &&
				node.children.length > 0 &&
				node.children.every(
					(child) =>
						child.kind === "path" && !child.newer && !isClipShape(child),
				) &&
				node.operators.some(
					({ operator, operands }) => operator === "Ae" && operands[0] === 0,
				) &&
				node.style.some(
					({ operator, operands }) =>
						operator === "XW" && operands[0] === 6 && operands[1] === "",
				) &&
				next?.kind === "path" &&
				!next.newer &&
				isUnpaintedPathGeometry(next.operators) &&
				accumulatedRotation(node.dictionary) !== undefined &&
				accumulatedRotation(node.dictionary) ===
					accumulatedRotation(next.dictionary)
			) {
				const styleName = next.style
					.findLast(({ operator }) => operator === "XW")
					?.operands.at(-1);
				if (
					typeof styleName === "string" &&
					this.resources
						.style(styleName)
						?.paints.some(({ strokeWidths }) => strokeWidths)
				) {
					this.runForState([node]);
					continue;
				}
			}
			this.build(node);
		}
	}

	/**
	 * Whether `node` is the group written before a styled path to show what
	 * the effects of the path's art style make of it. The path is written
	 * without paint, the style paints it, and the group holds the path's own
	 * shape beside the images its effects were drawn into, such as blurred
	 * fills.
	 *
	 * A group of shapes alone stays: it may be the outline of a brush, which
	 * the path draws as a plain stroke.
	 */
	private isExpandedCopy(node: ArtNode, next: ArtNode): boolean {
		if (
			node.kind !== "group" ||
			node.newer ||
			next.kind !== "path" ||
			next.newer ||
			!isUnpaintedPathGeometry(next.operators)
		) {
			return false;
		}
		const styleName = next.style
			.findLast(({ operator }) => operator === "XW")
			?.operands.at(-1);
		const paints =
			typeof styleName === "string" && styleName !== ""
				? this.resources.style(styleName)?.paints
				: undefined;
		if (!paints?.some(({ kind }) => kind !== "contents")) return false;
		const shape = geometryOf(next.operators);
		return (
			node.children.some(({ kind }) => kind === "image") &&
			node.children.some(
				(child) =>
					child.kind === "path" && geometryOf(child.operators) === shape,
			)
		);
	}

	/**
	 * Builds a node, in the version newer versions read when it has one. The
	 * object older versions read stays when it is a clip shape, since the art
	 * it clips is built already. It also stays when the newer art paints
	 * nothing, since then only the older art holds what the newer art's
	 * unnamed style draws.
	 */
	private build(node: ArtNode): void {
		switch (node.kind) {
			case "state":
				this.run(node.operators);
				return;
			case "newer":
				this.buildNodes(node.art);
				this.run(node.style);
				return;
		}
		const isReplaced = node.kind === "group" && node.isReplaced;
		if (
			isReplaced ||
			(node.newer && !isClipShape(node) && !paintsNothing(node))
		) {
			this.runForState([node]);
			this.buildNodes(node.newer ?? []);
		} else {
			this.buildObject(node);
			if (node.newer && paintsNothing(node)) {
				this.runUnpaintedState(node.newer);
			}
		}
		this.run(node.newerStyle ?? []);
	}

	/** Applies the state in unpainted replacement art without drawing it. */
	private runUnpaintedState(nodes: ArtNode[]): void {
		for (const node of nodes) {
			if (node.kind === "state") {
				this.art.runGraphicState(node.operators.map(operationOf));
				continue;
			}
			if (node.kind !== "path" && node.kind !== "group") continue;
			this.art.runGraphicState(node.operators.map(operationOf));
			if (node.kind === "group") this.runUnpaintedState(node.children);
			this.art.runGraphicState(node.style.map(operationOf));
			if (node.newer) this.runUnpaintedState(node.newer);
			this.art.runGraphicState((node.newerStyle ?? []).map(operationOf));
		}
	}

	/**
	 * Runs art that is not built for the states its operators set, such as a
	 * gradient its `BB` ends, and drops what it draws. Illustrator writes a
	 * state only when it differs from the last one written, so the art after
	 * it relies on them. Art newer versions read in place of no object is
	 * not art older versions read.
	 */
	private runForState(nodes: ArtNode[]): void {
		const mark = this.art.mark();
		for (const node of nodes) {
			if (node.kind === "state") this.run(node.operators);
			else if (node.kind !== "newer") this.buildObject(node);
		}
		this.art.discardSince(mark);
	}

	/** Builds an object as older versions read it. */
	private buildObject(node: ObjectNode): void {
		if (node.kind === "plugin") {
			this.buildPluginGroup(node);
			return;
		}
		this.run(node.operators);
		if (node.kind === "image") {
			const image = this.images.get(node.block);
			if (image?.kind === "image") this.art.addImage(image.image);
			else if (image?.kind === "missing")
				this.art.addMissingImage(image.corners);
		} else if (node.kind === "mesh") {
			const mesh = this.meshOf(node.block);
			if (mesh?.isColored) this.art.addMesh(mesh);
		} else if (isContainer(node)) {
			this.buildNodes(node.children);
			if (node.kind === "repeat") {
				for (const entry of node.entries) this.readEntry(operationOf(entry));
			}
			if (node.close) this.run([node.close]);
		}
		if (node.dictionary) this.buildDictionary(node.dictionary);
		this.run(node.style);
	}

	private meshOf(node: OperatorNode): AiMesh | undefined {
		const reader = new AiMeshReader();
		for (const child of node.children ?? []) {
			if (child.kind === "operator") reader.read(child);
		}
		return reader.result();
	}

	/**
	 * Builds a plugin group as the result it writes after its source art. A
	 * deform effect whose source art is shapes becomes a mesh warp of them.
	 */
	private buildPluginGroup(node: PluginNode): void {
		this.runForState(node.source);
		this.build(node.result);
		this.run([node.close]);
		this.art.markPluginResult();
		if (isDeformGroup(node.close)) this.warpDeformed(node);
		if (node.dictionary) this.buildDictionary(node.dictionary);
		this.run(node.style);
	}

	/** Turns the deform plugin group just built into a mesh warp of its source art, when it can. */
	private warpDeformed(node: PluginNode): void {
		const envelope = node.source.find(
			(each): each is ContainerNode | RepeatNode =>
				isContainer(each) && (each.dictionary?.arts.length ?? 0) > 0,
		);
		const meshNode = envelope?.children.find(
			(child): child is MeshNode => child.kind === "mesh",
		);
		const mesh = meshNode && this.meshOf(meshNode.block);
		const art = envelope?.dictionary?.arts[0];
		const isWarpable =
			mesh?.patches.length === 1 &&
			art !== undefined &&
			!art.some(isUnwarpable);
		if (
			!isWarpable ||
			!this.art.replaceWithMeshWarp(operatorsOfArt(art).map(operationOf), mesh)
		) {
			this.art.discardPluginSourceTexts();
		}
	}

	/** Builds what an art dictionary sets: masks, live shapes, repeats, effect results. */
	private buildDictionary({ node, arts }: ArtDictionary): void {
		let art = 0;
		let isLiveShape = false;
		const buildArt = () => {
			this.buildNodes(arts[art++] ?? []);
		};
		const visit = (dictionary: OperatorNode) => {
			const isMask = isDictionary(dictionary, "Mask");
			let isInBareArt = false;
			for (const child of dictionary.children ?? []) {
				// A mask may write its art with no `X=` and `X+` around it.
				if (isMask && !isEntry(child)) {
					if (!isInBareArt) buildArt();
					isInBareArt = true;
					continue;
				}
				isInBareArt = false;
				if (child.kind !== "operator") continue;
				if (child.operator === "X=") buildArt();
				else if (child.operator === ":") {
					const opensMask = isDictionary(child, "Mask");
					if (opensMask) this.art.beginMask();
					visit(child);
					if (opensMask) this.art.endMask();
				} else if (child.operator === ",") {
					const entry = operationOf(child);
					isLiveShape ||= isLiveShapeEntry(entry);
					this.readEntry(entry);
				}
			}
		};
		visit(node);
		if (isLiveShape) this.art.roundCorners();
	}

	/** Takes a dictionary entry that sets a mask, marks an effect result or sets a repeat. */
	private readEntry({ operands, name }: Operation): void {
		const key = operands.findLast((operand) => typeof operand === "string");
		if (typeof key !== "string") return;
		const [value] = numbersOf(operands);
		const flag = MASK_FLAGS.find((each) => each === key);
		if (name === "Bool" && flag) this.art.setMaskFlag(flag, value === 1);
		if (
			(name === "String" && key.startsWith("AI Conversion Filter Result")) ||
			(name === "UnicodeString" && key === "AI24 TextStoryRawDataUUID")
		) {
			this.art.markEffectResult();
		}
		if (
			(name === "Real" || name === "Int" || name === "Bool") &&
			value !== undefined &&
			key.includes("Repeat")
		) {
			this.art.setRepeatParameter(key, value);
		}
	}
}

/** An image or a gradient mesh read apart from the art. */
type Block =
	| { kind: "image"; image: ImageObject }
	| { kind: "missing"; corners: [number, number][] };

/** The sections that hold an image, by the name their begin comment gives. */
const IMAGE_SECTIONS = new Set(["Raster", "Place"]);

/** The name a section's begin comment gives it, such as `Raster` for `%AI5_BeginRaster`. */
function sectionName({ begin }: SectionNode): string {
	return /Begin_?([A-Za-z]+)/.exec(begin)?.[1] ?? "";
}

function isAbsoluteImagePath(path: string): boolean {
	return /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path);
}

function dataNodesIn(nodes: SyntaxNode[]): DataNode[] {
	return nodes.flatMap((node) =>
		node.kind === "data"
			? [node]
			: node.kind === "section"
				? dataNodesIn(node.children)
				: [],
	);
}

function operatorNodesIn(nodes: SyntaxNode[]): OperatorNode[] {
	return nodes.flatMap((node) =>
		node.kind === "operator"
			? [node]
			: node.kind === "section"
				? operatorNodesIn(node.children)
				: [],
	);
}

/** Whether `node` is a path that clips: older versions read it, and so does the art it clips. */
function isClipShape(node: ArtNode): boolean {
	return (
		node.kind === "path" &&
		node.operators.some(({ operator }) => operator === "W")
	);
}

/**
 * Whether the newer art of `node` paints nothing: shapes without paint and
 * without a named art style after them.
 */
function paintsNothing({ newer = [], newerStyle = [] }: ObjectNode): boolean {
	return newer.every(isUnpainted) && !hasNamedStyle(newerStyle);
}

/** Whether `node` is a path without paint, or a group of only such paths. */
function isUnpainted(node: ArtNode): boolean {
	if (node.kind === "state") return true;
	if (node.kind !== "path" && node.kind !== "group") return false;
	if (
		node.dictionary?.arts.length ||
		hasNamedStyle(node.style) ||
		hasNamedStyle(node.newerStyle ?? []) ||
		node.newer?.some((child) => !isUnpainted(child))
	)
		return false;
	if (node.kind === "path") {
		return !node.operators.some(({ operator }) =>
			PAINTING_OPERATORS.has(operator),
		);
	}
	return node.children.length > 0 && node.children.every(isUnpainted);
}

function hasNamedStyle(operators: OperatorNode[]): boolean {
	return operators.some(
		({ operator, operands }) => operator === "XW" && operands.at(-1) !== "",
	);
}

/** Whether a plugin group's closing `XP` is a deform effect's. */
function isDeformGroup({ operands }: OperatorNode): boolean {
	return operands[0] === "Adobe Deform Plugin";
}

/** Whether an entry makes its art a live rectangle or polygon. */
function isLiveShapeEntry({ operands, name }: Operation): boolean {
	const [shape, key] = operands;
	return (
		name === "UnicodeString" &&
		key === "ai::LiveShape::HandlerName" &&
		(shape === "ai::Rectangle" || shape === "ai::Polygon")
	);
}

/** Whether `node` holds art a mesh warp cannot take in. */
function isUnwarpable(node: ArtNode): boolean {
	switch (node.kind) {
		case "image":
		case "mesh":
			return true;
		case "text":
		case "state":
			return false;
		case "newer":
			return node.art.some(isUnwarpable);
		case "plugin":
			return isUnwarpable(node.result);
	}
	return (
		node.operators.some(({ operator }) => operator === "XD") ||
		(node.dictionary !== undefined && holdsMask(node.dictionary.node)) ||
		(isContainer(node) && node.children.some(isUnwarpable))
	);
}

function holdsMask(dictionary: OperatorNode): boolean {
	return (dictionary.children ?? []).some(
		(child) =>
			isDictionary(child, "Mask") ||
			(child.kind === "operator" && child.operator === ":" && holdsMask(child)),
	);
}

/** The operators of `nodes`, in the order older versions read them. */
function operatorsOfArt(nodes: ArtNode[]): OperatorNode[] {
	return nodes.flatMap((node): OperatorNode[] => {
		switch (node.kind) {
			case "state":
				return node.operators;
			case "newer":
				return [];
			case "plugin":
				return [...operatorsOfArt([node.result]), node.close, ...node.style];
		}
		return [
			...node.operators,
			...(isContainer(node) ? operatorsOfArt(node.children) : []),
			...(isContainer(node) && node.close ? [node.close] : []),
			...node.style,
		];
	});
}

interface ImagePlacement {
	/** Matrix from image space to art space. */
	a: number;
	b: number;
	c: number;
	d: number;
	tx: number;
	ty: number;
	/** The image's size in image space. */
	width: number;
	height: number;
}

interface RasterHeader extends ImagePlacement {
	/** Color channels per pixel: 1 gray, 3 RGB, 4 CMYK. */
	channels: AiImagePixels["channels"];
	alphaChannels: number;
}

/**
 * Collects the bytes of one embedded image. The bytes are the
 * pixel-interleaved color channels, then one plane per alpha channel, of
 * which the first is the image's alpha.
 */
class RasterPixels {
	public readonly header: RasterHeader;
	public readonly color: Uint8Array<ArrayBuffer>;
	public readonly alpha: Uint8Array<ArrayBuffer> | undefined;
	/** Bytes the image takes in the data, alpha planes included. */
	public readonly byteLength: number;

	/** Bytes of the announced data that come before the first pixel. */
	private readonly preamble: number;
	private offset = 0;

	/** @param byteLength The bytes of the image's data, alpha planes included. */
	public constructor(header: RasterHeader, byteLength: number) {
		const pixelCount = header.width * header.height;
		this.header = header;
		this.byteLength = byteLength;
		this.preamble =
			byteLength - pixelCount * (header.channels + header.alphaChannels);
		this.color = new Uint8Array(pixelCount * header.channels);
		if (header.alphaChannels > 0) this.alpha = new Uint8Array(pixelCount);
	}

	/** Whether the bytes before the first pixel are as few as the data puts there. */
	public get hasKnownLayout(): boolean {
		return this.preamble >= 0 && this.preamble <= MAX_RASTER_PREAMBLE;
	}

	/** Whether all of the image's bytes have been written. */
	public get isComplete(): boolean {
		return this.offset >= this.byteLength;
	}

	public write(bytes: Uint8Array): void {
		// Where `bytes` starts among the color bytes, which the alpha follows.
		const at = this.offset - this.preamble;
		this.offset += bytes.length;
		copyInto(this.color, bytes, at);
		if (this.alpha) copyInto(this.alpha, bytes, at - this.color.length);
	}
}

/**
 * Copies into `target` the part of `bytes` that falls inside it, when the
 * first of `bytes` belongs at `at` in `target`.
 */
function copyInto(target: Uint8Array, bytes: Uint8Array, at: number): void {
	const from = Math.max(0, -at);
	const to = Math.min(bytes.length, target.length - at);
	if (to > from) target.set(bytes.subarray(from, to), at + from);
}

/**
 * The preview of a linked image: its rows, after a size line of width,
 * height, bytes per row, bits per pixel and a flag.
 */
class PlacedPreview {
	private readonly width: number;
	private readonly height: number;
	private readonly rowBytes: number;
	private readonly depth: number;
	private readonly bytes: Uint8Array<ArrayBuffer>;
	private filled = 0;

	public constructor({ width, height, rowBytes, depth }: PreviewHeader) {
		this.width = width;
		this.height = height;
		this.rowBytes = rowBytes;
		this.depth = depth;
		this.bytes = new Uint8Array(rowBytes * height);
	}

	public write(chunk: Uint8Array): void {
		const taken = Math.min(this.bytes.length - this.filled, chunk.length);
		this.bytes.set(chunk.subarray(0, taken), this.filled);
		this.filled += taken;
	}

	/**
	 * The rows as RGB with straight alpha, or undefined when they are in
	 * another form. The preview keeps each pixel as alpha then color
	 * premultiplied by it.
	 */
	public toPixels(): AiImagePixels | undefined {
		const { bytes, width, height, rowBytes } = this;
		if (this.filled !== bytes.length || this.depth !== 32) return undefined;
		// A clamped array rounds the colors and keeps them in range.
		const color = new Uint8ClampedArray(width * height * 3);
		const alpha = new Uint8Array(width * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const from = y * rowBytes + x * 4;
				const pixel = y * width + x;
				const opacity = bytes[from];
				const scale = opacity === 0 ? 0 : 255 / opacity;
				color[pixel * 3] = bytes[from + 1] * scale;
				color[pixel * 3 + 1] = bytes[from + 2] * scale;
				color[pixel * 3 + 2] = bytes[from + 3] * scale;
				alpha[pixel] = opacity;
			}
		}
		return {
			width,
			height,
			channels: 3,
			color: new Uint8Array(color.buffer),
			alpha,
		};
	}
}

interface PreviewHeader {
	width: number;
	height: number;
	rowBytes: number;
	depth: number;
}

/**
 * The corners of a placed image in art space, in order from the top-left.
 * Image space runs down from the top-left corner the matrix places.
 */
function placementCorners({
	a,
	b,
	c,
	d,
	tx,
	ty,
	width,
	height,
}: ImagePlacement): [number, number][] {
	const topRight: [number, number] = [tx + a * width, ty + b * width];
	const bottomLeft: [number, number] = [tx - c * height, ty - d * height];
	return [
		[tx, ty],
		topRight,
		[topRight[0] + bottomLeft[0] - tx, topRight[1] + bottomLeft[1] - ty],
		bottomLeft,
	];
}

/**
 * Reads the operands that place a linked image: its matrix, then its box
 * in image space. The matrix maps the box, which need not start at the
 * origin, the way PostScript does. It is turned into the matrix an embedded
 * image gives, which maps the box's top left corner and runs the other way
 * down the image.
 */
function readPlacedHeader(
	operands: SyntaxOperand[],
): ImagePlacement | undefined {
	const [matrix, left, top, right, bottom] = operands;
	if (
		!isMatrix(matrix) ||
		typeof left !== "number" ||
		typeof top !== "number" ||
		typeof right !== "number" ||
		typeof bottom !== "number"
	) {
		return undefined;
	}
	const [a, b, c, d, tx, ty] = matrix;
	return {
		a,
		b,
		c: -c,
		d: -d,
		tx: tx + a * left + c * top,
		ty: ty + b * left + d * top,
		width: right - left,
		height: bottom - top,
	};
}

/**
 * Reads the operands that describe an embedded image: its matrix, four
 * bounds, then width, height, bits per channel, color channels and alpha
 * channels.
 */
function readRasterHeader(operands: SyntaxOperand[]): RasterHeader | undefined {
	const index = rasterHeaderIndex(operands);
	if (index < 0) return undefined;
	const [matrix, , , , , width, height, bits, channels, alphaChannels] =
		operands.slice(index);
	if (
		!isMatrix(matrix) ||
		typeof width !== "number" ||
		typeof height !== "number" ||
		bits !== 8 ||
		(channels !== 1 && channels !== 3 && channels !== 4) ||
		typeof alphaChannels !== "number" ||
		width * height <= 0 ||
		width * height > MAX_IMAGE_PIXELS
	) {
		return undefined;
	}
	const [a, b, c, d, tx, ty] = matrix;
	return { a, b, c, d, tx, ty, width, height, channels, alphaChannels };
}

/** Reads the size line of a linked image's preview. */
function readPreviewHeader(
	operands: SyntaxOperand[],
): PreviewHeader | undefined {
	const [width, height, rowBytes, depth] = operands;
	if (
		operands.length !== 5 ||
		typeof width !== "number" ||
		typeof height !== "number" ||
		typeof rowBytes !== "number" ||
		typeof depth !== "number" ||
		width * height <= 0 ||
		rowBytes * height > MAX_IMAGE_PIXELS * 4
	) {
		return undefined;
	}
	return { width, height, rowBytes, depth };
}

function isMatrix(operand: SyntaxOperand | undefined): operand is number[] {
	return (
		Array.isArray(operand) &&
		operand.length === 6 &&
		operand.every((each) => typeof each === "number")
	);
}

function accumulatedRotation(
	dictionary: ArtDictionary | undefined,
): string | undefined {
	const entry = dictionary?.node.children?.find(
		(node) =>
			node.kind === "operator" &&
			node.operator === "," &&
			node.operands.at(-1) === "BBAccumRotation",
	);
	const value = entry?.kind === "operator" ? entry.operands[0] : undefined;
	return typeof value === "string" ? value : undefined;
}

/** The outline a path's operators draw, as text that is the same for the same outline. */
function geometryOf(operators: OperatorNode[]): string {
	return operators
		.filter(({ operator }) => GEOMETRY_OPERATORS.has(operator))
		.map(({ operator, operands }) => `${operands.join(" ")} ${operator}`)
		.join("\n");
}

function isUnpaintedPathGeometry(operators: OperatorNode[]): boolean {
	return (
		operators.some(({ operator }) => operator === "n" || operator === "N") &&
		!operators.some(
			({ operator }) => operator === "W" || PAINTING_OPERATORS.has(operator),
		)
	);
}

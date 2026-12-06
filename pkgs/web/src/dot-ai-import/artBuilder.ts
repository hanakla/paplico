import {
	createDefaultLayer,
	createMeshWarpObject,
	createStrokeBrushSettings,
} from "@paplico/core/document";
import type {
	ConvertToShapeFilter,
	DropShadowFilter,
	PathOffsetFilter,
	Rotate3DFilter,
} from "@paplico/core/filters";
import {
	type AnyArtObject,
	type BlendMode,
	createDefaultContentAppearance,
	type Document,
	type FillAppearance,
	type FillColor,
	type Filter,
	type Group,
	generateUid,
	IDENTITY_TRANSFORM,
	type ImageObject,
	isAppearancePresetRef,
	type LinearGradient,
	type LineCap,
	type LineJoin,
	type MeshGradient,
	type Path,
	type PathSegment,
	type PatternFill,
	type Point,
	type RadialGradient,
	type RepeatFlip,
	type RepeatObject,
	type RGBColor,
	type SolidColor,
	type StrokeAlign,
	type StrokeAppearance,
	type StrokeColor,
	type TextElement,
} from "@paplico/core/schema";
import { calculateSegmentListBounds } from "@paplico/core/utils";
import type {
	AiDropShadow,
	AiPathOffset,
	AiRotation3D,
	AiStyle,
	AiStylePaint,
} from "./artStyle";
import type { AiMesh } from "./parse/mesh";
import {
	numbersOf,
	type Operation,
	operationOf,
	stringOf,
} from "./parse/operators";
import { pluginEffectFilter } from "./pluginEffects";
import type { AiGradient, AiResources } from "./resources";
import { AiTextDocument } from "./textDocument";

const PLACEHOLDER_FILL: RGBColor = {
	type: "rgb",
	r: 0.85,
	g: 0.85,
	b: 0.85,
	a: 1,
};
const PLACEHOLDER_LINE: RGBColor = {
	type: "rgb",
	r: 0.5,
	g: 0.5,
	b: 0.5,
	a: 1,
};

/** Mirrors by the number a grid repeat's flip type carries. */
const REPEAT_FLIPS: (RepeatFlip | undefined)[] = [
	undefined,
	"horizontal",
	"vertical",
	"both",
];

/** Blend modes by the number the `Xy` operator carries. */
const BLEND_MODES: (BlendMode | undefined)[] = [
	"normal",
	"multiply",
	"screen",
	"overlay",
	"soft-light",
	"hard-light",
	"color-dodge",
	"color-burn",
	"darken",
	"lighten",
	"difference",
	"exclusion",
	"hue",
	"saturation",
	"color",
	"luminosity",
];

/** A length shorter than this, in points, is none. */
const MIN_LENGTH = 0.01;

const PAINT_OPERATORS = ["n", "N", "f", "F", "s", "S", "b", "B"];

const LINE_CAPS: LineCap[] = ["butt", "round", "square"];
const LINE_JOINS: LineJoin[] = ["miter", "round", "bevel"];

const BLACK: RGBColor = { type: "rgb", r: 0, g: 0, b: 0, a: 1 };

/** Stands in for a gradient or pattern whose definition is missing. */
const UNKNOWN_PAINT: RGBColor = { type: "rgb", r: 0.5, g: 0.5, b: 0.5, a: 1 };

type Paint = Pick<Path, "filters" | "opacity" | "blendMode" | "isGuide">;

interface Bounds {
	minX: number;
	minY: number;
	width: number;
	height: number;
}

/** A pattern paint as the `p` and `P` operators give it. */
interface PatternUse {
	name: string;
	/** Matrix from the pattern's own coordinates to the art. */
	matrix: number[];
}

/**
 * Where the art being read stands with respect to gradient blocks. The
 * paths of a block take its gradient; after the block, only the unnamed art
 * style the next `XW` gives does, up to the next path or style.
 */
type GradientState =
	| { kind: "none" }
	/** Between `Bb` and `BB`. `gradient` is there once `Bg` names it; `Bh` comes before. */
	| {
			kind: "block";
			target: "fill" | "stroke";
			highlight?: number[];
			gradient?: GradientUse;
	  }
	/** After a block's `BB`. */
	| { kind: "ended"; target: "fill" | "stroke"; gradient: GradientUse };

/** A path between its `m` and the operator that paints it. */
interface PathBeingRead {
	segments: PathSegment[];
	/** The point the next segment starts from. */
	current: { x: number; y: number };
	/** Whether the next segment starts a sub-path, as the first after `m` does. */
	isMoved: boolean;
	isClosed: boolean;
	/** Whether `W` made it the clip shape of its clip group. */
	clips: boolean;
}

/** A gradient as a block between `Bb` and `BB` lays it out. */
interface GradientUse {
	definition: AiGradient | undefined;
	/** Degrees, counter-clockwise. */
	angle: number;
	/**
	 * Matrix from the unit square to the band a linear gradient covers: x runs
	 * along the gradient, and the band is centred on the gradient's line.
	 */
	band?: number[];
	/** Matrix from the unit circle to the ellipse a radial gradient fills. */
	ellipse?: number[];
	/** Operands of `Bh`, whose last two are the focal point's angle and distance. */
	highlight?: number[];
}

interface Container {
	kind: "layer" | "group" | "clip" | "compound" | "mask";
	name?: string;
	visible: boolean;
	locked: boolean;
	childIds: string[];
	/** Children that act as the clipping shape of a clip scope. */
	clipIds: string[];
	/** Sub-paths of a compound path, merged into one path when it closes. */
	segments: PathSegment[];
	paint?: Paint;
	isClip: boolean;
	/** Whether it holds, at any depth, a text older versions read. */
	holdsStandIn: boolean;
	/** Whether it holds a clip group at any depth. */
	holdsClip: boolean;
}

/** An opacity mask being read, with what to return to after it. */
/**
 * The object written last, which what follows it applies to. Illustrator
 * writes an object's art style, and the transparency of a group or an image,
 * after the object itself.
 */
type LastObject =
	| { kind: "none" }
	/** Written last: its art style may follow, and its transparency when it takes one. */
	| {
			kind: "written";
			object: AnyArtObject;
			takesTransparency: boolean;
			mark?: ObjectMark;
	  }
	/** Its `XW` came: a group's second `XW` names its style. */
	| { kind: "styled"; object: AnyArtObject; mark?: ObjectMark };

/** What the art style that follows an object does with it beyond styling it. */
type ObjectMark =
	/** A plugin group's result, whose shapes the style paints. */
	| { kind: "pluginResult"; group: Group }
	/** A text with the group older versions read in its place, which goes once the style draws. */
	| { kind: "standIn"; group: Group };

interface MaskScope {
	containerDepth: number;
	state: GraphicState;
	/** The object the mask belongs to, with what it was before the mask. */
	last: LastObject;
	flags: { Disabled: boolean; Clipping: boolean; Inverted: boolean };
}

interface GraphicState {
	fill: RGBColor;
	stroke: RGBColor;
	/** Set while a pattern, not `fill`, is the fill paint. */
	fillPattern?: PatternUse;
	strokePattern?: PatternUse;
	strokeWidth: number;
	lineCap: LineCap;
	lineJoin: LineJoin;
	miterLimit: number;
	dashArray: number[];
	dashOffset: number;
	opacity: number;
	blendMode: BlendMode;
	locked: boolean;
	hidden: boolean;
	/**
	 * Whether the unnamed art style the next `XW` gives strokes and fills with
	 * the paint set before it, as `Xd` sets them.
	 */
	unnamedStylePaints: { strokes: boolean; fills: boolean };
}

/** Runs the art section's operators and adds what they draw to the document. */
export class ArtBuilder {
	private readonly doc: Document;
	private readonly resources: AiResources;
	/** Pattern def ids by pattern name, shared with the builders of tiles. */
	private readonly patternDefIds: Map<string, string | null>;
	/** Objects made by this builder, for a pattern tile to move as a whole. */
	private readonly created: AnyArtObject[] = [];
	/** Set on a builder of a pattern tile: where its top-level objects go. */
	private readonly tileRootIds: string[] | undefined;

	private readonly containers: Container[] = [];
	private readonly state: GraphicState = {
		fill: BLACK,
		stroke: BLACK,
		strokeWidth: 1,
		lineCap: "butt",
		lineJoin: "miter",
		miterLimit: 10,
		dashArray: [],
		dashOffset: 0,
		opacity: 1,
		blendMode: "normal",
		locked: false,
		hidden: false,
		unnamedStylePaints: { strokes: false, fills: false },
	};

	private gradientState: GradientState = { kind: "none" };
	private textDocument: AiTextDocument | undefined;
	/** The text elements of each story, by frame. */
	private readonly storyFrames = new Map<number, TextElement[]>();
	/** The text object being read: which story it shows, and which frame of it. */
	private text:
		| { story?: number; frame?: number; isStandIn?: boolean }
		| undefined;

	/** The repeat object being read, with where its art starts in its parent. */
	private repeat:
		| { kind: string; firstChild: number; parameters: Map<string, number> }
		| undefined;

	/** The path being read, from its `m` to the operator that paints it. */
	private path: PathBeingRead | undefined;

	private last: LastObject = { kind: "none" };
	/**
	 * The group just closed that holds what older versions read in place of a
	 * text, which follows it. `group` is absent when nothing in it could be
	 * imported.
	 */
	private standIn: { group?: Group } | undefined;
	/**
	 * The last group marked as holding what the effects of the object written
	 * after it turn that object into.
	 */
	private effectResult: Group | undefined;
	private readonly maskScopes: MaskScope[] = [];

	public constructor(
		doc: Document,
		resources: AiResources,
		tile?: { rootIds: string[]; patternDefIds: Map<string, string | null> },
	) {
		this.doc = doc;
		this.resources = resources;
		this.tileRootIds = tile?.rootIds;
		this.patternDefIds = tile?.patternDefIds ?? new Map();
	}

	public run(operation: Operation): void {
		this.execute(operation);
	}

	/**
	 * Takes one entry of the dictionary a repeat object keeps its settings in.
	 * The art inside may carry such entries of its own; the object's are
	 * written last, so a later value replaces an earlier one.
	 */
	public setRepeatParameter(key: string, value: number): void {
		this.repeat?.parameters.set(key, value);
	}

	/**
	 * Gives the path just read, the outline of a live rectangle or polygon,
	 * the round corners the file writes as curves: the path keeps the shape's
	 * corners and rounds them itself. A shape with a corner that is not a
	 * circular arc keeps the curves.
	 */
	public roundCorners(): void {
		const path = this.writtenObject();
		if (path?.type !== "path") return;
		const outline = roundedPolygonOf(path.segments);
		if (!outline) return;
		path.segments = polygonSegments(outline.corners).map((segment, i) => {
			const radius = outline.radii[(i + 1) % outline.radii.length];
			return radius > 0 ? { ...segment, cornerRadius: radius } : segment;
		});
	}

	/** Runs each of `operations`, in order. */
	public runAll(operations: Operation[]): void {
		for (const operation of operations) this.execute(operation);
	}

	/** Applies drawing state without creating or modifying an object. */
	public runGraphicState(operations: Operation[]): void {
		for (const operation of operations) {
			if (operation.operator === "m" || operation.operator === "XW") {
				this.clearEndedGradient();
			} else {
				this.executeGraphicState(operation, false);
			}
		}
	}

	/**
	 * Takes the group just ended as the result of a plugin group, whose
	 * shapes the group's art style paints.
	 */
	public markPluginResult(): void {
		const { last } = this;
		if (last.kind !== "none" && last.object.type === "group") {
			this.last = {
				...last,
				mark: { kind: "pluginResult", group: last.object },
			};
		}
	}

	/** Where the objects created so far end, for `discardSince`. */
	public mark(): number {
		return this.created.length;
	}

	/**
	 * Drops the objects created since `mark`, wherever they went, such as a
	 * clip shape that moved up to its clip scope. The state their operators
	 * set stays.
	 */
	public discardSince(mark: number): void {
		const ids = new Set(this.created.slice(mark).map(({ id }) => id));
		for (const container of this.containers) {
			for (const list of [container.childIds, container.clipIds]) {
				const kept = list.filter((id) => !ids.has(id));
				list.splice(0, list.length, ...kept);
			}
		}
		for (const id of ids) delete this.doc.objects[id];
		// What comes next styles or replaces the objects before the dropped ones.
		const isGone = (object: AnyArtObject | undefined) =>
			object !== undefined && ids.has(object.id);
		if (isGone(this.styledObject())) this.last = { kind: "none" };
		if (isGone(this.standIn?.group)) this.standIn = undefined;
		if (isGone(this.effectResult)) this.effectResult = undefined;
	}

	/** How many containers deep the art being read is. */
	public depth(): number {
		return this.containers.length;
	}

	/**
	 * Replaces the plugin group just ended, which holds what a deform effect
	 * made of its source art, with a mesh warp of the source art itself.
	 * The envelope's corners map the corners of the source art's bounds, and
	 * tells whether the group was replaced.
	 *
	 * A source text comes with its outlines. The outlines give the bounds, and
	 * the warp takes the text in their place.
	 */
	public replaceWithMeshWarp(art: Operation[], envelope: AiMesh): boolean {
		const result = this.styledObject();
		const corners = envelope.patches[0]?.map((i) => envelope.points.get(i));
		if (result?.type !== "group" || !corners?.every(Boolean)) return false;
		// The texts of the source art were also read before the group, as they
		// came. The source art read again below holds them.
		this.discardPluginSourceTexts();

		this.open("group");
		this.runAll(art);
		this.close("group");
		const source = this.styledObject();
		if (source === result || source?.type !== "group") return false;
		const bounds = this.shapeBoundsOf(source);
		if (!bounds) {
			this.discard(source);
			return false;
		}

		const textIds = this.textIdsIn(source);
		const warp = createMeshWarpObject(
			textIds.length > 0 ? textIds : source.childIds,
			bounds,
		);
		for (const [i, vertex] of warp.vertices.entries()) {
			const corner = corners[i]!;
			vertex.x = corner.x;
			vertex.y = corner.y;
			// The envelope keeps a handle toward each neighbor along its edges.
			for (const neighbor of [(i + 1) % 4, (i + 3) % 4]) {
				const handle = corner.handles.get(envelope.patches[0][neighbor]);
				if (handle) vertex.handles[neighbor] = { ...handle };
			}
		}
		// The source art may sit far from where the envelope draws it. Moving
		// it under the envelope keeps the drawing and puts what is selected
		// inside the warp near what it draws.
		const center = (values: number[]) =>
			(Math.min(...values) + Math.max(...values)) / 2;
		const dx =
			center(corners.map((corner) => corner!.x)) -
			(bounds.minX + bounds.maxX) / 2;
		const dy =
			center(corners.map((corner) => corner!.y)) -
			(bounds.minY + bounds.maxY) / 2;
		this.translateObjects(warp.childIds, dx, dy);
		for (const vertex of warp.vertices) {
			vertex.src = { x: vertex.src.x + dx, y: vertex.src.y + dy };
		}
		this.register(warp);
		const siblings = this.parent().childIds;
		if (textIds.length > 0) {
			// The texts move into the warp. What else the source holds is their
			// outlines, which the texts draw again.
			const groups = [source];
			for (const group of groups) {
				group.childIds = group.childIds.filter((id) => !textIds.includes(id));
				for (const id of group.childIds) {
					const child = this.doc.objects[id];
					if (child.type === "group") groups.push(child);
				}
			}
			this.discard(source);
		} else {
			siblings.splice(siblings.indexOf(source.id), 1);
			delete this.doc.objects[source.id];
		}
		const at = siblings.indexOf(result.id);
		this.discard(result);
		siblings.splice(at, 0, warp.id);
		this.last = { kind: "written", object: warp, takesTransparency: true };
		return true;
	}

	/**
	 * Drops the texts read from the source art of the plugin group just ended.
	 * The source art is written behind `%_`, where a text is read as it comes.
	 */
	public discardPluginSourceTexts(): void {
		const styled = this.styledObject();
		if (styled?.type !== "group") return;
		const siblings = this.parent().childIds;
		for (
			let at = siblings.indexOf(styled.id) - 1;
			this.doc.objects[siblings[at]]?.type === "text";
			at--
		) {
			this.discard(this.doc.objects[siblings[at]]);
		}
	}

	/** Marks the group just written as what the next object's effects draw. */
	public markEffectResult(): void {
		const styled = this.styledObject();
		if (styled?.type === "group") this.effectResult = styled;
	}

	/** Adds an embedded image at the current position in the stacking order. */
	public addImage(image: ImageObject): void {
		image.opacity = this.state.opacity;
		image.blendMode = this.state.blendMode;
		if (this.state.locked) image.locked = true;
		if (this.state.hidden) image.visible = false;
		this.add(image, false);
		this.last = { kind: "written", object: image, takesTransparency: true };
	}

	/**
	 * Starts the opacity mask of the last object written. What is read until
	 * `endMask` becomes the mask's art and leaves the graphic state as it was.
	 */
	public beginMask(): void {
		this.maskScopes.push({
			containerDepth: this.containers.length,
			state: { ...this.state },
			last: this.last,
			flags: { Disabled: false, Clipping: false, Inverted: false },
		});
		this.open("mask");
	}

	public setMaskFlag(flag: keyof MaskScope["flags"], value: boolean): void {
		const scope = this.maskScopes.at(-1);
		if (scope) scope.flags[flag] = value;
	}

	public endMask(): void {
		const scope = this.maskScopes.pop();
		if (!scope) return;
		const { childIds } = this.containers[scope.containerDepth];
		this.containers.length = scope.containerDepth;
		Object.assign(this.state, scope.state);
		this.last = scope.last;

		const owner = this.styledObject();
		const { flags } = scope;
		if (!owner || childIds.length === 0) return;
		// Outside its art a mask shows the owner unless it clips. The app's
		// mask shows it there only when inverted; a white backing covers the
		// two cases where those disagree.
		const backing =
			flags.Clipping === flags.Inverted
				? this.whiteBacking([owner.id, ...childIds])
				: [];
		owner.mask = {
			elementIds: [...backing, ...childIds],
			...(flags.Disabled && { enabled: false }),
			...(flags.Inverted && { inverted: true }),
		};
	}

	/**
	 * Adds a crossed gray box where a linked image belongs whose pixels the
	 * file does not carry.
	 *
	 * @param corners The box's corners, in order around it.
	 */
	public addMissingImage(corners: [number, number][]): void {
		const [a, b, c, d] = corners;
		const paint: Paint = {
			filters: [
				solidFill(PLACEHOLDER_FILL),
				{
					uid: generateUid("app"),
					processor: "stroke",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							strokeColor: { type: "solid", color: PLACEHOLDER_LINE },
							brushSettings: createStrokeBrushSettings(1, {
								lineCap: "butt",
								lineJoin: "miter",
								miterLimit: 10,
							}),
						},
					},
				},
			],
			opacity: this.state.opacity,
			blendMode: this.state.blendMode,
		};
		const placeholder: Path = {
			...this.createPath(
				[
					...polygonSegments(corners),
					...lineSegment(a, c),
					...lineSegment(b, d),
				],
				paint,
			),
			name: "Missing linked image",
		};
		this.add(placeholder, false);
		this.last = {
			kind: "written",
			object: placeholder,
			takesTransparency: true,
		};
	}

	/**
	 * Adds a gradient mesh as a path along the mesh's outline, filled with a
	 * mesh gradient that has the same points, colors and handles.
	 */
	public addMesh({ columns, rows, points, patches }: AiMesh): void {
		const outline: number[] = [];
		for (let c = 0; c < columns; c++) outline.push(c * rows);
		for (let r = 1; r < rows; r++) outline.push((columns - 1) * rows + r);
		for (let c = columns - 2; c >= 0; c--) outline.push(c * rows + rows - 1);
		for (let r = rows - 2; r > 0; r--) outline.push(r);
		if (outline.some((index) => !points.has(index))) return;

		const segments = outline.map((index, i): PathSegment => {
			const from = points.get(index)!;
			const toIndex = outline[(i + 1) % outline.length];
			const to = points.get(toIndex)!;
			return {
				...curveSegment(
					from,
					from.handles.get(toIndex) ?? from,
					to.handles.get(index) ?? to,
					to,
					i === 0,
				),
				isClosed: i === outline.length - 1,
			};
		});

		// Mesh geometry is stored relative to the same bounds as other gradients.
		const bounds = boundsOf(segments);
		const toRelative = ({ x, y }: { x: number; y: number }) => ({
			x: relative(x - bounds.minX, bounds.width),
			y: relative(y - bounds.minY, bounds.height),
		});
		const indexOf = new Map([...points.keys()].map((key, i) => [key, i]));
		const fill: MeshGradient = {
			type: "mesh",
			vertices: [...points.values()].map((point) => ({
				...toRelative(point),
				color: this.resources.colors.fromComponents(
					point.components,
					point.opacity,
				),
				colorMode: "explicit",
				handles: Object.fromEntries(
					[...point.handles].map(([neighbor, handle]) => [
						indexOf.get(neighbor)!,
						toRelative(handle),
					]),
				),
			})),
			faces: patches.map((corners) => ({
				type: "quad",
				verts: corners.map((index) => indexOf.get(index)!),
			})),
		};

		const mesh = this.createPath(segments, {
			filters: [fillAppearance(fill)],
			opacity: this.state.opacity,
			blendMode: this.state.blendMode,
		});
		this.add(mesh, false);
		this.last = { kind: "written", object: mesh, takesTransparency: true };
	}

	/** Closes whatever the data left open, so a truncated file still imports. */
	public finish(): void {
		while (this.maskScopes.length > 0) this.endMask();
		while (this.containers.length > 0) this.close(this.containers.at(-1)!.kind);
	}

	private executeGraphicState(
		{ operator, operands }: Operation,
		applyToObject: boolean,
		numbers = numbersOf(operands),
	): boolean {
		switch (operator) {
			case "g":
			case "k":
			case "x":
			case "Xa":
			case "Xx":
				this.state.fill = this.resources.colors.fromOperands(operands);
				this.state.fillPattern = undefined;
				break;
			case "G":
			case "K":
			case "X":
			case "XA":
			case "XX":
				this.state.stroke = this.resources.colors.fromOperands(operands);
				this.state.strokePattern = undefined;
				break;
			case "p":
			case "P": {
				const pattern = {
					name: stringOf(operands) ?? "",
					matrix: operands.find(Array.isArray) ?? [1, 0, 0, 1, 0, 0],
				};
				if (operator === "p") this.state.fillPattern = pattern;
				else this.state.strokePattern = pattern;
				break;
			}

			case "Bb":
				this.gradientState = {
					kind: "block",
					target: numbers[0] === 1 ? "stroke" : "fill",
				};
				break;
			case "Bh":
				if (this.gradientState.kind === "block") {
					this.gradientState.highlight = numbers;
				}
				break;
			case "Bg":
				if (this.gradientState.kind === "block") {
					this.gradientState.gradient = {
						definition: this.resources.gradient(stringOf(operands) ?? ""),
						angle: numbers[3] ?? 0,
						highlight: this.gradientState.highlight,
					};
				}
				break;
			case "Xm": {
				const gradient = this.blockGradient()?.gradient;
				if (gradient) gradient.band ??= numbers;
				break;
			}
			case "Bm": {
				const gradient = this.blockGradient()?.gradient;
				if (gradient) gradient.ellipse ??= numbers;
				break;
			}
			case "BB": {
				const state = this.gradientState;
				this.gradientState =
					state.kind === "block" && state.gradient
						? { kind: "ended", target: state.target, gradient: state.gradient }
						: { kind: "none" };
				break;
			}

			case "w":
				this.state.strokeWidth = numbers[0];
				break;
			case "J":
				this.state.lineCap = LINE_CAPS[numbers[0]] ?? "butt";
				break;
			case "j":
				this.state.lineJoin = LINE_JOINS[numbers[0]] ?? "miter";
				break;
			case "M":
				this.state.miterLimit = numbers[0];
				break;
			case "d":
				this.state.dashArray = operands.find(Array.isArray) ?? [];
				this.state.dashOffset = numbers[0] ?? 0;
				break;
			case "A":
				this.state.locked = numbers[0] === 1;
				break;
			case "Xw":
				this.state.hidden = numbers[0] === 1;
				break;
			case "Xd":
				this.state.unnamedStylePaints = {
					strokes: numbers[0] === 1,
					fills: numbers[1] === 1,
				};
				break;
			case "Xy":
				this.setTransparency(
					numbers[0],
					numbers[1],
					numbers[2],
					numbers[3],
					applyToObject,
				);
				break;
			default:
				return false;
		}
		return true;
	}

	private execute(operation: Operation): void {
		const { operator, operands, name } = operation;
		const numbers = numbersOf(operands);
		if (this.executeGraphicState(operation, true, numbers)) return;

		switch (operator) {
			case "m":
				this.last = { kind: "none" };
				this.clearEndedGradient();
				this.path = {
					segments: [],
					current: { x: numbers[0], y: numbers[1] },
					isMoved: true,
					isClosed: false,
					clips: false,
				};
				break;
			case "l":
			case "L":
				if (!this.path) break;
				this.curveTo(
					this.path.current.x,
					this.path.current.y,
					numbers[0],
					numbers[1],
					numbers[0],
					numbers[1],
				);
				break;
			case "c":
			case "C":
				this.curveTo(
					numbers[0],
					numbers[1],
					numbers[2],
					numbers[3],
					numbers[4],
					numbers[5],
				);
				break;
			case "v":
			case "V":
				if (!this.path) break;
				this.curveTo(
					this.path.current.x,
					this.path.current.y,
					numbers[0],
					numbers[1],
					numbers[2],
					numbers[3],
				);
				break;
			case "y":
			case "Y":
				this.curveTo(
					numbers[0],
					numbers[1],
					numbers[2],
					numbers[3],
					numbers[2],
					numbers[3],
				);
				break;
			case "h":
				if (this.path) this.path.isClosed = true;
				break;
			case "W":
				if (this.path) this.path.clips = true;
				break;

			case "n":
			case "f":
			case "s":
			case "b":
				if (this.path) this.path.isClosed = true;
				this.paintPath(operator);
				break;
			case "N":
			case "F":
			case "S":
			case "B":
				this.paintPath(operator);
				break;
			case "*": {
				// A guide is written as the operator that would paint it, in a
				// string in front of `*`.
				const painter = stringOf(operands);
				if (!painter || !PAINT_OPERATORS.includes(painter) || !this.path) break;
				this.path.isClosed ||= painter === painter.toLowerCase();
				this.paintPath(painter, true);
				break;
			}

			case "XP": {
				// A plugin group's art comes first, then this operator and the
				// group's transparency.
				const styled = this.styledObject();
				if (styled?.type === "group") {
					this.last = {
						kind: "written",
						object: styled,
						takesTransparency: true,
					};
				}
				break;
			}
			case "XW":
				this.applyStyle(stringOf(operands));
				if (this.last.kind === "written") {
					const { object, mark } = this.last;
					this.last = { kind: "styled", object, mark };
				}
				this.clearEndedGradient();
				break;

			case ":":
				if (name === "AI11Text") this.text = {};
				if (name === "GridRepeatObject" || name === "RadialRepeatObject") {
					this.repeat = {
						kind: name,
						firstChild: this.parent().childIds.length,
						parameters: new Map(),
					};
				}
				break;
			case ",":
				if (this.text && name === "StoryIndex") this.text.story = numbers[0];
				if (this.text && name === "FrameIndex") this.text.frame = numbers[0];
				if (this.text && name === "FreeUndo")
					this.text.isStandIn = numbers[0] === 1;
				break;
			case ";":
				if (this.repeat && name === this.repeat.kind) this.endRepeat();
				else this.addText();
				break;

			case "Lb":
				this.open("layer", {
					visible: numbers[0] !== 0,
					locked: numbers[2] === 0,
				});
				break;
			case "Ln": {
				const layer = this.containers.at(-1);
				const layerName = stringOf(operands);
				if (layer?.kind === "layer" && layerName !== undefined) {
					layer.name = layerName;
				}
				break;
			}
			case "LB":
				this.close("layer");
				break;
			case "u":
				this.open("group");
				break;
			case "U":
				this.close("group");
				break;
			case "q":
				this.open("clip");
				break;
			case "Q":
				this.close("clip");
				break;
			case "*u":
				this.open("compound");
				break;
			case "*U":
				this.close("compound");
				break;
		}
	}

	private clearEndedGradient(): void {
		if (this.gradientState.kind === "ended")
			this.gradientState = { kind: "none" };
	}

	private curveTo(
		cp1x: number,
		cp1y: number,
		cp2x: number,
		cp2y: number,
		x: number,
		y: number,
	): void {
		const path = this.path;
		if (!path) return;
		path.segments.push(
			curveSegment(
				path.current,
				{ x: cp1x, y: cp1y },
				{ x: cp2x, y: cp2y },
				{ x, y },
				path.isMoved,
			),
		);
		path.isMoved = false;
		path.current = { x, y };
	}

	private paintPath(operator: string, guide = false): void {
		const path = this.path;
		this.path = undefined;
		const first = path?.segments.at(0)?.start;
		if (!path || !first) return;

		if (path.isClosed) {
			// The closing edge is an explicit segment, as it is for shapes drawn
			// in the app; consumers that walk segments would otherwise miss it.
			const { current } = path;
			if (current.x !== first.x || current.y !== first.y) {
				path.segments.push(curveSegment(current, current, first, first, false));
			}
			path.segments.at(-1)!.isClosed = true;
		}
		const { segments, clips } = path;

		const fills = "fFbB".includes(operator);
		const strokes = "sSbB".includes(operator);
		const compound = this.compound();
		compound?.segments.push(...segments);
		const paint: Paint = {
			// A compound path takes the paint of its last sub-path, whose gradient
			// spans the whole shape.
			filters: this.appearances(fills, strokes, compound?.segments ?? segments),
			opacity: this.state.opacity,
			blendMode: this.state.blendMode,
			...(guide && { isGuide: true }),
		};

		if (compound) {
			compound.paint = paint;
			compound.isClip ||= clips;
			return;
		}
		this.add(this.createPath(segments, paint), clips);
	}

	/** @param align Where a stroke sits on closed sub-paths; centered when absent. */
	private appearances(
		fills: boolean,
		strokes: boolean,
		segments: PathSegment[],
		align?: StrokeAlign,
	): NonNullable<Path["filters"]> {
		const filters: NonNullable<Path["filters"]> = [];
		if (fills) filters.push(fillAppearance(this.fillPaint(segments)));
		if (strokes) {
			const { dashArray, dashOffset } = this.state;
			const stroke: StrokeAppearance = {
				uid: generateUid("app"),
				processor: "stroke",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						strokeColor: this.strokePaint(
							!fills || this.blockGradient()?.target === "stroke"
								? this.blockGradient()?.gradient
								: undefined,
							segments,
						),
						brushSettings: createStrokeBrushSettings(this.state.strokeWidth, {
							lineCap: this.state.lineCap,
							lineJoin: this.state.lineJoin,
							miterLimit: this.state.miterLimit,
							dashArray: dashArray.length > 0 ? [...dashArray] : undefined,
							dashOffset: dashOffset || undefined,
							...(align && { align }),
						}),
					},
				},
			};
			filters.push(stroke);
		}
		return filters;
	}

	/** The gradient the paths of the block being read take. */
	private blockGradient():
		| { target: "fill" | "stroke"; gradient: GradientUse }
		| undefined {
		const state = this.gradientState;
		return state.kind === "block" && state.gradient
			? { target: state.target, gradient: state.gradient }
			: undefined;
	}

	private fillPaint(segments: PathSegment[]): FillColor {
		const block = this.blockGradient();
		if (block?.target === "fill") {
			return this.gradientPaint(block.gradient, segments);
		}

		const pattern =
			this.state.fillPattern &&
			this.patternFill(this.state.fillPattern, segments);
		return pattern ?? { type: "solid", color: { ...this.state.fill } };
	}

	private gradientPaint(
		gradient: GradientUse,
		segments: PathSegment[],
	): LinearGradient | RadialGradient | SolidColor {
		const { definition, band, ellipse, highlight } = gradient;
		if (!definition) return { type: "solid", color: { ...UNKNOWN_PAINT } };
		// Gradient geometry is stored relative to the bounds the app
		// measures a path by: its anchors and handles.
		const bounds = boundsOf(segments);
		const stops = definition.stops.map((stop) => ({ ...stop }));
		if (definition.kind === "radial" && ellipse) {
			const [a, b, c, d, tx, ty] = ellipse;
			return {
				type: "radial",
				cx: relative(tx - bounds.minX, bounds.width),
				cy: relative(ty - bounds.minY, bounds.height),
				radiusX: Math.hypot(a, b) / (bounds.width || 1),
				radiusY: Math.hypot(c, d) / (bounds.height || 1),
				rotation: Math.atan2(b, a),
				...focalOf(highlight, ellipse, bounds),
				stops,
			};
		}
		if (band) {
			const [a, b, c, d, tx, ty] = band;
			const startX = tx + c / 2;
			const startY = ty + d / 2;
			return {
				type: "linear",
				x1: relative(startX - bounds.minX, bounds.width),
				y1: relative(startY - bounds.minY, bounds.height),
				x2: relative(startX + a - bounds.minX, bounds.width),
				y2: relative(startY + b - bounds.minY, bounds.height),
				stops,
			};
		}
		return acrossBounds(gradient.angle, stops);
	}

	private strokePaint(
		gradient: GradientUse | undefined,
		segments: PathSegment[],
	): StrokeColor {
		if (gradient) {
			const paint = this.gradientPaint(gradient, segments);
			if (paint.type === "solid") return paint;
			return {
				type: "stroke-gradient",
				gradient:
					paint.type === "linear"
						? paint
						: acrossBounds(gradient.angle, paint.stops),
				mode: "within",
			};
		}
		const pattern =
			this.state.strokePattern &&
			this.patternFill(this.state.strokePattern, segments);
		return pattern
			? { type: "stroke-pattern", pattern, mode: "within" }
			: { type: "solid", color: { ...this.state.stroke } };
	}

	/**
	 * The fill for a pattern, whose def is built the first time it is used.
	 *
	 * The matrix places the tile's bottom-left corner at its translation. The
	 * app grids tiles from the top-left of the outline they fill, with y
	 * running down, so the offset carries the file's placement over to that.
	 */
	private patternFill(
		{ name, matrix }: PatternUse,
		segments: PathSegment[],
	): PatternFill | undefined {
		const [a, b, c, d, tx, ty] = matrix;
		const mirrored = a * d - b * c < 0;
		const key = mirrored ? `${name}\0mirrored` : name;
		if (!this.patternDefIds.has(key)) {
			this.patternDefIds.set(key, this.createPatternDef(name, key, mirrored));
		}
		const defId = this.patternDefIds.get(key);
		const pattern = this.resources.pattern(name);
		const bounds = calculateSegmentListBounds(segments);
		if (!defId || !pattern || !bounds) return undefined;

		const angle = Math.atan2(b, a);
		const scaleX = Math.hypot(a, b) || 1;
		const scaleY = Math.hypot(c, d) || 1;
		// A mirrored tile's top row is the one the matrix places at its origin.
		const originRow = mirrored ? 0 : (pattern.top - pattern.bottom) * scaleY;
		return {
			type: "pattern",
			defId,
			scaleX,
			scaleY,
			rotation: -angle,
			offsetX: tx - bounds.minX - Math.sin(angle) * originRow,
			offsetY: bounds.maxY - ty - Math.cos(angle) * originRow,
		};
	}

	private createPatternDef(
		name: string,
		key: string,
		mirrored: boolean,
	): string | null {
		const pattern = this.resources.pattern(name);
		if (!pattern) return null;

		// A tile that uses its own pattern would never finish building.
		this.patternDefIds.set(key, null);
		const rootIds: string[] = [];
		const tile = new ArtBuilder(this.doc, this.resources, {
			rootIds,
			patternDefIds: this.patternDefIds,
		});
		for (const node of pattern.operators) tile.run(operationOf(node));
		tile.finish();
		if (rootIds.length === 0) return null;

		// A def's coordinates have their origin at the centre of the tile.
		const centerX = (pattern.left + pattern.right) / 2;
		const centerY = (pattern.bottom + pattern.top) / 2;
		for (const object of tile.created) translate(object, -centerX, -centerY);

		const id = generateUid("def");
		this.doc.defs ??= {};
		this.doc.defs[id] = {
			id,
			kind: "pattern",
			name,
			rootElementIds: mirrored ? [this.mirroredGroup(rootIds)] : rootIds,
			tile: {
				width: pattern.right - pattern.left,
				height: pattern.top - pattern.bottom,
			},
		};
		return id;
	}

	/**
	 * `sourceIds`, inside a group that mirrors them about the center of
	 * `bounds` when a flip applies. `bounds` is where they were written, and
	 * the mirror happens at the position they have now.
	 */
	private mirroredSources(
		sourceIds: string[],
		bounds: Bounds,
		rowFlip: RepeatFlip | undefined,
		columnFlip: RepeatFlip | undefined,
	): string[] {
		const flipsAxis = (axis: RepeatFlip) =>
			(rowFlip === axis || rowFlip === "both") !==
			(columnFlip === axis || columnFlip === "both");
		const flipsX = flipsAxis("horizontal");
		const flipsY = flipsAxis("vertical");
		if (!flipsX && !flipsY) return sourceIds;
		const moved = this.boundsOfObjects(sourceIds) ?? bounds;
		const group: Group = {
			type: "group",
			id: generateUid("obj"),
			opacity: 1,
			blendMode: "normal",
			transform: {
				...IDENTITY_TRANSFORM,
				x: flipsX ? 2 * moved.minX + moved.width : 0,
				y: flipsY ? 2 * moved.minY + moved.height : 0,
				scaleX: flipsX ? -1 : 1,
				scaleY: flipsY ? -1 : 1,
			},
			filters: [],
			childIds: sourceIds,
		};
		this.register(group);
		return [group.id];
	}

	/**
	 * A group that turns `sourceIds` by `angle` about `pivot` and then lifts
	 * them by `lift`, or the sources as they are when neither moves them.
	 */
	private turnedSources(
		sourceIds: string[],
		pivot: { x: number; y: number },
		angle: number,
		lift: number,
	): string[] {
		if (angle === 0 && lift === 0) return sourceIds;
		const cos = Math.cos(angle);
		const sin = Math.sin(angle);
		const group: Group = {
			type: "group",
			id: generateUid("obj"),
			opacity: 1,
			blendMode: "normal",
			transform: {
				...IDENTITY_TRANSFORM,
				rotation: angle,
				x: pivot.x - (cos * pivot.x - sin * pivot.y),
				y: pivot.y + lift - (sin * pivot.x + cos * pivot.y),
			},
			filters: [],
			childIds: sourceIds,
		};
		this.register(group);
		return [group.id];
	}

	/** A group that flips `childIds` over the x axis, for a mirrored tile. */
	private mirroredGroup(childIds: string[]): string {
		const group: Group = {
			type: "group",
			id: generateUid("obj"),
			opacity: 1,
			blendMode: "normal",
			transform: { ...IDENTITY_TRANSFORM, scaleY: -1 },
			filters: [],
			childIds,
		};
		this.register(group);
		return group.id;
	}

	/** Adds the text object just read, when it is the first frame of its story. */
	private addText(): void {
		const text = this.text;
		this.text = undefined;
		if (text?.isStandIn) this.parent().holdsStandIn = true;
		if (
			text?.story === undefined ||
			text.frame === undefined ||
			text.isStandIn
		) {
			return;
		}
		if (
			!this.resources.canvasOrigin ||
			this.resources.textDocumentLines.length === 0
		) {
			return;
		}
		this.textDocument ??= new AiTextDocument(
			this.resources.textDocumentLines,
			this.resources.canvasOrigin,
			this.resources.colors,
			(styleName) => this.styleFill(styleName),
		);
		const created = this.textDocument.createElement(text.story, text.frame);
		if (!created) return;
		const { element, pathStart, isShaped } = created;
		// The path a text runs along is written just before the text, as a
		// path without paint.
		const axis = this.writtenObject();
		if (
			pathStart !== undefined &&
			axis?.type === "path" &&
			!axis.filters?.length
		) {
			const alignment = element.content.paragraphs.at(0)?.alignment;
			element.axisBinding = {
				mode: "onPath",
				pathObjectId: axis.id,
				startOffset: pathStart / axis.segments.length,
				alignment:
					alignment === "center" || alignment === "right" ? alignment : "left",
				offsetDistance: 0,
				orientation: "rotate",
			};
		}
		// An area text writes the shape it flows inside as such a path too.
		if (isShaped && axis?.type === "path" && !axis.filters?.length) {
			element.axisBinding = { mode: "inShape", pathObjectId: axis.id };
		}
		this.linkFrame(text.story, text.frame, element);
		element.opacity = this.state.opacity;
		element.blendMode = this.state.blendMode;
		if (this.state.locked) element.locked = true;
		if (this.state.hidden) element.visible = false;
		const standIn = this.standIn?.group;
		this.add(element, false);
		if (standIn) {
			this.last = {
				kind: "written",
				object: element,
				takesTransparency: false,
				mark: { kind: "standIn", group: standIn },
			};
		}
	}

	/** Chains a story's frames in text order, whichever is written first. */
	private linkFrame(story: number, frame: number, element: TextElement): void {
		const frames = this.storyFrames.get(story) ?? [];
		this.storyFrames.set(story, frames);
		frames[frame] = element;
		const previous = frames[frame - 1];
		const next = frames[frame + 1];
		if (previous) previous.flow = { nextTextElementId: element.id };
		if (next) element.flow = { nextTextElementId: next.id };
	}

	/**
	 * Applies the named art style `XW` gives the last object. A path is written
	 * with one fill and one stroke already, and takes the rest of what its
	 * style stacks. A text takes the whole stack, around its characters.
	 *
	 * Illustrator writes a text with a style twice: as a group of plain art for
	 * older versions, then as the text. The text takes the style's paints and
	 * supported effects, and the group goes. A text without such a group takes
	 * only the style's fill, which covers the characters' own.
	 */
	private applyStyle(styleName: string | undefined): void {
		const style = styleName ? this.resources.style(styleName) : undefined;
		const styled = this.styledObject();
		const mark = this.last.kind === "none" ? undefined : this.last.mark;
		// A text whose characters have no paint of their own is painted with
		// the fill set before its unnamed style.
		if (!styleName && styled?.type === "text") {
			for (const run of styled.content.paragraphs.flatMap(({ runs }) => runs)) {
				if (run.style.fill === null && !run.style.stroke) {
					run.style = {
						...run.style,
						fill: { type: "solid", color: { ...this.state.fill } },
					};
				}
			}
			return;
		}
		// The shapes of a plugin group written without paint take the paint
		// set before the group's unnamed style.
		if (!styleName && mark?.kind === "pluginResult") {
			const { fills, strokes } = this.state.unnamedStylePaints;
			const ended = this.gradientState;
			// The block ended just before the style lays its gradient.
			if (ended.kind === "ended")
				this.gradientState = { ...ended, kind: "block" };
			for (const path of unpaintedPathsIn(mark.group, this.doc.objects)) {
				path.filters = this.appearances(fills, strokes, path.segments);
			}
			this.gradientState = { kind: "none" };
			return;
		}
		if (!style || !styled) return;

		if (styled.type === "path") {
			// The art writes what a style's effects make of a path as a group
			// before it. The path draws the style itself, with the effects the
			// filters can do, so the group goes.
			const effectResult = this.effectResultBefore(styled);
			if (effectResult) this.discard(effectResult);
			// The art writes no transparency for a path it writes without
			// paint, so what it last set belongs to another object.
			if (!styled.filters?.length && style.blend) {
				styled.opacity = style.blend.opacity;
				styled.blendMode = BLEND_MODES[style.blend.blendMode] ?? "normal";
			}
			this.paintFromStyle(styled, style);
			return;
		}
		if (styled.type === "text") {
			const drawnStyle =
				mark?.kind === "standIn" ? mark.group : this.effectResultBefore(styled);
			const effects = effectFiltersOf(style);
			const drawsMore =
				style.paints.some(({ kind }) => kind !== "contents") ||
				effects.length > 0;
			if (drawnStyle || drawsMore) {
				styled.filters = [...this.appearancesOf(style.paints, []), ...effects];
				if (drawnStyle) this.discard(drawnStyle);
				return;
			}
		}

		// The shapes a plugin group makes are written without paint, and the
		// group's art style paints them.
		if (mark?.kind === "pluginResult") {
			const own = style.paints.filter(({ kind }) => kind !== "contents");
			for (const path of unpaintedPathsIn(mark.group, this.doc.objects)) {
				path.filters = this.appearancesOf(own, path.segments);
			}
		}

		// A group's style paints the outline of all it holds, before or after
		// its contents, and a group read in place of the image of its effects
		// shows them itself.
		// The paints of a plugin group's style went to the shapes it makes.
		const ownPaints =
			mark?.kind !== "pluginResult" &&
			style.paints.some(({ kind }) => kind !== "contents");
		if (
			styled.type === "group" &&
			(ownPaints || style.pluginEffects.length > 0)
		) {
			styled.filters = [
				...(ownPaints
					? this.appearancesOf(
							style.paints,
							pathSegmentsIn(styled, this.doc.objects),
						)
					: []),
				...effectFiltersOf(style),
			];
			if (style.blend) {
				styled.opacity = style.blend.opacity;
				styled.blendMode = BLEND_MODES[style.blend.blendMode] ?? "normal";
			}
		}

		const fill = styleName ? this.styleFill(styleName) : undefined;
		if (!fill) return;
		const pending: AnyArtObject[] = [styled];
		for (const object of pending) {
			if (object.type === "group") {
				pending.push(...object.childIds.map((id) => this.doc.objects[id]));
			} else if (object.type === "text") {
				object.defaultStyle = { ...object.defaultStyle, fill };
				for (const paragraph of object.content.paragraphs) {
					for (const run of paragraph.runs) run.style = { ...run.style, fill };
				}
			}
		}
	}

	/**
	 * Paints `path` with the fills, strokes and effects of its art style. The
	 * art writes one fill and one stroke at most, and no effect, so a path
	 * whose style has more, or that the art wrote without paint, takes its
	 * fills and strokes from the style.
	 */
	private paintFromStyle(
		path: Path,
		style: Pick<
			AiStyle,
			"paints" | "dropShadows" | "rotation3d" | "pluginEffects"
		>,
	): void {
		const own = style.paints.filter(({ kind }) => kind !== "contents");
		const strokeWidths = own.find((paint) => paint.strokeWidths)?.strokeWidths;
		if (strokeWidths)
			path.strokeWidths = strokeWidths.map((point) => ({ ...point }));
		const count = (kind: AiStylePaint["kind"]) =>
			own.filter((paint) => paint.kind === kind).length;
		// The art writes a paint without where a stroke sits, or the opacity
		// and blend mode of each paint.
		const isWrittenInFull =
			path.filters?.length &&
			count("fill") < 2 &&
			count("stroke") < 2 &&
			own.every(
				({ geometryEffects, pluginEffects, align, opacity, blendMode }) =>
					!geometryEffects?.length &&
					!pluginEffects?.length &&
					!align &&
					opacity === 1 &&
					!blendMode,
			);
		path.filters = [
			...(own.length === 0 || isWrittenInFull
				? (path.filters ?? [])
				: this.appearancesOf(own, path.segments)),
			...effectFiltersOf(style),
		];
	}

	/**
	 * The appearances that draw what an art style paints, from the back one to
	 * the front one.
	 *
	 * @param paints What the style paints, from the front entry to the back one.
	 * @param segments The outline a gradient or pattern is laid over.
	 */
	private appearancesOf(
		paints: AiStylePaint[],
		segments: PathSegment[],
	): NonNullable<Path["filters"]> {
		const state = { ...this.state };
		const { gradientState } = this;
		const appearances = paints.toReversed().flatMap((paint) => {
			if (paint.kind === "contents") return [createDefaultContentAppearance()];
			// A style's fill or stroke names its gradient with `Bg` alone.
			this.gradientState = { kind: "block", target: paint.kind };
			for (const operation of paint.operations) this.execute(operation);
			return this.appearances(
				paint.kind === "fill",
				paint.kind === "stroke",
				segments,
				paint.align,
			).map((appearance) => ({
				...appearance,
				opacity: paint.opacity,
				blendMode: BLEND_MODES[paint.blendMode] ?? "normal",
				...((paint.geometryEffects?.length || paint.pluginEffects?.length) && {
					subFilters: [
						...(paint.geometryEffects ?? []).map((effect) =>
							effect.kind === "path-offset"
								? pathOffsetFilter(effect.params)
								: shapeConversionFilter(effect.params),
						),
						...(paint.pluginEffects ?? []).flatMap(
							(effect) => pluginEffectFilter(effect) ?? [],
						),
					],
				}),
			}));
		});
		Object.assign(this.state, state);
		this.gradientState = gradientState;
		return appearances;
	}

	/**
	 * What the effects of `object`'s style make of it, which the art writes
	 * just before it: the marked group, or groups that hold only it.
	 */
	private effectResultBefore(object: AnyArtObject): AnyArtObject | undefined {
		const { effectResult } = this;
		if (!effectResult) return undefined;
		const siblings = this.parent().childIds;
		const before = this.doc.objects[siblings[siblings.indexOf(object.id) - 1]];
		let inner = before;
		while (inner?.type === "group" && inner !== effectResult) {
			if (inner.childIds.length !== 1) return undefined;
			inner = this.doc.objects[inner.childIds[0]];
		}
		return inner === effectResult ? before : undefined;
	}

	/** The ids of the texts anywhere in `group`, in stacking order. */
	private textIdsIn(group: Group): string[] {
		return group.childIds.flatMap((id) => {
			const object = this.doc.objects[id];
			if (object.type === "text") return [id];
			return object.type === "group" ? this.textIdsIn(object) : [];
		});
	}

	/** The box around the outlines of the paths in `group`, curves included. */
	private shapeBoundsOf(
		group: Group,
	): { minX: number; minY: number; maxX: number; maxY: number } | undefined {
		const boxes: { minX: number; minY: number; maxX: number; maxY: number }[] =
			[];
		const pending = group.childIds.map((id) => this.doc.objects[id]);
		for (const object of pending) {
			if (object.type === "group") {
				pending.push(...object.childIds.map((id) => this.doc.objects[id]));
			} else if (object.type === "path") {
				const box = calculateSegmentListBounds(object.segments);
				if (box) boxes.push(box);
			}
		}
		if (boxes.length === 0) return undefined;
		return {
			minX: Math.min(...boxes.map(({ minX }) => minX)),
			minY: Math.min(...boxes.map(({ minY }) => minY)),
			maxX: Math.max(...boxes.map(({ maxX }) => maxX)),
			maxY: Math.max(...boxes.map(({ maxY }) => maxY)),
		};
	}

	/** Takes `object`, a child of the current container, out of the document. */
	private discard(object: AnyArtObject): void {
		const siblings = this.parent().childIds;
		const at = siblings.indexOf(object.id);
		if (at === -1) return;
		siblings.splice(at, 1);
		const pending = [object];
		for (const each of pending) {
			if (each.type === "group") {
				pending.push(...each.childIds.map((id) => this.doc.objects[id]));
			}
			delete this.doc.objects[each.id];
		}
	}

	/** The fill of a named art style, which text refers to for its paint. */
	private styleFill(styleName: string): FillColor | undefined {
		const style = this.resources.style(styleName);
		const gradient =
			style?.gradient && this.resources.gradient(style.gradient.name);
		if (style?.gradient && gradient) {
			return acrossBounds(
				style.gradient.angle,
				gradient.stops.map((stop) => ({ ...stop })),
			);
		}
		return style?.fill && { type: "solid", color: { ...style.fill } };
	}

	/**
	 * Turns the art of the repeat object just read into a repeat. Illustrator
	 * writes one instance, inside a group that clips to the area the repeat
	 * covers.
	 */
	private endRepeat(): void {
		const repeat = this.repeat;
		this.repeat = undefined;
		const frame =
			repeat && this.doc.objects[this.parent().childIds[repeat.firstChild]];
		if (!repeat || frame?.type !== "group") return;
		const sourceIds = frame.childIds.filter((id) => id !== frame.clipPathId);
		const bounds = this.boundsOfObjects(sourceIds);
		if (sourceIds.length === 0 || !bounds) return;
		const get = (key: string, fallback = 0) =>
			repeat.parameters.get(key) ?? fallback;

		const object: RepeatObject = {
			id: generateUid("repeat"),
			type: "repeat",
			sourceIds,
			mode: repeat.kind === "GridRepeatObject" ? "grid" : "radial",
			grid: { width: 0, height: 0, spacingX: 1, spacingY: 1 },
			radial: {
				count: 1,
				radius: 0,
				startAngle: 0,
				sweep: Math.PI * 2,
				rotateInstances: true,
			},
			mirror: { axisAngle: Math.PI / 2, offset: 0 },
			opacity: 1,
			blendMode: "normal",
			transform: { ...IDENTITY_TRANSFORM },
		};
		if (object.mode === "grid") {
			// The gaps are between instances; the repeat counts from center to center.
			const spacingX = bounds.width + get("GridRepeatHorizontalSpacing");
			const spacingY = bounds.height + get("GridRepeatVerticalSpacing");
			object.grid = {
				width: (get("GridRepeatNumberOfColumns", 1) - 1) * spacingX,
				height: (get("GridRepeatNumberOfRows", 1) - 1) * spacingY,
				spacingX,
				spacingY,
				offsetX: get("GridRepeatHorizontalOffset"),
				offsetY: get("GridRepeatVerticalOffset"),
				rowFlip: REPEAT_FLIPS[get("GridRepeatRowFlipType")],
				columnFlip: REPEAT_FLIPS[get("GridRepeatColumnFlipType")],
			};
			// The written instance may sit anywhere in the grid, while a repeat
			// grows right and down from its source.
			const column = get("GridRepeatPrimaryOrientationColumnNumber", 1);
			const row = get("GridRepeatPrimaryOrientationRowNumber", 1);
			this.translateObjects(
				sourceIds,
				-(column - 1) * spacingX,
				(row - 1) * spacingY,
			);
			// Copies are mirrored relative to the first row and column, which
			// the written instance is not in when it sits on an even one.
			object.sourceIds = this.mirroredSources(
				sourceIds,
				bounds,
				row % 2 === 0 ? object.grid.rowFlip : undefined,
				column % 2 === 0 ? object.grid.columnFlip : undefined,
			);
		} else {
			const centerX = bounds.minX + bounds.width / 2;
			const centerY = bounds.minY + bounds.height / 2;
			const pivot = {
				x: get("RadialRepeatRadialCenterX", centerX),
				y: get("RadialRepeatRadialCenterY", centerY),
			};
			const fromPivotX = centerX - pivot.x;
			const fromPivotY = centerY - pivot.y;
			const radius = Math.hypot(fromPivotX, fromPivotY);
			// A repeat turns its copies about the source's own centre, each one
			// first moved down by the radius. The written instance sits on the
			// ring around the pivot, upright. Turning it back by the angle of
			// its place on the ring and lifting it by the radius puts its
			// centre on the pivot, where the repeat turns it back out.
			const angle = radius > 0 ? Math.atan2(fromPivotX, -fromPivotY) : 0;
			object.sourceIds = this.turnedSources(sourceIds, pivot, -angle, radius);
			object.radial = {
				...object.radial,
				count: get("RadialRepeatNumberOfArts", 1),
				radius,
				startAngle: angle,
			};
		}

		// The repeat takes the place of the group it was written in. A grid
		// repeat clips its copies to its own region, which the group's clip
		// shape gives.
		const clip = frame.clipPathId
			? this.boundsOfObjects([frame.clipPathId])
			: undefined;
		const placed = this.boundsOfObjects(object.sourceIds);
		if (object.mode === "grid" && clip && placed) {
			object.grid.width = Math.max(0, clip.minX + clip.width - placed.minX);
			object.grid.height = Math.max(0, placed.minY + placed.height - clip.minY);
		}
		Object.assign(object, {
			opacity: frame.opacity,
			blendMode: frame.blendMode,
			...(frame.visible === false && { visible: false }),
			...(frame.locked && { locked: true }),
		});
		this.register(object);
		this.parent().childIds[repeat.firstChild] = object.id;
		for (const id of [frame.id, frame.clipPathId]) {
			if (id) delete this.doc.objects[id];
		}
		this.last = { kind: "written", object, takesTransparency: true };
	}

	/** The box around the anchors of the paths and the frames of the images in `ids`. */
	private boundsOfObjects(ids: string[]): Bounds | undefined {
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let maxX = Number.NEGATIVE_INFINITY;
		let maxY = Number.NEGATIVE_INFINITY;
		const pending = ids.map((id) => this.doc.objects[id]);
		for (const object of pending) {
			let box: Bounds | undefined;
			if (object.type === "group") {
				pending.push(...object.childIds.map((id) => this.doc.objects[id]));
			} else if (object.type === "path") {
				box = boundsOf(object.segments);
			} else if (object.type === "image") {
				box = {
					minX: object.x - object.width / 2,
					minY: object.y - object.height / 2,
					width: object.width,
					height: object.height,
				};
			}
			if (!box) continue;
			minX = Math.min(minX, box.minX);
			minY = Math.min(minY, box.minY);
			maxX = Math.max(maxX, box.minX + box.width);
			maxY = Math.max(maxY, box.minY + box.height);
		}
		if (minX > maxX) return undefined;
		return { minX, minY, width: maxX - minX, height: maxY - minY };
	}

	private translateObjects(ids: string[], dx: number, dy: number): void {
		const pending = ids.map((id) => this.doc.objects[id]);
		for (const object of pending) {
			if (object.type === "group") {
				pending.push(...object.childIds.map((id) => this.doc.objects[id]));
			} else {
				translate(object, dx, dy);
			}
		}
	}

	/** A white rectangle over `ids`, as a list of the one new object's id. */
	private whiteBacking(ids: string[]): string[] {
		const bounds = this.boundsOfObjects(ids);
		if (!bounds) return [];
		const { minX, minY, width, height } = bounds;
		const path: Path = {
			type: "path",
			id: generateUid("obj"),
			transform: { ...IDENTITY_TRANSFORM },
			opacity: 1,
			blendMode: "normal",
			filters: [solidFill({ type: "rgb", r: 1, g: 1, b: 1, a: 1 })],
			segments: polygonSegments([
				[minX, minY],
				[minX + width, minY],
				[minX + width, minY + height],
				[minX, minY + height],
			]),
		};
		this.register(path);
		return [path.id];
	}

	private createPath(
		segments: PathSegment[],
		paint: Paint,
		{ visible, locked } = {
			visible: !this.state.hidden,
			locked: this.state.locked,
		},
	): Path {
		return {
			type: "path",
			id: generateUid("obj"),
			transform: { ...IDENTITY_TRANSFORM },
			segments,
			...paint,
			...(locked && { locked: true }),
			...(!visible && { visible: false }),
		};
	}

	/** The object written last, while what follows may still apply to it. */
	private writtenObject(): AnyArtObject | undefined {
		return this.last.kind === "written" ? this.last.object : undefined;
	}

	/** The object an art style named by `XW` applies to: the last one written. */
	private styledObject(): AnyArtObject | undefined {
		return this.last.kind === "none" ? undefined : this.last.object;
	}

	private open(
		kind: Container["kind"],
		flags?: Pick<Container, "visible" | "locked">,
	): void {
		this.last = { kind: "none" };
		this.standIn = undefined;
		this.containers.push({
			kind,
			visible: !this.state.hidden,
			locked: this.state.locked,
			...flags,
			childIds: [],
			clipIds: [],
			segments: [],
			isClip: false,
			holdsStandIn: false,
			holdsClip: false,
		});
	}

	private close(kind: Container["kind"]): void {
		if (this.containers.at(-1)?.kind !== kind) return;
		const container = this.containers.pop()!;

		if (kind === "layer" && this.containers.length === 0) {
			if (this.tileRootIds) {
				this.tileRootIds.push(...container.childIds);
			} else {
				this.doc.layers.push({
					...createDefaultLayer(
						generateUid("layer"),
						container.name ?? `Layer ${this.doc.layers.length + 1}`,
					),
					visible: container.visible,
					locked: container.locked,
					elementIds: container.childIds,
				});
			}
			if (this.last.kind === "written") {
				const { object, mark } = this.last;
				this.last = { kind: "styled", object, mark };
			}
			return;
		}

		if (kind === "compound") {
			if (!container.paint) return;
			this.add(
				this.createPath(container.segments, container.paint, container),
				container.isClip,
			);
			return;
		}

		// An empty group is dropped, and the transparency written after it goes nowhere.
		this.last = { kind: "none" };
		const outer = this.containers.at(-1);
		// What stands in for a text draws its look: outlines and rasters, which
		// never clip. A group with a clip in it is art of its own.
		const holdsClip = container.holdsClip || container.clipIds.length > 0;
		const holdsStandIn = container.holdsStandIn && !holdsClip;
		if (outer) {
			outer.holdsClip ||= holdsClip;
			outer.holdsStandIn ||= holdsStandIn;
		}
		if (container.childIds.length === 0) {
			this.standIn = holdsStandIn ? {} : undefined;
			return;
		}
		const group: Group = {
			type: "group",
			id: generateUid("obj"),
			opacity: 1,
			blendMode: "normal",
			transform: { ...IDENTITY_TRANSFORM },
			filters: [],
			childIds: container.childIds,
			...(container.name !== undefined && { name: container.name }),
			...(!container.visible && { visible: false }),
			...(container.locked && { locked: true }),
		};
		const strokeIds =
			container.clipIds.length > 0
				? this.applyClip(group, container.clipIds)
				: [];
		this.add(group, false);
		// A clip shape's stroke is not cut by the clip, so it sits over the group.
		this.parent().childIds.push(...strokeIds);
		this.last = { kind: "written", object: group, takesTransparency: true };
		this.standIn = holdsStandIn ? { group } : undefined;
	}

	/**
	 * Makes `clipIds` the clipping shape of `group`, stacked on top of its content
	 * like the clip groups the app makes.
	 * A clip shape gives its outline only, so the paint Illustrator draws with
	 * it moves to copies: the fill under the clipped content, and the stroke
	 * into the returned objects, which belong over the group.
	 */
	private applyClip(group: Group, clipIds: string[]): string[] {
		const content = group.childIds.filter((id) => !clipIds.includes(id));
		const fillIds: string[] = [];
		const strokeIds: string[] = [];
		for (const id of clipIds) {
			const clip = this.doc.objects[id];
			if (clip.type !== "path") continue;
			for (const [processor, copyIds] of [
				["fill", fillIds],
				["stroke", strokeIds],
			] as const) {
				const filters = clip.filters?.filter(
					(f) => !isAppearancePresetRef(f) && f.processor === processor,
				);
				if (!filters?.length) continue;
				const copy: Path = {
					...clip,
					id: generateUid("obj"),
					segments: structuredClone(clip.segments),
					filters,
					...(group.visible === false && { visible: false }),
				};
				this.register(copy);
				copyIds.push(copy.id);
			}
			clip.filters = [];
		}

		let clipPathId = clipIds[0];
		if (clipIds.length > 1) {
			const clipGroup: Group = {
				type: "group",
				id: generateUid("obj"),
				opacity: 1,
				blendMode: "normal",
				transform: { ...IDENTITY_TRANSFORM },
				filters: [],
				childIds: clipIds,
			};
			this.register(clipGroup);
			clipPathId = clipGroup.id;
		}
		group.childIds = [...fillIds, ...content, clipPathId];
		group.clipPathId = clipPathId;
		return strokeIds;
	}

	private add(object: AnyArtObject, clips: boolean): void {
		// The frame of an area text is written between the group that stands
		// in for the text and the text, as a path without paint.
		const isFrame = object.type === "path" && !object.filters?.length;
		this.register(object);
		// A clip shape cuts everything in the clip scope around it, wherever in
		// that scope it is written: after the content, or inside a group of its
		// own. It moves up to the scope, where a clip shape has to sit.
		const parent =
			(clips && this.containers.findLast((c) => c.kind === "clip")) ||
			this.parent();
		if (!isFrame) this.standIn = undefined;
		parent.childIds.push(object.id);
		if (clips) parent.clipIds.push(object.id);
		this.last = { kind: "written", object, takesTransparency: false };
	}

	private register(object: AnyArtObject): void {
		this.doc.objects[object.id] = object;
		this.created.push(object);
	}

	/** The container new objects go into. Art outside any layer gets one. */
	private parent(): Container {
		if (this.containers.length === 0) this.open("layer");
		return this.containers.at(-1)!;
	}

	/**
	 * The compound path being written. Its sub-paths may sit in groups inside
	 * it, which shape it the same as the ones written directly in it.
	 */
	private compound(): Container | undefined {
		const outer = this.containers.findLast(({ kind }) => kind !== "group");
		return outer?.kind === "compound" ? outer : undefined;
	}

	/**
	 * Sets the transparency of the objects that follow. Illustrator writes it
	 * only when it changes from the last one written, the one written after a
	 * group included, so that one applies to the group and carries on too.
	 */
	/**
	 * Makes each child of a knockout group replace the ones below it. Opaque
	 * children cover what is below them anyway, so such a group is left alone.
	 */
	private knockOutChildren(group: AnyArtObject): void {
		if (group.type !== "group") return;
		const children = group.childIds
			.filter((id) => id !== group.clipPathId)
			.map((id) => this.doc.objects[id]);
		if (children.every((child) => child.opacity === 1)) return;
		for (const child of children.slice(1)) child.compositionMode = "knockout";
	}

	/**
	 * Whether anything inside the group has a blend mode of its own. Isolating
	 * a group without one changes nothing.
	 */
	private hasBlendedDescendant(group: Group): boolean {
		return group.childIds.some((id) => {
			const child = this.doc.objects[id];
			return (
				child.blendMode !== "normal" ||
				(child.type === "group" && this.hasBlendedDescendant(child))
			);
		});
	}

	private setTransparency(
		mode: number,
		opacity: number,
		isolated: number,
		knockout: number,
		applyToObject: boolean,
	): void {
		const blendMode = BLEND_MODES[mode] ?? "normal";
		const { last } = this;
		if (applyToObject && last.kind === "written" && last.takesTransparency) {
			last.object.opacity = opacity;
			last.object.blendMode = blendMode;
			if (knockout === 1) this.knockOutChildren(last.object);
			if (
				isolated === 1 &&
				last.object.type === "group" &&
				this.hasBlendedDescendant(last.object)
			) {
				last.object.isolated = true;
			}
		}
		this.state.opacity = opacity;
		this.state.blendMode = blendMode;
	}
}

function solidFill(color: RGBColor): FillAppearance {
	return fillAppearance({ type: "solid", color: { ...color } });
}

function fillAppearance(fill: FillColor): FillAppearance {
	return {
		uid: generateUid("app"),
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { fill } },
	};
}

/** The filters that draw the effects of a style other than its paints. */
function effectFiltersOf({
	rotation3d,
	dropShadows,
	pluginEffects,
}: Pick<AiStyle, "rotation3d" | "dropShadows" | "pluginEffects">): Filter[] {
	return [
		...(rotation3d ? [rotate3dFilter(rotation3d)] : []),
		...dropShadows.map(dropShadowFilter),
		...pluginEffects.flatMap((effect) => pluginEffectFilter(effect) ?? []),
	];
}

/** The filter that turns an object the way a 3D rotate effect does. */
function rotate3dFilter({
	x,
	y,
	z,
	perspective,
}: AiRotation3D): Rotate3DFilter {
	return {
		uid: generateUid("filter"),
		processor: "3d-rotate",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: { rotateX: x, rotateY: y, rotateZ: z, perspective },
		},
	};
}

/** The filter that casts the shadow a drop shadow effect does. */
function dropShadowFilter(shadow: AiDropShadow): DropShadowFilter {
	return {
		uid: generateUid("filter"),
		processor: "drop-shadow",
		opacity: 1,
		blendMode: BLEND_MODES[shadow.blendMode] ?? "normal",
		paramData: {
			version: "1",
			params: {
				offsetX: shadow.offsetX,
				offsetY: shadow.offsetY,
				blurRadius: shadow.blur,
				shadowColor: { ...shadow.color },
				shadowOpacity: shadow.opacity,
			},
		},
	};
}

/** The filter that moves an outline the way a path offset effect does. */
function pathOffsetFilter({
	distance,
	join,
	miterLimit,
}: AiPathOffset): PathOffsetFilter {
	return {
		uid: generateUid("filter"),
		processor: "path-offset",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: { offset: distance, joinType: join, miterLimit },
		},
	};
}

function shapeConversionFilter(
	params: ConvertToShapeFilter["paramData"]["params"],
): ConvertToShapeFilter {
	return {
		uid: generateUid("filter"),
		processor: "convert-to-shape",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params },
	};
}

/**
 * The corners and corner radii of the polygon a closed outline of straight
 * edges and round corners draws. Each curve is a round corner: its corner is
 * where the edges it joins meet, and an arc that turns by θ starts r·tan(θ/2)
 * from its corner. Undefined when the outline is not such a polygon or has
 * no round corner.
 */
function roundedPolygonOf(
	segments: PathSegment[],
): { corners: [number, number][]; radii: number[] } | undefined {
	if (segments.filter(({ isMoved }) => isMoved).length !== 1) return undefined;
	let from = segments[0].start;
	if (!from) return undefined;
	const parts: {
		from: Point;
		to: Point;
		out: Point;
		in: Point;
		isCurve: boolean;
	}[] = [];
	for (const { end, cp1, cp2 } of segments) {
		const isCurve = Math.hypot(cp1.x, cp1.y) + Math.hypot(cp2.x, cp2.y) > 0;
		const out = isCurve ? cp1 : { x: end.x - from.x, y: end.y - from.y };
		const into = isCurve ? { x: -cp2.x, y: -cp2.y } : out;
		if (isCurve || Math.hypot(out.x, out.y) > MIN_LENGTH) {
			parts.push({ from, to: end, out, in: into, isCurve });
		}
		from = end;
	}
	const corners: [number, number][] = [];
	const radii: number[] = [];
	for (const [i, part] of parts.entries()) {
		if (!part.isCurve) {
			if (!parts[(i + 1) % parts.length].isCurve) {
				corners.push([part.to.x, part.to.y]);
				radii.push(0);
			}
			continue;
		}
		const corner = roundCornerOf(part.from, part.out, part.to, part.in);
		if (!corner) return undefined;
		corners.push(corner.point);
		radii.push(corner.radius);
	}
	return corners.length >= 3 && radii.some((radius) => radius > 0)
		? { corners, radii }
		: undefined;
}

/**
 * The corner and radius of a circular arc from `start`, leaving along
 * `out`, to `end`, arriving along `into`, both as the curve's handles.
 * Undefined when the two edges do not meet in front of the curve at the
 * same distance from both ends, or the handles are not an arc's.
 */
function roundCornerOf(
	start: Point,
	out: Point,
	end: Point,
	into: Point,
): { point: [number, number]; radius: number } | undefined {
	const outLength = Math.hypot(out.x, out.y);
	const intoLength = Math.hypot(into.x, into.y);
	if (outLength === 0 || intoLength === 0) return undefined;
	const d0 = { x: out.x / outLength, y: out.y / outLength };
	const d1 = { x: into.x / intoLength, y: into.y / intoLength };
	const cross = d0.x * d1.y - d0.y * d1.x;
	if (Math.abs(cross) < 1e-9) return undefined;
	// start + a·d0 = end − b·d1
	const dx = end.x - start.x;
	const dy = end.y - start.y;
	const a = (dx * d1.y - dy * d1.x) / cross;
	const b = (d0.x * dy - d0.y * dx) / cross;
	if (a <= 0 || b <= 0 || Math.abs(a - b) > Math.max(MIN_LENGTH, a * 0.01)) {
		return undefined;
	}
	const turn = Math.acos(Math.min(1, Math.max(-1, d0.x * d1.x + d0.y * d1.y)));
	const radius = a / Math.tan(turn / 2);
	// An arc of radius r turning by θ has handles (4/3)·tan(θ/4)·r long.
	const handle = (4 / 3) * Math.tan(turn / 4) * radius;
	const isArc = [outLength, intoLength].every(
		(length) =>
			Math.abs(length - handle) <= Math.max(MIN_LENGTH, handle * 0.02),
	);
	return isArc
		? { point: [start.x + a * d0.x, start.y + a * d0.y], radius }
		: undefined;
}

/** The straight segments of a closed polygon through `points`. */
function polygonSegments(points: [number, number][]): PathSegment[] {
	return points.map((from, i) => ({
		...straightSegment(from, points[(i + 1) % points.length], i === 0),
		isClosed: i === points.length - 1,
	}));
}

/** One open straight sub-path from `from` to `to`. */
function lineSegment(
	from: [number, number],
	to: [number, number],
): PathSegment[] {
	return [straightSegment(from, to, true)];
}

function straightSegment(
	[fromX, fromY]: [number, number],
	[x, y]: [number, number],
	isMoved: boolean,
): PathSegment {
	const from = { x: fromX, y: fromY };
	const to = { x, y };
	return curveSegment(from, from, to, to, isMoved);
}

/**
 * The cubic segment from `from` to `to` through the control points `cp1` and
 * `cp2`, all in art space. A segment that starts a sub-path also keeps where
 * it starts.
 */
function curveSegment(
	from: Point,
	cp1: Point,
	cp2: Point,
	to: Point,
	isMoved: boolean,
): PathSegment {
	return {
		end: { x: to.x, y: to.y },
		cp1: { x: cp1.x - from.x, y: cp1.y - from.y },
		cp2: { x: cp2.x - to.x, y: cp2.y - to.y },
		isMoved,
		...(isMoved && { start: { x: from.x, y: from.y } }),
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
	};
}

/** The box around every anchor and handle of the segments. */
function boundsOf(segments: PathSegment[]): Bounds {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let from = { x: 0, y: 0 };
	for (const segment of segments) {
		from = segment.start ?? from;
		for (const point of [
			from,
			segment.end,
			{ x: from.x + segment.cp1.x, y: from.y + segment.cp1.y },
			{ x: segment.end.x + segment.cp2.x, y: segment.end.y + segment.cp2.y },
		]) {
			minX = Math.min(minX, point.x);
			minY = Math.min(minY, point.y);
			maxX = Math.max(maxX, point.x);
			maxY = Math.max(maxY, point.y);
		}
		from = segment.end;
	}
	return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function relative(offset: number, size: number): number {
	return size > 0 ? offset / size : 0.5;
}

/** The focal point a radial gradient's `Bh` gives, bounds-relative. */
function focalOf(
	highlight: number[] | undefined,
	[a, b, c, d, tx, ty]: number[],
	bounds: Bounds,
): Pick<RadialGradient, "focalX" | "focalY"> | undefined {
	const [, , angle, distance] = highlight ?? [];
	if (!distance) return undefined;
	// On the unit circle, with its angle measured clockwise.
	const x = distance * Math.cos((angle * Math.PI) / 180);
	const y = -distance * Math.sin((angle * Math.PI) / 180);
	return {
		focalX: relative(a * x + c * y + tx - bounds.minX, bounds.width),
		focalY: relative(b * x + d * y + ty - bounds.minY, bounds.height),
	};
}

/** A linear gradient through the middle of the bounds at `angle` degrees. */
function acrossBounds(
	angle: number,
	stops: LinearGradient["stops"],
): LinearGradient {
	const x = Math.cos((angle * Math.PI) / 180) / 2;
	const y = Math.sin((angle * Math.PI) / 180) / 2;
	return {
		type: "linear",
		x1: 0.5 - x,
		y1: 0.5 - y,
		x2: 0.5 + x,
		y2: 0.5 + y,
		stops,
	};
}

/** Moves an object that carries its own coordinates. Groups carry none. */
function translate(object: AnyArtObject, dx: number, dy: number): void {
	if (object.type === "path") {
		for (const segment of object.segments) {
			if (segment.start) {
				segment.start = { x: segment.start.x + dx, y: segment.start.y + dy };
			}
			segment.end = { x: segment.end.x + dx, y: segment.end.y + dy };
		}
	} else if (object.type === "image" || object.type === "text") {
		object.x += dx;
		object.y += dy;
		if (object.type === "image" && object.corners) {
			for (const corner of object.corners) {
				corner[0] += dx;
				corner[1] += dy;
			}
		}
	}
}

/**
 * The paths in `group` and the groups inside it that have no paint. A group
 * that holds a text is passed over: its unpainted path is the text's frame.
 */
/** The segments of every path `group` holds, at any depth, which a gradient of the group is laid over. */
function pathSegmentsIn(
	group: Group,
	objects: Document["objects"],
): PathSegment[] {
	const segments: PathSegment[] = [];
	const pending: AnyArtObject[] = [group];
	for (const object of pending) {
		if (object.type === "group") {
			pending.push(...object.childIds.flatMap((id) => objects[id] ?? []));
		} else if (object.type === "path") segments.push(...object.segments);
	}
	return segments;
}

function unpaintedPathsIn(group: Group, objects: Document["objects"]): Path[] {
	const paths: Path[] = [];
	const pending = [group];
	for (const container of pending) {
		const children = container.childIds.map((id) => objects[id]);
		if (children.some((child) => child?.type === "text")) continue;
		for (const child of children) {
			if (child?.type === "group") pending.push(child);
			else if (child?.type === "path" && !child.filters?.length) {
				paths.push(child);
			}
		}
	}
	return paths;
}

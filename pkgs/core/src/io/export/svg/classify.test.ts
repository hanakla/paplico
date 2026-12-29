import { describe, expect, it } from "vitest";
import { createCustomElement } from "../../../document/factory";
import type {
	AnyArtObject,
	BrushSettings,
	Document,
	FillAppearance,
	Filter,
	Group,
	Path,
	Scene3DElement,
	StrokeAppearance,
	TextElement,
	TextStyle,
} from "../../../schema";
import { rectPath } from "../../../testUtils/svgFixtures";
import {
	type ClassifyOptions,
	classifyElement,
	planLayerItems,
} from "./classify";

// --- Test fixtures ---

let uidCounter = 0;

const basePath = (partial: Partial<Path> = {}): Path => ({
	type: "path",
	id: `path-${uidCounter++}`,
	opacity: 1,
	blendMode: "normal",
	transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
	segments: [],
	...partial,
});

const appearance = (processor: string, params: object = {}): Filter => ({
	uid: `app-${uidCounter++}`,
	processor,
	opacity: 1,
	blendMode: "normal",
	paramData: { version: "1", params },
});

const solidFill = (): FillAppearance =>
	appearance("fill", {
		fill: { type: "solid", color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } },
	}) as FillAppearance;

const geometricBrush = (
	partial: Partial<BrushSettings> = {},
): BrushSettings => ({
	version: 2,
	engine: "geometric",
	strokeOpacity: 1,
	paintMode: "buildup",
	properties: { size: { base: 4 } },
	randomSeed: 0,
	...partial,
});

const solidStroke = (brushSettings?: BrushSettings): StrokeAppearance =>
	appearance("stroke", {
		strokeColor: {
			type: "solid",
			color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
		},
		brushSettings,
	}) as StrokeAppearance;

const textStyle = (partial: Partial<TextStyle> = {}): TextStyle => ({
	fontFamily: "Test",
	fontSource: { loaderId: "google", fontId: "Test" },
	fontSize: 16,
	fontWeight: 400,
	fill: { type: "solid", color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } },
	underline: false,
	strikethrough: false,
	letterSpacing: 0,
	baselineShift: 0,
	...partial,
});

const textElement = (partial: Partial<TextElement> = {}): TextElement => ({
	type: "text",
	id: `text-${uidCounter++}`,
	opacity: 1,
	blendMode: "normal",
	transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
	x: 0,
	y: 0,
	content: { paragraphs: [] },
	defaultStyle: textStyle(),
	layout: {
		writingMode: "horizontal-tb",
		boxWidth: "auto",
		boxHeight: "auto",
		overflow: "visible",
		wordWrap: true,
	},
	...partial,
});

const makeOptions = (elements: AnyArtObject[]): ClassifyOptions => {
	const document = {
		objects: Object.fromEntries(elements.map((el) => [el.id, el])),
	} as unknown as Document;
	return {
		document,
		textAxisPathIds: new Set<string>(),
		filterKind: (filter) => {
			if (["zigzag", "path-offset", "pucker-bloat"].includes(filter.processor))
				return "geometry";
			if (
				["blur", "drop-shadow", "hk:posterization"].includes(filter.processor)
			)
				return "raster";
			return null;
		},
		filterReplacesElementRender: (filter) => filter.processor === "extrude3d",
		filterNeedsBackdrop: () => false,
	};
};

// --- Tests ---

describe("classifyElement", () => {
	it("should skip invisible, transparent, and guide elements", () => {
		const opts = makeOptions([]);
		expect(classifyElement(basePath({ visible: false }), opts)).toBe("skip");
		expect(classifyElement(basePath({ opacity: 0 }), opts)).toBe("skip");
		expect(classifyElement(basePath({ isGuide: true }), opts)).toBe("skip");
	});

	it("should classify a plain solid-fill path as pure", () => {
		const el = basePath({ filters: [solidFill()] });
		expect(classifyElement(el, makeOptions([el]))).toBe("pure");
	});

	it("should classify geometric solid strokes as pure and dab strokes as raster", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(
				basePath({ filters: [solidStroke(geometricBrush())] }),
				opts,
			),
		).toBe("pure");
		expect(classifyElement(basePath({ filters: [solidStroke()] }), opts)).toBe(
			"pure",
		);
		expect(
			classifyElement(
				basePath({
					filters: [solidStroke(geometricBrush({ engine: "dab" }))],
				}),
				opts,
			),
		).toBe("raster");
	});

	it("should bake a stroke with a width profile into its outline", () => {
		const opts = makeOptions([]);
		const strokeWidths = [{ t: 0.5, side1: 2, side2: 0.5 }];
		expect(
			classifyElement(
				basePath({ filters: [solidStroke()], strokeWidths }),
				opts,
			),
		).toBe("bake");
		// The outline is transformed point by point, so any transform keeps it.
		expect(
			classifyElement(
				basePath({
					filters: [solidStroke()],
					strokeWidths,
					transform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 },
				}),
				opts,
			),
		).toBe("bake");
		// Without a stroke the profile paints nothing.
		expect(classifyElement(basePath({ strokeWidths }), opts)).toBe("pure");
	});

	it("should bake pressure-sized geometric strokes into their outline", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(
				basePath({
					filters: [
						solidStroke(
							geometricBrush({
								properties: {
									size: {
										base: 4,
										curves: [
											{
												input: "pressure",
												points: [
													[0, -0.5],
													[1, 0],
												],
											},
										],
									},
								},
							}),
						),
					],
				}),
				opts,
			),
		).toBe("bake");
	});

	it("should rasterize raster filters, backdrop filters, and render-replacing filters", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(basePath({ filters: [appearance("blur")] }), opts),
		).toBe("raster");
		expect(
			classifyElement(
				basePath({ filters: [{ ...solidFill(), applyToBackdrop: true }] }),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(basePath({ filters: [appearance("extrude3d")] }), opts),
		).toBe("raster");
	});

	it("should keep native SVG filter primitives vector and rasterize mixed chains", () => {
		const svgBlur = appearance("svg:gaussian-blur", {
			in: "previous",
			stdDeviationX: 2,
			stdDeviationY: 2,
		});
		const opts = makeOptions([]);
		expect(
			classifyElement(basePath({ filters: [solidFill(), svgBlur] }), opts),
		).toBe("pure");
		expect(
			classifyElement(
				basePath({ filters: [solidFill(), svgBlur, appearance("blur")] }),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(
				basePath({ filters: [{ ...svgBlur, applyToBackdrop: true }] }),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(
				basePath({ filters: [{ ...svgBlur, blendMode: "multiply" }] }),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(
				basePath({
					filters: [{ ...svgBlur, subFilters: [appearance("blur")] }],
				}),
				opts,
			),
		).toBe("raster");

		const text = textElement({ filters: [appearance("svg:flood", {})] });
		expect(classifyElement(text, makeOptions([text]))).toBe("bake");
	});

	it("should ignore disabled filters", () => {
		const el = basePath({
			filters: [{ ...appearance("blur"), enabled: false }, solidFill()],
		});
		expect(classifyElement(el, makeOptions([el]))).toBe("pure");
	});

	it("should mark geometry filters, corner radii, text and compound paths as bake", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(
				basePath({ filters: [appearance("zigzag"), solidFill()] }),
				opts,
			),
		).toBe("bake");
		expect(
			classifyElement(
				basePath({
					segments: [
						{
							cp1: { x: 0, y: 0 },
							cp2: { x: 0, y: 0 },
							end: { x: 0, y: 0 },
							startTiltX: 0,
							startTiltY: 0,
							endTiltX: 0,
							endTiltY: 0,
							startDeltaTime: 0,
							endDeltaTime: 0,
							isMoved: true,
							cornerRadius: 4,
						},
					],
				}),
				opts,
			),
		).toBe("bake");
		expect(classifyElement(textElement(), opts)).toBe("bake");
		expect(
			classifyElement(
				{ ...basePath(), type: "compound-path", sources: [] } as AnyArtObject,
				opts,
			),
		).toBe("bake");
	});

	it("should rasterize free/mesh gradient fills and non-solid strokes", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(
				basePath({
					filters: [
						appearance("fill", {
							fill: {
								type: "free",
								stops: [
									{
										id: "s1",
										x: 0.5,
										y: 0.5,
										color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
									},
								],
							},
						}),
					],
				}),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(
				basePath({
					filters: [
						appearance("stroke", {
							strokeColor: {
								type: "stroke-gradient",
								gradient: {
									type: "linear",
									x1: 0,
									y1: 0,
									x2: 1,
									y2: 0,
									stops: [],
								},
								mode: "within",
							},
						}),
					],
				}),
				opts,
			),
		).toBe("raster");
	});

	it("should keep pattern fills pure", () => {
		const el = basePath({
			filters: [
				appearance("fill", {
					fill: {
						type: "pattern",
						defId: "def-1",
						scaleX: 1,
						scaleY: 1,
						rotation: 0,
						offsetX: 0,
						offsetY: 0,
					},
				}),
			],
		});
		expect(classifyElement(el, makeOptions([el]))).toBe("pure");
	});

	it("should rasterize alpha-lock", () => {
		const opts = makeOptions([]);
		expect(
			classifyElement(basePath({ compositionMode: "alpha-lock" }), opts),
		).toBe("raster");
	});

	it("should rasterize a custom element unless it is left out of exports", () => {
		const element = createCustomElement({
			customType: "example/chart",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			data: {},
		});

		expect(classifyElement(element, makeOptions([]))).toBe("raster");
		expect(
			classifyElement({ ...element, excludeFromExport: true }, makeOptions([])),
		).toBe("skip");
	});

	it("should skip scene3d unless includeInExport is set", () => {
		const opts = makeOptions([]);
		const ref: Scene3DElement = {
			type: "scene3d",
			id: `ref-${uidCounter++}`,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			sceneId: "scene",
			camera: {} as Scene3DElement["camera"],
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			displayMode: "flat",
		};
		expect(classifyElement(ref, opts)).toBe("skip");
		expect(classifyElement({ ...ref, includeInExport: true }, opts)).toBe(
			"raster",
		);
	});

	it("should rasterize groups with group appearances or non-path clip sources", () => {
		const image: AnyArtObject = {
			type: "image",
			id: `image-${uidCounter++}`,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			resourceUid: "f",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
		};
		const clipPath = basePath();
		const group = (partial: Partial<Group>): Group => ({
			type: "group",
			id: `group-${uidCounter++}`,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			childIds: [],
			...partial,
		});

		const plainGroup = group({});
		expect(classifyElement(plainGroup, makeOptions([plainGroup]))).toBe("pure");

		const svgFilterGroup = group({
			filters: [appearance("svg:offset", { in: "previous", dx: 1, dy: 1 })],
		});
		expect(classifyElement(svgFilterGroup, makeOptions([svgFilterGroup]))).toBe(
			"pure",
		);
		const svgFilterImage = { ...image, filters: [appearance("svg:flood", {})] };
		expect(classifyElement(svgFilterImage, makeOptions([svgFilterImage]))).toBe(
			"pure",
		);

		const appearanceGroup = group({ filters: [solidFill()] });
		expect(
			classifyElement(appearanceGroup, makeOptions([appearanceGroup])),
		).toBe("raster");

		const pathClipGroup = group({ clipPathId: clipPath.id });
		expect(
			classifyElement(pathClipGroup, makeOptions([pathClipGroup, clipPath])),
		).toBe("pure");

		const imageClipGroup = group({ clipPathId: image.id });
		expect(
			classifyElement(imageClipGroup, makeOptions([imageClipGroup, image])),
		).toBe("raster");

		const externalImage = {
			...image,
			id: "img-ext",
			resourceUid: "ext-res",
		};
		const optsWithExternal = makeOptions([externalImage]);
		optsWithExternal.document.resources = {
			"ext-res": {
				uid: "ext-res",
				type: "external",
				name: "video.mp4",
				providerId: "polka:video",
				data: null,
			},
		};
		expect(classifyElement(externalImage, optsWithExternal)).toBe("raster");

		const nestedPatternGroup = group({
			id: "pat-group",
			childIds: [externalImage.id],
		});
		const directPatternPath = basePath({
			filters: [
				appearance("fill", {
					fill: {
						type: "pattern",
						defId: "def-nested-ext",
						scaleX: 1,
						scaleY: 1,
						rotation: 0,
						offsetX: 0,
						offsetY: 0,
					},
				}),
			],
		});
		const presetPatternPath = basePath({
			filters: [
				{
					type: "preset",
					uid: "ref-1",
					presetUid: "ap-ext-pat",
					enabled: true,
				},
			],
		});
		const patternOpts = makeOptions([
			externalImage,
			nestedPatternGroup,
			directPatternPath,
			presetPatternPath,
		]);
		patternOpts.document.resources = optsWithExternal.document.resources;
		patternOpts.document.defs = {
			"def-nested-ext": {
				id: "def-nested-ext",
				kind: "pattern",
				name: "Ext Tile",
				tile: { width: 20, height: 20 },
				rootElementIds: [nestedPatternGroup.id],
			},
		};
		patternOpts.document.appearancePresets = [
			{
				uid: "ap-ext-pat",
				name: "Ext Pat Preset",
				filters: directPatternPath.filters as Filter[],
			},
		];
		expect(classifyElement(directPatternPath, patternOpts)).toBe("raster");
		expect(classifyElement(presetPatternPath, patternOpts)).toBe("raster");
	});

	it("should rasterize a clip group whose clip path stroke has no SVG form", () => {
		const clipGroupWith = (stroke: StrokeAppearance) => {
			const clipPath = basePath({ filters: [solidFill(), stroke] });
			const group: Group = {
				type: "group",
				id: `group-${uidCounter++}`,
				opacity: 1,
				blendMode: "normal",
				transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
				childIds: [clipPath.id],
				clipPathId: clipPath.id,
			};
			return classifyElement(group, makeOptions([group, clipPath]));
		};

		expect(clipGroupWith(solidStroke(geometricBrush()))).toBe("pure");
		expect(clipGroupWith(solidStroke(geometricBrush({ engine: "dab" })))).toBe(
			"raster",
		);
	});

	it("should ignore invisible appearances instead of rasterizing", () => {
		// A transparent dab stroke beside a clean gradient fill must not drag
		// the element into rasterization.
		const invisibleDabStroke = appearance("stroke", {
			strokeColor: {
				type: "solid",
				color: { type: "rgb", r: 0, g: 0, b: 0, a: 0 },
			},
			brushSettings: geometricBrush({ engine: "dab" }),
		});
		const gradientFill = appearance("fill", {
			fill: {
				type: "linear",
				x1: 0,
				y1: 0,
				x2: 1,
				y2: 0,
				stops: [
					{
						offset: 0,
						color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						midpoint: 0.5,
					},
					{
						offset: 1,
						color: { type: "rgb", r: 1, g: 1, b: 1, a: 1 },
						midpoint: 0.5,
					},
				],
			},
		});
		const el = basePath({ filters: [gradientFill, invisibleDabStroke] });
		expect(classifyElement(el, makeOptions([el]))).toBe("pure");

		// A zero-width dab stroke is equally invisible.
		const zeroWidthDab = appearance("stroke", {
			strokeColor: {
				type: "solid",
				color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
			},
			brushSettings: geometricBrush({
				engine: "dab",
				properties: { size: { base: 0 } },
			}),
		});
		const el2 = basePath({ filters: [gradientFill, zeroWidthDab] });
		expect(classifyElement(el2, makeOptions([el2]))).toBe("pure");

		// A fully transparent free-gradient fill must not force raster either.
		const invisibleFreeFill = appearance("fill", {
			fill: { type: "free", stops: [] },
		});
		const el3 = basePath({ filters: [invisibleFreeFill, solidFill()] });
		expect(classifyElement(el3, makeOptions([el3]))).toBe("pure");
	});

	it("should rasterize text carrying visible fill/stroke appearances", () => {
		// The renderer composites element-level appearances onto glyph paint;
		// the outline exporter only reads run styles.
		const el = textElement({ filters: [solidFill()] });
		expect(classifyElement(el, makeOptions([el]))).toBe("raster");

		// A content-only appearance list stays vectorizable.
		const contentOnly = textElement({
			filters: [appearance("content")],
		});
		expect(classifyElement(contentOnly, makeOptions([contentOnly]))).toBe(
			"bake",
		);
	});

	it("should rasterize stroked elements under non-uniform or skewed transforms", () => {
		const opts = makeOptions([]);
		const stroked = (transform: Path["transform"]) =>
			basePath({ filters: [solidStroke(geometricBrush())], transform });

		expect(
			classifyElement(
				stroked({ x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 }),
				opts,
			),
		).toBe("raster");
		expect(
			classifyElement(
				stroked({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, skewX: 0.4 }),
				opts,
			),
		).toBe("raster");
		// Uniform scale (and rotation) keeps a representable constant width.
		expect(
			classifyElement(
				stroked({ x: 0, y: 0, rotation: 0.5, scaleX: 2, scaleY: 2 }),
				opts,
			),
		).toBe("pure");
		// A non-uniform ANCESTOR scale is just as unrepresentable.
		expect(
			classifyElement(
				stroked({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }),
				opts,
				{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 3 },
			),
		).toBe("raster");
	});

	it("should skip axis paths and rasterize text whose axis carries appearances", () => {
		// The renderer never paints an axis path in its own z-slot.
		const axisPath = basePath({ filters: [solidStroke(geometricBrush())] });
		const boundText = textElement({
			axisBinding: {
				mode: "onPath",
				pathObjectId: axisPath.id,
				startOffset: 0,
				alignment: "left",
				offsetDistance: 0,
				orientation: "rotate",
			},
		});
		const opts = makeOptions([axisPath, boundText]);
		(opts.textAxisPathIds as Set<string>).add(axisPath.id);

		expect(classifyElement(axisPath, opts)).toBe("skip");
		// The axis path's stroke appearance renders as an underlay of the bound
		// text; the serializer cannot reproduce that, so the text rasterizes.
		expect(classifyElement(boundText, opts)).toBe("raster");

		// Without axis appearances, on-path text stays vectorizable.
		const bareAxis = basePath({});
		const bareBound = textElement({
			axisBinding: {
				mode: "onPath",
				pathObjectId: bareAxis.id,
				startOffset: 0,
				alignment: "left",
				offsetDistance: 0,
				orientation: "rotate",
			},
		});
		const opts2 = makeOptions([bareAxis, bareBound]);
		(opts2.textAxisPathIds as Set<string>).add(bareAxis.id);
		expect(classifyElement(bareBound, opts2)).toBe("bake");
	});

	it("should terminate on cyclic mask references", () => {
		const a = basePath({ filters: [solidFill()] });
		const b = basePath({ filters: [solidFill()] });
		a.mask = { elementIds: [b.id] };
		b.mask = { elementIds: [a.id] };
		// Broken data — the classification just has to return, not recurse forever.
		expect(classifyElement(a, makeOptions([a, b]))).toBe("pure");
	});

	it("should rasterize text whose runs use non-vectorizable paint", () => {
		const opts = makeOptions([]);
		const gradientStrokeText = textElement({
			defaultStyle: textStyle({
				stroke: {
					type: "stroke-gradient",
					gradient: { type: "linear", x1: 0, y1: 0, x2: 1, y2: 0, stops: [] },
					mode: "within",
				},
			}),
		});
		expect(classifyElement(gradientStrokeText, opts)).toBe("raster");
	});

	it("should vectorize paths whose fills and strokes blend on their own", () => {
		const el = basePath({
			filters: [solidFill(), { ...solidStroke(), blendMode: "multiply" }],
		});
		expect(classifyElement(el, makeOptions([el]))).toBe("bake");
	});

	it("should vectorize paths whose fills carry geometry or svg sub-filters", () => {
		const el = basePath({
			filters: [
				{
					...solidFill(),
					subFilters: [appearance("zigzag"), appearance("svg:flood", {})],
				},
			],
		});
		expect(classifyElement(el, makeOptions([el]))).toBe("bake");
	});

	it("should rasterize paths whose fills carry raster sub-filters", () => {
		const el = basePath({
			filters: [{ ...solidFill(), subFilters: [appearance("blur")] }],
		});
		expect(classifyElement(el, makeOptions([el]))).toBe("raster");
	});

	it("should classify knockout groups as pure unless non-isolated with blended descendants", () => {
		const group = (partial: Partial<Group>): Group => ({
			type: "group",
			id: `group-${uidCounter++}`,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			childIds: [],
			...partial,
		});
		const plainChild = basePath({ id: "c-plain", filters: [solidFill()] });
		const blendedChild = basePath({
			id: "c-blend",
			blendMode: "multiply",
			filters: [solidFill()],
		});
		const plainGroup = group({
			id: "g-ko-plain",
			compositionMode: "knockout",
			childIds: [plainChild.id],
		});
		expect(
			classifyElement(plainGroup, makeOptions([plainGroup, plainChild])),
		).toBe("pure");

		const nonIsolatedBlended = group({
			id: "g-ko-noniso-blend",
			compositionMode: "knockout",
			childIds: [blendedChild.id],
		});
		expect(
			classifyElement(
				nonIsolatedBlended,
				makeOptions([nonIsolatedBlended, blendedChild]),
			),
		).toBe("raster");

		const isolatedBlended = group({
			id: "g-ko-iso-blend",
			compositionMode: "knockout",
			isolated: true,
			childIds: [blendedChild.id],
		});
		expect(
			classifyElement(
				isolatedBlended,
				makeOptions([isolatedBlended, blendedChild]),
			),
		).toBe("pure");
	});

	it("should rasterize texts whose fills blend on their own", () => {
		const text = textElement({
			filters: [{ ...solidFill(), blendMode: "multiply" }],
		});
		expect(classifyElement(text, makeOptions([text]))).toBe("raster");
	});

	it("should rasterize owners whose mask content needs rasterization", () => {
		const maskContent = basePath({ filters: [appearance("blur")] });
		const owner = basePath({
			filters: [solidFill()],
			mask: { elementIds: [maskContent.id] },
		});
		expect(classifyElement(owner, makeOptions([owner, maskContent]))).toBe(
			"raster",
		);

		const vectorMask = basePath({ filters: [solidFill()] });
		const vectorOwner = basePath({
			filters: [solidFill()],
			mask: { elementIds: [vectorMask.id] },
		});
		expect(
			classifyElement(vectorOwner, makeOptions([vectorOwner, vectorMask])),
		).toBe("pure");
	});

	it("should rasterize pattern fills whose def tile contains raster content", () => {
		const tileRaster = basePath({ filters: [appearance("blur")] });
		const el = basePath({
			filters: [
				appearance("fill", {
					fill: {
						type: "pattern",
						defId: "def-1",
						scaleX: 1,
						scaleY: 1,
						rotation: 0,
						offsetX: 0,
						offsetY: 0,
					},
				}),
			],
		});
		const opts = makeOptions([el, tileRaster]);
		(opts.document as { defs?: Document["defs"] }).defs = {
			"def-1": {
				id: "def-1",
				kind: "pattern",
				rootElementIds: [tileRaster.id],
				tile: { width: 10, height: 10 },
			},
		};
		expect(classifyElement(el, opts)).toBe("raster");
	});
});

describe("planLayerItems", () => {
	it("should merge consecutive normal-blend raster elements into one run", () => {
		const vector = basePath({ filters: [solidFill()] });
		const rasterA = basePath({ filters: [appearance("blur")] });
		const rasterB = basePath({ filters: [appearance("blur")] });
		const opts = makeOptions([vector, rasterA, rasterB]);

		const items = planLayerItems([rasterA.id, rasterB.id, vector.id], opts);
		expect(items).toEqual([
			{ kind: "raster", elementIds: [rasterA.id, rasterB.id] },
			{ kind: "vector", elementId: vector.id, class: "pure" },
		]);
	});

	it("should isolate non-normal-blend raster elements as singleton runs", () => {
		const rasterA = basePath({ filters: [appearance("blur")] });
		const multiply = basePath({
			filters: [appearance("blur")],
			blendMode: "multiply",
		});
		const rasterB = basePath({ filters: [appearance("blur")] });
		const opts = makeOptions([rasterA, multiply, rasterB]);

		const items = planLayerItems([rasterA.id, multiply.id, rasterB.id], opts);
		expect(items).toEqual([
			{ kind: "raster", elementIds: [rasterA.id] },
			{ kind: "raster", elementIds: [multiply.id], blendMode: "multiply" },
			{ kind: "raster", elementIds: [rasterB.id] },
		]);
	});

	it("should list overlapping items below a backdrop-dependent element as its backdrop", () => {
		const vector = basePath({ filters: [solidFill()] });
		const raster = basePath({ filters: [appearance("blur")] });
		const locked = basePath({ compositionMode: "alpha-lock" });
		const above = basePath({ filters: [solidFill()] });
		const opts = makeOptions([vector, raster, locked, above]);

		const items = planLayerItems(
			[vector.id, raster.id, locked.id, above.id],
			opts,
		);
		expect(items).toEqual([
			{ kind: "vector", elementId: vector.id, class: "pure" },
			{ kind: "raster", elementIds: [raster.id] },
			{
				kind: "raster",
				elementIds: [locked.id],
				backdropIds: [vector.id, raster.id],
			},
			{ kind: "vector", elementId: above.id, class: "pure" },
		]);
	});

	it("should keep non-overlapping items out of the backdrop", () => {
		const farBlend = basePath({
			filters: [solidFill()],
			blendMode: "multiply",
			transform: { x: 500, y: 500, rotation: 0, scaleX: 1, scaleY: 1 },
		});
		const underLock = basePath({ filters: [solidFill()] });
		const locked = basePath({ compositionMode: "alpha-lock" });
		const opts = makeOptions([farBlend, underLock, locked]);

		const items = planLayerItems([farBlend.id, underLock.id, locked.id], opts);
		expect(items).toEqual([
			{ kind: "vector", elementId: farBlend.id, class: "pure" },
			{ kind: "vector", elementId: underLock.id, class: "pure" },
			{
				kind: "raster",
				elementIds: [locked.id],
				backdropIds: [underLock.id],
			},
		]);
	});

	it("should composite a blended backdrop run normally when it has a backdrop", () => {
		// The chunk already holds the blend over the backdrop; a chunk-level
		// blend would blend that backdrop a second time.
		const underLock = basePath({ filters: [solidFill()] });
		const locked = basePath({
			compositionMode: "alpha-lock",
			blendMode: "overlay",
		});
		const opts = makeOptions([underLock, locked]);

		expect(planLayerItems([underLock.id, locked.id], opts)).toEqual([
			{ kind: "vector", elementId: underLock.id, class: "pure" },
			{
				kind: "raster",
				elementIds: [locked.id],
				backdropIds: [underLock.id],
			},
		]);
	});

	it("should leave items that miss the backdrop-dependent element out of its backdrop", () => {
		const under = rectPath("el-under", { x: 0, y: 0 }, 100, 100, [solidFill()]);
		const above = rectPath("el-above", { x: 80, y: 0 }, 100, 100, [
			solidFill(),
		]);
		const far = rectPath("el-far", { x: 500, y: 500 }, 20, 20, [solidFill()]);
		const locked: Path = {
			...rectPath("el-locked", { x: -30, y: 0 }, 40, 40, [solidFill()]),
			compositionMode: "alpha-lock",
		};
		const opts = makeOptions([under, above, far, locked]);

		expect(
			planLayerItems([under.id, above.id, far.id, locked.id], opts),
		).toEqual([
			{ kind: "vector", elementId: under.id, class: "pure" },
			{ kind: "vector", elementId: above.id, class: "pure" },
			{ kind: "vector", elementId: far.id, class: "pure" },
			{ kind: "raster", elementIds: [locked.id], backdropIds: [under.id] },
		]);
	});

	it("should swallow overlapping items below an element with a backdrop filter", () => {
		// A backdrop filter may erase its backdrop, which an image laid over
		// the vector backdrop cannot undo.
		const vector = basePath({ filters: [solidFill()] });
		const glass = basePath({
			filters: [{ ...appearance("blur"), applyToBackdrop: true }],
		});
		const above = basePath({ filters: [solidFill()] });
		const opts = makeOptions([vector, glass, above]);

		expect(planLayerItems([vector.id, glass.id, above.id], opts)).toEqual([
			{ kind: "raster", elementIds: [vector.id, glass.id] },
			{ kind: "vector", elementId: above.id, class: "pure" },
		]);
	});

	it("should swallow items stacked over swallowed content even outside a backdrop filter", () => {
		// `above` misses the glass element but covers `under`; kept below the
		// run, the chunk holding `under` would paint over it.
		const under = rectPath("el-under", { x: 0, y: 0 }, 100, 100, [solidFill()]);
		const above = rectPath("el-above", { x: 80, y: 0 }, 100, 100, [
			solidFill(),
		]);
		const far = rectPath("el-far", { x: 500, y: 500 }, 20, 20, [solidFill()]);
		const glass = rectPath("el-glass", { x: -30, y: 0 }, 40, 40, [
			{ ...appearance("blur"), applyToBackdrop: true },
		]);
		const opts = makeOptions([under, above, far, glass]);

		expect(
			planLayerItems([under.id, above.id, far.id, glass.id], opts),
		).toEqual([
			{ kind: "vector", elementId: far.id, class: "pure" },
			{ kind: "raster", elementIds: [under.id, above.id, glass.id] },
		]);
	});

	it("should skip missing and skipped elements", () => {
		const hidden = basePath({ visible: false });
		const vector = basePath({ filters: [solidFill()] });
		const opts = makeOptions([hidden, vector]);
		expect(planLayerItems(["missing-id", hidden.id, vector.id], opts)).toEqual([
			{ kind: "vector", elementId: vector.id, class: "pure" },
		]);
	});

	it("should not absorb elements above into a blended backdrop run", () => {
		const locked = basePath({
			compositionMode: "alpha-lock",
			blendMode: "multiply",
		});
		const rasterAbove = basePath({ filters: [appearance("blur")] });
		const opts = makeOptions([locked, rasterAbove]);
		expect(planLayerItems([locked.id, rasterAbove.id], opts)).toEqual([
			{ kind: "raster", elementIds: [locked.id], blendMode: "multiply" },
			{ kind: "raster", elementIds: [rasterAbove.id] },
		]);
	});
});

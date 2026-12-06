import type { CmykToRgbConverter } from "@paplico/core/color";
import type {
	Document,
	Group,
	ImageObject,
	MeshArtObject,
	MeshGradient,
	Path,
	PatternFill,
	RepeatObject,
	TextElement,
} from "@paplico/core/schema";
import { describe, expect, it } from "vitest";
import { AiArtParser } from "./artParser";
import { toRgba } from "./color";

const LAYER_START = "1 1 1 1 0 0 1 0 79 128 255 0 50 0 Lb\n(Layer 1) Ln";

/** A linear and a radial gradient, each from red to half-transparent blue. */
/**
 * An art style with no stroke and two fills: red at 30% in multiply, in front
 * of blue.
 */
/**
 * An art style for text: a red fill over a white fill whose outline a path
 * offset moves out by 2, both over the characters.
 */
/** An art style that draws its object's own paint and casts a gray shadow. */
const SHADOWED_STYLE_SETUP = `
	%AI9_BeginArtStyles
	/KnownStyle :
	(Shadowed) /Name ,
	/ActiveStyle :
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Adobe Drop Shadow) 1 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	0.2 0.2 0.2 Xa
	/Def ;
	(sclr) ,
	0 /Int (csrc) ,
	0.8 /Real (opac) ,
	1 /Int (blnd) ,
	0 /Real (vert) ,
	0 /Real (horz) ,
	8 /Real (blur) ,
	; /Dict ;
	/Part ,
	/CompoundFilter :
	(Stack Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Conduit Filter) 0 0 /Filter ,
	1 /Visible ,
	;
	/Part ,
	;
	/Part ,
	;
	/Execution ;
	/Def ;
	%AI9_EndArtStyles
`;

/** An art style that draws only its object's own contents. */
const PLAIN_STYLE_SETUP = `
	%AI9_BeginArtStyles
	/KnownStyle :
	(Plain) /Name ,
	/ActiveStyle :
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Conduit Filter) 0 0 /Filter ,
	1 /Visible ,
	;
	/Part ,
	;
	/Execution ;
	/Def ;
	%AI9_EndArtStyles
`;

/** A style that turns its fill into a box behind the characters. */
const BOXED_STYLE_SETUP = `
	%AI9_BeginArtStyles
	/KnownStyle :
	(Boxed) /Name ,
	/ActiveStyle :
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/CompoundFilter :
	(Stack Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Conduit Filter) 0 0 /Filter ,
	1 /Visible ,
	;
	/Part ,
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Adobe Shape Effects) 1 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	1 /Int (Shape) ,
	; /Dict ;
	/Part ,
	/BasicFilter :
	(Fill Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	0 1 0 Xa
	/Def ;
	(FillStyle) ,
	; /Dict ;
	/Part ,
	;
	/Part ,
	;
	/Part ,
	;
	/Execution ;
	/Def ;
	%AI9_EndArtStyles
`;

const OUTLINED_STYLE_SETUP = `
	%AI9_BeginArtStyles
	/KnownStyle :
	(Outlined) /Name ,
	/ActiveStyle :
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/CompoundFilter :
	(Stack Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Fill Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	1 0 0 Xa
	/Def ;
	(FillStyle) ,
	; /Dict ;
	/Part ,
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Adobe Offset Path) 1 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	2 /Real (ofst) ,
	0 /Int (jntp) ,
	4 /Real (mlim) ,
	; /Dict ;
	/Part ,
	/BasicFilter :
	(Fill Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	1 1 1 Xa
	/Def ;
	(FillStyle) ,
	; /Dict ;
	/Part ,
	;
	/Part ,
	/BasicFilter :
	(Conduit Filter) 0 0 /Filter ,
	1 /Visible ,
	;
	/Part ,
	;
	/Part ,
	/BasicFilter :
	(Blend Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/BlendStyle : 0 1 0 0 0 Xy
	/Def ;
	(BlendStyle) ,
	; /Dict ;
	/Part ,
	;
	/Execution ;
	/Def ;
	%AI9_EndArtStyles
`;

const LAYERED_STYLE_SETUP = `
	%AI9_BeginArtStyles
	/KnownStyle :
	(Layered) /Name ,
	/ActiveStyle :
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/CompoundFilter :
	(Stack Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Stroke Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/StrokeStyle : 0 1 0 0 0 Xy
	0 J 0 j 1 w 10 M []0 d
	/Def ;
	(StrokeStyle) ,
	; /Dict ;
	/Part ,
	/CompoundFilter :
	(Chain Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/BasicFilter :
	(Fill Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	1 0 0 Xa
	0 1 0 0 0 Xy
	/Def ;
	(FillStyle) ,
	; /Dict ;
	/Part ,
	/BasicFilter :
	(Blend Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/BlendStyle : 1 0.3 0 0 0 Xy
	/Def ;
	(BlendStyle) ,
	; /Dict ;
	/Part ,
	;
	/Part ,
	/BasicFilter :
	(Fill Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/FillStyle : 0 O
	0 0 1 Xa
	0 1 0 0 0 Xy
	/Def ;
	(FillStyle) ,
	; /Dict ;
	/Part ,
	;
	/Part ,
	/BasicFilter :
	(Blend Style Filter) 0 0 /Filter ,
	1 /Visible ,
	/Dictionary : /NotRecorded ,
	/BlendStyle : 0 0.5 0 0 0 Xy
	/Def ;
	(BlendStyle) ,
	; /Dict ;
	/Part ,
	;
	/Execution ;
	/Def ;
	%AI9_EndArtStyles
`;

const GRADIENT_SETUP = ["Sunset", "Glow"]
	.map(
		(name, kind) => `
		%AI5_BeginGradient: (${name})
		(${name}) ${kind} 2 Bd
		[
		0 0 1 1 0.5 6 50 100 %_BS
		%_0 0 1 1 50 100 Bs
		1 0 0 1 1 6 50 0 %_BS
		%_1 0 0 1 50 0 Bs
		BD
		%AI5_EndGradient
	`,
	)
	.join("\n");

describe("AiArtParser", () => {
	it("should read layers with their name, visibility and lock", async () => {
		const doc = await parse(`
			%AI5_BeginLayer
			0 1 0 1 0 0 1 0 79 128 255 0 50 0 Lb
			(Sketch) Ln
			LB
			%AI5_EndLayer--
			%AI5_BeginLayer
			1 1 1 1 0 0 1 1 255 79 79 0 50 0 Lb
			(線画) Ln
			LB
			%AI5_EndLayer--
		`);

		expect(
			doc.layers.map(({ name, visible, locked }) => ({
				name,
				visible,
				locked,
			})),
		).toEqual([
			{ name: "Sketch", visible: false, locked: true },
			{ name: "線画", visible: true, locked: false },
		]);
	});

	it("should turn a closed filled path into segments that return to the start", async () => {
		const doc = await parse(
			layer(`
				0 0 0 0 1 0.5 0.25 Xa
				0 0 m
				10 0 L
				10 5 15 10 10 10 C
				f
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.segments.map((s) => s.end)).toEqual([
			{ x: 10, y: 0 },
			{ x: 10, y: 10 },
			{ x: 0, y: 0 },
		]);
		expect(path.segments[0].start).toEqual({ x: 0, y: 0 });
		expect(path.segments[1].cp1).toEqual({ x: 0, y: 5 });
		expect(path.segments[1].cp2).toEqual({ x: 5, y: 0 });
		expect(path.segments.at(-1)?.isClosed).toBe(true);
		expect(path.filters).toMatchObject([
			{
				processor: "fill",
				paramData: {
					params: {
						fill: { type: "solid", color: { r: 1, g: 0.5, b: 0.25, a: 1 } },
					},
				},
			},
		]);
	});

	it("should carry the stroke settings onto an open stroked path", async () => {
		const doc = await parse(
			layer(`
				1 0 0 0 K
				1 J 2 j 3 w 4 M [2 1]0.5 d
				0 0 m
				10 0 l
				S
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.segments.at(-1)?.isClosed).toBeUndefined();
		expect(path.filters).toMatchObject([
			{
				processor: "stroke",
				paramData: {
					params: {
						strokeColor: { color: { r: 0, g: 1, b: 1 } },
						brushSettings: {
							properties: { size: { base: 3 } },
							stroking: {
								lineCap: "round",
								lineJoin: "bevel",
								miterLimit: 4,
								dashArray: [2, 1],
								dashOffset: 0.5,
							},
						},
					},
				},
			},
		]);
	});

	it("should mark a path painted as a guide and keep its paint", async () => {
		const doc = await parse(
			layer(`
				0 0 0 1 k
				0 0.5 0 0 0 Xy
				0 0 m
				10 0 L
				10 10 L
				(f) *
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.isGuide).toBe(true);
		expect(path.segments.at(-1)?.isClosed).toBe(true);
		expect(path.opacity).toBe(0.5);
		expect(path.filters).toMatchObject([{ processor: "fill" }]);
	});

	it("should hide the objects written while the hidden flag is on", async () => {
		const doc = await parse(
			layer(`
				1 Xw
				0 0 0 1 k
				0 0 m
				10 0 L
				10 10 L
				f
				0 Xw
				20 0 m
				30 0 L
				30 10 L
				f
			`),
		);

		const [hidden, shown] = doc.layers[0].elementIds.map(
			(id) => doc.objects[id],
		);
		expect(hidden.visible).toBe(false);
		expect(shown.visible).not.toBe(false);
	});

	it("should hide a group opened while the hidden flag is on, not its children", async () => {
		const doc = await parse(
			layer(`
				1 Xw
				u
				0 Xw
				0 0 0 1 k
				0 0 m
				10 0 L
				10 10 L
				f
				U
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.visible).toBe(false);
		expect(doc.objects[group.childIds[0]].visible).not.toBe(false);
	});

	it("should keep a group shown when the hidden flag turns on inside it", async () => {
		const doc = await parse(
			layer(`
				u
				1 Xw
				0 0 0 1 k
				0 0 m
				10 0 L
				10 10 L
				f
				U
				0 Xw
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.visible).not.toBe(false);
		expect(doc.objects[group.childIds[0]].visible).toBe(false);
	});

	it("should hide a compound path opened while the hidden flag is on", async () => {
		const doc = await parse(
			layer(`
				1 Xw
				*u
				0 Xw
				0 0 0 1 k
				0 0 m
				10 0 L
				10 10 L
				f
				*U
			`),
		);

		expect(onlyElement<Path>(doc).visible).toBe(false);
	});

	it("should lock a compound path opened while the lock is on", async () => {
		const doc = await parse(
			layer(`
				1 A
				*u
				0 A
				0 0 0 1 k
				0 0 m
				10 0 L
				10 10 L
				f
				*U
			`),
		);

		expect(onlyElement<Path>(doc).locked).toBe(true);
	});

	it("should hide the stroke of a hidden clip group's shape", async () => {
		const doc = await parse(
			layer(`
				1 Xw
				q
				0 Xw
				0 0 0 1 K
				1 w
				0 0 m
				10 0 L
				10 10 L
				h
				W
				s
				Q
			`),
		);

		expect(
			doc.layers[0].elementIds.map((id) => doc.objects[id].visible),
		).toEqual([false, false]);
	});

	it("should keep a guide written with an open paint operator open", async () => {
		const doc = await parse(
			layer(`
				0 0 m
				0 10 L
				(F) *
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.isGuide).toBe(true);
		expect(path.segments.at(-1)?.isClosed).toBeFalsy();
	});

	it("should paint a path that follows a guide as artwork", async () => {
		const doc = await parse(
			layer(`
				0 0 0 1 k
				0 0 m
				10 0 L
				(N) *
				0 0 m
				10 10 L
				0 10 L
				f
			`),
		);

		const [guide, art] = doc.layers[0].elementIds.map(
			(id) => doc.objects[id] as Path,
		);
		expect(guide.isGuide).toBe(true);
		expect(art.isGuide).toBeUndefined();
		expect(art.filters).toMatchObject([{ processor: "fill" }]);
	});

	it("should fill with a linear gradient laid along the band its matrix gives", async () => {
		const doc = await parse(
			layer(`
				Bb
				5 (Sunset) 0 5 0 10 1 0 0 1 0 0 1 Bg
				10 0 0 -4 0 7 Xm
				0 0 m
				10 0 L
				10 10 L
				0 10 L
				f
				0 BB
			`),
			GRADIENT_SETUP,
		);

		const path = onlyElement<Path>(doc);
		expect(path.filters).toMatchObject([
			{
				processor: "fill",
				paramData: {
					params: {
						fill: {
							type: "linear",
							x1: 0,
							y1: 0.5,
							x2: 1,
							y2: 0.5,
							stops: [
								{ offset: 0, midpoint: 0.5, color: { r: 1, g: 0, b: 0, a: 1 } },
								{
									offset: 1,
									midpoint: 0.5,
									color: { r: 0, g: 0, b: 1, a: 0.5 },
								},
							],
						},
					},
				},
			},
		]);
	});

	it("should fill with a radial gradient shaped by the ellipse its matrix gives", async () => {
		const doc = await parse(
			layer(`
				Bb
				1 (Glow) 0 0 0 1 1 0 0 1 0 0 1 Bg
				5 0 0 -2 5 5 Bm
				0 0 m
				10 0 L
				10 10 L
				0 10 L
				f
				0 BB
			`),
			GRADIENT_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				paramData: {
					params: {
						fill: {
							type: "radial",
							cx: 0.5,
							cy: 0.5,
							radiusX: 0.5,
							radiusY: 0.2,
						},
					},
				},
			},
		]);
	});

	it("should paint the stroke with the gradient of a block whose path has no fill", async () => {
		const doc = await parse(
			layer(`
				Bb
				2 (Sunset) 0 0 90 1 1 0 0 1 0 0 1 Bg
				0 0 m
				10 0 l
				S
				1 BB
			`),
			GRADIENT_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				processor: "stroke",
				paramData: {
					params: {
						strokeColor: {
							type: "stroke-gradient",
							gradient: {
								type: "linear",
								stops: [{ offset: 0 }, { offset: 1 }],
							},
						},
					},
				},
			},
		]);
	});

	it("should keep a white fill behind a gradient stroke at the written position", async () => {
		const doc = await parse(
			layer(`
				0 0 0 0 k
				0 0 0 1 K
				0 0 m
				10 0 L
				10 20 L
				0 20 L
				1 Bb
				1 (Sunset) 0 0 -135 1 1 0 0 1 0 0 1 Bg
				8 4 -2 4 3 8 Xm
				b
				2 BB
			`),
			GRADIENT_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				processor: "fill",
				paramData: {
					params: { fill: { type: "solid", color: { r: 1, g: 1, b: 1 } } },
				},
			},
			{
				processor: "stroke",
				paramData: {
					params: {
						strokeColor: {
							type: "stroke-gradient",
							mode: "within",
							gradient: {
								type: "linear",
								x1: 0.2,
								y1: 0.5,
								x2: 1,
								y2: 0.7,
								stops: [{ offset: 0 }, { offset: 1 }],
							},
						},
					},
				},
			},
		]);
	});

	it.each([
		"Bb",
		"0 Bb",
	])("should keep a solid stroke beside a gradient fill after a gradient stroke with %s", async (beginFill) => {
		const doc = await parse(
			layer(`
					0 0 0 1 K
					0 0 m
					10 10 L
					1 Bb
					1 (Sunset) 0 0 0 1 1 0 0 1 0 0 1 Bg
					S
					1 BB
					0 0 m
					10 0 L
					10 10 L
					${beginFill}
					1 (Sunset) 0 0 0 1 1 0 0 1 0 0 1 Bg
					b
					2 BB
				`),
			GRADIENT_SETUP,
		);

		const path = doc.objects[doc.layers[0].elementIds[1]] as Path;
		expect(path.filters).toMatchObject([
			{
				processor: "fill",
				paramData: { params: { fill: { type: "linear" } } },
			},
			{
				processor: "stroke",
				paramData: {
					params: {
						strokeColor: { type: "solid", color: { r: 0, g: 0, b: 0 } },
					},
				},
			},
		]);
	});

	it("should return to the fill color once a gradient block ends", async () => {
		const doc = await parse(
			layer(`
				1 0 0 0 k
				Bb
				5 (Sunset) 0 5 0 10 1 0 0 1 0 0 1 Bg
				10 0 0 -4 0 7 Xm
				0 0 m
				10 0 L
				10 10 L
				f
				0 BB
				0 0 m
				5 0 L
				5 5 L
				f
			`),
			GRADIENT_SETUP,
		);

		const fills = doc.layers[0].elementIds.map(
			(id) => (doc.objects[id] as Path).filters,
		);
		expect(fills).toMatchObject([
			[{ paramData: { params: { fill: { type: "linear" } } } }],
			[{ paramData: { params: { fill: { color: { r: 0, g: 1, b: 1 } } } } }],
		]);
	});

	it("should fall back to gray for a gradient that is not defined", async () => {
		const doc = await parse(
			layer(`
				Bb
				1 (Missing) 0 0 0 1 1 0 0 1 0 0 1 Bg
				0 0 m
				10 0 L
				10 10 L
				f
				0 BB
			`),
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				paramData: { params: { fill: { color: { r: 0.5, g: 0.5, b: 0.5 } } } },
			},
		]);
	});

	it("should place a radial gradient's focal point where the highlight puts it", async () => {
		const doc = await parse(
			layer(`
				Bb
				0 0 -90 0.5 Bh
				5 (Glow) 0 5 0 10 1 0 0 1 0 0 1 Bg
				10 0 0 10 10 10 Bm
				0 0 m
				20 0 L
				20 20 L
				0 20 L
				f
				0 BB
			`),
			GRADIENT_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				paramData: {
					params: {
						fill: {
							type: "radial",
							cx: 0.5,
							cy: 0.5,
							focalX: expect.closeTo(0.5),
							focalY: expect.closeTo(0.75),
						},
					},
				},
			},
		]);
	});

	it("should make the upper children of a knockout group replace the lower ones", async () => {
		const shape = `
			0 0 m
			10 0 L
			10 10 L
			f
		`;
		const doc = await parse(
			layer(`
				u
				0 1 0 0 0 Xy
				${shape}
				0 0.5 0 0 0 Xy
				${shape}
				U
				0 1 0 1 0 Xy
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds.map((id) => doc.objects[id].compositionMode)).toEqual(
			[undefined, "knockout"],
		);
	});

	it("should give a blend's group the transparency written after its plugin operator", async () => {
		const doc = await parse(
			layer(`
				u
				0 0.5 0 0 0 Xy
				0 0 m
				10 0 L
				10 10 L
				f
				0 1 0 0 0 Xy
				0 0 m
				5 0 L
				5 5 L
				f
				U
				9 () XW
				0 Ae
				(Adobe Path Blends) 1 0 92 XP
				0 0.3 0 1 0 Xy
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.opacity).toBe(0.3);
		expect(doc.objects[group.childIds[1]].compositionMode).toBe("knockout");
	});

	it.each([
		[12, "hue"],
		[13, "saturation"],
		[14, "color"],
		[15, "luminosity"],
	])("should read blend mode %i as %s", async (mode, blendMode) => {
		const doc = await parse(
			layer(`
				${mode} 1 0 0 0 Xy
				0 0 m
				10 0 L
				10 10 L
				f
			`),
		);

		expect(onlyElement<Path>(doc).blendMode).toBe(blendMode);
	});

	it("should leave a knockout group of opaque children as it is", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				10 0 L
				10 10 L
				f
				0 0 m
				5 0 L
				5 5 L
				f
				U
				0 1 0 1 0 Xy
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds.map((id) => doc.objects[id].compositionMode)).toEqual(
			[undefined, undefined],
		);
	});

	it.each([
		["a blended child", 2, true],
		["no blended child", 0, undefined],
	])("should read the isolation of a group with %s", async (_, mode, isolated) => {
		const doc = await parse(
			layer(`
				u
				${mode} 1 0 0 0 Xy
				0 0 m
				10 0 L
				10 10 L
				f
				U
				0 0.4 1 0 0 Xy
			`),
		);

		expect(onlyElement<Group>(doc).isolated).toBe(isolated);
	});

	it("should leave a group not written as isolated open to what is under it", async () => {
		const doc = await parse(
			layer(`
				u
				2 1 0 0 0 Xy
				0 0 m
				10 0 L
				10 10 L
				f
				U
				0 0.4 0 0 0 Xy
			`),
		);

		expect(onlyElement<Group>(doc).isolated).toBeUndefined();
	});

	describe("live rectangles", () => {
		it("should give a rounded rectangle its corners with their radii", async () => {
			const doc = await parse(layer(roundedRectangle(5.52)));

			const path = onlyElement<Path>(doc);
			expect(path.segments.map(({ end }) => end)).toEqual([
				{ x: 100, y: 40 },
				{ x: 0, y: 40 },
				{ x: 0, y: 0 },
				{ x: 100, y: 0 },
			]);
			for (const segment of path.segments) {
				expect(segment.cornerRadius).toBeCloseTo(10);
			}
		});

		it("should keep the curves of a corner not drawn as a circular arc", async () => {
			const doc = await parse(layer(roundedRectangle(9)));

			expect(onlyElement<Path>(doc).segments).toHaveLength(8);
		});
	});

	describe("gradient meshes", () => {
		it("should take the mesh opacity from the style after its geometry", async () => {
			const doc = await parse(
				layer(`
					0 0.4 0 0 0 Xy
					${meshArt()}
					0 1 0 0 0 Xy
					0 0 Xd
					6 () XW
				`),
			);

			const mesh = onlyElement<Path>(doc);
			expect(mesh.opacity).toBe(1);
			expect(meshFillOf(mesh).vertices[1].color.a).toBe(0.5);
		});

		it("should fill the mesh outline with a mesh gradient of its points and colors", async () => {
			const doc = await parse(layer(meshArt()));

			const path = onlyElement<Path>(doc);
			expect(path.segments.map((s) => s.end)).toEqual([
				{ x: 100, y: 0 },
				{ x: 100, y: 50 },
				{ x: 0, y: 50 },
				{ x: 0, y: 0 },
			]);
			const fill = meshFillOf(path);
			expect(fill.type).toBe("mesh");
			expect(fill.vertices.map(({ x, y, color }) => [x, y, color])).toEqual([
				[0, 0, { type: "rgb", r: 1, g: 0, b: 0, a: 1 }],
				[1, 0, { type: "rgb", r: 0, g: 1, b: 0, a: 0.5 }],
				[1, 1, { type: "rgb", r: 0, g: 0, b: 1, a: 1 }],
				[0, 1, { type: "rgb", r: 1, g: 1, b: 1, a: 1 }],
			]);
			expect(fill.faces).toEqual([{ type: "quad", verts: [0, 1, 2, 3] }]);
		});

		it("should color a mesh in process inks by the CMYK each ink stands for", async () => {
			const doc = await parse(
				layer(`
					/Mesh X!
					%_[1 1] /Size X#
					%_[0 0] /P X#
					%_[ [0 0 1 0 /DeviceCMYK (Yellow) /Separation]
					%_[1 0 0 0 /DeviceCMYK (Cyan) /Separation]
					%_2 /NChannel] /CS X#
					%_[1 0.5 1 0 0 0 0 1 0 0 1] /N X#
					%_[1 0.5 1 10 0 10 0 1 10 0 1] /N X#
					%_[1 0.5 1 10 10 10 10 1 10 10 1] /N X#
					%_[1 0.5 1 0 10 0 10 1 0 10 1] /N X#
					%_/E X#
					/End X!
				`),
			);

			// A point lists its tints from the last ink listed: cyan, then yellow.
			const [{ color }] = meshFillOf(onlyElement<Path>(doc)).vertices;
			expect(color).toMatchObject({
				r: expect.closeTo(0),
				g: expect.closeTo(1),
				b: expect.closeTo(0.5, 1),
			});
		});

		it("should share the grid points of neighboring patches", async () => {
			const doc = await parse(
				layer(`
					/Mesh X!
					%_[2 1] /Size X#
					%_/DeviceRGB /CS X#
					%_[0 0] /P X#
					%_[1 0 0 1 0 0 0 0 1 0 0 1] /N X#
					%_[1 0 0 1 10 0 10 0 1 10 0 1] /N X#
					%_[1 0 0 1 10 10 10 10 1 10 10 1] /N X#
					%_[1 0 0 1 0 10 0 10 1 0 10 1] /N X#
					%_/E X#
					%_[1 0] /P X#
					%_[0 0 1 1 10 0 10 0 1 10 0 1] /N X#
					%_[0 0 1 1 20 0 20 0 1 20 0 1] /N X#
					%_[0 0 1 1 20 10 20 10 1 20 10 1] /N X#
					%_[0 0 1 1 10 10 10 10 1 10 10 1] /N X#
					%_/E X#
					/End X!
				`),
			);

			const path = onlyElement<Path>(doc);
			const fill = meshFillOf(path);
			expect(fill.vertices).toHaveLength(6);
			expect(fill.faces.map((face) => face.verts)).toEqual([
				[0, 1, 2, 3],
				[1, 4, 5, 2],
			]);
			expect(path.segments.map((s) => s.end)).toEqual([
				{ x: 10, y: 0 },
				{ x: 20, y: 0 },
				{ x: 20, y: 10 },
				{ x: 10, y: 10 },
				{ x: 0, y: 10 },
				{ x: 0, y: 0 },
			]);
		});

		it("should keep each handle of a corner toward the neighbor it points at", async () => {
			const doc = await parse(layer(meshArt()));

			const path = onlyElement<Path>(doc);
			const fill = meshFillOf(path);
			// The bottom left corner bends toward the bottom right one and the
			// top left one with handles a third of the way along.
			expect(fill.vertices[0].handles).toEqual({
				1: { x: 0.25, y: 0 },
				3: { x: 0, y: 0.25 },
			});
			expect(path.segments[0].cp1).toEqual({ x: 25, y: 0 });
		});
	});

	describe("opacity masks", () => {
		const owner = `
			0 0 0 1 k
			0 0 m
			10 0 L
			10 10 L
			f
		`;
		const mask = (clipping: number, inverted: number) => `
			%_/ArtDictionary :
			%_/Mask :
			%_0 /Bool (Disabled) ,
			%_X=
			%_1 0 0 0 k
			%_2 2 m
			%_8 2 L
			%_8 8 L
			%_f
			%_X+
			%_ (Art) ,
			%_${clipping} /Bool (Clipping) ,
			%_1 /Bool (Linked) ,
			%_${inverted} /Bool (Inverted) ,
			%_; (AI9_Mask) ,
			%_;
		`;

		it("should attach the art to the last object as its mask", async () => {
			const doc = await parse(layer(owner + mask(1, 0)));

			const path = onlyElement<Path>(doc);
			expect(path.mask?.elementIds).toHaveLength(1);
			expect(path.mask?.inverted).toBeUndefined();
			expect(doc.objects[path.mask?.elementIds[0] ?? ""]).toMatchObject({
				type: "path",
			});
		});

		it("should give art written behind the newer-version prefix the mask written after it", async () => {
			const doc = await parse(
				layer(`${owner}
					%_0 0 0 1 k
					%_0 0 m
					%_5 0 L
					%_5 5 L
					%_f
					${mask(1, 0)}
				`),
			);

			expect(onlyElement<Path>(doc).mask?.elementIds).toHaveLength(1);
		});

		it("should end the owner's gradient block before the art of its mask", async () => {
			const doc = await parse(
				layer(`
					0 0 m
					10 0 L
					10 10 L
					Bb
					2 (Sunset) 0 0 90 1 1 0 0 1 0 0 1 Bg
					f
					0 BB
					${mask(1, 0)}
				`),
				GRADIENT_SETUP,
			);

			const path = onlyElement<Path>(doc);
			const art = doc.objects[path.mask?.elementIds[0] ?? ""] as Path;
			expect(path.filters).toMatchObject([
				{ paramData: { params: { fill: { type: "linear" } } } },
			]);
			expect(art.filters).toMatchObject([
				{ paramData: { params: { fill: { type: "solid" } } } },
			]);
		});

		it("should invert a mask whose outside shows the owner", async () => {
			const doc = await parse(layer(owner + mask(0, 1)));

			const path = onlyElement<Path>(doc);
			expect(path.mask?.inverted).toBe(true);
			expect(path.mask?.elementIds).toHaveLength(1);
		});

		it("should back the art with white when an uninverted mask does not clip", async () => {
			const doc = await parse(layer(owner + mask(0, 0)));

			const path = onlyElement<Path>(doc);
			expect(path.mask?.elementIds).toHaveLength(2);
			const backing = doc.objects[path.mask?.elementIds[0] ?? ""] as Path;
			expect(backing.filters).toMatchObject([
				{
					paramData: { params: { fill: { color: { r: 1, g: 1, b: 1 } } } },
				},
			]);
		});

		it("should leave the graphic state as it was before the mask", async () => {
			const doc = await parse(
				layer(`${owner}${mask(1, 0)}
					20 0 m
					30 0 L
					30 10 L
					f
				`),
			);

			const after = doc.objects[doc.layers[0].elementIds[1]] as Path;
			expect(doc.layers[0].elementIds).toHaveLength(2);
			expect(after.filters).toMatchObject([
				{
					paramData: {
						params: { fill: { color: { r: expect.closeTo(0, 1) } } },
					},
				},
			]);
		});
	});

	describe("pattern placement", () => {
		const SETUP = `
			%AI3_BeginPattern: (Dots)
			(Dots) 1 2 11 22
			%_0 0 0 1 k
			%_1 2 m
			%_11 2 L
			%_11 22 L
			%_f
			E
			%AI3_EndPattern
		`;
		const rect = `
			100 50 m
			120 50 L
			120 70 L
			f
		`;

		it("should put the tile's bottom-left corner where the matrix does", async () => {
			const doc = await parse(
				layer(`(Dots) 0 0 1 1 0 0 0 0 0 [2 0 0 3 5 7] p ${rect}`),
				SETUP,
			);

			const [x, y] = tileAt(patternFillOf(doc), [5, 7]);
			expect(x).toBeCloseTo(0);
			expect(y).toBeCloseTo(20);
		});

		it("should turn a rotated tile the way the matrix does", async () => {
			const doc = await parse(
				layer(`(Dots) 0 0 1 1 0 0 0 0 0 [0 1 -1 0 5 7] p ${rect}`),
				SETUP,
			);

			// The tile's bottom-right corner lands one tile width above the origin.
			const [x, y] = tileAt(patternFillOf(doc), [5, 17]);
			expect(x).toBeCloseTo(10);
			expect(y).toBeCloseTo(20);
		});

		it("should build a flipped tile for a mirroring matrix", async () => {
			const doc = await parse(
				layer(`(Dots) 0 0 1 1 0 0 0 0 0 [-2 0 0 3 5 7] p ${rect}`),
				SETUP,
			);

			const fill = patternFillOf(doc);
			const [x, y] = tileAt(fill, [5, 7]);
			expect(x).toBeCloseTo(0);
			expect(y).toBeCloseTo(0);
			const def = doc.defs?.[fill.defId ?? ""];
			expect(doc.objects[def?.rootElementIds[0] ?? ""]).toMatchObject({
				type: "group",
				transform: { scaleY: -1 },
			});
		});
	});

	it("should fill with a pattern whose tile is built around its centre", async () => {
		const doc = await parse(
			layer(`
				(Dots) 0 0 1 1 0 0 0 0 0 [2 0 0 3 40 50] p
				0 0 m
				10 0 L
				10 10 L
				f
			`),
			`
			%AI3_BeginPattern: (Dots)
			(Dots) 10 20 30 60
			%_0 0 0 1 k
			%_10 20 m
			%_30 20 L
			%_30 60 L
			%_f
			E
			%AI3_EndPattern
		`,
		);

		const fill = onlyElement<Path>(doc).filters?.[0];
		expect(fill).toMatchObject({
			paramData: {
				params: { fill: { type: "pattern", scaleX: 2, scaleY: 3 } },
			},
		});
		const [def] = Object.values(doc.defs ?? {});
		expect(fill).toMatchObject({
			paramData: { params: { fill: { defId: def.id } } },
		});
		expect(def).toMatchObject({
			kind: "pattern",
			name: "Dots",
			tile: { width: 20, height: 40 },
		});
		const tilePath = doc.objects[def.rootElementIds[0]] as Path;
		expect(tilePath.segments[0].start).toEqual({ x: -10, y: -20 });
		expect(doc.layers[0].elementIds).not.toContain(tilePath.id);
	});

	it("should turn a grid repeat into a repeat that grows from its top-left instance", async () => {
		const doc = await parse(
			layer(`
				%AI17_Begin_Content_if_version_gt:24 3
				/GridRepeatObject :
				/Art :
				X=
				q
				u
				10 -10 m
				14 -10 L
				14 -12 L
				10 -12 L
				f
				U
				%_/ArtDictionary :
				%_2 /Int (GridRepeatPrimaryOrientationColumnNumber) ,
				%_3 /Int (GridRepeatPrimaryOrientationRowNumber) ,
				%_5 /Int (GridRepeatNumberOfColumns) ,
				%_4 /Int (GridRepeatNumberOfRows) ,
				%_6 /Real (GridRepeatHorizontalSpacing) ,
				%_1 /Real (GridRepeatVerticalSpacing) ,
				%_;
				9 () XW
				0 0 m
				50 0 L
				50 -20 L
				0 -20 L
				h
				W
				n
				Q
				9 () XW
				X+
				; /GridRepeatObject ;
				%AI17_Alternate_Content
				0 0 m
				9 9 l
				S
				%AI17_End_Versioned_Content
			`),
		);

		// The repeat replaces its clip group; the clip shape bounds its region.
		const repeat = onlyElement<RepeatObject>(doc);
		// Instances are 4 by 2, so they repeat every 10 across and 3 down.
		expect(repeat).toMatchObject({
			type: "repeat",
			mode: "grid",
			grid: { spacingX: 10, spacingY: 3, width: 50, height: 16 },
		});
		// The written instance is the second across and the third down; the
		// source moves one column left and two rows up.
		const source = doc.objects[(repeat as RepeatObject).sourceIds[0]] as Group;
		expect((doc.objects[source.childIds[0]] as Path).segments[0].start).toEqual(
			{ x: 0, y: -4 },
		);
	});

	it.each([
		[1, "horizontal"],
		[2, "vertical"],
		[3, "both"],
	])("should read grid repeat flip type %i as %s", async (type, flip) => {
		const doc = await parse(
			gridRepeat(`%_${type} /Int (GridRepeatRowFlipType) ,`),
		);

		expect(onlyElement<RepeatObject>(doc)).toMatchObject({
			type: "repeat",
			grid: { rowFlip: flip },
		});
	});

	it("should mirror a repeat's source when it is written on an even row", async () => {
		const doc = await parse(
			gridRepeat(`
				%_1 /Int (GridRepeatRowFlipType) ,
				%_2 /Int (GridRepeatPrimaryOrientationRowNumber) ,
			`),
		);

		const repeat = onlyElement<RepeatObject>(doc);
		expect(doc.objects[repeat.sourceIds[0]]).toMatchObject({
			type: "group",
			transform: { scaleX: -1 },
		});
	});

	it("should turn a radial repeat into a ring around its center", async () => {
		const doc = await parse(
			layer(`
				/RadialRepeatObject :
				q
				u
				9 -1 m
				11 -1 L
				11 1 L
				9 1 L
				f
				U
				%_8 /Int (RadialRepeatNumberOfArts) ,
				%_0 /Real (RadialRepeatRadialCenterX) ,
				%_0 /Real (RadialRepeatRadialCenterY) ,
				Q
				; /RadialRepeatObject ;
			`),
		);

		const repeat = onlyElement<RepeatObject>(doc);
		expect(repeat).toMatchObject({
			type: "repeat",
			mode: "radial",
			radial: { count: 8, radius: 10 },
		});
		expect(repeat.radial.startAngle).toBeCloseTo(Math.PI / 2);
		// The source turns back by its place on the ring and rises by the
		// radius, which puts its centre on the pivot the repeat turns about.
		const [turned] = repeat.sourceIds.map((id) => doc.objects[id]);
		expect(turned.type).toBe("group");
		expect(turned.transform?.rotation).toBeCloseTo(-Math.PI / 2);
		expect(turned.transform?.x).toBeCloseTo(0);
		expect(turned.transform?.y).toBeCloseTo(10);
	});

	it("should chain the frames of a threaded story and box them", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [
				<< /0 << /1 << /0 [ 1100.0 900.0 1200.0 900.0 1200.0 950.0 1100.0 950.0 ] >> /2 << /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >>
				<< /0 << /1 << /0 [ 1300.0 900.0 1340.0 900.0 1340.0 930.0 1300.0 930.0 ] >> /2 << /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >>
			] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 /4 false /5 30.0
						/53 << /0 << /0 1 /1 [ 0.5 1.0 0.0 0.0 ] >> >> >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> << /10 1 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseThreadedTextDocument(textDocument);

		const [head, tail] = doc.layers[0].elementIds.map(
			(id) => doc.objects[id] as TextElement,
		);
		expect(head.flow?.nextTextElementId).toBe(tail.id);
		expect(head.content.paragraphs).toHaveLength(1);
		expect(tail.content.paragraphs).toHaveLength(0);
		expect(head).toMatchObject({
			x: 100,
			y: -100,
			layout: { boxWidth: 100, boxHeight: 50, wordWrap: true },
		});
		expect(tail).toMatchObject({
			x: 300,
			layout: { boxWidth: 40, boxHeight: 30 },
		});
	});

	it("should set a text whose area frame is a single point as from that point", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [
				<< /0 << /1 << /0 [ 1100.0 900.0 1100.0 900.0 1100.0 900.0 1100.0 900.0 ] >> /2 << /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >>
			] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\\r")})
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		expect(text).toMatchObject({
			layout: { boxWidth: "auto", boxHeight: "auto", overflow: "visible" },
		});
	});

	it("should run a text on a path along the path written before it", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 <<
				/1 << /0 [ 1100.0 900.0 1110.0 880.0 1130.0 880.0 1140.0 900.0 ] >>
				/2 << /0 2 /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] /6 [ 0.25 0.99 ] >>
			>> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 10.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parse(
			layer(`
				100 -100 m
				110 -80 130 -80 140 -100 c
				N
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
			`),
			textDocumentSetup(textDocument),
		);

		const [axis, text] = doc.layers[0].elementIds.map((id) => doc.objects[id]);
		expect(axis.type).toBe("path");
		expect(text).toMatchObject({
			type: "text",
			layout: { boxWidth: "auto", wordWrap: false },
			axisBinding: {
				mode: "onPath",
				pathObjectId: axis.id,
				startOffset: 0.25,
				orientation: "rotate",
			},
		});
	});

	it("should keep the text of a story set entirely in the default style", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;

		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		expect(text.content.paragraphs[0].runs[0].text).toBe("Hi");
	});

	it("should place the text written for newer versions where its frame sits", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\rYo\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 6 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 /4 false /5 30.0
						/53 << /0 << /0 1 /1 [ 0.5 1.0 0.0 0.0 ] >> >> >> >> >> /1 6 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		// The text takes the place of the group older versions read.
		const text = onlyElement<TextElement>(doc);
		// The canvas origin is (1000, 800): the frame point lands at
		// (110 + 5 - 1000, 800 - (80 - 10)).
		expect(text).toMatchObject({
			type: "text",
			x: -885,
			y: 730,
			layout: { writingMode: "horizontal-tb" },
		});
		expect(text.content.paragraphs).toMatchObject([
			{
				alignment: "center",
				lineHeight: 1.5,
				runs: [
					{
						text: "Hi",
						style: {
							fontSize: 20,
							fontSource: { loaderId: "local", fontId: "Noto-Bold" },
							fontWeight: 700,
							// The art style of the object covers the run's own red.
							fill: { color: { r: 1, g: 1, b: 0, a: 1 } },
							// The layout spaces lines by their characters' leading.
							lineHeight: 1.5,
						},
					},
				],
			},
			// The style run spans both paragraphs, and so does its leading.
			{ lineHeight: 1.5, runs: [{ text: "Yo", style: { lineHeight: 1.5 } }] },
		]);
	});

	it("should space optically kerned characters the way the composed line does", async () => {
		// Each character trails 0.5pt of tracking and its kerning.
		const doc = await parseTextDocument(
			composedTextDocument(
				"abc\rde\r",
				"/8 50 /11 2",
				`<< /99 /L /6 [ << /99 /S /20 0 /6 [ << /99 /G /6 <<
					/0 [ << /3 -0.5 /7 -1.0 >> << /3 -1.5 /7 -2.0 >> << /3 0.5 >> ]
					/1 [ 1 1 2 ] >> >> ] >> ] >>
				<< /99 /L /6 [ << /99 /S /20 4 /6 [ << /99 /G /6 <<
					/0 [ << /3 1.0 /7 0.5 >> << /3 0.5 >> ] /1 [ 1 2 ] >> >> ] >> ] >>`,
			),
		);

		// A character takes the kerning in front of it, in ems of its 10pt size.
		expect(textRunsOf(doc)).toMatchObject([
			[
				{
					text: "abc",
					charOverrides: [
						{ charIndex: 1, kerningAdjust: -0.1 },
						{ charIndex: 2, kerningAdjust: -0.2 },
					],
				},
			],
			[{ text: "de", charOverrides: [{ charIndex: 1, kerningAdjust: 0.05 }] }],
		]);
	});

	it("should close up brackets and punctuation the way the composed line does", async () => {
		// The opening bracket leads with half an em trimmed, the closing one
		// trails with it, and the kerning is the font's own.
		const doc = await parseTextDocument(
			composedTextDocument(
				"a[b]c\r",
				"/8 50",
				`<< /99 /L /6 [ << /99 /S /20 0 /6 [ << /99 /G /6 <<
					/0 [ << /3 0.2 /7 -0.3 >> << /2 -5.0 /3 0.5 >> << /3 0.5 >>
						<< /3 -4.5 >> << /3 0.5 >> ]
					/1 [ 1 1 1 1 2 ] >> >> ] >> ] >>`,
			),
		);

		const [[run]] = textRunsOf(doc);
		expect(run.charOverrides).toHaveLength(2);
		expect(run.charOverrides).toMatchObject([
			{ charIndex: 1, kerningAdjust: -0.5 },
			{ charIndex: 4, kerningAdjust: -0.5 },
		]);
	});

	it("should set characters laid across a vertical line as tate-chu-yoko", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("ab!?\r")})
					/6 << /0 [
						<< /0 << /0 << /6 << /0 0 /1 10.0 >> >> >> /1 2 >>
						<< /0 << /0 << /6 << /0 0 /1 10.0 /35 3 >> >> >> /1 3 >>
					] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const [[first, second]] = textRunsOf(doc);
		expect(first).toMatchObject({ text: "ab" });
		expect(first.style.tateChuYoko).toBeUndefined();
		expect(second).toMatchObject({ text: "!?", style: { tateChuYoko: true } });
	});

	it("should outline the characters whose fill is off and stroke is on", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0
						/54 << /0 << /0 1 /1 [ 1.0 0.5 0.5 0.5 ] >> >> /56 false /57 true /63 2.5
					>> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
			`),
			textDocumentSetup(textDocument),
		);

		const text = onlyElement<TextElement>(doc);
		expect(text.content.paragraphs[0].runs[0].style).toMatchObject({
			fill: null,
			stroke: { type: "solid", color: { r: 0.5, g: 0.5, b: 0.5, a: 1 } },
			strokeWidth: 2.5,
		});
	});

	it("should paint the characters without paint of a text with the fill set before its unnamed style", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 /56 false >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				0 0 0 1 k
				1 () XW
			`),
			textDocumentSetup(textDocument),
		);

		const text = onlyElement<TextElement>(doc);
		expect(text.content.paragraphs[0].runs[0].style.fill).toMatchObject({
			type: "solid",
			color: { r: 0, g: 0, b: 0 },
		});
	});

	it("should space a line of top-to-top leading from the top of the line above", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\u0003Yo\r")})
					/6 << /0 [
						<< /0 << /0 << /6 << /0 0 /1 20.0 /4 false /5 10.0 >> >> >> /1 3 >>
						<< /0 << /0 << /6 << /0 0 /1 40.0 /4 false /5 10.0 >> >> >> /1 3 >>
					] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << /8 1 >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		// The 40 pt line's top sits 10 pt below the 20 pt line's top, so its
		// baseline sits 10 + 0.88 × (40 - 20) below the baseline above.
		const text = onlyElement<TextElement>(doc);
		const [first, second] = text.content.paragraphs;
		expect(first.runs[0].style.lineHeight).toBeCloseTo(0.5);
		expect((second.runs[0].style.lineHeight ?? 0) * 40).toBeCloseTo(27.6);
	});

	it("should set text in an instance of a variable font at the weight of the instance", async () => {
		// The instance sits at 900 on the weight axis, whatever its name says.
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("SatoshiVariable-BoldItalic")}) /4 [ 58982400 ] >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		expect(text.defaultStyle.fontWeight).toBe(900);
	});

	it("should turn a rotated text around the point of its frame", async () => {
		// The frame matrix turns the text a quarter turn and moves it by (5, -10).
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 0.0 1.0 -1.0 0.0 5.0 -10.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		// The canvas origin is (1000, 800): the frame point lands at
		// (-80 + 5 - 1000, 800 - (110 - 10)).
		expect(text).toMatchObject({ x: -1075, y: 700 });
		const { rotation, x, y } = text.transform;
		expect(rotation).toBeCloseTo(-Math.PI / 2);
		// The transform leaves the frame point where it is.
		const cos = Math.cos(rotation);
		const sin = Math.sin(rotation);
		expect(cos * text.x - sin * text.y + x).toBeCloseTo(text.x);
		expect(sin * text.x + cos * text.y + y).toBeCloseTo(text.y);
		expect(x).toBeCloseTo(-1775);
		expect(y).toBeCloseTo(-375);
	});

	it("should paint a path written without paint with its art style's fills", async () => {
		const doc = await parse(
			layer(`
				0 0 m
				4 0 L
				4 2 L
				n
				0 (Layered) XW
			`),
			LAYERED_STYLE_SETUP,
		);

		const path = onlyElement<Path>(doc);
		// The style lists its fills from the front one; a path lists them from
		// the back one. The stroke of the style is set to none.
		expect(path.filters).toMatchObject([
			{
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: { params: { fill: { color: { r: 0, g: 0, b: 1 } } } },
			},
			{
				processor: "fill",
				opacity: 0.3,
				blendMode: "multiply",
				paramData: { params: { fill: { color: { r: 1, g: 0, b: 0 } } } },
			},
		]);
	});

	it("should give a path written without paint the transparency of its art style, not the one written for the object before it", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				4 2 L
				f
				U
				0 0.4 0 0 0 Xy
				0 0 m
				4 0 L
				4 2 L
				n
				0 (Layered) XW
			`),
			LAYERED_STYLE_SETUP,
		);

		const [, path] = Object.values(doc.objects).filter(
			(object) => object.type === "path",
		);
		expect(path.opacity).toBe(0.5);
	});

	it("should give a path the filter that does what a plugin effect of its art style does", async () => {
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				0 0 m
				4 0 L
				4 2 L
				n
				0 (Waved) XW
			`),
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Waved").replace(
				"(Adobe Drop Shadow) 1 0 /Filter ,",
				`(la.hanak.csxs.ai-deno.guest.wave-distortion-v1) 1 0 /Filter ,
				(wave-distortion-v1) /UnicodeString (AiDeno.effectId) ,
				({"amplitude":12,"frequency":3}) /UnicodeString (AiDeno.params) ,`,
			),
		);

		const path = onlyElement<Path>(doc);
		expect(path.filters?.at(-1)).toMatchObject({
			processor: "hk:wave",
			paramData: { params: { amplitude: 12, frequency: 3 } },
		});
	});

	it("should read the art behind the newer-version prefix in place of the image of its plugin effect", async () => {
		const doc = await parseData([
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Waved")
				.replace(
					"(Adobe Drop Shadow) 1 0 /Filter ,",
					`(la.hanak.csxs.ai-deno.guest.wave-distortion-v1) 1 0 /Filter ,
					(wave-distortion-v1) /UnicodeString (AiDeno.effectId) ,
					({"amplitude":12}) /UnicodeString (AiDeno.params) ,`,
				)
				.split("\n")
				.map((line) => line.trim())
				.join("\n"),
			"\n%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0 1 0 4 4 0 0\n",
			"%%BeginData: 5\nXI\n",
			Uint8Array.of(9, 8, 7),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"%_/ArtDictionary :\n%_(1.0) /String (BBAccumRotation) ,\n%_;\n",
			"%_1 0 0 Xa\n%_0 0 m\n%_4 0 L\n%_4 2 L\n%_f\n",
			"%_/ArtDictionary :\n%_(1.0) /String (BBAccumRotation) ,\n%_;\n",
			"1 (Waved) XW\nLB\n",
		]);

		const path = onlyElement<Path>(doc);
		expect(path.type).toBe("path");
		expect(path.filters).toHaveLength(2);
		expect(path.filters).toMatchObject([
			{ processor: "fill" },
			{ processor: "hk:wave" },
		]);
		expect(doc.files).toHaveLength(0);
	});

	it("should read an image behind the newer-version prefix in place of the image of its plugin effect", async () => {
		const raster = (prefix: string, pixel: number) => [
			`${prefix}%AI5_BeginRaster\n`,
			`${prefix}[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0 1 0 4 4 0 0\n`,
			`${prefix}%%BeginData: 5\nXI\n`,
			Uint8Array.of(pixel, pixel, pixel),
			`\n${prefix}%%EndData\n${prefix}%AI5_EndRaster\n${prefix}N\n`,
		];
		const doc = await parseData([
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Waved")
				.replace(
					"(Adobe Drop Shadow) 1 0 /Filter ,",
					`(la.hanak.csxs.ai-deno.guest.wave-distortion-v1) 1 0 /Filter ,
					(wave-distortion-v1) /UnicodeString (AiDeno.effectId) ,
					({"amplitude":12}) /UnicodeString (AiDeno.params) ,`,
				)
				.split("\n")
				.map((line) => line.trim())
				.join("\n"),
			"\n%%EndSetup\n",
			`${LAYER_START}\n`,
			...raster("", 9),
			"%_u\n",
			...raster("%_", 200),
			"%_U\n",
			"1 (Waved) XW\nLB\n",
		]);

		const group = onlyElement<Group>(doc);
		expect(group).toMatchObject({
			type: "group",
			filters: [{ processor: "hk:wave" }],
		});
		expect(group.childIds.map((id) => doc.objects[id].type)).toEqual(["image"]);
		// Only the image of the art read is kept, not the one it replaces.
		expect(doc.files).toHaveLength(1);
		expect(doc.files[0].bin.at(1)).toBe(200);
	});

	it("should read a group with a text behind the newer-version prefix in place of the image of its plugin effect", async () => {
		const waved = SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Waved").replace(
			"(Adobe Drop Shadow) 1 0 /Filter ,",
			`(la.hanak.csxs.ai-deno.guest.wave-distortion-v1) 1 0 /Filter ,
			(wave-distortion-v1) /UnicodeString (AiDeno.effectId) ,
			({"amplitude":12}) /UnicodeString (AiDeno.params) ,`,
		);
		const setup = (waved + textDocumentSetup(shortTextDocument()))
			.split("\n")
			.map((line) => line.trim())
			.join("\n");
		const doc = await parseData([
			setup,
			"\n%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0 1 0 4 4 0 0\n",
			"%%BeginData: 5\nXI\n",
			Uint8Array.of(9, 8, 7),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"%_u\n%_1 0 0 Xa\n%_0 0 m\n%_4 0 L\n%_4 2 L\n%_f\n",
			"%_/AI11Text :\n%_0 /FreeUndo ,\n%_0 /FrameIndex ,\n%_0 /StoryIndex ,\n%_;\n",
			"%_/ArtDictionary :\n%_;\n",
			"%_U\n",
			"1 (Waved) XW\nLB\n",
		]);

		const group = onlyElement<Group>(doc);
		expect(group).toMatchObject({
			type: "group",
			filters: [{ processor: "hk:wave" }],
		});
		expect(group.childIds.map((id) => doc.objects[id].type)).toEqual([
			"path",
			"text",
		]);
		expect(
			Object.values(doc.objects).filter(({ type }) => type === "text"),
		).toHaveLength(1);
		expect(doc.files).toHaveLength(0);
	});

	it("should leave out the source art of a plugin group in the art read in place of an image", async () => {
		const waved = SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Waved").replace(
			"(Adobe Drop Shadow) 1 0 /Filter ,",
			`(la.hanak.csxs.ai-deno.guest.wave-distortion-v1) 1 0 /Filter ,
			(wave-distortion-v1) /UnicodeString (AiDeno.effectId) ,
			({"amplitude":12}) /UnicodeString (AiDeno.params) ,`,
		);
		const doc = await parseData([
			waved
				.split("\n")
				.map((line) => line.trim())
				.join("\n"),
			"\n%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0 1 0 4 4 0 0\n",
			"%%BeginData: 5\nXI\n",
			Uint8Array.of(9, 8, 7),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"%_u\n",
			// The source shapes, then the group's own art and its operator.
			"%_u\n%_1 0 0 Xa\n%_0 0 m\n%_4 0 L\n%_4 2 L\n%_f\n%_0 0 m\n%_2 0 L\n%_2 2 L\n%_f\n%_U\n",
			"%_0 Ap\n%_u\n%_1 0 0 Xa\n%_0 0 m\n%_4 0 L\n%_4 2 L\n%_f\n%_U\n",
			"%_(Pathfinder Suite) 1 0 0 XP\n",
			"%_U\n",
			"1 (Waved) XW\nLB\n",
		]);

		const group = onlyElement<Group>(doc);
		expect(group.childIds).toHaveLength(1);
		const result = doc.objects[group.childIds[0]] as Group;
		expect(result.childIds.map((id) => doc.objects[id].type)).toEqual(["path"]);
	});

	it("should read the art behind the newer-version prefix in place of the art older versions read", async () => {
		const doc = await parse(
			layer(newerPathAfterOutline("1 (Stroked) XW")),
			strokedStyleSetup(),
		);

		const path = onlyElement<Path>(doc);
		expect(path.type).toBe("path");
		expect(path.filters).toMatchObject([{ processor: "stroke" }]);
	});

	it("should end the gradient block of the art older versions read before the objects after it", async () => {
		const doc = await parse(
			layer(`
				Bb
				2 (Sunset) 0 0 90 1 1 0 0 1 0 0 1 Bg
				0 0 m
				10 0 L
				10 10 L
				f
				0 BB
				%_0 0 m
				%_10 0 L
				%_10 10 L
				%_f
				0 0 0 1 k
				0 0 m
				5 0 L
				5 5 L
				f
			`),
			GRADIENT_SETUP,
		);

		const last = Object.values(doc.objects).at(-1) as Path;
		expect(last.filters).toMatchObject([
			{ paramData: { params: { fill: { type: "solid" } } } },
		]);
	});

	it("should read the art older versions read when the newer-version art paints nothing", async () => {
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				10 0 L
				10 10 L
				Bb
				2 (Sunset) 0 0 90 1 1 0 0 1 0 0 1 Bg
				f
				0 BB
				U
				9 () XW
				U
				0 0 Xd
				6 () XW
				%_u
				%_0 0 m
				%_10 0 L
				%_10 10 L
				%_n
				%_U
			`),
			GRADIENT_SETUP,
		);

		const [path] = Object.values(doc.objects).filter(
			(object): object is Path => object.type === "path",
		);
		expect(path.filters).toMatchObject([
			{ paramData: { params: { fill: { type: "linear" } } } },
		]);
	});

	it("should read newer art whose unpainted child has a named style", async () => {
		const doc = await parse(
			layer(`
				0 0 m
				10 0 L
				10 10 L
				f
				%_u
				%_0 0 m
				%_10 0 L
				%_10 10 L
				%_n
				%_1 (Stroked) XW
				%_U
			`),
			strokedStyleSetup(),
		);

		const group = onlyElement<Group>(doc);
		const path = doc.objects[group.childIds[0]] as Path;
		expect(path.filters).toMatchObject([{ processor: "stroke" }]);
	});

	it("should keep state set by unpainted newer art for the following path", async () => {
		const doc = await parse(
			layer(`
			0 g
			0 0 m
			10 0 L
			10 10 L
			f
			%_1 g
			%_0 0 m
			%_10 0 L
			%_10 10 L
			%_n
			20 0 m
			30 0 L
			30 10 L
			f
		`),
		);

		const path = doc.objects[doc.layers[0].elementIds[1]] as Path;
		expect(path.filters).toMatchObject([
			{
				paramData: {
					params: { fill: { type: "solid", color: { r: 1, g: 1, b: 1 } } },
				},
			},
		]);
	});

	it("should not apply the unpainted replacement's transparency to the retained group", async () => {
		const doc = await parse(
			layer(`
			u
			0 0 m
			10 0 L
			10 10 L
			f
			U
			%_0 0.4 0 0 0 Xy
			%_u
			%_0 0 m
			%_10 0 L
			%_10 10 L
			%_n
			%_U
			20 0 m
			30 0 L
			30 10 L
			f
		`),
		);

		const [group, path] = doc.layers[0].elementIds.map((id) => doc.objects[id]);
		expect(group.opacity).toBe(1);
		expect(path.opacity).toBe(0.4);
	});

	it("should keep stroke and visibility settings from unpainted replacement art", async () => {
		const doc = await parse(
			layer(`
			0 0 m
			10 0 L
			10 10 L
			f
			%_0.4 G
			%_3 w
			%_1 J
			%_2 j
			%_4 M
			%_[2 1] 0.5 d
			%_1 A
			%_1 Xw
			%_0 0 m
			%_10 0 L
			%_10 10 L
			%_n
			20 0 m
			30 0 L
			S
		`),
		);

		const path = doc.objects[doc.layers[0].elementIds[1]] as Path;
		expect(path).toMatchObject({ locked: true, visible: false });
		expect(path.filters).toMatchObject([
			{
				processor: "stroke",
				paramData: {
					params: {
						strokeColor: { color: { r: 0.4, g: 0.4, b: 0.4 } },
						brushSettings: {
							properties: { size: { base: 3 } },
							stroking: {
								lineCap: "round",
								lineJoin: "bevel",
								miterLimit: 4,
								dashArray: [2, 1],
								dashOffset: 0.5,
							},
						},
					},
				},
			},
		]);
	});

	it("should keep the art written before a plugin group in the same container of newer-version art", async () => {
		const doc = await parse(
			layer(`
				0 0 m
				1 0 L
				1 1 L
				f
				%_q
				%_0 0 0 1 k
				%_0 0 m
				%_9 0 L
				%_9 9 L
				%_f
				%_u
				%_20 0 m
				%_30 0 L
				%_30 10 L
				%_n
				%_U
				%_0 Ap
				%_u
				%_0 0 m
				%_10 0 L
				%_10 10 L
				%_h
				%_W
				%_n
				%_U
				%_(Pathfinder Suite) 1 0 0 XP
				%_Q
			`),
		);

		const clip = onlyElement<Group>(doc);
		expect(clip.clipPathId).toBeDefined();
		expect(
			clip.childIds
				.filter((id) => id !== clip.clipPathId)
				.map((id) => (doc.objects[id] as Path).segments[0].end),
		).toEqual([{ x: 9, y: 0 }]);
	});

	it("should end a gradient block written in the source art of a plugin group before its result", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				10 0 L
				10 10 L
				Bb
				2 (Sunset) 0 0 90 1 1 0 0 1 0 0 1 Bg
				f
				0 BB
				U
				u
				20 0 m
				30 0 L
				30 10 L
				f
				U
				0 Ap
				u
				0 0 0 1 k
				0 0 m
				5 0 L
				5 5 L
				f
				U
				(Adobe Path Blends) 1 0 0 XP
			`),
			GRADIENT_SETUP,
		);

		const last = Object.values(doc.objects).findLast(
			(object) => object.type === "path",
		) as Path;
		expect(last.filters).toMatchObject([
			{ paramData: { params: { fill: { type: "solid" } } } },
		]);
	});

	it("should keep the transparency set in the art older versions read for the objects after it", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				4 2 L
				f
				U
				0 0.4 0 0 0 Xy
				9 () XW
				u
				0 1 0 0 0 Xy
				0 0 m
				4 0 L
				4 2 L
				f
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_f
				U
				0 0 m
				4 0 L
				4 2 L
				f
			`),
		);

		const paths = Object.values(doc.objects).filter(
			(object) => object.type === "path",
		);
		expect(paths.slice(1).map(({ opacity }) => opacity)).toEqual([1, 1]);
	});

	it.each([
		["BSCenteredWidthsArray", "0 /Real , 1 /Real , 0 /Real ,", "", 1, 1],
		[
			"BSLeftWidthsArray",
			"0 /Real , 0.75 /Real , 0 /Real ,",
			"/Array : 0 /Real , 0.25 /Real , 0 /Real , ; (BSRightWidthsArray) ,",
			1.5,
			0.5,
		],
	])("should import %s as one editable stroke", async (key, values, extra, side1, side2) => {
		const setup = strokedStyleSetup(`
			/Dictionary : /NotRecorded ,
			2 /Int (BSWidthSource) ,
			/Array : 0 /Real , 0.5 /Real , 1 /Real , ; (BSVariableWidthTValuesArray) ,
			/Array : ${values} ; (${key}) ,
			${extra}
			; (kAIBeautifulStrokesParamsDictKey) ,
		`);
		const outline = newerPathAfterOutline("1 (Stroked) XW");
		const rotation = `%_/ArtDictionary :
%_(0.129740) /String (BBAccumRotation) ,
%_;`;
		const siblings = ("0 Ae\n" + outline.replaceAll("%_", ""))
			.replace(
				"U",
				`U
${rotation}
6 () XW`,
			)
			.replace(
				"N",
				`N
${rotation}`,
			);
		for (const art of [outline, siblings]) {
			const doc = await parse(layer(art), setup);
			expect(onlyElement<Path>(doc)).toMatchObject({
				type: "path",
				strokeWidths: [
					{ t: 0, side1: 0, side2: 0 },
					{ t: 0.5, side1, side2 },
					{ t: 1, side1: 0, side2: 0 },
				],
			});
		}
	});

	it("should read the newer art's path without its brush", async () => {
		const doc = await parse(
			layer(
				newerPathAfterOutline("1 (Stroked) XW").replace(
					"%_N",
					"%_N\n%_(Pressure Brush) Xt 0 XD",
				),
			),
			strokedStyleSetup(),
		);

		expect(onlyElement<Path>(doc).type).toBe("path");
	});

	it("should keep the shape and paint of a path whose art style tweaks it", async () => {
		const doc = await parse(
			layer(newerPathAfterOutline("1 (Stroked) XW")),
			strokedStyleSetup().replace(
				"/BasicFilter :\n\t\t(Conduit Filter)",
				`/BasicFilter :
				(Adobe Scribble and Tweak) 1 0 /Filter ,
				1 /Visible ,
				/Dictionary : /NotRecorded ,
				21 /Real (horz) ,
				31 /Real (vert) ,
				; /Dict ;
				/Part ,
				/BasicFilter :
				(Conduit Filter)`,
			),
		);

		const path = onlyElement<Path>(doc);
		expect(path.segments.map(({ end }) => end)).toEqual([{ x: 4, y: 0 }]);
		expect(path.filters).toMatchObject([{ processor: "stroke" }]);
	});

	it("should draw a brush of an art style as the plain stroke it holds", async () => {
		const doc = await parse(
			layer(newerPathAfterOutline("1 (Stroked) XW")),
			strokedStyleSetup().replace(
				"(Stroke Style Filter)",
				"(Adobe Calligraphic Brush Tool)",
			),
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{ processor: "stroke" },
		]);
	});

	it("should read the newer group in place of the group older versions read", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_f
				%_U
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP,
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds.map((id) => doc.objects[id].type)).toEqual(["path"]);
		expect(group.filters ?? []).toHaveLength(0);
	});

	it("should read a deform effect as a mesh warp of the art it deforms", async () => {
		const doc = await parse(
			layer(deformGroup("%_0 0 m\n%_4 0 L\n%_4 2 L\n%_0 2 L\n%_f")),
		);

		const warp = onlyElement<MeshArtObject>(doc);
		expect(warp.type).toBe("mesh");
		expect(warp.childIds.map((id) => doc.objects[id].type)).toEqual(["path"]);
		// The envelope's corners take the corners of the source art's bounds,
		// moved under the envelope.
		expect(warp.vertices.map(({ x, y, src }) => [x, y, src.x, src.y])).toEqual([
			[0, 0, 8, 9],
			[20, 0, 12, 9],
			[20, 10, 12, 11],
			[0, 20, 8, 11],
		]);
		expect(warp.vertices[0].handles).toEqual({
			1: { x: 5, y: 0 },
			3: { x: 0, y: 5 },
		});
	});

	it("should keep what a deform effect made of a text", async () => {
		const doc = await parse(
			layer(
				deformGroup(
					"%_/AI11Text :\n%_0 /FreeUndo ,\n%_0 /FrameIndex ,\n%_0 /StoryIndex ,\n%_;",
				),
			),
			textDocumentSetup(shortTextDocument()),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds.map((id) => doc.objects[id].type)).toEqual(["path"]);
	});

	it("should warp a text with the bounds of its outlines in the source art", async () => {
		const doc = await parse(
			layer(
				deformGroup(
					[
						"%_u",
						"%_u",
						"%_0 0 m\n%_4 0 L\n%_4 2 L\n%_0 2 L\n%_f",
						"%_U",
						"%_/ArtDictionary :",
						"%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,",
						"%_;",
						"%_9 () XW",
						"%_/AI11Text :\n%_0 /FreeUndo ,\n%_0 /FrameIndex ,\n%_0 /StoryIndex ,\n%_;",
						"%_6 () XW",
						"%_U",
					].join("\n"),
				),
			),
			textDocumentSetup(shortTextDocument()),
		);

		const warp = onlyElement<MeshArtObject>(doc);
		expect(warp.type).toBe("mesh");
		expect(warp.childIds.map((id) => doc.objects[id].type)).toEqual(["text"]);
		expect(warp.vertices.map(({ src }) => [src.x, src.y])).toEqual([
			[8, 9],
			[12, 9],
			[12, 11],
			[8, 11],
		]);
	});

	it("should paint the shapes a plugin group makes with the group's art style", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				f
				U
				%_u
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_f
				%_U
				%_0 Ap
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_n
				%_U
				%_(Pathfinder Suite) 1 0 0 XP
				%_1 (Stroked) XW
				%_U
				1 (Plain) XW
			`),
			strokedStyleSetup() + PLAIN_STYLE_SETUP,
		);

		const paths = Object.values(doc.objects).filter(
			(object): object is Path => object.type === "path",
		);
		expect(paths.map(({ filters }) => filters)).toMatchObject([
			[{ processor: "stroke" }],
		]);
	});

	it("should place the stroke of a stroke offset inside the path its art style paints", async () => {
		const doc = await parse(
			layer(`
				0 0 0 1 K
				2 w
				0 0 m
				4 0 L
				4 4 L
				s
				1 (Stroked) XW
			`),
			strokedStyleSetup("1 /Bool (StrokeOffsetInside) ,").replace(
				"(Stroke Style Filter)",
				"(Adobe Stroke Offset)",
			),
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				processor: "stroke",
				paramData: {
					params: { brushSettings: { stroking: { align: "inside" } } },
				},
			},
		]);
	});

	it("should paint the outline of a group with the stroke of its art style over its contents", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				4 4 L
				f
				U
				1 (Stroked) XW
			`),
			strokedStyleSetup(),
		);

		expect(onlyElement<Group>(doc).filters).toMatchObject([
			{ processor: "content" },
			{ processor: "stroke" },
		]);
	});

	it("should paint the shapes a plugin group makes with the fill and stroke of a simple style", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_n
				%_U
				%_0 Ap
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_n
				%_U
				%_(Pathfinder Suite) 1 0 0 XP
				1 (Bubble) XW
			`),
			`
				%AI9_BeginArtStyles
				/KnownStyle :
				(Bubble) /Name ,
				/SimpleStyle :
				0 0 0 0 k
				2 w
				1 Bb
				2 (Sunset) 0 0 -24 1 1 0 0 1 0 0 1 Bg
				1 BB
				1 1 Xd
				/Paint ;
				/Def ;
				%AI9_EndArtStyles
				${GRADIENT_SETUP}
			`,
		);

		const [path] = Object.values(doc.objects).filter(
			(object): object is Path => object.type === "path",
		);
		expect(path.filters).toMatchObject([
			{ processor: "fill", paramData: { params: { fill: { type: "solid" } } } },
			{
				processor: "stroke",
				paramData: {
					params: { strokeColor: { type: "stroke-gradient" } },
				},
			},
		]);
	});

	it("should paint the shapes a plugin group makes with the paint set before its unnamed style", async () => {
		const doc = await parse(
			layer(`
				u
				0 0 m
				4 0 L
				f
				U
				%_u
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_f
				%_U
				%_0 Ap
				%_u
				%_0 0 m
				%_4 0 L
				%_4 2 L
				%_n
				%_U
				%_(Pathfinder Suite) 1 0 0 XP
				0 O
				0 0 1 0 k
				0 R
				1 0 0 0 K
				2 w
				1 1 Xd
				1 () XW
			`),
		);

		const paths = Object.values(doc.objects).filter(
			(object): object is Path => object.type === "path",
		);
		expect(paths.map(({ filters }) => filters)).toMatchObject([
			[{ processor: "fill" }, { processor: "stroke" }],
		]);
	});

	it("should leave out a text in the source art of a plugin group", async () => {
		const doc = await parse(
			layer(`
				%_u
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				%_U
				0 Ap
				u
				0 0 m
				4 0 L
				4 2 L
				f
				U
				9 () XW
				0 Ae
				(Adobe Deform Plugin) 1 0 0 XP
			`),
			textDocumentSetup(shortTextDocument()),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds.map((id) => doc.objects[id].type)).toEqual(["path"]);
	});

	it("should replace what the art wrote in place of a path's effects when its art style has none", async () => {
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				0 0 m
				4 0 L
				4 2 L
				n
				0 (Layered) XW
			`),
			LAYERED_STYLE_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toHaveLength(2);
	});

	it("should replace an unmarked group that holds the image of the styled path's effects", async () => {
		const doc = await parseData([
			LAYERED_STYLE_SETUP.split("\n")
				.map((line) => line.trim())
				.join("\n"),
			"\n%%EndSetup\n",
			`${LAYER_START}\nu\n`,
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 0 1 0 4 4 0 0\n",
			"%%BeginData: 5\nXI\n",
			Uint8Array.of(9, 8, 7),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"1 0 0 Xa\n0 0 m\n4 0 L\n4 2 L\nf\nU\n",
			"0 0 Xd\n6 () XW\n",
			"0 0 m\n4 0 L\n4 2 L\nn\n",
			"1 (Layered) XW\nLB\n",
		]);

		expect(onlyElement<Path>(doc).filters).toHaveLength(2);
		expect(doc.files).toHaveLength(0);
	});

	it("should keep an unmarked group of shapes before a styled path", async () => {
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				0 0 Xd
				6 () XW
				0 0 m
				4 0 L
				4 2 L
				n
				1 (Layered) XW
			`),
			LAYERED_STYLE_SETUP,
		);

		expect(doc.layers[0].elementIds.map((id) => doc.objects[id].type)).toEqual([
			"group",
			"path",
		]);
	});

	it("should replace what the art wrote in place of a text's effects, inside a group of its own", async () => {
		const doc = await parse(
			layer(`
				u
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				U
				9 () XW
				/AI11Text :
				0 /FreeUndo ,
				0 /FrameIndex ,
				0 /StoryIndex ,
				;
				1 (Outlined) XW
			`),
			OUTLINED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc).type).toBe("text");
	});

	it("should keep a text as one element when its effect cannot be drawn", async () => {
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				/AI11Text :
				0 /FreeUndo ,
				0 /FrameIndex ,
				0 /StoryIndex ,
				;
				1 (Extruded) XW
			`),
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Extruded").replace(
				"(Adobe Drop Shadow)",
				"(Adobe 3D Effect)",
			) + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc)).toMatchObject({ type: "text" });
	});

	it("should drop the group that draws a text's effects when it is marked with the text's story", async () => {
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(7504d2d1) /UnicodeString (AI24 TextStoryRawDataUUID) ,
				%_;
				6 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Extruded) XW
			`),
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Extruded").replace(
				"(Adobe Drop Shadow)",
				"(Adobe 3D Effect)",
			) + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc)).toMatchObject({ type: "text" });
	});

	it("should keep a text's fill when its effect cannot be drawn", async () => {
		const doc = await parse(
			layer(`
				u
				0 1 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				/AI11Text :
				0 /FreeUndo ,
				0 /FrameIndex ,
				0 /StoryIndex ,
				;
				1 (Boxed) XW
			`),
			BOXED_STYLE_SETUP.replace(
				"Adobe Shape Effects",
				"Adobe PSL Gaussian Blur",
			) + textDocumentSetup(shortTextDocument()),
		);

		const text = onlyElement<TextElement>(doc);
		expect(text.type).toBe("text");
		expect(text.visible).not.toBe(false);
		expect(text.filters).toMatchObject([
			{
				processor: "fill",
				paramData: {
					params: { fill: { type: "solid", color: { r: 0, g: 1, b: 0 } } },
				},
			},
			{ processor: "content" },
		]);
	});

	it("should keep a named character color when the style also has an effect", async () => {
		const textDocument = shortTextDocument().replace(
			"/0 0 /1 20.0",
			"/0 0 /1 20.0 /53 << /0 << /0 0 >> /5 (Boxed) >>",
		);
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
			`),
			BOXED_STYLE_SETUP + textDocumentSetup(textDocument),
		);

		expect(onlyElement<TextElement>(doc).defaultStyle.fill).toMatchObject({
			type: "solid",
			color: { r: 0, g: 1, b: 0 },
		});
	});

	it("should keep an explicit character color when its paint also names an art style", async () => {
		const textDocument = shortTextDocument().replace(
			"/0 0 /1 20.0",
			"/0 0 /1 20.0 /53 << /0 << /0 0 /1 [1 0] >> /5 (Boxed) >> /56 true",
		);
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
			`),
			BOXED_STYLE_SETUP + textDocumentSetup(textDocument),
		);

		expect(textRunsOf(doc)[0][0].style.fill).toMatchObject({
			type: "solid",
			color: { r: 0, g: 0, b: 0 },
		});
	});

	it("should keep a text's front fill when another fill becomes a background box", async () => {
		const colored = BOXED_STYLE_SETUP.replace(
			"\t/BasicFilter :\n\t(Conduit Filter)",
			`/BasicFilter :
			(Fill Style Filter) 0 0 /Filter ,
			1 /Visible ,
			/Dictionary : /NotRecorded ,
			/FillStyle : 0 O
			0.8 1 0.3 Xa
			/Def ;
			(FillStyle) ,
			; /Dict ;
			/Part ,
			/BasicFilter :
			(Conduit Filter)`,
		);
		const doc = await parse(
			layer(`
				Bb
				1 (Sunset) 0 0 0 1 1 0 0 1 0 0 1 Bg
				0 0 m
				10 0 L
				10 20 L
				0 20 L
				f
				0 BB
				0 0 0 0 k
				0 0 m
				10 0 L
				10 20 L
				0 20 L
				1 Bb
				1 (Sunset) 0 0 -135 1 1 0 0 1 0 0 1 Bg
				b
				2 BB
				u
				0 1 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Boxed) XW
			`),
			colored + GRADIENT_SETUP + textDocumentSetup(shortTextDocument()),
		);

		const [shadow, cushion, text] = doc.layers[0].elementIds.map(
			(id) => doc.objects[id],
		);
		expect((shadow as Path).filters).toMatchObject([
			{
				processor: "fill",
				paramData: { params: { fill: { type: "linear" } } },
			},
		]);
		expect((cushion as Path).filters).toMatchObject([
			{
				processor: "fill",
				paramData: {
					params: { fill: { type: "solid", color: { r: 1, g: 1, b: 1 } } },
				},
			},
			{
				processor: "stroke",
				paramData: { params: { strokeColor: { type: "stroke-gradient" } } },
			},
		]);
		expect(doc.layers[0].elementIds).toHaveLength(3);
		expect(text).toMatchObject({
			type: "text",
			filters: [
				{
					processor: "fill",
					subFilters: [
						{
							processor: "convert-to-shape",
							paramData: {
								params: { shape: "rectangle", sizeMode: "relative" },
							},
						},
					],
					paramData: {
						params: { fill: { type: "solid", color: { r: 0, g: 1, b: 0 } } },
					},
				},
				{ processor: "content" },
				{
					processor: "fill",
					paramData: {
						params: {
							fill: { type: "solid", color: { r: 0.8, g: 1, b: 0.3 } },
						},
					},
				},
			],
		});
	});

	it.each([
		{ shape: 0, expected: "rectangle", radius: 0 },
		{ shape: 1, expected: "rectangle", radius: 6 },
		{ shape: 2, expected: "ellipse", radius: 0 },
	])("should import shape conversion settings for shape $shape", async ({
		shape,
		expected,
		radius,
	}) => {
		const setup = BOXED_STYLE_SETUP.replace(
			"1 /Int (Shape) ,",
			`${shape} /Int (Shape) ,\n1 /Int (Absolute) ,\n40 /Real (AbsWidth) ,\n30 /Real (AbsHeight) ,\n6 /Real (CornerRadius) ,`,
		);
		const doc = await parse(
			layer(`
			u
			0 0 m 4 0 L 4 2 L f
			U
			%_/ArtDictionary :
			%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
			%_;
			9 () XW
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_0 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
			1 (Boxed) XW
		`),
			setup + textDocumentSetup(shortTextDocument()),
		);
		const text = onlyElement<TextElement>(doc);
		expect(text.filters).toMatchObject([
			{
				processor: "fill",
				subFilters: [
					{
						processor: "convert-to-shape",
						paramData: {
							params: {
								shape: expected,
								sizeMode: "absolute",
								width: 40,
								height: 30,
								cornerRadius: radius,
							},
						},
					},
				],
			},
			{ processor: "content" },
		]);
	});

	it("imports relative shape padding on both sides", async () => {
		const setup = BOXED_STYLE_SETUP.replace(
			"1 /Int (Shape) ,",
			"0 /Int (Shape) ,\n2 /Real (RelWidth) ,\n3 /Real (RelHeight) ,",
		);
		const doc = await parse(
			layer(`
			u
			0 0 m 4 0 L 4 2 L f
			U
			%_/ArtDictionary :
			%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
			%_;
			9 () XW
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_0 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
			1 (Boxed) XW
		`),
			setup + textDocumentSetup(shortTextDocument()),
		);
		const text = onlyElement<TextElement>(doc);
		expect(text.filters).toMatchObject([
			{
				subFilters: [
					{
						paramData: {
							params: { sizeMode: "relative", width: 4, height: 6 },
						},
					},
				],
			},
			{ processor: "content" },
		]);
	});

	it("preserves the order of shape and path offset effects on a fill", async () => {
		const setup = BOXED_STYLE_SETUP.replace(
			"(Fill Style Filter) 0 0 /Filter ,",
			`(Adobe Offset Path) 1 0 /Filter ,
			1 /Visible ,
			/Dictionary : /NotRecorded ,
			2 /Real (ofst) ,
			; /Dict ;
			/Part ,
			/BasicFilter :
			(Fill Style Filter) 0 0 /Filter ,`,
		);
		const doc = await parse(
			layer(`
			u
			0 0 m 4 0 L 4 2 L f
			U
			%_/ArtDictionary :
			%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
			%_;
			9 () XW
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_0 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
			1 (Boxed) XW
		`),
			setup + textDocumentSetup(shortTextDocument()),
		);
		const text = onlyElement<TextElement>(doc);
		expect(text.filters).toMatchObject([
			{
				subFilters: [
					{ processor: "convert-to-shape" },
					{ processor: "path-offset" },
				],
			},
			{ processor: "content" },
		]);
	});

	it("should paint a path with its art style in place of what the art wrote for its effects", async () => {
		const blurred = LAYERED_STYLE_SETUP.replace(
			"/BasicFilter :\n\t(Stroke Style Filter) 0 0 /Filter ,",
			`/BasicFilter :
			(Adobe PSL Gaussian Blur) 1 0 /Filter ,
			1 /Visible ,
			;
			/Part ,
			/BasicFilter :
			(Stroke Style Filter) 0 0 /Filter ,`,
		);
		const doc = await parse(
			layer(`
				u
				1 0 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				U
				%_/ArtDictionary :
				%_(Adobe Art Converters) /String (AI Conversion Filter Result) ,
				%_;
				9 () XW
				0 0 m
				4 0 L
				4 2 L
				n
				0 (Layered) XW
			`),
			blurred,
		);

		expect(onlyElement<Path>(doc).filters?.length).toBeGreaterThan(0);
	});

	it("should replace the one fill the art wrote with its art style's two", async () => {
		const doc = await parse(
			layer(`
				0 1 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				0 (Layered) XW
			`),
			LAYERED_STYLE_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toHaveLength(2);
	});

	it("should blur only the fill that owns the Gaussian blur", async () => {
		const setup = LAYERED_STYLE_SETUP.replace(
			"/BasicFilter :\n\t(Blend Style Filter) 0 0 /Filter ,",
			`/BasicFilter :
			(Adobe PSL Gaussian Blur) 1 0 /Filter ,
			1 /Visible ,
			/Dictionary : /NotRecorded ,
			7 /Real (blur) ,
			; /Dict ;
			;
			/Part ,
			/BasicFilter :
			(Blend Style Filter) 0 0 /Filter ,`,
		);
		const doc = await parse(
			layer("0 0 m\n4 0 L\n4 2 L\nf\n0 (Layered) XW"),
			setup,
		);

		const filters = onlyElement<Path>(doc).filters;
		expect(filters).toHaveLength(2);
		expect(filters?.[0]).not.toHaveProperty("subFilters");
		expect(filters?.[1]).toMatchObject({
			subFilters: [
				{ processor: "blur", paramData: { params: { radius: 14 } } },
			],
		});
	});

	it("should keep the paint the art wrote for a path whose art style has one fill", async () => {
		const doc = await parse(
			layer(`
				0 1 0 Xa
				0 0 m
				4 0 L
				4 2 L
				f
				0 (Ink) XW
			`),
			textDocumentSetup(""),
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{ paramData: { params: { fill: { color: { r: 0, g: 1, b: 0 } } } } },
		]);
	});

	it("should give a text its art style's stack and drop the art that stood in for it", async () => {
		const textDocument = shortTextDocument();
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				1 1 l
				S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				6 () XW
				U
				6 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Outlined) XW
			`),
			OUTLINED_STYLE_SETUP + textDocumentSetup(textDocument),
		);

		const text = onlyElement<TextElement>(doc);
		expect(text.type).toBe("text");
		// From the back: the characters, the white fill with its outline moved
		// out by 2, and the red fill.
		expect(text.filters).toMatchObject([
			{ processor: "content" },
			{
				processor: "fill",
				paramData: { params: { fill: { color: { r: 1, g: 1, b: 1 } } } },
				subFilters: [
					{
						processor: "path-offset",
						paramData: { params: { offset: 2, joinType: "round" } },
					},
				],
			},
			{
				processor: "fill",
				paramData: { params: { fill: { color: { r: 1, g: 0, b: 0 } } } },
			},
		]);
	});

	it("should give a text the drop shadow its art style casts from the whole object", async () => {
		const shadow = `
			/BasicFilter :
			(Adobe Drop Shadow) 1 0 /Filter ,
			1 /Visible ,
			/Dictionary : /NotRecorded ,
			/FillStyle : 0 O
			0 0 1 Xa
			/Def ;
			(sclr) ,
			0 /Int (csrc) ,
			0.25 /Real (opac) ,
			1 /Int (blnd) ,
			3 /Real (vert) ,
			2 /Real (horz) ,
			8 /Real (blur) ,
			; /Dict ;
			/Part ,
			/BasicFilter :
			(Blend Style Filter) 0 0 /Filter ,
		`;
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				1 1 l
				S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				6 () XW
				U
				6 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Outlined) XW
			`),
			OUTLINED_STYLE_SETUP.replace(
				/\/BasicFilter :\s+\(Blend Style Filter\) 0 0 \/Filter ,/,
				shadow,
			) + textDocumentSetup(shortTextDocument()),
		);

		const text = onlyElement<TextElement>(doc);
		expect(text.filters?.at(-1)).toMatchObject({
			processor: "drop-shadow",
			blendMode: "multiply",
			paramData: {
				params: {
					offsetX: 2,
					// The effect counts down the page; the document's y runs up.
					offsetY: -3,
					blurRadius: 8,
					shadowOpacity: 0.25,
					shadowColor: { r: 0, g: 0, b: 1 },
				},
			},
		});
	});

	it("should give a text written for newer versions the art style named behind it", async () => {
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				%_/ArtDictionary :
				%_;
				%_9 () XW
				%_1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc).filters).toMatchObject([
			{ processor: "content" },
			{ processor: "drop-shadow" },
		]);
	});

	it("should leave a text written for newer versions without the art style of the art after it", async () => {
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				%_6 () XW
				%_0 0 m
				%_10 0 l
				%_10 10 l
				%_n
				%_1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		const text = Object.values(doc.objects).find(
			(object): object is TextElement => object.type === "text",
		);
		expect(text?.filters).toMatchObject([{ processor: "content" }]);
	});

	it("should turn a text by the 3D rotate effect of its art style", async () => {
		const rotated = SHADOWED_STYLE_SETUP.replaceAll(
			"Shadowed",
			"Rotated",
		).replace(
			/\(Adobe Drop Shadow\) 1 0 \/Filter ,[\s\S]*?; \/Dict ;/,
			`(Adobe 3D Effect) 1 0 /Filter ,
			1 /Visible ,
			/Dictionary : /NotRecorded ,
			2 /Int (effectStyle) ,
			5 /Real (rotX) ,
			-20 /Real (rotY) ,
			3 /Real (rotZ) ,
			37 /Real (cameraPerspective) ,
			; /Dict ;`,
		);
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Rotated) XW
			`),
			rotated + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc).filters).toMatchObject([
			{ processor: "content" },
			{
				processor: "3d-rotate",
				paramData: {
					params: { rotateX: 5, rotateY: -20, rotateZ: 3, perspective: 37 },
				},
			},
		]);
	});

	it("should keep the colors of a text whose art style only casts a drop shadow", async () => {
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				1 1 l
				S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				6 () XW
				U
				6 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		// The run keeps its own black over the shadow's gray, and the stand-in
		// that drew the shadow for older versions goes.
		const text = onlyElement<TextElement>(doc);
		expect(text.content.paragraphs[0].runs[0].style.fill).toMatchObject({
			color: { r: 0, g: 0, b: 0 },
		});
		expect(text.filters).toMatchObject([
			{ processor: "content" },
			{ processor: "drop-shadow" },
		]);
	});

	it("keeps styled text when its style is applied twice", async () => {
		const doc = await parse(
			layer(`
				u
				u
				0 0 m 1 1 l S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				U
				U
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Shadowed) XW
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc).filters).toMatchObject([
			{ processor: "content" },
			{ processor: "drop-shadow" },
		]);
	});

	it("should keep a text as one element when its stand-in has an unsupported effect", async () => {
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				1 1 l
				S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				6 () XW
				U
				6 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Extruded) XW
			`),
			SHADOWED_STYLE_SETUP.replaceAll("Shadowed", "Extruded").replace(
				"(Adobe Drop Shadow)",
				"(Adobe 3D Effect)",
			) + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc)).toMatchObject({ type: "text" });
	});

	it("should not paint the texts of a group in the color of its style's drop shadow", async () => {
		const doc = await parse(
			layer(`
				u
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				U
				9 () XW
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		const group = onlyElement<Group>(doc);
		const text = doc.objects[group.childIds[0]] as TextElement;
		expect(text.content.paragraphs[0].runs[0].style.fill).toMatchObject({
			color: { r: 0, g: 0, b: 0 },
		});
	});

	it("should keep a group that clips art next to another text's stand-in", async () => {
		const doc = await parse(
			layer(`
				u
				q
				0 0 m
				5 0 L
				5 5 L
				h
				W
				n
				1 0 0 Xa
				0 0 m
				9 9 L
				f
				Q
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				U
				9 () XW
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		// A stand-in never clips, so the group is art of its own and stays.
		const [groupId, textId] = doc.layers[0].elementIds;
		expect(doc.objects[groupId].type).toBe("group");
		expect(doc.objects[textId].type).toBe("text");
	});

	it("should read newer art that holds a text and a shape in place of its older group", async () => {
		const doc = await parse(
			layer(`
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				1 0 0 Xa
				0 0 m
				9 9 L
				f
				U
				9 () XW
				%_u
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				%_6 () XW
				%_1 0 0 Xa
				%_0 0 m
				%_9 9 L
				%_f
				%_U
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		const group = onlyElement<Group>(doc);
		const [text, path] = group.childIds.map((id) => doc.objects[id]);
		expect(path.type).toBe("path");
		expect((text as TextElement).filters).toMatchObject([
			{ processor: "content" },
		]);
	});

	it("should give a text read from newer art with a shape the style named behind it", async () => {
		const doc = await parse(
			layer(`
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				1 0 0 Xa
				0 0 m
				9 9 L
				f
				U
				9 () XW
				%_u
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				%_1 (Outlined) XW
				%_1 0 0 Xa
				%_0 0 m
				%_9 9 L
				%_f
				%_U
				1 (Shadowed) XW
			`),
			OUTLINED_STYLE_SETUP +
				SHADOWED_STYLE_SETUP +
				textDocumentSetup(shortTextDocument()),
		);

		const group = onlyElement<Group>(doc);
		const [text, path] = group.childIds.map((id) => doc.objects[id]);
		expect(path.type).toBe("path");
		expect((text as TextElement).filters).toMatchObject([
			{ processor: "content" },
			{ processor: "fill" },
			{ processor: "fill" },
		]);
	});

	it("should drop a stand-in that outlines the text after the text older versions read", async () => {
		const doc = await parse(
			layer(`
				u
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				0 0 m
				5 5 l
				f
				U
				9 () XW
				/AI11Text :
				0 /FreeUndo ,
				0 /FrameIndex ,
				0 /StoryIndex ,
				;
				1 (Shadowed) XW
			`),
			SHADOWED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		expect(onlyElement<TextElement>(doc).filters).toMatchObject([
			{ processor: "content" },
			{ processor: "drop-shadow" },
		]);
	});

	it.each([
		[
			"a shape with a notch",
			"0 0 0 0 40 0 40 0 40 0 40 0 40 10 40 10 40 10 40 10 30 10 30 10 30 10 30 10 30 20 30 20 30 20 30 20 0 20 0 20",
			true,
		],
		[
			"a rectangle",
			"0 0 0 0 40 0 40 0 40 0 40 0 40 20 40 20 40 20 40 20 0 20 0 20",
			false,
		],
	])("should flow an area text inside its frame when the frame is %s", async (_, framePath, isShaped) => {
		const textDocument = shortTextDocument().replace(
			"<< /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >>",
			`<< /0 << /1 << /0 [ ${framePath} ] >> /2 << /0 1 /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >>`,
		);
		const doc = await parse(
			layer(`
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_/Art :
				%_X=
				%_0 0 m
				%_40 0 L
				%_40 -20 L
				%_0 -20 L
				%_N
				%_X+
				%_; /ConfiningPath ,
				%_;
			`),
			textDocumentSetup(textDocument),
		);

		const text = Object.values(doc.objects).find(
			(object): object is TextElement => object.type === "text",
		);
		const frame = Object.values(doc.objects).find(
			({ type }) => type === "path",
		);
		expect(text?.axisBinding).toEqual(
			isShaped ? { mode: "inShape", pathObjectId: frame?.id } : undefined,
		);
	});

	it("should drop the art that stands in for an area text, whose frame comes between the two", async () => {
		const doc = await parse(
			layer(`
				u
				u
				0 0 m
				1 1 l
				S
				U
				9 () XW
				u
				/AI11Text :
				1 /FreeUndo ,
				0 /FrameIndex ,
				7 /StoryIndex ,
				;
				9 () XW
				U
				6 () XW
				U
				6 () XW
				0 0 m
				9 0 L
				9 9 L
				n
				%_/AI11Text :
				%_0 /FreeUndo ,
				%_0 /FrameIndex ,
				%_0 /StoryIndex ,
				%_;
				1 (Outlined) XW
			`),
			OUTLINED_STYLE_SETUP + textDocumentSetup(shortTextDocument()),
		);

		const types = doc.layers[0].elementIds.map((id) => doc.objects[id].type);
		expect(types).toEqual(["path", "text"]);
	});

	it("should read a newer-version text in place of the art that stands in for it", async () => {
		const doc = await parseTextDocument(shortTextDocument());

		expect(onlyElement<TextElement>(doc).type).toBe("text");
	});

	it("should hang a vertical line from the point of its frame", async () => {
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /1 2 /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		expect(text.layout.writingMode).toBe("vertical-rl");
		// The frame point, (110 - 1000, 800 - 80), is the middle of the top of
		// the first character's 20-unit em box. The element sits at that
		// character's left edge and baseline.
		expect(text.x).toBeCloseTo(-900);
		expect(text.y).toBeCloseTo(702.4);
	});

	it("should keep the skew and the scale of a text frame", async () => {
		// The frame matrix leans the text to the right and squashes its height.
		const textDocument = `
			/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
			/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.5 0.8 0.0 0.0 ] >> >> >> ] >> >>
			/1 << /1 [ <<
				/0 << /0 (${utf16("Hi\r")})
					/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
					/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
				/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
			>> ] /2 << >> /3 << >> >>
		`;
		const doc = await parseTextDocument(textDocument);

		const text = onlyElement<TextElement>(doc);
		const { rotation, scaleX, scaleY, skewX, x, y } = text.transform;
		expect(rotation).toBeCloseTo(0);
		expect(scaleX).toBeCloseTo(1);
		expect(scaleY).toBeCloseTo(0.8);
		// A point above the baseline moves right, which the canvas, running
		// down, reads as a negative shear.
		expect(scaleY * Math.tan(skewX ?? 0)).toBeCloseTo(-0.5);
		// The transform leaves the frame point where it is.
		expect(text.x - 0.5 * text.y + x).toBeCloseTo(text.x);
		expect(0.8 * text.y + y).toBeCloseTo(text.y);
	});

	it("should apply the transparency written after a group to that group", async () => {
		const doc = await parse(
			layer(`
				u
				0 1 0 0 0 Xy
				0 0 m
				10 0 l
				S
				U
				1 0.5 1 2 0 Xy
				6 () XW
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group).toMatchObject({ opacity: 0.5, blendMode: "multiply" });
		expect(doc.objects[group.childIds[0]]).toMatchObject({ opacity: 1 });
	});

	it("should carry the transparency written after a group on to the objects that follow", async () => {
		const doc = await parse(
			layer(`
				u
				0 0.4 0 0 0 Xy
				0 0 m
				10 0 l
				S
				U
				0 1 0 0 0 Xy
				0 0 m
				5 5 l
				S
			`),
		);

		// The group's own value resets what its translucent child left behind.
		const [, pathId] = doc.layers[0].elementIds;
		expect(doc.objects[pathId]).toMatchObject({
			opacity: 1,
			blendMode: "normal",
		});
	});

	it("should make the path marked for clipping the clip shape of its group", async () => {
		const doc = await parse(
			layer(`
				q
				0 0 m
				10 0 L
				10 10 L
				h
				W
				n
				2 2 m
				8 8 l
				S
				Q
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds).toHaveLength(2);
		expect(group.clipPathId).toBe(group.childIds.at(-1));
		expect((doc.objects[group.clipPathId!] as Path).filters).toEqual([]);
	});

	it("should clip the whole clip scope by a shape written after the content in its own group", async () => {
		const doc = await parse(
			layer(`
				q
				2 2 m
				8 8 l
				S
				u
				*u
				0 0 m
				10 0 L
				10 10 L
				h
				W
				n
				*U
				U
				Q
			`),
		);

		const group = onlyElement<Group>(doc);
		const [content, clip] = group.childIds.map((id) => doc.objects[id] as Path);
		expect(group.childIds).toHaveLength(2);
		expect(group.clipPathId).toBe(clip.id);
		expect(clip.segments).toHaveLength(3);
		expect(content.segments).toHaveLength(1);
	});

	it("should clip a plain group by the path marked for clipping inside it", async () => {
		const doc = await parse(
			layer(`
				u
				2 2 m
				8 8 l
				S
				0 0 m
				10 0 L
				10 10 L
				h
				W
				n
				U
			`),
		);

		const group = onlyElement<Group>(doc);
		expect(group.childIds).toHaveLength(2);
		expect(group.clipPathId).toBe(group.childIds.at(-1));
		expect((doc.objects[group.clipPathId!] as Path).segments).toHaveLength(3);
	});

	it("should move a clip shape's own paint to copies under and over the content", async () => {
		const doc = await parse(
			layer(`
				q
				1 0 0 0 k
				0 1 0 0 K
				0 0 m
				10 0 L
				10 10 L
				h
				W
				b
				2 2 m
				8 8 l
				S
				Q
			`),
		);

		const [groupId, strokeId] = doc.layers[0].elementIds;
		const group = doc.objects[groupId] as Group;
		const [fill, content, clip] = group.childIds.map(
			(id) => doc.objects[id] as Path,
		);
		expect(group.clipPathId).toBe(clip.id);
		expect(clip.filters).toEqual([]);
		expect(fill.filters).toMatchObject([{ processor: "fill" }]);
		expect(fill.segments).toEqual(clip.segments);
		expect(content.segments).toHaveLength(1);
		expect((doc.objects[strokeId] as Path).filters).toMatchObject([
			{ processor: "stroke" },
		]);
	});

	it("should merge the sub-paths of a compound path into one path", async () => {
		const doc = await parse(
			layer(`
				*u
				0 0 m
				10 0 L
				10 10 L
				f
				2 2 m
				4 2 L
				4 4 L
				f
				*U
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.segments.filter((s) => s.isMoved)).toHaveLength(2);
		expect(path.segments.filter((s) => s.isClosed)).toHaveLength(2);
		expect(path.filters).toHaveLength(1);
	});

	it("should merge the sub-paths a compound path holds in a group", async () => {
		const doc = await parse(
			layer(`
				*u
				u
				0 0 m
				10 0 L
				10 10 L
				f
				2 2 m
				4 2 L
				4 4 L
				f
				U
				9 () XW
				6 6 m
				8 6 L
				8 8 L
				f
				*U
			`),
		);

		const path = onlyElement<Path>(doc);
		expect(path.segments.filter((s) => s.isMoved)).toHaveLength(3);
		expect(path.segments.filter((s) => s.isClosed)).toHaveLength(3);
	});

	it("should lay a compound path's gradient over all of its sub-paths", async () => {
		const doc = await parse(
			layer(`
				*u
				0 0 m
				20 0 L
				20 20 L
				0 20 L
				F
				5 5 m
				Bb
				5 (Sunset) 0 5 0 10 1 0 0 1 0 0 1 Bg
				10 0 0 -4 5 12 Xm
				15 5 L
				15 15 L
				5 15 L
				f
				0 BB
				*U
			`),
			GRADIENT_SETUP,
		);

		expect(onlyElement<Path>(doc).filters).toMatchObject([
			{
				paramData: {
					params: { fill: { type: "linear", x1: 0.25, y1: 0.5, x2: 0.75 } },
				},
			},
		]);
	});

	it("should skip an embedded image it cannot read without running its bytes as operators", async () => {
		const doc = await parse(
			layer(`
				%AI5_BeginRaster
				%%BeginData: 12
				XI
				0 0 m
				f
				%%EndData
				%AI5_EndRaster
				0 0 m
				5 5 l
				S
			`),
		);

		expect(doc.layers[0].elementIds).toHaveLength(1);
	});

	it("should embed an image with its alpha channel where its matrix places it", async () => {
		const doc = await parseData(
			[
				"%%EndSetup\n",
				`${LAYER_START}\n`,
				"%AI5_BeginRaster\n() 1 XG\n/DeviceRGB XN\n",
				"[ 0.5 0 0 0.5 10 20 ] 2 1 0 Xh\n",
				"[ 0.5 0 0 0.5 10 20 ] 0 0 2 1 2 1 8 3 1 17 1 0 4 4 0 0\n",
				"%%BeginData: 9\nXI\n",
				Uint8Array.of(255, 0, 0, 0, 0, 255),
				Uint8Array.of(255, 128),
				"\n%%EndData\n%AI5_EndRaster\nN\n1 () XW\nLB\n",
			],
			1,
		);

		const image = onlyElement<ImageObject>(doc);
		expect(image).toMatchObject({
			type: "image",
			x: 10.5,
			y: 19.75,
			width: 1,
			height: 0.5,
		});
		expect(doc.files).toHaveLength(1);
		expect(image.fileUid).toBe(doc.files[0].uid);
		expect([...doc.files[0].bin]).toEqual([255, 0, 0, 255, 0, 0, 255, 128]);
	});

	it("should import an image whose header follows other values", async () => {
		const doc = await parseData(
			[
				"%%EndSetup\n",
				`${LAYER_START}\n`,
				"%AI5_BeginRaster\n() 1 XG\n/DeviceRGB XN\n",
				"3600 3600 [1 0 0 1 0 1] 0 0 1 1 1 1 8 3 1 17 1 0 4 4 0 0\n",
				"%%BeginData: 6\nXI\n",
				Uint8Array.of(255, 0, 0, 128),
				"\n%%EndData\n%AI5_EndRaster\nN\nLB\n",
			],
			1,
		);

		expect(onlyElement<ImageObject>(doc).type).toBe("image");
		expect([...doc.files[0].bin]).toEqual([255, 0, 0, 128]);
	});

	it("should convert the ink values of a CMYK image to RGB", async () => {
		const doc = await parseData([
			"%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n() 1 XG\n/DeviceCMYK XN\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 4 0 2 1 0 4 4 0 0\n",
			"%%BeginData: 7\nXI\n",
			Uint8Array.of(0, 255, 255, 0),
			"\n%%EndData\n%AI5_EndRaster\nN\nLB\n",
		]);

		expect([...doc.files[0].bin]).toEqual([255, 0, 0, 255]);
	});

	it("should keep an image whose art dictionary holds binary data", async () => {
		const doc = await parseData([
			"%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n() 1 XG\n/DeviceCMYK XN\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 4 0 2 1 0 4 4 0 0\n",
			"%%BeginData: 7\nXI\n",
			Uint8Array.of(0, 255, 255, 0),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"%_/ArtDictionary :\n%_/Binary : /ASCII85Decode ,\n",
			"%4?n(0@:O(aF<G%(B5)6H\n%_+<VdL~>\n",
			"%_; (AI12 Placed XMP Data) ,\n%_;\n%_\nLB\n",
		]);

		expect(onlyElement<ImageObject>(doc).type).toBe("image");
	});

	it("should link the source image using its absolute path before the relative path", async () => {
		const sourcePath = "/art/assets/image.png";
		const resolvePlacedImage = vi.fn(async (path: string) =>
			path === sourcePath
				? {
						file: new File([Uint8Array.of(1, 2, 3)], "image.png", {
							type: "image/png",
						}),
						sourcePath,
					}
				: null,
		);
		const doc = await parseData(
			[
				`%%EndSetup
${LAYER_START}
%AI5_BeginPlace
[ 0.5 0 0 -0.5 -40 120 ] 100 200 140 220 4 4 0
(${sourcePath})\`
(image.png)
%AI5_EndPlace
LB
`,
			],
			3,
			naiveCmykToRgb,
			resolvePlacedImage,
		);

		expect(resolvePlacedImage.mock.calls).toEqual([[sourcePath]]);
		const image = onlyElement<ImageObject>(doc);
		expect(image).toMatchObject({ width: 20, height: 10, x: 20, y: 15 });
		expect(doc.files).toMatchObject([
			{ uid: image.fileUid, sourcePath, type: "image/png" },
		]);
		expect([...doc.files[0].bin]).toEqual([1, 2, 3]);
	});

	it.each([
		{ resolvePlacedImage: null },
		{ resolvePlacedImage: async () => null },
	])("should use a placed image preview when its source is unavailable", async ({
		resolvePlacedImage,
	}) => {
		const doc = await parseData(
			[
				"%%EndSetup\n",
				`${LAYER_START}\n`,
				"%AI5_BeginPlace\n%%FileType: 1\n",
				// The matrix takes the box corner (100, 200) to (10, 20) and runs
				// down the page as the box's y grows.
				"[ 0.5 0 0 -0.5 -40 120 ] 100 200 140 220 4 4 0\n(image.png)`\n",
				"%AI26_BeginPlacedObjectPreview\n2 1 8 32 17 ",
				Uint8Array.of(255, 1, 2, 3, 128, 10, 13, 37),
				"\n%AI26_EndPlacedObjectPreview\n%AI5_EndPlace\nLB\n",
			],
			3,
			naiveCmykToRgb,
			resolvePlacedImage,
		);

		const image = onlyElement<ImageObject>(doc);
		expect(image).toMatchObject({ width: 20, height: 10, x: 20, y: 15 });
		// The half transparent pixel's color is stored premultiplied.
		expect([...doc.files[0].bin]).toEqual([1, 2, 3, 255, 20, 26, 74, 128]);
	});

	it("should give an image the transparency written after it", async () => {
		const doc = await parse(
			layer(`
				%AI5_BeginPlace
				[ 0.5 0 0 -0.5 -40 120 ] 100 200 140 220 4 4 0
				(image.png)\`
				%AI5_EndPlace
				2 0.5 0 0 0 Xy
				0 0 m
				5 5 l
				S
			`),
		);

		// The path after it carries on with the same transparency.
		const [image, path] = doc.layers[0].elementIds.map((id) => doc.objects[id]);
		expect(image).toMatchObject({ opacity: 0.5, blendMode: "screen" });
		expect(path).toMatchObject({ opacity: 0.5, blendMode: "screen" });
	});

	it("should show a placeholder where a linked image keeps no preview", async () => {
		const doc = await parse(
			layer(`
				%AI5_BeginPlace
				[ 0.5 0 0 -0.5 -40 120 ] 100 200 140 220 4 4 0
				(image.png)\`
				%AI5_EndPlace
			`),
		);

		const placeholder = onlyElement<Path>(doc);
		expect(placeholder.name).toBe("Missing linked image");
		expect(placeholder.segments.filter((s) => s.isMoved)).toHaveLength(3);
		expect(placeholder.segments.slice(0, 4).map((s) => s.end)).toEqual([
			{ x: 30, y: 20 },
			{ x: 30, y: 10 },
			{ x: 10, y: 10 },
			{ x: 10, y: 20 },
		]);
		expect(placeholder.filters).toMatchObject([
			{ processor: "fill" },
			{ processor: "stroke" },
		]);
	});

	it("should read an embedded image inside an opacity mask", async () => {
		const doc = await parseData([
			"%%EndSetup\n",
			`${LAYER_START}\n`,
			"0 0 m\n10 0 L\n10 10 L\nf\n",
			"%_/ArtDictionary :\n%_/Mask :\n%_%AI5_BeginRaster\n",
			"%_[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 2 1 0 4 4 0 0\n",
			"%_%%BeginData: 6\nXI\n",
			Uint8Array.of(9, 8, 7),
			"\n%_%%EndData\n%_%AI5_EndRaster\n",
			"%_1 /Bool (Clipping) ,\n%_; (AI9_Mask) ,\n%_;\n%_\nLB\n",
		]);

		const path = onlyElement<Path>(doc);
		expect(doc.objects[path.mask?.elementIds[0] ?? ""]).toMatchObject({
			type: "image",
		});
		expect([...doc.files[0].bin]).toEqual([9, 8, 7, 255]);
	});

	it("should skip an image whose data does not add up to its described size", async () => {
		const doc = await parseData([
			"%%EndSetup\n",
			`${LAYER_START}\n`,
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 2 2 2 2 8 3 0 2 1 0 4 4 0 0\n",
			"%%BeginData: 6\nXI\n",
			Uint8Array.of(1, 2, 3),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
			"0 0 m\n5 5 l\nS\nLB\n",
		]);

		expect(doc.files).toHaveLength(0);
		expect(onlyElement<Path>(doc).type).toBe("path");
	});

	it("should convert CMYK colors and images with the converter it is given", async () => {
		const printed = () => new Uint8ClampedArray([10, 20, 30]);
		const doc = await parseData(
			[
				"%%EndSetup\n",
				`${LAYER_START}\n`,
				"0 0 0 1 k\n0 0 m\n5 0 L\n5 5 L\nf\n",
				"%AI5_BeginRaster\n",
				"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 4 1 2 1 0 4 4 0 0\n",
				"%%BeginData: 7\nXI\n",
				Uint8Array.of(0, 0, 0, 255),
				// An alpha plane follows the inks in a later write.
				Uint8Array.of(128),
				"\n%%EndData\n%AI5_EndRaster\nN\nLB\n",
			],
			1,
			printed,
		);

		const [path] = doc.layers[0].elementIds.map((id) => doc.objects[id]);
		expect((path as Path).filters).toMatchObject([
			{
				paramData: {
					params: {
						fill: { color: { r: 10 / 255, g: 20 / 255, b: 30 / 255 } },
					},
				},
			},
		]);
		expect([...doc.files[0].bin]).toEqual([10, 20, 30, 128]);
	});

	it("should share one file between images with the same pixels", async () => {
		const raster = [
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 2 1 0 4 4 0 0\n",
			"%%BeginData: 6\nXI\n",
			Uint8Array.of(1, 2, 3),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
		];
		const doc = await parseData([
			"%%EndSetup\n",
			`${LAYER_START}\n`,
			...raster,
			...raster,
			"LB\n",
		]);

		const [first, second] = doc.layers[0].elementIds.map(
			(id) => doc.objects[id] as ImageObject,
		);
		expect(doc.files).toHaveLength(1);
		expect(second.fileUid).toBe(first.fileUid);
	});

	it("should hold the reading back only once the encoder is full", async () => {
		const releases: (() => void)[] = [];
		const parser = new AiArtParser(
			(pixels) =>
				new Promise((resolve) => {
					releases.push(() => resolve(new Uint8Array(pixels.color)));
				}),
			naiveCmykToRgb,
			2,
		);
		const raster = (value: number) => [
			"%AI5_BeginRaster\n",
			"[ 1 0 0 1 0 1 ] 0 0 1 1 1 1 8 3 0 2 1 0 4 4 0 0\n",
			"%%BeginData: 6\nXI\n",
			Uint8Array.of(value, value, value),
			"\n%%EndData\n%AI5_EndRaster\nN\n",
		];
		const write = async (parts: (string | Uint8Array)[]) =>
			parser.write(
				new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()),
			);

		await write(["%%EndSetup\n", `${LAYER_START}\n`, ...raster(1)]);
		await parser.flush();

		await write(raster(2));
		let resumed = false;
		const flushed = parser.flush().then(() => {
			resumed = true;
		});
		await Promise.resolve();
		expect(resumed).toBe(false);

		releases[0]();
		await flushed;
		releases[1]();
		expect((await parser.finish()).files).toHaveLength(2);
	});

	it("should skip image data announced behind the newer-version prefix", async () => {
		const doc = await parse(
			layer(`
				%_%AI5_BeginRaster
				%_%%BeginData: 12
				XI
				0 0 m
				f
				0 0 m
				9 9 l
				S
				%_%AI5_EndRaster
				0 0 m
				5 5 l
				S
			`),
		);

		expect(doc.layers[0].elementIds).toHaveLength(1);
	});

	it("should read the same document however the data is split into chunks", async () => {
		const art = layer(`
			%AI5_BeginRaster
			%%BeginData: 12
			XI
			0 0 m
			f
			%%EndData
			%AI5_EndRaster
			0 0 0 0 1 0.5 0.25 Xa
			0 0 m
			10 0 L
			10 5 15 10 10 10 C
			f
		`);

		const whole = onlyElement<Path>(await parse(art));
		const split = onlyElement<Path>(await parse(art, "", 3, "\r\n"));

		expect(split.segments).toEqual(whole.segments);
		expect(split.segments).toHaveLength(3);
	});

	it("should read artboards and look at the first one", async () => {
		const doc = await parse(
			"",
			`
			%_/Dictionary :
			%_100 -200 /RealPointRelToROrigin
			%_ (PositionPoint2) ,
			%_0 0 /RealPointRelToROrigin
			%_ (PositionPoint1) ,
			%_(Cover) /UnicodeString (Name) ,
			%_; ,
			%_; (ArtboardArray) ,
		`,
		);

		expect(doc.artboards).toMatchObject([
			{ name: "Cover", x: 50, y: -100, width: 100, height: 200 },
		]);
		expect(doc.viewport).toMatchObject({ x: 50, y: -100 });
	});

	it("should fall back to the crop box when the file has no artboards", async () => {
		const doc = await parse("", "%AI3_Cropmarks: 0 0 612 792");

		expect(doc.artboards).toMatchObject([
			{ x: 306, y: 396, width: 612, height: 792 },
		]);
	});
});

async function parse(
	art: string,
	setup = "",
	chunkSize = Number.POSITIVE_INFINITY,
	newline = "\n",
) {
	const lines = `${setup}\n%%EndSetup\n${art}`
		.split("\n")
		.map((line) => line.trim());
	return parseData([lines.join(newline)], chunkSize);
}

/** Parses text and raw bytes joined in order, with the pixels as the "PNG". */
async function parseData(
	parts: (string | Uint8Array)[],
	chunkSize = Number.POSITIVE_INFINITY,
	cmykToRgb: CmykToRgbConverter = naiveCmykToRgb,
	resolvePlacedImage:
		| import("@/documentImport").ResolvePlacedImage
		| null = null,
) {
	const data = new Uint8Array(
		await new Blob(parts as BlobPart[]).arrayBuffer(),
	);
	const parser = new AiArtParser(
		async (pixels) => {
			return new Uint8Array(toRgba(pixels, cmykToRgb));
		},
		cmykToRgb,
		1,
		resolvePlacedImage,
	);
	for (let at = 0; at < data.length; at += chunkSize) {
		parser.write(data.subarray(at, at + chunkSize));
		await parser.flush();
	}
	return parser.finish();
}

/**
 * Parses a layer whose text object reads story 0 of `textDocument`, behind
 * the group older versions read in its place.
 */
function parseThreadedTextDocument(textDocument: string) {
	return parse(
		layer(`
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_0 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_1 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
		`),
		textDocumentSetup(textDocument),
	);
}

/**
 * A text document of one story in 10pt characters with `characterFeatures`,
 * whose view holds `composedLines`.
 */
function composedTextDocument(
	text: string,
	characterFeatures: string,
	composedLines: string,
): string {
	return `
		/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
		/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] >> >> ] >> >>
		/1 << /1 [ <<
			/0 << /0 (${utf16(text)})
				/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 10.0 ${characterFeatures} >> >> >>
					/1 ${text.length} >> ] >> >>
			/1 << /2 [ << /6 [ << /10 0 /6 [ ${composedLines} ] >> ] >> ] >>
		>> ] /2 << >> /3 << >> >>
	`;
}

/** The runs of the document's only text, by paragraph. */
function textRunsOf(doc: Document) {
	const text = Object.values(doc.objects).find(
		(object) => object.type === "text",
	) as TextElement;
	return text.content.paragraphs.map(({ runs }) => runs);
}

function parseTextDocument(textDocument: string) {
	return parse(
		layer(`
			u
			0 0 m
			1 1 l
			S
			/AI11Text :
			1 /FreeUndo ,
			0 /FrameIndex ,
			7 /StoryIndex ,
			;
			9 () XW
			U
			6 () XW
			%_/AI11Text :
			%_0 /FreeUndo ,
			%_0 /FrameIndex ,
			%_0 /StoryIndex ,
			%_;
			1 (Ink) XW
		`),
		textDocumentSetup(textDocument),
	);
}

/** A text document with one story, "Hi", in a frame at (110, 80). */
function shortTextDocument(): string {
	return `
		/0 << /1 << /0 [ << /0 << /0 << /0 (${utf16("Noto-Bold")}) >> >> >> ] >>
		/8 << /0 [ << /0 << /0 [ 110.0 80.0 ] /2 << /2 [ 1.0 0.0 0.0 1.0 0.0 0.0 ] >> >> >> ] >> >>
		/1 << /1 [ <<
		/0 << /0 (${utf16("Hi\r")})
			/5 << /0 [ << /0 << /0 << /5 << /0 2 >> >> >> /1 3 >> ] >>
			/6 << /0 [ << /0 << /0 << /6 << /0 0 /1 20.0 >> >> >> /1 3 >> ] >> >>
		/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
		>> ] /2 << >> /3 << >> >>
	`;
}

function textDocumentSetup(textDocument: string): string {
	return `
		%_/Dictionary :
		%_1100 900 /RealPoint
		%_ (RulerOrigin) ,
		%_200 -200 /RealPointRelToROrigin
		%_ (PositionPoint2) ,
		%_100 -100 /RealPointRelToROrigin
		%_ (PositionPoint1) ,
		%_; ,
		%AI9_BeginArtStyles
		/KnownStyle :
		(Ink) /Name ,
		/SimpleStyle :
		0 0 1 0 k
		/Paint ;
		/Def ;
		%AI9_EndArtStyles
		%AI11_BeginTextDocument
		/AI11TextDocument : /ASCII85Decode ,
		${`${ascii85(textDocument)}~>`
			.match(/.{1,60}/g)
			?.map((line) => `%${line}`)
			.join("\n")}
		;
		%AI11_EndTextDocument
	`;
}

/**
 * A gradient mesh of one patch over 100 × 50, whose corners are red, half
 * transparent green, blue and white counterclockwise from the bottom left.
 */
/**
 * A 100 by 40 live rectangle with corners rounded by 10, as the file writes
 * it: its outline, with handles `handle` long on each corner's curve, then
 * its art dictionary. Handles 5.52 long draw circular arcs.
 */
function roundedRectangle(handle: number): string {
	const near = 10 - handle;
	const far = 30 + handle;
	return `
		10 0 m
		90 0 L
		${100 - near} 0 100 ${near} 100 10 C
		100 30 L
		100 ${far} ${100 - near} 40 90 40 C
		10 40 L
		${near} 40 0 ${far} 0 30 C
		0 10 L
		0 ${near} ${near} 0 10 0 C
		f
		%_/ArtDictionary :
		%_/Dictionary :
		%_(ai::Rectangle) /UnicodeString (ai::LiveShape::HandlerName) ,
		%_/Dictionary :
		%_10 /Real (ai::Rectangle::CornerRadius::0) ,
		%_; (ai::LiveShape::Params) ,
		%_; (ai::LiveShape) ,
		%_;
		%_
	`;
}

function meshArt(): string {
	return `
		/Mesh X!
		%_2 /Version X#
		%_/Cartesian /Type X#
		%_[1 1] /Size X#
		%_/Data X#
		%_[0 0] /P X#
		%_[0] /R X#
		%_/DeviceRGB /CS X#
		%_[1 0 0 1 0 0 25 0 1 0 12.5 1] /N X#
		%_[0 1 0 0.5 100 0 100 12.5 1 75 0 1] /N X#
		%_[0 0 1 1 100 50 75 50 1 100 37.5 1] /N X#
		%_[1 1 1 1 0 50 0 37.5 1 25 50 1] /N X#
		%_/E X#
		/End X!
	`;
}

/**
 * A group older versions read, then a path written behind the newer-version
 * prefix without paint, then `styleLine`.
 */
function newerPathAfterOutline(styleLine: string): string {
	return `
		u
		0 0 m
		4 0 L
		4 1 L
		f
		U
		%_0 0 m
		%_4 0 L
		%_N
		${styleLine}
	`;
}

/** An art style that strokes its object, with `strokeSettings` filed with the stroke. */
function strokedStyleSetup(strokeSettings = ""): string {
	return `
		%AI9_BeginArtStyles
		/KnownStyle :
		(Stroked) /Name ,
		/ActiveStyle :
		/CompoundFilter :
		(Chain Style Filter) 0 0 /Filter ,
		1 /Visible ,
		/CompoundFilter :
		(Stack Style Filter) 0 0 /Filter ,
		1 /Visible ,
		/BasicFilter :
		(Stroke Style Filter) 0 0 /Filter ,
		1 /Visible ,
		2 /FillOrStroke ,
		/Dictionary : /NotRecorded ,
		/StrokeStyle : 0 R
		0 0 0 1 K
		2 w
		/Def ;
		(StrokeStyle) ,
		${strokeSettings}
		; /Dict ;
		/Part ,
		/BasicFilter :
		(Conduit Filter) 0 0 /Filter ,
		1 /Visible ,
		;
		/Part ,
		;
		/Part ,
		;
		/Execution ;
		/Def ;
		%AI9_EndArtStyles
	`;
}

/**
 * A deform effect written for newer versions, its envelope skewing a box,
 * then the deformed art older versions read: one path.
 */
function deformGroup(sourceArt: string): string {
	return `
		%_u
		%_0 g
		%_/Mesh X!
		%_2 /Version X#
		%_/Cartesian /Type X#
		%_[1 1] /Size X#
		%_/Data X#
		%_[0 0] /P X#
		%_[0] /R X#
		%_[ [0 0 0 1 /DeviceCMYK (Black) /Separation]
		%_1 /NChannel] /CS X#
		%_[0.2 1 0 0 5 0 1 0 5 1] /N X#
		%_[0.2 1 20 0 20 5 1 15 0 1] /N X#
		%_[0.2 1 20 10 15 12 1 20 5 1] /N X#
		%_[0.2 1 0 20 0 15 1 5 18 1] /N X#
		%_/E X#
		%_/End X!
		%_U
		%_/ArtDictionary :
		%_X=
		${sourceArt}
		%_X+
		%_ (AIDeformArtKey) ,
		%_;
		0 Ap
		u
		0 0 m
		1 1 L
		f
		U
		9 () XW
		0 Ae
		(Adobe Deform Plugin) 1 0 0 XP
	`;
}

function layer(art: string): string {
	return `${LAYER_START}\n${art}\nLB`;
}

function gridRepeat(parameters: string): string {
	return layer(`
		/GridRepeatObject :
		q
		u
		0 0 m
		4 0 L
		4 2 L
		f
		U
		%_3 /Int (GridRepeatNumberOfRows) ,
		%_3 /Int (GridRepeatNumberOfColumns) ,
		${parameters}
		Q
		; /GridRepeatObject ;
	`);
}

function meshFillOf(path: Path): MeshGradient {
	return (
		path.filters?.[0] as { paramData: { params: { fill: MeshGradient } } }
	).paramData.params.fill;
}

function patternFillOf(doc: Document): PatternFill {
	return (
		onlyElement<Path>(doc).filters?.[0] as {
			paramData: { params: { fill: PatternFill } };
		}
	).paramData.params.fill;
}

/** Where the app samples the tile at `point` of a shape whose top-left is (100, 70). */
function tileAt(fill: PatternFill, point: [number, number]): number[] {
	const x = point[0] - 100 - fill.offsetX;
	const y = 70 - point[1] - fill.offsetY;
	const cos = Math.cos(-fill.rotation);
	const sin = Math.sin(-fill.rotation);
	return [(cos * x - sin * y) / fill.scaleX, (sin * x + cos * y) / fill.scaleY];
}

function onlyElement<T>(doc: Document): T {
	expect(doc.layers[0].elementIds).toHaveLength(1);
	return doc.objects[doc.layers[0].elementIds[0]] as T;
}

/** Writes a string the way the text document does: UTF-16 behind a byte order mark. */
function utf16(text: string): string {
	return `\u00fe\u00ff${Array.from(text, (ch) => `\u0000${ch}`).join("")}`;
}

/** Encodes text whose characters are all single bytes as ASCII85. */
function ascii85(text: string): string {
	const bytes = Array.from(text, (ch) => ch.charCodeAt(0));
	let out = "";
	for (let at = 0; at < bytes.length; at += 4) {
		const group = bytes.slice(at, at + 4);
		const padding = 4 - group.length;
		let value = [...group, 0, 0, 0]
			.slice(0, 4)
			.reduce((v, b) => v * 256 + b, 0);
		const digits: string[] = [];
		for (let i = 0; i < 5; i++) {
			digits.unshift(String.fromCharCode((value % 85) + 33));
			value = Math.floor(value / 85);
		}
		out += digits.slice(0, 5 - padding).join("");
	}
	return out;
}

/**
 * Converts CMYK by the textbook formula, so expected values are easy to work
 * out. The importer's own conversion comes from the file's profile.
 */
function naiveCmykToRgb(cmyk: Uint8Array): Uint8ClampedArray {
	const rgb = new Uint8ClampedArray((cmyk.length / 4) * 3);
	for (let pixel = 0; pixel < cmyk.length / 4; pixel++) {
		const paper = 255 - cmyk[pixel * 4 + 3];
		for (let channel = 0; channel < 3; channel++) {
			rgb[pixel * 3 + channel] =
				((255 - cmyk[pixel * 4 + channel]) * paper) / 255;
		}
	}
	return rgb;
}

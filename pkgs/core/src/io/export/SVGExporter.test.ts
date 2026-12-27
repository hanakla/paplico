import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AnyArtObject,
	Document,
	FillAppearance,
	FillColor,
	Filter,
	Group,
	Layer,
	Path,
	PathSegment,
	TextElement,
	TextStyle,
} from "../../schema";
import { flatLayerList } from "../../testUtils/mockElements";
import { SVGExporter } from "./SVGExporter";
import { renderRasterChunk } from "./svg/rasterChunk";
import type { ExportContext, ExportRenderer } from "./types";

vi.mock("./svg/rasterChunk", () => ({
	renderRasterChunk: vi.fn(),
}));

// --- Fixtures ---

const seg = (partial: Partial<PathSegment>): PathSegment => ({
	cp1: { x: 0, y: 0 },
	cp2: { x: 0, y: 0 },
	end: { x: 0, y: 0 },
	startTiltX: 0,
	startTiltY: 0,
	endTiltX: 0,
	endTiltY: 0,
	startDeltaTime: 0,
	endDeltaTime: 0,
	isMoved: false,
	...partial,
});

const squareSegments = (): PathSegment[] => [
	seg({ start: { x: -10, y: 10 }, end: { x: 10, y: 10 }, isMoved: true }),
	seg({ end: { x: 10, y: -10 } }),
	seg({ end: { x: -10, y: -10 }, isClosed: true }),
];

const solidFill = (r: number, g: number, b: number): FillAppearance => ({
	uid: `fill-${r}-${g}-${b}`,
	processor: "fill",
	opacity: 1,
	blendMode: "normal",
	paramData: {
		version: "1",
		params: { fill: { type: "solid", color: { type: "rgb", r, g, b, a: 1 } } },
	},
});

const path = (id: string, partial: Partial<Path> = {}): Path => ({
	type: "path",
	id,
	opacity: 1,
	blendMode: "normal",
	transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
	segments: squareSegments(),
	...partial,
});

const makeDocument = (
	objects: AnyArtObject[],
	layers: Partial<Layer>[],
	rasterizationDpi?: number,
): Document =>
	({
		id: "doc1",
		objects: Object.fromEntries(objects.map((o) => [o.id, o])),
		...flatLayerList(
			layers.map((layer, i) => ({
				type: "layer",
				id: `layer-${i}`,
				name: `Layer ${i}`,
				visible: true,
				locked: false,
				opacity: 1,
				elementIds: [],
				...layer,
			})),
		),
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources: {},
		artboards: [
			{
				id: "artboard1",
				name: "Test Artboard",
				x: 0,
				y: 0,
				width: 100,
				height: 100,
			},
		],
		brushPresets: [],
		rasterizationDpi,
	}) as unknown as Document;

const makeContext = (
	renderer: ExportRenderer,
	doc: Document,
): ExportContext => ({
	document: doc,
	renderer,
	getBuiltinProfileBytes: async () => new Uint8Array(),
});

const makeMockRenderer = (): ExportRenderer => {
	const getFilterHandler = (processor: string) => {
		if (processor === "blur") return { postProcess: () => {} };
		if (processor.startsWith("svg:")) {
			return {
				postProcess: () => {},
				// An offset reaches as far as it moves; other primitives get a
				// flat margin so region sizes stay easy to assert.
				getExpansionMargin: (filter: Filter) => {
					if (filter.processor !== "svg:offset") return 4;
					const { dx, dy } = filter.paramData.params as {
						dx: number;
						dy: number;
					};
					return Math.max(Math.abs(dx), Math.abs(dy));
				},
			};
		}
		return undefined;
	};
	return {
		getTextRenderer: () => null,
		getGeometryResults: () => undefined,
		filterRenderer: {
			getHandler: getFilterHandler,
			calculateExpansion: (filters: Filter[]) =>
				Math.max(
					0,
					...filters.map(
						(filter) =>
							getFilterHandler(filter.processor)?.getExpansionMargin?.(
								filter,
							) ?? 0,
					),
				),
		},
		ensureTextDocumentResolver: () => () => {},
		dropDocumentCaches: vi.fn(),
	} as unknown as ExportRenderer;
};

describe("SVGExporter", () => {
	beforeEach(() => {
		vi.mocked(renderRasterChunk).mockReset();
		vi.mocked(renderRasterChunk).mockResolvedValue({
			dataUrl: "data:image/png;base64,CHUNK",
			bounds: { minX: -5, minY: -5, maxX: 5, maxY: 5, width: 10, height: 10 },
		});
	});

	it("should serialize a pure solid-fill path as an SVG path in viewBox coordinates", async () => {
		const doc = makeDocument(
			[path("p1", { filters: [solidFill(1, 0, 0)] })],
			[{ elementIds: ["p1"] }],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result).not.toBeNull();
		const svg = result?.svg ?? "";
		expect(svg).toContain(`viewBox="0 0 100 100"`);
		// World square (-10..10, Y up) → SVG square (40..60, Y down)
		expect(svg).toContain(
			`<path d="M 40 40 L 60 40 L 60 60 L 40 60 Z" fill="#ff0000"/>`,
		);
	});

	it("should emit the default white background rect and omit it when transparent", async () => {
		const doc = makeDocument([], []);
		const ctx = makeContext(makeMockRenderer(), doc);

		const withBg = await new SVGExporter().export(ctx, "artboard1");
		expect(withBg?.svg).toContain(
			`<rect x="0" y="0" width="100" height="100" fill="#ffffff"/>`,
		);

		const transparent = await new SVGExporter({
			backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
		}).export(ctx, "artboard1");
		expect(transparent?.svg).not.toContain("<rect");
	});

	it("should render raster runs as data-URL images at the document rasterization scale", async () => {
		const doc = makeDocument(
			[
				path("blurred", {
					filters: [{ ...solidFill(0, 0, 0), uid: "b" }, blurFilter()],
				}),
			],
			[{ elementIds: ["blurred"] }],
			144,
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		// Chunk bounds world (-5..5) → SVG top-left (45, 45), 10×10 world units.
		expect(result?.svg).toContain(
			`<image x="45" y="45" width="10" height="10" preserveAspectRatio="none" xlink:href="data:image/png;base64,CHUNK"/>`,
		);
		const call = vi.mocked(renderRasterChunk).mock.calls[0];
		expect(call[2]).toEqual(["blurred"]);
		// scale = rasterizationDpi / 72 = 2
		expect(call[4]).toBe(2);
	});

	it("should stack one copy of a path per appearance when an appearance blends on its own", async () => {
		const doc = makeDocument(
			[
				path("p1", {
					opacity: 0.5,
					filters: [
						solidFill(1, 0, 0),
						{ ...solidFill(0, 1, 0), blendMode: "multiply" },
					],
				}),
			],
			[{ elementIds: ["p1"] }],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(renderRasterChunk).not.toHaveBeenCalled();
		expect(result?.svg.replaceAll(/>\s+</g, "><")).toContain(
			`<g style="isolation:isolate" opacity="0.5"><path d="M 40 40 L 60 40 L 60 60 L 40 60 Z" fill="#ff0000"/><g style="mix-blend-mode:multiply"><path d="M 40 40 L 60 40 L 60 60 L 40 60 Z" fill="#00ff00"/></g></g>`,
		);
	});

	describe("disableIncompatibleFilters", () => {
		it("should export raster-only filters as if they were turned off", async () => {
			const doc = makeDocument(
				[
					path("p1", {
						filters: [
							{ ...solidFill(1, 0, 0), subFilters: [blurFilter()] },
							blurFilter(),
						],
					}),
				],
				[{ elementIds: ["p1"] }],
			);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter({
				disableIncompatibleFilters: true,
			}).export(ctx, "artboard1");

			expect(renderRasterChunk).not.toHaveBeenCalled();
			expect(result?.svg).toContain(
				`<path d="M 40 40 L 60 40 L 60 60 L 40 60 Z" fill="#ff0000"/>`,
			);
			expect(doc.objects.p1.filters?.[1].enabled).toBeUndefined();
		});

		it("should keep svg filters", async () => {
			const doc = makeDocument(
				[path("p1", { filters: [solidFill(1, 0, 0), svgFlood()] })],
				[{ elementIds: ["p1"] }],
			);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter({
				disableIncompatibleFilters: true,
			}).export(ctx, "artboard1");

			expect(result?.svg).toContain("<feFlood");
		});

		it("should render remaining raster chunks under a document id of their own", async () => {
			const lock = path("p1", {
				compositionMode: "alpha-lock",
				filters: [solidFill(1, 0, 0)],
			});
			const doc = makeDocument([lock], [{ elementIds: ["p1"] }]);
			const renderer = makeMockRenderer();
			await new SVGExporter({ disableIncompatibleFilters: true }).export(
				makeContext(renderer, doc),
				"artboard1",
			);

			const chunkDocId = vi.mocked(renderRasterChunk).mock.calls[0][1].id;
			expect(chunkDocId).not.toBe(doc.id);
			expect(vi.mocked(renderer.dropDocumentCaches).mock.calls).toEqual([
				[chunkDocId],
			]);
		});
	});

	describe("outlineStrokes", () => {
		it("should export a stroke as the filled shape of its band", async () => {
			const doc = makeDocument(
				[path("p1", { filters: [geometricStroke(4)] })],
				[{ elementIds: ["p1"] }],
			);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeMockRenderer(), doc),
				"artboard1",
			);

			expect(result?.svg).not.toContain("stroke=");
			expect(result?.svg).toContain(`fill="#000000"`);
			expect(doc.objects.p1.filters).toEqual([geometricStroke(4)]);
		});

		it("should export a text's edge as the filled shape of its band", async () => {
			const glyph: Path = path("glyph", {
				segments: [
					seg({ start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isMoved: true }),
					seg({ end: { x: 5, y: 10 }, isClosed: true }),
				],
			});
			const doc = makeDocument(
				[
					textElement({
						...runStyle(),
						stroke: {
							type: "solid",
							color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
						},
						strokeWidth: 2,
					}),
				],
				[{ elementIds: ["t1"] }],
			);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeGlyphRenderer([glyph]), doc),
				"artboard1",
			);

			expect(result?.svg).not.toContain("stroke=");
			expect(result?.svg).toContain(`fill="#ff0000"`);
		});

		it("should export the stroke a text got from the stroke color as the filled shape of its band", async () => {
			const glyph: Path = path("glyph", {
				segments: [
					seg({ start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isMoved: true }),
					seg({ end: { x: 5, y: 10 }, isClosed: true }),
				],
			});
			const doc = makeDocument(
				[{ ...textElement(runStyle()), filters: [geometricStroke(2)] }],
				[{ elementIds: ["t1"] }],
			);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeGlyphRenderer([glyph]), doc),
				"artboard1",
			);

			expect(renderRasterChunk).not.toHaveBeenCalled();
			expect(result?.svg).not.toContain("stroke=");
			expect(result?.svg).toContain(`fill="#0000ff"`);
			expect(result?.svg).toContain(`fill="#000000"`);
			expect(doc.objects.t1.type).toBe("text");
		});

		it("should export every text of a flow chain as filled shapes when one of them has a stroke", async () => {
			const glyph: Path = path("glyph", {
				segments: [
					seg({ start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isMoved: true }),
					seg({ end: { x: 5, y: 10 }, isClosed: true }),
				],
			});
			const head: TextElement = {
				...textElement(runStyle()),
				flow: { nextTextElementId: "t2" },
				filters: [geometricStroke(2)],
			};
			const target: TextElement = {
				...textElement(runStyle()),
				id: "t2",
				content: { paragraphs: [] },
			};
			const doc = makeDocument([head, target], [{ elementIds: ["t1", "t2"] }]);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeGlyphRenderer([glyph], [], [head, target]), doc),
				"artboard1",
			);

			expect(renderRasterChunk).not.toHaveBeenCalled();
			expect(result?.svg).not.toContain("stroke=");
			expect(result?.svg.match(/fill="#0000ff"/g)).toHaveLength(2);
			expect(doc.objects.t1.type).toBe("text");
		});

		it("should keep each paint of a path in a knockout group a vector shape", async () => {
			const doc = makeDocument(
				[
					path("p1", { filters: [solidFill(1, 0, 0), geometricStroke(4)] }),
					{
						type: "group",
						id: "g1",
						opacity: 1,
						blendMode: "normal",
						compositionMode: "knockout",
						transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
						childIds: ["p1"],
					} as Group,
				],
				[{ elementIds: ["g1"] }],
			);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeMockRenderer(), doc),
				"artboard1",
			);

			expect(renderRasterChunk).not.toHaveBeenCalled();
			expect(result?.svg).not.toContain("stroke=");
		});

		it("should preserve the real ImageObject id without double-applying group membership when rasterizing knockout silhouettes", async () => {
			vi.mocked(renderRasterChunk).mockResolvedValue({
				dataUrl: "data:image/png;base64,AA==",
				bounds: {
					minX: -10,
					minY: -10,
					maxX: 10,
					maxY: 10,
					width: 20,
					height: 20,
				},
			});
			const doc = makeDocument(
				[
					path("p-under", { filters: [solidFill(1, 0, 0)] }),
					{
						type: "image",
						id: "img-ko-ext",
						resourceUid: "ext-ko",
						x: -5,
						y: -5,
						width: 10,
						height: 10,
						opacity: 1,
						blendMode: "normal",
						transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
					},
					{
						type: "group",
						id: "g-ko",
						opacity: 1,
						blendMode: "normal",
						compositionMode: "knockout",
						transform: { x: 25, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
						childIds: ["p-under", "img-ko-ext"],
					} as Group,
				],
				[{ elementIds: ["g-ko"] }],
			);
			doc.resources = {
				"ext-ko": {
					uid: "ext-ko",
					type: "external",
					name: "ko.mp4",
					providerId: "polka:video",
					data: { clip: "ko" },
				},
			};

			await new SVGExporter().export(
				makeContext(makeMockRenderer(), doc),
				"artboard1",
			);

			const silhouetteCall = vi
				.mocked(renderRasterChunk)
				.mock.calls.find((call) => call[6] === true);
			expect(silhouetteCall).toBeDefined();
			const [, overrideDoc, elementIds] = silhouetteCall!;
			expect(elementIds).toEqual(["img-ko-ext"]);
			expect(overrideDoc.objects["img-ko-ext"]?.transform.x).toBe(25);
			const parentGroup = overrideDoc.objects["g-ko"] as Group | undefined;
			expect(parentGroup?.childIds ?? []).not.toContain("img-ko-ext");
		});

		it("should outline strokes inside groups", async () => {
			const doc = makeDocument(
				[
					path("p1", { filters: [geometricStroke(4)] }),
					{
						type: "group",
						id: "g1",
						opacity: 1,
						blendMode: "normal",
						transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
						childIds: ["p1"],
					} as Group,
				],
				[{ elementIds: ["g1"] }],
			);
			const result = await new SVGExporter({ outlineStrokes: true }).export(
				makeContext(makeMockRenderer(), doc),
				"artboard1",
			);

			expect(result?.svg).not.toContain("stroke=");
			expect(result?.svg).toContain(`fill="#000000"`);
		});
	});

	it("should skip invisible and transient layers", async () => {
		const doc = makeDocument(
			[
				path("p1", { filters: [solidFill(1, 0, 0)] }),
				path("p2", { filters: [solidFill(0, 1, 0)] }),
			],
			[
				{ elementIds: ["p1"], visible: false },
				{ elementIds: ["p2"], transientKind: "pattern-edit" },
			],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");
		expect(result?.svg).not.toContain("<path");
	});

	it("should carry layer opacity and blend mode onto the layer group", async () => {
		const doc = makeDocument(
			[path("p1", { filters: [solidFill(1, 0, 0)] })],
			[{ elementIds: ["p1"], opacity: 0.5, blendMode: "multiply" }],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");
		expect(result?.svg).toContain(
			`<g opacity="0.5" style="mix-blend-mode:multiply">`,
		);
	});

	it("should outline text through the text renderer with run styles", async () => {
		const glyph: Path = path("glyph", {
			segments: [
				seg({ start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isMoved: true }),
				seg({ end: { x: 5, y: 10 }, isClosed: true }),
			],
		});

		const doc = makeDocument(
			[textElement(runStyle())],
			[{ elementIds: ["t1"] }],
		);
		const ctx = makeContext(makeGlyphRenderer([glyph]), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		// Glyph world (0,0)-(10,0)-(5,10) → SVG (50,50)-(60,50)-(55,40)
		expect(result?.svg).toContain(
			`<path d="M 50 50 L 60 50 L 55 40 Z" fill="#0000ff"/>`,
		);
	});

	it("should paint a color glyph layer in its own fill instead of the run's", async () => {
		const glyph: Path = path("glyph", {
			segments: [
				seg({ start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isMoved: true }),
				seg({ end: { x: 5, y: 10 }, isClosed: true }),
			],
		});

		const doc = makeDocument(
			[textElement(runStyle())],
			[{ elementIds: ["t1"] }],
		);
		const ctx = makeContext(
			makeGlyphRenderer(
				[glyph],
				[{ type: "solid", color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } }],
			),
			doc,
		);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg).toContain(
			`<path d="M 50 50 L 60 50 L 55 40 Z" fill="#ff0000"/>`,
		);
	});

	it("should span a text's gradient over all its glyphs instead of each one", async () => {
		const glyphAt = (id: string, x: number): Path =>
			path(id, {
				segments: [
					seg({ start: { x, y: 0 }, end: { x: x + 10, y: 0 }, isMoved: true }),
					seg({ end: { x: x + 5, y: 10 }, isClosed: true }),
				],
			});
		const gradient: TextStyle["fill"] = {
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
		};

		const doc = makeDocument(
			[textElement({ ...runStyle(), fill: gradient })],
			[{ elementIds: ["t1"] }],
		);
		const ctx = makeContext(
			makeGlyphRenderer([glyphAt("left", 0), glyphAt("right", 20)]),
			doc,
		);
		const result = await new SVGExporter().export(ctx, "artboard1");

		const transforms = [
			...(result?.svg.matchAll(/gradientTransform="([^"]+)"/g) ?? []),
		].map((match) => match[1]);
		expect(transforms.length).toBeGreaterThan(0);
		expect(new Set(transforms).size).toBe(1);
	});

	it("should rotate gradients with the element (local-space evaluation)", async () => {
		const rotated = path("g1", {
			transform: { x: 0, y: 0, rotation: Math.PI / 2, scaleX: 1, scaleY: 1 },
			filters: [
				{
					uid: "grad-fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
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
						},
					},
				} as FillAppearance,
			],
		});
		const doc = makeDocument([rotated], [{ elementIds: ["g1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		// A 90° rotation must land in the gradientTransform's off-diagonal
		// terms: matrix(a b c d ...) with a≈0 — the gradient turns with the
		// element instead of staying world-axis aligned.
		const match = result?.svg.match(/gradientTransform="matrix\(([^)]+)\)"/);
		expect(match).not.toBeNull();
		const [a, b] = (match?.[1] ?? "").split(" ").map(Number);
		expect(Math.abs(a)).toBeLessThan(1e-6);
		expect(Math.abs(b)).toBeGreaterThan(1);
	});

	it("should scale geometric stroke widths with a uniform transform", async () => {
		const stroked = path("s1", {
			transform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 2 },
			filters: [geometricStroke(4)],
		});
		const doc = makeDocument([stroked], [{ elementIds: ["s1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg).toContain(`stroke-width="8"`);
	});

	it("should write a clip path stroke over its clip group, outside the clip and without the clip path fill", async () => {
		const content = path("content", { filters: [solidFill(1, 0, 0)] });
		const clipPath = path("clip", {
			filters: [solidFill(0, 0, 1), geometricStroke(4)],
		});
		const group: Group = {
			type: "group",
			id: "clip-group",
			opacity: 1,
			blendMode: "normal",
			transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			childIds: [content.id, clipPath.id],
			clipPathId: clipPath.id,
		};
		const doc = makeDocument(
			[content, clipPath, group],
			[{ elementIds: [group.id] }],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const svg = (await new SVGExporter().export(ctx, "artboard1"))?.svg ?? "";

		expect(svg).not.toContain("#0000ff");
		expect(svg).toMatch(
			/<g clip-path="url\(#[^)]+\)">[\s\S]*?<\/g>\s*<path [^>]*fill="none"[^>]*stroke="#000000"/,
		);
	});

	it("should merge a fill and the stroke above it into a single <path>", async () => {
		const filled = path("fs1", {
			filters: [solidFill(1, 0, 0), geometricStroke(4)],
		});
		const doc = makeDocument([filled], [{ elementIds: ["fs1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg.match(/<path /g)).toHaveLength(1);
		expect(result?.svg).toMatch(/<path [^>]*fill="[^"]+"[^>]*stroke="[^"]+"/);
	});

	it("should merge a stroke below its fill via paint-order", async () => {
		const stroked = path("sf1", {
			filters: [geometricStroke(4), solidFill(1, 0, 0)],
		});
		const doc = makeDocument([stroked], [{ elementIds: ["sf1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg.match(/<path /g)).toHaveLength(1);
		expect(result?.svg).toContain(`paint-order="stroke"`);
	});

	it("should distribute element opacity into shape paints (non-isolated)", async () => {
		const el = path("op1", {
			opacity: 0.5,
			filters: [solidFill(1, 0, 0)],
		});
		const doc = makeDocument([el], [{ elementIds: ["op1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg).toContain(`fill-opacity="0.5"`);
		expect(result?.svg).not.toContain(`<g opacity="0.5"`);
	});

	it("should hide an element whose enabled mask has no visible content", async () => {
		const hiddenByMask = path("m1", {
			filters: [solidFill(1, 0, 0)],
			mask: { elementIds: [] },
		});
		const doc = makeDocument([hiddenByMask], [{ elementIds: ["m1"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		// schema: "Empty = the owner is fully hidden"
		expect(result?.svg).not.toContain("#ff0000");
	});

	it("should emit an sRGB invert filter for inverted masks", async () => {
		const maskShape = path("mask-shape", { filters: [solidFill(1, 1, 1)] });
		const masked = path("m2", {
			filters: [solidFill(1, 0, 0)],
			mask: { elementIds: ["mask-shape"], inverted: true },
		});
		const doc = makeDocument([masked, maskShape], [{ elementIds: ["m2"] }]);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg).toContain(`mask="url(#mask0)"`);
		expect(result?.svg).toContain(`color-interpolation-filters="sRGB"`);
		expect(result?.svg).toContain(`fill="#ffffff"`);
	});

	it("should omit vector elements that lie outside the artboard", async () => {
		const outside = path("outside", {
			filters: [solidFill(1, 0, 0)],
			transform: { x: 500, y: 500, rotation: 0, scaleX: 1, scaleY: 1 },
		});
		const partial = path("partial", {
			filters: [solidFill(0, 1, 0)],
			// World square (-10..10) shifted to straddle the right artboard edge.
			transform: { x: 55, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		});
		const doc = makeDocument(
			[outside, partial],
			[{ elementIds: ["outside", "partial"] }],
		);
		const ctx = makeContext(makeMockRenderer(), doc);
		const result = await new SVGExporter().export(ctx, "artboard1");

		expect(result?.svg).not.toContain("#ff0000");
		expect(result?.svg).toContain("#00ff00");
	});

	describe("native SVG filter primitives", () => {
		it("should emit one sRGB <filter> per element over its expanded bounds", async () => {
			const el = path("svg1", {
				filters: [solidFill(1, 0, 0), svgOffset("previous"), svgFlood()],
			});
			const doc = makeDocument([el], [{ elementIds: ["svg1"] }]);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter().export(ctx, "artboard1");
			const svg = result?.svg ?? "";

			// Square -10..10 expanded by the margin 4 → 28x28 region.
			expect(svg).toContain(
				`<filter id="filter0" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" x="0" y="0" width="28" height="28" color-interpolation-filters="sRGB">`,
			);
			expect(svg).toContain(
				`<feOffset in="SourceGraphic" dx="4" dy="4" result="s0"/>`,
			);
			expect(svg).toContain(
				`<feFlood flood-color="#0000ff" flood-opacity="1" result="s1"/>`,
			);
			expect(svg).not.toContain("<image");
			// Region top-left is world (-14, 14) → viewBox (36, 36) on the 100x100 artboard.
			expect(svg).toContain(
				`<g transform="translate(36 36)" filter="url(#filter0)">`,
			);
			expect(svg).toContain(`<g transform="translate(-36 -36)">`);
		});

		it("should keep a group's out-of-view children that its filter moves into view", async () => {
			// The child sits right of the artboard; the group's offset pulls it back in.
			const child = path("far", {
				filters: [solidFill(1, 0, 0)],
				transform: { x: 100, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
			});
			const group = {
				type: "group",
				id: "g1",
				opacity: 1,
				blendMode: "normal",
				transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
				childIds: ["far"],
				filters: [
					{
						...svgOffset("previous"),
						paramData: {
							version: "1",
							params: { in: "previous", dx: -100, dy: 0 },
						},
					},
				],
			} as unknown as Group;
			const doc = makeDocument([group, child], [{ elementIds: ["g1"] }]);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter().export(ctx, "artboard1");
			const svg = result?.svg ?? "";

			expect(svg).toContain(`<feOffset in="SourceGraphic" dx="-100" dy="0"`);
			expect(svg).toContain("#ff0000");
		});

		it("should apply the mask and element opacity after the filter", async () => {
			const maskShape = path("mask-shape", { filters: [solidFill(1, 1, 1)] });
			const el = path("svg2", {
				opacity: 0.5,
				filters: [solidFill(1, 0, 0), svgOffset("SourceAlpha")],
				mask: { elementIds: ["mask-shape"] },
			});
			const doc = makeDocument([el, maskShape], [{ elementIds: ["svg2"] }]);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter().export(ctx, "artboard1");
			const svg = result?.svg ?? "";

			expect(svg).toContain(
				`<g opacity="0.5" mask="url(#mask0)">\n\t\t\t<g transform="translate(36 36)" filter="url(#filter0)">`,
			);
			expect(svg).not.toContain(`fill-opacity="0.5"`);
			expect(svg).toContain(`<feOffset in="SourceAlpha"`);
		});

		it("should still rasterize when a non-native raster filter joins the chain", async () => {
			const el = path("svg3", {
				filters: [solidFill(1, 0, 0), svgOffset("previous"), blurFilter()],
			});
			const doc = makeDocument([el], [{ elementIds: ["svg3"] }]);
			const ctx = makeContext(makeMockRenderer(), doc);
			const result = await new SVGExporter().export(ctx, "artboard1");

			expect(result?.svg).toContain("<image");
			expect(result?.svg).not.toContain("<filter");
		});
	});

	it("should return null for an unknown artboard", async () => {
		const doc = makeDocument([], []);
		const ctx = makeContext(makeMockRenderer(), doc);
		expect(await new SVGExporter().export(ctx, "nope")).toBeNull();
	});
});

// --- Helpers ---

function geometricStroke(size: number): Filter {
	return {
		uid: "stroke-1",
		processor: "stroke",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				strokeColor: {
					type: "solid",
					color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
				},
				brushSettings: {
					version: 2,
					engine: "geometric",
					strokeOpacity: 1,
					paintMode: "buildup",
					properties: { size: { base: size } },
					randomSeed: 0,
				},
			},
		},
	} as Filter;
}

function svgOffset(input: string): Filter {
	return {
		uid: "svg-offset-1",
		processor: "svg:offset",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { in: input, dx: 4, dy: -4 } },
	};
}

function svgFlood(): Filter {
	return {
		uid: "svg-flood-1",
		processor: "svg:flood",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: { color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 }, opacity: 1 },
		},
	};
}

function blurFilter(): Filter {
	return {
		uid: "blur-1",
		processor: "blur",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: {} },
	};
}

/** A one-run text whose run and default style are both `style`. */
function textElement(style: TextStyle): TextElement {
	return {
		type: "text",
		id: "t1",
		opacity: 1,
		blendMode: "normal",
		transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
		x: 0,
		y: 0,
		content: {
			paragraphs: [
				{
					runs: [{ text: "A", style }],
					alignment: "left",
					lineHeight: 1,
					indent: 0,
					spacing: { before: 0, after: 0 },
				},
			],
		},
		defaultStyle: style,
		layout: {
			writingMode: "horizontal-tb",
			boxWidth: "auto",
			boxHeight: "auto",
			overflow: "visible",
			wordWrap: true,
		},
	};
}

/**
 * An export renderer whose text renderer outlines every text as `glyphs`,
 * with `layerFills` as the color glyph layer paint of each glyph and
 * `flowChain` as the one flow chain of the document, head first.
 */
function makeGlyphRenderer(
	glyphs: Path[],
	layerFills: (FillColor | undefined)[] = [],
	flowChain: TextElement[] = [],
): ExportRenderer {
	return {
		getTextRenderer: () => ({
			textElementToOutlinedPaths: vi.fn(async () => ({
				outlinedPaths: glyphs.map((glyph, index) => ({
					path: glyph,
					runIndex: 0,
					paragraphIndex: 0,
					fill: layerFills[index],
				})),
				bounds: {
					minX: 0,
					minY: 0,
					maxX: 10,
					maxY: 10,
					width: 10,
					height: 10,
				},
			})),
			textElementToPaths: vi.fn(async () => ({
				paths: glyphs,
				bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10, width: 10, height: 10 },
			})),
			getFlowHead: (el: TextElement) =>
				flowChain.some((member) => member.id === el.id) ? flowChain[0] : el,
			getFlowChainMembers: (el: TextElement) =>
				flowChain.some((member) => member.id === el.id) ? flowChain : null,
		}),
		filterRenderer: null,
		getGeometryResults: () => undefined,
		ensureTextDocumentResolver: () => () => {},
		dropDocumentCaches: vi.fn(),
	} as unknown as ExportRenderer;
}

function runStyle(): TextStyle {
	return {
		fontFamily: "Test",
		fontSource: { loaderId: "google", fontId: "Test" },
		fontSize: 16,
		fontWeight: 400,
		fill: { type: "solid", color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 } },
		underline: false,
		strikethrough: false,
		letterSpacing: 0,
		baselineShift: 0,
	};
}

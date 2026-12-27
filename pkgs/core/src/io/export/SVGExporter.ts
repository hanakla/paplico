import {
	localAppearances,
	mapLocalAppearances,
	resolveElementsMapAppearance,
} from "../../document/appearancePresets";
import { classifyFilterHandler } from "../../document/elementGeometry/filterCapabilities";
import { isOutlinableStroke } from "../../document/elementGeometry/geometricStroke";
import {
	buildStrokeOutline,
	type StrokeOutlineResult,
} from "../../document/elementGeometry/strokeOutline";
import { collectShownLayers, listLayers } from "../../document/layerTree";
import { resolveTextElementDrawPaths } from "../../renderer/canvas/03_elements/drawText";
import {
	type AnyArtObject,
	type Document,
	type Filter,
	type Group,
	generateUid,
	getArtboardBounds,
	isAppearancePresetRef,
	isFilterEnabled,
	type Path,
	type RawRGBA,
	type TextElement,
	toRGBColor,
} from "../../schema";
import { createNullProtoRecord } from "../../utils/lang";
import { isPaintAppearance } from "./svg/appearanceCopies";
import { type ClassifyOptions, collectTextAxisPathIds } from "./svg/classify";
import { colorToSvgPaint } from "./svg/paintServer";
import { createCoordMapper } from "./svg/pathData";
import { renderRasterChunk } from "./svg/rasterChunk";
import {
	type SerializeContext,
	serializePlanItems,
} from "./svg/serializeElement";
import { SvgDocumentBuilder } from "./svg/svgBuilder";
import { isSvgNativeFilter } from "./svg/svgFilterPrimitives";
import type {
	ExportContext,
	ExportRenderer,
	ExportResult,
	IExporter,
} from "./types";

interface SVGExportOptions {
	/** Background rect color. Defaults to opaque white, matching PNG export. */
	backgroundColor?: RawRGBA;
	/**
	 * Export as if every filter other than fills, strokes, `svg:*` filters and
	 * geometry filters were turned off, so as little as possible ends up
	 * rasterized. The document itself is left untouched.
	 */
	disableIncompatibleFilters?: boolean;
	/**
	 * Export every solid-color geometric stroke and text stroke as the filled
	 * shape of its band. Paths go through the outline command's conversion on
	 * a copy of the document; the document itself is left untouched.
	 */
	outlineStrokes?: boolean;
}

interface SVGExportResult extends ExportResult {
	svg: string;
}

/**
 * SVG exporter. SVG-representable elements are serialized as vector markup
 * (text is always outlined); elements that require rasterization are rendered
 * in z-consecutive chunks at the document's rasterization DPI and embedded as
 * PNG data URLs. Backdrop references across layers are a known limitation —
 * a backdrop-dependent element only composites against its own layer.
 */
export class SVGExporter implements IExporter {
	public constructor(private options: SVGExportOptions = {}) {}

	public async export(
		ctx: ExportContext,
		artboardId: string,
	): Promise<SVGExportResult | null> {
		const doc = await prepareDocument(ctx.document, ctx.renderer, this.options);
		const artboard = doc.artboards.find((a) => a.id === artboardId);
		if (!artboard) {
			console.error(`Artboard not found: ${artboardId}`);
			return null;
		}

		// Text outlining resolves flow chains and path/shape bindings through
		// the TextRenderer's document resolver — without it, flow members and
		// axis-bound texts outline their leftover content literally.
		const restoreTextDocumentResolver =
			ctx.renderer.ensureTextDocumentResolver(doc);
		try {
			return await this.renderInner(ctx.renderer, doc, artboard);
		} finally {
			restoreTextDocumentResolver();
			// The rewritten copy renders its raster chunks under its own cache
			// scope; nothing will draw that document again.
			if (doc !== ctx.document) ctx.renderer.dropDocumentCaches(doc.id);
		}
	}

	private async renderInner(
		renderer: ExportRenderer,
		doc: Document,
		artboard: Document["artboards"][number],
	): Promise<SVGExportResult | null> {
		const builder = new SvgDocumentBuilder({
			width: artboard.width,
			height: artboard.height,
		});
		const ctx = this.createSerializeContext(renderer, doc, artboard, builder);

		const background = this.options.backgroundColor ?? {
			r: 1,
			g: 1,
			b: 1,
			a: 1,
		};
		if (background.a > 0) {
			const paint = colorToSvgPaint(toRGBColor(background));
			builder.appendChild({
				tag: "rect",
				attrs: {
					x: 0,
					y: 0,
					width: artboard.width,
					height: artboard.height,
					fill: paint.paint,
					...(paint.opacity < 1 ? { "fill-opacity": paint.opacity } : {}),
				},
			});
		}

		for (const layer of collectShownLayers(doc)) {
			if (layer.transientKind) continue;
			const nodes = await serializePlanItems(layer.elementIds, ctx);
			if (nodes.length === 0) continue;

			const attrs: Record<string, string | number> = {};
			if (layer.opacity < 1) attrs.opacity = layer.opacity;
			if (layer.blendMode && layer.blendMode !== "normal") {
				attrs.style = `mix-blend-mode:${layer.blendMode}`;
			}
			builder.appendChild({ tag: "g", attrs, children: nodes });
		}

		const svg = builder.serialize();
		return {
			svg,
			blob: new Blob([svg], { type: "image/svg+xml" }),
			width: artboard.width,
			height: artboard.height,
		};
	}

	private createSerializeContext(
		renderer: ExportRenderer,
		doc: Document,
		artboard: Document["artboards"][number],
		builder: SvgDocumentBuilder,
	): SerializeContext {
		const textRenderer = renderer.getTextRenderer();
		const artboardBounds = getArtboardBounds(artboard);
		const rasterScale = (doc.rasterizationDpi ?? 72) / 72;

		const classify: ClassifyOptions = {
			document: doc,
			textAxisPathIds: collectTextAxisPathIds(doc),
			filterKind: (filter) =>
				classifyFilterHandler(
					renderer.filterRenderer?.getHandler(filter.processor),
				),
			filterReplacesElementRender: (filter) =>
				renderer.filterRenderer
					?.getHandler(filter.processor)
					?.replacesElementRender?.(filter) ?? false,
			filterNeedsBackdrop: (filter) =>
				renderer.filterRenderer
					?.getHandler(filter.processor)
					?.getRenderConfigure?.(filter).needsBackdrop ?? false,
		};

		// Expand appearance preset refs once so serialization only sees concrete filters.
		const elementsMap = new Map(Object.entries(doc.objects));
		resolveElementsMapAppearance(elementsMap, doc);

		return {
			document: doc,
			elementsMap,
			builder,
			mapper: createCoordMapper(artboard),
			viewBox: { width: artboard.width, height: artboard.height },
			classify,
			cullBounds: artboardBounds,
			filterResolver: {
				getHandler: (processor) =>
					renderer.filterRenderer?.getHandler(processor),
				geometryResults: renderer.getGeometryResults(doc.id),
				calculateExpansion: (filters, bounds) =>
					renderer.filterRenderer?.calculateExpansion(filters, bounds) ?? 0,
			},
			outlineText: (element) =>
				textRenderer
					? textRenderer.textElementToOutlinedPaths(element)
					: Promise.resolve({
							outlinedPaths: [],
							bounds: {
								minX: 0,
								minY: 0,
								maxX: 0,
								maxY: 0,
								width: 0,
								height: 0,
							},
						}),
			getTextPaintSource: (element) =>
				textRenderer?.getFlowHead(element) ?? element,
			renderRasterRun: (elementIds, backdropIds) =>
				renderRasterChunk(
					renderer,
					doc,
					elementIds,
					artboardBounds,
					rasterScale,
					backdropIds,
				),
			renderRasterOverride: (overrideDoc, elementIds, silhouetteBlack) =>
				renderRasterChunk(
					renderer,
					overrideDoc,
					elementIds,
					artboardBounds,
					rasterScale,
					[],
					silhouetteBlack,
				),
			outlineStrokes: this.options.outlineStrokes ?? false,
			patternBaseIds: new Map(),
			state: { invertFilterId: null },
		};
	}
}

/**
 * The document to export: the live one, or a copy rewritten by the options.
 * The copy gets its own id so its renders never share cache entries with the
 * live document's elements.
 */
async function prepareDocument(
	doc: Document,
	renderer: ExportRenderer,
	options: SVGExportOptions,
): Promise<Document> {
	if (!options.disableIncompatibleFilters && !options.outlineStrokes) {
		return doc;
	}
	// Preset appearances are expanded first so their filters are rewritten too.
	const elements = new Map(Object.entries(doc.objects));
	resolveElementsMapAppearance(elements, doc);
	if (options.disableIncompatibleFilters) {
		disableIncompatibleFilters(elements, renderer);
	}
	const objects = createNullProtoRecord(elements);
	if (options.outlineStrokes) {
		// Texts are laid out from the live document, whose flow chains and
		// axis bindings the copy is still rewriting.
		const restoreTextDocumentResolver =
			renderer.ensureTextDocumentResolver(doc);
		try {
			await outlineStrokes(doc, objects, renderer);
		} finally {
			restoreTextDocumentResolver();
		}
	}
	return { ...doc, id: generateUid("svg-export"), objects };
}

/** Disable the filters SVG cannot express, sub-filters included. */
function disableIncompatibleFilters(
	elements: Map<string, AnyArtObject>,
	renderer: ExportRenderer,
): void {
	const disable = (filter: Filter): Filter => {
		const compatible =
			isSvgNativeFilter(filter.processor) ||
			classifyFilterHandler(
				renderer.filterRenderer?.getHandler(filter.processor),
			) !== "raster";
		return {
			...filter,
			...(compatible ? {} : { enabled: false }),
			...(filter.subFilters
				? { subFilters: filter.subFilters.map(disable) }
				: {}),
		};
	};
	for (const [id, element] of elements) {
		if (!element.filters) continue;
		elements.set(id, {
			...element,
			filters: mapLocalAppearances(element.filters, (filters) =>
				filters.map(disable),
			),
		});
	}
}

/**
 * Replace every drawn path and compound path in `objects` with its stroke
 * outline. The walk follows layers, group children, masks and defs, so
 * compound path sources, clip shapes and text axis paths keep their geometry
 * for the elements that read it. An outlined owner moves its mask elements
 * before they are reached, so their own outline starts from where they draw.
 * A knockout group's child that would become a group is split into its paths
 * instead (see splitIntoKnockoutUnits). A text whose stroke the outline can
 * reproduce turns into the paths it is drawn as first (see
 * replaceTextWithDrawPaths).
 */
async function outlineStrokes(
	doc: Document,
	objects: Record<string, AnyArtObject>,
	renderer: ExportRenderer,
): Promise<void> {
	const deps = {
		objects,
		filterRenderer: {
			getHandler: (processor: string) =>
				renderer.filterRenderer?.getHandler(processor),
			geometryResults: renderer.getGeometryResults(doc.id),
		},
	};
	const textAxisPathIds = collectTextAxisPathIds(doc);
	const knockoutParentIds = new Map<string, string>();
	const visited = new Set<string>();
	const pending = [
		...listLayers(doc.layerNodes).flatMap((layer) => layer.elementIds),
		...Object.values(doc.defs ?? {}).flatMap((def) => def.rootElementIds),
	];
	for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
		// Broken documents can reference an element from inside itself.
		if (visited.has(id)) continue;
		visited.add(id);
		const element = objects[id];
		if (!element || element.isGuide) continue;
		pending.push(...(element.mask?.elementIds ?? []));
		if (element.type === "group") {
			const childIds = element.childIds.filter(
				(childId) => childId !== element.clipPathId,
			);
			if (element.compositionMode === "knockout") {
				for (const childId of childIds) knockoutParentIds.set(childId, id);
			}
			pending.push(...childIds);
			continue;
		}
		if (element.type === "text") {
			pending.push(
				...(await replaceTextWithDrawPaths(objects, element, renderer)),
			);
			continue;
		}
		if (element.type !== "path" && element.type !== "compound-path") continue;
		if (textAxisPathIds.has(id)) continue;

		const result = buildStrokeOutline(element, deps);
		if (!result) continue;
		for (const [maskId, transform] of result.maskTransforms) {
			objects[maskId] = { ...objects[maskId], transform };
		}
		const knockoutParentId = knockoutParentIds.get(id);
		if (knockoutParentId && isSplittable(result.root)) {
			splitIntoKnockoutUnits(objects, knockoutParentId, result);
			continue;
		}
		for (const outlined of [result.root, ...result.children]) {
			objects[outlined.id] = outlined;
		}
	}
}

/**
 * Put the paths each text of `element`'s flow chain is drawn as in its place,
 * under a group that takes over the text's id, transform, mask and
 * visibility, and return the ids of those paths. A text with a solid
 * geometric stroke appearance otherwise exports as an image, because the
 * serializer only paints a text's own run styles. A chain turns into paths as
 * a whole or not at all: the serializer lays out each text of a chain from
 * the other texts in the copy, and a group in their place would leave it
 * nothing to read. A chain with any other enabled filter or bound to an axis
 * path stays as it is, since those reshape or underlay the glyphs in ways
 * the paths do not carry.
 */
async function replaceTextWithDrawPaths(
	objects: Record<string, AnyArtObject>,
	element: TextElement,
	renderer: ExportRenderer,
): Promise<string[]> {
	const textRenderer = renderer.getTextRenderer();
	if (!textRenderer) return [];
	const texts = (textRenderer.getFlowChainMembers(element) ?? [element]).map(
		(member) => {
			const copy = objects[member.id];
			return copy?.type === "text" ? copy : member;
		},
	);
	if (
		!texts.some((text) =>
			localAppearances(text.filters).some(isOutlinableStroke),
		) ||
		texts.some(
			(text) =>
				text.axisBinding ||
				localAppearances(text.filters).some(
					(filter) =>
						isFilterEnabled(filter) &&
						filter.processor !== "content" &&
						!isPaintAppearance(filter),
				),
		)
	) {
		return [];
	}

	const pathIds: string[] = [];
	for (const text of texts) {
		const { paths: glyphs } = await textRenderer.textElementToPaths(text);
		const drawPaths = resolveTextElementDrawPaths(
			text,
			glyphs,
			textRenderer.getFlowHead(text).defaultStyle,
		);
		// The glyphs sit at the text's x/y inside its transform.
		const placement = {
			x: text.x,
			y: text.y,
			rotation: 0,
			scaleX: 1,
			scaleY: 1,
		};
		for (const path of drawPaths) {
			objects[path.id] = { ...path, transform: placement };
			pathIds.push(path.id);
		}
		objects[text.id] = {
			type: "group",
			id: text.id,
			childIds: drawPaths.map((path) => path.id),
			opacity: 1,
			blendMode: "normal",
			compositionMode: text.compositionMode,
			visible: text.visible,
			mask: text.mask,
			transform: text.transform,
		} satisfies Group;
	}
	return pathIds;
}

/**
 * Whether an outlined element can stand in its knockout group as its paths
 * alone: a group root that carries nothing but its content.
 */
function isSplittable(root: Path | Group): root is Group {
	return (
		root.type === "group" &&
		(root.filters ?? []).every(
			(entry) => !isAppearancePresetRef(entry) && entry.processor === "content",
		)
	);
}

/**
 * Put an outlined element's paths in its place in the knockout group, each
 * carrying the element's opacity, blend and mask. A knockout group knocks out
 * each fill and stroke of a path on its own, so the paths knock out exactly
 * as the element's paints did, and each stays a vector unit instead of the
 * rasterized unit a group child becomes.
 */
function splitIntoKnockoutUnits(
	objects: Record<string, AnyArtObject>,
	knockoutParentId: string,
	{ root, children }: StrokeOutlineResult,
): void {
	for (const child of children) {
		objects[child.id] = {
			...child,
			opacity: root.opacity,
			blendMode: root.blendMode,
			compositionMode: root.compositionMode,
			visible: root.visible,
			mask: root.mask,
		};
	}
	const parent = objects[knockoutParentId];
	if (parent?.type !== "group") return;
	objects[knockoutParentId] = {
		...parent,
		childIds: parent.childIds.flatMap((childId) =>
			childId === root.id ? children.map((child) => child.id) : [childId],
		),
	};
}

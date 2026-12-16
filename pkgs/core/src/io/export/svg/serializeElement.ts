import { localAppearances } from "../../../document/appearancePresets";
import { buildClipPathStrokeElement } from "../../../document/clipPathStroke";
import { calculatePreFilteredElementBounds } from "../../../document/elementGeometry/filteredBounds";
import {
	type GeometricStrokeShape,
	tessellateGeometricStroke,
} from "../../../document/elementGeometry/geometricStroke";
import {
	buildImageRoundedOutline,
	hasImageCornerRadius,
} from "../../../document/elementGeometry/imageGeometry";
import {
	resolveElementGeometry,
	toCompoundSourceWorldPath,
} from "../../../document/elementGeometry/preFilters";
import type { FilterRenderer } from "../../../renderer/canvas/pipeline/FilterRenderer";
import {
	type AnyArtObject,
	type BoundingBox,
	type CompoundPath,
	type CubicBezierSegment,
	type Document,
	type ElementTransform,
	type FillAppearance,
	type FillColor,
	type Filter,
	type Group,
	getTransform,
	type ImageObject,
	isBinaryResource,
	isFilterEnabled,
	isIdentityTransform,
	isVisibleFill,
	isVisibleStroke,
	type ObjectMask,
	type Path,
	type PathSegment,
	type PatternFill,
	type StrokeAppearance,
	type TextElement,
} from "../../../schema";
import type { OutlinedGlyphPath } from "../../../typography/TextRenderer";
import { bakeCompoundPathSegments } from "../../../utils/geometry/generate/compoundBake";
import { deviceScaleBucket } from "../../../utils/geometry/measure/curveTolerance";
import { calculateSegmentListBounds } from "../../../utils/geometry/measure/pathBounds";
import { expandBounds } from "../../../utils/geometry/primitives/box";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import { boundsIntersect } from "../../../utils/geometry/query/hitTest";
import {
	composeTransforms,
	transformBounds,
} from "../../../utils/geometry/space/coordinates";
import {
	reconstructSegmentsFromWorld,
	transformSegmentsToWorld,
} from "../../../utils/geometry/space/worldSegments";
import { createNullProtoRecord } from "../../../utils/lang";
import { isPaintAppearance, splitAppearanceCopies } from "./appearanceCopies";
import {
	type ClassifyOptions,
	classifyElement,
	planLayerItems,
	resolveStrokeOutlineShape,
} from "./classify";
import { bytesToDataUrl } from "./dataUrl";
import {
	colorToSvgPaint,
	gradientToSvgPaint,
	type SvgPaint,
} from "./paintServer";
import {
	boundsUnitAffine,
	composeWorldAffine,
	createCoordMapper,
	elementTransformToWorldAffine,
	formatNumber,
	type SvgCoordMapper,
	segmentsToPathData,
	svgMatrixToString,
	triangleUnionPathData,
	uniformTransformScale,
	type WorldAffine,
} from "./pathData";
import type { RasterChunkResult } from "./rasterChunk";
import type { SvgDocumentBuilder, SvgNode } from "./svgBuilder";
import {
	collectSvgFilterChain,
	isSvgNativeFilter,
	svgFilterPrimitives,
} from "./svgFilterPrimitives";

/** Everything element serialization needs, wired once by the exporter. */
export interface SerializeContext {
	document: Document;
	/** Map view of document.objects for bounds helpers that need one. */
	elementsMap: ReadonlyMap<string, AnyArtObject>;
	builder: SvgDocumentBuilder;
	mapper: SvgCoordMapper;
	viewBox: { width: number; height: number };
	classify: ClassifyOptions;
	/**
	 * Region this context's output can actually show, in the SAME space the
	 * geometry is serialized in (world artboard bounds; the tile rect for
	 * pattern-tile serialization). Elements whose painted bounds do not reach
	 * it are dropped instead of shipping invisible markup.
	 */
	cullBounds: BoundingBox;
	filterResolver: Pick<FilterRenderer, "getHandler" | "calculateExpansion">;
	/** Paint glyph strokes as the filled shape of their band (SVGExporter's outlineStrokes). */
	outlineStrokes: boolean;
	outlineText(element: TextElement): Promise<{
		outlinedPaths: OutlinedGlyphPath[];
		bounds: BoundingBox;
	}>;
	/** Flow-chain head carrying the run styles (TextRenderer.getFlowHead). */
	getTextPaintSource(element: TextElement): TextElement;
	renderRasterRun(
		elementIds: string[],
		backdropIds?: readonly string[],
	): Promise<RasterChunkResult | null>;
	/** Render a synthetic single-element document (e.g. a blurred cutout
	 *  appearance inside a knockout group) to a PNG chunk, optionally zeroing
	 *  RGB to pure black for use inside an SVG <mask>. */
	renderRasterOverride?: (
		overrideDoc: Document,
		elementIds: string[],
		silhouetteBlack?: boolean,
	) => Promise<RasterChunkResult | null>;
	/** Base <pattern> id per DefEntry id; null = unusable def. */
	patternBaseIds: Map<string, string | null>;
	/** Lazily-allocated shared defs (luminance-invert filter for inverted masks). */
	state: { invertFilterId: string | null };
}

/**
 * Serialize one z-ordered id list (layer elementIds / group childIds) into
 * SVG nodes: vector items are serialized in place, raster runs become
 * data-URL <image> chunks.
 */
export async function serializePlanItems(
	elementIds: readonly string[],
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode[]> {
	const nodes: SvgNode[] = [];
	for (const item of planLayerItems(elementIds, ctx.classify, ancestor)) {
		if (item.kind === "raster") {
			const chunk = await ctx.renderRasterRun(
				item.elementIds,
				item.backdropIds,
			);
			if (!chunk) continue;
			const topLeft = ctx.mapper.point({
				x: chunk.bounds.minX,
				y: chunk.bounds.maxY,
			});
			nodes.push({
				tag: "image",
				attrs: {
					x: topLeft.x,
					y: topLeft.y,
					width: chunk.bounds.width,
					height: chunk.bounds.height,
					preserveAspectRatio: "none",
					...(item.blendMode
						? { style: `mix-blend-mode:${item.blendMode}` }
						: {}),
					// Illustrator reads only xlink:href and reports a missing linked file for href
					"xlink:href": chunk.dataUrl,
				},
			});
			continue;
		}

		const element = ctx.document.objects[item.elementId];
		if (!element) continue;
		const node = await serializeVectorElement(element, ctx, ancestor);
		if (node) nodes.push(node);
	}
	return nodes;
}

async function serializeVectorElement(
	element: AnyArtObject,
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const copies = splitAppearanceCopies(element);
	if (copies) return serializeAppearanceCopies(element, copies, ctx, ancestor);

	switch (element.type) {
		case "path":
			return serializePathLike(element, element.segments, ctx, ancestor);
		case "compound-path":
			return serializePathLike(
				element,
				bakeCompoundPathSegments(
					element,
					(id) => ctx.document.objects[id],
					(path) => toCompoundSourceWorldPath(path, ctx.filterResolver),
				),
				ctx,
				ancestor,
			);
		case "group":
			return serializeGroup(element, ctx, ancestor);
		case "image":
			return serializeImage(element, ctx, ancestor);
		case "text":
			return serializeText(element, ctx, ancestor);
		default:
			return null;
	}
}

// --- Path / CompoundPath ---

async function serializePathLike(
	element: Path | CompoundPath,
	localSegments: CubicBezierSegment[],
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const geometry = resolveElementGeometry(
		localSegments,
		localAppearances(element.filters),
		ctx.filterResolver,
	);
	if (geometry.length === 0) return null;

	const composed = composeAncestor(ancestor, getTransform(element));
	const worldSegments = bakeSegmentsToWorld(geometry, composed);
	const d = segmentsToPathData(worldSegments, ctx.mapper);
	if (!d) return null;

	const worldBounds = calculateSegmentListBounds(worldSegments);
	if (!worldBounds) return null;
	const svgFilter = registerSvgFilter(element, ctx, ancestor);

	// The renderer evaluates gradient/pattern uv in the element's LOCAL
	// (pre-transform) space (gradientFill.wgsl), so paints must ride the
	// element transform instead of the world-baked bbox.
	const localBounds = calculateSegmentListBounds(geometry);
	const localToWorld = elementTransformToWorldAffine(composed);
	// A constant-width stroke scales with the transform in the renderer; a
	// non-uniform/skewed transform is classified as raster before reaching here.
	const strokeScale = uniformTransformScale(composed) ?? 1;

	// Cull elements whose painted area (geometry + stroke reach, or the whole
	// filter region when a filter can move paint) cannot touch the visible
	// region — invisible markup must not ship in the export.
	// Outside-aligned strokes reach a full width out, and maxStrokeWidth already
	// reports the width itself rather than half of it.
	const cullMargin = maxStrokeWidth(element) * strokeScale;
	const paintedBounds =
		svgFilter?.region ??
		(cullMargin > 0 ? expandBounds(worldBounds, cullMargin) : worldBounds);
	if (!boundsIntersect(paintedBounds, ctx.cullBounds)) return null;

	// With a filter the element opacity must apply AFTER the filter (the
	// renderer composites the filtered result at element alpha), so it rides
	// the wrapper instead of each shape's paint.
	const elementAlpha = svgFilter ? 1 : element.opacity;
	const shapes: SvgNode[] = [];
	for (const filter of localAppearances(element.filters)) {
		if (!isFilterEnabled(filter)) continue;
		if (filter.processor === "fill") {
			const fillAppearance = filter as FillAppearance;
			if (!isVisibleFill(fillAppearance)) continue;
			if (!localBounds) continue;
			const fill = fillAppearance.paramData.params.fill;
			const paint = await resolveFillPaint(
				fill,
				{
					localBounds,
					patternAnchorBounds:
						calculateSegmentListBounds(localSegments) ?? localBounds,
					localToWorld,
				},
				ctx,
			);
			if (paint.paint === "none") continue;
			shapes.push({
				tag: "path",
				attrs: {
					d,
					fill: paint.paint,
					...opacityAttr(
						"fill-opacity",
						paint.opacity * filter.opacity * elementAlpha,
					),
				},
			});
		} else if (filter.processor === "stroke") {
			const strokeAppearance = filter as StrokeAppearance;
			const outlineShape = resolveStrokeOutlineShape(element, strokeAppearance);
			if (outlineShape) {
				const node = outlinedStrokeNode(
					strokeAppearance,
					geometry,
					outlineShape,
					localToWorld,
					elementAlpha,
					ctx,
				);
				if (node) shapes.push(node);
				continue;
			}
			shapes.push(
				...strokeAppearanceToNodes(
					strokeAppearance,
					d,
					worldSegments,
					strokeScale,
					elementAlpha,
					ctx,
				),
			);
		}
	}
	if (shapes.length === 0) return null;

	// Element opacity is already distributed into each shape's paint opacity
	// (the renderer applies it per appearance, non-isolated), so the wrapper
	// must not add a second, isolated group opacity.
	return wrapElement(
		mergeFillStrokePairs(shapes),
		element,
		ctx,
		composed,
		{},
		svgFilter !== null,
		svgFilter,
	);
}

/**
 * Stack the per-appearance copies of an element inside one wrapper carrying
 * the element's opacity, blend, mask and `svg:*` chain. The renderer
 * composites appearances in an isolated texture when one of them blends or
 * runs a sub-filter on its own raster, so the copies then share an isolated
 * group; with geometry sub-filters alone it draws them straight onto the
 * canvas at element opacity, so each copy then carries that opacity itself.
 */
async function serializeAppearanceCopies(
	element: AnyArtObject,
	copies: Array<Path | CompoundPath>,
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const svgFilter = registerSvgFilter(element, ctx, ancestor);
	const cullBounds = innerCullBounds(svgFilter, ctx.cullBounds);
	if (cullBounds === null) return null;

	const isolated =
		svgFilter !== null ||
		copies.some(
			(copy) =>
				copy.blendMode !== "normal" ||
				collectSvgFilterChain(copy.filters).length > 0,
		);
	const nodes: SvgNode[] = [];
	for (const copy of copies) {
		const node = await serializeVectorElement(
			isolated ? { ...copy, opacity: 1 } : copy,
			{ ...ctx, cullBounds },
			ancestor,
		);
		if (node) nodes.push(node);
	}
	if (nodes.length === 0) return null;

	return wrapElement(
		nodes,
		element,
		ctx,
		composeAncestor(ancestor, getTransform(element)),
		isolated ? { style: "isolation:isolate" } : {},
		isolated,
		svgFilter,
	);
}

/**
 * Collapse an adjacent fill `<path>` / stroke `<path>` pair of the same
 * geometry into one `<path fill stroke>`. A single SVG path paints fill then
 * stroke by default, matching a fill under its stroke; the reverse order is
 * expressed with `paint-order="stroke"`.
 */
function mergeFillStrokePairs(shapes: SvgNode[]): SvgNode[] {
	const merged: SvgNode[] = [];
	for (const shape of shapes) {
		const prev = merged.at(-1);
		if (
			prev &&
			prev.tag === "path" &&
			shape.tag === "path" &&
			prev.attrs.d === shape.attrs.d &&
			// A clipped or masked stroke must not hand its clip to the fill.
			!isClipped(prev) &&
			!isClipped(shape)
		) {
			if (isFillOnlyPath(prev) && isStrokeOnlyPath(shape)) {
				const { d: _d, fill: _none, ...strokeAttrs } = shape.attrs;
				prev.attrs = { ...prev.attrs, ...strokeAttrs };
				continue;
			}
			if (isStrokeOnlyPath(prev) && isFillOnlyPath(shape)) {
				const { d: _d, ...fillAttrs } = shape.attrs;
				prev.attrs = { ...prev.attrs, ...fillAttrs, "paint-order": "stroke" };
				continue;
			}
		}
		merged.push(shape);
	}
	return merged;
}

function isClipped(node: SvgNode): boolean {
	return node.attrs["clip-path"] !== undefined || node.attrs.mask !== undefined;
}

function isFillOnlyPath(node: SvgNode): boolean {
	return node.attrs.fill !== "none" && node.attrs.stroke === undefined;
}

function isStrokeOnlyPath(node: SvgNode): boolean {
	return node.attrs.fill === "none" && node.attrs.stroke !== undefined;
}

/**
 * Paint one stroke appearance. An inside- or outside-aligned stroke has no SVG
 * attribute of its own, so it is drawn at twice the width with half of it
 * clipped away. Open subpaths render centered and are split into a node of
 * their own, since a clip covering the whole element would trim them too.
 */
function strokeAppearanceToNodes(
	appearance: StrokeAppearance,
	d: string,
	worldSegments: CubicBezierSegment[],
	strokeScale: number,
	elementAlpha: number,
	ctx: SerializeContext,
): SvgNode[] {
	const align = appearance.paramData.params.brushSettings?.stroking?.align;
	if (!align || align === "center") {
		const node = strokeNode(appearance, d, strokeScale, elementAlpha);
		return node ? [node] : [];
	}

	const subPaths = splitIntoSubPaths(worldSegments);
	const closed = subPaths.filter((sub) => sub.at(-1)?.isClosed === true);
	if (closed.length === 0) {
		const node = strokeNode(appearance, d, strokeScale, elementAlpha);
		return node ? [node] : [];
	}

	const closedD = segmentsToPathData(closed.flat(), ctx.mapper);
	const alignedNode = strokeNode(
		appearance,
		closedD,
		strokeScale * 2,
		elementAlpha,
	);
	if (!alignedNode) return [];
	alignedNode.attrs[align === "inside" ? "clip-path" : "mask"] = `url(#${
		align === "inside"
			? registerPathClip(closedD, ctx)
			: registerPathHoleMask(closedD, ctx)
	})`;

	const open = subPaths.filter((sub) => sub.at(-1)?.isClosed !== true);
	if (open.length === 0) return [alignedNode];

	const openNode = strokeNode(
		appearance,
		segmentsToPathData(open.flat(), ctx.mapper),
		strokeScale,
		elementAlpha,
	);
	return openNode ? [alignedNode, openNode] : [alignedNode];
}

/** Keep only what the path encloses. */
function registerPathClip(d: string, ctx: SerializeContext): string {
	const id = ctx.builder.allocId("clip");
	ctx.builder.addDef({
		tag: "clipPath",
		attrs: { id, clipPathUnits: "userSpaceOnUse" },
		children: [{ tag: "path", attrs: { d } }],
	});
	return id;
}

/** Keep everything the path does NOT enclose. */
function registerPathHoleMask(d: string, ctx: SerializeContext): string {
	const id = ctx.builder.allocId("mask");
	ctx.builder.addDef({
		tag: "mask",
		attrs: {
			id,
			maskUnits: "userSpaceOnUse",
			x: 0,
			y: 0,
			width: ctx.viewBox.width,
			height: ctx.viewBox.height,
		},
		children: [
			{
				tag: "rect",
				attrs: {
					x: 0,
					y: 0,
					width: ctx.viewBox.width,
					height: ctx.viewBox.height,
					fill: "#ffffff",
				},
			},
			{ tag: "path", attrs: { d, fill: "#000000" } },
		],
	});
	return id;
}

/** Paint a variable-width stroke as the filled outline of its band. */
function outlinedStrokeNode(
	appearance: StrokeAppearance,
	localSegments: CubicBezierSegment[],
	shape: GeometricStrokeShape,
	localToWorld: WorldAffine,
	elementAlpha: number,
	ctx: SerializeContext,
): SvgNode | null {
	const params = appearance.paramData.params;
	if (params.strokeColor.type !== "solid") return null;
	if (!isVisibleStroke(appearance)) return null;

	return strokeBandNode(
		localSegments,
		shape,
		localToWorld,
		colorToSvgPaint(params.strokeColor.color),
		appearance.opacity * elementAlpha,
		ctx,
	);
}

/**
 * Fill the band a stroke paints along `localSegments`. The band is tessellated
 * in local space exactly as the renderer does, mapped through `localToWorld`,
 * and unioned into non-overlapping rings.
 */
function strokeBandNode(
	localSegments: CubicBezierSegment[],
	shape: GeometricStrokeShape,
	localToWorld: WorldAffine,
	paint: SvgPaint,
	opacity: number,
	ctx: SerializeContext,
): SvgNode | null {
	const { triangles } = tessellateGeometricStroke(
		localSegments,
		shape,
		deviceScaleBucket({
			a: localToWorld.m00,
			b: localToWorld.m10,
			c: localToWorld.m01,
			d: localToWorld.m11,
		}),
		false,
	);
	const d = triangleUnionPathData(triangles, localToWorld, ctx.mapper);
	if (!d) return null;

	return {
		tag: "path",
		attrs: {
			d,
			fill: paint.paint,
			...opacityAttr("fill-opacity", paint.opacity * opacity),
		},
	};
}

function strokeNode(
	appearance: StrokeAppearance,
	d: string,
	strokeScale: number,
	elementAlpha: number,
): SvgNode | null {
	const params = appearance.paramData.params;
	if (params.strokeColor.type !== "solid") return null;
	if (!isVisibleStroke(appearance)) return null;
	const paint = colorToSvgPaint(params.strokeColor.color);

	const stroking = params.brushSettings?.stroking;
	const miterLimit = stroking?.miterLimit ?? 4;

	return {
		tag: "path",
		attrs: {
			d,
			fill: "none",
			stroke: paint.paint,
			...opacityAttr(
				"stroke-opacity",
				paint.opacity * appearance.opacity * elementAlpha,
			),
			"stroke-width":
				(params.brushSettings?.properties.size?.base ?? 1) * strokeScale,
			"stroke-linecap": stroking?.lineCap ?? "round",
			"stroke-linejoin": stroking?.lineJoin ?? "round",
			// 4 is the SVG default
			...(miterLimit !== 4 ? { "stroke-miterlimit": miterLimit } : {}),
			...(stroking?.dashArray?.length
				? {
						"stroke-dasharray": stroking.dashArray
							.map((v) => v * strokeScale)
							.join(" "),
					}
				: {}),
			...(stroking?.dashOffset
				? { "stroke-dashoffset": stroking.dashOffset * strokeScale }
				: {}),
		},
	};
}

// --- Group ---

async function serializeGroup(
	group: Group,
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const composed = composeAncestor(ancestor, getTransform(group));
	const childIds = group.childIds.filter((id) => id !== group.clipPathId);
	const svgFilter = registerSvgFilter(group, ctx, ancestor);
	const childCullBounds = innerCullBounds(svgFilter, ctx.cullBounds);
	if (childCullBounds === null) return null;
	const children =
		group.compositionMode === "knockout"
			? await serializeKnockoutChildren(
					childIds,
					{ ...ctx, cullBounds: childCullBounds },
					composed,
				)
			: await serializePlanItems(
					childIds,
					{ ...ctx, cullBounds: childCullBounds },
					composed,
				);
	const clipSource = group.clipPathId
		? ctx.document.objects[group.clipPathId]
		: undefined;
	// The clip path stroke sits over the group, outside its clip.
	const clipPathStroke = buildClipPathStrokeElement(
		group,
		(id) => ctx.document.objects[id],
	);
	const clipPathStrokeNode = clipPathStroke
		? await serializeVectorElement(clipPathStroke, ctx, composed)
		: null;
	const groupNode =
		children.length > 0
			? await wrapElement(
					children,
					group,
					ctx,
					composed,
					await clipPathAttrs(clipSource, ctx, composed),
					true,
					svgFilter,
				)
			: null;
	if (!clipPathStrokeNode) return groupNode;
	if (!groupNode) return clipPathStrokeNode;
	return { tag: "g", attrs: {}, children: [groupNode, clipPathStrokeNode] };
}

/** The clip-path attribute of a group clipped by `clipSource`, which
 *  registers the clip path def. */
async function clipPathAttrs(
	clipSource: AnyArtObject | undefined,
	ctx: SerializeContext,
	composed: ElementTransform,
): Promise<Record<string, string | number>> {
	if (!clipSource) return {};
	const clipId = await registerClipPath(clipSource, ctx, composed);
	return clipId ? { "clip-path": `url(#${clipId})` } : {};
}

interface KnockoutUnit {
	visibleNode: SvgNode | null;
	silhouetteNode: SvgNode | null;
}

/**
 * Serialize a knockout group's children using SVG <mask> elements: each unit
 * (element or individual fill/stroke appearance) is masked by a white rect
 * minus the pure-black silhouettes of every unit stacked above it. Vector
 * units emit vector black silhouettes; raster units (e.g. blurred 0%-opacity
 * cutout strokes) rasterize at full coverage with RGB zeroed to black and
 * embed as <image> inside the shared <defs> silhouette.
 */
async function serializeKnockoutChildren(
	childIds: readonly string[],
	ctx: SerializeContext,
	ancestor: ElementTransform,
): Promise<SvgNode[]> {
	const units: KnockoutUnit[] = [];
	for (const childId of childIds) {
		const child = ctx.document.objects[childId];
		if (!child || child.visible === false) continue;

		if (child.type === "path" || child.type === "compound-path") {
			const enabledFilters = localAppearances(child.filters).filter(
				isFilterEnabled,
			);
			const nonPaint = enabledFilters.filter((f) => !isPaintAppearance(f));
			const hasElementPostFilter = nonPaint.some(
				(f) =>
					isSvgNativeFilter(f.processor) ||
					ctx.classify.filterKind(f) !== "geometry",
			);
			if (!hasElementPostFilter) {
				const paintApps = enabledFilters.filter(isPaintAppearance);
				for (const app of paintApps) {
					const effectiveOpacity = child.opacity * app.opacity;
					const effectiveBlend =
						app.blendMode !== "normal" ? app.blendMode : child.blendMode;
					const singleBase: Path | CompoundPath = {
						...child,
						opacity: effectiveOpacity,
						blendMode: effectiveBlend,
						compositionMode: "normal",
						filters: [
							...nonPaint,
							{
								...app,
								opacity: 1,
								blendMode: "normal",
								subFilters: undefined,
							},
							...(app.subFilters ?? []),
						],
					};
					const coverageEl: Path | CompoundPath = {
						...singleBase,
						opacity: 1,
						blendMode: "normal",
					};
					const cls = classifyElement(coverageEl, ctx.classify, ancestor);

					let visibleNode: SvgNode | null = null;
					if (effectiveOpacity > 0) {
						visibleNode =
							cls !== "raster"
								? await serializeVectorElement(singleBase, ctx, ancestor)
								: await rasterizeOverrideElement(
										singleBase,
										ctx,
										ancestor,
										false,
									);
					}

					let silhouetteNode: SvgNode | null = null;
					if (cls !== "raster") {
						const blackEl: Path | CompoundPath = {
							...coverageEl,
							filters: [
								...nonPaint,
								toBlackSilhouetteAppearance(app),
								...(app.subFilters ?? []),
							],
						};
						silhouetteNode = await serializeVectorElement(
							blackEl,
							ctx,
							ancestor,
						);
					} else {
						silhouetteNode = await rasterizeOverrideElement(
							coverageEl,
							ctx,
							ancestor,
							true,
						);
					}
					if (visibleNode || silhouetteNode) {
						units.push({ visibleNode, silhouetteNode });
					}
				}
				continue;
			}
		}

		// Non-vector-path children or elements with element-level post-filters:
		// serialize visibly as one unit and rasterize their full-coverage black
		// silhouette for masking earlier siblings.
		let visibleNode: SvgNode | null = null;
		if (child.opacity > 0) {
			const planned = await serializePlanItems([child.id], ctx, ancestor);
			if (planned.length === 1) {
				visibleNode = planned[0];
			} else if (planned.length > 1) {
				visibleNode = { tag: "g", attrs: {}, children: planned };
			}
		}
		const coverageChild: AnyArtObject = {
			...child,
			opacity: 1,
			blendMode: "normal",
			compositionMode: "normal",
		};
		const silhouetteNode = await rasterizeOverrideElement(
			coverageChild,
			ctx,
			ancestor,
			true,
		);
		if (visibleNode || silhouetteNode) {
			units.push({ visibleNode, silhouetteNode });
		}
	}

	if (units.length === 0) return [];

	// Define each upper unit's black silhouette once in <defs> so lower masks
	// share it via <use> without duplicating path data or PNG data URLs.
	const silhouetteIds: Array<string | null> = units.map(() => null);
	for (let j = 1; j < units.length; j++) {
		const silhouette = units[j].silhouetteNode;
		if (!silhouette) continue;
		const id = ctx.builder.allocId("ko");
		ctx.builder.addDef({
			tag: "g",
			attrs: { id },
			children: [silhouette],
		});
		silhouetteIds[j] = id;
	}

	const output: SvgNode[] = [];
	for (let i = 0; i < units.length; i++) {
		const visible = units[i].visibleNode;
		if (!visible) continue;
		const upperIds: string[] = [];
		for (let j = i + 1; j < units.length; j++) {
			const sid = silhouetteIds[j];
			if (sid) upperIds.push(sid);
		}
		if (upperIds.length === 0) {
			output.push(visible);
			continue;
		}
		const maskId = ctx.builder.allocId("mask");
		ctx.builder.addDef({
			tag: "mask",
			attrs: {
				id: maskId,
				maskUnits: "userSpaceOnUse",
				x: 0,
				y: 0,
				width: ctx.viewBox.width,
				height: ctx.viewBox.height,
			},
			children: [
				{
					tag: "rect",
					attrs: {
						x: 0,
						y: 0,
						width: ctx.viewBox.width,
						height: ctx.viewBox.height,
						fill: "#ffffff",
					},
				},
				...upperIds.map(
					(id): SvgNode => ({
						tag: "use",
						attrs: { "xlink:href": `#${id}` },
					}),
				),
			],
		});
		output.push({
			tag: "g",
			attrs: { mask: `url(#${maskId})` },
			children: [visible],
		});
	}
	return output;
}

function toBlackSilhouetteAppearance(app: Filter): Filter {
	const black = {
		type: "solid" as const,
		color: { type: "rgb" as const, r: 0, g: 0, b: 0, a: 1 },
	};
	if (app.processor === "fill") {
		const fillApp = app as FillAppearance;
		return {
			...fillApp,
			opacity: 1,
			blendMode: "normal",
			subFilters: undefined,
			paramData: {
				...fillApp.paramData,
				params: { ...fillApp.paramData.params, fill: black },
			},
		};
	}
	const strokeApp = app as StrokeAppearance;
	return {
		...strokeApp,
		opacity: 1,
		blendMode: "normal",
		subFilters: undefined,
		paramData: {
			...strokeApp.paramData,
			params: { ...strokeApp.paramData.params, strokeColor: black },
		},
	};
}

async function rasterizeOverrideElement(
	element: AnyArtObject,
	ctx: SerializeContext,
	ancestor: ElementTransform,
	silhouetteBlack: boolean,
): Promise<SvgNode | null> {
	if (!ctx.renderRasterOverride) return null;
	const syntheticScope = ctx.builder.allocId("ko");
	const placed: AnyArtObject = {
		...element,
		transform: composeAncestor(ancestor, getTransform(element)),
	};
	const overrideObjects = createNullProtoRecord<AnyArtObject>();
	for (const [id, obj] of Object.entries(ctx.document.objects)) {
		if (id === element.id) continue;
		if (obj.type === "group" && obj.childIds.includes(element.id)) {
			overrideObjects[id] = {
				...obj,
				childIds: obj.childIds.filter((cid) => cid !== element.id),
				...(obj.clipPathId === element.id ? { clipPathId: undefined } : {}),
			};
			continue;
		}
		if (obj.type === "mesh" && obj.childIds.includes(element.id)) {
			overrideObjects[id] = {
				...obj,
				childIds: obj.childIds.filter((cid) => cid !== element.id),
			};
			continue;
		}
		if (obj.type === "repeat" && obj.sourceIds.includes(element.id)) {
			overrideObjects[id] = {
				...obj,
				sourceIds: obj.sourceIds.filter((sid) => sid !== element.id),
			};
			continue;
		}
		overrideObjects[id] = obj;
	}
	overrideObjects[element.id] = placed;
	const layerId = `${syntheticScope}-layer`;
	const overrideDoc: Document = {
		...ctx.document,
		id: `${ctx.document.id}::${syntheticScope}`,
		objects: overrideObjects,
		layerTree: [{ id: layerId }],
		layerNodes: createNullProtoRecord([
			[
				layerId,
				{
					type: "layer",
					id: layerId,
					name: "Knockout",
					visible: true,
					locked: false,
					opacity: 1,
					elementIds: [element.id],
				},
			],
		]),
	};
	const chunk = await ctx.renderRasterOverride(
		overrideDoc,
		[element.id],
		silhouetteBlack,
	);
	if (!chunk) return null;
	const topLeft = ctx.mapper.point({
		x: chunk.bounds.minX,
		y: chunk.bounds.maxY,
	});
	return {
		tag: "image",
		attrs: {
			x: topLeft.x,
			y: topLeft.y,
			width: chunk.bounds.width,
			height: chunk.bounds.height,
			preserveAspectRatio: "none",
			...(!silhouetteBlack && element.blendMode !== "normal"
				? { style: `mix-blend-mode:${element.blendMode}` }
				: {}),
			"xlink:href": chunk.dataUrl,
		},
	};
}

async function registerClipPath(
	clipSource: AnyArtObject,
	ctx: SerializeContext,
	ancestor: ElementTransform,
): Promise<string | null> {
	const dList = await collectClipPathData(clipSource, ctx, ancestor);
	if (dList.length === 0) return null;

	const id = ctx.builder.allocId("clip");
	ctx.builder.addDef({
		tag: "clipPath",
		attrs: { id, clipPathUnits: "userSpaceOnUse" },
		children: dList.map((d) => ({ tag: "path", attrs: { d } })),
	});
	return id;
}

async function collectClipPathData(
	clipSource: AnyArtObject,
	ctx: SerializeContext,
	ancestor: ElementTransform,
): Promise<string[]> {
	const bakeToD = (localSegments: CubicBezierSegment[]): string | null => {
		const geometry = resolveElementGeometry(
			localSegments,
			localAppearances(clipSource.filters),
			ctx.filterResolver,
		);
		if (geometry.length === 0) return null;
		const composed = composeAncestor(ancestor, getTransform(clipSource));
		const d = segmentsToPathData(
			bakeSegmentsToWorld(geometry, composed),
			ctx.mapper,
		);
		return d || null;
	};

	if (clipSource.type === "path") {
		const d = bakeToD(clipSource.segments);
		return d ? [d] : [];
	}
	if (clipSource.type === "compound-path") {
		const d = bakeToD(
			bakeCompoundPathSegments(
				clipSource,
				(id) => ctx.document.objects[id],
				(path) => toCompoundSourceWorldPath(path, ctx.filterResolver),
			),
		);
		return d ? [d] : [];
	}
	if (clipSource.type === "text") {
		const outline = await ctx.outlineText(clipSource);
		const composed = composeAncestor(ancestor, getTransform(clipSource));
		return outline.outlinedPaths.flatMap(({ path }) => {
			const d = segmentsToPathData(
				transformWorldGlyph(path.segments, composed),
				ctx.mapper,
			);
			return d ? [d] : [];
		});
	}
	return [];
}

// --- Image ---

async function serializeImage(
	image: ImageObject,
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const resource = ctx.document.resources[image.resourceUid];
	if (!resource || !isBinaryResource(resource)) return null;

	const composed = composeAncestor(ancestor, getTransform(image));
	// Image content space (origin top-left, Y down) → pre-transform world.
	const contentToLocal = {
		m00: 1,
		m01: 0,
		m10: 0,
		m11: -1,
		tx: image.x - image.width / 2,
		ty: image.y + image.height / 2,
	};
	const worldAffine = composeWorldAffine(
		elementTransformToWorldAffine(composed),
		contentToLocal,
	);

	const cornerBounds = affineRectBounds(worldAffine, image.width, image.height);
	const svgFilter = registerSvgFilter(image, ctx, ancestor);
	if (!boundsIntersect(svgFilter?.region ?? cornerBounds, ctx.cullBounds)) {
		return null;
	}

	const node: SvgNode = {
		tag: "image",
		attrs: {
			x: 0,
			y: 0,
			width: image.width,
			height: image.height,
			preserveAspectRatio: "none",
			transform: svgMatrixToString(ctx.mapper.composeWorld(worldAffine)),
			// Illustrator reads only xlink:href and reports a missing linked file for href
			"xlink:href": bytesToDataUrl(resource.bin, resource.mimeType),
		},
	};
	let children: SvgNode[] = [node];
	if (hasImageCornerRadius(image)) {
		const roundedWorld = bakeSegmentsToWorld(
			buildImageRoundedOutline(image),
			composed,
		);
		const clipD = segmentsToPathData(roundedWorld, ctx.mapper);
		if (clipD) {
			const clipId = registerPathClip(clipD, ctx);
			children = [
				{
					tag: "g",
					attrs: { "clip-path": `url(#${clipId})` },
					children: [node],
				},
			];
		}
	}
	return wrapElement(children, image, ctx, composed, {}, true, svgFilter);
}

// --- Text ---

async function serializeText(
	element: TextElement,
	ctx: SerializeContext,
	ancestor?: ElementTransform,
): Promise<SvgNode | null> {
	const outline = await ctx.outlineText(element);
	if (outline.outlinedPaths.length === 0) return null;

	const paintSource = ctx.getTextPaintSource(element);
	const composed = composeAncestor(ancestor, getTransform(element));
	const localToWorld = elementTransformToWorldAffine(composed);
	const strokeScale = uniformTransformScale(composed) ?? 1;

	const glyphs = outline.outlinedPaths.map((glyph, index) => {
		const runFill =
			paintSource.content.paragraphs[glyph.paragraphIndex]?.runs[glyph.runIndex]
				?.style.fill;
		return {
			...glyph,
			fillKey: glyph.fill
				? `layer-${index}`
				: runFill
					? JSON.stringify(runFill)
					: "",
			worldSegments: transformWorldGlyph(glyph.path.segments, composed),
		};
	});
	// The renderer paints the glyphs sharing a fill as one shape, so a gradient
	// is evaluated in their combined pre-transform bounds. A color glyph layer
	// paints alone in its own fill.
	const fillBounds = new Map(
		[...Map.groupBy(glyphs, (glyph) => glyph.fillKey)].map(([key, group]) => [
			key,
			calculateSegmentListBounds(group.flatMap((g) => g.path.segments)),
		]),
	);
	const svgFilter = registerSvgFilter(element, ctx, ancestor);
	// Element opacity rides the wrapper when a filter must run first (see
	// serializePathLike); otherwise it rides each glyph shape.
	const elementAlpha = svgFilter ? 1 : element.opacity;
	const glyphCullBounds = innerCullBounds(svgFilter, ctx.cullBounds);
	if (glyphCullBounds === null) return null;

	// The renderer strokes the whole text after its fills, so the stroke
	// nodes follow every fill node.
	const fillNodes: SvgNode[] = [];
	const strokeNodes: SvgNode[] = [];
	for (const {
		fillKey,
		runIndex,
		paragraphIndex,
		path,
		worldSegments,
		fill: layerFill,
	} of glyphs) {
		const d = segmentsToPathData(worldSegments, ctx.mapper);
		if (!d) continue;

		const style =
			paintSource.content.paragraphs[paragraphIndex]?.runs[runIndex]?.style ??
			paintSource.defaultStyle;
		const fill =
			layerFill ?? style.fill ?? paintSource.defaultStyle.fill ?? null;
		const stroke = style.stroke ?? paintSource.defaultStyle.stroke ?? null;
		const localStrokeWidth =
			style.strokeWidth ?? paintSource.defaultStyle.strokeWidth ?? 1;
		const strokeWidth = localStrokeWidth * strokeScale;

		// Per-glyph culling: glyphs that cannot reach the visible region are
		// dropped; glyphs crossing the edge are kept whole.
		const glyphWorldBounds = calculateSegmentListBounds(worldSegments);
		if (
			!glyphWorldBounds ||
			!boundsIntersect(
				stroke ? expandBounds(glyphWorldBounds, strokeWidth) : glyphWorldBounds,
				glyphCullBounds,
			)
		) {
			continue;
		}

		if (fill) {
			const glyphLocalBounds = fillBounds.get(fillKey);
			if (glyphLocalBounds) {
				const paint = await resolveFillPaint(
					fill,
					{
						localBounds: glyphLocalBounds,
						patternAnchorBounds: glyphLocalBounds,
						localToWorld,
					},
					ctx,
				);
				if (paint.paint !== "none") {
					fillNodes.push({
						tag: "path",
						attrs: {
							d,
							fill: paint.paint,
							...opacityAttr("fill-opacity", paint.opacity * elementAlpha),
						},
					});
				}
			}
		}
		if (stroke?.type === "solid") {
			const paint = colorToSvgPaint(stroke.color);
			if (ctx.outlineStrokes) {
				const band = strokeBandNode(
					path.segments,
					roundStrokeShape(localStrokeWidth),
					localToWorld,
					paint,
					elementAlpha,
					ctx,
				);
				if (band) strokeNodes.push(band);
			} else if (paint.opacity > 0) {
				strokeNodes.push({
					tag: "path",
					attrs: {
						d,
						fill: "none",
						stroke: paint.paint,
						...opacityAttr("stroke-opacity", paint.opacity * elementAlpha),
						"stroke-width": strokeWidth,
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
					},
				});
			}
		}
	}
	const glyphNodes = [...fillNodes, ...strokeNodes];
	if (glyphNodes.length === 0) return null;

	return wrapElement(
		glyphNodes,
		element,
		ctx,
		composed,
		{},
		svgFilter !== null,
		svgFilter,
	);
}

/** The round-capped, round-joined constant-width band the renderer strokes glyphs with. */
function roundStrokeShape(width: number): GeometricStrokeShape {
	return {
		width,
		sizeByPressure: 0,
		lineCap: "round",
		lineJoin: "round",
		miterLimit: 4,
	};
}

/** Glyph outlines are already world-positioned; apply only a non-identity element transform. */
function transformWorldGlyph(
	segments: PathSegment[],
	composed: ElementTransform,
): PathSegment[] {
	if (isIdentityTransform(composed)) return segments;
	return reconstructSegmentsFromWorld(
		transformSegmentsToWorld(segments, composed),
		segments,
	);
}

// --- Paint resolution ---

/**
 * The space a textured paint is evaluated in: the element's pre-transform
 * bounds plus the map carrying that local space into world coordinates —
 * mirroring the renderer, which samples gradient/pattern uv before the
 * element transform applies.
 */
interface PaintSpace {
	localBounds: BoundingBox;
	/** Where a pattern's tile grid starts: the flat outline, as on canvas. */
	patternAnchorBounds: BoundingBox;
	localToWorld: WorldAffine;
}

async function resolveFillPaint(
	fill: FillColor,
	space: PaintSpace,
	ctx: SerializeContext,
): Promise<SvgPaint> {
	switch (fill.type) {
		case "solid":
			return colorToSvgPaint(fill.color);
		case "linear":
		case "radial":
			return gradientToSvgPaint(
				fill,
				composeWorldAffine(
					space.localToWorld,
					boundsUnitAffine(space.localBounds),
				),
				ctx.mapper,
				ctx.builder,
			);
		case "pattern":
			return patternToSvgPaint(fill, space, ctx);
		default:
			// free / mesh gradients are classified as raster and never reach here.
			return { paint: "none", opacity: 1 };
	}
}

async function patternToSvgPaint(
	fill: PatternFill,
	space: PaintSpace,
	ctx: SerializeContext,
): Promise<SvgPaint> {
	if (!fill.defId) return { paint: "none", opacity: 1 };
	const baseId = await registerPatternBase(fill.defId, ctx);
	if (!baseId) return { paint: "none", opacity: 1 };

	// Forward tile map mirroring the unified shader's inverse sampling: tile
	// coords (Y down) → rotate → scale → offset in Y-down LOCAL space anchored
	// at the element's local-bbox top-left, then through the element transform.
	const sx = fill.scaleX || 1;
	const sy = fill.scaleY || 1;
	const cos = Math.cos(fill.rotation);
	const sin = Math.sin(fill.rotation);
	const tileToLocal = {
		m00: cos * sx,
		m01: -sin * sy,
		m10: -sin * sx,
		m11: -cos * sy,
		tx: space.patternAnchorBounds.minX + fill.offsetX,
		ty: space.patternAnchorBounds.maxY - fill.offsetY,
	};
	const tileToWorld = composeWorldAffine(space.localToWorld, tileToLocal);

	const id = ctx.builder.allocId("pat");
	ctx.builder.addDef({
		tag: "pattern",
		attrs: {
			id,
			href: `#${baseId}`,
			"xlink:href": `#${baseId}`,
			patternTransform: svgMatrixToString(ctx.mapper.composeWorld(tileToWorld)),
		},
	});
	return { paint: `url(#${id})`, opacity: 1 };
}

async function registerPatternBase(
	defId: string,
	ctx: SerializeContext,
): Promise<string | null> {
	const cached = ctx.patternBaseIds.get(defId);
	if (cached !== undefined) return cached;

	const def = ctx.document.defs?.[defId];
	if (!def?.tile || def.tile.width <= 0 || def.tile.height <= 0) {
		ctx.patternBaseIds.set(defId, null);
		return null;
	}

	// Register the id before serializing the tile so cyclic def references
	// resolve to the already-allocated pattern instead of recursing forever.
	const id = ctx.builder.allocId("pat");
	ctx.patternBaseIds.set(defId, id);

	// Def-local space (origin at tile center, Y up) → tile content space
	// (origin top-left, Y down) is exactly the artboard mapping.
	const tileMapper = createCoordMapper({
		id: defId,
		name: def.name ?? defId,
		x: 0,
		y: 0,
		width: def.tile.width,
		height: def.tile.height,
	});
	const halfW = def.tile.width / 2;
	const halfH = def.tile.height / 2;
	const children = await serializePlanItems(def.rootElementIds, {
		...ctx,
		mapper: tileMapper,
		cullBounds: {
			minX: -halfW,
			minY: -halfH,
			maxX: halfW,
			maxY: halfH,
			width: def.tile.width,
			height: def.tile.height,
		},
	});

	ctx.builder.addDef({
		tag: "pattern",
		attrs: {
			id,
			patternUnits: "userSpaceOnUse",
			width: def.tile.width,
			height: def.tile.height,
		},
		children,
	});
	return id;
}

// --- Element wrapper (filter / opacity / blend / mask) ---

/** A registered `<filter>` def and the world-space region it covers. */
interface SvgFilterRef {
	id: string;
	region: BoundingBox;
}

/**
 * Register the element's `svg:*` chain as one `<filter>` def. The region
 * mirrors the renderer's offscreen allocation: the element's bounds expanded
 * by the largest expansion margin among its enabled appearances.
 */
function registerSvgFilter(
	element: AnyArtObject,
	ctx: SerializeContext,
	ancestor: ElementTransform | undefined,
): SvgFilterRef | null {
	const chain = collectSvgFilterChain(element.filters);
	if (chain.length === 0) return null;

	// The renderer sizes the filter texture from the element's own
	// (pre-filtered, stroke-inclusive) bounds; ancestors only move it.
	const ownBounds = calculatePreFilteredElementBounds(
		element,
		ctx.elementsMap,
		ctx.filterResolver,
	);
	const worldBounds = ancestor
		? transformBounds(ownBounds, ancestor)
		: ownBounds;

	const region = expandBounds(
		worldBounds,
		ctx.filterResolver.calculateExpansion(
			localAppearances(element.filters),
			worldBounds,
		),
	);

	const id = ctx.builder.allocId("filter");
	ctx.builder.addDef({
		tag: "filter",
		attrs: {
			id,
			filterUnits: "userSpaceOnUse",
			primitiveUnits: "userSpaceOnUse",
			x: 0,
			y: 0,
			width: region.width,
			height: region.height,
			// The GPU primitives operate on sRGB-encoded values; the SVG
			// default (linearRGB) would diverge on every midtone.
			"color-interpolation-filters": "sRGB",
		},
		children: chain.flatMap(svgFilterPrimitives),
	});
	return { id, region };
}

/**
 * Wrap serialized shapes with the element's filter, opacity, blend, clip
 * and mask.
 *
 * With an SVG filter the wrapper is three groups. The innermost moves the
 * content to a user space whose origin is the filter region's top-left; the
 * middle one carries the filter and moves that space back, so
 * region-relative primitives (turbulence noise coordinates, the 0/0 region
 * attrs) line up with the GPU pass; the outermost holds the clip-path,
 * mask, opacity and blend, which the renderer all applies to the filtered
 * result.
 */
async function wrapElement(
	nodes: SvgNode[],
	element: AnyArtObject,
	ctx: SerializeContext,
	composedTransform: ElementTransform,
	extraAttrs: Record<string, string | number> = {},
	includeOpacity = true,
	svgFilter: SvgFilterRef | null = null,
): Promise<SvgNode | null> {
	const attrs: Record<string, string | number> = { ...extraAttrs };
	if (includeOpacity && element.opacity < 1) attrs.opacity = element.opacity;
	if (element.blendMode !== "normal") {
		attrs.style = `mix-blend-mode:${element.blendMode}`;
	}
	if (element.mask && element.mask.enabled !== false) {
		const maskId = await registerMask(element.mask, ctx, composedTransform);
		if (maskId) {
			attrs.mask = `url(#${maskId})`;
		} else if (!element.mask.inverted) {
			// An enabled mask with no visible content is all-black luminance:
			// the owner is fully hidden (schema: "Empty = fully hidden").
			// An empty INVERTED mask is all-white and hides nothing.
			return null;
		}
	}

	let content = nodes;
	if (svgFilter) {
		const origin = ctx.mapper.point({
			x: svgFilter.region.minX,
			y: svgFilter.region.maxY,
		});
		content = [
			{
				tag: "g",
				attrs: {
					transform: `translate(${formatNumber(origin.x)} ${formatNumber(origin.y)})`,
					filter: `url(#${svgFilter.id})`,
				},
				children: [
					{
						tag: "g",
						attrs: {
							transform: `translate(${formatNumber(-origin.x)} ${formatNumber(-origin.y)})`,
						},
						children: nodes,
					},
				],
			},
		];
		if (Object.keys(attrs).length === 0) return content[0];
		return { tag: "g", attrs, children: content };
	}

	if (Object.keys(attrs).length === 0) {
		return content.length === 1
			? content[0]
			: { tag: "g", attrs: {}, children: content };
	}
	return { tag: "g", attrs, children: content };
}

async function registerMask(
	mask: ObjectMask,
	ctx: SerializeContext,
	ownerTransform: ElementTransform,
): Promise<string | null> {
	// Mask content is placed under the owner's transform, the way a group
	// places its children.
	// Mask content must NOT be culled against the artboard: a mask shape
	// moved off-artboard still drives the owner's alpha (absence = hidden).
	let content = await serializePlanItems(
		mask.elementIds,
		{ ...ctx, cullBounds: UNBOUNDED_CULL },
		ownerTransform,
	);
	if (content.length === 0) return null;

	if (mask.inverted) {
		// Keep = where the content is dark/absent: a white backdrop with the
		// content's luminance inverted on top (alpha preserved).
		content = [
			{
				tag: "rect",
				attrs: {
					x: 0,
					y: 0,
					width: ctx.viewBox.width,
					height: ctx.viewBox.height,
					fill: "#ffffff",
				},
			},
			{
				tag: "g",
				attrs: { filter: `url(#${ensureInvertFilter(ctx)})` },
				children: content,
			},
		];
	}

	const id = ctx.builder.allocId("mask");
	ctx.builder.addDef({
		tag: "mask",
		attrs: {
			id,
			maskUnits: "userSpaceOnUse",
			x: 0,
			y: 0,
			width: ctx.viewBox.width,
			height: ctx.viewBox.height,
		},
		children: content,
	});
	return id;
}

function ensureInvertFilter(ctx: SerializeContext): string {
	if (ctx.state.invertFilterId) return ctx.state.invertFilterId;
	const id = ctx.builder.allocId("filter");
	ctx.state.invertFilterId = id;
	ctx.builder.addDef({
		tag: "filter",
		attrs: { id },
		children: [
			{
				tag: "feColorMatrix",
				attrs: {
					// The renderer inverts sRGB-encoded values directly; the SVG
					// filter default (linearRGB) would diverge on midtones.
					"color-interpolation-filters": "sRGB",
					type: "matrix",
					values: "-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0",
				},
			},
		],
	});
	return id;
}

// --- Shared helpers ---

function composeAncestor(
	ancestor: ElementTransform | undefined,
	elementTransform: ElementTransform,
): ElementTransform {
	return ancestor
		? composeTransforms(ancestor, elementTransform)
		: elementTransform;
}

/** Cull rect used where nothing may be culled (mask content). */
/**
 * Cull bounds for the parts inside a filtered element. A filter may move
 * paint into view from outside the region, so the parts are then culled as a
 * whole against the filter region: null when the region is out of view,
 * unbounded when it is in view.
 */
function innerCullBounds(
	svgFilter: SvgFilterRef | null,
	cullBounds: BoundingBox,
): BoundingBox | null {
	if (!svgFilter) return cullBounds;
	return boundsIntersect(svgFilter.region, cullBounds) ? UNBOUNDED_CULL : null;
}

const UNBOUNDED_CULL: BoundingBox = {
	minX: Number.NEGATIVE_INFINITY,
	minY: Number.NEGATIVE_INFINITY,
	maxX: Number.POSITIVE_INFINITY,
	maxY: Number.POSITIVE_INFINITY,
	width: Number.POSITIVE_INFINITY,
	height: Number.POSITIVE_INFINITY,
};

/** Bake local geometry into identity-transform world segments. */
function bakeSegmentsToWorld(
	geometry: CubicBezierSegment[],
	composed: ElementTransform,
): PathSegment[] {
	return reconstructSegmentsFromWorld(
		transformSegmentsToWorld(geometry, composed),
		geometry,
	);
}

/** Widest visible stroke of the element, as the geometry-bounds cull margin. */
function maxStrokeWidth(element: AnyArtObject): number {
	let width = 0;
	for (const filter of localAppearances(element.filters)) {
		if (!isFilterEnabled(filter)) continue;
		if (filter.processor !== "stroke") continue;
		if (!isVisibleStroke(filter as StrokeAppearance)) continue;
		const params = (filter as StrokeAppearance).paramData.params;
		width = Math.max(width, params.brushSettings?.properties.size?.base ?? 1);
	}
	// A width profile can widen either side past the base width.
	const widestRatio =
		element.type === "path"
			? Math.max(
					1,
					...(element.strokeWidths ?? []).flatMap(({ side1, side2 }) => [
						side1,
						side2,
					]),
				)
			: 1;
	return width * widestRatio;
}

/** World bbox of a w×h rect at the origin of `affine`'s input space. */
function affineRectBounds(
	affine: WorldAffine,
	width: number,
	height: number,
): BoundingBox {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const [u, v] of [
		[0, 0],
		[width, 0],
		[width, height],
		[0, height],
	]) {
		const x = affine.m00 * u + affine.m01 * v + affine.tx;
		const y = affine.m10 * u + affine.m11 * v + affine.ty;
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	}
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function opacityAttr(
	name: "fill-opacity" | "stroke-opacity",
	value: number,
): Record<string, number> {
	return value < 1 ? { [name]: value } : {};
}

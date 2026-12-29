import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	filterGroupPassThroughChildren,
	groupPassThroughPreFilters,
	hasGroupPathUnion,
	resolveGroupPathUnion,
	type TextGlyphPathsResolver,
} from "../../../document/elementGeometry/groupGeometry";
import { geometryFilters } from "../../../document/elementGeometry/preFilters";
import type {
	AnyArtObject,
	DocumentResource,
	FillAppearance,
	Filter,
	Group,
	Path,
} from "../../../schema";
import type { TextRenderer } from "../../../typography/TextRenderer";
import { neverReached } from "../../../utils/lang";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { TransformTable } from "../01_caches/TransformTable";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { resolveMeshWarp } from "./drawMesh";
import { drawCompoundPath, drawPath } from "./drawPath";
import { isTextLoading, resolveOutlineGlyphPaths } from "./drawText";
import type { PaintResources } from "./paintBindGroup";

/**
 * Two clip shapes that share an edge each cover part of the pixels on it.
 * With plain coverage neither fills those pixels, and what lies behind shows
 * through as a line. At twice the alpha, which the mask texture clamps, the
 * edge reaches full coverage halfway across the pixel, so one of the two
 * shapes always covers it.
 */
const CLIP_SILHOUETTE_FILL = createSilhouetteFill(2);

/** A solid fill reads no document resource. */
const NO_RESOURCES: Readonly<Record<string, DocumentResource>> = {};

/**
 * Draw the shape of a clip source in white into `pass`, without any mask.
 *
 * Returns `true` while the outlines of a text in the shape are still loading.
 *
 * The transform slot of every drawn element comes from
 * `transforms.getSlot(id)`. `inheritedPreFilters` are the geometry filters
 * that enclosing groups pass down. A clip source itself has none. Its own
 * geometry filters deform it only when it is a group, which passes them down.
 */
export function drawClipSilhouette(
	device: GPUDevice,
	paintResources: PaintResources,
	filterCapabilities: FilterCapabilityLookup,
	textRenderer: TextRenderer | null,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	pass: RenderPass,
	element: AnyArtObject,
	inheritedPreFilters?: readonly Filter[],
	fill = CLIP_SILHOUETTE_FILL,
): boolean {
	const filters: Filter[] = [...(inheritedPreFilters ?? []), fill];
	const fillPath = (path: Path, pathFilters: Filter[]) =>
		drawPath(
			device,
			paintResources,
			filterCapabilities,
			arena,
			stripRenderer,
			null,
			docCaches,
			canvasTargetCaches,
			transforms,
			NO_RESOURCES,
			pass,
			{ ...path, filters: pathFilters },
			transforms.getSlot(element.id),
			paintResources.sharedLayouts.dummyMaskBindGroup,
			1,
			false,
			"mask",
		);
	let isPending = false;

	switch (element.type) {
		case "path":
			fillPath(element, filters);
			return false;
		case "compound-path":
			drawCompoundPath(
				device,
				paintResources,
				filterCapabilities,
				arena,
				stripRenderer,
				null,
				docCaches,
				canvasTargetCaches,
				transforms,
				NO_RESOURCES,
				elementsMap,
				pass,
				{ ...element, filters },
				transforms.getSlot(element.id),
				paintResources.sharedLayouts.dummyMaskBindGroup,
				1,
				false,
				true,
			);
			return false;
		case "group": {
			const unionPath = createPathUnionSilhouette(
				element,
				elementsMap,
				filterCapabilities,
				(text) => {
					if (!textRenderer) return null;
					const glyphs = resolveOutlineGlyphPaths(
						textRenderer,
						docCaches,
						text,
					);
					isPending ||= isTextLoading(textRenderer, docCaches, text);
					return glyphs;
				},
				docCaches,
			);
			if (unionPath) {
				drawClipSilhouette(
					device,
					paintResources,
					filterCapabilities,
					textRenderer,
					arena,
					stripRenderer,
					docCaches,
					canvasTargetCaches,
					transforms,
					elementsMap,
					pass,
					unionPath.path,
					[...unionPath.preFilters, ...(inheritedPreFilters ?? [])],
					fill,
				);
			}

			const passedDown = groupPassThroughPreFilters(
				element,
				inheritedPreFilters,
				filterCapabilities,
			);
			for (const child of filterGroupPassThroughChildren(
				element,
				collectSilhouetteChildren(element, elementsMap),
				elementsMap,
			)) {
				const isChildPending = drawClipSilhouette(
					device,
					paintResources,
					filterCapabilities,
					textRenderer,
					arena,
					stripRenderer,
					docCaches,
					canvasTargetCaches,
					transforms,
					elementsMap,
					pass,
					child,
					passedDown && [
						...geometryFilters(child, filterCapabilities),
						...passedDown,
					],
					fill,
				);
				isPending ||= isChildPending;
			}
			return isPending;
		}
		case "text": {
			if (!textRenderer) return false;
			const glyphs = resolveOutlineGlyphPaths(textRenderer, docCaches, element);
			for (const glyph of glyphs ?? []) fillPath(glyph, filters);
			return isTextLoading(textRenderer, docCaches, element);
		}
		case "mesh": {
			const { warp, hasLoadingText } = resolveMeshWarp(
				element,
				elementsMap,
				docCaches,
				textRenderer,
				filterCapabilities,
			);
			// The warp stands for the filters that the mesh would inherit.
			for (const transient of warp.transients) {
				if (transient.type === "path") fillPath(transient, [fill]);
			}
			return hasLoadingText;
		}
		case "image":
		case "blend":
		case "repeat":
		case "scene3d":
		case "custom":
			return false;
		default:
			return neverReached(element);
	}
}

/**
 * Whether `drawClipSilhouette` can have a shape to draw for `element`. Lets the
 * caller avoid opening a render pass that would draw nothing. What a text or a
 * mesh holds is not looked at.
 */
export function hasClipSilhouette(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	switch (element.type) {
		case "path":
			return element.segments.length > 0;
		case "compound-path":
			return element.sources.length > 0;
		case "group":
			return collectSilhouetteChildren(element, elementsMap).some((child) =>
				hasClipSilhouette(child, elementsMap),
			);
		case "text":
		case "mesh":
			return true;
		default:
			return false;
	}
}

/** Fill of a silhouette. An alpha of 1 gives the plain coverage of the shape. */
export function createSilhouetteFill(alpha: number): FillAppearance {
	return {
		uid: "__mask__",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				fill: {
					type: "solid",
					color: { type: "rgb", r: 1, g: 1, b: 1, a: alpha },
				},
			},
		},
	};
}

function collectSilhouetteChildren(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): AnyArtObject[] {
	return group.childIds
		.filter((id) => id !== group.clipPathId)
		.map((id) => elementsMap.get(id))
		.filter((child) => child !== undefined);
}

/** The combined shape of a group with a `path-union` filter, drawn with the
 *  group's own transform slot, and the geometry filters applied after it. */
function createPathUnionSilhouette(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: FilterCapabilityLookup,
	getTextGlyphPaths: TextGlyphPathsResolver,
	{ compoundPaths }: Pick<DocumentCaches, "compoundPaths">,
): { path: Path; preFilters: readonly Filter[] } | null {
	if (!hasGroupPathUnion(group)) return null;
	const resolved = resolveGroupPathUnion(
		group,
		elementsMap,
		compoundPaths,
		filterCapabilities,
		getTextGlyphPaths,
	);
	if (!resolved || resolved.segments.length === 0) return null;
	return {
		path: {
			type: "path",
			id: group.id,
			opacity: group.opacity,
			blendMode: group.blendMode,
			segments: resolved.segments,
			filters: [],
			transform: group.transform,
		},
		preFilters: resolved.afterPreFilters,
	};
}

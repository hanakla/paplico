import { bakeShapeFilters } from "../../../document/elementGeometry/appearancePasses";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	type AnyArtObject,
	type Document,
	getContainerChildIds,
	getTransform,
	isIdentityTransform,
	type MeshArtObject,
} from "../../../schema";
import type { TextRenderer } from "../../../typography/TextRenderer";
import {
	type MeshWarpClipGroup,
	type MeshWarpResolution,
	type WarpChildrenDeps,
	warpMeshChildren,
} from "../../../utils/geometry/reshape/meshWarp";
import { applyTransformToPoint } from "../../../utils/geometry/space/coordinates";
import { neverReached } from "../../../utils/lang";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { buildClipMaskKey, buildMeshWarpKey } from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type { MaskAtlas, MaskAtlasEntry } from "../01_caches/MaskAtlas";
import type { Scene3DTextureCache } from "../01_caches/Scene3DTextureCache";
import type { StripCacheVariant } from "../01_caches/StripCache";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BlitPipelines } from "../02_primitives/blit";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { drawBlend } from "./drawBlend";
import { drawCustomElement } from "./drawCustomElement";
import { drawImage, drawImageWarped } from "./drawImage";
import { drawPath } from "./drawPath";
import { drawScene3D } from "./drawScene3D";
import { isTextLoading, resolveWarpGlyphPaths } from "./drawText";
import type { PaintResources } from "./paintBindGroup";

export interface ResolvedMeshWarp {
	readonly warp: MeshWarpResolution;
	/** Whether the outlines of a text inside the mesh are still loading. The
	 *  text is missing from `warp` until then. */
	readonly hasLoadingText: boolean;
}

const EMPTY_MESH_WARP: ResolvedMeshWarp = {
	warp: {
		transients: [],
		imageWarpGrids: new Map(),
		imageWarps: new Map(),
		clipGroups: [],
	},
	hasLoadingText: false,
};

/**
 * Draw the children of a mesh as its cage bends them. The stored children stay
 * as they are: what is drawn are warped copies in the mesh's own space, under
 * the mesh's transform slot.
 *
 * A copy inside a clip group is drawn under the auxiliary slot of its id, with
 * the mask that `masks` holds for the warped clip path.
 *
 * Returns `true` while something that the children need is still loading.
 */
export function drawMesh(
	device: GPUDevice,
	blitPipelines: BlitPipelines,
	paintResources: PaintResources,
	imageTextures: ImageTextures,
	filterCapabilities: FilterCapabilityLookup,
	textRenderer: TextRenderer | null,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	masks: Pick<MaskAtlas, "get"> | null,
	sceneTextures: Scene3DTextureCache | null,
	transforms: TransformTable,
	document: Pick<Document, "resources" | "scenes3d" | "rasterizationDpi">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	pass: RenderPass,
	mesh: MeshArtObject,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	cacheVariant: StripCacheVariant = "normal",
	excludeDrafts = false,
): boolean {
	const { warp, hasLoadingText } = resolveMeshWarp(
		mesh,
		elementsMap,
		docCaches,
		textRenderer,
		filterCapabilities,
	);
	const { resources } = document;
	const meshAlpha = alphaMultiplier * mesh.opacity;
	let hasPendingAsyncResources = hasLoadingText;

	for (const transient of warp.transients) {
		const mask = findTransientMask(warp.clipGroups, transient.id, masks);
		const slot = mask ? transforms.getSlot(transient.id) : transformIndex;
		const slotMask = mask?.bindGroup ?? maskBindGroup;
		let isPending = false;
		switch (transient.type) {
			case "path":
				isPending = drawPath(
					device,
					paintResources,
					filterCapabilities,
					arena,
					stripRenderer,
					brushRenderer,
					docCaches,
					canvasTargetCaches,
					transforms,
					resources,
					pass,
					transient,
					slot,
					slotMask,
					meshAlpha,
					false,
					cacheVariant,
				);
				break;
			case "image": {
				const grid = warp.imageWarpGrids.get(transient.id);
				isPending = grid
					? drawImageWarped(
							blitPipelines,
							arena,
							bindGroupCache,
							brushRenderer,
							imageTextures,
							resources,
							pass,
							transient,
							placeWarpGrid(mesh, grid, transforms),
							// Holds the opacity of the child and of its groups.
							meshAlpha * transient.opacity,
						)
					: drawImage(
							blitPipelines,
							filterCapabilities,
							arena,
							bindGroupCache,
							brushRenderer,
							imageTextures,
							transforms,
							resources,
							pass,
							transient,
							meshAlpha,
						);
				break;
			}
			case "blend":
				isPending = drawBlend(
					device,
					paintResources,
					filterCapabilities,
					arena,
					stripRenderer,
					brushRenderer,
					docCaches,
					canvasTargetCaches,
					transforms,
					resources,
					elementsMap,
					pass,
					transient,
					slot,
					slotMask,
					meshAlpha,
					cacheVariant,
				);
				break;
			case "custom":
				if (excludeDrafts && transient.excludeFromExport) break;
				isPending = drawCustomElement(
					blitPipelines,
					arena,
					bindGroupCache,
					brushRenderer,
					imageTextures,
					transforms,
					document,
					pass,
					transient,
					meshAlpha,
				);
				break;
			case "scene3d":
				if (!sceneTextures) break;
				if (excludeDrafts && transient.includeInExport !== true) break;
				isPending = drawScene3D(
					blitPipelines,
					arena,
					bindGroupCache,
					brushRenderer,
					sceneTextures,
					transforms,
					document.scenes3d,
					document.rasterizationDpi,
					resources,
					pass,
					transient,
					meshAlpha,
				);
				break;
			// A repeat is drawn from a baked texture, which a mesh has no part in.
			case "repeat":
			// The warp turns these into paths and images.
			case "text":
			case "compound-path":
			case "group":
			case "mesh":
				break;
			default:
				neverReached(transient);
		}
		hasPendingAsyncResources ||= isPending;
	}
	return hasPendingAsyncResources;
}

/**
 * Warp the children of `mesh` with its cage. The result is kept in
 * `docCaches` until the cage, the transform of the mesh, a descendant, or the
 * outlines of a text among them change. Outlines that are missing start to load.
 */
export function resolveMeshWarp(
	mesh: MeshArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	docCaches: DocumentCaches,
	textRenderer: TextRenderer | null,
	filterCapabilities: FilterCapabilityLookup,
): ResolvedMeshWarp {
	if (
		mesh.childIds.length === 0 ||
		mesh.vertices.length < 4 ||
		mesh.faces.length === 0
	) {
		return EMPTY_MESH_WARP;
	}

	let hasLoadingText = false;
	const deps: WarpChildrenDeps = {
		elementsMap,
		getTextGlyphPaths: (text) => {
			if (!textRenderer) return null;
			const paths = resolveWarpGlyphPaths(textRenderer, docCaches, text);
			if (!paths) {
				hasLoadingText ||= isTextLoading(textRenderer, docCaches, text);
			}
			return paths;
		},
		bakeShapeFilters: (path) => bakeShapeFilters(path, filterCapabilities),
	};
	const warp = docCaches.meshWarpMemo.getOrCompute(
		buildMeshWarpKey(mesh.id),
		computeMeshWarpFingerprint(mesh, deps),
		() => warpMeshChildren(mesh, deps),
	);
	return { warp, hasLoadingText };
}

// Helpers

/** Every input of the warp, with the glyph outlines of the texts inside. */
function computeMeshWarpFingerprint(
	mesh: MeshArtObject,
	{ elementsMap, getTextGlyphPaths }: WarpChildrenDeps,
): string {
	const descendants: unknown[] = [];
	const visited = new Set<string>([mesh.id]);
	const stack = [...mesh.childIds];
	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (visited.has(id)) continue;
		visited.add(id);
		const element = elementsMap.get(id);
		if (!element) continue;
		descendants.push(element);
		if (element.type === "text") {
			// Outlines come from the layout, which the element alone does not
			// tell: a text can show content that flows in from outside the mesh.
			descendants.push(getTextGlyphPaths(element));
		}
		const childIds = getContainerChildIds(element);
		if (childIds) stack.push(...childIds);
	}
	return JSON.stringify({
		transform: getTransform(mesh),
		vertices: mesh.vertices,
		faces: mesh.faces,
		descendants,
	});
}

/** The mask of the outermost clip group with a stored mask that `transientId` is a
 *  member of. */
function findTransientMask(
	clipGroups: readonly MeshWarpClipGroup[],
	transientId: string,
	masks: Pick<MaskAtlas, "get"> | null,
): MaskAtlasEntry | undefined {
	if (!masks) return undefined;
	// The warp lists a clip group after the clip groups inside it.
	for (let i = clipGroups.length - 1; i >= 0; i--) {
		const { id, memberIds } = clipGroups[i];
		if (!memberIds.includes(transientId)) continue;
		const entry = masks.get(buildClipMaskKey(id));
		if (entry) return entry;
	}
	return undefined;
}

/**
 * Move a warp grid from the mesh's space to world space. The other copies get
 * there through the mesh's transform slot, which an image blit does not read.
 */
function placeWarpGrid(
	mesh: MeshArtObject,
	grid: Float32Array,
	transforms: TransformTable,
): Float32Array {
	const transform =
		transforms.getComposedTransform(mesh.id) ?? getTransform(mesh);
	if (isIdentityTransform(transform)) return grid;

	// Each vertex is x, y, u, v.
	const placed = new Float32Array(grid);
	for (let i = 0; i < placed.length; i += 4) {
		const { x, y } = applyTransformToPoint(placed[i], placed[i + 1], transform);
		placed[i] = x;
		placed[i + 1] = y;
	}
	return placed;
}

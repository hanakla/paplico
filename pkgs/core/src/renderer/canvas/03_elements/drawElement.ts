import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import type { AnyArtObject, Document, Group } from "../../../schema";
import type { TextRenderer } from "../../../typography/TextRenderer";
import { neverReached } from "../../../utils/lang";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type { MaskAtlas } from "../01_caches/MaskAtlas";
import type { Scene3DTextureCache } from "../01_caches/Scene3DTextureCache";
import type { StripCacheVariant } from "../01_caches/StripCache";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BlitPipelines } from "../02_primitives/blit";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { drawBlend } from "./drawBlend";
import { drawCustomElement } from "./drawCustomElement";
import { drawImage } from "./drawImage";
import { drawMesh } from "./drawMesh";
import { drawCompoundPath, drawPath, type PathPipelines } from "./drawPath";
import { drawScene3D } from "./drawScene3D";
import { drawText } from "./drawText";
import type { PaintResources } from "./paintBindGroup";

export type LeafArtObject = Exclude<AnyArtObject, Group>;

export interface DeviceElementPipelines {
	readonly device: GPUDevice;
	readonly blitPipelines: BlitPipelines;
	readonly pathPipelines: PathPipelines;
	readonly paintResources: PaintResources;
	readonly imageTextures: ImageTextures;
	readonly filterCapabilities: FilterCapabilityLookup;
	/** Lays texts out. Texts are not drawn without it. */
	readonly textRenderer?: TextRenderer | null;
}

/**
 * Draw one element the plain way. `04_scene` walks the groups and composites
 * what needs a surface.
 *
 * Repeats draw nothing here. Their copies are placed from a baked texture,
 * see `expandRepeatInstances`.
 *
 * `masks` holds the masks of clip groups inside a mesh, and `sceneTextures` the
 * pictures of 3D scenes. A render without target caches passes its own ones.
 *
 * Returns `true` when `element` needs an image, a brush texture, a text layout
 * or a scene picture that is still loading.
 */
export function drawElement(
	pipelines: DeviceElementPipelines,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	document: Pick<Document, "resources" | "scenes3d" | "rasterizationDpi">,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	pass: RenderPass,
	element: LeafArtObject,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	isTransient: boolean,
	cacheVariant: StripCacheVariant = "normal",
	excludeDrafts = false,
	masks: Pick<MaskAtlas, "get"> | null = canvasTargetCaches?.masks ?? null,
	sceneTextures: Scene3DTextureCache | null = canvasTargetCaches?.scene3d ??
		null,
	paintsAxisPath = true,
): boolean {
	switch (element.type) {
		case "path":
			return drawPath(
				pipelines.device,
				pipelines.paintResources,
				pipelines.filterCapabilities,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				document.resources,
				pass,
				element,
				transformIndex,
				maskBindGroup,
				alphaMultiplier,
				isTransient,
				cacheVariant,
			);
		case "compound-path":
			return drawCompoundPath(
				pipelines.device,
				pipelines.paintResources,
				pipelines.filterCapabilities,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				document.resources,
				elementsMap,
				pass,
				element,
				transformIndex,
				maskBindGroup,
				alphaMultiplier,
				isTransient,
				cacheVariant === "mask",
				cacheVariant,
			);
		case "image":
			return drawImage(
				pipelines.blitPipelines,
				pipelines.filterCapabilities,
				arena,
				bindGroupCache,
				brushRenderer,
				pipelines.imageTextures,
				transforms,
				document.resources,
				pass,
				element,
				alphaMultiplier,
			);
		case "text":
			if (!pipelines.textRenderer) return false;
			return drawText(
				pipelines.device,
				pipelines.paintResources,
				pipelines.filterCapabilities,
				pipelines.textRenderer,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				document.resources,
				pass,
				element,
				transformIndex,
				maskBindGroup,
				alphaMultiplier,
				paintsAxisPath,
				cacheVariant,
			);
		case "mesh":
			return drawMesh(
				pipelines.device,
				pipelines.blitPipelines,
				pipelines.paintResources,
				pipelines.imageTextures,
				pipelines.filterCapabilities,
				pipelines.textRenderer ?? null,
				arena,
				bindGroupCache,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				masks,
				sceneTextures,
				transforms,
				document,
				elementsMap,
				pass,
				element,
				transformIndex,
				maskBindGroup,
				alphaMultiplier,
				cacheVariant,
				excludeDrafts,
			);
		case "blend":
			return drawBlend(
				pipelines.device,
				pipelines.paintResources,
				pipelines.filterCapabilities,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				document.resources,
				elementsMap,
				pass,
				element,
				transformIndex,
				maskBindGroup,
				alphaMultiplier,
				cacheVariant,
			);
		case "repeat":
			return false;
		case "custom": {
			if (excludeDrafts && element.excludeFromExport) return false;
			return drawCustomElement(
				pipelines.blitPipelines,
				arena,
				bindGroupCache,
				brushRenderer,
				pipelines.imageTextures,
				transforms,
				document,
				pass,
				element,
				alphaMultiplier,
			);
		}
		case "scene3d":
			if (!sceneTextures) return false;
			if (excludeDrafts && element.includeInExport !== true) return false;
			return drawScene3D(
				pipelines.blitPipelines,
				arena,
				bindGroupCache,
				brushRenderer,
				sceneTextures,
				transforms,
				document.scenes3d,
				document.rasterizationDpi,
				document.resources,
				pass,
				element,
				alphaMultiplier,
			);
		default:
			neverReached(element);
	}
}

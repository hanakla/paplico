import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import type {
	AnyArtObject,
	BoundingBox,
	Document,
	Path,
	RawRGBA,
	Viewport,
} from "../../../schema";
import type { FrameRequest } from "../../types";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { MeshLitPass } from "../00_gpu/MeshLitPass";
import {
	bindRenderPass,
	type DeferredRenderPass,
	deferRenderPass,
	type RenderPass,
	type TexelRect,
} from "../00_gpu/RenderPass";
import type { BlitUVRect } from "../00_gpu/RenderSurface";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import type { TexturePool } from "../00_gpu/TexturePool";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { MaskAtlas } from "../01_caches/MaskAtlas";
import type { Scene3DTextureCache } from "../01_caches/Scene3DTextureCache";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BackdropSnapshot } from "../02_primitives/BackdropSnapshot";
import type { BlitPipelines, MaskChainSlot } from "../02_primitives/blit";
import type { BlurStrokeRenderer } from "../02_primitives/brush/BlurStrokeRenderer";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import type { MixStrokeRenderer } from "../02_primitives/brush/MixStrokeRenderer";
import type { ColorBakeAtlas } from "../02_primitives/ColorBakeAtlas";
import type {
	FilterChainOptions,
	FilterRenderer,
} from "../02_primitives/FilterRenderer";
import type { GlassPipelines } from "../02_primitives/glass";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import type { WetEdgePass } from "../02_primitives/WetEdgePass";
import type { DeviceElementPipelines } from "../03_elements/drawElement";
import { resolveAxisUnderlayPath } from "../03_elements/drawText";
import type { PaintResources } from "../03_elements/paintBindGroup";
import type { BackdropRead } from "./encodeBackdropNode";
import type { RepeatSource } from "./encodeFilterBakes";
import type { OpaqueSolids } from "./encodeSolidNode";
import type { PlacedScenePlan } from "./planKeptPictures";
import type { ScenePlan } from "./planScene";
import type { FinishedSurface } from "./surfaces";

export interface SceneRenderOptions {
	readonly scissor?: TexelRect | null;
	readonly clearColor?: RawRGBA | "load";
	readonly paintArtboardBackgrounds?: boolean;
	readonly transientElementIds?: ReadonlySet<string>;
	/** Elements that show something else than the document holds, with what is
	 *  inside them. Nothing that shows them is kept. */
	readonly previewedElementIds?: ReadonlySet<string>;
	/** Whether an element filter hides a part of the document. */
	readonly hidesFilteredElements?: boolean;
	/** Mixing strokes to draw from their kept picture, because the render does
	 *  not draw their backdrop as a whole. */
	readonly expectedMixStrokes?: ReadonlySet<string>;
	readonly excludeDrafts?: boolean;
	/** Draw at full quality for a file instead of a canvas on screen. */
	readonly isExport?: boolean;
	/** Revision of a def, or omitted when the revisions are unknown. */
	readonly getDefRevision?: (defId: string) => number;
	/** Pictures of the 3D scenes. Those of the canvas when omitted. */
	readonly sceneTextures?: Scene3DTextureCache | null;
	/** What is being edited. Everything around it is drawn dimmed. */
	readonly editing?: Pick<
		FrameRequest,
		| "editingScopeStack"
		| "isolatedElementId"
		| "scene3dEditorCamera"
		| "transientElements"
	>;
}

/** GPU objects of the renderer that records a plan. */
export interface SceneResources {
	readonly device: GPUDevice;
	readonly canvasFormat: GPUTextureFormat;
	readonly sharedLayouts: SharedBindLayouts;
	readonly blitPipelines: BlitPipelines;
	readonly paintResources: PaintResources;
	readonly filterCapabilities: FilterCapabilityLookup &
		Pick<FilterRenderer, "getHandler">;
	readonly elementPipelines: DeviceElementPipelines;
	readonly bufferArena: BufferArena;
	readonly bindGroupCache: BindGroupCache;
	readonly texturePool: TexturePool;
	readonly stripRenderer: StripRenderer;
	readonly brushRenderer: BrushRenderer;
	readonly brushTextures: BrushTextureStore;
	readonly colorAtlas: ColorBakeAtlas;
	readonly filterRenderer: FilterRenderer;
	readonly wetEdge: WetEdgePass;
	readonly backdropSnapshot: BackdropSnapshot;
	readonly mixStrokes: MixStrokeRenderer;
	readonly blurStrokes: BlurStrokeRenderer;
	readonly meshLitPass: MeshLitPass;
	readonly glassPipelines: GlassPipelines;
	/** Textures to destroy after the submit. */
	readonly deferredTextures: GPUTexture[];
}

/**
 * What the draw functions of one render work with. A part of the picture can be
 * drawn with a copy that has another plan.
 */
export interface OngoingSceneRender {
	readonly resources: SceneResources;
	readonly encoder: GPUCommandEncoder;
	readonly plan: PlacedScenePlan;
	readonly document: Document;
	readonly docCaches: DocumentCaches;
	readonly canvasTargetCaches: CanvasTargetCaches | null;
	readonly transforms: TransformTable;
	readonly masks: MaskAtlas;
	/** Text that each axis path is drawn beneath, by the id of the path. Several
	 *  texts can run along one path. Null once the text has drawn it. */
	readonly textAxisPainters: ReadonlyMap<string, string | null>;
	/** Pictures of the 3D scenes. Without them no scene is drawn. */
	readonly sceneTextures: Scene3DTextureCache | null;
	readonly options?: SceneRenderOptions;
}

/**
 * What changes while a render draws. A function that takes it reads or changes
 * what the draws before it left.
 */
export interface SceneRenderState {
	/** Finished pictures that wait to be drawn, by surface key. */
	readonly bakedPictures: Map<string, BakedPicture>;
	/** Indices of the tasks whose picture is made just before it is drawn, by
	 *  surface key. */
	readonly postponedTasks: Map<string, number>;
	/** Where what is being drawn finds the pictures of its nodes. */
	surfaceKeysByNode: ReadonlyMap<number, string>;
	/** Def whose cells are being drawn. */
	unfinishedDef: UnfinishedDef | null;
	/** Whether a def drawn so far lacks an image, a font, or a texture. Nothing
	 *  painted after
	 *  it is final. */
	hasUnfinishedDefs: boolean;
	/** What each visible node of a layer that reads the backdrop needs of it. */
	readonly backdropReads: Map<number, BackdropRead>;
	/** Ids of the elements in masks that were not final when they were drawn. */
	readonly unfinishedMaskSourceIds: Set<string>;
	/** Keys of the masks of this render that lack an image or a font. */
	readonly unfinishedMaskKeys: Set<string>;
	/** Clear color of each target whose clearing pass may not have begun. The next
	 *  pass on such a target clears it. */
	readonly pendingClears: Map<GPUTexture, RawRGBA>;
	/** Whether something drawn so far waits for an image, a font, or a texture. */
	hasPendingAsyncResources: boolean;
}

/** What is known of a render before anything is recorded. */
export type ScenePlanning = { readonly plan: ScenePlan } & Pick<
	OngoingSceneRender,
	| "resources"
	| "document"
	| "docCaches"
	| "canvasTargetCaches"
	| "transforms"
	| "masks"
	| "textAxisPainters"
	| "options"
>;

/** Whether `element` is the text that its axis path is drawn beneath. A text
 *  without a node, as in a mesh, draws the path itself. */
export function paintsTextAxis(
	{ textAxisPainters }: OngoingSceneRender,
	element: AnyArtObject,
): boolean {
	if (element.type !== "text" || !element.axisBinding) return false;
	const painterId = textAxisPainters.get(element.axisBinding.pathObjectId);
	return painterId === undefined || painterId === element.id;
}

/** The path that a text runs along, to draw once beneath appearances that are
 *  drawn one by one. Null when `element` does not draw one. */
export function resolveTextAxisPath(
	render: OngoingSceneRender,
	element: AnyArtObject,
): Path | null {
	const { textRenderer } = render.resources.elementPipelines;
	return textRenderer &&
		element.type === "text" &&
		paintsTextAxis(render, element)
		? resolveAxisUnderlayPath(textRenderer, element)
		: null;
}

/** The render for the appearances of a text whose path is drawn already. */
export function withoutTextAxis(
	render: OngoingSceneRender,
	element: AnyArtObject,
): OngoingSceneRender {
	if (element.type !== "text" || !element.axisBinding) return render;
	const { pathObjectId } = element.axisBinding;
	return {
		...render,
		textAxisPainters: new Map(render.textAxisPainters).set(pathObjectId, null),
	};
}

/** Where the filters of an element keep results: with the canvas that shows it,
 *  because the view decides which part of it they work on, or with the document
 *  when there is no canvas. */
export function getFilterTextureScope(
	{ canvasTargetCaches, docCaches }: OngoingSceneRender,
	elementId: string,
): NonNullable<FilterChainOptions["keptFor"]> {
	const { filterTextures } = canvasTargetCaches ?? docCaches;
	return { elementId, textures: filterTextures };
}

/** Texture that nodes are being drawn into. */
export interface DrawTarget {
	readonly texture: GPUTexture;
	readonly viewport: Viewport;
	/** What already lies beneath `texture`, texel for texel. */
	readonly parentBackdrop: GPUTexture | null;
	readonly scissor: TexelRect | null;
	/** World region outside which nodes are left out. Omit it when the plan has
	 *  already left them out. */
	readonly contentRegion?: BoundingBox | null;
	/**
	 * What an effect in this target reads as the picture beneath it. `"self"`
	 * tells that `texture` holds all of that picture. Omitted where the picture
	 * is unknown, as in a mask. Elements then draw without the effect.
	 */
	readonly effectBackdrop?: "self" | SurfaceBackdrop;
}

/** What a bake has to know of the texture that it goes into. */
export interface BakeTarget
	extends Pick<DrawTarget, "viewport" | "scissor" | "contentRegion"> {
	readonly texture: Pick<GPUTexture, "width" | "height">;
}

/** How a surface that is still being drawn will lie over its parent. */
export interface SurfaceBackdrop {
	readonly parent: DrawTarget;
	readonly bounds: BoundingBox;
	readonly uvRect: BlitUVRect;
	readonly opacity: number;
	/**
	 * Where effects in the surface take the place of what lies beneath it, on
	 * the texels of the surface. The first effect creates it.
	 */
	coverage: GPUTexture | null;
}

/** What one node is drawn from. */
export type NodePicture =
	| {
			readonly kind: "filter";
			readonly surface: FinishedSurface;
	  }
	| {
			readonly kind: "surface";
			readonly surface: FinishedSurface;
			/** Clip path of a group, on the texels of the surface. */
			readonly clip: MaskChainSlot | null;
			/** Texture of `clip`, which goes back to the pool with the surface. */
			readonly clipTexture: GPUTexture | null;
	  }
	| { readonly kind: "solids"; readonly solids: OpaqueSolids }
	| { readonly kind: "repeat"; readonly source: RepeatSource };

export interface BakedPicture {
	readonly picture: NodePicture;
	/** Index of the task that reads it last, or `"main"` when the scene itself
	 *  shows it. */
	readonly lastConsumer: number | "main";
	/** Whether something in it waits for an image, a font, or a texture. */
	readonly isPending: boolean;
}

export interface UnfinishedDef {
	readonly texture: GPUTexture;
	/** Whether something in it waits for an image, a font, or a texture. */
	isPending: boolean;
}

export const TRANSPARENT_CLEAR: RawRGBA = { r: 0, g: 0, b: 0, a: 0 };

export function bindTarget(
	render: OngoingSceneRender,
	{ texture, viewport, scissor }: DrawTarget,
	passEncoder: GPURenderPassEncoder,
): RenderPass {
	const { transformsBindGroup } = render.transforms;
	if (!transformsBindGroup) {
		throw new Error("bindTarget: TransformTable has no GPU bind group");
	}
	return bindRenderPass({
		encoder: passEncoder,
		viewportUniform: render.resources.bufferArena.acquireViewportUniform(
			viewport,
			texture.width,
			texture.height,
		),
		transformsBindGroup,
		targetFormat: texture.format,
		cullBounds: null,
		scissor,
	});
}

/** A pass on a texture of the renderer. It begins with its first draw. */
export function beginOffscreenPass(
	{ resources, encoder, transforms }: OngoingSceneRender,
	{ pendingClears }: SceneRenderState,
	targetTexture: GPUTexture,
	viewport: Viewport,
	clearColor: RawRGBA | "load",
	scissor: TexelRect | null = null,
): DeferredRenderPass {
	const { transformsBindGroup } = transforms;
	if (!transformsBindGroup) {
		throw new Error("beginOffscreenPass: TransformTable has no GPU bind group");
	}
	if (clearColor !== "load") pendingClears.set(targetTexture, clearColor);

	const begin = () => {
		const pendingClear = pendingClears.get(targetTexture);
		pendingClears.delete(targetTexture);
		return encoder.beginRenderPass({
			label: "Offscreen Bake Pass",
			colorAttachments: [
				{
					view: targetTexture.createView(),
					...(pendingClear
						? { clearValue: pendingClear, loadOp: "clear" }
						: { loadOp: "load" }),
					storeOp: "store",
				},
			],
		});
	};
	return deferRenderPass(begin, {
		viewportUniform: resources.bufferArena.acquireViewportUniform(
			viewport,
			targetTexture.width,
			targetTexture.height,
		),
		transformsBindGroup,
		targetFormat: targetTexture.format,
		cullBounds: null,
		scissor,
	});
}

/** End a pass whose target is read next, or not drawn into again. */
export function closePass(
	render: OngoingSceneRender,
	state: SceneRenderState,
	pass: RenderPass,
	{ texture }: Pick<DrawTarget, "texture">,
): void {
	suspendPass(render, pass);
	clearPending(render, state, texture);
}

/** End a pass that `reopenPass` continues once something else is drawn. */
export function suspendPass(
	{ resources }: OngoingSceneRender,
	pass: RenderPass,
): void {
	resources.brushRenderer.ribbons.flush();
	if (hasBegun(pass)) pass.encoder.end();
}

/** Whether the pass is open on the GPU. One that is not deferred always is. */
export function hasBegun(pass: RenderPass): boolean {
	return !("hasBegun" in pass) || pass.hasBegun === true;
}

/** Whether `texture` is transparent, because nothing was drawn into it yet. */
export function isUndrawn(
	{ pendingClears }: SceneRenderState,
	texture: GPUTexture,
): boolean {
	return pendingClears.get(texture)?.a === 0;
}

/** Clear a texture that waits for it. Call this before reading a target that
 *  may be suspended. */
export function clearPending(
	{ encoder }: OngoingSceneRender,
	{ pendingClears }: SceneRenderState,
	texture: GPUTexture,
): void {
	const clearValue = pendingClears.get(texture);
	if (!clearValue) return;
	pendingClears.delete(texture);
	encoder
		.beginRenderPass({
			label: "Offscreen Clear",
			colorAttachments: [
				{
					view: texture.createView(),
					clearValue,
					loadOp: "clear",
					storeOp: "store",
				},
			],
		})
		.end();
}

export function reopenPass(
	render: OngoingSceneRender,
	state: SceneRenderState,
	{ texture, viewport, scissor }: DrawTarget,
): DeferredRenderPass {
	return beginOffscreenPass(render, state, texture, viewport, "load", scissor);
}

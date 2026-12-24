import type {
	Scene3DServiceApi,
	Scene3DViewWindow,
} from "../../../scene3d/types";
import {
	type Document,
	type DocumentResource,
	isBinaryResource,
	type Scene3DCamera,
	type Scene3DDef,
	type Scene3DElement,
} from "../../../schema";
import { awaitWithFramePump } from "../../../utils/wgpu-utils";
import type { BlitQuad } from "../00_gpu/RenderSurface";
import { buildScene3DTextureKey, parseKeyOwnerId } from "./cacheKeys";

/** One picture of a scene: whose it is, the camera, and the texture size. */
export interface Scene3DView {
	/** Element id, or `SCENE3D_EDITOR_VIEW_ID`. One picture is kept for each. */
	readonly viewId: string;
	readonly camera: Scene3DCamera;
	readonly width: number;
	readonly height: number;
	/** Texels per world unit of the view, which sets the line weight. */
	readonly rasterScale: number;
	/** The part of the camera's view that the picture holds. Absent = all of it. */
	readonly window?: Scene3DViewWindow;
	/** World corners in TL, TR, BR, BL order that the picture was made for. */
	readonly quad?: BlitQuad;
}

export interface Scene3DTextureEntry {
	readonly texture: GPUTexture;
	readonly key: string;
	readonly quad: BlitQuad | null;
}

interface StoredScene3DTexture extends Scene3DTextureEntry {
	readonly bytes: number;
	/** Position of the render in the order in which renders were started. */
	readonly startOrder: number;
}

interface SceneRenderInFlight {
	readonly done: Promise<void>;
}

/** View id of the picture that the scene editor shows across the canvas. */
export const SCENE3D_EDITOR_VIEW_ID = "scene3d-editor-view";

/** Longest texture side in texels. A larger picture is shrunk to fit. */
const MAX_TEXTURE_SIDE = 2_048;

/**
 * Pictures of 3D scenes, rendered by the scene service and kept as textures.
 *
 * Rendering is asynchronous. `requestTexture` starts it, and `get` returns the
 * last picture that landed, so an edited scene keeps its old picture until the
 * new one is there.
 */
export class Scene3DTextureCache {
	private service: Scene3DServiceApi | null = null;
	private pumpFrame: (() => void) | null = null;
	private readonly entries = new Map<string, StoredScene3DTexture>();
	private readonly inFlight = new Map<string, SceneRenderInFlight>();
	private readonly failedKeys = new Set<string>();
	private readonly deferredTextures: GPUTexture[] = [];
	private startedRenders = 0;

	public constructor(private readonly device: GPUDevice) {}

	public get residentGpuBytes(): number {
		let total = 0;
		for (const { bytes } of this.entries.values()) total += bytes;
		return total;
	}

	/** Set the service that renders the scenes, or null while it is not loaded.
	 *  `pumpFrame` is called on every frame while a render waits for the GPU. */
	public setService(
		service: Scene3DServiceApi | null,
		pumpFrame: (() => void) | null = null,
	): void {
		this.service = service;
		this.pumpFrame = pumpFrame;
	}

	/** Renders, and models to render, that are on their way. Each resolves also
	 *  when it failed. */
	public get pendingLoads(): readonly Promise<void>[] {
		return [
			...[...this.inFlight.values()].map(({ done }) => done),
			...(this.service?.listPendingLoads() ?? []),
		];
	}

	public get(viewId: string): Scene3DTextureEntry | undefined {
		return this.entries.get(viewId);
	}

	/**
	 * Start to render `view` unless its picture is current. Returns `true` while
	 * a picture is on its way, or a model that the current one may lack. A render
	 * that failed is tried again at every
	 * call, but it does not count as on its way.
	 */
	public requestTexture(
		def: Scene3DDef,
		element: Scene3DElement,
		view: Scene3DView,
		resources: Readonly<Record<string, DocumentResource>>,
	): boolean {
		const { service } = this;
		if (!service) return false;
		const key = buildViewKey(def, element, view, service);
		if (this.entries.get(view.viewId)?.key === key) {
			return service.listPendingLoads().length > 0;
		}
		if (!this.inFlight.has(key)) {
			this.startRender(service, key, def, element, view, resources);
		}
		return !this.failedKeys.has(key);
	}

	/**
	 * Render the pictures of every scene that an export of `document` shows, and
	 * wait for them. Scenes that are not flagged for export are left out.
	 */
	public async loadExportTextures(
		document: Pick<
			Document,
			"objects" | "scenes3d" | "resources" | "rasterizationDpi"
		>,
		elementFilter?: ReadonlySet<string>,
	): Promise<void> {
		const requestPictures = (): boolean => {
			let isPending = false;
			for (const element of Object.values(document.objects)) {
				if (element.type !== "scene3d" || element.includeInExport !== true) {
					continue;
				}
				if (elementFilter && !elementFilter.has(element.id)) continue;
				const def = document.scenes3d?.[element.sceneId];
				if (!def) continue;
				isPending =
					this.requestTexture(
						def,
						element,
						buildScene3DElementView(element, document.rasterizationDpi),
						document.resources,
					) || isPending;
			}
			return isPending;
		};
		// The first render of a scene starts to load its models, and a model that
		// arrives makes the picture outdated.
		while (requestPictures()) await Promise.all(this.pendingLoads);
	}

	/** Drop the picture of `viewId`, also when it is still being rendered. */
	public release(viewId: string): void {
		const entry = this.entries.get(viewId);
		if (entry) {
			this.deferredTextures.push(entry.texture);
			this.entries.delete(viewId);
		}
		for (const key of this.inFlight.keys()) {
			if (parseKeyOwnerId(key) === viewId) this.inFlight.delete(key);
		}
		for (const key of this.failedKeys) {
			if (parseKeyOwnerId(key) === viewId) this.failedKeys.delete(key);
		}
	}

	/** Drop the pictures of elements that the document no longer contains. */
	public pruneOwners(liveObjects: Readonly<Record<string, unknown>>): void {
		const viewIds = new Set(this.entries.keys());
		for (const key of this.inFlight.keys()) viewIds.add(parseKeyOwnerId(key));
		for (const key of this.failedKeys) viewIds.add(parseKeyOwnerId(key));
		for (const viewId of viewIds) {
			if (viewId === SCENE3D_EDITOR_VIEW_ID) continue;
			if (!Object.hasOwn(liveObjects, viewId)) this.release(viewId);
		}
	}

	/** Drop everything. The textures live until `flushDeferredDestroys`. */
	public clear(): void {
		for (const { texture } of this.entries.values()) {
			this.deferredTextures.push(texture);
		}
		this.entries.clear();
		this.inFlight.clear();
		this.failedKeys.clear();
	}

	public flushDeferredDestroys(): void {
		for (const texture of this.deferredTextures) texture.destroy();
		this.deferredTextures.length = 0;
	}

	public destroy(): void {
		this.clear();
		this.flushDeferredDestroys();
	}

	private startRender(
		service: Scene3DServiceApi,
		key: string,
		def: Scene3DDef,
		element: Scene3DElement,
		view: Scene3DView,
		resources: Readonly<Record<string, DocumentResource>>,
	): void {
		const startOrder = ++this.startedRenders;
		const render = async () => {
			try {
				const rendered = service.renderScene({
					device: this.device,
					sceneId: def.id,
					nodes: def.nodes,
					camera: view.camera,
					displayMode: element.displayMode,
					lineart: element.lineart,
					lightDir: element.lightDir,
					width: view.width,
					height: view.height,
					window: view.window,
					rasterScale: view.rasterScale,
					getFileBytes: (resourceUid) => {
						const resource = resources[resourceUid];
						return resource && isBinaryResource(resource) ? resource.bin : null;
					},
				});
				const pixels = await awaitWithFramePump(rendered, this.pumpFrame);
				// The view was released while it was being rendered.
				if (this.inFlight.get(key) !== load) return;
				this.failedKeys.delete(key);
				const previous = this.entries.get(view.viewId);
				// A render that was started later has already landed.
				if (previous && previous.startOrder > startOrder) return;

				const texture = this.device.createTexture({
					label: `Scene3D Texture: ${view.viewId}`,
					size: { width: pixels.width, height: pixels.height },
					format: "rgba8unorm",
					usage:
						GPUTextureUsage.TEXTURE_BINDING |
						GPUTextureUsage.COPY_DST |
						GPUTextureUsage.RENDER_ATTACHMENT,
				});
				// The pixels are premultiplied, as every texture that is blitted.
				this.device.queue.writeTexture(
					{ texture },
					pixels.data,
					{ bytesPerRow: pixels.width * 4 },
					{ width: pixels.width, height: pixels.height },
				);
				if (previous) this.deferredTextures.push(previous.texture);
				this.entries.set(view.viewId, {
					texture,
					key,
					quad: view.quad ?? null,
					bytes: pixels.width * pixels.height * 4,
					startOrder,
				});
			} catch (error) {
				if (this.inFlight.get(key) !== load || this.failedKeys.has(key)) return;
				this.failedKeys.add(key);
				console.error(`Failed to render scene3d element: ${element.id}`, error);
			} finally {
				if (this.inFlight.get(key) === load) this.inFlight.delete(key);
			}
		};
		// The render starts in a microtask, after `load` is in the map that it
		// is checked against.
		const load: SceneRenderInFlight = { done: Promise.resolve().then(render) };
		this.inFlight.set(key, load);
	}
}

/** The view that an element shows inside its own rect. */
export function buildScene3DElementView(
	element: Scene3DElement,
	rasterizationDpi: number | undefined,
): Scene3DView {
	const rasterScale = clampScene3DRasterScale((rasterizationDpi ?? 72) / 72);
	return {
		viewId: element.id,
		camera: element.camera,
		...computeScene3DTextureSize(element.width, element.height, rasterScale),
		rasterScale,
	};
}

/** Texture size of a rect, shrunk evenly so that no side exceeds the limit. */
export function computeScene3DTextureSize(
	worldWidth: number,
	worldHeight: number,
	rasterScale: number,
): { width: number; height: number } {
	const width = Math.max(1, Math.ceil(worldWidth * rasterScale));
	const height = Math.max(1, Math.ceil(worldHeight * rasterScale));
	const overflow = Math.max(width, height) / MAX_TEXTURE_SIDE;
	if (overflow <= 1) return { width, height };
	return {
		width: Math.max(1, Math.round(width / overflow)),
		height: Math.max(1, Math.round(height / overflow)),
	};
}

// Helpers

/**
 * Keep the raster scale of a document in a range that gives sensible texture
 * sizes. It does not follow the zoom, so zooming never renders a scene again.
 */
function clampScene3DRasterScale(scale: number): number {
	return Math.min(Math.max(scale, 0.25), 4);
}

function buildViewKey(
	def: Scene3DDef,
	element: Scene3DElement,
	view: Scene3DView,
	service: Scene3DServiceApi,
): string {
	return buildScene3DTextureKey(view.viewId, {
		nodes: def.nodes,
		camera: view.camera,
		displayMode: element.displayMode,
		lineart: element.lineart,
		lightDir: element.lightDir,
		textureWidth: view.width,
		textureHeight: view.height,
		rasterScale: view.rasterScale,
		window: view.window,
		contextEpoch: service.getContextEpoch(),
		assetsEpoch: service.getAssetsEpoch(),
	});
}

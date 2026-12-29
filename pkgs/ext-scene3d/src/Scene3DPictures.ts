import type {
	CustomElement,
	CustomElementContext,
	ResolvedExternalSource,
} from "@paplico/core/custom-element";
import { isBinaryResource } from "@paplico/core/schema";
import { transformLinearMatrix } from "@paplico/core/utils";
import {
	getScene3DServiceSync,
	loadScene3DService,
} from "./loadScene3DService";
import { parseScene3DDef, type Scene3DPictureData } from "./scene3dData";
import type { Scene3DDef } from "./schema";
import type { Scene3DServiceApi } from "./types";

type Scene3DContext = CustomElementContext<Scene3DPictureData>;

interface Scene3DPicture {
	readonly key: string;
	readonly device: GPUDevice;
	readonly texture: GPUTexture;
	/** Position of the render in the order in which renders were started. */
	readonly startOrder: number;
}

interface ElementPictures {
	/** The one that `resolve` returned last comes last. */
	readonly pictures: Scene3DPicture[];
	/** Renders on their way, by the key of their picture. */
	readonly inFlight: Map<string, Promise<void>>;
	readonly failedKeys: Set<string>;
	dropTimer?: ReturnType<typeof setTimeout>;
}

/** Longest side of a picture in texels. A larger picture is shrunk to fit. */
const MAX_TEXTURE_SIDE = 2_048;
/**
 * The canvas, a replay of the timelapse and an export can show one element in
 * different states at the same time. With fewer pictures than states, they
 * would replace each other's picture forever.
 */
const MAX_PICTURES_PER_ELEMENT = 3;
/** How long after the last new picture an element is left with one picture. */
const DROP_UNUSED_AFTER_MS = 3_000;

/**
 * Renders the pictures of 3D scenes and keeps them as textures. A changed scene
 * shows its last picture until the new one has landed.
 */
export class Scene3DPictures {
	private readonly elements = new Map<string, ElementPictures>();
	private readonly awaitedLoads = new Set<Promise<void>>();
	private isAwaitingService = false;
	private isDestroyed = false;
	private startedRenders = 0;

	/** @param onPictureLanded Called with an element whose picture is new, or with
	 *  null when any element may look different now. */
	public constructor(
		private readonly onPictureLanded: (element: CustomElement | null) => void,
		private readonly getService: () => Scene3DServiceApi | null = getScene3DServiceSync,
	) {}

	/** The current picture, or the last one while the current one is rendered. */
	public resolve(context: Scene3DContext): ResolvedExternalSource | null {
		const { element, sharedData, device } = context;
		const def = parseScene3DDef(sharedData);
		if (!def) return null;
		const key = this.requestPicture(def, context);
		const pictures = this.elements
			.get(element.id)
			?.pictures.filter((picture) => picture.device === device);
		const picture =
			pictures?.find((candidate) => candidate.key === key) ??
			pictures?.reduce<Scene3DPicture | undefined>(
				(latest, candidate) =>
					latest && latest.startOrder > candidate.startOrder
						? latest
						: candidate,
				undefined,
			);
		if (!picture) return null;
		this.moveToEnd(element.id, picture);
		return {
			key: element.id,
			revision: picture.startOrder,
			width: picture.texture.width,
			height: picture.texture.height,
			source: picture.texture,
		};
	}

	/** Render the picture of the element with all of its models. */
	public async prepareForExport(context: Scene3DContext): Promise<void> {
		const def = parseScene3DDef(context.sharedData);
		if (!def) return;
		if (!this.getService()) await loadScene3DService();
		const { id } = context.element;
		while (!this.isDestroyed) {
			const key = this.requestPicture(def, context);
			const element = this.elements.get(id);
			// The first render of a scene starts to load its models, and a model that
			// arrives makes the picture outdated.
			const loads = [
				...(element?.inFlight.values() ?? []),
				...(this.getService()?.listPendingLoads() ?? []),
			];
			if (key === null || element?.failedKeys.has(key)) return;
			if (loads.length === 0) return;
			await Promise.all(loads);
		}
	}

	/** Drop the pictures of an element, also those still being rendered. */
	public release(elementId: string): void {
		const element = this.elements.get(elementId);
		if (!element) return;
		this.elements.delete(elementId);
		clearTimeout(element.dropTimer);
		for (const { texture } of element.pictures) texture.destroy();
	}

	public destroy(): void {
		this.isDestroyed = true;
		for (const elementId of [...this.elements.keys()]) this.release(elementId);
	}

	/**
	 * Start to render the picture of `context` unless it is there. Returns its
	 * key, or null while the runtime is not loaded. A render that failed is tried
	 * again at every call.
	 */
	private requestPicture(
		def: Scene3DDef,
		context: Scene3DContext,
	): string | null {
		const service = this.getService();
		if (!service) {
			this.awaitService();
			return null;
		}
		const size = computePictureSize(context);
		const key = buildPictureKey(def, context, size, service);
		const { id } = context.element;
		let element = this.elements.get(id);
		if (!element) {
			element = { pictures: [], inFlight: new Map(), failedKeys: new Set() };
			this.elements.set(id, element);
		}
		const hasPicture = element.pictures.some(
			(picture) => picture.key === key && picture.device === context.device,
		);
		if (!hasPicture && !element.inFlight.has(key)) {
			// The render starts in a microtask, so it is in the map before it ends.
			const pictures = element;
			element.inFlight.set(
				key,
				Promise.resolve().then(() =>
					this.render(service, key, def, context, size, pictures),
				),
			);
		}
		return key;
	}

	private async render(
		service: Scene3DServiceApi,
		key: string,
		def: Scene3DDef,
		{ element, data, resources, rasterScale, device }: Scene3DContext,
		{ width, height }: { width: number; height: number },
		pictures: ElementPictures,
	): Promise<void> {
		const startOrder = ++this.startedRenders;
		try {
			const texture = await service.renderScene({
				device,
				sceneId: def.id,
				nodes: def.nodes,
				camera: data.camera,
				displayMode: data.displayMode,
				lineart: data.lineart,
				lightDir: data.lightDir,
				width,
				height,
				window: data.view?.window,
				showsWorldGuides: data.view !== undefined,
				rasterScale: data.view
					? width / data.view.rect.width
					: clampRasterScale(rasterScale),
				getFileBytes: (resourceUid) => {
					const resource = resources[resourceUid];
					return resource && isBinaryResource(resource) ? resource.bin : null;
				},
			});
			// The rect of an editor view is that of its last picture, so an older
			// picture may not come back.
			const isOutdated =
				data.view !== undefined &&
				pictures.pictures.some((picture) => picture.startOrder > startOrder);
			// The element can be released while it is being rendered.
			if (isOutdated || this.elements.get(element.id) !== pictures) {
				texture.destroy();
				return;
			}
			pictures.failedKeys.delete(key);
			pictures.pictures.push({ key, device, texture, startOrder });
			const kept = data.view ? 1 : MAX_PICTURES_PER_ELEMENT;
			dropOldestPictures(pictures, kept);
			clearTimeout(pictures.dropTimer);
			pictures.dropTimer = setTimeout(
				() => dropOldestPictures(pictures, 1),
				DROP_UNUSED_AFTER_MS,
			);
			this.onPictureLanded(element);
			this.redrawAfterLoads(service);
		} catch (error) {
			if (pictures.failedKeys.has(key)) return;
			pictures.failedKeys.add(key);
			console.error(`Failed to render the 3D scene ${element.id}`, error);
		} finally {
			pictures.inFlight.delete(key);
		}
	}

	/** Ask for new pictures once the models that are on their way have arrived. */
	private redrawAfterLoads(service: Scene3DServiceApi): void {
		for (const load of service.listPendingLoads()) {
			if (this.awaitedLoads.has(load)) continue;
			this.awaitedLoads.add(load);
			void load.finally(() => {
				this.awaitedLoads.delete(load);
				if (!this.isDestroyed) this.onPictureLanded(null);
			});
		}
	}

	private awaitService(): void {
		if (this.isAwaitingService) return;
		this.isAwaitingService = true;
		loadScene3DService()
			.then(() => {
				if (!this.isDestroyed) this.onPictureLanded(null);
			})
			.catch((error) => {
				console.error("Failed to load the 3D runtime", error);
			})
			.finally(() => {
				this.isAwaitingService = false;
			});
	}

	private moveToEnd(elementId: string, picture: Scene3DPicture): void {
		const pictures = this.elements.get(elementId)?.pictures;
		if (!pictures || pictures.at(-1) === picture) return;
		pictures.splice(pictures.indexOf(picture), 1);
		pictures.push(picture);
	}
}

// Helpers

/** Drop all but the `kept` pictures that were shown last. */
function dropOldestPictures({ pictures }: ElementPictures, kept: number): void {
	const count = Math.max(0, pictures.length - kept);
	for (const { texture } of pictures.splice(0, count)) texture.destroy();
}

/**
 * Keep the raster scale of a document in a range that gives sensible texture
 * sizes.
 */
function clampRasterScale(scale: number): number {
	return Math.min(Math.max(scale, 0.25), 4);
}

/** Texture size of the element, or of its view area, which the canvas shows at
 *  `rasterScale`. It is shrunk evenly so that no side exceeds the limit. */
function computePictureSize({ element, data, rasterScale }: Scene3DContext): {
	width: number;
	height: number;
} {
	let { width, height } = data.view?.rect ?? element;
	let scale = clampRasterScale(rasterScale);
	if (data.view) {
		const { m00, m01, m10, m11 } = transformLinearMatrix(element.transform);
		width *= Math.hypot(m00, m10);
		height *= Math.hypot(m01, m11);
		scale = rasterScale;
	}
	const texelWidth = Math.max(1, Math.ceil(width * scale));
	const texelHeight = Math.max(1, Math.ceil(height * scale));
	const overflow = Math.max(texelWidth, texelHeight) / MAX_TEXTURE_SIDE;
	if (overflow <= 1) return { width: texelWidth, height: texelHeight };
	return {
		width: Math.max(1, Math.round(texelWidth / overflow)),
		height: Math.max(1, Math.round(texelHeight / overflow)),
	};
}

function buildPictureKey(
	def: Scene3DDef,
	{ data, rasterScale }: Scene3DContext,
	size: { width: number; height: number },
	service: Scene3DServiceApi,
): string {
	return JSON.stringify([
		def.id,
		def.nodes,
		data,
		rasterScale,
		size,
		service.getContextEpoch(),
		service.getAssetsEpoch(),
	]);
}

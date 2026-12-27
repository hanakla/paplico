import type { BoundingBox, Document, RawRGBA, Viewport } from "../schema";
import { awaitWithFramePump } from "../utils/wgpu-utils";
import { getBytesPerTexel } from "./canvas/00_gpu/TexturePool";
import type { CanvasTargetCaches } from "./canvas/01_caches/CanvasTargetCaches";
import type { DocumentCaches } from "./canvas/01_caches/DocumentCaches";
import { settleFilterTextures } from "./canvas/01_caches/filterTextures";
import type { Scene3DTextureCache } from "./canvas/01_caches/Scene3DTextureCache";
import type { SceneRenderOptions } from "./canvas/04_scene/ongoingSceneRender";
import {
	type PlacedScenePlan,
	planKeptPictures,
} from "./canvas/04_scene/planKeptPictures";
import {
	planScene,
	resolveDocumentPlanStructure,
	resolveTransientPlan,
} from "./canvas/04_scene/planScene";
import {
	collectLiveGeometryIds,
	type SceneRenderer,
} from "./canvas/04_scene/SceneRenderer";
import {
	applyExposure,
	type StoreOutputPipelines,
} from "./canvas/05_canvas/drawStoreToCanvas";
import type { FrameRequest } from "./types";

/** The caches that an offscreen render draws with. */
type OffscreenCaches =
	/** None that outlive the render. `releasePools` also frees the textures of
	 *  its size, which an idle editor would not trim. */
	| { readonly kind: "none"; readonly releasePools: boolean }
	/** Those of a target that renders nothing else. */
	| { readonly kind: "ownTarget"; readonly targetId: string }
	/** Those of a live canvas, to draw the picture as that canvas does. */
	| { readonly kind: "liveTarget"; readonly targetId: string };

export interface OffscreenRenderOptions {
	caches: OffscreenCaches;
	label: string;
	centerX: number;
	centerY: number;
	worldWidth: number;
	worldHeight: number;
	scale: number;
	rotation?: number;
	backgroundColor: RawRGBA;
	document: Document;
	elementFilter?: ReadonlySet<string>;
	/** Format of the texture handed back. "none" skips it, for a render that
	 *  is only presented on the canvas; the result is then null. */
	outputFormat?: "rgba8unorm" | "rgba32float" | "none";
	/** Changed-element set forwarded to the frame. Undefined re-renders in
	 *  full, which is what a one-off export wants. */
	changedElements?: FrameRequest["changedElements"];
	/** Previews to draw with the document. */
	transientElements?: FrameRequest["transientElements"];
	/** Whether elements outside the picture are planned as well. Default true. */
	disableViewportCulling?: boolean;
	/** Paint artboard backgrounds even with a `backgroundColor`
	 *  (raster analysis renders where artboard edges act as barriers). */
	paintArtboardBackgrounds?: boolean;
	withoutHdrExposure?: boolean;
	/** Also show the rendered frame on the canvas of the target in `caches`. */
	presentToCanvas?: boolean;
}

/** Submit one offscreen render. Null when `opts` asks for no output texture,
 *  because the picture goes to the canvas alone. */
export function submitOffscreenRender({
	device,
	canvasFormat,
	sceneRenderer,
	docCaches,
	targetCaches,
	sceneTextures,
	exposurePipelines,
	presentTexture,
	width,
	height,
	opts,
}: {
	device: GPUDevice;
	canvasFormat: GPUTextureFormat;
	sceneRenderer: SceneRenderer;
	docCaches: DocumentCaches;
	targetCaches: CanvasTargetCaches | null;
	sceneTextures: Scene3DTextureCache | null;
	/** Applies the HDR exposure of the document. Null to leave it out. */
	exposurePipelines: StoreOutputPipelines | null;
	presentTexture: GPUTexture | null;
	width: number;
	height: number;
	opts: OffscreenRenderOptions;
}): GPUTexture | null {
	const { document, label, changedElements, transientElements } = opts;
	const viewport: Viewport = {
		x: opts.centerX,
		y: opts.centerY,
		zoom: opts.scale,
		rotation: opts.rotation ?? 0,
	};
	const isExport = opts.caches.kind !== "liveTarget";
	const outputFormat = opts.outputFormat ?? "rgba8unorm";
	const releasePools = opts.caches.kind === "none" && opts.caches.releasePools;

	if (targetCaches) {
		docCaches.applyDocumentChanges(
			document,
			changedElements,
			new Set(transientElements?.values().map(({ element }) => element.id)),
		);
		targetCaches.bindDocument(document.id, (id) =>
			docCaches.getOrAssignElementSlot(id),
		);
	}

	docCaches.bindAppearancePresets(document.appearancePresets);
	targetCaches?.bindAppearancePresets(docCaches.appearancePresetsRevision);
	sceneRenderer.measureTexts(document, docCaches);
	const planOptions = {
		filterLookup: sceneRenderer.getFilterCapabilities(docCaches),
		localBoundsCache: targetCaches?.transforms.localBounds,
	};
	const structure = resolveDocumentPlanStructure(document, docCaches, {
		...planOptions,
		// Without a change list, the caller may have edited the objects in place.
		reuseStructure: changedElements !== undefined,
		changedElements,
	});
	const transient = resolveTransientPlan(
		document,
		structure,
		docCaches,
		transientElements,
		planOptions,
	);
	const nodeCapacity =
		structure.nodesByIndex.length + transient.nodesByIndex.length;
	const previewedElementIds = new Set(
		transientElements?.values().map(({ element }) => element.id),
	);
	const plan = planScene(structure, transient, viewport, {
		targetSize: { width, height },
		cullBounds: (opts.disableViewportCulling ?? true) ? null : undefined,
		...planOptions,
		filterHandlers: sceneRenderer.resources.filterRenderer,
		drawModeBuffer: targetCaches
			? targetCaches.acquireDrawModeBuffer(nodeCapacity)
			: sceneRenderer.acquireScratchDrawModeBuffer(nodeCapacity),
		elementFilter: opts.elementFilter,
		previewedElementIds,
	});
	targetCaches?.applyDocumentChanges(
		document,
		transient.elementsMap,
		changedElements,
	);
	const { filterRenderer } = sceneRenderer.resources;
	const sceneOptions: SceneRenderOptions = {
		clearColor: opts.backgroundColor,
		paintArtboardBackgrounds: opts.paintArtboardBackgrounds,
		excludeDrafts: true,
		// The defs stay the same between live frames drawn to a texture.
		getDefRevision: isExport ? undefined : () => 0,
		isExport,
		transientElementIds: collectLiveGeometryIds(transientElements),
		previewedElementIds,
		hidesFilteredElements: opts.elementFilter !== undefined,
		sceneTextures,
	};
	// No later export can use the bakes of one that does not tell what changed.
	const keepsPictures = !isExport || changedElements !== undefined;
	const planning = sceneRenderer.createPlanning(
		plan,
		document,
		docCaches,
		targetCaches,
		sceneOptions,
	);
	let renderedPlan: PlacedScenePlan;
	try {
		renderedPlan = planKeptPictures(
			planning,
			{ texture: { width, height }, viewport, scissor: null },
			keepsPictures ? Number.POSITIVE_INFINITY : null,
		).plan;
	} catch (error) {
		// Planning already reserves places in the caches.
		sceneRenderer.abortUncommittedStaged();
		throw error;
	}

	const filterTexturesBefore = releasePools
		? filterRenderer.getTempPairKeys()
		: undefined;
	const sceneTexture = device.createTexture({
		label: `${label} Intermediate`,
		size: { width, height },
		format: canvasFormat,
		usage:
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST,
	});
	const hdrExposure =
		exposurePipelines && document.hdr
			? (document.hdr.exposure ?? 0)
			: undefined;
	const exposedTexture =
		hdrExposure === undefined
			? null
			: device.createTexture({
					label: `${label} Exposed`,
					size: { width, height },
					format: canvasFormat,
					usage:
						GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
				});
	let outputTexture: GPUTexture | null = null;
	try {
		const encoder = device.createCommandEncoder({
			label: `${label} Encoder`,
		});
		sceneRenderer.render(encoder, sceneTexture, planning, renderedPlan);

		if (exposurePipelines && exposedTexture && hdrExposure !== undefined) {
			applyExposure(
				encoder,
				exposurePipelines,
				sceneTexture,
				exposedTexture.createView(),
				hdrExposure,
			);
		}
		const picture = exposedTexture ?? sceneTexture;

		// The scene is already rotated, so its texture is copied upright.
		const outputViewport: Viewport = { ...viewport, rotation: 0 };
		const worldBounds = createCenteredBounds(
			opts.centerX,
			opts.centerY,
			opts.worldWidth,
			opts.worldHeight,
		);
		if (outputFormat !== "none") {
			outputTexture = device.createTexture({
				label: `${label} Output (${outputFormat})`,
				size: { width, height },
				format: outputFormat,
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
			sceneRenderer.encodeOutputBlitPass(
				encoder,
				picture,
				outputTexture,
				outputViewport,
				worldBounds,
			);
		}
		if (presentTexture) {
			sceneRenderer.encodeOutputBlitPass(
				encoder,
				picture,
				presentTexture,
				outputViewport,
				worldBounds,
				opts.backgroundColor,
			);
		}
		device.queue.submit([encoder.finish()]);
	} catch (error) {
		sceneRenderer.abortUncommittedStaged();
		outputTexture?.destroy();
		throw error;
	} finally {
		sceneTexture.destroy();
		exposedTexture?.destroy();
	}
	sceneRenderer.afterSubmit({ releasePools });
	// The next export asks for other sizes, so what is past the budget goes too.
	if (releasePools) settleFilterTextures(docCaches.filterTextures);
	// An export sized working set would otherwise stay until the next edit.
	if (filterTexturesBefore) {
		filterRenderer.releaseIsolatedRenderTextures(filterTexturesBefore);
	}
	return outputTexture;
}

/** Copy `texture` to the CPU without space between the rows, and destroy it. */
export async function readbackTexture(
	device: GPUDevice,
	texture: GPUTexture,
	pumpFrame: (() => void) | undefined,
): Promise<ArrayBuffer> {
	const { width, height } = texture;
	const rowBytes = width * getBytesPerTexel(texture.format);
	const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
	const readBuffer = device.createBuffer({
		size: bytesPerRow * height,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	try {
		const encoder = device.createCommandEncoder();
		encoder.copyTextureToBuffer(
			{ texture },
			{ buffer: readBuffer, bytesPerRow },
			{ width, height },
		);
		device.queue.submit([encoder.finish()]);
		await awaitWithFramePump(readBuffer.mapAsync(GPUMapMode.READ), pumpFrame);

		const padded = new Uint8Array(readBuffer.getMappedRange());
		const pixels = new Uint8Array(rowBytes * height);
		for (let y = 0; y < height; y++) {
			const start = y * bytesPerRow;
			pixels.set(padded.subarray(start, start + rowBytes), y * rowBytes);
		}
		return pixels.buffer;
	} finally {
		readBuffer.destroy();
		texture.destroy();
	}
}

export async function readbackImageData(
	device: GPUDevice,
	texture: GPUTexture,
	pumpFrame: (() => void) | undefined,
	{ unpremultiply }: { unpremultiply: boolean },
): Promise<ImageData> {
	const { width, height } = texture;
	const pixels = new Uint8ClampedArray(
		await readbackTexture(device, texture, pumpFrame),
	);
	if (unpremultiply) unpremultiplyPixels(pixels, 255);
	return new ImageData(pixels, width, height);
}

/** Divide the colors of RGBA `pixels` by their alpha, which is `opaque` at most. */
export function unpremultiplyPixels(
	pixels: Uint8ClampedArray | Float32Array,
	opaque: number,
): void {
	const isInteger = pixels instanceof Uint8ClampedArray;
	for (let i = 0; i < pixels.length; i += 4) {
		const alpha = pixels[i + 3];
		if (alpha <= 0 || alpha >= opaque) continue;
		const scale = opaque / alpha;
		for (let channel = i; channel < i + 3; channel++) {
			const color = pixels[channel] * scale;
			// A clamped array would round halves to even.
			pixels[channel] = isInteger ? Math.round(color) : color;
		}
	}
}

function createCenteredBounds(
	centerX: number,
	centerY: number,
	width: number,
	height: number,
): BoundingBox {
	return {
		minX: centerX - width / 2,
		minY: centerY - height / 2,
		maxX: centerX + width / 2,
		maxY: centerY + height / 2,
		width,
		height,
	};
}

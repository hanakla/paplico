/**
 * Pixels that the renderer copies right after `resolve()` returned them, so
 * the host can reuse the source afterwards.
 *
 * A `GPUTexture` holds premultiplied alpha. It is made on the device that draws
 * the document, in the format `rgba8unorm` or `rgba8unorm-srgb`, with the usage
 * `COPY_SRC`.
 */
export type ExternalPixelSource =
	| VideoFrame
	| HTMLVideoElement
	| HTMLCanvasElement
	| OffscreenCanvas
	| ImageBitmap
	| GPUTexture;

export interface ExternalSourceResolveContext<T = unknown> {
	/** ID of the `ImageObject` currently being evaluated or drawn. */
	readonly elementId: string;
	/** UID of the `ExternalProvidedFile` entry in `Document.resources`. */
	readonly resourceUid: string;
	/**
	 * Serializable payload stored on `ExternalProvidedFile.data`.
	 * May originate from `.papf` files, clipboard payloads, or collaboration
	 * peers — treat as untrusted data and validate its shape in the host.
	 */
	readonly data: T;
}

export interface ResolvedExternalSource {
	/**
	 * GPU texture slot key unique within `providerId`.
	 * Distinct keys keep separate `GPUTexture` allocations so two elements
	 * showing different frames of the same source in one pass never collide.
	 */
	readonly key: string;
	/**
	 * Content revision for `key`. Matching revision and dimensions reuse the
	 * resident `GPUTexture` without re-uploading and keep filter/3D bakes hot.
	 */
	readonly revision: string | number;
	readonly width: number;
	readonly height: number;
	readonly source: ExternalPixelSource;
}

/**
 * Pull-based pixel provider for `ImageObject` elements referencing an
 * `ExternalProvidedFile` (non-`ImageObject` resource slots such as brush
 * textures, displacement/environment maps, 3D models, and ICC profiles only
 * consume binary resources). Timelapse playback resolves the provider's
 * current state rather than recording historical pixel frames.
 */
export interface ExternalSourceProvider<T = unknown> {
	readonly id: string;
	/**
	 * Synchronously resolve the current pixel source during rendering.
	 * Returning `null` (or leaving `providerId` unregistered) renders empty.
	 * Frames exceeding `GPUDevice.limits.maxTextureDimension2D` also render
	 * empty; downscaling oversized frames is the host provider's responsibility.
	 */
	resolve(ctx: ExternalSourceResolveContext<T>): ResolvedExternalSource | null;
	/**
	 * Subscribe to asynchronous updates inside the provider (e.g. completed
	 * video seeks or frame arrivals). Optional — pull-only providers that advance
	 * `revision` per rendered frame also update layer elements, filters, and
	 * `defs` without `subscribe`. Returns an unsubscribe callback.
	 */
	subscribe?(listener: () => void): () => void;
	/**
	 * Optional async preparation hook awaited before raster exports.
	 */
	prepareForExport?(ctx: ExternalSourceResolveContext<T>): Promise<void>;
}

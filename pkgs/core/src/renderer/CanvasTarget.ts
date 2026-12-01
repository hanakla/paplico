import { nanoid } from "nanoid";
import { createDefaultViewport } from "../document/factory";
import type { Viewport } from "../schema";
import { Emitter } from "../utils/emitter";

type CanvasTargetEventMap = {
	viewportChanged: { previous: Viewport; current: Viewport };
	/**
	 * The drawing surface changed shape. Overlays positioned against it have to
	 * follow: screen coordinates are measured from the canvas centre, so a
	 * stale size puts everything off by half the difference.
	 */
	sizeChanged: { width: number; height: number };
};

/** A canvas WebGPU can draw into, laid out on the page or not. */
export type RenderCanvas = HTMLCanvasElement | OffscreenCanvas;

/** Backing-store size in device pixels. */
export interface PixelSize {
	width: number;
	height: number;
}

/**
 * Represents a single rendering target (canvas element) with its own viewport.
 *
 * In split view, each pane has its own CanvasTarget with an independent
 * viewport (pan, zoom, rotation). The RenderOrchestrator creates per-target
 * GPU resources (uniform buffers, layers, etc.) for each CanvasTarget.
 *
 * GPUCanvasContext is lazily initialized on first getContext() call
 * and cached for subsequent calls.
 */
export class CanvasTarget<
	C extends RenderCanvas = HTMLCanvasElement,
> extends Emitter<CanvasTargetEventMap> {
	public readonly id: string;
	private readonly domElement: C;
	/** Size in CSS pixels, the space pointer input and tools work in */
	public width = 0;
	public height = 0;
	private readonly pixelRatioOverride: number | undefined;
	/** Fixed backing-store size, in place of the laid-out size. */
	private pixelSize: PixelSize | null;
	/** Largest backing-store side the device can render to */
	private maxPixelSize = Number.POSITIVE_INFINITY;

	private _context: GPUCanvasContext | null = null;
	private _disposed = false;
	private _viewport: Viewport;

	public constructor(
		canvas: C,
		options?: {
			id?: string;
			viewport?: Viewport;
			pixelRatio?: number;
			/**
			 * Draw at this many device pixels instead of the canvas's laid-out
			 * size. An OffscreenCanvas has no layout, so it needs one.
			 */
			pixelSize?: PixelSize;
		},
	) {
		super();
		this.id = options?.id ?? nanoid();
		this.domElement = canvas;
		this._viewport = { ...(options?.viewport ?? createDefaultViewport()) };
		this.pixelRatioOverride = options?.pixelRatio;
		this.pixelSize = options?.pixelSize ? { ...options.pixelSize } : null;

		this.updateSize();
	}

	/**
	 * Device pixels per CSS pixel the backing store aims for. Read live unless
	 * fixed by the constructor, so a move to a display with another density
	 * follows.
	 */
	public get pixelRatio(): number {
		return this.pixelRatioOverride ?? (globalThis.devicePixelRatio || 1);
	}

	public get canvas(): C {
		return this.domElement;
	}

	public getViewport(): Viewport {
		return this._viewport;
	}

	public setViewport(next: Partial<Viewport> | Viewport): void {
		const previous = this._viewport;
		const current = { ...previous, ...next };
		if (
			previous.x === current.x &&
			previous.y === current.y &&
			previous.zoom === current.zoom &&
			previous.rotation === current.rotation
		) {
			return;
		}

		this._viewport = current;
		this.emit("viewportChanged", {
			previous: { ...previous },
			current: { ...current },
		});
	}

	/**
	 * Lazily initialize and cache the GPUCanvasContext.
	 * Configures the context on first call with the given device and format.
	 */
	public getContext(
		device: GPUDevice,
		format: GPUTextureFormat,
		options?: {
			toneMapping?: GPUCanvasToneMapping;
			colorSpace?: PredefinedColorSpace;
		},
	): GPUCanvasContext {
		if (this._disposed) {
			throw new Error(`CanvasTarget ${this.id} has been disposed`);
		}

		if (this._context) return this._context;

		const ctx = this.domElement.getContext("webgpu");
		if (!ctx) {
			throw new Error("Failed to get WebGPU context from canvas");
		}

		this.maxPixelSize = device.limits.maxTextureDimension2D;
		ctx.configure({
			device,
			format,
			alphaMode: "premultiplied",
			colorSpace: options?.colorSpace ?? "display-p3",
			toneMapping: options?.toneMapping,
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		});

		this._context = ctx;
		return ctx;
	}

	/** Unconfigure and discard cached context. Used when switching HDR mode. */
	public unconfigureContext(): void {
		this._context?.unconfigure();
		this._context = null;
	}

	/** Update width/height from the fixed pixel size or the canvas bounding rect, and sync the backing store. */
	public updateSize(): void {
		const size = this.pixelSize
			? {
					width: this.pixelSize.width,
					height: this.pixelSize.height,
					pixelWidth: this.pixelSize.width,
					pixelHeight: this.pixelSize.height,
				}
			: this.measureLaidOutSize();
		if (!size) return;

		if (
			this.width === size.width &&
			this.height === size.height &&
			this.domElement.width === size.pixelWidth &&
			this.domElement.height === size.pixelHeight
		) {
			return;
		}

		this.width = size.width;
		this.height = size.height;

		this.domElement.width = size.pixelWidth;
		this.domElement.height = size.pixelHeight;

		this.emit("sizeChanged", { width: size.width, height: size.height });
	}

	/** Draw at this many device pixels from now on. */
	public setPixelSize(size: PixelSize): void {
		this.pixelSize = { ...size };
		this.updateSize();
	}

	public dispose(): void {
		if (this._disposed) return;
		this.offAll();
		this._disposed = true;
		this._context?.unconfigure();
		this._context = null;
	}

	/** CSS size from the page layout and the backing-store size it needs. */
	private measureLaidOutSize(): {
		width: number;
		height: number;
		pixelWidth: number;
		pixelHeight: number;
	} | null {
		// An OffscreenCanvas has no layout to measure.
		if (!("getBoundingClientRect" in this.domElement)) return null;
		const rect = this.domElement.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return null;

		// A backing store at CSS resolution would be upscaled, and blurred, by
		// the browser on high-density displays. One past the device's texture
		// limit would fail to draw at all, so a canvas that large drops
		// resolution instead.
		const ratio = Math.min(
			this.pixelRatio,
			this.maxPixelSize / Math.max(rect.width, rect.height),
		);
		return {
			width: rect.width,
			height: rect.height,
			pixelWidth: Math.round(rect.width * ratio),
			pixelHeight: Math.round(rect.height * ratio),
		};
	}
}

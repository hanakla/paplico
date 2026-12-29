import type { Artboard, RawRGBA, Viewport } from "../schema";
import { Emitter } from "../utils/emitter";
import { CanvasTarget, type RenderCanvas } from "./CanvasTarget";
import type { FrameRequest } from "./types";

/** World area a render output target shows, centered on (x, y) like an artboard. */
export type RenderOutputRegion = Pick<Artboard, "x" | "y" | "width" | "height">;

type RenderOutputTargetEventMap = {
	/**
	 * A frame was submitted to the canvas. Fires synchronously right after the
	 * submit, in the same task, so the canvas can still be read. Read an
	 * `OffscreenCanvas` with `transferToImageBitmap()`: `createImageBitmap()`
	 * on it returns the frame before.
	 */
	rendered: undefined;
};

/**
 * A canvas Paplico draws the document into for another app to compose, such
 * as the texture of a 3D surface. It shows a fixed world region at a fixed
 * pixel size over its own background color, with no artboard outlines, no tool
 * overlays, no editing dimming and no input. In-progress strokes show as they
 * do on the editor's canvases, while drafts stay out as they do in exports
 * unless asked for. The pixels are premultiplied by alpha.
 */
export class RenderOutputTarget extends Emitter<RenderOutputTargetEventMap> {
	public readonly id: string;
	/** Fill for the pixels nothing is drawn on: opaque, or alpha 0. */
	public readonly backgroundColor: RawRGBA;
	/** Whether 3D scenes not flagged `includeInExport` and custom elements
	 *  flagged `excludeFromExport` are drawn. */
	public readonly includeDrafts: boolean;

	readonly #target: CanvasTarget<RenderCanvas>;
	readonly #maxPixelSize: number;
	#region: RenderOutputRegion;

	/**
	 * @throws RangeError when the size is not whole pixels within the GPU's
	 * limit or does not fit the region's aspect ratio, or when the background
	 * is translucent. The canvas is left untouched then.
	 */
	public constructor(
		canvas: RenderCanvas,
		options: {
			region: RenderOutputRegion;
			width: number;
			height: number;
			backgroundColor: RawRGBA;
			includeDrafts: boolean;
		},
		maxPixelSize: number,
	) {
		super();

		// The frame clears both the store and the canvas texture to the
		// background and blends one over the other, which would double a
		// translucent background's alpha.
		const { a } = options.backgroundColor;
		if (a !== 0 && a !== 1) {
			throw new RangeError(
				`Render output background must be opaque or have alpha 0, got alpha ${a}`,
			);
		}
		const { region, width, height } = options;
		const viewport = viewportFor(region, width, height, maxPixelSize);
		this.#target = new CanvasTarget<RenderCanvas>(canvas, {
			pixelSize: { width, height },
			viewport,
		});
		this.#maxPixelSize = maxPixelSize;
		this.#region = { ...region };
		this.id = this.#target.id;
		this.backgroundColor = { ...options.backgroundColor };
		this.includeDrafts = options.includeDrafts;
	}

	/** The canvas target Paplico draws this output through. */
	public get target(): CanvasTarget<RenderCanvas> {
		return this.#target;
	}

	/** How this output's frames differ from an editor canvas's. */
	public get frameOptions(): Pick<
		FrameRequest,
		"clearColorOverride" | "excludeDrafts" | "isolatedElementId"
	> {
		const { r, g, b, a } = this.backgroundColor;
		return {
			// The canvas stores premultiplied pixels, so the clear color is too.
			clearColorOverride: { r: r * a, g: g * a, b: b * a, a },
			excludeDrafts: !this.includeDrafts,
			// The scene editor's dimming belongs to the editor's view.
			isolatedElementId: null,
		};
	}

	// lint-unused-exclude-public-api
	/**
	 * Show another region, draw at another pixel size, or both. What is left
	 * out stays as it is. Changing both in one call lets the aspect ratio
	 * change, which changing either alone would refuse.
	 *
	 * @throws RangeError when the result does not fit, as for the constructor.
	 * Nothing changes then.
	 */
	public setViewport(changes: {
		region?: RenderOutputRegion;
		width?: number;
		height?: number;
	}): void {
		const region = changes.region ?? this.#region;
		const width = changes.width ?? this.#target.canvas.width;
		const height = changes.height ?? this.#target.canvas.height;
		const viewport = viewportFor(region, width, height, this.#maxPixelSize);

		this.#target.setPixelSize({ width, height });
		this.#target.setViewport(viewport);
		this.#region = { ...region };
	}
}

/**
 * The viewport that maps `region` onto a canvas of `width` × `height` pixels.
 *
 * @throws RangeError when the size is not whole positive pixels within the
 * GPU's limit, or when no one zoom rounds both sides of the region to it.
 */
function viewportFor(
	region: RenderOutputRegion,
	width: number,
	height: number,
	maxPixelSize: number,
): Viewport {
	if (!Number.isInteger(width) || !Number.isInteger(height)) {
		throw new RangeError(
			`Render output size must be whole pixels, got ${width}×${height}`,
		);
	}
	if (width <= 0 || height <= 0) {
		throw new RangeError(
			`Render output size must be positive, got ${width}×${height}`,
		);
	}
	// Dropping resolution would break the pixel size the caller relies on.
	if (width > maxPixelSize || height > maxPixelSize) {
		throw new RangeError(
			`Render output size ${width}×${height} exceeds the GPU limit of ${maxPixelSize}`,
		);
	}
	if (!Number.isFinite(region.x) || !Number.isFinite(region.y)) {
		throw new RangeError(
			`Render output region must have a finite center, got (${region.x}, ${region.y})`,
		);
	}
	if (
		!Number.isFinite(region.width) ||
		!Number.isFinite(region.height) ||
		region.width <= 0 ||
		region.height <= 0
	) {
		throw new RangeError(
			`Render output region must have a finite positive size, got ${region.width}×${region.height}`,
		);
	}

	// A viewport has one zoom, so both axes have to scale alike. A region
	// whose sides are not whole at that zoom, such as one in millimeters, may
	// round each side to the nearest pixel like an export does.
	const minZoom = Math.max(
		(width - 0.5) / region.width,
		(height - 0.5) / region.height,
	);
	const maxZoom = Math.min(
		(width + 0.5) / region.width,
		(height + 0.5) / region.height,
	);
	// A side exactly half a pixel up rounds up, so the upper bound is open.
	if (minZoom >= maxZoom) {
		throw new RangeError(
			`Render output region ${region.width}×${region.height} and size ${width}×${height} differ in aspect ratio`,
		);
	}
	// The middle of the range keeps both sides inside it, and is the exact
	// zoom when the region's sides are whole at it.
	const zoom = (minZoom + maxZoom) / 2;

	return { x: region.x, y: region.y, zoom, rotation: 0 };
}

import {
	type DocumentResource,
	type ElementTransform,
	getTransform,
	isIdentityTransform,
	type Point,
	type Scene3DCamera,
	type Scene3DDef,
	type Scene3DElement,
} from "../../../schema";
import {
	applyTransformToPoint,
	inverseTransformPoint,
} from "../../../utils/geometry/space/coordinates";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BlitQuad } from "../00_gpu/RenderSurface";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import {
	buildScene3DElementView,
	computeScene3DTextureSize,
	SCENE3D_EDITOR_VIEW_ID,
	type Scene3DTextureCache,
	type Scene3DView,
} from "../01_caches/Scene3DTextureCache";
import type { TransformTable } from "../01_caches/TransformTable";
import {
	type BlitPipelines,
	blitQuad,
	blitTexture,
} from "../02_primitives/blit";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";

/**
 * Draw the picture of a 3D scene in the rect of `element`. While the picture
 * is being rendered, the last one is drawn, or nothing when there is none.
 *
 * Returns `true` while a picture is on its way.
 */
export function drawScene3D(
	blitPipelines: BlitPipelines,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	brushRenderer: BrushRenderer | null,
	sceneTextures: Scene3DTextureCache,
	transforms: TransformTable,
	scenes3d: Readonly<Record<string, Scene3DDef>> | undefined,
	rasterizationDpi: number | undefined,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	element: Scene3DElement,
	alphaMultiplier = 1,
): boolean {
	const def = scenes3d?.[element.sceneId];
	if (!def) return false;

	const isPending = sceneTextures.requestTexture(
		def,
		element,
		buildScene3DElementView(element, rasterizationDpi),
		resources,
	);
	const entry = sceneTextures.get(element.id);
	if (!entry) return isPending;

	brushRenderer?.ribbons.flush();
	const { x, y, width, height } = element;
	const bounds = {
		minX: x - width / 2,
		minY: y - height / 2,
		maxX: x + width / 2,
		maxY: y + height / 2,
		width,
		height,
	};
	const transform =
		transforms.getComposedTransform(element.id) ?? getTransform(element);
	if (isIdentityTransform(transform)) {
		blitTexture(
			blitPipelines,
			pass,
			arena,
			bindGroupCache,
			entry.texture,
			bounds,
			alphaMultiplier,
		);
	} else {
		blitQuad(
			blitPipelines,
			pass,
			arena,
			bindGroupCache,
			entry.texture,
			placeRect(bounds, transform),
			alphaMultiplier,
		);
	}
	return isPending;
}

/**
 * Draw the view of the scene editor: what `element` shows in its rect, seen
 * through `camera` and widened until it covers the canvas. Seen through the
 * element's own camera, the scene lands exactly on its picture in the rect.
 *
 * `canvasCorners` are the corners of the canvas in world space, and
 * `texelsPerWorldUnit` is the density that the canvas shows them at. A picture
 * is made for one position of the canvas, so the last one is drawn where it
 * was made for until the next one lands.
 *
 * Returns `true` while a picture is on its way.
 */
export function drawScene3DEditorView(
	blitPipelines: BlitPipelines,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	sceneTextures: Scene3DTextureCache,
	transforms: TransformTable,
	scenes3d: Readonly<Record<string, Scene3DDef>> | undefined,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	element: Scene3DElement,
	camera: Scene3DCamera,
	canvasCorners: readonly Point[],
	texelsPerWorldUnit: number,
): boolean {
	const def = scenes3d?.[element.sceneId];
	if (!def) return false;

	const isPending = sceneTextures.requestTexture(
		def,
		element,
		buildEditorView(
			element,
			camera,
			transforms.getComposedTransform(element.id) ?? getTransform(element),
			canvasCorners,
			texelsPerWorldUnit,
		),
		resources,
	);
	const entry = sceneTextures.get(SCENE3D_EDITOR_VIEW_ID);
	if (entry?.quad) {
		blitQuad(
			blitPipelines,
			pass,
			arena,
			bindGroupCache,
			entry.texture,
			entry.quad,
		);
	}
	return isPending;
}

// Helpers

interface RectEdges {
	readonly minX: number;
	readonly minY: number;
	readonly maxX: number;
	readonly maxY: number;
}

function buildEditorView(
	element: Scene3DElement,
	camera: Scene3DCamera,
	transform: ElementTransform,
	canvasCorners: readonly Point[],
	texelsPerWorldUnit: number,
): Scene3DView {
	// In the element's own space its rect is axis-aligned, so the box around
	// the canvas there is a window of the camera's view.
	const corners = isIdentityTransform(transform)
		? canvasCorners
		: canvasCorners.map(({ x, y }) => inverseTransformPoint(x, y, transform));
	const minX = Math.min(...corners.map(({ x }) => x));
	const maxX = Math.max(...corners.map(({ x }) => x));
	const minY = Math.min(...corners.map(({ y }) => y));
	const maxY = Math.max(...corners.map(({ y }) => y));
	const quad = placeRect({ minX, minY, maxX, maxY }, transform);
	const [topLeft, topRight, , bottomLeft] = quad;
	const size = computeScene3DTextureSize(
		Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y),
		Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y),
		texelsPerWorldUnit,
	);
	const halfWidth = element.width / 2;
	const halfHeight = element.height / 2;
	return {
		viewId: SCENE3D_EDITOR_VIEW_ID,
		camera,
		...size,
		rasterScale: size.width / (maxX - minX),
		window: {
			minX: (minX - element.x) / halfWidth,
			maxX: (maxX - element.x) / halfWidth,
			minY: (minY - element.y) / halfHeight,
			maxY: (maxY - element.y) / halfHeight,
			aspect: element.width / element.height,
		},
		quad,
	};
}

/** World corners of a rect in an element's space, in TL, TR, BR, BL order. */
function placeRect(
	{ minX, minY, maxX, maxY }: RectEdges,
	transform: ElementTransform,
): BlitQuad {
	if (isIdentityTransform(transform)) {
		return [
			{ x: minX, y: maxY },
			{ x: maxX, y: maxY },
			{ x: maxX, y: minY },
			{ x: minX, y: minY },
		];
	}
	return [
		applyTransformToPoint(minX, maxY, transform),
		applyTransformToPoint(maxX, maxY, transform),
		applyTransformToPoint(maxX, minY, transform),
		applyTransformToPoint(minX, minY, transform),
	];
}

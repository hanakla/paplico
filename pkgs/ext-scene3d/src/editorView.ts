import type { CustomElement, Viewport } from "@paplico/core/custom-element";
import {
	inverseTransformPoint,
	screenToWorld,
} from "@paplico/core/custom-element";
import type { ElementTransform } from "@paplico/core/schema";
import { parseScene3DElementData, type Scene3DViewArea } from "./scene3dData";
import type { Scene3DCamera, Scene3DElement } from "./schema";

/** Called with the area that a landed picture of an editor view shows. */
type LandedListener = (rect: Scene3DViewArea["rect"]) => void;

/** The open editor views of all `Paplico` instances, by the id of the view. */
const landedListeners = new Map<string, LandedListener>();

/** Follow the pictures of the editor view `viewId`. Returns how to stop. */
export function followEditorView(
	viewId: string,
	onLanded: LandedListener,
): () => void {
	landedListeners.set(viewId, onLanded);
	return () => landedListeners.delete(viewId);
}

/** Returns whether `element` is an editor view. */
export function notifyEditorViewLanded(element: CustomElement): boolean {
	const area = parseScene3DElementData(element.data)?.view;
	if (!area) return false;
	landedListeners.get(element.id)?.(area.rect);
	return true;
}

/**
 * What the scene editor shows: what `element` shows in its rect, seen through
 * `camera` and widened until it covers the canvas. Seen through the element's
 * own camera, the scene lands exactly on its picture in the rect.
 *
 * A picture is made for one area. `shownRect` is the area of the picture that
 * is on screen, so that it stays where it belongs until the next one lands.
 */
export function buildEditorView(
	viewId: string,
	element: Scene3DElement,
	camera: Scene3DCamera,
	transform: ElementTransform,
	canvas: { viewport: Viewport; canvasWidth: number; canvasHeight: number },
	shownRect: Scene3DViewArea["rect"] | null,
): Scene3DElement {
	const view = computeViewArea(element, transform, canvas);
	const { filters: _filters, mask: _mask, ...base } = element;
	return {
		...base,
		...(shownRect ?? view.rect),
		id: viewId,
		opacity: 1,
		blendMode: "normal",
		transform,
		data: { ...element.data, camera, view },
	};
}

// Helpers

/** The box around the canvas in the element's own space, where its rect is
 *  axis-aligned and the box is a window of the camera's view. */
function computeViewArea(
	element: Scene3DElement,
	transform: ElementTransform,
	{
		viewport,
		canvasWidth,
		canvasHeight,
	}: { viewport: Viewport; canvasWidth: number; canvasHeight: number },
): Scene3DViewArea {
	const corners = [
		[0, 0],
		[canvasWidth, 0],
		[canvasWidth, canvasHeight],
		[0, canvasHeight],
	].map(([screenX, screenY]) => {
		const { x, y } = screenToWorld(
			screenX,
			screenY,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		return inverseTransformPoint(x, y, transform);
	});
	const minX = Math.min(...corners.map(({ x }) => x));
	const maxX = Math.max(...corners.map(({ x }) => x));
	const minY = Math.min(...corners.map(({ y }) => y));
	const maxY = Math.max(...corners.map(({ y }) => y));
	const halfWidth = element.width / 2;
	const halfHeight = element.height / 2;
	return {
		window: {
			minX: (minX - element.x) / halfWidth,
			maxX: (maxX - element.x) / halfWidth,
			minY: (minY - element.y) / halfHeight,
			maxY: (maxY - element.y) / halfHeight,
			aspect: element.width / element.height,
		},
		rect: {
			x: (minX + maxX) / 2,
			y: (minY + maxY) / 2,
			width: maxX - minX,
			height: maxY - minY,
		},
	};
}

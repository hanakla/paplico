import type { Paplico } from "@paplico/core";
import { PNGExporter } from "@paplico/core/export";
import type { AnyArtObject } from "@paplico/core/schema";
import { calculateElementBounds } from "@paplico/core/utils";
import { snapshot } from "valtio";

const THUMBNAIL_MAX_LONG_EDGE = 512;

/**
 * Compute scale factor so the longest edge equals maxLongEdge.
 */
export function computeThumbnailScale(
	width: number,
	height: number,
	maxLongEdge: number = THUMBNAIL_MAX_LONG_EDGE,
): number {
	const longEdge = Math.max(width, height);
	if (longEdge <= 0) return 1;
	return maxLongEdge / longEdge;
}

/**
 * Resolution to rasterize filters at for a thumbnail drawn at `scale`: the
 * thumbnail's own pixel density, never above the document's. An export
 * rasterizes filters at the document's resolution whatever its output size,
 * which for a 300 dpi document allocates gigabytes of intermediate textures
 * to draw a 512 px image.
 */
export function computeThumbnailRasterizationDpi(
	documentDpi: number | undefined,
	scale: number,
): number {
	return Math.min(documentDpi ?? 72, 72 * scale);
}

/**
 * Compute combined bounding box of all elements in world space.
 * Returns null if no elements exist.
 */
export function computeAllElementsBounds(
	objects: Record<string, AnyArtObject>,
): { centerX: number; centerY: number; width: number; height: number } | null {
	const entries = Object.values(objects);
	if (entries.length === 0) return null;

	const elementsMap = new Map(Object.entries(objects));
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const el of entries) {
		const b = calculateElementBounds(el, elementsMap);
		if (b.minX < minX) minX = b.minX;
		if (b.minY < minY) minY = b.minY;
		if (b.maxX > maxX) maxX = b.maxX;
		if (b.maxY > maxY) maxY = b.maxY;
	}

	if (!Number.isFinite(minX)) return null;

	const width = maxX - minX;
	const height = maxY - minY;
	if (width <= 0 || height <= 0) return null;

	return {
		centerX: (minX + maxX) / 2,
		centerY: (minY + maxY) / 2,
		width,
		height,
	};
}

/**
 * Generate a thumbnail for the current document.
 * Uses the first artboard if available, otherwise renders all elements.
 */
export async function generateDocumentThumbnail(
	paplico: Paplico,
): Promise<Blob | null> {
	const doc = paplico.getDocumentSnapshot
		? paplico.getDocumentSnapshot()
		: snapshot(paplico.uiState).document;

	try {
		// Try first artboard
		if (doc.artboards.length > 0) {
			const artboard = doc.artboards[0];
			const scale = computeThumbnailScale(artboard.width, artboard.height);
			const result = await paplico.exportArtboard(
				new PNGExporter({
					scale,
					backgroundColor: { r: 0.95, g: 0.95, b: 0.95, a: 1 },
				}),
				artboard.id,
				{
					rasterizationDpi: computeThumbnailRasterizationDpi(
						doc.rasterizationDpi,
						scale,
					),
				},
			);
			return result?.blob ?? null;
		}

		// Fallback: render all elements
		const elementIds = Object.keys(doc.objects);
		if (elementIds.length === 0) return null;

		const bounds = computeAllElementsBounds(
			doc.objects as Record<string, AnyArtObject>,
		);
		if (!bounds) return null;

		const scale = computeThumbnailScale(bounds.width, bounds.height);
		const result = await paplico.renderElementsToPNG(
			elementIds,
			{
				...doc,
				rasterizationDpi: computeThumbnailRasterizationDpi(
					doc.rasterizationDpi,
					scale,
				),
			} as any,
			{
				scale,
				backgroundColor: { r: 0.95, g: 0.95, b: 0.95, a: 1 },
			},
		);
		return result?.blob ?? null;
	} catch (e) {
		console.warn("[generateDocumentThumbnail] Failed:", e);
		return null;
	}
}

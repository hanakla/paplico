import {
	type AnyArtObject,
	type CubicBezierSegment,
	getContainerChildIds,
	type LineCap,
	type LineJoin,
	type StrokeAlign,
	type StrokeWidthPoint,
} from "../schema";
import { floatBits, hashSegments } from "../utils/geometry/measure/segmentHash";

/**
 * Compute a geometry hash that includes segment coordinates AND stroke
 * parameters that affect tessellation output (width, cap, join, dash, etc.).
 */
export function hashStrokeGeometry(
	segments: CubicBezierSegment[],
	strokeWidth: number,
	sizeByPressure: number,
	lineCap: LineCap,
	lineJoin: LineJoin,
	miterLimit: number,
	dashArray?: readonly number[],
	dashOffset?: number,
	strokeWidths?: StrokeWidthPoint[],
	strokeErasure?: StrokeWidthPoint[],
	distanceStart?: number,
	distanceEnd?: number,
	zoomBucket?: number,
	strokeAlign?: StrokeAlign,
): number {
	let h = hashSegments(segments);
	h = (h * 31 + floatBits(strokeWidth)) | 0;
	h = (h * 31 + floatBits(sizeByPressure)) | 0;
	h = (h * 31 + (lineCap === "round" ? 1 : lineCap === "square" ? 2 : 0)) | 0;
	h = (h * 31 + (lineJoin === "round" ? 1 : lineJoin === "bevel" ? 2 : 0)) | 0;
	h = (h * 31 + floatBits(miterLimit)) | 0;
	if (dashArray) {
		h = (h * 31 + dashArray.length) | 0;
		for (let i = 0; i < dashArray.length; i++) {
			h = (h * 31 + floatBits(dashArray[i])) | 0;
		}
		h = (h * 31 + floatBits(dashOffset ?? 0)) | 0;
	}
	h = hashSideProfile(h, strokeWidths);
	h = hashSideProfile(h, strokeErasure);
	h = (h * 31 + floatBits(distanceStart ?? 0)) | 0;
	h = (h * 31 + floatBits(distanceEnd ?? 0)) | 0;
	// Round join/cap subdivision follows the device-space error budget, so
	// cached geometry must be split per zoom bucket or zooming in would keep
	// serving the coarser tessellation.
	h = (h * 31 + (zoomBucket ?? 0)) | 0;
	// An absent align and an explicit "center" must collide: the UI writes the
	// explicit value, and splitting them would throw away every cached outline
	// the moment the panel is touched.
	h =
		(h * 31 +
			(strokeAlign === "outside" ? 1 : strokeAlign === "inside" ? 2 : 0)) |
		0;
	return h;
}

/** Mixes a per-side profile into `h`; absent and present profiles never collide. */
export function hashSideProfile(
	h: number,
	profile?: StrokeWidthPoint[],
): number {
	if (!profile) return (h * 31) | 0;
	let hash = (h * 31 + profile.length) | 0;
	for (const { t, side1, side2 } of profile) {
		hash = (hash * 31 + floatBits(t)) | 0;
		hash = (hash * 31 + floatBits(side1)) | 0;
		hash = (hash * 31 + floatBits(side2)) | 0;
	}
	return hash;
}

/**
 * Expand a set of top-level target element IDs into the full set of IDs in
 * their render subtrees: what `getContainerChildIds` lists, object-mask sources, group/text clip paths, and a text's axis-bound path.
 *
 * References to objects that do not exist are skipped.
 */
export function expandRenderFilter(
	topLevel: ReadonlySet<string>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Set<string> {
	const result = new Set<string>();
	const stack: string[] = [...topLevel];
	for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
		if (result.has(id)) continue;
		const el = elementsMap.get(id);
		if (!el) continue;
		result.add(id);

		for (const childId of getContainerChildIds(el) ?? []) stack.push(childId);

		// Object-mask sources (any element type carries ArtObject.mask).
		if (el.mask) for (const mid of el.mask.elementIds) stack.push(mid);

		// The clip path of a text and its axis path are no children, and that of a
		// group may be missing among them.
		if (el.type === "group" && el.clipPathId) stack.push(el.clipPathId);
		if (el.type === "text") {
			if (el.clipPathId) stack.push(el.clipPathId);
			if (el.axisBinding) stack.push(el.axisBinding.pathObjectId);
		}
	}
	return result;
}

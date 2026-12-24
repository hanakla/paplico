import type { AnyArtObject, Group } from "../schema";
import { localAppearances } from "./appearancePresets";

/**
 * Keeps the clip path stroke element of each clip group, so whatever is keyed
 * by the stroke object survives calls that leave the group and its clip path
 * alone.
 */
export class ClipPathStrokeCache {
	private readonly strokesByGroup = new WeakMap<
		Group,
		{ clipPath: AnyArtObject; stroke: AnyArtObject | null }
	>();
	private readonly groupsByStroke = new WeakMap<AnyArtObject, Group>();

	/** {@link buildClipPathStrokeElement}, kept per group and clip path object. */
	public getStrokeElement(
		element: AnyArtObject,
		getObject: (id: string) => AnyArtObject | undefined,
	): AnyArtObject | null {
		if (element.type !== "group" || element.clipPathId == null) return null;
		const clipPath = getObject(element.clipPathId);
		if (!clipPath) return null;
		let cached = this.strokesByGroup.get(element);
		if (cached?.clipPath !== clipPath) {
			cached = {
				clipPath,
				stroke: buildClipPathStrokeElement(element, getObject),
			};
			this.strokesByGroup.set(element, cached);
			if (cached.stroke) this.groupsByStroke.set(cached.stroke, element);
		}
		return cached.stroke;
	}

	/**
	 * The clip group `element` is drawn over when it is a clip path stroke this
	 * cache returned. The stroke sits in the group's space, so its bounds take
	 * the group's transform.
	 */
	public getClipGroupOfStroke(element: AnyArtObject): Group | undefined {
		return this.groupsByStroke.get(element);
	}
}

export function getClipPathStrokeId(clipPathId: string): string {
	return `${clipPathId}:clip-path-stroke`;
}

/**
 * The element the stroke of `element`'s clip path is drawn as, or null when
 * `element` is no clip group or its clip path has no stroke. The clip path
 * gives only its outline to the clip, so its stroke is drawn as an element of
 * its own right over the group, where the clip does not cut it. It is the clip
 * path without its fills, with the group's opacity and visibility folded in.
 * The fill stays undrawn: the clipped content covers the clip shape. It takes
 * an id of its own, so whatever is keyed by the clip path's id never mistakes
 * it for the clip path.
 */
export function buildClipPathStrokeElement(
	element: AnyArtObject,
	getObject: (id: string) => AnyArtObject | undefined,
): AnyArtObject | null {
	if (element.type !== "group" || element.clipPathId == null) return null;
	const clipPath = getObject(element.clipPathId);
	if (!clipPath) return null;
	const filters = localAppearances(clipPath.filters);
	if (!filters.some((f) => f.processor === "stroke")) return null;
	return {
		...clipPath,
		id: getClipPathStrokeId(clipPath.id),
		filters: filters.filter((f) => f.processor !== "fill"),
		opacity: (clipPath.opacity ?? 1) * (element.opacity ?? 1),
		visible: element.visible !== false && clipPath.visible !== false,
	};
}

import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import {
	type AnyArtObject,
	type CubicBezierSegment,
	type Group,
	getTransform,
	isCompoundPath,
	isGroup,
	isPath,
	isText,
	type Path,
} from "../../../schema";
import {
	collectCompoundSources,
	createCompoundPathFingerprint,
} from "../../../utils/geometry/generate/compoundBake";
import {
	collectGroupSegments,
	type TextGlyphPathsResolver,
} from "../pipeline/GroupAppearanceCollector";

/**
 * Caches combined path segments for groups with fill/stroke appearances.
 * Self-validating via JSON fingerprint of child paths' geometry and transforms.
 */
export class GroupPathCache {
	private cache = new Map<
		string,
		{ fingerprint: string; segments: CubicBezierSegment[] }
	>();
	private segmentStamps = new WeakMap<readonly CubicBezierSegment[], number>();
	private nextSegmentStamp = 1;

	public resolve(
		group: Group,
		elementsMap: Map<string, AnyArtObject>,
		compoundPathCache: CompoundPathCache,
		getTextGlyphPaths?: TextGlyphPathsResolver,
	): CubicBezierSegment[] {
		let resolvedTextGlyphs:
			| Map<string, readonly Pick<Path, "segments">[] | null>
			| undefined;
		const resolveGlyphs: TextGlyphPathsResolver | undefined = getTextGlyphPaths
			? (text) => {
					if (resolvedTextGlyphs?.has(text.id)) {
						return resolvedTextGlyphs.get(text.id) ?? null;
					}
					const paths = getTextGlyphPaths(text);
					resolvedTextGlyphs ??= new Map();
					resolvedTextGlyphs.set(text.id, paths);
					return paths;
				}
			: undefined;

		const fingerprint = createGroupFingerprint(
			group,
			elementsMap,
			resolveGlyphs,
			(segments) => this.stampSegments(segments),
		);
		const cached = this.cache.get(group.id);
		if (cached?.fingerprint === fingerprint) {
			return cached.segments;
		}

		const segments = collectGroupSegments(
			group,
			elementsMap,
			compoundPathCache,
			resolveGlyphs,
		);
		this.cache.set(group.id, { fingerprint, segments });
		return segments;
	}

	public clear(): void {
		this.cache.clear();
	}

	public size(): number {
		return this.cache.size;
	}

	public deleteMany(ids: readonly string[]): void {
		for (const id of ids) this.cache.delete(id);
	}

	public keys(): MapIterator<string> {
		return this.cache.keys();
	}

	private stampSegments(segments: readonly CubicBezierSegment[]): number {
		let stamp = this.segmentStamps.get(segments);
		if (stamp === undefined) {
			stamp = this.nextSegmentStamp++;
			this.segmentStamps.set(segments, stamp);
		}
		return stamp;
	}
}

function createGroupFingerprint(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	getTextGlyphPaths: TextGlyphPathsResolver | undefined,
	stampSegments: (segments: readonly CubicBezierSegment[]) => number,
): string {
	return JSON.stringify({
		id: group.id,
		children: buildChildFingerprints(
			group,
			elementsMap,
			getTextGlyphPaths,
			stampSegments,
		),
	});
}

function buildChildFingerprints(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	getTextGlyphPaths: TextGlyphPathsResolver | undefined,
	stampSegments: (segments: readonly CubicBezierSegment[]) => number,
): unknown[] {
	return group.childIds.map((childId) => {
		const child = elementsMap.get(childId);
		if (!child) return { id: childId, missing: true };

		if (isPath(child)) {
			return {
				id: child.id,
				type: "path",
				visible: child.visible,
				segments: child.segments,
				transform: getTransform(child),
			};
		}

		if (isCompoundPath(child)) {
			const { pathMap } = collectCompoundSources(
				child,
				(id) => elementsMap.get(id),
				(path) => path,
			);
			return {
				id: child.id,
				type: "compound-path",
				visible: child.visible,
				sources: createCompoundPathFingerprint(child, pathMap),
				transform: getTransform(child),
			};
		}

		if (isText(child)) {
			if (child.visible === false) {
				return { id: child.id, type: "text", visible: false };
			}
			const glyphPaths = getTextGlyphPaths?.(child) ?? null;
			return {
				id: child.id,
				type: "text",
				visible: child.visible,
				transform: getTransform(child),
				glyphs: glyphPaths
					? glyphPaths.map((g) => [
							stampSegments(g.segments),
							g.segments.length,
						])
					: null,
			};
		}

		if (isGroup(child)) {
			return {
				id: child.id,
				type: "group",
				visible: child.visible,
				clipPathId: child.clipPathId,
				transform: getTransform(child),
				children: buildChildFingerprints(
					child,
					elementsMap,
					getTextGlyphPaths,
					stampSegments,
				),
			};
		}

		// ImageObject, Blend, Repeat, Mesh, Scene3DElement — not contributing to path cache
		return { id: child.id, type: child.type, skipped: true };
	});
}

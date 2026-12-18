import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	collectGroupSegments,
	createGroupContentFingerprint,
	type ResolvedGroupPathUnion,
	resolveGroupPathUnion,
	type TextGlyphPathsResolver,
} from "../../../document/elementGeometry/groupGeometry";
import type {
	AnyArtObject,
	CubicBezierSegment,
	Group,
	Path,
} from "../../../schema";

export class GroupPathCache {
	private cache = new Map<
		string,
		{ fingerprint: string; segments: CubicBezierSegment[] }
	>();
	private pathUnionCache = new Map<
		string,
		{ fingerprint: string; result: ResolvedGroupPathUnion | null }
	>();
	private segmentStamps = new WeakMap<readonly CubicBezierSegment[], number>();
	private nextSegmentStamp = 1;

	public resolve(
		group: Group,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		compoundPathCache: CompoundPathCache,
		getTextGlyphPaths?: TextGlyphPathsResolver,
		filterRenderer?: FilterCapabilityLookup,
	): CubicBezierSegment[] {
		const resolveGlyphs = this.memoizeGlyphResolver(getTextGlyphPaths);
		const fingerprint = createGroupContentFingerprint(
			group,
			elementsMap,
			resolveGlyphs,
			(segments) => this.stampSegments(segments),
		);
		const key = filterRenderer ? `${group.id}:filtered` : group.id;
		const cached = this.cache.get(key);
		if (cached?.fingerprint === fingerprint) {
			return cached.segments;
		}

		const segments = collectGroupSegments(
			group,
			elementsMap,
			compoundPathCache,
			resolveGlyphs,
			filterRenderer,
		);
		this.cache.set(key, { fingerprint, segments });
		return segments;
	}

	public resolvePathUnion(
		group: Group,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		compoundPathCache: CompoundPathCache,
		filterRenderer: FilterCapabilityLookup,
		getTextGlyphPaths?: TextGlyphPathsResolver,
	): ResolvedGroupPathUnion | null {
		const resolveGlyphs = this.memoizeGlyphResolver(getTextGlyphPaths);
		const contentFingerprint = createGroupContentFingerprint(
			group,
			elementsMap,
			resolveGlyphs,
			(segments) => this.stampSegments(segments),
		);
		const fingerprint = `${contentFingerprint}|${JSON.stringify(group.filters ?? null)}`;
		const cached = this.pathUnionCache.get(group.id);
		if (cached?.fingerprint === fingerprint) {
			return cached.result;
		}

		const result = resolveGroupPathUnion(
			group,
			elementsMap,
			compoundPathCache,
			filterRenderer,
			resolveGlyphs,
		);
		this.pathUnionCache.set(group.id, { fingerprint, result });
		return result;
	}

	public clear(): void {
		this.cache.clear();
		this.pathUnionCache.clear();
	}

	public size(): number {
		return this.cache.size;
	}

	public deleteMany(ids: readonly string[]): void {
		for (const id of ids) {
			this.cache.delete(id);
			this.cache.delete(`${id}:filtered`);
			this.pathUnionCache.delete(id);
		}
	}

	public keys(): MapIterator<string> {
		return this.cache.keys();
	}

	private memoizeGlyphResolver(
		getTextGlyphPaths?: TextGlyphPathsResolver,
	): TextGlyphPathsResolver | undefined {
		if (!getTextGlyphPaths) return undefined;
		let resolvedTextGlyphs:
			| Map<string, readonly Pick<Path, "segments">[] | null>
			| undefined;
		return (text) => {
			if (resolvedTextGlyphs?.has(text.id)) {
				return resolvedTextGlyphs.get(text.id) ?? null;
			}
			const paths = getTextGlyphPaths(text);
			resolvedTextGlyphs ??= new Map();
			resolvedTextGlyphs.set(text.id, paths);
			return paths;
		};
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

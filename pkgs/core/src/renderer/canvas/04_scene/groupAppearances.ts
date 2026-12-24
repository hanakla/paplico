import { localAppearances } from "../../../document/appearancePresets";
import {
	type FilterCapabilityLookup,
	isGeometryFilter,
} from "../../../document/elementGeometry/filterCapabilities";
import {
	collectGroupSegments,
	createGroupContentFingerprint,
	hasGroupPathUnion,
	resolveGroupPathUnion,
	type TextGlyphPathsResolver,
} from "../../../document/elementGeometry/groupGeometry";
import { createIdentityTransform } from "../../../document/factory";
import {
	type AnyArtObject,
	type CubicBezierSegment,
	type Filter,
	type Group,
	hasGroupAppearances,
	isFilterEnabled,
	type Path,
} from "../../../schema";
import {
	buildGroupContentKey,
	buildGroupPathUnionKey,
	scopedKey,
} from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import { resolveObjectRevision } from "../01_caches/objectRevisions";

/** A fill or stroke of a group, as a path in the local space of the group. */
export interface GroupAppearancePath {
	readonly appearance: Filter;
	readonly path: Path;
}

/** A group's own fills and strokes, beneath and over its children. */
export interface GroupAppearancePaths {
	readonly before: readonly GroupAppearancePath[];
	readonly after: readonly GroupAppearancePath[];
}

const NO_APPEARANCES: GroupAppearancePaths = { before: [], after: [] };

/** Whether the group paints something besides its children. */
export function paintsGroupShape(group: Group): boolean {
	return hasGroupAppearances(group) || hasGroupPathUnion(group);
}

/**
 * Build the fills and strokes that a group paints on the outline of its
 * children. With a `path-union` filter the outline is the combined shape,
 * which takes the paint of a child when the group has none.
 */
export function resolveGroupAppearancePaths(
	group: Group,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	docCaches: DocumentCaches,
	filterCapabilities: FilterCapabilityLookup,
	getTextGlyphPaths: TextGlyphPathsResolver | undefined,
	inheritedPreFilters: readonly Filter[] = [],
): GroupAppearancePaths {
	if (!paintsGroupShape(group)) return NO_APPEARANCES;

	const contentFingerprint = createGroupContentFingerprint(
		group,
		elementsMap,
		getTextGlyphPaths,
		resolveObjectRevision,
	);
	const ownFilters = localAppearances(group.filters);
	const { before, after } = splitAroundContent(ownFilters);

	if (hasGroupPathUnion(group)) {
		const union = docCaches.groupPathUnionMemo.getOrCompute(
			buildGroupPathUnionKey(group.id),
			`${contentFingerprint}|${JSON.stringify(group.filters ?? null)}`,
			() =>
				resolveGroupPathUnion(
					group,
					elementsMap,
					docCaches.compoundPaths,
					filterCapabilities,
					getTextGlyphPaths,
				),
		);
		if (!union) return NO_APPEARANCES;
		const preFilters = [...union.afterPreFilters, ...inheritedPreFilters];
		const createPaths = (appearances: readonly Filter[]) =>
			createAppearancePaths(
				group,
				appearances,
				union.segments,
				preFilters,
				filterCapabilities,
			);
		return union.usesGroupOwnAppearances
			? { before: createPaths(before), after: createPaths(after) }
			: { before: [], after: createPaths(union.paintAppearances) };
	}

	const segments = docCaches.groupPathMemo.getOrCompute(
		buildGroupContentKey(group.id, true),
		contentFingerprint,
		() =>
			collectGroupSegments(
				group,
				elementsMap,
				docCaches.compoundPaths,
				getTextGlyphPaths,
				filterCapabilities,
			),
	);
	const preFilters = [
		...ownFilters.filter((filter) =>
			isGeometryFilter(filter, filterCapabilities),
		),
		...inheritedPreFilters,
	];
	return {
		before: createAppearancePaths(
			group,
			before,
			segments,
			preFilters,
			filterCapabilities,
		),
		after: createAppearancePaths(
			group,
			after,
			segments,
			preFilters,
			filterCapabilities,
		),
	};
}

function createAppearancePaths(
	group: Group,
	appearances: readonly Filter[],
	segments: CubicBezierSegment[],
	preFilters: readonly Filter[],
	filterCapabilities: FilterCapabilityLookup,
): GroupAppearancePath[] {
	if (segments.length === 0) return [];
	return appearances.map((appearance) => {
		// They move up to the path, as `isolateAppearance` moves them.
		const [geometrySubFilters, otherSubFilters] = partitionGeometryFilters(
			appearance.subFilters ?? [],
			filterCapabilities,
		);
		return {
			appearance,
			path: {
				type: "path",
				id: scopedKey(group.id, "group-appearance", appearance.uid),
				opacity: 1,
				blendMode: "normal",
				segments,
				filters: [
					...preFilters,
					...geometrySubFilters,
					{ ...appearance, opacity: 1, subFilters: otherSubFilters },
				],
				transform: createIdentityTransform(),
			},
		};
	});
}

function partitionGeometryFilters(
	filters: readonly Filter[],
	filterCapabilities: FilterCapabilityLookup,
): [geometry: Filter[], others: Filter[]] {
	const geometry: Filter[] = [];
	const others: Filter[] = [];
	for (const filter of filters) {
		(isGeometryFilter(filter, filterCapabilities) ? geometry : others).push(
			filter,
		);
	}
	return [geometry, others];
}

/** Fills and strokes before and after the entry that stands for the children.
 *  Without that entry the children are drawn first. */
function splitAroundContent(filters: readonly Filter[]): {
	before: Filter[];
	after: Filter[];
} {
	const contentIndex = filters.findIndex(
		(filter) => filter.processor === "content" && isFilterEnabled(filter),
	);
	const isPaint = (filter: Filter) =>
		(filter.processor === "fill" || filter.processor === "stroke") &&
		isFilterEnabled(filter);
	return {
		before: filters.slice(0, Math.max(contentIndex, 0)).filter(isPaint),
		after: filters.slice(contentIndex + 1).filter(isPaint),
	};
}

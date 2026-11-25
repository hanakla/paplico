import type { CubicBezierSegment, Document, Path } from "../../schema";
import { measureSegmentsLength } from "../../utils/geometry/primitives/strokeRange";
import type { Migration } from "./index";

/**
 * The fields a path cut out of a stroke stored before distanceStart and
 * distanceEnd: where it began and ended on that stroke, as ratios of the
 * stroke's length. Absent values meant 0 and 1.
 */
export interface LegacyPathRange {
	pathStart?: number;
	pathEnd?: number;
}

/** Keys of LegacyPathRange, for storage that holds a path field by field. */
export const LEGACY_PATH_RANGE_KEYS = ["pathStart", "pathEnd"] as const;

/**
 * Turn the ratio range of every cut path into distanceStart and distanceEnd.
 */
export const migPathDistanceRange: Migration = {
	version: 20261125,
	migrate(doc: Document): void {
		for (const element of Object.values(doc.objects)) {
			if (element?.type !== "path") continue;
			const path: Path & LegacyPathRange = element;
			if (path.pathStart === undefined && path.pathEnd === undefined) continue;

			Object.assign(path, distanceRangeFromLegacy(path.segments, path));
			delete path.pathStart;
			delete path.pathEnd;
		}
	},
};

/**
 * The distanceStart and distanceEnd a ratio range stands for on a path of
 * `segments`.
 *
 * The ratios only say which share of the stroke the path covers, so the
 * stroke's length is taken from the path as it is now: its own length
 * divided by that share. A range that covers no share gives no length to
 * work from, and the path becomes a whole stroke.
 */
export function distanceRangeFromLegacy(
	segments: readonly CubicBezierSegment[],
	range: LegacyPathRange,
): Pick<Path, "distanceStart" | "distanceEnd"> {
	const start = Math.max(range.pathStart ?? 0, 0);
	const end = Math.min(range.pathEnd ?? 1, 1);
	// Written this way round so a ratio that is not a number is rejected too.
	if (!(end > start)) return {};

	const strokeLength = measureSegmentsLength(segments) / (end - start);
	return {
		...(start > 0 && { distanceStart: start * strokeLength }),
		...(end < 1 && { distanceEnd: (1 - end) * strokeLength }),
	};
}

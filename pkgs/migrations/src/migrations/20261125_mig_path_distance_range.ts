import {
	distanceRangeFromLegacy,
	type LegacyPathRange,
} from "@paplico/core/io";
import type { Document, Path } from "@paplico/core/schema";
import type { Migration } from "../migrations";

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

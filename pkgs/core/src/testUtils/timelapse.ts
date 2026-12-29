import { decodeTimelapseBlock } from "../io/papf/reader";
import { TimelapseIndexBuilder } from "../timelapse/timelapseIndex";
import type {
	TimelapseData,
	TimelapseEntry,
	TimelapseIndex,
} from "../timelapse/types";

/** Every entry of a recording, with its packed blocks expanded. */
export async function expandTimelapseEntries(
	timelapse: TimelapseData,
): Promise<TimelapseEntry[]> {
	const packed = await Promise.all(
		(timelapse.packedBlocks ?? []).map(decodeTimelapseBlock),
	);
	return [...packed.flat(), ...timelapse.entries];
}

/** Builds the index of a whole recording in one pass. */
export function buildTimelapseIndex(
	entries: readonly TimelapseEntry[],
): TimelapseIndex {
	const builder = new TimelapseIndexBuilder();
	const rects = entries.map((entry) => builder.step(entry.u));
	builder.destroy();
	return { rects };
}

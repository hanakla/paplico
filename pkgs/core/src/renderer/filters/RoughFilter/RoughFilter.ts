/**
 * Rough Pre-Filter Processor
 * Deforms path geometry before rendering into an irregular, hand-torn outline.
 *
 * Algorithm:
 * 1. Sample the path at evenly spaced arc-length positions
 * 2. Offset each sample along its normal by a seeded random amount within ±size
 * 3. Connect offset points with straight line segments
 * 4. Optionally round corners with circular arcs (roundCorners > 0)
 */

import type { Appearance, CubicBezierSegment } from "../../../schema";
import {
	buildRoundedPolyline,
	buildStraightPolyline,
} from "../../../utils/geometry/generate/polylineRounding";
import {
	buildArcLengthTable,
	type SampledPoint,
	samplePathAtArcLength,
} from "../../../utils/geometry/measure/arcLength";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import { mulberry32 } from "../../../utils/math";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { p } from "../shared/filterParams";

export const roughFilter = defineFilter({
	abi: 1,
	id: "rough",
	params: {
		/** Maximum displacement perpendicular to the path */
		size: p.number({ default: 5, space: "world" }),
		/** Displaced points on each sub-path */
		detail: p.number({ default: 10, min: 1 }),
		/** 0 = sharp corners, 1 = fully rounded */
		roundCorners: p.number({ default: 0, missing: 0, max: 1, slider: [0, 1] }),
		seed: p.seed({ default: 0, missing: 0 }),
	},
	getExpansionWorldMargin: ({ size }) => Math.abs(size),
	setup: () => ({
		preProcess(segments, params) {
			const random = mulberry32(params.seed);
			const result: CubicBezierSegment[] = [];
			for (const sub of splitIntoSubPaths(segments)) {
				const processed = applyRoughFilter(sub, params, random);
				if (processed.length === 0) continue;
				result.push({ ...processed[0], isMoved: true });
				for (let i = 1; i < processed.length; i++) {
					result.push(processed[i]);
				}
			}
			return result;
		},
	}),
});

export type RoughParams = InferFilterParams<typeof roughFilter>;
export interface RoughFilter extends Appearance<RoughParams> {
	processor: "rough";
}

function applyRoughFilter(
	segments: CubicBezierSegment[],
	{ size, detail, roundCorners = 0 }: RoughParams,
	random: () => number,
): CubicBezierSegment[] {
	if (segments.length === 0) return segments;

	const closed = segments.at(-1)?.isClosed === true;
	const arcLengthTable = buildArcLengthTable(segments);
	const totalLength = arcLengthTable.at(-1)?.cumulativeLength ?? 0;
	if (totalLength < 0.001) return segments;

	// Open paths keep both anchors on the path and displace `detail` points
	// between them; closed paths displace `detail` points around the loop.
	const pointCount = Math.max(1, Math.round(detail));
	const tValues = closed
		? Array.from({ length: pointCount }, (_, i) => i / pointCount)
		: Array.from({ length: pointCount + 2 }, (_, i) => i / (pointCount + 1));

	const points: SampledPoint[] = [];
	for (const [index, t] of tValues.entries()) {
		const sample = samplePathAtArcLength(
			segments,
			arcLengthTable,
			t * totalLength,
			totalLength,
		);
		if (!sample) continue;

		const isAnchor = !closed && (index === 0 || index === tValues.length - 1);
		if (isAnchor) {
			points.push(sample);
			continue;
		}

		const offset = (random() * 2 - 1) * size;
		points.push({
			...sample,
			x: sample.x + sample.normalX * offset,
			y: sample.y + sample.normalY * offset,
		});
	}

	if (points.length < 2) return segments;

	if (roundCorners > 0 && points.length >= 3) {
		return buildRoundedPolyline(points, roundCorners, closed);
	}
	return buildStraightPolyline(points, closed);
}

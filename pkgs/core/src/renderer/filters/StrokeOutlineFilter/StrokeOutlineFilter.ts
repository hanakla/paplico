/**
 * Stroke Outline Pre-Filter Processor
 * Replaces a geometric stroke with a fill of the band it paints, so the
 * geometry filters after it act on the band's outline instead of the
 * centerline. Anything it cannot outline passes through unchanged.
 */

import {
	isOutlinableStroke,
	outlineGeometricStroke,
	resolveGeometricStrokeShape,
	strokeToFill,
} from "../../../document/elementGeometry/geometricStroke";
import {
	createIdentityTransform,
	createStrokeBrushSettings,
} from "../../../document/factory";
import { defineFilter } from "../shared/defineFilter";

export const strokeOutlineFilter = defineFilter({
	abi: 1,
	id: "stroke-outline",
	params: {},
	setup() {
		return {
			preProcessAppearance(geometry) {
				const stroke = geometry.appearance;
				if (!stroke || !isOutlinableStroke(stroke)) return [geometry];
				const shape = resolveGeometricStrokeShape(
					geometry.path,
					stroke.paramData.params.brushSettings ?? createStrokeBrushSettings(1),
				);
				// The band is a fill of its own outline, so the profile that shaped
				// it does not carry over.
				return [
					{
						...geometry,
						appearance: strokeToFill(stroke),
						// The band's outline, fitted at the document's own scale.
						path: {
							segments: outlineGeometricStroke(
								[geometry.path.segments],
								shape,
								createIdentityTransform(),
							),
						},
					},
				];
			},
		};
	},
});

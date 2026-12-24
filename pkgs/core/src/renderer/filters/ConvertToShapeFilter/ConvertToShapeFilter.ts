import type { Appearance } from "../../../schema";
import { applyCornerRadius } from "../../../utils/geometry/generate/cornerRadius";
import {
	generateEllipseSegments,
	generateRectangleSegments,
} from "../../../utils/geometry/generate/shapeSegments";
import { calculateSegmentListBounds } from "../../../utils/geometry/measure/pathBounds";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { p } from "../shared/filterParams";

export const convertToShapeFilter = defineFilter({
	abi: 1,
	id: "convert-to-shape",
	params: {
		shape: p.choice({
			options: ["rectangle", "ellipse"],
			default: "rectangle",
		}),
		/** Whether the size is added to that of the element or replaces it */
		sizeMode: p.choice({
			options: ["relative", "absolute"],
			default: "relative",
		}),
		width: p.number({ default: 0, space: "world-x" }),
		height: p.number({ default: 0, space: "world-y" }),
		cornerRadius: p.number({ default: 0, min: 0, space: "world" }),
	},
	// A mirrored element keeps the sign of its size.
	onScaleParams: (params, [x, y]) => ({
		...params,
		width: params.width * Math.abs(x),
		height: params.height * Math.abs(y),
		cornerRadius: params.cornerRadius * Math.sqrt(Math.abs(x * y)),
	}),
	getExpansionWorldMargin: ({ sizeMode, width, height }, { bounds }) =>
		sizeMode === "absolute"
			? Math.max(
					0,
					(width - (bounds?.width ?? 0)) / 2,
					(height - (bounds?.height ?? 0)) / 2,
				)
			: Math.max(0, width / 2, height / 2),
	setup: () => ({
		preProcess(segments, params) {
			const bounds = calculateSegmentListBounds(segments);
			if (!bounds) return segments;
			const absolute = params.sizeMode === "absolute";
			const width = Math.max(
				0,
				absolute ? params.width : bounds.width + params.width,
			);
			const height = Math.max(
				0,
				absolute ? params.height : bounds.height + params.height,
			);
			const centerX = (bounds.minX + bounds.maxX) / 2;
			const centerY = (bounds.minY + bounds.maxY) / 2;
			const start = { x: centerX - width / 2, y: centerY - height / 2 };
			const end = { x: centerX + width / 2, y: centerY + height / 2 };
			if (params.shape === "ellipse") {
				return generateEllipseSegments(start, end);
			}
			const rectangle = generateRectangleSegments(start, end);
			if (params.cornerRadius <= 0) return rectangle;
			return applyCornerRadius(
				rectangle.map((segment) => ({
					...segment,
					cornerRadius: params.cornerRadius,
				})),
			);
		},
	}),
});

export type ConvertToShapeParams = InferFilterParams<
	typeof convertToShapeFilter
>;
export interface ConvertToShapeFilter extends Appearance<ConvertToShapeParams> {
	processor: "convert-to-shape";
}

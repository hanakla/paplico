import type {
	CompoundPath,
	CubicBezierSegment,
	FillAppearance,
	FillColor,
	Filter,
	Path,
	StrokeAppearance,
} from "../../schema";
import { localAppearances } from "../appearancePresets";
import { createIdentityTransform } from "../factory";

const MASK_FILL: FillColor = {
	type: "solid",
	color: { type: "rgb", r: 1, g: 1, b: 1, a: 1 },
};

export function createCompoundPathRenderPath(
	compoundPath: CompoundPath,
	segments: CubicBezierSegment[],
	preFilters: readonly Filter[],
	isMaskRender = false,
): Path {
	const paintAppearances = localAppearances(compoundPath.filters).filter(
		(f): f is FillAppearance | StrokeAppearance =>
			(f.processor === "fill" || f.processor === "stroke") &&
			f.enabled !== false,
	);

	const filters: Filter[] = [...preFilters];
	if (isMaskRender) {
		const fills = paintAppearances.filter(
			(f): f is FillAppearance => f.processor === "fill",
		);
		if (fills.length > 0) {
			for (const fill of fills) {
				filters.push({
					...fill,
					opacity: 1,
					blendMode: "normal",
				});
			}
		} else {
			filters.push({
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { fill: MASK_FILL } },
			} as FillAppearance);
		}
	} else {
		filters.push(...paintAppearances);
	}

	return {
		type: "path",
		id: `${compoundPath.id}-render`,
		opacity: compoundPath.opacity,
		blendMode: compoundPath.blendMode,
		segments,
		filters,
		transform: createIdentityTransform(),
	};
}

import type { Point } from "../../../schema";
import type { UIPrimitive } from "../primitives";
import type { UITheme } from "../theme";

/** Screen-space radius of the disc that marks the reference point. */
const MARKER_RADIUS_SCREEN = 6.5;
/** Screen-space radius of the white dot at the centre of the disc. */
const MARKER_DOT_RADIUS_SCREEN = 3;
/** Screen-space width of the white rim around the disc. */
const MARKER_RIM_WIDTH = 2;
/** Screen-space width of the blue dashes the axis is drawn with. */
const AXIS_DASH_WIDTH = 2.5;
/**
 * Screen-space width of the white dashes under the blue dashes, so the axis
 * stays visible over dark artwork.
 */
const AXIS_HALO_WIDTH = 5;
/** Screen-space reach of the axis from the reference point, past any canvas edge. */
const AXIS_REACH_SCREEN = 4000;

/**
 * Reflect-tool gizmo: the reference point the mirror axis runs through, drawn
 * as a white-rimmed disc, and, while a drag aims the axis, the axis itself at
 * `angle` radians from the world X axis.
 */
export function buildReflectAxisOverlay(
	origin: Point,
	angle: number | null,
	zoom: number,
	theme: UITheme,
): UIPrimitive[] {
	const color = theme.colors.selectionBounds;
	const white = theme.colors.white;
	const primitives: UIPrimitive[] = [];
	if (angle !== null) {
		const reach = AXIS_REACH_SCREEN / Math.max(zoom, 1e-3);
		const points = [
			{
				x: origin.x - Math.cos(angle) * reach,
				y: origin.y - Math.sin(angle) * reach,
			},
			{
				x: origin.x + Math.cos(angle) * reach,
				y: origin.y + Math.sin(angle) * reach,
			},
		];
		const dash = theme.dash.reflectAxis;
		primitives.push(
			{
				kind: "polyline",
				points,
				stroke: { color: white, width: AXIS_HALO_WIDTH, dash, cap: "round" },
			},
			{
				kind: "polyline",
				points,
				stroke: { color, width: AXIS_DASH_WIDTH, dash, cap: "round" },
			},
		);
	}
	primitives.push(
		{
			kind: "circle",
			cx: origin.x,
			cy: origin.y,
			radius: { screen: MARKER_RADIUS_SCREEN },
			fill: { color },
			stroke: { color: white, width: MARKER_RIM_WIDTH },
		},
		{
			kind: "circle",
			cx: origin.x,
			cy: origin.y,
			radius: { screen: MARKER_DOT_RADIUS_SCREEN },
			fill: { color: white },
		},
	);
	return primitives;
}

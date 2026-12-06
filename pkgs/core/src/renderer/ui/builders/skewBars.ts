import {
	applyTransformToPoint,
	transformLinearMatrix,
} from "../../../utils/geometry/space/coordinates";
import type { SelectionFrame } from "../../../utils/geometry/space/selectionFrame";
import type { RectPrimitive, UIPrimitive } from "../primitives";
import type { UITheme } from "../theme";

/** Screen-space gap between the selection edge and a shear bar. */
const BAR_OFFSET_SCREEN = 14;
/** Screen-space bar thickness (corner radius = half → capsule shape). */
const BAR_THICKNESS_SCREEN = 8;
/** Bar length as a fraction of the selection edge. */
const BAR_LENGTH_RATIO = 0.6;

/**
 * Skew-tool gizmo: two capsule-shaped bars just outside the selection frame.
 * The bar past the frame's TOP edge runs along the frame's x axis and drags
 * for skewX; the bar past its LEFT edge runs along its y axis and drags for
 * skewY. A tilted frame tilts the bars with it. `offset`, in the frame's own
 * space, slides a bar along its axis during a drag so it follows the pointer.
 */
export function buildSkewBarsOverlay(
	frame: SelectionFrame,
	zoom: number,
	offset: { x: number; y: number },
	theme: UITheme,
): UIPrimitive[] {
	const gap = BAR_OFFSET_SCREEN / Math.max(zoom, 1e-3);
	const { bounds, matrix } = frame;
	const midX = (bounds.minX + bounds.maxX) / 2;
	const midY = (bounds.minY + bounds.maxY) / 2;
	const m = transformLinearMatrix(matrix);
	const xAxis = { x: m.m00, y: m.m10 };
	const yAxis = { x: m.m01, y: m.m11 };
	const center = applyTransformToPoint(midX, midY, matrix);

	/**
	 * A capsule along `axis` whose inner long side touches `edgeMid`, a point
	 * on the frame edge, pushed out by the screen gap away from the centre.
	 */
	const capsule = (
		edgeMid: { x: number; y: number },
		axis: { x: number; y: number },
		lengthInFrame: number,
		hitId: string,
	): RectPrimitive => {
		const axisLength = Math.hypot(axis.x, axis.y) || 1;
		const ux = axis.x / axisLength;
		const uy = axis.y / axisLength;
		// The normal to the bar that points away from the frame centre.
		const side = Math.sign(
			-uy * (edgeMid.x - center.x) + ux * (edgeMid.y - center.y),
		);
		return {
			kind: "rect",
			cx: edgeMid.x - uy * gap * (side || 1),
			cy: edgeMid.y + ux * gap * (side || 1),
			width: lengthInFrame * axisLength,
			height: { screen: BAR_THICKNESS_SCREEN },
			rotation: Math.atan2(uy, ux),
			cornerRadius: { screen: BAR_THICKNESS_SCREEN / 2 },
			fill: { color: theme.colors.white },
			stroke: { color: theme.colors.selectionBounds, width: 1.5 },
			hitId,
		};
	};

	return [
		capsule(
			applyTransformToPoint(midX + offset.x, bounds.maxY, matrix),
			xAxis,
			bounds.width * BAR_LENGTH_RATIO,
			"skew-x",
		),
		capsule(
			applyTransformToPoint(bounds.minX, midY + offset.y, matrix),
			yAxis,
			bounds.height * BAR_LENGTH_RATIO,
			"skew-y",
		),
	];
}

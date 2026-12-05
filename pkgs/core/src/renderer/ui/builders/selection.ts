import type { UIPrimitive } from "../primitives";
import type { UITheme } from "../theme";
import type { SelectionUIData } from "../types";

const ROTATE_ARC_SWEEP = 0.65;
const ROTATE_ARC_SEGMENTS = 10;

/** Selection overlay: path outlines, bounding box, resize + rotation handles. */
export function buildSelectionOverlay(
	data: SelectionUIData,
	theme: UITheme,
): UIPrimitive[] {
	const prims: UIPrimitive[] = [];
	const sw = theme.strokeWidth.default;

	// Path outlines for selected paths (each path rendered separately to
	// avoid connecting different paths)
	if (data.pathSegments && data.pathSegments.length > 0) {
		for (const pathSegs of data.pathSegments) {
			prims.push({
				kind: "bezierPath",
				segments: pathSegs,
				stroke: {
					color: theme.colors.selectionPath,
					width: theme.strokeWidth.path,
				},
			});
		}
	}

	// Key object outline (alignment reference) in a distinct color, drawn
	// slightly thicker so it reads as the reference within the selection.
	if (data.keyObjectSegments && data.keyObjectSegments.length > 0) {
		for (const pathSegs of data.keyObjectSegments) {
			prims.push({
				kind: "bezierPath",
				segments: pathSegs,
				stroke: {
					color: theme.colors.selectionKeyPath,
					width: theme.strokeWidth.path + 1,
				},
			});
		}
	}

	// Selection frame
	prims.push({
		kind: "polyline",
		points: data.quad,
		closed: true,
		// Dashed bounds draw white: the mesh cage boundary outline coincides with
		// the BBox on an undeformed cage, so a same-colored dash would read as one
		// solid line — white dashes stay visible on top of it.
		stroke: {
			color: data.boundsDashed
				? theme.colors.white
				: theme.colors.selectionBounds,
			width: sw,
			dash: data.boundsDashed ? theme.dash.selectionBounds : undefined,
		},
	});

	// Resize handles (white fill + blue outline)
	const sizePx = theme.handleSize.selection;
	for (const handle of data.handles) {
		prims.push({
			kind: "rect",
			cx: handle.x,
			cy: handle.y,
			width: { screen: sizePx },
			height: { screen: sizePx },
			fill: { color: theme.colors.white },
			stroke: { color: theme.colors.selectionBounds, width: sw },
		});
	}

	// Rotation handle (circle above "n" handle with connecting stem line)
	if (data.rotationHandle) {
		const rh = data.rotationHandle;
		const nHandle = data.handles.find((h) => h.position === "n");
		if (nHandle) {
			prims.push({
				kind: "line",
				x1: nHandle.x,
				y1: nHandle.y,
				x2: rh.x,
				y2: rh.y,
				stroke: { color: theme.colors.selectionBounds, width: sw },
			});
		}
		prims.push({
			kind: "circle",
			cx: rh.x,
			cy: rh.y,
			radius: { screen: sizePx / 2 },
			fill: { color: theme.colors.white },
			stroke: { color: theme.colors.selectionBounds, width: sw },
		});
	}

	// Curved hover arc outside a corner when the pointer enters its turning zone.
	if (data.hoveredRotateCorner) {
		const { index, radius } = data.hoveredRotateCorner;
		const corner = data.quad[index];
		const midX = (data.quad[0].x + data.quad[2].x) / 2;
		const midY = (data.quad[0].y + data.quad[2].y) / 2;
		const dx = corner.x - midX;
		const dy = corner.y - midY;
		const outward = dx === 0 && dy === 0 ? Math.PI / 4 : Math.atan2(dy, dx);
		const points = Array.from(
			{ length: ROTATE_ARC_SEGMENTS + 1 },
			(_, step) => {
				const angle =
					outward -
					ROTATE_ARC_SWEEP +
					(step / ROTATE_ARC_SEGMENTS) * (ROTATE_ARC_SWEEP * 2);
				return {
					x: corner.x + Math.cos(angle) * radius,
					y: corner.y + Math.sin(angle) * radius,
				};
			},
		);
		prims.push({
			kind: "polyline",
			points,
			stroke: { color: theme.colors.hover, width: theme.strokeWidth.hover },
		});
	}

	return prims;
}

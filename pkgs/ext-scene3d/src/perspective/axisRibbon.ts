import type { Vec3 } from "@paplico/core/schema";
import type { Scene3DCamera } from "../schema";
import {
	add3,
	cameraBasis,
	cross3,
	dot3,
	length3,
	normalize3,
	scale3,
	sub3,
	viewHalfHeightAt,
} from "./projection";

/** The nearest part of an axis that is drawn, in front of the camera. */
const MIN_DEPTH = 0.05;

/**
 * The corners of a flat strip along the axis `direction` through the origin,
 * which faces the camera and is `widthPx` wide all along its length on a full
 * view `viewHeightPx` high. The strip ends where it leaves the ball of `reach`
 * around `center`. Null when none of it can be seen, also when the camera looks
 * straight along the axis.
 */
export function computeAxisRibbon(
	camera: Scene3DCamera,
	direction: Vec3,
	{
		center,
		reach,
		widthPx,
		viewHeightPx,
	}: { center: Vec3; reach: number; widthPx: number; viewHeightPx: number },
): [Vec3, Vec3, Vec3, Vec3] | null {
	const middle = dot3(direction, center);
	const offAxis = length3(sub3(center, scale3(direction, middle)));
	if (offAxis >= reach) return null;
	const halfLength = Math.sqrt(reach ** 2 - offAxis ** 2);
	let start = middle - halfLength;
	let end = middle + halfLength;

	const { forward } = cameraBasis(camera);
	const isPerspective = camera.projection === "perspective";
	const depthPerUnit = dot3(direction, forward);
	const depthAtOrigin = -dot3(camera.position, forward);
	if (isPerspective) {
		// The strip must not reach behind the camera, where its width turns over.
		const nearest = (MIN_DEPTH - depthAtOrigin) / depthPerUnit;
		if (depthPerUnit > 0) start = Math.max(start, nearest);
		else if (depthPerUnit < 0) end = Math.min(end, nearest);
		else if (depthAtOrigin < MIN_DEPTH) return null;
		if (start >= end) return null;
	}

	// The same direction faces the camera at every point of the axis.
	const side = cross3(direction, isPerspective ? camera.position : forward);
	if (length3(side) < 1e-6) return null;
	const sideUnit = normalize3(side);
	const cornersAt = (distance: number): [Vec3, Vec3] => {
		const point = scale3(direction, distance);
		const halfViewHeight = viewHalfHeightAt(
			camera,
			depthAtOrigin + distance * depthPerUnit,
		);
		const offset = scale3(sideUnit, (widthPx / viewHeightPx) * halfViewHeight);
		return [sub3(point, offset), add3(point, offset)];
	};
	return [...cornersAt(start), ...cornersAt(end)];
}

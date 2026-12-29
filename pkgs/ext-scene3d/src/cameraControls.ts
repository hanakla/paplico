import {
	OVERLAY_Z,
	type RGBA,
	screenToWorld,
	UI_THEME,
	type UIOverlay,
	type UIPrimitive,
	type Viewport,
} from "@paplico/core/custom-element";
import type { Vec3 } from "@paplico/core/schema";
import { clamp } from "@paplico/core/utils";
import { cameraBasis, dot3 } from "./perspective/projection";
import type { Scene3DCamera } from "./schema";

/** Radius of the view ball, in screen pixels like every length here. */
const BALL_RADIUS = 24;
/** How far the ends of the axes are from the centre of the ball. */
const AXIS_LENGTH = 15;
const AXIS_END_RADIUS = { named: 6, opposite: 3, resting: 2.5 };
/** Area around the centre of an axis end that takes a press. */
const AXIS_END_HIT_RADIUS = 6;
const BUTTON_RADIUS = 14;
/** Distance between the centres of two buttons. */
const BUTTON_STEP = 28;
const BUTTON_GAP = 4;
/** Gap between the controls and the edges of the frame and of the canvas. */
const MARGIN = 8;
/** The top of the canvas is where a host puts its bars. */
const CANVAS_TOP_MARGIN = 64;
/** A frame narrower than this has the controls beside it. */
const MIN_FRAME_WIDTH = 160;

const BALL_FILL: RGBA = [1, 1, 1, 0.75];
/** Opacity of the axes while the pointer is elsewhere. */
const RESTING_AXIS_ALPHA = 0.7;
/** A middle gray, which shows on light and on dark scenes. */
const RESTING_ICON_COLOR: RGBA = [0.55, 0.55, 0.55, 1];

const BUTTONS = ["pan", "dolly", "frame"] as const;

const CONTROLS_HEIGHT =
	BALL_RADIUS * 2 + BUTTON_GAP + BUTTON_STEP * BUTTONS.length;

const AXES = [
	{ handle: "view-x+", axis: [1, 0, 0], letter: "X" },
	{ handle: "view-x-", axis: [-1, 0, 0] },
	{ handle: "view-y+", axis: [0, 1, 0], letter: "Y" },
	{ handle: "view-y-", axis: [0, -1, 0] },
	{ handle: "view-z+", axis: [0, 0, 1], letter: "Z" },
	{ handle: "view-z-", axis: [0, 0, -1] },
] as const satisfies ReadonlyArray<{
	handle: string;
	axis: Vec3;
	letter?: string;
}>;

type AxisViewHandle = (typeof AXES)[number]["handle"];

/** `hitId` of the parts: the ball turns the camera, an axis end faces it. */
export type CameraControlHandle =
	| "ball"
	| AxisViewHandle
	| (typeof BUTTONS)[number];

/** Angles of the view that looks along an axis. A null yaw stays as it is. */
export const AXIS_VIEW_ANGLES: Record<
	AxisViewHandle,
	{ yawDeg: number | null; pitchDeg: number }
> = {
	"view-x+": { yawDeg: 90, pitchDeg: 0 },
	"view-x-": { yawDeg: -90, pitchDeg: 0 },
	"view-y+": { yawDeg: null, pitchDeg: 90 },
	"view-y-": { yawDeg: null, pitchDeg: -90 },
	"view-z+": { yawDeg: 0, pitchDeg: 0 },
	"view-z-": { yawDeg: 180, pitchDeg: 0 },
};

const AXIS_COLORS: Record<AxisViewHandle, RGBA> = {
	"view-x+": UI_THEME.colors.gizmoAxisX,
	"view-x-": UI_THEME.colors.gizmoAxisX,
	"view-y+": UI_THEME.colors.gizmoAxisY,
	"view-y-": UI_THEME.colors.gizmoAxisY,
	"view-z+": UI_THEME.colors.gizmoAxisZ,
	"view-z-": UI_THEME.colors.gizmoAxisZ,
};

type Shape = ReadonlyArray<readonly ScreenPoint[]>;

const LETTERS: Record<"X" | "Y" | "Z", Shape> = {
	X: [
		[
			[-1.875, -2.625],
			[1.875, 2.625],
		],
		[
			[1.875, -2.625],
			[-1.875, 2.625],
		],
	],
	Y: [
		[
			[-1.875, -2.625],
			[0, 0],
			[1.875, -2.625],
		],
		[
			[0, 0],
			[0, 2.625],
		],
	],
	Z: [
		[
			[-1.875, -2.625],
			[1.875, -2.625],
			[-1.875, 2.625],
			[1.875, 2.625],
		],
	],
};

const ICONS: Record<(typeof BUTTONS)[number], Shape> = {
	// Arrows in four directions
	pan: [
		[
			[-6, 0],
			[6, 0],
		],
		[
			[0, -6],
			[0, 6],
		],
		[
			[-4.125, -1.875],
			[-6, 0],
			[-4.125, 1.875],
		],
		[
			[4.125, -1.875],
			[6, 0],
			[4.125, 1.875],
		],
		[
			[-1.875, -4.125],
			[0, -6],
			[1.875, -4.125],
		],
		[
			[-1.875, 4.125],
			[0, 6],
			[1.875, 4.125],
		],
	],
	// A magnifier between arrows up and down
	dolly: [
		Array.from({ length: 17 }, (_, i): ScreenPoint => {
			const angle = (i / 16) * Math.PI * 2;
			return [-1.9 + Math.cos(angle) * 3.75, -1.1 + Math.sin(angle) * 3.75];
		}),
		[
			[0.75, 1.5],
			[3.75, 4.5],
		],
		[
			[3.75, -4.125],
			[5.625, -6],
			[7.5, -4.125],
		],
		[
			[5.625, -6],
			[5.625, 1.5],
		],
		[
			[3.75, -0.375],
			[5.625, 1.5],
			[7.5, -0.375],
		],
	],
	// The corners of a frame around a dot
	frame: [
		[
			[-6, -3],
			[-6, -6],
			[-3, -6],
		],
		[
			[3, -6],
			[6, -6],
			[6, -3],
		],
		[
			[6, 3],
			[6, 6],
			[3, 6],
		],
		[
			[-3, 6],
			[-6, 6],
			[-6, 3],
		],
		[
			[-1.5, -1.5],
			[1.5, -1.5],
			[1.5, 1.5],
			[-1.5, 1.5],
			[-1.5, -1.5],
		],
	],
};

export function isAxisViewHandle(
	handle: CameraControlHandle,
): handle is AxisViewHandle {
	return handle in AXIS_VIEW_ANGLES;
}

interface ScreenRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

type ScreenPoint = readonly [x: number, y: number];

/**
 * The view ball and the buttons below it, in the top right corner of the part
 * of `frame` on screen. They keep their size and stay upright at any zoom and
 * rotation of the canvas. Until the pointer is on them (`active`), only thin
 * axes and gray icons show, so that they do not compete with the scene.
 */
export function buildCameraControls(
	camera: Scene3DCamera,
	frame: ScreenRect,
	canvas: { viewport: Viewport; canvasWidth: number; canvasHeight: number },
	active: CameraControlHandle | null,
): UIOverlay {
	const [cx, cy] = placeControls(frame, canvas);
	const toWorld = ([x, y]: ScreenPoint) =>
		screenToWorld(
			x,
			y,
			canvas.viewport,
			canvas.canvasWidth,
			canvas.canvasHeight,
		);
	const circle = (
		center: ScreenPoint,
		radius: number,
		style: { fill?: RGBA; outline?: RGBA },
		hit?: { id: CameraControlHandle; radius: number },
	): UIPrimitive => {
		const { x, y } = toWorld(center);
		return {
			kind: "circle",
			cx: x,
			cy: y,
			radius: { screen: radius },
			fill: style.fill && { color: style.fill },
			stroke: style.outline && { color: style.outline, width: 1.5 },
			hitId: hit?.id,
			hitPadding: hit && { screen: hit.radius - radius },
		};
	};
	const lines = (
		center: ScreenPoint,
		shape: Shape,
		color: RGBA,
	): UIPrimitive[] =>
		shape.map((points) => ({
			kind: "polyline",
			points: points.map(([x, y]) => toWorld([center[0] + x, center[1] + y])),
			stroke: { color, width: 1.5 },
		}));

	const { gizmoPlaneOutline, gizmoHandleHover, white } = UI_THEME.colors;
	const isBallActive =
		active !== null && (active === "ball" || isAxisViewHandle(active));
	const primitives: UIPrimitive[] = [
		circle(
			[cx, cy],
			BALL_RADIUS,
			{ fill: isBallActive ? BALL_FILL : undefined },
			{ id: "ball", radius: BALL_RADIUS },
		),
	];

	const { right, up, forward } = cameraBasis(camera);
	const ends = AXES.map((end) => ({
		...end,
		x: dot3(end.axis, right) * AXIS_LENGTH,
		y: -dot3(end.axis, up) * AXIS_LENGTH,
		depth: dot3(end.axis, forward),
	})).sort((a, b) => b.depth - a.depth);
	for (const { handle, x, y, ...end } of ends) {
		const [r, g, b, a] = AXIS_COLORS[handle];
		const color: RGBA = [r, g, b, isBallActive ? a : RESTING_AXIS_ALPHA];
		const center: ScreenPoint = [cx + x, cy + y];
		const hit = { id: handle, radius: AXIS_END_HIT_RADIUS };
		const highlight = active === handle ? gizmoHandleHover : undefined;
		if (!("letter" in end)) {
			// A press must not hit an end that does not show.
			if (!isBallActive) continue;
			primitives.push(
				circle(
					center,
					AXIS_END_RADIUS.opposite,
					{ fill: highlight ?? white, outline: color },
					hit,
				),
			);
			continue;
		}
		primitives.push(
			...lines(
				[cx, cy],
				[
					[
						[0, 0],
						[x, y],
					],
				],
				color,
			),
			circle(
				center,
				isBallActive ? AXIS_END_RADIUS.named : AXIS_END_RADIUS.resting,
				{ fill: highlight ?? color },
				hit,
			),
		);
		if (isBallActive)
			primitives.push(...lines(center, LETTERS[end.letter], white));
	}

	BUTTONS.forEach((button, i) => {
		const center: ScreenPoint = [
			cx,
			cy + BALL_RADIUS + BUTTON_GAP + BUTTON_STEP * (i + 0.5),
		];
		primitives.push(
			circle(center, BUTTON_RADIUS, {}, { id: button, radius: BUTTON_RADIUS }),
			...lines(
				center,
				ICONS[button],
				active === button ? gizmoPlaneOutline : RESTING_ICON_COLOR,
			),
		);
	});

	// Above the handles of the nodes, which can lie under the controls.
	return { zIndex: OVERLAY_Z.default + 2, primitives };
}

// Helpers

/** Centre of the ball on screen. */
function placeControls(
	frame: ScreenRect,
	{ canvasWidth, canvasHeight }: { canvasWidth: number; canvasHeight: number },
): ScreenPoint {
	const fitsInside =
		frame.right - frame.left >= MIN_FRAME_WIDTH &&
		frame.bottom - frame.top >= CONTROLS_HEIGHT + MARGIN * 2;
	const inset = MARGIN + BALL_RADIUS;
	const minY = CANVAS_TOP_MARGIN + BALL_RADIUS;
	return [
		clamp(
			fitsInside ? frame.right - inset : frame.right + inset,
			inset,
			Math.max(canvasWidth - inset, inset),
		),
		clamp(
			fitsInside ? frame.top + inset : frame.top + BALL_RADIUS,
			minY,
			Math.max(canvasHeight - MARGIN - CONTROLS_HEIGHT + BALL_RADIUS, minY),
		),
	];
}

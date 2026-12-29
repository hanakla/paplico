import type { UIOverlay, UIPrimitive } from "@paplico/core/custom-element";
import { worldToScreen } from "@paplico/core/custom-element";
import {
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "@paplico/core/testUtils";
import { describe, expect, it } from "vitest";
import {
	buildCameraControls,
	type CameraControlHandle,
} from "./cameraControls";
import type { Scene3DCamera } from "./schema";

const CANVAS = {
	viewport: testViewport,
	canvasWidth: testCanvasWidth,
	canvasHeight: testCanvasHeight,
};
const FRAME = { left: 200, top: 150, right: 600, bottom: 450 };
/** Looks at the front of the scene from a little above. */
const CAMERA: Scene3DCamera = {
	projection: "perspective",
	position: [0, 2, 6],
	target: [0, 1, 0],
	fovDeg: 50,
};

describe("buildCameraControls", () => {
	it("should lie in the top right corner of the frame", () => {
		const ball = screenCenterOf(build(), "ball");

		expect(ball.x).toBeGreaterThan(500);
		expect(ball.x).toBeLessThan(FRAME.right);
		expect(ball.y).toBeGreaterThan(FRAME.top);
		expect(screenCenterOf(build(), "frame").y).toBeLessThan(FRAME.bottom);
	});

	it("should lie beside a frame that is too small to hold it", () => {
		const small = { left: 300, top: 200, right: 380, bottom: 260 };

		expect(
			screenCenterOf(build(CAMERA, small), "ball").x - 24,
		).toBeGreaterThanOrEqual(small.right);
	});

	it("should stay on the canvas when the frame is larger than it", () => {
		const overlay = build(CAMERA, { left: 0, top: 0, right: 800, bottom: 600 });

		expect(screenCenterOf(overlay, "ball").x + 24).toBeLessThan(800);
		expect(screenCenterOf(overlay, "ball").y - 24).toBeGreaterThan(42);
	});

	it("should keep its place and stay upright on a zoomed and rotated canvas", () => {
		const viewport = { x: 30, y: -20, zoom: 3, rotation: 0.7 };
		const overlay = buildCameraControls(
			CAMERA,
			FRAME,
			{ ...CANVAS, viewport },
			null,
		);
		const straight = build();

		for (const hitId of ["ball", "view-y+", "pan"]) {
			const turned = screenCenterOf(overlay, hitId, viewport);
			const expected = screenCenterOf(straight, hitId);
			expect(turned.x).toBeCloseTo(expected.x, 4);
			expect(turned.y).toBeCloseTo(expected.y, 4);
		}
	});

	it("should show the letters and the opposite ends only while the ball is in use", () => {
		const hitIds = (active: CameraControlHandle | null) =>
			build(CAMERA, FRAME, active).primitives.flatMap(
				({ hitId }) => hitId ?? [],
			);

		expect(hitIds(null)).not.toContain("view-x-");
		expect(hitIds("pan")).not.toContain("view-x-");
		expect(hitIds("ball")).toContain("view-x-");
		expect(hitIds("view-x-")).toContain("view-x-");
		expect(build(CAMERA, FRAME, "ball").primitives.length).toBeGreaterThan(
			build().primitives.length,
		);
	});

	it("should point the axes where the camera sees them", () => {
		const overlay = build(CAMERA, FRAME, "ball");
		const ball = screenCenterOf(overlay, "ball");

		// From the front: X to the right, Y up, and Z towards the viewer.
		expect(screenCenterOf(overlay, "view-x+").x).toBeGreaterThan(ball.x + 12);
		expect(screenCenterOf(overlay, "view-y+").y).toBeLessThan(ball.y - 12);
		const order = overlay.primitives.map(({ hitId }) => hitId);
		expect(order.indexOf("view-z+")).toBeGreaterThan(order.indexOf("view-z-"));
	});
});

function build(
	camera = CAMERA,
	frame = FRAME,
	active: CameraControlHandle | null = null,
): UIOverlay {
	return buildCameraControls(camera, frame, CANVAS, active);
}

function screenCenterOf(
	overlay: UIOverlay,
	hitId: string,
	viewport = testViewport,
): { x: number; y: number } {
	const circle = overlay.primitives.find(
		(p): p is Extract<UIPrimitive, { kind: "circle" }> =>
			p.kind === "circle" && p.hitId === hitId,
	)!;
	return worldToScreen(
		circle.cx,
		circle.cy,
		viewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

import { type RGBA, UI_THEME } from "@paplico/core/custom-element";
import type { Vec3 } from "@paplico/core/schema";
import {
	abs,
	clamp,
	float,
	fract,
	fwidth,
	max,
	positionWorld,
	smoothstep,
	uniform,
} from "three/tsl";
import * as THREE from "three/webgpu";
import { computeAxisRibbon } from "../perspective/axisRibbon";
import { length3, sub3 } from "../perspective/projection";
import type { Scene3DRenderRequest } from "../types";
import { SHADOW_CATCHER_LAYER } from "./primitives";

/** Line widths in pixels of the picture. */
const AXIS_WIDTH_PX = 2.5;
const GRID_WIDTH_PX = 1.25;
const GRID_COLOR: RGBA = [0.5, 0.5, 0.5, 0.45];

/** Where the guides start to fade and where they end, in distances between the
 *  camera and its target. */
const PERSPECTIVE_FADE = { start: 1, end: 5 };
/** The same for a parallel camera, in heights of its view. */
const PARALLEL_FADE = { start: 0.5, end: 2 };

const AXES: ReadonlyArray<{ direction: Vec3; color: RGBA }> = [
	{ direction: [1, 0, 0], color: UI_THEME.colors.gizmoAxisX },
	{ direction: [0, 1, 0], color: UI_THEME.colors.gizmoAxisY },
	{ direction: [0, 0, 1], color: UI_THEME.colors.gizmoAxisZ },
];

/**
 * The axes through the origin of a scene and a grid of one meter on its floor.
 * They fade with the distance from the camera, or from its target when the
 * camera is parallel and shows every distance alike.
 *
 * They share the layer of the shadow catcher, so objects hide them and the line
 * art draws no outlines around them.
 */
export class WorldGuides {
	public readonly group = new THREE.Group();

	private readonly fadeCenter = uniform(new THREE.Vector3());
	private readonly fadeStart = uniform(1);
	private readonly fadeEnd = uniform(2);
	private readonly axes = AXES.map(({ direction, color }) => ({
		direction,
		color,
		mesh: this.addMesh(createRibbonGeometry(), float(color[3])),
	}));
	private readonly grid = this.addMesh(
		new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
		createGridCoverage().mul(GRID_COLOR[3]),
	);

	public constructor() {
		// The axes cover the lines of the grid that run below them.
		this.grid.renderOrder = -2;
	}

	/** Fit the guides to the camera and the size of the next picture. */
	public update({
		camera,
		displayMode,
		window,
		height,
	}: Pick<
		Scene3DRenderRequest,
		"camera" | "displayMode" | "window" | "height"
	>): void {
		const isPerspective = camera.projection === "perspective";
		const center = isPerspective ? camera.position : camera.target;
		const unit = isPerspective
			? length3(sub3(camera.target, camera.position))
			: (camera.orthoHeight ?? 2);
		const fade = isPerspective ? PERSPECTIVE_FADE : PARALLEL_FADE;
		const reach = unit * fade.end;
		this.fadeCenter.value.set(...center);
		this.fadeStart.value = unit * fade.start;
		this.fadeEnd.value = reach;

		// The target of the flat view converts to sRGB on write, that of the line
		// art holds the colors as they are.
		const colorSpace =
			displayMode === "flat"
				? THREE.SRGBColorSpace
				: THREE.LinearSRGBColorSpace;
		const paint = (mesh: GuideMesh, [r, g, b]: RGBA) =>
			mesh.material.color.setRGB(r, g, b, colorSpace);

		this.grid.position.set(center[0], 0, center[2]);
		this.grid.scale.setScalar(reach);
		paint(this.grid, GRID_COLOR);

		const viewHeightPx = window
			? (2 * height) / (window.maxY - window.minY)
			: height;
		for (const { direction, color, mesh } of this.axes) {
			const corners = computeAxisRibbon(camera, direction, {
				center,
				reach,
				widthPx: AXIS_WIDTH_PX,
				viewHeightPx,
			});
			mesh.visible = corners !== null;
			if (!corners) continue;
			const position = mesh.geometry.getAttribute("position");
			for (const [index, corner] of corners.entries()) {
				position.setXYZ(index, ...corner);
			}
			position.needsUpdate = true;
			paint(mesh, color);
		}
	}

	private addMesh(
		geometry: THREE.BufferGeometry,
		opacity: THREE.Node<"float">,
	): GuideMesh {
		const material = new THREE.MeshBasicNodeMaterial({
			transparent: true,
			depthWrite: false,
			side: THREE.DoubleSide,
			// Keeps the guides visible on an object that lies flat on the floor.
			polygonOffset: true,
			polygonOffsetFactor: -2,
			polygonOffsetUnits: -2,
		});
		const distance = positionWorld.sub(this.fadeCenter).length();
		material.opacityNode = opacity.mul(
			smoothstep(this.fadeStart, this.fadeEnd, distance).oneMinus(),
		);
		const mesh = new THREE.Mesh(geometry, material);
		mesh.layers.set(SHADOW_CATCHER_LAYER);
		mesh.frustumCulled = false;
		// Shadows darken the guides.
		mesh.renderOrder = -1;
		this.group.add(mesh);
		return mesh;
	}
}

// Helpers

type GuideMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>;

function createRibbonGeometry(): THREE.BufferGeometry {
	return new THREE.BufferGeometry()
		.setAttribute(
			"position",
			new THREE.BufferAttribute(new Float32Array(4 * 3), 3),
		)
		.setIndex([0, 1, 2, 2, 1, 3]);
}

/** How much of a pixel the lines at every meter of the floor cover. */
function createGridCoverage() {
	const place = positionWorld.xz;
	const metersPerPixel = fwidth(place);
	const pixelsToLine = abs(fract(place.sub(0.5)).sub(0.5)).div(metersPerPixel);
	const coverage = clamp(
		float(GRID_WIDTH_PX / 2 + 0.5).sub(pixelsToLine),
		0,
		1,
	);
	// Lines a few pixels apart would fill the floor.
	const spread = clamp(metersPerPixel.mul(4).oneMinus(), 0, 1);
	const lines = coverage.mul(spread);
	return max(lines.x, lines.y);
}

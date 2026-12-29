import { colorToRawRGBA } from "@paplico/core/schema";
import {
	abs,
	clamp,
	dot,
	Fn,
	float,
	int,
	ivec2,
	Loop,
	max,
	min,
	normalFlat,
	normalView,
	screenCoordinate,
	select,
	sqrt,
	texture,
	uniform,
	uv,
	vec2,
	vec3,
	vec4,
} from "three/tsl";
import * as THREE from "three/webgpu";
import { SHADOW_CATCHER_LAYER } from "../runtime/primitives";
import type { Lineart3DParams } from "../schema";

/** The lines are found on a picture this many times larger, then shrunk. */
const SUPERSAMPLING = 2;
/** Pixels of the enlarged picture, which bounds the memory of the targets. */
const MAX_SUPERSAMPLED_PIXELS = 8_000_000;

interface LineartRenderOptions {
	width: number;
	height: number;
	/** Rasterization scale, which the line width follows. */
	rasterScale: number;
	params: Lineart3DParams;
	cameraNear: number;
	cameraFar: number;
}

/**
 * Draws a scene as lines of one width over its ground shadow:
 *
 * 1. normals + depth of the objects, larger than the result
 * 2. the ground shadow, tested against that depth
 * 3. the pixels where a surface ends or folds
 * 4. the distance of each pixel to the nearest of them, along its row and then
 *    over the rows, which gives every line the same width
 * 5. lines over shadow, shrunk to the size of the result
 *
 * The output target holds premultiplied RGBA8 in the working (linear) color
 * space.
 */
export class LineartPipeline {
	private targets = createTargets(1, 1, 1, 1);
	private readonly normalMaterial = createNormalMaterial();

	private readonly tNormal = texture(this.targets.normal.texture);
	private readonly tDepth = texture(this.targets.normal.depthTexture!);
	private readonly tShadow = texture(this.targets.shadow.texture);
	private readonly tEdge = texture(this.targets.edge.texture);
	private readonly tRowDistance = texture(this.targets.rowDistance.texture);
	private readonly tLine = texture(this.targets.line.texture);

	private readonly lastTexel = uniform(new THREE.Vector2(0, 0));
	/** Half of the line width, in pixels of the enlarged picture. */
	private readonly halfWidth = uniform(1);
	private readonly depthEdgeThreshold = uniform(0.02);
	private readonly creaseCos = uniform(0);
	private readonly lineColor = uniform(new THREE.Vector4(0, 0, 0, 1));
	private readonly cameraNear = uniform(0.1);
	private readonly cameraFar = uniform(100);
	private readonly isPerspective = uniform(1);

	private readonly edgeQuad = new THREE.QuadMesh(this.createEdgeMaterial());
	private readonly rowDistanceQuad = new THREE.QuadMesh(
		this.createRowDistanceMaterial(),
	);
	private readonly lineQuad = new THREE.QuadMesh(this.createLineMaterial());
	private readonly combineQuad = new THREE.QuadMesh(
		this.createCombineMaterial(),
	);

	/** Renders the lineart view and returns the target holding the result. */
	public render(
		renderer: THREE.WebGPURenderer,
		scene: THREE.Scene,
		camera: THREE.Camera,
		options: LineartRenderOptions,
	): THREE.RenderTarget {
		const { params, width, height } = options;
		const scale = Math.max(
			1,
			Math.min(
				SUPERSAMPLING,
				Math.sqrt(MAX_SUPERSAMPLED_PIXELS / (width * height)),
			),
		);
		this.ensureSize(renderer, width, height, scale);
		const { normal, shadow, edge, rowDistance, line, output } = this.targets;

		scene.overrideMaterial = this.normalMaterial;
		renderer.setRenderTarget(normal);
		renderer.render(scene, camera);
		scene.overrideMaterial = null;

		// The shadow map holds every castShadow mesh, whichever layer the camera
		// sees. The depth of the objects stays, so that they hide the shadow.
		renderer.setRenderTarget(shadow);
		renderer.autoClearDepth = false;
		camera.layers.set(SHADOW_CATCHER_LAYER);
		renderer.render(scene, camera);
		camera.layers.set(0);
		renderer.autoClearDepth = true;

		const color = colorToRawRGBA(
			params.color ?? { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
		);
		this.lastTexel.value.set(normal.width - 1, normal.height - 1);
		this.halfWidth.value =
			(params.lineWidthPx * options.rasterScale * scale) / 2;
		this.depthEdgeThreshold.value = params.depthEdgeThreshold;
		this.creaseCos.value = Math.cos((params.creaseAngleDeg * Math.PI) / 180);
		this.lineColor.value.set(color.r, color.g, color.b, color.a);
		this.cameraNear.value = options.cameraNear;
		this.cameraFar.value = options.cameraFar;
		this.isPerspective.value = (camera as THREE.PerspectiveCamera)
			.isPerspectiveCamera
			? 1
			: 0;

		for (const [quad, target] of [
			[this.edgeQuad, edge],
			[this.rowDistanceQuad, rowDistance],
			[this.lineQuad, line],
			[this.combineQuad, output],
		] as const) {
			renderer.setRenderTarget(target);
			quad.render(renderer);
		}
		return output;
	}

	public dispose(): void {
		this.disposeTargets();
		this.normalMaterial.dispose();
		for (const quad of [
			this.edgeQuad,
			this.rowDistanceQuad,
			this.lineQuad,
			this.combineQuad,
		]) {
			(quad.material as THREE.Material).dispose();
			quad.geometry.dispose();
		}
	}

	/**
	 * Marks the pixels where a surface ends in front of a farther one, or folds
	 * more sharply than the crease angle.
	 *
	 * The depth is compared with the one that the surface would have if it went
	 * on straight. A plane therefore never ends within itself, however steeply it
	 * runs away from the camera.
	 */
	private createEdgeMaterial(): THREE.NodeMaterial {
		const at = (dx: number, dy: number) =>
			ivec2(
				clamp(
					screenCoordinate.xy.add(vec2(dx, dy)),
					vec2(0, 0),
					this.lastTexel,
				),
			);

		// 1 / distance for a perspective camera, distance for a parallel one: both
		// run straight across the screen on a plane.
		const straightDepth = (dx: number, dy: number) => {
			const d = this.tDepth.load(at(dx, dy)).x;
			const range = this.cameraFar.sub(this.cameraNear);
			return select(
				this.isPerspective.greaterThan(0.5),
				this.cameraFar
					.sub(d.mul(range))
					.div(this.cameraFar.mul(this.cameraNear)),
				this.cameraNear.add(d.mul(range)),
			);
		};
		const normals = (dx: number, dy: number) => {
			const xy = this.tNormal.load(at(dx, dy)).mul(2).sub(1);
			return { shaded: unpackNormal(xy.xy), flat: unpackNormal(xy.zw) };
		};
		const isObject = (dx: number, dy: number) =>
			this.tDepth.load(at(dx, dy)).x.lessThan(1);

		const center = straightDepth(0, 0);
		const isBehind = (neighbor: ReturnType<typeof straightDepth>) =>
			select(
				this.isPerspective.greaterThan(0.5),
				neighbor.lessThan(center),
				neighbor.greaterThan(center),
			);

		const surfaceEnds = (
			[
				[1, 0],
				[-1, 0],
				[0, 1],
				[0, -1],
			] as const
		)
			.map(([dx, dy]) => {
				const neighbor = straightDepth(dx, dy);
				const fromCenter = center.mul(2).sub(straightDepth(-dx, -dy));
				const fromNeighbor = neighbor.mul(2).sub(straightDepth(dx * 2, dy * 2));
				// One side can itself be next to an edge, which bends its line.
				const gap = min(
					abs(neighbor.sub(fromCenter)),
					abs(center.sub(fromNeighbor)),
				);
				return gap
					.div(max(center, neighbor))
					.greaterThan(this.depthEdgeThreshold)
					.and(isBehind(neighbor));
			})
			.reduce((found, end) => found.or(end));

		// Each fold is marked on one of its sides only, to keep it one pixel wide.
		const surfaceFolds = (
			[
				[1, 0],
				[0, 1],
			] as const
		)
			.map(([dx, dy]) => {
				// The shaded normal alone turns sharply at the tip of a cone, and the
				// flat one between the triangles of a coarse round surface.
				const { shaded, flat } = normals(0, 0);
				const neighbor = normals(dx, dy);
				return dot(shaded, neighbor.shaded)
					.lessThan(this.creaseCos)
					.and(dot(flat, neighbor.flat).lessThan(this.creaseCos))
					.and(isObject(dx, dy));
			})
			.reduce((found, fold) => found.or(fold));

		const isEdge = isObject(0, 0).and(surfaceEnds.or(surfaceFolds));
		return createFullscreenMaterial(
			vec4(select(isEdge, float(1), float(0)), 0, 0, 1),
		);
	}

	/** Distance to the nearest edge in the same row, as a share of the reach. */
	private createRowDistanceMaterial(): THREE.NodeMaterial {
		const distance = Fn(() => {
			const pixel = ivec2(screenCoordinate.xy);
			const reach = int(this.halfWidth.add(1).ceil());
			const nearest = float(reach).toVar();
			Loop(
				{ start: reach.negate(), end: reach, type: "int", condition: "<=" },
				({ i }) => {
					const x = int(clamp(float(pixel.x.add(i)), 0, this.lastTexel.x));
					const edge = this.tEdge.load(ivec2(x, pixel.y)).x;
					nearest.assign(
						select(edge.greaterThan(0.5), min(nearest, abs(float(i))), nearest),
					);
				},
			);
			return vec4(nearest.div(float(reach)), 0, 0, 1);
		});
		return createFullscreenMaterial(distance());
	}

	/** Coverage of the line around the nearest edge. */
	private createLineMaterial(): THREE.NodeMaterial {
		const coverage = Fn(() => {
			const pixel = ivec2(screenCoordinate.xy);
			const reach = int(this.halfWidth.add(1).ceil());
			const nearest = float(reach).toVar();
			Loop(
				{ start: reach.negate(), end: reach, type: "int", condition: "<=" },
				({ i }) => {
					const y = int(clamp(float(pixel.y.add(i)), 0, this.lastTexel.y));
					const share = this.tRowDistance.load(ivec2(pixel.x, y)).x;
					const dx = share.mul(float(reach));
					const dy = float(i);
					nearest.assign(
						select(
							share.lessThan(0.999),
							min(nearest, sqrt(dx.mul(dx).add(dy.mul(dy)))),
							nearest,
						),
					);
				},
			);
			return vec4(clamp(this.halfWidth.add(0.5).sub(nearest), 0, 1), 0, 0, 1);
		});
		return createFullscreenMaterial(coverage());
	}

	/** Premultiplied lines over the ground shadow. */
	private createCombineMaterial(): THREE.NodeMaterial {
		const line = this.tLine.sample(uv()).x.mul(this.lineColor.a);
		const shadow = this.tShadow.sample(uv());
		return createFullscreenMaterial(
			vec4(this.lineColor.rgb.mul(line), line).add(shadow.mul(line.oneMinus())),
		);
	}

	private ensureSize(
		renderer: THREE.WebGPURenderer,
		width: number,
		height: number,
		scale: number,
	): void {
		const largeWidth = Math.round(width * scale);
		const largeHeight = Math.round(height * scale);
		const { normal, output } = this.targets;
		if (
			output.width === width &&
			output.height === height &&
			normal.width === largeWidth &&
			normal.height === largeHeight
		) {
			return;
		}
		this.disposeTargets();
		this.targets = createTargets(width, height, largeWidth, largeHeight);
		this.tNormal.value = this.targets.normal.texture;
		this.tDepth.value = this.targets.normal.depthTexture!;
		this.tShadow.value = this.targets.shadow.texture;
		this.tEdge.value = this.targets.edge.texture;
		this.tRowDistance.value = this.targets.rowDistance.texture;
		this.tLine.value = this.targets.line.texture;

		// The renderer clears the depth of a target on its first use, even with
		// autoClearDepth off. That must not fall on the depth of the objects.
		renderer.setRenderTarget(this.targets.shadow);
		renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera());
	}

	private disposeTargets(): void {
		for (const target of Object.values(this.targets)) target.dispose();
	}
}

// Helpers

/** Writes the x and y of the shaded normal and of the triangle's own normal. */
function createNormalMaterial(): THREE.NodeMaterial {
	const material = new THREE.NodeMaterial();
	material.fragmentNode = vec4(normalView.xy, normalFlat.xy).mul(0.5).add(0.5);
	material.blending = THREE.NoBlending;
	return material;
}

/** The normal of a visible surface from its x and y. It faces the camera. */
function unpackNormal(xy: THREE.Node<"vec2">) {
	return vec3(xy, sqrt(max(dot(xy, xy).oneMinus(), 0)));
}

/** Post-process material: writes `output` straight, no blending or depth. */
function createFullscreenMaterial(output: THREE.Node): THREE.NodeMaterial {
	const material = new THREE.NodeMaterial();
	material.fragmentNode = output;
	material.blending = THREE.NoBlending;
	material.depthTest = false;
	material.depthWrite = false;
	return material;
}

function createTargets(
	width: number,
	height: number,
	largeWidth: number,
	largeHeight: number,
) {
	const depthTexture = new THREE.DepthTexture(largeWidth, largeHeight);
	const mask = () =>
		new THREE.RenderTarget(largeWidth, largeHeight, {
			format: THREE.RedFormat,
			minFilter: THREE.LinearFilter,
			magFilter: THREE.LinearFilter,
			depthBuffer: false,
		});
	return {
		normal: new THREE.RenderTarget(largeWidth, largeHeight, {
			minFilter: THREE.NearestFilter,
			magFilter: THREE.NearestFilter,
			depthTexture,
		}),
		shadow: new THREE.RenderTarget(largeWidth, largeHeight, {
			minFilter: THREE.LinearFilter,
			magFilter: THREE.LinearFilter,
			depthTexture,
		}),
		edge: mask(),
		rowDistance: mask(),
		line: mask(),
		output: new THREE.RenderTarget(width, height, {
			minFilter: THREE.NearestFilter,
			magFilter: THREE.NearestFilter,
			depthBuffer: false,
		}),
	};
}

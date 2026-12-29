import * as THREE from "three/webgpu";
import { LineartPipeline } from "./lineart/LineartPipeline";
import { GLBMeshCache } from "./runtime/GLBMeshCache";
import {
	applyTransform3D,
	buildPrimitiveObject,
	buildShadowRig,
	DEFAULT_SHADOW_LIGHT_DIR,
	disposeObject3D,
	SHADOW_CATCHER_LAYER,
	type ShadowRig,
	setShadowLightDir,
} from "./runtime/primitives";
import {
	SceneInstanceStore,
	type SceneRuntimeAdapter,
} from "./runtime/SceneInstanceStore";
import { WorldGuides } from "./runtime/WorldGuides";
import {
	createDefaultLineart3DParams,
	type Scene3DViewWindow,
} from "./scene3dData";
import type { Scene3DCamera, Scene3DNode } from "./schema";
import type {
	Scene3DBounds,
	Scene3DBoundsRequest,
	Scene3DFileResolver,
	Scene3DRaycastRequest,
	Scene3DRenderRequest,
	Scene3DServiceApi,
} from "./types";
import type { IKRigData } from "./vrm/ikSolver";
import { toThreeVrmPose } from "./vrm/pose";
import { VRMFigureManager } from "./vrm/VRMFigureManager";

// Clip planes framed for room-scale scenes (1 unit = 1 m).
const CAMERA_NEAR = 0.05;
const CAMERA_FAR = 200;

/**
 * three.js runtime behind the Scene3DServiceApi boundary. Owns a single
 * WebGPURenderer on the device of the document. It draws every request into an
 * offscreen render target and copies that into a texture for the caller, so no
 * canvas is involved and the runtime also works outside a browser.
 */
export class Scene3DService implements Scene3DServiceApi {
	private rendererPromise: Promise<THREE.WebGPURenderer> | null = null;
	private rendererDevice: GPUDevice | undefined;
	private contextEpoch = 0;
	private assetsEpoch = 0;
	private lineartPipeline: LineartPipeline | null = null;
	private flatTarget: THREE.RenderTarget | null = null;
	private flatLight: THREE.HemisphereLight | null = null;
	private shadowRig: ShadowRig | null = null;
	private worldGuides: WorldGuides | null = null;
	private readonly vrmManager = new VRMFigureManager({
		onFigureLoaded: () => {
			// A figure arrived after its scene was already built/rendered:
			// bump the asset epoch (invalidates cached textures via hash) and
			// drop scene instances so the next sync rebuilds with the figure.
			this.assetsEpoch++;
			this.sceneStore.disposeAll();
		},
	});
	private readonly glbCache = new GLBMeshCache({
		onLoaded: () => {
			// Same flow as VRM figures: the async asset landed after its scene
			// was built — invalidate cached textures and rebuild instances.
			this.assetsEpoch++;
			this.sceneStore.disposeAll();
		},
	});
	private readonly adapter = new ThreeSceneAdapter(
		this.vrmManager,
		this.glbCache,
	);
	private readonly sceneStore = new SceneInstanceStore<
		THREE.Scene,
		THREE.Object3D
	>(this.adapter);

	public async renderScene(request: Scene3DRenderRequest): Promise<GPUTexture> {
		const { device } = request;
		const renderer = await this.ensureRenderer(device);

		this.adapter.setFileResolver(request.getFileBytes ?? null);
		const scene = this.sceneStore.sync(request.sceneId, request.nodes);
		this.pruneFigures(request.sceneId, request.nodes);
		const camera = createCamera(
			request.camera,
			request.window?.aspect ?? request.width / request.height,
		);
		if (request.window) applyViewWindow(camera, request.window);

		// Ground shadows without a floor node: an invisible catcher plane on
		// its own layer plus a shadow-casting key light steered by the request.
		this.shadowRig ??= buildShadowRig();
		setShadowLightDir(
			this.shadowRig.light,
			request.lightDir ?? DEFAULT_SHADOW_LIGHT_DIR,
		);
		scene.add(this.shadowRig.group);
		if (request.showsWorldGuides) {
			this.worldGuides ??= new WorldGuides();
			this.worldGuides.update(request);
			scene.add(this.worldGuides.group);
		}

		let target: THREE.RenderTarget;
		try {
			if (request.displayMode === "lineart") {
				this.lineartPipeline ??= new LineartPipeline();
				target = this.lineartPipeline.render(renderer, scene, camera, {
					width: request.width,
					height: request.height,
					rasterScale: request.rasterScale,
					params: request.lineart ?? createDefaultLineart3DParams(),
					cameraNear: CAMERA_NEAR,
					cameraFar: CAMERA_FAR,
				});
			} else {
				// Flat preview: Lambert materials + a hardcoded hemisphere light
				// (light editing is out of scope for the atari use case). The
				// camera additionally renders the shadow catcher's layer.
				this.flatLight ??= new THREE.HemisphereLight(0xffffff, 0x665f55, 3);
				scene.add(this.flatLight);
				camera.layers.enable(SHADOW_CATCHER_LAYER);
				target = this.ensureFlatTarget(request.width, request.height);
				renderer.setRenderTarget(target);
				renderer.render(scene, camera);
				camera.layers.disable(SHADOW_CATCHER_LAYER);
				scene.remove(this.flatLight);
			}
		} finally {
			scene.remove(this.shadowRig.group);
			if (this.worldGuides) scene.remove(this.worldGuides.group);
		}

		return copyTargetTexture(renderer, target, device);
	}

	public raycastNode(request: Scene3DRaycastRequest): string | null {
		const scene = this.sceneStore.sync(request.sceneId, request.nodes);
		this.pruneFigures(request.sceneId, request.nodes);
		const camera = createCamera(request.camera, request.aspect);

		const raycaster = new THREE.Raycaster();
		raycaster.setFromCamera(
			new THREE.Vector2(request.ndcX, request.ndcY),
			camera,
		);

		for (const hit of raycaster.intersectObjects(scene.children, true)) {
			// Walk up to the node root tagged by ThreeSceneAdapter.buildNode.
			let object: THREE.Object3D | null = hit.object;
			while (object) {
				const nodeId = object.userData.sceneNodeId;
				if (typeof nodeId === "string") return nodeId;
				object = object.parent;
			}
		}
		return null;
	}

	public getNodeBounds(request: Scene3DBoundsRequest): Scene3DBounds | null {
		const scene = this.sceneStore.sync(request.sceneId, request.nodes);
		const box = new THREE.Box3();
		for (const object of scene.children) {
			// Node roots are tagged by ThreeSceneAdapter.buildNode; the rest of
			// the scene (lights, the shadow catcher) is not part of any node.
			const nodeId = object.userData.sceneNodeId;
			if (typeof nodeId !== "string") continue;
			if (request.nodeId !== undefined && nodeId !== request.nodeId) continue;
			box.expandByObject(object);
		}
		if (box.isEmpty()) return null;
		return { min: box.min.toArray(), max: box.max.toArray() };
	}

	public getContextEpoch(): number {
		return this.contextEpoch;
	}

	public getAssetsEpoch(): number {
		return this.assetsEpoch;
	}

	public listPendingLoads(): readonly Promise<void>[] {
		return [
			...this.vrmManager.listPendingLoads(),
			...this.glbCache.listPendingLoads(),
		];
	}

	public getFigureRig(resourceUid: string): IKRigData | null {
		return this.vrmManager.getRig(resourceUid);
	}

	public disposeScene(sceneId: string): void {
		this.sceneStore.dispose(sceneId);
		this.vrmManager.disposeScene(sceneId);
	}

	public destroy(): void {
		this.sceneStore.disposeAll();
		this.vrmManager.disposeAll();
		this.glbCache.disposeAll();
		if (this.shadowRig) {
			disposeObject3D(this.shadowRig.group);
			this.shadowRig = null;
		}
		if (this.worldGuides) {
			disposeObject3D(this.worldGuides.group);
			this.worldGuides = null;
		}
		this.resetRenderer();
	}

	/** Free VRM instances for figure nodes removed from the scene. */
	private pruneFigures(sceneId: string, nodes: readonly Scene3DNode[]): void {
		const liveIds = new Set<string>();
		for (const node of nodes) {
			if (node.kind === "figure") liveIds.add(node.id);
		}
		this.vrmManager.retainForScene(sceneId, liveIds);
	}

	private resetRenderer(): void {
		this.lineartPipeline?.dispose();
		this.lineartPipeline = null;
		this.flatTarget?.dispose();
		this.flatTarget = null;
		const prev = this.rendererPromise;
		this.rendererPromise = null;
		this.rendererDevice = undefined;
		void prev?.then((renderer) => renderer.dispose()).catch(() => {});
	}

	private ensureRenderer(device: GPUDevice): Promise<THREE.WebGPURenderer> {
		if (this.rendererPromise && this.rendererDevice !== device) {
			this.contextEpoch++;
			this.resetRenderer();
		}
		if (!this.rendererPromise) {
			this.rendererDevice = device;
			this.rendererPromise = this.createRenderer(device);
		}
		return this.rendererPromise;
	}

	private async createRenderer(
		device: GPUDevice,
	): Promise<THREE.WebGPURenderer> {
		const renderer = new THREE.WebGPURenderer({
			// Without one the renderer builds a canvas through the page's
			// document, which a worker does not have.
			canvas: new OffscreenCanvas(1, 1),
			device,
			// Fixed byte output type keeps the renderer off navigator.gpu's
			// preferred canvas format query (there is no canvas).
			outputType: THREE.UnsignedByteType,
		});
		renderer.onDeviceLost = () => {
			// Renders issued on the lost device produced blank output under the
			// old epoch; the next request builds a fresh renderer and re-renders.
			this.contextEpoch++;
			if (this.rendererDevice === device) {
				this.resetRenderer();
			} else {
				renderer.dispose();
			}
		};
		renderer.setPixelRatio(1);
		renderer.setClearColor(0x000000, 0);
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = THREE.PCFSoftShadowMap;
		await renderer.init();
		return renderer;
	}

	private ensureFlatTarget(width: number, height: number): THREE.RenderTarget {
		if (this.flatTarget?.width === width && this.flatTarget.height === height) {
			return this.flatTarget;
		}
		this.flatTarget?.dispose();
		// sRGB target: the hardware applies the display transfer on write, the
		// same as the canvas output of a screen-space render.
		this.flatTarget = new THREE.RenderTarget(width, height, {
			samples: 4,
			colorSpace: THREE.SRGBColorSpace,
		});
		return this.flatTarget;
	}
}

// Helpers

/** Copy what was rendered into `target`, which the next render draws over. */
function copyTargetTexture(
	renderer: THREE.WebGPURenderer,
	target: THREE.RenderTarget,
	device: GPUDevice,
): GPUTexture {
	const { texture: source } = (
		renderer.backend as unknown as {
			get(texture: THREE.Texture): { texture: GPUTexture };
		}
	).get(target.texture);
	const { width, height, format } = source;
	const texture = device.createTexture({
		label: "3D Scene Picture",
		size: { width, height },
		format,
		usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
	});
	const encoder = device.createCommandEncoder({ label: "3D Scene Picture" });
	encoder.copyTextureToTexture(
		{ texture: source },
		{ texture },
		{ width, height },
	);
	device.queue.submit([encoder.finish()]);
	return texture;
}

class ThreeSceneAdapter
	implements SceneRuntimeAdapter<THREE.Scene, THREE.Object3D>
{
	private fileResolver: Scene3DFileResolver | null = null;

	public constructor(
		private readonly vrmManager: VRMFigureManager,
		private readonly glbCache: GLBMeshCache,
	) {}

	/** Byte access for figure files, taken from the current render request. */
	public setFileResolver(resolver: Scene3DFileResolver | null): void {
		this.fileResolver = resolver;
	}

	public createScene(): THREE.Scene {
		return new THREE.Scene();
	}

	public buildNode(node: Scene3DNode): THREE.Object3D | null {
		const object = this.buildNodeObject(node);
		if (object) object.userData.sceneNodeId = node.id;
		return object;
	}

	public addToScene(scene: THREE.Scene, object: THREE.Object3D): void {
		scene.add(object);
	}

	public removeFromScene(scene: THREE.Scene, object: THREE.Object3D): void {
		scene.remove(object);
	}

	public disposeNodeObject(object: THREE.Object3D): void {
		// Figure containers only borrow the cached VRM scene — detach it so
		// the shared model's GPU resources survive node rebuilds.
		const vrmScene = object.userData.vrmScene as THREE.Object3D | undefined;
		if (vrmScene) {
			object.remove(vrmScene);
			return;
		}
		// GLB clones share geometry/materials with the parse cache — the
		// shared resources are freed in GLBMeshCache.disposeAll instead.
		if (object.userData.glbInstance) return;
		disposeObject3D(object);
	}

	public disposeScene(scene: THREE.Scene): void {
		scene.clear();
	}

	private buildNodeObject(node: Scene3DNode): THREE.Object3D | null {
		switch (node.kind) {
			case "primitive":
				return buildPrimitiveObject(node);
			case "figure":
				return this.buildFigureObject(node);
			case "mesh":
				return this.buildMeshObject(node);
		}
	}

	private buildMeshObject(
		node: Extract<Scene3DNode, { kind: "mesh" }>,
	): THREE.Object3D | null {
		this.glbCache.requestLoad(
			node.resourceUid,
			this.fileResolver?.(node.resourceUid) ?? null,
		);
		const instance = this.glbCache.getInstance(node.resourceUid);
		// Still parsing (or failed): nothing to place. onLoaded rebuilds the
		// scene once the model arrives.
		if (!instance) return null;

		const container = new THREE.Group();
		applyTransform3D(container, node.transform);
		container.add(instance);
		container.userData.glbInstance = true;
		return container;
	}

	private buildFigureObject(
		node: Extract<Scene3DNode, { kind: "figure" }>,
	): THREE.Object3D | null {
		// Per-node instances: the same resourceUid parses once per figure
		// node so multiple figures sharing a model coexist in the scene.
		this.vrmManager.requestLoad(
			node.id,
			node.resourceUid,
			this.fileResolver?.(node.resourceUid) ?? null,
		);
		const vrm = this.vrmManager.getLoaded(node.id);
		// Still loading (or failed): nothing to place. onFigureLoaded will
		// rebuild the scene once the model arrives.
		if (!vrm) return null;

		// Figures ground themselves via the shadow rig (idempotent on the
		// shared scene across node rebuilds).
		vrm.scene.traverse((child) => {
			if ((child as THREE.Mesh).isMesh) child.castShadow = true;
		});

		const container = new THREE.Group();
		applyTransform3D(container, node.transform);

		vrm.humanoid.resetNormalizedPose();
		vrm.humanoid.setNormalizedPose(toThreeVrmPose(node.pose));
		vrm.humanoid.update();

		container.add(vrm.scene);
		container.userData.vrmScene = vrm.scene;
		return container;
	}
}

function createCamera(
	view: Scene3DCamera,
	aspect: number,
): THREE.PerspectiveCamera | THREE.OrthographicCamera {
	const camera =
		view.projection === "orthographic"
			? createOrthographicCamera(view, aspect)
			: new THREE.PerspectiveCamera(
					view.fovDeg,
					aspect,
					CAMERA_NEAR,
					CAMERA_FAR,
				);
	camera.position.set(...view.position);
	if (view.up) camera.up.set(...view.up);
	camera.lookAt(new THREE.Vector3(...view.target));
	camera.updateMatrixWorld();
	return camera;
}

/** Narrow or widen the camera's frustum to the given part of its full view. */
function applyViewWindow(
	camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
	window: Scene3DViewWindow,
): void {
	// setViewOffset measures from the top-left of a full view it takes the
	// aspect from, so the NDC window is restated in a 2·aspect × 2 view.
	camera.setViewOffset(
		2 * window.aspect,
		2,
		(window.minX + 1) * window.aspect,
		1 - window.maxY,
		(window.maxX - window.minX) * window.aspect,
		window.maxY - window.minY,
	);
}

function createOrthographicCamera(
	view: Scene3DCamera,
	aspect: number,
): THREE.OrthographicCamera {
	const height = view.orthoHeight ?? 2;
	const width = height * aspect;
	return new THREE.OrthographicCamera(
		-width / 2,
		width / 2,
		height / 2,
		-height / 2,
		CAMERA_NEAR,
		CAMERA_FAR,
	);
}

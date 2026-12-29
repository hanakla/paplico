import type { Vec3 } from "@paplico/core/schema";
import type { Scene3DViewWindow } from "./scene3dData";
import type { Lineart3DParams, Scene3DCamera, Scene3DNode } from "./schema";
import type { IKRigData } from "./vrm/ikSolver";

/** Resolves a binary DocumentResource's bytes for 3D nodes (VRM/GLB). */
export type Scene3DFileResolver = (resourceUid: string) => Uint8Array | null;

/** Inputs for a single scene view render. Sizes are in physical pixels. */
export interface Scene3DRenderRequest {
	sceneId: string;
	nodes: readonly Scene3DNode[];
	camera: Scene3DCamera;
	displayMode: "lineart" | "flat";
	/** Undefined falls back to the factory default lineart parameters. */
	lineart?: Lineart3DParams;
	/** Direction toward the shadow-casting key light. Undefined = default. */
	lightDir?: Vec3;
	width: number;
	height: number;
	/** Absent = the camera's full view, whose aspect is width / height. */
	window?: Scene3DViewWindow;
	/** Rasterization scale (texels per world px). Scales the lineart edge
	 *  kernel radius so line weight stays constant in world space. */
	rasterScale: number;
	/** Draw the world axes and the grid of the floor behind the objects. */
	showsWorldGuides: boolean;
	/** Byte access for figure node files; absent = figures render empty. */
	getFileBytes?: Scene3DFileResolver;
	/** The device that draws the document. The picture is made on it. */
	device: GPUDevice;
}

/** Inputs for picking a scene node through a camera view. */
export interface Scene3DRaycastRequest {
	sceneId: string;
	nodes: readonly Scene3DNode[];
	camera: Scene3DCamera;
	/** Pick point in normalized device coordinates (-1..1, Y up). */
	ndcX: number;
	ndcY: number;
	/** Aspect ratio (width / height) of the viewing element rect. */
	aspect: number;
}

/** Axis-aligned box in scene space (meters). */
export interface Scene3DBounds {
	min: Vec3;
	max: Vec3;
}

/** Which nodes of a scene to measure. */
export interface Scene3DBoundsRequest {
	sceneId: string;
	nodes: readonly Scene3DNode[];
	/** Measure this node alone. Absent = every node of the scene. */
	nodeId?: string;
}

/**
 * Boundary interface of the lazily-loaded three.js runtime.
 *
 * Signatures must not expose three.js types — callers (renderer, tools)
 * stay off the heavy chunk and are tested against fakes of this interface.
 */
export interface Scene3DServiceApi {
	/**
	 * Render a scene view into a texture of its own, which the caller destroys.
	 * It holds premultiplied alpha and can be copied from.
	 */
	renderScene(request: Scene3DRenderRequest): Promise<GPUTexture>;
	/** Pick the front-most scene node under an NDC point, or null. */
	raycastNode(request: Scene3DRaycastRequest): string | null;
	/**
	 * The box around the requested nodes as they are built, or null while
	 * none of them has geometry (e.g. a figure that is still loading).
	 */
	getNodeBounds(request: Scene3DBoundsRequest): Scene3DBounds | null;
	/**
	 * Monotonic GPU-device-loss epoch. Included in texture hashes so a lost
	 * device invalidates every cached Scene3D texture.
	 */
	getContextEpoch(): number;
	/**
	 * Monotonic async-asset epoch, bumped when a VRM figure finishes loading.
	 * Included in texture hashes so pending figures re-render on arrival.
	 */
	getAssetsEpoch(): number;
	/** Figures and models on their way. Each resolves also when its load failed. */
	listPendingLoads(): readonly Promise<void>[];
	/**
	 * Normalized rest-rig of a loaded VRM figure (for pose handles / IK).
	 * Null until the figure's first render has loaded it.
	 */
	getFigureRig(resourceUid: string): IKRigData | null;
	/** Drop the runtime scene instance for a scene definition. */
	disposeScene(sceneId: string): void;
	destroy(): void;
}

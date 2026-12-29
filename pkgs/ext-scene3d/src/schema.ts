import type { CustomElement, JsonValue } from "@paplico/core/custom-element";
import type { Color, Vec3 } from "@paplico/core/schema";

// What a document stores of a 3D scene.

/** `CustomElement.customType` of a 3D scene, and the name of its tool. */
export const SCENE3D_TYPE = "paplico/scene3d";

/** A custom element that shows a 3D scene through a camera of its own.
 *  `sharedDataId` names the scene, which several elements can show. */
export interface Scene3DElement extends CustomElement {
	customType: typeof SCENE3D_TYPE;
	sharedDataId: string;
	data: Record<string, JsonValue> & Scene3DElementData;
}

/** `CustomElement.data` of a 3D scene. */
export type Scene3DElementData = {
	camera: Scene3DCamera;
	displayMode: "lineart" | "flat";
	lineart?: Lineart3DParams;
	/** Direction toward the light that casts the shadows, in scene space. */
	lightDir?: Vec3;
};

/** A shared 3D scene in `Document.customElementSharedData`. */
export interface Scene3DDef {
	id: string;
	name?: string;
	nodes: Scene3DNode[];
}

export type Scene3DNode =
	| {
			id: string;
			kind: "primitive";
			shape: Scene3DPrimitiveShape;
			transform: Transform3D;
			/** Shape-specific size overrides (meters). Defaults applied per shape. */
			params?: Record<string, number>;
	  }
	| {
			id: string;
			kind: "figure";
			/** Uid of a VRM file in `Document.resources`. */
			resourceUid: string;
			transform: Transform3D;
			pose: VRMPoseData;
	  }
	| {
			id: string;
			kind: "mesh";
			/** Uid of a GLB file in `Document.resources`. */
			resourceUid: string;
			transform: Transform3D;
	  };

export type Scene3DPrimitiveShape =
	| "box"
	| "sphere"
	| "cylinder"
	| "cone"
	| "plane";

export type Scene3DCamera = {
	projection: "perspective" | "orthographic";
	position: Vec3;
	target: Vec3;
	up?: Vec3;
	/** Vertical field of view in degrees (perspective projection). */
	fovDeg: number;
	/** Visible world height in meters (orthographic projection). */
	orthoHeight?: number;
};

/** How the lineart view draws its lines. */
export type Lineart3DParams = {
	/** Width of every line, in pixels of the canvas at 100%. */
	lineWidthPx: number;
	/** Step in depth that ends a surface, as a share of its distance. */
	depthEdgeThreshold: number;
	/** A surface that folds more sharply than this gets a line. */
	creaseAngleDeg: number;
	color?: Color;
};

/** Quaternion, [x, y, z, w]. */
export type Quat = [x: number, y: number, z: number, w: number];

/** World unit: 1 unit = 1 meter, as in VRM and glTF. */
export type Transform3D = {
	position: Vec3;
	rotation: Quat;
	scale: Vec3;
};

/**
 * Pose stored relative to the rest pose, as a sparse dictionary keyed by
 * VRM normalized bone name. Normalized poses are T-pose relative, so a pose
 * can be transplanted between different VRM models.
 */
export type VRMPoseData = {
	bones: Record<string, Quat>;
	hipsPosition?: Vec3;
};

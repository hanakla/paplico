import type {
	CustomElement,
	CustomElementSharedData,
} from "@paplico/core/custom-element";
import type { Vec3 } from "@paplico/core/schema";
import {
	type Lineart3DParams,
	type Quat,
	SCENE3D_TYPE,
	type Scene3DCamera,
	type Scene3DDef,
	type Scene3DElement,
	type Scene3DElementData,
	type Scene3DNode,
	type Scene3DPrimitiveShape,
} from "./schema";

/**
 * The part of a camera's view to render, in the NDC of the full view (-1..1,
 * Y up). It may reach past the full view, which renders the scene around it.
 */
export type Scene3DViewWindow = {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	/** Aspect ratio (width / height) of the full view. */
	aspect: number;
};

export type Scene3DViewArea = {
	window: Scene3DViewWindow;
	/** Where the picture belongs, in the space of the edited element. */
	rect: Pick<CustomElement, "x" | "y" | "width" | "height">;
};

/** What a picture is drawn from: the stored data, and the area of an editor view. */
export type Scene3DPictureData = Scene3DElementData & {
	/** Shows this part of the camera's view instead of the view that fills the
	 *  element. Only the view of the scene editor has it. */
	view?: Scene3DViewArea;
};

/** `element` can also be a read-only snapshot of one. */
export function isScene3DElement(
	element: { readonly type: string } | null | undefined,
): element is Scene3DElement {
	if (element?.type !== "custom") return false;
	const { customType, sharedDataId, data } = element as CustomElement;
	return (
		customType === SCENE3D_TYPE &&
		sharedDataId !== undefined &&
		parseScene3DElementData(data) !== null
	);
}

/** Check data that may come from a file or a peer. Null when it cannot be drawn. */
export function parseScene3DElementData(
	data: unknown,
): Scene3DPictureData | null {
	if (!isRecord(data)) return null;
	const { camera, displayMode, lineart, lightDir, view } = data;
	if (!isCamera(camera)) return null;
	if (displayMode !== "lineart" && displayMode !== "flat") return null;
	return {
		camera,
		displayMode,
		...(isLineartParams(lineart) && { lineart }),
		...(isNumbers<Vec3>(lightDir, 3) && { lightDir }),
		...(isViewArea(view) && { view }),
	};
}

/** The scene that `shared` holds. Null when it is not one. Nodes that cannot be
 *  built are left out. */
export function parseScene3DDef(
	shared: CustomElementSharedData | null | undefined,
): Scene3DDef | null {
	if (shared?.customType !== SCENE3D_TYPE) return null;
	const { nodes } = shared.data;
	if (!Array.isArray(nodes)) return null;
	return {
		id: shared.id,
		...(shared.name !== undefined && { name: shared.name }),
		nodes: nodes.filter(isScene3DNode),
	};
}

/** Uids of the files that `nodes` show, for `CustomElementSharedData.resourceUids`. */
export function listNodeResourceUids(nodes: readonly Scene3DNode[]): string[] {
	return [
		...new Set(
			nodes.flatMap((node) => ("resourceUid" in node ? node.resourceUid : [])),
		),
	];
}

/** Oblique overhead view framed for human-scale scenes. */
export function createDefaultScene3DCamera(): Scene3DCamera {
	return {
		projection: "perspective",
		position: [4, 3, 6],
		target: [0, 1, 0],
		fovDeg: 50,
	};
}

/** Visually tuned starting values for the lineart edge detection. */
export function createDefaultLineart3DParams(): Lineart3DParams {
	return {
		lineWidthPx: 1.5,
		depthEdgeThreshold: 0.02,
		normalEdgeThreshold: 0.4,
		creaseAngleDeg: 40,
		color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
	};
}

// Helpers

const PRIMITIVE_SHAPES: ReadonlySet<unknown> = new Set<Scene3DPrimitiveShape>([
	"box",
	"sphere",
	"cylinder",
	"cone",
	"plane",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumbers<T extends number[]>(
	value: unknown,
	length: T["length"],
): value is T {
	return (
		Array.isArray(value) &&
		value.length === length &&
		value.every(Number.isFinite)
	);
}

function isCamera(value: unknown): value is Scene3DCamera {
	return (
		isRecord(value) &&
		(value.projection === "perspective" ||
			value.projection === "orthographic") &&
		isNumbers<Vec3>(value.position, 3) &&
		isNumbers<Vec3>(value.target, 3) &&
		(value.up === undefined || isNumbers<Vec3>(value.up, 3)) &&
		Number.isFinite(value.fovDeg) &&
		(value.orthoHeight === undefined || Number.isFinite(value.orthoHeight))
	);
}

function isLineartParams(value: unknown): value is Lineart3DParams {
	return (
		isRecord(value) &&
		Number.isFinite(value.lineWidthPx) &&
		Number.isFinite(value.depthEdgeThreshold) &&
		Number.isFinite(value.normalEdgeThreshold) &&
		Number.isFinite(value.creaseAngleDeg)
	);
}

function isViewArea(value: unknown): value is Scene3DViewArea {
	if (!isRecord(value)) return false;
	const { window, rect } = value;
	return (
		isRecord(window) &&
		["minX", "minY", "maxX", "maxY", "aspect"].every((key) =>
			Number.isFinite(window[key]),
		) &&
		isRecord(rect) &&
		["x", "y", "width", "height"].every((key) => Number.isFinite(rect[key]))
	);
}

function isScene3DNode(value: unknown): value is Scene3DNode {
	if (!isRecord(value) || typeof value.id !== "string") return false;
	const { transform } = value;
	if (
		!isRecord(transform) ||
		!isNumbers<Vec3>(transform.position, 3) ||
		!isNumbers<Quat>(transform.rotation, 4) ||
		!isNumbers<Vec3>(transform.scale, 3)
	) {
		return false;
	}
	switch (value.kind) {
		case "primitive":
			return PRIMITIVE_SHAPES.has(value.shape);
		case "figure":
			return (
				typeof value.resourceUid === "string" &&
				isRecord(value.pose) &&
				isRecord(value.pose.bones)
			);
		case "mesh":
			return typeof value.resourceUid === "string";
		default:
			return false;
	}
}

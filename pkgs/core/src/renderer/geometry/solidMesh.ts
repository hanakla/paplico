import type {
	CubicBezierSegment,
	Extrude3DParams,
	Revolve3DParams,
	Solid3DBaseParams,
} from "../../schema";
import { buildExtrudeMesh, type ExtrudeMeshData } from "./extrudeMesh";
import { buildRevolveMesh } from "./revolveMesh";

/** What sets one kind of 3D solid apart. The rest of the drawing only reads
 *  `Solid3DBaseParams`. */
export interface SolidMeshBuilder {
	/** False when the params make no solid. */
	isEnabled(params: Solid3DBaseParams): boolean;
	/** Hash of the params that shape the mesh. Rotation, light and material stay
	 *  out, so that a change of them reuses the mesh. */
	meshParamsHash(params: Solid3DBaseParams): string;
	/** Build the mesh, whose positions are relative to its center so that large
	 *  world coordinates keep their depth bits. Null on degenerate input. */
	buildMesh(args: {
		segments: CubicBezierSegment[];
		params: Solid3DBaseParams;
		tolerance: number;
		uvInset: number;
	}): ExtrudeMeshData | null;
}

/** The kinds of 3D solids, by the processor of their filter. */
export const SOLID_MESH_BUILDERS = {
	extrude3d: {
		isEnabled: (params) => (params as Extrude3DParams).depth > 0,
		meshParamsHash: (params) => {
			const { depth, bevel } = params as Extrude3DParams;
			return `${depth}:${bevel?.size ?? 0}`;
		},
		buildMesh: ({ params, ...args }) => {
			const { depth, bevel } = params as Extrude3DParams;
			return buildExtrudeMesh({
				...args,
				depth,
				bevelSize: bevel?.size ?? 0,
				rebaseToCenter: true,
			});
		},
	},
	revolve3d: {
		isEnabled: (params) => (params as Revolve3DParams).angleDeg > 0,
		meshParamsHash: (params) => {
			const { angleDeg, offset, axis, cap } = params as Revolve3DParams;
			return `r:${angleDeg}:${offset}:${axis}:${cap}`;
		},
		buildMesh: ({ params, ...args }) => {
			const { angleDeg, offset, axis, cap } = params as Revolve3DParams;
			return buildRevolveMesh({
				...args,
				angleDeg,
				offset,
				axis,
				cap,
				rebaseToCenter: true,
			});
		},
	},
} satisfies Record<string, SolidMeshBuilder>;

export type Solid3DProcessor = keyof typeof SOLID_MESH_BUILDERS;

/** Whether the renderer draws the filter as a solid, in place of the fills and
 *  strokes of the element. */
export function isSolid3DProcessor(
	processor: string,
): processor is Solid3DProcessor {
	return Object.hasOwn(SOLID_MESH_BUILDERS, processor);
}

import {
	type BoundingBox,
	type CubicBezierSegment,
	colorToRawRGBA,
	type Material3D,
	type RawRGBA,
	type Solid3DBaseParams,
	type Vec3,
} from "../../../schema";
import type { Mat4 } from "../../../utils/geometry/space/mat4";
import type { ExtrudeMeshData } from "../../geometry/extrudeMesh";
import type { SolidMeshBuilder } from "../../geometry/solidMesh";
import { MeshLitPass, type MeshPassGeometry } from "../00_gpu/MeshLitPass";
import {
	type BlitQuad,
	type BlitUVRect,
	createBorrowedTextureRef,
	type RenderSurface,
	type TextureRef,
} from "../00_gpu/RenderSurface";
import {
	getBytesPerTexel,
	quantizeSize,
	type TexturePool,
} from "../00_gpu/TexturePool";
import type {
	AppearanceCache,
	AppearanceCacheEntry,
} from "../01_caches/AppearanceCache";

/**
 * The mesh of a solid, with the textures that it was last rendered into. `hash`
 * covers what shapes the mesh and alone decides whether it is rebuilt.
 * `renderHash` tells what the textures show.
 */
export interface SolidMeshEntry extends AppearanceCacheEntry {
	readonly geometry: MeshPassGeometry;
	readonly bounds2d: ExtrudeMeshData["bounds2d"];
	readonly bounds3d: ExtrudeMeshData["bounds3d"];
	renderHash?: string;
	colorTexture?: GPUTexture;
	normalTexture?: GPUTexture | null;
}

/** How a solid is projected, and the texels that it is rendered into. */
export interface SolidProjection {
	readonly model: Mat4;
	readonly mvp: Mat4;
	readonly bounds: BoundingBox;
	readonly width: number;
	readonly height: number;
}

/** A tiled surface pattern that a material samples. */
export interface SolidPattern {
	readonly texture: GPUTexture;
	readonly tileWorldSize: { readonly width: number; readonly height: number };
	readonly revision: number | string;
}

/** What a mesh is rendered with. */
export interface SolidMeshBake {
	readonly mesh: SolidMeshEntry;
	readonly projection: SolidProjection;
	/** World corners (TL, TR, BR, BL) when the element has a transform. */
	readonly quad?: BlitQuad;
	readonly material: Material3D;
	readonly baseColor: RawRGBA;
	readonly pattern: SolidPattern | null;
	readonly bakeKey: string;
	/** Bake the normals that refraction reads. */
	readonly needsNormal: boolean;
}

/** A rendered solid. Its textures belong to the cache and must not be written. */
export interface BakedSolid {
	readonly texture: TextureRef;
	/** Used part of the texture, whose size the pool rounds up. */
	readonly uvRect: BlitUVRect;
	/** Projected bounds before the transform of the element. */
	readonly bounds: BoundingBox;
	/** World corners (TL, TR, BR, BL) when the element has a transform. */
	readonly quad?: BlitQuad;
	/** Changes with everything that the texture shows, for what is made from it. */
	readonly contentHash: string;
	/** What glass bends the picture beneath it by. */
	readonly refraction?: {
		readonly normalTexture: TextureRef;
		readonly ior: number;
		readonly refractScale: number;
		readonly aberration: number;
	};
}

interface SolidBakeTextures {
	readonly color: GPUTexture;
	readonly normal: GPUTexture | null;
}

/** Flattening tolerance at bucket 1 (world units). */
const BASE_FLATTEN_TOLERANCE = 0.25;
// Glass distortion tuning. The offset is a screen-uv fraction of the region;
// the blur sigma is in region texels. Tuned on device.
const REFRACTION_OFFSET_SCALE = 0.02;
const ABERRATION_SCALE = 0.5;

/** What shapes the mesh of a solid besides its outline. */
export function getSolidMeshSettings(
	meshBuilder: SolidMeshBuilder,
	params: Solid3DBaseParams,
	rasterScale: number,
): { meshParamsHash: string; toleranceBucket: number; uvInset: number } {
	return {
		meshParamsHash: meshBuilder.meshParamsHash(params),
		toleranceBucket: Math.min(
			Math.max(2 ** Math.ceil(Math.log2(rasterScale)), 0.25),
			4,
		),
		// Pull wall/bevel UV samples ~1.5 bake texels inside the outline so
		// they read the fill color instead of its antialiased coverage edge.
		uvInset: 1.5 / rasterScale,
	};
}

/**
 * The mesh of one solid, built when `hash` changed. The hash covers the outline
 * and `getSolidMeshSettings`. Rotation, light and transform stay out of it, so
 * turning or moving a solid reuses the mesh. Null when nothing is left to draw.
 */
export function getOrBuildSolidMesh(
	device: GPUDevice,
	cache: AppearanceCache,
	elementId: string,
	appearanceUid: string,
	hash: string,
	meshBuilder: SolidMeshBuilder,
	segments: CubicBezierSegment[],
	params: Solid3DBaseParams,
	{
		toleranceBucket,
		uvInset,
	}: Pick<
		ReturnType<typeof getSolidMeshSettings>,
		"toleranceBucket" | "uvInset"
	>,
): SolidMeshEntry | null {
	const cached = cache.get(elementId, appearanceUid) as
		| SolidMeshEntry
		| undefined;
	if (cached?.hash === hash) return cached;

	const mesh = meshBuilder.buildMesh({
		segments,
		params,
		tolerance: BASE_FLATTEN_TOLERANCE / toleranceBucket,
		uvInset,
	});
	if (!mesh) return null;

	const vertexBuffer = device.createBuffer({
		label: "Extrude Mesh Vertices",
		size: mesh.vertices.byteLength,
		usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices);
	const indexBuffer = device.createBuffer({
		label: "Extrude Mesh Indices",
		size: mesh.indices.byteLength,
		usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(indexBuffer, 0, mesh.indices);

	const entry: SolidMeshEntry = {
		hash,
		geometry: {
			vertexBuffer,
			indexBuffer,
			indexCount: mesh.indices.length,
		},
		bounds2d: mesh.bounds2d,
		bounds3d: mesh.bounds3d,
		// Several texture pools draw one document and share this entry, so its
		// textures belong to no pool. They are read when the entry goes away,
		// because each new bake replaces them.
		get bytes() {
			return (
				vertexBuffer.size +
				indexBuffer.size +
				countTextureBytes(entry.colorTexture) +
				countTextureBytes(entry.normalTexture)
			);
		},
		destroy: () => {
			vertexBuffer.destroy();
			indexBuffer.destroy();
			entry.colorTexture?.destroy();
			entry.normalTexture?.destroy();
		},
	};
	cache.set(elementId, appearanceUid, entry);
	return entry;
}

/** Whether the textures of the mesh show `bakeKey` and hold the normals that are
 *  needed. */
export function hasCurrentBake(
	mesh: SolidMeshEntry,
	bakeKey: string,
	needsNormal: boolean,
): boolean {
	return getCurrentBake(mesh, bakeKey, needsNormal) !== null;
}

/**
 * Render a solid, or reuse the textures that its mesh holds. `albedo` is the
 * flat look of its surface. Textures that are replaced are pushed to
 * `replacedTextures`, to be destroyed after the submit.
 */
export function bakeSolidMesh(
	meshPass: MeshLitPass,
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	bake: SolidMeshBake,
	albedo: RenderSurface | null,
	replacedTextures: GPUTexture[],
): BakedSolid {
	const { mesh, projection, material, bakeKey, needsNormal } = bake;
	const { color, normal } =
		getCurrentBake(mesh, bakeKey, needsNormal) ??
		renderSolid(
			meshPass,
			device,
			encoder,
			texturePool,
			bake,
			albedo,
			replacedTextures,
		);
	return {
		texture: createBorrowedTextureRef(color, "appearance-cache"),
		uvRect: {
			minU: 0,
			minV: 0,
			maxU: projection.width / color.width,
			maxV: projection.height / color.height,
		},
		bounds: projection.bounds,
		quad: bake.quad,
		contentHash: `${mesh.hash}::${bakeKey}`,
		...(needsNormal &&
			normal && {
				refraction: {
					normalTexture: createBorrowedTextureRef(normal, "appearance-cache"),
					ior: material.refraction ?? 1,
					refractScale:
						((material.refraction ?? 1) - 1) *
						(material.thickness ?? 10) *
						REFRACTION_OFFSET_SCALE,
					aberration: (material.aberration ?? 0) * ABERRATION_SCALE,
				},
			}),
	};
}

function renderSolid(
	meshPass: MeshLitPass,
	device: GPUDevice,
	encoder: GPUCommandEncoder,
	texturePool: TexturePool,
	{ mesh, projection, material, baseColor, pattern, ...bake }: SolidMeshBake,
	albedo: RenderSurface | null,
	replacedTextures: GPUTexture[],
): SolidBakeTextures {
	// The mesh pass takes its multisampled attachments from the pool at the
	// size of these textures, so they need a size that the pool hands out.
	const size = {
		width: quantizeSize(projection.width),
		height: quantizeSize(projection.height),
	};
	const color = device.createTexture({
		label: "Solid 3D Color",
		size,
		format: meshPass.colorFormat,
		usage:
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC,
	});
	const normal = bake.needsNormal
		? device.createTexture({
				label: "Solid 3D Normal",
				size,
				format: MeshLitPass.NORMAL_FORMAT,
				usage:
					GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
			})
		: null;
	encodeMesh(
		encoder,
		meshPass,
		texturePool,
		color,
		normal,
		mesh.geometry,
		projection,
		baseColor,
		material,
		albedo && {
			texture: albedo.texture.texture,
			uvRect: albedo.placement.uvRect,
		},
		pattern,
	);
	if (mesh.colorTexture) replacedTextures.push(mesh.colorTexture);
	if (mesh.normalTexture) replacedTextures.push(mesh.normalTexture);
	mesh.renderHash = bake.bakeKey;
	mesh.colorTexture = color;
	mesh.normalTexture = normal;
	return { color, normal };
}

function encodeMesh(
	encoder: GPUCommandEncoder,
	meshPass: MeshLitPass,
	texturePool: TexturePool,
	colorTexture: GPUTexture,
	normalTexture: GPUTexture | null,
	geometry: MeshPassGeometry,
	projection: SolidProjection,
	baseColor: RawRGBA,
	material: Material3D,
	albedo: { texture: GPUTexture; uvRect: BlitUVRect } | null,
	patternTile: SolidPattern | null,
): void {
	const { pattern } = material;
	const lightColor = material.lightColor
		? colorToRawRGBA(material.lightColor)
		: null;
	const shadowColor = material.shadowColor
		? colorToRawRGBA(material.shadowColor)
		: null;
	const fresnelColor = material.fresnelColor
		? colorToRawRGBA(material.fresnelColor)
		: null;
	meshPass.encodePass(
		encoder,
		texturePool,
		colorTexture,
		{ width: projection.width, height: projection.height },
		geometry,
		{
			mvp: projection.mvp,
			model: projection.model,
			baseColor: [baseColor.r, baseColor.g, baseColor.b, baseColor.a],
			lightDir: normalizeLightDir(material.lightDir),
			...(lightColor && {
				lightColor: [
					lightColor.r,
					lightColor.g,
					lightColor.b,
					lightColor.a,
				] satisfies [number, number, number, number],
			}),
			...(shadowColor && {
				shadowColor: [
					shadowColor.r,
					shadowColor.g,
					shadowColor.b,
					shadowColor.a,
				] satisfies [number, number, number, number],
			}),
			shadingMode:
				material.shading === "flat"
					? 0
					: material.shading === "lambert"
						? 1
						: material.shading === "blinn-phong"
							? 2
							: 3,
			specularPower: material.specularPower ?? 32,
			pbr: {
				roughness: material.roughness ?? 0.5,
				metalness: material.metalness ?? 0,
				reflectivity: material.reflectivity ?? 0,
				glass: material.glass ?? 0,
			},
			...(material.fresnelEnabled && {
				fresnel: {
					color: (fresnelColor
						? [fresnelColor.r, fresnelColor.g, fresnelColor.b]
						: [1, 1, 1]) satisfies [number, number, number],
					bias: material.fresnelBias ?? 0,
					scale: material.fresnelScale ?? 1,
					intensity: material.fresnelIntensity ?? 1,
					factor: material.fresnelFactor ?? 5,
				},
			}),
			...(albedo && {
				fillTexture: albedo.texture,
				texUvRect: [
					albedo.uvRect.minU,
					albedo.uvRect.minV,
					albedo.uvRect.maxU,
					albedo.uvRect.maxV,
				] satisfies [number, number, number, number],
			}),
			...(patternTile &&
				pattern && {
					patternTexture: patternTile.texture,
					patternInvTile: [
						invTileSize(patternTile.tileWorldSize.width * pattern.scaleX),
						invTileSize(patternTile.tileWorldSize.height * pattern.scaleY),
					] satisfies [number, number],
					patternRotation: pattern.rotation,
					patternOffset: [pattern.offsetX, pattern.offsetY] satisfies [
						number,
						number,
					],
					patternOpacity: material.patternOpacity ?? 1,
				}),
		},
		normalTexture,
	);
}

/** The bake that `mesh` holds, when it was rendered for `bakeKey` and has the
 *  normals that are needed. */
function getCurrentBake(
	{ renderHash, colorTexture, normalTexture = null }: SolidMeshEntry,
	bakeKey: string,
	needsNormal: boolean,
): SolidBakeTextures | null {
	if (renderHash !== bakeKey || !colorTexture) return null;
	if (needsNormal && !normalTexture) return null;
	return { color: colorTexture, normal: normalTexture };
}

function countTextureBytes(texture: GPUTexture | null | undefined): number {
	return texture
		? texture.width * texture.height * getBytesPerTexel(texture.format)
		: 0;
}

function normalizeLightDir(dir: Vec3): [number, number, number] {
	const len = Math.hypot(dir[0], dir[1], dir[2]);
	if (len < 1e-9) return [0, 0, 1];
	return [dir[0] / len, dir[1] / len, dir[2] / len];
}

/** Inverse of an effective tile size (0 for degenerate sizes = no tiling). */
function invTileSize(size: number): number {
	return size > 0 ? 1 / size : 0;
}

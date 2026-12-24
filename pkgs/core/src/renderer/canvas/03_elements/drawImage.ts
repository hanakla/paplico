import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	clampImageCornerRadii,
	hasImageCornerRadius,
	resolveImageGeometry,
} from "../../../document/elementGeometry/imageGeometry";
import {
	type BoundingBox,
	type CubicBezierSegment,
	type DocumentResource,
	type ElementTransform,
	getTransform,
	type ImageObject,
	isIdentityTransform,
} from "../../../schema";
import { nToFilletK } from "../../../utils/geometry/generate/cornerRadius";
import {
	getStartAnchor,
	splitIntoSubPaths,
} from "../../../utils/geometry/primitives/segment";
import {
	applyTransformToPoint,
	transformBounds,
} from "../../../utils/geometry/space/coordinates";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { BlitQuad } from "../00_gpu/RenderSurface";
import type { BindGroupCache } from "../01_caches/BindGroupCache";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type { TransformTable } from "../01_caches/TransformTable";
import {
	type BlitCornerParams,
	type BlitPipelines,
	blitMesh,
	blitQuad,
	blitTexture,
} from "../02_primitives/blit";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";

/**
 * Draw an `ImageObject` in `pass` using `blitTexture` for axis-aligned rectangles
 * or `blitQuad` when corner vertices, geometry pre-filters, or non-axis-aligned
 * transforms deform its placement. An outline that is no quad any more falls back
 * to `blitTexture`.
 *
 * Returns `true` when `resources` holds the image but there is no texture of it:
 * it is still being loaded, or the provider of its pixels is not connected.
 */
export function drawImage(
	blitPipelines: BlitPipelines,
	filterCapabilities: FilterCapabilityLookup,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	brushRenderer: BrushRenderer | null,
	imageTextures: ImageTextures,
	transforms: TransformTable,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	image: ImageObject,
	alphaMultiplier = 1,
): boolean {
	const resource = resources[image.resourceUid];
	if (!resource) return false;

	const { quad, deformed, worldTransform, bounds } = resolveImagePlacement(
		image,
		filterCapabilities,
		transforms,
	);
	const texture = imageTextures.get(resource, bounds, image.id);
	if (!texture) return true;

	brushRenderer?.ribbons.flush();
	const cornerParams = buildImageCornerParams(image);

	if (
		image.corners !== undefined ||
		deformed !== quad ||
		hasNonAxisAlignedTransform(worldTransform)
	) {
		const quads = extractDeformedQuads(deformed);
		if (quads) {
			for (const localCorners of quads) {
				const worldCorners: BlitQuad = isIdentityTransform(worldTransform)
					? localCorners
					: [
							applyTransformToPoint(
								localCorners[0].x,
								localCorners[0].y,
								worldTransform,
							),
							applyTransformToPoint(
								localCorners[1].x,
								localCorners[1].y,
								worldTransform,
							),
							applyTransformToPoint(
								localCorners[2].x,
								localCorners[2].y,
								worldTransform,
							),
							applyTransformToPoint(
								localCorners[3].x,
								localCorners[3].y,
								worldTransform,
							),
						];
				blitQuad(
					blitPipelines,
					pass,
					arena,
					bindGroupCache,
					texture,
					worldCorners,
					alphaMultiplier,
					undefined,
					cornerParams,
				);
			}
			return false;
		}
	}

	blitTexture(
		blitPipelines,
		pass,
		arena,
		bindGroupCache,
		texture,
		bounds,
		alphaMultiplier,
		undefined,
		"linear",
		cornerParams,
	);
	return false;
}

/**
 * Draw a mesh-warped `ImageObject` transient from pre-tessellated `[x, y, u, v]`
 * triangle-list vertices via `blitMesh`.
 *
 * Returns `true` when `resources` holds the image but there is no texture of it:
 * it is still being loaded, or the provider of its pixels is not connected.
 */
export function drawImageWarped(
	blitPipelines: BlitPipelines,
	arena: BufferArena,
	bindGroupCache: BindGroupCache,
	brushRenderer: BrushRenderer | null,
	imageTextures: ImageTextures,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	image: ImageObject,
	gridVertices: Float32Array,
	alphaMultiplier = 1,
): boolean {
	const resource = resources[image.resourceUid];
	if (!resource) return false;

	const texture = imageTextures.get(resource, undefined, image.id);
	if (!texture) return true;

	brushRenderer?.ribbons.flush();
	blitMesh(
		blitPipelines,
		pass,
		arena,
		bindGroupCache,
		texture,
		gridVertices,
		alphaMultiplier,
		undefined,
		buildImageCornerParams(image),
	);
	return false;
}

// Helpers

function resolveImagePlacement(
	image: ImageObject,
	filterCapabilities: FilterCapabilityLookup,
	transforms: TransformTable | null | undefined,
): {
	quad: CubicBezierSegment[];
	deformed: CubicBezierSegment[];
	worldTransform: ElementTransform;
	bounds: BoundingBox;
} {
	const { localBounds, quad, deformed } = resolveImageGeometry(
		image,
		filterCapabilities,
	);
	const worldTransform =
		transforms?.getComposedTransform(image.id) ?? getTransform(image);
	const bounds = isIdentityTransform(worldTransform)
		? localBounds
		: transformBounds(localBounds, worldTransform);
	return { quad, deformed, worldTransform, bounds };
}

function extractDeformedQuads(
	segments: CubicBezierSegment[],
): BlitQuad[] | null {
	const subPaths = splitIntoSubPaths(segments);
	if (subPaths.length === 0 || subPaths.length % 4 !== 0) return null;

	const corners: { x: number; y: number }[] = [];
	for (const subPath of subPaths) {
		if (subPath.length === 0) return null;
		const anchor = getStartAnchor(subPath[0], undefined);
		corners.push({ x: anchor.x, y: anchor.y });
	}

	const quads: BlitQuad[] = [];
	for (let i = 0; i < corners.length; i += 4) {
		quads.push([corners[i], corners[i + 1], corners[i + 2], corners[i + 3]]);
	}
	return quads;
}

function buildImageCornerParams(
	image: ImageObject,
): BlitCornerParams | undefined {
	if (!hasImageCornerRadius(image)) return undefined;
	const radii = clampImageCornerRadii(
		image.width,
		image.height,
		image.cornerRadius,
	);
	if (radii.every((r) => r <= 0)) return undefined;
	const superellipseExponents = image.cornerSuperellipseN;
	const rightAngle = Math.PI / 2;
	const resolveExponent = (raw: number | undefined): number =>
		raw != null && raw >= -1 ? raw : 2;
	return {
		width: image.width,
		height: image.height,
		radii,
		filletK: [
			nToFilletK(rightAngle, resolveExponent(superellipseExponents?.[0])),
			nToFilletK(rightAngle, resolveExponent(superellipseExponents?.[1])),
			nToFilletK(rightAngle, resolveExponent(superellipseExponents?.[2])),
			nToFilletK(rightAngle, resolveExponent(superellipseExponents?.[3])),
		],
	};
}

function hasNonAxisAlignedTransform(transform: ElementTransform): boolean {
	return (
		transform.rotation !== 0 ||
		(transform.skewX ?? 0) !== 0 ||
		(transform.skewY ?? 0) !== 0 ||
		transform.scaleX < 0 ||
		transform.scaleY < 0
	);
}

import {
	clampImageCornerRadii,
	hasImageCornerRadius,
	resolveImageGeometry,
} from "../../../document/elementGeometry/imageGeometry";
import {
	type AnyArtObject,
	type BoundingBox,
	type CubicBezierSegment,
	type DocumentResource,
	type ElementTransform,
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
	composeAncestorTransform,
	transformBounds,
} from "../../../utils/geometry/space/coordinates";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type {
	BlitCornerParams,
	BlitMeshToCanvasFn,
	BlitQuadToCanvasFn,
	BlitTextureToCanvasFn,
} from "../CanvasLayerTypes";
import type { FilterRenderer } from "../pipeline/FilterRenderer";

interface ImageRendererDeps {
	strokePipeline: GPURenderPipeline;
	dummyGradientBindGroup: GPUBindGroup;
	getMaskBindGroup: () => GPUBindGroup;
	images: ImageTextures;
	blitTextureToCanvas: BlitTextureToCanvasFn;
	blitQuadToCanvas: BlitQuadToCanvasFn;
	blitMeshToCanvas: BlitMeshToCanvasFn;
	filterRenderer: FilterRenderer;
	getBindGroup: () => GPUBindGroup;
	getTransformsBindGroup: () => GPUBindGroup | null;
	getParentGroupMap: () => ReadonlyMap<string, string>;
}

export class ImageElementRenderer {
	public constructor(private readonly deps: ImageRendererDeps) {}

	public renderImage(
		passEncoder: GPURenderPassEncoder,
		image: ImageObject,
		resources: Readonly<Record<string, DocumentResource>>,
		elementsMap: Map<string, AnyArtObject>,
		alphaMultiplier: number = 1.0,
	): void {
		const resource = resources[image.resourceUid];
		if (!resource) {
			console.warn(`Image resource not found: ${image.resourceUid}`);
			return;
		}

		const { quad, deformed, t, bounds } = this.placement(image, elementsMap);

		// A missing binary texture loads in the background and re-renders when it
		// lands; an unresolved external resource draws nothing cleanly.
		const texture = this.deps.images.get(resource, bounds, image.id);
		if (!texture) return;

		const cornerParams = buildImageCornerParams(image);

		// Warped corner vertices or non-axis-aligned transforms need the
		// projective quad blit even when no geometry filter deformed the quad.
		if (
			image.corners !== undefined ||
			deformed !== quad ||
			hasNonAxisAlignedTransform(t)
		) {
			const quads = extractQuads(deformed);
			if (quads) {
				for (const localCorners of quads) {
					const worldCorners: QuadCorners = isIdentityTransform(t)
						? localCorners
						: (localCorners.map((c) =>
								applyTransformToPoint(c.x, c.y, t),
							) as unknown as QuadCorners);
					this.deps.blitQuadToCanvas(
						passEncoder,
						texture,
						worldCorners,
						alphaMultiplier,
						undefined,
						cornerParams,
					);
				}

				this.restoreStrokePipeline(passEncoder);
				return;
			}
			// Corner extraction failed: fall through to standard AABB blit.
		}

		// Blit texture to canvas at the image position
		this.deps.blitTextureToCanvas(
			passEncoder,
			texture,
			bounds,
			alphaMultiplier,
			undefined,
			undefined,
			undefined,
			cornerParams,
		);

		this.restoreStrokePipeline(passEncoder);
	}

	/**
	 * Render a mesh-warped image transient: the caller supplies pre-warped
	 * (x, y, u, v) triangle-list vertices, so the texture bends along the warp
	 * cage instead of stretching between 4 corners. `alphaMultiplier` must
	 * already include the transient's own opacity.
	 */
	public renderImageWarped(
		passEncoder: GPURenderPassEncoder,
		image: ImageObject,
		resources: Readonly<Record<string, DocumentResource>>,
		alphaMultiplier: number,
		gridVertices: Float32Array,
	): void {
		const resource = resources[image.resourceUid];
		if (!resource) {
			console.warn(`Image resource not found: ${image.resourceUid}`);
			return;
		}

		const texture = this.deps.images.get(resource, undefined, image.id);
		if (!texture) return;

		this.deps.blitMeshToCanvas(
			passEncoder,
			texture,
			gridVertices,
			alphaMultiplier,
			undefined,
			buildImageCornerParams(image),
		);

		this.restoreStrokePipeline(passEncoder);
	}

	/** The world bounds `image` is drawn over. */
	public worldBounds(
		image: ImageObject,
		elementsMap: Map<string, AnyArtObject>,
	): BoundingBox {
		return this.placement(image, elementsMap).bounds;
	}

	/** Where `image` lands: its quad before and after the geometry filters,
	 *  its ancestors' transform, and the world bounds that transform yields. */
	private placement(
		image: ImageObject,
		elementsMap: Map<string, AnyArtObject>,
	) {
		const { localBounds, quad, deformed } = resolveImageGeometry(
			image,
			this.deps.filterRenderer,
		);
		const t = composeAncestorTransform(
			image,
			elementsMap,
			this.deps.getParentGroupMap(),
		);
		const bounds = isIdentityTransform(t)
			? localBounds
			: transformBounds(localBounds, t);
		return { quad, deformed, t, bounds };
	}

	/** Re-arm the stroke pipeline state a blit pass clobbered. */
	private restoreStrokePipeline(passEncoder: GPURenderPassEncoder): void {
		passEncoder.setPipeline(this.deps.strokePipeline);
		passEncoder.setBindGroup(0, this.deps.getBindGroup());
		passEncoder.setBindGroup(1, this.deps.getTransformsBindGroup()!);
		passEncoder.setBindGroup(2, this.deps.dummyGradientBindGroup);
		passEncoder.setBindGroup(3, this.deps.getMaskBindGroup());
	}
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

type QuadCorners = readonly [
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
];

/**
 * Extract the deformed quads from pre-filter output. Each input side is an
 * isMoved sub-path, so the output splits into groups of 4 sub-paths — one
 * group per copy a filter placed — whose first segments carry the deformed
 * corners as `start`. Returns null if the split produced an unexpected shape
 * (e.g. a filter collapsed a sub-path).
 */
function extractQuads(segments: CubicBezierSegment[]): QuadCorners[] | null {
	const subPaths = splitIntoSubPaths(segments);
	if (subPaths.length === 0 || subPaths.length % 4 !== 0) return null;

	const corners: { x: number; y: number }[] = [];
	for (const sp of subPaths) {
		if (sp.length === 0) return null;
		const anchor = getStartAnchor(sp[0], undefined);
		corners.push({ x: anchor.x, y: anchor.y });
	}

	return Array.from(
		{ length: corners.length / 4 },
		(_, i) =>
			[
				corners[i * 4],
				corners[i * 4 + 1],
				corners[i * 4 + 2],
				corners[i * 4 + 3],
			] as const,
	);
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
	const ns = image.cornerSuperellipseN;
	const rightAngle = Math.PI / 2;
	const resolveN = (raw: number | undefined): number =>
		raw != null && raw >= -1 ? raw : 2;
	return {
		width: image.width,
		height: image.height,
		radii,
		filletK: [
			nToFilletK(rightAngle, resolveN(ns?.[0])),
			nToFilletK(rightAngle, resolveN(ns?.[1])),
			nToFilletK(rightAngle, resolveN(ns?.[2])),
			nToFilletK(rightAngle, resolveN(ns?.[3])),
		],
	};
}

function hasNonAxisAlignedTransform(t: ElementTransform): boolean {
	return (
		t.rotation !== 0 ||
		(t.skewX ?? 0) !== 0 ||
		(t.skewY ?? 0) !== 0 ||
		t.scaleX < 0 ||
		t.scaleY < 0
	);
}

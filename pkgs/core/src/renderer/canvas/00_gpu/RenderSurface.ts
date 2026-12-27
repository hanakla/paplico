import type { BoundingBox } from "../../../schema";

export interface BlitUVRect {
	minU: number;
	minV: number;
	maxU: number;
	maxV: number;
}

/** Four world-space corners (TL → TR → BR → BL) of a blit quad. */
export type BlitQuad = readonly [
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
	{ x: number; y: number },
];

export const FULL_BLIT_UV_RECT: BlitUVRect = {
	minU: 0,
	minV: 0,
	maxU: 1,
	maxV: 1,
};
export type TextureRef = FrameTextureRef | BorrowedTextureRef;

type RenderSurfaceRole =
	| "color"
	| "destination-snapshot"
	| "parent-backdrop"
	| "coverage";

type RenderSurfaceAlpha = "premultiplied" | "straight" | "scalar";

export type RenderSurfaceOpacity = "intrinsic" | "placement-baked";

interface FrameTextureRef {
	kind: "frame-owned";
	texture: GPUTexture;
	release: () => void;
}

interface BorrowedTextureRef {
	kind: "borrowed";
	texture: GPUTexture;
	owner:
		| "appearance-cache"
		| "mask-atlas"
		| "child-bake-memo"
		| "color-atlas"
		| "external";
}

export type SurfacePlacement =
	| {
			kind: "world-aabb";
			bounds: BoundingBox;
			uvRect: BlitUVRect;
	  }
	| {
			kind: "world-quad";
			bounds: BoundingBox;
			quad: BlitQuad;
			uvRect: BlitUVRect;
	  };

export interface RenderSurface<
	Role extends RenderSurfaceRole = RenderSurfaceRole,
	Alpha extends RenderSurfaceAlpha = RenderSurfaceAlpha,
	Opacity extends RenderSurfaceOpacity = RenderSurfaceOpacity,
> {
	texture: TextureRef;
	placement: SurfacePlacement;
	readonly role: Role;
	readonly alphaMode: Alpha;
	readonly opacityState: Opacity;
}

export type ColorRenderSurface = RenderSurface<
	"color",
	"premultiplied",
	"intrinsic"
>;

export type RasterizedRenderSurface = ColorRenderSurface & {
	readonly effectiveZoom: number;
};

export function createRenderSurface<
	const Role extends RenderSurfaceRole,
	const Alpha extends RenderSurfaceAlpha,
	const Opacity extends RenderSurfaceOpacity,
>(
	texture: TextureRef,
	placement: SurfacePlacement,
	metadata: {
		role: Role;
		alphaMode: Alpha;
		opacityState: Opacity;
	},
): RenderSurface<Role, Alpha, Opacity> {
	return { texture, placement, ...metadata };
}

export function createFrameTextureRef(
	texture: GPUTexture,
	releaseTexture: (texture: GPUTexture) => void,
): FrameTextureRef {
	let released = false;
	return {
		kind: "frame-owned",
		texture,
		release: () => {
			if (released) return;
			released = true;
			releaseTexture(texture);
		},
	};
}

export function createBorrowedTextureRef(
	texture: GPUTexture,
	owner: BorrowedTextureRef["owner"],
): BorrowedTextureRef {
	return { kind: "borrowed", texture, owner };
}

export function releaseRenderSurface(surface: RenderSurface): void {
	if (surface.texture.kind === "frame-owned") {
		surface.texture.release();
	}
}

export function computeQuadBounds(quad: BlitQuad): BoundingBox {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const c of quad) {
		minX = Math.min(minX, c.x);
		minY = Math.min(minY, c.y);
		maxX = Math.max(maxX, c.x);
		maxY = Math.max(maxY, c.y);
	}
	return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

import {
	type Color,
	colorToRawRGBA,
	type Material3D,
	type Solid3DBaseParams,
	toRGBColor,
	type Vec3,
} from "../../../schema";
import { lerpOptionalRGBColor, lerpOptionalScalar } from "../../../utils/color";
import { lerp } from "../../../utils/math";
import { p } from "./filterParams";

/** The parameters that every 3D solid (extrude3d / revolve3d) has. */
export function createSolid3DParams({
	shading,
}: {
	shading: Material3D["shading"];
}) {
	return {
		rotationDeg: p.custom<Vec3>({ createDefault: () => [0, 0, 0] }),
		perspective: p.number({ default: 0, min: 0, max: 179 }),
		material: p.custom<Material3D>({
			createDefault: () => ({ shading, lightDir: [-0.5, 0.7, 1] }),
		}),
	};
}

/**
 * What a 3D solid declares apart from its own shape. The renderer draws it from
 * the geometry with `planSolid3D.ts` and `bakeSolid3D.ts`.
 */
export const SOLID_3D_DECLARATIONS = {
	attributes: {
		usableAsSubFilter: false,
	},
	/** Glass (ior > 1 / aberration / blur) warps the picture beneath it. */
	getReads: ({ material }: Solid3DBaseParams) => ({
		backdrop: extrudeNeedsBackdrop(material),
	}),
	/** A glass solid refracts the backdrop by a fraction of its own size, so
	 *  the read may reach anywhere it captured. An opaque solid reads none. */
	getMaxSampleWorldDistance: (
		{ material }: Solid3DBaseParams,
		bounds: { width: number; height: number },
	) =>
		extrudeNeedsBackdrop(material)
			? Math.hypot(bounds.width, bounds.height)
			: 0,
	/** The surface pattern of the material. */
	collectReferencedDefIds: ({ material }: Solid3DBaseParams) =>
		material?.pattern?.defId ? [material.pattern.defId] : [],
};

/** How much farther a solid reaches under perspective, which can magnify what
 *  is rotated in front of the projection plane. Capped to stay finite: the
 *  bake uses exact projected bounds, so an extreme case only clips offscreen
 *  accumulators. */
export function perspectiveMarginFactor(perspective: number): number {
	if (perspective <= 0) return 1;
	const fovRad = (Math.min(Math.max(perspective, 1), 179) * Math.PI) / 180;
	return Math.min(4, 1 / Math.max(Math.cos(fovRad / 2), 0.25));
}

/**
 * World distance that the corners of the shape move past its bounds when the
 * solid is turned in the plane of the picture. A turn around X or Y alone only
 * narrows the shape.
 */
export function computeTurnMargin(
	{
		rotationDeg,
		perspective,
	}: Pick<Solid3DBaseParams, "rotationDeg" | "perspective">,
	bounds: { width: number; height: number } | undefined,
): number {
	const [x, y, z] = rotationDeg;
	if (!bounds || (z === 0 && (x === 0 || y === 0))) return 0;
	const { width, height } = bounds;
	return (
		(Math.hypot(width, height) * perspectiveMarginFactor(perspective) -
			Math.min(width, height)) /
		2
	);
}

export function interpolateSolid3DParams(
	from: Solid3DBaseParams,
	to: Solid3DBaseParams,
	t: number,
): Solid3DBaseParams {
	return {
		rotationDeg: [
			lerp(from.rotationDeg[0], to.rotationDeg[0], t),
			lerp(from.rotationDeg[1], to.rotationDeg[1], t),
			lerp(from.rotationDeg[2], to.rotationDeg[2], t),
		],
		perspective: lerp(from.perspective, to.perspective, t),
		material: interpolateMaterial3D(from.material, to.material, t),
	};
}

export function adjustMaterialColors<P extends Solid3DBaseParams>(
	params: P,
	adjustColor: (color: Color) => Color,
): P {
	const { material } = params;
	const { lightColor, shadowColor, fresnelColor } = material;
	if (!lightColor && !shadowColor && !fresnelColor) return params;
	return {
		...params,
		material: {
			...material,
			...(lightColor && { lightColor: adjustColor(lightColor) }),
			...(shadowColor && { shadowColor: adjustColor(shadowColor) }),
			...(fresnelColor && { fresnelColor: adjustColor(fresnelColor) }),
		},
	};
}

// Helpers

/**
 * Interpolate a Material3D's continuous fields between a blend's adjacent 3D
 * solid keys. Lighting direction, light/shadow/fresnel colors, and every
 * PBR/glass scalar (glass coverage, refraction/thickness/aberration/blur,
 * roughness/metalness/reflectivity/specular power, fresnel terms, pattern
 * opacity) ramp with `t`, each defaulting to its documented neutral value when
 * one side omits it, so a glass solid transitions smoothly into another glass
 * solid instead of the intermediates snapping to the source key's material.
 * Discrete fields (shading mode, fresnel toggle, surface-pattern def) can't
 * interpolate and keep the source key's value via the `...a` spread.
 */
function interpolateMaterial3D(
	a: Material3D,
	b: Material3D,
	t: number,
): Material3D {
	const lightColor = lerpMaterialColor(a.lightColor, b.lightColor, t);
	const shadowColor = lerpMaterialColor(a.shadowColor, b.shadowColor, t);
	const fresnelColor = lerpMaterialColor(a.fresnelColor, b.fresnelColor, t);
	return {
		...a,
		lightDir: [
			lerp(a.lightDir[0], b.lightDir[0], t),
			lerp(a.lightDir[1], b.lightDir[1], t),
			lerp(a.lightDir[2], b.lightDir[2], t),
		],
		...(lightColor && { lightColor }),
		...(shadowColor && { shadowColor }),
		...(fresnelColor && { fresnelColor }),
		specularPower: lerpOptionalScalar(a.specularPower, b.specularPower, t, 32),
		roughness: lerpOptionalScalar(a.roughness, b.roughness, t, 0.5),
		metalness: lerpOptionalScalar(a.metalness, b.metalness, t, 0),
		reflectivity: lerpOptionalScalar(a.reflectivity, b.reflectivity, t, 0),
		glass: lerpOptionalScalar(a.glass, b.glass, t, 0),
		fresnelBias: lerpOptionalScalar(a.fresnelBias, b.fresnelBias, t, 0),
		fresnelScale: lerpOptionalScalar(a.fresnelScale, b.fresnelScale, t, 1),
		fresnelIntensity: lerpOptionalScalar(
			a.fresnelIntensity,
			b.fresnelIntensity,
			t,
			1,
		),
		fresnelFactor: lerpOptionalScalar(a.fresnelFactor, b.fresnelFactor, t, 5),
		refraction: lerpOptionalScalar(a.refraction, b.refraction, t, 1),
		thickness: lerpOptionalScalar(a.thickness, b.thickness, t, 0),
		aberration: lerpOptionalScalar(a.aberration, b.aberration, t, 0),
		blur: lerpOptionalScalar(a.blur, b.blur, t, 0),
		patternOpacity: lerpOptionalScalar(
			a.patternOpacity,
			b.patternOpacity,
			t,
			1,
		),
	};
}

/**
 * Interpolate two optional material colors in RGB. Absent on both sides stays
 * absent; present on only one keeps that one (no ramp toward a wrong default);
 * present on both ramps by `t`. HSV colors convert to RGB first.
 */
function lerpMaterialColor(
	a: Color | undefined,
	b: Color | undefined,
	t: number,
): Color | undefined {
	if (!a || !b) return a ?? b;
	return lerpOptionalRGBColor(
		toRGBColor(colorToRawRGBA(a)),
		toRGBColor(colorToRawRGBA(b)),
		t,
	);
}

/** Distortion glass = any backdrop-warping param set (ior > 1 / aberration / blur). */
function extrudeNeedsBackdrop(material: {
	refraction?: number;
	aberration?: number;
	blur?: number;
}): boolean {
	return (
		(material.refraction ?? 1) > 1 ||
		(material.aberration ?? 0) > 0 ||
		(material.blur ?? 0) > 0
	);
}

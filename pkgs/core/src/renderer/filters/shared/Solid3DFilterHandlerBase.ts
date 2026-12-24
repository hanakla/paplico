import {
	type Color,
	colorToRawRGBA,
	type Filter,
	type Material3D,
	type Solid3DBaseParams,
	toRGBColor,
} from "../../../schema";
import { lerpOptionalRGBColor, lerpOptionalScalar } from "../../../utils/color";
import { lerp } from "../../../utils/math";
import type {
	Filter2DHandler,
	FilterRenderRequirements,
} from "../../canvas/02_primitives/FilterRenderer";
import { extrudeNeedsBackdrop } from "./ExtrudeMeshBaker";

/**
 * Shared core of the 3D solid filters (extrude3d / revolve3d). It describes the
 * solid to the renderer, which draws it with `Solid3DPasses`. Subclasses supply
 * what depends on the shape of their params.
 */
export abstract class Solid3DFilterHandlerBase implements Filter2DHandler {
	public readonly usableAsSubFilter = false;

	/** Scale the params' spatial fields for an element resize. */
	public abstract onScaleFilter(
		filter: Filter,
		scale: [number, number],
	): Filter;
	/** Upper bound on how far the solid can escape the flat outline. */
	public abstract getExpansionMargin(filter: Filter): number;
	/** Lerp the params between a blend's adjacent keys. */
	public abstract onInterpolate(a: unknown, b: unknown, t: number): unknown;

	/** A glass solid refracts the backdrop by a fraction of its own size, so
	 *  the read may reach anywhere it captured. An opaque solid reads none. */
	public getBackdropFootprint(
		filter: Filter<Solid3DBaseParams>,
		bounds: { width: number; height: number },
	): number {
		return extrudeNeedsBackdrop(filter.paramData.params.material)
			? Math.hypot(bounds.width, bounds.height)
			: 0;
	}

	/** The mesh is rebuilt from geometry at its own density. */
	public getDetailDensity(): number {
		return Number.POSITIVE_INFINITY;
	}

	/** The filter owns no GPU resources. */
	public async initialize(): Promise<void> {}

	/**
	 * A solid is built from geometry, never from the element's flat look. Glass
	 * (ior > 1 / aberration / blur) warps the picture beneath it.
	 */
	public getRenderConfigure(
		filter: Filter<Solid3DBaseParams>,
	): FilterRenderRequirements {
		return {
			needsBackdrop: extrudeNeedsBackdrop(filter.paramData.params.material),
			needsMask: false,
			needsSourceTexture: false,
			needsSourceGraphic: false,
			cropSafe: false,
		};
	}

	/** The 3D solid entirely replaces the element's flat 2D look. */
	public replacesElementRender(): boolean {
		return true;
	}

	/** The material's surface pattern def (albedo texture), if any. */
	public collectReferencedDefIds(filter: Filter<Solid3DBaseParams>): string[] {
		const defId = filter.paramData.params.material?.pattern?.defId;
		return defId ? [defId] : [];
	}

	/** Pass the material's light/shadow/fresnel colors through `adjustColor`. */
	public onAdjustColor(
		params: unknown,
		adjustColor: (color: Color) => Color,
	): unknown {
		const p = params as Solid3DBaseParams;
		const { material } = p;
		if (
			!material.lightColor &&
			!material.shadowColor &&
			!material.fresnelColor
		) {
			return params;
		}
		return {
			...p,
			material: {
				...material,
				...(material.lightColor && {
					lightColor: adjustColor(material.lightColor),
				}),
				...(material.shadowColor && {
					shadowColor: adjustColor(material.shadowColor),
				}),
				...(material.fresnelColor && {
					fresnelColor: adjustColor(material.fresnelColor),
				}),
			},
		};
	}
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
export function interpolateMaterial3D(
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

import { defineAppearance } from "./AppearanceFilter/AppearanceFilter";
import { blurFilter } from "./BlurFilter/BlurFilter";
import { clipToShapeFilter } from "./ClipToShapeFilter/ClipToShapeFilter";
import { convertToShapeFilter } from "./ConvertToShapeFilter/ConvertToShapeFilter";
import { dropShadowFilter } from "./DropShadowFilter/DropShadowFilter";
import { extrude3DFilter } from "./Extrude3DFilter/Extrude3DFilter";
import { frostGlassFilter } from "./FrostGlassFilter/FrostGlassFilter";
import { hkBloomFilter } from "./HKBloomFilter/HKBloomFilter";
import { hkBlushStrokeFilter } from "./HKBlushStrokeFilter/HKBlushStrokeFilter";
import { hkChromaticAberrationFilter } from "./HKChromaticAberrationFilter/HKChromaticAberrationFilter";
import { hkColorReplacementFilter } from "./HKColorReplacementFilter/HKColorReplacementFilter";
import { hkComicToneFilter } from "./HKComicToneFilter/HKComicToneFilter";
import { hkDirectionalBlurFilter } from "./HKDirectionalBlurFilter/HKDirectionalBlurFilter";
import { hkFluidFilter } from "./HKFluidFilter/HKFluidFilter";
import { hkGlitchFilter } from "./HKGlitchFilter/HKGlitchFilter";
import { hkGradientMapFilter } from "./HKGradientMapFilter/HKGradientMapFilter";
import { hkHalftoneFilter } from "./HKHalftoneFilter/HKHalftoneFilter";
import { hkHuskyFilter } from "./HKHuskyFilter/HKHuskyFilter";
import { hkInnerGlowFilter } from "./HKInnerGlowFilter/HKInnerGlowFilter";
import { hkKaleidoscopeFilter } from "./HKKaleidoscopeFilter/HKKaleidoscopeFilter";
import { hkKirakiraFilter } from "./HKKirakiraFilter/HKKirakiraFilter";
import { hkOutlineFilter } from "./HKOutlineFilter/HKOutlineFilter";
import { hkPaperV2Filter } from "./HKPaperV2Filter/HKPaperV2Filter";
import { hkPixelSortFilter } from "./HKPixelSortFilter/HKPixelSortFilter";
import { hkPosterizationFilter } from "./HKPosterizationFilter/HKPosterizationFilter";
import { hkRadialRotDirFilter } from "./HKRadialRotDirFilter/HKRadialRotDirFilter";
import { hkSelectiveCorrectionFilter } from "./HKSelectiveCorrectionFilter/HKSelectiveCorrectionFilter";
import { hkSmearFilter } from "./HKSmearFilter/HKSmearFilter";
import { hkSprayingFilter } from "./HKSprayingFilter/HKSprayingFilter";
import { hkTurbulenceFilter } from "./HKTurbulenceFilter/HKTurbulenceFilter";
import { hkVhsInterlaceFilter } from "./HKVhsInterlaceFilter/HKVhsInterlaceFilter";
import { hkWaveFilter } from "./HKWaveFilter/HKWaveFilter";
import { noiseFilter } from "./NoiseFilter/NoiseFilter";
import { pathOffsetFilter } from "./PathOffsetFilter/PathOffsetFilter";
import { pathUnionFilter } from "./PathUnionFilter/PathUnionFilter";
import { pixelateFilter } from "./PixelateFilter/PixelateFilter";
import { puckerBloatFilter } from "./PuckerBloatFilter/PuckerBloatFilter";
import { revolve3DFilter } from "./Revolve3DFilter/Revolve3DFilter";
import { rotate3DFilter } from "./Rotate3DFilter/Rotate3DFilter";
import { roughFilter } from "./RoughFilter/RoughFilter";
import { scribbleFilter } from "./ScribbleFilter/ScribbleFilter";
import { strokeOutlineFilter } from "./StrokeOutlineFilter/StrokeOutlineFilter";
import type { AnyFilterDefinition } from "./shared/defineFilter";
import { svgBlendFilter } from "./svg/SvgBlendFilter/SvgBlendFilter";
import {
	defineSvgColorFunction,
	SVG_COLOR_FUNCTIONS,
} from "./svg/SvgColorFunctionFilter/SvgColorFunctionFilter";
import { svgColorMatrixFilter } from "./svg/SvgColorMatrixFilter/SvgColorMatrixFilter";
import { svgComponentTransferFilter } from "./svg/SvgComponentTransferFilter/SvgComponentTransferFilter";
import { svgCompositeFilter } from "./svg/SvgCompositeFilter/SvgCompositeFilter";
import { svgConvolveMatrixFilter } from "./svg/SvgConvolveMatrixFilter/SvgConvolveMatrixFilter";
import { svgDisplacementMapFilter } from "./svg/SvgDisplacementMapFilter/SvgDisplacementMapFilter";
import { svgDropShadowFilter } from "./svg/SvgDropShadowFilter/SvgDropShadowFilter";
import { svgFilterGraphFilter } from "./svg/SvgFilterGraphFilter/SvgFilterGraphFilter";
import { svgFloodFilter } from "./svg/SvgFloodFilter/SvgFloodFilter";
import { svgGaussianBlurFilter } from "./svg/SvgGaussianBlurFilter/SvgGaussianBlurFilter";
import { svgMorphologyFilter } from "./svg/SvgMorphologyFilter/SvgMorphologyFilter";
import { svgOffsetFilter } from "./svg/SvgOffsetFilter/SvgOffsetFilter";
import { svgTurbulenceFilter } from "./svg/SvgTurbulenceFilter/SvgTurbulenceFilter";
import { transformFilter } from "./TransformFilter/TransformFilter";
import { zigzagFilter } from "./ZigzagFilter/ZigzagFilter";

/** Every filter that the engine comes with. */
export const FILTER_DEFINITIONS: readonly AnyFilterDefinition[] = [
	defineAppearance("fill"),
	defineAppearance("stroke"),
	defineAppearance("content"),
	blurFilter,
	clipToShapeFilter,
	convertToShapeFilter,
	dropShadowFilter,
	extrude3DFilter,
	frostGlassFilter,
	hkBloomFilter,
	hkBlushStrokeFilter,
	hkChromaticAberrationFilter,
	hkColorReplacementFilter,
	hkComicToneFilter,
	hkDirectionalBlurFilter,
	hkFluidFilter,
	hkGlitchFilter,
	hkGradientMapFilter,
	hkHalftoneFilter,
	hkHuskyFilter,
	hkInnerGlowFilter,
	hkKaleidoscopeFilter,
	hkKirakiraFilter,
	hkOutlineFilter,
	hkPaperV2Filter,
	hkPixelSortFilter,
	hkPosterizationFilter,
	hkRadialRotDirFilter,
	hkSelectiveCorrectionFilter,
	hkSmearFilter,
	hkSprayingFilter,
	hkTurbulenceFilter,
	hkVhsInterlaceFilter,
	hkWaveFilter,
	noiseFilter,
	pathOffsetFilter,
	pathUnionFilter,
	pixelateFilter,
	puckerBloatFilter,
	revolve3DFilter,
	rotate3DFilter,
	roughFilter,
	scribbleFilter,
	strokeOutlineFilter,
	transformFilter,
	zigzagFilter,
	svgBlendFilter,
	svgColorMatrixFilter,
	svgComponentTransferFilter,
	svgCompositeFilter,
	svgConvolveMatrixFilter,
	svgDisplacementMapFilter,
	svgDropShadowFilter,
	svgFilterGraphFilter,
	svgFloodFilter,
	svgGaussianBlurFilter,
	svgMorphologyFilter,
	svgOffsetFilter,
	svgTurbulenceFilter,
	...SVG_COLOR_FUNCTIONS.map(defineSvgColorFunction),
];

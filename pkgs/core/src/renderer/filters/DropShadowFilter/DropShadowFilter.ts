/**
 * Drop Shadow Filter Processor
 *
 * Offset + morphological spread, blur, then colorize. `postProcess` puts the
 * untouched element on top, and `postProcessUnderlay` leaves that to the engine.
 *
 * Wide radii resolve through the shared blur pyramid instead of the direct
 * separable kernel, whose tap count grows with the radius.
 */

import { type Appearance, colorToRawRGBA } from "../../../schema";
import {
	type BlurTextureCtl,
	blurTextureCtl,
	PYRAMID_BLUR_MIN_RADIUS,
	requiredPyramidLevels,
	selectPyramidLevels,
} from "../../canvas/00_gpu/BlurPyramid";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import { computeDistanceField } from "../shared/distanceField";
import type { CompiledFilterPass, FilterIO } from "../shared/FilterHost";
import { type FilterParamValues, p } from "../shared/filterParams";
import {
	DROP_SHADOW_PYRAMID_SHADER,
	DROP_SHADOW_SHADER,
	DROP_SHADOW_SPREAD_SHADER,
} from "./dropShadow.wgsl";

/** Texels per sigma a shadow's coverage is baked at. Two keep a shadow
 *  within a few levels of 255 of one baked at the canvas density; four cost
 *  a pan over a large shadowed group past its frame budget. The kernel's
 *  sigma is half the blurRadius. */
const SHADOW_TEXELS_PER_SIGMA = 2;

const PARAMS = {
	offsetX: p.number({ default: 4, space: "world-x" }),
	/** World y points up, so a negative offset moves the shadow down. */
	offsetY: p.number({ default: -4, space: "world-y" }),
	blurRadius: p.number({ default: 8, min: 0, space: "world" }),
	/** Black when missing. */
	shadowColor: p.optional(
		p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
	),
	shadowOpacity: p.number({ default: 0.5, missing: 0.5 }),
	/** Spread radius: positive expands shadow, negative shrinks it */
	spreadRadius: p.number({ default: 0, missing: 0, space: "world" }),
};

type Params = FilterParamValues<typeof PARAMS>;

/** What a pass of the direct shader does. The shader knows it by its number. */
const PASS_OFFSET = 0;
const PASS_HORIZONTAL_BLUR = 1;
const PASS_COMPOSITE = 2;
const PASS_SHADOW_ONLY = 3;

export const dropShadowFilter = defineFilter({
	abi: 1,
	id: "drop-shadow",
	params: PARAMS,
	attributes: {
		sourceRenderArea: "visible-part",
	},
	getExpansionWorldMargin: ({ offsetX, offsetY, blurRadius, spreadRadius }) =>
		blurRadius * 3 +
		Math.max(Math.abs(offsetX), Math.abs(offsetY)) +
		Math.max(spreadRadius, 0),
	/** The shadow is read at the offset through the blur, and a negative spread
	 *  reaches inward as far as a positive one does outward. */
	getMaxSampleWorldDistance: (params) =>
		params.blurRadius * 3 +
		Math.max(Math.abs(params.offsetX), Math.abs(params.offsetY)) +
		Math.abs(params.spreadRadius),
	/** A spread is rounded to whole texels before the blur, so a spread shadow
	 *  keeps the canvas density to hold its edge. */
	getDetailDensity: ({ blurRadius, spreadRadius }) =>
		blurRadius > 0 && !spreadRadius
			? SHADOW_TEXELS_PER_SIGMA / (blurRadius / 2)
			: Number.POSITIVE_INFINITY,
	setup() {
		let shadowPass: CompiledFilterPass | null = null;
		let pyramidPass: CompiledFilterPass | null = null;
		let spreadPass: CompiledFilterPass | null = null;

		/** Run one pass of the direct shader. `original` is what a composite puts
		 *  on top. */
		const drawShadowPass = (
			io: FilterIO,
			passType: number,
			input: GPUTexture,
			output: GPUTexture,
			original: GPUTexture,
			uniforms: Record<string, unknown>,
		) =>
			shadowPass?.draw(io, {
				input,
				output,
				uniforms: {
					direction: [0, 0],
					blurRadius: 0,
					offsetX: 0,
					offsetY: 0,
					spreadRadius: 0,
					...uniforms,
					passType,
				},
				textures: [original],
			});

		/** Move the coverage by the offset and dilate or erode it. The distance
		 *  field adds only one pass each time the spread doubles. */
		const drawSpread = (
			io: FilterIO,
			coverage: GPUTexture,
			output: GPUTexture,
			[offsetX, offsetY]: readonly [number, number],
			spreadRadius: number,
			spreadTexels: number,
		) =>
			spreadPass?.draw(io, {
				output,
				uniforms: { offsetX, offsetY, spreadRadius },
				textures: [
					computeDistanceField(
						io,
						coverage,
						spreadTexels + 1,
						spreadRadius > 0 ? "covered" : "uncovered",
					),
				],
			});

		/**
		 * Blur `coverage`, give it the shadow's color, and draw `original` over it
		 * when there is one. A wide blur goes through the pyramid, whose cost does
		 * not grow with the radius. The shadow is moved by the offset in the last
		 * pass.
		 */
		const drawBlurredShadow = (
			io: FilterIO,
			params: Params,
			coverage: GPUTexture,
			original: GPUTexture | null,
			blurRadius: number,
			[offsetX, offsetY]: readonly [number, number] = [0, 0],
		) => {
			const color = params.shadowColor
				? colorToRawRGBA(params.shadowColor)
				: { r: 0, g: 0, b: 0, a: 1 };
			const shadowOpacity = params.shadowOpacity * color.a;
			if (blurRadius < PYRAMID_BLUR_MIN_RADIUS) {
				const horizontal = io.acquireScratchTexture("Drop Shadow Horizontal");
				drawShadowPass(
					io,
					PASS_HORIZONTAL_BLUR,
					coverage,
					horizontal,
					coverage,
					{ direction: [1, 0], blurRadius },
				);
				drawShadowPass(
					io,
					original ? PASS_COMPOSITE : PASS_SHADOW_ONLY,
					horizontal,
					io.target,
					original ?? horizontal,
					{
						direction: [0, 1],
						blurRadius,
						offsetX,
						offsetY,
						shadowR: color.r,
						shadowG: color.g,
						shadowB: color.b,
						shadowOpacity,
					},
				);
				return;
			}

			const sigma = Math.max(blurRadius / 2, 0.001);
			const size = io.frame.sourceSize;
			const levels = io.buildBlurPyramid(
				coverage,
				size,
				requiredPyramidLevels(sigma),
				"Drop Shadow Filter",
			);
			const { lo, hi, mix } = selectPyramidLevels(sigma, levels.length);
			const getTexture = (index: number): GPUTexture =>
				index === 0 ? coverage : levels[index - 1].texture;
			const getCtl = (index: number): BlurTextureCtl =>
				index === 0
					? blurTextureCtl(size.width, size.height, coverage)
					: levels[index - 1].ctl;
			pyramidPass?.draw(io, {
				output: io.target,
				uniforms: {
					shadowColor: [color.r, color.g, color.b, shadowOpacity],
					control: [mix, original ? 1 : 0, offsetX, offsetY],
					loCtl: getCtl(lo),
					hiCtl: getCtl(hi),
				},
				textures: [getTexture(lo), getTexture(hi), original ?? coverage],
			});
		};

		/** Draw the shadow of `io.source`, with `original` over it when there is
		 *  one. */
		const drawShadow = (
			io: FilterIO,
			params: Params,
			original: GPUTexture | null,
			/** Texels per world unit of each axis, for the offset. */
			[densityX, densityY]: readonly [number, number],
		) => {
			const { texelsPerWorld } = io.frame;
			const spreadRadius = params.spreadRadius * texelsPerWorld;
			const spreadTexels = Math.round(Math.abs(spreadRadius));
			// World Y points up, texture Y down
			const offset = [
				params.offsetX * densityX,
				-params.offsetY * densityY,
			] as const;
			const blurRadius = params.blurRadius * texelsPerWorld;
			if (!original && spreadTexels < 1) {
				// The margin around a silhouette leaves room for the whole shadow, so
				// nothing is lost when the offset waits for the last pass.
				drawBlurredShadow(io, params, io.source, null, blurRadius, offset);
				return;
			}
			const coverage = io.acquireScratchTexture("Drop Shadow Coverage");
			if (spreadTexels >= 1) {
				drawSpread(io, io.source, coverage, offset, spreadRadius, spreadTexels);
			} else {
				drawShadowPass(io, PASS_OFFSET, io.source, coverage, io.source, {
					offsetX: offset[0],
					offsetY: offset[1],
				});
			}
			drawBlurredShadow(io, params, coverage, original, blurRadius);
		};

		return {
			initialize(host) {
				shadowPass = host.compileFullscreenPass({
					label: "Drop Shadow",
					wgsl: DROP_SHADOW_SHADER,
					textures: ["float"],
				});
				pyramidPass = host.compileFullscreenPass({
					label: "Drop Shadow Pyramid Resolve",
					wgsl: DROP_SHADOW_PYRAMID_SHADER,
					textures: ["float", "float", "float"],
				});
				spreadPass = host.compileFullscreenPass({
					label: "Drop Shadow Spread",
					wgsl: DROP_SHADOW_SPREAD_SHADER,
					textures: ["unfilterable-float"],
				});
			},

			postProcess(io, params) {
				const { texelsPerWorld } = io.frame;
				drawShadow(io, params, io.source, [texelsPerWorld, texelsPerWorld]);
			},
			postProcessUnderlay(io, params) {
				// The texture is rounded up to whole texels, so its axes can be a
				// little denser than `texelsPerWorld`.
				const { sourceSize, regionSize } = io.frame;
				drawShadow(io, params, null, [
					sourceSize.width / regionSize.width,
					sourceSize.height / regionSize.height,
				]);
			},
		};
	},
});

export type DropShadowParams = InferFilterParams<typeof dropShadowFilter>;
export interface DropShadowFilter extends Appearance<DropShadowParams> {
	processor: "drop-shadow";
}

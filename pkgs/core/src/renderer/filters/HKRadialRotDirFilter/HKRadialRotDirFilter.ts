/**
 * Ported from AviUtl script "RadRotDirBlur_S" by sigma-axis
 * Original: https://github.com/sigma-axis/aviutl_script_RadRotDirBlur_S
 * License: MIT - https://github.com/sigma-axis/aviutl_script_RadRotDirBlur_S/blob/main/LICENSE
 */

import type { Appearance } from "../../../schema";
import { clamp, degToRad } from "../../../utils/math";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_RADIAL_ROT_DIR_SHADER } from "./hk-radial-rot-dir.wgsl";

export const hkRadialRotDirFilter = defineFilter({
	abi: 1,
	id: "hk:radial-rot-dir",
	params: {
		radialRate: p.number({ default: 0 }),
		rotateAngle: p.number({ default: 0 }),
		strength: p.number({ default: 10, space: "world" }),
		relativePos: p.number({ default: 0 }),
		directionX: p.number({ default: 0 }),
		directionY: p.number({ default: 0 }),
		centerX: p.number({ default: 0.5 }),
		centerY: p.number({ default: 0.5 }),
		quality: p.number({ default: 16, min: 1, integer: true }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin(params, { bounds }) {
		const strength = Math.abs(params.strength);
		const amount = strength / 100;
		if (amount === 0) return 0;

		// The blur spans two transform states at relPos1/relPos2 around the
		// pivot; content lands at most at the larger of the two.
		const relPos = clamp(params.relativePos / 100, -1, 1);
		const relSpan = Math.max((1 - relPos) / 2, (1 + relPos) / 2);
		const moveMargin =
			Math.hypot(params.directionX, params.directionY) * strength * relSpan;
		// Zoom/rotation displacement scales with the content radius
		if (!bounds) return moveMargin + strength;
		const centerOffX = (params.centerX - 0.5) * bounds.width;
		const centerOffY = (params.centerY - 0.5) * bounds.height;
		const radius =
			Math.hypot(bounds.width / 2, bounds.height / 2) +
			Math.hypot(centerOffX, centerOffY);
		const ratio = Math.max(1 - params.radialRate, 0.01);
		// A strength below zero turns an enlargement into the opposite.
		const magnification = Math.max(ratio, 1 / ratio) ** (amount * relSpan);
		const zoomMargin = radius * (magnification - 1);
		const rotateRad = Math.abs(degToRad(params.rotateAngle)) * amount * relSpan;
		// Chord length, capped at the diameter for large angles
		const rotateMargin = radius * Math.min(2 * Math.sin(rotateRad / 2), 2);
		return zoomMargin + rotateMargin + moveMargin;
	},
	/** Samples swing around the pivot by the element's size, so the read may
	 *  reach any point of the captured region. */
	getMaxSampleWorldDistance: ({ strength }, bounds) =>
		strength ? Math.hypot(bounds.width, bounds.height) : 0,
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK RadialRotDir Filter",
					wgsl: HK_RADIAL_ROT_DIR_SHADER,
				});
			},
			postProcess(io, params) {
				const {
					sourceSize: { width, height },
					contentOffset,
					contentOrigin,
					regionSize,
					texelsPerWorld,
				} = io.frame;
				// The stored 0-1 rate maps onto a scale ratio where 1 means no radial
				// blur, so invert it: 0% = none, 100% = strongest
				const fullRate = Math.max(1 - params.radialRate, 0.01);
				const fullRotation = degToRad(params.rotateAngle);
				// The length of the direction scales the strength.
				const directionX = params.directionX * params.strength * texelsPerWorld;
				const directionY = params.directionY * params.strength * texelsPerWorld;
				const amount = params.strength / 100;
				if (
					amount === 0 ||
					(fullRate === 1 &&
						fullRotation === 0 &&
						directionX === 0 &&
						directionY === 0)
				) {
					io.copySourceToTarget();
					return;
				}

				const relPos = clamp(params.relativePos / 100, -1, 1);
				const relPos1 = (relPos - 1) / 2;
				const relPos2 = (relPos + 1) / 2;
				const radialRate = fullRate ** amount;
				const scale1 = radialRate ** relPos1;
				const scale = radialRate ** relPos2 / scale1;
				const rotateRad = fullRotation * amount;
				const rotate1 = rotateRad * relPos1;
				const rotate = rotateRad * relPos2 - rotate1;
				const moveX1 = directionX * relPos1;
				const moveX = directionX * relPos2 - moveX1;
				const moveY1 = directionY * relPos1;
				const moveY = directionY * relPos2 - moveY1;

				const count = clamp(params.quality, 2, 4096) - 1;
				const scaleRotPerStep = scale ** (-1 / count);
				const rotatePerStep = -rotate / count;
				const c = scaleRotPerStep * Math.cos(rotatePerStep);
				const s = scaleRotPerStep * Math.sin(rotatePerStep);
				const iniC = Math.cos(-rotate1) / scale1;
				const iniS = Math.sin(-rotate1) / scale1;
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						count,
						scaleRotMat: [c, (s * width) / height, (-s * height) / width, c],
						delta: [-moveX / count / width, -moveY / count / height],
						iniScaleRotMat: [
							iniC,
							(iniS * width) / height,
							(-iniS * height) / width,
							iniC,
						],
						iniDelta: [-moveX1 / width, -moveY1 / height],
						// The stored centre is a fraction of the whole region, which a
						// bake cut to the view covers only in part.
						center: [
							((params.centerX * regionSize.width - contentOrigin.x) *
								texelsPerWorld +
								contentOffset.x) /
								width,
							((params.centerY * regionSize.height - contentOrigin.y) *
								texelsPerWorld +
								contentOffset.y) /
								height,
						],
					},
				});
			},
		};
	},
});

export type HKRadialRotDirParams = InferFilterParams<
	typeof hkRadialRotDirFilter
>;
export interface HKRadialRotDirFilter extends Appearance<HKRadialRotDirParams> {
	processor: "hk:radial-rot-dir";
}

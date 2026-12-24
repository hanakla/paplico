import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_BLUSH_STROKE_SHADER } from "./hk-blush-stroke.wgsl";

/** The shader divides by both. */
const MIN_BRUSH_SIZE = 0.01;
const MIN_STROKE_DENSITY = 0.01;

export const hkBlushStrokeFilter = defineFilter({
	abi: 1,
	id: "hk:blush-stroke",
	params: {
		angle: p.number({ default: 45 }),
		brushSize: p.number({ default: 8, min: MIN_BRUSH_SIZE, space: "world" }),
		strokeLength: p.number({ default: 10, space: "world" }),
		strokeDensity: p.number({
			default: 0.5,
			min: MIN_STROKE_DENSITY,
			space: "world",
		}),
		randomStrength: p.number({ default: 0.3 }),
		randomSeed: p.number({ default: 42, integer: true }),
		blendWithOriginal: p.number({ default: 0.5 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ strokeLength }) => Math.abs(strokeLength) / 3,
	/** Each pixel reads the neighbouring stroke cells, 1.5 cells away. A sparse
	 *  stroke stretches the cell past the captured region. */
	getMaxSampleWorldDistance({ brushSize, strokeDensity }, bounds) {
		const cellX = Math.sqrt(Math.max(MIN_BRUSH_SIZE, brushSize)) * 5;
		const cellY = cellX / (Math.max(MIN_STROKE_DENSITY, strokeDensity) * 1.5);
		const reach = 1.5 * Math.hypot(cellX, cellY);
		const captured = Math.hypot(bounds.width, bounds.height);
		return reach < captured ? reach : captured;
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK BlushStroke Filter",
					wgsl: HK_BLUSH_STROKE_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					// Only commands stop at the limits. A saved value can lie below them.
					uniforms: {
						...params,
						brushSize: Math.max(MIN_BRUSH_SIZE, params.brushSize),
						strokeDensity: Math.max(MIN_STROKE_DENSITY, params.strokeDensity),
					},
				});
			},
		};
	},
});

export type HKBlushStrokeParams = InferFilterParams<typeof hkBlushStrokeFilter>;
export interface HKBlushStrokeFilter extends Appearance<HKBlushStrokeParams> {
	processor: "hk:blush-stroke";
}

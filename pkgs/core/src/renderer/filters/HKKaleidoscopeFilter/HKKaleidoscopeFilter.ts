import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { choiceIndex, p } from "../shared/filterParams";
import { HK_KALEIDOSCOPE_SHADER } from "./hk-kaleidoscope.wgsl";

/** The shader knows a pattern or a mode by its index. */
const PATTERNS = [
	"triangular",
	"square",
	"hexagonal",
	"octagonal",
	"circular",
	"spiral",
	"fractal",
	"composite",
] as const;
const BLEND_MODES = ["normal", "kaleidoscope", "mirror", "rotational"] as const;

/** The shader divides by the size of a cell. */
const MIN_CELL_SIZE = 0.01;

export const hkKaleidoscopeFilter = defineFilter({
	abi: 1,
	id: "hk:kaleidoscope",
	params: {
		pattern: p.choice({ options: PATTERNS, default: "triangular" }),
		segments: p.number({ default: 6, min: 1, integer: true }),
		rotation: p.number({ default: 0 }),
		centerX: p.number({ default: 0.5 }),
		centerY: p.number({ default: 0.5 }),
		zoom: p.number({ default: 1, min: 0.01 }),
		distortion: p.number({ default: 0 }),
		complexity: p.number({ default: 1 }),
		colorShift: p.number({ default: 0 }),
		cellEffect: p.number({ default: 0 }),
		cellSize: p.number({ default: 0.3, min: MIN_CELL_SIZE }),
		blendMode: p.choice({ options: BLEND_MODES, default: "normal" }),
		padding: p.number({ default: 0, integer: true, space: "world" }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ padding }) => padding,
	/** Mirrored tiles may read any point of the captured region. */
	getMaxSampleWorldDistance: (_params, bounds) =>
		Math.hypot(bounds.width, bounds.height),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Kaleidoscope Filter",
					wgsl: HK_KALEIDOSCOPE_SHADER,
				});
			},
			postProcess(io, params) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						patternType: choiceIndex(PATTERNS, params.pattern),
						segments: params.segments,
						rotation: params.rotation,
						centerX: params.centerX,
						centerY: params.centerY,
						zoom: params.zoom,
						distortion: params.distortion,
						complexity: params.complexity,
						colorShift: params.colorShift,
						cellEffect: params.cellEffect,
						cellSize: Math.max(MIN_CELL_SIZE, params.cellSize),
						blendMode: choiceIndex(BLEND_MODES, params.blendMode),
					},
				});
			},
		};
	},
});

export type HKKaleidoscopeParams = InferFilterParams<
	typeof hkKaleidoscopeFilter
>;
export interface HKKaleidoscopeFilter extends Appearance<HKKaleidoscopeParams> {
	processor: "hk:kaleidoscope";
}

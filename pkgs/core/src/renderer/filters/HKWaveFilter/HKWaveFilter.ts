import type { Appearance } from "../../../schema";
import { degToRad } from "../../../utils/math";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import { HK_WAVE_SHADER } from "./hk-wave.wgsl";

export const hkWaveFilter = defineFilter({
	abi: 1,
	id: "hk:wave",
	params: {
		amplitude: p.number({ default: 10, space: "world" }),
		frequency: p.number({ default: 5 }),
		angleValue: p.number({ default: 0 }),
		crossWave: p.boolean({ default: false }),
		time: p.number({ default: 0 }),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ amplitude }) => Math.abs(amplitude) / 2,
	/** The wave displaces by half its amplitude along an axis. Rotated, the
	 *  displacement stretches by the aspect ratio of the texture the shader
	 *  runs on, which a capture clipped at the canvas edge makes far wider
	 *  than `bounds`, so the read may reach anywhere it captured. */
	getMaxSampleWorldDistance: ({ amplitude, angleValue, crossWave }, bounds) =>
		angleValue % 180 === 0
			? 0.5 * Math.abs(amplitude) * (crossWave ? Math.SQRT2 : 1)
			: Math.hypot(bounds.width, bounds.height),
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "HK Wave Filter",
					wgsl: HK_WAVE_SHADER,
				});
			},
			postProcess(io, { amplitude, frequency, angleValue, crossWave, time }) {
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						amplitude,
						frequency,
						angleRad: degToRad(angleValue),
						crossWave: crossWave ? 1 : 0,
						time,
					},
				});
			},
		};
	},
});

export type HKWaveParams = InferFilterParams<typeof hkWaveFilter>;
export interface HKWaveFilter extends Appearance<HKWaveParams> {
	processor: "hk:wave";
}

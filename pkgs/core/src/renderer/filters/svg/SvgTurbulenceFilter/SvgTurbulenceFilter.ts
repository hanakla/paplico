import type { Appearance } from "../../../../schema";
import {
	defineFilter,
	type InferFilterParams,
} from "../../shared/defineFilter";
import type { CompiledFilterPass } from "../../shared/FilterHost";
import { p } from "../../shared/filterParams";
import { svgRegionOriginTexel } from "../svgFilterInput";
import { SVG_TURBULENCE_SHADER } from "./svg-turbulence.wgsl";
import {
	buildTurbulenceLattice,
	packTurbulenceLattice,
	TURBULENCE_PERLIN_N,
} from "./turbulenceLattice";

/** Seeds whose lattice is kept (FIFO beyond it). */
const MAX_CACHED_SEEDS = 8;

interface StitchInfo {
	baseFrequency: [number, number];
	wrap: [number, number];
	size: [number, number];
}

/**
 * feTurbulence. Generates noise over the whole filter region, ignoring any
 * input. baseFrequency is in cycles per user-space px, where user space is
 * world px with its origin at the filter region's top-left corner.
 */
export const svgTurbulenceFilter = defineFilter({
	abi: 1,
	id: "svg:turbulence",
	params: {
		type: p.choice({
			options: ["fractalNoise", "turbulence"],
			default: "turbulence",
			interpolate: "keep",
		}),
		baseFrequencyX: p.number({ default: 0.05, min: 0 }),
		baseFrequencyY: p.number({ default: 0.05, min: 0 }),
		numOctaves: p.number({ default: 1, min: 0, interpolate: "keep" }),
		seed: p.number({ default: 0, interpolate: "keep" }),
		stitchTiles: p.boolean({ default: false, interpolate: "keep" }),
	},
	attributes: {
		usableAsSubFilter: false,
		sourceRenderArea: "full-element",
	},
	/** A larger element shows the same number of cycles. */
	onScaleParams: (params, [scaleX, scaleY]) => ({
		...params,
		baseFrequencyX: params.baseFrequencyX / scaleX,
		baseFrequencyY: params.baseFrequencyY / scaleY,
	}),
	setup() {
		let pass: CompiledFilterPass | null = null;
		const lattices = new Map<
			number,
			ReturnType<typeof packTurbulenceLattice>
		>();
		const getLattice = (seed: number) => {
			// The spec truncates a fractional seed before it reaches the generator.
			const key = Math.trunc(seed);
			let lattice = lattices.get(key);
			if (!lattice) {
				if (lattices.size >= MAX_CACHED_SEEDS) {
					lattices.delete(lattices.keys().next().value ?? key);
				}
				lattice = packTurbulenceLattice(buildTurbulenceLattice(key));
				lattices.set(key, lattice);
			}
			return lattice;
		};
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({
					label: "SVG Turbulence",
					wgsl: SVG_TURBULENCE_SHADER,
					storage: true,
				});
			},
			postProcess(io, params) {
				const { baseFrequencyX, baseFrequencyY, stitchTiles } = params;
				const { regionSize, texelsPerWorld } = io.frame;
				// The SVG exporter places the filter's user-space origin at the filter
				// region's top-left, so resvg evaluates the same noise coordinates.
				const contentOrigin = svgRegionOriginTexel(io.frame);
				const stitch: StitchInfo = stitchTiles
					? stitchFrequency(
							[baseFrequencyX, baseFrequencyY],
							[0, 0, regionSize.width, regionSize.height],
						)
					: {
							baseFrequency: [baseFrequencyX, baseFrequencyY],
							wrap: [0, 0],
							size: [0, 0],
						};
				pass?.draw(io, {
					output: io.target,
					uniforms: {
						baseFrequency: stitch.baseFrequency,
						contentOrigin: [contentOrigin.x, contentOrigin.y],
						stitchWrap: stitch.wrap,
						stitchSize: stitch.size,
						invDpiScale: 1 / texelsPerWorld,
						numOctaves: Math.max(0, Math.trunc(params.numOctaves)),
						fractalNoise: params.type === "fractalNoise" ? 1 : 0,
						stitchTiles: stitchTiles ? 1 : 0,
					},
					storage: getLattice(params.seed),
				});
			},
		};
	},
});

export type SvgTurbulenceParams = InferFilterParams<typeof svgTurbulenceFilter>;
export interface SvgTurbulenceFilter extends Appearance<SvgTurbulenceParams> {
	processor: "svg:turbulence";
}

/**
 * The reference code's stitching preamble: snaps each base frequency to a
 * whole number of cycles per tile so the tile borders are continuous, and
 * derives the first-octave lattice wrap thresholds.
 */
function stitchFrequency(
	[freqX, freqY]: [number, number],
	[tileX, tileY, tileW, tileH]: [number, number, number, number],
): StitchInfo {
	const fx = snapFrequency(freqX, tileW);
	const fy = snapFrequency(freqY, tileH);
	const width = Math.trunc(tileW * fx + 0.5);
	const height = Math.trunc(tileH * fy + 0.5);
	return {
		baseFrequency: [fx, fy],
		size: [width, height],
		wrap: [
			Math.trunc(tileX * fx + TURBULENCE_PERLIN_N + width),
			Math.trunc(tileY * fy + TURBULENCE_PERLIN_N + height),
		],
	};
}

function snapFrequency(frequency: number, tileLength: number): number {
	if (frequency === 0) return 0;
	const lo = Math.floor(tileLength * frequency) / tileLength;
	const hi = Math.ceil(tileLength * frequency) / tileLength;
	return frequency / lo < hi / frequency ? lo : hi;
}

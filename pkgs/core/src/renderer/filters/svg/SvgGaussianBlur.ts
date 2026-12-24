import type {
	CompiledFilterPass,
	FilterHost,
	FilterIO,
} from "../shared/FilterHost";
import {
	SVG_BLUR_DOWNSAMPLE_SHADER,
	SVG_BLUR_UPSAMPLE_SHADER,
	SVG_GAUSSIAN_BLUR_SHADER,
} from "./svg-gaussian-blur.wgsl";
import { SVG_INPUT_MODE_COLOR, svgRegionOriginTexel } from "./svgFilterInput";

/**
 * Sigma, in texels of the blurred texture, above which the blur runs on a
 * box-downsampled copy. A stride of floor(sigma / this) keeps the reduced
 * sigma in [this, 2 * this), so a pass never exceeds 6 * 2 * this taps.
 */
const DOWNSAMPLE_SIGMA = 8;

/** Sigmas from an output pixel this blur reads at most. The downsample, the
 *  blur of the small copy and the bilinear upsample together reach about
 *  3.3 sigmas, past the 3 of the direct path. */
export const SVG_GAUSSIAN_BLUR_READ_SIGMAS = 3.5;

/** Below this sigma (in texels) SVG renderers skip a Gaussian blur entirely. */
const MIN_SIGMA = 0.05;

export function effectiveSigma(sigma: number): number {
	return sigma < MIN_SIGMA ? 0 : sigma;
}

/**
 * Separable Gaussian blur shared by the SVG primitives that blur. Sigmas
 * beyond DOWNSAMPLE_SIGMA texels blur a box-downsampled copy and bilinearly
 * upsample the result, so the cost stays bounded at any rasterization scale
 * instead of growing with sigma squared.
 */
export class SvgGaussianBlur {
	private readonly blurPass: CompiledFilterPass;
	private readonly downsamplePass: CompiledFilterPass;
	private readonly upsamplePass: CompiledFilterPass;

	public constructor(host: FilterHost, label: string) {
		this.blurPass = host.compileFullscreenPass({
			label,
			wgsl: SVG_GAUSSIAN_BLUR_SHADER,
		});
		this.downsamplePass = host.compileFullscreenPass({
			label: `${label} Downsample`,
			wgsl: SVG_BLUR_DOWNSAMPLE_SHADER,
		});
		this.upsamplePass = host.compileFullscreenPass({
			label: `${label} Upsample`,
			wgsl: SVG_BLUR_UPSAMPLE_SHADER,
		});
	}

	/** Blur `source` into `target` with sigmas in texels; `inputMode` reduces the source read. */
	public run(
		io: FilterIO,
		source: GPUTexture,
		target: GPUTexture,
		sigmaX: number,
		sigmaY: number,
		inputMode: number,
	): void {
		const strideX = Math.max(1, Math.floor(sigmaX / DOWNSAMPLE_SIGMA));
		const strideY = Math.max(1, Math.floor(sigmaY / DOWNSAMPLE_SIGMA));
		if (strideX === 1 && strideY === 1) {
			const blurredX = io.acquireScratchTexture("SVG Blur Scratch", {
				width: target.width,
				height: target.height,
				format: target.format,
			});
			this.blurPass.draw(io, {
				input: source,
				output: blurredX,
				uniforms: { direction: [1, 0], sigma: sigmaX, inputMode },
			});
			this.blurPass.draw(io, {
				input: blurredX,
				output: target,
				uniforms: {
					direction: [0, 1],
					sigma: sigmaY,
					inputMode: SVG_INPUT_MODE_COLOR,
				},
			});
			io.releaseScratchTexture(blurredX);
			return;
		}

		// Anchor the block grid to the filter region's origin, not the
		// texture's: a viewport-clamped bake starts at a different texel of
		// the region every pan, and a grid that moved with it would shift the
		// blur by up to a stride.
		const origin = svgRegionOriginTexel(io.frame);
		const phaseX = gridPhase(Math.round(origin.x), strideX);
		const phaseY = gridPhase(Math.round(origin.y), strideY);
		const small = {
			width: Math.ceil((target.width - phaseX) / strideX),
			height: Math.ceil((target.height - phaseY) / strideY),
		};
		const reduced = io.acquireScratchTexture("SVG Blur Scratch", small);
		const blurredX = io.acquireScratchTexture("SVG Blur Scratch", small);
		const grid = { stride: [strideX, strideY], phase: [phaseX, phaseY] };
		this.downsamplePass.draw(io, {
			input: source,
			output: reduced,
			uniforms: { ...grid, inputMode },
		});
		this.blurPass.draw(io, {
			input: reduced,
			output: blurredX,
			uniforms: {
				direction: [1, 0],
				sigma: sigmaX / strideX,
				inputMode: SVG_INPUT_MODE_COLOR,
			},
		});
		this.blurPass.draw(io, {
			input: blurredX,
			output: reduced,
			uniforms: {
				direction: [0, 1],
				sigma: sigmaY / strideY,
				inputMode: SVG_INPUT_MODE_COLOR,
			},
		});
		this.upsamplePass.draw(io, {
			input: reduced,
			output: target,
			uniforms: grid,
		});
		io.releaseScratchTexture(reduced);
		io.releaseScratchTexture(blurredX);
	}
}

/** Start texel, in (-stride, 0], of the first block of a grid anchored at `origin`. */
function gridPhase(origin: number, stride: number): number {
	return ((origin % stride) - stride) % stride;
}

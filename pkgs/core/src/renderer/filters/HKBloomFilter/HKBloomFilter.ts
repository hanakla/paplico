import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass } from "../shared/FilterHost";
import { p } from "../shared/filterParams";
import {
	HK_BLOOM_BLUR_SHADER,
	HK_BLOOM_COMPOSITE_SHADER,
	HK_BLOOM_EXTRACT_SHADER,
} from "./hk-bloom.wgsl";

export const hkBloomFilter = defineFilter({
	abi: 1,
	id: "hk:bloom",
	params: {
		threshold: p.number({ default: 0.7 }),
		intensity: p.number({ default: 0.5 }),
		radius: p.number({ default: 5, min: 0, space: "world" }),
		blurStrength: p.number({ default: 3, min: 0 }),
		blendMode: p.choice({
			options: ["normal", "overlay"],
			default: "normal",
		}),
	},
	attributes: {
		sourceRenderArea: "full-element",
	},
	getExpansionWorldMargin: ({ radius }) => radius * 3,
	/** The separable glow reads its kernel radius on each axis. */
	getMaxSampleWorldDistance: ({ radius }) => radius * Math.SQRT2,
	setup() {
		let extractPass: CompiledFilterPass | null = null;
		let blurPass: CompiledFilterPass | null = null;
		let compositePass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				extractPass = host.compileFullscreenPass({
					label: "HK Bloom Extract",
					wgsl: HK_BLOOM_EXTRACT_SHADER,
				});
				blurPass = host.compileFullscreenPass({
					label: "HK Bloom Blur",
					wgsl: HK_BLOOM_BLUR_SHADER,
				});
				compositePass = host.compileFullscreenPass({
					label: "HK Bloom Composite",
					wgsl: HK_BLOOM_COMPOSITE_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const bloom = io.acquireScratchTexture("HK Bloom");
				const blurred = io.acquireScratchTexture("HK Bloom Horizontal");
				extractPass?.draw(io, {
					input: io.source,
					output: bloom,
					uniforms: { threshold: params.threshold },
				});
				const kernel = {
					radius: params.radius * io.frame.texelsPerWorld,
					blurStrength: params.blurStrength,
				};
				blurPass?.draw(io, {
					input: bloom,
					output: blurred,
					uniforms: { ...kernel, direction: [1, 0] },
				});
				blurPass?.draw(io, {
					input: blurred,
					output: bloom,
					uniforms: { ...kernel, direction: [0, 1] },
				});
				compositePass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						intensity: params.intensity,
						blendMode: params.blendMode === "overlay" ? 1 : 0,
					},
					textures: [bloom],
				});
			},
		};
	},
});

export type HKBloomParams = InferFilterParams<typeof hkBloomFilter>;
export interface HKBloomFilter extends Appearance<HKBloomParams> {
	processor: "hk:bloom";
}

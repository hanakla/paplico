/** Masks one job may carry; sizes the arrays of `MaskJob`. */
export const ATLAS_MASK_SLOTS = 16;

/** `MaskJob` in floats: 4 vec4f, then per mask a bounds vec4f, a rect vec4f and one invert flag. */
export const MASK_JOB_F32_COUNT = 16 + ATLAS_MASK_SLOTS * 9;

/**
 * Multiplies a chain of world-space masks into rects of an atlas page and
 * stores the result in rects of another page. Each z slice of the dispatch is
 * one job. A mask is empty outside its bounds, so an inverted one keeps the
 * colour there.
 */
export const COLOR_BAKE_ATLAS_MASK_SHADER = /* wgsl */ `
	struct MaskJob {
		sourceRect: vec4f,
		destinationRect: vec4f,
		// minX, minY, maxX, maxY
		bounds: vec4f,
		// x: mask count
		params: vec4f,
		maskBounds: array<vec4f, ${ATLAS_MASK_SLOTS}>,
		// Texels of the mask texture. A zero size selects the whole texture.
		maskRects: array<vec4f, ${ATLAS_MASK_SLOTS}>,
		inverts: array<vec4f, ${ATLAS_MASK_SLOTS / 4}>,
	}

	@group(0) @binding(0) var texSampler: sampler;
	@group(0) @binding(1) var sourceTexture: texture_2d<f32>;
	@group(0) @binding(2) var maskTexture: texture_2d<f32>;
	@group(0) @binding(3) var outputTexture: texture_storage_2d<rgba8unorm, write>;
	@group(0) @binding(4) var<storage, read> maskJobs: array<MaskJob>;

	fn maskUVFor(bounds: vec4f, rect: vec4f, textureSize: vec2f, worldPos: vec2f) -> vec2f {
		let safeSize = max(bounds.zw - bounds.xy, vec2f(1e-6));
		let rawUV = (worldPos - bounds.xy) / safeSize;
		let clampedUV = clamp(vec2f(rawUV.x, 1.0 - rawUV.y), vec2f(0.0), vec2f(1.0));
		if (rect.z > 0.0 && rect.w > 0.0) {
			return (rect.xy + clamp(clampedUV * rect.zw, vec2f(0.5), max(rect.zw - vec2f(0.5), vec2f(0.5)))) / textureSize;
		}
		return clampedUV;
	}

	fn maskCoverage(sampled: vec4f, bounds: vec4f, worldPos: vec2f, invert: f32) -> f32 {
		let rawUV = (worldPos - bounds.xy) / max(bounds.zw - bounds.xy, vec2f(1e-6));
		let maskUV = vec2f(rawUV.x, 1.0 - rawUV.y);
		let inBounds = step(0.0, maskUV.x) * step(maskUV.x, 1.0)
		             * step(0.0, maskUV.y) * step(maskUV.y, 1.0);
		let covered = dot(sampled.rgb, vec3f(0.2126, 0.7152, 0.0722)) * inBounds;
		return mix(covered, 1.0 - covered, invert);
	}

	@compute @workgroup_size(8, 8, 1)
	fn computeMain(@builtin(global_invocation_id) invocation: vec3u) {
		let job = maskJobs[invocation.z];
		let size = vec2u(job.destinationRect.zw);
		if (invocation.x >= size.x || invocation.y >= size.y) {
			return;
		}
		let localPixel = invocation.xy;
		let position = (vec2f(localPixel) + vec2f(0.5)) / vec2f(size);
		let worldPos = vec2f(
			mix(job.bounds.x, job.bounds.z, position.x),
			mix(job.bounds.w, job.bounds.y, position.y),
		);
		let textureSize = vec2f(textureDimensions(maskTexture));
		var coverage = 1.0;
		for (var i = 0u; i < u32(job.params.x); i++) {
			let sampled = textureSampleLevel(
				maskTexture,
				texSampler,
				maskUVFor(job.maskBounds[i], job.maskRects[i], textureSize, worldPos),
				0.0,
			);
			coverage *= maskCoverage(
				sampled,
				job.maskBounds[i],
				worldPos,
				job.inverts[i / 4u][i % 4u],
			);
		}
		let sourcePixel = vec2i(vec2u(job.sourceRect.xy) + localPixel);
		let destinationPixel = vec2i(vec2u(job.destinationRect.xy) + localPixel);
		textureStore(
			outputTexture,
			destinationPixel,
			textureLoad(sourceTexture, sourcePixel, 0) * coverage,
		);
	}
`;

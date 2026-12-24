/**
 * Drop Shadow Filter Shader
 * Three-pass: spread (offset + dilation/erosion), horizontal blur, vertical blur + composite.
 *
 * Pass 0 (passType=0): Sample source alpha at the offset position. Spread
 *   (dilation/erosion) runs in the dedicated jump-flood spread pass below
 *   instead — a disc scan here would cost O(spread²) per pixel.
 *
 * Pass 1 (passType=1): Horizontal Gaussian blur on pass 0 result.
 *
 * Pass 2 (passType=2): Vertical Gaussian blur on pass 1 result,
 *   colorize shadow, composite original element on top (premultiplied alpha OVER).
 *
 * Pass 3 (passType=3): Vertical Gaussian blur + colorize, WITHOUT the original
 *   composite — the shadow alone, for callers that draw the element themselves
 *   (the coverage-driven underlay).
 *
 * This direct kernel costs 2·radius+1 taps per axis, so it only serves small
 * radii; DROP_SHADOW_PYRAMID_SHADER below takes over past
 * PYRAMID_BLUR_MIN_RADIUS.
 */

export const DROP_SHADOW_SHADER = /* wgsl */ `
	struct Uniforms {
		direction: vec2f,
		blurRadius: f32,
		offsetX: f32,
		offsetY: f32,
		shadowR: f32,
		shadowG: f32,
		shadowB: f32,
		shadowOpacity: f32,
		passType: f32,
		spreadRadius: f32,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;
	@group(1) @binding(1) var originalTexture: texture_2d<f32>;

	fn sampleInputAlpha(uv: vec2f) -> f32 {
		let alpha = textureSample(papInput, papLinearSampler, uv).a;
		let isInside = all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0));
		return select(0.0, alpha, isInside);
	}

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		let texelSize = 1.0 / papFrame.sourceSize;
		let passType = i32(uniforms.passType + 0.5);
		let uvOffset = vec2f(uniforms.offsetX, uniforms.offsetY) * texelSize;
		let baseUV = input.texCoord - uvOffset;

		// === Pass 0: Offset only (spread runs in the jump-flood spread pass) ===
		if (passType == 0) {
			return vec4f(0.0, 0.0, 0.0, sampleInputAlpha(baseUV));
		}

		// === Pass 1 & 2: Gaussian blur ===
		let blurOffset = uniforms.direction * texelSize;
		// No upper clamp. This kernel only ever runs below
		// PYRAMID_BLUR_MIN_RADIUS — the processor routes anything wider to the
		// pyramid — so a ceiling here could not bind, and a ceiling in TEXELS
		// is the wrong shape regardless: whether it engaged would depend on the
		// rasterization DPI, silently narrowing the same shadow on a high-DPI
		// document. The radius is bounded by that routing threshold instead.
		let radius = max(uniforms.blurRadius, 0.0);
		let sigma = max(radius / 2.0, 0.001);
		let sigma2 = sigma * sigma;
		let doBlur = radius > 0.1;

		let kernelSize = i32(ceil(radius * 2.0)) | 1;
		let halfKernel = kernelSize / 2;

		var shadowAlpha = 0.0;
		var totalWeight = 0.0;

		if (doBlur) {
			for (var i = -halfKernel; i <= halfKernel; i = i + 1) {
				let gaussWeight = exp(-f32(i * i) / (2.0 * sigma2));
				let sampleUV = baseUV + f32(i) * blurOffset;
				shadowAlpha += sampleInputAlpha(sampleUV) * gaussWeight;
				totalWeight += gaussWeight;
			}
			shadowAlpha = shadowAlpha / max(totalWeight, 0.001);
		} else {
			shadowAlpha = sampleInputAlpha(baseUV);
		}

		// Pass 1: output blurred alpha
		if (passType == 1) {
			return vec4f(0.0, 0.0, 0.0, shadowAlpha);
		}

		// === Pass 2 / 3: colorize shadow (+ composite original on top) ===
		let finalShadowAlpha = shadowAlpha * uniforms.shadowOpacity;
		let shadowColor = vec3f(uniforms.shadowR, uniforms.shadowG, uniforms.shadowB);

		// Premultiplied alpha shadow
		let shadow = vec4f(shadowColor * finalShadowAlpha, finalShadowAlpha);

		// Pass 3: the shadow alone — the caller draws the element over it.
		if (passType == 3) {
			return shadow;
		}

		// Read original element
		let original = textureSample(originalTexture, papLinearSampler, input.texCoord);

		// Composite: original OVER shadow (premultiplied alpha blending)
		return original + shadow * (1.0 - original.a);
	}
`;

/**
 * Wide-radius drop shadow resolve.
 *
 * Reads the two levels of a calibrated Gaussian blur pyramid (BlurPyramid)
 * that bracket the shadow's sigma, lerps them with the variance-space mix
 * factor, then colorizes exactly like DROP_SHADOW_SHADER's pass 2/3. Cost is
 * flat in the radius: the pyramid's per-level kernel is fixed and each level
 * is a quarter of the previous one's texels, where the direct kernel grows
 * 2·radius+1 taps per axis (137 taps per axis at a 68-texel radius).
 */
export const DROP_SHADOW_PYRAMID_SHADER = /* wgsl */ `
	struct Uniforms {
		// rgb: shadow color, a: shadow opacity.
		shadowColor: vec4f,
		// x: variance-calibrated lerp between the lo and hi levels,
		// y: 1 = composite the original element on top, 0 = shadow only,
		// zw: offset of the shadow in texels.
		control: vec4f,
		// Used-area sampling ctl per level: xy = used/quantized uv scale,
		// zw = half texel of the used region (clamp margin).
		loCtl: vec4f,
		hiCtl: vec4f,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;
	@group(1) @binding(1) var loTexture: texture_2d<f32>;
	@group(1) @binding(2) var hiTexture: texture_2d<f32>;
	@group(1) @binding(3) var originalTexture: texture_2d<f32>;

	fn sampleLevel(tex: texture_2d<f32>, ctl: vec4f, regionUv: vec2f) -> f32 {
		let clamped = clamp(regionUv, ctl.zw, vec2f(1.0) - ctl.zw);
		return textureSampleLevel(tex, papLinearSampler, clamped * ctl.xy, 0.0).a;
	}

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		let shadowUv = input.texCoord - uniforms.control.zw / papFrame.sourceSize;
		let lo = sampleLevel(loTexture, uniforms.loCtl, shadowUv);
		let hi = sampleLevel(hiTexture, uniforms.hiCtl, shadowUv);
		let shadowAlpha = mix(lo, hi, uniforms.control.x) * uniforms.shadowColor.a;
		let shadow = vec4f(uniforms.shadowColor.rgb * shadowAlpha, shadowAlpha);
		if (uniforms.control.y < 0.5) {
			return shadow;
		}
		let original = textureSampleLevel(originalTexture, papLinearSampler, input.texCoord, 0.0);
		return original + shadow * (1.0 - original.a);
	}
`;

/** Spread pass — the shared jump-flood field turns dilation / erosion into a
 *  distance threshold: distance to the silhouette for spread > 0, distance to
 *  the background for spread < 0. Also applies the shadow offset, replacing
 *  the main shader's pass 0. */
export const DROP_SHADOW_SPREAD_SHADER = /* wgsl */ `
	struct Uniforms {
		offsetX: f32,
		offsetY: f32,
		spreadRadius: f32,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;
	@group(1) @binding(1) var coordTexture: texture_2d<f32>;

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		let dims = vec2i(textureDimensions(coordTexture, 0));
		let samplePos = input.position.xy - vec2f(uniforms.offsetX, uniforms.offsetY);
		let isInside = all(samplePos >= vec2f(0.0)) && all(samplePos < vec2f(dims));
		if (!isInside) {
			return vec4f(0.0);
		}
		let seed = textureLoad(coordTexture, vec2i(samplePos), 0).xy;

		var alpha = 0.0;
		if (uniforms.spreadRadius > 0.0) {
			// Dilation: solid up to the spread distance from the silhouette.
			if (seed.x > -1e5) {
				let dist = distance(seed, samplePos);
				alpha = 1.0 - smoothstep(uniforms.spreadRadius - 0.75, uniforms.spreadRadius + 0.75, dist);
			}
		} else {
			// Erosion: keep only pixels deeper than |spread| from the background.
			if (seed.x > -1e5) {
				let dist = distance(seed, samplePos);
				alpha = smoothstep(-uniforms.spreadRadius - 0.75, -uniforms.spreadRadius + 0.75, dist);
			} else {
				// No background within flood reach: deep inside the silhouette.
				alpha = 1.0;
			}
		}
		return vec4f(0.0, 0.0, 0.0, alpha);
	}
`;

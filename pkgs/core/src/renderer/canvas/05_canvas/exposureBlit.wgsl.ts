/**
 * Exposure Blit Shader - Apply exposure and simulate PQ encode/decode roundtrip.
 *
 * The shader simulates the same pipeline as AVIF HDR export:
 *   linear × exposure → EDR headroom clamp → PQ encode → 10-bit quantize →
 *   PQ decode → linear
 *
 * This ensures the canvas preview matches the AVIF viewer output.
 * The canvas colorSpace:"display-p3" applies sRGB transfer on display.
 *
 * Uniforms:
 *   exposure:    EV stops (0 = no change)
 *   maxNits:     BT.2408 reference white (203 cd/m²). Must match exporter.
 *   edrHeadroom: max linear value as multiple of SDR white. Must match exporter.
 */
export const EXPOSURE_BLIT_SHADER = /* wgsl */ `
		struct ExposureUniforms {
			exposure: f32,
			maxNits: f32,
			edrHeadroom: f32,
		}

		struct PremultipliedColor {
			value: vec4f,
		}

		struct StraightColor {
			rgb: vec3f,
			alpha: f32,
		}

		@group(0) @binding(0) var<uniform> exposureUniforms: ExposureUniforms;
		@group(0) @binding(1) var texSampler: sampler;
		@group(0) @binding(2) var sourceTexture: texture_2d<f32>;

	struct VertexOutput {
		@builtin(position) position: vec4f,
		@location(0) texCoord: vec2f,
	}

	// sRGB EOTF: gamma signal [0,∞) → linear light [0,∞)
	// Canvas colorSpace is "display-p3" which uses sRGB transfer.
	// Values > 1.0 are extrapolated for HDR (toneMapping: "extended").
	fn srgbEotf(v: f32) -> f32 {
		if (v <= 0.04045) { return v / 12.92; }
		return pow((v + 0.055) / 1.055, 2.4);
	}

	// sRGB OETF: linear light [0,∞) → gamma signal [0,∞)
		fn srgbOetf(v: f32) -> f32 {
			if (v <= 0.0031308) { return 12.92 * v; }
			return 1.055 * pow(v, 1.0 / 2.4) - 0.055;
		}

		fn toStraight(color: PremultipliedColor) -> StraightColor {
			return StraightColor(color.value.rgb / color.value.a, color.value.a);
		}

		fn toPremultiplied(color: StraightColor) -> PremultipliedColor {
			return PremultipliedColor(vec4f(color.rgb * color.alpha, color.alpha));
		}

		// PQ constants (SMPTE ST 2084)
		const PQ_M1: f32 = 0.1593017578125;
		const PQ_M2: f32 = 78.84375;
	const PQ_C1: f32 = 0.8359375;
	const PQ_C2: f32 = 18.8515625;
	const PQ_C3: f32 = 18.6875;

	fn pqOetf(nits: f32) -> f32 {
		let y = nits / 10000.0;
		let yPow = pow(max(y, 0.0), PQ_M1);
		let num = PQ_C1 + PQ_C2 * yPow;
		let den = 1.0 + PQ_C3 * yPow;
		return pow(num / den, PQ_M2);
	}

	fn pqEotf(pq: f32) -> f32 {
		let pqPow = pow(max(pq, 0.0), 1.0 / PQ_M2);
		let num = max(pqPow - PQ_C1, 0.0);
		let den = PQ_C2 - PQ_C3 * pqPow;
		return 10000.0 * pow(num / den, 1.0 / PQ_M1);
	}

	// PQ roundtrip on LINEAR input: encode → 10-bit quantize → decode.
	// Input/output are linear light relative to maxNits (1.0 = SDR white).
	fn pqRoundtripLinear(linear: f32, maxNits: f32, headroom: f32) -> f32 {
		let clamped = min(linear, headroom);
		let pq = pqOetf(clamped * maxNits);
		let quantized = round(pq * 1023.0) / 1023.0;
		return pqEotf(quantized) / maxNits;
	}

	@vertex
	fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
		var output: VertexOutput;

		var positions = array<vec2f, 6>(
			vec2f(-1.0, -1.0),
			vec2f(1.0, -1.0),
			vec2f(-1.0, 1.0),
			vec2f(-1.0, 1.0),
			vec2f(1.0, -1.0),
			vec2f(1.0, 1.0),
		);

		var texCoords = array<vec2f, 6>(
			vec2f(0.0, 1.0),
			vec2f(1.0, 1.0),
			vec2f(0.0, 0.0),
			vec2f(0.0, 0.0),
			vec2f(1.0, 1.0),
			vec2f(1.0, 0.0),
		);

		output.position = vec4f(positions[vertexIndex], 0.0, 1.0);
		output.texCoord = texCoords[vertexIndex];
		return output;
	}

		@fragment
		fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
			let premultiplied = PremultipliedColor(
				textureSample(sourceTexture, texSampler, input.texCoord),
			);
			if (premultiplied.value.a <= 0.0) {
				return vec4f(0.0);
			}
			let straight = toStraight(premultiplied);
			let scale = pow(2.0, exposureUniforms.exposure);

			let maxNits = exposureUniforms.maxNits;
			let headroom = exposureUniforms.edrHeadroom;

			let linR = srgbEotf(straight.rgb.r);
			let linG = srgbEotf(straight.rgb.g);
			let linB = srgbEotf(straight.rgb.b);

		let expR = linR * scale;
		let expG = linG * scale;
		let expB = linB * scale;

		// Shows the 10-bit quantization of an AVIF export.
		let r = pqRoundtripLinear(expR, maxNits, headroom);
		let g = pqRoundtripLinear(expG, maxNits, headroom);
			let b = pqRoundtripLinear(expB, maxNits, headroom);

			return toPremultiplied(
				StraightColor(
					vec3f(srgbOetf(r), srgbOetf(g), srgbOetf(b)),
					straight.alpha,
				),
			).value;
		}
	`;

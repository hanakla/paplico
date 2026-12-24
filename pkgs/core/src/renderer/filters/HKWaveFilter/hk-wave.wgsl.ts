export const HK_WAVE_SHADER = /* wgsl */ `
struct Uniforms {
	amplitude: f32,
	frequency: f32,
	angleRad: f32,
	crossWave: f32,
	time: f32,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

fn rotate2DAroundOrigin(coord: vec2f, angle: f32) -> vec2f {
	let sinVal = sin(angle);
	let cosVal = cos(angle);
	return vec2f(
		coord.x * cosVal - coord.y * sinVal,
		coord.x * sinVal + coord.y * cosVal,
	);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let dims = papFrame.sourceSize;
	let texCoord = input.texCoord;

	let dpiScale = papFrame.texelsPerWorld;

	// Amplitude scaled by DPI
	let pixelNorm = vec2f(1.0) / dims;
	let amplitudeNorm = pixelNorm * vec2f(uniforms.amplitude * dpiScale);
	let frequency = uniforms.frequency * 3.14159;

	// Center-normalized coordinates of the FULL element rect, so the wave
	// phase stays anchored to the element instead of the bake rect
	let stableUV = papUvToWorld(texCoord) / papFrame.regionSize;
	let centerCoord = stableUV * 2.0 - 1.0;

	// Calculate main wave based on angle
	let rotatedCoord = rotate2DAroundOrigin(centerCoord, uniforms.angleRad);

	// Wave phases
	let wavePhase = rotatedCoord.x * frequency;
	let crossWavePhase = rotatedCoord.y * frequency;

	// Pixel-unit amplitude normalized and applied
	let distortion = sin(wavePhase + uniforms.time * 0.1) * amplitudeNorm.y;

	// Cross wave
	let crossDistortion = sin(crossWavePhase + uniforms.time * 0.1) * amplitudeNorm.x * uniforms.crossWave;

	// The displacement is a pure offset: rotate it back into texture axes and
	// apply it to the real bake UV. The 0.5 factor maps the [-1, 1] space the
	// distortion is computed in onto UV, the magnitude saved documents were
	// authored with.
	let offsetUV = rotate2DAroundOrigin(vec2f(crossDistortion, distortion), -uniforms.angleRad) * 0.5;

	// Clamp coordinates to prevent sampling outside texture bounds
	let clampedCoord = clamp(texCoord + offsetUV, vec2f(0.0), vec2f(1.0));

	return textureSample(papInput, papLinearSampler, clampedCoord);
}
`;

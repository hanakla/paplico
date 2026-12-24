export const HK_SMEAR_SHADER = /* wgsl */ `
struct Uniforms {
	angle: f32,
	intensity: f32,
	streakLength: f32,
	streakWidth: f32,
	softness: f32,
	randomSeed: f32,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

fn random(co: vec2f) -> f32 {
	return fract(sin(dot(co, vec2f(12.9898, 78.233))) * 43758.5453);
}

fn noise(p: vec2f, seed: f32) -> f32 {
	let pi = floor(p);
	let pf = fract(p);

	let seedVec = vec2f(seed, seed * 1.374);

	let n00 = random(pi + seedVec);
	let n10 = random(pi + vec2f(1.0, 0.0) + seedVec);
	let n01 = random(pi + vec2f(0.0, 1.0) + seedVec);
	let n11 = random(pi + vec2f(1.0, 1.0) + seedVec);

	let u = pf * pf * (3.0 - 2.0 * pf);

	let nx0 = mix(n00, n10, u.x);
	let nx1 = mix(n01, n11, u.x);

	return mix(nx0, nx1, u.y);
}

fn fractalNoise(p: vec2f, seed: f32) -> f32 {
	var value = 0.0;
	var amplitude = 0.5;
	var frequency = 1.0;
	let octaves = 4;
	let lacunarity = 2.0;
	let persistence = 0.5;

	for (var i = 0; i < octaves; i = i + 1) {
		value = value + noise(p * frequency, seed + f32(i) * 13.371) * amplitude;
		amplitude = amplitude * persistence;
		frequency = frequency * lacunarity;
	}

	return value;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let texCoord = input.texCoord;
	let originalColor = textureSample(papInput, papLinearSampler, texCoord);

	if (uniforms.intensity <= 0.0) {
		return originalColor;
	}

	let angleRad = uniforms.angle * 3.14159265359 / 180.0;
	// Screen-space angle (0° = right, CCW-positive) in UV space (Y down).
	let streakDir = vec2f(cos(angleRad), -sin(angleRad));
	let streakPerp = vec2f(-streakDir.y, streakDir.x);

	// Streak-space noise coords in world px: long wavelength along the
	// direction, short across it, producing fiber-like streaks.
	let posPx = papUvToWorld(texCoord);
	let streakUV = vec2f(
		dot(posPx, streakDir) / max(uniforms.streakLength, 1.0),
		dot(posPx, streakPerp) / max(uniforms.streakWidth, 0.5)
	);

	// Dry-brush breakup: erode coverage where streak noise falls below the
	// threshold. originalColor is premultiplied, so scaling the whole vector
	// erodes color and alpha together.
	let streakNoise = fractalNoise(streakUV, uniforms.randomSeed * 100.0);
	let keep = smoothstep(
		uniforms.intensity - uniforms.softness,
		uniforms.intensity + uniforms.softness,
		streakNoise
	);
	return originalColor * keep;
}
`;

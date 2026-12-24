export const HK_GLITCH_SHADER = /* wgsl */ `
struct Uniforms {
	intensity: f32,
	colorShift: f32,
	slices: f32,
	angle: f32,
	bias: f32,
	seed: f32,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

// A position past an edge of the picture reads the outermost texel that the
// picture covers whole. How much it covers of the texel at its edge depends on
// where the edge lies on the texel grid, which changes with the zoom.
fn clampToPicture(uv: vec2f) -> vec2f {
	let size = papFrame.sourceSize;
	let first = papWorldToUv(vec2f(0.0)) * size;
	let last = papWorldToUv(papFrame.regionSize) * size;
	let low = max(floor(first + 0.01), vec2f(0.0));
	let high = min(ceil(last - 0.01), size);
	let lowWhole = max(ceil(first - 0.01), vec2f(0.0)) + 0.5;
	let highWhole = min(floor(last + 0.01), size) - 0.5;
	let texel = uv * size;
	let clamped = max(lowWhole, min(texel, highWhole));
	return select(clamped, texel, (texel >= low) & (texel < high)) / size;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let dims = papFrame.sourceSize;
	let texCoord = input.texCoord;
	// Element-rect UV → bake UV conversion for displacement amounts, so they
	// cover the same world distance at any zoom (identity for an unclamped bake)
	let uvScale = papFrame.regionSize * papFrame.texelsPerWorld / papFrame.sourceSize;

	var shiftedCoord = texCoord;

	if (uniforms.intensity > 0.0) {
		// Calculate diagonal slices based on angle
		let angle = uniforms.angle * 3.14159265359 / 180.0;

		// Determine slice using rotated coordinate in element-rect UV, so the
		// slicing stays anchored to the element instead of the bake rect
		let stableUV = papUvToWorld(texCoord) / papFrame.regionSize;
		let sliceCoord = stableUV.x * sin(angle) + stableUV.y * cos(angle);
		let sliceIndex = floor(sliceCoord * uniforms.slices);

		let seed = uniforms.seed;
		let random = fract(sin(sliceIndex * 43758.5453 + seed) * 43758.5453);

		if (random < uniforms.intensity) {
			let shift = (random - 0.5 + uniforms.bias * 0.5) * uniforms.intensity;

			// Shift direction perpendicular to angle
			let shiftAngle = angle;
			let xShift = shift * cos(shiftAngle);
			let yShift = shift * sin(shiftAngle);

			shiftedCoord = clampToPicture(texCoord + vec2f(xShift, yShift) * uvScale);
		}
	}

	let rOffset = uniforms.colorShift * uvScale.x;

	let rCoord = clampToPicture(vec2f(shiftedCoord.x + rOffset, shiftedCoord.y));
	let gCoord = shiftedCoord;
	let bCoord = clampToPicture(vec2f(shiftedCoord.x - rOffset, shiftedCoord.y));

	let rC = textureSample(papInput, papNearestSampler, rCoord);
	let gC = textureSample(papInput, papNearestSampler, gCoord);
	let bC = textureSample(papInput, papNearestSampler, bCoord);

	let a = (rC.a + gC.a + bC.a) / 3.0;

	let outColor = vec4f(rC.r, gC.g, bC.b, a);

	return outColor;
}
`;

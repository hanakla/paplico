/**
 * Ported from AviUtl script "RadRotDirBlur_S" by sigma-axis
 * Original: https://github.com/sigma-axis/aviutl_script_RadRotDirBlur_S
 * License: MIT - https://github.com/sigma-axis/aviutl_script_RadRotDirBlur_S/blob/main/LICENSE
 */

export const HK_RADIAL_ROT_DIR_SHADER = /* wgsl */ `
struct Uniforms {
	count: f32,
	scaleRotMat: mat2x2f,
	delta: vec2f,
	iniScaleRotMat: mat2x2f,
	iniDelta: vec2f,
	center: vec2f,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let texCoord = input.texCoord;
	let count = i32(uniforms.count);

	var v = uniforms.iniScaleRotMat * (texCoord - uniforms.center + uniforms.iniDelta);
	var d = uniforms.iniScaleRotMat * uniforms.delta;

	// Samples are premultiplied, so their plain mean is the correct
	// premultiplied result — no unpremultiply, which blew semi-transparent
	// areas out to white when the straight-alpha rgb hit the compositor.
	var color = textureSample(papInput, papLinearSampler, v + uniforms.center);

	for (var i = 0; i < count; i++) {
		v = uniforms.scaleRotMat * (v + d);
		d = uniforms.scaleRotMat * d;

		color += textureSample(papInput, papLinearSampler, v + uniforms.center);
	}

	return color / f32(count + 1);
}
`;

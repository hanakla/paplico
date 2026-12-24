import { SVG_PREMULTIPLY_WGSL } from "../svg/svg-wgsl-includes";

export const HK_POSTERIZATION_SHADER = /* wgsl */ `
struct Uniforms {
	levels: i32,
	strength: f32,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

fn posterizeChannel(value: f32, levels: f32) -> f32 {
	return floor(value * (levels - 1.0) + 0.5) / (levels - 1.0);
}

fn posterizeColor(color: vec3f, levels: f32) -> vec3f {
	return vec3f(
		posterizeChannel(color.r, levels),
		posterizeChannel(color.g, levels),
		posterizeChannel(color.b, levels),
	);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let texCoord = input.texCoord;
	// The input is premultiplied. Processing it as is would skew the color of
	// semi-transparent edges toward black.
	let originalColor = unpremultiply(textureSample(papInput, papLinearSampler, texCoord));

	let levels = f32(uniforms.levels);
	let posterizedRGB = posterizeColor(originalColor.rgb, levels);

	let finalColor = vec4f(
		mix(originalColor.rgb, posterizedRGB, uniforms.strength),
		originalColor.a,
	);

	return premultiply(finalColor);
}

${SVG_PREMULTIPLY_WGSL}
`;

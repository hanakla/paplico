export const SVG_FLOOD_SHADER = /* wgsl */ `
	struct Uniforms {
		// Premultiplied flood color.
		color: vec4f,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		return uniforms.color;
	}
`;

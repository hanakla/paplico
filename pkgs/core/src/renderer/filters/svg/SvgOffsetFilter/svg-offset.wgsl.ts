import { SVG_TEXEL_FETCH_WGSL } from "../svg-wgsl-includes";

export const SVG_OFFSET_SHADER = /* wgsl */ `
	struct Uniforms {
		// Whole-texel shift in texture space (Y down).
		offset: vec2i,
		inputMode: u32,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;

	${SVG_TEXEL_FETCH_WGSL}

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		let p = vec2i(floor(input.position.xy)) - uniforms.offset;
		return fetchInput(papInput, p, uniforms.inputMode);
	}
`;

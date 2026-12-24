import { PROJECTIVE_QUAD_WGSL } from "../../shaders/quadProjection.wgsl";

/**
 * Draws the world quad of a silhouette into the larger frame of an underlay. The
 * weights per corner (`computeQuadProjectiveWeights`) turn the linear UV
 * interpolation of the GPU's triangles into the projective one that a rotated
 * solid needs.
 */
export const COVERAGE_PLACE_SHADER = /* wgsl */ `
${PROJECTIVE_QUAD_WGSL}

	struct Uniforms {
		// Quad corners in the NDC of the underlay: xy = TL, zw = TR.
		cornersTlTr: vec4f,
		// xy = BR, zw = BL.
		cornersBrBl: vec4f,
		// Used sub-rect of the coverage texture (minU, minV, maxU, maxV).
		uvRect: vec4f,
		// Projective weights per corner (TL, TR, BR, BL).
		quadQ: vec4f,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;

	struct PlacedVertex {
		@builtin(position) position: vec4f,
		@location(0) texCoordQ: vec2f,
		@location(1) q: f32,
	}

	@vertex
	fn placeVertexMain(@builtin(vertex_index) vertexIndex: u32) -> PlacedVertex {
		var positions = array<vec2f, 4>(
			uniforms.cornersTlTr.xy,
			uniforms.cornersTlTr.zw,
			uniforms.cornersBrBl.xy,
			uniforms.cornersBrBl.zw,
		);
		var qWeights = array<f32, 4>(
			uniforms.quadQ.x,
			uniforms.quadQ.y,
			uniforms.quadQ.z,
			uniforms.quadQ.w,
		);

		let ci = quadCornerIndex(vertexIndex);
		let uv = quadCornerUv(ci);
		let q = qWeights[ci];
		let texCoord = vec2f(
			mix(uniforms.uvRect.x, uniforms.uvRect.z, uv.x),
			mix(uniforms.uvRect.y, uniforms.uvRect.w, uv.y),
		);

		var output: PlacedVertex;
		output.position = vec4f(positions[ci], 0.0, 1.0);
		output.texCoordQ = texCoord * q;
		output.q = q;
		return output;
	}

	@fragment
	fn fragmentMain(input: PlacedVertex) -> @location(0) vec4f {
		let uv = projectiveQuadUv(input.texCoordQ, input.q);
		return vec4f(0.0, 0.0, 0.0, textureSampleLevel(papInput, papLinearSampler, uv, 0.0).a);
	}
`;

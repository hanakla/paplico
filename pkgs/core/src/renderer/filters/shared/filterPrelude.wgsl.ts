/** Byte size of `PapFilterFrame`. */
export const FILTER_FRAME_BYTES = 80;

/**
 * Declarations that every filter shader starts with: `@group(0)`, a vertex
 * stage that covers the target, and the conversion between texture and region.
 *
 * External filters are written against this text, so within one ABI version the
 * struct only grows at its end and no function changes what it returns.
 * Positions in the region are in world units from its top-left corner, Y down.
 */
export const FILTER_PRELUDE_WGSL = /* wgsl */ `
struct PapFilterFrame {
	// Texels of the chain's input, pool padding included.
	sourceSize: vec2f,
	// Texels of the texture this pass writes.
	outputSize: vec2f,
	// Texel where the content starts in the input. It has a fraction.
	contentOffset: vec2f,
	// Texels of the content without the padding.
	contentSize: vec2f,
	// Where the content starts in the region, in world units.
	contentOrigin: vec2f,
	// Size of the whole region before it was cut to the view, in world units.
	regionSize: vec2f,
	// The element inside the region: x, y, width, height in world units.
	elementRect: vec4f,
	texelsPerWorld: f32,
	// 0 when papCoverageMask is a placeholder.
	hasCoverageMask: u32,
}

@group(0) @binding(0) var<uniform> papFrame: PapFilterFrame;
@group(0) @binding(1) var papInput: texture_2d<f32>;
@group(0) @binding(2) var papLinearSampler: sampler;
@group(0) @binding(3) var papNearestSampler: sampler;
@group(0) @binding(4) var papSourceGraphic: texture_2d<f32>;
@group(0) @binding(5) var papCoverageMask: texture_2d<f32>;

struct VertexOutput {
	@builtin(position) position: vec4f,
	@location(0) texCoord: vec2f,
}

@vertex
fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
	var output: VertexOutput;
	let x = f32((vertexIndex & 1u) << 1u);
	let y = f32(vertexIndex & 2u);
	output.position = vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
	output.texCoord = vec2f(x, y);
	return output;
}

fn papUvToWorld(uv: vec2f) -> vec2f {
	return (uv * papFrame.sourceSize - papFrame.contentOffset) / papFrame.texelsPerWorld
		+ papFrame.contentOrigin;
}

fn papWorldToUv(world: vec2f) -> vec2f {
	return ((world - papFrame.contentOrigin) * papFrame.texelsPerWorld + papFrame.contentOffset)
		/ papFrame.sourceSize;
}

fn papFragToWorld(position: vec4f) -> vec2f {
	return papUvToWorld(position.xy / papFrame.outputSize);
}

// Linear sample that never reads the padding around the content.
fn papSampleInputWorldLinear(world: vec2f) -> vec4f {
	let low = papFrame.contentOffset + 0.5;
	let high = max(low, papFrame.contentOffset + papFrame.contentSize - 0.5);
	let texel = clamp(papWorldToUv(world) * papFrame.sourceSize, low, high);
	return textureSampleLevel(papInput, papLinearSampler, texel / papFrame.sourceSize, 0.0);
}
`;

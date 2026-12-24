export const PIXELATE_SHADER = /* wgsl */ `
struct Uniforms {
	// Block cell size in world px — invariant to rasterization DPI and to
	// the content/capture region size.
	blockWidth: f32,
	blockHeight: f32,
	mode: i32, // 0: bilinear, 1: bicubic
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let texCoord = input.texCoord;

	// Cut the block grid in exact world px anchored to the content corner,
	// not in UV: the texture's UV extent is ceil-quantized per rasterization
	// DPI (resolution = ceil(world * dpiScale)) and the content sits a
	// DPI-dependent sub-texel amount off the texture origin, so a grid
	// divided in UV space drifts with the DPI on both counts.
	let sourceWorld = (texCoord * papFrame.sourceSize - papFrame.contentOffset) / papFrame.texelsPerWorld;
	let effectWorld = sourceWorld + papFrame.contentOrigin;
	let cell = vec2f(uniforms.blockWidth, uniforms.blockHeight);
	let blockIndex = floor(effectWorld / cell);
	let centerWorld = (blockIndex + vec2f(0.5, 0.5)) * cell - papFrame.contentOrigin;
	let downscaledCoord = clamp(
		(centerWorld * papFrame.texelsPerWorld + papFrame.contentOffset) / papFrame.sourceSize,
		vec2f(0.0),
		vec2f(1.0)
	);

	return textureSample(papInput, papNearestSampler, downscaledCoord);
}
`;

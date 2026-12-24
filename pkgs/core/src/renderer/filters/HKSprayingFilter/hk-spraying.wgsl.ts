import { WORLD_CELL_HASH_WGSL } from "../../shaders/worldCellHash.wgsl";

export const HK_SPRAYING_SHADER = /* wgsl */ `
struct Uniforms {
	strength: f32,
	seed: f32,
	blockSize: f32,
}

@group(1) @binding(0) var<uniform> uniforms: Uniforms;

${WORLD_CELL_HASH_WGSL}

fn randomOffset(coord: vec2u, seed: u32, strength: f32) -> vec2f {
	let h1 = hash(coord, seed);
	let h2 = hash(coord + vec2u(1u, 0u), seed);

	let angle = hashToFloat(h1) * 6.28318530718;
	let radius = hashToFloat(h2) * strength;

	return vec2f(cos(angle) * radius, sin(angle) * radius);
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
	let dims = papFrame.sourceSize;
	let texCoord = input.texCoord;
	let seed = u32(uniforms.seed);

	// Draw the scatter offsets in world px on world-anchored cells (blockSize
	// and strength are stored in world px), then convert to bake UV.
	let worldPos = papUvToWorld(texCoord);
	let blockCell = worldCell(worldPos, uniforms.blockSize);
	let pixelCell = worldCell(worldPos, 1.0);

	let blockOffset = randomOffset(blockCell, seed, uniforms.strength);
	let pixelOffset = randomOffset(pixelCell, seed + 12345u, uniforms.strength * 0.3);
	let totalOffset = (blockOffset + pixelOffset) * papFrame.texelsPerWorld;

	let sourceCoord = texCoord + totalOffset / dims;

	let clampedCoord = clamp(sourceCoord, vec2f(0.0), vec2f(1.0));
	let sampledColor = textureSample(papInput, papNearestSampler, clampedCoord);
	let inBounds = f32(sourceCoord.x >= 0.0 && sourceCoord.x <= 1.0 && sourceCoord.y >= 0.0 && sourceCoord.y <= 1.0);
	return vec4f(sampledColor.rgb * inBounds, sampledColor.a * inBounds);
}
`;

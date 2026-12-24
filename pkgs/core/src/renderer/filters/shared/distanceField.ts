import {
	type CompiledFilterPass,
	FilterHost,
	type FilterIO,
} from "./FilterHost";
import {
	JUMP_FLOOD_JUMP_SHADER,
	JUMP_FLOOD_SEED_SHADER,
} from "./jumpFlood.wgsl";

/** Each texel holds the coordinate of its nearest seed, or an x of -1e5 or less
 *  when no seed is within reach. */
const FIELD_FORMAT: GPUTextureFormat = "rg32float";

/**
 * Jump-flood distance field over the alpha of `shape`, which has the size of
 * the filter's input. The result is a scratch texture. A pass binds it as
 * `unfilterable-float`.
 */
export function computeDistanceField(
	io: FilterIO,
	shape: GPUTexture,
	/** Longest distance, in texels, that the caller reads from the field. */
	maxDistance: number,
	/** Which texels the distance is measured to. */
	seeds: "covered" | "uncovered",
): GPUTexture {
	const { seed, jump } = getPasses(io.device);
	const acquireField = () =>
		io.acquireScratchTexture("Jump Flood Coord Texture", {
			format: FIELD_FORMAT,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
		});
	let field = acquireField();
	let next = acquireField();
	seed.draw(io, {
		input: shape,
		output: field,
		uniforms: { seedInside: seeds === "covered" ? 1 : 0 },
	});

	const passCount = Math.max(1, Math.ceil(Math.log2(maxDistance + 1)));
	for (let step = 2 ** (passCount - 1); step >= 1; step /= 2) {
		jump.draw(io, { output: next, uniforms: { step }, textures: [field] });
		[field, next] = [next, field];
	}
	io.releaseScratchTexture(next);
	return field;
}

interface DistanceFieldPasses {
	readonly seed: CompiledFilterPass;
	readonly jump: CompiledFilterPass;
}

const passesByDevice = new WeakMap<GPUDevice, DistanceFieldPasses>();

function getPasses(device: GPUDevice): DistanceFieldPasses {
	const existing = passesByDevice.get(device);
	if (existing) return existing;
	const host = new FilterHost(device, FIELD_FORMAT);
	const passes: DistanceFieldPasses = {
		seed: host.compileFullscreenPass({
			label: "Jump Flood Seed",
			wgsl: JUMP_FLOOD_SEED_SHADER,
		}),
		jump: host.compileFullscreenPass({
			label: "Jump Flood Jump",
			wgsl: JUMP_FLOOD_JUMP_SHADER,
			textures: ["unfilterable-float"],
		}),
	};
	passesByDevice.set(device, passes);
	return passes;
}

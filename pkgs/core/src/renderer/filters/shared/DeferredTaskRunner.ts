import { measureGpuBytes } from "../../canvas/00_gpu/TexturePool";
import {
	type FilterTextures,
	findLatestFilterTexture,
	getFilterTexture,
	keepFilterTexture,
} from "../../canvas/01_caches/filterTextures";
import type {
	DeferredTaskQueue,
	KeptTextureScope,
} from "../../canvas/02_primitives/FilterRenderer";
import type {
	CompiledFilterPass,
	FilterFrame,
	FilterHost,
	FilterIO,
} from "./FilterHost";

/** What a deferred task works on. */
export interface SourcePixels {
	/** `io.source`, with 8 bits per channel, so values above white are cut off. */
	readonly pixels: ImageData;
	/** Where the content lies in `pixels`. */
	readonly frame: FilterFrame;
}

/** Makes an image from the source of a filter, on the CPU. */
export type DeferredTask = (source: SourcePixels) => Promise<ImageData>;

/** Bytes per row of a texture copy are a multiple of this. */
const COPY_ROW_ALIGNMENT = 256;

/** Runs of one filter on one element at a time. While the view moves, every
 *  frame can cut another part out of the element. */
const MAX_RUNS_PER_OWNER = 2;

/**
 * Runs the tasks of a filter, whose results arrive later than the render that
 * needs them.
 *
 * A render gets the last result, and records a copy of its input. Once the
 * commands ran, the task works on that copy, unless the kept result was made
 * from the same input.
 */
export class DeferredTaskRunner {
	private readonly toBytes: CompiledFilterPass;

	public constructor(host: FilterHost) {
		this.toBytes = host.compileFullscreenPass({
			label: "Deferred Task Readback",
			wgsl: COPY_WGSL,
			format: "rgba8unorm",
		});
	}

	/** Hand `task` to `queue`, and return the last result. `params` are the
	 *  settings that the task depends on. */
	public dispatch(
		io: FilterIO,
		{ enqueue }: DeferredTaskQueue,
		{ textures, owner }: KeptTextureScope,
		params: object,
		task: DeferredTask,
	): GPUTexture | null {
		const prefix = `${owner}/task/`;
		const key = prefix + JSON.stringify(io.frame);
		// Until its own result arrives, that of another part or density stands in.
		const shown =
			getFilterTexture(textures, key) ??
			findLatestFilterTexture(textures, prefix);

		const runsOfOwner = [...textures.running].filter(([runKey]) =>
			runKey.startsWith(prefix),
		);
		const underWay =
			textures.running.get(key) ??
			(runsOfOwner.length >= MAX_RUNS_PER_OWNER ? runsOfOwner[0][1] : null);
		if (underWay) underWay.isOutdated = true;
		else enqueue(...this.recordReadback(io, textures, key, params, task));
		// Only textures are kept under these keys.
		return (shown?.result?.value as GPUTexture | undefined) ?? null;
	}

	/** Record a copy of the input. The first function returned runs the task on it,
	 *  and resolves to whether the canvas has to draw again: the image changed, or
	 *  another render came meanwhile. The second one gives the copy up. */
	private recordReadback(
		io: FilterIO,
		textures: FilterTextures,
		key: string,
		params: object,
		task: DeferredTask,
	): Parameters<DeferredTaskQueue["enqueue"]> {
		const { device, frame } = io;
		const { width, height } = frame.sourceSize;
		const bytes = io.acquireScratchTexture("Deferred Task Input", {
			format: "rgba8unorm",
		});
		this.toBytes.draw(io, { input: io.source, output: bytes });
		const bytesPerRow =
			Math.ceil((width * 4) / COPY_ROW_ALIGNMENT) * COPY_ROW_ALIGNMENT;
		const buffer = device.createBuffer({
			label: "Deferred Task Readback",
			size: bytesPerRow * height,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		io.commandEncoder.copyTextureToBuffer(
			{ texture: bytes },
			{ buffer, bytesPerRow },
			{ width, height },
		);

		const run = async () => {
			// One render can draw an element twice.
			const { entries, running } = textures;
			if (running.has(key)) {
				buffer.destroy();
				return false;
			}
			const progress = { isOutdated: false };
			running.set(key, progress);
			try {
				await buffer.mapAsync(GPUMapMode.READ);
				if (textures.isClosed) return false;
				const input = removeRowPadding(
					new Uint8Array(buffer.getMappedRange()),
					bytesPerRow,
					width,
					height,
				);
				const hash = hashInput(input, JSON.stringify([params, frame]));
				if (entries.get(key)?.hash === hash) return progress.isOutdated;

				const output = await task({
					pixels: toImageData(input, width, height),
					frame,
				});
				if (textures.isClosed) return false;
				const texture = createTexture(device, output);
				keepFilterTexture(
					textures,
					key,
					hash,
					{
						value: texture,
						bytes: measureGpuBytes(texture),
						destroy: () => texture.destroy(),
					},
					false,
				);
				return true;
			} catch (error) {
				if (textures.isClosed) return false;
				console.error("A deferred task of a filter failed", error);
				keepFilterTexture(textures, key, Number.NaN, null, false);
				return progress.isOutdated;
			} finally {
				running.delete(key);
				buffer.destroy();
			}
		};
		return [run, () => buffer.destroy()];
	}
}

const COPY_WGSL = /* wgsl */ `
	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		return textureSampleLevel(papInput, papLinearSampler, input.texCoord, 0.0);
	}
`;

/** Turn premultiplied pixels into an image, whose colors are straight. */
function toImageData(
	input: Uint8Array,
	width: number,
	height: number,
): ImageData {
	const image = new ImageData(width, height);
	for (let i = 0; i < input.length; i += 4) {
		const alpha = input[i + 3];
		if (alpha === 0) continue;
		image.data[i] = (input[i] * 255) / alpha;
		image.data[i + 1] = (input[i + 1] * 255) / alpha;
		image.data[i + 2] = (input[i + 2] * 255) / alpha;
		image.data[i + 3] = alpha;
	}
	return image;
}

/** Upload an image as a premultiplied texture. */
function createTexture(
	device: GPUDevice,
	{ data, width, height }: ImageData,
): GPUTexture {
	const pixels = new Uint8Array(data.length);
	for (let i = 0; i < data.length; i += 4) {
		const alpha = data[i + 3];
		pixels[i] = Math.round((data[i] * alpha) / 255);
		pixels[i + 1] = Math.round((data[i + 1] * alpha) / 255);
		pixels[i + 2] = Math.round((data[i + 2] * alpha) / 255);
		pixels[i + 3] = alpha;
	}
	const texture = device.createTexture({
		label: "Deferred Task Result",
		size: { width, height },
		format: "rgba8unorm",
		usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
	});
	device.queue.writeTexture(
		{ texture },
		pixels,
		{ bytesPerRow: width * 4 },
		{ width, height },
	);
	return texture;
}

function removeRowPadding(
	padded: Uint8Array,
	bytesPerRow: number,
	width: number,
	height: number,
): Uint8Array {
	const pixels = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		const start = y * bytesPerRow;
		pixels.set(padded.subarray(start, start + width * 4), y * width * 4);
	}
	return pixels;
}

/** FNV-1a over the pixels and the settings. */
function hashInput(pixels: Uint8Array, settings: string): number {
	let hash = 0x811c_9dc5;
	const words = new Uint32Array(pixels.buffer);
	for (const word of words) hash = Math.imul(hash ^ word, 0x0100_0193);
	for (let i = 0; i < settings.length; i++) {
		hash = Math.imul(hash ^ settings.charCodeAt(i), 0x0100_0193);
	}
	return hash >>> 0;
}

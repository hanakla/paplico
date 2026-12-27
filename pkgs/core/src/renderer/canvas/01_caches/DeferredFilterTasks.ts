import { measureGpuBytes } from "../00_gpu/TexturePool";
import type { PendingPixels } from "../00_gpu/TextureReadback";
import {
	type FilterTextures,
	findLatestFilterTexture,
	getFilterTexture,
	keepFilterTexture,
} from "./filterTextures";

/** Makes an image from the input of a filter, on the CPU. */
export interface DeferredFilterTask {
	/** Where the result is kept. Tasks for different ones never meet. */
	readonly textures: FilterTextures;
	/** The run of the filter, as the start of the keys of what it keeps. */
	readonly owner: string;
	/** Tells apart the parts and densities that the run gets its input in. */
	readonly frameKey: string;
	/** Everything but the input that the image depends on. */
	readonly paramsKey: string;
	readonly filterUid: string;
	/** Takes and returns pixels whose colors are not premultiplied. */
	readonly makeImage: (pixels: ImageData) => Promise<ImageData>;
}

interface WaitingTask {
	readonly task: DeferredFilterTask;
	readonly input: PendingPixels;
}

interface RunningTask {
	readonly task: DeferredFilterTask;
	/** Whether a render asked for the result meanwhile. */
	isOutdated: boolean;
}

/** Runs of one filter on one element at a time. While the view moves, every
 *  frame can cut another part out of the element. */
const MAX_RUNS_PER_OWNER = 2;

/**
 * The tasks of filters, whose results arrive later than the render that needs
 * them.
 *
 * A render gets the last result, and records a copy of its input. Once the
 * commands were submitted, the task works on that copy, unless the kept result
 * was made from the same input.
 */
export class DeferredFilterTasks {
	/** Tasks whose input is copied by commands that were not submitted yet. */
	private readonly waiting: WaitingTask[] = [];
	private readonly running = new Map<RunningTask, Promise<boolean>>();
	/** How often the image of a filter changed without an edit. */
	private readonly resultRevisions = new Map<string, number>();

	public constructor(
		private readonly device: GPUDevice,
		/** Called when an image changed, or when a render asked for one while it was
		 *  made. */
		private readonly onResultArrived: () => void,
	) {}

	/** The last result of `task`, and whether the task has to run after this
	 *  render. If so, record a copy of its input and pass it to `enqueue`. */
	public request(task: DeferredFilterTask): {
		result: GPUTexture | null;
		needsInput: boolean;
	} {
		const { textures } = task;
		// Until its own result arrives, that of another part or density stands in.
		const shown =
			getFilterTexture(textures, buildResultKey(task)) ??
			findLatestFilterTexture(textures, buildResultKeyPrefix(task));

		const runs = [...this.running.keys()].filter(
			(run) => run.task.textures === textures && run.task.owner === task.owner,
		);
		const underWay =
			runs.find((run) => run.task.frameKey === task.frameKey) ??
			(runs.length >= MAX_RUNS_PER_OWNER ? runs[0] : undefined);
		if (underWay) underWay.isOutdated = true;
		return {
			// Only textures are kept under these keys.
			result: (shown?.result?.value as GPUTexture | undefined) ?? null,
			needsInput: !underWay && !this.isWaiting(task),
		};
	}

	/** Run `task` on `input` once the commands that copy it were submitted. */
	public enqueue(task: DeferredFilterTask, input: PendingPixels): void {
		this.waiting.push({ task, input });
	}

	/** Start the tasks of the last render. Call right after its submit. */
	public startAfterSubmit(): void {
		for (const { task, input } of this.waiting.splice(0)) {
			const run: RunningTask = { task, isOutdated: false };
			this.running.set(run, this.run(run, input));
		}
	}

	/** Give up the tasks of a render that never submitted the copies they read. */
	public discardWaiting(): void {
		for (const { input } of this.waiting.splice(0)) input.destroy();
	}

	public get hasPending(): boolean {
		return this.running.size > 0;
	}

	/** Wait for the tasks that run now. Returns whether another render has to draw
	 *  what they made. */
	public async settle(): Promise<boolean> {
		const results = await Promise.all(this.running.values());
		return results.includes(true);
	}

	/** Number that grows when a result changes the image of a filter. */
	public getResultRevision(filterUid: string): number {
		return this.resultRevisions.get(filterUid) ?? 0;
	}

	/** One render can draw an element twice. */
	private isWaiting({
		textures,
		owner,
		frameKey,
	}: DeferredFilterTask): boolean {
		return this.waiting.some(
			({ task }) =>
				task.textures === textures &&
				task.owner === owner &&
				task.frameKey === frameKey,
		);
	}

	private async run(run: RunningTask, input: PendingPixels): Promise<boolean> {
		const { filterUid } = run.task;
		const hasNewImage = await this.makeResult(run.task, input);
		input.destroy();
		this.running.delete(run);
		if (run.task.textures.isClosed) return false;
		if (!hasNewImage && !run.isOutdated) return false;
		this.resultRevisions.set(filterUid, this.getResultRevision(filterUid) + 1);
		this.onResultArrived();
		return true;
	}

	/** Keep the image that `task` makes of `input`. Returns whether there is a new
	 *  one. */
	private async makeResult(
		task: DeferredFilterTask,
		input: PendingPixels,
	): Promise<boolean> {
		const { textures, frameKey, paramsKey, makeImage } = task;
		const key = buildResultKey(task);
		try {
			const pixels = await input.read();
			if (textures.isClosed) return false;
			const hash = hashInput(pixels, JSON.stringify([paramsKey, frameKey]));
			if (textures.entries.get(key)?.hash === hash) return false;

			const image = await makeImage(
				toImageData(pixels, input.width, input.height),
			);
			if (textures.isClosed) return false;
			const texture = createTexture(this.device, image);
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
			return false;
		}
	}
}

function buildResultKeyPrefix({ owner }: DeferredFilterTask): string {
	return `${owner}/task/`;
}

function buildResultKey(task: DeferredFilterTask): string {
	return buildResultKeyPrefix(task) + task.frameKey;
}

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

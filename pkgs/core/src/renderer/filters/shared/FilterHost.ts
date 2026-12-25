import type { StructuredView } from "webgpu-utils";
import type { Filter } from "../../../schema";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import {
	BlurPyramidBuilder,
	type BlurPyramidLevel,
} from "../../canvas/00_gpu/BlurPyramid";
import type { VertexSlice } from "../../canvas/00_gpu/BufferArena";
import { measureGpuBytes } from "../../canvas/00_gpu/TexturePool";
import {
	getFilterTexture,
	type KeptFilterResult,
	keepFilterTexture,
} from "../../canvas/01_caches/filterTextures";
import type { BackdropBlurLevels } from "../../canvas/02_primitives/BackdropSnapshot";
import type { Filter2DPassBindings } from "../../canvas/02_primitives/FilterRenderer";
import { FILTER_FRAME_BYTES, FILTER_PRELUDE_WGSL } from "./filterPrelude.wgsl";

export interface FullscreenPassDescriptor {
	readonly label: string;
	/** Declares `fragmentMain`, and `@group(1) @binding(0) var<uniform> uniforms`
	 *  when the pass has values of its own. The prelude is put before it. */
	readonly wgsl: string;
	/** Format of the output when it is not the one of the filter chain. */
	readonly format?: GPUTextureFormat;
	/** Sample types of the textures at `@group(1)`, from binding 1 on. */
	readonly textures?: readonly GPUTextureSampleType[];
	/** Whether a read-only storage buffer follows the textures. */
	readonly storage?: boolean;
	/** Layout of the bind group that the filter makes itself, for `@group(2)`. */
	readonly bindGroupLayout?: GPUBindGroupLayout;
}

export interface FilterPassInput {
	/** Missing when the pass reads no earlier picture. */
	readonly input?: GPUTexture;
	readonly output: GPUTexture;
	readonly uniforms?: Record<string, unknown>;
	readonly textures?: readonly GPUTexture[];
	readonly storage?: ArrayBuffer | ArrayBufferView;
	/** For `@group(2)`. It may hold only resources that the filter owns: what
	 *  `FilterIO` lends changes or goes away with the next render. */
	readonly bindGroup?: GPUBindGroup;
}

/** What a filter builds its GPU resources with. Lives as long as the device. */
export class FilterHost {
	public readonly frameBindGroupLayout: GPUBindGroupLayout;

	public constructor(
		public readonly device: GPUDevice,
		/** Format of the textures that a filter chain runs on. */
		public readonly format: GPUTextureFormat,
	) {
		this.frameBindGroupLayout = getFrameResources(device).layout;
	}

	/** Compile a shader that starts with the prelude, for a pipeline that the
	 *  filter makes itself. Its layout has to begin with
	 *  `frameBindGroupLayout`. */
	public compileShader(
		label: string,
		wgsl: string,
	): ReturnType<typeof compileShaderModule> {
		if (/@group\(\s*3\s*\)/.test(wgsl)) {
			throw new Error(`${label}: @group(3) is reserved for the engine`);
		}
		return compileShaderModule(this.device, {
			label: `${label} Shader`,
			code: FILTER_PRELUDE_WGSL + wgsl,
		});
	}

	public compileFullscreenPass(
		descriptor: FullscreenPassDescriptor,
	): CompiledFilterPass {
		return new CompiledFilterPass(this, descriptor);
	}
}

/** A fullscreen pass. Its pipeline is shared by every draw. */
export class CompiledFilterPass {
	private readonly label: string;
	private readonly pipeline: GPURenderPipeline;
	private readonly layout: GPUBindGroupLayout;
	private readonly uniformView: StructuredView | undefined;

	public constructor(
		host: FilterHost,
		{
			label,
			wgsl,
			format = host.format,
			textures = [],
			storage = false,
			bindGroupLayout,
		}: FullscreenPassDescriptor,
	) {
		const { device } = host;
		const { module, uniformViews } = host.compileShader(label, wgsl);
		this.label = label;
		this.uniformView = uniformViews.uniforms;
		this.layout = device.createBindGroupLayout({
			label: `${label} Bind Group Layout`,
			entries: [
				...(this.uniformView
					? [
							{
								binding: 0,
								visibility: GPUShaderStage.FRAGMENT,
								buffer: { type: "uniform" as const },
							},
						]
					: []),
				...textures.map((sampleType, index) => ({
					binding: 1 + index,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType },
				})),
				...(storage
					? [
							{
								binding: 1 + textures.length,
								visibility: GPUShaderStage.FRAGMENT,
								buffer: { type: "read-only-storage" as const },
							},
						]
					: []),
			],
		});
		this.pipeline = device.createRenderPipeline({
			label: `${label} Pipeline`,
			layout: device.createPipelineLayout({
				bindGroupLayouts: [
					host.frameBindGroupLayout,
					this.layout,
					...(bindGroupLayout ? [bindGroupLayout] : []),
				],
			}),
			vertex: { module, entryPoint: "vertexMain" },
			fragment: {
				module,
				entryPoint: "fragmentMain",
				targets: [{ format }],
			},
			primitive: { topology: "triangle-list" },
		});
	}

	/** Record the pass. It replaces the whole content of `output`. */
	public draw(
		io: FilterIO,
		{
			input,
			output,
			uniforms,
			textures = [],
			storage,
			bindGroup,
		}: FilterPassInput,
	): void {
		const entries: GPUBindGroupEntry[] = textures.map((texture, index) => ({
			binding: 1 + index,
			resource: texture.createView(),
		}));
		if (storage) {
			entries.push({
				binding: 1 + textures.length,
				resource: { buffer: io.writeStorage(storage) },
			});
		}
		if (this.uniformView) {
			// Every draw of the pass shares the view. A value that is left out is 0.
			new Uint8Array(this.uniformView.arrayBuffer).fill(0);
			this.uniformView.set(uniforms ?? {});
			entries.push({
				binding: 0,
				resource: { buffer: io.writeUniform(this.uniformView.arrayBuffer) },
			});
		}

		const pass = io.commandEncoder.beginRenderPass({
			label: `${this.label} Pass`,
			timestampWrites: io.timestampWrites(this.label),
			colorAttachments: [
				{
					view: output.createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
				},
			],
		});
		pass.setPipeline(this.pipeline);
		pass.setBindGroup(0, io.createFrameBindGroup(input, output));
		pass.setBindGroup(
			1,
			io.device.createBindGroup({
				label: `${this.label} Bind Group`,
				layout: this.layout,
				entries,
			}),
		);
		if (bindGroup) pass.setBindGroup(2, bindGroup);
		pass.draw(3);
		pass.end();
	}
}

/** What a deferred task works on. */
export interface SourcePixels {
	/** `io.source`, with 8 bits per channel, so values above white are cut off. */
	readonly pixels: ImageData;
	/** Where the content lies in `pixels`. */
	readonly frame: FilterFrame;
}

/** Makes an image from the source of a filter, on the CPU. */
export type DeferredTask = (source: SourcePixels) => Promise<ImageData>;

interface MemoOptions {
	/** Tells apart what one filter keeps. */
	readonly name: string;
	/** Everything but the input that the result depends on, as JSON values. */
	readonly key: unknown;
	/** Whether the result depends on the pixels of `io.source`. It is made in every
	 *  run while the engine cannot tell whether these changed. */
	readonly dependsOnSource?: boolean;
}

/** What one run of a filter reads, writes, and borrows. */
export class FilterIO {
	private cachedFrame: FilterFrame | null = null;
	private readonly scratchTextures = new Set<GPUTexture>();
	private hasDispatchedTask = false;
	private subFilterCount = 0;

	public constructor(
		private readonly bindings: Filter2DPassBindings,
		private readonly runDeferredTask?: (
			io: FilterIO,
			task: DeferredTask,
		) => GPUTexture | null,
	) {}

	public get device(): GPUDevice {
		return this.bindings.device;
	}

	public get commandEncoder(): GPUCommandEncoder {
		return this.bindings.commandEncoder;
	}

	/** Result of the filter before this one, or the input of the chain for the
	 *  first one. Do not write into it, because others may read the same texture.
	 *  `acquireScratchTexture` lends one to write into. */
	public get source(): GPUTexture {
		return this.bindings.sourceTexture;
	}

	/** Input of the chain, before its first filter. Present when the filter
	 *  declares that it reads it. */
	public get sourceGraphic(): GPUTexture | undefined {
		return this.bindings.sourceGraphicTexture;
	}

	/** Shape of the element on the texels of `source`, alpha = coverage. Present
	 *  on a backdrop, when the filter declares that it reads it. */
	public get coverageMask(): GPUTexture | undefined {
		return this.bindings.maskTexture;
	}

	/** A texture that the caller of `runSubFilter` named for this run. */
	public getNamedInput(name: string): GPUTexture | undefined {
		return this.bindings.namedInputs?.get(name);
	}

	/**
	 * Run another registered filter as a part of this one, with `params` in the
	 * version that it declares. Returns false when there is none for `processor`
	 * that processes a texture.
	 */
	public runSubFilter(
		processor: string,
		params: object,
		{
			input,
			output,
			namedInputs,
		}: {
			input: GPUTexture;
			output: GPUTexture;
			namedInputs?: ReadonlyMap<string, GPUTexture>;
		},
	): boolean {
		const handler = this.bindings.filterRegistry?.getHandler(processor);
		if (!handler?.postProcess) return false;
		const { keptTextures } = this.bindings;
		handler.postProcess(
			{
				...this.bindings,
				keptTextures: keptTextures && {
					...keptTextures,
					owner: `${keptTextures.owner}/${this.subFilterCount++}`,
				},
				commandEncoder: this.commandEncoder,
				sourceTexture: input,
				targetTexture: output,
				namedInputs,
				getSourceKey:
					input === this.source ? this.bindings.getSourceKey : undefined,
			},
			createSubFilter(processor, params, handler.paramsVersion),
		);
		return true;
	}

	/** Where the filter leaves its result. */
	public get target(): GPUTexture {
		return this.bindings.targetTexture;
	}

	/** The values of `PapFilterFrame`, for positions worked out on the CPU. */
	public get frame(): FilterFrame {
		this.cachedFrame ??= resolveFilterFrame(this.bindings);
		return this.cachedFrame;
	}

	/** Show the input as it is. */
	public copySourceToTarget(): void {
		this.commandEncoder.copyTextureToTexture(
			{ texture: this.source },
			{ texture: this.target },
			this.frame.sourceSize,
		);
	}

	/** Upload the uniforms of one pass into a buffer that no other pass uses. */
	public writeUniform(data: ArrayBuffer): GPUBuffer {
		return this.bindings.bufferArena.writeUniform(data).buffer;
	}

	public writeStorage(data: ArrayBuffer | ArrayBufferView): GPUBuffer {
		return this.bindings.bufferArena.writeStorage(data).buffer;
	}

	/** Upload the vertices of one draw. Null when there are none. */
	public uploadVertices(
		vertices: Float32Array,
		strideBytes: number,
	): VertexSlice | null {
		return this.bindings.bufferArena.uploadVertices(vertices, strideBytes);
	}

	/**
	 * A texture for the passes of this run, by default of the size of the
	 * input and the format of the output. The engine takes it back when the filter is done.
	 */
	public acquireScratchTexture(
		label: string,
		{
			width = this.frame.sourceSize.width,
			height = this.frame.sourceSize.height,
			format = this.target.format,
			usage = GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC |
				GPUTextureUsage.COPY_DST,
		}: {
			width?: number;
			height?: number;
			format?: GPUTextureFormat;
			usage?: GPUTextureUsageFlags;
		} = {},
	): GPUTexture {
		const texture = this.bindings.texturePool.acquireExact(
			width,
			height,
			format,
			1,
			usage,
			label,
		);
		this.scratchTextures.add(texture);
		return texture;
	}

	/** Give a scratch texture back early, so that a later pass can reuse it. */
	public releaseScratchTexture(texture: GPUTexture): void {
		if (!this.scratchTextures.delete(texture)) return;
		this.bindings.texturePool.release(texture);
	}

	public releaseScratchTextures(): void {
		for (const texture of [...this.scratchTextures]) {
			this.releaseScratchTexture(texture);
		}
	}

	/**
	 * What `create` makes, kept for later renders of the element. It is made again
	 * when `key` differs from the last run. The engine calls `destroy` once the
	 * commands that use the value were submitted and nothing asks for it any more.
	 * It measures a texture or a buffer itself, and needs `bytes` for the GPU
	 * memory of any other value.
	 */
	public memo<T extends GPUTexture | GPUBuffer>(
		options: MemoOptions,
		create: () => Omit<KeptFilterResult<T>, "bytes">,
	): T;
	public memo<T>(options: MemoOptions, create: () => KeptFilterResult<T>): T;
	public memo<T>(
		{ name, key, dependsOnSource = false }: MemoOptions,
		create: () => Omit<KeptFilterResult<T>, "bytes"> & { bytes?: number },
	): T {
		const { keptTextures, getSourceKey, bufferArena } = this.bindings;
		const sourceKey = dependsOnSource ? (getSourceKey?.() ?? null) : "";
		if (!keptTextures || sourceKey === null) {
			const result = create();
			bufferArena.destroyAfterSubmit(result);
			return result.value;
		}
		const { textures, owner } = keptTextures;
		const entryKey = `${owner}/memo/${name}`;
		const hash = JSON.stringify([key, sourceKey]);
		const kept = getFilterTexture(textures, entryKey);
		if (kept?.result && kept.hash === hash) return kept.result.value as T;
		const result = create();
		const { value } = result;
		const bytes =
			value instanceof GPUTexture || value instanceof GPUBuffer
				? measureGpuBytes(value)
				: (result.bytes ?? 0);
		keepFilterTexture(
			textures,
			entryKey,
			hash,
			{ value, bytes, destroy: () => result.destroy() },
			true,
		);
		return value;
	}

	/**
	 * Run `task` on the pixels of `source` after this render, and return the
	 * result that arrived last. Null while there is none, or when the task failed.
	 *
	 * When a result arrives, the canvas draws again, which calls `postProcess`
	 * once more. An export waits for the result. After it succeeded, the task does
	 * not run again for the same pixels, frame and parameters, so its result may depend on nothing
	 * else. Right after a zoom, the texture can still have the size of an earlier
	 * result.
	 *
	 * A filter dispatches at most one task per run.
	 */
	public dispatchDeferredTask(task: DeferredTask): GPUTexture | null {
		if (this.hasDispatchedTask) {
			throw new Error("A filter can dispatch only one deferred task per run");
		}
		this.hasDispatchedTask = true;
		return this.runDeferredTask?.(this, task) ?? null;
	}

	/** Blur levels of `source`, each half the size of the one before. */
	public buildBlurPyramid(
		source: GPUTexture,
		{ width, height }: Size,
		levelCount: number,
		label: string,
	): BlurPyramidLevel[] {
		return getFrameResources(this.device).blurPyramid.build(
			this.commandEncoder,
			this.bindings.bufferArena,
			(levelWidth, levelHeight, format) =>
				this.acquireScratchTexture("Filter Blur Level", {
					width: levelWidth,
					height: levelHeight,
					format,
					usage:
						GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
				}),
			source,
			width,
			height,
			levelCount,
			this.bindings.profiler,
			this.bindings.timingLabel ?? label,
		);
	}

	/** Levels of the backdrop's blur that bracket `worldSigma`, or null when the
	 *  filter has to blur on its own. */
	public getBackdropBlur(worldSigma: number): BackdropBlurLevels | null {
		const sigma = toBackdropBlurSigma(worldSigma, this.frame.texelsPerWorld);
		return sigma > 0 ? (this.bindings.backdropBlur?.(sigma) ?? null) : null;
	}

	public timestampWrites(
		label: string,
	): GPURenderPassTimestampWrites | undefined {
		const { profiler, timingLabel } = this.bindings;
		return profiler?.timestampWrites(timingLabel ?? label);
	}

	/**
	 * The `@group(0)` of a pass from `input` to `output`. A pass cannot bind the
	 * texture it writes, even if its shader does not read it, so a placeholder
	 * takes the place of a shared texture that is the output.
	 */
	public createFrameBindGroup(
		input: GPUTexture | undefined,
		output: GPUTexture,
	): GPUBindGroup {
		if (input === output) {
			throw new Error("A filter pass cannot read the texture it writes");
		}
		const { device, sourceGraphicTexture, maskTexture } = this.bindings;
		const { layout, linearSampler, nearestSampler, placeholder } =
			getFrameResources(device);
		const orPlaceholder = (texture: GPUTexture | undefined) =>
			texture && texture !== output ? texture : placeholder;
		const coverageMask = orPlaceholder(maskTexture);
		return device.createBindGroup({
			label: "Filter Frame Bind Group",
			layout,
			entries: [
				{
					binding: 0,
					resource: {
						buffer: this.writeUniform(
							packFilterFrame(this.frame, output, coverageMask !== placeholder),
						),
					},
				},
				{ binding: 1, resource: (input ?? placeholder).createView() },
				{ binding: 2, resource: linearSampler },
				{ binding: 3, resource: nearestSampler },
				{
					binding: 4,
					resource: orPlaceholder(sourceGraphicTexture).createView(),
				},
				{ binding: 5, resource: coverageMask.createView() },
			],
		});
	}
}

interface Size {
	readonly width: number;
	readonly height: number;
}

interface Point {
	readonly x: number;
	readonly y: number;
}

/** A filter that runs inside another one. */
export function createSubFilter(
	processor: string,
	params: object,
	paramsVersion = 1,
): Filter {
	return {
		uid: processor,
		processor,
		opacity: 1,
		blendMode: "normal",
		paramData: { version: String(paramsVersion), params },
	};
}

/** Where the input of a chain lies in the region that the filter covers. The
 *  fields mean what those of `PapFilterFrame` mean. That one also holds what
 *  differs from pass to pass. */
export interface FilterFrame {
	readonly sourceSize: Size;
	readonly contentOffset: Point;
	readonly contentSize: Size;
	readonly contentOrigin: Point;
	readonly regionSize: Size;
	readonly elementRect: Point & Size;
	readonly texelsPerWorld: number;
}

export function resolveFilterFrame({
	sceneInfo: { textureSize, dpiScale },
	sourceWorldSize,
	sourceContentOffset = { x: 0, y: 0 },
	sourceContentSize = textureSize,
	coordinateSpace,
}: Pick<
	Filter2DPassBindings,
	| "sceneInfo"
	| "sourceWorldSize"
	| "sourceContentOffset"
	| "sourceContentSize"
	| "coordinateSpace"
>): FilterFrame {
	const regionSize = coordinateSpace?.worldSize ??
		sourceWorldSize ?? {
			width: textureSize.width / dpiScale,
			height: textureSize.height / dpiScale,
		};
	return {
		sourceSize: textureSize,
		contentOffset: sourceContentOffset,
		contentSize: sourceContentSize,
		contentOrigin: coordinateSpace?.sourceOffset ?? { x: 0, y: 0 },
		regionSize,
		elementRect: coordinateSpace?.elementRect ?? { x: 0, y: 0, ...regionSize },
		texelsPerWorld: dpiScale,
	};
}

/** The bytes of `PapFilterFrame` for a pass that writes `output`. */
function packFilterFrame(
	frame: FilterFrame,
	output: Size,
	hasCoverageMask: boolean,
): ArrayBuffer {
	const bytes = new ArrayBuffer(FILTER_FRAME_BYTES);
	new Float32Array(bytes).set([
		frame.sourceSize.width,
		frame.sourceSize.height,
		output.width,
		output.height,
		frame.contentOffset.x,
		frame.contentOffset.y,
		frame.contentSize.width,
		frame.contentSize.height,
		frame.contentOrigin.x,
		frame.contentOrigin.y,
		frame.regionSize.width,
		frame.regionSize.height,
		frame.elementRect.x,
		frame.elementRect.y,
		frame.elementRect.width,
		frame.elementRect.height,
		frame.texelsPerWorld,
	]);
	new Uint32Array(bytes)[17] = hasCoverageMask ? 1 : 0;
	return bytes;
}

/** Sigma past which a kernel would read too many texels per pixel. */
const MAX_BACKDROP_BLUR_SIGMA_TEXELS = 150;

/** Sigma, in texels, that the backdrop is blurred with for a filter. */
export function toBackdropBlurSigma(
	worldSigma: number,
	texelsPerWorld: number,
): number {
	return Math.min(worldSigma * texelsPerWorld, MAX_BACKDROP_BLUR_SIGMA_TEXELS);
}

interface FrameResources {
	readonly layout: GPUBindGroupLayout;
	readonly linearSampler: GPUSampler;
	readonly nearestSampler: GPUSampler;
	/** Transparent texel bound where a pass has no texture. */
	readonly placeholder: GPUTexture;
	readonly blurPyramid: BlurPyramidBuilder;
}

const frameResourcesByDevice = new WeakMap<GPUDevice, FrameResources>();

/** What every filter of a device shares. It goes away with the device. */
function getFrameResources(device: GPUDevice): FrameResources {
	const existing = frameResourcesByDevice.get(device);
	if (existing) return existing;

	const visibility =
		GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE;
	const texture = { sampleType: "float" } as const;
	const createSampler = (filter: GPUFilterMode) =>
		device.createSampler({
			label: `Filter Sampler (${filter})`,
			magFilter: filter,
			minFilter: filter,
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
		});
	const resources: FrameResources = {
		layout: device.createBindGroupLayout({
			label: "Filter Frame Bind Group Layout",
			entries: [
				{ binding: 0, visibility, buffer: { type: "uniform" } },
				{ binding: 1, visibility, texture },
				{ binding: 2, visibility, sampler: { type: "filtering" } },
				{ binding: 3, visibility, sampler: { type: "filtering" } },
				{ binding: 4, visibility, texture },
				{ binding: 5, visibility, texture },
			],
		}),
		linearSampler: createSampler("linear"),
		nearestSampler: createSampler("nearest"),
		placeholder: device.createTexture({
			label: "Filter Placeholder Texture",
			size: { width: 1, height: 1 },
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING,
		}),
		blurPyramid: new BlurPyramidBuilder(device),
	};
	frameResourcesByDevice.set(device, resources);
	return resources;
}

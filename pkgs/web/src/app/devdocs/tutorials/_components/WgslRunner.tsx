"use client";

import { useEffect, useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";
import { CodeEditor } from "./CodeEditor";

type WgslRunnerMode = "fragment" | "vertex" | "compute";

type Props = {
	storageKey: string;
	mode?: WgslRunnerMode;
	starter: string;
	solution: string;
	width?: number;
	height?: number;
	worldUnit?: number;
	uniformParams?: [number, number, number, number];
	initialPointer?: { x: number; y: number };
	storageFloats?: Float32Array;
	vertices?: Float32Array;
	vertexFormats?: GPUVertexFormat[];
	instances?: Float32Array;
	instanceFormats?: GPUVertexFormat[];
	indices?: Uint32Array;
	topology?: GPUPrimitiveTopology;
	depthTest?: boolean;
	controls?: React.ReactNode;
	resultLabel?: string;
	editorHeight?: number;
	fullBleed?: boolean;
};

// lint-unused-ignore
export function WgslRunner({
	storageKey,
	mode = "fragment",
	starter,
	solution,
	width = 500,
	height = 360,
	worldUnit = 1,
	uniformParams = [0, 0, 0, 0],
	initialPointer = { x: 40, y: 30 },
	storageFloats,
	vertices,
	vertexFormats = ["float32x2"],
	instances,
	instanceFormats,
	indices,
	topology = "triangle-list",
	depthTest = false,
	controls,
	resultLabel = "GPU の実行結果（キャンバス上でマウスを動かせるよ）",
	editorHeight = 440,
	fullBleed = true,
}: Props) {
	const [draft, setDraft] = useState(starter);
	const [showSolution, setShowSolution] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [gpuUnsupported, setGpuUnsupported] = useState<string | null>(null);
	const [pointer, setPointer] = useState(initialPointer);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const surfaceRef = useRef<SurfaceState | null>(null);
	const resourcesRef = useRef<ReusableGpuResources | null>(null);
	const compiledRef = useRef<CompiledPipeline | null>(null);
	const showSolutionRef = useRef(showSolution);
	showSolutionRef.current = showSolution;

	const displayedSource = showSolution ? solution : draft;
	const lsKey = `tutorial:wgsl:${storageKey}`;

	const handleEditorChange = useEventCallback((next: string) => {
		if (showSolutionRef.current) return;
		setDraft(next);
	});

	const handleReset = useEventCallback(() => {
		setDraft(starter);
		setShowSolution(false);
		try {
			localStorage.removeItem(lsKey);
		} catch {
			// Ignore storage restrictions
		}
	});

	const handlePointerMove = useEventCallback(
		(e: React.PointerEvent<HTMLCanvasElement>) => {
			const rect = e.currentTarget.getBoundingClientRect();
			const sx = ((e.clientX - rect.left) / rect.width) * width;
			const sy = ((e.clientY - rect.top) / rect.height) * height;
			setPointer({
				x: (sx - width / 2) / worldUnit,
				y: -(sy - height / 2) / worldUnit,
			});
		},
	);

	const p0 = uniformParams[0];
	const p1 = uniformParams[1];
	const p2 = uniformParams[2];
	const p3 = uniformParams[3];

	const hasStorage = Boolean(storageFloats);
	const useVertexBuffer = mode === "vertex" && Boolean(vertices);
	const vertexFormatsKey = vertexFormats.join(",");
	const useInstanceBuffer =
		mode === "vertex" && Boolean(instanceFormats && instanceFormats.length > 0);
	const instanceFormatsKey = instanceFormats?.join(",") ?? "";

	const pipelineKey = JSON.stringify([
		displayedSource,
		mode,
		worldUnit,
		hasStorage,
		useVertexBuffer,
		vertexFormatsKey,
		useInstanceBuffer,
		instanceFormatsKey,
		topology,
		depthTest,
	]);

	const drawInputsRef = useRef<DrawInputs>({
		width,
		height,
		pointerX: pointer.x,
		pointerY: pointer.y,
		p0,
		p1,
		p2,
		p3,
		storageFloats,
		vertices,
		instances,
		indices,
		depthTest,
	});
	drawInputsRef.current = {
		width,
		height,
		pointerX: pointer.x,
		pointerY: pointer.y,
		p0,
		p1,
		p2,
		p3,
		storageFloats,
		vertices,
		instances,
		indices,
		depthTest,
	};

	const renderCurrentFrame = useEventCallback(() => {
		const canvas = canvasRef.current;
		const compiled = compiledRef.current;
		if (!canvas || !compiled || compiled.key !== pipelineKey) return;

		const surface = ensureCanvasSurface(
			canvas,
			compiled.device,
			compiled.format,
			drawInputsRef.current.width,
			drawInputsRef.current.height,
			surfaceRef,
		);
		if (!surface) return;

		const resources = ensureGpuResources(compiled.device, resourcesRef);
		try {
			drawWithCompiledPipeline(
				compiled,
				surface,
				resources,
				drawInputsRef.current,
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	});

	// Cleanup GPU buffers/textures on unmount
	useEffect(() => {
		return () => {
			destroyGpuResources(resourcesRef.current);
			resourcesRef.current = null;
			compiledRef.current = null;
			surfaceRef.current = null;
		};
	}, []);

	// Compile shader & pipeline only when WGSL code or pipeline layout changes
	// biome-ignore lint/correctness/useExhaustiveDependencies: vertexFormats/instanceFormats compared via serialized keys in pipelineKey
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;

		let cancelled = false;

		(async () => {
			const device = await getSharedGpuDevice();
			if (cancelled) return;
			if (!device) {
				setGpuUnsupported(
					"このブラウザでは WebGPU が使えないため、GPU プレビューを表示できません。",
				);
				return;
			}
			setGpuUnsupported(null);

			const format = navigator.gpu.getPreferredCanvasFormat();
			const surface = ensureCanvasSurface(
				canvas,
				device,
				format,
				drawInputsRef.current.width,
				drawInputsRef.current.height,
				surfaceRef,
			);
			if (!surface) {
				setGpuUnsupported("WebGPU キャンバスの初期化に失敗しました。");
				return;
			}

			device.pushErrorScope("validation");
			const userModule = device.createShaderModule({ code: displayedSource });
			const info = await userModule.getCompilationInfo();
			await device.popErrorScope();
			if (cancelled) return;

			const errors = info.messages.filter((m) => m.type === "error");
			if (errors.length > 0) {
				setError(
					errors
						.map((m) => `${m.lineNum}行目 (${m.linePos}文字目): ${m.message}`)
						.join("\n"),
				);
				return;
			}

			device.pushErrorScope("validation");
			let compiled: CompiledPipeline | null = null;
			try {
				compiled = compilePipelineForMode({
					key: pipelineKey,
					device,
					format,
					mode,
					userModule,
					worldUnit,
					hasStorage,
					useVertexBuffer,
					vertexFormats,
					useInstanceBuffer,
					instanceFormats,
					topology,
					depthTest,
				});
			} catch (e) {
				await device.popErrorScope();
				if (!cancelled) {
					setError(e instanceof Error ? e.message : String(e));
				}
				return;
			}

			const validationErr = await device.popErrorScope();
			if (cancelled) return;
			if (validationErr) {
				setError(`GPU パイプラインエラー:\n${validationErr.message}`);
				return;
			}

			compiledRef.current = compiled;
			setError(null);
			renderCurrentFrame();
		})();

		return () => {
			cancelled = true;
		};
	}, [pipelineKey]);

	// Synchronously redraw on parameter, pointer, or buffer data updates without clearing or reconfiguring the canvas
	// biome-ignore lint/correctness/useExhaustiveDependencies: triggers synchronous GPU writeBuffer + submit via renderCurrentFrame
	useEffect(() => {
		renderCurrentFrame();
	}, [
		width,
		height,
		pointer.x,
		pointer.y,
		p0,
		p1,
		p2,
		p3,
		storageFloats,
		vertices,
		instances,
		indices,
		depthTest,
	]);

	const wrapperClass = fullBleed
		? "relative left-1/2 right-1/2 -ml-[50vw] -mr-[50vw] my-6 w-screen px-4 sm:px-6"
		: "my-6";

	return (
		<div className={wrapperClass}>
			<div className="mx-auto grid max-w-[1400px] grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(420px,520px)]">
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between text-xs">
						<span className="text-muted-foreground">
							WGSL シェーダーを書いて動かしてみよう
						</span>
						<div className="flex gap-2">
							<button
								type="button"
								onClick={handleReset}
								className="rounded-md border border-border bg-background px-2.5 py-1 font-medium text-foreground shadow-xs hover:bg-muted-hover"
							>
								リセット
							</button>
							<button
								type="button"
								onClick={() => setShowSolution((v) => !v)}
								className="rounded-md border border-border bg-background px-2.5 py-1 font-medium text-foreground shadow-xs hover:bg-muted-hover"
							>
								{showSolution ? "解答を隠す" : "解答を見る"}
							</button>
						</div>
					</div>
					<CodeEditor
						value={displayedSource}
						onChange={handleEditorChange}
						language="wgsl"
						storageKey={showSolution ? undefined : lsKey}
						readOnly={showSolution}
						height={editorHeight}
					/>
					{error && (
						<pre className="overflow-x-auto whitespace-pre-wrap rounded border border-red-600/50 bg-red-500/10 p-2 text-xs text-red-700 dark:text-red-300">
							{error}
						</pre>
					)}
				</div>
				<div className="flex flex-col gap-2">
					<span className="text-xs text-muted-foreground">{resultLabel}</span>
					{gpuUnsupported ? (
						<div className="flex min-h-[240px] items-center justify-center rounded-lg border border-border bg-muted/30 p-4 text-center text-xs text-muted-foreground">
							{gpuUnsupported}
						</div>
					) : (
						<canvas
							ref={canvasRef}
							onPointerMove={handlePointerMove}
							className="block touch-none rounded-lg border border-border bg-[#12141c]"
						/>
					)}
					{controls}
				</div>
			</div>
		</div>
	);
}

type SurfaceState = {
	canvas: HTMLCanvasElement;
	context: GPUCanvasContext;
	device: GPUDevice;
	format: GPUTextureFormat;
	pxW: number;
	pxH: number;
};

type DynamicBufferSlot = {
	buffer: GPUBuffer | null;
	capacity: number;
};

type ReusableGpuResources = {
	device: GPUDevice;
	uniformBuffer: GPUBuffer;
	storage: DynamicBufferSlot;
	vertex: DynamicBufferSlot;
	instance: DynamicBufferSlot;
	index: DynamicBufferSlot;
	depthTex: GPUTexture | null;
	depthW: number;
	depthH: number;
	computeTex: GPUTexture | null;
	computeW: number;
	computeH: number;
};

type CompiledPipeline =
	| {
			key: string;
			kind: "fragment";
			device: GPUDevice;
			format: GPUTextureFormat;
			hasStorage: boolean;
			bgl: GPUBindGroupLayout;
			pipeline: GPURenderPipeline;
	  }
	| {
			key: string;
			kind: "vertex";
			device: GPUDevice;
			format: GPUTextureFormat;
			hasStorage: boolean;
			vertexStrideFloats: number;
			instanceStrideFloats: number;
			bgl: GPUBindGroupLayout;
			pipeline: GPURenderPipeline;
	  }
	| {
			key: string;
			kind: "compute";
			device: GPUDevice;
			format: GPUTextureFormat;
			hasStorage: boolean;
			csBgl: GPUBindGroupLayout;
			computePipeline: GPUComputePipeline;
			blitPipeline: GPURenderPipeline;
			sampler: GPUSampler;
	  };

type DrawInputs = {
	width: number;
	height: number;
	pointerX: number;
	pointerY: number;
	p0: number;
	p1: number;
	p2: number;
	p3: number;
	storageFloats?: Float32Array;
	vertices?: Float32Array;
	instances?: Float32Array;
	indices?: Uint32Array;
	depthTest: boolean;
};

let sharedDevicePromise: Promise<GPUDevice | null> | null = null;

function getSharedGpuDevice(): Promise<GPUDevice | null> {
	if (typeof navigator === "undefined" || !navigator.gpu) {
		return Promise.resolve(null);
	}
	if (!sharedDevicePromise) {
		sharedDevicePromise = (async () => {
			try {
				const adapter = await navigator.gpu.requestAdapter();
				if (!adapter) return null;
				const device = await adapter.requestDevice();
				device.lost.then(() => {
					sharedDevicePromise = null;
				});
				return device;
			} catch {
				sharedDevicePromise = null;
				return null;
			}
		})();
	}
	return sharedDevicePromise;
}

function ensureCanvasSurface(
	canvas: HTMLCanvasElement,
	device: GPUDevice,
	format: GPUTextureFormat,
	width: number,
	height: number,
	surfaceRef: React.RefObject<SurfaceState | null>,
): SurfaceState | null {
	const dpr = window.devicePixelRatio || 1;
	const pxW = Math.max(1, Math.round(width * dpr));
	const pxH = Math.max(1, Math.round(height * dpr));

	const maxWidthCss = `${width}px`;
	const aspectCss = `${width} / ${height}`;
	if (canvas.style.width !== "100%") canvas.style.width = "100%";
	if (canvas.style.maxWidth !== maxWidthCss) {
		canvas.style.maxWidth = maxWidthCss;
	}
	if (canvas.style.aspectRatio !== aspectCss) {
		canvas.style.aspectRatio = aspectCss;
	}

	const current = surfaceRef.current;
	if (
		current &&
		current.canvas === canvas &&
		current.device === device &&
		current.format === format &&
		current.pxW === pxW &&
		current.pxH === pxH &&
		canvas.width === pxW &&
		canvas.height === pxH
	) {
		return current;
	}

	if (canvas.width !== pxW) canvas.width = pxW;
	if (canvas.height !== pxH) canvas.height = pxH;

	const context =
		current?.canvas === canvas ? current.context : canvas.getContext("webgpu");
	if (!context) return null;

	context.configure({ device, format, alphaMode: "premultiplied" });
	const next: SurfaceState = { canvas, context, device, format, pxW, pxH };
	surfaceRef.current = next;
	return next;
}

function ensureGpuResources(
	device: GPUDevice,
	resourcesRef: React.RefObject<ReusableGpuResources | null>,
): ReusableGpuResources {
	const current = resourcesRef.current;
	if (current && current.device === device) {
		return current;
	}
	destroyGpuResources(current);
	const uniformBuffer = device.createBuffer({
		size: 32,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	const next: ReusableGpuResources = {
		device,
		uniformBuffer,
		storage: { buffer: null, capacity: 0 },
		vertex: { buffer: null, capacity: 0 },
		instance: { buffer: null, capacity: 0 },
		index: { buffer: null, capacity: 0 },
		depthTex: null,
		depthW: 0,
		depthH: 0,
		computeTex: null,
		computeW: 0,
		computeH: 0,
	};
	resourcesRef.current = next;
	return next;
}

function destroyGpuResources(resources: ReusableGpuResources | null) {
	if (!resources) return;
	resources.uniformBuffer.destroy();
	resources.storage.buffer?.destroy();
	resources.vertex.buffer?.destroy();
	resources.instance.buffer?.destroy();
	resources.index.buffer?.destroy();
	resources.depthTex?.destroy();
	resources.computeTex?.destroy();
}

function writeDynamicBuffer(
	device: GPUDevice,
	slot: DynamicBufferSlot,
	usage: GPUBufferUsageFlags,
	data: ArrayBufferView,
): GPUBuffer {
	const alignedBytes = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
	if (!slot.buffer || slot.capacity < alignedBytes) {
		slot.buffer?.destroy();
		const nextCap = Math.max(alignedBytes, slot.capacity * 2);
		slot.buffer = device.createBuffer({
			size: nextCap,
			usage: usage | GPUBufferUsage.COPY_DST,
		});
		slot.capacity = nextCap;
	}
	if (data.byteLength > 0) {
		device.queue.writeBuffer(
			slot.buffer,
			0,
			data.buffer,
			data.byteOffset,
			data.byteLength,
		);
	}
	return slot.buffer;
}

function compilePipelineForMode(opts: {
	key: string;
	device: GPUDevice;
	format: GPUTextureFormat;
	mode: WgslRunnerMode;
	userModule: GPUShaderModule;
	worldUnit: number;
	hasStorage: boolean;
	useVertexBuffer: boolean;
	vertexFormats: GPUVertexFormat[];
	useInstanceBuffer: boolean;
	instanceFormats?: GPUVertexFormat[];
	topology: GPUPrimitiveTopology;
	depthTest: boolean;
}): CompiledPipeline {
	const {
		key,
		device,
		format,
		mode,
		userModule,
		worldUnit,
		hasStorage,
		useVertexBuffer,
		vertexFormats,
		useInstanceBuffer,
		instanceFormats,
		topology,
		depthTest,
	} = opts;

	if (mode === "fragment") {
		const vsCode = /* wgsl */ `
struct Uniforms {
	resolution: vec2f,
	pointer: vec2f,
	params: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
	@builtin(position) position: vec4f,
	@location(0) world: vec2f,
	@location(1) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VsOut {
	var pos = array<vec2f, 3>(
		vec2f(-1.0, -1.0),
		vec2f(3.0, -1.0),
		vec2f(-1.0, 3.0),
	);
	let ndc = pos[vi];
	var out: VsOut;
	out.position = vec4f(ndc, 0.0, 1.0);
	out.uv = vec2f((ndc.x + 1.0) * 0.5, (1.0 - ndc.y) * 0.5);
	out.world = vec2f(
		ndc.x * u.resolution.x * 0.5 / ${worldUnit.toFixed(4)},
		ndc.y * u.resolution.y * 0.5 / ${worldUnit.toFixed(4)},
	);
	return out;
}
`;
		const vsModule = device.createShaderModule({ code: vsCode });
		const entries: GPUBindGroupLayoutEntry[] = [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
		];
		if (hasStorage) {
			entries.push({
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "read-only-storage" },
			});
		}
		const bgl = device.createBindGroupLayout({ entries });
		const pipeline = device.createRenderPipeline({
			layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
			vertex: { module: vsModule, entryPoint: "vs" },
			fragment: {
				module: userModule,
				entryPoint: "fs",
				targets: [
					{
						format,
						blend: {
							color: {
								srcFactor: "src-alpha",
								dstFactor: "one-minus-src-alpha",
							},
							alpha: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
							},
						},
					},
				],
			},
			primitive: { topology: "triangle-list" },
		});
		return {
			key,
			kind: "fragment",
			device,
			format,
			hasStorage,
			bgl,
			pipeline,
		};
	}

	if (mode === "vertex") {
		const bufferLayouts: GPUVertexBufferLayout[] = [];
		let vertexStrideFloats = 0;
		if (useVertexBuffer) {
			const { layout, strideFloats } = buildVertexBufferLayout(
				vertexFormats,
				0,
				"vertex",
			);
			bufferLayouts.push(layout);
			vertexStrideFloats = strideFloats;
		}

		let instanceStrideFloats = 0;
		if (useInstanceBuffer && instanceFormats) {
			const { layout, strideFloats } = buildVertexBufferLayout(
				instanceFormats,
				useVertexBuffer ? vertexFormats.length : 0,
				"instance",
			);
			bufferLayouts.push(layout);
			instanceStrideFloats = strideFloats;
		}

		const entries: GPUBindGroupLayoutEntry[] = [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
		];
		if (hasStorage) {
			entries.push({
				binding: 1,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "read-only-storage" },
			});
		}
		const bgl = device.createBindGroupLayout({ entries });
		const pipeline = device.createRenderPipeline({
			layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
			vertex: {
				module: userModule,
				entryPoint: "vs",
				buffers: bufferLayouts,
			},
			fragment: {
				module: userModule,
				entryPoint: "fs",
				targets: [
					{
						format,
						blend: {
							color: {
								srcFactor: "src-alpha",
								dstFactor: "one-minus-src-alpha",
							},
							alpha: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
							},
						},
					},
				],
			},
			primitive: { topology },
			...(depthTest && {
				depthStencil: {
					format: "depth24plus",
					depthWriteEnabled: true,
					depthCompare: "less",
				},
			}),
		});
		return {
			key,
			kind: "vertex",
			device,
			format,
			hasStorage,
			vertexStrideFloats,
			instanceStrideFloats,
			bgl,
			pipeline,
		};
	}

	const csEntries: GPUBindGroupLayoutEntry[] = [
		{
			binding: 0,
			visibility: GPUShaderStage.COMPUTE,
			buffer: { type: "uniform" },
		},
		{
			binding: 2,
			visibility: GPUShaderStage.COMPUTE,
			storageTexture: { access: "write-only", format: "rgba8unorm" },
		},
	];
	if (hasStorage) {
		csEntries.push({
			binding: 1,
			visibility: GPUShaderStage.COMPUTE,
			buffer: { type: "read-only-storage" },
		});
	}
	const csBgl = device.createBindGroupLayout({ entries: csEntries });
	const computePipeline = device.createComputePipeline({
		layout: device.createPipelineLayout({ bindGroupLayouts: [csBgl] }),
		compute: { module: userModule, entryPoint: "cs" },
	});

	const blitShader = device.createShaderModule({
		code: /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;

struct Out {
	@builtin(position) pos: vec4f,
	@location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> Out {
	var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
	let ndc = p[vi];
	var o: Out;
	o.pos = vec4f(ndc, 0.0, 1.0);
	o.uv = vec2f((ndc.x + 1.0) * 0.5, (1.0 - ndc.y) * 0.5);
	return o;
}

@fragment
fn fs(in: Out) -> @location(0) vec4f {
	return textureSample(srcTex, srcSamp, in.uv);
}
`,
	});
	const sampler = device.createSampler({
		magFilter: "nearest",
		minFilter: "nearest",
	});
	const blitPipeline = device.createRenderPipeline({
		layout: "auto",
		vertex: { module: blitShader, entryPoint: "vs" },
		fragment: {
			module: blitShader,
			entryPoint: "fs",
			targets: [{ format }],
		},
	});

	return {
		key,
		kind: "compute",
		device,
		format,
		hasStorage,
		csBgl,
		computePipeline,
		blitPipeline,
		sampler,
	};
}

function drawWithCompiledPipeline(
	compiled: CompiledPipeline,
	surface: SurfaceState,
	resources: ReusableGpuResources,
	inputs: DrawInputs,
) {
	const { device } = compiled;
	const { context, pxW, pxH } = surface;

	const uniformData = new Float32Array([
		inputs.width,
		inputs.height,
		inputs.pointerX,
		inputs.pointerY,
		inputs.p0,
		inputs.p1,
		inputs.p2,
		inputs.p3,
	]);
	device.queue.writeBuffer(resources.uniformBuffer, 0, uniformData);

	let storageBuffer: GPUBuffer | null = null;
	if (compiled.hasStorage) {
		const storageData =
			inputs.storageFloats && inputs.storageFloats.byteLength >= 16
				? inputs.storageFloats
				: padStorageFloats(inputs.storageFloats);
		storageBuffer = writeDynamicBuffer(
			device,
			resources.storage,
			GPUBufferUsage.STORAGE,
			storageData,
		);
	}

	if (compiled.kind === "fragment") {
		const bgEntries: GPUBindGroupEntry[] = [
			{ binding: 0, resource: { buffer: resources.uniformBuffer } },
		];
		if (storageBuffer) {
			bgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
		}
		const bindGroup = device.createBindGroup({
			layout: compiled.bgl,
			entries: bgEntries,
		});

		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: context.getCurrentTexture().createView(),
					clearValue: { r: 0.07, g: 0.08, b: 0.11, a: 1 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
		});
		pass.setPipeline(compiled.pipeline);
		pass.setBindGroup(0, bindGroup);
		pass.draw(3);
		pass.end();
		device.queue.submit([encoder.finish()]);
		return;
	}

	if (compiled.kind === "vertex") {
		let vertexBuffer: GPUBuffer | null = null;
		let vertexCount = 3;
		if (compiled.vertexStrideFloats > 0) {
			if (inputs.vertices && inputs.vertices.length > 0) {
				vertexCount = Math.floor(
					inputs.vertices.length / compiled.vertexStrideFloats,
				);
				vertexBuffer = writeDynamicBuffer(
					device,
					resources.vertex,
					GPUBufferUsage.VERTEX,
					inputs.vertices,
				);
			} else {
				vertexCount = 0;
			}
		}

		let instanceBuffer: GPUBuffer | null = null;
		let instanceCount = 1;
		if (compiled.instanceStrideFloats > 0) {
			if (inputs.instances && inputs.instances.length > 0) {
				instanceCount = Math.floor(
					inputs.instances.length / compiled.instanceStrideFloats,
				);
				instanceBuffer = writeDynamicBuffer(
					device,
					resources.instance,
					GPUBufferUsage.VERTEX,
					inputs.instances,
				);
			} else {
				instanceCount = 0;
			}
		}

		let indexBuffer: GPUBuffer | null = null;
		let indexCount = 0;
		if (inputs.indices && inputs.indices.length > 0) {
			indexCount = inputs.indices.length;
			indexBuffer = writeDynamicBuffer(
				device,
				resources.index,
				GPUBufferUsage.INDEX,
				inputs.indices,
			);
		}

		let depthTex: GPUTexture | null = null;
		if (inputs.depthTest) {
			if (
				!resources.depthTex ||
				resources.depthW !== pxW ||
				resources.depthH !== pxH
			) {
				resources.depthTex?.destroy();
				resources.depthTex = device.createTexture({
					size: [pxW, pxH],
					format: "depth24plus",
					usage: GPUTextureUsage.RENDER_ATTACHMENT,
				});
				resources.depthW = pxW;
				resources.depthH = pxH;
			}
			depthTex = resources.depthTex;
		}

		const bgEntries: GPUBindGroupEntry[] = [
			{ binding: 0, resource: { buffer: resources.uniformBuffer } },
		];
		if (storageBuffer) {
			bgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
		}
		const bindGroup = device.createBindGroup({
			layout: compiled.bgl,
			entries: bgEntries,
		});

		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: context.getCurrentTexture().createView(),
					clearValue: { r: 0.07, g: 0.08, b: 0.11, a: 1 },
					loadOp: "clear",
					storeOp: "store",
				},
			],
			...(depthTex && {
				depthStencilAttachment: {
					view: depthTex.createView(),
					depthClearValue: 1.0,
					depthLoadOp: "clear",
					depthStoreOp: "discard",
				},
			}),
		});

		pass.setPipeline(compiled.pipeline);
		pass.setBindGroup(0, bindGroup);
		if (vertexBuffer) pass.setVertexBuffer(0, vertexBuffer);
		if (instanceBuffer) {
			pass.setVertexBuffer(
				compiled.vertexStrideFloats > 0 ? 1 : 0,
				instanceBuffer,
			);
		}
		if (instanceCount > 0) {
			if (indexBuffer && indexCount > 0) {
				pass.setIndexBuffer(indexBuffer, "uint32");
				pass.drawIndexed(indexCount, instanceCount);
			} else if (vertexCount > 0) {
				pass.draw(vertexCount, instanceCount);
			}
		}
		pass.end();
		device.queue.submit([encoder.finish()]);
		return;
	}

	const texW = Math.max(1, Math.round(inputs.width));
	const texH = Math.max(1, Math.round(inputs.height));
	if (
		!resources.computeTex ||
		resources.computeW !== texW ||
		resources.computeH !== texH
	) {
		resources.computeTex?.destroy();
		resources.computeTex = device.createTexture({
			size: [texW, texH],
			format: "rgba8unorm",
			usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
		});
		resources.computeW = texW;
		resources.computeH = texH;
	}
	const texView = resources.computeTex.createView();

	const csBgEntries: GPUBindGroupEntry[] = [
		{ binding: 0, resource: { buffer: resources.uniformBuffer } },
		{ binding: 2, resource: texView },
	];
	if (storageBuffer) {
		csBgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
	}
	const csBg = device.createBindGroup({
		layout: compiled.csBgl,
		entries: csBgEntries,
	});

	const blitBg = device.createBindGroup({
		layout: compiled.blitPipeline.getBindGroupLayout(0),
		entries: [
			{ binding: 0, resource: texView },
			{ binding: 1, resource: compiled.sampler },
		],
	});

	const encoder = device.createCommandEncoder();
	const cpass = encoder.beginComputePass();
	cpass.setPipeline(compiled.computePipeline);
	cpass.setBindGroup(0, csBg);
	cpass.dispatchWorkgroups(Math.ceil(texW / 8), Math.ceil(texH / 8));
	cpass.end();

	const rpass = encoder.beginRenderPass({
		colorAttachments: [
			{
				view: context.getCurrentTexture().createView(),
				clearValue: { r: 0.07, g: 0.08, b: 0.11, a: 1 },
				loadOp: "clear",
				storeOp: "store",
			},
		],
	});
	rpass.setPipeline(compiled.blitPipeline);
	rpass.setBindGroup(0, blitBg);
	rpass.draw(3);
	rpass.end();

	device.queue.submit([encoder.finish()]);
}

function padStorageFloats(src?: Float32Array): Float32Array {
	const minLen = Math.max(4, src ? Math.ceil(src.length / 4) * 4 : 4);
	const out = new Float32Array(minLen);
	if (src) out.set(src);
	return out;
}

function formatByteSize(fmt: GPUVertexFormat): number {
	switch (fmt) {
		case "float32":
		case "uint32":
		case "sint32":
			return 4;
		case "float32x2":
		case "uint32x2":
		case "sint32x2":
			return 8;
		case "float32x3":
			return 12;
		case "float32x4":
			return 16;
		default:
			return 8;
	}
}

function buildVertexBufferLayout(
	formats: GPUVertexFormat[],
	startShaderLocation: number,
	stepMode: GPUVertexStepMode,
): { layout: GPUVertexBufferLayout; strideFloats: number } {
	let offset = 0;
	const attributes: GPUVertexAttribute[] = formats.map((format, idx) => {
		const attr: GPUVertexAttribute = {
			shaderLocation: startShaderLocation + idx,
			offset,
			format,
		};
		offset += formatByteSize(format);
		return attr;
	});
	return {
		layout: {
			arrayStride: offset,
			stepMode,
			attributes,
		},
		strideFloats: offset / 4,
	};
}

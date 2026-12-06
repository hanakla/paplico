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

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;

		const dpr = window.devicePixelRatio || 1;
		const pxW = Math.max(1, Math.round(width * dpr));
		const pxH = Math.max(1, Math.round(height * dpr));
		canvas.width = pxW;
		canvas.height = pxH;
		canvas.style.width = "100%";
		canvas.style.maxWidth = `${width}px`;
		canvas.style.aspectRatio = `${width} / ${height}`;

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

			const context = canvas.getContext("webgpu");
			if (!context) {
				setGpuUnsupported("WebGPU キャンバスの初期化に失敗しました。");
				return;
			}
			const format = navigator.gpu.getPreferredCanvasFormat();
			context.configure({ device, format, alphaMode: "premultiplied" });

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

			const uniformData = new Float32Array([
				width,
				height,
				pointer.x,
				pointer.y,
				p0,
				p1,
				p2,
				p3,
			]);
			const uniformBuffer = device.createBuffer({
				size: 32,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
			});
			device.queue.writeBuffer(uniformBuffer, 0, uniformData);

			const storageData =
				storageFloats && storageFloats.byteLength >= 16
					? storageFloats
					: padStorageFloats(storageFloats);
			const storageBuffer = device.createBuffer({
				size: storageData.byteLength,
				usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			});
			device.queue.writeBuffer(
				storageBuffer,
				0,
				storageData.buffer,
				storageData.byteOffset,
				storageData.byteLength,
			);

			const createdBuffers: GPUBuffer[] = [uniformBuffer, storageBuffer];
			const createdTextures: GPUTexture[] = [];

			device.pushErrorScope("validation");
			try {
				if (mode === "fragment") {
					runFragmentMode({
						device,
						context,
						format,
						userModule,
						uniformBuffer,
						storageBuffer,
						hasStorage: Boolean(storageFloats),
						worldUnit,
					});
				} else if (mode === "vertex") {
					runVertexMode({
						device,
						context,
						format,
						userModule,
						uniformBuffer,
						storageBuffer,
						hasStorage: Boolean(storageFloats),
						vertices,
						vertexFormats,
						instances,
						instanceFormats,
						indices,
						topology,
						depthTest,
						pxW,
						pxH,
						createdBuffers,
						createdTextures,
					});
				} else {
					runComputeMode({
						device,
						context,
						format,
						userModule,
						uniformBuffer,
						storageBuffer,
						hasStorage: Boolean(storageFloats),
						width: Math.round(width),
						height: Math.round(height),
						createdBuffers,
						createdTextures,
					});
				}
			} catch (e) {
				if (!cancelled) {
					setError(e instanceof Error ? e.message : String(e));
				}
			}

			const validationErr = await device.popErrorScope();
			for (const b of createdBuffers) b.destroy();
			for (const t of createdTextures) t.destroy();

			if (cancelled) return;
			if (validationErr) {
				setError(`GPU パイプラインエラー:\n${validationErr.message}`);
			} else {
				setError(null);
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [
		displayedSource,
		mode,
		width,
		height,
		worldUnit,
		pointer.x,
		pointer.y,
		p0,
		p1,
		p2,
		p3,
		storageFloats,
		vertices,
		vertexFormats,
		instances,
		instanceFormats,
		indices,
		topology,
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
							className="block touch-none rounded-lg border border-border bg-background"
						/>
					)}
					{controls}
				</div>
			</div>
		</div>
	);
}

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

function runFragmentMode(opts: {
	device: GPUDevice;
	context: GPUCanvasContext;
	format: GPUTextureFormat;
	userModule: GPUShaderModule;
	uniformBuffer: GPUBuffer;
	storageBuffer: GPUBuffer;
	hasStorage: boolean;
	worldUnit: number;
}) {
	const {
		device,
		context,
		format,
		userModule,
		uniformBuffer,
		storageBuffer,
		hasStorage,
		worldUnit,
	} = opts;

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

	const bgEntries: GPUBindGroupEntry[] = [
		{ binding: 0, resource: { buffer: uniformBuffer } },
	];
	if (hasStorage) {
		bgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
	}
	const bindGroup = device.createBindGroup({ layout: bgl, entries: bgEntries });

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
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, bindGroup);
	pass.draw(3);
	pass.end();
	device.queue.submit([encoder.finish()]);
}

function runVertexMode(opts: {
	device: GPUDevice;
	context: GPUCanvasContext;
	format: GPUTextureFormat;
	userModule: GPUShaderModule;
	uniformBuffer: GPUBuffer;
	storageBuffer: GPUBuffer;
	hasStorage: boolean;
	vertices?: Float32Array;
	vertexFormats: GPUVertexFormat[];
	instances?: Float32Array;
	instanceFormats?: GPUVertexFormat[];
	indices?: Uint32Array;
	topology: GPUPrimitiveTopology;
	depthTest: boolean;
	pxW: number;
	pxH: number;
	createdBuffers: GPUBuffer[];
	createdTextures: GPUTexture[];
}) {
	const {
		device,
		context,
		format,
		userModule,
		uniformBuffer,
		storageBuffer,
		hasStorage,
		vertices,
		vertexFormats,
		instances,
		instanceFormats,
		indices,
		topology,
		depthTest,
		pxW,
		pxH,
		createdBuffers,
		createdTextures,
	} = opts;

	const bufferLayouts: GPUVertexBufferLayout[] = [];
	let vertexCount = 3;
	let vertexBuffer: GPUBuffer | null = null;

	if (vertices && vertices.length > 0) {
		const { layout, strideFloats } = buildVertexBufferLayout(
			vertexFormats,
			0,
			"vertex",
		);
		bufferLayouts.push(layout);
		vertexCount = Math.floor(vertices.length / strideFloats);
		vertexBuffer = device.createBuffer({
			size: Math.max(16, vertices.byteLength),
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(
			vertexBuffer,
			0,
			vertices.buffer,
			vertices.byteOffset,
			vertices.byteLength,
		);
		createdBuffers.push(vertexBuffer);
	}

	let instanceCount = 1;
	let instanceBuffer: GPUBuffer | null = null;
	if (instances && instances.length > 0 && instanceFormats) {
		const { layout, strideFloats } = buildVertexBufferLayout(
			instanceFormats,
			vertexFormats.length,
			"instance",
		);
		bufferLayouts.push(layout);
		instanceCount = Math.max(1, Math.floor(instances.length / strideFloats));
		instanceBuffer = device.createBuffer({
			size: Math.max(16, instances.byteLength),
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(
			instanceBuffer,
			0,
			instances.buffer,
			instances.byteOffset,
			instances.byteLength,
		);
		createdBuffers.push(instanceBuffer);
	}

	let indexBuffer: GPUBuffer | null = null;
	if (indices && indices.length > 0) {
		const paddedByteLen = Math.ceil(indices.byteLength / 4) * 4;
		indexBuffer = device.createBuffer({
			size: Math.max(16, paddedByteLen),
			usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(
			indexBuffer,
			0,
			indices.buffer,
			indices.byteOffset,
			indices.byteLength,
		);
		createdBuffers.push(indexBuffer);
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

	let depthTex: GPUTexture | null = null;
	if (depthTest) {
		depthTex = device.createTexture({
			size: [pxW, pxH],
			format: "depth24plus",
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});
		createdTextures.push(depthTex);
	}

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

	const bgEntries: GPUBindGroupEntry[] = [
		{ binding: 0, resource: { buffer: uniformBuffer } },
	];
	if (hasStorage) {
		bgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
	}
	const bindGroup = device.createBindGroup({ layout: bgl, entries: bgEntries });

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

	pass.setPipeline(pipeline);
	pass.setBindGroup(0, bindGroup);
	if (vertexBuffer) pass.setVertexBuffer(0, vertexBuffer);
	if (instanceBuffer)
		pass.setVertexBuffer(vertexBuffer ? 1 : 0, instanceBuffer);
	if (indexBuffer && indices) {
		pass.setIndexBuffer(indexBuffer, "uint32");
		pass.drawIndexed(indices.length, instanceCount);
	} else if (vertexCount > 0) {
		pass.draw(vertexCount, instanceCount);
	}
	pass.end();
	device.queue.submit([encoder.finish()]);
}

function runComputeMode(opts: {
	device: GPUDevice;
	context: GPUCanvasContext;
	format: GPUTextureFormat;
	userModule: GPUShaderModule;
	uniformBuffer: GPUBuffer;
	storageBuffer: GPUBuffer;
	hasStorage: boolean;
	width: number;
	height: number;
	createdBuffers: GPUBuffer[];
	createdTextures: GPUTexture[];
}) {
	const {
		device,
		context,
		format,
		userModule,
		uniformBuffer,
		storageBuffer,
		hasStorage,
		width,
		height,
		createdTextures,
	} = opts;

	const storageTex = device.createTexture({
		size: [width, height],
		format: "rgba8unorm",
		usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
	});
	createdTextures.push(storageTex);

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

	const csBgEntries: GPUBindGroupEntry[] = [
		{ binding: 0, resource: { buffer: uniformBuffer } },
		{ binding: 2, resource: storageTex.createView() },
	];
	if (hasStorage) {
		csBgEntries.push({ binding: 1, resource: { buffer: storageBuffer } });
	}
	const csBg = device.createBindGroup({ layout: csBgl, entries: csBgEntries });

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
	const blitBg = device.createBindGroup({
		layout: blitPipeline.getBindGroupLayout(0),
		entries: [
			{ binding: 0, resource: storageTex.createView() },
			{ binding: 1, resource: sampler },
		],
	});

	const encoder = device.createCommandEncoder();
	const cpass = encoder.beginComputePass();
	cpass.setPipeline(computePipeline);
	cpass.setBindGroup(0, csBg);
	cpass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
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
	rpass.setPipeline(blitPipeline);
	rpass.setBindGroup(0, blitBg);
	rpass.draw(3);
	rpass.end();

	device.queue.submit([encoder.finish()]);
}

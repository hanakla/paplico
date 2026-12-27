import { ImageData } from "@napi-rs/canvas";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
} from "../../../document/factory";
import type { Document, Path } from "../../../schema";
import {
	flatLayerList,
	mockTextElement,
} from "../../../testUtils/mockElements";
import {
	captureTexturePixels,
	createTestRenderer,
	getTestCanvas,
} from "../../../testUtils/visualRegression";
import { TextRenderer } from "../../../typography/TextRenderer";
import { generateRectangleSegments } from "../../../utils/geometry/generate/shapeSegments";
import { CanvasTarget } from "../../CanvasTarget";
import {
	closeFilterTextures,
	countFilterTextureBytes,
	createFilterTextures,
} from "../../canvas/01_caches/filterTextures";
import type { Filter2DPassBindings } from "../../canvas/02_primitives/FilterRenderer";
import { defineFilter } from "./defineFilter";
import {
	type CompiledFilterPass,
	type FilterHost,
	FilterIO,
} from "./FilterHost";
import { p } from "./filterParams";

const SIZE = 100;
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];

describe("FilterIO.dispatchDeferredTask", () => {
	beforeEach(() => {
		vi.stubGlobal("ImageData", ImageData);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("should wait for the result in an export", async () => {
		const { renderer } = await createTestRenderer();
		const calls = vi.fn();
		await renderer.registerFilter(createSwapFilter(calls));

		const pixel = await exportCenter(renderer, createDocument([{ gain: 1 }]));

		expect(pixel).toEqual([0, 0, 255]);
		expect(calls).toHaveBeenCalledTimes(1);
	});

	it("should feed the result of one filter to the next", async () => {
		const { renderer } = await createTestRenderer();
		await renderer.registerFilter(createSwapFilter());

		const pixel = await exportCenter(
			renderer,
			createDocument([{ gain: 1 }, { gain: 1 }]),
		);

		expect(pixel).toEqual(RED);
	});

	it("should draw the input first on a live canvas, and ask for a redraw once", async () => {
		const { renderer } = await createTestRenderer();
		const calls = vi.fn();
		await renderer.registerFilter(createSwapFilter(calls));
		const requestRender = vi.fn();
		renderer.callbacks.onRequestRender = requestRender;
		const document = createDocument([{ gain: 1 }]);

		expect(await drawLiveCenter(renderer, document)).toEqual(RED);
		await vi.waitFor(() => expect(requestRender).toHaveBeenCalledTimes(1));
		expect(await drawLiveCenter(renderer, document)).toEqual([0, 0, 255]);
		expect(await drawLiveCenter(renderer, document)).toEqual([0, 0, 255]);

		expect(calls).toHaveBeenCalledTimes(1);
		expect(requestRender).toHaveBeenCalledTimes(1);
	});

	it("should return no result when the task fails", async () => {
		const reported = vi.spyOn(console, "error").mockImplementation(() => {});
		const { renderer } = await createTestRenderer();
		await renderer.registerFilter(
			createSwapFilter(() => {
				throw new Error("broken");
			}),
		);

		const pixel = await exportCenter(renderer, createDocument([{ gain: 1 }]));

		expect(pixel).toEqual(RED);
		expect(reported).toHaveBeenCalled();
		reported.mockRestore();
	});

	it("should give up the copy of a render that fails", async () => {
		const { renderer } = await createTestRenderer();
		const calls = vi.fn();
		await renderer.registerFilter(createSwapFilter(calls));
		const device = renderer.getDevice();
		if (!device) throw new Error("Expected an initialized device");
		const buffers = vi.spyOn(device, "createBuffer");
		const submit = vi.spyOn(device.queue, "submit").mockImplementation(() => {
			throw new Error("broken");
		});
		await expect(
			exportCenter(renderer, createDocument([{ gain: 1 }])),
		).rejects.toThrow("broken");
		const copy = buffers.mock.results.find(
			({ value }) => value.label === "Deferred Task Readback",
		)?.value;
		const destroy = vi.spyOn(copy, "destroy");
		submit.mockRestore();

		renderer.destroy();

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(calls).not.toHaveBeenCalled();
	});

	it("should run the task again when a parameter changes", async () => {
		const { renderer } = await createTestRenderer();
		await renderer.registerFilter(createSwapFilter());

		await exportCenter(renderer, createDocument([{ gain: 1 }]));
		const pixel = await exportCenter(renderer, createDocument([{ gain: 0 }]));

		expect(pixel).toEqual([0, 0, 0]);
	});

	it("should keep apart the results of a filter that another one runs twice", async () => {
		const { renderer } = await createTestRenderer();
		await renderer.registerFilter(createSwapFilter());
		await renderer.registerFilter(
			defineFilter({
				abi: 1,
				id: "test:twice",
				params: { gain: p.number({ default: 1 }) },
				setup: () => ({
					postProcess(io) {
						const between = io.acquireScratchTexture("Between");
						io.runSubFilter(
							"test:swap",
							{ gain: 1 },
							{ input: io.source, output: between },
						);
						io.runSubFilter(
							"test:swap",
							{ gain: 0 },
							{ input: between, output: io.target },
						);
					},
				}),
			}),
		);
		const document = createDocument([{ gain: 1 }], "test:twice");

		expect(await exportCenter(renderer, document)).toEqual([0, 0, 0]);
	});

	it("should come to rest while two canvases show the element at one size", async () => {
		const { renderer, canvas } = await createTestRenderer();
		const calls = vi.fn();
		await renderer.registerFilter(createSwapFilter(calls));
		const other = new CanvasTarget(canvas.canvas, {
			id: "other",
			pixelRatio: 1,
		});
		await renderer.initCanvasTarget(other);
		const requestRender = vi.fn();
		renderer.callbacks.onRequestRender = requestRender;
		const document = createDocument([{ gain: 1 }]);
		const drawBoth = async () => {
			for (const [targetId, x] of [
				[canvas.id, 0],
				[other.id, 0.5],
			] as const) {
				const texture = await renderer.renderArtboardToTexture(
					{ id: "a", name: "a", x, y: 0, width: SIZE, height: SIZE } as never,
					document,
					1,
					undefined,
					{ targetId },
				);
				texture?.texture.destroy();
			}
		};

		await drawBoth();
		await drawBoth();
		const settled = calls.mock.calls.length;
		requestRender.mockClear();
		await drawBoth();
		await drawBoth();

		expect(calls).toHaveBeenCalledTimes(settled);
		expect(requestRender).not.toHaveBeenCalled();
	});

	it("should refuse a second task in one run", async () => {
		const { renderer } = await createTestRenderer();
		const dispatchTwice = vi.fn((io: FilterIO) => {
			io.dispatchDeferredTask(async ({ pixels }) => pixels);
			expect(() =>
				io.dispatchDeferredTask(async ({ pixels }) => pixels),
			).toThrow("only one deferred task");
			io.copySourceToTarget();
		});
		await renderer.registerFilter(
			defineFilter({
				abi: 1,
				id: "test:swap",
				params: {},
				setup: () => ({ postProcess: dispatchTwice }),
			}),
		);

		await exportCenter(renderer, createDocument([{ gain: 1 }]));

		expect(dispatchTwice).toHaveBeenCalled();
	});
});

describe("FilterIO.memo", () => {
	/** Keeps a mesh, whose key is `gain` unless `dependsOnSource`. */
	async function createMeshRenderer(dependsOnSource = false) {
		const { renderer } = await createTestRenderer();
		const destroy = vi.fn();
		const create = vi.fn((io: FilterIO) => {
			const buffer = io.device.createBuffer({
				size: 64,
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
			});
			return {
				value: { buffer, vertexCount: 3 },
				bytes: buffer.size,
				destroy: () => {
					buffer.destroy();
					destroy();
				},
			};
		});
		const returned: { buffer: GPUBuffer; vertexCount: number }[] = [];
		await renderer.registerFilter(
			createMemoFilter((io, gain) => {
				const key = dependsOnSource ? "same" : Math.floor(gain);
				returned.push(
					io.memo({ name: "Test Mesh", key, dependsOnSource }, () =>
						create(io),
					),
				);
			}),
		);
		return { renderer, create, destroy, returned };
	}

	it("should return the same value for the renders of an element", async () => {
		const { renderer, create, destroy, returned } = await createMeshRenderer();

		await drawLiveCenter(renderer, createMemoDocument({ gain: 0.2 }));
		await drawLiveCenter(renderer, createMemoDocument({ gain: 0.4 }));

		expect(create).toHaveBeenCalledTimes(1);
		expect(returned).toHaveLength(2);
		expect(returned[1]).toBe(returned[0]);
		expect(returned[1].vertexCount).toBe(3);
		expect(destroy).not.toHaveBeenCalled();
	});

	it("should destroy a value once when another one replaces it", async () => {
		const { renderer, create, destroy } = await createMeshRenderer();

		await drawLiveCenter(renderer, createMemoDocument({ gain: 0 }));
		await drawLiveCenter(renderer, createMemoDocument({ gain: 1 }));

		expect(create).toHaveBeenCalledTimes(2);
		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("should destroy what is left with the renderer", async () => {
		const { renderer, destroy } = await createMeshRenderer();
		await drawLiveCenter(renderer, createMemoDocument({ gain: 0 }));

		renderer.destroy();

		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("should destroy a value that is not kept after its render", async () => {
		const { renderer, create, destroy } = await createMeshRenderer(true);

		await exportCenter(renderer, createMemoDocument({ gain: 1 }));

		expect(create).toHaveBeenCalled();
		expect(destroy).toHaveBeenCalledTimes(create.mock.calls.length);
	});

	it("should measure a texture or a buffer instead of trusting its bytes", async () => {
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Expected an initialized device");
		const textures = createFilterTextures();
		const io = new FilterIO({
			keptTextures: { textures, owner: "path-1::filter" },
		} as Filter2DPassBindings);
		const texture = device.createTexture({
			size: { width: 8, height: 4, depthOrArrayLayers: 2 },
			format: "r16float",
			mipLevelCount: 2,
			usage: GPUTextureUsage.TEXTURE_BINDING,
		});
		const buffer = device.createBuffer({
			size: 64,
			usage: GPUBufferUsage.VERTEX,
		});

		io.memo({ name: "Texture", key: 1 }, () => ({
			value: texture,
			bytes: 1,
			destroy: () => texture.destroy(),
		}));
		const textureBytes = (8 * 4 + 4 * 2) * 2 * 2;
		expect(countFilterTextureBytes(textures)).toBe(textureBytes);
		io.memo({ name: "Buffer", key: 1 }, () => ({
			value: buffer,
			destroy: () => buffer.destroy(),
		}));
		expect(countFilterTextureBytes(textures)).toBe(textureBytes + 64);
		io.memo({ name: "Mesh", key: 1 }, () => ({
			value: { vertexCount: 3 },
			bytes: 100,
			destroy: () => {},
		}));
		expect(countFilterTextureBytes(textures)).toBe(textureBytes + 164);
		closeFilterTextures(textures);
	});

	describe("with a value that depends on the source", () => {
		const createSourceMemoFilter = (draw: () => void) =>
			createMemoFilter((io) => {
				io.memo(
					{ name: "Test Map", key: "same", dependsOnSource: true },
					() => {
						draw();
						return { value: null, bytes: 0, destroy: () => {} };
					},
				);
			});

		it("should keep it while the filter itself is edited", async () => {
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));

			await drawLiveCenter(renderer, createMemoDocument({ gain: 1 }));
			await drawLiveCenter(renderer, createMemoDocument({ gain: 0 }));

			expect(draw).toHaveBeenCalledTimes(1);
		});

		it("should make it again when the shape of the element changes", async () => {
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));
			const changed = createMemoDocument({ gain: 0 });
			// The box stays the same, so only the shape tells the two apart.
			const path = changed.objects["path-1"] as Path;
			path.segments = generateRectangleSegments(
				{ x: -40, y: -40 },
				{ x: 40, y: 40 },
			).slice(0, -1);

			await drawLiveCenter(renderer, createMemoDocument({ gain: 1 }));
			await drawLiveCenter(renderer, changed);

			expect(draw).toHaveBeenCalledTimes(2);
		});

		it("should make it again when a filter before it changes", async () => {
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));
			await renderer.registerFilter(createMemoFilter(() => {}, "test:before"));
			const createChain = (gain: number) =>
				createDocument(
					[{ gain, processor: "test:before" }, { gain: 1 }],
					"test:memo",
				);

			await drawLiveCenter(renderer, createChain(1));
			await drawLiveCenter(renderer, createChain(0));

			expect(draw).toHaveBeenCalledTimes(2);
		});

		it("should make it again when the document resolution changes", async () => {
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));
			const sharper = createMemoDocument({ gain: 0 });
			sharper.rasterizationDpi = 300;

			await drawLiveCenter(renderer, createMemoDocument({ gain: 1 }));
			await drawLiveCenter(renderer, sharper);

			expect(draw).toHaveBeenCalledTimes(2);
		});

		it("should make it again when anything in the document can have changed", async () => {
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));

			await drawLiveCenter(renderer, createMemoDocument({ gain: 1 }));
			await drawLiveCenter(renderer, createMemoDocument({ gain: 0 }), null);

			expect(draw).toHaveBeenCalledTimes(2);
		});

		it("should make it again when a text gets other outlines in the same box", async () => {
			const box = {
				minX: -40,
				minY: -40,
				maxX: 40,
				maxY: 40,
				width: 80,
				height: 80,
			};
			const layOut = vi.spyOn(TextRenderer.prototype, "textElementToPaths");
			const setOutline = () => {
				const outline = createDocument([]).objects["path-1"] as Path;
				layOut.mockResolvedValue({ paths: [outline], bounds: box } as never);
			};
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSourceMemoFilter(draw));
			const drawText = (gain: number) => {
				const document = createMemoDocument({ gain });
				const { filters } = document.objects["path-1"];
				document.objects["path-1"] = { ...mockTextElement("path-1"), filters };
				return drawLiveCenter(renderer, document);
			};
			setOutline();
			await drawText(0);
			await drawText(1);
			draw.mockClear();
			await drawText(2);
			expect(draw).not.toHaveBeenCalled();

			setOutline();
			renderer.invalidateTextCache("path-1");
			await drawText(3);

			expect(draw).toHaveBeenCalledTimes(1);
			layOut.mockRestore();
		});

		it("should make it in every run after a filter with a deferred task", async () => {
			vi.stubGlobal("ImageData", ImageData);
			const { renderer } = await createTestRenderer();
			const draw = vi.fn();
			await renderer.registerFilter(createSwapFilter());
			await renderer.registerFilter(createSourceMemoFilter(draw));
			const createChain = (gain: number) =>
				createDocument(
					[{ gain: 1, processor: "test:swap" }, { gain }],
					"test:memo",
				);

			await drawLiveCenter(renderer, createChain(1));
			await drawLiveCenter(renderer, createChain(0));

			expect(draw).toHaveBeenCalledTimes(2);
			vi.unstubAllGlobals();
		});
	});
});

describe("RenderOrchestrator.registerFilter", () => {
	it("should let a filter be added again after it failed to start", async () => {
		const { renderer } = await createTestRenderer();
		const createDefinition = (initialize: () => void) =>
			defineFilter({
				abi: 1,
				id: "test:starts",
				params: {},
				setup: () => ({
					initialize,
					postProcess: (io) => io.copySourceToTarget(),
				}),
			});

		await expect(
			renderer.registerFilter(
				createDefinition(() => {
					throw new Error("no texture");
				}),
			),
		).rejects.toThrow("no texture");
		expect(renderer.filterRenderer?.getHandler("test:starts")).toBeUndefined();

		await renderer.registerFilter(createDefinition(() => {}));
		expect(renderer.filterRenderer?.getHandler("test:starts")).toBeDefined();
	});

	it("should draw a filter that is added after its document was shown", async () => {
		const { renderer } = await createTestRenderer();
		const document = createDocument([{ gain: 1 }], "test:blue");
		expect(await drawLiveCenter(renderer, document)).toEqual(RED);

		await renderer.registerFilter(
			defineFilter({
				abi: 1,
				id: "test:blue",
				params: {},
				setup: () => {
					let pass: CompiledFilterPass | null = null;
					return {
						initialize(host) {
							pass = host.compileFullscreenPass({
								label: "Test Blue",
								wgsl: /* wgsl */ `
									@fragment
									fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
										return vec4f(0.0, 0.0, 1.0, 1.0);
									}
								`,
							});
						},
						postProcess(io) {
							pass?.draw(io, { input: io.source, output: io.target });
						},
					};
				},
			}),
		);

		expect(await drawLiveCenter(renderer, document)).toEqual(BLUE);
	});

	it("should refuse a definition for another version of the engine", async () => {
		const { renderer } = await createTestRenderer();

		await expect(
			renderer.registerFilter({ abi: 2 as 1, id: "test:future", params: {} }),
		).rejects.toThrow("ABI version 2");
	});
});

/** Shows its input, and calls `run` in every run. */
function createMemoFilter(
	run: (io: FilterIO, gain: number) => void,
	id = "test:memo",
) {
	return defineFilter({
		abi: 1,
		id,
		params: { gain: p.number({ default: 1 }) },
		setup: () => ({
			postProcess(io, { gain }) {
				run(io, gain);
				io.copySourceToTarget();
			},
		}),
	});
}

function createMemoDocument(params: { gain: number }): Document {
	return createDocument([params], "test:memo");
}

/** Swaps the red and the blue channel. */
function createSwapFilter(onRun: () => void = () => {}) {
	return defineFilter({
		abi: 1,
		id: "test:swap",
		params: { gain: p.number({ default: 1 }) },
		setup: () => {
			let pass: CompiledFilterPass | null = null;
			return {
				initialize(host) {
					pass = createCopyPass(host);
				},
				postProcess(io, { gain }) {
					const result = io.dispatchDeferredTask(async ({ pixels }) => {
						onRun();
						await Promise.resolve();
						const { data } = pixels;
						for (let i = 0; i < data.length; i += 4) {
							[data[i], data[i + 2]] = [data[i + 2] * gain, data[i] * gain];
						}
						return pixels;
					});
					if (!result) return io.copySourceToTarget();
					pass?.draw(io, { input: result, output: io.target });
				},
			};
		},
	});
}

function createCopyPass(host: FilterHost): CompiledFilterPass {
	return host.compileFullscreenPass({
		label: "Test Copy",
		wgsl: /* wgsl */ `
			@fragment
			fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
				return textureSampleLevel(papInput, papLinearSampler, input.texCoord, 0.0);
			}
		`,
	});
}

function createDocument(
	filters: { gain: number; processor?: string }[],
	defaultProcessor = "test:swap",
): Document {
	const document = createDefaultDocument("deferred-task");
	const layer = createDefaultLayer("layer-1", "Layer");
	const path: Path = {
		id: "path-1",
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: generateRectangleSegments({ x: -40, y: -40 }, { x: 40, y: 40 }),
		filters: [
			{
				uid: "fill-1",
				processor: "fill",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						fill: {
							type: "solid",
							color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
						},
					},
				},
			},
			...filters.map(({ processor = defaultProcessor, ...params }, index) => ({
				uid: `swap-${index}`,
				processor,
				opacity: 1,
				blendMode: "normal" as const,
				paramData: { version: "1", params },
			})),
		],
	};
	document.objects[path.id] = path;
	layer.elementIds.push(path.id);
	Object.assign(document, flatLayerList([layer]));
	return document;
}

type Renderer = Awaited<ReturnType<typeof createTestRenderer>>["renderer"];

async function exportCenter(renderer: Renderer, document: Document) {
	const result = await renderer.renderArtboardToTexture(
		{
			id: "artboard",
			name: "Artboard",
			x: 0,
			y: 0,
			width: SIZE,
			height: SIZE,
		} as never,
		document,
	);
	if (!result) throw new Error("render returned no texture");
	return readCenter(renderer, result.texture);
}

async function drawLiveCenter(
	renderer: Renderer,
	document: Document,
	/** Every element by default. Null when nothing tells what changed. */
	changedElements: {
		upserted: Set<string>;
		deleted: Set<string>;
	} | null = {
		upserted: new Set(Object.keys(document.objects)),
		deleted: new Set(),
	},
) {
	const texture = await renderer.renderViewportToTexture(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		document,
		SIZE,
		SIZE,
		{ r: 1, g: 1, b: 1, a: 1 },
		changedElements ?? undefined,
		undefined,
		getTestCanvas(renderer),
		false,
	);
	if (!texture) throw new Error("render returned no texture");
	return readCenter(renderer, texture);
}

async function readCenter(renderer: Renderer, texture: GPUTexture) {
	const device = renderer.getDevice();
	if (!device) throw new Error("no GPU device");
	const pixels = await captureTexturePixels(device, texture, SIZE, SIZE);
	texture.destroy();
	const center = (SIZE / 2) * (SIZE + 1) * 4;
	return [...pixels.slice(center, center + 3)];
}

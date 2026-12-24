import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	createDefaultBrushSettings,
	createIdentityTransform,
	createStrokeBrushSettings,
} from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	BUILTIN_BRUSH_IDS,
	type CompoundPath,
	type DocumentResource,
	type ElementTransform,
	type Group,
	type ImageObject,
	type LinearGradient,
	type MeshArtObject,
	type Path,
	type PathSegment,
	type PatternFill,
	type RepeatObject,
	type Scene3DElement,
	type TextElement,
} from "../../../schema";
import {
	applyTransformToPoint,
	composeTransforms,
	worldToScreen,
} from "../../../utils/geometry/space/coordinates";
import { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import { BindGroupCache } from "../01_caches/BindGroupCache";
import { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { parseKeyOwnerId } from "../01_caches/cacheKeys";
import { DocumentCaches } from "../01_caches/DocumentCaches";
import { GradientCache } from "../01_caches/GradientCache";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import { ResidentStrips, type StripPage } from "../01_caches/StripPagePool";
import type { BlitPipelines } from "../02_primitives/blit";
import type {
	BrushDrawBindings,
	BrushRenderer,
} from "../02_primitives/brush/BrushRenderer";
import type { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import {
	type DeviceElementPipelines,
	drawElement,
	type LeafArtObject,
} from "./drawElement";
import { drawImageWarped } from "./drawImage";
import {
	computePassDeviceTransform,
	ensureBrushTexture,
	type PathPipelines,
	resolveElementAppearancePasses,
	selectUnifiedPipeline,
} from "./drawPath";
import { acquirePaintBindGroup, createPaintResources } from "./paintBindGroup";

beforeAll(() => {
	const g = globalThis as Record<string, unknown>;
	g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
	g.GPUBufferUsage ??= {
		MAP_READ: 1,
		MAP_WRITE: 2,
		COPY_SRC: 4,
		COPY_DST: 8,
		INDEX: 16,
		VERTEX: 32,
		UNIFORM: 64,
		STORAGE: 128,
	};
	g.GPUTextureUsage ??= {
		COPY_SRC: 1,
		COPY_DST: 2,
		TEXTURE_BINDING: 4,
		STORAGE_BINDING: 8,
		RENDER_ATTACHMENT: 16,
	};
});

describe("03_elements stateless element renderers", () => {
	it("should derive exact pass device transforms from TransformTable pre-composed slots (including nested groups)", () => {
		const device = createMockDevice();
		const sharedLayouts = new SharedBindLayouts(device);
		const docCaches = new DocumentCaches(device, "doc-xform");
		const targetCaches = new CanvasTargetCaches({
			device,
			sharedLayouts,
			canvasFormat: "rgba8unorm",
			assignElementSlot: (id) => docCaches.getOrAssignElementSlot(id),
			initialDocumentId: "doc-xform",
		});

		const parentTransform: ElementTransform = {
			x: 30,
			y: -15,
			rotation: Math.PI / 5,
			scaleX: 1.5,
			scaleY: 2,
			skewX: 0,
			skewY: 0,
		};
		const childTransform: ElementTransform = {
			x: -10,
			y: 40,
			rotation: -Math.PI / 4,
			scaleX: 2,
			scaleY: 0.5,
			skewX: 0.1,
			skewY: 0,
		};
		const parentGroup: Group = {
			type: "group",
			id: "parent-group",
			opacity: 1,
			blendMode: "normal",
			transform: parentTransform,
			childIds: ["child-path"],
		};
		const childPath: Path = {
			...createRectPath("child-path", -5, -5, 5, 5),
			transform: childTransform,
		};
		const elementsMap = new Map<string, AnyArtObject>([
			[parentGroup.id, parentGroup],
			[childPath.id, childPath],
		]);
		targetCaches.transforms.syncToGPU(elementsMap);

		const viewport = {
			x: 15,
			y: -25,
			zoom: 2.5,
			rotation: Math.PI / 6,
		};
		const pass = createMockPass("rgba8unorm", viewport, 320, 240);
		const childSlot = docCaches.getElementSlot(childPath.id);
		const deviceTransform = computePassDeviceTransform(
			pass,
			targetCaches.transforms,
			childSlot,
		);

		const expectedWorld = composeTransforms(parentTransform, childTransform);
		for (const localPt of [
			{ x: 0, y: 0 },
			{ x: 12, y: -8 },
			{ x: -30, y: 15 },
		]) {
			const worldPt = applyTransformToPoint(
				localPt.x,
				localPt.y,
				expectedWorld,
			);
			const expectedScreen = worldToScreen(
				worldPt.x,
				worldPt.y,
				viewport,
				320,
				240,
			);
			const actualX =
				deviceTransform.a * localPt.x +
				deviceTransform.c * localPt.y +
				deviceTransform.e;
			const actualY =
				deviceTransform.b * localPt.x +
				deviceTransform.d * localPt.y +
				deviceTransform.f;
			expect(actualX).toBeCloseTo(expectedScreen.x, 4);
			expect(actualY).toBeCloseTo(expectedScreen.y, 4);
		}

		targetCaches.destroy();
		docCaches.destroy();
		sharedLayouts.destroy();
	});

	it("should cache linear/radial paint bind groups in GradientCache and sub-allocate uncacheable or null-cache paints from BufferArena", () => {
		const device = createMockDevice();
		const sharedLayouts = new SharedBindLayouts(device);
		const paintResources = createPaintResources(sharedLayouts);
		const arena = new BufferArena(device, sharedLayouts.viewport);
		const gradientCache = new GradientCache();

		const linearFill: LinearGradient = {
			type: "linear",
			x1: 0,
			y1: 0,
			x2: 1,
			y2: 0,
			stops: [
				{
					offset: 0,
					midpoint: 0.5,
					color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 },
				},
				{
					offset: 1,
					midpoint: 0.5,
					color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
				},
			],
		};

		const createBufferMock = device.createBuffer as ReturnType<typeof vi.fn>;
		const baselineBufferCount = createBufferMock.mock.calls.length;

		const bg1 = acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			gradientCache,
			linearFill,
			-10,
			-10,
			10,
			10,
			"el1:app1:fill",
			123,
			1,
			0,
		);
		expect(createBufferMock.mock.calls.length).toBe(baselineBufferCount + 2);
		expect(arena.usedUniformSlots).toBe(0);
		expect(arena.usedStorageSlots).toBe(0);

		// Cache hit returns identical GPUBindGroup without allocating buffers
		const bg2 = acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			gradientCache,
			linearFill,
			-10,
			-10,
			10,
			10,
			"el1:app1:fill",
			123,
			1,
			0,
		);
		expect(bg2).toBe(bg1);
		expect(createBufferMock.mock.calls.length).toBe(baselineBufferCount + 2);

		// Fingerprint change (different strokeGradientMode) invalidates cached entry
		const bg3 = acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			gradientCache,
			linearFill,
			-10,
			-10,
			10,
			10,
			"el1:app1:fill",
			123,
			1,
			1,
		);
		expect(bg3).not.toBe(bg1);

		// Passing gradientCache = null (one-shot offscreen export) sub-allocates from BufferArena
		acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			null,
			linearFill,
			-10,
			-10,
			10,
			10,
			"el1:app1:fill",
			123,
			1,
			0,
		);
		expect(arena.usedUniformSlots).toBe(1);
		expect(arena.usedStorageSlots).toBe(1);

		// Uncacheable pattern draw also sub-allocates from BufferArena
		const patternFill: PatternFill = {
			type: "pattern",
			defId: "pat-1",
			offsetX: 0,
			offsetY: 0,
			scaleX: 1,
			scaleY: 1,
			rotation: 0,
		};
		acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			gradientCache,
			patternFill,
			-10,
			-10,
			10,
			10,
			"ignored-for-pattern",
			123,
			1,
			0,
			createMockTexture("pattern-tile"),
			32,
			32,
		);
		expect(arena.usedUniformSlots).toBe(2);
		expect(arena.usedStorageSlots).toBe(2);
		expect(gradientCache.get("ignored-for-pattern")).toBeUndefined();

		gradientCache.clear();
		arena.destroy();
		sharedLayouts.destroy();
	});

	it("should select format-matched path pipelines for unified targets", () => {
		const pipelines = createMockPathPipelines("bgra8unorm");
		expect(selectUnifiedPipeline(pipelines, "bgra8unorm")).toBe(
			pipelines.unified,
		);
		expect(selectUnifiedPipeline(pipelines, "rgba8unorm")).toBe(
			pipelines.unifiedRgba8,
		);
		expect(selectUnifiedPipeline(pipelines, "rgba16float")).toBe(
			pipelines.unifiedRgba16Float,
		);
	});

	it("should route path (including pattern defs & null target caches), compound-path, image (with pending async reporting), and leaf types via drawElement", () => {
		const harness = createElementDrawHarness();
		const pass = createMockPass(
			"rgba8unorm",
			{ x: 0, y: 0, zoom: 1, rotation: 0 },
			128,
			128,
		);

		const rectPath = createRectPath("path-1", -20, -20, 20, 20);
		const outer = createRectPath("outer", -30, -30, 30, 30);
		const inner = createRectPath("inner", -10, -10, 10, 10);
		const compound: CompoundPath = {
			type: "compound-path",
			id: "comp-owner",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			sources: [
				{ id: "outer", op: "union" },
				{ id: "inner", op: "subtract" },
			],
			filters: [
				{
					uid: "comp-fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "solid",
								color: { type: "rgb", r: 0, g: 1, b: 0, a: 1 },
							},
						},
					},
				},
			],
		};
		const patternPath: Path = {
			type: "path",
			id: "pattern-path",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: createRectSegments(-8, -8, 8, 8),
			filters: [
				{
					uid: "pat-fill",
					processor: "fill",
					opacity: 1,
					blendMode: "normal",
					paramData: {
						version: "1",
						params: {
							fill: {
								type: "pattern",
								defId: "tile-def",
								offsetX: 0,
								offsetY: 0,
								scaleX: 1,
								scaleY: 1,
								rotation: 0,
							},
						},
					},
				},
			],
		};
		const image: ImageObject = {
			type: "image",
			id: "img-1",
			resourceUid: "res-1",
			x: 0,
			y: 0,
			width: 40,
			height: 20,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			cornerRadius: [4, 4, 4, 4],
		};
		const rotatedImage: ImageObject = {
			...image,
			id: "img-rotated",
			transform: {
				...createIdentityTransform(),
				rotation: Math.PI / 4,
			},
		};

		const elementsMap = new Map<string, AnyArtObject>([
			[rectPath.id, rectPath],
			[outer.id, outer],
			[inner.id, inner],
			[compound.id, compound],
			[patternPath.id, patternPath],
			[image.id, image],
			[rotatedImage.id, rotatedImage],
		]);
		harness.syncElements(elementsMap);

		// 1. Path appearance memoization + StripCache reuse on whole-texel pan
		expect(
			resolveElementAppearancePasses(
				harness.docCaches,
				rectPath,
				harness.filterCapabilities,
			),
		).toBe(
			resolveElementAppearancePasses(
				harness.docCaches,
				rectPath,
				harness.filterCapabilities,
			),
		);

		const rectSlot = harness.docCaches.getElementSlot(rectPath.id);
		expect(
			harness.invokeDrawElement(pass, rectPath, elementsMap, rectSlot),
		).toBe(false);
		expect(harness.stripUploadCalls.length).toBe(2);
		expect(harness.stripDrawCalls.length).toBe(2);
		expect(harness.stripDrawCalls[0].elementIndex).toBe(rectSlot);

		const pannedPass = createMockPass(
			"rgba8unorm",
			{ x: 4, y: 0, zoom: 1, rotation: 0 },
			128,
			128,
		);
		expect(
			harness.invokeDrawElement(pannedPass, rectPath, elementsMap, rectSlot),
		).toBe(false);
		expect(harness.stripUploadCalls.length).toBe(2);
		expect(harness.stripDrawCalls.length).toBe(4);

		// One-shot render with canvasTargetCaches = null uploads directly without StripCache
		expect(
			drawElement(
				harness.pipelines,
				harness.arena,
				harness.bindGroupCache,
				harness.stripRenderer,
				null,
				{ resources: harness.resources },
				elementsMap,
				harness.docCaches,
				null,
				harness.targetCaches.transforms,
				pass,
				rectPath,
				rectSlot,
				harness.sharedLayouts.dummyMaskBindGroup,
				1,
				false,
			),
		).toBe(false);
		expect(harness.stripUploadCalls.length).toBe(4);

		// 2. Pattern fill skips cleanly before DefTextureCache bake, and draws once staged
		const patternSlot = harness.docCaches.getElementSlot(patternPath.id);
		const drawsBeforeDef = harness.stripDrawCalls.length;
		harness.invokeDrawElement(pass, patternPath, elementsMap, patternSlot);
		expect(harness.stripDrawCalls.length).toBe(drawsBeforeDef);

		harness.docCaches.defs.stage({
			defId: "tile-def",
			revision: 1,
			targetWidth: 16,
			targetHeight: 16,
			texture: createMockTexture("baked-pattern-def"),
			tileWorldSize: { width: 16, height: 16 },
		});
		harness.invokeDrawElement(pass, patternPath, elementsMap, patternSlot);
		expect(harness.stripDrawCalls.length).toBe(drawsBeforeDef + 1);

		// 3. CompoundPath boolean subtraction -> synthetic render ID preserves parseKeyOwnerId(key) === compound.id
		const compSlot = harness.docCaches.getElementSlot(compound.id);
		expect(
			harness.invokeDrawElement(pass, compound, elementsMap, compSlot),
		).toBe(false);
		const compoundOutlineKeys = [...harness.docCaches.outline.keys()].filter(
			(k) => k.startsWith("comp-owner"),
		);
		expect(compoundOutlineKeys.length).toBeGreaterThan(0);
		for (const key of compoundOutlineKeys) {
			expect(parseKeyOwnerId(key)).toBe("comp-owner");
		}

		// 4. ImageObject: pending texture returns true; ready texture blits & returns false
		const setPipelineMock = pass.encoder.setPipeline as ReturnType<
			typeof vi.fn
		>;
		harness.setImageTextureLoaded(false);
		expect(harness.invokeDrawElement(pass, image, elementsMap, 0)).toBe(true);
		expect(
			drawImageWarped(
				harness.blitPipelines,
				harness.arena,
				harness.bindGroupCache,
				null,
				harness.pipelines.imageTextures,
				harness.resources,
				pass,
				image,
				new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0]),
				0.5,
			),
		).toBe(true);

		harness.setImageTextureLoaded(true);
		expect(harness.invokeDrawElement(pass, image, elementsMap, 0)).toBe(false);
		expect(setPipelineMock).toHaveBeenLastCalledWith(
			harness.blitPipelines.blit,
		);

		expect(harness.invokeDrawElement(pass, rotatedImage, elementsMap, 0)).toBe(
			false,
		);
		expect(setPipelineMock).toHaveBeenLastCalledWith(
			harness.blitPipelines.quadBlit,
		);

		expect(
			drawImageWarped(
				harness.blitPipelines,
				harness.arena,
				harness.bindGroupCache,
				null,
				harness.pipelines.imageTextures,
				harness.resources,
				pass,
				image,
				new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0]),
				0.5,
			),
		).toBe(false);
		expect(setPipelineMock).toHaveBeenLastCalledWith(
			harness.blitPipelines.meshBlit,
		);

		// Missing resource UID in document.resources returns false (nothing pending)
		expect(
			harness.invokeDrawElement(
				pass,
				{ ...image, id: "img-missing", resourceUid: "nonexistent" },
				elementsMap,
				0,
			),
		).toBe(false);

		// 5. Leaves without a text renderer, content, or a scene draw nothing
		const leafStubs: LeafArtObject[] = [
			{
				type: "text",
				id: "t-1",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as TextElement,
			{
				type: "mesh",
				id: "m-1",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				childIds: [],
				vertices: [],
				faces: [],
			} satisfies MeshArtObject,
			{
				type: "blend",
				id: "b-1",
				objectIds: [],
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as BlendObject,
			{
				type: "repeat",
				id: "r-1",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
			} as unknown as RepeatObject,
			{
				type: "scene3d",
				id: "s-draft",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				includeInExport: false,
			} as unknown as Scene3DElement,
			{
				type: "scene3d",
				id: "s-export",
				opacity: 1,
				blendMode: "normal",
				transform: createIdentityTransform(),
				includeInExport: true,
			} as unknown as Scene3DElement,
		];
		for (const leaf of leafStubs) {
			expect(harness.invokeDrawElement(pass, leaf, elementsMap, 0, true)).toBe(
				false,
			);
		}

		harness.dispose();
	});

	it("should batch consecutive ribbon strokes, give strokes with the same mask equal BrushDrawBindings, flush ribbons before fill/dab/image, and deduplicate async brush loads", async () => {
		const loadedBrushUids = new Set<string>([BUILTIN_BRUSH_IDS.softCircle]);
		let resolveCustomTip: () => void = () => {};
		const textureStore = {
			hasTexture: (uid: string) => loadedBrushUids.has(uid),
			resolveDefTextureUid: (defId: string) => `def:${defId}`,
			requestEmbeddedFile: vi.fn(
				(uid: string) =>
					new Promise<void>((resolve) => {
						resolveCustomTip = () => {
							loadedBrushUids.add(uid);
							resolve();
						};
					}),
			),
		} as unknown as BrushTextureStore;

		const callLog: string[] = [];
		const recordedRibbonBindings: BrushDrawBindings[] = [];
		const brushRenderer = {
			textures: textureStore,
			ribbons: {
				enqueue: vi.fn(
					(
						_pass: GPURenderPassEncoder,
						_stroke: unknown,
						bindings: BrushDrawBindings,
					) => {
						callLog.push("ribbon.enqueue");
						recordedRibbonBindings.push(bindings);
					},
				),
				flush: vi.fn(() => {
					callLog.push("ribbon.flush");
				}),
			},
			dabs: {
				render: vi.fn(() => {
					callLog.push("dab.render");
				}),
			},
		} as unknown as BrushRenderer;

		const harness = createElementDrawHarness(brushRenderer, {
			"custom-tip": {
				uid: "custom-tip",
				type: "file",
				name: "tip.png",
				mimeType: "image/png",
				hash: "h-tip",
				bin: new Uint8Array([1, 2, 3]),
			},
		});

		const ribbonSettings = {
			...createDefaultBrushSettings(),
			engine: "ribbon" as const,
			tip: undefined,
			ribbon: {
				source: {
					kind: "file" as const,
					resourceUid: BUILTIN_BRUSH_IDS.softCircle,
				},
				uvMode: "repeat" as const,
				tileScale: 1,
				tileSpacing: 0,
			},
		};
		const ribbonPathA = createSingleStrokePath("rib-a", ribbonSettings);
		const ribbonPathB = createSingleStrokePath("rib-b", ribbonSettings);
		const dabPathPending = createSingleStrokePath("dab-pending", {
			...createDefaultBrushSettings(),
			tip: {
				kind: "image",
				sources: [{ kind: "file", resourceUid: "custom-tip" }],
				selection: "sequence",
				angleMode: "fixed",
			},
		});
		const solidFillPath = createRectPath("fill-after-ribbon", -4, -4, 4, 4);
		const image: ImageObject = {
			type: "image",
			id: "img-after-ribbon",
			resourceUid: "res-1",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const elementsMap = new Map<string, AnyArtObject>([
			[ribbonPathA.id, ribbonPathA],
			[ribbonPathB.id, ribbonPathB],
			[dabPathPending.id, dabPathPending],
			[solidFillPath.id, solidFillPath],
			[image.id, image],
		]);
		harness.syncElements(elementsMap);

		const pass = createMockPass(
			"rgba8unorm",
			{ x: 0, y: 0, zoom: 1, rotation: 0 },
			64,
			64,
		);
		const altMaskBindGroup = { label: "alt-mask-bg" } as GPUBindGroup;

		// Two consecutive ribbons with identical maskBindGroup enqueue without flushing, with equal BrushDrawBindings
		expect(harness.invokeDrawElement(pass, ribbonPathA, elementsMap, 1)).toBe(
			false,
		);
		expect(harness.invokeDrawElement(pass, ribbonPathB, elementsMap, 2)).toBe(
			false,
		);
		expect(callLog).toEqual(["ribbon.enqueue", "ribbon.enqueue"]);
		expect(recordedRibbonBindings[0]).toEqual(recordedRibbonBindings[1]);

		// Changing maskBindGroup produces a distinct immutable BrushDrawBindings object without mutating the earlier one
		expect(
			drawElement(
				harness.pipelines,
				harness.arena,
				harness.bindGroupCache,
				harness.stripRenderer,
				brushRenderer,
				{ resources: harness.resources },
				elementsMap,
				harness.docCaches,
				harness.targetCaches,
				harness.targetCaches.transforms,
				pass,
				ribbonPathB,
				2,
				altMaskBindGroup,
				1,
				false,
			),
		).toBe(false);
		expect(recordedRibbonBindings[2]).not.toBe(recordedRibbonBindings[0]);
		expect(recordedRibbonBindings[0].maskBindGroup).toBe(
			harness.sharedLayouts.dummyMaskBindGroup,
		);
		expect(recordedRibbonBindings[2].maskBindGroup).toBe(altMaskBindGroup);

		// Pending dab brush texture returns true, is asked for, and skips dab.render
		expect(
			ensureBrushTexture(textureStore, "def:unbaked", harness.resources),
		).toBe(false);
		expect(
			harness.invokeDrawElement(pass, dabPathPending, elementsMap, 3),
		).toBe(true);
		expect(
			harness.invokeDrawElement(pass, dabPathPending, elementsMap, 3),
		).toBe(true);
		expect(textureStore.requestEmbeddedFile).toHaveBeenCalled();
		expect(brushRenderer.dabs.render).not.toHaveBeenCalled();

		// Resolve custom-tip decode -> dab stroke flushes queued ribbons before dabs.render and returns false
		callLog.length = 0;
		resolveCustomTip();
		await Promise.resolve();
		await Promise.resolve();
		expect(
			harness.invokeDrawElement(pass, dabPathPending, elementsMap, 3),
		).toBe(false);
		expect(callLog).toEqual(["ribbon.flush", "dab.render"]);

		// Fill/geometric-stroke and ImageObject also flush ribbons before drawing
		callLog.length = 0;
		harness.invokeDrawElement(pass, solidFillPath, elementsMap, 4);
		expect(callLog[0]).toBe("ribbon.flush");

		callLog.length = 0;
		harness.invokeDrawElement(pass, image, elementsMap, 5);
		expect(callLog).toEqual(["ribbon.flush"]);

		harness.dispose();
	});
});

// Helpers

function createMockTexture(label: string): GPUTexture {
	return {
		label,
		width: 16,
		height: 16,
		format: "rgba8unorm",
		destroy: vi.fn(),
		createView: vi.fn(() => ({ label: `${label}-view` }) as GPUTextureView),
	} as unknown as GPUTexture;
}

function createMockDevice(): GPUDevice {
	return {
		limits: {
			maxStorageBufferBindingSize: 128 * 1024 * 1024,
			maxBufferSize: 256 * 1024 * 1024,
			maxTextureDimension2D: 8192,
		},
		createBindGroupLayout: vi.fn(
			({ label }: { label: string }) =>
				({ label }) as unknown as GPUBindGroupLayout,
		),
		createSampler: vi.fn(
			({ label }: { label: string }) => ({ label }) as unknown as GPUSampler,
		),
		createBuffer: vi.fn(
			({ label, size }: { label: string; size: number }) =>
				({ label, size, destroy: vi.fn() }) as unknown as GPUBuffer,
		),
		createTexture: vi.fn(({ label }: { label: string }) =>
			createMockTexture(label),
		),
		createBindGroup: vi.fn(
			({ label }: { label: string }) => ({ label }) as unknown as GPUBindGroup,
		),
		queue: {
			writeBuffer: vi.fn(),
			writeTexture: vi.fn(),
		},
	} as unknown as GPUDevice;
}

function createMockPass(
	targetFormat: GPUTextureFormat,
	viewport: { x: number; y: number; zoom: number; rotation: number },
	width: number,
	height: number,
): RenderPass {
	return {
		encoder: {
			setPipeline: vi.fn(),
			setBindGroup: vi.fn(),
			setVertexBuffer: vi.fn(),
			draw: vi.fn(),
		} as unknown as GPURenderPassEncoder,
		viewportUniform: {
			slotIndex: 0,
			buffer: { label: "vp-buf" } as unknown as GPUBuffer,
			bindGroup: { label: "vp-bg" } as unknown as GPUBindGroup,
			viewport,
			width,
			height,
		},
		transformsBindGroup: { label: "transforms-bg" } as unknown as GPUBindGroup,
		targetFormat,
		cullBounds: null,
		clampRegion: null,
		densityCeiling: viewport.zoom,
		scissor: null,
	};
}

function createMockPathPipelines(
	canvasFormat: GPUTextureFormat,
): PathPipelines {
	const token = (label: string) => ({ label }) as unknown as GPURenderPipeline;
	return {
		device: createMockDevice(),
		sharedLayouts: {} as SharedBindLayouts,
		canvasFormat,
		unifiedPipelineLayout: {} as GPUPipelineLayout,
		stripGeometryLayout: {} as GPUBindGroupLayout,
		stripPipelineLayout: {} as GPUPipelineLayout,
		unified: token("unified"),
		unifiedRgba8: token("unifiedRgba8"),
		unifiedRgba16Float: token("unifiedRgba16Float"),
		strip: token("strip"),
	};
}

function createMockBlitPipelines(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
	canvasFormat: GPUTextureFormat,
): BlitPipelines {
	const token = (label: string) => ({ label }) as unknown as GPURenderPipeline;
	return {
		device,
		sharedLayouts,
		canvasFormat,
		blitLayout: {} as GPUBindGroupLayout,
		blitWithMaskLayout: {} as GPUBindGroupLayout,
		maskChainLayout: {} as GPUBindGroupLayout,
		compositeLayout: {} as GPUBindGroupLayout,
		blit: token("blit"),
		blitRgba8: token("blitRgba8"),
		blitRgba16Float: token("blitRgba16Float"),
		blitReplace: token("blitReplace"),
		blitRgba8Replace: token("blitRgba8Replace"),
		blitRgba16FloatReplace: token("blitRgba16FloatReplace"),
		blitRgba32Float: token("blitRgba32Float"),
		quadBlit: token("quadBlit"),
		meshBlit: token("meshBlit"),
		composite: token("composite"),
		blitWithMask: token("blitWithMask"),
		blitWithMaskChain: token("blitWithMaskChain"),
		blitGlassPunch: token("blitGlassPunch"),
		blitBackdropPunch: token("blitBackdropPunch"),
		blitBackdropCoverage: token("blitBackdropCoverage"),
		blitBackdropWithMask: token("blitBackdropWithMask"),
	};
}

function createElementDrawHarness(
	brushRenderer: BrushRenderer | null = null,
	extraResources: Record<string, DocumentResource> = {},
) {
	const device = createMockDevice();
	const sharedLayouts = new SharedBindLayouts(device);
	const paintResources = createPaintResources(sharedLayouts);
	const arena = new BufferArena(device, sharedLayouts.viewport);
	const bindGroupCache = new BindGroupCache();
	const blitPipelines = createMockBlitPipelines(
		device,
		sharedLayouts,
		"rgba8unorm",
	);
	const pathPipelines = createMockPathPipelines("rgba8unorm");
	const docCaches = new DocumentCaches(device, "doc-1");
	const targetCaches = new CanvasTargetCaches({
		device,
		sharedLayouts,
		canvasFormat: "rgba8unorm",
		assignElementSlot: (id) => docCaches.getOrAssignElementSlot(id),
		initialDocumentId: "doc-1",
	});
	const filterCapabilities: FilterCapabilityLookup = {
		getHandler: () => undefined,
	};

	const mockPage = { generation: 1 } as unknown as StripPage;
	const stripUploadCalls: number[] = [];
	const stripDrawCalls: Array<{
		anchorX: number;
		anchorY: number;
		elementIndex: number;
	}> = [];
	const stripRenderer = {
		canHold: () => true,
		upload: (batch: { stripCount: number; params: Float32Array | null }) => {
			stripUploadCalls.push(batch.stripCount);
			return new ResidentStrips(
				mockPage,
				1,
				0,
				0,
				Math.max(1, batch.stripCount),
				batch.params !== null,
			);
		},
		draw: (
			_pass: GPURenderPassEncoder,
			_strips: ResidentStrips,
			anchorX: number,
			anchorY: number,
			elementIndex: number,
		) => {
			stripDrawCalls.push({ anchorX, anchorY, elementIndex });
		},
	} as unknown as StripRenderer;

	const imageTexture = createMockTexture("img-tex");
	let imageLoaded = true;
	const imageTextures = {
		get: () => (imageLoaded ? imageTexture : null),
	} as unknown as ImageTextures;

	const resources: Record<string, DocumentResource> = {
		"res-1": {
			uid: "res-1",
			type: "file",
			name: "test.png",
			mimeType: "image/png",
			hash: "hash-1",
			bin: new Uint8Array([0]),
		},
		...extraResources,
	};

	const pipelines: DeviceElementPipelines = {
		device,
		blitPipelines,
		pathPipelines,
		paintResources,
		imageTextures,
		filterCapabilities,
	};

	return {
		device,
		sharedLayouts,
		pipelines,
		arena,
		bindGroupCache,
		stripRenderer,
		blitPipelines,
		docCaches,
		targetCaches,
		filterCapabilities,
		resources,
		stripUploadCalls,
		stripDrawCalls,
		setImageTextureLoaded(loaded: boolean) {
			imageLoaded = loaded;
		},
		syncElements(elementsMap: ReadonlyMap<string, AnyArtObject>) {
			targetCaches.transforms.markDirtyAll();
			targetCaches.transforms.syncToGPU(elementsMap);
		},
		invokeDrawElement(
			pass: RenderPass,
			element: LeafArtObject,
			elementsMap: ReadonlyMap<string, AnyArtObject>,
			transformIndex: number,
			excludeDrafts = false,
		): boolean {
			return drawElement(
				pipelines,
				arena,
				bindGroupCache,
				stripRenderer,
				brushRenderer,
				{ resources },
				elementsMap,
				docCaches,
				targetCaches,
				targetCaches.transforms,
				pass,
				element,
				transformIndex,
				sharedLayouts.dummyMaskBindGroup,
				0.75,
				false,
				"normal",
				excludeDrafts,
			);
		},
		dispose() {
			targetCaches.destroy();
			docCaches.destroy();
			arena.destroy();
			sharedLayouts.destroy();
		},
	};
}

function createLineSegment(options: {
	readonly start?: { readonly x: number; readonly y: number };
	readonly end: { readonly x: number; readonly y: number };
	readonly isMoved: boolean;
	readonly isClosed?: boolean;
}): PathSegment {
	return {
		...(options.start ? { start: options.start } : {}),
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: options.end,
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: options.isMoved,
		...(options.isClosed ? { isClosed: true } : {}),
	};
}

function createRectSegments(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): PathSegment[] {
	return [
		createLineSegment({
			start: { x: minX, y: minY },
			end: { x: maxX, y: minY },
			isMoved: true,
		}),
		createLineSegment({ end: { x: maxX, y: maxY }, isMoved: false }),
		createLineSegment({ end: { x: minX, y: maxY }, isMoved: false }),
		createLineSegment({
			end: { x: minX, y: minY },
			isMoved: false,
			isClosed: true,
		}),
	];
}

function createRectPath(
	id: string,
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): Path {
	return {
		type: "path",
		id,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: createRectSegments(minX, minY, maxX, maxY),
		filters: [
			{
				uid: `${id}-fill`,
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
			{
				uid: `${id}-stroke`,
				processor: "stroke",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
						},
						brushSettings: createStrokeBrushSettings(2),
					},
				},
			},
		],
	};
}

function createSingleStrokePath(
	id: string,
	brushSettings: ReturnType<typeof createDefaultBrushSettings>,
): Path {
	return {
		type: "path",
		id,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: [
			createLineSegment({
				start: { x: 0, y: 0 },
				end: { x: 10, y: 0 },
				isMoved: true,
			}),
		],
		filters: [
			{
				uid: `${id}-stroke`,
				processor: "stroke",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						strokeColor: {
							type: "solid",
							color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
						},
						brushSettings,
					},
				},
			},
		],
	};
}

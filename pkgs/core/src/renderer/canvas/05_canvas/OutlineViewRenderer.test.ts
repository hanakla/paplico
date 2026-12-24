import { describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	BoundingBox,
	Group,
	ImageObject,
	MeshArtObject,
	Path,
	Scene3DElement,
	TextElement,
	TextStyle,
} from "../../../schema";
import { BEZIER_INSTANCE_FLOATS } from "../../shaders/bezierStrokePipeline";
import {
	OUTLINE_VIEW_COLORS,
	type OutlineRenderOptions,
	OutlineViewRenderer,
} from "./OutlineViewRenderer";

describe("OutlineViewRenderer", () => {
	it("should emit pre-filter path segments (with intrinsic cornerRadius resolved) in path color", () => {
		const harness = createHarness();
		const path: Path = {
			id: "p1",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: [
				{
					start: { x: 0, y: 0 },
					cp1: { x: 10, y: 0 },
					cp2: { x: -10, y: 0 },
					end: { x: 100, y: 50 },
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: true,
				},
			],
		};

		const instances = harness.render([path]);
		expect(instances).toHaveLength(1);
		expect(sameColor(instances[0].color, OUTLINE_VIEW_COLORS.path)).toBe(true);
		expect(instances[0].p0).toEqual([0, 0]);
		expect(instances[0].p1).toEqual([100, 50]);

		// Intrinsic vertex cornerRadius expands a sharp corner into fillet segments.
		const roundedRect: Path = {
			id: "rect-rounded",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: [
				{
					start: { x: 0, y: 0 },
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: 100, y: 0 },
					cornerRadius: 15,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: true,
				},
				{
					cp1: { x: 0, y: 0 },
					cp2: { x: 0, y: 0 },
					end: { x: 100, y: 100 },
					cornerRadius: 15,
					startTiltX: 0,
					startTiltY: 0,
					endTiltX: 0,
					endTiltY: 0,
					startDeltaTime: 0,
					endDeltaTime: 0,
					isMoved: false,
					isClosed: true,
				},
			],
		};
		expect(harness.render([roundedRect]).length).toBeGreaterThan(3);
	});

	it("should emit frame and cross diagonals for image and scene3d elements in their own colors", () => {
		const harness = createHarness();
		const image: ImageObject = {
			id: "img1",
			type: "image",
			resourceUid: "res1",
			x: 10,
			y: 20,
			width: 100,
			height: 60,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const scene3d: Scene3DElement = {
			id: "s3d1",
			type: "scene3d",
			sceneId: "scene1",
			x: 0,
			y: 0,
			width: 80,
			height: 40,
			camera: {
				projection: "perspective",
				position: [0, 0, 5],
				target: [0, 0, 0],
				fovDeg: 45,
			},
			displayMode: "lineart",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const instances = harness.render([image, scene3d]);
		const imageLines = instances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.image),
		);
		const scene3dLines = instances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.scene3d),
		);
		expect(imageLines).toHaveLength(6);
		expect(scene3dLines).toHaveLength(6);
	});

	it("should render text glyphs as solid fills and color bound axis paths once at their own world transform", () => {
		const glyphPath = makeLinePath("glyph-0", 0, 0, 20, 0);
		glyphPath.segments[0].isClosed = true;
		const harness = createHarness({
			glyphPaths: [glyphPath],
		});
		const axisPath = makeLinePath("axis-1", 10, 20, 110, 20);
		const defaultStyle: TextStyle = {
			fontFamily: "sans-serif",
			fontSource: { loaderId: "google", fontId: "sans-serif" },
			fontSize: 24,
			fontWeight: 400,
			letterSpacing: 0,
			lineHeight: 1.2,
			fill: { type: "solid", color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } },
			underline: false,
			strikethrough: false,
			baselineShift: 0,
		};
		const text: TextElement = {
			id: "t1",
			type: "text",
			x: 5,
			y: 10,
			opacity: 1,
			blendMode: "normal",
			transform: { x: 50, y: 50, rotation: 0.5, scaleX: 1, scaleY: 1 },
			axisBinding: {
				mode: "onPath",
				pathObjectId: "axis-1",
				startOffset: 0,
				alignment: "left",
				offsetDistance: 0,
				orientation: "rotate",
			},
			content: {
				paragraphs: [
					{
						runs: [{ text: "A", style: defaultStyle }],
						alignment: "left",
						lineHeight: 1.2,
						indent: 0,
						spacing: { before: 0, after: 0 },
					},
				],
			},
			defaultStyle,
			layout: {
				writingMode: "horizontal-tb",
				boxWidth: "auto",
				boxHeight: "auto",
				overflow: "visible",
				wordWrap: false,
			},
		};

		const instances = harness.render([axisPath, text], [axisPath, text], {
			textAxisPathIds: new Set(["axis-1"]),
		});
		expect(harness.renderGlyphFill).toHaveBeenCalledTimes(1);
		const [, , fill, alpha] = harness.renderGlyphFill.mock.calls[0];
		expect(alpha).toBe(1);
		expect(fill.type).toBe("solid");
		if (fill.type === "solid") {
			expect(fill.color.r).toBeCloseTo(OUTLINE_VIEW_COLORS.text[0]);
			expect(fill.color.g).toBeCloseTo(OUTLINE_VIEW_COLORS.text[1]);
			expect(fill.color.b).toBeCloseTo(OUTLINE_VIEW_COLORS.text[2]);
		}

		// Axis path is drawn exactly once at its own coordinates (not double-drawn or shifted by text.transform).
		expect(instances).toHaveLength(1);
		expect(sameColor(instances[0].color, OUTLINE_VIEW_COLORS.text)).toBe(true);
		expect(instances[0].p0).toEqual([10, 20]);
		expect(instances[0].p1).toEqual([110, 20]);
	});

	it("should highlight clip group mask paths and object mask elements in mask color", () => {
		const harness = createHarness();
		const clipPath = makeLinePath("clip", 0, 0, 50, 0);
		const childPath = makeLinePath("child", 0, 10, 50, 10);
		const objMaskPath = makeLinePath("obj-mask", 0, 20, 50, 20);
		childPath.mask = { elementIds: ["obj-mask"], enabled: true };
		const group: Group = {
			id: "g1",
			type: "group",
			childIds: ["clip", "child"],
			clipPathId: "clip",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const instances = harness.render(
			[group],
			[group, clipPath, childPath, objMaskPath],
		);
		const maskLines = instances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.mask),
		);
		const pathLines = instances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.path),
		);
		expect(maskLines).toHaveLength(2);
		expect(pathLines).toHaveLength(1);
	});

	it("should emit mesh cage, warped image borders, and unwarped children when editing inside a mesh", () => {
		const harness = createHarness();
		const childImage: ImageObject = {
			id: "img-in-mesh",
			type: "image",
			resourceUid: "res1",
			x: 50,
			y: 50,
			width: 40,
			height: 40,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const mesh: MeshArtObject = {
			id: "m1",
			type: "mesh",
			childIds: ["img-in-mesh"],
			vertices: [
				{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
				{ x: 100, y: 0, src: { x: 100, y: 0 }, handles: {} },
				{ x: 100, y: 100, src: { x: 100, y: 100 }, handles: {} },
				{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
			],
			faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const hidden = makeLinePath("hidden", 0, 0, 10, 10);
		hidden.visible = false;
		const guide = makeLinePath("guide", 0, 0, 20, 20);
		guide.isGuide = true;

		const normalInstances = harness.render(
			[mesh, hidden, guide],
			[mesh, childImage, hidden, guide],
		);
		const meshCage = normalInstances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.mesh),
		);
		const warpedImageLines = normalInstances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.image),
		);
		expect(meshCage).toHaveLength(4);
		// 6 chords (4 borders + 2 diagonals) × 12 curve steps = 72 segments
		expect(warpedImageLines).toHaveLength(72);

		// Entering the mesh editing scope ghosts the warp and draws the stored child at full alpha.
		const editingInstances = harness.render([mesh], [mesh, childImage], {
			isolation: {
				editingScopeStack: [{ kind: "mesh", id: "m1" } as never],
				isolatedElementId: null,
				scopedLayerId: null,
				isPatternEdit: false,
			},
		});
		const fullAlphaImageLines = editingInstances.filter((i) =>
			sameColor(i.color, OUTLINE_VIEW_COLORS.image),
		);
		expect(fullAlphaImageLines).toHaveLength(6);
	});

	it("should cull off-screen leaf elements and preserve nested clip-group children inside outer groups", () => {
		const harness = createHarness();
		const visible = makeLinePath("vis", 10, 10, 50, 50);
		const offscreen = makeLinePath("off", 500, 500, 600, 600);
		const clipMask = makeLinePath("clip", 0, 0, 20, 20);
		const unclippedChild = makeLinePath("child-in-view", 30, 30, 60, 60);
		const clipGroup: Group = {
			id: "cg",
			type: "group",
			childIds: ["clip", "child-in-view"],
			clipPathId: "clip",
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const outerGroup: Group = {
			id: "outer-g",
			type: "group",
			childIds: ["cg"],
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};

		const cullBounds: BoundingBox = {
			minX: 25,
			minY: 25,
			maxX: 100,
			maxY: 100,
			width: 75,
			height: 75,
		};
		const worldBounds = new Map<string, BoundingBox>([
			[
				"vis",
				{ minX: 10, minY: 10, maxX: 50, maxY: 50, width: 40, height: 40 },
			],
			[
				"off",
				{ minX: 500, minY: 500, maxX: 600, maxY: 600, width: 100, height: 100 },
			],
			["cg", { minX: 0, minY: 0, maxX: 20, maxY: 20, width: 20, height: 20 }],
			[
				"outer-g",
				{ minX: 0, minY: 0, maxX: 20, maxY: 20, width: 20, height: 20 },
			],
		]);

		const instances = harness.render(
			[visible, offscreen, outerGroup],
			[visible, offscreen, outerGroup, clipGroup, clipMask, unclippedChild],
			{ worldBoundsCache: worldBounds, cullBounds },
		);
		expect(instances).toHaveLength(2);
	});
});

interface DecodedInstance {
	p0: [number, number];
	p1: [number, number];
	color: [number, number, number, number];
}

function makeLinePath(
	id: string,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): Path {
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		segments: [
			{
				start: { x: x1, y: y1 },
				cp1: { x: 0, y: 0 },
				cp2: { x: 0, y: 0 },
				end: { x: x2, y: y2 },
				startTiltX: 0,
				startTiltY: 0,
				endTiltX: 0,
				endTiltY: 0,
				startDeltaTime: 0,
				endDeltaTime: 0,
				isMoved: true,
			},
		],
	};
}

function sameColor(
	actual: readonly number[],
	expected: readonly number[],
): boolean {
	return (
		Math.abs(actual[0] - expected[0]) < 1e-4 &&
		Math.abs(actual[1] - expected[1]) < 1e-4 &&
		Math.abs(actual[2] - expected[2]) < 1e-4 &&
		Math.abs(actual[3] - expected[3]) < 1e-4
	);
}

function createHarness(options?: { glyphPaths?: Path[] }) {
	let uploadedData: Float32Array | null = null;
	const getUploaded = (): Float32Array | null => uploadedData;
	const renderGlyphFill = vi.fn();

	const mockDevice = {
		createPipelineLayout: vi.fn(() => ({})),
		createShaderModule: vi.fn(() => ({
			getCompilationInfo: () => Promise.resolve({ messages: [] }),
		})),
		createRenderPipeline: vi.fn(() => ({})),
		createBuffer: vi.fn(({ size }: { size: number }) => {
			const ab = new ArrayBuffer(size);
			return {
				size,
				getMappedRange: () => ab,
				unmap: vi.fn(),
				destroy: vi.fn(),
			};
		}),
		queue: {
			writeBuffer: vi.fn(
				(_buf: GPUBuffer, _offset: number, data: Float32Array) => {
					uploadedData = new Float32Array(data);
				},
			),
		},
	} as unknown as GPUDevice;

	const mockPass = {
		setPipeline: vi.fn(),
		setBindGroup: vi.fn(),
		setVertexBuffer: vi.fn(),
		draw: vi.fn(),
	} as unknown as GPURenderPassEncoder;

	const renderer = new OutlineViewRenderer({
		device: mockDevice,
		viewportBindGroupLayout: {} as GPUBindGroupLayout,
		canvasFormat: "bgra8unorm",
		getOutlineGlyphPaths: () => options?.glyphPaths ?? null,
		renderGlyphFill,
		getTransformIndex: () => 0,
	});

	return {
		renderGlyphFill,
		render(
			topLevel: AnyArtObject[],
			allObjects: AnyArtObject[] = topLevel,
			renderOptions?: OutlineRenderOptions,
		): DecodedInstance[] {
			uploadedData = null;
			renderer.beginFrame();
			const elementsMap = new Map(allObjects.map((el) => [el.id, el]));
			renderer.render(
				mockPass,
				{} as GPUBindGroup,
				[{ id: "layer-1", elements: topLevel }],
				elementsMap,
				new Map(),
				1,
				1,
				renderOptions,
			);
			const uploaded = getUploaded();
			if (!uploaded) return [];
			const out: DecodedInstance[] = [];
			for (let i = 0; i < uploaded.length; i += BEZIER_INSTANCE_FLOATS) {
				out.push({
					p0: [uploaded[i], uploaded[i + 1]],
					p1: [uploaded[i + 6], uploaded[i + 7]],
					color: [
						uploaded[i + 8],
						uploaded[i + 9],
						uploaded[i + 10],
						uploaded[i + 11],
					],
				});
			}
			return out;
		},
	};
}

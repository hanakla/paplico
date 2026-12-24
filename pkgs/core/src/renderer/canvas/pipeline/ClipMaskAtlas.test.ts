import type { AnyArtObject, BoundingBox, Viewport } from "../../../schema";
import { IDLE_EVICT_FRAMES, IDLE_EVICT_MS } from "../00_gpu/IdleClock";
import {
	ClipMaskAtlas,
	clipMaskKey,
	computeMaskCoverage,
} from "./ClipMaskAtlas";

describe("computeMaskCoverage", () => {
	it("allocates only the part of the mask inside the render target", () => {
		const coverage = computeMaskCoverage(
			box(-4_000, -4_000, 4_000, 4_000),
			box(-100, -50, 100, 50),
			2,
			16_384,
		);

		expect(coverage).toMatchObject({
			logicalWidth: 400,
			logicalHeight: 200,
			effectiveZoom: 2,
			coverageBounds: box(-100, -50, 100, 50),
		});
	});

	it("returns null when the mask does not intersect the render target", () => {
		expect(
			computeMaskCoverage(
				box(100, 100, 200, 200),
				box(-50, -50, 50, 50),
				1,
				16_384,
			),
		).toBeNull();
	});

	it("reduces one uniform scale when export coverage exceeds the GPU limit", () => {
		const coverage = computeMaskCoverage(
			box(0, 0, 40_000, 10_000),
			null,
			1,
			10_000,
		);

		expect(coverage).toMatchObject({
			logicalWidth: 10_000,
			logicalHeight: 2_500,
			effectiveZoom: 0.25,
			coverageBounds: box(0, 0, 40_000, 10_000),
		});
		expect(coverage?.texWidth).toBeLessThanOrEqual(10_000);
		expect(coverage?.texHeight).toBeLessThanOrEqual(10_000);
	});
});

describe("ClipMaskAtlas.planBake", () => {
	it("should plan a bake for a mask that has no cached texture", () => {
		const { planClipMask } = createAtlas();

		expect([...planClipMask().bakedKeys]).toEqual([clipMaskKey("clip")]);
	});

	it("should plan no bake for a mask its cached texture still serves", () => {
		const { planClipMask, renderClipMask } = createAtlas();
		renderClipMask();

		expect(planClipMask().bakedKeys.size).toBe(0);
	});

	it("should plan a bake again once the zoom the mask was drawn at changes", () => {
		const { deps, planClipMask, renderClipMask } = createAtlas();
		renderClipMask();

		deps.viewportState.current = { zoom: 2 } as Viewport;

		expect([...planClipMask().bakedKeys]).toEqual([clipMaskKey("clip")]);
	});

	it("should plan a bake again for a mask a frame could not draw", () => {
		const { atlas, deps, planClipMask, renderClipMask } = createAtlas();
		deps.getTransformsBindGroup = () => null;

		renderClipMask();

		expect(atlas.getMaskEntry(clipMaskKey("clip"))).toBeNull();
		expect([...planClipMask().bakedKeys]).toEqual([clipMaskKey("clip")]);
	});
});

describe("ClipMaskAtlas mask entry fingerprint", () => {
	it("should keep the fingerprint while the cached mask is served", () => {
		const { atlas, renderClipMask } = createAtlas();
		renderClipMask();
		const before = atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint;

		renderClipMask();

		expect(atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint).toBe(before);
	});

	it("should change the fingerprint when an edit to the clip path re-bakes it within the same bounds", () => {
		const { atlas, renderClipMask } = createAtlas();
		renderClipMask();
		const before = atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint;

		atlas.invalidateChanged(new Set(["clip"]));
		renderClipMask();

		const after = atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint;
		expect(after).toBeDefined();
		expect(after).not.toBe(before);
	});

	it("should give masks baked by two atlases different fingerprints", () => {
		const first = createAtlas();
		const second = createAtlas();
		first.renderClipMask();
		second.renderClipMask();

		expect(
			second.atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint,
		).not.toBe(first.atlas.getMaskEntry(clipMaskKey("clip"))?.fingerprint);
	});
});

describe("ClipMaskAtlas.invalidateChanged", () => {
	it("should drop a mesh-warped clip mask when the clip path inside the mesh changes", () => {
		const { atlas, planClipMask, renderClipMask } = createAtlas({
			warpedByMesh: true,
		});
		renderClipMask();

		atlas.invalidateChanged(new Set(["clip"]));

		expect([...planClipMask().bakedKeys]).toEqual([
			clipMaskKey("mesh::warp::clip"),
		]);
	});
});

describe("ClipMaskAtlas shared atlas release", () => {
	let now = 0;

	beforeEach(() => {
		now = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("should release the atlas once no mask has needed it for the idle frames and time", () => {
		const { atlas, deps, renderClipMask, sharedAtlas } = createAtlas();
		atlas.beginFrame();
		renderClipMask();

		atlas.invalidateAll();
		runIdleFrames(atlas, IDLE_EVICT_FRAMES, IDLE_EVICT_MS);

		expect(deps.deferDestroy).toHaveBeenCalledWith(sharedAtlas());
	});

	it("should keep the atlas while a cached mask still holds a slot in it", () => {
		const { atlas, deps, renderClipMask, sharedAtlas } = createAtlas();
		atlas.beginFrame();
		renderClipMask();

		runIdleFrames(atlas, IDLE_EVICT_FRAMES, IDLE_EVICT_MS);

		expect(sharedAtlas()).toBeDefined();
		expect(deps.deferDestroy).not.toHaveBeenCalledWith(sharedAtlas());
	});

	it("should destroy the atlas on trimIdle once the last mask is gone", () => {
		const { atlas, renderClipMask, sharedAtlas } = createAtlas();
		atlas.beginFrame();
		renderClipMask();

		atlas.invalidateAll();
		atlas.trimIdle(1);

		expect(sharedAtlas().destroy).toHaveBeenCalledOnce();
	});

	function runIdleFrames(
		atlas: ClipMaskAtlas,
		frames: number,
		durationMs: number,
	): void {
		const start = now;
		for (let i = 1; i <= frames; i++) {
			now = start + (durationMs * i) / frames;
			atlas.beginFrame();
		}
	}
});

function box(
	minX: number,
	minY: number,
	maxX: number,
	maxY: number,
): BoundingBox {
	return {
		minX,
		minY,
		maxX,
		maxY,
		width: maxX - minX,
		height: maxY - minY,
	};
}

/** An atlas over mock GPU objects, and a way to bake one silhouette clip
 *  mask into its shared atlas. With `warpedByMesh`, the mask's source is a
 *  mesh-warped copy of the clip path that only the mesh's elements reach. */
function createAtlas({ warpedByMesh = false } = {}) {
	const device = {
		limits: { maxTextureDimension2D: 8192 },
		createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
		createSampler: vi.fn(() => ({})),
		createTexture: vi.fn((descriptor: GPUTextureDescriptor) => ({
			label: descriptor.label,
			createView: vi.fn(() => ({})),
			destroy: vi.fn(),
		})),
		createBindGroup: vi.fn(() => ({})),
		queue: { writeBuffer: vi.fn() },
	} as unknown as GPUDevice;
	const deps = {
		device,
		canvasFormat: "rgba8unorm",
		maskBindGroupLayout: {},
		getTransformsBindGroup: () => ({}),
		getTransformIndex: () => 0,
		uniformScope: { acquire: () => ({ bindGroup: {} }) },
		setActiveBindGroup: vi.fn(),
		renderClipShapeToMask: vi.fn(),
		renderState: {},
		viewportState: { current: { zoom: 1 }, bounds: null },
		deferDestroy: vi.fn(),
	} as unknown as ConstructorParameters<typeof ClipMaskAtlas>[0];
	const atlas = new ClipMaskAtlas(deps);
	const clipPath = { id: "clip", type: "path" } as AnyArtObject;
	const mesh = { id: "mesh", type: "mesh", childIds: ["clip"] } as AnyArtObject;
	const source = warpedByMesh
		? ({ id: "mesh::warp::clip", type: "path" } as AnyArtObject)
		: clipPath;
	const elementsMap = new Map(
		(warpedByMesh ? [mesh, clipPath] : [clipPath]).map((el) => [el.id, el]),
	);
	const planClipMask = () =>
		atlas.planBake(
			[
				{
					key: clipMaskKey(source.id),
					sources: [source],
					coverBounds: box(0, 0, 64, 64),
					mode: "silhouette",
					dependencyRoots: warpedByMesh ? [mesh.id] : undefined,
				},
			],
			elementsMap,
			null,
		);
	const renderClipMask = () =>
		atlas.preRender(
			{
				copyTextureToTexture: vi.fn(),
				beginRenderPass: () => ({
					setPipeline: vi.fn(),
					setBindGroup: vi.fn(),
					setViewport: vi.fn(),
					setScissorRect: vi.fn(),
					end: vi.fn(),
				}),
			} as unknown as GPUCommandEncoder,
			planClipMask(),
			elementsMap,
		);
	const sharedAtlas = () =>
		vi
			.mocked(device.createTexture)
			.mock.results.map((r) => r.value as GPUTexture)
			.find((t) => t.label === "Clip Mask Shared Atlas")!;
	return { atlas, deps, planClipMask, renderClipMask, sharedAtlas };
}

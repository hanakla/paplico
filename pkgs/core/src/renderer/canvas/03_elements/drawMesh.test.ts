import { beforeEach, describe, expect, it, vi } from "vitest";
import { createIdentityTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	ImageObject,
	MeshArtObject,
	Path,
} from "../../../schema";
import { createFilledRect } from "../../../testUtils/segmentFactory";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import { FingerprintMemo } from "../01_caches/FingerprintMemo";
import { drawImageWarped } from "./drawImage";
import { drawMesh, resolveMeshWarp } from "./drawMesh";
import { drawPath } from "./drawPath";

// The test setup loads the renderer before the mocks below exist.
vi.hoisted(() => vi.resetModules());
vi.mock("./drawPath", () => ({ drawPath: vi.fn(() => false) }));
vi.mock("./drawImage", () => ({
	drawImage: vi.fn(() => false),
	drawImageWarped: vi.fn(() => false),
}));

describe("drawMesh", () => {
	beforeEach(() => {
		vi.mocked(drawPath).mockClear();
		vi.mocked(drawImageWarped).mockClear();
	});

	it("should draw a warped copy of a path under the mesh's slot and opacity", () => {
		const child: Path = { ...createFilledRect(0, 0, 100, 100), id: "child" };
		draw(createMesh([child.id]), [child]);

		const call = vi.mocked(drawPath).mock.calls[0];
		const warped = call[11];
		expect(warped.id).toBe("mesh::warp::child");
		expect(warped.segments.map(({ end }) => end)).toContainEqual(
			expect.objectContaining({
				x: expect.closeTo(140, 6),
				y: expect.closeTo(150, 6),
			}),
		);
		expect(call[12]).toBe(7);
		expect(call[14]).toBeCloseTo(0.25);
	});

	it("should move the grid of an image to where the mesh is placed", () => {
		const image: ImageObject = {
			type: "image",
			id: "image",
			resourceUid: "file",
			x: 50,
			y: 50,
			width: 100,
			height: 100,
			opacity: 0.8,
			blendMode: "normal",
			transform: createIdentityTransform(),
		};
		const mesh = createMesh([image.id]);
		draw({ ...mesh, transform: { ...createIdentityTransform(), x: 1_000 } }, [
			image,
		]);

		const call = vi.mocked(drawImageWarped).mock.calls[0];
		const xs: number[] = [];
		for (let i = 0; i < call[8].length; i += 4) xs.push(call[8][i]);
		expect(Math.min(...xs)).toBeCloseTo(1_000);
		expect(call[9]).toBeCloseTo(0.2);
	});

	it("should draw the members of a clip group under their own slot and mask", () => {
		const clip: Path = { ...createFilledRect(0, 0, 50, 50), id: "clip" };
		const member: Path = { ...createFilledRect(0, 0, 80, 80), id: "member" };
		const free: Path = { ...createFilledRect(0, 0, 90, 90), id: "free" };
		const maskBindGroup = {} as GPUBindGroup;
		const requestedKeys: string[] = [];
		draw(
			createMesh(["group", "free"]),
			[
				clip,
				member,
				free,
				{
					type: "group",
					id: "group",
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
					childIds: ["member", "clip"],
					clipPathId: "clip",
				},
			],
			{
				get: (key: string) => {
					requestedKeys.push(key);
					return { bindGroup: maskBindGroup };
				},
			},
		);

		const [memberCall, freeCall] = vi.mocked(drawPath).mock.calls;
		expect(requestedKeys).toEqual(["mesh::warp::clip::clip"]);
		expect(memberCall[12]).toBe(42);
		expect(memberCall[13]).toBe(maskBindGroup);
		expect(freeCall[12]).toBe(7);
		expect(freeCall[13]).not.toBe(maskBindGroup);
	});
});

describe("resolveMeshWarp", () => {
	it("should keep the warped copies until a child changes", () => {
		const child: Path = { ...createFilledRect(0, 0, 100, 100), id: "child" };
		const mesh = createMesh([child.id]);
		const elementsMap = new Map<string, AnyArtObject>([[child.id, child]]);
		const docCaches = createDocCaches();
		const resolveWarp = () =>
			resolveMeshWarp(mesh, elementsMap, docCaches, null, {
				getHandler: () => undefined,
			}).warp;

		const first = resolveWarp();
		expect(resolveWarp()).toBe(first);
		elementsMap.set(child.id, {
			...child,
			transform: { ...createIdentityTransform(), x: 5 },
		});
		expect(resolveWarp()).not.toBe(first);
	});
});

type DrawMeshArgs = Parameters<typeof drawMesh>;

function draw(
	mesh: MeshArtObject,
	children: AnyArtObject[],
	masks: unknown = null,
): boolean {
	const unused = {} as never;
	return drawMesh(
		unused,
		unused,
		unused,
		unused,
		{ getHandler: () => undefined },
		null,
		unused,
		unused,
		unused,
		null,
		createDocCaches(),
		null,
		masks as DrawMeshArgs[12],
		null,
		{
			getSlot: () => 42,
			getComposedTransform: () => undefined,
		} as unknown as DrawMeshArgs[14],
		{ resources: {} },
		new Map(children.map((child) => [child.id, child])),
		unused,
		mesh,
		7,
		unused,
		0.5,
	);
}

function createDocCaches(): DocumentCaches {
	return { meshWarpMemo: new FingerprintMemo() } as unknown as DocumentCaches;
}

/** A square cage whose corner at (100, 100) is dragged to (140, 150). */
function createMesh(childIds: string[]): MeshArtObject {
	return {
		type: "mesh",
		id: "mesh",
		opacity: 0.5,
		blendMode: "normal",
		transform: createIdentityTransform(),
		childIds,
		vertices: [
			{ x: 0, y: 0, src: { x: 0, y: 0 }, handles: {} },
			{ x: 100, y: 0, src: { x: 100, y: 0 }, handles: {} },
			{ x: 140, y: 150, src: { x: 100, y: 100 }, handles: {} },
			{ x: 0, y: 100, src: { x: 0, y: 100 }, handles: {} },
		],
		faces: [{ type: "quad", verts: [0, 1, 2, 3] }],
	};
}

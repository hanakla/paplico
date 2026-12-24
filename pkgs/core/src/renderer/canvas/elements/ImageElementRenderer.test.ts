import { describe, expect, it, vi } from "vitest";
import {
	createDefaultDocument,
	createIdentityTransform,
} from "../../../document/factory";
import type {
	EmbeddedFile,
	ExternalProvidedFile,
	ImageObject,
} from "../../../schema";
import { Rotate3DFilterHandler } from "../../filters/Rotate3DFilter/Rotate3DFilter";
import type { ImageTextures } from "../01_caches/ImageTextureStore";
import type { FilterRenderer } from "../pipeline/FilterRenderer";
import { ElementRenderer } from "./ElementRenderer";
import { ImageElementRenderer } from "./ImageElementRenderer";

describe("ImageElementRenderer", () => {
	describe("renderImage", () => {
		it("should use normal bounds blit when 3d-rotate angles are zero", () => {
			const { renderer, deps } = createRenderer();
			const image = makeImage({
				rotateX: 0,
				rotateY: 0,
				rotateZ: 0,
				perspective: 45,
			});

			renderer.renderImage(
				makePassEncoder(),
				image,
				{ "file-1": makeFile() },
				new Map(),
			);

			expect(deps.blitTextureToCanvas).toHaveBeenCalledOnce();
			expect(deps.blitQuadToCanvas).not.toHaveBeenCalled();
		});

		it("should pass quad corners in TL, TR, BR, BL order for deformed images", () => {
			const { renderer, deps } = createRenderer();
			const image = makeImage({
				rotateX: 0,
				rotateY: 45,
				rotateZ: 0,
				perspective: 45,
			});

			renderer.renderImage(
				makePassEncoder(),
				image,
				{ "file-1": makeFile() },
				new Map(),
			);

			expect(deps.blitQuadToCanvas).toHaveBeenCalledOnce();
			const corners = deps.blitQuadToCanvas.mock.calls[0][2];
			expect(corners[0].y).toBeGreaterThan(corners[3].y);
			expect(corners[1].y).toBeGreaterThan(corners[2].y);
		});

		it("should draw nothing without warning when an external resource resolves to null", () => {
			const { renderer, deps } = createRenderer();
			const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				const externalResource: ExternalProvidedFile = {
					uid: "ext-1",
					type: "external",
					name: "clip.mp4",
					providerId: "unregistered",
					data: null,
				};
				const image: ImageObject = {
					...makeImage({
						rotateX: 0,
						rotateY: 0,
						rotateZ: 0,
						perspective: 45,
					}),
					resourceUid: "ext-1",
				};

				renderer.renderImage(
					makePassEncoder(),
					image,
					{ [externalResource.uid]: externalResource },
					new Map(),
				);

				expect(deps.blitTextureToCanvas).not.toHaveBeenCalled();
				expect(deps.blitQuadToCanvas).not.toHaveBeenCalled();
				expect(warnSpy).not.toHaveBeenCalled();
			} finally {
				warnSpy.mockRestore();
			}
		});

		it("should pass clamped per-corner rounding params to blitTextureToCanvas", () => {
			const { renderer, deps } = createRenderer();
			const image: ImageObject = {
				...makeImage({
					rotateX: 0,
					rotateY: 0,
					rotateZ: 0,
					perspective: 45,
				}),
				width: 100,
				height: 60,
				cornerRadius: [20, 999, 0, 10],
				cornerSuperellipseN: [5, 2, 2, 1],
			};

			renderer.renderImage(
				makePassEncoder(),
				image,
				{ "file-1": makeFile() },
				new Map(),
			);

			expect(deps.blitTextureToCanvas).toHaveBeenCalledOnce();
			const cornerParams = deps.blitTextureToCanvas.mock.calls[0][7];
			expect(cornerParams).toBeDefined();
			expect(cornerParams.width).toBe(100);
			expect(cornerParams.height).toBe(60);
			// TR=999 clamps to min(100, 60) / 2 = 30
			expect(cornerParams.radii).toEqual([20, 30, 0, 10]);
			// n=5 -> squircle k=1.0, n=1 -> bevel k=0
			expect(cornerParams.filletK[0]).toBeCloseTo(1.0);
			expect(cornerParams.filletK[3]).toBeCloseTo(0);
		});

		it("should route rotated images with cornerRadius through blitQuadToCanvas", () => {
			const { renderer, deps } = createRenderer();
			const image: ImageObject = {
				...makeImage({
					rotateX: 0,
					rotateY: 0,
					rotateZ: 0,
					perspective: 45,
				}),
				transform: { x: 0, y: 0, rotation: Math.PI / 4, scaleX: 1, scaleY: 1 },
				cornerRadius: [16, 16, 16, 16],
			};

			renderer.renderImage(
				makePassEncoder(),
				image,
				{ "file-1": makeFile() },
				new Map(),
			);

			expect(deps.blitQuadToCanvas).toHaveBeenCalledOnce();
			expect(deps.blitTextureToCanvas).not.toHaveBeenCalled();
			const cornerParams = deps.blitQuadToCanvas.mock.calls[0][5];
			expect(cornerParams?.radii).toEqual([16, 16, 16, 16]);
		});
	});

	describe("ElementRenderer.ensureImageTextures", () => {
		it("should pre-warm external images inside defs referenced via AppearancePresetRef when elementFilter is set", async () => {
			const ensure = vi.fn(async () => null);
			const elementRenderer = Object.create(
				ElementRenderer.prototype,
			) as ElementRenderer;
			(
				elementRenderer as unknown as {
					deps: { images: Pick<ImageTextures, "ensure"> };
				}
			).deps = { images: { ensure } };

			const doc = createDefaultDocument("doc-preset-def");
			const extResource: ExternalProvidedFile = {
				uid: "ext-in-def",
				type: "external",
				name: "tile.mp4",
				providerId: "polka:video",
				data: { frame: 7 },
			};
			doc.resources = { [extResource.uid]: extResource };
			doc.objects = {
				"def-img": {
					id: "def-img",
					type: "image",
					resourceUid: "ext-in-def",
					x: 0,
					y: 0,
					width: 20,
					height: 20,
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
				},
				"selected-path": {
					id: "selected-path",
					type: "path",
					segments: [],
					opacity: 1,
					blendMode: "normal",
					transform: createIdentityTransform(),
					filters: [
						{
							type: "preset",
							uid: "ref-1",
							presetUid: "ap-pattern",
							enabled: true,
						},
					],
				},
			};
			doc.defs = {
				"pat-1": {
					id: "pat-1",
					kind: "pattern",
					name: "Pat",
					tile: { width: 20, height: 20 },
					rootElementIds: ["def-img"],
				},
			};
			doc.appearancePresets = [
				{
					uid: "ap-pattern",
					name: "Pattern Preset",
					filters: [
						{
							uid: "f-pat",
							processor: "fill",
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: "1",
								params: {
									fill: {
										type: "pattern",
										defId: "pat-1",
										scaleX: 1,
										scaleY: 1,
										rotation: 0,
										offsetX: 0,
										offsetY: 0,
									},
								},
							},
						},
					],
				},
			];

			await elementRenderer.ensureImageTextures(
				doc,
				new Set(["selected-path"]),
			);

			expect(ensure).toHaveBeenCalledWith(extResource, "def-img");
		});
	});
});

function createRenderer(): {
	renderer: ImageElementRenderer;
	deps: ReturnType<typeof createDeps>;
} {
	const deps = createDeps();
	return {
		renderer: new ImageElementRenderer(deps),
		deps,
	};
}

function createDeps() {
	const texture = {} as GPUTexture;
	const images: ImageTextures = {
		get: (file) => (file.uid === "file-1" ? texture : null),
		request: () => {},
		stateOf: (file) => (file.uid === "file-1" ? "whole" : "none"),
		continueLastFrame: () => {},
		ensure: async () => null,
	};

	return {
		strokePipeline: {} as GPURenderPipeline,
		dummyGradientBindGroup: {} as GPUBindGroup,
		getMaskBindGroup: vi.fn(() => ({}) as GPUBindGroup),
		images,
		blitTextureToCanvas: vi.fn(),
		blitQuadToCanvas: vi.fn(),
		blitMeshToCanvas: vi.fn(),
		filterRenderer: {
			getHandler: vi.fn((processor: string) =>
				processor === "3d-rotate" ? new Rotate3DFilterHandler() : undefined,
			),
		} as unknown as FilterRenderer,
		getBindGroup: vi.fn(() => ({}) as GPUBindGroup),
		getTransformsBindGroup: vi.fn(() => ({}) as GPUBindGroup),
		getParentGroupMap: vi.fn(() => new Map<string, string>()),
	};
}

function makePassEncoder(): GPURenderPassEncoder {
	return {
		setPipeline: vi.fn(),
		setBindGroup: vi.fn(),
	} as unknown as GPURenderPassEncoder;
}

function makeImage(params: {
	rotateX: number;
	rotateY: number;
	rotateZ: number;
	perspective: number;
}): ImageObject {
	return {
		id: "image-1",
		type: "image",
		resourceUid: "file-1",
		x: 0,
		y: 0,
		width: 100,
		height: 80,
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
		filters: [
			{
				uid: "rotate-3d",
				processor: "3d-rotate",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params,
				},
			},
		],
	};
}

function makeFile(): EmbeddedFile {
	return {
		uid: "file-1",
		type: "file",
		name: "image.png",
		mimeType: "image/png",
		hash: "hash",
		bin: new Uint8Array(),
	};
}

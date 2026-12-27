import {
	createBorrowedTextureRef,
	createFrameTextureRef,
	createRenderSurface,
	type RenderSurface,
	releaseRenderSurface,
} from "./RenderSurface";

describe("RenderSurface ownership", () => {
	it("releases a frame-owned texture exactly once", () => {
		const released: GPUTexture[] = [];
		const texture = {} as GPUTexture;
		const owned = surface(
			createFrameTextureRef(texture, (texture) => released.push(texture)),
		);

		releaseRenderSurface(owned);
		releaseRenderSurface(owned);

		expect(released).toEqual([texture]);
	});
});

describe("RenderSurface metadata", () => {
	it("creates a surface with explicit color semantics", () => {
		const result = createRenderSurface(
			createBorrowedTextureRef({} as GPUTexture, "external"),
			placement(),
			{
				role: "color",
				alphaMode: "premultiplied",
				opacityState: "intrinsic",
			},
		);

		expect(result).toMatchObject({
			role: "color",
			alphaMode: "premultiplied",
			opacityState: "intrinsic",
		});
	});
});

function surface(texture: RenderSurface["texture"]): RenderSurface {
	return createRenderSurface(texture, placement(), {
		role: "color",
		alphaMode: "premultiplied",
		opacityState: "intrinsic",
	});
}

function placement(): RenderSurface["placement"] {
	return {
		kind: "world-aabb",
		bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 },
		uvRect: { minU: 0, minV: 0, maxU: 1, maxV: 1 },
	};
}

import { MAX_KEPT_FILTER_TEXTURE_BYTES } from "../00_gpu/gpuCacheBudget";
import {
	createFilterTextures,
	getFilterTexture,
	keepFilterTexture,
	pruneFilterTextures,
	settleFilterTextures,
} from "./filterTextures";

describe("filterTextures", () => {
	it("should destroy the results of a deleted element once, after the submit", () => {
		const textures = createFilterTextures();
		const destroy = vi.fn();
		keepFilterTexture(
			textures,
			"path-1::filter:a",
			"hash",
			{ value: null, bytes: 1, destroy },
			true,
		);

		pruneFilterTextures(textures, {});
		expect(destroy).not.toHaveBeenCalled();
		settleFilterTextures(textures);
		settleFilterTextures(textures);

		expect(destroy).toHaveBeenCalledTimes(1);
	});

	it("should drop what the last render did not ask for once the bytes pass the budget", () => {
		const textures = createFilterTextures();
		const destroyed: string[] = [];
		const keep = (key: string) =>
			keepFilterTexture(
				textures,
				key,
				"hash",
				{
					value: null,
					bytes: MAX_KEPT_FILTER_TEXTURE_BYTES * 0.6,
					destroy: () => destroyed.push(key),
				},
				true,
			);

		keep("old");
		settleFilterTextures(textures);
		keep("new");
		settleFilterTextures(textures);

		expect(destroyed).toEqual(["old"]);
		expect(getFilterTexture(textures, "new")).toBeDefined();
	});
});

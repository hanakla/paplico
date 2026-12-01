import { describe, expect, it, vi } from "vitest";
import { RenderOutputTarget } from "./RenderOutputTarget";

const MAX_PIXEL_SIZE = 8192;

describe("RenderOutputTarget", () => {
	it("should show the region across the whole canvas", () => {
		const output = createOutput({
			region: { x: 1280, y: -320, width: 2560, height: 640 },
			width: 1280,
			height: 320,
		});
		const target = output.target;

		expect(target.getViewport()).toEqual({
			x: 1280,
			y: -320,
			zoom: 0.5,
			rotation: 0,
		});
		expect(target.canvas.width).toBe(1280);
	});

	it("should follow a new region at the same pixel size", () => {
		const output = createOutput({
			region: { x: 0, y: 0, width: 100, height: 50 },
			width: 200,
			height: 100,
		});

		output.setViewport({ region: { x: 500, y: 10, width: 50, height: 25 } });

		expect(output.target.getViewport()).toEqual({
			x: 500,
			y: 10,
			zoom: 4,
			rotation: 0,
		});
	});

	it("should keep the region when the pixel size changes", () => {
		const output = createOutput({
			region: { x: 0, y: 0, width: 100, height: 50 },
			width: 200,
			height: 100,
		});
		const target = output.target;
		const sizeChanged = vi.fn();
		target.on("sizeChanged", sizeChanged);

		output.setViewport({ width: 400, height: 200 });

		expect(target.getViewport().zoom).toBe(4);
		expect(target.canvas.width).toBe(400);
		expect(sizeChanged).toHaveBeenCalledOnce();
	});

	it("should change the aspect ratio when the region and size change together", () => {
		const output = createOutput({
			region: { x: 0, y: 0, width: 100, height: 50 },
			width: 100,
			height: 50,
		});
		const target = output.target;

		output.setViewport({
			region: { x: 0, y: -50, width: 100, height: 150 },
			height: 150,
		});

		expect(target.canvas.height).toBe(150);
		expect(target.getViewport()).toEqual({
			x: 0,
			y: -50,
			zoom: 1,
			rotation: 0,
		});
	});

	it("should take a region in millimeters at its rounded pixel size", () => {
		// A4 at 300 dpi, the size an export of the same artboard comes out at.
		const a4 = { x: 0, y: 0, width: 595.2756, height: 841.8898 };

		const output = createOutput({ region: a4, width: 2480, height: 3508 });

		// Both sides of the region come out at the size asked for.
		const { zoom } = output.target.getViewport();
		expect(Math.round(a4.width * zoom)).toBe(2480);
		expect(Math.round(a4.height * zoom)).toBe(3508);
	});

	it.each([
		["beyond the GPU limit", MAX_PIXEL_SIZE * 2, 100],
		["in fractional pixels", 100.5, 50],
		["of zero pixels", 0, 50],
		["of another aspect ratio", 100, 100],
	])("should refuse a size %s and leave the canvas as it was", (_label, width, height) => {
		const output = createOutput({
			region: { x: 0, y: 0, width: 100, height: 50 },
			width: 100,
			height: 50,
		});

		expect(() => output.setViewport({ width, height })).toThrow(RangeError);
		expect(output.target.canvas.width).toBe(100);
	});

	it.each([
		[
			"a center that is not finite",
			{ x: Number.NaN, y: 0, width: 100, height: 50 },
		],
		[
			"a size that is not finite",
			{ x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 50 },
		],
	])("should refuse a region with %s", (_label, region) => {
		const output = createOutput({
			region: { x: 0, y: 0, width: 100, height: 50 },
			width: 100,
			height: 50,
		});

		expect(() => output.setViewport({ region })).toThrow(RangeError);
		expect(output.target.getViewport().x).toBe(0);
	});

	it("should leave a canvas untouched when its first size is refused", () => {
		const canvas = document.createElement("canvas");

		expect(
			() =>
				new RenderOutputTarget(
					canvas,
					{
						region: { x: 0, y: 0, width: 100, height: 50 },
						width: 100,
						height: 100,
						backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
						includeDrafts: false,
					},
					MAX_PIXEL_SIZE,
				),
		).toThrow(RangeError);
		expect(canvas.width).toBe(300);
	});

	it("should refuse a translucent background", () => {
		expect(() =>
			createOutput({
				region: { x: 0, y: 0, width: 100, height: 50 },
				width: 100,
				height: 50,
				backgroundColor: { r: 1, g: 1, b: 1, a: 0.5 },
			}),
		).toThrow(RangeError);
	});

	it("should keep drafts out of its frames unless they are asked for", () => {
		const region = { x: 0, y: 0, width: 100, height: 50 };
		const withoutDrafts = createOutput({ region, width: 100, height: 50 });
		const withDrafts = createOutput({
			region,
			width: 100,
			height: 50,
			includeDrafts: true,
		});

		expect(withoutDrafts.frameOptions.excludeDrafts).toBe(true);
		expect(withDrafts.frameOptions.excludeDrafts).toBe(false);
	});
});

function createOutput(options: {
	region: { x: number; y: number; width: number; height: number };
	width: number;
	height: number;
	backgroundColor?: { r: number; g: number; b: number; a: number };
	includeDrafts?: boolean;
}) {
	return new RenderOutputTarget(
		document.createElement("canvas"),
		{
			backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
			includeDrafts: false,
			...options,
		},
		MAX_PIXEL_SIZE,
	);
}

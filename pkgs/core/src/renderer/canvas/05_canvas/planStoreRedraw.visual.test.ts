import { describe, expect, it, vi } from "vitest";
import type { AnyArtObject, Path } from "../../../schema";
import {
	BLUE,
	blur,
	createImageFile,
	documentOf,
	filter,
	GREEN,
	isColor,
	mixingStroke,
	ORIGIN,
	openView,
	type Pixels,
	RED,
	type RGB,
	rect,
	stroke,
	textElement,
	WHITE,
} from "../../../testUtils/canvasView";
import { mockCompoundPath, mockGroup } from "../../../testUtils/mockElements";
import { solidFillAppearance } from "../../../testUtils/svgFixtures";
import type { FrameRequest } from "../../types";

const PROBE = { x: 500, y: 300 };

describe("planStoreRedraw", () => {
	it("should redraw all of a filter that turns a long shape", async () => {
		const view = await openView();
		const createDocument = (color: RGB) => {
			const shape = rect("shape", ORIGIN, 500, 40, color);
			shape.filters = [
				...(shape.filters ?? []),
				filter("hk:radial-rot-dir", {
					radialRate: 0,
					rotateAngle: 90,
					strength: 100,
					relativePos: 0,
					directionX: 0,
					directionY: 0,
					centerX: 0.5,
					centerY: 0.5,
					quality: 16,
				}),
			];
			return documentOf([shape]);
		};
		await view.settle(createDocument(RED));

		const pixels = await view.draw(createDocument(BLUE), ["shape"]);

		expect(pixels.count(([r, , b]) => r > b + 20)).toBe(0);
		expect(pixels.count(([r, , b]) => b > r + 20)).toBeGreaterThan(10_000);
	});

	it("should redraw the stroke of a clip path past the clipped content", async () => {
		const view = await openView();
		const createDocument = (color: RGB) => {
			const clip = rect("clip", ORIGIN, 200, 200, WHITE);
			clip.filters = [stroke(color, 10, "center")];
			return documentOf(
				[{ ...mockGroup("group", ["child", "clip"]), clipPathId: "clip" }],
				[rect("child", ORIGIN, 60, 60, GREEN), clip],
			);
		};
		await view.draw(createDocument(RED));

		const pixels = await view.draw(createDocument(BLUE), ["clip"]);

		expect(pixels.count(isColor(RED))).toBe(0);
		expect(pixels.count(isColor(BLUE))).toBeGreaterThan(7_000);
	});

	it("should show an image that arrived in the frame of an edit", async () => {
		const view = await openView();
		const createDocument = (x: number) => {
			const document = documentOf([
				{
					...rect("image", { x: -200, y: 0 }, 0, 0, RED),
					type: "image",
					resourceUid: "file",
					x: -200,
					y: 0,
					width: 100,
					height: 100,
					transform: rect("t", ORIGIN, 1, 1, RED).transform,
				} as unknown as AnyArtObject,
				rect("b", { x, y: 0 }, 50, 50, GREEN),
			]);
			document.resources = { file: createImageFile() };
			return document;
		};
		const requested = vi.fn();
		view.renderer.callbacks.onRequestRender = requested;
		view.renderer.callbacks.onRequestPartialRender = requested;
		await view.draw(createDocument(100), []);
		await vi.waitFor(() => expect(requested).toHaveBeenCalled());
		requested.mockClear();

		let pixels = await view.draw(createDocument(150), ["b"]);
		for (let i = 0; i < 5 && requested.mock.calls.length > 0; i++) {
			requested.mockClear();
			pixels = await view.draw(createDocument(150), [], {
				strategy: "overlayOnly",
			});
		}

		expect(pixels.count(isColor(RED))).toBe(10_000);
	});

	it("should update a filtered text when the text that flows into it changes", async () => {
		const view = await openView();
		const createDocument = (content: string) => {
			const layout = {
				boxWidth: 110,
				boxHeight: 50,
				wordWrap: true,
				overflow: "hidden" as const,
			};
			const head = textElement("head", content);
			Object.assign(head.layout, layout);
			head.x = -200;
			head.flow = { nextTextElementId: "tail" };
			const tail = textElement("tail", "");
			Object.assign(tail.layout, layout, { boxHeight: 200 });
			tail.x = 50;
			tail.filters = [solidFillAppearance(...RED), blur(1)];
			return documentOf([head, tail]);
		};
		const countTail = (pixels: Pixels) => pixels.count(([, g]) => g < 200, 440);
		const before = countTail(await view.settle(createDocument("■■■■■")));

		const after = countTail(
			await view.settle(createDocument("■■■■■■■■■"), ["head"]),
		);

		expect(before).toBeGreaterThan(0);
		expect(after).toBeGreaterThan(before + 500);
	});

	it("should redraw only the region of a preview that moves", async () => {
		const view = await openView();
		const document = documentOf([rect("a", { x: -200, y: 0 }, 50, 50, GREEN)]);
		const preview = (x: number): Partial<FrameRequest> => ({
			strategy: "overlayOnly",
			transientElements: new Map([
				[
					"preview",
					{
						layerId: "layer",
						element: rect("preview", { x, y: 0 }, 50, 50, RED),
					},
				],
			]),
		});
		await view.draw(document, []);
		await view.draw(document, [], preview(100));
		const passLabels = view.recordPassLabels();

		const pixels = await view.draw(document, [], preview(140));

		expect(passLabels).toContain("Scene RenderPass (partial)");
		expect(passLabels).not.toContain("Scene RenderPass");
		expect(pixels.count(isColor(RED))).toBe(2_500);
		expect(pixels.count(isColor(GREEN))).toBe(2_500);
	});

	it("should keep a text in a union while its new layout loads", async () => {
		const view = await openView();
		const createDocument = (y: number) => {
			const text = textElement("text", "■■");
			text.y = y;
			const union = filter("path-union", { operation: "union" });
			return documentOf(
				[{ ...mockGroup("group", ["text"]), filters: [union] }],
				[text],
			);
		};
		const countDrawn = (pixels: Pixels) => pixels.count(([, g]) => g < 128);
		const before = countDrawn(await view.settle(createDocument(0), []));
		view.renderer.invalidateTextCache("text");

		const after = countDrawn(await view.draw(createDocument(50), ["text"]));

		expect(before).toBeGreaterThan(0);
		expect(after).toBe(before);
	});

	it("should mix a stroke again after a part of it was erased", async () => {
		const view = await openView();
		const field = rect("field", ORIGIN, 600, 200, GREEN);
		const createDocument = (strokeErasure?: Path["strokeErasure"]) =>
			documentOf([field, { ...mixingStroke("stroke", 500, 1), strokeErasure }]);
		const isBrushColor = isColor(RED);
		const before = (await view.settle(createDocument(), [])).count(
			isBrushColor,
		);

		const erased = await view.settle(
			createDocument([
				{ t: 0, side1: 0.3, side2: 0.3 },
				{ t: 1, side1: 0.3, side2: 0.3 },
			]),
			["stroke"],
		);

		expect(before).toBeGreaterThan(0);
		expect(erased.count(isBrushColor)).toBeLessThan(before);
	});
});

/**
 * An element grows from 100 to 300 wide between two frames. PROBE is outside
 * the old shape and inside the new one.
 */
describe("bounds of an element changed between frames", () => {
	it("should apply a backdrop gradient map over the grown area", async () => {
		const { grown } = await drawGrowth(RED, (size) => ({
			changedId: "pane",
			drawn: [gradientMapPane(size)],
		}));

		expect(grown).not.toEqual([255, 0, 0]);
	});

	it("should apply a backdrop gradient map over the grown area inside a group", async () => {
		const { grown } = await drawGrowth(RED, (size) => ({
			changedId: "pane",
			drawn: [mockGroup("group", ["pane"])],
			referenced: [gradientMapPane(size)],
		}));

		expect(grown).not.toEqual([255, 0, 0]);
	});

	it("should draw a blurred shape over the grown area", async () => {
		const { initial, grown } = await drawGrowth(WHITE, (size) => {
			const shape = rect("shape", ORIGIN, size, size, RED);
			shape.filters = [...(shape.filters ?? []), blur(4)];
			return { changedId: shape.id, drawn: [shape] };
		});

		expect(initial).toEqual([255, 255, 255]);
		expect(grown).toEqual([255, 0, 0]);
	});

	it("should fill a group over the grown source of its compound path", async () => {
		const { initial, grown } = await drawGrowth(WHITE, (size) => {
			const group = mockGroup("group", ["compound"]);
			group.filters = [solidFillAppearance(...RED)];
			const source = rect("source", ORIGIN, size, size, RED);
			source.filters = [];
			return {
				changedId: source.id,
				drawn: [group],
				referenced: [mockCompoundPath("compound", [source.id]), source],
			};
		});

		expect(initial).toEqual([255, 255, 255]);
		expect(grown).toEqual([255, 0, 0]);
	});
});

// Helpers

/** The color at PROBE before and after the element grew. */
async function drawGrowth(
	background: RGB,
	build: (size: number) => {
		changedId: string;
		drawn: AnyArtObject[];
		referenced?: AnyArtObject[];
	},
): Promise<{ initial: RGB; grown: RGB }> {
	const view = await openView();
	const createDocument = ({ drawn, referenced }: ReturnType<typeof build>) =>
		documentOf(
			[rect("background", ORIGIN, 800, 600, background), ...drawn],
			referenced,
		);

	const initial = await view.draw(createDocument(build(100)), []);
	const scene = build(300);
	const grown = await view.draw(createDocument(scene), [scene.changedId]);
	return {
		initial: initial.at(PROBE.x, PROBE.y),
		grown: grown.at(PROBE.x, PROBE.y),
	};
}

function gradientMapPane(size: number): Path {
	const pane = rect("pane", ORIGIN, size, size, WHITE);
	const map = filter("hk:gradient-map", {
		preset: "duotone",
		colorStops: "",
		strength: 1,
	});
	pane.filters = [{ ...map, applyToBackdrop: true }];
	return pane;
}

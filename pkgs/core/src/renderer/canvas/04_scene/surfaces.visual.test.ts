import { describe, expect, it } from "vitest";
import {
	createDefaultDocument,
	createDefaultLayer,
	createDefaultTransform,
} from "../../../document/factory";
import type { AnyArtObject, Document, Group, Path } from "../../../schema";
import { flatLayerList } from "../../../testUtils/mockElements";
import {
	createTestRenderer,
	getTestCanvas,
} from "../../../testUtils/visualRegression";

/** On a tile-based GPU a pass without a draw still loads and stores its target. */
describe("surfaces", () => {
	it("should draw in every pass when groups begin with a group that needs its own surface", async () => {
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("no GPU device");
		const passes = trackDraws(device);

		renderer.render(
			getTestCanvas(renderer),
			{
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				document: createNestedDocument(),
				strategy: "full",
				changedElements: { upserted: new Set(), deleted: new Set() },
			},
			{},
		);
		await device.queue.onSubmittedWorkDone();

		const offscreen = passes.filter(({ label }) =>
			label?.startsWith("Offscreen"),
		);
		expect(offscreen.length).toBeGreaterThan(0);
		expect(offscreen.filter(({ draws }) => draws === 0)).toEqual([]);
	}, 60_000);
});

// Helpers

function trackDraws(device: GPUDevice): { label?: string; draws: number }[] {
	const passes: { label?: string; draws: number }[] = [];
	const createEncoder = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = (descriptor) => {
		const encoder = createEncoder(descriptor);
		const beginRenderPass = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = (options) => {
			const pass = beginRenderPass(options);
			const record = { label: options.label, draws: 0 };
			passes.push(record);
			const draw = pass.draw.bind(pass);
			const drawIndexed = pass.drawIndexed.bind(pass);
			pass.draw = (...args) => {
				record.draws++;
				draw(...args);
			};
			pass.drawIndexed = (...args) => {
				record.draws++;
				drawIndexed(...args);
			};
			return pass;
		};
		return encoder;
	};
	return passes;
}

/** Three translucent groups inside each other, around two overlapping squares. */
function createNestedDocument(): Document {
	const document = createDefaultDocument("nested-surfaces");
	const layer = createDefaultLayer("layer-1", "Layer");
	const elements: AnyArtObject[] = [
		square("back", -80),
		square("front", 0),
		group("inner", ["back", "front"]),
		group("middle", ["inner"]),
		group("outer", ["middle"]),
	];
	for (const element of elements) document.objects[element.id] = element;
	layer.elementIds.push("outer");
	Object.assign(document, flatLayerList([layer]));
	return document;
}

function group(id: string, childIds: string[]): Group {
	return {
		id,
		type: "group",
		opacity: 0.5,
		blendMode: "multiply",
		transform: createDefaultTransform(),
		childIds,
		filters: [],
	};
}

function square(id: string, x: number): Path {
	const corners = [
		{ x, y: 0 },
		{ x: x + 160, y: 0 },
		{ x: x + 160, y: 160 },
		{ x, y: 160 },
	];
	const zero = { x: 0, y: 0 };
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: createDefaultTransform(),
		segments: corners.map((corner, index) => ({
			start: index === 0 ? corner : undefined,
			cp1: zero,
			cp2: zero,
			end: corners[(index + 1) % corners.length],
			startPressure: 1,
			endPressure: 1,
			startTiltX: 0,
			startTiltY: 0,
			endTiltX: 0,
			endTiltY: 0,
			startDeltaTime: 0,
			endDeltaTime: 0,
			isMoved: index === 0,
			isClosed: index === corners.length - 1,
		})),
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
							color: { type: "rgb", r: 0.8, g: 0.3, b: 0.2, a: 1 },
						},
					},
				},
			},
		],
	};
}

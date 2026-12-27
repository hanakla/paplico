import { describe, expect, it } from "vitest";
import type { AnyArtObject, DefEntry, Document } from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
} from "../../../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../../../testUtils/svgFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
	getTestCanvas,
} from "../../../testUtils/visualRegression";

describe("runBakes", () => {
	it("should make every picture before the scene pass, which then draws in one go", async () => {
		const blurred = Array.from({ length: 6 }, (_, i) =>
			rectPath(`blurred-${i}`, { x: i * 60 - 150, y: 100 }, 40, 40, [
				solidFillAppearance(1, 0, 0),
				{
					uid: `blur-${i}`,
					processor: "blur",
					opacity: 1,
					blendMode: "normal",
					paramData: { version: "1", params: { radius: 4 } },
				},
			]),
		);

		const loadOps = await listPassLoadOps(
			documentOf([...blurred, ...translucentGroups(4, 300)]),
			400,
			400,
		);

		expect(loadOps).not.toContain("load");
	});

	it("should postpone the pictures that would hold too much memory while they wait", async () => {
		const count = 8;

		const loadOps = await listPassLoadOps(
			documentOf(translucentGroups(count, 2400)),
			2400,
			1400,
		);

		const stops = loadOps.filter((loadOp) => loadOp === "load").length;
		expect(stops).toBeGreaterThan(0);
		expect(stops).toBeLessThan(count);
	}, 30_000);

	it("should draw the filtered child of a group that is edited from inside", async () => {
		const child = rectPath("child", { x: 0, y: 0 }, 200, 200, [
			solidFillAppearance(1, 0, 0),
			{
				uid: "blur",
				processor: "blur",
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params: { radius: 4 } },
			},
		]);
		const { renderer, canvas } = await createTestRenderer();
		const device = renderer.getDevice();
		const context = canvas.canvas.getContext("webgpu");
		if (!device || !context) throw new Error("Expected a canvas to draw on");

		renderer.render(
			getTestCanvas(renderer),
			{
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				document: documentOf([child, mockGroup("group", ["child"])]),
				strategy: "full",
				editingScopeStack: [{ kind: "element", id: "group" }],
			},
			null,
		);

		const pixels = await captureTexturePixels(
			device,
			context.getCurrentTexture(),
			800,
			600,
		);
		const center = (300 * 800 + 400) * 4;
		// The canvas is in BGRA.
		expect([...pixels.slice(center, center + 3)]).toEqual([0, 0, 255]);
	});

	it("should paint glass with a pattern from the first render on", async () => {
		const glass = rectPath("glass", { x: 0, y: 0 }, 120, 120, [
			solidFillAppearance(1, 1, 1),
			{
				uid: "extrude",
				processor: "extrude3d",
				opacity: 1,
				blendMode: "normal",
				paramData: {
					version: "1",
					params: {
						depth: 20,
						rotationDeg: [20, 30, 0],
						perspective: 0,
						material: {
							shading: "flat",
							lightDir: [-0.5, 0.7, 1],
							refraction: 1.3,
							pattern: {
								type: "pattern",
								defId: "tile",
								scaleX: 1,
								scaleY: 1,
								rotation: 0,
								offsetX: 0,
								offsetY: 0,
							},
						},
					},
				},
			},
		]);
		const cell = rectPath("cell", { x: 0, y: 0 }, 10, 20, [
			solidFillAppearance(1, 0, 0),
		]);
		const document: Document = {
			...mockDocument([glass, cell], [mockLayer("layer", ["glass"])]),
			defs: {
				tile: {
					id: "tile",
					kind: "pattern",
					rootElementIds: ["cell"],
					tile: { width: 20, height: 20 },
				} as DefEntry,
			},
		};
		const { renderer } = await createTestRenderer();
		const device = renderer.getDevice();
		if (!device) throw new Error("Expected an initialized device");
		const pictures: Uint8Array[] = [];
		for (let i = 0; i < 2; i++) {
			const texture = await renderer.renderViewportToTexture(
				{ x: 0, y: 0, zoom: 1, rotation: 0 },
				document,
				200,
				200,
				undefined,
				{ upserted: new Set(), deleted: new Set() },
				undefined,
				getTestCanvas(renderer),
				false,
			);
			if (!texture) throw new Error("Expected a texture");
			pictures.push(await captureTexturePixels(device, texture, 200, 200));
			texture.destroy();
		}

		const [first, second] = pictures;
		expect(first.some((value, i) => i % 4 === 1 && value < 128)).toBe(true);
		expect(Buffer.compare(first, second)).toBe(0);
	});
});

/** Load operation of every pass of one render. A pass that was stopped loads
 *  its target when it goes on. */
async function listPassLoadOps(
	document: Document,
	width: number,
	height: number,
): Promise<GPULoadOp[]> {
	const { renderer } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Expected an initialized device");
	const loadOps: GPULoadOp[] = [];
	const createEncoder = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = (descriptor) => {
		const encoder = createEncoder(descriptor);
		const beginRenderPass = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = (pass) => {
			for (const attachment of pass.colorAttachments) {
				if (attachment) loadOps.push(attachment.loadOp);
			}
			return beginRenderPass(pass);
		};
		return encoder;
	};
	const texture = await renderer.renderViewportToTexture(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		document,
		width,
		height,
		undefined,
		undefined,
		undefined,
		getTestCanvas(renderer),
		false,
	);
	texture?.destroy();
	return loadOps;
}

function translucentGroups(count: number, size: number): AnyArtObject[] {
	return Array.from({ length: count }, (_, i) => {
		const children = [0, 10].map((offset) =>
			rectPath(`child-${i}-${offset}`, { x: offset, y: 0 }, size, size, [
				solidFillAppearance(0, i / count, 1),
			]),
		);
		return [
			...children,
			{
				...mockGroup(
					`group-${i}`,
					children.map(({ id }) => id),
				),
				opacity: 0.5,
			},
		];
	}).flat();
}

/** A document whose layer shows every element that no group holds. */
function documentOf(elements: AnyArtObject[]): Document {
	const held = new Set(
		elements.flatMap((element) =>
			element.type === "group" ? element.childIds : [],
		),
	);
	return mockDocument(elements, [
		mockLayer(
			"layer",
			elements.map(({ id }) => id).filter((id) => !held.has(id)),
		),
	]);
}

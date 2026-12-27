import { describe, expect, it } from "vitest";
import {
	createDefaultDocument,
	createStrokeBrushSettings,
} from "../../../document/factory";
import {
	type AnyArtObject,
	type AppearancePreset,
	type BlendMode,
	type Document,
	type Filter,
	type FilterEntry,
	type Group,
	generateUid,
	type Path,
	type RepeatObject,
} from "../../../schema";
import {
	BLUE,
	documentOf,
	GREEN,
	isColor,
	ORIGIN,
	openView,
	RED,
	type RGB,
	rect,
	stroke,
	textElement,
} from "../../../testUtils/canvasView";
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
	type TestRenderer,
} from "../../../testUtils/visualRegression";
import type { ChangedElements, FrameRequest } from "../../types";

const SIZE = 400;
const RED_FILL = solidFillAppearance(1, 0, 0);
const PRESET_REF: FilterEntry = { uid: "ref", type: "preset", presetUid: "p" };

describe("planScene", () => {
	describe("appearance presets", () => {
		it("should draw an element with the filters of its preset", async () => {
			const { renderer } = await createTestRenderer();
			const document = createDocument(
				[square("a", 100, [PRESET_REF])],
				["a"],
				[preset([RED_FILL])],
			);

			expect(await drawnBox(renderer, document)).toMatchObject({
				width: 100,
				height: 100,
				center: [255, 0, 0],
			});
		});

		it("should draw the element again when its preset changes", async () => {
			const { renderer } = await createTestRenderer();
			const before = createDocument(
				[square("a", 100, [PRESET_REF])],
				["a"],
				[preset([RED_FILL])],
			);
			await drawnBox(renderer, before);
			const after = {
				...before,
				appearancePresets: [preset([solidFillAppearance(0, 0, 1), offset(10)])],
			};

			expect(await drawnBox(renderer, after)).toMatchObject({
				width: 120,
				height: 120,
				center: [0, 0, 255],
			});
		});

		it("should draw a preview with the filters of its preset", async () => {
			const { renderer } = await createTestRenderer();
			const document = createDocument([], [], [preset([RED_FILL])]);
			const element = square("preview", 100, [PRESET_REF]);

			const box = await drawnBox(
				renderer,
				document,
				new Map([[element.id, { element, layerId: "l", topLevel: true }]]),
			);

			expect(box).toMatchObject({ width: 100, center: [255, 0, 0] });
		});
	});

	describe("geometry filters of a group", () => {
		it.each([
			1, 0.99,
		])("should reach a child once through a group with the opacity %s", async (opacity) => {
			const { renderer } = await createTestRenderer();
			const document = createDocument(
				[
					square("a", 100),
					{ ...mockGroup("inner", ["a"]), opacity },
					withFilters(mockGroup("outer", ["inner"]), [offset(-10)]),
				],
				["outer"],
			);

			expect(await drawnBox(renderer, document)).toMatchObject({
				width: 80,
				height: 80,
			});
		});

		it.each([
			1, 0.99,
		])("should not reach a child with the opacity %s while the group is edited", async (opacity) => {
			const document = createDocument(
				[
					{ ...square("a", 100), opacity, blendMode: "multiply" },
					withFilters(mockGroup("edited", ["a"]), [offset(-10)]),
				],
				["edited"],
			);
			const { renderer, texture } = await drawEdited(document);

			expect(await measureDrawnBox(renderer, texture)).toMatchObject({
				width: 100,
				height: 100,
			});
		});
	});

	describe("a group that is edited inside another container", () => {
		it("should not filter the children of a group that a repeat copies", async () => {
			const { id, opacity, blendMode, transform } = square("repeat", 1);
			const repeat: RepeatObject = {
				id,
				opacity,
				blendMode,
				transform,
				type: "repeat",
				sourceIds: ["edited"],
				mode: "grid",
				grid: { width: 0, height: 0, spacingX: 10, spacingY: 10 },
				radial: {
					count: 1,
					radius: 0,
					startAngle: 0,
					sweep: Math.PI * 2,
					rotateInstances: true,
				},
				mirror: { axisAngle: Math.PI / 2, offset: 20 },
			};
			const document = createDocument(
				[
					square("a", 100),
					withFilters(mockGroup("edited", ["a"]), [offset(-10)]),
					repeat,
				],
				["repeat"],
			);

			const { renderer, texture } = await drawEdited(document);

			expect(await measureDrawnBox(renderer, texture)).toMatchObject({
				width: 100,
				height: 100,
			});
		});

		it("should draw the stroke of a clip path as in any other group when a knockout group is around", async () => {
			const drawInside = async (compositionMode: Group["compositionMode"]) => {
				const { renderer, texture } = await drawEdited(
					createDocument(
						[
							square("a", 200),
							{ ...square("clip", 100), filters: [blueStroke(20)] },
							{
								...mockGroup("edited", ["a", "clip"]),
								clipPathId: "clip",
								opacity: 0.5,
							},
							{ ...mockGroup("around", ["edited"]), compositionMode },
						],
						["around"],
					),
				);
				return readPixels(renderer, texture);
			};

			expect(await drawInside("knockout")).toEqual(await drawInside("normal"));
		});
	});

	it.each([
		1, 0.99,
	])("should blend the paint that a union with the opacity %s takes from a child", async (opacity) => {
		const { renderer } = await createTestRenderer();
		const union: Filter = createFilter("path-union", { operation: "union" });
		const document = createDocument(
			[
				square("green", 300, [solidFillAppearance(0, 1, 0)]),
				square("a", 100, [{ ...RED_FILL, blendMode: "multiply" }]),
				withFilters({ ...mockGroup("union", ["a"]), opacity }, [union]),
			],
			["green", "union"],
		);

		const { center } = await drawnBox(renderer, document);

		// Red multiplied with green is black.
		expect(Math.max(...center)).toBeLessThan(8);
	});

	it("should draw a union that is all an isolated group holds", async () => {
		const { renderer } = await createTestRenderer();
		const union = createFilter("path-union", { operation: "union" });
		const document = createDocument(
			[
				square("a", 100),
				withFilters(mockGroup("union", ["a"]), [union]),
				{ ...mockGroup("around", ["union"]), isolated: true, opacity: 0.99 },
			],
			["around"],
		);

		expect(await drawnBox(renderer, document)).toMatchObject({
			width: 100,
			height: 100,
		});
	});
});

describe("texts on a path", () => {
	it("should draw the path of two texts beneath the lower one, whatever the upper one is drawn from", async () => {
		const view = await openView();
		const [lower, upper] = ["lower", "upper"].map((id) => {
			const text = textElement(id, "■■■■■■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			return text;
		});
		const axis = rect("axis", ORIGIN, 200, 100, BLUE);
		const faintGroup = { ...mockGroup("group", ["upper"]), opacity: 0.001 };

		const pixels = await view.settle(
			documentOf([lower, faintGroup], [upper, axis]),
		);

		const lowerAlone = await view.settle(documentOf([lower], [axis]));
		const rows = pixels.rowsOf(isColor(BLUE));
		expect(rows.length).toBeGreaterThan(0);
		expect(rows).toEqual(lowerAlone.rowsOf(isColor(BLUE)));
	});

	it("should draw the path of a text beneath all of its appearances", async () => {
		const view = await openView();
		const createDocument = (blendMode: BlendMode) => {
			const text = textElement("text", "■■■■■■");
			text.axisBinding = { mode: "inShape", pathObjectId: "axis" };
			text.filters = [
				solidFillAppearance(...RED),
				{ ...stroke(GREEN, 2, "center"), blendMode },
			];
			return documentOf([text], [rect("axis", ORIGIN, 200, 100, BLUE)]);
		};

		const blended = await view.settle(createDocument("screen"));

		const plain = await view.settle(createDocument("normal"));
		const isRed = ([r, g, b]: RGB) => r > 200 && g < 60 && b < 60;
		expect(plain.count(isRed)).toBeGreaterThan(100);
		expect(blended.count(isRed)).toBeGreaterThan(plain.count(isRed) * 0.8);
	});
});

// Helpers

function createFilter(processor: string, params: object): Filter {
	return {
		uid: `filter-${processor}`,
		processor,
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: { version: "1", params },
	} as Filter;
}

function offset(distance: number): Filter {
	return createFilter("path-offset", {
		offset: distance,
		joinType: "miter",
		miterLimit: 4,
		openPathCap: "none",
	});
}

function blueStroke(width: number): Filter {
	return createFilter("stroke", {
		strokeColor: {
			type: "solid",
			color: { type: "rgb", r: 0, g: 0, b: 1, a: 1 },
		},
		brushSettings: createStrokeBrushSettings(width),
	});
}

function preset(filters: Filter[]): AppearancePreset {
	return { uid: "p", name: "Preset", filters };
}

function square(
	id: string,
	side: number,
	filters: FilterEntry[] = [RED_FILL],
): Path {
	return { ...rectPath(id, { x: 0, y: 0 }, side, side, []), filters };
}

function withFilters(group: Group, filters: Filter[]): Group {
	return { ...group, filters };
}

function createDocument(
	elements: AnyArtObject[],
	rootIds: string[],
	appearancePresets: AppearancePreset[] = [],
): Document {
	return {
		...createDefaultDocument("shared"),
		...mockDocument(elements, [mockLayer("l", rootIds)]),
		id: generateUid("doc"),
		appearancePresets,
	};
}

/** Draw the canvas while the group `edited` is edited from inside. */
async function drawEdited(document: Document) {
	const { renderer, canvas } = await createTestRenderer();
	renderer.render(
		getTestCanvas(renderer),
		{
			viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
			document,
			strategy: "full",
			editingScopeStack: [{ kind: "element", id: "edited" }],
		},
		{},
	);
	const context = canvas.canvas.getContext("webgpu") as GPUCanvasContext;
	return { renderer, texture: context.getCurrentTexture() };
}

async function drawnBox(
	renderer: TestRenderer,
	document: Document,
	transientElements?: FrameRequest["transientElements"],
) {
	const unchanged: ChangedElements = {
		upserted: new Set(),
		deleted: new Set(),
	};
	const texture = await renderer.renderViewportToTexture(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		document,
		SIZE,
		SIZE,
		{ r: 1, g: 1, b: 1, a: 1 },
		unchanged,
		transientElements,
		getTestCanvas(renderer),
		false,
	);
	if (!texture) throw new Error("The renderer returned no texture");
	const box = await measureDrawnBox(renderer, texture);
	texture.destroy();
	return box;
}

/** Size of the box around everything that is red, blue or black, and the middle
 *  pixel. The frame around an edited group is light. */
async function measureDrawnBox(renderer: TestRenderer, texture: GPUTexture) {
	const { width, height } = texture;
	const pixels = await readPixels(renderer, texture);
	let [minX, minY, maxX, maxY] = [width, height, -1, -1];
	for (let i = 0; i < width * height; i++) {
		if (pixels[i * 4 + 1] >= 128) continue;
		const x = i % width;
		const y = Math.floor(i / width);
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	}
	const middle = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
	return {
		width: maxX - minX + 1,
		height: maxY - minY + 1,
		center: [...pixels.subarray(middle, middle + 3)],
	};
}

async function readPixels(renderer: TestRenderer, texture: GPUTexture) {
	const device = renderer.getDevice();
	if (!device) throw new Error("The renderer has no device");
	const { width, height } = texture;
	return captureTexturePixels(device, texture, width, height);
}

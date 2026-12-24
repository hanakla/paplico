import { describe, expect, it } from "vitest";
import {
	createDefaultDocument,
	createStrokeBrushSettings,
} from "../document/factory";
import {
	type AnyArtObject,
	type AppearancePreset,
	type Document,
	type Filter,
	type FilterEntry,
	type Group,
	generateUid,
	type Path,
	type RepeatObject,
} from "../schema";
import { mockDocument, mockGroup, mockLayer } from "../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../testUtils/svgFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
} from "../testUtils/visualRegression";
import type { RenderOrchestrator } from "./RenderOrchestrator";
import type { ChangedElements, FrameRequest } from "./types";

const SIZE = 400;
const RED = solidFillAppearance(1, 0, 0);
const PRESET_REF: FilterEntry = { uid: "ref", type: "preset", presetUid: "p" };

describe("appearances that an element does not hold itself", () => {
	describe("appearance presets", () => {
		it("should draw an element with the filters of its preset", async () => {
			const { renderer } = await createTestRenderer();
			const document = createDocument(
				[square("a", 100, [PRESET_REF])],
				["a"],
				[preset([RED])],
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
				[preset([RED])],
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
			const document = createDocument([], [], [preset([RED])]);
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
							{ ...square("clip", 100), filters: [stroke(20)] },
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
				square("a", 100, [{ ...RED, blendMode: "multiply" }]),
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

function stroke(width: number): Filter {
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
	filters: FilterEntry[] = [RED],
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
	renderer: RenderOrchestrator,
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
		false,
		false,
	);
	if (!texture) throw new Error("The renderer returned no texture");
	const box = await measureDrawnBox(renderer, texture);
	texture.destroy();
	return box;
}

/** Size of the box around everything that is red, blue or black, and the middle
 *  pixel. The frame around an edited group is light. */
async function measureDrawnBox(
	renderer: RenderOrchestrator,
	texture: GPUTexture,
) {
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

async function readPixels(renderer: RenderOrchestrator, texture: GPUTexture) {
	const device = renderer.getDevice();
	if (!device) throw new Error("The renderer has no device");
	const { width, height } = texture;
	return captureTexturePixels(device, texture, width, height);
}

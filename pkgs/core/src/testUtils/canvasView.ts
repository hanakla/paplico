import { PNG } from "pngjs";
import { vi } from "vitest";
import {
	createDefaultDocument,
	createStrokeBrushSettings,
} from "../document/factory";
import type { RenderOrchestrator } from "../renderer/RenderOrchestrator";
import type { FrameRequest } from "../renderer/types";
import type {
	AnyArtObject,
	BlendMode,
	BrushSettings,
	Document,
	FillAppearance,
	Filter,
	Path,
	StrokeAppearance,
	TextElement,
} from "../schema";
import { buildDocumentTextResolver } from "../typography/documentTextResolver";
import { NOTO_SANS_JP_POST_SCRIPT_NAME } from "./fontSetup";
import { mockDocument, mockLayer } from "./mockElements";
import { rectPath, solidFillAppearance } from "./svgFixtures";
import { createTestTextElement } from "./typographyFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
	getTestCanvas,
} from "./visualRegression";

export const WIDTH = 800;
export const HEIGHT = 600;
export const ORIGIN = { x: 0, y: 0 };
export const RED = [1, 0, 0] as const;
export const GREEN = [0, 1, 0] as const;
export const BLUE = [0, 0, 1] as const;
export const WHITE = [1, 1, 1] as const;

export type RGB = readonly [number, number, number];

export interface Pixels {
	at(x: number, y: number): RGB;
	count(matches: (color: RGB) => boolean, fromX?: number): number;
	/** Rows that hold a pixel that matches, top first. */
	rowsOf(matches: (color: RGB) => boolean): number[];
}

export function wrapPixels(data: Uint8Array): Pixels {
	const at = (x: number, y: number): RGB => {
		const i = (y * WIDTH + x) * 4;
		return [data[i], data[i + 1], data[i + 2]];
	};
	const countRow = (
		y: number,
		matches: (color: RGB) => boolean,
		fromX: number,
	) => {
		let count = 0;
		for (let x = fromX; x < WIDTH; x++) if (matches(at(x, y))) count++;
		return count;
	};
	const rows = Array.from({ length: HEIGHT }, (_, y) => y);
	return {
		at,
		count: (matches, fromX = 0) =>
			rows.reduce((sum, y) => sum + countRow(y, matches, fromX), 0),
		rowsOf: (matches) => rows.filter((y) => countRow(y, matches, 0) > 0),
	};
}

export function countChangedPixels(before: Pixels, after: Pixels): number {
	let count = 0;
	for (let y = 0; y < HEIGHT; y++) {
		for (let x = 0; x < WIDTH; x++) {
			const color = after.at(x, y);
			if (before.at(x, y).some((v, i) => Math.abs(v - color[i]) > 8)) count++;
		}
	}
	return count;
}

export function isColor([r, g, b]: RGB): (color: RGB) => boolean {
	return (color) =>
		color[0] === r * 255 && color[1] === g * 255 && color[2] === b * 255;
}

export async function openView() {
	const { renderer, canvas } = await createTestRenderer();
	const device = renderer.getDevice();
	if (!device) throw new Error("Expected an initialized device");
	const draw = async (
		document: Document,
		changedIds?: readonly string[],
		overrides: Partial<FrameRequest> = {},
	): Promise<Pixels> => {
		renderer.setTextDocumentResolver(buildDocumentTextResolver(document));
		renderer.render(
			getTestCanvas(renderer),
			{
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				document,
				strategy: "full",
				changedElements: changedIds && {
					upserted: new Set(changedIds),
					deleted: new Set(),
				},
				...overrides,
			},
			null,
		);
		await device.queue.onSubmittedWorkDone();
		const texture = (
			canvas as unknown as { _context: GPUCanvasContext }
		)._context.getCurrentTexture();
		const pixels = await captureTexturePixels(device, texture, WIDTH, HEIGHT);
		if (texture.format.startsWith("bgra")) {
			for (let i = 0; i < pixels.length; i += 4) {
				[pixels[i], pixels[i + 2]] = [pixels[i + 2], pixels[i]];
			}
		}
		return wrapPixels(pixels);
	};
	return {
		renderer,
		canvas,
		draw,
		/** Report the change once, and draw a few more frames for what loads. */
		settle: async (document: Document, changedIds?: readonly string[]) => {
			let pixels = await draw(document, changedIds);
			for (let i = 0; i < 4; i++) {
				await new Promise((resolve) => setTimeout(resolve, 30));
				pixels = await draw(document, [], { strategy: "overlayOnly" });
			}
			return pixels;
		},
		/** Labels of the render passes that begin from now on. */
		recordPassLabels: (): string[] => {
			const labels: string[] = [];
			const createEncoder = device.createCommandEncoder.bind(device);
			vi.spyOn(device, "createCommandEncoder").mockImplementation((...args) => {
				const encoder = createEncoder(...args);
				const begin = encoder.beginRenderPass.bind(encoder);
				encoder.beginRenderPass = (descriptor) => {
					labels.push(descriptor.label ?? "");
					return begin(descriptor);
				};
				return encoder;
			});
			return labels;
		},
	};
}

export async function exportPixels(
	renderer: RenderOrchestrator,
	document: Document,
): Promise<Pixels> {
	const texture = await renderer.renderViewportToTexture(
		{ x: 0, y: 0, zoom: 1, rotation: 0 },
		document,
		WIDTH,
		HEIGHT,
	);
	const device = renderer.getDevice();
	if (!texture || !device) throw new Error("Expected a rendered texture");
	return wrapPixels(await captureTexturePixels(device, texture, WIDTH, HEIGHT));
}

export function documentOf(
	drawn: AnyArtObject[],
	referenced: AnyArtObject[] = [],
): Document {
	return {
		...createDefaultDocument("doc"),
		...mockDocument(
			[...drawn, ...referenced],
			[
				mockLayer(
					"layer",
					drawn.map(({ id }) => id),
				),
			],
		),
	};
}

export function rect(
	id: string,
	center: { x: number; y: number },
	width: number,
	height: number,
	color: RGB,
	fill: FillAppearance = solidFillAppearance(...color),
): Path {
	return rectPath(id, center, width, height, [fill]);
}

export function textElement(id: string, content: string): TextElement {
	const text = createTestTextElement(content, { id });
	const style = {
		fontSource: {
			loaderId: "local",
			fontId: NOTO_SANS_JP_POST_SCRIPT_NAME,
		} as const,
		fontSize: 40,
		lineHeight: 1.2,
	};
	Object.assign(text.defaultStyle, style);
	for (const paragraph of text.content.paragraphs) {
		paragraph.lineHeight = style.lineHeight;
		for (const run of paragraph.runs) Object.assign(run.style, style);
	}
	text.filters = [solidFillAppearance(...RED)];
	return text;
}

export function stroke(
	[r, g, b]: RGB,
	width: number,
	align: "center" | "outside",
	blendMode: BlendMode = "normal",
): StrokeAppearance {
	return {
		uid: `stroke-${r}-${g}-${b}`,
		processor: "stroke",
		opacity: 1,
		blendMode,
		paramData: {
			version: "1",
			params: {
				strokeColor: { type: "solid", color: { type: "rgb", r, g, b, a: 1 } },
				brushSettings: createStrokeBrushSettings(width, {
					align,
					lineCap: "butt",
					lineJoin: "miter",
					miterLimit: 4,
				}),
			},
		},
	} as StrokeAppearance;
}

/** A red stroke through the origin that picks up the color beneath it, but for
 *  the part `colorRate` of its own. */
export function mixingStroke(id: string, length: number, colorRate = 0): Path {
	const path = rect(id, ORIGIN, 1, 1, RED);
	const line = {
		...path.segments[0],
		start: { x: -length / 2, y: 0 },
		cp1: ORIGIN,
		cp2: ORIGIN,
		end: { x: length / 2, y: 0 },
		isMoved: true,
		isClosed: false,
	};
	const appearance = stroke(RED, 30, "center");
	appearance.paramData.params.brushSettings = {
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: {
			size: { base: 30 },
			spacing: { base: 0.1 },
			flow: { base: 1 },
			colorRate: { base: colorRate },
			alphaRate: { base: 1 },
			smudgeLength: { base: 0 },
		},
		tip: { kind: "procedural", hardness: 1, angleMode: "fixed" },
		mixing: {
			enabled: true,
			mode: "dulling",
			sampleRadius: 0.5,
			sampleTrail: 0,
			blendStyle: 1,
		},
		randomSeed: 1,
	};
	return { ...path, segments: [line], filters: [appearance] };
}

/** Dawn for Node cannot upload the bitmaps of the polyfill, so each upload fills
 *  its texture with `value`. */
export function stubBitmapUploads(
	renderer: RenderOrchestrator,
	{ value = 255, onUpload }: { value?: number; onUpload?: () => void } = {},
): void {
	const queue = renderer.getDevice()?.queue;
	if (!queue) throw new Error("Expected an initialized device");
	vi.spyOn(queue, "copyExternalImageToTexture").mockImplementation(
		(_source, { texture }) => {
			const { width, height } = texture;
			queue.writeTexture(
				{ texture },
				new Uint8Array(width * height * 4).fill(value),
				{ bytesPerRow: width * 4 },
				{ width, height },
			);
			onUpload?.();
		},
	);
}

/** A stroke of a brush whose tip is the file of `createImageFile`. */
export function createImageTipDocument(
	overrides: Partial<BrushSettings>,
): Document {
	const appearance = stroke(RED, 30, "center");
	appearance.paramData.params.brushSettings = {
		...createImageTipBrush(),
		...overrides,
	};
	return {
		...documentOf([{ ...mixingStroke("line", 200), filters: [appearance] }]),
		resources: { file: createImageFile() },
	};
}

function createImageTipBrush(): BrushSettings {
	return {
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: {
			size: { base: 30 },
			spacing: { base: 0.1 },
			flow: { base: 1 },
		},
		tip: {
			kind: "image",
			sources: [{ kind: "file", resourceUid: "file" }],
			selection: "sequence",
			angleMode: "fixed",
		},
		randomSeed: 1,
	};
}

export function filter(
	processor: string,
	params: Record<string, unknown>,
): Filter {
	return {
		uid: `filter-${processor}`,
		processor,
		opacity: 1,
		blendMode: "normal",
		enabled: true,
		paramData: { version: "1", params },
	};
}

export function blur(radius: number): Filter {
	return filter("blur", { radius });
}

export function patternFill(defId: string): FillAppearance {
	const fill = solidFillAppearance(0, 0, 0);
	fill.paramData.params.fill = {
		type: "pattern",
		defId,
		scaleX: 1,
		scaleY: 1,
		rotation: 0,
		offsetX: 0,
		offsetY: 0,
	};
	return fill;
}

export function createImageFile() {
	const png = new PNG({ width: 4, height: 4 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data.set([255, 0, 0, 255], i);
	}
	return {
		uid: "file",
		type: "file" as const,
		name: "file.png",
		mimeType: "image/png",
		hash: "file",
		bin: new Uint8Array(PNG.sync.write(png)),
	};
}

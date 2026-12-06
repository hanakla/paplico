import type { CmykToRgbConverter } from "@paplico/core/color";
import type { RGBColor } from "@paplico/core/schema";
import type { AiImagePixels } from "./artParser";
import { numbersOf, type Operand } from "./parse/operators";

/** Reads the colors of a file, converting CMYK as the file's profile says. */
export class AiColors {
	private readonly cmykToRgb: CmykToRgbConverter;
	/** Converted CMYK colors by their 8-bit inks; a document reuses few. */
	private readonly converted = new Map<number, number[]>();

	public constructor(cmykToRgb: CmykToRgbConverter) {
		this.cmykToRgb = cmykToRgb;
	}

	/**
	 * Reads color components by their count: 1 gray, 3 RGB, 4 CMYK, and 7
	 * CMYK followed by its RGB equivalent.
	 */
	public fromComponents(components: number[], alpha = 1): RGBColor {
		const [r, g, b] =
			components.length >= 7 || components.length === 3
				? components.slice(-3)
				: components.length === 4
					? this.convertCmyk(components)
					: [components[0], components[0], components[0]];
		return { type: "rgb", r, g, b, a: alpha };
	}

	/**
	 * Reads the color a paint operator carries. A spot color adds its name
	 * and a tint, where 0 is full ink.
	 */
	public fromOperands(operands: Operand[]): RGBColor {
		const nameAt = operands.findIndex((operand) => typeof operand === "string");
		const color = this.fromComponents(
			numbersOf(operands.slice(0, nameAt === -1 ? undefined : nameAt)),
		);
		const tint = nameAt === -1 ? 0 : operands[nameAt + 1];
		if (typeof tint !== "number") return color;
		return {
			...color,
			r: color.r + (1 - color.r) * tint,
			g: color.g + (1 - color.g) * tint,
			b: color.b + (1 - color.b) * tint,
		};
	}

	private convertCmyk(components: number[]): number[] {
		const inks = Uint8Array.from(components, (value) =>
			Math.round(Math.min(1, Math.max(0, value)) * 255),
		);
		const key = new DataView(inks.buffer).getUint32(0);
		let rgb = this.converted.get(key);
		if (!rgb) {
			rgb = [...this.cmykToRgb(inks)].map((value) => value / 255);
			this.converted.set(key, rgb);
		}
		return rgb;
	}
}

/**
 * Lays the pixels of an image out as straight-alpha RGBA, converting the
 * inks of a CMYK image.
 */
export function toRgba(
	{ width, height, channels, color, alpha }: AiImagePixels,
	cmykToRgb: CmykToRgbConverter,
): Uint8ClampedArray<ArrayBuffer> {
	const pixelCount = width * height;
	const rgba = new Uint8ClampedArray(pixelCount * 4);
	const rgb = channels === 4 ? cmykToRgb(color) : color;
	if (channels === 1) {
		for (let pixel = 0, to = 0; pixel < pixelCount; pixel++, to += 4) {
			rgba[to] = rgba[to + 1] = rgba[to + 2] = rgb[pixel];
		}
	} else {
		for (let from = 0, to = 0; to < rgba.length; from += 3, to += 4) {
			rgba[to] = rgb[from];
			rgba[to + 1] = rgb[from + 1];
			rgba[to + 2] = rgb[from + 2];
		}
	}
	for (let pixel = 0, to = 3; pixel < pixelCount; pixel++, to += 4) {
		rgba[to] = alpha ? alpha[pixel] : 255;
	}
	return rgba;
}

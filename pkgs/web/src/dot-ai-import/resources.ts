import type { Artboard, ColorStop } from "@paplico/core/schema";
import { generateUid } from "@paplico/core/schema";
import { type AiStyle, styleOf } from "./artStyle";
import type { AiColors } from "./color";
import type { AiPattern, AiSetupReader } from "./parse/setup";

/** A gradient the art lays out with `Bg`, its stops in the document's colors. */
export interface AiGradient {
	kind: "linear" | "radial";
	stops: ColorStop[];
}

/**
 * What the art names from the setup, in the form the document takes: its
 * gradients, art styles and patterns by name, its artboards, and the text
 * document. Each is converted once, when first asked for.
 */
export class AiResources {
	public readonly colors: AiColors;
	private readonly setup: AiSetupReader;
	private readonly gradients = new Map<string, AiGradient | undefined>();
	private readonly styles = new Map<string, AiStyle | undefined>();

	public constructor(setup: AiSetupReader, colors: AiColors) {
		this.setup = setup;
		this.colors = colors;
	}

	public get textDocumentLines(): string[] {
		return this.setup.textDocumentLines;
	}

	public get canvasOrigin(): { x: number; y: number } | undefined {
		return this.setup.canvasOrigin;
	}

	public gradient(name: string): AiGradient | undefined {
		if (!this.gradients.has(name)) {
			const definition = this.setup.gradients.get(name);
			this.gradients.set(
				name,
				definition && {
					kind: definition.kind,
					stops: definition.stops.map(
						({ offset, midpoint, components, opacity }) => ({
							offset,
							midpoint,
							color: this.colors.fromComponents(components, opacity),
						}),
					),
				},
			);
		}
		return this.gradients.get(name);
	}

	public style(name: string): AiStyle | undefined {
		if (!this.styles.has(name)) {
			const definition = this.setup.styles.get(name);
			this.styles.set(name, definition && styleOf(definition, this.colors));
		}
		return this.styles.get(name);
	}

	public pattern(name: string): AiPattern | undefined {
		return this.setup.patterns.get(name);
	}

	/** Artboards in file order, or the crop box of a file that predates them. */
	public artboards(): Artboard[] {
		const { artboards, cropmarks } = this.setup;
		if (artboards.length > 0 || cropmarks?.length !== 4) {
			return artboards.map(({ name, left, top, right, bottom }, i) =>
				createArtboard(name ?? `Artboard ${i + 1}`, left, top, right, bottom),
			);
		}
		const [left, bottom, right, top] = cropmarks;
		if (right <= left || top <= bottom) return [];
		return [createArtboard("Artboard 1", left, top, right, bottom)];
	}
}

function createArtboard(
	name: string,
	left: number,
	top: number,
	right: number,
	bottom: number,
): Artboard {
	return {
		id: generateUid("artboard"),
		name,
		x: (left + right) / 2,
		y: (top + bottom) / 2,
		width: right - left,
		height: top - bottom,
	};
}

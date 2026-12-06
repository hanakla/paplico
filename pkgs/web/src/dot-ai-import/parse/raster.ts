import type { SyntaxOperand } from "./syntax";

/** Finds the raster header among values waiting before its binary data. */
export function rasterHeaderIndex(operands: SyntaxOperand[]): number {
	return operands.findLastIndex((operand, index) => {
		if (
			!Array.isArray(operand) ||
			operand.length !== 6 ||
			!operand.every((value) => typeof value === "number")
		)
			return false;
		const values = operands.slice(index + 1, index + 10);
		if (
			values.length !== 9 ||
			!values.every((value) => typeof value === "number")
		)
			return false;
		const [, , , , width, height, bits, channels, alphaChannels] = values;
		return (
			Number.isSafeInteger(width) &&
			width > 0 &&
			Number.isSafeInteger(height) &&
			height > 0 &&
			bits === 8 &&
			Number.isSafeInteger(channels) &&
			channels > 0 &&
			Number.isSafeInteger(alphaChannels) &&
			alphaChannels >= 0 &&
			Number.isSafeInteger(width * height * (channels + alphaChannels))
		);
	});
}

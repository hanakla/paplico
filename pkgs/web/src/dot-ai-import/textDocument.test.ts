import { describe, expect, it } from "vitest";
import type { AiColors } from "./color";
import { AiTextDocument } from "./textDocument";

describe("AiTextDocument", () => {
	it("should fail on text data whose array holds a byte no value starts with", () => {
		// "/0 [ > ]" as ASCII85.
		const lines = ["0/+MQ+?goR~>"];

		expect(
			() =>
				new AiTextDocument(
					lines,
					{ x: 0, y: 0 },
					{} as AiColors,
					() => undefined,
				),
		).toThrow("unreadable array");
	});

	it("should space tate-chu-yoko and the characters after it by the composed line", () => {
		// "ab" then "!?" set across the vertical line as one cell, tracked by
		// -0.5 em. The composed line writes the cell's glyph runs in a group
		// of their own, writes no adjustment for "?", and puts a -5 pt lead on
		// the paragraph break after the cell.
		const text = "ab!?\r";
		const document = new AiTextDocument(
			encodeAscii85(`
				/0 <<
					/1 << /0 [ << /0 << /0 << /0 (Test-Font) >> >> >> ] >>
					/8 << /0 [ << /0 << /0 [0 0] /2 << /1 2 >> >> >> ] >>
				>>
				/1 << /1 [ <<
					/0 <<
						/0 (${text})
						/6 << /0 [
							<< /0 << /0 << /6 << /1 10 >> >> >> /1 2 >>
							<< /0 << /0 << /6 << /1 10 /8 -500 /35 3 >> >> >> /1 3 >>
						] >>
					>>
					/1 <<
						/2 [ << /6 [ << /10 0 >> ] >> ]
						/3 [ << /99 /S /20 0 /6 [
							<< /99 /G /10 << /0 [ << >> ] /1 [2] >>
								/6 << /0 [ << >> << /3 1 >> ] /1 [1 1] >> >>
							<< /99 /GG /6 [
								<< /99 /G /10 << /0 [ << /0 2 >> ] /1 [1] >>
									/6 << /0 [ << /3 -5 >> ] /1 [1] >> >>
								<< /99 /G /10 << /0 [ << /0 3 >> ] /1 [1] >> >>
							] >>
							<< /99 /G /10 << /0 [ << /0 4 >> ] /1 [1] >>
								/6 << /0 [ << /2 -5 /3 -5 >> ] /1 [1] >> >>
						] >> ]
					>>
				>> ] >>
			`),
			{ x: 0, y: 0 },
			{ fromComponents: () => ({}) } as unknown as AiColors,
			() => undefined,
		);

		const element = document.createElement(0, 0)?.element;

		const [plain, tateChuYoko] = element?.content.paragraphs[0].runs ?? [];
		expect(plain.text).toBe("ab");
		expect(tateChuYoko.text).toBe("!?");
		// "b" trails 1 pt; "!" trails only its own tracking, so "?" has none.
		expect(tateChuYoko.charOverrides).toEqual([
			{ charIndex: 0, kerningAdjust: 0.1 },
		]);
	});

	it("should stretch each character by its scale", () => {
		// Vertical "ab" in 10 pt, set at 150% height.
		const document = new AiTextDocument(
			encodeAscii85(`
				/0 <<
					/1 << /0 [ << /0 << /0 << /0 (Test-Font) >> >> >> ] >>
					/8 << /0 [ << /0 << /0 [0 0] /2 << /1 2 >> >> >> ] >>
				>>
				/1 << /1 [ <<
					/0 <<
						/0 (ab\r)
						/6 << /0 [
							<< /0 << /0 << /6 << /1 10 /7 1.5 >> >> >> /1 3 >>
						] >>
					>>
					/1 << /2 [ << /6 [ << /10 0 >> ] >> ] >>
				>> ] >>
			`),
			{ x: 0, y: 0 },
			{ fromComponents: () => ({}) } as unknown as AiColors,
			() => undefined,
		);

		const element = document.createElement(0, 0)?.element;

		expect(
			element?.content.paragraphs[0].runs[0].charOverrides?.map(
				({ scaleX, scaleY }) => [scaleX, scaleY],
			),
		).toEqual([
			[1, 1.5],
			[1, 1.5],
		]);
	});
});

/** Encodes text data the way the file writes it: ASCII85 ended by `~>`. */
function encodeAscii85(source: string): string[] {
	const bytes = new TextEncoder().encode(source);
	let out = "";
	for (let i = 0; i < bytes.length; i += 4) {
		const chunk = bytes.subarray(i, i + 4);
		let value = 0;
		for (let j = 0; j < 4; j++) value = value * 256 + (chunk[j] ?? 0);
		const digits: string[] = [];
		for (let j = 0; j < 5; j++) {
			digits.unshift(String.fromCharCode(33 + (value % 85)));
			value = Math.floor(value / 85);
		}
		out += digits.slice(0, chunk.length + 1).join("");
	}
	return [`${out}~>`];
}

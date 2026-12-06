import { describe, expect, it } from "vitest";
import { PdfFile } from "./pdfFile";
import { parseAiPrivateData, readAiPrivateData } from "./privateData";
import { buildTestPdf, concatBytes, streamBody } from "./testPdf";

describe("readAiPrivateData", () => {
	it("should retain all versions and binary bytes in a private data tree", async () => {
		const content = concatBytes([
			text("u\n0 0 m\n%_1 1 m\n%%BeginData: 3\n"),
			Uint8Array.of(0, 128, 255),
			text(
				"\n%%EndData\nU\n%AI17_Begin_Content_if_version_gt:24 3\nBb\n1 A\nBB\n%AI17_Alternate_Content\n2 A\n%AI17_End_Versioned_Content\n",
			),
		]);
		const file = pdf([{ index: 1, objectNumber: 4, content }]);
		const result = await parseAiPrivateData(new Blob([file]));

		expect(result.nodes).toMatchObject([
			{
				operator: "u",
				children: [
					{ operator: "m", level: 0, operands: [0, 0] },
					{ operator: "m", level: 1, operands: [1, 1] },
					{
						kind: "section",
						children: [
							{
								kind: "data",
								encoding: "binary",
								bytes: Uint8Array.of(0, 128, 255),
							},
						],
					},
				],
				close: { operator: "U" },
			},
			{
				kind: "section",
				children: [
					{
						operator: "Bb",
						children: [{ operator: "A", operands: [1] }],
						close: { operator: "BB" },
					},
				],
				alternate: [{ operator: "A", operands: [2] }],
			},
		]);
		expect(result.diagnostics).toEqual({});
	});
	it("should join the streams in index order and inflate the zlib block", async () => {
		const body = await deflate("(Layer 1) Ln\n");
		const data = concatBytes([text("%%Title\n%AI12_CompressedData"), body]);
		const split = data.length - 5;

		// The second half is stored first to prove the index decides the order.
		const file = pdf([
			{ index: 2, objectNumber: 7, content: data.subarray(split) },
			{ index: 1, objectNumber: 9, content: data.subarray(0, split) },
		]);

		expect(await read(file)).toBe("%%Title\n(Layer 1) Ln\n");
	});

	it("should decompress the Zstandard block newer versions write", async () => {
		// "%%EndSetup\n(Layer 1) Ln\n" compressed with the zstd CLI.
		const frame = Uint8Array.from(
			"28b52ffd0468c100002525456e6453657475700a284c61796572203129204c6e0a7f4f7210".matchAll(
				/../g,
			),
			([byte]) => Number.parseInt(byte, 16),
		);
		const file = pdf([
			{
				index: 1,
				objectNumber: 4,
				content: concatBytes([text("%AI24_ZStandard_Data"), frame]),
			},
		]);

		expect(await read(file)).toBe("%%EndSetup\n(Layer 1) Ln\n");
	});

	it("should reject a file without Illustrator-native data", async () => {
		await expect(read(text("%PDF-1.6\n%%EOF"))).rejects.toThrow(
			/no Illustrator-native data/,
		);
	});
});

async function read(file: Uint8Array<ArrayBuffer>): Promise<string> {
	const decoder = new TextDecoder();
	let out = "";
	await readAiPrivateData(await PdfFile.open(new Blob([file])), {
		write: (chunk) => {
			out += decoder.decode(chunk, { stream: true });
		},
		flush: async () => {},
	});
	return out + decoder.decode();
}

/** Builds the smallest PDF shell that carries the given private data streams. */
function pdf(
	streams: { index: number; objectNumber: number; content: Uint8Array }[],
): Uint8Array<ArrayBuffer> {
	const refs = streams
		.map((s) => `/AIPrivateData${s.index} ${s.objectNumber} 0 R`)
		.join("");
	return buildTestPdf([
		{ objectNumber: 1, body: [`<</Private<<${refs}>>>>`] },
		...streams.map((s) => ({
			objectNumber: s.objectNumber,
			body: streamBody(s.content),
		})),
	]);
}

async function deflate(source: string): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(
		await new Response(
			new Blob([source]).stream().pipeThrough(new CompressionStream("deflate")),
		).arrayBuffer(),
	);
}

function text(source: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(source);
}
